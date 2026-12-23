import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { hasDebugTimestampNoise } from './lang_guard.mjs';

export const CDN_BASE = 'https://cdn.jsdelivr.net/gh/aaasshhuuu/dinora-content@main/';
export const PURGE_BASE = 'https://purge.jsdelivr.net/gh/aaasshhuuu/dinora-content@main/';

export const FALLBACK_GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.6-flash',
  'gemini-3.8-flash',
];
export const GEMINI_RETRY_DELAYS_MS = [1500];
export const DEFAULT_LLM_TIMEOUT_MS = 25000;
export const DEFAULT_LLM_CONCURRENCY = 3;
export const DEFAULT_LLM_STAGGER_MS = 400;
export const DEFAULT_FLUX_TIMEOUT_MS = 25000;
export const DEFAULT_FLUX_CONCURRENCY = 4;
export const DEFAULT_MAX_FACTORY_MINUTES = 8;
export const BUDGET_STOP_LOG = '[budget] soft time cap reached — saving generated items cleanly';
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

export function resolveFactoryDeadlineMs(env = process.env, defaultMaxMinutes = DEFAULT_MAX_FACTORY_MINUTES) {
  const now = Date.now();
  const candidates = [];

  const rawMaxMin = env?.MAX_FACTORY_MINUTES;
  const hasExplicitMax = rawMaxMin !== undefined && rawMaxMin !== null && String(rawMaxMin).trim() !== '';
  const maxMin = hasExplicitMax ? Number(rawMaxMin) : defaultMaxMinutes;
  if (Number.isFinite(maxMin) && maxMin >= 0) {
    candidates.push(now + maxMin * 60 * 1000);
  }

  const rawWaveDeadline = env?.WAVE_DEADLINE_MS;
  if (rawWaveDeadline !== undefined && rawWaveDeadline !== null && String(rawWaveDeadline).trim() !== '') {
    const waveMs = Number(rawWaveDeadline);
    if (Number.isFinite(waveMs) && waveMs > 0) {
      candidates.push(waveMs);
    }
  } else if (!hasExplicitMax && env?.WAVE_SOFT_BUDGET_MIN !== undefined && String(env.WAVE_SOFT_BUDGET_MIN).trim() !== '') {
    const softMin = Number(env.WAVE_SOFT_BUDGET_MIN);
    if (Number.isFinite(softMin) && softMin >= 0) {
      candidates.push(now + softMin * 60 * 1000);
    }
  }

  if (candidates.length === 0) return now + defaultMaxMinutes * 60 * 1000;
  return Math.min(...candidates);
}

export function createBudgetGuard(env = process.env, defaultMaxMinutes = DEFAULT_MAX_FACTORY_MINUTES) {
  const deadlineMs = resolveFactoryDeadlineMs(env, defaultMaxMinutes);
  let logged = false;
  return {
    deadlineMs,
    isExpired() {
      return Date.now() >= deadlineMs;
    },
    logStopOnce() {
      if (!logged) {
        logged = true;
        console.log(BUDGET_STOP_LOG);
      }
    },
  };
}

/**
 * Runs async `fn(item, index)` across `items` with bounded concurrency while preserving output order.
 * Optionally enforces a `staggerMs` minimum gap between consecutive task dispatches
 * and stops dispatching new tasks once `deadlineMs` is reached.
 */
export async function runWithConcurrency(items, limit, fn, options = {}) {
  const list = Array.isArray(items) ? items : Array.from(items || []);
  if (list.length === 0) return [];
  const staggerMs = Math.max(0, Number(options?.staggerMs) || 0);
  const rawDeadline = options?.deadlineMs;
  const deadlineMs =
    rawDeadline !== undefined && rawDeadline !== null && Number.isFinite(Number(rawDeadline))
      ? Number(rawDeadline)
      : Infinity;
  const onBudgetReached = typeof options?.onBudgetReached === 'function' ? options.onBudgetReached : null;
  const concurrency = Math.max(1, Math.min(Math.floor(Number(limit) || 1), list.length));
  const results = new Array(list.length);
  let nextIndex = 0;
  let lastDispatchAt = 0;
  let gateChain = Promise.resolve();
  let budgetStopped = false;

  function triggerBudgetStop() {
    if (!budgetStopped) {
      budgetStopped = true;
      if (onBudgetReached) onBudgetReached();
    }
  }

  async function waitStaggerTurn() {
    if (staggerMs <= 0) {
      if (budgetStopped || Date.now() >= deadlineMs) {
        triggerBudgetStop();
        return false;
      }
      return true;
    }
    const prev = gateChain;
    let release;
    gateChain = new Promise((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      if (budgetStopped || Date.now() >= deadlineMs) {
        triggerBudgetStop();
        return false;
      }
      if (lastDispatchAt > 0) {
        const waitMs = lastDispatchAt + staggerMs - Date.now();
        if (waitMs > 0) {
          const remainingBudgetMs = Number.isFinite(deadlineMs) ? Math.max(0, deadlineMs - Date.now()) : waitMs;
          await sleep(Math.min(waitMs, remainingBudgetMs));
        }
      }
      if (Date.now() >= deadlineMs) {
        triggerBudgetStop();
        return false;
      }
      lastDispatchAt = Date.now();
      return true;
    } finally {
      release();
    }
  }

  async function worker() {
    while (true) {
      if (budgetStopped || Date.now() >= deadlineMs) {
        triggerBudgetStop();
        break;
      }
      const idx = nextIndex++;
      if (idx >= list.length) break;
      const canRun = await waitStaggerTurn();
      if (!canRun) break;
      if (Date.now() >= deadlineMs) {
        triggerBudgetStop();
        break;
      }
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
 * Returns Asia/Kolkata date metadata.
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
  if (!clean || hasDebugTimestampNoise(clean)) return false;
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

function isTimeoutOrAbortError(err) {
  const name = String(err?.name || '');
  const msg = String(err?.message || '').toLowerCase();
  return name === 'TimeoutError' || name === 'AbortError' || msg.includes('timed out') || msg.includes('aborted');
}

export async function fetchWithRetry(url, options = {}, label, maxAttempts = 4) {
  const {
    timeoutMs = DEFAULT_LLM_TIMEOUT_MS,
    fetchFn = fetch,
    retryOnTimeout = true,
    baseRetryDelayMs = 2000,
    deadlineMs = Infinity,
    ...fetchOptions
  } = options || {};
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const signal = fetchOptions.signal || AbortSignal.timeout(timeoutMs);
      const res = await fetchFn(url, { ...fetchOptions, signal });
      if (res.ok) return res;

      const errBody = await res.text().catch(() => '');
      lastErr = new Error(`${label} HTTP ${res.status}: ${errBody.slice(0, 260)}`);
      lastErr.status = res.status;
      if (!isRetryableStatus(res.status) || attempt === maxAttempts) {
        throw lastErr;
      }
      if (Number.isFinite(deadlineMs) && Date.now() >= deadlineMs) {
        throw lastErr;
      }

      const retryAfterSec = Number(res.headers.get('retry-after'));
      const waitMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(retryAfterSec * 1000, 5000)
          : baseRetryDelayMs * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 400);
      console.warn(`${label} returned ${res.status}; retrying in ${waitMs}ms (attempt ${attempt}/${maxAttempts})`);
      await sleep(waitMs);
    } catch (err) {
      lastErr = err;
      const timedOut = isTimeoutOrAbortError(err);
      if (
        attempt === maxAttempts ||
        (!retryOnTimeout && timedOut) ||
        (Number.isFinite(deadlineMs) && Date.now() >= deadlineMs) ||
        err.message?.includes('HTTP 400') ||
        err.message?.includes('HTTP 401') ||
        err.message?.includes('HTTP 403') ||
        err.message?.includes('HTTP 404')
      ) {
        throw err;
      }
      const waitMs = baseRetryDelayMs * Math.pow(2, attempt - 1);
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
              'User-Agent': 'DinoraContentFactory/3.0 (https://github.com/aaasshhuuu/dinora-content)',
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
  timeoutMs = DEFAULT_LLM_TIMEOUT_MS,
  retryDelaysMs = GEMINI_RETRY_DELAYS_MS,
  deadlineMs = Infinity,
}) {
  const modelList = sanitizeGeminiModelList(models);
  const rawDelays = Array.isArray(retryDelaysMs) ? retryDelaysMs : GEMINI_RETRY_DELAYS_MS;
  // Cap retries per single model to at most 1 retry before advancing to the next model in rotation.
  const delays = rawDelays.slice(0, 1);
  const maxRetries = delays.length;
  let lastErr = null;

  for (const model of modelList) {
    if (lastErr && Number.isFinite(deadlineMs) && Date.now() >= deadlineMs) {
      break;
    }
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
          if (
            (res.status === 503 || res.status === 429 || isRetryableStatus(res.status)) &&
            attempt < maxRetries &&
            !(Number.isFinite(deadlineMs) && Date.now() >= deadlineMs)
          ) {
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
        if (isTimeoutOrAbortError(err)) {
          console.warn(`${label} [${model}] timed out after ${timeoutMs}ms; advancing immediately to next fallback.`);
          break;
        }
        if (attempt < maxRetries && !(Number.isFinite(deadlineMs) && Date.now() >= deadlineMs)) {
          const waitMs = computeJitteredRetryWait(delays[attempt]);
          console.warn(`${label} [${model}] attempt ${attempt + 1}/${maxRetries + 1} failed (${msg.slice(0, 160)}); retrying in ${waitMs}ms.`);
          await sleep(waitMs);
        } else {
          console.warn(`${label} [${model}] failed after ${attempt + 1} attempt(s) (${msg.slice(0, 140)}); advancing to next fallback.`);
          break;
        }
      }
    }
  }

  throw lastErr || new Error(`${label} failed across all configured Gemini models.`);
}

export async function callCloudflareWorkersAiJson({
  cfAccountId,
  cfApiToken,
  prompt,
  label = 'Cloudflare Text AI',
  models = CLOUDFLARE_TEXT_FALLBACK_MODELS,
  fetchFn = fetch,
  timeoutMs = DEFAULT_LLM_TIMEOUT_MS,
  retryDelaysMs = GEMINI_RETRY_DELAYS_MS,
  deadlineMs = Infinity,
}) {
  const delays = Array.isArray(retryDelaysMs) ? retryDelaysMs.slice(0, 1) : GEMINI_RETRY_DELAYS_MS.slice(0, 1);
  const maxAttempts = 1 + delays.length;
  const baseRetryDelayMs = delays.length > 0 ? Math.max(1, Number(delays[0]) || 1500) : 1500;
  let lastErr = null;
  for (const cfModel of models) {
    if (lastErr && Number.isFinite(deadlineMs) && Date.now() >= deadlineMs) {
      break;
    }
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
          timeoutMs,
          retryOnTimeout: false,
          baseRetryDelayMs,
          deadlineMs,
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
            max_tokens: 6144,
          }),
        },
        `${label} [CF ${cfModel}]`,
        maxAttempts,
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

      return { model: `cloudflare:${cfModel}`, parsed };
    } catch (err) {
      lastErr = err;
      console.warn(`${label} Cloudflare fallback [${cfModel}] failed (${String(err?.message || err).slice(0, 140)}).`);
    }
  }
  throw lastErr || new Error(`${label} failed across all Cloudflare Workers AI fallback models.`);
}

export async function callGeminiGrounded({
  geminiKey,
  prompt,
  label = 'Gemini Search',
  models,
  fetchFn = fetch,
  timeoutMs = DEFAULT_LLM_TIMEOUT_MS,
  retryDelaysMs = GEMINI_RETRY_DELAYS_MS,
  deadlineMs = Infinity,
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
      timeoutMs,
      retryDelaysMs,
      deadlineMs,
      buildBody: () => ({
        contents: [{ parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }],
      }),
      parseData: (data, model) => {
        const rawText = extractGeminiCandidateText(data);
        const extracted = extractJsonFromGroundedText(rawText);
        if (extracted && typeof extracted === 'object') {
          return { model, parsed: extracted, rawText };
        }
        throw new Error(`${label} [${model}] returned non-JSON text.`);
      },
    });
  } catch (err) {
    return { model: null, parsed: null, rawText: '', error: err };
  }
}

export async function callGeminiJson({
  geminiKey,
  prompt,
  label = 'Gemini JSON',
  models,
  cfAccountId = (process.env.CF_ACCOUNT_ID || '').trim(),
  cfApiToken = (process.env.CF_API_TOKEN || '').trim(),
  fetchFn = fetch,
  timeoutMs = DEFAULT_LLM_TIMEOUT_MS,
  retryDelaysMs = GEMINI_RETRY_DELAYS_MS,
  deadlineMs = Infinity,
}) {
  let geminiErr = null;
  if (geminiKey) {
    try {
      return await executeGeminiModelChain({
        geminiKey,
        models,
        label,
        fetchFn,
        timeoutMs,
        retryDelaysMs,
        deadlineMs,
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

  if (cfAccountId && cfApiToken && !(Number.isFinite(deadlineMs) && Date.now() >= deadlineMs)) {
    try {
      const cfRes = await callCloudflareWorkersAiJson({
        cfAccountId,
        cfApiToken,
        prompt,
        label,
        fetchFn,
        timeoutMs,
        retryDelaysMs,
        deadlineMs,
      });
      console.warn(`${label}: Gemini models unavailable; succeeded via ${cfRes.model}.`);
      return cfRes;
    } catch (cfErr) {
      throw new Error(
        `${label} failed across all Gemini models (${geminiErr?.message || 'unknown'}) and Cloudflare Workers AI fallback (${cfErr?.message || 'unknown'}).`,
      );
    }
  }

  throw geminiErr || new Error(`${label} failed across all configured models.`);
}

/**
 * Rotates chunk requests across Gemini 3.5 Flash-Lite, 3.6 Flash, 3.8 Flash,
 * and Cloudflare Workers AI Llama 3.3 to stay well inside free-tier rate limits,
 * while always preserving fallback across the remaining models on failure.
 */
export async function callRotatingLlmJson({
  geminiKey,
  cfAccountId = (process.env.CF_ACCOUNT_ID || '').trim(),
  cfApiToken = (process.env.CF_API_TOKEN || '').trim(),
  prompt,
  label = 'Rotating LLM JSON',
  rotateIndex = 0,
  fetchFn = fetch,
  timeoutMs = DEFAULT_LLM_TIMEOUT_MS,
  retryDelaysMs = GEMINI_RETRY_DELAYS_MS,
  deadlineMs = Infinity,
}) {
  const baseModels = sanitizeGeminiModelList(resolveGeminiModels());
  const slots = [...baseModels, ...(cfAccountId && cfApiToken ? ['cloudflare'] : [])];
  const slot = slots[Math.abs(Number(rotateIndex) || 0) % slots.length];

  if (slot === 'cloudflare' && cfAccountId && cfApiToken) {
    try {
      return await callCloudflareWorkersAiJson({
        cfAccountId,
        cfApiToken,
        prompt,
        label,
        fetchFn,
        timeoutMs,
        retryDelaysMs,
        deadlineMs,
      });
    } catch (cfPrimaryErr) {
      if (!geminiKey || (Number.isFinite(deadlineMs) && Date.now() >= deadlineMs)) throw cfPrimaryErr;
      console.warn(`${label}: Cloudflare rotated slot failed (${cfPrimaryErr.message}); falling back to Gemini chain.`);
      return callGeminiJson({
        geminiKey,
        cfAccountId: '',
        cfApiToken: '',
        prompt,
        label,
        models: baseModels,
        fetchFn,
        timeoutMs,
        retryDelaysMs,
        deadlineMs,
      });
    }
  }

  const startIdx = Math.max(0, baseModels.indexOf(slot));
  const rotatedModels = [...baseModels.slice(startIdx), ...baseModels.slice(0, startIdx)];
  return callGeminiJson({
    geminiKey,
    cfAccountId,
    cfApiToken,
    prompt,
    label,
    models: rotatedModels,
    fetchFn,
    timeoutMs,
    retryDelaysMs,
    deadlineMs,
  });
}

function isSupportedImageBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length <= MIN_VERIFIED_IMAGE_BYTES) return false;
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isWebp =
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP';
  return isJpeg || isPng || isWebp;
}

export async function saveVerifiedImageBuffer(rawBuf, outPath) {
  if (!isSupportedImageBuffer(rawBuf)) {
    throw new Error(`Image buffer invalid or <= ${MIN_VERIFIED_IMAGE_BYTES} bytes.`);
  }
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, rawBuf);
}

export async function verifySavedImage(localPath) {
  if (!localPath || typeof localPath !== 'string') return false;
  try {
    const st = await fs.stat(localPath);
    return st.isFile() && st.size > MIN_VERIFIED_IMAGE_BYTES;
  } catch {
    return false;
  }
}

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

export async function isExistingMediaUrlValid(repoRoot, urlOrPath) {
  const localPath = resolveLocalMediaPath(repoRoot, urlOrPath);
  if (!localPath) return false;
  return verifySavedImage(localPath);
}

const ZERO_TEXT_SUFFIX =
  'pure clean visual scene, unobstructed center composition for overlay text, strictly no text, no letters, no words, no numbers, no typography, no watermark, no signature, no signage';

function buildFluxFallbackPrompt(prompt, attempt, explicitFallback = '') {
  if (attempt === 0) return String(prompt || '').trim();
  if (attempt === 1 && typeof explicitFallback === 'string' && explicitFallback.trim().length >= 12) {
    const fb = explicitFallback.trim();
    return fb.toLowerCase().includes('strictly no text') ? fb : `${fb}, ${ZERO_TEXT_SUFFIX}`;
  }
  const stripped = String(prompt || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\bpure clean visual scene[\s\S]*$/i, ' ')
    .replace(/\bstrictly\s+no\s+text[\s\S]*$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const words = stripped.split(/[,\s]+/).filter(Boolean);
  if (attempt === 1) {
    const core = words.slice(0, 18).join(' ');
    return `${core || 'Atmospheric serene twilight landscape'}, rich cinematic lighting, ${ZERO_TEXT_SUFFIX}`;
  }
  const minimal = words.slice(0, 10).join(' ');
  return `${minimal || 'Serene dusk horizon mist'}, simple artistic digital painting, ${ZERO_TEXT_SUFFIX}`;
}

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
  timeoutMs = DEFAULT_FLUX_TIMEOUT_MS,
  deadlineMs = Infinity,
}) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${cfAccountId}/ai/run/@cf/black-forest-labs/flux-1-schnell`;
  const maxAttempts = 3;
  let lastErr = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0 && Number.isFinite(deadlineMs) && Date.now() >= deadlineMs) {
      break;
    }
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
          timeoutMs,
          retryOnTimeout: false,
          deadlineMs,
          fetchFn,
          body: JSON.stringify({
            prompt: attemptPrompt,
            steps: 4,
          }),
        },
        `${label} [try ${attempt + 1}/${maxAttempts}]`,
        1,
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

      await saveVerifiedImageBuffer(imageBuffer, outJpgPath);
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
      if (
        err?.status === 401 ||
        err?.status === 403 ||
        err.message?.includes('HTTP 401') ||
        err.message?.includes('HTTP 403') ||
        (isTimeoutOrAbortError(err) && attempt >= 1) ||
        (Number.isFinite(deadlineMs) && Date.now() >= deadlineMs)
      ) {
        break;
      }
      if (attempt < maxAttempts - 1) {
        console.warn(`${label} attempt ${attempt + 1}/${maxAttempts} failed (${err.message}); retrying with simpler fallback prompt.`);
        if (retryDelayMs > 0) await sleep(retryDelayMs * (attempt + 1));
      }
    }
  }

  throw lastErr || new Error(`${label} failed after ${maxAttempts} attempts.`);
}

export function deterministicShuffle(items, seedText) {
  const arr = [...items];
  const digest = crypto.createHash('sha256').update(String(seedText || 'seed')).digest();
  for (let i = arr.length - 1; i > 0; i--) {
    const byteA = digest[(i * 2) % digest.length];
    const byteB = digest[(i * 2 + 1) % digest.length];
    const j = ((byteA << 8) | byteB) % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export async function purgeJsdelivr(paths) {
  const unique = [...new Set((paths || []).filter(Boolean))];
  await Promise.all(
    unique.map((p) => fetch(`${PURGE_BASE}${p}`, { signal: AbortSignal.timeout(10000) }).catch(() => {})),
  );
}
