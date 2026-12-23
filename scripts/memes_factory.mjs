import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CDN_BASE,
  HISTORY_RETENTION_DAYS,
  callGeminiJson,
  diffDays,
  extractOpening,
  fetchLiveIndiaHeadlines,
  generateFluxImage,
  getIstDateInfo,
  hashText,
  isExistingMediaUrlValid,
  isPlayStoreSafe,
  normalizeTextKey,
  pruneOldMediaDates,
  purgeJsdelivr,
  readJsonSafe,
  resolveLocalMediaPath,
  runWithConcurrency,
  startTimer,
  syncSuperAppManifest,
  verifySavedImage,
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
  'dramatic 3D cartoon pigeon wearing tiny headphones sitting stubbornly on a chaotic Indian balcony railing during rain',
  'wide-eyed cartoon cricket fan clutching a decorative pillow in extreme last-ball suspense under living room lamp light',
  'smug tuxedo cat lounging on a velvet sofa ignoring a ringing alarm clock beside spilled cold coffee',
  'stylized 3D cartoon student proudly balancing a giant stack of unread textbooks while scrolling a glowing smartphone',
  'dramatic 3D cartoon monkey wearing reading glasses squinting closely at tiny restaurant bill receipt under warm cafe light',
  'comic 3D red panda buried under a mountain of colorful sticky notes on an office desk with a blank cheerful smile',
  'dramatic cinematic raccoon hiding behind a glowing refrigerator door at 2 AM clutching a leftover snack box',
  'exaggerated 3D cartoon frog sitting calmly in a tiny teacup while dramatic chaotic rainstorm splashes outside the window',
  'confused golden labrador wearing a tiny tie staring in silence at an endlessly spinning loading circle on a laptop',
  'proud cartoon rooster standing heroically on a terrace wall at sunrise while everyone below hides under blankets',
  'dramatic 3D cartoon penguin standing in front of an open freezer looking betrayed at frozen green peas inside an ice-cream tub',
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
 * Fetches live India trends & news headlines from free public RSS feeds and asks
 * `callGeminiJson` to distill safe, actively trending humor hooks (no search grounding required).
 */
async function discoverViralTrends(geminiKey, istInfo, historyEntries, { cfAccountId = '', cfApiToken = '' } = {}) {
  const recentTopics = historyEntries
    .slice(-10)
    .flatMap((e) => (Array.isArray(e?.trendTitles) ? e.trendTitles : []))
    .slice(-20);

  const weekdayName = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
  }).format(new Date());

  const liveHeadlines = await fetchLiveIndiaHeadlines();
  console.log(`Fetched ${liveHeadlines.length} live India RSS headlines for viral trends context.`);

  const headlinesBlock = liveHeadlines.length > 0
    ? `REAL-TIME INDIA HEADLINES & SEARCH TRENDS RIGHT NOW (Google Trends IN + Google News IN RSS):\n${liveHeadlines.map((h, i) => `${i + 1}. ${h}`).join('\n')}`
    : `No external RSS headlines available right now — use evergreen current ${weekdayName} India & global internet, cricket, tech/AI, chai, and office/college humor.`;

  const radarPrompt = `You are a LIVE Pop-Culture, Sports, Tech & Relatable Humor Trend Radar for ${istInfo.dateStr} (${weekdayName}, ~${istInfo.istHour}:00 IST).
${headlinesBlock}

Synthesize up to 8 safe, funny, hyper-relatable meme & joke hooks inspired by:
1. Cricket / Indian or global sports buzz or safe pop-culture/weather/tech news from the live India headlines above
2. Viral OTT / office / college / ${weekdayName} moods across India & global internet
3. Relatable AI, metro traffic, chai/coffee, or weekend/budgeting humor

STRICT SAFETY RULE:
Exclude ALL political controversies, election drama, religious/caste debates, tragedies, deaths, crime, or NSFW topics from the headlines! Keep ONLY lighthearted, Play Store family-safe relatable hooks!

Recent trend topics to avoid repeating verbatim: ${JSON.stringify(recentTopics)}

Return ONLY a clean JSON object:
{
  "date": "${istInfo.dateStr}",
  "trends": [
    {
      "topic": "Short punchy trend name (3-7 words)",
      "memeCategory": "trending_viral|cricket_sports|college_office|desi_relatable|sarcasm|english_humor",
      "angle": "1 sentence explaining the funny relatable angle right now"
    }
  ]
}`;

  try {
    const { parsed } = await callGeminiJson({
      geminiKey,
      cfAccountId,
      cfApiToken,
      prompt: radarPrompt,
      label: 'Viral Trends Radar',
    });

    const rawTrends = Array.isArray(parsed?.trends) ? parsed.trends : (Array.isArray(parsed) ? parsed : []);
    const safeTrends = rawTrends
      .filter((t) => t && typeof t.topic === 'string' && isMemePlayStoreSafe(`${t.topic} ${t.angle || ''}`))
      .slice(0, 8);

    if (safeTrends.length > 0) return safeTrends;
  } catch (err) {
    console.warn(`Viral Trends Radar AI call failed (${err.message}); using built-in safe trend hooks.`);
  }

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

export function buildComedySpecs(istInfo, { bulk = false } = {}) {
  const daySeed = Math.floor(Date.parse(`${istInfo.dateStr}T00:00:00Z`) / 86400000) + Number(istInfo.istSlot || 0);

  if (!bulk) {
    const normalMemeMatrix = [
      { memeCategory: 'trending_viral', languageCode: 'en_in' },
      { memeCategory: 'cricket_sports', languageCode: 'hi' },
      { memeCategory: 'college_office', languageCode: 'en_in' },
      { memeCategory: 'english_humor', languageCode: 'en_global' },
      { memeCategory: 'desi_relatable', languageCode: 'hi' },
      { memeCategory: 'family_friends', languageCode: 'gu' },
      { memeCategory: 'sarcasm', languageCode: 'en_in' },
      { memeCategory: 'desi_relatable', languageCode: 'mr' },
      { memeCategory: 'trending_viral', languageCode: 'hi' },
      { memeCategory: 'college_office', languageCode: 'en_global' },
      { memeCategory: 'sarcasm', languageCode: 'hi' },
      { memeCategory: 'cricket_sports', languageCode: 'en_in' },
    ];
    const memeSpecs = normalMemeMatrix.map((entry, idx) => ({
      specKey: `meme_${entry.memeCategory}_${entry.languageCode}_${idx + 1}`,
      format: 'meme',
      type: 'meme',
      memeCategory: entry.memeCategory,
      languageCode: entry.languageCode,
      fallbackScene: REACTION_FALLBACK_SCENES[(daySeed + idx) % REACTION_FALLBACK_SCENES.length],
    }));

    const jokeSpecs = [
      { specKey: 'joke_trending_en_in_13', format: 'joke', type: 'joke', memeCategory: 'trending_viral', languageCode: 'en_in' },
      { specKey: 'joke_desi_hi_14', format: 'joke', type: 'joke', memeCategory: 'desi_relatable', languageCode: 'hi' },
      { specKey: 'joke_family_gu_15', format: 'joke', type: 'joke', memeCategory: 'family_friends', languageCode: 'gu' },
      { specKey: 'joke_english_global_16', format: 'joke', type: 'joke', memeCategory: 'english_humor', languageCode: 'en_global' },
    ];

    return [...memeSpecs, ...jokeSpecs];
  }

  // Bulk seed mode: 40 visual PICTURE memes (guaranteeing 35+ after strict image verification) + 25 WhatsApp text jokes
  const bulkMemeLangsByCategory = {
    trending_viral: ['en_in', 'hi', 'en_global', 'gu', 'mr', 'en_in'],
    desi_relatable: ['hi', 'en_in', 'gu', 'mr', 'hi', 'en_in'],
    cricket_sports: ['hi', 'en_in', 'en_global', 'hi', 'en_in', 'mr'],
    college_office: ['en_in', 'hi', 'en_global', 'gu', 'mr', 'en_in'],
    family_friends: ['hi', 'gu', 'mr', 'en_in', 'hi'],
    sarcasm: ['en_in', 'en_global', 'hi', 'mr', 'en_in', 'gu'],
    english_humor: ['en_global', 'en_in', 'en_global', 'en_in', 'en_global'],
  };

  const memeSpecs = [];
  let seq = 1;
  for (const cat of MEME_CATEGORIES) {
    const langs = bulkMemeLangsByCategory[cat] || ['en_in', 'hi'];
    for (const lang of langs) {
      memeSpecs.push({
        specKey: `bulk_meme_${cat}_${lang}_${seq}`,
        format: 'meme',
        type: 'meme',
        memeCategory: cat,
        languageCode: lang,
        fallbackScene: REACTION_FALLBACK_SCENES[(daySeed + seq) % REACTION_FALLBACK_SCENES.length],
      });
      seq++;
    }
  }

  const bulkJokeMatrix = [
    ['trending_viral', 'en_in'], ['trending_viral', 'hi'], ['trending_viral', 'en_global'], ['trending_viral', 'gu'],
    ['desi_relatable', 'hi'], ['desi_relatable', 'en_in'], ['desi_relatable', 'gu'], ['desi_relatable', 'mr'],
    ['cricket_sports', 'hi'], ['cricket_sports', 'en_in'], ['cricket_sports', 'en_global'],
    ['college_office', 'en_in'], ['college_office', 'hi'], ['college_office', 'mr'], ['college_office', 'en_global'],
    ['family_friends', 'hi'], ['family_friends', 'gu'], ['family_friends', 'mr'], ['family_friends', 'en_in'],
    ['sarcasm', 'en_in'], ['sarcasm', 'en_global'], ['sarcasm', 'hi'],
    ['english_humor', 'en_global'], ['english_humor', 'en_in'], ['english_humor', 'en_global'],
  ];

  const jokeSpecs = bulkJokeMatrix.map(([cat, lang]) => ({
    specKey: `bulk_joke_${cat}_${lang}_${seq++}`,
    format: 'joke',
    type: 'joke',
    memeCategory: cat,
    languageCode: lang,
  }));

  return [...memeSpecs, ...jokeSpecs];
}

function chunkSpecs(specs, chunkSize) {
  const chunks = [];
  for (let i = 0; i < specs.length; i += chunkSize) {
    chunks.push(specs.slice(i, i + chunkSize));
  }
  return chunks;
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
    const fallbackArtPrompt = `Stylized 3D cartoon reaction art, ${spec.fallbackScene || scene}, expressive funny face, vibrant lighting, no text, no watermark.`;

    const jpgRelPath = `media/memes/${istInfo.dateStr}/${id}.jpg`;
    const cdnImageUrl = `${CDN_BASE}${jpgRelPath}`;
    const item = {
      id,
      type: 'meme',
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
      imageUrl: cdnImageUrl,
      backgroundImageUrl: cdnImageUrl,
      mediaType: 'image',
      musicBedUrl: null,
      voiceScriptTemplate: null,
    };

    Object.defineProperty(item, '_artPrompt', { value: artPrompt, enumerable: false });
    Object.defineProperty(item, '_fallbackArtPrompt', { value: fallbackArtPrompt, enumerable: false });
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
    type: 'joke',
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
    imageUrl: null,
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
  const urls = [item?.imageUrl, item?.backgroundImageUrl];
  for (const bg of urls) {
    if (typeof bg !== 'string') continue;
    for (const oldDate of prunedDates) {
      if (bg.includes(`/media/memes/${oldDate}/`)) return true;
    }
  }
  return false;
}

function resolveItemKind(item) {
  const rawType = String(item?.type || item?.format || '').trim().toLowerCase();
  if (rawType === 'joke') return 'joke';
  if (rawType === 'meme') return 'meme';
  if (item?.setup && item?.punchline && !item?.imageUrl && !item?.backgroundImageUrl) return 'joke';
  return 'meme';
}

/**
 * Strips any existing feed entries that reference pruned dates, fail safety,
 * lack valid image files on disk (for visual memes or media/... URLs), or duplicate text.
 * Also normalizes visual memes to set BOTH `imageUrl` and `backgroundImageUrl`, plus `type` & `format`.
 */
export async function cleanExistingMemesAndJokes(repoRoot, items, prunedDates = new Set()) {
  const seenIds = new Set();
  const seenHashes = new Set();
  const cleaned = [];

  for (const it of items || []) {
    if (!it || typeof it.id !== 'string' || typeof it.text !== 'string') continue;
    if (referencesPrunedMemeMedia(it, prunedDates)) continue;
    if (!isMemePlayStoreSafe(it.text)) continue;

    const kind = resolveItemKind(it);
    if (kind === 'meme') {
      const candidateUrl = typeof it.imageUrl === 'string' && it.imageUrl.trim()
        ? it.imageUrl.trim()
        : (typeof it.backgroundImageUrl === 'string' ? it.backgroundImageUrl.trim() : '');
      const localPath = resolveLocalMediaPath(repoRoot, candidateUrl);
      if (!localPath || !(await verifySavedImage(localPath))) {
        continue;
      }
      const relPath = path.relative(repoRoot, localPath).replaceAll('\\', '/');
      const verifiedCdnUrl = `${CDN_BASE}${relPath}`;
      const h = hashText(it.text);
      if (seenIds.has(it.id) || seenHashes.has(h)) continue;
      seenIds.add(it.id);
      seenHashes.add(h);
      cleaned.push({
        ...it,
        type: 'meme',
        format: 'meme',
        imageUrl: verifiedCdnUrl,
        backgroundImageUrl: verifiedCdnUrl,
        mediaType: 'image',
      });
    } else {
      const maybeMediaUrl = (typeof it.imageUrl === 'string' && it.imageUrl.trim())
        || (typeof it.backgroundImageUrl === 'string' && it.backgroundImageUrl.trim())
        || '';
      if (maybeMediaUrl && !(await isExistingMediaUrlValid(repoRoot, maybeMediaUrl))) {
        continue;
      }
      const h = hashText(it.text);
      if (seenIds.has(it.id) || seenHashes.has(h)) continue;
      seenIds.add(it.id);
      seenHashes.add(h);
      cleaned.push({
        ...it,
        type: 'joke',
        format: 'joke',
        imageUrl: null,
        backgroundImageUrl: null,
        mediaType: 'text',
      });
    }
  }
  return cleaned;
}

/**
 * Ensures visual memes (`type === 'meme'`) ALWAYS appear before text-only jokes (`type === 'joke'`).
 */
export function orderMemesVisualFirst(items, maxItems = MAX_MEMES_ITEMS) {
  const memes = [];
  const jokes = [];
  for (const it of items || []) {
    if (resolveItemKind(it) === 'meme') memes.push(it);
    else jokes.push(it);
  }
  const maxJokes = Math.min(jokes.length, 80);
  const maxMemes = Math.max(0, maxItems - maxJokes);
  const keptMemes = memes.slice(0, maxMemes);
  const keptJokes = jokes.slice(0, Math.max(0, maxItems - keptMemes.length));
  return [...keptMemes, ...keptJokes];
}

function deduplicateMemesAndJokes(items, prunedDates = new Set()) {
  const seenIds = new Set();
  const seenHashes = new Set();
  const result = [];
  for (const it of items || []) {
    if (!it || typeof it.id !== 'string' || typeof it.text !== 'string') continue;
    if (referencesPrunedMemeMedia(it, prunedDates)) continue;
    if (!isMemePlayStoreSafe(it.text)) continue;
    const kind = resolveItemKind(it);
    if (kind === 'meme') {
      const imgUrl = it.imageUrl || it.backgroundImageUrl;
      if (typeof imgUrl !== 'string' || !imgUrl.trim()) continue;
    }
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
  const specs = buildComedySpecs(istInfo, { bulk: false });
  const memeSpecs = specs.filter((s) => s.format === 'meme');
  const jokeSpecs = specs.filter((s) => s.format === 'joke');
  if (memeSpecs.length < 10 || jokeSpecs.length < 4) {
    throw new Error(`Self-test failed: normal run requires >=10 memes and >=4 jokes, got ${memeSpecs.length}+${jokeSpecs.length}`);
  }

  const bulkSpecs = buildComedySpecs(istInfo, { bulk: true });
  const bulkMemes = bulkSpecs.filter((s) => s.format === 'meme');
  const bulkJokes = bulkSpecs.filter((s) => s.format === 'joke');
  if (bulkMemes.length < 35 || bulkJokes.length < 25) {
    throw new Error(`Self-test failed: bulk run requires >=35 memes and >=25 jokes, got ${bulkMemes.length}+${bulkJokes.length}`);
  }
  const bulkCats = new Set(bulkSpecs.map((s) => s.memeCategory));
  for (const cat of MEME_CATEGORIES) {
    if (!bulkCats.has(cat)) throw new Error(`Self-test failed: bulk mode missing category ${cat}`);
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
    if (item.format === 'meme') {
      if (item.type !== 'meme') throw new Error('Self-test failed: meme missing type: "meme"');
      if (!item.imageUrl || item.imageUrl !== item.backgroundImageUrl) {
        throw new Error('Self-test failed: meme must set both imageUrl and backgroundImageUrl identically');
      }
      if (!item.imageUrl.includes(`/media/memes/${istInfo.dateStr}/`)) {
        throw new Error('Self-test failed: meme missing media/memes/<dateKey>/ URL');
      }
    }
    if (item.format === 'joke' && (item.type !== 'joke' || !item.setup || !item.punchline || item.imageUrl !== null)) {
      throw new Error('Self-test failed: joke schema invalid');
    }
    built.push(item);
  }

  // Test strict image-existence gate, Flux retry with fallback prompt, and visual-first ordering
  const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), 'dinora-memes-test-'));
  try {
    const validRel = `media/memes/${istInfo.dateStr}/valid_meme.jpg`;
    const tinyRel = `media/memes/${istInfo.dateStr}/tiny_meme.jpg`;
    await fs.mkdir(path.join(tmpRepo, 'media', 'memes', istInfo.dateStr), { recursive: true });
    await fs.writeFile(path.join(tmpRepo, validRel), Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(6000, 1)]));
    await fs.writeFile(path.join(tmpRepo, tinyRel), Buffer.alloc(1024, 2));

    if (!(await verifySavedImage(path.join(tmpRepo, validRel)))) {
      throw new Error('Self-test failed: verifySavedImage should accept >5KB image');
    }
    if (await verifySavedImage(path.join(tmpRepo, tinyRel))) {
      throw new Error('Self-test failed: verifySavedImage should reject <=5KB image');
    }

    // Test Flux retry fallback prompt on initial failure
    let fluxCallCount = 0;
    const retryOut = path.join(tmpRepo, 'media', 'memes', istInfo.dateStr, 'retry_meme.jpg');
    await generateFluxImage({
      cfAccountId: 'test',
      cfApiToken: 'test',
      prompt: 'Complex detailed comedic 3D scene with multiple props',
      fallbackPrompt: 'Simple cartoon cat reaction, no text',
      outJpgPath: retryOut,
      repoRoot: tmpRepo,
      retryDelayMs: 0,
      fetchFn: async () => {
        fluxCallCount++;
        if (fluxCallCount === 1) {
          return new Response(Buffer.alloc(500), { status: 200, headers: { 'content-type': 'image/jpeg' } });
        }
        return new Response(
          Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(6000, 7)]),
          { status: 200, headers: { 'content-type': 'image/jpeg' } },
        );
      },
    });
    if (fluxCallCount !== 2 || !(await verifySavedImage(retryOut))) {
      throw new Error('Self-test failed: generateFluxImage fallback retry did not succeed as expected');
    }

    const jokeFirst = built.find((b) => b.format === 'joke');
    const validMeme = {
      ...built.find((b) => b.format === 'meme'),
      id: 'valid_meme_disk',
      imageUrl: `${CDN_BASE}${validRel}`,
      backgroundImageUrl: `${CDN_BASE}${validRel}`,
    };
    const missingMeme = {
      ...built.find((b) => b.format === 'meme'),
      id: 'missing_meme_disk',
      text: 'Missing file meme caption test',
      imageUrl: `${CDN_BASE}media/memes/${istInfo.dateStr}/does_not_exist.jpg`,
      backgroundImageUrl: `${CDN_BASE}media/memes/${istInfo.dateStr}/does_not_exist.jpg`,
    };
    const tinyMeme = {
      ...built.find((b) => b.format === 'meme'),
      id: 'tiny_meme_disk',
      text: 'Tiny file meme caption test',
      imageUrl: `${CDN_BASE}${tinyRel}`,
      backgroundImageUrl: `${CDN_BASE}${tinyRel}`,
    };

    const cleanedDisk = await cleanExistingMemesAndJokes(tmpRepo, [jokeFirst, missingMeme, tinyMeme, validMeme]);
    if (cleanedDisk.some((i) => i.id === 'missing_meme_disk' || i.id === 'tiny_meme_disk')) {
      throw new Error('Self-test failed: missing or tiny meme was not stripped');
    }
    if (!cleanedDisk.some((i) => i.id === 'valid_meme_disk') || !cleanedDisk.some((i) => i.id === jokeFirst.id)) {
      throw new Error('Self-test failed: valid meme or joke was unexpectedly stripped');
    }
    const ordered = orderMemesVisualFirst(cleanedDisk);
    if (ordered[0].type !== 'meme' || ordered[ordered.length - 1].type !== 'joke') {
      throw new Error('Self-test failed: orderMemesVisualFirst failed to place visual memes first');
    }
  } finally {
    await fs.rm(tmpRepo, { recursive: true, force: true });
  }

  // Test 14-day pruned date removal
  const stale = {
    ...built[0],
    id: 'stale_1',
    text: 'stale joke text',
    imageUrl: `${CDN_BASE}media/memes/2026-11-01/stale.jpg`,
    backgroundImageUrl: `${CDN_BASE}media/memes/2026-11-01/stale.jpg`,
  };
  const deduped = deduplicateMemesAndJokes([stale, ...built], new Set(['2026-11-01']));
  if (deduped.some((i) => i.id === 'stale_1')) {
    throw new Error('Self-test failed: item referencing pruned 14-day media folder was not removed');
  }

  // Test fetchLiveIndiaHeadlines RSS extraction, CDATA stripping, cap at 20, and graceful unreachable fallback
  const rssItemsA = Array.from({ length: 15 }, (_, idx) => `<item><title><![CDATA[Trend Item &amp; #${idx + 1}]]></title></item>`).join('');
  const rssItemsB = Array.from({ length: 15 }, (_, idx) => `<item><title>News Story &#39;${idx + 1}&#39;</title></item>`).join('');
  const rssFeedA = `<rss><channel><title>Daily Search Trends</title>${rssItemsA}</channel></rss>`;
  const rssFeedB = `<rss><channel><title>Top stories - Google News</title><image><title>Google News</title></image>${rssItemsB}</channel></rss>`;
  const headlinesOk = await fetchLiveIndiaHeadlines({
    fetchFn: async (url) => new Response(url.includes('trends.google.com') ? rssFeedA : rssFeedB, { status: 200 }),
  });
  if (headlinesOk.length !== 20 || headlinesOk.some((h) => h.includes('CDATA') || h === 'Daily Search Trends' || h === 'Google News')) {
    throw new Error(`Self-test failed: fetchLiveIndiaHeadlines parsed ${headlinesOk.length} headlines improperly`);
  }
  if (headlinesOk[0] !== 'Trend Item & #1' || headlinesOk[1] !== "News Story '1'") {
    throw new Error(`Self-test failed: fetchLiveIndiaHeadlines entity/CDATA decoding mismatch (${JSON.stringify(headlinesOk.slice(0, 2))})`);
  }
  const headlinesErr = await fetchLiveIndiaHeadlines({
    fetchFn: async () => {
      throw new Error('Network unreachable');
    },
  });
  if (!Array.isArray(headlinesErr) || headlinesErr.length !== 0) {
    throw new Error('Self-test failed: fetchLiveIndiaHeadlines must return [] gracefully when unreachable');
  }

  console.log(`memes_factory self-test passed: normal (${memeSpecs.length} memes + ${jokeSpecs.length} jokes), bulk (${bulkMemes.length} memes + ${bulkJokes.length} jokes), strict >5KB image gate, Flux fallback retry, visual-first ordering, RSS headlines helper, and 14-day pruning verified.`);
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
  if (!geminiKey) {
    console.warn('GEMINI_API_KEY is not set; callGeminiJson will rely on Cloudflare Workers AI fallback.');
  }

  const isBulk = process.argv.includes('--bulk');
  const endTotalTimer = startTimer('memes_factory_total');
  const istInfo = getIstDateInfo();
  const prunedDates = await pruneOldMediaDates(REPO_ROOT, 'memes', istInfo.dateStr, MEME_MEDIA_RETENTION_DAYS);

  const feedPath = path.join(REPO_ROOT, 'feeds', 'memes_jokes.json');
  const existingDoc = await readJsonSafe(feedPath, { version: 1, items: [] });
  const existingItems = await cleanExistingMemesAndJokes(REPO_ROOT, existingDoc?.items, prunedDates);

  const { historyPath, entries: historyEntries } = await loadMemesHistory(REPO_ROOT, istInfo.dateStr);
  const existingIds = new Set(existingItems.map((i) => i.id));
  const existingHashes = new Set([
    ...existingItems.map((i) => hashText(i.text)),
    ...historyEntries.flatMap((e) => (Array.isArray(e?.textHashes) ? e.textHashes : [])),
  ]);

  console.log(`=== Dinora ${isBulk ? 'BULK SEED' : '6-Hourly'} Viral Memes & Jokes Factory | IST ${istInfo.dateStr} slot=${istInfo.istSlot} ===`);

  const endTrendsTimer = startTimer('memes_gemini_trends');
  const trends = await discoverViralTrends(geminiKey, istInfo, historyEntries, { cfAccountId, cfApiToken });
  endTrendsTimer();
  const specs = buildComedySpecs(istInfo, { bulk: isBulk });

  const endComedyTimer = startTimer('memes_gemini_comedy');
  const specChunks = chunkSpecs(specs, 16);
  const chunkPayloads = await runWithConcurrency(specChunks, 2, async (chunk, chunkIdx) => {
    const { parsed: chunkPayload } = await callGeminiJson({
      geminiKey,
      cfAccountId,
      cfApiToken,
      prompt: buildComedyPrompt(istInfo, chunk, trends, historyEntries),
      label: `Viral Memes & Jokes Writer [${chunkIdx + 1}/${specChunks.length}]`,
    });
    return Array.isArray(chunkPayload)
      ? chunkPayload
      : Array.isArray(chunkPayload?.items)
      ? chunkPayload.items
      : [];
  }, { staggerMs: 1200 });
  endComedyTimer();

  const rawByKey = new Map();
  const rawByGlobalIdx = [];
  for (let c = 0; c < specChunks.length; c++) {
    const chunkRows = Array.isArray(chunkPayloads[c]) ? chunkPayloads[c] : [];
    for (let j = 0; j < specChunks[c].length; j++) {
      const r = chunkRows[j];
      rawByGlobalIdx.push(r);
    }
    for (const r of chunkRows) {
      const k = String(r?.specKey || '').trim();
      if (k && !rawByKey.has(k)) rawByKey.set(k, r);
    }
  }

  const nowIso = new Date().toISOString();
  const candidates = [];
  let seq = 1;

  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const raw = rawByKey.get(spec.specKey) || rawByGlobalIdx[i];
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
    const outJpgPath = path.join(REPO_ROOT, item._jpgRelPath);
    try {
      await generateFluxImage({
        cfAccountId,
        cfApiToken,
        prompt: item._artPrompt,
        fallbackPrompt: item._fallbackArtPrompt,
        outJpgPath,
        label: `Flux Meme [${item.id}]`,
        repoRoot: REPO_ROOT,
      });
      if (!(await verifySavedImage(outJpgPath))) {
        await fs.rm(outJpgPath, { force: true }).catch(() => {});
        throw new Error('Generated meme image failed >5KB verification.');
      }
    } catch (err) {
      await fs.rm(outJpgPath, { force: true }).catch(() => {});
      console.warn(`Flux meme artwork skipped & item dropped for ${item.id}: ${err.message}`);
      failedMemeIds.add(item.id);
    }
  });
  endFluxTimer();

  const newItems = [];
  for (const item of candidates) {
    if (failedMemeIds.has(item.id)) continue;
    if (item.type === 'meme' || item.format === 'meme') {
      const localPath = path.join(REPO_ROOT, item._jpgRelPath);
      if (!(await verifySavedImage(localPath))) {
        console.warn(`Dropping meme ${item.id}: image missing or <=5KB on disk.`);
        continue;
      }
    }
    newItems.push(item);
  }
  if (newItems.length === 0) {
    throw new Error('Zero valid memes/jokes were generated after safety & image verification checks.');
  }

  const endSyncTimer = startTimer('memes_manifest_sync');

  // Prepend newest viral drops and ensure visual picture memes ALWAYS appear first before text jokes
  const merged = orderMemesVisualFirst(
    deduplicateMemesAndJokes([...newItems, ...existingItems], prunedDates),
    MAX_MEMES_ITEMS,
  );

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

const isEntrypoint = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint) {
  main().catch((err) => {
    console.error('memes_factory failed:', err);
    process.exit(1);
  });
}
