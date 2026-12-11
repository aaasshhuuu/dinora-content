import fs from 'node:fs/promises';
import path from 'node:path';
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

const HINDU_WEEKDAY_THEMES = {
  0: {
    name: 'Ravivar Surya Dev',
    templateId: 'saffron_bhakti',
    badge: 'ॐ सूर्याय नमः',
    tag: 'surya',
    artPrompt:
      'Glossy 3D Indian devotional digital artwork for Sunday Surya Dev, radiant golden sun rising over carved sandstone temple ghats, sacred brass kalash with glowing marigold garlands, warm saffron and amber light rays, clean uncluttered dark-scrimmed center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO letters, NO watermark.',
  },
  1: {
    name: 'Somwar Mahadev',
    templateId: 'shiva_kailash',
    badge: 'ॐ नमः शिवाय',
    tag: 'mahadev',
    artPrompt:
      'Glossy 3D Indian devotional digital artwork for Monday Somwar Mahadev, majestic snow-capped Kailash mountain peaks under deep cosmic indigo twilight, luminous crescent moon glow, sacred trishul silhouette and warm glowing brass diya with belpatra leaves in foreground, clean uncluttered center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO letters, NO watermark.',
  },
  2: {
    name: 'Mangalwar Hanuman',
    templateId: 'saffron_bhakti',
    badge: 'जय बजरंगबली',
    tag: 'hanuman',
    artPrompt:
      'Glossy 3D Indian devotional digital artwork for Tuesday Mangalwar Hanuman, rich vermilion saffron and temple gold atmosphere, ornate hanging brass temple bells, glowing brass oil diya, floating fresh marigold petals and warm sanctum light rays, clean uncluttered center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO letters, NO watermark.',
  },
  3: {
    name: 'Budhwar Ganesh',
    templateId: 'ganesha_gold',
    badge: 'श्री गणेशाय नमः',
    tag: 'ganesh',
    artPrompt:
      'Glossy 3D Indian devotional digital artwork for Wednesday Budhwar Ganesh, royal deep maroon and antique gold temple mandap, glowing brass lamps, pink lotus blossoms and fresh green durva grass in foreground, warm auspicious golden bokeh, clean uncluttered center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO letters, NO watermark.',
  },
  4: {
    name: 'Guruwar Vishnu & Sai',
    templateId: 'sunrise_lotus',
    badge: 'ॐ साईं राम',
    tag: 'vishnu',
    artPrompt:
      'Glossy 3D Indian devotional digital artwork for Thursday Guruwar Vishnu and Sai Baba, serene golden-yellow temple courtyard at dawn, blooming yellow lotus on tranquil water, glowing brass diya and sandalwood incense smoke, clean uncluttered dark-scrimmed center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO letters, NO watermark.',
  },
  5: {
    name: 'Shukrawar Maa Lakshmi',
    templateId: 'saffron_bhakti',
    badge: 'जय माँ लक्ष्मी',
    tag: 'lakshmi',
    artPrompt:
      'Glossy 3D Indian devotional digital artwork for Friday Shukrawar Maa Lakshmi, divine glowing pink lotus flowers floating on serene dark reflective water, warm golden brass oil lamps, soft crimson saffron aura and delicate golden light dust, clean uncluttered center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO letters, NO watermark.',
  },
  6: {
    name: 'Shaniwar Devotion',
    templateId: 'shiva_kailash',
    badge: 'जय शनि देव',
    tag: 'shani',
    artPrompt:
      'Glossy 3D Indian devotional digital artwork for Saturday Shaniwar devotion, deep midnight sapphire and obsidian stone temple niche, warm glowing mustard-oil brass diya flame casting soft golden reflections, serene starry night sky, clean uncluttered center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO letters, NO watermark.',
  },
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getIstDateInfo(now = new Date()) {
  const dateStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
  const weekday = new Date(`${dateStr}T12:00:00Z`).getUTCDay(); // 0 (Sun) .. 6 (Sat)
  const isoWeekday = weekday === 0 ? 7 : weekday; // 1 (Mon) .. 7 (Sun)
  return { dateStr, weekday, isoWeekday };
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

function normalizeTextKey(text) {
  return String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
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

async function loadActiveFestivals(todayIst) {
  const calendarPath = path.join(SCRIPT_DIR, 'festivals_calendar.json');
  const calendar = await readJsonSafe(calendarPath, []);
  if (!Array.isArray(calendar)) return [];
  return calendar.filter((item) => {
    if (!item?.date) return false;
    const left = diffDays(todayIst, item.date);
    return left >= 0 && left <= (item.leadDays ?? 3);
  });
}

function buildDailySlots(istInfo, activeFestivals) {
  const { weekday, isoWeekday } = istInfo;
  const hinduTheme = HINDU_WEEKDAY_THEMES[weekday];
  const isFriday = weekday === 5;
  const indiaFestToday = activeFestivals.find(
    (f) => Array.isArray(f.regions) && f.regions.includes('india'),
  );
  const globalCategoryCycle = ['mindset', 'minimal', 'gratitude', 'stoic', 'affirmations', 'morning', 'mindset'];
  const globalThemeCat = globalCategoryCycle[weekday];

  return [
    {
      slotKey: 'hindu_daily',
      isVideo: true,
      region: 'india',
      regions: ['india'],
      faithTag: 'hindu',
      category: 'bhakti',
      defaultTemplateId: hinduTheme.templateId,
      dayOfWeek: isoWeekday,
      defaultBadge: hinduTheme.badge,
      isFestival: Boolean(indiaFestToday && indiaFestToday.date === istInfo.dateStr),
      baseTags: ['bhakti', hinduTheme.tag, 'video', ...(indiaFestToday ? indiaFestToday.tags || [] : [])],
      languages: ['hi', 'gu', 'mr', 'ta', 'en_in'],
      themeLabel: hinduTheme.name + (indiaFestToday ? ` + ${indiaFestToday.name}` : ''),
      artPrompt: hinduTheme.artPrompt,
    },
    {
      slotKey: 'muslim_daily',
      isVideo: true,
      region: 'india',
      regions: ['india'],
      faithTag: 'muslim',
      category: 'morning',
      defaultTemplateId: 'emerald_crescent',
      dayOfWeek: isFriday ? 5 : null,
      defaultBadge: isFriday ? 'Jumma Mubarak' : 'Sabr & Dua',
      isFestival: false,
      baseTags: isFriday ? ['jummah', 'duas', 'morning', 'video'] : ['duas', 'sabr', 'morning', 'video'],
      languages: ['ur', 'hi', 'en_in'],
      themeLabel: isFriday ? 'Jumma Mubarak & Friday Blessing' : 'Morning Dua, Sabr & Shukr',
      artPrompt: isFriday
        ? 'Glossy 3D festive Islamic artwork for Jumma Mubarak, serene emerald green and antique gold mosque arch courtyard, glowing ornate brass lantern, luminous crescent moon in deep night-dawn sky, floating golden light particles, clean uncluttered dark center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO calligraphy, NO letters, NO watermark.'
        : 'Glossy 3D serene Islamic devotional artwork, peaceful emerald teal and gold geometric arch window overlooking calm dawn horizon, warm glowing brass lantern, gentle misty light rays, clean uncluttered dark center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO calligraphy, NO letters, NO watermark.',
    },
    {
      slotKey: 'sikh_daily',
      isVideo: true,
      region: 'india',
      regions: ['india'],
      faithTag: 'sikh',
      category: 'bhakti',
      defaultTemplateId: 'golden_horizon',
      dayOfWeek: null,
      defaultBadge: 'Satnam Waheguru',
      isFestival: false,
      baseTags: ['sikh', 'waheguru', 'bhakti', 'video'],
      languages: ['pa', 'en_in'],
      themeLabel: 'Daily Sikh Waheguru, Chardi Kala & Sarbat Da Bhala',
      artPrompt:
        'Glossy 3D serene Sikh spiritual artwork, golden marble temple dome reflection shimmering on tranquil sacred sarovar water at sunrise, warm amber saffron sky glow, soft misty morning light rays, clean uncluttered center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO letters, NO watermark.',
    },
    {
      slotKey: 'morning_india',
      isVideo: true,
      region: 'india',
      regions: ['india'],
      faithTag: 'all',
      category: 'morning',
      defaultTemplateId: 'sunrise_lotus',
      dayOfWeek: null,
      defaultBadge: 'सुप्रभात',
      isFestival: false,
      baseTags: ['morning', 'suprabhat', 'sunrise', 'video'],
      languages: ['hi', 'gu', 'mr', 'bn', 'ta'],
      themeLabel: 'Indian Good Morning Suprabhat',
      artPrompt:
        'Glossy 3D vibrant Indian good morning Crafto artwork, fresh blooming pink and white lotus flowers with morning dewdrops, warm glowing brass diya and marigold garland on carved wood balcony overlooking golden sunrise mist, clean uncluttered dark-scrimmed center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO letters, NO watermark.',
    },
    {
      slotKey: 'motivation_india',
      isVideo: false,
      region: 'india',
      regions: ['india'],
      faithTag: 'all',
      category: 'motivation',
      defaultTemplateId: 'terracotta',
      dayOfWeek: null,
      defaultBadge: 'प्रेरणा',
      isFestival: false,
      baseTags: ['motivation', 'suvichar', 'success'],
      languages: ['hi', 'gu', 'en_in'],
      themeLabel: 'Indian Motivation & Daily Suvichar',
      artPrompt:
        'Glossy 3D inspirational Indian sunrise artwork, dramatic golden sunbeams piercing misty mountain ridges, warm terracotta and deep charcoal atmospheric depth, subtle glowing particles, clean uncluttered center space for quote text, smooth dark vignette at bottom for portrait frame, strictly NO text, NO letters, NO watermark.',
    },
    {
      slotKey: 'global_minimal',
      isVideo: false,
      region: 'global',
      regions: ['global', 'west'],
      faithTag: null,
      category: globalThemeCat,
      defaultTemplateId: 'midnight',
      dayOfWeek: null,
      defaultBadge: 'Daily Clarity',
      isFestival: false,
      baseTags: ['minimal', 'mindset', 'calm'],
      languages: ['en_global', 'en_global', 'en_global'],
      themeLabel: `Global Minimalist Aesthetic (${globalThemeCat})`,
      artPrompt:
        'Clean matte dark minimalist editorial photography, soft architectural shadows across dark charcoal stone and misty Nordic pine silhouette at dusk, quiet moody negative space, refined modern magazine aesthetic, zero Indian or festive clutter, strictly NO text, NO people, NO watermark.',
    },
  ];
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
      if (attempt === maxAttempts || err.message?.includes('HTTP 400') || err.message?.includes('HTTP 401') || err.message?.includes('HTTP 403') || err.message?.includes('HTTP 404')) {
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

async function listAudioFiles(repoRoot) {
  const audioDir = path.join(repoRoot, 'audio');
  try {
    const entries = await fs.readdir(audioDir, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.mp3'))
      .map((e) => path.join(audioDir, e.name))
      .sort();
  } catch {
    return [];
  }
}

async function renderSlotVideo({ jpgPath, mp4Path, audioPath }) {
  const vf = [
    'scale=2160:3840:force_original_aspect_ratio=increase',
    'crop=2160:3840',
    "zoompan=z='min(zoom+0.0006,1.12)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=240:s=720x1280:fps=30",
    'format=yuv420p',
  ].join(',');

  const args = ['-y', '-i', jpgPath];
  if (audioPath) {
    args.push(
      '-stream_loop', '-1',
      '-i', audioPath,
      '-vf', vf,
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-c:v', 'libx264',
      '-preset', 'medium',
      '-crf', '24',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '96k',
      '-t', '8',
      '-shortest',
      '-movflags', '+faststart',
      mp4Path,
    );
  } else {
    args.push(
      '-vf', vf,
      '-c:v', 'libx264',
      '-preset', 'medium',
      '-crf', '24',
      '-pix_fmt', 'yuv420p',
      '-an',
      '-t', '8',
      '-movflags', '+faststart',
      mp4Path,
    );
  }

  await fs.mkdir(path.dirname(mp4Path), { recursive: true });
  await execFileAsync('ffmpeg', args);
  const stat = await fs.stat(mp4Path);
  console.log(`Rendered 9:16 video ${path.relative(REPO_ROOT, mp4Path)} (${Math.round(stat.size / 1024)} KB${audioPath ? `, audio=${path.basename(audioPath)}` : ', silent'})`);
}

function buildGeminiPrompt(istInfo, slots, activeFestivals) {
  const specs = [];
  for (const slot of slots) {
    slot.languages.forEach((lang, idx) => {
      if (slot.slotKey === 'motivation_india' && lang !== 'en_in') {
        specs.push(`- slotKey="${slot.slotKey}", languageCode="${lang}", category="suvichar" (Theme: ${slot.themeLabel})`);
      } else if (slot.slotKey === 'global_minimal') {
        const cats = ['mindset', 'minimal', 'gratitude'];
        specs.push(`- slotKey="${slot.slotKey}", languageCode="en_global", category="${cats[idx % cats.length]}" (Theme: ${slot.themeLabel})`);
      } else {
        specs.push(`- slotKey="${slot.slotKey}", languageCode="${lang}", category="${slot.category}" (Theme: ${slot.themeLabel})`);
      }
    });
  }

  const festivalLine = activeFestivals.length > 0
    ? `Active/Upcoming Festivals near ${istInfo.dateStr}: ${activeFestivals.map((f) => `${f.name} (${f.date})`).join(', ')}. Weave warm seasonal blessings naturally where appropriate.`
    : `Today is IST ${istInfo.dateStr} (weekday ${istInfo.weekday}, ISO ${istInfo.isoWeekday}).`;

  return `Generate ${specs.length} original, culturally authentic status quotes for the Dinora app.
${festivalLine}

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
   - "deityOrMoodBadge": short 2-3 word badge in matching language/script (e.g. "ॐ नमः शिवाय", "Jumma Mubarak", "Satnam Waheguru", "सुप्रभात", "Daily Clarity")
   - "tags": array of 2-4 lowercase English keyword tags

REQUESTED ITEMS:
${specs.join('\n')}`;
}

async function generateQuotesWithGemini(geminiKey, istInfo, slots, activeFestivals) {
  const prompt = buildGeminiPrompt(istInfo, slots, activeFestivals);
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
                temperature: 0.85,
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

function mapRawItemToDinoraQuote({ raw, slotMap, istInfo, seq, existingIds, existingTexts }) {
  if (!raw || typeof raw.text !== 'string') return null;
  const cleanText = raw.text.trim().replace(/\s+/g, ' ');
  if (cleanText.length < 15) return null;

  const normText = normalizeTextKey(cleanText);
  if (existingTexts.has(normText)) return null;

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
  const backgroundImageUrl = `${CDN_BASE}${jpgRelPath}`;
  const videoUrl = slot.isVideo ? `${CDN_BASE}${mp4RelPath}` : null;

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

  const deityOrMoodBadge =
    typeof raw.deityOrMoodBadge === 'string' && raw.deityOrMoodBadge.trim()
      ? raw.deityOrMoodBadge.trim()
      : slot.defaultBadge;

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
    ...(deityOrMoodBadge ? { deityOrMoodBadge } : {}),
    textPlacement: 'center',
    backgroundImageUrl,
    mediaType: slot.isVideo ? 'video' : 'image',
    ...(videoUrl ? { videoUrl } : {}),
  };

  if (slot.region === 'india') {
    quote.faithTag = VALID_FAITH_TAGS.has(slot.faithTag) ? slot.faithTag : 'all';
    quote.stateTags = [...(INDIA_LANG_STATES[languageCode] || ['OTHER'])];
  }

  existingIds.add(id);
  existingTexts.add(normText);
  return quote;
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
  const urls = [quote?.backgroundImageUrl, quote?.videoUrl];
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

async function main() {
  const cfAccountId = (process.env.CF_ACCOUNT_ID || '').trim();
  const cfApiToken = (process.env.CF_API_TOKEN || '').trim();
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();

  if (!cfAccountId) throw new Error('Missing required environment variable: CF_ACCOUNT_ID');
  if (!cfApiToken) throw new Error('Missing required environment variable: CF_API_TOKEN');
  if (!geminiKey) throw new Error('Missing required environment variable: GEMINI_API_KEY');

  const istInfo = getIstDateInfo();
  const dailyDir = path.join(REPO_ROOT, 'media', 'daily', istInfo.dateStr);
  await fs.mkdir(dailyDir, { recursive: true });

  const activeFestivals = await loadActiveFestivals(istInfo.dateStr);
  const slots = buildDailySlots(istInfo, activeFestivals);
  const slotMap = new Map(slots.map((s) => [s.slotKey, s]));
  const audioFiles = await listAudioFiles(REPO_ROOT);

  console.log(`=== Dinora Daily Crafto Factory | IST ${istInfo.dateStr} (weekday=${istInfo.weekday}, iso=${istInfo.isoWeekday}) ===`);
  if (audioFiles.length > 0) {
    console.log(`Detected ${audioFiles.length} background MP3 track(s) in audio/.`);
  }

  const daySeed = Math.floor(Date.parse(`${istInfo.dateStr}T00:00:00Z`) / 86400000);

  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const jpgPath = path.join(dailyDir, `${slot.slotKey}.jpg`);
    await generateSlotArtwork({ cfAccountId, cfApiToken, slot, outJpgPath: jpgPath });

    if (slot.isVideo) {
      const mp4Path = path.join(dailyDir, `${slot.slotKey}.mp4`);
      const audioPath = audioFiles.length > 0 ? audioFiles[(daySeed + i) % audioFiles.length] : null;
      await renderSlotVideo({ jpgPath, mp4Path, audioPath });
    }
  }

  const rawQuotes = await generateQuotesWithGemini(geminiKey, istInfo, slots, activeFestivals);

  const prunedDates = await pruneOldDailyMedia(REPO_ROOT, istInfo.dateStr);

  const mainFeedPath = path.join(REPO_ROOT, 'dinora_feed_v1.json');
  const existingMain = await readJsonSafe(mainFeedPath, { version: 1, templates: [], quotes: [] });
  const existingQuotesRaw = Array.isArray(existingMain?.quotes) ? existingMain.quotes : [];

  const existingIds = new Set();
  const existingTexts = new Set();
  for (const q of existingQuotesRaw) {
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
    });
    if (mapped) {
      newQuotes.push(mapped);
      seq++;
    }
  }

  if (newQuotes.length === 0) {
    throw new Error('Zero valid quotes were produced after schema validation.');
  }

  const mergedMainQuotes = deduplicateQuotes([...newQuotes, ...existingQuotesRaw], prunedDates).slice(
    0,
    MAX_MAIN_FEED_ITEMS,
  );
  const nowIso = new Date().toISOString();

  await writeJsonPretty(mainFeedPath, {
    version: existingMain?.version || 1,
    updatedAt: nowIso,
    templates: Array.isArray(existingMain?.templates) ? existingMain.templates : [],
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

  const purgePaths = [
    'dinora_feed_v1.json',
    'feeds/india_videos.json',
    'feeds/global_en.json',
    ...bucketUpdates,
  ];
  await Promise.all(purgePaths.map((p) => fetch(`${PURGE_BASE}${p}`).catch(() => {})));

  console.log(
    `Completed ${istInfo.dateStr}: added ${newQuotes.length} new quotes (${newQuotes.filter((q) => q.mediaType === 'video').length} videos). Main feed: ${mergedMainQuotes.length}, india_videos: ${indiaVideos.length}, global_en: ${globalEn.length}.`,
  );
}

main().catch((err) => {
  console.error('daily_factory failed:', err);
  process.exit(1);
});
