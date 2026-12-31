# AppForge: working rules

AppForge (a local MCP server in TypeScript/Node) by MateuszM02. These rules are for people and AI agents changing
this repository; the user-facing docs are in README.md.

## Git

- Commit as the owner: MateuszM02, with the e-mail from git config. One logical change per commit; the message says
  what changed and why.
- Push only after the change is verified (build + relevant tests + the change itself exercised, e.g. with
  `npm run smoke` or a real client), and say what was verified.
- No GitHub Actions / CI: tests run locally, and only the ones a change needs.

## Version

- `package.json` is the version source of truth. **Every commit that changes the app** (anything except docs, tests
  and these rule files) bumps it: `0.1.0` -> `0.2.0` (or `0.1.1` for a fix). The installers rebuild only when it
  changed, and running servers warn when the folder or GitHub has a newer one.
- Keep `package-lock.json` and `plugin/.claude-plugin/plugin.json` at the same version, and add a matching `## X.Y.Z` heading in `CHANGELOG.md`.
- For Claude Code, `.claude/hooks/version-gate.py` checks this on `git commit`: an app change needs a version newer
  than the pushed one, with `package-lock.json` and `plugin.json` equal to it. It compares against the pushed
  version, so it catches a missing bump before each push rather than in every commit.

## Code

- Vendored upstream code lives in `*/upstream/` and is not edited; adapt it from the outside (AppForge's own
  `src/` next to it, the bundler rewrites in `scripts/build-reporadar.mjs`). If an upstream file must change,
  list it in that folder's `UPSTREAM.md`. Update with `node scripts/sync-upstream.mjs <part>`.
- stdout belongs to the MCP transport: log with `logger()` (stderr), never `console.log` in server code.
- Tool descriptions, instructions and prompts must work with any LLM: plain words, no model-specific features.
- Every user-visible path or setting goes through `server/src/paths.ts` / `server/src/config.ts`; user data never
  goes into the code folder or the current directory.

## Build and test

```
npm ci && npm run build      # Node 22.16+; the installer's private Node is in %LOCALAPPDATA%\AppForge\node
npm run typecheck            # strict tsc check without emitting
npm test                     # unit tests, seconds
python3 -I path/to/cross-os-cli-kit/scripts/check_cli_parity.py .   # optional CLI parity check
node scripts/smoke.mjs <groups>   # memory skills repos browser forge; real services; temp data folder
node scripts/eval-search.mjs      # repo_search quality on tests/search-gold.json; GitHub answers and model outputs are cached
```

`repo_search` needs a GitHub login (`gh auth login` or `GITHUB_TOKEN`); the browser step needs
`appforge setup browser`.
