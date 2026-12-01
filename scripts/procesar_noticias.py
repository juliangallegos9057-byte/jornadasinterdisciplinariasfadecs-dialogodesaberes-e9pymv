"""Generador pre-filtrado de noticias regionales (Río Negro y Neuquén) para JIFADECS 2027.

Replica de manera estricta los mismos filtros territoriales, exclusiones globales,
criterios por eje y validación de enlaces directos que src/App.jsx, sin relajar
ninguna condición.
"""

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
MAX_PER_AXIS = 6
REQUEST_TIMEOUT = 10
MAX_RSS_BYTES = 1_500_000

DOMAIN_MAP = {
    "rionegro.com.ar": "Diario Río Negro",
    "anroca.com.ar": "ANRoca",
    "mejorinformado.com": "Mejor Informado",
    "elcordillerano.com.ar": "El Cordillerano",
    "adnrionegro.com.ar": "ADN Río Negro",
    "lmcipolletti.com.ar": "LM Cipolletti",
    "lmneuquen.com": "LM Neuquén",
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
}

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
]

GLOBAL_EXCLUSIONS = [
    "accidente", "choque", "volco", "vuelco", "muerto", "fallecio", "fallecido", "fatal",
    "policial", "detenido", "robo", "asaltaron", "crimen", "homicidio", "autopsia",
    "clima", "pronostico", "meteorologico", "futbol", "torneo", "partido", "colapinto",
    "papa francisco", "vaticano", "espectaculo", "famosos", "farandula", "horoscopo",
    "arroyo", "cayo al", "cruzar el", "cruzaba", "rescate", "rescataron", "bomberos",
    "ahogado", "desaparecido", "buscan a", "ambulancia", "heridos", "hospitalizaron",
]

THEMATIC_FEEDS = [
    {
        "tag": "Extractivismo y Minería",
        "rss": 'https://news.google.com/rss/search?q=extractivismo+OR+megamineria+OR+fracking+OR+Calcatreu+OR+"Golfo+San+Matias"+agua+OR+ambiental+"Rio+Negro"+OR+Neuquen+-accidente+-choque&hl=es-419&gl=AR&ceid=AR:es-419',
    },
    {
        "tag": "Desigualdades Socio-Territoriales",
        "rss": 'https://news.google.com/rss/search?q=pobreza+OR+desigualdad+OR+alquileres+OR+habitacional+OR+"barrios+populares"+"Rio+Negro"+OR+Neuquen+OR+Cipolletti+OR+Bariloche+OR+Roca+-accidente+-choque&hl=es-419&gl=AR&ceid=AR:es-419',
    },
    {
        "tag": "Configuraciones y Reformas Laborales",
        "rss": 'https://news.google.com/rss/search?q="reforma+laboral"+OR+precarizacion+OR+despidos+OR+paritarias+OR+Unter+OR+ATE+"Rio+Negro"+OR+Neuquen+OR+Roca+-accidente+-choque&hl=es-419&gl=AR&ceid=AR:es-419',
    },
    {
        "tag": "Políticas de Inversión (RIGI / Súper RIGI)",
        "rss": 'https://news.google.com/rss/search?q=RIGI+OR+"Super+RIGI"+inversiones+"Rio+Negro"+OR+Neuquen+OR+"Vaca+Muerta"+-accidente+-futbol&hl=es-419&gl=AR&ceid=AR:es-419',
    },
    {
        "tag": "Perspectiva de Género",
        "rss": 'https://news.google.com/rss/search?q="violencia+de+genero"+OR+"perspectiva+de+genero"+OR+feminismo+OR+femicidio+OR+LGBTIQ+"Rio+Negro"+OR+Neuquen+OR+Roca+OR+Bariloche+-accidente+-choque+-papa&hl=es-419&gl=AR&ceid=AR:es-419',
    },
    {
        "tag": "UNCo (Fiske Menuco / Neuquén)",
        "rss": 'https://news.google.com/rss/search?q="Universidad+Nacional+del+Comahue"+OR+UNCo+OR+FADECS+OR+ADUNC+"General+Roca"+OR+"Fiske+Menuco"+OR+Neuquen+-accidente+-futbol&hl=es-419&gl=AR&ceid=AR:es-419',
    },
]

# RSS directos verificados de medios regionales de Río Negro y Neuquén (evitan enlaces ofuscados de Google News)
REGIONAL_DIRECT_FEEDS = [
    "https://www.rionegro.com.ar/feed/",
    "https://www.adnrionegro.com.ar/feed/",
    "https://agencia.farco.org.ar/feed/",
]

ALL_CATEGORIES = [f["tag"] for f in THEMATIC_FEEDS]
TRACKING_PARAMS = {"utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "gclid"}
GENERIC_PATHS = {"/index.html", "/home", "/inicio", "/portada", "/noticias", "/secciones"}
MESES_ES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"]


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
    if clean_path.lower() in GENERIC_PATHS:
      return ""
    return trimmed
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


def resolve_source_from_url(url_str: str, fallback: str = "") -> str:
  try:
    host = urlparse(url_str).netloc.lower()
    if host.startswith("www."):
      host = host[4:]
    if host in DOMAIN_MAP:
      return DOMAIN_MAP[host]
    return fallback or "Medio Regional"
  except Exception:
    return fallback or "Medio Regional"


def is_rn_or_nq_news(norm_text: str, source_name: str) -> bool:
  for other in EXCLUDED_OTHER_PROVINCES:
    if other in norm_text:
      return False
  if any(term in norm_text for term in RN_NQ_TERRITORY_TERMS):
    return True
  norm_source = normalize_text(source_name or "")
  return any(term in norm_source for term in RN_NQ_TERRITORY_TERMS)


WORD_BOUNDARY_TERMS = {
    "ate", "esi", "trans", "rigi", "unco", "fuco", "unter", "adunc", "lgbti",
}


def has_term(norm_text: str, term: str) -> bool:
  if term in WORD_BOUNDARY_TERMS:
    return bool(re.search(rf"\b{re.escape(term)}\b", norm_text))
  return term in norm_text


def matches_category_strictly(title: str, desc: str, source_name: str, category: str) -> bool:
  norm_text = normalize_text(f"{title} {desc}")
  for bad_word in GLOBAL_EXCLUSIONS:
    if bad_word in norm_text:
      return False
  if not is_rn_or_nq_news(norm_text, source_name):
    return False

  if category == "Extractivismo y Minería":
    core_resource = [
        "extractiv", "mineria", "minero", "minera", "fracking", "hidrocarburo",
        "petroleo", "petrolera", "litio", "uranio", "oleoducto", "vaca muerta",
        "golfo san matias", "megamineria", "calcatreu", "represa", "gasoducto",
    ]
    social_impact = [
        "agua", "comunidad", "ambiental", "socioambiental", "contaminacion", "derrame",
        "territorio", "audiencia", "asamblea", "vecinos", "rechazo", "impacto",
        "explotacion", "pasivo", "recurso", "inversion", "aprobacion", "proyecto", "sismo",
    ]
    return any(has_term(norm_text, w) for w in core_resource) and any(has_term(norm_text, w) for w in social_impact)

  if category == "Desigualdades Socio-Territoriales":
    terms = [
        "pobreza", "indigencia", "desigualdad", "alquiler", "vivienda", "habitacional",
        "barrio popular", "toma de tierra", "asentamiento", "tarifazo", "servicios basicos",
        "vulnerabilidad", "acceso al agua", "canasta basica", "hacina",
    ]
    return any(has_term(norm_text, w) for w in terms)

  if category == "Configuraciones y Reformas Laborales":
    terms = [
        "reforma laboral", "precarizacion", "despido", "sindicato", "gremio",
        "trabajador", "paritaria", "huelga", "convenio colectivo", "ajuste",
        "flexibilizacion", "empleo", "salario", "estabilidad laboral", "ate", "unter", "adunc",
    ]
    return any(has_term(norm_text, w) for w in terms)

  if category == "Políticas de Inversión (RIGI / Súper RIGI)":
    terms = ["rigi", "super rigi", "regimen de incentivo", "grandes inversiones", "adhesion al rigi"]
    return any(has_term(norm_text, w) for w in terms)

  if category == "Perspectiva de Género":
    terms = [
        "perspectiva de genero", "violencia de genero", "violencia machista", "feminism",
        "disidencia", "diversidad sexual", "lgbti", "trans", "travesti", "tareas de cuidado",
        "patriarcado", "femicidio", "aborto", "esi", "paridad de genero", "ni una menos",
    ]
    return any(has_term(norm_text, w) for w in terms)

  if category == "UNCo (Fiske Menuco / Neuquén)":
    terms = ["unco", "universidad nacional del comahue", "fadecs", "comahue", "fiske menuco", "adunc", "fuco"]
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
          "User-Agent": "JIFADECS-2027-NewsBot/1.0 (+https://jornadasinterdisciplinariasfadecs-dialogodesaberes.jifadecs.workers.dev)",
          "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9",
      },
  )
  try:
    with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT) as resp:
      raw_bytes = resp.read(MAX_RSS_BYTES + 1)
      if len(raw_bytes) > MAX_RSS_BYTES:
        raw_bytes = raw_bytes[:MAX_RSS_BYTES]
    root = ET.fromstring(raw_bytes)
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

  if not matches_category_strictly(clean_title, real_desc, source_name, tag):
    return None

  pub_ms, date_label = parse_pub_date(raw_item.get("pubDate", ""))
  snippet = (
      real_desc[:165] + "..."
      if len(real_desc) > 30
      else f"Nota de {source_name} sobre {tag} en Río Negro y Neuquén."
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


def main():
  os.makedirs(os.path.dirname(OUTPUT_PATH), exist_ok=True)
  by_axis: dict[str, list[dict]] = {cat: [] for cat in ALL_CATEGORIES}

  # 1. Feeds temáticos de Google News
  for feed in THEMATIC_FEEDS:
    tag = feed["tag"]
    for raw in fetch_rss_items(feed["rss"]):
      art = build_article(raw, tag)
      if art:
        by_axis[tag].append(art)

  # 2. Feeds RSS directos de medios regionales de Río Negro y Neuquén
  for rss_url in REGIONAL_DIRECT_FEEDS:
    for raw in fetch_rss_items(rss_url):
      for tag in ALL_CATEGORIES:
        art = build_article(raw, tag)
        if art:
          by_axis[tag].append(art)
          break

  # Ordenar cronológicamente ANTES de recortar por eje y deduplicar por URL canónica y título
  seen_urls = set()
  seen_titles = set()
  final_items = []

  for tag in ALL_CATEGORIES:
    candidates = sorted(
        by_axis[tag],
        key=lambda a: (a.get("publishedAtMs", 0), a.get("title", "")),
        reverse=True,
    )
    kept_for_axis = 0
    for item in candidates:
      url_key = item.pop("canonicalUrl", canonicalize_url(item["url"]))
      title_key = deterministic_hash(item["title"])
      if url_key in seen_urls or title_key in seen_titles:
        continue
      seen_urls.add(url_key)
      seen_titles.add(title_key)
      final_items.append(item)
      kept_for_axis += 1
      if kept_for_axis >= MAX_PER_AXIS:
        break

  final_items.sort(key=lambda a: a.get("publishedAtMs", 0), reverse=True)

  # Si por un corte temporal no se obtuvo ninguna nota nueva, conservar archivo previo si existía
  if not final_items and os.path.exists(OUTPUT_PATH):
    print("Aviso: no se obtuvieron notas nuevas en esta corrida; se preserva el archivo previo.")
    return

  payload = {
      "updatedAt": datetime.now(timezone.utc).isoformat(),
      "total": len(final_items),
      "items": final_items,
  }
  with open(OUTPUT_PATH, "w", encoding="utf-8") as f:
    json.dump(payload, f, ensure_ascii=False)
  print(f"Guardado {OUTPUT_PATH} con {len(final_items)} noticias filtradas estrictamente.")


if __name__ == "__main__":
  main()
