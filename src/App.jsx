import React, { useState, useEffect, useRef } from 'react';
import { initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged } from 'firebase/auth';
import { getFirestore, collection, addDoc, query, where, orderBy, limit, onSnapshot, serverTimestamp, doc, getDoc, setDoc, deleteDoc, updateDoc, getDocs, deleteField } from 'firebase/firestore';

// 1. Configuracion de Firebase
const firebaseConfig = {
  apiKey: "AIzaSyCEi-f72oL1fTChwwRUpcSeinlw7UNcZS4",
  authDomain: "jornadas-interdisciplinarias.firebaseapp.com",
  projectId: "jornadas-interdisciplinarias",
  storageBucket: "jornadas-interdisciplinarias.firebasestorage.app",
  messagingSenderId: "287626539535",
  appId: "1:287626539535:web:d54f256189f8fd2c61e97a",
  measurementId: "G-N9HCXE93CT"
};

const RECAPTCHA_ENTERPRISE_SITE_KEY =
  import.meta.env.VITE_RECAPTCHA_SITE_KEY || '6LebdTEuAAAAAPzoszHSf4x-HKznhUCBnONCTHur';

const app = initializeApp(firebaseConfig);

// Firebase App Check con Fraud Defense (reCAPTCHA Enterprise) antes de inicializar Auth/Firestore
if (typeof window !== 'undefined') {
  if (import.meta.env.DEV && import.meta.env.VITE_APPCHECK_DEBUG_TOKEN) {
    self.FIREBASE_APPCHECK_DEBUG_TOKEN =
      import.meta.env.VITE_APPCHECK_DEBUG_TOKEN === 'true'
        ? true
        : import.meta.env.VITE_APPCHECK_DEBUG_TOKEN;
  }
  initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(RECAPTCHA_ENTERPRISE_SITE_KEY),
    isTokenAutoRefreshEnabled: true
  });
}

const auth = getAuth(app);
const db = getFirestore(app);
const provider = new GoogleAuthProvider();

// Enlaces de Google Drive y Google Docs
const DRIVE_REPO_URL = [
  'https://drive.google.com/drive/folders/',
  '1E-9JMFs1ot4Y1Omp_OJSbcl3Ilu',
  '_PfH3'
].join('');

const CHATS_FOLDER_URL = [
  'https://drive.google.com/drive/folders/',
  '1dY_-8UTXaqdgxPiLWlsCgx461G08',
  '-hIh'
].join('');

const DEFAULT_GENERAL_CHAT_DOC_URL = [
  'https://docs.google.com/document/d/',
  '10Y7r4XoPMo_L9DC35ejvKCJ53NxeD',
  '-k4jZO4x9w_I0w/edit?usp=drivesdk'
].join('');

const DEFAULT_SALAS_CHAT_DOC_URL = [
  'https://docs.google.com/document/d/',
  '13kZdUmplKvgboCANWE0IgbOUlRNrt',
  'fBROJhz0LGZ-aI/edit?usp=drivesdk'
].join('');

const MAX_MSG_LENGTH = 1000;
const LIVE_CHAT_LIMIT = 150;
const NEWS_CACHE_TTL_MS = 30 * 60 * 1000;
const NEWS_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const NEWS_MAX_PER_AXIS = 12;
const NEWS_MAX_PER_SOURCE_AXIS = 2;
const NEWS_MAX_PER_SOURCE_GLOBAL = 10;
const NEWS_LEAD_CHAR_LIMIT = 260;
const NEWS_SNIPPET_CHAR_LIMIT = 300;
const AUTO_ARCHIVE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const NEWS_STORAGE_KEY = "jifadecs_2027_rss_cache_v4";
const ARCHIVE_CHECK_STORAGE_KEY = "jifadecs_2027_last_archive_check_v3";

const ADMIN_EMAILS = [
  'juliangallegos9057@gmail.com',
  'jifadecs@gmail.com'
];

// Normalizador de texto sin regex complejas: minusculas y sin tildes
const normalizeText = (str) => {
  if (!str || typeof str !== 'string') return '';
  return str
    .toLowerCase()
    .replace(/á/g, 'a')
    .replace(/é/g, 'e')
    .replace(/í/g, 'i')
    .replace(/ó/g, 'o')
    .replace(/ú/g, 'u')
    .replace(/ü/g, 'u');
};

// Generador de hash determinista Argon/FNV-1a para integridad de IDs y cache
const createDeterministicHash = (input) => {
  const clean = normalizeText(input);
  let hash = 0x811c9dc5;
  for (let i = 0; i < clean.length; i++) {
    hash ^= clean.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return 'argon-' + (hash >>> 0).toString(16);
};

// Limpiador de HTML sin expresiones regulares complejas
const stripHtml = (html) => {
  if (!html || typeof html !== 'string') return '';
  let text = '';
  let insideTag = false;
  for (let i = 0; i < html.length; i++) {
    const ch = html[i];
    if (ch === '<') {
      insideTag = true;
      text += ' ';
    } else if (ch === '>') {
      insideTag = false;
      text += ' ';
    } else if (!insideTag) {
      text += ch;
    }
  }
  return text
    .split('&nbsp;').join(' ')
    .split('&amp;').join('&')
    .split('&quot;').join('"')
    .split('&#39;').join("'")
    .split(/\s+/).join(' ')
    .trim();
};

// Extrae enlace directo si viene dentro del HTML de Google News
const extractRealUrlFromHtml = (htmlString, rawLink) => {
  if (rawLink && typeof rawLink === 'string' && !rawLink.includes('news.google.com')) {
    return rawLink.trim();
  }
  if (typeof htmlString === 'string') {
    const marker = 'href="http';
    const startIdx = htmlString.indexOf(marker);
    if (startIdx !== -1) {
      const urlStart = startIdx + 6;
      const urlEnd = htmlString.indexOf('"', urlStart);
      if (urlEnd !== -1) {
        const extracted = htmlString.slice(urlStart, urlEnd).trim();
        if (!extracted.includes('news.google.com')) {
          return extracted;
        }
      }
    }
  }
  return rawLink && typeof rawLink === 'string' ? rawLink.trim() : '';
};

// Normalizador de listas de correos autorizados (trim + minusculas + deduplicacion)
const normalizeEmailList = (emails) => {
  if (!Array.isArray(emails)) return [];
  return Array.from(
    new Set(
      emails
        .filter((e) => typeof e === 'string')
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e.length > 0 && e.includes('@'))
    )
  ).slice(0, 100);
};

// Validador de seguridad para URLs de Google Docs / Drive
const isValidGoogleUrl = (urlString) => {
  if (!urlString || typeof urlString !== 'string') return false;
  const trimmed = urlString.trim();
  if (trimmed.length > 500 || /\s/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'docs.google.com' || parsed.hostname === 'drive.google.com')
    );
  } catch {
    return false;
  }
};

const EXCLUDED_NEWS_URL_SEGMENTS = [
  '/policiales/', '/policial/', '/policia/', '/seguridad/', '/judiciales/',
  '/deportes/', '/deporte/', '/espectaculos/', '/espectaculo/',
  '/horoscopo/', '/farandula/', '/clima/', '/tiempo/',
  '/pais/', '/mundo/', '/internacionales/', '/internacional/'
];

// Validador estricto de enlace de articulo: rechaza portadas generales, redirects de Google News y secciones policiales/deportes
const getDirectArticleUrl = (urlString) => {
  if (!urlString || typeof urlString !== 'string') return '';
  const trimmed = urlString.trim();
  if (!trimmed || trimmed === '#' || trimmed.includes('news.google.com')) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    let cleanPath = parsed.pathname || '';
    while (cleanPath.endsWith('/')) {
      cleanPath = cleanPath.slice(0, -1);
    }
    if (!cleanPath || cleanPath.length < 4) {
      return '';
    }
    const genericPaths = ['/index.html', '/home', '/inicio', '/portada', '/noticias', '/secciones'];
    if (genericPaths.includes(cleanPath.toLowerCase())) {
      return '';
    }
    const lowerPath = `${cleanPath.toLowerCase()}/`;
    if (EXCLUDED_NEWS_URL_SEGMENTS.some((seg) => lowerPath.includes(seg))) {
      return '';
    }
    return canonicalizeArticleUrl(trimmed);
  } catch {
    return '';
  }
};

const NEWS_DOMAIN_MAP = {
  'rionegro.com.ar': 'Diario Río Negro',
  'anroca.com.ar': 'ANRoca',
  'mejorinformado.com': 'Mejor Informado',
  'elcordillerano.com.ar': 'El Cordillerano',
  'anbariloche.com.ar': 'ANBariloche',
  'adnrionegro.com.ar': 'ADN Río Negro',
  'noticiasnet.com.ar': 'NoticiasNet',
  'lmcipolletti.com': 'LM Cipolletti',
  'lmcipolletti.com.ar': 'LM Cipolletti',
  'lmneuquen.com': 'LM Neuquén',
  'mase.lmneuquen.com': 'Más Energía',
  'masp.lmneuquen.com': 'Más Producción',
  'realidadsm.com': 'Realidad SM',
  'eldiarioar.com': 'elDiarioAR',
  'movimientoalternativa.com.ar': 'Movimiento Alternativa',
  'zapalaya.com.ar': 'Zapala Ya',
  'fuego24.com': 'Fuego 24',
  'damenoticias.com': 'Paralelo Sur',
  'diarioandino.com.ar': 'Diario Andino',
  'elperiodicoderincon.com.ar': 'El Periódico de Rincón',
  'laangosturadigital.com.ar': 'La Angostura Digital',
  'diariamenteneuquen.com.ar': 'Diariamente Neuquén',
  'neuquenalinstante.com.ar': 'Neuquén al Instante',
  'elcomahueonline.com': 'El Comahue Online',
  'neuquenonline.com.ar': 'Neuquén Online',
  'neuquen24horas.com': 'Neuquén 24 Horas',
  'alertadigital.ar': 'Alerta Digital',
  'neuquendigitalnoticias.com.ar': 'Neuquén Digital Noticias',
  'neuquenweb.com': 'Neuquén Web',
  'neuqueninforma.gob.ar': 'Neuquén Informa',
  'cutralcoalinstante.com': 'Cutral Co al Instante',
  'hechosdezapala.com': 'Hechos de Zapala',
  'limaynoticias.com': 'Limay Noticias',
  'vdmnoticias.com': 'VDM Noticias',
  'riocoloradoinforma.com.ar': 'Río Colorado Informa',
  'vivoinformado.com.ar': 'Vivo Informado',
  'hoyvallemedio.ar': 'Hoy Valle Medio',
  'barilochedigital.com': 'Bariloche Digital',
  'cipollettidigital.com.ar': 'Cipolletti Digital',
  'cipo360.com.ar': 'Cipo 360',
  'diariolapalabra.com.ar': 'Diario La Palabra',
  'estoquepasa.com.ar': 'Esto Que Pasa',
  'loprincipal.com.ar': 'Lo Principal',
  'gnrnoticias.com': 'GNR Noticias',
  'canal10.com.ar': 'Canal 10 Río Negro',
  'agencia.farco.org.ar': 'Agencia Farco',
  'vacamuerta.ar': 'VacaMuerta.ar'
};

const NON_LOCAL_NEWS_DOMAINS = new Set(['eldiarioar.com', 'agencia.farco.org.ar']);
const LOCAL_RN_NQ_DOMAINS = new Set(
  Object.keys(NEWS_DOMAIN_MAP).filter((d) => !NON_LOCAL_NEWS_DOMAINS.has(d))
);
const LOCAL_RN_NQ_SOURCE_NAMES = new Set(
  Array.from(LOCAL_RN_NQ_DOMAINS).map((d) => NEWS_DOMAIN_MAP[d])
);

const extractUrlHost = (urlString) => {
  try {
    let host = new URL(urlString).hostname.toLowerCase();
    if (host.startsWith('www.')) host = host.slice(4);
    return host;
  } catch {
    return '';
  }
};

// Mapeo de nombres de medios segun dominio
const resolveSourceFromUrl = (urlString, fallbackSource) => {
  const host = extractUrlHost(urlString);
  if (host && NEWS_DOMAIN_MAP[host]) return NEWS_DOMAIN_MAP[host];
  return fallbackSource || 'Medio Regional';
};

const isLocalRnNqSource = (urlString, sourceName) => {
  const host = extractUrlHost(urlString);
  if (host && LOCAL_RN_NQ_DOMAINS.has(host)) return true;
  return LOCAL_RN_NQ_SOURCE_NAMES.has(sourceName || '');
};

// Ciudades, poblados y referencias territoriales de Rio Negro y Neuquen
const rnNqTerritoryTerms = [
  'rio negro', 'neuquen', 'rionegrino', 'rionegrina', 'neuquino', 'neuquina',
  'alto valle', 'valle medio', 'linea sur', 'comahue', 'norpatagonia',
  'golfo san matias', 'vaca muerta', 'fiske menuco', 'rio limay', 'rio colorado',
  'general roca', 'cipolletti', 'bariloche', 'san carlos de bariloche', 'viedma',
  'allen', 'villa regina', 'cinco saltos', 'catriel', 'choele choel',
  'chimpay', 'belisle', 'luis beltran', 'darwin', 'coronel gomez', 'cervantes',
  'ingeniero jacobacci', 'jacobacci', 'maquinchao', 'los menucos', 'sierra grande',
  'las grutas', 'san antonio oeste', 'san antonio este', 'el bolson', 'dina huapi',
  'comallo', 'pilcaniyeu', 'valcheta', 'general conesa', 'guardia mitre',
  'campo grande', 'sargento vidal', 'barda del medio', 'contralmirante cordero',
  'fernandez oro', 'cerro policia', 'aguada guzman', 'mencue', 'el cuy',
  'sierra colorada', 'ramos mexia', 'clemente onelli', 'mainque', 'ingeniero huergo',
  'general godoy', 'chichinales', 'valle azul', 'lamarque', 'pomona',
  'plottier', 'centenario', 'senillosa', 'vista alegre', 'cutral co', 'plaza huincul',
  'zapala', 'san martin de los andes', 'villa la angostura', 'junin de los andes',
  'chos malal', 'rincon de los sauces', 'anelo', 'villa pehuenia', 'moquehue',
  'alumine', 'loncopue', 'las lajas', 'picun leufu', 'piedra del aguila', 'el chocon',
  'villa el chocon', 'las ovejas', 'andacollo', 'huinganco', 'taquimilan', 'el huecu',
  'mariano moreno', 'las coloradas', 'caviahue', 'copahue', 'buta ranquil',
  'barrancas', 'sauzal bonito', 'san patricio del chanar', 'el cholar', 'tricao malal',
  'unco', 'fadecs', 'unter', 'aten', 'adunc', 'soyem', 'calcatreu', 'alpat'
];

// Otras provincias y ciudades fuera de Rio Negro y Neuquen
const excludedOtherProvincesAndCities = [
  'provincia de buenos aires', 'caba', 'capital federal', 'amba', 'conurbano', 'la plata',
  'mar del plata', 'bahia blanca', 'cordoba', 'rosario', 'santa fe', 'mendoza',
  'tucuman', 'salta', 'jujuy', 'chubut', 'rawson', 'trelew', 'puerto madryn',
  'comodoro rivadavia', 'esquel', 'santa cruz', 'rio gallegos', 'el calafate',
  'tierra del fuego', 'ushuaia', 'rio grande', 'la pampa', 'santa rosa',
  'general pico', 'san luis', 'san juan', 'la rioja', 'catamarca',
  'santiago del estero', 'chaco', 'resistencia', 'formosa', 'misiones',
  'posadas', 'corrientes', 'entre rios', 'parana',
  'patagones', 'carmen de patagones', 'puerto montt', 'osorno', 'temuco', 'chile'
];

// Palabras prohibidas globales (evaluadas con limite de palabra para evitar falsos positivos como "aprobo" vs "robo")
const globalExclusions = [
  'accidente', 'choque', 'choco', 'colision', 'siniestro vial', 'volco', 'vuelco',
  'muerto', 'fallecio', 'fallecido', 'fatal',
  'policial', 'policiales', 'policia', 'gendarmeria', 'prefectura',
  'detenido', 'detenidos', 'detuvieron', 'comisaria', '911',
  'robo', 'robos', 'robaron', 'asalto', 'asaltaron', 'hurto', 'fuga', 'escapo', 'profugo',
  'allanan', 'allanar', 'allanaron', 'allanamiento', 'secuestraron', 'pedido de captura',
  'machete', 'machetazos', 'golpear', 'disparo', 'balazo', 'tiroteo', 'armas', 'municiones',
  'crimen', 'homicidio', 'autopsia', 'estafa', 'narcotrafico', 'narco', 'narcomenudeo',
  'estupefacientes', 'cocaina', 'marihuana', 'abuso infantil', 'abuso sexual',
  'abusar', 'violar', 'violacion', 'condenado', 'condenaron', 'prision',
  'prision preventiva', 'imputado', 'imputados', 'tobillera',
  'incendio', 'incendios', 'fuego arraso', 'controles sobre el fuego',
  'pronostico del tiempo', 'alerta meteorologico', 'meteorologico', 'tornado', 'temporal',
  'futbol', 'colapinto', 'superliga', 'copa libertadores', 'primera division',
  'torneo', 'campeonato', 'campeones', 'campeonas',
  'torneo apertura', 'torneo clausura', 'boca juniors', 'river plate', 'seleccion argentina',
  'papa francisco', 'vaticano', 'espectaculo', 'espectaculos', 'famosos', 'farandula',
  'horoscopo', 'gran hermano', 'quiniela', 'loteria', 'telekino',
  'cajas navidenas', 'navidad solidaria', 'papa noel',
  'cayo al arroyo', 'cayo al canal', 'rescataron', 'ahogado', 'buscan a',
  'ambulancia', 'herido', 'heridos', 'heridas', 'lesionado', 'lesionados', 'lesionadas', 'hospitalizaron'
];

const NEWS_WORD_REGEX_CACHE = new Map();
const hasWordTerm = (normText, term) => {
  if (!normText) return false;
  let re = NEWS_WORD_REGEX_CACHE.get(term);
  if (!re) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    re = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`);
    NEWS_WORD_REGEX_CACHE.set(term, re);
  }
  return re.test(normText);
};

const isRnOrNqNews = (normTitle, normLead, sourceName, urlString = '') => {
  if (rnNqTerritoryTerms.some((term) => hasWordTerm(normTitle, term))) {
    return true;
  }
  if (excludedOtherProvincesAndCities.some((other) => hasWordTerm(normTitle, other))) {
    return false;
  }
  if (rnNqTerritoryTerms.some((term) => hasWordTerm(normLead, term))) {
    return true;
  }
  if (excludedOtherProvincesAndCities.some((other) => hasWordTerm(normLead, other))) {
    return false;
  }
  if (isLocalRnNqSource(urlString, sourceName)) {
    return true;
  }
  const normSource = normalizeText(sourceName || '');
  return rnNqTerritoryTerms.some((term) => hasWordTerm(normSource, term));
};

const PREFIX_NEWS_TERMS = new Set([
  'extractiv', 'feminism', 'hacina', 'trabajador', 'despido', 'alquiler', 'mineria', 'minero', 'minera'
]);
const NEWS_PREFIX_REGEX_CACHE = new Map();

const hasStrictNewsTerm = (normText, term) => {
  if (PREFIX_NEWS_TERMS.has(term)) {
    let re = NEWS_PREFIX_REGEX_CACHE.get(term);
    if (!re) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      re = new RegExp(`(?:^|[^a-z0-9])${escaped}`);
      NEWS_PREFIX_REGEX_CACHE.set(term, re);
    }
    return re.test(normText);
  }
  return hasWordTerm(normText, term);
};

const canonicalizeArticleUrl = (urlString) => {
  if (!urlString || typeof urlString !== 'string') return '';
  try {
    const parsed = new URL(urlString.trim());
    const trackingParams = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid'];
    trackingParams.forEach((p) => parsed.searchParams.delete(p));
    parsed.hash = '';
    const cleanPath = (parsed.pathname || '').replace(/\/+$/, '');
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${cleanPath}${parsed.search}`;
  } catch {
    return urlString.trim().toLowerCase();
  }
};

const matchesCategoryStrictly = (realTitle, realDesc, sourceName, category, urlString = '') => {
  const normTitle = normalizeText(realTitle);
  const normLead = normalizeText((realDesc || '').slice(0, NEWS_LEAD_CHAR_LIMIT));
  const normText = `${normTitle} ${normLead}`.trim();

  for (const badWord of globalExclusions) {
    if (hasWordTerm(normText, badWord)) return false;
  }

  if (!isRnOrNqNews(normTitle, normLead, sourceName, urlString)) {
    return false;
  }

  if (category === 'Extractivismo y Minería') {
    const coreResource = [
      'extractiv', 'mineria', 'minero', 'minera', 'fracking', 'hidrocarburo', 'hidrocarburos',
      'petroleo', 'petrolera', 'petrolero', 'litio', 'uranio', 'oleoducto', 'vaca muerta',
      'golfo san matias', 'megamineria', 'calcatreu', 'represa', 'gasoducto', 'gnl', 'lng'
    ];
    const socialImpact = [
      'agua', 'comunidad', 'ambiental', 'socioambiental', 'contaminacion', 'derrame',
      'territorio', 'audiencia', 'asamblea', 'vecinos', 'rechazo', 'impacto',
      'explotacion', 'pasivo', 'recurso', 'inversion', 'aprobacion', 'proyecto', 'sismo',
      'exportacion', 'regalias', 'produccion'
    ];
    return coreResource.some(w => hasStrictNewsTerm(normTitle, w)) && socialImpact.some(w => hasStrictNewsTerm(normText, w));
  }

  if (category === 'Desigualdades Socio-Territoriales') {
    const titleOrCoreTerms = [
      'pobreza', 'indigencia', 'desigualdad', 'alquiler', 'alquileres', 'vivienda', 'viviendas', 'habitacional',
      'barrio popular', 'barrios populares', 'toma de tierra', 'toma de tierras', 'asentamiento',
      'tarifazo', 'servicios basicos', 'acceso al agua', 'agua potable', 'canasta basica',
      'hacina', 'loteo', 'loteos', 'emergencia habitacional', 'neuquen habita', 'ipvu', 'ippv',
      'desalojo', 'desalojos', 'comedor comunitario', 'comedores comunitarios', 'cloacas',
      'red de gas', 'boleto estudiantil', 'emergencia alimentaria', 'soluciones habitacionales'
    ];
    const supportTerms = ['tarifas', 'vulnerabilidad', 'transporte publico', 'obras publicas', 'infraestructura'];
    return titleOrCoreTerms.some(w => hasStrictNewsTerm(normTitle, w)) || (
      titleOrCoreTerms.some(w => hasStrictNewsTerm(normText, w)) &&
      (supportTerms.some(w => hasStrictNewsTerm(normTitle, w)) || titleOrCoreTerms.filter(w => hasStrictNewsTerm(normText, w)).length >= 2)
    );
  }

  if (category === 'Configuraciones y Reformas Laborales') {
    const strongLaborTerms = [
      'reforma laboral', 'precarizacion', 'despido', 'sindicato', 'gremio', 'gremios',
      'paritaria', 'paritarias', 'huelga', 'paro', 'paro docente', 'convenio colectivo',
      'flexibilizacion', 'estabilidad laboral', 'preventivo de crisis', 'conflicto laboral',
      'reclamo salarial', 'desdoblamiento salarial', 'juicio laboral', 'juicios laborales',
      'pase a planta', 'aumento salarial', 'bono', 'descuentos sindicales',
      'ate', 'unter', 'aten', 'adunc', 'soyem'
    ];
    const generalLaborTerms = ['trabajador', 'salarios', 'salarial', 'empleo', 'laboral', 'laborales'];
    const electoralNoise = ['candidata', 'candidato', 'campana electoral', 'intendenta', 'elecciones'];
    if (electoralNoise.some(w => hasStrictNewsTerm(normTitle, w)) && !strongLaborTerms.some(w => hasStrictNewsTerm(normTitle, w))) {
      return false;
    }
    return strongLaborTerms.some(w => hasStrictNewsTerm(normTitle, w)) || (
      strongLaborTerms.some(w => hasStrictNewsTerm(normText, w)) &&
      generalLaborTerms.some(w => hasStrictNewsTerm(normText, w))
    );
  }

  if (category === 'Políticas de Inversión (RIGI / Súper RIGI)') {
    const rigiTerms = ['rigi', 'super rigi', 'regimen de incentivo', 'grandes inversiones', 'adhesion al rigi'];
    const investmentContext = [
      'inversion', 'inversiones', 'proyecto', 'proyectos', 'aprobacion', 'aprobo',
      'ley', 'senado', 'diputados', 'petroleo', 'gas', 'energia', 'mineria',
      'vaca muerta', 'gnl', 'lng', 'oleoducto', 'gasoducto'
    ];
    const electoralNoise = ['elecciones', 'presupuesto 2027', 'votar'];
    if (rigiTerms.some(w => hasStrictNewsTerm(normTitle, w))) return true;
    if (electoralNoise.some(w => hasStrictNewsTerm(normTitle, w))) return false;
    return rigiTerms.some(w => hasStrictNewsTerm(normText, w)) && investmentContext.some(w => hasStrictNewsTerm(normTitle, w));
  }

  if (category === 'Perspectiva de Género') {
    const genderTerms = [
      'perspectiva de genero', 'violencia de genero', 'violencia machista', 'feminism',
      'disidencia', 'diversidad sexual', 'lgbti', 'lgbtiq', 'trans', 'travesti', 'tareas de cuidado',
      'patriarcado', 'femicidio', 'aborto', 'esi', 'paridad de genero', 'ni una menos', '8m',
      'cupo laboral trans'
    ];
    return genderTerms.some(w => hasStrictNewsTerm(normTitle, w)) ||
      genderTerms.filter(w => hasStrictNewsTerm(normText, w)).length >= 2;
  }

  if (category === 'UNCo (Fiske Menuco / Neuquén)') {
    const uncoTerms = [
      'unco', 'universidad nacional del comahue', 'universidad del comahue',
      'fadecs', 'fiske menuco', 'adunc', 'fuco', 'facultad de derecho y ciencias sociales'
    ];
    return uncoTerms.some(w => hasStrictNewsTerm(normText, w));
  }

  return false;
};

// Repertorio Historico de Boletin Oficial e InfoLEG con URLs modernas de argentina.gob.ar/normativa (carga instantanea sin bloqueos)
const officialGazetteNorms = [
  {
    id: 'bo-nk-1',
    period: 'Néstor Kirchner y Cristina Fernández (2003-2015)',
    normType: 'Ley 25.877',
    title: 'Ley 25.877 - Régimen de Ordenamiento Laboral y Negociación Colectiva (Derogación de la Ley Banelco)',
    date: '19 Mar 2004',
    axis: 'Configuraciones y Reformas Laborales',
    summary: 'Deroga la Ley 25.250 de flexibilización laboral, restablece la ultraactividad de los convenios colectivos y fortalece el poder de negociación paritaria de los trabajadores.',
    url: 'https://www.argentina.gob.ar/normativa/nacional/ley-25877-93595/texto',
    boUrl: 'https://www.argentina.gob.ar/normativa/nacional/ley-25877-93595'
  },
  {
    id: 'bo-nk-2',
    period: 'Néstor Kirchner y Cristina Fernández (2003-2015)',
    normType: 'Ley 26.160',
    title: 'Ley 26.160 - Emergencia en Materia de Posesión y Propiedad de Tierras Indígenas',
    date: '23 Nov 2006',
    axis: 'Desigualdades Socio-Territoriales',
    summary: 'Suspende la ejecución de sentencias de desalojo y ordena el relevamiento técnico-jurídico-catastral de las tierras ocupadas tradicionalmente por comunidades indígenas.',
    url: 'https://www.argentina.gob.ar/normativa/nacional/ley-26160-122499/texto',
    boUrl: 'https://www.argentina.gob.ar/normativa/nacional/ley-26160-122499'
  },
  {
    id: 'bo-cfk-1',
    period: 'Néstor Kirchner y Cristina Fernández (2003-2015)',
    normType: 'Ley 26.485',
    title: 'Ley 26.485 - Protección Integral para Prevenir, Sancionar y Erradicar la Violencia contra las Mujeres',
    date: '01 Abr 2009',
    axis: 'Perspectiva de Género',
    summary: 'Tipifica las violencias física, psicológica, sexual, económica, patrimonial y simbólica, transformando el marco jurídico de protección de derechos y relaciones de género.',
    url: 'https://www.argentina.gob.ar/normativa/nacional/ley-26485-152155/texto',
    boUrl: 'https://www.argentina.gob.ar/normativa/nacional/ley-26485-152155'
  },
  {
    id: 'bo-cfk-2',
    period: 'Néstor Kirchner y Cristina Fernández (2003-2015)',
    normType: 'DNU 1602/2009',
    title: 'Decreto 1602/2009 - Creación de la Asignación Universal por Hijo para Protección Social (AUH)',
    date: '29 Oct 2009',
    axis: 'Desigualdades Socio-Territoriales',
    summary: 'Extiende las asignaciones familiares a trabajadores no registrados y desocupados, reconfigurando la política social y el piso de ingresos de la niñez.',
    url: 'https://www.argentina.gob.ar/normativa/nacional/decreto-1602-2009-159466/texto',
    boUrl: 'https://www.argentina.gob.ar/normativa/nacional/decreto-1602-2009-159466'
  },
  {
    id: 'bo-cfk-3',
    period: 'Néstor Kirchner y Cristina Fernández (2003-2015)',
    normType: 'Ley 26.741',
    title: 'Ley 26.741 - Soberanía Hidrocarburífera de la República Argentina y Expropiación del 51% de YPF',
    date: '04 May 2012',
    axis: 'Extractivismo y Minería',
    summary: 'Declara de interés público nacional el autoabastecimiento de hidrocarburos y recupera el control estatal de YPF, impulsando el desarrollo a gran escala de Vaca Muerta en Neuquén y Río Negro.',
    url: 'https://www.argentina.gob.ar/normativa/nacional/ley-26741-196894/texto',
    boUrl: 'https://www.argentina.gob.ar/normativa/nacional/ley-26741-196894'
  },
  {
    id: 'bo-cfk-4',
    period: 'Néstor Kirchner y Cristina Fernández (2003-2015)',
    normType: 'Ley 26.743',
    title: 'Ley 26.743 - Derecho a la Identidad de Género de las Personas',
    date: '23 May 2012',
    axis: 'Perspectiva de Género',
    summary: 'Reconoce el derecho a la identidad de género autopercibida sin requisitos patologizantes ni judiciales y garantiza el acceso integral a la salud.',
    url: 'https://www.argentina.gob.ar/normativa/nacional/ley-26743-197860/texto',
    boUrl: 'https://www.argentina.gob.ar/normativa/nacional/ley-26743-197860'
  },
  {
    id: 'bo-mm-1',
    period: 'Mauricio Macri (2015-2019)',
    normType: 'DNU 267/2015',
    title: 'Decreto 267/2015 - Creación del ENACOM y Modificación de la Ley de Servicios de Comunicación Audiovisual',
    date: '29 Dic 2015',
    axis: 'Desigualdades Socio-Territoriales',
    summary: 'Modifica por Decreto de Necesidad y Urgencia los límites a la concentración de licencias de medios y altera la estructura regulatoria de la Ley 26.522.',
    url: 'https://www.argentina.gob.ar/normativa/nacional/decreto-267-2015-257461/texto',
    boUrl: 'https://www.argentina.gob.ar/normativa/nacional/decreto-267-2015-257461'
  },
  {
    id: 'bo-mm-2',
    period: 'Mauricio Macri (2015-2019)',
    normType: 'DNU 70/2017',
    title: 'Decreto 70/2017 - Modificación de la Ley de Migraciones 25.871',
    date: '27 Ene 2017',
    axis: 'Desigualdades Socio-Territoriales',
    summary: 'Endurece los controles migratorios y crea un procedimiento sumarísimo de expulsión, restringiendo garantías de defensa (posteriormente derogado en 2021).',
    url: 'https://www.argentina.gob.ar/normativa/nacional/decreto-70-2017-271245/texto',
    boUrl: 'https://www.argentina.gob.ar/normativa/nacional/decreto-70-2017-271245'
  },
  {
    id: 'bo-mm-3',
    period: 'Mauricio Macri (2015-2019)',
    normType: 'Ley 27.426',
    title: 'Ley 27.426 - Reforma Previsional y Modificación de la Fórmula de Movilidad Jubilatoria',
    date: '28 Dic 2017',
    axis: 'Configuraciones y Reformas Laborales',
    summary: 'Cambia el cálculo de actualización de haberes jubilatorios y asignaciones sociales, además de elevar la opción de edad jubilatoria a los 70 años.',
    url: 'https://www.argentina.gob.ar/normativa/nacional/ley-27426-305262/texto',
    boUrl: 'https://www.argentina.gob.ar/normativa/nacional/ley-27426-305262'
  },
  {
    id: 'bo-mm-4',
    period: 'Mauricio Macri (2015-2019)',
    normType: 'Ley 27.453',
    title: 'Ley 27.453 - Régimen de Regularización Dominial para la Integración Socio Urbana (RENABAP)',
    date: '25 Oct 2018',
    axis: 'Desigualdades Socio-Territoriales',
    summary: 'Declara de utilidad pública y sujetos a expropiación los terrenos de barrios populares relevados en el RENABAP y suspende desalojos.',
    url: 'https://www.argentina.gob.ar/normativa/nacional/ley-27453-315739/texto',
    boUrl: 'https://www.argentina.gob.ar/normativa/nacional/ley-27453-315739'
  },
  {
    id: 'bo-af-1',
    period: 'Alberto Fernández (2019-2023)',
    normType: 'DNU 34/2019',
    title: 'Decreto 34/2019 - Emergencia Pública en Materia Ocupacional y Doble Indemnización por Despidos',
    date: '13 Dic 2019',
    axis: 'Configuraciones y Reformas Laborales',
    summary: 'Declara la emergencia ocupacional y establece el derecho a percibir el doble de la indemnización legal en casos de despido sin justa causa.',
    url: 'https://www.argentina.gob.ar/normativa/nacional/decreto-34-2019-333297/texto',
    boUrl: 'https://www.argentina.gob.ar/normativa/nacional/decreto-34-2019-333297'
  },
  {
    id: 'bo-af-2',
    period: 'Alberto Fernández (2019-2023)',
    normType: 'Ley 27.551',
    title: 'Ley 27.551 - Reforma del Código Civil y Comercial sobre Contratos de Locación (Ley de Alquileres)',
    date: '11 Jun 2020',
    axis: 'Desigualdades Socio-Territoriales',
    summary: 'Establece un plazo mínimo legal de 3 años para alquileres habitacionales y actualización anual mediante índice mixto entre inflación (IPC) y salarios (RIPTE).',
    url: 'https://www.argentina.gob.ar/normativa/nacional/ley-27551-339378/texto',
    boUrl: 'https://www.argentina.gob.ar/normativa/nacional/ley-27551-339378'
  },
  {
    id: 'bo-af-3',
    period: 'Alberto Fernández (2019-2023)',
    normType: 'Ley 27.610',
    title: 'Ley 27.610 - Acceso a la Interrupción Voluntaria del Embarazo (IVE) y Atención Posaborto',
    date: '30 Dic 2020',
    axis: 'Perspectiva de Género',
    summary: 'Consagra el derecho a decidir la interrupción del embarazo hasta la semana 14 inclusive y regula su cobertura gratuita en todo el sistema de salud.',
    url: 'https://www.argentina.gob.ar/normativa/nacional/ley-27610-346231/texto',
    boUrl: 'https://www.argentina.gob.ar/normativa/nacional/ley-27610-346231'
  },
  {
    id: 'bo-af-4',
    period: 'Alberto Fernández (2019-2023)',
    normType: 'Ley 27.636',
    title: 'Ley 27.636 - Promoción del Acceso al Empleo Formal para Personas Travestis, Transexuales y Transgénero',
    date: '24 Jun 2021',
    axis: 'Perspectiva de Género',
    summary: 'Ley Diana Sacayán - Lohana Berkins: establece un cupo mínimo del 1% de los cargos del sector público nacional e incentivos para la contratación registrada.',
    url: 'https://www.argentina.gob.ar/normativa/nacional/ley-27636-351815/texto',
    boUrl: 'https://www.argentina.gob.ar/normativa/nacional/ley-27636-351815'
  },
  {
    id: 'bo-jm-1',
    period: 'Javier Milei (2023-Presente)',
    normType: 'DNU 70/2023',
    title: 'Decreto 70/2023 - Bases para la Reconstrucción de la Economía Argentina (Desregulación Económica)',
    date: '20 Dic 2023',
    axis: 'Configuraciones y Reformas Laborales',
    summary: 'Deroga la Ley de Alquileres, la Ley de Abastecimiento y la Ley de Tierras, impulsa privatizaciones de empresas públicas y reforma el régimen laboral.',
    url: 'https://www.argentina.gob.ar/normativa/nacional/decreto-70-2023-395521/texto',
    boUrl: 'https://www.boletinoficial.gob.ar/detalleAviso/primera/301122/20231221'
  },
  {
    id: 'bo-jm-2',
    period: 'Javier Milei (2023-Presente)',
    normType: 'Ley 27.742',
    title: 'Ley 27.742 - Ley de Bases y Puntos de Partida para la Libertad de los Argentinos (RIGI y Reforma Laboral)',
    date: '27 Jun 2024',
    axis: 'Políticas de Inversión (RIGI / Súper RIGI)',
    summary: 'Crea el Régimen de Incentivo para Grandes Inversiones (RIGI) con beneficios fiscales, aduaneros y cambiarios por 30 años, y elimina multas por trabajo no registrado.',
    url: 'https://www.argentina.gob.ar/normativa/nacional/ley-27742-401266/texto',
    boUrl: 'https://www.boletinoficial.gob.ar/detalleAviso/primera/310188/20240708'
  },
  {
    id: 'bo-jm-3',
    period: 'Javier Milei (2023-Presente)',
    normType: 'DNU 1083/2024',
    title: 'Decreto 1083/2024 - Derogación de la Prórroga de la Emergencia Territorial Indígena (Ley 26.160)',
    date: '09 Dic 2024',
    axis: 'Extractivismo y Minería',
    summary: 'Da por finalizada la emergencia en materia de posesión y propiedad de tierras indígenas, habilitando nuevamente procesos de desalojo en territorios comunitarios.',
    url: 'https://www.boletinoficial.gob.ar/detalleAviso/primera/317965/20241210',
    boUrl: 'https://www.argentina.gob.ar/normativa/nacional'
  }
];

// Noticias verificadas con enlaces directos a articulos especificos reales
const fallbackNews = [
  {
    id: 'base-extract-1',
    tag: 'Extractivismo y Minería',
    title: 'Audiencia contra los proyectos extractivistas y en defensa del Golfo San Matías en Río Negro',
    date: '12 Nov 2026',
    source: 'Agencia Farco',
    url: 'https://agencia.farco.org.ar/noticias/rio-negro-hoy-una-audiencia-contra-los-proyectos-extractivistas-y-en-defensa-del-golfo-san-matias/',
    snippet: 'Comunidades y asambleas socioambientales de Río Negro exponen las problemáticas sociales, la disputa por el agua y el impacto ambiental de los proyectos extractivos.'
  },
  {
    id: 'base-rigi-1',
    tag: 'Políticas de Inversión (RIGI / Súper RIGI)',
    title: 'Neuquén y Río Negro capturan el 56% del RIGI con proyectos en Vaca Muerta',
    date: '09 Nov 2026',
    source: 'VacaMuerta.ar',
    url: 'https://vacamuerta.ar/neuquen-y-rio-negro-capturan-el-56-del-rigi-con-vaca-muerta/',
    snippet: 'Tensiones derivadas de las políticas de incentivo a las inversiones (RIGI y Súper RIGI) frente a las asimetrías laborales y territoriales en Neuquén y Río Negro.'
  },
  {
    id: 'base-laboral-1',
    tag: 'Configuraciones y Reformas Laborales',
    title: 'Juicios laborales en Río Negro: aumentaron las causas tras las reformas en el sector del trabajo',
    date: '19 Oct 2026',
    source: 'Diario Río Negro',
    url: 'https://www.rionegro.com.ar/politica/juicios-laborales-en-rio-negro-aumentaron-las-causas-y-hubo-un-salto-en-los-acuerdos-de-conciliacion/',
    snippet: 'Impacto de las reformas laborales sobre la estabilidad de los trabajadores de la zona y sus condiciones para garantizar la reproducción de la vida.'
  },
  {
    id: 'base-desig-1',
    tag: 'Desigualdades Socio-Territoriales',
    title: 'Índice de pobreza e indigencia: qué pasó en Neuquén y Río Negro frente al crecimiento extractivo',
    date: '24 Sep 2026',
    source: 'Diario Río Negro',
    url: 'https://www.rionegro.com.ar/economia/indice-de-pobreza-e-indigencia-que-paso-en-neuquen-rio-negro-y-la-patagonia-en-el-primer-semestre-del-2026-4735560/',
    snippet: 'Contraste socio-territorial en Río Negro y Neuquén entre los anuncios de inversión y la brecha en el acceso real al trabajo, vivienda y servicios básicos.'
  },
  {
    id: 'base-genero-1',
    tag: 'Perspectiva de Género',
    title: 'Pueblos originarios, mujeres y luchas territoriales en la Norpatagonia',
    date: 'Oct 2026',
    source: 'elDiarioAR',
    url: 'https://www.eldiarioar.com/temas/pueblos-originarios/',
    snippet: 'Articulación entre perspectiva de género, defensa comunitaria del territorio y organización frente a las violencias y asimetrías de poder en la región.'
  },
  {
    id: 'base-unco-1',
    tag: 'UNCo (Fiske Menuco / Neuquén)',
    title: 'Ruta 40, universidad y territorio: debates desde la comunidad universitaria regional',
    date: 'Ago 2026',
    source: 'Vivo Informado',
    url: 'https://www.vivoinformado.com.ar/2026/08/ruta-40-universidad-y-radares-javier.html',
    snippet: 'Vinculación del conocimiento académico de la Universidad Nacional del Comahue en Fiske Menuco (General Roca) y Neuquén con las problemáticas del territorio.'
  }
];

// Consultas RSS cortas y limpias
const thematicFeeds = [
  {
    tag: 'Extractivismo y Minería',
    rss: 'https://news.google.com/rss/search?q=extractivismo OR megamineria OR fracking OR Calcatreu OR "Golfo San Matias" agua OR ambiental "Rio Negro" OR Neuquen -accidente -choque&hl=es-419&gl=AR&ceid=AR:es-419'
  },
  {
    tag: 'Desigualdades Socio-Territoriales',
    rss: 'https://news.google.com/rss/search?q=pobreza OR desigualdad OR alquileres OR habitacional OR "barrios populares" "Rio Negro" OR Neuquen OR Cipolletti OR Bariloche OR Roca -accidente -choque&hl=es-419&gl=AR&ceid=AR:es-419'
  },
  {
    tag: 'Configuraciones y Reformas Laborales',
    rss: 'https://news.google.com/rss/search?q="reforma laboral" OR precarizacion OR despidos OR paritarias OR Unter OR ATE "Rio Negro" OR Neuquen OR Roca -accidente -choque&hl=es-419&gl=AR&ceid=AR:es-419'
  },
  {
    tag: 'Políticas de Inversión (RIGI / Súper RIGI)',
    rss: 'https://news.google.com/rss/search?q=RIGI OR "Super RIGI" inversiones "Rio Negro" OR Neuquen OR "Vaca Muerta" -accidente -futbol&hl=es-419&gl=AR&ceid=AR:es-419'
  },
  {
    tag: 'Perspectiva de Género',
    rss: 'https://news.google.com/rss/search?q="violencia de genero" OR "perspectiva de genero" OR feminismo OR femicidio OR LGBTIQ "Rio Negro" OR Neuquen OR Roca OR Bariloche -accidente -choque -papa&hl=es-419&gl=AR&ceid=AR:es-419'
  },
  {
    tag: 'UNCo (Fiske Menuco / Neuquén)',
    rss: 'https://news.google.com/rss/search?q="Universidad Nacional del Comahue" OR UNCo OR FADECS OR ADUNC "General Roca" OR "Fiske Menuco" OR Neuquen -accidente -futbol&hl=es-419&gl=AR&ceid=AR:es-419'
  }
];

// RSS directos verificados de medios locales de Rio Negro y Neuquen (servidos via /api/rss con cache de 20 min en Cloudflare)
const regionalDirectFeeds = [
  'https://www.anroca.com.ar/rss/noticias',
  'https://www.rionegro.com.ar/feed/',
  'https://www.lmcipolletti.com/rss/home.xml',
  'https://www.cipo360.com.ar/rss/noticias',
  'https://www.adnrionegro.com.ar/feed/',
  'https://www.noticiasnet.com.ar/rss/noticias',
  'https://www.elcordillerano.com.ar/rss/noticias',
  'https://www.anbariloche.com.ar/rss/noticias',
  'https://barilochedigital.com/feed/',
  'https://www.lmneuquen.com/rss/politica.xml',
  'https://www.lmneuquen.com/rss/economia.xml',
  'https://mase.lmneuquen.com/rss/home.xml',
  'https://www.mejorinformado.com/feed/',
  'https://www.diariamenteneuquen.com.ar/rss/noticias',
  'https://www.neuqueninforma.gob.ar/rss/noticias',
  'https://www.diarioandino.com.ar/rss/noticias',
  'https://realidadsm.com/feed/',
  'https://cutralcoalinstante.com/feed/'
];

const NEWS_AXIS_TAGS = thematicFeeds.map((f) => f.tag);
const NEWS_CLASSIFICATION_ORDER = [
  'UNCo (Fiske Menuco / Neuquén)',
  'Políticas de Inversión (RIGI / Súper RIGI)',
  'Perspectiva de Género',
  'Desigualdades Socio-Territoriales',
  'Extractivismo y Minería',
  'Configuraciones y Reformas Laborales'
];

const DEFAULT_ROOMS = [
  { id: 'sala-1', name: 'Monografía 1', allowedEmails: [] },
  { id: 'sala-2', name: 'Monografía 2', allowedEmails: [] },
  { id: 'sala-3', name: 'Monografía 3', allowedEmails: [] }
];

const READING_MATERIALS_LINKS = [
  {
    id: 'clacso',
    institution: 'CLACSO',
    title: 'Biblioteca y Repositorio Digital CLACSO',
    description: 'Repositorio de acceso abierto del Consejo Latinoamericano de Ciencias Sociales con libros, documentos de trabajo, tesis y publicaciones regionales.',
    url: 'https://biblioteca-repositorio.clacso.edu.ar/home'
  },
  {
    id: 'scielo-ar',
    institution: 'SciELO Argentina',
    title: 'SciELO Argentina — Índice de Revistas Científicas',
    description: 'Listado alfabético de revistas científicas argentinas de acceso abierto evaluadas por pares en ciencias sociales, humanidades y otras disciplinas.',
    url: 'https://www.scielo.org.ar/scielo.php?script=sci_alphabetic&lng=es&nrm=iso'
  },
  {
    id: 'revistas-fahce',
    institution: 'UNLP — FaHCE',
    title: 'Portal de Revistas de la FaHCE (UNLP)',
    description: 'Revistas académicas digitales editadas por la Facultad de Humanidades y Ciencias de la Educación de la Universidad Nacional de La Plata.',
    url: 'https://www.revistas.fahce.unlp.edu.ar/'
  },
  {
    id: 'sedici-unlp',
    institution: 'UNLP — SEDICI',
    title: 'SEDICI — Repositorio Institucional UNLP',
    description: 'Servicio de Difusión de la Creación Intelectual de la Universidad Nacional de La Plata: artículos, tesis, libros y ponencias en acceso abierto.',
    url: 'https://sedici.unlp.edu.ar/discover'
  },
  {
    id: 'rdi-uncoma',
    institution: 'UNCo — RDI',
    title: 'RDI UNComa — Repositorio Digital Institucional',
    description: 'Repositorio Digital Institucional de la Universidad Nacional del Comahue ordenado por incorporaciones más recientes (tesis, artículos y producción académica).',
    url: 'https://rdi.uncoma.edu.ar/search?spc.page=1&spc.sf=dc.date.accessioned&spc.sd=DESC'
  }
];

// Lectura segura de cache RSS desde localStorage al iniciar
const getInitialCachedNews = () => {
  try {
    const raw = localStorage.getItem(NEWS_STORAGE_KEY);
    if (!raw) return fallbackNews;
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
      return parsed.items;
    }
    return fallbackNews;
  } catch {
    return fallbackNews;
  }
};

const FadecsWorkspace = () => {
  const [user, setUser] = useState(null);
  const [authTokenReady, setAuthTokenReady] = useState(false);
  const [tokenDisplayName, setTokenDisplayName] = useState('');
  const [currentView, setCurrentView] = useState('chat-general');
  const [roomsList, setRoomsList] = useState([]);
  const [roomsLoaded, setRoomsLoaded] = useState(false);
  const [editingRoomId, setEditingRoomId] = useState(null);
  const [editingRoomName, setEditingRoomName] = useState('');

  // Control de documentos, privacidad de sala y registro 24h con enlaces fijos
  const [activeDocUrl, setActiveDocUrl] = useState('');
  const [docInput, setDocInput] = useState('');
  const [docError, setDocError] = useState('');
  const [newAllowedEmailInput, setNewAllowedEmailInput] = useState('');

  const [lastArchiveSyncMs, setLastArchiveSyncMs] = useState(0);
  const [isSyncingArchive, setIsSyncingArchive] = useState(false);
  const [archiveStatusMsg, setArchiveStatusMsg] = useState('');
  const [compiledGeneralText, setCompiledGeneralText] = useState('');
  const [compiledSalasText, setCompiledSalasText] = useState('');
  const [archivePreviewTab, setArchivePreviewTab] = useState('general');

  const [messages, setMessages] = useState([]);
  const [newMessage, setNewMessage] = useState('');
  const [isSending, setIsSending] = useState(false);

  const [editingMsgId, setEditingMsgId] = useState(null);
  const [editingText, setEditingText] = useState('');

  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [roomTab, setRoomTab] = useState('doc');
  const [newsList, setNewsList] = useState(getInitialCachedNews);
  const [newsUpdatedAt, setNewsUpdatedAt] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('Todas');
  const [loadingNews, setLoadingNews] = useState(false);
  const [selectedPeriod, setSelectedPeriod] = useState('Todos');

  // Estados de carga bajo demanda para los 3 CSV procesados de InfoLEG y ultimas actualizaciones del gobierno actual
  const [selectedGazetteAxis, setSelectedGazetteAxis] = useState('Todas');
  const [gazetteSearch, setGazetteSearch] = useState('');
  const [gazetteSortMode, setGazetteSortMode] = useState('milestones');
  const [infolegExtraNorms, setInfolegExtraNorms] = useState([]);
  const [infolegLoaded, setInfolegLoaded] = useState(false);
  const [loadingInfoleg, setLoadingInfoleg] = useState(false);
  const [infolegRelations, setInfolegRelations] = useState(null);
  const [loadingRelations, setLoadingRelations] = useState(false);
  const [expandedNormId, setExpandedNormId] = useState(null);

  const [infolegLatestItems, setInfolegLatestItems] = useState([]);
  const [infolegLatestMeta, setInfolegLatestMeta] = useState({ updatedAt: '', countsByType: {}, total: 0 });
  const [infolegLatestLoaded, setInfolegLatestLoaded] = useState(false);
  const [loadingInfolegLatest, setLoadingInfolegLatest] = useState(false);
  const [isLatestNormsOpen, setIsLatestNormsOpen] = useState(false);
  const [latestNormTypeFilter, setLatestNormTypeFilter] = useState('Todas');
  const [latestNormWindowDays, setLatestNormWindowDays] = useState(0);

  const chatEndRef = useRef(null);
  const archiveRunningRef = useRef(false);
  const rssFetchingRef = useRef(false);
  const salasBackfillDoneRef = useRef(false);

  const userEmailLower = user?.email ? user.email.toLowerCase().trim() : '';
  const isAdmin = ADMIN_EMAILS.includes(userEmailLower);

  // Descarga automatica del JSON liviano /data/infoleg-ultimas.json al abrir Boletin Oficial / DNU
  const loadInfolegLatest = async () => {
    if (infolegLatestLoaded || loadingInfolegLatest) return;
    setLoadingInfolegLatest(true);
    try {
      const res = await fetch('/data/infoleg-ultimas.json');
      if (res.ok) {
        const data = await res.json();
        const items = Array.isArray(data?.items) ? data.items : [];
        const mapped = items.map((n) => ({
          id: `latest-${n.id_norma}`,
          rawId: String(n.id_norma || ''),
          period: n.period || 'Javier Milei (2023-Presente)',
          normType: `${n.tipo_norma || 'Norma'} ${n.numero_norma || ''}`.trim(),
          categoryType: n.categoria_norma || 'Otra norma',
          organismo: n.organismo || n.titulo_sumario || '',
          title: n.titulo_resumido || n.titulo_sumario || 'Norma Nacional',
          date: n.fecha_boletin || n.fecha_sancion || 'S/F',
          sortDate: n.fecha_orden || n.fecha_boletin || n.fecha_sancion || '',
          axis: n.axis || 'Todas',
          summary: n.texto_resumido || n.titulo_sumario || 'Sin resumen disponible.',
          url: n.texto_actualizado || n.texto_original || 'https://www.argentina.gob.ar/normativa',
          boUrl: n.texto_original || 'https://www.boletinoficial.gob.ar/seccion/primera',
          modificaCount: Number(n.modifica_a) || 0,
          modificadaPorCount: Number(n.modificada_por) || 0
        }));
        setInfolegLatestItems(mapped);
        setInfolegLatestMeta({
          updatedAt: data?.updatedAt || '',
          countsByType: data?.countsByType || {},
          total: mapped.length
        });
      }
      setInfolegLatestLoaded(true);
    } catch (err) {
      console.error('Error al cargar últimas actualizaciones de InfoLEG:', err);
    } finally {
      setLoadingInfolegLatest(false);
    }
  };

  useEffect(() => {
    if (currentView === 'boletin-oficial') {
      loadInfolegLatest();
    }
  }, [currentView]);

  // Descarga /data/infoleg-busqueda.json SOLO cuando el usuario interactua con el buscador o boton
  const loadInfolegOnDemand = async () => {
    if (infolegLoaded || loadingInfoleg) return;
    setLoadingInfoleg(true);
    try {
      const res = await fetch('/data/infoleg-busqueda.json');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) {
          const mapped = data.map((n) => ({
            id: `infoleg-${n.id_norma}`,
            rawId: String(n.id_norma),
            period: n.period || 'Otros Períodos',
            normType: `${n.tipo_norma || 'Norma'} ${n.numero_norma || ''}`.trim(),
            title: n.titulo_resumido || n.titulo_sumario || 'Norma Nacional',
            date: n.fecha_boletin || n.fecha_sancion || 'S/F',
            sortDate: n.fecha_boletin || n.fecha_sancion || '',
            axis: n.axis || 'Todas',
            summary: n.texto_resumido || n.titulo_sumario || 'Sin resumen disponible.',
            url: n.texto_actualizado || n.texto_original || 'https://www.argentina.gob.ar/normativa',
            boUrl: n.texto_original || '',
            modificaCount: Number(n.modifica_a) || 0,
            modificadaPorCount: Number(n.modificada_por) || 0
          }));
          setInfolegExtraNorms(mapped);
        }
      }
      setInfolegLoaded(true);
    } catch (err) {
      console.error('Error al cargar base InfoLEG bajo demanda:', err);
    } finally {
      setLoadingInfoleg(false);
    }
  };

  // Descarga /data/infoleg-relaciones.json SOLO cuando el usuario pide ver las leyes vinculadas de una norma
  const toggleNormRelations = async (rawId) => {
    if (!rawId) return;
    if (expandedNormId === rawId) {
      setExpandedNormId(null);
      return;
    }
    setExpandedNormId(rawId);
    if (!infolegRelations && !loadingRelations) {
      setLoadingRelations(true);
      try {
        const res = await fetch('/data/infoleg-relaciones.json');
        if (res.ok) {
          const data = await res.json();
          setInfolegRelations(data || {});
        } else {
          setInfolegRelations({});
        }
      } catch {
        setInfolegRelations({});
      } finally {
        setLoadingRelations(false);
      }
    }
  };

  // Filtrado de visibilidad: Firestore ya devuelve solo las salas autorizadas para no-admins
  const visibleRooms = isAdmin
    ? roomsList
    : roomsList.filter((rm) => normalizeEmailList(rm.allowedEmails).includes(userEmailLower));

  const isCurrentRoomView = currentView.startsWith('sala-');
  const currentRoomObj = roomsList.find(r => r.id === currentView);
  const effectiveAllowedEmails = normalizeEmailList(currentRoomObj?.allowedEmails);
  const hasRoomAccess = !isCurrentRoomView || isAdmin || effectiveAllowedEmails.includes(userEmailLower);

  // Redireccion silenciosa (sin cartel de bloqueo) si un usuario no autorizado intenta estar en una vista restringida
  useEffect(() => {
    if (!user) return;
    if (currentView === 'registro-debates' && !isAdmin) {
      setCurrentView('chat-general');
      return;
    }
    if (isCurrentRoomView && roomsLoaded && !hasRoomAccess) {
      setCurrentView('chat-general');
    }
  }, [currentView, isCurrentRoomView, roomsLoaded, hasRoomAccess, isAdmin, user]);

  // 2. Control de Sesion (sincroniza claims del JWT para evitar tokens vencidos o desfasados con firestore.rules)
  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      if (!active) return;
      if (!currentUser) {
        setUser(null);
        setTokenDisplayName('');
        setAuthTokenReady(false);
        return;
      }

      setUser(currentUser);
      setAuthTokenReady(false);
      try {
        let tokenResult = await currentUser.getIdTokenResult();
        if (!tokenResult?.claims?.email_verified) {
          tokenResult = await currentUser.getIdTokenResult(true);
        }
        if (!active) return;
        const claims = tokenResult?.claims || {};
        const claimName = typeof claims.name === 'string' && claims.name.length > 0 ? claims.name : '';
        setTokenDisplayName(claimName);
        if (claims.email_verified !== true) {
          console.warn(
            'Tu sesión de Firebase Auth no tiene email_verified=true en el token JWT; Firestore rechazará las lecturas/escrituras.',
            { email: claims.email, email_verified: claims.email_verified, provider: claims.firebase?.sign_in_provider }
          );
        }
      } catch (err) {
        console.error('Error al verificar claims del token de sesión:', err);
        if (active) {
          setTokenDisplayName(currentUser.displayName || '');
        }
      } finally {
        if (active) {
          setAuthTokenReady(true);
        }
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const login = async () => {
    try {
      await signInWithPopup(auth, provider);
    } catch (err) {
      console.error('Error al iniciar sesion:', err);
    }
  };

  const logout = () => signOut(auth);

  // 3. Sincronizacion de Salas desde coleccion /salas (sin exponer allowedEmails globales)
  useEffect(() => {
    if (!user || !authTokenReady || !userEmailLower) {
      setRoomsList([]);
      setRoomsLoaded(false);
      return;
    }

    const salasQuery = isAdmin
      ? collection(db, 'salas')
      : query(collection(db, 'salas'), where('allowedEmails', 'array-contains', userEmailLower));

    const unsubSalas = onSnapshot(
      salasQuery,
      (snapshot) => {
        const loaded = snapshot.docs
          .filter((d) => d.id !== 'chat-general')
          .map((d) => {
            const data = d.data();
            return {
              id: d.id,
              name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : d.id,
              allowedEmails: normalizeEmailList(data.allowedEmails),
              docUrl: typeof data.docUrl === 'string' ? data.docUrl : '',
              createdAtMs: data.createdAt?.toMillis ? data.createdAt.toMillis() : 0
            };
          })
          .sort((a, b) => {
            if (a.createdAtMs !== b.createdAtMs) return a.createdAtMs - b.createdAtMs;
            return a.id.localeCompare(b.id, 'es', { numeric: true });
          });

        setRoomsList(loaded);
        setRoomsLoaded(true);
      },
      (err) => {
        console.error('Error al sincronizar salas:', err);
        setRoomsLoaded(true);
      }
    );

    return () => unsubSalas();
  }, [user, authTokenReady, userEmailLower, isAdmin]);

  // 3B. Configuracion General (Solo Admin) y Backfill idempotente de roomsList -> /salas/{salaId}
  useEffect(() => {
    if (!user || !authTokenReady || !isAdmin) return;
    const unsub = onSnapshot(
      doc(db, 'config', 'general'),
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          setLastArchiveSyncMs(Number(data.lastArchiveSyncMs) || 0);
        }
      },
      (err) => {
        console.error('Error al leer config/general:', err);
      }
    );
    return () => unsub();
  }, [user, authTokenReady, isAdmin]);

  useEffect(() => {
    if (!user || !authTokenReady || !isAdmin) {
      salasBackfillDoneRef.current = false;
      return;
    }
    if (salasBackfillDoneRef.current) return;
    salasBackfillDoneRef.current = true;

    const runSalasBackfill = async () => {
      try {
        const [configSnap, salasSnap] = await Promise.all([
          getDoc(doc(db, 'config', 'general')),
          getDocs(collection(db, 'salas'))
        ]);

        const existingMap = new Map();
        salasSnap.docs.forEach((d) => {
          if (d.id !== 'chat-general') {
            existingMap.set(d.id, d.data());
          }
        });

        const configData = configSnap.exists() ? configSnap.data() : null;
        let legacyRooms = [];
        let hasLegacyConfigRooms = false;

        if (configData && Array.isArray(configData.roomsList) && configData.roomsList.length > 0) {
          legacyRooms = configData.roomsList;
          hasLegacyConfigRooms = true;
        } else if (configData && configData.roomsCount) {
          const count = Math.min(Math.max(1, Number(configData.roomsCount) || 3), 30);
          legacyRooms = Array.from({ length: count }).map((_, idx) => ({
            id: `sala-${idx + 1}`,
            name: `Monografía ${idx + 1}`,
            allowedEmails: []
          }));
          hasLegacyConfigRooms = true;
        } else if (existingMap.size === 0) {
          legacyRooms = DEFAULT_ROOMS;
        }

        const writes = [];
        const handledIds = new Set();

        for (const rm of legacyRooms) {
          const salaId = typeof rm?.id === 'string' ? rm.id.trim() : '';
          if (!salaId || salaId === 'chat-general') continue;
          handledIds.add(salaId);

          const existing = existingMap.get(salaId);
          const mergedEmails = normalizeEmailList([
            ...(Array.isArray(existing?.allowedEmails) ? existing.allowedEmails : []),
            ...(Array.isArray(rm.allowedEmails) ? rm.allowedEmails : [])
          ]);
          const roomName = (
            (typeof existing?.name === 'string' && existing.name.trim()) ||
            (typeof rm.name === 'string' && rm.name.trim()) ||
            salaId
          ).slice(0, 100);

          const payload = {
            name: roomName,
            allowedEmails: mergedEmails
          };
          if (!existing) {
            payload.docUrl = '';
            payload.createdAt = serverTimestamp();
          }

          writes.push(setDoc(doc(db, 'salas', salaId), payload, { merge: true }));
        }

        // Normalizar cualquier sala ya existente en /salas cuyos correos no esten en minusculas/trim
        for (const [salaId, data] of existingMap.entries()) {
          if (handledIds.has(salaId)) continue;
          const rawEmails = Array.isArray(data.allowedEmails) ? data.allowedEmails : [];
          const normalized = normalizeEmailList(rawEmails);
          const needsEmailFix =
            !Array.isArray(data.allowedEmails) ||
            rawEmails.length !== normalized.length ||
            rawEmails.some((e, idx) => e !== normalized[idx]);
          const needsNameFix = !(typeof data.name === 'string' && data.name.trim());

          if (needsEmailFix || needsNameFix) {
            const patch = {};
            if (needsEmailFix) patch.allowedEmails = normalized;
            if (needsNameFix) patch.name = salaId;
            writes.push(setDoc(doc(db, 'salas', salaId), patch, { merge: true }));
          }
        }

        if (writes.length > 0) {
          await Promise.all(writes);
        }

        // Limpiar roomsList/roomsCount heredados de config/general una vez migrados a /salas
        if (configSnap.exists() && (hasLegacyConfigRooms || 'roomsList' in configData || 'roomsCount' in configData)) {
          await updateDoc(doc(db, 'config', 'general'), {
            roomsList: deleteField(),
            roomsCount: deleteField()
          });
        }
      } catch (err) {
        console.error('Error al migrar salas hacia /salas:', err);
        salasBackfillDoneRef.current = false;
      }
    };

    runSalasBackfill();
  }, [user, authTokenReady, isAdmin]);

  // Escucha del ultimo registro 24h (solo para cuentas autorizadas)
  useEffect(() => {
    if (!user || !isAdmin || currentView !== 'registro-debates') return;
    const unsubArchive = onSnapshot(doc(db, 'archivos_debates', 'ultimo_registro'), (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data();
        setCompiledGeneralText(data.chatGeneralText || '');
        setCompiledSalasText(data.salasDebatesText || '');
      }
    });
    return () => unsubArchive();
  }, [user, isAdmin, currentView]);

  // Crear nueva sala de monografia directamente en /salas/{salaId}
  const handleAddRoom = async () => {
    if (!isAdmin || roomsList.length >= 30) return;
    const nextNum = roomsList.length + 1;
    const uniqueId = `sala-${Date.now()}`;
    const roomName = `Monografía ${nextNum}`;
    try {
      await setDoc(doc(db, 'salas', uniqueId), {
        name: roomName,
        allowedEmails: [],
        docUrl: '',
        createdAt: serverTimestamp()
      });
    } catch (err) {
      console.error('Error al agregar sala:', err);
    }
  };

  // Editar nombre de una monografia especifica en /salas/{roomId}
  const handleSaveRoomName = async (roomId) => {
    if (!isAdmin || !roomId || roomId === 'chat-general') return;
    const trimmed = editingRoomName.trim().slice(0, 100);
    if (!trimmed) return;
    setEditingRoomId(null);
    setEditingRoomName('');
    try {
      await setDoc(doc(db, 'salas', roomId), { name: trimmed }, { merge: true });
    } catch (err) {
      console.error('Error al renombrar sala:', err);
    }
  };

  // Eliminar especificamente la monografia elegida en /salas/{roomId}
  const handleDeleteSpecificRoom = async (roomObj) => {
    if (!isAdmin || !roomObj?.id || roomObj.id === 'chat-general') return;
    if (!window.confirm(`¿Seguro que deseas eliminar "${roomObj.name}" de la lista de grupos?`)) return;
    if (currentView === roomObj.id) {
      setCurrentView('chat-general');
    }
    try {
      await deleteDoc(doc(db, 'salas', roomObj.id));
    } catch (err) {
      console.error('Error al eliminar sala:', err);
    }
  };

  // Agregar correo autorizado (normalizado con trim + minusculas) en /salas/{currentView}
  const handleAddAllowedEmail = async (e) => {
    e.preventDefault();
    if (!isAdmin || !isCurrentRoomView) return;
    const cleanEmail = newAllowedEmailInput.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) return;
    if (effectiveAllowedEmails.includes(cleanEmail) || effectiveAllowedEmails.length >= 100) {
      setNewAllowedEmailInput('');
      return;
    }
    const updatedEmails = normalizeEmailList([...effectiveAllowedEmails, cleanEmail]);
    setNewAllowedEmailInput('');
    try {
      await setDoc(
        doc(db, 'salas', currentView),
        {
          name: currentRoomObj?.name || currentView,
          allowedEmails: updatedEmails
        },
        { merge: true }
      );
    } catch (err) {
      console.error('Error al autorizar correo en la sala:', err);
    }
  };

  // Quitar correo autorizado de /salas/{currentView}
  const handleRemoveAllowedEmail = async (emailToRemove) => {
    if (!isAdmin || !isCurrentRoomView) return;
    const normalizedTarget = String(emailToRemove || '').trim().toLowerCase();
    const updatedEmails = normalizeEmailList(
      effectiveAllowedEmails.filter((em) => em !== normalizedTarget)
    );
    try {
      await setDoc(doc(db, 'salas', currentView), { allowedEmails: updatedEmails }, { merge: true });
    } catch (err) {
      console.error('Error al quitar correo de la sala:', err);
    }
  };

  // 4. Motor de Registro Automatizado cada 24h (Exclusivo para Cuentas Autorizadas)
  const runDebateArchiveSync = async (isManual = false) => {
    if (!isAdmin || archiveRunningRef.current || isSyncingArchive) return;
    archiveRunningRef.current = true;
    setIsSyncingArchive(true);
    if (isManual) setArchiveStatusMsg('Recopilando el Chat General y unificando todas las Salas por su nombre...');

    try {
      const nowStr = new Date().toLocaleString('es-AR');

      // A. Lectura del Chat General
      const genSnap = await getDocs(query(collection(db, 'salas', 'chat-general', 'mensajes'), orderBy('createdAt', 'asc')));
      const generalLines = genSnap.docs.map(d => {
        const m = d.data();
        const dateTxt = m.createdAt?.toDate ? m.createdAt.toDate().toLocaleString('es-AR') : 'Reciente';
        return `[${dateTxt}] ${m.sender} (${m.email}): ${m.text}`;
      });
      const generalReport = `=== JIFADECS 2027 - CHAT GENERAL INTERDISCIPLINARIO ===\nÚltima actualización: ${nowStr}\nTotal de intervenciones: ${generalLines.length}\n\n` + (generalLines.join('\n') || 'Sin mensajes registrados.');

      // B. Lectura paralela de todas las Salas de Monografia y unificacion en un solo documento separado por Nombre de Sala
      const roomQueries = roomsList.map(async (rm) => {
        const rmSnap = await getDocs(query(collection(db, 'salas', rm.id, 'mensajes'), orderBy('createdAt', 'asc')));
        const rmLines = rmSnap.docs.map(d => {
          const m = d.data();
          const dateTxt = m.createdAt?.toDate ? m.createdAt.toDate().toLocaleString('es-AR') : 'Reciente';
          return `[${dateTxt}] ${m.sender} (${m.email}): ${m.text}`;
        });
        return `============================================================\nSALA: ${rm.name.toUpperCase()}\nTotal de mensajes en esta sala: ${rmLines.length}\n============================================================\n` + (rmLines.join('\n') || 'Sin intervenciones registradas en esta sala.');
      });

      const roomsBlocks = await Promise.all(roomQueries);
      const salasReport = `=== JIFADECS 2027 - CHAT DE SALAS DE DEBATE (UNIFICADO POR SALA) ===\nÚltima actualización: ${nowStr}\nCantidad de salas registradas: ${roomsList.length}\n\n` + roomsBlocks.join('\n\n\n');

      setCompiledGeneralText(generalReport);
      setCompiledSalasText(salasReport);

      const nowMs = Date.now();
      const combinedHash = createDeterministicHash(generalReport + salasReport);

      await setDoc(doc(db, 'archivos_debates', 'ultimo_registro'), {
        contentHash: combinedHash,
        updatedAtMs: nowMs,
        updatedAtFormatted: nowStr,
        chatGeneralText: generalReport,
        salasDebatesText: salasReport
      }, { merge: true });

      await setDoc(doc(db, 'config', 'general'), { lastArchiveSyncMs: nowMs }, { merge: true });
      try {
        localStorage.setItem(ARCHIVE_CHECK_STORAGE_KEY, String(nowMs));
      } catch {
        // Ignorar si localStorage esta restringido
      }

      if (isManual) {
        setArchiveStatusMsg(`✅ Registro actualizado (${nowStr}). Ya podés copiarlo con 1 toque o abrir el Google Doc.`);
      }
    } catch (err) {
      console.error('Error al sincronizar archivo de debates:', err);
      if (isManual) setArchiveStatusMsg('⚠️ Error al sincronizar el registro. Verifica tu conexión.');
    } finally {
      archiveRunningRef.current = false;
      setIsSyncingArchive(false);
    }
  };

  // Verificador sin bucles para el auto-archivado cada 24 horas (solo se ejecuta en cuentas autorizadas)
  useEffect(() => {
    if (!user || !isAdmin || !roomsLoaded || archiveRunningRef.current) return;
    const now = Date.now();
    let localLastCheck = 0;
    try {
      localLastCheck = Number(localStorage.getItem(ARCHIVE_CHECK_STORAGE_KEY)) || 0;
    } catch {
      localLastCheck = 0;
    }
    const effectiveLastSync = Math.max(lastArchiveSyncMs, localLastCheck);
    if (effectiveLastSync === 0 || now - effectiveLastSync >= AUTO_ARCHIVE_INTERVAL_MS) {
      runDebateArchiveSync(false);
    }
  }, [user, isAdmin, roomsLoaded]);

  // Copiar directamente al portapapeles del celular para pegar en la app de Google Docs con 1 toque
  const handleCopyArchiveToClipboard = async (type) => {
    if (!isAdmin) return;
    let textToCopy = type === 'general' ? compiledGeneralText : compiledSalasText;
    if (!textToCopy) {
      await runDebateArchiveSync(true);
      textToCopy = type === 'general' ? compiledGeneralText : compiledSalasText;
    }
    try {
      await navigator.clipboard.writeText(textToCopy || 'Sin mensajes registrados aún.');
      setArchiveStatusMsg(
        type === 'general'
          ? '📋 ¡Texto del Chat General copiado! Abrí el Google Doc de abajo y pegalo directo.'
          : '📋 ¡Texto unificado de todas las Salas copiado! Abrí el Google Doc de Salas y pegalo directo.'
      );
    } catch {
      setArchiveStatusMsg('⚠️ Seleccioná el texto del cuadro inferior para copiarlo manualmente.');
    }
  };

  // Descargar en un solo archivo (.txt) el Chat General o todas las Salas separadas por nombre
  const handleDownloadArchiveFile = async (type) => {
    if (!isAdmin) return;
    try {
      const nowStr = new Date().toLocaleString('es-AR');

      if (type === 'general') {
        const snap = await getDocs(query(collection(db, 'salas', 'chat-general', 'mensajes'), orderBy('createdAt', 'asc')));
        const lines = snap.docs.map(d => {
          const m = d.data();
          const dateTxt = m.createdAt?.toDate ? m.createdAt.toDate().toLocaleString('es-AR') : 'Reciente';
          return `[${dateTxt}] ${m.sender} (${m.email}): ${m.text}`;
        });
        const content = `=== JIFADECS 2027 - CHAT GENERAL INTERDISCIPLINARIO ===\nFecha de corte: ${nowStr}\n\n` + (lines.join('\n') || 'Sin mensajes.');
        const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Chat_General_Interdisciplinario_JIFADECS2027.txt`;
        a.click();
        URL.revokeObjectURL(url);
      } else {
        const roomPromises = roomsList.map(async (rm) => {
          const rmSnap = await getDocs(query(collection(db, 'salas', rm.id, 'mensajes'), orderBy('createdAt', 'asc')));
          const rmLines = rmSnap.docs.map(d => {
            const m = d.data();
            const dateTxt = m.createdAt?.toDate ? m.createdAt.toDate().toLocaleString('es-AR') : 'Reciente';
            return `[${dateTxt}] ${m.sender} (${m.email}): ${m.text}`;
          });
          return `============================================================\nSALA: ${rm.name.toUpperCase()}\n============================================================\n` + (rmLines.join('\n') || 'Sin mensajes en esta sala.');
        });
        const roomsBlocks = await Promise.all(roomPromises);
        const content = `=== JIFADECS 2027 - CHAT DE SALAS DE DEBATE (UNIFICADO POR SALA) ===\nFecha de corte: ${nowStr}\n\n` + roomsBlocks.join('\n\n\n');
        const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Chat_de_Salas_de_Debate_JIFADECS2027.txt`;
        a.click();
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      console.error('Error al generar descarga de debates:', err);
    }
  };

  // 5. Busqueda incremental de noticias regionales (acumula historial valido + JSON pre-filtrado + RSS directos via /api/rss)
  const fetchLiveNews = async (forceRefresh = false) => {
    if (rssFetchingRef.current) return;

    const now = Date.now();
    let cacheFresh = false;
    let previousCachedItems = [];
    try {
      const rawCache = localStorage.getItem(NEWS_STORAGE_KEY);
      if (rawCache) {
        const parsedCache = JSON.parse(rawCache);
        if (parsedCache && Array.isArray(parsedCache.items) && parsedCache.items.length > 0) {
          previousCachedItems = parsedCache.items.filter((it) => {
            if (!it || it.isFallback || !it.url || !it.title || !it.tag) return false;
            const pubMs = Number(it.publishedAtMs) || 0;
            return pubMs === 0 || (now - pubMs) <= NEWS_RETENTION_MS;
          });
          setNewsList(parsedCache.items);
          if (parsedCache.updatedAt) setNewsUpdatedAt(parsedCache.updatedAt);
          if (!forceRefresh && Number(parsedCache.timestamp) > 0 && now - Number(parsedCache.timestamp) < NEWS_CACHE_TTL_MS) {
            cacheFresh = true;
          }
        }
      }
    } catch {
      // Si falla la lectura de localStorage, continuar con fetch normal
    }

    if (cacheFresh && !forceRefresh) return;

    rssFetchingRef.current = true;
    setLoadingNews(true);

    const parseRawFeedItem = (item, tag) => {
      const candidateUrl = extractRealUrlFromHtml(item.description, item.link);
      const directLink = getDirectArticleUrl(candidateUrl);
      if (!directLink) return null;

      const rawTitle = typeof item.title === 'string' ? item.title.trim() : '';
      if (!rawTitle) return null;

      const titleParts = rawTitle.split(' - ');
      const cleanTitle = titleParts.length > 1 ? titleParts.slice(0, -1).join(' - ').trim() : rawTitle;
      const extractedSource = titleParts.length > 1 ? titleParts[titleParts.length - 1].trim() : (item.author || '');
      const sourceName = resolveSourceFromUrl(directLink, extractedSource);

      const rawCleanDesc = stripHtml(item.description || '');
      const realDesc = normalizeText(rawCleanDesc) === normalizeText(cleanTitle) ? '' : rawCleanDesc;

      if (!matchesCategoryStrictly(cleanTitle, realDesc, sourceName, tag, directLink)) {
        return null;
      }

      const parsedMs = item.pubDate ? Date.parse(item.pubDate) : 0;
      const publishedAtMs = Number.isFinite(parsedMs) && parsedMs > 0 ? parsedMs : 0;
      const displaySnippet = realDesc.length > NEWS_SNIPPET_CHAR_LIMIT
        ? realDesc.slice(0, NEWS_SNIPPET_CHAR_LIMIT) + '...'
        : (realDesc.length > 30 ? realDesc : `Nota de ${sourceName} sobre ${tag} en Río Negro y Neuquén.`);

      return {
        id: createDeterministicHash(`${tag}-${cleanTitle}-${canonicalizeArticleUrl(directLink)}`),
        tag,
        title: cleanTitle,
        date: publishedAtMs > 0
          ? new Date(publishedAtMs).toLocaleDateString('es-AR', { day: 'numeric', month: 'short', year: 'numeric' })
          : 'Actualidad',
        publishedAtMs,
        source: sourceName,
        url: directLink,
        snippet: displaySnippet
      };
    };

    const fetchViaWorkerRss = async (rssUrl) => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);
      try {
        const refreshParam = forceRefresh ? '&refresh=1' : '';
        const apiUrl = `/api/rss?url=${encodeURIComponent(rssUrl)}${refreshParam}`;
        const res = await fetch(apiUrl, { signal: controller.signal });
        clearTimeout(timeoutId);
        if (!res.ok) return [];
        const contentType = res.headers.get('content-type') || '';
        if (!contentType.includes('application/json')) return [];
        const data = await res.json();
        return Array.isArray(data?.items) ? data.items : [];
      } catch {
        clearTimeout(timeoutId);
        return [];
      }
    };

    try {
      // A. Cargar JSON pre-filtrado e incremental generado por GitHub Actions (23 medios locales de RN y NQ)
      const staticPromise = (async () => {
        try {
          const res = await fetch('/data/noticias-actualizadas.json', { cache: forceRefresh ? 'no-cache' : 'default' });
          if (!res.ok) return { items: [], updatedAt: '' };
          const data = await res.json();
          const items = Array.isArray(data?.items) ? data.items : [];
          return { items, updatedAt: data?.updatedAt || '' };
        } catch {
          return { items: [], updatedAt: '' };
        }
      })();

      // B. Consultar RSS directos de medios locales de Rio Negro y Neuquen via /api/rss (cache 20 min en Cloudflare)
      const directPromises = regionalDirectFeeds.map(async (rssUrl) => {
        const rawItems = await fetchViaWorkerRss(rssUrl);
        const matched = [];
        for (const item of rawItems) {
          for (const tag of NEWS_CLASSIFICATION_ORDER) {
            const parsed = parseRawFeedItem(item, tag);
            if (parsed) {
              matched.push(parsed);
              break;
            }
          }
        }
        return matched;
      });

      const [staticRes, directResults] = await Promise.all([
        staticPromise,
        Promise.all(directPromises)
      ]);

      // Agrupar por eje combinando feeds en vivo + JSON pre-filtrado + historial valido en cache (sin borrar previas)
      const byAxis = new Map(NEWS_AXIS_TAGS.map((tag) => [tag, []]));
      const allLiveCandidates = [
        ...directResults.flat(),
        ...staticRes.items,
        ...previousCachedItems
      ];

      for (const item of allLiveCandidates) {
        if (!item?.url || !item?.title || !item?.tag) continue;
        const cleanUrl = getDirectArticleUrl(item.url);
        if (!cleanUrl) continue;
        const resolvedSource = resolveSourceFromUrl(cleanUrl, item.source || '');
        if (!matchesCategoryStrictly(item.title, item.snippet || '', resolvedSource, item.tag, cleanUrl)) continue;
        if (!byAxis.has(item.tag)) byAxis.set(item.tag, []);
        byAxis.get(item.tag).push({
          ...item,
          url: cleanUrl,
          source: resolvedSource,
          publishedAtMs: Number(item.publishedAtMs) || 0
        });
      }

      // Seleccion con diversidad de medios (evita que 1 o 2 diarios acaparen todo)
      const seenUrls = new Set();
      const seenTitleHashes = new Set();
      const globalSourceCounts = new Map();
      const axisCounts = new Map();
      const freshSelected = [];

      for (const tag of NEWS_AXIS_TAGS) {
        const sortedAxis = (byAxis.get(tag) || []).sort((a, b) => {
          const timeDiff = (b.publishedAtMs || 0) - (a.publishedAtMs || 0);
          if (timeDiff !== 0) return timeDiff;
          const localA = isLocalRnNqSource(a.url, a.source) ? 1 : 0;
          const localB = isLocalRnNqSource(b.url, b.source) ? 1 : 0;
          return localB - localA;
        });

        const dedupAxis = [];
        const localUrls = new Set();
        const localTitles = new Set();
        for (const item of sortedAxis) {
          const urlKey = canonicalizeArticleUrl(item.url);
          const titleKey = createDeterministicHash(item.title);
          if (seenUrls.has(urlKey) || seenTitleHashes.has(titleKey)) continue;
          if (localUrls.has(urlKey) || localTitles.has(titleKey)) continue;
          localUrls.add(urlKey);
          localTitles.add(titleKey);
          dedupAxis.push(item);
        }

        const axisSourceCounts = new Map();
        const axisSelected = [];

        const tryAddItem = (item, maxPerSourceAxis, maxPerSourceGlobal) => {
          const src = item.source || 'Medio Regional';
          if ((axisSourceCounts.get(src) || 0) >= maxPerSourceAxis) return false;
          if ((globalSourceCounts.get(src) || 0) >= maxPerSourceGlobal) return false;
          const urlKey = canonicalizeArticleUrl(item.url);
          const titleKey = createDeterministicHash(item.title);
          if (seenUrls.has(urlKey) || seenTitleHashes.has(titleKey)) return false;
          seenUrls.add(urlKey);
          seenTitleHashes.add(titleKey);
          axisSourceCounts.set(src, (axisSourceCounts.get(src) || 0) + 1);
          globalSourceCounts.set(src, (globalSourceCounts.get(src) || 0) + 1);
          axisSelected.push(item);
          return true;
        };

        // Pasada 1: diversidad estricta (maximo 2 notas por medio en el eje)
        for (const item of dedupAxis) {
          if (axisSelected.length >= NEWS_MAX_PER_AXIS) break;
          tryAddItem(item, NEWS_MAX_PER_SOURCE_AXIS, NEWS_MAX_PER_SOURCE_GLOBAL);
        }

        // Pasada 2: si el eje quedo con pocas notas (< 5), relajar levemente sin monopolizar
        if (axisSelected.length < 5) {
          for (const item of dedupAxis) {
            if (axisSelected.length >= 5) break;
            tryAddItem(item, NEWS_MAX_PER_SOURCE_AXIS + 1, NEWS_MAX_PER_SOURCE_GLOBAL + 4);
          }
        }

        axisCounts.set(tag, axisSelected.length);
        freshSelected.push(...axisSelected);
      }

      freshSelected.sort((a, b) => (b.publishedAtMs || 0) - (a.publishedAtMs || 0));

      // Solo usar fallbackNews como respaldo en ejes que queden con menos de 2 notas reales
      const mergedList = [...freshSelected];
      for (const fb of fallbackNews) {
        if ((axisCounts.get(fb.tag) || 0) >= 2) continue;
        const urlKey = canonicalizeArticleUrl(fb.url);
        const titleKey = createDeterministicHash(fb.title);
        if (!seenUrls.has(urlKey) && !seenTitleHashes.has(titleKey)) {
          seenUrls.add(urlKey);
          seenTitleHashes.add(titleKey);
          mergedList.push({ ...fb, publishedAtMs: 0, isFallback: true });
        }
      }

      const updatedIso = new Date().toISOString();
      setNewsList(mergedList);
      setNewsUpdatedAt(staticRes.updatedAt && freshSelected.length === staticRes.items.length ? staticRes.updatedAt : updatedIso);
      try {
        localStorage.setItem(NEWS_STORAGE_KEY, JSON.stringify({
          timestamp: Date.now(),
          updatedAt: updatedIso,
          items: mergedList
        }));
      } catch {
        // Ignorar si el almacenamiento local esta lleno
      }
    } catch (err) {
      console.error('Error al actualizar feeds regionales, manteniendo cache/base:', err);
    } finally {
      rssFetchingRef.current = false;
      setLoadingNews(false);
    }
  };

  useEffect(() => {
    if (currentView === 'noticias') {
      fetchLiveNews(false);
    }
  }, [currentView]);

  // 6. Sincronizacion del documento activo desde el objeto en tiempo real de la sala
  useEffect(() => {
    if (!user || !currentView.startsWith('sala-') || !hasRoomAccess) {
      setActiveDocUrl('');
      return;
    }
    setDocError('');
    const storedUrl = currentRoomObj?.docUrl || '';
    setActiveDocUrl(isValidGoogleUrl(storedUrl) ? storedUrl : '');
  }, [currentView, user, hasRoomAccess, currentRoomObj?.docUrl]);

  // 7. Sincronizacion de Mensajes optimizada
  useEffect(() => {
    if (!user || !authTokenReady) return;
    if (currentView !== 'chat-general' && !currentView.startsWith('sala-')) return;
    if (currentView.startsWith('sala-') && !hasRoomAccess) {
      setMessages([]);
      return;
    }

    const q = query(
      collection(db, 'salas', currentView, 'mensajes'),
      orderBy('createdAt', 'asc'),
      limit(LIVE_CHAT_LIMIT)
    );

    const unsubChat = onSnapshot(
      q,
      (snapshot) => {
        setMessages(snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() })));
        setTimeout(() => chatEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 100);
      },
      (err) => {
        console.error('Error al sincronizar mensajes:', err);
      }
    );

    return () => unsubChat();
  }, [currentView, user, authTokenReady, hasRoomAccess]);

  useEffect(() => {
    if (roomTab === 'chat') {
      setTimeout(() => chatEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 100);
    }
  }, [roomTab]);

  // 8. Enviar, Editar y Borrar Mensajes
  const sendMessage = async (e) => {
    e.preventDefault();
    if (!hasRoomAccess || !user || !authTokenReady || !userEmailLower) return;
    const trimmed = newMessage.trim();
    if (!trimmed || trimmed.length > MAX_MSG_LENGTH || isSending) return;

    setIsSending(true);
    setNewMessage('');
    try {
      await addDoc(collection(db, 'salas', currentView, 'mensajes'), {
        text: trimmed,
        sender: tokenDisplayName || 'Participante',
        email: userEmailLower,
        uid: user.uid,
        createdAt: serverTimestamp()
      });
    } catch (err) {
      console.error('Error al enviar mensaje:', err);
      setNewMessage(trimmed);
    } finally {
      setIsSending(false);
    }
  };

  const handleDeleteMessage = async (msgId) => {
    if (window.confirm('¿Seguro que deseas eliminar este mensaje?')) {
      try {
        await deleteDoc(doc(db, 'salas', currentView, 'mensajes', msgId));
      } catch (err) {
        console.error('Error al eliminar mensaje:', err);
      }
    }
  };

  const startEditMessage = (msg) => {
    setEditingMsgId(msg.id);
    setEditingText(msg.text);
  };

  const saveEditMessage = async (msgId) => {
    const trimmed = editingText.trim();
    if (!trimmed || trimmed.length > MAX_MSG_LENGTH) return;
    try {
      await updateDoc(doc(db, 'salas', currentView, 'mensajes', msgId), {
        text: trimmed,
        edited: true
      });
      setEditingMsgId(null);
      setEditingText('');
    } catch (err) {
      console.error('Error al editar mensaje:', err);
    }
  };

  const handleDocSubmit = async (e) => {
    e.preventDefault();
    if (!hasRoomAccess || !isCurrentRoomView) return;
    const trimmedUrl = docInput.trim();

    if (!isValidGoogleUrl(trimmedUrl)) {
      setDocError('Por seguridad, solo se permiten enlaces oficiales de Google Docs o Google Drive (máx. 500 caracteres).');
      return;
    }

    setDocError('');
    setActiveDocUrl(trimmedUrl);
    setDocInput('');
    try {
      await updateDoc(doc(db, 'salas', currentView), { docUrl: trimmedUrl });
    } catch (err) {
      console.error('Error al guardar enlace del documento:', err);
      setDocError('No se pudo guardar el enlace. Verifica tu conexión o permisos.');
    }
  };

  const selectView = (view) => {
    setCurrentView(view);
    setIsMobileMenuOpen(false);
    setEditingMsgId(null);
    setDocError('');
    setArchiveStatusMsg('');
  };

  const categories = [
    'Todas',
    'Extractivismo y Minería',
    'Desigualdades Socio-Territoriales',
    'Configuraciones y Reformas Laborales',
    'Políticas de Inversión (RIGI / Súper RIGI)',
    'Perspectiva de Género',
    'UNCo (Fiske Menuco / Neuquén)'
  ];
  const filteredNews = selectedCategory === 'Todas' ? newsList : newsList.filter(n => n.tag === selectedCategory);

  const periods = [
    'Todos',
    'Néstor Kirchner y Cristina Fernández (2003-2015)',
    'Mauricio Macri (2015-2019)',
    'Alberto Fernández (2019-2023)',
    'Javier Milei (2023-Presente)'
  ];

  const normalizeNormKey = (normType) =>
    normalizeText(String(normType || '')).replace(/\./g, '').replace(/\s+/g, ' ').trim();

  const combinedGazetteNorms = (() => {
    const baseList = officialGazetteNorms.map((item) => ({ ...item, isMilestone: true }));
    if (!infolegLoaded) return baseList;
    const seenKeys = new Set(baseList.map((n) => normalizeNormKey(n.normType)));
    const dedupedExtra = infolegExtraNorms.filter((n) => {
      const k = normalizeNormKey(n.normType);
      if (!k || seenKeys.has(k)) return false;
      seenKeys.add(k);
      return true;
    });
    const merged = [...baseList, ...dedupedExtra];
    if (gazetteSortMode === 'recent') {
      return merged.sort((a, b) => String(b.sortDate || '').localeCompare(String(a.sortDate || '')));
    }
    return merged;
  })();

  const filteredLatestNorms = infolegLatestItems.filter((item) => {
    const matchType =
      latestNormTypeFilter === 'Todas' ||
      item.categoryType === latestNormTypeFilter;
    const matchAxis =
      selectedGazetteAxis === 'Todas' || item.axis === selectedGazetteAxis;
    let matchWindow = true;
    if (latestNormWindowDays > 0 && item.sortDate) {
      const normMs = Date.parse(item.sortDate);
      if (Number.isFinite(normMs)) {
        const cutoff = Date.now() - latestNormWindowDays * 24 * 60 * 60 * 1000;
        matchWindow = normMs >= cutoff;
      }
    }
    return matchType && matchAxis && matchWindow;
  });

  const filteredNorms = combinedGazetteNorms.filter((item) => {
    const matchPeriod = selectedPeriod === 'Todos' || item.period === selectedPeriod;
    const matchAxis = selectedGazetteAxis === 'Todas' || item.axis === selectedGazetteAxis;
    const q = normalizeText(gazetteSearch.trim());
    const matchSearch =
      !q ||
      normalizeText(`${item.normType} ${item.title} ${item.summary} ${item.axis}`).includes(q);
    return matchPeriod && matchAxis && matchSearch;
  }).slice(0, 40);

  // PANTALLA DE LOGIN
  if (!user) {
    return (
      <div className="flex h-screen bg-orange-50 items-center justify-center font-sans p-4">
        <div className="bg-white p-6 md:p-8 rounded-xl shadow-lg border border-orange-200 text-center max-w-md w-full">
          <h1 className="text-2xl md:text-3xl font-bold text-orange-800 mb-2">JIFADECS 2027</h1>
          <p className="text-sm md:text-base text-orange-600 mb-8">Diálogo de saberes para los desafíos contemporáneos</p>
          <button onClick={login} className="w-full bg-orange-500 text-white font-bold py-3 px-4 rounded-lg hover:bg-orange-600 transition-colors shadow-md">
            Iniciar sesión con Google
          </button>
        </div>
      </div>
    );
  }

  // INTERFAZ PRINCIPAL ADAPTABLE
  return (
    <div className="flex flex-col md:flex-row h-screen bg-orange-50 font-sans text-orange-900 overflow-hidden">

      {/* CABECERA MOVIL */}
      <div className="md:hidden flex items-center justify-between p-3 bg-orange-200 border-b border-orange-300 shadow-sm z-20">
        <div>
          <h1 className="text-lg font-bold text-orange-900 leading-tight">JIFADECS 2027</h1>
          <p className="text-[11px] text-orange-700 truncate max-w-[200px]">{user.displayName}</p>
        </div>
        <button
          onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
          className="px-3 py-1.5 bg-orange-500 text-white rounded-md font-bold text-sm shadow"
        >
          {isMobileMenuOpen ? '✕ Cerrar' : '☰ Menú / Salas'}
        </button>
      </div>

      {/* BARRA LATERAL */}
      <div className={`${isMobileMenuOpen ? 'fixed inset-0 top-[57px] z-30 flex' : 'hidden'} md:relative md:top-0 md:flex w-full md:w-64 bg-orange-100 border-r border-orange-200 flex-col shadow-sm`}>
        <div className="hidden md:block p-4 border-b border-orange-200 bg-orange-200/50">
          <h1 className="text-xl font-bold text-orange-800">JIFADECS 2027</h1>
          <p className="text-xs text-orange-700 mt-1 truncate">{user.displayName}</p>
          {isAdmin && <span className="inline-block mt-1 px-2 py-0.5 bg-orange-600 text-white text-[10px] font-bold rounded">Coordinación Autorizada</span>}
          <button onClick={logout} className="block text-xs text-orange-500 hover:text-orange-800 mt-2 font-semibold">Cerrar sesión</button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <div>
            <h2 className="text-xs font-semibold text-orange-500 uppercase tracking-wider mb-2">General</h2>
            <button onClick={() => selectView('chat-general')} className={`w-full text-left px-3 py-2.5 rounded-md transition-colors text-sm font-medium ${currentView === 'chat-general' ? 'bg-orange-500 text-white shadow' : 'hover:bg-orange-200 text-orange-800'}`}>💬 Chat General</button>
            <button onClick={() => selectView('noticias')} className={`w-full text-left px-3 py-2.5 rounded-md transition-colors mt-1 text-sm font-medium ${currentView === 'noticias' ? 'bg-orange-500 text-white shadow' : 'hover:bg-orange-200 text-orange-800'}`}>📰 Ejes y Noticias</button>
            <button onClick={() => selectView('boletin-oficial')} className={`w-full text-left px-3 py-2.5 rounded-md transition-colors mt-1 text-sm font-medium ${currentView === 'boletin-oficial' ? 'bg-orange-500 text-white shadow' : 'hover:bg-orange-200 text-orange-800'}`}>📜 Boletín Oficial / DNU</button>
            {isAdmin && (
              <button onClick={() => selectView('registro-debates')} className={`w-full text-left px-3 py-2.5 rounded-md transition-colors mt-1 text-sm font-medium ${currentView === 'registro-debates' ? 'bg-orange-500 text-white shadow' : 'hover:bg-orange-200 text-orange-800'}`}>🗂️ Registro Debates (24h)</button>
            )}
            <a
              href={DRIVE_REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full text-left px-3 py-2.5 rounded-md transition-colors mt-1 text-sm font-medium hover:bg-orange-200 text-orange-800 flex items-center justify-between"
            >
              <span>📚 Repositorio Bibliográfico</span>
              <span className="text-xs opacity-70">↗</span>
            </a>
            <button
              onClick={() => selectView('materiales-lectura')}
              className={`w-full text-left px-3 py-2.5 rounded-md transition-colors mt-1 text-sm font-medium leading-snug ${currentView === 'materiales-lectura' ? 'bg-orange-500 text-white shadow' : 'hover:bg-orange-200 text-orange-800'}`}
            >
              📖 Diversos materiales de lectura y revistas digitales
            </button>
          </div>

          {(isAdmin || visibleRooms.length > 0) && (
            <div>
              <div className="flex items-center justify-between mb-2">
                <h2 className="text-xs font-semibold text-orange-500 uppercase tracking-wider">Grupos de Trabajo</h2>
                {isAdmin && (
                  <button
                    onClick={handleAddRoom}
                    title="Crear nueva sala de monografía"
                    className="px-2 py-0.5 bg-orange-500 text-white rounded hover:bg-orange-600 text-xs font-bold shadow-sm"
                  >
                    + Sala
                  </button>
                )}
              </div>
              <div className="space-y-1.5">
                {visibleRooms.map((rm) => (
                  <div key={rm.id} className="flex flex-col gap-1">
                    {editingRoomId === rm.id && isAdmin ? (
                      <div className="flex items-center gap-1 bg-white p-1.5 rounded border border-orange-300">
                        <input
                          type="text"
                          value={editingRoomName}
                          onChange={(e) => setEditingRoomName(e.target.value)}
                          className="w-full px-1.5 py-0.5 text-xs border border-orange-200 rounded outline-none"
                          autoFocus
                        />
                        <button onClick={() => handleSaveRoomName(rm.id)} className="px-1.5 py-0.5 bg-orange-500 text-white text-[10px] font-bold rounded">OK</button>
                        <button onClick={() => setEditingRoomId(null)} className="px-1.5 py-0.5 bg-gray-200 text-gray-700 text-[10px] rounded">✕</button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => selectView(rm.id)}
                          className={`flex-1 text-left px-3 py-2 rounded-md transition-colors text-sm font-medium truncate ${currentView === rm.id ? 'bg-orange-500 text-white shadow' : 'hover:bg-orange-200 text-orange-800'}`}
                        >
                          📝 {rm.name}
                        </button>
                        {isAdmin && (
                          <div className="flex items-center shrink-0">
                            <button
                              onClick={() => { setEditingRoomId(rm.id); setEditingRoomName(rm.name); }}
                              title="Renombrar esta monografía"
                              className="p-1 text-orange-700 hover:bg-orange-200 rounded text-xs"
                            >
                              ✏️
                            </button>
                            <button
                              onClick={() => handleDeleteSpecificRoom(rm)}
                              title="Eliminar esta monografía"
                              className="p-1 text-red-600 hover:bg-red-100 rounded text-xs"
                            >
                              🗑️
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="md:hidden pt-4 border-t border-orange-200">
            <button onClick={logout} className="w-full text-left px-3 py-2 text-sm text-red-600 font-semibold">Cerrar sesión</button>
          </div>
        </div>
      </div>

      {/* AREA PRINCIPAL */}
      <div className="flex-1 flex flex-col overflow-hidden h-full">

        {/* VISTA 1: EJES Y NOTICIAS REGIONALES */}
        {currentView === 'noticias' && (
          <div className="flex-1 overflow-y-auto p-4 md:p-8 bg-orange-50/50">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-4">
              <div>
                <h2 className="text-2xl md:text-3xl font-bold text-orange-800">Actualidad Regional y Ejes Metodológicos</h2>
                <p className="text-xs md:text-sm text-orange-600 mt-1">
                  Río Negro y Neuquén (ciudades y poblados): extractivismo, agua, desigualdades, trabajo, género y UNCo.
                  {newsUpdatedAt && (
                    <span className="ml-2 inline-block text-[11px] font-semibold text-orange-700">
                      • Actualizado: {new Date(newsUpdatedAt).toLocaleString('es-AR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                    </span>
                  )}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => fetchLiveNews(true)}
                  disabled={loadingNews}
                  className="px-3 py-2 bg-orange-200 text-orange-900 rounded-lg font-semibold text-xs md:text-sm hover:bg-orange-300 transition-colors disabled:opacity-50"
                >
                  {loadingNews ? '🔄 Filtrando notas...' : '🔄 Actualizar titulares'}
                </button>
                <a
                  href="https://www.diariosargentinos.com.ar/web"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-4 py-2 bg-orange-500 text-white rounded-lg font-bold text-xs md:text-sm hover:bg-orange-600 shadow transition-colors flex items-center gap-1"
                >
                  🗞️ Diarios Argentinos ↗
                </a>
              </div>
            </div>

            <div className="flex flex-wrap gap-2 mb-6 pb-2 border-b border-orange-200">
              {categories.map(cat => (
                <button
                  key={cat}
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold transition-colors ${selectedCategory === cat ? 'bg-orange-600 text-white shadow-sm' : 'bg-orange-100 text-orange-800 hover:bg-orange-200'}`}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6">
              {filteredNews.map(news => {
                const ageHours = news.publishedAtMs ? (Date.now() - Number(news.publishedAtMs)) / (1000 * 60 * 60) : Infinity;
                const freshnessBadge = ageHours <= 24 ? 'Hoy' : ageHours <= 72 ? 'Reciente' : '';
                return (
                  <div key={news.id} className="bg-white p-4 md:p-6 rounded-lg shadow-sm border border-orange-100 hover:shadow-md transition-shadow flex flex-col justify-between">
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-block px-2.5 py-0.5 bg-orange-100 text-orange-800 text-[11px] font-bold rounded-full">{news.tag}</span>
                          {freshnessBadge && (
                            <span className="inline-block px-2 py-0.5 bg-emerald-100 text-emerald-800 text-[10px] font-bold rounded-full">
                              ✨ {freshnessBadge}
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] text-orange-500 font-medium text-right">{news.date} • {news.source}</span>
                      </div>
                      <h3 className="text-base md:text-lg font-bold text-orange-900 mb-2 leading-snug">{news.title}</h3>
                      <p className="text-orange-700 text-xs md:text-sm mb-4 line-clamp-3">{news.snippet}</p>
                    </div>
                    <a href={news.url} target="_blank" rel="noopener noreferrer" className="text-orange-600 font-bold text-xs md:text-sm hover:text-orange-800 self-start">Leer artículo completo →</a>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* VISTA 2: BOLETIN OFICIAL Y LEGISLACION HISTORICA (INFOLEG MODERNO + BASE CSV BAJO DEMANDA) */}
        {currentView === 'boletin-oficial' && (
          <div className="flex-1 overflow-y-auto p-4 md:p-8 bg-orange-50/50">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-4">
              <div>
                <h2 className="text-2xl md:text-3xl font-bold text-orange-800">Boletín Oficial y Legislación (InfoLEG)</h2>
                <p className="text-xs md:text-sm text-orange-600 mt-1">
                  Leyes, Decretos de Necesidad y Urgencia (DNU) y marcos normativos vinculados a los ejes temáticos de las Jornadas.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {!infolegLoaded && (
                  <button
                    onClick={loadInfolegOnDemand}
                    disabled={loadingInfoleg}
                    className="px-3 py-2 bg-orange-600 text-white rounded-lg font-bold text-xs md:text-sm hover:bg-orange-700 shadow transition-colors disabled:opacity-50"
                  >
                    {loadingInfoleg ? '🔄 Cargando base CSV...' : '📥 Cargar Base Completa InfoLEG'}
                  </button>
                )}
                <a
                  href="https://www.boletinoficial.gob.ar/seccion/primera"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-2 bg-orange-200 text-orange-900 rounded-lg font-bold text-xs md:text-sm hover:bg-orange-300 transition-colors"
                >
                  📜 Boletín Oficial del Día ↗
                </a>
                <a
                  href="https://www.argentina.gob.ar/normativa"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-4 py-2 bg-orange-500 text-white rounded-lg font-bold text-xs md:text-sm hover:bg-orange-600 shadow transition-colors"
                >
                  ⚖️ Buscador Nacional InfoLEG ↗
                </a>
              </div>
            </div>

            {/* APARTADO DESPLEGABLE: ULTIMAS ACTUALIZACIONES OFICIALES (GOBIERNO ACTUAL - INFOLEG) */}
            <div className="mb-5 bg-white border border-orange-300 rounded-xl shadow-sm overflow-hidden">
              <button
                type="button"
                onClick={() => setIsLatestNormsOpen((prev) => !prev)}
                className="w-full px-4 py-3 bg-orange-100/80 hover:bg-orange-200/70 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-left"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm md:text-base font-bold text-orange-900">
                    🔔 Últimas Actualizaciones Oficiales — Gobierno Actual (DNU, Decretos y Resoluciones)
                  </span>
                  <span className="px-2 py-0.5 bg-orange-600 text-white text-[11px] font-bold rounded-full">
                    {loadingInfolegLatest ? 'Cargando...' : `${infolegLatestMeta.total} recientes`}
                  </span>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  {infolegLatestMeta.updatedAt && (
                    <span className="text-[11px] text-orange-700 font-medium">
                      Sync: {new Date(infolegLatestMeta.updatedAt).toLocaleDateString('es-AR', { day: '2-digit', month: 'short', year: 'numeric' })}
                    </span>
                  )}
                  <span className="text-xs font-bold text-orange-800">
                    {isLatestNormsOpen ? '▲ Ocultar' : '▼ Desplegar'}
                  </span>
                </div>
              </button>

              {isLatestNormsOpen && (
                <div className="p-4 border-t border-orange-200 space-y-3 bg-orange-50/30">
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-1.5">
                      {['Todas', 'DNU', 'Decreto', 'Ley', 'Resolución', 'Disposición'].map((tipo) => {
                        const count = tipo === 'Todas'
                          ? infolegLatestMeta.total
                          : (infolegLatestMeta.countsByType?.[tipo] || 0);
                        return (
                          <button
                            key={tipo}
                            type="button"
                            onClick={() => setLatestNormTypeFilter(tipo)}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-bold transition-colors ${latestNormTypeFilter === tipo ? 'bg-orange-700 text-white shadow-sm' : 'bg-white border border-orange-200 text-orange-800 hover:bg-orange-100'}`}
                          >
                            {tipo} ({count})
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {[
                        { days: 7, label: '7 días' },
                        { days: 30, label: '30 días' },
                        { days: 90, label: '90 días' },
                        { days: 0, label: 'Todo 2023-Presente' }
                      ].map((win) => (
                        <button
                          key={win.days}
                          type="button"
                          onClick={() => setLatestNormWindowDays(win.days)}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${latestNormWindowDays === win.days ? 'bg-orange-900 text-white' : 'bg-orange-100 text-orange-900 hover:bg-orange-200'}`}
                        >
                          {win.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {loadingInfolegLatest ? (
                    <p className="text-xs text-orange-600 py-3">Cargando normas recientes de InfoLEG...</p>
                  ) : filteredLatestNorms.length === 0 ? (
                    <p className="text-xs text-orange-600 py-3">
                      No hay normas que coincidan con este filtro de tipo/ventana/eje. Probá ampliar el período a "Todo 2023-Presente" o cambiar el tipo.
                    </p>
                  ) : (
                    <div className="max-h-96 overflow-y-auto pr-1 grid grid-cols-1 md:grid-cols-2 gap-3">
                      {filteredLatestNorms.slice(0, 30).map((item) => {
                        const normMs = item.sortDate ? Date.parse(item.sortDate) : NaN;
                        const isVeryRecent = Number.isFinite(normMs) && (Date.now() - normMs) <= 14 * 24 * 60 * 60 * 1000;
                        const isDnu = item.categoryType === 'DNU';
                        return (
                          <div key={item.id} className="bg-white p-3.5 rounded-lg border border-orange-200 shadow-sm flex flex-col justify-between">
                            <div>
                              <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1.5">
                                <div className="flex items-center gap-1.5">
                                  <span className={`px-2 py-0.5 text-[10px] font-bold rounded ${isDnu ? 'bg-red-600 text-white' : 'bg-orange-600 text-white'}`}>
                                    {item.normType}
                                  </span>
                                  {isVeryRecent && (
                                    <span className="px-1.5 py-0.5 bg-emerald-100 text-emerald-800 text-[10px] font-bold rounded">
                                      Nuevo
                                    </span>
                                  )}
                                </div>
                                <span className="text-[10px] text-orange-600 font-semibold">{item.date}</span>
                              </div>
                              <h4 className="text-xs md:text-sm font-bold text-orange-950 leading-snug mb-1">{item.title}</h4>
                              {item.organismo && item.organismo !== item.title && (
                                <p className="text-[10px] text-orange-500 font-semibold mb-1 truncate">{item.organismo}</p>
                              )}
                              <p className="text-[11px] text-orange-700 line-clamp-2 mb-2">{item.summary}</p>
                              <span className="inline-block px-2 py-0.5 bg-orange-100 text-orange-800 text-[10px] font-semibold rounded mb-2">
                                {item.axis}
                              </span>
                            </div>
                            <div className="flex flex-wrap gap-1.5 pt-2 border-t border-orange-100">
                              <a
                                href={item.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="px-2.5 py-1 bg-orange-500 text-white rounded font-bold text-[11px] hover:bg-orange-600"
                              >
                                ⚖️ InfoLEG ↗
                              </a>
                              {item.boUrl && (
                                <a
                                  href={item.boUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="px-2.5 py-1 bg-orange-100 text-orange-900 rounded font-semibold text-[11px] hover:bg-orange-200"
                                >
                                  📜 Norma Original ↗
                                </a>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* BUSCADOR BAJO DEMANDA: SOLO DESCARGA LOS ARCHIVOS AL INTERACTUAR */}
            <div className="mb-4 flex flex-col sm:flex-row gap-2">
              <input
                type="search"
                value={gazetteSearch}
                onFocus={loadInfolegOnDemand}
                onChange={(e) => {
                  setGazetteSearch(e.target.value);
                  if (!infolegLoaded) loadInfolegOnDemand();
                }}
                placeholder="Buscar por número de Ley/DNU o palabra clave (carga la base actualizada al escribir)..."
                className="flex-1 px-4 py-2.5 bg-white border border-orange-300 rounded-lg text-xs md:text-sm text-orange-900 focus:ring-2 focus:ring-orange-400 outline-none shadow-sm"
              />
              {infolegLoaded && (
                <button
                  type="button"
                  onClick={() => setGazetteSortMode((prev) => prev === 'recent' ? 'milestones' : 'recent')}
                  className="px-3 py-2 bg-orange-100 border border-orange-300 text-orange-900 rounded-lg text-xs font-bold hover:bg-orange-200 whitespace-nowrap"
                >
                  {gazetteSortMode === 'recent' ? '📅 Orden: Más recientes' : '⭐ Orden: Hitos primero'}
                </button>
              )}
            </div>

            {/* FILTRO POR TITULOS / EJES METODOLOGICOS DE LAS JORNADAS */}
            <div className="flex flex-wrap gap-2 mb-3">
              {categories.map(cat => (
                <button
                  key={cat}
                  onClick={() => setSelectedGazetteAxis(cat)}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold transition-colors ${selectedGazetteAxis === cat ? 'bg-orange-600 text-white shadow-sm' : 'bg-orange-100 text-orange-800 hover:bg-orange-200'}`}
                >
                  {cat}
                </button>
              ))}
            </div>

            {/* FILTRO POR PERIODO PRESIDENCIAL */}
            <div className="flex flex-wrap gap-2 mb-6 pb-2 border-b border-orange-200">
              {periods.map(per => (
                <button
                  key={per}
                  onClick={() => setSelectedPeriod(per)}
                  className={`px-3 py-1 rounded-full text-[11px] font-semibold transition-colors ${selectedPeriod === per ? 'bg-orange-800 text-white shadow-sm' : 'bg-orange-200/70 text-orange-900 hover:bg-orange-200'}`}
                >
                  {per}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6">
              {filteredNorms.map(item => {
                const rel = item.rawId && infolegRelations ? infolegRelations[item.rawId] : null;
                const isExpanded = item.rawId && expandedNormId === item.rawId;

                return (
                  <div key={item.id} className="bg-white p-4 md:p-6 rounded-lg shadow-sm border border-orange-100 hover:shadow-md transition-shadow flex flex-col justify-between">
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                        <span className="inline-block px-2.5 py-0.5 bg-orange-600 text-white text-[11px] font-bold rounded">{item.normType}</span>
                        <span className="text-[11px] text-orange-700 font-semibold">{item.period}</span>
                      </div>
                      <h3 className="text-base md:text-lg font-bold text-orange-900 mb-2 leading-snug">{item.title}</h3>
                      <p className="text-orange-700 text-xs md:text-sm mb-3">{item.summary}</p>
                      <span className="inline-block px-2 py-0.5 bg-orange-100 text-orange-800 text-[10px] font-bold rounded mb-4">
                        Eje vinculado: {item.axis} • Promulgación/Publicación: {item.date}
                      </span>
                    </div>

                    <div>
                      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-orange-100">
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3 py-1.5 bg-orange-500 text-white rounded-md font-bold text-xs hover:bg-orange-600 shadow-sm transition-colors"
                        >
                          ⚖️ Texto completo en InfoLEG ↗
                        </a>
                        {item.boUrl && (
                          <a
                            href={item.boUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="px-3 py-1.5 bg-orange-100 text-orange-900 rounded-md font-semibold text-xs hover:bg-orange-200 transition-colors"
                          >
                            📜 Ficha Normativa / B.O. ↗
                          </a>
                        )}
                        {item.rawId && (item.modificaCount > 0 || item.modificadaPorCount > 0) && (
                          <button
                            type="button"
                            onClick={() => toggleNormRelations(item.rawId)}
                            className="px-2.5 py-1.5 bg-orange-50 border border-orange-200 text-orange-800 rounded-md font-bold text-[11px] hover:bg-orange-100"
                          >
                            {isExpanded ? '▲ Ocultar vínculos' : `🔗 Vínculos (${item.modificaCount}/${item.modificadaPorCount})`}
                          </button>
                        )}
                      </div>

                      {isExpanded && (
                        <div className="mt-3 p-3 bg-orange-50/70 rounded border border-orange-200 text-[11px] text-orange-900">
                          {loadingRelations ? (
                            <p>Cargando normas modificadas y modificatorias...</p>
                          ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <div>
                                <strong>Modifica a ({rel?.modifica_a?.length || 0}):</strong>
                                <ul className="list-disc list-inside mt-1 space-y-0.5">
                                  {(rel?.modifica_a || []).map((m, i) => (
                                    <li key={i}>{m.tipo} {m.numero} ({m.fecha})</li>
                                  ))}
                                </ul>
                              </div>
                              <div>
                                <strong>Modificada por ({rel?.modificada_por?.length || 0}):</strong>
                                <ul className="list-disc list-inside mt-1 space-y-0.5">
                                  {(rel?.modificada_por || []).map((m, i) => (
                                    <li key={i}>{m.tipo} {m.numero} ({m.fecha})</li>
                                  ))}
                                </ul>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* VISTA 3: REPOSITORIO Y REGISTRO DE DEBATES CADA 24 HORAS (SOLO VISIBLE Y EJECUTABLE POR CUENTAS AUTORIZADAS) */}
        {currentView === 'registro-debates' && isAdmin && (
          <div className="flex-1 overflow-y-auto p-4 md:p-8 bg-orange-50/50">
            <div className="max-w-4xl mx-auto space-y-6">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <h2 className="text-2xl md:text-3xl font-bold text-orange-800">Repositorio de Debates (Registro cada 24 hs)</h2>
                  <p className="text-xs md:text-sm text-orange-600 mt-1">
                    Tus dos documentos de Google Docs ya están integrados en el código base. Podés abrirlos directo, copiar el registro con 1 toque desde el celular o leerlo acá mismo.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => runDebateArchiveSync(true)}
                    disabled={isSyncingArchive}
                    className="px-3 py-2 bg-orange-600 text-white rounded-lg font-bold text-xs md:text-sm hover:bg-orange-700 shadow disabled:opacity-50"
                  >
                    {isSyncingArchive ? '🔄 Actualizando...' : '🔄 Actualizar Registro 24h Ahora'}
                  </button>
                  <a
                    href={CHATS_FOLDER_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-2 bg-orange-200 text-orange-900 rounded-lg font-bold text-xs md:text-sm hover:bg-orange-300"
                  >
                    📁 Carpeta Drive ↗
                  </a>
                </div>
              </div>

              {archiveStatusMsg && (
                <div className="p-3 bg-orange-100 border border-orange-300 text-orange-900 text-xs md:text-sm font-semibold rounded-lg shadow-sm">
                  {archiveStatusMsg}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-white p-5 rounded-xl border border-orange-200 shadow-sm flex flex-col justify-between">
                  <div>
                    <span className="inline-block px-2.5 py-0.5 bg-orange-100 text-orange-800 text-xs font-bold rounded-full mb-2">Documento 1 (Fijo en código)</span>
                    <h3 className="text-lg font-bold text-orange-900 mb-1">Chat General Interdisciplinario</h3>
                    <p className="text-xs text-orange-700 mb-4">
                      Historial cronológico de todas las intervenciones del Chat Principal.
                    </p>
                  </div>
                  <div className="flex flex-col gap-2">
                    <a
                      href={DEFAULT_GENERAL_CHAT_DOC_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full py-2.5 px-4 bg-orange-500 text-white rounded-lg font-bold text-xs md:text-sm text-center hover:bg-orange-600 shadow-sm"
                    >
                      📄 Abrir Google Doc de Chat General ↗
                    </a>
                    <button
                      onClick={() => handleCopyArchiveToClipboard('general')}
                      className="w-full py-2 px-3 bg-orange-200 text-orange-900 rounded-lg font-bold text-xs hover:bg-orange-300"
                    >
                      📋 Copiar registro al portapapeles (para celular)
                    </button>
                    <button
                      onClick={() => handleDownloadArchiveFile('general')}
                      className="w-full py-2 px-3 bg-orange-100 text-orange-800 rounded-lg font-semibold text-xs hover:bg-orange-200"
                    >
                      ⬇️ Descargar archivo (.txt)
                    </button>
                  </div>
                </div>

                <div className="bg-white p-5 rounded-xl border border-orange-200 shadow-sm flex flex-col justify-between">
                  <div>
                    <span className="inline-block px-2.5 py-0.5 bg-orange-100 text-orange-800 text-xs font-bold rounded-full mb-2">Documento 2 (Unificado por Sala)</span>
                    <h3 className="text-lg font-bold text-orange-900 mb-1">Chat de Salas de Debate</h3>
                    <p className="text-xs text-orange-700 mb-4">
                      Reúne en un solo documento los debates de todas las monografías separados por el nombre de cada sala.
                    </p>
                  </div>
                  <div className="flex flex-col gap-2">
                    <a
                      href={DEFAULT_SALAS_CHAT_DOC_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full py-2.5 px-4 bg-orange-500 text-white rounded-lg font-bold text-xs md:text-sm text-center hover:bg-orange-600 shadow-sm"
                    >
                      📄 Abrir Google Doc de Salas de Debate ↗
                    </a>
                    <button
                      onClick={() => handleCopyArchiveToClipboard('salas')}
                      className="w-full py-2 px-3 bg-orange-200 text-orange-900 rounded-lg font-bold text-xs hover:bg-orange-300"
                    >
                      📋 Copiar todas las Salas al portapapeles (celular)
                    </button>
                    <button
                      onClick={() => handleDownloadArchiveFile('salas')}
                      className="w-full py-2 px-3 bg-orange-100 text-orange-800 rounded-lg font-semibold text-xs hover:bg-orange-200"
                    >
                      ⬇️ Descargar corte unificado (.txt)
                    </button>
                  </div>
                </div>
              </div>

              <div className="bg-white rounded-xl border border-orange-200 shadow-sm overflow-hidden">
                <div className="flex border-b border-orange-200 bg-orange-100">
                  <button
                    onClick={() => setArchivePreviewTab('general')}
                    className={`flex-1 py-2.5 text-xs font-bold text-center border-b-2 ${archivePreviewTab === 'general' ? 'border-orange-600 text-orange-900 bg-white' : 'border-transparent text-orange-700'}`}
                  >
                    👁️ Vista Previa: Chat General
                  </button>
                  <button
                    onClick={() => setArchivePreviewTab('salas')}
                    className={`flex-1 py-2.5 text-xs font-bold text-center border-b-2 ${archivePreviewTab === 'salas' ? 'border-orange-600 text-orange-900 bg-white' : 'border-transparent text-orange-700'}`}
                  >
                    👁️ Vista Previa: Salas (Separadas por Nombre)
                  </button>
                </div>
                <div className="p-4">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[11px] text-orange-600 font-semibold">
                      Último corte automático 24h: {lastArchiveSyncMs ? new Date(lastArchiveSyncMs).toLocaleString('es-AR') : 'Tocá "Actualizar Registro 24h Ahora" para generar el primer corte'}
                    </span>
                  </div>
                  <pre className="w-full max-h-80 overflow-y-auto p-3 bg-orange-50/70 border border-orange-200 rounded text-[11px] md:text-xs text-orange-950 whitespace-pre-wrap font-mono leading-relaxed">
                    {archivePreviewTab === 'general'
                      ? (compiledGeneralText || 'Todavía no se generó la vista previa. Tocá el botón "🔄 Actualizar Registro 24h Ahora" arriba.')
                      : (compiledSalasText || 'Todavía no se generó la vista previa. Tocá el botón "🔄 Actualizar Registro 24h Ahora" arriba.')}
                  </pre>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* VISTA 3B: DIVERSOS MATERIALES DE LECTURA Y REVISTAS DIGITALES */}
        {currentView === 'materiales-lectura' && (
          <div className="flex-1 overflow-y-auto p-4 md:p-8 bg-orange-50/50">
            <div className="max-w-5xl mx-auto">
              <div className="mb-6 pb-4 border-b border-orange-200">
                <h2 className="text-2xl md:text-3xl font-bold text-orange-800">
                  Diversos materiales de lectura y revistas digitales
                </h2>
                <p className="text-xs md:text-sm text-orange-600 mt-1">
                  Accesos directos a bibliotecas abiertas, repositorios universitarios y portales de revistas científicas para consulta bibliográfica de las Jornadas.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6">
                {READING_MATERIALS_LINKS.map((item) => (
                  <div
                    key={item.id}
                    className="bg-white p-5 md:p-6 rounded-xl shadow-sm border border-orange-200 hover:shadow-md transition-shadow flex flex-col justify-between"
                  >
                    <div>
                      <span className="inline-block px-2.5 py-0.5 bg-orange-100 text-orange-800 text-[11px] font-bold rounded-full mb-2">
                        {item.institution}
                      </span>
                      <h3 className="text-base md:text-lg font-bold text-orange-900 mb-2 leading-snug">
                        {item.title}
                      </h3>
                      <p className="text-orange-700 text-xs md:text-sm mb-3 leading-relaxed">
                        {item.description}
                      </p>
                      <p className="text-[11px] text-orange-500 break-all mb-4 font-mono">
                        {item.url}
                      </p>
                    </div>
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 bg-orange-500 text-white rounded-lg font-bold text-xs md:text-sm hover:bg-orange-600 shadow-sm transition-colors self-start"
                    >
                      📖 Acceder al portal ↗
                    </a>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* VISTA 4: SALAS DE MONOGRAFIA (SOLO SI TIENE ACCESO, SIN CARTELES DE BLOQUEO) Y CHAT GENERAL */}
        {(currentView === 'chat-general' || (isCurrentRoomView && hasRoomAccess)) && (
          <div className="flex-1 flex flex-col h-full overflow-hidden">

            {/* PANEL DE GESTION DE INTEGRANTES DE LA SALA (SOLO VISIBLE PARA CUENTAS AUTORIZADAS) */}
            {isCurrentRoomView && isAdmin && (
              <div className="bg-orange-200/70 border-b border-orange-300 px-3 py-2 shrink-0">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-bold text-orange-900">🔒 Integrantes con visibilidad en {currentRoomObj?.name || currentView}:</span>
                    {effectiveAllowedEmails.length === 0 ? (
                      <span className="text-[11px] text-orange-700 italic">Oculta para otros usuarios (agregá correos para que les aparezca esta sala)</span>
                    ) : (
                      effectiveAllowedEmails.map(emailItem => (
                        <span key={emailItem} className="inline-flex items-center gap-1 px-2 py-0.5 bg-white text-orange-900 rounded-full text-[11px] border border-orange-300">
                          {emailItem}
                          <button
                            onClick={() => handleRemoveAllowedEmail(emailItem)}
                            title="Ocultar sala para este correo"
                            className="text-red-600 font-bold hover:text-red-800"
                          >
                            ✕
                          </button>
                        </span>
                      ))
                    )}
                  </div>
                  <form onSubmit={handleAddAllowedEmail} className="flex gap-1.5 shrink-0">
                    <input
                      type="email"
                      value={newAllowedEmailInput}
                      onChange={(e) => setNewAllowedEmailInput(e.target.value)}
                      placeholder="correo@ejemplo.com"
                      className="px-2.5 py-1 text-xs bg-white border border-orange-300 rounded outline-none"
                    />
                    <button type="submit" className="px-3 py-1 bg-orange-600 text-white text-xs font-bold rounded hover:bg-orange-700">
                      + Habilitar Sala
                    </button>
                  </form>
                </div>
              </div>
            )}

            {/* SELECTOR DE PESTAÑAS EN TODOS LOS DISPOSITIVOS (PC Y MOVIL) */}
            {isCurrentRoomView && (
              <div className="flex border-b border-orange-200 bg-orange-100 shrink-0">
                <button
                  onClick={() => setRoomTab('doc')}
                  className={`flex-1 py-2.5 md:py-3 text-xs md:text-sm font-bold text-center border-b-2 transition-colors ${roomTab === 'doc' ? 'border-orange-500 text-orange-900 bg-white' : 'border-transparent text-orange-600 hover:bg-orange-200/50'}`}
                >
                  📄 Documento Sala
                </button>
                <button
                  onClick={() => setRoomTab('chat')}
                  className={`flex-1 py-2.5 md:py-3 text-xs md:text-sm font-bold text-center border-b-2 transition-colors ${roomTab === 'chat' ? 'border-orange-500 text-orange-900 bg-white' : 'border-transparent text-orange-600 hover:bg-orange-200/50'}`}
                >
                  💬 Debate ({messages.length})
                </button>
              </div>
            )}

            {/* ZONA DE DOCUMENTO (PESTAÑA DOCUMENTO EN TODOS LOS DISPOSITIVOS) */}
            {isCurrentRoomView && roomTab === 'doc' && (
              <div className="flex flex-1 flex-col bg-white h-full overflow-hidden">
                <div className="p-3 md:p-4 bg-orange-100/30 border-b border-orange-200">
                  <div className="bg-yellow-50 border-l-4 border-yellow-400 p-2 mb-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <p className="text-xs text-yellow-800">
                      ⚠️ <strong>Importante:</strong> Compartir este documento solo con los integrantes del grupo y coordinación.
                    </p>
                    {activeDocUrl && isValidGoogleUrl(activeDocUrl) && (
                      <a
                        href={activeDocUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-3 py-1 bg-orange-600 text-white rounded font-bold text-xs hover:bg-orange-700 shadow-sm whitespace-nowrap self-start sm:self-auto"
                      >
                        📄 Abrir en pestaña de Google Docs ↗
                      </a>
                    )}
                  </div>
                  <form onSubmit={handleDocSubmit} className="flex gap-2">
                    <input
                      type="url"
                      value={docInput}
                      onChange={(e) => setDocInput(e.target.value)}
                      placeholder="Pega el enlace de Google Docs (https://docs.google.com/...)"
                      className="flex-1 px-3 py-1.5 md:py-2 border border-orange-300 rounded text-xs md:text-sm focus:ring-2 focus:ring-orange-400 outline-none"
                    />
                    <button type="submit" className="px-3 md:px-4 py-1.5 md:py-2 bg-orange-500 text-white rounded font-semibold text-xs md:text-sm hover:bg-orange-600 whitespace-nowrap">Incrustar</button>
                  </form>
                  {docError && <p className="text-xs text-red-600 mt-1.5 font-semibold">{docError}</p>}
                </div>

                <div className="flex-1 bg-gray-50 p-1 md:p-2 overflow-hidden">
                  {activeDocUrl && isValidGoogleUrl(activeDocUrl) ? (
                    <iframe
                      src={activeDocUrl}
                      className="w-full h-full border-0 rounded shadow-inner"
                      title="Documento Colaborativo"
                    />
                  ) : (
                    <div className="h-full flex items-center justify-center text-orange-400 text-xs md:text-sm p-4 text-center">
                      No hay un documento activo en esta sala. Pega el enlace arriba para incrustarlo.
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ZONA DE CHAT (PESTAÑA DEBATE EN SALAS O VISTA DE CHAT GENERAL) */}
            {(currentView === 'chat-general' || (isCurrentRoomView && roomTab === 'chat')) && (
              <div className="w-full max-w-4xl mx-auto md:my-6 md:rounded-xl md:shadow-lg md:border flex-1 bg-white flex flex-col border-orange-200 h-full overflow-hidden">
                <div className="p-3 md:p-4 border-b border-orange-200 bg-orange-100/50 flex justify-between items-center">
                  <h3 className="font-bold text-orange-800 text-sm md:text-base">
                    {currentView === 'chat-general' ? 'Chat General Interdisciplinario' : `Debate - ${currentRoomObj?.name || currentView}`}
                  </h3>
                </div>

                <div className="flex-1 p-3 md:p-4 overflow-y-auto bg-orange-50/30 flex flex-col gap-3">
                  {messages.length === 0 && <div className="text-center text-xs text-orange-400 mt-4">Comienza el debate...</div>}
                  {messages.map((msg) => {
                    const isMine = msg.uid
                      ? msg.uid === user.uid
                      : String(msg.email || '').trim().toLowerCase() === userEmailLower;
                    return (
                      <div key={msg.id} className={`max-w-[90%] md:max-w-[85%] p-2.5 md:p-3 rounded-lg text-xs md:text-sm ${isMine ? 'bg-orange-500 text-white self-end rounded-tr-none shadow-sm' : 'bg-orange-100 text-orange-900 self-start rounded-tl-none border border-orange-200'}`}>
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className={`text-[10px] font-bold ${isMine ? 'text-orange-100' : 'text-orange-600'}`}>
                            {msg.sender} {msg.edited && <span className="italic font-normal opacity-80">(editado)</span>}
                          </span>

                          {(isMine || isAdmin) && editingMsgId !== msg.id && (
                            <div className="flex items-center gap-1.5 opacity-80 hover:opacity-100">
                              {(isMine || isAdmin) && (
                                <button onClick={() => startEditMessage(msg)} title="Editar mensaje" className="hover:scale-110 transition-transform text-[11px]">
                                  ✏️
                                </button>
                              )}
                              <button onClick={() => handleDeleteMessage(msg.id)} title="Borrar mensaje" className="hover:scale-110 transition-transform text-[11px]">
                                🗑️
                              </button>
                            </div>
                          )}
                        </div>

                        {editingMsgId === msg.id ? (
                          <div className="mt-1 flex flex-col gap-1.5">
                            <input
                              type="text"
                              value={editingText}
                              maxLength={MAX_MSG_LENGTH}
                              onChange={(e) => setEditingText(e.target.value)}
                              className="w-full px-2 py-1 text-xs text-orange-900 bg-white rounded border border-orange-300 outline-none"
                              autoFocus
                            />
                            <div className="flex justify-end gap-1 text-[10px]">
                              <button onClick={() => setEditingMsgId(null)} className="px-2 py-0.5 bg-orange-700 text-white rounded">Cancelar</button>
                              <button onClick={() => saveEditMessage(msg.id)} className="px-2 py-0.5 bg-white text-orange-600 font-bold rounded shadow">Guardar</button>
                            </div>
                          </div>
                        ) : (
                          <div className="break-words leading-relaxed">{msg.text}</div>
                        )}
                      </div>
                    );
                  })}
                  <div ref={chatEndRef} />
                </div>

                <form onSubmit={sendMessage} className="p-2.5 md:p-4 border-t border-orange-200 bg-white flex gap-2">
                  <input
                    type="text"
                    value={newMessage}
                    maxLength={MAX_MSG_LENGTH}
                    onChange={(e) => setNewMessage(e.target.value)}
                    placeholder="Escribe un mensaje..."
                    className="flex-1 px-3 py-2 text-xs md:text-sm border border-orange-300 rounded focus:ring-2 focus:ring-orange-400 outline-none"
                  />
                  <button
                    type="submit"
                    disabled={isSending}
                    className="px-4 py-2 bg-orange-500 text-white rounded font-bold hover:bg-orange-600 text-sm disabled:opacity-50"
                  >
                    →
                  </button>
                </form>
              </div>
            )}

          </div>
        )}
      </div>
    </div>
  );
};

export default FadecsWorkspace;
