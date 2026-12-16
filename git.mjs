import { execFileSync } from 'node:child_process'
import { readFileSync, lstatSync } from 'node:fs'
import { ancestors, isDoc, names, simulate } from './engine.mjs'
import { posix as path } from 'node:path'

function git(...args) {
  return execFileSync('git', ['--no-pager', '--literal-pathspecs', ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 128 * 1024 * 1024,
  })
}
export function root() {
  const dir = git('rev-parse', '--show-toplevel').toString().trimEnd()
  process.chdir(dir)
}
export function resolve(ref) {
  return git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}')
    .toString()
    .trim()
}
const blobs = new Map()
export function snapshot(ref, paths = []) {
  const files = new Map()
  if (!ref) {
    const list = git(
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      ...paths,
    )
    for (const f of list.toString().split('\0').filter(isDoc)) {
      let parent = path.dirname(f)
      while (parent !== '.') {
        if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink())
          throw Error('Linked directory unsupported: ' + parent)
        parent = path.dirname(parent)
      }
      const stat = lstatSync(f, { throwIfNoEntry: false })
      if (stat?.isSymbolicLink())
        throw Error('Linked instructions unsupported: ' + f)
      if (stat?.isFile()) files.set(f, readFileSync(f))
    }
    return files
  }
  for (const row of git('ls-tree', '-rz', ref, '--', ...paths)
    .toString()
    .split('\0')) {
    if (!row) continue
    const i = row.indexOf('\t'),
      file = row.slice(i + 1)
    if (!isDoc(file)) continue
    const [mode, , oid] = row.slice(0, i).split(' ')
    if (mode === '120000')
      throw Error('Linked instructions unsupported: ' + file)
    if (!mode.startsWith('100')) continue
    if (!blobs.has(oid)) blobs.set(oid, git('cat-file', 'blob', oid))
    files.set(file, blobs.get(oid))
  }
  return files
}

export function trace(head, cwd, budget, phrase, limit) {
  const paths = ancestors(cwd).flatMap((dir) =>
    names.map((name) => path.join(dir, name)),
  )
  const cache = new Map()
  const read = (ref) => simulate(snapshotCached(ref), cwd, budget, phrase)
  const current = read(head)
  const log = git(
    'log',
    '--first-parent',
    '--format=%H %P',
    '-n',
    String(limit),
    head,
    '--',
    ...paths,
  )
  const rows = log.toString().trim().split('\n').filter(Boolean)
  const events = []
  for (const row of rows) {
    const [commit, parent] = row.split(' ')
    if (!parent) continue
    const from = read(parent),
      to = read(commit)
    if (from.match.state === to.match.state) continue
    const a = snapshotCached(parent),
      b = snapshotCached(commit)
    const changed = paths.filter((f) => a.get(f) !== b.get(f))
    events.push({ commit, parent, changed, from: from.match, to: to.match })
  }
  return { current, checked: rows.length, limit, events }
  function snapshotCached(ref) {
    if (!cache.has(ref)) cache.set(ref, snapshot(ref, paths))
    return cache.get(ref)
  }
}
