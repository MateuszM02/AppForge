#!/usr/bin/env node
// `appforge`: the MCP server (`appforge serve`) and cross-OS CLI commands.

import { runConfig } from './cli/config-cmd.js';
import { runMemory, runRepos, runSkills } from './cli/domain.js';
import { suggestCommand, TOPIC_HELP, topLevelHelp, UsageError } from './cli/help.js';
import { runCompletion, runDoctor, runStatus, runUninstall, runUpdate, runVersion } from './cli/lifecycle.js';
import { runRegister, runSetup } from './cli/setup-cmd.js';
import { VERSION } from './version.js';

function hasHelpFlag(args: string[]): boolean {
  for (const a of args) {
    if (a === '--') return false;
    if (a === '--help' || a === '-h') return true;
  }
  return false;
}

async function main(argv: string[]): Promise<number> {
  const [cmd, sub, ...rest] = argv;
  const helpTopic = cmd === '--version' || cmd === '-v' ? 'version' : cmd;
  if (helpTopic && helpTopic !== 'help' && Object.hasOwn(TOPIC_HELP, helpTopic) && hasHelpFlag(argv.slice(1))) {
    console.log(TOPIC_HELP[helpTopic]);
    return 0;
  }
  switch (cmd) {
    case 'serve': {
      const { serve } = await import('./mcp.js');
      await serve();
      return -1; // keep running
    }
    case undefined:
    case '--help':
    case '-h':
      console.log(topLevelHelp());
      return 0;
    case 'help':
      if (!sub) {
        console.log(topLevelHelp());
        return 0;
      }
      if (Object.hasOwn(TOPIC_HELP, sub)) {
        console.log(TOPIC_HELP[sub]);
        return 0;
      }
      {
        const hint = suggestCommand(sub);
        console.error(`Unknown command "${sub}".${hint ? ` Did you mean "${hint}"?` : ''}\n\n${topLevelHelp()}`);
        return 2;
      }
    case 'version':
    case '--version':
    case '-v':
      return runVersion(argv.slice(1));
    case 'status':
      return runStatus(argv.slice(1));
    case 'doctor':
      return runDoctor(argv.slice(1));
    case 'update':
      return runUpdate(argv.slice(1));
    case 'uninstall':
      return runUninstall(argv.slice(1));
    case 'completion':
      return runCompletion(sub, rest);
    case 'register':
    case 'unregister':
      return runRegister(cmd, argv.slice(1));
    case 'setup':
      return runSetup(sub ?? 'all', rest[0], rest.slice(1));
    case 'memory':
      return runMemory(sub, rest);
    case 'skills':
      return runSkills(sub, rest);
    case 'repos':
      return runRepos(sub, rest);
    case 'config':
      return runConfig(sub, rest);
    case 'update-check': {
      if (argv.slice(1).length > 0) {
        console.error(`Unknown option "${argv[1]}".\n\n${TOPIC_HELP['update-check']}`);
        return 2;
      }
      const { fetchLatestVersion, updateCommand } = await import('./update-check.js');
      const { compareVersions } = await import('./version.js');
      const latest = await fetchLatestVersion();
      if (!latest) console.log(`AppForge ${VERSION}. Could not reach GitHub.`);
      else if (compareVersions(latest, VERSION) > 0) console.log(`AppForge ${VERSION}; ${latest} is available. Update with: ${updateCommand()}`);
      else console.log(`AppForge ${VERSION} is up to date.`);
      return 0;
    }
    default: {
      const hint = suggestCommand(cmd);
      console.error(`Unknown command "${cmd}".${hint ? ` Did you mean "${hint}"?` : ''}\n\n${topLevelHelp()}`);
      return 2;
    }
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exit(code);
  },
  (e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(e instanceof UsageError ? 2 : 1);
  },
);
