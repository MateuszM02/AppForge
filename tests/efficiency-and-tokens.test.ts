import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { MemoryService } from '../memory/src/memory.js';
import { registerMemoryTools } from '../memory/src/tools.js';
import { registerRepoTools } from '../RepoRadar/src/tools.js';
import { registerSkillTools } from '../skill-browser/src/tools.js';
import { registerBrowserTools } from '../camofox-browser/src/tools.js';
import { loadConfig } from '../server/src/config.js';
import { json } from '../server/src/context.js';
import { Catalog } from '../skill-sources/src/catalog.js';
import { indexTreeByDir, loadCommunityCatalog } from '../skill-sources/src/sync.js';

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

test('0.6.2 wave 3: recall token budget matches 400-char cap, tool descriptions <= 250 chars, corrupt community catalog', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-w3-'));
  try {
    const mem = new MemoryService(path.join(dir, 'mem'), () => ({ maxEntries: 500, maxMB: 5, keepArchive: true, starterPack: false }));
    await mem.init();
    const longBody = 'alpha beta gamma delta epsilon '.repeat(96);
    for (let i = 0; i < 4; i++) {
      await mem.write({ kind: 'fact', title: `Long item ${i} alpha`, body: `${longBody} id${i}`, scope: 'global' });
    }
    const hits = await mem.recall({ query: 'alpha beta gamma', scope: 'global', budgetTokens: 600, limit: 4 });
    assert.equal(hits.length, 4, `expected 4 truncated hits inside 600-token budget, got ${hits.length}`);

    const descs: Array<{ name: string; len: number }> = [];
    const fakeCtx = {
      server: {
        registerTool: (name: string, meta: { description?: string }) => descs.push({ name, len: String(meta?.description ?? '').length }),
        registerResource: () => undefined,
      },
      config: () => loadConfig(),
      onClose: () => undefined,
      project: async () => ({ key: 't', name: 't', dir: null, remote: null }),
    };
    registerMemoryTools(fakeCtx as never);
    registerRepoTools(fakeCtx as never);
    registerSkillTools(fakeCtx as never);
    registerBrowserTools(fakeCtx as never);
    for (const d of descs) {
      assert.ok(d.len <= 250, `tool ${d.name} description too long: ${d.len} chars`);
    }

    const badFile = path.join(dir, 'community.json');
    fs.writeFileSync(badFile, '{not-json');
    const cat = new Catalog(path.join(dir, 'cat.db'));
    const report = loadCommunityCatalog(cat, badFile);
    assert.equal(report.status, 'failed');
    cat.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
