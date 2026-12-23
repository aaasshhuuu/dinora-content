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
import { DEFAULT_LLM_CHUNK_SIZE, buildChunkSizes, parseFactoryArgs } from './lib/cli_args.mjs';
import {
  SUPPORTED_LANGUAGES,
  hasDebugTimestampNoise,
  hasUrduOrArabicScript,
  stripDisallowedLegacyFields,
  validateItemLanguage,
} from './lib/lang_guard.mjs';
import {
  CDN_BASE,
  DEFAULT_LLM_CONCURRENCY,
  DEFAULT_LLM_STAGGER_MS,
  DEFAULT_LLM_TIMEOUT_MS,
  callRotatingLlmJson,
  createBudgetGuard,
  fetchLiveIndiaHeadlines,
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

export const DESI_REGIONAL_CATEGORIES = [
  'chintu_mintu',
  'pati_patni',
  'teacher_student',
  'doctor_patient',
  'dosti_yaari',
  'office_boss',
  'mummy_papa',
  'cricket_desi',
];

export const EN_IN_HUMOR_CATEGORIES = [
  'college_campus',
  'corporate_office',
  'cricket_fever',
  'traffic_commute',
  'indian_family',
];

export const EN_GLOBAL_HUMOR_CATEGORIES = [
  'dry_wit',
  'adulting_life',
  'work_tech_memes',
  'punchy_oneliners',
];

export function getHumorCategoriesForLang(lang) {
  if (lang === 'en_global') return EN_GLOBAL_HUMOR_CATEGORIES;
  if (lang === 'en_in') return EN_IN_HUMOR_CATEGORIES;
  return DESI_REGIONAL_CATEGORIES;
}

export function getArtPoolForHumorLang(lang) {
  return lang === 'en_global' ? 'global_meme_bg' : 'desi_joke_bg';
}

const LANGUAGE_HUMOR_RULES = {
  hi: 'Write genuinely funny, relatable Desi Chutkule & relatable Meme captions STRICTLY in natural colloquial HINDI using pure Devanagari script ONLY (चिंटू-मिंटू, पति-पत्नी, टीचर-स्टूडेंट, डॉक्टर-मरीज़, दोस्ती, ऑफिस बॉस, मम्मी-पापा, देसी क्रिकेट). ZERO Arabic/Urdu characters, <15% Latin characters, NEVER use English paragraphs or awkward Hinglish.',
  gu: 'Write hilarious, warm Gujarati Chutkula & Meme captions STRICTLY in pure Gujarati script (\u0A80-\u0AFF ONLY) with lively Gujarati humor (ચિન્ટુ-મિન્ટુ, પતિ-પત્ની, ટીચર-સ્ટુડન્ટ, ડૉક્ટર-દર્દી, દોસ્તી, ઓફિસ, મમ્મી-પપ્પા, ક્રિકેટ). ZERO Devanagari, ZERO Urdu script, <15% Latin.',
  mr: 'Write sharp, witty Marathi Vinod (विनोद) & Meme captions STRICTLY in pure Devanagari script with authentic Marathi expressions ("चिंटू-मिंटू", "नवरा-बायको", "शिक्षक-विद्यार्थी", "डॉक्टर-रुग्ण", "मैत्री", "ऑफिस बॉस", "आई-बाबा", "क्रिकेट"). ZERO Urdu script, <15% Latin.',
  en_in: 'Write sharp, instantly relatable Indian English comedy spanning college canteen/hostel life, IT corporate standups & appraisals, IPL/Indian cricket obsession, Bangalore/Mumbai traffic, and Indian parents. Latin script ONLY.',
  en_global: 'Write crisp global dry wit, relatable adulting pain, remote work / software & office humor, and razor-sharp one-liners. NO India-specific slang; universal appeal; Latin script ONLY.',
};

const CATEGORY_ALIASES = {
  chintu: 'chintu_mintu',
  mintu: 'chintu_mintu',
  kid: 'chintu_mintu',
  wife: 'pati_patni',
  husband: 'pati_patni',
  pati: 'pati_patni',
  couple: 'pati_patni',
  teacher: 'teacher_student',
  student: 'teacher_student',
  school: 'teacher_student',
  doctor: 'doctor_patient',
  patient: 'doctor_patient',
  friend: 'dosti_yaari',
  dost: 'dosti_yaari',
  yaari: 'dosti_yaari',
  office: 'office_boss',
  boss: 'office_boss',
  mummy: 'mummy_papa',
  papa: 'mummy_papa',
  mom: 'mummy_papa',
  cricket: 'cricket_desi',
  college: 'college_campus',
  campus: 'college_campus',
  corporate: 'corporate_office',
  traffic: 'traffic_commute',
  family: 'indian_family',
  dry: 'dry_wit',
  wit: 'dry_wit',
  adult: 'adulting_life',
  tech: 'work_tech_memes',
  work: 'work_tech_memes',
  oneliner: 'punchy_oneliners',
};

function normalizeJokeCategory(rawCat, lang) {
  const validCats = getHumorCategoriesForLang(lang);
  const c = String(rawCat || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (validCats.includes(c)) return c;
  for (const [alias, target] of Object.entries(CATEGORY_ALIASES)) {
    if (c.includes(alias) && validCats.includes(target)) return target;
  }
  if (lang === 'en_in' && c.includes('cricket')) return 'cricket_fever';
  if (lang === 'en_in' && c.includes('office')) return 'corporate_office';
  if (lang === 'en_global' && c.includes('office')) return 'work_tech_memes';
  return validCats[0];
}

export function interleaveHumorByCategory(items) {
  const buckets = new Map();
  for (const it of items) {
    if (!buckets.has(it.jokeCategory)) buckets.set(it.jokeCategory, []);
    buckets.get(it.jokeCategory).push(it);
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

function buildHumorChunkPrompt({ lang, targetCount, chunkIdx, headlines, avoidOpenings }) {
  const categories = getHumorCategoriesForLang(lang);
  const poolHint =
    lang === 'en_global'
      ? 'global cartoon reaction scenes (cat, dog, raccoon, sloth, owl, office desk)'
      : 'expressive Desi cartoon characters (uncle, auto driver, chai lover, office worker, friends on couch)';
  const safeTrendHooks = headlines
    .filter((h) => !/death|murder|crash|war|killed|attack|arrest|suicide|scam|flood|tragedy/i.test(h))
    .slice(0, 4);
  const trendNote =
    safeTrendHooks.length > 0 && lang !== 'en_global'
      ? `Lighthearted seasonal/sports/lifestyle buzz (optional inspiration): ${safeTrendHooks.join(' | ')}`
      : '';
  const avoidNote = avoidOpenings.length > 0 ? avoidOpenings.slice(0, 18).join(' | ') : 'none';

  return `Return strictly valid JSON (no markdown fences, no commentary): an object with key "items" containing an array of EXACTLY ${targetCount} crisp, genuinely funny visual jokes and relatable memes evenly spread across these categories: ${categories.join(', ')}.

STRICT LANGUAGE, HUMOR & CARD RULES (${lang}):
1. ${LANGUAGE_HUMOR_RULES[lang]}
2. Mix roughly 50% "joke" (concise dialogue or setup + crisp punchline in "setup" and "punchline") and 50% "meme" (punchy situational top caption in "topCaption" + relatable bottom reaction line in "punchline").
3. Clean Play Store family-safe comedy ONLY (no profanity, no slurs, no hate speech, no dark tragedies, no political attacks).
4. NEVER output any batch timestamps, debug headers, timezone batch tags, or audio metadata.
5. Do NOT reuse stale overused jokes or repeat these recent openings (chunk #${chunkIdx + 1}):
   ${avoidNote}
${trendNote ? `6. ${trendNote}\n` : ''}
Schema per item:
{
  "jokeCategory": "one of [${categories.join(', ')}]",
  "format": "joke | meme",
  "setup": "for joke: setup/dialogue line; for meme: situation line",
  "punchline": "sharp comedic payoff line",
  "topCaption": "for meme: relatable header caption (optional for joke)",
  "visualCue": "clean visual ${poolHint} WITHOUT speech bubbles, signage, words, or watermarks"
}`;
}

export function validateAndNormalizeHumorItem(raw, { lang, artAssigner, publishDate }) {
  if (!raw || typeof raw !== 'object') return null;

  const jokeCategory = normalizeJokeCategory(raw.jokeCategory || raw.category, lang);
  const format = String(raw.format || '').trim().toLowerCase() === 'meme' ? 'meme' : 'joke';

  const setup = String(raw.setup || raw.question || '').trim().replace(/\r\n/g, '\n');
  const punchline = String(raw.punchline || raw.answer || raw.bottomCaption || '').trim().replace(/\r\n/g, '\n');
  const topCaption = String(raw.topCaption || setup || '').trim().replace(/\r\n/g, '\n');

  let combinedText = String(raw.text || '').trim();
  if (!combinedText) {
    if (format === 'joke' && setup && punchline) {
      combinedText = `${setup}\n${punchline}`;
    } else if (topCaption && punchline && topCaption !== punchline) {
      combinedText = `${topCaption}\n${punchline}`;
    } else {
      combinedText = punchline || topCaption || setup;
    }
  }

  if (combinedText.length < 18 || combinedText.length > 480) return null;
  if (format === 'joke' && (!setup || !punchline)) return null;
  if (hasDebugTimestampNoise(combinedText) || hasDebugTimestampNoise(setup) || hasDebugTimestampNoise(punchline) || hasDebugTimestampNoise(topCaption)) {
    return null;
  }
  if (hasUrduOrArabicScript(combinedText) || hasUrduOrArabicScript(setup) || hasUrduOrArabicScript(punchline) || hasUrduOrArabicScript(topCaption)) {
    return null;
  }

  const artPool = getArtPoolForHumorLang(lang);
  buildZeroTextFluxPrompt(raw.visualCue || '', artPool, 0);
  const backgroundImageUrl = artAssigner.nextUrl(artPool);
  if (!backgroundImageUrl) return null;

  const idHash = crypto.createHash('sha1').update(`${lang}|${jokeCategory}|${normalizeTextKey(combinedText)}`).digest('hex').slice(0, 10);

  const item = stripDisallowedLegacyFields({
    id: `${format}_${lang}_${jokeCategory}_${idHash}`,
    format,
    jokeCategory,
    category: jokeCategory,
    text: combinedText,
    ...(setup ? { setup } : {}),
    ...(punchline ? { punchline } : {}),
    ...(format === 'meme' && topCaption ? { topCaption } : {}),
    languageCode: lang,
    mediaType: 'image',
    imageUrl: backgroundImageUrl,
    backgroundImageUrl,
    publishDate,
    tags: [jokeCategory, format, lang === 'en_global' ? 'global_humor' : 'desi_humor'],
  });

  if (!isPlayStoreSafe(`${item.text} ${item.setup || ''} ${item.punchline || ''} ${item.topCaption || ''}`)) {
    return null;
  }
  const check = validateItemLanguage(item, lang, 'jokes_memes');
  if (!check.ok) return null;
  return item;
}

export async function runJokesMemesFactory({
  repoRoot = DEFAULT_REPO_ROOT,
  argv = process.argv.slice(2),
  env = process.env,
  fetchFn = globalThis.fetch,
  retryDelaysMs,
} = {}) {
  const args = parseFactoryArgs(argv, 125);
  if (args.selfTest) {
    return runJokesMemesSelfTest();
  }

  const stopTimer = startTimer('jokes_memes_factory');
  const budget = createBudgetGuard(env);
  const istInfo = getIstDateInfo();
  let catalog = await syncArtCatalog(repoRoot);

  if (args.artCount > 0 && env.CF_ACCOUNT_ID && env.CF_API_TOKEN && !budget.isExpired()) {
    const wave = await generateArtPoolWave({
      repoRoot,
      cfAccountId: env.CF_ACCOUNT_ID,
      cfApiToken: env.CF_API_TOKEN,
      targetPools: ['desi_joke_bg', 'global_meme_bg'],
      count: args.artCount,
      seedKey: `humor_${istInfo.dateStr}_${istInfo.istSlot}`,
      fetchFn,
      deadlineMs: budget.deadlineMs,
    });
    catalog = wave.catalog;
  }

  const geminiKey = env.GEMINI_API_KEY || '';
  const cfAccountId = env.CF_ACCOUNT_ID || '';
  const cfApiToken = env.CF_API_TOKEN || '';

  if (!geminiKey && !(cfAccountId && cfApiToken)) {
    throw new Error('[jokes_memes] Missing both GEMINI_API_KEY and CF_ACCOUNT_ID/CF_API_TOKEN.');
  }

  const headlines = budget.isExpired() ? [] : await fetchLiveIndiaHeadlines({ fetchFn, maxHeadlines: 10 }).catch(() => []);
  const artAssigner = createArtPoolAssigner(catalog, `${istInfo.dateStr}_${istInfo.istHhmm}_humor`);
  const summaries = [];

  for (const lang of Object.keys(args.targetCounts)) {
    if (budget.isExpired()) {
      budget.logStopOnce();
      break;
    }
    const targetCount = args.targetCounts[lang];
    const { hashSet, recentOpenings } = await loadHashHistory(repoRoot, lang, 'jokes_memes');
    const { items: existingItems } = await loadExistingShardItems(repoRoot, lang, 'jokes_memes');
    const seenKeys = new Set();
    const avoidOpenings = [...recentOpenings];
    for (const ex of existingItems) {
      const t = ex.setup && ex.punchline ? `${ex.setup}\n${ex.punchline}` : ex.topCaption || ex.text || '';
      const k = normalizeTextKey(t);
      if (k) seenKeys.add(k);
      if (avoidOpenings.length < 40 && t) avoidOpenings.push(t.replace(/\s+/g, ' ').split(' ').slice(0, 6).join(' '));
    }

    const chunkSizes = buildChunkSizes(targetCount, DEFAULT_LLM_CHUNK_SIZE);

    const rawChunks = await runWithConcurrency(
      chunkSizes,
      DEFAULT_LLM_CONCURRENCY,
      async (batchSize, idx) => {
        const prompt = buildHumorChunkPrompt({
          lang,
          targetCount: batchSize,
          chunkIdx: idx,
          headlines: idx === 0 ? headlines : [],
          avoidOpenings,
        });
        try {
          const { model, parsed } = await callRotatingLlmJson({
            geminiKey,
            cfAccountId,
            cfApiToken,
            prompt,
            label: `jokes_memes_${lang}_c${idx + 1}`,
            rotateIndex: idx,
            fetchFn,
            timeoutMs: DEFAULT_LLM_TIMEOUT_MS,
            retryDelaysMs,
            deadlineMs: budget.deadlineMs,
          });
          const rawList = Array.isArray(parsed?.items) ? parsed.items : Array.isArray(parsed) ? parsed : [];
          console.log(`[jokes_memes:${lang}] Chunk ${idx + 1}/${chunkSizes.length} -> ${rawList.length} raw via ${model}`);
          return rawList;
        } catch (err) {
          console.warn(`[jokes_memes:${lang}] Chunk ${idx + 1} failed: ${err.message}`);
          return [];
        }
      },
      {
        staggerMs: DEFAULT_LLM_STAGGER_MS,
        deadlineMs: budget.deadlineMs,
        onBudgetReached: () => budget.logStopOnce(),
      }
    );

    const accepted = [];
    for (const chunk of rawChunks) {
      if (!Array.isArray(chunk)) continue;
      for (const raw of chunk) {
        if (accepted.length >= targetCount) break;
        const normalized = validateAndNormalizeHumorItem(raw, {
          lang,
          artAssigner,
          publishDate: istInfo.dateStr,
        });
        if (!normalized) continue;
        const dedupSrc =
          normalized.format === 'joke' && normalized.setup && normalized.punchline
            ? `${normalized.setup}\n${normalized.punchline}`
            : normalized.topCaption || normalized.text;
        const k = normalizeTextKey(dedupSrc);
        if (!k || seenKeys.has(k) || hashSet.has(hashText(dedupSrc))) continue;
        seenKeys.add(k);
        hashSet.add(hashText(dedupSrc));
        accepted.push(normalized);
      }
    }

    const interleaved = interleaveHumorByCategory(accepted).slice(0, targetCount);
    const poolName = getArtPoolForHumorLang(lang);
    let prevBg = existingItems[0]?.backgroundImageUrl || null;
    for (const item of interleaved) {
      if (item.backgroundImageUrl === prevBg) {
        const alt = artAssigner.nextUrl(poolName);
        if (alt) {
          item.backgroundImageUrl = alt;
          item.imageUrl = alt;
        }
      }
      prevBg = item.backgroundImageUrl;
    }

    const res = await prependRollingShardItems({
      repoRoot,
      lang,
      section: 'jokes_memes',
      newItems: interleaved,
      requirePoolArt: true,
    });
    summaries.push(res);
    console.log(
      `[jokes_memes:${lang}] Saved +${res.addedCount} (total=${res.totalItems}/${MAX_ITEMS_PER_BUCKET}, pages=${res.totalPages})`
    );
    if (budget.isExpired()) {
      budget.logStopOnce();
      break;
    }
  }

  stopTimer();
  return { summaries };
}

export async function runJokesMemesSelfTest() {
  console.log('[jokes_memes:self-test] Running Desi & Global Visual Jokes/Memes tests...');

  if (DESI_REGIONAL_CATEGORIES.length !== 8) {
    throw new Error(`Expected 8 Desi regional categories, got ${DESI_REGIONAL_CATEGORIES.length}`);
  }
  for (const lang of SUPPORTED_LANGUAGES) {
    const cats = getHumorCategoriesForLang(lang);
    if (!cats || cats.length < 4) throw new Error(`Missing humor categories for ${lang}`);
  }

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dinora-jokes-test-'));
  try {
    for (const pool of ['desi_joke_bg', 'global_meme_bg']) {
      const dir = path.join(tmpRoot, 'media', 'art', pool);
      await fs.mkdir(dir, { recursive: true });
      for (let i = 1; i <= 4; i++) {
        await fs.writeFile(path.join(dir, `${pool}_${i}.jpg`), Buffer.alloc(6500, i));
      }
    }

    const hiMockResponse = {
      items: [
        {
          jokeCategory: 'chintu_mintu',
          format: 'joke',
          setup: 'टीचर: चिंटू बताओ, बिजली कहाँ से आती है?',
          punchline: 'चिंटू: सर मामा के घर से! जब भी जाती है पापा कहते हैं — फिर काट दी सालों ने!',
          visualCue: 'expressive cartoon Indian boy grinning beside sofa',
        },
        {
          jokeCategory: 'office_boss',
          format: 'meme',
          topCaption: 'जब शुक्रवार शाम 5:58 पर बॉस कहे — एक छोटी सी मीटिंग करनी है',
          punchline: 'अंदर की आत्मा: अब सप्ताहांत का क्या होगा!',
          visualCue: 'expressive cartoon tired office worker holding giant chai cup',
        },
        // Forbidden timestamp batch leak MUST be rejected:
        {
          jokeCategory: 'cricket_desi',
          format: 'meme',
          topCaption: 'Dinora (2026-12-23 12:00 IST batch) में मैच देखने का मजा',
          punchline: 'भारत जीतेगा भाई!',
        },
        // English leak in hi MUST be rejected:
        {
          jokeCategory: 'pati_patni',
          format: 'joke',
          setup: 'Husband asks wife why are you packing bags right now?',
          punchline: 'Wife says I am going to my parents home for the whole week!',
        },
      ],
    };

    const enGlobalMockResponse = {
      items: [
        {
          jokeCategory: 'work_tech_memes',
          format: 'meme',
          topCaption: 'Client: Can we make one tiny change before launch tonight?',
          punchline: 'Me opening the database schema with a cold coffee and silent tears.',
          visualCue: 'cartoon orange tabby cat in dark glasses at wooden desk',
        },
        {
          jokeCategory: 'dry_wit',
          format: 'joke',
          setup: 'I put my phone in airplane mode during a rough Monday.',
          punchline: 'Disappointed it did not fly me out of my inbox.',
          visualCue: 'cartoon sleepy sloth sipping coffee',
        },
      ],
    };

    await runJokesMemesFactory({
      repoRoot: tmpRoot,
      argv: ['--lang=hi', '--count=2'],
      env: { GEMINI_API_KEY: 'test-key' },
      fetchFn: async (url) => {
        if (url.includes('trends.google.com') || url.includes('news.google.com')) {
          return { ok: true, status: 200, text: async () => '<rss><channel></channel></rss>' };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify(hiMockResponse) }] } }],
          }),
        };
      },
      retryDelaysMs: [1],
    });

    await runJokesMemesFactory({
      repoRoot: tmpRoot,
      argv: ['--lang=en_global', '--count=2'],
      env: { GEMINI_API_KEY: 'test-key' },
      fetchFn: async (url) => {
        if (url.includes('trends.google.com') || url.includes('news.google.com')) {
          return { ok: true, status: 200, text: async () => '<rss><channel></channel></rss>' };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify(enGlobalMockResponse) }] } }],
          }),
        };
      },
      retryDelaysMs: [1],
    });

    const hiP1 = JSON.parse(await fs.readFile(path.join(tmpRoot, 'feeds', 'hi', 'jokes_memes_p1.json'), 'utf8'));
    if (hiP1.items.length !== 2) {
      throw new Error(`Expected 2 clean hi jokes/memes (timestamp & English leaks dropped), got ${hiP1.items.length}`);
    }
    for (let i = 0; i < hiP1.items.length; i++) {
      const it = hiP1.items[i];
      if (!it.backgroundImageUrl.startsWith(`${CDN_BASE}media/art/desi_joke_bg/`)) {
        throw new Error(`Expected desi_joke_bg for hi, got ${it.backgroundImageUrl}`);
      }
      if (it.imageUrl !== it.backgroundImageUrl || it.mediaType !== 'image') {
        throw new Error('Every joke/meme MUST be rendered as an image-backed card');
      }
      if ('batchKey' in it || 'musicBedUrl' in it || 'voiceScriptTemplate' in it || 'videoUrl' in it) {
        throw new Error('Joke/meme leaked disallowed batch/audio/video field');
      }
      if (i > 0 && it.backgroundImageUrl === hiP1.items[i - 1].backgroundImageUrl) {
        throw new Error('Adjacent hi humor cards repeated backgroundImageUrl');
      }
    }

    const globalP1 = JSON.parse(await fs.readFile(path.join(tmpRoot, 'feeds', 'en_global', 'jokes_memes_p1.json'), 'utf8'));
    if (globalP1.items.length !== 2) {
      throw new Error(`Expected 2 clean en_global items, got ${globalP1.items.length}`);
    }
    for (const it of globalP1.items) {
      if (!it.backgroundImageUrl.startsWith(`${CDN_BASE}media/art/global_meme_bg/`)) {
        throw new Error(`Expected global_meme_bg for en_global, got ${it.backgroundImageUrl}`);
      }
    }
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }

  console.log('[jokes_memes:self-test] PASSED all checks.');
  return { ok: true };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runJokesMemesFactory().catch((err) => {
    console.error('[jokes_memes] Fatal error:', err);
    process.exit(1);
  });
}
