// Domain CLI commands: memory, skills, repos.

import { loadConfig, setSetting, type SkillSourceConfig } from '../config.js';
import { paths } from '../paths.js';
import { resolveProject } from '../project.js';
import type { MemoryKind, Scope } from '../../../memory/src/memory.js';
import type { Client } from '../../../skill-browser/src/installer.js';
import type { ItemKind } from '../../../skill-sources/src/catalog.js';

function flagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  const pref = args.find((a) => a.startsWith(flag + '='));
  return pref ? pref.slice(flag.length + 1) : undefined;
}

function intFlag(args: string[], flag: string, fallback?: number, min = 1): number | undefined {
  const raw = flagValue(args, flag);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) {
    throw new Error(`Invalid value "${raw}" for ${flag}: expected an integer >= ${min}.`);
  }
  return n;
}

function positionals(args: string[], valueFlags: string[]): string[] {
  const out: string[] = [];
  const vf = new Set(valueFlags);
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') {
      out.push(...args.slice(i + 1));
      break;
    }
    if (vf.has(a)) {
      i++;
      continue;
    }
    if (a.startsWith('--')) continue;
    out.push(a);
  }
  return out;
}

export async function runMemory(sub: string | undefined, rest: string[]): Promise<number> {
  const wantJson = rest.includes('--json');
  const { memoryService } = await import('../../../memory/src/tools.js');
  const mem = await memoryService({ config: loadConfig });
  const vFlags = ['--scope', '--project', '--limit', '--budget', '--kind', '--title', '--body', '--tags'];
  const pos = positionals(rest, vFlags);

  switch (sub) {
    case 'list': {
      const items = mem.list().sort((a, b) => b.strength - a.strength);
      if (wantJson) console.log(JSON.stringify(items, null, 2));
      else for (const i of items) console.log(`[${i.kind}] ${i.title}  (${i.id}, ${i.strength})`);
      return 0;
    }
    case 'recall': {
      const query = pos.join(' ').trim();
      if (!query) {
        console.error('Usage: appforge memory recall <query> [--scope all|global|project] [--project DIR|NAME] [--limit N] [--budget N] [--json]');
        return 2;
      }
      const scope = (flagValue(rest, '--scope') ?? 'all') as Scope | 'all';
      const projectArg = flagValue(rest, '--project');
      const project = scope === 'global' ? undefined : resolveProject(projectArg, []);
      const limit = intFlag(rest, '--limit', 10, 1)!;
      const budgetTokens = intFlag(rest, '--budget', loadConfig().memory.recallBudgetTokens, 1)!;
      const hits = await mem.recall({ query, scope, project, limit, budgetTokens });
      if (wantJson) console.log(JSON.stringify(hits, null, 2));
      else if (!hits.length) console.log('No matching memories.');
      else for (const i of hits) console.log(`- [${i.kind}] ${i.title} (${i.id}, strength ${i.strength})`);
      return 0;
    }
    case 'read': {
      if (!pos[0]) {
        console.error('Usage: appforge memory read <id> [--json]');
        return 2;
      }
      const item = mem.read(pos[0]);
      if (wantJson) console.log(JSON.stringify(item, null, 2));
      else console.log(`[${item.kind}] ${item.title} (${item.id})\n${item.body}`);
      return 0;
    }
    case 'write': {
      const title = flagValue(rest, '--title') ?? '';
      const body = flagValue(rest, '--body') ?? '';
      const kind = (flagValue(rest, '--kind') ?? 'fact') as MemoryKind;
      const scope = (flagValue(rest, '--scope') ?? 'global') as Scope;
      const projectArg = flagValue(rest, '--project');
      const project = scope === 'project' ? resolveProject(projectArg, []) : undefined;
      const tagsRaw = flagValue(rest, '--tags');
      const tags = tagsRaw ? tagsRaw.split(',').map((t) => t.trim()).filter(Boolean) : undefined;
      const pinned = rest.includes('--pinned');
      const res = await mem.write({ kind, title, body, scope, project, tags, pinned });
      if (wantJson) console.log(JSON.stringify(res, null, 2));
      else console.log(res.duplicateOf ? `Merged with existing memory ${res.duplicateOf}` : `Saved memory ${res.id}`);
      return 0;
    }
    case 'forget': {
      if (!pos[0]) {
        console.error('Usage: appforge memory forget <id> [--json]');
        return 2;
      }
      await mem.forget(pos[0]);
      if (wantJson) console.log(JSON.stringify({ forgotten: pos[0] }));
      else console.log(`Forgot ${pos[0]}.`);
      return 0;
    }
    case 'consolidate':
      console.log(JSON.stringify(await mem.consolidate(), null, 2));
      return 0;
    case 'reindex': {
      mem.writeIndex();
      if (wantJson) console.log(JSON.stringify({ reindexed: true, path: paths.memory }));
      else console.log(`Rebuilt INDEX.md in ${paths.memory}`);
      return 0;
    }
    case 'reset': {
      const n = await mem.reset({ empty: rest.includes('--empty') });
      console.log(`Removed ${n} memories.${rest.includes('--empty') ? '' : ' The starter guidelines were added again.'}`);
      return 0;
    }
    case 'path':
      console.log(paths.memory);
      return 0;
    case 'stats':
    case undefined:
      console.log(JSON.stringify(mem.stats(), null, 2));
      return 0;
    default:
      console.error(`Unknown memory subcommand "${sub}". Run \`appforge help memory\`.`);
      return 2;
  }
}

export async function runSkills(sub: string | undefined, rest: string[]): Promise<number> {
  const wantJson = rest.includes('--json');
  const { skillBrowser } = await import('../../../skill-browser/src/tools.js');
  const { parseRepo } = await import('../github.js');
  const sb = skillBrowser();
  const vFlags = ['--kind', '--source', '--limit', '--client', '--scope', '--project'];
  const pos = positionals(rest, vFlags);

  try {
    switch (sub) {
      case 'sync': {
        const res = await sb.sync({ force: rest.includes('--force'), source: flagValue(rest, '--source') });
        console.log(JSON.stringify(res, null, 2));
        return 0;
      }
      case 'list':
      case undefined:
        console.log(JSON.stringify(sb.status(), null, 2));
        return 0;
      case 'search': {
        const query = pos.join(' ');
        const hits = await sb.search(query, {
          kind: flagValue(rest, '--kind') as ItemKind | undefined,
          source: flagValue(rest, '--source'),
          limit: intFlag(rest, '--limit', undefined, 1),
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
        const client = (flagValue(rest, '--client') ?? 'vscode') as Client;
        const scope = (flagValue(rest, '--scope') ?? 'user') as 'user' | 'project';
        const projectDir = flagValue(rest, '--project') ?? (scope === 'project' ? process.cwd() : null);
        const res = await sb.install(pos[0], {
          client,
          scope,
          projectDir,
          overwrite: rest.includes('--overwrite'),
          acceptRisks: rest.includes('--accept-risks'),
        });
        console.log(JSON.stringify(res, null, 2));
        return res.installed === false && !res.needsConfirmation ? 1 : 0;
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
        const sources = [...loadConfig().skills.sources];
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
          if (!pos[2]) {
            console.error('Usage: appforge skills sources add <key> <owner/repo> [skills|marketplace]');
            return 2;
          }
          const { owner, repo } = parseRepo(pos[2]);
          const kind = (pos[3] === 'marketplace' ? 'marketplace' : 'skills') as SkillSourceConfig['kind'];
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
          setSetting('skills.sources', sources.filter((s) => s.key !== key));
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
    sb.close();
  }
}

export async function runRepos(sub: string | undefined, rest: string[]): Promise<number> {
  const wantJson = rest.includes('--json');
  const vFlags = ['--language', '--license', '--min-stars', '--pushed-within', '--wait', '--path', '--depth', '--ref'];
  const pos = positionals(rest, vFlags);
  const { ghHeadSha, ghRaw, ghTree, parseRepo } = await import('../github.js');

  switch (sub) {
    case 'search': {
      const need = pos.join(' ').trim();
      if (!need) {
        console.error('Usage: appforge repos search <need> [--language L] [--license MIT,Apache-2.0] [--min-stars N] [--pushed-within N] [--wait N] [--json]');
        return 2;
      }
      const { getSearch, startSearch } = await import('../../../RepoRadar/src/radar.js');
      const licenseArg = flagValue(rest, '--license');
      const id = await startSearch(need, {
        language: flagValue(rest, '--language') ?? null,
        minStars: intFlag(rest, '--min-stars', undefined, 0) ?? null,
        pushedWithinDays: intFlag(rest, '--pushed-within', undefined, 1) ?? null,
        license: licenseArg ? licenseArg.split(',').map((l) => l.trim()).filter(Boolean) : undefined,
      });
      const waitSec = intFlag(rest, '--wait', loadConfig().repos.waitSeconds, 0)!;
      const deadline = Date.now() + waitSec * 1000;
      let s = await getSearch(id);
      while (s && s.status !== 'completed' && s.status !== 'failed' && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1500));
        s = await getSearch(id);
      }
      if (!s) {
        console.error(`Search ${id} disappeared.`);
        return 1;
      }
      if (wantJson) console.log(JSON.stringify(s, null, 2));
      else if (s.status !== 'completed') console.log(`Search ${id} status: ${s.status} (${s.stage ?? ''}, ${s.progress}%)`);
      else for (const r of s.results) console.log(`#${r.rank} ${r.repo.fullName} (${r.repo.language ?? 'n/a'}, ${r.repo.license ?? 'no-license'}) — ${r.repo.description ?? ''}`);
      return s.status === 'failed' ? 1 : 0;
    }
    case 'details': {
      if (!pos[0]) {
        console.error('Usage: appforge repos details <owner/repo> [--json]');
        return 2;
      }
      const { owner, repo } = parseRepo(pos[0]);
      const { radar } = await import('../../../RepoRadar/src/radar.js');
      const d = await (await radar()).repoDetails(`${owner}/${repo}`);
      console.log(JSON.stringify(d, null, 2));
      return d ? 0 : 1;
    }
    case 'compare': {
      if (pos.length < 2) {
        console.error('Usage: appforge repos compare <owner/repo> <owner/repo> [...] [--json]');
        return 2;
      }
      const { radar } = await import('../../../RepoRadar/src/radar.js');
      const r = await radar();
      const out = await Promise.all(
        pos.map(async (ref) => {
          const { owner, repo } = parseRepo(ref);
          return { repo: `${owner}/${repo}`, details: await r.repoDetails(`${owner}/${repo}`) };
        }),
      );
      console.log(JSON.stringify(out, null, 2));
      return 0;
    }
    case 'tree': {
      if (!pos[0]) {
        console.error('Usage: appforge repos tree <owner/repo> [--path SUB] [--depth N] [--ref REF] [--json]');
        return 2;
      }
      const { owner, repo } = parseRepo(pos[0]);
      const subPath = (flagValue(rest, '--path') ?? '').replace(/^\/+|\/+$/g, '');
      const maxDepth = intFlag(rest, '--depth', 3, 1)!;
      const sha = await ghHeadSha(owner, repo, flagValue(rest, '--ref') ?? 'HEAD');
      const entries = (await ghTree(owner, repo, sha)).filter((e) => {
        if (subPath && !e.path.startsWith(subPath + '/') && e.path !== subPath) return false;
        const rel = subPath ? e.path.slice(subPath.length).replace(/^\//, '') : e.path;
        return rel.split('/').length <= maxDepth;
      });
      if (wantJson) console.log(JSON.stringify(entries, null, 2));
      else for (const e of entries) console.log(`${e.type === 'tree' ? 'd' : '-'} ${e.path}`);
      return 0;
    }
    case 'read': {
      if (!pos[0] || !pos[1]) {
        console.error('Usage: appforge repos read <owner/repo> <filePath> [--ref REF] [--json]');
        return 2;
      }
      const { owner, repo } = parseRepo(pos[0]);
      const ref = flagValue(rest, '--ref') ?? 'HEAD';
      const content = await ghRaw(owner, repo, ref, pos[1]);
      if (content === null) {
        console.error(`File not found: ${owner}/${repo}@${ref}:${pos[1]}`);
        return 1;
      }
      if (wantJson) console.log(JSON.stringify({ repo: `${owner}/${repo}`, ref, path: pos[1], content }, null, 2));
      else process.stdout.write(content);
      return 0;
    }
    default:
      console.error(`Unknown repos subcommand "${sub}". Run \`appforge help repos\`.`);
      return 2;
  }
}
