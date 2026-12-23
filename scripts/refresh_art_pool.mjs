import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ART_POOLS,
  generateArtPoolWave,
  runArtPoolSelfTest,
  syncArtCatalog,
} from './lib/art_pool.mjs';
import {
  DEFAULT_FLUX_CONCURRENCY,
  DEFAULT_FLUX_TIMEOUT_MS,
  getIstDateInfo,
  resolveFactoryDeadlineMs,
  startTimer,
} from './lib/shared_utils.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

const SECTION_TO_POOLS = {
  all: ART_POOLS,
  quotes: ['billionaire', 'biography', 'reality', 'shloka_sacred', 'morning_nature'],
  shayari: ['shayari_mood'],
  shlokas: ['shloka_sacred'],
  jokes_memes: ['desi_joke_bg', 'global_meme_bg'],
};

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--self-test')) {
    await runArtPoolSelfTest();
    console.log('refresh_art_pool self-test passed.');
    return;
  }

  let section = 'all';
  let count = 12;
  let syncOnly = false;
  for (const arg of argv) {
    if (arg.startsWith('--section=')) {
      const s = arg.slice(10).trim().toLowerCase();
      if (SECTION_TO_POOLS[s]) section = s;
    } else if (arg.startsWith('--count=')) {
      const n = Number(arg.slice(8).trim());
      if (Number.isFinite(n) && n >= 0) count = Math.min(40, Math.floor(n));
    } else if (arg === '--sync-only') {
      syncOnly = true;
    }
  }

  const endTimer = startTimer('refresh_art_pool');
  if (syncOnly || count === 0) {
    const catalog = await syncArtCatalog(REPO_ROOT);
    const counts = Object.fromEntries(ART_POOLS.map((p) => [p, catalog.pools[p].length]));
    console.log(`Synced media/art/catalog.json: ${JSON.stringify(counts)}`);
    endTimer();
    return;
  }

  const istInfo = getIstDateInfo();
  const targetPools = SECTION_TO_POOLS[section] || ART_POOLS;
  const deadlineMs = resolveFactoryDeadlineMs(process.env);
  const { catalog, generated } = await generateArtPoolWave({
    repoRoot: REPO_ROOT,
    targetPools,
    count,
    seedKey: `${istInfo.dateStr}${istInfo.istSlot}`,
    concurrency: DEFAULT_FLUX_CONCURRENCY,
    timeoutMs: DEFAULT_FLUX_TIMEOUT_MS,
    deadlineMs,
  });
  const counts = Object.fromEntries(ART_POOLS.map((p) => [p, catalog.pools[p].length]));
  console.log(`Art wave completed (+${generated.length} new zero-text artworks). Pool totals: ${JSON.stringify(counts)}`);
  endTimer();
}

const isEntrypoint = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint) {
  main().catch((err) => {
    console.error('refresh_art_pool failed:', err);
    process.exit(1);
  });
}
