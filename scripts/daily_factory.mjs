import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CDN_BASE,
  FALLBACK_GEMINI_MODELS,
  GEMINI_MODELS,
  HISTORY_RETENTION_DAYS,
  callGeminiGrounded,
  callGeminiJson,
  createRealAudioRotator,
  diffDays,
  extractOpening,
  fetchLiveIndiaHeadlines,
  generateFluxImage,
  getIstDateInfo,
  hasFfmpeg,
  normalizeTextKey,
  pruneOldMediaDates,
  purgeJsdelivr,
  readJsonSafe,
  renderRealAudioVideoMp4,
  resolveGeminiModels,
  resolveLocalMediaPath,
  runWithConcurrency,
  startTimer,
  syncSuperAppManifest,
  verifySavedImage,
  writeJsonPretty,
} from './lib/shared_utils.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

const MAX_MAIN_FEED_ITEMS = 450;
const MAX_SPLIT_FEED_ITEMS = 200;
const MAX_BUCKET_ITEMS = 150;
const MEDIA_RETENTION_DAYS = 21;
const PROMPT_HISTORY_LIMIT = 20;

const VALID_TEMPLATES = new Set([
  'parchment',
  'soft_dawn',
  'midnight',
  'sage_calm',
  'terracotta',
  'minimal_pure',
  'saffron_bhakti',
  'shiva_kailash',
  'sunrise_lotus',
  'emerald_crescent',
  'golden_horizon',
  'festive_gold',
  'monsoon_mist',
  'winter_linen',
  'new_year_noir',
  'ganesha_gold',
  'radha_krishna',
  'uttarayan_kites',
]);

const VALID_INDIA_CATEGORIES = new Set(['morning', 'bhakti', 'suvichar', 'motivation', 'festival']);
const VALID_GLOBAL_CATEGORIES = new Set([
  'morning',
  'mindset',
  'gratitude',
  'motivation',
  'minimal',
  'affirmations',
  'faith',
  'stoic',
]);
const VALID_FAITH_TAGS = new Set(['all', 'hindu', 'muslim', 'sikh', 'christian', 'jain', 'buddhist']);

const VALID_INDIAN_STATES = new Set([
  'GJ', 'MH', 'UP', 'BR', 'RJ', 'MP', 'PB', 'HR', 'DL', 'WB',
  'TN', 'TE', 'AP', 'KA', 'KL', 'OR', 'AS', 'JH', 'CG', 'UK',
  'HP', 'JK', 'OTHER',
]);

const PAN_INDIA_STATES = [
  'UP', 'BR', 'RJ', 'MP', 'DL', 'HR', 'GJ', 'MH', 'PB', 'WB',
  'TN', 'TE', 'AP', 'KA', 'KL', 'OR', 'AS', 'JH', 'CG', 'UK', 'HP', 'JK', 'OTHER',
];

const INDIA_LANG_STATES = {
  hi: ['UP', 'BR', 'RJ', 'MP', 'DL', 'HR', 'JH', 'CG', 'UK', 'HP'],
  gu: ['GJ'],
  mr: ['MH'],
  pa: ['PB', 'HR', 'DL', 'HP'],
  ur: ['UP', 'DL', 'TE', 'JK', 'MH'],
  bn: ['WB', 'AS'],
  ta: ['TN'],
  en_in: ['MH', 'KA', 'TN', 'DL', 'GJ', 'TE', 'WB', 'OTHER'],
};

const PILLAR_TO_AUDIO = {
  billionaire_mindset: 'billionaire',
  legends_biography: 'biography',
  life_reality: 'reality',
  bhakti_daily: 'bhakti',
  morning_festival: 'morning',
};

const LEGENDS_POOL = [
  {
    id: 'ratan_tata',
    name: 'Ratan Tata',
    region: 'india',
    langs: ['en_in', 'hi'],
    visualCue: 'sleek classic automobile silhouette beside rain-streaked glass window in a quiet dark Bombay architectural studio, warm amber architectural rim lighting',
  },
  {
    id: 'dhirubhai_ambani',
    name: 'Dhirubhai Ambani',
    region: 'india',
    langs: ['hi', 'gu'],
    visualCue: 'vintage Indian textile spinning mill golden dust beams illuminating woven silk threads and brass ledger desk, dramatic warm chiaroscuro',
  },
  {
    id: 'apj_kalam',
    name: 'APJ Abdul Kalam',
    region: 'india',
    langs: ['en_in', 'hi'],
    visualCue: 'vintage aerospace rocket engineering blueprints spread on a dark wooden desk beside a glowing warm brass desk lamp at dawn, coastal sky through window',
  },
  {
    id: 'chanakya',
    name: 'Chanakya',
    region: 'india',
    langs: ['hi', 'mr'],
    visualCue: 'ancient rolled palm-leaf manuscripts and carved stone chess piece on dark slate beside a flickering brass oil lamp, moody deep shadow',
  },
  {
    id: 'elon_musk',
    name: 'Elon Musk',
    region: 'global',
    langs: ['en_global'],
    visualCue: 'dramatic twilight rocket launchpad structure in desert mist under deep indigo stars, crisp minimalist dark editorial framing',
  },
  {
    id: 'steve_jobs',
    name: 'Steve Jobs',
    region: 'global',
    langs: ['en_global'],
    visualCue: 'minimalist matte black and brushed aluminum geometric desk monolith under a single sharp gallery spotlight on dark stone',
  },
  {
    id: 'warren_buffett',
    name: 'Warren Buffett',
    region: 'global',
    langs: ['en_global'],
    visualCue: 'quiet timeless walnut library desk with leather-bound financial ledgers and fountain pen bathed in cool Omaha winter window light',
  },
  {
    id: 'marcus_aurelius',
    name: 'Marcus Aurelius',
    region: 'global',
    langs: ['en_global'],
    visualCue: 'weathered carved marble Roman column and glowing beeswax candle beside parchment journal inside a misty winter frontier tent at night',
  },
];

const CRAFTO_VISUAL_STYLES = [
  {
    id: 'glossy_3d',
    name: 'Glossy 3D Devotional Art',
    cue: 'glossy 3D Indian Crafto devotional digital art, soft volumetric golden rim lighting, rich luminous bokeh',
  },
  {
    id: 'temple_courtyard',
    name: 'Radiant Temple Courtyard',
    cue: 'radiant carved sandstone Indian temple courtyard bathed in warm golden-hour sunbeams and gentle incense glow',
  },
  {
    id: 'tanjore_gold',
    name: 'Glowing Tanjore Gold Frame',
    cue: 'glowing traditional Tanjore antique gold-leaf framed rich aesthetic, deep jewel tones, warm sanctum lamp radiance',
  },
  {
    id: 'marigold_parchment',
    name: 'Festive Marigold Floral Art',
    cue: 'festive marigold and rose-petal floral frame with warm brass accents and luminous golden dawn sparkles',
  },
  {
    id: 'moonlight_lantern',
    name: 'Luminous Moonlight Lantern',
    cue: 'luminous deep twilight sky with glowing ornate brass lanterns, calm ethereal mist and floating golden particles',
  },
  {
    id: 'lotus_sanctum',
    name: 'Sacred Lotus Dawn Reflections',
    cue: 'serene sacred water reflections with dew-kissed lotus blossoms, warm brass diya glow and soft morning mist',
  },
];

const WEEKDAY_NAMES_HI = ['रविवार', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'];
const WEEKDAY_NAMES_GU = ['રવિવાર', 'સોમવાર', 'મંગળવાર', 'બુધવાર', 'ગુરુવાર', 'શુક્રવાર', 'શનિવાર'];
const WEEKDAY_NAMES_MR = ['रविवार', 'सोमवार', 'मंगळवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'];
const WEEKDAY_NAMES_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const HINDU_WEEKDAY_THEMES = {
  0: {
    name: 'Ravivar Surya Dev',
    templateId: 'saffron_bhakti',
    badgeHi: 'ॐ सूर्याय नमः',
    badgeEn: 'Om Suryaya Namah',
    tag: 'surya',
    scenes: [
      'radiant golden Surya Dev sun rising over carved stone Ganga ghats, sacred brass kalash offering water with marigold garlands',
      'luminous amber sunbeams illuminating ancient sun-temple sandstone arches, glowing brass diya and crimson hibiscus blossoms',
    ],
  },
  1: {
    name: 'Somwar Mahadev',
    templateId: 'shiva_kailash',
    badgeHi: 'ॐ नमः शिवाय',
    badgeEn: 'Har Har Mahadev',
    tag: 'mahadev',
    scenes: [
      'majestic snow-capped Kailash peaks under cosmic indigo twilight, luminous crescent moon glow, sacred trishul silhouette and brass diya with belpatra leaves',
      'serene stone Shiva temple courtyard in misty dawn mountains, glowing brass oil lamp, fresh bilva leaves and damru silhouette',
    ],
  },
  2: {
    name: 'Mangalwar Hanuman',
    templateId: 'saffron_bhakti',
    badgeHi: 'जय बजरंगबली',
    badgeEn: 'Jai Bajrangbali',
    tag: 'hanuman',
    scenes: [
      'rich vermilion sindoor saffron and temple gold atmosphere, ornate hanging brass temple bells, glowing diya and floating marigold petals',
      'radiant golden-saffron temple sanctum doorway, sacred gada silhouette in warm light rays, fresh orange marigold toran and brass lamps',
    ],
  },
  3: {
    name: 'Budhwar Ganesh',
    templateId: 'ganesha_gold',
    badgeHi: 'श्री गणेशाय नमः',
    badgeEn: 'Ganpati Bappa Morya',
    tag: 'ganesh',
    scenes: [
      'royal deep maroon and antique gold temple mandap, glowing brass lamps, pink lotus blossoms and fresh green durva grass in foreground',
      'warm festive crimson-gold courtyard arch with carved brass Ganesha kalash, glowing modak thali lamp and marigold petals',
    ],
  },
  4: {
    name: 'Guruwar Vishnu & Sai',
    templateId: 'sunrise_lotus',
    badgeHi: 'ॐ साईं राम',
    badgeEn: 'Om Namo Bhagavate',
    tag: 'vishnu',
    scenes: [
      'serene golden-yellow temple courtyard at dawn, blooming yellow lotus on tranquil water, glowing brass diya and sandalwood incense smoke',
      'warm turmeric-gold and ivory marble temple veranda bathed in morning sunlight, tulsi leaves in ornate brass pot and marigold flowers',
    ],
  },
  5: {
    name: 'Shukrawar Maa Lakshmi',
    templateId: 'saffron_bhakti',
    badgeHi: 'जय माँ लक्ष्मी',
    badgeEn: 'Jai Maa Lakshmi',
    tag: 'lakshmi',
    scenes: [
      'divine glowing pink lotus flowers floating on serene dark reflective water, warm golden brass oil lamps and soft crimson-saffron aura',
      'royal ruby-red and antique gold temple arch adorned with fresh pink lotus garlands, glowing diya thali and delicate golden light dust',
    ],
  },
  6: {
    name: 'Shaniwar Devotion',
    templateId: 'shiva_kailash',
    badgeHi: 'जय शनि देव',
    badgeEn: 'Jai Shani Dev',
    tag: 'shani',
    scenes: [
      'deep midnight sapphire and obsidian stone temple niche, warm glowing mustard-oil brass diya flame casting golden reflections under starry night sky',
      'serene deep indigo temple courtyard at dawn with sacred peepal tree silhouette, glowing brass oil lamp and calm twilight stars',
    ],
  },
};

const BILLIONAIRE_FALLBACK_SCENES = [
  'dark obsidian marble study desk with warm tungsten architect lamp casting crisp light across matte black notebook and espresso cup, luxury penthouse night skyline outside',
  'minimalist matte charcoal boardroom overlooking misty city towers at blue hour, dramatic chiaroscuro light beam, understated dark luxury photography',
  'handcrafted dark walnut chessboard in moody spotlight against deep obsidian background, crisp reflections and quiet strategic atmosphere',
  'sleek brushed-steel architectural library stairs bathed in low warm golden spotlight amid deep midnight shadows',
  'classic mechanical chronograph watch resting beside dark leather portfolio on slate stone under warm architectural light',
  'private midnight rooftop terrace overlooking distant city lights through calm drizzle, understated dark editorial aesthetic',
  'monolithic concrete gallery corridor lit by sharp warm vertical sunbeam across deep charcoal shadows',
];

const REALITY_FALLBACK_SCENES = [
  'solitary wooden bench under a warm amber streetlamp in gentle evening mist, wet cobblestone reflections, quiet raw emotional realism',
  'rain-streaked train window at twilight overlooking blurred city lights, warm clay kulhad chai cup on dark wooden ledge, atmospheric solitude',
  'quiet misty mountain highway fading into soft slate twilight fog, dramatic negative space, raw contemplative photography',
  'empty stone pier extending into mirror-still dark dusk lake under quiet silver-blue clouds, understated emotional stillness',
  'lone empty wooden chair beside rain-beaded vintage window looking out onto dark monsoon street',
  'flickering warm lantern resting beside weathered stone steps in cool autumn night fog',
  'quiet midnight railway platform illuminated by soft amber lamp reflecting on wet slate tiles',
];

const MORNING_INDIA_SCENES = [
  'vibrant Indian morning sunrise over misty lotus pond, dew-kissed pink and white lotus blossoms, glowing brass diya and marigold garland on carved wood balcony',
  'radiant golden dawn over serene Indian river ghats, copper suraj-arghya kalash, fresh hibiscus and jasmine blossoms catching warm amber sunbeams',
  'colourful Indian courtyard morning at sunrise, ornate jharokha arch overlooking golden horizon mist, brass tea kettle and fresh marigold petals',
  'luminous saffron-gold morning sky above tranquil temple lake, blooming water lilies, gentle mist and glowing sunrise rays',
  'serene dew-dropped tulsi courtyard at golden sunrise, warm brass morning lamp and drifting jasmine petals',
  'peaceful Himalayan foothills awash in warm saffron first light, mist curling across quiet terraced valley',
  'bright dawn sunlight filtering through carved wooden veranda arches onto brass teacup and fresh rose blossoms',
];

const MUSLIM_DAILY_SCENES_NORMAL = [
  'serene emerald green and antique gold geometric arch window overlooking calm dawn horizon, warm glowing ornate brass fanous lantern and misty morning rays',
  'peaceful turquoise-emerald marble mosque veranda at Fajr dawn, glowing golden latticework lantern, crescent sliver in tranquil sky and soft warm glow',
];

const MUSLIM_DAILY_SCENES_FRIDAY = [
  'festive emerald green and antique gold mosque courtyard arch for Jumma Mubarak, glowing ornate brass lanterns, luminous crescent moon in dawn sky and floating golden particles',
  'grand radiant emerald-teal arched colonnade bathed in golden Friday dawn light, warm hanging crystal-brass fanous lamps and peaceful crescent sky',
];

const SIKH_DAILY_SCENES = [
  'golden marble Gurudwara dome reflection shimmering on tranquil sacred sarovar water at sunrise, warm amber-saffron dawn sky glow and soft morning mist',
  'peaceful white-and-gold marble colonnade beside serene holy sarovar at sunrise, gentle golden ripples, glowing dawn horizon and soft sunbeams',
];

export function isAllowedDailyMediaUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  const lower = url.trim().toLowerCase();
  if (lower.includes('unsplash.com') || lower.includes('pexels.com')) return false;
  if (lower.includes('_bed.mp3')) return false;
  const isOwnRepo =
    lower.startsWith(CDN_BASE.toLowerCase()) ||
    lower.startsWith('https://raw.githubusercontent.com/aaasshhuuu/dinora-content/');
  return isOwnRepo && lower.includes('/media/daily/');
}

export function isLegacySineAudioUrl(url) {
  return typeof url === 'string' && url.trim().toLowerCase().includes('_bed.mp3');
}

function pruneThemesHistoryEntries(entries, todayIst) {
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

async function loadThemesHistory(repoRoot, todayIst) {
  const historyPath = path.join(repoRoot, 'history', 'used_themes.json');
  const raw = await readJsonSafe(historyPath, { version: 1, retentionDays: HISTORY_RETENTION_DAYS, entries: [] });
  const pruned = pruneThemesHistoryEntries(raw?.entries, todayIst);
  const recentEntries = pruned.filter((e) => e.date !== todayIst).slice(-PROMPT_HISTORY_LIMIT);
  return { historyPath, entries: pruned, recentEntries };
}

function buildUpdatedThemesHistory({ entries, istInfo, styleChoice, newQuotes, radarEvents }) {
  const eventTitles = [...new Set((radarEvents || []).map((e) => String(e.title || '').trim()).filter(Boolean))];
  const legendsUsed = [...new Set(newQuotes.filter((q) => q.pillar === 'legends_biography' && q.author).map((q) => q.author))];
  const visualPrompts = newQuotes.map((q) => ({
    id: q.id,
    pillar: q.pillar,
    promptSummary: String(q._artPrompt || '').slice(0, 170),
  }));
  const quoteOpenings = newQuotes.map((q) => ({
    pillar: q.pillar,
    languageCode: q.languageCode,
    opening: extractOpening(q.text),
  }));

  const todayEntry = {
    date: istInfo.dateStr,
    visualStyleId: styleChoice.id,
    visualStyleName: styleChoice.name,
    eventTitles,
    legendsUsed,
    visualPrompts,
    quoteOpenings,
  };

  const merged = pruneThemesHistoryEntries(
    [...entries.filter((e) => e.date !== istInfo.dateStr), todayEntry],
    istInfo.dateStr,
  );
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    retentionDays: HISTORY_RETENTION_DAYS,
    entries: merged,
  };
}

async function loadActiveCalendarFestivals(todayIst) {
  const calendarPath = path.join(SCRIPT_DIR, 'festivals_calendar.json');
  const calendar = await readJsonSafe(calendarPath, []);
  if (!Array.isArray(calendar)) return [];
  return calendar.filter((item) => {
    if (!item?.date) return false;
    const left = diffDays(todayIst, item.date);
    return left >= 0 && left <= (item.leadDays ?? 3);
  });
}

function normalizeStateList(rawStates) {
  if (!Array.isArray(rawStates)) return null;
  const upper = rawStates.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean);
  if (upper.length === 0 || upper.includes('ALL') || upper.includes('PAN_INDIA')) {
    return [...PAN_INDIA_STATES];
  }
  const valid = upper.filter((s) => VALID_INDIAN_STATES.has(s));
  return valid.length > 0 ? [...new Set(valid)] : [...PAN_INDIA_STATES];
}

function normalizeRadarEvent(raw, isTomorrow = false) {
  if (!raw || typeof raw.title !== 'string' || !raw.title.trim()) return null;
  const title = raw.title.trim();
  const rawFaith = String(raw.faithTag || 'all').trim().toLowerCase();
  const faithTag = VALID_FAITH_TAGS.has(rawFaith) ? rawFaith : 'all';
  const rawType = String(raw.type || 'festival').trim().toLowerCase();
  const langs = Array.isArray(raw.languages)
    ? raw.languages.map((l) => String(l || '').trim().toLowerCase()).filter((l) => INDIA_LANG_STATES[l])
    : [];
  const defaultLangs = langs.length > 0 ? [...new Set(langs)].slice(0, 4) : ['hi', 'gu', 'mr', 'en_in'];
  const stateTags = normalizeStateList(raw.stateTags);
  const category = rawType === 'vrat' && faithTag === 'hindu' ? 'bhakti' : 'festival';
  const ribbonTitleHi =
    typeof raw.ribbonTitleHi === 'string' && raw.ribbonTitleHi.trim()
      ? raw.ribbonTitleHi.trim().slice(0, 32)
      : (isTomorrow ? 'अग्रिम शुभकामनाएँ' : `${title.slice(0, 18)} विशेष`);
  const ribbonTitleEn =
    typeof raw.ribbonTitleEn === 'string' && raw.ribbonTitleEn.trim()
      ? raw.ribbonTitleEn.trim().slice(0, 32)
      : (isTomorrow ? 'Advance Wishes' : `${title.slice(0, 20)} Special`);

  return {
    title,
    type: rawType,
    faithTag,
    stateTags,
    languages: defaultLangs,
    category,
    ribbonTitleHi,
    ribbonTitleEn,
    themeNote: typeof raw.themeNote === 'string' ? raw.themeNote.trim() : title,
    visualSceneHint: typeof raw.visualSceneHint === 'string' ? raw.visualSceneHint.trim() : '',
    isTomorrow,
  };
}

/**
 * Fetches live India trends & news headlines from free public RSS feeds and combines them
 * with `festivals_calendar.json` via `callGeminiJson` (no paid search grounding required).
 */
async function discoverLiveEvents(geminiKey, istInfo, activeCalendarFestivals, recentEntries, { cfAccountId = '', cfApiToken = '' } = {}) {
  const recentEventTitles = recentEntries
    .flatMap((e) => (Array.isArray(e.eventTitles) ? e.eventTitles : []))
    .slice(-15);

  const liveHeadlines = await fetchLiveIndiaHeadlines();
  console.log(`Fetched ${liveHeadlines.length} live India RSS headlines for daily events radar.`);

  const calendarSummary = activeCalendarFestivals.map((c) => ({
    name: c.name,
    date: c.date,
    badge: c.badge,
    faithTag: c.faithTag || 'all',
  }));
  const headlinesBlock = liveHeadlines.length > 0
    ? liveHeadlines.map((h, i) => `${i + 1}. ${h}`).join('\n')
    : '(no RSS headlines fetched; rely on calendar & date context)';

  const radarPrompt = `You are a live Indian Cultural, Panchang, Sports & Festival Radar for ${istInfo.dateStr} (IST) and tomorrow ${istInfo.tomorrowStr} (IST).

KNOWN CALENDAR FESTIVALS NEAR THIS DATE (from festivals_calendar.json):
${JSON.stringify(calendarSummary)}

LIVE INDIA HEADLINES & SEARCH TRENDS RIGHT NOW (from Google Trends IN + Google News IN RSS):
${headlinesBlock}

Using the known calendar festivals, live headlines above, and accurate facts for BOTH dates:
1. TODAY (${istInfo.dateStr}, IST):
   - Hindu Panchang: Hindu month, Paksha, Tithi, and any major Vrat/Auspicious Day today (e.g., Ekadashi, Purnima, Amavasya, Pradosh Vrat, Sankashti Chaturthi, Navratri Day, Sawan Somwar, Mahashivratri, Janmashtami — or null if none or uncertain).
   - All-faith & Regional State Festivals in India today (Diwali, Holi, Eid, Ramzan, Christmas, Gurpurab, Uttarayan, Gudi Padwa, Chhath, Pongal, Bihu, Ugadi, Onam, Durga Puja, etc.).
   - National Days, Cultural Celebrations, or uplifting India Sports/Milestone moments visible in the calendar or live headlines today.
2. TOMORROW (${istInfo.tomorrowStr}, IST - for Advance Wishes):
   - Major Indian festivals, important Hindu Vrats, or all-faith celebrations happening tomorrow.

STRICT SAFETY RULE:
Ignore political disputes, crime, tragedies, or controversies from headlines; extract ONLY uplifting festivals, cultural observances, national milestones, or celebratory sports moments.

Recent events already covered recently: ${JSON.stringify(recentEventTitles)}

Return ONLY a clean JSON object:
{
  "todayDate": "${istInfo.dateStr}",
  "tomorrowDate": "${istInfo.tomorrowStr}",
  "panchang": {
    "hinduMonth": "string",
    "paksha": "Shukla or Krishna",
    "tithi": "string",
    "vratOrSpecial": "string or null"
  },
  "todayEvents": [
    {
      "title": "Short Event/Vrat Name",
      "type": "vrat|festival|national|seasonal",
      "faithTag": "hindu|muslim|sikh|christian|jain|buddhist|all",
      "stateTags": ["ALL"],
      "languages": ["hi", "gu", "mr", "en_in"],
      "ribbonTitleHi": "Short Hindi ribbon <= 22 chars",
      "ribbonTitleEn": "Short English ribbon",
      "themeNote": "1 concise sentence context",
      "visualSceneHint": "Crafto festive artwork scene hint with NO text"
    }
  ],
  "tomorrowEvents": [
    {
      "title": "Tomorrow Festival/Event Name",
      "type": "vrat|festival|national|seasonal",
      "faithTag": "hindu|muslim|sikh|christian|jain|buddhist|all",
      "stateTags": ["ALL"],
      "languages": ["hi", "gu", "mr", "en_in"],
      "ribbonTitleHi": "अग्रिम शुभकामनाएँ",
      "ribbonTitleEn": "Advance Wishes",
      "themeNote": "1 concise sentence advance wishes context",
      "visualSceneHint": "Crafto festive artwork scene hint with NO text"
    }
  ]
}`;

  let parsed = null;
  try {
    const res = await callGeminiJson({
      geminiKey,
      cfAccountId,
      cfApiToken,
      prompt: radarPrompt,
      label: 'Daily Festival Radar',
    });
    parsed = res?.parsed || null;
  } catch (err) {
    console.warn(`Daily Festival Radar AI call failed (${err.message}); continuing with festivals_calendar.json.`);
  }

  const panchang = parsed?.panchang && typeof parsed.panchang === 'object' ? parsed.panchang : null;
  const rawVrat = typeof panchang?.vratOrSpecial === 'string' ? panchang.vratOrSpecial.trim() : '';
  const vratName = rawVrat && rawVrat.toLowerCase() !== 'null' && rawVrat.toLowerCase() !== 'none' ? rawVrat : null;

  const todayEvents = [];
  const tomorrowEvents = [];
  const seenTitles = new Set();

  function pushUnique(target, ev) {
    if (!ev) return;
    const key = normalizeTextKey(ev.title);
    if (!key || seenTitles.has(key)) return;
    seenTitles.add(key);
    target.push(ev);
  }

  for (const cal of activeCalendarFestivals) {
    const daysLeft = diffDays(istInfo.dateStr, cal.date);
    const calEv = normalizeRadarEvent(
      {
        title: cal.name,
        type: 'festival',
        faithTag: cal.faithTag || 'all',
        stateTags: cal.stateTags || ['ALL'],
        languages: cal.languages || ['hi', 'gu', 'mr', 'en_in'],
        ribbonTitleHi: daysLeft === 1 ? 'अग्रिम शुभकामनाएँ' : cal.badge,
        ribbonTitleEn: daysLeft === 1 ? `Advance ${cal.name}` : cal.badge,
        themeNote: daysLeft === 0 ? `Today is ${cal.name}` : `${cal.name} is coming on ${cal.date}`,
      },
      daysLeft === 1,
    );
    if (daysLeft === 0) pushUnique(todayEvents, calEv);
    else if (daysLeft === 1) pushUnique(tomorrowEvents, calEv);
  }

  if (Array.isArray(parsed?.todayEvents)) {
    for (const rawEv of parsed.todayEvents) {
      pushUnique(todayEvents, normalizeRadarEvent(rawEv, false));
    }
  }

  if (vratName && !todayEvents.some((e) => normalizeTextKey(e.title).includes(normalizeTextKey(vratName)))) {
    pushUnique(
      todayEvents,
      normalizeRadarEvent(
        {
          title: vratName,
          type: 'vrat',
          faithTag: 'hindu',
          stateTags: ['ALL'],
          languages: ['hi', 'gu', 'mr', 'en_in'],
          ribbonTitleHi: `${vratName.slice(0, 16)} विशेष`,
          ribbonTitleEn: `${vratName} Special`,
          themeNote: `Auspicious Hindu Panchang day: ${vratName} (${panchang?.tithi || ''})`,
        },
        false,
      ),
    );
  }

  if (Array.isArray(parsed?.tomorrowEvents)) {
    for (const rawEv of parsed.tomorrowEvents) {
      pushUnique(tomorrowEvents, normalizeRadarEvent(rawEv, true));
    }
  }

  return {
    panchang: panchang ? { ...panchang, vratOrSpecial: vratName } : null,
    todayEvents,
    tomorrowEvents,
  };
}

function chooseCraftoStyleForToday(daySeed, recentEntries) {
  const recentStyleIds = new Set(
    recentEntries.slice(-4).map((e) => String(e?.visualStyleId || '')).filter(Boolean),
  );
  const available = CRAFTO_VISUAL_STYLES.filter((s) => !recentStyleIds.has(s.id));
  const pool = available.length > 0 ? available : CRAFTO_VISUAL_STYLES;
  return pool[daySeed % pool.length];
}

function selectDailyLegends(daySeed, recentEntries) {
  const recentlyUsed = new Set(
    recentEntries.slice(-2).flatMap((e) => (Array.isArray(e?.legendsUsed) ? e.legendsUsed : [])),
  );
  const indiaPool = LEGENDS_POOL.filter((l) => l.region === 'india');
  const globalPool = LEGENDS_POOL.filter((l) => l.region === 'global');

  const freshIndia = indiaPool.filter((l) => !recentlyUsed.has(l.name));
  const freshGlobal = globalPool.filter((l) => !recentlyUsed.has(l.name));

  const pickIndia = freshIndia.length >= 2 ? freshIndia : indiaPool;
  const pickGlobal = freshGlobal.length >= 2 ? freshGlobal : globalPool;

  const chosen = [
    pickIndia[daySeed % pickIndia.length],
    pickIndia[(daySeed + 1) % pickIndia.length],
    pickGlobal[daySeed % pickGlobal.length],
    pickGlobal[(daySeed + 1) % pickGlobal.length],
  ];
  const seen = new Set();
  return chosen.filter((l) => {
    if (!l || seen.has(l.id)) return false;
    seen.add(l.id);
    return true;
  });
}

/**
 * Builds quote slot specifications across Dinora's 5 high-conviction pillars.
 * In daily mode (`bulk = false`), each spec maps 1-to-1 to a bespoke Flux artwork.
 * In bulk mode (`bulk = true`), builds 72 high-conviction specs paired across 36 unique bespoke Flux artworks.
 */
export function buildDailyQuoteSpecs(istInfo, radarResult, recentEntries, { bulk = false } = {}) {
  if (bulk) {
    return buildBulkQuoteSpecs(istInfo, radarResult, recentEntries);
  }
  const { dateStr, weekday, isoWeekday } = istInfo;
  const daySeed = Math.floor(Date.parse(`${dateStr}T00:00:00Z`) / 86400000);
  const styleChoice = chooseCraftoStyleForToday(daySeed, recentEntries);
  const hinduTheme = HINDU_WEEKDAY_THEMES[weekday];
  const isFriday = weekday === 5;
  const vratSpecial = radarResult?.panchang?.vratOrSpecial || null;
  const todaySpotlight = radarResult?.todayEvents?.[0] || null;
  const tomorrowSpotlight = radarResult?.tomorrowEvents?.[0] || null;

  const realityRegionalCycle = ['gu', 'mr', 'ur'];
  const realityRegionalLang = realityRegionalCycle[daySeed % realityRegionalCycle.length];
  const hinduSecondaryCycle = ['gu', 'mr', 'en_in'];
  const hinduSecondaryLang = hinduSecondaryCycle[daySeed % hinduSecondaryCycle.length];

  const specs = [];

  // 1. PILLAR: billionaire_mindset (audio/billionaire/, voiceScriptTemplate: null)
  const billionaireTargets = [
    {
      specKey: 'billionaire_global_01',
      languageCode: 'en_global',
      region: 'global',
      regions: ['global', 'west'],
      category: 'mindset',
      defaultTemplateId: 'midnight',
      visualStyle: 'minimal',
      ribbonTitle: 'Asymmetric Mindset',
      fallbackScene: BILLIONAIRE_FALLBACK_SCENES[daySeed % BILLIONAIRE_FALLBACK_SCENES.length],
    },
    {
      specKey: 'billionaire_india_hi_02',
      languageCode: 'hi',
      region: 'india',
      regions: ['india'],
      category: 'motivation',
      defaultTemplateId: 'midnight',
      visualStyle: 'minimal',
      ribbonTitle: 'साम्राज्य सोच',
      fallbackScene: BILLIONAIRE_FALLBACK_SCENES[(daySeed + 1) % BILLIONAIRE_FALLBACK_SCENES.length],
    },
    {
      specKey: 'billionaire_india_en_03',
      languageCode: 'en_in',
      region: 'india',
      regions: ['india'],
      category: 'motivation',
      defaultTemplateId: 'golden_horizon',
      visualStyle: 'minimal',
      ribbonTitle: 'Builder Capital',
      fallbackScene: BILLIONAIRE_FALLBACK_SCENES[(daySeed + 2) % BILLIONAIRE_FALLBACK_SCENES.length],
    },
  ];
  for (const b of billionaireTargets) {
    specs.push({
      ...b,
      pillar: 'billionaire_mindset',
      audioPillar: PILLAR_TO_AUDIO.billionaire_mindset,
      allowVoiceScript: false,
      allowVideo: false,
      faithTag: null,
      dayOfWeek: null,
      isFestival: false,
      baseTags: ['billionaire_mindset', 'wealth', 'focus', 'discipline'],
      promptDirective: `High-status Billionaire Mindset: deep conviction on compounding leverage, silent execution, asset ownership, strategic patience, or asymmetric bets. NO generic "wake up early and smile" clichés.`,
    });
  }

  // 2. PILLAR: legends_biography (audio/biography/, voiceScriptTemplate: null)
  const dailyLegends = selectDailyLegends(daySeed, recentEntries);
  dailyLegends.forEach((legend, idx) => {
    const lang = legend.langs[daySeed % legend.langs.length];
    const isGlobal = legend.region === 'global';
    specs.push({
      specKey: `biography_${legend.id}_${lang}`,
      pillar: 'legends_biography',
      audioPillar: PILLAR_TO_AUDIO.legends_biography,
      allowVoiceScript: false,
      allowVideo: false,
      languageCode: lang,
      region: legend.region,
      regions: isGlobal ? ['global', 'west'] : ['india'],
      category: isGlobal ? (legend.id === 'marcus_aurelius' ? 'stoic' : 'mindset') : 'motivation',
      defaultTemplateId: isGlobal ? 'midnight' : 'golden_horizon',
      visualStyle: 'minimal',
      faithTag: null,
      dayOfWeek: null,
      isFestival: false,
      fixedAuthor: legend.name,
      ribbonTitle: lang === 'hi' ? 'असली मोड़' : (lang === 'gu' ? 'જીવનનો વળાંક' : 'Turning Point'),
      fallbackScene: legend.visualCue,
      baseTags: ['legends_biography', legend.id, 'turning_point', 'history'],
      promptDirective: `Real Biography Turning Point of ${legend.name}: reference a real historical setback, decisive gamble, or documented turning point from ${legend.name}'s life and the hard-won lesson distilled from it.`,
      styleBias: idx % 2 === 0 ? 'cinematic archival dramatic shadow' : 'editorial museum still-life',
    });
  });

  // 3. PILLAR: life_reality (audio/reality/, voiceScriptTemplate: null)
  const realityTargets = [
    {
      specKey: 'reality_hi_01',
      languageCode: 'hi',
      region: 'india',
      regions: ['india'],
      category: 'suvichar',
      defaultTemplateId: 'terracotta',
      ribbonTitle: 'कड़वा सच',
      fallbackScene: REALITY_FALLBACK_SCENES[daySeed % REALITY_FALLBACK_SCENES.length],
    },
    {
      specKey: `reality_${realityRegionalLang}_02`,
      languageCode: realityRegionalLang,
      region: 'india',
      regions: ['india'],
      category: 'suvichar',
      defaultTemplateId: 'midnight',
      ribbonTitle: realityRegionalLang === 'gu' ? 'જીવન સત્ય' : (realityRegionalLang === 'mr' ? 'आयुष्य सत्य' : 'تلخ حقیقت'),
      fallbackScene: REALITY_FALLBACK_SCENES[(daySeed + 1) % REALITY_FALLBACK_SCENES.length],
    },
    {
      specKey: 'reality_en_in_03',
      languageCode: 'en_in',
      region: 'india',
      regions: ['india'],
      category: 'suvichar',
      defaultTemplateId: 'midnight',
      ribbonTitle: 'Life Reality',
      fallbackScene: REALITY_FALLBACK_SCENES[(daySeed + 2) % REALITY_FALLBACK_SCENES.length],
    },
    {
      specKey: 'reality_en_global_04',
      languageCode: 'en_global',
      region: 'global',
      regions: ['global', 'west'],
      category: 'mindset',
      defaultTemplateId: 'midnight',
      ribbonTitle: 'Unfiltered Truth',
      fallbackScene: REALITY_FALLBACK_SCENES[(daySeed + 3) % REALITY_FALLBACK_SCENES.length],
    },
  ];
  for (const r of realityTargets) {
    specs.push({
      ...r,
      pillar: 'life_reality',
      audioPillar: PILLAR_TO_AUDIO.life_reality,
      allowVoiceScript: false,
      allowVideo: false,
      visualStyle: 'minimal',
      faithTag: null,
      dayOfWeek: null,
      isFestival: false,
      baseTags: ['life_reality', 'truth', 'self_respect', 'reflection'],
      promptDirective: `ShareChat-grade Raw Life Reality: piercing, emotionally honest truth about how people change with time/money, quiet self-respect, silent struggle without applause, or outgrowing fake loyalty.`,
    });
  }

  // 4. PILLAR: bhakti_daily (faith-locked Hindu/Muslim/Sikh, audio/bhakti/, voiceScriptTemplate: null)
  const hinduBaseScene = hinduTheme.scenes[daySeed % hinduTheme.scenes.length];
  const vratClause = vratSpecial ? ` honoring ${vratSpecial} (${radarResult?.panchang?.tithi || ''})` : '';
  specs.push(
    {
      specKey: 'bhakti_hindu_hi_01',
      pillar: 'bhakti_daily',
      audioPillar: PILLAR_TO_AUDIO.bhakti_daily,
      allowVoiceScript: false,
      allowVideo: true,
      languageCode: 'hi',
      region: 'india',
      regions: ['india'],
      category: 'bhakti',
      defaultTemplateId: hinduTheme.templateId,
      visualStyle: 'desi_classic',
      faithTag: 'hindu',
      dayOfWeek: isoWeekday,
      isFestival: Boolean(vratSpecial),
      ribbonTitle: vratSpecial || hinduTheme.badgeHi,
      fallbackScene: `${styleChoice.cue}, ${hinduBaseScene}${vratClause}`,
      baseTags: ['bhakti_daily', 'bhakti', hinduTheme.tag],
      promptDirective: `Faith-locked Hindu Bhakti for ${hinduTheme.name}${vratClause}: pure devotion, dharma, inner peace, surrender in natural Hindi.`,
    },
    {
      specKey: `bhakti_hindu_${hinduSecondaryLang}_02`,
      pillar: 'bhakti_daily',
      audioPillar: PILLAR_TO_AUDIO.bhakti_daily,
      allowVoiceScript: false,
      allowVideo: true,
      languageCode: hinduSecondaryLang,
      region: 'india',
      regions: ['india'],
      category: 'bhakti',
      defaultTemplateId: hinduTheme.templateId,
      visualStyle: 'desi_classic',
      faithTag: 'hindu',
      dayOfWeek: isoWeekday,
      isFestival: Boolean(vratSpecial),
      ribbonTitle: hinduSecondaryLang === 'en_in' ? hinduTheme.badgeEn : (vratSpecial || hinduTheme.badgeHi),
      fallbackScene: `${styleChoice.cue}, ${hinduTheme.scenes[(daySeed + 1) % hinduTheme.scenes.length]}${vratClause}`,
      baseTags: ['bhakti_daily', 'bhakti', hinduTheme.tag],
      promptDirective: `Faith-locked Hindu Bhakti for ${hinduTheme.name}${vratClause} in ${hinduSecondaryLang}: soulful devotion and grace.`,
    },
    {
      specKey: 'bhakti_muslim_ur_03',
      pillar: 'bhakti_daily',
      audioPillar: PILLAR_TO_AUDIO.bhakti_daily,
      allowVoiceScript: false,
      allowVideo: true,
      languageCode: 'ur',
      region: 'india',
      regions: ['india'],
      category: 'bhakti',
      defaultTemplateId: 'emerald_crescent',
      visualStyle: 'desi_classic',
      faithTag: 'muslim',
      dayOfWeek: isFriday ? 5 : null,
      isFestival: false,
      ribbonTitle: isFriday ? 'جمعہ مبارک' : 'صبر اور دعا',
      fallbackScene: `${styleChoice.cue}, ${(isFriday ? MUSLIM_DAILY_SCENES_FRIDAY : MUSLIM_DAILY_SCENES_NORMAL)[daySeed % 2]}`,
      baseTags: ['bhakti_daily', isFriday ? 'jummah' : 'duas', 'sabr'],
      promptDirective: isFriday
        ? 'Faith-locked Muslim Jumma Mubarak Dua in heartfelt Urdu: blessings, forgiveness, sabr and shukr.'
        : 'Faith-locked Muslim daily Sabr, Tawakkul & Shukr Dua in heartfelt Urdu.',
    },
    {
      specKey: 'bhakti_sikh_pa_04',
      pillar: 'bhakti_daily',
      audioPillar: PILLAR_TO_AUDIO.bhakti_daily,
      allowVoiceScript: false,
      allowVideo: true,
      languageCode: 'pa',
      region: 'india',
      regions: ['india'],
      category: 'bhakti',
      defaultTemplateId: 'golden_horizon',
      visualStyle: 'desi_classic',
      faithTag: 'sikh',
      dayOfWeek: null,
      isFestival: false,
      ribbonTitle: 'ਸਤਿਨਾਮ ਵਾਹਿਗੁਰੂ',
      fallbackScene: `${styleChoice.cue}, ${SIKH_DAILY_SCENES[daySeed % SIKH_DAILY_SCENES.length]}`,
      baseTags: ['bhakti_daily', 'sikh', 'waheguru', 'chardikala'],
      promptDirective: 'Faith-locked Sikh daily Waheguru reflection in authentic Gurmukhi Punjabi: Chardi Kala, Hukam, and Sarbat Da Bhala.',
    },
  );

  // 5. PILLAR: morning_festival (audio/morning/, ONLY pillar with voiceScriptTemplate containing {name})
  const morningTargets = [
    {
      specKey: 'morning_hi_01',
      languageCode: 'hi',
      ribbonTitle: `शुभ ${WEEKDAY_NAMES_HI[weekday]}`,
      fallbackScene: `${styleChoice.cue}, ${MORNING_INDIA_SCENES[daySeed % MORNING_INDIA_SCENES.length]}`,
    },
    {
      specKey: 'morning_gu_02',
      languageCode: 'gu',
      ribbonTitle: `શુભ ${WEEKDAY_NAMES_GU[weekday]}`,
      fallbackScene: `${styleChoice.cue}, ${MORNING_INDIA_SCENES[(daySeed + 1) % MORNING_INDIA_SCENES.length]}`,
    },
    {
      specKey: 'morning_mr_03',
      languageCode: 'mr',
      ribbonTitle: `शुभ ${WEEKDAY_NAMES_MR[weekday]}`,
      fallbackScene: `${styleChoice.cue}, ${MORNING_INDIA_SCENES[(daySeed + 2) % MORNING_INDIA_SCENES.length]}`,
    },
    {
      specKey: 'morning_en_in_04',
      languageCode: 'en_in',
      ribbonTitle: `Happy ${WEEKDAY_NAMES_EN[weekday]}`,
      fallbackScene: `${styleChoice.cue}, ${MORNING_INDIA_SCENES[(daySeed + 3) % MORNING_INDIA_SCENES.length]}`,
    },
  ];
  for (const m of morningTargets) {
    specs.push({
      ...m,
      pillar: 'morning_festival',
      audioPillar: PILLAR_TO_AUDIO.morning_festival,
      allowVoiceScript: true,
      allowVideo: true,
      region: 'india',
      regions: ['india'],
      category: 'morning',
      defaultTemplateId: 'sunrise_lotus',
      visualStyle: 'desi_classic',
      faithTag: 'all',
      dayOfWeek: null,
      isFestival: false,
      baseTags: ['morning_festival', 'morning', 'suprabhat', 'sunrise'],
      promptDirective: `Bright luminous Crafto Suprabhat Good Morning wish for ${WEEKDAY_NAMES_EN[weekday]} in natural ${m.languageCode}, radiating warmth, family blessings, and sunlit optimism. ALSO include personalized voiceScriptTemplate with literal "{name}".`,
    });
  }

  if (todaySpotlight) {
    const festLangs = [...new Set(['hi', todaySpotlight.languages[0] || 'en_in'])].slice(0, 2);
    festLangs.forEach((lang, idx) => {
      specs.push({
        specKey: `festival_today_${lang}_${idx + 1}`,
        pillar: 'morning_festival',
        audioPillar: PILLAR_TO_AUDIO.morning_festival,
        allowVoiceScript: true,
        allowVideo: true,
        languageCode: lang,
        region: 'india',
        regions: ['india'],
        category: todaySpotlight.category || 'festival',
        defaultTemplateId: todaySpotlight.faithTag === 'muslim' ? 'emerald_crescent' : 'festive_gold',
        visualStyle: 'desi_classic',
        faithTag: todaySpotlight.faithTag || 'all',
        customStateTags: todaySpotlight.stateTags,
        dayOfWeek: null,
        isFestival: true,
        ribbonTitle: lang === 'en_in' ? todaySpotlight.ribbonTitleEn : todaySpotlight.ribbonTitleHi,
        fallbackScene: `${styleChoice.cue}, celebratory Indian Crafto artwork for ${todaySpotlight.title}, ${todaySpotlight.visualSceneHint || 'glowing festive brass diyas, marigold garlands and radiant celebratory sparks'}`,
        baseTags: ['morning_festival', 'festival', 'live_event', todaySpotlight.title.toLowerCase().replace(/[^a-z0-9]+/g, '_')],
        promptDirective: `LIVE TODAY FESTIVAL (${todaySpotlight.title} — ${todaySpotlight.themeNote}): joyful festive greeting in ${lang}. ALSO include personalized voiceScriptTemplate with literal "{name}".`,
      });
    });
  }

  if (tomorrowSpotlight && (!todaySpotlight || normalizeTextKey(tomorrowSpotlight.title) !== normalizeTextKey(todaySpotlight.title))) {
    const advLang = tomorrowSpotlight.languages[0] || 'hi';
    specs.push({
      specKey: `festival_advance_${advLang}`,
      pillar: 'morning_festival',
      audioPillar: PILLAR_TO_AUDIO.morning_festival,
      allowVoiceScript: true,
      allowVideo: true,
      languageCode: advLang,
      region: 'india',
      regions: ['india'],
      category: 'festival',
      defaultTemplateId: tomorrowSpotlight.faithTag === 'muslim' ? 'emerald_crescent' : 'saffron_bhakti',
      visualStyle: 'desi_classic',
      faithTag: tomorrowSpotlight.faithTag || 'all',
      customStateTags: tomorrowSpotlight.stateTags,
      dayOfWeek: null,
      isFestival: true,
      ribbonTitle: advLang === 'en_in' ? (tomorrowSpotlight.ribbonTitleEn || 'Advance Wishes') : (tomorrowSpotlight.ribbonTitleHi || 'अग्रिम शुभकामनाएँ'),
      fallbackScene: `${styleChoice.cue}, warm celebratory Indian Crafto advance-wishes artwork for ${tomorrowSpotlight.title}, ${tomorrowSpotlight.visualSceneHint || 'luminous festive lanterns, fresh marigold and rose flowers, golden sparkles'}`,
      baseTags: ['morning_festival', 'festival', 'advance_wishes', tomorrowSpotlight.title.toLowerCase().replace(/[^a-z0-9]+/g, '_')],
      promptDirective: `TOMORROW ADVANCE FESTIVAL WISHES (${tomorrowSpotlight.title} on ${istInfo.tomorrowStr}): warm anticipatory greeting in ${advLang}. ALSO include personalized voiceScriptTemplate with literal "{name}".`,
    });
  }

  return { styleChoice, specs };
}

function buildBulkQuoteSpecs(istInfo, radarResult, recentEntries) {
  const { dateStr, weekday, isoWeekday } = istInfo;
  const daySeed = Math.floor(Date.parse(`${dateStr}T00:00:00Z`) / 86400000);
  const styleChoice = chooseCraftoStyleForToday(daySeed, recentEntries);
  const hinduTheme = HINDU_WEEKDAY_THEMES[weekday];
  const isFriday = weekday === 5;
  const vratSpecial = radarResult?.panchang?.vratOrSpecial || null;
  const todaySpotlight = radarResult?.todayEvents?.[0] || null;
  const tomorrowSpotlight = radarResult?.tomorrowEvents?.[0] || null;

  const specs = [];
  let artGroupSeq = 0;

  // 1. PILLAR: billionaire_mindset (14 quotes -> 7 unique artworks)
  const billionairePlan = [
    ['en_global', 'global', 'mindset', 'Asymmetric Mindset'],
    ['en_global', 'global', 'motivation', 'Silent Leverage'],
    ['en_in', 'india', 'motivation', 'Builder Capital'],
    ['hi', 'india', 'motivation', 'साम्राज्य सोच'],
    ['en_global', 'global', 'mindset', 'Compounding Focus'],
    ['en_in', 'india', 'motivation', 'Execution Edge'],
    ['hi', 'india', 'motivation', 'असली ताक़त'],
    ['gu', 'india', 'motivation', 'દૂરદર્શી વિચાર'],
    ['en_global', 'global', 'motivation', 'Ownership Rule'],
    ['mr', 'india', 'motivation', 'शांत सामर्थ्य'],
    ['en_in', 'india', 'motivation', 'Long Horizon'],
    ['hi', 'india', 'motivation', 'मौन परिश्रम'],
    ['en_global', 'global', 'mindset', 'Capital Discipline'],
    ['en_in', 'india', 'motivation', 'First Principles'],
  ];
  const billionaireAngles = [
    'compounding leverage and quiet asset building',
    'strategic patience while others chase short-term noise',
    'asymmetric bets where downside is capped and upside compounds',
    'silent execution over public announcements',
    'protecting deep focus like scarce capital',
    'skin in the game and owning equity rather than renting time',
    'staying calm under uncertainty when crowds panic',
  ];
  billionairePlan.forEach(([lang, region, cat, ribbon], idx) => {
    const groupIdx = Math.floor(idx / 2);
    const isGlobal = region === 'global';
    specs.push({
      specKey: `bulk_billionaire_${lang}_${idx + 1}`,
      artGroupKey: `art_bill_${groupIdx + 1}`,
      pillar: 'billionaire_mindset',
      audioPillar: PILLAR_TO_AUDIO.billionaire_mindset,
      allowVoiceScript: false,
      allowVideo: false,
      languageCode: lang,
      region,
      regions: isGlobal ? ['global', 'west'] : ['india'],
      category: cat,
      defaultTemplateId: idx % 3 === 0 ? 'golden_horizon' : 'midnight',
      visualStyle: 'minimal',
      faithTag: null,
      dayOfWeek: null,
      isFestival: false,
      ribbonTitle: ribbon,
      fallbackScene: BILLIONAIRE_FALLBACK_SCENES[groupIdx % BILLIONAIRE_FALLBACK_SCENES.length],
      baseTags: ['billionaire_mindset', 'wealth', 'focus', 'leverage'],
      promptDirective: `High-status Billionaire Mindset focusing on ${billionaireAngles[idx % billionaireAngles.length]}. Sharp, unsentimental, original conviction. NO cheap generic clichés.`,
    });
    if (idx % 2 === 0) artGroupSeq++;
  });

  // 2. PILLAR: legends_biography (16 quotes -> 8 unique artworks, 2 per legend across all 8 legends)
  LEGENDS_POOL.forEach((legend, lIdx) => {
    const isGlobal = legend.region === 'global';
    const langsForLegend = isGlobal
      ? ['en_global', 'en_global']
      : [legend.langs[0] || 'hi', legend.langs[1] || 'en_in'];
    langsForLegend.forEach((lang, subIdx) => {
      const cat = isGlobal
        ? (legend.id === 'marcus_aurelius' ? 'stoic' : (subIdx === 1 ? 'motivation' : 'mindset'))
        : 'motivation';
      specs.push({
        specKey: `bulk_bio_${legend.id}_${lang}_${subIdx + 1}`,
        artGroupKey: `art_bio_${lIdx + 1}`,
        pillar: 'legends_biography',
        audioPillar: PILLAR_TO_AUDIO.legends_biography,
        allowVoiceScript: false,
        allowVideo: false,
        languageCode: lang,
        region: legend.region,
        regions: isGlobal ? ['global', 'west'] : ['india'],
        category: cat,
        defaultTemplateId: isGlobal ? 'midnight' : 'golden_horizon',
        visualStyle: 'minimal',
        faithTag: null,
        dayOfWeek: null,
        isFestival: false,
        fixedAuthor: legend.name,
        ribbonTitle: lang === 'hi' ? 'असली मोड़' : (lang === 'gu' ? 'જીવનનો વળાંક' : (lang === 'mr' ? 'निर्णायक वळण' : 'Turning Point')),
        fallbackScene: legend.visualCue,
        baseTags: ['legends_biography', legend.id, 'turning_point', 'history'],
        promptDirective: `Documented Biography Turning Point #${subIdx + 1} of ${legend.name}: distill a distinct real setback, bold gamble, or defining principle from ${legend.name}'s life.`,
        styleBias: lIdx % 2 === 0 ? 'cinematic archival dramatic shadow' : 'editorial museum still-life',
      });
    });
    artGroupSeq++;
  });

  // 3. PILLAR: life_reality (14 quotes -> 7 unique artworks)
  const realityPlan = [
    ['hi', 'india', 'suvichar', 'कड़वा सच'],
    ['en_in', 'india', 'suvichar', 'Life Reality'],
    ['en_global', 'global', 'mindset', 'Unfiltered Truth'],
    ['gu', 'india', 'suvichar', 'જીવન સત્ય'],
    ['mr', 'india', 'suvichar', 'आयुष्य सत्य'],
    ['ur', 'india', 'suvichar', 'تلخ حقیقت'],
    ['hi', 'india', 'suvichar', 'वक़्त का आईना'],
    ['en_global', 'global', 'stoic', 'Quiet Solitude'],
    ['en_in', 'india', 'suvichar', 'Silent Growth'],
    ['gu', 'india', 'suvichar', 'મૌન સંઘર્ષ'],
    ['hi', 'india', 'suvichar', 'ख़ामोश सबक़'],
    ['en_global', 'global', 'mindset', 'Hard Truths'],
    ['mr', 'india', 'suvichar', 'वास्तविकता'],
    ['en_in', 'india', 'suvichar', 'Self Respect'],
  ];
  realityPlan.forEach(([lang, region, cat, ribbon], idx) => {
    const groupIdx = Math.floor(idx / 2);
    const isGlobal = region === 'global';
    specs.push({
      specKey: `bulk_reality_${lang}_${idx + 1}`,
      artGroupKey: `art_real_${groupIdx + 1}`,
      pillar: 'life_reality',
      audioPillar: PILLAR_TO_AUDIO.life_reality,
      allowVoiceScript: false,
      allowVideo: false,
      languageCode: lang,
      region,
      regions: isGlobal ? ['global', 'west'] : ['india'],
      category: cat,
      defaultTemplateId: idx % 3 === 0 ? 'terracotta' : 'midnight',
      visualStyle: 'minimal',
      faithTag: null,
      dayOfWeek: null,
      isFestival: false,
      ribbonTitle: ribbon,
      fallbackScene: REALITY_FALLBACK_SCENES[groupIdx % REALITY_FALLBACK_SCENES.length],
      baseTags: ['life_reality', 'truth', 'self_respect', 'reflection'],
      promptDirective: `ShareChat-grade Raw Life Reality: piercing, honest insight on silent struggle, changing priorities, self-respect, or outgrowing performative friendships.`,
    });
    if (idx % 2 === 0) artGroupSeq++;
  });

  // 4. PILLAR: bhakti_daily (14 quotes -> 7 unique artworks, faith-locked Hindu/Muslim/Sikh + Global Faith)
  const hinduBaseScene = hinduTheme.scenes[daySeed % hinduTheme.scenes.length];
  const vratClause = vratSpecial ? ` honoring ${vratSpecial}` : '';
  const bhaktiPlan = [
    { lang: 'hi', region: 'india', cat: 'bhakti', faith: 'hindu', tpl: hinduTheme.templateId, badge: vratSpecial || hinduTheme.badgeHi, video: true, scene: `${styleChoice.cue}, ${hinduBaseScene}${vratClause}`, dir: `Hindu Bhakti devotion for ${hinduTheme.name}${vratClause} in soulful Hindi.` },
    { lang: 'gu', region: 'india', cat: 'bhakti', faith: 'hindu', tpl: hinduTheme.templateId, badge: hinduTheme.badgeHi, video: false, scene: `${styleChoice.cue}, ${hinduBaseScene}${vratClause}`, dir: `Hindu Bhakti devotion and surrender in lyrical Gujarati.` },
    { lang: 'mr', region: 'india', cat: 'bhakti', faith: 'hindu', tpl: hinduTheme.templateId, badge: hinduTheme.badgeHi, video: false, scene: `${styleChoice.cue}, ${hinduTheme.scenes[(daySeed + 1) % hinduTheme.scenes.length]}`, dir: `Hindu Bhakti devotion and peaceful dharma in Marathi.` },
    { lang: 'en_in', region: 'india', cat: 'bhakti', faith: 'hindu', tpl: hinduTheme.templateId, badge: hinduTheme.badgeEn, video: false, scene: `${styleChoice.cue}, ${hinduTheme.scenes[(daySeed + 1) % hinduTheme.scenes.length]}`, dir: `Soulful Indian-English Hindu spiritual reflection on grace and inner stillness.` },
    { lang: 'hi', region: 'india', cat: 'bhakti', faith: 'hindu', tpl: 'saffron_bhakti', badge: 'प्रभु कृपा', video: true, scene: `${styleChoice.cue}, glowing brass temple lamps and saffron marigold petals in tranquil sanctum`, dir: `Deeply calming Hindi Bhakti prayer on trusting divine timing.` },
    { lang: 'hi', region: 'india', cat: 'bhakti', faith: 'hindu', tpl: 'radha_krishna', badge: 'राधे राधे', video: false, scene: `${styleChoice.cue}, sacred bamboo flute and peacock feather beside calm moonlight river`, dir: `Serene Radha-Krishna Bhakti message on selfless love and peace in Hindi.` },
    { lang: 'ur', region: 'india', cat: 'bhakti', faith: 'muslim', tpl: 'emerald_crescent', badge: isFriday ? 'جمعہ مبارک' : 'صبر اور دعا', video: true, scene: `${styleChoice.cue}, ${(isFriday ? MUSLIM_DAILY_SCENES_FRIDAY : MUSLIM_DAILY_SCENES_NORMAL)[0]}`, dir: `Faith-locked Muslim Dua on Sabr, Shukr, and Tawakkul in heartfelt Urdu.` },
    { lang: 'ur', region: 'india', cat: 'bhakti', faith: 'muslim', tpl: 'emerald_crescent', badge: 'توکل اور شکر', video: false, scene: `${styleChoice.cue}, ${(isFriday ? MUSLIM_DAILY_SCENES_FRIDAY : MUSLIM_DAILY_SCENES_NORMAL)[0]}`, dir: `Heartfelt Urdu reflection on gratitude, forgiveness, and Allah's mercy.` },
    { lang: 'en_in', region: 'india', cat: 'bhakti', faith: 'muslim', tpl: 'emerald_crescent', badge: 'Sabr & Shukr', video: false, scene: `${styleChoice.cue}, ${(isFriday ? MUSLIM_DAILY_SCENES_FRIDAY : MUSLIM_DAILY_SCENES_NORMAL)[1]}`, dir: `Peaceful Indian-English Muslim reflection on patience and prayer.` },
    { lang: 'hi', region: 'india', cat: 'bhakti', faith: 'muslim', tpl: 'emerald_crescent', badge: 'दुआ और सब्र', video: false, scene: `${styleChoice.cue}, ${(isFriday ? MUSLIM_DAILY_SCENES_FRIDAY : MUSLIM_DAILY_SCENES_NORMAL)[1]}`, dir: `Soulful Hindustani Dua about trusting destiny with grateful heart.` },
    { lang: 'pa', region: 'india', cat: 'bhakti', faith: 'sikh', tpl: 'golden_horizon', badge: 'ਸਤਿਨਾਮ ਵਾਹਿਗੁਰੂ', video: true, scene: `${styleChoice.cue}, ${SIKH_DAILY_SCENES[0]}`, dir: `Faith-locked Sikh Waheguru reflection on Chardi Kala and Seva in Gurmukhi Punjabi.` },
    { lang: 'pa', region: 'india', cat: 'bhakti', faith: 'sikh', tpl: 'golden_horizon', badge: 'ਚੜ੍ਹਦੀ ਕਲਾ', video: false, scene: `${styleChoice.cue}, ${SIKH_DAILY_SCENES[0]}`, dir: `Sikh spiritual wisdom in Gurmukhi Punjabi honoring Hukam and humility.` },
    { lang: 'en_global', region: 'global', cat: 'faith', faith: 'all', tpl: 'golden_horizon', badge: 'Sacred Peace', video: false, scene: `${styleChoice.cue}, quiet golden sunbeams piercing serene mountain sanctuary mist`, dir: `Universal Global reflection on quiet faith, surrender, and spiritual calm.` },
    { lang: 'en_global', region: 'global', cat: 'gratitude', faith: 'all', tpl: 'sunrise_lotus', badge: 'Daily Grace', video: false, scene: `${styleChoice.cue}, quiet golden sunbeams piercing serene mountain sanctuary mist`, dir: `Universal Global gratitude meditation on grace and inner stillness.` },
  ];
  bhaktiPlan.forEach((b, idx) => {
    const groupIdx = Math.floor(idx / 2);
    const isGlobal = b.region === 'global';
    specs.push({
      specKey: `bulk_bhakti_${b.faith}_${b.lang}_${idx + 1}`,
      artGroupKey: `art_bhakti_${groupIdx + 1}`,
      pillar: 'bhakti_daily',
      audioPillar: PILLAR_TO_AUDIO.bhakti_daily,
      allowVoiceScript: false,
      allowVideo: b.video,
      languageCode: b.lang,
      region: b.region,
      regions: isGlobal ? ['global', 'west'] : ['india'],
      category: b.cat,
      defaultTemplateId: b.tpl,
      visualStyle: isGlobal ? 'minimal' : 'desi_classic',
      faithTag: b.faith,
      dayOfWeek: b.faith === 'hindu' ? isoWeekday : (b.faith === 'muslim' && isFriday ? 5 : null),
      isFestival: b.faith === 'hindu' && Boolean(vratSpecial),
      ribbonTitle: b.badge,
      fallbackScene: b.scene,
      baseTags: ['bhakti_daily', b.cat, b.faith],
      promptDirective: b.dir,
    });
    if (idx % 2 === 0) artGroupSeq++;
  });

  // 5. PILLAR: morning_festival (14 quotes -> 7 unique artworks)
  const morningPlan = [
    { lang: 'hi', region: 'india', cat: 'morning', voice: true, video: true, ribbon: `शुभ ${WEEKDAY_NAMES_HI[weekday]}`, isFest: false, dir: `Luminous Hindi Suprabhat Good Morning blessing with literal "{name}" in voiceScriptTemplate.` },
    { lang: 'gu', region: 'india', cat: 'morning', voice: true, video: false, ribbon: `શુભ ${WEEKDAY_NAMES_GU[weekday]}`, isFest: false, dir: `Warm Gujarati Suprabhat morning greeting with literal "{name}" in voiceScriptTemplate.` },
    { lang: 'mr', region: 'india', cat: 'morning', voice: true, video: false, ribbon: `शुभ ${WEEKDAY_NAMES_MR[weekday]}`, isFest: false, dir: `Heartfelt Marathi Shubh Sakal morning blessing with literal "{name}" in voiceScriptTemplate.` },
    { lang: 'en_in', region: 'india', cat: 'morning', voice: true, video: false, ribbon: `Happy ${WEEKDAY_NAMES_EN[weekday]}`, isFest: false, dir: `Warm Indian-English morning greeting for ${WEEKDAY_NAMES_EN[weekday]} with literal "{name}" in voiceScriptTemplate.` },
    { lang: 'pa', region: 'india', cat: 'morning', voice: true, video: false, ribbon: 'ਸ਼ੁਭ ਸਵੇਰ', isFest: false, dir: `Joyful Gurmukhi Punjabi morning blessing with literal "{name}" in voiceScriptTemplate.` },
    { lang: 'hi', region: 'india', cat: 'morning', voice: true, video: false, ribbon: 'नई सुबह', isFest: false, dir: `Hopeful Hindi morning quote about fresh energy and gratitude with literal "{name}" in voiceScriptTemplate.` },
    { lang: 'en_global', region: 'global', cat: 'morning', voice: false, video: false, ribbon: 'Morning Clarity', isFest: false, dir: `Crisp uplifting Global English morning intention setting quote (voiceScriptTemplate: null).` },
    { lang: 'en_global', region: 'global', cat: 'morning', voice: false, video: false, ribbon: 'Dawn Intention', isFest: false, dir: `Calm minimalist Global English dawn affirmation (voiceScriptTemplate: null).` },
    { lang: 'hi', region: 'india', cat: todaySpotlight?.category || 'festival', voice: true, video: true, ribbon: todaySpotlight?.ribbonTitleHi || 'शुभ पर्व', isFest: Boolean(todaySpotlight), dir: todaySpotlight ? `LIVE TODAY FESTIVAL (${todaySpotlight.title}): warm Hindi greeting with literal "{name}" in voiceScriptTemplate.` : `Joyful Hindi celebration of today's auspicious morning with literal "{name}" in voiceScriptTemplate.` },
    { lang: 'en_in', region: 'india', cat: todaySpotlight?.category || 'festival', voice: true, video: false, ribbon: todaySpotlight?.ribbonTitleEn || 'Festive Grace', isFest: Boolean(todaySpotlight), dir: todaySpotlight ? `LIVE TODAY FESTIVAL (${todaySpotlight.title}): joyful Indian-English greeting with literal "{name}" in voiceScriptTemplate.` : `Warm Indian-English morning positivity wish with literal "{name}" in voiceScriptTemplate.` },
    { lang: 'gu', region: 'india', cat: 'festival', voice: true, video: false, ribbon: tomorrowSpotlight?.ribbonTitleHi || 'શુભ મંગળ', isFest: Boolean(tomorrowSpotlight), dir: tomorrowSpotlight ? `ADVANCE WISHES (${tomorrowSpotlight.title}): warm Gujarati greeting with literal "{name}" in voiceScriptTemplate.` : `Warm Gujarati morning blessings for family prosperity with literal "{name}" in voiceScriptTemplate.` },
    { lang: 'mr', region: 'india', cat: 'festival', voice: true, video: false, ribbon: 'मंगल प्रभात', isFest: false, dir: `Warm Marathi morning gratitude blessing with literal "{name}" in voiceScriptTemplate.` },
    { lang: 'hi', region: 'india', cat: 'morning', voice: true, video: false, ribbon: 'प्रभात वंदन', isFest: false, dir: `Bright Hindi morning quote honoring elders and family joy with literal "{name}" in voiceScriptTemplate.` },
    { lang: 'en_in', region: 'india', cat: 'morning', voice: true, video: false, ribbon: 'Fresh Dawn', isFest: false, dir: `Crisp Indian-English sunrise inspiration with literal "{name}" in voiceScriptTemplate.` },
  ];
  morningPlan.forEach((m, idx) => {
    const groupIdx = Math.floor(idx / 2);
    const isGlobal = m.region === 'global';
    specs.push({
      specKey: `bulk_morning_${m.lang}_${idx + 1}`,
      artGroupKey: `art_morn_${groupIdx + 1}`,
      pillar: 'morning_festival',
      audioPillar: PILLAR_TO_AUDIO.morning_festival,
      allowVoiceScript: m.voice,
      allowVideo: m.video,
      languageCode: m.lang,
      region: m.region,
      regions: isGlobal ? ['global', 'west'] : ['india'],
      category: m.cat,
      defaultTemplateId: m.isFest ? 'festive_gold' : 'sunrise_lotus',
      visualStyle: isGlobal ? 'minimal' : 'desi_classic',
      faithTag: 'all',
      dayOfWeek: null,
      isFestival: m.isFest,
      ribbonTitle: m.ribbon,
      fallbackScene: `${styleChoice.cue}, ${MORNING_INDIA_SCENES[groupIdx % MORNING_INDIA_SCENES.length]}`,
      baseTags: ['morning_festival', m.cat, 'suprabhat', 'sunrise'],
      promptDirective: m.dir,
    });
    if (idx % 2 === 0) artGroupSeq++;
  });

  return { styleChoice, specs, bulkArtworkCount: artGroupSeq };
}

function buildGeminiQuotesPrompt(istInfo, specs, radarResult, recentEntries) {
  const recentOpenings = recentEntries
    .flatMap((e) => (Array.isArray(e.quoteOpenings) ? e.quoteOpenings.map((qo) => `${qo.languageCode}: "${qo.opening}"`) : []))
    .slice(-45);

  const specList = specs.map(
    (s, i) =>
      `${i + 1}. specKey="${s.specKey}" | pillar="${s.pillar}" | languageCode="${s.languageCode}" | category="${s.category}" | allowVoiceScript=${s.allowVoiceScript}${s.fixedAuthor ? ` | author="${s.fixedAuthor}"` : ''}\n   Goal: ${s.promptDirective}`,
  );

  const contextLines = [];
  if (radarResult?.panchang?.vratOrSpecial) {
    contextLines.push(`Hindu Panchang: ${radarResult.panchang.hinduMonth || ''} ${radarResult.panchang.paksha || ''} ${radarResult.panchang.tithi || ''} — ${radarResult.panchang.vratOrSpecial}.`);
  }
  if (radarResult?.todayEvents?.length) {
    contextLines.push(`Today Live Events: ${radarResult.todayEvents.map((e) => e.title).join(', ')}.`);
  }
  if (radarResult?.tomorrowEvents?.length) {
    contextLines.push(`Tomorrow Advance Events: ${radarResult.tomorrowEvents.map((e) => e.title).join(', ')}.`);
  }

  return `Generate ${specs.length} high-conviction, non-cliché status quotes for Dinora (${istInfo.dateStr} IST, ${WEEKDAY_NAMES_EN[istInfo.weekday]}).
${contextLines.join('\n')}

ANTI-REPETITION MEMORY (DO NOT reuse these recent openings):
${JSON.stringify(recentOpenings)}

STRICT OUTPUT CONTRACT:
Return ONLY a JSON array of ${specs.length} objects matching each specKey 1-to-1:
- "specKey": exact string from list
- "text": razor-sharp, resonant 10–24 word quote in authentic native script:
  - "hi": crisp Devanagari Hindi
  - "gu": natural Gujarati
  - "mr": natural Marathi
  - "pa": natural Gurmukhi Punjabi
  - "ur": natural Nastaliq Urdu
  - "en_in": sharp Indian English
  - "en_global": understated, authoritative Global editorial English
  NO emojis, NO hashtags, NO wrapping quotes, NO cheap "good morning smile" filler on non-morning pillars.
- "author": exact legend name for legends_biography (e.g. "Ratan Tata"), else null
- "ribbonTitle": concise 2–3 word badge in that quote's language
- "voiceScriptTemplate": ONLY when allowVoiceScript=true (morning_festival pillar), write a natural 10–18 word spoken morning/festival greeting containing literal "{name}". When allowVoiceScript=false, MUST be null.
- "visualScene": UNIQUE 16–28 word visual art prompt specifically tailored to THIS exact quote's imagery/turning point/metaphor (strictly NO text, NO letters, NO words, NO logos in scene).
- "tags": 2–4 lowercase English keyword tags.

SPECS:
${specList.join('\n')}`;
}

function buildVoiceScriptFallback(languageCode, ribbonTitle, weekday) {
  const dayHi = WEEKDAY_NAMES_HI[weekday];
  const dayGu = WEEKDAY_NAMES_GU[weekday];
  const dayMr = WEEKDAY_NAMES_MR[weekday];
  const dayEn = WEEKDAY_NAMES_EN[weekday];
  const badge = ribbonTitle ? `${ribbonTitle}! ` : '';

  switch (languageCode) {
    case 'hi':
      return `${badge}${dayHi} की इस पावन सुबह का आप सभी को शुभ प्रभात। {name} की तरफ से आपका दिन मंगलमय हो।`;
    case 'gu':
      return `${badge}${dayGu}ની આ પવિત્ર સવારની આપ સૌને શુભ પ્રભાત। {name} તરફથી આપનો દિવસ મંગળમય રહે।`;
    case 'mr':
      return `${badge}${dayMr}च्या या पावन सकाळच्या सर्वांना शुभ सकाळ। {name} कडून तुमचा दिवस आनंददायी जावो।`;
    default:
      return `${badge}Warm ${dayEn} morning wishes from {name}. May your day shine with peace and joy.`;
  }
}

function buildBespokeArtPrompt(spec, rawVisualScene) {
  const candidate = typeof rawVisualScene === 'string' ? rawVisualScene.trim() : '';
  const coreScene = candidate.length >= 20 ? candidate : spec.fallbackScene;

  if (spec.pillar === 'billionaire_mindset') {
    return `Luxury dark minimal editorial photography, ${coreScene}, ${spec.fallbackScene}, deep charcoal and warm amber contrast, uncluttered center space for typography, strictly NO text, NO letters, NO logos, NO watermark.`;
  }
  if (spec.pillar === 'legends_biography') {
    return `Cinematic archival documentary photography, ${coreScene}, inspired by ${spec.fixedAuthor || 'historical turning point'} (${spec.styleBias || 'dramatic chiaroscuro'}), atmospheric negative space for quote overlay, strictly NO text, NO faces, NO letters, NO watermark.`;
  }
  if (spec.pillar === 'life_reality') {
    return `Atmospheric moody realistic editorial photography, ${coreScene}, soft rain-dusk depth and rich contrast, uncluttered quiet space for typography, strictly NO text, NO letters, NO watermark.`;
  }
  return `${coreScene}, luminous Indian Crafto devotional-festive digital art aesthetic, clean uncluttered dark-scrimmed center space for quote text, smooth vignette at bottom, strictly NO text, NO letters, NO calligraphy, NO watermark.`;
}

export function mapRawSpecToQuote({ spec, raw, istInfo, seq, existingIds, existingTexts, recentOpeningsSet, musicBedUrl }) {
  if (!raw || typeof raw.text !== 'string') return null;
  const cleanText = raw.text.trim().replace(/\s+/g, ' ');
  if (cleanText.length < 15) return null;

  const normText = normalizeTextKey(cleanText);
  if (existingTexts.has(normText)) return null;

  const openingKey = normalizeTextKey(extractOpening(cleanText));
  if (openingKey && recentOpeningsSet && recentOpeningsSet.has(openingKey)) {
    console.warn(`Skipped quote with repeated recent opening: "${openingKey}"`);
    return null;
  }

  const stamp = istInfo.dateStr.replaceAll('-', '');
  let id = `cf_${stamp}_${spec.specKey}_${String(seq).padStart(2, '0')}`;
  let bump = 1;
  while (existingIds.has(id)) {
    id = `cf_${stamp}_${spec.specKey}_${String(seq).padStart(2, '0')}_${bump++}`;
  }

  const defaultTemplateId = VALID_TEMPLATES.has(spec.defaultTemplateId) ? spec.defaultTemplateId : 'midnight';
  const category =
    spec.region === 'global'
      ? (VALID_GLOBAL_CATEGORIES.has(spec.category) ? spec.category : 'mindset')
      : (VALID_INDIA_CATEGORIES.has(spec.category) ? spec.category : 'motivation');

  const rawTags = Array.isArray(raw.tags)
    ? raw.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean)
    : [];
  const tags = [...new Set([...spec.baseTags, ...rawTags])].slice(0, 6);

  const author = spec.fixedAuthor
    ? spec.fixedAuthor
    : (typeof raw.author === 'string' &&
      raw.author.trim() &&
      raw.author.trim().toLowerCase() !== 'null' &&
      raw.author.trim().toLowerCase() !== 'unknown'
      ? raw.author.trim()
      : null);

  const ribbonTitle =
    typeof raw.ribbonTitle === 'string' && raw.ribbonTitle.trim()
      ? raw.ribbonTitle.trim().slice(0, 36)
      : spec.ribbonTitle;

  // Strict enforcement: ONLY morning_festival sets voiceScriptTemplate with {name}.
  let voiceScriptTemplate = null;
  if (spec.pillar === 'morning_festival' && spec.allowVoiceScript) {
    const rawVoice = typeof raw.voiceScriptTemplate === 'string' ? raw.voiceScriptTemplate.trim().replace(/\s+/g, ' ') : '';
    voiceScriptTemplate = rawVoice.includes('{name}') && rawVoice.length >= 10
      ? rawVoice
      : buildVoiceScriptFallback(spec.languageCode, ribbonTitle, istInfo.weekday);
  }

  const jpgRelPath = spec.fixedJpgRelPath || `media/daily/${istInfo.dateStr}/${id}.jpg`;
  const backgroundImageUrl = `${CDN_BASE}${jpgRelPath}`;
  const artPrompt = buildBespokeArtPrompt(spec, raw.visualScene);
  const fallbackArtPrompt = `Atmospheric photography, ${spec.fallbackScene}, clean center space, no text, no letters, no watermark.`;

  const quote = {
    id,
    pillar: spec.pillar,
    text: cleanText,
    ...(author ? { author } : {}),
    category,
    languageCode: spec.languageCode,
    defaultTemplateId,
    publishDate: istInfo.dateStr,
    ...(spec.dayOfWeek ? { dayOfWeek: spec.dayOfWeek } : {}),
    isFestival: Boolean(spec.isFestival),
    regions: [...spec.regions],
    tags,
    deityOrMoodBadge: ribbonTitle,
    ribbonTitle,
    visualStyle: spec.visualStyle,
    voiceScriptTemplate,
    musicBedUrl: musicBedUrl || null,
    textPlacement: 'center',
    backgroundImageUrl,
    mediaType: 'image',
  };

  if (spec.region === 'india') {
    quote.faithTag = VALID_FAITH_TAGS.has(spec.faithTag) ? spec.faithTag : 'all';
    const langStates = INDIA_LANG_STATES[spec.languageCode] || ['OTHER'];
    quote.stateTags =
      Array.isArray(spec.customStateTags) && spec.customStateTags.length > 0
        ? [...new Set([...spec.customStateTags, ...langStates])]
        : [...langStates];
  }

  Object.defineProperty(quote, '_spec', { value: spec, enumerable: false });
  Object.defineProperty(quote, '_artPrompt', { value: artPrompt, enumerable: false });
  Object.defineProperty(quote, '_fallbackArtPrompt', { value: fallbackArtPrompt, enumerable: false });
  Object.defineProperty(quote, '_jpgRelPath', { value: jpgRelPath, enumerable: false });

  existingIds.add(id);
  existingTexts.add(normText);
  return quote;
}

function referencesPrunedMedia(quote, prunedDates) {
  if (!prunedDates || prunedDates.size === 0) return false;
  const urls = [quote?.backgroundImageUrl, quote?.videoUrl, quote?.musicBedUrl];
  for (const url of urls) {
    if (typeof url !== 'string') continue;
    for (const oldDate of prunedDates) {
      if (url.includes(`/media/daily/${oldDate}/`)) return true;
    }
  }
  return false;
}

function isBulkPoolArtUrl(url) {
  return typeof url === 'string' && /\/cf_bulk_\d{8}_\d+/i.test(url);
}

/**
 * Strips any existing quotes whose local `media/...` image file does not exist on disk
 * or fails >5KB verification. Also downgrades missing `.mp4` videos and clears missing `.mp3` beds.
 */
export async function stripMissingMediaQuotes(repoRoot, quotes) {
  const cleaned = [];
  for (const q of Array.isArray(quotes) ? quotes : []) {
    if (!q || typeof q.id !== 'string' || typeof q.text !== 'string') continue;
    const localImg = resolveLocalMediaPath(repoRoot, q.backgroundImageUrl);
    if (!localImg || !(await verifySavedImage(localImg))) {
      continue;
    }
    const copy = { ...q };
    if (copy.videoUrl) {
      const localVid = resolveLocalMediaPath(repoRoot, copy.videoUrl);
      let vidOk = false;
      if (localVid) {
        try {
          const st = await fs.stat(localVid);
          vidOk = st.isFile() && st.size > 5120;
        } catch {
          vidOk = false;
        }
      }
      if (!vidOk) {
        delete copy.videoUrl;
        copy.mediaType = 'image';
      }
    }
    if (copy.musicBedUrl) {
      const localAud = resolveLocalMediaPath(repoRoot, copy.musicBedUrl);
      if (localAud) {
        try {
          const st = await fs.stat(localAud);
          if (!st.isFile() || st.size <= 1024) copy.musicBedUrl = null;
        } catch {
          copy.musicBedUrl = null;
        }
      }
    }
    cleaned.push(copy);
  }
  return cleaned;
}

/**
 * Purges legacy items that either:
 * 1) share a duplicate `backgroundImageUrl` (count > 1 for non-bulk items, or > 3 for bulk-pool artworks, or in `bannedBgs`),
 * 2) point to synthetic `_bed.mp3` sine-wave audio, or
 * 3) violate strict artwork / daily media rules.
 */
export function purgeAndDeduplicateQuotes(quotes, prunedDates = new Set(), bannedBgs = new Set()) {
  const list = Array.isArray(quotes) ? quotes : [];
  const bgToIds = new Map();
  for (const q of list) {
    const bg = typeof q?.backgroundImageUrl === 'string' ? q.backgroundImageUrl.trim() : '';
    const qid = typeof q?.id === 'string' ? q.id.trim() : '';
    if (bg && qid) {
      if (!bgToIds.has(bg)) bgToIds.set(bg, new Set());
      bgToIds.get(bg).add(qid);
    }
  }

  const seenIds = new Set();
  const seenTexts = new Set();
  const seenBgCounts = new Map();
  const cleaned = [];

  for (const q of list) {
    if (!q || typeof q.id !== 'string' || typeof q.text !== 'string') continue;
    const bg = typeof q.backgroundImageUrl === 'string' ? q.backgroundImageUrl.trim() : '';
    if (!isAllowedDailyMediaUrl(bg)) continue;
    if (referencesPrunedMedia(q, prunedDates)) continue;
    if (isLegacySineAudioUrl(q.musicBedUrl) || isLegacySineAudioUrl(q.videoUrl)) continue;

    const isBulkArt = isBulkPoolArtUrl(bg);
    const maxUses = isBulkArt ? 3 : 1;
    // Purge legacy items sharing a duplicate backgroundImageUrl across distinct quote IDs
    if (bannedBgs.has(bg) || (bgToIds.get(bg)?.size || 0) > maxUses) continue;

    const norm = normalizeTextKey(q.text);
    const usedCount = seenBgCounts.get(bg) || 0;
    if (!norm || seenIds.has(q.id) || seenTexts.has(norm) || usedCount >= maxUses) continue;
    seenIds.add(q.id);
    seenTexts.add(norm);
    seenBgCounts.set(bg, usedCount + 1);
    cleaned.push(q);
  }
  return cleaned;
}

function sortNewestFirst(quotes) {
  return [...quotes].sort((a, b) => {
    const da = a.publishDate || '';
    const db = b.publishDate || '';
    if (da !== db) return db.localeCompare(da);
    return String(b.id || '').localeCompare(String(a.id || ''));
  });
}

function isIndiaVideoQuote(q) {
  if (!q || String(q.mediaType || '').toLowerCase() !== 'video' || !q.videoUrl) return false;
  const regions = Array.isArray(q.regions) ? q.regions.map((r) => String(r).toLowerCase()) : [];
  return regions.length === 0 || regions.includes('india');
}

function isCleanGlobalQuote(q) {
  if (!q || String(q.mediaType || 'image').toLowerCase() === 'video') return false;
  if (String(q.languageCode || '').toLowerCase() !== 'en_global') return false;
  if (Array.isArray(q.stateTags) && q.stateTags.length > 0) return false;
  const faith = String(q.faithTag || '').trim().toLowerCase();
  if (faith && faith !== 'all') return false;
  const regions = Array.isArray(q.regions) ? q.regions.map((r) => String(r).toLowerCase()) : [];
  if (regions.includes('india')) return false;
  return regions.length === 0 || regions.includes('global') || regions.includes('west');
}

function resolveCategoryBucketForQuote(q) {
  const lang = String(q.languageCode || '').toLowerCase();
  const cat = String(q.category || '').toLowerCase();
  const regions = Array.isArray(q.regions) ? q.regions.map((r) => String(r).toLowerCase()) : [];
  if (lang === 'en_global' || (!regions.includes('india') && !INDIA_LANG_STATES[lang])) {
    if (cat === 'faith' || cat === 'gratitude') return 'global_faith';
    if (cat === 'motivation') return 'global_motivation';
    if (cat === 'mindset' || cat === 'affirmations' || cat === 'stoic') return 'global_mindset';
    return 'global_morning';
  }
  if (cat === 'bhakti') return 'india_bhakti';
  if (cat === 'suvichar') return 'india_suvichar';
  if (cat === 'motivation') return 'india_motivation';
  if (cat === 'festival') return 'india_festival';
  return 'india_morning';
}

async function collectGlobalDuplicateBackgrounds(repoRoot, existingMainQuotes, quoteBucketIds, existingIndex) {
  const bgToIds = new Map();
  function scanList(list) {
    for (const q of Array.isArray(list) ? list : []) {
      const bg = typeof q?.backgroundImageUrl === 'string' ? q.backgroundImageUrl.trim() : '';
      const id = typeof q?.id === 'string' ? q.id.trim() : '';
      if (!bg || !id) continue;
      if (!bgToIds.has(bg)) bgToIds.set(bg, new Set());
      bgToIds.get(bg).add(id);
    }
  }
  scanList(existingMainQuotes);
  for (const bucketId of quoteBucketIds) {
    const meta = existingIndex?.buckets?.[bucketId];
    const relPath = meta?.path || `feeds/${bucketId}.json`;
    const doc = await readJsonSafe(path.join(repoRoot, relPath), { quotes: [] });
    scanList(doc?.quotes);
  }
  const banned = new Set();
  for (const [bg, ids] of bgToIds.entries()) {
    const maxUses = isBulkPoolArtUrl(bg) ? 3 : 1;
    if (ids.size > maxUses) banned.add(bg);
  }
  return banned;
}

async function runLegacyPurgeOnRepo({ repoRoot, nowIso, prunedDates = new Set() }) {
  const mainFeedPath = path.join(repoRoot, 'dinora_feed_v1.json');
  const existingMain = await readJsonSafe(mainFeedPath, { version: 1, templates: [], quotes: [], audioTracks: [] });
  const feedsDir = path.join(repoRoot, 'feeds');
  const indexPath = path.join(feedsDir, 'index.json');
  const existingIndex = await readJsonSafe(indexPath, { version: 1, buckets: {} });
  const quoteBucketIds = new Set([
    ...Object.keys(existingIndex?.buckets || {}).filter((k) => k !== 'poetry_shayari' && k !== 'memes_jokes'),
    'india_videos',
    'global_en',
  ]);
  const bannedBgs = await collectGlobalDuplicateBackgrounds(repoRoot, existingMain?.quotes, quoteBucketIds, existingIndex);

  const verifiedMainOnDisk = await stripMissingMediaQuotes(
    repoRoot,
    purgeAndDeduplicateQuotes(existingMain?.quotes, prunedDates, bannedBgs).slice(0, MAX_MAIN_FEED_ITEMS),
  );
  const purgedMainQuotes = verifiedMainOnDisk.filter((q) => q.pillar === 'morning_festival' || !q.voiceScriptTemplate);

  await writeJsonPretty(mainFeedPath, {
    version: existingMain?.version || 1,
    updatedAt: nowIso,
    templates: Array.isArray(existingMain?.templates) ? existingMain.templates : [],
    audioTracks: Array.isArray(existingMain?.audioTracks)
      ? existingMain.audioTracks.filter((t) => !t?.isProcedural && !isLegacySineAudioUrl(t?.url || t?.audioUrl))
      : [],
    quotes: purgedMainQuotes,
  });

  const bucketUpdates = {};

  for (const bucketId of quoteBucketIds) {
    const meta = existingIndex?.buckets?.[bucketId];
    const relPath = meta?.path || `feeds/${bucketId}.json`;
    const filePath = path.join(repoRoot, relPath);
    const doc = await readJsonSafe(filePath, {
      version: 1,
      bucket: bucketId,
      region: meta?.region || 'india',
      category: meta?.category || 'all',
      quotes: [],
    });
    const verifiedBucketOnDisk = await stripMissingMediaQuotes(
      repoRoot,
      sortNewestFirst(purgeAndDeduplicateQuotes(doc?.quotes, prunedDates, bannedBgs)).slice(0, MAX_BUCKET_ITEMS),
    );
    const cleaned = verifiedBucketOnDisk.filter((q) => q.pillar === 'morning_festival' || !q.voiceScriptTemplate);
    await writeJsonPretty(filePath, {
      ...doc,
      count: cleaned.length,
      updatedAt: nowIso,
      quotes: cleaned,
    });
    if (bucketId !== 'global_en') {
      bucketUpdates[bucketId] = {
        path: relPath,
        region: meta?.region || doc.region || 'india',
        category: meta?.category || doc.category || 'all',
        count: cleaned.length,
        updatedAt: nowIso,
      };
    }
  }

  // Remove orphaned files inside media/daily/<date>/ not referenced by surviving quotes, audioTracks, or poetry
  const referencedRelPaths = new Set();
  const addRefUrl = (u) => {
    if (typeof u === 'string' && u.startsWith(CDN_BASE)) {
      referencedRelPaths.add(u.slice(CDN_BASE.length));
    }
  };
  for (const q of purgedMainQuotes) {
    addRefUrl(q.backgroundImageUrl);
    addRefUrl(q.videoUrl);
    addRefUrl(q.musicBedUrl);
  }
  for (const t of Array.isArray(existingMain?.audioTracks) ? existingMain.audioTracks : []) {
    addRefUrl(t?.audioUrl || t?.url);
  }
  const poetryDoc = await readJsonSafe(path.join(feedsDir, 'poetry_shayari.json'), { items: [], audioTracks: [] });
  for (const p of Array.isArray(poetryDoc?.items) ? poetryDoc.items : []) {
    addRefUrl(p?.musicBedUrl);
  }
  for (const t of Array.isArray(poetryDoc?.audioTracks) ? poetryDoc.audioTracks : []) {
    addRefUrl(t?.audioUrl || t?.url);
  }
  const dailyMediaRoot = path.join(repoRoot, 'media', 'daily');
  try {
    const dateDirs = await fs.readdir(dailyMediaRoot, { withFileTypes: true });
    for (const d of dateDirs) {
      if (!d.isDirectory()) continue;
      const dirPath = path.join(dailyMediaRoot, d.name);
      const files = await fs.readdir(dirPath, { withFileTypes: true });
      let remaining = 0;
      for (const f of files) {
        if (!f.isFile()) continue;
        const rel = `media/daily/${d.name}/${f.name}`;
        if (!referencedRelPaths.has(rel)) {
          await fs.rm(path.join(dirPath, f.name), { force: true });
        } else {
          remaining++;
        }
      }
      if (remaining === 0) {
        await fs.rm(dirPath, { recursive: true, force: true });
      }
    }
  } catch {
    // ignore if no media/daily yet
  }

  await syncSuperAppManifest({ repoRoot, nowIso, bucketUpdates });
  console.log(`Legacy purge complete: retained ${purgedMainQuotes.length} unique-art non-sine quotes.`);
}

async function syncCategoryBuckets({ repoRoot, feedsDir, newQuotes, indiaVideos, prunedDates, bannedBgs = new Set(), nowIso }) {
  const indexPath = path.join(feedsDir, 'index.json');
  const existingIndex = await readJsonSafe(indexPath, null);
  const touchedPaths = [];

  if (!existingIndex || typeof existingIndex !== 'object' || !existingIndex.buckets) {
    return touchedPaths;
  }

  const additionsByBucket = new Map();
  for (const q of newQuotes) {
    const bucketId = resolveCategoryBucketForQuote(q);
    if (!additionsByBucket.has(bucketId)) additionsByBucket.set(bucketId, []);
    additionsByBucket.get(bucketId).push(q);
  }

  const bucketUpdates = {};
  for (const [bucketId, meta] of Object.entries(existingIndex.buckets)) {
    if (bucketId === 'india_videos' || bucketId === 'poetry_shayari' || bucketId === 'memes_jokes') continue;
    const relPath = meta?.path || `feeds/${bucketId}.json`;
    const filePath = path.join(repoRoot, relPath);
    const doc = await readJsonSafe(filePath, {
      version: 1,
      bucket: bucketId,
      region: meta?.region || 'global',
      category: meta?.category || 'all',
      quotes: [],
    });
    const extra = additionsByBucket.get(bucketId) || [];
    const existingOnDisk = await stripMissingMediaQuotes(repoRoot, doc.quotes);
    const existingPurged = purgeAndDeduplicateQuotes(existingOnDisk, prunedDates, bannedBgs);
    const combined = sortNewestFirst(
      purgeAndDeduplicateQuotes([...extra, ...existingPurged], prunedDates),
    ).slice(0, MAX_BUCKET_ITEMS);

    doc.quotes = combined;
    doc.count = combined.length;
    doc.updatedAt = nowIso;
    await writeJsonPretty(filePath, doc);
    touchedPaths.push(relPath);

    bucketUpdates[bucketId] = {
      ...meta,
      path: relPath,
      count: combined.length,
      updatedAt: nowIso,
    };
  }

  bucketUpdates.india_videos = {
    path: 'feeds/india_videos.json',
    region: 'india',
    category: 'videos',
    count: indiaVideos.length,
    updatedAt: nowIso,
  };

  const manifestPaths = await syncSuperAppManifest({ repoRoot, nowIso, bucketUpdates });
  touchedPaths.push(...manifestPaths);
  return touchedPaths;
}

async function runSelfTest() {
  const istInfo = getIstDateInfo(new Date('2026-12-12T05:00:00Z'));
  const radarMock = {
    panchang: { hinduMonth: 'Margashirsha', paksha: 'Shukla', tithi: 'Tritiya', vratOrSpecial: 'Mock Ekadashi' },
    todayEvents: [normalizeRadarEvent({ title: 'Mock Ekadashi', type: 'vrat', faithTag: 'hindu', stateTags: ['ALL'], languages: ['hi', 'en_in'] }, false)],
    tomorrowEvents: [normalizeRadarEvent({ title: 'Mock Tomorrow', type: 'festival', faithTag: 'all', stateTags: ['GJ'], languages: ['gu', 'hi'] }, true)],
  };

  const { specs } = buildDailyQuoteSpecs(istInfo, radarMock, []);
  const pillarsPresent = new Set(specs.map((s) => s.pillar));
  for (const req of ['billionaire_mindset', 'legends_biography', 'life_reality', 'bhakti_daily', 'morning_festival']) {
    if (!pillarsPresent.has(req)) throw new Error(`Self-test failed: missing pillar ${req}`);
  }

  const audioRotator = await createRealAudioRotator(REPO_ROOT, istInfo.dateStr);
  const ids = new Set();
  const texts = new Set();
  const mapped = [];
  let seq = 1;
  for (const spec of specs) {
    const musicUrl = audioRotator.nextTrackUrl(spec.audioPillar);
    const quote = mapRawSpecToQuote({
      spec,
      raw: {
        specKey: spec.specKey,
        text: `Test unique high-conviction quote number ${seq} for ${spec.pillar} and ${spec.languageCode} with rich depth.`,
        author: spec.fixedAuthor || null,
        ribbonTitle: spec.ribbonTitle,
        voiceScriptTemplate: 'शुभ प्रभात! {name} की तरफ से मंगलकामनाएँ।',
        visualScene: `Unique bespoke visual scene ${seq} for ${spec.specKey}`,
        tags: ['test'],
      },
      istInfo,
      seq: seq++,
      existingIds: ids,
      existingTexts: texts,
      recentOpeningsSet: new Set(),
      musicBedUrl: musicUrl,
    });
    if (!quote) throw new Error(`Self-test failed: quote mapping returned null for ${spec.specKey}`);
    mapped.push(quote);
  }

  // Verify strict 1-to-1 unique artwork URLs
  const bgUrls = mapped.map((q) => q.backgroundImageUrl);
  if (new Set(bgUrls).size !== mapped.length) {
    throw new Error('Self-test failed: duplicate backgroundImageUrl generated across quotes');
  }

  // Verify ONLY morning_festival has voiceScriptTemplate containing {name}, all others strictly null
  for (const q of mapped) {
    if (q.pillar === 'morning_festival') {
      if (!q.voiceScriptTemplate || !q.voiceScriptTemplate.includes('{name}')) {
        throw new Error(`Self-test failed: morning_festival quote missing {name} voiceScriptTemplate`);
      }
    } else if (q.voiceScriptTemplate !== null) {
      throw new Error(`Self-test failed: non-morning pillar ${q.pillar} must have voiceScriptTemplate: null`);
    }
  }

  // Verify legacy duplicate + _bed.mp3 purge
  const legacyItems = [
    { ...mapped[0], id: 'leg_dup_1', backgroundImageUrl: `${CDN_BASE}media/daily/2026-12-12/shared.jpg` },
    { ...mapped[1], id: 'leg_dup_2', backgroundImageUrl: `${CDN_BASE}media/daily/2026-12-12/shared.jpg` },
    { ...mapped[2], id: 'leg_bed', backgroundImageUrl: `${CDN_BASE}media/daily/2026-12-12/unique_bed.jpg`, musicBedUrl: `${CDN_BASE}media/daily/2026-12-12/hindu_daily_bed.mp3` },
    mapped[3],
  ];
  const purged = purgeAndDeduplicateQuotes(legacyItems);
  if (purged.length !== 1 || purged[0].id !== mapped[3].id) {
    throw new Error(`Self-test failed: expected only 1 valid item after purging duplicates and _bed.mp3, got ${purged.length}`);
  }

  // Verify empty audio dir -> musicBedUrl: null when autoFetch=false, >=2 real MP3s -> no consecutive duplicate song,
  // and autoFetch=true -> fetches distinct daily CC0 clips into media/daily/<dateKey>/audio_<mood>_<idx>.mp3
  const tmpAudioRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dinora-audio-test-'));
  try {
    await fs.mkdir(path.join(tmpAudioRoot, 'audio', 'billionaire'), { recursive: true });
    await fs.mkdir(path.join(tmpAudioRoot, 'audio', 'morning'), { recursive: true });
    await fs.writeFile(path.join(tmpAudioRoot, 'audio', 'billionaire', 'track_a.mp3'), Buffer.alloc(2048, 1));
    await fs.writeFile(path.join(tmpAudioRoot, 'audio', 'billionaire', 'track_b.mp3'), Buffer.alloc(2048, 2));
    await fs.writeFile(path.join(tmpAudioRoot, 'audio', 'billionaire', 'ignored_bed.mp3'), Buffer.alloc(2048, 3));
    const rotator = await createRealAudioRotator(tmpAudioRoot, '2026-12-12');
    const b1 = rotator.nextTrackUrl('billionaire');
    const b2 = rotator.nextTrackUrl('billionaire');
    const b3 = rotator.nextTrackUrl('billionaire');
    if (!b1 || !b2 || b1 === b2 || b2 === b3 || b1.includes('_bed.mp3') || b2.includes('_bed.mp3')) {
      throw new Error('Self-test failed: real MP3 rotation failed to avoid consecutive duplicates or skip _bed.mp3');
    }
    if (rotator.nextTrackUrl('morning') !== null) {
      throw new Error('Self-test failed: empty audio/morning/ with autoFetch=false must return null');
    }

    let mockSeq = 1;
    const autoRotator = await createRealAudioRotator(tmpAudioRoot, '2026-12-12', {
      autoFetch: true,
      dateKey: '2026-12-12',
      moodCounts: { morning: 2 },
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
          title: `Mock Sunrise ${mockSeq++}`,
          mood,
          license: 'cc0',
          origin: 'openverse',
          sourceUrl,
          durationSec: 15,
        };
      },
    });
    const m1 = autoRotator.nextTrackUrl('morning');
    const m2 = autoRotator.nextTrackUrl('morning');
    if (!m1 || !m2 || m1 === m2 || !m1.includes('media/daily/2026-12-12/audio_morning_')) {
      throw new Error('Self-test failed: autoFetch morning clips did not generate distinct daily CDN URLs');
    }
    const morningCatalog = autoRotator.listCatalogTracks(['morning']);
    if (morningCatalog.length !== 2 || morningCatalog.some((t) => t.isProcedural)) {
      throw new Error('Self-test failed: autoFetch audioTracks catalog invalid');
    }
  } finally {
    await fs.rm(tmpAudioRoot, { recursive: true, force: true });
  }

  // Verify bulk specs (60-80 quotes across 5 pillars & 30-40 unique artworks)
  const bulkPlan = buildDailyQuoteSpecs(istInfo, radarMock, [], { bulk: true });
  if (bulkPlan.specs.length < 60 || bulkPlan.specs.length > 80) {
    throw new Error(`Self-test failed: bulk mode expected 60-80 quotes, got ${bulkPlan.specs.length}`);
  }
  if (bulkPlan.bulkArtworkCount < 30 || bulkPlan.bulkArtworkCount > 40) {
    throw new Error(`Self-test failed: bulk mode expected 30-40 unique artworks, got ${bulkPlan.bulkArtworkCount}`);
  }
  const bulkPillars = new Set(bulkPlan.specs.map((s) => s.pillar));
  for (const req of ['billionaire_mindset', 'legends_biography', 'life_reality', 'bhakti_daily', 'morning_festival']) {
    if (!bulkPillars.has(req)) throw new Error(`Self-test failed: bulk mode missing pillar ${req}`);
  }

  // Verify stripMissingMediaQuotes + cf_bulk shared art retention
  const tmpDiskRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dinora-quote-disk-'));
  try {
    const validRel = `media/daily/${istInfo.dateStr}/cf_bulk_20261212_01.jpg`;
    await fs.mkdir(path.join(tmpDiskRoot, 'media', 'daily', istInfo.dateStr), { recursive: true });
    await fs.writeFile(path.join(tmpDiskRoot, validRel), Buffer.alloc(6000, 3));
    const bulkQ1 = { ...mapped[0], id: 'b_q1', text: 'Bulk test quote 1 unique text', backgroundImageUrl: `${CDN_BASE}${validRel}` };
    const bulkQ2 = { ...mapped[1], id: 'b_q2', text: 'Bulk test quote 2 unique text', backgroundImageUrl: `${CDN_BASE}${validRel}` };
    const missingQ = { ...mapped[2], id: 'm_q3', text: 'Missing file quote text', backgroundImageUrl: `${CDN_BASE}media/daily/${istInfo.dateStr}/missing.jpg` };
    const diskSurvived = await stripMissingMediaQuotes(tmpDiskRoot, [bulkQ1, bulkQ2, missingQ]);
    if (diskSurvived.length !== 2 || diskSurvived.some((q) => q.id === 'm_q3')) {
      throw new Error('Self-test failed: stripMissingMediaQuotes did not remove missing file quote');
    }
    const bulkDeduped = purgeAndDeduplicateQuotes(diskSurvived);
    if (bulkDeduped.length !== 2) {
      throw new Error('Self-test failed: cf_bulk shared artwork quotes were wrongly purged');
    }
  } finally {
    await fs.rm(tmpDiskRoot, { recursive: true, force: true });
  }

  // Verify Gemini model fallback chain, deprecated param removal, 404 skip, 503/429 retries, and Cloudflare fallback
  const expectedModels = ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash'];
  if (JSON.stringify(FALLBACK_GEMINI_MODELS) !== JSON.stringify(expectedModels)) {
    throw new Error(`Self-test failed: unexpected FALLBACK_GEMINI_MODELS ${JSON.stringify(FALLBACK_GEMINI_MODELS)}`);
  }
  const deprecatedTestName = ['gemini', '2.5', 'flash'].join('-');
  if (JSON.stringify(resolveGeminiModels(deprecatedTestName)) !== JSON.stringify(expectedModels)) {
    throw new Error('Self-test failed: resolveGeminiModels did not ignore deprecated model');
  }
  if (JSON.stringify(resolveGeminiModels('gemini-3.8-flash')) !== JSON.stringify(['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.6-flash'])) {
    throw new Error('Self-test failed: resolveGeminiModels did not prioritize valid GEMINI_MODEL');
  }
  if (JSON.stringify(GEMINI_MODELS) !== JSON.stringify(resolveGeminiModels())) {
    throw new Error('Self-test failed: GEMINI_MODELS mismatch');
  }

  const forbiddenConfigFields = ['temperature', 'topP', 'top_p', 'topK', 'top_k'];
  const jsonCallLog = [];
  const res404And503 = await callGeminiJson({
    geminiKey: 'test-key',
    prompt: 'Return JSON',
    label: 'Test404And503',
    models: expectedModels,
    cfAccountId: '',
    cfApiToken: '',
    retryDelaysMs: [0, 0],
    fetchFn: async (url, init) => {
      const body = JSON.parse(init.body);
      for (const field of forbiddenConfigFields) {
        if (field in (body.generationConfig || {})) {
          throw new Error(`Self-test failed: deprecated field "${field}" present in generationConfig`);
        }
      }
      if (body.generationConfig?.responseMimeType !== 'application/json') {
        throw new Error('Self-test failed: responseMimeType missing in callGeminiJson');
      }
      jsonCallLog.push(url);
      if (url.includes('gemini-3.5-flash-lite')) {
        return new Response('Not Found', { status: 404 });
      }
      if (url.includes('gemini-3.6-flash')) {
        const count = jsonCallLog.filter((u) => u.includes('gemini-3.6-flash')).length;
        if (count <= 2) return new Response('High Demand', { status: 503 });
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('Unexpected', { status: 500 });
    },
  });
  if (res404And503.model !== 'gemini-3.6-flash' || res404And503.parsed?.ok !== true) {
    throw new Error('Self-test failed: callGeminiJson did not fall back from 404 to 3.6-flash');
  }
  const callsToLite = jsonCallLog.filter((u) => u.includes('gemini-3.5-flash-lite')).length;
  const callsTo36 = jsonCallLog.filter((u) => u.includes('gemini-3.6-flash')).length;
  if (callsToLite !== 1 || callsTo36 !== 3) {
    throw new Error(`Self-test failed: expected 1 call on 404 model and 3 calls (2 retries) on 503 model, got ${callsToLite}/${callsTo36}`);
  }

  // Verify 503 exhaustion across all 3 Gemini models triggers Cloudflare Workers AI fallback
  const cfCallLog = [];
  const resCfFallback = await callGeminiJson({
    geminiKey: 'test-key',
    prompt: 'Return JSON array',
    label: 'TestCfFallback',
    models: expectedModels,
    cfAccountId: 'acct-123',
    cfApiToken: 'tok-456',
    retryDelaysMs: [0, 0],
    fetchFn: async (url) => {
      cfCallLog.push(url);
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response('Service Unavailable', { status: 503 });
      }
      if (url.includes('api.cloudflare.com')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: { response: 'Here is the JSON:\n```json\n[{"specKey":"a","text":"Valid CF fallback quote"}]\n```' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('Unknown', { status: 500 });
    },
  });
  const geminiCallsInCf = cfCallLog.filter((u) => u.includes('generativelanguage.googleapis.com')).length;
  if (geminiCallsInCf !== 9 || !resCfFallback.model.startsWith('cloudflare:') || !Array.isArray(resCfFallback.parsed) || resCfFallback.parsed[0]?.specKey !== 'a') {
    throw new Error(`Self-test failed: Cloudflare fallback test failed (geminiCalls=${geminiCallsInCf}, model=${resCfFallback.model})`);
  }

  // Verify callGeminiGrounded also omits deprecated sampling fields, skips 404 immediately, and retries 429 twice
  const groundedCalls = [];
  const groundedRes = await callGeminiGrounded({
    geminiKey: 'test-key',
    prompt: 'Grounded query',
    label: 'TestGrounded',
    models: expectedModels,
    retryDelaysMs: [0, 0],
    fetchFn: async (url, init) => {
      const body = JSON.parse(init.body);
      for (const field of forbiddenConfigFields) {
        if (field in (body.generationConfig || {})) {
          throw new Error(`Self-test failed: deprecated field "${field}" in grounded generationConfig`);
        }
      }
      groundedCalls.push(url);
      if (url.includes('gemini-3.5-flash-lite')) return new Response('Not Found', { status: 404 });
      if (url.includes('gemini-3.6-flash')) return new Response('Rate Limit', { status: 429 });
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: '```json\n{"grounded":true}\n```' }] } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });
  if (groundedRes.model !== 'gemini-3.8-flash' || groundedRes.parsed?.grounded !== true || groundedCalls.length !== 5) {
    throw new Error(`Self-test failed: callGeminiGrounded retry/fallback failed (calls=${groundedCalls.length}, model=${groundedRes.model})`);
  }

  // Verify staggered concurrency helper enforces limit=2 & staggerMs
  let activeCount = 0;
  let maxActiveSeen = 0;
  const dispatchTimes = [];
  await runWithConcurrency([1, 2, 3], 2, async () => {
    dispatchTimes.push(Date.now());
    activeCount++;
    if (activeCount > maxActiveSeen) maxActiveSeen = activeCount;
    await new Promise((r) => setTimeout(r, 20));
    activeCount--;
  }, { staggerMs: 40 });
  if (maxActiveSeen > 2 || dispatchTimes.length !== 3 || dispatchTimes[1] - dispatchTimes[0] < 30) {
    throw new Error('Self-test failed: runWithConcurrency stagger/limit enforcement failed');
  }

  console.log(`daily_factory self-test passed: ${mapped.length} daily 1-to-1 quotes + ${bulkPlan.specs.length} bulk quotes (${bulkPlan.bulkArtworkCount} artworks) across 5 pillars, strict voiceScriptTemplate gating, >5KB image cleanup gate, real-MP3 rotation, Gemini 404/503/429 & Cloudflare fallback, and legacy duplicate/_bed.mp3 purge verified.`);
}

function chunkQuoteSpecs(specs, chunkSize) {
  const chunks = [];
  for (let i = 0; i < specs.length; i += chunkSize) {
    chunks.push(specs.slice(i, i + chunkSize));
  }
  return chunks;
}

async function main() {
  if (process.argv.includes('--self-test')) {
    await runSelfTest();
    return;
  }

  if (process.argv.includes('--purge-legacy')) {
    await runLegacyPurgeOnRepo({ repoRoot: REPO_ROOT, nowIso: new Date().toISOString() });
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
  const endTotalTimer = startTimer('daily_factory_total');
  const istInfo = getIstDateInfo();
  const dailyDir = path.join(REPO_ROOT, 'media', 'daily', istInfo.dateStr);
  await fs.mkdir(dailyDir, { recursive: true });

  const { historyPath, entries: historyEntries, recentEntries } = await loadThemesHistory(REPO_ROOT, istInfo.dateStr);
  const recentOpeningsSet = new Set(
    recentEntries.flatMap((e) =>
      Array.isArray(e?.quoteOpenings) ? e.quoteOpenings.map((o) => normalizeTextKey(o?.opening)).filter(Boolean) : [],
    ),
  );

  const activeCalendarFestivals = await loadActiveCalendarFestivals(istInfo.dateStr);
  const endRadarTimer = startTimer('daily_gemini_radar');
  const radarResult = await discoverLiveEvents(geminiKey, istInfo, activeCalendarFestivals, recentEntries, { cfAccountId, cfApiToken });
  endRadarTimer();
  const { styleChoice, specs } = buildDailyQuoteSpecs(istInfo, radarResult, recentEntries, { bulk: isBulk });

  const dailyAudioPillars = ['billionaire', 'biography', 'reality', 'bhakti', 'morning'];
  const moodCounts = {};
  for (const s of specs) {
    moodCounts[s.audioPillar] = (moodCounts[s.audioPillar] || 0) + 1;
  }

  console.log(`=== Dinora ${isBulk ? 'BULK SEED ' : ''}Daily Quotes Factory | IST ${istInfo.dateStr} | specs=${specs.length} ===`);

  const specChunks = isBulk ? chunkQuoteSpecs(specs, 15) : [specs];
  const [chunkPayloads, audioRotator] = await Promise.all([
    (async () => {
      const endQuotesTimer = startTimer('daily_gemini_quotes');
      try {
        return await runWithConcurrency(specChunks, 2, async (chunk, chunkIdx) => {
          const { parsed } = await callGeminiJson({
            geminiKey,
            cfAccountId,
            cfApiToken,
            prompt: buildGeminiQuotesPrompt(istInfo, chunk, radarResult, recentEntries),
            label: isBulk ? `Daily Quotes Generator [${chunkIdx + 1}/${specChunks.length}]` : 'Daily Quotes Generator',
          });
          return Array.isArray(parsed)
            ? parsed
            : Array.isArray(parsed?.quotes)
            ? parsed.quotes
            : Array.isArray(parsed?.items)
            ? parsed.items
            : [];
        }, { staggerMs: 1200 });
      } finally {
        endQuotesTimer();
      }
    })(),
    (async () => {
      const endAudioTimer = startTimer('daily_cc0_audio_fetch');
      try {
        return await createRealAudioRotator(REPO_ROOT, istInfo.dateStr, {
          dateKey: istInfo.dateStr,
          moodCounts,
          maxFetchPerMood: isBulk ? 4 : 3,
          autoFetch: true,
          durationSec: 15,
        });
      } finally {
        endAudioTimer();
      }
    })(),
  ]);
  console.log(`Daily CC0 audio pool ready: ${JSON.stringify(audioRotator.summaryCounts())}`);

  const rawBySpecKey = new Map();
  const rawByGlobalIdx = [];
  for (let c = 0; c < specChunks.length; c++) {
    const chunkRows = Array.isArray(chunkPayloads[c]) ? chunkPayloads[c] : [];
    for (let j = 0; j < specChunks[c].length; j++) {
      rawByGlobalIdx.push(chunkRows[j]);
    }
    for (const item of chunkRows) {
      const k = String(item?.specKey || '').trim();
      if (k && !rawBySpecKey.has(k)) rawBySpecKey.set(k, item);
    }
  }
  if (rawByGlobalIdx.filter(Boolean).length === 0) {
    throw new Error('Gemini returned zero quotes.');
  }

  const prunedDates = await pruneOldMediaDates(REPO_ROOT, 'daily', istInfo.dateStr, MEDIA_RETENTION_DAYS);
  const mainFeedPath = path.join(REPO_ROOT, 'dinora_feed_v1.json');
  const existingMain = await readJsonSafe(mainFeedPath, { version: 1, templates: [], quotes: [] });

  const feedsDir = path.join(REPO_ROOT, 'feeds');
  const indexDocForBg = await readJsonSafe(path.join(feedsDir, 'index.json'), { buckets: {} });
  const quoteBucketIds = new Set([
    ...Object.keys(indexDocForBg?.buckets || {}).filter((k) => k !== 'poetry_shayari' && k !== 'memes_jokes'),
    'india_videos',
    'global_en',
  ]);
  const bannedBgs = await collectGlobalDuplicateBackgrounds(REPO_ROOT, existingMain?.quotes, quoteBucketIds, indexDocForBg);
  const existingOnDisk = await stripMissingMediaQuotes(REPO_ROOT, existingMain?.quotes);
  const existingPurged = purgeAndDeduplicateQuotes(existingOnDisk, prunedDates, bannedBgs);

  const existingIds = new Set(existingPurged.map((q) => q.id));
  const existingTexts = new Set(existingPurged.map((q) => normalizeTextKey(q.text)));

  const stamp = istInfo.dateStr.replaceAll('-', '');
  const bulkArtGroupRelPath = new Map();
  if (isBulk) {
    let artIdx = 1;
    for (const spec of specs) {
      if (spec.artGroupKey && !bulkArtGroupRelPath.has(spec.artGroupKey)) {
        bulkArtGroupRelPath.set(
          spec.artGroupKey,
          `media/daily/${istInfo.dateStr}/cf_bulk_${stamp}_${String(artIdx++).padStart(2, '0')}.jpg`,
        );
      }
    }
  }

  const candidates = [];
  let seq = 1;

  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const raw = rawBySpecKey.get(spec.specKey) || rawByGlobalIdx[i];
    const track = audioRotator.nextTrack(spec.audioPillar);
    const fixedJpgRelPath = isBulk && spec.artGroupKey ? bulkArtGroupRelPath.get(spec.artGroupKey) : undefined;
    const candidate = mapRawSpecToQuote({
      spec: fixedJpgRelPath ? { ...spec, fixedJpgRelPath } : spec,
      raw,
      istInfo,
      seq,
      existingIds,
      existingTexts,
      recentOpeningsSet,
      musicBedUrl: track ? track.url : null,
    });
    if (!candidate) continue;
    Object.defineProperty(candidate, '_track', { value: track, enumerable: false });
    candidates.push(candidate);
    seq++;
  }

  const endFluxTimer = startTimer('daily_flux_images');
  const uniqueArtJobsMap = new Map();
  for (const candidate of candidates) {
    if (!uniqueArtJobsMap.has(candidate._jpgRelPath)) {
      uniqueArtJobsMap.set(candidate._jpgRelPath, {
        relPath: candidate._jpgRelPath,
        jpgPath: path.join(REPO_ROOT, candidate._jpgRelPath),
        prompt: candidate._artPrompt,
        fallbackPrompt: candidate._fallbackArtPrompt,
        label: `Flux [${path.basename(candidate._jpgRelPath, '.jpg')}]`,
      });
    }
  }

  const verifiedRelPaths = new Set();
  await runWithConcurrency([...uniqueArtJobsMap.values()], 3, async (job) => {
    try {
      await generateFluxImage({
        cfAccountId,
        cfApiToken,
        prompt: job.prompt,
        fallbackPrompt: job.fallbackPrompt,
        outJpgPath: job.jpgPath,
        label: job.label,
        repoRoot: REPO_ROOT,
      });
      if (await verifySavedImage(job.jpgPath)) {
        verifiedRelPaths.add(job.relPath);
      } else {
        await fs.rm(job.jpgPath, { force: true }).catch(() => {});
        console.warn(`Flux artwork ${job.relPath} failed >5KB check; dropping linked quote(s).`);
      }
    } catch (err) {
      await fs.rm(job.jpgPath, { force: true }).catch(() => {});
      console.warn(`Flux artwork skipped for ${job.relPath}: ${err.message}`);
    }
  });
  endFluxTimer();

  const readyArt = [];
  for (const candidate of candidates) {
    const jpgPath = path.join(REPO_ROOT, candidate._jpgRelPath);
    if (verifiedRelPaths.has(candidate._jpgRelPath) && (await verifySavedImage(jpgPath))) {
      readyArt.push({ candidate, jpgPath, ok: true });
    } else {
      console.warn(`Dropping quote ${candidate.id}: missing or <=5KB image at ${candidate._jpgRelPath}`);
    }
  }
  if (readyArt.length === 0) {
    throw new Error('Zero valid quotes survived validation & >5KB artwork verification.');
  }

  const ffmpegAvailable = await hasFfmpeg();
  const videoTargets = ffmpegAvailable
    ? readyArt.filter(({ candidate }) => candidate._spec?.allowVideo && candidate._track?.localPath).slice(0, isBulk ? 6 : 20)
    : [];
  if (videoTargets.length > 0) {
    const endVideoTimer = startTimer('daily_ffmpeg_videos');
    await runWithConcurrency(videoTargets, 2, async ({ candidate, jpgPath }) => {
      const mp4RelPath = `media/daily/${istInfo.dateStr}/${candidate.id}.mp4`;
      const mp4Ok = await renderRealAudioVideoMp4({
        jpgPath,
        mp3LocalPath: candidate._track.localPath,
        outMp4Path: path.join(REPO_ROOT, mp4RelPath),
        durationSec: 8,
      }).catch((err) => {
        console.warn(`Video render skipped for ${candidate.id}: ${err.message}`);
        return false;
      });
      if (mp4Ok) {
        candidate.mediaType = 'video';
        candidate.videoUrl = `${CDN_BASE}${mp4RelPath}`;
      }
    });
    endVideoTimer();
  }

  const newQuotes = readyArt.map((r) => r.candidate);
  const endSyncTimer = startTimer('daily_manifest_sync');

  const mergedMainQuotes = sortNewestFirst(
    purgeAndDeduplicateQuotes([...newQuotes, ...existingPurged], prunedDates),
  ).slice(0, MAX_MAIN_FEED_ITEMS);

  const nowIso = new Date().toISOString();
  const audioTracks = audioRotator.listCatalogTracks(dailyAudioPillars);

  await writeJsonPretty(mainFeedPath, {
    version: existingMain?.version || 1,
    updatedAt: nowIso,
    templates: Array.isArray(existingMain?.templates) ? existingMain.templates : [],
    audioTracks,
    quotes: mergedMainQuotes,
  });

  const indiaVideosPath = path.join(feedsDir, 'india_videos.json');
  const existingIndiaVideosDoc = await readJsonSafe(indiaVideosPath, { quotes: [] });
  const existingIndiaVideosOnDisk = await stripMissingMediaQuotes(REPO_ROOT, existingIndiaVideosDoc?.quotes);
  const indiaVideos = sortNewestFirst(
    purgeAndDeduplicateQuotes(
      [
        ...newQuotes.filter(isIndiaVideoQuote),
        ...purgeAndDeduplicateQuotes(existingIndiaVideosOnDisk, prunedDates, bannedBgs),
        ...mergedMainQuotes.filter(isIndiaVideoQuote),
      ],
      prunedDates,
    ),
  ).slice(0, MAX_SPLIT_FEED_ITEMS);

  await writeJsonPretty(indiaVideosPath, {
    version: 1,
    bucket: 'india_videos',
    region: 'india',
    category: 'videos',
    count: indiaVideos.length,
    updatedAt: nowIso,
    quotes: indiaVideos,
  });

  const globalEnPath = path.join(feedsDir, 'global_en.json');
  const existingGlobalEnDoc = await readJsonSafe(globalEnPath, { quotes: [] });
  const existingGlobalEnOnDisk = await stripMissingMediaQuotes(REPO_ROOT, existingGlobalEnDoc?.quotes);
  const globalEn = sortNewestFirst(
    purgeAndDeduplicateQuotes(
      [
        ...newQuotes.filter(isCleanGlobalQuote),
        ...purgeAndDeduplicateQuotes(existingGlobalEnOnDisk, prunedDates, bannedBgs),
        ...mergedMainQuotes.filter(isCleanGlobalQuote),
      ],
      prunedDates,
    ),
  ).slice(0, MAX_SPLIT_FEED_ITEMS);

  await writeJsonPretty(globalEnPath, {
    version: 1,
    bucket: 'global_en',
    region: 'global',
    category: 'all',
    count: globalEn.length,
    updatedAt: nowIso,
    quotes: globalEn,
  });

  const bucketUpdates = await syncCategoryBuckets({
    repoRoot: REPO_ROOT,
    feedsDir,
    newQuotes,
    indiaVideos,
    prunedDates,
    bannedBgs,
    nowIso,
  });

  const updatedHistory = buildUpdatedThemesHistory({
    entries: historyEntries,
    istInfo,
    styleChoice,
    newQuotes,
    radarEvents: [...radarResult.todayEvents, ...radarResult.tomorrowEvents],
  });
  await writeJsonPretty(historyPath, updatedHistory);

  await purgeJsdelivr([
    'dinora_feed_v1.json',
    'feeds/india_videos.json',
    'feeds/global_en.json',
    ...bucketUpdates,
  ]);
  endSyncTimer();
  endTotalTimer();

  console.log(
    `Completed ${istInfo.dateStr}: generated ${newQuotes.length} ${isBulk ? 'bulk' : '1-to-1'} quote+artwork items (${newQuotes.filter((q) => q.mediaType === 'video').length} real-audio videos). Main=${mergedMainQuotes.length}, global_en=${globalEn.length}, india_videos=${indiaVideos.length}.`,
  );
}

const isEntrypoint = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint) {
  main().catch((err) => {
    console.error('daily_factory failed:', err);
    process.exit(1);
  });
}
