import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CDN_BASE, readJsonSafe, writeJsonPretty } from './lib/shared_utils.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

const CANONICAL_QUOTE_BUCKETS = [
  ['india_morning', { region: 'india', category: 'morning' }],
  ['india_bhakti', { region: 'india', category: 'bhakti' }],
  ['india_suvichar', { region: 'india', category: 'suvichar' }],
  ['india_motivation', { region: 'india', category: 'motivation' }],
  ['india_festival', { region: 'india', category: 'festival' }],
  ['global_morning', { region: 'global', category: 'morning' }],
  ['global_motivation', { region: 'global', category: 'motivation' }],
  ['global_mindset', { region: 'global', category: 'mindset' }],
  ['global_faith', { region: 'global', category: 'faith' }],
  ['mena_duas', { region: 'mena', category: 'duas' }],
  ['india_videos', { region: 'india', category: 'videos' }],
];

const EXCLUDED_FEED_FILES = new Set([
  'index.json',
  'global_en.json',
  'poetry_shayari.json',
  'memes_jokes.json',
]);

function isValidIsoTimestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  return !Number.isNaN(Date.parse(value));
}

function pickMaxTimestamp(timestamps) {
  let bestIso = null;
  let bestMs = -Infinity;
  for (const ts of timestamps) {
    if (!isValidIsoTimestamp(ts)) continue;
    const ms = Date.parse(ts);
    if (ms > bestMs || (ms === bestMs && (!bestIso || ts > bestIso))) {
      bestMs = ms;
      bestIso = ts;
    }
  }
  return bestIso || '1970-01-01T00:00:00.000Z';
}

function resolveRepoRootFromArgv(argv) {
  for (const arg of argv) {
    if (arg.startsWith('--root=')) {
      return path.resolve(arg.slice(7).trim());
    }
  }
  return DEFAULT_REPO_ROOT;
}

/**
 * Deterministically rebuilds root `index.json` and `feeds/index.json` purely from
 * the feed JSON files on disk (`dinora_feed_v1.json`, `feeds/poetry_shayari.json`,
 * `feeds/memes_jokes.json`, and `feeds/*.json`), ignoring any existing index files.
 */
export async function rebuildIndexes(repoRoot = DEFAULT_REPO_ROOT) {
  const feedsDir = path.join(repoRoot, 'feeds');
  const mainFeedPath = path.join(repoRoot, 'dinora_feed_v1.json');
  const poetryPath = path.join(feedsDir, 'poetry_shayari.json');
  const memesPath = path.join(feedsDir, 'memes_jokes.json');
  const globalEnPath = path.join(feedsDir, 'global_en.json');

  const [mainDoc, poetryDoc, memesDoc, globalEnDoc] = await Promise.all([
    readJsonSafe(mainFeedPath, { version: 1, quotes: [] }),
    readJsonSafe(poetryPath, { version: 1, items: [] }),
    readJsonSafe(memesPath, { version: 1, items: [] }),
    readJsonSafe(globalEnPath, null),
  ]);

  let feedEntries = [];
  try {
    feedEntries = await fs.readdir(feedsDir, { withFileTypes: true });
  } catch {
    feedEntries = [];
  }

  const canonicalIds = new Set(CANONICAL_QUOTE_BUCKETS.map(([id]) => id));
  const extraIds = feedEntries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json') && !EXCLUDED_FEED_FILES.has(entry.name))
    .map((entry) => entry.name.slice(0, -5))
    .filter((id) => !canonicalIds.has(id))
    .sort((a, b) => a.localeCompare(b));

  const quoteBucketSpecs = [
    ...CANONICAL_QUOTE_BUCKETS,
    ...extraIds.map((id) => [id, { region: id.startsWith('india_') ? 'india' : 'global', category: 'all' }]),
  ];

  const quoteDocs = await Promise.all(
    quoteBucketSpecs.map(async ([bucketId, defaults]) => {
      const filePath = path.join(feedsDir, `${bucketId}.json`);
      const doc = await readJsonSafe(filePath, null);
      return { bucketId, defaults, doc };
    }),
  );

  const allTimestamps = [
    mainDoc?.updatedAt,
    poetryDoc?.updatedAt,
    memesDoc?.updatedAt,
    globalEnDoc?.updatedAt,
    ...quoteDocs.map((q) => q.doc?.updatedAt),
  ];
  const topUpdatedAt = pickMaxTimestamp(allTimestamps);

  const buckets = {};
  let totalQuotes = 0;

  for (const { bucketId, defaults, doc } of quoteDocs) {
    if (!doc || typeof doc !== 'object') continue;
    const count = Array.isArray(doc.quotes) ? doc.quotes.length : 0;
    const region = typeof doc.region === 'string' && doc.region.trim() ? doc.region.trim() : defaults.region;
    const category = typeof doc.category === 'string' && doc.category.trim() ? doc.category.trim() : defaults.category;
    const updatedAt = isValidIsoTimestamp(doc.updatedAt) ? doc.updatedAt : topUpdatedAt;
    buckets[bucketId] = {
      path: `feeds/${bucketId}.json`,
      region,
      category,
      count,
      updatedAt,
    };
    totalQuotes += count;
  }

  const poetryCount = Array.isArray(poetryDoc?.items) ? poetryDoc.items.length : 0;
  const poetryUpdatedAt = isValidIsoTimestamp(poetryDoc?.updatedAt) ? poetryDoc.updatedAt : topUpdatedAt;
  buckets.poetry_shayari = {
    path: 'feeds/poetry_shayari.json',
    url: `${CDN_BASE}feeds/poetry_shayari.json`,
    region: 'world_poetry',
    category: 'poetry_shayari',
    count: poetryCount,
    updatedAt: poetryUpdatedAt,
  };

  const memesCount = Array.isArray(memesDoc?.items) ? memesDoc.items.length : 0;
  const memesUpdatedAt = isValidIsoTimestamp(memesDoc?.updatedAt) ? memesDoc.updatedAt : topUpdatedAt;
  buckets.memes_jokes = {
    path: 'feeds/memes_jokes.json',
    url: `${CDN_BASE}feeds/memes_jokes.json`,
    region: 'world_memes',
    category: 'memes_jokes',
    count: memesCount,
    updatedAt: memesUpdatedAt,
  };

  const mainQuotesCount = Array.isArray(mainDoc?.quotes) ? mainDoc.quotes.length : 0;
  const mainQuotesUpdatedAt = isValidIsoTimestamp(mainDoc?.updatedAt) ? mainDoc.updatedAt : topUpdatedAt;

  const worlds = {
    quotes: {
      id: 'quotes',
      path: 'dinora_feed_v1.json',
      url: `${CDN_BASE}dinora_feed_v1.json`,
      count: mainQuotesCount,
      updatedAt: mainQuotesUpdatedAt,
    },
    poetry: {
      id: 'poetry_shayari',
      path: 'feeds/poetry_shayari.json',
      url: `${CDN_BASE}feeds/poetry_shayari.json`,
      count: poetryCount,
      updatedAt: poetryUpdatedAt,
    },
    memes: {
      id: 'memes_jokes',
      path: 'feeds/memes_jokes.json',
      url: `${CDN_BASE}feeds/memes_jokes.json`,
      count: memesCount,
      updatedAt: memesUpdatedAt,
    },
  };

  const feedsIndexPayload = {
    version: 1,
    updatedAt: topUpdatedAt,
    totalQuotes,
    worlds,
    buckets,
  };

  const rootIndexPayload = {
    version: 2,
    updatedAt: topUpdatedAt,
    cdnBase: CDN_BASE,
    worlds,
    feeds: {
      mainQuotes: `${CDN_BASE}dinora_feed_v1.json`,
      quotesIndex: `${CDN_BASE}feeds/index.json`,
      poetryShayari: `${CDN_BASE}feeds/poetry_shayari.json`,
      memesJokes: `${CDN_BASE}feeds/memes_jokes.json`,
      indiaVideos: `${CDN_BASE}feeds/india_videos.json`,
      globalEn: `${CDN_BASE}feeds/global_en.json`,
    },
  };

  const feedsIndexPath = path.join(feedsDir, 'index.json');
  const rootIndexPath = path.join(repoRoot, 'index.json');

  await writeJsonPretty(feedsIndexPath, feedsIndexPayload);
  await writeJsonPretty(rootIndexPath, rootIndexPayload);

  return {
    updatedAt: topUpdatedAt,
    totalQuotes,
    mainQuotesCount,
    poetryCount,
    memesCount,
    bucketCount: Object.keys(buckets).length,
  };
}

const isEntrypoint = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint) {
  const repoRoot = resolveRepoRootFromArgv(process.argv.slice(2));
  rebuildIndexes(repoRoot)
    .then((summary) => {
      console.log(
        `Rebuilt index.json & feeds/index.json: totalQuotes=${summary.totalQuotes}, main=${summary.mainQuotesCount}, poetry=${summary.poetryCount}, memes=${summary.memesCount}, buckets=${summary.bucketCount}, updatedAt=${summary.updatedAt}`,
      );
    })
    .catch((err) => {
      console.error('rebuild_index failed:', err);
      process.exit(1);
    });
}
