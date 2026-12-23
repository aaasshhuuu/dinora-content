import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  fetchFreshMusicClip,
  loadUsedAudioHistory,
  saveUsedAudioHistory,
} from '../music_fetcher.mjs';

const execFileAsync = promisify(execFile);

export const CDN_BASE = 'https://cdn.jsdelivr.net/gh/aaasshhuuu/dinora-content@main/';
export const PURGE_BASE = 'https://purge.jsdelivr.net/gh/aaasshhuuu/dinora-content@main/';

export const FALLBACK_GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.6-flash',
  'gemini-3.8-flash',
];
export const GEMINI_RETRY_DELAYS_MS = [3000, 7000];
export const CLOUDFLARE_TEXT_FALLBACK_MODELS = [
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  '@cf/meta/llama-3.1-8b-instruct',
];
export const LIVE_INDIA_RSS_FEEDS = [
  'https://trends.google.com/trending/rss?geo=IN',
  'https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en',
];

const DEPRECATED_GEMINI_MODEL_RX = /^gemini-(?:2\.5|2\.0|1\.5)(?:-|$)/i;

export function isDeprecatedGeminiModel(model) {
  return DEPRECATED_GEMINI_MODEL_RX.test(String(model || '').trim());
}

export function resolveGeminiModels(envModel = process.env.GEMINI_MODEL) {
  const candidate = String(envModel || '').trim();
  if (candidate && !isDeprecatedGeminiModel(candidate)) {
    return [...new Set([candidate, ...FALLBACK_GEMINI_MODELS])];
  }
  if (candidate && isDeprecatedGeminiModel(candidate)) {
    console.warn(`Ignoring deprecated GEMINI_MODEL "${candidate}"; using ${FALLBACK_GEMINI_MODELS.join(', ')}.`);
  }
  return [...FALLBACK_GEMINI_MODELS];
}

export const DEFAULT_GEMINI_MODEL = resolveGeminiModels()[0];
export const GEMINI_MODELS = resolveGeminiModels();

export const HISTORY_RETENTION_DAYS = 60;
export const MIN_VERIFIED_IMAGE_BYTES = 5120;
const RAW_REPO_BASE = 'https://raw.githubusercontent.com/aaasshhuuu/dinora-content/main/';

export const AUDIO_PILLAR_DIRS = {
  billionaire: 'audio/billionaire',
  biography: 'audio/biography',
  reality: 'audio/reality',
  bhakti: 'audio/bhakti',
  morning: 'audio/morning',
  poetry: 'audio/poetry',
};

const AUDIO_CATALOG_META = {
  billionaire: { category: 'motivation', titlePrefix: 'High-Status Focus' },
  biography: { category: 'motivation', titlePrefix: 'Legend Score' },
  reality: { category: 'suvichar', titlePrefix: 'Life Reflection' },
  bhakti: { category: 'bhakti', titlePrefix: 'Sacred Peace' },
  morning: { category: 'morning', titlePrefix: 'Morning Dawn' },
  poetry: { category: 'poetry', titlePrefix: 'Mehfil Acoustic' },
};

const UNSAFE_PATTERNS = [
  /\b(fuck|fucking|fucked|shit|bitch|asshole|bastard|dick|cock|pussy|whore|slut|porn|nude|nudity|xxx|hentai|nsfw|boobs|sextape|blowjob|cunt|motherfucker|madarchod|behenchod|bhenchod|bhosdike|chutiya|gaand|gandu|randi|harami|kamina|kutti)\b/i,
  /\b(kill yourself|suicide|terrorist|rape|molest|pedophile|nazi|kkk|nigger|chamar|bhangi|kafir|mulla|jihadi)\b/i,
];

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function startTimer(stage) {
  const startedAt = Date.now();
  return () => {
    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(`[timer] ${stage} took ${elapsedSec}s`);
  };
}

/**
 * Runs async `fn(item, index)` across `items` with bounded concurrency while preserving output order.
 * Optionally enforces a `staggerMs` minimum gap between consecutive task dispatches.
 */
export async function runWithConcurrency(items, limit, fn, options = {}) {
  const list = Array.isArray(items) ? items : Array.from(items || []);
  if (list.length === 0) return [];
  const staggerMs = Math.max(0, Number(options?.staggerMs) || 0);
  const concurrency = Math.max(1, Math.min(Math.floor(Number(limit) || 1), list.length));
  const results = new Array(list.length);
  let nextIndex = 0;
  let lastDispatchAt = 0;
  let gateChain = Promise.resolve();

  async function waitStaggerTurn() {
    if (staggerMs <= 0) return;
    const prev = gateChain;
    let release;
    gateChain = new Promise((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      if (lastDispatchAt > 0) {
        const waitMs = lastDispatchAt + staggerMs - Date.now();
        if (waitMs > 0) await sleep(waitMs);
      }
      lastDispatchAt = Date.now();
    } finally {
      release();
    }
  }

  async function worker() {
    while (nextIndex < list.length) {
      const idx = nextIndex++;
      await waitStaggerTurn();
      results[idx] = await fn(list[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}

export function addDaysYmd(ymd, deltaDays) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

export function diffDays(fromYmd, toYmd) {
  const ms = Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`);
  return Math.round(ms / 86400000);
}

/**
 * Returns Asia/Kolkata date metadata plus 6-hour batch slot key (`00`, `06`, `12`, `18`).
 */
export function getIstDateInfo(now = new Date()) {
  const dateStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const hourNum = Number(parts.find((p) => p.type === 'hour')?.value || '0');
  const minNum = Number(parts.find((p) => p.type === 'minute')?.value || '0');
  const slotHour = String(Math.floor((Number.isFinite(hourNum) ? hourNum : 0) / 6) * 6).padStart(2, '0');
  const hhmm = `${String(Number.isFinite(hourNum) ? hourNum : 0).padStart(2, '0')}${String(Number.isFinite(minNum) ? minNum : 0).padStart(2, '0')}`;
  const weekday = new Date(`${dateStr}T12:00:00Z`).getUTCDay();
  const isoWeekday = weekday === 0 ? 7 : weekday;
  const tomorrowStr = addDaysYmd(dateStr, 1);
  return {
    dateStr,
    tomorrowStr,
    weekday,
    isoWeekday,
    istHour: hourNum,
    istSlot: slotHour,
    istHhmm: hhmm,
  };
}

export function stripJsonFences(raw) {
  const trimmed = String(raw || '').trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

/**
 * Safely extracts a JSON object/array from grounded Gemini text (without responseMimeType).
 */
export function extractJsonFromGroundedText(rawText) {
  const raw = String(rawText || '').trim();
  if (!raw) return null;

  const fenceRegex = /```(?:json)?\s*([\s\S]*?)\s*```/gi;
  let match;
  while ((match = fenceRegex.exec(raw)) !== null) {
    try {
      return JSON.parse(match[1].trim());
    } catch {
      // continue scanning
    }
  }

  try {
    return JSON.parse(raw);
  } catch {
    // scan balanced braces
  }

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

export function normalizeTextKey(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ');
}

export function hashText(text) {
  return crypto.createHash('sha256').update(normalizeTextKey(text)).digest('hex').slice(0, 16);
}

export function extractOpening(text, wordLimit = 6) {
  const clean = String(text || '').trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  return clean.split(' ').slice(0, wordLimit).join(' ');
}

export function isPlayStoreSafe(text) {
  const clean = String(text || '').trim();
  if (!clean) return false;
  return !UNSAFE_PATTERNS.some((rx) => rx.test(clean));
}

export function isRetryableStatus(status) {
  return status === 429 || (status >= 500 && status <= 599);
}

export async function readJsonSafe(filePath, fallback) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export async function writeJsonPretty(filePath, payload) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

export async function fetchWithRetry(url, options = {}, label, maxAttempts = 4) {
  const { timeoutMs = 30000, fetchFn = fetch, ...fetchOptions } = options || {};
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const signal = fetchOptions.signal || AbortSignal.timeout(timeoutMs);
      const res = await fetchFn(url, { ...fetchOptions, signal });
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

function sanitizeGeminiModelList(models) {
  const raw = Array.isArray(models) && models.length > 0 ? models : resolveGeminiModels();
  const clean = raw
    .map((m) => String(m || '').trim())
    .filter((m) => m && !isDeprecatedGeminiModel(m));
  return clean.length > 0 ? [...new Set(clean)] : [...FALLBACK_GEMINI_MODELS];
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&(apos|#0*39|#x0*27);/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const BOILERPLATE_RSS_TITLES = new Set([
  'daily search trends',
  'top stories - google news',
  'google news',
  'google trends',
  'recent searches',
]);

function cleanRssTitle(raw) {
  const stripped = String(raw || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1')
    .replace(/<!\[CDATA\[/gi, '')
    .replace(/\]\]>/g, '');
  return decodeXmlEntities(stripped);
}

/**
 * Extracts clean `<title>` headlines from an RSS/Atom XML payload, stripping CDATA and boilerplate.
 */
export function extractRssTitles(xmlText) {
  const xml = String(xmlText || '');
  if (!xml.trim()) return [];
  const itemTitles = [];
  const itemRx = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  const singleTitleRx = /<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/i;
  let itemMatch;
  while ((itemMatch = itemRx.exec(xml)) !== null) {
    const tMatch = singleTitleRx.exec(itemMatch[1]);
    if (!tMatch) continue;
    const cleaned = cleanRssTitle(tMatch[1]);
    if (!cleaned || cleaned.length < 3 || BOILERPLATE_RSS_TITLES.has(cleaned.toLowerCase())) continue;
    itemTitles.push(cleaned);
  }
  if (itemTitles.length > 0) return itemTitles;

  const fallbackTitles = [];
  const allTitlesRx = /<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/gi;
  let titleMatch;
  while ((titleMatch = allTitlesRx.exec(xml)) !== null) {
    const cleaned = cleanRssTitle(titleMatch[1]);
    if (!cleaned || cleaned.length < 3 || BOILERPLATE_RSS_TITLES.has(cleaned.toLowerCase())) continue;
    fallbackTitles.push(cleaned);
  }
  return fallbackTitles;
}

/**
 * Fetches current India trends & news headlines from free public RSS feeds (10s timeout),
 * returning up to 20 clean deduplicated headlines or `[]` gracefully if unreachable.
 */
export async function fetchLiveIndiaHeadlines({
  fetchFn = fetch,
  timeoutMs = 10000,
  maxHeadlines = 20,
  urls = LIVE_INDIA_RSS_FEEDS,
} = {}) {
  try {
    const feedLists = await Promise.all(
      (Array.isArray(urls) ? urls : LIVE_INDIA_RSS_FEEDS).map(async (url) => {
        try {
          const res = await fetchFn(url, {
            method: 'GET',
            headers: {
              'User-Agent': 'DinoraContentFactory/2.0 (https://github.com/aaasshhuuu/dinora-content)',
              Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
            },
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (!res.ok) {
            console.warn(`RSS feed returned HTTP ${res.status}: ${url}`);
            return [];
          }
          const xml = await res.text();
          return extractRssTitles(xml);
        } catch (err) {
          console.warn(`RSS feed unreachable (${url}): ${String(err?.message || err).slice(0, 120)}`);
          return [];
        }
      }),
    );

    const combined = [];
    const seen = new Set();
    const maxLen = Math.max(0, ...feedLists.map((list) => list.length));
    for (let i = 0; i < maxLen && combined.length < maxHeadlines; i++) {
      for (const list of feedLists) {
        if (i >= list.length) continue;
        const title = list[i];
        const key = normalizeTextKey(title);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        combined.push(title);
        if (combined.length >= maxHeadlines) break;
      }
    }
    return combined;
  } catch (err) {
    console.warn(`fetchLiveIndiaHeadlines failed gracefully: ${String(err?.message || err).slice(0, 120)}`);
    return [];
  }
}

function extractGeminiCandidateText(data) {
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const nonThought = parts
    .filter((p) => typeof p?.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('\n');
  return nonThought || parts.map((p) => p?.text || '').join('\n');
}

function computeJitteredRetryWait(baseDelayMs) {
  const base = Math.max(0, Number(baseDelayMs) || 0);
  if (base === 0) return 0;
  const maxJitter = Math.min(800, Math.round(base * 0.15));
  return base + Math.floor(Math.random() * (maxJitter + 1));
}

async function executeGeminiModelChain({
  geminiKey,
  models,
  label,
  buildBody,
  parseData,
  fetchFn = fetch,
  timeoutMs = 30000,
  retryDelaysMs = GEMINI_RETRY_DELAYS_MS,
}) {
  const modelList = sanitizeGeminiModelList(models);
  const delays = Array.isArray(retryDelaysMs) ? retryDelaysMs : GEMINI_RETRY_DELAYS_MS;
  const maxRetries = delays.length;
  let lastErr = null;

  for (const model of modelList) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
          body: JSON.stringify(buildBody(model)),
        });

        if (!res.ok) {
          const errBody = await res.text().catch(() => '');
          const err = new Error(`${label} [${model}] HTTP ${res.status}: ${errBody.slice(0, 260)}`);
          err.status = res.status;
          lastErr = err;

          if (res.status === 404) {
            console.warn(`${label} model "${model}" unavailable (HTTP 404); skipping immediately to next fallback.`);
            break;
          }
          if (res.status === 400 || res.status === 401 || res.status === 403) {
            console.warn(`${label} model "${model}" rejected request (HTTP ${res.status}); trying next fallback.`);
            break;
          }
          if ((res.status === 503 || res.status === 429 || isRetryableStatus(res.status)) && attempt < maxRetries) {
            const waitMs = computeJitteredRetryWait(delays[attempt]);
            console.warn(`${label} [${model}] HTTP ${res.status}; retrying in ${waitMs}ms (retry ${attempt + 1}/${maxRetries}).`);
            await sleep(waitMs);
            continue;
          }
          console.warn(`${label} [${model}] failed with HTTP ${res.status} after ${attempt + 1} attempt(s); advancing to next fallback.`);
          break;
        }

        const data = await res.json();
        return await parseData(data, model);
      } catch (err) {
        lastErr = err;
        const msg = String(err?.message || err);
        if (err?.status === 404 || err?.status === 400 || err?.status === 401 || err?.status === 403 || msg.includes('HTTP 404') || msg.includes('HTTP 400')) {
          break;
        }
        if (attempt < maxRetries) {
          const waitMs = computeJitteredRetryWait(delays[attempt]);
          console.warn(`${label} [${model}] attempt ${attempt + 1}/${maxRetries + 1} failed (${msg.slice(0, 160)}); retrying in ${waitMs}ms.`);
          await sleep(waitMs);
        } else {
          console.warn(`${label} [${model}] failed after ${maxRetries + 1} attempts (${msg.slice(0, 140)}); advancing to next fallback.`);
        }
      }
    }
  }

  const finalErr = lastErr || new Error(`${label} failed across all configured Gemini models.`);
  throw finalErr;
}

/**
 * Emergency Cloudflare Workers AI JSON fallback when all Gemini models are unavailable.
 */
export async function callCloudflareWorkersAiJson({
  cfAccountId,
  cfApiToken,
  prompt,
  label = 'Cloudflare Text AI',
  models = CLOUDFLARE_TEXT_FALLBACK_MODELS,
  fetchFn = fetch,
}) {
  let lastErr = null;
  for (const cfModel of models) {
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${cfAccountId}/ai/run/${cfModel}`;
    try {
      const res = await fetchWithRetry(
        endpoint,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfApiToken}`,
            'Content-Type': 'application/json',
          },
          timeoutMs: 45000,
          fetchFn,
          body: JSON.stringify({
            messages: [
              {
                role: 'system',
                content: 'You are a strict JSON generator. Return ONLY valid JSON matching the requested schema (either a JSON array or a JSON object). Output nothing else—no markdown code fences and no commentary.',
              },
              {
                role: 'user',
                content: prompt,
              },
            ],
            max_tokens: 4096,
          }),
        },
        `${label} [CF ${cfModel}]`,
        2,
      );

      const data = await res.json();
      if (data?.success === false) {
        throw new Error(`${label} [CF ${cfModel}] API error: ${JSON.stringify(data.errors || data).slice(0, 220)}`);
      }
      const rawCandidate =
        data?.result?.response ??
        data?.result?.choices?.[0]?.message?.content ??
        data?.choices?.[0]?.message?.content ??
        data?.response;

      let parsed = null;
      if (rawCandidate && typeof rawCandidate === 'object') {
        parsed = rawCandidate;
      } else if (typeof rawCandidate === 'string' && rawCandidate.trim()) {
        try {
          parsed = JSON.parse(stripJsonFences(rawCandidate));
        } catch {
          parsed = extractJsonFromGroundedText(rawCandidate);
        }
      }

      if (!parsed || typeof parsed !== 'object') {
        throw new Error(`${label} [CF ${cfModel}] returned non-JSON response.`);
      }

      console.warn(`${label}: Gemini models unavailable; succeeded via Cloudflare Workers AI fallback (${cfModel}).`);
      return { model: `cloudflare:${cfModel}`, parsed };
    } catch (err) {
      lastErr = err;
      console.warn(`${label} Cloudflare fallback [${cfModel}] failed (${String(err?.message || err).slice(0, 140)}).`);
    }
  }
  throw lastErr || new Error(`${label} failed across all Cloudflare Workers AI fallback models.`);
}

/**
 * Calls Gemini with Google Search grounding enabled and NO responseMimeType,
 * extracting structured JSON safely from the grounded text response.
 */
export async function callGeminiGrounded({
  geminiKey,
  prompt,
  label = 'Gemini Search',
  models,
  fetchFn = fetch,
  retryDelaysMs = GEMINI_RETRY_DELAYS_MS,
}) {
  if (!geminiKey) {
    return { model: null, parsed: null, rawText: '', error: new Error(`${label} missing GEMINI_API_KEY`) };
  }
  try {
    return await executeGeminiModelChain({
      geminiKey,
      models,
      label,
      fetchFn,
      retryDelaysMs,
      buildBody: () => ({
        contents: [{ parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }],
      }),
      parseData: (data, model) => {
        const rawText = extractGeminiCandidateText(data);
        const extracted = extractJsonFromGroundedText(rawText);
        if (extracted && typeof extracted === 'object') {
          console.log(`${label} succeeded with "${model}" (Google Search grounding).`);
          return { model, parsed: extracted, rawText };
        }
        throw new Error(`${label} [${model}] returned non-JSON text.`);
      },
    });
  } catch (err) {
    return { model: null, parsed: null, rawText: '', error: err };
  }
}

/**
 * Calls Gemini expecting a JSON payload (responseMimeType: application/json) with model fallback,
 * 404 immediate skip, 503/429 jittered backoff (3s, 7s), and Cloudflare Workers AI emergency fallback.
 */
export async function callGeminiJson({
  geminiKey,
  prompt,
  label = 'Gemini JSON',
  models,
  cfAccountId = (process.env.CF_ACCOUNT_ID || '').trim(),
  cfApiToken = (process.env.CF_API_TOKEN || '').trim(),
  fetchFn = fetch,
  retryDelaysMs = GEMINI_RETRY_DELAYS_MS,
}) {
  let geminiErr = null;
  if (geminiKey) {
    try {
      return await executeGeminiModelChain({
        geminiKey,
        models,
        label,
        fetchFn,
        retryDelaysMs,
        buildBody: () => ({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
          },
        }),
        parseData: (data, model) => {
          const rawText = extractGeminiCandidateText(data);
          if (!rawText) throw new Error(`${label} [${model}] returned empty candidate text.`);
          let parsed = null;
          try {
            parsed = JSON.parse(stripJsonFences(rawText));
          } catch {
            parsed = extractJsonFromGroundedText(rawText);
          }
          if (!parsed || typeof parsed !== 'object') {
            throw new Error(`${label} [${model}] returned invalid JSON.`);
          }
          return { model, parsed };
        },
      });
    } catch (err) {
      geminiErr = err;
    }
  } else {
    geminiErr = new Error(`${label} missing GEMINI_API_KEY.`);
  }

  if (cfAccountId && cfApiToken) {
    try {
      return await callCloudflareWorkersAiJson({
        cfAccountId,
        cfApiToken,
        prompt,
        label,
        fetchFn,
      });
    } catch (cfErr) {
      throw new Error(
        `${label} failed across all Gemini models (${geminiErr?.message || 'unknown'}) and Cloudflare Workers AI fallback (${cfErr?.message || 'unknown'}).`,
      );
    }
  }

  throw geminiErr || new Error(`${label} failed across all configured models.`);
}

let cachedFfmpegAvailable = null;
export async function hasFfmpeg() {
  if (cachedFfmpegAvailable !== null) return cachedFfmpegAvailable;
  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 45000 });
    cachedFfmpegAvailable = true;
  } catch {
    cachedFfmpegAvailable = false;
  }
  return cachedFfmpegAvailable;
}

export async function normalizeToJpgBuffer(rawBuf, outJpgPath) {
  const isJpeg = rawBuf.length >= 3 && rawBuf[0] === 0xff && rawBuf[1] === 0xd8 && rawBuf[2] === 0xff;
  if (isJpeg) {
    await fs.writeFile(outJpgPath, rawBuf);
    return;
  }
  const tmpPath = `${outJpgPath}.tmp_${crypto.randomBytes(4).toString('hex')}`;
  await fs.writeFile(tmpPath, rawBuf);
  try {
    await execFileAsync('ffmpeg', ['-y', '-i', tmpPath, '-q:v', '2', outJpgPath], { timeout: 45000 });
  } finally {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
  }
}

/**
 * Verifies a saved image file exists on disk and exceeds 5 KB (5120 bytes).
 */
export async function verifySavedImage(localPath) {
  if (!localPath || typeof localPath !== 'string') return false;
  try {
    const st = await fs.stat(localPath);
    return st.isFile() && st.size > MIN_VERIFIED_IMAGE_BYTES;
  } catch {
    return false;
  }
}

/**
 * Resolves a CDN URL or relative `media/...` path to a safe local file path inside `<repoRoot>/media/`.
 */
export function resolveLocalMediaPath(repoRoot, urlOrPath) {
  if (typeof urlOrPath !== 'string' || !urlOrPath.trim()) return null;
  let rel = urlOrPath.trim();
  if (rel.startsWith(CDN_BASE)) {
    rel = rel.slice(CDN_BASE.length);
  } else if (rel.startsWith(RAW_REPO_BASE)) {
    rel = rel.slice(RAW_REPO_BASE.length);
  } else if (/^https?:\/\//i.test(rel)) {
    return null;
  }
  rel = rel.replaceAll('\\', '/').replace(/^\/+/, '').split('?')[0].split('#')[0];
  if (!rel.startsWith('media/')) return null;

  const mediaRoot = path.resolve(repoRoot, 'media');
  const resolved = path.resolve(repoRoot, rel);
  const relativeFromMedia = path.relative(mediaRoot, resolved);
  if (!relativeFromMedia || relativeFromMedia.startsWith('..') || path.isAbsolute(relativeFromMedia)) {
    return null;
  }
  return resolved;
}

/**
 * Verifies that a media URL points to a local `media/...` file on disk that passes `verifySavedImage`.
 */
export async function isExistingMediaUrlValid(repoRoot, urlOrPath) {
  const localPath = resolveLocalMediaPath(repoRoot, urlOrPath);
  if (!localPath) return false;
  return verifySavedImage(localPath);
}

function buildFluxFallbackPrompt(prompt, attempt, explicitFallback = '') {
  if (attempt === 0) return String(prompt || '').trim();
  if (attempt === 1 && typeof explicitFallback === 'string' && explicitFallback.trim().length >= 12) {
    return explicitFallback.trim();
  }
  const stripped = String(prompt || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\bstrictly\s+no\s+text[^.]*\.?/gi, ' ')
    .replace(/\bno\s+(text|letters|words|numbers|speech bubbles|captions|calligraphy|logos|watermark|faces)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const words = stripped.split(/[,\s]+/).filter(Boolean);
  if (attempt === 1) {
    const core = words.slice(0, 20).join(' ');
    return `${core || 'Atmospheric serene landscape'}, rich lighting, clean composition, no text, no letters, no watermark.`;
  }
  const minimal = words.slice(0, 10).join(' ');
  return `${minimal || 'Serene dark sky dusk landscape'}, simple artistic digital painting, no text, no watermark.`;
}

/**
 * Generates a single bespoke Cloudflare Flux (@cf/black-forest-labs/flux-1-schnell) JPEG image,
 * retrying up to 2 times with simpler fallback prompts if Flux fails or returns an invalid/tiny image.
 */
export async function generateFluxImage({
  cfAccountId,
  cfApiToken,
  prompt,
  fallbackPrompt = '',
  outJpgPath,
  label = 'Cloudflare Flux',
  repoRoot = process.cwd(),
  fetchFn = fetch,
  retryDelayMs = 800,
}) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${cfAccountId}/ai/run/@cf/black-forest-labs/flux-1-schnell`;
  const maxAttempts = 3; // initial attempt + up to 2 fallback retries
  let lastErr = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const attemptPrompt = buildFluxFallbackPrompt(prompt, attempt, fallbackPrompt);
    try {
      const res = await fetchWithRetry(
        url,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfApiToken}`,
            'Content-Type': 'application/json',
          },
          timeoutMs: 45000,
          fetchFn,
          body: JSON.stringify({
            prompt: attemptPrompt,
            steps: 4,
          }),
        },
        `${label} [try ${attempt + 1}/${maxAttempts}]`,
        2,
      );

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const rawBuf = Buffer.from(await res.arrayBuffer());

      let imageBuffer;
      if (contentType.includes('application/json') || (rawBuf.length > 0 && rawBuf[0] === 0x7b)) {
        const parsed = JSON.parse(rawBuf.toString('utf8'));
        if (parsed?.success === false) {
          throw new Error(`${label} failed: ${JSON.stringify(parsed.errors || parsed)}`);
        }
        const rawB64 = parsed?.result?.image ?? parsed?.image;
        if (typeof rawB64 !== 'string' || !rawB64.trim()) {
          throw new Error(`${label} returned empty JSON image payload.`);
        }
        const cleanB64 = rawB64.replace(/^data:image\/[a-z0-9+.-]+;base64,/i, '').trim();
        imageBuffer = Buffer.from(cleanB64, 'base64');
      } else {
        imageBuffer = rawBuf;
      }

      if (!imageBuffer || imageBuffer.length <= MIN_VERIFIED_IMAGE_BYTES) {
        throw new Error(`${label} returned invalid/tiny image (${imageBuffer?.length || 0} bytes).`);
      }

      await fs.mkdir(path.dirname(outJpgPath), { recursive: true });
      await normalizeToJpgBuffer(imageBuffer, outJpgPath);
      if (!(await verifySavedImage(outJpgPath))) {
        await fs.rm(outJpgPath, { force: true }).catch(() => {});
        throw new Error(`${label} saved image failed > ${MIN_VERIFIED_IMAGE_BYTES} bytes verification.`);
      }

      const stat = await fs.stat(outJpgPath);
      console.log(`Generated artwork ${path.relative(repoRoot, outJpgPath)} (${Math.round(stat.size / 1024)} KB)`);
      return outJpgPath;
    } catch (err) {
      lastErr = err;
      await fs.rm(outJpgPath, { force: true }).catch(() => {});
      if (attempt < maxAttempts - 1) {
        console.warn(`${label} attempt ${attempt + 1}/${maxAttempts} failed (${err.message}); retrying with simpler fallback prompt.`);
        if (retryDelayMs > 0) await sleep(retryDelayMs * (attempt + 1));
      }
    }
  }

  throw lastErr || new Error(`${label} failed after ${maxAttempts} attempts.`);
}

function deterministicShuffle(items, seedText) {
  const arr = [...items];
  const digest = crypto.createHash('sha256').update(seedText).digest();
  for (let i = arr.length - 1; i > 0; i--) {
    const byteA = digest[(i * 2) % digest.length];
    const byteB = digest[(i * 2 + 1) % digest.length];
    const j = ((byteA << 8) | byteB) % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Scans a real `audio/<pillar>/` directory for valid non-synthetic `.mp3` tracks.
 * Explicitly excludes legacy `_bed.mp3` sine-wave artifacts and empty files.
 */
export async function scanRealAudioFolder(repoRoot, pillarFolderRel) {
  const rootDir = path.join(repoRoot, pillarFolderRel);
  const found = [];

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
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (!lower.endsWith('.mp3') || lower.endsWith('_bed.mp3') || entry.name.startsWith('.')) {
          continue;
        }
        try {
          const st = await fs.stat(fullPath);
          if (st.size < 1024) continue;
          const relPath = path.relative(repoRoot, fullPath).replaceAll('\\', '/');
          found.push({
            localPath: fullPath,
            relPath,
            url: `${CDN_BASE}${relPath}`,
            baseName: path.basename(fullPath, path.extname(fullPath)),
          });
        } catch {
          // skip unreadable file
        }
      }
    }
  }

  await walk(rootDir);
  return found.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

function formatDurationLabel(durationSec = 15) {
  const total = Math.max(1, Math.round(Number(durationSec) || 15));
  const mins = Math.floor(total / 60);
  const secs = String(total % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

async function getNextDailyAudioIndex(dailyDir, mood) {
  let entries;
  try {
    entries = await fs.readdir(dailyDir, { withFileTypes: true });
  } catch {
    return 1;
  }
  const rx = new RegExp(`^audio_${mood}_(\\d+)\\.mp3$`, 'i');
  let maxIdx = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const m = entry.name.match(rx);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxIdx) maxIdx = n;
    }
  }
  return maxIdx + 1;
}

/**
 * Creates a category-locked real `.mp3` rotator.
 * Supports manual files in `audio/<mood>/*.mp3` AND auto-fetches unlimited CC0 Public Domain
 * clips via `fetchFreshMusicClip` into `media/daily/<dateKey>/audio_<mood>_<idx>.mp3`
 * whenever `options.autoFetch` is enabled and a mood folder is empty or needs more tracks.
 */
export async function createRealAudioRotator(repoRoot, seedKey = 'default', options = {}) {
  const {
    autoFetch = false,
    dateKey = getIstDateInfo().dateStr,
    moodCounts = null,
    durationSec = 15,
    fetchMusicFn = fetchFreshMusicClip,
    loadHistoryFn = loadUsedAudioHistory,
    saveHistoryFn = saveUsedAudioHistory,
    checkFfmpeg = true,
  } = options || {};

  const pools = {};
  const cursors = {};

  for (const [pillarKey, relDir] of Object.entries(AUDIO_PILLAR_DIRS)) {
    const rawTracks = (await scanRealAudioFolder(repoRoot, relDir)).map((t) => ({
      ...t,
      title: t.baseName.replace(/[_-]+/g, ' ').trim(),
      mood: pillarKey,
      license: 'local',
      origin: 'local',
      durationSec: 30,
      isDailyFetched: false,
    }));
    pools[pillarKey] = rawTracks;
    cursors[pillarKey] = 0;
  }

  if (autoFetch) {
    const ffmpegReady = checkFfmpeg ? await hasFfmpeg() : true;
    if (!ffmpegReady) {
      console.warn('Skipping automatic CC0 audio fetch: ffmpeg/ffprobe is not installed in PATH.');
    } else {
      const usedAudioSet = options.usedAudioSet instanceof Set
        ? options.usedAudioSet
        : await loadHistoryFn(repoRoot);
      const dailyDir = path.join(repoRoot, 'media', 'daily', dateKey);
      await fs.mkdir(dailyDir, { recursive: true });

      const targetCounts =
        moodCounts && typeof moodCounts === 'object'
          ? Object.entries(moodCounts)
          : Object.keys(AUDIO_PILLAR_DIRS).map((k) => [k, 1]);

      const maxPerMood = Math.max(1, Math.min(12, Number(options.maxFetchPerMood) || 3));
      const fetchJobs = [];
      for (const [pillarKey, requestedCount] of targetCounts) {
        if (!AUDIO_PILLAR_DIRS[pillarKey]) continue;
        const neededTotal = Math.min(maxPerMood, Math.max(0, Number(requestedCount) || 0));
        const existingCount = (pools[pillarKey] || []).length;
        const toFetch = Math.max(0, neededTotal - existingCount);
        if (toFetch === 0) continue;

        let nextIdx = await getNextDailyAudioIndex(dailyDir, pillarKey);
        for (let i = 0; i < toFetch; i++) {
          const outMp3Path = path.join(dailyDir, `audio_${pillarKey}_${nextIdx++}.mp3`);
          fetchJobs.push({ pillarKey, seqIndex: i + 1, outMp3Path });
        }
      }

      const inFlightUrls = new Set();
      let historyChanged = false;
      await runWithConcurrency(fetchJobs, 3, async (job) => {
        const { pillarKey, seqIndex, outMp3Path } = job;
        try {
          const clip = await fetchMusicFn({
            mood: pillarKey,
            outMp3Path,
            durationSec,
            usedAudioSet,
            excludedUrls: inFlightUrls,
            repoRoot,
          });
          if (clip?.localPath) {
            const relPath = path.relative(repoRoot, clip.localPath).replaceAll('\\', '/');
            const cdnUrl = clip.cdnUrl || `${CDN_BASE}${relPath}`;
            pools[pillarKey].push({
              localPath: clip.localPath,
              relPath,
              url: cdnUrl,
              baseName: path.basename(clip.localPath, path.extname(clip.localPath)),
              title: clip.title || `${pillarKey} CC0 Track`,
              mood: pillarKey,
              license: clip.license || 'cc0',
              origin: clip.origin || 'openverse',
              sourceUrl: clip.sourceUrl || null,
              durationSec: clip.durationSec || durationSec,
              isDailyFetched: true,
            });
            historyChanged = true;
            console.log(
              `Fetched CC0 audio [${pillarKey}] -> ${relPath} (${clip.origin}, ${clip.license}, "${clip.title}")`,
            );
          }
        } catch (err) {
          console.warn(`CC0 audio fetch skipped for mood "${pillarKey}" #${seqIndex}: ${err.message}`);
        }
      });

      if (historyChanged) {
        await saveHistoryFn(usedAudioSet, repoRoot);
      }
    }
  }

  for (const pillarKey of Object.keys(AUDIO_PILLAR_DIRS)) {
    pools[pillarKey] = deterministicShuffle(pools[pillarKey] || [], `${seedKey}:${pillarKey}`);
  }

  let globalLastUrl = null;
  const pillarLastUrl = {};

  function nextTrack(pillarKey, fallbackPillarKey = null) {
    let activeKey = pillarKey;
    let pool = pools[pillarKey] || [];
    if (pool.length === 0 && fallbackPillarKey && (pools[fallbackPillarKey] || []).length > 0) {
      activeKey = fallbackPillarKey;
      pool = pools[fallbackPillarKey];
    }
    if (pool.length === 0) return null;

    if (pool.length === 1) {
      const only = pool[0];
      globalLastUrl = only.url;
      pillarLastUrl[activeKey] = only.url;
      return only;
    }

    let idx = cursors[activeKey] % pool.length;
    let found = false;
    for (let tries = 0; tries < pool.length; tries++) {
      const candidate = pool[(idx + tries) % pool.length];
      if (candidate.url !== globalLastUrl && candidate.url !== pillarLastUrl[activeKey]) {
        idx = (idx + tries) % pool.length;
        found = true;
        break;
      }
    }
    if (!found) {
      for (let tries = 0; tries < pool.length; tries++) {
        const candidate = pool[(idx + tries) % pool.length];
        if (candidate.url !== globalLastUrl) {
          idx = (idx + tries) % pool.length;
          break;
        }
      }
    }

    const chosen = pool[idx];
    cursors[activeKey] = (idx + 1) % pool.length;
    globalLastUrl = chosen.url;
    pillarLastUrl[activeKey] = chosen.url;
    return chosen;
  }

  function nextTrackUrl(pillarKey, fallbackPillarKey = null) {
    return nextTrack(pillarKey, fallbackPillarKey)?.url || null;
  }

  function listCatalogTracks(filterPillars = null) {
    const allowed = Array.isArray(filterPillars) ? new Set(filterPillars) : null;
    const catalog = [];
    for (const [pillarKey, pool] of Object.entries(pools)) {
      if (allowed && !allowed.has(pillarKey)) continue;
      const meta = AUDIO_CATALOG_META[pillarKey] || { category: 'all', titlePrefix: 'Dinora Audio' };
      for (const track of pool) {
        const cleanTitle = (track.title || track.baseName || '').replace(/[_-]+/g, ' ').trim();
        const originLabel =
          track.origin === 'openverse'
            ? 'Openverse CC0'
            : track.origin === 'soundsafari'
            ? 'SoundSafari CC0'
            : `Real ${pillarKey} instrumental`;
        catalog.push({
          id: `real_${pillarKey}_${track.relPath.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}`,
          pillar: pillarKey,
          mood: pillarKey,
          category: meta.category,
          title: `${meta.titlePrefix} · ${cleanTitle}`,
          subtitle: `${originLabel} · ${String(track.license || 'cc0').toUpperCase()}`,
          audioUrl: track.url,
          url: track.url,
          languageCode: 'hi',
          durationLabel: formatDurationLabel(track.durationSec || 15),
          license: track.license || 'cc0',
          origin: track.origin || 'local',
          isProcedural: false,
        });
      }
    }
    return catalog;
  }

  function summaryCounts() {
    const counts = {};
    for (const [k, pool] of Object.entries(pools)) {
      counts[k] = pool.length;
    }
    return counts;
  }

  return {
    nextTrack,
    nextTrackUrl,
    listCatalogTracks,
    summaryCounts,
  };
}

/**
 * Renders a fast 720x1280 24fps 9:16 ambient motion MP4 ONLY when a real `.mp3` track and FFmpeg exist.
 * Never generates synthetic audio.
 */
export async function renderRealAudioVideoMp4({
  jpgPath,
  mp3LocalPath,
  outMp4Path,
  durationSec = 8,
}) {
  if (!mp3LocalPath || !(await hasFfmpeg())) return false;
  await fs.mkdir(path.dirname(outMp4Path), { recursive: true });
  const rawDur = Number(durationSec);
  const clampedDurationSec = Math.min(10, Math.max(8, Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 8));
  const fps = 24;
  const frames = Math.round(clampedDurationSec * fps);
  const vf = [
    'scale=864:1536:force_original_aspect_ratio=increase',
    'crop=864:1536',
    `zoompan=z='min(zoom+0.00055,1.08)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=720x1280:fps=${fps}`,
    'fade=t=in:st=0:d=0.5',
    `fade=t=out:st=${(clampedDurationSec - 0.6).toFixed(2)}:d=0.6`,
    'format=yuv420p',
  ].join(',');
  const af = `volume=0.88,afade=t=in:st=0:d=0.4,afade=t=out:st=${(clampedDurationSec - 0.8).toFixed(2)}:d=0.8`;

  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-i',
      jpgPath,
      '-stream_loop',
      '-1',
      '-i',
      mp3LocalPath,
      '-vf',
      vf,
      '-af',
      af,
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '24',
      '-threads',
      '2',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-t',
      clampedDurationSec.toFixed(2),
      '-shortest',
      '-movflags',
      '+faststart',
      outMp4Path,
    ],
    { timeout: 45000 },
  );
  return true;
}

/**
 * Prunes `media/<subDir>/<YYYY-MM-DD>/` directories strictly older than `retentionDays`.
 */
export async function pruneOldMediaDates(repoRoot, subDir, todayIst, retentionDays) {
  const baseDir = path.join(repoRoot, 'media', subDir);
  const prunedDates = new Set();
  let entries;
  try {
    entries = await fs.readdir(baseDir, { withFileTypes: true });
  } catch {
    return prunedDates;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(entry.name)) continue;
    const ageDays = diffDays(entry.name, todayIst);
    if (ageDays > retentionDays) {
      await fs.rm(path.join(baseDir, entry.name), { recursive: true, force: true });
      prunedDates.add(entry.name);
      console.log(`Pruned expired media folder: media/${subDir}/${entry.name} (${ageDays} days old)`);
    }
  }
  return prunedDates;
}

/**
 * Updates `feeds/index.json` and root `index.json` cleanly while preserving sibling feed buckets.
 */
export async function syncSuperAppManifest({ repoRoot, nowIso, bucketUpdates = {} }) {
  const feedsIndexPath = path.join(repoRoot, 'feeds', 'index.json');
  const rootIndexPath = path.join(repoRoot, 'index.json');
  const existing = await readJsonSafe(feedsIndexPath, { version: 1, buckets: {} });
  const mergedBuckets = { ...(existing?.buckets || {}) };

  for (const [bucketId, meta] of Object.entries(bucketUpdates)) {
    mergedBuckets[bucketId] = {
      ...(mergedBuckets[bucketId] || {}),
      ...meta,
    };
  }

  // Ensure poetry_shayari and memes_jokes entries exist in manifest with non-quote regions
  // so Dinora's quote CategoryBucketResolver doesn't mix them into quotes For You,
  // while exposing clean discovery URLs for World 2 (Poetry) and World 3 (Memes).
  if (!mergedBuckets.poetry_shayari) {
    const poetryDoc = await readJsonSafe(path.join(repoRoot, 'feeds', 'poetry_shayari.json'), { items: [] });
    mergedBuckets.poetry_shayari = {
      path: 'feeds/poetry_shayari.json',
      url: `${CDN_BASE}feeds/poetry_shayari.json`,
      region: 'world_poetry',
      category: 'poetry_shayari',
      count: Array.isArray(poetryDoc?.items) ? poetryDoc.items.length : 0,
      updatedAt: poetryDoc?.updatedAt || nowIso,
    };
  }
  if (!mergedBuckets.memes_jokes) {
    const memesDoc = await readJsonSafe(path.join(repoRoot, 'feeds', 'memes_jokes.json'), { items: [] });
    mergedBuckets.memes_jokes = {
      path: 'feeds/memes_jokes.json',
      url: `${CDN_BASE}feeds/memes_jokes.json`,
      region: 'world_memes',
      category: 'memes_jokes',
      count: Array.isArray(memesDoc?.items) ? memesDoc.items.length : 0,
      updatedAt: memesDoc?.updatedAt || nowIso,
    };
  }

  let totalQuotes = 0;
  for (const [id, b] of Object.entries(mergedBuckets)) {
    if (id === 'poetry_shayari' || id === 'memes_jokes') continue;
    totalQuotes += Number(b?.count || 0);
  }

  const mainDoc = await readJsonSafe(path.join(repoRoot, 'dinora_feed_v1.json'), { quotes: [] });
  const worlds = {
    quotes: {
      id: 'quotes',
      path: 'dinora_feed_v1.json',
      url: `${CDN_BASE}dinora_feed_v1.json`,
      count: Array.isArray(mainDoc?.quotes) ? mainDoc.quotes.length : 0,
      updatedAt: mainDoc?.updatedAt || nowIso,
    },
    poetry: {
      id: 'poetry_shayari',
      path: 'feeds/poetry_shayari.json',
      url: `${CDN_BASE}feeds/poetry_shayari.json`,
      count: Number(mergedBuckets.poetry_shayari?.count || 0),
      updatedAt: mergedBuckets.poetry_shayari?.updatedAt || nowIso,
    },
    memes: {
      id: 'memes_jokes',
      path: 'feeds/memes_jokes.json',
      url: `${CDN_BASE}feeds/memes_jokes.json`,
      count: Number(mergedBuckets.memes_jokes?.count || 0),
      updatedAt: mergedBuckets.memes_jokes?.updatedAt || nowIso,
    },
  };

  const feedsIndexPayload = {
    version: existing?.version || 1,
    updatedAt: nowIso,
    totalQuotes,
    worlds,
    buckets: mergedBuckets,
  };
  await writeJsonPretty(feedsIndexPath, feedsIndexPayload);

  const rootManifestPayload = {
    version: 2,
    updatedAt: nowIso,
    cdnBase: CDN_BASE,
    worlds,
    feeds: {
      mainQuotes: `${CDN_BASE}dinora_feed_v1.json`,
      quotesIndex: `${CDN_BASE}feeds/index.json`,
      poetryShayari: `${CDN_BASE}feeds/poetry_shayari.json`,
      memesJokes: `${CDN_BASE}feeds/memes_jokes.json`,
      indiaVideos: `${CDN_BASE}feeds/india_videos.json`,
      globalEn: `${CDN_BASE}feeds/global_en.json`,
    },
  };
  await writeJsonPretty(rootIndexPath, rootManifestPayload);

  return ['feeds/index.json', 'index.json'];
}

export async function purgeJsdelivr(paths) {
  const unique = [...new Set(paths.filter(Boolean))];
  await Promise.all(
    unique.map((p) => fetch(`${PURGE_BASE}${p}`, { signal: AbortSignal.timeout(10000) }).catch(() => {})),
  );
}
