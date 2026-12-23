import { SUPPORTED_LANGUAGES } from './lang_guard.mjs';

export function parseFactoryArgs(argv = process.argv.slice(2), defaultCount = 125) {
  let lang = 'all';
  let count = defaultCount;
  let artCount = 0;
  let uniform = false;
  let selfTest = false;
  let seedOnly = false;

  for (const raw of argv) {
    const arg = String(raw || '').trim();
    if (!arg) continue;
    if (arg === '--self-test') selfTest = true;
    else if (arg === '--uniform') uniform = true;
    else if (arg === '--seed-only') seedOnly = true;
    else if (arg === '--bulk') count = Math.max(count, 125);
    else if (arg.startsWith('--lang=')) {
      const val = arg.slice(7).trim().toLowerCase();
      if (val === 'all' || SUPPORTED_LANGUAGES.includes(val)) {
        lang = val;
      } else {
        throw new Error(`Invalid --lang="${val}". Expected one of: all, ${SUPPORTED_LANGUAGES.join(', ')}`);
      }
    } else if (arg.startsWith('--count=')) {
      const n = Number(arg.slice(8).trim());
      if (Number.isFinite(n) && n > 0) count = Math.floor(n);
    } else if (arg.startsWith('--art-count=')) {
      const n = Number(arg.slice(12).trim());
      if (Number.isFinite(n) && n >= 0) artCount = Math.floor(n);
    }
  }

  const targetCounts = {};
  if (lang === 'all') {
    const secondaryCount = uniform ? count : Math.max(25, Math.min(count, Math.round((count * 0.4) / 25) * 25 || 25));
    for (const code of SUPPORTED_LANGUAGES) {
      targetCounts[code] = code === 'hi' ? count : secondaryCount;
    }
  } else {
    targetCounts[lang] = count;
  }

  return {
    lang,
    count,
    artCount,
    uniform,
    selfTest,
    seedOnly,
    targetCounts,
  };
}

export const DEFAULT_LLM_CHUNK_SIZE = 40;

export function chunkList(items, chunkSize = DEFAULT_LLM_CHUNK_SIZE) {
  const size = Math.max(1, Math.floor(Number(chunkSize) || DEFAULT_LLM_CHUNK_SIZE));
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export function buildChunkSizes(totalCount, chunkSize = DEFAULT_LLM_CHUNK_SIZE) {
  const size = Math.max(1, Math.floor(Number(chunkSize) || DEFAULT_LLM_CHUNK_SIZE));
  const sizes = [];
  let rem = Math.max(0, Math.floor(Number(totalCount) || 0));
  while (rem > 0) {
    const batch = Math.min(size, rem);
    sizes.push(batch);
    rem -= batch;
  }
  return sizes;
}
