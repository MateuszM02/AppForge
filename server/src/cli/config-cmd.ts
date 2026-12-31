// `appforge config` subcommand handler (list with diff/env markers, get, set, reset, path).

import { configDiff, getSetting, loadConfig, resetSetting, setSetting } from '../config.js';
import { paths } from '../paths.js';

export async function runConfig(sub: string | undefined, rest: string[]): Promise<number> {
  const unknown = rest.find((a) => a.startsWith('-') && a !== '--json' && a !== '--');
  if (unknown && sub !== 'set') {
    console.error(`Unknown config flag "${unknown}". Run \`appforge help config\`.`);
    return 2;
  }
  const wantJson = rest.includes('--json');
  const args = rest.filter((a) => a !== '--json');
  switch (sub) {
    case 'get': {
      if (!args[0] || args.length > 1) {
        console.error('Usage: appforge config get <key> [--json]');
        return 2;
      }
      console.log(JSON.stringify(getSetting(args[0]), null, wantJson ? 0 : 2));
      return 0;
    }
    case 'set': {
      if (!args[0] || args[1] === undefined) {
        console.error('Usage: appforge config set <key> <value>');
        return 2;
      }
      const raw = args.slice(1).join(' ');
      let value: unknown = raw;
      if (/^[[{]/.test(raw.trim())) {
        try {
          value = JSON.parse(raw);
        } catch (e) {
          console.error(`Invalid JSON value for ${args[0]}: ${e instanceof Error ? e.message : String(e)}`);
          return 2;
        }
      }
      console.log(`${args[0]} = ${JSON.stringify(setSetting(args[0], value))}`);
      return 0;
    }
    case 'reset': {
      if (args.length > 1) {
        console.error('Usage: appforge config reset [key|all] [--json]');
        return 2;
      }
      const target = args[0] ?? 'all';
      resetSetting(target);
      if (wantJson) console.log(JSON.stringify({ reset: target }));
      else console.log(target === 'all' ? 'Reset all settings to defaults.' : `Reset ${target} to default.`);
      return 0;
    }
    case 'path':
      if (args.length > 0) {
        console.error('Usage: appforge config path [--json]');
        return 2;
      }
      if (wantJson) console.log(JSON.stringify({ path: paths.config }));
      else console.log(paths.config);
      return 0;
    case 'list':
    case undefined: {
      if (wantJson) {
        console.log(JSON.stringify(loadConfig(), null, 2));
        return 0;
      }
      const rows = configDiff();
      for (const r of rows) {
        const mark = r.modified ? '*' : ' ';
        const env = r.envVar ? `  [env: ${r.envVar}]` : '';
        console.log(`${mark} ${r.key} = ${JSON.stringify(r.value)}${env}`);
      }
      return 0;
    }
    default:
      console.error(`Unknown config subcommand "${sub}". Use: list, get, set, reset, path.`);
      return 2;
  }
}
