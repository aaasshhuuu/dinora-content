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
  FALLBACK_GEMINI_MODELS,
  GEMINI_MODELS,
  callRotatingLlmJson,
  createBudgetGuard,
  diffDays,
  fetchLiveIndiaHeadlines,
  getIstDateInfo,
  hashText,
  isPlayStoreSafe,
  normalizeTextKey,
  readJsonSafe,
  resolveGeminiModels,
  runWithConcurrency,
  startTimer,
} from './lib/shared_utils.mjs';
import {
  MAX_ITEMS_PER_BUCKET,
  loadExistingShardItems,
  loadHashHistory,
  prependRollingShardItems,
} from './lib/shard_store.mjs';

export const QUOTE_PILLARS = [
  {
    pillar: 'billionaire_mindset',
    category: 'billionaire',
    pool: 'billionaire',
    focus: 'High-conviction wealth mindset, capital allocation patience, compound focus, execution discipline, and quiet asymmetric leverage.',
  },
  {
    pillar: 'legends_biography',
    category: 'biography',
    pool: 'biography',
    focus: 'Authentic biographical life-lessons, turning points, and principles of great icons (Chanakya, Swami Vivekananda, APJ Abdul Kalam, Ratan Tata, Dhirubhai Ambani, Sardar Patel, Bhagat Singh, Rabindranath Tagore, C.V. Raman, Homi Bhabha, Vikram Sarabhai, Chhatrapati Shivaji Maharaj, Maharana Pratap, Rani Lakshmibai, Kabir Das, Tulsidas, Kalpana Chawla, Albert Einstein, Nikola Tesla, Leonardo da Vinci, Marie Curie, Marcus Aurelius, Seneca, Steve Jobs, Nelson Mandela, Confucius, Abraham Lincoln, Maya Angelou, Bruce Lee). Include accurate persona name in "author".',
  },
  {
    pillar: 'life_reality',
    category: 'reality',
    pool: 'reality',
    focus: 'Unfiltered life reality: quiet boundaries, protecting peace, outgrowing fake circles, carrying responsibility silently, resilience in hardship, and valuing time.',
  },
  {
    pillar: 'bhakti_daily',
    category: 'bhakti',
    pool: 'shloka_sacred',
    focus: 'Deep everyday devotion, Karma Yoga without anxiety, inner surrender, quiet faith, temple calm, and strength from Dharma.',
  },
  {
    pillar: 'morning_festival',
    category: 'morning',
    pool: 'morning_nature',
    focus: 'Crisp dawn mindset, morning clarity, sunrise gratitude, peaceful new beginnings, and auspicious seasonal/festival warmth when an active festival applies.',
  },
];

const LANGUAGE_DIRECTIVES = {
  hi: 'Natural, dignified conversational HINDI in pure Devanagari script ONLY (NO Urdu/Arabic characters like की/ہ/य़ never in Arabic block, NO Hinglish, <10% English letters, NO awkward machine translation). Author names MUST be written in Devanagari.',
  gu: 'Natural, refined GUJARATI in pure Gujarati script (\u0A80-\u0AFF) ONLY (ZERO Devanagari characters, ZERO Urdu script, <10% English). Author names MUST be written in Gujarati.',
  mr: 'Natural, authentic MARATHI in pure Devanagari script using true Marathi grammar ("आहे", "तुम्ही", "असे", "करा", ZERO Hindi-only verbs unless standard, ZERO Urdu script, <10% English). Author names MUST be written in Devanagari.',
  en_in: 'Sharp, grounded INDIAN ENGLISH tailored to Indian readers, entrepreneurs, builders, and thinkers; Latin script ONLY.',
  en_global: 'Crisp, timeless GLOBAL ENGLISH editorial style for international readers; Latin script ONLY.',
};

export function interleaveByPillar(items) {
  const buckets = new Map(QUOTE_PILLARS.map((p) => [p.pillar, []]));
  const extras = [];
  for (const item of items) {
    if (buckets.has(item.pillar)) buckets.get(item.pillar).push(item);
    else extras.push(item);
  }
  const out = [];
  let added = true;
  let idx = 0;
  while (added) {
    added = false;
    for (const def of QUOTE_PILLARS) {
      const list = buckets.get(def.pillar);
      if (idx < list.length) {
        out.push(list[idx]);
        added = true;
      }
    }
    idx += 1;
  }
  out.push(...extras);
  return out;
}

export async function getActiveFestivals(repoRoot, dateStr, lang) {
  const calendar = await readJsonSafe(path.join(repoRoot, 'scripts', 'festivals_calendar.json'), []);
  if (!Array.isArray(calendar)) return [];
  return calendar.filter((fest) => {
    if (!fest?.date || !fest?.name) return false;
    const langs = Array.isArray(fest.languages) ? fest.languages : SUPPORTED_LANGUAGES;
    if (!langs.includes(lang)) return false;
    const daysAhead = diffDays(dateStr, fest.date);
    const lead = Number.isFinite(Number(fest.leadDays)) ? Number(fest.leadDays) : 2;
    return daysAhead >= -1 && daysAhead <= lead;
  });
}

function resolvePillarDef(rawPillar, rawCategory) {
  const p = String(rawPillar || '').trim().toLowerCase();
  const c = String(rawCategory || '').trim().toLowerCase();
  return (
    QUOTE_PILLARS.find((d) => d.pillar === p || d.category === p) ||
    QUOTE_PILLARS.find((d) => d.category === c || d.pillar === c) ||
    QUOTE_PILLARS[2]
  );
}

function buildQuotesChunkPrompt({ lang, targetCount, chunkIdx, activeFestivals, headlines, avoidOpenings }) {
  const festNote =
    activeFestivals.length > 0
      ? `UPCOMING/ACTIVE FESTIVALS for ${lang}: ${activeFestivals.map((f) => `${f.name} (${f.date})`).join(', ')} — blend celebratory festival cards into "morning_festival".`
      : 'No urgent festival today — keep "morning_festival" focused on sunrise clarity, discipline, and morning peace.';
  const headlineNote =
    headlines.length > 0
      ? `Subtle cultural/macro mood hooks (do NOT quote news verbatim): ${headlines.slice(0, 5).join(' | ')}`
      : '';
  const avoidNote = avoidOpenings.length > 0 ? avoidOpenings.slice(0, 20).join(' | ') : 'none';

  const pillarList = QUOTE_PILLARS.map(
    (p, i) => `${i + 1}. "${p.pillar}" (category "${p.category}"): ${p.focus}`
  ).join('\n');

  return `Return strictly valid JSON (no markdown fences, no commentary): an object with key "items" containing an array of EXACTLY ${targetCount} crisp, original, publication-grade cards evenly distributed across these 5 pillars (~${Math.max(1, Math.floor(targetCount / 5))} items per pillar):
${pillarList}

TARGET LANGUAGE & STRICT UNICODE RULE (${lang}):
- ${LANGUAGE_DIRECTIVES[lang]}
- Drop/avoid ANY generic fluff ("dream big", "you can do it", "stay positive"). Every quote must hit hard in 14 to 42 words.
- ${festNote}
${headlineNote ? `- ${headlineNote}` : ''}
- NEVER include dates, timestamps, batch labels, placeholders, audio directions, or repeat these recent openings (chunk #${chunkIdx + 1}):
  ${avoidNote}

Schema per item:
{
  "pillar": "billionaire_mindset | legends_biography | life_reality | bhakti_daily | morning_festival",
  "text": "strict target-language quote or biographical insight...",
  "author": "localized persona/legend name or concise attribution...",
  "visualCue": "clean physical scene WITHOUT text, books, scrolls, signs, boards, logos, or speech bubbles"
}`;
}

export function validateAndNormalizeQuote(raw, { lang, artAssigner, publishDate, activeFestivalTags = [] }) {
  if (!raw || typeof raw !== 'object') return null;
  const def = resolvePillarDef(raw.pillar, raw.category);
  const text = String(raw.text || '').trim().replace(/\s+/g, ' ');
  if (text.length < 18 || text.length > 340) return null;
  if (hasUrduOrArabicScript(text) || hasDebugTimestampNoise(text)) return null;

  const fallbackAuthor =
    lang === 'gu' ? 'દિનોરા' : lang === 'hi' || lang === 'mr' ? 'दिनोरा' : 'Dinora';
  let author = String(raw.author || raw.attributedTo || '').trim() || fallbackAuthor;
  if (hasUrduOrArabicScript(author) || hasDebugTimestampNoise(author)) {
    author = fallbackAuthor;
  }

  // Validate sanitized visualCue doesn't cause issues elsewhere (art comes from verified pools)
  buildZeroTextFluxPrompt(raw.visualCue || '', def.pool, 0);

  const poolName =
    def.pillar === 'bhakti_daily' && Math.abs(hashText(text).charCodeAt(0)) % 4 === 0
      ? 'morning_nature'
      : def.pool;
  const backgroundImageUrl = artAssigner.nextUrl(poolName);
  if (!backgroundImageUrl) return null;

  const idHash = crypto.createHash('sha1').update(`${lang}|${def.pillar}|${normalizeTextKey(text)}`).digest('hex').slice(0, 10);
  const isFest = def.pillar === 'morning_festival' && activeFestivalTags.length > 0 && /festival|utsav|diwali|holi|christmas|new year|navratri|lohri|makar|pongal|eid|મકર|દિવાળી|હોળી|नया साल|संक्रांति|उत्सव|सण/i.test(text);

  const item = stripDisallowedLegacyFields({
    id: `quote_${lang}_${def.category}_${idHash}`,
    pillar: def.pillar,
    category: isFest ? 'festival' : def.category,
    text,
    author,
    languageCode: lang,
    backgroundImageUrl,
    mediaType: 'image',
    publishDate,
    tags: [isFest ? 'festival' : def.category, def.pillar, ...activeFestivalTags.slice(0, 2)],
  });

  if (!isPlayStoreSafe(`${item.text} ${item.author}`)) return null;
  const check = validateItemLanguage(item, lang, 'quotes');
  if (!check.ok) return null;
  return item;
}

export async function runQuotesFactory({
  repoRoot = DEFAULT_REPO_ROOT,
  argv = process.argv.slice(2),
  env = process.env,
  fetchFn = globalThis.fetch,
  retryDelaysMs,
} = {}) {
  const args = parseFactoryArgs(argv, 125);
  if (args.selfTest) {
    return runQuotesSelfTest();
  }

  const stopTimer = startTimer('quotes_factory');
  const budget = createBudgetGuard(env);
  const istInfo = getIstDateInfo();
  let catalog = await syncArtCatalog(repoRoot);

  if (args.artCount > 0 && env.CF_ACCOUNT_ID && env.CF_API_TOKEN && !budget.isExpired()) {
    const wave = await generateArtPoolWave({
      repoRoot,
      cfAccountId: env.CF_ACCOUNT_ID,
      cfApiToken: env.CF_API_TOKEN,
      targetPools: ['billionaire', 'biography', 'reality', 'shloka_sacred', 'morning_nature'],
      count: args.artCount,
      seedKey: `quotes_${istInfo.dateStr}_${istInfo.istSlot}`,
      fetchFn,
      deadlineMs: budget.deadlineMs,
    });
    catalog = wave.catalog;
  }

  const geminiKey = env.GEMINI_API_KEY || '';
  const cfAccountId = env.CF_ACCOUNT_ID || '';
  const cfApiToken = env.CF_API_TOKEN || '';

  if (!geminiKey && !(cfAccountId && cfApiToken)) {
    throw new Error('[quotes] Missing both GEMINI_API_KEY and CF_ACCOUNT_ID/CF_API_TOKEN.');
  }

  const headlines = budget.isExpired() ? [] : await fetchLiveIndiaHeadlines({ fetchFn, maxHeadlines: 12 }).catch(() => []);
  const artAssigner = createArtPoolAssigner(catalog, `${istInfo.dateStr}_${istInfo.istHhmm}_quotes`);

  const summaries = [];
  for (const lang of Object.keys(args.targetCounts)) {
    if (budget.isExpired()) {
      budget.logStopOnce();
      break;
    }
    const targetCount = args.targetCounts[lang];
    const { hashSet, recentOpenings } = await loadHashHistory(repoRoot, lang, 'quotes');
    const { items: existingItems } = await loadExistingShardItems(repoRoot, lang, 'quotes');
    const seenKeys = new Set();
    const avoidOpenings = [...recentOpenings];
    for (const ex of existingItems) {
      const t = ex.text || '';
      const k = normalizeTextKey(t);
      if (k) seenKeys.add(k);
      if (avoidOpenings.length < 40 && t) avoidOpenings.push(t.split(' ').slice(0, 6).join(' '));
    }

    const activeFests = await getActiveFestivals(repoRoot, istInfo.dateStr, lang);
    const activeFestTags = activeFests.flatMap((f) => (Array.isArray(f.tags) ? f.tags : []));

    const chunkSizes = buildChunkSizes(targetCount, DEFAULT_LLM_CHUNK_SIZE);

    const rawChunks = await runWithConcurrency(
      chunkSizes,
      DEFAULT_LLM_CONCURRENCY,
      async (batchSize, idx) => {
        const prompt = buildQuotesChunkPrompt({
          lang,
          targetCount: batchSize,
          chunkIdx: idx,
          activeFestivals: activeFests,
          headlines: idx === 0 ? headlines : [],
          avoidOpenings,
        });
        try {
          const { model, parsed } = await callRotatingLlmJson({
            geminiKey,
            cfAccountId,
            cfApiToken,
            prompt,
            label: `quotes_${lang}_c${idx + 1}`,
            rotateIndex: idx,
            fetchFn,
            timeoutMs: DEFAULT_LLM_TIMEOUT_MS,
            retryDelaysMs,
            deadlineMs: budget.deadlineMs,
          });
          const rawList = Array.isArray(parsed?.items) ? parsed.items : Array.isArray(parsed) ? parsed : [];
          console.log(`[quotes:${lang}] Chunk ${idx + 1}/${chunkSizes.length} -> ${rawList.length} raw via ${model}`);
          return rawList;
        } catch (err) {
          console.warn(`[quotes:${lang}] Chunk ${idx + 1} failed: ${err.message}`);
          return [];
        }
      },
      {
        staggerMs: DEFAULT_LLM_STAGGER_MS,
        deadlineMs: budget.deadlineMs,
        onBudgetReached: () => budget.logStopOnce(),
      }
    );

    const acceptedRaw = [];
    for (const chunk of rawChunks) {
      if (!Array.isArray(chunk)) continue;
      for (const raw of chunk) {
        const txt = String(raw?.text || '').trim();
        const k = normalizeTextKey(txt);
        if (!k || seenKeys.has(k) || hashSet.has(hashText(txt))) continue;
        const normalized = validateAndNormalizeQuote(raw, {
          lang,
          artAssigner,
          publishDate: istInfo.dateStr,
          activeFestivalTags: activeFestTags,
        });
        if (!normalized) continue;
        seenKeys.add(k);
        hashSet.add(hashText(normalized.text));
        acceptedRaw.push(normalized);
      }
    }

    // Re-interleave accepted items and re-assign background URLs cleanly on interleaved sequence
    // so adjacent items ALWAYS come from varied pillars AND NEVER repeat backgroundImageUrl.
    const interleaved = interleaveByPillar(acceptedRaw).slice(0, targetCount);
    let prevBg = existingItems[0]?.backgroundImageUrl || null;
    for (const item of interleaved) {
      if (item.backgroundImageUrl === prevBg) {
        const def = resolvePillarDef(item.pillar, item.category);
        let alt = artAssigner.nextUrl(def.pool);
        if (alt === prevBg) alt = artAssigner.nextUrl('reality');
        if (alt) item.backgroundImageUrl = alt;
      }
      prevBg = item.backgroundImageUrl;
    }

    const res = await prependRollingShardItems({
      repoRoot,
      lang,
      section: 'quotes',
      newItems: interleaved,
      requirePoolArt: true,
    });
    summaries.push(res);
    console.log(
      `[quotes:${lang}] Saved +${res.addedCount} (total=${res.totalItems}/${MAX_ITEMS_PER_BUCKET}, pages=${res.totalPages})`
    );
    if (budget.isExpired()) {
      budget.logStopOnce();
      break;
    }
  }

  stopTimer();
  return { summaries };
}

export async function runQuotesSelfTest() {
  console.log('[quotes:self-test] Running Quotes Factory tests...');

  // 1. Model chain & deprecated model guard
  if (FALLBACK_GEMINI_MODELS.join(',') !== 'gemini-3.5-flash-lite,gemini-3.6-flash,gemini-3.8-flash') {
    throw new Error(`Unexpected Gemini chain: ${FALLBACK_GEMINI_MODELS.join(',')}`);
  }
  const dep = `gemini-${'2.5'}-flash`;
  const resolved = resolveGeminiModels(dep);
  if (resolved.includes(dep)) {
    throw new Error('Deprecated Gemini model was not rejected');
  }

  // 2. Verify zero sampling params (temperature / top_p / top_k) sent on wire
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dinora-quotes-test-'));
  try {
    for (const pool of ['billionaire', 'biography', 'reality', 'shloka_sacred', 'morning_nature']) {
      const dir = path.join(tmpRoot, 'media', 'art', pool);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, `${pool}_1.jpg`), Buffer.alloc(6500, 1));
      await fs.writeFile(path.join(dir, `${pool}_2.jpg`), Buffer.alloc(6500, 2));
    }

    const seenModels = [];
    let seenAbortSignal = false;
    const mockFetch = async (url, opts) => {
      if (url.includes('trends.google.com') || url.includes('news.google.com')) {
        return { ok: true, status: 200, text: async () => '<rss><channel></channel></rss>' };
      }
      if (opts?.signal instanceof AbortSignal) seenAbortSignal = true;
      const bodyStr = String(opts?.body || '');
      if (/"temperature"|"topP"|"top_p"|"topK"|"top_k"/i.test(bodyStr)) {
        throw new Error(`Disallowed sampling parameter detected in LLM request: ${bodyStr}`);
      }
      seenModels.push(url);
      // Fail first Gemini attempts to verify 3.5 -> 3.6 -> 3.8 -> Cloudflare Llama 3.3 fallback!
      if (url.includes('generativelanguage.googleapis.com')) {
        return { ok: false, status: 429, headers: { get: () => null }, text: async () => 'quota exhausted' };
      }
      if (url.includes('@cf/meta/llama-3.3')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              response: JSON.stringify({
                items: [
                  {
                    pillar: 'billionaire_mindset',
                    text: 'सच्ची संपत्ति शोर मचाने से नहीं, वर्षों के शांत अनुशासन और सही निर्णय से बनती है।',
                    author: 'दिनोरा',
                    visualCue: 'dark obsidian desk overlooking glowing night skyline',
                  },
                  {
                    pillar: 'legends_biography',
                    text: 'रतन टाटा ने सिखाया कि व्यापार में लाभ से बड़ा मूल्य भरोसा और मानवीय संवेदना है।',
                    author: 'रतन टाटा',
                    visualCue: 'aged bronze lamp on dark stone plinth',
                  },
                  // Intentional leaks that lang_guard MUST drop before saving:
                  {
                    pillar: 'life_reality',
                    text: 'ज़िन्दगी की मोहब्बत کی راہ में सुकून खो जाता है।', // Urdu script leak!
                    author: 'दिनोरा',
                  },
                  {
                    pillar: 'life_reality',
                    text: 'When people show their true colors believe them immediately in life.', // English leak into hi!
                    author: 'Dinora',
                  },
                  {
                    pillar: 'morning_festival',
                    text: 'हर सुबह एक शांत अवसर है, Dinora (2026-12-23 12:00 IST batch) में चमकने का।', // Forbidden timestamp!
                    author: 'दिनोरा',
                  },
                ],
              }),
            },
          }),
        };
      }
      throw new Error(`Unexpected URL in mock: ${url}`);
    };

    await runQuotesFactory({
      repoRoot: tmpRoot,
      argv: ['--lang=hi', '--count=2'],
      env: {
        GEMINI_API_KEY: 'test-key',
        CF_ACCOUNT_ID: 'cf-acc',
        CF_API_TOKEN: 'cf-tok',
      },
      fetchFn: mockFetch,
      retryDelaysMs: [1, 1, 1],
    });

    if (!seenAbortSignal) {
      throw new Error('Expected AbortSignal.timeout to be passed on LLM fetch calls');
    }
    const g35Calls = seenModels.filter((u) => u.includes('gemini-3.5-flash-lite')).length;
    const g36Calls = seenModels.filter((u) => u.includes('gemini-3.6-flash')).length;
    const g38Calls = seenModels.filter((u) => u.includes('gemini-3.8-flash')).length;
    if (g35Calls !== 2 || g36Calls !== 2 || g38Calls !== 2) {
      throw new Error(`Expected max 1 retry (2 attempts) per Gemini model on 429, got 3.5=${g35Calls}, 3.6=${g36Calls}, 3.8=${g38Calls}`);
    }
    if (!seenModels.some((u) => u.includes('@cf/meta/llama-3.3'))) {
      throw new Error(`Fallback chain incomplete: ${seenModels.join(', ')}`);
    }

    const hiP1 = JSON.parse(await fs.readFile(path.join(tmpRoot, 'feeds', 'hi', 'quotes_p1.json'), 'utf8'));
    if (hiP1.items.length !== 2) {
      throw new Error(`Expected strictly 2 clean hi items (3 bad leaks dropped), got ${hiP1.items.length}`);
    }
    for (const item of hiP1.items) {
      const check = validateItemLanguage(item, 'hi', 'quotes');
      if (!check.ok) throw new Error(`Saved quote failed lang_guard: ${check.reason}`);
      if ('musicBedUrl' in item || 'voiceScriptTemplate' in item || 'videoUrl' in item || 'audioTracks' in item || 'batchKey' in item) {
        throw new Error('Saved quote leaked disallowed audio/debug field');
      }
      if (!item.backgroundImageUrl.startsWith(CDN_BASE)) {
        throw new Error(`Invalid backgroundImageUrl: ${item.backgroundImageUrl}`);
      }
    }
    if (hiP1.items[0].backgroundImageUrl === hiP1.items[1].backgroundImageUrl) {
      throw new Error('Adjacent quote cards shared identical backgroundImageUrl');
    }

    // 3. Verify soft wall-clock budget guard stops cleanly and saves items generated so far
    let budgetCalls = 0;
    const budgetTestResult = await runQuotesFactory({
      repoRoot: tmpRoot,
      argv: ['--lang=all', '--count=125'],
      env: {
        GEMINI_API_KEY: 'test-key',
        WAVE_DEADLINE_MS: String(Date.now() + 300),
      },
      fetchFn: async (url) => {
        if (url.includes('trends.google.com') || url.includes('news.google.com')) {
          return { ok: true, status: 200, text: async () => '<rss><channel></channel></rss>' };
        }
        budgetCalls += 1;
        await new Promise((r) => setTimeout(r, 320));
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
                            pillar: 'life_reality',
                            text: 'शांत मन से लिया गया हर निर्णय समय की कसौटी पर हमेशा खरा उतरता है।',
                            author: 'दिनोरा',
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
    const hiAfterBudget = JSON.parse(await fs.readFile(path.join(tmpRoot, 'feeds', 'hi', 'quotes_p1.json'), 'utf8'));
    if (
      budgetCalls < 1 ||
      budgetCalls > 2 ||
      budgetTestResult.summaries.length !== 1 ||
      !hiAfterBudget.items.some((it) => it.text.includes('शांत मन से लिया गया हर निर्णय'))
    ) {
      throw new Error(
        `Soft budget guard failed: calls=${budgetCalls}, summaries=${budgetTestResult.summaries.length}, hiCount=${hiAfterBudget.items.length}`,
      );
    }
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }

  console.log('[quotes:self-test] PASSED all checks.');
  return { ok: true, geminiModels: GEMINI_MODELS };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runQuotesFactory().catch((err) => {
    console.error('[quotes] Fatal error:', err);
    process.exit(1);
  });
}
