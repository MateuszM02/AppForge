// Domain CLI handler: `appforge memory`.

import { loadConfig } from '../config.js';
import { paths } from '../paths.js';
import { resolveProject } from '../project.js';
import { MEMORY_KINDS, type MemoryKind, type Scope } from '../../../memory/src/memory.js';
import { enumOpt, intOpt, parseFlags } from './domain-flags.js';
import { UsageError } from './help.js';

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
