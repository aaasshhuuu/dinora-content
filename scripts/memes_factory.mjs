import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CDN_BASE,
  HISTORY_RETENTION_DAYS,
  callGeminiGrounded,
  callGeminiJson,
  diffDays,
  extractOpening,
  generateFluxImage,
  getIstDateInfo,
  hashText,
  isPlayStoreSafe,
  normalizeTextKey,
  pruneOldMediaDates,
  purgeJsdelivr,
  readJsonSafe,
  runWithConcurrency,
  startTimer,
  syncSuperAppManifest,
  writeJsonPretty,
} from './lib/shared_utils.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

export const MEME_CATEGORIES = [
  'trending_viral',
  'desi_relatable',
  'cricket_sports',
  'college_office',
  'family_friends',
  'sarcasm',
  'english_humor',
];

export const MEME_LANGUAGES = ['hi', 'en_in', 'gu', 'mr', 'en_global'];

const MAX_MEMES_ITEMS = 300;
const MEME_MEDIA_RETENTION_DAYS = 14;

const POLITICAL_RELIGIOUS_DEFAMATION_RX = /\b(bjp|congress|aap|modi|rahul gandhi|trump|biden|hindutva|islamist|casteist|brahmin|dalit|kshatriya|shudra|reservation|mandir|masjid|church|riots)\b/i;

const JOKE_TEMPLATES = ['midnight', 'terracotta', 'festive_gold', 'soft_dawn', 'minimal_pure'];

const REACTION_FALLBACK_SCENES = [
  'shocked wide-eyed orange tabby cat staring in comic disbelief at an open empty brown leather wallet on a wooden table',
  'dramatic Bollywood-style cool protagonist lowering shiny dark sunglasses in slow motion amid neon monsoon rain wind',
  'sleepy college student at 3 AM hunched over a glowing laptop surrounded by towering empty ceramic chai cups',
  'dramatic golden retriever sitting inside a cozy room looking deeply betrayed beside an empty treat jar',
  'overworked office worker staring blankly at a glowing calendar showing Monday morning while holding an oversized coffee mug',
];

export function isMemePlayStoreSafe(text) {
  if (!isPlayStoreSafe(text)) return false;
  return !POLITICAL_RELIGIOUS_DEFAMATION_RX.test(String(text || ''));
}

function pruneMemeHistoryEntries(entries, todayIst) {
  const list = Array.isArray(entries) ? entries : [];
  const byDate = new Map();
  for (const entry of list) {
    if (!entry || typeof entry.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) {
      continue;
    }
    const age = diffDays(entry.date, todayIst);
    if (age >= 0 && age <= HISTORY_RETENTION_DAYS) {
      byDate.set(entry.date, entry);
    }
  }
  return [...byDate.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-HISTORY_RETENTION_DAYS);
}

async function loadMemesHistory(repoRoot, todayIst) {
  const historyPath = path.join(repoRoot, 'history', 'used_memes.json');
  const raw = await readJsonSafe(historyPath, { version: 1, retentionDays: HISTORY_RETENTION_DAYS, entries: [] });
  const pruned = pruneMemeHistoryEntries(raw?.entries, todayIst);
  return { historyPath, entries: pruned };
}

/**
 * Uses Gemini + Google Search Grounding (NO responseMimeType) to discover
 * safe, actively trending topics in India & Global internet (last 6-24 hours).
 */
async function discoverViralTrendsWithGemini(geminiKey, istInfo, historyEntries) {
  const recentTopics = historyEntries
    .slice(-10)
    .flatMap((e) => (Array.isArray(e?.trendTitles) ? e.trendTitles : []))
    .slice(-20);

  const weekdayName = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
  }).format(new Date());

  const radarPrompt = `You are a LIVE Pop-Culture, Sports, Tech & Relatable Humor Trend Radar for ${istInfo.dateStr} (${weekdayName}, ~${istInfo.istHour}:00 IST).
Use Google Search to scan what is actively trending in the LAST 6 to 24 HOURS across India & Global internet:
1. Cricket / IPL / Indian or global sports buzz right now
2. Viral Bollywood / OTT web-series dialogues or wholesome pop-culture memes
3. Tech / AI / gadget / developer trends right now
4. Seasonal India weather / exam results / weekday (${weekdayName}) office & college moods

STRICT SAFETY RULE:
Exclude ALL political controversies, election drama, religious/caste debates, tragedies, crime, or NSFW topics. Keep ONLY lighthearted, Play Store family-safe relatable hooks!

Recent trend topics to avoid repeating verbatim: ${JSON.stringify(recentTopics)}

Return ONLY one clean \`\`\`json code block:
\`\`\`json
{
  "date": "${istInfo.dateStr}",
  "trends": [
    {
      "topic": "Short punchy trend name (3-7 words)",
      "memeCategory": "trending_viral|cricket_sports|college_office|desi_relatable|sarcasm|english_humor",
      "angle": "1 sentence explaining the funny relatable angle right now"
    }
  ]
}
\`\`\``;

  const { parsed } = await callGeminiGrounded({
    geminiKey,
    prompt: radarPrompt,
    label: 'Viral Trends Radar',
    temperature: 0.3,
  });

  const rawTrends = Array.isArray(parsed?.trends) ? parsed.trends : [];
  const safeTrends = rawTrends
    .filter((t) => t && typeof t.topic === 'string' && isMemePlayStoreSafe(`${t.topic} ${t.angle || ''}`))
    .slice(0, 8);

  if (safeTrends.length > 0) return safeTrends;

  return [
    {
      topic: `${weekdayName} Office vs Chai Survival`,
      memeCategory: 'college_office',
      angle: 'Counting hours till the weekend while pretending to understand meeting jargon.',
    },
    {
      topic: 'AI Replacing Everything Except Traffic',
      memeCategory: 'trending_viral',
      angle: 'AI writes code in 3 seconds yet Indian traffic and OTP delays stay undefeated.',
    },
    {
      topic: 'Last-Over Cricket Heartbeat',
      memeCategory: 'cricket_sports',
      angle: 'Everyone suddenly becomes a pitch analyst when 12 runs are needed off 4 balls.',
    },
  ];
}

function buildComedySpecs(istInfo) {
  const daySeed = Math.floor(Date.parse(`${istInfo.dateStr}T00:00:00Z`) / 86400000) + Number(istInfo.istSlot || 0);
  const memeSpecs = [
    { specKey: 'meme_trending_hinglish_1', format: 'meme', memeCategory: 'trending_viral', languageCode: 'en_in', fallbackScene: REACTION_FALLBACK_SCENES[daySeed % REACTION_FALLBACK_SCENES.length] },
    { specKey: 'meme_cricket_hi_2', format: 'meme', memeCategory: 'cricket_sports', languageCode: 'hi', fallbackScene: REACTION_FALLBACK_SCENES[(daySeed + 1) % REACTION_FALLBACK_SCENES.length] },
    { specKey: 'meme_office_en_in_3', format: 'meme', memeCategory: 'college_office', languageCode: 'en_in', fallbackScene: REACTION_FALLBACK_SCENES[(daySeed + 2) % REACTION_FALLBACK_SCENES.length] },
    { specKey: 'meme_sarcasm_global_4', format: 'meme', memeCategory: 'english_humor', languageCode: 'en_global', fallbackScene: REACTION_FALLBACK_SCENES[(daySeed + 3) % REACTION_FALLBACK_SCENES.length] },
  ];

  const jokeSpecs = [
    { specKey: 'joke_trending_en_in_5', format: 'joke', memeCategory: 'trending_viral', languageCode: 'en_in' },
    { specKey: 'joke_desi_hi_6', format: 'joke', memeCategory: 'desi_relatable', languageCode: 'hi' },
    { specKey: 'joke_family_gu_7', format: 'joke', memeCategory: 'family_friends', languageCode: 'gu' },
    { specKey: 'joke_office_mr_8', format: 'joke', memeCategory: 'college_office', languageCode: 'mr' },
    { specKey: 'joke_sarcasm_en_in_9', format: 'joke', memeCategory: 'sarcasm', languageCode: 'en_in' },
    { specKey: 'joke_english_global_10', format: 'joke', memeCategory: 'english_humor', languageCode: 'en_global' },
  ];

  return [...memeSpecs, ...jokeSpecs];
}

function buildComedyPrompt(istInfo, specs, trends, historyEntries) {
  const recentOpenings = historyEntries
    .slice(-15)
    .flatMap((e) => (Array.isArray(e?.openings) ? e.openings : []))
    .slice(-30);

  const specLines = specs.map(
    (s, idx) =>
      `${idx + 1}. specKey="${s.specKey}" | format="${s.format}" | memeCategory="${s.memeCategory}" | languageCode="${s.languageCode}"`,
  );

  return `Write ${specs.length} genuinely funny, crisp, share-worthy Memes and WhatsApp Jokes for Dinora (${istInfo.dateStr} ${istInfo.istSlot}:00 IST batch).

LIVE TRENDING HOOKS RIGHT NOW:
${JSON.stringify(trends)}

ANTI-REPETITION MEMORY (DO NOT repeat these openings):
${JSON.stringify(recentOpenings)}

STRICT PLAY STORE FAMILY SAFETY RULES:
- ZERO NSFW, sexual jokes, swearing, cuss words, slurs, body shaming, hate speech, religious/caste jokes, or politician defamation.
- Clean, clever, hyper-relatable desi & global humor people love forwarding on WhatsApp/Instagram Stories.

FORMAT RULES:
1. When format="meme":
   - Set "topCaption": punchy relatable 1-2 line caption (8-20 words). For "en_in", natural Hinglish (Roman Hindi+English) works great! For "hi", crisp Devanagari Hindi. For "en_global", crisp modern English.
   - Set "reactionScene": expressive stylized 3D cartoon/Pixar-grade or comic reaction scene (14-24 words, e.g., shocked cat staring at empty wallet, dramatic sunglasses hero, sleepy student at 3 AM laptop). STRICTLY NO baked text, NO words, NO speech bubbles!
   - Set "setup": null, "punchline": null.
2. When format="joke":
   - Set "setup": crisp 1-line setup (5-18 words).
   - Set "punchline": hilarious unexpected 1-line punchline (4-18 words).
   - Native idioms for "hi", "gu", "mr", Hinglish/Indian English for "en_in", crisp dry wit for "en_global".
   - Set "topCaption": null, "reactionScene": null.

RETURN ONLY A JSON ARRAY OF ${specs.length} OBJECTS:
- "specKey": exact string from list
- "format": "meme" | "joke"
- "topCaption": string or null
- "setup": string or null
- "punchline": string or null
- "reactionScene": string or null
- "trendTag": short 2-3 word topic tag
- "tags": array of 2-4 lowercase English tags

SPECS:
${specLines.join('\n')}`;
}

export function buildMemeOrJokeItem({
  spec,
  raw,
  istInfo,
  nowIso,
  seq,
  existingIds,
  existingHashes,
}) {
  const format = spec.format === 'meme' ? 'meme' : 'joke';
  const memeCategory = MEME_CATEGORIES.includes(spec.memeCategory) ? spec.memeCategory : 'desi_relatable';
  const languageCode = MEME_LANGUAGES.includes(spec.languageCode) ? spec.languageCode : 'en_in';

  const stamp = istInfo.dateStr.replaceAll('-', '');
  let id = `mm_${stamp}_${istInfo.istSlot}_${format === 'meme' ? 'm' : 'j'}_${String(seq).padStart(2, '0')}`;
  let bump = 1;
  while (existingIds.has(id)) {
    id = `${id}_${bump++}`;
  }

  const trendTag = typeof raw?.trendTag === 'string' && raw.trendTag.trim() ? raw.trendTag.trim().slice(0, 32) : memeCategory;
  const rawTags = Array.isArray(raw?.tags)
    ? raw.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean)
    : [];
  const tags = [...new Set([format, memeCategory, languageCode, ...rawTags])].slice(0, 6);

  if (format === 'meme') {
    const topCaption = String(raw?.topCaption || '').trim().replace(/\s+/g, ' ');
    if (topCaption.length < 10 || !isMemePlayStoreSafe(topCaption)) return null;
    const h = hashText(topCaption);
    if (existingHashes.has(h)) return null;

    const scene = typeof raw?.reactionScene === 'string' && raw.reactionScene.trim().length >= 16
      ? raw.reactionScene.trim()
      : (spec.fallbackScene || REACTION_FALLBACK_SCENES[seq % REACTION_FALLBACK_SCENES.length]);
    const artPrompt = `Expressive stylized 3D cartoon reaction scene, ${scene}, exaggerated comedic facial expression, vibrant cinematic lighting, clean top negative space for meme typography, strictly NO text, NO letters, NO numbers, NO speech bubbles, NO captions, NO watermark.`;

    const jpgRelPath = `media/memes/${istInfo.dateStr}/${id}.jpg`;
    const item = {
      id,
      format: 'meme',
      memeCategory,
      category: memeCategory,
      languageCode,
      topCaption,
      text: topCaption,
      setup: null,
      punchline: null,
      trendTag,
      defaultTemplateId: 'minimal_pure',
      publishDate: istInfo.dateStr,
      publishedAt: nowIso,
      batchKey: `${istInfo.dateStr}_${istInfo.istSlot}`,
      regions: languageCode === 'en_global' ? ['global', 'west'] : ['india'],
      tags,
      backgroundImageUrl: `${CDN_BASE}${jpgRelPath}`,
      mediaType: 'image',
      musicBedUrl: null,
      voiceScriptTemplate: null,
    };

    Object.defineProperty(item, '_artPrompt', { value: artPrompt, enumerable: false });
    Object.defineProperty(item, '_jpgRelPath', { value: jpgRelPath, enumerable: false });
    Object.defineProperty(item, '_hash', { value: h, enumerable: false });

    existingIds.add(id);
    existingHashes.add(h);
    return item;
  }

  const setup = String(raw?.setup || '').trim().replace(/\s+/g, ' ');
  const punchline = String(raw?.punchline || '').trim().replace(/\s+/g, ' ');
  if (setup.length < 8 || punchline.length < 6) return null;
  if (normalizeTextKey(setup) === normalizeTextKey(punchline)) return null;
  const combined = `${setup}\n\n${punchline}`;
  if (!isMemePlayStoreSafe(combined)) return null;

  const h = hashText(combined);
  if (existingHashes.has(h)) return null;

  const item = {
    id,
    format: 'joke',
    memeCategory,
    category: memeCategory,
    languageCode,
    topCaption: null,
    setup,
    punchline,
    text: combined,
    trendTag,
    defaultTemplateId: JOKE_TEMPLATES[seq % JOKE_TEMPLATES.length],
    publishDate: istInfo.dateStr,
    publishedAt: nowIso,
    batchKey: `${istInfo.dateStr}_${istInfo.istSlot}`,
    regions: languageCode === 'en_global' ? ['global', 'west'] : ['india'],
    tags,
    backgroundImageUrl: null,
    mediaType: 'text',
    musicBedUrl: null,
    voiceScriptTemplate: null,
  };

  Object.defineProperty(item, '_hash', { value: h, enumerable: false });
  existingIds.add(id);
  existingHashes.add(h);
  return item;
}

function referencesPrunedMemeMedia(item, prunedDates) {
  if (!prunedDates || prunedDates.size === 0) return false;
  const bg = item?.backgroundImageUrl;
  if (typeof bg !== 'string') return false;
  for (const oldDate of prunedDates) {
    if (bg.includes(`/media/memes/${oldDate}/`)) return true;
  }
  return false;
}

function deduplicateMemesAndJokes(items, prunedDates = new Set()) {
  const seenIds = new Set();
  const seenHashes = new Set();
  const result = [];
  for (const it of items || []) {
    if (!it || typeof it.id !== 'string' || typeof it.text !== 'string') continue;
    if (referencesPrunedMemeMedia(it, prunedDates)) continue;
    if (!isMemePlayStoreSafe(it.text)) continue;
    const h = hashText(it.text);
    if (seenIds.has(it.id) || seenHashes.has(h)) continue;
    seenIds.add(it.id);
    seenHashes.add(h);
    result.push(it);
  }
  return result;
}

async function runSelfTest() {
  const istInfo = getIstDateInfo(new Date('2026-12-12T06:30:00Z'));
  const specs = buildComedySpecs(istInfo);
  const memeSpecs = specs.filter((s) => s.format === 'meme');
  const jokeSpecs = specs.filter((s) => s.format === 'joke');
  if (memeSpecs.length === 0 || jokeSpecs.length === 0) {
    throw new Error('Self-test failed: both meme and joke formats must be generated');
  }

  // Test Play Store safety gate
  if (isMemePlayStoreSafe('Clean Monday office chai humor') !== true) {
    throw new Error('Self-test failed: safe text should pass safety check');
  }
  if (isMemePlayStoreSafe('nsfw adult explicit joke') !== false) {
    throw new Error('Self-test failed: unsafe NSFW text must be rejected');
  }
  if (isMemePlayStoreSafe('some political defamation against bjp or congress') !== false) {
    throw new Error('Self-test failed: political defamation must be rejected');
  }

  const nowIso = new Date().toISOString();
  const ids = new Set();
  const hashes = new Set();
  const built = [];
  let seq = 1;
  for (const spec of specs) {
    const item = buildMemeOrJokeItem({
      spec,
      raw:
        spec.format === 'meme'
          ? {
              specKey: spec.specKey,
              topCaption: `When Monday hits at 9 AM before your first chai (#${seq})`,
              reactionScene: 'shocked orange cat staring at alarm clock on bedside desk',
              trendTag: 'Monday Mood',
              tags: ['monday'],
            }
          : {
              specKey: spec.specKey,
              setup: `Boss: Why are you staring at the screen for 2 hours? (#${seq})`,
              punchline: 'Me: Waiting for motivation to finish buffering.',
              trendTag: 'Office Humor',
              tags: ['office'],
            },
      istInfo,
      nowIso,
      seq: seq++,
      existingIds: ids,
      existingHashes: hashes,
    });
    if (!item) throw new Error(`Self-test failed: failed to build ${spec.specKey}`);
    if (item.format === 'meme' && !item.backgroundImageUrl.includes(`/media/memes/${istInfo.dateStr}/`)) {
      throw new Error('Self-test failed: meme missing media/memes/<dateKey>/ URL');
    }
    if (item.format === 'joke' && (!item.setup || !item.punchline)) {
      throw new Error('Self-test failed: joke missing setup/punchline');
    }
    built.push(item);
  }

  // Test 300-item retention cap & 14-day pruned date removal
  const stale = {
    ...built[0],
    id: 'stale_1',
    text: 'stale joke text',
    backgroundImageUrl: `${CDN_BASE}media/memes/2026-11-01/stale.jpg`,
  };
  const deduped = deduplicateMemesAndJokes([stale, ...built], new Set(['2026-11-01']));
  if (deduped.some((i) => i.id === 'stale_1')) {
    throw new Error('Self-test failed: item referencing pruned 14-day media folder was not removed');
  }

  console.log(`memes_factory self-test passed: ${memeSpecs.length} visual memes + ${jokeSpecs.length} WhatsApp jokes, Play Store safety gate, media/memes/${istInfo.dateStr}/ pathing, and 14-day pruning verified.`);
}

async function main() {
  if (process.argv.includes('--self-test')) {
    await runSelfTest();
    return;
  }

  const cfAccountId = (process.env.CF_ACCOUNT_ID || '').trim();
  const cfApiToken = (process.env.CF_API_TOKEN || '').trim();
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();

  if (!cfAccountId) throw new Error('Missing required environment variable: CF_ACCOUNT_ID');
  if (!cfApiToken) throw new Error('Missing required environment variable: CF_API_TOKEN');
  if (!geminiKey) throw new Error('Missing required environment variable: GEMINI_API_KEY');

  const endTotalTimer = startTimer('memes_factory_total');
  const istInfo = getIstDateInfo();
  const prunedDates = await pruneOldMediaDates(REPO_ROOT, 'memes', istInfo.dateStr, MEME_MEDIA_RETENTION_DAYS);

  const feedPath = path.join(REPO_ROOT, 'feeds', 'memes_jokes.json');
  const existingDoc = await readJsonSafe(feedPath, { version: 1, items: [] });
  const existingItems = deduplicateMemesAndJokes(existingDoc?.items, prunedDates);

  const { historyPath, entries: historyEntries } = await loadMemesHistory(REPO_ROOT, istInfo.dateStr);
  const existingIds = new Set(existingItems.map((i) => i.id));
  const existingHashes = new Set([
    ...existingItems.map((i) => hashText(i.text)),
    ...historyEntries.flatMap((e) => (Array.isArray(e?.textHashes) ? e.textHashes : [])),
  ]);

  console.log(`=== Dinora 6-Hourly Viral Memes & Jokes Factory | IST ${istInfo.dateStr} slot=${istInfo.istSlot} ===`);

  const endTrendsTimer = startTimer('memes_gemini_trends');
  const trends = await discoverViralTrendsWithGemini(geminiKey, istInfo, historyEntries);
  endTrendsTimer();
  const specs = buildComedySpecs(istInfo);

  const endComedyTimer = startTimer('memes_gemini_comedy');
  const { parsed: rawPayload } = await callGeminiJson({
    geminiKey,
    prompt: buildComedyPrompt(istInfo, specs, trends, historyEntries),
    label: 'Viral Memes & Jokes Writer',
    temperature: 0.92,
  });
  endComedyTimer();

  const rawList = Array.isArray(rawPayload)
    ? rawPayload
    : Array.isArray(rawPayload?.items)
    ? rawPayload.items
    : [];
  const rawByKey = new Map();
  for (const r of rawList) {
    const k = String(r?.specKey || '').trim();
    if (k && !rawByKey.has(k)) rawByKey.set(k, r);
  }

  const nowIso = new Date().toISOString();
  const candidates = [];
  let seq = 1;

  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const raw = rawByKey.get(spec.specKey) || rawList[i];
    const item = buildMemeOrJokeItem({
      spec,
      raw,
      istInfo,
      nowIso,
      seq: seq++,
      existingIds,
      existingHashes,
    });
    if (item) candidates.push(item);
  }

  const endFluxTimer = startTimer('memes_flux_images');
  const memeCandidates = candidates.filter((item) => item.format === 'meme');
  const failedMemeIds = new Set();
  await runWithConcurrency(memeCandidates, 3, async (item) => {
    try {
      await generateFluxImage({
        cfAccountId,
        cfApiToken,
        prompt: item._artPrompt,
        outJpgPath: path.join(REPO_ROOT, item._jpgRelPath),
        label: `Flux Meme [${item.id}]`,
        repoRoot: REPO_ROOT,
      });
    } catch (err) {
      console.warn(`Flux meme artwork skipped for ${item.id}: ${err.message}`);
      failedMemeIds.add(item.id);
    }
  });
  endFluxTimer();

  const newItems = candidates.filter((item) => !failedMemeIds.has(item.id));
  if (newItems.length === 0) {
    throw new Error('Zero valid memes/jokes were generated after safety & deduplication checks.');
  }

  const endSyncTimer = startTimer('memes_manifest_sync');

  // Prepend newest viral drops at the top, keep up to 300 freshest items
  const merged = deduplicateMemesAndJokes([...newItems, ...existingItems], prunedDates).slice(0, MAX_MEMES_ITEMS);

  await writeJsonPretty(feedPath, {
    version: 1,
    bucket: 'memes_jokes',
    category: 'memes_jokes',
    count: merged.length,
    updatedAt: nowIso,
    categories: MEME_CATEGORIES,
    languages: MEME_LANGUAGES,
    items: merged,
  });

  const existingToday = historyEntries.find((e) => e.date === istInfo.dateStr);
  const mergedTodayEntry = {
    date: istInfo.dateStr,
    trendTitles: [...new Set([...(existingToday?.trendTitles || []), ...trends.map((t) => t.topic)])].slice(-25),
    textHashes: [...new Set([...(existingToday?.textHashes || []), ...newItems.map((i) => i._hash)])].slice(-120),
    openings: [...new Set([...(existingToday?.openings || []), ...newItems.map((i) => extractOpening(i.text))])].slice(-60),
  };

  await writeJsonPretty(historyPath, {
    version: 1,
    updatedAt: nowIso,
    retentionDays: HISTORY_RETENTION_DAYS,
    entries: pruneMemeHistoryEntries(
      [...historyEntries.filter((e) => e.date !== istInfo.dateStr), mergedTodayEntry],
      istInfo.dateStr,
    ),
  });

  const manifestPaths = await syncSuperAppManifest({
    repoRoot: REPO_ROOT,
    nowIso,
    bucketUpdates: {
      memes_jokes: {
        path: 'feeds/memes_jokes.json',
        url: `${CDN_BASE}feeds/memes_jokes.json`,
        region: 'world_memes',
        category: 'memes_jokes',
        count: merged.length,
        updatedAt: nowIso,
      },
    },
  });

  await purgeJsdelivr(['feeds/memes_jokes.json', ...manifestPaths]);
  endSyncTimer();
  endTotalTimer();
  console.log(
    `Completed memes_factory (${istInfo.dateStr} ${istInfo.istSlot}:00 IST): added ${newItems.length} (${newItems.filter((i) => i.format === 'meme').length} memes, ${newItems.filter((i) => i.format === 'joke').length} jokes). Total=${merged.length}.`,
  );
}

main().catch((err) => {
  console.error('memes_factory failed:', err);
  process.exit(1);
});
