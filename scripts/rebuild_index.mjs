import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ART_POOLS,
  DEFAULT_REPO_ROOT,
  syncArtCatalog,
} from './lib/art_pool.mjs';
import {
  SUPPORTED_LANGUAGES,
  hasDebugTimestampNoise,
  validateItemLanguage,
} from './lib/lang_guard.mjs';
import {
  CDN_BASE,
  readJsonSafe,
  writeJsonPretty,
} from './lib/shared_utils.mjs';
import {
  MAX_ITEMS_PER_BUCKET,
  MAX_SHARDS_PER_BUCKET,
  SECTIONS,
  SHARD_PAGE_SIZE,
  getShardRelPath,
} from './lib/shard_store.mjs';

export async function rebuildIndexAndManifest({ repoRoot = DEFAULT_REPO_ROOT, validateItems = true } = {}) {
  const catalog = await syncArtCatalog(repoRoot);
  const generatedAt = new Date().toISOString();

  const languagesManifest = {};
  const summaryByLanguage = {};
  const summaryBySection = {};
  for (const sec of SECTIONS) summaryBySection[sec] = { totalItems: 0, totalPages: 0 };

  let grandTotalItems = 0;
  let grandTotalPages = 0;

  for (const lang of SUPPORTED_LANGUAGES) {
    languagesManifest[lang] = {};
    summaryByLanguage[lang] = { totalItems: 0, totalPages: 0, sections: {} };

    for (const section of SECTIONS) {
      const pages = [];
      let sectionItemCount = 0;
      let latestUpdatedAt = null;

      for (let pageNum = 1; pageNum <= MAX_SHARDS_PER_BUCKET; pageNum++) {
        const relPath = getShardRelPath(lang, section, pageNum);
        const absPath = path.join(repoRoot, relPath);
        const doc = await readJsonSafe(absPath, null);
        if (!doc || !Array.isArray(doc.items)) break;

        if (validateItems) {
          for (const item of doc.items) {
            const chk = validateItemLanguage(item, lang, section);
            if (!chk.ok) {
              throw new Error(`Manifest integrity failure at ${relPath} (id=${item?.id}): ${chk.reason}`);
            }
            if (hasDebugTimestampNoise(JSON.stringify(item))) {
              throw new Error(`Manifest integrity failure at ${relPath}: leaked debug timestamp noise`);
            }
          }
        }

        const itemCount = doc.items.length;
        sectionItemCount += itemCount;
        const pageUpdatedAt = typeof doc.updatedAt === 'string' ? doc.updatedAt : generatedAt;
        if (!latestUpdatedAt || pageUpdatedAt > latestUpdatedAt) {
          latestUpdatedAt = pageUpdatedAt;
        }

        pages.push({
          page: pageNum,
          path: relPath,
          url: `${CDN_BASE}${relPath}`,
          itemCount,
          updatedAt: pageUpdatedAt,
        });
      }

      const sectionEntry = {
        languageCode: lang,
        section,
        pageSize: SHARD_PAGE_SIZE,
        maxItems: MAX_ITEMS_PER_BUCKET,
        pageCount: pages.length,
        itemCount: sectionItemCount,
        updatedAt: latestUpdatedAt || generatedAt,
        latestPageUrl: pages[0]?.url || null,
        pages,
      };

      languagesManifest[lang][section] = sectionEntry;
      summaryByLanguage[lang].sections[section] = {
        pageCount: pages.length,
        itemCount: sectionItemCount,
        updatedAt: sectionEntry.updatedAt,
      };
      summaryByLanguage[lang].totalItems += sectionItemCount;
      summaryByLanguage[lang].totalPages += pages.length;
      summaryBySection[section].totalItems += sectionItemCount;
      summaryBySection[section].totalPages += pages.length;
      grandTotalItems += sectionItemCount;
      grandTotalPages += pages.length;
    }
  }

  const artPoolsSummary = {};
  let totalArtworks = 0;
  for (const pool of ART_POOLS) {
    const count = Array.isArray(catalog?.pools?.[pool]) ? catalog.pools[pool].length : 0;
    artPoolsSummary[pool] = count;
    totalArtworks += count;
  }

  const manifestDoc = {
    version: 3,
    schema: 'dinora_sharded_content_v3',
    updatedAt: generatedAt,
    supportedLanguages: SUPPORTED_LANGUAGES,
    sections: SECTIONS,
    shardConfig: {
      pageSize: SHARD_PAGE_SIZE,
      maxPagesPerBucket: MAX_SHARDS_PER_BUCKET,
      maxItemsPerBucket: MAX_ITEMS_PER_BUCKET,
    },
    totals: {
      items: grandTotalItems,
      pages: grandTotalPages,
      artworks: totalArtworks,
    },
    artCatalogUrl: `${CDN_BASE}media/art/catalog.json`,
    artPools: artPoolsSummary,
    languages: languagesManifest,
  };

  const rootIndexDoc = {
    version: 3,
    schema: 'dinora_sharded_content_v3',
    updatedAt: generatedAt,
    manifestUrl: `${CDN_BASE}feeds/manifest.json`,
    artCatalogUrl: `${CDN_BASE}media/art/catalog.json`,
    supportedLanguages: SUPPORTED_LANGUAGES,
    sections: SECTIONS,
    totals: manifestDoc.totals,
    artPools: artPoolsSummary,
    byLanguage: summaryByLanguage,
    bySection: summaryBySection,
  };

  await writeJsonPretty(path.join(repoRoot, 'feeds', 'manifest.json'), manifestDoc);
  await writeJsonPretty(path.join(repoRoot, 'index.json'), rootIndexDoc);

  console.log(
    `[rebuild_index] Updated feeds/manifest.json & index.json -> items=${grandTotalItems}, pages=${grandTotalPages}, artworks=${totalArtworks}`
  );
  return { manifestDoc, rootIndexDoc };
}

export async function runRebuildIndexSelfTest() {
  console.log('[rebuild_index:self-test] Testing manifest & index generator...');
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dinora-index-test-'));
  try {
    const artDir = path.join(tmpRoot, 'media', 'art', 'billionaire');
    await fs.mkdir(artDir, { recursive: true });
    await fs.writeFile(path.join(artDir, 'art_1.jpg'), Buffer.alloc(6000, 1));

    await fs.mkdir(path.join(tmpRoot, 'feeds', 'hi'), { recursive: true });
    await writeJsonPretty(path.join(tmpRoot, 'feeds', 'hi', 'quotes_p1.json'), {
      version: 3,
      languageCode: 'hi',
      section: 'quotes',
      page: 1,
      pageSize: 200,
      totalItems: 2,
      totalPages: 2,
      hasMore: true,
      updatedAt: '2026-12-23T12:00:00.000Z',
      items: [
        {
          id: 'q1',
          languageCode: 'hi',
          text: 'असली ताक़त शांत परिश्रम में है।',
          author: 'दिनोरा',
          backgroundImageUrl: `${CDN_BASE}media/art/billionaire/art_1.jpg`,
        },
      ],
    });
    await writeJsonPretty(path.join(tmpRoot, 'feeds', 'hi', 'quotes_p2.json'), {
      version: 3,
      languageCode: 'hi',
      section: 'quotes',
      page: 2,
      pageSize: 200,
      totalItems: 2,
      totalPages: 2,
      hasMore: false,
      updatedAt: '2026-12-22T12:00:00.000Z',
      items: [
        {
          id: 'q2',
          languageCode: 'hi',
          text: 'समय सबसे बड़ा शिक्षक है।',
          author: 'दिनोरा',
          backgroundImageUrl: `${CDN_BASE}media/art/billionaire/art_1.jpg`,
        },
      ],
    });

    const { manifestDoc, rootIndexDoc } = await rebuildIndexAndManifest({ repoRoot: tmpRoot });
    if (manifestDoc.languages.hi.quotes.pageCount !== 2 || manifestDoc.languages.hi.quotes.itemCount !== 2) {
      throw new Error('Unexpected hi quotes counts in manifest.json');
    }
    if (rootIndexDoc.totals.items !== 2 || rootIndexDoc.totals.pages !== 2 || rootIndexDoc.totals.artworks !== 1) {
      throw new Error(`Unexpected root index totals: ${JSON.stringify(rootIndexDoc.totals)}`);
    }
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
  console.log('[rebuild_index:self-test] PASSED all checks.');
  return { ok: true };
}

const argv = process.argv.slice(2);
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  if (argv.includes('--self-test')) {
    runRebuildIndexSelfTest().catch((err) => {
      console.error('[rebuild_index:self-test] Fatal error:', err);
      process.exit(1);
    });
  } else {
    rebuildIndexAndManifest().catch((err) => {
      console.error('[rebuild_index] Fatal error:', err);
      process.exit(1);
    });
  }
}
