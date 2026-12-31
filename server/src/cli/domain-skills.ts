// Domain CLI handler: `appforge skills`.

import { loadConfig, setSetting, type SkillSourceConfig } from '../config.js';
import { CLIENTS, type Client } from '../../../skill-browser/src/installer.js';
import type { ItemKind } from '../../../skill-sources/src/catalog.js';
import { enumOpt, intOpt, parseFlags } from './domain-flags.js';

const SKILL_ITEM_KINDS = ['skill', 'plugin', 'command', 'agent', 'mcp'] as const;

export async function runSkills(sub: string | undefined, rest: string[]): Promise<number> {
  const parsed = parseFlags(
    rest,
    ['--kind', '--source', '--limit', '--client', '--scope', '--project'],
    ['--json', '--force', '--overwrite', '--accept-risks'],
  );
  if (typeof parsed === 'string') {
    console.error(`${parsed}. Run \`appforge help skills\`.`);
    return 2;
  }
  const wantJson = parsed.bools.has('--json');
  const { pos, values, bools } = parsed;
  const { closeSkillBrowser, skillBrowser } = await import('../../../skill-browser/src/tools.js');
  const { parseRepo } = await import('../github.js');
  const sb = skillBrowser();

  try {
    switch (sub) {
      case 'sync': {
        const res = await sb.sync({ force: bools.has('--force'), source: values.get('--source') });
        console.log(JSON.stringify(res, null, 2));
        return 0;
      }
      case 'list':
      case undefined:
        console.log(JSON.stringify(sb.status(), null, 2));
        return 0;
      case 'search': {
        const query = pos.join(' ');
        const kindRaw = values.get('--kind');
        const kind = kindRaw ? (enumOpt(kindRaw, SKILL_ITEM_KINDS, '--kind', 'skill') as ItemKind) : undefined;
        const hits = await sb.search(query, {
          kind,
          source: values.get('--source'),
          limit: intOpt(parsed, '--limit', undefined, 1),
        });
        if (wantJson) console.log(JSON.stringify(hits, null, 2));
        else if (!hits.length) console.log(`No skills match "${query}".`);
        else for (const h of hits) console.log(`- [${h.kind}] ${h.name} (${h.id}): ${h.description.slice(0, 120)}`);
        return 0;
      }
      case 'get':
      case 'show': {
        if (!pos[0]) {
          console.error('Usage: appforge skills get <id> [--json]');
          return 2;
        }
        console.log(JSON.stringify(await sb.details(pos[0]), null, 2));
        return 0;
      }
      case 'install': {
        if (!pos[0]) {
          console.error('Usage: appforge skills install <id> [--client vscode|claude|cursor|codex|gemini|generic] [--scope user|project] [--project DIR] [--overwrite] [--accept-risks] [--json]');
          return 2;
        }
        const client = enumOpt(values.get('--client'), CLIENTS, '--client', 'vscode') as Client;
        const explicitProject = values.get('--project');
        const scopeDefault: 'user' | 'project' = explicitProject ? 'project' : 'user';
        const scope = enumOpt(values.get('--scope'), ['user', 'project'] as const, '--scope', scopeDefault);
        const projectDir = explicitProject ?? (scope === 'project' ? process.cwd() : null);
        const res = await sb.install(pos[0], {
          client,
          scope,
          projectDir,
          overwrite: bools.has('--overwrite'),
          acceptRisks: bools.has('--accept-risks'),
        });
        console.log(JSON.stringify(res, null, 2));
        return res.installed === false && !res.note ? 1 : 0;
      }
      case 'lint': {
        if (!pos[0]) {
          console.error('Usage: appforge skills lint <path> [--json]');
          return 2;
        }
        const res = sb.lintPath(pos[0]);
        console.log(JSON.stringify(res, null, 2));
        return 0;
      }
      case 'sources': {
        const action = pos[0] ?? 'list';
        const sources = structuredClone(loadConfig().skills.sources);
        if (action === 'list') {
          console.log(JSON.stringify(sb.status().sources, null, 2));
          return 0;
        }
        const key = pos[1];
        if (!key) {
          console.error('Usage: appforge skills sources list | add <key> <owner/repo> [skills|marketplace] | enable|disable|remove <key>');
          return 2;
        }
        if (action === 'add') {
          if (key === 'community') {
            setSetting('skills.communityCatalog', true);
            console.log(JSON.stringify({ key, enabled: true }, null, 2));
            return 0;
          }
          if (!pos[2]) {
            console.error('Usage: appforge skills sources add <key> <owner/repo> [skills|marketplace]');
            return 2;
          }
          const { owner, repo } = parseRepo(pos[2]);
          const kind = enumOpt(pos[3], ['skills', 'marketplace'] as const, 'source kind', 'skills') as SkillSourceConfig['kind'];
          const next = [...sources.filter((s) => s.key !== key), { key, owner, repo, kind, enabled: true }];
          setSetting('skills.sources', next);
          console.log(JSON.stringify({ added: key, owner, repo, kind }, null, 2));
          return 0;
        }
        if (action === 'enable' || action === 'disable') {
          if (key === 'community') setSetting('skills.communityCatalog', action === 'enable');
          else {
            const hit = sources.find((s) => s.key === key);
            if (!hit) throw new Error(`Unknown source "${key}".`);
            hit.enabled = action === 'enable';
            setSetting('skills.sources', sources);
          }
          console.log(JSON.stringify({ key, enabled: action === 'enable' }, null, 2));
          return 0;
        }
        if (action === 'remove') {
          if (key === 'community') setSetting('skills.communityCatalog', false);
          else setSetting('skills.sources', sources.filter((s) => s.key !== key));
          sb.removeSourceData(key);
          console.log(JSON.stringify({ removed: key }, null, 2));
          return 0;
        }
        console.error(`Unknown skills sources action "${action}".`);
        return 2;
      }
      default:
        console.error(`Unknown skills subcommand "${sub}". Run \`appforge help skills\`.`);
        return 2;
    }
  } finally {
    closeSkillBrowser();
  }
}
