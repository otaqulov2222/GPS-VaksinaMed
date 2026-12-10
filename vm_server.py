#!/usr/bin/env python3
"""
VaksinaMed GPS Monitor — HTTP server
Auth (Admin Pro / Admin / Haydovchi) + GPS proxy + statik fayllar
"""

import hashlib
import hmac
import json
import os
import re
import secrets
import socketserver
import sys
import threading
import time
import argparse
import posixpath
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import mimetypes

mimetypes.add_type("application/manifest+json", ".webmanifest")

try:
    from zoneinfo import ZoneInfo

    TZ_TASHKENT = ZoneInfo("Asia/Tashkent")
except Exception:
    TZ_TASHKENT = timezone(timedelta(hours=5))

PORT = int(os.environ.get("PORT", "8080"))
DIRECTORY = os.path.dirname(os.path.abspath(__file__))
COOKIE = "vm_sid"
SESSION_TTL = 12 * 3600
SESSION_PERSIST_INTERVAL = 120
SEED_USER = "adminpro"
DEFAULT_SEED_PASS = "AdminPro@2026"
SEED_PASS = os.environ.get("VM_SEED_PASS", DEFAULT_SEED_PASS)
SEED_VIEWER_USER = "kuzatuvchi"
DEFAULT_SEED_VIEWER_PASS = "Kuzatuv@2026"
SEED_VIEWER_PASS = os.environ.get("VM_VIEWER_PASS", DEFAULT_SEED_VIEWER_PASS)
VIEWER_ROLE = "viewer"
SESSIONS_KEY = "auth:sessions"
SESSION_TOMBS_KEY = "auth:session_tombs"

PUBLIC_PATHS = {
    "/login.html",
    "/login",
    "/favicon.ico",
    "/site.webmanifest",
    "/manifest.webmanifest",
    "/sw.js",
    "/offline.html",
    "/offline",
}
PUBLIC_PREFIX = ("/fonts/", "/logo/", "/assets/", "/vendor/")
# Frontend assetlar — cookie kutmasdan yuklansin (eski kesh / auth race yo'qoladi)
PUBLIC_STATIC_EXT = {
    ".js",
    ".css",
    ".map",
    ".woff",
    ".woff2",
    ".svg",
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".ico",
    ".webmanifest",
}
BLOCKED_EXT = {".py", ".pyc", ".bat", ".sh", ".ps1", ".md", ".txt", ".env", ".log", ".sqlite", ".db", ".pem", ".key"}
BLOCKED_DIRS = {
    "data",
    "agent-transcripts",
    "scripts",
    "tests",
    "secrets",
    "node_modules",
    "__pycache__",
    "kunlik kiritish uchun malumotlar",
    "yunalishlar dorixona mashina",
}
BLOCKED_NAMES = {
    "users.json",
    "vm_server.py",
    "start.bat",
    "office-seed.json",
    ".env",
    ".env.example",
    "requirements.txt",
    "runtime.txt",
    "procfile",
    "render.yaml",
    "gps_sync.py",
    "hr_api.py",
    "hr_logistics.py",
    "support_ai.py",
    "hr-api.md",
    "hr-logistika-ulash.md",
}
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
ATT_EXEMPT_MSG = "Siz davomat ro'yxatiga kiritilmagansiz — Keldim/Ketdim belgilash shart emas"
ATT_EXEMPT_STAFF_MSG = "Bu xodim davomatdan ozod qilingan (Admin panel → Foydalanuvchilar)"
MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")
PLACE_STOP_LIMIT = 4000

# Toza URL: /fuel → fuel.html (brauzerda .html ko‘rinmasin)
PAGE_FILE = {
    "/fuel": "fuel.html",
    "/live": "live.html",
    "/chek": "index.html",
    "/attendance": "attendance.html",
    "/davomat": "attendance.html",
    "/admin": "admin.html",
    "/audit": "audit.html",
    "/driver": "driver.html",
    "/profile": "profile.html",
    "/login": "login.html",
    "/offline": "offline.html",
}
HTML_CANONICAL = {
    "fuel.html": "/fuel",
    "live.html": "/live",
    "attendance.html": "/attendance",
    "admin.html": "/admin",
    "audit.html": "/audit",
    "driver.html": "/driver",
    "profile.html": "/profile",
    "login.html": "/login",
    "index.html": "/",
}

# Deploy/kesh tekshiruvi — /api/health da ko'rinadi
VM_BUILD = "m178"

# Login brute-force himoya (IP bo'yicha)
_LOGIN_FAILS = {}
_LOGIN_RL_LOCK = threading.Lock()
_LOGIN_MAX_FAILS = 8
_LOGIN_WINDOW_SEC = 15 * 60
_LOGIN_LOCK_SEC = 15 * 60


def is_production():
    return bool(
        os.environ.get("RENDER")
        or os.environ.get("VERCEL")
        or os.environ.get("VERCEL_ENV")
        or os.environ.get("VM_PRODUCTION") == "1"
    )


def is_serverless():
    return bool(os.environ.get("VERCEL") or os.environ.get("VERCEL_ENV"))


def run_bg(fn):
    """Vercel da fon thread ishlamaydi — muhim vazifalarni sinxron bajaradi."""
    if is_serverless():
        try:
            fn()
        except Exception as e:
            print("[bg]", e)
    else:
        threading.Thread(target=fn, daemon=True).start()


def production_checks():
    if not is_production():
        return
    if SEED_PASS == DEFAULT_SEED_PASS:
        print(
            "  [DIQQAT] VM_SEED_PASS default parol — server Environment da kuchli parol qo'ying.\n"
            "  Admin Pro login: adminpro"
        )
    if SEED_VIEWER_PASS == DEFAULT_SEED_VIEWER_PASS:
        print(
            "  [DIQQAT] VM_VIEWER_PASS default — Environment da alohida kuzatuvchi paroli qo'ying."
        )
    if not (os.environ.get("DATABASE_URL") or "").strip():
        plat = "Vercel + Neon" if is_serverless() else "Render"
        print(
            f"  [DIQQAT] DATABASE_URL yo'q — ma'lumotlar saqlanmaydi.\n"
            f"  {plat}: Neon PostgreSQL connection string qo'ying (pooler URL tavsiya etiladi)."
        )
    if is_serverless() and not (os.environ.get("CRON_SECRET") or "").strip():
        print("  [DIQQAT] CRON_SECRET yo'q — Vercel Cron GPS sync himoyasiz bo'ladi.")


def _is_default_seed_password(username, password):
    """Productionda default seed parol bilan kirishni aniqlash."""
    u = (username or "").strip().lower()
    p = password or ""
    if u == SEED_USER.lower() and p == DEFAULT_SEED_PASS and SEED_PASS == DEFAULT_SEED_PASS:
        return True
    if (
        u == SEED_VIEWER_USER.lower()
        and p == DEFAULT_SEED_VIEWER_PASS
        and SEED_VIEWER_PASS == DEFAULT_SEED_VIEWER_PASS
    ):
        return True
    return False


def _login_rate_ok(ip):
    ip = (ip or "unknown").strip() or "unknown"
    now = time.time()
    with _LOGIN_RL_LOCK:
        bag = _LOGIN_FAILS.get(ip) or {"fails": [], "locked_until": 0}
        if bag.get("locked_until", 0) > now:
            left = int(bag["locked_until"] - now)
            return False, f"Juda ko'p urinish. {left} soniyadan keyin qayta urining"
        fails = [t for t in bag.get("fails") or [] if now - t < _LOGIN_WINDOW_SEC]
        bag["fails"] = fails
        _LOGIN_FAILS[ip] = bag
        return True, None


def _login_rate_fail(ip):
    ip = (ip or "unknown").strip() or "unknown"
    now = time.time()
    with _LOGIN_RL_LOCK:
        bag = _LOGIN_FAILS.get(ip) or {"fails": [], "locked_until": 0}
        fails = [t for t in bag.get("fails") or [] if now - t < _LOGIN_WINDOW_SEC]
        fails.append(now)
        bag["fails"] = fails
        if len(fails) >= _LOGIN_MAX_FAILS:
            bag["locked_until"] = now + _LOGIN_LOCK_SEC
            bag["fails"] = []
        _LOGIN_FAILS[ip] = bag


def _login_rate_ok_clear(ip):
    ip = (ip or "unknown").strip() or "unknown"
    with _LOGIN_RL_LOCK:
        _LOGIN_FAILS.pop(ip, None)
YEAR_RE = re.compile(r"^\d{4}$")
STAFF_ROLES = ("admin_pro", "admin")
OPS_READ_ROLES = ("admin_pro", "admin", "viewer")


def is_staff(sess):
    return bool(sess) and sess.get("role") in STAFF_ROLES


def is_viewer(sess):
    return bool(sess) and sess.get("role") == VIEWER_ROLE


def can_ops_read(sess):
    """Dashboard / Live / Fuel / Davomat hisobotlarini ko'rish."""
    return bool(sess) and sess.get("role") in OPS_READ_ROLES


def is_driver(sess):
    return bool(sess) and sess.get("role") == "driver"


def is_admin_pro(sess):
    return bool(sess) and sess.get("role") == "admin_pro"


def compact_plate(plate):
    return re.sub(r"\s+", "", str(plate or "").upper())


from person_names import (  # noqa: E402
    is_patronymic_token,
    normalize_person_name,
    short_from_person_name,
)


def retired_plates():
    try:
        from gps_sync import retired_plates as _retired

        return _retired(DIRECTORY)
    except Exception:
        return frozenset()


def overlay_fleet_driver_names(users):
    """NARX/fuel_meta joriy haydovchi ismini user.name ustiga qo'yish (nusxa)."""
    users = list(users or [])
    try:
        if not OFFICE:
            return users
        vehicles = (OFFICE.fuel_meta() or {}).get("vehicles") or {}
        if not isinstance(vehicles, dict):
            return users
        by_car = {}
        for plate, rec in vehicles.items():
            if not isinstance(rec, dict):
                continue
            nm = normalize_person_name(rec.get("name") or "")
            if not nm:
                continue
            by_car[compact_plate(plate)] = nm
        if not by_car:
            return users
        out = []
        for u in users:
            row = dict(u) if isinstance(u, dict) else u
            if isinstance(row, dict) and row.get("role") == "driver":
                ck = compact_plate(row.get("car"))
                if ck and ck in by_car:
                    row = dict(row)
                    row["name"] = by_car[ck]
                    row["nameFromFleet"] = True
            out.append(row)
        return out
    except Exception:
        return users


def attendance_roster(users):
    """Davomat ro'yxati: parkdan chiqarilgan mashina haydovchilari va ozod/tizim userlarisiz."""
    retired = retired_plates()
    users = [
        u for u in (users or [])
        if not (u.get("role") == "driver" and compact_plate(u.get("car")) in retired)
    ]
    if ATTENDANCE and hasattr(ATTENDANCE, "roster_users"):
        users = ATTENDANCE.roster_users(users)
    return overlay_fleet_driver_names(users)


def car_users(plate, users=None):
    """Mashinaga biriktirilgan faol haydovchi(lar)."""
    import departure

    key = compact_plate(plate)
    num = departure.plate_number(plate)
    if not key:
        return []
    users = users if users is not None else (STORE.list_users() if STORE else [])
    exact = [u for u in users if u.get("active", True) and u.get("car") and compact_plate(u.get("car")) == key]
    if exact:
        return exact
    return [
        u for u in users
        if u.get("active", True) and u.get("car") and departure.plate_number(u.get("car")) == num
    ]


DEPART_ABSENT_REASON = {"absent": "Haydovchi davomatda: kelmagan", "vacation": "Haydovchi davomatda: ta'tilda"}


def departure_excuse(date, plate):
    if not ATTENDANCE:
        return None
    for u in car_users(plate):
        urec = ATTENDANCE.user_day(date, str(u.get("id"))) or {}
        reason = DEPART_ABSENT_REASON.get(str(urec.get("statusOverride") or "").strip().lower())
        if reason:
            return reason
    return None


def departures_for_users(users, dates):
    """{userId: {date: holat}} — yuk chiqishi kuzatiladigan mashina haydovchilari uchun."""
    if not DEPARTURES or not users or not dates:
        return {}
    rule = DEPARTURES.rule()
    if not rule.get("enabled"):
        return {}
    import departure

    tracked = [u for u in users if u.get("car") and departure.is_tracked(u.get("car"), rule)]
    if not tracked:
        return {}
    months = sorted({d[:7] for d in dates})
    by_plate = {}
    for m in months:
        for p in (DEPARTURES.month(m).get("plates") or {}).values():
            slot = by_plate.setdefault(p.get("num"), {})
            for d in p.get("days") or []:
                slot[d.get("date")] = d
    want = set(dates)
    out = {}
    for u in tracked:
        days = by_plate.get(departure.plate_number(u.get("car"))) or {}
        picked = {d: v for d, v in days.items() if d in want}
        if picked:
            out[str(u.get("id"))] = {
                "plate": u.get("car"),
                "days": picked,
                "summary": departure.summarize(list(picked.values())),
            }
    return out


def normalize_due_ymd(v):
    s = str(v or "").strip()
    if not s:
        return ""
    if re.match(r"^\d{4}-\d{2}-\d{2}$", s):
        return s
    m = re.match(r"^(\d{1,2})[./](\d{1,2})[./](\d{4})$", s)
    if m:
        try:
            return f"{m.group(3)}-{int(m.group(2)):02d}-{int(m.group(1)):02d}"
        except Exception:
            return ""
    return ""


def find_by_plate(mapping, plate):
    if not isinstance(mapping, dict):
        return None, None
    if plate in mapping:
        return plate, mapping[plate]
    want = compact_plate(plate)
    if not want:
        return None, None
    for k, v in mapping.items():
        if compact_plate(k) == want:
            return k, v
    return None, None


def home_for(sess):
    if is_driver(sess):
        return "/driver?vm=%s" % VM_BUILD
    # Eski login.html ham shu URL ga o'tadi (d.redirect)
    return "/?vm=%s&t=%d" % (VM_BUILD, int(time.time()))


def as_num(v, default=0.0):
    try:
        x = float(str(v).replace(",", ".").strip() or default)
    except (TypeError, ValueError):
        return float(default)
    if x != x or abs(x) > 1e10:
        return float(default)
    return x

ALLOWED_GPS_HOSTS = [
    "bms1.gpsavto.uz",
    "hosting.wialon.com",
    "hst-api.wialon.com",
]


def normalize_gps_host(host):
    """Faqat ishonchli Boomerang host. test.* → bms1."""
    h = str(host or "").strip() or "http://bms1.gpsavto.uz"
    if not re.match(r"^https?://", h, re.I):
        h = "http://" + h
    h = h.rstrip("/")
    try:
        from urllib.parse import urlparse

        p = urlparse(h)
        name = (p.hostname or "").lower()
    except Exception:
        name = ""
    if name in ("test.gpsavto.uz", "gpsavto.uz", "www.gpsavto.uz"):
        return "http://bms1.gpsavto.uz"
    if name and name not in ALLOWED_GPS_HOSTS:
        return "http://bms1.gpsavto.uz"
    return h


def now_ts():
    return int(time.time())


def iso_now():
    """Toshkent (UTC+5), offset bilan — brauzer chalkashmasin."""
    return datetime.now(TZ_TASHKENT).strftime("%Y-%m-%dT%H:%M:%S+05:00")


def hash_pw(password, salt=None):
    salt = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt.encode("utf-8"), 150000
    )
    return salt, dk.hex()


def verify_pw(password, salt, hexhash):
    if not password or not salt or not hexhash:
        return False
    _, h = hash_pw(password, salt)
    return hmac.compare_digest(h, hexhash)


def new_id(prefix):
    return prefix + "_" + secrets.token_hex(6)


try:
    import psycopg
except ImportError:
    psycopg = None


def normalize_dsn(url):
    url = (url or "").strip()
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://") :]
    # GitHub Actions / ba'zi clientlarda channel_binding xato beradi
    if "channel_binding=" in url:
        parts = []
        for p in url.split("&"):
            if p.lower().startswith("channel_binding="):
                continue
            parts.append(p)
        url = "&".join(parts)
        if url.endswith("?") or url.endswith("&"):
            url = url.rstrip("?&")
    return url


class FilePersist:
    kind = "file"
    durable = False

    def __init__(self, root):
        self.root = os.path.join(root, "data", "kv")
        os.makedirs(self.root, exist_ok=True)
        # Global lock o'rniga per-key — GPS yozayotganda UI o'qishni bloklamaslik
        self._meta_lock = threading.Lock()
        self._key_locks = {}
        self.lock = self._meta_lock  # eski kod/kompat

    def _path(self, key):
        if not re.match(r"^[A-Za-z0-9:._-]+$", key or ""):
            raise ValueError("Noto'g'ri kalit")
        return os.path.join(self.root, key.replace(":", "__") + ".json")

    def _key_lock(self, key):
        with self._meta_lock:
            lk = self._key_locks.get(key)
            if lk is None:
                lk = threading.Lock()
                self._key_locks[key] = lk
            return lk

    def get(self, key, default=None):
        # Atomic os.replace — o'qish yozuvni kutmasin (parallel API tezlashadi)
        path = self._path(key)
        if not os.path.isfile(path):
            return default
        try:
            with open(path, "r", encoding="utf-8") as f:
                return json.load(f)
        except (OSError, json.JSONDecodeError):
            return default

    def put(self, key, value):
        path = self._path(key)
        tmp = path + ".tmp"
        # indent= Python C-encoderni o'chiradi (katta bloblar 5-10x sekin) — ixcham yozamiz
        raw = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
        with self._key_lock(key):
            with open(tmp, "w", encoding="utf-8") as f:
                f.write(raw)
            os.replace(tmp, path)

    def keys(self, prefix=""):
        out = []
        try:
            names = os.listdir(self.root)
        except OSError:
            return out
        for name in names:
            if not name.endswith(".json"):
                continue
            key = name[:-5].replace("__", ":")
            if key.startswith(prefix):
                out.append(key)
        return out


class PgPersist:
    kind = "postgres"
    durable = True

    def __init__(self, dsn):
        if psycopg is None:
            raise RuntimeError("psycopg o'rnatilmagan. pip install -r requirements.txt")
        self.dsn = normalize_dsn(dsn)
        self.lock = threading.Lock()
        self._conn = None
        self._ensure_schema()

    def _connect(self):
        return psycopg.connect(self.dsn, autocommit=True, connect_timeout=15)

    def _ensure_schema(self):
        conn = self._connect()
        try:
            with conn.cursor() as cur:
                cur.execute(
                    "CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)"
                )
        finally:
            conn.close()

    def _close_conn(self):
        if self._conn is not None:
            try:
                self._conn.close()
            except Exception:
                pass
            self._conn = None

    def _get_conn(self):
        if self._conn is None or getattr(self._conn, "closed", False):
            self._conn = self._connect()
        return self._conn

    def _with_conn(self, fn):
        with self.lock:
            conn = self._get_conn()
            try:
                return fn(conn)
            except Exception:
                self._close_conn()
                raise

    def get(self, key, default=None):
        def run(conn):
            with conn.cursor() as cur:
                cur.execute("SELECT v FROM kv WHERE k = %s", (key,))
                row = cur.fetchone()
                if not row:
                    return default
                try:
                    return json.loads(row[0])
                except json.JSONDecodeError:
                    return default

        return self._with_conn(run)

    def put(self, key, value):
        raw = json.dumps(value, ensure_ascii=False)

        def run(conn):
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO kv (k, v) VALUES (%s, %s)
                    ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v
                    """,
                    (key, raw),
                )

        last_err = None
        for attempt in range(3):
            try:
                self._with_conn(run)
                return
            except Exception as e:
                last_err = e
                self._close_conn()
                if attempt < 2:
                    time.sleep(0.15 * (attempt + 1))
        raise last_err

    def keys(self, prefix=""):
        like = prefix.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"

        def run(conn):
            with conn.cursor() as cur:
                cur.execute("SELECT k FROM kv WHERE k LIKE %s ESCAPE '\\'", (like,))
                return [r[0] for r in cur.fetchall()]

        return self._with_conn(run)


class DualPersist:
    """Postgres asosiy + lokal fayl zaxira — DB uzilsa ham diskda qoladi."""

    kind = "postgres+file"
    durable = True

    def __init__(self, primary, mirror):
        self.primary = primary
        self.mirror = mirror

    def get(self, key, default=None):
        try:
            v = self.primary.get(key, None)
            if v is not None:
                return v
        except Exception as e:
            print("[WARN] postgres get:", e)
        try:
            v = self.mirror.get(key, None)
            if v is not None:
                return v
        except Exception as e:
            print("[WARN] file get:", e)
        return default

    def put(self, key, value):
        self.primary.put(key, value)
        try:
            self.mirror.put(key, value)
        except Exception as e:
            print("[WARN] file mirror put:", e)

    def keys(self, prefix=""):
        out = set()
        try:
            out.update(self.primary.keys(prefix) or [])
        except Exception as e:
            print("[WARN] postgres keys:", e)
        try:
            out.update(self.mirror.keys(prefix) or [])
        except Exception as e:
            print("[WARN] file keys:", e)
        return sorted(out)


def make_persist(root):
    persist_root = (os.environ.get("PERSIST_DIR") or "").strip() or root
    url = (os.environ.get("DATABASE_URL") or "").strip()
    if url:
        pg = PgPersist(url)
        file_p = FilePersist(persist_root)
        persist = DualPersist(pg, file_p)
        users_file = os.path.join(root, "data", "users.json")
        if persist.get("users") is None and os.path.isfile(users_file):
            try:
                with open(users_file, "r", encoding="utf-8") as f:
                    persist.put("users", json.load(f))
                print("[OK] users.json bazaga ko'chirildi")
            except (OSError, json.JSONDecodeError):
                pass
        print("[OK] Saqlash: PostgreSQL + lokal zaxira — ma'lumotlar ikki joyda")
        return persist
    print("[OK] Saqlash: lokal fayl (production uchun DATABASE_URL / Neon qo'ying)")
    # Render’da deploydan keyin ham qoladigan disk (volume) bo‘lsa, uni shu yerga ulab qo‘ying.
    # Agar PERSIST_DIR berilmasa, eski holatdagi workspace ichidagi lokal fayl ishlaydi.
    return FilePersist(persist_root)


def upgrade_report_cars_clock(cars):
    """clockTz belgisiz yozuv (eski sync / eski brauzer, UTC soat) — Toshkent soatiga. O'zgargan bo'lsa True."""
    if not isinstance(cars, dict):
        return False
    import gps_sync

    changed = False
    for rec in cars.values():
        changed = gps_sync.upgrade_record_clock(rec) or changed
    return changed


class AuthStore:
    def __init__(self, persist):
        self.persist = persist
        self.lock = threading.Lock()
        self.sessions = {}
        # Vercel: boshqa instance logout qilganda merge qayta tiklamasligi uchun
        self._removed_sids = set()
        self.seeded = False
        self._users_cache = None
        self._load_sessions()
        self._ensure()

    def _sessions_alive(self, raw):
        t = now_ts()
        tombs = self._tombstones()
        cleaned = {}
        if not isinstance(raw, dict):
            return cleaned
        for sid, sess in raw.items():
            if not isinstance(sess, dict):
                continue
            if sid in self._removed_sids or sid in tombs:
                continue
            if t - int(sess.get("last_seen") or 0) <= SESSION_TTL:
                cleaned[sid] = sess
        return cleaned

    def _tombstones(self):
        """Logout qilingan sid lar — boshqa instance qayta yozmasin."""
        raw = self.persist.get(SESSION_TOMBS_KEY, {})
        if not isinstance(raw, dict):
            return {}
        t = now_ts()
        out = {}
        for sid, ts in raw.items():
            try:
                when = int(ts)
            except (TypeError, ValueError):
                continue
            if t - when <= SESSION_TTL:
                out[str(sid)] = when
        return out

    def _load_sessions(self):
        raw = self.persist.get(SESSIONS_KEY, {})
        self.sessions = self._sessions_alive(raw)

    def _hydrate_session(self, sid):
        """Serverless: boshqa instance yaratgan sessiyani DB dan olish."""
        if not sid or sid in self._removed_sids:
            return None
        if sid in self._tombstones():
            self.sessions.pop(sid, None)
            return None
        if sid in self.sessions:
            return self.sessions.get(sid)
        self._pull_all_sessions()
        return self.sessions.get(sid)

    def _pull_all_sessions(self):
        """DB dagi barcha tirik sessiyalarni xotiraga birlashtirish."""
        tombs = self._tombstones()
        for sid in tombs:
            self.sessions.pop(sid, None)
        raw = self.persist.get(SESSIONS_KEY, {})
        alive = self._sessions_alive(raw)
        for sid, sess in alive.items():
            local = self.sessions.get(sid)
            if not local or int(sess.get("last_seen") or 0) >= int(
                local.get("last_seen") or 0
            ):
                self.sessions[sid] = sess
        return alive

    def _save_sessions(self):
        """DB bilan birlashtirib saqlash — multi-instance sessiyani o'chirmaslik."""
        try:
            tombs = self._tombstones()
            for sid in list(self._removed_sids):
                tombs[sid] = now_ts()
            raw = self.persist.get(SESSIONS_KEY, {})
            merged = {}
            if isinstance(raw, dict):
                t = now_ts()
                for sid, sess in raw.items():
                    if not isinstance(sess, dict):
                        continue
                    if sid in tombs or sid in self._removed_sids:
                        continue
                    if t - int(sess.get("last_seen") or 0) <= SESSION_TTL:
                        merged[sid] = sess
            for sid in tombs:
                merged.pop(sid, None)
                self.sessions.pop(sid, None)
            for sid, sess in self.sessions.items():
                if not isinstance(sess, dict) or sid in tombs:
                    continue
                other = merged.get(sid)
                if not other or int(sess.get("last_seen") or 0) >= int(
                    other.get("last_seen") or 0
                ):
                    merged[sid] = sess
            self.sessions = merged
            self.persist.put(SESSIONS_KEY, merged)
            self.persist.put(SESSION_TOMBS_KEY, tombs)
            self._removed_sids.clear()
        except Exception as e:
            print("[WARN] Sessiya saqlanmadi:", e)

    def persist_info(self):
        return {"kind": self.persist.kind, "durable": bool(self.persist.durable)}

    def _ensure(self):
        if self.persist.get("users") is None:
            salt, pw_hash = hash_pw(SEED_PASS)
            data = {
                "users": [
                    {
                        "id": "u_adminpro",
                        "username": SEED_USER,
                        "name": "Admin Pro",
                        "role": "admin_pro",
                        "password_salt": salt,
                        "password_hash": pw_hash,
                        "password_plain": SEED_PASS,
                        "active": True,
                        "protected": True,
                        "created_at": iso_now(),
                        "last_login": None,
                    }
                ],
                "audit": [
                    {
                        "t": iso_now(),
                        "act": "seed",
                        "who": "system",
                        "detail": "Admin Pro yaratildi",
                    }
                ],
            }
            self._write(data)
            self.seeded = True
        self._ensure_viewer()

    def _ensure_viewer(self):
        """Faqat-ko'rish: kuzatuvchi — har ishga tushganda borligini kafolatlaydi."""
        with self.lock:
            data = self._read()
            for u in data.get("users") or []:
                if not isinstance(u, dict):
                    continue
                if str(u.get("username") or "").strip().lower() == SEED_VIEWER_USER:
                    changed = False
                    if u.get("role") != VIEWER_ROLE:
                        u["role"] = VIEWER_ROLE
                        changed = True
                    if not u.get("active", True):
                        u["active"] = True
                        changed = True
                    if not u.get("protected"):
                        u["protected"] = True
                        changed = True
                    if changed:
                        self._write(data)
                    return
            salt, pw_hash = hash_pw(SEED_VIEWER_PASS)
            data.setdefault("users", []).append(
                {
                    "id": "u_kuzatuvchi",
                    "username": SEED_VIEWER_USER,
                    "name": "Kuzatuvchi",
                    "role": VIEWER_ROLE,
                    "password_salt": salt,
                    "password_hash": pw_hash,
                    "password_plain": SEED_VIEWER_PASS,
                    "active": True,
                    "protected": True,
                    "created_at": iso_now(),
                    "last_login": None,
                }
            )
            self._audit(
                data,
                "seed_viewer",
                "system",
                "Kuzatuvchi (faqat ko'rish) yaratildi",
            )
            self._write(data)
            self.viewer_seeded = True

    def _touch_session(self, sess, persist=True):
        sess["last_seen"] = now_ts()
        if not persist:
            return
        last = int(sess.get("_persisted_at") or 0)
        if now_ts() - last >= SESSION_PERSIST_INTERVAL:
            sess["_persisted_at"] = now_ts()
            self._save_sessions()

    def _read(self):
        # Vercel warm instance: eski _users_cache o'chirilgan haydovchini qaytarardi.
        # Serverlessda HAR safar Neon'dan o'qiymiz.
        if (not is_serverless()) and self._users_cache is not None:
            return self._users_cache
        data = self.persist.get("users")
        if not isinstance(data, dict):
            data = {"users": [], "audit": []}
        data.setdefault("users", [])
        data.setdefault("audit", [])
        # Nusxa — chaqiruvchi in-place o'zgartirsin, lekin keyingi so'rov DB dan qayta olsin
        if is_serverless():
            data = json.loads(json.dumps(data))
            self._users_cache = None
        else:
            self._users_cache = data
        return data

    def _write(self, data):
        if not isinstance(data, dict):
            data = {"users": [], "audit": []}
        data.setdefault("users", [])
        data.setdefault("audit", [])
        data["updatedAt"] = iso_now()
        self.persist.put("users", data)
        # Serverless: cache saqlamaymiz — boshqa instance bilan chalkashmasin
        if is_serverless():
            self._users_cache = None
        else:
            self._users_cache = data

    def _audit(self, data, act, who, detail=""):
        data.setdefault("audit", [])
        data["audit"].append(
            {"t": iso_now(), "act": act, "who": who, "detail": detail}
        )
        data["audit"] = data["audit"][-400:]

    def public_user(self, u, include_password=False):
        if not u:
            return None
        out = {
            "id": u["id"],
            "username": u["username"],
            "name": u.get("name") or u["username"],
            "role": u.get("role") or "admin",
            "car": u.get("car") or "",
            "carRetired": bool(
                (u.get("role") == "driver") and compact_plate(u.get("car")) in retired_plates()
            ),
            "active": bool(u.get("active", True)),
            "attendanceExempt": bool(u.get("attendance_exempt")),
            "protected": bool(u.get("protected")),
            "created_at": u.get("created_at"),
            "last_login": u.get("last_login"),
            "hasPassword": bool(u.get("password_hash")),
        }
        if include_password:
            plain = str(u.get("password_plain") or "")
            out["password"] = plain if plain else None
        return out

    def find_user(self, data, username=None, uid=None):
        for u in data.get("users", []):
            if uid and u.get("id") == uid:
                return u
            if username and u.get("username", "").lower() == username.lower():
                return u
        return None

    def login(self, username, password, ip, ua):
        with self.lock:
            data = self._read()
            user = self.find_user(data, username=username.strip() if username else "")
            if not user or not user.get("active", True):
                self._audit(data, "login_fail", username or "?", "login topilmadi yoki o'chirilgan")
                self._write(data)
                return None, "Login yoki parol noto'g'ri"
            if not verify_pw(password or "", user.get("password_salt"), user.get("password_hash")):
                self._audit(data, "login_fail", username, "parol xato")
                self._write(data)
                return None, "Login yoki parol noto'g'ri"
            sid = secrets.token_urlsafe(32)
            sess = {
                "id": sid,
                "user_id": user["id"],
                "username": user["username"],
                "name": user.get("name") or user["username"],
                "role": user.get("role") or "admin",
                "car": user.get("car") or "",
                "ip": ip,
                "ua": (ua or "")[:180],
                "created": now_ts(),
                "last_seen": now_ts(),
            }
            self.sessions[sid] = sess
            self._save_sessions()
            user["last_login"] = iso_now()
            self._audit(data, "login_ok", user["username"], ip)
            self._write(data)
            return sess, None

    def login_sso(self, username, ip, ua, source="hr_sso"):
        """Parolsiz sessiya — faqat HR Logistika bridge orqali (ruxsat tekshiruvi tashqarida)."""
        with self.lock:
            data = self._read()
            user = self.find_user(data, username=username.strip() if username else "")
            if not user or not user.get("active", True):
                self._audit(data, "sso_fail", username or "?", "user topilmadi")
                self._write(data)
                return None, "Foydalanuvchi topilmadi yoki o'chirilgan"
            role = user.get("role") or "admin"
            if role not in STAFF_ROLES:
                self._audit(data, "sso_fail", username, "staff emas")
                self._write(data)
                return None, "Faqat admin rollari uchun"
            sid = secrets.token_urlsafe(32)
            sess = {
                "id": sid,
                "user_id": user["id"],
                "username": user["username"],
                "name": user.get("name") or user["username"],
                "role": role,
                "car": user.get("car") or "",
                "ip": ip,
                "ua": (ua or "")[:180],
                "created": now_ts(),
                "last_seen": now_ts(),
                "sso": True,
                "sso_source": str(source or "hr_sso")[:40],
            }
            self.sessions[sid] = sess
            self._save_sessions()
            user["last_login"] = iso_now()
            self._audit(data, "sso_ok", user["username"], str(source or "hr_sso")[:40])
            self._write(data)
            return sess, None

    def logout(self, sid):
        with self.lock:
            if sid:
                self.sessions.pop(sid, None)
                self._removed_sids.add(sid)
            self._save_sessions()

    def get_session(self, sid):
        if not sid:
            return None
        with self.lock:
            sess = self.sessions.get(sid)
            if not sess:
                # Vercel Fluid: login boshqa instance da bo'lishi mumkin
                sess = self._hydrate_session(sid)
            if not sess:
                return None
            if now_ts() - int(sess.get("last_seen") or 0) > SESSION_TTL:
                self.sessions.pop(sid, None)
                self._removed_sids.add(sid)
                self._save_sessions()
                return None
            self._touch_session(sess)
            data = self._read()
            user = self.find_user(data, uid=sess["user_id"])
            if not user or not user.get("active", True):
                self.sessions.pop(sid, None)
                self._removed_sids.add(sid)
                self._save_sessions()
                return None
            sess["role"] = user.get("role") or "admin"
            sess["name"] = user.get("name") or user["username"]
            sess["car"] = user.get("car") or ""
            return sess

    def list_users(self, viewer_role=None):
        """Admin Pro — hammasi + parol. Admin — adminpro yashirin, qolganlar + parol."""
        with self.lock:
            data = self._read()
            out = []
            for u in data.get("users", []):
                if not isinstance(u, dict):
                    continue
                if viewer_role == "admin" and (
                    u.get("role") == "admin_pro" or u.get("protected")
                ):
                    continue
                # Admin Pro va Admin — foydalanuvchi parollarini ko'radi
                show_pw = viewer_role in ("admin_pro", "admin")
                out.append(self.public_user(u, include_password=show_pw))
            return out

    def is_attendance_exempt(self, uid):
        with self.lock:
            user = self.find_user(self._read(), uid=uid)
            if not user:
                return False
            if user.get("attendance_exempt"):
                return True
            return user.get("role") == "driver" and compact_plate(user.get("car")) in retired_plates()

    def can_manage(self, actor_role, target):
        if not target:
            return False
        # Admin Pro himoyalangan — hech kim o'chira/bloklay olmaydi
        if target.get("protected") or target.get("role") == "admin_pro":
            return False
        if actor_role == "admin_pro":
            return True
        # Oddiy admin: boshqa admin + haydovchi (adminpro ko'rinmaydi)
        if actor_role == "admin":
            return target.get("role") in ("admin", "driver", "viewer")
        return False

    def add_admin(self, actor, name, username, password):
        return self.add_user(actor, name, username, password, role="admin", car="")

    def add_user(self, actor, name, username, password, role="admin", car=""):
        username = (username or "").strip().lower()
        name = (name or "").strip()
        password = password or ""
        role = (role or "admin").strip()
        car = str(car or "").strip()[:32]
        if role not in ("admin", "driver", "viewer"):
            return None, "Rol noto'g'ri"
        if not username or len(username) < 3:
            return None, "Login kamida 3 belgi bo'lsin"
        if not all(c.isalnum() or c in "._-" for c in username):
            return None, "Login: faqat harf, raqam, . _ -"
        if len(password) < 6:
            return None, "Parol kamida 6 belgi bo'lsin"
        if role == "driver" and not car:
            return None, "Haydovchiga mashina biriktiring"
        if role == "viewer":
            car = ""
        if not name:
            name = username
        with self.lock:
            data = self._read()
            if self.find_user(data, username=username):
                return None, "Bu login band"
            if role == "driver":
                want = compact_plate(car)
                for u in data.get("users", []):
                    if u.get("role") == "driver" and compact_plate(u.get("car")) == want:
                        return None, "Bu mashinaga allaqachon login berilgan"
            salt, pw_hash = hash_pw(password)
            user = {
                "id": new_id("u"),
                "username": username,
                "name": name,
                "role": role,
                "car": car if role == "driver" else "",
                "password_salt": salt,
                "password_hash": pw_hash,
                "password_plain": password,
                "active": True,
                "protected": False,
                "created_at": iso_now(),
                "last_login": None,
            }
            data["users"].append(user)
            self._audit(data, "user_add", actor, "%s (%s)" % (username, role))
            self._write(data)
            return self.public_user(user, include_password=True), None

    def set_active(self, actor, uid, active, actor_role="admin_pro"):
        with self.lock:
            data = self._read()
            user = self.find_user(data, uid=uid)
            if not user:
                return None, "Foydalanuvchi topilmadi"
            if not self.can_manage(actor_role, user):
                return None, "Ruxsat yo'q"
            user["active"] = bool(active)
            if not active:
                for sid, s in list(self.sessions.items()):
                    if s["user_id"] == uid:
                        self.sessions.pop(sid, None)
                        self._removed_sids.add(sid)
                self._save_sessions()
            self._audit(data, "user_toggle", actor, f"{user['username']} active={user['active']}")
            self._write(data)
            return self.public_user(user), None

    def delete_user(self, actor, uid, actor_role="admin_pro"):
        with self.lock:
            data = self._read()
            user = self.find_user(data, uid=uid)
            if not user:
                return None, "Foydalanuvchi topilmadi"
            if not self.can_manage(actor_role, user):
                return None, "Ruxsat yo'q"
            uname = user.get("username") or uid
            data["users"] = [u for u in data["users"] if u.get("id") != uid]
            for sid, s in list(self.sessions.items()):
                if s.get("user_id") == uid:
                    self.sessions.pop(sid, None)
                    self._removed_sids.add(sid)
            self._save_sessions()
            self._audit(data, "user_del", actor, uname)
            self._write(data)
            # Tekshiruv: Neon'da hali ham qolgan bo'lsa — xato
            check = self.persist.get("users")
            if isinstance(check, dict):
                still = any(
                    isinstance(u, dict) and u.get("id") == uid
                    for u in (check.get("users") or [])
                )
                if still:
                    return None, "O'chirish bazaga yozilmadi — qayta urinib ko'ring"
            return True, None

    def update_user(self, actor, uid, body, actor_role="admin_pro"):
        """Ism, login, parol, mashina — admin panelda to'liq tahrirlash."""
        body = body if isinstance(body, dict) else {}
        with self.lock:
            data = self._read()
            user = self.find_user(data, uid=uid)
            if not user:
                return None, "Foydalanuvchi topilmadi"
            if not self.can_manage(actor_role, user):
                return None, "Ruxsat yo'q"

            name = body.get("name")
            if name is not None:
                name = str(name).strip()[:80]
                if not name:
                    return None, "Ism bo'sh bo'lmasin"
                user["name"] = name

            username = body.get("username")
            if username is not None:
                username = str(username).strip().lower()
                if len(username) < 3:
                    return None, "Login kamida 3 belgi bo'lsin"
                if not all(c.isalnum() or c in "._-" for c in username):
                    return None, "Login: faqat harf, raqam, . _ -"
                other = self.find_user(data, username=username)
                if other and other.get("id") != uid:
                    return None, "Bu login band"
                user["username"] = username

            password = body.get("password")
            if password is not None and str(password).strip() != "":
                password = str(password)
                if len(password) < 6:
                    return None, "Parol kamida 6 belgi bo'lsin"
                salt, pw_hash = hash_pw(password)
                user["password_salt"] = salt
                user["password_hash"] = pw_hash
                user["password_plain"] = password

            if user.get("role") == "driver" and "car" in body:
                car = str(body.get("car") or "").strip()[:32]
                if not car:
                    return None, "Haydovchiga mashina biriktiring"
                want = compact_plate(car)
                for u in data.get("users", []):
                    if (
                        u.get("id") != uid
                        and u.get("role") == "driver"
                        and compact_plate(u.get("car")) == want
                    ):
                        return None, "Bu mashinaga allaqachon login berilgan"
                user["car"] = car

            if "active" in body and body.get("active") is not None:
                user["active"] = bool(body.get("active"))
                if not user["active"]:
                    for sid, s in list(self.sessions.items()):
                        if s["user_id"] == uid:
                            self.sessions.pop(sid, None)
                            self._removed_sids.add(sid)
                    self._save_sessions()

            # Davomatdan ozod: Davomat ro'yxati/hisobotlarida ko'rinmaydi, boshqa bo'limlarda qoladi
            if "attendanceExempt" in body and body.get("attendanceExempt") is not None:
                user["attendance_exempt"] = bool(body.get("attendanceExempt"))

            self._audit(
                data,
                "user_edit",
                actor,
                "%s · %s%s" % (
                    user.get("username"),
                    user.get("role"),
                    " · davomatdan ozod" if user.get("attendance_exempt") else "",
                ),
            )
            self._write(data)
            # Sessiyadagi ism/login yangilansin
            for s in self.sessions.values():
                if s.get("user_id") == uid:
                    s["username"] = user["username"]
                    s["name"] = user.get("name") or user["username"]
                    s["car"] = user.get("car") or ""
            self._save_sessions()
            return self.public_user(user, include_password=True), None

    def reset_password(self, actor, uid, new_password, actor_role="admin_pro"):
        if len(new_password or "") < 6:
            return None, "Parol kamida 6 belgi bo'lsin"
        with self.lock:
            data = self._read()
            user = self.find_user(data, uid=uid)
            if not user:
                return None, "Foydalanuvchi topilmadi"
            # Admin Pro — himoyalangan hisob (shu jumladan o'zi)
            is_super_target = bool(user.get("protected") or user.get("role") == "admin_pro")
            if is_super_target:
                if actor_role != "admin_pro":
                    return None, "Ruxsat yo'q"
            elif not self.can_manage(actor_role, user):
                return None, "Ruxsat yo'q"
            salt, pw_hash = hash_pw(new_password)
            user["password_salt"] = salt
            user["password_hash"] = pw_hash
            user["password_plain"] = new_password
            for sid, s in list(self.sessions.items()):
                if s["user_id"] == uid:
                    self.sessions.pop(sid, None)
                    self._removed_sids.add(sid)
            self._save_sessions()
            self._audit(data, "pw_reset", actor, user["username"])
            self._write(data)
            return True, None

    def change_own_password(self, uid, old_pw, new_pw):
        if len(new_pw or "") < 6:
            return None, "Yangi parol kamida 6 belgi bo'lsin"
        with self.lock:
            data = self._read()
            user = self.find_user(data, uid=uid)
            if not user:
                return None, "Foydalanuvchi topilmadi"
            if not verify_pw(old_pw or "", user.get("password_salt"), user.get("password_hash")):
                return None, "Eski parol noto'g'ri"
            salt, pw_hash = hash_pw(new_pw)
            user["password_salt"] = salt
            user["password_hash"] = pw_hash
            user["password_plain"] = new_pw
            self._audit(data, "pw_self", user["username"], "")
            self._write(data)
            return True, None

    def list_sessions(self, viewer_role=None):
        with self.lock:
            self._pull_all_sessions()
            out = []
            t = now_ts()
            for s in self.sessions.values():
                if viewer_role == "admin" and s.get("role") == "admin_pro":
                    continue
                age = t - s["last_seen"]
                out.append(
                    {
                        "id": s["id"],
                        "username": s["username"],
                        "name": s["name"],
                        "role": s["role"],
                        "car": s.get("car") or "",
                        "ip": s.get("ip") or "",
                        "ua": s.get("ua") or "",
                        "created": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(s["created"])),
                        "last_seen": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(s["last_seen"])),
                        "online": age < 90,
                    }
                )
            out.sort(key=lambda x: (not x["online"], x["username"]))
            return out

    def kick(self, actor, sid, actor_role=None):
        with self.lock:
            s = self.sessions.get(sid) or self._hydrate_session(sid)
            if not s:
                return None, "Sessiya topilmadi"
            if actor_role == "admin" and s.get("role") == "admin_pro":
                return None, "Ruxsat yo'q"
            self.sessions.pop(sid, None)
            self._removed_sids.add(sid)
            self._save_sessions()
            data = self._read()
            self._audit(data, "kick", actor, s.get("username"))
            self._write(data)
            return True, None

    def audit(self, limit=80):
        with self.lock:
            data = self._read()
            rows = list(reversed(data.get("audit", [])))
            return rows[:limit]


def valid_date(s):
    return bool(s and DATE_RE.match(str(s)))


def to_float(v):
    if v is None or v == "":
        return None
    try:
        n = float(v)
    except (TypeError, ValueError):
        return None
    if n != n:
        return None
    return n


def clean_pharmacy(p):
    if not isinstance(p, dict):
        return None
    name = str(p.get("name") or "").strip()[:80]
    car = str(p.get("car") or "").strip()[:24]
    if not name or not car:
        return None
    rid = str(p.get("id") or "").strip()[:40] or ("ph_" + secrets.token_hex(4))
    radius = p.get("radiusM")
    try:
        radius = int(radius) if radius not in (None, "") else 120
    except (TypeError, ValueError):
        radius = 120
    radius = max(40, min(radius, 500))
    aliases = p.get("aliases") if isinstance(p.get("aliases"), list) else []
    aliases = [str(a).strip()[:60] for a in aliases if str(a).strip()][:12]
    nearby = []
    for n in p.get("nearby") if isinstance(p.get("nearby"), list) else []:
        n = str(n or "").strip()[:40]
        if n and n != rid and n not in nearby:
            nearby.append(n)
    # Bir hududdagi filiallar xaritada shu tartibda (chapdan o'ngga) chiziladi
    try:
        slot = int(p.get("slot")) if p.get("slot") not in (None, "") else None
    except (TypeError, ValueError):
        slot = None
    if slot is not None:
        slot = max(0, min(slot, 50))
    return {
        "id": rid,
        "car": car,
        "name": name,
        "lat": to_float(p.get("lat")),
        "lng": to_float(p.get("lng")),
        "radiusM": radius,
        "aliases": aliases,
        "nearby": nearby[:12],
        "slot": slot,
    }


def _pharmacy_identity_key(name):
    """Import gps_sync.pharmacy_key when available; fallback to simple fold."""
    try:
        from gps_sync import pharmacy_key as _pk

        return _pk(name) or ""
    except Exception:
        t = re.sub(r"[^a-z0-9]+", "", str(name or "").lower())
        for suf in ("filiali", "filial", "flial", "branch"):
            if t.endswith(suf) and len(t) > len(suf):
                return t[: -len(suf)]
        return t


def dedupe_pharmacies(items):
    """Bir dorixona = bitta mashina. Oxirgi yozuv g'olib; koordinata saqlanadi."""
    by_key = {}
    order = []
    for p in items or []:
        if not isinstance(p, dict):
            continue
        k = _pharmacy_identity_key(p.get("name"))
        if not k:
            # kalit yo'q bo'lsa ham id bo'yicha saqlaymiz
            k = "id:" + str(p.get("id") or secrets.token_hex(4))
        if k in by_key:
            old = by_key[k]
            merged = dict(p)
            if merged.get("lat") is None and old.get("lat") is not None:
                merged["lat"] = old.get("lat")
                merged["lng"] = old.get("lng")
            if not merged.get("radiusM") and old.get("radiusM"):
                merged["radiusM"] = old.get("radiusM")
            aliases = []
            for src in (old.get("aliases") or [], merged.get("aliases") or []):
                for a in src:
                    if a and a not in aliases:
                        aliases.append(a)
            # Eski nom alias sifatida (Shirin → Shirin filial o'tkazilsa)
            old_name = str(old.get("name") or "").strip()
            new_name = str(merged.get("name") or "").strip()
            if old_name and old_name.lower() != new_name.lower() and old_name not in aliases:
                aliases.append(old_name)
            merged["aliases"] = aliases[:12]
            merged["id"] = old.get("id") or merged.get("id")
            nearby = []
            for src in (old.get("nearby") or [], merged.get("nearby") or []):
                for n in src:
                    if n and n != merged["id"] and n not in nearby:
                        nearby.append(n)
            merged["nearby"] = nearby[:12]
            by_key[k] = merged
        else:
            by_key[k] = p
            order.append(k)
    return [by_key[k] for k in order]


def telegram_send(token, chat_id, text):
    token = (token or "").strip()
    chat_id = str(chat_id or "").strip()
    text = (text or "").strip()
    if not token or not chat_id or not text:
        return False, "Token yoki chat ID yo'q"
    url = "https://api.telegram.org/bot%s/sendMessage" % token
    body = json.dumps(
        {
            "chat_id": chat_id,
            "text": text[:4000],
            "disable_web_page_preview": True,
        },
        ensure_ascii=False,
    ).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={"Content-Type": "application/json; charset=utf-8"},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = json.loads(resp.read().decode("utf-8") or "{}")
            if data.get("ok"):
                return True, None
            return False, str(data.get("description") or "Telegram xato")
    except Exception as e:
        return False, str(e)


class OfficeStore:
    def __init__(self, persist, seed_path):
        self.persist = persist
        self.seed_path = seed_path
        self.lock = threading.Lock()
        self._activity_cache = None
        self._activity_dirty = False
        self._activity_timer = None
        self._activity_timer_lock = threading.Lock()
        self._activity_save_lock = threading.Lock()
        self._cheks_pub_cache = None
        self._cheks_pub_lock = threading.Lock()
        self._fuel_sync_at = {}
        self._pharm_cache = None
        self._pharm_cache_at = 0.0
        self._report_dates_cache = None
        self._report_dates_at = 0.0
        self._fuel_meta_cache = None
        self._fuel_meta_at = 0.0
        self._ensure_pharmacies()
        self._ensure_settings()

    def _load(self, key, default):
        v = self.persist.get(key)
        return default if v is None else v

    META_SNAPSHOT_LIMIT = 30
    MONTH_SNAPSHOT_LIMIT = 30

    def _snapshot_fuel_meta(self, old_meta):
        """fuel:meta yozilishidan oldin avtomatik zaxira (oxirgi N nusxa)."""
        if not isinstance(old_meta, dict) or not old_meta:
            return
        try:
            hist = self.persist.get("fuel:meta:snapshots")
            if not isinstance(hist, dict):
                hist = {"items": []}
            items = hist.get("items") if isinstance(hist.get("items"), list) else []
            # Faqat muhim qismlar — hajm oshmasin
            snap = {
                "at": iso_now(),
                "vehicles": old_meta.get("vehicles") if isinstance(old_meta.get("vehicles"), dict) else {},
                "docs": old_meta.get("docs") if isinstance(old_meta.get("docs"), dict) else {},
                "stations": old_meta.get("stations") if isinstance(old_meta.get("stations"), list) else [],
                "firm": old_meta.get("firm") if isinstance(old_meta.get("firm"), dict) else {},
                "rev": int(old_meta.get("rev") or 0),
            }
            items.insert(0, snap)
            hist["items"] = items[: self.META_SNAPSHOT_LIMIT]
            self.persist.put("fuel:meta:snapshots", hist)
        except Exception as e:
            print("[WARN] fuel:meta snapshot:", e)

    def _month_snap_key(self, month):
        return "fuel:month:snapshots:" + str(month)

    def _snapshot_fuel_month(self, month, old_month):
        """fuel:month yozilishidan oldin avtomatik zaxira (oy bo‘yicha oxirgi N)."""
        if not month or not MONTH_RE.match(str(month)):
            return
        if not isinstance(old_month, dict):
            return
        cars = old_month.get("cars") if isinstance(old_month.get("cars"), dict) else {}
        if not cars:
            return
        try:
            key = self._month_snap_key(month)
            hist = self.persist.get(key)
            if not isinstance(hist, dict):
                hist = {"items": []}
            items = hist.get("items") if isinstance(hist.get("items"), list) else []
            snap = {
                "at": iso_now(),
                "month": month,
                "rev": int(old_month.get("rev") or 0),
                "savedAt": str(old_month.get("savedAt") or "")[:40],
                "cars": cars,
            }
            items.insert(0, snap)
            hist["items"] = items[: self.MONTH_SNAPSHOT_LIMIT]
            self.persist.put(key, hist)
        except Exception as e:
            print("[WARN] fuel:month snapshot:", e)

    def _month_snap_stats(self, snap):
        cars = snap.get("cars") if isinstance(snap.get("cars"), dict) else {}
        days_n = 0
        fill_n = 0
        for rec in cars.values():
            if not isinstance(rec, dict):
                continue
            days = rec.get("days") if isinstance(rec.get("days"), dict) else {}
            days_n += len(days)
            for row in days.values():
                if not isinstance(row, dict):
                    continue
                try:
                    if float(row.get("km") or 0) > 0 or float(row.get("gasIn") or 0) > 0 or float(row.get("benzinIn") or 0) > 0:
                        fill_n += 1
                except (TypeError, ValueError):
                    pass
        return {"cars": len(cars), "dayRows": days_n, "filledDays": fill_n}

    def list_fuel_month_snapshots(self, month, limit=30):
        if not month or not MONTH_RE.match(str(month)):
            return []
        hist = self.persist.get(self._month_snap_key(month))
        if not isinstance(hist, dict):
            return []
        items = hist.get("items") if isinstance(hist.get("items"), list) else []
        out = []
        lim = max(1, min(int(limit or 30), self.MONTH_SNAPSHOT_LIMIT))
        for i, snap in enumerate(items[:lim]):
            if not isinstance(snap, dict):
                continue
            st = self._month_snap_stats(snap)
            out.append({
                "id": i,
                "at": str(snap.get("at") or "")[:40],
                "rev": int(snap.get("rev") or 0),
                "savedAt": str(snap.get("savedAt") or "")[:40],
                **st,
            })
        return out

    def restore_fuel_month_snapshot(self, month, index):
        """Tanlangan oy zaxirasini tiklash. Joriy oy avval snapshotga tushadi."""
        if not month or not MONTH_RE.match(str(month)):
            return None, "Oy noto'g'ri"
        try:
            idx = int(index)
        except Exception:
            return None, "Zaxira indeksi noto'g'ri"
        hist = self.persist.get(self._month_snap_key(month))
        if not isinstance(hist, dict):
            return None, "Zaxira topilmadi"
        items = hist.get("items") if isinstance(hist.get("items"), list) else []
        if idx < 0 or idx >= len(items):
            return None, "Zaxira topilmadi"
        snap = items[idx]
        if not isinstance(snap, dict):
            return None, "Zaxira buzilgan"
        cars = snap.get("cars") if isinstance(snap.get("cars"), dict) else {}
        if not cars:
            return None, "Zaxirada mashina yo'q"
        with self.lock:
            cur = self.fuel_month(month) or {}
            try:
                new_rev = int(cur.get("rev") or 0) + 1
            except Exception:
                new_rev = 1
            payload = {
                "month": month,
                "savedAt": iso_now(),
                "rev": new_rev,
                "cars": self._dedupe_cars(cars),
            }
            self._save("fuel:month:" + month, payload)
        st = self._month_snap_stats(snap)
        return {
            "ok": True,
            "month": month,
            "fromAt": str(snap.get("at") or "")[:40],
            "fromId": idx,
            "stats": st,
            "data": payload,
        }, None

    def _meta_snap_stats(self, snap):
        docs = snap.get("docs") if isinstance(snap.get("docs"), dict) else {}
        vehicles = snap.get("vehicles") if isinstance(snap.get("vehicles"), dict) else {}
        stations = snap.get("stations") if isinstance(snap.get("stations"), list) else []
        filled = 0
        cards = 0
        for rec in docs.values():
            if not isinstance(rec, dict):
                continue
            for key in ("insurance", "tech", "ads", "cylinder"):
                block = rec.get(key) if isinstance(rec.get(key), dict) else {}
                if str((block or {}).get("due") or "").strip():
                    filled += 1
        for rec in vehicles.values():
            if isinstance(rec, dict) and str(rec.get("card") or "").strip():
                cards += 1
        return {
            "vehicles": len(vehicles),
            "cards": cards,
            "docsPlates": len(docs),
            "docsFilled": filled,
            "stations": len(stations),
        }

    def list_fuel_meta_snapshots(self, limit=30):
        hist = self.persist.get("fuel:meta:snapshots")
        if not isinstance(hist, dict):
            return []
        items = hist.get("items") if isinstance(hist.get("items"), list) else []
        out = []
        lim = max(1, min(int(limit or 30), self.META_SNAPSHOT_LIMIT))
        for i, snap in enumerate(items[:lim]):
            if not isinstance(snap, dict):
                continue
            st = self._meta_snap_stats(snap)
            out.append({
                "id": i,
                "at": str(snap.get("at") or "")[:40],
                "rev": int(snap.get("rev") or 0),
                **st,
            })
        return out

    def restore_fuel_meta_snapshot(self, index, sections=None):
        """Tanlangan zaxiradan meta bo‘limlarini tiklash. Joriy holat avval snapshotga tushadi."""
        try:
            idx = int(index)
        except Exception:
            return None, "Zaxira indeksi noto'g'ri"
        hist = self.persist.get("fuel:meta:snapshots")
        if not isinstance(hist, dict):
            return None, "Zaxira topilmadi"
        items = hist.get("items") if isinstance(hist.get("items"), list) else []
        if idx < 0 or idx >= len(items):
            return None, "Zaxira topilmadi"
        snap = items[idx]
        if not isinstance(snap, dict):
            return None, "Zaxira buzilgan"
        allowed = {"docs", "vehicles", "stations", "firm"}
        if sections is None:
            want = set(allowed)
        elif isinstance(sections, str):
            want = {sections.strip().lower()} & allowed
        else:
            want = {str(s).strip().lower() for s in (sections or [])} & allowed
        if not want:
            return None, "Bo'lim tanlanmagan"

        cur = self.fuel_meta()
        if not isinstance(cur, dict):
            cur = {}
        restored = []
        if "docs" in want:
            cur["docs"] = snap.get("docs") if isinstance(snap.get("docs"), dict) else {}
            restored.append("docs")
        if "vehicles" in want:
            cur["vehicles"] = snap.get("vehicles") if isinstance(snap.get("vehicles"), dict) else {}
            restored.append("vehicles")
        if "stations" in want:
            cur["stations"] = snap.get("stations") if isinstance(snap.get("stations"), list) else []
            restored.append("stations")
        if "firm" in want:
            cur["firm"] = snap.get("firm") if isinstance(snap.get("firm"), dict) else cur.get("firm") or {}
            restored.append("firm")
        try:
            cur["rev"] = int(cur.get("rev") or 0) + 1
        except Exception:
            cur["rev"] = 1
        cur["updatedAt"] = iso_now()
        # _save joriy holatni avval zaxiralaydi
        self._save("fuel:meta", cur)
        self._fuel_meta_cache = None
        self._fuel_meta_at = 0.0
        st = self._meta_snap_stats(snap)
        return {
            "ok": True,
            "restored": restored,
            "fromAt": str(snap.get("at") or "")[:40],
            "fromId": idx,
            "stats": st,
            "meta": cur,
        }, None

    def _save(self, key, obj):
        if key == "fuel:meta":
            try:
                old = self.persist.get(key)
                if isinstance(old, dict) and old:
                    self._snapshot_fuel_meta(old)
            except Exception:
                pass
        elif isinstance(key, str) and key.startswith("fuel:month:") and ":snapshots:" not in key:
            try:
                month = key.split("fuel:month:", 1)[1]
                old = self.persist.get(key)
                if isinstance(old, dict) and old:
                    self._snapshot_fuel_month(month, old)
            except Exception:
                pass
        self.persist.put(key, obj)
        if key == "fuel:meta":
            self._fuel_meta_cache = None
            self._fuel_meta_at = 0.0
        elif key == "office:pharmacies":
            self._pharm_cache = None
            self._pharm_cache_at = 0.0
        elif isinstance(key, str) and key.startswith("office:report:"):
            self._report_dates_cache = None
            self._report_dates_at = 0.0

    def _read_seed(self):
        if not os.path.isfile(self.seed_path):
            return {}
        try:
            with open(self.seed_path, "r", encoding="utf-8") as f:
                return json.load(f)
        except (OSError, json.JSONDecodeError):
            return {}

    def _ensure_pharmacies(self):
        if self.persist.get("office:pharmacies") is not None:
            return
        seed = self._read_seed()
        items = seed.get("pharmacies") if isinstance(seed, dict) else []
        cleaned = [c for c in (clean_pharmacy(p) for p in items or []) if c]
        self._save("office:pharmacies", {"pharmacies": cleaned})

    def _ensure_settings(self):
        if self.persist.get("office:settings") is not None:
            return
        self._save(
            "office:settings",
            {"telegram": {"botToken": "", "chatId": "", "enabled": False}},
        )

    def pharmacies(self):
        now = time.time()
        cached = self._pharm_cache
        if cached is not None and (now - float(self._pharm_cache_at or 0)) < 30.0:
            return [dict(p) for p in cached]
        with self.lock:
            data = self._load("office:pharmacies", {})
            items = data.get("pharmacies") if isinstance(data, dict) else []
            raw = items if isinstance(items, list) else []
        cleaned = [c for c in (clean_pharmacy(p) for p in raw) if c]
        unique = dedupe_pharmacies(cleaned)
        seen_ids = set()
        out = []
        for p in unique:
            row = dict(p)
            if row["id"] in seen_ids:
                row["id"] = "ph_" + secrets.token_hex(4)
            seen_ids.add(row["id"])
            out.append(row)

        def _sig(rows):
            return [(r.get("id"), r.get("car"), r.get("name"), r.get("lat"), r.get("lng")) for r in rows]

        if _sig(cleaned) != _sig(out):
            with self.lock:
                self._save("office:pharmacies", {"pharmacies": out})
        self._pharm_cache = out
        self._pharm_cache_at = time.time()
        return [dict(p) for p in out]

    def save_pharmacies(self, items):
        cleaned = [c for c in (clean_pharmacy(p) for p in items or []) if c]
        unique = dedupe_pharmacies(cleaned)
        seen = set()
        out = []
        for p in unique:
            row = dict(p)
            if row["id"] in seen:
                row["id"] = "ph_" + secrets.token_hex(4)
            seen.add(row["id"])
            out.append(row)
        with self.lock:
            self._save("office:pharmacies", {"pharmacies": out})
        self._pharm_cache = out
        self._pharm_cache_at = time.time()
        return out

    def gps_zones_catalog(self):
        """Boomerangdan saqlangan geozona katalogi (biriktirishsiz)."""
        with self.lock:
            data = self._load("office:gps_zones_catalog", {})
        if not isinstance(data, dict):
            return []
        zones = data.get("zones")
        return zones if isinstance(zones, list) else []

    def gps_zones_catalog_meta(self):
        with self.lock:
            data = self._load("office:gps_zones_catalog", {})
        if not isinstance(data, dict):
            return {"count": 0, "savedAt": "", "savedBy": ""}
        zones = data.get("zones") if isinstance(data.get("zones"), list) else []
        return {
            "count": len(zones),
            "savedAt": str(data.get("savedAt") or ""),
            "savedBy": str(data.get("savedBy") or "")[:40],
        }

    def map_geozones(self):
        """
        Xarita qatlami: Boomerang geozonalari (egasi bilan) + Boomerangda yo'q,
        koordinatasi ma'lum dorixonalar. Katalog/dorixonalar o'zgarmaguncha keshda.
        """
        import gps_sync as gs

        zones = self.gps_zones_catalog() or []
        pharms = [p for p in (self.pharmacies() or []) if p.get("name") and p.get("car")]
        sig = (
            self.gps_zones_catalog_meta().get("savedAt"),
            len(zones),
            json.dumps(pharms, sort_keys=True, ensure_ascii=False),
        )
        cached = getattr(self, "_map_geo_cache", None)
        if cached and cached[0] == sig:
            return cached[1]

        def _owner(p):
            return {"name": p["name"], "car": p["car"]}

        out = []
        placed = set()
        for z in zones:
            try:
                zlat, zlng = float(z["lat"]), float(z["lng"])
                zrad = int(z.get("radiusM") or 100)
            except (TypeError, ValueError, KeyError):
                continue
            key = gs.pharmacy_key(z.get("name")) or gs.norm_ph(z.get("name"))
            owners = []
            for p in pharms:
                if key and gs._pharm_best_score(key, p) >= 55:
                    owners.append(_owner(p))
                    placed.add(p["id"])
            out.append({
                "id": z.get("id") or ("wz_" + key),
                "name": z.get("name"),
                "lat": zlat,
                "lng": zlng,
                "radiusM": zrad,
                "kind": "office" if gs.is_office(z.get("name")) else "zone",
                "src": "gps",
                "owners": owners,
            })
        gps_count = len(out)
        for p in pharms:
            if p["id"] in placed or p.get("lat") is None or p.get("lng") is None:
                continue
            try:
                plat, plng = float(p["lat"]), float(p["lng"])
            except (TypeError, ValueError):
                continue
            host = None
            for z in out[:gps_count]:
                if gs.haversine_m(plat, plng, z["lat"], z["lng"]) <= z["radiusM"]:
                    host = z
                    break
            if host is not None:
                host["owners"].append(_owner(p))
                host.setdefault("linked", []).append(_owner(p))
                continue
            out.append({
                "id": p["id"],
                "name": p["name"],
                "lat": plat,
                "lng": plng,
                "radiusM": int(p.get("radiusM") or 120),
                "kind": "pharmacy",
                "src": "vm",
                "owners": [_owner(p)],
            })
        by_key = {(p["name"], p["car"]): p for p in pharms}
        for z in out:
            hits = [by_key[(o["name"], o["car"])] for o in z["owners"] if (o["name"], o["car"]) in by_key]
            for car in {p["car"] for p in hits}:
                same = [p for p in pharms if p["car"] == car]
                for p in gs.linked_pharmacies([h for h in hits if h["car"] == car], same):
                    if _owner(p) not in z["owners"]:
                        z["owners"].append(_owner(p))
                        z.setdefault("linked", []).append(_owner(p))
        self._map_geo_cache = (sig, out)
        return out

    def save_gps_zones_catalog(self, zones, saved_by=""):
        """Faqat katalog — office:pharmacies ga yozilmaydi."""
        cleaned = []
        seen = set()
        for z in zones or []:
            if not isinstance(z, dict):
                continue
            name = str(z.get("name") or "").strip()[:80]
            if not name:
                continue
            key = name.lower()
            if key in seen:
                continue
            try:
                lat = float(z.get("lat"))
                lng = float(z.get("lng"))
            except (TypeError, ValueError):
                continue
            if abs(lat) < 0.1 or abs(lng) < 0.1:
                continue
            try:
                radius = int(z.get("radiusM") if z.get("radiusM") not in (None, "") else 120)
            except (TypeError, ValueError):
                radius = 120
            radius = max(40, min(500, radius))
            try:
                ztype = int(z.get("type") or 0)
            except (TypeError, ValueError):
                ztype = 0
            seen.add(key)
            cleaned.append(
                {
                    "id": str(z.get("id") or ("wz_" + secrets.token_hex(4)))[:48],
                    "name": name,
                    "lat": round(lat, 6),
                    "lng": round(lng, 6),
                    "radiusM": radius,
                    "type": ztype,
                    "resourceId": z.get("resourceId"),
                    "zoneId": str(z.get("zoneId") or "")[:24],
                }
            )
        payload = {
            "zones": cleaned,
            "count": len(cleaned),
            "savedAt": iso_now(),
            "savedBy": str(saved_by or "")[:40],
        }
        with self.lock:
            self._save("office:gps_zones_catalog", payload)
        return payload

    def reviews(self, date):
        if not valid_date(date):
            return {}
        with self.lock:
            data = self._load("office:reviews:" + date, {})
            return data if isinstance(data, dict) else {}

    def all_reviews(self):
        out = {}
        with self.lock:
            for key in self.persist.keys("office:reviews:"):
                date = key.split(":")[-1]
                if not valid_date(date):
                    continue
                data = self._load(key, {})
                if isinstance(data, dict) and data:
                    out[date] = data
        return out

    def set_review(self, date, key, rec):
        if not valid_date(date) or not key:
            return None, "Sana yoki kalit noto'g'ri"
        key = str(key)[:180]
        with self.lock:
            store_key = "office:reviews:" + date
            data = self._load(store_key, {})
            if not isinstance(data, dict):
                data = {}
            status = (rec or {}).get("status")
            if status in ("allowed", "violation"):
                entry = {
                    "status": status,
                    "note": str((rec or {}).get("note") or "")[:400],
                    "by": str((rec or {}).get("by") or "")[:40],
                    "at": iso_now(),
                }
                ph_name = str((rec or {}).get("phName") or "")[:80].strip()
                if ph_name:
                    entry["phName"] = ph_name
                car = str((rec or {}).get("car") or "")[:32].strip()
                if car:
                    entry["car"] = car
                lat = (rec or {}).get("lat")
                lng = (rec or {}).get("lng")
                if lat is not None and lng is not None:
                    try:
                        entry["lat"] = float(lat)
                        entry["lng"] = float(lng)
                    except (TypeError, ValueError):
                        pass
                data[key] = entry
            else:
                data.pop(key, None)
            self._save(store_key, data)
            return data, None

    def learn_and_reprocess(self, base_dir, date=None):
        import gps_sync

        gps_sync.ensure_zones_catalog(self)
        learned = gps_sync.learn_geozones_from_reports(self, base_dir)
        if date and valid_date(date):
            days = 1 if gps_sync.reprocess_day(self, base_dir, date) else 0
        else:
            days = gps_sync.reprocess_recent(self, base_dir)
        return {"learned": learned, "days": days}

    def report_dates(self):
        now = time.time()
        cached = self._report_dates_cache
        if cached is not None and (now - float(self._report_dates_at or 0)) < 20.0:
            return list(cached)
        dates = []
        # keys() disk scan — office.lock ushlab turmasin (GPS sync bilan to'qnashmasin)
        for key in self.persist.keys("office:report:"):
            date = key.split(":")[-1]
            if valid_date(date):
                dates.append(date)
        dates.sort(reverse=True)
        self._report_dates_cache = dates
        self._report_dates_at = time.time()
        return list(dates)

    def get_report(self, date):
        if not valid_date(date):
            return None
        with self.lock:
            data = self._load("office:report:" + date, None)
            if not isinstance(data, dict):
                return None
            upgrade_report_cars_clock(data.get("cars"))
            return data

    def pharmacy_place_suggestions(self, limit_days=60):
        """GPS joylari: Boomerang geozona katalogi + hisobot to'xtashlari.
        Biriktirilgan dorixonalarni o'chirmaydi / mashinaga avto-biriktirmaydi.
        """
        dates = self.report_dates()[: max(1, min(int(limit_days or 60), 120))]
        bag = {}
        for date in dates:
            rep = self.get_report(date)
            cars = (rep or {}).get("cars") if isinstance(rep, dict) else None
            if not isinstance(cars, dict):
                continue
            for plate, rec in cars.items():
                if not isinstance(rec, dict):
                    continue
                stops = rec.get("stops") if isinstance(rec.get("stops"), list) else []
                for st in stops:
                    if not isinstance(st, dict):
                        continue
                    place = str(st.get("phName") or st.get("place") or "").strip()
                    if not place or len(place) < 3:
                        continue
                    if place.replace(".", "").replace(",", "").replace(" ", "").replace("-", "").isdigit():
                        continue
                    if "," in place and all(
                        part.strip().replace(".", "", 1).replace("-", "", 1).isdigit()
                        for part in place.split(",", 1)
                    ):
                        continue
                    key = place.lower()
                    item = bag.get(key)
                    if not item:
                        item = {
                            "name": place[:80],
                            "count": 0,
                            "cars": {},
                            "lat_sum": 0.0,
                            "lng_sum": 0.0,
                            "coord_n": 0,
                        }
                        bag[key] = item
                    item["count"] += 1
                    car = str(plate or "")[:24]
                    if car:
                        item["cars"][car] = item["cars"].get(car, 0) + 1
                    try:
                        lat = float(st.get("lat") or 0)
                        lng = float(st.get("lng") or 0)
                    except (TypeError, ValueError):
                        lat = lng = 0.0
                    if abs(lat) > 0.1 and abs(lng) > 0.1:
                        item["lat_sum"] += lat
                        item["lng_sum"] += lng
                        item["coord_n"] += 1
        known_map = {}
        for p in self.pharmacies() or []:
            if not isinstance(p, dict) or not p.get("name"):
                continue
            try:
                import gps_sync as _gs
                nkey = _gs.norm_ph(p.get("name"))
            except Exception:
                nkey = str(p.get("name") or "").strip().lower()
            if not nkey:
                continue
            known_map[nkey] = str(p.get("car") or "")

        by_key = {}
        for item in bag.values():
            top_car = ""
            if item["cars"]:
                top_car = max(item["cars"].items(), key=lambda x: x[1])[0]
            lat = lng = None
            if item["coord_n"] > 0:
                lat = round(item["lat_sum"] / item["coord_n"], 6)
                lng = round(item["lng_sum"] / item["coord_n"], 6)
            try:
                import gps_sync as _gs
                name_key = _gs.norm_ph(item["name"])
            except Exception:
                name_key = item["name"].lower()
            by_key[name_key] = {
                "name": item["name"],
                "count": item["count"],
                "topCar": top_car,
                "lat": lat,
                "lng": lng,
                "radiusM": None,
                "assigned": name_key in known_map,
                "assignedCar": known_map.get(name_key) or "",
                "source": "stop",
                "fromGeofence": False,
            }

        # Boomerang geozonalari — to'liq filial katalogi (ustunlik: koordinata/radius)
        for z in self.gps_zones_catalog() or []:
            if not isinstance(z, dict):
                continue
            name = str(z.get("name") or "").strip()[:80]
            if not name:
                continue
            try:
                import gps_sync as _gs
                key = _gs.norm_ph(name)
            except Exception:
                key = name.lower()
            if not key:
                continue
            try:
                zlat = float(z.get("lat"))
                zlng = float(z.get("lng"))
            except (TypeError, ValueError):
                continue
            if abs(zlat) < 0.1 or abs(zlng) < 0.1:
                continue
            try:
                zrad = int(z.get("radiusM") if z.get("radiusM") not in (None, "") else 120)
            except (TypeError, ValueError):
                zrad = 120
            zrad = max(40, min(500, zrad))
            cur = by_key.get(key)
            if cur:
                # Nom hamisha Boomerang geozona yozuvida (registr/imlo)
                cur["name"] = name
                cur["lat"] = round(zlat, 6)
                cur["lng"] = round(zlng, 6)
                cur["radiusM"] = zrad
                cur["fromGeofence"] = True
                cur["source"] = "both" if cur.get("count") else "geofence"
            else:
                by_key[key] = {
                    "name": name,
                    "count": 0,
                    "topCar": "",
                    "lat": round(zlat, 6),
                    "lng": round(zlng, 6),
                    "radiusM": zrad,
                    "assigned": key in known_map,
                    "assignedCar": known_map.get(key) or "",
                    "source": "geofence",
                    "fromGeofence": True,
                }

        out = list(by_key.values())
        # Geozonalar oldinda (alfavit), so'ng to'xtashlar (ko'p kelgan)
        out.sort(
            key=lambda x: (
                0 if x.get("fromGeofence") else 1,
                -int(x.get("count") or 0),
                str(x.get("name") or "").lower(),
            )
        )
        # Kam kelingan joy ham qidiruvda topilsin — lim faqat payload himoyasi
        geo = [x for x in out if x.get("fromGeofence")]
        stop_only = [x for x in out if not x.get("fromGeofence")][:PLACE_STOP_LIMIT]
        return geo + stop_only

    def place_stops(self, name, limit_days=60, limit=40):
        """Bitta GPS joy nomi bo'yicha alohida to'xtashlar (qachon, qaysi mashina, qancha turgan)."""
        try:
            import gps_sync as _gs
            norm = _gs.norm_ph
        except Exception:
            norm = lambda s: str(s or "").strip().lower()
        want = norm(name)
        if not want:
            return {"total": 0, "durSec": 0, "cars": {}, "stops": []}
        rows = []
        cars = {}
        dur_total = 0
        for date in self.report_dates()[: max(1, min(int(limit_days or 60), 120))]:
            rep = self.get_report(date)
            day_cars = (rep or {}).get("cars") if isinstance(rep, dict) else None
            if not isinstance(day_cars, dict):
                continue
            for plate, rec in day_cars.items():
                stops = rec.get("stops") if isinstance(rec, dict) and isinstance(rec.get("stops"), list) else []
                for st in stops:
                    if not isinstance(st, dict):
                        continue
                    if norm(st.get("phName") or st.get("place") or "") != want:
                        continue
                    try:
                        dur = int(st.get("durSec") or 0)
                    except (TypeError, ValueError):
                        dur = 0
                    car = str(plate or "")[:24]
                    cars[car] = cars.get(car, 0) + 1
                    dur_total += max(0, dur)
                    try:
                        lat = round(float(st.get("lat")), 6)
                        lng = round(float(st.get("lng")), 6)
                    except (TypeError, ValueError):
                        lat = lng = None
                    rows.append(
                        {
                            "date": date,
                            "car": car,
                            "in": str(st.get("inTime") or "")[:8],
                            "out": str(st.get("outTime") or "")[:8],
                            "durSec": dur,
                            "lat": lat,
                            "lng": lng,
                        }
                    )
        rows.sort(key=lambda r: (r["date"], r["in"]), reverse=True)
        return {"total": len(rows), "durSec": dur_total, "cars": cars, "stops": rows[: max(1, int(limit or 40))]}

    def save_report(self, date, cars, saved_by="", mode="replace"):
        """Hisobot yozish.

        mode:
          - replace: butun cars xarita (migration / ichki toza yozuv)
          - merge: kelgan plate larni ustiga yozadi, boshqa plate lar saqlanadi
            (brauzer POST / GPS sync — overwrite race ni oldini oladi)
        """
        if not valid_date(date):
            return None, "Sana noto'g'ri"
        if not isinstance(cars, dict):
            return None, "Ma'lumot noto'g'ri"
        mode = str(mode or "replace").strip().lower()
        if mode not in ("replace", "merge"):
            mode = "replace"
        with self.lock:
            out_cars = cars
            if mode == "merge":
                prev = self._load("office:report:" + date, {}) or {}
                prev_cars = {}
                if isinstance(prev, dict) and isinstance(prev.get("cars"), dict):
                    prev_cars = dict(prev.get("cars") or {})
                for k, v in cars.items():
                    if isinstance(v, dict) and str(k or "").strip():
                        prev_cars[str(k)] = v
                out_cars = prev_cars
            upgrade_report_cars_clock(out_cars)
            payload = {
                "date": date,
                "savedAt": iso_now(),
                "savedBy": str(saved_by or "")[:40],
                "cars": out_cars,
            }
            self._save("office:report:" + date, payload)
        self._report_dates_cache = None
        self._report_dates_at = 0.0
        if DEPARTURES:
            DEPARTURES.invalidate(date)
        return payload, None

    def migrate_stop_clock(self):
        """Bir martalik: eski hisobot to'xtash vaqtlari (UTC) va review kalitlarini Toshkentga o'tkazish."""
        import gps_sync

        with self.lock:
            done = self._load("office:migrations", {})
            if not isinstance(done, dict):
                done = {}
            if done.get("stop_clock_tz5"):
                return None
            # Avval band qilamiz — server va GitHub cron bir vaqtda boshlasa ikki marta surilmasin
            done["stop_clock_tz5"] = "running " + iso_now()
            self._save("office:migrations", done)
            reports = 0
            for key in self.persist.keys("office:report:"):
                data = self._load(key, None)
                cars = data.get("cars") if isinstance(data, dict) else None
                if not isinstance(cars, dict):
                    continue
                if upgrade_report_cars_clock(cars):
                    self._save(key, data)
                    reports += 1
            review_days = 0
            for key in self.persist.keys("office:reviews:"):
                data = self._load(key, {})
                if not isinstance(data, dict) or not data:
                    continue
                self._save(key, {gps_sync.upgrade_review_key(k): v for k, v in data.items()})
                review_days += 1
            done["stop_clock_tz5"] = iso_now()
            self._save("office:migrations", done)
        return {"reports": reports, "reviewDays": review_days}

    NEARBY_SEED = (
        ("01 269 KMA", "1-gor", "Gor-2"),
    )

    def migrate_nearby_seed(self):
        """Bir martalik: ma'lum yonma-yon dorixonalarni bog'lash (Wialon'da alohida geozonasi yo'q)."""
        import gps_sync as gs

        with self.lock:
            done = self._load("office:migrations", {})
            if not isinstance(done, dict):
                done = {}
            if done.get("nearby_seed_v1"):
                return None
        rows = list(self.pharmacies() or [])

        def _find(car, name):
            key = gs.pharmacy_key(name) or gs.norm_ph(name)
            want = gs.compact_car(car)
            best, best_sc = None, 0
            for p in rows:
                if gs.compact_car(p.get("car")) != want:
                    continue
                sc = gs._pharm_best_score(key, p)
                if sc >= 90 and sc > best_sc:
                    best, best_sc = p, sc
            return best

        linked = []
        for car, a_name, b_name in self.NEARBY_SEED:
            a, b = _find(car, a_name), _find(car, b_name)
            if not a or not b or a["id"] == b["id"]:
                continue
            for x, y in ((a, b), (b, a)):
                nb = list(x.get("nearby") or [])
                if y["id"] not in nb:
                    x["nearby"] = nb + [y["id"]]
            linked.append(a["name"] + " + " + b["name"])
        if not linked:
            return None
        self.save_pharmacies(rows)
        with self.lock:
            done = self._load("office:migrations", {})
            if not isinstance(done, dict):
                done = {}
            done["nearby_seed_v1"] = iso_now() + " " + "; ".join(linked)
            self._save("office:migrations", done)
        return linked

    def gps_config_internal(self):
        with self.lock:
            data = self._load("office:gps:config", {})
            if not isinstance(data, dict):
                data = {}
            token = str(data.get("token") or "")
            user = str(data.get("user") or "")
            password = str(data.get("password") or "")
            host = normalize_gps_host(data.get("host") or "http://bms1.gpsavto.uz")
        # Store bo'sh bo'lsa — env (cron/server) orqali ham configured hisoblansin
        if not token:
            token = re.sub(r"\s+", "", os.environ.get("GPS_TOKEN", "")).strip()
        if not user:
            user = os.environ.get("GPS_USER", "").strip()
        if not password:
            password = os.environ.get("GPS_PASSWORD", "").strip()
        env_host = os.environ.get("GPS_HOST", "").strip()
        if env_host and (not data.get("host")):
            host = normalize_gps_host(env_host)
        return {
            "configured": bool(
                host
                and (
                    bool(token)
                    or (bool(user) and bool(str(password or "").strip()))
                )
            ),
            "host": host,
            "token": token,
            "user": user,
            "password": str(password or ""),
        }

    def gps_config_public(self):
        cfg = self.gps_config_internal()
        return {
            "configured": cfg["configured"],
            "host": cfg["host"],
            "user": cfg["user"],
            "hasToken": bool(cfg.get("token")),
            "hasPassword": bool(cfg.get("password")),
        }

    def save_gps_config(self, body, saved_by=""):
        body = body or {}
        host = normalize_gps_host(body.get("host") or "http://bms1.gpsavto.uz")[:120]
        token = re.sub(r"\s+", "", str(body.get("token") or "")).strip()[:800]
        user = str(body.get("user") or "").strip()[:80]
        password = str(body.get("password") or "").strip()[:120]
        with self.lock:
            cur = self._load("office:gps:config", {})
            if not isinstance(cur, dict):
                cur = {}
            if not token and cur.get("token"):
                token = str(cur.get("token") or "")
            if not password and cur.get("password"):
                password = str(cur.get("password") or "")
            payload = {
                "host": host,
                "token": token,
                "user": user,
                "password": password,
                "savedAt": iso_now(),
                "savedBy": str(saved_by or "")[:40],
            }
            self._save("office:gps:config", payload)
        return self.gps_config_public()

    def gps_status_public(self):
        with self.lock:
            st = self._load("office:gps:status", {})
            if not isinstance(st, dict):
                st = {}
        cfg = self.gps_config_internal()
        running = bool(st.get("running"))
        started = int(st.get("runningSinceTs") or 0)
        # GitHub cron 10–20 daqiqa davom etishi mumkin
        if running and started and (time.time() - started) > 25 * 60:
            running = False
        return {
            "configured": cfg["configured"],
            "lastSync": st.get("lastSync") or "",
            "running": running,
            "cars": int(st.get("cars") or 0),
            "fetched": int(st.get("fetched") or st.get("cars") or 0),
            "total": int(st.get("total") or 0),
            "error": str(st.get("error") or "")[:200],
            "autoIntervalSec": int(os.environ.get("GPS_SYNC_INTERVAL", "300")),
            "syncDate": str(st.get("syncDate") or ""),
            "lastDate": str(st.get("lastDate") or ""),
            "message": str(st.get("message") or "")[:180],
            "lastJobId": int(st.get("lastJobId") or 0),
            "currentJobId": int(st.get("currentJobId") or 0),
            "habit": "daily-full",
        }

    def set_gps_status(
        self,
        running=False,
        cars=0,
        error="",
        date="",
        message="",
        job_id=None,
        fetched=None,
        total=None,
        touch_last_sync=True,
    ):
        with self.lock:
            st = self._load("office:gps:status", {})
            if not isinstance(st, dict):
                st = {}
            st["running"] = bool(running)
            if date:
                st["syncDate"] = str(date)[:12]
            if message != "":
                st["message"] = str(message)[:180]
            if job_id is not None:
                st["currentJobId"] = int(job_id)
            if fetched is not None:
                try:
                    st["fetched"] = int(fetched)
                except Exception:
                    pass
            if total is not None:
                try:
                    st["total"] = int(total)
                except Exception:
                    pass
            if running:
                st["runningSinceTs"] = int(time.time())
                st["error"] = ""
                if cars:
                    st["cars"] = int(cars)
                self._save("office:gps:status", st)
                return
            if error:
                st["error"] = str(error)[:200]
            else:
                st["error"] = ""
            st["cars"] = int(cars or st.get("cars") or 0)
            # SKIP/tekshiruv — Oxirgi vaqtni yangilamaslik (faqat haqiqiy tortishda)
            if touch_last_sync:
                st["lastSync"] = iso_now()
                st["lastDate"] = str(date or st.get("syncDate") or "")[:12]
            elif date:
                st["lastDate"] = str(date)[:12]
            if job_id is not None:
                st["lastJobId"] = int(job_id)
                st["currentJobId"] = int(job_id)
            self._save("office:gps:status", st)

    def settings(self):
        with self.lock:
            data = self._load("office:settings", {})
            tg = data.get("telegram") if isinstance(data, dict) else {}
            if not isinstance(tg, dict):
                tg = {}
            return {
                "telegram": {
                    "botToken": str(tg.get("botToken") or ""),
                    "chatId": str(tg.get("chatId") or ""),
                    "enabled": bool(tg.get("enabled")),
                }
            }

    def dashboard_settings(self):
        """Dashboard sozlamalari (norma va h.k.) — DB da."""
        with self.lock:
            data = self._load("office:settings", {})
            if not isinstance(data, dict):
                data = {}
            norms = data.get("fuelNorms")
            if not isinstance(norms, dict):
                norms = {}
            return {"fuelNorms": norms}

    def save_dashboard_settings(self, body, saved_by=""):
        body = body or {}
        with self.lock:
            data = self._load("office:settings", {})
            if not isinstance(data, dict):
                data = {}
            if "fuelNorms" in body and isinstance(body.get("fuelNorms"), dict):
                # Mashina normalari + default gas/benzin/diesel
                clean = {}
                for k, v in body["fuelNorms"].items():
                    key = str(k or "").strip()[:40]
                    if not key:
                        continue
                    if isinstance(v, dict):
                        rec = {}
                        for nk in ("gas", "benzin", "diesel"):
                            if nk in v:
                                try:
                                    rec[nk] = float(v[nk])
                                except (TypeError, ValueError):
                                    pass
                        if rec:
                            clean[key] = rec
                    else:
                        try:
                            clean[key] = float(v)
                        except (TypeError, ValueError):
                            pass
                data["fuelNorms"] = clean
            data["dashSavedAt"] = iso_now()
            data["dashSavedBy"] = str(saved_by or "")[:40]
            self._save("office:settings", data)
        return self.dashboard_settings()

    def public_telegram(self):
        tg = self.settings()["telegram"]
        return {
            "enabled": bool(tg.get("enabled")),
            "ready": bool(tg.get("enabled") and tg.get("botToken") and tg.get("chatId")),
            "hasToken": bool(tg.get("botToken")),
            "chatId": tg.get("chatId") or "",
        }

    def save_telegram(self, body):
        body = body or {}
        with self.lock:
            data = self._load("office:settings", {})
            if not isinstance(data, dict):
                data = {}
            tg = data.get("telegram") if isinstance(data.get("telegram"), dict) else {}
            if "chatId" in body:
                tg["chatId"] = str(body.get("chatId") or "").strip()[:64]
            if "enabled" in body:
                tg["enabled"] = bool(body.get("enabled"))
            token = body.get("botToken")
            if token is not None and str(token).strip() != "":
                tg["botToken"] = str(token).strip()[:200]
            data["telegram"] = tg
            self._save("office:settings", data)
        return self.public_telegram()

    def fuel_meta(self):
        now = time.time()
        cached = self._fuel_meta_cache
        if cached is not None and (now - float(self._fuel_meta_at or 0)) < 15.0:
            return cached
        data = self._load("fuel:meta", {})
        if not isinstance(data, dict):
            data = {}
        data.setdefault("vehicles", {})
        data.setdefault("stations", [])
        data.setdefault("docs", {})
        data.setdefault(
            "firm",
            {
                "name": "VAKSINA HEALTHCARE MChJ",
                "director": "",
                "mechanic": "",
            },
        )
        if isinstance(data.get("docs"), list):
            # Eski format — o'chirmaymiz, bo'sh dictga aylantiramiz lekin log yozamiz
            print("[WARN] fuel:meta docs list format — expected dict, ignoring list to avoid wipe")
            data["docs"] = data.get("_docs_backup") if isinstance(data.get("_docs_backup"), dict) else {}
        # Eski xato short ('o\'g\'li'/ism) → boshidagi so'z; buyruq '-га' ni tozalash
        vehicles = data.get("vehicles")
        if isinstance(vehicles, dict) and vehicles:
            dirty = False
            for rec in vehicles.values():
                if not isinstance(rec, dict):
                    continue
                raw_name = str(rec.get("name") or "").strip()
                if not raw_name:
                    continue
                name = normalize_person_name(raw_name)
                short_in = str(rec.get("short") or "").strip()
                # Raqam-nom (01 567 SGA) — shortni majburiy almashtirmaymiz
                if re.match(r"^\d{2}\b", name):
                    short = short_in or short_from_person_name(name)
                else:
                    short = short_from_person_name(name)
                if name != raw_name or short != short_in:
                    rec["name"] = name
                    rec["short"] = short
                    dirty = True
            if dirty and not getattr(self, "_fuel_meta_name_repairing", False):
                self._fuel_meta_name_repairing = True
                try:
                    self._save("fuel:meta", data)
                    try:
                        n = self.sync_driver_users_from_vehicles(vehicles)
                        if n:
                            print("[fuel-meta] repaired names + synced users:", n)
                    except Exception as e:
                        print("[fuel-meta-repair-sync]", e)
                finally:
                    self._fuel_meta_name_repairing = False
        self._fuel_meta_cache = data
        self._fuel_meta_at = time.time()
        return data

    def cheks_store(self):
        """Sandbox zapravka cheklari — fuel month/days ga yozilmaydi."""
        data = self._load("office:fuel-cheks-sandbox", {})
        if not isinstance(data, dict):
            data = {}
        items = data.get("items")
        if not isinstance(items, list):
            items = []
        return {"items": items}

    def cheks_list(self):
        items = [x for x in (self.cheks_store().get("items") or []) if isinstance(x, dict)]
        items.sort(key=lambda r: str(r.get("paidAt") or r.get("createdAt") or ""), reverse=True)
        return items

    CHEKS_PUB_TTL = 5.0
    CHEKS_VER_KEY = "office:fuel-cheks-ver"

    def _cheks_ver(self):
        try:
            v = self._load(self.CHEKS_VER_KEY, {})
            return str((v or {}).get("v") or "") if isinstance(v, dict) else ""
        except Exception:
            return ""

    def _cheks_pub_entry(self):
        """Cheklar ro'yxati sahifada tez-tez so'raladi — DB+JSON+sort ni har safar qilmaslik uchun qisqa kesh.
        Kichik versiya kaliti bir nechta worker/jarayon bo'lsa ham eski ro'yxat qaytmasligini kafolatlaydi."""
        now = time.time()
        ver = self._cheks_ver()
        with self._cheks_pub_lock:
            ent = self._cheks_pub_cache
            if ent and ent.get("ver") == ver and now - ent["at"] < self.CHEKS_PUB_TTL:
                return ent
            gen = getattr(self, "_cheks_gen", 0)
        items = [self._chek_pub(x) for x in self.cheks_list()]
        raw = json.dumps(items, ensure_ascii=False, separators=(",", ":"))
        ent = {
            "at": now,
            "ver": ver,
            "items": items,
            "etag": '"' + hashlib.sha1(raw.encode("utf-8")).hexdigest()[:20] + '"',
        }
        with self._cheks_pub_lock:
            if getattr(self, "_cheks_gen", 0) == gen:
                self._cheks_pub_cache = ent
        return ent

    def cheks_public(self):
        return self._cheks_pub_entry()["items"]

    def cheks_public_for_plate(self, plate):
        want = compact_plate(plate)
        if not want:
            return []
        return [r for r in self.cheks_public() if isinstance(r, dict) and compact_plate(r.get("plate")) == want]

    def cheks_public_etag(self):
        ent = self._cheks_pub_entry()
        return ent["items"], ent["etag"]

    def _fleet_card_for_plate(self, plate):
        """Boshqaruv (fuel:meta) dagi mashina kartasi — firibgarlik nazorati uchun."""
        import cheks as chekmod

        plate = str(plate or "").strip()
        if not plate:
            return "", "", ""
        try:
            meta = self.fuel_meta() or {}
        except Exception:
            meta = {}
        _k, vmeta = self._find_vehicle_meta(meta, plate)
        raw = str((vmeta or {}).get("card") or "").strip()
        if not raw:
            return "", "", ""
        mask, last4 = chekmod.normalize_card_number(raw)
        return raw, mask or raw, last4

    def _apply_ocr_card_from_body(self, row, body, username=""):
        """Qog'oz OCR matnidan kartani yozish (qo'lda raqam ishonchsiz)."""
        import cheks as chekmod

        if not isinstance(row, dict) or not isinstance(body, dict):
            return False
        if str(row.get("cardSource") or "") == "ofd" and row.get("cardLast4"):
            return False
        ocr_text = str(body.get("ocrText") or body.get("ocr_text") or "").strip()
        if not ocr_text:
            return False
        c_mask, c_last4 = chekmod.extract_card_from_text(ocr_text)
        if not c_last4:
            return False
        row["cardNumber"] = c_mask or ("•••• " + c_last4)
        row["cardLast4"] = c_last4
        row["cardSource"] = "ocr"
        row["cardUpdatedBy"] = str(username or "")[:40]
        row["cardUpdatedAt"] = iso_now()
        row["cardOcrSnippet"] = ocr_text[:180]
        return True

    def _enrich_chek_card_match(self, row):
        """Chek/OCR kartasi vs park (kompaniya) kartasini solishtirish."""
        if not isinstance(row, dict):
            return row
        raw, mask, last4 = self._fleet_card_for_plate(row.get("plate"))
        if last4:
            row["fleetCard"] = mask or raw
            row["fleetCardLast4"] = last4
        else:
            row["fleetCard"] = ""
            row["fleetCardLast4"] = ""
        ofd4 = str(row.get("cardLast4") or "").strip()
        # OFD/OCR karta bermasa — park faqat solishtirish uchun (avto-yozilmaydi)
        if not ofd4 and last4 and (
            row.get("cardTotal") not in (None, "", 0, 0.0)
            or str(row.get("payMethod") or "") in ("Bank kartasi", "Aralash")
            or row.get("cardType")
        ):
            row["cardExpected"] = mask or ("•••• " + last4)
            row["cardExpectedLast4"] = last4
            row["cardExpectedSource"] = "fleet"
        else:
            row["cardExpected"] = ""
            row["cardExpectedLast4"] = ""
            row["cardExpectedSource"] = ""
        if ofd4 and last4:
            row["cardMatch"] = "ok" if ofd4 == last4 else "mismatch"
        elif ofd4 and not last4:
            row["cardMatch"] = "fleet_missing"
        elif (not ofd4) and last4:
            row["cardMatch"] = "ofd_missing"
        else:
            row["cardMatch"] = "unknown"
        return row

    def _chek_pub(self, row):
        import cheks as chekmod
        if not row:
            return row
        out = chekmod.public_chek_row(row)
        return self._enrich_chek_card_match(out)

    def _cheks_put(self, items):
        self._save("office:fuel-cheks-sandbox", {"items": (items or [])[:4000]})
        try:
            self._save(self.CHEKS_VER_KEY, {"v": "%d-%d" % (time.time_ns(), os.getpid())})
        except Exception as e:
            print("[WARN] cheks ver save:", e)
        with self._cheks_pub_lock:
            self._cheks_gen = getattr(self, "_cheks_gen", 0) + 1
            self._cheks_pub_cache = None

    def _apply_ofd_fields(self, row, ofd):
        import cheks as chekmod

        ofd = ofd if isinstance(ofd, dict) else {}
        if ofd.get("merchant"):
            row["merchant"] = ofd.get("merchant")
        if ofd.get("inn"):
            row["inn"] = ofd.get("inn")
        if ofd.get("amount") not in (None, ""):
            row["amount"] = ofd.get("amount")
        if ofd.get("items"):
            row["items"] = ofd.get("items")
        if ofd.get("address"):
            row["address"] = ofd.get("address")
        if ofd.get("cashTotal") not in (None, ""):
            row["cashTotal"] = ofd.get("cashTotal")
        if ofd.get("cardTotal") not in (None, ""):
            row["cardTotal"] = ofd.get("cardTotal")
        if ofd.get("payMethod"):
            row["payMethod"] = ofd.get("payMethod")
        if ofd.get("kkmName"):
            row["kkmName"] = ofd.get("kkmName")
        if ofd.get("cardType"):
            row["cardType"] = ofd.get("cardType")
        if ofd.get("cardLast4"):
            # OFD kartasi eng ishonchli — ustiga yoziladi
            row["cardNumber"] = ofd.get("cardNumber") or ("•••• " + str(ofd.get("cardLast4")))
            row["cardLast4"] = ofd.get("cardLast4")
            row["cardSource"] = ofd.get("cardSource") or "ofd"
        # OFD karta bermasa — mavjud cardLast4/cardNumber NI O'CHIRMAYMIZ (bo'sh javob wipe qilmasin)
        if not row.get("cardLast4"):
            try:
                _raw, mask, last4 = self._fleet_card_for_plate(row.get("plate"))
                if last4:
                    row["fleetCard"] = mask or _raw
                    row["fleetCardLast4"] = last4
                    row["cardExpected"] = mask or ("•••• " + last4)
                    row["cardExpectedLast4"] = last4
                    row["cardExpectedSource"] = "fleet"
            except Exception:
                pass
        # GPS: faqat haqiqiy nuqta. OFD "0.0" ni saqlamaymiz; manzildan geocode qilinganini olamiz.
        if chekmod.valid_ofd_coords(ofd.get("ofdLat"), ofd.get("ofdLng")):
            row["ofdLat"] = ofd.get("ofdLat")
            row["ofdLng"] = ofd.get("ofdLng")
            if ofd.get("ofdGpsSource"):
                row["ofdGpsSource"] = ofd.get("ofdGpsSource")
        else:
            if not chekmod.valid_ofd_coords(row.get("ofdLat"), row.get("ofdLng")):
                row["ofdLat"] = None
                row["ofdLng"] = None
                row.pop("ofdGpsSource", None)
            if row.get("address") and not chekmod.valid_ofd_coords(row.get("ofdLat"), row.get("ofdLng")):
                try:
                    src = {"address": row.get("address") or ofd.get("address") or ""}
                    chekmod.fill_ofd_gps_from_address(src, force=True)
                    if chekmod.valid_ofd_coords(src.get("ofdLat"), src.get("ofdLng")):
                        row["ofdLat"] = src.get("ofdLat")
                        row["ofdLng"] = src.get("ofdLng")
                        row["ofdGpsSource"] = src.get("ofdGpsSource") or "geocode"
                except Exception:
                    pass
        if ofd.get("vatTotal") not in (None, ""):
            row["vatTotal"] = ofd.get("vatTotal")
        if ofd.get("ofdOk"):
            row["ofdOk"] = True
            row["ofdPending"] = False
        elif not row.get("ofdOk"):
            row["ofdOk"] = False
            row["ofdPending"] = bool(ofd.get("ofdPending"))
        row["ofdNote"] = chekmod.public_ofd_note(
            bool(row.get("ofdOk")),
            bool(row.get("ofdPending")),
            ofd.get("ofdNote") or "",
            row.get("amount"),
        )
        return row

    def cheks_terminal_hints(self, plate=""):
        """Shu mashina / parkdagi avvalgi 14 belgilik Terminal — qo‘lda qidiruv uchun."""
        import cheks as chekmod

        key = compact_plate(plate)
        same = []
        other = []
        seen = set()

        def add(term, to_same=False):
            term = str(term or "").strip()
            if not term or term in seen or not chekmod.is_ofd_terminal(term):
                return
            seen.add(term)
            (same if to_same else other).append(term)

        for row in self.cheks_list():
            if not isinstance(row, dict) or not row.get("ofdOk"):
                continue
            term = str(row.get("terminalId") or "").strip()
            add(term, bool(key and compact_plate(row.get("plate") or "") == key))
            if len(same) + len(other) >= 32:
                break
        # Doimiy katalog + park seed
        cat = self._load("office:cheks-terminals", {})
        for t in (cat.get("items") if isinstance(cat, dict) else None) or []:
            add(t, False)
            if len(same) + len(other) >= 40:
                break
        for t in getattr(chekmod, "FLEET_TERMINAL_SEEDS", ()) or ():
            add(t, False)
        return same + other

    def cheks_remember_terminal(self, terminal_id, locked=False):
        import cheks as chekmod

        term = str(terminal_id or "").strip()
        if not chekmod.is_ofd_terminal(term):
            return

        def _write():
            cat = self._load("office:cheks-terminals", {})
            items = cat.get("items") if isinstance(cat, dict) else []
            if not isinstance(items, list):
                items = []
            items = [term] + [x for x in items if str(x) != term]
            self._save("office:cheks-terminals", {"items": items[:80]})

        if locked:
            _write()
        else:
            with self.lock:
                _write()

    def cheks_add(self, plate, rec, username=""):
        import cheks as chekmod

        plate = str(plate or "").strip()[:32]
        key = compact_plate(plate)
        if not key:
            return None, "Mashina tanlanmagan"
        body = rec if isinstance(rec, dict) else {"qr": rec}
        want_manual = bool(
            body.get("manualLookup")
            or (
                not str(body.get("qr") or "").strip()
                and (
                    body.get("receiptNo")
                    or body.get("fiscalSign")
                    or body.get("fb")
                    or body.get("terminalId")
                    or body.get("fm")
                )
            )
        )
        if want_manual:
            known = self.cheks_terminal_hints(plate)
            client_known = body.get("knownTerminals") if isinstance(body.get("knownTerminals"), list) else []
            for t in client_known:
                t = str(t or "").strip()
                if t and t not in known:
                    known.append(t)
            # Brauzer Soliqdan topib yuborgan OFD — server qayta qidirmaydi (timeout yo‘q)
            built = None
            ofd_in = body.get("ofd") if isinstance(body.get("ofd"), dict) else None
            want_client = bool(body.get("clientOfd") or body.get("skipServerOfd"))
            if want_client and ofd_in:
                ofd_parsed = chekmod.ofd_from_payload(ofd_in)
                term = str(
                    body.get("terminalId")
                    or body.get("fm")
                    or body.get("terminal")
                    or ""
                ).strip()
                rno = str(body.get("receiptNo") or body.get("paymentNo") or "").strip()
                fb = str(body.get("fiscalSign") or body.get("fb") or "").strip()
                stamp = str(body.get("paidAt") or body.get("stamp") or "").strip()
                if (
                    chekmod.is_ofd_terminal(term)
                    and rno
                    and ofd_parsed.get("ofdOk")
                    and chekmod._has_amount(ofd_parsed.get("amount"))
                ):
                    parsed = chekmod.build_ofd_url(term, rno, stamp, fb)
                    if parsed.get("ok"):
                        rec = chekmod._manual_hit_rec(parsed, ofd_parsed, fb)
                        qr_in = str(body.get("qr") or "").strip()
                        if qr_in.startswith("http"):
                            rec["qr"] = qr_in[:500]
                        built = {"ok": True, "rec": rec}
                if not built:
                    # Brauzer yuborgan — sekin server OFD ga tushirmaymiz
                    return None, {
                        "error": "OFD ma’lumot saqlanmadi. Qayta bosing.",
                        "needFm": True,
                    }
            if not built:
                body_lookup = dict(body)
                body_lookup.pop("ofd", None)
                built = chekmod.lookup_manual_chek(
                    body_lookup, known_terminals=known[:16], timeout=3, max_tries=20, budget_sec=8.0
                )
            # Agar Soliq hali shakllantirmagan bo'lsa (48 soatgacha) va 3 ta aniq fiskal maydon bor bo'lsa:
            # «OFD kutilmoqda» sifatida saqlaymiz — fon rejimida avtomatik to'ldiriladi
            if not built.get("ok") and body.get("allowPending"):
                term_p = str(body.get("terminalId") or body.get("fm") or body.get("terminal") or "").strip().upper()
                rno_p = str(body.get("receiptNo") or body.get("paymentNo") or "").strip()
                fb_p = str(body.get("fiscalSign") or body.get("fb") or "").strip()
                stamp_p = str(body.get("paidAt") or body.get("stamp") or "").strip()
                if chekmod.is_ofd_terminal(term_p) and rno_p and fb_p:
                    parsed_p = chekmod.build_ofd_url(term_p, rno_p, stamp_p, fb_p)
                    if parsed_p.get("ok"):
                        built = chekmod.build_chek_record(parsed_p["qr"], body, fetch_ofd=False)
                        if built.get("ok") and built.get("rec"):
                            built["rec"]["ofdPending"] = True
                            built["rec"]["ofdOk"] = False
                            built["rec"]["ofdNote"] = "OFD da chek hali shakllanmoqda (48 soatgacha). Soliq chiqarganda tizim o‘zi to‘ldiradi."
        else:
            built = chekmod.build_chek_record(body, body, fetch_ofd=False)
        if not built.get("ok"):
            err = built.get("error") or "QR o'qilmadi"
            if built.get("pending"):
                return None, {"error": err, "needFm": False, "pending": True}
            if built.get("needFm"):
                return None, {"error": err, "needFm": True}
            return None, err
        row = built["rec"]
        # Qo‘lda: allowPending bo'lmasa faqat OFD tasdiqlagan to‘liq chek saqlanadi
        if want_manual and not row.get("ofdOk") and not body.get("allowPending"):
            return None, {
                "error": (
                    "OFD dan to‘liq chek olinmadi. Qog‘ozdagi FM (14 belgi) ni tekshirib "
                    "Chek № va FB bilan qayta yozing."
                ),
                "needFm": True,
            }
        # OFD karta bermasa — skaner yuborgan OCR matndan olish
        if not row.get("cardLast4"):
            self._apply_ocr_card_from_body(row, body, username)
        dup_id = ""
        with self.lock:
            items = self.cheks_list()
            sig = str(row.get("fiscalSign") or "")
            qr = str(row.get("qr") or "")
            term = str(row.get("terminalId") or "")
            rno = str(row.get("receiptNo") or "")
            for old in items:
                same = (
                    (sig and old.get("fiscalSign") == sig)
                    or (qr and old.get("qr") == qr)
                    or (term and rno and old.get("terminalId") == term and old.get("receiptNo") == rno)
                )
                if not same:
                    continue
                # Pending dublikat + yangi to‘liq OFD → eski yozuvni to‘ldiramiz
                if (not old.get("ofdOk")) and row.get("ofdOk"):
                    self._apply_ofd_fields(old, row)
                    for k in ("qr", "terminalId", "paidAt", "fiscalSign", "receiptNo"):
                        if row.get(k):
                            old[k] = row.get(k)
                    old["ofdOk"] = True
                    old["ofdPending"] = False
                    old["manual"] = False
                    self._cheks_put(items)
                    self.cheks_remember_terminal(old.get("terminalId"), locked=True)
                    self.apply_chek_to_fuel(old.get("id"))
                    return old, "duplicate"
                if not old.get("ofdOk"):
                    dup_id = str(old.get("id") or "")
                    break
                return old, "duplicate"
            if not dup_id:
                row["id"] = "chk_" + secrets.token_hex(8)
                row["plate"] = plate
                row["plateKey"] = key
                row["createdAt"] = iso_now()
                row["createdBy"] = str(username or "")[:40]
                items = chekmod.merge_chek_items(items, [row])
                self._cheks_put(items)
                if row.get("ofdOk") or as_num(row.get("amount")) > 0:
                    if row.get("ofdOk"):
                        self.cheks_remember_terminal(row.get("terminalId"), locked=True)
                    self.apply_chek_to_fuel(row.get("id"))
                return row, ""
        # Eski pending — OFD dan qayta tortib to‘ldirish
        filled, _err = self.cheks_refresh(dup_id)
        if (filled or row) and (filled or row).get("ofdOk"):
            self.cheks_remember_terminal((filled or row).get("terminalId"))
        return (filled or row), "duplicate"

    def cheks_delete(self, rec_id):
        rid = str(rec_id or "").strip()
        if not rid:
            return False
        removed = None
        with self.lock:
            items = self.cheks_list()
            nxt = []
            for x in items:
                if str(x.get("id") or "") == rid:
                    removed = x
                else:
                    nxt.append(x)
            if removed is None:
                return False
            self._cheks_put(nxt)
        if removed and removed.get("fuelApplied"):
            self.remove_chek_from_fuel(removed)
        return True

    def _find_vehicle_meta(self, meta, plate):
        vehicles = (meta or {}).get("vehicles") if isinstance((meta or {}).get("vehicles"), dict) else {}
        cp = compact_plate(plate)
        for k, v in vehicles.items():
            if compact_plate(k) == cp and isinstance(v, dict):
                return k, v
        return plate, {}

    def apply_chek_to_fuel(self, rec_id):
        import cheks as chekmod

        rid = str(rec_id or "").strip()
        if not rid:
            return False
        with self.lock:
            items = self.cheks_list()
            row = next((x for x in items if str(x.get("id") or "") == rid), None)
            if not row or row.get("fuelApplied"):
                return False
            plate = str(row.get("plate") or "").strip()
            if not plate:
                return False
            meta = self.fuel_meta()
            meta_plate, vmeta = self._find_vehicle_meta(meta, plate)
            ext = chekmod.extract_fuel_from_chek(row, vmeta)
            if not ext.get("ok"):
                return False

            month = ext["month"]
            day_k = str(ext["day"])
            gas_add = as_num(ext.get("gasIn"))
            ben_add = as_num(ext.get("benzinIn"))
            if gas_add <= 0 and ben_add <= 0:
                return False

            cur_month = self.fuel_month(month) or {}
            cars = dict(cur_month.get("cars") or {}) if isinstance(cur_month.get("cars"), dict) else {}
            car_key = self._existing_plate_key(cars, meta_plate or plate)
            car_rec = dict(cars.get(car_key) or {})
            days = dict(car_rec.get("days") or {}) if isinstance(car_rec.get("days"), dict) else {}
            drow = dict(days.get(day_k) or {})

            if gas_add > 0:
                drow["gasIn"] = round(as_num(drow.get("gasIn")) + gas_add, 4)
                if ext.get("gasPrice") and ext["gasPrice"] > 0:
                    drow["gasPrice"] = ext["gasPrice"]
            if ben_add > 0:
                drow["benzinIn"] = round(as_num(drow.get("benzinIn")) + ben_add, 4)
                if ext.get("benzinPrice") and ext["benzinPrice"] > 0:
                    drow["benzinPrice"] = ext["benzinPrice"]
            st_name = str(ext.get("station") or "").strip()[:80]
            if st_name:
                old_st = str(drow.get("station") or "").strip()
                if not old_st:
                    drow["station"] = st_name
                elif st_name.lower() not in old_st.lower():
                    drow["station"] = (old_st + ", " + st_name)[:80]
                stations = list(meta.get("stations") or [])
                if st_name not in stations:
                    stations.append(st_name)
                    # merge/rev/audit orqali — raw _save emas
                    self.save_fuel_meta({
                        "stations": stations[:120],
                        "stationsTouched": True,
                    })
                    meta = self.fuel_meta()

            if "mode" not in drow:
                drow["mode"] = "benzin" if (ben_add > 0 and gas_add <= 0) else "gaz"
            days[day_k] = drow
            car_rec["days"] = days
            cars[car_key] = car_rec
            # UI save bilan bir xil lock/rev/snapshot — merge emas (litr aniq qo'shiladi)
            try:
                new_rev = int(cur_month.get("rev") or 0) + 1
            except Exception:
                new_rev = 1
            self._save(
                "fuel:month:" + month,
                {
                    "month": month,
                    "savedAt": iso_now(),
                    "rev": new_rev,
                    "cars": self._dedupe_cars(cars),
                },
            )

            row["fuelApplied"] = {
                "month": month,
                "day": ext["day"],
                "plate": car_key,
                "gasIn": gas_add,
                "benzinIn": ben_add,
            }
            self._cheks_put(items)
            return True

    def remove_chek_from_fuel(self, chek_row):
        fa = chek_row.get("fuelApplied") if isinstance(chek_row, dict) else None
        if not isinstance(fa, dict):
            return False
        month = str(fa.get("month") or "")
        day_k = str(fa.get("day") or "")
        plate = str(fa.get("plate") or "")
        if not month or not day_k or not plate or not MONTH_RE.match(month):
            return False
        with self.lock:
            cur_month = self.fuel_month(month) or {}
            cars = dict(cur_month.get("cars") or {}) if isinstance(cur_month.get("cars"), dict) else {}
            car_key = self._existing_plate_key(cars, plate)
            if car_key not in cars:
                return False
            car_rec = dict(cars.get(car_key) or {})
            days = dict(car_rec.get("days") or {}) if isinstance(car_rec.get("days"), dict) else {}
            if day_k not in days:
                return False
            drow = dict(days.get(day_k) or {})
            g_sub = as_num(fa.get("gasIn"))
            b_sub = as_num(fa.get("benzinIn"))
            if g_sub > 0:
                drow["gasIn"] = max(0.0, round(as_num(drow.get("gasIn")) - g_sub, 4))
            if b_sub > 0:
                drow["benzinIn"] = max(0.0, round(as_num(drow.get("benzinIn")) - b_sub, 4))
            days[day_k] = drow
            car_rec["days"] = days
            cars[car_key] = car_rec
            try:
                new_rev = int(cur_month.get("rev") or 0) + 1
            except Exception:
                new_rev = 1
            self._save(
                "fuel:month:" + month,
                {
                    "month": month,
                    "savedAt": iso_now(),
                    "rev": new_rev,
                    "cars": self._dedupe_cars(cars),
                },
            )
            return True

    def sync_all_cheks_to_fuel(self, month=None, min_interval=0):
        import cheks as chekmod

        if min_interval:
            now = time.time()
            key = str(month or "*")
            if now - self._fuel_sync_at.get(key, 0) < min_interval:
                return 0
            self._fuel_sync_at[key] = now
        items = self.cheks_list()
        meta = None
        applied = 0
        for row in items:
            if not isinstance(row, dict) or row.get("fuelApplied"):
                continue
            if not row.get("ofdOk") and as_num(row.get("amount")) <= 0:
                continue
            if month:
                ymd = chekmod._chek_ymd(row)
                if not ymd or not ymd.startswith(str(month)):
                    continue
            plate = str(row.get("plate") or "").strip()
            if not plate:
                continue
            # apply_chek_to_fuel har chaqiruvda butun cheklar bazasini qayta o'qiydi —
            # yozib bo'lmaydigan cheklarni shu yerda arzon filtrlaymiz
            if meta is None:
                meta = self.fuel_meta()
            _mp, vmeta = self._find_vehicle_meta(meta, plate)
            ext = chekmod.extract_fuel_from_chek(row, vmeta)
            if not ext.get("ok"):
                continue
            if as_num(ext.get("gasIn")) <= 0 and as_num(ext.get("benzinIn")) <= 0:
                continue
            if self.apply_chek_to_fuel(row.get("id")):
                applied += 1
        return applied

    def cheks_refresh(self, rec_id, ofd_payload=None):
        import cheks as chekmod

        rid = str(rec_id or "").strip()
        with self.lock:
            known = self.cheks_list()
            row0 = next((x for x in known if str(x.get("id") or "") == rid), None)
            if not row0:
                return None, "Chek topilmadi"
            snap = dict(row0)
            qr = snap.get("qr") or ""
        ofd = None
        hit_rec = None
        if isinstance(ofd_payload, dict) and ofd_payload:
            ofd = chekmod.ofd_from_payload(ofd_payload)
        if not ofd or not ofd.get("ofdOk"):
            ofd_srv = chekmod.fetch_ofd_details(qr, timeout=8, attempts=2)
            if not ofd or ofd_srv.get("ofdOk"):
                ofd = ofd_srv
        # Pending/bo‘sh qolgan chek: Terminal+Chek+FB bilan qayta qidiruv (qo‘lda kiritilganlar)
        if (not ofd or not ofd.get("ofdOk")) and snap.get("receiptNo") and snap.get("fiscalSign"):
            hints = self.cheks_terminal_hints(snap.get("plate") or "")
            term = str(snap.get("terminalId") or "").strip()
            if term and term not in hints:
                hints = [term] + list(hints)
            looked = chekmod.lookup_manual_chek(
                {
                    "receiptNo": snap.get("receiptNo"),
                    "fiscalSign": snap.get("fiscalSign"),
                    "terminalId": term or None,
                    "paidAt": snap.get("paidAt") or "",
                },
                known_terminals=hints,
                timeout=7,
                max_tries=24,
            )
            if looked.get("ok") and isinstance(looked.get("rec"), dict):
                hit_rec = looked["rec"]
                if hit_rec.get("ofdOk"):
                    ofd = {
                        "ofdOk": True,
                        "ofdPending": False,
                        "merchant": hit_rec.get("merchant"),
                        "inn": hit_rec.get("inn"),
                        "amount": hit_rec.get("amount"),
                        "items": hit_rec.get("items"),
                        "address": hit_rec.get("address"),
                        "cashTotal": hit_rec.get("cashTotal"),
                        "cardTotal": hit_rec.get("cardTotal"),
                        "payMethod": hit_rec.get("payMethod"),
                        "kkmName": hit_rec.get("kkmName"),
                        "cardType": hit_rec.get("cardType"),
                        "cardNumber": hit_rec.get("cardNumber"),
                        "cardLast4": hit_rec.get("cardLast4"),
                        "cardSource": hit_rec.get("cardSource"),
                        "ofdLat": hit_rec.get("ofdLat"),
                        "ofdLng": hit_rec.get("ofdLng"),
                        "vatTotal": hit_rec.get("vatTotal"),
                        "ofdNote": hit_rec.get("ofdNote") or "",
                    }
        with self.lock:
            latest = self.cheks_list()
            items = chekmod.merge_chek_items(known, latest)
            row = next((x for x in items if str(x.get("id") or "") == rid), None)
            if not row:
                return None, "Chek topilmadi"
            self._apply_ofd_fields(row, ofd or {})
            if hit_rec and hit_rec.get("ofdOk"):
                for k in ("qr", "terminalId", "receiptNo", "fiscalSign", "paidAt"):
                    if hit_rec.get(k):
                        row[k] = hit_rec.get(k)
                row["ofdOk"] = True
                row["ofdPending"] = False
                row["manualLookup"] = bool(hit_rec.get("manualLookup"))
            row["ofdRefreshedAt"] = iso_now()
            if ofd and ofd.get("ofdOk"):
                row["manual"] = False
            self._cheks_put(items)
        if row.get("ofdOk"):
            self.apply_chek_to_fuel(row.get("id"))
        return row, ""

    def cheks_refresh_all(self, month="", limit=50):
        import concurrent.futures
        import cheks as chekmod

        ym = str(month or "").strip()[:7]
        with self.lock:
            items = self.cheks_list()
            candidates = []
            for r in items:
                if not isinstance(r, dict):
                    continue
                if ym and chekmod._chek_ymd(r)[:7] != ym:
                    continue
                if not (r.get("qr") or (r.get("terminalId") and r.get("receiptNo") and r.get("fiscalSign"))):
                    continue
                missing_gps = not chekmod.valid_ofd_coords(r.get("ofdLat"), r.get("ofdLng"))
                missing_address = not str(r.get("address") or "").strip()
                # OFD dan kelmaguncha qayta so'raymiz (fleet/manual — vaqtincha)
                missing_card = (str(r.get("cardSource") or "") != "ofd") or (not r.get("cardLast4"))
                if missing_gps or missing_address or missing_card or (not r.get("ofdOk")):
                    candidates.append(dict(r))

        total_cand = len(candidates)
        batch = candidates[: max(1, int(limit or 50))]
        remaining = max(0, total_cand - len(batch))
        if not batch:
            return {"checked": 0, "updated": 0, "cardsFound": 0, "gpsFound": 0, "remaining": 0}

        def _fetch_one(snap):
            qr = str(snap.get("qr") or "").strip()
            if not qr:
                built = chekmod.build_ofd_url(
                    snap.get("terminalId"), snap.get("receiptNo"), snap.get("paidAt"), snap.get("fiscalSign") or ""
                )
                qr = built.get("qr") or ""
            if not qr:
                return str(snap.get("id") or ""), None
            ofd = chekmod.fetch_ofd_details(qr, timeout=5, attempts=1)
            return str(snap.get("id") or ""), ofd

        results = {}
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            for rid, ofd in pool.map(_fetch_one, batch):
                if rid and isinstance(ofd, dict) and ofd.get("ofdOk"):
                    results[rid] = ofd

        updated = 0
        cards_found = 0
        gps_found = 0
        if results:
            with self.lock:
                latest = self.cheks_list()
                changed = False
                for row in latest:
                    rid = str(row.get("id") or "")
                    ofd = results.get(rid)
                    if not ofd:
                        continue
                    had_card = bool(row.get("cardLast4"))
                    had_gps = chekmod.valid_ofd_coords(row.get("ofdLat"), row.get("ofdLng"))
                    self._apply_ofd_fields(row, ofd)
                    row["ofdRefreshedAt"] = iso_now()
                    if (not had_card) and row.get("cardLast4"):
                        cards_found += 1
                    if (not had_gps) and chekmod.valid_ofd_coords(row.get("ofdLat"), row.get("ofdLng")):
                        gps_found += 1
                    updated += 1
                    changed = True
                if changed:
                    self._cheks_put(latest)
        return {
            "checked": len(batch),
            "updated": updated,
            "cardsFound": cards_found,
            "gpsFound": gps_found,
            "remaining": remaining,
        }

    def cheks_update(self, rec_id, patch, username=""):
        import cheks as chekmod

        rid = str(rec_id or "").strip()
        patch = patch if isinstance(patch, dict) else {}
        with self.lock:
            items = self.cheks_list()
            row = next((x for x in items if str(x.get("id") or "") == rid), None)
            if not row:
                return None, "Chek topilmadi"
            if patch.get("amount") not in (None, ""):
                amt = chekmod._to_som(patch.get("amount"))
                if not amt or amt <= 0:
                    return None, "Summa noto'g'ri"
                row["amount"] = amt
                row["manual"] = True
            if patch.get("merchant"):
                row["merchant"] = str(patch.get("merchant"))[:180]
                row["manual"] = True
            # Karta: faqat OFD yoki qog'oz OCR — qo'lda yozish (cheating) yo'q
            ocr_text = str(patch.get("ocrText") or patch.get("ocr_text") or "").strip()
            from_ocr = bool(patch.get("fromOcr") or patch.get("from_ocr") or ocr_text)
            if from_ocr or "cardNumber" in patch or "cardLast4" in patch:
                if str(row.get("cardSource") or "") == "ofd" and row.get("cardLast4"):
                    return None, "OFD kartasini qo‘lda o‘zgartirish mumkin emas"
                c_mask, c_last4 = "", ""
                if ocr_text:
                    c_mask, c_last4 = chekmod.extract_card_from_text(ocr_text)
                if not c_last4 and from_ocr:
                    return None, "Qog‘oz suratidan karta o‘qilmadi — chekni yaqinroq qilib qayta oling"
                if not from_ocr:
                    return None, (
                        "Karta raqamini qo‘lda yozib bo‘lmaydi. "
                        "QR/rasm orqali qog‘ozdan avtomatik o‘qiladi."
                    )
                if not c_last4:
                    return None, "Qog‘ozdan karta topilmadi"
                row["cardNumber"] = c_mask or ("•••• " + c_last4)
                row["cardLast4"] = c_last4
                row["cardSource"] = "ocr"
                row["cardUpdatedBy"] = str(username or "")[:40]
                row["cardUpdatedAt"] = iso_now()
                if ocr_text:
                    row["cardOcrSnippet"] = ocr_text[:180]
            if patch.get("cardType"):
                row["cardType"] = str(patch.get("cardType"))[:40]
            row["updatedAt"] = iso_now()
            row["updatedBy"] = str(username or "")[:40]
            self._cheks_put(items)
        if row.get("ofdOk"):
            self.apply_chek_to_fuel(row.get("id"))
        return row, ""

    def cheks_refresh_all(self, month="", limit=50):
        import concurrent.futures
        import cheks as chekmod

        ym = str(month or "").strip()[:7]
        with self.lock:
            items = self.cheks_list()
            candidates = []
            for r in items:
                if not isinstance(r, dict):
                    continue
                if ym and chekmod._chek_ymd(r)[:7] != ym:
                    continue
                if not (r.get("qr") or (r.get("terminalId") and r.get("receiptNo") and r.get("fiscalSign"))):
                    continue
                missing_gps = not chekmod.valid_ofd_coords(r.get("ofdLat"), r.get("ofdLng"))
                missing_address = not str(r.get("address") or "").strip()
                # OFD dan kelmaguncha qayta so'raymiz (fleet/manual — vaqtincha)
                missing_card = (str(r.get("cardSource") or "") != "ofd") or (not r.get("cardLast4"))
                if missing_gps or missing_address or missing_card or (not r.get("ofdOk")):
                    candidates.append(dict(r))

        total_cand = len(candidates)
        batch = candidates[: max(1, int(limit or 50))]
        remaining = max(0, total_cand - len(batch))
        if not batch:
            return {"checked": 0, "updated": 0, "cardsFound": 0, "gpsFound": 0, "remaining": 0}

        def _fetch_one(snap):
            qr = str(snap.get("qr") or "").strip()
            if not qr:
                built = chekmod.build_ofd_url(
                    snap.get("terminalId"), snap.get("receiptNo"), snap.get("paidAt"), snap.get("fiscalSign") or ""
                )
                qr = built.get("qr") or ""
            if not qr:
                return str(snap.get("id") or ""), None
            ofd = chekmod.fetch_ofd_details(qr, timeout=5, attempts=1)
            return str(snap.get("id") or ""), ofd

        results = {}
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            for rid, ofd in pool.map(_fetch_one, batch):
                if rid and isinstance(ofd, dict) and ofd.get("ofdOk"):
                    results[rid] = ofd

        updated = 0
        cards_found = 0
        gps_found = 0
        if results:
            with self.lock:
                latest = self.cheks_list()
                changed = False
                for row in latest:
                    rid = str(row.get("id") or "")
                    ofd = results.get(rid)
                    if not ofd:
                        continue
                    had_card = bool(row.get("cardLast4"))
                    had_gps = chekmod.valid_ofd_coords(row.get("ofdLat"), row.get("ofdLng"))
                    self._apply_ofd_fields(row, ofd)
                    row["ofdRefreshedAt"] = iso_now()
                    if (not had_card) and row.get("cardLast4"):
                        cards_found += 1
                    if (not had_gps) and chekmod.valid_ofd_coords(row.get("ofdLat"), row.get("ofdLng")):
                        gps_found += 1
                    updated += 1
                    changed = True
                if changed:
                    self._cheks_put(latest)
        return {
            "checked": len(batch),
            "updated": updated,
            "cardsFound": cards_found,
            "gpsFound": gps_found,
            "remaining": remaining,
        }

    def cheks_refresh_pending(self, limit=5, gap_sec=300):
        """Fon tekshiruvi: OFD da hali shakllanmagan (OFD kutilmoqda) cheklarni qayta o‘qiydi.
        Sahifa ochiq bo‘lmasa ham, Soliq chekni chiqargach summalar o‘zi to‘ladi.
        Har chek uchun gap_sec dan tez-tez so‘ralmaydi."""
        now = time.time()
        with self.lock:
            pend = [
                dict(r)
                for r in self.cheks_list()
                if isinstance(r, dict) and r.get("id") and r.get("ofdPending") and not r.get("ofdOk")
            ]
        pend.sort(key=lambda r: _CHEKS_PENDING_LAST.get(str(r.get("id")), 0))
        done = 0
        for r in pend:
            if done >= max(1, int(limit or 5)):
                break
            rid = str(r.get("id"))
            if now - _CHEKS_PENDING_LAST.get(rid, 0) < gap_sec:
                continue
            _CHEKS_PENDING_LAST[rid] = now
            done += 1
            try:
                row, _err = self.cheks_refresh(rid)
                if isinstance(row, dict) and row.get("ofdOk"):
                    print("[cheks-pending] OFD tasdiqladi:", rid, row.get("receiptNo"))
            except Exception as e:
                print("[cheks-pending]", rid, e)
        return done

    def log_activity(self, who, name="", role="", cat="tizim", act="", detail="", ip=""):
        try:
            with self.lock:
                if self._activity_cache is None:
                    raw = self._load("office:activity-log", [])
                    self._activity_cache = raw if isinstance(raw, list) else []
                entry = {
                    "t": iso_now(),
                    "who": str(who or "")[:60],
                    "name": str(name or who or "")[:80],
                    "role": str(role or "")[:24],
                    "cat": str(cat or "tizim")[:24],
                    "act": str(act or "")[:120],
                    "detail": str(detail or "")[:240],
                    "ip": str(ip or "")[:64],
                }
                self._activity_cache.append(entry)
                if len(self._activity_cache) > 1500:
                    self._activity_cache = self._activity_cache[-1500:]
                self._activity_dirty = True
            self._schedule_activity_flush()
        except Exception:
            pass

    ACTIVITY_FLUSH_DELAY = 3.0

    def _schedule_activity_flush(self):
        # 1500 qatorli jurnalni har POST da DB+diskka yozish so'rovlarni sekinlashtirardi —
        # bir necha soniyada bir marta, fonda yozamiz
        with self._activity_timer_lock:
            if self._activity_timer is not None:
                return
            t = threading.Timer(self.ACTIVITY_FLUSH_DELAY, self._flush_activity)
            t.daemon = True
            self._activity_timer = t
            t.start()

    def _flush_activity(self):
        with self._activity_timer_lock:
            self._activity_timer = None
        with self._activity_save_lock:
            with self.lock:
                if not self._activity_dirty or self._activity_cache is None:
                    return
                snap = list(self._activity_cache)
                self._activity_dirty = False
            try:
                self._save("office:activity-log", snap)
            except Exception as e:
                print("[WARN] activity-log save:", e)
                with self.lock:
                    self._activity_dirty = True
                self._schedule_activity_flush()

    def activity_list(self, limit=500):
        with self.lock:
            if self._activity_cache is None:
                raw = self._load("office:activity-log", [])
                self._activity_cache = raw if isinstance(raw, list) else []
            rows = list(self._activity_cache)
        rows.reverse()
        return rows[: max(1, min(1500, int(limit or 500)))]

    def save_fuel_meta(self, body):
        cur = self.fuel_meta()
        body = body if isinstance(body, dict) else {}
        # Bo'sh POST (hech bo'lim yo'q) — rev oshirmasdan no-op
        has_section = any(
            k in body
            for k in (
                "vehicles",
                "stations",
                "firm",
                "docs",
                "removeVehicles",
                "remove_vehicles",
            )
        )
        if not has_section:
            return cur

        before_veh = cur.get("vehicles") if isinstance(cur.get("vehicles"), dict) else {}
        before_docs = cur.get("docs") if isinstance(cur.get("docs"), dict) else {}
        before_veh = {str(k): dict(v) for k, v in before_veh.items() if isinstance(v, dict)}
        before_docs = {str(k): dict(v) for k, v in before_docs.items() if isinstance(v, dict)}

        # OCC: eski brauzer oynasi vehicles/docs ni qayta yozmasin
        skip_stale = False
        try:
            base_rev = body.get("baseRev")
            if base_rev is None:
                base_rev = body.get("metaRev")
            if base_rev is not None:
                br = int(base_rev)
                cr = int(cur.get("rev") or 0)
                if br >= 0 and cr > 0 and br < cr:
                    skip_stale = True
                    print(
                        "[WARN] fuel:meta stale rev %s < %s — vehicles/docs skip"
                        % (br, cr)
                    )
        except Exception:
            skip_stale = False

        if isinstance(body.get("vehicles"), dict) and not skip_stale:
            # MERGE (upsert) — to'liq REPLACE emas.
            # Sabab: bir brauzer eski meta bilan saveMonth qilsa yangi haydovchi o'chib ketardi.
            prev = cur.get("vehicles") if isinstance(cur.get("vehicles"), dict) else {}
            vehicles = {}
            # Avval mavjudlarni canonical kalit bilan ko'chirib olamiz
            for plate, rec in prev.items():
                if not isinstance(rec, dict):
                    continue
                p = str(plate).strip()[:32]
                if not p:
                    continue
                vehicles[p] = dict(rec)

            def _compact(p):
                return re.sub(r"[\s/\-_]+", "", str(p or "")).upper()

            by_compact = {_compact(k): k for k in vehicles.keys()}
            replace_all = bool(body.get("replaceVehicles") or body.get("replace_vehicles"))
            if replace_all:
                vehicles = {}
                by_compact = {}

            for i, (plate, rec) in enumerate(body["vehicles"].items()):
                if i >= 200:
                    break
                p = str(plate).strip()[:32]
                if not p or not isinstance(rec, dict):
                    continue
                ft = str(rec.get("fuelType") or "mixed")[:12]
                if ft not in ("mixed", "gaz", "benzin", "dizel", "dizel_gaz"):
                    ft = "mixed"
                name = normalize_person_name(str(rec.get("name") or "").strip()[:80])
                if not name:
                    name = p
                short_in = str(rec.get("short") or "").strip()[:40]
                # Qisqa ism — boshidagi so'z (oxiridagi o'g'li emas)
                if re.match(r"^\d{2}\b", name):
                    short = short_in or short_from_person_name(name)
                else:
                    short = short_from_person_name(name)
                # Oldingi kalit bo'yicha eski yozuvni olish (card/norma/kind saqlansin)
                old_key2 = by_compact.get(_compact(p))
                prev_rec = vehicles.get(old_key2) if old_key2 else None
                if not isinstance(prev_rec, dict):
                    prev_rec = {}

                def _keep_pos(key, default):
                    """Bo'sh/0 kelib mavjud musbat qiymatni o'chirmasin."""
                    raw = rec.get(key)
                    prev_v = as_num(prev_rec.get(key), default)
                    if raw is None or str(raw).strip() == "":
                        return prev_v if prev_rec else default
                    val = as_num(raw, 0.0)
                    if val <= 0 and prev_rec and prev_v > 0:
                        return prev_v
                    return val if val > 0 else (prev_v if prev_rec else default)

                new_card = str(rec.get("card") or "").strip()[:40]
                new_brand = str(rec.get("brand") or "").strip()[:40]
                if not new_card:
                    new_card = str(prev_rec.get("card") or "").strip()[:40]
                if not new_brand:
                    new_brand = str(prev_rec.get("brand") or "").strip()[:40]

                # fuelType: kelmagan/bo'sh → eski
                ft_in = str(rec.get("fuelType") or "").strip()[:12]
                if ft_in not in ("mixed", "gaz", "benzin", "dizel", "dizel_gaz"):
                    ft_in = str(prev_rec.get("fuelType") or ft or "mixed")[:12]
                    if ft_in not in ("mixed", "gaz", "benzin", "dizel", "dizel_gaz"):
                        ft_in = "mixed"

                # Avval eski yozuv — keyin faqat kelgan maydonlar
                entry = dict(prev_rec)
                entry.update(
                    {
                        "name": name,
                        "short": short,
                        "brand": new_brand,
                        "card": new_card,
                        "fuelType": ft_in,
                        "gasNorm": _keep_pos("gasNorm", 12),
                        "benzinNorm": _keep_pos("benzinNorm", 4),
                        "gasPrice": _keep_pos("gasPrice", 5200),
                        "benzinPrice": _keep_pos("benzinPrice", 11000),
                        "hidden": bool(rec.get("hidden")) if ("hidden" in rec) else bool(prev_rec.get("hidden")),
                    }
                )
                kind = str(rec.get("kind") or "").strip().lower()[:12]
                if kind in ("truck", "damas", "labo", "car"):
                    entry["kind"] = kind
                elif str(prev_rec.get("kind") or "").strip().lower() in ("truck", "damas", "labo", "car"):
                    entry["kind"] = str(prev_rec.get("kind")).strip().lower()[:12]
                model = str(rec.get("model") or "").strip().lower()[:16]
                if re.fullmatch(r"[a-z0-9_]{2,16}", model):
                    entry["model"] = model
                elif re.fullmatch(r"[a-z0-9_]{2,16}", str(prev_rec.get("model") or "").strip().lower()):
                    entry["model"] = str(prev_rec.get("model")).strip().lower()[:16]
                # mixPct / mixLiqPct — faqat kelganda yoziladi, aks holda eski saqlanadi
                if "mixPct" in rec:
                    try:
                        entry["mixPct"] = max(0, min(100, float(as_num(rec.get("mixPct"), 70))))
                    except Exception:
                        pass
                if "mixLiqPct" in rec:
                    raw_ml = rec.get("mixLiqPct")
                    if raw_ml is None or str(raw_ml).strip() == "":
                        entry.pop("mixLiqPct", None)
                    else:
                        try:
                            entry["mixLiqPct"] = max(0, min(100, float(as_num(raw_ml, 0))))
                        except Exception:
                            pass
                # Haydovchi ism tarixi (sana + buyruq asosi/raqami)
                ck = _compact(p)
                old_key = by_compact.get(ck)
                prev_hist = []
                if old_key and isinstance(vehicles.get(old_key), dict):
                    prev_hist = vehicles[old_key].get("nameHistory") or []
                hist_in = rec.get("nameHistory")
                # Bo'sh ro'yxat kelib tarixni o'chirmasin
                if not isinstance(hist_in, list) or not hist_in:
                    hist_in = prev_hist if isinstance(prev_hist, list) else []
                cleaned_hist = []
                for hi, h in enumerate(hist_in):
                    if hi >= 40 or not isinstance(h, dict):
                        continue
                    nm = normalize_person_name(str(h.get("name") or "").strip()[:80])
                    if not nm:
                        continue
                    hs = short_from_person_name(nm)
                    cleaned_hist.append(
                        {
                            "name": nm,
                            "short": hs,
                            "fromDate": str(h.get("fromDate") or "")[:10],
                            "orderBasis": str(h.get("orderBasis") or h.get("buyruq") or "")[:120],
                            "orderNo": str(h.get("orderNo") or h.get("buyruqNo") or "")[:40],
                            "at": str(h.get("at") or "")[:40],
                            "prevName": str(h.get("prevName") or "")[:80],
                            "by": str(h.get("by") or "")[:60],
                        }
                    )
                entry["nameHistory"] = cleaned_hist
                if old_key and old_key != p:
                    vehicles.pop(old_key, None)
                vehicles[p] = entry
                by_compact[ck] = p

            # Aniq o'chirish (ixtiyoriy)
            remove = body.get("removeVehicles") or body.get("remove_vehicles") or []
            if isinstance(remove, (list, tuple)):
                for raw in remove:
                    ck = _compact(raw)
                    old_key = by_compact.get(ck)
                    if old_key:
                        vehicles.pop(old_key, None)
                        by_compact.pop(ck, None)

            cur["vehicles"] = vehicles
        if isinstance(body.get("stations"), list):
            incoming_st = [str(s).strip()[:80] for s in body["stations"] if str(s).strip()][:80]
            prev_st = cur.get("stations") if isinstance(cur.get("stations"), list) else []
            # Bo'sh ro'yxat kelib eski zapravkalarni o'chirmasin (unless stationsTouched + allow empty)
            if incoming_st:
                cur["stations"] = incoming_st
            elif body.get("allowEmptyStations") and body.get("stationsTouched"):
                cur["stations"] = []
            elif prev_st:
                print("[WARN] fuel:meta stations save ignored — incoming empty, keeping previous")
            else:
                cur["stations"] = []
        if isinstance(body.get("firm"), dict):
            prev_firm = cur.get("firm") if isinstance(cur.get("firm"), dict) else {}
            new_name = str(body["firm"].get("name") or "").strip()[:80]
            new_dir = str(body["firm"].get("director") or "").strip()[:80]
            new_mech = str(body["firm"].get("mechanic") or "").strip()[:80]
            cur["firm"] = {
                "name": new_name or str(prev_firm.get("name") or "VAKSINA HEALTHCARE MChJ")[:80],
                "director": new_dir if new_dir or body.get("firmTouched") else str(prev_firm.get("director") or "")[:80],
                "mechanic": new_mech if new_mech or body.get("firmTouched") else str(prev_firm.get("mechanic") or "")[:80],
            }
            if body.get("firmTouched"):
                cur["firm"]["director"] = new_dir
                cur["firm"]["mechanic"] = new_mech
        if isinstance(body.get("docs"), dict):
            # Eski brauzer oynasi (stale rev) hujjatlarni qayta yozmasin
            skip_docs = skip_stale
            if skip_docs:
                print("[WARN] fuel:meta docs skipped — stale rev")

            if not skip_docs:
                allow_empty = bool(
                    body.get("allowEmptyDocs")
                    or body.get("docsAllowClear")
                    or body.get("docsTouched")
                )

                def _doc_compact(p):
                    return re.sub(r"[\s/\-_]+", "", str(p or "")).upper()

                def _norm_due(v):
                    """Muddat tugash sanasi — qanday kelsa shunday (oy qo'shilmaydi)."""
                    s = str(v or "").strip()
                    if not s:
                        return ""
                    if re.match(r"^\d{4}-\d{2}-\d{2}$", s):
                        return s[:10]
                    m = re.match(r"^(\d{1,2})[./](\d{1,2})[./](\d{4})$", s)
                    if m:
                        return "%s-%02d-%02d" % (m.group(3), int(m.group(2)), int(m.group(1)))
                    return s[:10]

                def _merge_doc_item(old_item, new_item, clear_empty=False):
                    out = {}
                    for key in ("insurance", "tech", "ads", "cylinder"):
                        od = old_item.get(key) if isinstance(old_item.get(key), dict) else {}
                        nd = new_item.get(key) if isinstance(new_item.get(key), dict) else {}
                        old_due = _norm_due(od.get("due"))
                        new_due = _norm_due(nd.get("due"))
                        # Oddiy: bo'sh due eski qiymatni o'chirmasin.
                        # clear_empty=True (foydalanuvchi hujjat tahriri): tozalangan sana saqlansin.
                        if new_due:
                            due = new_due
                        elif clear_empty:
                            due = ""
                        else:
                            due = old_due
                        months = int(as_num(nd.get("months"), as_num(od.get("months"), 12)))
                        if months < 1:
                            months = 1
                        if months > 60:
                            months = 60
                        out[key] = {"due": due, "months": months}
                    return out

                incoming = {}
                for i, (plate, rec) in enumerate(body["docs"].items()):
                    if i >= 200 or not isinstance(rec, dict):
                        continue
                    item = {}
                    for key in ("insurance", "tech", "ads", "cylinder"):
                        d = rec.get(key) if isinstance(rec.get(key), dict) else {}
                        months = int(as_num(d.get("months"), 12))
                        if months < 1:
                            months = 1
                        if months > 60:
                            months = 60
                        item[key] = {
                            "due": _norm_due(d.get("due")),
                            "months": months,
                        }
                    p = str(plate).strip()[:32]
                    if not p:
                        continue
                    incoming[p] = item

                prev_docs = cur.get("docs") if isinstance(cur.get("docs"), dict) else {}

                def _filled_dues(docs_map):
                    n_filled = 0
                    for rec in (docs_map or {}).values():
                        if not isinstance(rec, dict):
                            continue
                        for key in ("insurance", "tech", "ads", "cylinder"):
                            block = rec.get(key) if isinstance(rec.get(key), dict) else {}
                            if str((block or {}).get("due") or "").strip():
                                n_filled += 1
                    return n_filled

                # Himoya: kelayotgan docs hammasi bo'sh, eskiida esa sanalar bor → eski saqlansin
                # (lekin foydalanuvchi ataylab tozalagan bo'lsa — allow_empty bilan o'tadi)
                if (
                    (not allow_empty)
                    and _filled_dues(incoming) == 0
                    and _filled_dues(prev_docs) > 0
                ):
                    print("[WARN] fuel:meta docs save ignored — incoming empty, keeping previous docs")
                else:
                    # Canonical plate bo'yicha dublikatlarni yig'ish
                    merged_docs = {}
                    by_compact = {}
                    for plate, rec in prev_docs.items():
                        if not isinstance(rec, dict):
                            continue
                        p = str(plate).strip()[:32]
                        if not p:
                            continue
                        ck = _doc_compact(p)
                        if ck in by_compact:
                            old_p = by_compact[ck]
                            # Eski dublikatlarni birlashtirish — bo'sh hech narsani o'chirmaydi
                            merged_docs[old_p] = _merge_doc_item(
                                merged_docs.get(old_p, {}), rec, clear_empty=False
                            )
                        else:
                            by_compact[ck] = p
                            merged_docs[p] = dict(rec)

                    for plate, rec in incoming.items():
                        ck = _doc_compact(plate)
                        if ck in by_compact:
                            old_p = by_compact[ck]
                            merged_docs[old_p] = _merge_doc_item(
                                merged_docs.get(old_p, {}), rec, clear_empty=allow_empty
                            )
                            # Afzal kalit: bo'shliqli "01 331 MLA"
                            if " " in plate and plate != old_p:
                                merged_docs[plate] = merged_docs.pop(old_p)
                                by_compact[ck] = plate
                        else:
                            by_compact[ck] = plate
                            merged_docs[plate] = rec

                    cur["docs"] = merged_docs
        try:
            cur["rev"] = int(cur.get("rev") or 0) + 1
        except Exception:
            cur["rev"] = 1
        cur["updatedAt"] = iso_now()
        self._save("fuel:meta", cur)
        # Audit: nima o'zgardi (karta / hujjat / qo'shish / o'chirish)
        try:
            after_veh = cur.get("vehicles") if isinstance(cur.get("vehicles"), dict) else {}
            after_docs = cur.get("docs") if isinstance(cur.get("docs"), dict) else {}
            bits = []
            added = [p for p in after_veh.keys() if p not in before_veh]
            removed = [p for p in before_veh.keys() if p not in after_veh]
            if added:
                bits.append("qo'shildi: " + ", ".join(list(added)[:8]))
            if removed:
                bits.append("o'chirildi: " + ", ".join(list(removed)[:8]))
            card_chg = []
            name_chg = []
            for p, rec in after_veh.items():
                if not isinstance(rec, dict):
                    continue
                old = before_veh.get(p) if isinstance(before_veh.get(p), dict) else {}
                oc = str((old or {}).get("card") or "").strip()
                nc = str(rec.get("card") or "").strip()
                if oc != nc:
                    if nc:
                        card_chg.append("%s→••%s" % (p, nc[-4:] if len(nc) >= 4 else nc))
                    else:
                        card_chg.append("%s→(bo'sh)" % p)
                on = str((old or {}).get("name") or "").strip()
                nn = str(rec.get("name") or "").strip()
                if on and nn and on != nn:
                    name_chg.append("%s: %s→%s" % (p, on[:24], nn[:24]))
            if card_chg:
                bits.append("karta: " + ", ".join(card_chg[:8]))
            if name_chg:
                bits.append("haydovchi: " + ", ".join(name_chg[:6]))
            doc_chg = []
            for p, rec in after_docs.items():
                if not isinstance(rec, dict):
                    continue
                old = before_docs.get(p) if isinstance(before_docs.get(p), dict) else {}
                for key, label in (
                    ("insurance", "sug'urta"),
                    ("tech", "texnik"),
                    ("ads", "reklama"),
                    ("cylinder", "ballon"),
                ):
                    nd = rec.get(key) if isinstance(rec.get(key), dict) else {}
                    od = (old or {}).get(key) if isinstance((old or {}).get(key), dict) else {}
                    ndue = str((nd or {}).get("due") or "").strip()
                    odue = str((od or {}).get("due") or "").strip()
                    if ndue != odue:
                        doc_chg.append("%s %s: %s→%s" % (p, label, odue or "—", ndue or "—"))
            if doc_chg:
                bits.append("hujjat: " + ", ".join(doc_chg[:8]))
            self._last_fuel_meta_audit = " · ".join(bits)[:220] if bits else ""
        except Exception:
            self._last_fuel_meta_audit = ""
        # Mashina NARX dagi haydovchi → Davomat/login user ismi
        try:
            veh = cur.get("vehicles") if isinstance(cur.get("vehicles"), dict) else {}
            n = self.sync_driver_users_from_vehicles(veh)
            if n:
                print("[fuel-meta] driver user names synced:", n)
        except Exception as e:
            print("[fuel-meta-sync-users]", e)
        try:
            import gps_sync

            def _reprocess_fuel_meta():
                try:
                    gps_sync.reprocess_recent(
                        self, os.path.dirname(os.path.abspath(self.seed_path)), limit=14
                    )
                except Exception:
                    pass

            run_bg(_reprocess_fuel_meta)
        except Exception:
            pass
        return cur

    def docs_alerts(self, hot_days=30):
        """Hujjat muddati yaqin / o'tgan — topbar badge uchun (≤ hot_days)."""
        try:
            hot_n = int(hot_days)
        except Exception:
            hot_n = 30
        if hot_n < 0:
            hot_n = 0
        if hot_n > 90:
            hot_n = 90
        doc_keys = (
            ("insurance", "Sug'urta"),
            ("tech", "Texnik ko'rik"),
            ("ads", "Reklama"),
            ("cylinder", "Gaz ballon sinovi"),
        )
        meta = self.fuel_meta() or {}
        docs = meta.get("docs") if isinstance(meta.get("docs"), dict) else {}
        vehicles = meta.get("vehicles") if isinstance(meta.get("vehicles"), dict) else {}
        today = datetime.now(TZ_TASHKENT).date()
        items = []
        seen = set()
        retired = retired_plates()

        def _rec_for(plate):
            if plate in docs and isinstance(docs.get(plate), dict):
                return docs[plate]
            want = compact_plate(plate)
            if not want:
                return {}
            for k, v in docs.items():
                if compact_plate(k) == want and isinstance(v, dict):
                    return v
            return {}

        for plate, veh in vehicles.items():
            if not isinstance(veh, dict) or veh.get("hidden"):
                continue
            p = str(plate or "").strip()
            if not p:
                continue
            ck = compact_plate(p)
            if ck in seen or ck in retired:
                continue
            seen.add(ck)
            rec = _rec_for(p)
            name = str(veh.get("short") or veh.get("name") or p)[:80]
            for key, title in doc_keys:
                block = rec.get(key) if isinstance(rec.get(key), dict) else None
                if not block:
                    continue
                due_s = normalize_due_ymd(block.get("due"))
                if not due_s:
                    continue
                try:
                    due = datetime.strptime(due_s, "%Y-%m-%d").date()
                except ValueError:
                    continue
                left = (due - today).days
                if left < 0 or left <= hot_n:
                    items.append({
                        "car": p,
                        "name": name,
                        "title": title,
                        "due": due_s,
                        "left": left,
                    })
        items.sort(key=lambda x: (x.get("left") if x.get("left") is not None else 9999, str(x.get("car") or "")))
        return {"count": len(items), "items": items[:50], "hotDays": hot_n}

    def fuel_month(self, month):
        if not month or not MONTH_RE.match(str(month)):
            return None
        data = self._load("fuel:month:" + month, {})
        if not isinstance(data, dict):
            data = {}
        data.setdefault("cars", {})
        data["cars"] = self._dedupe_cars(data.get("cars"))
        return data

    def _plate_compact(self, plate):
        # Client bilan bir xil: bo'sh joy, /, -, _ olib tashlanadi
        return re.sub(r"[\s/\-_]+", "", str(plate or "").upper())

    def _existing_plate_key(self, existing, plate):
        if plate in existing:
            return plate
        compact = self._plate_compact(plate)
        for key in existing:
            if self._plate_compact(key) == compact:
                return key
        return plate

    @staticmethod
    def _clean_bal_src(src):
        """Oy boshi manbasi: {from: 'YYYY-MM', gas|benzin|odo: son (avto) yoki None (qo'lda/Excel)}."""
        if not isinstance(src, dict):
            return None
        frm = str(src.get("from") or "")
        if not MONTH_RE.match(frm):
            return None
        out = {"from": frm}
        for k in ("gas", "benzin", "odo"):
            if k not in src:
                continue
            v = src.get(k)
            out[k] = None if v is None else as_num(v)
        return out

    def _car_score(self, rec):
        """Qaysi yozuv 'to'liqroq' — bo'sh/nol dublikat yaxshisini bosmasin."""
        if not isinstance(rec, dict):
            return -1
        score = 0
        for k in (
            "odoStart",
            "gasStart",
            "benzinStart",
            "gasNorm",
            "benzinNorm",
            "gasPrice",
            "benzinPrice",
            "mixPct",
        ):
            try:
                v = float(rec.get(k) or 0)
            except (TypeError, ValueError):
                v = 0.0
            if v > 0:
                score += 2
        days = rec.get("days") if isinstance(rec.get("days"), dict) else {}
        score += min(len(days), 40)
        for row in days.values():
            if not isinstance(row, dict):
                continue
            for fk in ("km", "odo", "gasIn", "benzinIn", "extra"):
                try:
                    if float(row.get(fk) or 0) > 0:
                        score += 1
                except (TypeError, ValueError):
                    pass
            if str(row.get("station") or "").strip():
                score += 1
        ch = rec.get("changes") if isinstance(rec.get("changes"), list) else []
        dch = rec.get("driverChanges") if isinstance(rec.get("driverChanges"), list) else []
        score += len(ch) + len(dch)
        return score

    def _merge_day_rows(self, a, b):
        a = a if isinstance(a, dict) else {}
        b = b if isinstance(b, dict) else {}
        def row_score(r):
            s = 0
            for fk in ("km", "odo", "gasIn", "benzinIn", "extra"):
                try:
                    if float(r.get(fk) or 0) > 0:
                        s += 2
                except (TypeError, ValueError):
                    pass
            if str(r.get("station") or "").strip():
                s += 1
            return s

        def _keep_fill(out, old_row):
            """0/bo'sh kelib chek yoki eski litr/km ni o'chirmasin."""
            for fk in ("gasIn", "benzinIn", "km", "odo", "extra"):
                try:
                    nv = float(out.get(fk) or 0)
                    ov = float(old_row.get(fk) or 0)
                except (TypeError, ValueError):
                    continue
                if nv <= 0 and ov > 0:
                    out[fk] = ov
            old_st = str(old_row.get("station") or "").strip()
            if old_st and not str(out.get("station") or "").strip():
                out["station"] = old_st
            return out

        # Yangi (b) teng yoki to'liqroq — yangi yutadi (km 4.13 → 77.69, qo'lda tuzatish).
        if row_score(b) >= row_score(a):
            out = dict(a)
            out.update(b)
            return _keep_fill(out, a)
        # Yangi bo'shroq (dublikat/bo'sh paket) — eski saqlanadi, yangi to'ldirilgan maydonlar ustiga
        out = dict(a)
        for fk, fv in b.items():
            if fk in ("mode", "kmSrc"):
                continue
            if (isinstance(fv, (int, float)) and fv > 0) or (isinstance(fv, str) and fv.strip()):
                out[fk] = fv
        try:
            if float(b.get("km") or 0) > 0 and b.get("kmSrc"):
                out["kmSrc"] = b["kmSrc"]
        except (TypeError, ValueError):
            pass
        return out

    def _merge_car_recs(self, a, b):
        a = a if isinstance(a, dict) else {}
        b = b if isinstance(b, dict) else {}
        sa, sb = self._car_score(a), self._car_score(b)
        base, other = (a, b) if sa >= sb else (b, a)
        out = dict(other)
        out.update(base)
        days = {}
        for src in (other, base):
            src_days = src.get("days") if isinstance(src.get("days"), dict) else {}
            for dk, dv in src_days.items():
                if dk not in days:
                    days[dk] = dict(dv) if isinstance(dv, dict) else dv
                else:
                    days[dk] = self._merge_day_rows(days[dk], dv)
        out["days"] = days
        if "changes" in base and isinstance(base.get("changes"), list):
            out["changes"] = base["changes"]
        elif "changes" in other and isinstance(other.get("changes"), list):
            out["changes"] = other["changes"]
        if "driverChanges" in base and isinstance(base.get("driverChanges"), list):
            out["driverChanges"] = base["driverChanges"]
        elif "driverChanges" in other and isinstance(other.get("driverChanges"), list):
            out["driverChanges"] = other["driverChanges"]
        return out

    def _dedupe_cars(self, cars):
        if not isinstance(cars, dict):
            return {}
        out = {}
        for k, v in cars.items():
            if not isinstance(v, dict):
                continue
            plate = str(k).strip()[:24]
            canon = self._existing_plate_key(out, plate)
            if canon in out:
                out[canon] = self._merge_car_recs(out[canon], v)
            else:
                # Birinchi yozuvni ham ixcham kalitga normalizatsiya
                out[canon] = v
        # Yakuniy: ixcham bo'yicha yana bir marta (01/269 vs 01 269)
        final = {}
        for k, v in out.items():
            if not isinstance(v, dict):
                continue
            compact = self._plate_compact(k)
            # Canon kalit — bo'shliqli formatga yaqinroq saqlash
            prefer = k
            hit = None
            for ek in final:
                if self._plate_compact(ek) == compact:
                    hit = ek
                    break
            if hit is None:
                final[prefer] = v
            else:
                merged = self._merge_car_recs(final[hit], v)
                # Afzal kalit: bo'shliqli "01 269 KMA"
                keep = hit if (" " in str(hit) and "/" not in str(hit)) else prefer
                if keep != hit:
                    del final[hit]
                final[keep] = merged
        return final

    def save_fuel_month(self, month, body):
        with self.lock:
            return self._save_fuel_month_unlocked(month, body)

    def _save_fuel_month_unlocked(self, month, body):
        if not month or not MONTH_RE.match(str(month)):
            return None, "Oy noto'g'ri"
        body = body if isinstance(body, dict) else {}
        cars_in = body.get("cars")
        if not isinstance(cars_in, dict):
            return None, "Ma'lumot noto'g'ri"
        cur = self.fuel_month(month) or {}
        cars = dict(cur.get("cars") or {}) if isinstance(cur.get("cars"), dict) else {}

        # OCC: eski oyna replaceDays bilan yangi kunlarni o'chirmasin
        stale = False
        try:
            base_rev = body.get("baseRev")
            if base_rev is None:
                base_rev = body.get("monthRev")
            if base_rev is not None:
                br = int(base_rev)
                cr = int(cur.get("rev") or 0)
                if br >= 0 and cr > 0 and br < cr:
                    stale = True
                    print(
                        "[WARN] fuel:month stale rev %s < %s — replaceDays o'chirildi"
                        % (br, cr)
                    )
        except Exception:
            stale = False

        for i, (car, rec) in enumerate(cars_in.items()):
            if i >= 80:
                break
            plate = str(car).strip()[:24]
            if not plate or not isinstance(rec, dict):
                continue
            days_in = rec.get("days") if isinstance(rec.get("days"), dict) else {}
            days = {}
            for d, row in days_in.items():
                try:
                    di = int(d)
                except (TypeError, ValueError):
                    continue
                if di < 1 or di > 31 or not isinstance(row, dict):
                    continue
                mode = str(row.get("mode") or "gaz")[:12]
                if mode not in ("gaz", "benzin", "aralash", "dizel"):
                    mode = "gaz"
                days[str(di)] = {
                    "km": as_num(row.get("km")),
                    "gasKm": as_num(row.get("gasKm")) if row.get("gasKm") not in (None, "") else None,
                    "odo": as_num(row.get("odo")),
                    "mode": mode,
                    "station": str(row.get("station") or "")[:80],
                    "gasIn": as_num(row.get("gasIn")),
                    "gasPrice": as_num(row.get("gasPrice")),
                    "benzinIn": as_num(row.get("benzinIn")),
                    "benzinPrice": as_num(row.get("benzinPrice")),
                    "extra": as_num(row.get("extra")),
                    "extraWhy": str(row.get("extraWhy") or "")[:80],
                    "note": str(row.get("note") or "")[:120],
                    "kmSrc": str(row.get("kmSrc") or "")[:8],
                }
                if days[str(di)]["gasKm"] is None:
                    del days[str(di)]["gasKm"]
            changes = []
            raw_ch = rec.get("changes") if isinstance(rec.get("changes"), list) else []
            for ch in raw_ch[:40]:
                if not isinstance(ch, dict):
                    continue
                try:
                    day = int(ch.get("day") or 0)
                except (TypeError, ValueError):
                    day = 0
                if day < 1 or day > 31:
                    continue
                changes.append(
                    {
                        "day": day,
                        "field": str(ch.get("field") or "")[:24],
                        "value": as_num(ch.get("value")),
                        "note": str(ch.get("note") or "")[:80],
                    }
                )
            dch = []
            for ch in (rec.get("driverChanges") or [])[:12]:
                if not isinstance(ch, dict):
                    continue
                try:
                    dday = int(ch.get("day") or 0)
                except (TypeError, ValueError):
                    dday = 0
                if dday < 1 or dday > 31:
                    continue
                dch.append({"day": dday, "name": str(ch.get("name") or "")[:80]})
            ft = str(rec.get("fuelType") or "mixed")[:12]
            if ft not in ("mixed", "gaz", "benzin", "dizel", "dizel_gaz"):
                ft = "mixed"
            plate = self._existing_plate_key(cars, plate)
            old = cars.get(plate) if isinstance(cars.get(plate), dict) else {}
            old_days = old.get("days") if isinstance(old.get("days"), dict) else {}
            replace_days = bool(
                body.get("replaceDays")
                or rec.get("replaceDays")
            )
            if stale:
                replace_days = False
            if replace_days:
                merged_days = dict(days)
            else:
                merged_days = dict(old_days)
                for dk, dv in days.items():
                    if dk in merged_days:
                        merged_days[dk] = self._merge_day_rows(merged_days[dk], dv)
                    else:
                        merged_days[dk] = dv
            old_changes = old.get("changes") if isinstance(old.get("changes"), list) else []
            old_dch = old.get("driverChanges") if isinstance(old.get("driverChanges"), list) else []
            # Bo'sh [] ham saqlansin (Excel/tozalash) — `or` ishlatilmaydi
            if "changes" in rec and isinstance(rec.get("changes"), list):
                final_changes = changes
            else:
                final_changes = changes or old_changes
            if "driverChanges" in rec and isinstance(rec.get("driverChanges"), list):
                final_dch = dch
            else:
                final_dch = dch or old_dch
            incoming = {
                "gasNorm": as_num(rec.get("gasNorm"), old.get("gasNorm", 12)),
                "benzinNorm": as_num(rec.get("benzinNorm"), old.get("benzinNorm", 4)),
                "odoStart": as_num(rec.get("odoStart"), old.get("odoStart", 0)),
                "gasStart": as_num(rec.get("gasStart"), old.get("gasStart", 0)),
                "benzinStart": as_num(rec.get("benzinStart"), old.get("benzinStart", 0)),
                "gasPrice": as_num(rec.get("gasPrice"), old.get("gasPrice", 5200)),
                "benzinPrice": as_num(rec.get("benzinPrice"), old.get("benzinPrice", 11000)),
                "mixPct": as_num(rec.get("mixPct"), old.get("mixPct", 70)),
                "fuelType": ft,
                "changes": final_changes,
                "driverChanges": final_dch,
                "days": merged_days,
            }
            bal_src = self._clean_bal_src(rec.get("balSrc")) if "balSrc" in rec else self._clean_bal_src(old.get("balSrc"))
            if bal_src:
                incoming["balSrc"] = bal_src
            # Bo'sh/nol paket (masalan 269 dublikat) eski to'liq yozuvni o'chirmasin
            if (
                not replace_days
                and old
                and self._car_score(incoming) == 0
                and self._car_score(old) > 0
            ):
                continue
            if not replace_days and old:
                for fld in (
                    "gasNorm",
                    "benzinNorm",
                    "gasPrice",
                    "benzinPrice",
                    "mixPct",
                    "odoStart",
                    "gasStart",
                    "benzinStart",
                ):
                    try:
                        nv = float(incoming.get(fld) or 0)
                        ov = float(old.get(fld) or 0)
                    except (TypeError, ValueError):
                        continue
                    if nv == 0 and ov != 0:
                        incoming[fld] = ov
            cars[plate] = incoming
        cars = self._dedupe_cars(cars)
        try:
            new_rev = int(cur.get("rev") or 0) + 1
        except Exception:
            new_rev = 1
        payload = {
            "month": month,
            "savedAt": iso_now(),
            "rev": new_rev,
            "cars": cars,
        }
        key = "fuel:month:" + month
        try:
            self._save(key, payload)
        except Exception as e:
            return None, "Bazaga yozilmadi: " + str(e)[:120]
        check = self._load(key, None)
        if not isinstance(check, dict) or check.get("savedAt") != payload.get("savedAt"):
            return None, "Yozuv tekshiruvi muvaffaqiyatsiz — qayta saqlang"
        out = dict(payload)
        out["staleSkipped"] = bool(stale)
        return out, None

    def fuel_year(self, year):
        if not year or not YEAR_RE.match(str(year)):
            return None
        out = {}
        for m in range(1, 13):
            month = "%s-%02d" % (year, m)
            data = self._load("fuel:month:" + month, None)
            if isinstance(data, dict) and data.get("cars"):
                out[month] = data
        return out

    def gps_km_month(self, month):
        if not month or not MONTH_RE.match(str(month)):
            return {}
        out = {}
        for key in self.persist.keys("office:report:"):
            date = key.split(":")[-1]
            if not date.startswith(month + "-"):
                continue
            rep = self.get_report(date)
            cars = (rep or {}).get("cars") if isinstance(rep, dict) else None
            if not isinstance(cars, dict):
                continue
            day = {}
            for car, rec in cars.items():
                stats = (rec or {}).get("stats") if isinstance(rec, dict) else {}
                km = (stats or {}).get("probeg")
                try:
                    km = float(km)
                except (TypeError, ValueError):
                    continue
                if km > 0:
                    day[str(car)] = float(km)
            if day:
                out[date] = day
        return out

    def gps_totals_month(self, month):
        days = self.gps_km_month(month)
        totals = {}
        for _date, cars in days.items():
            if not isinstance(cars, dict):
                continue
            for plate, km in cars.items():
                rec = totals.setdefault(str(plate), {"km": 0, "days": 0})
                rec["km"] = rec["km"] + float(km or 0)
                rec["days"] += 1
        return {"days": days, "totals": totals}

    def journal_items(self):
        data = self._load("journal:entries", {})
        items = data.get("items") if isinstance(data, dict) else []
        if not isinstance(items, list):
            items = []
        return items

    def _clean_journal_entry(self, body, user=""):
        if not isinstance(body, dict):
            return None, "Ma'lumot noto'g'ri"
        kind = "good" if str(body.get("kind") or "") == "good" else "bad"
        cat = "pharmacy" if str(body.get("category") or "") == "pharmacy" else "driver"
        start = str(body.get("start") or "")[:19].replace(" ", "T")
        end = str(body.get("end") or "")[:19].replace(" ", "T")
        if start and not re.match(r"^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?", start):
            return None, "Sana noto'g'ri"
        if end and not re.match(r"^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?", end):
            end = ""
        eid = str(body.get("id") or new_id("jr"))[:40]
        level = str(body.get("level") or "orta")[:12]
        if level not in ("past", "orta", "yuqori"):
            level = "orta"
        return {
            "id": eid,
            "kind": kind,
            "category": cat,
            "car": str(body.get("car") or "")[:24],
            "driver": str(body.get("driver") or "")[:80],
            "pharmacy": str(body.get("pharmacy") or "")[:80],
            "reason": str(body.get("reason") or "")[:60],
            "level": level,
            "start": start,
            "end": end,
            "note": str(body.get("note") or "")[:400],
            "createdBy": str(body.get("createdBy") or user or "")[:40],
            "createdAt": str(body.get("createdAt") or iso_now())[:19],
            "updatedAt": iso_now(),
        }, None

    def upsert_journal(self, body, user=""):
        entry, err = self._clean_journal_entry(body, user)
        if err:
            return None, err
        if entry["category"] == "driver" and not entry["car"]:
            return None, "Mashina raqami majburiy"
        items = self.journal_items()
        found = False
        for i, it in enumerate(items):
            if isinstance(it, dict) and it.get("id") == entry["id"]:
                entry["createdAt"] = it.get("createdAt") or entry["createdAt"]
                entry["createdBy"] = it.get("createdBy") or entry["createdBy"]
                items[i] = entry
                found = True
                break
        if not found:
            items.append(entry)
        if len(items) > 1500:
            items = items[-1500:]
        self._save("journal:entries", {"items": items, "savedAt": iso_now()})
        return entry, None

    def delete_journal(self, eid):
        eid = str(eid or "").strip()[:40]
        if not eid:
            return False, "ID yo'q"
        items = [it for it in self.journal_items() if not (isinstance(it, dict) and it.get("id") == eid)]
        self._save("journal:entries", {"items": items, "savedAt": iso_now()})
        return True, None

    def _task_items(self):
        data = self._load("driver:tasks", {})
        items = data.get("items") if isinstance(data, dict) else []
        if not isinstance(items, list):
            items = []
        return items

    def tasks_for(self, car, date=None):
        want = compact_plate(car)
        out = []
        for it in self._task_items():
            if not isinstance(it, dict):
                continue
            if compact_plate(it.get("car")) != want:
                continue
            td = str(it.get("date") or "")
            if date and td and td != date:
                continue
            out.append(it)
        out.sort(key=lambda x: (str(x.get("date") or ""), str(x.get("createdAt") or "")), reverse=True)
        return out[:80]

    def add_task(self, car, date, text, who=""):
        car = str(car or "").strip()[:24]
        text = str(text or "").strip()[:400]
        date = str(date or "").strip()[:10]
        if not car:
            return None, "Mashina majburiy"
        if not text:
            return None, "Topshiriq matni yozing"
        if date and not valid_date(date):
            return None, "Sana noto'g'ri"
        item = {
            "id": new_id("tk"),
            "car": car,
            "date": date,
            "text": text,
            "by": str(who or "")[:40],
            "createdAt": iso_now(),
        }
        items = self._task_items()
        items.append(item)
        if len(items) > 800:
            items = items[-800:]
        self._save("driver:tasks", {"items": items, "savedAt": iso_now()})
        return item, None

    def delete_task(self, tid):
        tid = str(tid or "").strip()[:40]
        if not tid:
            return False, "ID yo'q"
        items = [it for it in self._task_items() if not (isinstance(it, dict) and it.get("id") == tid)]
        self._save("driver:tasks", {"items": items, "savedAt": iso_now()})
        return True, None

    def _fuel_day(self, plate, date):
        if not valid_date(date):
            return None
        month = date[:7]
        day = int(date[8:10])
        data = self.fuel_month(month) or {}
        cars = data.get("cars") if isinstance(data, dict) else {}
        _key, rec = find_by_plate(cars, plate)
        if not isinstance(rec, dict):
            return None
        days = rec.get("days") if isinstance(rec.get("days"), dict) else {}
        gas_r = as_num(rec.get("gasStart"))
        ben_r = as_num(rec.get("benzinStart"))
        odo_prev = as_num(rec.get("odoStart"))
        gas_norm0 = as_num(rec.get("gasNorm"), 12)
        ben_norm0 = as_num(rec.get("benzinNorm"), 4)
        mix0 = as_num(rec.get("mixPct"), 70)
        changes = rec.get("changes") if isinstance(rec.get("changes"), list) else []

        def apply_ch(field, fallback, d):
            val = fallback
            for ch in changes:
                if not isinstance(ch, dict):
                    continue
                try:
                    cd = int(ch.get("day") or 0)
                except (TypeError, ValueError):
                    cd = 0
                if cd <= d and ch.get("field") == field:
                    val = as_num(ch.get("value"), val)
            return val

        last = None
        for d in range(1, day + 1):
            src = days.get(str(d)) if isinstance(days.get(str(d)), dict) else {}
            gas_norm = apply_ch("gasNorm", gas_norm0, d)
            ben_norm = apply_ch("benzinNorm", ben_norm0, d)
            mix = apply_ch("mixPct", mix0, d)
            km = as_num(src.get("km"))
            odo = as_num(src.get("odo"))
            if not km and odo > 0 and odo_prev > 0 and odo >= odo_prev:
                km = odo - odo_prev
            if odo > 0:
                odo_prev = odo
            elif km > 0:
                odo_prev = odo_prev + km
            mode = str(src.get("mode") or "gaz")
            gas_used = ben_used = 0.0
            gas_km = None
            if "gasKm" in src and src.get("gasKm") not in (None, ""):
                try:
                    gas_km = float(src.get("gasKm"))
                except (TypeError, ValueError):
                    gas_km = None
            if gas_km == 0 and mode == "gaz":
                gas_km = None
            liq_km = 0.0
            if km > 0:
                if gas_km is not None:
                    gas_km = max(0.0, min(km, gas_km))
                    liq_km = max(0.0, km - gas_km)
                    gas_used = gas_km * gas_norm / 100.0
                    ben_used = liq_km * ben_norm / 100.0
                elif mode == "gaz":
                    gas_km = km
                    liq_km = 0.0
                    gas_used = km * gas_norm / 100.0
                elif mode in ("benzin", "dizel"):
                    gas_km = 0.0
                    liq_km = km
                    ben_used = km * ben_norm / 100.0
                elif mode == "aralash":
                    gas_km = km * mix / 100.0
                    liq_km = km - gas_km
                    gas_used = gas_km * gas_norm / 100.0
                    ben_used = liq_km * ben_norm / 100.0
            gas_in = as_num(src.get("gasIn"))
            ben_in = as_num(src.get("benzinIn"))
            gas_r = gas_r + gas_in - gas_used
            ben_r = ben_r + ben_in - ben_used
            last = {
                "km": km,
                "gasKm": gas_km if gas_km is not None else 0.0,
                "liqKm": liq_km,
                "mode": mode,
                "station": str(src.get("station") or ""),
                "gasIn": gas_in,
                "benzinIn": ben_in,
                "gasUsed": gas_used,
                "benUsed": ben_used,
                "gasR": gas_r,
                "benR": ben_r,
                "fuelType": rec.get("fuelType") or "mixed",
            }
        return last

    def overlay_driver_name(self, drv, plate, meta=None):
        vehicles = ((meta if meta is not None else self.fuel_meta()) or {}).get("vehicles") or {}
        if not isinstance(vehicles, dict):
            return drv if isinstance(drv, dict) else {}
        rec = None
        want = compact_plate(plate)
        if plate in vehicles and isinstance(vehicles.get(plate), dict):
            rec = vehicles[plate]
        else:
            for k, v in vehicles.items():
                if compact_plate(k) == want and isinstance(v, dict):
                    rec = v
                    break
        out = dict(drv) if isinstance(drv, dict) else {}
        if not rec or not str(rec.get("name") or "").strip():
            return out
        name = normalize_person_name(str(rec.get("name") or "").strip()[:80])
        if re.match(r"^\d{2}\b", name):
            short = str(rec.get("short") or "").strip()[:40] or short_from_person_name(name)
        else:
            short = short_from_person_name(name)
        out["fullName"] = name
        out["name"] = name
        out["shortName"] = short
        brand = str(rec.get("brand") or "").strip()[:40]
        if brand:
            out["brand"] = brand
        return out

    def sync_driver_users_from_vehicles(self, vehicles):
        """NARX da haydovchi almashtirilsa — shu mashina login userining ismini yangilash."""
        if not STORE or not isinstance(vehicles, dict):
            return 0
        by_car = {}
        for plate, rec in vehicles.items():
            if not isinstance(rec, dict):
                continue
            nm = normalize_person_name(rec.get("name") or "")
            if not nm:
                continue
            by_car[compact_plate(plate)] = nm
        if not by_car:
            return 0
        n = 0
        with STORE.lock:
            data = STORE._read()
            changed = False
            for u in data.get("users") or []:
                if not isinstance(u, dict) or u.get("role") != "driver":
                    continue
                ck = compact_plate(u.get("car"))
                nm = by_car.get(ck)
                if not nm:
                    continue
                old = str(u.get("name") or "").strip()
                if old == nm:
                    continue
                # Eski F.I.O. saqlansin (tabel match / tarix qidiruv)
                aliases = [str(a).strip() for a in (u.get("aliases") or []) if str(a).strip()]
                if old and old not in aliases and old != nm:
                    aliases.append(old)
                u["aliases"] = aliases[-12:]
                u["name"] = nm
                u["nameUpdatedAt"] = iso_now()
                changed = True
                n += 1
            if changed:
                STORE._write(data)
                for s in STORE.sessions.values():
                    if not isinstance(s, dict):
                        continue
                    ck = compact_plate(s.get("car"))
                    if ck and ck in by_car:
                        s["name"] = by_car[ck]
        return n

    def _fleet_pharmacy_names(self, plate):
        try:
            import gps_sync

            base = os.path.dirname(os.path.abspath(self.seed_path))
            want = compact_plate(plate)
            for d in gps_sync.load_fleet_drivers(base):
                if compact_plate(d.get("car")) == want:
                    raw = d.get("pharmacies") or ""
                    return [p.strip() for p in raw.split(",") if p.strip()]
        except Exception:
            pass
        return []

    def driver_day(self, date, plate):
        if not valid_date(date) or not compact_plate(plate):
            return None
        report = self.get_report(date)
        cars = (report or {}).get("cars") if isinstance(report, dict) else {}
        key, rec = find_by_plate(cars, plate)
        rec = rec if isinstance(rec, dict) else {}
        stats = rec.get("stats") if isinstance(rec.get("stats"), dict) else {}
        analysis = rec.get("analysis") if isinstance(rec.get("analysis"), dict) else {}
        score = analysis.get("score") if isinstance(analysis.get("score"), dict) else {}
        stops_in = rec.get("stops") if isinstance(rec.get("stops"), list) else []
        stops = []
        # Reviews data is keyed by vmStopKey(date, car, stop).
        bag = self.reviews(date) or {}
        want = compact_plate(plate)
        def _f4(v):
            try:
                x = float(v or 0)
                return f"{x:.4f}"
            except Exception:
                return "0.0000"
        def _norm_plate_for_key(p):
            # Key uses car as-is from UI. We keep `plate` for correctness in review lookup.
            return plate
        # Map review key -> review dict for quick lookup
        # (bag already is this mapping)
        for st in stops_in[:80]:
            if not isinstance(st, dict):
                continue
            place_raw = str(st.get("place") or st.get("phName") or "")[:200]
            place_key = place_raw[:50]
            in_time = str(st.get("inTime") or "")[:20]
            lat_fixed = _f4(st.get("lat"))
            lng_fixed = _f4(st.get("lng"))
            # vmStopKey format: date|car|t|lat(4)|lng(4)|place(<=50)
            rev_key = "|".join([date, _norm_plate_for_key(want), in_time, lat_fixed, lng_fixed, place_key])
            rv = bag.get(rev_key)
            if not isinstance(rv, dict):
                # Fallback: relaxed match by date+car(last compaction)+time+place
                for k2, rv2 in bag.items():
                    if not isinstance(rv2, dict):
                        continue
                    parts2 = str(k2).split("|")
                    if len(parts2) < 6:
                        continue
                    car_k2 = parts2[1] if len(parts2) > 1 else ""
                    if compact_plate(car_k2) != want:
                        continue
                    t2 = parts2[2] if len(parts2) > 2 else ""
                    p2 = parts2[-1] if parts2 else ""
                    if str(t2) == in_time and str(p2) == place_key:
                        rv = rv2
                        break
            reviewStatus = None
            reviewNote = ""
            if isinstance(rv, dict):
                reviewStatus = rv.get("status")
                reviewNote = str(rv.get("note") or "")[:200]

            dur_sec = as_num(st.get("durSec") or st.get("dursec") or 0, 0.0)
            match_type = str(st.get("matchType") or "")
            is_office = bool(st.get("isOffice"))
            is_outside = bool(st.get("isOutside"))
            is_problem = bool(st.get("isProblem"))
            problem_rule = ""
            if not reviewStatus and is_problem:
                if (match_type == "none") and (not is_office) and (not is_outside):
                    problem_rule = "VHK: To‘xtash dorixona/geozonaga mos kelmadi yoki ruxsat berilmagan"
                else:
                    problem_rule = "VHK: Qoidabuzarlik (muammo) aniqlandi"

            stops.append(
                {
                    "place": str(st.get("place") or st.get("phName") or "")[:120],
                    "inTime": str(st.get("inTime") or "")[:20],
                    "outTime": str(st.get("outTime") or "")[:20],
                    "matchType": str(st.get("matchType") or "")[:16],
                    "isProblem": bool(st.get("isProblem")),
                    "isOffice": bool(st.get("isOffice")),
                    "isOutside": bool(st.get("isOutside")),
                    "lat": st.get("lat"),
                    "lng": st.get("lng"),
                    "durSec": float(dur_sec) if dur_sec is not None else 0,
                    "duration": str(st.get("duration") or "")[:40],
                    "reviewStatus": reviewStatus,
                    "reviewNote": reviewNote,
                    "problemRule": problem_rule,
                }
            )
        reviews = []
        for k, rv in bag.items():
            if not isinstance(rv, dict):
                continue
            parts = str(k).split("|")
            car_k = parts[1] if len(parts) > 1 else ""
            if compact_plate(car_k) != want:
                continue
            reviews.append(
                {
                    "place": parts[-1] if parts else "",
                    "time": parts[2] if len(parts) > 2 else "",
                    "inTime": parts[2] if len(parts) > 2 else "",
                    "status": rv.get("status"),
                    "note": str(rv.get("note") or "")[:200],
                }
            )
        # GPS trek nuqtalari (xarita uchun) — qisqartirilgan
        points_out = []
        raw_pts = rec.get("points") if isinstance(rec.get("points"), list) else []
        if raw_pts:
            step = max(1, len(raw_pts) // 400)
            for i, p in enumerate(raw_pts):
                if i % step and i != len(raw_pts) - 1:
                    continue
                lat = lng = None
                if isinstance(p, (list, tuple)) and len(p) >= 2:
                    try:
                        lat, lng = float(p[0]), float(p[1])
                    except (TypeError, ValueError):
                        continue
                elif isinstance(p, dict):
                    try:
                        lat = float(p.get("lat") if p.get("lat") is not None else p.get("y"))
                        lng = float(p.get("lng") if p.get("lng") is not None else p.get("x"))
                    except (TypeError, ValueError):
                        continue
                if lat is None or lng is None:
                    continue
                if not (37.0 <= lat <= 46.0 and 55.0 <= lng <= 74.0):
                    continue
                row = [round(lat, 5), round(lng, 5)]
                if isinstance(p, (list, tuple)) and len(p) >= 4:
                    try:
                        row += [int(p[2] or 0), round(float(p[3] or 0), 1)]
                    except (TypeError, ValueError):
                        pass
                points_out.append(row)
                if len(points_out) >= 500:
                    break
        pharms = []
        pharmacy_geo = []
        for p in self.pharmacies():
            if not isinstance(p, dict) or compact_plate(p.get("car")) != want:
                continue
            name = str(p.get("name") or "")[:80]
            if name:
                pharms.append(name)
            lat, lng = p.get("lat"), p.get("lng")
            if lat is not None and lng is not None:
                try:
                    pharmacy_geo.append(
                        {
                            "name": name,
                            "lat": float(lat),
                            "lng": float(lng),
                            "radiusM": int(p.get("radiusM") or 120),
                        }
                    )
                except (TypeError, ValueError):
                    pass
        if not pharms:
            own = analysis.get("ownPharms")
            if isinstance(own, list) and own:
                pharms = [str(x)[:80] for x in own if x]
        if not pharms:
            pharms = self._fleet_pharmacy_names(plate)
        journal = []
        for it in self.journal_items():
            if not isinstance(it, dict):
                continue
            if compact_plate(it.get("car")) != want:
                continue
            start = str(it.get("start") or "")
            if start and not start.startswith(date):
                continue
            journal.append(
                {
                    "kind": it.get("kind"),
                    "reason": it.get("reason") or "",
                    "level": it.get("level") or "",
                    "note": it.get("note") or "",
                    "start": start,
                }
            )
        drv = rec.get("driver") if isinstance(rec.get("driver"), dict) else {}
        drv = self.overlay_driver_name(drv, plate)
        rep = self.get_report(date)
        updated_at = str((rep or {}).get("savedAt") or "")
        synced_at = rec.get("syncedAt")
        try:
            synced_at_n = int(synced_at) if synced_at is not None else 0
        except (TypeError, ValueError):
            synced_at_n = 0
        return {
            "date": date,
            "car": key or plate,
            "name": drv.get("fullName") or drv.get("name") or "",
            "routes": drv.get("routes") or "",
            "hasGps": bool(rec),
            "updatedAt": updated_at,
            "syncedAt": synced_at_n,
            "stale": bool(rec.get("stale")),
            "stats": {
                "km": as_num(stats.get("probeg")),
                "maxSpeed": as_num(stats.get("maxSpeed")),
                "avgSpeed": as_num(stats.get("avgSpeed")),
                "trips": as_num(stats.get("poezdok")),
                "stops": as_num(stats.get("stoyanok")),
                "motoChas": str(stats.get("motoChas") or ""),
            },
            "analysis": {
                "ownVisited": int(as_num(analysis.get("ownVisited"))),
                "totalOwn": int(as_num(analysis.get("totalOwn"))),
                "otherDirection": int(as_num(analysis.get("otherDirection"))),
                "problemStops": int(as_num(analysis.get("problemStops"))),
                "outsideCity": int(as_num(analysis.get("outsideCity"))),
                "ownPharms": analysis.get("ownPharms") if isinstance(analysis.get("ownPharms"), list) else [],
                "missedList": analysis.get("missedList") if isinstance(analysis.get("missedList"), list) else [],
                "score": as_num(score.get("final")),
                "grade": str(score.get("grade") or "—"),
                "breakdown": score.get("breakdown") if isinstance(score.get("breakdown"), list) else [],
            },
            "stops": stops,
            "points": points_out,
            "reviews": reviews,
            "pharmacies": pharms,
            "pharmacyGeo": pharmacy_geo,
            "journal": journal[:30],
            "fuel": self._fuel_day(plate, date),
            "tasks": self.tasks_for(plate, date),
        }

    def driver_month_dates(self, month, plate):
        if not month or not MONTH_RE.match(str(month)):
            return []
        out = []
        for d in self.report_dates():
            if not str(d).startswith(month + "-"):
                continue
            report = self.get_report(d)
            cars = (report or {}).get("cars") if isinstance(report, dict) else {}
            k, _rec = find_by_plate(cars, plate)
            if k:
                out.append(d)
        out.sort()
        return out


STORE = None
OFFICE = None
ATTENDANCE = None
DEPARTURES = None


class _HeaderMap:
    """Serverless uchun sodda HTTP header map."""

    def __init__(self, items):
        self._m = {}
        for k, v in (items or {}).items():
            self._m[str(k).lower()] = v

    def get(self, key, default=None):
        return self._m.get(str(key).lower(), default)

    def __iter__(self):
        return iter(self._m)

    def __contains__(self, key):
        # SimpleHTTPRequestHandler: "If-Modified-Since" in self.headers — 304 uchun kerak
        return str(key).lower() in self._m

    def __getitem__(self, key):
        return self._m[str(key).lower()]


def dispatch_http(method, path, headers, body=b"", client_ip="127.0.0.1"):
    """API so'rovini socket siz qayta ishlash (Vercel serverless)."""
    from io import BytesIO

    init_app()
    h = VaksinamedHandler.__new__(VaksinamedHandler)
    h.directory = DIRECTORY
    h.client_address = (client_ip, 0)
    h.server = type("_Srv", (), {"server_address": (client_ip, 0)})()
    h.command = str(method or "GET").upper()
    h.path = path or "/"
    h.requestline = f"{h.command} {h.path} HTTP/1.1"
    h.request_version = "HTTP/1.1"
    h.protocol_version = "HTTP/1.1"
    h.headers = _HeaderMap(headers or {})
    h.rfile = BytesIO(body or b"")
    h.wfile = BytesIO()
    h.close_connection = True
    h._headers_buffer = []
    try:
        if h.command == "GET":
            h.do_GET()
        elif h.command == "POST":
            h.do_POST()
        elif h.command == "OPTIONS":
            h.do_OPTIONS()
        elif h.command == "HEAD":
            h.do_GET()
        else:
            h.send_error(501)
    except Exception as e:
        raw = json.dumps({"ok": False, "error": str(e)[:200]}, ensure_ascii=False).encode("utf-8")
        return 500, {"Content-Type": "application/json; charset=utf-8"}, raw

    raw = h.wfile.getvalue()
    if not raw:
        return 500, {"Content-Type": "application/json; charset=utf-8"}, b'{"ok":false,"error":"Empty response"}'
    split = raw.find(b"\r\n\r\n")
    if split < 0:
        return 500, {"Content-Type": "text/plain"}, raw
    head = raw[:split].decode("latin-1", errors="replace")
    out_body = raw[split + 4 :]
    lines = head.split("\r\n")
    try:
        status = int(lines[0].split()[1])
    except (IndexError, ValueError):
        status = 500
    out_headers = {}
    for line in lines[1:]:
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        lk = k.strip().lower()
        if lk in ("transfer-encoding", "connection", "content-length"):
            continue
        out_headers[k.strip()] = v.strip()
    return status, out_headers, out_body


_ACTIVITY_SKIP = {
    "/api/ping",
    "/api/map/snap-live",
    "/api/map/snap-route",
    "/api/support/chat",
    "/api/office/cheks/refresh",
}


def _record_http_activity(handler, ctx, obj):
    path = str((ctx or {}).get("path") or "")
    if not path or path in _ACTIVITY_SKIP:
        return
    body = (ctx or {}).get("body") if isinstance((ctx or {}).get("body"), dict) else {}
    sess = handler.current_session()
    u = obj.get("user") if (path == "/api/login" and isinstance(obj.get("user"), dict)) else None
    who = (sess or u or {}).get("username") or ""
    name = (sess or u or {}).get("name") or who
    role = (sess or u or {}).get("role") or ""
    if not who:
        return
    ip = ""
    try:
        ip = handler.client_ip()
    except Exception:
        pass

    cat, act, detail = "tizim", path, ""
    if path == "/api/login":
        cat, act = "kirish", "Tizimga kirdi"
    elif path == "/api/logout":
        cat, act = "kirish", "Tizimdan chiqdi"
    elif path == "/api/password":
        cat, act = "foydalanuvchi", "Parol almashtirildi"
    elif path.startswith("/api/users"):
        cat = "foydalanuvchi"
        if path.endswith("/delete") or body.get("action") == "delete":
            act = "Foydalanuvchi o'chirildi"
        elif path.endswith("/reset") or body.get("password"):
            act = "Foydalanuvchi tahrirlandi / parol"
        else:
            act = "Foydalanuvchi qo'shildi / yangilandi"
        detail = str(body.get("username") or body.get("name") or body.get("id") or "")[:120]
    elif path.startswith("/api/sessions"):
        cat, act = "foydalanuvchi", "Sessiya bekor qilindi"
        detail = str(body.get("sid") or body.get("id") or "")[:80]
    elif path.startswith("/api/attendance/admin/override"):
        cat, act = "davomat", "Davomat tahrirlandi (admin)"
        detail = f"{body.get('username') or body.get('user_id') or ''} · {body.get('date') or ''} · {body.get('inTime') or body.get('in_time') or ''}–{body.get('outTime') or body.get('out_time') or ''}".strip(" ·–")
    elif path.startswith("/api/attendance/admin/mark"):
        cat, act = "davomat", "Davomat qo'lda belgilandi"
        detail = f"{body.get('username') or body.get('user_id') or ''} · {body.get('date') or ''} · {body.get('kind') or body.get('status') or ''}".strip(" ·")
    elif path.startswith("/api/attendance/admin/delete"):
        cat, act = "davomat", "Davomat yozuvi o'chirildi"
        detail = f"{body.get('username') or body.get('user_id') or ''} · {body.get('date') or ''}".strip(" ·")
    elif path.startswith("/api/attendance/admin/schedule"):
        cat, act = "davomat", "Davomat rejasi o'zgartirildi"
    elif path == "/api/attendance/stamp":
        cat, act = "davomat", f"Davomat belgilandi ({body.get('kind') or 'stamp'})"
    elif path.startswith("/api/attendance/face"):
        cat, act = "davomat", "Yuz biometriyasi yangilandi"
    elif path == "/api/office/fuel/month":
        cat, act = "yoqilgi", "Yoqilg'i oyi saqlandi"
        detail = f"Oy: {body.get('month') or ''}"
    elif path == "/api/office/fuel/meta":
        vehicles = body.get("vehicles") if isinstance(body.get("vehicles"), dict) else {}
        docs = body.get("docs") if isinstance(body.get("docs"), dict) else {}
        has_docs = bool(docs)
        has_veh = bool(vehicles)
        if has_docs and not has_veh:
            cat, act = "hujjat", "Hujjat muddatlari saqlandi / tahrirlandi"
        elif has_docs and has_veh:
            cat, act = "yoqilgi", "Avtopark + hujjatlar saqlandi"
        else:
            cat, act = "yoqilgi", "Mashina / narx / karta saqlandi"
        bits = []
        if has_veh:
            bits.append("%d ta mashina" % len(vehicles))
            card_bits = []
            for plate, rec in list(vehicles.items())[:30]:
                if not isinstance(rec, dict):
                    continue
                c = str(rec.get("card") or "").strip()
                if c:
                    last4 = c[-4:] if len(c) >= 4 else c
                    card_bits.append("%s=••%s" % (plate, last4))
            if card_bits:
                bits.append("karta: " + ", ".join(card_bits[:10]))
        if has_docs:
            due_n = 0
            for rec in docs.values():
                if not isinstance(rec, dict):
                    continue
                for key in ("insurance", "tech", "ads", "cylinder"):
                    block = rec.get(key) if isinstance(rec.get(key), dict) else {}
                    if str((block or {}).get("due") or "").strip():
                        due_n += 1
            bits.append("hujjat sanalari: %d" % due_n)
        extra = str((ctx or {}).get("detail_extra") or "").strip()
        if extra:
            bits.append(extra)
        detail = " · ".join(bits)[:240]
    elif path == "/api/office/fuel/restore":
        cat, act = "yoqilgi", "Zaxira nusxadan tiklandi"
    elif path == "/api/office/fuel/meta/restore":
        secs = body.get("sections") or []
        if isinstance(secs, str):
            secs = [secs]
        cat = "tizim"
        if secs == ["docs"] or secs == "docs":
            cat = "hujjat"
        elif "vehicles" in (secs if isinstance(secs, list) else []):
            cat = "yoqilgi"
        act = "Zaxiradan tiklandi (vosstanovleniya)"
        detail = (
            "id=%s · %s · %s"
            % (
                body.get("id") if body.get("id") is not None else body.get("index"),
                ",".join(secs) if isinstance(secs, list) else str(secs),
                str(body.get("fromAt") or "")[:40],
            )
        )[:240]
    elif path == "/api/office/fuel/month/restore":
        cat, act = "yoqilgi", "Oy zaxirasidan tiklandi"
        detail = (
            "oy=%s · id=%s · %s"
            % (
                body.get("month") or "",
                body.get("id") if body.get("id") is not None else body.get("index"),
                str(body.get("fromAt") or "")[:40],
            )
        )[:240]
    elif path == "/api/office/fuel/import":
        cat, act = "yoqilgi", "Excel dan import qilindi"
        detail = str(body.get("month") or "")
    elif path == "/api/office/report":
        cat, act = "vhk", "VHK / Dashboard hisobot saqlandi"
        cars = body.get("cars") if isinstance(body.get("cars"), dict) else {}
        detail = ("Sana: %s · %d ta mashina" % (body.get("date") or "", len(cars)))[:240]
    elif path == "/api/office/dashboard-settings":
        cat, act = "tizim", "Dashboard sozlamalari saqlandi"
    elif path == "/api/office/cheks/scan":
        cat, act = "chek", "Chek qo'shildi / skaner qilindi"
        detail = f"{body.get('plate') or ''} · №{body.get('receiptNo') or ''}".strip(" ·№")
    elif path == "/api/office/cheks/update":
        cat, act = "chek", "Chek tahrirlandi"
        detail = f"ID: {body.get('id') or ''} · {body.get('amount') or ''} {body.get('cardNumber') or ''}".strip(" ·")
    elif path == "/api/office/cheks/delete":
        cat, act = "chek", "Chek o'chirildi"
        detail = f"ID: {body.get('id') or ''}"
    elif path == "/api/office/cheks/sync-fuel":
        cat, act = "chek", "Cheklar yoqilg'iga sinxronlandi"
        detail = f"Oy: {body.get('month') or 'barchasi'}"
    elif path == "/api/office/cheks/refresh-all":
        cat, act = "chek", "Eski cheklar OFD dan yangilandi"
        detail = f"Oy: {body.get('month') or ''}"
    elif path == "/api/office/pharmacies":
        cat, act = "dorixona", "Dorixonalar ro'yxati saqlandi"
        items = body.get("pharmacies") if isinstance(body.get("pharmacies"), list) else []
        detail = f"{len(items)} ta dorixona" if items else ""
    elif path == "/api/office/review":
        cat, act = "vhk", f"To'xtash holati o'zgartirildi ({body.get('status') or ''})"
        detail = f"{body.get('car') or ''} · {body.get('date') or ''}".strip(" ·")
    elif path == "/api/office/departure/note":
        cat, act = "vhk", "Yuk chiqishi izohi saqlandi"
        detail = f"{body.get('car') or ''} · {body.get('date') or ''}".strip(" ·")
    elif path == "/api/office/gps/sync":
        cat, act = "tizim", "GPS ma'lumotlar yangilandi"
        detail = str(body.get("date") or "")
    elif path == "/api/office/gps/config":
        cat, act = "tizim", "GPS sozlamalari saqlandi"
    elif path.startswith("/api/tasks"):
        cat, act = "vazifa", "Kunlik vazifa yangilandi / o'chirildi"
        detail = str(body.get("car") or body.get("text") or "")[:100]
    else:
        return

    OFFICE.log_activity(who=who, name=name, role=role, cat=cat, act=act, detail=detail, ip=ip)


class VaksinamedHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIRECTORY, **kwargs)

    def log_message(self, format, *args):
        if args and ("GET" in str(args[0]) or "POST" in str(args[0])):
            status = args[1] if len(args) > 1 else "?"
            path = args[0].split(" ")[1] if " " in str(args[0]) else str(args[0])
            if not path.endswith((".css", ".js", ".ico", ".png", ".jpg", ".ttf")):
                print(f"  [{status}] {path}")

    def guess_type(self, path):
        ctype = super().guess_type(path)
        if isinstance(ctype, tuple):
            ctype = ctype[0] if ctype else "application/octet-stream"
        ctype = str(ctype or "application/octet-stream")
        # Brauzer mojibake oldini olish — matn fayllarga aniq UTF-8
        if ctype in (
            "text/html",
            "text/css",
            "text/javascript",
            "application/javascript",
            "application/json",
            "text/plain",
        ) and "charset=" not in ctype.lower():
            ctype = ctype + "; charset=utf-8"
        return ctype

    def end_headers(self):
        path = (self.path or "").split("?", 1)[0].lower()
        override = getattr(self, "_cache_override", None)
        if override:
            self._cache_override = None
        # Hech qachon JS/CSS/HTML/API ni immutable qilma — CDN 401 ni 24s zaharlardi
        if override:
            self.send_header("Cache-Control", override)
        elif (
            path.startswith("/api/")
            or path.endswith((".html", ".map"))
            or path in ("/", "")
        ):
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        elif path.endswith((".js", ".css")):
            # Saqlab, har safar Last-Modified bilan tekshiradi: o'zgarmagan bo'lsa 304 (bo'sh javob)
            self.send_header("Cache-Control", "private, no-cache")
        elif is_production() and path.endswith(
            (".svg", ".woff", ".woff2", ".png", ".jpg", ".webp", ".ico")
        ):
            self.send_header("Cache-Control", "public, max-age=3600")
        else:
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.send_header("X-Content-Type-Options", "nosniff")
        # HR iframe: VM_HR_FRAME_ANCESTORS berilsa — CSP; aks holda eski SAMEORIGIN
        try:
            import hr_logistics as _hrl

            ancestors = _hrl.frame_ancestors()
        except Exception:
            ancestors = ""
        if ancestors:
            self.send_header(
                "Content-Security-Policy",
                "frame-ancestors 'self' " + ancestors,
            )
        else:
            self.send_header("X-Frame-Options", "SAMEORIGIN")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("X-VM-Build", VM_BUILD)
        super().end_headers()

    def client_ip(self):
        """Proxy orqasida X-Forwarded-For: nginx append qilsa oxirgi yozuv — haqiqiy client."""
        if is_production() or os.environ.get("VM_TRUST_PROXY") == "1":
            fwd = (self.headers.get("X-Forwarded-For") or "").strip()
            if fwd:
                parts = [p.strip() for p in fwd.split(",") if p.strip()]
                if parts:
                    # $proxy_add_x_forwarded_for: client,...,peer — oxirgi ishonchli
                    return parts[-1]
        return self.client_address[0] if self.client_address else ""

    def same_origin_ok(self):
        """Brauzer Origin yuborsa Host bilan mosligi (CSRF yumshoq himoya)."""
        origin = (self.headers.get("Origin") or "").strip()
        if not origin:
            return True
        try:
            ou = urllib.parse.urlparse(origin)
            origin_host = (ou.hostname or "").lower()
        except Exception:
            return False
        if not origin_host:
            return True
        host_hdr = (self.headers.get("Host") or "").strip()
        host = host_hdr.split(":")[0].strip().lower()
        if host and origin_host == host:
            return True
        if host and origin_host.removeprefix("www.") == host.removeprefix("www."):
            return True
        allowed = (os.environ.get("VM_ALLOWED_ORIGINS") or "").strip()
        for raw in allowed.split(","):
            raw = raw.strip()
            if not raw:
                continue
            try:
                ah = urllib.parse.urlparse(raw if "://" in raw else ("https://" + raw)).hostname
            except Exception:
                ah = None
            if ah and ah.lower() == origin_host:
                return True
        return False

    def is_https(self):
        proto = (self.headers.get("X-Forwarded-Proto") or "").split(",")[0].strip().lower()
        if proto == "https":
            return True
        return False

    def cookie_attrs(self, max_age=SESSION_TTL, embed=False):
        # iframe (boshqa domen): SameSite=None; Secure kerak
        if embed:
            parts = ["HttpOnly", "Path=/", "SameSite=None", f"Max-Age={int(max_age)}", "Secure"]
        else:
            parts = ["HttpOnly", "Path=/", "SameSite=Lax", f"Max-Age={int(max_age)}"]
            if self.is_https():
                parts.append("Secure")
        return "; ".join(parts)

    def read_sid(self):
        raw = self.headers.get("Cookie") or ""
        for part in raw.split(";"):
            part = part.strip()
            if part.startswith(COOKIE + "="):
                return part.split("=", 1)[1].strip()
        return None

    def current_session(self):
        return STORE.get_session(self.read_sid())

    def send_bytes(self, data, content_type="application/octet-stream", code=200, cache="no-store"):
        raw = data if isinstance(data, (bytes, bytearray)) else bytes(data or b"")
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(raw)

    def if_none_match(self, etag):
        """Brauzer shu ETag bilan keshdagi nusxani so'rasa — 304 qaytaramiz (nginx gzip W/ qo'shadi)."""
        inm = str(self.headers.get("If-None-Match") or "")
        if not etag or not inm:
            return False
        for tok in inm.split(","):
            tok = tok.strip()
            if tok.startswith("W/"):
                tok = tok[2:].strip()
            if tok == etag or tok == "*":
                return True
        return False

    def send_not_modified(self, etag):
        self._cache_override = "private, no-cache"
        self.send_response(304)
        self.send_header("ETag", etag)
        self.end_headers()

    def send_json(self, obj, code=200, set_cookie=None, clear_cookie=False, etag=None):
        try:
            if code < 400 and isinstance(obj, dict) and obj.get("ok") is not False:
                ctx = getattr(self, "_audit_ctx", None)
                if ctx:
                    self._audit_ctx = None
                    _record_http_activity(self, ctx, obj)
        except Exception:
            pass
        # Ixcham JSON (gzip NI bu yerda QILMAYMIZ: nginx o'zi gzip qiladi;
        # ikki marta siqilsa brauzer JSON ni o'qiy olmaydi → Live bo'sh qolardi)
        raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        if set_cookie:
            self.send_header(
                "Set-Cookie",
                f"{COOKIE}={set_cookie}; {self.cookie_attrs()}",
            )
        if clear_cookie:
            self.send_header(
                "Set-Cookie",
                f"{COOKIE}=; {self.cookie_attrs(0)}",
            )
        if etag:
            self.send_header("ETag", etag)
            self._cache_override = "private, no-cache"
        self.end_headers()
        self.wfile.write(raw)

    def send_vm_boot_js(self):
        """Xarita raqamlarini 1,2,3… qilish — API orqali (HTML/JS keshidan mustaqil)."""
        js = r"""
(function(){
  var BUILD=%BUILD%;
  window.__VM_BUILD=BUILD;
  function visitScore(inTime){
    var t=0;
    try{
      if(typeof parseTimeStr==='function') t=parseTimeStr(inTime)||0;
      else{
        var m=String(inTime||'').match(/(\d{1,2}):(\d{2})/);
        if(m) t=(+m[1])*3600+(+m[2])*60;
      }
    }catch(e){}
    if(t&&t<4*3600) t+=86400;
    return t||1e12;
  }
  function dayStops(){
    try{
      var day=STATE&&STATE.data&&STATE.currentDate&&STATE.data[STATE.currentDate]
        ?STATE.data[STATE.currentDate][STATE.currentCar]:null;
      var stops=(day&&day.stops)||[];
      var track=(day&&day.points)||[];
      if(typeof prepareStopsList==='function') stops=prepareStopsList(stops);
      if(typeof hydrateStopCoords==='function') stops=hydrateStopCoords(stops,track);
      return stops.filter(function(s){
        if(typeof isMapOfficeStop==='function'&&isMapOfficeStop(s)) return false;
        if(typeof isLongOfficeStop==='function'&&isLongOfficeStop(s)) return false;
        if(typeof isOffice==='function'&&isOffice(s.place)) return false;
        return s&&s.lat&&s.lng;
      });
    }catch(e){return [];}
  }
  function nearestStop(ll,stops){
    var best=null,bestD=1e99,i,s,dlat,dlng,d;
    for(i=0;i<stops.length;i++){
      s=stops[i]; if(!s||!s.lat||!s.lng) continue;
      dlat=Number(s.lat)-ll.lat; dlng=Number(s.lng)-ll.lng;
      d=dlat*dlat+dlng*dlng;
      if(d<bestD){bestD=d;best=s;}
    }
    return best;
  }
  function paintBanner(ok,n){
    // Debug UI yashirin — dizayn buzilmasin
    var ban=document.getElementById('vm-build-banner');
    if(ban) ban.remove();
    var stamp=document.getElementById('vm-build');
    if(stamp) stamp.remove();
    var ov=document.getElementById('map-overlay-info');
    if(ov){
      var base=String(ov.textContent||'').replace(/\s*[·•]\s*m\d+✓?/gi,'').trim();
      ov.textContent=base;
    }
  }
  function forcePins(){
    if(!window.STATE||!STATE.map||typeof L==='undefined'){ paintBanner(false,0); return false; }
    var pins=[], stops=dayStops();
    function consider(layer){
      if(!layer||typeof layer.getLatLng!=='function') return;
      if(!(layer instanceof L.Marker)) return;
      var el=null; try{ el=layer.getElement&&layer.getElement(); }catch(e1){}
      if(!el) return;
      var dot=el.querySelector('.vm-pin-dot');
      if(!dot) return;
      var t=String(dot.textContent||'').trim();
      if(t==='A'||t==='B'||t==='Of'||t==='R') return;
      // 0 / O — ofis
      if(t==='0'||t==='O'||t==='o'){
        dot.textContent='Of';
        return;
      }
      if(!/^\d+$/.test(t)) return;
      var ll=layer.getLatLng();
      var st=nearestStop(ll,stops);
      if(st && typeof isMapOfficeStop==='function' && isMapOfficeStop(st)){
        dot.textContent='Of';
        return;
      }
      if(st && typeof isOffice==='function' && isOffice(st.place)){
        dot.textContent='Of';
        return;
      }
      pins.push({dot:dot,score:st?visitScore(st.inTime):1e12});
    }
    try{ STATE.map.eachLayer(consider); }catch(e2){}
    if(STATE.mapMarkers&&STATE.mapMarkers.length) STATE.mapMarkers.forEach(consider);
    var seen=new Set();
    pins=pins.filter(function(p){ if(seen.has(p.dot)) return false; seen.add(p.dot); return true; });
    if(pins.length<1){ paintBanner(false,0); return false; }
    pins.sort(function(a,b){ return a.score-b.score; });
    pins.forEach(function(p,i){ p.dot.textContent=String(i+1); });
    paintBanner(true,pins.length);
    return true;
  }
  function patchRefresh(){
    if(typeof window.refreshMap!=='function'||window.refreshMap._vmBoot) return;
    var orig=window.refreshMap;
    window.refreshMap=async function(){
      var ret=await orig.apply(this,arguments);
      setTimeout(forcePins,50);
      setTimeout(forcePins,400);
      setTimeout(forcePins,1200);
      return ret;
    };
    window.refreshMap._vmBoot=true;
  }
  function ensureLiveNav(){
    try{
      var u=window.VM_USER;var role=u&&u.role;
      var staff=role==='admin'||role==='admin_pro'||role==='viewer';
      var drv=role==='driver';
      var links=document.querySelectorAll('.nav-rail .nav-links');
      if(!links||!links.length) return;
      links.forEach(function(nav){
        var link=nav.querySelector('a[href="/live"], a[href="/live.html"], a[href="live.html"], #nav-live');
        if(drv||(u&&!staff)){ if(link) link.remove(); return; }
        if(!u){
          if(link){ link.classList.add('staff-only'); link.setAttribute('hidden','hidden'); }
          return;
        }
        if(!link){
          link=document.createElement('a');
          link.href='/live';
          link.className='nav-link staff-only';
          link.id='nav-live';
          link.textContent='Live';
          var fuel=nav.querySelector('a[href="/fuel"], a[href="/fuel.html"], a[href="fuel.html"]');
          var dav=nav.querySelector('a[href="/attendance"], a[href="/attendance.html"], #nav-davomat');
          if(fuel) fuel.insertAdjacentElement('afterend', link);
          else if(dav) dav.insertAdjacentElement('beforebegin', link);
          else nav.appendChild(link);
        } else {
          link.href='/live';
          link.textContent='Live';
          link.classList.add('staff-only');
          link.removeAttribute('hidden');
          link.style.display='';
          link.style.visibility='visible';
        }
        var onLive=/(^|\/)live(\.html)?$/.test(location.pathname||'');
        link.classList.toggle('on', onLive);
      });
    }catch(e){}
  }
  function boot(){
    paintBanner(false,0);
    ensureLiveNav();
    setTimeout(ensureLiveNav,1200);
    // Pin timer / refresh wrap olib tashlandi — refreshMap o'zi 1,2,3 qiladi
  }
  if(document.readyState==='complete') boot();
  else window.addEventListener('load',boot);
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', ensureLiveNav);
  else ensureLiveNav();
})();
""".replace("%BUILD%", json.dumps(VM_BUILD))
        raw = js.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/javascript; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def serve_patched_html(self, filename):
        """HTML ni disktan o'qib: Live menyu + build banner + boot script."""
        fpath = os.path.join(DIRECTORY, filename)
        with open(fpath, "r", encoding="utf-8", errors="replace") as f:
            html = f.read()

        req_path = urllib.parse.urlparse(self.path).path.rstrip("/") or "/"
        if req_path == "/chek":
            html = html.replace('class="app-body"', 'class="app-body page-chek"', 1)
            html = html.replace('class="nav-link on" href="/"', 'class="nav-link" href="/"', 1)
            html = html.replace('class="nav-link on" href="/" aria-current="page"', 'class="nav-link" href="/"', 1)

        # Live menyu — HTML keshidan mustaqil majburiy inject
        if 'href="/live"' not in html and 'href="/live.html"' not in html and "href='/live.html'" not in html:
            for fuel_pat in (
                '<a class="nav-link" href="/fuel">Boshqaruv</a>',
                '<a class="nav-link on" href="/fuel" aria-current="page">Boshqaruv</a>',
                '<a class="nav-link" href="/fuel.html">Boshqaruv</a>',
                '<a class="nav-link on" href="/fuel.html" aria-current="page">Boshqaruv</a>',
            ):
                if fuel_pat in html:
                    html = html.replace(
                        fuel_pat,
                        fuel_pat
                        + '\n      <a class="nav-link" href="/live" id="nav-live">Live</a>',
                        1,
                    )
                    break

        boot = (
            '<script src="/api/live-nav.js?v=%s"></script>\n'
            '<script src="/api/vm-boot.js?v=%s"></script>\n'
        ) % (VM_BUILD, VM_BUILD)

        # Eski debug banner / badge / title prefix — UI dan olib tashlash
        html = re.sub(
            r'<div[^>]*id=["\']vm-build-banner["\'][^>]*>.*?</div>\s*',
            "",
            html,
            flags=re.I | re.S,
        )
        html = re.sub(
            r'<span[^>]*id=["\']vm-build["\'][^>]*>.*?</span>\s*',
            "",
            html,
            flags=re.I | re.S,
        )
        html = re.sub(r"<title>\s*\[[^\]]+\]\s*", "<title>", html, count=1, flags=re.I)
        html = re.sub(
            r"(<title>)([^<]*?)\s*[·•]\s*m\d+(\s*</title>)",
            r"\1\2\3",
            html,
            count=1,
            flags=re.I,
        )

        if "/api/live-nav.js" not in html or "/api/vm-boot.js" not in html:
            if "/api/live-nav.js" not in html and "/api/vm-boot.js" in html:
                html = html.replace(
                    '<script src="/api/vm-boot.js',
                    '<script src="/api/live-nav.js?v=%s"></script>\n'
                    '<script src="/api/vm-boot.js' % VM_BUILD,
                    1,
                )
            elif "/api/vm-boot.js" not in html and "</body>" in html:
                html = html.replace("</body>", boot + "</body>", 1)

        if "VM_BUILD" not in html and "__VM_BUILD" not in html and "<head>" in html:
            html = html.replace(
                "<head>",
                "<head>\n<script>window.__VM_BUILD=%s</script>" % json.dumps(VM_BUILD),
                1,
            )

        # Keshlangan HTML ham yangi office/app skriptlarini olsin
        html = re.sub(
            r'(src=["\']office\.js)\?v=[^"\']*(["\'])',
            r"\1?v=%s\2" % VM_BUILD,
            html,
            flags=re.I,
        )
        html = re.sub(
            r'(src=["\']app-m96\.js)\?v=[^"\']*(["\'])',
            r"\1?v=%s\2" % VM_BUILD,
            html,
            flags=re.I,
        )
        html = re.sub(
            r'(src=["\']cheks\.js)\?v=[^"\']*(["\'])',
            r"\1?v=%s\2" % VM_BUILD,
            html,
            flags=re.I,
        )

        raw = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.send_header("Pragma", "no-cache")
        self.send_header("X-VM-Build", VM_BUILD)
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(raw)

    def redirect(self, loc):
        self.send_response(302)
        self.send_header("Location", loc)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def read_json(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if n > 12 * 1024 * 1024:
            return {}
        if n > 0:
            raw = self.rfile.read(n)
        else:
            # dispatch_http / ba'zi proxy: Content-Length yo'q bo'lishi mumkin
            raw = self.rfile.read() or b"{}"
        try:
            return json.loads(raw.decode("utf-8") or "{}")
        except json.JSONDecodeError:
            return {}

    def require_user(self):
        sess = self.current_session()
        if not sess:
            self.send_json({"ok": False, "error": "Kirish talab qilinadi"}, 401)
            return None
        return sess

    def require_pro(self):
        sess = self.require_user()
        if not sess:
            return None
        if sess.get("role") != "admin_pro":
            self.send_json({"ok": False, "error": "Faqat Admin Pro"}, 403)
            return None
        return sess

    def require_staff(self):
        sess = self.require_user()
        if not sess:
            return None
        if not is_staff(sess):
            self.send_json({"ok": False, "error": "Faqat admin"}, 403)
            return None
        return sess

    def require_ops_read(self):
        """Staff yoki kuzatuvchi — hisobot/dashboard o'qish."""
        sess = self.require_user()
        if not sess:
            return None
        if not can_ops_read(sess):
            self.send_json({"ok": False, "error": "Ruxsat yo'q"}, 403)
            return None
        return sess

    def deny_driver_write(self, sess):
        if is_driver(sess):
            self.send_json({"ok": False, "error": "Haydovchi faqat ko'ra oladi"}, 403)
            return True
        if is_viewer(sess):
            self.send_json(
                {"ok": False, "error": "Kuzatuvchi faqat ko'ra oladi — o'zgartirish mumkin emas"},
                403,
            )
            return True
        return False

    def send_hr_json(self, obj, code=200):
        """HR API javobi — CORS (boshqa domen HR platformasi uchun)."""
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "X-API-Key, Authorization, Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()
        self.wfile.write(raw)

    def require_hr_key(self):
        import hr_api

        ok, err, code = hr_api.check_hr_key(hr_api.extract_api_key(self.headers))
        if not ok:
            self.send_hr_json({"ok": False, "error": err}, code)
            return False
        return True

    def handle_hr_logistics_enter(self):
        """Brauzer: bir martalik ticket → cookie + redirect. API key kerak emas."""
        import hr_logistics

        qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        ticket = (qs.get("ticket") or [""])[0]
        row, err = hr_logistics.consume_ticket(ticket)
        if err:
            self.send_hr_json({"ok": False, "error": err}, 401)
            return
        sess, serr = STORE.login_sso(
            row.get("username"),
            self.client_ip(),
            self.headers.get("User-Agent"),
            source="hr_logistics",
        )
        if serr or not sess:
            self.send_hr_json({"ok": False, "error": serr or "SSO xato"}, 403)
            return
        loc = row.get("path") or "/"
        embed = bool(row.get("embed"))
        self.send_response(302)
        self.send_header("Location", loc)
        self.send_header(
            "Set-Cookie",
            f"{COOKIE}={sess['id']}; {self.cookie_attrs(embed=embed)}",
        )
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def handle_hr_api(self, path, body=None):
        """HR API: o'qish + Logistika menyu/SSO. Asosiy login oqimiga tegmaydi."""
        import hr_api
        import hr_logistics

        # Enter — ticket o'zi maxfiy
        if path == "/api/hr/logistics/enter":
            self.handle_hr_logistics_enter()
            return

        if not self.require_hr_key():
            return

        method = (self.command or "GET").upper()
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        date = (qs.get("date") or [None])[0]
        car = (qs.get("car") or [None])[0]

        if path in ("/api/hr", "/api/hr/", "/api/hr/health"):
            self.send_hr_json(
                {
                    "ok": True,
                    "service": "VaksinaMed HR API",
                    "version": 2,
                    "today": hr_api.today_tashkent(),
                    "endpoints": [
                        "GET /api/hr/health",
                        "GET /api/hr/fleet?date=YYYY-MM-DD",
                        "GET /api/hr/driver?car=01+887+UKA&date=YYYY-MM-DD",
                        "GET /api/hr/tasks?date=YYYY-MM-DD",
                        "GET /api/hr/logistics/menu",
                        "POST /api/hr/logistics/sso",
                        "GET /api/hr/logistics/enter?ticket=...",
                    ],
                    "logistics": {
                        "menu": "/api/hr/logistics/menu",
                        "sso": "POST /api/hr/logistics/sso",
                        "placement": "top_level_Logistika",
                    },
                }
            )
            return

        if path == "/api/hr/fleet":
            data, err = hr_api.hr_fleet(OFFICE, date)
            if err:
                self.send_hr_json({"ok": False, "error": err}, 400)
                return
            self.send_hr_json({"ok": True, **data})
            return

        if path == "/api/hr/driver":
            data, err = hr_api.hr_driver(OFFICE, car or "", date)
            if err:
                self.send_hr_json({"ok": False, "error": err}, 400)
                return
            self.send_hr_json({"ok": True, "driver": data})
            return

        if path == "/api/hr/tasks":
            data, err = hr_api.hr_tasks(OFFICE, date, car)
            if err:
                self.send_hr_json({"ok": False, "error": err}, 400)
                return
            self.send_hr_json({"ok": True, **data})
            return

        if path == "/api/hr/logistics/menu":
            self.send_hr_json({"ok": True, **hr_logistics.menu_payload()})
            return

        if path == "/api/hr/logistics/sso":
            if method != "POST":
                self.send_hr_json(
                    {"ok": False, "error": "POST kerak: {username|hrUser, path, embed?}"},
                    405,
                )
                return
            body = body if isinstance(body, dict) else {}
            username = hr_logistics.resolve_username(body)
            if not username:
                self.send_hr_json(
                    {"ok": False, "error": "username yoki hrUser kerak"},
                    400,
                )
                return
            path_req = body.get("path") or body.get("page") or "/"
            embed = bool(body.get("embed"))
            tid, err = hr_logistics.create_ticket(username, path_req, embed=embed)
            if err:
                code = 503 if "o'chirilgan" in err else 403
                self.send_hr_json({"ok": False, "error": err}, code)
                return
            enter = hr_logistics.enter_url(tid)
            self.send_hr_json(
                {
                    "ok": True,
                    "ticket": tid,
                    "expiresInSec": 90,
                    "path": hr_logistics.normalize_path(path_req),
                    "enterUrl": enter,
                    "embed": embed,
                    "instruction": "Brauzerni enterUrl ga yo'naltiring (yoki iframe src=enterUrl)",
                }
            )
            return

        self.send_hr_json({"ok": False, "error": "Not found"}, 404)

    def is_public(self, path):
        if path in PUBLIC_PATHS:
            return True
        if any(path.startswith(p) for p in PUBLIC_PREFIX):
            return True
        ext = os.path.splitext(path)[1].lower()
        if ext in PUBLIC_STATIC_EXT:
            return True
        return False

    def is_blocked(self, path):
        # Fayl dekodlangan yo'l bo'yicha beriladi — tekshiruv ham shunday bo'lsin (%2E, \, ..)
        decoded = urllib.parse.unquote(path or "/").replace("\\", "/")
        norm = posixpath.normpath("/" + decoded.lstrip("/")).lower()
        segments = [s for s in norm.split("/") if s]
        if any(s.startswith(".") and s != ".well-known" for s in segments):
            return True
        if segments and segments[0] in BLOCKED_DIRS:
            return True
        name = segments[-1].rstrip(" .") if segments else ""
        if name in BLOCKED_NAMES:
            return True
        ext = os.path.splitext(name)[1]
        if ext in BLOCKED_EXT:
            return True
        return False

    def do_OPTIONS(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path or "/"
        self.send_response(200)
        if path.startswith("/api/hr"):
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "X-API-Key, Authorization, Content-Type")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path or "/"
        qs = parsed.query or ""

        # Eski /fuel.html → /fuel (toza manzil)
        if path.endswith(".html"):
            name = path.lstrip("/")
            canon = HTML_CANONICAL.get(name)
            if canon is not None:
                loc = canon + (("?" + qs) if qs else "")
                self.redirect(loc)
                return

        if path.startswith("/api/"):
            self.handle_api_get(path)
            return

        if path == "/gps-proxy":
            sess = self.current_session()
            if not sess:
                self.send_json({"ok": False, "error": "Kirish talab qilinadi"}, 401)
                return
            if is_driver(sess):
                self.send_json({"ok": False, "error": "Haydovchi GPS yuklay olmaydi"}, 403)
                return
            self.handle_gps_proxy(parsed)
            return

        if self.is_blocked(path):
            self.send_error(403, "Ruxsat yo'q")
            return

        if path in ("/offline", "/offline.html"):
            return self.serve_page_file("offline.html")

        sess = None
        # Statik JS/CSS/PNG — session OLMASDAN (tezlik)
        if self.is_public(path) and path not in ("/login.html", "/login"):
            return super().do_GET()

        sess = self.current_session()

        if path in ("/login", "/login.html"):
            if sess:
                self.redirect(home_for(sess))
                return
            return self.serve_page_file("login.html")

        if path in ("/", "/fuel", "/live", "/chek"):
            if not sess:
                self.redirect("/login")
                return
            if is_driver(sess) and path != "/chek":
                self.redirect("/driver")
                return
            if path == "/fuel":
                return self.serve_patched_html("fuel.html")
            if path == "/live":
                return self.serve_patched_html("live.html")
            return self.serve_patched_html("index.html")

        if path in ("/attendance", "/davomat"):
            if not sess:
                self.redirect("/login")
                return
            return self.serve_page_file("attendance.html")

        if path == "/admin":
            if not sess:
                self.redirect("/login")
                return
            if not can_ops_read(sess):
                self.redirect(home_for(sess))
                return
            return self.serve_page_file("admin.html")

        if path == "/audit":
            if not sess:
                self.redirect("/login")
                return
            if not is_admin_pro(sess):
                self.redirect(home_for(sess))
                return
            return self.serve_page_file("audit.html")

        if path == "/driver":
            if not sess:
                self.redirect("/login")
                return
            if not is_driver(sess) and not can_ops_read(sess):
                self.redirect("/")
                return
            return self.serve_page_file("driver.html")

        if path == "/profile":
            if not sess:
                self.redirect("/login")
                return
            return self.serve_page_file("profile.html")

        if self.is_public(path):
            return super().do_GET()

        if not sess:
            if path.endswith("/") or path in PAGE_FILE:
                self.redirect("/login")
            else:
                self.send_json({"ok": False, "error": "Kirish talab qilinadi"}, 401)
            return

        return super().do_GET()

    def do_HEAD(self):
        path = urllib.parse.urlparse(self.path).path or "/"
        if self.is_blocked(path):
            self.send_error(403, "Ruxsat yo'q")
            return
        if path.startswith("/api/"):
            self.send_error(405, "Method Not Allowed")
            return
        if not self.is_public(path) and not self.current_session():
            self.send_error(401, "Kirish talab qilinadi")
            return
        return super().do_HEAD()

    def list_directory(self, path):
        self.send_error(404, "Not found")
        return None

    def serve_page_file(self, filename):
        """Oddiy HTML sahifa (UTF-8, no-store)."""
        fp = os.path.join(DIRECTORY, filename)
        if not os.path.isfile(fp):
            self.send_error(404, "Not found")
            return
        try:
            with open(fp, "rb") as f:
                raw = f.read()
        except OSError:
            self.send_error(404, "Not found")
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.send_header("X-VM-Build", VM_BUILD)
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(raw)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path or "/"
        if path.startswith("/api/"):
            self.handle_api_post(path)
            return
        self.send_json({"ok": False, "error": "Not found"}, 404)

    def handle_api_get(self, path):
        # HR API — alohida, cookie login talab qilinmaydi
        if path.startswith("/api/hr"):
            self.handle_hr_api(path)
            return

        if path == "/api/health":
            payload = {
                "ok": True,
                "ts": iso_now(),
                "build": VM_BUILD,
                "production": is_production(),
                "serverless": is_serverless(),
            }
            if STORE:
                payload["persist"] = STORE.persist_info()
            # Diskdagi login.html yangilanganmi — diagnostika
            try:
                login_p = os.path.join(DIRECTORY, "login.html")
                with open(login_p, "r", encoding="utf-8") as f:
                    login_txt = f.read()
                payload["loginHasBuild"] = ("cb=m95" in login_txt) or ("cb=m96" in login_txt) or (VM_BUILD in login_txt)
                payload["hasAppM96"] = os.path.isfile(os.path.join(DIRECTORY, "app-m96.js"))
            except Exception as e:
                payload["diskErr"] = str(e)[:80]
            self.send_json(payload)
            return

        if path == "/api/vm-build":
            self.send_json({"ok": True, "build": VM_BUILD})
            return

        if path == "/api/live-nav.js":
            js = (
                "(function(){function go(){try{"
                "var u=window.VM_USER;var role=u&&u.role;"
                "var staff=role==='admin'||role==='admin_pro'||role==='viewer';"
                "var drv=role==='driver';"
                "var ns=document.querySelectorAll('.nav-rail .nav-links');"
                "ns.forEach(function(nav){"
                "var a=nav.querySelector('a[href=\"/live\"],a[href=\"/live.html\"],#nav-live');"
                "if(drv||(u&&!staff)){if(a)a.remove();return;}"
                "if(!u){if(a){a.classList.add('staff-only');a.setAttribute('hidden','hidden');}return;}"
                "if(!a){a=document.createElement('a');a.href='/live';a.id='nav-live';"
                "a.className='nav-link staff-only';a.textContent='Live';"
                "var f=nav.querySelector('a[href=\"/fuel\"],a[href=\"/fuel.html\"]');"
                "var d=nav.querySelector('a[href=\"/attendance\"],a[href=\"/attendance.html\"],#nav-davomat');"
                "if(f)f.insertAdjacentElement('afterend',a);"
                "else if(d)d.insertAdjacentElement('beforebegin',a);else nav.appendChild(a);}"
                "a.href='/live';a.textContent='Live';a.classList.add('staff-only');"
                "a.removeAttribute('hidden');a.style.display='';a.style.visibility='visible';"
                "a.classList.toggle('on',/(^|\\/)live(\\.html)?$/.test(location.pathname||''));"
                "var c=nav.querySelector('a[href=\"/chek\"],#nav-chek');"
                "if(u&&!staff&&!drv){if(c)c.remove();}"
                "else if(u){if(!c){c=document.createElement('a');c.href='/chek';c.id='nav-chek';"
                "c.className=drv?'nav-link':'nav-link staff-only';c.textContent='Chek';"
                "var p=nav.querySelector('#btn-admin-panel,a[href=\"/admin\"],#nav-davomat,a[href=\"/attendance\"]');"
                "if(p)p.insertAdjacentElement('afterend',c);else nav.appendChild(c);}"
                "c.href='/chek';c.textContent='Chek';"
                "if(drv)c.classList.remove('staff-only');else c.classList.add('staff-only');"
                "c.removeAttribute('hidden');c.style.display='';c.style.visibility='visible';"
                "c.classList.toggle('on',/(^|\\/)chek\\/?$/.test(location.pathname||''));}"
                "var au=nav.querySelector('a[href=\"/audit\"],#nav-audit');"
                "if(role!=='admin_pro'){if(au)au.remove();}"
                "else{if(!au){au=document.createElement('a');au.href='/audit';au.id='nav-audit';"
                "au.className='nav-link pro-only';au.textContent='Oxirgi amallar';"
                "var p2=nav.querySelector('#btn-admin-panel,a[href=\"/admin\"]');"
                "if(p2)p2.insertAdjacentElement('afterend',au);else nav.appendChild(au);}"
                "au.href='/audit';au.textContent='Oxirgi amallar';au.classList.add('pro-only');"
                "au.removeAttribute('hidden');au.style.display='';au.style.visibility='visible';"
                "au.classList.toggle('on',/(^|\\/)audit(\\.html)?$/.test(location.pathname||''));}"
                "});"
                "}catch(e){}}go();"
                "document.addEventListener('DOMContentLoaded',go);setTimeout(go,400);setTimeout(go,1500);setTimeout(go,4000);setInterval(go,30000);})();"
            )
            raw = js.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/javascript; charset=utf-8")
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
            self.send_header("X-VM-Build", VM_BUILD)
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(raw)
            return

        if path == "/api/vm-boot.js":
            self.send_vm_boot_js()
            return

        if path == "/api/cron/gps-sync":
            secret = (os.environ.get("CRON_SECRET") or "").strip()
            auth = (self.headers.get("Authorization") or "").strip()
            if not secret or auth != f"Bearer {secret}":
                self.send_json({"ok": False, "error": "Unauthorized"}, 401)
                return
            try:
                import gps_sync

                d = gps_sync.today_tashkent()
                # Vercel Fluid: 25s ichida javob — parallel + time budget
                with _gps_sync_lock:
                    # Avval to'liq km (Boomerang), keyin to'xtashlar sync
                    try:
                        gps_sync.refresh_day_trip_km(
                            OFFICE,
                            DIRECTORY,
                            d,
                            time_budget_sec=22,
                            saved_by="cron-km",
                        )
                    except Exception:
                        pass
                    result = (
                        gps_sync.sync_today(
                            OFFICE,
                            DIRECTORY,
                            d,
                            saved_by="cron",
                            time_budget_sec=20,
                            parallel=True,
                            refresh_km=True,
                        )
                        or {}
                    )
                # Kecha: faqat bugun tez tugasa va kecha bo'sh bo'lsa
                if result.get("ok") and not result.get("partial"):
                    yday = gps_sync.yesterday_tashkent()
                    rec = OFFICE.get_report(yday)
                    cars = rec.get("cars") if isinstance(rec, dict) else None
                    if not cars:
                        with _gps_sync_lock:
                            gps_sync.sync_today(
                                OFFICE,
                                DIRECTORY,
                                yday,
                                saved_by="cron-yday",
                                time_budget_sec=18,
                                parallel=True,
                            )
                self.send_json({"ok": True, "date": d, "result": result})
            except Exception as e:
                self.send_json({"ok": False, "error": str(e)[:200]}, 500)
            return

        if path == "/api/me":
            sess = self.require_user()
            if not sess:
                return
            pub = None
            try:
                with STORE.lock:
                    data = STORE._read()
                    u = STORE.find_user(data, uid=sess["user_id"])
                    pub = STORE.public_user(u) if u else None
            except Exception:
                pub = None
            user = pub or {
                "id": sess["user_id"],
                "username": sess["username"],
                "name": sess["name"],
                "role": sess["role"],
                "car": sess.get("car") or "",
            }
            face_enrolled = True
            attendance_ready = True
            try:
                if ATTENDANCE:
                    attendance_ready = True
                    face_enrolled = False  # Face ID o'chirilgan
            except Exception:
                attendance_ready = True
            self.send_json(
                {
                    "ok": True,
                    "user": user,
                    "persist": STORE.persist_info(),
                    "vehicles": (OFFICE.fuel_meta() or {}).get("vehicles") or {},
                    "faceEnrolled": False,
                    "attendanceReady": attendance_ready,
                    "qrReady": True,
                }
            )
            return

        if path == "/api/attendance/me":
            sess = self.require_user()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            payload = ATTENDANCE.me_payload(
                str(sess["user_id"]),
                {
                    "username": sess.get("username"),
                    "name": sess.get("name"),
                    "role": sess.get("role"),
                },
            )
            payload["attendanceExempt"] = STORE.is_attendance_exempt(sess["user_id"])
            self.send_json(payload)
            return

        if path == "/api/attendance/board":
            sess = self.require_ops_read()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            date = (qs.get("date") or [None])[0] or ""
            if not valid_date(date):
                import attendance as att_mod

                date = att_mod.today_str()
            users = STORE.list_users(viewer_role=sess.get("role"))
            # Faqat faol haydovchi + adminlar (Admin Pro davomat ro'yxatida ko'rinmaydi)
            users = [u for u in users if u.get("active", True)]
            users = attendance_roster(users)
            vehicles = (OFFICE.fuel_meta() or {}).get("vehicles") if OFFICE else {}
            self.send_json({"ok": True, **ATTENDANCE.board(date, users, vehicles=vehicles)})
            return

        if path == "/api/attendance/history":
            sess = self.require_user()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            try:
                limit = int((qs.get("limit") or ["60"])[0])
            except (TypeError, ValueError):
                limit = 60
            uid = str(sess["user_id"])
            # Admin / kuzatuvchi boshqa userni ko'ra oladi
            want = (qs.get("userId") or [None])[0]
            if want and can_ops_read(sess):
                uid = str(want)
            self.send_json({
                "ok": True,
                "userId": uid,
                "rows": ATTENDANCE.user_history(uid, limit),
            })
            return

        if path == "/api/attendance/report":
            sess = self.require_ops_read()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            month = (qs.get("month") or [None])[0] or ""
            if not re.match(r"^\d{4}-\d{2}$", str(month or "")):
                import attendance as att_mod

                month = att_mod.today_str()[:7]
            users = [u for u in STORE.list_users(viewer_role=sess.get("role")) if u.get("active", True)]
            users = attendance_roster(users)
            vehicles = (OFFICE.fuel_meta() or {}).get("vehicles") if OFFICE else {}
            self.send_json({"ok": True, **ATTENDANCE.month_report(month, users, vehicles=vehicles)})
            return

        if path == "/api/attendance/hisobot":
            sess = self.require_ops_read()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            period = (qs.get("period") or ["day"])[0]
            date = (qs.get("date") or [""])[0]
            date_from = (qs.get("from") or [""])[0]
            date_to = (qs.get("to") or [""])[0]
            users = [u for u in STORE.list_users(viewer_role=sess.get("role")) if u.get("active", True)]
            users = attendance_roster(users)
            vehicles = (OFFICE.fuel_meta() or {}).get("vehicles") if OFFICE else {}
            res = ATTENDANCE.hisobot(
                period, users, date=date, date_from=date_from, date_to=date_to, vehicles=vehicles
            )
            res["departures"] = departures_for_users(users, res.get("dates") or [])
            self.send_json({"ok": True, **res})
            return

        if path == "/api/attendance/person":
            sess = self.require_ops_read()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            uid = (qs.get("userId") or [None])[0]
            if not uid:
                self.send_json({"ok": False, "error": "userId kerak"}, 400)
                return
            month = (qs.get("month") or [None])[0] or ""
            if not re.match(r"^\d{4}-\d{2}$", str(month or "")):
                import attendance as att_mod

                month = att_mod.today_str()[:7]
            users = STORE.list_users(viewer_role=sess.get("role"))
            users = attendance_roster(users)
            meta = next((u for u in users if str(u.get("id")) == str(uid)), None)
            if not meta:
                self.send_json({"ok": False, "error": "Foydalanuvchi topilmadi"}, 404)
                return
            res = ATTENDANCE.person_month(str(uid), month, meta)
            today = DEPARTURES.now().strftime("%Y-%m-%d") if DEPARTURES else ""
            dep = departures_for_users([meta], [d.get("date") for d in res.get("days") or [] if d.get("date") <= today])
            res["departure"] = dep.get(str(uid))
            self.send_json({"ok": True, **res})
            return

        if path == "/api/attendance/settings":
            sess = self.require_ops_read()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            s = dict(ATTENDANCE.settings())
            s.pop("office_qr_secret", None)
            # O‘qish: xarita uchun lat/lng hammaga. Yozish: faqat Admin Pro (POST da).
            s["officeCoordsVisible"] = bool(sess.get("role") == "admin_pro")
            self.send_json({"ok": True, "settings": s})
            return

        if path == "/api/attendance/remote":
            sess = self.require_ops_read()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            self.send_json({
                "ok": True,
                "grants": ATTENDANCE.list_remote_grants(active_only=True),
            })
            return

        if path == "/api/attendance/qr":
            # Ofis QR maxfiy — faqat admin (kuzatuvchiga emas)
            sess = self.require_staff()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            self.send_json({"ok": True, **ATTENDANCE.get_office_qr()})
            return

        if path == "/api/attendance/qr/image":
            sess = self.require_staff()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            try:
                scale = int((q.get("scale") or ["10"])[0])
            except (TypeError, ValueError):
                scale = 10
            try:
                png = ATTENDANCE.office_qr_png(scale=scale)
            except Exception as e:
                self.send_json({"ok": False, "error": f"QR PNG: {e}"}, 500)
                return
            self.send_bytes(png, content_type="image/png", cache="no-store")
            return

        if path == "/api/users":
            sess = self.require_staff()
            if not sess:
                return
            users = STORE.list_users(viewer_role=sess.get("role"))
            # Davomat/admin ro'yxatida NARX joriy haydovchi ismi
            users = overlay_fleet_driver_names(users)
            self.send_json({"ok": True, "users": users})
            return
        if path == "/api/sessions":
            sess = self.require_staff()
            if not sess:
                return
            self.send_json({
                "ok": True,
                "sessions": STORE.list_sessions(viewer_role=sess.get("role")),
                "me": sess["id"],
            })
            return
        if path == "/api/audit":
            sess = self.require_user()
            if not sess:
                return
            if not is_admin_pro(sess):
                self.send_json({"ok": False, "error": "Faqat Admin Pro ko'ra oladi"}, 403)
                return
            act_rows = OFFICE.activity_list(limit=600)
            _leg_map = {
                "login_ok": ("kirish", "Tizimga kirdi"),
                "login_fail": ("kirish", "Muvaffaqiyatsiz kirish"),
                "sso_ok": ("kirish", "HR Logistika orqali kirdi"),
                "create_user": ("foydalanuvchi", "Foydalanuvchi yaratildi"),
                "delete_user": ("foydalanuvchi", "Foydalanuvchi o'chirildi"),
                "reset_pw": ("foydalanuvchi", "Parol tiklandi"),
                "toggle_active": ("foydalanuvchi", "Foydalanuvchi holati o'zgartirildi"),
                "seed": ("tizim", "Tizim ishga tushirildi"),
            }
            leg_rows = []
            for a in (STORE.audit() or []):
                if not isinstance(a, dict):
                    continue
                raw_act = str(a.get("act") or "")
                mapped = _leg_map.get(raw_act)
                cat_u = mapped[0] if mapped else "foydalanuvchi"
                act_u = mapped[1] if mapped else raw_act
                det_u = str(a.get("detail") or "")
                if det_u == "hr_logistics":
                    det_u = "HR Logistika SSO"
                leg_rows.append({
                    "t": a.get("t") or "",
                    "who": a.get("who") or "",
                    "name": a.get("who") or "",
                    "role": "",
                    "cat": cat_u,
                    "act": act_u,
                    "detail": det_u,
                    "ip": det_u if re.match(r"^\d+\.\d+\.\d+\.\d+$", det_u) else "",
                })
            seen_sig = {(r.get("t"), r.get("who"), r.get("act")) for r in act_rows}
            merged = list(act_rows)
            for lr in leg_rows:
                sig = (lr.get("t"), lr.get("who"), lr.get("act"))
                if sig not in seen_sig:
                    merged.append(lr)
            merged.sort(key=lambda r: str(r.get("t") or ""), reverse=True)
            self.send_json({"ok": True, "audit": merged[:800]})
            return

        qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        date = (qs.get("date") or [None])[0]
        month = (qs.get("month") or [None])[0]
        year = (qs.get("year") or [None])[0]

        if path == "/api/office/bootstrap":
            sess = self.require_user()
            if not sess:
                return
            if is_driver(sess):
                self.send_json({"ok": False, "error": "Haydovchi faqat o'z kabinetidan ko'radi"}, 403)
                return
            office_geo = None
            try:
                from gps_sync import get_office_geofence

                office_geo = get_office_geofence()
            except Exception:
                office_geo = None
            fuel_meta = OFFICE.fuel_meta() or {}
            self.send_json(
                {
                    "ok": True,
                    "pharmacies": OFFICE.pharmacies(),
                    "reviews": {},
                    "reportDates": OFFICE.report_dates(),
                    "telegram": OFFICE.public_telegram(),
                    "gps": OFFICE.gps_status_public(),
                    "persist": STORE.persist_info(),
                    "vehicles": fuel_meta.get("vehicles") or {},
                    "fuelNorms": (OFFICE.dashboard_settings() or {}).get("fuelNorms") or {},
                    "officeGeofence": office_geo,
                }
            )
            return

        if path == "/api/office/pharmacy-places":
            sess = self.require_ops_read()
            if not sess:
                return
            try:
                days = int((qs.get("days") or ["60"])[0])
            except (TypeError, ValueError):
                days = 60
            places = OFFICE.pharmacy_place_suggestions(days)
            meta = OFFICE.gps_zones_catalog_meta()
            self.send_json({
                "ok": True,
                "places": places,
                "zonesCatalog": meta,
            })
            return

        if path == "/api/office/geozones":
            sess = self.require_user()
            if not sess:
                return
            try:
                zones = OFFICE.map_geozones()
            except Exception as e:
                self.send_json({"ok": False, "error": str(e)[:160], "zones": []}, 500)
                return
            meta = OFFICE.gps_zones_catalog_meta()
            self.send_json({"ok": True, "zones": zones, "savedAt": meta.get("savedAt") or ""})
            return

        if path == "/api/office/geocode/reverse":
            sess = self.require_ops_read()
            if not sess:
                return
            try:
                lat = float((qs.get("lat") or [""])[0])
                lng = float((qs.get("lng") or [""])[0])
            except (TypeError, ValueError):
                self.send_json({"ok": False, "error": "lat/lng kerak"}, 400)
                return
            if abs(lat) > 90 or abs(lng) > 180:
                self.send_json({"ok": False, "error": "Koordinata oraligʻi notoʻgʻri"}, 400)
                return
            try:
                q = urllib.parse.urlencode(
                    {
                        "format": "jsonv2",
                        "lat": f"{lat:.7f}",
                        "lon": f"{lng:.7f}",
                        "accept-language": "uz,ru,en",
                        "zoom": "18",
                    }
                )
                req = urllib.request.Request(
                    "https://nominatim.openstreetmap.org/reverse?" + q,
                    headers={
                        "User-Agent": "VaksinaMed-GPS/1.0 (admin pharmacy assign)",
                        "Accept": "application/json",
                    },
                )
                with urllib.request.urlopen(req, timeout=12) as resp:
                    raw = resp.read().decode("utf-8", errors="replace")
                data = json.loads(raw) if raw else {}
                addr = data.get("address") if isinstance(data.get("address"), dict) else {}
                named = (
                    data.get("name")
                    or addr.get("amenity")
                    or addr.get("shop")
                    or addr.get("building")
                    or addr.get("road")
                    or ""
                )
                display = str(data.get("display_name") or "")
                short = str(named or (display.split(",")[0] if display else "")).strip()
                if not short:
                    short = f"Joy {lat:.5f}, {lng:.5f}"
                self.send_json(
                    {
                        "ok": True,
                        "name": short[:120],
                        "detail": display[:240],
                        "lat": lat,
                        "lng": lng,
                    }
                )
            except Exception as e:
                self.send_json(
                    {
                        "ok": True,
                        "name": f"Joy {lat:.5f}, {lng:.5f}",
                        "detail": "",
                        "lat": lat,
                        "lng": lng,
                        "warn": str(e)[:120],
                    }
                )
            return

        if path == "/api/office/place-stops":
            sess = self.require_ops_read()
            if not sess:
                return
            name = str((qs.get("name") or [""])[0] or "").strip()[:120]
            if not name:
                self.send_json({"ok": False, "error": "name kerak"}, 400)
                return
            self.send_json(dict({"ok": True, "name": name}, **OFFICE.place_stops(name)))
            return

        if path == "/api/office/geocode/search":
            sess = self.require_ops_read()
            if not sess:
                return
            q = str((qs.get("q") or [""])[0] or "").strip()[:120]
            if len(q) < 2:
                self.send_json({"ok": False, "error": "Kamida 2 harf yozing", "results": []}, 400)
                return
            params = urllib.parse.urlencode(
                {
                    "format": "jsonv2",
                    "q": q,
                    "countrycodes": "uz",
                    "accept-language": "uz,ru,en",
                    "limit": "8",
                }
            )
            req = urllib.request.Request(
                "https://nominatim.openstreetmap.org/search?" + params,
                headers={
                    "User-Agent": "VaksinaMed-GPS/1.0 (admin pharmacy assign)",
                    "Accept": "application/json",
                },
            )
            try:
                with urllib.request.urlopen(req, timeout=12) as resp:
                    rows = json.loads(resp.read().decode("utf-8", errors="replace") or "[]")
            except Exception as e:
                self.send_json({"ok": False, "error": "Manzil xizmati javob bermadi: " + str(e)[:80], "results": []}, 502)
                return
            results = []
            for r in rows if isinstance(rows, list) else []:
                try:
                    rlat, rlng = float(r.get("lat")), float(r.get("lon"))
                except (TypeError, ValueError):
                    continue
                display = str(r.get("display_name") or "")
                results.append(
                    {
                        "name": str(r.get("name") or display.split(",")[0] or q).strip()[:120],
                        "detail": display[:240],
                        "lat": round(rlat, 7),
                        "lng": round(rlng, 7),
                    }
                )
            self.send_json({"ok": True, "q": q, "results": results})
            return

        if path == "/api/office/gps/status":
            sess = self.require_user()
            if not sess:
                return
            self.send_json({"ok": True, **OFFICE.gps_status_public()})
            return

        if path == "/api/office/gps/config":
            sess = self.require_ops_read()
            if not sess:
                return
            self.send_json({"ok": True, **OFFICE.gps_config_public()})
            return

        if path == "/api/office/dashboard-settings":
            sess = self.require_ops_read()
            if not sess:
                return
            ds = OFFICE.dashboard_settings()
            self.send_json({
                "ok": True,
                "fuelNorms": ds.get("fuelNorms") or {},
                "durable": bool(STORE.persist_info().get("durable")),
            })
            return

        if path == "/api/office/gps/live":
            sess = self.require_ops_read()
            if not sess:
                return
            try:
                import gps_sync
                payload = gps_sync.fetch_live_fleet(OFFICE, DIRECTORY)
                self.send_json(payload)
            except Exception as e:
                self.send_json({"ok": False, "error": str(e)[:200], "units": []}, 500)
            return

        if path == "/api/office/report":
            sess = self.require_user()
            if not sess:
                return
            if is_driver(sess):
                self.send_json({"ok": False, "error": "Haydovchi faqat o'z kabinetidan ko'radi"}, 403)
                return
            if not valid_date(date):
                self.send_json({"ok": False, "error": "Sana noto'g'ri"}, 400)
                return
            report = OFFICE.get_report(date)
            reviews = OFFICE.reviews(date)
            if isinstance(report, dict) and isinstance(report.get("cars"), dict):
                cars = report.get("cars") or {}
                fuel_meta = OFFICE.fuel_meta()
                for plate, rec in list(cars.items()):
                    if not isinstance(rec, dict):
                        continue
                    drv = rec.get("driver") if isinstance(rec.get("driver"), dict) else {}
                    rec["driver"] = OFFICE.overlay_driver_name(drv, rec.get("car") or plate, fuel_meta)
            self.send_json({"ok": True, "report": report, "reviews": reviews})
            return

        if path == "/api/office/fuel/meta":
            sess = self.require_user()
            if not sess:
                return
            if is_driver(sess):
                self.send_json({"ok": False, "error": "Haydovchi faqat o'z kabinetidan ko'radi"}, 403)
                return
            self.send_json({"ok": True, "meta": OFFICE.fuel_meta()})
            return

        if path == "/api/office/fuel/meta/snapshots":
            sess = self.require_user()
            if not sess:
                return
            if not is_admin_pro(sess):
                self.send_json({"ok": False, "error": "Faqat Admin Pro ko'ra oladi"}, 403)
                return
            rows = OFFICE.list_fuel_meta_snapshots(limit=30)
            cur = OFFICE.fuel_meta() or {}
            cur_st = OFFICE._meta_snap_stats(cur)
            self.send_json({
                "ok": True,
                "snapshots": rows,
                "current": {
                    "at": str(cur.get("updatedAt") or "")[:40],
                    "rev": int(cur.get("rev") or 0),
                    **cur_st,
                },
            })
            return

        if path == "/api/office/cheks":
            sess = self.require_user()
            if not sess:
                return
            if is_driver(sess):
                items = OFFICE.cheks_public_for_plate(sess.get("car") or "")
                self.send_json({"ok": True, "sandbox": True, "monitor": True, "driver": True, "items": items})
                return
            if not can_ops_read(sess):
                self.send_json({"ok": False, "error": "Ruxsat yo'q"}, 403)
                return
            items, etag = OFFICE.cheks_public_etag()
            if self.if_none_match(etag):
                self.send_not_modified(etag)
                return
            self.send_json({"ok": True, "sandbox": True, "monitor": True, "items": items}, etag=etag)
            return

        if path == "/api/office/cheks/qr":
            # OFD QR PNG — tashqi CDN kerak emas (preview/modal)
            sess = self.require_user()
            if not sess:
                return
            raw = ""
            try:
                raw = (qs.get("data") or qs.get("u") or qs.get("q") or [""])[0]
            except Exception:
                raw = ""
            raw = str(raw or "").strip()[:500]
            low = raw.lower()
            ok_link = ("soliq.uz" in low) or ("ofd." in low) or ("t=" in low and "r=" in low and "c=" in low)
            if not raw or not ok_link:
                self.send_json({"ok": False, "error": "OFD havola kerak"}, 400)
                return
            try:
                scale = int((qs.get("s") or qs.get("scale") or ["5"])[0])
            except (TypeError, ValueError):
                scale = 5
            scale = max(3, min(10, scale))
            try:
                from qr_pure import make_qr_png
                png = make_qr_png(raw, scale=scale)
            except Exception as e:
                self.send_json({"ok": False, "error": "QR: " + str(e)[:120]}, 500)
                return
            # no-store: har bir chek o‘z QR i — kesh boshqa chek rasmini qo‘ymasligi uchun
            self.send_bytes(png, content_type="image/png", cache="no-store")
            return

        if path == "/api/office/fuel/docs-alerts":
            sess = self.require_user()
            if not sess:
                return
            if is_driver(sess):
                self.send_json({"ok": False, "error": "Haydovchi faqat o'z kabinetidan ko'radi"}, 403)
                return
            if not can_ops_read(sess):
                self.send_json({"ok": False, "error": "Ruxsat yo'q"}, 403)
                return
            hot = 30
            try:
                if qs.get("hot"):
                    hot = int((qs.get("hot") or [30])[0])
            except Exception:
                hot = 30
            data = OFFICE.docs_alerts(hot_days=hot)
            self.send_json({"ok": True, **data})
            return

        if path == "/api/office/fuel/month":
            sess = self.require_user()
            if not sess:
                return
            if is_driver(sess):
                self.send_json({"ok": False, "error": "Haydovchi faqat o'z kabinetidan ko'radi"}, 403)
                return
            try:
                OFFICE.sync_all_cheks_to_fuel(month, min_interval=30)
            except Exception as _sync_err:
                print("[CHEK SYNC ERR]", _sync_err)
            data = OFFICE.fuel_month(month)
            if data is None:
                self.send_json({"ok": False, "error": "Oy noto'g'ri"}, 400)
                return
            self.send_json({
                "ok": True,
                "month": month,
                "data": data,
                "rev": int((data or {}).get("rev") or 0),
                "durable": bool(STORE.persist_info().get("durable")),
                "persist": STORE.persist_info().get("kind") or "",
            })
            return

        if path == "/api/office/fuel/month/snapshots":
            sess = self.require_user()
            if not sess:
                return
            if not is_admin_pro(sess):
                self.send_json({"ok": False, "error": "Faqat Admin Pro ko'ra oladi"}, 403)
                return
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            month = (q.get("month") or [""])[0].strip()
            if not month or not MONTH_RE.match(month):
                self.send_json({"ok": False, "error": "Oy noto'g'ri"}, 400)
                return
            rows = OFFICE.list_fuel_month_snapshots(month, limit=30)
            cur = OFFICE.fuel_month(month) or {}
            cur_st = OFFICE._month_snap_stats(cur)
            self.send_json({
                "ok": True,
                "month": month,
                "snapshots": rows,
                "current": {
                    "at": str(cur.get("savedAt") or "")[:40],
                    "rev": int(cur.get("rev") or 0),
                    **cur_st,
                },
            })
            return

        if path == "/api/office/fuel/gps-km":
            sess = self.require_user()
            if not sess:
                return
            if is_driver(sess):
                self.send_json({"ok": False, "error": "Haydovchi faqat o'z kabinetidan ko'radi"}, 403)
                return
            if not month or not MONTH_RE.match(str(month)):
                self.send_json({"ok": False, "error": "Oy noto'g'ri"}, 400)
                return
            self.send_json({"ok": True, "days": OFFICE.gps_km_month(month)})
            return

        if path == "/api/office/fuel/year":
            sess = self.require_user()
            if not sess:
                return
            if is_driver(sess):
                self.send_json({"ok": False, "error": "Haydovchi faqat o'z kabinetidan ko'radi"}, 403)
                return
            data = OFFICE.fuel_year(year)
            if data is None:
                self.send_json({"ok": False, "error": "Yil noto'g'ri"}, 400)
                return
            self.send_json({"ok": True, "year": str(year), "months": data})
            return

        if path == "/api/office/journal":
            sess = self.require_user()
            if not sess:
                return
            if is_driver(sess):
                self.send_json({"ok": False, "error": "Haydovchi faqat o'z kabinetidan ko'radi"}, 403)
                return
            gps = {}
            if month and MONTH_RE.match(str(month)):
                gps = OFFICE.gps_totals_month(month)
            self.send_json(
                {
                    "ok": True,
                    "items": OFFICE.journal_items(),
                    "pharmacies": OFFICE.pharmacies(),
                    "gps": gps,
                }
            )
            return

        if path in ("/api/departures", "/api/departures/month"):
            sess = self.require_user()
            if not sess:
                return
            if not DEPARTURES:
                self.send_json({"ok": False, "error": "Yuk chiqishi moduli yo'q"}, 500)
                return
            car_q = (qs.get("car") or [None])[0] or ""
            if is_driver(sess):
                car_q = sess.get("car") or ""
                if not compact_plate(car_q):
                    self.send_json({"ok": False, "error": "Mashina biriktirilmagan"}, 400)
                    return
            elif not can_ops_read(sess):
                self.send_json({"ok": False, "error": "Ruxsat yo'q"}, 403)
                return
            today = DEPARTURES.now().strftime("%Y-%m-%d")
            if path == "/api/departures":
                day = date if valid_date(date) else today
                res = DEPARTURES.day(day)
                if car_q:
                    import departure

                    num = departure.plate_number(car_q)
                    res["cars"] = {k: v for k, v in res["cars"].items() if v.get("num") == num}
            else:
                mon = month if month and MONTH_RE.match(str(month)) else today[:7]
                res = DEPARTURES.month(mon, car_q or None)
            res["canEdit"] = is_staff(sess)
            res["today"] = today
            self.send_json({"ok": True, **res})
            return

        if path == "/api/driver/day":
            sess = self.require_user()
            if not sess:
                return
            plate = (qs.get("car") or [None])[0] or ""
            if is_driver(sess):
                plate = sess.get("car") or ""
            elif not can_ops_read(sess):
                self.send_json({"ok": False, "error": "Ruxsat yo'q"}, 403)
                return
            if not compact_plate(plate):
                self.send_json({"ok": False, "error": "Mashina biriktirilmagan"}, 400)
                return
            if not valid_date(date):
                self.send_json({"ok": False, "error": "Sana noto'g'ri"}, 400)
                return
            self.send_json({"ok": True, "day": OFFICE.driver_day(date, plate)})
            return

        if path == "/api/driver/month":
            sess = self.require_user()
            if not sess:
                return
            plate = (qs.get("car") or [None])[0] or ""
            if is_driver(sess):
                plate = sess.get("car") or ""
            elif not can_ops_read(sess):
                self.send_json({"ok": False, "error": "Ruxsat yo'q"}, 403)
                return
            if not compact_plate(plate):
                self.send_json({"ok": False, "error": "Mashina biriktirilmagan"}, 400)
                return
            self.send_json({"ok": True, "dates": OFFICE.driver_month_dates(month, plate)})
            return

        if path == "/api/driver/tasks":
            sess = self.require_user()
            if not sess:
                return
            all_flag = (qs.get("all") or [None])[0]
            car_q = (qs.get("car") or [None])[0] or ""
            if is_driver(sess):
                car_q = sess.get("car") or ""
            elif not can_ops_read(sess):
                self.send_json({"ok": False, "error": "Ruxsat yo'q"}, 403)
                return
            if all_flag and can_ops_read(sess):
                items = OFFICE._task_items()
                items.sort(key=lambda x: str(x.get("createdAt") or ""), reverse=True)
                self.send_json({"ok": True, "tasks": items[:200]})
            elif car_q:
                self.send_json({"ok": True, "tasks": OFFICE.tasks_for(car_q)})
            else:
                items = OFFICE._task_items()
                items.sort(key=lambda x: str(x.get("createdAt") or ""), reverse=True)
                self.send_json({"ok": True, "tasks": items[:200]})
            return

        if path == "/api/support/status":
            sess = self.require_user()
            if not sess:
                return
            try:
                import support_ai

                self.send_json(support_ai.status_payload())
            except Exception as e:
                self.send_json({"ok": False, "error": str(e)[:160]}, 500)
            return

        self.send_json({"ok": False, "error": "Not found"}, 404)

    def handle_api_post(self, path):
        # HR Logistika SSO — asosiy /api/login dan oldin, alohida
        if path.startswith("/api/hr"):
            body = self.read_json()
            self.handle_hr_api(path, body=body)
            return

        body = self.read_json()
        self._audit_ctx = {"path": path, "body": body if isinstance(body, dict) else {}, "method": "POST"}

        # Cookie sessiyali POST: Origin mos kelmasa CSRF deb rad
        if path != "/api/login" and not self.same_origin_ok():
            self.send_json({"ok": False, "error": "Origin ruxsat etilmagan"}, 403)
            return

        if path == "/api/login":
            ip = self.client_ip()
            ok_rl, rl_err = _login_rate_ok(ip)
            if not ok_rl:
                self.send_json({"ok": False, "error": rl_err}, 429)
                return
            # Production: default seed parol — faqat VM_BLOCK_DEFAULT_SEED=1 da blok
            if (
                is_production()
                and os.environ.get("VM_BLOCK_DEFAULT_SEED") == "1"
                and _is_default_seed_password(body.get("username"), body.get("password"))
            ):
                _login_rate_fail(ip)
                self.send_json(
                    {
                        "ok": False,
                        "error": "Default parol o'chirilgan — VM_SEED_PASS / VM_VIEWER_PASS qo'ying",
                    },
                    403,
                )
                return
            sess, err = STORE.login(
                body.get("username"),
                body.get("password"),
                ip,
                self.headers.get("User-Agent"),
            )
            if err:
                _login_rate_fail(ip)
                self.send_json({"ok": False, "error": err}, 401)
                return
            _login_rate_ok_clear(ip)
            self.send_json(
                {
                    "ok": True,
                    "user": {
                        "id": sess["user_id"],
                        "username": sess["username"],
                        "name": sess["name"],
                        "role": sess["role"],
                        "car": sess.get("car") or "",
                    },
                    "redirect": home_for(sess),
                },
                set_cookie=sess["id"],
            )
            return

        if path == "/api/logout":
            STORE.logout(self.read_sid())
            self.send_json({"ok": True}, clear_cookie=True)
            return

        # Kuzatuvchi: faqat o'qish — barcha yozuv POST lar yopiq (xarita OSRM snap / o'z paroli mustasno)
        _viewer_post_ok = {
            "/api/ping",
            "/api/password",
            "/api/support/chat",
            "/api/map/snap-live",
            "/api/map/snap-route",
        }
        if path not in _viewer_post_ok:
            _vs = self.current_session()
            if is_viewer(_vs):
                self.send_json(
                    {
                        "ok": False,
                        "error": "Kuzatuvchi faqat ko'ra oladi — o'zgartirish mumkin emas",
                    },
                    403,
                )
                return

        if path == "/api/ping":
            sess = self.require_user()
            if not sess:
                return
            self.send_json({"ok": True})
            return

        if path == "/api/password":
            sess = self.require_user()
            if not sess:
                return
            ok, err = STORE.change_own_password(
                sess["user_id"], body.get("old_password"), body.get("new_password")
            )
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            self.send_json({"ok": True})
            return

        if path == "/api/users/create":
            sess = self.require_user()
            if not sess:
                return
            role = str(body.get("role") or "admin").strip()
            if role == "driver":
                if not is_staff(sess):
                    self.send_json({"ok": False, "error": "Faqat admin"}, 403)
                    return
            elif role == "admin":
                if not is_staff(sess):
                    self.send_json({"ok": False, "error": "Faqat admin"}, 403)
                    return
            else:
                self.send_json({"ok": False, "error": "Rol noto'g'ri"}, 400)
                return
            user, err = STORE.add_user(
                sess["username"],
                body.get("name"),
                body.get("username"),
                body.get("password"),
                role=role,
                car=body.get("car") or "",
            )
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            self.send_json({"ok": True, "user": user})
            return

        if path == "/api/users/toggle":
            sess = self.require_staff()
            if not sess:
                return
            user, err = STORE.set_active(
                sess["username"], body.get("id"), bool(body.get("active")), sess.get("role")
            )
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            self.send_json({"ok": True, "user": user})
            return

        if path == "/api/users/delete":
            sess = self.require_staff()
            if not sess:
                return
            ok, err = STORE.delete_user(sess["username"], body.get("id"), sess.get("role"))
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            self.send_json({"ok": True})
            return

        if path == "/api/users/update":
            sess = self.require_staff()
            if not sess:
                return
            user, err = STORE.update_user(
                sess["username"], body.get("id"), body, sess.get("role")
            )
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            self.send_json({"ok": True, "user": user})
            return

        if path == "/api/users/reset":
            sess = self.require_staff()
            if not sess:
                return
            ok, err = STORE.reset_password(
                sess["username"], body.get("id"), body.get("password"), sess.get("role")
            )
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            self.send_json({"ok": True})
            return

        if path == "/api/sessions/kick":
            sess = self.require_staff()
            if not sess:
                return
            ok, err = STORE.kick(sess["username"], body.get("id"), sess.get("role"))
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            self.send_json({"ok": True})
            return

        if path == "/api/office/pharmacies":
            sess = self.require_staff()
            if not sess:
                return
            items = OFFICE.save_pharmacies(body.get("pharmacies") or [])
            self.send_json({
                "ok": True,
                "pharmacies": items,
                "durable": bool(STORE.persist_info().get("durable")),
            })

            def _reprocess_pharms():
                try:
                    import gps_sync
                    pharms = list(OFFICE.pharmacies())
                    if gps_sync.anchor_pharmacies(pharms, OFFICE.gps_zones_catalog()):
                        gps_sync.save_learned_geozones(OFFICE, pharms)
                    gps_sync.reprocess_recent(OFFICE, DIRECTORY, limit=45)
                except Exception:
                    pass

            run_bg(_reprocess_pharms)
            return

        if path == "/api/office/learn-geozones":
            sess = self.require_staff()
            if not sess:
                return
            date_arg = body.get("date")

            def _learn_bg():
                try:
                    OFFICE.learn_and_reprocess(DIRECTORY, date_arg)
                except Exception:
                    pass

            if is_serverless():
                try:
                    _learn_bg()
                    self.send_json({
                        "ok": True,
                        "queued": False,
                        "message": "Geozonlar yangilandi"
                    })
                except Exception as e:
                    self.send_json({"ok": False, "error": str(e)[:200]}, 500)
            else:
                run_bg(_learn_bg)
                self.send_json({
                    "ok": True,
                    "queued": True,
                    "message": "Geozonlar fon rejimida o'rganilmoqda va hisobotlar yangilanmoqda"
                })
            return

        if path == "/api/office/sync-wialon-zones":
            # Boomerang geozona katalogini yangilash — biriktirilgan dorixonalarga tegmaydi
            sess = self.require_staff()
            if not sess:
                return
            try:
                import gps_sync

                result = gps_sync.fetch_wialon_zones_catalog(OFFICE, DIRECTORY)
            except Exception as e:
                self.send_json({"ok": False, "error": str(e)[:200]}, 500)
                return
            if not result.get("ok"):
                self.send_json(
                    {
                        "ok": False,
                        "error": str(result.get("error") or "Geozona yuklanmadi")[:200],
                        "configured": bool(result.get("configured")),
                    },
                    400,
                )
                return
            saved = OFFICE.save_gps_zones_catalog(
                result.get("zones") or [],
                sess.get("username") or "admin",
            )
            try:
                days = int(body.get("days") or 60)
            except (TypeError, ValueError):
                days = 60
            places = OFFICE.pharmacy_place_suggestions(days)
            self.send_json(
                {
                    "ok": True,
                    "count": int(saved.get("count") or 0),
                    "savedAt": saved.get("savedAt") or "",
                    "places": places,
                    "zonesCatalog": {
                        "count": int(saved.get("count") or 0),
                        "savedAt": saved.get("savedAt") or "",
                        "savedBy": saved.get("savedBy") or "",
                    },
                    "message": "Boomerang geozonalari katalogga saqlandi (biriktirish o‘zgarmadi)",
                }
            )
            return

        if path == "/api/office/reviews":
            sess = self.require_user()
            if not sess:
                return
            if self.deny_driver_write(sess):
                return
            date_val = body.get("date")
            data, err = OFFICE.set_review(
                date_val,
                body.get("key"),
                {
                    "status": body.get("status"),
                    "note": body.get("note"),
                    "phName": body.get("phName"),
                    "car": body.get("car"),
                    "lat": body.get("lat"),
                    "lng": body.get("lng"),
                    "by": sess.get("username"),
                },
            )
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            # Har qanday review o'zgarishi (Ruxsat / Qoidabuzarlik / bekor) reportni yangilasin
            try:
                import gps_sync

                if (
                    body.get("status") == "allowed"
                    and body.get("phName")
                    and body.get("lat") is not None
                ):
                    pharms = list(OFFICE.pharmacies())
                    if gps_sync.learn_geozone(
                        pharms,
                        body.get("car") or "",
                        body.get("phName"),
                        body.get("lat"),
                        body.get("lng"),
                        gps_sync.pharmacy_anchors(pharms, OFFICE.gps_zones_catalog()),
                    ):
                        OFFICE.save_pharmacies(pharms)
                if valid_date(date_val):
                    gps_sync.reprocess_day(OFFICE, DIRECTORY, date_val)
            except Exception:
                pass
            self.send_json({"ok": True, "reviews": data})
            return

        if path == "/api/map/snap-route":
            sess = self.require_user()
            if not sess:
                return
            pts = body.get("points")
            if not isinstance(pts, list) or len(pts) < 2:
                self.send_json({"ok": False, "error": "points kerak"}, 400)
                return
            if len(pts) > 2500:
                pts = pts[:: max(1, len(pts) // 2000)]
            try:
                import osrm_snap

                result = osrm_snap.snap_track_to_roads(pts)
                self.send_json(result)
            except Exception as e:
                self.send_json({"ok": False, "error": str(e)[:160], "snapped": False}, 500)
            return

        if path == "/api/map/snap-live":
            sess = self.require_user()
            if not sess:
                return
            cur_pt = body.get("cur")
            prev_pt = body.get("prev")
            course = body.get("course")
            if not isinstance(cur_pt, list) or len(cur_pt) < 2:
                self.send_json({"ok": False, "error": "cur kerak"}, 400)
                return
            try:
                import osrm_snap

                result = osrm_snap.snap_live_segment(prev_pt, cur_pt, course=course)
                self.send_json(result)
            except Exception as e:
                self.send_json({"ok": False, "error": str(e)[:160]}, 500)
            return

        if path == "/api/office/analyze":
            # Yagona ball manbai — brauzer JS formulasini almashtiradi
            sess = self.require_user()
            if not sess:
                return
            if self.deny_driver_write(sess):
                return
            date_val = str(body.get("date") or "").strip()
            if date_val and not valid_date(date_val):
                self.send_json({"ok": False, "error": "Sana noto'g'ri"}, 400)
                return
            reenrich = bool(body.get("reenrich"))
            try:
                import gps_sync

                items = body.get("items")
                if isinstance(items, list) and items:
                    results = gps_sync.analyze_client_batch(
                        OFFICE, DIRECTORY, date_val, items, reenrich=reenrich
                    )
                    self.send_json({"ok": True, "source": "server", "results": results})
                    return
                car = str(body.get("car") or "").strip()
                if not car:
                    self.send_json({"ok": False, "error": "Mashina ko'rsatilmagan"}, 400)
                    return
                analysis, stops = gps_sync.analyze_client_payload(
                    OFFICE,
                    DIRECTORY,
                    date_val,
                    car,
                    body.get("stops") or [],
                    body.get("stats"),
                    reenrich=reenrich,
                )
                self.send_json({
                    "ok": True,
                    "source": "server",
                    "car": car,
                    "analysis": analysis,
                    "stops": stops,
                })
            except Exception as e:
                self.send_json({"ok": False, "error": str(e) or "Tahlil xato"}, 500)
            return

        if path == "/api/office/report":
            sess = self.require_user()
            if not sess:
                return
            if self.deny_driver_write(sess):
                return
            # Brauzer to'liq kunni yuborsa ham boshqa plate larni o'chirmasin
            payload, err = OFFICE.save_report(
                body.get("date"),
                body.get("cars") or {},
                sess.get("username"),
                mode="merge",
            )
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            self.send_json({
                "ok": True,
                "savedAt": payload.get("savedAt"),
                "durable": bool(STORE.persist_info().get("durable")),
            })
            return

        if path == "/api/office/dashboard-settings":
            sess = self.require_staff()
            if not sess:
                return
            saved = OFFICE.save_dashboard_settings(body, sess.get("username"))
            self.send_json({
                "ok": True,
                "fuelNorms": saved.get("fuelNorms") or {},
                "durable": bool(STORE.persist_info().get("durable")),
            })
            return

        if path == "/api/office/gps/config":
            sess = self.require_staff()
            if not sess:
                return
            pub = OFFICE.save_gps_config(body, sess.get("username"))

            def run_sync():
                enqueue_gps_sync(OFFICE, DIRECTORY, None, sess.get("username") or "user")

            run_bg(run_sync)
            self.send_json({"ok": True, **pub})
            return

        if path == "/api/office/gps/sync":
            sess = self.require_staff()
            if not sess:
                return
            date_val = str(body.get("date") or "").strip()
            if date_val and not valid_date(date_val):
                self.send_json({"ok": False, "error": "Sana noto'g'ri"}, 400)
                return
            if is_serverless():
                try:
                    import gps_sync
                    import time as _time

                    d = date_val or gps_sync.today_tashkent()
                    force = bool(body.get("force", True))
                    habit = bool(body.get("habit") or body.get("auto"))
                    only_plates = body.get("onlyPlates") or body.get("only_plates")
                    if isinstance(only_plates, str) and only_plates.strip():
                        only_plates = [only_plates.strip()]
                    elif not isinstance(only_plates, (list, tuple)):
                        only_plates = None
                    # habit=True: yengil bo'lak (cron/GitHub to'ldiradi)
                    # Qo'lda YANGILASH: qisqa km + 4 mashina — 504/sekinlik kamayadi
                    budget_sec = 40 if habit else 45
                    max_cars = 4 if not only_plates else None
                    use_parallel = True
                    global _gps_sync_lock_until
                    now = _time.time()

                    def _busy_payload():
                        prev = OFFICE.get_report(d) or {}
                        pcars = prev.get("cars") if isinstance(prev, dict) else {}
                        if not isinstance(pcars, dict):
                            pcars = {}
                        synced = sum(
                            1
                            for r in pcars.values()
                            if isinstance(r, dict) and r.get("syncedAt")
                        )
                        return {
                            "ok": True,
                            "busy": True,
                            "queued": False,
                            "partial": True,
                            "date": d,
                            "cars": len(pcars),
                            "fetched": synced,
                            "chunk": 0,
                            "total": max(len(pcars), synced, 1),
                            **OFFICE.gps_status_public(),
                        }

                    # Neon status — boshqa serverless instance ham bandligini ko'rsatadi
                    pub_st = OFFICE.gps_status_public()
                    if pub_st.get("running"):
                        self.send_json(_busy_payload())
                        return

                    # TTL: eski qulf budget+10s dan oshsa — e'tiborsiz (504 zombie)
                    lock_ttl = float(budget_sec + 25)
                    if _gps_sync_lock_until and now > _gps_sync_lock_until:
                        try:
                            _gps_sync_lock.release()
                        except Exception:
                            pass
                        _gps_sync_lock_until = 0.0
                    if not _gps_sync_lock.acquire(blocking=False):
                        self.send_json(_busy_payload())
                        return
                    _gps_sync_lock_until = now + lock_ttl
                    try:
                        OFFICE.set_gps_status(running=True, date=d, message="Sync boshlandi")
                        km_refresh = {"updated": 0}
                        # Faqat qo'lda force — qisqa km (habit/cron og'ir km qilmasin)
                        do_km = (not habit) and force and not only_plates
                        if do_km:
                            try:
                                km_refresh = gps_sync.refresh_day_trip_km(
                                    OFFICE,
                                    DIRECTORY,
                                    d,
                                    time_budget_sec=18,
                                    saved_by=sess.get("username") or "user-km",
                                ) or {}
                            except Exception as _km_e:
                                km_refresh = {"ok": False, "updated": 0, "error": str(_km_e)[:120]}
                        remain = max(8, budget_sec - (_time.time() - now))
                        result = gps_sync.sync_today(
                            OFFICE,
                            DIRECTORY,
                            d,
                            saved_by=sess.get("username") or "user",
                            time_budget_sec=remain,
                            max_cars=max_cars,
                            force=force,
                            parallel=use_parallel,
                            only_plates=only_plates,
                        ) or {}
                        km_n = int(km_refresh.get("updated") or 0)
                        msg = "Tayyor"
                        if result.get("partial"):
                            msg = "Davom"
                        if km_n:
                            msg = ("Km+%d" % km_n) + (" · " + msg if msg else "")
                        if not result.get("ok"):
                            msg = "Xato"
                        OFFICE.set_gps_status(
                            running=False,
                            cars=int(result.get("cars") or 0),
                            error=str(result.get("error") or "")[:200],
                            date=d,
                            message=msg,
                            fetched=int(result.get("fetched") or 0),
                            total=int(result.get("total") or 0),
                            touch_last_sync=bool(result.get("ok") or km_n),
                        )
                        self.send_json({
                            "ok": bool(result.get("ok") or km_n),
                            "queued": False,
                            "date": d,
                            "cars": int(result.get("cars") or 0),
                            "fetched": int(result.get("fetched") or 0),
                            "chunk": int(result.get("chunk") or 0),
                            "total": int(result.get("total") or 0),
                            "partial": bool(result.get("partial")),
                            "errors": result.get("errors") or [],
                            "error": str(result.get("error") or "")[:200],
                            "kmRefresh": km_refresh,
                            **OFFICE.gps_status_public(),
                        })
                    finally:
                        _gps_sync_lock_until = 0.0
                        try:
                            _gps_sync_lock.release()
                        except Exception:
                            pass
                except Exception as e:
                    _gps_sync_lock_until = 0.0
                    try:
                        _gps_sync_lock.release()
                    except Exception:
                        pass
                    OFFICE.set_gps_status(running=False, error=str(e)[:200], message="Xato")
                    self.send_json({"ok": False, "error": str(e)[:200]}, 500)
                return
            job_id = enqueue_gps_sync(
                OFFICE, DIRECTORY, date_val or None, sess.get("username") or "user"
            )
            self.send_json({"ok": True, "queued": True, "jobId": job_id, "date": date_val, **OFFICE.gps_status_public()})
            return

        if path == "/api/office/telegram":
            sess = self.require_pro()
            if not sess:
                return
            pub = OFFICE.save_telegram(body)
            self.send_json({"ok": True, "telegram": pub})
            return

        if path == "/api/office/telegram/test":
            sess = self.require_pro()
            if not sess:
                return
            tg = OFFICE.settings()["telegram"]
            ok, err = telegram_send(
                tg.get("botToken"),
                tg.get("chatId"),
                "VAKSINA MED — Telegram ulanishi ishlayapti.",
            )
            if not ok:
                self.send_json({"ok": False, "error": err or "Yuborilmadi"}, 400)
                return
            self.send_json({"ok": True})
            return

        if path == "/api/office/telegram/digest":
            sess = self.require_staff()
            if not sess:
                return
            tg = OFFICE.settings()["telegram"]
            if not (tg.get("enabled") and tg.get("botToken") and tg.get("chatId")):
                self.send_json({"ok": True, "skipped": True})
                return
            text = str(body.get("text") or "").strip()
            if not text:
                self.send_json({"ok": False, "error": "Matn yo'q"}, 400)
                return
            ok, err = telegram_send(tg.get("botToken"), tg.get("chatId"), text)
            if not ok:
                self.send_json({"ok": False, "error": err or "Yuborilmadi"}, 400)
                return
            self.send_json({"ok": True})
            return

        if path == "/api/office/fuel/meta":
            sess = self.require_user()
            if not sess:
                return
            if self.deny_driver_write(sess):
                return
            meta = OFFICE.save_fuel_meta(body)
            extra = str(getattr(OFFICE, "_last_fuel_meta_audit", "") or "").strip()
            if extra and isinstance(getattr(self, "_audit_ctx", None), dict):
                self._audit_ctx["detail_extra"] = extra
            self.send_json({"ok": True, "meta": meta})
            return

        if path == "/api/office/fuel/meta/restore":
            sess = self.require_pro()
            if not sess:
                return
            if not is_admin_pro(sess):
                self.send_json({"ok": False, "error": "Faqat Admin Pro tiklay oladi"}, 403)
                return
            idx = body.get("id")
            if idx is None:
                idx = body.get("index")
            sections = body.get("sections")
            if not sections:
                scope = str(body.get("scope") or "all").strip().lower()
                if scope in ("docs", "hujjat"):
                    sections = ["docs"]
                elif scope in ("vehicles", "cars", "mashina"):
                    sections = ["vehicles"]
                elif scope in ("stations",):
                    sections = ["stations"]
                elif scope in ("firm",):
                    sections = ["firm"]
                else:
                    sections = ["docs", "vehicles", "stations", "firm"]
            result, err = OFFICE.restore_fuel_meta_snapshot(idx, sections)
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            if isinstance(getattr(self, "_audit_ctx", None), dict):
                self._audit_ctx["body"] = {
                    **(self._audit_ctx.get("body") if isinstance(self._audit_ctx.get("body"), dict) else {}),
                    "id": idx,
                    "sections": result.get("restored") if isinstance(result, dict) else sections,
                    "fromAt": (result or {}).get("fromAt") or "",
                }
            self.send_json({"ok": True, **(result or {})})
            return

        if path == "/api/office/cheks/scan":
            sess = self.require_user()
            if not sess:
                return
            if is_viewer(sess):
                self.send_json({"ok": False, "error": "Kuzatuvchi faqat ko'ra oladi — o'zgartirish mumkin emas"}, 403)
                return
            drv_mode = is_driver(sess)
            if drv_mode:
                plate = str(sess.get("car") or "").strip()
                if not plate:
                    self.send_json({"ok": False, "error": "Sizga mashina biriktirilmagan"}, 400)
                    return
            else:
                plate = body.get("plate") or body.get("car") or ""
            row, err = OFFICE.cheks_add(
                plate,
                body,
                sess.get("username") or "",
            )
            ret_items = OFFICE.cheks_public_for_plate(plate) if drv_mode else OFFICE.cheks_public()
            if err == "duplicate":
                self.send_json({
                    "ok": True,
                    "sandbox": True,
                    "duplicate": True,
                    "item": OFFICE._chek_pub(row),
                    "items": ret_items,
                })
                return
            if err:
                if isinstance(err, dict):
                    # 200: klient Abort/timeout deb o‘qimasin — needFm xabari ko‘rinsin
                    self.send_json({
                        "ok": False,
                        "error": err.get("error") or "Xato",
                        "needFm": bool(err.get("needFm")),
                        "pending": bool(err.get("pending")),
                        "sandbox": True,
                    })
                    return
                self.send_json({"ok": False, "error": err, "sandbox": True, "needFm": False})
                return
            self.send_json({"ok": True, "sandbox": True, "item": OFFICE._chek_pub(row), "items": ret_items})
            return

        if path == "/api/office/cheks/refresh":
            sess = self.require_user()
            if not sess:
                return
            if is_viewer(sess):
                self.send_json({"ok": False, "error": "Kuzatuvchi faqat ko'ra oladi — o'zgartirish mumkin emas"}, 403)
                return
            drv_mode = is_driver(sess)
            if drv_mode:
                want_p = compact_plate(sess.get("car") or "")
                rid = str(body.get("id") or "").strip()
                own = any(
                    str(x.get("id") or "") == rid and compact_plate(x.get("plate")) == want_p
                    for x in OFFICE.cheks_list()
                    if isinstance(x, dict)
                )
                if not own:
                    self.send_json({"ok": False, "error": "Faqat o'z chekingizni yangilashingiz mumkin"}, 403)
                    return
            row, err = OFFICE.cheks_refresh(body.get("id"), body.get("ofd"))
            if err:
                self.send_json({"ok": False, "error": err, "sandbox": True}, 400)
                return
            ret_items = OFFICE.cheks_public_for_plate(sess.get("car") or "") if drv_mode else OFFICE.cheks_public()
            self.send_json({"ok": True, "sandbox": True, "item": OFFICE._chek_pub(row), "items": ret_items})
            return

        if path == "/api/office/cheks/refresh-all":
            sess = self.require_user()
            if not sess:
                return
            if self.deny_driver_write(sess):
                return
            month = str(body.get("month") or "").strip()
            stats = OFFICE.cheks_refresh_all(month=month)
            out = {"ok": True, "sandbox": True, "items": OFFICE.cheks_public()}
            out.update(stats)
            self.send_json(out)
            return

        if path == "/api/office/cheks/update":
            sess = self.require_user()
            if not sess:
                return
            if self.deny_driver_write(sess):
                return
            row, err = OFFICE.cheks_update(body.get("id"), body, sess.get("username") or "")
            if err:
                self.send_json({"ok": False, "error": err, "sandbox": True}, 400)
                return
            self.send_json({"ok": True, "sandbox": True, "item": OFFICE._chek_pub(row), "items": OFFICE.cheks_public()})
            return

        if path == "/api/office/cheks/delete":
            sess = self.require_user()
            if not sess:
                return
            if self.deny_driver_write(sess):
                return
            ok = OFFICE.cheks_delete(body.get("id"))
            if not ok:
                self.send_json({"ok": False, "error": "Chek topilmadi", "sandbox": True}, 404)
                return
            self.send_json({"ok": True, "sandbox": True, "items": OFFICE.cheks_public()})
            return

        if path == "/api/office/cheks/sync-fuel":
            sess = self.require_user()
            if not sess:
                return
            if self.deny_driver_write(sess):
                return
            month = str(body.get("month") or "").strip() or None
            cnt = OFFICE.sync_all_cheks_to_fuel(month)
            self.send_json({"ok": True, "applied": cnt, "items": OFFICE.cheks_public()})
            return

        if path == "/api/office/fuel/month":
            sess = self.require_user()
            if not sess:
                return
            if self.deny_driver_write(sess):
                return
            try:
                payload, err = OFFICE.save_fuel_month(body.get("month"), body)
            except Exception as e:
                self.send_json({"ok": False, "error": "Saqlash xatosi: " + str(e)[:120]}, 500)
                return
            if err:
                self.send_json({"ok": False, "error": err}, 500 if "Bazaga" in err or "tekshiruvi" in err else 400)
                return
            self.send_json({
                "ok": True,
                "savedAt": payload.get("savedAt"),
                "rev": int(payload.get("rev") or 0),
                "staleSkipped": bool(payload.get("staleSkipped")),
                "durable": bool(STORE.persist_info().get("durable")),
                "persist": STORE.persist_info().get("kind") or "",
                "verified": True,
            })
            return

        if path == "/api/office/fuel/month/restore":
            sess = self.require_pro()
            if not sess:
                return
            if not is_admin_pro(sess):
                self.send_json({"ok": False, "error": "Faqat Admin Pro tiklay oladi"}, 403)
                return
            month = str(body.get("month") or "").strip()
            idx = body.get("id")
            if idx is None:
                idx = body.get("index")
            result, err = OFFICE.restore_fuel_month_snapshot(month, idx)
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            if isinstance(getattr(self, "_audit_ctx", None), dict):
                self._audit_ctx["body"] = {
                    **(self._audit_ctx.get("body") if isinstance(self._audit_ctx.get("body"), dict) else {}),
                    "month": month,
                    "id": idx,
                    "fromAt": (result or {}).get("fromAt") or "",
                }
            self.send_json({"ok": True, **(result or {})})
            return

        if path == "/api/office/journal":
            sess = self.require_user()
            if not sess:
                return
            if self.deny_driver_write(sess):
                return
            if body.get("deleteId"):
                ok, err = OFFICE.delete_journal(body.get("deleteId"))
                if err:
                    self.send_json({"ok": False, "error": err}, 400)
                    return
                self.send_json({"ok": True, "items": OFFICE.journal_items()})
                return
            entry, err = OFFICE.upsert_journal(body.get("entry") or body, sess.get("username"))
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            self.send_json({"ok": True, "entry": entry, "items": OFFICE.journal_items()})
            return

        if path == "/api/driver/tasks":
            sess = self.require_staff()
            if not sess:
                return
            if body.get("deleteId"):
                ok, err = OFFICE.delete_task(body.get("deleteId"))
                if err:
                    self.send_json({"ok": False, "error": err}, 400)
                    return
                self.send_json({"ok": True})
                return
            item, err = OFFICE.add_task(
                body.get("car"), body.get("date"), body.get("text"), sess.get("username")
            )
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            self.send_json({"ok": True, "task": item})
            return

        if path == "/api/driver/refresh":
            # Haydovchi o'z mashinasini GPS dan yangilaydi (rate-limit).
            sess = self.require_user()
            if not sess:
                return
            plate = ""
            if is_driver(sess):
                plate = sess.get("car") or ""
            elif is_staff(sess):
                plate = str(body.get("car") or "").strip()
            else:
                self.send_json({"ok": False, "error": "Ruxsat yo'q"}, 403)
                return
            if not compact_plate(plate):
                self.send_json({"ok": False, "error": "Mashina biriktirilmagan"}, 400)
                return
            try:
                import gps_sync
                d = str(body.get("date") or "").strip() or gps_sync.today_tashkent()
            except Exception:
                d = str(body.get("date") or "").strip()
            if not valid_date(d):
                self.send_json({"ok": False, "error": "Sana noto'g'ri"}, 400)
                return
            try:
                import gps_sync as _gs
                today = _gs.today_tashkent()
            except Exception:
                today = time.strftime("%Y-%m-%d")
            # Faqat bugungi kun — eski kunlarni Wialon dan tortishni cheklaymiz
            if d != today:
                self.send_json({
                    "ok": True,
                    "skipped": True,
                    "reason": "past",
                    "day": OFFICE.driver_day(d, plate),
                })
                return
            key = compact_plate(plate)
            now = time.time()
            last = float(_driver_refresh_at.get(key) or 0)
            force = bool(body.get("force"))
            remain = _DRIVER_REFRESH_COOLDOWN - (now - last)
            if remain > 0 and not (is_staff(sess) and force):
                self.send_json({
                    "ok": True,
                    "skipped": True,
                    "reason": "cooldown",
                    "retryIn": int(remain),
                    "day": OFFICE.driver_day(d, plate),
                })
                return
            _driver_refresh_at[key] = now
            try:
                import gps_sync
                if is_serverless():
                    got_lock = _gps_sync_lock.acquire(blocking=False)
                    if not got_lock:
                        self.send_json({
                            "ok": True,
                            "busy": True,
                            "day": OFFICE.driver_day(d, plate),
                        })
                        return
                    _gps_sync_lock_until = now + 18.0
                    try:
                        result = gps_sync.sync_today(
                            OFFICE,
                            DIRECTORY,
                            d,
                            saved_by=("driver:" + str(sess.get("username") or "drv"))[:40],
                            time_budget_sec=14,
                            max_cars=1,
                            force=True,
                            parallel=False,
                            only_plates=[plate],
                        ) or {}
                    finally:
                        _gps_sync_lock_until = 0.0
                        try:
                            _gps_sync_lock.release()
                        except Exception:
                            pass
                else:
                    with _gps_sync_lock:
                        result = gps_sync.sync_today(
                            OFFICE,
                            DIRECTORY,
                            d,
                            saved_by=("driver:" + str(sess.get("username") or "drv"))[:40],
                            time_budget_sec=None,
                            max_cars=1,
                            force=True,
                            parallel=False,
                            only_plates=[plate],
                        ) or {}
                self.send_json({
                    "ok": bool(result.get("ok", True)),
                    "fetched": int(result.get("fetched") or 0),
                    "error": str(result.get("error") or "")[:200],
                    "day": OFFICE.driver_day(d, plate),
                })
            except Exception as e:
                self.send_json({
                    "ok": False,
                    "error": str(e)[:200],
                    "day": OFFICE.driver_day(d, plate),
                }, 500)
            return

        if path == "/api/support/chat":
            sess = self.require_user()
            if not sess:
                return
            try:
                import support_ai

                result = support_ai.answer_support(
                    message=str(body.get("message") or ""),
                    role=str(sess.get("role") or ""),
                    page=str(body.get("page") or ""),
                    image_data_url=body.get("image"),
                    history=body.get("history") if isinstance(body.get("history"), list) else [],
                    user_id=str(sess.get("user_id") or sess.get("username") or "u"),
                    ui_labels=body.get("ui_labels") if isinstance(body.get("ui_labels"), list) else [],
                    active_label=str(body.get("active_label") or ""),
                    image_text=str(body.get("image_text") or ""),
                )
                code = 200 if result.get("ok") else 400
                self.send_json(result, code)
            except Exception as e:
                self.send_json({"ok": False, "error": str(e)[:200]}, 500)
            return

        if path == "/api/attendance/challenge":
            sess = self.require_user()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            purpose = str(body.get("purpose") or "punch")[:20]
            self.send_json({"ok": True, **ATTENDANCE.issue_challenge(str(sess["user_id"]), purpose)})
            return

        if path == "/api/attendance/enroll":
            sess = self.require_user()
            if not sess:
                return
            self.send_json(
                {
                    "ok": False,
                    "error": "Face ID o'chirilgan. Ofis QR skanerlashdan foydalaning.",
                },
                410,
            )
            return

        if path == "/api/attendance/qr/verify":
            sess = self.require_user()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            result, err = ATTENDANCE.verify_office_qr(
                user_id=str(sess["user_id"]),
                payload=str(body.get("payload") or body.get("qr") or ""),
                lat=body.get("lat"),
                lng=body.get("lng"),
                accuracy=body.get("accuracy"),
                user={
                    "id": sess.get("user_id"),
                    "username": sess.get("username"),
                    "name": sess.get("name"),
                    "role": sess.get("role"),
                },
            )
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            self.send_json(result)
            return

        if path == "/api/attendance/qr/rotate":
            sess = self.require_staff()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            confirm = str(body.get("confirm") or "").strip().lower()
            if confirm not in ("1", "true", "yes", "rotate", "yangilash"):
                self.send_json(
                    {
                        "ok": False,
                        "error": "Tasdiqlang: confirm=yangilash (eski chop etilgan QR ishlamaydi)",
                    },
                    400,
                )
                return
            self.send_json({"ok": True, **ATTENDANCE.rotate_office_qr()})
            return

        if path == "/api/attendance/punch":
            sess = self.require_user()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            if STORE.is_attendance_exempt(sess["user_id"]):
                self.send_json({"ok": False, "error": ATT_EXEMPT_MSG}, 400)
                return
            result, err = ATTENDANCE.punch(
                user_id=str(sess["user_id"]),
                username=str(sess.get("username") or ""),
                name=str(sess.get("name") or ""),
                role=str(sess.get("role") or ""),
                kind=str(body.get("kind") or ""),
                lat=body.get("lat"),
                lng=body.get("lng"),
                accuracy=body.get("accuracy"),
                photo=body.get("photo"),
                credential_id=body.get("credentialId"),
                challenge=body.get("challenge"),
                descriptor=body.get("descriptor"),
                qr_ticket=body.get("qrTicket") or body.get("qr_ticket"),
                car=str(sess.get("car") or ""),
            )
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            self.send_json(result)
            return

        if path == "/api/attendance/settings":
            sess = self.require_staff()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            patch = body if isinstance(body, dict) else {}
            # Oddiy admin ofis koordinatasini o'zgartira olmasin
            if sess.get("role") != "admin_pro" and isinstance(patch.get("office"), dict):
                patch = dict(patch)
                office = dict(patch["office"])
                office.pop("lat", None)
                office.pop("lng", None)
                patch["office"] = office
            saved = ATTENDANCE.save_settings(patch)
            # Sirni javobda yubormaslik
            pub = dict(saved)
            pub.pop("office_qr_secret", None)
            pub["officeCoordsVisible"] = True
            self.send_json({"ok": True, "settings": pub})
            return

        if path == "/api/attendance/remote":
            sess = self.require_staff()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            action = str(body.get("action") or "grant").strip().lower()
            if action in ("revoke", "delete"):
                gid = str(body.get("id") or body.get("grantId") or "")
                if action == "delete":
                    ok, err = ATTENDANCE.delete_remote(gid)
                else:
                    ok, err = ATTENDANCE.revoke_remote(gid)
                if not ok:
                    self.send_json({"ok": False, "error": err or "O'chirilmadi"}, 400)
                    return
                self.send_json({
                    "ok": True,
                    "grants": ATTENDANCE.list_remote_grants(active_only=True),
                })
                return
            if action == "get":
                g = ATTENDANCE.get_remote_grant(str(body.get("id") or body.get("grantId") or ""))
                if not g:
                    self.send_json({"ok": False, "error": "Ruxsat topilmadi"}, 404)
                    return
                self.send_json({"ok": True, "grant": g})
                return
            if action == "update":
                uid = str(body.get("userId") or body.get("user_id") or "").strip()
                users = STORE.list_users(viewer_role=sess.get("role"))
                meta = next((u for u in users if str(u.get("id")) == uid), None) if uid else None
                if meta and (meta.get("attendanceExempt") or meta.get("carRetired")):
                    self.send_json({"ok": False, "error": ATT_EXEMPT_STAFF_MSG}, 400)
                    return
                grant, err = ATTENDANCE.update_remote(
                    str(body.get("id") or body.get("grantId") or ""),
                    user_id=uid or None,
                    username=str((meta or {}).get("username") or body.get("username") or ""),
                    name=str((meta or {}).get("name") or body.get("name") or ""),
                    mode=str(body.get("mode") or "") or None,
                    date=body.get("date"),
                    date_from=body.get("dateFrom") or body.get("date_from"),
                    date_to=body.get("dateTo") or body.get("date_to"),
                    note=body.get("note") if "note" in body else None,
                    updated_by=str(sess.get("username") or ""),
                )
                if err:
                    self.send_json({"ok": False, "error": err}, 400)
                    return
                self.send_json({
                    "ok": True,
                    "grant": grant,
                    "grants": ATTENDANCE.list_remote_grants(active_only=True),
                })
                return
            uid = str(body.get("userId") or body.get("user_id") or "").strip()
            users = STORE.list_users(viewer_role=sess.get("role"))
            meta = next((u for u in users if str(u.get("id")) == uid), None)
            if not meta:
                self.send_json({"ok": False, "error": "Xodim topilmadi"}, 404)
                return
            if meta.get("attendanceExempt") or meta.get("carRetired"):
                self.send_json({"ok": False, "error": ATT_EXEMPT_STAFF_MSG}, 400)
                return
            grant, err = ATTENDANCE.grant_remote(
                user_id=uid,
                username=str(meta.get("username") or ""),
                name=str(meta.get("name") or ""),
                mode=str(body.get("mode") or "day"),
                date=body.get("date"),
                date_from=body.get("dateFrom") or body.get("date_from"),
                date_to=body.get("dateTo") or body.get("date_to"),
                note=str(body.get("note") or ""),
                created_by=str(sess.get("username") or ""),
            )
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            self.send_json({
                "ok": True,
                "grant": grant,
                "grants": ATTENDANCE.list_remote_grants(active_only=True),
            })
            return

        if path == "/api/attendance/geo-check":
            sess = self.require_user()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            self.send_json(
                ATTENDANCE.probe_gps(
                    body.get("lat"),
                    body.get("lng"),
                    body.get("accuracy"),
                )
            )
            return

        if path == "/api/attendance/record":
            sess = self.require_staff()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            uid = str(body.get("userId") or body.get("user_id") or "").strip()
            if not uid:
                self.send_json({"ok": False, "error": "Xodim tanlanmagan"}, 400)
                return
            users = STORE.list_users(viewer_role=sess.get("role"))
            meta = next((u for u in users if str(u.get("id")) == uid), None)
            if not meta:
                self.send_json(
                    {"ok": False, "error": "Xodim topilmadi yoki ruxsat yo'q"},
                    404,
                )
                return
            if meta.get("attendanceExempt") or meta.get("carRetired"):
                self.send_json({"ok": False, "error": ATT_EXEMPT_STAFF_MSG}, 400)
                return
            result, err = ATTENDANCE.admin_save_record(
                editor=sess,
                user_id=uid,
                date=str(body.get("date") or ""),
                in_time=str(body.get("inTime") or body.get("in_time") or ""),
                out_time=str(body.get("outTime") or body.get("out_time") or ""),
                holat=str(body.get("holat") or body.get("status") or "auto"),
                note=str(body.get("note") or body.get("izoh") or ""),
                user_meta=meta,
            )
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            self.send_json(result)
            return

        if path in ("/api/departures/note", "/api/departures/rule"):
            sess = self.require_staff()
            if not sess:
                return
            if not DEPARTURES:
                self.send_json({"ok": False, "error": "Yuk chiqishi moduli yo'q"}, 500)
                return
            by = sess.get("name") or sess.get("username") or ""
            if path == "/api/departures/rule":
                rule = DEPARTURES.save_rule(body, by=by)
                self.send_json({"ok": True, "rule": rule})
                return
            date_v = str(body.get("date") or "")
            car_v = str(body.get("car") or "")
            entry, err = DEPARTURES.set_note(date_v, car_v, body.get("note"), bool(body.get("excused")), by=by)
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            self.send_json({"ok": True, "entry": entry, "day": DEPARTURES.day(date_v)})
            return

        if path == "/api/attendance/tabel-import":
            sess = self.require_staff()
            if not sess:
                return
            if not ATTENDANCE:
                self.send_json({"ok": False, "error": "Davomat moduli yo'q"}, 500)
                return
            users = [dict(u) for u in STORE.list_users(viewer_role=sess.get("role")) if isinstance(u, dict)]
            try:
                import gps_sync

                drivers = gps_sync.overlay_fuel_driver_names(OFFICE, gps_sync.load_fleet_drivers(DIRECTORY))
            except Exception:
                drivers = []
            names_by_car = {}
            for d in drivers or []:
                key = compact_plate(d.get("car"))
                if key and d.get("fullName"):
                    names_by_car.setdefault(key, []).append(str(d.get("fullName")))
            for u in users:
                u["aliases"] = names_by_car.get(compact_plate(u.get("car")), []) if u.get("car") else []
            result, err = ATTENDANCE.tabel_import(
                editor=sess,
                month=str(body.get("month") or ""),
                rows=body.get("rows") if isinstance(body.get("rows"), list) else [],
                users=users,
                mapping=body.get("mapping") if isinstance(body.get("mapping"), dict) else None,
                apply=bool(body.get("apply")),
            )
            if err:
                self.send_json({"ok": False, "error": err}, 400)
                return
            self.send_json(result)
            return

        self.send_json({"ok": False, "error": "Not found"}, 404)

    def handle_gps_proxy(self, parsed):
        params = urllib.parse.parse_qs(parsed.query)
        target_url = params.get("url", [None])[0]
        if not target_url:
            self.send_error(400, "url parametri ko'rsatilmagan")
            return

        parsed_target = urllib.parse.urlparse(target_url)
        if parsed_target.scheme not in ("http", "https"):
            self.send_error(403, "Faqat http/https ruxsat")
            return
        host = (parsed_target.hostname or "").lower()
        # SSRF himoya: faqat Wialon hostlari (lokal/private IP yo'q)
        if host not in ALLOWED_GPS_HOSTS:
            self.send_error(403, f"Ruxsat etilmagan host: {host or parsed_target.netloc}")
            return

        try:
            req = urllib.request.Request(
                target_url,
                headers={
                    "User-Agent": "VaksinamedGPSMonitor/1.0",
                    "Accept": "application/json, text/plain, */*",
                },
            )
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = resp.read()
                content_type = resp.headers.get("Content-Type", "application/json")
                self.send_response(200)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
        except urllib.error.HTTPError as e:
            error_msg = json.dumps(
                {
                    "error": e.code,
                    "message": f"GPS serveridan HTTP {e.code} xatosi: {e.reason}",
                }
            ).encode("utf-8")
            self.send_response(e.code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(error_msg)))
            self.end_headers()
            self.wfile.write(error_msg)
        except urllib.error.URLError as e:
            error_msg = json.dumps(
                {
                    "error": 503,
                    "message": f"GPS serveriga ulanib bo'lmadi: {str(e.reason)}",
                }
            ).encode("utf-8")
            self.send_response(503)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(error_msg)))
            self.end_headers()
            self.wfile.write(error_msg)
        except Exception as e:
            error_msg = json.dumps(
                {"error": 500, "message": f"Server xatosi: {str(e)}"}
            ).encode("utf-8")
            self.send_response(500)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(error_msg)))
            self.end_headers()
            self.wfile.write(error_msg)


GPS_SYNC_INTERVAL = int(os.environ.get("GPS_SYNC_INTERVAL", "300"))
GEOZONE_BOOTSTRAP_DELAY_SEC = int(os.environ.get("GEOZONE_BOOTSTRAP_DELAY_SEC", "90"))
_gps_worker_started = False
_cheks_worker_started = False
_CHEKS_PENDING_LAST = {}
_gps_sync_lock = threading.Lock()
_gps_sync_lock_until = 0.0
_driver_refresh_at = {}
_DRIVER_REFRESH_COOLDOWN = int(os.environ.get("DRIVER_REFRESH_COOLDOWN", "180"))
_GPS_JOB = {"q": [], "active": False, "seq": 0, "lock": threading.Lock()}


def seed_gps_from_env(office):
    token = re.sub(r"\s+", "", os.environ.get("GPS_TOKEN", "")).strip()
    user = os.environ.get("GPS_USER", "").strip()
    password = os.environ.get("GPS_PASSWORD", "").strip()
    host = os.environ.get("GPS_HOST", "http://bms1.gpsavto.uz").strip()
    if not token and not user:
        return
    office.save_gps_config(
        {"host": host or "http://bms1.gpsavto.uz", "token": token, "user": user, "password": password},
        "env",
    )


def enqueue_gps_sync(office, base_dir, date_str=None, saved_by="auto"):
    date_str = str(date_str or "").strip() or None
    with _GPS_JOB["lock"]:
        _GPS_JOB["seq"] += 1
        job_id = _GPS_JOB["seq"]
        _GPS_JOB["q"] = [item for item in _GPS_JOB["q"] if item[0] != date_str]
        _GPS_JOB["q"].append((date_str, str(saved_by or "auto"), job_id))
        need_start = not _GPS_JOB["active"]
        if need_start:
            _GPS_JOB["active"] = True
    if need_start:
        threading.Thread(
            target=_gps_queue_runner,
            args=(office, base_dir),
            daemon=True,
            name="gps-sync-job",
        ).start()
    return job_id


def _gps_queue_runner(office, base_dir):
    try:
        while True:
            with _GPS_JOB["lock"]:
                if not _GPS_JOB["q"]:
                    _GPS_JOB["active"] = False
                    return
                date_str, saved_by, job_id = _GPS_JOB["q"].pop(0)
            try:
                import gps_sync

                d = date_str or gps_sync.today_tashkent()
                office.set_gps_status(
                    running=True, date=d, message="Navbat boshlandi", job_id=job_id
                )
                with _gps_sync_lock:
                    # Km alohida — kun davomida Boomerang bilan bir xil qolsin
                    try:
                        gps_sync.refresh_day_trip_km(
                            office,
                            base_dir,
                            d,
                            time_budget_sec=80,
                            saved_by="%s-km" % (saved_by or "auto"),
                        )
                    except Exception as _km_e:
                        print("[gps-sync km]", _km_e)
                    result = gps_sync.sync_today(
                        office, base_dir, d, saved_by=saved_by, force=True, refresh_km=True
                    ) or {}
                office.set_gps_status(
                    running=False,
                    cars=int(result.get("cars") or 0),
                    error=str(result.get("error") or "")[:200],
                    date=d,
                    message="Tayyor" if result.get("ok") else "Xato",
                    job_id=job_id,
                )
            except Exception as e:
                print("[gps-sync]", e)
                try:
                    office.set_gps_status(
                        running=False, error=str(e)[:200], date=date_str or "", message="Xato", job_id=job_id
                    )
                except Exception:
                    pass
    except Exception as e:
        print("[gps-sync runner]", e)
        with _GPS_JOB["lock"]:
            _GPS_JOB["active"] = False


def start_gps_worker(office, base_dir):
    global _gps_worker_started
    if is_serverless() or _gps_worker_started:
        return
    _gps_worker_started = True

    def auto_tick():
        if not office.gps_config_internal().get("configured"):
            return
        import gps_sync

        d = gps_sync.today_tashkent()
        # Km navbat ichida (_gps_queue_runner) _gps_sync_lock ostida yangilanadi
        enqueue_gps_sync(office, base_dir, d, "auto")
        yday = gps_sync.yesterday_tashkent()
        rec = office.get_report(yday)
        cars = rec.get("cars") if isinstance(rec, dict) else None
        if not cars:
            enqueue_gps_sync(office, base_dir, yday, "auto-kecha")

    threading.Thread(target=auto_tick, daemon=True).start()

    def loop():
        while True:
            time.sleep(max(60, GPS_SYNC_INTERVAL))
            try:
                auto_tick()
            except Exception as e:
                print("[gps-sync loop]", e)

    threading.Thread(target=loop, daemon=True, name="gps-sync").start()


def start_cheks_worker(office):
    """OFD kutilmoqda cheklari uchun fon tekshiruvi (sahifa yopiq bo‘lsa ham ishlaydi)."""
    global _cheks_worker_started
    if is_serverless() or _cheks_worker_started:
        return
    _cheks_worker_started = True

    def loop():
        time.sleep(60)
        while True:
            try:
                office.cheks_refresh_pending(limit=5, gap_sec=300)
            except Exception as e:
                print("[cheks-pending loop]", e)
            time.sleep(60)

    threading.Thread(target=loop, daemon=True, name="cheks-pending").start()


_app_initialized = False
_app_init_lock = threading.Lock()


def init_app(base_dir=None):
    """STORE/OFFICE yuklash — lokal server va Vercel serverless uchun."""
    global STORE, OFFICE, ATTENDANCE, DEPARTURES, _app_initialized
    base_dir = base_dir or DIRECTORY
    with _app_init_lock:
        if _app_initialized:
            return STORE, OFFICE
        os.chdir(base_dir)
        try:
            import support_ai

            # 1) defaults (faqat bo'sh env)  2) .env override=True (server ustun)
            for env_path in (
                os.path.join(base_dir, "scripts", "hr_logistics.env.defaults"),
                "/opt/vaksina/scripts/hr_logistics.env.defaults",
                "/opt/vaksina/app/scripts/hr_logistics.env.defaults",
            ):
                support_ai.load_dotenv(env_path, override=False)
            support_ai.load_dotenv(os.path.join(base_dir, ".env"), override=True)
        except Exception:
            pass
        production_checks()
        persist = make_persist(base_dir)
        STORE = AuthStore(persist)
        OFFICE = OfficeStore(persist, os.path.join(base_dir, "office-seed.json"))
        try:
            import attendance as attendance_mod

            ATTENDANCE = attendance_mod.AttendanceStore(persist)
        except Exception as e:
            print("[attendance-init]", e)
            ATTENDANCE = None
        try:
            import departure

            DEPARTURES = departure.DepartureService(persist, OFFICE.get_report, TZ_TASHKENT, departure_excuse)
        except Exception as e:
            print("[departure-init]", e)
            DEPARTURES = None
        try:
            mig = OFFICE.migrate_stop_clock()
            if mig:
                print("[stop-clock-migrate]", mig)
        except Exception as e:
            print("[stop-clock-migrate]", e)
        try:
            mig = OFFICE.migrate_nearby_seed()
            if mig:
                print("[nearby-seed]", mig)
        except Exception as e:
            print("[nearby-seed]", e)
        seed_gps_from_env(OFFICE)
        if not is_serverless():
            start_gps_worker(OFFICE, base_dir)
            start_cheks_worker(OFFICE)

            def bootstrap_geozones():
                # Restartdan keyingi birinchi sahifa yuklanishi bilan CPU talashmasin
                time.sleep(GEOZONE_BOOTSTRAP_DELAY_SEC)
                try:
                    with _gps_sync_lock:
                        OFFICE.learn_and_reprocess(base_dir)
                except Exception as e:
                    print("[geozone-bootstrap]", e)

            threading.Thread(target=bootstrap_geozones, daemon=True, name="geozone-bootstrap").start()
        _app_initialized = True
    return STORE, OFFICE


def main():
    global STORE, OFFICE
    try:
        import support_ai

        for env_path in (
            os.path.join(DIRECTORY, "scripts", "hr_logistics.env.defaults"),
            "/opt/vaksina/scripts/hr_logistics.env.defaults",
            "/opt/vaksina/app/scripts/hr_logistics.env.defaults",
        ):
            support_ai.load_dotenv(env_path, override=False)
        support_ai.load_dotenv(os.path.join(DIRECTORY, ".env"), override=True)
    except Exception:
        pass
    parser = argparse.ArgumentParser(description="VaksinaMed GPS Monitor Server")
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--dir", type=str, default=DIRECTORY)
    args = parser.parse_args()
    if os.environ.get("PORT"):
        args.port = int(os.environ["PORT"])

    init_app(args.dir)

    seed_note = ""
    if STORE.seeded:
        seed_note = f"""
  |  Admin Pro login : {SEED_USER:<22} |
  |  Parol: VM_SEED_PASS (.env)             |
  |  Birinchi ish: panelda parolni almashtiring! |"""
    viewer_note = f"""
  |  Kuzatuvchi login: {SEED_VIEWER_USER:<20} |
  |  Kuzatuvchi parol: {SEED_VIEWER_PASS:<20} |
  |  (faqat ko'rish — o'zgartira olmaydi)   |"""

    persist_line = "PostgreSQL + lokal zaxira (qoladi)" if STORE.persist_info().get("durable") else "lokal fayl"
    if not STORE.persist_info().get("durable") and is_production():
        print(
            "\n  [DIQQAT] DATABASE_URL yo'q — ma'lumotlar saqlanmaydi.\n"
            "  Vercel: Neon PostgreSQL ulang.\n"
        )
    import hr_api as _hr

    hr_line = "yoqilgan (VM_HR_API_KEY)" if _hr.hr_api_key() else "ochiq emas — VM_HR_API_KEY qo'ying"
    try:
        import support_ai as _sup

        ai_line = "AI yoqilgan" if _sup.ai_enabled() else "FAQ (OPENAI_API_KEY qo'ying)"
    except Exception:
        ai_line = "modul yo'q"

    print(f"""
  +==========================================+
  |   VaksinaMed Fleet Control — Server      |
  +==========================================+
  |  Manzil: http://localhost:{args.port:<14}  |
  |  Kirish: login + parol majburiy          |
  |  Saqlash: {persist_line:<29} |
  |  HR API: {hr_line:<30} |
  |  Yordamchi: {ai_line:<27} |{seed_note}{viewer_note}
  +==========================================+
  Toxtatish: Ctrl+C
""")

    class ReuseServer(ThreadingHTTPServer):
        allow_reuse_address = True
        daemon_threads = True

    with ReuseServer(("", args.port), VaksinamedHandler) as httpd:
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n\n  [OK] Server to'xtatildi.")
            sys.exit(0)


if __name__ == "__main__":
    main()
