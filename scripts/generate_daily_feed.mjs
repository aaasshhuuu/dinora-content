import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash'];
const MAX_BUCKET_QUOTES = 150;
const BASE_SLICE_SIZE = 60;
const PURGE_API_BASE = 'https://purge.jsdelivr.net/gh/aaasshhuuu/dinora-content@main/';

const VALID_TEMPLATES = [
  'parchment', 'soft_dawn', 'midnight', 'sage_calm', 'terracotta', 'minimal_pure',
  'saffron_bhakti', 'shiva_kailash', 'sunrise_lotus', 'emerald_crescent',
  'golden_horizon', 'ganesha_gold', 'radha_krishna', 'uttarayan_kites',
  'festive_gold', 'monsoon_mist', 'winter_linen', 'new_year_noir',
];

const WEEKDAY_THEMES = {
  1: { india: 'Somvar Mahadev / Lord Shiva Suprabhat', template: 'shiva_kailash', badgeHi: 'ॐ नमः शिवाय', tag: 'mahadev' },
  2: { india: 'Mangalvar Hanuman Ji Bajrangbali Blessings', template: 'saffron_bhakti', badgeHi: 'जय बजरंगबली', tag: 'hanuman' },
  3: { india: 'Budhvar Ganesh Ji Shubh Aarambh', template: 'ganesha_gold', badgeHi: 'श्री गणेशाय नमः', tag: 'ganesha' },
  4: { india: 'Guruvar Sai Baba / Vishnu Guru Kripa', template: 'sunrise_lotus', badgeHi: 'ॐ साईं राम', tag: 'guruvar' },
  5: { india: 'Shukravar Maa Lakshmi / Maa Durga Blessings', template: 'sunrise_lotus', badgeHi: 'जय माता दी', tag: 'devi' },
  6: { india: 'Shanivar Shani Dev & Hanuman Protection', template: 'shiva_kailash', badgeHi: 'जय शनि देव', tag: 'shanivar' },
  7: { india: 'Ravivar Surya Dev & Radha Krishna Morning', template: 'radha_krishna', badgeHi: 'राधे राधे', tag: 'krishna' },
};

const BUCKET_META = {
  india_morning: { region: 'india', category: 'morning', fallbackTemplate: 'sunrise_lotus' },
  india_bhakti: { region: 'india', category: 'bhakti', fallbackTemplate: 'saffron_bhakti' },
  india_suvichar: { region: 'india', category: 'suvichar', fallbackTemplate: 'parchment' },
  india_motivation: { region: 'india', category: 'motivation', fallbackTemplate: 'midnight' },
  india_festival: { region: 'india', category: 'festival', fallbackTemplate: 'festive_gold' },
  global_morning: { region: 'global', category: 'morning', fallbackTemplate: 'sunrise_lotus' },
  global_motivation: { region: 'global', category: 'motivation', fallbackTemplate: 'midnight' },
  global_mindset: { region: 'global', category: 'mindset', fallbackTemplate: 'sage_calm' },
  global_faith: { region: 'global', category: 'faith', fallbackTemplate: 'golden_horizon' },
  mena_duas: { region: 'mena', category: 'duas', fallbackTemplate: 'emerald_crescent' },
};

const DAILY_UNSPLASH_QUERIES = [
  { query: 'brass oil lamp warm bokeh', tags: ['india_bhakti', 'india_festival'] },
  { query: 'pink lotus water dew', tags: ['india_morning', 'india_suvichar'] },
  { query: 'marigold flowers soft light', tags: ['india_festival', 'india_morning'] },
  { query: 'misty mountain sunrise dark', tags: ['india_bhakti', 'india_motivation', 'global_motivation'] },
  { query: 'minimalist sunrise horizon', tags: ['global_morning', 'india_morning'] },
  { query: 'calm forest morning fog', tags: ['global_mindset', 'global_faith'] },
  { query: 'warm lantern night sky', tags: ['mena_duas', 'india_festival'] },
  { query: 'golden clouds dawn', tags: ['global_faith', 'global_morning'] },
  { query: 'quiet ocean sunrise', tags: ['global_morning', 'global_mindset'] },
  { query: 'minimalist workspace morning coffee', tags: ['global_mindset', 'global_motivation'] },
];

function resolveContentRoot(argv) {
  for (const arg of argv) {
    if (arg.startsWith('--root=')) return path.resolve(arg.slice(7).trim());
  }
  if (process.env.DINORA_CONTENT_ROOT) return path.resolve(process.env.DINORA_CONTENT_ROOT);
  if (fs.existsSync(path.resolve('feeds')) || fs.existsSync(path.resolve('dinora_feed_v1.json'))) {
    return process.cwd();
  }
  const localOutput = path.join(SCRIPT_DIR, 'output');
  if (fs.existsSync(localOutput)) return localOutput;
  return process.cwd();
}

function resolveCalendarPath(rootDir) {
  const candidates = [
    path.join(rootDir, 'scripts/festivals_calendar.json'),
    path.join(SCRIPT_DIR, 'festivals_calendar.json'),
    path.resolve(SCRIPT_DIR, '../../dinora_content_sync/scripts/festivals_calendar.json'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function getTodayIST() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

function getIsoWeekday(dateStr) {
  const day = new Date(`${dateStr}T12:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

function diffDays(fromStr, toStr) {
  const ms = new Date(`${toStr}T00:00:00Z`) - new Date(`${fromStr}T00:00:00Z`);
  return Math.round(ms / 86400000);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripJsonFences(raw) {
  const trimmed = String(raw || '').trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

function normalizePhotoUrl(rawUrl) {
  if (!rawUrl) return null;
  try {
    const url = new URL(rawUrl);
    url.searchParams.set('w', '800');
    url.searchParams.set('h', '1000');
    url.searchParams.set('fit', 'crop');
    url.searchParams.set('auto', 'format');
    url.searchParams.set('q', '80');
    return url.toString();
  } catch {
    return null;
  }
}

async function fetchFreshDailyPhotos(accessKey, existingUrls) {
  const photos = [];
  if (!accessKey) {
    console.warn('UNSPLASH_ACCESS_KEY not set; falling back to existing verified backgrounds.');
    return photos;
  }

  const dayIndex = Math.floor(Date.now() / 86400000);
  const selectedQueries = [
    DAILY_UNSPLASH_QUERIES[dayIndex % 4], // India aesthetic query
    DAILY_UNSPLASH_QUERIES[4 + (dayIndex % 3)], // Morning/Global/MENA query
    DAILY_UNSPLASH_QUERIES[7 + (dayIndex % 3)], // Dawn/Ocean/Mindset query
  ];
  const page = (dayIndex % 5) + 1;
  const seen = new Set(existingUrls);

  for (const item of selectedQueries) {
    const endpoint = new URL('https://api.unsplash.com/search/photos');
    endpoint.searchParams.set('query', item.query);
    endpoint.searchParams.set('orientation', 'portrait');
    endpoint.searchParams.set('per_page', '30');
    endpoint.searchParams.set('page', String(page));
    endpoint.searchParams.set('content_filter', 'high');
    try {
      const res = await fetch(endpoint, {
        headers: { Authorization: `Client-ID ${accessKey}`, 'Accept-Version': 'v1' },
      });
      if (!res.ok) {
        console.warn(`Daily Unsplash fetch "${item.query}" returned ${res.status}`);
        continue;
      }
      const data = await res.json();
      for (const photo of data.results || []) {
        const hdUrl = normalizePhotoUrl(photo?.urls?.raw || photo?.urls?.regular);
        if (!hdUrl || seen.has(hdUrl)) continue;
        seen.add(hdUrl);
        photos.push({ url: hdUrl, tags: item.tags });
      }
    } catch (err) {
      console.warn(`Daily Unsplash fetch error for "${item.query}": ${err.message}`);
    }
  }
  console.log(`Fetched ${photos.length} fresh Unsplash HD portrait photos for daily sync.`);
  return photos;
}

async function callGeminiWithFallback(apiKey, prompt) {
  let lastError = null;
  for (const model of GEMINI_MODELS) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.88 },
          }),
        });
        if (!res.ok) {
          const text = await res.text();
          lastError = new Error(`${model} HTTP ${res.status}: ${text.slice(0, 180)}`);
          await sleep(attempt * 2000);
          continue;
        }
        const data = await res.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        const parsed = JSON.parse(stripJsonFences(rawText));
        const items = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.quotes) ? parsed.quotes : null);
        if (items && items.length > 0) return items;
      } catch (err) {
        lastError = err;
      }
      await sleep(attempt * 1500);
    }
  }
  throw lastError || new Error('Gemini API failed across all models.');
}

function buildIndiaPrompt(today, weekday, dayTheme, activeFestivals) {
  const festivalNote = activeFestivals.length > 0
    ? `\nACTIVE FESTIVALS (${today}):\n${activeFestivals.map((f) => `- ${f.name} (${f.date}, langs: ${f.languages.join(',')}, template: "${f.templateId}", badge: "${f.badge}")`).join('\n')}\nAdd 1 festive wish per active festival language with bucket "india_festival", category "festival", and isFestival: true.`
    : '\nAlso add 2 uplifting auspicious celebration/gratitude quotes in "hi" and "en_in" with bucket "india_festival", category "festival", and isFestival: false.';

  return `Generate 12+ fresh, original Indian status quotes for Dinora date ${today} (ISO weekday ${weekday}).
Return ONLY a valid JSON array. Every item MUST include:
- "bucket": one of ["india_morning","india_bhakti","india_suvichar","india_motivation","india_festival"]
- "text": short heartfelt 1-2 lines (max 145 chars), natural native Hindi/Gujarati/Marathi or warm Indian English (NO robotic translations!)
- "author": null or short authentic name
- "category": matching the bucket ("morning"|"bhakti"|"suvichar"|"motivation"|"festival")
- "languageCode": one of ["hi","gu","mr","en_in"]
- "defaultTemplateId": one of ${JSON.stringify(VALID_TEMPLATES)}
- "dayOfWeek": ${weekday} ONLY for weekday bhakti quotes, else null
- "isFestival": boolean
- "regions": ["india"]
- "tags": 2-3 lowercase tags
- "deityOrMoodBadge": short fitting badge (e.g. "${dayTheme.badgeHi}") or null

QUOTA:
1. "india_bhakti" (${dayTheme.india}): 4 quotes — 1 each in "hi", "gu", "mr", "en_in" using "${dayTheme.template}" and tag "${dayTheme.tag}".
2. "india_morning": 4 quotes — 1 each in "hi", "gu", "mr", "en_in" using "sunrise_lotus" or "soft_dawn".
3. "india_suvichar": 2 quotes — 1 in "hi" and 1 in "gu" or "mr".
4. "india_motivation": 2 quotes — 1 in "en_in" and 1 in "hi" or "mr".${festivalNote}`;
}

function buildForeignPrompt(today, weekday) {
  const daySpecial = weekday === 5
    ? 'Today is Friday: make 1 of the "mena_duas" quotes a Jummah Mubarak blessing (category "jummah", dayOfWeek: 5, badge: "Jummah Mubarak").'
    : weekday === 7
    ? 'Today is Sunday: make 1 of the "global_faith" quotes a Sunday Grace blessing (category "faith", dayOfWeek: 7, regions: ["west"], badge: "Sunday Blessings").'
    : 'Include morning Dua & Sabr/Shukr wisdom in "mena_duas" and uplifting grace/gratitude in "global_faith".';

  return `Generate 12 fresh, authentic Western, Global & MENA English quotes for Dinora date ${today} (ISO weekday ${weekday}).
Return ONLY a valid JSON array. Every item MUST include:
- "bucket": one of ["global_morning","global_motivation","global_mindset","global_faith","mena_duas"]
- "text": crisp editorial 1-2 lines (max 145 chars), authentic modern voice
- "author": null or authentic attribution when accurate
- "category": one of ["morning","minimal","motivation","stoic","mindset","affirmations","faith","gratitude","duas","jummah","festival"]
- "languageCode": "en_global"
- "defaultTemplateId": one of ${JSON.stringify(VALID_TEMPLATES)}
- "dayOfWeek": null (except 5 for Jummah or 7 for Sunday faith)
- "isFestival": false
- "regions": non-empty array from ["west","global","mena"]
- "tags": 2-3 lowercase tags
- "deityOrMoodBadge": short optional mood badge or null

QUOTA (12 total):
1. "global_morning" (3 quotes, regions ["global","west"]): 2 "morning" + 1 "minimal".
2. "global_motivation" (3 quotes, regions ["global","west"]): 2 "motivation" + 1 "stoic".
3. "global_mindset" (2 quotes, regions ["west","global"]): 1 "mindset" + 1 "affirmations".
4. "global_faith" (2 quotes): 1 "faith" (regions ["west"]) + 1 "gratitude" (regions ["west","global"]).
5. "mena_duas" (2 quotes, regions ["mena"]): culturally rich Dua / Sabr / Jummah reflections using "emerald_crescent".
NOTE: ${daySpecial}`;
}

function resolveBucketId(raw) {
  const b = typeof raw.bucket === 'string' ? raw.bucket.trim().toLowerCase() : '';
  if (BUCKET_META[b]) return b;
  const regions = Array.isArray(raw.regions) ? raw.regions.map((r) => String(r).toLowerCase()) : [];
  const cat = String(raw.category || '').trim().toLowerCase();
  if (regions.includes('mena') || cat === 'duas' || cat === 'jummah') return 'mena_duas';
  if (regions.includes('india') || ['hi', 'gu', 'mr', 'en_in'].includes(raw.languageCode)) {
    return BUCKET_META[`india_${cat}`] ? `india_${cat}` : 'india_morning';
  }
  if (cat === 'faith' || cat === 'gratitude') return 'global_faith';
  if (cat === 'motivation') return 'global_motivation';
  if (cat === 'mindset' || cat === 'affirmations' || cat === 'stoic') return 'global_mindset';
  return 'global_morning';
}

function readBucketFile(filePath, bucketId) {
  if (!fs.existsSync(filePath)) {
    const meta = BUCKET_META[bucketId];
    return { version: 1, bucket: bucketId, region: meta.region, category: meta.category, quotes: [] };
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function pickBackgroundFor(bucketId, freshPhotos, fallbackUrls, cursorRef) {
  const unusedFresh = freshPhotos.find((p) => !p.used && p.tags.includes(bucketId))
    || freshPhotos.find((p) => !p.used);
  if (unusedFresh) {
    unusedFresh.used = true;
    return unusedFresh.url;
  }
  if (fallbackUrls.length === 0) return null;
  const url = fallbackUrls[cursorRef.idx % fallbackUrls.length];
  cursorRef.idx++;
  return url;
}

function sortNewestFirst(quotes) {
  return [...quotes].sort((a, b) => {
    const da = a.publishDate || '';
    const db = b.publishDate || '';
    if (da !== db) return db.localeCompare(da);
    return String(b.id || '').localeCompare(String(a.id || ''));
  });
}

async function main() {
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    console.error('Missing GEMINI_API_KEY secret.');
    process.exit(1);
  }

  const rootDir = resolveContentRoot(process.argv.slice(2));
  const feedsDir = path.join(rootDir, 'feeds');
  const feedPath = path.join(rootDir, 'dinora_feed_v1.json');
  fs.mkdirSync(feedsDir, { recursive: true });

  const today = getTodayIST();
  const weekday = getIsoWeekday(today);
  const dayTheme = WEEKDAY_THEMES[weekday];
  const calendarPath = resolveCalendarPath(rootDir);
  const calendar = calendarPath ? JSON.parse(fs.readFileSync(calendarPath, 'utf8')) : [];
  const activeFestivals = calendar.filter((f) => {
    const left = diffDays(today, f.date);
    return left >= 0 && left <= (f.leadDays ?? 3);
  });

  const existingBase = fs.existsSync(feedPath)
    ? JSON.parse(fs.readFileSync(feedPath, 'utf8'))
    : { version: 1, templates: [], quotes: [] };
  const bucketDocs = new Map();
  const seenIds = new Set();
  const seenTexts = new Set();
  const existingUrls = [];

  for (const bucketId of Object.keys(BUCKET_META)) {
    const doc = readBucketFile(path.join(feedsDir, `${bucketId}.json`), bucketId);
    const list = Array.isArray(doc.quotes) ? doc.quotes : [];
    for (const q of list) {
      if (q?.id) seenIds.add(q.id);
      if (q?.text) seenTexts.add(q.text.trim().toLowerCase());
      if (q?.backgroundImageUrl) existingUrls.push(q.backgroundImageUrl);
    }
    bucketDocs.set(bucketId, doc);
  }

  const freshPhotos = await fetchFreshDailyPhotos(process.env.UNSPLASH_ACCESS_KEY, existingUrls);
  const fallbackCursor = { idx: 0 };

  const [indiaGenerated, foreignGenerated] = await Promise.all([
    callGeminiWithFallback(geminiKey, buildIndiaPrompt(today, weekday, dayTheme, activeFestivals)),
    callGeminiWithFallback(geminiKey, buildForeignPrompt(today, weekday)),
  ]);

  const combined = [...indiaGenerated, ...foreignGenerated];
  const stamp = today.replaceAll('-', '');
  let addedIndia = 0;
  let addedForeign = 0;
  let seq = 1;
  const touchedBuckets = new Set();

  for (const raw of combined) {
    if (!raw || typeof raw.text !== 'string') continue;
    const text = raw.text.trim().replace(/\s+/g, ' ');
    const norm = text.toLowerCase();
    if (text.length < 12 || seenTexts.has(norm)) continue;

    const bucketId = resolveBucketId(raw);
    const meta = BUCKET_META[bucketId];
    let id = `ai_${stamp}_${String(seq).padStart(2, '0')}`;
    while (seenIds.has(id)) {
      seq++;
      id = `ai_${stamp}_${String(seq).padStart(2, '0')}`;
    }
    seq++;

    const lang = typeof raw.languageCode === 'string' && raw.languageCode.trim()
      ? raw.languageCode.trim().toLowerCase()
      : (meta.region === 'india' ? 'hi' : 'en_global');
    const tpl = VALID_TEMPLATES.includes(raw.defaultTemplateId) ? raw.defaultTemplateId : meta.fallbackTemplate;
    const regions = Array.isArray(raw.regions) && raw.regions.length > 0
      ? [...new Set(raw.regions.map((r) => String(r).trim().toLowerCase()))]
      : [meta.region];
    const bgUrl = pickBackgroundFor(bucketId, freshPhotos, existingUrls, fallbackCursor);

    const quote = {
      id,
      text,
      ...(typeof raw.author === 'string' && raw.author.trim() ? { author: raw.author.trim() } : {}),
      category: typeof raw.category === 'string' && raw.category.trim() ? raw.category.trim().toLowerCase() : meta.category,
      languageCode: lang,
      defaultTemplateId: tpl,
      publishDate: today,
      ...(Number.isInteger(Number(raw.dayOfWeek)) && Number(raw.dayOfWeek) >= 1 && Number(raw.dayOfWeek) <= 7
        ? { dayOfWeek: Number(raw.dayOfWeek) }
        : {}),
      isFestival: raw.isFestival === true,
      regions,
      tags: Array.isArray(raw.tags) && raw.tags.length > 0 ? raw.tags.map((t) => String(t).toLowerCase()) : [meta.category],
      ...(typeof raw.deityOrMoodBadge === 'string' && raw.deityOrMoodBadge.trim()
        ? { deityOrMoodBadge: raw.deityOrMoodBadge.trim() }
        : {}),
      textPlacement: 'bottom',
      ...(bgUrl ? { backgroundImageUrl: bgUrl } : {}),
    };

    const doc = bucketDocs.get(bucketId);
    doc.quotes = [quote, ...(Array.isArray(doc.quotes) ? doc.quotes : [])];
    seenIds.add(id);
    seenTexts.add(norm);
    touchedBuckets.add(bucketId);
    if (meta.region === 'india') addedIndia++;
    else addedForeign++;
  }

  const nowIso = new Date().toISOString();
  const indexBuckets = {};
  let totalQuotes = 0;

  for (const [bucketId, doc] of bucketDocs.entries()) {
    const rawList = doc.quotes || [];
    const trimmed = sortNewestFirst(rawList).slice(0, MAX_BUCKET_QUOTES);
    const wasTouched = touchedBuckets.has(bucketId) || trimmed.length !== rawList.length;
    const bucketUpdatedAt = wasTouched || !doc.updatedAt ? nowIso : doc.updatedAt;
    doc.quotes = trimmed;
    doc.count = trimmed.length;
    doc.updatedAt = bucketUpdatedAt;
    totalQuotes += trimmed.length;
    const outPath = path.join(feedsDir, `${bucketId}.json`);
    if (trimmed.length > 0 || wasTouched) {
      if (wasTouched || !fs.existsSync(outPath)) {
        fs.writeFileSync(outPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
      }
      indexBuckets[bucketId] = {
        path: `feeds/${bucketId}.json`,
        region: BUCKET_META[bucketId].region,
        category: BUCKET_META[bucketId].category,
        count: trimmed.length,
        updatedAt: bucketUpdatedAt,
      };
    }
  }

  const indexPayload = { version: 1, updatedAt: nowIso, totalQuotes, buckets: indexBuckets };
  fs.writeFileSync(path.join(feedsDir, 'index.json'), `${JSON.stringify(indexPayload, null, 2)}\n`, 'utf8');

  // Update balanced dinora_feed_v1.json highlight slice (60 quotes across India & Foreign buckets).
  const slice = [];
  const sliceIds = new Set();
  for (let round = 0; round < 8 && slice.length < BASE_SLICE_SIZE; round++) {
    for (const bucketId of Object.keys(BUCKET_META)) {
      if (slice.length >= BASE_SLICE_SIZE) break;
      const list = bucketDocs.get(bucketId)?.quotes || [];
      if (round >= list.length) continue;
      const item = list[round];
      if (!item?.id || sliceIds.has(item.id)) continue;
      sliceIds.add(item.id);
      slice.push(item);
    }
  }

  const basePayload = {
    version: 1,
    updatedAt: nowIso,
    templates: Array.isArray(existingBase.templates) ? existingBase.templates : [],
    quotes: slice.length > 0 ? slice : (existingBase.quotes || []),
  };
  fs.writeFileSync(feedPath, `${JSON.stringify(basePayload, null, 2)}\n`, 'utf8');

  console.log(`Daily sync ${today}: added ${addedIndia} India + ${addedForeign} Foreign quotes. Total across buckets: ${totalQuotes}.`);

  const purgePaths = ['dinora_feed_v1.json', 'feeds/index.json', ...[...touchedBuckets].map((b) => `feeds/${b}.json`)];
  await Promise.all(purgePaths.map((p) => fetch(`${PURGE_API_BASE}${p}`).catch(() => {})));
  console.log(`Purged jsDelivr CDN cache for ${purgePaths.length} endpoints.`);
}

main().catch((err) => {
  console.error('generate_daily_feed failed:', err);
  process.exit(1);
});
