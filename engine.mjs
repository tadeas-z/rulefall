import { posix as path } from 'node:path'

export const names = ['AGENTS.override.md', 'AGENTS.md']
export const isDoc = (file) => names.includes(path.basename(file))
export function ancestors(cwd) {
  if (
    cwd !== '.' &&
    (cwd.includes('\\') ||
      cwd.split('/').some((x) => !x || x === '.' || x === '..'))
  )
    throw Error('Use a repository-relative directory with forward slashes.')
  const dirs = [cwd]
  while (cwd !== '.') dirs.unshift((cwd = path.dirname(cwd)))
  return dirs
}

export function simulate(files, cwd, budget = 32768, phrase) {
  let left = budget,
    omitted = 0,
    hidden = false,
    required = 0
  let match
  const chain = []
  for (const dir of ancestors(cwd)) {
    const [override, normal] = names.map((name) => path.join(dir, name))
    const file = files.has(override) ? override : normal
    if (!files.has(file)) continue
    const shadow = file === override && files.has(normal) ? normal : undefined
    if (phrase && shadow && files.get(shadow).includes(phrase)) hidden = true
    const data = files.get(file)
    const prefix = data.subarray(0, left)
    const text = prefix.toString()
    const loaded = /[^\p{White_Space}]/u.test(text) ? prefix.length : 0
    const size = /[^\p{White_Space}]/u.test(data.toString()) ? data.length : 0
    if (phrase && !match) {
      const index = data.indexOf(phrase)
      if (index >= 0) {
        const end = index + Buffer.byteLength(phrase)
        match = {
          state: end <= loaded ? 'visible' : 'cut',
          file,
          line: data.subarray(0, index).toString().split('\n').length,
          recoverBytes: Math.max(0, required + end - budget),
        }
      }
    }
    required += size
    omitted += size - loaded
    left -= loaded
    chain.push({
      file,
      size,
      loaded,
      shadow,
      cutLine:
        loaded < size
          ? data.subarray(0, loaded).toString().split('\n').length
          : undefined,
    })
  }
  return {
    cwd,
    budget,
    omitted,
    remaining: left,
    chain,
    match: phrase
      ? (match ?? { state: hidden ? 'shadowed' : 'absent' })
      : undefined,
  }
}

// Report the lost interval once at its source, even if it is inherited by many scopes.
export function compare(before, after, budget, cwd) {
  const scopes = cwd
    ? [cwd]
    : [...new Set([...after.keys()].map((f) => path.dirname(f)))].sort()
  const losses = new Map()
  for (const dir of scopes) {
    const a = simulate(before, dir, budget)
    const b = simulate(after, dir, budget)
    for (const cur of b.chain) {
      const prev = a.chain.find((x) => x.file === cur.file)
      const old = prev ?? a.chain.find((x) => x.file === cur.shadow)
      const delta = cur.size - cur.loaded - (prev ? prev.size - prev.loaded : 0)
      const shadowed = !prev && old?.loaded && cur.shadow
      const unchanged = prev && before.get(cur.file).equals(after.get(cur.file))
      if (delta <= 0 && !shadowed) continue
      const cause = b.chain
        .filter(
          (x) =>
            x.file !== cur.file &&
            path.dirname(x.file) !== path.dirname(cur.file) &&
            (a.chain.find((y) => y.file === x.file)?.loaded ?? 0) < x.loaded,
        )
        .map((x) => x.file)
      const item = {
        file: cur.file,
        scopes: [],
        cause,
        shadowed: shadowed || undefined,
        kind: unchanged ? 'unchanged-file' : shadowed ? 'override' : 'overflow',
        before: prev?.loaded ?? 0,
        after: cur.loaded,
        extraOmitted: Math.max(0, delta),
        cutLine: cur.cutLine,
      }
      if (!losses.has(cur.file)) losses.set(cur.file, item)
      losses.get(cur.file).scopes.push(dir)
    }
  }
  return [...losses.values()]
}
