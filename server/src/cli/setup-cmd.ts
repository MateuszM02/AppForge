// `appforge setup` and `register` / `unregister` handlers.

import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, setSetting } from '../config.js';
import { dirSize } from '../fs-utils.js';
import { paths } from '../paths.js';

function isNonInteractive(): boolean {
  return (
    !process.stdin.isTTY ||
    process.env.APPFORGE_AUTO_INSTALL === '1' ||
    process.env.CI === 'true' ||
    process.env.CI === '1'
  );
}

async function ask(question: string): Promise<string> {
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim().toLowerCase();
  } finally {
    rl.close();
  }
}

async function detectGpu(): Promise<string | false> {
  try {
    const { getLlama, LlamaLogLevel } = await import('node-llama-cpp');
    const llama = await getLlama({ gpu: process.env.APPFORGE_GPU === 'off' ? false : 'auto', build: 'never', progressLogs: false, logLevel: LlamaLogLevel.error });
    const gpu = llama.gpu;
    await llama.dispose();
    return gpu;
  } catch {
    return false;
  }
}

async function chooseProfile(arg?: string): Promise<import('../models.js').ProfileName> {
  const m = await import('../models.js');
  const given = arg ?? process.env.APPFORGE_MODELS;
  if (given) {
    if (!m.isProfile(given)) throw new Error(`Unknown model profile "${given}": use small, balanced or best.`);
    return given;
  }
  const current = loadConfig().repos.modelProfile;
  if (isNonInteractive()) return m.isProfile(current) ? current : 'best';
  const gpu = await detectGpu();
  const probe = m.probeMs();
  console.log(`\nrepo_search ranks results with two local models. Choose a profile (${m.cpuSummary()}, ${gpu ? `GPU: ${gpu}` : 'no GPU found, so the models run on the CPU'}):\n`);
  console.log('  profile      download   RAM / GPU memory***   time per search*   quality**   models');
  for (const name of m.PROFILE_NAMES) {
    const p = m.PROFILES[name];
    const est = m.estimateSeconds(name, { probeMs: probe, gpu: gpu !== false });
    const time = est ? `${est.low}-${est.high} s` : 'not measured';
    const quality = p.quality != null ? p.quality.toFixed(2) : '-';
    const hw = `${p.hardware.ramGB} / ${p.hardware.vramGB} GB`;
    const models = [m.ENCODERS[p.embed]!.id, m.ENCODERS[p.rerank]!.gguf?.file ?? m.ENCODERS[p.rerank]!.id].map((x) => x.split('/').pop()!.replace(/\.Q\w+\.gguf$/, '')).join(', ');
    console.log(`  ${name.padEnd(11)}  ${`${(m.downloadMB(name) / 1000).toFixed(1)} GB`.padStart(8)}   ${hw.padStart(19)}   ${time.padStart(16)}   ${quality.padStart(9)}   ${models}`);
  }
  console.log(`\n  * estimated for this computer from measurements on a ${m.REFERENCE.machine}`);
  console.log('  ** nDCG@10 on the AppForge search test set (0-1, higher is better)');
  console.log('  *** free RAM it needs, and the GPU memory that holds all its models (less works, more slowly; no GPU works too)\n');
  for (;;) {
    const a = await ask('Profile [small/balanced/best] (Enter = best): ');
    if (!a) return 'best';
    if (m.isProfile(a)) return a;
    console.log('Please type small, balanced or best.');
  }
}

async function offerCleanup(profile: import('../models.js').ProfileName): Promise<void> {
  const m = await import('../models.js');
  const keep = m.PROFILES[profile];
  const unused: string[] = [];
  for (const [key, e] of Object.entries(m.ENCODERS)) {
    const dir = e.gguf ? path.join(paths.models, 'rerank', e.gguf.file) : path.join(paths.models, ...e.id.split('/'));
    if (key !== keep.embed && key !== keep.rerank && fs.existsSync(dir)) unused.push(dir);
  }
  const llms = path.join(paths.models, m.LEGACY_LLM_DIR);
  if (fs.existsSync(llms)) unused.push(llms);
  if (!unused.length) return;
  const gb = unused.reduce((sum, p) => sum + dirSize(p), 0) / 1e9;
  if (isNonInteractive()) {
    console.log(`${gb.toFixed(1)} GB of models from other profiles stay in ${paths.models} (run \`appforge setup models\` in a terminal to remove them).`);
    return;
  }
  const a = await ask(`Remove ${gb.toFixed(1)} GB of models the "${profile}" profile does not use? [Y/n] `);
  if (a === '' || a.startsWith('y')) {
    for (const p of unused) fs.rmSync(p, { recursive: true, force: true });
    console.log('Removed.');
  }
}

export async function runSetup(what: string, profileArg?: string, extra: string[] = []): Promise<number> {
  if (what !== 'browser' && what !== 'models' && what !== 'all') {
    console.error(`Unknown setup target "${what}": use browser, models or all.`);
    return 2;
  }
  if (what === 'browser' && profileArg) {
    console.error(`Unexpected extra argument "${profileArg}". Run \`appforge help setup\`.`);
    return 2;
  }
  if (extra.length > 0) {
    console.error(`Unexpected extra argument "${extra[0]}". Run \`appforge help setup\`.`);
    return 2;
  }
  let code = 0;
  if (what === 'browser' || what === 'all') {
    const { camoufoxInstalled, fetchCamoufox } = await import('../../../camofox-browser/src/manager.js');
    if (camoufoxInstalled()) console.log('Camoufox browser: already downloaded.');
    else {
      console.log('Downloading the Camoufox browser (about 300 MB)...');
      if (!fetchCamoufox()) {
        console.error('Camoufox download failed; browser_* tools will not work until `appforge setup browser` succeeds.');
        code = 1;
      }
    }
  }
  if (what === 'models' || what === 'all') {
    try {
      const profile = await chooseProfile(profileArg);
      setSetting('repos.modelProfile', profile);
      const { downloadMB } = await import('../models.js');
      console.log(`Getting the "${profile}" repo-search models (up to ${(downloadMB(profile) / 1000).toFixed(1)} GB the first time)...`);
      const { prefetchModels } = await import('../../../RepoRadar/src/radar.js');
      console.log(`Models ready: ${(await prefetchModels(profile)).join(', ')}`);
      await offerCleanup(profile);
    } catch (e) {
      console.error(`Model download failed: ${e instanceof Error ? e.message : String(e)}. Retry with \`appforge setup models\`.`);
      code = 1;
    }
  }
  return code;
}

export async function runRegister(cmd: 'register' | 'unregister', rest: string[]): Promise<number> {
  const { registerClients, manualSnippet } = await import('../clients.js');
  const allowed = new Set(['all', 'vscode', 'claude']);
  const clients = rest.filter(Boolean);
  for (const c of clients) {
    if (!allowed.has(c)) {
      console.error(`Unknown client "${c}": use vscode, claude or all.`);
      return 2;
    }
  }
  const results = registerClients({ clients: clients.length ? clients : ['all'], remove: cmd === 'unregister' });
  for (const r of results) console.log(`${r.client}: ${r.status}${r.detail ? ` (${r.detail})` : ''}`);
  if (cmd === 'register') console.log(`\nOther MCP clients (Cursor, Windsurf, Gemini CLI, ...): add this to their MCP settings:\n${manualSnippet()}`);
  return results.some((r) => r.status === 'failed') ? 1 : 0;
}
