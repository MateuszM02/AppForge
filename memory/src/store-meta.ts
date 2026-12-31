// Shared types and PROJECT.json metadata cache for AppForge memory stores.

import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from '../../server/src/fs-utils.js';

export const MEMORY_KINDS = ['preference', 'lesson', 'decision', 'fact', 'pattern', 'pitfall'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export type Scope = 'global' | 'project';

export interface ProjectRef {
  key: string;
  name: string;
  dir: string | null;
  remote: string | null;
}

export interface MemoryLimits {
  maxEntries: number;
  maxMB: number;
  keepArchive: boolean;
  starterPack: boolean;
}

export interface MemoryItem {
  id: string;
  scope: Scope;
  project?: string;
  kind: MemoryKind | 'note';
  title: string;
  body: string;
  tags: string[];
  strength: number;
  pinned: boolean;
  created: string;
  lastUsed: string;
  uses: number;
  file: string;
}

export interface WriteInput {
  kind: MemoryKind;
  title: string;
  body: string;
  tags?: string[];
  scope: Scope;
  project?: ProjectRef;
  pinned?: boolean;
}

export interface WriteResult {
  id: string;
  duplicateOf?: string;
  evicted: Array<{ id: string; title: string }>;
  warnings: string[];
}

export class ProjectMetaCache {
  private cache = new Map<string, { mtimeMs: number; size: number; ref: ProjectRef }>();

  constructor(private readonly dir: string) {}

  clear(): void {
    this.cache.clear();
  }

  read(key: string): ProjectRef {
    const file = path.join(this.dir, 'projects', key, 'PROJECT.json');
    try {
      const st = fs.statSync(file);
      const hit = this.cache.get(key);
      if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.ref;
      const ref = JSON.parse(fs.readFileSync(file, 'utf8')) as ProjectRef;
      this.cache.set(key, { mtimeMs: st.mtimeMs, size: st.size, ref });
      return ref;
    } catch (e) {
      this.cache.delete(key);
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        process.stderr.write(`[memory] unreadable ${file}: ${e instanceof Error ? e.message : String(e)}\n`);
      }
      return { key, name: key, dir: null, remote: null };
    }
  }

  write(p: ProjectRef): void {
    const file = path.join(this.dir, 'projects', p.key, 'PROJECT.json');
    const serialized = JSON.stringify(p, null, 2) + '\n';
    try {
      if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === serialized) {
        const st = fs.statSync(file);
        this.cache.set(p.key, { mtimeMs: st.mtimeMs, size: st.size, ref: p });
        return;
      }
    } catch {
      // fall through and rewrite
    }
    writeAtomic(file, serialized);
    try {
      const st = fs.statSync(file);
      this.cache.set(p.key, { mtimeMs: st.mtimeMs, size: st.size, ref: p });
    } catch {
      this.cache.delete(p.key);
    }
  }
}
