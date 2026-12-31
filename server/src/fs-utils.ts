// Shared filesystem and git metadata helpers used across AppForge modules (pure Node stdlib).

import fs from 'node:fs';
import path from 'node:path';

/** True when `v` is a non-null plain object (not an array). */
export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Synchronous sleep for short Windows rename backoff without busy-looping. */
function sleepSyncMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Write text or binary data atomically with fsync, mode preservation, and Windows lock retries. */
export function writeAtomic(filePath: string, content: string | Buffer): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  let mode: number | undefined;
  try {
    mode = fs.statSync(filePath).mode & 0o777;
  } catch {
    mode = undefined;
  }
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  try {
    const fd = fs.openSync(tmp, 'wx', mode ?? 0o666);
    try {
      const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
      let offset = 0;
      while (offset < buf.length) {
        offset += fs.writeSync(fd, buf, offset, buf.length - offset);
      }
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const maxAttempts = process.platform === 'win32' ? 5 : 1;
    for (let attempt = 1; ; attempt++) {
      try {
        fs.renameSync(tmp, filePath);
        break;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (attempt < maxAttempts && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
          sleepSyncMs(25 * attempt);
          continue;
        }
        throw e;
      }
    }
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // best effort cleanup
    }
    throw e;
  }
}

const CORRUPT_SQLITE_RE = /SQLITE_CORRUPT|SQLITE_NOTADB|database disk image is malformed|not a database|file is not a database/i;

export function isSqliteCorruptionError(err: unknown): boolean {
  const msg = err instanceof Error ? `${(err as { code?: unknown }).code ?? ''} ${err.message}` : String(err);
  return CORRUPT_SQLITE_RE.test(msg);
}

/** Move a corrupt SQLite database (plus `-wal` and `-shm` sidecars) aside to `<dbPath>.corrupt.<ts>`. */
export function quarantineSqliteDb(dbPath: string): string | null {
  if (!fs.existsSync(dbPath) && !fs.existsSync(`${dbPath}-wal`) && !fs.existsSync(`${dbPath}-shm`)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const baseDest = `${dbPath}.corrupt.${stamp}`;
  let moved = false;
  for (const suffix of ['', '-wal', '-shm']) {
    const src = `${dbPath}${suffix}`;
    if (!fs.existsSync(src)) continue;
    try {
      fs.renameSync(src, `${baseDest}${suffix}`);
      moved = true;
    } catch {
      // best effort quarantine
    }
  }
  if (moved) {
    process.stderr.write(`[sqlite] quarantined corrupt database ${dbPath} -> ${baseDest}\n`);
    return baseDest;
  }
  return null;
}

/** Recursive size in bytes of a file or directory (returns 0 if missing). */
export function dirSize(target: string): number {
  let total = 0;
  try {
    const st = fs.statSync(target);
    if (!st.isDirectory()) return st.size;
    for (const d of fs.readdirSync(target, { withFileTypes: true })) {
      const p = path.join(target, d.name);
      try {
        total += d.isDirectory() ? dirSize(p) : fs.statSync(p).size;
      } catch {
        // skip broken symlink or vanished entry
      }
    }
  } catch {
    // missing or unreadable entry
  }
  return total;
}

/** True when `candidate` resolves strictly inside `baseDir`. */
export function isSafePathInside(baseDir: string, candidate: string): boolean {
  const root = path.resolve(baseDir);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  const resolved = path.resolve(candidate);
  if (process.platform === 'win32') {
    return resolved.toLowerCase().startsWith(prefix.toLowerCase());
  }
  return resolved.startsWith(prefix);
}

export interface GitHeadInfo {
  commit: string | null;
  branch: string | null;
  detached: boolean;
}

function readPackedRef(gitDir: string, refName: string): string | null {
  try {
    const lines = fs.readFileSync(path.join(gitDir, 'packed-refs'), 'utf8').split(/\r?\n/);
    for (const line of lines) {
      if (!line || line.startsWith('#') || line.startsWith('^')) continue;
      const [sha, ref] = line.split(' ');
      if (ref === refName && sha && /^[0-9a-f]{40}$/i.test(sha)) return sha;
    }
  } catch {
    // no packed-refs
  }
  return null;
}

/** Read `.git/HEAD` (and packed-refs if needed) in pure Node without spawning git. */
export function readGitHeadInfo(repoDir: string): GitHeadInfo | null {
  try {
    let gitDir = path.join(repoDir, '.git');
    if (!fs.existsSync(gitDir)) return null;
    if (fs.statSync(gitDir).isFile()) {
      const m = /gitdir:\s*(.+)/.exec(fs.readFileSync(gitDir, 'utf8'));
      if (!m) return null;
      gitDir = path.resolve(repoDir, m[1]!.trim());
    }
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (head.startsWith('ref: ')) {
      const refName = head.slice(5).trim();
      const branch = refName.startsWith('refs/heads/') ? refName.slice('refs/heads/'.length) : refName;
      let commit: string | null = null;
      const refPath = path.join(gitDir, ...refName.split('/'));
      if (fs.existsSync(refPath)) {
        const raw = fs.readFileSync(refPath, 'utf8').trim();
        if (/^[0-9a-f]{40}$/i.test(raw)) commit = raw;
      }
      if (!commit) {
        const commonFile = path.join(gitDir, 'commondir');
        const packedDir = fs.existsSync(commonFile)
          ? path.resolve(gitDir, fs.readFileSync(commonFile, 'utf8').trim())
          : gitDir;
        commit = readPackedRef(packedDir, refName);
      }
      return { commit, branch, detached: false };
    }
    if (/^[0-9a-f]{40}$/i.test(head)) return { commit: head, branch: null, detached: true };
    return { commit: null, branch: null, detached: true };
  } catch {
    return null;
  }
}
