// Lifecycle CLI commands: version, status, doctor, update, uninstall, completion.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { checkManifestDrift, parseReleaseNotes, writeInstallManifest } from '../manifest.js';
import { dataDir, paths, repoRoot } from '../paths.js';
import { compareVersions, readVersion, VERSION } from '../version.js';

function resolveNpmInvocation(args: string[]): { cmd: string; args: string[] } {
  const execDir = path.dirname(process.execPath);
  const candidates =
    process.platform === 'win32'
      ? [path.join(execDir, 'node_modules', 'npm', 'bin', 'npm-cli.js')]
      : [path.join(execDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  for (const npmCli of candidates) {
    if (fs.existsSync(npmCli)) return { cmd: process.execPath, args: [npmCli, ...args] };
  }
  if (process.platform === 'win32') {
    return { cmd: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', 'npm.cmd', ...args] };
  }
  return { cmd: 'npm', args };
}

function runNpm(args: string[], extraEnv: NodeJS.ProcessEnv = {}): number {
  const inv = resolveNpmInvocation(args);
  const execDir = path.dirname(process.execPath);
  const nextPath = process.env.PATH ? `${execDir}${path.delimiter}${process.env.PATH}` : execDir;
  const res = spawnSync(inv.cmd, inv.args, { cwd: repoRoot, stdio: 'inherit', env: { ...process.env, PATH: nextPath, ...extraEnv } });
  if (res.error) console.error(`Failed to run npm: ${res.error.message}`);
  return res.status ?? 1;
}

function assertAllowedFlags(args: string[], allowedBool: string[], allowedValue: string[] = []): string | null {
  const bSet = new Set(allowedBool);
  const vSet = new Set(allowedValue);
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (vSet.has(a)) {
      if (i + 1 >= args.length || !args[i + 1] || args[i + 1]!.startsWith('--')) return `Missing value for ${a}`;
      i++;
      continue;
    }
    const eq = a.indexOf('=');
    if (eq > 0 && vSet.has(a.slice(0, eq))) {
      if (!a.slice(eq + 1)) return `Missing value for ${a.slice(0, eq)}`;
      continue;
    }
    if (!bSet.has(a)) return `Unknown option "${a}"`;
  }
  return null;
}

function takeFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  const pref = args.find((a) => a.startsWith(flag + '='));
  return pref ? pref.slice(flag.length + 1) : undefined;
}

export async function runVersion(args: string[]): Promise<number> {
  const err = assertAllowedFlags(args, ['--json']);
  if (err) {
    console.error(`${err}. Usage: appforge version [--json]`);
    return 2;
  }
  const wantJson = args.includes('--json');
  const drift = checkManifestDrift(dataDir(), repoRoot);
  if (wantJson) {
    console.log(
      JSON.stringify(
        {
          version: drift.builtVersion,
          repoVersion: drift.repoVersion,
          commit: drift.commit,
          branch: drift.branch,
          manifestVersion: drift.manifest?.version ?? null,
          manifestCommit: drift.manifest?.commit ?? null,
          warnings: drift.warnings,
        },
        null,
        2,
      ),
    );
    return 0;
  }
  const ref = drift.commit ? ` (${drift.branch ?? 'detached'} @ ${drift.commit.slice(0, 7)})` : '';
  console.log(`${drift.builtVersion}${ref}`);
  for (const w of drift.warnings) console.error(`warn: ${w}`);
  return 0;
}

export async function runStatus(args: string[]): Promise<number> {
  const err = assertAllowedFlags(args, ['--json']);
  if (err) {
    console.error(`${err}. Usage: appforge status [--json]`);
    return 2;
  }
  const wantJson = args.includes('--json');
  const { status } = await import('../forge.js');
  const s = await status();
  const drift = checkManifestDrift(dataDir(), repoRoot);
  const { registeredIn } = await import('../clients.js');
  const reg = registeredIn();
  if (wantJson) {
    console.log(JSON.stringify({ ...s, git: { commit: drift.commit, branch: drift.branch }, manifestWarnings: drift.warnings, registered: reg }, null, 2));
    return 0;
  }
  const ref = drift.commit ? ` (${drift.branch ?? 'detached'} @ ${drift.commit.slice(0, 7)})` : '';
  console.log(`AppForge ${s.version}${ref} — Node ${s.node}`);
  console.log(`  install:  ${s.installFolder}`);
  console.log(`  data:     ${s.dataFolder}`);
  console.log(`  pipeline: ${s.repos.pipelineBuilt ? 'built' : 'missing'}`);
  console.log(`  github:   ${s.github.tokenFound ? 'token found' : 'no login'}`);
  console.log(`  models:   ${s.repos.modelProfile} (${s.repos.modelsDownloaded ? 'downloaded' : 'missing'})`);
  console.log(`  browser:  ${s.browser.camoufoxDownloaded ? 'downloaded' : 'missing'}`);
  console.log(`  clients:  vscode=${reg.vscode ? 'yes' : 'no'}, claude=${reg.claude ? 'yes' : 'no'}`);
  for (const w of drift.warnings) console.log(`  warn:     ${w}`);
  return 0;
}

interface DoctorCheck {
  name: string;
  status: 'ok' | 'warn' | 'fail';
  detail: string;
}

function findStaleTmpDirs(root: string): string[] {
  const found: string[] = [];
  const candidates = [paths.cache, path.join(repoRoot, 'dist')];
  for (const dir of candidates) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
        if (d.name.endsWith('.appforge-tmp')) found.push(path.join(dir, d.name));
      }
    } catch {
      // ignore unreadable dirs
    }
  }
  // Also check root-level stale installer temps if present
  if (fs.existsSync(root)) {
    try {
      for (const d of fs.readdirSync(root, { withFileTypes: true })) {
        if (/^\.(appforge|node)-/.test(d.name)) found.push(path.join(root, d.name));
      }
    } catch {
      // ignore
    }
  }
  return found;
}

export async function runDoctor(args: string[]): Promise<number> {
  const err = assertAllowedFlags(args, ['--json', '--fix'], ['--home']);
  if (err) {
    console.error(`${err}. Usage: appforge doctor [--fix] [--json] [--home DIR]`);
    return 2;
  }
  const wantJson = args.includes('--json');
  const doFix = args.includes('--fix');
  const homeOverride = takeFlagValue(args, '--home');
  const prevHome = process.env.APPFORGE_HOME;
  const prevMemDir = process.env.APPFORGE_MEMORY_DIR;
  if (homeOverride) {
    const resolved = path.resolve(homeOverride);
    process.env.APPFORGE_HOME = resolved;
    process.env.APPFORGE_MEMORY_DIR = path.join(resolved, 'memory');
  }

  try {
    const fixed: string[] = [];
    if (doFix) {
      for (const p of findStaleTmpDirs(dataDir())) {
        fs.rmSync(p, { recursive: true, force: true });
        fixed.push(`Removed stale temp ${p}`);
      }
      const { memoryService } = await import('../../../memory/src/tools.js');
      const mem = await memoryService({ config: loadConfig });
      mem.writeIndex();
      fixed.push('Rebuilt memory/INDEX.md');
      writeInstallManifest(dataDir());
      fixed.push('Updated install-manifest.json');
    }

    const { status } = await import('../forge.js');
    const s = await status();
    const { registeredIn } = await import('../clients.js');
    const reg = registeredIn();
    const drift = checkManifestDrift(dataDir(), repoRoot);
    const { memoryService } = await import('../../../memory/src/tools.js');
    const st = (await memoryService({ config: loadConfig })).stats();

    const compOk = ['_appforge', 'appforge.bash', 'appforge-completer.ps1'].every((f) =>
      fs.existsSync(path.join(repoRoot, 'completions', f)),
    );
    const { scanSyncConflicts } = await import('../../../memory/src/hippo.js');
    const syncConflicts = scanSyncConflicts(path.join(dataDir(), 'memory')).concat(
      process.env.APPFORGE_MEMORY_DIR && path.resolve(process.env.APPFORGE_MEMORY_DIR) !== path.resolve(dataDir(), 'memory')
        ? scanSyncConflicts(process.env.APPFORGE_MEMORY_DIR)
        : [],
    );
    const checks: DoctorCheck[] = [
      { name: 'pipeline', status: s.repos.pipelineBuilt ? 'ok' : 'fail', detail: s.repos.pipelineBuilt ? 'repo search pipeline built' : 'missing dist/reporadar/headless.mjs (run `npm run build`)' },
      { name: 'github', status: s.github.tokenFound ? 'ok' : 'warn', detail: s.github.tokenFound ? 'GitHub login found' : 'no login (run `gh auth login` or set GITHUB_TOKEN)' },
      { name: 'models', status: s.repos.modelsDownloaded ? 'ok' : 'warn', detail: `${s.repos.modelProfile} profile ${s.repos.modelsDownloaded ? 'downloaded' : 'not downloaded (`appforge setup models`)'}` },
      { name: 'browser', status: s.browser.camoufoxDownloaded ? 'ok' : 'warn', detail: s.browser.camoufoxDownloaded ? 'Camoufox downloaded' : 'not downloaded (`appforge setup browser`)' },
      { name: 'memory', status: syncConflicts.length ? 'warn' : 'ok', detail: `${st.entries} entries, ${st.usedPercent}% of limit (${st.limits.maxEntries} entries / ${st.limits.maxMB} MB)${syncConflicts.length ? `; ${syncConflicts.length} cloud-sync conflict file(s) found` : ''}` },
      { name: 'vscode', status: reg.vscode ? 'ok' : 'warn', detail: reg.vscode ? 'registered in VS Code' : 'not registered (`appforge register vscode`)' },
      { name: 'claude', status: reg.claude ? 'ok' : 'warn', detail: reg.claude ? 'registered in Claude Code' : 'not registered (`appforge register claude`)' },
      { name: 'completions', status: compOk ? 'ok' : 'warn', detail: compOk ? '3-shell completions present' : 'missing one or more files in completions/' },
      { name: 'manifest', status: drift.warnings.length ? 'warn' : 'ok', detail: drift.warnings.length ? drift.warnings.join('; ') : drift.manifest ? `synced at ${drift.manifest.version}` : 'no manifest yet (run `appforge doctor --fix`)' },
    ];

    const hasFail = checks.some((c) => c.status === 'fail');
    if (wantJson) {
      console.log(JSON.stringify({ version: s.version, node: s.node, dataFolder: s.dataFolder, ok: !hasFail, fixed, checks }, null, 2));
      return hasFail ? 1 : 0;
    }

    console.log(`AppForge ${s.version} (Node ${s.node})`);
    console.log(`  install folder: ${s.installFolder}`);
    console.log(`  data folder:    ${s.dataFolder}`);
    if (s.newerVersion) console.log(`  update:         ${s.newerVersion} is available`);
    if (fixed.length) {
      console.log('\n  Applied safe fixes:');
      for (const f of fixed) console.log(`    - ${f}`);
    }
    console.log('');
    for (const c of checks) {
      const label = c.status === 'ok' ? 'ok  ' : c.status === 'warn' ? 'warn' : 'FAIL';
      console.log(`  ${label} ${c.name}: ${c.detail}`);
    }
    return hasFail ? 1 : 0;
  } finally {
    if (homeOverride) {
      if (prevHome === undefined) delete process.env.APPFORGE_HOME;
      else process.env.APPFORGE_HOME = prevHome;
      if (prevMemDir === undefined) delete process.env.APPFORGE_MEMORY_DIR;
      else process.env.APPFORGE_MEMORY_DIR = prevMemDir;
    }
  }
}

export async function runUpdate(args: string[]): Promise<number> {
  const err = assertAllowedFlags(args, ['--dry-run', '--force', '--quiet-notes']);
  if (err) {
    console.error(`${err}. Usage: appforge update [--dry-run] [--force] [--quiet-notes]`);
    return 2;
  }
  const dryRun = args.includes('--dry-run');
  const force = args.includes('--force');
  const quietNotes = args.includes('--quiet-notes');
  const beforeVer = readVersion(repoRoot);
  const { updateCommand } = await import('../update-check.js');

  if (!fs.existsSync(path.join(repoRoot, '.git'))) {
    console.log(`This install is not a git clone. Update with: ${updateCommand()}`);
    return dryRun ? 0 : 1;
  }

  const git = (gArgs: string[]) =>
    spawnSync('git', ['-C', repoRoot, ...gArgs], {
      encoding: 'utf8',
      timeout: 60_000,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
    });

  const statusRes = git(['status', '--porcelain']);
  if (statusRes.status !== 0) {
    console.error(`git status failed: ${(statusRes.stderr || statusRes.stdout).trim()}`);
    return 1;
  }
  const dirty = Boolean(statusRes.stdout.trim());
  if (dirty && !force && !dryRun) {
    console.error('Local changes detected in repository. Commit/stash them or re-run with --force.');
    return 1;
  }

  if (dryRun) {
    const fetchRes = git(['fetch', '--quiet']);
    if (fetchRes.status !== 0) {
      console.error(`git fetch failed: ${(fetchRes.stderr || fetchRes.stdout).trim()}`);
      return 1;
    }
    const pending = git(['log', '--oneline', 'HEAD..@{u}']);
    const lines = pending.status === 0 ? pending.stdout.trim() : '';
    console.log(lines ? `Pending updates:\n${lines}` : `AppForge ${beforeVer} is up to date.`);
    if (dirty) console.log('Note: working tree has local changes (--force would be required to update).');
    return 0;
  }

  if (dirty && force) {
    const resetRes = git(['reset', '--hard', 'HEAD']);
    if (resetRes.status !== 0) {
      console.error(`git reset failed: ${(resetRes.stderr || resetRes.stdout).trim()}`);
      return 1;
    }
  }
  const beforeHead = git(['rev-parse', 'HEAD']).stdout.trim();
  const pullRes = git(['pull', '--ff-only']);
  if (pullRes.status !== 0) {
    console.error(`git pull failed: ${(pullRes.stderr || pullRes.stdout).trim()}`);
    return 1;
  }
  const afterHead = git(['rev-parse', 'HEAD']).stdout.trim();

  const afterVer = readVersion(repoRoot);
  const headChanged = Boolean(beforeHead && afterHead && beforeHead !== afterHead);
  const pendingMarker = path.join(dataDir(), '.update-pending');
  const hadPending = fs.existsSync(pendingMarker);
  if (headChanged || hadPending || compareVersions(afterVer, VERSION) !== 0 || !fs.existsSync(path.join(repoRoot, 'dist', 'reporadar', 'headless.mjs'))) {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(pendingMarker, `${afterHead || afterVer}\n`);
    console.log(`Rebuilding AppForge (${VERSION} -> ${afterVer})...`);
    if (process.platform === 'win32') {
      const privateNodeDir = path.join(dataDir(), 'node');
      const nodeDir = privateNodeDir.replace(/'/g, "''");
      const psCmd = `$p = '${nodeDir}\\'; Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($p, [StringComparison]::OrdinalIgnoreCase) -and $_.ProcessId -ne ${process.pid} } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
      spawnSync('powershell', ['-NoProfile', '-Command', psCmd], { stdio: 'ignore', windowsHide: true });
    }
    const ciCode = runNpm(['ci', '--no-audit', '--no-fund'], { CAMOFOX_SKIP_DOWNLOAD: '1' });
    if (ciCode !== 0) return ciCode;
    const bldCode = runNpm(['run', 'build', '--silent']);
    if (bldCode !== 0) return bldCode;
    fs.rmSync(pendingMarker, { force: true });
  }

  writeInstallManifest(dataDir(), { version: afterVer });
  console.log(afterVer === beforeVer ? `AppForge ${afterVer} is up to date.` : `Updated AppForge ${beforeVer} -> ${afterVer}.`);
  if (!quietNotes && compareVersions(afterVer, beforeVer) > 0) {
    const notes = parseReleaseNotes(path.join(repoRoot, 'CHANGELOG.md'), beforeVer, afterVer);
    if (notes) console.log(`\n${notes}`);
  }
  return 0;
}

export async function runUninstall(args: string[]): Promise<number> {
  const err = assertAllowedFlags(args, ['-y', '--yes', '--keep-data', '--purge-data', '--keep-browser'], ['--home']);
  if (err) {
    console.error(`${err}. Usage: appforge uninstall [-y|--yes] [--keep-data] [--purge-data] [--keep-browser] [--home DIR]`);
    return 2;
  }
  const isWin = process.platform === 'win32';
  const script = path.join(repoRoot, isWin ? 'uninstall.ps1' : 'uninstall.sh');
  if (!fs.existsSync(script)) {
    console.error(`Uninstaller not found: ${script}`);
    return 1;
  }
  const mapped: string[] = [];
  if (args.includes('-y') || args.includes('--yes')) mapped.push(isWin ? '-Yes' : '--yes');
  if (args.includes('--keep-data')) mapped.push(isWin ? '-KeepData' : '--keep-data');
  if (args.includes('--purge-data')) mapped.push(isWin ? '-PurgeData' : '--purge-data');
  if (args.includes('--keep-browser')) mapped.push(isWin ? '-KeepBrowser' : '--keep-browser');
  const home = takeFlagValue(args, '--home');
  if (home) mapped.push(isWin ? '-HomeDir' : '--home', home);
  mapped.push(isWin ? '-SkipPid' : '--skip-pid', String(process.pid));

  const res = isWin
    ? spawnSync('powershell', ['-ExecutionPolicy', 'Bypass', '-File', script, ...mapped], { stdio: 'inherit' })
    : spawnSync('sh', [script, ...mapped], { stdio: 'inherit' });
  return res.status ?? 1;
}

export function runCompletion(shell: string | undefined, extra: string[] = []): number {
  if (extra.length > 0) {
    console.error(`Unknown option "${extra[0]}". Usage: appforge completion <zsh|bash|pwsh>`);
    return 2;
  }
  const map: Record<string, string> = {
    zsh: '_appforge',
    bash: 'appforge.bash',
    pwsh: 'appforge-completer.ps1',
  };
  const fileName = shell ? map[shell] : undefined;
  if (!fileName) {
    console.error('Usage: appforge completion <zsh|bash|pwsh>');
    return 2;
  }
  const filePath = path.join(repoRoot, 'completions', fileName);
  if (!fs.existsSync(filePath)) {
    console.error(`Completion script not found: ${filePath}`);
    return 1;
  }
  process.stdout.write(fs.readFileSync(filePath, 'utf8'));
  return 0;
}
