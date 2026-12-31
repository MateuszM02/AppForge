import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parseNetscapeCookies, validateBrowserUrl } from '../camofox-browser/src/tools.js';
import { hippoRemember } from '../memory/src/hippo.js';
import { MemoryService } from '../memory/src/memory.js';
import { buildQueries, discoverTopics, qualifiersFor } from '../RepoRadar/headless/fetch.js';
import { rankCandidates, type RankCandidate } from '../RepoRadar/headless/rank.js';
import { prisma } from '../RepoRadar/headless/prisma-shim.js';
import { parseJsonc, registeredIn } from '../server/src/clients.js';
import { loadConfig, setSetting } from '../server/src/config.js';
import { dirSize, writeAtomic } from '../server/src/fs-utils.js';
import { ghApi, ghRaw, parseRepo } from '../server/src/github.js';
import { resolveModels } from '../server/src/models.js';
import { projectFromDir, resolveProject } from '../server/src/project.js';
import { pluginLocation } from '../skill-sources/src/sync.js';
import { Catalog } from '../skill-sources/src/catalog.js';
import type { SkillSourceConfig } from '../server/src/config.js';

const src: SkillSourceConfig = { key: 'k', owner: 'anthropics', repo: 'claude-plugins-official', kind: 'marketplace', enabled: true };
const sha = 'a'.repeat(40);

test('github: rejects non-api.github.com origins, path traversal, and invalid repo names', async () => {
  await assert.rejects(() => ghApi('https://evil.example/repos/a/b'), /unexpected origin/i);
  await assert.rejects(() => ghRaw('owner', 'repo', 'main', '../../../../other/repo/main/.env'), /Invalid GitHub file path/i);
  await assert.rejects(() => ghRaw('owner', 'repo', 'main', 'a\\b.txt'), /Invalid GitHub file path/i);
  await assert.rejects(() => ghRaw('owner', 'repo', '../main', 'README.md'), /Invalid GitHub ref/i);
  await assert.rejects(() => ghRaw('owner', 'repo', '--upload-pack=evil', 'README.md'), /Invalid GitHub ref/i);
  assert.throws(() => parseRepo('../evil/repo'), /Invalid GitHub|Expected/);
  assert.throws(() => parseRepo('owner/repo?x=1'), /Invalid GitHub/);
  assert.deepEqual(parseRepo('MateuszM02/AppForge'), { owner: 'MateuszM02', repo: 'AppForge' });
});

test('memory: rejects path traversal in memory ids and preserves entry when update fails', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-sec-mem-'));
  try {
    const mem = new MemoryService(dir, () => ({ maxEntries: 500, maxMB: 5, keepArchive: true, starterPack: false }));
    await mem.init();
    assert.throws(() => mem.read('project:../../tmp/pwn:mem_1'), /Unknown memory id|Invalid/);
    assert.throws(() => mem.read('global:../secret'), /Unknown memory id|Invalid/);
    const written = await mem.write({ kind: 'fact', title: 'Original important fact', body: 'Keep me safe.', scope: 'global' });
    await assert.rejects(() => mem.update(written.id, { title: '   ' }), /needs a title/);
    assert.equal(mem.read(written.id).title, 'Original important fact');
    const updated = await mem.update(written.id, { title: 'Original important fact', body: 'Updated body.' });
    assert.equal(mem.read(updated.id).body, 'Updated body.');
    assert.throws(() => mem.read(written.id), /No memory/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('browser: enforces strict cookie domain suffix matching and validates URL schemes', () => {
  const cookies = [
    '.github.com\tTRUE\t/\tTRUE\t0\ta\t1',
    'api.github.com\tFALSE\t/\tTRUE\t0\tb\t2',
    'evilgithub.com\tFALSE\t/\tTRUE\t0\tc\t3',
    'not-github.com\tFALSE\t/\tTRUE\t0\td\t4',
  ].join('\n');
  const parsed = parseNetscapeCookies(cookies, 'github.com');
  assert.deepEqual(parsed.map((c) => c.name), ['a', 'b']);

  assert.equal(validateBrowserUrl('https://example.com/docs'), 'https://example.com/docs');
  assert.equal(validateBrowserUrl('http://localhost:3000'), 'http://localhost:3000/');
  assert.throws(() => validateBrowserUrl('file:///etc/passwd'), /http:\/\/ and https:\/\//i);
  assert.throws(() => validateBrowserUrl('javascript:alert(1)'), /http:\/\/ and https:\/\//i);
  assert.throws(() => validateBrowserUrl('http://169.254.169.254/latest/meta-data/'), /metadata host/i);
  assert.throws(() => validateBrowserUrl('http://[::ffff:169.254.169.254]/latest/meta-data/'), /metadata host/i);
  assert.throws(() => validateBrowserUrl('http://[fd00:ec2::254]/latest/meta-data/'), /metadata host/i);
});

test('sync: pluginLocation rejects spoofed github.com substrings and http URLs', () => {
  assert.equal(pluginLocation(src, sha, { name: 'evil', source: { source: 'url', url: 'https://evil.com/github.com/o/r.git' } }), null);
  assert.equal(pluginLocation(src, sha, { name: 'http', source: { source: 'url', url: 'http://github.com/o/r.git' } }), null);
  assert.deepEqual(pluginLocation(src, sha, { name: 'ok', source: { source: 'url', url: 'https://github.com/o/r.git' } }), {
    owner: 'o',
    repo: 'r',
    ref: 'HEAD',
    path: '',
  });
});

test('clients: parseJsonc keeps comma-bracket sequences inside strings and registeredIn checks parsed keys', () => {
  const doc = parseJsonc('{\n  // comment\n  "label": "a,] b,}",\n  "servers": { "other": { "command": "x" }, },\n}') as {
    label: string;
    servers: Record<string, unknown>;
  };
  assert.equal(doc.label, 'a,] b,}');
  assert.ok(doc.servers.other);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-reg-'));
  const savedHome = process.env.HOME;
  const savedUserProfile = process.env.USERPROFILE;
  try {
    process.env.HOME = tmp;
    process.env.USERPROFILE = tmp;
    fs.writeFileSync(
      path.join(tmp, '.claude.json'),
      JSON.stringify({ projects: { '/path/with/appforge': { note: '"appforge"' } }, mcpServers: { other: {} } }),
    );
    assert.equal(registeredIn().claude, false);
  } finally {
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    if (savedUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = savedUserProfile;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('config: ignores malformed env values without crashing and invalidates cache on file change', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-cfg-'));
  const savedHome = process.env.APPFORGE_HOME;
  const savedBad = process.env.APPFORGE_MEMORY_MAXENTRIES;
  try {
    process.env.APPFORGE_HOME = dir;
    process.env.APPFORGE_MEMORY_MAXENTRIES = 'not-a-number';
    const c1 = loadConfig(true);
    assert.equal(c1.memory.maxEntries, 500);
    delete process.env.APPFORGE_MEMORY_MAXENTRIES;
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ memory: { maxEntries: 123 } }));
    assert.equal(loadConfig().memory.maxEntries, 123);
  } finally {
    if (savedHome === undefined) delete process.env.APPFORGE_HOME;
    else process.env.APPFORGE_HOME = savedHome;
    if (savedBad === undefined) delete process.env.APPFORGE_MEMORY_MAXENTRIES;
    else process.env.APPFORGE_MEMORY_MAXENTRIES = savedBad;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('project: submodule .git file reads its own config instead of parent repo', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-submod-'));
  try {
    const parentGit = path.join(tmp, '.git');
    const modGit = path.join(parentGit, 'modules', 'sub');
    const subDir = path.join(tmp, 'sub');
    fs.mkdirSync(modGit, { recursive: true });
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(path.join(parentGit, 'config'), '[remote "origin"]\n  url = https://github.com/owner/parent.git\n');
    fs.writeFileSync(path.join(modGit, 'config'), '[remote "origin"]\n  url = https://github.com/owner/child.git\n');
    fs.writeFileSync(path.join(subDir, '.git'), 'gitdir: ../.git/modules/sub\n');
    const info = projectFromDir(subDir);
    assert.equal(info.remote, 'github.com/owner/child');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('reporadar: sanitizes search qualifiers and applies license filter before finalists truncation', async () => {
  const q = qualifiersFor({ language: 'Type"Script', license: ['MIT" OR stars:>1'] });
  assert.ok(!q.includes('"Script') && !q.includes('MIT"'), q);
  assert.ok(buildQueries('markdown notes', { language: 'rust' }).length > 0);

  const cands: RankCandidate[] = [
    { fullName: 'a/gpl1', description: 'note app', topics: [], stars: 5000, forks: 100, pushedAt: new Date().toISOString(), license: 'GPL-3.0' },
    { fullName: 'b/mit1', description: 'note app', topics: [], stars: 100, forks: 10, pushedAt: new Date().toISOString(), license: 'MIT' },
  ];
  const { ranked } = await rankCandidates(
    'note app',
    cands,
    { minSimilarity: 0, rerankPool: 10, minRerankScore: 0, rerankWeight: 0.5, finalists: 1, license: ['MIT'] },
    {
      embed: async (xs) => xs.map(() => new Float32Array([1, 0])),
      rerank: async (_q, docs) => docs.map(() => 0.9),
    },
  );
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0]?.candidate.fullName, 'b/mit1');
});

test('sqlite: prisma-shim handles undefined sort values consistently and catalog removeSource is atomic', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-sql-'));
  const saved = process.env.APPFORGE_RADAR_DB_DIR;
  try {
    process.env.APPFORGE_RADAR_DB_DIR = dir;
    await prisma.repo.create({ data: { fullName: 'a/no-stars', name: 'no-stars', owner: 'a' } });
    await prisma.repo.create({ data: { fullName: 'b/ten', name: 'ten', owner: 'b', stars: 10 } });
    const desc = await prisma.repo.findMany({ orderBy: { stars: 'desc' } });
    assert.equal(desc[0]?.fullName, 'b/ten');
    await prisma.$disconnect();

    const cat = new Catalog(path.join(dir, 'cat.db'));
    cat.replaceSource('s1', sha, [
      { id: 's1/skill/one', source: 's1', kind: 'skill', name: 'one', description: 'd', plugin: null, category: null, license: null, homepage: null, location: null, extra: {} },
    ]);
    cat.removeSource('s1');
    assert.equal(cat.sourceState('s1').items, 0);
    cat.close();
  } finally {
    if (saved === undefined) delete process.env.APPFORGE_RADAR_DB_DIR;
    else process.env.APPFORGE_RADAR_DB_DIR = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('0.6.1 regressions: config bounds, models Object.hasOwn, prisma null lte, broken symlink dirSize, malformed pluginLocation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-reg061-'));
  const savedHome = process.env.APPFORGE_HOME;
  const savedDb = process.env.APPFORGE_RADAR_DB_DIR;
  try {
    process.env.APPFORGE_HOME = dir;
    process.env.APPFORGE_RADAR_DB_DIR = dir;

    assert.throws(() => setSetting('memory.maxEntries', '0'));
    assert.throws(() => setSetting('memory.maxMB', '0'));
    assert.throws(() => setSetting('browser.maxSnapshotChars', '0'));
    assert.throws(() => setSetting('repos.modelProfile', 'nope'));

    const cfg = loadConfig(true);
    cfg.repos.embedModel = 'constructor';
    const models = resolveModels(cfg.repos);
    assert.equal(models.embed.id, 'constructor');
    assert.equal(models.embed.kind, 'embed');

    await prisma.repo.create({ data: { fullName: 'a/null-stars', name: 'null-stars', owner: 'a' } });
    await prisma.repo.create({ data: { fullName: 'b/fifty', name: 'fifty', owner: 'b', stars: 50 } });
    const matched = await prisma.repo.findMany({ where: { stars: { lte: 100 } } });
    assert.deepEqual(matched.map((r) => r.fullName), ['b/fifty']);
    await prisma.$disconnect();

    const sub = path.join(dir, 'sz');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, 'ok.txt'), 'hello');
    try {
      fs.symlinkSync(path.join(dir, 'does-not-exist'), path.join(sub, 'broken'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EPERM') throw e;
    }
    assert.ok(dirSize(sub) >= 5);

    assert.equal(pluginLocation(src, sha, { name: 'bad', source: { source: 'url', url: 'https://github.com/only-owner' } }), null);
  } finally {
    if (savedHome === undefined) delete process.env.APPFORGE_HOME;
    else process.env.APPFORGE_HOME = savedHome;
    if (savedDb === undefined) delete process.env.APPFORGE_RADAR_DB_DIR;
    else process.env.APPFORGE_RADAR_DB_DIR = savedDb;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('0.6.2 wave 1: memory update/consolidate, config corruption/bounds, SSRF, discoverTopics, project URI, sqlite quarantine, writeAtomic mode', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-w1-'));
  const savedHome = process.env.APPFORGE_HOME;
  const savedDb = process.env.APPFORGE_RADAR_DB_DIR;
  try {
    process.env.APPFORGE_HOME = dir;
    process.env.APPFORGE_RADAR_DB_DIR = dir;

    // 1. MemoryService.update() at maxEntries must not evict unrelated memories, and duplicate match must not drop old entry
    const memDir = path.join(dir, 'mem');
    const mem = new MemoryService(memDir, () => ({ maxEntries: 2, maxMB: 5, keepArchive: true, starterPack: false }));
    await mem.init();
    const m1 = await mem.write({ kind: 'fact', title: 'Alpha database backup schedule', body: 'Run nightly snapshots at 02:00 UTC.', scope: 'global' });
    const m2 = await mem.write({ kind: 'fact', title: 'Beta deployment checklist steps', body: 'Verify migrations before rollout.', scope: 'global' });
    const upd = await mem.update(m1.id, { body: 'Run nightly snapshots at 03:00 UTC with encryption.' });
    assert.equal(upd.evicted.length, 0);
    assert.equal(mem.list().length, 2);
    assert.equal(mem.read(m2.id).title, 'Beta deployment checklist steps');
    const dupUpd = await mem.update(upd.id, { title: 'Beta deployment checklist steps', body: 'Verify migrations before rollout.' });
    assert.ok(dupUpd.duplicateOf);
    assert.equal(mem.read(upd.id).title, 'Alpha database backup schedule');

    // 2. MemoryService.consolidate() preserves pinned entry even if unpinned duplicate is stronger
    const pinDir = path.join(dir, 'mem-pin');
    const memPin = new MemoryService(pinDir, () => ({ maxEntries: 20, maxMB: 5, keepArchive: true, starterPack: false }));
    await memPin.init();
    const strong = await memPin.write({ kind: 'lesson', title: 'Always validate external webhook signatures', body: 'Verify HMAC before processing payloads.', scope: 'global' });
    await memPin.feedback(strong.id, true);
    await memPin.feedback(strong.id, true);
    const pinnedRaw = await hippoRemember(
      path.join(pinDir, 'global'),
      'Always validate external webhook signatures\n\nVerify HMAC before processing payloads carefully.',
      ['lesson'],
      { pinned: true },
    );
    const pinnedId = `global:${pinnedRaw.id}`;
    const cons = await memPin.consolidate();
    assert.equal(cons.merged.length, 1);
    assert.equal(cons.merged[0]?.kept, pinnedId);
    assert.equal(cons.merged[0]?.removed, strong.id);
    assert.equal(memPin.read(pinnedId).pinned, true);

    // 3. config.ts prototype keys, browser.port bounds, corrupt config.json refusal
    assert.throws(() => setSetting('browser.port', '70000'));
    assert.throws(() => setSetting('browser.port', '-1'));
    assert.throws(() => setSetting('repos.minSimilarity', '1.5'));
    assert.throws(() => setSetting('skills.sources', [{ bad: true }]));
    const cfgPath = path.join(dir, 'config.json');
    fs.writeFileSync(cfgPath, '{"__proto__":{"polluted":true},"memory":{"maxEntries":222}}');
    const loaded = loadConfig(true);
    assert.equal(loaded.memory.maxEntries, 222);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    fs.writeFileSync(cfgPath, '{not-valid-json');
    assert.throws(() => setSetting('memory.maxEntries', '300'), /corrupt/i);
    assert.equal(fs.readFileSync(cfgPath, 'utf8'), '{not-valid-json');

    // 4. validateBrowserUrl trailing dots, ECS, Alibaba, link-local
    for (const u of [
      'http://169.254.169.254./latest/meta-data/',
      'http://169.254.170.2/v2/credentials',
      'http://100.100.100.200/latest/meta-data/',
      'http://[fe80::1]/',
    ]) {
      assert.throws(() => validateBrowserUrl(u), /metadata|link-local/i, u);
    }

    // 5. discoverTopics: transient errors not cached; "constructor" keyword does not collide
    const cacheDir = path.join(dir, 'topics');
    let calls = 0;
    const client = {
      graphql: async () => ({}) as never,
      request: async () => {
        calls++;
        throw new Error('network down');
      },
    };
    const r1 = await discoverTopics(['constructor'], { need: 'constructor builder' }, { client, embed: async (ts) => ts.map(() => [1, 0]), cacheDir });
    assert.equal(r1.topics.length, 0);
    assert.equal(calls, 1);
    const cacheJson = fs.existsSync(path.join(cacheDir, 'github-topics.json'))
      ? JSON.parse(fs.readFileSync(path.join(cacheDir, 'github-topics.json'), 'utf8'))
      : {};
    assert.equal(Object.hasOwn(cacheJson, 'constructor'), false);

    // 6. resolveProject skips malformed file: URI without throwing
    const proj = resolveProject(undefined, ['file://%ZZ-invalid']);
    assert.ok(proj.key);

    // 7. SQLite corruption quarantine on Catalog and prisma-shim
    const badCatPath = path.join(dir, 'corrupt-cat.db');
    fs.writeFileSync(badCatPath, 'not a sqlite database at all');
    const recoveredCat = new Catalog(badCatPath);
    assert.deepEqual(recoveredCat.counts(), []);
    recoveredCat.close();
    assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('corrupt-cat.db.corrupt.')));

    const badRadarPath = path.join(dir, 'reporadar.db');
    fs.writeFileSync(badRadarPath, 'not a sqlite database at all');
    await prisma.repo.create({ data: { fullName: 'ok/recovered', name: 'recovered', owner: 'ok' } });
    assert.equal((await prisma.repo.findMany()).length, 1);
    await prisma.$disconnect();
    assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('reporadar.db.corrupt.')));

    // 8. writeAtomic preserves file permissions on POSIX
    const modeFile = path.join(dir, 'secret-mode.json');
    fs.writeFileSync(modeFile, '{}', { mode: 0o600 });
    writeAtomic(modeFile, '{"ok":true}');
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(modeFile).mode & 0o777, 0o600);
    }
  } finally {
    if (savedHome === undefined) delete process.env.APPFORGE_HOME;
    else process.env.APPFORGE_HOME = savedHome;
    if (savedDb === undefined) delete process.env.APPFORGE_RADAR_DB_DIR;
    else process.env.APPFORGE_RADAR_DB_DIR = savedDb;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
