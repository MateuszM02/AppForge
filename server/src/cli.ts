#!/usr/bin/env node
// `appforge`: the MCP server (`appforge serve`) and cross-OS CLI commands.

import { runConfig } from './cli/config-cmd.js';
import { runMemory, runRepos, runSkills } from './cli/domain.js';
import { suggestCommand, TOPIC_HELP, topLevelHelp } from './cli/help.js';
import { runCompletion, runDoctor, runStatus, runUninstall, runUpdate, runVersion } from './cli/lifecycle.js';
import { runRegister, runSetup } from './cli/setup-cmd.js';
import { VERSION } from './version.js';

async function main(argv: string[]): Promise<number> {
  const [cmd, sub, ...rest] = argv;
  if (cmd && cmd !== 'help' && (sub === '--help' || sub === '-h') && TOPIC_HELP[cmd]) {
    console.log(TOPIC_HELP[cmd]);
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
      console.log(sub && TOPIC_HELP[sub] ? TOPIC_HELP[sub] : topLevelHelp());
      return 0;
    case 'version':
    case '--version':
    case '-v':
      return runVersion([sub, ...rest].filter(Boolean) as string[]);
    case 'status':
      return runStatus([sub, ...rest].filter(Boolean) as string[]);
    case 'doctor':
      return runDoctor([sub, ...rest].filter(Boolean) as string[]);
    case 'update':
      return runUpdate([sub, ...rest].filter(Boolean) as string[]);
    case 'uninstall':
      return runUninstall([sub, ...rest].filter(Boolean) as string[]);
    case 'completion':
      return runCompletion(sub);
    case 'register':
    case 'unregister':
      return runRegister(cmd, [sub, ...rest].filter(Boolean) as string[]);
    case 'setup':
      return runSetup(sub ?? 'all', rest[0]);
    case 'memory':
      return runMemory(sub, rest);
    case 'skills':
      return runSkills(sub, rest);
    case 'repos':
      return runRepos(sub, rest);
    case 'config':
      return runConfig(sub, rest);
    case 'update-check': {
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
    process.exit(1);
  },
);
