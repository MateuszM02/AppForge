# Changelog

All notable changes to AppForge are recorded here. Versions follow `package.json`.

## 0.6.2 — 2026-12-31

### Security, Correctness & State/Sync Safety
- Isolated untrusted query/doc text from ChatML special tokens in `yesRank()` (`tokenize(text, false)`) and added `disposeEncoders()` called on server shutdown and `prefetchModels()` teardown.
- Hardened `writeAtomic()` with `fsyncSync`, mode preservation, and Windows lock retries; added `quarantineSqliteDb()` across `hippo.db`, `github.db`, `skills.db`, and `reporadar.db` plus `BEGIN IMMEDIATE` and safe `ROLLBACK` guards.
- Added `MemoryService` in-process/cross-process lockfile, `checkpointAllRoots()` on MCP shutdown, `scanSyncConflicts()`, fixed `update()` capacity eviction and duplicate-match data loss, pinned priority in `consolidate()`, atomic `appendArchive` header creation, and `{ mtimeMs, size }` `PROJECT.json` caching.
- Protected corrupt `config.json` from silent overwrite in `setSetting()`/`resetSetting()`, blocked prototype keys in `merge()`, and validated `browser.port`, `repos.*` ratios/counts, and `skills.sources` entries.
- Hardened `validateBrowserUrl()` (trailing dots, `169.254.0.0/16`, `100.64.0.0/10`, `fc00::/7`, `fe80::/10`), added `st.isFile()` check to `browser_import_cookies`, tracked `inFlight` requests in `CamofoxManager` with POSIX `SIGKILL` fallback, rotated `appforge.log` at 5 MB, and fixed `discoverTopics`, `resolveProject`, `installPlugin`, `installSkillFiles`, `clients.ts`, and `runRepos` cleanup.

### Cross-OS Installers, Completions & CLI
- Wrapped `install.sh` in `main()`, added preflight tool checks (`curl`, `tar`, SHA-256 fallback), atomic backup-swap directory moves, `gitCommit` rebuild checks via `dist/build.json`, and `ZDOTDIR` support.
- Hardened `install.ps1` with non-ASCII-safe `appforge.cmd` + `appforge.ps1` shim, UTF-8 no-BOM reads/atomic writes for PS 5.1, `Swap-Directory`, `CI=1` handling, ARM64 detection, `$LASTEXITCODE` check, `ExecutionPolicy` warning, and `gitCommit`/bundle rebuild checks.
- Fixed `uninstall.sh` / `uninstall.ps1` to isolate explicit `--home` / `-HomeDir` from the user's global shim/profiles/clients, honor `CI=1`, wait for running servers to flush WALs, handle PS 5.1 UTF-8 and OneDrive/missing `LOCALAPPDATA`, and defer Windows `$nodeDir` cleanup past the Camoufox prompt.
- Fixed PowerShell `TabExpansion2` `--` flag completion, aligned 3-shell completions (`setup browser`, `skills sources`, `-h`/`--help`), and polished CLI exit codes (`--version --help`, `memory write` missing `--title`, `--body "---"`, `config path|reset --json`, `memory reset|path --json`, bad JSON exit 2, `.update-pending` marker, doctor cloud-sync conflict warnings, OneDrive profile scan in `manifest.ts`).

### Token Efficiency, Performance & Structure
- Aligned `MemoryService.recall()` token budget with the 400-char output cap, single-pass `stats()` archive sizing, pre-tokenized `consolidate()` pre-filter, capped `pipeline.ts` stats map, cached `warm()` skip, dead `licenceFilters` removal, `withTimeout()` timer cleanup, `installPlugin()` tree reuse, `skill_get` 12k cap on commands/agents, and `loadCommunityCatalog()` corrupt JSON guard.
- Trimmed all MCP tool descriptions to `<= 250` chars (`5595 -> 4210` chars / `1472 -> 1108` est. tokens, `-24.7%`, max `230` chars).
- Split `server/src/cli/domain.ts` into `domain-{flags,memory,skills,repos}.ts` + barrel, and extracted `memory/src/{lock,limits}.ts` from `memory/src/memory.ts`.
- Synced `README.md`, `RepoRadar/README.md`, `AGENTS.md`, `plugin/skills/{create-app,find-app}/SKILL.md`, `help.ts`, and narrowed `.claude/hooks/version-gate.py` explicit `git add` checks.

## 0.6.1 — 2026-12-28

### CLI & Help
- Added topic help for `serve`, `setup`, `register`, `unregister`, `update-check`, and `help`; `--help`/`-h` works anywhere before `--` without mutating state (including `doctor --fix --help` and `memory write|recall --help`).
- Guarded `TOPIC_HELP` lookups with `Object.hasOwn` so `help toString` and unknown topics exit `2` with typo hints; rejected extra args and unknown flags across lifecycle, setup, config, and domain commands.
- Added strict `parseFlags`/`intOpt`/`enumOpt` validation in `domain.ts`, rejecting empty/whitespace numeric flags and invalid `--scope`/`--kind`/`--client` values; fixed `skills install --project` scope default, manual-instruction exit code, `skills sources add|remove community`, `repos compare` per-repo error handling, `repos read` leading `/`, and `closeSkillBrowser()` cleanup.
- Made `doctor --home DIR` also isolate and restore `APPFORGE_MEMORY_DIR` so user memory outside `--home` is never touched.
- Prepend `path.dirname(process.execPath)` to `PATH` in `runNpm`; stop other private `node.exe` processes on Windows during `update`; detect Windows PowerShell profile paths in `writeInstallManifest`.

### Core Fixes
- `skill-browser`: `default: throw` in `skillDirs()`, cleanup `<dest>.appforge-tmp` on error, plugin root `SKILL.md` match, `try/catch` around `.mcp.json` parsing, and exported `closeSkillBrowser()`.
- `memory`: explicit scope validation in `write()`; recreate `MemoryService` when `APPFORGE_MEMORY_DIR` changes.
- `camofox-browser`: attach `child.once('error', ...)` after `spawn()` and fail fast in the startup poll loop.
- `skill-sources`: `try/catch` around `parseRepo` in `pluginLocation()`; strip trailing `/` from `p.skills` entries.
- `RepoRadar`: exported `close()` / `closeRadar()` registered via `ctx.onClose`, per-repo `try/catch` in `repo_compare`, fixed `repo_tree` `path: "/"` normalization, guarded `val == null` in `prisma-shim` comparisons, and `Object.hasOwn(models, rel)` in `include()`.
- `server`: added `NUMBER_BOUNDS` and `validateValue()` in `config.ts`, `Object.hasOwn(ENCODERS, key)` in `models.ts`, pre-cache `JSON.parse` and `ghTree` ref/name validation in `github.ts`, broken-symlink-safe `dirSize()` and case-insensitive Windows `isSafePathInside()` in `fs-utils.ts`, and atomic `.claude.json` editing on Windows `.cmd` in `clients.ts`.
- Build/scripts/hooks: wrote `dist/build.json` and `chmod 0755 dist/server/src/cli.js` in `build-reporadar.mjs`; fixed `unlinkSync` on POSIX in `eval-search.mjs`, `resolve_pools_dir()` / `shutil.which("claude")` in `eval-repo-finder.py`, and quote-stripping/context-manager fixes in `version-gate.py`.

### Installers, Uninstallers & Completions
- Added `skills sources` sub-actions to all three shell completions; fixed zsh `loadautofunc`/`compdef` guard; registered `appforge.cmd` and fixed `setup`/`--home`/`--project` completion in PowerShell.
- Updated `install.sh` / `install.ps1` to accept `CI=1`/`true`, use `codeload.github.com` archives, fetch `latest-v24.x/SHASUMS256.txt` directly, check `nodeMajor` in `dist/build.json`, configure zsh `compinit -i` + clear `~/.zcompdump*`, avoid `chcp 65001 >nul` in `appforge.cmd`, and handle Windows `$PROFILE` creation.
- Updated `uninstall.sh` / `uninstall.ps1` to skip `unregister all` when `--home`/`-HomeDir`/`APPFORGE_HOME` is set, never delete `APPFORGE_MEMORY_DIR`, use `ps -eo pid=,args=` on POSIX, check `Test-Path` after `Remove-Item`, and detach locked `$nodeDir` cleanup on Windows when `-SkipPid` is set.

## 0.6.0 — 2026-12-28

### Security & Correctness
- Guarded path traversal in `skill-browser` (`isSafePathInside`, reject `..`/`.`/`\`/`\0`), `server/src/github.ts` (`api.github.com` origin check, safe owner/repo/ref/path validation, bounded response & gunzip limits), and `memory` (`locate()` project key & id validation).
- Sent `CAMOFOX_ADMIN_KEY` / `x-admin-key` on Camofox `POST /stop`, cleared `idleTimer`, refreshed idle timeout after requests, enforced strict cookie domain suffix matching, capped cookie file size at 5 MB, and validated `http:`/`https:` URLs (blocking metadata hosts).
- Added `PRAGMA busy_timeout = 5000` and clean close/disconnect handlers across `github.db`, `skills.db`, and `reporadar.db`; wrapped `Catalog.removeSource` in a transaction.
- Fixed RepoRadar pipeline timeout, anonymous search `Authorization` header, `encoders.ts` cached-rejection recovery, generation-guarded idle `dispose()`, `modelIdleMinutes=0`, `prisma-shim` null/undefined sort order, and pre-finalist license filtering.
- Fixed `MemoryService.update()` to write replacement entries before forgetting the old entry; cleared cached rejections on init.
- Hardened `parseJsonc` trailing-comma stripping (string-aware), `registeredIn()` JSON key checks, Windows `claude.cmd` / macOS Homebrew `claude` discovery, `loadConfig()` mtime-based cache invalidation, and submodule `.git` config resolution.
- Upgraded vulnerable transitive npm dependencies via `npm audit fix` and overrides (`tar` 8.2.3, `minimatch` 11.0.28, `sharp` 0.35.6, `camoufox-js` `glob` 15.0.17) — `npm audit` reports 0 vulnerabilities.
- Hardened `install.sh` / `install.ps1` / `uninstall.sh` / `uninstall.ps1`: PowerShell 5.1 TLS 1.2 enforcement, UTF-8 no-BOM `appforge.cmd`, ZipSlip-safe archive extraction, `APPFORGE_HOME` support, Homebrew `PATH`, safe-by-default data retention (`[y/N]`, `--purge-data`), symlink-safe dotfile cleanup, and completion install/uninstall.

### Performance & Token Efficiency
- Compacted MCP `json()` tool payloads (`-31.2%` chars/tokens on sample output).
- Cached `PROJECT.json` by `mtimeMs` in `MemoryService` (cleared on `reset()`).
- Added bounded 8x concurrent downloads in skill installation, skipped unused `ghRaw` fetches for `mcp` items, capped `skill_get` output size/files, and defaulted `skills_sync` `force` to `false`.
- Pre-indexed repo trees in O(|tree|) via `indexTreeByDir` in `skill-sources/src/sync.ts`, lazily warmed the reranker at stage `rank`, capped and atomically wrote `github-topics.json`, and indexed `createdAt`/`enrichedAt` in `prisma-shim.ts`.

### Modularity & Shared Utilities
- Extracted `server/src/fs-utils.ts` (`writeAtomic`, `dirSize`, `isSafePathInside`, `readGitHeadInfo`), `server/src/tar.ts`, `memory/src/archive.ts`, and `skill-browser/src/installer.ts` with backward-compatible re-exports.
- Refactored `scripts/eval-repo-finder.py` `main()` into cohesive helper functions.

### Cross-OS CLI & Completions
- Added modular CLI commands under `server/src/cli/`: `version [--json]`, `status [--json]`, `doctor [--fix] [--json] [--home DIR]`, `update [--dry-run] [--force] [--quiet-notes]`, `uninstall [-y|--yes] [--keep-data] [--purge-data] [--keep-browser] [--home DIR]`, `completion <zsh|bash|pwsh>`, `help [command]` with typo suggestions, and `config reset` with diff/env markers.
- Added domain CLI commands: `memory recall|read|write|forget|reindex`, `skills search|get|install|lint|sources`, and `repos search|details|compare|tree|read`.
- Added `install-manifest.json` drift tracking, `CHANGELOG.md` delta release notes, and 3-shell completions in `completions/`.

## 0.5.1 — 2026-11-29

- Installers move a clean copy onto rewritten history when `git pull --ff-only` cannot fast-forward.
- Added `APPFORGE_MEMORY_DIR` to relocate only the memory folder.
- Added `.claude/hooks/version-gate.py` commit hook enforcing version sync.
