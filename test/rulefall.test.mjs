import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { simulate, compare } from '../engine.mjs'

const files = (obj) =>
  new Map(Object.entries(obj).map(([k, v]) => [k, Buffer.from(v)]))
const chain = (s, t = 'keep me') =>
  files({ 'AGENTS.md': s, 'web/AGENTS.md': t })
const view = (s, b = 10, q = 'keep me') => simulate(chain(s), 'web', b, q)
test('exact boundary and one byte short', () => {
  assert.equal(view('abc').match.state, 'visible')
  assert.equal(view('abcd').match.recoverBytes, 1)
  assert.equal(view('abcd').chain[1].loaded, 6)
})
test('multibyte prefix uses bytes', () => {
  assert.equal(view('🦉', 10).match.state, 'cut')
  assert.equal(view('🦉', 3, '🦉').match.recoverBytes, 1)
})
test('whitespace costs zero and zero budget hides all', () => {
  assert.equal(view('  \n ', 7).match.state, 'visible')
  assert.equal(view('abc', 0).omitted, 10)
})
test('cut line is one based, including CRLF', () => {
  assert.equal(simulate(chain('a', 'x\r\ny'), 'web', 4).chain[1].cutLine, 2)
})
test('override hides only the sibling', () => {
  const f = chain('base')
  f.set('web/AGENTS.override.md', Buffer.from('other'))
  assert.equal(simulate(f, 'web', 100, 'keep me').match.state, 'shadowed')
  assert.equal(simulate(f, 'web', 100, 'base').match.state, 'visible')
  assert.equal(compare(chain('base'), f, 100)[0].kind, 'override')
})
test('an empty override still takes the filename slot', () => {
  const f = chain('root')
  f.set('web/AGENTS.override.md', Buffer.alloc(0))
  assert.equal(simulate(f, 'web', 100, 'keep me').match.state, 'shadowed')
})
test('sibling scopes stay independent', () => {
  assert.equal(
    simulate(chain('x'), 'websocket', 10, 'keep me').match.state,
    'absent',
  )
  assert.throws(() => simulate(chain('x'), '../web', 10))
})
test('baseline and improvements are quiet', () => {
  assert.deepEqual(compare(chain('abcde'), chain('abcde'), 8), [])
  assert.deepEqual(compare(chain('abcde'), chain('abc'), 8), [])
})
test('new overflow in edited file', () => {
  const [x] = compare(chain('x', 'a'), chain('x', 'abcdef'), 5)
  assert.equal(x.extraOmitted, 2)
  assert.equal(x.kind, 'overflow')
})
test('inherited losses are grouped', () => {
  const f = chain('abcde')
  f.set('web/sub/AGENTS.md', Buffer.from(''))
  const changes = compare(chain('abc'), f, 10)
  assert.equal(changes.length, 1)
  assert.deepEqual(changes[0].scopes, ['web', 'web/sub'])
})
test('Next.js 5de43cc byte-boundary regression', () => {
  const doc = 'x'.repeat(6417)
  const [x] = compare(
    chain('a'.repeat(30963), doc),
    chain('a'.repeat(31136), doc),
    32768,
  )
  assert.deepEqual([x.before, x.after, x.extraOmitted], [1805, 1632, 173])
})
test('matrix of 1000 independent ASCII cut positions', () => {
  for (let n = 0; n < 1000; n++) {
    const len = n % 53,
      cap = n % 67
    const a = view('x'.repeat(len), cap)
    assert.equal(a.omitted, Math.max(0, len + 7 - cap))
    assert.equal(a.match.state, cap >= len + 7 ? 'visible' : 'cut')
  }
})
const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url))
test('bare invocation gives guidance outside a repository without masking scan errors', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'rulefall standalone '))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const options = {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C', GIT_CEILING_DIRECTORIES: tmpdir() },
  }
  const result = spawnSync(process.execPath, [cli], options)
  assert.equal(result.status, 0)
  assert.match(result.stdout, /npx rulefall demo/)
  assert.equal(spawnSync(process.execPath, [cli, 'scan'], options).status, 2)
})
function repo(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'rulefall test '))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Tests',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.autocrlf=false',
        ...args,
      ],
      { cwd },
    )
      .toString()
      .trim()
  git('init', '-q')
  mkdirSync(join(cwd, 'web'))
  const put = (f, v) => writeFileSync(join(cwd, f), v)
  const commit = () => {
    git('add', '.')
    git('commit', '-qm', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  const run = (code, ...args) => {
    const r = spawnSync(process.execPath, [cli, ...args, '--json'], {
      cwd,
      encoding: 'utf8',
    })
    assert.equal(r.status, code, r.stderr + r.stdout)
    return code === 2 ? r.stderr : JSON.parse(r.stdout)
  }
  put('AGENTS.md', 'abc')
  put('web/AGENTS.md', 'keep me')
  return { run, put, commit, git }
}
test('real Git history records loss, restore, deletion and override', (t) => {
  const { run, put, commit } = repo(t)
  const base = commit()
  put('unrelated', 'x')
  commit()
  put('AGENTS.md', 'abcd')
  const loss = commit()
  put('AGENTS.md', 'abc')
  commit()
  put('web/AGENTS.override.md', 'other')
  commit()
  put('web/AGENTS.md', 'gone')
  commit()
  const args = ['--cwd', 'web', '--budget', '10', '--contains', 'keep me']
  const result = run(1, 'trace', ...args)
  assert.deepEqual(
    result.events.map((x) => x.to.state),
    ['absent', 'shadowed', 'visible', 'cut'],
  )
  assert.equal(result.events.at(-1).commit, loss)
  assert.deepEqual(result.events.at(-1).changed, ['AGENTS.md'])
  assert.equal(
    run(0, 'trace', ...args, '--at', base).current.match.state,
    'visible',
  )
  assert.equal(
    run(1, 'diff', base, '--at', loss, '--budget', '10')[0].extraOmitted,
    1,
  )
  assert.deepEqual(run(0, 'diff', loss, '--at', base, '--budget', '10'), [])
})
test('working changes, spaces, strict mode and invalid input', (t) => {
  const { run, put, commit } = repo(t)
  commit()
  put('AGENTS.md', 'abcd')
  assert.equal(
    run(1, 'diff', 'HEAD', '--budget', '10')[0].kind,
    'unchanged-file',
  )
  assert.equal(
    run(0, 'scan', '--at', 'HEAD', '--strict', '--budget', '10').length,
    2,
  )
  run(1, 'scan', '--strict', '--budget', '10')
  run(1, 'scan', '--cwd', 'web', '--contains', 'missing')
  run(2, 'diff', '--at', 'HEAD')
  run(2, 'scan', '--budget', '-1')
  run(2, 'trace', '--contains', '   ')
  run(2, 'diff', 'badref')
})
