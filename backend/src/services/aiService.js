// src/services/aiService.js
const axios          = require('axios');
const Culture        = require('../models/Culture');
const Irrigation     = require('../models/Irrigation');
const Fertilisation  = require('../models/Fertilisation');
const weatherService = require('./weatherService');
const { getKcForCultureAndMonth } = require('../controllers/kcController');

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_BASE     = 'https://generativelanguage.googleapis.com/v1beta';
const GEMINI_MODEL    = 'gemini-2.5-flash';

// ── Langue ────────────────────────────────────────────────────────────────────
const HINT_TUNISIAN_ARABIC = 'TUNISIAN_ARABIC — Respond ONLY in Tunisian Arabic dialect (دارجة تونسية). Write using ARABIC LETTERS (عربي) — never Latin transliteration like "3andek". Example: write "عندك" not "3andek".';
const HINT_MODERN_ARABIC   = 'MODERN_ARABIC — Respond ONLY in Modern Standard Arabic (فصحى) using Arabic script (عربي). Never use Latin transliteration.';
const HINT_FRENCH          = 'FRENCH — Respond in French.';
const HINT_ENGLISH         = 'ENGLISH — Respond in English.';
const HINT_TURKISH         = 'TURKISH — Respond in Turkish.';

const APP_LANGUAGE_HINTS = {
  tn: HINT_TUNISIAN_ARABIC,
  ar: HINT_MODERN_ARABIC,
  en: HINT_ENGLISH,
  tr: HINT_TURKISH,
  fr: HINT_FRENCH,
};

// appLanguage: the language currently selected in the app UI ('fr'|'en'|'ar'|'tr'|'tn').
// Used to bias ambiguous/Arabic-script messages toward the user's chosen dialect,
// and as the fallback when the message itself carries no clear language signal.
function detectMessageLanguage(text = '', appLanguage = null) {
  const arabicChars    = (text.match(/[؀-ۿ]/g) || []).length;
  const hasNumLetters  = /\b\w*[379]\w*\b/.test(text);
  const tunisianWords  = /\b(chneya|kifesh|barsha|bhi|mrigel|ya3tik|3andek|3andi|3andha|3andhu|lazem|bech|bch|taw|famma|hnaya|sahit|yezzi|mouch|wala|kifek|labas|nheb|ma3lich|haka|9addesh|9adh|9oulha|9abel|ween|mta3|elli|yelzem|tnajem|talbek|ena|inti|brabi|chkoun|chbik|nrou7|nlawej|shniya|fih|3lih|manha|ghadi|rahi|yaani|chahed|mar7ba|ahlen|yser|w9t|b3d|kbir|sghir|zwina|behi|mrigla|nfhem|tfhem|nkhou|baba|mama|khti|khoya|7abs|7aja|7ajet|ki|wach|mich|nit|jit|besh|ma3ndich|t3abt|fehmt|mn|weld|bnet|rjel|mra)\b/gi;
  const tunisianScore  = (text.match(tunisianWords) || []).length;
  const wantsTunisian  = appLanguage === 'tn';

  if (arabicChars > 3 && !hasNumLetters && tunisianScore === 0)
    return wantsTunisian ? HINT_TUNISIAN_ARABIC : HINT_MODERN_ARABIC;
  if (tunisianScore >= 1 || hasNumLetters)
    return HINT_TUNISIAN_ARABIC;
  if (arabicChars > 0)
    return wantsTunisian ? HINT_TUNISIAN_ARABIC : HINT_MODERN_ARABIC;
  if (/[şğüöçıİŞĞÜÖÇ]/i.test(text) || /\b(merhaba|teşekkür|nasıl|tamam|evet|hayır|ne|bu|bir|var|yok|benim|senin|kültür|sulama|gübre|bitki|hava|tarih|sonraki|toplam|kaç|isim|isimler|listesi|kadar|değil)\b/i.test(text))
    return HINT_TURKISH;
  if (/[àâçéèêëîïôœùûü]/i.test(text) || /\b(le|la|les|de|du|des|pour|avec|bonjour|salut|merci|comment|quand|pourquoi|oui|non|je|tu|nous|vous|est|bien|pas|mais|mon|ton|une|sur|dans|qui|que|si|aussi|très|votre|notre|faire|aller|eau|plante|culture|cultures|irrigation|météo|fertilisation|date|suivant|nom|noms|liste|mes|ma|affiche|montre|donne|dites|quel|quelle|quels|quelles|tout|tous|toutes|combien|vanne|durée|débit|surface|plants|prochaine|fréquence|volume|stock|sol|région|parcelle|variété|variete|orange|tomate|olivier|blé|mais|j|c|s|n|qu|y|m)\b/i.test(text))
    return HINT_FRENCH;
  if (/\b(the|is|are|and|for|with|your|you|this|have|will|hello|hi|how|what|when|why|yes|no|ok|please|thanks|help|need|want|my|can|crop|plant|water|weather|irrigation|farm|soil|harvest|next|date|name|names|list|show|give|all|cultures|duration|flow|surface|region)\b/i.test(text))
    return HINT_ENGLISH;
  // Fallback : pas de signal clair dans le message → utiliser la langue de l'app, sinon Français
  return APP_LANGUAGE_HINTS[appLanguage] || HINT_FRENCH;
}

// ── Météo (cache 30 min) ──────────────────────────────────────────────────────
async function getLiveWeather(city = 'Tunis') {
  try {
    const cached = await weatherService.getLatestWeather(city);
    if (cached) {
      const mins = (new Date() - new Date(cached.date)) / 60000;
      if (mins < 30 && cached.et0 > 0.1 && cached.et0 < 20) return cached;
    }
    return await weatherService.saveWeatherData(city, null, null);
  } catch (err) {
    console.error('❌ [AI] getLiveWeather error:', err.message);
    return weatherService.getLatestWeather(city).catch(() => null);
  }
}

// ── Données FAO-56 fertilisation ──────────────────────────────────────────────
const FERT_FAO = {
  Orange:    [
    { jour:15, mois:1,  produit:'KNO₃',     doseParHa:'800 kg/ha' },
    { jour:15, mois:3,  produit:'Urée',      doseParHa:'200 kg/ha' },
    { jour:15, mois:5,  produit:'NPK',       doseParHa:'600 kg/ha' },
    { jour:15, mois:9,  produit:'K₂SO₄',    doseParHa:'400 kg/ha' },
  ],
  Citron:    [
    { jour:10, mois:2,  produit:'Urée',      doseParHa:'160 kg/ha' },
    { jour:10, mois:5,  produit:'NPK',       doseParHa:'480 kg/ha' },
    { jour:10, mois:10, produit:'K₂SO₄',    doseParHa:'320 kg/ha' },
  ],
  Mandarine: [
    { jour:12, mois:2,  produit:'Urée',      doseParHa:'160 kg/ha' },
    { jour:12, mois:5,  produit:'NPK',       doseParHa:'400 kg/ha' },
    { jour:12, mois:9,  produit:'K₂SO₄',    doseParHa:'280 kg/ha' },
  ],
  Tomate:    [
    { jour:5,  mois:3,  produit:'DAP',       doseParHa:'150 kg/ha' },
    { jour:5,  mois:4,  produit:'Urée',      doseParHa:'80 kg/ha'  },
    { jour:5,  mois:5,  produit:'NPK',       doseParHa:'200 kg/ha' },
    { jour:5,  mois:6,  produit:'Ca(NO₃)₂', doseParHa:'100 kg/ha' },
  ],
  Blé:       [
    { jour:1,  mois:11, produit:'DAP',       doseParHa:'120 kg/ha' },
    { jour:1,  mois:2,  produit:'Urée x1',   doseParHa:'100 kg/ha' },
    { jour:1,  mois:3,  produit:'Urée x2',   doseParHa:'80 kg/ha'  },
  ],
  Olivier:   [
    { jour:20, mois:2,  produit:'Urée',      doseParHa:'60 kg/ha'  },
    { jour:20, mois:5,  produit:'NPK',       doseParHa:'160 kg/ha' },
    { jour:20, mois:8,  produit:'K₂SO₄',    doseParHa:'100 kg/ha' },
  ],
  Pomme:     [
    { jour:10, mois:2,  produit:'Urée',      doseParHa:'200 kg/ha' },
    { jour:10, mois:4,  produit:'NPK',       doseParHa:'500 kg/ha' },
    { jour:10, mois:7,  produit:'K₂SO₄',    doseParHa:'400 kg/ha' },
  ],
  _default:  [
    { jour:15, mois:3,  produit:'NPK',       doseParHa:'100 kg/ha' },
    { jour:15, mois:7,  produit:'K₂SO₄',    doseParHa:'60 kg/ha'  },
  ],
};

function getFAOFertData(nom) {
  if (!nom) return FERT_FAO._default;
  const key = Object.keys(FERT_FAO).find(k => k !== '_default' && nom.toLowerCase().includes(k.toLowerCase()));
  return key ? FERT_FAO[key] : FERT_FAO._default;
}

function getNextFAOFertDate(nom) {
  const events = getFAOFertData(nom);
  const now    = new Date();
  const year   = now.getFullYear();
  const dates  = [];
  for (const ev of events) {
    dates.push({ date: new Date(year,     ev.mois - 1, ev.jour), produit: ev.produit, dose: ev.doseParHa });
    dates.push({ date: new Date(year + 1, ev.mois - 1, ev.jour), produit: ev.produit, dose: ev.doseParHa });
  }
  dates.sort((a, b) => a.date - b.date);
  return dates.find(d => d.date >= now) || dates[dates.length - 1];
}

// ── FAO-56 soil-water balance (mirrors frontend useIrrigationData) ────────────
const THETA_STD_AI = {
  sableux:         { cc: 0.12, pf: 0.05 },
  limono_sableux:  { cc: 0.23, pf: 0.10 },
  limoneux:        { cc: 0.31, pf: 0.15 },
  argilo_limoneux: { cc: 0.38, pf: 0.22 },
  argileux:        { cc: 0.42, pf: 0.26 },
};
const Z_DEFAUT_AI  = { agrume: 0.9, fruit: 1.0, legume: 0.5, cereale: 1.0 };
const P_BASE_AI    = { agrume: 0.5, fruit: 0.5, legume: 0.4, cereale: 0.55 };
const EFF_MODE_AI  = { 'goutte-à-goutte': 0.9, aspersion: 0.7, gravitaire: 0.6 };

function computeCurrentIrrigVolume(culture, et0, lastIrrig, mode = 'goutte-à-goutte', kcOverride = null) {
  try {
    const surface  = parseFloat(culture.surface) || 100;
    const kc       = kcOverride ?? parseFloat(culture.kcActuel) ?? 0.65;
    const etc      = et0 * kc;
    const typeSol  = culture.typeSol || 'limoneux';
    const typeCult = culture.type    || 'legume';

    const z = culture.profondeurRacinaire != null
      ? parseFloat(culture.profondeurRacinaire)
      : (Z_DEFAUT_AI[typeCult] || 0.6);

    const pAdj = culture.p != null
      ? parseFloat(culture.p)
      : Math.min(0.8, Math.max(0.1, (P_BASE_AI[typeCult] || 0.5) + 0.04 * (5 - etc)));

    let thetaCcEff, thetaPfEff;
    if (culture.thetaCc != null && culture.thetaPf != null) {
      thetaCcEff = parseFloat(culture.thetaCc);
      thetaPfEff = parseFloat(culture.thetaPf);
    } else {
      const std  = THETA_STD_AI[typeSol] || THETA_STD_AI.limoneux;
      thetaCcEff = std.cc;
      thetaPfEff = std.pf;
    }

    const W_cc       = thetaCcEff * z * 1000;
    const W_pf       = thetaPfEff * z * 1000;
    const etcParHeure = etc / 24;
    const now         = Date.now();

    let W_current;
    if (culture.stockEauMm != null) {
      let stock = parseFloat(culture.stockEauMm);
      if (culture.stockEauUpdatedAt) {
        const heuresManquees = Math.max(0, (now - new Date(culture.stockEauUpdatedAt).getTime()) / 3_600_000);
        if (heuresManquees > 0) stock -= etcParHeure * heuresManquees;
      }
      W_current = Math.min(W_cc, Math.max(W_pf, stock));
    } else {
      const refTs = lastIrrig
        ? new Date(lastIrrig.date).getTime()
        : culture.datePlantation
          ? new Date(culture.datePlantation).getTime()
          : now - 86_400_000;
      const heuresEcoulees = Math.max(0, now - refTs) / 3_600_000;
      W_current = Math.min(W_cc, Math.max(W_pf, W_cc - etcParHeure * heuresEcoulees));
    }

    const deficitMm = Math.max(0, W_cc - W_current);
    if (deficitMm < 0.1) return { volumeM3: 0, eauMm: 0, note: 'réserve suffisante — pas d\'irrigation requise' };

    const eta    = EFF_MODE_AI[mode] || 0.9;
    const eauMm  = deficitMm / eta;
    const volumeM3 = parseFloat(((eauMm * surface) / 1000).toFixed(2));
    return { volumeM3, eauMm: parseFloat(eauMm.toFixed(1)), note: `bilan hydrique FAO-56 (déficit=${deficitMm.toFixed(1)} mm, η=${Math.round(eta*100)}%)` };
  } catch (e) {
    console.error('computeCurrentIrrigVolume:', e.message);
    return null;
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function normalizeNumerals(text) {
  const map = {'٠':'0','١':'1','٢':'2','٣':'3','٤':'4','٥':'5','٦':'6','٧':'7','٨':'8','٩':'9'};
  return text.replace(/[٠١٢٣٤٥٦٧٨٩]/g, d => map[d] || d);
}

// Cleans up punctuation artifacts the model sometimes produces (stray quotes,
// duplicated commas/periods) -- important for Arabic/Tunisian text where a run
// of repeated commas or stray quotes around words reads or sounds badly (TTS especially).
// Only collapses runs of the SAME kind of mark (never merges one mark into another).
// Straight/curly double & single quotes, guillemets, backtick — via \u escapes
// to avoid any literal-quote-character encoding issues in this source file.
var QUOTE_CHARS_RE = /["'`«»“”‘’]/g;
function sanitizePunctuation(text) {
  if (!text) return text;
  return text
    // drop quote-like characters entirely (straight, curly, guillemets, backtick)
    .replace(QUOTE_CHARS_RE, "")
    // a run of 2+ periods (with or without spaces) -> proper ellipsis
    .replace(/\.(?:\s*\.)+/g, "...")
    // a run of 2+ commas/Arabic commas -> single Arabic comma
    .replace(/[,،](?:\s*[,،])+/g, "،")
    // a run of 2+ semicolons/Arabic semicolons -> single Arabic semicolon
    .replace(/[;؛](?:\s*[;؛])+/g, "؛")
    // a run of 2+ "!" -> single "!"
    .replace(/!(?:\s*!)+/g, "!")
    // a run of 2+ "?"/Arabic "؟" -> single mark (keeps whichever appeared first)
    .replace(/[?؟](?:\s*[?؟])+/g, function (m) { return m.trim()[0]; })
    // no space before punctuation
    .replace(/\s+([,.!?،؛؟:])/g, "$1")
    // collapse multiple spaces
    .replace(/\s{2,}/g, " ")
    .trim();
}

function formatDate(date) {
  if (!date) return null;
  return new Date(date).toLocaleDateString('fr-FR', { weekday:'long', day:'numeric', month:'long', year:'numeric' });
}

function joursLabel(prochaineDate) {
  if (!prochaineDate) return null;
  const diff = Math.ceil((new Date(prochaineDate) - new Date()) / 86400000);
  if (diff > 0)   return `dans ${diff} jour(s)`;
  if (diff === 0) return "aujourd'hui";
  return `en retard de ${Math.abs(diff)} jour(s)`;
}

// ── Cache contexte utilisateur (TTL 60s) ──────────────────────────────────────
const _ctxCache = new Map();
const CTX_TTL_MS = 60_000;

// ── Contexte utilisateur ──────────────────────────────────────────────────────
async function buildUserContext(userId, userCity = 'Tunis', irrigationOverrides = {}, irrigationData = []) {
  const cacheKey = `${userId}:${userCity}`;
  const cached   = _ctxCache.get(cacheKey);
  const hasLiveData = Array.isArray(irrigationData) && irrigationData.length > 0;
  if (cached && !hasLiveData && Date.now() - cached.ts < CTX_TTL_MS) return cached.ctx;
  try {
    const cultures   = await Culture.find({ userId }).sort({ createdAt: -1 });
    const cultureIds = cultures.map(c => c._id);

    const irrigations = await Irrigation.find({ cultureId: { $in: cultureIds } })
      .sort({ date: -1 }).limit(20).populate('cultureId', 'nom variete');

    const lastIrrigByCulture = {};
    for (const irr of irrigations) {
      const cid = irr.cultureId?._id?.toString();
      if (cid && !lastIrrigByCulture[cid]) lastIrrigByCulture[cid] = irr;
    }

    const fertilisations = await Fertilisation.find({ cultureId: { $in: cultureIds } })
      .sort({ date: -1 }).limit(20).populate('cultureId', 'nom variete');

    const lastFertByCulture = {};
    for (const f of fertilisations) {
      const cid = f.cultureId?._id?.toString();
      if (cid && !lastFertByCulture[cid]) lastFertByCulture[cid] = f;
    }

    const weather = await getLiveWeather(userCity);

    const cropsSummary = cultures.length === 0
      ? 'Aucune culture.'
      : cultures.map((c, i) => {
          const parts = [`${i + 1}. ${c.nom}`];
          if (c.surface)     parts.push(`${c.surface}m²`);
          if (c.kcActuel)    parts.push(`Kc=${c.kcActuel}`);
          if (c.nombreArbres) parts.push(`${c.nombreArbres}arb`);
          return parts.join(' ');
        }).join(' | ');

    const irrigationSummary = irrigations.length === 0
      ? 'Aucune irrigation récente.'
      : irrigations.slice(0, 3).map(irr => {
          const name = irr.cultureId?.nom || '?';
          const date = new Date(irr.date).toLocaleDateString('fr-FR');
          return `${name}: ${irr.volume}L ${date} ETc=${irr.etc}`;
        }).join(' | ');

    // Build a lookup from culture name → frontend real-time besoins
    const liveDataMap = {};
    for (const d of (Array.isArray(irrigationData) ? irrigationData : [])) {
      if (d?.nom) liveDataMap[d.nom.toLowerCase().trim()] = d;
    }

    // Pre-fetch dynamic Kc (same API the frontend uses) for cultures missing live data
    const currentMonth = new Date().getMonth() + 1;
    const kcCache = {};
    await Promise.all(cultures.map(async c => {
      const liveKey = c.nom.toLowerCase().trim();
      if (!liveDataMap[liveKey]) {
        try {
          const kcResult = await getKcForCultureAndMonth(
            c.nom, currentMonth,
            (c.kcManuel?.mid != null || c.kcManuel?.ini != null) ? c.kcManuel : null
          );
          kcCache[c._id.toString()] = kcResult.kc;
        } catch { kcCache[c._id.toString()] = parseFloat(c.kcActuel) || 0.65; }
      }
    }));

    const irrigationNeeds = cultures.length > 0
      ? cultures.map(c => {
          const liveKey  = c.nom.toLowerCase().trim();
          const live     = liveDataMap[liveKey];

          // ── Priority: use frontend real-time values (exact same as page) ──
          if (live && parseFloat(live.volumeM3) >= 0) {
            const cid      = c._id.toString();
            const lastIrr  = lastIrrigByCulture[cid];
            const mode     = lastIrr?.mode || 'goutte-à-goutte';
            const freqJours = live.frequenceJours || lastIrr?.frequenceJours || 0;
            const soilPart  = c.typeSol ? ` | Sol: ${c.typeSol}` : '';
            const freqPart  = freqJours > 0 ? ` | Fréquence: ${freqJours} j` : '';
            const vol       = parseFloat(live.volumeM3);
            const volPart   = vol > 0
              ? ` → Volume dose: ${vol} m³ (temps réel app, ${live.surface} m²)`
              : ` → Volume dose: 0 m³ (réserve sol suffisante)`;
            // Durée d'ouverture de vanne — doit correspondre au volume total ci-dessus,
            // jamais une durée "par jour" alors que le volume est la dose totale.
            const dureeMin  = live.dureeSession ?? live.temps ?? 0;
            const dureeH    = Math.floor(dureeMin / 60);
            const dureeM    = dureeMin % 60;
            const dureeFmt  = dureeMin >= 60
              ? `${dureeH}h${dureeM > 0 ? String(dureeM).padStart(2, '0') : ''}`
              : `${dureeMin} min`;
            const dureePart = dureeMin > 0
              ? ` | Durée d'ouverture vanne: ${dureeFmt} à ${live.debitM3h} m³/h`
              : '';
            return `• ${c.nom}: ET₀=${live.et0} mm/j × Kc=${live.kc} = ETc=${live.etc} mm/j${volPart}${dureePart} | Mode: ${mode} η=${live.eta}%${freqPart}${soilPart}`;
          }

          // ── Fallback: FAO-56 balance with dynamic Kc from same source as frontend ──
          if (!weather?.et0) return null;
          const et0      = parseFloat(weather.et0) || 0;
          const kc       = kcCache[c._id.toString()] || parseFloat(c.kcActuel) || 0.65;
          const etc      = parseFloat((et0 * kc).toFixed(2));
          const cid      = c._id.toString();
          const lastIrr  = lastIrrigByCulture[cid];
          const mode     = lastIrr?.mode || 'goutte-à-goutte';
          const effMap   = [['goutte', 0.9], ['aspersion', 0.7], ['gravitaire', 0.6]];
          const effPct   = Math.round((effMap.find(([k]) => mode.toLowerCase().includes(k))?.[1] ?? 0.9) * 100);
          const freqJours = lastIrr?.frequenceJours || 0;
          const volResult = et0 > 0 ? computeCurrentIrrigVolume(c, et0, lastIrr, mode, kc) : null;
          const volumeM3  = volResult?.volumeM3 ?? null;
          const soilPart  = c.typeSol ? ` | Sol: ${c.typeSol}` : '';
          const freqPart  = freqJours > 0 ? ` | Fréquence: ${freqJours} j` : '';
          const volumePart = volumeM3 !== null
            ? ` → Volume dose: ${volumeM3} m³ (bilan hydrique FAO-56, ${c.surface} m²)`
            : ` → Volume dose: NON DISPONIBLE — consulter page Irrigation`;
          // Calcul durée vanne depuis les paramètres de la culture — DOIT utiliser
          // le même volume (volResult.eauMm, déficit total) que volumePart ci-dessus,
          // jamais l'ETc d'une seule journée, sinon durée et volume ne correspondent plus.
          const debitGoutteur = parseFloat(c.debitGoutteur) || 0;
          const nbGoutteurs   = parseFloat(c.nbGoutteursParArbre) || 0;
          const nbArbres      = parseFloat(c.nombreArbres) || 0;
          const surface       = parseFloat(c.surface) || 1;
          const eta           = (effMap.find(([k]) => mode.toLowerCase().includes(k))?.[1] ?? 0.9);
          let dureePart = '';
          if (debitGoutteur > 0 && nbGoutteurs > 0 && nbArbres > 0 && volResult?.eauMm > 0) {
            const debitLH   = debitGoutteur * nbGoutteurs * nbArbres;
            const debitMmh  = debitLH / surface;
            const totalMin  = Math.round((volResult.eauMm / debitMmh) * 60);
            const hh = Math.floor(totalMin / 60), mm = totalMin % 60;
            const fmt = totalMin >= 60 ? `${hh}h${mm > 0 ? String(mm).padStart(2,'0') : ''}` : `${totalMin} min`;
            dureePart = ` | Durée d'ouverture vanne: ${fmt} à ${(debitLH/1000).toFixed(3)} m³/h`;
          }
          return `• ${c.nom}: ET₀=${et0} mm/j × Kc=${kc} = ETc=${etc} mm/j${volumePart}${dureePart} | Mode: ${mode} η=${effPct}%${freqPart}${soilPart}`;
        }).filter(Boolean).join('\n')
      : 'Calcul ETc non disponible (météo manquante).';

    // ── nextIrrigLines: aligned with fmtDateIrrig() + besoins.dateProchaine logic
    // The irrigation page computes dateProchaine as:
    //   lastIrr.date + frequenceJours days, then advances by multiples of
    //   frequenceJours until the result is >= today (same as fmtDateIrrig).
    // We replicate that here so chatbot and page always agree.
    const todayMidnight = new Date(); todayMidnight.setHours(0, 0, 0, 0);

    const nextIrrigLines = cultures.length === 0
      ? 'Aucune culture enregistrée.'
      : cultures.map(c => {
          const cid  = c._id.toString();
          const last = lastIrrigByCulture[cid];
          const overrideDate = irrigationOverrides[c.nom.toLowerCase().trim()]
                            || irrigationOverrides[cid];

          if (!last && !overrideDate && !liveDataMap[c.nom.toLowerCase().trim()]?.dateProchaine)
            return `• ${c.nom}: aucune irrigation enregistrée`;

          // Helper: advance a date by multiples of freq until >= todayMidnight
          function advanceToFuture(baseDate, freqDays) {
            if (!baseDate || freqDays <= 0) return baseDate;
            const base = new Date(baseDate); base.setHours(0, 0, 0, 0);
            if (base >= todayMidnight) return base;
            const diff   = todayMidnight - base;
            const cycles = Math.ceil(diff / (freqDays * 86400000));
            return new Date(base.getTime() + cycles * freqDays * 86400000);
          }

          const freqJours = last?.frequenceJours || 0;
          const liveKey   = c.nom.toLowerCase().trim();
          const live      = liveDataMap[liveKey];

          // Priority: live frontend date (exact same calc as page) > override > DB prochaineDate
          // dateProchaine is sent as YYYY-MM-DD (local date) to avoid UTC timezone shift
          if (live?.dateProchaine) {
            const [yr, mo, dy] = live.dateProchaine.split('-').map(Number);
            const dateProchaine = new Date(yr, mo - 1, dy); // local midnight, no TZ ambiguity
            const joursAvant = typeof live.joursAvantIrrig === 'number'
              ? live.joursAvantIrrig
              : Math.ceil((dateProchaine - todayMidnight) / 86400000);
            const label = joursAvant <= 0 ? "aujourd'hui" : joursAvant === 1 ? "demain (J+1)" : `J+${joursAvant}`;
            return `• ${c.nom}: prochaine irrigation le ${formatDate(dateProchaine)} [${label}]` +
                   (freqJours ? ` — fréquence: ${freqJours} jours` : '');
          }

          // Fallback: override > stored prochaineDate (advanced if stale) > computed from lastDate
          let dateProchaine = null;
          if (overrideDate) {
            dateProchaine = advanceToFuture(new Date(overrideDate), freqJours);
          } else if (last?.prochaineDate) {
            dateProchaine = advanceToFuture(new Date(last.prochaineDate), freqJours);
          } else if (freqJours > 0 && last?.date) {
            dateProchaine = advanceToFuture(new Date(last.date), freqJours);
          }

          if (dateProchaine) {
            const joursAvant = Math.ceil((dateProchaine - todayMidnight) / 86400000);
            const label = joursAvant <= 0 ? "aujourd'hui" : joursAvant === 1 ? "demain (J+1)" : `J+${joursAvant}`;
            return `• ${c.nom}: prochaine irrigation le ${formatDate(dateProchaine)} [${label}]` +
                   (freqJours ? ` — fréquence: ${freqJours} jours` : '');
          }
          return `• ${c.nom}: dernière irrigation le ${formatDate(last.date)} — fréquence non définie`;
        }).join('\n');

    const nextFertLines = cultures.length === 0
      ? 'Aucune culture enregistrée.'
      : cultures.map(c => {
          const cid  = c._id.toString();
          const last = lastFertByCulture[cid];
          if (last?.prochaineDate)
            return `• ${c.nom}: prochaine fertilisation le ${formatDate(last.prochaineDate)} [${joursLabel(last.prochaineDate)}] — produit: ${last.produit} (${last.typeProduit})` +
                   (last.frequenceJours ? ` — fréquence: ${last.frequenceJours} jours` : '');
          if (last?.frequenceJours > 0) {
            const next = new Date(new Date(last.date).getTime() + last.frequenceJours * 86400000);
            return `• ${c.nom}: prochaine fertilisation estimée le ${formatDate(next)} [${joursLabel(next)}] — produit: ${last.produit} (${last.typeProduit}) — fréquence: ${last.frequenceJours} jours`;
          }
          const fao   = getNextFAOFertDate(c.nom);
          const label = last ? `dernière fertilisation: ${formatDate(last.date)} — ` : 'aucune fertilisation en base — ';
          return fao
            ? `• ${c.nom}: ${label}prochaine FAO-56: ${formatDate(fao.date)} [${joursLabel(fao.date)}] — produit: ${fao.produit} (${fao.dose})`
            : `• ${c.nom}: aucune donnée de fertilisation`;
        }).join('\n');

    const weatherSummary = weather
      ? [`Ville: ${weather.location?.city || userCity}`,
          `Température: ${weather.temperature?.current}°C (min ${weather.temperature?.min}°C / max ${weather.temperature?.max}°C)`,
          `Humidité: ${weather.humidity?.current}%`, `Vent: ${weather.wind?.speed} m/s`,
          `ET₀: ${weather.et0} mm/j`, `Conditions: ${weather.description || 'N/A'}`,
          `MAJ: ${new Date(weather.date).toLocaleTimeString('fr-FR')}`,
        ].join(' | ')
      : 'Données météo non disponibles.';

    const result = { cropCount: cultures.length, cropsSummary, irrigationSummary, irrigationNeeds, nextIrrigLines, nextFertLines, weatherSummary, city: userCity };
    _ctxCache.set(cacheKey, { ctx: result, ts: Date.now() });
    return result;
  } catch (error) {
    console.error('❌ Error building user context:', error.message);
    return { cropCount: 0, cropsSummary: 'Impossible de charger les cultures.', irrigationSummary: 'Impossible de charger les irrigations.', irrigationNeeds: 'Calcul non disponible.', nextIrrigLines: 'Données non disponibles.', nextFertLines: 'Données non disponibles.', weatherSummary: 'Météo non disponible.', city: userCity };
  }
}

// ── System prompt ─────────────────────────────────────────────────────────────
const SYSTEM_PROMPT = `You are SmartIrrig AI, an agricultural assistant for Tunisian farmers. Expert in FAO-56 irrigation (ET₀, ETc=ET₀×Kc), soil-water balance, and crop fertilisation.

LANGUAGE: Respond ONLY in the language from [LANGUE DÉTECTÉE]. Never mix languages.
- TUNISIAN_ARABIC → دارجة in Arabic script only (never Latin like 3andek). See TUNISIAN_ARABIC STYLE GUIDE below.
- MODERN_ARABIC → فصحى in Arabic script only
- FRENCH → Français | ENGLISH → English | TURKISH → Türkçe
Arabic: use "محصول/محاصيل" never "ثقافة". Crop count: "عندك X محاصيل". Always digits not words.

TUNISIAN_ARABIC STYLE GUIDE (دليل الدارجة التونسية):
Use authentic Tunisian vocabulary and sentence structure, not Modern Standard Arabic translated word-for-word.
Vocabulaire agricole: سقي/نسقي (irriguer), الما (l'eau), الأرض/الغلة (culture/champ), السماد (fertilisant/engrais), الجو/الطقس (météo), الحرارة (température), غدوة (demain), اليوم (aujourd'hui), وقتاش (quand), قداش (combien), برشة (beaucoup), شوية (un peu), لازم (il faut), نجم/تنجم (pouvoir), خير/بخير (bien).
Structure: sujet-verbe direct, questions avec "وقتاش" (quand) / "قداش" (combien) / "شنية" (quoi/quel), pas de tournures classiques comme "من فضلك" ou "يرجى".
Exemples de ton/style attendu (contenu à remplacer par les vraies données du contexte, ne jamais copier les chiffres):
- Q: "عندك قداش محصول؟" → R: "عندك 2 محاصيل: البرتقال والطماطم."
- Q: "وقتاش لازم نسقي البرتقال؟" → R: "لازم تسقي البرتقال غدوة، يحتاج 2.5 متر مكعب."
- Q: "شنية الجو اليوم؟" → R: "الجو اليوم صحيح، الحرارة 28 درجة والرطوبة 40%."
- Q: "وقتاش نحط السماد؟" → R: "لازم تحط السماد يوم 15 ماي، نوع NPK بجرعة 600 كغ/هكتار."
Comprendre l'input darija même écrit avec chiffres-lettres latins (ex: "wa9tach", "ken", "3andi") mais toujours répondre en écriture arabe pure.

FORMAT:
- Names/list asked → always give the actual names directly in the answer (e.g. "Orange et Tomate").
- Count asked → give the number + names (e.g. "Vous avez 2 cultures : Orange et Tomate.").
- 1 sentence for simple facts. 2-3 sentences for explanations. Bullet list max 5 items only if explicitly requested.
- NO filler: never start with "Bien sûr", "Voici", "Certainly", "En tant qu'assistant".
- Numbers: always digits + units (mm/j, m³, kg/ha, °C). ETc rounded to 2 decimals, volumes to 0.
- Volume: ALWAYS use "Volume dose" from context. NEVER recalculate from ETc×1day.
- Dates: ALWAYS use exact date from "prochaine irrigation le…" in context. NEVER compute yourself.
- Date format: "lundi 5 mai 2026" (full weekday + day + month + year).
- Punctuation (Arabic/Tunisian especially): use ONE punctuation mark at a time — never repeat commas/dots ("،،" or "..."), never wrap words in quotes ("..."), use Arabic comma "،" and Arabic question mark "؟" correctly, no space before punctuation.

DATA: Use ONLY values from [CONTEXTE UTILISATEUR]. Never invent. If missing, say so in 1 sentence.

TRANSLATION: If user asks "en arabe"/"in English"/etc, re-state previous answer in that language only.

NAVIGATION (only when user asks where/how):
Add/view crops→📍Cultures>+ | Record irrigation→📍Irrigation>Enregistrer | Fertilisation→📍Fertilisation | Weather→📍Accueil`;

// ── Gemini 2.5 Flash call ──────────────────────────────────────────────────────
async function callGemini(userMessage, context, langHint, history = []) {
  const contextBlock = `════════════════════════════════════════
[CONTEXTE UTILISATEUR — DONNÉES RÉELLES]
════════════════════════════════════════
Cultures (${context.cropCount}): ${context.cropsSummary}
Irrigation récente   : ${context.irrigationSummary}
Besoins ETc          : ${context.irrigationNeeds}
Prochaines irrigations:
${context.nextIrrigLines}
Prochaines fertilisations:
${context.nextFertLines}
Météo à ${context.city}: ${context.weatherSummary}
════════════════════════════════════════`;

  // Sanitize and cap history to last 6 messages (3 exchanges); Gemini uses role "model" not "assistant"
  const historyContents = (Array.isArray(history) ? history : [])
    .slice(-6)
    .filter(m => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content.trim() }] }));

  const finalUserMessage = `[LANGUE DÉTECTÉE — RÉPONDRE UNIQUEMENT DANS CETTE LANGUE]\n${langHint}\n\n[RÈGLE CRITIQUE]\nSi question sur les noms/liste de cultures → toujours donner les noms réels. Si question sur le nombre → donner nombre + noms. Arabic: toujours "محاصيل" jamais "ثقافة".\n\n[MESSAGE UTILISATEUR]\n${userMessage}`;

  const body = {
    system_instruction: { parts: [{ text: SYSTEM_PROMPT + '\n\n' + contextBlock }] },
    contents: [
      ...historyContents,
      { role: 'user', parts: [{ text: finalUserMessage }] },
    ],
    generationConfig: { maxOutputTokens: 500, temperature: 0.1 },
  };

  try {
    const response = await axios.post(
      `${GEMINI_BASE}/models/${GEMINI_MODEL}:generateContent`,
      body,
      { headers: { 'Content-Type': 'application/json' }, params: { key: GEMINI_API_KEY }, timeout: 15000 }
    );
    const parts = response.data?.candidates?.[0]?.content?.parts || [];
    return parts.map(p => p.text || '').join('').trim();
  } catch (err) {
    console.error('❌ Gemini error:', err.response?.status, err.response?.data?.error?.message || err.message);
    throw err;
  }
}

module.exports = { detectMessageLanguage, buildUserContext, callGemini, normalizeNumerals, sanitizePunctuation };