import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

const CDN_BASE = 'https://cdn.jsdelivr.net/gh/aaasshhuuu/dinora-content@main/';
const PURGE_BASE = 'https://purge.jsdelivr.net/gh/aaasshhuuu/dinora-content@main/';

const DEFAULT_GEMINI_MODEL = (process.env.GEMINI_MODEL || 'gemini-4-hydrogen').trim();
const GEMINI_MODELS = [...new Set([DEFAULT_GEMINI_MODEL, 'gemini-3.5-flash', 'gemini-2.5-flash'])];

const MAX_MAIN_FEED_ITEMS = 450;
const MAX_SPLIT_FEED_ITEMS = 200;
const MAX_BUCKET_ITEMS = 150;
const MEDIA_RETENTION_DAYS = 21;
const HISTORY_RETENTION_DAYS = 60;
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
      'glowing crimson-gold dawn over tranquil sacred river waters, floating brass lamps and marigold offerings',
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
      'mystical blue-indigo Himalayan moonlight over sacred Shivling sanctum niche, warm flickering diya reflections and rudraksha mala',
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
      'warm fiery amber and crimson-gold devotional temple courtyard, glowing oil lamps and sacred red hibiscus garlands',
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
      'luminous sandalwood-gold sanctum frame with blooming red hibiscus, fresh durva leaves and warm golden bokeh',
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
      'peaceful golden dawn courtyard with glowing conch-shell brass lamp, yellow champa blossoms and soft sunbeams',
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
      'serene golden lotus pond at twilight with glowing brass diyas, rose petals and auspicious saffron-gold radiance',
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
      'majestic dark cobalt stone temple arch with warm flickering brass oil diya, sesame-flower offerings and peaceful night-dawn glow',
    ],
  },
};

const SUVICHAR_FLORAL_SCENES = [
  'bright warm ivory-cream handmade parchment framed around outer borders with fresh pink roses, bright orange-yellow marigold garlands and soft golden morning sunbeams',
  'luminous champagne-cream and sandalwood paper texture with delicate corner borders of mogra jasmine, crimson rose petals and warm antique gold filigree',
  'bright sunlit cream-ivory silk card aesthetic framed along top and bottom corners by vibrant marigold flowers, rose buds and subtle golden light sparkles',
  'warm pastel cream-gold floral parchment with delicate painted botanical vine corners, fresh orange genda phool and glowing warm sunlight',
];

const MORNING_INDIA_SCENES = [
  'vibrant Indian morning sunrise over misty lotus pond, dew-kissed pink and white lotus blossoms, glowing brass diya and marigold garland on carved wood balcony',
  'radiant golden dawn over serene Indian river ghats, copper suraj-arghya kalash, fresh hibiscus and jasmine blossoms catching warm amber sunbeams',
  'colourful Indian courtyard morning at sunrise, ornate jharokha arch overlooking golden horizon mist, brass tea kettle and fresh marigold petals',
  'luminous saffron-gold morning sky above tranquil temple lake, blooming water lilies, gentle mist and glowing sunrise rays',
];

const DIL_KI_BAATEIN_SCENES = [
  'warm emotional amber-crimson sunset glow over tranquil lotus lake, glowing floating brass diya and delicate rose petals drifting on mirror-still water',
  'poetic rose-gold dusk sky above calm misty hills, warm glowing vintage lantern on carved stone ledge, soft twilight bokeh and serene depth',
  'serene magenta-amber sunset clouds reflecting across calm lotus pond, gentle glowing fireflies and warm heartfelt twilight ambiance',
  'warm golden-crimson evening twilight over peaceful riverside courtyard, softly glowing lantern, floating petals and deep atmospheric calm',
];

const MUSLIM_DAILY_SCENES_NORMAL = [
  'serene emerald green and antique gold geometric arch window overlooking calm dawn horizon, warm glowing ornate brass fanous lantern and misty morning rays',
  'peaceful turquoise-emerald marble mosque veranda at Fajr dawn, glowing golden latticework lantern, crescent sliver in tranquil sky and soft warm glow',
  'luminous deep emerald and sapphire night-dawn courtyard arch, warm hanging brass lanterns, gentle golden sparkles and serene reflection',
];

const MUSLIM_DAILY_SCENES_FRIDAY = [
  'festive emerald green and antique gold mosque courtyard arch for Jumma Mubarak, glowing ornate brass lanterns, luminous crescent moon in dawn sky and floating golden particles',
  'grand radiant emerald-teal arched colonnade bathed in golden Friday dawn light, warm hanging crystal-brass fanous lamps and peaceful crescent sky',
];

const SIKH_DAILY_SCENES = [
  'golden marble Gurudwara dome reflection shimmering on tranquil sacred sarovar water at sunrise, warm amber-saffron dawn sky glow and soft morning mist',
  'peaceful white-and-gold marble colonnade beside serene holy sarovar at sunrise, gentle golden ripples, glowing dawn horizon and soft sunbeams',
  'luminous golden-hour sunrise over tranquil sacred sarovar waters, warm saffron clouds reflecting off calm water and serene spiritual aura',
];

const GLOBAL_MINIMAL_SCENES = [
  'clean matte dark editorial photography, soft architectural shadows across dark charcoal stone and quiet misty Nordic pine silhouette at dusk',
  'minimalist matte obsidian and dark slate abstract landscape, subtle warm dawn horizon sliver over calm dark water, generous quiet negative space',
  'refined dark charcoal minimalist concrete wall bathed in a single soft diagonal morning light beam, understated calm magazine editorial look',
  'quiet matte midnight-navy moody mist over distant mountain ridge, clean minimalist modern composition with calm atmospheric depth',
  'minimalist dark espresso linen texture and warm soft table-lamp shadow gradient, ultra-clean editorial typography backdrop',
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getIstDateInfo(now = new Date()) {
  const dateStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
  const weekday = new Date(`${dateStr}T12:00:00Z`).getUTCDay();
  const isoWeekday = weekday === 0 ? 7 : weekday;
  const tomorrowStr = addDaysYmd(dateStr, 1);
  return { dateStr, tomorrowStr, weekday, isoWeekday };
}

function addDaysYmd(ymd, deltaDays) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

function diffDays(fromYmd, toYmd) {
  const ms = Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`);
  return Math.round(ms / 86400000);
}

function stripJsonFences(raw) {
  const trimmed = String(raw || '').trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

/**
 * Safely extracts a JSON object/array from grounded Gemini text (without responseMimeType).
 */
function extractJsonFromGroundedText(rawText) {
  const raw = String(rawText || '').trim();
  if (!raw) return null;

  // 1. Try fenced blocks first
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)\s*```/gi;
  let match;
  while ((match = fenceRegex.exec(raw)) !== null) {
    try {
      return JSON.parse(match[1].trim());
    } catch {
      // continue scanning
    }
  }

  // 2. Direct parse if clean JSON
  try {
    return JSON.parse(raw);
  } catch {
    // scan balanced braces
  }

  // 3. Scan balanced JSON object/array blocks ignoring braces inside string literals
  for (let start = 0; start < raw.length; start++) {
    const ch = raw[start];
    if (ch !== '{' && ch !== '[') continue;
    const openCh = ch;
    const closeCh = ch === '{' ? '}' : ']';
    let depth = 0;
    let inStr = false;
    let escaped = false;
    for (let i = start; i < raw.length; i++) {
      const c = raw[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (c === '\\' && inStr) {
        escaped = true;
        continue;
      }
      if (c === '"') {
        inStr = !inStr;
        continue;
      }
      if (inStr) continue;
      if (c === openCh) depth++;
      else if (c === closeCh) {
        depth--;
        if (depth === 0) {
          const candidate = raw.slice(start, i + 1);
          try {
            return JSON.parse(candidate);
          } catch {
            break;
          }
        }
      }
    }
  }
  return null;
}

function normalizeTextKey(text) {
  return String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function extractQuoteOpening(text, wordLimit = 6) {
  const clean = String(text || '').trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  const words = clean.split(' ');
  return words.slice(0, wordLimit).join(' ');
}

function isAllowedDailyMediaUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  const lower = url.trim().toLowerCase();
  if (lower.includes('unsplash.com') || lower.includes('pexels.com')) return false;
  const isOwnRepo =
    lower.startsWith(CDN_BASE.toLowerCase()) ||
    lower.startsWith('https://raw.githubusercontent.com/aaasshhuuu/dinora-content/');
  return isOwnRepo && lower.includes('/media/daily/');
}

function isRetryableStatus(status) {
  return status === 429 || (status >= 500 && status <= 599);
}

async function readJsonSafe(filePath, fallback) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function writeJsonPretty(filePath, payload) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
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

function buildUpdatedThemesHistory({ entries, istInfo, styleChoice, slots, newQuotes, audioResults, radarEvents }) {
  const eventTitles = [...new Set((radarEvents || []).map((e) => String(e.title || '').trim()).filter(Boolean))];
  const musicRagas = [...new Set((audioResults || []).map((a) => String(a.ragaUsed || '').trim()).filter(Boolean))];
  const visualPrompts = slots.map((s) => ({
    slotKey: s.slotKey,
    style: styleChoice.id,
    promptSummary: String(s.artPrompt || '').slice(0, 170),
  }));
  const quoteOpenings = newQuotes.map((q) => ({
    slotKey: q._slotKey || '',
    languageCode: q.languageCode,
    opening: extractQuoteOpening(q.text),
  }));

  const todayEntry = {
    date: istInfo.dateStr,
    visualStyleId: styleChoice.id,
    visualStyleName: styleChoice.name,
    eventTitles,
    musicRagas,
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
  const musicMood = ['bhakti', 'morning', 'festival'].includes(String(raw.musicMood || '').toLowerCase())
    ? String(raw.musicMood).toLowerCase()
    : 'festival';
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
    musicMood,
    ribbonTitleHi,
    ribbonTitleEn,
    themeNote: typeof raw.themeNote === 'string' ? raw.themeNote.trim() : title,
    visualSceneHint: typeof raw.visualSceneHint === 'string' ? raw.visualSceneHint.trim() : '',
    isTomorrow,
  };
}

/**
 * Queries Gemini with Google Search grounding (WITHOUT responseMimeType: "application/json")
 * for today's and tomorrow's live India festivals, Panchang Tithi/Vrat, and trending events.
 */
async function discoverLiveEventsWithGemini(geminiKey, istInfo, activeCalendarFestivals, recentEntries) {
  const recentEventTitles = recentEntries
    .flatMap((e) => (Array.isArray(e.eventTitles) ? e.eventTitles : []))
    .slice(-15);

  const radarPrompt = `You are a live Indian Cultural, Panchang, and Events Radar for ${istInfo.dateStr} (IST) and tomorrow ${istInfo.tomorrowStr} (IST).
Use Google Search to verify LIVE and ACCURATE facts for India for BOTH dates:
1. TODAY (${istInfo.dateStr}, IST):
   - Hindu Panchang: Hindu month, Paksha, Tithi, and any major Vrat/Auspicious Day today (e.g., Ekadashi, Purnima, Amavasya, Pradosh Vrat, Sankashti Chaturthi, Navratri Day, Sawan Somwar, Mahashivratri, Janmashtami, etc. — or null if none).
   - All-faith & Regional State Festivals in India today (Diwali, Holi, Eid, Ramzan, Gurpurab, Uttarayan, Gudi Padwa, Chhath, Pongal, Bihu, Ugadi, Onam, Durga Puja, etc.).
   - National Days & Major Live Trending India Events today (India Cricket / ICC / IPL big match, Independence/Republic Day, seasonal milestones, etc.).
2. TOMORROW (${istInfo.tomorrowStr}, IST - for Advance Wishes):
   - Major Indian festivals, important Hindu Vrats (like Ekadashi/Purnima/Amavasya/festival), all-faith celebrations, or huge national/sports events happening tomorrow.

Recent events already covered recently (avoid trivial duplicates unless today is the actual festival): ${JSON.stringify(recentEventTitles)}

CRITICAL OUTPUT FORMAT:
Return ONLY one clean \`\`\`json code block matching this exact schema (no extra prose outside the code block):
\`\`\`json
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
      "type": "vrat|festival|national|sports_trending|seasonal",
      "faithTag": "hindu|muslim|sikh|christian|jain|buddhist|all",
      "stateTags": ["ALL"],
      "languages": ["hi", "gu", "mr", "en_in"],
      "ribbonTitleHi": "Short Hindi ribbon <= 22 chars e.g. एकादशी विशेष",
      "ribbonTitleEn": "Short English ribbon",
      "themeNote": "1 concise sentence context",
      "visualSceneHint": "Crafto artwork scene hint with NO text",
      "musicMood": "bhakti|festival|morning"
    }
  ],
  "tomorrowEvents": [
    {
      "title": "Tomorrow Festival/Event Name",
      "type": "vrat|festival|national|sports_trending|seasonal",
      "faithTag": "hindu|muslim|sikh|christian|jain|buddhist|all",
      "stateTags": ["ALL"],
      "languages": ["hi", "gu", "mr", "en_in"],
      "ribbonTitleHi": "अग्रिम शुभकामनाएँ",
      "ribbonTitleEn": "Advance Wishes",
      "themeNote": "1 concise sentence advance wishes context",
      "visualSceneHint": "Crafto festive artwork scene hint with NO text",
      "musicMood": "festival|bhakti"
    }
  ]
}
\`\`\``;

  let parsed = null;
  for (const model of GEMINI_MODELS) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`;
    try {
      const res = await fetchWithRetry(
        endpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: radarPrompt }] }],
            tools: [{ google_search: {} }],
            generationConfig: {
              temperature: 0.2,
            },
          }),
        },
        `Gemini Radar [${model}]`,
        2,
      );
      const data = await res.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const textParts = parts
        .filter((p) => typeof p?.text === 'string' && !p.thought)
        .map((p) => p.text)
        .join('\n');
      const rawText = textParts || parts.map((p) => p?.text || '').join('\n');
      const extracted = extractJsonFromGroundedText(rawText);
      if (extracted && typeof extracted === 'object') {
        parsed = extracted;
        console.log(`Live Events Radar succeeded with "${model}" (grounding active).`);
        break;
      }
      console.warn(`Gemini Radar [${model}] returned non-JSON text; trying fallback.`);
    } catch (err) {
      console.warn(`Gemini Radar [${model}] failed (${String(err.message || err).slice(0, 140)}); falling back gracefully.`);
    }
  }

  // Merge grounded results + deterministic festivals_calendar.json fallback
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
        musicMood: 'festival',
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
          musicMood: 'bhakti',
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

function pickFreshScene(scenes, daySeed, slotIndex, recentPromptSummaries) {
  const recentLower = (recentPromptSummaries || []).map((p) => String(p || '').toLowerCase());
  const offset = (daySeed + slotIndex) % scenes.length;
  for (let i = 0; i < scenes.length; i++) {
    const candidate = scenes[(offset + i) % scenes.length];
    const probe = candidate.slice(0, 50).toLowerCase();
    if (!recentLower.some((r) => r.includes(probe))) {
      return candidate;
    }
  }
  return scenes[offset];
}

function buildDailySlots(istInfo, radarResult, activeCalendarFestivals, recentEntries) {
  const { dateStr, weekday, isoWeekday } = istInfo;
  const daySeed = Math.floor(Date.parse(`${dateStr}T00:00:00Z`) / 86400000);
  const styleChoice = chooseCraftoStyleForToday(daySeed, recentEntries);
  const recentPromptSummaries = recentEntries.flatMap((e) =>
    Array.isArray(e?.visualPrompts) ? e.visualPrompts.map((vp) => vp?.promptSummary || '') : [],
  );

  const hinduTheme = HINDU_WEEKDAY_THEMES[weekday];
  const isFriday = weekday === 5;
  const vratSpecial = radarResult?.panchang?.vratOrSpecial || null;
  const todaySpotlight = radarResult?.todayEvents?.[0] || null;
  const tomorrowSpotlight = radarResult?.tomorrowEvents?.[0] || null;

  const morningPreviewCycle = ['hi', 'gu', 'mr'];
  const morningPreviewLang = morningPreviewCycle[daySeed % morningPreviewCycle.length];

  const globalCategoryCycle = ['mindset', 'minimal', 'gratitude', 'stoic', 'affirmations', 'morning', 'mindset'];
  const globalThemeCat = globalCategoryCycle[weekday];

  const hinduBaseScene = pickFreshScene(hinduTheme.scenes, daySeed, 0, recentPromptSummaries);
  const vratLockClause = vratSpecial
    ? `, honoring auspicious ${vratSpecial} (${radarResult.panchang?.tithi || ''}) with sacred tulsi, glowing brass lamps and auspicious festive radiance`
    : '';

  const slots = [
    {
      slotKey: 'hindu_daily',
      isVideo: true,
      region: 'india',
      regions: ['india'],
      faithTag: 'hindu',
      category: 'bhakti',
      visualStyle: 'desi_classic',
      musicMood: 'bhakti',
      previewLang: 'hi',
      defaultTemplateId: hinduTheme.templateId,
      dayOfWeek: isoWeekday,
      defaultBadge: vratSpecial ? `${hinduTheme.badgeHi}` : hinduTheme.badgeHi,
      ribbonByLang: {
        hi: vratSpecial ? `${vratSpecial}` : hinduTheme.badgeHi,
        gu: vratSpecial ? `${vratSpecial}` : hinduTheme.badgeHi,
        mr: vratSpecial ? `${vratSpecial}` : hinduTheme.badgeHi,
        ta: hinduTheme.badgeEn,
        en_in: vratSpecial ? `${hinduTheme.badgeEn} · ${vratSpecial}` : hinduTheme.badgeEn,
      },
      isFestival: Boolean(vratSpecial || (todaySpotlight && todaySpotlight.faithTag === 'hindu')),
      baseTags: ['bhakti', hinduTheme.tag, 'video', ...(vratSpecial ? [vratSpecial.toLowerCase().replace(/\s+/g, '_')] : [])],
      languages: ['hi', 'gu', 'mr', 'ta', 'en_in'],
      themeLabel: `${hinduTheme.name}${vratSpecial ? ` + ${vratSpecial}` : ''} (${styleChoice.name})`,
      artPrompt: `${styleChoice.cue} for ${hinduTheme.name}${vratLockClause}, ${hinduBaseScene}, clean uncluttered dark-scrimmed center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO letters, NO watermark.`,
    },
    {
      slotKey: 'suvichar_floral',
      isVideo: false,
      region: 'india',
      regions: ['india'],
      faithTag: 'all',
      category: 'suvichar',
      visualStyle: 'desi_classic',
      musicMood: 'suvichar',
      previewLang: 'hi',
      defaultTemplateId: 'festive_gold',
      dayOfWeek: null,
      defaultBadge: 'आज का सुविचार',
      ribbonByLang: {
        hi: 'आज का सुविचार',
        gu: 'આજનો સુવિચાર',
        mr: 'आजचा सुविचार',
        en_in: 'Daily Suvichar',
      },
      isFestival: false,
      baseTags: ['suvichar', 'wisdom', 'floral', 'crafto'],
      languages: ['hi', 'gu', 'mr', 'en_in'],
      themeLabel: `Crafto Floral Suvichar (${styleChoice.name})`,
      artPrompt: `Bright warm cream and antique gold Indian floral Crafto parchment artwork, ${pickFreshScene(SUVICHAR_FLORAL_SCENES, daySeed, 1, recentPromptSummaries)}, delicate rose and marigold floral border around outer edges only, clean uncluttered soft warm center space for quote text, strictly NO text, NO letters, NO watermark.`,
    },
    {
      slotKey: 'morning_india',
      isVideo: true,
      region: 'india',
      regions: ['india'],
      faithTag: 'all',
      category: 'morning',
      visualStyle: 'desi_classic',
      musicMood: 'morning',
      previewLang: morningPreviewLang,
      defaultTemplateId: 'sunrise_lotus',
      dayOfWeek: null,
      defaultBadge: 'शुभ प्रभात',
      ribbonByLang: {
        hi: `शुभ ${WEEKDAY_NAMES_HI[weekday]}`,
        gu: `શુભ ${WEEKDAY_NAMES_GU[weekday]}`,
        mr: `शुभ ${WEEKDAY_NAMES_MR[weekday]}`,
        bn: 'শুভ সকাল',
        en_in: `Happy ${WEEKDAY_NAMES_EN[weekday]}`,
      },
      isFestival: false,
      baseTags: ['morning', 'suprabhat', 'sunrise', 'video'],
      languages: ['hi', 'gu', 'mr', 'bn', 'en_in'],
      themeLabel: `Indian Good Morning Suprabhat (${styleChoice.name})`,
      artPrompt: `${styleChoice.cue}, vibrant Indian Good Morning artwork, ${pickFreshScene(MORNING_INDIA_SCENES, daySeed, 2, recentPromptSummaries)}, clean uncluttered dark-scrimmed center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO letters, NO watermark.`,
    },
    {
      slotKey: 'dil_ki_baatein',
      isVideo: false,
      region: 'india',
      regions: ['india'],
      faithTag: 'all',
      category: 'motivation',
      visualStyle: 'desi_classic',
      musicMood: 'suvichar',
      previewLang: 'hi',
      defaultTemplateId: 'terracotta',
      dayOfWeek: null,
      defaultBadge: 'दिल की बातें',
      ribbonByLang: {
        hi: 'दिल की बातें',
        ur: 'دل کی باتیں',
        mr: 'मनातील भावना',
        en_in: 'Heartfelt Thoughts',
      },
      isFestival: false,
      baseTags: ['dil_ki_baatein', 'motivation', 'heartfelt', 'sunset'],
      languages: ['hi', 'ur', 'mr', 'en_in'],
      themeLabel: `Dil Ki Baatein & Warm Inspiration (${styleChoice.name})`,
      artPrompt: `${styleChoice.cue}, warm emotional Indian sunset and lotus Crafto artwork, ${pickFreshScene(DIL_KI_BAATEIN_SCENES, daySeed, 3, recentPromptSummaries)}, clean uncluttered center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO letters, NO watermark.`,
    },
    {
      slotKey: 'muslim_daily',
      isVideo: true,
      region: 'india',
      regions: ['india'],
      faithTag: 'muslim',
      category: 'morning',
      visualStyle: 'desi_classic',
      musicMood: 'islamic',
      previewLang: 'ur',
      defaultTemplateId: 'emerald_crescent',
      dayOfWeek: isFriday ? 5 : null,
      defaultBadge: isFriday ? 'जुम्मा मुबारक' : 'सब्र और दुआ',
      ribbonByLang: isFriday
        ? { ur: 'جمعہ مبارک', hi: 'जुम्मा मुबारक', en_in: 'Jumma Mubarak' }
        : { ur: 'صبر اور دعا', hi: 'सब्र और दुआ', en_in: 'Sabr & Dua' },
      isFestival: false,
      baseTags: isFriday ? ['jummah', 'duas', 'morning', 'video'] : ['duas', 'sabr', 'morning', 'video'],
      languages: ['ur', 'hi', 'en_in'],
      themeLabel: isFriday ? 'Jumma Mubarak & Friday Blessing' : 'Morning Dua, Sabr & Shukr',
      artPrompt: `${styleChoice.cue}, ${pickFreshScene(isFriday ? MUSLIM_DAILY_SCENES_FRIDAY : MUSLIM_DAILY_SCENES_NORMAL, daySeed, 4, recentPromptSummaries)}, clean uncluttered dark center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO calligraphy, NO letters, NO watermark.`,
    },
    {
      slotKey: 'sikh_daily',
      isVideo: true,
      region: 'india',
      regions: ['india'],
      faithTag: 'sikh',
      category: 'bhakti',
      visualStyle: 'desi_classic',
      musicMood: 'bhakti',
      previewLang: 'pa',
      defaultTemplateId: 'golden_horizon',
      dayOfWeek: null,
      defaultBadge: 'ਸਤਿਨਾਮ ਵਾਹਿਗੁਰੂ',
      ribbonByLang: {
        pa: 'ਸਤਿਨਾਮ ਵਾਹਿਗੁਰੂ',
        hi: 'सतनाम वाहेगुरु',
        en_in: 'Satnam Waheguru',
      },
      isFestival: false,
      baseTags: ['sikh', 'waheguru', 'bhakti', 'video'],
      languages: ['pa', 'hi', 'en_in'],
      themeLabel: 'Daily Sikh Waheguru, Chardi Kala & Sarbat Da Bhala',
      artPrompt: `${styleChoice.cue}, serene Sikh spiritual artwork, ${pickFreshScene(SIKH_DAILY_SCENES, daySeed, 5, recentPromptSummaries)}, clean uncluttered center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO letters, NO watermark.`,
    },
  ];

  // Dynamically inject 1-2 extra daily slots when live festival, vrat, trending event, or tomorrow's advance event is detected
  if (todaySpotlight) {
    const primaryLang = todaySpotlight.languages[0] || 'hi';
    slots.push({
      slotKey: 'live_event_today',
      isVideo: true,
      region: 'india',
      regions: ['india'],
      faithTag: todaySpotlight.faithTag,
      customStateTags: todaySpotlight.stateTags,
      category: todaySpotlight.category,
      visualStyle: 'desi_classic',
      musicMood: todaySpotlight.musicMood,
      previewLang: primaryLang,
      defaultTemplateId: todaySpotlight.faithTag === 'muslim' ? 'emerald_crescent' : 'festive_gold',
      dayOfWeek: null,
      defaultBadge: todaySpotlight.ribbonTitleHi,
      ribbonByLang: {
        hi: todaySpotlight.ribbonTitleHi,
        gu: todaySpotlight.ribbonTitleHi,
        mr: todaySpotlight.ribbonTitleHi,
        pa: todaySpotlight.ribbonTitleHi,
        ur: todaySpotlight.ribbonTitleHi,
        en_in: todaySpotlight.ribbonTitleEn,
      },
      isFestival: true,
      baseTags: ['festival', 'live_event', 'video', todaySpotlight.title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')].filter(Boolean),
      languages: todaySpotlight.languages,
      themeLabel: `LIVE TODAY EVENT: ${todaySpotlight.title} — ${todaySpotlight.themeNote}`,
      artPrompt: `${styleChoice.cue}, celebratory Indian Crafto artwork for ${todaySpotlight.title}, ${todaySpotlight.visualSceneHint || 'glowing festive brass diyas, marigold garlands, radiant celebratory sparks and auspicious temple aura'}, clean uncluttered dark-scrimmed center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO letters, NO watermark.`,
    });
  }

  if (tomorrowSpotlight && (!todaySpotlight || normalizeTextKey(tomorrowSpotlight.title) !== normalizeTextKey(todaySpotlight.title))) {
    const primaryLang = tomorrowSpotlight.languages[0] || 'hi';
    slots.push({
      slotKey: 'advance_tomorrow',
      isVideo: true,
      region: 'india',
      regions: ['india'],
      faithTag: tomorrowSpotlight.faithTag,
      customStateTags: tomorrowSpotlight.stateTags,
      category: 'festival',
      visualStyle: 'desi_classic',
      musicMood: 'festival',
      previewLang: primaryLang,
      defaultTemplateId: tomorrowSpotlight.faithTag === 'muslim' ? 'emerald_crescent' : 'saffron_bhakti',
      dayOfWeek: null,
      defaultBadge: 'अग्रिम शुभकामनाएँ',
      ribbonByLang: {
        hi: tomorrowSpotlight.ribbonTitleHi || 'अग्रिम शुभकामनाएँ',
        gu: 'અગ્રિમ શુભેચ્છાઓ',
        mr: 'आगाऊ शुभेच्छा',
        en_in: tomorrowSpotlight.ribbonTitleEn || 'Advance Wishes',
      },
      isFestival: true,
      baseTags: ['festival', 'advance_wishes', 'video', tomorrowSpotlight.title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')].filter(Boolean),
      languages: tomorrowSpotlight.languages.slice(0, 3),
      themeLabel: `TOMORROW ADVANCE WISHES: ${tomorrowSpotlight.title} (${istInfo.tomorrowStr}) — ${tomorrowSpotlight.themeNote}`,
      artPrompt: `${styleChoice.cue}, warm celebratory Indian Crafto advance-wishes artwork for ${tomorrowSpotlight.title}, ${tomorrowSpotlight.visualSceneHint || 'luminous festive lanterns, fresh marigold and rose flowers, golden sparkles and joyful twilight horizon'}, clean uncluttered dark-scrimmed center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO letters, NO watermark.`,
    });
  }

  // Global/West minimal dark matte slot (strictly separate from India Crafto aesthetics)
  slots.push({
    slotKey: 'global_minimal',
    isVideo: false,
    region: 'global',
    regions: ['global', 'west'],
    faithTag: null,
    category: globalThemeCat,
    visualStyle: 'minimal',
    musicMood: 'suvichar',
    previewLang: 'en_global',
    defaultTemplateId: 'midnight',
    dayOfWeek: null,
    defaultBadge: 'Daily Clarity',
    ribbonByLang: { en_global: 'Daily Clarity' },
    isFestival: false,
    baseTags: ['minimal', 'mindset', 'calm'],
    languages: ['en_global', 'en_global', 'en_global'],
    themeLabel: `Global Minimalist Aesthetic (${globalThemeCat})`,
    artPrompt: `${pickFreshScene(GLOBAL_MINIMAL_SCENES, daySeed, 6, recentPromptSummaries)}, refined modern magazine editorial aesthetic, quiet moody negative space, zero Indian or festive clutter, strictly NO text, NO people, NO watermark.`,
  });

  // Note: activeCalendarFestivals beyond tomorrow are still surfaced in Gemini prompt context below
  void activeCalendarFestivals;
  return { styleChoice, slots };
}

async function fetchWithRetry(url, options, label, maxAttempts = 4) {
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, options);
      if (res.ok) return res;

      const errBody = await res.text().catch(() => '');
      lastErr = new Error(`${label} HTTP ${res.status}: ${errBody.slice(0, 260)}`);
      if (!isRetryableStatus(res.status) || attempt === maxAttempts) {
        throw lastErr;
      }

      const retryAfterSec = Number(res.headers.get('retry-after'));
      const waitMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? retryAfterSec * 1000
          : 2000 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 500);
      console.warn(`${label} returned ${res.status}; retrying in ${waitMs}ms (attempt ${attempt}/${maxAttempts})`);
      await sleep(waitMs);
    } catch (err) {
      lastErr = err;
      if (
        attempt === maxAttempts ||
        err.message?.includes('HTTP 400') ||
        err.message?.includes('HTTP 401') ||
        err.message?.includes('HTTP 403') ||
        err.message?.includes('HTTP 404')
      ) {
        throw err;
      }
      const waitMs = 2000 * Math.pow(2, attempt - 1);
      console.warn(`${label} failed (${err.message}); retrying in ${waitMs}ms (attempt ${attempt}/${maxAttempts})`);
      await sleep(waitMs);
    }
  }
  throw lastErr;
}

async function normalizeToJpgBuffer(rawBuf, outJpgPath) {
  const isJpeg = rawBuf.length >= 3 && rawBuf[0] === 0xff && rawBuf[1] === 0xd8 && rawBuf[2] === 0xff;
  if (isJpeg) {
    await fs.writeFile(outJpgPath, rawBuf);
    return;
  }
  const tmpPath = `${outJpgPath}.tmp_${crypto.randomBytes(4).toString('hex')}`;
  await fs.writeFile(tmpPath, rawBuf);
  try {
    await execFileAsync('ffmpeg', ['-y', '-i', tmpPath, '-q:v', '2', outJpgPath]);
  } finally {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
  }
}

async function generateSlotArtwork({ cfAccountId, cfApiToken, slot, outJpgPath }) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${cfAccountId}/ai/run/@cf/black-forest-labs/flux-1-schnell`;
  const res = await fetchWithRetry(
    url,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfApiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        prompt: slot.artPrompt,
        steps: 4,
      }),
    },
    `Cloudflare Flux [${slot.slotKey}]`,
    3,
  );

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const rawBuf = Buffer.from(await res.arrayBuffer());

  let imageBuffer;
  if (contentType.includes('application/json') || (rawBuf.length > 0 && rawBuf[0] === 0x7b)) {
    const parsed = JSON.parse(rawBuf.toString('utf8'));
    if (parsed?.success === false) {
      throw new Error(`Cloudflare Flux [${slot.slotKey}] failed: ${JSON.stringify(parsed.errors || parsed)}`);
    }
    const rawB64 = parsed?.result?.image ?? parsed?.image;
    if (typeof rawB64 !== 'string' || !rawB64.trim()) {
      throw new Error(`Cloudflare Flux [${slot.slotKey}] returned empty JSON image payload.`);
    }
    const cleanB64 = rawB64.replace(/^data:image\/[a-z0-9+.-]+;base64,/i, '').trim();
    imageBuffer = Buffer.from(cleanB64, 'base64');
  } else {
    imageBuffer = rawBuf;
  }

  if (!imageBuffer || imageBuffer.length < 4096) {
    throw new Error(`Cloudflare Flux [${slot.slotKey}] returned invalid image (${imageBuffer?.length || 0} bytes).`);
  }

  await fs.mkdir(path.dirname(outJpgPath), { recursive: true });
  await normalizeToJpgBuffer(imageBuffer, outJpgPath);
  const stat = await fs.stat(outJpgPath);
  console.log(`Generated artwork ${path.relative(REPO_ROOT, outJpgPath)} (${Math.round(stat.size / 1024)} KB)`);
}

async function listCustomAudioFiles(repoRoot) {
  const audioRoot = path.join(repoRoot, 'audio');
  const collected = [];

  async function walk(dir) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.mp3')) {
        collected.push(fullPath);
      }
    }
  }

  await walk(audioRoot);
  return collected.sort();
}

function buildGeminiPrompt(istInfo, slots, radarResult, activeCalendarFestivals, recentEntries) {
  const specs = [];
  for (const slot of slots) {
    slot.languages.forEach((lang, idx) => {
      if (slot.slotKey === 'global_minimal') {
        const cats = ['mindset', 'minimal', 'gratitude'];
        specs.push(`- slotKey="${slot.slotKey}", languageCode="en_global", category="${cats[idx % cats.length]}" (Theme: ${slot.themeLabel})`);
      } else {
        specs.push(`- slotKey="${slot.slotKey}", languageCode="${lang}", category="${slot.category}" (Theme: ${slot.themeLabel})`);
      }
    });
  }

  const recentOpenings = recentEntries
    .flatMap((e) => (Array.isArray(e.quoteOpenings) ? e.quoteOpenings.map((qo) => `${qo.languageCode}: "${qo.opening}"`) : []))
    .slice(-45);
  const recentScenes = recentEntries
    .map((e) => `${e.date}: ${e.visualStyleName || ''} | Events: ${(e.eventTitles || []).join(', ') || 'none'}`)
    .slice(-20);

  const eventLines = [];
  if (radarResult?.panchang?.vratOrSpecial) {
    eventLines.push(`Today's Hindu Panchang: ${radarResult.panchang.hinduMonth || ''} ${radarResult.panchang.paksha || ''} ${radarResult.panchang.tithi || ''} — ${radarResult.panchang.vratOrSpecial}.`);
  }
  if (radarResult?.todayEvents?.length) {
    eventLines.push(`Live Today Events (${istInfo.dateStr}): ${radarResult.todayEvents.map((e) => e.title).join(', ')}.`);
  }
  if (radarResult?.tomorrowEvents?.length) {
    eventLines.push(`Tomorrow Advance Events (${istInfo.tomorrowStr}): ${radarResult.tomorrowEvents.map((e) => e.title).join(', ')}.`);
  }
  if (activeCalendarFestivals.length > 0) {
    eventLines.push(`Upcoming Calendar Festivals: ${activeCalendarFestivals.map((f) => `${f.name} (${f.date})`).join(', ')}.`);
  }

  const contextHeader = eventLines.length > 0
    ? eventLines.join('\n')
    : `Today is IST ${istInfo.dateStr} (weekday ${WEEKDAY_NAMES_EN[istInfo.weekday]}).`;

  return `Generate ${specs.length} original, culturally authentic status quotes AND spoken greeting scripts for the Dinora app.
${contextHeader}

STRICT ANTI-REPETITION RULE (LAST ${recentEntries.length} DAYS MEMORY):
DO NOT REPEAT these recent scenes, openings, or phrasings:
Recent days: ${JSON.stringify(recentScenes)}
Recent quote openings: ${JSON.stringify(recentOpenings)}

STRICT RULES:
1. Return ONLY a valid JSON array with exactly ${specs.length} objects matching the requested list below 1-to-1.
2. Every quote "text" MUST be concise, soulful, and 10 to 22 words long (fits cleanly inside a vertical 9:16 / 4:5 poster).
3. Write idiomatic native script for Indic languages:
   - "hi": natural Hindi (Devanagari)
   - "gu": natural Gujarati
   - "mr": natural Marathi
   - "pa": natural Punjabi (Gurmukhi)
   - "ur": natural Urdu (Nastaliq/Arabic script)
   - "bn": natural Bengali
   - "ta": natural Tamil
   - "en_in": warm, culturally resonant Indian English
   - "en_global": crisp, calm, understated Global editorial English (NO Indian references)
4. Do NOT include emojis, hashtags, quotation marks around the whole quote, or robotic literal translations.
5. Each JSON object MUST contain:
   - "slotKey": string (exact value from list)
   - "languageCode": string (exact value from list)
   - "category": string (exact value from list)
   - "text": string (10-22 words)
   - "author": string or null (only include a real attribution for stoic/global quotes when 100% accurate, otherwise null)
   - "ribbonTitle": short 2-3 word localized badge matching languageCode (e.g. "आज का सुविचार", "जय शनि देव", "शुभ प्रभात", "दिल की बातें", "जुम्मा मुबारक", "एकादशी विशेष", "अग्रिम शुभकामनाएँ", "Daily Clarity")
   - "voiceScriptTemplate": natural spoken greeting (10-18 words) in the EXACT matching languageCode containing literal "{name}" placeholder for on-device personalization (e.g. "शनिवार की इस पावन सुबह का आप सभी को शुभ प्रभात। {name} की तरफ से आपका दिन मंगलमय हो।")
   - "genericVoiceScript": the same spoken greeting naturally phrased WITHOUT "{name}" and with fluent grammar (for feed video preview audio)
   - "tags": array of 2-4 lowercase English keyword tags

REQUESTED ITEMS:
${specs.join('\n')}`;
}

async function generateQuotesWithGemini(geminiKey, istInfo, slots, radarResult, activeCalendarFestivals, recentEntries) {
  const prompt = buildGeminiPrompt(istInfo, slots, radarResult, activeCalendarFestivals, recentEntries);
  let lastErr = null;

  for (const model of GEMINI_MODELS) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`;
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const res = await fetchWithRetry(
          endpoint,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: {
                responseMimeType: 'application/json',
                temperature: 0.88,
              },
            }),
          },
          `Gemini [${model}]`,
          1,
        );

        const data = await res.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!rawText) throw new Error(`Gemini [${model}] returned empty candidate text.`);
        const parsed = JSON.parse(stripJsonFences(rawText));
        const items = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.quotes)
          ? parsed.quotes
          : Array.isArray(parsed?.items)
          ? parsed.items
          : null;
        if (!items || items.length === 0) {
          throw new Error(`Gemini [${model}] returned empty array.`);
        }
        const validTextCount = items.filter(
          (item) => typeof item?.text === 'string' && item.text.trim().length >= 15,
        ).length;
        if (validTextCount === 0) {
          throw new Error(`Gemini [${model}] returned no valid quote texts.`);
        }
        console.log(`Generated ${items.length} quotes (${validTextCount} non-empty) using Gemini model "${model}".`);
        return items;
      } catch (err) {
        lastErr = err;
        const msg = err.message || '';
        const isNotFound = msg.includes('HTTP 404') || msg.includes('HTTP 400');
        if (isNotFound) {
          console.warn(`Gemini model "${model}" unavailable (${msg.slice(0, 120)}); trying next fallback model.`);
          break;
        }
        if (attempt < 4) {
          const waitMs = 2000 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 500);
          console.warn(`Gemini [${model}] attempt ${attempt} failed: ${msg.slice(0, 160)}; retrying in ${waitMs}ms`);
          await sleep(waitMs);
        }
      }
    }
  }

  throw lastErr || new Error('Gemini API failed across all configured models.');
}

function buildVoiceScriptFallback(slot, languageCode, ribbonTitle, weekday) {
  const dayHi = WEEKDAY_NAMES_HI[weekday];
  const dayGu = WEEKDAY_NAMES_GU[weekday];
  const dayMr = WEEKDAY_NAMES_MR[weekday];
  const dayEn = WEEKDAY_NAMES_EN[weekday];
  const badge = ribbonTitle || slot.defaultBadge || '';

  switch (languageCode) {
    case 'hi':
      return `${badge ? `${badge}! ` : ''}${dayHi} की इस पावन सुबह का आप सभी को शुभ प्रभात। {name} की तरफ से आपका दिन मंगलमय हो।`;
    case 'gu':
      return `${badge ? `${badge}! ` : ''}${dayGu}ની આ પવિત્ર સવારની આપ સૌને શુભ પ્રભાત। {name} તરફથી આપનો દિવસ મંગળમય રહે।`;
    case 'mr':
      return `${badge ? `${badge}! ` : ''}${dayMr}च्या या पावन सकाळच्या सर्वांना शुभ सकाळ। {name} कडून तुमचा दिवस आनंददायी जावो।`;
    case 'pa':
      return `${badge ? `${badge}! ` : ''}ਅੱਜ ਦੀ ਸੁਹਾਵਣੀ ਸਵੇਰ ਦੀਆਂ ਸਾਰਿਆਂ ਨੂੰ ਸ਼ੁਭਕਾਮਨਾਵਾਂ। {name} ਵੱਲੋਂ ਤੁਹਾਡਾ ਦਿਨ ਖੁਸ਼ੀਆਂ ਭਰਿਆ ਹੋਵੇ।`;
    case 'ur':
      return `${badge ? `${badge}! ` : ''}اس خوبصورت صبح کی آپ سب کو دلی مبارکباد۔ {name} کی طرف سے آپ کا دن خیروبرکت والا ہو۔`;
    case 'bn':
      return `${badge ? `${badge}! ` : ''}এই সুন্দর সকালের শুভেচ্ছা সবাইকে। {name}-এর পক্ষ থেকে আপনার দিনটি শুভ হোক।`;
    case 'ta':
      return `${badge ? `${badge}! ` : ''}இந்த இனிய காலை வணக்கம் அனைவருக்கும். {name} சார்பில் உங்கள் நாள் மங்களகரமாக அமையட்டும்.`;
    case 'en_global':
      return `Wishing you calm focus and clarity today, warmly shared by {name}.`;
    default:
      return `${badge ? `${badge}! ` : ''}Warm ${dayEn} greetings from {name}. May your day be filled with peace and positivity.`;
  }
}

function deriveGenericPreviewGreeting(voiceScriptTemplate, rawGeneric, slot, languageCode, weekday) {
  if (typeof rawGeneric === 'string' && rawGeneric.trim().length >= 10 && !rawGeneric.includes('{name}')) {
    return rawGeneric.trim().replace(/\s+/g, ' ');
  }
  const tpl = String(voiceScriptTemplate || '');
  if (tpl.includes('{name}')) {
    const cleaned = tpl
      .replace(/\{name\}\s*(की तरफ से|की ओर से|तरफથી|طرفથી|कडून|वੱਲੋਂ|की तरफ से आपको|के द्वारा)\s*/gi, '')
      .replace(/(from|by|on behalf of)\s*\{name\}[,.]?\s*/gi, '')
      .replace(/\{name\}[- ]*এর পক্ষ থেকে\s*/g, '')
      .replace(/\{name\}\s*சார்பில்\s*/g, '')
      .replace(/\{name\}/g, '')
      .replace(/\s+([।.,!?])/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length >= 12) return cleaned;
  }
  const dayHi = WEEKDAY_NAMES_HI[weekday];
  const dayGu = WEEKDAY_NAMES_GU[weekday];
  const dayMr = WEEKDAY_NAMES_MR[weekday];
  const fallbacks = {
    hi: `${dayHi} की पावन सुबह का आप सभी को शुभ प्रभात, आपका दिन मंगलमय हो।`,
    gu: `${dayGu}ની પવિત્ર સવારની આપ સૌને શુભ પ્રભાત, આપનો દિવસ મંગળમય રહે।`,
    mr: `${dayMr}च्या पावन सकाळच्या सर्वांना शुभ सकाळ, तुमचा दिवस आनंददायी जावो।`,
    pa: 'ਅੱਜ ਦੀ ਪਾਵਨ ਸਵੇਰ ਦੀਆਂ ਸਾਰਿਆਂ ਨੂੰ ਸ਼ੁਭਕਾਮਨਾਵਾਂ, ਤੁਹਾਡਾ ਦਿਨ ਮੰਗਲਮਈ ਹੋਵੇ।',
    ur: 'اس مبارک صبح کی آپ سب کو دلی مبارکباد، آپ کا دن خیروبرکت والا ہو۔',
    en_in: `Warm ${WEEKDAY_NAMES_EN[weekday]} wishes to everyone, may your day be peaceful and blessed.`,
  };
  return fallbacks[languageCode] || fallbacks.hi;
}

function mapRawItemToDinoraQuote({ raw, slotMap, istInfo, seq, existingIds, existingTexts, recentOpeningsSet }) {
  if (!raw || typeof raw.text !== 'string') return null;
  const cleanText = raw.text.trim().replace(/\s+/g, ' ');
  if (cleanText.length < 15) return null;

  const normText = normalizeTextKey(cleanText);
  if (existingTexts.has(normText)) return null;

  const openingKey = normalizeTextKey(extractQuoteOpening(cleanText));
  if (openingKey && recentOpeningsSet && recentOpeningsSet.has(openingKey)) {
    console.warn(`Skipped quote with repeated recent opening: "${openingKey}"`);
    return null;
  }

  const slotKey = String(raw.slotKey || '').trim();
  const slot = slotMap.get(slotKey);
  if (!slot) return null;

  const rawLang = String(raw.languageCode || '').trim().toLowerCase().replaceAll('-', '_');
  const languageCode = slot.region === 'global'
    ? 'en_global'
    : (INDIA_LANG_STATES[rawLang] ? rawLang : slot.languages[0]);

  const rawCat = String(raw.category || slot.category).trim().toLowerCase();
  const category = slot.region === 'global'
    ? (VALID_GLOBAL_CATEGORIES.has(rawCat) ? rawCat : slot.category)
    : (VALID_INDIA_CATEGORIES.has(rawCat) ? rawCat : slot.category);

  const defaultTemplateId = VALID_TEMPLATES.has(slot.defaultTemplateId)
    ? slot.defaultTemplateId
    : 'parchment';

  const stamp = istInfo.dateStr.replaceAll('-', '');
  let id = `cf_${stamp}_${slot.slotKey}_${languageCode}_${String(seq).padStart(2, '0')}`;
  let bump = 1;
  while (existingIds.has(id)) {
    id = `cf_${stamp}_${slot.slotKey}_${languageCode}_${String(seq).padStart(2, '0')}_${bump++}`;
  }

  const jpgRelPath = `media/daily/${istInfo.dateStr}/${slot.slotKey}.jpg`;
  const mp4RelPath = `media/daily/${istInfo.dateStr}/${slot.slotKey}.mp4`;
  const bedRelPath = `media/daily/${istInfo.dateStr}/${slot.slotKey}_bed.mp3`;

  const backgroundImageUrl = `${CDN_BASE}${jpgRelPath}`;
  const videoUrl = slot.isVideo ? `${CDN_BASE}${mp4RelPath}` : null;
  const musicBedUrl = `${CDN_BASE}${bedRelPath}`;

  const rawTags = Array.isArray(raw.tags)
    ? raw.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean)
    : [];
  const tags = [...new Set([...slot.baseTags, ...rawTags])].slice(0, 6);

  const author =
    typeof raw.author === 'string' &&
    raw.author.trim() &&
    raw.author.trim().toLowerCase() !== 'null' &&
    raw.author.trim().toLowerCase() !== 'unknown'
      ? raw.author.trim()
      : null;

  const fallbackRibbon = slot.ribbonByLang?.[languageCode] || slot.defaultBadge;
  const rawRibbon = typeof raw.ribbonTitle === 'string' ? raw.ribbonTitle.trim() : '';
  const rawLegacyBadge = typeof raw.deityOrMoodBadge === 'string' ? raw.deityOrMoodBadge.trim() : '';
  const ribbonTitle = rawRibbon || rawLegacyBadge || fallbackRibbon;

  let voiceScriptTemplate =
    typeof raw.voiceScriptTemplate === 'string' && raw.voiceScriptTemplate.trim().length >= 10
      ? raw.voiceScriptTemplate.trim().replace(/\s+/g, ' ')
      : buildVoiceScriptFallback(slot, languageCode, ribbonTitle, istInfo.weekday);

  if (!voiceScriptTemplate.includes('{name}')) {
    voiceScriptTemplate = buildVoiceScriptFallback(slot, languageCode, ribbonTitle, istInfo.weekday);
  }

  const genericPreview = deriveGenericPreviewGreeting(
    voiceScriptTemplate,
    raw.genericVoiceScript,
    slot,
    languageCode,
    istInfo.weekday,
  );

  const quote = {
    id,
    text: cleanText,
    ...(author ? { author } : {}),
    category,
    languageCode,
    defaultTemplateId,
    publishDate: istInfo.dateStr,
    ...(slot.dayOfWeek ? { dayOfWeek: slot.dayOfWeek } : {}),
    isFestival: Boolean(slot.isFestival),
    regions: [...slot.regions],
    tags,
    deityOrMoodBadge: ribbonTitle,
    ribbonTitle,
    visualStyle: slot.visualStyle,
    voiceScriptTemplate,
    musicBedUrl,
    textPlacement: 'center',
    backgroundImageUrl,
    mediaType: slot.isVideo ? 'video' : 'image',
    ...(videoUrl ? { videoUrl } : {}),
  };

  if (slot.region === 'india') {
    quote.faithTag = VALID_FAITH_TAGS.has(slot.faithTag) ? slot.faithTag : 'all';
    const langStates = INDIA_LANG_STATES[languageCode] || ['OTHER'];
    quote.stateTags = Array.isArray(slot.customStateTags) && slot.customStateTags.length > 0
      ? [...new Set([...slot.customStateTags, ...langStates])]
      : [...langStates];
  }

  // Non-enumerable internal metadata used for audio manifest & history tracking without polluting JSON
  Object.defineProperty(quote, '_slotKey', { value: slot.slotKey, enumerable: false });
  Object.defineProperty(quote, '_genericPreview', { value: genericPreview, enumerable: false });

  existingIds.add(id);
  existingTexts.add(normText);
  return quote;
}

async function runAudioEngine({ repoRoot, dateKey, slots, newQuotes, recentEntries }) {
  const dailyDir = path.join(repoRoot, 'media', 'daily', dateKey);
  const recentRagas = [
    ...new Set(recentEntries.flatMap((e) => (Array.isArray(e.musicRagas) ? e.musicRagas : [])).filter(Boolean)),
  ].slice(-8);

  const quoteBySlotLang = new Map();
  for (const q of newQuotes) {
    const key = `${q._slotKey}:${q.languageCode}`;
    if (!quoteBySlotLang.has(key)) quoteBySlotLang.set(key, q);
  }

  const slotJobs = slots.map((slot) => {
    const chosenQuote =
      quoteBySlotLang.get(`${slot.slotKey}:${slot.previewLang}`) ||
      newQuotes.find((q) => q._slotKey === slot.slotKey) ||
      null;
    const spokenGreeting = chosenQuote?._genericPreview || '';
    const langCode = chosenQuote?.languageCode || slot.previewLang || 'hi';
    return {
      slotKey: slot.slotKey,
      mood: slot.musicMood || 'morning',
      isVideo: Boolean(slot.isVideo),
      jpgPath: path.join(dailyDir, `${slot.slotKey}.jpg`),
      mp4Path: path.join(dailyDir, `${slot.slotKey}.mp4`),
      bedPath: path.join(dailyDir, `${slot.slotKey}_bed.mp3`),
      spokenGreeting,
      languageCode: langCode,
    };
  });

  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'dinora-audio-'));
  const manifestPath = path.join(tmpBase, 'manifest.json');
  const resultPath = path.join(tmpBase, 'result.json');

  try {
    await fs.writeFile(
      manifestPath,
      JSON.stringify({ dateKey, repoRoot, recentRagas, slots: slotJobs }, null, 2),
      'utf8',
    );

    const pyScript = path.join(SCRIPT_DIR, 'generate_daily_audio.py');
    const pyArgs = [pyScript, '--manifest', manifestPath, '--result', resultPath];
    let execRes;
    try {
      execRes = await execFileAsync('python3', pyArgs, { maxBuffer: 1024 * 1024 * 4 });
    } catch (err) {
      if (err?.code === 'ENOENT') {
        execRes = await execFileAsync('python', pyArgs, { maxBuffer: 1024 * 1024 * 4 });
      } else {
        throw err;
      }
    }
    if (execRes?.stdout) {
      for (const line of execRes.stdout.trim().split(/\r?\n/)) {
        if (line) console.log(line);
      }
    }
    if (execRes?.stderr) {
      for (const line of execRes.stderr.trim().split(/\r?\n/)) {
        if (line) console.warn(`[audio-stderr] ${line}`);
      }
    }

    const resultDoc = await readJsonSafe(resultPath, { results: [] });
    return Array.isArray(resultDoc?.results) ? resultDoc.results : [];
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true }).catch(() => {});
  }
}

function buildAudioTracksCatalog({ dateKey, audioResults, customAudioFiles, repoRoot }) {
  const tracks = [];
  for (const res of audioResults || []) {
    if (!res?.bedRelPath) continue;
    tracks.push({
      id: `bed_${dateKey.replaceAll('-', '')}_${res.slotKey}`,
      slotKey: res.slotKey,
      mood: res.mood,
      raga: res.ragaUsed,
      titleHi: res.moodTitleHi,
      titleEn: res.moodTitleEn,
      label: `${res.moodTitleHi} · ${res.moodTitleEn}`,
      url: `${CDN_BASE}${res.bedRelPath}`,
      durationSec: res.durationSec || 10,
      publishDate: dateKey,
      isProcedural: true,
    });
  }

  for (const fullPath of customAudioFiles || []) {
    const rel = path.relative(repoRoot, fullPath).replaceAll('\\', '/');
    const parts = rel.split('/');
    const mood = parts.length >= 3 ? parts[1] : 'custom';
    const baseName = path.basename(fullPath, path.extname(fullPath)).replace(/[_-]+/g, ' ').trim();
    tracks.push({
      id: `custom_${rel.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}`,
      mood,
      titleHi: `कस्टम धुन · ${baseName}`,
      titleEn: `Custom Track · ${baseName}`,
      label: `कस्टम धुन · ${baseName}`,
      url: `${CDN_BASE}${rel}`,
      isProcedural: false,
    });
  }

  return tracks;
}

async function pruneOldDailyMedia(repoRoot, todayIst) {
  const dailyRoot = path.join(repoRoot, 'media', 'daily');
  const prunedDates = new Set();
  let entries;
  try {
    entries = await fs.readdir(dailyRoot, { withFileTypes: true });
  } catch {
    return prunedDates;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.name)) continue;
    const ageDays = diffDays(entry.name, todayIst);
    if (ageDays > MEDIA_RETENTION_DAYS) {
      await fs.rm(path.join(dailyRoot, entry.name), { recursive: true, force: true });
      prunedDates.add(entry.name);
      console.log(`Pruned expired daily media folder: media/daily/${entry.name} (${ageDays} days old)`);
    }
  }
  return prunedDates;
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

function deduplicateQuotes(quotes, prunedDates) {
  const seenIds = new Set();
  const seenTexts = new Set();
  const result = [];
  for (const q of quotes) {
    if (!q || typeof q.id !== 'string' || typeof q.text !== 'string') continue;
    if (!isAllowedDailyMediaUrl(q.backgroundImageUrl)) continue;
    if (referencesPrunedMedia(q, prunedDates)) continue;
    const norm = normalizeTextKey(q.text);
    if (!norm || seenIds.has(q.id) || seenTexts.has(norm)) continue;
    seenIds.add(q.id);
    seenTexts.add(norm);
    result.push(q);
  }
  return result;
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

async function syncCategoryBuckets({ feedsDir, newQuotes, indiaVideos, prunedDates, nowIso }) {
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

  const updatedBuckets = { ...existingIndex.buckets };

  for (const [bucketId, meta] of Object.entries(existingIndex.buckets)) {
    if (bucketId === 'india_videos') continue;
    const relPath = meta?.path || `feeds/${bucketId}.json`;
    const filePath = path.join(REPO_ROOT, relPath);
    const doc = await readJsonSafe(filePath, {
      version: 1,
      bucket: bucketId,
      region: meta?.region || 'global',
      category: meta?.category || 'all',
      quotes: [],
    });
    const extra = additionsByBucket.get(bucketId) || [];
    const combined = sortNewestFirst(
      deduplicateQuotes([...extra, ...(Array.isArray(doc.quotes) ? doc.quotes : [])], prunedDates),
    ).slice(0, MAX_BUCKET_ITEMS);

    if (extra.length > 0 || (Array.isArray(doc.quotes) && combined.length !== doc.quotes.length)) {
      doc.quotes = combined;
      doc.count = combined.length;
      doc.updatedAt = nowIso;
      await writeJsonPretty(filePath, doc);
      touchedPaths.push(relPath);
    }

    updatedBuckets[bucketId] = {
      ...meta,
      path: relPath,
      count: combined.length,
      updatedAt: extra.length > 0 ? nowIso : (meta?.updatedAt || nowIso),
    };
  }

  updatedBuckets.india_videos = {
    path: 'feeds/india_videos.json',
    region: 'india',
    category: 'videos',
    count: indiaVideos.length,
    updatedAt: nowIso,
  };

  let totalQuotes = 0;
  for (const b of Object.values(updatedBuckets)) {
    totalQuotes += Number(b?.count || 0);
  }

  await writeJsonPretty(indexPath, {
    version: existingIndex.version || 1,
    updatedAt: nowIso,
    totalQuotes,
    buckets: updatedBuckets,
  });
  touchedPaths.push('feeds/index.json');
  return touchedPaths;
}

function runSelfTest() {
  const groundedSample = 'Here is today\'s Panchang info:\n```json\n{"todayDate":"2026-12-12","panchang":{"tithi":"Shukla Tritiya","vratOrSpecial":"Mock Ekadashi"},"todayEvents":[{"title":"Mock Ekadashi","type":"vrat","faithTag":"hindu","stateTags":["ALL"],"languages":["hi","en_in"]}],"tomorrowEvents":[{"title":"Mock Tomorrow Festival","type":"festival","faithTag":"all","stateTags":["GJ"],"languages":["gu","hi"]}]}\n```\nSources: search.';
  const extracted = extractJsonFromGroundedText(groundedSample);
  if (!extracted || extracted.panchang?.vratOrSpecial !== 'Mock Ekadashi') {
    throw new Error('Self-test failed: extractJsonFromGroundedText');
  }
  if (isAllowedDailyMediaUrl('https://images.unsplash.com/photo-123') !== false) {
    throw new Error('Self-test failed: Unsplash URL must be rejected');
  }
  if (isAllowedDailyMediaUrl('https://pexels.com/photo-123') !== false) {
    throw new Error('Self-test failed: Pexels URL must be rejected');
  }
  if (isAllowedDailyMediaUrl(`${CDN_BASE}media/daily/2026-12-12/hindu_daily.jpg`) !== true) {
    throw new Error('Self-test failed: media/daily URL must be allowed');
  }

  const istInfo = getIstDateInfo(new Date('2026-12-12T05:00:00Z'));
  const mockEntries = [];
  for (let i = 65; i >= 1; i--) {
    mockEntries.push({
      date: addDaysYmd(istInfo.dateStr, -i),
      visualStyleId: i === 1 ? 'glossy_3d' : 'tanjore_gold',
      visualStyleName: 'Test Style',
      eventTitles: [],
      musicRagas: ['Raga Bhairav'],
      visualPrompts: [],
      quoteOpenings: [{ slotKey: 'hindu_daily', languageCode: 'hi', opening: 'पुराना कोट ओपनिंग टेस्ट वाक्य' }],
    });
  }
  const pruned = pruneThemesHistoryEntries(mockEntries, istInfo.dateStr);
  if (pruned.length !== 60) {
    throw new Error(`Self-test failed: expected 60 pruned entries, got ${pruned.length}`);
  }
  const recent20 = pruned.slice(-PROMPT_HISTORY_LIMIT);
  if (recent20.length !== 20) {
    throw new Error(`Self-test failed: expected 20 recent entries, got ${recent20.length}`);
  }

  const radarMock = {
    panchang: { hinduMonth: 'Margashirsha', paksha: 'Shukla', tithi: 'Tritiya', vratOrSpecial: 'Mock Ekadashi' },
    todayEvents: [normalizeRadarEvent(extracted.todayEvents[0], false)],
    tomorrowEvents: [normalizeRadarEvent(extracted.tomorrowEvents[0], true)],
  };
  const { styleChoice, slots } = buildDailySlots(istInfo, radarMock, [], recent20);
  if (styleChoice.id === 'glossy_3d') {
    throw new Error('Self-test failed: style rotation should avoid recent glossy_3d');
  }
  const slotKeys = slots.map((s) => s.slotKey);
  for (const reqKey of ['hindu_daily', 'suvichar_floral', 'morning_india', 'dil_ki_baatein', 'muslim_daily', 'sikh_daily', 'live_event_today', 'advance_tomorrow', 'global_minimal']) {
    if (!slotKeys.includes(reqKey)) {
      throw new Error(`Self-test failed: missing slot ${reqKey}`);
    }
  }

  const slotMap = new Map(slots.map((s) => [s.slotKey, s]));
  const ids = new Set();
  const texts = new Set();
  const recentOpenings = new Set();
  const mappedIndia = mapRawItemToDinoraQuote({
    raw: {
      slotKey: 'hindu_daily',
      languageCode: 'hi',
      category: 'bhakti',
      text: 'शनिवार की इस शुभ बेला में भगवान की भक्ति से जीवन में शांति और सुख बरसे।',
      ribbonTitle: 'जय शनि देव',
      voiceScriptTemplate: 'शनिवार की पावन सुबह का आप सभी को शुभ प्रभात। {name} की तरफ से आपका दिन मंगलमय हो।',
      tags: ['bhakti', 'shani'],
    },
    slotMap,
    istInfo,
    seq: 1,
    existingIds: ids,
    existingTexts: texts,
    recentOpeningsSet: recentOpenings,
  });
  if (!mappedIndia || mappedIndia.visualStyle !== 'desi_classic' || !mappedIndia.voiceScriptTemplate.includes('{name}') || !mappedIndia.musicBedUrl.endsWith('_bed.mp3') || !mappedIndia.ribbonTitle) {
    throw new Error('Self-test failed: mappedIndia missing required Crafto/Audio fields');
  }

  const mappedGlobal = mapRawItemToDinoraQuote({
    raw: {
      slotKey: 'global_minimal',
      languageCode: 'en_global',
      category: 'mindset',
      text: 'Quiet mornings allow your deepest intentions to rise above everyday noise with effortless grace.',
      tags: ['mindset', 'calm'],
    },
    slotMap,
    istInfo,
    seq: 2,
    existingIds: ids,
    existingTexts: texts,
    recentOpeningsSet: recentOpenings,
  });
  if (!mappedGlobal || mappedGlobal.visualStyle !== 'minimal' || !mappedGlobal.voiceScriptTemplate.includes('{name}') || !mappedGlobal.musicBedUrl.endsWith('global_minimal_bed.mp3')) {
    throw new Error('Self-test failed: mappedGlobal missing required fields');
  }

  console.log(`Self-test passed: ${slots.length} slots (including live_event_today & advance_tomorrow), 60-day history pruning, 20-entry slicing, Unsplash filter, and all required schema fields verified.`);
}

async function main() {
  if (process.argv.includes('--self-test')) {
    runSelfTest();
    return;
  }

  const cfAccountId = (process.env.CF_ACCOUNT_ID || '').trim();
  const cfApiToken = (process.env.CF_API_TOKEN || '').trim();
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();

  if (!cfAccountId) throw new Error('Missing required environment variable: CF_ACCOUNT_ID');
  if (!cfApiToken) throw new Error('Missing required environment variable: CF_API_TOKEN');
  if (!geminiKey) throw new Error('Missing required environment variable: GEMINI_API_KEY');

  const istInfo = getIstDateInfo();
  const dailyDir = path.join(REPO_ROOT, 'media', 'daily', istInfo.dateStr);
  await fs.mkdir(dailyDir, { recursive: true });

  // Task 1: Load 60-day anti-repetition memory
  const { historyPath, entries: historyEntries, recentEntries } = await loadThemesHistory(REPO_ROOT, istInfo.dateStr);
  const recentOpeningsSet = new Set(
    recentEntries.flatMap((e) =>
      Array.isArray(e?.quoteOpenings) ? e.quoteOpenings.map((o) => normalizeTextKey(o?.opening)).filter(Boolean) : [],
    ),
  );

  // Task 2: Live Festivals, Panchang & Future Events Radar
  const activeCalendarFestivals = await loadActiveCalendarFestivals(istInfo.dateStr);
  const radarResult = await discoverLiveEventsWithGemini(geminiKey, istInfo, activeCalendarFestivals, recentEntries);

  // Task 3: Build daily rotated & category-locked Crafto slots
  const { styleChoice, slots } = buildDailySlots(istInfo, radarResult, activeCalendarFestivals, recentEntries);
  const slotMap = new Map(slots.map((s) => [s.slotKey, s]));
  const customAudioFiles = await listCustomAudioFiles(REPO_ROOT);

  console.log(
    `=== Dinora Autonomous Crafto & Audio Factory | IST ${istInfo.dateStr} (tomorrow=${istInfo.tomorrowStr}, style=${styleChoice.name}, slots=${slots.length}) ===`,
  );
  if (radarResult.todayEvents.length > 0 || radarResult.tomorrowEvents.length > 0) {
    console.log(
      `Radar events -> today: [${radarResult.todayEvents.map((e) => e.title).join(', ')}], tomorrow: [${radarResult.tomorrowEvents.map((e) => e.title).join(', ')}]`,
    );
  }

  // Generate Flux artwork for all slots
  for (const slot of slots) {
    const jpgPath = path.join(dailyDir, `${slot.slotKey}.jpg`);
    await generateSlotArtwork({ cfAccountId, cfApiToken, slot, outJpgPath: jpgPath });
  }

  // Generate quotes + localized ribbonTitle + voiceScriptTemplate + genericVoiceScript
  const rawQuotes = await generateQuotesWithGemini(
    geminiKey,
    istInfo,
    slots,
    radarResult,
    activeCalendarFestivals,
    recentEntries,
  );

  const prunedDates = await pruneOldDailyMedia(REPO_ROOT, istInfo.dateStr);

  const mainFeedPath = path.join(REPO_ROOT, 'dinora_feed_v1.json');
  const existingMain = await readJsonSafe(mainFeedPath, { version: 1, templates: [], quotes: [] });
  const existingQuotesRaw = Array.isArray(existingMain?.quotes) ? existingMain.quotes : [];

  const existingIds = new Set();
  const existingTexts = new Set();
  for (const q of existingQuotesRaw) {
    if (!isAllowedDailyMediaUrl(q?.backgroundImageUrl)) continue;
    if (q?.id) existingIds.add(q.id);
    if (q?.text && q.publishDate !== istInfo.dateStr) {
      existingTexts.add(normalizeTextKey(q.text));
    }
  }

  const newQuotes = [];
  let seq = 1;
  for (const raw of rawQuotes) {
    const mapped = mapRawItemToDinoraQuote({
      raw,
      slotMap,
      istInfo,
      seq,
      existingIds,
      existingTexts,
      recentOpeningsSet,
    });
    if (mapped) {
      newQuotes.push(mapped);
      seq++;
    }
  }

  if (newQuotes.length === 0) {
    throw new Error('Zero valid quotes were produced after schema validation.');
  }

  // Task 4: Generate procedural mood music beds + neural voiceovers + 9:16 animated MP4s
  const audioResults = await runAudioEngine({
    repoRoot: REPO_ROOT,
    dateKey: istInfo.dateStr,
    slots,
    newQuotes,
    recentEntries,
  });

  const audioTracks = buildAudioTracksCatalog({
    dateKey: istInfo.dateStr,
    audioResults,
    customAudioFiles,
    repoRoot: REPO_ROOT,
  });

  const mergedMainQuotes = deduplicateQuotes([...newQuotes, ...existingQuotesRaw], prunedDates).slice(
    0,
    MAX_MAIN_FEED_ITEMS,
  );
  const nowIso = new Date().toISOString();

  await writeJsonPretty(mainFeedPath, {
    version: existingMain?.version || 1,
    updatedAt: nowIso,
    templates: Array.isArray(existingMain?.templates) ? existingMain.templates : [],
    audioTracks,
    quotes: mergedMainQuotes,
  });

  const feedsDir = path.join(REPO_ROOT, 'feeds');
  const indiaVideosPath = path.join(feedsDir, 'india_videos.json');
  const existingIndiaVideosDoc = await readJsonSafe(indiaVideosPath, { quotes: [] });
  const indiaVideos = sortNewestFirst(
    deduplicateQuotes(
      [
        ...newQuotes.filter(isIndiaVideoQuote),
        ...(Array.isArray(existingIndiaVideosDoc?.quotes) ? existingIndiaVideosDoc.quotes : []),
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
  const globalEn = sortNewestFirst(
    deduplicateQuotes(
      [
        ...newQuotes.filter(isCleanGlobalQuote),
        ...(Array.isArray(existingGlobalEnDoc?.quotes) ? existingGlobalEnDoc.quotes : []),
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
    feedsDir,
    newQuotes,
    indiaVideos,
    prunedDates,
    nowIso,
  });

  // Update 60-day history memory
  const updatedHistory = buildUpdatedThemesHistory({
    entries: historyEntries,
    istInfo,
    styleChoice,
    slots,
    newQuotes,
    audioResults,
    radarEvents: [...radarResult.todayEvents, ...radarResult.tomorrowEvents],
  });
  await writeJsonPretty(historyPath, updatedHistory);

  const purgePaths = [
    'dinora_feed_v1.json',
    'feeds/india_videos.json',
    'feeds/global_en.json',
    ...bucketUpdates,
  ];
  await Promise.all(purgePaths.map((p) => fetch(`${PURGE_BASE}${p}`).catch(() => {})));

  console.log(
    `Completed ${istInfo.dateStr}: added ${newQuotes.length} quotes (${newQuotes.filter((q) => q.mediaType === 'video').length} videos), ${audioTracks.length} audio tracks. Main feed: ${mergedMainQuotes.length}, india_videos: ${indiaVideos.length}, global_en: ${globalEn.length}, history days: ${updatedHistory.entries.length}.`,
  );
}

main().catch((err) => {
  console.error('daily_factory failed:', err);
  process.exit(1);
});
