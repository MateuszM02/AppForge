// Pure-Node POSIX tar header parser for listing GitHub repository tarballs without touching disk.

import zlib from 'node:zlib';

export interface TreeEntry {
  path: string;
  type: 'blob' | 'tree' | 'commit';
  sha: string;
  size?: number;
}

/** Parse uncompressed tar bytes into relative TreeEntry items (strips the leading repo-ref/ directory). */
export function parseTarHeaders(tar: Buffer): TreeEntry[] {
  const out: TreeEntry[] = [];
  let longName: string | null = null;
  for (let off = 0; off + 512 <= tar.length; ) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a: number, b: number) => h.subarray(a, b).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(str(124, 136).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) break;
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

/** Gunzip a bounded buffer and parse its tar headers. */
export function parseTarGzHeaders(gz: Buffer, maxOutputLength = 200 * 1024 * 1024): TreeEntry[] {
  return parseTarHeaders(zlib.gunzipSync(gz, { maxOutputLength }));
}
