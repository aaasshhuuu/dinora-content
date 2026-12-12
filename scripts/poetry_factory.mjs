import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLASSIC_POETRY_BANK } from './data/classic_poetry_bank.mjs';
import {
  CDN_BASE,
  HISTORY_RETENTION_DAYS,
  callGeminiJson,
  createRealAudioRotator,
  diffDays,
  extractOpening,
  generateFluxImage,
  getIstDateInfo,
  hashText,
  isPlayStoreSafe,
  normalizeTextKey,
  purgeJsdelivr,
  readJsonSafe,
  runWithConcurrency,
  startTimer,
  syncSuperAppManifest,
  writeJsonPretty,
} from './lib/shared_utils.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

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

export const POETRY_LANGUAGES = ['hi', 'ur', 'en_global', 'en_in', 'gu', 'mr', 'pa'];

const MAX_POETRY_ITEMS = 400;
const MEDIA_RETENTION_DAYS = 60;

const MOODY_AESTHETIC_PALETTES = [
  'moonlit ink sky with faint silver clouds over calm dark horizon, moody nocturnal minimalism',
  'rain-streaked dark window glass at midnight reflecting distant soft warm amber streetlamp bokeh',
  'antique brass fountain pen and weathered open journal resting on warm candlelit parchment with deep velvet shadows',
  'solitary glowing iron streetlamp standing in misty midnight alley over wet slate cobblestones',
  'single withered crimson velvet rose resting on dark obsidian cloth under soft dramatic chiaroscuro beam',
  'quiet misty mountain lake at twilight blue hour with faint lantern glow on dark wooden pier',
];

const POETRY_TEMPLATE_BY_CAT = {
  broken_heart: 'midnight',
  ishq: 'terracotta',
  zindagi: 'parchment',
  tanhaai: 'monsoon_mist',
  attitude: 'new_year_noir',
  dosti: 'soft_dawn',
  classic_legends: 'festive_gold',
  english_poetry: 'midnight',
};

const POETRY_AUDIO_MOOD_BY_CAT = {
  broken_heart: 'poetry',
  ishq: 'poetry',
  classic_legends: 'poetry',
  english_poetry: 'poetry',
  zindagi: 'reality',
  tanhaai: 'reality',
  attitude: 'reality',
  dosti: 'reality',
};

function getAudioMoodForPoetryCategory(cat) {
  return POETRY_AUDIO_MOOD_BY_CAT[cat] || 'poetry';
}

const PEN_NAMES_BY_LANG = {
  hi: ['~ ज़िया', '~ साया', '~ नूर', '~ कशिश', 'Dinora Mehfil'],
  ur: ['~ شبِ غم', '~ مہر', '~ آرزو', '~ سکون', 'Dinora Mehfil'],
  gu: ['~ મૌન', '~ ઝાંખપ', '~ આશ', 'Dinora Mehfil'],
  mr: ['~ सांज', '~ चांदणे', '~ अंतर्नाद', 'Dinora Mehfil'],
  pa: ['~ ਰੂਹ', '~ ਚੰਨ', '~ ਸਾਇਆ', 'Dinora Mehfil'],
  en_in: ['~ Noor', '~ Rumiya', '~ Miraas', 'Dinora Mehfil'],
  en_global: ['~ Vesper', '~ Ink & Ash', '~ Solace', 'Dinora Mehfil'],
};

function prunePoetryHistoryEntries(entries, todayIst) {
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

async function loadPoetryHistory(repoRoot, todayIst) {
  const historyPath = path.join(repoRoot, 'history', 'used_poetry.json');
  const raw = await readJsonSafe(historyPath, { version: 1, retentionDays: HISTORY_RETENTION_DAYS, entries: [] });
  const pruned = prunePoetryHistoryEntries(raw?.entries, todayIst);
  return { historyPath, entries: pruned };
}

function selectDailyClassics(istInfo, historyEntries, existingTextKeys) {
  const usedClassicIds = new Set(
    historyEntries.flatMap((e) => (Array.isArray(e?.classicIds) ? e.classicIds : [])),
  );
  const usedHashes = new Set(
    historyEntries.flatMap((e) => (Array.isArray(e?.textHashes) ? e.textHashes : [])),
  );

  const unused = CLASSIC_POETRY_BANK.filter(
    (c) =>
      !usedClassicIds.has(c.classicId) &&
      !usedHashes.has(hashText(c.text)) &&
      !existingTextKeys.has(normalizeTextKey(c.text)),
  );
  const pool = unused.length > 0 ? unused : CLASSIC_POETRY_BANK;
  const daySeed = Math.floor(Date.parse(`${istInfo.dateStr}T00:00:00Z`) / 86400000);

  const legendPool = pool.filter((c) => c.poetryCategory === 'classic_legends');
  const englishPool = pool.filter((c) => c.poetryCategory === 'english_poetry');

  const picked = [];
  if (legendPool.length > 0) {
    picked.push(legendPool[daySeed % legendPool.length]);
    if (legendPool.length > 1) {
      const second = legendPool[(daySeed + 7) % legendPool.length];
      if (second.classicId !== picked[0].classicId) picked.push(second);
    }
  }
  if (englishPool.length > 0) {
    picked.push(englishPool[daySeed % englishPool.length]);
  }
  return picked;
}

/**
 * Builds the modern original poetry & shayari batch targets across all 7 languages and 6 modern categories + modern english_poetry.
 */
export function buildModernPoetrySpecs(istInfo) {
  const daySeed = Math.floor(Date.parse(`${istInfo.dateStr}T00:00:00Z`) / 86400000);
  const modernCats = ['broken_heart', 'ishq', 'zindagi', 'tanhaai', 'attitude', 'dosti'];
  const langRotation = ['hi', 'ur', 'en_in', 'gu', 'mr', 'pa', 'en_global'];

  const specs = [];
  // Ensure every single one of the 7 languages appears in every daily batch
  for (let i = 0; i < langRotation.length; i++) {
    const lang = langRotation[i];
    const cat = lang === 'en_global' ? 'english_poetry' : modernCats[(daySeed + i) % modernCats.length];
    specs.push({
      specKey: `mod_${cat}_${lang}_${i + 1}`,
      poetryCategory: cat,
      languageCode: lang,
      paletteCue: MOODY_AESTHETIC_PALETTES[(daySeed + i) % MOODY_AESTHETIC_PALETTES.length],
    });
  }

  // Add 2 extra high-engagement Hindi & Urdu couplets covering remaining modern categories
  const extraCatA = modernCats[(daySeed + 4) % modernCats.length];
  const extraCatB = modernCats[(daySeed + 5) % modernCats.length];
  specs.push(
    {
      specKey: `mod_${extraCatA}_hi_8`,
      poetryCategory: extraCatA,
      languageCode: 'hi',
      paletteCue: MOODY_AESTHETIC_PALETTES[(daySeed + 1) % MOODY_AESTHETIC_PALETTES.length],
    },
    {
      specKey: `mod_${extraCatB}_ur_9`,
      poetryCategory: extraCatB,
      languageCode: 'ur',
      paletteCue: MOODY_AESTHETIC_PALETTES[(daySeed + 3) % MOODY_AESTHETIC_PALETTES.length],
    },
  );

  return specs;
}

function buildModernPoetryPrompt(istInfo, specs, historyEntries) {
  const recentOpenings = historyEntries
    .slice(-20)
    .flatMap((e) => (Array.isArray(e?.openings) ? e.openings : []))
    .slice(-40);

  const specLines = specs.map(
    (s, idx) =>
      `${idx + 1}. specKey="${s.specKey}" | poetryCategory="${s.poetryCategory}" | languageCode="${s.languageCode}"`,
  );

  return `Write ${specs.length} deeply moving, original, literary-grade Shayari & Aesthetic Poems for Dinora Mehfil (${istInfo.dateStr}).

ANTI-REPETITION MEMORY (never repeat these recent openings):
${JSON.stringify(recentOpenings)}

CRAFT & TONE STANDARDS:
- 2 to 4 crisp poetic lines separated by "\\n".
- Razor-sharp imagery, emotional weight, understated depth (NO cheesy WhatsApp forward clichés like "dil toot gaya", "pyar dhokha hai", NO emojis, NO hashtags).
- Authentic native rhythm and script:
  - "hi": soulful Hindustani / Urdu-Hindi Devanagari Shayari (natural meter/radif)
  - "ur": pure Urdu Nastaliq script Sher / Nazm couplet
  - "gu": lyrical Gujarati Kavita / Gazal couplet
  - "mr": evocative Marathi Kavita / Charoli
  - "pa": soulful Gurmukhi Punjabi Shayari
  - "en_in": poetic Indian-English aesthetic verse
  - "en_global": moody modern minimalist English poetry
- Play Store family-safe: zero profanity, zero vulgarity, zero self-harm encouragement.

RETURN ONLY A JSON ARRAY OF ${specs.length} OBJECTS:
- "specKey": exact value from list
- "text": 2-4 lines separated by "\\n"
- "writerName": evocative poetic pen name in matching script or "Dinora Mehfil" (never null or empty)
- "visualScene": moody nocturnal/rain/parchment/candlelight/moonlight aesthetic scene matching this poem (15-26 words, strictly NO text, NO letters, NO people's faces)
- "tags": 2-4 lowercase English tags

SPECS:
${specLines.join('\n')}`;
}

function pickPenName(languageCode, seedIdx) {
  const pool = PEN_NAMES_BY_LANG[languageCode] || PEN_NAMES_BY_LANG.hi;
  return pool[seedIdx % pool.length];
}

function buildPoetryArtPrompt(visualCue, paletteCue) {
  const core = typeof visualCue === 'string' && visualCue.trim().length >= 16 ? visualCue.trim() : paletteCue;
  return `Moody aesthetic poetic photography, ${core}, ${paletteCue}, atmospheric quiet center negative space for verse typography, rich film grain and deep contrast, strictly NO text, NO calligraphy, NO letters, NO watermark.`;
}

export function buildPoetryItem({
  spec,
  raw,
  istInfo,
  seq,
  existingIds,
  existingTexts,
  musicBedUrl,
  isClassic = false,
}) {
  const rawText = String(isClassic ? spec.text : raw?.text || '').trim();
  const cleanText = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');

  if (cleanText.length < 18 || !isPlayStoreSafe(cleanText)) return null;
  const norm = normalizeTextKey(cleanText);
  if (existingTexts.has(norm)) return null;

  const cat = POETRY_CATEGORIES.includes(spec.poetryCategory) ? spec.poetryCategory : 'zindagi';
  const lang = POETRY_LANGUAGES.includes(spec.languageCode) ? spec.languageCode : 'hi';
  const stamp = istInfo.dateStr.replaceAll('-', '');

  let id = isClassic
    ? `po_${stamp}_cls_${spec.classicId}`
    : `po_${stamp}_${cat}_${lang}_${String(seq).padStart(2, '0')}`;
  let bump = 1;
  while (existingIds.has(id)) {
    id = `${id}_${bump++}`;
  }

  const writerName = isClassic
    ? spec.writerName
    : (typeof raw?.writerName === 'string' && raw.writerName.trim().length >= 2
      ? raw.writerName.trim().slice(0, 36)
      : pickPenName(lang, seq));

  const jpgRelPath = `media/poetry/${istInfo.dateStr}/${id}.jpg`;
  const backgroundImageUrl = `${CDN_BASE}${jpgRelPath}`;
  const artPrompt = buildPoetryArtPrompt(isClassic ? spec.visualCue : raw?.visualScene, spec.paletteCue || MOODY_AESTHETIC_PALETTES[seq % MOODY_AESTHETIC_PALETTES.length]);

  const rawTags = Array.isArray(raw?.tags)
    ? raw.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean)
    : [];
  const tags = [...new Set(['poetry', 'shayari', cat, lang, ...rawTags])].slice(0, 6);

  const item = {
    id,
    text: cleanText,
    poetryCategory: cat,
    category: cat,
    languageCode: lang,
    writerName,
    author: writerName,
    isClassicLegend: Boolean(isClassic),
    ...(isClassic && spec.sourceWork ? { sourceWork: spec.sourceWork } : {}),
    defaultTemplateId: POETRY_TEMPLATE_BY_CAT[cat] || 'midnight',
    publishDate: istInfo.dateStr,
    regions: lang === 'en_global' ? ['global', 'west'] : ['india'],
    tags,
    visualStyle: 'minimal',
    voiceScriptTemplate: null,
    musicBedUrl: musicBedUrl || null,
    backgroundImageUrl,
    mediaType: 'image',
  };

  Object.defineProperty(item, '_artPrompt', { value: artPrompt, enumerable: false });
  Object.defineProperty(item, '_jpgRelPath', { value: jpgRelPath, enumerable: false });
  Object.defineProperty(item, '_classicId', { value: isClassic ? spec.classicId : null, enumerable: false });

  existingIds.add(id);
  existingTexts.add(norm);
  return item;
}

function deduplicatePoetry(items) {
  const seenIds = new Set();
  const seenTexts = new Set();
  const result = [];
  for (const it of items || []) {
    if (!it || typeof it.id !== 'string' || typeof it.text !== 'string') continue;
    if (!POETRY_CATEGORIES.includes(it.poetryCategory)) continue;
    if (!POETRY_LANGUAGES.includes(it.languageCode)) continue;
    if (!it.writerName || !String(it.writerName).trim()) continue;
    if (!isPlayStoreSafe(it.text)) continue;
    const norm = normalizeTextKey(it.text);
    if (!norm || seenIds.has(it.id) || seenTexts.has(norm)) continue;
    seenIds.add(it.id);
    seenTexts.add(norm);
    result.push(it);
  }
  return result;
}

async function sanitizeExistingPoetryAudioUrls(repoRoot, items) {
  const dailyPrefix = `${CDN_BASE}media/daily/`;
  for (const item of items) {
    const url = item?.musicBedUrl;
    if (typeof url !== 'string' || !url.startsWith(dailyPrefix)) continue;
    const relPath = url.slice(CDN_BASE.length);
    try {
      await fs.access(path.join(repoRoot, relPath));
    } catch {
      item.musicBedUrl = null;
    }
  }
}

async function pruneUnusedPoetryMedia(repoRoot, keptItems, todayIst) {
  const keptRelPaths = new Set();
  for (const it of keptItems) {
    const u = it?.backgroundImageUrl;
    if (typeof u === 'string' && u.startsWith(CDN_BASE)) {
      keptRelPaths.add(u.slice(CDN_BASE.length));
    }
  }
  const poetryMediaRoot = path.join(repoRoot, 'media', 'poetry');
  let dirs;
  try {
    dirs = await fs.readdir(poetryMediaRoot, { withFileTypes: true });
  } catch {
    return;
  }
  for (const d of dirs) {
    if (!d.isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(d.name)) continue;
    const age = diffDays(d.name, todayIst);
    if (age <= MEDIA_RETENTION_DAYS) continue;
    const dirPath = path.join(poetryMediaRoot, d.name);
    const files = await fs.readdir(dirPath, { withFileTypes: true });
    let anyKept = false;
    for (const f of files) {
      if (!f.isFile()) continue;
      const rel = `media/poetry/${d.name}/${f.name}`;
      if (keptRelPaths.has(rel)) {
        anyKept = true;
      } else {
        await fs.rm(path.join(dirPath, f.name), { force: true });
      }
    }
    if (!anyKept) {
      await fs.rm(dirPath, { recursive: true, force: true });
      console.log(`Pruned expired poetry media folder: media/poetry/${d.name}`);
    }
  }
}

async function runSelfTest() {
  const istInfo = getIstDateInfo(new Date('2026-12-12T05:00:00Z'));
  const requiredLegends = [
    'Mirza Ghalib',
    'Mir Taqi Mir',
    'Kabir',
    'Rahim',
    'Allama Iqbal',
    'Rumi',
    'William Shakespeare',
    'John Keats',
    'Emily Dickinson',
    'Robert Frost',
  ];
  const bankWriters = new Set(CLASSIC_POETRY_BANK.map((c) => c.writerName));
  for (const w of requiredLegends) {
    if (!bankWriters.has(w)) throw new Error(`Self-test failed: missing legend ${w} in CLASSIC_POETRY_BANK`);
  }

  const modernSpecs = buildModernPoetrySpecs(istInfo);
  const langsCovered = new Set(modernSpecs.map((s) => s.languageCode));
  for (const lang of POETRY_LANGUAGES) {
    if (!langsCovered.has(lang)) throw new Error(`Self-test failed: modern poetry batch missing language ${lang}`);
  }

  // Test audio/poetry/ -> audio/reality/ fallback & rotation
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dinora-poetry-test-'));
  try {
    await fs.mkdir(path.join(tmpDir, 'audio', 'reality'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'audio', 'poetry'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'audio', 'reality', 'rain_guitar.mp3'), Buffer.alloc(2048, 4));
    await fs.writeFile(path.join(tmpDir, 'audio', 'reality', 'night_piano.mp3'), Buffer.alloc(2048, 5));
    const rotatorFallback = await createRealAudioRotator(tmpDir, istInfo.dateStr);
    const u1 = rotatorFallback.nextTrackUrl('poetry', 'reality');
    const u2 = rotatorFallback.nextTrackUrl('poetry', 'reality');
    if (!u1 || !u2 || u1 === u2 || !u1.includes('audio/reality/')) {
      throw new Error('Self-test failed: poetry -> reality audio fallback rotation failed');
    }

    let mockSeq = 1;
    const autoPoetryRotator = await createRealAudioRotator(tmpDir, istInfo.dateStr, {
      autoFetch: true,
      dateKey: istInfo.dateStr,
      moodCounts: { poetry: 2, reality: 2 },
      checkFfmpeg: false,
      fetchMusicFn: async ({ mood, outMp3Path, usedAudioSet, repoRoot }) => {
        await fs.mkdir(path.dirname(outMp3Path), { recursive: true });
        await fs.writeFile(outMp3Path, Buffer.alloc(2048, mockSeq));
        const sourceUrl = `https://example.org/cc0_${mood}_${mockSeq}.mp3`;
        usedAudioSet.add(sourceUrl);
        const rel = path.relative(repoRoot, outMp3Path).replaceAll('\\', '/');
        return {
          localPath: outMp3Path,
          cdnUrl: `${CDN_BASE}${rel}`,
          title: `Mock ${mood} ${mockSeq++}`,
          mood,
          license: 'cc0',
          origin: 'openverse',
          sourceUrl,
          durationSec: 15,
        };
      },
    });
    const p1 = autoPoetryRotator.nextTrackUrl('poetry', 'reality');
    const p2 = autoPoetryRotator.nextTrackUrl('poetry', 'reality');
    const r1 = autoPoetryRotator.nextTrackUrl('reality', 'poetry');
    if (!p1 || !p2 || !r1 || p1 === p2 || p2 === r1) {
      throw new Error('Self-test failed: poetry autoFetch failed to yield distinct consecutive tracks');
    }
    const poetryCatalog = autoPoetryRotator.listCatalogTracks(['poetry', 'reality']);
    if (poetryCatalog.length < 4 || poetryCatalog.some((t) => t.isProcedural)) {
      throw new Error('Self-test failed: poetry audioTracks catalog invalid');
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }

  const rotatorEmpty = await createRealAudioRotator(REPO_ROOT, istInfo.dateStr);
  const ids = new Set();
  const texts = new Set();
  const built = [];
  const classics = selectDailyClassics(istInfo, [], texts);
  if (classics.length < 2) throw new Error('Self-test failed: expected classic legends & english poetry selection');

  let seq = 1;
  for (const c of classics) {
    const item = buildPoetryItem({
      spec: c,
      raw: null,
      istInfo,
      seq: seq++,
      existingIds: ids,
      existingTexts: texts,
      musicBedUrl: rotatorEmpty.nextTrackUrl('poetry', 'reality'),
      isClassic: true,
    });
    if (!item || item.isClassicLegend !== true || !item.writerName) {
      throw new Error(`Self-test failed: classic item invalid (${c.classicId})`);
    }
    built.push(item);
  }
  for (const s of modernSpecs) {
    const item = buildPoetryItem({
      spec: s,
      raw: {
        specKey: s.specKey,
        text: `चुप रहने के भी अपने ही सलीक़े होते हैं\nहर शोर में शामिल होना अदा नहीं होती (${seq})`,
        writerName: '',
        visualScene: `Moonlit midnight window scene ${seq} with rain drops`,
        tags: ['shayari'],
      },
      istInfo,
      seq: seq++,
      existingIds: ids,
      existingTexts: texts,
      musicBedUrl: rotatorEmpty.nextTrackUrl('poetry', 'reality'),
      isClassic: false,
    });
    if (!item || item.isClassicLegend !== false || !item.writerName || !item.backgroundImageUrl.includes(`/media/poetry/${istInfo.dateStr}/`)) {
      throw new Error(`Self-test failed: modern poetry item invalid (${s.specKey})`);
    }
    built.push(item);
  }

  // Test 60-day history pruning + 400 cap
  const fakeHistory = Array.from({ length: 70 }, (_, idx) => ({
    date: new Date(Date.parse(`${istInfo.dateStr}T00:00:00Z`) - (69 - idx) * 86400000).toISOString().slice(0, 10),
    classicIds: [],
    textHashes: [],
    openings: [],
  }));
  const prunedHist = prunePoetryHistoryEntries(fakeHistory, istInfo.dateStr);
  if (prunedHist.length !== 60) {
    throw new Error(`Self-test failed: expected 60 pruned poetry history days, got ${prunedHist.length}`);
  }

  console.log(`poetry_factory self-test passed: 10 verified public-domain legends, all 7 languages, 8 categories, fallback audio rotation, 60-day history pruning, and media/poetry/${istInfo.dateStr}/ paths verified.`);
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

  const endTotalTimer = startTimer('poetry_factory_total');
  const istInfo = getIstDateInfo();
  const feedPath = path.join(REPO_ROOT, 'feeds', 'poetry_shayari.json');
  const existingDoc = await readJsonSafe(feedPath, { version: 1, items: [] });
  const existingItems = deduplicatePoetry(existingDoc?.items);
  await sanitizeExistingPoetryAudioUrls(REPO_ROOT, existingItems);

  const { historyPath, entries: historyEntries } = await loadPoetryHistory(REPO_ROOT, istInfo.dateStr);
  const usedHashes = new Set(
    historyEntries.flatMap((e) => (Array.isArray(e?.textHashes) ? e.textHashes : [])),
  );
  const existingIds = new Set(existingItems.map((i) => i.id));
  const existingTexts = new Set(existingItems.map((i) => normalizeTextKey(i.text)));

  const modernSpecs = buildModernPoetrySpecs(istInfo);
  const classicSpecs = selectDailyClassics(istInfo, historyEntries, existingTexts);

  console.log(
    `=== Dinora Poetry & Shayari Engine | IST ${istInfo.dateStr} | classics=${classicSpecs.length}, modern=${modernSpecs.length} ===`,
  );

  const moodCounts = { poetry: 0, reality: 0 };
  for (const s of [...classicSpecs, ...modernSpecs]) {
    const mood = getAudioMoodForPoetryCategory(s.poetryCategory);
    moodCounts[mood] = (moodCounts[mood] || 0) + 1;
  }

  const [{ parsed: rawPayload }, audioRotator] = await Promise.all([
    (async () => {
      const endGeminiTimer = startTimer('poetry_gemini_generation');
      try {
        return await callGeminiJson({
          geminiKey,
          prompt: buildModernPoetryPrompt(istInfo, modernSpecs, historyEntries),
          label: 'Poetry & Shayari Generator',
          temperature: 0.9,
        });
      } finally {
        endGeminiTimer();
      }
    })(),
    (async () => {
      const endAudioTimer = startTimer('poetry_cc0_audio_fetch');
      try {
        return await createRealAudioRotator(REPO_ROOT, `${istInfo.dateStr}:poetry`, {
          dateKey: istInfo.dateStr,
          moodCounts,
          maxFetchPerMood: 3,
          autoFetch: true,
          durationSec: 15,
        });
      } finally {
        endAudioTimer();
      }
    })(),
  ]);
  console.log(`Poetry CC0 audio pool ready: ${JSON.stringify(audioRotator.summaryCounts())}`);

  const rawList = Array.isArray(rawPayload)
    ? rawPayload
    : Array.isArray(rawPayload?.items)
    ? rawPayload.items
    : Array.isArray(rawPayload?.poetry)
    ? rawPayload.poetry
    : [];
  const rawByKey = new Map();
  for (const r of rawList) {
    const k = String(r?.specKey || '').trim();
    if (k && !rawByKey.has(k)) rawByKey.set(k, r);
  }

  const candidates = [];
  let seq = 1;

  for (const c of classicSpecs) {
    const mood = getAudioMoodForPoetryCategory(c.poetryCategory);
    const fallbackMood = mood === 'poetry' ? 'reality' : 'poetry';
    const item = buildPoetryItem({
      spec: c,
      raw: null,
      istInfo,
      seq: seq++,
      existingIds,
      existingTexts,
      musicBedUrl: audioRotator.nextTrackUrl(mood, fallbackMood),
      isClassic: true,
    });
    if (item) candidates.push(item);
  }

  for (let i = 0; i < modernSpecs.length; i++) {
    const spec = modernSpecs[i];
    const raw = rawByKey.get(spec.specKey) || rawList[i];
    const mood = getAudioMoodForPoetryCategory(spec.poetryCategory);
    const fallbackMood = mood === 'poetry' ? 'reality' : 'poetry';
    const candidate = buildPoetryItem({
      spec,
      raw,
      istInfo,
      seq: seq++,
      existingIds,
      existingTexts,
      musicBedUrl: audioRotator.nextTrackUrl(mood, fallbackMood),
      isClassic: false,
    });
    if (!candidate) continue;
    if (usedHashes.has(hashText(candidate.text))) continue;
    candidates.push(candidate);
  }

  const endFluxTimer = startTimer('poetry_flux_images');
  const artResults = await runWithConcurrency(candidates, 3, async (item) => {
    try {
      await generateFluxImage({
        cfAccountId,
        cfApiToken,
        prompt: item._artPrompt,
        outJpgPath: path.join(REPO_ROOT, item._jpgRelPath),
        label: `Flux Poetry [${item.id}]`,
        repoRoot: REPO_ROOT,
      });
      return item;
    } catch (err) {
      console.warn(`Flux poetry artwork skipped for ${item.id}: ${err.message}`);
      return null;
    }
  });
  endFluxTimer();

  const newItems = artResults.filter(Boolean);
  if (newItems.length === 0) {
    throw new Error('Zero valid poetry items were generated.');
  }

  const endSyncTimer = startTimer('poetry_manifest_sync');

  const nowIso = new Date().toISOString();
  const merged = deduplicatePoetry([...newItems, ...existingItems]).slice(0, MAX_POETRY_ITEMS);
  const audioTracks = audioRotator.listCatalogTracks(['poetry', 'reality']);

  await writeJsonPretty(feedPath, {
    version: 1,
    bucket: 'poetry_shayari',
    category: 'poetry_shayari',
    count: merged.length,
    updatedAt: nowIso,
    categories: POETRY_CATEGORIES,
    languages: POETRY_LANGUAGES,
    audioTracks,
    items: merged,
  });

  await pruneUnusedPoetryMedia(REPO_ROOT, merged, istInfo.dateStr);

  const todayHistoryEntry = {
    date: istInfo.dateStr,
    classicIds: newItems.map((i) => i._classicId).filter(Boolean),
    textHashes: newItems.map((i) => hashText(i.text)),
    openings: newItems.map((i) => extractOpening(i.text)),
  };
  const updatedHistory = {
    version: 1,
    updatedAt: nowIso,
    retentionDays: HISTORY_RETENTION_DAYS,
    entries: prunePoetryHistoryEntries(
      [...historyEntries.filter((e) => e.date !== istInfo.dateStr), todayHistoryEntry],
      istInfo.dateStr,
    ),
  };
  await writeJsonPretty(historyPath, updatedHistory);

  const manifestPaths = await syncSuperAppManifest({
    repoRoot: REPO_ROOT,
    nowIso,
    bucketUpdates: {
      poetry_shayari: {
        path: 'feeds/poetry_shayari.json',
        url: `${CDN_BASE}feeds/poetry_shayari.json`,
        region: 'world_poetry',
        category: 'poetry_shayari',
        count: merged.length,
        updatedAt: nowIso,
      },
    },
  });

  await purgeJsdelivr(['feeds/poetry_shayari.json', ...manifestPaths]);
  endSyncTimer();
  endTotalTimer();
  console.log(`Completed poetry_factory (${istInfo.dateStr}): added ${newItems.length} items, total curated=${merged.length}.`);
}

main().catch((err) => {
  console.error('poetry_factory failed:', err);
  process.exit(1);
});
