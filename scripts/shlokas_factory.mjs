import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_REPO_ROOT,
  buildZeroTextFluxPrompt,
  createArtPoolAssigner,
  generateArtPoolWave,
  syncArtCatalog,
} from './lib/art_pool.mjs';
import { DEFAULT_LLM_CHUNK_SIZE, buildChunkSizes, chunkList, parseFactoryArgs } from './lib/cli_args.mjs';
import {
  SUPPORTED_LANGUAGES,
  hasDebugTimestampNoise,
  hasUrduOrArabicScript,
  stripDisallowedLegacyFields,
  validateItemLanguage,
  validateTextForLanguage,
} from './lib/lang_guard.mjs';
import {
  CDN_BASE,
  DEFAULT_LLM_CONCURRENCY,
  DEFAULT_LLM_STAGGER_MS,
  DEFAULT_LLM_TIMEOUT_MS,
  callRotatingLlmJson,
  createBudgetGuard,
  getIstDateInfo,
  hashText,
  isPlayStoreSafe,
  normalizeTextKey,
  runWithConcurrency,
  startTimer,
  writeJsonPretty,
} from './lib/shared_utils.mjs';
import {
  MAX_ITEMS_PER_BUCKET,
  loadExistingShardItems,
  loadHashHistory,
  prependRollingShardItems,
} from './lib/shard_store.mjs';
import { SHLOKA_CATEGORIES, SHLOKA_SEED_BANK } from './lib/shloka_seed_bank.mjs';

export const SHLOKA_AUTHENTIC_CORPUS_CAP = 1800;

const LANGUAGE_LABELS = {
  hi: 'Hindi (pure Devanagari script, simple respectful spiritual tone; ZERO Urdu/Arabic script, <10% English words)',
  gu: 'Gujarati (pure Gujarati script \u0A80-\u0AFF ONLY, clear Bhavarth/Arth; ZERO Devanagari, ZERO Urdu script)',
  mr: 'Marathi (pure Devanagari script with authentic Marathi phrasing like "तुम्ही", "आहे", "करा"; ZERO Urdu script)',
  en_in: 'Indian English (clear, reverent, relatable English explanation rooted in Indian spiritual heritage; Latin script only)',
  en_global: 'Global English (universal, clear philosophical English explanation accessible worldwide; Latin script only)',
};

const SOURCE_STYLE_EXAMPLES = {
  hi: 'e.g., "भगवद्गीता २.४७", "श्रीरामचरितमानस - सुंदरकांड", "चाणक्य नीति ३.१०", "ईशावास्योपनिषद् १"',
  gu: 'e.g., "શ્રીમદ્ભગવદ્ગીતા ૨.૪૭", "શ્રીરામચરિતમાનસ - સુંદરકાંડ", "ચાણક્ય નીતિ ૩.૧૦", "ઈશાવાસ્યોપનિષદ ૧"',
  mr: 'e.g., "श्रीमद्भगवद्गीता २.४७", "श्रीरामचरितमानस - सुंदरकांड", "चाणक्य नीति ३.१०", "ईशावास्योपनिषद् १"',
  en_in: 'e.g., "Bhagavad Gita 2.47", "Ramcharitmanas - Sundar Kand", "Chanakya Neeti 3.10", "Isha Upanishad 1"',
  en_global: 'e.g., "Bhagavad Gita 2.47", "Ramayana", "Chanakya Neeti 3.10", "Isha Upanishad 1"',
};

const CORPUS_SOURCES_BY_CATEGORY = {
  bhagavad_gita:
    'Only authentic Sanskrit shlokas from the 18 chapters of Srimad Bhagavad Gita (chapters 1-18, specifying exact Chapter.Verse like 2.47, 4.7, 6.5, 9.22, 12.13, 18.66).',
  ramayan:
    'Only authentic verses/chaupais/dohas from Valmiki Ramayana or Goswami Tulsidas Shri Ramcharitmanas (specifying Kand like Bal Kand, Ayodhya Kand, Aranya Kand, Kishkindha Kand, Sundar Kand, Lanka Kand, Uttar Kand).',
  chanakya_neeti:
    'Only authentic Sanskrit slokas from Acharya Chanakya Neeti (Chapters 1-17 with chapter.verse citation like Chanakya Neeti 3.10).',
  shiv_hanuman_mantra:
    'Only traditional revered Vedic/Puranic mantras and stotras dedicated to Shiva, Hanuman, Ganesha, Devi, Surya, or Vishnu (specifying traditional name like Rudrashtakam, Hanuman Chalisa, Shiv Tandav Stotram, Shanti Mantra).',
  subhashitani:
    'Only authentic classical Sanskrit Subhashitani, Vidur Neeti, Hitopadesha, Panchatantra, Bhartrihari Nitishataka, or Manusmriti moral maxims (with exact traditional source).',
  upanishad:
    'Only authentic Upanishadic Mahavakyas and shlokas from Isha, Kena, Katha, Mundaka, Mandukya, Taittiriya, Chandogya, or Brihadaranyaka Upanishads (specifying exact Upanishad and mantra number).',
};

const INVALID_SOURCE_RX = /^(unknown|fabricated|placeholder|n\/a|none|various|general|ancient text|vedas)$/i;

/**
 * Interleaves seed shlokas round-robin by category so consecutive cards cycle across
 * Gita, Ramayan, Chanakya, Mantras, Subhashitani, and Upanishad.
 */
export function buildInterleavedSeedBank(seedBank = SHLOKA_SEED_BANK) {
  const buckets = new Map(SHLOKA_CATEGORIES.map((c) => [c, []]));
  for (const entry of seedBank) {
    if (!buckets.has(entry.shlokCategory)) continue;
    buckets.get(entry.shlokCategory).push(entry);
  }
  const interleaved = [];
  let added = true;
  let idx = 0;
  while (added) {
    added = false;
    for (const cat of SHLOKA_CATEGORIES) {
      const list = buckets.get(cat);
      if (idx < list.length) {
        interleaved.push(list[idx]);
        added = true;
      }
    }
    idx += 1;
  }
  return interleaved;
}

/**
 * Validates that a candidate shloka is authentic, non-placeholder, and script-pure.
 */
export function validateAuthenticShlokaCandidate(candidate, lang) {
  if (!candidate || typeof candidate !== 'object') {
    return { ok: false, reason: 'Candidate is not an object' };
  }
  const shlokCategory = String(candidate.shlokCategory || '').trim().toLowerCase();
  if (!SHLOKA_CATEGORIES.includes(shlokCategory)) {
    return { ok: false, reason: `Unsupported shlokCategory "${shlokCategory}"` };
  }
  const shlokText = String(candidate.shlokText || '').trim();
  if (shlokText.length < 16 || shlokText.includes('...') || /placeholder|lorem/i.test(shlokText)) {
    return { ok: false, reason: 'Invalid or placeholder shlokText' };
  }
  if (!validateTextForLanguage(shlokText, 'hi').ok) {
    return { ok: false, reason: 'shlokText is not valid Devanagari script' };
  }
  const sourceRef = String(candidate.sourceRef || '').trim();
  if (sourceRef.length < 4 || INVALID_SOURCE_RX.test(sourceRef)) {
    return { ok: false, reason: `Unverified or generic sourceRef "${sourceRef}"` };
  }
  const meaning = String(candidate.meaning || '').trim();
  if (meaning.length < 24 || /cannot verify|fabricated|made up|placeholder/i.test(meaning)) {
    return { ok: false, reason: 'Meaning too short or flagged uncertain' };
  }
  if (hasUrduOrArabicScript(shlokText) || hasUrduOrArabicScript(sourceRef) || hasUrduOrArabicScript(meaning)) {
    return { ok: false, reason: 'Contains forbidden Urdu/Arabic script' };
  }
  if (hasDebugTimestampNoise(sourceRef) || hasDebugTimestampNoise(meaning)) {
    return { ok: false, reason: 'Contains debug timestamp text' };
  }
  if (!isPlayStoreSafe(`${shlokText} ${sourceRef} ${meaning}`)) {
    return { ok: false, reason: 'Failed Play Store safety filter' };
  }
  const check = validateItemLanguage(
    {
      id: candidate.id || 'check',
      shlokCategory,
      shlokText,
      sourceRef,
      meaning,
      languageCode: lang,
    },
    lang,
    'shlokas'
  );
  if (!check.ok) return check;
  return { ok: true, reason: null };
}

export function normalizeShlokaRecord({
  id,
  shlokCategory,
  shlokText,
  sourceRef,
  meaning,
  lang,
  backgroundImageUrl,
  publishDate,
}) {
  return stripDisallowedLegacyFields({
    id,
    shlokCategory,
    category: shlokCategory,
    shlokText: String(shlokText).trim(),
    sourceRef: String(sourceRef).trim(),
    meaning: String(meaning).trim(),
    languageCode: lang,
    backgroundImageUrl,
    mediaType: 'image',
    publishDate,
    tags: [shlokCategory, 'sanskrit', 'shloka'],
  });
}

function buildExpansionPrompt({ lang, chunkCategories, targetCount, avoidSamples }) {
  const categoryGuide = chunkCategories
    .map((cat) => `- "${cat}": ${CORPUS_SOURCES_BY_CATEGORY[cat]}`)
    .join('\n');
  const avoidText = avoidSamples.length > 0 ? avoidSamples.slice(0, 18).join(' | ') : 'none';

  return `Return strictly valid JSON (no markdown fences, no commentary): an object with key "items" containing an array of ${targetCount} 100% AUTHENTIC, VERIFIABLE traditional Sanskrit / Ramcharitmanas verses evenly distributed across these categories:
${categoryGuide}

NON-NEGOTIABLE AUTHENTICITY RULES:
1. EVERY verse ("shlokText") MUST be a real, widely documented traditional Sanskrit shloka (or classical Tulsidas Awadhi chaupai/doha for ramayan) in accurate Devanagari script with danda punctuation (। / ॥).
2. NEVER invent, paraphrase into pseudo-Sanskrit, or hallucinate a single verse. If unsure of exact wording, skip that verse and select a well-known authentic canonical shloka instead.
3. "sourceRef" MUST cite the authentic scripture & section/verse strictly localized in ${lang} (${SOURCE_STYLE_EXAMPLES[lang]}).
4. "meaning" MUST provide a clear, accurate, inspiring Arth/explanation (25-60 words) strictly in ${LANGUAGE_LABELS[lang]}.
5. STRICT SCRIPT ISOLATION:
   - "shlokText": pure Devanagari ONLY.
   - "sourceRef" and "meaning": MUST strictly follow ${LANGUAGE_LABELS[lang]}.
6. Include "confidence": "high" ONLY when you are 100% certain the verse exists verbatim in traditional texts.
7. NEVER include debug timestamps, placeholders, audio fields, or anything already covered in these recent references/openings:
   ${avoidText}

Schema per item:
{
  "shlokCategory": "one of [${chunkCategories.join(', ')}]",
  "shlokText": "authentic Devanagari verse...",
  "sourceRef": "exact localized scripture citation...",
  "meaning": "accurate localized Arth...",
  "confidence": "high"
}`;
}

async function generateVerifiedShlokaExpansion({
  lang,
  needCount,
  existingKeys,
  avoidSamples,
  geminiKey,
  cfAccountId,
  cfApiToken,
  artAssigner,
  publishDate,
  fetchFn = globalThis.fetch,
  retryDelaysMs,
  budget,
}) {
  if (needCount <= 0) return [];
  if (budget?.isExpired()) {
    budget.logStopOnce();
    return [];
  }
  const hasCredentials = Boolean(geminiKey || (cfAccountId && cfApiToken));
  if (!hasCredentials) {
    console.log(`[shlokas:${lang}] No Gemini/CF credentials — skipping LLM expansion (seed bank only).`);
    return [];
  }

  const chunkSizes = buildChunkSizes(needCount, DEFAULT_LLM_CHUNK_SIZE);

  const tasks = chunkSizes.map((size, idx) => ({
    idx,
    size,
    chunkCategories: [
      SHLOKA_CATEGORIES[idx % SHLOKA_CATEGORIES.length],
      SHLOKA_CATEGORIES[(idx + 2) % SHLOKA_CATEGORIES.length],
      SHLOKA_CATEGORIES[(idx + 4) % SHLOKA_CATEGORIES.length],
    ],
  }));

  const chunkResults = await runWithConcurrency(
    tasks,
    DEFAULT_LLM_CONCURRENCY,
    async (task) => {
      const prompt = buildExpansionPrompt({
        lang,
        chunkCategories: task.chunkCategories,
        targetCount: task.size,
        avoidSamples,
      });
      try {
        const { model, parsed } = await callRotatingLlmJson({
          geminiKey,
          cfAccountId,
          cfApiToken,
          prompt,
          label: `shlokas_${lang}_chunk_${task.idx + 1}`,
          rotateIndex: task.idx,
          fetchFn,
          timeoutMs: DEFAULT_LLM_TIMEOUT_MS,
          retryDelaysMs,
          deadlineMs: budget?.deadlineMs ?? Infinity,
        });
        const rawItems = Array.isArray(parsed?.items) ? parsed.items : Array.isArray(parsed) ? parsed : [];
        console.log(`[shlokas:${lang}] Chunk ${task.idx + 1}/${tasks.length} -> ${rawItems.length} raw via ${model}`);
        return rawItems;
      } catch (err) {
        console.warn(`[shlokas:${lang}] Chunk ${task.idx + 1} failed: ${err.message}`);
        return [];
      }
    },
    {
      staggerMs: DEFAULT_LLM_STAGGER_MS,
      deadlineMs: budget?.deadlineMs ?? Infinity,
      onBudgetReached: () => budget?.logStopOnce?.(),
    }
  );

  const verified = [];
  for (const rawList of chunkResults) {
    if (!Array.isArray(rawList)) continue;
    for (const raw of rawList) {
      if (verified.length >= needCount) break;
      if (String(raw?.confidence || 'high').toLowerCase() !== 'high') continue;
      const check = validateAuthenticShlokaCandidate(raw, lang);
      if (!check.ok) continue;
      const key = normalizeTextKey(raw.shlokText);
      if (!key || existingKeys.has(key)) continue;
      existingKeys.add(key);

      const digest = crypto.createHash('sha1').update(`${lang}|${key}`).digest('hex').slice(0, 10);
      verified.push(
        normalizeShlokaRecord({
          id: `shloka_${lang}_${raw.shlokCategory}_${digest}`,
          shlokCategory: raw.shlokCategory,
          shlokText: raw.shlokText,
          sourceRef: raw.sourceRef,
          meaning: raw.meaning,
          lang,
          backgroundImageUrl: artAssigner.nextUrl('shloka_sacred'),
          publishDate,
        })
      );
    }
  }
  return verified;
}

export async function runShlokasFactory({
  repoRoot = DEFAULT_REPO_ROOT,
  argv = process.argv.slice(2),
  env = process.env,
  fetchFn = globalThis.fetch,
  retryDelaysMs,
} = {}) {
  const args = parseFactoryArgs(argv, 125);
  if (args.selfTest) {
    return runShlokasSelfTest();
  }

  const stopTimer = startTimer('shlokas_factory');
  const budget = createBudgetGuard(env);
  const istInfo = getIstDateInfo();
  let catalog = await syncArtCatalog(repoRoot);

  if (args.artCount > 0 && env.CF_ACCOUNT_ID && env.CF_API_TOKEN && !budget.isExpired()) {
    const wave = await generateArtPoolWave({
      repoRoot,
      cfAccountId: env.CF_ACCOUNT_ID,
      cfApiToken: env.CF_API_TOKEN,
      targetPools: ['shloka_sacred'],
      count: args.artCount,
      seedKey: `shlokas_${istInfo.dateStr}`,
      fetchFn,
      deadlineMs: budget.deadlineMs,
    });
    catalog = wave.catalog;
  }

  const artAssigner = createArtPoolAssigner(catalog, `${istInfo.dateStr}_shlokas`);
  const interleavedSeeds = buildInterleavedSeedBank(SHLOKA_SEED_BANK);
  const geminiKey = env.GEMINI_API_KEY || '';
  const cfAccountId = env.CF_ACCOUNT_ID || '';
  const cfApiToken = env.CF_API_TOKEN || '';

  const summaries = [];
  for (const lang of Object.keys(args.targetCounts)) {
    if (budget.isExpired()) {
      budget.logStopOnce();
      break;
    }
    const runTarget = args.targetCounts[lang];
    const { items: existingItems } = await loadExistingShardItems(repoRoot, lang, 'shlokas');
    const { hashSet, recentOpenings } = await loadHashHistory(repoRoot, lang, 'shlokas');

    const knownKeys = new Set();
    const avoidSamples = [...recentOpenings];
    const hasDuplicate = (text) => knownKeys.has(normalizeTextKey(text)) || hashSet.has(hashText(text));
    const markSeen = (text) => {
      const k = normalizeTextKey(text);
      if (k) knownKeys.add(k);
      hashSet.add(hashText(text));
    };

    for (const item of existingItems) {
      const txt = item.shlokText || item.text || '';
      if (txt) markSeen(txt);
      if (item.sourceRef && avoidSamples.length < 40) {
        avoidSamples.push(item.sourceRef);
      }
    }

    const candidates = [];
    for (const seed of interleavedSeeds) {
      if (!seed.shlokText || hasDuplicate(seed.shlokText)) continue;
      const item = normalizeShlokaRecord({
        id: `shloka_${lang}_${seed.seedId}`,
        shlokCategory: seed.shlokCategory,
        shlokText: seed.shlokText,
        sourceRef: seed.sourceRef[lang],
        meaning: seed.meaning[lang],
        lang,
        backgroundImageUrl: artAssigner.nextUrl('shloka_sacred'),
        publishDate: istInfo.dateStr,
      });
      const check = validateAuthenticShlokaCandidate(item, lang);
      if (!check.ok) {
        console.warn(`[shlokas:${lang}] Rejected seed ${seed.seedId}: ${check.reason}`);
        continue;
      }
      markSeen(seed.shlokText);
      candidates.push(item);
    }

    const projectedTotal = existingItems.length + candidates.length;
    if (!args.seedOnly) {
      if (projectedTotal >= SHLOKA_AUTHENTIC_CORPUS_CAP) {
        console.log(
          `[shlokas:${lang}] Reached authentic corpus cap (${projectedTotal}/${SHLOKA_AUTHENTIC_CORPUS_CAP}) — stopping expansion.`
        );
      } else if (candidates.length < runTarget) {
        if (budget.isExpired()) {
          budget.logStopOnce();
        } else {
          const capRoom = SHLOKA_AUTHENTIC_CORPUS_CAP - projectedTotal;
          const expansionNeed = Math.min(runTarget - candidates.length, capRoom);
          const expanded = await generateVerifiedShlokaExpansion({
            lang,
            needCount: expansionNeed,
            existingKeys: knownKeys,
            avoidSamples,
            geminiKey,
            cfAccountId,
            cfApiToken,
            artAssigner,
            publishDate: istInfo.dateStr,
            fetchFn,
            retryDelaysMs,
            budget,
          });
          candidates.push(...expanded.filter((e) => !hashSet.has(hashText(e.shlokText))));
        }
      }
    }

    const shardRes = await prependRollingShardItems({
      repoRoot,
      lang,
      section: 'shlokas',
      newItems: candidates,
      requirePoolArt: true,
    });
    summaries.push(shardRes);
    console.log(
      `[shlokas:${lang}] Saved +${shardRes.addedCount} (total=${shardRes.totalItems}/${MAX_ITEMS_PER_BUCKET}, pages=${shardRes.totalPages})`
    );
    if (budget.isExpired()) {
      budget.logStopOnce();
      break;
    }
  }

  stopTimer();
  return { summaries, catalogStats: Object.keys(catalog.pools || {}).length };
}

export async function runShlokasSelfTest() {
  console.log('[shlokas:self-test] Running Sanskrit Shlokas engine tests...');

  if (SHLOKA_SEED_BANK.length < 120) {
    throw new Error(`Expected >= 120 curated authentic shlokas, got ${SHLOKA_SEED_BANK.length}`);
  }
  const seenCats = new Set(SHLOKA_SEED_BANK.map((s) => s.shlokCategory));
  for (const cat of SHLOKA_CATEGORIES) {
    if (!seenCats.has(cat)) {
      throw new Error(`SHLOKA_SEED_BANK missing category "${cat}"`);
    }
  }

  // Validate all 135x5 entries through strict language guard and authentic validator
  for (const seed of SHLOKA_SEED_BANK) {
    for (const lang of SUPPORTED_LANGUAGES) {
      const check = validateAuthenticShlokaCandidate(
        {
          shlokCategory: seed.shlokCategory,
          shlokText: seed.shlokText,
          sourceRef: seed.sourceRef[lang],
          meaning: seed.meaning[lang],
        },
        lang
      );
      if (!check.ok) {
        throw new Error(`Seed ${seed.seedId} failed for ${lang}: ${check.reason}`);
      }
    }
  }

  // Verify rejection of fabricated/English-leaked/Arabic-leaked/audio entries
  const badShlok = validateAuthenticShlokaCandidate(
    {
      shlokCategory: 'bhagavad_gita',
      shlokText: 'Work hard everyday and dream big...',
      sourceRef: 'Unknown',
      meaning: 'Work hard in English',
    },
    'hi'
  );
  if (badShlok.ok) throw new Error('Should reject English non-Devanagari placeholder shlok');

  const badUrdu = validateAuthenticShlokaCandidate(
    {
      shlokCategory: 'subhashitani',
      shlokText: 'सत्यमेव जयते नानृतम् सत्येन पन्था विततो देवयानः।',
      sourceRef: 'मुण्डकोपनिषद् ३.१.६',
      meaning: 'सत्य की हमेशा जीत होती है मोहब्बत کی راہ।',
    },
    'hi'
  );
  if (badUrdu.ok) throw new Error('Should reject Urdu script leak inside meaning');

  // Verify art prompt sanitization never mentions forbidden objects
  const cleanPrompt = buildZeroTextFluxPrompt('carved sandstone temple with open sacred book and scroll', 'shloka_sacred', 0);
  if (/\bbook\b|\bscroll\b/i.test(cleanPrompt)) {
    throw new Error(`Shloka Flux prompt leaked forbidden word: ${cleanPrompt}`);
  }

  // Isolated temp dir shard persistence + adjacent non-repeat + corpus cap test
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dinora-shlokas-test-'));
  try {
    const artDir = path.join(tmpRoot, 'media', 'art', 'shloka_sacred');
    await fs.mkdir(artDir, { recursive: true });
    for (let i = 1; i <= 4; i++) {
      await fs.writeFile(path.join(artDir, `sacred_${i}.jpg`), Buffer.alloc(6000, i));
    }

    // Run seed-only in isolated workspace
    await runShlokasFactory({
      repoRoot: tmpRoot,
      argv: ['--lang=hi', '--seed-only'],
      env: {},
    });

    const p1 = JSON.parse(await fs.readFile(path.join(tmpRoot, 'feeds', 'hi', 'shlokas_p1.json'), 'utf8'));
    if (!Array.isArray(p1.items) || p1.items.length !== SHLOKA_SEED_BANK.length) {
      throw new Error(`Expected ${SHLOKA_SEED_BANK.length} seeded hi shlokas, got ${p1.items?.length}`);
    }
    for (let i = 0; i < p1.items.length; i++) {
      const it = p1.items[i];
      if (!it.backgroundImageUrl.includes('/media/art/shloka_sacred/')) {
        throw new Error(`Invalid shloka backgroundImageUrl: ${it.backgroundImageUrl}`);
      }
      if (i > 0 && it.backgroundImageUrl === p1.items[i - 1].backgroundImageUrl) {
        throw new Error(`Adjacent shloka cards repeated background: ${it.backgroundImageUrl}`);
      }
      if ('musicBedUrl' in it || 'voiceScriptTemplate' in it || 'videoUrl' in it || 'audioTracks' in it || 'batchKey' in it) {
        throw new Error('Shloka item leaked disallowed audio/video/debug field');
      }
    }

    // Test corpus cap enforcement: seed 1800 items and verify LLM fetch is NOT invoked
    const capItems = Array.from({ length: SHLOKA_AUTHENTIC_CORPUS_CAP }, (_, i) =>
      normalizeShlokaRecord({
        id: `cap_${i}`,
        shlokCategory: 'bhagavad_gita',
        shlokText: `धर्मक्षेत्रे कुरुक्षेत्रे समवेता युयुत्सवः क्रमाङ्कः ${i}॥`,
        sourceRef: `શ્રીમદ્ભગવદ્ગીતા ૧.${i + 1}`,
        meaning: `આ પ્રામાણિક શ્લોક ક્રમાંક ${i} કર્તવ્ય અને ધર્મનો સંદેશ આપે છે.`,
        lang: 'gu',
        backgroundImageUrl: `${CDN_BASE}media/art/shloka_sacred/sacred_${(i % 4) + 1}.jpg`,
        publishDate: '2026-12-23',
      })
    );
    for (let p = 0; p < 9; p++) {
      const slice = capItems.slice(p * 200, (p + 1) * 200);
      await fs.mkdir(path.join(tmpRoot, 'feeds', 'gu'), { recursive: true });
      await writeJsonPretty(path.join(tmpRoot, 'feeds', 'gu', `shlokas_p${p + 1}.json`), {
        languageCode: 'gu',
        section: 'shlokas',
        page: p + 1,
        totalPages: 9,
        totalItems: SHLOKA_AUTHENTIC_CORPUS_CAP,
        itemCount: slice.length,
        updatedAt: new Date().toISOString(),
        items: slice,
      });
    }

    let llmCalledWhenAtCap = false;
    await runShlokasFactory({
      repoRoot: tmpRoot,
      argv: ['--lang=gu', '--count=25'],
      env: { GEMINI_API_KEY: 'dummy-test-key' },
      fetchFn: async () => {
        llmCalledWhenAtCap = true;
        throw new Error('LLM should not be called once SHLOKA_AUTHENTIC_CORPUS_CAP is reached!');
      },
      retryDelaysMs: [1],
    });
    if (llmCalledWhenAtCap) {
      throw new Error('Failed authentic corpus cap check');
    }

    // Test mocked LLM fallback chain for expansion (3.5 -> 3.6 -> 3.8 -> ok) on mr
    let attemptCount = 0;
    const mockUrls = [];
    await runShlokasFactory({
      repoRoot: tmpRoot,
      argv: ['--lang=mr', '--seed-only'],
      env: {},
    });
    await runShlokasFactory({
      repoRoot: tmpRoot,
      argv: ['--lang=mr', '--count=1'],
      env: { GEMINI_API_KEY: 'dummy-key' },
      fetchFn: async (url) => {
        mockUrls.push(url);
        attemptCount += 1;
        if (attemptCount === 1) {
          return { ok: false, status: 429, text: async () => 'quota' };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        items: [
                          {
                            shlokCategory: 'subhashitani',
                            shlokText: 'अष्टादश पुराणेषु व्यासस्य वचनद्वयम्।\nपरोपकारः पुण्याय पापाय परपीडनम्॥',
                            sourceRef: 'अष्टादश पुराण - व्यास वचन',
                            meaning: 'अठरा पुराणांचा सार असा आहे की दुसऱ्यांना मदत करणे हेच पुण्य आणि दुसऱ्यांना त्रास देणे हेच पाप आहे.',
                            confidence: 'high',
                          },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
        };
      },
      retryDelaysMs: [1],
    });
    if (mockUrls.length < 2) {
      throw new Error(`Expected fallback attempt on mr expansion, got ${mockUrls.length}`);
    }
    const mrP1 = JSON.parse(await fs.readFile(path.join(tmpRoot, 'feeds', 'mr', 'shlokas_p1.json'), 'utf8'));
    if (mrP1.items[0]?.id?.indexOf('shloka_mr_') !== 0) {
      throw new Error('Expected newly expanded mr shloka at index 0 of p1');
    }
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }

  console.log('[shlokas:self-test] PASSED all checks.');
  return { ok: true, seedCount: SHLOKA_SEED_BANK.length };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runShlokasFactory().catch((err) => {
    console.error('[shlokas] Fatal error:', err);
    process.exit(1);
  });
}
