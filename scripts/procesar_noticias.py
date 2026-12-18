"""Generador incremental y pre-filtrado de noticias regionales (Río Negro y Neuquén) para JIFADECS 2027.

Características principales:
- Acumulación incremental: conserva noticias válidas de los últimos 45 días en lugar de borrar
  el archivo anterior cuando entran pocas notas nuevas.
- Cobertura regional amplia: consulta más de 20 feeds RSS directos verificados de medios locales
  de Río Negro y Neuquén (Alto Valle, Valle Medio, Valle Inferior, Zona Andina, Neuquén Capital,
  Comarca Petrolera y Cordillera).
- Filtros precisos con límites de palabra (\b): evita falsos negativos como "aprobó" vs "robo",
  "cabaña"/"acaba" vs "CABA", "resalta" vs "Salta", "cambio climático" vs "clima".
- Diversidad de medios: limita la repetición de un mismo diario por eje y de forma global.
"""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import html
import json
import os
import re
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse
import urllib.request
import xml.etree.ElementTree as ET

OUTPUT_PATH = os.path.join("public", "data", "noticias-actualizadas.json")
MAX_PER_AXIS = 12
MAX_PER_SOURCE_PER_AXIS = 2
MAX_PER_SOURCE_GLOBAL = 10
RETENTION_DAYS = 90
RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1000
LEAD_CHAR_LIMIT = 260
SNIPPET_CHAR_LIMIT = 300
REQUEST_TIMEOUT = 10
MAX_RSS_BYTES = 1_500_000

EXCLUDED_URL_SEGMENTS = (
    "/policiales/", "/policial/", "/policia/", "/seguridad/", "/judiciales/",
    "/deportes/", "/deporte/", "/espectaculos/", "/espectaculo/",
    "/horoscopo/", "/farandula/", "/clima/", "/tiempo/",
    "/pais/", "/mundo/", "/internacionales/", "/internacional/",
)

DOMAIN_MAP = {
    "rionegro.com.ar": "Diario Río Negro",
    "anroca.com.ar": "ANRoca",
    "mejorinformado.com": "Mejor Informado",
    "elcordillerano.com.ar": "El Cordillerano",
    "anbariloche.com.ar": "ANBariloche",
    "adnrionegro.com.ar": "ADN Río Negro",
    "noticiasnet.com.ar": "NoticiasNet",
    "lmcipolletti.com": "LM Cipolletti",
    "lmcipolletti.com.ar": "LM Cipolletti",
    "lmneuquen.com": "LM Neuquén",
    "mase.lmneuquen.com": "Más Energía",
    "masp.lmneuquen.com": "Más Producción",
    "realidadsm.com": "Realidad SM",
    "eldiarioar.com": "elDiarioAR",
    "movimientoalternativa.com.ar": "Movimiento Alternativa",
    "zapalaya.com.ar": "Zapala Ya",
    "fuego24.com": "Fuego 24",
    "damenoticias.com": "Paralelo Sur",
    "diarioandino.com.ar": "Diario Andino",
    "elperiodicoderincon.com.ar": "El Periódico de Rincón",
    "laangosturadigital.com.ar": "La Angostura Digital",
    "diariamenteneuquen.com.ar": "Diariamente Neuquén",
    "neuquenalinstante.com.ar": "Neuquén al Instante",
    "elcomahueonline.com": "El Comahue Online",
    "neuquenonline.com.ar": "Neuquén Online",
    "neuquen24horas.com": "Neuquén 24 Horas",
    "alertadigital.ar": "Alerta Digital",
    "neuquendigitalnoticias.com.ar": "Neuquén Digital Noticias",
    "neuquenweb.com": "Neuquén Web",
    "neuqueninforma.gob.ar": "Neuquén Informa",
    "cutralcoalinstante.com": "Cutral Co al Instante",
    "hechosdezapala.com": "Hechos de Zapala",
    "limaynoticias.com": "Limay Noticias",
    "vdmnoticias.com": "VDM Noticias",
    "riocoloradoinforma.com.ar": "Río Colorado Informa",
    "vivoinformado.com.ar": "Vivo Informado",
    "hoyvallemedio.ar": "Hoy Valle Medio",
    "barilochedigital.com": "Bariloche Digital",
    "cipollettidigital.com.ar": "Cipolletti Digital",
    "cipo360.com.ar": "Cipo 360",
    "diariolapalabra.com.ar": "Diario La Palabra",
    "estoquepasa.com.ar": "Esto Que Pasa",
    "loprincipal.com.ar": "Lo Principal",
    "gnrnoticias.com": "GNR Noticias",
    "canal10.com.ar": "Canal 10 Río Negro",
    "agencia.farco.org.ar": "Agencia Farco",
    "vacamuerta.ar": "VacaMuerta.ar",
}

# Medios estrictamente locales de Río Negro y Neuquén (excluye medios nacionales como elDiarioAR o Farco)
NON_LOCAL_DOMAINS = {"eldiarioar.com", "agencia.farco.org.ar"}
LOCAL_RN_NQ_DOMAINS = {d for d in DOMAIN_MAP if d not in NON_LOCAL_DOMAINS}
LOCAL_RN_NQ_SOURCE_NAMES = {DOMAIN_MAP[d] for d in LOCAL_RN_NQ_DOMAINS}

RN_NQ_TERRITORY_TERMS = [
    "rio negro", "neuquen", "rionegrino", "rionegrina", "neuquino", "neuquina",
    "alto valle", "valle medio", "linea sur", "comahue", "norpatagonia",
    "golfo san matias", "vaca muerta", "fiske menuco", "rio limay", "rio colorado",
    "general roca", "cipolletti", "bariloche", "san carlos de bariloche", "viedma",
    "allen", "villa regina", "cinco saltos", "catriel", "choele choel",
    "chimpay", "belisle", "luis beltran", "darwin", "coronel gomez", "cervantes",
    "ingeniero jacobacci", "jacobacci", "maquinchao", "los menucos", "sierra grande",
    "las grutas", "san antonio oeste", "san antonio este", "el bolson", "dina huapi",
    "comallo", "pilcaniyeu", "valcheta", "general conesa", "guardia mitre",
    "campo grande", "sargento vidal", "barda del medio", "contralmirante cordero",
    "fernandez oro", "cerro policia", "aguada guzman", "mencue", "el cuy",
    "sierra colorada", "ramos mexia", "clemente onelli", "mainque", "ingeniero huergo",
    "general godoy", "chichinales", "valle azul", "lamarque", "pomona",
    "plottier", "centenario", "senillosa", "vista alegre", "cutral co", "plaza huincul",
    "zapala", "san martin de los andes", "villa la angostura", "junin de los andes",
    "chos malal", "rincon de los sauces", "anelo", "villa pehuenia", "moquehue",
    "alumine", "loncopue", "las lajas", "picun leufu", "piedra del aguila", "el chocon",
    "villa el chocon", "las ovejas", "andacollo", "huinganco", "taquimilan", "el huecu",
    "mariano moreno", "las coloradas", "caviahue", "copahue", "buta ranquil",
    "barrancas", "sauzal bonito", "san patricio del chanar", "el cholar", "tricao malal",
    "unco", "fadecs", "unter", "aten", "adunc", "soyem", "calcatreu", "alpat",
]

EXCLUDED_OTHER_PROVINCES = [
    "provincia de buenos aires", "caba", "capital federal", "amba", "conurbano", "la plata",
    "mar del plata", "bahia blanca", "cordoba", "rosario", "santa fe", "mendoza",
    "tucuman", "salta", "jujuy", "chubut", "rawson", "trelew", "puerto madryn",
    "comodoro rivadavia", "esquel", "santa cruz", "rio gallegos", "el calafate",
    "tierra del fuego", "ushuaia", "rio grande", "la pampa", "santa rosa",
    "general pico", "san luis", "san juan", "la rioja", "catamarca",
    "santiago del estero", "chaco", "resistencia", "formosa", "misiones",
    "posadas", "corrientes", "entre rios", "parana",
    "patagones", "carmen de patagones", "puerto montt", "osorno", "temuco", "chile",
]

# Exclusiones evaluadas con límite de palabra (\b) para evitar falsos positivos
# (ej: "aprobo" no matchea "robo", "cambio climatico" no matchea "pronostico", "partido politico" no matchea "futbol")
GLOBAL_EXCLUSIONS = [
    "accidente", "choque", "choco", "colision", "siniestro vial", "volco", "vuelco",
    "muerto", "fallecio", "fallecido", "fatal",
    "policial", "policiales", "policia", "gendarmeria", "prefectura",
    "detenido", "detenidos", "detuvieron", "comisaria", "911",
    "robo", "robos", "robaron", "asalto", "asaltaron", "hurto", "fuga", "escapo", "profugo",
    "allanan", "allanar", "allanaron", "allanamiento", "secuestraron", "pedido de captura",
    "machete", "machetazos", "golpear", "disparo", "balazo", "tiroteo", "armas", "municiones",
    "crimen", "homicidio", "autopsia", "estafa", "narcotrafico", "narco", "narcomenudeo",
    "estupefacientes", "cocaina", "marihuana", "abuso infantil", "abuso sexual",
    "abusar", "violar", "violacion", "condenado", "condenaron", "prision",
    "prision preventiva", "imputado", "imputados", "tobillera",
    "incendio", "incendios", "fuego arraso", "controles sobre el fuego",
    "pronostico del tiempo", "alerta meteorologico", "meteorologico", "tornado", "temporal",
    "futbol", "colapinto", "superliga", "copa libertadores", "primera division",
    "torneo", "campeonato", "campeones", "campeonas",
    "torneo apertura", "torneo clausura", "boca juniors", "river plate", "seleccion argentina",
    "papa francisco", "vaticano", "espectaculo", "espectaculos", "famosos", "farandula",
    "horoscopo", "gran hermano", "quiniela", "loteria", "telekino",
    "cajas navidenas", "navidad solidaria", "papa noel",
    "cayo al arroyo", "cayo al canal", "rescataron", "ahogado", "buscan a",
    "ambulancia", "herido", "heridos", "heridas", "lesionado", "lesionados", "lesionadas", "hospitalizaron",
]

THEMATIC_FEEDS = [
    {
        "tag": "Extractivismo y Minería",
        "rss": 'https://news.google.com/rss/search?q=(extractivismo+OR+megamineria+OR+fracking+OR+Calcatreu+OR+"Golfo+San+Matias"+OR+oleoducto)+(agua+OR+ambiental+OR+comunidad)+("Rio+Negro"+OR+Neuquen)+-accidente+-choque&hl=es-419&gl=AR&ceid=AR:es-419',
    },
    {
        "tag": "Desigualdades Socio-Territoriales",
        "rss": 'https://news.google.com/rss/search?q=(pobreza+OR+desigualdad+OR+alquileres+OR+habitacional+OR+"barrios+populares")+("Rio+Negro"+OR+Neuquen+OR+Cipolletti+OR+Bariloche+OR+"General+Roca")+-accidente+-choque&hl=es-419&gl=AR&ceid=AR:es-419',
    },
    {
        "tag": "Configuraciones y Reformas Laborales",
        "rss": 'https://news.google.com/rss/search?q=("reforma+laboral"+OR+precarizacion+OR+despidos+OR+paritarias+OR+Unter+OR+ATEN+OR+ATE)+("Rio+Negro"+OR+Neuquen+OR+"General+Roca"+OR+Bariloche)+-accidente+-choque&hl=es-419&gl=AR&ceid=AR:es-419',
    },
    {
        "tag": "Políticas de Inversión (RIGI / Súper RIGI)",
        "rss": 'https://news.google.com/rss/search?q=(RIGI+OR+"Super+RIGI"+OR+"grandes+inversiones")+("Rio+Negro"+OR+Neuquen+OR+"Vaca+Muerta")+-accidente+-futbol&hl=es-419&gl=AR&ceid=AR:es-419',
    },
    {
        "tag": "Perspectiva de Género",
        "rss": 'https://news.google.com/rss/search?q=("violencia+de+genero"+OR+"perspectiva+de+genero"+OR+feminismo+OR+femicidio+OR+LGBTIQ)+("Rio+Negro"+OR+Neuquen+OR+"General+Roca"+OR+Bariloche)+-accidente+-choque&hl=es-419&gl=AR&ceid=AR:es-419',
    },
    {
        "tag": "UNCo (Fiske Menuco / Neuquén)",
        "rss": 'https://news.google.com/rss/search?q=("Universidad+Nacional+del+Comahue"+OR+UNCo+OR+FADECS+OR+ADUNC)+("General+Roca"+OR+"Fiske+Menuco"+OR+Neuquen+OR+"Rio+Negro")+-accidente+-futbol&hl=es-419&gl=AR&ceid=AR:es-419',
    },
]

# RSS directos verificados de medios locales de Río Negro y Neuquén + agencia comunitaria
REGIONAL_DIRECT_FEEDS = [
    # General Roca / Alto Valle (RN)
    "https://www.anroca.com.ar/rss/noticias",
    "https://www.rionegro.com.ar/feed/",
    # Cipolletti (RN)
    "https://www.lmcipolletti.com/rss/home.xml",
    "https://www.cipo360.com.ar/rss/noticias",
    # Viedma / Valle Inferior / Río Colorado (RN)
    "https://www.adnrionegro.com.ar/feed/",
    "https://www.noticiasnet.com.ar/rss/noticias",
    "https://www.loprincipal.com.ar/feed/",
    "https://riocoloradoinforma.com.ar/feed/",
    # Bariloche / Zona Andina (RN)
    "https://www.elcordillerano.com.ar/rss/noticias",
    "https://www.anbariloche.com.ar/rss/noticias",
    "https://barilochedigital.com/feed/",
    # Neuquén Capital / Confluencia / Energía (NQ)
    "https://www.lmneuquen.com/rss/politica.xml",
    "https://www.lmneuquen.com/rss/economia.xml",
    "https://www.lmneuquen.com/rss/neuquen.xml",
    "https://mase.lmneuquen.com/rss/home.xml",
    "https://www.mejorinformado.com/feed/",
    "https://www.diariamenteneuquen.com.ar/rss/noticias",
    "https://www.neuqueninforma.gob.ar/rss/noticias",
    # Interior de Neuquén (Cordillera y Comarca Petrolera)
    "https://www.diarioandino.com.ar/rss/noticias",
    "https://www.laangosturadigital.com.ar/feed/",
    "https://realidadsm.com/feed/",
    "https://cutralcoalinstante.com/feed/",
    # Medios comunitarios
    "https://agencia.farco.org.ar/feed/",
]

ALL_CATEGORIES = [f["tag"] for f in THEMATIC_FEEDS]
TRACKING_PARAMS = {"utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "gclid"}
GENERIC_PATHS = {"/index.html", "/home", "/inicio", "/portada", "/noticias", "/secciones"}
MESES_ES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"]

_REGEX_CACHE: dict[str, re.Pattern] = {}


def normalize_text(text: str) -> str:
  if not isinstance(text, str):
    return ""
  return (
      text.lower()
      .replace("á", "a")
      .replace("é", "e")
      .replace("í", "i")
      .replace("ó", "o")
      .replace("ú", "u")
      .replace("ü", "u")
  )


def has_word_term(norm_text: str, term: str) -> bool:
  if not norm_text:
    return False
  pat = _REGEX_CACHE.get(term)
  if pat is None:
    pat = re.compile(rf"(?<!\w){re.escape(term)}(?!\w)")
    _REGEX_CACHE[term] = pat
  return bool(pat.search(norm_text))


def deterministic_hash(text: str) -> str:
  clean = normalize_text(text)
  h = 0x811C9DC5
  for ch in clean:
    h ^= ord(ch)
    h = (h * 0x01000193) & 0xFFFFFFFF
  return f"argon-{h:x}"


def strip_html(raw: str) -> str:
  if not isinstance(raw, str):
    return ""
  no_tags = re.sub(r"<[^>]+>", " ", raw)
  unescaped = html.unescape(no_tags)
  return re.sub(r"\s+", " ", unescaped).strip()


def extract_real_url(description: str, raw_link: str) -> str:
  if isinstance(raw_link, str) and raw_link.strip() and "news.google.com" not in raw_link:
    return raw_link.strip()
  if isinstance(description, str):
    m = re.search(r'href="(https?://[^"]+)"', description)
    if m and "news.google.com" not in m.group(1):
      return m.group(1).strip()
  return raw_link.strip() if isinstance(raw_link, str) else ""


def get_direct_article_url(url_str: str) -> str:
  if not isinstance(url_str, str):
    return ""
  trimmed = url_str.strip()
  if not trimmed or trimmed == "#" or "news.google.com" in trimmed:
    return ""
  try:
    parsed = urlparse(trimmed)
    if parsed.scheme not in ("http", "https"):
      return ""
    clean_path = (parsed.path or "").rstrip("/")
    if not clean_path or len(clean_path) < 4:
      return ""
    lower_path = clean_path.lower() + "/"
    if clean_path.lower() in GENERIC_PATHS:
      return ""
    if any(seg in lower_path for seg in EXCLUDED_URL_SEGMENTS):
      return ""
    return canonicalize_url(trimmed)
  except Exception:
    return ""


def canonicalize_url(url_str: str) -> str:
  try:
    parsed = urlparse(url_str)
    clean_query = [
        (k, v)
        for k, v in parse_qsl(parsed.query, keep_blank_values=False)
        if k.lower() not in TRACKING_PARAMS
    ]
    return urlunparse((
        parsed.scheme.lower(),
        parsed.netloc.lower(),
        parsed.path.rstrip("/"),
        "",
        urlencode(clean_query),
        "",
    ))
  except Exception:
    return url_str.strip().lower()


def extract_host(url_str: str) -> str:
  try:
    host = urlparse(url_str).netloc.lower()
    return host[4:] if host.startswith("www.") else host
  except Exception:
    return ""


def resolve_source_from_url(url_str: str, fallback: str = "") -> str:
  host = extract_host(url_str)
  if host in DOMAIN_MAP:
    return DOMAIN_MAP[host]
  return fallback or "Medio Regional"


def is_local_rn_nq_source(url_str: str, source_name: str) -> bool:
  host = extract_host(url_str)
  if host in LOCAL_RN_NQ_DOMAINS:
    return True
  return (source_name or "") in LOCAL_RN_NQ_SOURCE_NAMES


def is_rn_or_nq_news(norm_title: str, norm_lead: str, source_name: str, url_str: str = "") -> bool:
  rn_in_title = any(has_word_term(norm_title, t) for t in RN_NQ_TERRITORY_TERMS)
  if rn_in_title:
    return True

  other_in_title = any(has_word_term(norm_title, p) for p in EXCLUDED_OTHER_PROVINCES)
  if other_in_title:
    return False

  rn_in_lead = any(has_word_term(norm_lead, t) for t in RN_NQ_TERRITORY_TERMS)
  if rn_in_lead:
    return True

  other_in_lead = any(has_word_term(norm_lead, p) for p in EXCLUDED_OTHER_PROVINCES)
  if other_in_lead:
    return False

  # Si proviene de un diario estrictamente local de RN/NQ y no trata sobre otra provincia, es nota regional
  if is_local_rn_nq_source(url_str, source_name):
    return True

  norm_source = normalize_text(source_name or "")
  return any(has_word_term(norm_source, t) for t in RN_NQ_TERRITORY_TERMS)


PREFIX_TERMS = {"extractiv", "feminism", "hacina", "trabajador", "despido", "alquiler", "mineria", "minero", "minera"}


def has_term(norm_text: str, term: str) -> bool:
  if term in PREFIX_TERMS:
    return bool(re.search(rf"(?<!\w){re.escape(term)}", norm_text))
  return has_word_term(norm_text, term)


def matches_category_strictly(title: str, desc: str, source_name: str, category: str, url_str: str = "") -> bool:
  norm_title = normalize_text(title)
  norm_lead = normalize_text((desc or "")[:LEAD_CHAR_LIMIT])
  norm_text = f"{norm_title} {norm_lead}".strip()

  for bad_word in GLOBAL_EXCLUSIONS:
    if has_word_term(norm_text, bad_word):
      return False

  if not is_rn_or_nq_news(norm_title, norm_lead, source_name, url_str):
    return False

  if category == "Extractivismo y Minería":
    core_resource = [
        "extractiv", "mineria", "minero", "minera", "fracking", "hidrocarburo", "hidrocarburos",
        "petroleo", "petrolera", "petrolero", "litio", "uranio", "oleoducto", "vaca muerta",
        "golfo san matias", "megamineria", "calcatreu", "represa", "gasoducto", "gnl", "lng",
    ]
    social_impact = [
        "agua", "comunidad", "ambiental", "socioambiental", "contaminacion", "derrame",
        "territorio", "audiencia", "asamblea", "vecinos", "rechazo", "impacto",
        "explotacion", "pasivo", "recurso", "inversion", "aprobacion", "proyecto", "sismo",
        "exportacion", "regalias", "produccion",
    ]
    return any(has_term(norm_title, w) for w in core_resource) and any(has_term(norm_text, w) for w in social_impact)

  if category == "Desigualdades Socio-Territoriales":
    title_or_core_terms = [
        "pobreza", "indigencia", "desigualdad", "alquiler", "alquileres", "vivienda", "viviendas", "habitacional",
        "barrio popular", "barrios populares", "toma de tierra", "toma de tierras", "asentamiento",
        "tarifazo", "servicios basicos", "acceso al agua", "agua potable", "canasta basica",
        "hacina", "loteo", "loteos", "emergencia habitacional", "neuquen habita", "ipvu", "ippv",
        "desalojo", "desalojos", "comedor comunitario", "comedores comunitarios", "cloacas",
        "red de gas", "boleto estudiantil", "emergencia alimentaria", "soluciones habitacionales",
    ]
    support_terms = ["tarifas", "vulnerabilidad", "transporte publico", "obras publicas", "infraestructura"]
    return any(has_term(norm_title, w) for w in title_or_core_terms) or (
        any(has_term(norm_text, w) for w in title_or_core_terms)
        and (any(has_term(norm_title, w) for w in support_terms) or sum(1 for w in title_or_core_terms if has_term(norm_text, w)) >= 2)
    )

  if category == "Configuraciones y Reformas Laborales":
    strong_labor_terms = [
        "reforma laboral", "precarizacion", "despido", "sindicato", "gremio", "gremios",
        "paritaria", "paritarias", "huelga", "paro", "paro docente", "convenio colectivo",
        "flexibilizacion", "estabilidad laboral", "preventivo de crisis", "conflicto laboral",
        "reclamo salarial", "desdoblamiento salarial", "juicio laboral", "juicios laborales",
        "pase a planta", "aumento salarial", "bono", "descuentos sindicales",
        "ate", "unter", "aten", "adunc", "soyem",
    ]
    general_labor_terms = ["trabajador", "salarios", "salarial", "empleo", "laboral", "laborales"]
    electoral_noise = ["candidata", "candidato", "campana electoral", "intendenta", "elecciones"]
    if any(has_term(norm_title, w) for w in electoral_noise) and not any(has_term(norm_title, w) for w in strong_labor_terms):
      return False
    return any(has_term(norm_title, w) for w in strong_labor_terms) or (
        any(has_term(norm_text, w) for w in strong_labor_terms)
        and any(has_term(norm_text, w) for w in general_labor_terms)
    )

  if category == "Políticas de Inversión (RIGI / Súper RIGI)":
    rigi_terms = ["rigi", "super rigi", "regimen de incentivo", "grandes inversiones", "adhesion al rigi"]
    investment_context = [
        "inversion", "inversiones", "proyecto", "proyectos", "aprobacion", "aprobo",
        "ley", "senado", "diputados", "petroleo", "gas", "energia", "mineria",
        "vaca muerta", "gnl", "lng", "oleoducto", "gasoducto",
    ]
    electoral_noise = ["elecciones", "presupuesto 2027", "votar"]
    if any(has_term(norm_title, w) for w in rigi_terms):
      return True
    if any(has_term(norm_title, w) for w in electoral_noise):
      return False
    return any(has_term(norm_text, w) for w in rigi_terms) and any(has_term(norm_title, w) for w in investment_context)

  if category == "Perspectiva de Género":
    terms = [
        "perspectiva de genero", "violencia de genero", "violencia machista", "feminism",
        "disidencia", "diversidad sexual", "lgbti", "lgbtiq", "trans", "travesti", "tareas de cuidado",
        "patriarcado", "femicidio", "aborto", "esi", "paridad de genero", "ni una menos", "8m",
        "cupo laboral trans",
    ]
    return any(has_term(norm_title, w) for w in terms) or sum(1 for w in terms if has_term(norm_text, w)) >= 2

  if category == "UNCo (Fiske Menuco / Neuquén)":
    terms = [
        "unco", "universidad nacional del comahue", "universidad del comahue",
        "fadecs", "fiske menuco", "adunc", "fuco", "facultad de derecho y ciencias sociales",
    ]
    return any(has_term(norm_text, w) for w in terms)

  return False


def parse_pub_date(raw_date: str) -> tuple[int, str]:
  if not raw_date or not isinstance(raw_date, str):
    return 0, "Actualidad"
  raw = raw_date.strip()
  dt = None
  try:
    dt = parsedate_to_datetime(raw)
  except Exception:
    try:
      dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except Exception:
      dt = None
  if dt is None:
    return 0, "Actualidad"
  if dt.tzinfo is None:
    dt = dt.replace(tzinfo=timezone.utc)
  ms = int(dt.timestamp() * 1000)
  formatted = f"{dt.day} {MESES_ES[dt.month - 1]} {dt.year}"
  return ms, formatted


def fetch_rss_items(url: str) -> list[dict]:
  req = urllib.request.Request(
      url,
      headers={
          "User-Agent": "Mozilla/5.0 (compatible; JIFADECS-2027-NewsBot/1.0; +https://jornadasinterdisciplinariasfadecs-dialogodesaberes.jifadecs.workers.dev)",
          "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5",
      },
  )
  try:
    with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT) as resp:
      raw_bytes = resp.read(MAX_RSS_BYTES + 1)
      if len(raw_bytes) > MAX_RSS_BYTES:
        raw_bytes = raw_bytes[:MAX_RSS_BYTES]
    root = ET.fromstring(raw_bytes.lstrip())
  except Exception as err:
    print(f"Aviso leyendo RSS {url}: {err}")
    return []

  items = []
  # RSS 2.0
  for item in root.findall(".//item"):
    items.append({
        "title": (item.findtext("title") or "").strip(),
        "link": (item.findtext("link") or item.findtext("guid") or "").strip(),
        "description": (item.findtext("description") or "").strip(),
        "pubDate": (item.findtext("pubDate") or "").strip(),
        "author": (item.findtext("source") or item.findtext("author") or "").strip(),
    })

  if items:
    return items

  # Atom fallback
  ns = {"atom": "http://www.w3.org/2005/Atom"}
  for entry in root.findall(".//atom:entry", ns):
    link_el = entry.find("atom:link", ns)
    href = link_el.attrib.get("href", "") if link_el is not None else ""
    items.append({
        "title": (entry.findtext("atom:title", default="", namespaces=ns) or "").strip(),
        "link": href.strip(),
        "description": (
            entry.findtext("atom:summary", default="", namespaces=ns)
            or entry.findtext("atom:content", default="", namespaces=ns)
            or ""
        ).strip(),
        "pubDate": (
            entry.findtext("atom:published", default="", namespaces=ns)
            or entry.findtext("atom:updated", default="", namespaces=ns)
            or ""
        ).strip(),
        "author": "",
    })
  return items


def build_article(raw_item: dict, tag: str) -> dict | None:
  candidate_url = extract_real_url(raw_item.get("description", ""), raw_item.get("link", ""))
  direct_link = get_direct_article_url(candidate_url)
  if not direct_link:
    return None

  raw_title = (raw_item.get("title") or "").strip()
  if not raw_title:
    return None

  parts = raw_title.split(" - ")
  clean_title = " - ".join(parts[:-1]).strip() if len(parts) > 1 else raw_title
  extracted_source = parts[-1].strip() if len(parts) > 1 else (raw_item.get("author") or "")
  source_name = resolve_source_from_url(direct_link, extracted_source)

  raw_clean_desc = strip_html(raw_item.get("description", ""))
  real_desc = "" if normalize_text(raw_clean_desc) == normalize_text(clean_title) else raw_clean_desc

  if not matches_category_strictly(clean_title, real_desc, source_name, tag, direct_link):
    return None

  pub_ms, date_label = parse_pub_date(raw_item.get("pubDate", ""))
  snippet = (
      real_desc[:SNIPPET_CHAR_LIMIT] + "..."
      if len(real_desc) > SNIPPET_CHAR_LIMIT
      else (real_desc if len(real_desc) > 30 else f"Nota de {source_name} sobre {tag} en Río Negro y Neuquén.")
  )

  return {
      "id": deterministic_hash(f"{tag}-{clean_title}-{canonicalize_url(direct_link)}"),
      "tag": tag,
      "title": clean_title,
      "date": date_label,
      "publishedAtMs": pub_ms,
      "source": source_name,
      "url": direct_link,
      "canonicalUrl": canonicalize_url(direct_link),
      "snippet": snippet,
  }


def load_retained_existing_items(now_ms: int) -> list[dict]:
  if not os.path.exists(OUTPUT_PATH):
    return []
  try:
    with open(OUTPUT_PATH, "r", encoding="utf-8") as f:
      data = json.load(f)
  except Exception as err:
    print(f"Aviso leyendo historial previo {OUTPUT_PATH}: {err}")
    return []

  raw_items = data.get("items") if isinstance(data, dict) else None
  if not isinstance(raw_items, list):
    return []

  retained = []
  for item in raw_items:
    if not isinstance(item, dict):
      continue
    tag = item.get("tag", "")
    title = (item.get("title") or "").strip()
    url = get_direct_article_url(item.get("url", ""))
    if not tag or tag not in ALL_CATEGORIES or not title or not url:
      continue

    pub_ms = int(item.get("publishedAtMs") or 0)
    if pub_ms > 0 and (now_ms - pub_ms) > RETENTION_MS:
      continue

    source = resolve_source_from_url(url, item.get("source", ""))
    snippet = (item.get("snippet") or "").strip()
    if not matches_category_strictly(title, snippet, source, tag, url):
      continue

    retained.append({
        "id": item.get("id") or deterministic_hash(f"{tag}-{title}-{canonicalize_url(url)}"),
        "tag": tag,
        "title": title,
        "date": item.get("date") or "Actualidad",
        "publishedAtMs": pub_ms,
        "source": source,
        "url": url,
        "canonicalUrl": canonicalize_url(url),
        "snippet": snippet or f"Nota de {source} sobre {tag} en Río Negro y Neuquén.",
    })
  return retained


def main():
  os.makedirs(os.path.dirname(OUTPUT_PATH), exist_ok=True)
  now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
  by_axis: dict[str, list[dict]] = {cat: [] for cat in ALL_CATEGORIES}

  # 0. Cargar noticias previas válidas dentro de la ventana de retención (acumulación incremental)
  retained_items = load_retained_existing_items(now_ms)
  for art in retained_items:
    by_axis[art["tag"]].append(art)

  # 1. Descargar en paralelo todos los feeds directos locales + feeds temáticos
  feed_jobs: list[tuple[str, str | None]] = [(u, None) for u in REGIONAL_DIRECT_FEEDS]
  feed_jobs.extend((f["rss"], f["tag"]) for f in THEMATIC_FEEDS)

  with ThreadPoolExecutor(max_workers=8) as pool:
    fetched_lists = list(pool.map(lambda job: fetch_rss_items(job[0]), feed_jobs))

  # Priorizar ejes más específicos antes que los más amplios al clasificar notas de feeds directos
  classification_order = [
      "UNCo (Fiske Menuco / Neuquén)",
      "Políticas de Inversión (RIGI / Súper RIGI)",
      "Perspectiva de Género",
      "Desigualdades Socio-Territoriales",
      "Extractivismo y Minería",
      "Configuraciones y Reformas Laborales",
  ]

  for (_, forced_tag), raw_items in zip(feed_jobs, fetched_lists):
    if forced_tag:
      for raw in raw_items:
        art = build_article(raw, forced_tag)
        if art:
          by_axis[forced_tag].append(art)
    else:
      for raw in raw_items:
        for tag in classification_order:
          art = build_article(raw, tag)
          if art:
            by_axis[tag].append(art)
            break

  # 2. Deduplicar y seleccionar con criterio de diversidad de medios locales (máximo por diario)
  seen_urls: set[str] = set()
  seen_titles: set[str] = set()
  global_source_counts: dict[str, int] = {}
  final_items: list[dict] = []

  for tag in ALL_CATEGORIES:
    # Deduplicar candidatos dentro del eje priorizando el más reciente y los medios estrictamente locales
    dedup_axis: list[dict] = []
    local_seen_urls: set[str] = set()
    local_seen_titles: set[str] = set()

    candidates = sorted(
        by_axis[tag],
        key=lambda a: (
            a.get("publishedAtMs", 0),
            1 if is_local_rn_nq_source(a.get("url", ""), a.get("source", "")) else 0,
            a.get("title", ""),
        ),
        reverse=True,
    )

    for item in candidates:
      url_key = item.get("canonicalUrl") or canonicalize_url(item["url"])
      title_key = deterministic_hash(item["title"])
      if url_key in seen_urls or title_key in seen_titles:
        continue
      if url_key in local_seen_urls or title_key in local_seen_titles:
        continue
      local_seen_urls.add(url_key)
      local_seen_titles.add(title_key)
      dedup_axis.append(item)

    axis_selected: list[dict] = []
    axis_source_counts: dict[str, int] = {}

    def try_add(item: dict, max_per_source_axis: int, max_per_source_global: int) -> bool:
      src = item.get("source") or "Medio Regional"
      if axis_source_counts.get(src, 0) >= max_per_source_axis:
        return False
      if global_source_counts.get(src, 0) >= max_per_source_global:
        return False
      url_key = item.pop("canonicalUrl", canonicalize_url(item["url"]))
      title_key = deterministic_hash(item["title"])
      if url_key in seen_urls or title_key in seen_titles:
        return False
      seen_urls.add(url_key)
      seen_titles.add(title_key)
      axis_source_counts[src] = axis_source_counts.get(src, 0) + 1
      global_source_counts[src] = global_source_counts.get(src, 0) + 1
      axis_selected.append(item)
      return True

    # Pasada 1: diversidad estricta (hasta 2 notas por diario en el eje)
    for item in dedup_axis:
      if len(axis_selected) >= MAX_PER_AXIS:
        break
      try_add(item, MAX_PER_SOURCE_PER_AXIS, MAX_PER_SOURCE_GLOBAL)

    # Pasada 2: si el eje quedó con pocas notas (< 5), relajar levemente sin monopolizar
    if len(axis_selected) < 5:
      for item in dedup_axis:
        if len(axis_selected) >= 5:
          break
        try_add(item, MAX_PER_SOURCE_PER_AXIS + 1, MAX_PER_SOURCE_GLOBAL + 4)

    final_items.extend(axis_selected)

  final_items.sort(key=lambda a: a.get("publishedAtMs", 0), reverse=True)

  # Si por un corte temporal no se obtuvo ninguna nota, conservar archivo previo si existía
  if not final_items and os.path.exists(OUTPUT_PATH):
    print("Aviso: no se obtuvieron notas en esta corrida; se preserva el archivo previo.")
    return

  payload = {
      "updatedAt": datetime.now(timezone.utc).isoformat(),
      "total": len(final_items),
      "items": final_items,
  }
  with open(OUTPUT_PATH, "w", encoding="utf-8") as f:
    json.dump(payload, f, ensure_ascii=False)

  sources_summary = sorted(global_source_counts.items(), key=lambda kv: kv[1], reverse=True)
  print(
      f"Guardado {OUTPUT_PATH} con {len(final_items)} noticias "
      f"(retenidas previas válidas: {len(retained_items)}, medios distintos: {len(global_source_counts)})."
  )
  print("Distribución por medio:", ", ".join(f"{s}: {c}" for s, c in sources_summary))


if __name__ == "__main__":
  main()
