"""Zapravka cheklari (sandbox) — yoqilg'i hisobotiga ta'sir qilmaydi."""
from __future__ import annotations

import hashlib
import hmac
import html as htmlmod
import json
import re
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from html.parser import HTMLParser

OFD_HOSTS = ("ofd.soliq.uz", "fact.soliq.uz", "my.soliq.uz", "new-ofd.soliq.uz")
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
OFD_API = "https://new-ofd.soliq.uz/api/payment"
# ofd.soliq.uz chek sahifasi o'zi shu kalit bilan imzolaydi (ommaviy web).
OFD_HMAC = "thisIsPaymentSecretKey123@#"
# Parkda tez-tez uchraydigan OFD terminallar — Chek № + FB yetarli bo‘lishi uchun
# (noto‘g‘ri eslab qolingan VG bilan birinchi stansiya ham ishlasin).
FLEET_TERMINAL_SEEDS = (
    "LG420211628460",  # UNG PETRO
    "VG544170024111",
    "VG544170049533",  # DADANUR va boshqa VG
)

# OFD ko‘pincha latitude/longitude = "0.0" beradi (KKM GPS yo‘q).
# Soliq sahifasi xarita uchun manzildan geocode qiladi — biz ham shunday.
_GEO_CACHE = {}
_GEO_FAIL_AT = {}
_GEO_LOCK = None
_GEO_LAST_TS = 0.0
_GEO_FAIL_TTL = 120.0  # muvaffaqiyatsiz natijani 2 daqiqa ushlab turamiz (abadiy emas!)


def _geo_lock():
    global _GEO_LOCK
    if _GEO_LOCK is None:
        import threading

        _GEO_LOCK = threading.Lock()
    return _GEO_LOCK


def valid_ofd_coords(lat, lng):
    """0.0/0.0 va O‘zbekiston tashqarisidagi nuqtalarni rad etadi."""
    try:
        lat_f = float(lat)
        lng_f = float(lng)
    except (TypeError, ValueError):
        return False
    if abs(lat_f) < 0.5 and abs(lng_f) < 0.5:
        return False
    if not (37.0 <= lat_f <= 46.0 and 55.0 <= lng_f <= 74.0):
        return False
    return True


def ofd_address_query_variants(address):
    """Geocode uchun manzil variantlari — avval qisqa/aniq (ko‘cha), keyin to‘liq."""
    addr = str(address or "").strip()
    if len(addr) < 6:
        return []
    out = []
    seen = set()

    def add(q):
        q = re.sub(r"\s+", " ", str(q or "").strip(" ,;"))
        q = re.sub(r"\s*,\s*", ", ", q)
        key = q.lower()
        if len(q) < 6 or key in seen:
            return
        seen.add(key)
        out.append(q)

    parts = [p.strip() for p in re.split(r"[,;]", addr) if p.strip()]
    street = next(
        (p for p in parts if re.search(r"k[ou]['`ʻ’]?ch|улиц|street|str\b|ko['`]?cha", p, re.I)),
        "",
    )
    district = next((p for p in parts if re.search(r"tuman|район|district", p, re.I)), "")
    city = next((p for p in parts if re.search(r"shahar|город|toshkent|tashkent|samarqand|samarkand", p, re.I)), "")
    if not city and re.search(r"toshkent|tashkent", addr, re.I):
        city = "Toshkent"
    street_core = ""
    if street:
        street_core = re.sub(r"\s*k[ou]['`ʻ’]?chasi\s*", "", street, flags=re.I).strip()
        street_core = re.sub(r"\s*улица\s*", "", street_core, flags=re.I).strip()
    dist_short = re.sub(r"\s*tumani\s*", "", district or "", flags=re.I).strip() or district
    city_short = re.sub(r"\s*shahri\s*", "", city or "Toshkent", flags=re.I).strip() or "Toshkent"

    # 1) Eng yaxshi qisqa so‘rovlar birinchi (tez va aniq)
    if street_core and dist_short:
        add(", ".join([street_core, dist_short, city_short]))
        add(" ".join([street_core, dist_short, city_short]))
    if street_core:
        add(", ".join([x for x in (street_core + " улица", dist_short, city_short) if x]))
    if street and (district or city):
        add(", ".join([x for x in (street, district, city) if x]))

    no_house = re.sub(
        r",?\s*\d+\s*[A-Za-zА-Яа-яЁёЎўҚқҒғҲҳ]?\s*-?\s*(uy|уй|дом|h)\s*$",
        "",
        addr,
        flags=re.I,
    )
    no_mfy = re.sub(r",?\s*[^,]*\bMFY\b[^,]*", "", no_house or addr, flags=re.I)
    add(no_mfy)
    add(no_house)
    add(addr)
    keep = [
        p
        for p in parts
        if not re.search(r"\bMFY\b", p, re.I)
        and not re.match(r"^\d+\s*[A-Za-zА-Яа-я]?\s*-?\s*(uy|уй|дом)?\s*$", p, re.I)
    ]
    if keep:
        add(", ".join(keep[:3]))
        add(", ".join(keep[:2]))
    if district and city:
        add(", ".join([district, city]))
        add(", ".join([dist_short, city_short]))
    return out


def _geo_http_json(url, timeout=5):
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "VaksinaMed-GPS/1.0 (https://vaksinamedgps.uz; ofd station geocode)",
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout, context=_ssl_ctx()) as resp:
        return json.loads(resp.read().decode("utf-8", "replace") or "null")


def _geocode_nominatim(q, timeout=5):
    params = urllib.parse.urlencode(
        {
            "format": "jsonv2",
            "q": q,
            "countrycodes": "uz",
            "accept-language": "uz,ru,en",
            "limit": "1",
        }
    )
    rows = _geo_http_json(
        "https://nominatim.openstreetmap.org/search?" + params,
        timeout=timeout,
    )
    if not isinstance(rows, list) or not rows:
        return None, None
    try:
        lat_f = float(rows[0].get("lat"))
        lng_f = float(rows[0].get("lon"))
    except (TypeError, ValueError, AttributeError):
        return None, None
    if valid_ofd_coords(lat_f, lng_f):
        return round(lat_f, 6), round(lng_f, 6)
    return None, None


def _geocode_photon(q, timeout=5):
    """Nominatim bloklansa — Photon (Komoot) zaxira."""
    params = urllib.parse.urlencode({"q": q, "limit": "3", "lang": "en"})
    data = _geo_http_json("https://photon.komoot.io/api/?" + params, timeout=timeout)
    feats = data.get("features") if isinstance(data, dict) else None
    if not isinstance(feats, list):
        return None, None
    for ft in feats:
        props = ft.get("properties") if isinstance(ft, dict) else {}
        geom = ft.get("geometry") if isinstance(ft, dict) else {}
        coords = geom.get("coordinates") if isinstance(geom, dict) else None
        if not isinstance(coords, (list, tuple)) or len(coords) < 2:
            continue
        # Photon: [lng, lat]
        lng_f, lat_f = float(coords[0]), float(coords[1])
        country = str((props or {}).get("country") or (props or {}).get("countrycode") or "").lower()
        if country and country not in ("uzbekistan", "uz", "oʻzbekiston", "ozbekiston"):
            # Ba'zi natijalarda country yo‘q — UZ bbox yetarli
            if not valid_ofd_coords(lat_f, lng_f):
                continue
        if valid_ofd_coords(lat_f, lng_f):
            return round(lat_f, 6), round(lng_f, 6)
    return None, None


def geocode_address_uz(address, timeout=5, force=False):
    """OFD manzilidan lat/lng. Muvaffaqiyat cache; muvaffaqiyatsizlik vaqtinchalik."""
    global _GEO_LAST_TS
    addr = str(address or "").strip()
    if len(addr) < 6:
        return None, None
    cache_key = addr.lower()
    now = time.time()
    cached = _GEO_CACHE.get(cache_key)
    if cached is not None and valid_ofd_coords(cached[0], cached[1]):
        return cached
    fail_at = _GEO_FAIL_AT.get(cache_key)
    if (not force) and fail_at and (now - fail_at) < _GEO_FAIL_TTL:
        return None, None

    variants = ofd_address_query_variants(addr)[:6]
    hit = (None, None)
    with _geo_lock():
        cached = _GEO_CACHE.get(cache_key)
        if cached is not None and valid_ofd_coords(cached[0], cached[1]):
            return cached
        fail_at = _GEO_FAIL_AT.get(cache_key)
        if (not force) and fail_at and (time.time() - fail_at) < _GEO_FAIL_TTL:
            return None, None
        if force:
            _GEO_FAIL_AT.pop(cache_key, None)
        # Umumiy vaqt chegarasi — chek saqlash 15s dan oshmasin (klient timeout)
        t_end = time.time() + 6.0
        for q in variants:
            if time.time() >= t_end:
                break
            wait = 0.55 - (time.time() - _GEO_LAST_TS)
            if wait > 0:
                time.sleep(min(wait, 0.8))
            _GEO_LAST_TS = time.time()
            call_to = min(timeout, max(1.5, t_end - time.time()))
            try:
                lat, lng = _geocode_nominatim(q, timeout=call_to)
            except Exception:
                lat = lng = None
            if lat is None and time.time() < t_end:
                try:
                    lat, lng = _geocode_photon(q, timeout=min(call_to, max(1.5, t_end - time.time())))
                except Exception:
                    lat = lng = None
            if lat is not None and lng is not None:
                hit = (lat, lng)
                break
        if hit[0] is not None:
            _GEO_CACHE[cache_key] = hit
            _GEO_FAIL_AT.pop(cache_key, None)
        else:
            # Abadiy None saqlamaymiz — keyingi refresh qayta urinadi
            _GEO_FAIL_AT[cache_key] = time.time()
            _GEO_CACHE.pop(cache_key, None)
    return hit


def fill_ofd_gps_from_address(ofd, force=False):
    """OFD 0.0/0.0 bersa — manzildan GPS to‘ldiradi."""
    if not isinstance(ofd, dict):
        return ofd
    if valid_ofd_coords(ofd.get("ofdLat"), ofd.get("ofdLng")):
        return ofd
    ofd["ofdLat"] = None
    ofd["ofdLng"] = None
    addr = str(ofd.get("address") or "").strip()
    if not addr:
        return ofd
    lat, lng = geocode_address_uz(addr, force=force)
    if lat is not None and lng is not None:
        ofd["ofdLat"] = lat
        ofd["ofdLng"] = lng
        ofd["ofdGpsSource"] = "geocode"
    return ofd


class _TextExtractor(HTMLParser):
    def __init__(self):
        super().__init__()
        self._skip = 0
        self.parts = []
        self.title = ""
        self._in_title = False

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "noscript"):
            self._skip += 1
        if tag == "title":
            self._in_title = True

    def handle_endtag(self, tag):
        if tag in ("script", "style", "noscript") and self._skip:
            self._skip -= 1
        if tag == "title":
            self._in_title = False

    def handle_data(self, data):
        if self._skip:
            return
        t = " ".join((data or "").split())
        if not t:
            return
        if self._in_title and not self.title:
            self.title = t
        self.parts.append(t)


def _stamp_plausible(stamp):
    s = re.sub(r"\D", "", str(stamp or ""))
    if len(s) < 8:
        return False
    try:
        y = int(s[:4])
        return 2020 <= y <= 2035
    except ValueError:
        return False


def normalize_human_datetime(raw):
    """Qog'oz chekdagi sana/vaqtni OFD stamp (YYYYMMDDHHMMSS) ga aylantiradi."""
    s = str(raw or "").strip()
    if not s:
        return ""
    # ISO YYYY-MM-DD avval (11-11-2026 bilan chalkashmasin)
    m2 = re.match(
        r"^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?",
        s,
    )
    if m2:
        yyyy, mm, dd = int(m2.group(1)), int(m2.group(2)), int(m2.group(3))
        hh = int(m2.group(4) or 0)
        mi = int(m2.group(5) or 0)
        ss = int(m2.group(6) or 0)
        try:
            datetime(yyyy, mm, dd, hh, mi, ss)
        except ValueError:
            return ""
        return "%04d%02d%02d%02d%02d%02d" % (yyyy, mm, dd, hh, mi, ss)
    # Odam formati: 11.11.2026 / 11-11-2026 / 11/11/2026 20:04:41
    m = re.match(
        r"^(\d{1,2})[-./](\d{1,2})[-./](\d{4})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?",
        s,
    )
    if m:
        dd, mm, yyyy = int(m.group(1)), int(m.group(2)), int(m.group(3))
        hh = int(m.group(4) or 0)
        mi = int(m.group(5) or 0)
        ss = int(m.group(6) or 0)
        try:
            datetime(yyyy, mm, dd, hh, mi, ss)
        except ValueError:
            return ""
        return "%04d%02d%02d%02d%02d%02d" % (yyyy, mm, dd, hh, mi, ss)
    digits = re.sub(r"\D", "", s)
    if len(digits) >= 14:
        stamp = digits[:14]
        return stamp if _stamp_plausible(stamp) else ""
    if len(digits) == 12:
        stamp = digits + "00"
        return stamp if _stamp_plausible(stamp) else ""
    if len(digits) == 8:
        # YYYYMMDD yoki DDMMYYYY
        if _stamp_plausible(digits + "000000"):
            return digits + "000000"
        try:
            dd, mm, yyyy = int(digits[:2]), int(digits[2:4]), int(digits[4:8])
            datetime(yyyy, mm, dd)
            return "%04d%02d%02d000000" % (yyyy, mm, dd)
        except ValueError:
            return ""
    return ""


def _clean_id(raw):
    return re.sub(r"\s+", "", str(raw or "")).strip()


# Soliq OFD terminal/FM odatda 14 belgi: 2 harf + 12 raqam (LG/VG/YZ/UZ…).
OFD_TERM_PREFIXES = (
    "LG", "VG", "YZ", "UZ", "EZ", "EP", "NZ", "AZ", "NG", "PG",
    "Y2", "Y0", "Z0", "FM", "FC", "FS",
)


def is_ofd_terminal(raw):
    t = _clean_id(raw)
    if len(t) != 14:
        return False
    return bool(re.fullmatch(r"[A-Za-z0-9]{14}", t))


def expand_terminal_candidates(raw_term, known_terms=None, limit=24):
    """
    Foydalanuvchi yozgan Terminal/FM + avvalgi 14 belgilik ID larni tartiblaydi.
    Qisqa raqamga odatiy prefikslar qo‘shadi; known ichidan raqam mosligini ustun qo‘yadi.
    """
    out = []
    seen = set()

    def add(t, force=False):
        t = _clean_id(t)
        if not t or t in seen:
            return
        # OFD faqat 14 belgini qabul qiladi — boshqalarini o‘tkazib yubormaymiz
        # (lekin force=True: avval xom kiritishni saqlamaymiz, faqat variantlar).
        if not force and len(t) != 14:
            digits = re.sub(r"\D", "", t)
            letters = re.sub(r"[^A-Za-z]", "", t)
            if len(t) == 12 and digits == t:
                for pref in OFD_TERM_PREFIXES:
                    add(pref + t)
            elif len(digits) == 12 and len(letters) <= 2:
                core = digits[-12:]
                if letters:
                    add((letters.upper() + core)[:14])
                for pref in OFD_TERM_PREFIXES:
                    add(pref + core)
            elif len(t) > 14:
                if len(digits) >= 14 and re.fullmatch(r"[A-Za-z]{2}\d{12}", t[:14], re.I):
                    add(t[:14])
                elif len(digits) >= 12:
                    core = digits[-12:]
                    for pref in OFD_TERM_PREFIXES:
                        add(pref + core)
            return
        if len(t) != 14:
            return
        seen.add(t)
        out.append(t[:40])

    raw = _clean_id(raw_term)
    if is_ofd_terminal(raw):
        add(raw)
    elif raw:
        add(raw)  # prefiks/variatsiyalar chiqadi

    digits = re.sub(r"\D", "", raw) if raw else ""
    matching = []
    other = []
    for t in known_terms or []:
        t = _clean_id(t)
        if not is_ofd_terminal(t):
            continue
        kd = re.sub(r"\D", "", t)
        if digits and len(digits) >= 8 and digits in kd:
            matching.append(t)
        else:
            other.append(t)
    for t in matching + other:
        add(t)
        if len(out) >= limit:
            break
    return out[:limit]


def expand_stamp_candidates(raw_when, max_n=24):
    """Sana bo‘lmasa yaqin vaqtlarni, bo‘lsa ±daqiqalarni sinaydi."""
    from datetime import timedelta

    out = []
    seen = set()

    def add(s):
        s = str(s or "").strip()
        if not s:
            return
        if re.fullmatch(r"\d{8,14}", s):
            stamp = ofd_payment_date(s)
        else:
            stamp = ofd_payment_date(normalize_human_datetime(s))
        if not stamp or not _stamp_plausible(stamp) or stamp in seen:
            return
        seen.add(stamp)
        out.append(stamp)

    now = datetime.now()
    base = normalize_human_datetime(raw_when) if raw_when else ""
    if base:
        add(base)
        try:
            dt = datetime.strptime(base[:14], "%Y%m%d%H%M%S")
            for delta in (0, -1, 1, -2, 2, -3, 3, -5, 5, -10, 10, -15, 15, -30, 30, -45, 45, -60, 60):
                add((dt + timedelta(minutes=delta)).strftime("%Y%m%d%H%M%S"))
                add((dt + timedelta(minutes=delta)).strftime("%Y%m%d%H%M00"))
            add(dt.strftime("%Y%m%d%H0000"))
            add(dt.strftime("%Y%m%d000000"))
        except ValueError:
            pass
    else:
        # Sana yo‘q yoki noto‘g‘ri — oxirgi soatlar/kunlar
        add(now.strftime("%Y%m%d%H%M%S"))
        add(now.strftime("%Y%m%d%H%M00"))
        for delta_m in range(0, 360, 5):
            add((now - timedelta(minutes=delta_m)).strftime("%Y%m%d%H%M00"))
            if len(out) >= max(12, max_n // 2):
                break
        for d in range(0, 5):
            day = now - timedelta(days=d)
            for hh in range(6, 24):
                add(day.strftime("%Y%m%d") + "%02d0000" % hh)
                add(day.strftime("%Y%m%d") + "%02d1500" % hh)
                add(day.strftime("%Y%m%d") + "%02d3000" % hh)
                add(day.strftime("%Y%m%d") + "%02d4500" % hh)
                if len(out) >= max_n:
                    return out[:max_n]
    return out[:max_n]


def build_ofd_url(terminal_id, receipt_no, paid_at_or_stamp, fiscal_sign=""):
    """Qog'ozdagi Terminal / Chek № / Sana / FB dan OFD havola yasaydi."""
    term = _clean_id(terminal_id)
    receipt = _clean_id(receipt_no)
    sign = _clean_id(fiscal_sign)
    stamp = normalize_human_datetime(paid_at_or_stamp) or ofd_payment_date(paid_at_or_stamp)
    if not term:
        return {"ok": False, "error": "Terminal topilmadi"}
    if not receipt:
        return {"ok": False, "error": "Chek № ni yozing"}
    if not stamp or len(re.sub(r"\D", "", stamp)) < 8:
        stamp = datetime.now().strftime("%Y%m%d%H%M%S")
    stamp = ofd_payment_date(stamp)
    q = {"t": term[:40], "r": receipt[:40], "c": stamp}
    if sign:
        q["s"] = sign[:40]
    url = "https://ofd.soliq.uz/check?" + urllib.parse.urlencode(q)
    return parse_qr_payload(url)


def normalize_card_number(raw):
    """Karta raqami/maskasidan toza ko'rinish ('8600 •••• 1234' / '•••• 1234') va oxirgi 4 raqamni ajratadi."""
    s = str(raw or "").strip()
    if not s or s.lower() in ("null", "none", "undefined", "-"):
        return "", ""
    m_last = re.search(r"(\d{4})\D*$", s)
    if not m_last:
        return "", ""
    last4 = m_last.group(1)
    compact = re.sub(r"[^0-9*•xX]", "", s)
    m_first = re.match(r"^(\d{4})", compact)
    if m_first and len(compact) >= 10 and compact != last4:
        return f"{m_first.group(1)} •••• {last4}", last4
    return f"•••• {last4}", last4


_CARD_KEY_RE = re.compile(
    r"(card.?number|card.?pan|masked.?pan|masked.?card|card.?mask|pan|last.?4|card.?last|taxi.?info.?card)",
    re.I,
)
_CARD_MASK_RE = re.compile(
    r"(?:(?:\d{4})\s*[*\u2022•xX.]{2,8}\s*(\d{4})|(?:[*•xX]{4}|XXXX)\s*(\d{4})|(?:UZCARD|HUMO|VISA|MC|MASTERCARD)\s*[:\-]?\s*(\d{4})\b)",
    re.I,
)


def dig_card_from_obj(obj, depth=0, keyed=False):
    """OFD JSON ichidan karta maskasini chuqur qidiradi (KKM maydon nomlari turlicha).

    keyed=True — kalit nomi kartaga o'xshasa: 4 raqam / to'liq PAN ham qabul.
    keyed=False — faqat aniq maska (8600••••1234 / ****1234), tasodifiy 4 raqam emas.
    """
    if depth > 6 or obj is None:
        return "", ""
    if isinstance(obj, (str, int, float)):
        s = str(obj).strip()
        if not s or len(s) > 80:
            return "", ""
        m = _CARD_MASK_RE.search(s)
        if m:
            return normalize_card_number(s)
        if keyed:
            digits = re.sub(r"\D", "", s)
            if re.fullmatch(r"\d{4}", s) or (digits and re.fullmatch(r"\d{13,19}", digits)):
                return normalize_card_number(s)
        return "", ""
    if isinstance(obj, dict):
        for k, v in obj.items():
            if _CARD_KEY_RE.search(str(k or "")):
                mask, last4 = dig_card_from_obj(v, depth + 1, keyed=True)
                if last4:
                    return mask, last4
        for v in obj.values():
            mask, last4 = dig_card_from_obj(v, depth + 1, keyed=False)
            if last4:
                return mask, last4
    elif isinstance(obj, (list, tuple)):
        for it in obj[:60]:
            mask, last4 = dig_card_from_obj(it, depth + 1, keyed=keyed)
            if last4:
                return mask, last4
    return "", ""


def extract_card_from_text(text):
    """Qog'oz/HTML/OCR matndan karta maskasi.

    Muhim: 'HUMO **** 5614 **** 8405' da oxirgi 4 = 8405 (birinchi **** 5614 emas).
    """
    s = str(text or "")
    if not s:
        return "", ""

    def _from_line(line):
        line = str(line or "").strip()
        if not line:
            return "", ""
        if not re.search(
            r"(?:karta|card|pan|humo|uzcard|visa|mastercard|pl\.?\s*karta)", line, re.I
        ):
            return "", ""
        # Avvalo maska (**** 8405) — yil/vaqt (2026, 1205) ni kartaga olmasin
        first4 = None
        last4 = None
        for m in re.finditer(
            r"(?:(\d{4})\s*)?[*\u2022•xX.]{2,8}\s*(\d{4})", line, re.I
        ):
            if m.group(1):
                first4 = m.group(1)
            last4 = m.group(2)
        if last4:
            if first4 and first4 != last4:
                return f"{first4} •••• {last4}", last4
            return f"•••• {last4}", last4
        # Faqat aniq "Karta: 1234" — yolg'iz HUMO + yil emas
        m2 = re.search(r"(?:karta|card|pan)\s*[:№]?\s*(\d{4})\b", line, re.I)
        if m2:
            return normalize_card_number(m2.group(1))
        return "", ""

    # 1) Qatorlar bo'yicha (OCR)
    for line in re.split(r"[\r\n]+", s):
        mask, last4 = _from_line(line)
        if last4:
            return mask, last4
    # Bitta uzun qator
    for m in re.finditer(
        r"(?:karta|card|pan|humo|uzcard|visa|mastercard|pl\.?\s*karta)[^0-9\n]{0,40}((?:\d{4}|\*{4}|X{4}|•{4})(?:\s*(?:\d{4}|\*{4}|X{4}|•{4})){1,4})",
        s,
        re.I,
    ):
        chunk = m.group(1)
        groups = re.findall(r"\d{4}", chunk)
        stars = bool(re.search(r"[*\u2022•xX]", chunk, re.I))
        if groups and stars:
            last4 = groups[-1]
            first = groups[0] if len(groups) >= 2 and groups[0] != last4 else ""
            if first:
                return f"{first} •••• {last4}", last4
            return f"•••• {last4}", last4

    # 2) Eng o'ngdagi aniq maska (**** 8405 / 8600 **** 8405)
    last_mask = None
    for m in re.finditer(
        r"(?:(?:\d{4})\s*[*\u2022•xX.]{2,8}\s*(\d{4})|(?:[*•xX]{4}|XXXX)\s*(\d{4}))",
        s,
        re.I,
    ):
        last_mask = next((g for g in m.groups() if g), "")
    if last_mask:
        return normalize_card_number(last_mask)

    # 3) Oddiy "Karta: 1234"
    m2 = re.search(r"(?:karta|card|pan)\s*[:№]?\s*(\d{4})\b", s, re.I)
    if m2:
        return normalize_card_number(m2.group(1))
    return "", ""


def _manual_hit_rec(parsed, ofd, sign):
    ofd = fill_ofd_gps_from_address(dict(ofd) if isinstance(ofd, dict) else {})
    gps_ok = valid_ofd_coords(ofd.get("ofdLat"), ofd.get("ofdLng"))
    rec = {
        "qr": parsed["qr"],
        "terminalId": parsed["terminalId"],
        "receiptNo": parsed["receiptNo"],
        "fiscalSign": parsed["fiscalSign"] or sign,
        "paidAt": parsed["paidAt"],
        "merchant": ofd.get("merchant") or "",
        "inn": ofd.get("inn") or "",
        "amount": ofd.get("amount"),
        "items": ofd.get("items") or [],
        "address": ofd.get("address") or "",
        "cashTotal": ofd.get("cashTotal"),
        "cardTotal": ofd.get("cardTotal"),
        "payMethod": ofd.get("payMethod") or "",
        "kkmName": ofd.get("kkmName") or "",
        "cardType": ofd.get("cardType") or "",
        "cardNumber": ofd.get("cardNumber") or "",
        "cardLast4": ofd.get("cardLast4") or "",
        "cardSource": ofd.get("cardSource") or "",
        "ofdLat": ofd.get("ofdLat") if gps_ok else None,
        "ofdLng": ofd.get("ofdLng") if gps_ok else None,
        "vatTotal": ofd.get("vatTotal"),
        "ofdOk": True,
        "ofdPending": False,
        "ofdNote": public_ofd_note(True, False, ofd.get("ofdNote") or "", ofd.get("amount")),
        "manualLookup": True,
        "qrSource": "manual",
    }
    if gps_ok and ofd.get("ofdGpsSource"):
        rec["ofdGpsSource"] = ofd.get("ofdGpsSource")
    return rec


def lookup_manual_chek(fields, known_terminals=None, timeout=5, max_tries=36, budget_sec=8.0):
    """
    Chek № + FB + FM/Terminal (14 belgi).
    To‘g‘ri FM bo‘lsa — OFD dan to‘liq chekni tez topadi.
    Noto‘g‘ri/eslab qolingan terminal bilan soxta «kutilmoqda» saqlamaydi.
    """
    fields = fields if isinstance(fields, dict) else {}
    receipt = _clean_id(
        fields.get("receiptNo") or fields.get("paymentNo") or fields.get("r") or fields.get("chekNo")
    )
    sign = _clean_id(
        fields.get("fiscalSign") or fields.get("fb") or fields.get("s") or fields.get("fiscal")
    )
    term_in = _clean_id(
        fields.get("terminalId")
        or fields.get("terminal")
        or fields.get("fm")
        or fields.get("FM")
        or fields.get("t")
    )
    when = (
        fields.get("paidAt")
        or fields.get("stamp")
        or fields.get("paymentDate")
        or fields.get("c")
        or fields.get("when")
        or ""
    )
    if not receipt:
        return {"ok": False, "error": "Chek № ni yozing"}
    if not sign and not term_in:
        return {
            "ok": False,
            "error": "FB (fiskal belgi) YOKI FM/Terminal (14 belgi) ni yozing",
            "needFm": True,
        }

    user_exact = is_ofd_terminal(term_in)
    # Foydalanuvchi qisqa/noto‘g‘ri ID yozgan bo‘lsa — known bilan solishtiramiz
    seeds = [t for t in FLEET_TERMINAL_SEEDS if is_ofd_terminal(_clean_id(t))]
    pool = []
    seen_pool = set()
    for t in list(seeds) + list(known_terminals or []):
        t = _clean_id(t)
        if not is_ofd_terminal(t) or t in seen_pool:
            continue
        seen_pool.add(t)
        pool.append(t)
    expanded = expand_terminal_candidates(term_in, pool, limit=24)
    if term_in and not user_exact and not expanded:
        return {
            "ok": False,
            "error": "FM/Terminal 14 belgi bo‘lishi kerak (masalan LG420230610919) yoki oxirgi raqamlari bazada bo‘lishi kerak.",
            "needFm": True,
        }
    # Tartib: foydalanuvchi to'liq 14 belgili FM yozgan bo'lsa FAQAT o'sha terminal tekshiriladi
    if user_exact:
        terminals = [term_in]
    else:
        ordered = []
        for t in list(expanded) + list(seeds):
            t = _clean_id(t)
            if is_ofd_terminal(t) and t not in ordered:
                ordered.append(t)
        terminals = ordered[:16]
    if not terminals:
        return {
            "ok": False,
            "error": "Terminal yo‘q. Qog‘ozdagi Terminal (14 belgi: LG… / VG… / YZ…) ni yozing — «PAX A-930» KKM modeli, Terminal emas.",
            "needFm": True,
        }

    # Sana chalkashishi mumkin: 1 ta foydalanuvchi sanasi + «hozir» stamp’lar (ustun)
    when_ok = bool(normalize_human_datetime(when)) if when else False
    stamps = []
    seen_s = set()

    def _add_stamps(seq):
        for s in seq:
            if s not in seen_s:
                seen_s.add(s)
                stamps.append(s)

    if when_ok:
        user_stamps = expand_stamp_candidates(when, max_n=3)
        now_stamps = expand_stamp_candidates("", max_n=4)
        if user_stamps:
            _add_stamps(user_stamps[:1])
        _add_stamps(now_stamps)
        _add_stamps(user_stamps[1:])
    else:
        _add_stamps(expand_stamp_candidates("", max_n=5))
    if not stamps:
        _add_stamps(expand_stamp_candidates("", max_n=4))
    stamps = stamps[:7]
    timeout = max(3, min(int(timeout or 4), 4))
    max_tries = max(14, min(int(max_tries or 22), 26))
    tries = 0

    # Juftliklar (terminal, stamp) — parallel + umumiy vaqt chegarasi (server osilib qolmasin).
    seed_set = set(seeds)
    pairs = []
    for term in terminals:
        if user_exact and term == term_in and term not in seed_set:
            budget = 2
        else:
            budget = min(3, len(stamps))
        for stamp in stamps[:budget]:
            pairs.append((term, stamp))
    pairs = pairs[: max(8, int(max_tries or 20))]
    tries = len(pairs)

    def _probe(pair):
        term, stamp = pair
        parsed = build_ofd_url(term, receipt, stamp, sign)
        if not parsed.get("ok"):
            return term, None, False
        ofd = fetch_ofd_api(parsed, timeout=timeout, attempts=1)
        if ofd.get("ofdOk") and _has_amount(ofd.get("amount")):
            return term, _manual_hit_rec(parsed, ofd, sign), False
        return term, None, bool(ofd.get("ofdPending"))

    from concurrent.futures import ThreadPoolExecutor, as_completed

    budget_sec = max(4.0, min(float(budget_sec or 8.0), 12.0))
    deadline = time.time() + budget_sec
    pending_terms = []
    hit = None
    ex = ThreadPoolExecutor(max_workers=8)
    futs = [ex.submit(_probe, p) for p in pairs]
    try:
        for fut in as_completed(futs, timeout=max(1.0, deadline - time.time())):
            try:
                term, rec, pend = fut.result()
            except Exception:
                continue
            if rec:
                hit = rec
                break
            if pend and term not in pending_terms:
                pending_terms.append(term)
    except Exception:
        # Vaqt tugadi — topilganini qaytaramiz, qolganini kutmaymiz
        pass
    finally:
        ex.shutdown(wait=False, cancel_futures=True)
    if hit:
        return {"ok": True, "rec": hit, "tries": tries}

    # OFD terminal/chekni tanidi, lekin chek hali shakllanmoqda — soxta saqlamaymiz, kutish so‘raymiz
    if pending_terms:
        return {
            "ok": False,
            "pending": True,
            "error": (
                "OFD da chek hali shakllanmoqda (terminal tasdiqlandi). "
                "2–5 daqiqadan keyin «OFD dan topish» ni qayta bosing."
            ),
            "tries": tries,
            "needFm": False,
        }

    wrong = term_in if user_exact else ""
    hint = (
        ("«" + wrong + "» shu Chek/FB uchun mos emas. ")
        if wrong
        else ""
    )
    return {
        "ok": False,
        "error": (
            hint
            + "OFD topilmadi. FM maydonini bo‘sh qoldirib faqat Chek № + FB yozing. "
            "Yoki shu qog‘ozdagi Terminal (14 belgi). «PAX A-930» — KKM, Terminal emas."
        ),
        "tries": tries,
        "needFm": not user_exact,
    }


def resolve_chek_input(raw):
    """QR havola yoki qo'lda kiritilgan maydonlardan OFD parse."""
    if isinstance(raw, dict):
        qr = str(raw.get("qr") or "").strip()
        if qr:
            return parse_qr_payload(qr)
        return build_ofd_url(
            raw.get("terminalId") or raw.get("terminal") or raw.get("t"),
            raw.get("receiptNo") or raw.get("paymentNo") or raw.get("r"),
            raw.get("paidAt")
            or raw.get("stamp")
            or raw.get("paymentDate")
            or raw.get("c")
            or raw.get("when")
            or datetime.now().strftime("%Y%m%d%H%M%S"),
            raw.get("fiscalSign") or raw.get("fb") or raw.get("s") or "",
        )
    return parse_qr_payload(raw)


def parse_qr_payload(raw):
    s = str(raw or "").strip()
    if not s:
        return {"ok": False, "error": "QR bo'sh"}
    if s.startswith("http://"):
        s = "https://" + s[7:]
    if not re.match(r"^https://", s, re.I):
        maybe = "https://" + s.lstrip("/")
        if "ofd.soliq.uz" in maybe or "soliq.uz" in maybe:
            s = maybe
    try:
        u = urllib.parse.urlparse(s)
    except Exception:
        return {"ok": False, "error": "QR havola emas"}
    host = (u.netloc or "").lower().replace("www.", "")
    qs = urllib.parse.parse_qs(u.query or "")
    def one(k):
        v = qs.get(k) or qs.get(k.upper()) or []
        return str(v[0]).strip() if v else ""

    t = one("t")
    r = one("r")
    c = one("c")
    sig = one("s")
    ofd_like = any(h in host for h in OFD_HOSTS) or (t and r and c and sig)
    if not ofd_like:
        return {
            "ok": False,
            "error": "Bu soliq/OFD chek QR emas. Chekdagi pastki QR ni skanerlang.",
            "qr": s[:500],
        }
    paid = parse_ofd_stamp(c)
    return {
        "ok": True,
        "qr": s[:500],
        "terminalId": t[:40],
        "receiptNo": r[:40],
        "fiscalSign": sig[:40],
        "stamp": ofd_payment_date(c),
        "paidAt": paid,
        "host": host,
    }


def ofd_payment_date(c):
    s = re.sub(r"\D", "", str(c or ""))
    if len(s) >= 14:
        return s[:14]
    if len(s) == 12:
        return s + "00"
    if len(s) == 8:
        return s + "000000"
    return s


def parse_ofd_stamp(c):
    s = ofd_payment_date(c)
    if len(s) >= 14:
        try:
            dt = datetime.strptime(s[:14], "%Y%m%d%H%M%S")
            return dt.strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            return ""
    if len(s) >= 8:
        try:
            dt = datetime.strptime(s[:8], "%Y%m%d")
            return dt.strftime("%Y-%m-%d")
        except ValueError:
            return ""
    return ""


def _to_som(val):
    if val is None or val == "":
        return None
    if isinstance(val, (int, float)):
        x = float(val)
        # 7200000 tiyin → 72000 so'm
        if abs(x) >= 100000 and abs(x) % 100 == 0 and abs(x) < 1e12:
            if abs(x) >= 1e6:
                return round(x / 100.0, 2)
        return round(x, 2)
    s = str(val).replace("\xa0", " ").replace(" ", "").replace(",", ".")
    s = re.sub(r"[^\d.\-]", "", s)
    if not s or s in ".-":
        return None
    try:
        return round(float(s), 2)
    except ValueError:
        return None


def parse_ofd_html(raw_html):
    html = str(raw_html or "")
    out = {
        "merchant": "", "inn": "", "amount": None, "items": [],
        "address": "",
        "cardNumber": "", "cardLast4": "", "cardSource": "", "cardType": "",
    }
    if not html.strip():
        return out

    mjson = re.search(r'<script[^>]+type=["\']application/json["\'][^>]*>(.*?)</script>', html, re.I | re.S)
    if mjson:
        try:
            data = json.loads(htmlmod.unescape(mjson.group(1)))
            _merge_json_receipt(out, data)
            pay = parse_ofd_payment(data)
            if pay.get("cardLast4") and not out.get("cardLast4"):
                out["cardNumber"] = pay.get("cardNumber") or ""
                out["cardLast4"] = pay.get("cardLast4") or ""
                out["cardSource"] = "ofd"
            if pay.get("cardType") and not out.get("cardType"):
                out["cardType"] = pay.get("cardType")
        except Exception:
            pass

    for m in re.finditer(r"window\.__[A-Z_]+__\s*=\s*(\{.*?\});", html, re.S):
        try:
            blob = json.loads(m.group(1))
            _merge_json_receipt(out, blob)
            if not out.get("cardLast4"):
                c_mask, c_last4 = dig_card_from_obj(blob)
                if c_last4:
                    out["cardNumber"] = c_mask
                    out["cardLast4"] = c_last4
                    out["cardSource"] = "ofd"
        except Exception:
            pass

    parser = _TextExtractor()
    try:
        parser.feed(html)
    except Exception:
        pass
    text = " \n ".join(parser.parts)
    if parser.title and not out["merchant"]:
        t = parser.title
        t = re.sub(r"\s*[|\-–].*$", "", t).strip()
        low = t.lower()
        if t and not re.search(r"ofd|soliq|check|chek|fiscal", low):
            out["merchant"] = t[:180]

    inn = re.search(r"\b(STIR|ИНН|INN)\b\s*[:№]?\s*(\d{9})", text, re.I)
    if inn:
        out["inn"] = inn.group(2)

    if not out.get("address"):
        maddr = re.search(
            r"(?:Manzili|Manzil|Адрес|Address)\s*[:\-]?\s*([^\n]{10,220})",
            text,
            re.I,
        )
        if maddr:
            out["address"] = re.sub(r"\s+", " ", maddr.group(1)).strip()[:220]

    if out["amount"] is None:
        for pat in (
            r"(?:JAMI|ЖАМИ|Итого|Total|SUMMA|Сумма)\s*[:\-]?\s*([0-9\s.,]{3,18})",
            r"([0-9][0-9\s]{2,15}(?:[.,]\d{2})?)\s*(?:so['`‘’]?m|сум|UZS)",
        ):
            m = re.search(pat, text, re.I)
            if m:
                amt = _to_som(m.group(1 if m.lastindex else 0))
                if amt and amt > 0:
                    out["amount"] = amt
                    break

    if not out["merchant"]:
        for line in text.split("\n"):
            line = line.strip()
            if 8 <= len(line) <= 80 and re.search(r"[A-Za-zА-Яа-яЎўҚқҒғҲҳ]", line):
                if not re.search(r"QR|soliq|ofd|check|chek", line, re.I):
                    out["merchant"] = line[:180]
                    break

    if not out.get("cardLast4"):
        c_mask, c_last4 = extract_card_from_text(text)
        if not c_last4:
            c_mask, c_last4 = extract_card_from_text(html)
        if c_last4:
            out["cardNumber"] = c_mask
            out["cardLast4"] = c_last4
            out["cardSource"] = "ofd"
    return out


def _merge_json_receipt(out, data):
    if not isinstance(data, dict):
        return
    blob = data.get("data") if isinstance(data.get("data"), dict) else data
    if not isinstance(blob, dict):
        return
    for k in ("companyName", "company", "merchant", "name", "orgName", "seller"):
        v = blob.get(k)
        if isinstance(v, str) and v.strip() and not out["merchant"]:
            out["merchant"] = v.strip()[:180]
    for k in ("inn", "tin", "stir", "companyInn"):
        v = str(blob.get(k) or "").strip()
        if re.fullmatch(r"\d{9}", v):
            out["inn"] = v
    for k in ("total", "amount", "sum", "jami", "totalSum"):
        if blob.get(k) is not None and out["amount"] is None:
            amt = _to_som(blob.get(k))
            if amt and amt > 0:
                out["amount"] = amt
    items = blob.get("items") or blob.get("products") or []
    if isinstance(items, list):
        for it in items[:40]:
            if not isinstance(it, dict):
                continue
            name = str(it.get("name") or it.get("title") or it.get("spicName") or "").strip()
            sm = _to_som(it.get("sum") or it.get("price") or it.get("total") or it.get("amount"))
            qty = it.get("qty") or it.get("quantity") or it.get("count")
            if name:
                out["items"].append({"name": name[:120], "qty": qty, "sum": sm})


def _ssl_ctx():
    ctx = ssl._create_unverified_context()
    return ctx


def ofd_sign_headers(terminal_id, payment_no, now=None):
    ts = int(now if now is not None else time.time())
    msg = ("%s:%s:%s" % (terminal_id, payment_no, ts)).encode("utf-8")
    sig = hmac.new(OFD_HMAC.encode("utf-8"), msg, hashlib.sha256).hexdigest()
    return {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "User-Agent": UA,
        "Origin": "https://ofd.soliq.uz",
        "Referer": "https://ofd.soliq.uz/",
        "X-Timestamp": str(ts),
        "X-Signature": sig,
    }


def _http_json(req, timeout=12):
    with urllib.request.urlopen(req, timeout=timeout, context=_ssl_ctx()) as resp:
        raw = resp.read()[:400000]
        ctype = (resp.headers.get("Content-Type") or "").lower()
        return resp.status, ctype, raw.decode("utf-8", "replace")


def ofd_from_payload(data):
    """Soliq /api/payment JSON → ichki OFD maydonlari."""
    blob = data if isinstance(data, dict) else {}
    parsed = parse_ofd_payment(blob)
    parsed["ofdOk"] = _has_amount(parsed.get("amount"))
    parsed["ofdPending"] = False
    msg = ""
    if not parsed["ofdOk"]:
        msg = str(blob.get("message") or "")
        inner = blob.get("data") if isinstance(blob.get("data"), dict) else {}
        if not msg and isinstance(inner, dict):
            msg = str(inner.get("message") or "")
    parsed["ofdNote"] = public_ofd_note(
        parsed["ofdOk"], False, msg, parsed.get("amount")
    )
    return parsed


def parse_ofd_payment(data):
    out = {
        "merchant": "",
        "inn": "",
        "amount": None,
        "items": [],
        "address": "",
        "cashTotal": None,
        "cardTotal": None,
        "payMethod": "",
        "kkmName": "",
        "cardType": "",
        "cardNumber": "",
        "cardLast4": "",
        "cardSource": "",
        "ofdLat": None,
        "ofdLng": None,
        "vatTotal": None,
        "ofdPending": False,
    }
    if not isinstance(data, dict):
        return out
    blob = data.get("data") if isinstance(data.get("data"), dict) else data
    if not isinstance(blob, dict):
        return out
    extra = blob.get("extraInfo") if isinstance(blob.get("extraInfo"), dict) else {}
    out["merchant"] = str(extra.get("companyName") or blob.get("kkmName") or "").strip()[:180]
    out["address"] = str(extra.get("address") or "").strip()[:220]
    out["kkmName"] = str(blob.get("kkmName") or "").strip()[:120]
    raw_card = str(extra.get("cardType") or extra.get("card") or "").strip()
    card_map = {"1": "UZCARD", "2": "HUMO", "3": "VISA", "4": "Mastercard"}
    out["cardType"] = card_map.get(raw_card, raw_card[:40])
    raw_cnum = (
        extra.get("cardNumber")
        or extra.get("taxiInfoCardNumber")
        or extra.get("maskedPan")
        or extra.get("maskedCard")
        or extra.get("cardMask")
        or extra.get("cardPan")
        or blob.get("cardNumber")
        or blob.get("maskedPan")
        or extra.get("pan")
        or blob.get("pan")
        or ""
    )
    c_mask, c_last4 = normalize_card_number(raw_cnum)
    if not c_last4:
        # Ba'zi KKM nested / boshqa nom bilan beradi — chuqur qidiruv
        c_mask, c_last4 = dig_card_from_obj(blob)
    if not c_last4:
        c_mask, c_last4 = dig_card_from_obj(extra)
    if c_last4:
        out["cardNumber"] = c_mask
        out["cardLast4"] = c_last4
        out["cardSource"] = "ofd"
    try:
        lat_f = float(extra.get("latitude")) if extra.get("latitude") not in (None, "") else None
        lng_f = float(extra.get("longitude")) if extra.get("longitude") not in (None, "") else None
        # OFD tez-tez "0.0","0.0" yuboradi — bu haqiqiy GPS emas
        if valid_ofd_coords(lat_f, lng_f):
            out["ofdLat"] = round(lat_f, 6)
            out["ofdLng"] = round(lng_f, 6)
            out["ofdGpsSource"] = "ofd"
    except (TypeError, ValueError):
        pass
    vat = _ofd_som(blob.get("vatTotal"))
    out["vatTotal"] = vat
    tin = str(blob.get("tin") or extra.get("tin") or "").strip()
    if re.fullmatch(r"\d{9}", tin):
        out["inn"] = tin
    cash = _ofd_som(blob.get("cashTotal"))
    card = _ofd_som(blob.get("cardTotal"))
    out["cashTotal"] = cash
    out["cardTotal"] = card
    total = (cash or 0) + (card or 0)
    ptype = extra.get("paymentType")
    pay_map = {1: "Naqd", 2: "Bank kartasi", 3: "QR", 4: "Aralash"}
    try:
        out["payMethod"] = pay_map.get(int(ptype), "")
    except (TypeError, ValueError):
        out["payMethod"] = ""
    if not out["payMethod"]:
        if cash and card:
            out["payMethod"] = "Aralash"
        elif card:
            out["payMethod"] = "Bank kartasi"
        elif cash:
            out["payMethod"] = "Naqd"
    details = blob.get("paymentDetails") or blob.get("items") or []
    if isinstance(details, list):
        for it in details[:40]:
            if not isinstance(it, dict):
                continue
            name = str(it.get("name") or it.get("productName") or it.get("title") or "").strip()
            qty = it.get("amount") if it.get("amount") is not None else it.get("qty")
            sm = _ofd_som(it.get("price") if it.get("price") is not None else it.get("sum"))
            if name:
                out["items"].append({"name": name[:120], "qty": qty, "sum": sm})
    if total > 0:
        out["amount"] = round(total, 2)
    elif out["items"]:
        acc = 0
        ok = False
        for it in out["items"]:
            if it.get("sum") is not None:
                acc += float(it["sum"])
                ok = True
        if ok and acc > 0:
            out["amount"] = round(acc, 2)
    return out


def _ofd_som(val):
    if val is None or val == "":
        return None
    try:
        x = float(val)
    except (TypeError, ValueError):
        return _to_som(val)
    if not x:
        return 0.0
    return round(x, 2)


def _has_amount(amount):
    try:
        return amount not in (None, "") and float(amount) > 0
    except (TypeError, ValueError):
        return False


def public_ofd_note(ofd_ok=False, ofd_pending=False, note="", amount=None):
    """Foydalanuvchiga texnik xato (URLError va h.k.) ko'rsatilmasin."""
    has_amt = _has_amount(amount)
    if ofd_ok and has_amt:
        return ""
    raw = str(note or "").strip()
    low = raw.lower()
    if ofd_pending or "shakllan" in low:
        return "Soliq OFD da chek hali shakllanmoqda (48 soatgacha). Qog‘oz saqlandi."
    if re.search(r"urlerror|sslerror|timeout|timed out|connection|handshake|urlopen|eof|javob bermadi", raw, re.I):
        return "OFD dan to‘liq chek olinmoqda. Bir necha soniyada o‘zi tushadi."
    cleaned = re.sub(r"\s*\([A-Za-z_]*Error\)\s*", " ", raw).strip()
    cleaned = re.sub(r"\bOFD ochilmadi\b", "OFD vaqtincha javob bermadi", cleaned, flags=re.I)
    if cleaned:
        return cleaned[:180]
    if not has_amt:
        return "Chek saqlandi. OFD dan summa hali kelmadi."
    return ""


def public_chek_row(row):
    if not isinstance(row, dict):
        return row
    out = dict(row)
    note = str(out.get("ofdNote") or "")
    if "shakllan" in note.lower() and not out.get("ofdOk"):
        out["ofdPending"] = True
    out["ofdNote"] = public_ofd_note(
        bool(out.get("ofdOk")),
        bool(out.get("ofdPending")),
        note,
        out.get("amount"),
    )
    # Eski saqlangan 0.0/0.0 hech qachon UI ga chiqmasin
    if not valid_ofd_coords(out.get("ofdLat"), out.get("ofdLng")):
        out["ofdLat"] = None
        out["ofdLng"] = None
        out.pop("ofdGpsSource", None)
    return out


def _chek_filled(v):
    if v is None or v == "":
        return False
    if isinstance(v, list) and not v:
        return False
    return True


def prefer_chek_row(old, new):
    """Ikki versiyani birlashtiradi — bo'sh maydon to'liqni o'chirmaydi."""
    if not isinstance(old, dict):
        return dict(new) if isinstance(new, dict) else {}
    if not isinstance(new, dict):
        return dict(old)
    out = dict(old)
    out.update(new)
    rich = (
        "amount", "merchant", "inn", "items", "address", "cardType",
        "cardNumber", "cardLast4", "cardSource",
        "payMethod", "kkmName", "vatTotal", "cardTotal", "cashTotal",
        "fiscalSign", "qr", "terminalId", "receiptNo", "plate",
    )
    for k in rich:
        if (not _chek_filled(new.get(k))) and _chek_filled(old.get(k)):
            out[k] = old.get(k)
    # GPS: 0.0/0.0 ni "to‘liq" deb saqlamaymiz
    new_gps_ok = valid_ofd_coords(new.get("ofdLat"), new.get("ofdLng"))
    old_gps_ok = valid_ofd_coords(old.get("ofdLat"), old.get("ofdLng"))
    if new_gps_ok:
        out["ofdLat"] = new.get("ofdLat")
        out["ofdLng"] = new.get("ofdLng")
        if new.get("ofdGpsSource"):
            out["ofdGpsSource"] = new.get("ofdGpsSource")
    elif old_gps_ok:
        out["ofdLat"] = old.get("ofdLat")
        out["ofdLng"] = old.get("ofdLng")
        if old.get("ofdGpsSource"):
            out["ofdGpsSource"] = old.get("ofdGpsSource")
    else:
        out["ofdLat"] = None
        out["ofdLng"] = None
        out.pop("ofdGpsSource", None)
    if old.get("ofdOk") and not new.get("ofdOk"):
        out["ofdOk"] = True
        out["ofdPending"] = False
        if old.get("ofdNote"):
            out["ofdNote"] = old.get("ofdNote")
    return out


def merge_chek_items(*groups):
    """Cheklarni id bo'yicha qo'shadi — eski snapshot yangi skanni o'chirmaydi."""
    by_id = {}
    for group in groups:
        for row in group or []:
            if not isinstance(row, dict):
                continue
            rid = str(row.get("id") or "")
            if not rid:
                continue
            by_id[rid] = prefer_chek_row(by_id.get(rid), row)
    items = list(by_id.values())
    items.sort(key=lambda r: str(r.get("paidAt") or r.get("createdAt") or ""), reverse=True)
    return items


def fetch_ofd_api(parsed, timeout=8, attempts=2):
    term = str((parsed or {}).get("terminalId") or "")
    payno = str((parsed or {}).get("receiptNo") or "")
    stamp = str((parsed or {}).get("stamp") or "")
    sign = str((parsed or {}).get("fiscalSign") or "")
    empty = {
        "ofdOk": False,
        "ofdNote": "",
        "merchant": "",
        "inn": "",
        "amount": None,
        "items": [],
        "address": "",
        "cashTotal": None,
        "cardTotal": None,
        "payMethod": "",
        "kkmName": "",
        "cardType": "",
        "vatTotal": None,
        "ofdPending": False,
    }
    if not term or not payno or not stamp:
        return empty
    body = json.dumps(
        {
            "terminalId": term,
            "paymentNo": payno,
            "paymentDate": stamp,
            "paymentType": "CHECK",
            **({"fiscalSign": sign} if sign else {}),
        }
    ).encode("utf-8")
    last_note = ""
    left = max(1, int(attempts or 1))
    while left:
        left -= 1
        req = urllib.request.Request(
            OFD_API,
            data=body,
            method="POST",
            headers=ofd_sign_headers(term, payno),
        )
        try:
            _status, _ctype, text = _http_json(req, timeout=timeout)
            data = json.loads(text) if text.lstrip().startswith("{") else {}
            return ofd_from_payload(data)
        except urllib.error.HTTPError as e:
            raw = ""
            try:
                raw = e.read().decode("utf-8", "replace")[:800]
            except Exception:
                raw = ""
            msg = ""
            try:
                msg = str((json.loads(raw) or {}).get("message") or "")
            except Exception:
                msg = raw[:180]
            if e.code in (404, 422) or "shakllan" in (msg or "").lower():
                empty["ofdPending"] = True
                empty["ofdNote"] = public_ofd_note(False, True, msg, None)
                return empty
            last_note = msg or ("OFD javobi " + str(e.code))
            if e.code in (401, 403, 500, 502, 503) and left:
                time.sleep(0.35)
                continue
            break
        except Exception:
            last_note = "OFD dan to‘liq chek olinmoqda."
            if left:
                time.sleep(0.45)
                continue
            break
    empty["ofdNote"] = public_ofd_note(False, False, last_note, None)
    return empty


def fetch_ofd_html_page(parsed, timeout=6):
    """ofd.soliq.uz/check sahifasidan karta maskasini olish (API bermasa)."""
    if not isinstance(parsed, dict) or not parsed.get("ok"):
        return {}
    term = str(parsed.get("terminalId") or "").strip()
    rno = str(parsed.get("receiptNo") or "").strip()
    if not term or not rno:
        return {}
    q = {"t": term, "r": rno}
    stamp = str(parsed.get("stamp") or "").strip()
    sign = str(parsed.get("fiscalSign") or "").strip()
    if stamp:
        q["c"] = stamp
    if sign:
        q["s"] = sign[:40]
    url = "https://ofd.soliq.uz/check?" + urllib.parse.urlencode(q)
    req = urllib.request.Request(
        url,
        method="GET",
        headers={
            "Accept": "text/html,application/xhtml+xml,application/json",
            "User-Agent": UA,
            "Referer": "https://ofd.soliq.uz/",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_ssl_ctx()) as resp:
            raw = resp.read()[:500000].decode("utf-8", "replace")
        return parse_ofd_html(raw)
    except Exception:
        return {}


def fetch_ofd_details(qr_url, timeout=8, parsed=None, attempts=2):
    url = str(qr_url or "").strip()
    if parsed is None and url:
        parsed = parse_qr_payload(url)
        if not parsed.get("ok"):
            parsed = None
    api = fetch_ofd_api(parsed, timeout=timeout, attempts=attempts) if parsed else ofd_shell()
    if not parsed:
        api["ofdPending"] = False
        api["ofdNote"] = "Havola yo'q"
        return api
    # API karta bermasa — HTML check sahifasidan qidiramiz (qog'ozdagi kabi)
    if api.get("ofdOk") and not api.get("cardLast4"):
        html_ofd = fetch_ofd_html_page(parsed, timeout=min(6, max(3, int(timeout or 6))))
        if html_ofd.get("cardLast4"):
            api["cardNumber"] = html_ofd.get("cardNumber") or ("•••• " + str(html_ofd.get("cardLast4")))
            api["cardLast4"] = html_ofd.get("cardLast4")
            api["cardSource"] = "ofd"
            if html_ofd.get("cardType") and not api.get("cardType"):
                api["cardType"] = html_ofd.get("cardType")
        if html_ofd.get("address") and not api.get("address"):
            api["address"] = html_ofd.get("address")
    # OFD GPS 0.0 bo‘lsa — manzildan geocode (Soliq xaritasi ham shunday)
    if api.get("ofdOk"):
        fill_ofd_gps_from_address(api)
    api["ofdNote"] = public_ofd_note(
        bool(api.get("ofdOk")), bool(api.get("ofdPending")),
        api.get("ofdNote") or "", api.get("amount"),
    )
    return api


def ofd_shell():
    return {
        "merchant": "",
        "inn": "",
        "amount": None,
        "items": [],
        "address": "",
        "cashTotal": None,
        "cardTotal": None,
        "payMethod": "",
        "kkmName": "",
        "cardType": "",
        "cardNumber": "",
        "cardLast4": "",
        "cardSource": "",
        "ofdLat": None,
        "ofdLng": None,
        "vatTotal": None,
        "ofdOk": False,
        "ofdPending": True,
        "ofdNote": "Chek saqlandi. OFD dan o‘qilmoqda…",
    }


def build_chek_record(qr_raw, extra=None, fetch_ofd=True):
    parsed = resolve_chek_input(qr_raw)
    if not parsed.get("ok"):
        return parsed
    if isinstance(qr_raw, dict) and extra is None:
        extra = qr_raw
    ofd = fetch_ofd_details(parsed["qr"], parsed=parsed) if fetch_ofd else ofd_shell()
    # Skaner matni bo‘lsa — aynan o‘sha OFD havolani saqlaymiz (qayta yasamaymiz)
    raw_qr = ""
    if isinstance(qr_raw, str):
        raw_qr = qr_raw.strip()
    elif isinstance(extra, dict):
        raw_qr = str(extra.get("qr") or "").strip()
    if not raw_qr:
        raw_qr = str(parsed.get("qr") or "")
    rec = {
        "qr": raw_qr[:500] or parsed["qr"],
        "terminalId": parsed["terminalId"],
        "receiptNo": parsed["receiptNo"],
        "fiscalSign": parsed["fiscalSign"],
        "paidAt": parsed["paidAt"],
        "merchant": ofd.get("merchant") or "",
        "inn": ofd.get("inn") or "",
        "amount": ofd.get("amount"),
        "items": ofd.get("items") or [],
        "address": ofd.get("address") or "",
        "cashTotal": ofd.get("cashTotal"),
        "cardTotal": ofd.get("cardTotal"),
        "payMethod": ofd.get("payMethod") or "",
        "kkmName": ofd.get("kkmName") or "",
        "cardType": ofd.get("cardType") or "",
        "cardNumber": ofd.get("cardNumber") or "",
        "cardLast4": ofd.get("cardLast4") or "",
        "cardSource": ofd.get("cardSource") or "",
        "ofdLat": ofd.get("ofdLat") if valid_ofd_coords(ofd.get("ofdLat"), ofd.get("ofdLng")) else None,
        "ofdLng": ofd.get("ofdLng") if valid_ofd_coords(ofd.get("ofdLat"), ofd.get("ofdLng")) else None,
        "ofdGpsSource": ofd.get("ofdGpsSource") or "",
        "vatTotal": ofd.get("vatTotal"),
        "ofdOk": bool(ofd.get("ofdOk")),
        "ofdPending": bool(ofd.get("ofdPending")),
        "ofdNote": public_ofd_note(
            bool(ofd.get("ofdOk")),
            bool(ofd.get("ofdPending")),
            ofd.get("ofdNote") or "",
            ofd.get("amount"),
        ),
    }
    if not rec["ofdLat"]:
        rec.pop("ofdGpsSource", None)
    if isinstance(extra, dict):
        if extra.get("qrSource"):
            rec["qrSource"] = str(extra.get("qrSource"))[:20]
        elif raw_qr:
            rec["qrSource"] = "scan"
        if extra.get("amount") not in (None, ""):
            amt = _to_som(extra.get("amount"))
            if amt and amt > 0:
                rec["amount"] = amt
        if extra.get("merchant"):
            rec["merchant"] = str(extra.get("merchant"))[:180]
    elif raw_qr:
        rec["qrSource"] = "scan"
    return {"ok": True, "rec": rec}


_GAZ_RE = re.compile(r"(metan|метан|gaz|газ|cng|spg|спг|propan|пропан|agzs|агзс|agnks|агнкс)", re.I)
_BEN_RE = re.compile(r"(benzin|бензин|ai[\s\-_]?\d{2}|аи[\s\-_]?\d{2}|dizel|дизел|solyar|соляр|\bdt\b|\bдт\b)", re.I)


def _chek_ymd(row):
    """Chek sanasini YYYY-MM-DD ko'rinishida chiqaradi (avval paidAt/stamp, bo'lmasa createdAt)."""
    for key in ("paidAt", "stamp", "paymentDate", "createdAt"):
        raw = str((row or {}).get(key) or "").strip()
        if not raw:
            continue
        m_iso = re.match(r"^(\d{4})-(\d{2})-(\d{2})", raw)
        if m_iso:
            return m_iso.group(0)
        norm = normalize_human_datetime(raw)
        if norm and len(norm) >= 8:
            return f"{norm[0:4]}-{norm[4:6]}-{norm[6:8]}"
    return ""


def _num_val(v):
    if v in (None, ""):
        return 0.0
    try:
        return float(str(v).replace(",", ".").replace(" ", ""))
    except (TypeError, ValueError):
        return 0.0


def extract_fuel_from_chek(chek_row, vehicle_meta=None):
    """Tasdiqlangan yoki summasi kiritilgan chekdan sana, zapravka, yoqilg'i turi, miqdor va narxni ajratadi."""
    if not isinstance(chek_row, dict):
        return {"ok": False, "reason": "bad_row"}
    if not chek_row.get("ofdOk") and _num_val(chek_row.get("amount")) <= 0:
        return {"ok": False, "reason": "ofd_not_ok"}
    ymd = _chek_ymd(chek_row)
    if not ymd:
        return {"ok": False, "reason": "no_date"}
    month = ymd[:7]
    day = int(ymd[8:10])
    if day < 1 or day > 31:
        return {"ok": False, "reason": "bad_day"}

    vm = vehicle_meta if isinstance(vehicle_meta, dict) else {}
    ft = str(vm.get("fuelType") or "mixed").lower()
    def_gas_p = _num_val(vm.get("gasPrice")) or 5200.0
    def_ben_p = _num_val(vm.get("benzinPrice")) or 11000.0

    merchant = str(chek_row.get("merchant") or chek_row.get("kkmName") or "").strip()[:80]
    items = chek_row.get("items") if isinstance(chek_row.get("items"), list) else []

    gas_in = 0.0
    gas_sum = 0.0
    ben_in = 0.0
    ben_sum = 0.0
    matched_any = False

    for it in items:
        if not isinstance(it, dict):
            continue
        nm = str(it.get("name") or "")
        qty = _num_val(it.get("qty"))
        sm = _num_val(it.get("sum"))
        is_g = bool(_GAZ_RE.search(nm))
        is_b = bool(_BEN_RE.search(nm))
        if not is_g and not is_b:
            continue
        matched_any = True
        if is_g and not is_b:
            if qty <= 0 and sm > 0 and def_gas_p > 0:
                qty = sm / def_gas_p
            gas_in += qty
            gas_sum += sm
        else:
            if qty <= 0 and sm > 0 and def_ben_p > 0:
                qty = sm / def_ben_p
            ben_in += qty
            ben_sum += sm

    if not matched_any:
        amt = _num_val(chek_row.get("amount"))
        if amt <= 0:
            return {"ok": False, "reason": "no_amount"}
        # Agar chek mahsulot nomi noaniq bo'lsa — shoxobcha nomi yoki mashina yoqilg'i turidan aniqlaymiz
        m_gaz = bool(_GAZ_RE.search(merchant))
        m_ben = bool(_BEN_RE.search(merchant))
        if m_gaz and not m_ben:
            kind = "gaz"
        elif m_ben and not m_gaz:
            kind = "benzin"
        elif ft == "gaz":
            kind = "gaz"
        elif ft in ("benzin", "dizel"):
            kind = "benzin"
        else:
            kind = "gaz"
        # Agar items da bitta yozuv bo'lib miqdori berilgan bo'lsa — o'shani olamiz
        raw_qty = _num_val(items[0].get("qty")) if len(items) == 1 and isinstance(items[0], dict) else 0.0
        if kind == "gaz":
            gas_in = raw_qty if raw_qty > 0 else (amt / def_gas_p if def_gas_p > 0 else 0.0)
            gas_sum = amt
        else:
            ben_in = raw_qty if raw_qty > 0 else (amt / def_ben_p if def_ben_p > 0 else 0.0)
            ben_sum = amt

    if gas_in <= 0 and ben_in <= 0:
        return {"ok": False, "reason": "zero_qty"}

    gas_price = round(gas_sum / gas_in) if (gas_in > 0 and gas_sum > 0) else 0
    ben_price = round(ben_sum / ben_in) if (ben_in > 0 and ben_sum > 0) else 0
    return {
        "ok": True,
        "month": month,
        "day": day,
        "station": merchant,
        "gasIn": round(gas_in, 4),
        "gasPrice": gas_price,
        "benzinIn": round(ben_in, 4),
        "benzinPrice": ben_price,
    }
