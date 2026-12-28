# Changelog

All notable changes to AppForge are recorded here. Versions follow `package.json`.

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
