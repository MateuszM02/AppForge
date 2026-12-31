// Install manifest tracking and CHANGELOG.md delta release-note parsing (cross-os-cli-kit contract).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readGitHeadInfo, writeAtomic } from './fs-utils.js';
import { dataDir, repoRoot } from './paths.js';
import { compareVersions, readVersion, VERSION } from './version.js';

export interface InstallManifest {
  version: string;
  commit: string | null;
  branch: string | null;
  repoDir: string;
  binFiles: string[];
  shellProfiles: string[];
  installedAt: string;
}

export function manifestPath(baseDir: string = dataDir()): string {
  return path.join(baseDir, 'install-manifest.json');
}

export function readInstallManifest(baseDir: string = dataDir()): InstallManifest | null {
  try {
    return JSON.parse(fs.readFileSync(manifestPath(baseDir), 'utf8')) as InstallManifest;
  } catch {
    return null;
  }
}

export function writeInstallManifest(baseDir: string = dataDir(), overrides: Partial<InstallManifest> = {}): InstallManifest {
  const head = readGitHeadInfo(repoRoot);
  const binDir = path.join(os.homedir(), '.local', 'bin');
  const binCandidate = process.platform === 'win32' ? path.join(binDir, 'appforge.cmd') : path.join(binDir, 'appforge');
  const binFiles = overrides.binFiles ?? (fs.existsSync(binCandidate) ? [binCandidate] : []);
  const profiles: string[] = [];
  if (process.platform === 'win32') {
    const home = os.homedir();
    const docsDirs = new Set<string>([path.join(home, 'Documents')]);
    try {
      for (const entry of fs.readdirSync(home, { withFileTypes: true })) {
        if (entry.isDirectory() && /^OneDrive/i.test(entry.name)) {
          docsDirs.add(path.join(home, entry.name, 'Documents'));
        }
      }
    } catch {
      // ignore
    }
    for (const docs of docsDirs) {
      for (const p of [
        path.join(docs, 'PowerShell', 'Microsoft.PowerShell_profile.ps1'),
        path.join(docs, 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1'),
      ]) {
        try {
          if (fs.existsSync(p) && fs.readFileSync(p, 'utf8').includes('# >>> appforge:')) profiles.push(p);
        } catch {
          // ignore unreadable profile
        }
      }
    }
  } else {
    for (const name of ['.profile', '.bashrc', '.zshrc', '.zprofile']) {
      const p = path.join(os.homedir(), name);
      try {
        if (fs.existsSync(p) && fs.readFileSync(p, 'utf8').includes('# >>> appforge:')) profiles.push(p);
      } catch {
        // ignore unreadable profile
      }
    }
  }
  const manifest: InstallManifest = {
    version: overrides.version ?? readVersion(repoRoot),
    commit: overrides.commit !== undefined ? overrides.commit : (head?.commit ?? null),
    branch: overrides.branch !== undefined ? overrides.branch : (head?.branch ?? null),
    repoDir: overrides.repoDir ?? repoRoot,
    binFiles,
    shellProfiles: overrides.shellProfiles ?? profiles,
    installedAt: new Date().toISOString(),
  };
  writeAtomic(manifestPath(baseDir), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

export interface ManifestDrift {
  manifest: InstallManifest | null;
  repoVersion: string;
  builtVersion: string;
  commit: string | null;
  branch: string | null;
  warnings: string[];
}

export function checkManifestDrift(baseDir: string = dataDir(), root: string = repoRoot): ManifestDrift {
  const manifest = readInstallManifest(baseDir);
  const repoVersion = readVersion(root);
  const head = readGitHeadInfo(root);
  const warnings: string[] = [];
  if (repoVersion !== VERSION) {
    warnings.push(`Built version (${VERSION}) differs from repo package.json (${repoVersion}); run \`npm run build\` or \`appforge update\`.`);
  }
  if (manifest) {
    if (manifest.version !== repoVersion) {
      warnings.push(`Install manifest (${manifest.version}) differs from repo (${repoVersion}); run \`appforge doctor --fix\` or re-run installer.`);
    }
    if (manifest.commit && head?.commit && manifest.commit !== head.commit) {
      warnings.push(`Install manifest commit (${manifest.commit.slice(0, 7)}) differs from HEAD (${head.commit.slice(0, 7)}).`);
    }
    if (manifest.branch && head?.branch && manifest.branch !== head.branch) {
      warnings.push(`Install manifest branch (${manifest.branch}) differs from current branch (${head.branch}).`);
    }
  }
  return {
    manifest,
    repoVersion,
    builtVersion: VERSION,
    commit: head?.commit ?? null,
    branch: head?.branch ?? null,
    warnings,
  };
}

/**
 * Extract CHANGELOG.md sections strictly newer than `fromVersion` and up to `toVersion` (inclusive).
 * Headings must match `## X.Y.Z` (optional date or text after whitespace).
 */
export function parseReleaseNotes(changelogPath: string, fromVersion: string | null, toVersion: string): string {
  let raw: string;
  try {
    raw = fs.readFileSync(changelogPath, 'utf8');
  } catch {
    return '';
  }
  const headingRe = /^##\s+(\d+\.\d+\.\d+)\b.*$/;
  const sections: Array<{ version: string; lines: string[] }> = [];
  let cur: { version: string; lines: string[] } | null = null;
  for (const line of raw.split(/\r?\n/)) {
    const m = headingRe.exec(line);
    if (m) {
      cur = { version: m[1]!, lines: [line] };
      sections.push(cur);
    } else if (cur) {
      cur.lines.push(line);
    }
  }
  const selected = sections.filter((s) => {
    const leTo = compareVersions(s.version, toVersion) <= 0;
    const gtFrom = !fromVersion || compareVersions(s.version, fromVersion) > 0;
    return leTo && gtFrom;
  });
  return selected
    .map((s) => s.lines.join('\n').trim())
    .filter(Boolean)
    .join('\n\n');
}
