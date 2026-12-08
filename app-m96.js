'use strict';
/* =========================================================
   VaksinaMed GPS Monitor — app.js (To'liq versiya)
   ========================================================= */

// Haydovchilar: fleet-data.js (window.DRIVERS)
const DRIVERS = window.DRIVERS || [];

// ── 2. HOLAT VA SAQLASH ─────────────────────────────────────
const STATE = {
    currentCar:  null,
    currentDate: null,
    data:        {},   // { 'YYYY-MM-DD': { 'car_key': processedData } }
    history:     [],   // tarix ['YYYY-MM-DD']
    fuelNorms:   { gas: 14, benzin: 12, diesel: 10 },
    gpsConfig:   null,
    map:         null,
    mapMarkers:  [],
    mapLine:     null,
    mapRouteMain: null,
    mapRouteArrows: null,
    mapRouteGen: 0,
    mapTelemetry: null,
    showTrackTelemetry: false,
    pharmacies:  [],
    reviews:     {}
};

const UZ_MONTHS = ['Yanvar','Fevral','Mart','Aprel','May','Iyun','Iyul','Avgust','Sentabr','Oktabr','Noyabr','Dekabr'];
const UZ_MONTHS_SHORT = ['Yan','Fev','Mar','Apr','May','Iyn','Iyl','Avg','Sen','Okt','Noy','Dek'];

function uiTxt(s) {
    if (s == null || s === '') return s;
    return typeof uzUi === 'function' ? uzUi(s) : s;
}

function isCoordPlace(s) {
    return /^-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?$/.test(String(s || '').trim());
}

/** Boomerangdan kelgan buzilgan manzil (sasasas va h.k.) */
function isJunkPlace(s) {
    const t = String(s || '').trim();
    if (!t) return true;
    if (isCoordPlace(t)) return false;
    const compact = t.replace(/[\s\d.,\-_/]+/g, '');
    if (compact.length >= 4 && /^(.)\1+$/i.test(compact)) return true;
    if (/^(sa){2,}|(as){2,}|test+|asdf|qwerty|xxx+/i.test(compact)) return true;
    if (compact.length >= 5 && new Set(compact.toLowerCase()).size <= 2) return true;
    return false;
}

function cleanPlaceLabel(s) {
    const t = String(s || '').trim();
    if (!t || isJunkPlace(t)) return '';
    return t;
}

function validUzCoord(lat, lng) {
    const y = Number(lat);
    const x = Number(lng);
    return Number.isFinite(y) && Number.isFinite(x) && y >= 37 && y <= 46 && x >= 55 && x <= 74;
}

function normalizeTrackPoints(pts) {
    if (!Array.isArray(pts)) return [];
    const out = [];
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        let lat, lng, t = 0, s = 0;
        if (Array.isArray(p) && p.length >= 2) {
            lat = Number(p[0]); lng = Number(p[1]);
            if (p.length >= 3) t = Number(p[2]) || 0;
            if (p.length >= 4) s = Number(p[3]) || 0;
        } else if (p && typeof p === 'object') {
            lat = Number(p.lat != null ? p.lat : p.y);
            lng = Number(p.lng != null ? p.lng : p.x);
            t = Number(p.t || p.time || p.ts || 0) || 0;
            s = Number(p.s != null ? p.s : (p.speed != null ? p.speed : 0)) || 0;
        } else continue;
        if (!validUzCoord(lat, lng)) continue;
        const row = [Math.round(lat * 1e5) / 1e5, Math.round(lng * 1e5) / 1e5];
        if (t > 0 || s > 0) {
            row.push(t > 1e12 ? Math.floor(t / 1000) : Math.floor(t));
            row.push(Math.round(s * 10) / 10);
        }
        out.push(row);
    }
    return out;
}

function trackLatLngs(pts) {
    return normalizeTrackPoints(pts).map(p => [p[0], p[1]]);
}

function fmtTrackTs(unixSec) {
    const sec = Number(unixSec) || 0;
    if (sec < 1e8) return '—';
    try {
        const d = new Date(sec * 1000);
        const pad = (n) => String(n).padStart(2, '0');
        const local = new Date(d.getTime() + 5 * 3600 * 1000);
        return local.getUTCFullYear() + '-' + pad(local.getUTCMonth() + 1) + '-' + pad(local.getUTCDate())
            + ' ' + pad(local.getUTCHours()) + ':' + pad(local.getUTCMinutes()) + ':' + pad(local.getUTCSeconds());
    } catch (e) {
        return '—';
    }
}

function trackHasTelemetry(pts) {
    const n = normalizeTrackPoints(pts);
    return n.some(p => p.length >= 3 && p[2] > 0);
}
let CAL = { y: new Date().getFullYear(), m: new Date().getMonth() };

// ── LocalStorage ─────────────────────────────────────────────
function gpsConfigSafe(cfg) {
    if (!cfg || typeof cfg !== 'object') return null;
    return {
        host: cfg.host || '',
        user: cfg.user || '',
        hasToken: !!(cfg.token || cfg.hasToken),
        hasPassword: !!(cfg.password || cfg.hasPassword),
        serverConfigured: !!(cfg.serverConfigured || cfg.configured || cfg.token || cfg.password || cfg.hasToken || cfg.hasPassword)
    };
}

const VM_LOCAL_KEY = 'vm_gps_v4';

function saveAll() {
    try {
        // Trek nuqtalari localStorage ga yozilmasin — stringify sekin + kvota
        // Faqat oxirgi 40 kun — katta tarix UI ni sekinlatmasin
        const hist = [...(STATE.history || [])].sort((a, b) => b.localeCompare(a)).slice(0, 40);
        if (hist.length < (STATE.history || []).length) STATE.history = hist;
        const keep = new Set(hist);
        const slim = {};
        Object.keys(STATE.data || {}).forEach((d) => {
            if (keep.size && !keep.has(d)) return;
            const day = STATE.data[d];
            if (!day || typeof day !== 'object') return;
            slim[d] = {};
            Object.keys(day).forEach((car) => {
                const rec = day[car];
                if (!rec || typeof rec !== 'object') return;
                slim[d][car] = {
                    stops: rec.stops,
                    stats: rec.stats,
                    analysis: rec.analysis,
                    score: rec.score,
                    syncedAt: rec.syncedAt,
                    clockTz: rec.clockTz
                    // points — faqat xotirada
                };
            });
        });
        localStorage.setItem(VM_LOCAL_KEY, JSON.stringify({
            data: slim,
            history: hist,
            fuelNorms: STATE.fuelNorms,
            gpsConfig: gpsConfigSafe(STATE.gpsConfig)
        }));
    } catch(e) {
        if (e.name === 'QuotaExceededError') {
            const keep = [...STATE.history].sort((a,b)=>b.localeCompare(a)).slice(0,20);
            STATE.history = keep;
            const trimmed = {};
            keep.forEach(d => { if (STATE.data[d]) trimmed[d] = STATE.data[d]; });
            STATE.data = trimmed;
            try { saveAll(); } catch(_) {}
        }
    }
}

function loadAll() {
    try {
        let s = localStorage.getItem(VM_LOCAL_KEY);
        let legacy = false;
        if (!s) {
            // v3 to'xtash soatlari UTC edi — kunlar serverdan qayta olinadi
            s = localStorage.getItem('vm_gps_v3');
            legacy = !!s;
            localStorage.removeItem('vm_gps_v3');
        }
        if (!s) return;
        const p = JSON.parse(s);
        if (legacy) p.data = {};
        STATE.data      = p.data      || {};
        STATE.history   = p.history   || [];
        STATE.fuelNorms = p.fuelNorms || { gas:14, benzin:12, diesel:10 };
        // Eski localStorage dagi GPS parol/token ni o'qib, xotiraga ham saqlamaymiz
        if (p.gpsConfig) {
            STATE.gpsConfig = gpsConfigSafe(p.gpsConfig);
            if (p.gpsConfig.password || p.gpsConfig.token) saveAll();
        }
        // Tarixni tiklaymiz, lekin ochilish sanasini loadAll emas —
        // har doim bugunga qo‘yamiz (eski avgust/kecha kalendariga qolib ketmasin).
        if (STATE.history.length) {
            const sorted = [...STATE.history].sort((a, b) => b.localeCompare(a));
            STATE._lastCachedDate = sorted[0];
        }
        try {
            STATE.showTrackTelemetry = localStorage.getItem('vm_show_track_tele') === '1';
        } catch (_) {}
    } catch(e) { console.error('loadAll:', e); }
}

// Yordamchi
function dateStr(date) {
    return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}
function parseTimeStr(s) {
    if (!s) return 0;
    const m = String(s).trim().match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return 0;
    return (parseInt(m[1], 10) || 0) * 3600
        + (parseInt(m[2], 10) || 0) * 60
        + (parseInt(m[3], 10) || 0);
}

/** HH:MM:SS — bir xil format (Toshkent soati, GPS dan) */
function normalizeClock(s) {
    if (!s && s !== 0) return '';
    const m = String(s).trim().match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return String(s).trim();
    const h = String(Math.min(23, parseInt(m[1], 10) || 0)).padStart(2, '0');
    const mi = String(Math.min(59, parseInt(m[2], 10) || 0)).padStart(2, '0');
    const sec = String(Math.min(59, m[3] != null ? (parseInt(m[3], 10) || 0) : 0)).padStart(2, '0');
    return h + ':' + mi + ':' + sec;
}

function durationSecFromInOut(inTime, outTime) {
    if (!inTime || !outTime) return 0;
    const a = parseTimeStr(inTime);
    const b = parseTimeStr(outTime);
    if (b >= a) return b - a;
    return b + 86400 - a; // tun orqali (ofis 19:00 → 04:15)
}

function formatDurSec(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
}

/**
 * GPS tartibini saqlaymiz (Wialon allaqachon chronologik, tunlik ofis ham).
 * Soat bo'yicha qayta sort qilmaslik — kunduzgi 08→19 marshrutni buzmaslik uchun.
 */
function sortStopsChronological(stops) {
    return (stops || []).slice();
}

function prepareStopsList(stops) {
    return sortStopsChronological(stops || []).map((s, i) => {
        const inTime = normalizeClock(s.inTime);
        const outTime = normalizeClock(s.outTime);
        let durSec = durationSecFromInOut(inTime, outTime);
        if (!durSec) {
            durSec = Number(s.durSec) || parseTimeStr(s.duration) || 0;
        }
        return Object.assign({}, s, {
            num: i + 1,
            inTime: inTime || String(s.inTime || '').trim(),
            outTime: outTime || String(s.outTime || '').trim(),
            durSec,
            duration: durSec ? formatDurSec(durSec) : (s.duration || '')
        });
    });
}

function secsToHHMM(secs) {
    const h = Math.floor(secs/3600), m = Math.floor((secs%3600)/60);
    return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`;
}
function roundKm(v) {
    const x = Number(v);
    if (!Number.isFinite(x) || x <= 0) return 0;
    return x;
}
function roundSpd(v) {
    const x = Number(v);
    if (!Number.isFinite(x) || x <= 0) return 0;
    return Math.round(x * 100) / 100;
}
function roundFuel(v) {
    const x = Number(v);
    if (!Number.isFinite(x) || x <= 0) return 0;
    return x;
}
function fmtDec(v, maxDec) {
    const x = Number(v);
    if (!Number.isFinite(x)) return '';
    if (x === 0) return '0';
    let s = x.toFixed(maxDec);
    if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return s;
}
function fmtKm(v, unit) {
    const x = roundKm(v);
    if (!x) return '—';
    const s = x.toFixed(2);
    return unit ? s + ' ' + unit : s;
}
function fmtSpd(v, unit) {
    const x = roundSpd(v);
    if (!x) return '—';
    const s = x.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
    return unit ? s + ' ' + unit : s;
}
function fmtFuel(v, unit) {
    const x = roundFuel(v);
    if (!x) return '—';
    const s = fmtDec(x, 4);
    return unit ? s + ' ' + unit : s;
}

// ── 3. DORIXONA TAHLILI ─────────────────────────────────────
const PHARMACY_ALIASES = {
    "корзинка":         ["korzinka","карзинка","karzinka"],
    "гор больница-16":  ["16-гор больница","гкб 16","16-shifoxona","гор-больница"],
    "юнусабад":         ["юнусобод","yunusobod","yunusabad"],
    "алгоритм":         ["algoritm","алgoritm"],
    "мирабад":          ["mirobod","мирабод"],
    "яшнабад":          ["yashnobod","яшнобод"],
    "фарм люкс":        ["farmlux","farm lux","farм люкс"],
    "госпитальний":     ["gospitalny","gospitalь","госпиталь"],
};

function normPh(s) {
    if (!s) return '';
    if (typeof uzSearchFold === 'function') return uzSearchFold(s);
    return String(s).toLowerCase()
        .replace(/ё/g,'е').replace(/қ/g,'к').replace(/ў/g,'у')
        .replace(/ҳ/g,'х').replace(/ғ/g,'г').replace(/ң/g,'н')
        .replace(/['`'']/g,'').replace(/[^a-z0-9а-я]+/gi, '').trim();
}

/** Server yoki eski yozuvlardan kelgan score/stops ni xavfsiz normalizatsiya */
function normalizeScore(score) {
    if (score == null) return null;
    if (typeof score === 'number' && Number.isFinite(score)) {
        const f = score;
        const grade = f >= 9 ? 'A' : f >= 7 ? 'B' : f >= 5 ? 'C' : f >= 3 ? 'D' : 'F';
        return { final: f, grade, breakdown: [], recommendations: [] };
    }
    if (typeof score === 'object') {
        const f = Number(score.final);
        if (!Number.isFinite(f)) return null;
        return {
            final: f,
            grade: score.grade || '—',
            breakdown: Array.isArray(score.breakdown) ? score.breakdown : [],
            recommendations: Array.isArray(score.recommendations) ? score.recommendations : []
        };
    }
    return null;
}

function normalizeDayRecord(data) {
    if (!data || typeof data !== 'object') return null;
    const stops = prepareStopsList(Array.isArray(data.stops) ? data.stops : []);
    const points = normalizeTrackPoints(data.points);
    const stats = data.stats && typeof data.stats === 'object' ? data.stats : {};
    const rawAnalysis = data.analysis && typeof data.analysis === 'object' ? data.analysis : {};
    const score = normalizeScore(rawAnalysis.score != null ? rawAnalysis.score : data.score);
    const analysis = Object.assign({}, rawAnalysis, {
        ownVisited: rawAnalysis.ownVisited || 0,
        totalOwn: rawAnalysis.totalOwn || 0,
        otherDirection: rawAnalysis.otherDirection || 0,
        problemStops: rawAnalysis.problemStops || 0,
        outsideCity: rawAnalysis.outsideCity || 0,
        missedList: Array.isArray(rawAnalysis.missedList) ? rawAnalysis.missedList : [],
        ownPharms: Array.isArray(rawAnalysis.ownPharms) ? rawAnalysis.ownPharms : [],
        score: score || { final: 0, grade: '—', breakdown: [], recommendations: [] }
    });
    return Object.assign({}, data, { stops, points, stats, analysis });
}

let PHARM_INDEX = [];
function uniquePhNames(list) {
    const seen = new Set();
    const out = [];
    (list || []).forEach(ph => {
        const k = visitKey(ph);
        if (!k || seen.has(k)) return;
        seen.add(k);
        out.push(ph);
    });
    return out;
}

/** Tashrif kaliti — biriktirish bilan bir xil (Shirin ≡ Shirin filial) */
function visitKey(name) {
    if (!name) return '';
    if (typeof pharmacyKey === 'function') {
        const k = pharmacyKey(name);
        if (k) return k;
    }
    return normPh(name);
}

function plateKey(car) {
    if (typeof plateCompact === 'function') return plateCompact(car);
    return String(car || '').replace(/\s+/g, '').toUpperCase();
}

function ownPharmacyRecords(carKey) {
    const car = carKey || STATE.currentCar || '';
    if (!car) return [];
    const list = Array.isArray(STATE.pharmacies) ? STATE.pharmacies : [];
    const compact = String(car).replace(/\s+/g, '').toUpperCase();
    if (list.length) {
        const fromState = list.filter(p => p && p.car && (p.car === car || String(p.car).replace(/\s+/g, '').toUpperCase() === compact));
        const seen = new Set();
        const out = [];
        fromState.forEach(p => {
            const k = (typeof pharmacyKey === 'function' ? pharmacyKey(p.name) : null) || normPh(p.name);
            if (!k || seen.has(k)) return;
            seen.add(k);
            out.push(p);
        });
        return out;
    }
    return ownPharmacyList(car).map((name, i) => ({
        id: 'local_' + i,
        name,
        car,
        lat: null,
        lng: null,
        _ephemeral: true
    }));
}

function ownPharmacyList(carKey) {
    if (window.VMOffice && typeof VMOffice.ownNames === 'function') {
        return uniquePhNames(VMOffice.ownNames(carKey));
    }
    // Office yo'q — faqat shu mashina uchun STATE.pharmacies
    const list = Array.isArray(STATE.pharmacies) ? STATE.pharmacies : [];
    if (list.length) {
        const compact = String(carKey || '').replace(/\s+/g, '').toUpperCase();
        return uniquePhNames(list
            .filter(p => p && p.name && (p.car === carKey || String(p.car || '').replace(/\s+/g, '').toUpperCase() === compact))
            .map(p => p.name));
    }
    const driver = DRIVERS.find(d => d.car === carKey);
    if (!driver || !driver.pharmacies) return [];
    return uniquePhNames(driver.pharmacies.split(',').map(p => p.trim()).filter(Boolean));
}

function buildPharmIndex() {
    PHARM_INDEX = [];
    const pushEntry = (phName, car, shortName) => {
        const n = (typeof pharmacyKey === 'function' ? pharmacyKey(phName) : null) || normPh(phName);
        if (!n) return;
        PHARM_INDEX.push({ norm: n, name: phName, car, driver: uiTxt(shortName) });
        Object.entries(PHARMACY_ALIASES).forEach(([canonical, aliases]) => {
            if (n.includes(normPh(canonical)) || aliases.some(a => n.includes(normPh(a)))) {
                aliases.forEach(al => PHARM_INDEX.push({
                    norm: (typeof pharmacyKey === 'function' ? pharmacyKey(al) : null) || normPh(al),
                    name: phName,
                    car,
                    driver: shortName
                }));
            }
        });
    };
    const fromState = STATE.pharmacies || [];
    if (fromState.length) {
        fromState.forEach(ph => {
            const drv = DRIVERS.find(d => d.car === ph.car);
            pushEntry(ph.name, ph.car, drv ? drv.shortName : ph.car);
            (ph.aliases || []).forEach(al => pushEntry(al, ph.car, drv ? drv.shortName : ph.car));
        });
        return;
    }
    DRIVERS.forEach(drv => {
        if (!drv.pharmacies) return;
        drv.pharmacies.split(',').forEach(ph => pushEntry(ph.trim(), drv.car, drv.shortName));
    });
}

/** gps_sync._pharm_name_score bilan bir xil */
function pharmNameScore(pn, en) {
    if (!pn || !en || pn.length < 3 || en.length < 3) return 0;
    if (pn === en) return 100;
    // Ташкент/Tashkent ≡ Toshkent
    pn = pn.replace(/tash/g, 'tosh');
    en = en.replace(/tash/g, 'tosh');
    if (pn === en) return 98;
    const pnDigits = (pn.match(/\d+/g) || []).join(',');
    const enDigits = (en.match(/\d+/g) || []).join(',');
    const pn2 = pn.replace(/\d+/g, '');
    const en2 = en.replace(/\d+/g, '');
    // qorasuv2 ≡ qorasuv5 bo'lib ketmasin
    if (pn2 && en2 && pn2.length >= 10 && pn2 === en2) return 95;
    if (pnDigits && pnDigits === enDigits && pn2 && en2) {
        // 1-гор ≡ Гор-1
        if (pn2 === en2 && pn2.length >= 3) return 90;
        // Ташми-1 ≡ Tosh-1: bir xil raqam, qisqartma prefiks (≤2 harf farq)
        const [short, long] = pn2.length <= en2.length ? [pn2, en2] : [en2, pn2];
        if (short.length >= 4 && long.startsWith(short) && long.length - short.length <= 2) return 75;
    }
    // Yunusobod-1 ≠ ЮНУСОБОД 18: ikkalasida raqam bor va farqli — boshqa dorixona
    if (pnDigits && enDigits && pnDigits !== enDigits) return 0;
    if (pn.includes(en) || en.includes(pn)) {
        const shorter = Math.min(pn.length, en.length);
        const longer = Math.max(pn.length, en.length);
        const ratio = shorter / longer;
        if (shorter >= 8 && ratio >= 0.75) return ratio * 90;
        return 0;
    }
    return 0;
}

function ownPharmacyKeyMap(carKey) {
    const map = new Map();
    const want = plateKey(carKey);
    (STATE.pharmacies || []).forEach(p => {
        if (!p || !p.name || !p.car) return;
        if (p.car !== carKey && plateKey(p.car) !== want) return;
        [p.name].concat(p.aliases || []).forEach(n => {
            const k = (typeof pharmacyKey === 'function' ? pharmacyKey(n) : null) || normPh(n);
            if (k && !map.has(k)) map.set(k, p);
        });
    });
    if (!map.size) {
        (ownPharmacyList(carKey) || []).forEach(name => {
            const k = (typeof pharmacyKey === 'function' ? pharmacyKey(name) : null) || normPh(name);
            if (k && !map.has(k)) map.set(k, { name, car: carKey });
        });
    }
    return map;
}

/** Biriktirilgan dorixona → majburan own (soxta "boshqa yo'nalish" oldini oladi). */
function finalizeMatch(match, place, currentCar) {
    const m = Object.assign({ type: 'none', phName: null, owners: [] }, match || {});
    const ownMap = ownPharmacyKeyMap(currentCar);
    if (!ownMap.size) return m;

    const phk = m.phName
        ? ((typeof pharmacyKey === 'function' ? pharmacyKey(m.phName) : null) || normPh(m.phName))
        : '';
    if (phk && ownMap.has(phk)) {
        const own = ownMap.get(phk);
        m.type = 'own';
        m.phName = own.name || m.phName;
        if (!m.owners || !m.owners.length) m.owners = [currentCar];
        return m;
    }

    const pk = (typeof pharmacyKey === 'function' ? pharmacyKey(place) : null) || normPh(place);
    if (!pk || !ownMap.has(pk)) return m;

    const own = ownMap.get(pk);
    if (m.type === 'none' || !m.phName) {
        return { type: 'own', phName: own.name, owners: [currentCar] };
    }
    if (m.type === 'other') {
        const scOwn = pharmNameScore(pk, (typeof pharmacyKey === 'function' ? pharmacyKey(own.name) : null) || normPh(own.name));
        const scOth = pharmNameScore(pk, (typeof pharmacyKey === 'function' ? pharmacyKey(m.phName) : null) || normPh(m.phName));
        if (scOwn >= scOth) return { type: 'own', phName: own.name, owners: [currentCar] };
    }
    return m;
}

function matchPharmacy(place, currentCar, lat, lng) {
    if (window.VMOffice && typeof VMOffice.matchGeo === 'function') {
        const geo = VMOffice.matchGeo(currentCar, lat, lng, place);
        if (geo) return finalizeMatch(geo, place, currentCar);
    }
    const pn = (typeof pharmacyKey === 'function' ? pharmacyKey(place) : null) || normPh(place);
    if (!pn || pn.length < 3) return finalizeMatch({ type: 'none', phName: null, owners: [] }, place, currentCar);

    let bestScore = 0, bestMatch = null, owners = [];

    PHARM_INDEX.forEach(entry => {
        const en = entry.norm;
        const score = pharmNameScore(pn, en);
        if (score >= 55) {
            owners.push({ car: entry.car, driver: entry.driver, phName: entry.name, score });
            if (score > bestScore) { bestScore = score; bestMatch = entry; }
        }
    });

    if (!bestMatch) return finalizeMatch({ type: 'none', phName: null, owners: [] }, place, currentCar);

    const uniqueOwners = [...new Map(owners.map(o => [o.car, o])).values()];
    const want = plateKey(currentCar);
    const isOwn = uniqueOwners.some(o => o.car === currentCar || plateKey(o.car) === want);

    return finalizeMatch({
        type:    isOwn ? 'own' : 'other',
        phName:  bestMatch.name,
        owners:  uniqueOwners.map(o => o.driver)
    }, place, currentCar);
}

// Ofis/sklad joylari
const OFFICE_KEYWORDS = [
    'sklad', 'склад', 'офис', 'ofis', 'office', 'omborxona', 'ombo', 'ombor',
    'база', 'baza', 'vaksina', 'vaksinamed', 'завод', 'fabrika',
    'tashkent farma', 'korxona', 'bosh ofis', 'yangi-sklad', 'yangisklad'
];
/** Davomat ofis geozonasi (default) — GPS to'xtash = muammo emas */
const DEFAULT_OFFICE_GEO = { lat: 41.219119, lng: 69.272688, radius_m: 150, label: 'VaksinaMed ofis' };

function getOfficeGeofence() {
    const g = (typeof STATE !== 'undefined' && STATE && STATE.officeGeofence) ? STATE.officeGeofence : null;
    if (g && g.lat != null && g.lng != null) {
        return {
            lat: Number(g.lat),
            lng: Number(g.lng),
            radius_m: Math.max(120, Math.min(400, Number(g.radius_m) || 150)),
            label: g.label || DEFAULT_OFFICE_GEO.label
        };
    }
    return DEFAULT_OFFICE_GEO;
}

function pointInOffice(lat, lng) {
    const y = Number(lat), x = Number(lng);
    if (!y || !x) return false;
    if (typeof validUzCoord === 'function' && !validUzCoord(y, x)) return false;
    const g = getOfficeGeofence();
    const dist = (typeof vmHaversineM === 'function')
        ? vmHaversineM(y, x, g.lat, g.lng)
        : routeSegMeters([y, x], [g.lat, g.lng]);
    return dist <= g.radius_m;
}

function isOffice(place) {
    const p = normPh(place);
    if (!p) return false;
    return OFFICE_KEYWORDS.some(k => p.includes(normPh(k)));
}

/** Nom yoki geozona — ofisda to'xtash (barcha haydovchilar, balga ta'sir yo'q) */
function stopIsOffice(place, lat, lng) {
    return isOffice(place) || pointInOffice(lat, lng);
}

// Shahar tashqarisi
const OUTSIDE_MARKERS = ['kibray','кибрай','parkent','паркент','yangiyo','янгийўл',
    'zangiota','зангиота','qibray','chirchiq','чирчиқ','bo\'ka','бўка','urtachirchiq'];
function isOutsideCity(place) {
    const p = normPh(place);
    return OUTSIDE_MARKERS.some(k => p.includes(k));
}

// ── 4. EXCEL FAYLNI TAHLIL QILISH ──────────────────────────
function normalizeCarNum(s) {
    if (!s) return '';
    return String(s).replace(/[^0-9A-Za-zА-Яа-яЎўҚқҲҳ]/g,' ').replace(/\s+/g,' ').trim().toUpperCase();
}

function findDriverByCar(carRaw) {
    const compact = normalizeCarNum(carRaw).replace(/\s/g, '');
    if (!compact) return null;
    const wrap = d => (typeof resolveDriver === 'function' ? resolveDriver(d.car, d) : d);
    const exact = DRIVERS.find(d => normalizeCarNum(d.car).replace(/\s/g, '') === compact);
    if (exact) return wrap(exact);
    const prefixed = DRIVERS.filter(d => {
        const dn = normalizeCarNum(d.car).replace(/\s/g, '');
        return dn.startsWith(compact) || compact.startsWith(dn);
    });
    if (prefixed.length === 1) return wrap(prefixed[0]);
    const digits = compact.match(/^(\d{2}\d{3})/);
    if (digits) {
        const hit = DRIVERS.filter(d => normalizeCarNum(d.car).replace(/\s/g, '').startsWith(digits[1]));
        if (hit.length === 1) return wrap(hit[0]);
    }
    return null;
}

function enrichStops(rawStops, carKey) {
    return (rawStops || []).map((s, i) => {
        const placeRaw = String(s.place || '').trim();
        let place = cleanPlaceLabel(placeRaw);
        let lat = s.lat || 0;
        let lng = s.lng || 0;
        if (!validUzCoord(lat, lng)) { lat = 0; lng = 0; }
        const match = matchPharmacy(place || placeRaw, carKey, lat, lng);
        const durSec = s.durSec || parseTimeStr(s.duration) || 0;
        if (!place && lat && lng) place = Number(lat).toFixed(5) + ', ' + Number(lng).toFixed(5);
        const stop = {
            num: i + 1,
            place: place || 'Noma\'lum manzil',
            inTime: s.inTime || '',
            outTime: s.outTime || '',
            duration: s.duration || '',
            durSec,
            lat,
            lng,
            gas: s.gas || 0,
            benzin: s.benzin || 0,
            matchType: match.type,
            phName: match.phName,
            owners: match.owners,
            isOffice: stopIsOffice(place || placeRaw, lat, lng),
            isOutside: isOutsideCity(place || placeRaw),
            isProblem: false
        };
        // Ofis geozonasi — muammo emas
        if (!stop.isOffice && !stop.isOutside && stop.matchType === 'none' && stop.durSec > 600) {
            stop.isProblem = true;
        }
        return stop;
    });
}

async function handleFileDrop(files) {
    const arr = Array.from(files).filter(f => /\.(xlsx|xls)$/i.test(f.name));
    if (!arr.length) { showToast('⚠️ Faqat .xlsx yoki .xls fayllari qabul qilinadi', 'warn'); return; }
    showToast(`📂 ${arr.length} ta fayl yuklanmoqda...`, 'info');
    let loaded = 0;
    for (const file of arr) {
        try {
            await processXLSX(file);
            loaded++;
        } catch(e) {
            showToast(`❌ ${file.name}: ${e.message}`, 'error');
        }
    }
    if (loaded > 0) {
        saveAll();
        renderCalendar();
        renderDriverTabs();
        refreshUI();
        if (window.VMOffice && STATE.currentDate) {
            VMOffice.renderFleetBoard();
            VMOffice.saveReport(STATE.currentDate);
        }
        showToast(`✅ ${loaded} ta fayl muvaffaqiyatli yuklandi!`, 'success');
    }
}

function vmLoadScriptOnce(src) {
    return new Promise((resolve, reject) => {
        const hit = document.querySelector('script[data-vm-src="' + src + '"]');
        if (hit) {
            if (hit.getAttribute('data-vm-ready') === '1') return resolve();
            hit.addEventListener('load', () => resolve(), { once: true });
            hit.addEventListener('error', () => reject(new Error('Skript yuklanmadi')), { once: true });
            return;
        }
        const s = document.createElement('script');
        s.src = src;
        s.setAttribute('data-vm-src', src);
        s.onload = () => { s.setAttribute('data-vm-ready', '1'); resolve(); };
        s.onerror = () => reject(new Error('Skript yuklanmadi: ' + src));
        document.head.appendChild(s);
    });
}

async function ensureXlsxLib() {
    if (typeof XLSX !== 'undefined') return true;
    await vmLoadScriptOnce('https://cdn.jsdelivr.net/npm/xlsx-js-style@1.2.0/dist/xlsx.min.js');
    if (typeof excelSheetFromAoa !== 'function') {
        try { await vmLoadScriptOnce('excel-style.js?v=2'); } catch (_) {}
    }
    return typeof XLSX !== 'undefined';
}

async function ensureJsPdfLib() {
    const has = () => (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
    if (has()) return true;
    await vmLoadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js');
    try {
        await vmLoadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.4/jspdf.plugin.autotable.min.js');
    } catch (_) {}
    return !!has();
}

async function processXLSX(file) {
    if (!(await ensureXlsxLib())) {
        throw new Error('Excel kutubxonasi yuklanmadi');
    }
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Faylni o\'qib bo\'lmadi'));
        reader.onload = async (e) => {
            try {
                const wb = XLSX.read(e.target.result, { type: 'binary', cellDates: true });

                // Avval mashina raqamini aniqlaymiz
                let carRaw = '', driver = null;

                // 1. Fayl nomidan
                const fnMatch = file.name.match(/(\d{2}\s*\d{3,4}\s*[A-Z]{2,3})/i);
                if (fnMatch) { carRaw = fnMatch[1]; driver = findDriverByCar(carRaw); }

                // 2. Barcha varaqlardan izlaymiz
                for (const shName of wb.SheetNames) {
                    if (driver) break;
                    const ws  = wb.Sheets[shName];
                    const csv = XLSX.utils.sheet_to_csv(ws);
                    const m   = csv.match(/(\d{2}\s*\d{3,4}\s*[A-Z]{2,3})/i);
                    if (m) { carRaw = m[1]; driver = findDriverByCar(carRaw); }
                }

                if (!driver) {
                    console.warn('Haydovchi topilmadi:', carRaw, file.name);
                }

                let chronoSheet = null;
                for (const sn of wb.SheetNames) {
                    if (/хрон|chron|хронол/i.test(sn) || /маршрут/i.test(sn)) {
                        chronoSheet = wb.Sheets[sn]; break;
                    }
                }
                if (!chronoSheet) chronoSheet = wb.Sheets[wb.SheetNames[0]];

                const rows = XLSX.utils.sheet_to_json(chronoSheet, { header:1, defval:'' });

                let dateFound = null;
                for (let i = 0; i < Math.min(20, rows.length); i++) {
                    const row = rows[i];
                    for (const cell of row) {
                        if (cell instanceof Date) {
                            dateFound = dateStr(cell); break;
                        }
                        const s = String(cell);
                        const dm = s.match(/(\d{2})[.\-\/](\d{2})[.\-\/](\d{4})/);
                        if (dm) { dateFound = `${dm[3]}-${dm[2]}-${dm[1]}`; break; }
                        const dm2 = s.match(/(\d{4})[.\-\/](\d{2})[.\-\/](\d{2})/);
                        if (dm2) { dateFound = `${dm2[1]}-${dm2[2]}-${dm2[3]}`; break; }
                    }
                    if (dateFound) break;
                }
                if (!dateFound) dateFound = STATE.currentDate || dateStr(new Date());

                const stops = parseChronoRows(rows, driver ? driver.car : carRaw);
                const stats = parseStats(rows, stops);
                const carKey = driver ? driver.car : carRaw;

                const processedData = {
                    car:      carKey,
                    driver:   driver,
                    date:     dateFound,
                    stats:    stats,
                    stops:    stops,
                    analysis: analyzeDataLocal(stops, carKey, stats, dateFound),
                    clockTz:  5
                };

                if (!STATE.data[dateFound]) STATE.data[dateFound] = {};
                STATE.data[dateFound][carKey] = processedData;
                if (!STATE.history.includes(dateFound)) STATE.history.push(dateFound);
                STATE.currentDate = dateFound;
                if (!STATE.currentCar) STATE.currentCar = carKey;

                const d = new Date(dateFound);
                CAL.y = d.getFullYear(); CAL.m = d.getMonth();

                // Ball — server yagona manba; saqlashdan OLDIN kutamiz
                try {
                    const r = await analyzeOnServer(stops, carKey, stats, dateFound, { reenrich: true });
                    const rec = STATE.data[dateFound] && STATE.data[dateFound][carKey];
                    if (rec && r) {
                        rec.analysis = r.analysis;
                        if (r.stops) rec.stops = r.stops;
                    }
                } catch (err) {
                    console.warn('analyzeOnServer excel:', err);
                }

                resolve(processedData);
            } catch(err) {
                reject(err);
            }
        };
        reader.readAsBinaryString(file);
    });
}

function parseChronoRows(rows, carKey) {
    const stops = [];
    // Sarlavhani topamiz
    let headerRow = -1;
    for (let i = 0; i < Math.min(30, rows.length); i++) {
        const r = rows[i].map(c => String(c).toLowerCase());
        if (r.some(c => c.includes('место') || c.includes('joy') || c.includes('мест') || c.includes('адрес'))) {
            headerRow = i; break;
        }
    }

    for (let i = (headerRow >= 0 ? headerRow + 1 : 1); i < rows.length; i++) {
        const row = rows[i];
        if (!row || row.every(c => !String(c).trim())) continue;

        const place = String(row[1] || row[2] || row[3] || '').trim();
        if (!place || place.length < 2) continue;

        const inTimeRaw  = String(row[2] || row[3] || row[4] || '').trim();
        const outTimeRaw = String(row[3] || row[4] || row[5] || '').trim();
        const durRaw     = String(row[4] || row[5] || row[6] || '').trim();

        // Koordinatlarni izlaymiz
        let lat = 0, lng = 0;
        row.forEach(cell => {
            const s = String(cell);
            const m = s.match(/(-?\d+\.?\d+)[,;\s]+(-?\d+\.?\d+)/);
            if (m) {
                const a = parseFloat(m[1]), b = parseFloat(m[2]);
                if (a > 38 && a < 46 && b > 55 && b < 75) { lat = a; lng = b; }
            }
        });

        // Yoqilg'i
        let gas = 0, benzin = 0;
        const allText = row.join(' ').toLowerCase();
        const gasM = allText.match(/(\d+(?:[.,]\d+)?)\s*(м3|m3|куб|газ)/i);
        const benM = allText.match(/(\d+(?:[.,]\d+)?)\s*(л|l|литр|бензин)/i);
        if (gasM)  gas    = roundFuel(parseFloat(gasM[1].replace(',','.')));
        if (benM)  benzin = roundFuel(parseFloat(benM[1].replace(',','.')));

        const durSec = parseTimeStr(durRaw) || parseTimeStr(inTimeRaw);
        const match = matchPharmacy(place, carKey, lat, lng);

        stops.push({
            num:         Math.max(1, i - headerRow),
            place:       place,
            inTime:      inTimeRaw,
            outTime:     outTimeRaw,
            duration:    durRaw,
            durSec:      durSec,
            lat:         lat,
            lng:         lng,
            gas:         gas,
            benzin:      benzin,
            matchType:   match.type,   // 'own'|'other'|'none'
            phName:      match.phName,
            owners:      match.owners,
            isOffice:    stopIsOffice(place, lat, lng),
            isOutside:   isOutsideCity(place),
            isProblem:   false  // keyinroq belgilanadi
        });
    }

    // Muammoli to'xtashlarni belgilash (ofis/geozona — hech qachon muammo emas)
    stops.forEach(s => {
        if (!s.isOffice && !s.isOutside && s.matchType === 'none' && s.durSec > 600) {
            s.isProblem = true;
        }
    });

    return stops;
}

function parseStats(rows, stops) {
    const totalGas    = stops.reduce((s, r) => s + (r.gas || 0), 0);
    const totalBenzin = stops.reduce((s, r) => s + (r.benzin || 0), 0);

    let probeg = 0, maxSpeed = 0, avgSpeed = 0, poezdok = 0, stoyanok = 0;
    let motoChasStr = '—', totalStopStr = '—';

    for (let i = 0; i < Math.min(30, rows.length); i++) {
        const row = rows[i];
        row.forEach((cell, ci) => {
            const s = String(cell).toLowerCase();
            const next = String(row[ci+1] || '');
            if (s.includes('пробег') || s.includes('masofa') || (s.includes('км') && !s.includes('км/ч') && !s.includes('km/h'))) {
                const v = parseFloat(String(next).replace(',','.'));
                if (v > 0 && v < 2000) probeg = roundKm(v);
            }
            if ((s.includes('средн') || s.includes('avg') || s.includes("o'rtacha")) && (s.includes('скорост') || s.includes('tezlik') || s.includes('speed') || s.includes('тезлик'))) {
                const v = parseFloat(String(next).replace(',','.'));
                if (v > 0 && v < 300) avgSpeed = roundSpd(v);
            }
            if ((s.includes('макс') || s.includes('max')) && (s.includes('скорост') || s.includes('tezlik') || s.includes('speed') || s.includes('тезлик'))) {
                const v = parseFloat(String(next).replace(',','.'));
                if (v > 0 && v < 300) maxSpeed = roundSpd(v);
            }
            if (s.includes('поезд') || s.includes('trip') || s.includes('рейс')) {
                const v = parseInt(next, 10);
                if (v > 0 && v < 200) poezdok = v;
            }
            if ((s.includes('стоянк') || s.includes('stop')) && !s.includes('общ')) {
                const v = parseInt(next, 10);
                if (v > 0 && v < 200) stoyanok = v;
            }
            if (s.includes('мото') || s.includes('motochas') || s.includes('движ')) {
                if (next.match(/\d+:\d+/)) motoChasStr = next.trim();
            }
        });
    }

    if (!probeg) probeg = 0;
    if (!poezdok) poezdok = stops.filter(s => !s.isOffice).length;
    if (!stoyanok) stoyanok = stops.length;

    return {
        probeg, maxSpeed, avgSpeed, poezdok, stoyanok,
        gas: roundFuel(totalGas), benzin: roundFuel(totalBenzin),
        motoChas: motoChasStr, totalStop: totalStopStr
    };
}

// ── 5. TAHLIL VA BALL HISOBLASH ─────────────────────────────
function stopIsProblem(st, carKey, dateVal) {
    const day = dateVal || STATE.currentDate;
    const car = carKey || STATE.currentCar;
    if (window.VMOffice && typeof VMOffice.isProblem === 'function') {
        return VMOffice.isProblem(day, car, st);
    }
    return !!(st && st.isProblem);
}

/** Lokal fallback — asosiy manba server /api/office/analyze */
function analyzeDataLocal(stops, carKey, stats, dateVal) {
    const day = dateVal || STATE.currentDate;
    const ownPharms = uniquePhNames(ownPharmacyList(carKey));
    const ownKeys = new Set(ownPharms.map(visitKey).filter(Boolean));
    const problemOf = (s) => stopIsProblem(s, carKey, day);

    const visitedKeys = new Set();
    (stops || []).forEach((s) => {
        const k = visitKey(s.phName || s.place || '');
        if (!k) return;
        // own to'xtash YOKI biriktirilgan dorixona kaliti (noto'g'ri "other" ham hisob)
        if (s.matchType === 'own' || ownKeys.has(k)) visitedKeys.add(k);
    });
    (stops || []).forEach((s) => {
        (Array.isArray(s.coVisits) ? s.coVisits : []).forEach(n => {
            const k = visitKey(n);
            if (k) visitedKeys.add(k);
        });
    });
    const bag = (STATE.reviews && STATE.reviews[day]) || {};
    const want = plateKey(carKey);
    Object.keys(bag).forEach(key => {
        const rv = bag[key];
        if (!rv || rv.status !== 'allowed' || !rv.phName) return;
        const parts = key.split('|');
        const carK = rv.car || (parts[1] || '');
        if (plateKey(carK) !== want) return;
        const k = visitKey(rv.phName);
        if (k) visitedKeys.add(k);
    });
    const missedList = ownPharms.filter(ph => !visitedKeys.has(visitKey(ph)));
    const ownVisited = ownPharms.length ? (ownPharms.length - missedList.length) : visitedKeys.size;
    const otherDir      = stops.filter(s => s.matchType === 'other' && !ownKeys.has(visitKey(s.phName || s.place || ''))).length;
    const problemStops  = stops.filter(s => problemOf(s)).length;
    const outsideCity   = stops.filter(s => s.isOutside).length;

    let score = 10.0;
    const breakdown = ['Boshlang\'ich ball: 10.0'];
    const recs = [];

    if (problemStops > 0) {
        const deduct = Math.min(problemStops * 1.0, 3.0);
        score -= deduct;
        breakdown.push(`-${deduct.toFixed(1)}: ${problemStops} ta muammoli to'xtash`);
        recs.push(`${problemStops} ta ruxsatsiz joyda to'xtash aniqlandi`);
    }
    if (missedList.length > 0) {
        const deduct = Math.min(missedList.length * 0.5, 2.0);
        score -= deduct;
        breakdown.push(`-${deduct.toFixed(1)}: ${missedList.length} ta dorixona o'tkazib yuborilgan`);
        recs.push(`O'tkazib yuborilgan: ${missedList.slice(0,3).join(', ')}${missedList.length > 3 ? '...' : ''}`);
    }
    if (otherDir > 0) {
        const deduct = Math.min(otherDir * 0.3, 1.5);
        score -= deduct;
        breakdown.push(`-${deduct.toFixed(1)}: ${otherDir} ta boshqa yo'nalish to'xtashi`);
    }
    if (stats.maxSpeed > 90) {
        score -= 0.5;
        breakdown.push(`-0.5: Tezlik normasi oshirildi (${fmtSpd(stats.maxSpeed, 'km/s')})`);
        recs.push('Tezlikni nazorat qiling');
    }
    if (missedList.length === 0 && ownPharms.length > 0) {
        score += 0.5;
        breakdown.push('+0.5: Barcha dorixonalarga borildi');
    }

    score = Math.max(0, Math.min(10, score));
    const grade = score >= 9 ? 'A' : score >= 7 ? 'B' : score >= 5 ? 'C' : score >= 3 ? 'D' : 'F';
    if (recs.length === 0) recs.push('Kun me\'yorida o\'tdi');

    return {
        ownVisited, otherDirection: otherDir, problemStops,
        outsideCity, totalOwn: ownPharms.length,
        missedList, ownPharms,
        score: { final: parseFloat(score.toFixed(1)), grade, breakdown, recommendations: recs },
        _source: 'local'
    };
}

/** Orqaga moslik: sinxron joylar uchun lokal (fallback) */
function analyzeData(stops, carKey, stats, dateVal) {
    return analyzeDataLocal(stops, carKey, stats, dateVal);
}

async function analyzeOnServer(stops, carKey, stats, dateVal, opts) {
    const o = opts || {};
    if (typeof vmApi !== 'function') {
        return { analysis: analyzeDataLocal(stops, carKey, stats, dateVal), stops, source: 'local' };
    }
    try {
        const d = await vmApi('/api/office/analyze', {
            method: 'POST',
            body: JSON.stringify({
                date: dateVal || STATE.currentDate || '',
                car: carKey,
                stops: stops || [],
                stats: stats || {},
                reenrich: !!o.reenrich
            })
        });
        if (d && d.ok && d.analysis) {
            d.analysis._source = 'server';
            return { analysis: d.analysis, stops: d.stops || stops, source: 'server' };
        }
    } catch (e) {
        console.warn('analyzeOnServer:', e);
    }
    return { analysis: analyzeDataLocal(stops, carKey, stats, dateVal), stops, source: 'local' };
}

async function recomputeCar(dateVal, car) {
    const rec = STATE.data[dateVal] && STATE.data[dateVal][car];
    if (!rec) return;
    const r = await analyzeOnServer(rec.stops || [], car, rec.stats || {}, dateVal, { reenrich: false });
    rec.analysis = r.analysis;
    if (r.stops) rec.stops = r.stops;
}

async function recomputeDay(dateVal) {
    const day = STATE.data[dateVal];
    if (!day) return;
    const cars = Object.keys(day);
    if (!cars.length) return;
    if (typeof vmApi === 'function') {
        try {
            const items = cars.map(car => {
                const rec = day[car] || {};
                return { car, stops: rec.stops || [], stats: rec.stats || {} };
            });
            const d = await vmApi('/api/office/analyze', {
                method: 'POST',
                body: JSON.stringify({ date: dateVal, items, reenrich: false })
            });
            if (d && d.ok && d.results) {
                cars.forEach(car => {
                    const hit = d.results[car];
                    if (!hit || !day[car]) return;
                    if (hit.analysis) {
                        hit.analysis._source = 'server';
                        day[car].analysis = hit.analysis;
                    }
                    if (hit.stops) day[car].stops = hit.stops;
                });
                return;
            }
        } catch (e) {
            console.warn('recomputeDay server:', e);
        }
    }
    for (const car of cars) {
        await recomputeCar(dateVal, car);
    }
}

// ── 6. XARITA ───────────────────────────────────────────────
function mapInvalidate() {
    if (!STATE.map) return;
    if (STATE._mapInvBusy) return;
    STATE._mapInvBusy = true;
    requestAnimationFrame(() => {
        STATE._mapInvBusy = false;
        try { STATE.map.invalidateSize(); } catch (e) {}
    });
}
let mapResizeTimer = 0;
window.addEventListener('resize', () => {
    clearTimeout(mapResizeTimer);
    mapResizeTimer = setTimeout(mapInvalidate, 200);
});

function setMapLockState(active) {
    const frame = document.getElementById('map-frame');
    if (frame) frame.classList.toggle('is-active', !!active);
}

function lockMapInteraction() {
    if (!STATE.map) return;
    STATE.map.scrollWheelZoom.disable();
    STATE.map.dragging.disable();
    STATE.map.doubleClickZoom.disable();
    STATE.map.boxZoom.disable();
    try { if (STATE.map.touchZoom) STATE.map.touchZoom.disable(); } catch (e) {}
    try { if (STATE.map.tap) STATE.map.tap.disable(); } catch (e) {}
    STATE.mapLocked = true;
    setMapLockState(false);
}

function unlockMapInteraction() {
    if (!STATE.map) return;
    STATE.map.scrollWheelZoom.enable();
    STATE.map.dragging.enable();
    STATE.map.doubleClickZoom.enable();
    STATE.map.boxZoom.enable();
    try { if (STATE.map.touchZoom) STATE.map.touchZoom.enable(); } catch (e) {}
    try { if (STATE.map.tap) STATE.map.tap.enable(); } catch (e) {}
    STATE.mapLocked = false;
    setMapLockState(true);
}

function bindMapLock() {
    const frame = document.getElementById('map-frame');
    if (!frame || STATE._mapLockBound) return;
    STATE._mapLockBound = true;
    const unlock = () => unlockMapInteraction();
    const lock = () => lockMapInteraction();
    frame.addEventListener('click', unlock);
    frame.addEventListener('mouseleave', lock);
    frame.addEventListener('touchend', (e) => {
        // Birinchi bosish — ochish; tashqariga tegish document listener da
        if (e.target && frame.contains(e.target)) unlock();
    }, { passive: true });
    document.addEventListener('click', (e) => {
        if (!frame.contains(e.target)) lock();
    });
    document.addEventListener('touchstart', (e) => {
        if (!frame.contains(e.target)) lock();
    }, { passive: true });
}

function addMapTiles(map) {
    if (typeof vmAddMapTiles === 'function') {
        STATE.mapTileLayer = vmAddMapTiles(map);
        return;
    }
    L.tileLayer('https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png', {
        attribution: '', subdomains: 'abc', maxZoom: 20, maxNativeZoom: 18,
        detectRetina: false, updateWhenIdle: true, updateWhenZooming: false
    }).addTo(map);
}

function mapPinIcon(label, color, isEnd) {
    let text = String(label == null ? '' : label).trim();
    // 0 va yolg'iz O — ofis deb Of
    if (text === '0' || text === 'O' || text === 'o') text = (typeof OFFICE_PIN !== 'undefined' ? OFFICE_PIN : 'Of');
    const n = Number(text);
    if (text !== 'A' && text !== 'B' && text !== 'Of' && text !== 'R' && Number.isFinite(n) && n <= 0) {
        text = (typeof OFFICE_PIN !== 'undefined' ? OFFICE_PIN : 'Of');
    }
    const fontSize = text.length > 1 ? '8px' : '10px';
    return L.divIcon({
        className: 'vm-pin',
        html: `<span class="vm-pin-dot${isEnd ? ' vm-pin-end' : ''}" style="background:${color};font-size:${fontSize}">${text}</span>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12],
        popupAnchor: [0, -14]
    });
}

function stopColor(st) {
    const dateVal = STATE.currentDate;
    const car = STATE.currentCar;
    const rev = window.VMOffice ? VMOffice.reviewOf(dateVal, car, st) : null;
    if (rev && rev.status === 'allowed') return '#1a5fb4';
    if (rev && rev.status === 'violation') return '#0b1f3a';
    if (st.isOffice) return '#123050';
    if (st.isOutside) return '#8eb6df';
    if (stopIsProblem(st, car, dateVal)) return '#0b1f3a';
    if (st.matchType === 'own') return '#1a5fb4';
    if (st.matchType === 'other') return '#5b9fe0';
    return '#8aa0b8';
}

function stopStatusLabel(st) {
    const dateVal = STATE.currentDate;
    const car = STATE.currentCar;
    const rev = window.VMOffice ? VMOffice.reviewOf(dateVal, car, st) : null;
    if (rev && rev.status === 'allowed') return 'Ruxsat';
    if (rev && rev.status === 'violation') return 'Qoidabuzarlik';
    if (st.isOffice) return 'Ofis / sklad';
    if (st.isOutside) return 'Shahardan tashqari';
    if (stopIsProblem(st, car, dateVal)) return 'Muammo';
    if (st.matchType === 'own') return "O'z dorixonasi";
    if (st.matchType === 'other') return "Boshqa yo'nalish";
    return 'To\'xtash';
}

function setMapStats(stops, pts) {
    const n = stops ? stops.length : 0;
    const car = STATE.currentCar;
    const dateVal = STATE.currentDate;
    const prob = stops ? stops.filter(s => stopIsProblem(s, car, dateVal)).length : 0;
    const elS = document.getElementById('map-stat-stops');
    const elP = document.getElementById('map-stat-pts');
    const elM = document.getElementById('map-stat-prob');
    if (elS) elS.textContent = n;
    if (elP) elP.textContent = pts || 0;
    if (elM) elM.textContent = prob;
}

function initMap() {
    const el = document.getElementById('leaflet-map');
    if (!el) return;
    if (typeof L === 'undefined') {
        el.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:#5c6573;font-size:13px;padding:20px;text-align:center;font-family:inherit;">Xarita moduli yuklanmadi. Internetni tekshiring, keyin Ctrl+F5 bosing.</div>';
        return;
    }
    if (STATE.map) {
        mapInvalidate();
        return;
    }
    STATE.map = L.map(el, {
        zoomControl: true,
        attributionControl: false,
        scrollWheelZoom: false,
        dragging: false,
        doubleClickZoom: false,
        boxZoom: false,
        keyboard: false,
        maxZoom: 20,
        minZoom: 3
    }).setView([41.3111, 69.2797], 12);
    addMapTiles(STATE.map);
    if (window.vmGeozones) STATE.mapGeo = vmGeozones.attach(STATE.map, { car: STATE.currentCar });
    bindMapLock();
    lockMapInteraction();
    mapInvalidate();
}

function removeMapRouteLayers() {
    if (!STATE.map) return;
    if (STATE.mapLine) {
        try { STATE.map.removeLayer(STATE.mapLine); } catch (e) {}
        STATE.mapLine = null;
    }
    if (STATE.mapRouteMain) {
        try { STATE.map.removeLayer(STATE.mapRouteMain); } catch (e) {}
        STATE.mapRouteMain = null;
    }
    if (STATE.mapRouteArrows) {
        try { STATE.map.removeLayer(STATE.mapRouteArrows); } catch (e) {}
        STATE.mapRouteArrows = null;
    }
}

/** Shimol = 0°, soat yo‘nalishi — CSS rotate uchun (strelka yuqoriga qaragan). */
function routeBearingDeg(a, b) {
    const lat1 = Number(a[0]) * Math.PI / 180;
    const lat2 = Number(b[0]) * Math.PI / 180;
    const dLng = (Number(b[1]) - Number(a[1])) * Math.PI / 180;
    const y = Math.sin(dLng) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function routeSegMeters(a, b) {
    if (typeof L !== 'undefined' && L.latLng) {
        return L.latLng(a[0], a[1]).distanceTo(L.latLng(b[0], b[1]));
    }
    const R = 6371000;
    const φ1 = a[0] * Math.PI / 180, φ2 = b[0] * Math.PI / 180;
    const dφ = (b[0] - a[0]) * Math.PI / 180;
    const dλ = (b[1] - a[1]) * Math.PI / 180;
    const s = Math.sin(dφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(dλ / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/**
 * Toza professional marshrut:
 * bitta ko'k chiziq + oq strelkalar (yo'nalish).
 * Ko'p rang / lane / chalkashlik YO'Q.
 */
function drawMapRouteLayers(latlngs, lanePts, customColor) {
    removeMapRouteLayers();
    if (!STATE.map || !latlngs || latlngs.length < 2) return;
    const routeCol = customColor || '#1a5fb4';

    const pts = [];
    for (let i = 0; i < latlngs.length; i++) {
        const p = latlngs[i];
        if (!p || p.length < 2) continue;
        const lat = Number(p[0]), lng = Number(p[1]);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || !lat || !lng) continue;
        if (pts.length) {
            const prev = pts[pts.length - 1];
            if (Math.abs(prev[0] - lat) < 1e-7 && Math.abs(prev[1] - lng) < 1e-7) continue;
        }
        pts.push([lat, lng]);
    }
    if (pts.length < 2) return;

    STATE.mapLine = L.polyline(pts, {
        color: '#0b1f3a',
        weight: 8,
        opacity: 0.18,
        lineJoin: 'round',
        lineCap: 'round',
        interactive: false
    }).addTo(STATE.map);

    const layers = [];
    layers.push(L.polyline(pts, {
        color: routeCol,
        weight: 4,
        opacity: 0.95,
        lineJoin: 'round',
        lineCap: 'round',
        interactive: false
    }));
    layers.push(L.polyline(pts, {
        color: '#ffffff',
        weight: 1.4,
        opacity: 0.4,
        dashArray: '5 12',
        lineJoin: 'round',
        lineCap: 'butt',
        className: 'vm-route-flow',
        interactive: false
    }));
    STATE.mapRouteMain = L.layerGroup(layers).addTo(STATE.map);

    const arrowLayers = [];
    const dist = [0];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
        total += routeSegMeters(pts[i - 1], pts[i]);
        dist.push(total);
    }
    if (total < 1) total = 1;

    // Masofaga mutanosib strelkalar: qisqa yo'lda tiqilib ketmasin
    const targetArrows = Math.min(65, Math.max(4, Math.round(total / 350)));
    const spacing = total / (targetArrows + 1);

    function pointAtDistance(meters) {
        if (meters <= 0) return { lat: pts[0][0], lng: pts[0][1], brg: routeBearingDeg(pts[0], pts[1]) };
        if (meters >= total) {
            const a = pts[pts.length - 2], b = pts[pts.length - 1];
            return {
                lat: b[0],
                lng: b[1],
                brg: (typeof vmRouteBearing === 'function') ? vmRouteBearing(a, b) : routeBearingDeg(a, b)
            };
        }
        for (let i = 1; i < dist.length; i++) {
            if (dist[i] < meters) continue;
            const segLen = dist[i] - dist[i - 1];
            const f = segLen > 0 ? (meters - dist[i - 1]) / segLen : 0;
            const a = pts[i - 1], b = pts[i];
            return {
                lat: a[0] + (b[0] - a[0]) * f,
                lng: a[1] + (b[1] - a[1]) * f,
                brg: (typeof vmRouteBearing === 'function') ? vmRouteBearing(a, b) : routeBearingDeg(a, b)
            };
        }
        return null;
    }

    for (let n = 1; n <= targetArrows; n++) {
        const at = spacing * n;
        const p = pointAtDistance(at);
        if (!p) continue;
        arrowLayers.push(L.marker([p.lat, p.lng], {
            interactive: false,
            keyboard: false,
            zIndexOffset: 400,
            icon: L.divIcon({
                className: 'vm-route-chev',
                html: '<div class="vm-route-chev-inner" style="--brg:' + Number(p.brg).toFixed(1) + 'deg">'
                    + '<svg viewBox="0 0 24 24" aria-hidden="true">'
                    + '<path d="M12 2.8L21 20.2l-9-4.2-9 4.2z"/></svg></div>',
                iconSize: [22, 22],
                iconAnchor: [11, 11]
            })
        }));
    }
    if (arrowLayers.length) {
        STATE.mapRouteArrows = L.layerGroup(arrowLayers).addTo(STATE.map);
    }
}

function removeBoomerangTelemetry() {
    if (STATE.mapTelemetry) {
        try { STATE.mapTelemetry.destroy(); } catch (e) {}
        STATE.mapTelemetry = null;
    }
}

/** Vaqt/tezlik yorliqlari (toggle bilan): turishlar yig'iladi, yorliqlar ustma-ust tushmaydi — map-telemetry.js */
function drawBoomerangTelemetry(track) {
    removeBoomerangTelemetry();
    if (!STATE.map || !STATE.showTrackTelemetry || typeof vmTrackTelemetry !== 'function') return;
    const pts = normalizeTrackPoints(track).filter(p => Array.isArray(p) && p.length >= 3 && p[2] > 1e8);
    if (!pts.length) return;
    STATE.mapTelemetry = vmTrackTelemetry(STATE.map, pts);
}

async function refreshTrackTelemetry() {
    if (!STATE.showTrackTelemetry) {
        removeBoomerangTelemetry();
        return;
    }
    const day = STATE.currentDate && STATE.data[STATE.currentDate]
        ? STATE.data[STATE.currentDate][STATE.currentCar]
        : null;
    if (!day) return;
    let track = normalizeTrackPoints(day.points);
    if (!trackHasTelemetry(track)) {
        track = await ensureTrackPoints(day, { needTelemetry: true });
    }
    drawBoomerangTelemetry(track);
}

function sortStopsForRoute(stops) {
    return prepareStopsList(stops);
}

function parseCoordPair(text) {
    const m = String(text || '').match(/(-?\d{1,2}\.\d+)\s*[,;\s]\s*(-?\d{1,3}\.\d+)/);
    if (!m) return null;
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (validUzCoord(a, b)) return [a, b];
    if (validUzCoord(b, a)) return [b, a];
    return null;
}

/** Koordinatasi yo'q to'xtashlarni trek/qo'shni bo'yicha joylashtiramiz. */
function hydrateStopCoords(stops, track) {
    const list = prepareStopsList(stops).map(s => {
        let lat = Number(s.lat);
        let lng = Number(s.lng);
        if (!Number.isFinite(lat)) lat = 0;
        if (!Number.isFinite(lng)) lng = 0;
        // Ba'zan lat/lng almashtirib keladi
        if (!validUzCoord(lat, lng) && validUzCoord(lng, lat)) {
            const t = lat;
            lat = lng;
            lng = t;
        }
        if (!validUzCoord(lat, lng)) {
            const p = parseCoordPair(s.place);
            if (p) {
                lat = p[0];
                lng = p[1];
            }
        }
        return Object.assign({}, s, { lat, lng });
    });
    const pts = normalizeTrackPoints(track);

    // 1) Qo'shnilar orasida interpolatsiya
    for (let i = 0; i < list.length; i++) {
        if (validUzCoord(list[i].lat, list[i].lng)) continue;
        let prev = -1;
        let next = -1;
        for (let j = i - 1; j >= 0; j--) {
            if (validUzCoord(list[j].lat, list[j].lng)) { prev = j; break; }
        }
        for (let j = i + 1; j < list.length; j++) {
            if (validUzCoord(list[j].lat, list[j].lng)) { next = j; break; }
        }
        if (prev >= 0 && next >= 0) {
            const t = (i - prev) / Math.max(next - prev, 1);
            list[i] = Object.assign({}, list[i], {
                lat: list[prev].lat + (list[next].lat - list[prev].lat) * t,
                lng: list[prev].lng + (list[next].lng - list[prev].lng) * t,
                _approx: true
            });
        } else if (prev >= 0) {
            list[i] = Object.assign({}, list[i], {
                lat: list[prev].lat, lng: list[prev].lng, _approx: true
            });
        } else if (next >= 0) {
            list[i] = Object.assign({}, list[i], {
                lat: list[next].lat, lng: list[next].lng, _approx: true
            });
        }
    }

    // 2) Hali ham yo'q — trek bo'yicha majburiy (A→7 sakrashni yo'qotadi)
    for (let i = 0; i < list.length; i++) {
        if (validUzCoord(list[i].lat, list[i].lng)) continue;
        if (!pts.length) continue;
        const idx = Math.min(
            pts.length - 1,
            Math.max(0, Math.round((i / Math.max(list.length - 1, 1)) * (pts.length - 1)))
        );
        list[i] = Object.assign({}, list[i], {
            lat: pts[idx][0],
            lng: pts[idx][1],
            _approx: true
        });
    }

    // 3) Bir nuqtada yopilgan raqamlar — aniqroq surish (A ostida qolmasin)
    const seen = Object.create(null);
    return list.map(s => {
        if (!validUzCoord(s.lat, s.lng)) return s;
        const key = Number(s.lat).toFixed(4) + ',' + Number(s.lng).toFixed(4);
        const n = seen[key] || 0;
        seen[key] = n + 1;
        if (!n) return s;
        const ang = n * 0.95;
        const d = 0.00028 * n; // ~30m+
        return Object.assign({}, s, {
            lat: s.lat + d * Math.cos(ang),
            lng: s.lng + d * Math.sin(ang),
            _offset: true
        });
    });
}

/**
 * Ofis/sklad — xarita 1,2,3… raqamiga ARALASHMASIN.
 * Belgi: "Of" (harf O emas — 0 bilan chalkashmasin).
 */
const OFFICE_PIN = 'Of';

function isMapOfficeStop(st) {
    if (!st) return false;
    if (st.isOffice || stopIsOffice(st.place, st.lat, st.lng)) return true;
    return false;
}
/** @deprecated — isMapOfficeStop ishlating */
function isLongOfficeStop(st) {
    return isMapOfficeStop(st);
}

/** Ish kuni bo'yicha vaqt tartibi (1-chi tashrif = #1). */
function orderStopsByVisitTime(stops) {
    if (!stops || !stops.length) return [];
    function adj(t) {
        if (!t) return 1e12;
        return t < 4 * 3600 ? t + 86400 : t;
    }
    return stops.slice().sort((a, b) => {
        const aa = adj(parseTimeStr(a.inTime));
        const bb = adj(parseTimeStr(b.inTime));
        if (aa !== bb) return aa - bb;
        return (Number(a.num) || 0) - (Number(b.num) || 0);
    });
}

function stopIdentityKey(st) {
    if (!st) return '';
    return [
        String(st.inTime || ''),
        String(st.outTime || ''),
        String(st.place || ''),
        String(st.lat || ''),
        String(st.lng || '')
    ].join('|');
}

/**
 * Xarita: ofis = Of, qolganlari kirish vaqti bo'yicha 1,2,3… (hech qachon 0).
 */
function buildMapStops(stops, track) {
    const hydrated = hydrateStopCoords(stops, track).filter(st => validUzCoord(st.lat, st.lng));
    const officeMarks = [];
    const route = [];
    hydrated.forEach(st => {
        if (isMapOfficeStop(st)) officeMarks.push(Object.assign({}, st, { _mapRole: 'office' }));
        else route.push(st);
    });
    const ordered = orderStopsByVisitTime(route);
    const numbered = ordered.map((st, i) => {
        const tableNum = Number(st.num);
        return Object.assign({}, st, {
            mapNum: i + 1,
            num: i + 1,
            tableNum: tableNum > 0 ? tableNum : (i + 1),
            _mapRole: 'route'
        });
    });
    return { numbered, officeMarks };
}

/** Jadval/xarita: Of yoki 1..n — hech qachon 0 yoki yolg'iz O */
function stopDisplayNum(st, numbering) {
    if (!st) return '—';
    if (isMapOfficeStop(st)) return OFFICE_PIN;
    if (numbering && numbering.byKey) {
        const v = numbering.byKey[stopIdentityKey(st)];
        if (v === OFFICE_PIN || v === 'O' || v === 'Of') return OFFICE_PIN;
        const n = Number(v);
        if (n > 0) return n;
    }
    const n = Number(st.mapNum || st.num);
    if (n > 0) return n;
    return '—';
}

function buildStopNumbering(stops, track) {
    const prepared = prepareStopsList(stops || []);
    const built = buildMapStops(prepared, track || []);
    const byKey = Object.create(null);
    (built.officeMarks || []).forEach(s => { byKey[stopIdentityKey(s)] = OFFICE_PIN; });
    (built.numbered || []).forEach(s => { byKey[stopIdentityKey(s)] = s.mapNum; });
    prepared.forEach(s => {
        if (isMapOfficeStop(s) && byKey[stopIdentityKey(s)] == null) {
            byKey[stopIdentityKey(s)] = OFFICE_PIN;
        }
    });
    return { prepared, built, byKey };
}

function mapWorthyStops(stops, track) {
    return buildMapStops(stops, track).numbered;
}

function setMapOverlay(info) {
    const el = document.getElementById('map-overlay-info');
    if (!el) return;
    if (!info) { el.style.display = 'none'; el.textContent = ''; return; }
    el.style.display = 'block';
    el.textContent = info;
}

async function ensureWialonSession() {
    if (!window.wialonGPS) return false;
    if (wialonGPS.sessionId) return true;
    if (!STATE.gpsConfig || (typeof hasGpsConfig === 'function' && !hasGpsConfig())) return false;
    try {
        return !!(await wialonGPS.login(STATE.gpsConfig));
    } catch (e) {
        return false;
    }
}

async function ensureTrackPoints(rec, opts) {
    opts = opts || {};
    const needTele = !!opts.needTelemetry;
    if (!rec) return [];
    const existing = normalizeTrackPoints(rec.points);
    if (existing.length >= 2 && (!needTele || trackHasTelemetry(existing))) {
        return existing;
    }
    if (!STATE.currentCar || !STATE.currentDate) return existing;
    const okSess = await ensureWialonSession();
    if (!okSess) return existing;
    try {
        let units = wialonGPS.units || [];
        if (!units.length) units = await wialonGPS.getUnits();
        const drv = findDriverByCar(STATE.currentCar);
        const wantName = (drv && drv.car) || STATE.currentCar;
        const unit = (units || []).find(u => {
            return !!(findDriverByCar(u.carNumber) && findDriverByCar(u.carNumber).car === wantName)
                || !!(findDriverByCar(u.name) && findDriverByCar(u.name).car === wantName);
        });
        if (!unit) return existing;
        const { timeFrom, timeTo } = wialonGPS.dayBoundsTashkent(STATE.currentDate);
        const pts = await wialonGPS.fetchTrackPoints(unit.id, timeFrom, timeTo, {
            maxPts: needTele ? 700 : 500
        });
        const norm = normalizeTrackPoints(pts);
        if (norm.length >= 2) {
            if (needTele && !trackHasTelemetry(norm) && existing.length >= 2) {
                return existing;
            }
            rec.points = norm;
            if (STATE.data[STATE.currentDate] && STATE.data[STATE.currentDate][STATE.currentCar]) {
                STATE.data[STATE.currentDate][STATE.currentCar].points = norm;
                saveAll();
            }
            // Keyingi kun ochilishida Wialonsiz ham ishlashi uchun serverga yozamiz
            if (trackHasTelemetry(norm) && window.VMOffice && typeof VMOffice.saveReport === 'function') {
                try { VMOffice.saveReport(STATE.currentDate); } catch (_) {}
            }
            return norm;
        }
        return existing;
    } catch (e) {
        console.warn('ensureTrackPoints:', e);
        return existing;
    }
}

async function refreshMap(stops, points) {
    initMap();
    if (!STATE.map) return;
    if (STATE.mapGeo) STATE.mapGeo.setCar(STATE.currentCar);

    const rawList = Array.isArray(stops) ? stops : [];
    let track = normalizeTrackPoints(points);
    const sig = [
        STATE.currentDate || '',
        STATE.currentCar || '',
        rawList.length,
        track.length,
        STATE.showTrackTelemetry ? '1' : '0',
        trackHasTelemetry(track) ? '1' : '0',
        rawList[0] && rawList[0].inTime,
        rawList[rawList.length - 1] && rawList[rawList.length - 1].inTime,
        track[0] && track[0][0],
        track.length && track[track.length - 1] && track[track.length - 1][0]
    ].join('|');
    if (STATE._mapSig === sig && STATE.mapMarkers && STATE.mapMarkers.length) {
        if (STATE.showTrackTelemetry) drawBoomerangTelemetry(track);
        else removeBoomerangTelemetry();
        mapInvalidate();
        return;
    }
    STATE._mapSig = sig;

    const gen = ++STATE.mapRouteGen;
    STATE.mapMarkers.forEach(m => STATE.map.removeLayer(m));
    STATE.mapMarkers = [];
    removeMapRouteLayers();
    removeBoomerangTelemetry();
    setMapOverlay(null);
    mapInvalidate();

    // Trek yo'q bo'lsa — Boomerangdan yuklash (sessiya bor bo'lsa)
    if (track.length < 2) {
        const day = STATE.currentDate && STATE.data[STATE.currentDate]
            ? STATE.data[STATE.currentDate][STATE.currentCar]
            : null;
        if (day) {
            track = await ensureTrackPoints(day, {
                needTelemetry: !!STATE.showTrackTelemetry
            });
            if (gen !== STATE.mapRouteGen) return;
        }
    }
    // Vaqt/tezlik yoqilgan, lekin eski trekda faqat lat/lng — shu kun uchun qayta
    if (STATE.showTrackTelemetry && track.length >= 2 && !trackHasTelemetry(track)) {
        const day = STATE.currentDate && STATE.data[STATE.currentDate]
            ? STATE.data[STATE.currentDate][STATE.currentCar]
            : null;
        if (day) {
            track = await ensureTrackPoints(day, { needTelemetry: true });
            if (gen !== STATE.mapRouteGen) return;
        }
    }

    const list = sortStopsForRoute(rawList);
    // Lotin OFIS / SKLAD ni qayta belgilash
    rawList.forEach(st => {
        if (st && !st.isOffice && typeof isOffice === 'function' && isOffice(st.place)) {
            st.isOffice = true;
        }
    });
    const built = buildMapStops(rawList, track);
    const markerStops = built.numbered;
    const officeMarks = built.officeMarks || [];
    setMapStats(list, track.length || (markerStops.length + officeMarks.length));

    // Asosiy chiziq — GPS trek → yo'lga match + ko'p o'tish offset
    let routeLatlngs = track.length >= 2
        ? track.map(p => [p[0], p[1]])
        : markerStops.filter(st => validUzCoord(st.lat, st.lng)).map(st => [st.lat, st.lng]);
    let routeLanes = null;

    if (routeLatlngs.length > 1) {
        if (track.length >= 2 && typeof vmPrepareRouteTrack === 'function') {
            try {
                const prepared = await vmPrepareRouteTrack(routeLatlngs, {
                    simplifyM: 16,
                    minStepM: 12,
                    clusterRM: 26,
                    snap: true
                });
                if (gen !== STATE.mapRouteGen) return;
                if (prepared && prepared.points && prepared.points.length >= 2) {
                    routeLatlngs = prepared.points;
                    routeLanes = null;
                    STATE._routeSnapped = !!prepared.snapped;
                }
            } catch (e) {
                console.warn('prepareRouteTrack:', e);
                STATE._routeSnapped = false;
            }
        } else {
            STATE._routeSnapped = false;
        }
        drawMapRouteLayers(routeLatlngs, routeLanes);
        // Trek yo'q — to'xtashlar orasini OSRM route
        if (track.length < 2 && typeof vmFetchRoadRoute === 'function' && routeLatlngs.length >= 2) {
            const span = L.latLngBounds(routeLatlngs);
            if (span.isValid() && span.getNorthEast().distanceTo(span.getSouthWest()) > 120) {
                const defer = typeof vmDefer === 'function' ? vmDefer : (fn, ms) => new Promise(r => setTimeout(() => r(fn()), ms || 320));
                defer(() => vmFetchRoadRoute(routeLatlngs.slice(0, 25)), 400).then(road => {
                    if (gen !== STATE.mapRouteGen) return;
                    if (road && road.length > 1) {
                        routeLatlngs = road;
                        drawMapRouteLayers(road, null);
                    }
                }).catch(() => {});
            }
        }
    }

    const km = STATE.data[STATE.currentDate]
        && STATE.data[STATE.currentDate][STATE.currentCar]
        && STATE.data[STATE.currentDate][STATE.currentCar].stats
        ? Number(STATE.data[STATE.currentDate][STATE.currentCar].stats.probeg) || 0
        : 0;
    if (routeLatlngs.length > 1 || markerStops.length || officeMarks.length) {
        const bits = [];
        if (km > 0) bits.push(km.toFixed(2) + ' km');
        if (track.length) bits.push(track.length + ' GPS nuqta');
        const totalStops = markerStops.length + officeMarks.length;
        bits.push(totalStops + ' to\'xtash');
        if (STATE._routeSnapped) bits.push('yo‘l bo‘ylab');
        setMapOverlay(bits.join(' · '));
    }

    // Start / finish — pastroq z-index
    if (track.length >= 2) {
        const aIcon = mapPinIcon('A', '#0b1f3a', true);
        const bIcon = mapPinIcon('B', '#1a5fb4', true);
        STATE.mapMarkers.push(L.marker([track[0][0], track[0][1]], { icon: aIcon, zIndexOffset: 80 }).addTo(STATE.map)
            .bindPopup('<b>A · Boshlanish</b><br>Kunlik marshrut boshlangan nuqta'));
        STATE.mapMarkers.push(L.marker([track[track.length - 1][0], track[track.length - 1][1]], { icon: bIcon, zIndexOffset: 80 }).addTo(STATE.map)
            .bindPopup('<b>B · Tugash</b><br>Kunlik marshrut yakunlangan nuqta'));
    }

    // Tungi ofis — raqamsiz «O»
    officeMarks.forEach((st) => {
        const marker = L.marker([st.lat, st.lng], {
            icon: mapPinIcon(typeof OFFICE_PIN !== 'undefined' ? OFFICE_PIN : 'Of', '#123050', false),
            zIndexOffset: 120
        }).addTo(STATE.map);
        marker.bindPopup(`
            <div style="min-width:180px">
              <b>Ofis / sklad</b><br>
              ${uiTxt(st.place) || '—'}<br>
              <span style="color:#c5d4e6;font-size:11px">Kirish: ${st.inTime || '—'} · Chiqish: ${st.outTime || '—'}</span>
            </div>
        `);
        STATE.mapMarkers.push(marker);
    });

    // Majburiy: faqat massiv indeksi — hech qanday st.num / jadval #
    markerStops.forEach((st, idx) => {
        const num = idx + 1;
        const tableNum = st.tableNum != null ? st.tableNum : '';
        const color = stopColor(st);
        const marker = L.marker([st.lat, st.lng], {
            icon: mapPinIcon(String(num), color, false),
            zIndexOffset: 1000 + num
        }).addTo(STATE.map);

        const approxNote = st._approx
            ? '<br><span style="color:#f0c674">Joy taxminiy</span>'
            : '';
        const tableNote = (tableNum && Number(tableNum) !== num)
            ? `<br><span style="color:#8eb6df">Jadval #${tableNum}</span>`
            : '';
        marker.bindPopup(`
            <div style="min-width:190px">
              <div style="font-size:9px;letter-spacing:.14em;text-transform:uppercase;color:#8eb6df;font-weight:700;margin-bottom:6px">${stopStatusLabel(st)}</div>
              <b style="font-size:13px">#${num} — ${uiTxt(st.place) || '—'}</b>
              <div style="margin-top:8px;padding-top:8px;border-top:1px solid rgba(255,255,255,.12);color:#c5d4e6;font-size:11px;line-height:1.55">
                Kirish: <span style="color:#fff">${st.inTime || '—'}</span><br>
                Chiqish: <span style="color:#fff">${st.outTime || '—'}</span><br>
                Turgani: <span style="color:#fff">${st.duration || '—'}</span>
                ${st.phName ? '<br>Dorixona: <span style="color:#fff">' + uiTxt(st.phName) + '</span>' : ''}
                ${tableNote}
                ${approxNote}
              </div>
            </div>
        `);
        STATE.mapMarkers.push(marker);
    });

    if (STATE.showTrackTelemetry) drawBoomerangTelemetry(track);

    const fitPts = [];
    if (routeLatlngs.length > 1) {
        for (let i = 0; i < routeLatlngs.length; i++) fitPts.push(routeLatlngs[i]);
    }
    markerStops.forEach(st => fitPts.push([st.lat, st.lng]));
    officeMarks.forEach(st => fitPts.push([st.lat, st.lng]));
    if (fitPts.length > 1) {
        STATE.map.fitBounds(L.latLngBounds(fitPts), { padding: [48, 48], maxZoom: 15 });
    } else if (fitPts.length === 1) {
        STATE.map.setView(fitPts[0], 14);
    } else {
        STATE.map.setView([41.3111, 69.2797], 12);
        setMapStats([], 0);
    }
    if (window.VMOffice && !STATE.mapGeo) {
        const defer = typeof vmDefer === 'function' ? vmDefer : (fn, ms) => { setTimeout(fn, ms || 200); };
        defer(() => VMOffice.drawGeofences(STATE.map, STATE.currentCar), 220);
    }
    if (typeof setupMapTripsAndPlayback === 'function') {
        setupMapTripsAndPlayback(track, routeLatlngs);
    }
}

// ── 6.5. BOOMERANG USLUBIDAGI REYSLAR, RANG VA PLEYER ────────
function stopMapPlayback() {
    if (STATE._pbTimer) { clearInterval(STATE._pbTimer); STATE._pbTimer = null; }
    const btn = document.getElementById('mpb-play');
    if (btn) btn.textContent = '▶ Ijro';
}

function clearMapPlaybackMarker() {
    stopMapPlayback();
    if (STATE._pbMarker && STATE.map) {
        try { STATE.map.removeLayer(STATE._pbMarker); } catch (_) {}
        STATE._pbMarker = null;
    }
    if (STATE._tripPreviewLayers && STATE.map) {
        try { STATE.map.removeLayer(STATE._tripPreviewLayers); } catch (_) {}
        STATE._tripPreviewLayers = null;
    }
}

function updatePlaybackAt(idx) {
    const pts = STATE._pbPts || [];
    if (!pts.length || !STATE.map) return;
    const i = Math.max(0, Math.min(pts.length - 1, Number(idx) || 0));
    const p = pts[i];
    const tStr = (typeof vmTeleClock === 'function' && p[2]) ? vmTeleClock(p[2]) : '—';
    const spd = Math.round(Number(p[3]) || 0);
    let tripPrefix = '';
    if (STATE._trips && STATE._trips.length && p[2]) {
        const hitTrip = STATE._trips.find(t => p[2] >= t.t0 && p[2] <= t.t1);
        if (hitTrip) tripPrefix = hitTrip.index + '-reys · ';
    }
    const infoEl = document.getElementById('mpb-info');
    if (infoEl) infoEl.textContent = tripPrefix + tStr + ' · ' + spd + ' km/soat';
    const rangeEl = document.getElementById('mpb-range');
    if (rangeEl && Number(rangeEl.value) !== i) rangeEl.value = String(i);

    let brg = 0;
    if (i < pts.length - 1) brg = routeBearingDeg(p, pts[i + 1]);
    else if (i > 0) brg = routeBearingDeg(pts[i - 1], p);

    const html = `<div style="width:26px;height:26px;border-radius:50%;background:#1a5fb4;border:2.5px solid #fff;box-shadow:0 3px 10px rgba(11,31,58,.4);display:grid;place-items:center;transform:rotate(${Math.round(brg)}deg)"><svg viewBox="0 0 16 16" width="13" height="13" fill="#fff"><path d="M8 2l4.5 10.5L8 10.2l-4.5 2.3z"/></svg></div>`;
    if (!STATE._pbMarker) {
        STATE._pbMarker = L.marker([p[0], p[1]], {
            zIndexOffset: 3000,
            icon: L.divIcon({ className: '', html, iconSize: [26, 26], iconAnchor: [13, 13] })
        }).addTo(STATE.map);
    } else {
        STATE._pbMarker.setLatLng([p[0], p[1]]);
        STATE._pbMarker.setIcon(L.divIcon({ className: '', html, iconSize: [26, 26], iconAnchor: [13, 13] }));
    }
    STATE._pbMarker.bindTooltip('<b>' + tripPrefix + tStr + '</b> · ' + spd + ' km/soat', {
        permanent: true, direction: 'top', offset: [0, -14], className: 'vm-tele-tip is-edge'
    });
    if (STATE._pbFollow) {
        STATE.map.panTo([p[0], p[1]], { animate: false });
    }
}

function setupMapPlayback(pts) {
    stopMapPlayback();
    const bar = document.getElementById('map-playback-bar');
    if (!bar) return;
    const valid = (pts || []).filter(p => p && p.length >= 3 && p[2] > 0);
    if (valid.length < 2) {
        bar.style.display = 'none';
        STATE._pbPts = [];
        return;
    }
    STATE._pbPts = valid;
    bar.style.display = 'flex';
    const rangeEl = document.getElementById('mpb-range');
    if (rangeEl) {
        rangeEl.min = '0';
        rangeEl.max = String(valid.length - 1);
        rangeEl.value = '0';
    }
    if (!bar._vmBound) {
        bar._vmBound = true;
        STATE._pbSpeed = 1;
        STATE._pbFollow = false;
        const stepTo = (nextIdx) => {
            stopMapPlayback();
            updatePlaybackAt(nextIdx);
        };
        document.getElementById('mpb-start')?.addEventListener('click', () => stepTo(0));
        document.getElementById('mpb-end')?.addEventListener('click', () => stepTo((STATE._pbPts || []).length - 1));
        document.getElementById('mpb-prev')?.addEventListener('click', () => {
            const cur = Number(document.getElementById('mpb-range')?.value || 0);
            stepTo(Math.max(0, cur - 1));
        });
        document.getElementById('mpb-next')?.addEventListener('click', () => {
            const cur = Number(document.getElementById('mpb-range')?.value || 0);
            stepTo(Math.min((STATE._pbPts || []).length - 1, cur + 1));
        });
        document.getElementById('mpb-range')?.addEventListener('input', (e) => {
            stopMapPlayback();
            updatePlaybackAt(e.target.value);
        });
        document.getElementById('mpb-spd')?.addEventListener('change', (e) => {
            const next = Number(e.target.value) || 1;
            STATE._pbSpeed = next;
            if (STATE._pbTimer) {
                document.getElementById('mpb-play')?.click();
                document.getElementById('mpb-play')?.click();
            }
        });
        document.getElementById('mpb-follow')?.addEventListener('click', (e) => {
            STATE._pbFollow = !STATE._pbFollow;
            e.target.classList.toggle('on', STATE._pbFollow);
        });
        document.getElementById('mpb-play')?.addEventListener('click', () => {
            if (STATE._pbTimer) { stopMapPlayback(); return; }
            const r = document.getElementById('mpb-range');
            if (!r) return;
            if (Number(r.value) >= (STATE._pbPts.length - 1)) r.value = '0';
            document.getElementById('mpb-play').textContent = '⏸ Pauza';
            const spd = Number(STATE._pbSpeed) || 1;
            const stepMs = Math.max(25, Math.min(3500, Math.round(320 / spd)));
            const jump = spd >= 40 ? 2 : 1;
            STATE._pbTimer = setInterval(() => {
                const cur = Number(r.value) || 0;
                if (cur >= STATE._pbPts.length - 1) { stopMapPlayback(); return; }
                const nxt = Math.min(STATE._pbPts.length - 1, cur + jump);
                r.value = String(nxt);
                updatePlaybackAt(nxt);
            }, stepMs);
        });
    }
    updatePlaybackAt(0);
}

function addArrowsForLine(latlngs, color, grp) {
    if (!latlngs || latlngs.length < 2) return;
    const dist = [0];
    let total = 0;
    for (let i = 1; i < latlngs.length; i++) {
        total += routeSegMeters(latlngs[i - 1], latlngs[i]);
        dist.push(total);
    }
    if (total < 200) return;
    const count = Math.min(18, Math.max(2, Math.round(total / 900)));
    const step = total / (count + 1);
    for (let n = 1; n <= count; n++) {
        const target = step * n;
        for (let i = 1; i < dist.length; i++) {
            if (dist[i] < target) continue;
            const seg = dist[i] - dist[i - 1];
            const f = seg > 0 ? (target - dist[i - 1]) / seg : 0;
            const a = latlngs[i - 1], b = latlngs[i];
            const lat = a[0] + (b[0] - a[0]) * f;
            const lng = a[1] + (b[1] - a[1]) * f;
            const brg = routeBearingDeg(a, b);
            L.marker([lat, lng], {
                interactive: false, keyboard: false, zIndexOffset: 420,
                icon: L.divIcon({
                    className: 'vm-route-arrow',
                    html: `<div style="width:16px;height:16px;display:flex;align-items:center;justify-content:center;transform:rotate(${brg.toFixed(1)}deg)"><svg width="13" height="13" viewBox="0 0 16 16"><path d="M8 1.5L13.5 13.5L8 10.6L2.5 13.5Z" fill="#ffffff" stroke="${color}" stroke-width="1.6" stroke-linejoin="round"/></svg></div>`,
                    iconSize: [16, 16], iconAnchor: [8, 8]
                })
            }).addTo(grp);
            break;
        }
    }
}

function drawSpeedColoredSegments(pts, grp) {
    const colorFn = typeof vmSpeedColor === 'function' ? vmSpeedColor : (() => '#1a5fb4');
    for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        L.polyline([[a[0], a[1]], [b[0], b[1]]], {
            color: colorFn(b[3] != null ? b[3] : a[3]),
            weight: 4.5, opacity: 0.92, lineJoin: 'round', lineCap: 'round', interactive: false
        }).addTo(grp);
    }
}

async function renderSelectedTripsOnMap(opts) {
    if (!STATE.map) return;
    const o = opts || {};
    if (STATE._tripPreviewLayers) {
        try { STATE.map.removeLayer(STATE._tripPreviewLayers); } catch (_) {}
        STATE._tripPreviewLayers = null;
    }
    const trips = STATE._trips || [];
    const checked = STATE._tripChecked || {};
    const mode = STATE._mapColorMode || 'trips';
    const spdLegend = document.getElementById('map-speed-legend');
    if (spdLegend) spdLegend.style.display = mode === 'speed' ? 'flex' : 'none';

    const activeTrips = trips.filter(t => checked[t.index]);
    const activePts = [];
    activeTrips.forEach(t => t.pts.forEach(p => activePts.push(p)));

    // Agar barcha reyslar o'chirilgan bo'lsa — chiziqlarni yashiramiz
    if (trips.length && !activeTrips.length) {
        removeMapRouteLayers();
        removeBoomerangTelemetry();
        setupMapPlayback([]);
        return;
    }

    // Faqat 1 ta reys tanlangan bo'lsa — uni OSRM bilan yo'lga snap qilamiz va strelka qo'yamiz
    if (activeTrips.length === 1) {
        const tr = activeTrips[0];
        let pts = tr.pts.map(p => [p[0], p[1]]);
        if (typeof vmPrepareRouteTrack === 'function') {
            try {
                const prep = await vmPrepareRouteTrack(pts, { simplifyM: 12, minStepM: 10, clusterRM: 22, snap: true });
                if (prep && prep.points && prep.points.length >= 2) pts = prep.points;
            } catch (_) {}
        }
        if (mode === 'speed') {
            removeMapRouteLayers();
            const grp = L.layerGroup();
            drawSpeedColoredSegments(tr.pts, grp);
            grp.addTo(STATE.map);
            STATE._tripPreviewLayers = grp;
        } else {
            drawMapRouteLayers(pts, null, mode === 'single' ? '#1a5fb4' : tr.color);
        }
        if (STATE.showTrackTelemetry) drawBoomerangTelemetry(tr.pts);
        setupMapPlayback(tr.pts);
        if (o.fit && pts.length > 1) STATE.map.fitBounds(L.latLngBounds(pts), { padding: [44, 44], maxZoom: 16 });
        return;
    }

    // Bir nechta reys tanlanganda
    if (mode === 'single' && STATE._baseRouteLatlngs && STATE._baseRouteLatlngs.length > 1 && activeTrips.length === trips.length) {
        drawMapRouteLayers(STATE._baseRouteLatlngs, null, '#1a5fb4');
    } else {
        removeMapRouteLayers();
        const grp = L.layerGroup();
        const listToDraw = trips.length ? activeTrips : [{ color: '#1a5fb4', pts: STATE._fullTrack || [] }];
        listToDraw.forEach((tr) => {
            const ll = tr.pts.map(p => [p[0], p[1]]);
            if (mode === 'speed') drawSpeedColoredSegments(tr.pts, grp);
            else {
                const col = mode === 'single' ? '#1a5fb4' : tr.color;
                L.polyline(ll, {
                    color: col, weight: 4, opacity: 0.88, lineJoin: 'round', lineCap: 'round', interactive: false
                }).addTo(grp);
                addArrowsForLine(ll, col, grp);
            }
        });
        grp.addTo(STATE.map);
        STATE._tripPreviewLayers = grp;
    }
    const ptsForTele = trips.length ? activePts : (STATE._fullTrack || []);
    if (STATE.showTrackTelemetry) drawBoomerangTelemetry(ptsForTele);
    setupMapPlayback(ptsForTele);
    if (o.fit && ptsForTele.length > 1) {
        STATE.map.fitBounds(L.latLngBounds(ptsForTele.map(p => [p[0], p[1]])), { padding: [44, 44], maxZoom: 15 });
    }
}

function renderTripsAside() {
    const listEl = document.getElementById('mta-list');
    const totalEl = document.getElementById('mta-total');
    const allChk = document.getElementById('mta-all-chk');
    const btnToggle = document.getElementById('btn-toggle-trips');
    const cntSpan = document.getElementById('trips-btn-cnt');
    const grid = document.getElementById('map-stage-grid');
    const trips = STATE._trips || [];

    if (cntSpan) cntSpan.textContent = String(trips.length);
    if (btnToggle) btnToggle.style.display = trips.length >= 1 ? 'inline-flex' : 'none';
    if (grid) {
        const showAside = trips.length >= 2 && STATE._tripsAsideOpen !== false;
        grid.classList.toggle('is-trips-closed', !showAside);
    }
    if (!listEl) return;

    const totalKm = trips.reduce((s, t) => s + t.km, 0);
    if (totalEl) totalEl.textContent = totalKm.toFixed(1) + ' km';
    const checked = STATE._tripChecked || {};
    if (allChk) allChk.checked = trips.length > 0 && trips.every(t => checked[t.index]);

    const car = STATE.cars && STATE.selected ? STATE.cars[STATE.selected] : null;
    const dayStops = (car && Array.isArray(car.stops)) ? car.stops.filter(s => s && s.lat != null && s.lng != null) : [];
    const nearPlace = (pt) => {
        if (!pt || !dayStops.length || typeof L === 'undefined') return '';
        let best = null, bestD = 380;
        const pLL = L.latLng(pt[0], pt[1]);
        for (let i = 0; i < dayStops.length; i++) {
            const d = pLL.distanceTo(L.latLng(dayStops[i].lat, dayStops[i].lng));
            if (d < bestD) { bestD = d; best = dayStops[i]; }
        }
        return best ? String(best.place || best.phName || '').trim() : '';
    };

    listEl.innerHTML = trips.map((tr) => {
        const t0 = typeof vmTeleClock === 'function' ? vmTeleClock(tr.t0).slice(0, 5) : '';
        const t1 = typeof vmTeleClock === 'function' ? vmTeleClock(tr.t1).slice(0, 5) : '';
        const durStr = typeof vmTeleDur === 'function' ? vmTeleDur(tr.durSec) : '';
        const isOnly = trips.filter(x => checked[x.index]).length === 1 && checked[tr.index];
        const tPts = tr.pts || tr.points || [];
        const pFrom = tPts.length ? nearPlace(tPts[0]) : '';
        const pTo = tPts.length ? nearPlace(tPts[tPts.length - 1]) : '';
        const routeHint = (pFrom && pTo && pFrom !== pTo) ? (pFrom + ' → ' + pTo) : (pTo || pFrom || '');
        return `<div class="mta-row${isOnly ? ' is-active' : ''}" data-trip-row="${tr.index}">
          <input type="checkbox" data-trip-chk="${tr.index}" ${checked[tr.index] ? 'checked' : ''} title="Xaritada ko'rsatish">
          <span class="mta-swatch" style="background:${tr.color}"></span>
          <div class="mta-body">
            <div class="mta-time">${tr.index}-reys · ${t0}–${t1}</div>
            ${routeHint ? `<div class="mta-sub" style="color:#1e40af;font-weight:600">${esc(routeHint)}</div>` : ''}
            <div class="mta-sub">${tr.km.toFixed(1)} km · maks ${tr.maxSpd} km/h · ${durStr}</div>
          </div>
          <button type="button" class="mta-only" data-trip-only="${tr.index}" title="Faqat shu reysni qoldirish">Faqat</button>
        </div>`;
    }).join('');
}

function setupMapTripsAndPlayback(track, baseRouteLatlngs) {
    clearMapPlaybackMarker();
    STATE._fullTrack = track || [];
    STATE._baseRouteLatlngs = baseRouteLatlngs || [];
    STATE._trips = (typeof vmSplitTrips === 'function' && track && track.length >= 2) ? vmSplitTrips(track) : [];
    STATE._tripChecked = {};
    STATE._trips.forEach(t => { STATE._tripChecked[t.index] = true; });
    if (STATE._tripsAsideOpen === undefined) STATE._tripsAsideOpen = true;
    if (!STATE._mapColorMode) STATE._mapColorMode = 'trips';

    const selCol = document.getElementById('map-color-mode');
    if (selCol) selCol.value = STATE._mapColorMode;

    if (!document._vmTripsEventsBound) {
        document._vmTripsEventsBound = true;
        document.getElementById('btn-toggle-trips')?.addEventListener('click', () => {
            STATE._tripsAsideOpen = !STATE._tripsAsideOpen;
            const grid = document.getElementById('map-stage-grid');
            if (grid) grid.classList.toggle('is-trips-closed', !STATE._tripsAsideOpen);
            setTimeout(() => mapInvalidate(), 80);
        });
        document.getElementById('map-color-mode')?.addEventListener('change', (e) => {
            STATE._mapColorMode = e.target.value || 'trips';
            renderSelectedTripsOnMap({ fit: false });
        });
        document.getElementById('mta-all-chk')?.addEventListener('change', (e) => {
            const on = !!e.target.checked;
            (STATE._trips || []).forEach(t => { STATE._tripChecked[t.index] = on; });
            renderTripsAside();
            renderSelectedTripsOnMap({ fit: on });
        });
        document.getElementById('mta-list')?.addEventListener('click', (e) => {
            const onlyBtn = e.target.closest('[data-trip-only]');
            if (onlyBtn) {
                e.stopPropagation();
                const idx = Number(onlyBtn.getAttribute('data-trip-only'));
                (STATE._trips || []).forEach(t => { STATE._tripChecked[t.index] = (t.index === idx); });
                renderTripsAside();
                renderSelectedTripsOnMap({ fit: true });
                return;
            }
            const chk = e.target.closest('input[data-trip-chk]');
            if (chk) {
                e.stopPropagation();
                const idx = Number(chk.getAttribute('data-trip-chk'));
                STATE._tripChecked[idx] = !!chk.checked;
                renderTripsAside();
                renderSelectedTripsOnMap({ fit: false });
                return;
            }
            const row = e.target.closest('[data-trip-row]');
            if (row) {
                const idx = Number(row.getAttribute('data-trip-row'));
                (STATE._trips || []).forEach(t => { STATE._tripChecked[t.index] = (t.index === idx); });
                renderTripsAside();
                renderSelectedTripsOnMap({ fit: true });
            }
        });
    }

    renderTripsAside();
    if (STATE._trips.length >= 2) {
        renderSelectedTripsOnMap({ fit: false });
    } else {
        const spdLegend = document.getElementById('map-speed-legend');
        if (spdLegend) spdLegend.style.display = 'none';
        setupMapPlayback(track);
    }
    setTimeout(() => mapInvalidate(), 60);
}

// ── 7. KALENDAR ─────────────────────────────────────────────
function renderCalendar() {
    const grid    = document.getElementById('cal-grid');
    const lbl     = document.getElementById('cal-month-label');
    const cntEl   = document.getElementById('calendar-count');
    const selInfo = document.getElementById('cal-selected-info');
    const selLbl  = document.getElementById('cal-selected-label');
    const selSt   = document.getElementById('cal-day-status');
    if (!grid) return;

    const todayStr = dateStr(new Date());
    const { y, m } = CAL;
    if (lbl) lbl.textContent = `${UZ_MONTHS[m]} ${y}`;
    if (cntEl) cntEl.textContent = STATE.history.length + ' kun';

    const firstDow = new Date(y, m, 1).getDay(); // 0=Yak
    const offset = firstDow === 0 ? 6 : firstDow - 1;
    const days = new Date(y, m + 1, 0).getDate();

    let html = '';
    for (let i = 0; i < offset; i++) html += '<div class="cal-day cal-day-empty"></div>';
    for (let d = 1; d <= days; d++) {
        const ds = `${y}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
        const fut = ds > todayStr;
        const isToday = ds === todayStr;
        const hasData = STATE.history.includes(ds);
        const active  = ds === STATE.currentDate;

        let cls = 'cal-day';
        if (fut) cls += ' cal-day-future';
        else if (isToday) cls += ' is-today';
        if (hasData) cls += ' has-data';
        if (active)  cls += ' active';

        const fn = fut ? '' : `onclick="selectDate('${ds}')"`;
        html += `<div class="${cls}" ${fn} title="${ds}">${d}</div>`;
    }
    grid.innerHTML = html;

    // Tanlangan kun info + Topbar date pill
    const tbLbl = document.getElementById('tb-date-label');
    const tbDot = document.getElementById('tb-date-dot');
    const tbNext = document.getElementById('tb-date-next');
    const tbToday = document.getElementById('tb-date-today');
    if (STATE.currentDate) {
        const dd = new Date(STATE.currentDate + 'T00:00:00');
        const datePretty = `${dd.getDate()} ${UZ_MONTHS[dd.getMonth()]} ${dd.getFullYear()}`;
        const hd = STATE.history.includes(STATE.currentDate);
        if (selInfo) selInfo.style.display = 'block';
        if (selLbl) selLbl.textContent = datePretty;
        if (selSt) {
            selSt.textContent = hd ? "Ma'lumot bor" : "Ma'lumot yo'q";
            selSt.className = hd ? 'chip chip-green' : 'chip chip-gray';
        }
        if (tbLbl) tbLbl.textContent = datePretty;
        if (tbDot) tbDot.classList.toggle('has-data', hd);
        if (tbNext) tbNext.disabled = STATE.currentDate >= todayStr;
        if (tbToday) tbToday.hidden = STATE.currentDate === todayStr;
    }
}

function selectDate(ds) {
    STATE.currentDate = ds;
    renderCalendar();
    renderDriverTabs();
    // Avval engil UI, xarita keyin (tugma sekinligini kamaytiradi)
    refreshUI({ deferMap: true });
    if (window.VMOffice) {
        VMOffice.loadReportIfNeeded(ds);
    } else {
        refreshDayKm(ds);
    }
}

async function refreshDayKm(dateVal, opts) {
    if (!dateVal || !hasGpsConfig() || !window.wialonGPS) return;
    if (STATE.kmFixBusy) return;
    const onlyEmpty = !!(opts && opts.onlyEmpty);
    const day = STATE.data[dateVal];
    if (!day || !Object.keys(day).length) return;
    STATE.kmFixBusy = true;
    try {
        await wialonGPS.login(STATE.gpsConfig);
        const units = await wialonGPS.getUnits();
        const { timeFrom, timeTo } = wialonGPS.dayBoundsTashkent(dateVal);
        let nFix = 0;
        for (const unit of units) {
            const drv = findDriverByCar(unit.name) || findDriverByCar(unit.carNumber);
            if (!drv || !day[drv.car] || !day[drv.car].stats) continue;
            const st = day[drv.car].stats;
            const oldKm = Number(st.probeg) || 0;
            if (onlyEmpty && oldKm > 0.05) continue;
            let metrics = null;
            try {
                metrics = await wialonGPS.dayMetrics(unit.id, timeFrom, timeTo);
            } catch (e) {}
            if (!metrics || !(metrics.km || metrics.trips || metrics.maxSpeed)) continue;
            if (metrics.km) {
                // Boomerang rasmiy km — yuqori yoki pastga ham yoziladi
                st.probeg = metrics.km;
                if (metrics._kmSrc) st.metricsSource = metrics._kmSrc;
            }
            if (metrics.maxSpeed) {
                const oldSp = Number(st.maxSpeed) || 0;
                if (metrics.maxSpeed >= oldSp) st.maxSpeed = metrics.maxSpeed;
            }
            if (metrics.avgSpeed) st.avgSpeed = metrics.avgSpeed;
            if (metrics.trips) st.poezdok = metrics.trips;
            if (metrics.stops && !st.stoyanok) st.stoyanok = metrics.stops;
            if (metrics.totalStop && metrics.totalStop !== '—') st.totalStop = metrics.totalStop;
            if (metrics.motoChas && metrics.motoChas !== '—') st.motoChas = metrics.motoChas;
            if (metrics.gas && !st.gas) st.gas = metrics.gas;
            if (metrics.benzin && !st.benzin) st.benzin = metrics.benzin;
            if (Math.abs((st.probeg || 0) - oldKm) >= 0.01) nFix += 1;
        }
        if (nFix) {
            saveAll();
            if (window.VMOffice) VMOffice.saveReport(dateVal);
            if (STATE.currentDate === dateVal) refreshUI();
            showToast('GPS ko\'rsatkichlar yangilandi: ' + nFix + ' ta mashina', 'success');
        }
    } catch (e) {
        console.warn('km refresh:', e);
    } finally {
        STATE.kmFixBusy = false;
    }
}

// ── 8. HAYDOVCHI TABLARI ─────────────────────────────────────
function renderDriverTabs() {
    const strip = document.getElementById('drivers-strip');
    if (!strip) return;
    let html = '';
    DRIVERS.forEach(d => {
        const ui = typeof resolveDriver === 'function' ? resolveDriver(d.car, d) : d;
        const active = d.car === STATE.currentCar ? 'active' : '';
        const hasData = STATE.currentDate && STATE.data[STATE.currentDate] && STATE.data[STATE.currentDate][d.car];
        const dotClr  = hasData ? d.color : '#c5d4e6';
        html += `
        <div class="dtab ${active}" onclick="selectDriver('${d.car}')">
            <span class="dtab-dot" style="background:${dotClr}"></span>
            ${ui.shortName}
            <span class="dtab-car">${d.car}</span>
        </div>`;
    });
    strip.innerHTML = html;
}

/** Sichqoncha gildiragi → gorizontal scroll (haydovchilar qatori) */
function enableDriverStripWheelScroll() {
    if (typeof vmEnableWheelXScroll === 'function') {
        vmEnableWheelXScroll(document.querySelector('.driver-strip-wrap'));
        return;
    }
    const wrap = document.querySelector('.driver-strip-wrap');
    if (!wrap || wrap.dataset.wheelScroll === '1') return;
    wrap.dataset.wheelScroll = '1';
    wrap.addEventListener('wheel', (e) => {
        const dx = e.deltaX;
        const dy = e.deltaY;
        const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
        if (!delta) return;
        const max = wrap.scrollWidth - wrap.clientWidth;
        if (max <= 0) return;
        const next = Math.max(0, Math.min(max, wrap.scrollLeft + delta));
        if (next !== wrap.scrollLeft) {
            e.preventDefault();
            wrap.scrollLeft = next;
        }
    }, { passive: false });
}

function selectDriver(carKey) {
    STATE.currentCar = carKey;
    renderDriverTabs();
    refreshUI({ deferMap: true });
}

/** Tanlangan mashinaga tegishli dorixonalar — tahlildan alohida ro'yxat */
function renderCarPharmacyRoster(carKey) {
    const el = document.getElementById('car-pharmacy-roster');
    const cnt = document.getElementById('car-pharm-count');
    const tools = document.getElementById('car-pharm-tools');
    if (!el) return;
    const car = carKey || STATE.currentCar || '';
    const canEdit = typeof vmIsStaff === 'function' && vmIsStaff(window.VM_USER);
    const records = car ? ownPharmacyRecords(car) : [];
    if (cnt) {
        cnt.textContent = car
            ? (String(car).replace(/^(\d{2})\s+/, '$1/') + ' · ' + records.length + ' ta')
            : '';
    }
    if (tools) {
        tools.hidden = !(canEdit && car);
    }
    if (!car) {
        el.innerHTML = `<div class="empty-state">
            <div class="empty-title">Mashina tanlang</div>
            <div class="empty-desc">Tanlangan mashinaga biriktirilgan dorixona nomlari shu yerda chiqadi.</div>
        </div>`;
        return;
    }
    if (!records.length) {
        el.innerHTML = `<div class="empty-state">
            <div class="empty-title">Dorixona biriktirilmagan</div>
            <div class="empty-desc">${canEdit ? '«Qoʻshish» bilan qoʻshing yoki Boshqaruv → Dorixona biriktirish.' : 'Boshqaruv → Dorixona biriktirish orqali qoʻshing.'}</div>
        </div>`;
        return;
    }
    el.innerHTML = `<div class="car-pharm-grid">
        ${records.map((ph, i) => {
            const id = String(ph.id || '');
            const als = Array.isArray(ph.aliases) ? ph.aliases.filter(Boolean) : [];
            const near = records.filter(p => p !== ph && p.id && (
                (Array.isArray(ph.nearby) && ph.nearby.includes(p.id))
                || (Array.isArray(p.nearby) && id && p.nearby.includes(id))
            ));
            const nm = uiTxt(ph.name)
                + (als.length ? `<span class="al" title="GPS’dagi boshqa nomlari">≡ ${als.map(a => escAttr(uiTxt(a))).join(', ')}</span>` : '')
                + (near.length ? `<span class="al" title="Yonma-yon: biriga borilsa, ikkinchisi ham borilgan">↔ ${near.map(p => escAttr(uiTxt(p.name))).join(', ')}</span>` : '');
            const actions = (canEdit && !ph._ephemeral)
                ? `<span class="car-pharm-actions">
                    <button type="button" class="car-pharm-btn" data-ph-edit="${escAttr(id)}" title="Tahrirlash">Tahrir</button>
                    <button type="button" class="car-pharm-btn danger" data-ph-del="${escAttr(id)}" title="Oʻchirish">Oʻchir</button>
                   </span>`
                : '';
            return `<div class="car-pharm-item" data-ph-id="${escAttr(id)}">
            <span class="n">${i + 1}</span>
            <span class="nm">${nm}</span>
            ${actions}
        </div>`;
        }).join('')}
    </div>`;
}

function escAttr(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
        .replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function ensureCarPharmModal() {
    let m = document.getElementById('car-pharm-modal');
    if (m) return m;
    m = document.createElement('div');
    m.id = 'car-pharm-modal';
    m.className = 'car-pharm-modal';
    m.hidden = true;
    m.innerHTML = `
      <div class="car-pharm-modal-card" role="dialog" aria-modal="true">
        <div class="car-pharm-modal-head">
          <h4 id="car-pharm-modal-title">Dorixona</h4>
          <button type="button" class="car-pharm-modal-x" id="car-pharm-modal-close" aria-label="Yopish">×</button>
        </div>
        <label class="car-pharm-field">
          <span>Nomi</span>
          <input type="text" id="car-pharm-modal-name" maxlength="80" autocomplete="off" />
        </label>
        <label class="car-pharm-field">
          <span>GPS’dagi boshqa nomlari (vergul bilan)</span>
          <input type="text" id="car-pharm-modal-aliases" maxlength="400" autocomplete="off" placeholder="masalan: Ташми-2, 1-гор" />
        </label>
        <p class="car-pharm-modal-hint">GPS geozona nomi boshqacha boʻlsa — oʻsha geozona nomini yozing. Shu joyda toʻxtash bu dorixonaga ham «borildi» hisoblanadi.</p>
        <div class="car-pharm-near">
          <span>Yonma-yon dorixonalar (biriga borilsa, ikkinchisi ham «borildi»)</span>
          <div class="car-pharm-near-list" id="car-pharm-modal-near"></div>
        </div>
        <p class="car-pharm-modal-hint" id="car-pharm-modal-hint"></p>
        <div class="car-pharm-modal-actions">
          <button type="button" class="btn btn-sm" id="car-pharm-modal-cancel">Bekor</button>
          <button type="button" class="btn btn-sm btn-gold" id="car-pharm-modal-save">Saqlash</button>
        </div>
      </div>`;
    document.body.appendChild(m);
    m.addEventListener('click', (e) => {
        if (e.target === m) closeCarPharmModal();
    });
    document.getElementById('car-pharm-modal-close').addEventListener('click', closeCarPharmModal);
    document.getElementById('car-pharm-modal-cancel').addEventListener('click', closeCarPharmModal);
    document.getElementById('car-pharm-modal-save').addEventListener('click', submitCarPharmModal);
    return m;
}

let _carPharmModalMode = null;
let _carPharmModalId = null;

function openCarPharmModal(mode, rec) {
    if (!(typeof vmIsStaff === 'function' && vmIsStaff(window.VM_USER))) return;
    const m = ensureCarPharmModal();
    _carPharmModalMode = mode;
    _carPharmModalId = rec && rec.id ? rec.id : null;
    const title = document.getElementById('car-pharm-modal-title');
    const input = document.getElementById('car-pharm-modal-name');
    const hint = document.getElementById('car-pharm-modal-hint');
    title.textContent = mode === 'edit' ? 'Dorixonani tahrirlash' : 'Dorixona qoʻshish';
    input.value = rec && rec.name ? rec.name : '';
    const aliasEl = document.getElementById('car-pharm-modal-aliases');
    if (aliasEl) aliasEl.value = (rec && Array.isArray(rec.aliases) ? rec.aliases : []).join(', ');
    const nearEl = document.getElementById('car-pharm-modal-near');
    if (nearEl) {
        const selfId = rec && rec.id ? rec.id : '';
        const mine = new Set(rec && Array.isArray(rec.nearby) ? rec.nearby : []);
        const others = (STATE.currentCar ? ownPharmacyRecords(STATE.currentCar) : [])
            .filter(p => p && p.id && !p._ephemeral && p.id !== selfId);
        nearEl.innerHTML = others.length
            ? others.map(p => {
                const on = mine.has(p.id) || (selfId && Array.isArray(p.nearby) && p.nearby.includes(selfId));
                return `<label><input type="checkbox" value="${escAttr(p.id)}"${on ? ' checked' : ''} />${escAttr(uiTxt(p.name))}</label>`;
            }).join('')
            : '<span class="car-pharm-near-empty">Bu mashinada boshqa dorixona yoʻq</span>';
    }
    hint.textContent = mode === 'add'
        ? 'Shu mashinaga biriktiriladi. Agar nom boshqa mashinada boʻlsa — avtomatik oʻtkaziladi.'
        : 'Nom «Shirin filial» kabi boʻlsa ham «Shirin» bilan bir joy hisoblanadi.';
    m.hidden = false;
    setTimeout(() => { input.focus(); input.select(); }, 30);
}

function closeCarPharmModal() {
    const m = document.getElementById('car-pharm-modal');
    if (m) m.hidden = true;
    _carPharmModalMode = null;
    _carPharmModalId = null;
}

async function submitCarPharmModal() {
    const input = document.getElementById('car-pharm-modal-name');
    const name = String((input && input.value) || '').trim();
    const car = STATE.currentCar;
    if (!name || !car) {
        if (typeof showToast === 'function') showToast('Nom kiriting', 'warn');
        return;
    }
    const aliasEl = document.getElementById('car-pharm-modal-aliases');
    const nameKey = visitKey(name);
    const seenAlias = new Set();
    const aliases = String((aliasEl && aliasEl.value) || '')
        .split(/[,;\n]+/)
        .map(s => s.trim().slice(0, 60))
        .filter(s => {
            const k = visitKey(s);
            if (!k || k === nameKey || seenAlias.has(k)) return false;
            seenAlias.add(k);
            return true;
        })
        .slice(0, 12);
    const nearby = Array.from(document.querySelectorAll('#car-pharm-modal-near input[type="checkbox"]:checked'))
        .map(i => i.value)
        .filter(Boolean);
    try {
        if (!window.VMOffice || typeof VMOffice.assignToCar !== 'function') {
            throw new Error('Ofis moduli yuklanmagan');
        }
        if (_carPharmModalMode === 'edit' && _carPharmModalId) {
            await VMOffice.renamePharm(_carPharmModalId, name, aliases, nearby);
            if (typeof showToast === 'function') showToast('Yangilandi', 'ok');
        } else {
            await VMOffice.assignToCar(name, car, null, null, null, aliases.length ? aliases : undefined, nearby);
            if (typeof showToast === 'function') showToast('"' + name + '" biriktirildi', 'ok');
        }
        closeCarPharmModal();
        renderCarPharmacyRoster(car);
    } catch (err) {
        if (typeof showToast === 'function') showToast(err.message || 'Xato', 'warn');
    }
}

function bindCarPharmacyRosterUi() {
    if (bindCarPharmacyRosterUi._done) return;
    bindCarPharmacyRosterUi._done = true;
    const addBtn = document.getElementById('car-pharm-add');
    if (addBtn) {
        addBtn.addEventListener('click', () => openCarPharmModal('add'));
    }
    const el = document.getElementById('car-pharmacy-roster');
    if (!el) return;
    el.addEventListener('click', async (e) => {
        const edit = e.target.closest('[data-ph-edit]');
        const del = e.target.closest('[data-ph-del]');
        if (edit) {
            const id = edit.getAttribute('data-ph-edit');
            const rec = (STATE.pharmacies || []).find(p => p.id === id);
            if (rec) openCarPharmModal('edit', rec);
            return;
        }
        if (del) {
            const id = del.getAttribute('data-ph-del');
            const rec = (STATE.pharmacies || []).find(p => p.id === id);
            const label = rec ? rec.name : id;
            if (!confirm('«' + label + '» ni shu mashinadan olib tashlaysizmi?')) return;
            try {
                await VMOffice.removePharm(id);
                if (typeof showToast === 'function') showToast('Oʻchirildi', 'ok');
                renderCarPharmacyRoster(STATE.currentCar);
            } catch (err) {
                if (typeof showToast === 'function') showToast(err.message || 'Xato', 'warn');
            }
        }
    });
}

// ── 9. ASOSIY UI YANGILASH ──────────────────────────────────
function refreshUI(opts) {
    const deferMap = !!(opts && opts.deferMap);
    const rawDrv = DRIVERS.find(d => d.car === STATE.currentCar);
    const driver = rawDrv
        ? (typeof resolveDriver === 'function' ? resolveDriver(rawDrv.car, rawDrv) : rawDrv)
        : null;
    const dayBag = STATE.currentDate && STATE.data[STATE.currentDate]
        ? STATE.data[STATE.currentDate]
        : null;
    let dayData = null;
    if (dayBag) {
        dayData = dayBag[STATE.currentCar] || null;
        if (!dayData && window.VMOffice && typeof VMOffice.recForPlate === 'function') {
            dayData = VMOffice.recForPlate(dayBag, STATE.currentCar);
        }
    }

    renderBanner(driver, dayData);

    renderCarPharmacyRoster(STATE.currentCar);

    if (window.VMOffice) VMOffice.renderFleetBoard();

    const runMap = (stops, points) => {
        if (deferMap) {
            requestAnimationFrame(() => {
                setTimeout(() => { refreshMap(stops, points); }, 0);
            });
        } else {
            refreshMap(stops, points);
        }
    };

    if (dayData) {
        const rec = normalizeDayRecord(dayData);
        renderKPI(rec);
        renderStats(rec);
        renderPharmacy(rec);
        renderStops(rec.stops);
        renderEval(rec.analysis.score);
        runMap(rec.stops, rec.points);
    } else {
        renderKPI(null);
        const kpiEl = document.getElementById('kpi-container');
        if (kpiEl) kpiEl.innerHTML = `
        <div class="kpi-grid">
            ${['c-blue','c-green','c-purple','c-red','c-orange','c-teal'].map(c => `
            <div class="kpi-card ${c}">
                <div class="kpi-title">&nbsp;</div>
                <div class="kpi-value">—</div>
                <div class="kpi-unit">—</div>
            </div>`).join('')}
        </div>`;

        const pharmEl = document.getElementById('pharmacy-analysis');
        if (pharmEl) pharmEl.innerHTML = `<div class="empty-state">
            <div class="empty-title">Ma'lumot yuklanmagan</div>
            <div class="empty-desc">Excel yoki GPS orqali kunlik ma'lumotni yuklang.</div></div>`;

        const stbEl = document.getElementById('stops-table-body');
        if (stbEl) stbEl.innerHTML = `<tr><td colspan="7">
            <div class="empty-state">
            <div class="empty-title">To'xtashlar yo'q</div>
            <div class="empty-desc">Ma'lumot yuklangandan so'ng ro'yxat chiqadi.</div></div></td></tr>`;

        const cntEl = document.getElementById('stops-count');
        if (cntEl) cntEl.textContent = '0 ta';

        const finEl = document.getElementById('eval-final-score');
        if (finEl) finEl.textContent = '—';
        const sumEl = document.getElementById('eval-summary');
        if (sumEl) { sumEl.className = 'eval-summary-box ok'; sumEl.textContent = 'Ma\'lumot yuklanmagan.'; }

        runMap(null);
    }
    renderSidebarStats();
}

function renderSidebarStats() {
    const card = document.getElementById('sidebar-stats-card');
    const el = document.getElementById('sidebar-stats');
    if (!card || !el) return;
    const dateVal = STATE.currentDate;
    if (!dateVal || !DRIVERS.length) {
        card.style.display = 'none';
        return;
    }
    const day = STATE.data[dateVal] || {};
    const loaded = Object.keys(day).length;
    const totalKm = Object.values(day).reduce((s, r) => s + ((r.stats && r.stats.probeg) || 0), 0);
    card.style.display = '';
    el.innerHTML = `
        <div class="ss-row"><span>Yuklangan</span><b>${loaded} / ${DRIVERS.length}</b></div>
        <div class="ss-row"><span>Jami masofa</span><b>${typeof fmtKm === 'function' ? fmtKm(totalKm, 'km') : totalKm.toFixed(2)}</b></div>
        <div class="ss-row"><span>Sana</span><b>${dateVal}</b></div>
        <div class="ss-row"><span>Saqlangan kun</span><b>${STATE.history.length} ta</b></div>`;
}

// ── 9.1. BANNER ─────────────────────────────────────────────
function renderBanner(driver, data) {
    const nameEl  = document.getElementById('db-name');
    const carEl   = document.getElementById('db-car');
    const metaEl  = document.getElementById('db-meta');
    const scoreEl = document.getElementById('db-score-num');
    const avaEl   = document.getElementById('db-avatar');

    const driverName = driver ? driver.fullName : 'Haydovchi tanlanmagan';
    const carNum     = driver ? driver.car : '— — —';
    const routes     = driver ? (driver.routes || '—') : '—';
    const dateFmt    = STATE.currentDate
        ? (() => { const d = new Date(STATE.currentDate+'T00:00:00'); return `${d.getDate()} ${UZ_MONTHS[d.getMonth()]} ${d.getFullYear()}`; })()
        : '—';

    if (nameEl) {
        // Faqat text node yangilaymiz
        const firstText = nameEl.childNodes[0];
        if (firstText && firstText.nodeType === 3) firstText.nodeValue = driverName + ' ';
        else nameEl.insertBefore(document.createTextNode(driverName + ' '), nameEl.firstChild);
    }
    const modelKey = driver && typeof fleetModelOf === 'function' ? fleetModelOf(driver.car) : '';
    const modelInfo = modelKey && window.FLEET_MODELS ? window.FLEET_MODELS[modelKey] : null;
    const modelHtml = modelInfo ? `<span class="db-model">${modelInfo.t}</span>` : '';
    if (carEl)  carEl.textContent  = carNum;
    if (metaEl) metaEl.innerHTML   = `${modelHtml}<strong>Yo'nalish:</strong> ${routes} &nbsp;|&nbsp; <strong>Sana:</strong> ${dateFmt}`;
    if (avaEl) {
        const initials = driver ? String(driver.shortName).slice(0, 2).toUpperCase() : '—';
        const photo = driver && typeof fleetPhotoHtml === 'function' ? fleetPhotoHtml(driver.car, 'db-photo') : '';
        avaEl.classList.toggle('has-photo', !!photo);
        avaEl.classList.remove('cls-car', 'cls-mini', 'cls-van', 'cls-truck');
        if (photo && modelInfo) avaEl.classList.add('cls-' + modelInfo.cls);
        avaEl.style.setProperty('--vc', (driver && driver.color) || '#1a5fb4');
        if (photo) avaEl.innerHTML = photo;
        else avaEl.textContent = initials;
        avaEl.style.background = '';
        const banner = document.getElementById('driver-banner');
        if (banner) banner.style.borderLeftColor = driver ? driver.color : '#0b1f3a';
    }

    if (scoreEl) {
        const box = document.getElementById('db-score-box') || document.querySelector('.db-score');
        if (box) {
            box.classList.remove('is-good', 'is-mid', 'is-bad');
            box.style.background = '';
        }
        scoreEl.style.color = '';
        if (data && data.analysis) {
            const sc = normalizeScore(data.analysis.score);
            if (sc) {
                const s = sc.final;
                scoreEl.textContent = s.toFixed(1);
                if (box) {
                    if (s >= 8) box.classList.add('is-good');
                    else if (s >= 5) box.classList.add('is-mid');
                    else box.classList.add('is-bad');
                }
            } else {
                scoreEl.textContent = '—';
            }
        } else {
            scoreEl.textContent = '—';
        }
    }
}

// ── 9.2. KPI KARTALAR ───────────────────────────────────────
function renderKPI(data) {
    const el = document.getElementById('kpi-container');
    if (!el || !data) return;
    const rec = normalizeDayRecord(data) || data;
    const s = rec.stats || {};
    const a = rec.analysis || {};
    const fuelTxt = [
        s.gas    > 0 ? fmtFuel(s.gas, 'm³') : '',
        s.benzin > 0 ? fmtFuel(s.benzin, 'L')  : ''
    ].filter(Boolean).join(' + ') || '—';

    el.innerHTML = `
    <div class="kpi-grid">
        <div class="kpi-card c-blue">
            <div class="kpi-title">Yurilgan masofa</div>
            <div class="kpi-value">${fmtKm(s.probeg)}</div>
            <div class="kpi-unit">км</div>
        </div>
        <div class="kpi-card c-green">
            <div class="kpi-title">O'z dorixonalari</div>
            <div class="kpi-value">${a.ownVisited || 0}<span style="font-size:13px;font-weight:500;color:#8aa0b8">/${a.totalOwn || 0}</span></div>
            <div class="kpi-unit">Tashrif qilingan</div>
        </div>
        <div class="kpi-card c-purple">
            <div class="kpi-title">Boshqa yo'nalish</div>
            <div class="kpi-value">${a.otherDirection || 0}</div>
            <div class="kpi-unit">To'xtash</div>
        </div>
        <div class="kpi-card c-red">
            <div class="kpi-title">Muammoli</div>
            <div class="kpi-value">${a.problemStops || 0}</div>
            <div class="kpi-unit">To'xtash</div>
        </div>
        <div class="kpi-card c-orange">
            <div class="kpi-title">Maks. tezlik</div>
            <div class="kpi-value">${fmtSpd(s.maxSpeed)}</div>
            <div class="kpi-unit">км/soat</div>
        </div>
        <div class="kpi-card c-teal">
            <div class="kpi-title">Yoqilg'i</div>
            <div class="kpi-value" style="font-size:${fuelTxt.length > 10 ? '14' : '20'}px">${fuelTxt}</div>
            <div class="kpi-unit">Gaz + Benzin</div>
        </div>
    </div>`;
}

// ── 9.3. STATISTIKA ─────────────────────────────────────────
function renderStats(data) {
    const rec = normalizeDayRecord(data);
    if (!rec) return;
    const s = rec.stats || {}, a = rec.analysis || {};
    const fuelTxt = [
        s.gas    > 0 ? fmtFuel(s.gas, 'm³ gaz') : '',
        s.benzin > 0 ? fmtFuel(s.benzin, 'L benzin') : ''
    ].filter(Boolean).join(' + ') || '—';

    const avgSpd = s.avgSpeed ? fmtSpd(s.avgSpeed, 'km/s') : '—';

    const set = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    set('stat-probeg',   s.probeg ? fmtKm(s.probeg, 'км') : '—');
    set('stat-worktime', s.motoChas !== '—' ? s.motoChas : '—');
    set('stat-avgspeed', avgSpd);
    set('stat-motochas', s.motoChas !== '—' ? s.motoChas : '—');
    set('stat-trips',    s.poezdok ? s.poezdok + ' ta' : '—');
    set('stat-stops',    s.stoyanok ? s.stoyanok + ' ta' : '—');
    set('stat-fuel',     fuelTxt);
    set('stat-stoptime', s.totalStop !== '—' ? s.totalStop : '—');
}

function escAttr(s) {
    return String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function reviewBtnHtml(idx, rev) {
    const cur = rev && rev.status;
    const note = rev && rev.note ? String(rev.note) : '';
    const noteHtml = note
        ? `<div class="rev-note" title="${escAttr(note)}">${escAttr(uiTxt(note))}</div>`
        : '';
    return `<span class="rev-btns">
        <button type="button" class="rev-btn${cur === 'allowed' ? ' on-ok' : ''}" data-rev="allowed" data-i="${idx}">Ruxsat</button>
        <button type="button" class="rev-btn${cur === 'violation' ? ' on-bad' : ''}" data-rev="violation" data-i="${idx}">Qoidabuzarlik</button>
        ${cur ? `<button type="button" class="rev-btn" data-rev="" data-i="${idx}">Bekor</button>` : ''}
    </span>${noteHtml}`;
}

/** Admin ruxsat / qoidabuzarlik oynasi — dorixona + izoh */
function openReviewDialog(opts) {
    opts = opts || {};
    const mode = opts.mode === 'violation' ? 'violation' : 'allowed';
    const st = opts.stop || {};
    const names = Array.isArray(opts.names) ? opts.names : [];
    let selected = opts.preselect != null ? String(opts.preselect) : '';
    if (selected && names.length && !names.some(n => String(n) === selected)) {
        selected = '';
    }

    return new Promise((resolve) => {
        const old = document.getElementById('vm-ph-pick-modal');
        if (old) old.remove();

        const bg = document.createElement('div');
        bg.id = 'vm-ph-pick-modal';
        bg.className = 'modal-bg open vm-review-modal';
        bg.style.zIndex = '900';

        const place = uiTxt(st.place || 'Nomaʼlum joy');
        const when = [st.inTime, st.outTime].filter(Boolean).join(' → ') || '—';
        const dur = st.duration || (st.durSec ? Math.round(st.durSec / 60) + ' daq' : '—');
        const coords = (st.lat != null && st.lng != null)
            ? (Number(st.lat).toFixed(5) + ', ' + Number(st.lng).toFixed(5))
            : '';

        const isAllow = mode === 'allowed';
        const title = isAllow ? 'Ruxsat berish' : 'Qoidabuzarlik belgilash';
        const sub = isAllow
            ? 'Toʻxtashni tasdiqlang: dorixona tanlang va vaziyat haqida izoh yozing.'
            : 'Bu toʻxtashni qoidabuzarlik deb belgilang va sababini yozing.';
        const confirmLabel = isAllow ? 'Ruxsat berish' : 'Qoidabuzarlik qilish';

        const phBlock = isAllow ? `
          <div class="vmr-section">
            <div class="vmr-label">Dorixona <span class="vmr-opt">(geozona oʻrganish uchun)</span></div>
            <input type="search" class="vmr-search" id="vmr-search" placeholder="Qidiruv: nom yozing…" autocomplete="off">
            <div class="vmr-list" id="vmr-list" role="listbox" aria-label="Dorixonalar"></div>
            <label class="vmr-skip">
              <input type="radio" name="vmr-ph" value="" id="vmr-ph-none">
              <span><b>Nomsiz ruxsat</b> — geozona oʻrganilmaydi, faqat jarima olinadi</span>
            </label>
          </div>` : '';

        bg.innerHTML = `
          <div class="modal-card vmr-card" role="dialog" aria-modal="true" aria-labelledby="vmr-title">
            <div class="vmr-head">
              <div>
                <div class="vmr-kicker">${isAllow ? 'ADMIN TASDIQ' : 'ADMIN OGOHLANTIRISH'}</div>
                <h3 id="vmr-title">${title}</h3>
                <p class="vmr-sub">${sub}</p>
              </div>
              <button type="button" class="vmr-x" id="vmr-cancel" aria-label="Yopish">×</button>
            </div>
            <div class="vmr-ctx">
              <div class="vmr-ctx-row"><span>Joy</span><b>${escAttr(place)}</b></div>
              <div class="vmr-ctx-row"><span>Vaqt</span><b>${escAttr(when)}</b></div>
              <div class="vmr-ctx-row"><span>Davomiylik</span><b>${escAttr(dur)}</b></div>
              ${coords ? `<div class="vmr-ctx-row"><span>Koordinata</span><b class="mono">${escAttr(coords)}</b></div>` : ''}
            </div>
            ${phBlock}
            <div class="vmr-section">
              <div class="vmr-label">Admin izohi <span class="vmr-req">*</span></div>
              <textarea id="vmr-note" class="vmr-note" rows="3" maxlength="400"
                placeholder="${isAllow
                    ? 'Masalan: buyurtma topshirildi, mijoz kutdi, yoʻl taʼmiri…'
                    : 'Masalan: ruxsatsiz uzoq toʻxtash, shaxsiy ish…'}"></textarea>
              <div class="vmr-hint" id="vmr-hint">Kamida 5 belgi yozing — keyin kim ruxsat bergani aniq boʻladi.</div>
            </div>
            <div class="vmr-actions">
              <button type="button" class="btn btn-light" id="vmr-cancel-2">Bekor</button>
              <button type="button" class="btn ${isAllow ? 'btn-ok' : 'btn-ink'}" id="vmr-confirm">${confirmLabel}</button>
            </div>
          </div>`;

        document.body.appendChild(bg);

        const listEl = bg.querySelector('#vmr-list');
        const searchEl = bg.querySelector('#vmr-search');
        const noteEl = bg.querySelector('#vmr-note');
        const hintEl = bg.querySelector('#vmr-hint');
        const noneEl = bg.querySelector('#vmr-ph-none');

        const fold = (s) => (typeof uzSearchFold === 'function'
            ? uzSearchFold(s)
            : String(s || '').toLowerCase().replace(/ё/g, 'е'));

        function renderList(q) {
            if (!listEl) return;
            const filtered = names.filter(n => {
                if (!q) return true;
                if (typeof uzSearchMatch === 'function') return uzSearchMatch(n, q);
                return fold(n).includes(fold(q));
            });
            if (!filtered.length) {
                listEl.innerHTML = '<div class="vmr-empty">Mos dorixona topilmadi</div>';
                return;
            }
            listEl.innerHTML = filtered.map((n, i) => {
                const on = selected && String(n) === selected ? ' on' : '';
                return `<button type="button" class="vmr-item${on}" data-ph="${escAttr(n)}" role="option">
                  <span class="vmr-num">${i + 1}</span>
                  <span class="vmr-name">${escAttr(uiTxt(n))}</span>
                </button>`;
            }).join('');
            listEl.querySelectorAll('[data-ph]').forEach(btn => {
                btn.addEventListener('click', () => {
                    selected = btn.getAttribute('data-ph') || '';
                    if (noneEl) noneEl.checked = false;
                    renderList(searchEl ? searchEl.value : '');
                });
            });
        }

        if (isAllow) {
            if (!selected) {
                if (noneEl) noneEl.checked = true;
            }
            renderList('');
            if (searchEl) {
                searchEl.addEventListener('input', () => renderList(searchEl.value));
            }
            if (noneEl) {
                noneEl.addEventListener('change', () => {
                    if (noneEl.checked) {
                        selected = '';
                        renderList(searchEl ? searchEl.value : '');
                    }
                });
            }
        }

        const done = (val) => {
            try { bg.remove(); } catch (e) {}
            resolve(val);
        };
        const cancel = () => done(null);

        bg.addEventListener('click', (e) => { if (e.target === bg) cancel(); });
        bg.querySelector('#vmr-cancel')?.addEventListener('click', cancel);
        bg.querySelector('#vmr-cancel-2')?.addEventListener('click', cancel);

        bg.querySelector('#vmr-confirm')?.addEventListener('click', () => {
            const note = String(noteEl && noteEl.value || '').trim();
            if (note.length < 5) {
                if (hintEl) {
                    hintEl.textContent = 'Izoh majburiy — kamida 5 belgi yozing.';
                    hintEl.classList.add('bad');
                }
                if (noteEl) noteEl.focus();
                return;
            }
            let phName = selected;
            if (isAllow && noneEl && noneEl.checked) phName = '';
            if (isAllow && !phName && !(noneEl && noneEl.checked) && names.length) {
                if (hintEl) {
                    hintEl.textContent = 'Dorixona tanlang yoki «Nomsiz ruxsat»ni belgilang.';
                    hintEl.classList.add('bad');
                }
                return;
            }
            done({ phName: isAllow ? phName : '', note });
        });

        setTimeout(() => { if (noteEl) noteEl.focus(); }, 40);
    });
}

function bindReviewClicks(root) {
    if (!root || root.dataset.revBound === '1') return;
    root.dataset.revBound = '1';
    root.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-rev]');
        if (!btn || !window.VMOffice) return;
        if (btn.disabled) return;
        const i = Number(btn.getAttribute('data-i'));
        const status = btn.getAttribute('data-rev') || '';
        const bag = STATE.data[STATE.currentDate];
        let rec = bag && bag[STATE.currentCar];
        if (!rec && bag && VMOffice.recForPlate) rec = VMOffice.recForPlate(bag, STATE.currentCar);
        const st = rec && prepareStopsList(rec.stops || [])[i];
        if (!st) return;

        if (status === 'allowed' || status === 'violation') {
            const names = status === 'allowed' ? VMOffice.ownNames(STATE.currentCar) : [];
            const decision = await openReviewDialog({
                mode: status,
                stop: st,
                names,
                preselect: st.phName || ''
            });
            if (decision == null) return;
            const phName = decision.phName || '';
            const note = decision.note || '';
            if (status === 'allowed' && !phName) {
                showToast('Nomsiz ruxsat — geozona oʻrganilmaydi', 'warn');
            }
            btn.disabled = true;
            try {
                await VMOffice.setReview(STATE.currentDate, STATE.currentCar, st, status, phName, note);
            } finally {
                btn.disabled = false;
            }
            return;
        }

        btn.disabled = true;
        try {
            await VMOffice.setReview(STATE.currentDate, STATE.currentCar, st, status);
        } finally {
            btn.disabled = false;
        }
    });
}

// ── 9.4. DORIXONA TAHLILI ───────────────────────────────────
function renderPharmacy(data) {
    const el = document.getElementById('pharmacy-analysis');
    if (!el) return;
    const rec = normalizeDayRecord(data);
    if (!rec) return;
    const a = rec.analysis || {};
    const dateVal = rec.date || STATE.currentDate;
    const car = rec.car || STATE.currentCar;
    const ownKeysUi = new Set((ownPharmacyList(car) || []).map(visitKey).filter(Boolean));
    const ownStops = rec.stops.filter(s =>
        s.matchType === 'own' || ownKeysUi.has(visitKey(s.phName || s.place || '')));
    const otherStops = rec.stops.filter(s =>
        s.matchType === 'other' && !ownKeysUi.has(visitKey(s.phName || s.place || '')));
    const pct = a.totalOwn > 0 ? Math.round((a.ownVisited / a.totalOwn) * 1000) / 10 : null;

    let html = '<div class="analysis-body">';

    html += `<div class="plan-box">
        <div class="plan-k">Reja / fakt</div>
        <div class="plan-v">${a.ownVisited} / ${a.totalOwn}${pct != null ? ' · ' + fmtDec(pct, 1) + '%' : ''}</div>
        <div class="plan-s">${a.totalOwn
            ? (a.missedList && a.missedList.length ? (a.missedList.length + ' ta o\'tkazib yuborilgan') : 'Reja bajarildi')
            : 'Bu haydovchiga dorixona belgilanmagan. Boshqaruvda qo\'shing.'}</div>
    </div>`;

    if (a.missedList && a.missedList.length > 0) {
        html += `<div class="ph-block">
            <div class="ph-h warn">O'tkazib yuborilgan · ${a.missedList.length}</div>
            <div class="ph-list">
            ${a.missedList.map(ph => `<div class="ph-row"><span class="nm">${uiTxt(ph)}</span></div>`).join('')}
            </div></div>`;
    } else if (a.ownPharms && a.ownPharms.length > 0) {
        html += `<div class="ph-note ok">Barcha ${a.ownPharms.length} ta belgilangan dorixonaga tashrif qilindi.</div>`;
    }

    if (ownStops.length > 0) {
        const stopPhNames = s => (Array.isArray(s.coVisits) && s.coVisits.length)
            ? s.coVisits
            : [s.phName || s.place || ''];
        const uniqueOwn = new Set(ownStops.flatMap(s => stopPhNames(s).map(visitKey)).filter(Boolean));
        const uniqN = uniqueOwn.size || a.ownVisited || 0;
        const stopN = ownStops.length;
        html += `<div class="ph-block">
            <div class="ph-h ok">Borilgan · ${uniqN} dorixona${stopN !== uniqN ? ` (${stopN} to‘xtash)` : ''}</div>
            <div class="ph-list">
            ${ownStops.map(s => `
            <div class="ph-row">
                <span class="nm">${stopPhNames(s).map(uiTxt).join(' + ')}</span>
                <span class="tm">${s.inTime || ''}</span>
                <span class="tm">${s.duration || ''}</span>
            </div>`).join('')}
            </div></div>`;
    }

    if (otherStops.length > 0) {
        html += `<div class="ph-block">
            <div class="ph-h warn">Boshqa yo'nalish · ${otherStops.length}</div>
            <div class="ph-list">
            ${otherStops.map(s => `
            <div class="ph-row">
                <span class="nm">${uiTxt(s.phName || s.place)}</span>
                <span class="tm">Egasi: ${(s.owners || []).join(', ')}</span>
            </div>`).join('')}
            </div></div>`;
    }

    const problemIdx = [];
    const allowedIdx = [];
    data.stops.forEach((s, i) => {
        const rev = window.VMOffice ? VMOffice.reviewOf(dateVal, car, s) : null;
        if (rev && rev.status === 'allowed') allowedIdx.push(i);
        else if (stopIsProblem(s, car, dateVal)) problemIdx.push(i);
    });

    if (problemIdx.length > 0) {
        html += `<div class="ph-block">
            <div class="ph-h bad">Muammoli · ${problemIdx.length}</div>
            <div class="ph-list">
            ${problemIdx.map(i => {
                const s = data.stops[i];
                const rev = window.VMOffice ? VMOffice.reviewOf(dateVal, car, s) : null;
                return `<div class="ph-row ph-rev">
                <span class="nm">${uiTxt(s.place)}</span>
                <span class="tm">${s.duration || ''}</span>
                ${reviewBtnHtml(i, rev)}
            </div>`;
            }).join('')}
            </div></div>`;
    }

    if (allowedIdx.length > 0) {
        html += `<div class="ph-block">
            <div class="ph-h ok">Ruxsat etilgan · ${allowedIdx.length}</div>
            <div class="ph-list">
            ${allowedIdx.map(i => {
                const s = data.stops[i];
                const rev = window.VMOffice ? VMOffice.reviewOf(dateVal, car, s) : null;
                const phLab = (rev && rev.phName) ? uiTxt(rev.phName) : '';
                return `<div class="ph-row ph-rev">
                <span class="nm">${uiTxt(s.place)}${phLab ? ` <small class="rev-ph">→ ${phLab}</small>` : ''}</span>
                <span class="tm">${s.duration || ''}</span>
                ${reviewBtnHtml(i, rev)}
            </div>`;
            }).join('')}
            </div></div>`;
    }

    if (!a.missedList?.length && !ownStops.length && !otherStops.length && !problemIdx.length && !allowedIdx.length) {
        html += '<div class="empty-state"><div class="empty-title">To\'xtash topilmadi</div></div>';
    }

    html += '</div>';
    el.innerHTML = html;
    bindReviewClicks(el);
}

// ── 9.5. TO'XTASHLAR JADVALI ────────────────────────────────
function renderStops(stops) {
    const tbody = document.getElementById('stops-table-body');
    const cntEl = document.getElementById('stops-count');
    if (!tbody) return;
    stops = prepareStopsList(stops);
    if (cntEl) cntEl.textContent = (stops ? stops.length : 0) + ' ta';
    if (!stops || !stops.length) {
        tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:30px;color:#8aa0b8;">To\'xtashlar topilmadi</td></tr>';
        return;
    }

    // Xarita bilan bir xil: ofis = O, marshrut = 1,2,3… (0 yo'q)
    const dayRec = STATE.currentDate && STATE.data[STATE.currentDate]
        ? STATE.data[STATE.currentDate][STATE.currentCar]
        : null;
    const track = normalizeTrackPoints(dayRec && dayRec.points);
    const numbering = typeof buildStopNumbering === 'function'
        ? buildStopNumbering(stops, track)
        : null;

    const dateVal = STATE.currentDate;
    const car = STATE.currentCar;
    let html = '';
    stops.forEach((st, i) => {
        // isOffice ni qayta aniqlash (lotin OFIS ham)
        if (!st.isOffice && isOffice(st.place)) st.isOffice = true;

        const rev = window.VMOffice ? VMOffice.reviewOf(dateVal, car, st) : null;
        let rowCls = '', badge = '';
        if (rev && rev.status === 'allowed') {
            rowCls = 'row-own';
            badge = '<span class="badge b-own">Ruxsat</span>';
        } else if (rev && rev.status === 'violation') {
            rowCls = 'row-problem';
            badge = '<span class="badge b-problem">Qoidabuzarlik</span>';
        } else if (st.isOffice || isOffice(st.place)) {
            rowCls = 'row-office';
            badge = '<span class="badge b-office">Ofis</span>';
        } else if (st.isOutside) {
            rowCls = 'row-outside';
            badge = '<span class="badge b-outside">Shahar tashqarisi</span>';
        } else if (stopIsProblem(st, car, dateVal)) {
            rowCls = 'row-problem';
            badge = '<span class="badge b-problem">Muammo</span>';
        } else if (st.matchType === 'own') {
            rowCls = 'row-own';
            badge = '<span class="badge b-own">Dorixona</span>';
        } else if (st.matchType === 'other') {
            rowCls = 'row-other';
            badge = '<span class="badge b-other-dir">Boshqa</span>';
        } else {
            badge = '<span class="badge">—</span>';
        }

        let showNum = typeof stopDisplayNum === 'function'
            ? stopDisplayNum(st, numbering)
            : (Number(st.num) > 0 ? st.num : (i + 1));
        // Qat'iy: ofis qatorida hech qachon 0/O
        if (st.isOffice || isOffice(st.place) || showNum === 0 || showNum === '0' || showNum === 'O') {
            showNum = typeof OFFICE_PIN !== 'undefined' ? OFFICE_PIN : 'Of';
        }

        const hasCoord = Number.isFinite(Number(st.lat)) && Number.isFinite(Number(st.lng)) && Number(st.lat) !== 0;
        const canReview = true;
        html += `
        <tr class="${rowCls}"${hasCoord ? ` data-lat="${Number(st.lat)}" data-lng="${Number(st.lng)}" style="cursor:pointer" title="Xaritada ko'rish"` : ''}>
            <td class="font-mono text-muted">${showNum}</td>
            <td><strong>${uiTxt(st.place)}</strong>
                ${st.phName && st.phName !== st.place ? `<br><small class="text-muted">${uiTxt(st.phName)}</small>` : ''}
                ${st.gas > 0 ? `<br><small class="text-muted">${fmtFuel(st.gas, 'm³ gaz')}</small>` : ''}
                ${st.benzin > 0 ? `<br><small class="text-muted">${fmtFuel(st.benzin, 'L benzin')}</small>` : ''}
            </td>
            <td class="font-mono">${st.inTime || '—'}</td>
            <td class="font-mono">${st.outTime || '—'}</td>
            <td class="font-mono text-muted">${st.duration || '—'}</td>
            <td>${badge}</td>
            <td>${canReview ? reviewBtnHtml(i, rev) : '—'}</td>
        </tr>`;
    });
    tbody.innerHTML = html;
    bindReviewClicks(tbody);
    if (!tbody._vmMapFocusBound) {
        tbody._vmMapFocusBound = true;
        tbody.addEventListener('click', (ev) => {
            if (ev.target.closest('button, a, input, select')) return;
            const tr = ev.target.closest('tr[data-lat][data-lng]');
            if (!tr || !STATE.map) return;
            const lat = Number(tr.getAttribute('data-lat'));
            const lng = Number(tr.getAttribute('data-lng'));
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
            document.getElementById('leaflet-map')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            STATE.map.setView([lat, lng], Math.max(STATE.map.getZoom(), 16), { animate: true });
            (STATE.mapMarkers || []).some((m) => {
                if (m && typeof m.getLatLng === 'function') {
                    const ll = m.getLatLng();
                    if (Math.abs(ll.lat - lat) < 0.0004 && Math.abs(ll.lng - lng) < 0.0004) {
                        try { m.openPopup(); } catch (_) {}
                        return true;
                    }
                }
                return false;
            });
        });
    }
}

// ── 9.6. BAHOLASH ───────────────────────────────────────────
function renderEval(score) {
    const sc = normalizeScore(score);
    if (!sc) return;
    const f = sc.final;

    const setEl = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    setEl('eval-final-score', f.toFixed(1));

    // Eval blocks
    const baseEl = document.getElementById('eval-base-score');
    const dedEl  = document.getElementById('eval-deductions');
    const bonEl  = document.getElementById('eval-bonuses');

    if (baseEl) baseEl.innerHTML = `<div class="eval-block-title">Hisoblash</div>
        <ul>${sc.breakdown.map(x => `<li>${x}</li>`).join('')}</ul>`;

    const deducts = sc.breakdown.filter(x => x.startsWith('-'));
    if (dedEl) dedEl.innerHTML = `<div class="eval-block-title">Jarima</div>
        <ul>${deducts.length ? deducts.map(x => `<li>${x}</li>`).join('') : '<li>Jarima yo\'q</li>'}</ul>`;

    const bonuses = sc.breakdown.filter(x => x.startsWith('+'));
    if (bonEl) bonEl.innerHTML = `<div class="eval-block-title">Bonus</div>
        <ul>${bonuses.length ? bonuses.map(x => `<li>${x}</li>`).join('') : '<li>Bonus yo\'q</li>'}</ul>`;

    const scoreBox = document.querySelector('.eval-score-box');
    if (scoreBox) {
        scoreBox.classList.remove('is-good', 'is-mid', 'is-bad');
        scoreBox.style.background = '';
        const numEl = document.getElementById('eval-final-score');
        if (numEl) {
            numEl.style.color = '';
            if (f >= 8) scoreBox.classList.add('is-good');
            else if (f >= 5) scoreBox.classList.add('is-mid');
            else scoreBox.classList.add('is-bad');
        }
    }

    const recEl = document.getElementById('eval-recommendations');
    if (recEl) recEl.innerHTML = sc.recommendations.map(r => `<li>${r.replace(/[✅🏆⚠️❌]/g,'').trim()}</li>`).join('');

    const sumEl = document.getElementById('eval-summary');
    if (sumEl) {
        const cls = f >= 8 ? 'good' : f >= 5 ? 'ok' : 'bad';
        sumEl.className = 'eval-summary-box ' + cls;
        sumEl.innerHTML = `<strong>Kunlik ball ${f.toFixed(1)} / 10 · ${sc.grade}</strong>`;
    }
}

// ── 10. TOAST XABARLARI ─────────────────────────────────────
function showToast(msg, type = 'info') {
    const accents = { info:'#1a5fb4', success:'#1a5fb4', warn:'#0b1f3a', error:'#0b1f3a' };
    const t = document.createElement('div');
    t.className = 'toast-msg';
    t.style.borderLeftColor = accents[type] || accents.info;
    t.textContent = String(msg).replace(/[📂📡✅❌⚠️🔄🖨️⚙️🔌🏆]/g, '').replace(/\s+/g, ' ').trim();
    document.body.appendChild(t);
    setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .25s'; setTimeout(() => t.remove(), 250); }, 4000);
}

function setGpsUi(state, detail) {
    const chip = document.getElementById('gps-status-chip');
    const btn  = document.getElementById('btn-gps-sync-2');
    const tbPill = document.getElementById('tb-gps-pill');
    const tbText = document.getElementById('tb-gps-text');
    if (chip) {
        if (state === 'on') {
            chip.textContent = detail || 'Ulangan';
            chip.className = 'chip chip-green';
        } else if (state === 'sync') {
            chip.textContent = detail || 'Yuklanmoqda';
            chip.className = 'chip chip-blue';
        } else if (state === 'partial') {
            chip.textContent = detail || 'Qisman';
            chip.className = 'chip chip-orange';
        } else {
            chip.textContent = 'Ulanmagan';
            chip.className = 'chip chip-gray';
        }
    }
    if (tbPill) {
        tbPill.classList.remove('is-on', 'is-sync', 'is-partial', 'is-off');
        tbPill.classList.add('is-' + (state || 'off'));
    }
    if (tbText) {
        tbText.textContent = state === 'on'
            ? ('GPS · ' + (detail || 'Tayyor'))
            : state === 'sync'
                ? (detail || 'Yuklanmoqda…')
                : state === 'partial'
                    ? ('GPS · ' + (detail || 'Qisman'))
                    : 'GPS ulanmagan';
    }
    if (btn) btn.textContent = state === 'off' ? 'Ulanish' : 'Yangilash';
}

function hasGpsConfig() {
    const c = STATE.gpsConfig;
    if (!c) return false;
    if (c.serverConfigured || c.hasToken || c.hasPassword) return true;
    return !!((c.token && String(c.token).trim()) || (c.password && String(c.password).trim()));
}

const GPS_POLL_MS = 30 * 1000;          // holat ~30 soniya
const GPS_POLL_FAST_MS = 8 * 1000;      // bo'sh/qisman — tezroq
const GPS_NUDGE_MIN_MS = 60 * 1000;     // jim avto-tortish (~1 daqiqa)
const GPS_STALE_FORCE_MS = 3 * 60 * 1000; // 3 daqiqadan eski — majburiy

function stopGpsAutoSync() {
    if (STATE.gpsAutoTimer) clearInterval(STATE.gpsAutoTimer);
    STATE.gpsAutoTimer = null;
}

function gpsModalOpen() {
    const m = document.getElementById('modal-gps');
    return !!(m && m.classList.contains('open'));
}

/** Modalni DARHOL ochadi — API kutmasdan (tugma sekinligi shundan edi). */
function openGpsModal() {
    const modal = document.getElementById('modal-gps');
    if (!modal) return;

    const host = document.getElementById('gps-host');
    const user = document.getElementById('gps-user');
    const tok  = document.getElementById('gps-token');
    const dt   = document.getElementById('gps-date');
    const pass = document.getElementById('gps-password');
    const cfg0 = STATE.gpsConfig || {};

    if (host) host.value = cfg0.host || 'http://bms1.gpsavto.uz';
    if (user) user.value = cfg0.user || '';
    if (tok) {
        tok.value = '';
        tok.placeholder = cfg0.hasToken ? 'Saqlangan — o‘zgartirmasangiz qoladi' : 'Wialon token';
    }
    if (pass) {
        pass.value = '';
        pass.placeholder = cfg0.hasPassword ? 'Saqlangan — o‘zgartirmasangiz qoladi' : '••••••••';
    }
    if (dt) dt.value = STATE.currentDate || dateStr(new Date());

    const prog = document.getElementById('sync-progress');
    if (prog) prog.style.display = 'none';
    const det = document.getElementById('sync-details');
    if (det) det.innerHTML = '';
    const st = document.getElementById('sync-status');
    if (st) st.textContent = '';

    modal.classList.add('open');
    if (typeof vmInitPasswordEyes === 'function') vmInitPasswordEyes(modal);

    // Sozlamani fonda yangilash — modal allaqachon ochiq
    vmApi('/api/office/gps/config').then((pub) => {
        if (!pub || !modal.classList.contains('open')) return;
        const cfg = Object.assign({}, gpsConfigSafe(STATE.gpsConfig || {}), {
            host: pub.host || cfg0.host || '',
            user: pub.user || cfg0.user || '',
            hasToken: !!pub.hasToken,
            hasPassword: !!pub.hasPassword,
            serverConfigured: !!pub.configured
        });
        STATE.gpsConfig = cfg;
        // saveAll yo'q — modal ochilganda localStorage bloklamaslik
        if (host) host.value = cfg.host || 'http://bms1.gpsavto.uz';
        if (user) user.value = cfg.user || '';
        if (tok) tok.placeholder = cfg.hasToken ? 'Saqlangan — o‘zgartirmasangiz qoladi' : 'Wialon token';
        if (pass) pass.placeholder = cfg.hasPassword ? 'Saqlangan — o‘zgartirmasangiz qoladi' : '••••••••';
    }).catch(() => {});
}
window.openGpsModal = openGpsModal;

async function nudgeServerGpsSync(status) {
    const st = status || {};
    if (st.running || STATE.gpsSyncBusy || STATE.gpsNudgeBusy) return;
    if (gpsModalOpen() || document.hidden) return;
    if (!(hasGpsConfig() || st.configured || st.serverConfigured)) return;

    const fetched = Number(st.fetched || st.cars || 0) || 0;
    const total = Number(st.total || 0) || 0;
    const today = dateStr(new Date());
    const todayCars = STATE.data[today] ? Object.keys(STATE.data[today]).length : 0;
    const needToday = todayCars === 0;
    const incomplete = (total > 0 && fetched < total) || needToday;
    const ts = st.lastSync ? (parseServerTime(st.lastSync)?.getTime() || 0) : 0;
    const ageMs = ts ? (Date.now() - ts) : 1e12;
    const stale = ageMs >= GPS_NUDGE_MIN_MS;
    const veryStale = ageMs >= GPS_STALE_FORCE_MS || needToday;
    // Bugun bo'sh — birinchi ochilishda sync yaqin bo'lsa ham uyg'otamiz
    if (!incomplete && !stale) return;
    if (needToday && !STATE._gpsBootNudgeDone) {
        // boot nudge: cooldownni o'tkazib yuboramiz
    }

    const now = Date.now();
    const sinceNudge = STATE.gpsLastNudgeAt ? (now - STATE.gpsLastNudgeAt) : 1e12;
    const cooldown = veryStale ? 20 * 1000 : GPS_NUDGE_MIN_MS;
    const skipCooldown = needToday && !STATE._gpsBootNudgeDone;
    if (!skipCooldown && sinceNudge < cooldown) return;
    STATE.gpsLastNudgeAt = now;
    STATE.gpsNudgeBusy = true;
    try {
        const dateVal = today || st.lastDate || st.syncDate || STATE.currentDate;
        const res = await vmApi('/api/office/gps/sync', {
            method: 'POST',
            body: JSON.stringify({
                date: dateVal,
                force: true,
                habit: true,
                auto: true
            })
        });
        STATE._gpsBootNudgeDone = true;
        if (res && res.busy) {
            STATE.gpsLastNudgeAt = now - cooldown + 30 * 1000;
        }
        await pollServerGpsStatus(true);
    } catch (e) {
        console.warn('gps nudge:', e);
        STATE.gpsLastNudgeAt = now - cooldown + 30 * 1000;
    } finally {
        STATE.gpsNudgeBusy = false;
    }
}

function startGpsAutoSync() {
    stopGpsAutoSync();
    const tick = async () => {
        if (gpsModalOpen()) return;
        if (document.hidden) return;
        try {
            const d = await vmApi('/api/office/gps/status');
            updateGpsLastSyncUi(d.lastSync, d.running, d);
            await pollServerGpsStatus(false);
            await nudgeServerGpsSync(d);
        } catch (e) {
            console.warn('gps auto tick:', e);
        }
    };
    STATE.gpsAutoTimer = setInterval(tick, GPS_POLL_MS);
    tick();
    if (!STATE._gpsVisBound) {
        STATE._gpsVisBound = true;
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) return;
            vmApi('/api/office/gps/status').then(d => {
                updateGpsLastSyncUi(d.lastSync, d.running, d);
                return nudgeServerGpsSync(d);
            }).catch(() => {});
        });
    }
}

function sleepMs(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/** Server vaqti. Yangi: ...+05:00 (Toshkent). Eski naive UTC (Vercel) → Z. */
function parseServerTime(iso) {
    if (!iso) return null;
    const s = String(iso).trim();
    if (!s) return null;
    if (/Z$/i.test(s) || /[+-]\d{2}:?\d{2}$/.test(s)) {
        const d = new Date(s);
        return Number.isNaN(d.getTime()) ? null : d;
    }
    const norm = s.includes('T') ? s : s.replace(' ', 'T');
    // Legacy: Vercel UTC strftime — offset yo'q edi
    const d = new Date(norm + 'Z');
    return Number.isNaN(d.getTime()) ? null : d;
}

function formatSyncClock(iso) {
    const d = parseServerTime(iso);
    if (!d) return '';
    return d.toLocaleTimeString('uz-UZ', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Asia/Tashkent'
    });
}

async function saveGpsConfigToServer(cfg) {
    if (!cfg) return;
    try {
        const body = {
            host: cfg.host || '',
            user: cfg.user || ''
        };
        // Bo'sh qoldirilsa serverdagi eski token/parol saqlanadi
        if (cfg.token) body.token = cfg.token;
        if (cfg.password) body.password = cfg.password;
        const pub = await vmApi('/api/office/gps/config', {
            method: 'POST',
            body: JSON.stringify(body)
        });
        STATE.gpsConfig = Object.assign({}, gpsConfigSafe(STATE.gpsConfig), {
            host: pub.host || cfg.host || '',
            user: pub.user || cfg.user || '',
            hasToken: !!pub.hasToken,
            hasPassword: !!pub.hasPassword,
            serverConfigured: !!pub.configured
        });
        // Xotiradagi maxfiy maydonlarni tozalash (faqat shu sessiyada kerak bo'lmaguncha)
        if (STATE.gpsConfig) {
            delete STATE.gpsConfig.password;
            delete STATE.gpsConfig.token;
        }
        saveAll();
        return pub;
    } catch (e) {
        console.warn('gps config server:', e);
    }
}

function updateGpsLastSyncUi(iso, running, extra) {
    const el = document.getElementById('gps-last-sync');
    const habit = document.getElementById('gps-habit-line');
    const ex = extra || {};
    const fetched = Number(ex.fetched || ex.cars || 0) || 0;
    const total = Number(ex.total || 0) || 0;
    const msg = String(ex.message || '').trim();
    const ratio = total > 0 ? (fetched + '/' + total) : (fetched ? String(fetched) : '');

    if (habit) {
        habit.textContent = total > 0
            ? ('Kunlik odat: avto ' + fetched + '/' + total + ' mashina')
            : 'Kunlik odat: ochilganda va har ~1–3 daqiqada avto-yuklaydi';
    }
    const barFill = document.getElementById('gps-sync-bar-fill');
    if (barFill) {
        const pct = total > 0 ? Math.min(100, Math.round((fetched / total) * 100)) : (running ? 35 : 0);
        barFill.style.width = pct + '%';
    }
    const tbText = document.getElementById('tb-gps-text');
    if (tbText && (ratio || iso)) {
        const clk = formatSyncClock(iso || STATE.gpsLastSync);
        tbText.textContent = running
            ? ('GPS yuklanmoqda' + (ratio ? ' ' + ratio : ''))
            : ('GPS ' + (ratio || 'tayyor') + (clk ? ' · ' + clk : ''));
    }
    if (!el) return;
    if (running) {
        el.textContent = ratio
            ? ('Hozir yangilanmoqda… ' + ratio + (msg ? ' · ' + msg : ''))
            : ('Hozir yangilanmoqda…' + (msg ? ' · ' + msg : ''));
        return;
    }
    const parts = [];
    if (ratio) parts.push(ratio + ' mashina');
    if (iso) {
        const clock = formatSyncClock(iso);
        if (clock) parts.push('Oxirgi: ' + clock);
    } else if (STATE.gpsLastSync) {
        const clock = formatSyncClock(STATE.gpsLastSync);
        if (clock) parts.push('Oxirgi: ' + clock);
    }
    // To'liq yuklangan bo'lsa eski «Xato» ni ko'rsatmaymiz
    let showMsg = msg;
    if (/^xato$/i.test(msg) && total > 0 && fetched >= total) showMsg = '';
    else if (/^xato$/i.test(msg) && ex.error) showMsg = String(ex.error).slice(0, 60);
    // «Tekshirildi» / «Km yangilandi» — ko'rsatamiz (Oxirgi bilan birga)
    if (showMsg && !/tayyor/i.test(showMsg)) parts.push(showMsg);
    el.textContent = parts.length ? parts.join(' · ') : 'Hali yangilanmagan';
}

async function pollServerGpsStatus(forceToday) {
    try {
        const d = await vmApi('/api/office/gps/status');
        const fetched = Number(d.fetched || d.cars || 0) || 0;
        const total = Number(d.total || 0) || 0;
        updateGpsLastSyncUi(d.lastSync, d.running, d);
        const serverOk = !!(hasGpsConfig() || d.configured || d.lastSync || fetched > 0);
        if (d.running) {
            setGpsUi('sync', total ? ('Yuklanmoqda ' + fetched + '/' + total) : 'Yuklanmoqda');
        } else if (total > 0 && fetched > 0 && fetched < total) {
            setGpsUi('partial', fetched + '/' + total);
        } else if (serverOk) {
            setGpsUi('on', total ? ('Ulangan ' + fetched + '/' + total) : (d.lastSync ? 'Tayyor' : 'Ulangan'));
        }

        // Qisman bo'lsa — tezroq poll
        if (STATE.gpsAutoTimer && total > 0 && fetched < total && !d.running) {
            stopGpsAutoSync();
            STATE.gpsAutoTimer = setInterval(() => {
                if (gpsModalOpen() || document.hidden) return;
                pollServerGpsStatus(false);
            }, GPS_POLL_FAST_MS);
        }

        const today = dateStr(new Date());
        const dateToLoad = d.lastDate || d.syncDate || today;
        const ts = d.lastSync ? (parseServerTime(d.lastSync)?.getTime() || 0) : 0;
        const newer = ts > (STATE.serverGpsSyncTs || 0);
        const incomplete = total > 0 && fetched < total;
        if (!forceToday && !newer && !incomplete) return;
        if (ts) STATE.serverGpsSyncTs = ts;
        if (window.VMOffice) {
            await VMOffice.loadReportIfNeeded(dateToLoad, true);
            const viewDate = STATE.currentDate || today;
            if (viewDate !== dateToLoad) await VMOffice.loadReportIfNeeded(viewDate, false);
            renderCalendar();
            renderDriverTabs();
            refreshUI({ deferMap: true });
        }
    } catch (e) {
        console.warn('gps status:', e);
    }
}

async function syncFromGPS(dateVal, cfg, opts) {
    opts = opts || {};
    const silent = !!opts.silent;
    const skipDigest = !!opts.skipDigest;
    const force = !!opts.force || !silent;

    if (STATE.gpsSyncBusy && !force) return;

    STATE.gpsSyncGen = (STATE.gpsSyncGen || 0) + 1;
    const myGen = STATE.gpsSyncGen;
    const cancelled = () => STATE.gpsSyncGen !== myGen;
    STATE.gpsSyncBusy = true;

    const btn = document.getElementById('btn-gps-connect');
    if (btn && !silent) {
        btn.disabled = true;
        btn.textContent = 'Yuklanmoqda...';
    }

    const progWrap = document.getElementById('sync-progress');
    const progBar  = document.getElementById('sync-progress-bar');
    const statEl   = document.getElementById('sync-status');
    const detEl    = document.getElementById('sync-details');

    if (!silent && progWrap) progWrap.style.display = 'block';
    if (!silent && detEl) detEl.innerHTML = '';
    if (!silent && statEl) statEl.textContent = 'GPS serveriga ulanilmoqda...';

    const updateProg = (pct, msg, detail) => {
        if (silent) return;
        if (progBar) progBar.style.width = pct + '%';
        if (statEl)  statEl.textContent  = msg;
        if (detEl && detail) {
            const li = document.createElement('li');
            li.textContent = detail;
            detEl.appendChild(li);
            while (detEl.children.length > 40) detEl.removeChild(detEl.firstChild);
        }
    };

    try {
        setGpsUi('sync');
        let done = 0;

        // Forma maydonlaridan qayta o'qish (STATE da token o'chirilgan bo'lishi mumkin)
        const formHost = document.getElementById('gps-host')?.value?.trim();
        const formUser = document.getElementById('gps-user')?.value?.trim();
        const formPass = document.getElementById('gps-password')?.value?.trim();
        const formTok = (document.getElementById('gps-token')?.value || '').replace(/\s+/g, '').trim();
        cfg = Object.assign({}, cfg || {}, {
            host: formHost || cfg.host || 'http://bms1.gpsavto.uz',
            user: formUser || cfg.user || '',
            password: formPass || cfg.password || '',
            token: formTok || cfg.token || ''
        });

        const canBrowser = !!(
            window.wialonGPS &&
            ((cfg.password && String(cfg.password).trim()) || (cfg.token && String(cfg.token).trim()))
        );

        // Saqlangan secret bor, forma bo'sh — server sync (parol qayta so'ralmasin)
        if (!canBrowser) {
            const savedOk = !!(STATE.gpsConfig && (
                STATE.gpsConfig.hasPassword || STATE.gpsConfig.hasToken || STATE.gpsConfig.serverConfigured
            ));
            if (!savedOk) {
                updateProg(0, 'Parol yoki token kiriting', '');
                throw new Error('Brauzer GPS uchun parol yoki token kerak. Maydonlarni to‘ldirib qayta bosing.');
            }
            updateProg(15, 'Server orqali GPS sync…', '');
            let rounds = 0;
            let busy = true;
            let partial = true;
            while (rounds < 50 && (busy || partial)) {
                if (cancelled()) return;
                rounds += 1;
                const res = await vmApi('/api/office/gps/sync', {
                    method: 'POST',
                    body: JSON.stringify({ date: dateVal, force: rounds === 1 })
                });
                busy = !!(res && res.busy);
                const fetched = (res && (res.fetched != null ? res.fetched : res.cars)) || 0;
                const total = (res && res.total) || Math.max(fetched, 1);
                partial = !!(res && res.partial) || (total > 0 && fetched < total);
                if (busy) partial = true;
                updateProg(
                    Math.min(90, 15 + Math.round((fetched / Math.max(total, 1)) * 70)),
                    busy ? `Server sync… ${fetched}/${total}` : `Server: ${fetched}/${total}`,
                    ''
                );
                if (!busy && !partial) break;
                await sleepMs(busy ? 900 : 350);
            }
            if (cancelled()) return;
            if (window.VMOffice) await VMOffice.loadReportIfNeeded(dateVal, true);
            if (cancelled()) return;
            STATE.currentDate = dateVal;
            const cars = STATE.data[dateVal] || {};
            done = Object.keys(cars).length;
            if (!STATE.currentCar && done) {
                const first = Object.keys(cars)[0];
                if (first) STATE.currentCar = first;
            }
            const d0 = new Date(dateVal); CAL.y = d0.getFullYear(); CAL.m = d0.getMonth();
            saveAll();
            renderCalendar(); renderDriverTabs(); refreshUI();
            if (window.VMOffice) VMOffice.renderFleetBoard();
            updateProg(100, done ? `Tayyor: ${done} mashina (server)` : 'Server sync tugadi', '');
            setGpsUi(done ? 'on' : 'off');
            if (!silent) showToast(done ? `GPS: ${done} mashina` : 'GPS sync tugadi — maʼlumot kam', done ? 'success' : 'warn');
            return;
        }

        // To'g'ridan Boomerang — Vercel 504/busy yo'q
        updateProg(8, 'Boomerangdan to‘liq yuklanmoqda…', '');
        const loginOk = await wialonGPS.login(cfg);
        if (cancelled()) return;
        if (!loginOk) throw new Error('Login amalga oshmadi. Login/parol/tokenni tekshiring.');
        setGpsUi('on');
        updateProg(12, 'Mashinalar ro\'yxati...', '');
        const units = await wialonGPS.getUnits();
        if (cancelled()) return;
        if (!units.length) throw new Error('GPS da mashinalar topilmadi.');

        const fresh = {};
        let matched = 0;
        for (let ui = 0; ui < units.length; ui++) {
            if (cancelled()) return;
            const unit = units[ui];
            const drv = findDriverByCar(unit.name) || findDriverByCar(unit.carNumber);
            if (!drv) {
                updateProg(0, '', `⏭ ${unit.name}: ro'yxatda yo'q`);
                continue;
            }
            matched += 1;
            try {
                updateProg(
                    12 + Math.round((ui / Math.max(units.length, 1)) * 80),
                    `Boomerang: ${matched} — ${unit.name}`,
                    ''
                );
                const chrono = await wialonGPS.getUnitChronology(unit.id, dateVal);
                if (cancelled()) return;
                const rawStops = (chrono && chrono.stops) ? chrono.stops : [];
                const stops = enrichStops(rawStops, drv.car);
                const points = normalizeTrackPoints(chrono && chrono.points);
                const stats = Object.assign({
                    probeg: 0, maxSpeed: 0, avgSpeed: 0, poezdok: 0, stoyanok: stops.length,
                    gas: 0, benzin: 0, motoChas: '—', totalStop: '—'
                }, (chrono && chrono.stats) || {});
                if (!stats.stoyanok) stats.stoyanok = stops.length;
                const scored = await analyzeOnServer(stops, drv.car, stats, dateVal, { reenrich: true });
                fresh[drv.car] = {
                    car: drv.car,
                    driver: drv,
                    date: dateVal,
                    stats,
                    stops: scored.stops || stops,
                    points,
                    analysis: scored.analysis,
                    syncedAt: Date.now(),
                    clockTz: 5
                };
                STATE.data[dateVal] = Object.assign({}, STATE.data[dateVal] || {}, fresh);
                done = Object.keys(fresh).length;
                updateProg(
                    12 + Math.round((ui / Math.max(units.length, 1)) * 80),
                    `Tayyor: ${done} / ${matched} mashina`,
                    `✅ ${unit.name}: ${fmtKm(stats.probeg, 'km')} · ${fmtSpd(stats.maxSpeed || 0)}`
                );
                if (STATE.currentDate === dateVal) {
                    renderDriverTabs();
                    refreshUI();
                }
            } catch (e) {
                if (cancelled()) return;
                console.error('GPS unit:', e);
                updateProg(0, '', `⚠️ ${unit.name}: ${e.message || e}`);
            }
            await sleepMs(0);
        }
        if (!matched) throw new Error('Hech qanday mashina haydovchi ro\'yxatiga mos kelmadi.');
        // Faqat muvaffaqiyatli mashinalarni qo'shamiz — eski yaxshi yozuvlarni o'chirmaymiz
        STATE.data[dateVal] = Object.assign({}, STATE.data[dateVal] || {}, fresh);
        if (!STATE.history.includes(dateVal)) STATE.history.push(dateVal);
        updateProg(95, `Boomerang: ${done} ta mashina yuklandi`, '');

        if (cancelled()) return;
        STATE.currentDate = dateVal;
        if (!STATE.currentCar && done) {
            const first = Object.keys(STATE.data[dateVal] || {})[0];
            if (first) STATE.currentCar = first;
        }
        const d = new Date(dateVal); CAL.y = d.getFullYear(); CAL.m = d.getMonth();
        saveAll();
        renderCalendar(); renderDriverTabs(); refreshUI();
        if (window.VMOffice) {
            VMOffice.renderFleetBoard();
            const saved = await VMOffice.saveReport(dateVal);
            if (cancelled()) return;
            if (!saved && !silent) {
                showToast('GPS yuklandi, lekin serverga yozilmadi — qayta urinib ko\'ring.', 'warn');
            }
            if (!skipDigest) VMOffice.sendDigest(dateVal);
        }

        if (cancelled()) return;

        if (done > 0) {
            STATE.gpsLastSync = Date.now();
            updateGpsLastSyncUi();
            await saveGpsConfigToServer(cfg);
            startGpsAutoSync();
            if (!silent) {
                showToast(`GPS dan ${dateVal} uchun ${done} ta mashina yuklandi`, 'success');
                document.getElementById('modal-gps').classList.remove('open');
            }
        } else if (!silent) {
            showToast('GPS ulandi, lekin saqlanadigan ma\'lumot chiqmadi. Tafsilotni modalda ko\'ring.', 'warn');
            document.getElementById('modal-gps').classList.add('open');
        }

    } catch(e) {
        if (cancelled()) return;
        if (!silent) showToast('GPS xatosi: ' + e.message, 'error');
        if (!silent && statEl) statEl.textContent = 'Xato: ' + e.message;
        setGpsUi(hasGpsConfig() ? 'on' : 'off');
    } finally {
        if (STATE.gpsSyncGen === myGen) {
            STATE.gpsSyncBusy = false;
            if (btn && !silent) {
                btn.disabled = false;
                btn.textContent = 'Shu kunni yuklash';
            }
            if (!silent) setGpsUi(hasGpsConfig() ? 'on' : 'off');
        }
    }
}

function pdfDateLabel(ds) {
    const d = new Date(ds + 'T00:00:00');
    return `${d.getDate()} ${UZ_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

function pdfStopStatus(st, carKey, dateVal) {
    const day = dateVal || STATE.currentDate;
    const car = carKey || STATE.currentCar;
    const rev = window.VMOffice ? VMOffice.reviewOf(day, car, st) : null;
    if (rev && rev.status === 'allowed') return 'Ruxsat';
    if (rev && rev.status === 'violation') return 'Qoidabuzarlik';
    if (st.isOffice) return 'Ofis';
    if (st.isOutside) return 'Tashqari';
    if (stopIsProblem(st, car, day)) return 'Muammo';
    if (st.matchType === 'own') return 'Dorixona';
    if (st.matchType === 'other') return 'Boshqa';
    return '—';
}

function collectDayEntries(dayData) {
    const used = new Set();
    const list = [];
    const keyOf = p => (typeof fleetPlateKey === 'function' ? fleetPlateKey(p) : String(p || '').replace(/\s+/g, '').toUpperCase());
    DRIVERS.forEach(drv => {
        let rec = null;
        let hitKey = null;
        if (dayData[drv.car]) {
            rec = dayData[drv.car];
            hitKey = drv.car;
        } else {
            const want = keyOf(drv.car);
            hitKey = Object.keys(dayData).find(k => keyOf(k) === want) || null;
            if (hitKey) rec = dayData[hitKey];
        }
        if (rec) {
            if (rec.driver) rec.driver = (typeof resolveDriver === 'function') ? resolveDriver(drv.car, rec.driver) : rec.driver;
            list.push({ drv: (typeof resolveDriver === 'function') ? resolveDriver(drv.car, drv) : drv, data: rec });
            used.add(keyOf(drv.car));
            if (hitKey) used.add(keyOf(hitKey));
        }
    });
    Object.keys(dayData).forEach(car => {
        if (used.has(keyOf(car))) return;
        const d = dayData[car];
        const drv = (typeof resolveDriver === 'function')
          ? resolveDriver(car, (d && d.driver) || null)
          : ((d && d.driver) || { fullName: car, shortName: car, car, routes: '—' });
        list.push({ drv, data: d });
        used.add(keyOf(car));
    });
    return list;
}

function abToB64(buf) {
    const bytes = new Uint8Array(buf);
    let binary = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return btoa(binary);
}

let VM_PDF_FONTS = null;
let VM_PDF_FONT = 'helvetica';

async function fetchFontBuf(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error('font ' + r.status);
    return r.arrayBuffer();
}

async function loadPdfFonts() {
    if (VM_PDF_FONTS) return VM_PDF_FONTS;
    const pairs = [
        ['fonts/NotoSans-Regular.ttf', 'fonts/NotoSans-Bold.ttf'],
        [
            'https://cdn.jsdelivr.net/gh/googlefonts/noto-fonts@main/hinted/ttf/NotoSans/NotoSans-Regular.ttf',
            'https://cdn.jsdelivr.net/gh/googlefonts/noto-fonts@main/hinted/ttf/NotoSans/NotoSans-Bold.ttf'
        ]
    ];
    for (const [regUrl, boldUrl] of pairs) {
        try {
            const [reg, bold] = await Promise.all([fetchFontBuf(regUrl), fetchFontBuf(boldUrl)]);
            VM_PDF_FONTS = { regular: abToB64(reg), bold: abToB64(bold) };
            return VM_PDF_FONTS;
        } catch (e) {
            console.warn('PDF shrift:', e);
        }
    }
    return null;
}

function applyPdfFont(doc, fonts) {
    if (!fonts) {
        VM_PDF_FONT = 'helvetica';
        doc.setFont('helvetica', 'normal');
        return;
    }
    doc.addFileToVFS('NotoSans-Regular.ttf', fonts.regular);
    doc.addFont('NotoSans-Regular.ttf', 'NotoSans', 'normal');
    doc.addFileToVFS('NotoSans-Bold.ttf', fonts.bold);
    doc.addFont('NotoSans-Bold.ttf', 'NotoSans', 'bold');
    doc.setFont('NotoSans', 'normal');
    VM_PDF_FONT = 'NotoSans';
}

function pdfF(doc, style) {
    doc.setFont(VM_PDF_FONT, style || 'normal');
}

function pdfAnalysis(d) {
    const a = (d && d.analysis) || {};
    const sc = a.score || {};
    return {
        ownVisited: a.ownVisited || 0,
        totalOwn: a.totalOwn || 0,
        otherDirection: a.otherDirection || 0,
        problemStops: a.problemStops || 0,
        outsideCity: a.outsideCity || 0,
        missedList: Array.isArray(a.missedList) ? a.missedList : [],
        score: {
            final: (sc.final != null && !isNaN(Number(sc.final))) ? Number(sc.final) : 0,
            grade: sc.grade || '—',
            breakdown: Array.isArray(sc.breakdown) ? sc.breakdown : [],
            recommendations: Array.isArray(sc.recommendations) ? sc.recommendations : []
        }
    };
}

function pdfDrawHeader(doc, line2) {
    doc.setFillColor(12, 16, 22);
    doc.rect(0, 0, 210, 26, 'F');
    doc.setFillColor(201, 162, 39);
    doc.rect(0, 26, 210, 1.6, 'F');
    doc.setTextColor(244, 244, 242);
    pdfF(doc, 'bold');
    doc.setFontSize(9);
    doc.text('VAKSINAMED FLEET CONTROL', 12, 10);
    pdfF(doc, 'normal');
    doc.setFontSize(8);
    doc.setTextColor(201, 162, 39);
    doc.text('GPS MONITORING  ·  WIALON', 12, 16);
    if (line2) {
        doc.setTextColor(180, 186, 194);
        doc.setFontSize(8);
        doc.text(String(line2), 198, 16, { align: 'right' });
    }
}

function pdfDrawFooter(doc, dateVal) {
    const n = doc.internal.getNumberOfPages();
    for (let i = 1; i <= n; i++) {
        doc.setPage(i);
        doc.setFillColor(243, 244, 246);
        doc.rect(0, 287, 210, 10, 'F');
        pdfF(doc, 'normal');
        doc.setFontSize(7);
        doc.setTextColor(92, 101, 115);
        doc.text('VaksinaMed  ·  ichki hisobot  ·  ' + dateVal, 12, 293);
        doc.text(i + ' / ' + n, 198, 293, { align: 'right' });
    }
}

function pdfSectionTitle(doc, y, title) {
    pdfF(doc, 'bold');
    doc.setFontSize(8);
    doc.setTextColor(18, 21, 28);
    doc.text(String(title).toUpperCase(), 12, y);
    doc.setDrawColor(201, 162, 39);
    doc.setLineWidth(0.45);
    doc.line(12, y + 1.6, 198, y + 1.6);
    return y + 7;
}

function pdfNeedPage(doc, y, need, dateLabel) {
    if (y + need < 276) return y;
    doc.addPage();
    pdfDrawHeader(doc, dateLabel);
    return 34;
}

function pdfTable(doc, dateLabel, opts) {
    const merged = Object.assign({
        theme: 'plain',
        styles: {
            font: VM_PDF_FONT,
            fontSize: 8,
            textColor: [18, 21, 28],
            cellPadding: 2,
            overflow: 'linebreak',
            lineColor: [220, 224, 230],
            lineWidth: 0.1
        },
        headStyles: {
            fillColor: [12, 16, 22],
            textColor: [244, 244, 242],
            fontStyle: 'bold',
            fontSize: 7.5,
            font: VM_PDF_FONT,
            cellPadding: 2.2
        },
        alternateRowStyles: { fillColor: [247, 248, 250] },
        margin: { left: 12, right: 12, top: 32, bottom: 16 },
        didDrawPage: function () { pdfDrawHeader(doc, dateLabel); }
    }, opts);
    if (typeof doc.autoTable === 'function') {
        doc.autoTable(merged);
        return doc.lastAutoTable.finalY;
    }
    let y = opts.startY || 40;
    const all = [];
    if (opts.head && opts.head[0]) all.push(opts.head[0]);
    (opts.body || []).forEach(r => all.push(r));
    pdfF(doc, 'normal');
    doc.setFontSize(8);
    doc.setTextColor(18, 21, 28);
    all.forEach(r => {
        y = pdfNeedPage(doc, y, 6, dateLabel);
        const line = (r || []).map(c => String(c == null || c === '' ? '—' : c)).join('   ·   ');
        const wrapped = doc.splitTextToSize(line, 186);
        doc.text(wrapped, 12, y);
        y += wrapped.length * 4.2 + 1.5;
    });
    return y;
}

async function syncReportsToServer(dates) {
    const list = dates || STATE.history || Object.keys(STATE.data);
    let ok = 0, fail = 0;
    for (const dateVal of list) {
        const cars = STATE.data[dateVal];
        if (!cars || !Object.keys(cars).length) continue;
        try {
            await vmApi('/api/office/report', {
                method: 'POST',
                body: JSON.stringify({ date: dateVal, cars })
            });
            ok++;
        } catch (e) {
            fail++;
            console.warn('server sync', dateVal, e);
        }
    }
    return { ok, fail };
}

function excelStopTypeLabel(st) {
    if (!st) return '—';
    if (st.isOffice) return 'Ofis';
    if (st.isOutside) return 'Shahar tashqari';
    if (st.matchType === 'own') return 'O\'z dorixonasi';
    if (st.matchType === 'other') return 'Boshqa yo\'nalish';
    return 'Noma\'lum';
}

function excelRoutePath(stops) {
    const parts = [];
    (stops || []).forEach(st => {
        if (st.isOffice) return;
        const name = String(st.phName || st.place || '').trim();
        if (!name) return;
        if (parts.length && parts[parts.length - 1] === name) return;
        parts.push(name);
    });
    return parts.length ? parts.join(' → ') : '—';
}

async function exportDayExcel() {
    const dateVal = STATE.currentDate;
    const dayData = dateVal && STATE.data[dateVal];
    if (!dayData || !Object.keys(dayData).length) {
        showToast('Avval GPS yoki Excel orqali kun ma\'lumotini yuklang', 'warn');
        return;
    }
    if (!(await ensureXlsxLib()) || typeof XLSX === 'undefined') {
        showToast('Excel kutubxonasi yuklanmadi', 'error');
        return;
    }
    const makeSheet = (typeof excelSheetFromAoa === 'function')
        ? excelSheetFromAoa
        : (aoa) => XLSX.utils.aoa_to_sheet(aoa);
    const wb = XLSX.utils.book_new();
    const entries = collectDayEntries(dayData);

    // 1) Jamlanma — saytdagi asosiy ko'rsatkichlar + yo'nalish
    const summary = [
        ['VHK kunlik jamlanma — ' + dateVal],
        ['Haydovchi', 'Raqam', 'Yo\'nalish', 'Km', 'Max tezlik', 'Ball', 'Dorixona', 'Boshqa yo\'nalish', 'Muammo', 'Ish vaqti', 'Ball izohi']
    ];
    entries.forEach(({ drv, data }) => {
        const a = data.analysis || {};
        const sc = a.score || {};
        const st = data.stats || {};
        const breakdown = Array.isArray(sc.breakdown) ? sc.breakdown.join('; ') : '';
        summary.push([
            drv.fullName || drv.shortName || '',
            drv.car || '',
            drv.routes || '—',
            st.probeg || 0,
            st.maxSpeed || 0,
            sc.final != null ? sc.final : '',
            `${a.ownVisited || 0}/${a.totalOwn || 0}`,
            a.otherDirection != null ? a.otherDirection : (a.otherDir || 0),
            a.problemStops || 0,
            st.motoChas || '',
            breakdown
        ]);
    });
    XLSX.utils.book_append_sheet(wb, makeSheet(summary, {
        titleRow: 0,
        headerRow: 1,
        centerCols: [1, 5, 6, 7, 8],
        numberCols: [3, 4],
        minWidths: [24, 12, 22, 9, 11, 8, 10, 14, 9, 12, 28]
    }), 'Jamlanma');

    // 2) Marshrutlar — saytdagi chiziq o'rniga to'xtashlar ketma-ketligi
    const routesSheet = [
        ['Kunlik marshrutlar (to\'xtashlar ketma-ketligi) — ' + dateVal],
        ['Haydovchi', 'Raqam', 'Yo\'nalish', 'To\'xtashlar soni', 'Marshrut (joylar ketma-ketligi)']
    ];
    entries.forEach(({ drv, data }) => {
        const stops = data.stops || [];
        routesSheet.push([
            drv.fullName || drv.shortName || '',
            drv.car || '',
            drv.routes || '—',
            stops.length,
            excelRoutePath(stops)
        ]);
    });
    XLSX.utils.book_append_sheet(wb, makeSheet(routesSheet, {
        titleRow: 0,
        headerRow: 1,
        centerCols: [1, 3],
        numberCols: [3],
        minWidths: [24, 12, 22, 12, 60],
        maxWidth: 80
    }), 'Marshrutlar');

    // 3) Har mashina — batafsil to'xtashlar (xarita o'rniga jadval)
    entries.forEach(({ drv, data }, idx) => {
        const name = drv.fullName || drv.shortName || '';
        const route = drv.routes || '—';
        const rows = [
            [name + ' — ' + (drv.car || '') + ' | Yo\'nalish: ' + route],
            ['№', 'Kirish', 'Chiqish', 'Joy / dorixona', 'Davomiylik', 'Turi', 'Muammo', 'Lat', 'Lng']
        ];
        (data.stops || []).forEach((st, i) => {
            rows.push([
                i + 1,
                st.inTime || '',
                st.outTime || '',
                st.phName || st.place || '',
                st.duration || '',
                excelStopTypeLabel(st),
                stopIsProblem(st, drv.car, dateVal) ? 'ha' : '',
                st.lat != null && st.lat !== '' ? st.lat : '',
                st.lng != null && st.lng !== '' ? st.lng : ''
            ]);
        });
        let sheetName = String(drv.car || ('m' + idx)).replace(/\s+/g, '_').slice(0, 31);
        XLSX.utils.book_append_sheet(wb, makeSheet(rows, {
            titleRow: 0,
            headerRow: 1,
            centerCols: [0, 1, 2, 4, 5, 6],
            numberCols: [7, 8],
            minWidths: [5, 10, 10, 28, 12, 16, 9, 11, 11]
        }), sheetName);
    });

    XLSX.writeFile(wb, 'vhk_' + dateVal + '.xlsx');
    showToast('Excel yuklab olindi (jamlanma + marshrutlar + to\'xtashlar)', 'success');
}

async function downloadPdfReport() {
    const dateVal = STATE.currentDate;
    const dayData = dateVal && STATE.data[dateVal];
    if (!dayData || !Object.keys(dayData).length) {
        showToast('Avval GPS yoki Excel orqali kun ma\'lumotini yuklang', 'warn');
        return;
    }
    if (!(await ensureJsPdfLib())) {
        showToast('PDF moduli yuklanmadi. Sahifani yangilang (Ctrl+F5).', 'error');
        return;
    }
    const JsPDF = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
    if (!JsPDF) {
        showToast('PDF moduli yuklanmadi. Sahifani yangilang (Ctrl+F5).', 'error');
        return;
    }

    const btn = document.getElementById('btn-print');
    if (btn) btn.disabled = true;
    showToast('PDF tayyorlanmoqda...', 'info');

    try {
        const fonts = await loadPdfFonts();
        const entries = collectDayEntries(dayData);
        if (!entries.length) {
            showToast('Bu kunda chiqarish uchun ma\'lumot yo\'q', 'warn');
            return;
        }

        const doc = new JsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
        applyPdfFont(doc, fonts);

        const dateLabel = pdfDateLabel(dateVal);
        const totalKm = roundKm(entries.reduce((s, x) => s + ((x.data.stats && x.data.stats.probeg) || 0), 0));
        const avgScore = entries.length
            ? (entries.reduce((s, x) => s + pdfAnalysis(x.data).score.final, 0) / entries.length)
            : 0;
        const problems = entries.reduce((s, x) => s + pdfAnalysis(x.data).problemStops, 0);
        const ownOk = entries.reduce((s, x) => {
            const a = pdfAnalysis(x.data);
            return s + a.ownVisited;
        }, 0);

        // ── COVER ──────────────────────────────────────────
        pdfDrawHeader(doc, dateLabel);
        pdfF(doc, 'bold');
        doc.setFontSize(20);
        doc.setTextColor(18, 21, 28);
        doc.text('Kunlik GPS hisobot', 12, 42);
        pdfF(doc, 'normal');
        doc.setFontSize(11);
        doc.setTextColor(42, 48, 58);
        doc.text(dateLabel, 12, 50);
        pdfF(doc, 'bold');
        doc.setFontSize(8);
        doc.setTextColor(201, 162, 39);
        doc.text('KETMA-KET  ·  ' + entries.length + ' ta mashina', 198, 50, { align: 'right' });

        const boxes = [
            ['MASHINA', String(entries.length)],
            ['JAMI MASOFA', fmtKm(totalKm, 'km')],
            ["O'RTACHA BALL", avgScore.toFixed(1) + ' / 10'],
            ['MUAMMO', String(problems)]
        ];
        boxes.forEach((b, i) => {
            const x = 12 + i * 48;
            doc.setFillColor(243, 244, 246);
            doc.setDrawColor(183, 190, 200);
            doc.rect(x, 56, 45, 20, 'FD');
            doc.setFillColor(201, 162, 39);
            doc.rect(x, 56, 45, 1.1, 'F');
            pdfF(doc, 'bold');
            doc.setFontSize(6.5);
            doc.setTextColor(92, 101, 115);
            doc.text(b[0], x + 3, 63);
            doc.setFontSize(12);
            doc.setTextColor(18, 21, 28);
            doc.text(b[1], x + 3, 71);
        });

        pdfF(doc, 'normal');
        doc.setFontSize(8);
        doc.setTextColor(92, 101, 115);
        doc.text('Jami o\'z dorixonalariga borish: ' + ownOk + ' ta to\'xtash', 12, 82);

        pdfTable(doc, dateLabel, {
            startY: 86,
            head: [['#', 'Haydovchi', 'Mashina', 'Km', 'Dorixona', 'Muammo', 'Ball', 'Baho']],
            body: entries.map((x, i) => {
                const a = pdfAnalysis(x.data);
                const st = x.data.stats || {};
                return [
                    String(i + 1),
                    x.drv.fullName || x.drv.shortName || '—',
                    x.drv.car || '—',
                    fmtKm(st.probeg),
                    a.ownVisited + '/' + a.totalOwn,
                    String(a.problemStops),
                    a.score.final.toFixed(1),
                    a.score.grade
                ];
            }),
            columnStyles: {
                0: { cellWidth: 10, halign: 'center' },
                3: { halign: 'right' },
                4: { halign: 'center' },
                5: { halign: 'center' },
                6: { halign: 'right', fontStyle: 'bold' },
                7: { halign: 'center' }
            }
        });

        // ── EACH DRIVER ────────────────────────────────────
        entries.forEach((x, idx) => {
            const d = x.data || {};
            const a = pdfAnalysis(d);
            const s = d.stats || {};
            const stops = Array.isArray(d.stops) ? d.stops : [];
            const fuel = [
                s.gas > 0 ? fmtFuel(s.gas, 'm3') : '',
                s.benzin > 0 ? fmtFuel(s.benzin, 'L') : ''
            ].filter(Boolean).join(' + ') || '—';

            doc.addPage();
            pdfDrawHeader(doc, (idx + 1) + ' / ' + entries.length + '   ·   ' + dateLabel);

            doc.setFillColor(12, 16, 22);
            doc.rect(12, 32, 186, 20, 'F');
            doc.setFillColor(201, 162, 39);
            doc.rect(12, 32, 2.2, 20, 'F');
            pdfF(doc, 'bold');
            doc.setFontSize(13);
            doc.setTextColor(244, 244, 242);
            doc.text(String(x.drv.fullName || x.drv.shortName || 'Haydovchi'), 18, 41);
            pdfF(doc, 'normal');
            doc.setFontSize(8);
            doc.setTextColor(201, 162, 39);
            doc.text((x.drv.car || '') + '   ·   ' + (x.drv.routes || '—'), 18, 48);

            pdfF(doc, 'bold');
            doc.setFontSize(18);
            doc.setTextColor(244, 244, 242);
            doc.text(a.score.final.toFixed(1), 190, 42, { align: 'right' });
            pdfF(doc, 'normal');
            doc.setFontSize(6.5);
            doc.setTextColor(201, 162, 39);
            doc.text('BALL / 10  ·  ' + a.score.grade, 190, 48, { align: 'right' });

            const kpis = [
                ['MASOFA', fmtKm(s.probeg, 'km')],
                ['DORIXONA', a.ownVisited + '/' + a.totalOwn],
                ['BOSHQA YONALISH', String(a.otherDirection)],
                ['MUAMMO', String(a.problemStops)],
                ['MAKS. TEZLIK', fmtSpd(s.maxSpeed, 'km/h')],
                ["YOQILG'I", fuel]
            ];
            kpis.forEach((k, i) => {
                const col = i % 3, row = Math.floor(i / 3);
                const x0 = 12 + col * 62, y0 = 56 + row * 16;
                doc.setDrawColor(183, 190, 200);
                doc.setFillColor(255, 255, 255);
                doc.rect(x0, y0, 60, 14, 'FD');
                doc.setFillColor(26, 74, 120);
                doc.rect(x0, y0, 1.6, 14, 'F');
                pdfF(doc, 'bold');
                doc.setFontSize(6);
                doc.setTextColor(92, 101, 115);
                doc.text(k[0], x0 + 4, y0 + 5);
                doc.setFontSize(10);
                doc.setTextColor(18, 21, 28);
                doc.text(String(k[1]), x0 + 4, y0 + 11);
            });

            let y = pdfSectionTitle(doc, 92, '1. Harakat korsatkichlari');
            y = pdfTable(doc, dateLabel, {
                startY: y,
                body: [
                    ['Yurilgan masofa', fmtKm(s.probeg, 'km')],
                    ['Ish vaqti / motochas', s.motoChas || '—'],
                    ["O'rtacha tezlik", s.avgSpeed ? fmtSpd(s.avgSpeed, 'km/h') : (s.probeg && s.motoChas && s.motoChas !== '—' ? fmtSpd(s.probeg / Math.max(parseTimeStr(s.motoChas)/3600, 0.1), 'km/h') : '—')],
                    ['Poezdka soni', String(s.poezdok || 0)],
                    ["To'xtash soni", String(s.stoyanok || stops.length || 0)],
                    ["To'xtab turgan vaqt", s.totalStop || '—'],
                    ['Maksimal tezlik', fmtSpd(s.maxSpeed, 'km/h')],
                    ["Yoqilg'i", fuel]
                ],
                head: [['Kursatkich', 'Qiymat']],
                columnStyles: {
                    0: { cellWidth: 80, textColor: [92, 101, 115] },
                    1: { fontStyle: 'bold' }
                },
                alternateRowStyles: { fillColor: [247, 248, 250] }
            });

            y = pdfNeedPage(doc, y + 8, 20, dateLabel);
            y = pdfSectionTitle(doc, y, "2. Dorixona tahlili");
            const missed = a.missedList.length ? a.missedList : ["Yo'q — barcha o'z dorixonalariga borilgan yoki royxat yo'q"];
            const visited = stops.filter(t => t.matchType === 'own')
                .map(t => ((Array.isArray(t.coVisits) && t.coVisits.length) ? t.coVisits.join(' + ') : (t.phName || t.place || '—'))
                    + (t.inTime ? '  (' + t.inTime + (t.duration ? ', ' + t.duration : '') + ')' : ''));
            const probs = stops.filter(t => stopIsProblem(t, x.drv.car, dateVal))
                .map(t => (t.place || '—') + (t.duration ? '  (' + t.duration + ')' : ''));
            const vis = visited.length ? visited : ["Yo'q"];
            const pr = probs.length ? probs : ["Yo'q"];
            const nPh = Math.max(missed.length, vis.length, pr.length, 1);
            const phRows = [];
            for (let i = 0; i < nPh; i++) phRows.push([missed[i] || '', vis[i] || '', pr[i] || '']);
            y = pdfTable(doc, dateLabel, {
                startY: y,
                head: [["O'tkazib yuborilgan", 'Borilgan (vaqt)', 'Muammoli toxtash']],
                body: phRows,
                styles: { font: VM_PDF_FONT, fontSize: 7.5, cellPadding: 1.7, overflow: 'linebreak' }
            });

            if (a.score.breakdown.length) {
                y = pdfNeedPage(doc, y + 8, 20, dateLabel);
                y = pdfSectionTitle(doc, y, '3. Ball hisobi');
                y = pdfTable(doc, dateLabel, {
                    startY: y,
                    head: [['Tafsilot']],
                    body: a.score.breakdown.map(line => [String(line).replace(/[✅🏆⚠️❌]/g, '').trim()]),
                    columnStyles: { 0: { cellWidth: 186 } }
                });
            }

            y = pdfNeedPage(doc, y + 8, 24, dateLabel);
            y = pdfSectionTitle(doc, y, "4. Barcha to'xtashlar — ketma-ket");
            const stopBody = stops.map((t, i) => [
                String(i + 1),
                t.place || '—',
                t.phName && t.phName !== t.place ? t.phName : (t.matchType === 'own' ? (t.phName || '') : ''),
                t.inTime || '—',
                t.outTime || '—',
                t.duration || '—',
                pdfStopStatus(t, x.drv.car, dateVal)
            ]);
            y = pdfTable(doc, dateLabel, {
                startY: y,
                head: [['№', 'Joy / manzil', 'Dorixona', 'Kirish', 'Chiqish', 'Turgani', 'Holat']],
                body: stopBody.length ? stopBody : [['—', "To'xtash yo'q", '', '—', '—', '—', '—']],
                styles: { font: VM_PDF_FONT, fontSize: 7, cellPadding: 1.5, overflow: 'linebreak' },
                columnStyles: {
                    0: { cellWidth: 10, halign: 'center' },
                    1: { cellWidth: 58 },
                    2: { cellWidth: 36 },
                    3: { cellWidth: 20 },
                    4: { cellWidth: 20 },
                    5: { cellWidth: 22 },
                    6: { cellWidth: 20 }
                }
            });

            const recs = (a.score.recommendations || [])
                .map(r => String(r).replace(/[✅🏆⚠️❌]/g, '').trim())
                .filter(Boolean);
            if (recs.length) {
                y = pdfNeedPage(doc, y + 8, 18, dateLabel);
                y = pdfSectionTitle(doc, y, '5. Xulosa va tavsiyalar');
                pdfF(doc, 'normal');
                doc.setFontSize(8.5);
                doc.setTextColor(42, 48, 58);
                recs.forEach((r, i) => {
                    const lines = doc.splitTextToSize((i + 1) + '.  ' + r, 186);
                    y = pdfNeedPage(doc, y, lines.length * 4.5 + 2, dateLabel);
                    doc.text(lines, 12, y);
                    y += lines.length * 4.5 + 1.5;
                });
            }
        });

        pdfDrawFooter(doc, dateVal);
        const fname = 'VaksinaMed_' + dateVal + '.pdf';
        const blob = doc.output('blob');
        if (!blob || blob.size < 800) {
            throw new Error('PDF fayl bo\'sh chiqdi. Ctrl+F5 qilib qayta urinib koring.');
        }
        doc.save(fname);
        showToast('PDF saqlandi: ' + fname + '  (' + entries.length + ' mashina)', 'success');
    } catch (err) {
        console.error(err);
        showToast('PDF xato: ' + (err.message || err), 'error');
    } finally {
        if (btn) btn.disabled = false;
    }
}

// ── 12. BARCHA EVENT HANDLER'LAR ────────────────────────────
// GPS tugmasi — auth kutmasdan darhol bog'lanadi (birinchi bosish ishlasin)
document.addEventListener('click', (e) => {
    const gpsBtn = e.target && e.target.closest && e.target.closest('#btn-gps-sync');
    if (gpsBtn) {
        e.preventDefault();
        openGpsModal();
        return;
    }
}, true);

document.addEventListener('DOMContentLoaded', async () => {
    try {
        const user = await vmMe();
        vmApplyChrome(user);
        vmGatePage(user);
        vmStartHeartbeat();
        document.getElementById('btn-logout')?.addEventListener('click', () => vmLogout());
    } catch (e) {
        return;
    }

    // Dorixona indeksini qurish
    buildPharmIndex();

    // Saqlangan ma'lumotlarni yuklash
    loadAll();
    const teleChk = document.getElementById('chk-track-tele');
    if (teleChk) teleChk.checked = !!STATE.showTrackTelemetry;

    // Haydovchini tanlash — har ochilishda BUGUNGI sana (eski kalendarga qolmasin)
    if (!STATE.currentCar) STATE.currentCar = DRIVERS[0].car;
    {
        const now = new Date();
        STATE.currentDate = dateStr(now);
        CAL.y = now.getFullYear();
        CAL.m = now.getMonth();
    }
    enableDriverStripWheelScroll();

    // Xarita plitkalarini ertaroq yuklash (bootstrap kutmasdan)
    initMap();

    if (window.VMOffice) {
        await VMOffice.bootstrap();
        bindCarPharmacyRosterUi();
        if (typeof listenFleetNameOverrides === 'function') {
            listenFleetNameOverrides(() => {
                if (typeof buildPharmIndex === 'function') buildPharmIndex();
                if (typeof renderDriverTabs === 'function') renderDriverTabs();
                if (window.VMOffice && typeof VMOffice.renderFleetBoard === 'function') VMOffice.renderFleetBoard();
                if (typeof renderFuelNormsTable === 'function') renderFuelNormsTable();
                if (typeof refreshUI === 'function') refreshUI();
            });
        }
    } else {
        bindCarPharmacyRosterUi();
    }

    // Kalendarni ko'rsatish — UI darhol, og'ir so'rovlar fon
    renderCalendar();
    renderDriverTabs();
    refreshUI();
    {
        const st0 = (window.VMOffice && VMOffice.gpsStatus) || {};
        if (hasGpsConfig() || st0.configured || st0.lastSync || Number(st0.fetched || 0) > 0) {
            setGpsUi(st0.running ? 'sync' : 'on', st0.running ? 'Yuklanmoqda' : 'Tayyor');
            updateGpsLastSyncUi(st0.lastSync, st0.running, st0);
        } else {
            setGpsUi('off');
        }
    }
    // Server sync bor — brauzer GPS raqamlarini qayta yozmasin
    if (!window.VMOffice) refreshDayKm(STATE.currentDate);
    
    // ── Avtomatik GPS (bootstrap dan keyin, kechiktirmasdan) ───────────────
    setTimeout(async () => {
        const todayStr = dateStr(new Date());
        const st = (window.VMOffice && VMOffice.gpsStatus) || {};
        let serverGps = !!(st.configured || st.lastSync || Number(st.fetched || 0) > 0);
        updateGpsLastSyncUi(st.lastSync, st.running, st);
        if (serverGps || hasGpsConfig()) setGpsUi(st.running ? 'sync' : 'on');
        await pollServerGpsStatus(true);
        // Bugun bo'sh/qisman — serverni darhol uyg'otamiz
        const todayCars = STATE.data[todayStr] ? Object.keys(STATE.data[todayStr]).length : 0;
        const fleetN = (typeof DRIVERS !== 'undefined' && DRIVERS.length) ? DRIVERS.length : 23;
        if ((serverGps || hasGpsConfig()) && todayCars < fleetN) {
            setGpsUi(todayCars ? 'partial' : 'sync', todayCars ? (todayCars + '/' + fleetN) : 'Yuklanmoqda');
            if (!todayCars) {
                showToast('Kunlik GPS yuklanmoqda…', 'info');
            }
            await pollServerGpsStatus(true);
            try {
                await nudgeServerGpsSync({
                    configured: serverGps || hasGpsConfig(),
                    fetched: todayCars,
                    total: fleetN,
                    lastSync: st.lastSync || '',
                    lastDate: todayStr,
                    running: !!st.running
                });
            } catch (_) {}
        }
        startGpsAutoSync();
    }, 50);

    // ── Kalendar navigatsiya + Topbar sana / haydovchi navigatsiyasi ──
    document.getElementById('cal-prev')?.addEventListener('click', () => {
        CAL.m--; if (CAL.m < 0) { CAL.m = 11; CAL.y--; }
        renderCalendar();
    });
    document.getElementById('cal-next')?.addEventListener('click', () => {
        CAL.m++; if (CAL.m > 11) { CAL.m = 0; CAL.y++; }
        renderCalendar();
    });

    const stepSelectedDate = (delta) => {
        const cur = STATE.currentDate || dateStr(new Date());
        const d = new Date(cur + 'T00:00:00');
        if (Number.isNaN(d.getTime())) return;
        d.setDate(d.getDate() + delta);
        const next = dateStr(d);
        const today = dateStr(new Date());
        if (next > today) return;
        CAL.y = d.getFullYear();
        CAL.m = d.getMonth();
        selectDate(next);
    };
    document.getElementById('tb-date-prev')?.addEventListener('click', () => stepSelectedDate(-1));
    document.getElementById('tb-date-next')?.addEventListener('click', () => stepSelectedDate(1));
    document.getElementById('tb-date-today')?.addEventListener('click', () => {
        const d = new Date();
        CAL.y = d.getFullYear();
        CAL.m = d.getMonth();
        selectDate(dateStr(d));
    });
    document.getElementById('tb-date-pill')?.addEventListener('click', () => {
        document.getElementById('cal-grid')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    document.getElementById('tb-gps-pill')?.addEventListener('click', () => {
        document.getElementById('btn-gps-sync-2')?.click();
    });

    const stepDriver = (delta) => {
        if (!Array.isArray(DRIVERS) || !DRIVERS.length) return;
        const idx = DRIVERS.findIndex(d => d.car === STATE.currentCar);
        const nextIdx = ((idx < 0 ? 0 : idx) + delta + DRIVERS.length) % DRIVERS.length;
        selectDriver(DRIVERS[nextIdx].car);
    };
    document.getElementById('btn-drv-prev')?.addEventListener('click', () => stepDriver(-1));
    document.getElementById('btn-drv-next')?.addEventListener('click', () => stepDriver(1));
    document.getElementById('btn-drv-map')?.addEventListener('click', () => {
        document.getElementById('map-frame')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });

    // ── Fayl yuklash ──────────────────────────────────────
    const fileInput = document.getElementById('file-input');
    fileInput?.addEventListener('change', e => {
        if (e.target.files.length) handleFileDrop(e.target.files);
        e.target.value = '';
    });

    // ── Excel tugmalari ───────────────────────────────────
    document.getElementById('btn-excel-upload')?.addEventListener('click',   () => fileInput?.click());
    document.getElementById('btn-excel-upload-2')?.addEventListener('click', () => fileInput?.click());
    document.getElementById('btn-excel-export')?.addEventListener('click', () => exportDayExcel());

    async function quickServerGpsRefresh() {
        if (STATE.gpsSyncBusy || STATE.gpsNudgeBusy) {
            showToast('GPS yangilanmoqda — biroz kuting', 'info');
            return;
        }
        const today = dateStr(new Date());
        const dateVal = STATE.currentDate || today;
        STATE.gpsSyncBusy = true;
        setGpsUi('sync', 'Yangilanmoqda…');
        showToast('GPS yangilanmoqda…', 'info');
        try {
            let rounds = 0;
            let partial = true;
            let lastRes = null;
            while (rounds < 40 && partial) {
                rounds += 1;
                lastRes = await vmApi('/api/office/gps/sync', {
                    method: 'POST',
                    body: JSON.stringify({
                        date: dateVal,
                        force: rounds === 1,
                        habit: false
                    })
                });
                if (lastRes && lastRes.busy) {
                    await sleepMs(800);
                    continue;
                }
                const fetched = Number((lastRes && (lastRes.fetched != null ? lastRes.fetched : lastRes.cars)) || 0);
                const total = Number((lastRes && lastRes.total) || 0) || Math.max(fetched, 1);
                partial = !!(lastRes && lastRes.partial) || (total > 0 && fetched < total);
                if (partial) await sleepMs(300);
            }
            const res = lastRes || {};
            const kmN = Number((res && res.kmRefresh && res.kmRefresh.updated) || 0);
            const samples = (res && res.kmRefresh && res.kmRefresh.samples) || [];
            await pollServerGpsStatus(true);
            if (window.VMOffice) {
                await VMOffice.loadReportIfNeeded(dateVal, true);
                refreshUI({ deferMap: true });
                VMOffice.renderFleetBoard();
            }
            if (kmN > 0) {
                const tip = samples[0]
                    ? (` · ${samples[0].car}: ${samples[0].old}→${samples[0].new}`)
                    : '';
                showToast('Km yangilandi: ' + kmN + ' mashina' + tip, 'success');
            } else {
                showToast('Sync tugadi', 'success');
            }
        } catch (e) {
            console.warn('quick gps refresh:', e);
            showToast(String((e && e.message) || e || 'GPS yangilash xato').slice(0, 120), 'error');
            try { openGpsModal(); } catch (_e) {}
        } finally {
            STATE.gpsSyncBusy = false;
            try { await pollServerGpsStatus(false); } catch (_e) {}
        }
    }

    // ── GPS modal (openGpsModal yuqorida — darhol ochiladi) ─────────
    document.getElementById('btn-gps-sync-2')?.addEventListener('click', () => {
        // YANGILASH: serverda GPS bor bo'lsa to'g'ridan sync (modal ochmasdan)
        if (hasGpsConfig()) {
            quickServerGpsRefresh();
            return;
        }
        openGpsModal();
    });

    const yday = () => {
        const d = new Date();
        d.setDate(d.getDate() - 1);
        return dateStr(d);
    };
    document.getElementById('gps-date-yesterday')?.addEventListener('click', () => {
        const el = document.getElementById('gps-date');
        if (el) el.value = yday();
    });
    document.getElementById('gps-date-today')?.addEventListener('click', () => {
        const el = document.getElementById('gps-date');
        if (el) el.value = dateStr(new Date());
    });

    // Modal ichida sozlamalarni ochish (majburiy ochish uchun headerdagi ikonka orqali yozsa bo'ladi, biz ulanish tugmasiga e'tibor qaratamiz)

    // GPS ulanish tugmasi
    document.getElementById('btn-gps-connect')?.addEventListener('click', async () => {
        const host  = document.getElementById('gps-host')?.value.trim();
        const user  = document.getElementById('gps-user')?.value.trim();
        const pass  = document.getElementById('gps-password')?.value.trim();
        const token = (document.getElementById('gps-token')?.value || '').replace(/\s+/g, '').trim();
        const date  = document.getElementById('gps-date')?.value;
        const prev = STATE.gpsConfig || {};
        if (!date) { showToast('Sanani kiriting!', 'warn'); return; }
        if (!user && !token && !prev.hasToken && !prev.hasPassword) {
            showToast('Login yoki Token kiriting!', 'warn');
            return;
        }
        if (user && !pass && !token && !prev.hasPassword && !prev.hasToken) {
            showToast('Parol yoki token kiriting!', 'warn');
            return;
        }

        // Maxfiy maydonlar faqat serverga yuboriladi, localStorage ga yozilmaydi
        const forServer = { host, user, password: pass || '', token: token || '' };
        try {
            await saveGpsConfigToServer(forServer);
        } catch (e) {}
        // Brauzer fallback uchun shu sessiyadagi login ma'lumotini beramiz
        await syncFromGPS(date, forServer, { force: true });
    });

    // ── Chop etish / PDF ──────────────────────────────────
    document.getElementById('btn-print')?.addEventListener('click', () => {
        downloadPdfReport();
    });

    // ── Sozlamalar modal ──────────────────────────────────
    document.getElementById('btn-settings')?.addEventListener('click', () => {
        renderFuelNormsTable();
        document.getElementById('modal-settings').classList.add('open');
    });

    // Yoqilg'i normalarini saqlash
    document.getElementById('btn-save-settings')?.addEventListener('click', async () => {
        document.querySelectorAll('[data-fuel-car]').forEach(row => {
            const car   = row.dataset.fuelCar;
            const gas   = parseUiDecimal(row.querySelector('.fuel-gas')?.value, 14);
            const ben   = parseUiDecimal(row.querySelector('.fuel-ben')?.value, 12);
            if (!STATE.fuelNorms[car]) STATE.fuelNorms[car] = {};
            STATE.fuelNorms[car].gas    = gas;
            STATE.fuelNorms[car].benzin = ben;
        });
        saveAll();
        let ok = true;
        if (window.VMOffice && typeof VMOffice.saveDashboardSettings === 'function') {
            ok = await VMOffice.saveDashboardSettings(STATE.fuelNorms);
        }
        showToast(ok ? '✅ Sozlamalar bazaga saqlandi!' : '⚠️ Lokal saqlandi, server xato', ok ? 'success' : 'warn');
        document.getElementById('modal-settings').classList.remove('open');
    });

    // ── Export JSON ───────────────────────────────────────
    document.getElementById('btn-export-json')?.addEventListener('click', () => {
        const payload = JSON.stringify({
            data: STATE.data,
            history: STATE.history,
            fuelNorms: STATE.fuelNorms,
            gpsConfig: gpsConfigSafe(STATE.gpsConfig)
        }, null, 2);
        const blob = new Blob([payload], { type: 'application/json' });
        const url  = URL.createObjectURL(blob);
        const a    = document.createElement('a');
        a.href = url;
        a.download = `vaksinamed_backup_${dateStr(new Date())}.json`;
        a.click(); URL.revokeObjectURL(url);
        showToast('📤 Zaxira fayl yuklab olindi!', 'success');
    });

    // ── Import JSON ───────────────────────────────────────
    const importInput = document.getElementById('import-input');
    document.getElementById('btn-import-json')?.addEventListener('click', () => importInput?.click());
    importInput?.addEventListener('change', e => {
        const file = e.target.files[0]; if (!file) return;
        const reader = new FileReader();
        reader.onload = async ev => {
            try {
                const p = JSON.parse(ev.target.result);
                if (p.data || p.driverData) {
                    const d = p.data || p.driverData || {};
                    Object.assign(STATE.data, d);
                    const dates = p.history || Object.keys(d);
                    dates.forEach(dt => {
                        if (!STATE.history.includes(dt)) STATE.history.push(dt);
                    });
                    if (p.fuelNorms) STATE.fuelNorms = p.fuelNorms;
                    if (p.gpsConfig) STATE.gpsConfig = gpsConfigSafe(p.gpsConfig);
                    saveAll();
                    renderCalendar();
                    renderDriverTabs();
                    refreshUI();
                    showToast('Zaxira yuklandi, serverga sinxronlanmoqda...', 'info');
                    if (p.fuelNorms && window.VMOffice && typeof VMOffice.saveDashboardSettings === 'function') {
                        await VMOffice.saveDashboardSettings(STATE.fuelNorms);
                    }
                    const sync = await syncReportsToServer(dates);
                    showToast(`Zaxira: ${dates.length} kun · server ${sync.ok} ta`, sync.fail ? 'warn' : 'success');
                } else { showToast('Fayl formati noto\'g\'ri!', 'error'); }
            } catch(err) { showToast('JSON o\'qib bo\'lmadi: ' + err.message, 'error'); }
        };
        reader.readAsText(file);
        e.target.value = '';
    });

    // ── Ma'lumotlarni o'chirish ───────────────────────────
    document.getElementById('btn-clear-data')?.addEventListener('click', () => {
        if (confirm('⚠️ Barcha saqlangan ma\'lumotlar o\'chiriladi. Davom etasizmi?')) {
            localStorage.removeItem('vm_gps_v3');
            STATE.data = {}; STATE.history = [];
            STATE.currentDate = dateStr(new Date());
            const now = new Date(); CAL.y = now.getFullYear(); CAL.m = now.getMonth();
            renderCalendar(); renderDriverTabs(); refreshUI();
            showToast('🗑️ Barcha ma\'lumotlar tozalandi.', 'warn');
            document.getElementById('modal-settings').classList.remove('open');
        }
    });

    // ── Xarita turi (Xarita / Sun'iy) & Sig'dirish ──────────
    document.getElementById('dash-layer-seg')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.dash-layer-btn[data-layer]');
        if (!btn || !STATE.map) return;
        const next = btn.getAttribute('data-layer') === 'sat' ? 'sat' : 'street';
        document.querySelectorAll('#dash-layer-seg .dash-layer-btn').forEach((b) => {
            const on = b.getAttribute('data-layer') === next;
            b.classList.toggle('on', on);
            b.style.background = on ? '#fff' : 'transparent';
            b.style.color = on ? '#0b1f3a' : '#5a7190';
            b.style.boxShadow = on ? '0 1px 3px rgba(11,31,58,.1)' : 'none';
        });
        if (next === 'sat') {
            if (!STATE._satLayer) {
                let fails = 0, fellBack = false;
                const gSat = L.tileLayer('https://mt{s}.google.com/vt/lyrs=y&hl=uz&x={x}&y={y}&z={z}', {
                    subdomains: ['0', '1', '2', '3'], maxZoom: 20, maxNativeZoom: 20, attribution: 'Google'
                });
                gSat.on('tileerror', () => {
                    fails++;
                    if (fails >= 6 && !fellBack && STATE.map) {
                        fellBack = true;
                        try { STATE.map.removeLayer(gSat); } catch (_) {}
                        STATE._satLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
                            maxZoom: 20, maxNativeZoom: 18, attribution: 'Esri'
                        });
                        if (STATE._basemap === 'sat') STATE._satLayer.addTo(STATE.map);
                    }
                });
                STATE._satLayer = gSat;
            }
            if (!STATE.map.hasLayer(STATE._satLayer)) STATE._satLayer.addTo(STATE.map);
        } else if (STATE._satLayer && STATE.map.hasLayer(STATE._satLayer)) {
            STATE.map.removeLayer(STATE._satLayer);
        }
        STATE._basemap = next;
        if (STATE.mapGeo && typeof STATE.mapGeo.setTheme === 'function') STATE.mapGeo.setTheme(next);
    });

    document.getElementById('btn-fit-map')?.addEventListener('click', () => {
        if (!STATE.map) return;
        const pts = [];
        if (STATE.mapLine && typeof STATE.mapLine.getLatLngs === 'function') {
            STATE.mapLine.getLatLngs().forEach((ll) => pts.push(ll));
        }
        (STATE.mapMarkers || []).forEach((m) => {
            if (m && typeof m.getLatLng === 'function') pts.push(m.getLatLng());
        });
        if (pts.length) {
            const b = L.latLngBounds(pts);
            if (b.isValid()) STATE.map.fitBounds(b, { padding: [36, 36], maxZoom: 16 });
        }
    });

    // ── Xaritani yangilash ────────────────────────────────
    document.getElementById('btn-refresh-map')?.addEventListener('click', async () => {
        initMap();
        STATE._mapSig = null; // majburiy qayta chizish
        const dd = STATE.currentDate && STATE.data[STATE.currentDate]
            ? STATE.data[STATE.currentDate][STATE.currentCar]
            : null;
        // Trek yo'q bo'lsa — GPS sessiyasi bilan qayta yuklash
        if (dd && (!dd.points || dd.points.length < 2) && window.wialonGPS) {
            showToast('Marshrut GPS dan yuklanmoqda…', 'info');
            if (!wialonGPS.sessionId && STATE.gpsConfig) {
                try { await wialonGPS.login(STATE.gpsConfig); } catch (e) {}
            }
            await ensureTrackPoints(dd);
        }
        await refreshMap(dd && dd.stops ? dd.stops : null, dd && dd.points ? dd.points : null);
        if (dd && ((dd.points && dd.points.length) || (dd.stops && dd.stops.length))) {
            showToast('Xarita yangilandi', 'info');
        } else {
            showToast('Xarita ochildi. Marshrut uchun GPS YUKLASH bosing.', 'info');
        }
    });

    document.getElementById('chk-track-tele')?.addEventListener('change', async (e) => {
        STATE.showTrackTelemetry = !!(e.target && e.target.checked);
        try { localStorage.setItem('vm_show_track_tele', STATE.showTrackTelemetry ? '1' : '0'); } catch (_) {}
        STATE._mapSig = null;
        if (!STATE.showTrackTelemetry) {
            removeBoomerangTelemetry();
            return;
        }
        const dd = STATE.currentDate && STATE.data[STATE.currentDate]
            ? STATE.data[STATE.currentDate][STATE.currentCar]
            : null;
        if (!dd) {
            showToast('Avval kun va avtomobilni tanlang.', 'warn');
            return;
        }
        if (!trackHasTelemetry(dd.points)) {
            showToast('Vaqt/tezlik GPS dan yuklanmoqda…', 'info');
            await ensureTrackPoints(dd, { needTelemetry: true });
        }
        await refreshMap(dd.stops || null, dd.points || null);
        if (!trackHasTelemetry(dd.points)) {
            showToast('Vaqt/tezlik uchun GPS sozlama/sessiya kerak.', 'warn');
        }
    });

    // ── Drag & Drop ───────────────────────────────────────
    const overlay = document.getElementById('drop-overlay');
    let dragN = 0;
    document.addEventListener('dragenter', e => { e.preventDefault(); dragN++; if (overlay) overlay.style.display = 'flex'; });
    document.addEventListener('dragleave', e => { dragN--; if (dragN <= 0) { dragN = 0; if (overlay) overlay.style.display = 'none'; }});
    document.addEventListener('dragover',  e => e.preventDefault());
    document.addEventListener('drop', e => {
        e.preventDefault(); dragN = 0;
        if (overlay) overlay.style.display = 'none';
        if (e.dataTransfer.files.length) handleFileDrop(e.dataTransfer.files);
    });

    // ── Modal backdrop yopish ─────────────────────────────
    document.querySelectorAll('.modal-bg').forEach(m => {
        m.addEventListener('click', e => { if (e.target === m) m.classList.remove('open'); });
    });

    // ── Klaviatura (Escape) ───────────────────────────────
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            document.querySelectorAll('.modal-bg.open').forEach(m => m.classList.remove('open'));
        }
    });
});

// ── Yoqilg'i norma jadvali ─────────────────────────────────
function renderFuelNormsTable() {
    const tbody = document.getElementById('fuel-norms-table');
    if (!tbody) return;
    const disp = (v) => {
        const x = Number(v);
        if (!Number.isFinite(x)) return '';
        return String(x).replace('.', ',');
    };
    tbody.innerHTML = DRIVERS.map(d => {
        const ui = typeof resolveDriver === 'function' ? resolveDriver(d.car, d) : d;
        const norm = STATE.fuelNorms[d.car] || STATE.fuelNorms;
        const gas  = typeof norm === 'object' && norm.gas  !== undefined ? (norm[d.car]?.gas  ?? norm.gas)  : 14;
        const ben  = typeof norm === 'object' && norm.benzin !== undefined ? (norm[d.car]?.benzin ?? norm.benzin) : 12;
        return `<tr data-fuel-car="${d.car}">
            <td style="font-size:13px;font-weight:600;">${ui.shortName}</td>
            <td style="font-size:12px;color:#5a7190;font-family:monospace;">${d.car}</td>
            <td><input class="fuel-gas" type="text" inputmode="decimal" autocomplete="off" value="${disp(gas)}"
                style="width:70px;padding:5px 8px;border:1.5px solid #c5d4e6;border-radius:7px;font-family:inherit;font-size:13px;"></td>
            <td><input class="fuel-ben" type="text" inputmode="decimal" autocomplete="off" value="${disp(ben)}"
                style="width:70px;padding:5px 8px;border:1.5px solid #c5d4e6;border-radius:7px;font-family:inherit;font-size:13px;"></td>
        </tr>`;
    }).join('');
}

function parseUiDecimal(v, fallback) {
    let s = String(v ?? '').trim().replace(/\s/g, '').replace(/\u00a0/g, '');
    if (!s) return fallback;
    if (/^\d+[.,]$/.test(s)) s = s.slice(0, -1);
    else if (/^\d+,\d+$/.test(s)) s = s.replace(',', '.');
    const x = Number(s);
    return Number.isFinite(x) ? x : fallback;
}

// Global funksiyalar (HTML onclick uchun)
window.selectDate   = selectDate;
window.selectDriver = selectDriver;
window.calSelectDate = selectDate;
