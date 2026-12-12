import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

export const CDN_BASE = 'https://cdn.jsdelivr.net/gh/aaasshhuuu/dinora-content@main/';
export const OPENVERSE_USER_AGENT = 'DinoraContentFactory/2.0 (https://github.com/aaasshhuuu/dinora-content)';
export const SOUNDSAFARI_TREE_URL = 'https://api.github.com/repos/SoundSafari/CC0-1.0-Music/git/trees/main?recursive=1';
export const SOUNDSAFARI_RAW_BASE = 'https://raw.githubusercontent.com/SoundSafari/CC0-1.0-Music/main/';
export const USED_AUDIO_MAX_ENTRIES = 1500;

export const MOOD_QUERY_MATRIX = {
  billionaire: [
    'dark cinematic epic',
    'deep bass synth dark',
    'dramatic tension orchestral',
    'cyberpunk dark beat',
  ],
  biography: [
    'inspirational orchestral piano',
    'emotional epic strings',
    'triumphant cinematic piano',
    'uplifting documentary music',
  ],
  poetry: [
    'sad emotional piano',
    'melancholic violin solo',
    'romantic acoustic guitar soft',
    'rain lofi piano chill',
  ],
  reality: [
    'moody lofi beat',
    'lonely piano ambient',
    'soft emotional guitar',
    'deep atmospheric chill',
  ],
  bhakti: [
    'indian flute meditation',
    'peaceful sitar ambient',
    'spiritual temple meditation',
    'calm bansuri drone',
  ],
  morning: [
    'peaceful morning acoustic',
    'gentle sunrise flute',
    'calm uplifting guitar',
    'soft nature morning music',
  ],
};

const MOOD_KEYWORDS = {
  billionaire: ['dark', 'cinematic', 'epic', 'bass', 'synth', 'tension', 'orchestral', 'cyberpunk', 'noir', 'intense', 'power', 'dramatic'],
  biography: ['inspirational', 'inspir', 'orchestral', 'orchestra', 'piano', 'emotional', 'epic', 'strings', 'triumphant', 'uplifting', 'documentary', 'hero', 'hope'],
  poetry: ['sad', 'emotional', 'piano', 'melancholic', 'melancholy', 'violin', 'romantic', 'acoustic', 'guitar', 'soft', 'rain', 'lofi', 'chill', 'love', 'nostalgia', 'moon'],
  reality: ['moody', 'lofi', 'beat', 'lonely', 'piano', 'ambient', 'soft', 'emotional', 'guitar', 'deep', 'atmospheric', 'chill', 'calm', 'drift', 'night'],
  bhakti: ['indian', 'flute', 'meditation', 'meditat', 'peaceful', 'sitar', 'ambient', 'spiritual', 'temple', 'calm', 'bansuri', 'drone', 'sacred', 'zen', 'peace', 'relax'],
  morning: ['peaceful', 'morning', 'acoustic', 'gentle', 'sunrise', 'flute', 'calm', 'uplifting', 'guitar', 'soft', 'nature', 'spring', 'sun', 'bright', 'dawn', 'breeze'],
};

const ALLOWED_LICENSES = new Set(['cc0', 'pdm']);
const ALLOWED_SOUNDSAFARI_PREFIXES = ['freepd.com/', 'chosic.com/', 'pixbay.com/', 'freemusicarchive.org/'];
const CLEAN_SOUNDSAFARI_FALLBACK_PREFIXES = ['freepd.com/', 'chosic.com/'];
const AUDIO_EXT_RX = /\.(mp3|ogg|wav)(\?.*)?$/i;
const NON_MUSIC_CATEGORIES = new Set(['podcast', 'audiobook', 'sound_effect', 'news', 'pronunciation']);
const NON_MUSIC_RX = /\b(speech|talk|talking|spoken|podcast|interview|narration|narrator|audiobook|lecture|sermon|monologue|dialogue|voiceover|beep|beeps|click|clicks|explosion|explosions|scream|screaming|screams|sfx|sound\s*effects?|foley|gunshot|siren|alarm|ringtone|notification|cough|sneeze|snore|applause|footsteps|doorbell|typing|static)\b/i;

const FETCH_TIMEOUT_MS = 12000;
const MAX_AUDIO_DOWNLOAD_BYTES = 10 * 1024 * 1024;
const MAX_CLIP_ATTEMPTS_PER_SOURCE = 3;
const FFPROBE_TIMEOUT_MS = 45000;
const AUDIO_MASTER_TIMEOUT_MS = 30000;

const openversePageCache = new Map();
let openverseCooldownUntil = 0;
let cachedSoundSafariTree = null;
let soundSafariTreePromise = null;
let moodCallCounter = 0;

function isWavUrl(url) {
  return /\.wav(\?.*)?$/i.test(String(url || ''));
}

function getAudioExtRank(url) {
  const clean = String(url || '').toLowerCase();
  if (/\.mp3(\?.*)?$/.test(clean)) return 0;
  if (/\.ogg(\?.*)?$/.test(clean)) return 1;
  return 2;
}

function normalizeMood(mood) {
  const key = String(mood || '').trim().toLowerCase();
  return MOOD_QUERY_MATRIX[key] ? key : 'reality';
}

function getDailySeed(now = new Date()) {
  const istYmd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
  return Math.floor(Date.parse(`${istYmd}T00:00:00Z`) / 86400000);
}

function stableScoreHex(seedText) {
  return crypto.createHash('sha256').update(seedText).digest('hex').slice(0, 12);
}

function cleanTrackTitle(rawTitle, fallback = 'Ambient CC0 Track') {
  const base = String(rawTitle || '')
    .replace(/\(chosic\.com\)/gi, '')
    .replace(/\.(mp3|ogg|wav)$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s*-\s*/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();
  return (base || fallback).slice(0, 72);
}

function formatCdnUrl(outMp3Path, repoRoot = DEFAULT_REPO_ROOT) {
  const rel = path.relative(repoRoot, path.resolve(outMp3Path)).replaceAll('\\', '/');
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return `${CDN_BASE}${rel}`;
  }
  return `${CDN_BASE}${path.basename(outMp3Path)}`;
}

export async function loadUsedAudioHistory(repoRoot = DEFAULT_REPO_ROOT) {
  const historyPath = path.join(repoRoot, 'history', 'used_audio.json');
  try {
    const raw = await fs.readFile(historyPath, 'utf8');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.usedUrls)
      ? parsed.usedUrls
      : Array.isArray(parsed?.urls)
      ? parsed.urls
      : [];
    const clean = list.map((u) => (typeof u === 'string' ? u.trim() : '')).filter(Boolean);
    return new Set(clean.slice(-USED_AUDIO_MAX_ENTRIES));
  } catch {
    return new Set();
  }
}

export async function saveUsedAudioHistory(usedAudioSet, repoRoot = DEFAULT_REPO_ROOT) {
  let targetSet = usedAudioSet;
  let targetRoot = repoRoot;
  if (usedAudioSet && typeof usedAudioSet === 'object' && !(usedAudioSet instanceof Set) && !Array.isArray(usedAudioSet)) {
    targetSet = usedAudioSet.usedAudioSet;
    targetRoot = usedAudioSet.repoRoot || DEFAULT_REPO_ROOT;
  } else if (typeof usedAudioSet === 'string' && (repoRoot instanceof Set || Array.isArray(repoRoot))) {
    targetRoot = usedAudioSet;
    targetSet = repoRoot;
  }

  const urls = [...(targetSet || [])]
    .map((u) => (typeof u === 'string' ? u.trim() : ''))
    .filter(Boolean)
    .slice(-USED_AUDIO_MAX_ENTRIES);

  const historyPath = path.join(targetRoot, 'history', 'used_audio.json');
  await fs.mkdir(path.dirname(historyPath), { recursive: true });
  const payload = {
    version: 1,
    updatedAt: new Date().toISOString(),
    maxEntries: USED_AUDIO_MAX_ENTRIES,
    usedUrls: urls,
  };
  await fs.writeFile(historyPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return historyPath;
}

function isCleanOpenverseMusicTrack(item, usedAudioSet, excludedUrls) {
  if (!item || typeof item !== 'object') return false;
  const license = String(item.license || '').trim().toLowerCase();
  if (!ALLOWED_LICENSES.has(license)) return false;

  const url = typeof item.url === 'string' ? item.url.trim() : '';
  if (!/^https?:\/\//i.test(url)) return false;
  if (!AUDIO_EXT_RX.test(url)) return false;
  if (usedAudioSet?.has(url) || excludedUrls?.has(url)) return false;

  const durationMs = Number(item.duration);
  if (!Number.isFinite(durationMs) || durationMs < 15000 || durationMs > 420000) return false;

  const cat = String(item.category || '').trim().toLowerCase();
  if (cat && NON_MUSIC_CATEGORIES.has(cat)) return false;

  const tagsText = Array.isArray(item.tags)
    ? item.tags.map((t) => (typeof t === 'string' ? t : t?.name || '')).join(' ')
    : '';
  const genresText = Array.isArray(item.genres) ? item.genres.join(' ') : '';
  const searchBlob = `${item.title || ''} ${cat} ${genresText} ${tagsText}`;
  if (NON_MUSIC_RX.test(searchBlob)) return false;

  return true;
}

async function fetchOpenversePage(query, page) {
  const cacheKey = `${query}::${page}`;
  if (openversePageCache.has(cacheKey)) {
    return openversePageCache.get(cacheKey);
  }

  const endpoint = `https://api.openverse.org/v1/audio/?q=${encodeURIComponent(query)}&license=cc0,pdm&page_size=20&page=${page}`;
  const reqPromise = (async () => {
    const res = await fetch(endpoint, {
      headers: {
        'User-Agent': OPENVERSE_USER_AGENT,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (res.status === 429) {
      openverseCooldownUntil = Date.now() + 120000;
      const err = new Error('Openverse API rate-limited (HTTP 429)');
      err.isRateLimit = true;
      throw err;
    }
    if (!res.ok) {
      throw new Error(`Openverse API HTTP ${res.status}`);
    }

    const data = await res.json();
    return {
      pageCount: Number(data?.page_count) || 1,
      results: Array.isArray(data?.results) ? data.results : [],
    };
  })();

  openversePageCache.set(cacheKey, reqPromise);
  try {
    return await reqPromise;
  } catch (err) {
    openversePageCache.delete(cacheKey);
    throw err;
  }
}

function scoreMoodMatch(text, mood) {
  const lower = String(text || '').toLowerCase();
  const kws = MOOD_KEYWORDS[mood] || [];
  let score = 0;
  for (const kw of kws) {
    if (lower.includes(kw)) score += 10;
  }
  return score;
}

async function collectOpenverseCandidates({ mood, usedAudioSet, excludedUrls, daySeed, rotationOffset }) {
  if (Date.now() < openverseCooldownUntil) {
    return [];
  }
  const queries = MOOD_QUERY_MATRIX[mood] || MOOD_QUERY_MATRIX.reality;
  const startQ = (daySeed + rotationOffset) % queries.length;
  const candidates = [];
  const seenUrls = new Set();
  let compressedCount = 0;

  for (let qi = 0; qi < queries.length; qi++) {
    const query = queries[(startQ + qi) % queries.length];
    const startPage = ((daySeed + qi) % 3) + 1;
    const pagesToTry = [1, 2, 3].sort((a, b) => {
      if (a === 1) return -1;
      if (b === 1) return 1;
      return ((a - startPage + 3) % 3) - ((b - startPage + 3) % 3);
    });

    let maxKnownPages = 3;
    for (const page of pagesToTry) {
      if (page > maxKnownPages) continue;
      if (Date.now() < openverseCooldownUntil) return candidates;
      try {
        const pageData = await fetchOpenversePage(query, page);
        maxKnownPages = Math.min(3, Math.max(1, pageData.pageCount || 1));
        for (const item of pageData.results) {
          if (!isCleanOpenverseMusicTrack(item, usedAudioSet, excludedUrls)) continue;
          const url = item.url.trim();
          if (seenUrls.has(url)) continue;
          seenUrls.add(url);

          const tagsText = Array.isArray(item.tags)
            ? item.tags.map((t) => (typeof t === 'string' ? t : t?.name || '')).join(' ')
            : '';
          if (!isWavUrl(url)) compressedCount++;
          candidates.push({
            sourceUrl: url,
            title: cleanTrackTitle(item.title, `${mood} instrumental`),
            mood,
            license: String(item.license || 'cc0').trim().toLowerCase(),
            origin: 'openverse',
            durationMs: Number(item.duration) || null,
            queryUsed: query,
            _score: scoreMoodMatch(`${item.title || ''} ${tagsText}`, mood),
            _extRank: getAudioExtRank(url),
            _tie: stableScoreHex(`${daySeed}:${mood}:${rotationOffset}:${url}`),
          });
        }
        if (compressedCount >= 4 || candidates.length >= 8) break;
      } catch (err) {
        if (err?.isRateLimit) {
          console.warn(`Openverse rate-limited on "${query}"; switching to SoundSafari fallback.`);
          break;
        }
        console.warn(`Openverse query "${query}" page ${page} skipped: ${err.message}`);
      }
    }
    if (Date.now() < openverseCooldownUntil || compressedCount >= 4 || candidates.length >= 8) break;
  }

  candidates.sort((a, b) => {
    const aWav = isWavUrl(a.sourceUrl) ? 1 : 0;
    const bWav = isWavUrl(b.sourceUrl) ? 1 : 0;
    if (aWav !== bWav) return aWav - bWav;
    if (b._score !== a._score) return b._score - a._score;
    if (a._extRank !== b._extRank) return a._extRank - b._extRank;
    return a._tie.localeCompare(b._tie);
  });
  return candidates;
}

async function fetchSoundSafariTreeOnce() {
  if (cachedSoundSafariTree) return cachedSoundSafariTree;
  if (soundSafariTreePromise) return soundSafariTreePromise;

  soundSafariTreePromise = (async () => {
    const headers = {
      'User-Agent': OPENVERSE_USER_AGENT,
      Accept: 'application/vnd.github+json',
    };
    const token = (process.env.GITHUB_TOKEN || '').trim();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(SOUNDSAFARI_TREE_URL, {
      headers,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`SoundSafari GitHub tree HTTP ${res.status}`);
    }
    const data = await res.json();
    const tree = Array.isArray(data?.tree) ? data.tree : [];
    const filtered = tree
      .filter((entry) => {
        if (!entry || entry.type !== 'blob' || typeof entry.path !== 'string') return false;
        const p = entry.path;
        if (!ALLOWED_SOUNDSAFARI_PREFIXES.some((prefix) => p.startsWith(prefix))) return false;
        if (!AUDIO_EXT_RX.test(p)) return false;
        if (NON_MUSIC_RX.test(p)) return false;
        return true;
      })
      .map((entry) => {
        const encodedPath = entry.path.split('/').map((seg) => encodeURIComponent(seg)).join('/');
        return {
          path: entry.path,
          prefix: entry.path.split('/')[0] + '/',
          rawUrl: `${SOUNDSAFARI_RAW_BASE}${encodedPath}`,
          baseTitle: cleanTrackTitle(path.basename(entry.path)),
        };
      });

    cachedSoundSafariTree = filtered;
    return filtered;
  })();

  try {
    return await soundSafariTreePromise;
  } catch (err) {
    soundSafariTreePromise = null;
    throw err;
  }
}

async function collectSoundSafariCandidates({ mood, usedAudioSet, excludedUrls, daySeed, rotationOffset }) {
  const tree = await fetchSoundSafariTreeOnce();
  const unused = tree.filter(
    (item) => !usedAudioSet?.has(item.rawUrl) && !usedAudioSet?.has(item.path) && !excludedUrls?.has(item.rawUrl),
  );
  if (unused.length === 0) return [];

  const keywordMatched = [];
  const cleanPoolFallback = [];
  const otherPoolFallback = [];

  for (const item of unused) {
    const kwScore = scoreMoodMatch(item.path, mood);
    const isCleanLib = CLEAN_SOUNDSAFARI_FALLBACK_PREFIXES.includes(item.prefix);
    const candidate = {
      sourceUrl: item.rawUrl,
      title: item.baseTitle,
      mood,
      license: 'cc0',
      origin: 'soundsafari',
      durationMs: null,
      repoPath: item.path,
      _score: kwScore + (isCleanLib ? 3 : 0),
      _extRank: getAudioExtRank(item.rawUrl),
      _tie: stableScoreHex(`${daySeed}:${mood}:${rotationOffset}:${item.path}`),
    };
    if (kwScore > 0) keywordMatched.push(candidate);
    else if (isCleanLib) cleanPoolFallback.push(candidate);
    else otherPoolFallback.push(candidate);
  }

  const sortByFormatScoreTie = (list) =>
    list.sort((a, b) => {
      const aWav = isWavUrl(a.sourceUrl) ? 1 : 0;
      const bWav = isWavUrl(b.sourceUrl) ? 1 : 0;
      if (aWav !== bWav) return aWav - bWav;
      if (b._score !== a._score) return b._score - a._score;
      if (a._extRank !== b._extRank) return a._extRank - b._extRank;
      return a._tie.localeCompare(b._tie);
    });

  sortByFormatScoreTie(keywordMatched);
  sortByFormatScoreTie(cleanPoolFallback);
  sortByFormatScoreTie(otherPoolFallback);

  const ordered = [...keywordMatched, ...cleanPoolFallback, ...otherPoolFallback];
  const compressed = ordered.filter((c) => !isWavUrl(c.sourceUrl));
  const wavOnly = ordered.filter((c) => isWavUrl(c.sourceUrl));
  return [...compressed, ...wavOnly];
}

async function probeAudioDurationSec(filePath) {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
      { timeout: FFPROBE_TIMEOUT_MS },
    );
    const parsed = Number.parseFloat(String(stdout || '').trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  } catch (err) {
    if (err?.code === 'ENOENT') {
      const missingErr = new Error('ffprobe binary not found in PATH');
      missingErr.isMissingBinary = true;
      throw missingErr;
    }
  }

  const { stdout } = await execFileAsync(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
    { timeout: FFPROBE_TIMEOUT_MS },
  );
  const parsedStream = Number.parseFloat(String(stdout || '').trim());
  if (!Number.isFinite(parsedStream) || parsedStream <= 0) {
    throw new Error('ffprobe could not determine valid audio duration');
  }
  return parsedStream;
}

async function readResponseBufferWithLimit(res, maxBytes) {
  const contentLength = Number(res.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await res.body?.cancel?.().catch(() => {});
    throw new Error(`Audio file exceeds 10 MB limit (Content-Length=${(contentLength / (1024 * 1024)).toFixed(1)} MB)`);
  }

  if (!res.body || typeof res.body.getReader !== 'function') {
    const arr = new Uint8Array(await res.arrayBuffer());
    if (arr.byteLength > maxBytes) {
      throw new Error(`Audio download exceeds 10 MB limit (${(arr.byteLength / (1024 * 1024)).toFixed(1)} MB)`);
    }
    return Buffer.from(arr);
  }

  const reader = res.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel('Exceeds 10 MB limit').catch(() => {});
        throw new Error(`Audio stream exceeds 10 MB limit (${(totalBytes / (1024 * 1024)).toFixed(1)} MB)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, totalBytes);
}

async function downloadAndMasterClip({ candidate, outMp3Path, durationSec }) {
  const extMatch = candidate.sourceUrl.match(/\.(mp3|ogg|wav)(?:\?.*)?$/i);
  const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : '.mp3';
  const tmpPath = path.join(os.tmpdir(), `dinora_raw_${crypto.randomBytes(6).toString('hex')}${ext}`);

  try {
    const res = await fetch(candidate.sourceUrl, {
      headers: { 'User-Agent': OPENVERSE_USER_AGENT },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`Audio download HTTP ${res.status} for ${candidate.sourceUrl}`);
    }
    const buf = await readResponseBufferWithLimit(res, MAX_AUDIO_DOWNLOAD_BYTES);
    if (buf.length < 4096) {
      throw new Error(`Audio download too small (${buf.length} bytes)`);
    }
    await fs.writeFile(tmpPath, buf);

    const probedSec = await probeAudioDurationSec(tmpPath);
    const trackSec = Number.isFinite(probedSec) && probedSec > 0
      ? probedSec
      : (candidate.durationMs ? candidate.durationMs / 1000 : 30);

    if (trackSec < 10) {
      throw new Error(`Track duration too short (${trackSec.toFixed(1)}s)`);
    }

    let startSec = trackSec < 20 ? 0 : trackSec * 0.2;
    if (trackSec >= durationSec && startSec + durationSec > trackSec) {
      startSec = Math.max(0, trackSec - durationSec);
    }
    const clipSec = Math.min(durationSec, Math.max(1, trackSec - startSec));
    const fadeInDur = Math.min(0.6, clipSec / 3);
    const fadeOutDur = Math.min(1.5, clipSec / 2);
    const fadeOutStart = Math.max(0, clipSec - fadeOutDur);

    const af = [
      'dynaudnorm=f=150:g=15',
      `afade=t=in:st=0:d=${fadeInDur.toFixed(2)}`,
      `afade=t=out:st=${fadeOutStart.toFixed(2)}:d=${fadeOutDur.toFixed(2)}`,
    ].join(',');

    await fs.mkdir(path.dirname(outMp3Path), { recursive: true });
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-ss',
        startSec.toFixed(2),
        '-i',
        tmpPath,
        '-t',
        clipSec.toFixed(2),
        '-vn',
        '-af',
        af,
        '-ar',
        '44100',
        '-ac',
        '2',
        '-b:a',
        '96k',
        '-threads',
        '2',
        '-c:a',
        'libmp3lame',
        outMp3Path,
      ],
      { timeout: AUDIO_MASTER_TIMEOUT_MS },
    );

    const st = await fs.stat(outMp3Path);
    if (st.size < 4096) {
      await fs.rm(outMp3Path, { force: true }).catch(() => {});
      throw new Error(`Mastered MP3 output too small (${st.size} bytes)`);
    }
    return clipSec;
  } catch (err) {
    if (err?.code === 'ENOENT') {
      const missingErr = new Error('ffmpeg/ffprobe binary not found in PATH');
      missingErr.isMissingBinary = true;
      throw missingErr;
    }
    throw err;
  } finally {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
  }
}

export async function resolveFreshMusicCandidate({
  mood,
  usedAudioSet = new Set(),
  excludedUrls = new Set(),
} = {}) {
  const normalizedMood = normalizeMood(mood);
  const daySeed = getDailySeed();
  const rotationOffset = moodCallCounter++;

  const openverseCandidates = await collectOpenverseCandidates({
    mood: normalizedMood,
    usedAudioSet,
    excludedUrls,
    daySeed,
    rotationOffset,
  }).catch((err) => {
    console.warn(`Openverse lookup failed for "${normalizedMood}": ${err.message}`);
    return [];
  });

  if (openverseCandidates.length > 0) {
    return {
      candidate: openverseCandidates[0],
      allCandidates: openverseCandidates,
      usedFallback: false,
    };
  }

  const safariCandidates = await collectSoundSafariCandidates({
    mood: normalizedMood,
    usedAudioSet,
    excludedUrls,
    daySeed,
    rotationOffset,
  });

  if (safariCandidates.length > 0) {
    return {
      candidate: safariCandidates[0],
      allCandidates: safariCandidates,
      usedFallback: true,
    };
  }

  return { candidate: null, allCandidates: [], usedFallback: true };
}

export async function fetchFreshMusicClip({
  mood,
  outMp3Path,
  durationSec = 15,
  usedAudioSet = new Set(),
  excludedUrls = null,
  repoRoot = DEFAULT_REPO_ROOT,
} = {}) {
  if (!outMp3Path) {
    throw new Error('fetchFreshMusicClip requires outMp3Path');
  }
  const normalizedMood = normalizeMood(mood);
  const clipDuration = Number.isFinite(Number(durationSec)) && Number(durationSec) > 0 ? Number(durationSec) : 15;
  const daySeed = getDailySeed();
  const rotationOffset = moodCallCounter++;
  const attemptedUrls = excludedUrls instanceof Set ? excludedUrls : new Set();

  const openverseList = await collectOpenverseCandidates({
    mood: normalizedMood,
    usedAudioSet,
    excludedUrls: attemptedUrls,
    daySeed,
    rotationOffset,
  }).catch((err) => {
    console.warn(`Openverse search failed for "${normalizedMood}": ${err.message}`);
    return [];
  });

  const tryCandidates = async (candidates) => {
    let attempts = 0;
    for (const candidate of candidates) {
      if (attempts >= MAX_CLIP_ATTEMPTS_PER_SOURCE) break;
      if (usedAudioSet?.has(candidate.sourceUrl) || attemptedUrls.has(candidate.sourceUrl)) continue;
      attemptedUrls.add(candidate.sourceUrl);
      attempts++;
      try {
        const actualDurationSec = await downloadAndMasterClip({
          candidate,
          outMp3Path,
          durationSec: clipDuration,
        });
        usedAudioSet.add(candidate.sourceUrl);
        return {
          localPath: path.resolve(outMp3Path),
          cdnUrl: formatCdnUrl(outMp3Path, repoRoot),
          title: candidate.title,
          mood: normalizedMood,
          license: candidate.license,
          origin: candidate.origin,
          sourceUrl: candidate.sourceUrl,
          durationSec: Number(actualDurationSec.toFixed(2)),
        };
      } catch (err) {
        if (err?.isMissingBinary) throw err;
        console.warn(`Candidate failed (${candidate.origin}: ${candidate.sourceUrl}): ${err.message}`);
      }
    }
    return null;
  };

  const fromOpenverse = await tryCandidates(openverseList);
  if (fromOpenverse) return fromOpenverse;

  const safariList = await collectSoundSafariCandidates({
    mood: normalizedMood,
    usedAudioSet,
    excludedUrls: attemptedUrls,
    daySeed,
    rotationOffset,
  });

  const fromSafari = await tryCandidates(safariList);
  if (fromSafari) return fromSafari;

  throw new Error(`No usable CC0/PDM audio track found for mood "${normalizedMood}" from Openverse or SoundSafari.`);
}

async function runCliDryTest() {
  const args = process.argv.slice(2);
  const moodArg = args.find((a) => a.startsWith('--mood='))?.slice(7) || 'poetry';
  const mood = normalizeMood(moodArg);
  const used = await loadUsedAudioHistory(DEFAULT_REPO_ROOT);

  console.log(`=== Dinora CC0 Music Fetcher Dry-Test | mood=${mood} | history=${used.size} ===`);
  const res = await resolveFreshMusicCandidate({ mood, usedAudioSet: used });
  if (!res.candidate) {
    throw new Error(`Dry-test failed: no CC0/PDM track resolved for mood "${mood}"`);
  }

  console.log(JSON.stringify({
    mood,
    usedFallback: res.usedFallback,
    totalCandidatesFound: res.allCandidates.length,
    topCandidate: {
      title: res.candidate.title,
      origin: res.candidate.origin,
      license: res.candidate.license,
      durationMs: res.candidate.durationMs,
      sourceUrl: res.candidate.sourceUrl,
      queryUsed: res.candidate.queryUsed || res.candidate.repoPath || null,
    },
  }, null, 2));
}

const isEntrypoint = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint && process.argv.includes('--dry-test')) {
  runCliDryTest().catch((err) => {
    console.error('music_fetcher dry-test failed:', err);
    process.exit(1);
  });
}
