// User settings: <data folder>/config.json, merged over the defaults below. Every scalar setting can also be set
// with an environment variable APPFORGE_<SECTION>_<KEY> (e.g. APPFORGE_MEMORY_MAXENTRIES=200), which wins.
// Change settings with `appforge config set memory.maxEntries 200` or the memory_config tool.

import fs from 'node:fs';
import path from 'node:path';
import { isPlainObject, writeAtomic } from './fs-utils.js';
import { paths } from './paths.js';

export interface SkillSourceConfig {
  key: string;
  owner: string;
  repo: string;
  /** "skills": folders with SKILL.md; "marketplace": a Claude plugin marketplace (.claude-plugin/marketplace.json). */
  kind: 'skills' | 'marketplace';
  enabled: boolean;
  label?: string;
}

export const DEFAULT_SOURCES: SkillSourceConfig[] = [
  { key: 'anthropic-skills', owner: 'anthropics', repo: 'skills', kind: 'skills', enabled: true, label: 'Anthropic Skills' },
  {
    key: 'anthropic-plugins',
    owner: 'anthropics',
    repo: 'claude-plugins-official',
    kind: 'marketplace',
    enabled: true,
    label: 'Claude Plugins (official)',
  },
];

export const DEFAULTS = {
  tools: {
    /** Tool groups; switch one off to keep the client's tool list short. */
    memory: true,
    skills: true,
    repos: true,
    browser: true,
    /** browser_evaluate runs arbitrary JavaScript in the page, so it is off unless you turn it on. */
    browserEvaluate: false,
  },
  memory: {
    /** Active memories across all scopes; over it, the weakest unpinned ones move to the archive. */
    maxEntries: 500,
    /** Total text of active memories, in MB. */
    maxMB: 5,
    /** Default size of a memory_recall answer, in tokens (about 4 characters each). */
    recallBudgetTokens: 1500,
    /** Keep evicted memories in memory/archive/*.md (false = delete them). */
    keepArchive: true,
    /** Seed a fresh store with a few general guidelines (tagged "starter"). */
    starterPack: true,
  },
  skills: {
    sources: DEFAULT_SOURCES,
    /** Also search the community catalog bundled with skill-browser (~9,000 skills from 11 GitHub repos). */
    communityCatalog: false,
    /** Re-check sources at most this often (a check costs 1 GitHub request, free when nothing changed). */
    syncHours: 24,
  },
  browser: {
    /** Stop the Camoufox browser after this many idle minutes (it starts again on the next browser call). */
    idleMinutes: 10,
    /** Longest page snapshot returned at once, in characters (the rest is read with browser_snapshot offset). */
    maxSnapshotChars: 15000,
    /** Fixed port for the camofox server; 0 = pick a free one. */
    port: 0,
  },
  repos: {
    /** repo_search waits this long for results, then returns a job id to poll with repo_search_result. */
    waitSeconds: 40,
    /** Which local models rank results: small, balanced or best (see `appforge setup models`). */
    modelProfile: 'best',
    /** Override the profile's models: a key from server/src/models.ts or a Hugging Face id. */
    embedModel: '',
    rerankModel: '',
    /** Repos fetched from GitHub, and how many of them the cross-encoder reads; 0 = the profile's value. */
    poolSize: 0,
    rerankPool: 0,
    /** Stage floors: embedding similarity, and the cross-encoder score below which a repo is never shown, however popular
     * (0.01 removed the unrelated famous repos from the results and none of the expected ones on the test set). */
    minSimilarity: 0.2,
    minRerankScore: 0.01,
    /** The cross-encoder's share of the final score (the rest is popularity, credibility and recency); 0 = the value
     * fitted to the profile's reranker (server/src/models.ts), as each rates repos on its own scale. */
    rerankWeight: 0,
    /** How many repos the search returns. */
    finalists: 10,
    /** Unload the GGUF reranker after this many idle minutes to free its memory. */
    modelIdleMinutes: 10,
  },
  /** Check GitHub for a newer AppForge when the server starts. */
  updateCheck: true,
};

export type Config = typeof DEFAULTS;

let cached: Config | null = null;
let cachedMeta: { file: string; mtimeMs: number; size: number } | null = null;

function configMeta(file: string): { file: string; mtimeMs: number; size: number } {
  try {
    const st = fs.statSync(file);
    return { file, mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return { file, mtimeMs: -1, size: -1 };
  }
}

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isObject(v: unknown): v is Record<string, unknown> {
  return isPlainObject(v);
}

function merge<T>(base: T, over: unknown): T {
  if (!isObject(base) || !isObject(over)) return (over === undefined ? base : over) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (DANGEROUS_KEYS.has(k)) continue;
    out[k] = Object.hasOwn(out, k) ? merge(out[k], v) : v;
  }
  return out as T;
}

function readFileConfigStrict(): { data: Record<string, unknown>; corrupt: boolean; backup?: string; error?: string } {
  let raw: string;
  try {
    raw = fs.readFileSync(paths.config, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { data: {}, corrupt: false };
    return { data: {}, corrupt: true, error: e instanceof Error ? e.message : String(e) };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isObject(parsed)) throw new Error('config.json root must be a JSON object.');
    return { data: parsed, corrupt: false };
  } catch (e) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backup = `${paths.config}.corrupt.${stamp}`;
    try {
      if (!fs.existsSync(backup)) fs.copyFileSync(paths.config, backup);
    } catch {
      // best-effort backup
    }
    const msg = e instanceof Error ? e.message : String(e);
    process.stderr.write(`[config] ${paths.config} is invalid (${msg}); saved backup to ${backup}\n`);
    return { data: {}, corrupt: true, backup, error: msg };
  }
}

function readFileConfig(): Record<string, unknown> {
  return readFileConfigStrict().data;
}

function coerce(raw: string, like: unknown): unknown {
  if (typeof like === 'number') {
    const n = Number(raw);
    if (!Number.isFinite(n)) throw new Error(`"${raw}" is not a number`);
    return n;
  }
  if (typeof like === 'boolean') {
    if (/^(1|true|yes|on)$/i.test(raw)) return true;
    if (/^(0|false|no|off)$/i.test(raw)) return false;
    throw new Error(`"${raw}" is not true/false`);
  }
  return raw;
}

function applyEnv(cfg: Config): Config {
  const out = structuredClone(cfg) as unknown as Record<string, unknown>;
  for (const [section, value] of Object.entries(out)) {
    if (!isObject(value)) {
      const name = `APPFORGE_${section.toUpperCase()}`;
      const env = process.env[name];
      if (env !== undefined) {
        try {
          out[section] = coerce(env, value);
        } catch (e) {
          process.stderr.write(`[config] ignoring invalid ${name}: ${e instanceof Error ? e.message : String(e)}\n`);
        }
      }
      continue;
    }
    for (const [key, leaf] of Object.entries(value)) {
      if (isObject(leaf) || Array.isArray(leaf)) continue;
      const name = `APPFORGE_${section.toUpperCase()}_${key.toUpperCase()}`;
      const env = process.env[name];
      if (env !== undefined) {
        try {
          value[key] = validateValue(`${section}.${key}`, coerce(env, leaf), leaf);
        } catch (e) {
          process.stderr.write(`[config] ignoring invalid ${name}: ${e instanceof Error ? e.message : String(e)}\n`);
        }
      }
    }
  }
  return out as unknown as Config;
}

export function loadConfig(fresh = false): Config {
  const meta = configMeta(paths.config);
  if (
    cached &&
    !fresh &&
    cachedMeta &&
    cachedMeta.file === meta.file &&
    cachedMeta.mtimeMs === meta.mtimeMs &&
    cachedMeta.size === meta.size
  ) {
    return cached;
  }
  cached = applyEnv(merge(structuredClone(DEFAULTS), readFileConfig()));
  cachedMeta = meta;
  return cached;
}

function walk(obj: unknown, dotted: string): { parent: Record<string, unknown>; key: string } {
  const parts = dotted.split('.');
  let cur = obj;
  for (const p of parts.slice(0, -1)) {
    if (!isObject(cur) || !Object.hasOwn(cur, p)) throw new Error(`Unknown setting "${dotted}"`);
    cur = cur[p];
  }
  const key = parts[parts.length - 1]!;
  if (!isObject(cur) || !Object.hasOwn(cur, key)) throw new Error(`Unknown setting "${dotted}"`);
  return { parent: cur, key };
}

export function getSetting(dotted: string): unknown {
  const { parent, key } = walk(loadConfig(), dotted);
  return parent[key];
}

const NUMBER_BOUNDS: Record<string, { min: number; max?: number; exclusive?: boolean; integer?: boolean }> = {
  'memory.maxEntries': { min: 1 },
  'memory.maxMB': { min: 0, exclusive: true },
  'memory.recallBudgetTokens': { min: 100 },
  'skills.syncHours': { min: 0 },
  'browser.idleMinutes': { min: 0 },
  'browser.maxSnapshotChars': { min: 100 },
  'browser.port': { min: 0, max: 65535, integer: true },
  'repos.waitSeconds': { min: 0 },
  'repos.poolSize': { min: 0, integer: true },
  'repos.rerankPool': { min: 0, integer: true },
  'repos.minSimilarity': { min: 0, max: 1 },
  'repos.minRerankScore': { min: 0, max: 1 },
  'repos.rerankWeight': { min: 0, max: 1 },
  'repos.finalists': { min: 1 },
  'repos.modelIdleMinutes': { min: 0 },
};

function validateValue(dotted: string, value: unknown, like: unknown): unknown {
  if (Array.isArray(like)) {
    if (!Array.isArray(value)) throw new Error(`${dotted} must be a JSON array.`);
    if (dotted === 'skills.sources') {
      for (const item of value) {
        if (
          !isObject(item) ||
          typeof item.key !== 'string' ||
          typeof item.owner !== 'string' ||
          typeof item.repo !== 'string' ||
          (item.kind !== 'skills' && item.kind !== 'marketplace') ||
          typeof item.enabled !== 'boolean'
        ) {
          throw new Error('skills.sources entries must have string key/owner/repo, kind "skills"|"marketplace", and boolean enabled.');
        }
      }
    }
    return value;
  }
  if (typeof like === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${dotted} must be a finite number.`);
    const b = NUMBER_BOUNDS[dotted];
    if (b) {
      if (b.integer && !Number.isInteger(value)) throw new Error(`${dotted} must be an integer.`);
      if (b.exclusive ? value <= b.min : value < b.min) {
        throw new Error(`${dotted} must be ${b.exclusive ? '>' : '>='} ${b.min}.`);
      }
      if (b.max !== undefined && value > b.max) {
        throw new Error(`${dotted} must be <= ${b.max}.`);
      }
    }
    return value;
  }
  if (typeof like === 'boolean' && typeof value !== 'boolean') {
    throw new Error(`${dotted} must be true or false.`);
  }
  if (typeof like === 'string' && typeof value !== 'string') {
    throw new Error(`${dotted} must be a string.`);
  }
  if (dotted === 'repos.modelProfile' && !['small', 'balanced', 'best'].includes(String(value))) {
    throw new Error(`repos.modelProfile must be "small", "balanced" or "best".`);
  }
  return value;
}

/** Saves one setting to config.json (only what differs from the defaults is kept there). */
export function setSetting(dotted: string, raw: unknown): unknown {
  const { parent, key } = walk(structuredClone(DEFAULTS), dotted);
  const like = parent[key];
  const coerced = typeof raw === 'string' && !Array.isArray(like) && !isObject(like) ? coerce(raw, like) : raw;
  const value = validateValue(dotted, coerced, like);
  const existing = readFileConfigStrict();
  if (existing.corrupt) {
    throw new Error(
      `Refusing to overwrite corrupt ${paths.config} (${existing.error}). Fix it${existing.backup ? ` (backup: ${existing.backup})` : ''} or run \`appforge config reset all\`.`,
    );
  }
  const file = existing.data;
  const parts = dotted.split('.');
  let cur: Record<string, unknown> = file;
  for (const p of parts.slice(0, -1)) {
    if (!isObject(cur[p])) cur[p] = {};
    cur = cur[p] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]!] = value;
  writeAtomic(paths.config, JSON.stringify(file, null, 2) + '\n');
  loadConfig(true);
  return value;
}

/** Removes a single override (or resets all settings to defaults) from config.json. */
export function resetSetting(dottedOrAll: string): void {
  if (dottedOrAll === 'all') {
    fs.rmSync(paths.config, { force: true });
    loadConfig(true);
    return;
  }
  // Validate key exists in DEFAULTS.
  walk(structuredClone(DEFAULTS), dottedOrAll);
  const existing = readFileConfigStrict();
  if (existing.corrupt) {
    throw new Error(
      `Refusing to overwrite corrupt ${paths.config} (${existing.error}). Fix it${existing.backup ? ` (backup: ${existing.backup})` : ''} or run \`appforge config reset all\`.`,
    );
  }
  const file = existing.data;
  const parts = dottedOrAll.split('.');
  let cur: Record<string, unknown> = file;
  for (const p of parts.slice(0, -1)) {
    if (!isObject(cur[p])) {
      loadConfig(true);
      return;
    }
    cur = cur[p] as Record<string, unknown>;
  }
  delete cur[parts[parts.length - 1]!];
  if (Object.keys(file).length === 0) fs.rmSync(paths.config, { force: true });
  else writeAtomic(paths.config, JSON.stringify(file, null, 2) + '\n');
  loadConfig(true);
}

export interface ConfigEntryDiff {
  key: string;
  value: unknown;
  modified: boolean;
  envVar: string | null;
}

/** Flattened view of settings with file-override (`*`) and environment-override (`envVar`) markers. */
export function configDiff(): ConfigEntryDiff[] {
  const effective = loadConfig() as unknown as Record<string, unknown>;
  const fileCfg = readFileConfig() as Record<string, unknown>;
  const out: ConfigEntryDiff[] = [];
  const visit = (prefix: string, eff: unknown, fileObj: unknown, envKey: string) => {
    if (isObject(eff)) {
      for (const [k, v] of Object.entries(eff)) {
        const nextKey = prefix ? `${prefix}.${k}` : k;
        const nextEnv = envKey ? `${envKey}_${k.toUpperCase()}` : `APPFORGE_${k.toUpperCase()}`;
        const nextFile = isObject(fileObj) ? fileObj[k] : undefined;
        if (isObject(v)) visit(nextKey, v, nextFile, nextEnv);
        else {
          const envActive = !Array.isArray(v) && process.env[nextEnv] !== undefined;
          out.push({ key: nextKey, value: v, modified: nextFile !== undefined, envVar: envActive ? nextEnv : null });
        }
      }
    }
  };
  visit('', effective, fileCfg, '');
  return out;
}
