import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SUPPORTED_LANGUAGES,
  stripDisallowedLegacyFields,
  validateItemLanguage,
} from './lang_guard.mjs';
import { isVerifiedPoolArtUrl } from './art_pool.mjs';
import { hashText, isPlayStoreSafe, readJsonSafe, writeJsonPretty } from './shared_utils.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');

export const SECTIONS = ['quotes', 'shayari', 'shlokas', 'jokes_memes'];
export const SHARD_PAGE_SIZE = 200;
export const MAX_SHARDS_PER_BUCKET = 10;
export const MAX_ITEMS_PER_BUCKET = SHARD_PAGE_SIZE * MAX_SHARDS_PER_BUCKET; // 2,000
export const MAX_HASH_HISTORY = 5000;
export const MAX_OPENINGS_HISTORY = 120;

export function getShardRelPath(lang, section, page) {
  return `feeds/${lang}/${section}_p${page}.json`;
}

export function getHistoryRelPath(lang, section) {
  return `history/hashes_${lang}_${section}.json`;
}

export function extractDedupSourceText(item, section) {
  if (!item || typeof item !== 'object') return '';
  if (section === 'shlokas') return String(item.shlokText || item.text || '').trim();
  if (section === 'jokes_memes') {
    if (item.format === 'joke' && item.setup && item.punchline) {
      return `${String(item.setup).trim()}\n${String(item.punchline).trim()}`;
    }
    return String(item.topCaption || item.text || '').trim();
  }
  return String(item.text || '').trim();
}

export function extractOpeningText(item, section) {
  const txt = extractDedupSourceText(item, section);
  if (!txt) return '';
  return txt.replace(/\s+/g, ' ').trim().split(' ').slice(0, 6).join(' ');
}

export async function loadHashHistory(repoRoot, lang, section) {
  const filePath = path.join(repoRoot, getHistoryRelPath(lang, section));
  const raw = await readJsonSafe(filePath, {
    version: 1,
    languageCode: lang,
    section,
    maxEntries: MAX_HASH_HISTORY,
    hashes: [],
    recentOpenings: [],
  });
  const hashes = Array.isArray(raw?.hashes) ? raw.hashes.filter((h) => typeof h === 'string' && h.trim()) : [];
  const recentOpenings = Array.isArray(raw?.recentOpenings)
    ? raw.recentOpenings.filter((o) => typeof o === 'string' && o.trim())
    : [];
  return {
    filePath,
    hashes: hashes.slice(-MAX_HASH_HISTORY),
    hashSet: new Set(hashes.slice(-MAX_HASH_HISTORY)),
    recentOpenings: recentOpenings.slice(-MAX_OPENINGS_HISTORY),
  };
}

export async function saveHashHistory(repoRoot, lang, section, hashes, recentOpenings, nowIso = new Date().toISOString()) {
  const filePath = path.join(repoRoot, getHistoryRelPath(lang, section));
  const uniqueHashes = [];
  const seen = new Set();
  for (const h of hashes || []) {
    if (typeof h !== 'string' || !h.trim() || seen.has(h)) continue;
    seen.add(h);
    uniqueHashes.push(h);
  }
  const trimmedHashes = uniqueHashes.slice(-MAX_HASH_HISTORY);

  const uniqueOpenings = [];
  const seenOpen = new Set();
  for (const o of recentOpenings || []) {
    if (typeof o !== 'string' || !o.trim() || seenOpen.has(o)) continue;
    seenOpen.add(o);
    uniqueOpenings.push(o);
  }

  await writeJsonPretty(filePath, {
    version: 1,
    languageCode: lang,
    section,
    updatedAt: nowIso,
    maxEntries: MAX_HASH_HISTORY,
    count: trimmedHashes.length,
    hashes: trimmedHashes,
    recentOpenings: uniqueOpenings.slice(-MAX_OPENINGS_HISTORY),
  });
}

export async function loadExistingShardItems(repoRoot, lang, section) {
  const items = [];
  let latestUpdatedAt = null;
  for (let p = 1; p <= MAX_SHARDS_PER_BUCKET; p++) {
    const shardPath = path.join(repoRoot, getShardRelPath(lang, section, p));
    const doc = await readJsonSafe(shardPath, null);
    if (!doc || !Array.isArray(doc.items)) continue;
    if (typeof doc.updatedAt === 'string' && (!latestUpdatedAt || doc.updatedAt > latestUpdatedAt)) {
      latestUpdatedAt = doc.updatedAt;
    }
    items.push(...doc.items);
  }
  return { items, latestUpdatedAt };
}

/**
 * Validates, deduplicates, prepends `newItems` to page 1, shifts older items across p1..p10,
 * trims cleanly at 2,000 items max, updates 5,000-entry rolling hash history,
 * and deletes obsolete empty shard files beyond the active page count.
 */
export async function prependRollingShardItems({
  repoRoot = DEFAULT_REPO_ROOT,
  lang,
  section,
  newItems = [],
  nowIso = new Date().toISOString(),
  requirePoolArt = true,
} = {}) {
  if (!SUPPORTED_LANGUAGES.includes(lang)) {
    throw new Error(`Unsupported language bucket: ${lang}`);
  }
  if (!SECTIONS.includes(section)) {
    throw new Error(`Unsupported section: ${section}`);
  }

  const { items: rawExisting } = await loadExistingShardItems(repoRoot, lang, section);
  const { hashes: existingHistoryList, hashSet, recentOpenings } = await loadHashHistory(repoRoot, lang, section);

  const seenIds = new Set();
  const seenContentHashes = new Set();
  const validatedExisting = [];

  for (const rawItem of rawExisting) {
    const clean = stripDisallowedLegacyFields(rawItem);
    if (!clean || typeof clean.id !== 'string' || !clean.id.trim()) continue;
    const langCheck = validateItemLanguage(clean, lang, section);
    if (!langCheck.ok) continue;
    const dedupText = extractDedupSourceText(clean, section);
    if (!dedupText || !isPlayStoreSafe(dedupText)) continue;
    if (requirePoolArt) {
      const okArt = await isVerifiedPoolArtUrl(repoRoot, clean.backgroundImageUrl);
      if (!okArt) continue;
    }
    const h = hashText(dedupText);
    if (seenIds.has(clean.id) || seenContentHashes.has(h)) continue;
    seenIds.add(clean.id);
    seenContentHashes.add(h);
    validatedExisting.push(clean);
  }

  const acceptedNew = [];
  const newHashes = [];
  const newOpenings = [];

  for (const rawNew of newItems || []) {
    const clean = stripDisallowedLegacyFields(rawNew);
    if (!clean || typeof clean.id !== 'string' || !clean.id.trim()) continue;
    const langCheck = validateItemLanguage(clean, lang, section);
    if (!langCheck.ok) continue;
    const dedupText = extractDedupSourceText(clean, section);
    if (!dedupText || !isPlayStoreSafe(dedupText)) continue;
    if (requirePoolArt) {
      const okArt = await isVerifiedPoolArtUrl(repoRoot, clean.backgroundImageUrl);
      if (!okArt) continue;
    }
    const h = hashText(dedupText);
    if (hashSet.has(h) || seenContentHashes.has(h)) continue;

    let finalId = clean.id;
    let bump = 1;
    while (seenIds.has(finalId)) {
      finalId = `${clean.id}_${bump++}`;
    }
    if (finalId !== clean.id) clean.id = finalId;

    seenIds.add(finalId);
    seenContentHashes.add(h);
    hashSet.add(h);
    newHashes.push(h);
    const opening = extractOpeningText(clean, section);
    if (opening) newOpenings.push(opening);
    acceptedNew.push(clean);
  }

  // Rolling prepend + strict 2,000-item cap
  const merged = [...acceptedNew, ...validatedExisting].slice(0, MAX_ITEMS_PER_BUCKET);
  const totalItems = merged.length;
  const totalPages = Math.max(1, Math.min(MAX_SHARDS_PER_BUCKET, Math.ceil(totalItems / SHARD_PAGE_SIZE)));

  const writtenPages = [];
  for (let p = 1; p <= totalPages; p++) {
    const sliceStart = (p - 1) * SHARD_PAGE_SIZE;
    const pageItems = merged.slice(sliceStart, sliceStart + SHARD_PAGE_SIZE);
    const relPath = getShardRelPath(lang, section, p);
    await writeJsonPretty(path.join(repoRoot, relPath), {
      version: 3,
      languageCode: lang,
      section,
      page: p,
      pageSize: SHARD_PAGE_SIZE,
      totalItems,
      totalPages,
      hasMore: p < totalPages,
      updatedAt: nowIso,
      items: pageItems,
    });
    writtenPages.push({ page: p, path: relPath, count: pageItems.length });
  }

  // Remove stale overflow shard files beyond totalPages
  for (let p = totalPages + 1; p <= MAX_SHARDS_PER_BUCKET; p++) {
    const stalePath = path.join(repoRoot, getShardRelPath(lang, section, p));
    await fs.rm(stalePath, { force: true }).catch(() => {});
  }

  // Persist 5,000-entry rolling hash history (also backfill existing hashes if history was empty)
  const combinedHashes =
    existingHistoryList.length === 0
      ? [...validatedExisting.map((it) => hashText(extractDedupSourceText(it, section))), ...newHashes]
      : [...existingHistoryList, ...newHashes];
  await saveHashHistory(repoRoot, lang, section, combinedHashes, [...recentOpenings, ...newOpenings], nowIso);

  return {
    lang,
    section,
    addedCount: acceptedNew.length,
    totalItems,
    totalPages,
    pages: writtenPages,
  };
}

export async function runShardStoreSelfTest() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dinora-shard-test-'));
  try {
    // 1. Verify rolling 2,000-item cap across p1..p10 + prepend ordering + deduplication
    const batch1 = Array.from({ length: 1200 }, (_, i) => ({
      id: `q_old_${i + 1}`,
      text: `सफलता की पहली किरण हमेशा शांत परिश्रम से निकलती है क्रमांक ${i + 1}`,
      category: 'motivation',
      languageCode: 'hi',
      backgroundImageUrl: 'https://cdn.jsdelivr.net/gh/aaasshhuuu/dinora-content@main/media/art/billionaire/a.jpg',
    }));
    const res1 = await prependRollingShardItems({
      repoRoot: tmpDir,
      lang: 'hi',
      section: 'quotes',
      newItems: batch1,
      requirePoolArt: false,
    });
    if (res1.totalItems !== 1200 || res1.totalPages !== 6) {
      throw new Error(`shard_store self-test failed: batch1 expected 1200/6, got ${res1.totalItems}/${res1.totalPages}`);
    }

    // Batch 2 adds 1,000 fresh items + 1 duplicate + 1 Urdu leak -> total must cap at 2,000 across 10 pages
    const batch2 = [
      ...Array.from({ length: 1000 }, (_, i) => ({
        id: `q_new_${i + 1}`,
        text: `समय का सही उपयोग ही असली धन और जीवन का आधार है क्रमांक ${i + 1}`,
        category: 'suvichar',
        languageCode: 'hi',
        backgroundImageUrl: 'https://cdn.jsdelivr.net/gh/aaasshhuuu/dinora-content@main/media/art/reality/b.jpg',
      })),
      {
        id: 'q_dup',
        text: batch1[0].text, // duplicate of item already in history!
        category: 'motivation',
        languageCode: 'hi',
        backgroundImageUrl: 'https://cdn.jsdelivr.net/gh/aaasshhuuu/dinora-content@main/media/art/billionaire/a.jpg',
      },
      {
        id: 'q_urdu_leak',
        text: 'یہ اردو جملہ ہندی فیڈ میں نہیں آنا چاہیے',
        category: 'suvichar',
        languageCode: 'hi',
        backgroundImageUrl: 'https://cdn.jsdelivr.net/gh/aaasshhuuu/dinora-content@main/media/art/reality/b.jpg',
      },
    ];
    const res2 = await prependRollingShardItems({
      repoRoot: tmpDir,
      lang: 'hi',
      section: 'quotes',
      newItems: batch2,
      requirePoolArt: false,
    });
    if (res2.addedCount !== 1000 || res2.totalItems !== 2000 || res2.totalPages !== 10) {
      throw new Error(`shard_store self-test failed: batch2 expected added=1000 total=2000 pages=10, got ${JSON.stringify(res2)}`);
    }

    const p1 = await readJsonSafe(path.join(tmpDir, 'feeds', 'hi', 'quotes_p1.json'), null);
    const p10 = await readJsonSafe(path.join(tmpDir, 'feeds', 'hi', 'quotes_p10.json'), null);
    if (!p1 || p1.items[0].id !== 'q_new_1' || p1.hasMore !== true) {
      throw new Error('shard_store self-test failed: newest items not prepended to p1');
    }
    if (!p10 || p10.items.length !== 200 || p10.hasMore !== false) {
      throw new Error('shard_store self-test failed: p10 cap or hasMore invalid');
    }

    // 2. Verify 5,000-entry rolling hash history cap
    const bigHashes = Array.from({ length: 5300 }, (_, i) => `h_${String(i).padStart(5, '0')}`);
    await saveHashHistory(tmpDir, 'hi', 'quotes', bigHashes, []);
    const loadedHist = await loadHashHistory(tmpDir, 'hi', 'quotes');
    if (loadedHist.hashes.length !== 5000 || loadedHist.hashes[0] !== 'h_00300') {
      throw new Error(`shard_store self-test failed: hash history cap expected 5000 starting at h_00300, got ${loadedHist.hashes.length}`);
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
  return true;
}
