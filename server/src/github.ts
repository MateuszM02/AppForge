// One GitHub client for every part of AppForge. It keeps the free quota free:
// - API answers are cached with their ETag; a "304 Not Modified" costs nothing against the rate limit.
// - File contents come from raw.githubusercontent.com (no API quota) and, when asked for by commit SHA, are cached
//   forever because they can never change.
// Token: GITHUB_TOKEN or GH_TOKEN, else `gh auth token` when the GitHub CLI is logged in. Without one GitHub allows
// 60 API requests an hour, with one 5,000.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { paths } from './paths.js';
import { logger } from './log.js';

const log = logger('github');
const UA = 'AppForge (+https://github.com/MateuszM02/AppForge)';

let tokenCache: string | null | undefined;
let checkedAt = 0;

export function githubToken(): string | null {
  // A missing token is looked for again after a minute, so `gh auth login` works without restarting the server.
  if (tokenCache !== undefined && (tokenCache !== null || Date.now() - checkedAt < 60_000)) return tokenCache;
  checkedAt = Date.now();
  tokenCache = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null;
  for (const gh of tokenCache ? [] : ghCandidates()) {
    try {
      const r = spawnSync(gh, ['auth', 'token'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
      const t = r.status === 0 ? r.stdout.trim() : '';
      if (t) {
        tokenCache = t;
        break;
      }
    } catch {
      // not there; try the next place
    }
  }
  return tokenCache;
}

/**
 * `gh` on PATH, then where its installers put it. An editor started before the GitHub CLI was installed keeps its
 * old PATH, and so does the MCP server it starts.
 */
function ghCandidates(): string[] {
  const out = ['gh'];
  if (process.platform === 'win32') {
    for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]) {
      if (base) out.push(path.join(base, 'GitHub CLI', 'gh.exe'));
    }
    if (process.env.USERPROFILE) out.push(path.join(process.env.USERPROFILE, 'scoop', 'shims', 'gh.exe'));
  } else {
    out.push('/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh', '/home/linuxbrew/.linuxbrew/bin/gh', '/snap/bin/gh');
  }
  return out.filter((p) => p === 'gh' || fs.existsSync(p));
}

export interface RateInfo {
  limit: number | null;
  remaining: number | null;
  resetAt: string | null;
  authenticated: boolean;
}

const rate: RateInfo = { limit: null, remaining: null, resetAt: null, authenticated: false };

export function rateInfo(): RateInfo {
  return { ...rate, authenticated: githubToken() !== null };
}

export class GitHubError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

let db: DatabaseSync | null = null;

function cacheDb(): DatabaseSync {
  if (db) return db;
  fs.mkdirSync(paths.cache, { recursive: true });
  db = new DatabaseSync(path.join(paths.cache, 'github.db'));
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS http (url TEXT PRIMARY KEY, etag TEXT, body TEXT NOT NULL, fetched_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS raw (key TEXT PRIMARY KEY, body TEXT NOT NULL, fetched_at INTEGER NOT NULL);
  `);
  return db;
}

export function closeGithubCache(): void {
  if (!db) return;
  try {
    db.close();
  } catch {
    // ignore close errors during shutdown
  }
  db = null;
}

const VALID_GH_SEGMENT = /^[A-Za-z0-9._-]+$/;
const MAX_RAW_TEXT_BYTES = 10 * 1024 * 1024;
const MAX_RAW_BUF_BYTES = 25 * 1024 * 1024;
const MAX_TARBALL_GZ_BYTES = 50 * 1024 * 1024;
const MAX_TARBALL_OUT_BYTES = 200 * 1024 * 1024;

function assertRepoPart(value: string, label: string): string {
  if (!value || value === '.' || value === '..' || !VALID_GH_SEGMENT.test(value)) {
    throw new Error(`Invalid GitHub ${label}: "${value}"`);
  }
  return value;
}

function assertSafeRef(ref: string): string {
  if (!ref || ref.includes('..') || /[\s?#\\\0]/.test(ref)) {
    throw new Error(`Invalid GitHub ref: "${ref}"`);
  }
  return ref;
}

function validateRawPath(filePath: string): string[] {
  if (!filePath || /[?#\\\0]/.test(filePath)) throw new Error(`Invalid GitHub file path: "${filePath}"`);
  const segs = filePath.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..')) throw new Error(`Invalid GitHub file path: "${filePath}"`);
  return segs;
}

async function readBoundedBuffer(res: Response, maxBytes: number, label: string): Promise<Buffer> {
  const len = Number(res.headers.get('content-length') ?? '0');
  if (len > maxBytes) throw new GitHubError(`${label} exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit`, 413);
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new GitHubError(`${label} exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit`, 413);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

function apiHeaders(): Record<string, string> {
  const h: Record<string, string> = {
    'User-Agent': UA,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const t = githubToken();
  if (t) h.Authorization = `Bearer ${t}`;
  return h;
}

function noteRate(res: Response): void {
  const n = (k: string) => {
    const v = res.headers.get(k);
    return v === null ? null : Number(v);
  };
  if (res.headers.has('x-ratelimit-remaining')) {
    rate.limit = n('x-ratelimit-limit');
    rate.remaining = n('x-ratelimit-remaining');
    const reset = n('x-ratelimit-reset');
    rate.resetAt = reset ? new Date(reset * 1000).toISOString() : null;
  }
}

function rateLimitMessage(): string {
  const when = rate.resetAt ? ` It resets at ${rate.resetAt}.` : '';
  const how = githubToken()
    ? ''
    : ' Log in with the GitHub CLI (`gh auth login`) or set GITHUB_TOKEN to get 5,000 requests an hour instead of 60.';
  return `GitHub API rate limit reached.${when}${how}`;
}

/**
 * GET an API path ("/repos/o/r") or full URL, as JSON. Cached answers younger than `maxAgeSec` are returned without
 * a request; older ones are revalidated with their ETag.
 */
export async function ghApi<T = unknown>(pathOrUrl: string, opts: { maxAgeSec?: number } = {}): Promise<T> {
  const url = pathOrUrl.startsWith('http') ? pathOrUrl : `https://api.github.com${pathOrUrl}`;
  const parsed = new URL(url);
  if (parsed.origin !== 'https://api.github.com') {
    throw new Error(`Refusing to send GitHub API request to unexpected origin: ${parsed.origin}`);
  }
  const row = cacheDb().prepare('SELECT etag, body, fetched_at FROM http WHERE url = ?').get(url) as
    | { etag: string | null; body: string; fetched_at: number }
    | undefined;
  if (row && opts.maxAgeSec && Date.now() - row.fetched_at < opts.maxAgeSec * 1000) return JSON.parse(row.body) as T;

  const headers = apiHeaders();
  if (row?.etag) headers['If-None-Match'] = row.etag;
  let res: Response;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
  } catch (e) {
    if (row) {
      log.warn(`offline, using cached ${url}`);
      return JSON.parse(row.body) as T;
    }
    throw e;
  }
  noteRate(res);
  if (res.status === 304 && row) {
    cacheDb().prepare('UPDATE http SET fetched_at = ? WHERE url = ?').run(Date.now(), url);
    return JSON.parse(row.body) as T;
  }
  if ((res.status === 403 || res.status === 429) && rate.remaining === 0) {
    if (row) return JSON.parse(row.body) as T;
    throw new GitHubError(rateLimitMessage(), res.status);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new GitHubError(`GitHub ${res.status} for ${url}: ${text.slice(0, 200)}`, res.status);
  }
  const body = await res.text();
  cacheDb()
    .prepare('INSERT OR REPLACE INTO http (url, etag, body, fetched_at) VALUES (?, ?, ?, ?)')
    .run(url, res.headers.get('etag'), body, Date.now());
  return JSON.parse(body) as T;
}

/** GET one file from raw.githubusercontent.com; null when it does not exist. */
async function rawRequest(owner: string, repo: string, ref: string, filePath: string, timeoutMs: number): Promise<Response | null> {
  const safeOwner = assertRepoPart(owner, 'owner');
  const safeRepo = assertRepoPart(repo, 'repo');
  const safeRef = assertSafeRef(ref);
  const segs = validateRawPath(filePath);
  const url = `https://raw.githubusercontent.com/${safeOwner}/${safeRepo}/${safeRef.split('/').map(encodeURIComponent).join('/')}/${segs.map(encodeURIComponent).join('/')}`;
  const headers: Record<string, string> = { 'User-Agent': UA };
  const t = githubToken();
  if (t) headers.Authorization = `Bearer ${t}`;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (res.status === 404) return null;
  if (!res.ok) throw new GitHubError(`raw.githubusercontent.com ${res.status} for ${safeOwner}/${safeRepo}/${filePath}`, res.status);
  return res;
}

/**
 * A file's text from raw.githubusercontent.com (no API quota). `ref` should be a commit SHA when possible: those
 * answers are cached forever. Returns null for a missing file.
 */
export async function ghRaw(owner: string, repo: string, ref: string, filePath: string): Promise<string | null> {
  const immutable = /^[0-9a-f]{40}$/.test(ref);
  const key = `${owner}/${repo}@${ref}:${filePath}`;
  if (immutable) {
    const row = cacheDb().prepare('SELECT body FROM raw WHERE key = ?').get(key) as { body: string } | undefined;
    if (row) return row.body;
  }
  const res = await rawRequest(owner, repo, ref, filePath, 30_000);
  if (!res) return null;
  const body = (await readBoundedBuffer(res, MAX_RAW_TEXT_BYTES, `${owner}/${repo}/${filePath}`)).toString('utf8');
  if (immutable) cacheDb().prepare('INSERT OR REPLACE INTO raw (key, body, fetched_at) VALUES (?, ?, ?)').run(key, body, Date.now());
  return body;
}

/** A file's bytes (for installing: skills can carry images and fonts). Not cached. */
export async function ghRawBuffer(owner: string, repo: string, ref: string, filePath: string): Promise<Buffer | null> {
  const res = await rawRequest(owner, repo, ref, filePath, 60_000);
  return res ? readBoundedBuffer(res, MAX_RAW_BUF_BYTES, `${owner}/${repo}/${filePath}`) : null;
}

/** The commit SHA a branch (default: the repo's default branch) points at. Free when unchanged (ETag). */
export async function ghHeadSha(owner: string, repo: string, ref = 'HEAD'): Promise<string> {
  if (/^[0-9a-f]{40}$/.test(ref)) return ref;
  // git's own protocol costs no API quota; the API (with ETag) is the fallback when git is missing.
  const viaGit = lsRemote(owner, repo, ref);
  if (viaGit) return viaGit;
  const commit = await ghApi<{ sha: string }>(`/repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}`);
  return commit.sha;
}

function lsRemote(owner: string, repo: string, ref: string): string | null {
  try {
    const r = spawnSync('git', ['ls-remote', `https://github.com/${owner}/${repo}.git`, ref], {
      encoding: 'utf8',
      timeout: 20_000,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
    });
    if (r.status !== 0) return null;
    const lines = r.stdout.trim().split('\n').map((l) => l.split('\t')) as Array<[string, string]>;
    const want = ref === 'HEAD' ? ['HEAD'] : [`refs/heads/${ref}`, `refs/tags/${ref}^{}`, `refs/tags/${ref}`];
    for (const w of want) {
      const hit = lines.find((l) => l[1] === w);
      if (hit && /^[0-9a-f]{40}$/.test(hit[0])) return hit[0];
    }
    return null;
  } catch {
    return null;
  }
}

export interface TreeEntry {
  path: string;
  type: 'blob' | 'tree' | 'commit';
  sha: string;
  size?: number;
}

/** Every file of a repo at a commit, in one request (cached forever per SHA). */
export async function ghTree(owner: string, repo: string, sha: string): Promise<TreeEntry[]> {
  const key = `tarball-tree:${owner}/${repo}@${sha}`;
  const cached = cacheDb().prepare('SELECT body FROM raw WHERE key = ?').get(key) as { body: string } | undefined;
  if (cached) return JSON.parse(cached.body) as TreeEntry[];
  try {
    const tree = await ghApi<{ tree: TreeEntry[]; truncated: boolean }>(
      `/repos/${owner}/${repo}/git/trees/${sha}?recursive=1`,
      { maxAgeSec: 365 * 24 * 3600 },
    );
    if (!tree.truncated) return tree.tree;
    log.warn(`tree of ${owner}/${repo} is truncated by GitHub; listing the tarball instead`);
  } catch (e) {
    if (!(e instanceof GitHubError) || (e.status !== 403 && e.status !== 429)) throw e;
    log.warn(`GitHub API limit reached; listing ${owner}/${repo} from its tarball instead`);
  }
  const entries = await tarballTree(owner, repo, sha);
  if (/^[0-9a-f]{40}$/.test(sha)) cacheDb().prepare('INSERT OR REPLACE INTO raw (key, body, fetched_at) VALUES (?, ?, ?)').run(key, JSON.stringify(entries), Date.now());
  return entries;
}

/**
 * File list of a repo from codeload.github.com's tarball (no API quota). Reads tar headers only; file bodies are
 * skipped, never written anywhere.
 */
export async function tarballTree(owner: string, repo: string, ref: string): Promise<TreeEntry[]> {
  const safeOwner = assertRepoPart(owner, 'owner');
  const safeRepo = assertRepoPart(repo, 'repo');
  const safeRef = assertSafeRef(ref);
  const res = await fetch(`https://codeload.github.com/${safeOwner}/${safeRepo}/tar.gz/${safeRef}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new GitHubError(`codeload ${res.status} for ${safeOwner}/${safeRepo}@${safeRef}`, res.status);
  const gz = await readBoundedBuffer(res, MAX_TARBALL_GZ_BYTES, `tarball ${safeOwner}/${safeRepo}`);
  const tar = zlib.gunzipSync(gz, { maxOutputLength: MAX_TARBALL_OUT_BYTES });
  const out: TreeEntry[] = [];
  let longName: string | null = null;
  for (let off = 0; off + 512 <= tar.length; ) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a: number, b: number) => h.subarray(a, b).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(str(124, 136).trim() || '0', 8);
    const type = String.fromCharCode(h[156]!);
    const prefix = str(345, 500);
    const body = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      const m = /\d+ path=([^\n]*)\n/.exec(body.toString('utf8'));
      longName = m ? m[1]! : null;
      continue;
    }
    if (type === 'g') continue;
    const full = longName ?? (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100));
    longName = null;
    const rel = full.split('/').slice(1).join('/').replace(/\/$/, '');
    if (!rel) continue;
    if (type === '5') out.push({ path: rel, type: 'tree', sha: '' });
    else if (type === '0' || type === '\0' || type === '') out.push({ path: rel, type: 'blob', sha: '', size });
  }
  return out;
}

/** "owner/name", a GitHub URL or "owner/name/sub/path" -> owner and repo. */
export function parseRepo(ref: string): { owner: string; repo: string } {
  const cleaned = ref.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/, '');
  const [owner, repo] = cleaned.split('/');
  if (!owner || !repo) throw new Error(`Expected "owner/name", got "${ref}"`);
  return { owner: assertRepoPart(owner, 'owner'), repo: assertRepoPart(repo, 'repo') };
}
