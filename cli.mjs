#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { posix as path } from 'node:path'
import { simulate, compare } from './engine.mjs'
import { root, snapshot, resolve, trace } from './git.mjs'

const help = `Rulefall · Codex startup instruction checks

  rulefall scan [--at REF] [--cwd DIR] [--contains TEXT]
  rulefall diff BASE [--at REF] [--cwd DIR]
  rulefall trace --contains TEXT [--cwd DIR] [--at REF] [--limit N]
  rulefall demo

Common options: --budget BYTES (default 32768), --json, --help
Directories are relative to the Git root. Scan and diff use your working
tree by default. Trace walks committed first-parent history from HEAD.
Exit 1 for a regression, failed text check or --strict scan with omissions.
Exit 2 for invalid input or Git errors.`

function number(raw, fallback, min) {
  if (raw === undefined) return fallback
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(+raw) || +raw < min)
    throw Error('Invalid numeric argument: ' + raw)
  return +raw
}
function main() {
  const {
    values: v,
    positionals: [cmd = 'scan', base, ...extra],
  } = parseArgs({
    options: Object.fromEntries(
      [
        'cwd',
        'at',
        'budget',
        'contains',
        'limit',
        'json',
        'help',
        'strict',
      ].map((k) => [
        k,
        { type: ['json', 'help', 'strict'].includes(k) ? 'boolean' : 'string' },
      ]),
    ),
    allowPositionals: true,
  })
  if (v.help) return console.log(help)
  if (
    extra.length ||
    !['diff', 'trace', 'demo', 'scan'].includes(cmd) ||
    (cmd === 'diff' ? !base : base !== undefined) ||
    (v.limit !== undefined && cmd !== 'trace') ||
    (v.strict && cmd !== 'scan') ||
    (v.contains !== undefined &&
      (!v.contains.trim() || !['scan', 'trace'].includes(cmd))) ||
    (cmd === 'trace' && !v.contains) ||
    v.cwd === '' ||
    v.at === ''
  )
    throw Error('Invalid arguments. See rulefall --help.')
  const budget = number(v.budget, 32768, 0)
  const out = (data, lines, fail = false) => {
    console.log(
      v.json
        ? JSON.stringify(data, null, 2)
        : lines.join('\n').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '?'),
    )
    if (fail) process.exitCode = 1
  }
  if (cmd === 'demo' && Object.keys(v).some((k) => k !== 'json'))
    throw Error('Demo accepts only --json.')
  if (cmd !== 'demo') {
    try {
      root()
    } catch (error) {
      if (
        process.argv.length !== 2 ||
        !String(error.stderr).includes('not a git repository')
      )
        throw error
      console.log(
        'Run Rulefall inside a Git repository to scan its AGENTS.md files.\nTry the built-in example anywhere with npx rulefall demo.',
      )
      return
    }
  }
  const at = v.at ? resolve(v.at) : undefined
  if (cmd === 'trace') {
    const report = trace(
      at ?? resolve('HEAD'),
      v.cwd ?? '.',
      budget,
      v.contains,
      number(v.limit, 100, 1),
    )
    const { current, events, checked } = report
    const m = current.match
    const lines = [
      'Rulefall / ' + current.cwd + ' / ' + m.state,
      m.file && m.file + ':' + m.line,
      m.recoverBytes &&
        'Free ' +
          m.recoverBytes +
          ' bytes before the end of this text to restore it.',
      'Checked ' + checked + ' instruction commits (first parent).',
      ...events.map(
        (e) =>
          '  ' +
          e.commit.slice(0, 12) +
          '  ' +
          e.from.state +
          ' → ' +
          e.to.state +
          '  ' +
          e.changed.join(', '),
      ),
      !events.length && 'No transition in the available history.',
    ].filter(Boolean)
    return out(report, lines, m.state !== 'visible')
  }
  if (cmd === 'diff' || cmd === 'demo') {
    const demo = cmd === 'demo'
    const sample = (n) =>
      new Map([
        ['AGENTS.md', Buffer.alloc(n, 97)],
        [
          'test/AGENTS.md',
          Buffer.from(('b'.repeat(48) + '\n').repeat(33) + 'b'.repeat(4800)),
        ],
      ])
    const changes = demo
      ? compare(sample(30963), sample(31136), 32768)
      : compare(snapshot(resolve(base)), snapshot(at), budget, v.cwd)
    return out(
      changes,
      [
        demo
          ? 'Rulefall / Next.js replay · synthetic text, real byte counts'
          : 'Rulefall / ' +
            changes.length +
            ' changed instruction source' +
            (changes.length === 1 ? '' : 's'),
        ...changes.flatMap((x) =>
          [
            x.file +
              '  (' +
              x.scopes.length +
              (x.scopes.length === 1 ? ' scope)' : ' scopes)'),
            x.shadowed && '  Replaced ' + x.shadowed + ' with an override.',
            x.extraOmitted &&
              '  ' +
                x.extraOmitted +
                (x.extraOmitted === 1
                  ? ' additional byte omitted · '
                  : ' additional bytes omitted · ') +
                x.before +
                ' → ' +
                x.after +
                ' visible bytes',
            x.kind === 'unchanged-file' &&
              '  This file did not change. Free ' +
                x.extraOmitted +
                (x.extraOmitted === 1 ? ' byte' : ' bytes') +
                ' upstream to restore coverage.',
            x.cause.length && '  More space used by ' + x.cause.join(', '),
            x.cutLine && '  First affected line: ' + x.cutLine,
          ].filter(Boolean),
        ),
      ],
      !demo && changes.length > 0,
    )
  }
  const files = snapshot(at)
  const dirs = v.cwd
    ? [v.cwd]
    : v.contains
      ? ['.']
      : [...new Set([...files.keys()].map((f) => path.dirname(f)))].sort()
  const reports = dirs.map((d) => simulate(files, d, budget, v.contains))
  const cuts = reports.filter((r) => r.omitted)
  const lines = [
    'Rulefall / ' +
      reports.length +
      ' scopes · ' +
      cuts.length +
      ' over budget · ' +
      budget +
      ' bytes',
  ]
  if (!reports.length)
    lines.push(
      'No AGENTS.md or AGENTS.override.md files found. Try npx rulefall demo for an example.',
    )
  for (const r of reports) {
    lines.push(
      '  ' +
        r.cwd +
        '   ' +
        (r.omitted
          ? r.omitted + ' bytes omitted'
          : r.remaining + ' bytes free'),
    )
    for (const x of r.chain) {
      if (x.shadow) lines.push('    ' + x.shadow + ' shadowed by ' + x.file)
      if (x.cutLine || v.cwd)
        lines.push(
          '    ' +
            x.file +
            '  ' +
            x.loaded +
            '/' +
            x.size +
            (x.cutLine ? ' bytes · cut at line ' + x.cutLine : ''),
        )
    }
    if (r.match)
      lines.push(
        '    Text ' +
          r.match.state +
          (r.match.recoverBytes
            ? ' · free ' + r.match.recoverBytes + ' bytes to restore'
            : ''),
      )
  }
  out(
    reports,
    lines,
    (v.strict && cuts.length > 0) ||
      reports.some((r) => r.match && r.match.state !== 'visible'),
  )
}
try {
  main()
} catch (e) {
  console.error('Rulefall: ' + e.message.replace(/[\x00-\x1f\x7f-\x9f]/g, ' '))
  process.exitCode = 2
}
