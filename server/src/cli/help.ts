// Top-level help, per-command help, and closest-command suggestions for `appforge`.

import { dataDir } from '../paths.js';
import { VERSION } from '../version.js';

export class UsageError extends Error {}

export const COMMAND_NAMES = [
  'serve',
  'version',
  'status',
  'doctor',
  'update',
  'update-check',
  'uninstall',
  'completion',
  'register',
  'unregister',
  'setup',
  'config',
  'memory',
  'skills',
  'repos',
  'help',
] as const;

export function topLevelHelp(): string {
  return `AppForge ${VERSION}: one local MCP server that helps AI agents find, create and improve apps.

Usage: appforge <command> [options]

Lifecycle:
  serve                         run the MCP server on stdio (for VS Code / Claude Code)
  version [--json]              show version, git commit/branch, and install-manifest drift
  status [--json]               show full status (same data as forge_status)
  doctor [--fix] [--json] [--home DIR]
                                run health checks (exit 0 ok/warn, 1 fail); --fix repairs safe drift
  update [--dry-run] [--force] [--quiet-notes]
                                pull updates, rebuild if needed, and show CHANGELOG delta notes
  update-check                  compare with the newest version on GitHub
  uninstall [-y|--yes] [--keep-data] [--purge-data] [--keep-browser] [--home DIR]
                                remove managed setup (keeps memory/settings by default)
  completion <zsh|bash|pwsh>    print shell completion script
  register [clients]            add AppForge to vscode, claude or all (default all)
  unregister [clients]          remove AppForge from MCP clients
  setup [browser|models|all] [small|balanced|best]
                                download Camoufox (~300 MB) and repo-search models
  help [command]                show help for a command

Data & Tools:
  config list|get|set|reset|path [--json]
  memory stats|list|recall|read|write|forget|consolidate|reindex|reset|path [--json]
  skills sync|list|search|get|show|install|lint|sources [--json]
  repos  search|details|compare|tree|read [--json]

Settings, memory and caches live in ${dataDir()}`;
}

export const TOPIC_HELP: Record<string, string> = {
  serve: 'appforge serve\nRuns the AppForge MCP server on stdio (launched by VS Code, Claude Code, Cursor, etc.).',
  setup: 'appforge setup [browser|models|all] [small|balanced|best]\nDownloads the Camoufox browser (~300 MB) and/or repo-search models (0.2 / 1.2 / 2.6 GB).',
  register: 'appforge register [vscode|claude|all]\nRegisters the AppForge MCP server in supported clients and prints the snippet for others.',
  unregister: 'appforge unregister [vscode|claude|all]\nRemoves the AppForge MCP server from supported clients.',
  'update-check': 'appforge update-check\nChecks GitHub for a newer AppForge release without changing local files.',
  help: 'appforge help [command]\nShows top-level help or help for a specific command.',
  version: 'appforge version [--json]\nPrints built version, repo version, git commit/branch, and manifest drift warnings.',
  status: 'appforge status [--json]\nShows installed components, GitHub quota, model profile, memory limits, and skill sources.',
  doctor: 'appforge doctor [--fix] [--json] [--home DIR]\nChecks pipeline build, GitHub login, models, Camoufox, memory, client registrations, and completions.\n--fix cleans stale .appforge-tmp dirs, rebuilds memory/INDEX.md, and refreshes install-manifest.json.',
  update: 'appforge update [--dry-run] [--force] [--quiet-notes]\nUpdates a git install via fast-forward pull, rebuilds when version changed, and prints delta CHANGELOG notes.',
  uninstall: 'appforge uninstall [-y|--yes] [--keep-data] [--purge-data] [--keep-browser] [--home DIR]\nRuns uninstall.sh / uninstall.ps1 with the given flags. Keeps memory and config.json by default.',
  completion: 'appforge completion <zsh|bash|pwsh>\nOutputs the completion script for zsh, bash, or PowerShell.',
  config: 'appforge config list [--json] | get <key> [--json] | set <key> <value> | reset [key|all] [--json] | path [--json]\nIn text list mode, "*" marks config.json overrides and "[env: ...]" marks active env overrides.',
  memory: `appforge memory <subcommand>
  stats [--json]
  list [--json]
  recall <query> [--scope all|global|project] [--project DIR|NAME] [--limit N] [--budget N] [--json]
  read <id> [--json]
  write --title <text> [--body <text>] [--kind fact|lesson|decision|preference|pattern|pitfall]
        [--scope global|project] [--project DIR|NAME] [--tags a,b] [--pinned] [--json]
  forget <id> [--json]
  consolidate [--json]
  reindex [--json]
  reset [--empty] [--json]
  path [--json]`,
  skills: `appforge skills <subcommand>
  sync [--force] [--json]
  list [--json]
  search <query> [--kind skill|plugin|command|agent|mcp] [--source KEY] [--limit N] [--json]
  get|show <id> [--json]
  install <id> [--client vscode|claude|cursor|codex|gemini|generic] [--scope user|project]
          [--project DIR] [--overwrite] [--accept-risks] [--json]
  lint <path> [--json]
  sources [list | add <key> <owner/repo> [skills|marketplace] | enable <key> | disable <key> | remove <key>] [--json]`,
  repos: `appforge repos <subcommand>
  search <need> [--language L] [--license MIT,Apache-2.0] [--min-stars N] [--pushed-within N] [--wait N] [--json]
  details <owner/repo> [--json]
  compare <owner/repo> <owner/repo> [...] [--json]
  tree <owner/repo> [--path SUB] [--depth N] [--ref REF] [--json]
  read <owner/repo> <filePath> [--ref REF] [--json]`,
};

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i]![0] = i;
  for (let j = 0; j <= n; j++) dp[0]![j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + cost);
    }
  }
  return dp[m]![n]!;
}

export function suggestCommand(input: string): string | null {
  let best: string | null = null;
  let bestDist = 3;
  for (const name of COMMAND_NAMES) {
    const d = levenshtein(input.toLowerCase(), name);
    if (d < bestDist) {
      bestDist = d;
      best = name;
    }
  }
  return best;
}
