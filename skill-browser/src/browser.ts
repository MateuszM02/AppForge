// The skill/plugin browser: search the local catalog, show an item, install it for a client.
// Installing only writes files (SKILL.md folders, command/agent Markdown); it never runs anything from a skill.

import fs from 'node:fs';
import path from 'node:path';
import { lint } from '@skillmds/core';
import { ghHeadSha, ghRaw, ghTree, type TreeEntry } from '../../server/src/github.js';
import { paths, repoRoot } from '../../server/src/paths.js';
import type { Config, SkillSourceConfig } from '../../server/src/config.js';
import { Catalog, type CatalogItem, type ItemKind, type ItemLocation } from '../../skill-sources/src/catalog.js';
import { loadCommunityCatalog, syncSource, type SyncReport } from '../../skill-sources/src/sync.js';
import { CLIENTS, installMarkdownItem, installSkillFiles, skillDirs, type Client, type InstallOpts } from './installer.js';

export { CLIENTS, skillDirs, type Client };

const COMMUNITY_FILE = path.join(repoRoot, 'skill-browser', 'upstream', 'data', 'catalog.json');

export class SkillBrowser {
  private catalog: Catalog;

  constructor(private readonly config: () => Config) {
    this.catalog = new Catalog(path.join(paths.cache, 'skills.db'));
  }

  sources(): SkillSourceConfig[] {
    return this.config().skills.sources;
  }

  enabledSourceKeys(): string[] {
    const keys = this.sources().filter((s) => s.enabled).map((s) => s.key);
    if (this.config().skills.communityCatalog) keys.push('community');
    return keys;
  }

  /** Brings enabled sources up to date (cheap when nothing changed). */
  async sync(opts: { force?: boolean; source?: string } = {}): Promise<SyncReport[]> {
    const reports: SyncReport[] = [];
    for (const s of this.sources()) {
      if (opts.source && s.key !== opts.source) continue;
      if (!s.enabled) {
        reports.push({ source: s.key, status: 'skipped', error: 'disabled' });
        continue;
      }
      reports.push(await syncSource(this.catalog, s, { force: opts.force, maxAgeHours: this.config().skills.syncHours }));
    }
    if (this.config().skills.communityCatalog && (!opts.source || opts.source === 'community') && fs.existsSync(COMMUNITY_FILE)) {
      reports.push(loadCommunityCatalog(this.catalog, COMMUNITY_FILE));
    }
    return reports;
  }

  /** Syncs first when a source was never synced, so the first search just works. */
  private async ensureSynced(): Promise<void> {
    const missing = this.sources().filter((s) => s.enabled && !this.catalog.sourceState(s.key).sha);
    if (missing.length || (this.config().skills.communityCatalog && !this.catalog.sourceState('community').sha)) await this.sync();
  }

  async search(query: string, opts: { kind?: ItemKind; source?: string; limit?: number }) {
    await this.ensureSynced();
    const sources = opts.source ? [opts.source] : this.enabledSourceKeys();
    const hits = this.catalog.search(query, { kind: opts.kind, sources, limit: opts.limit ?? 15 });
    if (!hits.length) this.throwIfUnsynced(sources);
    return hits;
  }

  /** "Nothing found" is misleading when a source could not be loaded at all: say why instead. */
  private throwIfUnsynced(keys: string[]): void {
    const broken = keys
      .map((k) => ({ k, s: this.catalog.sourceState(k) }))
      .filter(({ s }) => !s.sha && s.error);
    if (broken.length) throw new Error(`Could not load skill sources: ${broken.map(({ k, s }) => `${k}: ${s.error}`).join('; ')}`);
  }

  /** By id, or by exact name when that is unambiguous. */
  async find(idOrName: string): Promise<CatalogItem> {
    await this.ensureSynced();
    const byId = this.catalog.get(idOrName);
    if (byId) return byId;
    const named = this.catalog.byName(idOrName).filter((i) => this.enabledSourceKeys().includes(i.source));
    if (named.length === 1) return named[0]!;
    if (!named.length) this.throwIfUnsynced(this.enabledSourceKeys());
    if (named.length > 1) throw new Error(`"${idOrName}" matches several items; use one of these ids: ${named.map((n) => n.id).join(', ')}`);
    throw new Error(`No skill or plugin "${idOrName}". Search with skill_search first.`);
  }

  private async treeAt(loc: ItemLocation): Promise<{ sha: string; tree: TreeEntry[] }> {
    const sha = /^[0-9a-f]{40}$/.test(loc.ref) ? loc.ref : await ghHeadSha(loc.owner, loc.repo, loc.ref);
    return { sha, tree: await ghTree(loc.owner, loc.repo, sha) };
  }

  /** Everything an agent needs to judge an item: its main text, its files, its components and licence. */
  async details(idOrName: string): Promise<Record<string, unknown>> {
    const item = await this.find(idOrName);
    const loc = item.location;
    const out: Record<string, unknown> = { ...item };
    if (!loc) return { ...out, note: 'Files are not on GitHub; see the homepage.' };
    if (item.kind === 'skill') {
      const { sha, tree } = await this.treeAt(loc);
      const prefix = loc.path ? loc.path + '/' : '';
      const allFiles = tree.filter((t) => t.type === 'blob' && t.path.startsWith(prefix)).map((t) => t.path.slice(prefix.length));
      out.files = allFiles.slice(0, SKILL_FILES_LIMIT);
      out.totalFiles = allFiles.length;
      if (allFiles.length > SKILL_FILES_LIMIT) out.filesTruncated = true;
      const content = await ghRaw(loc.owner, loc.repo, sha, `${prefix}SKILL.md`);
      if (content !== null && content.length > SKILL_CONTENT_LIMIT) {
        out.content = truncate(content, SKILL_CONTENT_LIMIT);
        out.totalChars = content.length;
        out.truncated = true;
      } else {
        out.content = content;
      }
    } else if (item.kind === 'plugin') {
      const { sha, tree } = await this.treeAt(loc);
      const prefix = loc.path ? loc.path + '/' : '';
      const escPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const inPlugin = tree.filter((t) => t.type === 'blob' && t.path.startsWith(prefix));
      out.components = {
        skills: inPlugin.filter((t) => /(^|\/)SKILL\.md$/.test(t.path)).map((t) => t.path.slice(prefix.length).replace(/(^|\/)SKILL\.md$/, '')),
        commands: inPlugin.filter((t) => new RegExp(`^${escPrefix}commands/[^/]+\\.md$`).test(t.path)).map((t) => path.posix.basename(t.path, '.md')),
        agents: inPlugin.filter((t) => new RegExp(`^${escPrefix}agents/[^/]+\\.md$`).test(t.path)).map((t) => path.posix.basename(t.path, '.md')),
        mcp: await (async () => {
          if (!inPlugin.some((t) => t.path === `${prefix}.mcp.json`)) return null;
          try {
            return JSON.parse((await ghRaw(loc.owner, loc.repo, sha, `${prefix}.mcp.json`)) ?? '{}');
          } catch {
            return null;
          }
        })(),
        hooks: inPlugin.some((t) => t.path.startsWith(`${prefix}hooks/`)),
      };
      const readme = await ghRaw(loc.owner, loc.repo, sha, `${prefix}README.md`);
      out.readme = readme ? truncate(readme, 6000) : null;
    } else if (item.kind === 'mcp') {
      out.content = item.extra.server;
    } else {
      const raw = await ghRaw(loc.owner, loc.repo, loc.ref, loc.path);
      if (raw && raw.length > 12_000) {
        out.content = truncate(raw, 12_000);
        out.truncated = true;
      } else {
        out.content = raw;
      }
    }
    return out;
  }

  /** Lints a SKILL.md (or the SKILL.md in a folder) with the skillmd engine. */
  lintPath(p: string) {
    const file = fs.statSync(p).isDirectory() ? path.join(p, 'SKILL.md') : p;
    return { file, ...lint(fs.readFileSync(file, 'utf8')) };
  }

  async install(
    idOrName: string,
    opts: { client: Client; scope: 'user' | 'project'; projectDir: string | null; overwrite?: boolean; acceptRisks?: boolean },
  ): Promise<Record<string, unknown>> {
    const item = await this.find(idOrName);
    if (!item.location) throw new Error(`${item.name} has no files on GitHub; see ${item.homepage}`);
    if (item.kind === 'skill') return this.installSkill(item, opts);
    if (item.kind === 'plugin') return this.installPlugin(item, opts);
    if (item.kind === 'mcp') {
      const def = item.extra.server;
      const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
      return {
        installed: false,
        note: 'MCP servers are added to the client configuration, which AppForge does not change on its own. Ask the user, then add it:',
        vscode: `code --add-mcp ${shQuote(JSON.stringify({ name: item.name, ...(def as object) }))}`,
        claude: `claude mcp add-json ${shQuote(item.name)} ${shQuote(JSON.stringify(def))}`,
        config: def,
      };
    }
    return this.installMarkdown(item, opts);
  }

  private targetDir(client: Client, scope: 'user' | 'project', projectDir: string | null): string {
    const dirs = skillDirs(client, projectDir);
    if (scope === 'project') {
      if (!dirs.project) throw new Error('scope "project" needs an open project folder (pass project).');
      return dirs.project;
    }
    return dirs.user;
  }

  private async installSkill(
    item: CatalogItem,
    opts: InstallOpts,
    resolved?: { sha: string; tree: TreeEntry[] },
  ): Promise<Record<string, unknown>> {
    return installSkillFiles(item, opts, async (loc) => resolved ?? this.treeAt(loc));
  }

  private async installPlugin(
    item: CatalogItem,
    opts: { client: Client; scope: 'user' | 'project'; projectDir: string | null; overwrite?: boolean; acceptRisks?: boolean },
  ): Promise<Record<string, unknown>> {
    const marketplaceRepo = item.extra.marketplaceRepo as string | undefined;
    const claude = {
      addMarketplace: marketplaceRepo ? `/plugin marketplace add ${marketplaceRepo}` : null,
      install: item.extra.claudeInstall ?? null,
    };
    if (opts.client === 'claude') {
      return {
        installed: false,
        note: 'Claude Code installs plugins itself. Run these two commands in Claude Code (the first only once):',
        ...claude,
      };
    }
    // Other clients: install the plugin's skills one by one; commands/agents/MCP servers are listed for the user.
    const loc = item.location!;
    const resolved = await this.treeAt(loc);
    const details = await this.details(item.id);
    const comps = details.components as { skills: string[]; commands: string[]; agents: string[]; mcp: unknown; hooks: boolean } | undefined;
    const installed: unknown[] = [];
    for (const rel of comps?.skills ?? []) {
      const skillItem: CatalogItem = {
        ...item,
        id: `${item.id}/${rel}`,
        kind: 'skill',
        name: rel ? path.posix.basename(rel) : item.name,
        location: { ...loc, path: [loc.path, rel].filter(Boolean).join('/') },
      };
      installed.push(await this.installSkill(skillItem, opts, resolved));
    }
    return {
      installedSkills: installed,
      notInstalled: {
        commands: comps?.commands ?? [],
        agents: comps?.agents ?? [],
        mcp: comps?.mcp ?? null,
        hooks: comps?.hooks ?? false,
      },
      note:
        opts.client === 'vscode'
          ? `VS Code can also install the whole plugin: Command Palette > "Chat: Install Plugin From Source" > ${marketplaceRepo ?? item.homepage}.`
          : 'Commands, agents, hooks and MCP servers are Claude-plugin features; set them up by hand if the client supports them.',
      claude,
    };
  }

  private async installMarkdown(item: CatalogItem, opts: InstallOpts): Promise<Record<string, unknown>> {
    return installMarkdownItem(item, opts);
  }

  status() {
    return {
      sources: [
        ...this.sources().map((s) => ({ ...s, ...this.catalog.sourceState(s.key) })),
        ...(this.config().skills.communityCatalog ? [{ key: 'community', ...this.catalog.sourceState('community') }] : []),
      ],
      counts: this.catalog.counts(),
    };
  }

  removeSourceData(key: string): void {
    this.catalog.removeSource(key);
  }

  close(): void {
    this.catalog.close();
  }
}

const SKILL_CONTENT_LIMIT = 12_000;
const SKILL_FILES_LIMIT = 80;

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more characters)` : s;
}
