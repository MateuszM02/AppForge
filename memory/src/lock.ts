// Stale-safe cross-process lockfile helper for AppForge memory stores.

import fs from 'node:fs';
import path from 'node:path';

/** Runs `fn` holding `<dir>/.appforge-memory.lock`, reclaiming locks from dead PIDs or >30s age. */
export async function withMemoryLock<T>(dir: string, fn: () => Promise<T>, timeoutMs = 10_000): Promise<T> {
  fs.mkdirSync(dir, { recursive: true });
  const lockFile = path.join(dir, '.appforge-memory.lock');
  const deadline = Date.now() + timeoutMs;
  let acquired = false;
  while (!acquired) {
    try {
      const fd = fs.openSync(lockFile, 'wx');
      fs.writeFileSync(fd, `${process.pid}\n${Date.now()}\n`);
      fs.closeSync(fd);
      acquired = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      try {
        const st = fs.statSync(lockFile);
        const raw = fs.readFileSync(lockFile, 'utf8');
        const pid = Number(raw.split('\n')[0]);
        let dead = false;
        if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
          try {
            process.kill(pid, 0);
          } catch (ke) {
            dead = (ke as NodeJS.ErrnoException).code === 'ESRCH';
          }
        }
        if (dead || Date.now() - st.mtimeMs > 30_000) {
          fs.rmSync(lockFile, { force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for memory lock ${lockFile}.`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  try {
    return await fn();
  } finally {
    try {
      fs.rmSync(lockFile, { force: true });
    } catch {
      // ignore
    }
  }
}
