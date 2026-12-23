export const SUPPORTED_LANGUAGES = ['hi', 'gu', 'mr', 'en_in', 'en_global'];

const DEVANAGARI_RX = /[\u0900-\u097F]/g;
const GUJARATI_RX = /[\u0A80-\u0AFF]/g;
const ARABIC_URDU_RX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const GURMUKHI_RX = /[\u0A00-\u0A7F]/;
const OTHER_INDIC_RX = /[\u0980-\u09FF\u0B00-\u0B7F\u0B80-\u0BFF\u0C00-\u0C7F\u0C80-\u0CFF\u0D00-\u0D7F]/;
const LATIN_LETTER_RX = /[A-Za-z]/g;
const ANY_LETTER_RX = /\p{L}/gu;

const DEBUG_TIMESTAMP_PATTERNS = [
  /Dinora\s*\(\s*\d{4}-\d{2}-\d{2}/i,
  /\b\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s*IST\s*batch\b/i,
  /\bIST\s+batch\b/i,
  /\b\d{4}-\d{2}-\d{2}_\d{2}\b/,
];

const AUDIO_VIDEO_KEYS = ['musicBedUrl', 'voiceScriptTemplate', 'videoUrl', 'audioTracks', 'batchKey'];

export function isSupportedLanguage(lang) {
  return SUPPORTED_LANGUAGES.includes(String(lang || '').trim().toLowerCase());
}

export function hasUrduOrArabicScript(text) {
  return ARABIC_URDU_RX.test(String(text || ''));
}

export function hasDebugTimestampNoise(text) {
  const str = String(text || '');
  if (!str) return false;
  return DEBUG_TIMESTAMP_PATTERNS.some((rx) => rx.test(str));
}

export function itemHasDebugOrAudioArtifacts(item) {
  if (!item || typeof item !== 'object') return false;
  for (const key of AUDIO_VIDEO_KEYS) {
    if (key in item) return true;
  }
  const fieldsToScan = [
    item.text,
    item.shlokText,
    item.meaning,
    item.sourceRef,
    item.topCaption,
    item.setup,
    item.punchline,
    item.ribbonTitle,
    item.deityOrMoodBadge,
    item.trendTag,
    item.writerName,
    item.author,
  ];
  return fieldsToScan.some((val) => typeof val === 'string' && hasDebugTimestampNoise(val));
}

export function stripDisallowedLegacyFields(item) {
  if (!item || typeof item !== 'object') return item;
  const copy = { ...item };
  for (const key of AUDIO_VIDEO_KEYS) {
    delete copy[key];
  }
  if (copy.mediaType === 'video') {
    copy.mediaType = 'image';
  }
  return copy;
}

/**
 * Computes script character counts & ratios for strict Unicode isolation.
 */
export function analyzeScriptComposition(text) {
  const str = String(text || '');
  const devanagariCount = (str.match(DEVANAGARI_RX) || []).length;
  const gujaratiCount = (str.match(GUJARATI_RX) || []).length;
  const latinCount = (str.match(LATIN_LETTER_RX) || []).length;
  const allLettersCount = (str.match(ANY_LETTER_RX) || []).length;
  const hasArabicUrdu = ARABIC_URDU_RX.test(str);
  const hasGurmukhi = GURMUKHI_RX.test(str);
  const hasOtherIndic = OTHER_INDIC_RX.test(str);

  const denom = Math.max(allLettersCount, 1);
  return {
    devanagariCount,
    gujaratiCount,
    latinCount,
    allLettersCount,
    latinRatio: latinCount / denom,
    devanagariRatio: devanagariCount / denom,
    gujaratiRatio: gujaratiCount / denom,
    hasArabicUrdu,
    hasGurmukhi,
    hasOtherIndic,
  };
}

/**
 * Enforces 100% strict Unicode script isolation per language code:
 * - hi / mr: MUST contain Devanagari (\u0900-\u097F), ZERO Arabic/Urdu (\u0600-\u06FF), ZERO Gujarati/Gurmukhi/other Indic, and <20% Latin characters.
 * - gu: MUST contain Gujarati (\u0A80-\u0AFF), ZERO Urdu/Arabic/Devanagari/Gurmukhi/other Indic, and <20% Latin characters.
 * - en_in / en_global: Latin script only (ZERO Devanagari/Urdu/Gujarati/Gurmukhi/other Indic).
 */
export function validateTextForLanguage(text, languageCode) {
  const lang = String(languageCode || '').trim().toLowerCase();
  const clean = String(text || '').trim();
  if (!clean || !isSupportedLanguage(lang)) {
    return { ok: false, reason: `Unsupported language or empty text (${lang})` };
  }
  if (hasDebugTimestampNoise(clean)) {
    return { ok: false, reason: 'Contains forbidden debug timestamp string' };
  }

  const stats = analyzeScriptComposition(clean);
  if (stats.hasArabicUrdu) {
    return { ok: false, reason: 'Contains forbidden Arabic/Urdu script' };
  }
  if (stats.hasGurmukhi || stats.hasOtherIndic) {
    return { ok: false, reason: 'Contains foreign Indic script leakage' };
  }

  if (lang === 'hi' || lang === 'mr') {
    if (stats.devanagariCount === 0) {
      return { ok: false, reason: `${lang} text missing Devanagari characters` };
    }
    if (stats.gujaratiCount > 0) {
      return { ok: false, reason: `${lang} text leaked Gujarati script` };
    }
    if (stats.latinRatio >= 0.2) {
      return {
        ok: false,
        reason: `${lang} text exceeded <20% Latin threshold (${(stats.latinRatio * 100).toFixed(1)}%)`,
      };
    }
    return { ok: true, reason: null, stats };
  }

  if (lang === 'gu') {
    if (stats.gujaratiCount === 0) {
      return { ok: false, reason: 'gu text missing Gujarati characters' };
    }
    if (stats.devanagariCount > 0) {
      return { ok: false, reason: 'gu text leaked Devanagari script' };
    }
    if (stats.latinRatio >= 0.2) {
      return {
        ok: false,
        reason: `gu text exceeded <20% Latin threshold (${(stats.latinRatio * 100).toFixed(1)}%)`,
      };
    }
    return { ok: true, reason: null, stats };
  }

  // en_in and en_global: strict Latin only
  if (stats.devanagariCount > 0 || stats.gujaratiCount > 0) {
    return { ok: false, reason: `${lang} text leaked Devanagari or Gujarati script` };
  }
  if (stats.latinCount === 0) {
    return { ok: false, reason: `${lang} text missing Latin letters` };
  }
  if (stats.latinCount / stats.allLettersCount < 0.95) {
    return { ok: false, reason: `${lang} text contains non-Latin alphabetic characters` };
  }
  return { ok: true, reason: null, stats };
}

/**
 * Validates an entire item across its language bucket and section schema.
 */
export function validateItemLanguage(item, expectedLang, section = 'quotes') {
  if (!item || typeof item !== 'object') {
    return { ok: false, reason: 'Item is not an object' };
  }
  const lang = String(expectedLang || item.languageCode || '').trim().toLowerCase();
  if (!isSupportedLanguage(lang)) {
    return { ok: false, reason: `Unsupported languageCode "${lang}"` };
  }
  if (String(item.languageCode || '').trim().toLowerCase() !== lang) {
    return { ok: false, reason: `Item languageCode "${item.languageCode}" mismatches bucket "${lang}"` };
  }
  if (itemHasDebugOrAudioArtifacts(item)) {
    return { ok: false, reason: 'Item contains forbidden audio/video/debug fields or timestamp noise' };
  }

  // Global sweep: ensure NO string field leaks Urdu/Arabic script or forbidden debug text
  for (const [k, v] of Object.entries(item)) {
    if (typeof v !== 'string') continue;
    if (hasUrduOrArabicScript(v)) {
      return { ok: false, reason: `Field "${k}" leaked Arabic/Urdu script` };
    }
    if (hasDebugTimestampNoise(v)) {
      return { ok: false, reason: `Field "${k}" contains debug timestamp noise` };
    }
  }

  if (section === 'shlokas') {
    const shlokCheck = validateTextForLanguage(item.shlokText, 'hi');
    if (!shlokCheck.ok) {
      return { ok: false, reason: `shlokText invalid Sanskrit Devanagari: ${shlokCheck.reason}` };
    }
    const meaningCheck = validateTextForLanguage(item.meaning, lang);
    if (!meaningCheck.ok) {
      return { ok: false, reason: `meaning failed ${lang} script check: ${meaningCheck.reason}` };
    }
    const refCheck = validateTextForLanguage(item.sourceRef, lang);
    if (!refCheck.ok) {
      return { ok: false, reason: `sourceRef failed ${lang} script check: ${refCheck.reason}` };
    }
    return { ok: true, reason: null };
  }

  if (section === 'jokes_memes') {
    const primaryCheck = validateTextForLanguage(item.text, lang);
    if (!primaryCheck.ok) return primaryCheck;
    if (item.format === 'joke') {
      const setupCheck = validateTextForLanguage(item.setup, lang);
      if (!setupCheck.ok) return { ok: false, reason: `setup: ${setupCheck.reason}` };
      const punchCheck = validateTextForLanguage(item.punchline, lang);
      if (!punchCheck.ok) return { ok: false, reason: `punchline: ${punchCheck.reason}` };
    } else if (item.topCaption) {
      const capCheck = validateTextForLanguage(item.topCaption, lang);
      if (!capCheck.ok) return { ok: false, reason: `topCaption: ${capCheck.reason}` };
    }
    return { ok: true, reason: null };
  }

  // quotes & shayari
  const mainCheck = validateTextForLanguage(item.text, lang);
  if (!mainCheck.ok) return mainCheck;

  if (section === 'shayari') {
    const writer = String(item.writerName || '').trim();
    if (!writer) return { ok: false, reason: 'shayari item missing writerName' };
    if (lang === 'en_in' || lang === 'en_global') {
      const wCheck = validateTextForLanguage(writer, lang);
      if (!wCheck.ok) return { ok: false, reason: `writerName: ${wCheck.reason}` };
    }
  }

  return { ok: true, reason: null };
}

export function runLangGuardSelfTest() {
  const mustPass = [
    ['hi', 'असली ताक़त शांत रहकर काम करने में है।'],
    ['hi', 'जीवन में 10% समय निवेश करो, बाकी कर्म पर ध्यान दो।'],
    ['mr', 'शांतपणे केलेले कष्टच आयुष्याला योग्य दिशा देतात.'],
    ['gu', 'મહેનત અને ધીરજથી જ સાચી સફળતા મળે છે.'],
    ['en_in', 'When the chai hits right before your 9 AM standup call.'],
    ['en_global', 'Silence is the highest form of strategic leverage.'],
  ];
  for (const [lang, txt] of mustPass) {
    const res = validateTextForLanguage(txt, lang);
    if (!res.ok) throw new Error(`lang_guard self-test failed: expected pass for ${lang}: ${res.reason}`);
  }

  const mustFail = [
    ['hi', 'یہ اردو شعر ہے جو ہندی میں نہیں آنا چاہیے'],
    ['hi', 'ज़िंदगी में ہزاروں ख़्वाहिशें होती हैं'],
    ['hi', 'Pure English quote leaked into Hindi feed without Devanagari'],
    ['hi', 'यह थोड़ा हिंदी और mostly English mixed beyond twenty percent limit here'],
    ['mr', 'Only English sentence leaked into Marathi bucket'],
    ['gu', 'यह हिंदी वाक्य गुजराती में लीक हो गया'],
    ['gu', 'English sentence leaked into Gujarati'],
    ['en_in', 'English with हिंदी leak'],
    ['en_global', 'Global English with ગુજરાતી leak'],
    ['en_global', 'Joke for Dinora (2026-12-23 12:00 IST batch)'],
  ];
  for (const [lang, txt] of mustFail) {
    const res = validateTextForLanguage(txt, lang);
    if (res.ok) throw new Error(`lang_guard self-test failed: expected rejection for ${lang}: "${txt}"`);
  }

  const badShloka = validateItemLanguage(
    {
      id: 'shl_1',
      shlokCategory: 'bhagavad_gita',
      shlokText: 'कर्मण्येवाधिकारस्ते मा फलेषु कदाचन',
      sourceRef: 'Bhagavad Gita 2.47',
      meaning: 'Pure English leaked into Hindi shloka meaning',
      languageCode: 'hi',
    },
    'hi',
    'shlokas',
  );
  if (badShloka.ok) throw new Error('lang_guard self-test failed: English meaning leaked into hi shloka');

  const goodShloka = validateItemLanguage(
    {
      id: 'shl_2',
      shlokCategory: 'bhagavad_gita',
      shlokText: 'कर्मण्येवाधिकारस्ते मा फलेषु कदाचन।',
      sourceRef: 'श्रीमद्भगवद्गीता २.४७',
      meaning: 'तुम्हारा अधिकार केवल कर्म करने में है, फल की इच्छा में नहीं।',
      languageCode: 'hi',
    },
    'hi',
    'shlokas',
  );
  if (!goodShloka.ok) throw new Error(`lang_guard self-test failed: valid hi shloka rejected: ${goodShloka.reason}`);

  return true;
}
