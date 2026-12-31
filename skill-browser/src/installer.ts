// Skill, plugin, and command/agent installers (writes files only; never executes skill code).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lint } from '@skillmds/core';
import { ghRaw, ghRawBuffer, type TreeEntry } from '../../server/src/github.js';
import { isSafePathInside, writeAtomic } from '../../server/src/fs-utils.js';
import type { CatalogItem, ItemLocation } from '../../skill-sources/src/catalog.js';

export const CLIENTS = ['vscode', 'claude', 'cursor', 'codex', 'gemini', 'generic'] as const;
export type Client = (typeof CLIENTS)[number];

/** Where each client looks for skills (user level, project level). */
export function skillDirs(client: Client, projectDir: string | null): { user: string; project: string | null } {
  const home = os.homedir();
  const p = (rel: string) => (projectDir ? path.join(projectDir, rel) : null);
  switch (client) {
    case 'vscode':
      return { user: path.join(home, '.copilot', 'skills'), project: p('.github/skills') };
    case 'claude':
      return { user: path.join(home, '.claude', 'skills'), project: p('.claude/skills') };
    case 'cursor':
      return { user: path.join(home, '.cursor', 'skills'), project: p('.cursor/skills') };
    case 'gemini':
      return { user: path.join(home, '.gemini', 'skills'), project: p('.gemini/skills') };
    case 'codex':
    case 'generic':
      return { user: path.join(home, '.agents', 'skills'), project: p('.agents/skills') };
    default:
      throw new Error(`Unknown client "${String(client)}": use ${CLIENTS.join(', ')}.`);
  }
}

export function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '').slice(0, 80) || 'skill';
}

export async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      for (;;) {
        const i = next++;
        if (i >= items.length) return;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

function requireDir(dir: string | null): string {
  if (!dir) throw new Error('This needs an open project folder (pass project).');
  return dir;
}

export interface InstallOpts {
  client: Client;
  scope: 'user' | 'project';
  projectDir: string | null;
  overwrite?: boolean;
  acceptRisks?: boolean;
}

export function resolveTargetDir(opts: InstallOpts): string {
  const dirs = skillDirs(opts.client, opts.projectDir);
  if (opts.scope === 'project') {
    if (!dirs.project) throw new Error('scope "project" needs an open project folder (pass project).');
    return dirs.project;
  }
  return dirs.user;
}

export async function installSkillFiles(
  item: CatalogItem,
  opts: InstallOpts,
  treeAt: (loc: ItemLocation) => Promise<{ sha: string; tree: TreeEntry[] }>,
): Promise<Record<string, unknown>> {
  const targetDir = resolveTargetDir(opts);
  const dest = path.join(targetDir, safeName(item.name));
  if (fs.existsSync(dest) && !opts.overwrite) {
    return { installed: false, reason: `${dest} already exists; call again with overwrite=true to replace it.` };
  }
  const loc = item.location!;
  const { sha, tree } = await treeAt(loc);
  const prefix = loc.path ? loc.path + '/' : '';
  const skillMd = await ghRaw(loc.owner, loc.repo, sha, `${prefix}SKILL.md`);
  if (!skillMd) throw new Error(`SKILL.md not found for ${item.id}`);
  const check = lint(skillMd);
  const risky = check.security.flags.filter((f) => f === 'untrusted_install' || f === 'reads_secrets');
  if (risky.length && !opts.acceptRisks) {
    return {
      installed: false,
      needsConfirmation: true,
      reason: `This skill ${risky.join(', ').replace(/_/g, ' ')}. Ask the user; call again with acceptRisks=true to install anyway.`,
      findings: check.security.findings.slice(0, 10),
      license: item.license,
    };
  }
  const files = tree.filter((t) => t.type === 'blob' && t.path.startsWith(prefix));
  if (files.length > 300) throw new Error(`${item.name} has ${files.length} files; refusing to install that many.`);
  const suffix = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const tmp = `${dest}.appforge-tmp-${suffix}`;
  const bak = `${dest}.appforge-bak-${suffix}`;
  fs.mkdirSync(tmp, { recursive: true });
  const safeEntries: Array<{ filePath: string; target: string }> = [];
  let executableFiles = 0;
  for (const f of files) {
    const rel = f.path.slice(prefix.length);
    if (!rel || rel.includes('\\') || rel.includes('\0')) continue;
    const segs = rel.split('/');
    if (segs.some((s) => !s || s === '.' || s === '..')) continue;
    const target = path.resolve(tmp, ...segs);
    if (!isSafePathInside(tmp, target)) continue;
    if (/^(scripts|hooks)\/|\.mcp\.json$/i.test(rel) || /\.(sh|ps1|py|js|mjs|cjs|bat|cmd|exe)$/i.test(rel)) executableFiles++;
    safeEntries.push({ filePath: f.path, target });
  }
  let movedOld = false;
  try {
    await mapPool(safeEntries, 8, async ({ filePath, target }) => {
      const buf = await ghRawBuffer(loc.owner, loc.repo, sha, filePath);
      if (!buf) return;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, buf);
    });
    if (!fs.existsSync(path.join(tmp, 'SKILL.md'))) {
      throw new Error(`Downloaded skill ${item.name} is missing SKILL.md.`);
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (fs.existsSync(dest)) {
      fs.renameSync(dest, bak);
      movedOld = true;
    }
    fs.renameSync(tmp, dest);
    if (movedOld) fs.rmSync(bak, { recursive: true, force: true });
  } catch (e) {
    if (movedOld && !fs.existsSync(dest) && fs.existsSync(bak)) {
      try {
        fs.renameSync(bak, dest);
      } catch {
        // leave backup for recovery
      }
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
  return {
    installed: true,
    kind: 'skill',
    name: item.name,
    path: dest,
    files: files.length,
    ...(executableFiles > 0 ? { hasScripts: true, warning: `Contains ${executableFiles} script/hook/config file(s) that were not executed or fully scanned.` } : {}),
    lint: { score: check.score, problems: check.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message) },
    securityFlags: check.security.flags,
    license: item.license,
    source: `https://github.com/${loc.owner}/${loc.repo}/tree/${sha}/${loc.path}`,
    next: `The client picks it up in a new chat (VS Code: Chat > Skills; Claude Code: /skills).`,
  };
}

export async function installMarkdownItem(item: CatalogItem, opts: InstallOpts): Promise<Record<string, unknown>> {
  const loc = item.location!;
  const text = await ghRaw(loc.owner, loc.repo, loc.ref, loc.path);
  if (!text) throw new Error(`Could not fetch ${loc.path}`);
  const base = safeName(path.posix.basename(loc.path, '.md'));
  let root: string;
  let dest: string;
  if (opts.client === 'claude') {
    root = opts.scope === 'user' ? path.join(os.homedir(), '.claude') : path.join(requireDir(opts.projectDir), '.claude');
    dest = path.join(root, item.kind === 'command' ? 'commands' : 'agents', `${base}.md`);
  } else if (opts.client === 'vscode') {
    root = path.join(requireDir(opts.projectDir), '.github');
    dest = item.kind === 'command' ? path.join(root, 'prompts', `${base}.prompt.md`) : path.join(root, 'agents', `${base}.agent.md`);
  } else {
    return { installed: false, note: `${opts.client} has no standard place for Claude ${item.kind}s; here is the file.`, content: text };
  }
  if (!isSafePathInside(root, dest)) throw new Error(`Refusing unsafe install path for ${item.name}`);
  if (fs.existsSync(dest) && !opts.overwrite) return { installed: false, reason: `${dest} already exists; pass overwrite=true.` };
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  writeAtomic(dest, text);
  return { installed: true, kind: item.kind, path: dest, note: opts.client === 'vscode' ? 'Written to the project (.github); VS Code reads it in a new chat.' : undefined };
}
