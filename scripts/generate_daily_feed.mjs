import fs from 'node:fs';
import path from 'node:path';

const API_KEY = process.env.GEMINI_API_KEY;
const UNSPLASH_KEY = process.env.UNSPLASH_ACCESS_KEY || '';
if (!API_KEY) {
  console.error('Missing GEMINI_API_KEY secret.');
  process.exit(1);
}

const FEED_PATH = path.resolve('dinora_feed_v1.json');
const CALENDAR_PATH = path.resolve('scripts/festivals_calendar.json');
const PURGE_URL = 'https://purge.jsdelivr.net/gh/aaasshhuuu/dinora-content@main/dinora_feed_v1.json';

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

const WEEKDAY_THEMES = {
  1: { india: 'Somvar Mahadev / Lord Shiva Suprabhat', template: 'shiva_kailash', badgeHi: 'ॐ नमः शिवाय', tag: 'mahadev' },
  2: { india: 'Mangalvar Hanuman Ji Bajrangbali Blessings', template: 'saffron_bhakti', badgeHi: 'जय बजरंगबली', tag: 'hanuman' },
  3: { india: 'Budhvar Ganesh Ji Shubh Aarambh', template: 'ganesha_gold', badgeHi: 'श्री गणेशाय नमः', tag: 'ganesha' },
  4: { india: 'Guruvar Sai Baba / Vishnu Guru Kripa', template: 'sunrise_lotus', badgeHi: 'ॐ साईं राम', tag: 'guruvar' },
  5: { india: 'Shukravar Maa Lakshmi / Maa Durga Blessings', template: 'sunrise_lotus', badgeHi: 'जय माता दी', tag: 'devi' },
  6: { india: 'Shanivar Shani Dev & Hanuman Protection', template: 'shiva_kailash', badgeHi: 'जय शनि देव', tag: 'shanivar' },
  7: { india: 'Ravivar Surya Dev & Radha Krishna Morning', template: 'radha_krishna', badgeHi: 'राधे राधे', tag: 'krishna' },
};

const CURATED_BHAKTI_TEMPLATES = new Set([
  'shiva_kailash',
  'saffron_bhakti',
  'ganesha_gold',
  'radha_krishna',
]);

async function fetchUniqueUnsplashPhoto(query, usedUrls, pageSeed) {
  if (!UNSPLASH_KEY || !query || typeof query !== 'string') return null;
  const page = (pageSeed % 5) + 1;
  const searchUrl =
    `https://api.unsplash.com/search/photos?query=${encodeURIComponent(query.trim())}` +
    `&orientation=portrait&content_filter=high&per_page=12&page=${page}`;

  try {
    const res = await fetch(searchUrl, {
      headers: {
        Authorization: `Client-ID ${UNSPLASH_KEY}`,
        'Accept-Version': 'v1',
      },
    });
    if (!res.ok) {
      console.warn(`Unsplash search failed (${res.status}) for query: ${query}`);
      return null;
    }
    const json = await res.json();
    const results = Array.isArray(json.results) ? json.results : [];

    for (const photo of results) {
      const baseUrl = photo?.urls?.raw;
      const candidate = baseUrl
        ? `${baseUrl}&w=800&h=1000&fit=crop&auto=format&q=80`
        : photo?.urls?.regular;
      const dedupeKey = photo?.id || candidate;
      if (candidate && dedupeKey && !usedUrls.has(dedupeKey) && !usedUrls.has(candidate)) {
        usedUrls.add(dedupeKey);
        usedUrls.add(candidate);
        return candidate;
      }
    }
  } catch {
    return null;
  }
  return null;
}

const today = getTodayIST();
const weekday = getIsoWeekday(today);
const dayTheme = WEEKDAY_THEMES[weekday];
const daySeed = Number(today.replaceAll('-', ''));

const feed = JSON.parse(fs.readFileSync(FEED_PATH, 'utf8'));
const calendar = JSON.parse(fs.readFileSync(CALENDAR_PATH, 'utf8'));

const activeFestivals = calendar.filter((f) => {
  const daysLeft = diffDays(today, f.date);
  return daysLeft >= 0 && daysLeft <= (f.leadDays ?? 3);
});

const validTemplateIds = [
  'parchment', 'soft_dawn', 'midnight', 'sage_calm', 'terracotta', 'minimal_pure',
  'saffron_bhakti', 'shiva_kailash', 'ganesha_gold', 'radha_krishna', 'sunrise_lotus',
  'uttarayan_kites', 'emerald_crescent', 'golden_horizon', 'winter_linen', 'new_year_noir',
  ...(feed.templates || []).map((t) => t.id),
];

const festivalInstructions = activeFestivals.length
  ? `UPCOMING FESTIVALS ACTIVE TODAY (${today}):
${activeFestivals.map((f) => `- ${f.name} on ${f.date} (regions: ${f.regions.join(',')}, languages: ${f.languages.join(',')}, templateId: "${f.templateId}", badge: "${f.badge}", tags: ${JSON.stringify(f.tags)})`).join('\n')}
Generate 1 heartfelt festival wish per active festival language with "isFestival": true, "category": "festival", and a vivid 2-3 word English "imageQuery" matching the festival (e.g. "warm christmas lights", "gold fireworks night", "colorful kites sky").`
  : 'No major festival within lead window today; focus on crisp daily quotes.';

const extraRegionalDayNote =
  weekday === 5 ? 'Today is Friday: include 1 Jummah Mubarak quote for region "mena" (category "jummah", template "emerald_crescent", imageQuery "islamic lantern night").'
  : weekday === 7 ? 'Today is Sunday: include 1 Sunday Faith & Grace blessing for region "west" (category "faith", template "golden_horizon", imageQuery "golden sunlight clouds").'
  : 'Include 1 uplifting peace/gratitude quote for "mena" ("emerald_crescent", imageQuery "crescent moon night sky") and 1 calm morning mindset quote for "west" ("golden_horizon", imageQuery "minimalist sunrise hills").';

const prompt = `Generate fresh, original, culturally authentic daily status quotes for Dinora for date ${today} (ISO weekday ${weekday}).
Return ONLY a valid JSON array of quote objects. Each object MUST have:
- "id": unique string starting with "ai_${today.replaceAll('-', '')}_"
- "text": short, heartfelt, 1 to 2 lines (max 135 characters), native script for hi/gu/mr (natural warm Hindi/Gujarati/Marathi — NOT robotic literal translations!)
- "author": optional short string or null
- "category": one of ["morning","bhakti","suvichar","motivation","festival","affirmations","mindset","faith","stoic","gratitude","duas","jummah","minimal"]
- "languageCode": one of ["hi","gu","mr","en_in","en_global"]
- "defaultTemplateId": one of ${JSON.stringify(validTemplateIds)}
- "publishDate": "${today}"
- "dayOfWeek": ${weekday} (only for weekday-specific Bhakti/Jummah/Sunday quotes, otherwise null)
- "isFestival": boolean
- "regions": non-empty array from ["india","west","mena","global"]
- "tags": 2-3 lowercase tags
- "deityOrMoodBadge": optional short culturally fitting badge (e.g. "${dayTheme.badgeHi}") or null
- "imageQuery": simple 2-3 word English Unsplash photo query for a clean aesthetic vertical background (e.g. "golden sunrise lake", "pink lotus dew", "warm morning chai", "misty mountains dawn", "marigold flowers glow", "soft rose sunlight"). Set null for Hindu deity Bhakti quotes so curated devotional artwork is used.

DAILY QUOTA TO GENERATE:
1. India (${dayTheme.india}): 1 Bhakti Good Morning quote EACH in "hi", "gu", "mr", and "en_in" using template "${dayTheme.template}", tag "${dayTheme.tag}", and "imageQuery": null.
2. India Suvichar / Family Morning: 1 warm Suvichar/Motivation quote EACH in "hi", "gu", "mr" using "sunrise_lotus" or "parchment" with a unique scenic "imageQuery" for each.
3. Global & Regional: ${extraRegionalDayNote} Plus 1 universal Good Morning / Affirmation quote in "en_global" for ["west","global"] with a fresh aesthetic "imageQuery".
4. ${festivalInstructions}`;

const MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash'];
let res;

outer: for (let attempt = 1; attempt <= 3; attempt++) {
  for (const model of MODELS) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${API_KEY}`;
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.85 },
      }),
    });
    if (res.ok) {
      console.log(`Generated quotes using ${model} (attempt ${attempt}).`);
      break outer;
    }
    console.warn(`${model} returned ${res.status} on attempt ${attempt}.`);
    if (res.status !== 503 && res.status !== 429 && res.status !== 404) break outer;
  }
  if (attempt < 3) {
    const waitMs = attempt * 15000;
    console.warn(`All models busy, retrying in ${waitMs / 1000}s...`);
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

if (!res || !res.ok) {
  console.error('Gemini API error:', res?.status, res ? await res.text() : 'no response');
  process.exit(1);
}

const data = await res.json();
const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
const generated = JSON.parse(rawText);

if (!Array.isArray(generated) || generated.length === 0) {
  console.error('Gemini returned empty or invalid JSON array.');
  process.exit(1);
}

const existingQuotes = Array.isArray(feed.quotes) ? feed.quotes : [];
const seenIds = new Set(existingQuotes.map((q) => q.id));
const seenTexts = new Set(existingQuotes.map((q) => (q.text || '').trim().toLowerCase()));
const usedPhotoUrls = new Set(
  existingQuotes.map((q) => q.backgroundImageUrl).filter(Boolean),
);

const validNewQuotes = [];
let photoCount = 0;

for (let i = 0; i < generated.length; i++) {
  const q = generated[i];
  if (!q || typeof q.id !== 'string' || typeof q.text !== 'string' || !q.languageCode || !q.category) continue;
  const norm = q.text.trim().toLowerCase();
  if (norm.length < 10 || seenIds.has(q.id) || seenTexts.has(norm)) continue;
  if (!validTemplateIds.includes(q.defaultTemplateId)) q.defaultTemplateId = 'sunrise_lotus';

  const isCuratedBhakti =
    q.category === 'bhakti' && CURATED_BHAKTI_TEMPLATES.has(q.defaultTemplateId);

  if (!isCuratedBhakti && q.imageQuery) {
    const photoUrl = await fetchUniqueUnsplashPhoto(q.imageQuery, usedPhotoUrls, daySeed + i);
    if (photoUrl) {
      q.backgroundImageUrl = photoUrl;
      photoCount++;
    }
  }

  delete q.imageQuery;
  q.publishDate = today;
  seenIds.add(q.id);
  seenTexts.add(norm);
  validNewQuotes.push(q);
}

const prunedOld = existingQuotes.filter((q) => {
  if (!q.publishDate) return true;
  return diffDays(q.publishDate, today) <= 45;
});

feed.quotes = [...validNewQuotes, ...prunedOld];
feed.updatedAt = new Date().toISOString();

fs.writeFileSync(FEED_PATH, `${JSON.stringify(feed, null, 2)}\n`, 'utf8');
console.log(`Added ${validNewQuotes.length} quotes (${photoCount} with unique Unsplash HD backgrounds) for ${today}. Total: ${feed.quotes.length}`);

await fetch(PURGE_URL).catch(() => {});
