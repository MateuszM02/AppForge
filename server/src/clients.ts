// Registers the AppForge MCP server in the clients found on this computer, and removes it again.
// - VS Code (and Insiders): the user-level mcp.json that `code --add-mcp` writes ({"servers": {...}}), edited
//   directly so no shell quoting is involved; the old file is kept as mcp.json.appforge-backup.
// - Claude Code: `claude mcp add-json --scope user`, or ~/.claude.json when the CLI cannot be started.
// The entry runs this install's own Node with an absolute path, so it works without anything on PATH.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoRoot } from './paths.js';

export const SERVER_NAME = 'appforge';

export function serverCommand(): { command: string; args: string[] } {
  return { command: process.execPath, args: [path.join(repoRoot, 'dist', 'server', 'src', 'cli.js'), 'serve'] };
}

export interface ClientResult {
  client: string;
  status: 'added' | 'updated' | 'unchanged' | 'removed' | 'absent' | 'not-installed' | 'failed';
  detail?: string;
}

function vscodeUserDirs(): Array<{ client: string; dir: string }> {
  const home = os.homedir();
  const base =
    process.platform === 'win32'
      ? process.env.APPDATA || path.join(home, 'AppData', 'Roaming')
      : process.platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support')
        : process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  return [
    { client: 'VS Code', dir: path.join(base, 'Code', 'User') },
    { client: 'VS Code Insiders', dir: path.join(base, 'Code - Insiders', 'User') },
  ].filter((c) => fs.existsSync(path.dirname(c.dir)));
}

/** JSON with comments and trailing commas (VS Code's settings dialect) -> value. */
export function parseJsonc(text: string): unknown {
  let out = '';
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inStr) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true;
      out += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else out += c;
  }
  // Strip trailing commas before } or ] outside JSON string literals.
  let cleaned = '';
  let inQuoted = false;
  for (let i = 0; i < out.length; i++) {
    const c = out[i]!;
    if (inQuoted) {
      cleaned += c;
      if (c === '\\') cleaned += out[++i] ?? '';
      else if (c === '"') inQuoted = false;
    } else if (c === '"') {
      inQuoted = true;
      cleaned += c;
    } else if (c === ',') {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j]!)) j++;
      if (out[j] !== '}' && out[j] !== ']') cleaned += c;
    } else {
      cleaned += c;
    }
  }
  return JSON.parse(cleaned.trim() || '{}');
}

function outcome(r: 'changed' | 'unchanged', remove: boolean, before: unknown): ClientResult['status'] {
  if (r === 'unchanged') return remove ? 'absent' : 'unchanged';
  return remove ? 'removed' : before ? 'updated' : 'added';
}

function editJson(file: string, edit: (doc: Record<string, unknown>) => boolean): 'changed' | 'unchanged' {
  const exists = fs.existsSync(file);
  const raw = exists ? fs.readFileSync(file, 'utf8') : '';
  const doc = (raw.trim() ? parseJsonc(raw) : {}) as Record<string, unknown>;
  if (!edit(doc)) return 'unchanged';
  if (exists) fs.copyFileSync(file, `${file}.appforge-backup`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, '\t') + '\n');
  return 'changed';
}

/** After removing AppForge, an mcp.json with nothing left in it (as AppForge created it) is deleted. */
function dropIfEmpty(file: string): void {
  try {
    const doc = parseJsonc(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const emptyish = (v: unknown) => v === undefined || (Array.isArray(v) ? v.length === 0 : typeof v === 'object' && v !== null && Object.keys(v).length === 0);
    if (Object.keys(doc).every((k) => (k === 'servers' || k === 'inputs') && emptyish(doc[k]))) {
      fs.rmSync(file);
      fs.rmSync(`${file}.appforge-backup`, { force: true });
    }
  } catch {
    // leave it
  }
}

function registerVsCode(remove: boolean): ClientResult[] {
  const dirs = vscodeUserDirs();
  if (!dirs.length) return [{ client: 'VS Code', status: 'not-installed' }];
  const entry = { type: 'stdio', ...serverCommand() };
  return dirs.map(({ client, dir }) => {
    const file = path.join(dir, 'mcp.json');
    try {
      let before: unknown;
      const r = editJson(file, (doc) => {
        const servers = (doc.servers ??= {}) as Record<string, unknown>;
        before = servers[SERVER_NAME];
        if (remove) {
          if (!before) return false;
          delete servers[SERVER_NAME];
          return true;
        }
        if (JSON.stringify(before) === JSON.stringify(entry)) return false;
        servers[SERVER_NAME] = entry;
        doc.inputs ??= [];
        return true;
      });
      if (remove) dropIfEmpty(file);
      return { client, status: outcome(r, remove, before), detail: file };
    } catch (e) {
      return { client, status: 'failed', detail: `${file}: ${e instanceof Error ? e.message : String(e)} (add it by hand: see README)` };
    }
  });
}

function findClaude(): string | null {
  const exes = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  const extraDirs =
    process.platform === 'darwin'
      ? ['/opt/homebrew/bin', '/usr/local/bin']
      : process.platform === 'win32'
        ? [path.join(process.env.APPDATA ?? '', 'npm')]
        : ['/usr/local/bin'];
  const dirs = [path.join(os.homedir(), '.local', 'bin'), ...extraDirs, ...(process.env.PATH ?? '').split(path.delimiter)];
  for (const d of dirs) {
    if (!d) continue;
    for (const exe of exes) {
      const p = path.join(d, exe);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

function registerClaude(remove: boolean): ClientResult {
  const claudeJson = path.join(os.homedir(), '.claude.json');
  const cli = findClaude();
  if (!cli && !fs.existsSync(claudeJson) && !fs.existsSync(path.join(os.homedir(), '.claude'))) return { client: 'Claude Code', status: 'not-installed' };
  const entry = { type: 'stdio', ...serverCommand(), env: {} };
  if (cli) {
    const isCmd = process.platform === 'win32' && cli.toLowerCase().endsWith('.cmd');
    const run = (args: string[]) =>
      isCmd
        ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cli, ...args], { encoding: 'utf8', timeout: 30_000, windowsHide: true })
        : spawnSync(cli, args, { encoding: 'utf8', timeout: 30_000, windowsHide: true });
    const had = run(['mcp', 'get', SERVER_NAME]).status === 0;
    if (remove) {
      if (!had) return { client: 'Claude Code', status: 'absent' };
      const r = run(['mcp', 'remove', '--scope', 'user', SERVER_NAME]);
      return r.status === 0 ? { client: 'Claude Code', status: 'removed' } : { client: 'Claude Code', status: 'failed', detail: (r.stderr || r.stdout).trim() };
    }
    if (had) run(['mcp', 'remove', '--scope', 'user', SERVER_NAME]);
    const r = run(['mcp', 'add-json', '--scope', 'user', SERVER_NAME, JSON.stringify(entry)]);
    if (r.status === 0) return { client: 'Claude Code', status: had ? 'updated' : 'added' };
    // fall through to the file
  }
  try {
    let before: unknown;
    const r = editJson(claudeJson, (doc) => {
      const servers = (doc.mcpServers ??= {}) as Record<string, unknown>;
      before = servers[SERVER_NAME];
      if (remove) {
        if (!before) return false;
        delete servers[SERVER_NAME];
        return true;
      }
      servers[SERVER_NAME] = entry;
      return JSON.stringify(before) !== JSON.stringify(entry);
    });
    return { client: 'Claude Code', status: outcome(r, remove, before), detail: claudeJson };
  } catch (e) {
    return { client: 'Claude Code', status: 'failed', detail: e instanceof Error ? e.message : String(e) };
  }
}

export function registerClients(opts: { clients: string[]; remove?: boolean }): ClientResult[] {
  const want = (c: string) => opts.clients.includes('all') || opts.clients.includes(c);
  const out: ClientResult[] = [];
  if (want('vscode')) out.push(...registerVsCode(Boolean(opts.remove)));
  if (want('claude')) out.push(registerClaude(Boolean(opts.remove)));
  return out;
}

/** Whether AppForge is in VS Code's (any edition) and Claude Code's user configuration. */
export function registeredIn(): { vscode: boolean; claude: boolean } {
  const hasKey = (file: string, container: 'servers' | 'mcpServers') => {
    if (!fs.existsSync(file)) return false;
    try {
      const doc = parseJsonc(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
      const map = doc[container];
      return Boolean(map && typeof map === 'object' && SERVER_NAME in (map as Record<string, unknown>));
    } catch {
      return false;
    }
  };
  return {
    vscode: vscodeUserDirs().some(({ dir }) => hasKey(path.join(dir, 'mcp.json'), 'servers')),
    claude: hasKey(path.join(os.homedir(), '.claude.json'), 'mcpServers'),
  };
}

/** The JSON to paste into other MCP clients (Cursor, Windsurf, Gemini CLI, Codex, ...). */
export function manualSnippet(): string {
  return JSON.stringify({ mcpServers: { [SERVER_NAME]: serverCommand() } }, null, 2);
}
