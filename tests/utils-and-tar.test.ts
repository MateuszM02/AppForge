import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { test } from 'node:test';
import { dirSize, isSafePathInside, readGitHeadInfo, writeAtomic } from '../server/src/fs-utils.js';
import { parseTarGzHeaders } from '../server/src/tar.js';

test('fs-utils: writeAtomic, dirSize, isSafePathInside, and readGitHeadInfo', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-fsutils-'));
  try {
    const f = path.join(dir, 'sub', 'data.json');
    writeAtomic(f, '{"ok":true}\n');
    assert.equal(fs.readFileSync(f, 'utf8'), '{"ok":true}\n');
    assert.equal(dirSize(path.join(dir, 'sub')), 12);
    assert.equal(dirSize(path.join(dir, 'missing')), 0);
    assert.equal(isSafePathInside(dir, f), true);
    assert.equal(isSafePathInside(dir, path.join(dir, '..', 'evil')), false);
    assert.equal(isSafePathInside(path.join(dir, 'sub'), path.join(dir, 'sub-evil', 'x')), false);

    // Synthetic git repo with branch ref
    const gitDir = path.join(dir, '.git');
    const sha = 'b'.repeat(40);
    fs.mkdirSync(path.join(gitDir, 'refs', 'heads'), { recursive: true });
    fs.writeFileSync(path.join(gitDir, 'HEAD'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(gitDir, 'refs', 'heads', 'main'), `${sha}\n`);
    assert.deepEqual(readGitHeadInfo(dir), { commit: sha, branch: 'main', detached: false });

    // Detached HEAD
    fs.writeFileSync(path.join(gitDir, 'HEAD'), `${sha}\n`);
    assert.deepEqual(readGitHeadInfo(dir), { commit: sha, branch: null, detached: true });

    // Packed refs fallback
    const packedSha = 'c'.repeat(40);
    fs.rmSync(path.join(gitDir, 'refs', 'heads', 'main'));
    fs.writeFileSync(path.join(gitDir, 'HEAD'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(gitDir, 'packed-refs'), `# pack-refs\n${packedSha} refs/heads/main\n`);
    assert.deepEqual(readGitHeadInfo(dir), { commit: packedSha, branch: 'main', detached: false });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tar: parseTarGzHeaders extracts relative dirs and blobs while skipping leading repo prefix', () => {
  const mkHeader = (name: string, size: number, typeFlag: string) => {
    const h = Buffer.alloc(512, 0);
    h.write(name, 0, 'utf8');
    h.write(size.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
    h.write(typeFlag, 156, 'ascii');
    return h;
  };
  const body = Buffer.from('hello');
  const pad = Buffer.alloc(512 - body.length, 0);
  const tar = Buffer.concat([
    mkHeader('repo-sha/skills/', 0, '5'),
    mkHeader('repo-sha/skills/SKILL.md', body.length, '0'),
    body,
    pad,
    Buffer.alloc(1024, 0),
  ]);
  const gz = zlib.gzipSync(tar);
  assert.deepEqual(parseTarGzHeaders(gz), [
    { path: 'skills', type: 'tree', sha: '' },
    { path: 'skills/SKILL.md', type: 'blob', sha: '', size: 5 },
  ]);
});
