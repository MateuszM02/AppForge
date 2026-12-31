// Deduplication and size-limit enforcement helpers for AppForge memory stores.

import { appendArchive } from './archive.js';
import { hippoForget, hippoList, hippoOutcome, textOverlap, type MemoryEntry } from './hippo.js';
import type { MemoryItem, MemoryLimits, Scope } from './memory.js';

export interface StoreLoc {
  scope: Scope;
  projectKey?: string;
  root: string;
}

const tokSet = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2));

export async function mergeStoreDuplicates(
  stores: StoreLoc[],
  toItem: (e: MemoryEntry, where: StoreLoc) => MemoryItem,
): Promise<Array<{ removed: string; kept: string }>> {
  const merged: Array<{ removed: string; kept: string }> = [];
  for (const s of stores) {
    const items = hippoList(s.root).map((e) => ({ e, item: toItem(e, s), tokens: tokSet(e.content) }));
    const gone = new Set<string>();
    for (let i = 0; i < items.length; i++) {
      const a = items[i]!;
      if (gone.has(a.e.id)) continue;
      for (let j = i + 1; j < items.length; j++) {
        const b = items[j]!;
        if (gone.has(b.e.id)) continue;
        const small = a.tokens.size <= b.tokens.size ? a.tokens : b.tokens;
        const big = a.tokens.size <= b.tokens.size ? b.tokens : a.tokens;
        if (small.size > 0 && big.size > 0) {
          let shared = 0;
          const need = 0.7 * Math.min(a.tokens.size, b.tokens.size);
          for (const t of small) if (big.has(t)) shared++;
          if (shared < need) continue;
        }
        if (textOverlap(a.e.content, b.e.content) < 0.85) continue;
        if (a.item.pinned && b.item.pinned) continue;
        const [keep, drop] = a.item.pinned ? [a, b] : b.item.pinned ? [b, a] : a.item.strength >= b.item.strength ? [a, b] : [b, a];
        await hippoForget(s.root, drop.e.id);
        await hippoOutcome(s.root, keep.e.id, true);
        gone.add(drop.e.id);
        merged.push({ removed: drop.item.id, kept: keep.item.id });
        if (gone.has(a.e.id)) break;
      }
    }
  }
  return merged;
}

export async function enforceMemoryLimits(
  memoryDir: string,
  stores: StoreLoc[],
  limits: MemoryLimits,
  starterTag: string,
  protect: Set<string>,
  toItem: (e: MemoryEntry, where: StoreLoc) => MemoryItem,
): Promise<Array<{ id: string; title: string }>> {
  const maxBytes = limits.maxMB * 1_048_576;
  const pool: Array<{ where: StoreLoc; e: MemoryEntry; item: MemoryItem; value: number; bytes: number }> = [];
  for (const s of stores) {
    for (const e of hippoList(s.root)) {
      const item = toItem(e, s);
      let value = item.strength * (1 + Math.log1p(item.uses));
      if (item.tags.includes(starterTag)) value *= 0.5;
      if (e.outcome_negative > e.outcome_positive) value *= 0.5;
      pool.push({ where: s, e, item, value, bytes: Buffer.byteLength(e.content) });
    }
  }
  let count = pool.length;
  let bytes = pool.reduce((n, p) => n + p.bytes, 0);
  if (count <= limits.maxEntries && bytes <= maxBytes) return [];
  const victims = pool.filter((p) => !p.item.pinned && !protect.has(p.item.id)).sort((a, b) => a.value - b.value);
  const evicted: Array<{ id: string; title: string }> = [];
  for (const v of victims) {
    if (count <= limits.maxEntries && bytes <= maxBytes) break;
    if (limits.keepArchive) appendArchive(memoryDir, v.item);
    await hippoForget(v.where.root, v.e.id);
    evicted.push({ id: v.item.id, title: v.item.title });
    count--;
    bytes -= v.bytes;
  }
  return evicted;
}
