import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkManifestDrift, parseReleaseNotes, writeInstallManifest } from '../server/src/manifest.js';
import { repoRoot } from '../server/src/paths.js';

const CLI = path.join(repoRoot, 'dist', 'server', 'src', 'cli.js');

function runCli(args: string[], home: string) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, APPFORGE_HOME: home, APPFORGE_MEMORY_DIR: path.join(home, 'memory'), APPFORGE_NO_UPDATE_CHECK: '1' },
  });
}

test('CLI lifecycle: version, status, doctor, doctor --fix, help, typo hint, and completions', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-cli-life-'));
  try {
    const v = runCli(['version', '--json'], home);
    assert.equal(v.status, 0, v.stderr);
    const vj = JSON.parse(v.stdout);
    assert.equal(vj.version, vj.repoVersion);

    const s = runCli(['status', '--json'], home);
    assert.equal(s.status, 0, s.stderr);
    const sj = JSON.parse(s.stdout);
    assert.equal(sj.repos.pipelineBuilt, true);
    assert.ok('git' in sj && 'registered' in sj);

    const d = runCli(['doctor', '--fix', '--json'], home);
    assert.equal(d.status, 0, d.stderr);
    const dj = JSON.parse(d.stdout);
    assert.equal(dj.ok, true);
    assert.ok(fs.existsSync(path.join(home, 'install-manifest.json')));
    assert.ok(fs.existsSync(path.join(home, 'memory', 'INDEX.md')));

    const h = runCli(['help', 'memory'], home);
    assert.equal(h.status, 0);
    assert.match(h.stdout, /recall/);

    const bad = runCli(['doctr'], home);
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /Did you mean "doctor"\?/);

    for (const sh of ['zsh', 'bash', 'pwsh']) {
      const c = runCli(['completion', sh], home);
      assert.equal(c.status, 0, `${sh}: ${c.stderr}`);
      assert.ok(c.stdout.length > 100);
    }

    const badSetup = runCli(['setup', 'small'], home);
    assert.equal(badSetup.status, 2);

    const badDepth = runCli(['repos', 'tree', 'a/b', '--depth', 'abc'], home);
    assert.notEqual(badDepth.status, 0);
    assert.match(badDepth.stderr, /Invalid value "abc"/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('CLI help flags, strict validation, doctor --home isolation, and zsh completion loading', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-cli-flags-'));
  const separateMem = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-cli-sepmem-'));
  const isolatedHome = path.join(home, 'isolated');
  try {
    for (const topic of ['serve', 'setup', 'register', 'unregister', 'update-check']) {
      const r = runCli([topic, '--help'], home);
      assert.equal(r.status, 0, `${topic} --help: ${r.stderr}`);
      assert.ok(r.stdout.length > 10, `${topic} --help empty`);
    }

    const dfh = runCli(['doctor', '--fix', '--help'], isolatedHome);
    assert.equal(dfh.status, 0, dfh.stderr);
    assert.equal(fs.existsSync(path.join(isolatedHome, 'install-manifest.json')), false);
    assert.equal(fs.existsSync(path.join(isolatedHome, 'memory', 'INDEX.md')), false);

    for (const args of [
      ['memory', 'write', '--help'],
      ['memory', 'recall', '-h'],
    ]) {
      const r = runCli(args, home);
      assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
      assert.match(r.stdout, /memory/i);
    }

    for (const badArgs of [
      ['help', 'toString'],
      ['help', 'nonexistent'],
      ['register', 'bogus'],
      ['skills', 'search', 'pdf', '--kind', 'bogus'],
      ['memory', 'recall', 'x', '--scope', 'bogus'],
      ['config', 'list', '--bogus'],
      ['repos', 'search', 'x', '--min-stars', ''],
    ]) {
      const r = runCli(badArgs, home);
      assert.equal(r.status, 2, `expected exit 2 for ${badArgs.join(' ')}, got ${r.status}: ${r.stdout} ${r.stderr}`);
    }

    const badClient = runCli(['register', '--client', 'bogus'], home);
    assert.equal(badClient.status, 2, `register --client bogus: ${badClient.stdout} ${badClient.stderr}`);

    const docIso = spawnSync(process.execPath, [CLI, 'doctor', '--fix', '--home', isolatedHome, '--json'], {
      encoding: 'utf8',
      env: { ...process.env, APPFORGE_HOME: home, APPFORGE_MEMORY_DIR: separateMem, APPFORGE_NO_UPDATE_CHECK: '1' },
    });
    assert.equal(docIso.status, 0, docIso.stderr);
    assert.ok(fs.existsSync(path.join(isolatedHome, 'memory', 'INDEX.md')));
    assert.equal(fs.existsSync(path.join(separateMem, 'INDEX.md')), false);

    const zshCheck = spawnSync('zsh', ['-c', `autoload -Uz compinit; compinit -i -d "${path.join(home, '.zcompdump')}"; source <("${process.execPath}" "${CLI}" completion zsh); echo "\${_comps[appforge]}"`], {
      encoding: 'utf8',
      env: { ...process.env, APPFORGE_HOME: home, APPFORGE_MEMORY_DIR: path.join(home, 'memory'), APPFORGE_NO_UPDATE_CHECK: '1' },
    });
    if (!zshCheck.error) {
      assert.equal(zshCheck.status, 0, zshCheck.stderr);
      assert.equal(zshCheck.stdout.trim(), '_appforge');
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(separateMem, { recursive: true, force: true });
  }
});

test('CLI config: list markers, set, get, reset key, reset all, path', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-cli-cfg-'));
  try {
    assert.equal(runCli(['config', 'set', 'memory.maxEntries', '250'], home).status, 0);
    assert.equal(JSON.parse(runCli(['config', 'get', 'memory.maxEntries', '--json'], home).stdout), 250);
    const listed = runCli(['config', 'list'], home).stdout;
    assert.match(listed, /\* memory\.maxEntries = 250/);

    assert.equal(runCli(['config', 'reset', 'memory.maxEntries'], home).status, 0);
    assert.equal(JSON.parse(runCli(['config', 'get', 'memory.maxEntries', '--json'], home).stdout), 500);
    assert.equal(runCli(['config', 'path'], home).stdout.trim(), path.join(home, 'config.json'));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('CLI memory & skills lint: full offline CRUD lifecycle', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-cli-mem-'));
  const skillDir = path.join(home, 'demo-skill');
  try {
    const w = runCli(['memory', 'write', '--kind', 'lesson', '--title', 'Always quote paths', '--body', 'Spaces break sh.', '--scope', 'global', '--json'], home);
    assert.equal(w.status, 0, w.stderr);
    const id = JSON.parse(w.stdout).id as string;

    const r = runCli(['memory', 'recall', 'quote paths', '--scope', 'global', '--json'], home);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout)[0]?.id, id);

    const rd = runCli(['memory', 'read', id, '--json'], home);
    assert.equal(rd.status, 0, rd.stderr);
    assert.equal(JSON.parse(rd.stdout).body, 'Spaces break sh.');

    assert.equal(runCli(['memory', 'reindex', '--json'], home).status, 0);
    assert.equal(runCli(['memory', 'stats'], home).status, 0);
    assert.equal(runCli(['memory', 'forget', id, '--json'], home).status, 0);
    assert.throws(() => JSON.parse(runCli(['memory', 'read', id, '--json'], home).stdout));

    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: demo\ndescription: A tiny demo skill for testing lint.\n---\n# Demo\n');
    const l = runCli(['skills', 'lint', skillDir, '--json'], home);
    assert.equal(l.status, 0, l.stderr);
    assert.equal(typeof JSON.parse(l.stdout).score, 'number');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('manifest: detects version/commit drift and extracts CHANGELOG delta notes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-manifest-'));
  try {
    writeInstallManifest(dir, { version: '0.5.0', commit: '1'.repeat(40), branch: 'other' });
    const drift = checkManifestDrift(dir, repoRoot);
    assert.ok(drift.warnings.some((w) => w.includes('0.5.0')));
    assert.ok(drift.warnings.some((w) => w.includes('branch')));

    const logFile = path.join(dir, 'CHANGELOG.md');
    fs.writeFileSync(logFile, '# Log\n\n## 0.6.0\n- New CLI\n\n## 0.5.1\n- Fix\n\n## 0.5.0\n- Old\n');
    const delta = parseReleaseNotes(logFile, '0.5.0', '0.6.0');
    assert.match(delta, /## 0\.6\.0/);
    assert.match(delta, /## 0\.5\.1/);
    assert.doesNotMatch(delta, /## 0\.5\.0/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('0.6.2 wave 2: CLI edge cases, bash/pwsh completions, and uninstall.sh --home isolation', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-w2-cli-'));
  const fakeUser = fs.mkdtempSync(path.join(os.tmpdir(), 'appforge-w2-user-'));
  try {
    const vh = runCli(['--version', '--help'], home);
    assert.equal(vh.status, 0, vh.stderr);
    assert.match(vh.stdout, /version/i);

    const noTitle = runCli(['memory', 'write', '--body', 'only body'], home);
    assert.equal(noTitle.status, 2, noTitle.stderr);

    const dashes = runCli(['memory', 'write', '--title', 'Dash test entry', '--body', '---', '--json'], home);
    assert.equal(dashes.status, 0, dashes.stderr);
    const dashId = JSON.parse(dashes.stdout).id as string;
    const readDash = runCli(['memory', 'read', dashId, '--json'], home);
    assert.equal(JSON.parse(readDash.stdout).body, '---');

    const cfgPathJson = runCli(['config', 'path', '--json'], home);
    assert.equal(cfgPathJson.status, 0);
    assert.equal(JSON.parse(cfgPathJson.stdout).path, path.join(home, 'config.json'));

    const cfgBadJson = runCli(['config', 'set', 'skills.sources', '[bad'], home);
    assert.equal(cfgBadJson.status, 2, cfgBadJson.stderr);

    // Bash completion syntax & load
    const bashCheck = spawnSync('bash', ['-c', `source "${path.join(repoRoot, 'completions', 'appforge.bash')}" && complete -p appforge`], {
      encoding: 'utf8',
    });
    if (!bashCheck.error) {
      assert.equal(bashCheck.status, 0, bashCheck.stderr);
      assert.match(bashCheck.stdout, /_appforge_completions/);
    }

    // PowerShell TabExpansion2 on `appforge skills --` must return flags (not empty)
    const completerPath = path.join(repoRoot, 'completions', 'appforge-completer.ps1').replace(/'/g, "''");
    const pwshCheck = spawnSync(
      'pwsh',
      ['-NoProfile', '-Command', `. '${completerPath}'; $r = TabExpansion2 -inputScript 'appforge skills --' -cursorColumn 18; ($r.CompletionMatches | ForEach-Object { $_.CompletionText }) -join ','`],
      { encoding: 'utf8' },
    );
    if (!pwshCheck.error) {
      assert.equal(pwshCheck.status, 0, pwshCheck.stderr);
      assert.match(pwshCheck.stdout, /--json/);
    }

    // uninstall.sh --home must NOT delete ~/.local/bin/appforge or strip ~/.zshrc
    const binDir = path.join(fakeUser, '.local', 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const shim = path.join(binDir, 'appforge');
    fs.writeFileSync(shim, '#!/bin/sh\necho keep-me\n');
    const rc = path.join(fakeUser, '.zshrc');
    fs.writeFileSync(rc, '# >>> appforge:completion >>>\n# keep\n# <<< appforge:completion <<<\n');
    const isolated = path.join(home, 'iso-uninst');
    fs.mkdirSync(isolated, { recursive: true });
    fs.writeFileSync(path.join(isolated, 'install-manifest.json'), '{}');
    if (process.platform !== 'win32') {
      const un = spawnSync('sh', [path.join(repoRoot, 'uninstall.sh'), '-y', '--keep-data', '--keep-browser', '--home', isolated], {
        encoding: 'utf8',
        env: { ...process.env, HOME: fakeUser, ZDOTDIR: fakeUser, CI: '1' },
      });
      assert.equal(un.status, 0, un.stderr);
      assert.equal(fs.existsSync(shim), true);
      assert.match(fs.readFileSync(rc, 'utf8'), /appforge:completion/);
      assert.equal(fs.existsSync(path.join(isolated, 'install-manifest.json')), false);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(fakeUser, { recursive: true, force: true });
  }
});
