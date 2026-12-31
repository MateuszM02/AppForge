// Domain CLI commands: memory, skills, repos.

import { loadConfig, setSetting, type SkillSourceConfig } from '../config.js';
import { UsageError } from './help.js';
import { paths } from '../paths.js';
import { resolveProject } from '../project.js';
import { MEMORY_KINDS, type MemoryKind, type Scope } from '../../../memory/src/memory.js';
import { CLIENTS, type Client } from '../../../skill-browser/src/installer.js';
import type { ItemKind } from '../../../skill-sources/src/catalog.js';

const SKILL_ITEM_KINDS = ['skill', 'plugin', 'command', 'agent', 'mcp'] as const;

interface ParsedFlags {
  values: Map<string, string>;
  bools: Set<string>;
  pos: string[];
}

function parseFlags(args: string[], valueFlags: string[], boolFlags: string[]): ParsedFlags | string {
  const vSet = new Set(valueFlags);
  const bSet = new Set(boolFlags);
  const values = new Map<string, string>();
  const bools = new Set<string>();
  const pos: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') {
      pos.push(...args.slice(i + 1));
      break;
    }
    if (vSet.has(a)) {
      if (i + 1 >= args.length) {
        return `Missing value for ${a}`;
      }
      const next = args[i + 1]!;
      if (next !== '--' && (vSet.has(next) || bSet.has(next))) {
        return `Missing value for ${a}`;
      }
      values.set(a, next);
      i++;
      continue;
    }
    const eq = a.indexOf('=');
    if (eq > 0 && vSet.has(a.slice(0, eq))) {
      values.set(a.slice(0, eq), a.slice(eq + 1));
      continue;
    }
    if (bSet.has(a)) {
      bools.add(a);
      continue;
    }
    if (a.startsWith('-')) return `Unknown option "${a}"`;
    pos.push(a);
  }
  return { values, bools, pos };
}

function intOpt(parsed: ParsedFlags, flag: string, fallback?: number, min = 1): number | undefined {
  if (!parsed.values.has(flag)) return fallback;
  const raw = parsed.values.get(flag)!;
  if (raw.trim() === '') throw new UsageError(`Invalid value "${raw}" for ${flag}: expected an integer >= ${min}.`);
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) {
    throw new UsageError(`Invalid value "${raw}" for ${flag}: expected an integer >= ${min}.`);
  }
  return n;
}

function enumOpt<T extends string>(raw: string | undefined, allowed: readonly T[], label: string, fallback: T): T {
  const v = raw ?? fallback;
  if (!(allowed as readonly string[]).includes(v)) {
    throw new UsageError(`Invalid ${label} "${v}": use ${allowed.join(', ')}.`);
  }
  return v as T;
}

export async function runMemory(sub: string | undefined, rest: string[]): Promise<number> {
  const parsed = parseFlags(
    rest,
    ['--scope', '--project', '--limit', '--budget', '--kind', '--title', '--body', '--tags'],
    ['--json', '--pinned', '--empty'],
  );
  if (typeof parsed === 'string') {
    console.error(`${parsed}. Run \`appforge help memory\`.`);
    return 2;
  }
  const wantJson = parsed.bools.has('--json');
  const { pos, values, bools } = parsed;
  const { memoryService } = await import('../../../memory/src/tools.js');
  const mem = await memoryService({ config: loadConfig });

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
      const scope = enumOpt(values.get('--scope'), ['all', 'global', 'project'] as const, '--scope', 'all') as Scope | 'all';
      const project = scope === 'global' ? undefined : resolveProject(values.get('--project'), []);
      const limit = intOpt(parsed, '--limit', 10, 1)!;
      const budgetTokens = intOpt(parsed, '--budget', loadConfig().memory.recallBudgetTokens, 1)!;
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
      const title = (values.get('--title') ?? '').trim();
      if (!title) throw new UsageError('Usage: appforge memory write --title <title> [--body <body>] [--kind K] [--scope global|project]');
      const body = values.get('--body') ?? '';
      const kind = enumOpt(values.get('--kind'), MEMORY_KINDS, '--kind', 'fact') as MemoryKind;
      const scope = enumOpt(values.get('--scope'), ['global', 'project'] as const, '--scope', 'global') as Scope;
      const project = scope === 'project' ? resolveProject(values.get('--project'), []) : undefined;
      const tagsRaw = values.get('--tags');
      const tags = tagsRaw ? tagsRaw.split(',').map((t) => t.trim()).filter(Boolean) : undefined;
      const pinned = bools.has('--pinned');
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
      const n = await mem.reset({ empty: bools.has('--empty') });
      if (wantJson) console.log(JSON.stringify({ removed: n, empty: bools.has('--empty') }));
      else console.log(`Removed ${n} memories.${bools.has('--empty') ? '' : ' The starter guidelines were added again.'}`);
      return 0;
    }
    case 'path':
      if (wantJson) console.log(JSON.stringify({ path: paths.memory }));
      else console.log(paths.memory);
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

export async function runRepos(sub: string | undefined, rest: string[]): Promise<number> {
  const parsed = parseFlags(
    rest,
    ['--language', '--license', '--min-stars', '--pushed-within', '--wait', '--path', '--depth', '--ref'],
    ['--json'],
  );
  if (typeof parsed === 'string') {
    console.error(`${parsed}. Run \`appforge help repos\`.`);
    return 2;
  }
  const wantJson = parsed.bools.has('--json');
  const { pos, values } = parsed;
  const { closeGithubCache, ghHeadSha, ghRaw, ghTree, parseRepo } = await import('../github.js');
  let closeRadarFn: (() => Promise<void>) | null = null;
  try {
    switch (sub) {
    case 'search': {
      const need = pos.join(' ').trim();
      if (!need) {
        console.error('Usage: appforge repos search <need> [--language L] [--license MIT,Apache-2.0] [--min-stars N] [--pushed-within N] [--wait N] [--json]');
        return 2;
      }
      const minStars = intOpt(parsed, '--min-stars', undefined, 0) ?? null;
      const pushedWithinDays = intOpt(parsed, '--pushed-within', undefined, 1) ?? null;
      const waitSec = intOpt(parsed, '--wait', loadConfig().repos.waitSeconds, 0)!;
      const licenseArg = values.get('--license');
      const { closeRadar, getSearch, startSearch } = await import('../../../RepoRadar/src/radar.js');
      closeRadarFn = closeRadar;
      const id = await startSearch(need, {
        language: values.get('--language') ?? null,
        minStars,
        pushedWithinDays,
        license: licenseArg ? licenseArg.split(',').map((l) => l.trim()).filter(Boolean) : undefined,
      });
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
      const { closeRadar, radar } = await import('../../../RepoRadar/src/radar.js');
      closeRadarFn = closeRadar;
      const d = await (await radar()).repoDetails(`${owner}/${repo}`);
      console.log(JSON.stringify(d, null, 2));
      return d ? 0 : 1;
    }
    case 'compare': {
      if (pos.length < 2) {
        console.error('Usage: appforge repos compare <owner/repo> <owner/repo> [...] [--json]');
        return 2;
      }
      const { closeRadar, radar } = await import('../../../RepoRadar/src/radar.js');
      closeRadarFn = closeRadar;
      const r = await radar();
      const out = await Promise.all(
        pos.map(async (ref) => {
          try {
            const { owner, repo } = parseRepo(ref);
            return { repo: `${owner}/${repo}`, details: await r.repoDetails(`${owner}/${repo}`) };
          } catch (e) {
            return { repo: ref, error: e instanceof Error ? e.message : String(e) };
          }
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
      const subPath = (values.get('--path') ?? '').replace(/^\/+|\/+$/g, '');
      const maxDepth = intOpt(parsed, '--depth', 3, 1)!;
      const sha = await ghHeadSha(owner, repo, values.get('--ref') ?? 'HEAD');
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
      const ref = values.get('--ref') ?? 'HEAD';
      const filePath = pos[1].replace(/^\/+/, '');
      const content = await ghRaw(owner, repo, ref, filePath);
      if (content === null) {
        console.error(`File not found: ${owner}/${repo}@${ref}:${filePath}`);
        return 1;
      }
      if (wantJson) console.log(JSON.stringify({ repo: `${owner}/${repo}`, ref, path: filePath, content }, null, 2));
      else process.stdout.write(content);
      return 0;
    }
    default:
      console.error(`Unknown repos subcommand "${sub}". Run \`appforge help repos\`.`);
      return 2;
    }
  } finally {
    if (closeRadarFn) await closeRadarFn().catch(() => undefined);
    closeGithubCache();
  }
}
