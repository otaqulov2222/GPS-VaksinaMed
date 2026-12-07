"""
Server-side Wialon GPS sync for today's fleet reports.
Runs in background so data updates without an open admin browser tab.
"""

import json
import math
import os
import re
import threading
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

TZ5 = timezone(timedelta(hours=5))

COORD_PLACE_RE = re.compile(r"^\s*-?\d+\.\d+\s*,\s*-?\d+\.\d+\s*$")

OFFICE_KEYWORDS = (
    "sklad", "склад", "офис", "ofis", "office", "omborxona", "ombo", "ombor",
    "база", "baza", "vaksina", "vaksinamed", "завод", "fabrika",
    "tashkent farma", "korxona", "bosh ofis", "yangi-sklad", "yangisklad",
)
# Davomat ofis geozonasi (attendance.DEFAULT_SETTINGS.office) — GPS to'xtash = muammo emas
DEFAULT_OFFICE_GEO = {
    "lat": 41.219119,
    "lng": 69.272688,
    "radius_m": 150.0,
    "label": "VaksinaMed ofis",
}
_OFFICE_GEO_CACHE = None
_OFFICE_GEO_TS = 0.0
OUTSIDE_MARKERS = (
    "kibray", "кибрай", "parkent", "паркент", "yangiyo", "янгийўл",
    "zangiota", "зангиота", "qibray", "chirchiq", "чирчиқ",
    "bo'ka", "бўка", "urtachirchiq",
)

# Kirill → lotin (JS uz-latin.js bilan bir xil mantiq)
_UZ_CYR_LAT = (
    ("ў", "o'"), ("қ", "q"), ("ғ", "g'"), ("ҳ", "h"),
    ("ш", "sh"), ("ч", "ch"), ("ң", "ng"),
    ("ё", "yo"), ("ю", "yu"), ("я", "ya"), ("ц", "ts"), ("щ", "sh"),
    ("ъ", ""), ("ь", ""),
    ("а", "a"), ("б", "b"), ("в", "v"), ("г", "g"), ("д", "d"),
    ("е", "e"), ("ж", "j"), ("з", "z"), ("и", "i"), ("й", "y"),
    ("к", "k"), ("л", "l"), ("м", "m"), ("н", "n"), ("о", "o"),
    ("п", "p"), ("р", "r"), ("с", "s"), ("т", "t"), ("у", "u"),
    ("ф", "f"), ("х", "x"), ("ы", "i"), ("э", "e"),
)


def uz_latin(s):
    t = str(s or "").lower()
    for a, b in _UZ_CYR_LAT:
        t = t.replace(a, b)
    return t


def norm_ph(s):
    """Dorixona/joy nomi uchun yagona kalit: kirill ≡ lotin ≡ rus."""
    t = uz_latin(s).lower()
    for ch in ("ʼ", "`", "´", "ʻ", "ʹ", "ʿ", "'"):
        t = t.replace(ch, "'")
    t = re.sub(r"o'\s*", "o", t)
    t = re.sub(r"g'\s*", "g", t)
    t = t.replace("sh", "\x01").replace("ch", "\x02")
    t = t.replace("h", "x")
    t = t.replace("\x01", "sh").replace("\x02", "ch")
    return re.sub(r"[^a-z0-9]+", "", t)


def pharmacy_key(s):
    """Shirin ≡ Shirin filial — filial/branch qo'shimchasi hisobga olinmaydi."""
    k = norm_ph(s)
    if not k:
        return ""
    for suf in ("filiali", "filial", "flial", "branch"):
        if k.endswith(suf) and len(k) > len(suf):
            return k[: -len(suf)]
    return k


_DIGITS_RE = re.compile(r"\d+")


def _name_fold(k):
    """Ташкент/Tashkent ≡ Toshkent — faqat solishtirish uchun (kalit saqlanmaydi)."""
    return k.replace("tash", "tosh") if k else k


def _pharm_name_score(pn, en):
    """
    Joy nomi ↔ dorixona. Soxta moslashmasin:
    - 'qora…' prefiks (4 harf) bilan Qorakamish/Qorasuv aralashmasin
    - QORA-SUV-2 SADAF ≡ Qora-suv Sadaf (raqam farqi OK)
    """
    if not pn or not en or len(pn) < 3 or len(en) < 3:
        return 0.0
    if pn == en:
        return 100.0
    pn, en = _name_fold(pn), _name_fold(en)
    if pn == en:
        return 98.0
    pn_digits = _DIGITS_RE.findall(pn)
    en_digits = _DIGITS_RE.findall(en)
    # Raqamlarni olib tashlab solishtirish (geozona -2 / SADAF)
    # DIQQAT: qorasuv2 ≡ qorasuv5 bo'lib ketmasin — faqat yetarli uzun kalit
    pn2 = _DIGITS_RE.sub("", pn)
    en2 = _DIGITS_RE.sub("", en)
    if pn2 and en2 and len(pn2) >= 10 and pn2 == en2:
        return 95.0
    if pn_digits and pn_digits == en_digits and pn2 and en2:
        # 1-гор ≡ Гор-1 (raqam o'rni boshqa)
        if pn2 == en2 and len(pn2) >= 3:
            return 90.0
        # Ташми-1 ≡ Tosh-1: bir xil raqam, qisqartma prefiks (≤2 harf farq)
        short, long_ = sorted((pn2, en2), key=len)
        if len(short) >= 4 and long_.startswith(short) and len(long_) - len(short) <= 2:
            return 75.0
    # Yunusobod-1 ≠ ЮНУСОБОД 18: ikkalasida raqam bor va farqli — boshqa dorixona
    if pn_digits and en_digits and pn_digits != en_digits:
        return 0.0
    if pn in en or en in pn:
        shorter = min(len(pn), len(en))
        longer = max(len(pn), len(en))
        ratio = shorter / longer
        # juda qisqa substring (masalan 'qorasuv' → barcha Qora-suv-*) — rad
        if shorter >= 8 and ratio >= 0.75:
            return ratio * 90.0
        return 0.0
    return 0.0


def compact_car(s):
    return re.sub(r"\s+", "", str(s or "").upper())


def plates_match(a, b):
    """01 849 SNA ↔ 849 SNA / 01849SNA — Wialon nomi qisqa bo'lsa ham topiladi."""
    ca, cb = compact_car(a), compact_car(b)
    if not ca or not cb:
        return False
    if ca == cb:
        return True
    short, long = (ca, cb) if len(ca) <= len(cb) else (cb, ca)
    if len(short) < 5:
        return False
    return long.endswith(short) and bool(re.search(r"\d{3}[A-Z]{2,3}$", short))


_RETIRED_CACHE = {"mtime": None, "set": frozenset()}


def retired_plates(base_dir=None):
    """fleet-data.js FLEET_RETIRED — parkda yo'q raqamlar (meta/GPS da qolgan bo'lsa ham)."""
    path = os.path.join(base_dir or os.path.dirname(os.path.abspath(__file__)), "fleet-data.js")
    try:
        mt = os.path.getmtime(path)
    except OSError:
        return frozenset()
    if _RETIRED_CACHE["mtime"] != mt:
        try:
            text = open(path, encoding="utf-8").read()
        except OSError:
            return _RETIRED_CACHE["set"]
        m = re.search(r"FLEET_RETIRED\s*=\s*\[([^\]]*)\]", text)
        items = re.findall(r"'([^']+)'", m.group(1)) if m else []
        _RETIRED_CACHE["set"] = frozenset(compact_car(x) for x in items)
        _RETIRED_CACHE["mtime"] = mt
    return _RETIRED_CACHE["set"]


def load_fleet_drivers(base_dir):
    path = os.path.join(base_dir, "fleet-data.js")
    if not os.path.isfile(path):
        return []
    text = open(path, encoding="utf-8").read()
    drivers = []
    for block in re.finditer(r"\{[^{}]+\}", text.split("FLEET_DRIVERS = [", 1)[-1].split("];", 1)[0]):
        b = block.group(0)
        car_m = re.search(r"car:\s*'([^']+)'", b)
        if not car_m:
            continue
        def pick(key):
            m = re.search(rf"{key}:\s*'([^']*)'", b)
            return m.group(1) if m else ""
        drivers.append({
            "car": car_m.group(1),
            "fullName": pick("fullName") or car_m.group(1),
            "shortName": pick("shortName") or car_m.group(1),
            "routes": pick("routes") or "—",
            "pharmacies": pick("pharmacies") or "",
            "color": pick("color") or "#3498db",
            "fuelType": pick("fuelType") or "mixed",
            "kind": (pick("kind") or "truck").lower(),
        })
    return drivers


def overlay_fuel_driver_names(office, drivers):
    try:
        from person_names import is_patronymic_token, normalize_person_name, short_from_person_name
    except Exception:
        is_patronymic_token = None
        normalize_person_name = None
        short_from_person_name = None

    def _fix_name_short(raw_name, raw_short=""):
        name = str(raw_name or "").strip()
        short = str(raw_short or "").strip()
        if normalize_person_name:
            name = normalize_person_name(name) or name
        looks_plate = bool(re.match(r"^\d{2}\b", name))
        if short_from_person_name and (
            (not looks_plate)
            or (not short)
            or (is_patronymic_token and is_patronymic_token(short))
        ):
            short = short_from_person_name(name)
        if not short:
            parts = [p for p in name.split() if p]
            short = parts[0] if parts else name
        return name, short

    try:
        vehicles = (office.fuel_meta() or {}).get("vehicles") or {}
    except Exception:
        vehicles = {}
    out = list(drivers or [])
    if not isinstance(vehicles, dict) or not vehicles:
        return out
    seen = {compact_car(d.get("car")) for d in out if isinstance(d, dict)}
    for d in out:
        if not isinstance(d, dict):
            continue
        rec = None
        want = compact_car(d.get("car"))
        for k, v in vehicles.items():
            if compact_car(k) == want and isinstance(v, dict):
                rec = v
                break
        if not rec or not str(rec.get("name") or "").strip():
            continue
        name, short = _fix_name_short(rec.get("name"), rec.get("short"))
        d["fullName"] = name
        d["shortName"] = short
        d["name"] = name
    retired = retired_plates()
    for plate, rec in vehicles.items():
        if not isinstance(rec, dict) or rec.get("hidden"):
            continue
        want = compact_car(plate)
        if want in seen or want in retired:
            continue
        name, short = _fix_name_short(
            rec.get("name") or str(plate).strip(),
            rec.get("short"),
        )
        out.append({
            "car": str(plate).strip(),
            "fullName": name,
            "shortName": short,
            "routes": "—",
            "pharmacies": "",
            "color": "#7f8c8d",
            "brand": str(rec.get("brand") or ""),
            "fuelType": str(rec.get("fuelType") or "mixed"),
            "kind": str(rec.get("kind") or "truck").lower() or "truck",
        })
        seen.add(want)
    return out


def find_driver_by_car(drivers, car_raw):
    compact = compact_car(re.sub(r"[^0-9A-Za-zА-Яа-яЎўҚқҲҳ]", "", str(car_raw or "")))
    if not compact:
        return None
    for d in drivers:
        if compact_car(d["car"]) == compact:
            return d
    hits = [d for d in drivers if compact.startswith(compact_car(d["car"])) or compact_car(d["car"]).startswith(compact)]
    if len(hits) == 1:
        return hits[0]
    hits = [d for d in drivers if plates_match(d.get("car"), compact)]
    if len(hits) == 1:
        return hits[0]
    m = re.match(r"^(\d{5})", compact)
    if m:
        pref = m.group(1)
        hits = [d for d in drivers if compact_car(d["car"]).startswith(pref)]
        if len(hits) == 1:
            return hits[0]
    return None


def day_bounds_tashkent(date_str):
    y, m, d = map(int, date_str.split("-"))
    start = datetime(y, m, d, 0, 0, 0, tzinfo=TZ5)
    end = datetime(y, m, d, 23, 59, 59, tzinfo=TZ5)
    return int(start.timestamp()), int(end.timestamp())


def today_tashkent():
    return datetime.now(TZ5).strftime("%Y-%m-%d")


def yesterday_tashkent():
    return (datetime.now(TZ5) - timedelta(days=1)).strftime("%Y-%m-%d")


def parse_dur_sec(s):
    s = str(s or "").strip()
    if not s:
        return 0
    parts = s.split(":")
    try:
        if len(parts) == 3:
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + int(float(parts[2]))
        if len(parts) == 2:
            return int(parts[0]) * 60 + int(float(parts[1]))
    except (TypeError, ValueError):
        pass
    return 0


def normalize_clock(s):
    """HH:MM:SS — bir xil format."""
    m = re.search(r"(\d{1,2}):(\d{2})(?::(\d{2}))?", str(s or "").strip())
    if not m:
        return str(s or "").strip()
    h = min(23, int(m.group(1)))
    mi = min(59, int(m.group(2)))
    sec = min(59, int(m.group(3) or 0))
    return "%02d:%02d:%02d" % (h, mi, sec)


# To'xtash inTime/outTime qaysi zonada saqlangani (yozuvdagi "clockTz").
# Belgisiz eski yozuvlar Wialon hisobot matnidan olingan — UTC.
CLOCK_TZ = 5


def shift_clock(s, hours=CLOCK_TZ):
    """HH:MM[:SS] ni soatga surish (24 soat aylanadi); vaqt bo'lmasa o'zgarmaydi."""
    raw = str(s or "").strip()
    m = re.fullmatch(r"(\d{1,2}):(\d{2})(?::(\d{2}))?", raw)
    if not m:
        return s
    sec = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3) or 0)
    sec = (sec + int(hours) * 3600) % 86400
    return "%02d:%02d:%02d" % (sec // 3600, (sec % 3600) // 60, sec % 60)


def upgrade_record_clock(rec):
    """Eski (UTC) yozuvni Toshkent soatiga o'tkazish. O'zgargan bo'lsa True."""
    if not isinstance(rec, dict) or rec.get("clockTz") == CLOCK_TZ:
        return False
    for st in rec.get("stops") or []:
        if isinstance(st, dict):
            for k in ("inTime", "outTime"):
                if st.get(k):
                    st[k] = shift_clock(st[k])
    rec["clockTz"] = CLOCK_TZ
    return True


def upgrade_review_key(key):
    """vmStopKey: date|car|HH:MM:SS|lat|lng|place — vaqt qismini Toshkentga surish."""
    parts = str(key).split("|")
    if len(parts) < 6:
        return key
    parts[2] = shift_clock(parts[2])
    return "|".join(parts)


def duration_sec_from_inout(in_t, out_t):
    if not in_t or not out_t:
        return 0
    a, b = parse_dur_sec(in_t), parse_dur_sec(out_t)
    if b >= a:
        return b - a
    return b + 86400 - a


def format_dur_sec(sec):
    sec = max(0, int(round(sec or 0)))
    h = sec // 3600
    m = (sec % 3600) // 60
    s = sec % 60
    return "%d:%02d:%02d" % (h, m, s)


def sort_stops_chronological(stops):
    """GPS (Wialon) tartibini saqlash — soat bo'yicha qayta sort qilmaslik."""
    return list(stops or [])

def haversine_m(lat1, lng1, lat2, lng2):
    r = 6371000
    to_r = math.pi / 180
    d_lat = (lat2 - lat1) * to_r
    d_lng = (lng2 - lng1) * to_r
    a = math.sin(d_lat / 2) ** 2 + math.cos(lat1 * to_r) * math.cos(lat2 * to_r) * math.sin(d_lng / 2) ** 2
    return 2 * r * math.asin(min(1, math.sqrt(a)))


def get_office_geofence(force: bool = False) -> dict:
    """Davomat ofis zonasi — barcha haydovchilar uchun bitta geofence.

    Radius: sozlama + 50 m GPS jitter (min 120, max 400).
    """
    global _OFFICE_GEO_CACHE, _OFFICE_GEO_TS
    now = datetime.now(tz=TZ5).timestamp()
    if not force and _OFFICE_GEO_CACHE is not None and (now - _OFFICE_GEO_TS) < 60:
        return dict(_OFFICE_GEO_CACHE)

    geo = dict(DEFAULT_OFFICE_GEO)
    raw_office = None
    try:
        from attendance import DEFAULT_SETTINGS

        raw_office = dict((DEFAULT_SETTINGS.get("office") or {}))
    except Exception:
        raw_office = None

    # Live sozlama: data/kv/attendance__settings.json
    try:
        base = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "kv")
        path = os.path.join(base, "attendance__settings.json")
        if os.path.isfile(path):
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and isinstance(data.get("office"), dict):
                raw_office = dict(raw_office or {})
                raw_office.update(data["office"])
    except Exception:
        pass

    if isinstance(raw_office, dict):
        try:
            lat = float(raw_office.get("lat"))
            lng = float(raw_office.get("lng"))
            r = float(raw_office.get("radius_m") or 100)
            if -90 <= lat <= 90 and -180 <= lng <= 180:
                geo["lat"] = lat
                geo["lng"] = lng
                # GPS treker biroz tashqarida qolishi mumkin — buffer
                geo["radius_m"] = max(120.0, min(400.0, r + 50.0))
            if raw_office.get("label"):
                geo["label"] = str(raw_office.get("label"))[:80]
        except (TypeError, ValueError):
            pass

    _OFFICE_GEO_CACHE = dict(geo)
    _OFFICE_GEO_TS = now
    return dict(geo)


def point_in_office(lat, lng) -> bool:
    """Ofis geozonasida to'xtash — muammo emas, balga ta'sir qilmaydi."""
    try:
        y = float(lat or 0)
        x = float(lng or 0)
    except (TypeError, ValueError):
        return False
    if not y or not x:
        return False
    if not valid_uz_coord(y, x):
        return False
    geo = get_office_geofence()
    try:
        olat = float(geo["lat"])
        olng = float(geo["lng"])
        radius = float(geo.get("radius_m") or 150)
    except (TypeError, ValueError, KeyError):
        return False
    return haversine_m(y, x, olat, olng) <= radius


def is_office(place):
    p = norm_ph(place)
    return any(k in p for k in OFFICE_KEYWORDS)


def stop_is_office(place, lat=None, lng=None) -> bool:
    """Nom yoki geozona — ofis/sklad to'xtashi."""
    if is_office(place):
        return True
    return point_in_office(lat, lng)


class WialonClient:
    def __init__(self, host, token="", user="", password="", timeout=45):
        self.host = (host or "http://bms1.gpsavto.uz").rstrip("/")
        self.token = token or ""
        self.user = user or ""
        self.password = password or ""
        self.sid = None
        self._tpl = None
        self.timeout = int(timeout) or 45

    def _call(self, svc, params):
        params_str = urllib.parse.quote(json.dumps(params, separators=(",", ":")))
        sid_q = f"&sid={self.sid}" if self.sid else ""
        url = f"{self.host}/wialon/ajax.html?svc={svc}&params={params_str}{sid_q}"
        req = urllib.request.Request(url, headers={"User-Agent": "VaksinaMed/1.0"})
        with urllib.request.urlopen(req, timeout=self.timeout) as resp:
            data = json.loads(resp.read().decode("utf-8", "replace"))
        if isinstance(data, dict) and data.get("error"):
            raise RuntimeError(f"Wialon #{data.get('error')}")
        return data

    def clone_session(self):
        """Parallel worker uchun ALOHIDA sid.
        Bitta sid da report/exec_report poyga qilsa km chalkashadi (23.66 va h.k.).
        """
        c = WialonClient(
            self.host,
            token=self.token,
            user=self.user,
            password=self.password,
            timeout=self.timeout,
        )
        c.login()
        c._tpl = self._tpl
        return c

    def login(self):
        self.token = re.sub(r"\s+", "", str(self.token or "")).strip()
        self.user = str(self.user or "").strip()
        self.password = str(self.password or "").strip()
        last = None
        if self.user and self.password:
            try:
                r = self._call("core/login", {"user": self.user, "password": self.password})
                self.sid = r.get("eid")
                if self.sid:
                    return True
            except Exception as e:
                last = e
        if self.token:
            r = self._call("token/login", {"token": self.token})
            self.sid = r.get("eid")
            if self.sid:
                return True
        if last:
            raise last
        raise RuntimeError("Wialon login failed")

    def get_units(self):
        r = self._call(
            "core/search_items",
            {
                "spec": {
                    "itemsType": "avl_unit",
                    "propName": "sys_name",
                    "propValueMask": "*",
                    "sortType": "sys_name",
                },
                "force": 1,
                "flags": 1,
                "from": 0,
                "to": 0,
            },
        )
        return r.get("items") or []

    def get_units_live(self):
        """Monitoring: unit + oxirgi pozitsiya."""
        r = self._call(
            "core/search_items",
            {
                "spec": {
                    "itemsType": "avl_unit",
                    "propName": "sys_name",
                    "propValueMask": "*",
                    "sortType": "sys_name",
                },
                "force": 1,
                "flags": 1 | 1024 | 4096,
                "from": 0,
                "to": 0,
            },
        )
        out = []
        for item in r.get("items") or []:
            if not isinstance(item, dict):
                continue
            pos_raw = item.get("pos") if isinstance(item.get("pos"), dict) else None
            pos = None
            if pos_raw:
                try:
                    lat = float(pos_raw.get("y") or 0)
                    lng = float(pos_raw.get("x") or 0)
                    speed = float(pos_raw.get("s") or 0)
                    ts = int(pos_raw.get("t") or 0)
                except (TypeError, ValueError):
                    lat = lng = speed = 0.0
                    ts = 0
                if lat or lng:
                    try:
                        course = float(pos_raw.get("c") or 0)
                    except (TypeError, ValueError):
                        course = 0.0
                    pos = {
                        "lat": lat,
                        "lng": lng,
                        "speed": speed,
                        "time": ts,
                        "course": course,
                    }
            name = str(item.get("nm") or "")
            out.append({
                "id": item.get("id"),
                "name": name,
                "carNumber": compact_car(name),
                "pos": pos,
            })
        return out

    def get_geofences(self):
        """Boomerang/Wialon geozonalari (yashil doiralar): nom, markaz, radius.
        Faqat katalog — mashina biriktirishni o'zgartirmaydi.
        """
        import math

        r = self._call(
            "core/search_items",
            {
                "spec": {
                    "itemsType": "avl_resource",
                    "propName": "sys_name",
                    "propValueMask": "*",
                    "sortType": "sys_name",
                },
                "force": 1,
                # 1 = base, 4096 = zones library (zl)
                "flags": 1 | 4096,
                "from": 0,
                "to": 0,
            },
        )
        out = []
        seen = set()
        for res in r.get("items") or []:
            if not isinstance(res, dict):
                continue
            rid = res.get("id")
            zl = res.get("zl")
            if not isinstance(zl, dict):
                continue
            for zid, z in zl.items():
                if not isinstance(z, dict):
                    continue
                name = str(z.get("n") or "").strip()
                if not name or len(name) < 2:
                    continue
                b = z.get("b") if isinstance(z.get("b"), dict) else {}
                try:
                    lat = float(b.get("cen_y") or 0)
                    lng = float(b.get("cen_x") or 0)
                except (TypeError, ValueError):
                    lat = lng = 0.0
                if abs(lat) < 0.1 or abs(lng) < 0.1:
                    try:
                        lat = (
                            float(b.get("min_y") or 0) + float(b.get("max_y") or 0)
                        ) / 2.0
                        lng = (
                            float(b.get("min_x") or 0) + float(b.get("max_x") or 0)
                        ) / 2.0
                    except (TypeError, ValueError):
                        continue
                if abs(lat) < 0.1 or abs(lng) < 0.1:
                    continue
                try:
                    ztype = int(z.get("t") or 0)
                except (TypeError, ValueError):
                    ztype = 0
                try:
                    w = float(z.get("w") or 0)
                except (TypeError, ValueError):
                    w = 0.0
                radius_m = None
                # t=3 — doira; w metrda radius
                if w >= 20 and (ztype == 3 or w <= 2000):
                    radius_m = int(round(w))
                if not radius_m:
                    try:
                        dlat = abs(float(b.get("max_y") or 0) - float(b.get("min_y") or 0))
                        dlng = abs(float(b.get("max_x") or 0) - float(b.get("min_x") or 0))
                        m_lat = dlat * 111320.0 / 2.0
                        m_lng = (
                            dlng
                            * 111320.0
                            * max(0.2, abs(math.cos(math.radians(lat))))
                            / 2.0
                        )
                        est = max(m_lat, m_lng)
                        if est >= 20:
                            radius_m = int(round(est))
                    except (TypeError, ValueError):
                        radius_m = None
                if not radius_m:
                    radius_m = 120
                radius_m = max(40, min(500, int(radius_m)))
                key = name.lower()
                if key in seen:
                    continue
                seen.add(key)
                out.append(
                    {
                        "id": "wz_%s_%s" % (rid, zid),
                        "name": name[:80],
                        "lat": round(lat, 6),
                        "lng": round(lng, 6),
                        "radiusM": radius_m,
                        "type": ztype,
                        "resourceId": rid,
                        "zoneId": str(zid),
                    }
                )
        out.sort(key=lambda x: x["name"].lower())
        return out

    def resolve_templates(self):
        if self._tpl:
            return self._tpl
        r = self._call(
            "core/search_items",
            {
                "spec": {
                    "itemsType": "avl_resource",
                    "propName": "sys_name",
                    "propValueMask": "*",
                    "sortType": "sys_name",
                },
                "force": 1,
                "flags": 8193,
                "from": 0,
                "to": 0,
            },
        )
        resources = r.get("items") or []
        trip = chrono = any_tpl = None
        trip_score = -1
        for res in resources:
            rep = res.get("rep") or {}
            for tid, tdata in rep.items():
                name = str((tdata or {}).get("n") or "").lower()
                pair = (res["id"], tid)
                if not any_tpl:
                    any_tpl = pair
                # Eng aniq: «Отчёт по поездкам»
                score = -1
                if "хронолог" in name or "xronologiya" in name or "chronolog" in name:
                    if not chrono:
                        chrono = pair
                    continue
                if "по поездкам" in name or "отчёт по поезд" in name or "отчет по поезд" in name:
                    score = 10
                elif "поездк" in name or "trip" in name:
                    score = 5
                if score > trip_score:
                    trip_score = score
                    trip = pair
        if not any_tpl:
            raise RuntimeError("Wialon report template topilmadi")
        self._tpl = {"trip": trip, "chrono": chrono, "any": any_tpl}
        return self._tpl

    def resolve_template(self):
        t = self.resolve_templates()
        return t.get("chrono") or t.get("trip") or t.get("any")

    @staticmethod
    def km_from_trip_distances(distances):
        """
        unit/get_trips distance: Wialon odatda METR.
        Kunlik jami 1..800 km oralig'iga moslab aniqlaymiz.
        """
        vals = [float(d) for d in (distances or []) if d and float(d) > 0]
        if not vals:
            return 0.0
        raw_sum = sum(vals)
        as_m = raw_sum / 1000.0
        as_km = raw_sum
        med = sorted(vals)[len(vals) // 2]
        # Segment katta bo'lsa yoki jami 5k+ — metr
        if med >= 400.0 or raw_sum >= 5000.0:
            return round(as_m + 1e-12, 2)
        if 1.0 <= as_km <= 800.0 and as_m < 1.0:
            return round(as_km + 1e-12, 2)
        if 1.0 <= as_m <= 800.0:
            return round(as_m + 1e-12, 2)
        if 1.0 <= as_km <= 800.0:
            return round(as_km + 1e-12, 2)
        return round((as_m if as_m >= 1.0 else as_km) + 1e-12, 2)

    @staticmethod
    def resolve_official_km(trip, live):
        """
        Boomerang trip-km: «Пробег в поездках» / trips / get_trips.
        Kun davomida km FAQAT o'sadi — trip-manbalaridan ENG TO'LIQini olamiz
        (orqada qolib ketmasin). Generic «Пробег»/counter emas.
        """
        trip = trip if isinstance(trip, dict) else {}
        live = live if isinstance(live, dict) else {}
        candidates = []

        def add(km, src, rank):
            try:
                v = float(km or 0)
            except (TypeError, ValueError):
                return
            if v > 0:
                candidates.append((v, str(src or "trip"), int(rank)))

        t_src = str(trip.get("_kmSrc") or "")
        if trip.get("probeg"):
            if t_src == "trip_stats":
                add(trip.get("probeg"), "trip_stats", 3)
            elif t_src == "trips":
                add(trip.get("probeg"), "trips", 2)
            else:
                add(trip.get("probeg"), t_src or "trip_report", 2)
        if live.get("probeg"):
            add(live.get("probeg"), "get_trips", 2)

        if not candidates:
            return 0.0, ""
        best_km = max(c[0] for c in candidates)
        # Bir xil km bo'lsa — eng ishonchli manba (trip_stats)
        tied = [c for c in candidates if abs(c[0] - best_km) < 0.05]
        tied.sort(key=lambda c: c[2], reverse=True)
        return round(best_km + 1e-12, 2), tied[0][1]

    @staticmethod
    def km_from_wialon(num, label="", value_text=""):
        """Boomerang qiymatini o'zgartirmasdan km ga o'tkazish (metr bo'lsa /1000)."""
        try:
            n = float(num)
        except (TypeError, ValueError):
            return 0.0
        if n <= 0:
            return 0.0
        blob = ("%s %s" % (label, value_text)).lower()
        is_m = bool(re.search(r"метр|(?<![kк])m\b|(?<![kк])м\b", blob))
        is_km = "км" in blob or "km" in blob
        if is_m and not is_km:
            n = n / 1000.0
        elif n >= 10000:
            n = n / 1000.0
        return round(n + 1e-12, 2)

    @staticmethod
    def mileage_pref(label):
        k = str(label or "").lower()
        if "время" in k or "duration" in k or "скорост" in k or "speed" in k:
            return -1
        if "пробег" not in k and "mileage" not in k and "masofa" not in k and "км" not in k and "km" not in k:
            return -1
        # Boomerang: «Mileage in trips» / «Пробег в поездках»
        if (
            "поездк" in k
            or "in trips" in k
            or "в поезд" in k
            or "по поезд" in k
            or ("mileage" in k and "trip" in k)
        ):
            return 3
        if "всег" in k or "total" in k or "счетчик" in k or "counter" in k:
            return 1
        return 2

    @staticmethod
    def cell_text(v):
        if v is None:
            return ""
        if isinstance(v, dict):
            return str(v.get("t") or v.get("v") or "")
        return str(v)

    @staticmethod
    def cell_clock(v):
        """Hisobot vaqti: matn API sessiyada UTC keladi — epoch ("v") dan Toshkent soati."""
        if isinstance(v, dict):
            try:
                ts = int(v.get("v") or 0)
            except (TypeError, ValueError):
                ts = 0
            if ts > 1000000000:
                return datetime.fromtimestamp(ts, TZ5).strftime("%H:%M:%S")
        m = re.search(r"\d{1,2}:\d{2}(?::\d{2})?", WialonClient.cell_text(v))
        return normalize_clock(m.group(0)) if m else ""

    @staticmethod
    def cell_num(v):
        m = re.search(r"-?\d+(?:\.\d+)?", str(WialonClient.cell_text(v)).replace(",", "."))
        return float(m.group(0)) if m else 0.0

    @staticmethod
    def cell_coord(v):
        if isinstance(v, dict):
            if "y" in v and "x" in v:
                return float(v.get("y") or 0), float(v.get("x") or 0)
            if "lat" in v and "lon" in v:
                return float(v.get("lat") or 0), float(v.get("lon") or 0)
        return 0.0, 0.0

    def fetch_rows(self, table_index, row_count):
        if not row_count:
            return []
        out = []
        chunk = 200
        for start in range(0, row_count, chunk):
            end = min(row_count - 1, start + chunk - 1)
            rows = self._call("report/get_result_rows", {"tableIndex": table_index, "indexFrom": start, "indexTo": end})
            if isinstance(rows, list):
                out.extend(rows)
        return out

    def get_chronology(self, unit_id, date_str):
        """
        To'xtashlar — chronologiya.
        Km/tezlik/poezdka — avval «Отчёт по поездкам», bo'sh qolsa get_trips.
        """
        stats = {
            "probeg": 0,
            "maxSpeed": 0,
            "avgSpeed": 0,
            "poezdok": 0,
            "stoyanok": 0,
            "gas": 0,
            "benzin": 0,
            "motoChas": "—",
            "totalStop": "—",
        }
        stops = []

        # === 1) METRIKA BIRINCHI (Boomerang «Отчёт по поездкам») ===
        # Vaqt chegarasida chron uzoq bo'lsa ham km to'g'ri qolishi uchun.
        trip_stats = self.fetch_trip_report_stats(unit_id, date_str)
        if not trip_stats:
            trip_stats = self.fetch_trip_report_stats(unit_id, date_str)
        if trip_stats:
            for key in ("probeg", "maxSpeed", "avgSpeed", "poezdok", "gas", "benzin"):
                val = trip_stats.get(key)
                if val not in (None, 0, "", "—"):
                    stats[key] = val
            for key in ("motoChas", "totalStop"):
                val = trip_stats.get(key)
                if val not in (None, "", "—"):
                    stats[key] = val
            if stats.get("probeg"):
                stats["_kmSrc"] = trip_stats.get("_kmSrc") or "trip_report"

        trip_live = self.fetch_unit_trips_stats(unit_id, date_str)
        official_km, official_src = self.resolve_official_km(trip_stats, trip_live)
        if official_km > 0:
            stats["probeg"] = official_km
            stats["_kmSrc"] = official_src
        if trip_live:
            if trip_live.get("maxSpeed") and float(trip_live["maxSpeed"]) > float(stats.get("maxSpeed") or 0):
                stats["maxSpeed"] = float(trip_live["maxSpeed"])
            if trip_live.get("avgSpeed") and not stats.get("avgSpeed"):
                stats["avgSpeed"] = trip_live["avgSpeed"]
            if trip_live.get("poezdok") and int(trip_live["poezdok"]) > int(stats.get("poezdok") or 0):
                stats["poezdok"] = int(trip_live["poezdok"])

        # === 2) CHRONOLOGIYA — faqat to'xtashlar ===
        resource_id, template_id = self.resolve_template()
        t_from, t_to = day_bounds_tashkent(date_str)
        exec_resp = self._call(
            "report/exec_report",
            {
                "reportResourceId": resource_id,
                "reportTemplateId": template_id,
                "reportTemplate": None,
                "reportObjectId": unit_id,
                "reportObjectSecId": 0,
                "interval": {"from": t_from, "to": t_to, "flags": 0},
            },
        )
        rr = (exec_resp or {}).get("reportResult") or {}
        # Chron stats OLINMAYDI — metrikalarni buzmaslik uchun ignore
        _chrono_stats_ignored = {}
        self.apply_report_stats(rr.get("stats") or [], _chrono_stats_ignored)

        tables = rr.get("tables") or []
        loaded = []
        for i, tbl in enumerate(tables):
            name = (str(tbl.get("name") or "") + " " + str(tbl.get("label") or "")).lower()
            # Faqat chron/stay qatorlari — trip jadvalini tortmaslik (tezlik)
            need_rows = (
                "хронолог" in name
                or "chron" in name
                or tbl.get("name") == "unit_chronology"
                or "стоян" in name
                or "parking" in name
                or "stay" in name
                or tbl.get("name") == "unit_stays"
            )
            rows = self.fetch_rows(i, int(tbl.get("rows") or 0)) if need_rows else []
            loaded.append({"name": name, "tbl": tbl, "rows": rows})

        def parse_chrono_row(r):
            c = r.get("c") or []
            type_raw = self.cell_text(c[1] if len(c) > 1 else c[0]).lower()
            is_stop = bool(re.search(r"park|стоян|stop|останов|stay", type_raw))
            start_cell = c[2] if len(c) > 2 else None
            loc_cell = c[3] if len(c) > 3 else None
            end_cell = c[4] if len(c) > 4 else None
            lat, lng = self.cell_coord(loc_cell or start_cell)
            place = self.cell_text(loc_cell) or self.cell_text(c[5] if len(c) > 5 else "") or "Noma'lum manzil"
            if is_coord_place(place) and (lat or lng):
                place = "%.5f, %.5f" % (lat, lng)
            dur = self.cell_text(c[6] if len(c) > 6 else c[5] if len(c) > 5 else "")
            return {
                "is_stop": is_stop,
                "place": place,
                "inTime": self.cell_clock(start_cell),
                "outTime": self.cell_clock(end_cell),
                "duration": dur,
                "lat": lat,
                "lng": lng,
            }

        def parse_stays_block(block):
            headers = [self.cell_text(h).lower() for h in (block["tbl"].get("header") or [])]
            def col(*keys):
                for i, h in enumerate(headers):
                    if any(k in h for k in keys):
                        return i
                return -1
            i_begin = col("начал", "begin", "start", "kirish", "from")
            i_end = col("окончан", "конец", "end", "finish", "chiqish", "to")
            i_dur = col("длитель", "продолж", "duration", "davom")
            i_loc = col("местополож", "location", "адрес", "address", "joy", "манзил")
            out = []
            for r in block["rows"]:
                c = r.get("c") or []
                def cell(i, fallback=None):
                    if i is not None and i >= 0 and i < len(c):
                        return c[i]
                    return fallback
                begin = cell(i_begin, c[0] if c else None)
                end = cell(i_end, c[1] if len(c) > 1 else None)
                dur_c = cell(i_dur, c[2] if len(c) > 2 else None)
                loc = cell(i_loc, c[3] if len(c) > 3 else (c[2] if len(c) > 2 else None))
                lat, lng = self.cell_coord(loc)
                if not lat and not lng:
                    for cell_v in c:
                        y, x = self.cell_coord(cell_v)
                        if y or x:
                            lat, lng = y, x
                            if not self.cell_text(loc):
                                loc = cell_v
                            break
                place = self.cell_text(loc) or "Noma'lum manzil"
                if is_coord_place(place) and (lat or lng):
                    place = "%.5f, %.5f" % (lat, lng)
                out.append({
                    "place": place,
                    "inTime": self.cell_clock(begin),
                    "outTime": self.cell_clock(end),
                    "duration": self.cell_text(dur_c),
                    "lat": lat,
                    "lng": lng,
                })
            return out

        for block in loaded:
            if "chron" in block["name"] or "хронолог" in block["name"] or block["tbl"].get("name") == "unit_chronology":
                for r in block["rows"]:
                    p = parse_chrono_row(r)
                    if p["is_stop"]:
                        stops.append({k: v for k, v in p.items() if k != "is_stop"})

        if not stops:
            for block in loaded:
                tname = str(block["tbl"].get("name") or "")
                if tname == "unit_stays" or "стоян" in block["name"] or "parking" in block["name"] or "stay" in block["name"]:
                    stops.extend(parse_stays_block(block))

        if stops:
            stats["stoyanok"] = len(stops)
        elif not stats.get("stoyanok"):
            stats["stoyanok"] = 0

        try:
            self._call("report/cleanup_result", {})
        except Exception:
            pass

        self.cleanup_stats(stats)
        points = self.fetch_track_points(unit_id, date_str)
        return {"stats": stats, "stops": stops, "points": points}

    def fetch_track_points(self, unit_id, date_str, max_pts=500):
        """GPS xabarlaridan marshrut: [lat,lng,unix_t,speed_kmh] — Boomerang uslubi."""
        try:
            t_from, t_to = day_bounds_tashkent(date_str)
            resp = self._call(
                "messages/load_interval",
                {
                    "itemId": unit_id,
                    "timeFrom": t_from,
                    "timeTo": t_to,
                    "flags": 1,
                    "flagsMask": 65281,
                    "loadCount": 12000,
                },
            )
        except Exception:
            return []
        msgs = (resp or {}).get("messages") or []
        raw = []
        for m in msgs:
            if not isinstance(m, dict):
                continue
            pos = m.get("pos") or {}
            try:
                lat = float(pos.get("y") or 0)
                lng = float(pos.get("x") or 0)
            except (TypeError, ValueError):
                continue
            if lat < 37 or lat > 46 or lng < 55 or lng > 74:
                continue
            try:
                spd = float(pos.get("s") or 0)
            except (TypeError, ValueError):
                spd = 0.0
            raw.append((lat, lng, int(m.get("t") or 0), max(0.0, spd)))
        if not raw:
            return []

        def hav_m(a, b):
            r = 6371000.0
            d_lat = (b[0] - a[0]) * math.pi / 180.0
            d_lng = (b[1] - a[1]) * math.pi / 180.0
            s = math.sin(d_lat / 2) ** 2 + math.cos(a[0] * math.pi / 180.0) * math.cos(b[0] * math.pi / 180.0) * math.sin(d_lng / 2) ** 2
            return 2 * r * math.asin(min(1.0, math.sqrt(s)))

        thinned = []
        last = None
        for i, p in enumerate(raw):
            is_end = i == 0 or i == len(raw) - 1
            # Boomerangga yaqinroq: ~25 m yoki ~45 s
            if last is None or is_end or hav_m(last, p) >= 25 or (p[2] - last[2]) >= 45:
                thinned.append(p)
                last = p
        out = thinned
        limit = max(40, min(900, int(max_pts or 500)))
        if len(out) > limit:
            step = max(1, int(math.ceil(len(out) / float(limit))))
            reduced = out[::step]
            if reduced[-1] != out[-1]:
                reduced.append(out[-1])
            out = reduced
        # [lat, lng, unix_t, speed_kmh] — eski [lat,lng] ham o'qiladi
        return [
            [
                round(p[0], 5),
                round(p[1], 5),
                int(p[2] or 0),
                round(float(p[3] or 0) + 1e-12, 1),
            ]
            for p in out
        ]

    @staticmethod
    def cleanup_stats(stats):
        if not isinstance(stats, dict):
            return
        src = stats.pop("_kmSrc", None)
        if src:
            stats["metricsSource"] = src
        for key in ("probeg", "maxSpeed", "avgSpeed"):
            if key in stats:
                try:
                    stats[key] = round(float(stats[key] or 0) + 1e-12, 2)
                except (TypeError, ValueError):
                    pass

    def fetch_unit_trips_stats(self, unit_id, date_str):
        """
        Wialon unit/get_trips → Boomerang «Отчёт по поездкам» asosiy raqamlari.
        distance odatda METR; ba'zi akkauntlarda km bo'lishi mumkin.
        """
        t_from, t_to = day_bounds_tashkent(date_str)
        try:
            raw = self._call(
                "unit/get_trips",
                {"itemId": unit_id, "timeFrom": t_from, "timeTo": t_to},
            )
        except Exception:
            return None
        if isinstance(raw, dict):
            lst = raw.get("trips") or []
        elif isinstance(raw, list):
            lst = raw
        else:
            lst = []
        if not lst:
            return None
        distances = []
        max_speed = 0.0
        avg_acc = 0.0
        avg_n = 0
        for tr in lst:
            if not isinstance(tr, dict):
                continue
            d = tr.get("distance")
            if d is None:
                d = tr.get("mileage")
            try:
                d = float(d)
            except (TypeError, ValueError):
                d = 0.0
            if d > 0:
                distances.append(d)
            try:
                ms = float(tr.get("max_speed") or tr.get("maxSpeed") or 0)
            except (TypeError, ValueError):
                ms = 0.0
            if ms > max_speed:
                max_speed = ms
            try:
                aspd = float(tr.get("avg_speed") or tr.get("avgSpeed") or 0)
            except (TypeError, ValueError):
                aspd = 0.0
            if aspd > 0:
                avg_acc += aspd
                avg_n += 1
        km = 0.0
        if distances:
            km = self.km_from_trip_distances(distances)
        out = {
            "probeg": round(km + 1e-12, 2) if km > 0 else 0.0,
            "maxSpeed": round(max_speed + 1e-12, 1) if max_speed > 0 else 0.0,
            "avgSpeed": round((avg_acc / avg_n) + 1e-12, 1) if avg_n else 0.0,
            "poezdok": len(lst),
        }
        return out if (out["probeg"] or out["maxSpeed"] or out["poezdok"]) else None

    def fetch_unit_trips_km(self, unit_id, date_str):
        st = self.fetch_unit_trips_stats(unit_id, date_str)
        return float((st or {}).get("probeg") or 0)

    def apply_trip_table_km(self, loaded, stats):
        """unit_trips / поездки jadvali jami — Boomerang «Пробег в поездках»."""
        if not isinstance(stats, dict):
            return
        best = 0.0
        for block in loaded or []:
            tbl = block.get("tbl") or {}
            name = str(block.get("name") or "")
            tname = str(tbl.get("name") or "")
            if tname != "unit_trips" and "поезд" not in name:
                continue
            if "хронолог" in name:
                continue
            headers = [self.cell_text(h).lower() for h in (tbl.get("header") or [])]
            km_idx = -1
            for hi, h in enumerate(headers):
                if ("пробег" in h or "mileage" in h or "masofa" in h or "км" in h or "km" in h) and "скорост" not in h and "speed" not in h:
                    km_idx = hi
                    break
            if km_idx < 0:
                continue
            tot = tbl.get("total")
            tot_cells = tot if isinstance(tot, list) else ((tot or {}).get("c") or [])
            tot_km = 0.0
            if km_idx < len(tot_cells):
                tot_km = self.km_from_wialon(
                    self.cell_num(tot_cells[km_idx]), headers[km_idx], self.cell_text(tot_cells[km_idx])
                )
            row_sum = 0.0
            for r in block.get("rows") or []:
                c = r.get("c") or []
                if km_idx >= len(c):
                    continue
                km = self.km_from_wialon(self.cell_num(c[km_idx]), headers[km_idx], self.cell_text(c[km_idx]))
                if 0 < km < 2000:
                    row_sum += km
            trip_km = tot_km or round(row_sum + 1e-12, 2)
            if trip_km > best:
                best = trip_km
            rows_n = int(tbl.get("rows") or 0)
            if rows_n and not stats.get("poezdok"):
                stats["poezdok"] = rows_n
        if best > 0:
            # Trips jadvali = Boomerang «Пробег в поездках» jami — pastroq bo'lsa ham yoziladi
            # (generic «Пробег» / get_trips shishib qolgan bo'lsa tuzatadi).
            cur = float(stats.get("probeg") or 0)
            cur_src = str(stats.get("_kmSrc") or "")
            if best > cur + 0.01:
                stats["probeg"] = best
                stats["_kmSrc"] = "trips"
            elif not cur:
                stats["probeg"] = best
                stats["_kmSrc"] = "trips"
            elif cur_src in ("", "get_trips", "trip_report") and abs(best - cur) >= 0.05:
                stats["probeg"] = best
                stats["_kmSrc"] = "trips"
            elif cur_src == "trip_stats" and abs(best - cur) < 0.05:
                pass
            elif cur_src != "trip_stats" and abs(best - cur) >= 0.05:
                stats["probeg"] = best
                stats["_kmSrc"] = "trips"

    def apply_report_stats(self, pairs, stats):
        best_pref, best_km = -1, 0.0
        best_max_pref, best_max = -1, 0.0
        for pair in pairs or []:
            if not isinstance(pair, (list, tuple)) or len(pair) < 2:
                continue
            k = self.cell_text(pair[0]).lower()
            val = pair[1]
            num = self.cell_num(val)
            txt = self.cell_text(val).strip()
            pref = self.mileage_pref(k)
            if pref >= 0 and num > 0:
                km = self.km_from_wialon(num, k, txt)
                if km > 0 and (pref > best_pref or (pref == best_pref and km > best_km)):
                    best_pref, best_km = pref, km
            if ("скорост" in k or "speed" in k or "tezlik" in k) and ("макс" in k or "max" in k) and num > 0:
                # «Макс. скорость в поездках» ustuvor
                mpref = 3 if ("поезд" in k or "trip" in k) else 1
                if mpref > best_max_pref or (mpref == best_max_pref and num > best_max):
                    best_max_pref, best_max = mpref, num
            if ("средн" in k or "avg" in k or "average" in k) and ("скорост" in k or "speed" in k or "tezlik" in k) and num > 0:
                stats["avgSpeed"] = round(num, 1)
            if ("количество" in k or "count" in k or "soni" in k) and ("поезд" in k or "trip" in k) and num > 0:
                stats["poezdok"] = int(num)
            elif "поезд" in k and "пробег" not in k and "скорост" not in k and num > 0 and not stats.get("poezdok"):
                stats["poezdok"] = int(num)
            if "стоян" in k or "parking" in k or "stay" in k:
                if ("длитель" in k or "продолж" in k or "duration" in k or "время" in k) and re.search(r"\d+:\d+", txt):
                    stats["totalStop"] = re.search(r"\d+:\d+(?::\d+)?", txt).group(0)
                elif num > 0 and "длитель" not in k and "продолж" not in k and "время" not in k:
                    stats["stoyanok"] = int(num)
            if ("движен" in k or "мото" in k or "moto" in k or "engine" in k) and re.search(r"\d+:\d+", txt):
                if "стоян" not in k:
                    stats["motoChas"] = re.search(r"\d+:\d+(?::\d+)?", txt).group(0)
            blob = k + " " + txt
            if ("расход" in k or "потрач" in k or "fuel" in k or "топлив" in k or "sarf" in k) and num > 0:
                if re.search(r"м³|m3|куб|газ|метан|cнг|cng", blob, re.I):
                    stats["gas"] = num
                elif re.search(r"л\b|литр|бензин|дизел|diesel|petrol", blob, re.I):
                    stats["benzin"] = num
        if best_km > 0:
            cur_src = str(stats.get("_kmSrc") or "")
            # «Пробег в поездках» (pref 3) — har doim yutadi
            if best_pref >= 3:
                stats["probeg"] = best_km
                stats["_kmSrc"] = "trip_stats"
            elif cur_src == "trips" and best_pref < 3:
                pass
            elif cur_src == "trip_stats":
                pass
            else:
                stats["probeg"] = best_km
                stats["_kmSrc"] = "trip_stats" if best_pref >= 3 else "trip_report"
        if best_max > 0:
            stats["maxSpeed"] = round(best_max, 1)

    def merge_stats(self, base, extra):
        """Boomerang «Отчёт по поездкам» — barcha asosiy metrikalar ustuvor."""
        if not extra:
            return base
        out = dict(base or {})
        for key in ("probeg", "maxSpeed", "avgSpeed", "poezdok"):
            if extra.get(key):
                out[key] = extra[key]
        if extra.get("probeg") and extra.get("_kmSrc"):
            out["_kmSrc"] = extra["_kmSrc"]
        if extra.get("stoyanok") and not out.get("stoyanok"):
            out["stoyanok"] = extra["stoyanok"]
        for key in ("motoChas", "totalStop"):
            if extra.get(key) and extra[key] not in ("", "—"):
                out[key] = extra[key]
        for key in ("gas", "benzin"):
            if extra.get(key) and not out.get(key):
                out[key] = extra[key]
        return out

    def fetch_trip_report_stats(self, unit_id, date_str):
        tpls = self.resolve_templates()
        trip = tpls.get("trip")
        if not trip:
            return None
        t_from, t_to = day_bounds_tashkent(date_str)
        try:
            exec_resp = self._call(
                "report/exec_report",
                {
                    "reportResourceId": trip[0],
                    "reportTemplateId": trip[1],
                    "reportTemplate": None,
                    "reportObjectId": unit_id,
                    "reportObjectSecId": 0,
                    "interval": {"from": t_from, "to": t_to, "flags": 0},
                },
            )
            rr = (exec_resp or {}).get("reportResult") or {}
            stats = {
                "probeg": 0,
                "maxSpeed": 0,
                "avgSpeed": 0,
                "poezdok": 0,
                "stoyanok": 0,
                "gas": 0,
                "benzin": 0,
                "motoChas": "—",
                "totalStop": "—",
            }
            self.apply_report_stats(rr.get("stats") or [], stats)
            loaded = []
            for i, tbl in enumerate(rr.get("tables") or []):
                name = (str(tbl.get("name") or "") + " " + str(tbl.get("label") or "")).lower()
                rows = []
                if "поезд" in name or tbl.get("name") == "unit_trips":
                    rows = self.fetch_rows(i, int(tbl.get("rows") or 0))
                loaded.append({"name": name, "tbl": tbl, "rows": rows})
            self.apply_trip_table_km(loaded, stats)
            try:
                self._call("report/cleanup_result", {})
            except Exception:
                pass
            return stats if stats.get("probeg") or stats.get("poezdok") or stats.get("maxSpeed") else None
        except Exception:
            return None


_LIVE_FLEET_CACHE = {"at": 0.0, "payload": None}
_LIVE_FLEET_TTL = 8.0  # poll ~8s bilan mos — kesh hit oshadi, Wialon bosimi kamayadi
_LIVE_SESSION_LOCK = threading.Lock()
_LIVE_SESSION = {"client": None, "sig": None}
_LIVE_HTTP_TIMEOUT = 12  # live uchun qisqa — UI 45s kutmasin
# OSRM yo'l-snap har poll da 6 ta parallel HTTP + 2.4s — Live sekinlashardi.
# Default OFF. Kerak bo'lsa: VM_LIVE_OSRM=1
_LIVE_OSRM_ENABLED = (os.environ.get("VM_LIVE_OSRM") or "").strip().lower() in (
    "1",
    "true",
    "yes",
    "on",
)


def _snap_live_units_to_roads(units):
    """Harakatdagi mashinalarni OSRM yo'liga yopishtiradi (ixtiyoriy, sekin)."""
    if not _LIVE_OSRM_ENABLED:
        return
    targets = []
    for u in units:
        pos = u.get("pos")
        if not pos:
            continue
        if u.get("status") == "moving":
            targets.append(u)
    if not targets:
        return
    # Eng ko'pi 4 ta — qolganlari keyingi poll da
    targets = targets[:4]
    try:
        import osrm_snap
        from concurrent.futures import ThreadPoolExecutor

        def _snap_one(u):
            pos = u.get("pos")
            if not pos:
                return
            lat, lng = pos.get("lat"), pos.get("lng")
            crs = pos.get("course")
            slat, slng = osrm_snap.snap_point_to_road(
                lat, lng, course=crs, max_dist_m=50.0, timeout=0.9
            )
            pos["lat"] = slat
            pos["lng"] = slng

        with ThreadPoolExecutor(max_workers=min(4, len(targets))) as pool:
            list(pool.map(_snap_one, targets, timeout=1.2))
    except Exception:
        pass


def fetch_live_fleet(office, base_dir):
    """Park live holati — Live sahifa uchun."""
    import time as _time

    now_m = _time.monotonic()
    cached = _LIVE_FLEET_CACHE.get("payload")
    if cached and (now_m - float(_LIVE_FLEET_CACHE.get("at") or 0)) < _LIVE_FLEET_TTL:
        return cached

    cfg = office.gps_config_internal() if office else {}
    if not cfg.get("configured"):
        return {"ok": False, "error": "GPS sozlanmagan", "units": [], "configured": False}

    host = cfg.get("host") or "http://bms1.gpsavto.uz"
    user = cfg.get("user") or ""
    password = cfg.get("password") or ""
    token = cfg.get("token") or ""
    cred_sig = (host, user, password, token)

    def _stale_ok(c2, t2):
        return c2 and (t2 - float(_LIVE_FLEET_CACHE.get("at") or 0)) < 45.0

    # Sessiyani qisqa lock ostida olish — Wialon HTTP lock ushlab turmasin
    with _LIVE_SESSION_LOCK:
        now_m2 = _time.monotonic()
        cached2 = _LIVE_FLEET_CACHE.get("payload")
        if cached2 and (now_m2 - float(_LIVE_FLEET_CACHE.get("at") or 0)) < _LIVE_FLEET_TTL:
            return cached2

        client = _LIVE_SESSION.get("client")
        if client is None or _LIVE_SESSION.get("sig") != cred_sig or not getattr(client, "sid", None):
            client = WialonClient(
                host=host,
                user=user,
                password=password,
                token=token,
                timeout=_LIVE_HTTP_TIMEOUT,
            )
            try:
                client.login()
            except Exception:
                if _stale_ok(cached2, now_m2):
                    return cached2
                raise
            _LIVE_SESSION["client"] = client
            _LIVE_SESSION["sig"] = cred_sig

    try:
        raw = client.get_units_live()
    except Exception as exc:
        err_s = str(exc)
        now_m3 = _time.monotonic()
        cached3 = _LIVE_FLEET_CACHE.get("payload")
        if any(code in err_s for code in ("#1", "#4", "Invalid session")):
            try:
                with _LIVE_SESSION_LOCK:
                    client = WialonClient(
                        host=host,
                        user=user,
                        password=password,
                        token=token,
                        timeout=_LIVE_HTTP_TIMEOUT,
                    )
                    client.login()
                    _LIVE_SESSION["client"] = client
                    _LIVE_SESSION["sig"] = cred_sig
                raw = client.get_units_live()
            except Exception:
                if _stale_ok(cached3, now_m3):
                    return cached3
                raise
        else:
            if _stale_ok(cached3, now_m3):
                return cached3
            raise

    drivers = overlay_fuel_driver_names(office, load_fleet_drivers(base_dir))
    by_plate = {compact_car(d.get("car")): d for d in drivers if isinstance(d, dict)}

    now = int(datetime.now(tz=TZ5).timestamp())
    retired = retired_plates(base_dir)
    units = []
    for u in raw:
        plate_key = compact_car(u.get("carNumber") or u.get("name"))
        if plate_key in retired:
            continue
        drv = by_plate.get(plate_key)
        if not drv:
            drv = find_driver_by_car(drivers, u.get("carNumber") or u.get("name"))
        pos = u.get("pos")
        age = None
        status = "offline"
        if pos and pos.get("time"):
            age = max(0, now - int(pos["time"]))
            if age <= 15 * 60:
                spd = float(pos.get("speed") or 0)
                status = "moving" if spd > 4 else "stopped"
            else:
                status = "offline"
        elif pos:
            status = "stopped"
        units.append({
            "id": u.get("id"),
            "name": u.get("name") or "",
            "car": (drv or {}).get("car") or u.get("name") or "",
            "driver": (drv or {}).get("fullName") or (drv or {}).get("shortName") or "—",
            "short": (drv or {}).get("shortName") or "",
            "color": (drv or {}).get("color") or "#1a5fb4",
            "kind": (drv or {}).get("kind") or "truck",
            "inFleet": bool(drv),
            "pos": pos,
            "status": status,
            "ageSec": age,
        })

    _snap_live_units_to_roads(units)

    seen = {compact_car(x.get("car")) for x in units}
    for d in drivers:
        if not isinstance(d, dict):
            continue
        k = compact_car(d.get("car"))
        if not k or k in seen:
            continue
        units.append({
            "id": None,
            "name": d.get("car") or "",
            "car": d.get("car") or "",
            "driver": d.get("fullName") or d.get("shortName") or "—",
            "short": d.get("shortName") or "",
            "color": d.get("color") or "#1a5fb4",
            "kind": d.get("kind") or "truck",
            "inFleet": True,
            "pos": None,
            "status": "offline",
            "ageSec": None,
        })

    units.sort(
        key=lambda x: (
            0 if x.get("status") == "moving" else 1 if x.get("status") == "stopped" else 2,
            str(x.get("car") or ""),
        )
    )
    payload = {
        "ok": True,
        "configured": True,
        "ts": now,
        "units": units,
        "counts": {
            "total": len(units),
            "moving": sum(1 for x in units if x.get("status") == "moving"),
            "stopped": sum(1 for x in units if x.get("status") == "stopped"),
            "offline": sum(1 for x in units if x.get("status") == "offline"),
        },
    }
    _LIVE_FLEET_CACHE["at"] = _time.monotonic()
    _LIVE_FLEET_CACHE["payload"] = payload
    return payload


def fetch_wialon_zones_catalog(office, base_dir=None):
    """Boomerang geozona katalogi. office:pharmacies ga tegmaydi."""
    cfg = office.gps_config_internal() if office else {}
    if not cfg.get("configured"):
        return {
            "ok": False,
            "error": "GPS sozlanmagan",
            "zones": [],
            "configured": False,
            "count": 0,
        }
    client = WialonClient(
        host=cfg.get("host") or "http://bms1.gpsavto.uz",
        user=cfg.get("user") or "",
        password=cfg.get("password") or "",
        token=cfg.get("token") or "",
        timeout=60,
    )
    client.login()
    zones = client.get_geofences()
    return {
        "ok": True,
        "configured": True,
        "zones": zones,
        "count": len(zones),
    }


def refresh_day_trip_km(office, base_dir, date_str=None, time_budget_sec=100, saved_by="km-refresh"):
    """
    Faqat km / tezlik / poezdka — Boomerang «Отчёт по поездкам» bilan.
    To'xtashlarni qayta tortmaydi (tez). Har cron da chaqiriladi.
    """
    import time

    date_str = date_str or today_tashkent()
    t0 = time.time()
    budget = float(time_budget_sec) if time_budget_sec else None

    def left():
        if budget is None:
            return 999.0
        return budget - (time.time() - t0)

    cfg = office.gps_config_internal()
    if not cfg.get("configured"):
        return {"ok": False, "error": "GPS sozlamasi yo'q", "updated": 0}
    prev = office.get_report(date_str) or {}
    cars = prev.get("cars") if isinstance(prev, dict) else {}
    if not isinstance(cars, dict) or not cars:
        return {"ok": True, "updated": 0, "skipped": True}

    host = cfg.get("host") or "http://bms1.gpsavto.uz"
    client = WialonClient(
        host,
        token=cfg.get("token") or "",
        user=cfg.get("user") or "",
        password=cfg.get("password") or "",
        timeout=20,
    )
    try:
        client.login()
        try:
            client.resolve_templates()
        except Exception:
            pass
        units = client.get_units()
        drivers = overlay_fuel_driver_names(office, load_fleet_drivers(base_dir))
        updated = 0
        samples = []
        cars_out = dict(cars)
        patched = {}
        # Eng eski km birinchi
        jobs = []
        for unit in units:
            name = str(unit.get("nm") or unit.get("name") or "")
            drv = find_driver_by_car(drivers, name)
            if not drv:
                continue
            row = cars_out.get(drv["car"])
            if not isinstance(row, dict):
                continue
            km_at = int(row.get("kmSyncedAt") or row.get("syncedAt") or 0)
            jobs.append((km_at, unit, drv))
        jobs.sort(key=lambda x: x[0])

        for _km_at, unit, drv in jobs:
            if left() < 10:
                break
            try:
                trip = client.fetch_trip_report_stats(unit["id"], date_str)
            except Exception:
                trip = None
            try:
                live = client.fetch_unit_trips_stats(unit["id"], date_str)
            except Exception:
                live = None
            new_km, src = WialonClient.resolve_official_km(trip, live)
            if new_km <= 0:
                continue
            row = dict(cars_out[drv["car"]])
            st = dict(row.get("stats") or {})
            old_km = float(st.get("probeg") or 0)
            # Rasmiy Boomerang km — yuqori yoki pastga ham tuzatiladi
            changed = abs(new_km - old_km) >= 0.05
            if changed:
                st["probeg"] = round(new_km + 1e-12, 2)
                st["metricsSource"] = src or st.get("metricsSource") or ""
                samples.append({
                    "car": drv["car"],
                    "old": round(old_km, 2),
                    "new": round(new_km, 2),
                    "src": src,
                })
            elif src and not st.get("metricsSource"):
                st["metricsSource"] = src
            if trip:
                if trip.get("maxSpeed"):
                    st["maxSpeed"] = float(trip["maxSpeed"])
                if trip.get("avgSpeed"):
                    st["avgSpeed"] = trip["avgSpeed"]
                if trip.get("poezdok"):
                    st["poezdok"] = int(trip["poezdok"])
            elif live:
                if live.get("maxSpeed") and float(live["maxSpeed"]) > float(st.get("maxSpeed") or 0):
                    st["maxSpeed"] = float(live["maxSpeed"])
                if live.get("poezdok") and int(live["poezdok"]) > int(st.get("poezdok") or 0):
                    st["poezdok"] = int(live["poezdok"])
            row["stats"] = st
            row["kmSyncedAt"] = int(time.time())
            cars_out[drv["car"]] = row
            if changed:
                patched[drv["car"]] = row
                updated += 1

        if updated and patched:
            office.save_report(date_str, patched, saved_by=saved_by, mode="merge")
            office.set_gps_status(
                running=False,
                cars=len(cars_out),
                error="",
                date=date_str,
                message="Km yangilandi (%d mashina)" % updated,
                fetched=_count_synced_local(cars_out),
                total=max(len(cars_out), 1),
                touch_last_sync=True,
            )
        return {
            "ok": True,
            "updated": updated,
            "elapsed": round(time.time() - t0, 2),
            "samples": samples[:12],
        }
    except Exception as e:
        return {"ok": False, "error": str(e)[:160], "updated": 0}


def _count_synced_local(cars):
    if not isinstance(cars, dict):
        return 0
    return sum(1 for r in cars.values() if isinstance(r, dict) and r.get("syncedAt"))


def build_pharm_index(drivers, pharmacies):
    index = []
    if pharmacies:
        for ph in pharmacies:
            if not isinstance(ph, dict):
                continue
            name = str(ph.get("name") or "").strip()
            car = str(ph.get("car") or "").strip()
            if not name or not car:
                continue
            drv = next((d for d in drivers if d["car"] == car), None)
            for key in _pharm_keys(ph):
                index.append({
                    "norm": key,
                    "name": name,
                    "car": car,
                    "driver": (drv or {}).get("shortName") or car,
                })
        return index
    for drv in drivers:
        for ph in (drv.get("pharmacies") or "").split(","):
            ph = ph.strip()
            if ph:
                key = pharmacy_key(ph)
                index.append({
                    "norm": key or norm_ph(ph),
                    "name": ph,
                    "car": drv["car"],
                    "driver": drv["shortName"],
                })
    return index


def _own_pharmacy_by_key(current_car, pharmacies):
    """Mashinaga biriktirilgan dorixonalar: pharmacy_key → ph dict."""
    want = compact_car(current_car)
    out = {}
    for p in pharmacies or []:
        if not isinstance(p, dict) or not p.get("name"):
            continue
        if compact_car(p.get("car")) != want:
            continue
        for k in _pharm_keys(p):
            if k not in out:
                out[k] = p
    return out


def _pharm_keys(ph):
    """Dorixona nomi + taxalluslari (aliases) kalitlari."""
    keys = []
    names = [ph.get("name")] + list(ph.get("aliases") or [])
    for n in names:
        k = pharmacy_key(n) or norm_ph(n)
        if k and k not in keys:
            keys.append(k)
    return keys


def _pharm_best_score(pk, ph):
    return max((_pharm_name_score(pk, k) for k in _pharm_keys(ph)), default=0.0)


def _place_key_usable(place):
    """Koordinata/bo'sh joy emas — nom bilan geo tasdiqlash mumkin."""
    if is_coord_place(place) or is_junk_place(place):
        return False
    pk = pharmacy_key(place) or norm_ph(place)
    return bool(pk) and len(pk) >= 4


def _finalize_match(match, place, current_car, pharmacies):
    """
    Yakuniy own/other: agar joy yoki topilgan dorixona shu mashina ro'yxatida
    bo'lsa — majburan own (noto'g'ri 'boshqa yo'nalish' oldini oladi).
    """
    match = dict(match or {"type": "none", "phName": None, "owners": []})
    own_by_key = _own_pharmacy_by_key(current_car, pharmacies)
    if not own_by_key:
        return match

    phk = pharmacy_key(match.get("phName") or "") if match.get("phName") else ""
    if phk and phk in own_by_key:
        own = own_by_key[phk]
        match["type"] = "own"
        match["phName"] = own.get("name") or match.get("phName")
        if not match.get("owners"):
            match["owners"] = [current_car]
        return match

    pk = pharmacy_key(place) or norm_ph(place)
    if not pk:
        return match
    own = own_by_key.get(pk)
    if own is None and _place_key_usable(place):
        best_sc = 0.0
        for cand in own_by_key.values():
            sc = _pharm_best_score(pk, cand)
            if sc >= 55 and sc > best_sc:
                best_sc, own = sc, cand
    if own is None:
        return match

    if match.get("type") in (None, "none") or not match.get("phName"):
        return {"type": "own", "phName": own.get("name"), "owners": [current_car]}

    if match.get("type") == "other":
        sc_own = _pharm_best_score(pk, own)
        sc_oth = _pharm_name_score(pk, pharmacy_key(match.get("phName") or "") or "")
        if sc_own >= sc_oth:
            return {"type": "own", "phName": own.get("name"), "owners": [current_car]}
    return match


def match_geo(current_car, lat, lng, pharmacies, place=""):
    """
    Geo moslashish:
    1) radius ichida + joy nomi dorixona bilan kelishadi → shu
    2) eng yaqin o'z dorixonasi
    3) boshqa mashina geofence — faqat joy bo'sh/koordinata bo'lsa
       (ko'cha nomi boshqa dorixonaga yopishtirilmasin)
    """
    try:
        y, x = float(lat or 0), float(lng or 0)
    except (TypeError, ValueError):
        return None
    if not y or not x:
        return None
    want = compact_car(current_car)
    candidates = []
    for ph in pharmacies or []:
        if not isinstance(ph, dict) or ph.get("lat") is None or ph.get("lng") is None:
            continue
        try:
            d = haversine_m(y, x, float(ph["lat"]), float(ph["lng"]))
        except (TypeError, ValueError):
            continue
        r = float(ph.get("radiusM") or 120)
        if d > r:
            continue
        candidates.append((d, ph))
    if not candidates:
        return None

    pk = pharmacy_key(place) or norm_ph(place)
    place_ok = _place_key_usable(place)

    def _pack(ph, typ):
        return {
            "type": typ,
            "phName": ph.get("name"),
            "owners": [ph.get("car")],
        }

    # 1) Joy nomi kelishgan nomzodlar
    if place_ok and pk:
        named = []
        for d, ph in candidates:
            sc = _pharm_best_score(pk, ph)
            if sc >= 55:
                named.append((sc, -d, ph))
        if named:
            named.sort(reverse=True)
            best = named[0][2]
            is_own = best.get("car") == current_car or compact_car(best.get("car")) == want
            return _pack(best, "own" if is_own else "other")

    # 2) Eng yaqin o'z dorixonasi
    own_cands = [
        (d, ph)
        for d, ph in candidates
        if ph.get("car") == current_car or compact_car(ph.get("car")) == want
    ]
    if own_cands:
        own_cands.sort(key=lambda t: t[0])
        return _pack(own_cands[0][1], "own")

    # 3) Boshqa yo'nalish geo — faqat joy nomi yo'q/koordinata
    if not place_ok:
        candidates.sort(key=lambda t: t[0])
        return _pack(candidates[0][1], "other")

    return None


def match_pharmacy(place, current_car, lat, lng, pharm_index, pharmacies):
    geo = match_geo(current_car, lat, lng, pharmacies, place=place)
    if geo:
        return _finalize_match(geo, place, current_car, pharmacies)
    pn = pharmacy_key(place) or norm_ph(place)
    if len(pn) < 3:
        return _finalize_match({"type": "none", "phName": None, "owners": []}, place, current_car, pharmacies)
    best_score, best = 0.0, None
    owners = []
    for entry in pharm_index:
        en = entry["norm"]
        score = _pharm_name_score(pn, en)
        if score >= 55:
            owners.append(entry)
            if score > best_score:
                best_score, best = score, entry
    if not best:
        return _finalize_match({"type": "none", "phName": None, "owners": []}, place, current_car, pharmacies)
    want = compact_car(current_car)
    is_own = any(o["car"] == current_car or compact_car(o["car"]) == want for o in owners)
    return _finalize_match(
        {
            "type": "own" if is_own else "other",
            "phName": best["name"],
            "owners": list({o["driver"] for o in owners}),
        },
        place,
        current_car,
        pharmacies,
    )

def zones_at(lat, lng, zones):
    """To'xtash nuqtasini o'z ichiga olgan Wialon geozonalari nomlari (yaqinidan)."""
    try:
        y, x = float(lat or 0), float(lng or 0)
    except (TypeError, ValueError):
        return []
    if not y or not x:
        return []
    hits = []
    for z in zones or []:
        if not isinstance(z, dict) or not z.get("name"):
            continue
        try:
            d = haversine_m(y, x, float(z["lat"]), float(z["lng"]))
            r = float(z.get("radiusM") or 100)
        except (TypeError, ValueError, KeyError):
            continue
        if d <= r:
            hits.append((d, str(z["name"])))
    hits.sort(key=lambda t: t[0])
    return [n for _, n in hits]


def co_visited_pharmacies(stop, car_key, pharmacies, zones=None):
    """
    Bitta to'xtash qamrab olgan BARCHA o'z dorixonalari:
    - joy / topilgan nom dorixona nomi yoki taxallusiga mos (Ташми-1 ≡ Tosh-1)
    - to'xtash dorixona geozonasi ichida
    - to'xtash Wialon geozonasi ichida (yonma-yon Ташми-1 + Ташми-2 → Tosh-1 + Tosh-2)
    """
    if not isinstance(stop, dict) or stop.get("isOffice"):
        return []
    want = compact_car(car_key)
    own = [
        p for p in pharmacies or []
        if isinstance(p, dict) and p.get("name") and compact_car(p.get("car")) == want
    ]
    if not own:
        return []
    lat, lng = stop.get("lat"), stop.get("lng")
    if not valid_uz_coord(lat, lng):
        lat, lng = 0, 0
    names = [n for n in (stop.get("phName"), stop.get("place")) if n and _place_key_usable(n)]
    names.extend(zones_at(lat, lng, zones))
    keys = []
    for n in names:
        k = pharmacy_key(n) or norm_ph(n)
        if k and k not in keys:
            keys.append(k)
    hits = []
    for p in own:
        hit = any(_pharm_best_score(k, p) >= 55 for k in keys)
        if not hit and lat and p.get("lat") is not None and p.get("lng") is not None:
            try:
                d = haversine_m(float(lat), float(lng), float(p["lat"]), float(p["lng"]))
                hit = d <= float(p.get("radiusM") or 120)
            except (TypeError, ValueError):
                hit = False
        if hit:
            hits.append(p)
    out = []
    for p in hits + linked_pharmacies(hits, own):
        if p.get("name") not in out:
            out.append(p.get("name"))
    return out


def linked_pharmacies(hits, pool):
    """
    «Yonma-yon» bog'langan dorixonalar (nearby: [id]) — ikki tomonlama, bir qadam.
    1-gor ga borilsa, u bilan bog'langan Gor-2 ham borilgan.
    """
    hit_ids = {p.get("id") for p in hits or [] if p.get("id")}
    if not hit_ids:
        return []
    want = set()
    for p in hits:
        want.update(i for i in (p.get("nearby") or []) if i)
    out = []
    for p in pool or []:
        pid = p.get("id")
        if not pid or pid in hit_ids:
            continue
        if pid in want or hit_ids.intersection(p.get("nearby") or []):
            out.append(p)
    return out


def apply_co_visits(stops, car_key, pharmacies, zones=None):
    """
    Har to'xtashga coVisits (qamrab olingan o'z dorixonalari) yozadi.
    O'z dorixonasi topilsa — to'xtash own, muammo emas.
    """
    for s in stops or []:
        if not isinstance(s, dict):
            continue
        names = co_visited_pharmacies(s, car_key, pharmacies, zones)
        if not names:
            s.pop("coVisits", None)
            continue
        s["coVisits"] = names
        if s.get("matchType") != "own":
            s["matchType"] = "own"
            s["phName"] = names[0]
            s["owners"] = [car_key]
            s["isProblem"] = False
    return stops


def office_zones(office):
    """Saqlangan Wialon geozona katalogi (bo'sh bo'lishi mumkin)."""
    try:
        if office is not None and hasattr(office, "gps_zones_catalog"):
            return list(office.gps_zones_catalog() or [])
    except Exception:
        pass
    return []


def ensure_zones_catalog(office, client=None, max_age_h=12):
    """Katalog yo'q yoki eski bo'lsa — Wialondan yangilaydi. Xato bo'lsa jim."""
    if office is None or not hasattr(office, "save_gps_zones_catalog"):
        return False
    try:
        meta = office.gps_zones_catalog_meta() or {}
        saved_at = str(meta.get("savedAt") or "")
        if int(meta.get("count") or 0) > 0 and saved_at:
            try:
                age = datetime.now(timezone.utc) - datetime.fromisoformat(saved_at)
                if age < timedelta(hours=max_age_h):
                    return False
            except ValueError:
                pass
        if client is None:
            cfg = office.gps_config_internal() or {}
            if not cfg.get("configured"):
                return False
            client = WialonClient(
                host=cfg.get("host") or "http://bms1.gpsavto.uz",
                user=cfg.get("user") or "",
                password=cfg.get("password") or "",
                token=cfg.get("token") or "",
                timeout=30,
            )
            client.login()
        zones = client.get_geofences() or []
        if zones:
            office.save_gps_zones_catalog(zones, "auto")
            return True
    except Exception as e:
        print("[zones-catalog]", str(e)[:120])
    return False


def is_outside(place):
    p = norm_ph(place)
    return any(k in p for k in OUTSIDE_MARKERS)


def enrich_stops(raw_stops, car_key, pharm_index, pharmacies, zones=None):
    built = []
    for s in raw_stops or []:
        place_raw = str(s.get("place") or "").strip()
        place = clean_place_label(place_raw)
        lat, lng = s.get("lat") or 0, s.get("lng") or 0
        if not valid_uz_coord(lat, lng):
            lat, lng = 0, 0
        match = match_pharmacy(place or place_raw, car_key, lat, lng, pharm_index, pharmacies)
        in_time = normalize_clock(s.get("inTime") or "")
        out_time = normalize_clock(s.get("outTime") or "")
        dur_sec = duration_sec_from_inout(in_time, out_time)
        if not dur_sec:
            dur_sec = parse_dur_sec(s.get("duration"))
        if not place and lat and lng:
            place = "%.5f, %.5f" % (float(lat), float(lng))
        office_stop = stop_is_office(place or place_raw, lat, lng)
        stop = {
            "num": 0,
            "place": place or "Noma'lum manzil",
            "inTime": in_time or str(s.get("inTime") or ""),
            "outTime": out_time or str(s.get("outTime") or ""),
            "duration": format_dur_sec(dur_sec) if dur_sec else (s.get("duration") or ""),
            "durSec": dur_sec,
            "lat": lat,
            "lng": lng,
            "gas": 0,
            "benzin": 0,
            "matchType": match["type"],
            "phName": match.get("phName"),
            "owners": match.get("owners") or [],
            "isOffice": office_stop,
            "isOutside": is_outside(place or place_raw),
            "isProblem": False,
        }
        # Ofis geozonasi / sklad — hech qachon muammo emas (balga ta'sir yo'q)
        if not stop["isOffice"] and not stop["isOutside"] and stop["matchType"] == "none" and dur_sec > 600:
            stop["isProblem"] = True
        built.append(stop)
    apply_co_visits(built, car_key, pharmacies, zones)
    out = sort_stops_chronological(built)
    for i, stop in enumerate(out):
        stop["num"] = i + 1
    return out


def own_pharmacy_list(car_key, drivers, pharmacies):
    """Admin biriktirish ustun. Office ro'yxati bor bo'lsa fleet-data ga qaytmaydi."""
    office = [p for p in (pharmacies or []) if isinstance(p, dict) and p.get("name") and p.get("car")]
    want = compact_car(car_key)
    if office:
        from_state = [p.get("name") for p in office if compact_car(p.get("car")) == want]
        seen, out = set(), []
        for n in from_state:
            k = pharmacy_key(n)
            if k and k not in seen:
                seen.add(k)
                out.append(n)
        return out
    drv = next((d for d in drivers if compact_car(d.get("car")) == want), None)
    if not drv or not drv.get("pharmacies"):
        return []
    seen, out = set(), []
    for n in drv["pharmacies"].split(","):
        n = n.strip()
        k = pharmacy_key(n)
        if k and k not in seen:
            seen.add(k)
            out.append(n)
    return out


def is_coord_place(place):
    return bool(COORD_PLACE_RE.match(str(place or "").strip()))


def is_junk_place(place):
    """Boomerangdan kelgan buzilgan manzillar (masalan: sasasas)."""
    t = str(place or "").strip()
    if not t:
        return True
    if is_coord_place(t):
        return False
    compact = re.sub(r"[\s\d.,\-_/]+", "", t)
    if len(compact) >= 4 and re.match(r"^(.)\1+$", compact, re.I):
        return True
    if re.search(r"^(sa){2,}|(as){2,}|test+|asdf|qwerty|xxx+", compact, re.I):
        return True
    if len(compact) >= 5 and len(set(compact.lower())) <= 2:
        return True
    return False


def clean_place_label(place):
    t = str(place or "").strip()
    if not t or is_junk_place(t):
        return ""
    return t


def valid_uz_coord(lat, lng):
    try:
        y, x = float(lat or 0), float(lng or 0)
    except (TypeError, ValueError):
        return False
    return 37 <= y <= 46 and 55 <= x <= 74


def find_pharmacy(pharmacies, car, name):
    want_car = compact_car(car)
    want_name = pharmacy_key(name) or norm_ph(name)
    for ph in pharmacies or []:
        if not isinstance(ph, dict):
            continue
        if compact_car(ph.get("car")) != want_car:
            continue
        got = pharmacy_key(ph.get("name")) or norm_ph(ph.get("name"))
        if got and got == want_name:
            return ph
    return None


def merge_geozone(ph, lat, lng, radius_m=120):
    lat_f, lng_f = float(lat), float(lng)
    if ph.get("lat") is not None and ph.get("lng") is not None:
        ph["lat"] = round((float(ph["lat"]) + lat_f) / 2, 6)
        ph["lng"] = round((float(ph["lng"]) + lng_f) / 2, 6)
    else:
        ph["lat"] = round(lat_f, 6)
        ph["lng"] = round(lng_f, 6)
    if not ph.get("radiusM"):
        ph["radiusM"] = int(radius_m)


def save_learned_geozones(office, learned):
    """
    O'rganilgan koordinatalarni ENG OXIRGI ro'yxat ustiga yozadi.
    Sync davomida admin qilgan tahrir (nom, taxallus, qo'shish/o'chirish) yo'qolmasin.
    """
    geo = {}
    for p in learned or []:
        if isinstance(p, dict) and p.get("id") and p.get("lat") is not None and p.get("lng") is not None:
            geo[p["id"]] = (p["lat"], p["lng"], p.get("radiusM"))
    if not geo:
        return 0
    fresh = list(office.pharmacies() or [])
    changed = 0
    for p in fresh:
        g = geo.get(p.get("id"))
        if not g:
            continue
        lat, lng, radius = g
        if p.get("lat") != lat or p.get("lng") != lng or (radius and p.get("radiusM") != radius):
            p["lat"], p["lng"] = lat, lng
            if radius:
                p["radiusM"] = radius
            changed += 1
    if changed:
        office.save_pharmacies(fresh)
    return changed


LEARN_MAX_JUMP_M = 300
ANCHOR_TOLERANCE_M = 60
ZONE_CONFLICT_M = 1500


def zone_for_pharmacy(ph, zones):
    """
    Nomi yoki taxallusi aniq mos Wialon geozonasi (1-gor ≡ 1-гор).
    Bir xil nomli bir nechta zona bo'lsa — dorixonaning ma'lum joyiga eng yaqini;
    ma'lum joydan ZONE_CONFLICT_M dan uzoq bo'lsa (boshqa shahardagi adash) — None.
    """
    cands, best_sc = [], 0
    for z, key in _keyed_zones(zones):
        sc = _pharm_best_score(key, ph)
        if sc < 90 or sc < best_sc:
            continue
        if sc > best_sc:
            cands, best_sc = [], sc
        cands.append(z)
    if not cands:
        return None
    try:
        here = (float(ph["lat"]), float(ph["lng"])) if ph.get("lat") is not None and ph.get("lng") is not None else None
    except (TypeError, ValueError):
        here = None
    if here is None:
        return cands[0] if len(cands) == 1 else None
    z = min(cands, key=lambda c: haversine_m(here[0], here[1], *_zone_point(c)))
    return z if haversine_m(here[0], here[1], *_zone_point(z)) <= ZONE_CONFLICT_M else None


def _keyed_zones(zones):
    """[(zone, key)] — dorixona geozonalari (ofis/skladsiz, koordinatasi to'g'ri)."""
    if isinstance(zones, _KeyedZones):
        return zones
    out = _KeyedZones()
    for z in zones or []:
        if not isinstance(z, dict) or not z.get("name") or is_office(z.get("name")) or not _zone_point(z):
            continue
        key = pharmacy_key(z["name"]) or norm_ph(z["name"])
        if key:
            out.append((z, key))
    return out


class _KeyedZones(list):
    pass


def _zone_point(z):
    try:
        y, x = float(z["lat"]), float(z["lng"])
    except (TypeError, ValueError, KeyError):
        return None
    return (y, x) if valid_uz_coord(y, x) else None


def pharmacy_anchors(pharmacies, zones):
    """
    Dorixona joyining ishonchli manbasi, id -> (lat, lng):
    1) o'z nomidagi Wialon geozonasi;
    2) yonma-yon bog'langan sherigining geozonasi yoki koordinatasi.
    Langari bor dorixonani bitta to'xtash / review boshqa joyga ko'chira olmaydi.
    """
    rows = [p for p in pharmacies or [] if isinstance(p, dict) and p.get("id") and p.get("name")]
    zones = _keyed_zones(zones)
    own_zone = {}
    for p in rows:
        z = zone_for_pharmacy(p, zones)
        pt = _zone_point(z) if z else None
        if pt:
            own_zone[p["id"]] = pt
    anchors = dict(own_zone)
    for p in rows:
        if p["id"] in anchors:
            continue
        want = compact_car(p.get("car"))
        same = [q for q in rows if compact_car(q.get("car")) == want]
        partners = linked_pharmacies([p], same)
        pt = next((own_zone[q["id"]] for q in partners if q["id"] in own_zone), None)
        if pt is None:
            for q in partners:
                if q.get("lat") is not None and q.get("lng") is not None and valid_uz_coord(q["lat"], q["lng"]):
                    pt = (float(q["lat"]), float(q["lng"]))
                    break
        if pt:
            anchors[p["id"]] = pt
    return anchors


def _place_at(ph, lat, lng):
    if ph.get("lat") is not None and ph.get("lng") is not None:
        try:
            if haversine_m(float(ph["lat"]), float(ph["lng"]), lat, lng) <= ANCHOR_TOLERANCE_M:
                return False
        except (TypeError, ValueError):
            pass
    ph["lat"], ph["lng"] = round(lat, 6), round(lng, 6)
    if not ph.get("radiusM"):
        ph["radiusM"] = 120
    return True


def anchor_pharmacies(pharmacies, zones, anchors=None):
    """Langari bor dorixonalarni langar joyiga qo'yadi. O'zgarganlar soni."""
    anchors = pharmacy_anchors(pharmacies, zones) if anchors is None else anchors
    moved = 0
    for p in pharmacies or []:
        pt = anchors.get(p.get("id")) if isinstance(p, dict) else None
        if pt and _place_at(p, pt[0], pt[1]):
            moved += 1
    return moved


def learn_geozone(pharmacies, car, ph_name, lat, lng, anchors=None):
    ph = find_pharmacy(pharmacies, car, ph_name)
    if not ph:
        return False
    try:
        y, x = float(lat or 0), float(lng or 0)
    except (TypeError, ValueError):
        return False
    if not y or not x:
        return False
    pt = (anchors or {}).get(ph.get("id"))
    if pt:
        return _place_at(ph, pt[0], pt[1])
    if ph.get("lat") is not None and ph.get("lng") is not None:
        try:
            if haversine_m(float(ph["lat"]), float(ph["lng"]), y, x) > LEARN_MAX_JUMP_M:
                return False
        except (TypeError, ValueError):
            pass
    merge_geozone(ph, y, x)
    return True


def learn_geozones_from_stops(pharmacies, car, stops, anchors=None):
    learned = 0
    for st in stops or []:
        if not isinstance(st, dict) or st.get("matchType") != "own":
            continue
        ph_name = st.get("phName") or st.get("place")
        if ph_name and learn_geozone(pharmacies, car, ph_name, st.get("lat"), st.get("lng"), anchors):
            learned += 1
    return learned


def learn_geozones_from_reviews(pharmacies, reviews, anchors=None):
    learned = 0
    for key, rv in (reviews or {}).items():
        if not isinstance(rv, dict) or rv.get("status") != "allowed":
            continue
        ph_name = rv.get("phName") or ""
        parts = str(key).split("|")
        car = rv.get("car") or (parts[1] if len(parts) > 1 else "")
        if ph_name and car and learn_geozone(pharmacies, car, ph_name, rv.get("lat"), rv.get("lng"), anchors):
            learned += 1
    return learned


def stops_as_raw(stops):
    raw = []
    for s in stops or []:
        if not isinstance(s, dict):
            continue
        raw.append(
            {
                "place": s.get("place") or "",
                "inTime": s.get("inTime") or "",
                "outTime": s.get("outTime") or "",
                "duration": s.get("duration") or "",
                "lat": s.get("lat"),
                "lng": s.get("lng"),
            }
        )
    return raw


def _visited_from_reviews(reviews, car_key):
    visited = set()
    want = compact_car(car_key)
    for key, rv in (reviews or {}).items():
        if not isinstance(rv, dict) or rv.get("status") != "allowed":
            continue
        parts = str(key).split("|")
        car_k = rv.get("car") or (parts[1] if len(parts) > 1 else "")
        if compact_car(car_k) != want:
            continue
        ph_name = rv.get("phName") or ""
        k = pharmacy_key(ph_name) or norm_ph(ph_name)
        if k:
            visited.add(k)
    return visited


def _visit_key(name):
    return pharmacy_key(name) or norm_ph(name)


def _f4_coord(v):
    try:
        return "%.4f" % float(v or 0)
    except (TypeError, ValueError):
        return "0.0000"


def _review_for_stop(reviews, car_key, stop):
    """To'xtash uchun review topish (vmStopKey + yumshoq moslash)."""
    if not reviews or not isinstance(reviews, dict) or not isinstance(stop, dict):
        return None
    want = compact_car(car_key)
    in_time = str(stop.get("inTime") or "")[:20]
    place = str(stop.get("place") or stop.get("phName") or "")[:50]
    lat = _f4_coord(stop.get("lat"))
    lng = _f4_coord(stop.get("lng"))
    soft = None
    for key, rv in reviews.items():
        if not isinstance(rv, dict):
            continue
        parts = str(key).split("|")
        car_k = rv.get("car") or (parts[1] if len(parts) > 1 else "")
        if compact_car(car_k) != want:
            continue
        if len(parts) >= 6:
            t2 = parts[2]
            lat2 = parts[3]
            lng2 = parts[4]
            p2 = parts[5] if len(parts) > 5 else parts[-1]
            if t2 == in_time and lat2 == lat and lng2 == lng and str(p2)[:50] == place:
                return rv
            if t2 == in_time and str(p2)[:50] == place:
                soft = rv
        elif not soft:
            soft = rv
    return soft


def stop_counts_as_problem(stop, car_key, reviews=None):
    """JS VMOffice.isProblem bilan bir xil: allowed=yo'q, violation=ha, aks holda isProblem."""
    rv = _review_for_stop(reviews, car_key, stop)
    if rv:
        st = rv.get("status")
        if st == "allowed":
            return False
        if st == "violation":
            return True
    return bool(stop and stop.get("isProblem"))


def apply_review_problem_flags(stops, car_key, reviews=None):
    """Saqlangan to'xtash isProblem bayrog'ini review bilan moslashtirish."""
    for s in stops or []:
        if not isinstance(s, dict):
            continue
        s["isProblem"] = stop_counts_as_problem(s, car_key, reviews)
    return stops


def reprocess_car_record(rec, car, drivers, pharmacies, pharm_index, reviews=None, zones=None):
    if not isinstance(rec, dict):
        return rec
    raw = stops_as_raw(rec.get("stops") or [])
    stops = enrich_stops(raw, car, pharm_index, pharmacies, zones=zones)
    apply_review_problem_flags(stops, car, reviews)
    stats = rec.get("stats") if isinstance(rec.get("stats"), dict) else {}
    analysis = analyze_data(stops, car, stats, drivers, pharmacies, reviews=reviews)
    drv = find_driver_by_car(drivers, car) or (rec.get("driver") if isinstance(rec.get("driver"), dict) else {})
    if isinstance(drv, dict) and drv:
        rec["driver"] = {
            "car": drv.get("car") or car,
            "fullName": drv.get("fullName") or drv.get("name") or car,
            "shortName": drv.get("shortName") or drv.get("short") or car,
            "routes": drv.get("routes") or "—",
            "pharmacies": drv.get("pharmacies") or "",
            "color": drv.get("color") or "#3498db",
        }
    rec["stops"] = stops
    rec["analysis"] = analysis
    return rec


def reprocess_day(office, base_dir, date_str):
    report = office.get_report(date_str)
    if not report:
        return 0
    cars = report.get("cars") if isinstance(report.get("cars"), dict) else {}
    if not cars:
        return 0
    drivers = overlay_fuel_driver_names(office, load_fleet_drivers(base_dir))
    pharmacies = office.pharmacies()
    pharm_index = build_pharm_index(drivers, pharmacies)
    reviews = office.reviews(date_str) or {}
    zones = office_zones(office)
    done = 0
    for car_key, rec in cars.items():
        if not isinstance(rec, dict):
            continue
        car = rec.get("car") or car_key
        reprocess_car_record(rec, car, drivers, pharmacies, pharm_index, reviews=reviews, zones=zones)
        done += 1
    if done:
        office.save_report(date_str, cars, saved_by="reprocess", mode="merge")
    return done


def reprocess_recent(office, base_dir, limit=45):
    total = 0
    for date_str in office.report_dates()[:limit]:
        total += reprocess_day(office, base_dir, date_str)
    return total


def learn_geozones_from_reports(office, base_dir):
    pharmacies = list(office.pharmacies())
    anchors = pharmacy_anchors(pharmacies, office_zones(office))
    learned = anchor_pharmacies(pharmacies, None, anchors)
    for date_str in office.report_dates():
        report = office.get_report(date_str)
        cars = (report or {}).get("cars") if isinstance(report, dict) else {}
        if not isinstance(cars, dict):
            continue
        for car_key, rec in cars.items():
            if not isinstance(rec, dict):
                continue
            car = rec.get("car") or car_key
            learned += learn_geozones_from_stops(pharmacies, car, rec.get("stops") or [], anchors)
        learned += learn_geozones_from_reviews(pharmacies, office.reviews(date_str) or {}, anchors)
    if learned:
        save_learned_geozones(office, pharmacies)
    return learned


def analyze_data(stops, car_key, stats, drivers, pharmacies, reviews=None):
    own_pharms = own_pharmacy_list(car_key, drivers, pharmacies)
    own_keys = {_visit_key(ph) for ph in own_pharms if _visit_key(ph)}
    visited = set()
    for s in stops or []:
        k = _visit_key(s.get("phName") or s.get("place") or "")
        if not k:
            continue
        # own to'xtash YOKI biriktirilgan dorixona kaliti (noto'g'ri "other" ham)
        if s.get("matchType") == "own" or k in own_keys:
            visited.add(k)
    for s in stops or []:
        for n in s.get("coVisits") or []:
            k = _visit_key(n)
            if k:
                visited.add(k)
    visited.update(_visited_from_reviews(reviews, car_key))
    missed = [ph for ph in own_pharms if _visit_key(ph) not in visited]
    own_visited = len(own_pharms) - len(missed) if own_pharms else len(visited)
    other_dir = sum(
        1
        for s in stops or []
        if s.get("matchType") == "other"
        and _visit_key(s.get("phName") or s.get("place") or "") not in own_keys
    )
    problem_stops = sum(1 for s in stops or [] if stop_counts_as_problem(s, car_key, reviews))
    outside_city = sum(1 for s in stops or [] if s.get("isOutside"))
    km = float((stats or {}).get("probeg") or 0)
    trips = int((stats or {}).get("poezdok") or 0)
    idle = (not stops) and km < 1.0 and trips <= 0
    score = 10.0
    breakdown = ["Boshlang'ich ball: 10.0"]
    recs = []
    if problem_stops > 0:
        deduct = min(problem_stops * 1.0, 4.0)
        score -= deduct
        breakdown.append(f"-{deduct:.1f}: {problem_stops} ta muammoli to'xtash")
        recs.append(f"{problem_stops} ta ruxsatsiz joyda to'xtash aniqlandi")
    if missed:
        # Cap 5.0 — to'liq o'tkazilgan kun endi B emas (C/D/F)
        deduct = min(len(missed) * 0.5, 5.0)
        score -= deduct
        breakdown.append(f"-{deduct:.1f}: {len(missed)} ta dorixona o'tkazib yuborilgan")
        recs.append("O'tkazib yuborilgan: " + ", ".join(missed[:3]) + ("..." if len(missed) > 3 else ""))
    if other_dir > 0:
        deduct = min(other_dir * 0.3, 1.5)
        score -= deduct
        breakdown.append(f"-{deduct:.1f}: {other_dir} ta boshqa yo'nalish")
    max_speed = float((stats or {}).get("maxSpeed") or 0)
    if max_speed > 90:
        score -= 0.5
        breakdown.append(f"-0.5: Tezlik normasi oshirildi ({max_speed} km/s)")
    # Idle: biriktirilgan dorixona bor, harakat/tashrif yo'q → F
    if own_pharms and missed and len(missed) >= len(own_pharms) and idle:
        score = min(score, 1.5)
        breakdown.append("Idle: harakat yo'q / biriktirilgan dorixonalarga borilmadi")
        recs.append("Kun bo'yi GPS harakati yoki dorixona tashrifi yo'q")
    if not missed and own_pharms:
        score += 0.5
        breakdown.append("+0.5: Barcha dorixonalarga borildi")
    score = max(0, min(10, score))
    grade = "A" if score >= 9 else "B" if score >= 7 else "C" if score >= 5 else "D" if score >= 3 else "F"
    if not recs:
        recs.append("Kun me'yorida o'tdi")
    return {
        "ownVisited": own_visited,
        "otherDirection": other_dir,
        "problemStops": problem_stops,
        "outsideCity": outside_city,
        "totalOwn": len(own_pharms),
        "missedList": missed,
        "ownPharms": own_pharms,
        "score": {"final": round(score, 1), "grade": grade, "breakdown": breakdown, "recommendations": recs},
    }


def analyze_client_payload(office, base_dir, date_str, car, stops, stats=None, reenrich=False):
    """
    Brauzerdan kelgan to'xtashlar uchun yagona ball manbai (JS analyzeData o'rniga).
    Qaytaradi: (analysis, stops_out)
    """
    car = str(car or "").strip()
    if not car:
        raise ValueError("Mashina ko'rsatilmagan")
    drivers = overlay_fuel_driver_names(office, load_fleet_drivers(base_dir))
    pharmacies = list(office.pharmacies() or [])
    reviews = office.reviews(date_str) or {} if date_str else {}
    raw_stops = stops if isinstance(stops, list) else []
    zones = office_zones(office)
    if reenrich:
        pharm_index = build_pharm_index(drivers, pharmacies)
        out_stops = enrich_stops(stops_as_raw(raw_stops), car, pharm_index, pharmacies, zones=zones)
    else:
        out_stops = []
        for s in raw_stops:
            if isinstance(s, dict):
                out_stops.append(dict(s))
        apply_co_visits(out_stops, car, pharmacies, zones)
    apply_review_problem_flags(out_stops, car, reviews)
    analysis = analyze_data(out_stops, car, stats if isinstance(stats, dict) else {}, drivers, pharmacies, reviews=reviews)
    return analysis, out_stops


def analyze_client_batch(office, base_dir, date_str, items, reenrich=False):
    """items: [{car, stops, stats}, ...] -> { car: { analysis, stops } }"""
    out = {}
    for it in items or []:
        if not isinstance(it, dict):
            continue
        car = str(it.get("car") or "").strip()
        if not car:
            continue
        analysis, stops = analyze_client_payload(
            office,
            base_dir,
            date_str,
            car,
            it.get("stops") or [],
            it.get("stats"),
            reenrich=reenrich,
        )
        out[car] = {"analysis": analysis, "stops": stops}
    return out


def sync_today(
    office,
    base_dir,
    date_str=None,
    saved_by="auto",
    time_budget_sec=None,
    parallel=True,
    force=False,
    max_cars=None,
    only_plates=None,
    refresh_km=True,
):
    """
    GPS sync. time_budget_sec / max_cars — Vercel 504 oldini olish (qisqa bo'laklar).
    force=True — eng eski mashinalardan qayta tortish (hammasini birdan o'chirmaydi).
    force=False — faqat syncedAt yo'q mashinalar.
    only_plates — faqat shu raqam(lar); haydovchi kabineti uchun bitta mashina.
    refresh_km=True — oxirida Boomerang «Пробег в поездках» ni qayta yozadi (kun davomida o'sadi).
    """
    import time
    from concurrent.futures import ThreadPoolExecutor, as_completed

    date_str = date_str or today_tashkent()
    t0 = time.time()
    budget = float(time_budget_sec) if time_budget_sec else None
    force = bool(force)
    max_cars = int(max_cars) if max_cars else None
    only_set = None
    if only_plates:
        raw = only_plates if isinstance(only_plates, (list, tuple, set)) else [only_plates]
        only_set = {compact_car(p) for p in raw if compact_car(p)}
        if not only_set:
            only_set = None

    def left():
        if budget is None:
            return 9999.0
        return budget - (time.time() - t0)

    def run_km_refresh(tag="km"):
        if not refresh_km or only_set:
            return {"updated": 0}
        # Kamida 12s kerak — aks holda o'tkazib yuboramiz
        rem = left()
        if rem < 12:
            return {"updated": 0, "skipped": True}
        try:
            return (
                refresh_day_trip_km(
                    office,
                    base_dir,
                    date_str,
                    time_budget_sec=min(max(12.0, rem - 2.0), 90.0),
                    saved_by="%s-%s" % (saved_by or "auto", tag),
                )
                or {"updated": 0}
            )
        except Exception as e:
            return {"ok": False, "updated": 0, "error": str(e)[:120]}

    def _status(**kw):
        # Bitta mashina yangilanishi umumiy fleet statusini buzmasin
        if only_set:
            return
        office.set_gps_status(**kw)

    cfg = office.gps_config_internal() if office is not None else None
    if office is None:
        return {"ok": False, "error": "OFFICE None — init_app chaqirilmagan"}
    if not cfg.get("configured"):
        return {"ok": False, "error": "GPS sozlamasi yo'q"}
    host = cfg.get("host") or "http://bms1.gpsavto.uz"
    # Qisqa budget: Wialon so'rovlari ham qisqa timeout
    http_timeout = 12 if budget is not None else 45
    client = WialonClient(
        host,
        token=cfg.get("token") or "",
        user=cfg.get("user") or "",
        password=cfg.get("password") or "",
        timeout=http_timeout,
    )
    _status(running=True, error="", date=date_str, message="GPS ga ulanilmoqda...")
    try:
        client.login()
        try:
            client.resolve_template()
        except Exception:
            pass
        if left() < 3:
            _status(running=False, error="Vaqt tugadi", date=date_str, message="Qayta uriniladi")
            return {"ok": False, "error": "Vaqt tugadi", "partial": True, "date": date_str, "cars": 0}

        _status(running=True, date=date_str, message="Mashinalar ro'yxati olinmoqda...")
        units = client.get_units()
        if left() > 20:
            ensure_zones_catalog(office, client)
        zones = office_zones(office)
        drivers = overlay_fuel_driver_names(office, load_fleet_drivers(base_dir))
        pharmacies = list(office.pharmacies())
        pharm_index = build_pharm_index(drivers, pharmacies)

        all_jobs = []
        for unit in units:
            name = str(unit.get("nm") or unit.get("name") or "")
            drv = find_driver_by_car(drivers, name)
            if not drv:
                continue
            if only_set and compact_car(drv.get("car")) not in only_set:
                continue
            all_jobs.append((unit, drv))
        total_fleet = len(all_jobs)
        if only_set and not all_jobs:
            _status(running=False, error="Mashina GPS da topilmadi", date=date_str, message="Xato")
            return {"ok": False, "error": "Mashina GPS da topilmadi", "date": date_str, "cars": 0}

        prev = office.get_report(date_str)
        prev_cars = {}
        if isinstance(prev, dict) and isinstance(prev.get("cars"), dict):
            prev_cars = dict(prev.get("cars") or {})

        # force=True: eng ESKI syncedAt birinchi (hammasini birdan tozalamaymiz —
        # aks holda 90s budgetda faqat bir nechtasi yangilanib, Oxirgi chalkashardi).
        # force=False: faqat syncedAt yo'q mashinalar.
        cars = dict(prev_cars)

        def _car_in_only(car_key, row=None):
            if not only_set:
                return True
            if compact_car(car_key) in only_set:
                return True
            if isinstance(row, dict) and compact_car(row.get("car")) in only_set:
                return True
            return False

        if force:
            jobs = sorted(
                list(all_jobs),
                key=lambda ud: int(
                    (cars.get(ud[1]["car"]) or {}).get("syncedAt") or 0
                ),
            )
            if only_set:
                jobs = [ud for ud in jobs if compact_car(ud[1].get("car")) in only_set]
        else:
            jobs = [
                (u, d)
                for u, d in all_jobs
                if not (isinstance(cars.get(d["car"]), dict) and cars[d["car"]].get("syncedAt"))
            ]

        if max_cars and max_cars > 0 and len(jobs) > max_cars:
            jobs = jobs[:max_cars]

        if not jobs:
            km_r = run_km_refresh("skip")
            km_n = int((km_r or {}).get("updated") or 0)
            synced_n = sum(1 for r in cars.values() if isinstance(r, dict) and r.get("syncedAt"))
            _status(
                running=False,
                cars=len(cars),
                error="",
                date=date_str,
                message=("Km yangilandi (%d)" % km_n) if km_n else "Tekshirildi — ma'lumot yangi",
                fetched=synced_n,
                total=total_fleet,
                touch_last_sync=True,
            )
            return {
                "ok": True,
                "date": date_str,
                "cars": len(cars),
                "fetched": synced_n,
                "total": total_fleet,
                "partial": synced_n < total_fleet,
                "errors": [],
                "skipped": True,
                "kmUpdated": km_n,
            }

        def fetch_one(unit, drv):
            # Bitta mashina / bitta worker — qo'shimcha login yo'q (504 tezligi)
            wc = client if workers_n <= 1 else client.clone_session()
            chrono = wc.get_chronology(unit["id"], date_str)
            raw_stops = chrono.get("stops") or []
            stats = dict(chrono.get("stats") or {})
            points = chrono.get("points") or []
            return drv, raw_stops, stats, points

        unit_rows = []
        errors = []
        workers_n = 1 if (max_cars and max_cars <= 2) else (2 if (budget is not None and parallel and len(jobs) > 1) else (4 if parallel and len(jobs) > 1 else 1))
        workers = workers_n
        _status(
            running=True,
            date=date_str,
            message="Yuklanmoqda (%d/%d)..." % (len(jobs), total_fleet),
        )

        if workers == 1:
            for unit, drv in jobs:
                if left() < 3:
                    break
                try:
                    unit_rows.append(fetch_one(unit, drv))
                except Exception as e:
                    errors.append("%s: %s" % (drv.get("car") or "?", str(e)[:80]))
        else:
            with ThreadPoolExecutor(max_workers=workers) as pool:
                futs = {pool.submit(fetch_one, u, d): d for u, d in jobs}
                for fut in as_completed(futs):
                    drv_meta = futs[fut]
                    if left() < 3:
                        for f in futs:
                            f.cancel()
                        break
                    try:
                        unit_rows.append(fut.result())
                    except Exception as e:
                        errors.append("%s: %s" % ((drv_meta or {}).get("car") or "?", str(e)[:80]))

        # Vercel bo'laklarida geozona o'rganishni o'tkazib yuborish — vaqt tejash
        if budget is None and left() > 5:
            anchors = pharmacy_anchors(pharmacies, zones)
            anchor_pharmacies(pharmacies, None, anchors)
            for row in unit_rows:
                drv, raw_stops = row[0], row[1]
                stops = enrich_stops(raw_stops, drv["car"], pharm_index, pharmacies, zones=zones)
                learn_geozones_from_stops(pharmacies, drv["car"], stops, anchors)
            learn_geozones_from_reviews(pharmacies, office.reviews(date_str) or {}, anchors)
            if any(isinstance(p, dict) and p.get("lat") is not None for p in pharmacies):
                save_learned_geozones(office, pharmacies)
                pharmacies = office.pharmacies()
                pharm_index = build_pharm_index(drivers, pharmacies)

        reviews = office.reviews(date_str) or {}
        done = 0
        patched = {}
        for row in unit_rows:
            drv, raw_stops, stats = row[0], row[1], row[2]
            points = row[3] if len(row) > 3 else []
            stops = enrich_stops(raw_stops, drv["car"], pharm_index, pharmacies, zones=zones)
            apply_review_problem_flags(stops, drv["car"], reviews)
            if not stats.get("stoyanok"):
                stats["stoyanok"] = len(stops)
            WialonClient.cleanup_stats(stats)
            analysis = analyze_data(stops, drv["car"], stats, drivers, pharmacies, reviews=reviews)
            cars[drv["car"]] = {
                "car": drv["car"],
                "driver": drv,
                "date": date_str,
                "stats": stats,
                "stops": stops,
                "points": points if isinstance(points, list) else [],
                "analysis": analysis,
                "syncedAt": int(time.time()),
                "clockTz": CLOCK_TZ,
            }
            cars[drv["car"]].pop("stale", None)
            patched[drv["car"]] = cars[drv["car"]]
            done += 1

        synced_n = sum(1 for r in cars.values() if isinstance(r, dict) and r.get("syncedAt"))
        partial = synced_n < total_fleet
        # Faqat shu run da yangilangan plate lar — boshqa yozuvchilar bilan race kamayadi
        if patched:
            office.save_report(date_str, patched, saved_by=saved_by, mode="merge")
        # Kun davomida km o'sadi — Boomerang «Пробег в поездках» ni qayta yozamiz
        km_r = run_km_refresh("after")
        km_n = int((km_r or {}).get("updated") or 0)
        err_txt = ("; ".join(errors[:5]) + ("…" if len(errors) > 5 else "")) if errors else ""
        if partial and not err_txt:
            err_txt = "Qisman: %d/%d mashina" % (synced_n, total_fleet)
        msg = (
            ("Qisman yangilandi %d/%d — davom etadi" % (synced_n, total_fleet))
            if partial
            else ("Yangilandi %d/%d" % (done, total_fleet) if done else ("Tayyor %d/%d" % (synced_n, total_fleet)))
        )
        if km_n:
            msg = ("Km+%d · " % km_n) + msg
        _status(
            running=False,
            cars=len(cars),
            error=err_txt[:200] if partial else "",
            date=date_str,
            message=msg,
            fetched=synced_n,
            total=total_fleet,
            # Oxirgi har urinishda yangilansin (bo'sh chunk bo'lsa ham)
            touch_last_sync=True,
        )
        return {
            "ok": done > 0 or synced_n > 0 or km_n > 0,
            "date": date_str,
            "cars": len(cars),
            "fetched": synced_n,
            "chunk": done,
            "total": total_fleet,
            "partial": partial,
            "errors": errors[:20],
            "kmUpdated": km_n,
        }
    except Exception as e:
        _status(running=False, error=str(e)[:200], date=date_str, message="Xato")
        return {"ok": False, "error": str(e)}
