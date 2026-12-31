// Archive and INDEX.md writers for AppForge memory stores.

import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from '../../server/src/fs-utils.js';
import type { MemoryItem, MemoryLimits } from './memory.js';

export function round(n: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

export function appendArchive(memoryDir: string, item: MemoryItem): void {
  const dir = path.join(memoryDir, 'archive');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${new Date().toISOString().slice(0, 7)}.md`);
  const where = item.scope === 'global' ? 'global' : `project ${item.project}`;
  const block = [
    `## ${item.title}`,
    '',
    `- id: ${item.id} (${where}), kind: ${item.kind}, tags: ${item.tags.join(', ') || '-'}`,
    `- created ${item.created}, last used ${item.lastUsed}, uses ${item.uses}, strength ${item.strength}`,
    `- archived ${new Date().toISOString()} because the memory limit was reached`,
    '',
    item.body,
    '',
  ].join('\n');
  const header = '# Archived AppForge memories\n\nEvicted by the size limit; not searched. Restore one by writing it again with memory_write.\n\n';
  try {
    const fd = fs.openSync(file, 'wx');
    try {
      fs.writeFileSync(fd, header);
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  fs.appendFileSync(file, block + '\n');
}

export function writeMemoryIndex(memoryDir: string, items: MemoryItem[], limits: MemoryLimits): void {
  try {
    const sorted = [...items].sort((a, b) => b.strength - a.strength);
    const groups = new Map<string, MemoryItem[]>();
    for (const i of sorted) {
      const k = i.scope === 'global' ? 'Global' : `Project: ${i.project}`;
      groups.set(k, [...(groups.get(k) ?? []), i]);
    }
    const lines = [
      '# AppForge memory index',
      '',
      `Generated ${new Date().toISOString()}. ${sorted.length} active memories (limit ${limits.maxEntries} entries / ${limits.maxMB} MB).`,
      'Each line: [kind] title, id, strength (0-1), file. The format of the files is described in FORMAT.md.',
      '',
    ];
    for (const [group, list] of groups) {
      lines.push(`## ${group}`, '');
      for (const i of list) lines.push(`- [${i.kind}] ${i.title} | ${i.id} | ${i.strength}${i.pinned ? ' | pinned' : ''} | ${i.file}`);
      lines.push('');
    }
    writeAtomic(path.join(memoryDir, 'INDEX.md'), lines.join('\n'));
  } catch (e) {
    process.stderr.write(`[memory] could not update INDEX.md: ${e instanceof Error ? e.message : String(e)}\n`);
  }
}
