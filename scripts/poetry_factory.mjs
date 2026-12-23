import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLASSIC_POETRY_BANK } from './data/classic_poetry_bank.mjs';
import {
  DEFAULT_REPO_ROOT,
  buildZeroTextFluxPrompt,
  containsForbiddenTextObject,
  createArtPoolAssigner,
  generateArtPoolWave,
  syncArtCatalog,
} from './lib/art_pool.mjs';
import { DEFAULT_LLM_CHUNK_SIZE, buildChunkSizes, parseFactoryArgs } from './lib/cli_args.mjs';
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
} from './lib/shared_utils.mjs';
import {
  MAX_ITEMS_PER_BUCKET,
  loadExistingShardItems,
  loadHashHistory,
  prependRollingShardItems,
} from './lib/shard_store.mjs';

export const POETRY_CATEGORIES = [
  'broken_heart',
  'ishq',
  'zindagi',
  'tanhaai',
  'attitude',
  'dosti',
  'classic_legends',
  'english_poetry',
];

const INDIC_CATEGORIES = ['broken_heart', 'ishq', 'zindagi', 'tanhaai', 'attitude', 'dosti', 'classic_legends'];
const ENGLISH_CATEGORIES = ['broken_heart', 'ishq', 'zindagi', 'tanhaai', 'attitude', 'dosti', 'english_poetry'];

const LANGUAGE_POETRY_RULES = {
  hi: 'Write lyrical 2-to-4-line Hindi Shayari / Doha / Kavita STRICTLY in pure Devanagari script (use proper nuqta where natural like ख़्वाहिश, ज़िन्दगी, नज़र — NEVER use Arabic/Urdu characters \u0600-\u06FF, NEVER write in Roman Hindi/Hinglish, and write every "writerName" in pure Devanagari).',
  gu: 'Write soulful 2-to-4-line Gujarati Shayari / Gazal / Kavita STRICTLY in pure Gujarati script (\u0A80-\u0AFF ONLY — ZERO Devanagari, ZERO Urdu script, <10% Latin). Write every "writerName" in Gujarati script.',
  mr: 'Write evocative 2-to-4-line Marathi Charoli / Kavita STRICTLY in pure Devanagari script with authentic Marathi diction (e.g. "आहे", "माझे", "तुझ्या", "जगणे" — ZERO Urdu script, <10% Latin). Write every "writerName" in Devanagari.',
  en_in: 'Write evocative 2-to-4-line modern Indian English couplets / short poetry resonating with Indian monsoon, midnight nostalgia, friendship, ambition, and love; Latin script ONLY.',
  en_global: 'Write timeless 2-to-4-line moody English poetry and lyrical couplets on love, solitude, resilience, time, and quiet resolve; Latin script ONLY.',
};

const DEFAULT_WRITER_BY_LANG = {
  hi: 'दिनोरा कलम',
  gu: 'દિનોરા કલમ',
  mr: 'दिनोरा लेखणी',
  en_in: 'Dinora Verse',
  en_global: 'Dinora Verse',
};

function getCategoriesForLang(lang) {
  return lang === 'en_in' || lang === 'en_global' ? ENGLISH_CATEGORIES : INDIC_CATEGORIES;
}

export function interleavePoetryByCategory(items) {
  const buckets = new Map();
  for (const it of items) {
    if (!buckets.has(it.poetryCategory)) buckets.set(it.poetryCategory, []);
    buckets.get(it.poetryCategory).push(it);
  }
  const keys = [...buckets.keys()];
  const out = [];
  let added = true;
  let idx = 0;
  while (added) {
    added = false;
    for (const k of keys) {
      const list = buckets.get(k);
      if (idx < list.length) {
        out.push(list[idx]);
        added = true;
      }
    }
    idx += 1;
  }
  return out;
}

function normalizePoetryCategory(rawCat, lang) {
  const c = String(rawCat || '').trim().toLowerCase();
  if (POETRY_CATEGORIES.includes(c)) return c;
  if (c.includes('break') || c.includes('heart') || c.includes('dard') || c.includes('bewafa')) return 'broken_heart';
  if (c.includes('love') || c.includes('ishq') || c.includes('mohabbat') || c.includes('prem')) return 'ishq';
  if (c.includes('life') || c.includes('zindagi')) return 'zindagi';
  if (c.includes('alone') || c.includes('tanh') || c.includes('solit')) return 'tanhaai';
  if (c.includes('attit') || c.includes('bold') || c.includes('shauk')) return 'attitude';
  if (c.includes('friend') || c.includes('dost') || c.includes('yaar')) return 'dosti';
  if (c.includes('classic') || c.includes('legend')) return lang === 'en_global' ? 'english_poetry' : 'classic_legends';
  return 'zindagi';
}

function buildPoetryChunkPrompt({ lang, targetCount, chunkIdx, avoidOpenings }) {
  const cats = getCategoriesForLang(lang).filter((c) => c !== 'classic_legends');
  const focusNote = cats.map((c) => `"${c}"`).join(', ');
  const avoidText = avoidOpenings.length > 0 ? avoidOpenings.slice(0, 18).join(' | ') : 'none';

  return `Return strictly valid JSON (no markdown fences, no commentary): an object with key "items" containing an array of EXACTLY ${targetCount} deeply evocative, emotionally resonant original poems / shayari evenly distributed across these categories: ${focusNote}.

STRICT LANGUAGE & AUTHORSHIP RULES (${lang}):
1. ${LANGUAGE_POETRY_RULES[lang]}
2. Every item MUST include a genuine, evocative, culturally fitting pen-name / writer in "writerName" (strictly in target language script, NEVER "Unknown", NEVER empty, NEVER fabricate false attribution to living poets; use creative Hindi/Gujarati/Marathi/English pen names or original verses).
3. Use 2 to 4 crisp poetic lines separated by "\\n" where rhythm lands naturally.
4. Strictly FORBIDDEN: Arabic/Urdu script (\u0600-\u06FF) inside Hindi/Marathi/Gujarati/English, debug timestamps, batch strings, profanity, hate speech, or self-harm glorification.
5. Do NOT repeat any of these recent openings (chunk #${chunkIdx + 1}):
   ${avoidText}

Schema per item:
{
  "poetryCategory": "one of [${cats.join(', ')}]",
  "text": "line 1\\nline 2",
  "writerName": "strict target-script pen name",
  "visualCue": "moody aesthetic physical scene WITHOUT books, diaries, manuscripts, parchments, letters, signage, or text"
}`;
}

export function validateAndNormalizePoetry(raw, { lang, artAssigner, publishDate }) {
  if (!raw || typeof raw !== 'object') return null;
  const poetryCategory = normalizePoetryCategory(raw.poetryCategory || raw.category, lang);
  const text = String(raw.text || '').trim().replace(/\r\n/g, '\n');
  if (text.length < 18 || text.length > 420) return null;
  if (hasUrduOrArabicScript(text) || hasDebugTimestampNoise(text)) return null;

  let writerName = String(raw.writerName || '').trim();
  if (!writerName || /^(unknown|anonymous|none|n\/a)$/i.test(writerName)) {
    writerName = DEFAULT_WRITER_BY_LANG[lang];
  }
  if (hasUrduOrArabicScript(writerName) || hasDebugTimestampNoise(writerName)) return null;

  // For Indic languages, ensure writerName has no English leak (script purity end-to-end)
  if ((lang === 'hi' || lang === 'mr' || lang === 'gu') && !validateTextForLanguage(writerName, lang).ok) {
    writerName = DEFAULT_WRITER_BY_LANG[lang];
  }

  buildZeroTextFluxPrompt(raw.visualCue || '', 'shayari_mood', 0);

  const backgroundImageUrl = artAssigner.nextUrl('shayari_mood');
  if (!backgroundImageUrl) return null;

  const idHash = crypto.createHash('sha1').update(`${lang}|${poetryCategory}|${normalizeTextKey(text)}`).digest('hex').slice(0, 10);
  const item = stripDisallowedLegacyFields({
    id: raw.classicId ? `shayari_${lang}_${raw.classicId}` : `shayari_${lang}_${poetryCategory}_${idHash}`,
    poetryCategory,
    category: poetryCategory,
    text,
    writerName,
    ...(raw.sourceWork ? { sourceWork: String(raw.sourceWork).trim() } : {}),
    languageCode: lang,
    backgroundImageUrl,
    mediaType: 'image',
    publishDate,
    tags: [poetryCategory, 'shayari', lang],
  });

  if (!isPlayStoreSafe(`${item.text} ${item.writerName}`)) return null;
  const check = validateItemLanguage(item, lang, 'shayari');
  if (!check.ok) return null;
  return item;
}

export async function runPoetryFactory({
  repoRoot = DEFAULT_REPO_ROOT,
  argv = process.argv.slice(2),
  env = process.env,
  fetchFn = globalThis.fetch,
  retryDelaysMs,
} = {}) {
  const args = parseFactoryArgs(argv, 125);
  if (args.selfTest) {
    return runPoetrySelfTest();
  }

  const stopTimer = startTimer('poetry_factory');
  const budget = createBudgetGuard(env);
  const istInfo = getIstDateInfo();
  let catalog = await syncArtCatalog(repoRoot);

  if (args.artCount > 0 && env.CF_ACCOUNT_ID && env.CF_API_TOKEN && !budget.isExpired()) {
    const wave = await generateArtPoolWave({
      repoRoot,
      cfAccountId: env.CF_ACCOUNT_ID,
      cfApiToken: env.CF_API_TOKEN,
      targetPools: ['shayari_mood'],
      count: args.artCount,
      seedKey: `poetry_${istInfo.dateStr}_${istInfo.istSlot}`,
      fetchFn,
      deadlineMs: budget.deadlineMs,
    });
    catalog = wave.catalog;
  }

  const geminiKey = env.GEMINI_API_KEY || '';
  const cfAccountId = env.CF_ACCOUNT_ID || '';
  const cfApiToken = env.CF_API_TOKEN || '';

  if (!geminiKey && !(cfAccountId && cfApiToken)) {
    throw new Error('[poetry] Missing both GEMINI_API_KEY and CF_ACCOUNT_ID/CF_API_TOKEN.');
  }

  const artAssigner = createArtPoolAssigner(catalog, `${istInfo.dateStr}_${istInfo.istHhmm}_poetry`);
  const summaries = [];

  for (const lang of Object.keys(args.targetCounts)) {
    if (budget.isExpired()) {
      budget.logStopOnce();
      break;
    }
    const targetCount = args.targetCounts[lang];
    const { hashSet, recentOpenings } = await loadHashHistory(repoRoot, lang, 'shayari');
    const { items: existingItems } = await loadExistingShardItems(repoRoot, lang, 'shayari');
    const seenKeys = new Set();
    const avoidOpenings = [...recentOpenings];
    for (const ex of existingItems) {
      const t = ex.text || '';
      const k = normalizeTextKey(t);
      if (k) seenKeys.add(k);
      if (avoidOpenings.length < 40 && t) avoidOpenings.push(t.replace(/\s+/g, ' ').split(' ').slice(0, 6).join(' '));
    }

    // Pull unseen verified classics matching this language (capped at 15% of run so fresh poetic generation leads)
    const maxClassics = Math.min(12, Math.max(1, Math.floor(targetCount * 0.15)));
    const classicCandidates = [];
    for (const classic of CLASSIC_POETRY_BANK) {
      if (classicCandidates.length >= maxClassics) break;
      if (classic.languageCode !== lang) continue;
      const k = normalizeTextKey(classic.text);
      if (!k || seenKeys.has(k) || hashSet.has(hashText(classic.text))) continue;
      const normalized = validateAndNormalizePoetry(classic, {
        lang,
        artAssigner,
        publishDate: istInfo.dateStr,
      });
      if (!normalized) continue;
      seenKeys.add(k);
      hashSet.add(hashText(normalized.text));
      classicCandidates.push(normalized);
    }

    const llmNeed = Math.max(0, targetCount - classicCandidates.length);
    const chunkSizes = buildChunkSizes(llmNeed, DEFAULT_LLM_CHUNK_SIZE);

    const rawChunks = await runWithConcurrency(
      chunkSizes,
      DEFAULT_LLM_CONCURRENCY,
      async (batchSize, idx) => {
        const prompt = buildPoetryChunkPrompt({
          lang,
          targetCount: batchSize,
          chunkIdx: idx,
          avoidOpenings,
        });
        try {
          const { model, parsed } = await callRotatingLlmJson({
            geminiKey,
            cfAccountId,
            cfApiToken,
            prompt,
            label: `poetry_${lang}_c${idx + 1}`,
            rotateIndex: idx,
            fetchFn,
            timeoutMs: DEFAULT_LLM_TIMEOUT_MS,
            retryDelaysMs,
            deadlineMs: budget.deadlineMs,
          });
          const rawList = Array.isArray(parsed?.items) ? parsed.items : Array.isArray(parsed) ? parsed : [];
          console.log(`[poetry:${lang}] Chunk ${idx + 1}/${chunkSizes.length} -> ${rawList.length} raw via ${model}`);
          return rawList;
        } catch (err) {
          console.warn(`[poetry:${lang}] Chunk ${idx + 1} failed: ${err.message}`);
          return [];
        }
      },
      {
        staggerMs: DEFAULT_LLM_STAGGER_MS,
        deadlineMs: budget.deadlineMs,
        onBudgetReached: () => budget.logStopOnce(),
      }
    );

    const generated = [...classicCandidates];
    for (const chunk of rawChunks) {
      if (!Array.isArray(chunk)) continue;
      for (const raw of chunk) {
        if (generated.length >= targetCount) break;
        const txt = String(raw?.text || '').trim();
        const k = normalizeTextKey(txt);
        if (!k || seenKeys.has(k) || hashSet.has(hashText(txt))) continue;
        const normalized = validateAndNormalizePoetry(raw, {
          lang,
          artAssigner,
          publishDate: istInfo.dateStr,
        });
        if (!normalized) continue;
        seenKeys.add(k);
        hashSet.add(hashText(normalized.text));
        generated.push(normalized);
      }
    }

    const interleaved = interleavePoetryByCategory(generated).slice(0, targetCount);
    let prevBg = existingItems[0]?.backgroundImageUrl || null;
    for (const item of interleaved) {
      if (item.backgroundImageUrl === prevBg) {
        const alt = artAssigner.nextUrl('shayari_mood');
        if (alt) item.backgroundImageUrl = alt;
      }
      prevBg = item.backgroundImageUrl;
    }

    const res = await prependRollingShardItems({
      repoRoot,
      lang,
      section: 'shayari',
      newItems: interleaved,
      requirePoolArt: true,
    });
    summaries.push(res);
    console.log(
      `[poetry:${lang}] Saved +${res.addedCount} (total=${res.totalItems}/${MAX_ITEMS_PER_BUCKET}, pages=${res.totalPages})`
    );
    if (budget.isExpired()) {
      budget.logStopOnce();
      break;
    }
  }

  stopTimer();
  return { summaries };
}

export async function runPoetrySelfTest() {
  console.log('[poetry:self-test] Running Poetry & Shayari Factory tests...');

  // 1. Validate CLASSIC_POETRY_BANK has zero ur/pa entries, zero Urdu script, zero forbidden visualCue words
  for (const entry of CLASSIC_POETRY_BANK) {
    if (!SUPPORTED_LANGUAGES.includes(entry.languageCode)) {
      throw new Error(`CLASSIC_POETRY_BANK contains unsupported language "${entry.languageCode}" (${entry.classicId})`);
    }
    if (hasUrduOrArabicScript(entry.text) || hasUrduOrArabicScript(entry.writerName)) {
      throw new Error(`CLASSIC_POETRY_BANK leaked Urdu/Arabic script in ${entry.classicId}`);
    }
    if (containsForbiddenTextObject(entry.visualCue || '')) {
      throw new Error(`CLASSIC_POETRY_BANK visualCue contains forbidden text object (${entry.classicId}): ${entry.visualCue}`);
    }
    const chk = validateItemLanguage(
      {
        id: entry.classicId,
        text: entry.text,
        writerName: entry.writerName,
        languageCode: entry.languageCode,
      },
      entry.languageCode,
      'shayari'
    );
    if (!chk.ok) {
      throw new Error(`CLASSIC_POETRY_BANK ${entry.classicId} failed lang_guard: ${chk.reason}`);
    }
  }

  // 2. Test LLM mocked generation + Urdu/English rejection in hi + clean shayari_mood art
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dinora-poetry-test-'));
  try {
    const moodDir = path.join(tmpRoot, 'media', 'art', 'shayari_mood');
    await fs.mkdir(moodDir, { recursive: true });
    for (let i = 1; i <= 4; i++) {
      await fs.writeFile(path.join(moodDir, `mood_${i}.jpg`), Buffer.alloc(6500, i));
    }

    const mockFetch = async () => ({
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
                        poetryCategory: 'ishq',
                        text: 'ख़ामोशी भी इज़हार बन जाती है,\nजब निगाहों से बात हो जाती है।',
                        writerName: 'आरव शर्मा',
                        visualCue: 'crimson rose on dark slate in twilight mist',
                      },
                      {
                        poetryCategory: 'tanhaai',
                        text: 'رات کے سناٹے میں تیری یاد آتی ہے،\nخاموشی دل کو بہت ستاتی ہے۔', // Urdu leak MUST be dropped!
                        writerName: 'अज्ञात',
                      },
                      {
                        poetryCategory: 'broken_heart',
                        text: 'Heartbreak teaches us silence when words no longer matter in life.', // English leak into hi MUST be dropped!
                        writerName: 'Sam',
                      },
                    ],
                  }),
                },
              ],
            },
          },
        ],
      }),
    });

    await runPoetryFactory({
      repoRoot: tmpRoot,
      argv: ['--lang=hi', '--count=2'],
      env: { GEMINI_API_KEY: 'dummy-test' },
      fetchFn: mockFetch,
      retryDelaysMs: [1],
    });

    const p1 = JSON.parse(await fs.readFile(path.join(tmpRoot, 'feeds', 'hi', 'shayari_p1.json'), 'utf8'));
    if (p1.items.length !== 2) {
      throw new Error(`Expected 2 clean hi shayari (1 classic + 1 generated, leaks dropped), got ${p1.items.length}`);
    }
    for (let i = 0; i < p1.items.length; i++) {
      const it = p1.items[i];
      const chk = validateItemLanguage(it, 'hi', 'shayari');
      if (!chk.ok) throw new Error(`Saved shayari failed lang_guard: ${chk.reason}`);
      if (!it.writerName) throw new Error('Shayari missing writerName');
      if (!it.backgroundImageUrl.startsWith(`${CDN_BASE}media/art/shayari_mood/`)) {
        throw new Error(`Invalid shayari backgroundImageUrl: ${it.backgroundImageUrl}`);
      }
      if ('musicBedUrl' in it || 'voiceScriptTemplate' in it || 'videoUrl' in it || 'audioTracks' in it) {
        throw new Error('Shayari item leaked disallowed audio/video field');
      }
      if (i > 0 && it.backgroundImageUrl === p1.items[i - 1].backgroundImageUrl) {
        throw new Error('Adjacent shayari items shared backgroundImageUrl');
      }
    }
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }

  console.log('[poetry:self-test] PASSED all checks.');
  return { ok: true, classicCount: CLASSIC_POETRY_BANK.length };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runPoetryFactory().catch((err) => {
    console.error('[poetry] Fatal error:', err);
    process.exit(1);
  });
}
