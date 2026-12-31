// Domain CLI handler: `appforge repos`.

import { loadConfig } from '../config.js';
import { intOpt, parseFlags } from './domain-flags.js';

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
