// AppForge memory: hippo stores (one global, one per project) plus what AppForge adds on top:
// a user-set size limit with archiving, de-duplication, a starter pack, and INDEX.md / FORMAT.md so any LLM (or
// person) can read the memory as plain files without AppForge.
//
// Layout under the memory folder:
//   global/                     hippo store for memories that apply everywhere (preferences, general lessons)
//   projects/<key>/             hippo store per project, plus PROJECT.json naming the project
//   archive/<yyyy-mm>.md        memories evicted by the size limit (when memory.keepArchive is on)
//   INDEX.md, FORMAT.md         generated overview and format description

import fs from 'node:fs';
import path from 'node:path';
import {
  hippoForget,
  hippoList,
  hippoOutcome,
  hippoRead,
  hippoRecall,
  hippoRemember,
  hippoStrength,
  textOverlap,
  type MemoryEntry,
} from './hippo.js';
import { STARTER } from './starter.js';
import { FORMAT_MD } from './format.js';
import { round, writeMemoryIndex } from './archive.js';
import { enforceMemoryLimits, mergeStoreDuplicates } from './limits.js';
import { withMemoryLock } from './lock.js';
import { dirSize, writeAtomic } from '../../server/src/fs-utils.js';
import {
  MEMORY_KINDS,
  ProjectMetaCache,
  type MemoryItem,
  type MemoryKind,
  type MemoryLimits,
  type ProjectRef,
  type Scope,
  type WriteInput,
  type WriteResult,
} from './store-meta.js';

export { MEMORY_KINDS, type MemoryItem, type MemoryKind, type MemoryLimits, type ProjectRef, type Scope, type WriteInput, type WriteResult };

interface Located {
  scope: Scope;
  projectKey?: string;
  root: string;
  hippoId: string;
}

const STARTER_TAG = 'starter';

export class MemoryService {
  private projectCache: ProjectMetaCache;
  private opQueue: Promise<unknown> = Promise.resolve();

  constructor(
    readonly dir: string,
    private readonly limits: () => MemoryLimits,
  ) {
    this.projectCache = new ProjectMetaCache(dir);
  }

  /** Serializes mutating operations in-process and across processes via a stale-safe lockfile. */
  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.opQueue.then(() => withMemoryLock(this.dir, fn));
    this.opQueue = run.catch(() => undefined);
    return run;
  }

  // ---- locations and ids ------------------------------------------------------------------------------------

  private globalRoot(): string {
    return path.join(this.dir, 'global');
  }

  private projectRoot(key: string): string {
    return path.join(this.dir, 'projects', key);
  }

  private makeId(scope: Scope, hippoId: string, projectKey?: string): string {
    return scope === 'global' ? `global:${hippoId}` : `project:${projectKey}:${hippoId}`;
  }

  private locate(id: string): Located {
    const parts = id.trim().split(':');
    const validHippoId = (h: string) => Boolean(h) && !/[/\\\0]/.test(h) && !h.includes('..');
    if (parts[0] === 'global' && parts.length === 2 && validHippoId(parts[1]!)) {
      return { scope: 'global', root: this.globalRoot(), hippoId: parts[1]! };
    }
    if (parts[0] === 'project' && parts.length === 3 && /^[a-z0-9][a-z0-9-]*$/.test(parts[1]!) && validHippoId(parts[2]!)) {
      const root = this.projectRoot(parts[1]!);
      const projectsBase = path.resolve(this.dir, 'projects') + path.sep;
      if (!path.resolve(root).startsWith(projectsBase)) {
        throw new Error(`Invalid project key in memory id "${id}".`);
      }
      return { scope: 'project', projectKey: parts[1]!, root, hippoId: parts[2]! };
    }
    throw new Error(`Unknown memory id "${id}". Ids look like "global:mem_1a2b3c" or "project:<key>:mem_1a2b3c".`);
  }

  private projectKeys(): string[] {
    try {
      return fs
        .readdirSync(path.join(this.dir, 'projects'), { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
    } catch {
      return [];
    }
  }

  /** The project a store belongs to (PROJECT.json), cached by mtimeMs and size. */
  private readProject(key: string): ProjectRef {
    return this.projectCache.read(key);
  }

  private projectName(key: string): string {
    return this.projectCache.read(key).name;
  }

  private rememberProject(p: ProjectRef): void {
    this.projectCache.write(p);
  }

  /** Every store with its scope, for listing and limits. */
  private allStores(): Located[] {
    const out: Located[] = [];
    if (fs.existsSync(this.globalRoot())) out.push({ scope: 'global', root: this.globalRoot(), hippoId: '' });
    for (const key of this.projectKeys()) out.push({ scope: 'project', projectKey: key, root: this.projectRoot(key), hippoId: '' });
    return out;
  }

  // ---- conversions ------------------------------------------------------------------------------------------

  private toItem(e: MemoryEntry, where: Located): MemoryItem {
    const [first, ...rest] = e.content.split('\n');
    const kind = (e.tags.find((t) => (MEMORY_KINDS as readonly string[]).includes(t)) as MemoryKind | undefined) ?? 'note';
    return {
      id: this.makeId(where.scope, e.id, where.projectKey),
      scope: where.scope,
      project: where.projectKey ? this.projectName(where.projectKey) : undefined,
      kind,
      title: (first ?? '').trim(),
      body: rest.join('\n').trim(),
      tags: e.tags.filter((t) => t !== kind),
      strength: round(hippoStrength(e)),
      pinned: e.pinned,
      created: e.created,
      lastUsed: e.last_retrieved,
      uses: e.retrieval_count,
      file: path.relative(this.dir, path.join(where.root, e.layer, `${e.id}.md`)).replace(/\\/g, '/'),
    };
  }

  // ---- public API -------------------------------------------------------------------------------------------

  private async initUnlocked(): Promise<void> {
    fs.mkdirSync(this.globalRoot(), { recursive: true });
    const format = path.join(this.dir, 'FORMAT.md');
    if (!fs.existsSync(format) || fs.readFileSync(format, 'utf8') !== FORMAT_MD) writeAtomic(format, FORMAT_MD);
    const marker = path.join(this.dir, '.starter-seeded');
    if (this.limits().starterPack && !fs.existsSync(marker) && hippoList(this.globalRoot()).length === 0) {
      for (const s of STARTER) {
        await hippoRemember(this.globalRoot(), `${s.title}\n\n${s.body}`, [s.kind, STARTER_TAG, ...s.tags], { weak: true });
      }
      writeAtomic(marker, new Date().toISOString() + '\n');
    }
    this.writeIndex();
  }

  /** Creates the folders, FORMAT.md and (once) the starter pack. Safe to call often. */
  async init(): Promise<void> {
    return this.withLock(() => this.initUnlocked());
  }

  private async writeUnlocked(input: WriteInput & { ignoreDuplicateId?: string; skipEnforceLimits?: boolean }): Promise<WriteResult> {
    const title = input.title.trim().split('\n')[0]!.slice(0, 200);
    const body = input.body.trim();
    if (!title) throw new Error('A memory needs a title (one line saying what it is about).');
    if (input.scope !== 'global' && input.scope !== 'project') {
      throw new Error(`Invalid scope "${String(input.scope)}": use global or project.`);
    }
    if (input.scope === 'project' && !input.project) throw new Error('A project memory needs a project.');
    const root = input.scope === 'global' ? this.globalRoot() : this.projectRoot(input.project!.key);
    if (input.project && input.scope === 'project') this.rememberProject(input.project);
    const where: Located = { scope: input.scope, projectKey: input.project?.key, root, hippoId: '' };
    const content = body ? `${title}\n\n${body}` : title;

    // Near-identical memory already there: strengthen it instead of storing a second copy. (A plain scan, not a
    // recall, so checking does not count as using the other memories.)
    if (fs.existsSync(root)) {
      const twin = hippoList(root).find((e) => e.id !== input.ignoreDuplicateId && textOverlap(e.content, content) >= 0.85);
      if (twin) {
        await hippoOutcome(root, twin.id, true);
        const twinId = this.makeId(where.scope, twin.id, where.projectKey);
        return { id: twinId, duplicateOf: twinId, evicted: [], warnings: [] };
      }
    }

    const tags = [input.kind, ...(input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean)];
    const res = await hippoRemember(root, content, Array.from(new Set(tags)), { pinned: input.pinned });
    const id = this.makeId(where.scope, res.id, where.projectKey);
    const evicted = input.skipEnforceLimits ? [] : await this.enforceLimits(new Set([id]));
    this.writeIndex();
    return { id, evicted, warnings: res.warnings };
  }

  async write(input: WriteInput & { ignoreDuplicateId?: string }): Promise<WriteResult> {
    return this.withLock(() => this.writeUnlocked(input));
  }

  /** Ranked memories for a query, cut to a token budget (about 4 characters per token). */
  async recall(opts: { query: string; scope: Scope | 'all'; project?: ProjectRef; budgetTokens: number; limit?: number }): Promise<MemoryItem[] & { truncated?: number }> {
    const stores: Located[] = [];
    if (opts.scope !== 'project') stores.push({ scope: 'global', root: this.globalRoot(), hippoId: '' });
    if (opts.scope !== 'global' && opts.project && fs.existsSync(this.projectRoot(opts.project.key))) {
      stores.push({ scope: 'project', projectKey: opts.project.key, root: this.projectRoot(opts.project.key), hippoId: '' });
    }
    const limit = opts.limit ?? 10;
    const hits: Array<{ score: number; item: MemoryItem }> = [];
    for (const s of stores) {
      if (!fs.existsSync(s.root)) continue;
      for (const h of await hippoRecall(s.root, opts.query, limit)) {
        const e = hippoRead(s.root, h.id);
        if (e) hits.push({ score: h.score, item: this.toItem(e, s) });
      }
    }
    hits.sort((a, b) => b.score - a.score);
    const out: MemoryItem[] & { truncated?: number } = [];
    let used = 0;
    for (const { item } of hits.slice(0, limit)) {
      // Match memory_recall tool output truncation (400 chars in memory/src/tools.ts).
      const cost = Math.ceil((item.title.length + Math.min(item.body.length, 400) + 60) / 4);
      if (out.length > 0 && used + cost > opts.budgetTokens) {
        out.truncated = (out.truncated ?? 0) + 1;
        continue;
      }
      used += cost;
      out.push(item);
    }
    return out;
  }

  read(id: string): MemoryItem {
    const where = this.locate(id);
    const e = hippoRead(where.root, where.hippoId);
    if (!e || e.kind === 'superseded' || e.kind === 'archived') throw new Error(`No memory ${id}.`);
    return this.toItem(e, where);
  }

  /** Replaces a memory's text or tags (writes the new memory first, then forgets the old one so failures never lose data). */
  async update(id: string, patch: { title?: string; body?: string; tags?: string[]; kind?: MemoryKind }): Promise<WriteResult> {
    return this.withLock(async () => {
      const old = this.read(id);
      const where = this.locate(id);
      const project = where.projectKey ? this.readProject(where.projectKey) : undefined;
      const nextTitle = (patch.title ?? old.title).trim().split('\n')[0]!.slice(0, 200);
      if (!nextTitle) throw new Error('A memory needs a title (one line saying what it is about).');
      const res = await this.writeUnlocked({
        kind: patch.kind ?? (old.kind === 'note' ? 'fact' : old.kind),
        title: nextTitle,
        body: patch.body ?? old.body,
        tags: patch.tags ?? old.tags.filter((t) => t !== STARTER_TAG),
        scope: where.scope,
        project,
        pinned: old.pinned,
        ignoreDuplicateId: where.hippoId,
        skipEnforceLimits: true,
      });
      if (res.duplicateOf) {
        return {
          ...res,
          warnings: [...res.warnings, `Updated text matched existing memory ${res.duplicateOf}; kept ${id} to avoid losing edits.`],
        };
      }
      await hippoForget(where.root, where.hippoId);
      const evicted = await this.enforceLimits(new Set([res.id]));
      this.writeIndex();
      return { ...res, evicted: [...res.evicted, ...evicted] };
    });
  }

  /** "helpful" makes a memory stronger, "wrong" weaker (it then ranks lower and fades sooner). */
  async feedback(id: string, helpful: boolean): Promise<void> {
    const where = this.locate(id);
    this.read(id);
    await hippoOutcome(where.root, where.hippoId, helpful);
  }

  async forget(id: string): Promise<MemoryItem> {
    return this.withLock(async () => {
      const item = this.read(id);
      const where = this.locate(id);
      await hippoForget(where.root, where.hippoId);
      this.writeIndex();
      return item;
    });
  }

  list(filter: { scope?: Scope | 'all'; projectKey?: string } = {}): MemoryItem[] {
    const out: MemoryItem[] = [];
    for (const s of this.allStores()) {
      if (filter.scope && filter.scope !== 'all' && s.scope !== filter.scope) continue;
      if (filter.projectKey && s.scope === 'project' && s.projectKey !== filter.projectKey) continue;
      for (const e of hippoList(s.root)) out.push(this.toItem(e, s));
    }
    return out;
  }

  stats() {
    const items = this.list();
    const bytes = items.reduce((n, i) => n + Buffer.byteLength(i.title) + Buffer.byteLength(i.body), 0);
    const limits = this.limits();
    const byScope: Record<string, number> = {};
    for (const i of items) {
      const k = i.scope === 'global' ? 'global' : `project ${i.project}`;
      byScope[k] = (byScope[k] ?? 0) + 1;
    }
    const archiveBytes = dirSize(path.join(this.dir, 'archive'));
    let otherBytes = 0;
    try {
      for (const d of fs.readdirSync(this.dir, { withFileTypes: true })) {
        if (d.name === 'archive') continue;
        otherBytes += dirSize(path.join(this.dir, d.name));
      }
    } catch {
      // unreadable dir
    }
    return {
      entries: items.length,
      textMB: round(bytes / 1_048_576, 3),
      diskMB: round((otherBytes + archiveBytes) / 1_048_576, 2),
      limits: { maxEntries: limits.maxEntries, maxMB: limits.maxMB },
      usedPercent: round(Math.max(items.length / limits.maxEntries, bytes / 1_048_576 / limits.maxMB) * 100, 1),
      byScope,
      starter: items.filter((i) => i.tags.includes(STARTER_TAG)).length,
      pinned: items.filter((i) => i.pinned).length,
      archiveMB: round(archiveBytes / 1_048_576, 2),
      folder: this.dir,
    };
  }

  /** Merges near-duplicates (keeps the stronger one) and enforces the limits. */
  async consolidate(): Promise<{ merged: Array<{ removed: string; kept: string }>; evicted: Array<{ id: string; title: string }> }> {
    return this.withLock(async () => {
      const merged = await mergeStoreDuplicates(this.allStores(), (e, s) => this.toItem(e, { ...s, hippoId: '' }));
      const evicted = await this.enforceLimits(new Set());
      this.writeIndex();
      return { merged, evicted };
    });
  }

  /** Removes every memory (global and all projects), then re-seeds the starter pack unless `empty`. */
  async reset(opts: { empty: boolean }): Promise<number> {
    return this.withLock(async () => {
      const items = this.list();
      for (const item of items) {
        const where = this.locate(item.id);
        await hippoForget(where.root, where.hippoId);
      }
      const marker = path.join(this.dir, '.starter-seeded');
      if (opts.empty) writeAtomic(marker, 'reset --empty\n');
      else fs.rmSync(marker, { force: true });
      this.projectCache.clear();
      await this.initUnlocked();
      return items.length;
    });
  }

  // ---- limits -----------------------------------------------------------------------------------------------

  private async enforceLimits(protect: Set<string>): Promise<Array<{ id: string; title: string }>> {
    return enforceMemoryLimits(this.dir, this.allStores(), this.limits(), STARTER_TAG, protect, (e, s) =>
      this.toItem(e, { ...s, hippoId: '' }),
    );
  }

  // ---- INDEX.md ---------------------------------------------------------------------------------------------

  writeIndex(): void {
    writeMemoryIndex(this.dir, this.list(), this.limits());
  }
}
