import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { MemoryService } from '../memory/src/memory.js';
import { json } from '../server/src/context.js';
import { indexTreeByDir } from '../skill-sources/src/sync.js';

test('context.json outputs compact JSON without pretty-print whitespace', () => {
  const res = json({ a: 1, b: [2, 3], c: { d: 'ok' } });
  const txt = res.content[0]!.type === 'text' ? res.content[0]!.text : '';
  assert.equal(txt, '{"a":1,"b":[2,3],"c":{"d":"ok"}}');
  assert.ok(!txt.includes('\n'));
});

test('indexTreeByDir computes exact nested blob counts and prefers LICENSE.txt', () => {
  const idx = indexTreeByDir([
    { path: 'skills/pdf/SKILL.md', type: 'blob', sha: '1' },
    { path: 'skills/pdf/scripts/run.py', type: 'blob', sha: '2' },
    { path: 'skills/pdf/LICENSE', type: 'blob', sha: '3' },
    { path: 'skills/pdf/LICENSE.txt', type: 'blob', sha: '4' },
    { path: 'skills/empty', type: 'tree', sha: '5' },
  ]);
  assert.equal(idx.blobCounts.get('skills/pdf'), 4);
  assert.equal(idx.blobCounts.get('skills/pdf/scripts'), 1);
  assert.equal(idx.blobCounts.get('skills'), 4);
  assert.equal(idx.blobCounts.get(''), 4);
  assert.equal(idx.licenseByDir.get('skills/pdf'), 'skills/pdf/LICENSE.txt');
});

test('MemoryService caches PROJECT.json reads and refreshes on overwrite', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-projcache-'));
  try {
    const mem = new MemoryService(dir, () => ({ maxEntries: 500, maxMB: 5, keepArchive: true, starterPack: false }));
    await mem.init();
    const project = { key: 'alpha-11223344', name: 'Alpha', dir: null, remote: null };
    const written = await mem.write({ kind: 'fact', title: 'Alpha fact', body: 'Body', scope: 'project', project });
    assert.equal(mem.read(written.id).project, 'Alpha');

    // Update PROJECT.json externally with a new name and strictly newer mtime.
    const projFile = path.join(dir, 'projects', project.key, 'PROJECT.json');
    fs.writeFileSync(projFile, JSON.stringify({ ...project, name: 'Alpha Renamed' }, null, 2));
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(projFile, later, later);
    assert.equal(mem.read(written.id).project, 'Alpha Renamed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
