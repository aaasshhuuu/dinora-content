import fs from 'node:fs';
import path from 'node:path';

const API_KEY = process.env.GEMINI_API_KEY;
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
  return day === 0 ? 7 : day; // 1 = Mon .. 7 = Sun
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

const today = getTodayIST();
const weekday = getIsoWeekday(today);
const dayTheme = WEEKDAY_THEMES[weekday];

const feed = JSON.parse(fs.readFileSync(FEED_PATH, 'utf8'));
const calendar = JSON.parse(fs.readFileSync(CALENDAR_PATH, 'utf8'));

const activeFestivals = calendar.filter((f) => {
  const daysLeft = diffDays(today, f.date);
  return daysLeft >= 0 && daysLeft <= (f.leadDays ?? 3);
});

const validTemplateIds = [
  'parchment', 'soft_dawn', 'midnight', 'sage_calm', 'terracotta', 'minimal_pure',
  'saffron_bhakti', 'shiva_kailash', 'sunrise_lotus', 'emerald_crescent', 'golden_horizon',
  'ganesha_gold', 'radha_krishna', 'uttarayan_kites',
  ...(feed.templates || []).map((t) => t.id),
];

const festivalInstructions = activeFestivals.length
  ? `UPCOMING FESTIVALS ACTIVE TODAY (${today}):
${activeFestivals.map((f) => `- ${f.name} on ${f.date} (regions: ${f.regions.join(',')}, languages: ${f.languages.join(',')}, templateId: "${f.templateId}", badge: "${f.badge}", tags: ${JSON.stringify(f.tags)})`).join('\n')}
Generate 1 heartfelt festival wish per active festival language with "isFestival": true and "category": "festival".`
  : 'No major festival within lead window today; focus on crisp daily quotes.';

const extraRegionalDayNote =
  weekday === 5 ? 'Today is Friday: include 1 Jummah Mubarak quote for region "mena" (category "jummah", template "emerald_crescent").'
  : weekday === 7 ? 'Today is Sunday: include 1 Sunday Faith & Grace blessing for region "west" (category "faith", template "golden_horizon").'
  : 'Include 1 uplifting peace/gratitude quote for "mena" ("emerald_crescent") and 1 calm morning mindset quote for "west" ("golden_horizon").';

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

DAILY QUOTA TO GENERATE:
1. India (${dayTheme.india}): 1 Bhakti Good Morning quote EACH in "hi", "gu", "mr", and "en_in" using template "${dayTheme.template}" and tag "${dayTheme.tag}".
2. India Suvichar / Family Morning: 1 warm Suvichar/Motivation quote EACH in "hi", "gu", "mr" using "sunrise_lotus" or "parchment".
3. Global & Regional: ${extraRegionalDayNote} Plus 1 universal Good Morning / Affirmation quote in "en_global" for ["west","global"].
4. ${festivalInstructions}`;

const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${API_KEY}`;
const res = await fetch(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.85 },
  }),
});

if (!res.ok) {
  console.error('Gemini API error:', res.status, await res.text());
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

const validNewQuotes = generated.filter((q) => {
  if (!q || typeof q.id !== 'string' || typeof q.text !== 'string' || !q.languageCode || !q.category) return false;
  const norm = q.text.trim().toLowerCase();
  if (norm.length < 10 || seenIds.has(q.id) || seenTexts.has(norm)) return false;
  if (!validTemplateIds.includes(q.defaultTemplateId)) q.defaultTemplateId = 'sunrise_lotus';
  q.publishDate = today;
  seenIds.add(q.id);
  seenTexts.add(norm);
  return true;
});

// Keep quotes from the last 45 days + any future-scheduled/evergreen quotes
const prunedOld = existingQuotes.filter((q) => {
  if (!q.publishDate) return true;
  return diffDays(q.publishDate, today) <= 45;
});

feed.quotes = [...validNewQuotes, ...prunedOld];
feed.updatedAt = new Date().toISOString();

fs.writeFileSync(FEED_PATH, `${JSON.stringify(feed, null, 2)}\n`, 'utf8');
console.log(`Added ${validNewQuotes.length} quotes for ${today} (active festivals: ${activeFestivals.map((f) => f.name).join(', ') || 'none'}). Total quotes: ${feed.quotes.length}`);

// Best-effort jsDelivr CDN cache purge
await fetch(PURGE_URL).catch(() => {});
