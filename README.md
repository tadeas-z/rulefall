# Rulefall

[![Tests](https://github.com/tadeas-z/rulefall/actions/workflows/test.yml/badge.svg)](https://github.com/tadeas-z/rulefall/actions/workflows/test.yml)

Rulefall finds the commit where a rule stopped fitting in Codex's startup context. It can happen even when nobody touched the file that contains the rule.

For example, a [Next.js formatting change](https://github.com/vercel/next.js/commit/5de43cc0db275f11c57d0e154ae3ebd6f350c94f) added 173 bytes to the root `AGENTS.md`. Codex shares its default 32,768-byte budget across files. When launched from `test/`, it could now read only 1,632 bytes of the unchanged [test instructions](https://github.com/vercel/next.js/blob/5de43cc0db275f11c57d0e154ae3ebd6f350c94f/test/AGENTS.md#L37), down from 1,805.

```text
test/AGENTS.md  (1 scope)
  173 additional bytes omitted · 1805 → 1632 visible bytes
  This file did not change. Free 173 bytes upstream to restore coverage.
  More space used by AGENTS.md
  First affected line: 34
```

Rulefall reads local Git objects and instruction files. No API key, model calls, telemetry or runtime packages. It never runs instructions found in Markdown.

## Try it

You'll need Node.js 20+ and Git. The demo replays the Next.js example with synthetic text and the original byte counts.

```sh
git clone https://github.com/tadeas-z/rulefall.git
cd rulefall
node cli.mjs demo
npm test
```

To use Rulefall in another repository, run `npm link` once in this checkout. You can also install the [release package](https://github.com/tadeas-z/rulefall/releases/tag/v0.1.0) directly.

```sh
npm install -g https://github.com/tadeas-z/rulefall/releases/download/v0.1.0/rulefall-0.1.0.tgz
```

In the repository you want to check, replace `apps/web` with the directory where you start Codex and use a phrase from your own instructions.

```sh
rulefall scan
rulefall diff HEAD
rulefall scan --cwd apps/web --contains "Run pnpm test"
rulefall trace --cwd apps/web --contains "Run pnpm test"
```

## Reproduce the Next.js case

In a Next.js checkout containing the commit and its parent, with Rulefall on your PATH, run the following. Both checks deliberately return 1. No checkout changes are made.

```sh
rulefall diff 5de43cc0db275f11c57d0e154ae3ebd6f350c94f~1 --at 5de43cc0db275f11c57d0e154ae3ebd6f350c94f --cwd test
rulefall trace --at 5de43cc0db275f11c57d0e154ae3ebd6f350c94f --limit 1 --cwd test --contains "Write fixtures that conform"
```

The phrase on line 37 needs 123 bytes freed before it to fit again. Recovering the entire previous prefix takes 173 bytes. The parent already had omissions, so a simple over-budget check would have failed on both revisions.

## Choose a check

| Command | Behavior |
|---|---|
| `scan` | Shows every directory with a recognized instruction file. Add `--strict` to fail on any omission. |
| `scan --contains TEXT` | Requires an exact, case-sensitive substring in a single selected file. Defaults to the repo root. |
| `diff BASE` | Fails on increased omitted byte counts per file or a new override shadowing a previously loaded sibling. Groups inherited losses. |
| `trace --contains TEXT` | Walks up to 100 relevant first-parent commits, newest first. Shows transitions between visible, cut, shadowed and absent. Fails when the phrase is currently unavailable. |
| `demo` | Runs the built-in size replay without a Git repository. |

Use `--at REF` to read a commit instead of the working tree. Trace always uses committed history and starts at HEAD by default. Use `--limit N` to change the trace window. Shallow clones, squash merges and renames limit historical evidence.

All checks accept `--json`, `--budget BYTES` and `--cwd DIR`. Use a repository-relative launch directory with forward slashes, e.g. `packages/ui`. A directory can be hypothetical. The CLI does not infer a launch directory from the file you edit. Exit codes are 0 for pass, 1 for a finding that fails the check and 2 for an input or Git error.

## Check pull requests

Save this as `.github/workflows/rulefall.yml`. The action compares the pull request base with GitHub's checked-out merge result. It only needs read access.

```yaml
name: Instruction coverage
on: pull_request
permissions:
  contents: read
jobs:
  coverage:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: tadeas-z/rulefall@afa77dee8e94af0d2c9eefa22da3d128ce78fd2c
```

For other events supply `base` explicitly. Optional inputs are `head` and `budget`. The runner needs Bash, Node 20+ and Git. For a required rule, add a separate `scan --contains` check with the CLI installed. A byte-count diff cannot catch a deletion or a same-size rewrite that displaces text.

## What the simulation covers

Rulefall models one trusted Git root and one launch directory using the [Codex discovery rules](https://developers.openai.com/codex/guides/agents-md/) and [loader implementation](https://github.com/openai/codex/blob/a860020ec048e088a55172e5d9f138225d547ad4/codex-rs/core/src/agents_md.rs). It selects `AGENTS.override.md` before `AGENTS.md` at each level, then reads root first with a shared default limit of 32,768 bytes. A blank selected prefix contributes no text. Line numbers refer to the first excluded byte.

- Working-tree checks use tracked and non-ignored untracked files. Git snapshots use committed bytes. Line-ending conversion can change the result.
- Use regular UTF-8 files. Linked instruction files cause an explicit error. Submodule contents, global instructions, custom fallback filenames, nested project markers and multi-environment budgets are outside this model.
- Local Codex configuration is not read. Pass a custom budget explicitly. For repeated phrases, the first selected occurrence wins. Use a distinct phrase for a specific rule.
- Visibility means startup inclusion. Codex may retrieve more files later. The tool cannot measure whether a model obeys an instruction.
- In an isolated trusted checkout you can cross-check locally with `codex debug prompt-input` on a compatible Codex CLI. Keep raw prompt output private.

## Evidence

In a December 2026 check, the simulated instruction text matched the project portion of Codex CLI 0.177.4 output for 86 launch directories and 54 historical snapshots. In 26 comparable Next.js revision pairs, five reduced the visible test instructions. Rulefall detected all five with the same byte counts and reported no additional losses for that file. This is a targeted compatibility test on selected cases. Other versions and layouts can behave differently.

## Publishing a release

After the first public npm release, a maintainer needs to connect [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) once. In the npm package settings for `rulefall`, select **GitHub Actions** and enter these values.

| npm setting | Value |
|---|---|
| Organization or user | `tadeas-z` |
| Repository | `rulefall` |
| Workflow filename | `publish.yml` |
| Environment | `npm` |
| Allowed actions | Enable direct `npm publish`. Leave separate dist-tag management off. |

No npm access token belongs in GitHub Secrets. The `npm` environment accepts version tags beginning with `v`. Only the publish job requests a short-lived identity token.

1. Bump `version` in `package.json` through a pull request. Merge after the checks pass.
2. To rehearse, open [Publish to npm](https://github.com/tadeas-z/rulefall/actions/workflows/publish.yml), choose **Run workflow** and select `main`. Manual runs test a local archive and never publish.
3. [Publish a GitHub Release](https://github.com/tadeas-z/rulefall/releases/new) from that commit with the matching tag, for example `v0.1.2` for `0.1.2`. Pushing a tag alone, saving a draft or publishing a prerelease won't publish to npm.

The workflow tests the release on Linux and Windows, then publishes the tested archive to the public npm registry. A fresh runner waits for `latest` to match the version and integrity hash, runs `npx --yes rulefall` in a sample Git repository and checks the demo's 173-byte loss.

If verification fails after publication, check npm before retrying. Re-run the original release workflow to verify an identical package again. A different archive at the same version fails the check. Fix the issue and release a new version.

## Contributing

Run `npm test` before sending a change. For a mismatch, include a minimal synthetic directory tree, Codex version, launch directory, budget and expected cutoff. Please remove private prompts and repository contents. New loader behavior should have a regression test.

MIT licensed.
