import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  CDN_BASE,
  DEFAULT_FLUX_CONCURRENCY,
  DEFAULT_FLUX_TIMEOUT_MS,
  deterministicShuffle,
  generateFluxImage,
  readJsonSafe,
  resolveLocalMediaPath,
  runWithConcurrency,
  verifySavedImage,
  writeJsonPretty,
} from './shared_utils.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');

export const ART_POOLS = [
  'billionaire',
  'biography',
  'reality',
  'shloka_sacred',
  'shayari_mood',
  'morning_nature',
  'desi_joke_bg',
  'global_meme_bg',
];

export const MAX_ART_PER_POOL = 120;

export const ZERO_TEXT_PROMPT_SUFFIX =
  'pure clean visual scene, unobstructed center composition for overlay text, strictly no text, no letters, no words, no numbers, no typography, no watermark, no signature, no signage';

const FORBIDDEN_TEXT_OBJECTS_RX =
  /\b(books?|scrolls?|manuscripts?|newspapers?|signs?|signage|boards?|billboards?|banners?|calligraphy|logos?|speech\s+bubbles?|labels?|notebooks?|diar(?:y|ies)|journals?|blueprints?|receipts?|calendars?|sticky\s+notes?|textbooks?|letters?|envelopes?|parchments?|typograph(?:y|ic)|fonts?|captions?|watermarks?|signatures?|handwriting|inscribed|engraved|scoreboards?|menus?|posters?|badges?|plaques?)\b/gi;

const STRIP_PREVIOUS_NEGATIVES_RX =
  /(?:,?\s*(?:pure clean visual scene|unobstructed center composition|strictly no text|no text|no letters|no words|no numbers|no typography|no watermark|no signature|no signage|no calligraphy|no speech bubbles|no captions|no logos|no faces)[^.]*\.?)/gi;

export const CLEAN_SCENE_BANKS = {
  billionaire: [
    'dark obsidian marble study desk illuminated by warm tungsten architect lamp beside matte espresso cup overlooking misty midnight city skyline',
    'handcrafted dark walnut chessboard under dramatic single overhead spotlight against deep charcoal velvet background',
    'minimalist dark glass penthouse balcony overlooking glowing distant city towers through calm blue-hour mist',
    'sleek brushed-steel spiral architectural staircase bathed in warm golden rim lighting amid deep obsidian shadows',
    'modern glass villa nestled in misty evergreen mountain valley at blue hour with warm interior amber glow',
    'monolithic dark stone corridor pierced by sharp golden sunbeam across quiet reflective slate floor',
    'private rooftop terrace at midnight overlooking calm shimmering harbor lights under deep indigo sky',
    'minimalist dark granite pedestal holding sleek geometric brass compass under gallery spotlight',
  ],
  biography: [
    'weathered classical marble bust standing in serene colonnaded stone courtyard bathed in warm golden morning sunbeams',
    'dramatic twilight aerospace launch tower silhouetted against deep indigo starry sky and warm amber desert horizon',
    'vintage brass microscope and warm amber tungsten lamp resting on dark mahogany lab table amid moody museum shadow',
    'antique woven silk threads glowing inside warm golden dust beams across quiet heritage wooden loom workshop',
    'solitary brass astrolabe and polished obsidian globe resting on dark slate table beside arched dawn window',
    'towering stone Himalayan observatory steps ascending through cool dawn mist under soft amber first light',
    'sleek minimalist brushed aluminum monolith on dark stone gallery plinth under crisp architectural spotlight',
    'aged bronze oil lamp glowing gently beside carved basalt pillar inside serene dusk courtyard',
  ],
  reality: [
    'solitary wooden bench beneath glowing amber streetlamp on rain-wet dark cobblestone path in evening mist',
    'raindrops glistening on twilight train windowpane reflecting blurred golden city bokeh and quiet dusk sky',
    'ancient deep-rooted banyan tree standing resolute in gentle slate monsoon rain across quiet stone courtyard',
    'mirror-still alpine lake reflecting snow-dusted dark mountain peaks under calm slate twilight clouds',
    'flickering brass lantern resting beside weathered stone steps disappearing into quiet autumn night fog',
    'quiet midnight stone pier extending into calm dark sea beneath distant glowing full moon',
    'empty vintage wooden chair beside rain-streaked window looking out onto misty blue-hour alley',
    'lone earthen diya flame rippling softly across dark rain-kissed water under deep twilight sky',
  ],
  shloka_sacred: [
    'serene ancient carved stone Hindu temple sanctum illuminated by glowing golden brass diya lamps and fresh saffron marigold garlands',
    'majestic snow-capped Mount Kailash peaks glowing beneath deep cosmic indigo sky, crescent sliver moon, and tranquil mist',
    'sacred pink lotus blossoms floating on calm dawn temple pond reflecting warm saffron sunrise rays and soft mist',
    'glowing ornate brass temple bells and hanging marigold floral torans inside warm golden-hour sandstone mandap',
    'peaceful stone Ganga river ghats at sunrise with glowing brass aarti lamps and drifting incense mist',
    'radiant golden-saffron temple courtyard archway adorned with fresh jasmine and hibiscus blossoms at dawn',
    'luminous peacock feather and bamboo flute resting quietly beside calm moonlight river reeds under starry sky',
    'sacred tulsi courtyard at golden dawn bathed in warm amber sunbeams and floating marigold petals',
  ],
  shayari_mood: [
    'single crimson velvet rose resting on dark slate ledge overlooking moonlit silver ocean waves and moody sky',
    'two clay kulhad chai cups steaming softly on rain-wet stone terrace overlooking misty blue-hour pavilion',
    'warm brass oil lantern glowing along winding rain-washed stone pathway fading into deep indigo mountain fog',
    'single luminous red rose amid drifting golden fireflies beneath serene crescent moon and midnight silhouette reeds',
    'floating earthen diya flame casting golden ripples across mirror-dark pond under warm distant bokeh',
    'vintage glass kerosene lantern glowing softly on wooden sill beside rain-streaked dark window overlooking foggy cobblestone lane',
    'solitary iron streetlamp glowing warm amber in snowy blue-hour cobblestone courtyard mist',
    'brass pier lantern standing alone over calm dusk ocean water beneath bright full moon',
  ],
  morning_nature: [
    'vibrant golden sunrise over tranquil misty lotus pond with blooming pink water lilies and gentle dawn glow',
    'warm sunbeams pouring through sheer cream curtains onto wooden balcony with steaming ceramic chai cup and marigold flowers',
    'traditional sunlit Indian courtyard veranda with glowing brass diya lamp and vibrant floral rangoli pattern at dawn',
    'colorful kites soaring across luminous golden-saffron sunrise sky over peaceful morning mist',
    'serene emerald-and-gold arched veranda bathed in bright morning sunbeams overlooking calm misty garden',
    'golden marble colonnade reflecting peacefully across tranquil sacred sarovar water at sunrise',
    'dew-kissed emerald tea plantation hills bathed in warm golden Himalayan sunrise rays and soft valley fog',
    'festive glowing golden bokeh and pine garlands over rich deep emerald midnight backdrop',
  ],
  desi_joke_bg: [
    'expressive stylized 3D cartoon Indian uncle with mustache and glasses reacting in dramatic comic shock on cozy living room sofa',
    'expressive stylized 3D cartoon young Indian man sitting inside yellow auto-rickshaw squinting dramatically at smartphone in traffic',
    'expressive stylized 3D cartoon cricket-loving family cheering wildly with raised hands on living room couch during tense match',
    'expressive stylized 3D cartoon tired young man clutching giant steaming chai cup beside blank laptop at cozy warm desk',
    'expressive stylized 3D cartoon comical grandpa waving TV remote with exaggerated furious eyebrows in colorful living room',
    'expressive stylized 3D cartoon trio of friends clutching cushions in comic nail-biting suspense in warm lamp-lit room',
    'expressive stylized 3D cartoon young Indian man sitting on couch hugging big cushion with wide panicked cartoon eyes',
    'expressive stylized 3D cartoon office worker wearing oversized sunglasses grinning mischievously from beneath wooden desk',
  ],
  global_meme_bg: [
    'expressive stylized 3D cartoon orange tabby cat wearing dark glasses giving deadpan exhausted thumbs-up at clean wooden desk',
    'expressive stylized 3D cartoon sleepy sloth wrapped in warm blanket squinting suspiciously at blank morning bedside lamp',
    'expressive stylized 3D cartoon detective raccoon holding magnifying glass examining plain blank brown leather wallet',
    'expressive stylized 3D cartoon cool raccoon wearing retro sunglasses sipping tall iced coffee in warm cozy kitchen',
    'expressive stylized 3D cartoon golden dog wearing thick black glasses blissfully sniffing steaming ceramic coffee mug',
    'expressive stylized 3D cartoon wide-eyed fluffy owl wearing reading glasses staring in disbelief at blank closed laptop',
    'expressive stylized 3D cartoon dramatic orange cat wearing tiny gold medal looking overly proud in cozy room',
    'expressive stylized 3D cartoon tiny retro robot looking heartbroken under dramatic neon magenta-cyan studio lighting',
  ],
};

export function containsForbiddenTextObject(text) {
  FORBIDDEN_TEXT_OBJECTS_RX.lastIndex = 0;
  return FORBIDDEN_TEXT_OBJECTS_RX.test(String(text || ''));
}

export function stripForbiddenTextObjects(rawScene) {
  return String(rawScene || '')
    .replace(STRIP_PREVIOUS_NEGATIVES_RX, ' ')
    .replace(FORBIDDEN_TEXT_OBJECTS_RX, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[,\s.;:-]+|[,\s.;:-]+$/g, '')
    .trim();
}

export function buildZeroTextFluxPrompt(rawCue, poolName = 'reality', seedIdx = 0) {
  const validPool = ART_POOLS.includes(poolName) ? poolName : 'reality';
  const bank = CLEAN_SCENE_BANKS[validPool];
  const fallbackScene = bank[Math.abs(Number(seedIdx) || 0) % bank.length];

  const rawClean = String(rawCue || '').replace(STRIP_PREVIOUS_NEGATIVES_RX, ' ').trim();
  const hasForbidden = containsForbiddenTextObject(rawClean);
  const sanitized = hasForbidden ? '' : stripForbiddenTextObjects(rawClean);
  const sceneCore = sanitized.length >= 18 ? sanitized : fallbackScene;

  const stylePrefix =
    validPool === 'billionaire'
      ? 'Luxury dark minimal editorial photography'
      : validPool === 'biography'
        ? 'Cinematic archival still-life photography'
        : validPool === 'reality'
          ? 'Atmospheric moody realistic editorial photography'
          : validPool === 'shloka_sacred'
            ? 'Luminous sacred Indian devotional digital art aesthetic'
            : validPool === 'shayari_mood'
              ? 'Moody aesthetic poetic photography, soft chiaroscuro and deep contrast'
              : validPool === 'morning_nature'
                ? 'Radiant luminous golden-hour aesthetic artwork'
                : 'Expressive stylized 3D cartoon reaction scene, exaggerated comedic expression, vibrant studio lighting';

  return `${stylePrefix}, ${sceneCore}, ${ZERO_TEXT_PROMPT_SUFFIX}`;
}

export function buildZeroTextFallbackPrompt(poolName = 'reality', seedIdx = 0) {
  const validPool = ART_POOLS.includes(poolName) ? poolName : 'reality';
  const bank = CLEAN_SCENE_BANKS[validPool];
  const scene = bank[Math.abs(Number(seedIdx) || 0) % bank.length];
  return `${scene}, ${ZERO_TEXT_PROMPT_SUFFIX}`;
}

function emptyCatalog() {
  const pools = {};
  for (const pool of ART_POOLS) pools[pool] = [];
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    maxPerPool: MAX_ART_PER_POOL,
    pools,
  };
}

export function getCatalogPath(repoRoot = DEFAULT_REPO_ROOT) {
  return path.join(repoRoot, 'media', 'art', 'catalog.json');
}

/**
 * Loads `media/art/catalog.json`, verifies every image exists on disk and exceeds 5KB,
 * imports any untracked verified `.jpg` files found inside `media/art/<pool>/`,
 * caps each pool at `MAX_ART_PER_POOL` (120) freshest artworks, and prunes overflow files.
 */
export async function syncArtCatalog(repoRoot = DEFAULT_REPO_ROOT) {
  const catalogPath = getCatalogPath(repoRoot);
  const existing = await readJsonSafe(catalogPath, emptyCatalog());
  const nextCatalog = emptyCatalog();
  nextCatalog.updatedAt = existing?.updatedAt || new Date().toISOString();

  for (const pool of ART_POOLS) {
    const poolDir = path.join(repoRoot, 'media', 'art', pool);
    await fs.mkdir(poolDir, { recursive: true });

    const rawEntries = Array.isArray(existing?.pools?.[pool]) ? existing.pools[pool] : [];
    const seenPaths = new Set();
    const verified = [];

    for (const entry of rawEntries) {
      const rel = typeof entry?.path === 'string' ? entry.path.replaceAll('\\', '/') : '';
      if (!rel.startsWith(`media/art/${pool}/`) || seenPaths.has(rel)) continue;
      const abs = path.join(repoRoot, rel);
      if (!(await verifySavedImage(abs))) continue;
      const st = await fs.stat(abs);
      seenPaths.add(rel);
      verified.push({
        id: entry.id || path.basename(rel, path.extname(rel)),
        path: rel,
        url: `${CDN_BASE}${rel}`,
        bytes: st.size,
        createdAt: entry.createdAt || new Date(st.mtimeMs).toISOString(),
        ...(entry.promptHash ? { promptHash: entry.promptHash } : {}),
      });
    }

    let dirEntries = [];
    try {
      dirEntries = await fs.readdir(poolDir, { withFileTypes: true });
    } catch {
      dirEntries = [];
    }
    const untracked = [];
    for (const d of dirEntries) {
      if (!d.isFile() || !/\.(jpe?g|png|webp)$/i.test(d.name)) continue;
      const rel = `media/art/${pool}/${d.name}`;
      if (seenPaths.has(rel)) continue;
      const abs = path.join(poolDir, d.name);
      if (!(await verifySavedImage(abs))) {
        await fs.rm(abs, { force: true }).catch(() => {});
        continue;
      }
      const st = await fs.stat(abs);
      seenPaths.add(rel);
      untracked.push({
        id: path.basename(d.name, path.extname(d.name)),
        path: rel,
        url: `${CDN_BASE}${rel}`,
        bytes: st.size,
        createdAt: new Date(st.mtimeMs).toISOString(),
      });
    }

    const combined = [...untracked, ...verified].slice(0, MAX_ART_PER_POOL);
    const keepPaths = new Set(combined.map((e) => e.path));

    // Prune overflow files from disk beyond 120 cap
    for (const d of dirEntries) {
      if (!d.isFile()) continue;
      const rel = `media/art/${pool}/${d.name}`;
      if (!keepPaths.has(rel) && /\.(jpe?g|png|webp)$/i.test(d.name)) {
        await fs.rm(path.join(poolDir, d.name), { force: true }).catch(() => {});
      }
    }

    nextCatalog.pools[pool] = combined;
  }

  nextCatalog.updatedAt = new Date().toISOString();
  await writeJsonPretty(catalogPath, nextCatalog);
  return nextCatalog;
}

/**
 * Generates `count` new zero-text Flux artworks across `targetPools`, verifies > 5KB,
 * prepends into `media/art/<pool>/` + `media/art/catalog.json`, and enforces the 120-item pool cap.
 */
export async function generateArtPoolWave({
  repoRoot = DEFAULT_REPO_ROOT,
  cfAccountId = (process.env.CF_ACCOUNT_ID || '').trim(),
  cfApiToken = (process.env.CF_API_TOKEN || '').trim(),
  targetPools = ART_POOLS,
  count = 12,
  seedKey = new Date().toISOString().slice(0, 10),
  fetchFn = fetch,
  sceneHintsByPool = {},
  retryDelayMs = 800,
  concurrency = DEFAULT_FLUX_CONCURRENCY,
  timeoutMs = DEFAULT_FLUX_TIMEOUT_MS,
  deadlineMs = Infinity,
} = {}) {
  const catalog = await syncArtCatalog(repoRoot);
  if (!cfAccountId || !cfApiToken) {
    console.warn('Skipping Flux artwork wave: CF_ACCOUNT_ID / CF_API_TOKEN missing.');
    return { catalog, generated: [] };
  }

  const validPools = (Array.isArray(targetPools) ? targetPools : ART_POOLS).filter((p) => ART_POOLS.includes(p));
  const activePools = validPools.length > 0 ? validPools : ART_POOLS;
  const totalCount = Math.max(0, Math.floor(Number(count) || 0));
  if (totalCount === 0) return { catalog, generated: [] };

  const stamp = String(seedKey).replace(/[^a-z0-9]/gi, '').slice(0, 12) || 'wave';
  const randHex = crypto.randomBytes(2).toString('hex');
  const jobs = [];

  for (let i = 0; i < totalCount; i++) {
    const pool = activePools[i % activePools.length];
    const hints = Array.isArray(sceneHintsByPool?.[pool]) ? sceneHintsByPool[pool] : [];
    const hint = hints[Math.floor(i / activePools.length) % Math.max(1, hints.length)] || '';
    const prompt = buildZeroTextFluxPrompt(hint, pool, i + stamp.length);
    const fallbackPrompt = buildZeroTextFallbackPrompt(pool, i + 3);
    const fileId = `art_${pool}_${stamp}_${randHex}_${String(i + 1).padStart(2, '0')}`;
    const relPath = `media/art/${pool}/${fileId}.jpg`;
    jobs.push({
      id: fileId,
      pool,
      relPath,
      outJpgPath: path.join(repoRoot, relPath),
      prompt,
      fallbackPrompt,
      promptHash: crypto.createHash('sha256').update(prompt).digest('hex').slice(0, 12),
    });
  }

  const results = await runWithConcurrency(
    jobs,
    concurrency,
    async (job) => {
      try {
        await generateFluxImage({
          cfAccountId,
          cfApiToken,
          prompt: job.prompt,
          fallbackPrompt: job.fallbackPrompt,
          outJpgPath: job.outJpgPath,
          label: `Flux Pool [${job.pool}/${job.id}]`,
          repoRoot,
          fetchFn,
          retryDelayMs,
          timeoutMs,
          deadlineMs,
        });
        if (!(await verifySavedImage(job.outJpgPath))) {
          await fs.rm(job.outJpgPath, { force: true }).catch(() => {});
          return null;
        }
        const st = await fs.stat(job.outJpgPath);
        return {
          pool: job.pool,
          entry: {
            id: job.id,
            path: job.relPath,
            url: `${CDN_BASE}${job.relPath}`,
            bytes: st.size,
            createdAt: new Date().toISOString(),
            promptHash: job.promptHash,
          },
        };
      } catch (err) {
        await fs.rm(job.outJpgPath, { force: true }).catch(() => {});
        console.warn(`Flux art skipped (${job.pool}/${job.id}): ${err.message}`);
        return null;
      }
    },
    { deadlineMs },
  );

  const generated = results.filter(Boolean);
  for (const res of generated) {
    catalog.pools[res.pool] = [res.entry, ...(catalog.pools[res.pool] || [])];
  }
  await writeJsonPretty(getCatalogPath(repoRoot), catalog);
  const synced = await syncArtCatalog(repoRoot);
  return { catalog: synced, generated };
}

/**
 * Deterministic rotating art URL assigner guaranteeing adjacent cards NEVER share the same URL.
 */
export function createArtPoolAssigner(catalog, seedKey = 'dinora-art') {
  const orderedPools = {};
  const cursors = {};

  for (const pool of ART_POOLS) {
    const entries = Array.isArray(catalog?.pools?.[pool]) ? catalog.pools[pool] : [];
    const urls = entries.map((e) => e?.url).filter(Boolean);
    orderedPools[pool] = deterministicShuffle(urls, `${seedKey}:${pool}`);
    cursors[pool] = 0;
  }

  const fallbackAll = ART_POOLS.flatMap((p) => orderedPools[p] || []);
  let lastGlobalUrl = null;
  const recentWindow = [];

  function nextUrl(poolName) {
    const validPool = ART_POOLS.includes(poolName) ? poolName : 'reality';
    let poolList = orderedPools[validPool] || [];
    if (poolList.length === 0) {
      poolList = fallbackAll;
    }
    if (poolList.length === 0) return null;

    if (poolList.length === 1) {
      const only = poolList[0];
      if (only === lastGlobalUrl && fallbackAll.length > 1) {
        const alt = fallbackAll.find((u) => u !== lastGlobalUrl);
        if (alt) {
          lastGlobalUrl = alt;
          return alt;
        }
      }
      lastGlobalUrl = only;
      return only;
    }

    const startIdx = cursors[validPool] % poolList.length;
    const windowSize = Math.min(poolList.length - 1, 6);
    const localRecent = new Set(recentWindow.slice(-windowSize));

    let chosenIdx = -1;
    for (let step = 0; step < poolList.length; step++) {
      const idx = (startIdx + step) % poolList.length;
      const cand = poolList[idx];
      if (cand !== lastGlobalUrl && !localRecent.has(cand)) {
        chosenIdx = idx;
        break;
      }
    }
    if (chosenIdx === -1) {
      for (let step = 0; step < poolList.length; step++) {
        const idx = (startIdx + step) % poolList.length;
        if (poolList[idx] !== lastGlobalUrl) {
          chosenIdx = idx;
          break;
        }
      }
    }
    if (chosenIdx === -1) chosenIdx = startIdx;

    const chosen = poolList[chosenIdx];
    cursors[validPool] = (chosenIdx + 1) % poolList.length;
    lastGlobalUrl = chosen;
    recentWindow.push(chosen);
    if (recentWindow.length > 24) recentWindow.shift();
    return chosen;
  }

  return {
    nextUrl,
    poolCounts() {
      const out = {};
      for (const p of ART_POOLS) out[p] = (orderedPools[p] || []).length;
      return out;
    },
  };
}

export async function isVerifiedPoolArtUrl(repoRoot, url) {
  const localPath = resolveLocalMediaPath(repoRoot, url);
  if (!localPath) return false;
  const rel = path.relative(path.join(repoRoot, 'media', 'art'), localPath).replaceAll('\\', '/');
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  return verifySavedImage(localPath);
}

export async function runArtPoolSelfTest() {
  // 1. Verify forbidden text-trigger objects never leak into generated prompts
  const dirtyCue = 'open leather diary, palm-leaf manuscripts, newspaper headlines, neon billboard sign, speech bubbles and logos';
  const cleanedPrompt = buildZeroTextFluxPrompt(dirtyCue, 'biography', 1);
  const cuePart = cleanedPrompt.slice(0, cleanedPrompt.indexOf(ZERO_TEXT_PROMPT_SUFFIX));
  if (containsForbiddenTextObject(cuePart)) {
    throw new Error(`art_pool self-test failed: forbidden text object leaked into prompt cue: ${cuePart}`);
  }
  if (!cleanedPrompt.endsWith(ZERO_TEXT_PROMPT_SUFFIX)) {
    throw new Error('art_pool self-test failed: prompt missing mandatory zero-text suffix');
  }

  // 2. Verify adjacent cards never repeat the same background URL
  const mockCatalog = {
    pools: {
      shloka_sacred: [
        { url: `${CDN_BASE}media/art/shloka_sacred/a.jpg` },
        { url: `${CDN_BASE}media/art/shloka_sacred/b.jpg` },
        { url: `${CDN_BASE}media/art/shloka_sacred/c.jpg` },
      ],
    },
  };
  const rotator = createArtPoolAssigner(mockCatalog, 'self-test-seed');
  let prev = null;
  for (let i = 0; i < 40; i++) {
    const u = rotator.nextUrl('shloka_sacred');
    if (!u) throw new Error('art_pool self-test failed: null art URL');
    if (u === prev) throw new Error(`art_pool self-test failed: adjacent card repeated ${u}`);
    prev = u;
  }

  // 3. Verify 120-item pool cap + >5KB verification in temp dir
  const os = await import('node:os');
  const tmpDir = await fs.mkdtemp(path.join(os.default.tmpdir(), 'dinora-artpool-'));
  try {
    const poolDir = path.join(tmpDir, 'media', 'art', 'reality');
    await fs.mkdir(poolDir, { recursive: true });
    for (let i = 1; i <= 125; i++) {
      const f = path.join(poolDir, `img_${String(i).padStart(3, '0')}.jpg`);
      await fs.writeFile(f, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(6000, i % 250)]));
    }
    await fs.writeFile(path.join(poolDir, 'tiny_invalid.jpg'), Buffer.alloc(1000, 1));
    const synced = await syncArtCatalog(tmpDir);
    if (synced.pools.reality.length !== 120) {
      throw new Error(`art_pool self-test failed: expected 120 capped artworks, got ${synced.pools.reality.length}`);
    }
    const remainingFiles = await fs.readdir(poolDir);
    if (remainingFiles.length !== 120 || remainingFiles.includes('tiny_invalid.jpg')) {
      throw new Error(`art_pool self-test failed: disk cleanup/cap failed (${remainingFiles.length} files left)`);
    }

    // 4. Verify concurrency=4 and 25s timeout wiring on generateArtPoolWave
    const validJpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(6000, 7)]);
    let activeRequests = 0;
    let maxConcurrent = 0;
    let seenSignal = false;
    const waveRes = await generateArtPoolWave({
      repoRoot: tmpDir,
      cfAccountId: 'cf-acc',
      cfApiToken: 'cf-tok',
      targetPools: ['billionaire', 'reality'],
      count: 8,
      seedKey: 'selftest',
      retryDelayMs: 1,
      concurrency: DEFAULT_FLUX_CONCURRENCY,
      timeoutMs: DEFAULT_FLUX_TIMEOUT_MS,
      fetchFn: async (_url, opts) => {
        if (opts?.signal instanceof AbortSignal) seenSignal = true;
        activeRequests += 1;
        if (activeRequests > maxConcurrent) maxConcurrent = activeRequests;
        await new Promise((r) => setTimeout(r, 20));
        activeRequests -= 1;
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'image/jpeg' },
          arrayBuffer: async () => validJpg,
        };
      },
    });
    if (waveRes.generated.length !== 8 || maxConcurrent < 2 || maxConcurrent > 4 || !seenSignal) {
      throw new Error(
        `art_pool self-test failed: concurrency/timeout check (generated=${waveRes.generated.length}, maxConcurrent=${maxConcurrent}, seenSignal=${seenSignal})`,
      );
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }

  return true;
}
