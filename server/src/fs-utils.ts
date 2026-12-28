// Shared filesystem and git metadata helpers used across AppForge modules (pure Node stdlib).

import fs from 'node:fs';
import path from 'node:path';

/** Write text atomically via a same-directory temp file + rename, cleaning up on failure. */
export function writeAtomic(filePath: string, content: string | Buffer): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  try {
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, filePath);
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // best effort cleanup
    }
    throw e;
  }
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
