'use strict';

const UZ_M = ['Yanvar', 'Fevral', 'Mart', 'Aprel', 'May', 'Iyun', 'Iyul', 'Avgust', 'Sentabr', 'Oktabr', 'Noyabr', 'Dekabr'];
const UZ_M_LOW = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
const MODES = [
  { v: 'gaz', t: 'Gaz' },
  { v: 'benzin', t: 'Benzin' },
  { v: 'aralash', t: 'Aralash' },
  { v: 'dizel', t: 'Dizel' }
];

function normalizeMode(v) {
  const s = String(v || '').toLowerCase();
  if (s === 'gaz' || /газ|метан|cng/.test(s)) return 'gaz';
  if (s === 'benzin' || /бензин/.test(s)) return 'benzin';
  if (s === 'dizel' || /дизel|дизель/.test(s)) return 'dizel';
  if (s === 'aralash' || /смеш|aralash/.test(s)) return 'aralash';
  return v || 'gaz';
}

function modeLabel(v) {
  const m = MODES.find(x => x.v === normalizeMode(v));
  if (m) return m.t;
  return typeof uzUi === 'function' ? uzUi(v) : v;
}
const DOC_KEYS = [
  { k: 'insurance', t: 'Sug\'urta' },
  { k: 'tech', t: 'Texnik ko\'rik' },
  { k: 'ads', t: 'Reklama' },
  { k: 'cylinder', t: 'Gaz ballon sinovi' }
];

const DEFAULT_FLEET = (window.FLEET_BASE && window.FLEET_BASE.length)
  ? window.FLEET_BASE
  : ((typeof FLEET_BASE !== 'undefined' && FLEET_BASE.length) ? FLEET_BASE : []);

const STATE = {
  tab: 'daily',
  month: '',
  car: '',
  dayRep: 1,
  stationFilter: 'all',
  meta: { vehicles: {}, stations: [], docs: {}, firm: {} },
  cars: {},
  gpsKm: {},
  yearMonths: {},
  saveTimer: null,
  metaSaveTimer: null,
  dirty: false,
  /** true faqat writeParams/renderDailyTable dan keyin — bo'sh DOM 269 ni nollamasin */
  formHydrated: false,
  carsOpenPlate: '',
  saveInFlight: false,
  saveQueued: false,
  saveFailCount: 0,
  persistDurable: null,
  persistKind: '',
  heartbeatTimer: null,
  /** Bo‘limlar alohida saqlanadi — boshqa bo‘limni “yo‘lakdan” yozmaslik uchun */
  docsDirty: false,
  vehiclesDirty: false,
  stationsDirty: false,
  firmDirty: false,
  metaRev: 0,
  monthRev: 0
};

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
function n(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  let s = String(v ?? '').trim().replace(/\s/g, '').replace(/\u00a0/g, '');
  if (!s) return 0;
  if (/^[-−–]/.test(s)) {
    const abs = n(s.replace(/^[-−–]+/, ''));
    return abs ? -abs : 0;
  }
  // Yozish jarayoni: "7," / "7." — hali tugallanmagan o'nlik
  if (/^\d+[.,]$/.test(s)) s = s.slice(0, -1);
  // ",5" / ".5"
  else if (/^[.,]\d+$/.test(s)) s = '0' + s.replace(',', '.');
  // 1.516.071,50 / 1.516.071 — kamida 2 ta minglik guruhi (15.456 NI o'zgartirmaslik!)
  else if (/^\d{1,3}(\.\d{3}){2,}(,\d+)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  // 1.516,07 — minglik nuqta + o'nlik vergul
  else if (/^\d{1,3}(\.\d{3})+(,\d+)$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  // 1,516,071.50 yoki 1,516,071 — AQSH minglik (2+ vergul guruhi)
  else if (/^\d{1,3}(,\d{3}){2,}(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
  // 7,6 / 147,996 / 8,01 — o‘nlik vergul (bitta vergul)
  else if (/^\d+,\d+$/.test(s)) s = s.replace(',', '.');
  const x = Number(s);
  return Number.isFinite(x) ? x : 0;
}
function cleanFloat(x) {
  if (!Number.isFinite(x)) return x;
  // faqat float shovqinini olib tashlash (0.62120000002 → 0.6212)
  return Number(Number(x).toPrecision(12));
}
function fmtNum(v) {
  const x = cleanFloat(n(v));
  if (!Number.isFinite(x)) return '';
  if (x === 0) return '0';
  // Masofa / litr / m³ — minglik vergul YO'Q (1172,03). Faqat o'nlik vergul.
  return String(x).replace('.', ',');
}
function fmt(v) { return fmtNum(v); }
/** Summalar (so'm) — minglik NBSP (qatorga tushmasin): 75 600,24 */
function money(v) {
  const x = cleanFloat(n(v));
  if (!Number.isFinite(x)) return '';
  if (x === 0) return '0';
  const neg = x < 0;
  const abs = Math.abs(x);
  const raw = String(abs);
  const parts = raw.split('.');
  const intPart = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
  const frac = parts[1] != null && parts[1] !== '' ? ',' + parts[1] : '';
  return (neg ? '-' : '') + intPart + frac;
}
/** Input value (saqlash/hisob) — nuqta bilan */
function vin(v) {
  if (v == null || v === '') return '';
  const x = cleanFloat(n(v));
  if (!Number.isFinite(x)) return '';
  if (x === 0) return '0';
  return String(x);
}
/** Ekranda ko'rsatish / yozish — vergul bilan; faqat yozilgan aniqlik (7,6 yoki 1,90) */
function vinDisp(v, fracDigits) {
  if (v == null || v === '') return '';
  const x = cleanFloat(n(v));
  if (!Number.isFinite(x)) return '';
  let frac = fracDigits;
  if (frac == null || frac < 0 || !Number.isFinite(frac)) {
    // Aniqlik yozilmagan — son qanday bo'lsa shunday (7.6 → 7,6; ortiqcha 0 yo'q)
    if (x === 0) return '0';
    return String(x).replace('.', ',');
  }
  frac = Math.max(0, Math.min(10, Math.floor(frac)));
  if (x === 0) return frac > 0 ? ('0,' + '0'.repeat(frac)) : '0';
  return x.toFixed(frac).replace('.', ',');
}
/** "1,90" → 2; "7,6" → 1; "7," → null (yozilmoqda); "12" → 0 */
function fracDigitsFromRaw(raw) {
  const s = String(raw ?? '').trim().replace(/\s/g, '');
  if (!s || isTypingDecimal(s)) return null;
  const m = s.match(/[.,](\d+)$/);
  return m ? m[1].length : 0;
}
function rememberDispFrac(bag, key, raw) {
  if (!bag || !key) return;
  const f = fracDigitsFromRaw(raw);
  if (f == null) return;
  if (!bag._dispFrac || typeof bag._dispFrac !== 'object') bag._dispFrac = {};
  bag._dispFrac[key] = f;
}
/** Dastur yozgan qiymat — eski qo'lda yozilgan aniqlik uni yaxlitlab yubormasin (16,732 → «17») */
function forgetDispFrac(bag, keys) {
  if (!bag || !bag._dispFrac || typeof bag._dispFrac !== 'object') return;
  keys.forEach(k => { delete bag._dispFrac[k]; });
}
/** Faqat foydalanuvchi yozgan aniqlik — default bilan 7,6 ni 7,60 qilmaymiz */
function dispFracOf(bag, key) {
  if (!bag || !bag._dispFrac || typeof bag._dispFrac !== 'object') return null;
  const f = bag._dispFrac[key];
  if (f == null || f < 0 || !Number.isFinite(f)) return null;
  return Math.floor(f);
}
/** Eski «hamma maydon 2 xona» iflosini bir marta tozalash */
function clearDispFracInCars(cars) {
  Object.keys(cars || {}).forEach((k) => {
    const car = cars[k];
    if (!car || typeof car !== 'object') return;
    delete car._dispFrac;
    Object.keys(car.days || {}).forEach((d) => {
      if (car.days[d] && typeof car.days[d] === 'object') delete car.days[d]._dispFrac;
    });
  });
}
function purgePollutedDispFracOnce(cars) {
  try {
    if (localStorage.getItem('vm_fuel_disp_frac_v71') === '1') return false;
    localStorage.setItem('vm_fuel_disp_frac_v71', '1');
  } catch (_e) { /* baribir tozalaymiz */ }
  clearDispFracInCars(cars);
  return true;
}
/** Yozish hali tugamaganmi? (7, yoki 7.) — maydonni qayta yozmaslik */
function isTypingDecimal(raw) {
  const s = String(raw ?? '').trim();
  return /^\d*[.,]$/.test(s) || /^[.,]\d*$/.test(s);
}
function daysInMonth(ym) {
  const [y, m] = String(ym).split('-').map(Number);
  return new Date(y, m, 0).getDate();
}
function plateCode(car) {
  const m = String(car).match(/(\d{3})/);
  return m ? m[1] : String(car).slice(-3);
}
function plateCompact(p) {
  return String(p || '').replace(/[\s\/\-_]/g, '').toUpperCase();
}
/** 01A055MA → 01 A055 MA; 01269KMA → 01 269 KMA */
function formatPlateInput(raw) {
  const c = plateCompact(raw);
  let m = c.match(/^(\d{2})([A-Z]\d{3})([A-Z]{2,3})$/);
  if (m) return m[1] + ' ' + m[2] + ' ' + m[3];
  m = c.match(/^(\d{2})(\d{3})([A-Z]{2,3})$/);
  if (m) return m[1] + ' ' + m[2] + ' ' + m[3];
  return String(raw || '').trim().toUpperCase().replace(/\s+/g, ' ');
}
function canonicalPlate(p) {
  const c = plateCompact(p);
  for (const d of DEFAULT_FLEET) {
    if (plateCompact(d.car) === c) return d.car;
  }
  for (const k of Object.keys(STATE.meta.vehicles || {})) {
    if (plateCompact(k) === c) return k;
  }
  return formatPlateInput(p) || String(p || '').trim();
}
function normalizeCarMap(cars) {
  const out = {};
  Object.keys(cars || {}).forEach(k => {
    const canon = canonicalPlate(k);
    const rec = cars[k];
    if (!rec) return;
    if (!out[canon]) {
      out[canon] = Object.assign({}, rec);
      return;
    }
    out[canon] = mergeCarRecs(out[canon], rec);
  });
  return out;
}
function plateDisp(car) {
  return String(car).replace(/^(\d{2})\s+/, '$1/');
}
function gpsKmLookup(dateMap, plate) {
  if (!dateMap) return 0;
  if (n(dateMap[plate]) > 0) return n(dateMap[plate]);
  const compact = plateCompact(plate);
  for (const k of Object.keys(dateMap)) {
    if (n(dateMap[k]) <= 0) continue;
    if (plateCompact(k) === compact) return n(dateMap[k]);
  }
  const code = plateCode(plate);
  if (!code) return 0;
  let hit = null;
  let hits = 0;
  for (const k of Object.keys(dateMap)) {
    if (n(dateMap[k]) <= 0) continue;
    if (plateCode(k) === code) {
      hit = k;
      hits += 1;
      if (hits > 1) return 0;
    }
  }
  return hit ? n(dateMap[hit]) : 0;
}
function monthTitle(ym) {
  if (!ym) return '—';
  const [y, m] = ym.split('-').map(Number);
  return (UZ_M[m - 1] || '') + ' ' + y;
}
function monthLow(ym) {
  const m = Number(String(ym).slice(5, 7));
  return UZ_M_LOW[m - 1] || ym;
}
function todayYmd() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function addDays(ymd, nDays) {
  const d = new Date(ymd + 'T00:00:00');
  d.setDate(d.getDate() + nDays);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
/** Hujjat muddati: YYYY-MM-DD yoki DD.MM.YYYY → YYYY-MM-DD */
function normalizeDueYmd(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/);
  if (m) {
    return m[3] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[1]).padStart(2, '0');
  }
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return '';
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function dueDisp(ymd) {
  const s = normalizeDueYmd(ymd);
  if (!s) return '';
  const p = s.split('-');
  return p.length === 3 ? (p[2] + '.' + p[1] + '.' + p[0]) : s;
}
/** Ekrandagi muddat tugash sanasidan qolgan kun (oy qo'shilmaydi). */
function daysLeft(due) {
  const ymd = normalizeDueYmd(due);
  if (!ymd) return null;
  const a = new Date(todayYmd() + 'T00:00:00');
  const b = new Date(ymd + 'T00:00:00');
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return null;
  return Math.round((b - a) / 86400000);
}
function addMonthsYmd(ymd, months) {
  const base = normalizeDueYmd(ymd) || todayYmd();
  const d = new Date(base + 'T00:00:00');
  if (Number.isNaN(d.getTime())) return todayYmd();
  d.setMonth(d.getMonth() + (n(months) || 0));
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('on'), 2400);
}

function normalizeMeta(meta) {
  const m = meta && typeof meta === 'object' ? meta : {};
  if (Array.isArray(m.docs)) m.docs = {};
  m.vehicles = m.vehicles || {};
  m.stations = m.stations || [];
  m.docs = m.docs || {};
  m.firm = Object.assign({ name: 'VAKSINA HEALTHCARE MChJ', director: '', mechanic: '' }, m.firm || {});
  return m;
}

function vehicleMetaRec(plate) {
  const map = STATE.meta.vehicles || {};
  if (map[plate]) return map[plate];
  const compact = plateCompact(plate);
  for (const k of Object.keys(map)) {
    if (plateCompact(k) === compact) return map[k];
  }
  return {};
}

function vehicleInfo(plate) {
  const base = DEFAULT_FLEET.find(d => d.car === plate) || { car: plate, name: plate, short: plate };
  const extra = vehicleMetaRec(plate);
  const diesel = ['dizel', 'dizel_gaz'].includes(extra.fuelType || base.fuelType);
  const lat = typeof uzUi === 'function' ? uzUi : (s => s);
  return {
    car: plate,
    name: lat(extra.name || base.name),
    short: lat(extra.short || extra.name || base.short),
    brand: extra.brand || base.brand || '',
    card: extra.card || '',
    fuelType: extra.fuelType || base.fuelType || 'mixed',
    gasNorm: extra.gasNorm != null && extra.gasNorm !== '' && n(extra.gasNorm) > 0 ? n(extra.gasNorm) : 12,
    benzinNorm: extra.benzinNorm != null && extra.benzinNorm !== '' && n(extra.benzinNorm) > 0 ? n(extra.benzinNorm) : (diesel ? 10 : 4),
    gasPrice: extra.gasPrice != null && extra.gasPrice !== '' && n(extra.gasPrice) > 0 ? n(extra.gasPrice) : 5200,
    benzinPrice: extra.benzinPrice != null && extra.benzinPrice !== '' && n(extra.benzinPrice) > 0 ? n(extra.benzinPrice) : 11000,
    hidden: DEFAULT_FLEET.some(d => plateCompact(d.car) === plateCompact(plate)) ? false : !!extra.hidden,
    nameHistory: Array.isArray(extra.nameHistory) ? extra.nameHistory : []
  };
}

function ensureVehicleMeta(plate) {
  STATE.meta.vehicles = STATE.meta.vehicles || {};
  if (!STATE.meta.vehicles[plate]) {
    const info = vehicleInfo(plate);
    STATE.meta.vehicles[plate] = {
      name: info.name, short: info.short, brand: info.brand, card: info.card,
      fuelType: info.fuelType, gasNorm: info.gasNorm, benzinNorm: info.benzinNorm,
      gasPrice: info.gasPrice, benzinPrice: info.benzinPrice, hidden: false,
      nameHistory: Array.isArray(info.nameHistory) ? info.nameHistory.slice() : []
    };
  }
  return STATE.meta.vehicles[plate];
}

function fleet() {
  const plates = [];
  const seen = new Set();
  const add = p => {
    const c = plateCompact(p);
    if (seen.has(c)) return;
    seen.add(c);
    if (typeof fleetIsRetired === 'function' && fleetIsRetired(c)) return;
    plates.push(canonicalPlate(p));
  };
  DEFAULT_FLEET.forEach(d => add(d.car));
  Object.keys(STATE.meta.vehicles || {}).forEach(p => add(p));
  return plates.map(vehicleInfo).filter(v => !v.hidden);
}

/** Hisobotlar uchun: park + shu oyda km/yoqilg'i/xarajati bor chiqarilgan yoki yashirilgan mashinalar.
 *  Xarajat qilingan pul yo'qolmasin va oylik jami yillik jamlanma bilan bir xil bo'lsin. */
function reportFleet() {
  const list = fleet();
  const seen = new Set(list.map(f => plateCompact(f.car)));
  const extra = [];
  Object.keys(STATE.cars || {}).slice().forEach(k => {
    const c = plateCompact(k);
    if (!c || seen.has(c)) return;
    seen.add(c);
    const plate = canonicalPlate(k);
    const t = totals(calcCar(getCar(plate)));
    if (!(t.km || t.gasIn || t.benzinIn || t.extra)) return;
    const info = vehicleInfo(plate);
    const tag = ' (chiqarilgan)';
    extra.push(Object.assign({}, info, { retired: true, name: (info.name || plate) + tag, short: (info.short || plate) + tag }));
  });
  return list.concat(extra);
}

function blankCar(info) {
  const v = info || {};
  const diesel = v.fuelType === 'dizel' || v.fuelType === 'dizel_gaz';
  return {
    gasNorm: v.gasNorm != null ? n(v.gasNorm) : 12,
    benzinNorm: v.benzinNorm != null ? n(v.benzinNorm) : (diesel ? 10 : 4),
    odoStart: 0,
    gasStart: 0,
    benzinStart: 0,
    gasPrice: v.gasPrice != null ? n(v.gasPrice) : 5200,
    benzinPrice: v.benzinPrice != null ? n(v.benzinPrice) : 11000,
    mixPct: 70,
    fuelType: v.fuelType || 'mixed',
    changes: [],
    driverChanges: [],
    days: {}
  };
}

function carScore(car) {
  if (!car) return -1;
  let score = 0;
  ['odoStart', 'gasStart', 'benzinStart', 'gasNorm', 'benzinNorm', 'gasPrice', 'benzinPrice', 'mixPct'].forEach(k => {
    if (n(car[k]) > 0) score += 2;
  });
  const days = car.days || {};
  score += Math.min(Object.keys(days).length, 40);
  Object.keys(days).forEach(d => {
    const r = days[d] || {};
    if (n(r.km) || n(r.odo) || n(r.gasIn) || n(r.benzinIn) || n(r.extra)) score += 1;
    if (r.station) score += 1;
  });
  score += (car.changes && car.changes.length) || 0;
  score += (car.driverChanges && car.driverChanges.length) || 0;
  return score;
}

function carHasContent(car) {
  return carScore(car) > 0;
}

function mergeCarRecs(a, b) {
  a = a && typeof a === 'object' ? a : {};
  b = b && typeof b === 'object' ? b : {};
  const preferA = carScore(a) >= carScore(b);
  const base = preferA ? a : b;
  const other = preferA ? b : a;
  const out = Object.assign({}, other, base);
  const days = Object.assign({}, other.days || {});
  Object.keys(base.days || {}).forEach(d => {
    const bd = (base.days || {})[d] || {};
    const od = days[d] || {};
    const bHit = n(bd.km) || n(bd.odo) || n(bd.gasIn) || n(bd.benzinIn) || bd.station;
    const oHit = n(od.km) || n(od.odo) || n(od.gasIn) || n(od.benzinIn) || od.station;
    days[d] = bHit || !oHit ? Object.assign({}, od, bd) : Object.assign({}, bd, od);
  });
  out.days = days;
  return out;
}

function recForPlate(map, plate) {
  if (!map || !plate) return null;
  const compact = plateCompact(plate);
  const hits = [];
  Object.keys(map).forEach(k => {
    if (plateCompact(k) === compact) hits.push(map[k]);
  });
  if (hits.length) {
    let best = hits[0];
    let bestScore = carScore(best);
    for (let i = 1; i < hits.length; i++) {
      const sc = carScore(hits[i]);
      if (sc > bestScore) {
        best = hits[i];
        bestScore = sc;
      }
    }
    return best;
  }
  const code = plateCode(plate);
  if (!code) return null;
  let hit = null;
  let nHits = 0;
  for (const k of Object.keys(map)) {
    if (plateCode(k) === code) {
      hit = map[k];
      nHits += 1;
      if (nHits > 1) return null;
    }
  }
  return hit;
}

function adoptCars(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  fleet().forEach(f => {
    const rec = recForPlate(src, f.car);
    if (rec) out[f.car] = Object.assign({}, rec, { _fromServer: true });
  });
  Object.keys(src).forEach(k => {
    const canon = canonicalPlate(k);
    if (out[canon]) {
      out[canon] = mergeCarRecs(out[canon], src[k]);
      return;
    }
    if (recForPlate(out, k)) return;
    out[canon] = Object.assign({}, src[k], { _fromServer: true });
  });
  return normalizeCarMap(out);
}

function localMonthKey(ym) {
  return 'vm_fuel_month_' + ym;
}

function writeLocalMonth() {
  try {
    localStorage.setItem(localMonthKey(STATE.month), JSON.stringify({
      month: STATE.month,
      savedAt: new Date().toISOString(),
      dirty: !!STATE.dirty,
      cars: carsToSave(),
      meta: STATE.meta
    }));
  } catch (e) {}
}

function readLocalMonth(ym) {
  try {
    const raw = localStorage.getItem(localMonthKey(ym));
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function parseSavedAt(v) {
  if (!v) return 0;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : 0;
}

/** Local faqat saqlanmagan (dirty) o'zgarishlar uchun — aks holda DB ustun. */
function shouldPreferLocalMonth(local, serverCars, serverSavedAt) {
  if (!local || !local.dirty) return false;
  const adopted = adoptCars(serverCars);
  const localCars = (local && local.cars) || {};
  const serverN = Object.keys(adopted).filter(k => carHasContent(adopted[k])).length;
  const localN = Object.keys(localCars).filter(k => carHasContent(localCars[k])).length;
  if (localN === 0) return false;
  if (serverN === 0 && localN > 0) return true;
  const localAt = parseSavedAt(local && local.savedAt);
  const serverAt = parseSavedAt(serverSavedAt);
  if (localAt > 0 && serverAt > 0) return localAt > serverAt + 2000;
  return serverN === 0;
}

function mergeCarMaps(primary, secondary) {
  const out = {};
  Object.keys(primary || {}).forEach(k => {
    const canon = canonicalPlate(k);
    out[canon] = Object.assign({}, primary[k], { _fromServer: true });
  });
  Object.keys(secondary || {}).forEach(k => {
    const rec = secondary[k];
    if (!carHasContent(rec)) return;
    const canon = canonicalPlate(k);
    if (out[canon]) {
      out[canon] = mergeCarRecs(out[canon], rec);
      return;
    }
    out[canon] = Object.assign({}, rec, { _fromServer: true });
  });
  return normalizeCarMap(out);
}

function getCar(plate) {
  const canon = canonicalPlate(plate) || String(plate || '').trim();
  // Bir xil mashina turli yozuvda (01/269 KMA vs 01 269 KMA) — bitta kalitga yig'ish
  if (plate && STATE.cars[plate] && plate !== canon) {
    if (!STATE.cars[canon]) {
      STATE.cars[canon] = STATE.cars[plate];
    } else {
      STATE.cars[canon] = mergeCarRecs(STATE.cars[canon], STATE.cars[plate]);
    }
    delete STATE.cars[plate];
  }
  // Boshqa ixcham dublikatlarni ham yig'ish
  Object.keys(STATE.cars || {}).forEach(k => {
    if (k === canon) return;
    if (plateCompact(k) !== plateCompact(canon)) return;
    STATE.cars[canon] = mergeCarRecs(STATE.cars[canon] || {}, STATE.cars[k]);
    delete STATE.cars[k];
  });
  if (!STATE.cars[canon]) STATE.cars[canon] = blankCar(vehicleInfo(canon));
  if (!STATE.cars[canon].days) STATE.cars[canon].days = {};
  if (!STATE.cars[canon].changes) STATE.cars[canon].changes = [];
  if (!STATE.cars[canon].driverChanges) STATE.cars[canon].driverChanges = [];
  return STATE.cars[canon];
}

function driverOnDay(info, car, day) {
  const lat = typeof uzUi === 'function' ? uzUi : (s => s);
  let name = info.name;
  const ym = String(STATE.month || '').slice(0, 7);
  const hist = Array.isArray(info.nameHistory) ? info.nameHistory.slice() : [];
  hist.sort((a, b) => String(a && a.fromDate || '').localeCompare(String(b && b.fromDate || '')));
  hist.forEach(h => {
    if (!h || !h.name || !h.fromDate) return;
    const fd = String(h.fromDate).slice(0, 10);
    if (fd < ym + '-01') {
      name = lat(h.name);
      return;
    }
    if (ym && fd.startsWith(ym)) {
      const d = n(fd.slice(8, 10));
      if (d && d <= day) name = lat(h.name);
    }
  });
  (car.driverChanges || []).forEach(ch => {
    if (n(ch.day) <= day && ch.name) name = lat(ch.name);
  });
  return name;
}

function dayRow(car, d) {
  const src = (car.days && (car.days[d] || car.days[String(d)])) || {};
  const defMode = car.fuelType === 'dizel' || car.fuelType === 'dizel_gaz'
    ? (car.fuelType === 'dizel' ? 'dizel' : 'gaz')
    : (car.fuelType === 'benzin' ? 'benzin' : 'gaz');
  return {
    km: n(src.km),
    gasKm: src.gasKm != null && src.gasKm !== '' ? n(src.gasKm) : null,
    odo: n(src.odo),
    mode: normalizeMode(src.mode || defMode),
    station: src.station || '',
    gasIn: n(src.gasIn),
    gasPrice: n(src.gasPrice),
    benzinIn: n(src.benzinIn),
    benzinPrice: n(src.benzinPrice),
    extra: n(src.extra),
    extraWhy: src.extraWhy || '',
    note: src.note || ''
  };
}

function splitDayKm(src, km, mix) {
  const mode = src.mode || 'gaz';
  let gasKm = 0;
  let liqKm = 0;
  const hasGasKm = src.gasKm != null && src.gasKm !== '' && Number.isFinite(n(src.gasKm));
  // Explicit 0 faqat benzin/dizel/aralash uchun — gaz rejimida 0 = kiritilmagan
  const treatUnset = hasGasKm && n(src.gasKm) === 0 && mode === 'gaz';
  if (hasGasKm && !treatUnset) {
    gasKm = Math.max(0, Math.min(km, n(src.gasKm)));
    liqKm = Math.max(0, km - gasKm);
  } else if (mode === 'gaz') {
    gasKm = km;
    liqKm = 0;
  } else if (mode === 'benzin' || mode === 'dizel') {
    gasKm = 0;
    liqKm = km;
  } else if (mode === 'aralash') {
    const pct = Math.max(0, Math.min(100, n(mix) || 70));
    gasKm = km * pct / 100;
    liqKm = km - gasKm;
  }
  return { gasKm, liqKm };
}

function applyChanges(car, d, field, fallback) {
  let val = fallback;
  (car.changes || []).forEach(ch => {
    if (n(ch.day) <= d && ch.field === field) val = n(ch.value);
  });
  return val;
}

/** Yuqoridagi norma/narx → kunlik qatorlar (o'rtasidagi changes zanjiri bilan) */
function syncDayPricesFromCar(car) {
  if (!car) return false;
  let changed = false;
  const dim = daysInMonth(STATE.month);
  for (let d = 1; d <= dim; d++) {
    const row = ensureDay(car, d);
    const gp = applyChanges(car, d, 'gasPrice', n(car.gasPrice));
    const bp = applyChanges(car, d, 'benzinPrice', n(car.benzinPrice));
    if (n(row.gasPrice) !== n(gp)) { row.gasPrice = gp; changed = true; }
    if (n(row.benzinPrice) !== n(bp)) { row.benzinPrice = bp; changed = true; }
  }
  return changed;
}

/**
 * Spidometr oy boshi + kunlik km → spidometr ustuni.
 * force=true: oy boshi o‘zgaganda eski noto‘g‘ri qiymatlarni ham qayta yozadi.
 * Qo‘lda yozilgan (odoSrc=user) force bo‘lmasa saqlanadi.
 * Misol: odoStart=26000, 2-kun km=13.36 → spidometr=26013.36
 */
function syncOdoChainFromKm(car, opts) {
  if (!car) return false;
  opts = opts || {};
  const force = !!opts.force;
  let prev = n(car.odoStart);
  if (!(prev > 0)) return false;
  let changed = false;
  const dim = daysInMonth(STATE.month);
  for (let d = 1; d <= dim; d++) {
    const row = ensureDay(car, d);
    const km = n(row.km);
    const odo = n(row.odo);
    const manual = row.odoSrc === 'user';
    // Eski xato: spidometr oy boshidan kichik (15.36 vs 26000)
    const bogus = odo > 0 && prev > 1000 && odo + 0.05 < prev;

    if (manual && odo > 0 && !force && !bogus) {
      prev = odo;
      continue;
    }

    if (km > 0) {
      const next = cleanFloat(prev + km);
      if (n(row.odo) !== next) {
        row.odo = next;
        row.odoSrc = manual && !force && !bogus ? 'user' : 'auto';
        changed = true;
      }
      prev = next;
    } else if (!force && odo > 0 && !bogus) {
      prev = odo;
    } else if ((force || bogus) && odo > 0 && !manual) {
      row.odo = 0;
      if (row.odoSrc === 'auto') delete row.odoSrc;
      changed = true;
    }
  }
  return changed;
}

function syncAllCarsDayPrices() {
  let changed = false;
  Object.keys(STATE.cars || {}).forEach(plate => {
    if (syncDayPricesFromCar(STATE.cars[plate])) changed = true;
  });
  return changed;
}

function calcCar(car) {
  const dim = daysInMonth(STATE.month);
  let odoPrev = n(car.odoStart);
  let gasR = n(car.gasStart);
  let benR = n(car.benzinStart);
  const rows = [];
  for (let d = 1; d <= dim; d++) {
    const src = dayRow(car, d);
    // Yuqori forma + "Norma/narx o'zgarishi" zanjiri asosiy manba
    const gasPrice = applyChanges(car, d, 'gasPrice', n(car.gasPrice)) || n(src.gasPrice);
    const benPrice = applyChanges(car, d, 'benzinPrice', n(car.benzinPrice)) || n(src.benzinPrice);
    const gasNorm = applyChanges(car, d, 'gasNorm', n(car.gasNorm));
    const benNorm = applyChanges(car, d, 'benzinNorm', n(car.benzinNorm));
    const mix = applyChanges(car, d, 'mixPct', n(car.mixPct) || 70);
    let km = n(src.km);
    if (!km && src.odo > 0 && odoPrev > 0 && src.odo >= odoPrev) {
      km = src.odo - odoPrev;
    }
    const odoBeg = odoPrev > 0 ? cleanFloat(odoPrev) : 0;
    if (src.odo > 0) odoPrev = src.odo;
    else if (km > 0 && odoPrev > 0) odoPrev = odoPrev + km;
    const split = splitDayKm(src, km, mix);
    let gasUsed = 0, benUsed = 0;
    if (km > 0) {
      gasUsed = split.gasKm * gasNorm / 100;
      benUsed = split.liqKm * benNorm / 100;
    }
    gasR = cleanFloat(gasR + src.gasIn - gasUsed);
    benR = cleanFloat(benR + src.benzinIn - benUsed);
    rows.push({
      d, km, gasKm: split.gasKm, liqKm: split.liqKm,
      odo: src.odo, odoBeg, mode: src.mode, station: src.station,
      mixPct: clampMixPct(mix),
      gasIn: src.gasIn, gasPrice, gasSum: cleanFloat(src.gasIn * gasPrice),
      benzinIn: src.benzinIn, benzinPrice: benPrice, benzinSum: cleanFloat(src.benzinIn * benPrice),
      gasUsed: cleanFloat(gasUsed), benUsed: cleanFloat(benUsed), gasR, benR, gasNorm, benNorm,
      extra: src.extra, extraWhy: src.extraWhy, note: src.note
    });
  }
  return rows;
}

function totals(rows) {
  const t = {
    km: 0, gasKm: 0, liqKm: 0, gasIn: 0, benzinIn: 0,
    gasUsed: 0, benUsed: 0, gasSum: 0, benzinSum: 0, extra: 0, gasR: 0, benR: 0, odo: 0
  };
  rows.forEach(r => {
    t.km += r.km; t.gasKm += n(r.gasKm); t.liqKm += n(r.liqKm);
    t.gasIn += r.gasIn; t.benzinIn += r.benzinIn;
    t.gasUsed += r.gasUsed; t.benUsed += r.benUsed;
    t.gasSum += r.gasSum; t.benzinSum += r.benzinSum; t.extra += r.extra;
    if (r.odo > t.odo) t.odo = r.odo;
  });
  t.cost = t.gasSum + t.benzinSum + t.extra;
  if (rows.length) { t.gasR = rows[rows.length - 1].gasR; t.benR = rows[rows.length - 1].benR; }
  return t;
}

function carHasWarn(plate) {
  const car = STATE.cars[plate];
  if (!car) return false;
  const rows = calcCar(car);
  const empty = rows.every(r => !r.km && !r.gasIn && !r.benzinIn);
  const gpsDays = Object.keys(STATE.gpsKm).filter(dt => gpsKmLookup(STATE.gpsKm[dt], plate) > 0);
  if (gpsDays.length && empty) return true;
  if (rows.some(r => r.gasR < -0.05 || r.benR < -0.05)) return true;
  return false;
}

function setSaveStatus(text, kind) {
  const st = document.getElementById('save-st');
  if (!st) return;
  st.textContent = text;
  st.classList.remove('ok', 'warn', 'err', 'busy');
  if (kind) st.classList.add(kind);
}

function markDirty() {
  if (window.VM_USER && window.VM_USER.role === 'viewer') {
    STATE.dirty = false;
    return;
  }
  STATE.dirty = true;
  setSaveStatus('Saqlanmoqda…', 'busy');
  clearTimeout(STATE.saveTimer);
  STATE.saveTimer = setTimeout(() => { saveMonth().catch(() => {}); }, 800);
}

/** Yozilayotgan o'nlik (7,) — avto-saqlashni to'xtatish, maydonni buzmaslik */
function markTypingPause() {
  if (window.VM_USER && window.VM_USER.role === 'viewer') {
    STATE.dirty = false;
    return;
  }
  STATE.dirty = true;
  clearTimeout(STATE.saveTimer);
  STATE.saveTimer = null;
  setSaveStatus('Yozilmoqda…', 'busy');
}

function isParamInputFocused() {
  const ae = document.activeElement;
  return !!(ae && ae.getAttribute && ae.getAttribute('data-p') && ae.getAttribute('data-p') !== 'fuelType');
}

function isDailyInputFocused() {
  const ae = document.activeElement;
  return !!(ae && ae.closest && ae.closest('#daily-body') && ae.getAttribute('data-f'));
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function rememberPersistInfo(d) {
  if (!d || typeof d !== 'object') return;
  if (typeof d.durable === 'boolean') STATE.persistDurable = d.durable;
  if (d.persist) STATE.persistKind = String(d.persist);
}

function buildFuelMonthPayload() {
  flushFormToState();
  syncAllCarsDayPrices();
  Object.keys(STATE.cars || {}).forEach(k => syncParamsToMeta(k, STATE.cars[k]));
  return {
    month: STATE.month,
    cars: carsToSave({ skipFlush: true }),
    baseRev: Number(STATE.monthRev || 0) || 0
  };
}

function rememberMonthRev(d, data) {
  const rev = Number(
    (d && d.rev) ||
    (data && data.rev) ||
    (d && d.data && d.data.rev) ||
    0
  );
  if (rev > 0 || (d && typeof d.rev === 'number')) {
    STATE.monthRev = rev;
  }
}

/** Sahifa yopilganda — serverga keepalive POST + local zaxira */
function flushSaveKeepalive() {
  try {
    if (!STATE.month) return;
    const payload = buildFuelMonthPayload();
    writeLocalMonth();
    if (!STATE.dirty && !STATE.saveQueued) return;
    fetch('/api/office/fuel/month', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true
    }).catch(() => {});
  } catch (_e) { /* ignore */ }
}

async function saveMonth(opts) {
  opts = opts || {};
  if (window.VM_USER && window.VM_USER.role === 'viewer') {
    STATE.dirty = false;
    STATE.saveQueued = false;
    setSaveStatus('Faqat ko‘rish', 'ok');
    return;
  }
  if (STATE.saveInFlight) {
    STATE.saveQueued = true;
    return;
  }
  STATE.saveInFlight = true;
  clearTimeout(STATE.saveTimer);
  const maxAttempts = opts.attempts || 3;
  let lastErr = null;
  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const payload = buildFuelMonthPayload();
        writeLocalMonth();
        setSaveStatus(attempt > 1 ? ('Qayta urinish ' + attempt + '…') : 'Serverga yozilmoqda…', 'busy');
        const d = await vmApi('/api/office/fuel/month', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        rememberPersistInfo(d);
        rememberMonthRev(d);
        // MUHIM: oy saqlash meta (hujjat/norma/karta) ni UMUMAN yozmaydi.
        // Aks holda kunlik saqlash eski meta bilan hujjat/normani qaytarardi.
        Object.keys(STATE.cars || {}).forEach(k => {
          STATE.cars[k]._fromServer = true;
          delete STATE.cars[k]._replaceDays;
        });
        STATE.dirty = false;
        STATE.saveFailCount = 0;
        STATE.yearMonths = {};
        writeLocalMonth();
        const where = d.durable === false
          ? ' (lokal fayl — DATABASE_URL tekshiring)'
          : (d.durable ? ' · DB' : '');
        const verified = d.verified ? ' ✓' : '';
        const staleNote = d.staleSkipped ? ' · birlashtirildi' : '';
        setSaveStatus('Saqlandi ' + (d.savedAt || '') + where + verified + staleNote, d.durable === false ? 'warn' : 'ok');
        if (STATE.car) {
          // Fokusdagi maydonni qayta yozmaslik — "7," → "7" bo'lib ketmasin
          writeParams({ skipFocused: true });
          if (!isDailyInputFocused() && !isParamInputFocused()) {
            renderDailyTable();
          } else {
            schedulePaintCalc(true);
          }
        }
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        STATE.saveFailCount += 1;
        writeLocalMonth();
        if (attempt < maxAttempts) await sleepMs(400 * attempt);
      }
    }
    if (lastErr) {
      setSaveStatus((lastErr.message || 'Saqlanmadi') + ' · lokal zaxira bor', 'err');
      toast(lastErr.message || 'Saqlanmadi — internetni tekshiring');
    }
  } finally {
    STATE.saveInFlight = false;
    if (STATE.saveQueued) {
      STATE.saveQueued = false;
      if (STATE.dirty) markDirty();
    }
  }
}

function docsRecForPlate(plate) {
  const map = STATE.meta.docs || {};
  if (!plate) return {};
  if (map[plate]) return map[plate];
  const compact = plateCompact(plate);
  for (const k of Object.keys(map)) {
    if (plateCompact(k) === compact) return map[k];
  }
  return {};
}

function ensureDocsRec(plate) {
  STATE.meta.docs = STATE.meta.docs || {};
  const canon = canonicalPlate(plate) || String(plate || '').trim();
  if (!canon) return null;
  if (!STATE.meta.docs[canon]) {
    const existing = docsRecForPlate(canon);
    STATE.meta.docs[canon] = existing && Object.keys(existing).length
      ? Object.assign({}, existing)
      : {};
  }
  // Dublikat kalitlarni yig'ish
  Object.keys(STATE.meta.docs).forEach((k) => {
    if (k === canon) return;
    if (plateCompact(k) !== plateCompact(canon)) return;
    const other = STATE.meta.docs[k];
    if (other && typeof other === 'object') {
      STATE.meta.docs[canon] = mergeDocPlateRecs(STATE.meta.docs[canon], other);
    }
    delete STATE.meta.docs[k];
  });
  return STATE.meta.docs[canon];
}

function mergeDocPlateRecs(a, b) {
  // a = asosiy (canonical / foydalanuvchi yozuvi), b = dublikat
  // b faqat BO'SH maydonni to'ldiradi — keyingi sanani "yutkazib" 2027→2028 qilmasin
  const out = Object.assign({}, a || {});
    DOC_KEYS.forEach((dk) => {
      const k = dk.k;
      const ar = (a && a[k]) || {};
      const br = (b && b[k]) || {};
      const aDue = normalizeDueYmd(ar.due);
      const bDue = normalizeDueYmd(br.due);
      const due = aDue || bDue;
      const months = n(ar.months) > 0 ? n(ar.months) : (n(br.months) > 0 ? n(br.months) : 12);
      if (due || aDue === '' || bDue === '' || n(ar.months) || n(br.months)) {
        out[k] = { due, months };
      }
    });
  return out;
}

/** Plate kalitlarini bir xil ko'rinishga keltirish (01/331 vs 01 331). */
function normalizeDocsMap() {
  const map = STATE.meta.docs;
  if (!map || typeof map !== 'object') {
    STATE.meta.docs = {};
    return false;
  }
  const groups = {};
  Object.keys(map).forEach((k) => {
    const rec = map[k];
    if (!rec || typeof rec !== 'object') return;
    const canon = canonicalPlate(k) || String(k || '').trim();
    if (!canon) return;
    const ck = plateCompact(canon);
    if (!groups[ck]) groups[ck] = [];
    groups[ck].push({ key: k, canon, rec });
  });
  const out = {};
  let changed = false;
  Object.keys(groups).forEach((ck) => {
    const items = groups[ck];
    // Fleet canonical kalit asosiy — foydalanuvchi yozuvi shu yerda
    const primary = items.find((it) => it.key === it.canon) || items[0];
    let merged = Object.assign({}, primary.rec);
    items.forEach((it) => {
      if (it.key === primary.key) return;
      merged = mergeDocPlateRecs(merged, it.rec);
      changed = true;
    });
    if (primary.key !== primary.canon) changed = true;
    if (items.length > 1) changed = true;
    // Due larni normalizatsiya — hisoblash bir xil bo'lsin
    DOC_KEYS.forEach((dk) => {
      const block = merged[dk.k];
      if (!block || typeof block !== 'object') return;
      const nd = normalizeDueYmd(block.due);
      if (nd !== String(block.due || '').trim()) changed = true;
      block.due = nd;
    });
    out[primary.canon] = merged;
  });
  STATE.meta.docs = out;
  return changed;
}

/**
 * Seed endi meta.docs ni UMUMAN o'zgartirmaydi.
 * Sabab: bo'sh maydonni seed bilan to'ldirish → keyin mashina/narx saqlanganda
 * eski muddatlar yana serverga yozilib, 5 ta ogohlantirish yana 7 ga qaytardi.
 * Birinchi marta seed kerak bo'lsa — faqat import_docs (qo'lda).
 */
function applyDocsSeedToMeta() {
  return Promise.resolve(false);
}

async function loadAll() {
  STATE.formHydrated = false;
  const now = new Date();
  STATE.month = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
  const mi = document.getElementById('month-input');
  if (mi) mi.value = STATE.month;
  const [meta, month, gps] = await Promise.all([
    vmApi('/api/office/fuel/meta'),
    vmApi('/api/office/fuel/month?month=' + encodeURIComponent(STATE.month)),
    vmApi('/api/office/fuel/gps-km?month=' + encodeURIComponent(STATE.month)).catch(() => ({ days: {} }))
  ]);
  STATE.meta = normalizeMeta(meta.meta);
  normalizeDocsMap();
  STATE.metaRev = Number(STATE.meta.rev || 0) || 0;
  STATE.docsDirty = false;
  try {
    STATE._serverMetaSnapshot = JSON.parse(JSON.stringify(STATE.meta));
  } catch (_e) {
    STATE._serverMetaSnapshot = normalizeMeta(STATE.meta);
  }
  await applyDocsSeedToMeta();
  if (typeof applyFleetNameOverrides === 'function') {
    applyFleetNameOverrides(STATE.meta.vehicles || {});
  }
  if (typeof listenFleetNameOverrides === 'function' && !window._fuelFleetListen) {
    window._fuelFleetListen = true;
    listenFleetNameOverrides(() => {
      renderChips();
      if (STATE.tab === 'cars') renderCars();
      if (STATE.tab === 'journal' && window.VMJournal) window.VMJournal.render();
    });
  }
  const serverCars = (month.data && month.data.cars) || {};
  rememberPersistInfo(month);
  rememberMonthRev(month, month.data);
  if (STATE.persistDurable === false) {
    setSaveStatus('Diqqat: DB emas — lokal fayl', 'warn');
  } else if (STATE.persistDurable === true) {
    setSaveStatus('DB ulangan · ' + (STATE.persistKind || 'postgres'), 'ok');
  }
  const local = readLocalMonth(STATE.month);
  const adopted = adoptCars(serverCars);
  const localCars = (local && local.cars) || {};
  const preferLocal = shouldPreferLocalMonth(local, serverCars, month.data && month.data.savedAt);
  STATE.cars = preferLocal
    ? mergeCarMaps(adoptCars(localCars), adopted)
    : mergeCarMaps(adopted, localCars);
  STATE.cars = normalizeCarMap(STATE.cars);
  if (preferLocal) STATE.dirty = true;
  Object.keys(STATE.cars).forEach(k => { STATE.cars[k]._fromServer = true; });
  if (purgePollutedDispFracOnce(STATE.cars)) STATE.dirty = true;
  if (applyMetaNormsToCars()) STATE.dirty = true;
  if (repairDizelGazFuelTypes()) STATE.dirty = true;
  if (repairCorruptFuelQuantities()) STATE.dirty = true;
  STATE.gpsKm = gps.days || {};
  STATE.dayRep = Math.min(now.getDate(), daysInMonth(STATE.month));
  if (!STATE.car) STATE.car = (fleet()[0] && fleet()[0].car) || '';
  else STATE.car = canonicalPlate(STATE.car) || STATE.car;
  setMonthLabel();
  await autoChainMonth();
  if (syncAllCarsDayPrices()) STATE.dirty = true;
  // Avval UI ni to'ldirish — bo'sh #p-* dan flush → 269 ni nollamasin
  await renderAll();
  STATE.formHydrated = true;
  if (STATE.dirty) {
    clearTimeout(STATE.saveTimer);
    await saveMonth();
  }
}

async function changeMonth(ym) {
  if (!ym) return;
  flushFormToState();
  if (STATE.dirty) await saveMonth();
  STATE.formHydrated = false;
  STATE.month = ym;
  document.getElementById('month-input').value = ym;
  const [month, gps] = await Promise.all([
    vmApi('/api/office/fuel/month?month=' + encodeURIComponent(ym)),
    vmApi('/api/office/fuel/gps-km?month=' + encodeURIComponent(ym)).catch(() => ({ days: {} }))
  ]);
  const serverCars = (month.data && month.data.cars) || {};
  rememberPersistInfo(month);
  rememberMonthRev(month, month.data);
  const local = readLocalMonth(ym);
  const adopted = adoptCars(serverCars);
  const localCars = (local && local.cars) || {};
  const preferLocal = shouldPreferLocalMonth(local, serverCars, month.data && month.data.savedAt);
  STATE.cars = preferLocal
    ? mergeCarMaps(adoptCars(localCars), adopted)
    : mergeCarMaps(adopted, localCars);
  STATE.cars = normalizeCarMap(STATE.cars);
  if (preferLocal) STATE.dirty = true;
  Object.keys(STATE.cars).forEach(k => { STATE.cars[k]._fromServer = true; });
  if (purgePollutedDispFracOnce(STATE.cars)) STATE.dirty = true;
  if (applyMetaNormsToCars()) STATE.dirty = true;
  if (repairDizelGazFuelTypes()) STATE.dirty = true;
  if (repairCorruptFuelQuantities()) STATE.dirty = true;
  STATE.gpsKm = gps.days || {};
  if (STATE.car) STATE.car = canonicalPlate(STATE.car) || STATE.car;
  STATE.dayRep = 1;
  setMonthLabel();
  await autoChainMonth();
  if (syncAllCarsDayPrices()) STATE.dirty = true;
  await renderAll();
  STATE.formHydrated = true;
  if (STATE.dirty) {
    clearTimeout(STATE.saveTimer);
    await saveMonth();
  }
}

function setMonthLabel() {
  const title = monthTitle(STATE.month);
  const el = document.getElementById('month-label');
  if (el) el.textContent = title;
  const lbl = document.getElementById('month-input-label');
  if (lbl) lbl.textContent = title;
  const mi = document.getElementById('month-input');
  if (mi) mi.title = title;
}

function readCarsTableToMeta() {
  if (STATE.tab !== 'cars') return;
  document.querySelectorAll('#panel-cars tr[data-plate]').forEach(tr => {
    const plate = tr.getAttribute('data-plate');
    if (!plate) return;
    const rec = ensureVehicleMeta(plate);
    tr.querySelectorAll('[data-v]').forEach(el => {
      const k = el.getAttribute('data-v');
      if (k === 'name' || k === 'brand' || k === 'card' || k === 'fuelType') {
        // Bo'sh card/brand — mavjud qiymatni o'chirmaymiz (saqlashda ham server himoya qiladi)
        const raw = String(el.value || '');
        if ((k === 'card' || k === 'brand') && !raw.trim() && String(rec[k] || '').trim()) {
          /* keep */
        } else {
          rec[k] = el.value;
        }
      } else if (k === 'mixLiqPct') {
        if (!carNeedsMixLiqPct(plate)) return;
        const raw = String(el.value || '').trim();
        rec.mixLiqPct = raw === '' ? null : clampMixPct(raw);
      } else if (k === 'mixPct') {
        rec.mixPct = clampMixPct(el.value);
      } else {
        const raw = String(el.value || '').trim();
        // Bo'sh katak 0 bo'lib norma/narxni o'chirmasin
        if (!raw && ['gasNorm', 'benzinNorm', 'gasPrice', 'benzinPrice'].includes(k)) return;
        const val = n(el.value);
        if (val <= 0 && n(rec[k]) > 0 && ['gasNorm', 'benzinNorm', 'gasPrice', 'benzinPrice'].includes(k)) return;
        rec[k] = val;
      }
      if (k === 'name') {
        const nm = String(el.value || '').trim();
        rec.short = (typeof fleetShortFromName === 'function' ? fleetShortFromName(nm) : (nm.split(/\s+/).filter(Boolean)[0] || '')) || rec.short;
      }
      if (k === 'gasNorm' || k === 'benzinNorm' || k === 'gasPrice' || k === 'benzinPrice' || k === 'fuelType') {
        getCar(plate)[k] = rec[k];
      }
      if (k === 'mixPct') {
        getCar(plate).mixPct = rec.mixPct;
      }
      if (k === 'mixLiqPct' && carNeedsMixLiqPct(plate)) {
        getCar(plate).mixLiqPct = rec.mixLiqPct;
      }
    });
  });
}

function flushFormToState() {
  readCarsTableToMeta();
  // UI hali chizilmagan: bo'sh inputlar STATE.cars[269] ni 0 qilib yubormasin
  if (!STATE.formHydrated) return;
  if (STATE.car) readParamsIntoCar();
  document.querySelectorAll('#daily-body [data-d][data-f]').forEach(el => {
    const d = el.getAttribute('data-d');
    const f = el.getAttribute('data-f');
    if (!d || !f || !STATE.car) return;
    if (f === 'odoBeg') return;
    const row = ensureDay(getCar(STATE.car), d);
    if (f === 'mode' || f === 'station' || f === 'extraWhy' || f === 'note') {
      row[f] = el.value;
      return;
    }
    rememberDispFrac(row, f, el.value);
    row[f] = n(el.value);
    if ((f === 'km' || f === 'odo') && n(el.value) && row.kmSrc !== 'gps' && row.kmSrc !== 'odo') {
      row.kmSrc = 'user';
    }
  });
}

function stripLocalFlags(car) {
  const out = Object.assign({}, car);
  delete out._fromServer;
  delete out._replaceDays;
  // _dispFrac saqlanadi — "1,90" qayta yuklanganda ham to‘liq ko‘rinsin
  if (out.days && typeof out.days === 'object') {
    const days = {};
    Object.keys(out.days).forEach((d) => {
      days[d] = Object.assign({}, out.days[d]);
    });
    out.days = days;
  }
  return out;
}

function liquidFuelLabel(fuelType) {
  if (fuelType === 'dizel' || fuelType === 'dizel_gaz') return 'DIZEL (l)';
  return 'BENZIN (l)';
}

function syncParamsToMeta(plate, car) {
  if (!plate || !car) return;
  const rec = ensureVehicleMeta(plate);
  // Nol bilan meta ni buzib yubormaslik (269 dublikat muammosi)
  if (n(car.gasNorm) > 0) rec.gasNorm = n(car.gasNorm);
  if (n(car.benzinNorm) > 0) rec.benzinNorm = n(car.benzinNorm);
  if (n(car.gasPrice) > 0) rec.gasPrice = n(car.gasPrice);
  if (n(car.benzinPrice) > 0) rec.benzinPrice = n(car.benzinPrice);
  if (car.fuelType) rec.fuelType = car.fuelType;
  if (car.mixPct != null && car.mixPct !== '' && n(car.mixPct) > 0) rec.mixPct = clampMixPct(car.mixPct);
  if (carNeedsMixLiqPct(plate) && car.mixLiqPct != null && car.mixLiqPct !== '') {
    rec.mixLiqPct = clampMixPct(car.mixLiqPct);
  }
}

/** Meta (Mashina va narx) — faqat bo'sh norma/narx/tipni to'ldirish (oy qiymatini bosib yubormaslik). */
function applyMetaNormsToCars() {
  let changed = false;
  Object.keys(STATE.cars || {}).forEach(plate => {
    const info = vehicleInfo(plate);
    const car = STATE.cars[plate];
    if (!car || !info) return;
    if (n(info.gasNorm) > 0 && !(n(car.gasNorm) > 0)) {
      car.gasNorm = n(info.gasNorm);
      changed = true;
    }
    if (n(info.benzinNorm) > 0 && !(n(car.benzinNorm) > 0)) {
      car.benzinNorm = n(info.benzinNorm);
      changed = true;
    }
    if (n(info.gasPrice) > 0 && !(n(car.gasPrice) > 0)) {
      car.gasPrice = n(info.gasPrice);
      changed = true;
    }
    if (n(info.benzinPrice) > 0 && !(n(car.benzinPrice) > 0)) {
      car.benzinPrice = n(info.benzinPrice);
      changed = true;
    }
    const ft = car.fuelType || info.fuelType || 'mixed';
    if ((car.mixPct == null || car.mixPct === '') && (ft === 'mixed' || ft === 'dizel_gaz')) {
      car.mixPct = 70;
      changed = true;
    }
    if (info.fuelType && !car.fuelType) {
      car.fuelType = info.fuelType;
      changed = true;
    }
  });
  return changed;
}

/** Parkda dizel_gaz bo‘lgan mashinalar (844, 331…) — meta/oyda «dizel» qolib ketganini tuzatish */
function repairDizelGazFuelTypes() {
  let changed = false;
  const want = {};
  (DEFAULT_FLEET || []).forEach((d) => {
    if (d && d.fuelType === 'dizel_gaz' && d.car) want[plateCompact(d.car)] = true;
  });
  // Norma seed bilan mos (fleet yangilanmaguncha ham)
  ['01 844 FKA', '01 331 MLA'].forEach((p) => { want[plateCompact(p)] = true; });

  const fixRec = (rec) => {
    if (!rec || typeof rec !== 'object') return false;
    let ch = false;
    if (rec.fuelType !== 'dizel_gaz') {
      rec.fuelType = 'dizel_gaz';
      ch = true;
    }
    if (!(n(rec.mixPct) > 0) && rec.mixPct !== 0) {
      rec.mixPct = 70;
      ch = true;
    }
    return ch;
  };

  Object.keys(STATE.cars || {}).forEach((plate) => {
    if (!want[plateCompact(plate)]) return;
    if (fixRec(STATE.cars[plate])) changed = true;
  });
  Object.keys((STATE.meta && STATE.meta.vehicles) || {}).forEach((plate) => {
    if (!want[plateCompact(plate)]) return;
    if (fixRec(STATE.meta.vehicles[plate])) changed = true;
  });
  return changed;
}

/** Eski noto'g'ri import: 15.456 → 15456. Sahifa ochilganda avtomatik tuzatadi. */
function repairCorruptFuelQuantities() {
  let changed = false;
  Object.keys(STATE.cars || {}).forEach(plate => {
    const car = STATE.cars[plate];
    if (!car) return;
    const diesel = car.fuelType === 'dizel' || car.fuelType === 'dizel_gaz';
    const gs = sanitizeStartBal(car.gasStart, 'gaz');
    const bs = sanitizeStartBal(car.benzinStart, diesel ? 'dizel' : 'benzin');
    if (n(gs) !== n(car.gasStart)) { car.gasStart = gs; changed = true; }
    if (n(bs) !== n(car.benzinStart)) { car.benzinStart = bs; changed = true; }
    Object.keys(car.days || {}).forEach(d => {
      const row = car.days[d];
      if (!row) return;
      const g = sanitizeDailyFill(row.gasIn, 'gaz');
      const b = sanitizeDailyFill(row.benzinIn, diesel ? 'dizel' : 'benzin');
      if (n(g) !== n(row.gasIn)) { row.gasIn = g; changed = true; }
      if (n(b) !== n(row.benzinIn)) { row.benzinIn = b; changed = true; }
    });
  });
  return changed;
}

function carsToSave(opts) {
  opts = opts || {};
  // skipFlush: saveMonth allaqachon flush + narx sync qilgan — DOM qayta yozmasin
  if (!opts.skipFlush) {
    flushFormToState();
    if (STATE.car) syncDayPricesFromCar(getCar(STATE.car));
  }
  const out = {};
  Object.keys(STATE.cars || {}).forEach(k => {
    const canon = canonicalPlate(k) || k;
    const src = STATE.cars[k];
    if (!src) return;
    const stripped = stripLocalFlags(src);
    if (src._replaceDays) stripped.replaceDays = true;
    if (!out[canon]) {
      out[canon] = stripped;
      return;
    }
    const prev = out[canon];
    out[canon] = Object.assign({}, prev, stripped, {
      days: Object.assign({}, prev.days || {}, stripped.days || {}),
      replaceDays: !!(prev.replaceDays || stripped.replaceDays)
    });
  });
  if (STATE.car) {
    const canon = canonicalPlate(STATE.car) || STATE.car;
    const src = getCar(canon);
    const stripped = stripLocalFlags(src);
    if (src._replaceDays) stripped.replaceDays = true;
    out[canon] = stripped;
  }
  return normalizeCarMap(out);
}

/** Bo'sh / 0 maydon to'ldirilgan qiymatni o'chirmasin (karta/norma/hujjat himoya). */
function mergeMetaPreferFilled(base, overlay) {
  const b = normalizeMeta(base);
  const o = normalizeMeta(overlay);
  const out = normalizeMeta(Object.assign({}, b, o));
  const preferNum = (ovv, bvv, fallback) => {
    const oNum = n(ovv);
    const bNum = n(bvv);
    if (oNum > 0) return oNum;
    if (bNum > 0) return bNum;
    return fallback;
  };
  out.vehicles = Object.assign({}, b.vehicles || {});
  Object.keys(o.vehicles || {}).forEach((plate) => {
    const ov = o.vehicles[plate] || {};
    const bv = out.vehicles[plate] || {};
    out.vehicles[plate] = Object.assign({}, bv, ov, {
      card: String(ov.card || '').trim() || String(bv.card || '').trim(),
      brand: String(ov.brand || '').trim() || String(bv.brand || '').trim(),
      name: String(ov.name || '').trim() || String(bv.name || '').trim() || plate,
      fuelType: String(ov.fuelType || '').trim() || String(bv.fuelType || '').trim() || 'mixed',
      gasNorm: preferNum(ov.gasNorm, bv.gasNorm, 12),
      benzinNorm: preferNum(ov.benzinNorm, bv.benzinNorm, 4),
      gasPrice: preferNum(ov.gasPrice, bv.gasPrice, 5200),
      benzinPrice: preferNum(ov.benzinPrice, bv.benzinPrice, 11000),
      kind: String(ov.kind || '').trim() || String(bv.kind || '').trim(),
      model: String(ov.model || '').trim() || String(bv.model || '').trim(),
      nameHistory: (Array.isArray(ov.nameHistory) && ov.nameHistory.length)
        ? ov.nameHistory
        : (Array.isArray(bv.nameHistory) ? bv.nameHistory : [])
    });
  });
  Object.keys(b.vehicles || {}).forEach((plate) => {
    if (!out.vehicles[plate]) out.vehicles[plate] = b.vehicles[plate];
  });
  out.docs = Object.assign({}, b.docs || {});
  Object.keys(o.docs || {}).forEach((plate) => {
    const ov = o.docs[plate] || {};
    const bv = out.docs[plate] || {};
    const merged = Object.assign({}, bv);
    DOC_KEYS.forEach((dk) => {
      const ob = (ov[dk.k] && typeof ov[dk.k] === 'object') ? ov[dk.k] : {};
      const bb = (bv[dk.k] && typeof bv[dk.k] === 'object') ? bv[dk.k] : {};
      merged[dk.k] = {
        due: String(ob.due || '').trim() || String(bb.due || '').trim(),
        months: n(ob.months) > 0 ? n(ob.months) : (n(bb.months) || 12)
      };
    });
    out.docs[plate] = merged;
  });
  Object.keys(b.docs || {}).forEach((plate) => {
    if (!out.docs[plate]) out.docs[plate] = b.docs[plate];
  });
  return out;
}

function preserveMetaFromServerSnapshot(opts) {
  opts = opts || {};
  if (!STATE._serverMetaSnapshot) return;
  const localDocs = STATE.meta && STATE.meta.docs;
  STATE.meta = mergeMetaPreferFilled(STATE._serverMetaSnapshot, STATE.meta);
  // Hujjat tahriri ketayotganda snapshot eski sanani qayta yozmasin
  if (opts.keepLocalDocs && localDocs && typeof localDocs === 'object') {
    STATE.meta.docs = localDocs;
  }
}

function resolveMetaSections(opts) {
  opts = opts || {};
  if (Array.isArray(opts.sections) && opts.sections.length) {
    return opts.sections.slice();
  }
  const docs = opts.includeDocs === true || STATE.docsDirty === true;
  const stations = opts.stationsOnly === true || opts.includeStations === true || STATE.stationsDirty === true;
  const firm = opts.firmOnly === true || opts.includeFirm === true || STATE.firmDirty === true;
  const vehicles = opts.includeVehicles === true || opts.vehiclesOnly === true || STATE.vehiclesDirty === true;
  const out = [];
  // Faqat tegilgan bo‘lim — boshqasini “yo‘lakdan” yozmaymiz
  if (docs) out.push('docs');
  if (stations) out.push('stations');
  if (firm) out.push('firm');
  if (vehicles) out.push('vehicles');
  // Hech narsa dirty emas — default vehicles yozib yubormaymiz
  // Hujjat-only: vehicles qo‘shilmasin (eski oynadagi norma/kartani qaytarmaslik)
  if (docs && !vehicles && !opts.includeVehicles && !STATE.vehiclesDirty) {
    return out.filter((s) => s !== 'vehicles');
  }
  return out;
}

async function saveMeta(opts) {
  opts = opts || {};
  const sections = resolveMetaSections(opts);
  if (!sections.length) return;
  const want = Object.create(null);
  sections.forEach((s) => { want[s] = true; });

  if (want.vehicles) {
    readCarsTableToMeta();
    // Butun parkni ensureVehicleMeta bilan default norma inventar qilMAYmiz
    Object.keys(STATE.meta.vehicles || {}).forEach((plate) => {
      const rec = STATE.meta.vehicles[plate];
      if (!rec || typeof rec !== 'object') return;
      if (!String(rec.name || '').trim()) rec.name = plate;
      if (typeof fleetNormalizePersonName === 'function') {
        rec.name = fleetNormalizePersonName(rec.name) || rec.name;
      }
      const looksPlate = /^\d{2}\b/.test(String(rec.name || ''));
      const shortNow = String(rec.short || '').trim();
      const wantShort = (typeof fleetShortFromName === 'function' ? fleetShortFromName(rec.name) : '') || rec.name;
      const badShort = !shortNow || (typeof fleetIsPatronymicToken === 'function' && fleetIsPatronymicToken(shortNow));
      if (!looksPlate || badShort) {
        rec.short = wantShort;
      }
    });
  }
  if (want.docs) normalizeDocsMap();

  // Brauzerdagi bo'sh katak serverdagi to'liq kartani o'chirmasin
  preserveMetaFromServerSnapshot({ keepLocalDocs: !!want.docs });

  const payload = {
    baseRev: Number(STATE.metaRev || (STATE.meta && STATE.meta.rev) || 0) || 0
  };
  if (want.vehicles) payload.vehicles = STATE.meta.vehicles || {};
  if (want.stations) {
    payload.stations = STATE.meta.stations || [];
    payload.stationsTouched = true;
  }
  if (want.firm) {
    payload.firm = STATE.meta.firm || {};
    payload.firmTouched = true;
  }
  if (want.docs) {
    payload.docs = STATE.meta.docs || {};
    payload.allowEmptyDocs = true;
    payload.docsTouched = true;
  }

  const d = await vmApi('/api/office/fuel/meta', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
  STATE.meta = normalizeMeta(d.meta || STATE.meta);
  normalizeDocsMap();
  STATE.metaRev = Number(STATE.meta.rev || 0) || 0;
  if (want.docs) STATE.docsDirty = false;
  if (want.vehicles) STATE.vehiclesDirty = false;
  if (want.stations) STATE.stationsDirty = false;
  if (want.firm) STATE.firmDirty = false;
  try {
    STATE._serverMetaSnapshot = JSON.parse(JSON.stringify(STATE.meta));
  } catch (_e) {
    STATE._serverMetaSnapshot = normalizeMeta(STATE.meta);
  }
  if (typeof applyFleetNameOverrides === 'function') {
    applyFleetNameOverrides(STATE.meta.vehicles || {});
  }
  try { writeLocalMonth(); } catch (_e) {}
}

function scheduleMetaSave() {
  clearTimeout(STATE.metaSaveTimer);
  STATE.metaSaveTimer = setTimeout(async () => {
    try {
      STATE.vehiclesDirty = true;
      await saveMeta({ sections: ['vehicles'] });
      const st = document.getElementById('nv-save-st');
      if (st) st.textContent = 'Avto-saqlandi';
    } catch (e) {
      const st = document.getElementById('nv-save-st');
      if (st) st.textContent = e.message || 'Saqlanmadi';
    }
  }, 900);
}

function applyCarField(plate, el) {
  const rec = ensureVehicleMeta(plate);
  const k = el.getAttribute('data-v');
  if (k === 'name' || k === 'brand' || k === 'card' || k === 'fuelType') {
    rec[k] = el.value;
  } else if (k === 'mixLiqPct') {
    if (!carNeedsMixLiqPct(plate)) return;
    rememberDispFrac(rec, k, el.value);
    const raw = String(el.value || '').trim();
    rec.mixLiqPct = raw === '' ? null : clampMixPct(raw);
  } else if (k === 'mixPct') {
    rememberDispFrac(rec, k, el.value);
    rec.mixPct = clampMixPct(el.value);
  } else {
    rememberDispFrac(rec, k, el.value);
    rec[k] = n(el.value);
  }
  if (k === 'name') {
    const nm = String(el.value || '').trim();
    rec.short = (typeof fleetShortFromName === 'function' ? fleetShortFromName(nm) : (nm.split(/\s+/).filter(Boolean)[0] || '')) || rec.short;
  }
  if (k === 'gasNorm' || k === 'benzinNorm' || k === 'gasPrice' || k === 'benzinPrice' || k === 'fuelType' || k === 'mixPct' || k === 'mixLiqPct') {
    const car = getCar(plate);
    if (k === 'mixPct') {
      car.mixPct = rec.mixPct;
    } else if (k === 'mixLiqPct') {
      car.mixLiqPct = rec.mixLiqPct;
    } else {
      car[k] = rec[k];
    }
    if (rec._dispFrac && rec._dispFrac[k] != null) {
      if (!car._dispFrac) car._dispFrac = {};
      car._dispFrac[k] = rec._dispFrac[k];
    }
    if (k === 'gasPrice' || k === 'benzinPrice' || k === 'gasNorm' || k === 'benzinNorm') {
      syncDayPricesFromCar(car);
    }
    markDirty();
  }
}

async function saveCarsMeta() {
  const st = document.getElementById('nv-save-st');
  try {
    readCarsTableToMeta();
    STATE.vehiclesDirty = true;
    await saveMeta({ sections: ['vehicles'] });
    if (typeof applyFleetNameOverrides === 'function') {
      applyFleetNameOverrides(STATE.meta.vehicles || {});
    }
    await saveMonth();
    if (st) st.textContent = 'Saqlandi';
    toast('Haydovchi ismlari va mashina ma\'lumotlari saqlandi');
    renderChips();
    if (STATE.car) writeParams();
    if (STATE.tab === 'journal' && window.VMJournal) window.VMJournal.render();
  } catch (err) {
    if (st) st.textContent = err.message || 'Saqlanmadi';
    toast(err.message || 'Saqlanmadi');
  }
}

function readParamsIntoCar() {
  const car = getCar(STATE.car);
  document.querySelectorAll('[data-p]').forEach(el => {
    const k = el.getAttribute('data-p');
    if (k === 'fuelType') {
      car[k] = el.value;
      return;
    }
    if (k === 'mixLiqPct') {
      if (!carNeedsMixLiqPct(STATE.car)) return;
      rememberDispFrac(car, k, el.value);
      const raw = String(el.value || '').trim();
      car.mixLiqPct = raw === '' ? null : clampMixPct(raw);
      return;
    }
    rememberDispFrac(car, k, el.value);
    if (k === 'mixPct') {
      car.mixPct = clampMixPct(el.value);
      return;
    }
    car[k] = n(el.value);
  });
}

function clampMixPct(v) {
  const x = n(v);
  if (!Number.isFinite(x)) return 70;
  return Math.max(0, Math.min(100, x));
}
/** Faqat 844 va 331 — alohida dizel foizi (gaz bilan bog‘lanmagan) */
function carNeedsMixLiqPct(plate) {
  const c = plateCompact(plate || STATE.car || '');
  return c === plateCompact('01 844 FKA') || c === plateCompact('01 331 MLA');
}
function mixLiqPctValue(car) {
  if (!car) return '';
  if (car.mixLiqPct == null || car.mixLiqPct === '') return '';
  return clampMixPct(car.mixLiqPct);
}

function writeParams(opts) {
  opts = opts || {};
  const skipFocused = !!opts.skipFocused;
  const ae = document.activeElement;
  const car = getCar(STATE.car);
  ['gasNorm','benzinNorm','odoStart','gasStart','benzinStart','gasPrice','benzinPrice','mixPct'].forEach(k => {
    const el = document.getElementById('p-' + k);
    if (!el) return;
    if (skipFocused && ae === el) return;
    if (ae === el && (isTypingDecimal(el.value) || String(el.value || '').endsWith(',') || String(el.value || '').endsWith('.'))) return;
    el.value = (car[k] == null || car[k] === '') ? '' : vinDisp(car[k], dispFracOf(car, k));
  });
  const liqMix = document.getElementById('p-mixLiqPct');
  if (liqMix) {
    if (!(skipFocused && ae === liqMix) && !(ae === liqMix && (isTypingDecimal(liqMix.value) || String(liqMix.value || '').endsWith(',') || String(liqMix.value || '').endsWith('.')))) {
      const liq = mixLiqPctValue(car);
      liqMix.value = liq === '' ? '' : vinDisp(liq, dispFracOf(car, 'mixLiqPct'));
    }
  }
  const ft = document.getElementById('p-fuelType');
  if (ft && ae !== ft) ft.value = car.fuelType || 'mixed';
  applyFuelTypeUi(car.fuelType || 'mixed');
  const info = vehicleInfo(STATE.car);
  document.getElementById('car-title').textContent = plateDisp(info.car) + ' — ' + (info.name || info.short || '');
  const bits = [];
  const last = lastNameHistory(info);
  if (last) {
    bits.push(
      'Buyruq: ' +
      [last.fromDate, last.orderNo ? ('№ ' + last.orderNo) : '', last.orderBasis, last.prevName ? ('oldingi ' + last.prevName) : '']
        .filter(Boolean).join(' · ')
    );
  }
  (car.changes || []).forEach(c => bits.push(c.day + '-kun ' + c.field + '=' + c.value));
  (car.driverChanges || []).forEach(c => {
    const extra = [c.orderNo ? ('№ ' + c.orderNo) : '', c.orderBasis].filter(Boolean).join(' · ');
    bits.push(c.day + '-kundan haydovchi: ' + c.name + (extra ? ' (' + extra + ')' : ''));
  });
  document.getElementById('changes-box').innerHTML = bits.length ? ('Zanjir o\'zgarishlari: ' + bits.map(esc).join(' · ')) : '';
}

function isDieselFuel(ft) {
  return ft === 'dizel' || ft === 'dizel_gaz';
}

function applyFuelTypeUi(ft) {
  ft = ft || 'mixed';
  const showGaz = ft === 'mixed' || ft === 'gaz' || ft === 'dizel_gaz';
  const showLiq = ft === 'mixed' || ft === 'benzin' || ft === 'dizel' || ft === 'dizel_gaz';
  const showMix = ft === 'mixed' || ft === 'dizel_gaz';
  const diesel = isDieselFuel(ft);
  const liqName = diesel ? 'Dizel' : 'Benzin';
  const liqUnit = 'l';

  document.querySelectorAll('.fuel-gaz').forEach(el => { el.style.display = showGaz ? '' : 'none'; });
  document.querySelectorAll('.fuel-liq').forEach(el => { el.style.display = showLiq ? '' : 'none'; });
  document.querySelectorAll('.fuel-mix').forEach(el => { el.style.display = showMix ? '' : 'none'; });
  const showMixLiq = showMix && carNeedsMixLiqPct(STATE.car);
  document.querySelectorAll('.fuel-mix-liq').forEach(el => { el.style.display = showMixLiq ? '' : 'none'; });
  document.querySelectorAll('.col-mix-liq').forEach(el => { el.style.display = showMixLiq ? '' : 'none'; });
  // Jadval class — thead/tbody birga yashiriladi (qayta render surilishiga qarshi)
  const dtable = document.getElementById('daily-table');
  if (dtable) dtable.classList.toggle('hide-mix-liq', !showMixLiq);

  const setLbl = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  setLbl('lbl-benzinNorm', liqName + ' normasi (100 km)');
  setLbl('lbl-benzinStart', liqName + ' oy boshi qoldiq (' + liqUnit + ')');
  setLbl('lbl-benzinPrice', '1 ' + liqUnit + ' ' + liqName.toLowerCase() + ' narxi (so\'m)');
  setLbl('lbl-mixLiqPct', 'Aralashda dizel foizi (%)');
  setLbl('th-liq-in', 'Olingan ' + liqName.toLowerCase() + ' (' + liqUnit + ')');
  setLbl('th-liq-price', '1 ' + liqUnit + ' narxi');
  setLbl('th-liq-sum', liqName + ' summa');
  setLbl('th-liq-used', 'Sarf ' + liqName.toLowerCase());
  setLbl('th-liq-rem', liqName + ' qoldiq');
  setLbl('th-liq-km', liqName + ' km');
  setLbl('th-gas-km', 'Gaz km');
  setLbl('th-mix-gaz', 'Aralash gaz %');
  setLbl('th-mix-liq', 'Aralash dizel %');

  const hint = document.getElementById('fuel-type-hint');
  if (hint) {
    const map = {
      mixed: 'Gaz + benzin: ikkala bo‘lim ham ochiq. Kunlikda «Nimada yurdi» — Gaz / Benzin / Aralash.',
      dizel_gaz: 'Dizel + gaz: gaz va dizel bo‘limlari ochiq. Kunlikda «Nimada yurdi» — Gaz / Dizel / Aralash.',
      gaz: 'Faqat gaz: benzin/dizel maydonlari yashirilgan.',
      benzin: 'Faqat benzin: gaz maydonlari yashirilgan.',
      dizel: 'Faqat dizel: gaz maydonlari yashirilgan. Norma, qoldiq, narx va jadval — dizel uchun.'
    };
    hint.style.display = 'block';
    hint.textContent = map[ft] || '';
  }
}

function modesForCar(car) {
  const ft = (car && car.fuelType) || 'mixed';
  if (ft === 'dizel') return MODES.filter(m => m.v === 'dizel');
  if (ft === 'benzin') return MODES.filter(m => m.v === 'benzin');
  if (ft === 'gaz') return MODES.filter(m => m.v === 'gaz');
  if (ft === 'dizel_gaz') return MODES.filter(m => m.v === 'gaz' || m.v === 'dizel' || m.v === 'aralash');
  return MODES.filter(m => m.v !== 'dizel');
}

const VCLASS = {
  car: { t: 'Yengil', hint: 'Yengil avtomobillar (Cobalt, Lacetti, Onix)' },
  mini: { t: 'Mini yuk', hint: 'Kichik bortli yuk mashinalari (Labo, Changan)' },
  van: { t: 'Furgon', hint: 'Mikroavtobus / furgon (Damas)' },
  truck: { t: 'Yuk', hint: 'Katta yuk mashinalari (Isuzu)' }
};
const VCLASS_ORDER = ['car', 'mini', 'van', 'truck'];
/** fleet-data.js FLEET_MODELS — Dashboard bilan umumiy katalog */
const VMODEL = window.FLEET_MODELS || {};
const VFUEL_LABEL = { mixed: 'Gaz + benzin', gaz: 'Gaz', benzin: 'Benzin', dizel: 'Dizel', dizel_gaz: 'Dizel + gaz' };
const VSTATUS = {
  ok: { t: 'To‘liq', hint: 'O‘tgan har bir kunga km kiritilgan' },
  run: { t: 'Jarayonda', hint: 'Oy davomida km kiritilmoqda' },
  warn: { t: 'Tekshiring', hint: 'GPS km bor, lekin kiritilmagan yoki qoldiq manfiy' },
  idle: { t: 'Boshlanmagan', hint: 'Bu oy hali hech narsa kiritilmagan' }
};
const VSEL_STATE = { q: '', kind: 'all', status: 'all', sort: 'default', view: '' };

/** fleet-data.js model (asosiy manba) → meta model → brand matni → kind */
function vehicleModel(plate) {
  const rec = vehicleMetaRec(plate) || {};
  const base = DEFAULT_FLEET.find(d => plateCompact(d.car) === plateCompact(plate)) || {};
  const pick = String(base.model || rec.model || '').toLowerCase();
  if (VMODEL[pick]) return pick;
  const brand = String(rec.brand || base.brand || '').toLowerCase();
  const hit = Object.keys(VMODEL).find(m => brand.includes(m)) || (/gentra/.test(brand) ? 'lacetti' : '');
  if (hit) return hit;
  const kind = String(rec.kind || base.kind || '').toLowerCase();
  return (kind === 'damas' || kind === 'labo') ? kind : '';
}

function vehicleClass(plate, model) {
  if (model && VMODEL[model]) return VMODEL[model].cls;
  const rec = vehicleMetaRec(plate) || {};
  const base = DEFAULT_FLEET.find(d => plateCompact(d.car) === plateCompact(plate)) || {};
  const kind = String(rec.kind || base.kind || '').toLowerCase();
  if (kind === 'car') return 'car';
  if (kind === 'damas') return 'van';
  if (kind === 'labo') return 'mini';
  return 'truck';
}

function vehicleModelLabel(model, cls) {
  return model && VMODEL[model] ? VMODEL[model].t : (VCLASS[cls] || VCLASS.truck).t + ' mashina';
}

function vehicleColor(plate) {
  const src = (typeof FLEET_DRIVERS !== 'undefined' && Array.isArray(FLEET_DRIVERS)) ? FLEET_DRIVERS : DEFAULT_FLEET;
  const base = src.find(d => plateCompact(d.car) === plateCompact(plate)) || {};
  return /^#[0-9a-f]{6}$/i.test(String(base.color || '')) ? base.color : '#1a5fb4';
}

function vcNum(v, dec) {
  const x = n(v);
  if (!x) return '0';
  const p = Math.pow(10, dec || 0);
  return fmt(Math.round(x * p) / p);
}

/** Umumiy gradientlar — bitta marta; kartochka yashirilsa ham ishlashi uchun display:none emas */
const VC_DEFS = `<svg class="vc-defs" width="0" height="0" aria-hidden="true" focusable="false"><defs>
  <linearGradient id="vcBody" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset=".62" stop-color="#f3f7fb"/><stop offset="1" stop-color="#dde7f1"/></linearGradient>
  <linearGradient id="vcCab" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset=".55" stop-color="#eef3f8"/><stop offset="1" stop-color="#d3dfeb"/></linearGradient>
  <linearGradient id="vcGlass" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e3f0fc"/><stop offset=".5" stop-color="#a9cdef"/><stop offset="1" stop-color="#6fa3d6"/></linearGradient>
  <radialGradient id="vcRim" cx=".5" cy=".42" r=".6"><stop offset="0" stop-color="#f1f5f9"/><stop offset=".7" stop-color="#b8c4d2"/><stop offset="1" stop-color="#7c8a9c"/></radialGradient>
  <radialGradient id="vcLamp" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#fff7cc"/><stop offset="1" stop-color="#f59e0b"/></radialGradient>
</defs></svg>`;

function vcWheel(cx, cy, r) {
  const spokes = [0, 72, 144, 216, 288].map(a => {
    const rad = a * Math.PI / 180;
    const x = (cx + Math.cos(rad) * r * 0.52).toFixed(2);
    const y = (cy + Math.sin(rad) * r * 0.52).toFixed(2);
    return `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}"/>`;
  }).join('');
  return `<g class="vc-wheel"><circle cx="${cx}" cy="${cy}" r="${r}" fill="#111827"/><circle cx="${cx}" cy="${cy}" r="${(r * 0.62).toFixed(2)}" fill="url(#vcRim)"/><g stroke="#64748b" stroke-width="1.3" stroke-linecap="round">${spokes}</g><circle cx="${cx}" cy="${cy}" r="${(r * 0.2).toFixed(2)}" fill="#334155"/></g>`;
}

/** Yon ko'rinish — viewBox 0 0 160 72, o'ngga qaragan */
function vehicleSvg(kind, accent) {
  const a = esc(accent || '#1a5fb4');
  const shadow = '<ellipse class="vc-shadow" cx="82" cy="66.5" rx="72" ry="3.4" fill="#0b1f3a" opacity=".12"/>';
  if (kind === 'damas') {
    return `<svg class="vc-svg" viewBox="0 0 160 72" aria-hidden="true">${shadow}
      <g class="vc-body">
        <path d="M10 56V28q0-16 16-16h80q12 0 20 9l19 21q4 4 4 9v5z" fill="url(#vcBody)" stroke="#a8bacd" stroke-width="1.3"/>
        <path d="M22 18h24a3 3 0 0 1 3 3v11H19V21a3 3 0 0 1 3-3zM54 18h24a3 3 0 0 1 3 3v11H51V21a3 3 0 0 1 3-3z" fill="url(#vcGlass)"/>
        <path d="M86 18h14a3 3 0 0 1 3 3v11H83V21a3 3 0 0 1 3-3z" fill="url(#vcGlass)"/>
        <path d="M108 18h2q8 0 13 6l10 11h-25z" fill="url(#vcGlass)"/>
        <path d="M24 20l6 0-8 10h-3zM56 20l6 0-8 10h-3z" fill="#fff" opacity=".45"/>
        <path d="M82 14v40M106 14v40" stroke="#b6c5d6" stroke-width="1"/>
        <rect x="10" y="38" width="138" height="4.5" fill="${a}"/>
        <rect x="10" y="43.5" width="138" height="1.4" fill="${a}" opacity=".35"/>
        <rect x="95" y="46" width="7" height="1.8" rx=".9" fill="#94a3b8"/>
        <rect x="143" y="44" width="6" height="4.5" rx="1.5" fill="url(#vcLamp)"/>
        <rect x="9" y="44" width="3" height="5" rx="1" fill="#ef4444"/>
        <rect x="138" y="53" width="14" height="4" rx="2" fill="#334155"/>
        <rect x="8" y="53" width="12" height="4" rx="2" fill="#334155"/>
        <path d="M24 56a12 12 0 0 1 24 0M110 56a12 12 0 0 1 24 0" fill="#1e293b"/>
      </g>
      ${vcWheel(36, 57, 9)}${vcWheel(122, 57, 9)}
    </svg>`;
  }
  if (kind === 'labo') {
    return `<svg class="vc-svg" viewBox="0 0 160 72" aria-hidden="true">${shadow}
      <g class="vc-body">
        <rect x="8" y="31" width="88" height="23" rx="2" fill="url(#vcBody)" stroke="#a8bacd" stroke-width="1.3"/>
        <rect x="6" y="28" width="92" height="4" rx="2" fill="#94a3b8"/>
        <path d="M22 32v21M38 32v21M54 32v21M70 32v21M86 32v21" stroke="#dbe4ee" stroke-width="1"/>
        <rect x="8" y="41" width="88" height="4" fill="${a}" opacity=".9"/>
        <path d="M98 55V21q0-7 7-7h17q8 0 12 7l13 17q3 4 3 9v8z" fill="url(#vcCab)" stroke="#a8bacd" stroke-width="1.3"/>
        <path d="M104 20h17q5 0 8 4l9 12h-34z" fill="url(#vcGlass)"/>
        <path d="M106 22h5l-6 12h-1z" fill="#fff" opacity=".5"/>
        <rect x="98" y="41" width="52" height="4" fill="${a}"/>
        <path d="M121 38v16" stroke="#b6c5d6" stroke-width="1"/>
        <rect x="110" y="46" width="7" height="1.8" rx=".9" fill="#94a3b8"/>
        <rect x="136" y="24" width="3" height="8" rx="1" fill="#475569"/>
        <rect x="145" y="44" width="5.5" height="4.5" rx="1.5" fill="url(#vcLamp)"/>
        <rect x="6" y="45" width="3" height="5" rx="1" fill="#ef4444"/>
        <rect x="140" y="53" width="13" height="4" rx="2" fill="#334155"/>
        <path d="M18 56a12 12 0 0 1 24 0M112 56a12 12 0 0 1 24 0" fill="#1e293b"/>
      </g>
      ${vcWheel(30, 57, 9)}${vcWheel(124, 57, 9)}
    </svg>`;
  }
  return `<svg class="vc-svg" viewBox="0 0 160 72" aria-hidden="true">${shadow}
    <g class="vc-body">
      <rect x="4" y="7" width="100" height="45" rx="4" fill="url(#vcBody)" stroke="#a8bacd" stroke-width="1.3"/>
      <path d="M16 11v37M28 11v37M40 11v37M52 11v37M64 11v37M76 11v37M88 11v37" stroke="#e3eaf2" stroke-width="1"/>
      <rect x="4" y="35" width="100" height="5" fill="${a}"/>
      <rect x="4" y="41" width="100" height="1.6" fill="${a}" opacity=".35"/>
      <rect x="3" y="43" width="3" height="6" rx="1" fill="#ef4444"/>
      <path d="M108 53V25q0-5 5-5h19q6 0 9 4l12 16q3 3 3 7v6z" fill="url(#vcCab)" stroke="#a8bacd" stroke-width="1.3"/>
      <path d="M114 24h17q4 0 7 3l9 11h-33z" fill="url(#vcGlass)"/>
      <path d="M116 26h5l-5 10h-1z" fill="#fff" opacity=".5"/>
      <path d="M113 40h30M131 40v12" stroke="#b6c5d6" stroke-width="1"/>
      <rect x="119" y="43" width="7" height="1.8" rx=".9" fill="#94a3b8"/>
      <rect x="145" y="20" width="3" height="10" rx="1" fill="#475569"/>
      <rect x="149" y="42" width="6" height="5" rx="1.5" fill="url(#vcLamp)"/>
      <path d="M150 49h5M150 51h5" stroke="#64748b" stroke-width="1"/>
      <rect x="2" y="52" width="154" height="5" rx="2" fill="#1e293b"/>
      <rect x="146" y="51" width="11" height="5" rx="2" fill="#334155"/>
    </g>
    ${vcWheel(22, 58, 9)}${vcWheel(43, 58, 9)}${vcWheel(130, 58, 9)}
  </svg>`;
}

function vehicleArt(model, cls, accent) {
  const p = VMODEL[model];
  if (!p) return vehicleSvg(cls === 'van' ? 'damas' : (cls === 'mini' ? 'labo' : 'truck'), accent);
  return `<img class="vc-photo cls-${cls} m-${model}" src="${p.src}" alt="${esc(p.t)}" title="${esc(p.t + ' · Foto: ' + p.credit + ' / Wikimedia Commons')}" loading="lazy" decoding="async" draggable="false">`;
}

function plateBadge(plate) {
  const s = String(plate || '').trim();
  const m = s.match(/^(\d{2})\s*[\/ ]?\s*(.+)$/);
  const reg = m ? m[1] : '';
  const rest = m ? m[2] : s;
  return `<span class="vc-plate"><span class="vc-plate-reg">${esc(reg)}</span><span class="vc-plate-num">${esc(rest)}</span><span class="vc-plate-uz"><i></i>UZ</span></span>`;
}

function carMonthInfo(car) {
  const dim = daysInMonth(STATE.month);
  const today = todayYmd();
  const curYm = today.slice(0, 7);
  let elapsed = dim;
  if (STATE.month === curYm) elapsed = Number(today.slice(8, 10));
  else if (STATE.month > curYm) elapsed = 0;
  const rows = calcCar(car);
  const days = rows.map(r => {
    if (n(r.km) > 0) return 'ok';
    return r.d <= elapsed ? 'miss' : 'fut';
  });
  const filled = days.filter((s, i) => s === 'ok' && i < elapsed).length;
  const t = totals(rows);
  const pct = elapsed > 0 ? Math.min(100, Math.round((filled / elapsed) * 100)) : 0;
  return { filled, elapsed, pct, days, t, isCur: STATE.month === curYm, todayD: Number(today.slice(8, 10)) };
}

function vcDaysStrip(info) {
  return info.days.map((s, i) => {
    const d = i + 1;
    const today = info.isCur && d === info.todayD ? ' today' : '';
    const lbl = s === 'ok' ? 'kiritilgan' : (s === 'miss' ? 'kiritilmagan' : 'hali kelmagan');
    return `<i class="${s}${today}" title="${d}-kun: ${lbl}"></i>`;
  }).join('');
}

function vcFuelStats(f, t) {
  const ft = f.fuelType || 'mixed';
  const out = [`<div><b>${vcNum(t.km)}</b><span>km</span></div>`];
  if (ft !== 'benzin' && ft !== 'dizel') out.push(`<div><b>${vcNum(t.gasUsed, 1)}</b><span>m³ gaz</span></div>`);
  if (ft !== 'gaz') out.push(`<div><b>${vcNum(t.benUsed, 1)}</b><span>l ${ft === 'dizel' || ft === 'dizel_gaz' ? 'dizel' : 'benzin'}</span></div>`);
  return out.join('');
}

function vselView() {
  if (VSEL_STATE.view) return VSEL_STATE.view;
  let v = 'grid';
  try { v = localStorage.getItem('vm_vsel_view') || 'grid'; } catch (e) {}
  VSEL_STATE.view = v === 'strip' ? 'strip' : 'grid';
  return VSEL_STATE.view;
}

function ensureVselShell(box) {
  if (box.querySelector('.vsel-cards')) return;
  box.classList.add('vsel');
  box.innerHTML = `${VC_DEFS}
    <div class="vsel-bar no-print">
      <div class="vsel-title">
        <span class="vsel-title-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 16V7a1 1 0 0 1 1-1h10v10"/><path d="M14 10h4l3 3v3h-7"/><circle cx="7.5" cy="17.5" r="1.8"/><circle cx="17.5" cy="17.5" r="1.8"/></svg></span>
        <div><b>Mashinalar parki</b><span id="vsel-count">—</span></div>
      </div>
      <div class="vsel-kinds" role="tablist" aria-label="Mashina turi">
        <button type="button" data-vkind="all" class="on">Hammasi<em data-vkc="all"></em></button>
        ${VCLASS_ORDER.map(k => `<button type="button" data-vkind="${k}" title="${esc(VCLASS[k].hint)}">${esc(VCLASS[k].t)}<em data-vkc="${k}"></em></button>`).join('')}
      </div>
      <label class="vsel-search">
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="11" cy="11" r="7" stroke="currentColor" stroke-width="2"/><path d="M20 20l-3.5-3.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        <input type="search" id="vsel-q" placeholder="Raqam, haydovchi yoki model" autocomplete="off">
      </label>
      <label class="vsel-sort" title="Tartib">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M7 4v16M4 17l3 3 3-3M17 20V4M14 7l3-3 3 3"/></svg>
        <select id="vsel-sort">
          <option value="default">Standart</option>
          <option value="miss">Kam kiritilgan</option>
          <option value="km">Ko‘p km</option>
          <option value="doc">Hujjat muddati</option>
          <option value="name">Ism (A–Z)</option>
        </select>
      </label>
      <div class="vsel-view" aria-label="Ko‘rinish">
        <button type="button" data-vview="grid" title="Kartochkalar"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/></svg>Grid</button>
        <button type="button" data-vview="strip" title="Bir qator"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="7" width="6" height="10" rx="1.5"/><rect x="10" y="7" width="6" height="10" rx="1.5"/><path d="M18 7h3M18 17h3"/></svg>Qator</button>
      </div>
    </div>
    <div class="vsel-stats no-print" role="tablist" aria-label="Holat"></div>
    <div class="vsel-cards"></div>`;
  const q = box.querySelector('#vsel-q');
  q.value = VSEL_STATE.q;
  q.addEventListener('input', () => { VSEL_STATE.q = q.value; applyVselFilter(box); });
  const sortSel = box.querySelector('#vsel-sort');
  sortSel.value = VSEL_STATE.sort;
  sortSel.addEventListener('change', () => { VSEL_STATE.sort = sortSel.value; applyVselSort(box); });
  box.querySelector('.vsel-cards').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('.chip-car');
    if (!card) return;
    e.preventDefault();
    card.click();
  });
  box.querySelector('.vsel-kinds').addEventListener('click', (e) => {
    const b = e.target.closest('[data-vkind]');
    if (!b) return;
    VSEL_STATE.kind = b.getAttribute('data-vkind');
    box.querySelectorAll('[data-vkind]').forEach(x => x.classList.toggle('on', x === b));
    applyVselFilter(box);
  });
  box.querySelector('.vsel-stats').addEventListener('click', (e) => {
    const b = e.target.closest('[data-vstatus]');
    if (!b) return;
    const v = b.getAttribute('data-vstatus');
    VSEL_STATE.status = VSEL_STATE.status === v ? 'all' : v;
    applyVselFilter(box);
  });
  box.querySelector('.vsel-view').addEventListener('click', (e) => {
    const b = e.target.closest('[data-vview]');
    if (!b) return;
    VSEL_STATE.view = b.getAttribute('data-vview') === 'strip' ? 'strip' : 'grid';
    try { localStorage.setItem('vm_vsel_view', VSEL_STATE.view); } catch (err) {}
    applyVselView(box);
  });
}

function applyVselView(box) {
  const view = vselView();
  box.classList.toggle('is-strip', view === 'strip');
  box.querySelectorAll('[data-vview]').forEach(x => x.classList.toggle('on', x.getAttribute('data-vview') === view));
  if (view === 'strip') {
    const on = box.querySelector('.chip-car.on');
    const wrap = box.querySelector('.vsel-cards');
    if (on && wrap) wrap.scrollLeft = Math.max(0, on.offsetLeft - wrap.clientWidth / 2 + on.clientWidth / 2);
  }
}

function applyVselSort(box) {
  const cards = [...box.querySelectorAll('.vsel-cards .chip-car')];
  const key = VSEL_STATE.sort;
  const val = (el) => {
    if (key === 'miss') return -Number(el.getAttribute('data-miss') || 0);
    if (key === 'km') return -Number(el.getAttribute('data-km') || 0);
    if (key === 'doc') return Number(el.getAttribute('data-doc') || 9999);
    return Number(el.getAttribute('data-idx') || 0);
  };
  const sorted = key === 'name'
    ? cards.slice().sort((a, b) => String(a.getAttribute('data-name')).localeCompare(String(b.getAttribute('data-name')), 'uz'))
    : cards.slice().sort((a, b) => (val(a) - val(b)) || (Number(a.getAttribute('data-idx')) - Number(b.getAttribute('data-idx'))));
  sorted.forEach((el, i) => { el.style.order = String(i); });
}

function applyVselFilter(box) {
  const q = String(VSEL_STATE.q || '').trim().toLowerCase();
  const qc = plateCompact(q).toLowerCase();
  let shown = 0, total = 0;
  const counts = { all: 0, ok: 0, run: 0, warn: 0, idle: 0, doc: 0 };
  const kindCounts = { all: 0 };
  box.querySelectorAll('.vsel-cards .chip-car').forEach(el => {
    total += 1;
    const kind = el.getAttribute('data-kind');
    const okKind = VSEL_STATE.kind === 'all' || kind === VSEL_STATE.kind;
    const hay = el.getAttribute('data-search') || '';
    const okQ = !q || hay.includes(q) || (qc && hay.includes(qc));
    if (okQ) {
      kindCounts.all += 1;
      kindCounts[kind] = (kindCounts[kind] || 0) + 1;
    }
    const st = el.getAttribute('data-status');
    const hasDoc = el.getAttribute('data-doc') !== '';
    if (okKind && okQ) {
      counts.all += 1;
      counts[st] = (counts[st] || 0) + 1;
      if (hasDoc) counts.doc += 1;
    }
    const okSt = VSEL_STATE.status === 'all'
      || (VSEL_STATE.status === 'doc' ? hasDoc : st === VSEL_STATE.status);
    const vis = okKind && okQ && okSt;
    el.hidden = !vis;
    if (vis) shown += 1;
  });
  box.querySelectorAll('[data-vkc]').forEach(em => {
    const c = kindCounts[em.getAttribute('data-vkc')] || 0;
    em.textContent = String(c);
    em.parentElement.classList.toggle('dim', !c);
  });
  const cnt = box.querySelector('#vsel-count');
  if (cnt) cnt.textContent = shown === total ? (total + ' ta mashina') : (shown + ' / ' + total + ' ta');
  const stats = box.querySelector('.vsel-stats');
  if (stats) {
    const items = [
      ['all', 'Hammasi', counts.all],
      ['ok', VSTATUS.ok.t, counts.ok],
      ['run', VSTATUS.run.t, counts.run],
      ['warn', VSTATUS.warn.t, counts.warn],
      ['idle', VSTATUS.idle.t, counts.idle],
      ['doc', 'Hujjat muddati', counts.doc]
    ];
    stats.innerHTML = items.map(([k, t, c]) => {
      const on = VSEL_STATE.status === k ? ' on' : '';
      const dim = !c && k !== 'all' ? ' dim' : '';
      const hint = VSTATUS[k] ? VSTATUS[k].hint : (k === 'doc' ? '30 kun ichida tugaydigan yoki o‘tgan hujjat' : 'Barcha holatlar');
      return `<button type="button" class="vs-pill ${k}${on}${dim}" data-vstatus="${k}" title="${esc(hint)}"><i></i>${esc(t)}<b>${c}</b></button>`;
    }).join('');
  }
  let empty = box.querySelector('.vsel-empty');
  if (!shown && total) {
    if (!empty) {
      empty = document.createElement('div');
      empty.className = 'vsel-empty';
      empty.innerHTML = '<b>Mos mashina topilmadi</b><span>Filtr yoki qidiruvni o‘zgartiring</span>';
      box.querySelector('.vsel-cards').appendChild(empty);
    }
  } else if (empty) {
    empty.remove();
  }
}

function renderChips() {
  const box = document.getElementById('chips');
  if (!box) return;
  ensureVselShell(box);
  const docsBy = {};
  collectDocAlerts().forEach(a => {
    const k = plateCompact(a.car);
    if (!docsBy[k]) docsBy[k] = [];
    docsBy[k].push(a);
  });
  const cards = fleet().map((f, idx) => {
    const on = f.car === STATE.car ? ' on' : '';
    const warn = carHasWarn(f.car);
    const model = vehicleModel(f.car);
    const kind = vehicleClass(f.car, model);
    const modelLabel = vehicleModelLabel(model, kind);
    const color = vehicleColor(f.car);
    const name = String(f.name || f.short || '').trim();
    const info = carMonthInfo(getCar(f.car));
    const docs = (docsBy[plateCompact(f.car)] || []).filter(d => d.left <= 30);
    const docMin = docs.length ? Math.min.apply(null, docs.map(d => d.left)) : null;
    let st = 'idle';
    if (warn) st = 'warn';
    else if (info.elapsed && info.filled >= info.elapsed) st = 'ok';
    else if (info.filled > 0) st = 'run';
    const miss = Math.max(0, info.elapsed - info.filled);
    const docTitle = docs.map(d => d.title + ' · ' + (d.left < 0 ? ('o‘tgan ' + Math.abs(d.left) + ' kun') : (d.left + ' kun qoldi'))).join('\n');
    const search = [f.car, plateCompact(f.car), name, f.short, modelLabel, VCLASS[kind].t].join(' ').toLowerCase();
    const docBadge = docMin == null ? '' : `<span class="vc-doc${docMin < 0 ? ' dead' : ''}" title="${esc(docTitle)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M12 12v3M12 18h.01"/></svg>${docMin < 0 ? 'O‘tgan' : docMin + ' kun'}</span>`;
    return `<div class="chip-car vcard${on} st-${st}" style="--vc:${esc(color)}" data-car="${esc(f.car)}" data-kind="${kind}" data-status="${st}" data-idx="${idx}" data-km="${Math.round(info.t.km)}" data-miss="${miss}" data-doc="${docMin == null ? '' : docMin}" data-name="${esc(name)}" data-search="${esc(search)}" role="button" tabindex="0" aria-pressed="${on ? 'true' : 'false'}">
      <div class="vc-top">
        <span class="vc-st ${st}" title="${esc(VSTATUS[st].hint)}"><i></i>${esc(VSTATUS[st].t)}</span>
        ${docBadge}
      </div>
      <div class="vc-stage${VMODEL[model] ? ' has-photo cls-' + kind : ''}">
        ${plateBadge(f.car)}
        <span class="vc-check" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L19 8"/></svg></span>
        ${vehicleArt(model, kind, color)}
        <span class="vc-road" aria-hidden="true"></span>
      </div>
      <div class="vc-id">
        <div class="vc-name" title="${esc(name)}">${esc(name)}</div>
        <div class="vc-meta"><span class="vc-kind" title="${esc(VCLASS[kind].t)}">${esc(modelLabel)}</span><span class="vc-fuel ${esc(f.fuelType || 'mixed')}">${esc(VFUEL_LABEL[f.fuelType] || f.fuelType || '')}</span></div>
      </div>
      <div class="vc-stats">${vcFuelStats(f, info.t)}</div>
      <div class="vc-days">
        <div class="vc-days-h"><span>Kunlik kiritish</span><b>${info.filled}<em>/${info.elapsed || 0}</em></b>${miss ? `<s>${miss} kun bo‘sh</s>` : ''}</div>
        <div class="vc-seg" style="--dim:${info.days.length}">${vcDaysStrip(info)}</div>
      </div>
    </div>`;
  }).join('');
  box.querySelector('.vsel-cards').innerHTML = cards;
  applyVselSort(box);
  applyVselFilter(box);
  applyVselView(box);
}

function modeSelect(d, mode) {
  const modes = modesForCar(getCar(STATE.car));
  const ok = normalizeMode(modes.some(m => m.v === mode) ? mode : ((modes[0] && modes[0].v) || 'gaz'));
  return `<select data-d="${d}" data-f="mode">${modes.map(m =>
    `<option value="${m.v}"${m.v === ok ? ' selected' : ''}>${m.t}</option>`
  ).join('')}</select>`;
}

function stationSelect(d, val) {
  return `<input list="station-list" data-d="${d}" data-f="station" value="${esc(val)}">`;
}

function stationDatalist() {
  const el = document.getElementById('station-list');
  if (!el) return;
  el.innerHTML = (STATE.meta.stations || []).map(s => `<option value="${esc(s)}">`).join('');
}

function remainClass(v) {
  if (v < -0.0001) return 'neg';
  if (v > 0.0001) return 'pos';
  return '';
}

function dailyJamiHtml(rows) {
  const t = totals(rows);
  const last = rows[rows.length - 1] || {};
  return `<tr class="jami-row">
      <td class="day">JAMI</td>
      <td><span class="out" data-j="km">${t.km ? fmtNum(t.km) : ''}</span></td>
      <td><span class="out" data-j="gasKm">${t.gasKm ? fmtNum(t.gasKm) : ''}</span></td>
      <td><span class="out" data-j="liqKm">${t.liqKm ? fmtNum(t.liqKm) : ''}</span></td>
      <td><span class="out" data-j="odo">${t.odo ? fmtNum(t.odo) : ''}</span></td>
      <td></td>
      <td></td>
      <td class="col-mix-liq"></td>
      <td></td>
      <td><span class="out" data-j="gasIn">${t.gasIn ? fmtNum(t.gasIn) : ''}</span></td>
      <td></td>
      <td class="col-sum"><span class="out" data-j="gasSum">${t.gasIn ? money(t.gasSum) : ''}</span></td>
      <td><span class="out" data-j="benzinIn">${t.benzinIn ? fmtNum(t.benzinIn) : ''}</span></td>
      <td></td>
      <td class="col-sum"><span class="out" data-j="benzinSum">${t.benzinIn ? money(t.benzinSum) : ''}</span></td>
      <td><span class="out" data-j="gasUsed">${t.gasUsed ? fmtNum(t.gasUsed) : ''}</span></td>
      <td><span class="out" data-j="benUsed">${t.benUsed ? fmtNum(t.benUsed) : ''}</span></td>
      <td><span class="out ${remainClass(t.gasR)}" data-j="gasR">${t.gasR || t.gasR === 0 ? fmtNum(t.gasR) : ''}</span></td>
      <td><span class="out ${remainClass(t.benR)}" data-j="benR">${t.benR || t.benR === 0 ? fmtNum(t.benR) : ''}</span></td>
      <td><span class="out" data-j="extra">${t.extra ? money(t.extra) : ''}</span></td>
      <td></td>
      <td></td>
    </tr>`;
}

function paintDailyJami(rows) {
  const t = totals(rows);
  const last = rows[rows.length - 1] || {};
  const set = (k, v, cls) => {
    const el = document.querySelector('#daily-body .jami-row [data-j="' + k + '"]');
    if (!el) return;
    el.textContent = v;
    if (cls != null) el.className = 'out ' + cls;
  };
  set('km', t.km ? fmtNum(t.km) : '');
  set('gasKm', t.gasKm ? fmtNum(t.gasKm) : '');
  set('liqKm', t.liqKm ? fmtNum(t.liqKm) : '');
  set('odo', t.odo ? fmtNum(t.odo) : '');
  set('gasIn', t.gasIn ? fmtNum(t.gasIn) : '');
  set('gasSum', t.gasIn ? money(t.gasSum) : '');
  set('benzinIn', t.benzinIn ? fmtNum(t.benzinIn) : '');
  set('benzinSum', t.benzinIn ? money(t.benzinSum) : '');
  set('gasUsed', t.gasUsed ? fmtNum(t.gasUsed) : '');
  set('benUsed', t.benUsed ? fmtNum(t.benUsed) : '');
  set('gasR', (t.gasR || t.gasR === 0) ? fmtNum(t.gasR) : '', remainClass(t.gasR));
  set('benR', (t.benR || t.benR === 0) ? fmtNum(t.benR) : '', remainClass(t.benR));
  set('extra', t.extra ? money(t.extra) : '');
  paintMobileJami(t);
}

function paintMobileJami(t) {
  const box = document.getElementById('daily-mobile-jami');
  if (!box) return;
  const put = (k, v) => {
    const el = box.querySelector('[data-mj="' + k + '"]');
    if (el) el.textContent = v || '—';
  };
  put('km', t.km ? fmtNum(t.km) : '');
  put('gasKm', t.gasKm ? fmtNum(t.gasKm) : '');
  put('liqKm', t.liqKm ? fmtNum(t.liqKm) : '');
  put('gasUsed', t.gasUsed ? fmtNum(t.gasUsed) : '');
  put('benUsed', t.benUsed ? fmtNum(t.benUsed) : '');
  put('gasR', (t.gasR || t.gasR === 0) ? fmtNum(t.gasR) : '');
  put('benR', (t.benR || t.benR === 0) ? fmtNum(t.benR) : '');
}

function renderDailyTable() {
  const car = getCar(STATE.car);
  const rows = calcCar(car);
  stationDatalist();
  const body = document.getElementById('daily-body');
  body.innerHTML = rows.map(r => {
    const src = dayRow(car, r.d);
    const gasKmVal = src.gasKm != null ? src.gasKm : (r.mode === 'gaz' ? src.km : (r.mode === 'aralash' ? r.gasKm : ''));
    return `<tr>
      <td class="day">${r.d}</td>
      <td><input data-d="${r.d}" data-f="km" type="text" inputmode="decimal" autocomplete="off" value="${vinDisp(src.km, dispFracOf(src, 'km'))}" title="Jami km"></td>
      <td><input data-d="${r.d}" data-f="gasKm" type="text" inputmode="decimal" autocomplete="off" value="${vinDisp(gasKmVal, dispFracOf(src, 'gasKm'))}" title="Shu kunda gazda yurgan km"></td>
      <td><span class="out" data-liq-km="${r.d}">${r.liqKm ? fmtNum(r.liqKm) : ''}</span></td>
      <td><input data-d="${r.d}" data-f="odoBeg" type="text" inputmode="decimal" autocomplete="off" value="${r.odoBeg ? vinDisp(r.odoBeg) : ''}" title="Kun boshidagi spidometr"></td>
      <td>${modeSelect(r.d, src.mode)}</td>
      <td><span class="out" data-mix-gaz>${r.mode === 'aralash' ? fmtNum(r.mixPct) : ''}</span></td>
      <td class="col-mix-liq"><span class="out" data-mix-liq>${(carNeedsMixLiqPct(car) && r.mode === 'aralash' && mixLiqPctValue(car) !== '') ? fmtNum(mixLiqPctValue(car)) : (carNeedsMixLiqPct(car) && r.mode === 'aralash' ? fmtNum(cleanFloat(100 - r.mixPct)) : '')}</span></td>
      <td>${stationSelect(r.d, src.station)}</td>
      <td><input data-d="${r.d}" data-f="gasIn" type="text" inputmode="decimal" autocomplete="off" value="${vinDisp(src.gasIn, dispFracOf(src, 'gasIn'))}"></td>
      <td><input data-d="${r.d}" data-f="gasPrice" type="text" inputmode="decimal" autocomplete="off" value="${vinDisp(r.gasPrice, dispFracOf(src, 'gasPrice'))}"></td>
      <td class="col-sum"><span class="out">${r.gasIn ? money(r.gasSum) : ''}</span></td>
      <td><input data-d="${r.d}" data-f="benzinIn" type="text" inputmode="decimal" autocomplete="off" value="${vinDisp(src.benzinIn, dispFracOf(src, 'benzinIn'))}"></td>
      <td><input data-d="${r.d}" data-f="benzinPrice" type="text" inputmode="decimal" autocomplete="off" value="${vinDisp(r.benzinPrice, dispFracOf(src, 'benzinPrice'))}"></td>
      <td class="col-sum"><span class="out">${r.benzinIn ? money(r.benzinSum) : ''}</span></td>
      <td><span class="out">${(r.gasKm || r.gasUsed) ? fmtNum(r.gasUsed) : ''}</span></td>
      <td><span class="out">${(r.liqKm || r.benUsed) ? fmtNum(r.benUsed) : ''}</span></td>
      <td><span class="out ${remainClass(r.gasR)}">${(r.km || r.gasIn) ? fmtNum(r.gasR) : ''}</span></td>
      <td><span class="out ${remainClass(r.benR)}">${(r.km || r.benzinIn) ? fmtNum(r.benR) : ''}</span></td>
      <td><input data-d="${r.d}" data-f="extra" type="text" inputmode="decimal" autocomplete="off" value="${vinDisp(src.extra, dispFracOf(src, 'extra'))}"></td>
      <td><input class="w-note" data-d="${r.d}" data-f="extraWhy" value="${esc(src.extraWhy)}"></td>
      <td><input class="w-note" data-d="${r.d}" data-f="note" value="${esc(src.note)}"></td>
    </tr>`;
  }).join('') + dailyJamiHtml(rows);
  // MUHIM: yangi <td> chizilgandan KEYIN yashirish — aks holda thead/tbody ustunlari suriladi
  applyFuelTypeUi(car.fuelType || 'mixed');
  renderNegWarn(rows);
}

/** Kun boshi spidometri yozilsa: 1-kun → oy boshi, boshqa kun → oldingi kun oxiri (km bo'sh bo'lsa hisoblanadi) */
function onOdoBegInput(el, day) {
  const car = getCar(STATE.car);
  const v = n(el.value);
  if (day <= 1) {
    car.odoStart = v;
    forgetDispFrac(car, ['odoStart']);
    lockStartFields(car, ['odo']);
    const p = document.getElementById('p-odoStart');
    if (p) p.value = v ? vinDisp(v) : '';
    syncOdoChainFromKm(car, { force: true });
  } else {
    const pd = day - 1;
    const row = ensureDay(car, pd);
    row.odo = v;
    row.odoSrc = 'user';
    const beg = n((calcCar(car)[pd - 1] || {}).odoBeg);
    if (v > 0 && beg > 0 && v >= beg && !n(row.km)) {
      row.km = cleanFloat(v - beg);
      row.kmSrc = 'odo';
      if (dayRow(car, pd).mode === 'gaz') row.gasKm = row.km;
      const kmInp = document.querySelector('#daily-body input[data-d="' + pd + '"][data-f="km"]');
      if (kmInp) kmInp.value = vinDisp(row.km);
      const gInp = document.querySelector('#daily-body input[data-d="' + pd + '"][data-f="gasKm"]');
      if (gInp && row.gasKm != null) gInp.value = vinDisp(row.gasKm);
    }
  }
  schedulePaintCalc(true);
  markDirty();
}

function paintOdoBeg(rows) {
  const active = document.activeElement;
  document.querySelectorAll('#daily-body input[data-f="odoBeg"]').forEach(inp => {
    if (inp === active) return;
    const r = rows[n(inp.getAttribute('data-d')) - 1];
    if (r) inp.value = r.odoBeg ? vinDisp(r.odoBeg) : '';
  });
}

/** Qoldiq minusga tushgan kunlar — zapravka yetishmaydi yoki oy boshi noto'g'ri */
function renderNegWarn(rows) {
  const box = document.getElementById('neg-warn');
  if (!box) return;
  const firstNeg = k => rows.find(r => n(r[k]) < -0.0001);
  const g = firstNeg('gasR');
  const b = firstNeg('benR');
  if (!g && !b) { box.style.display = 'none'; box.innerHTML = ''; return; }
  const car = getCar(STATE.car);
  const liq = (car.fuelType === 'dizel' || car.fuelType === 'dizel_gaz') ? 'dizel' : 'benzin';
  const bits = [];
  if (g) bits.push('gaz ' + g.d + '-kundan (' + fmtNum(g.gasR) + ' m³)');
  if (b) bits.push(liq + ' ' + b.d + '-kundan (' + fmtNum(b.benR) + ' l)');
  box.innerHTML = '⚠ <b>Qoldiq minusga tushgan: ' + esc(bits.join(', ')) + '.</b> ' +
    'Sarf mavjud yoqilg\'idan ko\'p — shu kungacha zapravka kiritilmagan yoki oy boshi qoldig\'i noto\'g\'ri. ' +
    'Zapravkalarni kiriting yoki oy boshini tekshiring.';
  box.style.display = '';
}

let _paintCalcTimer = null;
function schedulePaintCalc(immediate) {
  if (immediate) {
    if (_paintCalcTimer) { clearTimeout(_paintCalcTimer); _paintCalcTimer = null; }
    paintCalc();
    return;
  }
  if (_paintCalcTimer) clearTimeout(_paintCalcTimer);
  _paintCalcTimer = setTimeout(() => {
    _paintCalcTimer = null;
    paintCalc();
  }, 220);
}

function paintCalc() {
  const rows = calcCar(getCar(STATE.car));
  document.querySelectorAll('#daily-body tr:not(.jami-row)').forEach((tr, i) => {
    const r = rows[i];
    if (!r) return;
    const liq = tr.querySelector('[data-liq-km]');
    if (liq) liq.textContent = r.liqKm ? fmtNum(r.liqKm) : '';
    const mixG = tr.querySelector('[data-mix-gaz]');
    const mixL = tr.querySelector('[data-mix-liq]');
    const carNow = getCar(STATE.car);
    if (mixG) mixG.textContent = r.mode === 'aralash' ? fmtNum(r.mixPct) : '';
    if (mixL) {
      if (carNeedsMixLiqPct(carNow) && r.mode === 'aralash') {
        const own = mixLiqPctValue(carNow);
        mixL.textContent = own !== '' ? fmtNum(own) : fmtNum(cleanFloat(100 - n(r.mixPct)));
      } else {
        mixL.textContent = '';
      }
    }
    // outs after liqKm: gasSum, benzinSum, gasUsed, benUsed, gasR, benR
    const spans = [...tr.querySelectorAll('td > span.out')].filter(el =>
      !el.hasAttribute('data-mix-gaz') && !el.hasAttribute('data-mix-liq')
    );
    // order: liqKm, gasSum, benSum, gasUsed, benUsed, gasR, benR
    if (spans[0]) spans[0].textContent = r.liqKm ? fmtNum(r.liqKm) : '';
    if (spans[1]) spans[1].textContent = r.gasIn ? money(r.gasSum) : '';
    if (spans[2]) spans[2].textContent = r.benzinIn ? money(r.benzinSum) : '';
    if (spans[3]) spans[3].textContent = (r.gasKm || r.gasUsed) ? fmtNum(r.gasUsed) : '';
    if (spans[4]) spans[4].textContent = (r.liqKm || r.benUsed) ? fmtNum(r.benUsed) : '';
    if (spans[5]) {
      spans[5].textContent = (r.km || r.gasIn) ? fmtNum(r.gasR) : '';
      spans[5].className = 'out ' + remainClass(r.gasR);
    }
    if (spans[6]) {
      spans[6].textContent = (r.km || r.benzinIn) ? fmtNum(r.benR) : '';
      spans[6].className = 'out ' + remainClass(r.benR);
    }
  });
  paintOdoBeg(rows);
  paintDailyJami(rows);
  renderNegWarn(rows);
}

function fleetTotals() {
  const t = { km: 0, gasIn: 0, benzinIn: 0, gasUsed: 0, benUsed: 0, cost: 0, extra: 0, cars: 0 };
  reportFleet().forEach(f => {
    const x = totals(calcCar(getCar(f.car)));
    if (x.km || x.gasIn || x.benzinIn) t.cars += 1;
    t.km += x.km; t.gasIn += x.gasIn; t.benzinIn += x.benzinIn;
    t.gasUsed += x.gasUsed; t.benUsed += x.benUsed; t.cost += x.cost; t.extra += x.extra;
  });
  return t;
}

function collectDocAlerts() {
  const out = [];
  fleet().forEach(f => {
    const rec = docsRecForPlate(f.car);
    DOC_KEYS.forEach(dk => {
      const due = normalizeDueYmd(rec[dk.k] && rec[dk.k].due);
      const left = daysLeft(due);
      if (left == null) return;
      if (left <= 45) out.push({ car: f.car, name: f.short, title: dk.t, due, left });
    });
  });
  out.sort((a, b) => a.left - b.left);
  return out;
}

function renderDocsBadge() {
  const alerts = collectDocAlerts();
  // Badge: o'tgan yoki ≤30 kun (45 ichidagi ogohlantirish jadvalda ham ko'rinadi)
  const hot = alerts.filter(d => d.left < 0 || d.left <= 30);
  const el = document.getElementById('docs-badge');
  if (!el) return;
  if (!hot.length) {
    el.style.display = 'none';
    el.removeAttribute('title');
    return;
  }
  el.style.display = 'inline-flex';
  el.textContent = hot.length + ' hujjat muddati!';
  el.title = hot.map(a =>
    plateDisp(a.car) + ' · ' + a.title + ' · ' + (a.left < 0 ? ('o\'tgan ' + Math.abs(a.left) + ' kun') : (a.left + ' kun'))
  ).join('\n');
}

function mobSwipeHint() {
  return '<p class="mob-swipe-hint no-print">Keng jadval — barmoq bilan chap-o‘ng suring. <b>JAMI</b> pastida.</p>';
}

function renderHome() {
  const t = fleetTotals();
  const alerts = collectDocAlerts();
  const missing = [];
  const topCars = [];
  fleet().forEach(f => {
    const car = getCar(f.car);
    const rows = calcCar(car);
    const cSum = totals(rows);
    if (cSum.km > 0) {
      topCars.push({ car: f.car, short: f.short, driver: f.driver || '', km: cSum.km });
    }
    Object.keys(STATE.gpsKm).forEach(dt => {
      const km = gpsKmLookup(STATE.gpsKm[dt], f.car);
      if (!km) return;
      const day = Number(dt.slice(-2));
      const row = dayRow(car, day);
      if (!row.km) missing.push({ car: f.car, short: f.short, dt, km });
    });
  });
  topCars.sort((a, b) => b.km - a.km);
  const top5 = topCars.slice(0, 5);
  const maxKm = top5.length ? top5[0].km : 1;

  const avgKmPerCar = t.cars ? (t.km / t.cars) : 0;

  document.getElementById('panel-home').innerHTML = `
    <div class="hm-hero">
      <div>
        <div class="hm-hero-title">Boshqaruv markazi — ${esc(monthTitle(STATE.month))}</div>
        <div class="hm-hero-sub">${fleet().length} ta avto parkda · ${t.cars} ta faol kiritilgan · o'rtacha ${fmt(avgKmPerCar, 0)} km/avto</div>
      </div>
      <div class="hm-hero-actions">
        <button type="button" class="hm-hero-btn primary" onclick="setTab('daily')">Kunlik kiritish →</button>
        <button type="button" class="hm-hero-btn" onclick="setTab('month')">Oylik hisobot</button>
        <button type="button" class="hm-hero-btn" onclick="setTab('docs')">Hujjatlar (${alerts.length})</button>
      </div>
    </div>

    <div class="hm-kpis">
      <div class="hm-kpi clickable" onclick="setTab('daily')">
        <div class="hm-kpi-top">
          <span class="hm-kpi-lbl">Mashina kiritilgan</span>
          <span class="hm-kpi-ico blue"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 12l1.5-4.5A2 2 0 0 1 6.4 6h7.2a2 2 0 0 1 1.9 1.5L17 12v4a1 1 0 0 1-1 1h-1v-2H5v2H4a1 1 0 0 1-1-1v-4z"/></svg></span>
        </div>
        <div class="hm-kpi-val">${t.cars} <span style="font-size:13px;font-weight:500;color:#64748b">/ ${fleet().length}</span></div>
        <div class="hm-kpi-sub">Faol park mashinalari</div>
      </div>

      <div class="hm-kpi clickable" onclick="setTab('month')">
        <div class="hm-kpi-top">
          <span class="hm-kpi-lbl">Jami masofa</span>
          <span class="hm-kpi-ico green"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 15l4.5-4.5 3.5 3.5L17 7"/><path d="M13 7h4v4"/></svg></span>
        </div>
        <div class="hm-kpi-val">${fmt(t.km, 1)} <span style="font-size:13px;font-weight:500;color:#64748b">km</span></div>
        <div class="hm-kpi-sub">${esc(monthTitle(STATE.month))}</div>
      </div>

      <div class="hm-kpi">
        <div class="hm-kpi-top">
          <span class="hm-kpi-lbl">Gaz sarfi / olingan</span>
          <span class="hm-kpi-ico sky"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M10 2s5 5.2 5 9a5 5 0 1 1-10 0c0-3.8 5-9 5-9z"/></svg></span>
        </div>
        <div class="hm-kpi-val">${fmt(t.gasUsed, 1)} <span style="font-size:13px;font-weight:500;color:#64748b">m³</span></div>
        <div class="hm-kpi-sub">Olingan: ${fmt(t.gasIn, 1)} m³</div>
      </div>

      <div class="hm-kpi">
        <div class="hm-kpi-top">
          <span class="hm-kpi-lbl">Benzin sarfi / olingan</span>
          <span class="hm-kpi-ico amber"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M5 17V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v12"/><path d="M3 17h14M8 10h4"/></svg></span>
        </div>
        <div class="hm-kpi-val">${fmt(t.benUsed, 2)} <span style="font-size:13px;font-weight:500;color:#64748b">l</span></div>
        <div class="hm-kpi-sub">Olingan: ${fmt(t.benzinIn, 1)} l</div>
      </div>

      <div class="hm-kpi">
        <div class="hm-kpi-top">
          <span class="hm-kpi-lbl">Yoqilg'i xarajati</span>
          <span class="hm-kpi-ico purple"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="2" y="5" width="16" height="10" rx="2"/><circle cx="10" cy="10" r="2"/></svg></span>
        </div>
        <div class="hm-kpi-val" style="font-size:19px">${money(t.cost)}</div>
        <div class="hm-kpi-sub">Qo'shimcha: ${money(t.extra)}</div>
      </div>

      <div class="hm-kpi">
        <div class="hm-kpi-top">
          <span class="hm-kpi-lbl">GPS km tushmagan</span>
          <span class="hm-kpi-ico ${missing.length ? 'amber' : 'green'}"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="10" cy="10" r="7"/><path d="M10 6v4l2.5 2"/></svg></span>
        </div>
        <div class="hm-kpi-val">${missing.length}</div>
        <div class="hm-kpi-sub">${missing.length ? 'Hisobot bor, kunlik yo\'q' : 'Barcha kunlar kiritilgan'}</div>
      </div>

      <div class="hm-kpi clickable" onclick="setTab('docs')">
        <div class="hm-kpi-top">
          <span class="hm-kpi-lbl">Hujjat muddati</span>
          <span class="hm-kpi-ico ${alerts.length ? 'red' : 'green'}"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M10 3L2 17h16L10 3z"/><path d="M10 9v4M10 15h.01"/></svg></span>
        </div>
        <div class="hm-kpi-val">${alerts.length}</div>
        <div class="hm-kpi-sub">45 kun ichida tugaydi</div>
      </div>

      <div class="hm-kpi clickable" onclick="setTab('stations')">
        <div class="hm-kpi-top">
          <span class="hm-kpi-lbl">Zapravka reestri</span>
          <span class="hm-kpi-ico slate"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M10 17s5-4.5 5-9a5 5 0 1 0-10 0c0 4.5 5 9 5 9z"/><circle cx="10" cy="8" r="1.5"/></svg></span>
        </div>
        <div class="hm-kpi-val">${(STATE.meta.stations || []).length}</div>
        <div class="hm-kpi-sub">Ro'yxatdagi shoxobchalar</div>
      </div>
    </div>

    <div class="hm-grid">
      <div class="card">
        <div class="card-h">
          <h3>Eng ko'p yurgan mashinalar (Top 5)</h3>
          <button type="button" class="btn btn-sm" onclick="setTab('month')">Barchasi →</button>
        </div>
        <div class="card-b">
          ${top5.length ? `<div class="hm-top-list">${top5.map((c, idx) => `
            <div class="hm-top-row">
              <div class="hm-top-meta">
                <div><span class="hm-top-car">${idx + 1}. ${esc(plateDisp(c.car))}</span><span class="hm-top-drv">${esc(c.driver)}</span></div>
                <span class="hm-top-km">${fmt(c.km, 1)} km</span>
              </div>
              <div class="hm-top-bar"><div class="hm-top-fill" style="width:${Math.max(8, Math.round((c.km / maxKm) * 100))}%"></div></div>
            </div>`).join('')}</div>` : '<p class="note">Hozircha masofa ma\'lumotlari kiritilmagan.</p>'}
        </div>
      </div>

      <div class="card">
        <div class="card-h">
          <h3>GPS bor — kunlik km tushmagan</h3>
        </div>
        <div class="card-b">
          ${missing.length ? mobSwipeHint() + `<div class="scroll-x" style="max-height:280px"><table class="gtable"><thead><tr><th>Sana</th><th>Mashina</th><th>GPS km</th></tr></thead><tbody>
            ${missing.slice(0, 80).map(m => `<tr><td>${esc(m.dt)}</td><td>${esc(plateDisp(m.car))} ${esc(m.short)}</td><td class="num">${m.km}</td></tr>`).join('')}
          </tbody></table></div>` : `<div class="hm-ok-box">
            <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><circle cx="10" cy="10" r="8"/><path d="M6.5 10l2.5 2.5 4.5-4.5"/></svg>
            <span>Hammasi joyida! Oy ochilganda GPS km avtomatik tushadi.</span>
          </div>`}
        </div>
      </div>
    </div>`;
}

function jamiRow(cells, label) {
  return `<tr><td colspan="${cells.span || 1}"><b>${label || 'JAMI'}</b></td>${cells.html}</tr>`;
}

function renderDayRep() {
  const dim = daysInMonth(STATE.month);
  STATE.dayRep = Math.min(Math.max(1, n(STATE.dayRep) || 1), dim);
  const day = STATE.dayRep;
  const rows = reportFleet().map((f, i) => {
    const car = getCar(f.car);
    const r = calcCar(car)[day - 1] || {};
    return Object.assign({ n: i + 1, plate: f.car, name: driverOnDay(f, car, day) }, r);
  });
  const sum = totals(rows);
  const activeCount = rows.filter(r => r.km > 0).length;
  const [y, m] = STATE.month.split('-');
  const modeBadge = (mode) => {
    const lbl = esc(modeLabel(mode));
    if (mode === 'aralash') return `<span class="dr-mode-badge mix">${lbl}</span>`;
    if (mode === 'benzin' || mode === 'dizel') return `<span class="dr-mode-badge liq">${lbl}</span>`;
    return `<span class="dr-mode-badge">${lbl}</span>`;
  };
  document.getElementById('panel-dayrep').innerHTML = `
    <div class="card"><div class="card-h">
      <h3>Kun hisoboti — ${day}-${monthLow(STATE.month)} ${y}</h3>
      <button class="btn btn-ink btn-sm no-print" type="button" id="btn-pdf-dayrep">PDF yuklab olish</button>
    </div>
    <div class="card-b">
      <div class="dr-kpis no-print">
        <div class="dr-kpi"><span class="dr-kpi-lbl">Faol mashina</span><span class="dr-kpi-val">${activeCount} <span style="font-size:12px;font-weight:500;color:#64748b">/ ${rows.length}</span></span></div>
        <div class="dr-kpi"><span class="dr-kpi-lbl">Kunlik masofa</span><span class="dr-kpi-val">${fmt(sum.km, 1)} <span style="font-size:12px;font-weight:500;color:#64748b">km</span></span></div>
        <div class="dr-kpi"><span class="dr-kpi-lbl">Gaz sarfi</span><span class="dr-kpi-val">${fmt(sum.gasUsed, 2)} <span style="font-size:12px;font-weight:500;color:#64748b">m³</span></span></div>
        <div class="dr-kpi"><span class="dr-kpi-lbl">Benzin sarfi</span><span class="dr-kpi-val">${fmt(sum.benUsed, 2)} <span style="font-size:12px;font-weight:500;color:#64748b">l</span></span></div>
      </div>
      <div class="day-pills no-print">${Array.from({length: dim}, (_, i) => i + 1).map(d =>
        `<button type="button" class="day-pill${d === day ? ' on' : ''}" data-day="${d}">${d}</button>`
      ).join('')}</div>
      <p class="mob-swipe-hint no-print">Jadvalni chap-o‘ng suring. Pastida <b>JAMI</b> qatori bor.</p>
      <div class="scroll-x" style="margin-top:10px;">
      <table class="gtable">
        <thead><tr><th>№</th><th>Mashina</th><th>Haydovchi</th><th>Yurdi (km)</th><th>Gaz km</th><th>Dizel/Benzin km</th><th>Nimada</th><th>Zapravka</th><th>Gaz (m³)</th><th>Gaz summa</th><th>Benzin (l)</th><th>Benzin summa</th><th>Sarf gaz</th><th>Sarf benzin</th><th>Qo'shimcha</th><th>Izoh</th></tr></thead>
        <tbody>${rows.map(r => `<tr>
          <td>${r.n}</td><td><b>${esc(plateDisp(r.plate))}</b></td><td>${esc(r.name)}</td>
          <td class="num"><b>${r.km ? fmt(r.km, 2) : ''}</b></td>
          <td class="num">${r.gasKm ? fmt(r.gasKm, 2) : ''}</td>
          <td class="num">${r.liqKm ? fmt(r.liqKm, 2) : ''}</td>
          <td>${r.km ? modeBadge(r.mode) : ''}</td><td>${esc(r.station || '')}</td>
          <td class="num">${r.gasIn ? fmt(r.gasIn, 4) : ''}</td><td class="num">${r.gasIn ? money(r.gasSum) : ''}</td>
          <td class="num">${r.benzinIn ? fmt(r.benzinIn, 4) : ''}</td><td class="num">${r.benzinIn ? money(r.benzinSum) : ''}</td>
          <td class="num">${r.gasUsed ? fmtNum(r.gasUsed) : ''}</td>
          <td class="num">${r.benUsed ? fmtNum(r.benUsed) : ''}</td>
          <td class="num">${r.extra ? money(r.extra) : ''}</td><td>${esc(r.note || r.extraWhy || '')}</td>
        </tr>`).join('')}
        <tr class="dr-jami-row"><td colspan="3"><b>JAMI</b></td>
          <td class="num"><b>${fmt(sum.km, 2)}</b></td>
          <td class="num"><b>${fmt(sum.gasKm, 2)}</b></td>
          <td class="num"><b>${fmt(sum.liqKm, 2)}</b></td>
          <td></td><td></td>
          <td class="num"><b>${fmt(sum.gasIn, 2)}</b></td><td class="num"><b>${money(sum.gasSum)}</b></td>
          <td class="num"><b>${fmt(sum.benzinIn, 2)}</b></td><td class="num"><b>${money(sum.benzinSum)}</b></td>
          <td class="num"><b>${fmt(sum.gasUsed, 2)}</b></td><td class="num"><b>${fmt(sum.benUsed, 2)}</b></td>
          <td class="num"><b>${money(sum.extra)}</b></td><td></td></tr>
        </tbody>
      </table>
      </div>
    </div></div>`;
  document.querySelectorAll('.day-pill').forEach(btn => {
    btn.onclick = () => { STATE.dayRep = n(btn.getAttribute('data-day')); renderDayRep(); };
  });
  const pdfDay = document.getElementById('btn-pdf-dayrep');
  if (pdfDay) pdfDay.onclick = () => downloadFuelPdf('dayrep').catch(err => toast(err.message));
}

function monthDayDetailHtml(plate) {
  const info = fleet().find(f => f.car === plate) || { car: plate, name: '—' };
  const car = getCar(plate);
  const rows = calcCar(car);
  const t = totals(rows);
  const dim = daysInMonth(STATE.month);
  return `
    <div class="month-days-wrap">
      <div class="month-days-h">
        <span class="month-days-badge">Kunma-kun</span>
        <strong>${esc(plateDisp(plate))}</strong>
        <span>${esc(info.name)}</span>
        <span class="muted">${dim} kun</span>
        <span class="month-days-car-jami">Jami: ${fmt(t.km, 2)} km · ${money(t.cost)}</span>
      </div>
      <div class="scroll-x">
        <table class="gtable gtable-days">
          <thead><tr>
            <th>Kun</th><th>Haydovchi</th><th>Probeg (km)</th><th>Gaz km</th><th>Dizel/Benzin km</th>
            <th>Nimada</th><th>Zapravka</th>
            <th>Olingan gaz</th><th>Gaz summa</th><th>Olingan benzin</th><th>Benzin summa</th>
            <th>Qo'shimcha</th><th>Sarf gaz</th><th>Sarf benzin</th>
            <th>Gaz qoldiq</th><th>Benzin qoldiq</th>
          </tr></thead>
          <tbody>${rows.map(r => {
            const empty = !(r.km || r.gasIn || r.benzinIn || r.extra);
            const drv = driverOnDay(info, car, r.d);
            return `<tr class="${empty ? 'day-empty' : ''}">
              <td>${r.d}</td>
              <td>${esc(drv)}</td>
              <td class="num">${r.km ? fmt(r.km, 2) : '—'}</td>
              <td class="num">${r.gasKm ? fmt(r.gasKm, 2) : '—'}</td>
              <td class="num">${r.liqKm ? fmt(r.liqKm, 2) : '—'}</td>
              <td>${esc(modeLabel(r.mode))}</td>
              <td>${esc(r.station || '—')}</td>
              <td class="num">${r.gasIn ? fmt(r.gasIn, 4) : '—'}</td>
              <td class="num">${r.gasIn ? money(r.gasSum) : '—'}</td>
              <td class="num">${r.benzinIn ? fmt(r.benzinIn, 4) : '—'}</td>
              <td class="num">${r.benzinIn ? money(r.benzinSum) : '—'}</td>
              <td class="num">${r.extra ? money(r.extra) : '—'}</td>
              <td class="num">${r.gasUsed ? fmtNum(r.gasUsed) : '—'}</td>
              <td class="num">${r.benUsed ? fmtNum(r.benUsed) : '—'}</td>
              <td class="num ${remainClass(r.gasR)}">${fmt(r.gasR, 4)}</td>
              <td class="num ${remainClass(r.benR)}">${fmt(r.benR, 4)}</td>
            </tr>`;
          }).join('')}
          <tr class="month-car-total-row">
            <td colspan="2"><b>JAMI — ${esc(plateDisp(plate))}</b></td>
            <td class="num"><b>${fmt(t.km, 2)}</b></td>
            <td class="num"><b>${fmt(t.gasKm, 2)}</b></td>
            <td class="num"><b>${fmt(t.liqKm, 2)}</b></td>
            <td></td><td></td>
            <td class="num"><b>${fmt(t.gasIn, 4)}</b></td>
            <td class="num"><b>${money(t.gasSum)}</b></td>
            <td class="num"><b>${fmt(t.benzinIn, 4)}</b></td>
            <td class="num"><b>${money(t.benzinSum)}</b></td>
            <td class="num"><b>${money(t.extra)}</b></td>
            <td class="num"><b>${fmt(t.gasUsed, 4)}</b></td>
            <td class="num"><b>${fmt(t.benUsed, 4)}</b></td>
            <td class="num ${remainClass(t.gasR)}"><b>${fmt(t.gasR, 4)}</b></td>
            <td class="num ${remainClass(t.benR)}"><b>${fmt(t.benR, 4)}</b></td>
          </tr>
          </tbody>
        </table>
      </div>
    </div>`;
}

function bindMonthExpand(root) {
  if (!root) return;
  root.querySelectorAll('tr.month-sum-row').forEach(tr => {
    tr.addEventListener('click', () => {
      const plate = tr.getAttribute('data-plate');
      if (!plate) return;
      const open = tr.classList.contains('open');
      // Shu qatorning detailini yopish/ochish
      let detail = tr.nextElementSibling;
      if (detail && !detail.classList.contains('month-detail-row')) detail = null;
      if (open && detail) {
        tr.classList.remove('open');
        detail.remove();
        return;
      }
      if (!open) {
        // boshqa ochiqlar yopilsin (bitta mashina diqqatda)
        root.querySelectorAll('tr.month-sum-row.open').forEach(other => {
          other.classList.remove('open');
          const d = other.nextElementSibling;
          if (d && d.classList.contains('month-detail-row')) d.remove();
        });
        tr.classList.add('open');
        const row = document.createElement('tr');
        row.className = 'month-detail-row';
        row.setAttribute('data-plate', plate);
        const td = document.createElement('td');
        td.colSpan = 15;
        td.innerHTML = monthDayDetailHtml(plate);
        row.appendChild(td);
        tr.insertAdjacentElement('afterend', row);
        try { row.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {}
      }
    });
  });
}

function renderMonth() {
  const rows = reportFleet().map((f, i) => {
    const t = totals(calcCar(getCar(f.car)));
    return Object.assign({ n: i + 1, plate: f.car, name: f.name, short: f.short }, t);
  });
  const sum = rows.reduce((a, r) => {
    a.km += r.km || 0; a.gasKm += r.gasKm || 0; a.liqKm += r.liqKm || 0;
    a.gasIn += r.gasIn || 0; a.benzinIn += r.benzinIn || 0;
    a.gasSum += r.gasSum || 0; a.benzinSum += r.benzinSum || 0; a.extra += r.extra || 0; a.cost += r.cost || 0;
    return a;
  }, { km: 0, gasKm: 0, liqKm: 0, gasIn: 0, benzinIn: 0, gasSum: 0, benzinSum: 0, extra: 0, cost: 0 });
  const zCls = (v) => (v ? '' : ' vm-zero');
  document.getElementById('panel-month').innerHTML = `
    <div class="card"><div class="card-h"><h3>Oylik jamlanma — ${esc(monthLow(STATE.month))} ${STATE.month.slice(0,4)}</h3>
      <button class="btn btn-sm no-print" type="button" id="btn-pdf-month" title="Jami + har mashina kunma-kun PDF">PDF · jami + kunma-kun</button></div>
    <div class="card-b">
      <div class="dr-kpis no-print">
        <div class="dr-kpi"><span class="dr-kpi-lbl">Jami probeg</span><span class="dr-kpi-val">${fmt(sum.km, 1)} <span style="font-size:12px;font-weight:500;color:#64748b">km</span></span></div>
        <div class="dr-kpi"><span class="dr-kpi-lbl">Olingan gaz</span><span class="dr-kpi-val">${fmt(sum.gasIn, 1)} <span style="font-size:12px;font-weight:500;color:#64748b">m³</span></span></div>
        <div class="dr-kpi"><span class="dr-kpi-lbl">Olingan benzin</span><span class="dr-kpi-val">${fmt(sum.benzinIn, 1)} <span style="font-size:12px;font-weight:500;color:#64748b">l</span></span></div>
        <div class="dr-kpi"><span class="dr-kpi-lbl">Umumiy xarajat</span><span class="dr-kpi-val" style="font-size:16px">${money(sum.cost)}</span></div>
      </div>
      <p class="note no-print" style="margin:0 0 10px;">Har qator — <b>shu mashinaning oylik jamisi</b>. Chapdagi <b>▶</b> yoki qatorga bosing — kunma-kun ochiladi.</p>
      ${mobSwipeHint()}<div class="scroll-x">
      <table class="gtable" id="month-summary-table">
        <thead><tr><th></th><th>№</th><th>Mashina</th><th>Haydovchi</th><th>Probeg (km)</th><th>Gaz km</th><th>Dizel/Benzin km</th><th>Olingan gaz (m³)</th><th>Gaz summa</th><th>Olingan benzin (l)</th><th>Benzin summa</th><th>Qo'shimcha</th><th>Umumiy xarajat</th><th>Gaz qoldiq</th><th>Benzin qoldiq</th></tr></thead>
        <tbody>${rows.map(r => `<tr class="month-sum-row" data-plate="${esc(r.plate)}" title="Kunma-kun ochish">
          <td class="month-caret" aria-hidden="true"><span class="month-caret-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg></span></td>
          <td>${r.n}</td><td><b>${esc(plateDisp(r.plate))}</b></td><td>${esc(r.name)}</td>
          <td class="num${zCls(r.km)}"><b>${fmt(r.km, 2)}</b></td>
          <td class="num${zCls(r.gasKm)}">${fmt(r.gasKm, 2)}</td>
          <td class="num${zCls(r.liqKm)}">${fmt(r.liqKm, 2)}</td>
          <td class="num${zCls(r.gasIn)}">${fmt(r.gasIn, 4)}</td><td class="num${zCls(r.gasSum)}">${money(r.gasSum)}</td>
          <td class="num${zCls(r.benzinIn)}">${fmt(r.benzinIn, 4)}</td><td class="num${zCls(r.benzinSum)}">${money(r.benzinSum)}</td>
          <td class="num${zCls(r.extra)}">${money(r.extra)}</td><td class="num${zCls(r.cost)}">${money(r.cost)}</td>
          <td class="num ${remainClass(r.gasR)}">${fmt(r.gasR, 4)}</td>
          <td class="num ${remainClass(r.benR)}">${fmt(r.benR, 4)}</td>
        </tr>`).join('')}
        <tr class="month-total-row"><td></td><td colspan="3"><b>JAMI (barcha mashinalar)</b></td>
          <td class="num"><b>${fmt(sum.km, 2)}</b></td>
          <td class="num"><b>${fmt(sum.gasKm, 2)}</b></td>
          <td class="num"><b>${fmt(sum.liqKm, 2)}</b></td>
          <td class="num"><b>${fmt(sum.gasIn, 2)}</b></td><td class="num"><b>${money(sum.gasSum)}</b></td>
          <td class="num"><b>${fmt(sum.benzinIn, 2)}</b></td><td class="num"><b>${money(sum.benzinSum)}</b></td>
          <td class="num"><b>${money(sum.extra)}</b></td><td class="num"><b>${money(sum.cost)}</b></td>
          <td></td><td></td></tr>
        </tbody>
      </table>
    </div></div></div>`;
  const pdfMonth = document.getElementById('btn-pdf-month');
  if (pdfMonth) pdfMonth.onclick = () => downloadFuelPdf('month').catch(err => toast(err.message));
  bindMonthExpand(document.getElementById('month-summary-table'));
}

function renderOfficial() {
  const firm = STATE.meta.firm || {};
  const list = reportFleet().map(f => {
    const car = getCar(f.car);
    const t = totals(calcCar(car));
    return { f, car, t };
  }).filter(x => x.t.km || x.t.gasIn || x.t.benzinIn || x.t.gasUsed || x.t.benUsed);
  const [y, mo] = STATE.month.split('-');
  const titleM = monthLow(STATE.month);
  const zCls = (v) => (v ? '' : ' vm-zero');
  const modelOfCar = (f) => {
    if (f.brand) return f.brand;
    if (typeof fleetModelOf === 'function' && typeof FLEET_MODELS !== 'undefined') {
      const m = fleetModelOf(f.car);
      if (m && FLEET_MODELS[m] && FLEET_MODELS[m].t) return FLEET_MODELS[m].t;
    }
    return '—';
  };
  document.getElementById('panel-official').innerHTML = `
    <div class="card">
      <div class="card-h no-print"><h3>Rasmiy oylik hisobot — ${esc(titleM)} ${y}</h3>
        <div class="row-btns" style="margin:0">
          <button class="btn btn-gold btn-sm" type="button" id="btn-pdf-official">PDF yuklab olish</button>
          <button class="btn btn-ink btn-sm" type="button" id="off-xlsx">Shablon Excel</button>
        </div>
      </div>
      <div class="card-b">
        <div class="params no-print" style="margin-bottom:12px;">
          <div class="fld"><label>Firma nomi</label><input id="firm-name" value="${esc(firm.name || '')}"></div>
          <div class="fld"><label>Direktor F.I.O.</label><input id="firm-director" value="${esc(firm.director || '')}" placeholder="masalan Karimov A.A."></div>
          <div class="fld"><label>Mexanik F.I.O.</label><input id="firm-mechanic" value="${esc(firm.mechanic || '')}" placeholder="masalan Rahimov B."></div>
        </div>
        <div class="off-doc-head">
          <div class="off-doc-title">
            ОТЧЕТ об израсходовании топлива автотранспортными средствами<br>
            <span style="color:#1a5fb4">${esc(firm.name || 'VAKSINA HEALTHCARE MChJ')}</span> · ${esc(titleM)} ${y} г.
          </div>
          <div class="off-doc-sign">
            <div style="font-size:10.5px;letter-spacing:.12em;font-weight:700;color:#5a7190;">УТВЕРЖДАЮ</div>
            <div><b>Bosh direktor</b> ${esc(firm.director || '_______________')}</div>
            <div class="muted">${esc(firm.name || 'VAKSINA HEALTHCARE MChJ')}</div>
          </div>
        </div>
        <p class="mob-swipe-hint no-print">Jadvalni chap-o‘ng suring.</p>
        <div class="scroll-x">
        <table class="gtable">
          <thead><tr>
            <th>№</th><th>Marka</th><th>Gos №</th><th>F.I.O. voditelya</th><th>Yoqilg'i</th>
            <th>Norma (100 km)</th><th>Qoldiq (oy boshi)</th><th>Olingan</th><th>Qiymati (so'm)</th>
            <th>Probeg (km)</th><th>Sarflangan</th><th>Qoldiq (oy oxiri)</th><th>Pul sarfi (so'm)</th>
          </tr></thead>
          <tbody>${list.map((x, i) => {
            const gNeg = x.t.gasR < -0.0001 ? 'neg' : (x.t.gasR > 0.0001 ? 'pos' : 'vm-zero');
            const bNeg = x.t.benR < -0.0001 ? 'neg' : (x.t.benR > 0.0001 ? 'pos' : 'vm-zero');
            const liqLabel = liquidFuelLabel(x.car.fuelType);
            return `<tr class="row-gaz">
              <td rowspan="2">${i + 1}</td>
              <td rowspan="2" style="color:#334155;font-weight:500">${esc(modelOfCar(x.f))}</td>
              <td rowspan="2"><b>${esc(plateDisp(x.f.car))}</b></td>
              <td rowspan="2">${esc(x.f.name)}</td>
              <td><span class="dr-mode-badge">GAZ (m³)</span></td>
              <td class="num">${fmt(x.car.gasNorm, 2)}</td>
              <td class="num${zCls(x.car.gasStart)}">${fmt(x.car.gasStart, 4)}</td>
              <td class="num${zCls(x.t.gasIn)}">${fmt(x.t.gasIn, 4)}</td>
              <td class="num${zCls(x.t.gasSum)}">${money(x.t.gasSum)}</td>
              <td class="num" rowspan="2"><b>${fmt(x.t.km, 2)}</b></td>
              <td class="num${zCls(x.t.gasUsed)}">${fmt(x.t.gasUsed, 4)}</td>
              <td class="num ${gNeg}">${fmt(x.t.gasR, 4)}</td>
              <td class="num${zCls(x.t.cost)}" rowspan="2"><b>${money(x.t.cost)}</b></td>
            </tr>
            <tr class="row-ben">
              <td><span class="dr-mode-badge liq">${esc(liqLabel)}</span></td>
              <td class="num">${fmt(x.car.benzinNorm, 2)}</td>
              <td class="num${zCls(x.car.benzinStart)}">${fmt(x.car.benzinStart, 4)}</td>
              <td class="num${zCls(x.t.benzinIn)}">${fmt(x.t.benzinIn, 4)}</td>
              <td class="num${zCls(x.t.benzinSum)}">${money(x.t.benzinSum)}</td>
              <td class="num${zCls(x.t.benUsed)}">${fmt(x.t.benUsed, 4)}</td>
              <td class="num ${bNeg}">${fmt(x.t.benR, 4)}</td>
            </tr>`;
          }).join('')}</tbody>
        </table>
        </div>
        <p class="note" style="margin-top:16px;">Mexanik: ${esc(firm.mechanic || '_______________')} &nbsp;&nbsp; Hisobchi: _______________</p>
      </div>
    </div>`;
  const saveFirm = async () => {
    STATE.meta.firm = {
      name: document.getElementById('firm-name').value.trim() || 'VAKSINA HEALTHCARE MChJ',
      director: document.getElementById('firm-director').value.trim(),
      mechanic: document.getElementById('firm-mechanic').value.trim()
    };
    STATE.firmDirty = true;
    await saveMeta({ sections: ['firm'] });
  };
  ['firm-name','firm-director','firm-mechanic'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('change', () => saveFirm().catch(err => toast(err.message)));
  });
  const xbtn = document.getElementById('off-xlsx');
  if (xbtn) xbtn.onclick = exportExcel;
  const pdfOff = document.getElementById('btn-pdf-official');
  if (pdfOff) pdfOff.onclick = () => downloadFuelPdf('official').catch(err => toast(err.message));
}

function collectFills() {
  const out = [];
  reportFleet().forEach(f => {
    calcCar(getCar(f.car)).forEach(r => {
      if (r.gasIn > 0) out.push({ plate: f.car, name: f.name, short: f.short, d: r.d, station: r.station, type: 'Gaz', qty: r.gasIn, price: r.gasPrice, sum: r.gasSum, kind: 'gaz' });
      if (r.benzinIn > 0) out.push({ plate: f.car, name: f.name, short: f.short, d: r.d, station: r.station, type: ['dizel', 'dizel_gaz'].includes(getCar(f.car).fuelType) ? 'Dizel' : 'Benzin', qty: r.benzinIn, price: r.benzinPrice, sum: r.benzinSum, kind: 'benzin' });
    });
  });
  return out;
}

function renderStations() {
  const all = collectFills();
  const filt = STATE.stationFilter;
  const fills = all.filter(f => filt === 'all' || (filt === 'gaz' && f.kind === 'gaz') || (filt === 'benzin' && f.kind === 'benzin'));
  const groups = {};
  fills.forEach(f => {
    if (!groups[f.plate]) groups[f.plate] = { plate: f.plate, name: f.name, rows: [], gas: 0, ben: 0, sum: 0 };
    groups[f.plate].rows.push(f);
    if (f.kind === 'gaz') groups[f.plate].gas += f.qty; else groups[f.plate].ben += f.qty;
    groups[f.plate].sum += f.sum;
  });
  const list = STATE.meta.stations || [];
  document.getElementById('panel-stations').innerHTML = `
    <div class="card"><div class="card-h"><h3>Zapravka reestri — ${esc(monthLow(STATE.month))} ${STATE.month.slice(0,4)}</h3>
      <button class="btn btn-ink btn-sm no-print" type="button" id="btn-pdf-stations">PDF yuklab olish</button></div>
      <div class="card-b">
        <div class="hint">Bu reestr kunlik kiritishdan avtomatik yig'iladi. Admin zapravka nomini kunlik jadvalda yoki pastda qo'lda o'zgartiradi.</div>
        <div class="row-btns add-row no-print" style="margin:0 0 10px;">
          <input id="st-new" class="j-search" placeholder="Yangi zapravka nomi">
          <button class="btn btn-gold btn-sm" type="button" id="st-add">Qo'shish</button>
        </div>
        <div class="subtabs no-print">
          <button type="button" class="subtab${filt==='all'?' on':''}" data-f="all">Hammasi</button>
          <button type="button" class="subtab${filt==='gaz'?' on':''}" data-f="gaz">Faqat gaz</button>
          <button type="button" class="subtab${filt==='benzin'?' on':''}" data-f="benzin">Faqat benzin/dizel</button>
        </div>
        ${Object.keys(groups).length ? mobSwipeHint() : ''}
        ${Object.keys(groups).map(p => {
          const g = groups[p];
          return `<div style="margin-bottom:14px;">
            <div class="st-car-head">
              <span>${esc(plateDisp(g.plate))} — <span style="font-weight:500;color:#475569">${esc(g.name)}</span></span>
              <span class="st-car-meta">${g.gas ? fmt(g.gas, 2) + ' m³ ' : ''}${g.ben ? fmt(g.ben, 2) + ' l · ' : ''}${money(g.sum)}</span>
            </div>
            <div class="scroll-x"><table class="gtable"><thead><tr><th>Kun</th><th>Zapravka</th><th>Tur</th><th>Miqdor</th><th>Narx</th><th>Summa</th></tr></thead>
            <tbody>${g.rows.map(r => `<tr>
              <td><b>${r.d}</b></td><td>${esc(r.station)}</td><td><span class="dr-mode-badge${r.kind === 'gaz' ? '' : ' liq'}">${esc(r.type)}</span></td>
              <td class="num">${fmt(r.qty, 4)}</td><td class="num">${money(r.price)}</td><td class="num"><b>${money(r.sum)}</b></td>
            </tr>`).join('')}
            <tr class="dr-jami-row"><td colspan="3"><b>Jami</b></td>
              <td class="num"><b>${g.gas ? fmt(g.gas, 3) + ' m³' : ''} ${g.ben ? fmt(g.ben, 3) + ' l' : ''}</b></td>
              <td></td><td class="num"><b>${money(g.sum)}</b></td></tr>
            </tbody></table></div>
          </div>`;
        }).join('') || '<p class="note">Bu oyda quyish yo\'q.</p>'}
        <h3 style="margin:16px 0 8px;font-size:12px;letter-spacing:.1em;text-transform:uppercase;">Zapravka nomlari</h3>
        <table class="gtable"><thead><tr><th>Nomi</th><th></th></tr></thead>
        <tbody>${list.map((s,i) => `<tr><td>${esc(s)}</td>
          <td>${(window.VmEatDelete && VmEatDelete.markup({ className: 'st-del eat-del--sm', 'data-i': String(i) })) || `<button class="btn btn-ink btn-sm st-del" data-i="${i}" type="button">O'chirish</button>`}</td></tr>`).join('') || '<tr><td colspan="2" class="muted">Hali yo\'q</td></tr>'}
        </tbody></table>
      </div></div>`;
  document.querySelectorAll('#panel-stations .subtab').forEach(b => {
    b.onclick = () => { STATE.stationFilter = b.getAttribute('data-f'); renderStations(); };
  });
  const add = document.getElementById('st-add');
  if (add) add.onclick = async () => {
    const v = (document.getElementById('st-new').value || '').trim();
    if (!v) return;
    STATE.meta.stations = STATE.meta.stations || [];
    if (!STATE.meta.stations.includes(v)) STATE.meta.stations.push(v);
    STATE.stationsDirty = true;
    await saveMeta({ sections: ['stations'] });
    renderStations();
    stationDatalist();
  };
  document.querySelectorAll('.st-del').forEach(btn => {
    btn.onclick = async () => {
      const i = Number(btn.getAttribute('data-i'));
      if (window.VmEatDelete) {
        const ok = await VmEatDelete.run(btn, {
          confirm: 'Bu zapravka nomini o\'chirasizmi?',
          action: async () => {
            STATE.meta.stations.splice(i, 1);
            STATE.stationsDirty = true;
            await saveMeta({ sections: ['stations'] });
          }
        });
        if (ok) {
          renderStations();
          stationDatalist();
        }
        return;
      }
      STATE.meta.stations.splice(i, 1);
      STATE.stationsDirty = true;
      await saveMeta({ sections: ['stations'] });
      renderStations();
      stationDatalist();
    };
  });
  const pdfSt = document.getElementById('btn-pdf-stations');
  if (pdfSt) pdfSt.onclick = () => downloadFuelPdf('stations').catch(err => toast(err.message));
}

function renderGasAct() {
  const [y, mo] = STATE.month.split('-').map(Number);
  const next = new Date(y, mo, 1);
  const nextStr = String(next.getDate()).padStart(2,'0') + '.' + String(next.getMonth()+1).padStart(2,'0') + '.' + next.getFullYear();
  const startStr = '01.' + String(mo).padStart(2,'0') + '.' + y;
  const lastDay = daysInMonth(STATE.month);
  const rows = reportFleet().map((f, i) => {
    const car = getCar(f.car);
    const t = totals(calcCar(car));
    return { n: i + 1, f, car, t };
  });
  const sum = rows.reduce((a, r) => {
    a.start += n(r.car.gasStart); a.in += r.t.gasIn; a.km += r.t.gasKm; a.used += r.t.gasUsed; a.end += r.t.gasR;
    return a;
  }, { start: 0, in: 0, km: 0, used: 0, end: 0 });
  const gasBrandOf = (f) => {
    if (f.brand) return f.brand;
    if (typeof fleetModelOf === 'function' && typeof FLEET_MODELS !== 'undefined') {
      const m = fleetModelOf(f.car);
      if (m && FLEET_MODELS[m] && FLEET_MODELS[m].t) return FLEET_MODELS[m].t;
    }
    return '—';
  };
  const zCls = (v) => (v ? '' : ' vm-zero');
  document.getElementById('panel-gasact').innerHTML = `
    <div class="card">
      <div class="card-h no-print"><h3>Gaz dalolatnomasi — ${esc(monthLow(STATE.month))} ${y}</h3>
        <button class="btn btn-gold btn-sm" type="button" id="btn-pdf-gasact">PDF yuklab olish</button></div>
      <div class="card-b">
        <div class="off-doc-head">
          <div class="off-doc-title">GAZ DALOLATNOMASI<br><span style="color:#1a5fb4;font-size:12.5px">${esc(monthLow(STATE.month))} ${y} · ${rows.length} ta mashina</span></div>
          <div class="off-doc-sign">Jami sarf: <b>${fmt(sum.used, 3)} m³</b><br>Oxirgi qoldiq: <b>${fmt(sum.end, 3)} m³</b></div>
        </div>
        <p class="mob-swipe-hint no-print">Jadvalni chap-o‘ng suring. Pastida <b>JAMI</b>.</p>
        <div class="scroll-x">
        <table class="gtable">
          <thead><tr>
            <th>№</th><th>Mas'ul haydovchi F.I.Sh.</th><th>Avtomobil markasi</th><th>Davlat raqami</th>
            <th>${esc(startStr)} qoldiq (m³)</th><th>To'ldirilgan (m³)</th><th>Meyyor (100km, m³)</th>
            <th>Gazda bosib o'tgan (km)</th><th>Meyyor bo'yicha sarf (m³)</th><th>${esc(nextStr)} qoldiq (m³)</th>
          </tr></thead>
          <tbody>${rows.map(r => `<tr>
            <td>${r.n}</td><td>${esc(r.f.name)}</td><td style="color:#334155;font-weight:500">${esc(gasBrandOf(r.f))}</td><td><b>${esc(plateDisp(r.f.car))}</b></td>
            <td class="num${zCls(r.car.gasStart)}">${fmt(r.car.gasStart, 4)}</td>
            <td class="num${zCls(r.t.gasIn)}">${fmt(r.t.gasIn, 4)}</td>
            <td class="num">${fmt(r.car.gasNorm, 2)}</td>
            <td class="num${zCls(r.t.gasKm)}"><b>${fmt(r.t.gasKm, 2)}</b></td>
            <td class="num${zCls(r.t.gasUsed)}">${fmt(r.t.gasUsed, 4)}</td>
            <td class="num ${remainClass(r.t.gasR)}">${fmt(r.t.gasR, 4)}</td>
          </tr>`).join('')}
          <tr class="dr-jami-row"><td colspan="4"><b>JAMI</b></td>
            <td class="num"><b>${fmt(sum.start, 3)}</b></td>
            <td class="num"><b>${fmt(sum.in, 3)}</b></td><td></td>
            <td class="num"><b>${fmt(sum.km, 2)}</b></td>
            <td class="num"><b>${fmt(sum.used, 3)}</b></td>
            <td class="num"><b>${fmt(sum.end, 3)}</b></td></tr>
          </tbody>
        </table>
        </div>
        <p class="note" style="margin-top:14px;">${lastDay}.${String(mo).padStart(2,'0')}.${y} holatiga jami ${fmt(sum.used, 3)} m³ gaz sarflandi. ${nextStr} qoldiq: ${fmt(sum.end, 3)} m³.</p>
        <p class="note">Imzo: _________________</p>
      </div>
    </div>`;
  const pdfGas = document.getElementById('btn-pdf-gasact');
  if (pdfGas) pdfGas.onclick = () => downloadFuelPdf('gasact').catch(err => toast(err.message));
}

function monthTotalsFor(ym, carsMap) {
  const hold = STATE.month;
  STATE.month = ym;
  const t = { km: 0, gasIn: 0, benzinIn: 0, gasSum: 0, benzinSum: 0, extra: 0, cost: 0 };
  const merged = {};
  Object.keys(carsMap || {}).forEach(k => {
    const c = plateCompact(k);
    if (!c || !carsMap[k]) return;
    merged[c] = merged[c] ? mergeCarRecs(merged[c], carsMap[k]) : carsMap[k];
  });
  Object.keys(merged).forEach(plate => {
    const x = totals(calcCar(merged[plate]));
    t.km += x.km; t.gasIn += x.gasIn; t.benzinIn += x.benzinIn;
    t.gasSum += x.gasSum; t.benzinSum += x.benzinSum; t.extra += x.extra; t.cost += x.cost;
  });
  STATE.month = hold;
  return t;
}

async function renderYear() {
  const year = STATE.month.slice(0, 4);
  if (!STATE.yearMonths._year || STATE.yearMonths._year !== year) {
    const d = await vmApi('/api/office/fuel/year?year=' + year);
    STATE.yearMonths = Object.assign({ _year: year }, d.months || {});
  }
  const months = [];
  for (let m = 1; m <= 12; m++) months.push(year + '-' + String(m).padStart(2, '0'));
  const currentMonth = STATE.month;
  const perMonth = months.map(ym => {
    const cars = currentMonth === ym ? STATE.cars : ((STATE.yearMonths[ym] || {}).cars || {});
    return Object.assign({ ym }, monthTotalsFor(ym, cars));
  });
  const ysum = perMonth.reduce((a, r) => {
    a.km += r.km; a.gasIn += r.gasIn; a.benzinIn += r.benzinIn; a.gasSum += r.gasSum; a.benzinSum += r.benzinSum; a.cost += r.cost;
    return a;
  }, { km: 0, gasIn: 0, benzinIn: 0, gasSum: 0, benzinSum: 0, cost: 0 });
  document.getElementById('panel-year').innerHTML = `
    <div class="hm-kpis">
      <div class="hm-kpi">
        <div class="hm-kpi-top"><span class="hm-kpi-lbl">Yillik gaz</span><span class="hm-kpi-ico sky"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M10 2s5 5.2 5 9a5 5 0 1 1-10 0c0-3.8 5-9 5-9z"/></svg></span></div>
        <div class="hm-kpi-val">${fmtNum(ysum.gasIn)} <span style="font-size:13px;font-weight:500;color:#64748b">m³</span></div>
        <div class="hm-kpi-sub">Xarajat: ${money(ysum.gasSum)}</div>
      </div>
      <div class="hm-kpi">
        <div class="hm-kpi-top"><span class="hm-kpi-lbl">Yillik benzin</span><span class="hm-kpi-ico amber"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M5 17V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v12"/><path d="M3 17h14M8 10h4"/></svg></span></div>
        <div class="hm-kpi-val">${fmtNum(ysum.benzinIn)} <span style="font-size:13px;font-weight:500;color:#64748b">l</span></div>
        <div class="hm-kpi-sub">Xarajat: ${money(ysum.benzinSum)}</div>
      </div>
      <div class="hm-kpi">
        <div class="hm-kpi-top"><span class="hm-kpi-lbl">Umumiy xarajat</span><span class="hm-kpi-ico purple"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="2" y="5" width="16" height="10" rx="2"/><circle cx="10" cy="10" r="2"/></svg></span></div>
        <div class="hm-kpi-val" style="font-size:19px">${money(ysum.cost)}</div>
        <div class="hm-kpi-sub">${esc(year)} yil jami</div>
      </div>
      <div class="hm-kpi">
        <div class="hm-kpi-top"><span class="hm-kpi-lbl">Yillik masofa</span><span class="hm-kpi-ico green"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 15l4.5-4.5 3.5 3.5L17 7"/><path d="M13 7h4v4"/></svg></span></div>
        <div class="hm-kpi-val">${fmtNum(ysum.km)} <span style="font-size:13px;font-weight:500;color:#64748b">km</span></div>
        <div class="hm-kpi-sub">Jami probeg</div>
      </div>
    </div>
    <div class="card"><div class="card-h"><h3>${esc(year)} yil — oyma-oy jamlanma</h3>
      <button class="btn btn-ink btn-sm no-print" type="button" id="btn-pdf-year">PDF yuklab olish</button></div>
    <div class="card-b">${mobSwipeHint()}<div class="scroll-x">
      <table class="gtable">
        <thead><tr><th>Oy</th><th>Probeg (km)</th><th>Gaz (m³)</th><th>Gaz summa</th><th>Benzin (l)</th><th>Benzin summa</th><th>Jami (so'm)</th></tr></thead>
        <tbody>${perMonth.map(r => `<tr>
          <td><b>${esc(UZ_M[Number(r.ym.slice(5))-1])}</b></td>
          <td class="num">${r.km ? fmtNum(r.km) : '<span class="vm-zero">—</span>'}</td>
          <td class="num">${r.gasIn ? fmtNum(r.gasIn) : '<span class="vm-zero">—</span>'}</td>
          <td class="num">${r.gasSum ? money(r.gasSum) : '<span class="vm-zero">—</span>'}</td>
          <td class="num">${r.benzinIn ? fmtNum(r.benzinIn) : '<span class="vm-zero">—</span>'}</td>
          <td class="num">${r.benzinSum ? money(r.benzinSum) : '<span class="vm-zero">—</span>'}</td>
          <td class="num"><b>${r.cost ? money(r.cost) : '<span class="vm-zero">—</span>'}</b></td>
        </tr>`).join('')}
        <tr class="dr-jami-row"><td><b>JAMI</b></td>
          <td class="num"><b>${fmtNum(ysum.km)}</b></td>
          <td class="num"><b>${fmtNum(ysum.gasIn)}</b></td>
          <td class="num"><b>${money(ysum.gasSum)}</b></td>
          <td class="num"><b>${fmtNum(ysum.benzinIn)}</b></td>
          <td class="num"><b>${money(ysum.benzinSum)}</b></td>
          <td class="num"><b>${money(ysum.cost)}</b></td></tr>
        </tbody>
      </table>
    </div></div></div>`;
  const pdfYear = document.getElementById('btn-pdf-year');
  if (pdfYear) pdfYear.onclick = () => downloadFuelPdf('year').catch(err => toast(err.message));
}

function docLeftClass(left) {
  if (left == null) return '';
  if (left < 0) return 'st-dead';
  if (left <= 15) return 'st-hot';
  if (left <= 30) return 'st-warn';
  if (left <= 45) return 'st-mid';
  return 'st-ok';
}

function docLeftLabel(left) {
  if (left == null) return 'kiritilmagan';
  if (left < 0) return 'muddati o\'tgan ' + Math.abs(left) + ' kun';
  return left + ' kun';
}

function docsStatusGroup(left) {
  if (left == null) return '';
  if (left < 0) return 'Muddati o\'tgan';
  if (left <= 15) return '15 kun ichida';
  if (left <= 30) return '30 kun ichida';
  if (left <= 45) return '45 kun ichida';
  return 'Amalda';
}

function docsStatusRgb(left) {
  if (left == null) return '64748B';
  if (left < 0) return 'B91C1C';
  if (left <= 15) return 'C2410C';
  if (left <= 30) return 'B45309';
  if (left <= 45) return 'A16207';
  return '15803D';
}

/** Jadvaldagi hujjat muddatlari — ekrandagi sana va qolgan kun. */
function docsExportRows() {
  return fleet().map((f, i) => {
    const rec = docsRecForPlate(f.car);
    const docs = DOC_KEYS.map(dk => {
      const due = normalizeDueYmd(rec[dk.k] && rec[dk.k].due);
      const left = daysLeft(due);
      return {
        title: dk.t,
        dueDisp: due ? dueDisp(due) : '',
        left,
        label: docLeftLabel(left),
        group: docsStatusGroup(left)
      };
    });
    return { n: i + 1, plate: plateDisp(f.car), name: f.name || '', docs };
  });
}

function docsAlertRows() {
  const rows = [];
  fleet().forEach(f => {
    const rec = docsRecForPlate(f.car);
    DOC_KEYS.forEach(dk => {
      const due = normalizeDueYmd(rec[dk.k] && rec[dk.k].due);
      const left = daysLeft(due);
      if (left == null || left > 45) return;
      rows.push({
        group: docsStatusGroup(left),
        plate: plateDisp(f.car),
        name: f.name || '',
        title: dk.t,
        dueDisp: dueDisp(due),
        left,
        label: docLeftLabel(left)
      });
    });
  });
  rows.sort((a, b) => a.left - b.left);
  return rows;
}

function exportDocsExcel() {
  if (typeof XLSX === 'undefined') { toast('Excel kutubxonasi yuklanmadi'); return; }
  if (typeof excelSheetFromAoa !== 'function') { toast('Excel stil moduli yuklanmadi'); return; }
  const today = dueDisp(todayYmd());
  const cars = docsExportRows();
  const head = ['№', 'Mashina', 'Haydovchi'];
  DOC_KEYS.forEach(dk => {
    head.push(dk.t + ' (sana)');
    head.push(dk.t + ' (holat)');
  });
  const aoa = [['Hujjat muddatlari — ' + today], head];
  cars.forEach(c => {
    const row = [c.n, c.plate, c.name];
    c.docs.forEach(d => {
      row.push(d.dueDisp);
      row.push(d.label);
    });
    aoa.push(row);
  });
  const ws = excelSheetFromAoa(aoa, {
    titleRow: 0,
    headerRow: 1,
    centerCols: [0, 1, 3, 5, 7, 9],
    minWidths: [5, 16, 28, 16, 22, 16, 22, 16, 22, 18, 22]
  });
  cars.forEach((c, i) => {
    c.docs.forEach((d, di) => {
      const addr = XLSX.utils.encode_cell({ r: 2 + i, c: 4 + di * 2 });
      const cell = ws[addr];
      if (!cell || !cell.s) return;
      cell.s.font = Object.assign({}, cell.s.font, {
        color: { rgb: docsStatusRgb(d.left) },
        bold: d.left != null && d.left <= 45
      });
    });
  });
  const alerts = [['Yaqin va o\'tgan muddatlar — ' + today], ['Guruh', 'Mashina', 'Haydovchi', 'Hujjat', 'Tugash sanasi', 'Holat']];
  docsAlertRows().forEach(a => alerts.push([a.group, a.plate, a.name, a.title, a.dueDisp, a.label]));
  if (alerts.length === 2) alerts.push(['45 kun ichida ogohlantirish yo\'q', '', '', '', '', '']);
  const wsA = excelSheetFromAoa(alerts, {
    titleRow: 0,
    headerRow: 1,
    centerCols: [1, 4],
    minWidths: [18, 16, 28, 20, 16, 24]
  });
  docsAlertRows().forEach((a, i) => {
    [0, 5].forEach(col => {
      const cell = wsA[XLSX.utils.encode_cell({ r: 2 + i, c: col })];
      if (!cell || !cell.s) return;
      cell.s.font = Object.assign({}, cell.s.font, { color: { rgb: docsStatusRgb(a.left) }, bold: true });
    });
  });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Hujjat muddatlari');
  XLSX.utils.book_append_sheet(wb, wsA, 'Ogohlantirish');
  XLSX.writeFile(wb, 'hujjat-muddatlari-' + todayYmd() + '.xlsx');
  toast('Hujjat muddatlari Excel yuklab olindi');
}

async function downloadDocsPdf() {
  const JsPDF = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
  if (!JsPDF) throw new Error('PDF moduli yuklanmadi. Sahifani yangilang (Ctrl+F5).');
  toast('PDF tayyorlanmoqda...');
  const fonts = await loadFuelPdfFonts();
  const firm = (STATE.meta && STATE.meta.firm) || {};
  const firmName = firm.name || 'VAKSINA HEALTHCARE MChJ';
  const today = dueDisp(todayYmd());
  const cars = docsExportRows();
  const alerts = docsAlertRows();
  const doc = new JsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' });
  applyFuelPdfFont(doc, fonts);
  const w = 297;
  const h = 210;
  fuelPdfHeader(doc, w, today, 'HUJJAT MUDDATLARI');
  fuelPdfF(doc, 'bold');
  doc.setFontSize(15);
  doc.setTextColor(18, 21, 28);
  doc.text('Hujjat muddatlari hisoboti', 12, 34);
  fuelPdfF(doc, 'normal');
  doc.setFontSize(9);
  doc.setTextColor(42, 48, 58);
  doc.text(firmName + '  ·  hisobot kuni ' + today, 12, 41);
  const startY = fuelPdfKpis(doc, 46, [
    ['MASHINA', String(cars.length)],
    ['MUDDATI O\'TGAN', String(alerts.filter(a => a.left < 0).length)],
    ['15 KUN ICHIDA', String(alerts.filter(a => a.left >= 0 && a.left <= 15).length)],
    ['30 KUN ICHIDA', String(alerts.filter(a => a.left > 15 && a.left <= 30).length)],
    ['45 KUN ICHIDA', String(alerts.filter(a => a.left > 30 && a.left <= 45).length)]
  ], w);
  const head = [['№', 'Mashina', 'Haydovchi'].concat(DOC_KEYS.reduce((acc, dk) => acc.concat([dk.t, 'Holat']), []))];
  const body = cars.map(c => {
    const row = [c.n, c.plate, c.name];
    c.docs.forEach(d => { row.push(d.dueDisp || '—'); row.push(d.label); });
    return row;
  });
  fuelPdfTable(doc, w, {
    pageLabel: today,
    startY,
    head,
    body,
    styles: { fontSize: 7, cellPadding: 1.4 },
    headStyles: { fontSize: 6.5 },
    columnStyles: {
      0: { cellWidth: 10, halign: 'center' },
      1: { cellWidth: 26 },
      2: { cellWidth: 38 },
      3: { halign: 'center' }, 4: { halign: 'left' },
      5: { halign: 'center' }, 6: { halign: 'left' },
      7: { halign: 'center' }, 8: { halign: 'left' },
      9: { halign: 'center' }, 10: { halign: 'left' }
    },
    didParseCell: (data) => {
      if (data.section !== 'body') return;
      const car = cars[data.row.index];
      if (!car || data.column.index < 3) return;
      const di = Math.floor((data.column.index - 3) / 2);
      const item = car.docs[di];
      if (!item || item.left == null || item.left > 45) return;
      const rgb = docsStatusRgb(item.left);
      const r = parseInt(rgb.slice(0, 2), 16);
      const g = parseInt(rgb.slice(2, 4), 16);
      const b = parseInt(rgb.slice(4, 6), 16);
      data.cell.styles.textColor = [r, g, b];
      data.cell.styles.fontStyle = 'bold';
    }
  });
  fuelPdfFooter(doc, w, h, 'Hujjat muddatlari · ' + today);
  doc.save('hujjat-muddatlari-' + todayYmd() + '.pdf');
  toast('Hujjat muddatlari PDF yuklab olindi');
}

function docCell(car, key, rec) {
  const d = rec[key] || { due: '', months: 12 };
  const due = normalizeDueYmd(d.due);
  const left = daysLeft(due);
  const cls = docLeftClass(left);
  const lab = docLeftLabel(left);
  return `<td>
    <input type="date" data-doc="${esc(car)}" data-k="${key}" data-f="due" value="${esc(due)}" title="Muddat tugash sanasi — qanday kiritilsa shunday saqlanadi">
    <div class="doc-row">
      <input type="number" min="1" max="60" data-doc="${esc(car)}" data-k="${key}" data-f="months" value="${d.months || 12}" style="width:56px;height:26px;" title="Faqat «Bugundan» uchun davr (oy)">
      <span class="muted">oy</span>
      <button type="button" class="btn btn-ink btn-sm doc-renew" data-doc="${esc(car)}" data-k="${key}" title="Kiritilgan sanaga oy QO'SHMAYDI. Bugundan yangi muddat belgilaydi (bugun + N oy)">Bugundan</button>
    </div>
    <div class="badge doc-left-badge ${cls}" style="margin-top:4px;height:auto;padding:4px 8px;" title="${due ? ('Muddat: ' + dueDisp(due)) : ''}">${esc(lab)}</div>
  </td>`;
}

function renderDocs() {
  const today = todayYmd();
  const alerts = collectDocAlerts();
  const overdue = alerts.filter(d => d.left < 0);
  const hot = alerts.filter(d => d.left >= 0 && d.left <= 15);
  const warn30 = alerts.filter(d => d.left > 15 && d.left <= 30);
  const warn45 = alerts.filter(d => d.left > 30 && d.left <= 45);
  const alertLine = (a) =>
    `<div class="doc-alert-line"><b>${esc(plateDisp(a.car))}</b> ${esc(a.name)} — ${esc(a.title)} → ` +
    (a.left < 0
      ? ('<b>muddati o\'tgan ' + Math.abs(a.left) + ' kun</b>')
      : ('<b>' + a.left + ' kun qoldi</b>')) +
    ` <span class="muted">(${esc(dueDisp(a.due))})</span></div>`;
  document.getElementById('panel-docs').innerHTML = `
    <div class="card"><div class="card-h"><h3>Hujjat muddatlari hisoboti — ${esc(dueDisp(today))}</h3>
      <div class="row-btns no-print">
        <button class="btn btn-ink btn-sm" type="button" id="btn-excel-docs">Excel yuklab olish</button>
        <button class="btn btn-gold btn-sm" type="button" id="btn-pdf-docs">PDF yuklab olish</button>
      </div>
    </div>
      <div class="card-b">
        <div class="dr-kpis no-print">
          <div class="dr-kpi" style="border-color:${overdue.length ? '#fecaca' : '#d7e3f0'};background:${overdue.length ? '#fef2f2' : '#f7fafd'}"><span class="dr-kpi-lbl">Muddati o'tgan</span><span class="dr-kpi-val" style="color:${overdue.length ? '#dc2626' : '#0b1f3a'}">${overdue.length}</span></div>
          <div class="dr-kpi" style="border-color:${hot.length ? '#fed7aa' : '#d7e3f0'};background:${hot.length ? '#fff7ed' : '#f7fafd'}"><span class="dr-kpi-lbl">15 kun ichida</span><span class="dr-kpi-val" style="color:${hot.length ? '#ea580c' : '#0b1f3a'}">${hot.length}</span></div>
          <div class="dr-kpi"><span class="dr-kpi-lbl">30 kun ichida</span><span class="dr-kpi-val">${warn30.length}</span></div>
          <div class="dr-kpi"><span class="dr-kpi-lbl">45 kun ichida</span><span class="dr-kpi-val">${warn45.length}</span></div>
        </div>
        <div class="hint">
          <b>Sana = muddat tugash kuni.</b> Kalendardan tanlang — aynan shu sana saqlanadi, tizim oy qo‘shmaydi.
          Pastdagi kunlar faqat shu sanadan hisoblanadi (masalan 28.06.2027 → shu kungacha qolgan kun).
          <b>Bugundan</b> — faqat yangi muddat kerak bo‘lganda: bugun + N oy (eski sanaga qo‘shilmaydi).
        </div>
        ${overdue.length ? `<div class="doc-alert-box doc-alert-dead"><div class="doc-alert-title">Muddati o'tgan</div>${overdue.map(alertLine).join('')}</div>` : ''}
        ${hot.length ? `<div class="doc-alert-box doc-alert-hot"><div class="doc-alert-title">15 kun ichida</div>${hot.map(alertLine).join('')}</div>` : ''}
        ${warn30.length ? `<div class="doc-alert-box doc-alert-warn"><div class="doc-alert-title">30 kun ichida</div>${warn30.map(alertLine).join('')}</div>` : ''}
        ${warn45.length ? `<div class="doc-alert-box doc-alert-mid"><div class="doc-alert-title">45 kun ichida</div>${warn45.map(alertLine).join('')}</div>` : ''}
        <p class="mob-swipe-hint no-print">Jadvalni chap-o‘ng suring. Qizil / to‘q sariq — muddat yaqin yoki o‘tgan.</p>
        <div class="scroll-x">
          <table class="gtable">
            <thead><tr><th>№</th><th>Mashina</th><th>Haydovchi</th>${DOC_KEYS.map(d => `<th>${esc(d.t)}</th>`).join('')}</tr></thead>
            <tbody>${fleet().map((f, i) => {
              const rec = docsRecForPlate(f.car);
              return `<tr><td>${i + 1}</td><td>${esc(plateDisp(f.car))}</td><td>${esc(f.name)}</td>${DOC_KEYS.map(d => docCell(f.car, d.k, rec)).join('')}</tr>`;
            }).join('')}</tbody>
          </table>
        </div>
      </div></div>`;
  document.getElementById('panel-docs').querySelectorAll('input').forEach(el => {
    el.addEventListener('change', async () => {
      const plate = el.getAttribute('data-doc');
      const k = el.getAttribute('data-k');
      const f = el.getAttribute('data-f');
      if (!plate || !k) return;
      const dest = ensureDocsRec(plate);
      if (!dest) return;
      if (!dest[k]) dest[k] = { due: '', months: 12 };
      if (f === 'months') {
        dest[k].months = Math.max(1, Math.min(60, n(el.value) || 12));
      } else {
        // Muddat tugash sanasi — ekrandagidek, hech narsa qo'shilmasin
        dest[k].due = normalizeDueYmd(el.value);
      }
      STATE.docsDirty = true;
      try {
        await saveMeta({ sections: ['docs'], includeDocs: true });
        const due = dest[k].due;
        const left = daysLeft(due);
        toast(due
          ? ('Muddat: ' + dueDisp(due) + (left != null ? (' · ' + (left < 0 ? ('o\'tgan ' + Math.abs(left)) : left) + ' kun') : ''))
          : 'Sana tozalandi');
      } catch (err) {
        toast(err.message || 'Hujjat saqlanmadi');
        return;
      }
      renderDocsBadge();
      renderDocs();
    });
  });
  document.querySelectorAll('.doc-renew').forEach(btn => {
    btn.onclick = async () => {
      const plate = btn.getAttribute('data-doc');
      const k = btn.getAttribute('data-k');
      if (!plate || !k) return;
      const dest = ensureDocsRec(plate);
      if (!dest) return;
      const td = btn.closest('td');
      const monthsEl = td && td.querySelector('[data-f="months"]');
      const months = Math.max(1, Math.min(60, n(monthsEl && monthsEl.value) || 12));
      // MUHIM: eski sanaga oy QO'SHILMAYDI — faqat bugundan yangi muddat
      const next = addMonthsYmd(todayYmd(), months);
      if (!confirm(
        plateDisp(plate) + '\n\n' +
        'Yangi muddat tugashi:\nbugun + ' + months + ' oy\n→ ' + dueDisp(next) +
        '\n\n(Eski sanaga oy qo\'shilmaydi.)\nDavom etasizmi?'
      )) return;
      if (!dest[k]) dest[k] = { due: '', months: 12 };
      dest[k].due = next;
      dest[k].months = months;
      STATE.docsDirty = true;
      try {
        await saveMeta({ sections: ['docs'], includeDocs: true });
        toast('Muddat: ' + dueDisp(next) + ' · ' + daysLeft(next) + ' kun');
      } catch (err) {
        toast(err.message || 'Saqlanmadi');
        return;
      }
      renderDocsBadge();
      renderDocs();
    };
  });
  const xlDocs = document.getElementById('btn-excel-docs');
  if (xlDocs) xlDocs.onclick = exportDocsExcel;
  const pdfDocs = document.getElementById('btn-pdf-docs');
  if (pdfDocs) pdfDocs.onclick = () => downloadDocsPdf().catch(err => toast(err.message || 'PDF yuklanmadi'));
}

function renderCars() {
  const list = fleet();
  const caretSvg = '<span class="car-caret-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg></span>';
  document.getElementById('panel-cars').innerHTML = `
    <div class="card"><div class="card-h"><h3>Mashina va narx — qo'lda tahrirlash</h3></div>
      <div class="card-b">
        <div class="hint">Chapdagi <b>▶</b> strelkani bosing — haydovchi buyruqlari (sana, №, asos) ochiladi. Ismni o‘zgartirish: <b>Almashtirish</b>. Marka, norma, narx avtomatik saqlanadi.</div>
        ${list.some(f => !f.card) ? `<div class="hint" style="background:#fff4d6;border-color:#e09000;color:#7a4700;margin-bottom:8px;">&#9888; <b>${list.filter(f => !f.card).length} ta mashinada karta raqami kiritilmagan.</b> Quyidagi jadvalda sariq katakchalarga karta raqamini yozib <b>O'zgarishlarni saqlash</b> tugmasini bosing.</div>` : ``}
        <div class="row-btns add-row" style="margin:0 0 12px;">
          <input id="nv-car" class="j-search" placeholder="01 000 AAA">
          <input id="nv-name" class="j-search" placeholder="Haydovchi F.I.O.">
          <input id="nv-brand" class="j-search" placeholder="Marka">
          <button class="btn btn-gold btn-sm" type="button" id="nv-add">Mashina qo'shish</button>
          <button class="btn btn-ok btn-sm" type="button" id="nv-save">O'zgarishlarni saqlash</button>
          <span class="save-st" id="nv-save-st"></span>
        </div>
        <p class="mob-swipe-hint no-print">Jadvalni chap-o‘ng suring.</p>
        <div class="scroll-x">
          <table class="gtable" id="cars-edit-table">
            <thead><tr><th></th><th>№</th><th>Raqam</th><th>Marka</th><th>Haydovchi</th><th>Karta</th><th>Yoqilg'i</th><th>Gaz norma</th><th>Benzin / Dizel norma</th><th>Gaz narxi</th><th>Benzin / Dizel narxi</th><th>Aralash gaz %</th><th>Aralash dizel % (844/331)</th><th></th></tr></thead>
            <tbody>${list.map((f, i) => {
              const hasHist = !!lastNameHistory(f);
              const carRec = getCar(f.car);
              const mixG = clampMixPct(carRec.mixPct != null ? carRec.mixPct : (f.mixPct != null ? f.mixPct : 70));
              const needLiq = carNeedsMixLiqPct(f.car);
              const mixL = needLiq ? mixLiqPctValue(carRec) : '';
              return `<tr class="car-sum-row${STATE.carsOpenPlate === f.car ? ' open' : ''}" data-plate="${esc(f.car)}">
              <td class="car-caret" title="Buyruq tarixini ochish">${caretSvg}</td>
              <td>${i + 1}${hasHist ? ' <span style="color:#1a5fb4;font-size:10px;">●</span>' : ''}</td>
              <td><b>${esc(plateDisp(f.car))}</b></td>
              <td><input data-v="brand" value="${esc(f.brand)}" placeholder="Marka"></td>
              <td class="drv-name-cell"><div class="drv-name-inline">
                <input data-v="name" value="${esc(f.name)}" readonly title="O‘zgartirish uchun «Almashtirish»">
                <button type="button" class="btn btn-ink btn-sm drv-rename-btn">Almashtirish</button>
              </div></td>
              <td class="${f.card ? '' : 'cell-nocard'}"><input data-v="card" value="${esc(f.card)}" placeholder="Karta oxirgi 4 raqami" title="${f.card ? ('Karta: ' + f.card) : 'Karta raqami kiritilmagan — shu yerga yozing'}"></td>
              <td><select data-v="fuelType">
                <option value="mixed"${f.fuelType==='mixed'?' selected':''}>Gaz+benzin</option>
                <option value="dizel_gaz"${f.fuelType==='dizel_gaz'?' selected':''}>Dizel+gaz</option>
                <option value="gaz"${f.fuelType==='gaz'?' selected':''}>Gaz</option>
                <option value="benzin"${f.fuelType==='benzin'?' selected':''}>Benzin</option>
                <option value="dizel"${f.fuelType==='dizel'?' selected':''}>Dizel</option>
              </select></td>
              <td><input data-v="gasNorm" type="text" inputmode="decimal" autocomplete="off" class="vm-dec" value="${vinDisp(f.gasNorm, dispFracOf(f, 'gasNorm'))}"></td>
              <td><input data-v="benzinNorm" type="text" inputmode="decimal" autocomplete="off" class="vm-dec" value="${vinDisp(f.benzinNorm, dispFracOf(f, 'benzinNorm'))}" title="${['dizel','dizel_gaz'].includes(f.fuelType) ? 'Dizel norma' : 'Benzin norma'}"></td>
              <td><input data-v="gasPrice" type="text" inputmode="decimal" autocomplete="off" class="vm-dec" value="${vinDisp(f.gasPrice, dispFracOf(f, 'gasPrice'))}"></td>
              <td><input data-v="benzinPrice" type="text" inputmode="decimal" autocomplete="off" class="vm-dec" value="${vinDisp(f.benzinPrice, dispFracOf(f, 'benzinPrice'))}"></td>
              <td><input data-v="mixPct" type="text" inputmode="decimal" autocomplete="off" class="vm-dec" value="${vinDisp(mixG)}" title="Aralashda gaz foizi"></td>
              <td>${needLiq
                ? `<input data-v="mixLiqPct" type="text" inputmode="decimal" autocomplete="off" class="vm-dec" value="${mixL === '' ? '' : vinDisp(mixL)}" title="Aralashda dizel foizi — qo‘lda">`
                : '<span class="muted">—</span>'}</td>
              <td>${(window.VmEatDelete && VmEatDelete.markup({ className: 'car-hide eat-del--sm' })) || `<button type="button" class="btn btn-ink btn-sm car-hide">O'chirish</button>`}</td>
            </tr>`;
            }).join('')}</tbody>
          </table>
        </div>
      </div></div>`;
  document.getElementById('nv-add').onclick = async () => {
    const rawCar = (document.getElementById('nv-car').value || '').trim();
    const name = (document.getElementById('nv-name').value || '').trim();
    const brand = (document.getElementById('nv-brand').value || '').trim();
    if (!rawCar) {
      toast('Mashina raqamini kiriting');
      return;
    }
    if (!name) {
      toast('Haydovchi F.I.O. kiriting');
      return;
    }
    const car = canonicalPlate(rawCar);
    const compact = plateCompact(car);
    Object.keys(STATE.meta.vehicles || {}).forEach((k) => {
      if (k !== car && plateCompact(k) === compact) {
        const old = STATE.meta.vehicles[k];
        delete STATE.meta.vehicles[k];
        STATE.meta.vehicles[car] = Object.assign({}, old || {}, STATE.meta.vehicles[car] || {});
      }
    });
    const rec = ensureVehicleMeta(car);
    rec.name = name;
    rec.short = (typeof fleetShortFromName === 'function' ? fleetShortFromName(name) : (name.split(/\s+/).filter(Boolean)[0] || '')) || name;
    rec.brand = brand;
    rec.hidden = false;
    if (!Array.isArray(rec.nameHistory)) rec.nameHistory = [];
    if (brand) {
      const b = brand.toLowerCase();
      const model = Object.keys(VMODEL).find(m => b.includes(m)) || (/gentra/.test(b) ? 'lacetti' : '');
      if (model) {
        rec.model = model;
        const cls = VMODEL[model].cls;
        rec.kind = cls === 'van' ? 'damas' : (cls === 'mini' ? 'labo' : (cls === 'car' ? 'car' : 'truck'));
      } else if (/nexia|spark|gentra|malibu|tracker|captiva/.test(b)) {
        rec.kind = 'car';
      }
    }
    getCar(car);
    try {
      STATE.vehiclesDirty = true;
      await saveMeta({ sections: ['vehicles'] });
      if (typeof applyFleetNameOverrides === 'function') {
        applyFleetNameOverrides(STATE.meta.vehicles || {});
      }
      toast('Mashina bazaga saqlandi');
      document.getElementById('nv-car').value = '';
      document.getElementById('nv-name').value = '';
      document.getElementById('nv-brand').value = '';
      const st = document.getElementById('nv-save-st');
      if (st) st.textContent = 'Saqlandi';
    } catch (err) {
      toast(err.message || 'Saqlanmadi');
      return;
    }
    renderChips();
    renderCars();
    if (STATE.tab === 'journal' && window.VMJournal) window.VMJournal.render();
  };
  const saveBtn = document.getElementById('nv-save');
  if (saveBtn) saveBtn.onclick = () => saveCarsMeta();
  document.querySelectorAll('#panel-cars tr.car-sum-row[data-plate]').forEach(tr => {
    const plate = tr.getAttribute('data-plate');
    tr.querySelectorAll('[data-v]').forEach(el => {
      if (el.getAttribute('data-v') === 'name') return;
      el.addEventListener('change', () => {
        applyCarField(plate, el);
        const k = el.getAttribute('data-v');
        if (['gasNorm', 'benzinNorm', 'gasPrice', 'benzinPrice', 'mixPct', 'mixLiqPct'].includes(k)) {
          const rec = ensureVehicleMeta(plate);
          const car = getCar(plate);
          if (k === 'mixPct') {
            el.value = vinDisp(clampMixPct(car.mixPct), dispFracOf(rec, k));
          } else if (k === 'mixLiqPct') {
            const v = mixLiqPctValue(car);
            el.value = v === '' ? '' : vinDisp(v, dispFracOf(rec, k));
          } else {
            el.value = vinDisp(n(el.value), dispFracOf(rec, k));
          }
        }
        const st = document.getElementById('nv-save-st');
        if (st) st.textContent = 'Saqlanmoqda...';
        scheduleMetaSave();
      });
      el.addEventListener('blur', () => {
        const k = el.getAttribute('data-v');
        if (!['gasNorm', 'benzinNorm', 'gasPrice', 'benzinPrice', 'mixPct', 'mixLiqPct'].includes(k)) return;
        if (isTypingDecimal(el.value)) return;
        applyCarField(plate, el);
        const car = getCar(plate);
        if (k === 'mixPct') {
          el.value = vinDisp(clampMixPct(car.mixPct), dispFracOf(ensureVehicleMeta(plate), k));
        } else if (k === 'mixLiqPct') {
          const v = mixLiqPctValue(car);
          el.value = v === '' ? '' : vinDisp(v, dispFracOf(ensureVehicleMeta(plate), k));
        } else {
          el.value = vinDisp(n(el.value), dispFracOf(ensureVehicleMeta(plate), k));
        }
      });
    });
    const renameBtn = tr.querySelector('.drv-rename-btn');
    if (renameBtn) {
      renameBtn.onclick = (e) => {
        e.stopPropagation();
        const info = vehicleInfo(plate);
        openDriverRenameModal({ plate, oldName: info.name, mode: 'meta' });
      };
    }
    const hide = tr.querySelector('.car-hide');
    if (hide) hide.onclick = async (e) => {
      e.stopPropagation();
      if (window.VmEatDelete) {
        const ok = await VmEatDelete.run(hide, {
          confirm: plate + ' ni ro\'yxatdan yashirish?',
          action: async () => {
            ensureVehicleMeta(plate).hidden = true;
            STATE.vehiclesDirty = true;
            await saveMeta({ sections: ['vehicles'] });
            if (STATE.car === plate) STATE.car = fleet()[0] && fleet()[0].car;
          }
        });
        if (ok) renderAll();
        return;
      }
      if (!confirm(plate + ' ni ro\'yxatdan yashirish?')) return;
      ensureVehicleMeta(plate).hidden = true;
      STATE.vehiclesDirty = true;
      await saveMeta({ sections: ['vehicles'] });
      if (STATE.car === plate) STATE.car = fleet()[0] && fleet()[0].car;
      renderAll();
    };
  });
  bindCarExpandRows();
}

async function renderAll() {
  renderDocsBadge();
  renderChips();
  writeParams();
  renderDailyTable();
  if (STATE.tab === 'home') renderHome();
  if (STATE.tab === 'dayrep') renderDayRep();
  if (STATE.tab === 'month') renderMonth();
  if (STATE.tab === 'official') renderOfficial();
  if (STATE.tab === 'stations') renderStations();
  if (STATE.tab === 'gasact') renderGasAct();
  if (STATE.tab === 'year') await renderYear();
  if (STATE.tab === 'docs') renderDocs();
  if (STATE.tab === 'journal' && window.VMJournal) window.VMJournal.render();
  if (STATE.tab === 'cars') renderCars();
}

async function setTab(tab) {
  flushFormToState();
  if (STATE.dirty) await saveMonth();
  STATE.tab = tab;
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('on', b.getAttribute('data-tab') === tab));
  document.querySelectorAll('.panel').forEach(p => p.classList.remove('on'));
  const panel = document.getElementById('panel-' + tab);
  if (panel) panel.classList.add('on');
  await renderAll();
}

function ensureDay(car, d) {
  if (!car.days) car.days = {};
  const k = String(d);
  if (!car.days[k]) car.days[k] = {};
  return car.days[k];
}

function kmLocked(row) {
  const src = row.kmSrc || (n(row.km) ? 'user' : '');
  return src === 'user' || src === 'odo';
}

function fillGpsPlate(plate, refreshGps) {
  let nFill = 0;
  Object.keys(STATE.gpsKm || {}).forEach(dt => {
    if (!dt.startsWith(STATE.month + '-')) return;
    const km = gpsKmLookup(STATE.gpsKm[dt], plate);
    if (!km) return;
    const day = Number(dt.slice(-2));
    const row = ensureDay(getCar(plate), day);
    if (kmLocked(row)) return;
    if (n(row.km) && !(refreshGps && row.kmSrc === 'gps')) return;
    if (row.kmSrc === 'gps' && Math.abs(n(row.km) - km) < 0.005) return;
    row.km = km;
    row.kmSrc = 'gps';
    nFill += 1;
  });
  return nFill;
}

function prevMonthEndBalance(prevRec, prevYm) {
  const empty = { gas: 0, benzin: 0, odo: 0 };
  if (!prevRec) return empty;
  const hold = STATE.month;
  STATE.month = prevYm;
  const rows = calcCar(prevRec);
  STATE.month = hold;
  const last = rows[rows.length - 1];
  let lastOdo = n(prevRec.odoStart);
  rows.forEach(r => {
    if (r.odo > 0) lastOdo = r.odo;
    else if (r.km > 0 && lastOdo > 0) lastOdo = cleanFloat(lastOdo + r.km);
  });
  return {
    gas: cleanFloat(last ? last.gasR : n(prevRec.gasStart)),
    benzin: cleanFloat(last ? last.benR : n(prevRec.benzinStart)),
    odo: lastOdo > 0 ? lastOdo : 0
  };
}

function balNear(a, b) {
  return Math.abs(n(a) - n(b)) < 0.00005;
}

function prevYmOf(ym) {
  const [y, m] = String(ym || '').split('-').map(Number);
  if (!y || !m) return '';
  const prev = new Date(y, m - 2, 1);
  return prev.getFullYear() + '-' + String(prev.getMonth() + 1).padStart(2, '0');
}

/** balSrc: {from, gas, benzin, odo} — son = o'tgan oydan avto olingan qiymat, null = qo'lda/Exceldan (bosilmaydi) */
function lockStartFields(car, fields) {
  const from = prevYmOf(STATE.month);
  if (!car || !from) return;
  const src = car.balSrc && car.balSrc.from === from ? car.balSrc : { from };
  fields.filter(Boolean).forEach(k => { src[k] = null; });
  car.balSrc = src;
}

/** Oy boshi qiymati avto-o'tkazishga ochiqmi: bo'sh (0) yoki avvalgi avto-o'tkazishdan beri o'zgarmagan */
function startIsCarryable(car, field, srcField, prevYm) {
  const src = car.balSrc && car.balSrc.from === prevYm ? car.balSrc : null;
  if (src && src[srcField] === null) return false;
  if (src && src[srcField] != null) return balNear(car[field], src[srcField]);
  if (car._balManual) return false;
  return balNear(car[field], 0);
}

/**
 * Oldingi oy oxiridagi qoldiq/spidometr → yangi oy boshi (minus qoldiq ham — Excel kabi).
 * Qo'lda yoki Exceldan yozilgan oy boshi bosilmaydi; avto-o'tkazilgani esa
 * o'tgan oy keyin o'zgarsa (qayta import) yangilanadi.
 */
function applyPrevBalanceSilent(plate, prevRec, prevYm) {
  if (!prevRec) return false;
  const car = getCar(plate);
  const bal = prevMonthEndBalance(prevRec, prevYm);
  const src = car.balSrc && car.balSrc.from === prevYm ? car.balSrc : null;
  const next = Object.assign({}, src || {}, { from: prevYm });
  let changed = false;
  if (startIsCarryable(car, 'gasStart', 'gas', prevYm)) {
    if (!balNear(car.gasStart, bal.gas)) { car.gasStart = bal.gas; forgetDispFrac(car, ['gasStart']); changed = true; }
    next.gas = bal.gas;
  }
  if (startIsCarryable(car, 'benzinStart', 'benzin', prevYm)) {
    if (!balNear(car.benzinStart, bal.benzin)) { car.benzinStart = bal.benzin; forgetDispFrac(car, ['benzinStart']); changed = true; }
    next.benzin = bal.benzin;
  }
  const odoFree = src && src.odo === null ? false
    : (src && src.odo != null ? balNear(car.odoStart, src.odo) : !(n(car.odoStart) > 0));
  if (odoFree && bal.odo > 0) {
    if (!balNear(car.odoStart, bal.odo)) { car.odoStart = bal.odo; forgetDispFrac(car, ['odoStart']); changed = true; }
    next.odo = bal.odo;
  }
  if (JSON.stringify(next) !== JSON.stringify(car.balSrc || null) && (src || next.gas != null || next.benzin != null || next.odo != null)) {
    car.balSrc = next;
    changed = true;
  }
  return changed;
}

async function autoChainMonth() {
  const [y, m] = STATE.month.split('-').map(Number);
  if (!y || !m) return;
  const prev = new Date(y, m - 2, 1);
  const prevYm = prev.getFullYear() + '-' + String(prev.getMonth() + 1).padStart(2, '0');
  let prevCars = {};
  try {
    const d = await vmApi('/api/office/fuel/month?month=' + encodeURIComponent(prevYm));
    prevCars = (d.data && d.data.cars) || {};
  } catch (e) {}
  let gpsN = 0, balN = 0;
  fleet().forEach(f => {
    if (applyPrevBalanceSilent(f.car, recForPlate(prevCars, f.car), prevYm)) balN += 1;
    gpsN += fillGpsPlate(f.car, true);
    const car = getCar(f.car);
    syncOdoChainFromKm(car);
  });
  STATE.prevMonth = { ym: prevYm, cars: prevCars };
  renderCarryWarn();
  const st = document.getElementById('save-st');
  const gpsDays = Object.keys(STATE.gpsKm || {}).filter(dt => dt.startsWith(STATE.month + '-')).length;
  if (gpsN || balN) {
    STATE.dirty = true;
    writeLocalMonth();
    if (st) st.textContent = 'Avto: GPS ' + gpsN + ' kun' + (balN ? ', qoldiq ' + balN + ' mashina' : '');
  } else if (st && !gpsDays) {
    st.textContent = 'GPS hisobot yo\'q — Dashboard da kun ochilsa km o\'zi tushadi';
  }
}

/** Oy boshi qoldig'i o'tgan oy oxiriga teng bo'lmagan mashinalar */
function carryDiffs() {
  const pm = STATE.prevMonth;
  if (!pm || !pm.ym || pm.ym !== prevYmOf(STATE.month)) return [];
  const out = [];
  fleet().forEach(f => {
    const rec = recForPlate(pm.cars || {}, f.car);
    if (!rec) return;
    const bal = prevMonthEndBalance(rec, pm.ym);
    const car = getCar(f.car);
    const gasBad = Math.abs(n(car.gasStart) - bal.gas) > 0.0005;
    const benBad = Math.abs(n(car.benzinStart) - bal.benzin) > 0.0005;
    const odoBad = bal.odo > 0 && Math.abs(n(car.odoStart) - bal.odo) > 0.005;
    if (gasBad || benBad || odoBad) {
      out.push({ plate: f.car, bal, gas: n(car.gasStart), benzin: n(car.benzinStart), odo: n(car.odoStart), gasBad, benBad, odoBad });
    }
  });
  return out;
}

function renderCarryWarn() {
  const box = document.getElementById('carry-warn');
  if (!box) return;
  const diffs = carryDiffs();
  if (!diffs.length) { box.style.display = 'none'; box.innerHTML = ''; return; }
  const pm = monthLow(STATE.prevMonth.ym) + ' ' + STATE.prevMonth.ym.slice(0, 4);
  const items = diffs.map(x => {
    const bits = [];
    if (x.gasBad) bits.push('gaz ' + fmtNum(x.gas) + ' → ' + fmtNum(x.bal.gas));
    if (x.benBad) bits.push('benzin ' + fmtNum(x.benzin) + ' → ' + fmtNum(x.bal.benzin));
    if (x.odoBad) bits.push('spidometr ' + fmtNum(x.odo) + ' → ' + fmtNum(x.bal.odo));
    return '<li><b>' + esc(plateDisp(x.plate)) + '</b>: ' + esc(bits.join(', ')) + '</li>';
  }).join('');
  box.innerHTML =
    '⚠ <b>' + diffs.length + ' mashinada oy boshi (qoldiq / spidometr) ' + esc(pm) + ' oxiriga teng emas</b> ' +
    '(hozirgi → o\'tgan oy oxiri). Exceldan yoki qo\'lda yozilgan bo\'lsa — to\'g\'ri bo\'lishi mumkin, tekshiring.' +
    '<details style="margin-top:4px"><summary style="cursor:pointer">Ro\'yxat</summary><ul style="margin:4px 0 0 18px;padding:0">' + items + '</ul></details>' +
    '<button class="btn btn-ink btn-sm" type="button" id="btn-carry-all" style="margin-top:6px">Hammasini o\'tgan oy oxiridan olish</button>';
  box.style.display = '';
  document.getElementById('btn-carry-all').onclick = () => applyCarryAll().catch(err => toast(err.message || 'Saqlanmadi'));
}

async function applyCarryAll() {
  const diffs = carryDiffs();
  if (!diffs.length) { renderCarryWarn(); return; }
  const ok = await showConfirmModal(
    diffs.length + ' mashinaning oy boshi gaz/benzin qoldig\'i va spidometri o\'tgan oy oxiridagi qiymatga almashtiriladi:\n\n' +
    diffs.map(x => plateDisp(x.plate) + ': gaz ' + fmtNum(x.gas) + ' → ' + fmtNum(x.bal.gas) + ', benzin ' + fmtNum(x.benzin) + ' → ' + fmtNum(x.bal.benzin) +
      (x.odoBad ? ', spidometr ' + fmtNum(x.odo) + ' → ' + fmtNum(x.bal.odo) : '')).join('\n')
  );
  if (!ok) return;
  const from = STATE.prevMonth.ym;
  diffs.forEach(x => {
    const car = getCar(x.plate);
    car.gasStart = x.bal.gas;
    car.benzinStart = x.bal.benzin;
    const src = { from, gas: x.bal.gas, benzin: x.bal.benzin };
    if (x.bal.odo > 0) {
      car.odoStart = x.bal.odo;
      src.odo = x.bal.odo;
    }
    forgetDispFrac(car, ['gasStart', 'benzinStart', 'odoStart']);
    car._balManual = false;
    car.balSrc = Object.assign({}, car.balSrc && car.balSrc.from === from ? car.balSrc : {}, src);
    if (x.odoBad) syncOdoChainFromKm(car, { force: true });
  });
  markDirty();
  writeParams();
  await renderAll();
  await saveMonth();
  renderCarryWarn();
  toast(diffs.length + ' mashinada oy boshi qoldig\'i yangilandi');
}

function fillFromOdo() {
  const car = getCar(STATE.car);
  const dim = daysInMonth(STATE.month);
  let prev = n(car.odoStart);
  let filled = 0;
  for (let d = 1; d <= dim; d++) {
    const row = ensureDay(car, d);
    const odo = n(row.odo);
    if (odo > 0 && prev > 0 && odo + 0.0001 >= prev) {
      row.km = cleanFloat(odo - prev);
      row.kmSrc = 'odo';
      filled += 1;
    }
    if (odo > 0) prev = odo;
  }
  // Aksincha: km bor, spidometr bo'sh/eski → oy boshi + km (majburiy qayta)
  if (syncOdoChainFromKm(car, { force: true })) filled += 1;
  markDirty();
  renderDailyTable();
  toast(filled
    ? 'Spidometr va km bog\'landi'
    : 'Avval «Spidometr oy boshi» yoki kunlik spidometr/km kiriting');
}

function fillFromGps() {
  const nFill = fillGpsPlate(STATE.car, true);
  markDirty();
  renderDailyTable();
  toast(nFill ? (nFill + ' kun GPS dan yangilandi') : 'GPS km topilmadi yoki siz yozgan km saqlanadi');
}

async function fillPrevBalance() {
  const [y, m] = STATE.month.split('-').map(Number);
  const prev = new Date(y, m - 2, 1);
  const ym = prev.getFullYear() + '-' + String(prev.getMonth() + 1).padStart(2, '0');
  const d = await vmApi('/api/office/fuel/month?month=' + encodeURIComponent(ym));
  const rec = ((d.data || {}).cars || {})[STATE.car] || recForPlate((d.data || {}).cars || {}, STATE.car);
  if (!rec) { toast('Oldingi oyda bu mashina yo\'q'); return; }
  const bal = prevMonthEndBalance(rec, ym);
  const car = getCar(STATE.car);
  car.gasStart = bal.gas;
  car.benzinStart = bal.benzin;
  if (bal.odo > 0) car.odoStart = bal.odo;
  forgetDispFrac(car, ['gasStart', 'benzinStart', 'odoStart', 'gasNorm', 'benzinNorm', 'gasPrice', 'benzinPrice']);
  car._balManual = false;
  car.balSrc = { from: ym, gas: bal.gas, benzin: bal.benzin, odo: bal.odo > 0 ? bal.odo : n(car.odoStart) };
  if (n(rec.gasNorm)) car.gasNorm = n(rec.gasNorm);
  if (n(rec.benzinNorm)) car.benzinNorm = n(rec.benzinNorm);
  if (n(rec.gasPrice)) car.gasPrice = n(rec.gasPrice);
  if (n(rec.benzinPrice)) car.benzinPrice = n(rec.benzinPrice);
  writeParams();
  syncDayPricesFromCar(car);
  syncOdoChainFromKm(car);
  markDirty();
  renderDailyTable();
  toast('Oldingi oy qoldig\'i olindi: gaz ' + fmtNum(bal.gas) + ' · spidometr ' + (bal.odo ? fmtNum(bal.odo) : '—'));
}

function addChange() {
  const field = prompt('Qaysi maydon? gasNorm / benzinNorm / gasPrice / benzinPrice / mixPct', 'gasPrice');
  if (!field) return;
  const day = n(prompt('Qaysi kundan?', '1')) || 1;
  const value = n(prompt('Yangi qiymat?'));
  const note = prompt('Izoh (ixtiyoriy)', '') || '';
  const car = getCar(STATE.car);
  car.changes = car.changes || [];
  car.changes.push({ day, field, value, note });
  const dim = daysInMonth(STATE.month);
  for (let d = day; d <= dim; d++) {
    const row = ensureDay(car, d);
    if (field === 'gasPrice' || field === 'benzinPrice') row[field] = value;
  }
  if (['gasNorm','benzinNorm','gasPrice','benzinPrice','mixPct'].includes(field) && day === 1) car[field] = value;
  writeParams();
  markDirty();
  renderDailyTable();
}

function lastNameHistory(rec) {
  const hist = Array.isArray(rec && rec.nameHistory) ? rec.nameHistory : [];
  if (!hist.length) return null;
  return hist[hist.length - 1];
}

function carDriverDetailHtml(plate) {
  const info = vehicleInfo(plate);
  const rec = ensureVehicleMeta(plate);
  const hist = Array.isArray(rec.nameHistory) ? rec.nameHistory.slice().reverse() : [];
  const head = `
    <div class="car-drv-detail-head">
      <div>
        <b>Haydovchi qo‘shimcha ma’lumotlari</b>
        <span>${esc(plateDisp(info.car))} · ${esc(info.name || '—')}</span>
      </div>
      <div class="car-drv-detail-acts">
        ${hist.length ? `<button type="button" class="btn btn-ink btn-sm car-drv-edit" data-plate="${esc(plate)}">Buyruqni tahrirlash</button>` : ''}
        <button type="button" class="btn btn-ok btn-sm car-drv-rename" data-plate="${esc(plate)}">Almashtirish</button>
      </div>
    </div>`;
  if (!hist.length) {
    return `<div class="car-drv-detail">${head}
      <div class="car-drv-empty">Hali buyruq tarixi yo‘q. «Almashtirish» orqali yangi haydovchi, sana, buyruq asosi va raqamini kiriting.</div>
    </div>`;
  }
  const items = hist.map((h, idx) => `
    <div class="car-drv-tl-item">
      <div class="car-drv-tl-dot" title="${idx === 0 ? 'Eng so‘nggi' : ''}"></div>
      <div class="car-drv-tl-body">
        <strong>${esc(h.name || '—')}</strong>
        <div class="car-drv-tl-grid">
          <div><em>Qaysi sanadan</em><span>${esc(h.fromDate || '—')}</span></div>
          <div><em>Buyruq raqami</em><span>${esc(h.orderNo ? ('№ ' + h.orderNo) : '—')}</span></div>
          <div><em>Buyruq asosi</em><span>${esc(h.orderBasis || '—')}</span></div>
        </div>
        ${h.prevName ? `<div class="car-drv-tl-prev">Oldingi haydovchi: ${esc(h.prevName)}</div>` : ''}
      </div>
    </div>`).join('');
  return `<div class="car-drv-detail">${head}<div class="car-drv-timeline">${items}</div></div>`;
}

function toggleCarDriverDetail(tr) {
  if (!tr) return;
  const plate = tr.getAttribute('data-plate');
  const root = tr.closest('tbody');
  if (!root || !plate) return;
  const open = tr.classList.contains('open');
  let detail = tr.nextElementSibling;
  if (detail && !detail.classList.contains('car-detail-row')) detail = null;
  if (open && detail) {
    tr.classList.remove('open');
    detail.remove();
    if (STATE.carsOpenPlate === plate) STATE.carsOpenPlate = '';
    return;
  }
  root.querySelectorAll('tr.car-sum-row.open').forEach(other => {
    other.classList.remove('open');
    const d = other.nextElementSibling;
    if (d && d.classList.contains('car-detail-row')) d.remove();
  });
  tr.classList.add('open');
  STATE.carsOpenPlate = plate;
  const row = document.createElement('tr');
  row.className = 'car-detail-row';
  row.setAttribute('data-plate', plate);
  const td = document.createElement('td');
  td.colSpan = 12;
  td.innerHTML = carDriverDetailHtml(plate);
  row.appendChild(td);
  tr.insertAdjacentElement('afterend', row);
  const rename = row.querySelector('.car-drv-rename');
  if (rename) {
    rename.onclick = () => {
      const info = vehicleInfo(plate);
      openDriverRenameModal({ plate, oldName: info.name, mode: 'meta' });
    };
  }
  const edit = row.querySelector('.car-drv-edit');
  if (edit) {
    edit.onclick = () => {
      const info = vehicleInfo(plate);
      openDriverRenameModal({ plate, oldName: info.name, mode: 'edit' });
    };
  }
  try { row.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (_e) {}
}

function bindCarExpandRows() {
  const root = document.querySelector('#panel-cars tbody');
  if (!root) return;
  root.querySelectorAll('tr.car-sum-row').forEach(tr => {
    const caret = tr.querySelector('.car-caret');
    if (caret) {
      caret.onclick = (e) => {
        e.stopPropagation();
        toggleCarDriverDetail(tr);
      };
    }
  });
  if (STATE.carsOpenPlate) {
    const want = String(STATE.carsOpenPlate);
    const openTr = Array.from(root.querySelectorAll('tr.car-sum-row')).find(tr => tr.getAttribute('data-plate') === want);
    if (openTr) {
      const hasDetail = openTr.nextElementSibling && openTr.nextElementSibling.classList.contains('car-detail-row');
      if (!hasDetail) {
        openTr.classList.remove('open');
        toggleCarDriverDetail(openTr);
      }
    }
  }
}

function namesEqual(a, b) {
  const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
  return norm(a) === norm(b);
}

function setDriverRenameUiMode(mode) {
  const title = document.getElementById('drv-rn-title');
  const help = document.getElementById('drv-rn-help');
  const save = document.getElementById('drv-rn-save');
  const newLabel = document.getElementById('drv-rn-new-label');
  const modeBar = document.getElementById('drv-rn-mode');
  if (modeBar) {
    modeBar.querySelectorAll('button').forEach(b => {
      b.classList.toggle('on', b.getAttribute('data-mode') === (mode === 'edit' ? 'edit' : 'meta'));
    });
  }
  if (mode === 'edit') {
    if (title) title.textContent = 'Buyruqni tahrirlash';
    if (help) help.textContent = 'Sana, buyruq raqami va asosni tuzating. Ismni ham shu yerda yangilashingiz mumkin.';
    if (save) save.textContent = 'O‘zgarishni saqlash';
    if (newLabel) newLabel.textContent = 'F.I.O.';
  } else {
    if (title) title.textContent = 'Haydovchi ismini almashtirish';
    if (help) help.textContent = 'Yangi F.I.O. hozirgidan farq qilishi shart. Sana, buyruq asosi va raqami majburiy.';
    if (save) save.textContent = 'Buyruqni saqlash';
    if (newLabel) newLabel.textContent = 'Yangi';
  }
}

function renderDrvHistPanel(plate) {
  const rec = ensureVehicleMeta(plate);
  const hist = Array.isArray(rec.nameHistory) ? rec.nameHistory.slice().reverse() : [];
  const box = document.getElementById('drv-rn-hist');
  if (!box) return;
  if (!hist.length) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  box.hidden = false;
  box.innerHTML = '<h4>Oldingi almashtirishlar</h4>' + hist.slice(0, 8).map(h => `
    <div class="drv-rn-hist-item">
      <i></i>
      <div>
        <b>${esc(h.name || '')}</b>
        <small>${esc([h.fromDate, h.orderNo ? ('№ ' + h.orderNo) : '', h.orderBasis].filter(Boolean).join(' · '))}</small>
      </div>
    </div>`).join('');
}

let _drvRenameCtx = null;

function closeDriverRenameModal() {
  const bg = document.getElementById('modal-drv-rename');
  if (bg) bg.classList.remove('open');
  _drvRenameCtx = null;
}

function openDriverRenameModal(opts) {
  const plate = opts && opts.plate;
  if (!plate) return;
  const rec = ensureVehicleMeta(plate);
  const oldName = String((opts && opts.oldName) || rec.name || '').trim();
  const mode = (opts && opts.mode) || 'meta';
  const last = lastNameHistory(rec);
  _drvRenameCtx = {
    plate,
    oldName,
    mode,
    hasHistory: !!last
  };
  const bg = document.getElementById('modal-drv-rename');
  const plateEl = document.getElementById('drv-rn-plate');
  const oldEl = document.getElementById('drv-rn-old');
  const nameEl = document.getElementById('drv-rn-name');
  const dateEl = document.getElementById('drv-rn-date');
  const basisEl = document.getElementById('drv-rn-basis');
  const noEl = document.getElementById('drv-rn-orderno');
  const modeBar = document.getElementById('drv-rn-mode');
  if (plateEl) plateEl.textContent = plateDisp(plate);
  if (oldEl) oldEl.textContent = oldName || '—';
  if (modeBar) modeBar.hidden = !(last && mode !== 'day');
  setDriverRenameUiMode(mode === 'edit' ? 'edit' : 'meta');

  if (mode === 'edit' && last) {
    if (nameEl) nameEl.value = oldName;
    if (dateEl) dateEl.value = String(last.fromDate || todayYmd()).slice(0, 10);
    if (basisEl) basisEl.value = last.orderBasis || '';
    if (noEl) noEl.value = last.orderNo || '';
  } else {
    if (nameEl) nameEl.value = String((opts && opts.newName) || '').trim();
    if (dateEl) dateEl.value = todayYmd();
    if (basisEl) basisEl.value = '';
    if (noEl) noEl.value = '';
  }
  renderDrvHistPanel(plate);
  if (bg) bg.classList.add('open');
  setTimeout(() => {
    if (mode === 'edit' && noEl) noEl.focus();
    else if (nameEl) nameEl.focus();
  }, 40);
}

async function commitDriverRename() {
  if (!_drvRenameCtx) return;
  const plate = _drvRenameCtx.plate;
  const oldName = _drvRenameCtx.oldName;
  const mode = _drvRenameCtx.mode;
  const nameEl = document.getElementById('drv-rn-name');
  const dateEl = document.getElementById('drv-rn-date');
  const basisEl = document.getElementById('drv-rn-basis');
  const noEl = document.getElementById('drv-rn-orderno');
  let newName = String((nameEl && nameEl.value) || '').trim();
  if (typeof fleetNormalizePersonName === 'function') {
    newName = fleetNormalizePersonName(newName) || newName;
  }
  const fromDate = String((dateEl && dateEl.value) || '').trim().slice(0, 10);
  const orderBasis = String((basisEl && basisEl.value) || '').trim();
  const orderNo = String((noEl && noEl.value) || '').trim();
  if (!newName) {
    toast('Haydovchi F.I.O. kiriting');
    if (nameEl) nameEl.focus();
    return;
  }
  if (!fromDate || !/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) {
    toast('Amal qilish sanasini tanlang');
    if (dateEl) dateEl.focus();
    return;
  }
  if (!orderBasis) {
    toast('Buyruq asosini kiriting');
    if (basisEl) basisEl.focus();
    return;
  }
  if (!orderNo) {
    toast('Buyruq raqamini kiriting');
    if (noEl) noEl.focus();
    return;
  }

  const rec = ensureVehicleMeta(plate);
  const cleanName = (typeof fleetNormalizePersonName === 'function' ? fleetNormalizePersonName(newName) : newName) || newName;
  const short = (typeof fleetShortFromName === 'function' ? fleetShortFromName(cleanName) : (cleanName.split(/\s+/).filter(Boolean)[0] || '')) || cleanName;

  if (mode === 'edit') {
    rec.nameHistory = Array.isArray(rec.nameHistory) ? rec.nameHistory : [];
    if (!rec.nameHistory.length) {
      toast('Tahrirlash uchun buyruq tarixi yo‘q');
      return;
    }
    const last = rec.nameHistory[rec.nameHistory.length - 1];
    last.name = cleanName;
    last.short = short;
    last.fromDate = fromDate;
    last.orderBasis = orderBasis;
    last.orderNo = orderNo;
    last.at = new Date().toISOString().slice(0, 19);
    last.by = (window.VMAuth && VMAuth.user && (VMAuth.user.username || VMAuth.user.name || VMAuth.user.login)) || last.by || '';
    if (!last.prevName) last.prevName = oldName;
    rec.name = cleanName;
    rec.short = short;
  } else {
    if (namesEqual(cleanName, oldName)) {
      toast('Saqlanmadi: YANGI ism HOZIRGIdan farq qilishi kerak');
      if (nameEl) {
        nameEl.classList.add('invalid');
        nameEl.focus();
        nameEl.select();
        setTimeout(() => nameEl.classList.remove('invalid'), 1600);
      }
      return;
    }
    const entry = {
      name: cleanName,
      short,
      fromDate,
      orderBasis,
      orderNo,
      prevName: oldName,
      at: new Date().toISOString().slice(0, 19),
      by: (window.VMAuth && VMAuth.user && (VMAuth.user.username || VMAuth.user.name || VMAuth.user.login)) || ''
    };
    rec.nameHistory = Array.isArray(rec.nameHistory) ? rec.nameHistory : [];
    rec.nameHistory.push(entry);
    if (rec.nameHistory.length > 40) rec.nameHistory = rec.nameHistory.slice(-40);
    rec.name = cleanName;
    rec.short = short;

    const day = n(fromDate.slice(8, 10)) || 1;
    const ym = String(STATE.month || '').slice(0, 7);
    if (!ym || fromDate.startsWith(ym) || mode === 'day') {
      const car = getCar(plate);
      car.driverChanges = car.driverChanges || [];
      car.driverChanges.push({
        day,
        name: cleanName,
        fromDate,
        orderBasis,
        orderNo
      });
      markDirty();
    }
  }

  document.querySelectorAll('#panel-cars tr[data-plate]').forEach(tr => {
    if (tr.getAttribute('data-plate') !== plate) return;
    const inp = tr.querySelector('input[data-v="name"]');
    if (inp) inp.value = cleanName;
  });

  closeDriverRenameModal();
  try {
    STATE.vehiclesDirty = true;
    await saveMeta({ sections: ['vehicles'] });
    if (typeof applyFleetNameOverrides === 'function') {
      applyFleetNameOverrides(STATE.meta.vehicles || {});
    }
    if (STATE.dirty) await saveMonth();
    toast(mode === 'edit' ? ('Buyruq yangilandi · № ' + orderNo) : ('Haydovchi almashtirildi · № ' + orderNo));
    const st = document.getElementById('nv-save-st');
    if (st) st.textContent = 'Saqlandi';
    renderChips();
    if (STATE.car === plate) writeParams();
    if (STATE.tab === 'cars') renderCars();
    else renderDailyTable();
    if (STATE.tab === 'journal' && window.VMJournal) window.VMJournal.render();
  } catch (err) {
    toast(err.message || 'Saqlanmadi');
  }
}

function bindDriverRenameModal() {
  const cancel = document.getElementById('drv-rn-cancel');
  const save = document.getElementById('drv-rn-save');
  const bg = document.getElementById('modal-drv-rename');
  const modeBar = document.getElementById('drv-rn-mode');
  if (cancel) cancel.onclick = () => closeDriverRenameModal();
  if (save) save.onclick = () => { commitDriverRename(); };
  if (modeBar && !modeBar._bound) {
    modeBar._bound = true;
    modeBar.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-mode]');
      if (!btn || !_drvRenameCtx) return;
      const next = btn.getAttribute('data-mode');
      openDriverRenameModal({
        plate: _drvRenameCtx.plate,
        oldName: _drvRenameCtx.oldName,
        mode: next === 'edit' ? 'edit' : 'meta'
      });
    });
  }
  if (bg && !bg._drvBound) {
    bg._drvBound = true;
    bg.addEventListener('click', (e) => {
      if (e.target === bg) closeDriverRenameModal();
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && bg && bg.classList.contains('open')) closeDriverRenameModal();
  });
}

function addDriverChange() {
  if (!STATE.car) {
    toast('Avval mashina tanlang');
    return;
  }
  const info = vehicleInfo(STATE.car);
  openDriverRenameModal({
    plate: STATE.car,
    oldName: info.name,
    mode: 'day'
  });
}

function exportExcel() {
  if (STATE.tab === 'docs') return exportDocsExcel();
  if (typeof XLSX === 'undefined') { toast('Excel kutubxonasi yuklanmadi'); return; }
  if (typeof excelSheetFromAoa !== 'function') { toast('Excel stil moduli yuklanmadi'); return; }
  const wb = XLSX.utils.book_new();
  const monthLabel = (typeof monthLow === 'function' ? monthLow(STATE.month) : STATE.month) + ' ' + String(STATE.month || '').slice(0, 4);
  const r2 = v => Math.round(n(v) * 100) / 100;
  const r3 = v => Math.round(n(v) * 1000) / 1000;
  const nz = (v, rd) => (n(v) ? rd(v) : '');
  const { rows: sumRows, sum } = monthReportData();

  const monthRows = [
    ['Oylik jamlanma — ' + monthLabel],
    ['№', 'Mashina', 'Haydovchi', 'Probeg (km)', 'Gaz km', 'Dizel/Benzin km', 'Olingan gaz (m³)', 'Gaz summa', 'Olingan benzin (l)', 'Benzin summa', "Qo'shimcha", 'Umumiy xarajat', 'Gaz qoldiq', 'Benzin qoldiq']
  ];
  sumRows.forEach(r => {
    monthRows.push([r.n, plateDisp(r.plate), r.name, r2(r.km), r2(r.gasKm), r2(r.liqKm), r3(r.gasIn), r2(r.gasSum), r3(r.benzinIn), r2(r.benzinSum), r2(r.extra), r2(r.cost), r3(r.gasR), r3(r.benR)]);
  });
  monthRows.push(['JAMI (barcha)', '', '', r2(sum.km), r2(sum.gasKm), r2(sum.liqKm), r3(sum.gasIn), r2(sum.gasSum), r3(sum.benzinIn), r2(sum.benzinSum), r2(sum.extra), r2(sum.cost), '', '']);
  const monthWs = excelSheetFromAoa(monthRows, {
    titleRow: 0,
    headerRow: 1,
    centerCols: [0, 1],
    numberCols: [3, 4, 5, 6, 8, 12, 13],
    moneyCols: [7, 9, 10, 11],
    colFormats: { 6: '0.000', 8: '0.000', 12: '0.000', 13: '0.000' },
    totalRows: [monthRows.length - 1],
    minWidths: [5, 12, 24, 11, 9, 14, 13, 13, 14, 13, 11, 14, 11, 12]
  });
  monthWs['!merges'] = (monthWs['!merges'] || []).concat([{ s: { r: monthRows.length - 1, c: 0 }, e: { r: monthRows.length - 1, c: 2 } }]);
  XLSX.utils.book_append_sheet(wb, monthWs, 'Oylik jamlanma');

  const usedNames = new Set(['Oylik jamlanma', 'Zapravka']);
  sumRows.forEach(sr => {
    const car = getCar(sr.plate);
    const info = reportFleet().find(f => f.car === sr.plate) || { name: sr.name, car: sr.plate };
    const dayRows = calcCar(car);
    const aoa = [
      ['Kunma-kun — ' + plateDisp(sr.plate) + ' — ' + (info.name || sr.name || '') + ' — ' + monthLabel],
      ['Kun', 'Haydovchi', 'Km', 'Gaz km', 'Dizel/Benzin km', 'Spidometr (kun boshi)', 'Nimada', 'Zapravka', 'Gaz (m³)', 'Gaz summa', 'Benzin (l)', 'Benzin summa', "Qo'shimcha", 'Xarajat izohi', 'Sarf gaz', 'Sarf benzin', 'Gaz qoldiq', 'Benzin qoldiq', 'Izoh']
    ];
    dayRows.forEach(r => {
      aoa.push([
        r.d,
        driverOnDay(info, car, r.d),
        nz(r.km, r2), nz(r.gasKm, r2), nz(r.liqKm, r2),
        nz(r.odoBeg, r2),
        modeLabel(r.mode) || '',
        r.station || '',
        nz(r.gasIn, r3), r.gasIn ? r2(r.gasSum) : '',
        nz(r.benzinIn, r3), r.benzinIn ? r2(r.benzinSum) : '',
        nz(r.extra, r2), r.extraWhy || '',
        nz(r.gasUsed, r3), nz(r.benUsed, r3),
        r3(r.gasR), r3(r.benR),
        r.note || ''
      ]);
    });
    aoa.push(['JAMI', '', r2(sr.km), r2(sr.gasKm), r2(sr.liqKm), '', '', '', r3(sr.gasIn), r2(sr.gasSum), r3(sr.benzinIn), r2(sr.benzinSum), r2(sr.extra), '', r3(sr.gasUsed), r3(sr.benUsed), r3(sr.gasR), r3(sr.benR), '']);
    const ws = excelSheetFromAoa(aoa, {
      titleRow: 0,
      headerRow: 1,
      centerCols: [0, 6],
      numberCols: [2, 3, 4, 5, 8, 10, 14, 15, 16, 17],
      moneyCols: [9, 11, 12],
      colFormats: { 8: '0.000', 10: '0.000', 14: '0.000', 15: '0.000', 16: '0.000', 17: '0.000' },
      totalRows: [aoa.length - 1],
      minWidths: [6, 22, 9, 9, 14, 11, 10, 14, 10, 12, 10, 12, 11, 14, 10, 11, 11, 12, 16]
    });
    ws['!merges'] = (ws['!merges'] || []).concat([{ s: { r: aoa.length - 1, c: 0 }, e: { r: aoa.length - 1, c: 1 } }]);
    let name = String(sr.plate).replace(/^\d{2}\s+/, '').replace(/[\\\/?*\[\]:]/g, ' ').trim().slice(0, 31) || ('Mashina ' + sr.n);
    const base = name;
    for (let k = 2; usedNames.has(name); k++) name = (base.slice(0, 27) + ' (' + k + ')');
    usedNames.add(name);
    XLSX.utils.book_append_sheet(wb, ws, name);
  });

  const fills = [
    ['Zapravka reestri — ' + monthLabel],
    ['Kun', 'Mashina', 'Zapravka', 'Tur', 'Miqdor', 'Narx', 'Summa']
  ];
  collectFills().forEach(f => fills.push([f.d, f.plate, f.station, f.type, f.qty, f.price, f.sum]));
  XLSX.utils.book_append_sheet(wb, excelSheetFromAoa(fills, {
    titleRow: 0,
    headerRow: 1,
    centerCols: [0, 1, 3],
    numberCols: [4, 5],
    moneyCols: [6],
    minWidths: [6, 12, 16, 10, 10, 10, 12]
  }), 'Zapravka');

  XLSX.writeFile(wb, 'yoqilgi-' + STATE.month + '.xlsx');
  toast('Excel yuklab olindi');
}

const CYR_MONTHS = {
  yanvar: 1, январ: 1, январь: 1, января: 1,
  fevral: 2, феврал: 2, февраль: 2, февраля: 2,
  mart: 3, март: 3, марта: 3,
  aprel: 4, апрел: 4, апрель: 4, апреля: 4,
  may: 5, май: 5, мая: 5,
  iyun: 6, июн: 6, июнь: 6, июня: 6,
  iyul: 7, июл: 7, июль: 7, июля: 7,
  avgust: 8, август: 8, августа: 8,
  sentabr: 9, сентябр: 9, сентябрь: 9, сентября: 9,
  oktabr: 10, октябр: 10, октябрь: 10, октября: 10,
  noyabr: 11, ноябр: 11, ноябрь: 11, ноября: 11,
  dekabr: 12, декабр: 12, декабрь: 12, декабря: 12
};
const IMPORT = { file: null, pack: null };
const SKIP_SHEET_RE = /акт|эколог|ekolog|лист\s*1|sheet1|jami|жами|итого/i;

function cellStr(v) {
  if (v == null) return '';
  return String(v).trim();
}

/** Excel katagi bor-yo'qligi (0 ham qiymat — bo'sh emas) */
function excelCellPresent(v) {
  return v !== '' && v != null;
}

function isJamiRow(row) {
  const t = cellStr(row && row[0]).toLowerCase();
  if (/жами|jami|итого|total/.test(t)) return true;
  const line = (row || []).slice(0, 4).map(cellStr).join(' ').toLowerCase();
  return /(?:^|\s)(жами|jami|итого)(?:\s|$)/.test(line);
}

function sheetToAoa(sheet) {
  // raw:true — Exceldagi haqiqiy son (147.996), locale formatiga aldanish yo'q
  const aoa = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true });
  const out = aoa.map(row => (row || []).map(c => {
    if (typeof c === 'number' && Number.isFinite(c)) return c;
    if (c instanceof Date) return cellStr(c);
    return cellStr(c);
  }));
  fillHeaderMerges(sheet, out);
  return out;
}

/** Sarlavhadagi birlashtirilgan matn kataklari (D5:E5 «Заправка») har bir ustunga tarqatiladi.
 *  Faqat yuqori qatorlar va faqat matn — ma'lumot qatorlaridagi raqamlar takrorlanmasin. */
function fillHeaderMerges(sheet, aoa) {
  const merges = (sheet && sheet['!merges']) || [];
  const range = sheet && sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']) : { s: { r: 0, c: 0 } };
  const r0 = range.s.r || 0;
  const c0 = range.s.c || 0;
  let headEnd = Math.min(aoa.length, 25);
  for (let r = 0; r < headEnd; r++) {
    if (typeof (aoa[r] && aoa[r][0]) === 'number') { headEnd = r; break; }
  }
  merges.forEach(m => {
    if (m.e.r - r0 >= headEnd) return;
    const sr = m.s.r - r0;
    const sc = m.s.c - c0;
    const v = aoa[sr] && aoa[sr][sc];
    if (typeof v !== 'string' || !v || !/[A-Za-zА-Яа-яЎўҚқҒғҲҳЁё]/.test(v)) return;
    for (let r = sr; r <= m.e.r - r0; r++) {
      if (!aoa[r]) aoa[r] = [];
      for (let c = sc; c <= m.e.c - c0; c++) {
        if (r === sr && c === sc) continue;
        if (aoa[r][c] === '' || aoa[r][c] == null) aoa[r][c] = v;
      }
    }
  });
}

/** Excel ba'zan 11.607 ni 11607 qilib beradi — faqat aniq ~1000x xatolarni tuzatish */
function sanitizeDailyFill(qty, kind) {
  let v = n(qty);
  if (v <= 0) return 0;
  // 200–999 oralig'idagi haqiqiy qiymatlarni buzmaslik — faqat 1000+
  if ((kind === 'gaz' || kind === 'dizel_gaz') && v >= 1000) {
    const s = v / 1000;
    if (s >= 0.5 && s <= 150) return s;
  }
  if ((kind === 'benzin' || kind === 'dizel') && v >= 1000) {
    const s = v / 1000;
    if (s >= 0.5 && s <= 200) return s;
  }
  return v;
}

/** Excel ba'zan 147.996 ni 147996 qilib beradi — norma/sarf bo'yicha tuzatish */
function sanitizeFuelQty(qty, kind, km, norm, used) {
  let v = sanitizeDailyFill(qty, kind);
  if (v <= 0) return 0;
  const expect = (n(km) > 0 && n(norm) > 0) ? (n(km) * n(norm) / 100) : n(used);
  // Faqat aniq ~1000x: v/1000 sarf/normaga yaqin bo'lsagina
  if (v >= 1000 && expect > 1 && expect < 3000) {
    const scaled = v / 1000;
    const lim = Math.max(40, expect * 0.4);
    if (Math.abs(scaled - expect) <= lim) v = scaled;
  }
  if ((kind === 'gaz' || kind === 'dizel_gaz') && v > 3000) v = v / 1000;
  if ((kind === 'benzin' || kind === 'dizel') && v > 8000) v = v / 1000;
  return v;
}

/** Oy boshi qoldig'i — minus ham saqlanadi (Excel kabi); faqat ~1000x xato tuzatiladi */
function sanitizeStartBal(v, kind) {
  let x = n(v);
  const lim = kind === 'gaz' ? 2000 : 5000;
  if (Math.abs(x) > lim) x = x / 1000;
  return x;
}

function detectMonthYearFromText(text) {
  const line = String(text || '').toLowerCase().replace(/ё/g, 'е');
  const yearM = line.match(/20\d{2}/);
  if (!yearM) return null;
  const year = Number(yearM[0]);

  // Oy nomlari avval — 01.05 va "февраль" aralashmasin
  const keys = Object.keys(CYR_MONTHS).sort((a, b) => b.length - a.length);
  for (const k of keys) {
    const re = new RegExp('(?:^|[^a-zа-я])' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:[^a-zа-я]|$)', 'i');
    if (re.test(line)) return { year, month: CYR_MONTHS[k] };
  }

  // 01.02.2026 / 1.2.2026 (kun.oy.yil)
  const dm = line.match(/\b(\d{1,2})[./-](\d{1,2})[./-](20\d{2})\b/);
  if (dm) {
    const a = Number(dm[1]);
    const b = Number(dm[2]);
    let month = b;
    if (a > 12 && b >= 1 && b <= 12) month = b;
    else if (b > 12 && a >= 1 && a <= 12) month = a;
    else if (b >= 1 && b <= 12) month = b;
    else month = 0;
    if (month >= 1 && month <= 12) return { year: Number(dm[3]), month };
  }
  const ym = line.match(/\b(20\d{2})[./-](\d{1,2})\b/);
  if (ym) {
    const month = Number(ym[2]);
    if (month >= 1 && month <= 12) return { year: Number(ym[1]), month };
  }
  return null;
}

function detectMonthYearFromAoa(aoa) {
  for (let i = 0; i < Math.min(15, aoa.length); i++) {
    const hit = detectMonthYearFromText((aoa[i] || []).map(cellStr).join(' '));
    if (hit) return hit;
  }
  return null;
}

function detectMonthYearFromFilename(name) {
  return detectMonthYearFromText(String(name || '').replace(/\.xlsx?$/i, ' ').replace(/[_-]+/g, ' '));
}

function detectPlateFromAoa(aoa) {
  for (let i = 0; i < Math.min(20, aoa.length); i++) {
    const line = (aoa[i] || []).map(cellStr).join(' ');
    const m = line.match(/(\d{2})\s*[\/\-]?\s*(\d{3})\s*([A-Za-zА-Яа-яЁё]{2,4})/);
    if (m) return canonicalPlate((m[1] + ' ' + m[2] + ' ' + m[3]).toUpperCase());
  }
  return '';
}

function plateByCode(code) {
  const c = String(code || '').replace(/\D/g, '');
  if (!c) return '';
  const hits = fleet().filter(f => plateCode(f.car) === c);
  if (hits.length === 1) return hits[0].car;
  if (hits.length > 1) return hits[0].car;
  for (const f of DEFAULT_FLEET) {
    if (plateCode(f.car) === c) return f.car;
  }
  return '';
}

function sheetFuelKind(name, aoa) {
  const s = String(name || '').toLowerCase();
  if (/бензин|benzin/.test(s) || /(^|[^а-яa-z])бен([^а-яa-z]|$)/.test(s) || /\bben\b/.test(s)) return 'benzin';
  if (/дизел|dizel|diesel/.test(s)) return 'dizel';
  if (/газ|gaz|cng|метан/.test(s)) return 'gaz';
  const head = (aoa || []).slice(0, 10).map(r => (r || []).map(cellStr).join(' ')).join(' ').toLowerCase();
  if (/бензин|benzin/.test(head)) return 'benzin';
  if (/дизел|dizel/.test(head)) return 'dizel';
  if (/сжатого|природного газа|\bгаз\b|метан/.test(head)) return 'gaz';
  return 'gaz';
}

function isMonthlyFuelReport(aoa) {
  const head = aoa.slice(0, 22).map(r => (r || []).map(cellStr).join(' ')).join(' ').toLowerCase();
  if (/иш\s*куни|заправка\s*номи|spidometr|yurgan masofa/.test(head)) return false;
  return /израсходован|расходован/.test(head) ||
    (/остаток/.test(head) && /(выдано|выданн)/.test(head)) ||
    (/отчет/.test(head) && /(пробег|топлив|бензин|газ)/.test(head));
}

function matchPlateCell(text) {
  const m = cellStr(text).match(/(\d{2})\s*[\/\-]?\s*(\d{3})\s*([A-Za-zА-Яа-яЁё]{2,4})/);
  if (!m) return null;
  return {
    plate: (m[1] + ' ' + m[2] + ' ' + m[3]).toUpperCase(),
    code: m[2]
  };
}

function findPlateInRow(row) {
  for (let c = 0; c < (row || []).length; c++) {
    const hit = matchPlateCell(row[c]);
    if (hit) return Object.assign({ col: c }, hit);
  }
  return null;
}

function extractPriceFromAoa(aoa) {
  for (let i = 0; i < aoa.length; i++) {
    const line = (aoa[i] || []).map(cellStr).join(' ').toLowerCase();
    const avg = line.match(/(?:средн|o\'rtacha|urtacha|в среднем)[^\d]{0,12}(\d[\d\s]{2,})/i);
    if (avg) {
      const v = n(avg[1]);
      if (v >= 1000 && v <= 100000) return v;
    }
    const range = line.match(/(\d[\d\s]{3,})\s*[–\-]\s*(\d[\d\s]{3,})/);
    if (range && /сум|so\'m|narx|цен/.test(line)) {
      const a = n(range[1]);
      const b = n(range[2]);
      if (a >= 1000 && b >= 1000) return Math.round((a + b) / 2);
    }
  }
  return 0;
}

/** Vaksina oylik hisobot qatori: plate dan o'ngdagi raqamlar */
function extractMonthlyMetrics(row, plateCol) {
  const nums = [];
  for (let c = plateCol + 1; c < row.length; c++) {
    const raw = row[c];
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      nums.push(raw);
      continue;
    }
    const s = cellStr(raw);
    if (!s || !/\d/.test(s)) continue;
    if (/[A-Za-zА-Яа-яЁё]{3,}/.test(s) && !/^\d/.test(s.replace(/\s/g, ''))) continue;
    const v = n(s);
    if (!Number.isFinite(v)) continue;
    nums.push(v);
  }
  let norm = 0, start = 0, issued = 0, cost = 0, km = 0, used = 0, end = 0;
  if (nums.length >= 7) {
    norm = nums[0];
    start = nums[1];
    issued = nums[2];
    cost = nums[3];
    km = nums[4];
    used = nums[5];
    end = nums[6];
  } else if (nums.length === 6) {
    norm = nums[0];
    start = nums[1];
    issued = nums[2];
    km = nums[3];
    used = nums[4];
    end = nums[5];
  } else if (nums.length >= 3) {
    norm = nums[0];
    start = nums[1];
    issued = nums[2];
    if (nums.length > 3) km = nums[3];
    if (nums.length > 4) used = nums[4];
    if (nums.length > 5) end = nums[5];
  }
  // Cost odatda eng katta; issued bilan almashtirilgan bo'lsa tuzat
  if (issued > 50000 && cost > 0 && cost < issued) {
    const t = issued; issued = cost; cost = t;
  }
  // 147996 kabi — 1000 baravar katta yozilgan yoqilg'i
  if (issued >= 1000) {
    const scaled = issued / 1000;
    if (scaled < 3000 && (used <= 0 || Math.abs(scaled - used) <= Math.max(50, used * 0.5) || scaled < 500)) {
      if (used > 0 && Math.abs(scaled - used) < Math.abs(issued - used)) issued = scaled;
      else if (used <= 0 && scaled < 500) issued = scaled;
      else if (issued > 50000 && scaled < 3000) issued = scaled;
    }
  }
  if (km < 30 || km > 80000) {
    const kmLike = nums.find(v => v >= 50 && v <= 30000);
    if (kmLike) km = kmLike;
  }
  return { norm, start, issued, cost, km, used, end };
}

function parseMonthlyFuelReportAoa(aoa, sheetName) {
  const kind = sheetFuelKind(sheetName, aoa);
  const looksMonthly = isMonthlyFuelReport(aoa) || !!String(sheetName || '').match(/\d{3}/);
  if (!looksMonthly && !aoa.some(r => findPlateInRow(r))) return null;

  let monthYear = null;
  for (let i = 0; i < Math.min(12, aoa.length); i++) {
    monthYear = detectMonthYearFromText((aoa[i] || []).map(cellStr).join(' '));
    if (monthYear) break;
  }

  const priceHint = extractPriceFromAoa(aoa);
  const days = {};
  const params = {};
  let plate = '';
  let rowsHit = 0;

  for (let i = 0; i < aoa.length; i++) {
    const row = aoa[i] || [];
    const line = row.map(cellStr).join(' ');
    if (isJamiRow(row)) break;
    if (/^за\s+(март|месяц)|механик|директор|подпись/i.test(line.trim())) {
      if (rowsHit) break;
      continue;
    }
    const hit = findPlateInRow(row);
    if (!hit) continue;
    plate = hit.plate;
    const raw = extractMonthlyMetrics(row, hit.col);
    if (!raw.km && !raw.issued && !raw.start && !raw.norm) continue;

    const m = {
      norm: raw.norm,
      start: sanitizeStartBal(raw.start, kind),
      issued: sanitizeFuelQty(raw.issued, kind, raw.km, raw.norm, raw.used),
      cost: raw.cost,
      km: raw.km,
      used: sanitizeFuelQty(raw.used, kind, raw.km, raw.norm, raw.used),
      end: sanitizeStartBal(raw.end, kind)
    };

    const day = days[1] || { mode: kind === 'benzin' || kind === 'dizel' ? kind : 'gaz' };
    if (m.km > n(day.km)) {
      day.km = m.km;
      day.kmSrc = 'user';
    }
    if (kind === 'benzin' || kind === 'dizel') {
      if (m.issued) day.benzinIn = n(day.benzinIn) + m.issued;
      params.benzinStart = m.start;
      if (m.norm) params.benzinNorm = m.norm;
      let price = priceHint;
      if (!price && m.issued > 0 && m.cost > 0) price = Math.round(m.cost / m.issued);
      if (price > 500 && price < 100000) params.benzinPrice = price;
      day.mode = n(day.gasIn) ? 'aralash' : (kind === 'dizel' ? 'dizel' : 'benzin');
      if (params.benzinPrice) day.benzinPrice = params.benzinPrice;
      if (n(day.gasIn) && n(day.benzinIn)) {
        day.mode = 'aralash';
        delete day.gasKm;
      }
    } else {
      if (m.issued) day.gasIn = n(day.gasIn) + m.issued;
      params.gasStart = m.start;
      if (m.norm) params.gasNorm = m.norm;
      let price = priceHint;
      if (!price && m.issued > 0 && m.cost > 0) price = Math.round(m.cost / m.issued);
      if (price > 500 && price < 100000) params.gasPrice = price;
      day.mode = n(day.benzinIn) ? 'aralash' : 'gaz';
      if (m.km && !n(day.benzinIn)) day.gasKm = m.km;
      if (n(day.gasIn) && n(day.benzinIn)) {
        day.mode = 'aralash';
        delete day.gasKm;
      }
      if (params.gasPrice) day.gasPrice = params.gasPrice;
    }
    day.note = 'Excel oylik: ' + cellStr(sheetName);
    days[1] = day;
    rowsHit += 1;
  }

  if (!rowsHit) return null;

  const code = String(plate || sheetName || '').match(/(\d{3})/);
  if (code) {
    const byCode = plateByCode(code[1]);
    if (byCode) plate = byCode;
  } else {
    plate = canonicalPlate(plate);
  }

  return {
    days,
    params,
    meta: {
      monthYear,
      plate: plate || '',
      sheetType: 'monthly',
      fuelKind: kind,
      sheet: sheetName
    }
  };
}

function mergeImportParsed(into, extra) {
  if (!into) return extra;
  if (!extra) return into;
  const out = {
    days: Object.assign({}, into.days),
    params: Object.assign({}, into.params, extra.params),
    meta: Object.assign({}, into.meta, extra.meta, {
      sheetType: 'monthly',
      plate: into.meta.plate || extra.meta.plate,
      monthYear: into.meta.monthYear || extra.meta.monthYear,
      sheets: [].concat(into.meta.sheets || into.meta.sheet || [], extra.meta.sheets || extra.meta.sheet || [])
    })
  };
  Object.keys(extra.days || {}).forEach(d => {
    const a = out.days[d] || {};
    const b = extra.days[d] || {};
    const merged = Object.assign({}, a, b);
    if (n(a.gasIn) || n(b.gasIn)) merged.gasIn = n(a.gasIn) + n(b.gasIn);
    if (n(a.benzinIn) || n(b.benzinIn)) merged.benzinIn = n(a.benzinIn) + n(b.benzinIn);
    if (n(a.km) || n(b.km)) merged.km = Math.max(n(a.km), n(b.km));
    if (n(a.gasKm) || n(b.gasKm)) merged.gasKm = Math.max(n(a.gasKm), n(b.gasKm));
    if (a.gasPrice && !merged.gasPrice) merged.gasPrice = a.gasPrice;
    if (b.gasPrice) merged.gasPrice = b.gasPrice;
    if (a.benzinPrice && !merged.benzinPrice) merged.benzinPrice = a.benzinPrice;
    if (b.benzinPrice) merged.benzinPrice = b.benzinPrice;
    if (n(merged.gasIn) && n(merged.benzinIn)) {
      merged.mode = 'aralash';
      delete merged.gasKm;
    } else if (n(merged.benzinIn) && !n(merged.gasIn)) merged.mode = b.mode || a.mode || 'benzin';
    else if (n(merged.gasIn)) merged.mode = 'gaz';
    if (merged.km) merged.kmSrc = 'user';
    out.days[d] = merged;
  });
  return out;
}

/** Vaksina kunlik Excel: Иш кунлари / Заправка номи / ГАЗ(М3) / БЕНЗИН */
function isWaybillSheet(aoa) {
  const head = (aoa || []).slice(0, 14).map(r => (r || []).map(cellStr).join(' ')).join(' ').toLowerCase();
  return /иш\s*кун|заправка\s*номи|операция\s*рақам|ёқилғи расход|корпоратив пластик|бир кунда юрилган/.test(head);
}

const WAYBILL_DEFAULT_COLS = {
  day: 0, op: 1, station: 2, gasIn: 3, benzinIn: 4,
  gasBal: 5, benBal: 6, gasNorm: 7, benNorm: 8,
  gasKm: 9, benKm: 10, gasUsed: 11, benUsed: 12, extra: 13
};

/** «ГАЗ (литр) ПРОПАН» — gaz; «СОЛЯРКА (литр)» — suyuq. Birlik (литр/м3) faqat so'z bo'lmasa. */
function waybillFuelKindOf(t) {
  const s = String(t || '').toLowerCase();
  const liq = /бензин|benzin|дизел|dizel|солярка|solyarka|soljarka|\bдт\b/.test(s);
  const gas = /газ|gaz|метан|metan|пропан|propan/.test(s);
  if (liq && !gas) return 'ben';
  if (gas && !liq) return 'gas';
  if (liq && gas) return null;
  if (/литр|litr/.test(s)) return 'ben';
  if (/м\s*3|m3/.test(s)) return 'gas';
  return null;
}

/**
 * Ikki qatorli sarlavha: yuqori guruh («Заправка», «қолдиқ», «расход 100 км», «сарф»)
 * + pastki «ГАЗ (М3)» / «БЕНЗИН (литр)». Pastki nomlar 4 marta takrorlanadi —
 * ustun ma'nosi faqat guruh + tur birikmasidan aniqlanadi.
 */
function detectWaybillColMapByGroups(aoa) {
  let h = -1;
  for (let i = 0; i < Math.min(25, (aoa || []).length); i++) {
    const line = (aoa[i] || []).map(cellStr).join(' ').toLowerCase();
    if (/иш\s*кун|заправка\s*ном|операция\s*рақам/.test(line)) { h = i; break; }
  }
  if (h < 0) return null;
  const rows = [];
  for (let i = h; i < Math.min(h + 4, aoa.length); i++) {
    const row = aoa[i] || [];
    if (i > h && (isColumnIndexRow(row) || typeof row[0] === 'number')) break;
    rows.push(row);
  }
  const width = Math.min(30, Math.max(...rows.map(r => r.length), 0));
  const map = {};
  for (let c = 0; c < width; c++) {
    const parts = [];
    rows.forEach(r => {
      const t = cellStr(r[c]).toLowerCase().replace(/\s+/g, ' ').trim();
      if (t && !parts.includes(t)) parts.push(t);
    });
    if (!parts.length) continue;
    const all = parts.join(' | ');
    const leaf = parts[parts.length - 1];
    const kind = waybillFuelKindOf(leaf) || waybillFuelKindOf(all);
    const pick = (g, b) => (kind === 'gas' ? g : kind === 'ben' ? b : null);
    let key = null;
    if (/иш\s*кун|^kun\b|^день/.test(all)) key = 'day';
    else if (/операция|чек\s*рақ/.test(all)) key = 'op';
    else if (/заправка\s*ном|станция|stansiya|zapravka\s*nom/.test(all)) key = 'station';
    else if (/имзо|подпис|imzo/.test(all)) key = null;
    else if (/спидометр|spidometr/.test(all)) key = 'odo';
    else if (/қўшимча|qo.?shimcha|доп\./.test(all)) key = 'extra';
    else if (/қолдиқ|qoldiq|остат/.test(all)) key = pick('gasBal', 'benBal');
    else if (/100\s*км|100\s*km|норм|norm/.test(all)) key = pick('gasNorm', 'benNorm');
    else if (/масофа|masofa|юрилган|пробег/.test(all)) key = pick('gasKm', 'benKm');
    else if (/сарф|расход|sarf/.test(all)) key = pick('gasUsed', 'benUsed');
    else if (/заправка|пластик|олинган|olingan|выдан|получен/.test(all) && !/сумма|summa|нарх|narx/.test(all)) key = pick('gasIn', 'benzinIn');
    if (key && map[key] == null) map[key] = c;
  }
  if (map.gasIn == null && map.benzinIn == null) return null;
  if (map.station == null && map.day == null) return null;
  const out = Object.assign({}, WAYBILL_DEFAULT_COLS);
  const used = new Set(Object.values(map));
  Object.keys(out).forEach(k => {
    if (map[k] != null) out[k] = map[k];
    else if (used.has(out[k])) out[k] = -1;
  });
  if (map.odo != null) out.odo = map.odo;
  return out;
}

/** Header qatoridan ustun indekslarini topish (Excel layout o'zgarsa ham ishlasin) */
function detectWaybillColMap(aoa) {
  const byGroups = detectWaybillColMapByGroups(aoa);
  if (byGroups) return byGroups;
  const def = Object.assign({}, WAYBILL_DEFAULT_COLS);
  let best = null;
  let bestScore = 0;
  const lim = Math.min(20, (aoa || []).length);
  for (let i = 0; i < lim; i++) {
    const row = aoa[i] || [];
    const map = Object.assign({}, def);
    const seenIn = {};
    let score = 0;
    for (let c = 0; c < Math.min(row.length, 20); c++) {
      const t = cellStr(row[c]).toLowerCase().replace(/\s+/g, ' ');
      if (!t) continue;
      if (/^иш\s*кун|kun\b|день/.test(t) && !/юрильган|yurgan/.test(t)) { map.day = c; score += 3; }
      else if (/операция|operatsiya/.test(t)) { map.op = c; score += 2; }
      else if (/заправка\s*ном|zapravka\s*nom|станция|stansiya/.test(t)) { map.station = c; score += 4; }
      else if (/газ\s*\(\s*м\s*3\s*\)|gaz\s*\(\s*m\s*3|олинган\s*газ|olingan\s*gaz|^газ$|^gaz$/.test(t) && !/норм|narx|сумма|km|км|sarf|расход|қолдиқ|остат/.test(t)) {
        // «ГАЗ (М3)» bir necha marta takrorlanadi — birinchisi olingan gaz
        if (!seenIn.gas) { map.gasIn = c; score += 4; seenIn.gas = true; }
      }
      else if (/бензин\s*\(\s*литр|benzin\s*\(|дизел.*литр|олинган\s*бензин|олинган\s*дизел/.test(t) && !/норм|narx|сумма|km|км|sarf|расход|қолдиқ/.test(t)) {
        if (!seenIn.ben) { map.benzinIn = c; score += 3; seenIn.ben = true; }
      }
      else if (/газ.*қолдиқ|gaz.*qoldiq|остаток.*газ|газ.*остат|oy\s*boshi.*gaz|газ.*oy/.test(t) || (i < 8 && /қолдиқ|остат/.test(t) && /газ|gaz/.test(t))) {
        map.gasBal = c; score += 2;
      }
      else if (/бензин.*қолдиқ|дизел.*қолдиқ|остаток.*(бенз|диз)/.test(t)) { map.benBal = c; score += 2; }
      else if (/газ.*норм|gaz.*norm|норма.*газ/.test(t)) { map.gasNorm = c; score += 2; }
      else if (/(бензин|дизел).*норм|норма.*(бенз|диз)/.test(t)) { map.benNorm = c; score += 2; }
      else if (/газ.*км|gaz.*km|км.*газ|газда\s*юр/.test(t)) { map.gasKm = c; score += 3; }
      else if (/(бензин|дизел).*км|(benzin|dizel).*km|км.*(бенз|диз)/.test(t)) { map.benKm = c; score += 3; }
      else if (/расход.*газ|sarf.*gaz|газ.*sarf|газ.*расход/.test(t) && !/норм/.test(t)) { map.gasUsed = c; score += 1; }
      else if (/расход.*(бенз|диз)|sarf.*(benzin|dizel)/.test(t)) { map.benUsed = c; score += 1; }
      else if (/қўшимча|qoshimcha|доп\.|extra|пластик/.test(t) && /сум|so'?m|сумма|расход/.test(t)) { map.extra = c; score += 1; }
    }
    if (score > bestScore) {
      bestScore = score;
      best = map;
    }
  }
  // Kamida stansiya yoki gaz ustuni aniq topilgan bo'lsin
  if (bestScore >= 4) return best;
  return def;
}

function isColumnIndexRow(row) {
  let hits = 0;
  for (let c = 0; c < 12; c++) {
    if (n(row[c]) === c + 1) hits += 1;
  }
  return hits >= 8;
}

function isWaybillSubHeaderRow(row) {
  const line = (row || []).map(cellStr).join(' ').toLowerCase();
  if (!line) return false;
  if (/газ\s*\(м\s*3\)|бензин\s*\(литр/.test(line)) return true;
  if (/иш\s*кун|заправка\s*номи|операция/.test(line)) return true;
  return false;
}

function rowHasWaybillData(row, col) {
  const C = col || {
    day: 0, station: 2, gasIn: 3, benzinIn: 4, gasBal: 5, benBal: 6, gasKm: 9, benKm: 10
  };
  if (!row) return false;
  if (isJamiRow(row) || isColumnIndexRow(row) || isWaybillSubHeaderRow(row)) return false;
  const day = n(row[C.day]);
  const hasDay = day >= 1 && day <= 31;
  const hasFuel = excelCellPresent(row[C.gasIn]) || excelCellPresent(row[C.benzinIn]) || !!cellStr(row[C.station]);
  const hasKm = excelCellPresent(row[C.gasKm]) || excelCellPresent(row[C.benKm]);
  const hasBal = excelCellPresent(row[C.gasBal]) || excelCellPresent(row[C.benBal]);
  if (!hasDay) {
    const pos = (c) => c != null && c >= 0 && typeof row[c] === 'number' && row[c] > 0;
    return !!(cellStr(row[C.station]) ||
      (n(row[C.op != null ? C.op : 1]) > 100 && (excelCellPresent(row[C.gasIn]) || excelCellPresent(row[C.benzinIn]))) ||
      pos(C.gasKm) || pos(C.benKm) || pos(C.gasIn) || pos(C.benzinIn) || pos(C.extra));
  }
  return !!(hasFuel || hasKm || hasBal);
}

function findWaybillStart(aoa, col) {
  const C = col || { day: 0 };
  for (let i = 0; i < Math.min(30, aoa.length); i++) {
    const line = (aoa[i] || []).map(cellStr).join(' ').toLowerCase();
    if (/иш\s*кун|операция|заправка\s*номи|yurgan|spidometr/.test(line)) {
      for (let j = i + 1; j < Math.min(i + 8, aoa.length); j++) {
        if (rowHasWaybillData(aoa[j], col) && n(aoa[j][C.day]) >= 1 && n(aoa[j][C.day]) <= 31) return j;
      }
      return i + 1;
    }
  }
  for (let i = 0; i < aoa.length; i++) {
    if (rowHasWaybillData(aoa[i], col) && n(aoa[i][C.day]) >= 1 && n(aoa[i][C.day]) <= 31) return i;
  }
  return -1;
}

function inferImportMode(row, car, col) {
  const C = col || { gasIn: 3, benzinIn: 4, gasKm: 9, benKm: 10, gasUsed: 11, benUsed: 12 };
  const gasIn = n(row[C.gasIn]);
  const benIn = n(row[C.benzinIn]);
  const gasKm = n(row[C.gasKm]);
  const benKm = n(row[C.benKm]);
  const gasUsed = n(row[C.gasUsed]);
  const benUsed = n(row[C.benUsed]);
  const ft = car.fuelType || '';
  if (ft === 'dizel') return 'dizel';
  if (ft === 'dizel_gaz') {
    if ((gasIn > 0 || gasKm > 0 || gasUsed > 0) && (benIn > 0 || benKm > 0 || benUsed > 0)) return 'aralash';
    if (benIn > 0 || benKm > 0 || benUsed > 0) return 'dizel';
    return 'gaz';
  }
  if ((gasIn > 0 || gasKm > 0 || gasUsed > 0) && (benIn > 0 || benKm > 0 || benUsed > 0)) return 'aralash';
  if (gasKm > 0 && benKm > 0) return 'aralash';
  if (benIn > 0 || benKm > 0 || benUsed > 0) return 'benzin';
  if (gasIn > 0 || gasKm > 0 || gasUsed > 0) return 'gaz';
  return ft === 'benzin' ? 'benzin' : 'gaz';
}

function parseWaybillAoa(aoa, carHint) {
  const col = detectWaybillColMap(aoa);
  const start = findWaybillStart(aoa, col);
  if (start < 0) return null;
  const days = {};
  const params = {};
  let firstFilled = true;
  let lastDay = 0;
  let jamiRow = null;
  const normByDay = { g: {}, b: {} };
  const diesel = carHint && (carHint.fuelType === 'dizel' || carHint.fuelType === 'dizel_gaz');

  for (let i = start; i < aoa.length; i++) {
    const row = aoa[i] || [];
    if (isJamiRow(row)) { jamiRow = row; break; }
    if (isColumnIndexRow(row) || isWaybillSubHeaderRow(row)) continue;
    if (!rowHasWaybillData(row, col)) continue;

    let d = n(row[col.day]);
    if (!Number.isInteger(d) || d < 1 || d > 31) {
      if (!lastDay) continue;
      d = lastDay;
    } else {
      lastDay = d;
    }

    const gasIn = sanitizeDailyFill(row[col.gasIn], 'gaz');
    const benzinIn = sanitizeDailyFill(row[col.benzinIn], diesel ? 'dizel' : 'benzin');
    const hasGKm = excelCellPresent(row[col.gasKm]);
    const hasBKm = excelCellPresent(row[col.benKm]);
    const gKm = hasGKm ? n(row[col.gasKm]) : null;
    const bKm = hasBKm ? n(row[col.benKm]) : null;
    const station = cellStr(row[col.station]);
    const prev = days[d] || {};
    const hasGasIn = excelCellPresent(row[col.gasIn]);
    const hasBenIn = excelCellPresent(row[col.benzinIn]);
    const hasExtra = excelCellPresent(row[col.extra]);

    // Himoya: stansiya o'rniga raqam, gaz o'rniga matn — almashtirib ko'ramiz
    let stationOut = station;
    let gasInOut = hasGasIn ? gasIn : 0;
    let usedGasCell = hasGasIn;
    const gasCellRaw = cellStr(row[col.gasIn]);
    const stationLooksNum = stationOut && /^\d+([.,]\d+)?$/.test(stationOut.replace(/\s/g, ''));
    const gasLooksText = gasCellRaw && !/^\d+([.,]\d+)?$/.test(gasCellRaw.replace(/\s/g, '')) && /[A-Za-zА-Яа-яЎўҚқҒғҲҳ']/.test(gasCellRaw);
    if (stationLooksNum && gasLooksText) {
      stationOut = gasCellRaw;
      gasInOut = sanitizeDailyFill(station, 'gaz');
      usedGasCell = true;
    } else if (gasLooksText) {
      // «ЗАПЧАСТЬ» + qo'shimcha xarajat — bu zapravka emas, xarajat izohi
      if (!stationOut && !(hasExtra && n(row[col.extra]) > 0)) stationOut = gasCellRaw;
      gasInOut = 0;
      usedGasCell = false;
    }

    const day = {
      station: stationOut || prev.station || '',
      gasIn: n(prev.gasIn) + (usedGasCell ? gasInOut : 0),
      benzinIn: n(prev.benzinIn) + (hasBenIn ? benzinIn : 0),
      km: n(prev.km),
      mode: prev.mode || 'gaz',
      extra: n(prev.extra) + (hasExtra ? n(row[col.extra]) : 0)
    };
    if (prev.station && stationOut && prev.station !== stationOut) {
      day.station = prev.station + ' + ' + stationOut;
    }
    // Bir kun bir necha qatorda bo'lishi mumkin (2 ta zapravka, km 2-qatorda) — km yig'iladi
    day._gk = n(prev._gk) + n(gKm);
    day._bk = n(prev._bk) + n(bKm);
    day._hasG = !!(prev._hasG || hasGKm);
    day._hasB = !!(prev._hasB || hasBKm);

    // Matn katagi («АВТОТУРАРГОХ») — qo'shimcha xarajat izohi
    if (hasExtra && n(row[col.extra]) > 0) {
      const why = [col.gasIn, col.benzinIn, col.gasBal, col.benBal, col.gasNorm, col.benNorm, col.gasKm]
        .map(c => (c != null && c >= 0 ? row[c] : ''))
        .find(v => typeof v === 'string' && /[A-Za-zА-Яа-яЎўҚқҒғҲҳ]/.test(v));
      if (why) day.extraWhy = prev.extraWhy && prev.extraWhy !== why ? prev.extraWhy + ' + ' + why : why;
    } else if (prev.extraWhy) {
      day.extraWhy = prev.extraWhy;
    }

    // Jadvaldan o'ngdagi izoh («110,60 КМ ЁНИДАН ОЛГАН»)
    const noteFrom = Math.max(...Object.values(col).filter(c => c != null && c >= 0)) + 1;
    const noteBits = [];
    for (let c = noteFrom; c < Math.min(row.length, noteFrom + 6); c++) {
      const v = row[c];
      if (typeof v === 'string' && /[A-Za-zА-Яа-яЎўҚқҒғҲҳ]{3,}/.test(v)) noteBits.push(v.trim());
    }
    const noteTxt = [prev.note, ...noteBits].filter(Boolean).join('; ');
    if (noteTxt) day.note = noteTxt;

    const numCell = (c) => (c != null && c >= 0 && typeof row[c] === 'number' ? row[c] : null);
    if (firstFilled) {
      if (numCell(col.gasBal) != null) params.gasStart = sanitizeStartBal(numCell(col.gasBal), 'gaz');
      if (numCell(col.benBal) != null) params.benzinStart = sanitizeStartBal(numCell(col.benBal), diesel ? 'dizel' : 'benzin');
      if (numCell(col.gasNorm) != null) params.gasNorm = numCell(col.gasNorm);
      if (numCell(col.benNorm) != null) params.benzinNorm = numCell(col.benNorm);
      if (params.gasStart != null || params.benzinStart != null || params.gasNorm != null || params.benzinNorm != null) {
        firstFilled = false;
      }
    }
    // Norma kun bo'yicha o'zgarishi mumkin (844: solyarka 4 / 15.4)
    if (numCell(col.gasNorm) > 0 && !(d in normByDay.g)) normByDay.g[d] = numCell(col.gasNorm);
    if (numCell(col.benNorm) > 0 && !(d in normByDay.b)) normByDay.b[d] = numCell(col.benNorm);
    // «Спидометр кўриниши» — kun boshidagi ko'rsatkich; 1-qator = oy boshi
    if (params.odoStart == null && col.odo != null && col.odo >= 0 && n(row[col.odo]) > 0) {
      params.odoStart = n(row[col.odo]);
    }
    days[d] = day;
  }
  if (!Object.keys(days).length) return null;

  const liqMode = diesel ? 'dizel' : 'benzin';
  Object.keys(days).forEach(k => {
    const day = days[k];
    const gk = cleanFloat(day._gk);
    const bk = cleanFloat(day._bk);
    if (day._hasG || day._hasB) {
      day.km = cleanFloat(gk + bk);
      day.kmSrc = 'user';
      if (gk > 0 && bk > 0) {
        day.mode = 'aralash';
        day.gasKm = gk;
      } else if (bk > 0 || (day._hasB && !day._hasG)) {
        day.mode = liqMode;
        day.gasKm = 0;
      } else {
        day.mode = 'gaz';
        day.gasKm = day.km;
      }
    } else {
      if (n(day.gasIn) && n(day.benzinIn)) day.mode = 'aralash';
      else if (n(day.benzinIn)) day.mode = liqMode;
      else day.mode = 'gaz';
    }
    delete day._gk; delete day._bk; delete day._hasG; delete day._hasB;
  });

  // Kunlik norma o'zgarishlari → car.changes (1-kun qiymati = asosiy norma)
  const changes = [];
  [['g', 'gasNorm'], ['b', 'benzinNorm']].forEach(([key, field]) => {
    let cur = n(params[field]);
    Object.keys(normByDay[key]).map(Number).sort((a, b) => a - b).forEach(d => {
      const v = normByDay[key][d];
      if (Math.abs(v - cur) > 1e-9) {
        changes.push({ day: d, field, value: v, note: 'Excel: kunlik norma' });
        cur = v;
      }
    });
  });
  if (changes.length) params.normChanges = changes;

  const parsed = {
    days,
    params,
    meta: {
      monthYear: detectMonthYearFromAoa(aoa),
      plate: detectPlateFromAoa(aoa),
      sheetType: 'waybill',
      colMap: col
    }
  };
  parsed.meta.jami = waybillJamiCheck(parsed, jamiRow, col);
  return parsed;
}

/**
 * Excel «ЖАМИ» qatori bilan solishtirish: olingan gaz/benzin, km, sarf (km × norma),
 * oy oxiri qoldig'i va spidometr. Mos kelmasa — import oynasida ogohlantiriladi.
 */
function waybillJamiCheck(parsed, jamiRow, col) {
  if (!jamiRow) return null;
  const p = parsed.params || {};
  const normAt = (field, day) => {
    let v = n(p[field]);
    (p.normChanges || []).forEach(ch => { if (ch.field === field && ch.day <= day) v = n(ch.value); });
    return v;
  };
  const sys = { gasIn: 0, benzinIn: 0, gasKm: 0, benKm: 0, km: 0, gasUsed: 0, benUsed: 0 };
  Object.keys(parsed.days || {}).forEach(k => {
    const d = parsed.days[k];
    const km = n(d.km);
    const gKm = d.gasKm != null ? Math.min(km, n(d.gasKm)) : (d.mode === 'gaz' ? km : 0);
    sys.gasIn += n(d.gasIn);
    sys.benzinIn += n(d.benzinIn);
    sys.km += km;
    sys.gasKm += gKm;
    sys.benKm += km - gKm;
    sys.gasUsed += gKm * normAt('gasNorm', Number(k)) / 100;
    sys.benUsed += (km - gKm) * normAt('benzinNorm', Number(k)) / 100;
  });
  sys.gasEnd = n(p.gasStart) + sys.gasIn - sys.gasUsed;
  sys.benEnd = n(p.benzinStart) + sys.benzinIn - sys.benUsed;
  if (p.odoStart != null) sys.odoEnd = n(p.odoStart) + sys.km;

  const cell = (k) => {
    const c = col[k];
    if (c == null || c < 0) return null;
    return excelCellPresent(jamiRow[c]) && typeof jamiRow[c] === 'number' ? jamiRow[c] : null;
  };
  const fields = [
    ['gasIn', 'olingan gaz', cell('gasIn')],
    ['benzinIn', 'olingan benzin', cell('benzinIn')],
    ['gasKm', 'gaz km', cell('gasKm')],
    ['benKm', 'benzin km', cell('benKm')],
    ['gasUsed', 'gaz sarf', cell('gasUsed')],
    ['benUsed', 'benzin sarf', cell('benUsed')],
    ['gasEnd', 'gaz qoldiq', cell('gasBal')],
    ['benEnd', 'benzin qoldiq', cell('benBal')],
    ['odoEnd', 'spidometr', col.odo != null ? cell('odo') : null]
  ];
  const rows = [];
  const diffs = [];
  fields.forEach(([k, label, excel]) => {
    if (excel == null || sys[k] == null) return;
    const s = cleanFloat(sys[k]);
    const ok = Math.abs(s - excel) <= Math.max(0.01, Math.abs(excel) * 0.0001);
    rows.push({ k, label, excel, sys: s, ok });
    if (!ok) diffs.push({ k, label, excel, sys: s });
  });
  return { rows, diffs, ok: !diffs.length };
}

function parseKunlikAoa(aoa) {
  // Export layout: Kun, Km, Gaz km, Dizel/Benzin km, Spidometr, Rejim, Zapravka, Gaz m3, ...
  let start = 0;
  for (let i = 0; i < Math.min(5, (aoa || []).length); i++) {
    const h0 = cellStr(aoa[i] && aoa[i][0]).toLowerCase();
    const line = (aoa[i] || []).map(cellStr).join(' ').toLowerCase();
    if (h0 === 'kun' || h0 === 'кun' || /^(kun|день)\b/.test(h0) || (/zapravka|газ m|gaz m/.test(line) && /km|км/.test(line))) {
      start = i + 1;
      break;
    }
  }
  const days = {};
  for (let i = start; i < aoa.length; i++) {
    const row = aoa[i] || [];
    if (isJamiRow(row)) break;
    const d = n(row[0]);
    if (d < 1 || d > 31) continue;
    const modeRaw = cellStr(row[5]).toLowerCase();
    let mode;
    if (/gaz|газ/.test(modeRaw)) mode = 'gaz';
    else if (/dizel|дизел|дизель/.test(modeRaw)) mode = 'dizel';
    else if (/benzin|бензин/.test(modeRaw)) mode = 'benzin';
    else if (/aralash|аралаш|смеш/.test(modeRaw)) mode = 'aralash';
    const day = {
      km: excelCellPresent(row[1]) ? n(row[1]) : 0,
      gasKm: excelCellPresent(row[2]) ? n(row[2]) : undefined,
      odo: excelCellPresent(row[4]) ? n(row[4]) : 0,
      mode,
      station: cellStr(row[6]),
      gasIn: excelCellPresent(row[7]) ? n(row[7]) : 0,
      benzinIn: excelCellPresent(row[9]) ? n(row[9]) : 0,
      extra: excelCellPresent(row[15]) ? n(row[15]) : 0,
      note: cellStr(row[16])
    };
    if (excelCellPresent(row[1])) day.kmSrc = 'user';
    if (day.gasKm === undefined) delete day.gasKm;
    const any =
      excelCellPresent(row[1]) || excelCellPresent(row[2]) || excelCellPresent(row[4]) ||
      excelCellPresent(row[7]) || excelCellPresent(row[9]) || excelCellPresent(row[15]) ||
      day.station || day.note || mode;
    if (!any) continue;
    days[d] = day;
  }
  if (!Object.keys(days).length) return null;
  return { days, params: {}, meta: { sheetType: 'kunlik' } };
}

function resolveImportPlate(sheetName, parsed) {
  // Varaq nomi (205 бен) — eng ishonchli (Excelda NMA/HMA chalkashishi mumkin)
  const code = String(sheetName || '').match(/(\d{3})/);
  if (code) {
    const byCode = plateByCode(code[1]);
    if (byCode) return byCode;
  }
  const fromHeader = parsed.meta && parsed.meta.plate;
  if (fromHeader) {
    const compact = plateCompact(fromHeader);
    const hit = fleet().find(f => plateCompact(f.car) === compact);
    if (hit) return hit.car;
    const code2 = String(fromHeader).match(/(\d{3})/);
    if (code2) {
      const byCode = plateByCode(code2[1]);
      if (byCode) return byCode;
    }
    return canonicalPlate(fromHeader);
  }
  return '';
}

function parseExcelWorkbookAll(wb, fileName) {
  const cars = [];
  const checks = [];
  const skipped = [];
  let monthYear = detectMonthYearFromFilename(fileName);
  for (const name of wb.SheetNames) {
    if (SKIP_SHEET_RE.test(name)) continue;
    const aoa = sheetToAoa(wb.Sheets[name]);
    if (!aoa || !aoa.length) continue;
    let parsed = null;
    if (name === 'Kunlik') {
      parsed = parseKunlikAoa(aoa);
      if (parsed) {
        const plate = STATE.car || '';
        if (!plate) continue;
        parsed.meta = Object.assign({}, parsed.meta, { sheet: name, plate });
        cars.push({ plate, parsed });
        continue;
      }
    }
    const hintPlate = resolveImportPlate(name, { meta: { plate: detectPlateFromAoa(aoa) } }) || plateByCode(name);
    const carHint = hintPlate ? getCar(hintPlate) : {};
    // Avval kunlik putevoy (931/949...), keyin oylik hisobot. Kodli sheetni oylik deb o'qimaslik!
    const waybill = isWaybillSheet(aoa);
    // Mashina kodi yo'q, putevoy sarlavhasi yo'q varaq (Лист2 — karta tranzaksiyalari) mashina emas
    const carSheet = /\d{3}/.test(name);
    if (waybill) {
      parsed = parseWaybillAoa(aoa, carHint);
    } else if (isMonthlyFuelReport(aoa)) {
      parsed = parseMonthlyFuelReportAoa(aoa, name);
    }
    if (!parsed && carSheet) parsed = parseWaybillAoa(aoa, carHint);
    if (!parsed && !waybill && carSheet) parsed = parseMonthlyFuelReportAoa(aoa, name);
    if (!parsed) {
      if (aoa.length > 3) skipped.push(name);
      continue;
    }
    const plate = resolveImportPlate(name, parsed) || hintPlate;
    if (!plate) { skipped.push(name); continue; }
    if (!monthYear && parsed.meta.monthYear) monthYear = parsed.meta.monthYear;
    parsed.meta = Object.assign({}, parsed.meta, { sheet: name, plate });
    if (parsed.meta.sheetType === 'waybill') {
      checks.push({ plate: canonicalPlate(plate), sheet: name, jami: parsed.meta.jami || null });
    }
    const exists = cars.findIndex(c => plateCompact(c.plate) === plateCompact(plate));
    if (exists >= 0) {
      cars[exists].parsed = mergeImportParsed(cars[exists].parsed, parsed);
      cars[exists].plate = canonicalPlate(plate);
    } else {
      cars.push({ plate: canonicalPlate(plate), parsed });
    }
  }
  if (!cars.length) throw new Error('Excelda putevoy / oylik hisobot topilmadi (mashina varaqlarini tekshiring)');
  if (!monthYear) {
    for (const c of cars) {
      if (c.parsed.meta && c.parsed.meta.monthYear) {
        monthYear = c.parsed.meta.monthYear;
        break;
      }
    }
  }
  return { cars, monthYear, checks, skipped };
}

function fillOdoFromKm(car) {
  const dim = daysInMonth(STATE.month);
  let prev = n(car.odoStart);
  if (!prev) return false;
  for (let d = 1; d <= dim; d++) {
    const row = ensureDay(car, d);
    const km = n(row.km);
    if (km > 0) {
      prev = prev + km;
      row.odo = prev;
    }
  }
  return true;
}

function applyExcelImport(parsed, plate, replaceDays) {
  const car = getCar(plate);
  if (replaceDays) {
    car.days = {};
    car._replaceDays = true;
  }
  const p = parsed.params || {};
  forgetDispFrac(car, ['gasNorm', 'benzinNorm', 'gasStart', 'benzinStart', 'gasPrice', 'benzinPrice', 'odoStart']
    .filter(k => p[k] != null && p[k] !== ''));
  if (p.gasNorm != null && p.gasNorm !== '') car.gasNorm = n(p.gasNorm);
  if (p.benzinNorm != null && p.benzinNorm !== '') car.benzinNorm = n(p.benzinNorm);
  if (p.gasStart != null && p.gasStart !== '') car.gasStart = n(p.gasStart);
  if (p.benzinStart != null && p.benzinStart !== '') car.benzinStart = n(p.benzinStart);
  if (p.gasPrice != null && p.gasPrice !== '') car.gasPrice = n(p.gasPrice);
  if (p.benzinPrice != null && p.benzinPrice !== '') car.benzinPrice = n(p.benzinPrice);
  if (p.odoStart != null && p.odoStart !== '') car.odoStart = n(p.odoStart);
  lockStartFields(car, [
    p.gasStart != null && p.gasStart !== '' && 'gas',
    p.benzinStart != null && p.benzinStart !== '' && 'benzin',
    p.odoStart != null && p.odoStart !== '' && 'odo'
  ]);
  if (replaceDays || p.normChanges) {
    car.changes = (car.changes || []).filter(ch => !/^Excel/.test(String(ch.note || '')));
    (p.normChanges || []).forEach(ch => car.changes.push(Object.assign({}, ch)));
  }
  const hasGaz = n(p.gasStart) || n(p.gasNorm) || Object.values(parsed.days || {}).some(d => n(d.gasIn) || n(d.gasKm));
  const hasBen = n(p.benzinStart) || n(p.benzinNorm) || Object.values(parsed.days || {}).some(d => n(d.benzinIn));
  if (hasGaz && hasBen) car.fuelType = 'mixed';
  else if (hasBen && !hasGaz) car.fuelType = car.fuelType === 'dizel' ? 'dizel' : 'benzin';
  else if (hasGaz && !hasBen) car.fuelType = 'gaz';
  let nDays = 0;
  Object.keys(parsed.days || {}).forEach(k => {
    const d = Number(k);
    const src = parsed.days[k] || {};
    const row = ensureDay(car, d);
    let touched = false;
    // 0 ham yoziladi — Exceldagi nol tizimda ham nol bo'lsin
    if (src.km != null && src.km !== '') {
      row.km = n(src.km);
      row.kmSrc = src.kmSrc || 'user';
      touched = true;
    }
    if (src.gasKm != null && src.gasKm !== '') {
      row.gasKm = n(src.gasKm);
      touched = true;
    }
    if (src.odo != null && src.odo !== '') {
      row.odo = n(src.odo);
      touched = true;
    }
    if (src.mode) {
      row.mode = src.mode;
      touched = true;
    }
    if (src.station != null && String(src.station).trim() !== '') {
      row.station = String(src.station).trim();
      STATE.meta.stations = STATE.meta.stations || [];
      if (!STATE.meta.stations.includes(row.station)) STATE.meta.stations.push(row.station);
      touched = true;
    }
    if (src.gasIn != null && src.gasIn !== '') {
      row.gasIn = sanitizeDailyFill(src.gasIn, 'gaz');
      touched = true;
    }
    if (src.benzinIn != null && src.benzinIn !== '') {
      row.benzinIn = sanitizeDailyFill(
        src.benzinIn,
        (car.fuelType === 'dizel' || car.fuelType === 'dizel_gaz') ? 'dizel' : 'benzin'
      );
      touched = true;
    }
    if (src.gasPrice != null && src.gasPrice !== '') {
      row.gasPrice = n(src.gasPrice);
      touched = true;
    }
    if (src.benzinPrice != null && src.benzinPrice !== '') {
      row.benzinPrice = n(src.benzinPrice);
      touched = true;
    }
    if (src.extra != null && src.extra !== '') {
      row.extra = n(src.extra);
      touched = true;
    }
    if (src.note != null && String(src.note).trim() !== '') {
      row.note = String(src.note).trim();
      touched = true;
    }
    if (src.extraWhy != null && String(src.extraWhy).trim() !== '') {
      row.extraWhy = String(src.extraWhy).trim();
      touched = true;
    }
    if (touched) nDays += 1;
  });
  syncParamsToMeta(plate, car);
  syncDayPricesFromCar(car);
  return nDays;
}

function importMonthLabel(my) {
  if (!my) return '—';
  return (UZ_M_LOW[my.month - 1] || '') + ' ' + my.year;
}

function importPreviewText(pack) {
  const nCars = pack.cars.length;
  const nDays = pack.cars.reduce((s, c) => s + Object.keys(c.parsed.days).length, 0);
  const types = {};
  let sumKm = 0, sumGas = 0, sumBen = 0;
  pack.cars.forEach(c => {
    const t = (c.parsed.meta && c.parsed.meta.sheetType) || 'waybill';
    types[t] = (types[t] || 0) + 1;
    const tot = Object.values(c.parsed.days || {}).reduce((a, d) => {
      a.km += n(d.km); a.gas += n(d.gasIn); a.ben += n(d.benzinIn);
      return a;
    }, { km: 0, gas: 0, ben: 0 });
    sumKm += tot.km; sumGas += tot.gas; sumBen += tot.ben;
  });
  const typeBit = types.monthly
    ? ('oylik hisobot' + (types.waybill ? ' + putevoy' : ''))
    : 'putevoy / kunlik';
  const bits = [
    nCars + ' mashina',
    nDays + ' kun yozuvi',
    typeBit,
    'oy: ' + importMonthLabel(pack.monthYear),
    'jami km: ' + fmtNum(sumKm)
  ];
  if (sumGas) bits.push('gaz: ' + fmtNum(sumGas) + ' m³');
  if (sumBen) bits.push('benzin: ' + fmtNum(sumBen) + ' l');
  // Himoya: bitta mashinaga oyiga 3000+ m³ — eski xato import belgisi
  const bad = pack.cars.filter(c => {
    const g = Object.values(c.parsed.days || {}).reduce((s, d) => s + n(d.gasIn), 0);
    return g > 3000;
  });
  if (bad.length) {
    bits.push('DIQQAT: ' + bad.length + ' mashinada gaz juda katta — faylni tekshiring');
  }
  const codes = pack.cars.map(c => plateCode(c.plate)).filter(Boolean).slice(0, 12);
  if (codes.length) bits.push('kodlar: ' + codes.join(', ') + (pack.cars.length > 12 ? '…' : ''));
  const check = importCheckText(pack);
  return bits.join(' · ') + (check ? '\n\n' + check : '');
}

function importCheckBad(pack) {
  return (pack.checks || []).filter(c => c.jami && c.jami.rows.length && !c.jami.ok);
}

/** Har varaq ЖАМИ qatori bilan solishtirish natijasi (oynada ko'rsatish uchun) */
function importCheckText(pack) {
  const checks = (pack.checks || []).filter(c => c.jami && c.jami.rows.length);
  const lines = [];
  if (checks.length) {
    const bad = importCheckBad(pack);
    lines.push('Excel «ЖАМИ» bilan tekshiruv: ' + (checks.length - bad.length) + '/' + checks.length + ' varaq mos' + (bad.length ? '' : ' ✓'));
    if (bad.length) {
      lines.push('Farq bo\'lsa — Excel formulasini ham tekshiring (SUM oralig\'i, bo\'sh norma katagi). Tizim har kun qatoridan hisoblaydi.');
    }
    bad.forEach(c => {
      lines.push('⚠ ' + (plateCode(c.plate) || c.plate) + ' (varaq «' + c.sheet + '»): ' +
        c.jami.diffs.map(d => d.label + ' — Excel ' + fmtNum(d.excel) + ', tizim ' + fmtNum(d.sys)).join('; '));
    });
  }
  const noJami = (pack.checks || []).filter(c => !c.jami).map(c => c.sheet);
  if (noJami.length) lines.push('ЖАМИ qatori topilmadi (tekshirilmadi): ' + noJami.join(', '));
  if (pack.skipped && pack.skipped.length) {
    lines.push('Mashina varag\'i emas — o\'tkazib yuborildi: ' + pack.skipped.join(', '));
  }
  return lines.join('\n');
}

function fillImportMonthSelect() {
  const sel = document.getElementById('import-month');
  if (!sel || sel.options.length) return;
  UZ_M_LOW.forEach((m, i) => {
    const o = document.createElement('option');
    o.value = String(i + 1);
    o.textContent = m;
    sel.appendChild(o);
  });
}

function openImportModal() {
  if (typeof XLSX === 'undefined') { toast('Excel kutubxonasi yuklanmadi'); return; }
  fillImportMonthSelect();
  const modal = document.getElementById('modal-excel-import');
  const [y, m] = (STATE.month || todayYmd().slice(0, 7)).split('-').map(Number);
  document.getElementById('import-month').value = String(m);
  document.getElementById('import-year').value = String(y);
  IMPORT.file = null;
  IMPORT.pack = null;
  const fileIn = document.getElementById('import-excel-file');
  if (fileIn) fileIn.value = '';
  const lbl = document.getElementById('import-file-label');
  const txt = document.getElementById('import-file-text');
  if (lbl) lbl.classList.remove('has');
  if (txt) txt.textContent = 'Excel faylni tanlang (.xlsx)';
  const prev = document.getElementById('import-preview');
  if (prev) { prev.style.display = 'none'; prev.textContent = ''; }
  if (modal) modal.classList.add('open');
}

function closeImportModal() {
  const modal = document.getElementById('modal-excel-import');
  if (modal) modal.classList.remove('open');
}

function closeConfirmModal() {
  const modal = document.getElementById('modal-excel-confirm');
  if (modal) modal.classList.remove('open');
}

function closeResultModal() {
  const modal = document.getElementById('modal-excel-result');
  if (modal) modal.classList.remove('open');
}

function showConfirmModal(text) {
  return new Promise(resolve => {
    const modal = document.getElementById('modal-excel-confirm');
    const p = document.getElementById('import-confirm-text');
    if (p) p.textContent = text;
    const yes = document.getElementById('import-confirm-yes');
    const no = document.getElementById('import-confirm-no');
    const done = ok => {
      closeConfirmModal();
      yes.onclick = null;
      no.onclick = null;
      resolve(ok);
    };
    yes.onclick = () => done(true);
    no.onclick = () => done(false);
    if (modal) modal.classList.add('open');
  });
}

function showResultModal(text) {
  const modal = document.getElementById('modal-excel-result');
  const p = document.getElementById('import-result-text');
  if (p) p.textContent = text;
  if (modal) modal.classList.add('open');
}

async function previewImportFile(file) {
  if (!file) return;
  IMPORT.file = file;
  const data = await file.arrayBuffer();
  const wb = XLSX.read(data, { type: 'array' });
  IMPORT.pack = parseExcelWorkbookAll(wb, file.name);
  if (IMPORT.pack.monthYear) {
    document.getElementById('import-month').value = String(IMPORT.pack.monthYear.month);
    document.getElementById('import-year').value = String(IMPORT.pack.monthYear.year);
  }
  const prev = document.getElementById('import-preview');
  const txt = document.getElementById('import-file-text');
  const lbl = document.getElementById('import-file-label');
  if (txt) txt.textContent = file.name;
  if (lbl) lbl.classList.add('has');
  if (prev) {
    prev.style.display = 'block';
    prev.textContent = importPreviewText(IMPORT.pack);
  }
}

async function runExcelImportPack(pack) {
  let mon = Number(document.getElementById('import-month').value);
  let year = Number(document.getElementById('import-year').value);
  if (!(mon >= 1 && mon <= 12) && pack.monthYear) mon = pack.monthYear.month;
  if (!(year >= 2020 && year <= 2035) && pack.monthYear) year = pack.monthYear.year;
  if (!(mon >= 1 && mon <= 12) || !(year >= 2020 && year <= 2035)) throw new Error('Oy yoki yil noto\'g\'ri tanlangan');
  const ym = year + '-' + String(mon).padStart(2, '0');
  flushFormToState();
  if (STATE.month !== ym) await changeMonth(ym);
  let filled = 0;
  const missingOdo = [];
  const [y, m] = ym.split('-');
  const odoLabel = '01.' + String(m).padStart(2, '0');
  pack.cars.forEach(item => {
    const plate = canonicalPlate(item.plate);
    applyExcelImport(item.parsed, plate, true);
    const car = getCar(plate);
    const okOdo = fillOdoFromKm(car);
    if (!okOdo) missingOdo.push(plateCode(plate) || plate);
    filled += 1;
  });
  if (pack.cars[0] && pack.cars[0].plate) STATE.car = canonicalPlate(pack.cars[0].plate);
  markDirty();
  writeParams();
  await renderAll();
  // Excel import faqat oy ma'lumotini yozadi — meta/hujjatni "yo'lakdan" o'zgartirmaydi
  await saveMonth();
  renderCarryWarn();
  let msg = '✓ Fayl yuklandi — ' + filled + ' mashina to\'ldirildi.';
  const monthly = pack.cars.some(c => c.parsed.meta && c.parsed.meta.sheetType === 'monthly');
  if (monthly) {
    msg += '\nOylik hisobot: km va zapravka 1-kunga yozildi (oy jami). Mashina chipidan tanlab 1-kunni ko\'ring.';
  } else {
    msg += '\nSpidometr kunlik km bo\'yicha hisoblandi.';
  }
  if (missingOdo.length) {
    msg += '\n\n⚠ Spidometr (' + odoLabel + ') yo\'q ' + missingOdo.length + ' mashina: ' +
      missingOdo.join(', ') +
      '.\n' + odoLabel + ' ko\'rsatkichini bergach avtomatik hisoblanadi.';
  }
  const check = importCheckText(pack);
  if (check) msg += '\n\n' + check;
  return { filled, missingOdo, msg };
}

async function applyExcelImportModal() {
  if (!IMPORT.pack || !IMPORT.pack.cars.length) { toast('Avval Excel fayl tanlang'); return; }
  const sumGas = IMPORT.pack.cars.reduce((s, c) => {
    return s + Object.values(c.parsed.days || {}).reduce((a, d) => a + n(d.gasIn), 0);
  }, 0);
  const perCar = sumGas / Math.max(1, IMPORT.pack.cars.length);
  if (perCar > 3000 || sumGas > 50000) {
    toast('Gaz miqdori juda katta — Excel noto\'g\'ri o\'qilgandek. Yangilang va qayta tanlang.');
    return;
  }
  const mon = Number(document.getElementById('import-month').value);
  const year = document.getElementById('import-year').value;
  const label = (UZ_M_LOW[mon - 1] || '') + ' ' + year;
  const bad = importCheckBad(IMPORT.pack);
  const ok = await showConfirmModal(
    (bad.length ? '⚠ DIQQAT: ' + bad.length + ' varaqda Excel «ЖАМИ» bilan farq bor — pastda ko\'ring.\n\n' : '') +
    'Excel fayldan aniqlandi: «' + label + '».\n' +
    importPreviewText(IMPORT.pack) + '\n\n' +
    'Shu oy to\'ldiriladi (mavjud ma\'lumot almashtiriladi). Davom etamizmi?'
  );
  if (!ok) return;
  closeImportModal();
  const result = await runExcelImportPack(IMPORT.pack);
  IMPORT.file = null;
  IMPORT.pack = null;
  showResultModal(result.msg);
}

let FUEL_PDF_FONTS = null;
let FUEL_PDF_FONT = 'helvetica';

function abToB64(buf) {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

async function loadFuelPdfFonts() {
  if (FUEL_PDF_FONTS) return FUEL_PDF_FONTS;
  const pairs = [
    ['fonts/NotoSans-Regular.ttf', 'fonts/NotoSans-Bold.ttf'],
    [
      'https://cdn.jsdelivr.net/gh/googlefonts/noto-fonts@main/hinted/ttf/NotoSans/NotoSans-Regular.ttf',
      'https://cdn.jsdelivr.net/gh/googlefonts/noto-fonts@main/hinted/ttf/NotoSans/NotoSans-Bold.ttf'
    ]
  ];
  for (const [regUrl, boldUrl] of pairs) {
    try {
      const [reg, bold] = await Promise.all([
        fetch(regUrl).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }),
        fetch(boldUrl).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      ]);
      FUEL_PDF_FONTS = { regular: abToB64(reg), bold: abToB64(bold) };
      return FUEL_PDF_FONTS;
    } catch (e) {}
  }
  return null;
}

function applyFuelPdfFont(doc, fonts) {
  if (!fonts) {
    FUEL_PDF_FONT = 'helvetica';
    doc.setFont('helvetica', 'normal');
    return;
  }
  doc.addFileToVFS('NotoSans-Regular.ttf', fonts.regular);
  doc.addFont('NotoSans-Regular.ttf', 'NotoSans', 'normal');
  doc.addFileToVFS('NotoSans-Bold.ttf', fonts.bold);
  doc.addFont('NotoSans-Bold.ttf', 'NotoSans', 'bold');
  doc.setFont('NotoSans', 'normal');
  FUEL_PDF_FONT = 'NotoSans';
}

function fuelPdfF(doc, style) {
  doc.setFont(FUEL_PDF_FONT, style || 'normal');
}

function fuelPdfHeader(doc, w, line2, kicker) {
  doc.setFillColor(12, 16, 22);
  doc.rect(0, 0, w, 24, 'F');
  doc.setFillColor(201, 162, 39);
  doc.rect(0, 24, w, 1.5, 'F');
  doc.setTextColor(244, 244, 242);
  fuelPdfF(doc, 'bold');
  doc.setFontSize(10);
  doc.text('VAKSINA MED  ·  BOSHQARUV', 12, 10);
  fuelPdfF(doc, 'normal');
  doc.setFontSize(8);
  doc.setTextColor(201, 162, 39);
  doc.text(kicker || 'YOQILG\'I HISOBOTI', 12, 16);
  if (line2) {
    doc.setTextColor(180, 186, 194);
    doc.text(String(line2), w - 12, 16, { align: 'right' });
  }
}

function fuelPdfFooter(doc, w, h, label) {
  const n = doc.internal.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    doc.setFillColor(243, 244, 246);
    doc.rect(0, h - 10, w, 10, 'F');
    fuelPdfF(doc, 'normal');
    doc.setFontSize(7);
    doc.setTextColor(92, 101, 115);
    doc.text('VaksinaMed  ·  ichki hisobot  ·  ' + label, 12, h - 4);
    doc.text(i + ' / ' + n, w - 12, h - 4, { align: 'right' });
  }
}

function fuelPdfKpis(doc, y, boxes, w) {
  const gap = 4;
  const n = boxes.length;
  const boxW = (w - 24 - gap * (n - 1)) / n;
  boxes.forEach((b, i) => {
    const x = 12 + i * (boxW + gap);
    doc.setFillColor(243, 244, 246);
    doc.setDrawColor(183, 190, 200);
    doc.rect(x, y, boxW, 18, 'FD');
    doc.setFillColor(201, 162, 39);
    doc.rect(x, y, boxW, 1.1, 'F');
    fuelPdfF(doc, 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(92, 101, 115);
    doc.text(b[0], x + 3, y + 7);
    doc.setFontSize(11);
    doc.setTextColor(18, 21, 28);
    doc.text(String(b[1]), x + 3, y + 14);
  });
  return y + 24;
}

function fuelPdfTable(doc, w, opts) {
  const merged = Object.assign({
    theme: 'plain',
    styles: {
      font: FUEL_PDF_FONT,
      fontSize: 7,
      textColor: [18, 21, 28],
      cellPadding: 1.6,
      overflow: 'linebreak',
      lineColor: [220, 224, 230],
      lineWidth: 0.1
    },
    headStyles: {
      fillColor: [12, 16, 22],
      textColor: [244, 244, 242],
      fontStyle: 'bold',
      fontSize: 6.5,
      font: FUEL_PDF_FONT,
      cellPadding: 1.8
    },
    alternateRowStyles: { fillColor: [247, 248, 250] },
    margin: { left: 12, right: 12, top: 30, bottom: 14 },
    tableWidth: w - 24,
    didDrawPage: function () { fuelPdfHeader(doc, w, opts.pageLabel); }
  }, opts);
  if (typeof doc.autoTable === 'function') {
    doc.autoTable(merged);
    return doc.lastAutoTable.finalY;
  }
  return opts.startY || 40;
}

function monthReportData() {
  const rows = reportFleet().map((f, i) => {
    const t = totals(calcCar(getCar(f.car)));
    return Object.assign({ n: i + 1, plate: f.car, name: f.name, short: f.short, brand: f.brand }, t);
  });
  const sum = rows.reduce((a, r) => {
    a.km += r.km || 0; a.gasKm += r.gasKm || 0; a.liqKm += r.liqKm || 0;
    a.gasIn += r.gasIn || 0; a.benzinIn += r.benzinIn || 0;
    a.gasSum += r.gasSum || 0; a.benzinSum += r.benzinSum || 0; a.extra += r.extra || 0; a.cost += r.cost || 0;
    a.gasUsed += r.gasUsed || 0; a.benUsed += r.benUsed || 0;
    return a;
  }, { km: 0, gasKm: 0, liqKm: 0, gasIn: 0, benzinIn: 0, gasSum: 0, benzinSum: 0, extra: 0, cost: 0, gasUsed: 0, benUsed: 0 });
  return { rows, sum };
}

async function downloadFuelPdf(kind) {
  const JsPDF = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
  if (!JsPDF) throw new Error('PDF moduli yuklanmadi. Sahifani yangilang (Ctrl+F5).');
  toast('PDF tayyorlanmoqda...');
  const fonts = await loadFuelPdfFonts();
  const firm = (STATE.meta && STATE.meta.firm) || {};
  const firmName = firm.name || 'VAKSINA HEALTHCARE MChJ';
  const titleM = monthLow(STATE.month);
  const y = STATE.month.slice(0, 4);
  const pageLabel = titleM + ' ' + y;
  const landscape = kind === 'month' || kind === 'dayrep' || kind === 'official' || kind === 'gasact';
  const doc = new JsPDF({ unit: 'mm', format: 'a4', orientation: landscape ? 'landscape' : 'portrait' });
  applyFuelPdfFont(doc, fonts);
  const w = landscape ? 297 : 210;
  const h = landscape ? 210 : 297;

  fuelPdfHeader(doc, w, pageLabel);
  let startY = 32;
  fuelPdfF(doc, 'bold');
  doc.setFontSize(16);
  doc.setTextColor(18, 21, 28);

  if (kind === 'month') {
    const { rows, sum } = monthReportData();
    doc.text('Oylik jamlanma', 12, startY);
    fuelPdfF(doc, 'normal');
    doc.setFontSize(10);
    doc.setTextColor(42, 48, 58);
    doc.text(pageLabel.toUpperCase() + '  ·  ' + firmName, 12, startY + 7);
    startY = fuelPdfKpis(doc, startY + 12, [
      ['MASHINA', String(rows.length)],
      ['JAMI KM', fmt(sum.km, 2)],
      ['GAZ KM', fmt(sum.gasKm, 2)],
      ['DIZEL/BENZIN KM', fmt(sum.liqKm, 2)],
      ['JAMI XARAJAT', money(sum.cost)]
    ], w);
    const body = rows.map(r => [
      r.n,
      plateDisp(r.plate),
      r.name,
      fmt(r.km, 2),
      fmt(r.gasKm, 2),
      fmt(r.liqKm, 2),
      fmt(r.gasIn, 3),
      money(r.gasSum),
      fmt(r.benzinIn, 3),
      money(r.benzinSum),
      money(r.extra),
      money(r.cost),
      fmt(r.gasR, 3),
      fmt(r.benR, 3)
    ]);
    body.push([
      { content: 'JAMI (barcha)', colSpan: 3, styles: { fontStyle: 'bold' } },
      fmt(sum.km, 2), fmt(sum.gasKm, 2), fmt(sum.liqKm, 2),
      fmt(sum.gasIn, 2), money(sum.gasSum),
      fmt(sum.benzinIn, 2), money(sum.benzinSum), money(sum.extra), money(sum.cost), '', ''
    ]);
    fuelPdfTable(doc, w, {
      pageLabel,
      startY,
      head: [['№', 'Mashina', 'Haydovchi', 'Probeg', 'Gaz km', 'Dizel/Benzin km', 'Olingan gaz (m³)', 'Gaz summa', 'Olingan benzin (l)', 'Benzin summa', "Qo'shimcha", 'Umumiy xarajat', 'Gaz qoldiq', 'Benzin qoldiq']],
      body,
      columnStyles: {
        0: { cellWidth: 10, halign: 'center' },
        1: { cellWidth: 22 },
        2: { cellWidth: 30 },
        3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' },
        6: { halign: 'right' }, 7: { halign: 'right' }, 8: { halign: 'right' },
        9: { halign: 'right' }, 10: { halign: 'right' },
        11: { halign: 'right', fontStyle: 'bold' },
        12: { halign: 'right' }, 13: { halign: 'right' }
      },
      didParseCell: (data) => {
        if (data.section !== 'body' || data.row.index >= rows.length) return;
        if (data.column.index === 12 && n(rows[data.row.index].gasR) < 0) data.cell.styles.textColor = [155, 28, 28];
        if (data.column.index === 13 && n(rows[data.row.index].benR) < 0) data.cell.styles.textColor = [155, 28, 28];
      }
    });
    const fy = (doc.lastAutoTable && doc.lastAutoTable.finalY) || startY + 20;
    fuelPdfF(doc, 'normal');
    doc.setFontSize(8);
    doc.setTextColor(92, 101, 115);
    doc.text('Mexanik: ' + (firm.mechanic || '_______________') + '          Hisobchi: _______________          Direktor: ' + (firm.director || '_______________'), 12, Math.min(fy + 12, h - 16));

    // Kunma-kun: har mashina alohida sahifa
    rows.forEach((sumRow, idx) => {
      const car = getCar(sumRow.plate);
      const info = reportFleet().find(f => f.car === sumRow.plate) || { name: sumRow.name, car: sumRow.plate };
      const dayRows = calcCar(car);
      doc.addPage();
      fuelPdfHeader(doc, w, pageLabel);
      let yPos = 32;
      fuelPdfF(doc, 'bold');
      doc.setFontSize(13);
      doc.setTextColor(18, 21, 28);
      doc.text('Kunma-kun — ' + plateDisp(sumRow.plate), 12, yPos);
      fuelPdfF(doc, 'normal');
      doc.setFontSize(9);
      doc.setTextColor(42, 48, 58);
      doc.text((info.name || sumRow.name || '') + '  ·  ' + pageLabel + '  ·  ' + (idx + 1) + '/' + rows.length, 12, yPos + 6);
      yPos = fuelPdfKpis(doc, yPos + 11, [
        ['KM', fmt(sumRow.km, 2)],
        ['GAZ KM', fmt(sumRow.gasKm, 2)],
        ['DIZEL/BENZIN', fmt(sumRow.liqKm, 2)],
        ['XARAJAT', money(sumRow.cost)],
        ['GAZ QOLDIQ', fmt(sumRow.gasR, 3)]
      ], w);
      const dayBody = dayRows.map(r => [
        r.d,
        driverOnDay(info, car, r.d),
        r.km ? fmt(r.km, 2) : '',
        r.gasKm ? fmt(r.gasKm, 2) : '',
        r.liqKm ? fmt(r.liqKm, 2) : '',
        modeLabel(r.mode) || '',
        r.station || '',
        r.gasIn ? fmt(r.gasIn, 3) : '',
        r.gasIn ? money(r.gasSum) : '',
        r.benzinIn ? fmt(r.benzinIn, 3) : '',
        r.benzinIn ? money(r.benzinSum) : '',
        r.extra ? money(r.extra) : '',
        r.gasUsed ? fmt(r.gasUsed, 3) : '',
        r.benUsed ? fmt(r.benUsed, 3) : '',
        fmt(r.gasR, 3),
        fmt(r.benR, 3)
      ]);
      // Har mashina oxirida alohida JAMI (faqat shu mashina)
      dayBody.push([
        { content: 'JAMI', colSpan: 2, styles: { fontStyle: 'bold', fillColor: [232, 236, 242] } },
        { content: fmt(sumRow.km, 2), styles: { fontStyle: 'bold', fillColor: [232, 236, 242], halign: 'right' } },
        { content: fmt(sumRow.gasKm, 2), styles: { fontStyle: 'bold', fillColor: [232, 236, 242], halign: 'right' } },
        { content: fmt(sumRow.liqKm, 2), styles: { fontStyle: 'bold', fillColor: [232, 236, 242], halign: 'right' } },
        { content: '', styles: { fillColor: [232, 236, 242] } },
        { content: '', styles: { fillColor: [232, 236, 242] } },
        { content: fmt(sumRow.gasIn, 3), styles: { fontStyle: 'bold', fillColor: [232, 236, 242], halign: 'right' } },
        { content: money(sumRow.gasSum), styles: { fontStyle: 'bold', fillColor: [232, 236, 242], halign: 'right' } },
        { content: fmt(sumRow.benzinIn, 3), styles: { fontStyle: 'bold', fillColor: [232, 236, 242], halign: 'right' } },
        { content: money(sumRow.benzinSum), styles: { fontStyle: 'bold', fillColor: [232, 236, 242], halign: 'right' } },
        { content: money(sumRow.extra), styles: { fontStyle: 'bold', fillColor: [232, 236, 242], halign: 'right' } },
        { content: fmt(sumRow.gasUsed, 3), styles: { fontStyle: 'bold', fillColor: [232, 236, 242], halign: 'right' } },
        { content: fmt(sumRow.benUsed, 3), styles: { fontStyle: 'bold', fillColor: [232, 236, 242], halign: 'right' } },
        { content: fmt(sumRow.gasR, 3), styles: { fontStyle: 'bold', fillColor: [232, 236, 242], halign: 'right', textColor: n(sumRow.gasR) < 0 ? [155, 28, 28] : [18, 21, 28] } },
        { content: fmt(sumRow.benR, 3), styles: { fontStyle: 'bold', fillColor: [232, 236, 242], halign: 'right', textColor: n(sumRow.benR) < 0 ? [155, 28, 28] : [18, 21, 28] } }
      ]);
      fuelPdfTable(doc, w, {
        pageLabel,
        startY: yPos,
        styles: {
          font: FUEL_PDF_FONT,
          fontSize: 6.5,
          textColor: [18, 21, 28],
          cellPadding: 1.2,
          overflow: 'linebreak',
          lineColor: [220, 224, 230],
          lineWidth: 0.1
        },
        headStyles: {
          fillColor: [12, 16, 22],
          textColor: [244, 244, 242],
          fontStyle: 'bold',
          fontSize: 6,
          font: FUEL_PDF_FONT,
          cellPadding: 1.3
        },
        head: [['Kun', 'Haydovchi', 'Km', 'Gaz km', 'D/B km', 'Nimada', 'Zapravka', 'Gaz m³', 'Gaz sum', 'Benzin l', 'Ben. sum', "Qo'sh.", 'Sarf gaz', 'Sarf ben.', 'Gaz qoldiq', 'Ben. qoldiq']],
        body: dayBody,
        columnStyles: {
          0: { cellWidth: 10, halign: 'center' },
          1: { cellWidth: 28 },
          2: {halign: 'right' }, 3: {halign: 'right' }, 4: {halign: 'right' },
          7: {halign: 'right' }, 8: {halign: 'right' }, 9: {halign: 'right' },
          10: {halign: 'right' }, 11: {halign: 'right' }, 12: {halign: 'right' },
          13: {halign: 'right' }, 14: {halign: 'right' }, 15: {halign: 'right' }
        },
        didParseCell: (data) => {
          if (data.section !== 'body') return;
          if (data.row.index >= dayRows.length) return; // JAMI qatori
          const r = dayRows[data.row.index];
          if (!r) return;
          if (data.column.index === 14 && n(r.gasR) < 0) data.cell.styles.textColor = [155, 28, 28];
          if (data.column.index === 15 && n(r.benR) < 0) data.cell.styles.textColor = [155, 28, 28];
        }
      });
    });

    fuelPdfFooter(doc, w, h, pageLabel);
    doc.save('oylik-hisobot-' + STATE.month + '.pdf');
    toast('Oylik PDF: jami + kunma-kun yuklandi');
    return;
  }

  if (kind === 'dayrep') {
    const dim = daysInMonth(STATE.month);
    const day = Math.min(Math.max(1, n(STATE.dayRep) || 1), dim);
    const rows = reportFleet().map((f, i) => {
      const car = getCar(f.car);
      const r = calcCar(car)[day - 1] || {};
      return Object.assign({ n: i + 1, plate: f.car, name: driverOnDay(f, car, day) }, r);
    });
    const sum = totals(rows);
    doc.text('Kun hisoboti', 12, startY);
    fuelPdfF(doc, 'normal');
    doc.setFontSize(10);
    doc.text(day + '-' + titleM + ' ' + y + '  ·  ' + firmName, 12, startY + 7);
    startY = fuelPdfKpis(doc, startY + 12, [
      ['MASHINA', String(rows.length)],
      ['KM', fmt(sum.km, 2)],
      ['GAZ KM', fmt(sum.gasKm, 2)],
      ['DIZEL/BENZIN KM', fmt(sum.liqKm, 2)],
      ['XARAJAT', money(sum.gasSum + sum.benzinSum + sum.extra)]
    ], w);
    fuelPdfTable(doc, w, {
      pageLabel,
      startY,
      head: [['№', 'Mashina', 'Haydovchi', 'Km', 'Gaz km', 'Dizel/Benzin km', 'Nimada', 'Zapravka', 'Gaz m³', 'Gaz summa', 'Benzin l', 'Benzin summa', 'Sarf gaz', 'Sarf benzin', "Qo'shimcha", 'Izoh']],
      body: rows.map(r => [
        r.n, plateDisp(r.plate), r.name,
        r.km ? fmt(r.km, 2) : '', r.gasKm ? fmt(r.gasKm, 2) : '', r.liqKm ? fmt(r.liqKm, 2) : '',
        r.mode || '', r.station || '',
        r.gasIn ? fmt(r.gasIn, 3) : '', r.gasIn ? money(r.gasSum) : '',
        r.benzinIn ? fmt(r.benzinIn, 3) : '', r.benzinIn ? money(r.benzinSum) : '',
        r.gasUsed ? fmt(r.gasUsed, 3) : '', r.benUsed ? fmt(r.benUsed, 3) : '',
        r.extra ? money(r.extra) : '', r.note || r.extraWhy || ''
      ]).concat([[
        { content: 'JAMI', colSpan: 3, styles: { fontStyle: 'bold' } },
        fmt(sum.km, 2), fmt(sum.gasKm, 2), fmt(sum.liqKm, 2), '', '',
        fmt(sum.gasIn, 2), money(sum.gasSum), fmt(sum.benzinIn, 2), money(sum.benzinSum),
        fmt(sum.gasUsed, 2), fmt(sum.benUsed, 2), money(sum.extra), ''
      ]])
    });
    fuelPdfFooter(doc, w, h, day + '.' + STATE.month.slice(5) + '.' + y);
    doc.save('kun-hisobot-' + STATE.month + '-' + String(day).padStart(2, '0') + '.pdf');
    toast('Kun hisoboti PDF yuklab olindi');
    return;
  }

  if (kind === 'official') {
    const list = reportFleet().map(f => {
      const car = getCar(f.car);
      const t = totals(calcCar(car));
      return { f, car, t };
    }).filter(x => x.t.km || x.t.gasIn || x.t.benzinIn || x.t.gasUsed || x.t.benUsed);
    doc.text('Rasmiy oylik hisobot', 12, startY);
    fuelPdfF(doc, 'normal');
    doc.setFontSize(9);
    doc.text(firmName + '  ·  ' + pageLabel, 12, startY + 7);
    doc.text('Bosh direktor: ' + (firm.director || '_______________'), w - 12, startY + 7, { align: 'right' });
    const body = [];
    list.forEach((x, i) => {
      body.push([i + 1, x.f.brand || '—', plateDisp(x.f.car), x.f.name, 'GAZ (m³)',
        fmt(x.car.gasNorm, 2), fmt(x.car.gasStart, 3), fmt(x.t.gasIn, 3), money(x.t.gasSum),
        fmt(x.t.km, 2), fmt(x.t.gasUsed, 3), fmt(x.t.gasR, 3), money(x.t.cost)]);
      body.push(['', '', '', '', liquidFuelLabel(x.car.fuelType),
        fmt(x.car.benzinNorm, 2), fmt(x.car.benzinStart, 3), fmt(x.t.benzinIn, 3), money(x.t.benzinSum),
        '', fmt(x.t.benUsed, 3), fmt(x.t.benR, 3), '']);
    });
    fuelPdfTable(doc, w, {
      pageLabel,
      startY: startY + 12,
      head: [['№', 'Marka', 'Gos №', 'Haydovchi', "Yoqilg'i", 'Norma', 'Qoldiq boshi', 'Olingan', 'Qiymati', 'Probeg', 'Sarf', 'Qoldiq oxiri', 'Pul sarfi']],
      body
    });
    fuelPdfFooter(doc, w, h, pageLabel);
    doc.save('rasmiy-hisobot-' + STATE.month + '.pdf');
    toast('Rasmiy hisobot PDF yuklab olindi');
    return;
  }

  if (kind === 'gasact') {
    const [yy, mo] = STATE.month.split('-').map(Number);
    const next = new Date(yy, mo, 1);
    const nextStr = String(next.getDate()).padStart(2, '0') + '.' + String(next.getMonth() + 1).padStart(2, '0') + '.' + next.getFullYear();
    const startStr = '01.' + String(mo).padStart(2, '0') + '.' + yy;
    const lastDay = daysInMonth(STATE.month);
    const rows = reportFleet().map((f, i) => {
      const car = getCar(f.car);
      const t = totals(calcCar(car));
      return { n: i + 1, f, car, t };
    });
    const sum = rows.reduce((a, r) => {
      a.start += n(r.car.gasStart); a.in += r.t.gasIn; a.km += r.t.gasKm; a.used += r.t.gasUsed; a.end += r.t.gasR;
      return a;
    }, { start: 0, in: 0, km: 0, used: 0, end: 0 });
    doc.text('Gaz dalolatnomasi', 12, startY);
    fuelPdfF(doc, 'normal');
    doc.setFontSize(10);
    doc.text(pageLabel + '  ·  ' + firmName, 12, startY + 7);
    fuelPdfTable(doc, w, {
      pageLabel,
      startY: startY + 12,
      head: [['№', 'Haydovchi', 'Marka', 'Raqam', startStr + ' qoldiq', "To'ldirilgan", 'Meyyor', 'Gaz km', 'Sarf', nextStr + ' qoldiq']],
      body: rows.map(r => [
        r.n, r.f.name, r.f.brand || '—', plateDisp(r.f.car),
        fmt(r.car.gasStart, 3), fmt(r.t.gasIn, 3), fmt(r.car.gasNorm, 2),
        fmt(r.t.gasKm, 2), fmt(r.t.gasUsed, 3), fmt(r.t.gasR, 3)
      ]).concat([[
        { content: 'JAMI', colSpan: 4, styles: { fontStyle: 'bold' } },
        fmt(sum.start, 2), fmt(sum.in, 2), '', fmt(sum.km, 2), fmt(sum.used, 2), fmt(sum.end, 2)
      ]])
    });
    const fy = (doc.lastAutoTable && doc.lastAutoTable.finalY) || startY + 20;
    fuelPdfF(doc, 'normal');
    doc.setFontSize(8);
    doc.setTextColor(42, 48, 58);
    doc.text(lastDay + '.' + String(mo).padStart(2, '0') + '.' + yy + ' holatiga jami ' + fmt(sum.used, 3) + ' m³ gaz sarflandi. ' + nextStr + ' qoldiq: ' + fmt(sum.end, 3) + ' m³.', 12, Math.min(fy + 10, h - 16));
    fuelPdfFooter(doc, w, h, pageLabel);
    doc.save('gaz-dalolatnoma-' + STATE.month + '.pdf');
    toast('Gaz dalolatnomasi PDF yuklab olindi');
    return;
  }

  if (kind === 'stations') {
    const all = collectFills();
    const filt = STATE.stationFilter;
    const fills = all.filter(f => filt === 'all' || (filt === 'gaz' && f.kind === 'gaz') || (filt === 'benzin' && f.kind === 'benzin'));
    doc.text('Zapravka reestri', 12, startY);
    fuelPdfF(doc, 'normal');
    doc.setFontSize(10);
    doc.text(pageLabel + '  ·  ' + fills.length + ' ta quyish', 12, startY + 7);
    fuelPdfTable(doc, w, {
      pageLabel,
      startY: startY + 12,
      head: [['Kun', 'Mashina', 'Haydovchi', 'Zapravka', 'Tur', 'Miqdor', 'Narx', 'Summa']],
      body: fills.map(f => [f.d, plateDisp(f.plate), f.name, f.station, f.type, fmt(f.qty, 3), money(f.price), money(f.sum)])
    });
    fuelPdfFooter(doc, w, h, pageLabel);
    doc.save('zapravka-' + STATE.month + '.pdf');
    toast('Zapravka reestri PDF yuklab olindi');
    return;
  }

  if (kind === 'year') {
    const year = STATE.month.slice(0, 4);
    const months = [];
    for (let m = 1; m <= 12; m++) months.push(year + '-' + String(m).padStart(2, '0'));
    const currentMonth = STATE.month;
    const perMonth = months.map(ym => {
      const cars = currentMonth === ym ? STATE.cars : ((STATE.yearMonths[ym] || {}).cars || {});
      return Object.assign({ ym }, monthTotalsFor(ym, cars));
    });
    const ysum = perMonth.reduce((a, r) => {
      a.km += r.km; a.gasIn += r.gasIn; a.benzinIn += r.benzinIn; a.gasSum += r.gasSum; a.benzinSum += r.benzinSum; a.cost += r.cost;
      return a;
    }, { km: 0, gasIn: 0, benzinIn: 0, gasSum: 0, benzinSum: 0, cost: 0 });
    doc.text(year + ' yil — oyma-oy jamlanma', 12, startY);
    startY = fuelPdfKpis(doc, startY + 8, [
      ['KM', fmt(ysum.km, 2)],
      ['GAZ', fmt(ysum.gasIn, 1) + ' m3'],
      ['BENZIN', fmt(ysum.benzinIn, 1) + ' l'],
      ['JAMI', money(ysum.cost)]
    ], w);
    fuelPdfTable(doc, w, {
      pageLabel: year,
      startY,
      head: [['Oy', 'Probeg (km)', 'Gaz (m³)', 'Gaz summa', 'Benzin (l)', 'Benzin summa', "Jami (so'm)"]],
      body: perMonth.map(r => [
        UZ_M[Number(r.ym.slice(5)) - 1],
        r.km ? fmt(r.km, 2) : '',
        r.gasIn ? fmt(r.gasIn, 2) : '',
        r.gasSum ? money(r.gasSum) : '',
        r.benzinIn ? fmt(r.benzinIn, 2) : '',
        r.benzinSum ? money(r.benzinSum) : '',
        r.cost ? money(r.cost) : ''
      ]).concat([['JAMI', fmt(ysum.km, 2), fmt(ysum.gasIn, 2), money(ysum.gasSum), fmt(ysum.benzinIn, 2), money(ysum.benzinSum), money(ysum.cost)]])
    });
    fuelPdfFooter(doc, w, h, year);
    doc.save('yillik-jamlanma-' + year + '.pdf');
    toast('Yillik jamlanma PDF yuklab olindi');
    return;
  }
}

function downloadBackup() {
  const blob = new Blob([JSON.stringify({ month: STATE.month, meta: STATE.meta, cars: STATE.cars }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'yoqilgi-zaxira-' + STATE.month + '.json';
  a.click();
  URL.revokeObjectURL(a.href);
  toast('Zaxira yuklab olindi');
}

async function restoreBackup(file) {
  const text = await file.text();
  let data;
  try { data = JSON.parse(text); } catch (e) { toast('JSON o\'qilmadi'); return; }
  if (!confirm(
    'ZAXIRADAN TIKLASH\n\n' +
    'Joriy ma\'lumotlar o\'zgarishi mumkin.\n' +
    'Himoya: zaxiradagi BO\'SH karta/hujjat — joriy to\'ldirilgan qiymatni o\'chirmaydi (merge).\n' +
    'Davom etasizmi?'
  )) return;
  if (data.meta) {
    // Zaxira to'ldirilgan + joriy to'ldirilgan → bo'sh hech narsani o'chirmaydi
    STATE.meta = mergeMetaPreferFilled(STATE.meta, normalizeMeta(data.meta));
    await saveMeta({ sections: ['vehicles', 'stations', 'firm', 'docs'], includeDocs: true });
  }
  const month = data.month || STATE.month;
  const cars = data.cars || (data.data && data.data.cars);
  if (cars) {
    STATE.month = month;
    document.getElementById('month-input').value = month;
    STATE.cars = cars;
    Object.keys(STATE.cars).forEach((k) => {
      if (STATE.cars[k] && typeof STATE.cars[k] === 'object') STATE.cars[k]._replaceDays = true;
    });
    await saveMonth();
  }
  setMonthLabel();
  renderAll();
  toast('Zaxiradan tiklandi (merge himoya bilan)');
}

async function reloadOriginal() {
  if (STATE.dirty && !confirm('Saqlanmagan o\'zgarishlar yo\'qoladi. Davom etasizmi?')) return;
  const [meta, month] = await Promise.all([
    vmApi('/api/office/fuel/meta'),
    vmApi('/api/office/fuel/month?month=' + encodeURIComponent(STATE.month))
  ]);
  STATE.meta = normalizeMeta(meta.meta);
  STATE.cars = (month.data && month.data.cars) || {};
  Object.keys(STATE.cars).forEach(k => { STATE.cars[k]._fromServer = true; });
  STATE.dirty = false;
  try {
    localStorage.removeItem(localMonthKey(STATE.month));
  } catch (e) {}
  renderAll();
  toast('Serverdagi asl ma\'lumot yuklandi');
}

function bind() {
  document.getElementById('tabs').addEventListener('click', e => {
    const t = e.target.closest('.tab');
    if (t) setTab(t.getAttribute('data-tab'));
  });
  document.getElementById('chips').addEventListener('click', e => {
    const c = e.target.closest('.chip-car');
    if (!c) return;
    // Avval joriy mashina (jumladan yozilayotgan 7, / 0) DOM → state
    if (STATE.formHydrated) {
      flushFormToState();
      readParamsIntoCar();
      if (STATE.car) {
        syncDayPricesFromCar(getCar(STATE.car));
        syncParamsToMeta(STATE.car, getCar(STATE.car));
      }
    }
    const next = canonicalPlate(c.getAttribute('data-car') || '') || c.getAttribute('data-car');
    if (next && next !== STATE.car) {
      markDirty();
      STATE.car = next;
    }
    syncDayPricesFromCar(getCar(STATE.car));
    writeParams();
    renderChips();
    renderDailyTable();
  });
  document.querySelectorAll('[data-p]').forEach(el => {
    el.addEventListener('input', () => {
      const key = el.getAttribute('data-p');
      if (key === 'fuelType') {
        readParamsIntoCar();
        syncParamsToMeta(STATE.car, getCar(STATE.car));
        applyFuelTypeUi(el.value);
        renderDailyTable();
        markDirty();
        return;
      }
      // Yozish paytida: avto-saqlash kutsin — "7," ni "7" qilib yubormasin
      if (isTypingDecimal(el.value)) {
        markTypingPause();
        return;
      }
      readParamsIntoCar();
      syncParamsToMeta(STATE.car, getCar(STATE.car));
      const car = getCar(STATE.car);
      if (key === 'gasPrice' || key === 'benzinPrice') {
        syncDayPricesFromCar(car);
        if (!isParamInputFocused()) renderDailyTable();
      } else if (key === 'odoStart') {
        lockStartFields(car, ['odo']);
        syncOdoChainFromKm(car, { force: true });
        if (!isParamInputFocused()) renderDailyTable();
      } else if (key === 'gasNorm' || key === 'benzinNorm' || key === 'mixPct' || key === 'mixLiqPct') {
        schedulePaintCalc(true);
      } else if (key === 'gasStart' || key === 'benzinStart') {
        car._balManual = true;
        lockStartFields(car, [key === 'gasStart' ? 'gas' : 'benzin']);
        schedulePaintCalc(true);
      } else {
        schedulePaintCalc();
      }
      markDirty();
    });
    el.addEventListener('blur', () => {
      const key = el.getAttribute('data-p');
      if (!key || key === 'fuelType') return;
      const raw = el.value;
      rememberDispFrac(getCar(STATE.car), key, raw);
      readParamsIntoCar();
      const car = getCar(STATE.car);
      if (key === 'gasStart' || key === 'benzinStart') {
        el.value = vinDisp(car[key], dispFracOf(car, key));
      } else if (key === 'mixPct') {
        car.mixPct = clampMixPct(car.mixPct);
        el.value = vinDisp(car.mixPct, dispFracOf(car, key));
      } else if (key === 'mixLiqPct') {
        if (!carNeedsMixLiqPct(STATE.car)) return;
        const raw = String(el.value || '').trim();
        car.mixLiqPct = raw === '' ? null : clampMixPct(raw);
        el.value = car.mixLiqPct == null ? '' : vinDisp(car.mixLiqPct, dispFracOf(car, key));
      } else {
        el.value = (car[key] == null || car[key] === '') ? '' : vinDisp(car[key], dispFracOf(car, key));
      }
      syncParamsToMeta(STATE.car, car);
      if (key === 'gasNorm' || key === 'benzinNorm' || key === 'mixPct' || key === 'mixLiqPct' || key === 'gasStart' || key === 'benzinStart') {
        schedulePaintCalc(true);
      }
      markDirty();
    });
    el.addEventListener('change', () => {
      if (el.getAttribute('data-p') !== 'fuelType') return;
      readParamsIntoCar();
      syncParamsToMeta(STATE.car, getCar(STATE.car));
      applyFuelTypeUi(el.value);
      renderDailyTable();
      markDirty();
    });
  });
  document.getElementById('daily-body').addEventListener('input', e => {
    const el = e.target;
    const d = el.getAttribute('data-d');
    const f = el.getAttribute('data-f');
    if (!d || !f) return;
    if (f !== 'mode' && f !== 'station' && f !== 'extraWhy' && f !== 'note' && isTypingDecimal(el.value)) {
      markTypingPause();
      return;
    }
    if (f === 'odoBeg') {
      onOdoBegInput(el, n(d));
      return;
    }
    const car = getCar(STATE.car);
    const row = ensureDay(car, d);
    if (f === 'mode' || f === 'station' || f === 'extraWhy' || f === 'note') {
      row[f] = el.value;
    } else {
      rememberDispFrac(row, f, el.value);
      row[f] = n(el.value);
    }
    if (f === 'km' || f === 'odo') row.kmSrc = 'user';
    if (f === 'odo') row.odoSrc = 'user';
    if (f === 'gasKm') {
      const raw = String(el.value || '').trim();
      row.gasKm = raw === '' ? null : n(raw);
    }
    const syncGasKmInput = (val) => {
      const gInp = document.querySelector('#daily-body input[data-d="' + d + '"][data-f="gasKm"]');
      if (gInp && gInp !== el) gInp.value = val === '' || val == null ? '' : vinDisp(val, dispFracOf(row, 'gasKm'));
    };
    if (f === 'mode') {
      const km = n(row.km);
      if (el.value === 'gaz' && km) { row.gasKm = km; syncGasKmInput(km); }
      else if (el.value === 'benzin' || el.value === 'dizel') { row.gasKm = 0; syncGasKmInput(0); }
    }
    if (f === 'km') {
      const km = n(row.km);
      if (row.mode === 'gaz') { row.gasKm = km; syncGasKmInput(km || ''); }
      else if (row.mode === 'benzin' || row.mode === 'dizel') { row.gasKm = 0; syncGasKmInput(0); }
      // Spidometr = oy boshi + yig‘ilgan km (xato eski qiymatlar ham tuzatiladi)
      if (syncOdoChainFromKm(car, { force: true })) {
        renderDailyTable();
        schedulePaintCalc(true);
        markDirty();
        return;
      }
    }
    if (f === 'odo' && n(row.odo) > 0) {
      // Spidometr yozilsa — oldingi qiymatdan km hisoblash (bo'sh km uchun)
      let prev = n(car.odoStart);
      const dayNum = n(d);
      for (let i = 1; i < dayNum; i++) {
        const pr = dayRow(car, i);
        if (n(pr.odo) > 0) prev = n(pr.odo);
        else if (n(pr.km) > 0 && prev > 0) prev = cleanFloat(prev + n(pr.km));
      }
      if (prev > 0 && n(row.odo) >= prev && !n(row.km)) {
        row.km = cleanFloat(n(row.odo) - prev);
        row.kmSrc = 'odo';
        const kmInp = document.querySelector('#daily-body input[data-d="' + d + '"][data-f="km"]');
        if (kmInp) kmInp.value = vinDisp(row.km, dispFracOf(row, 'km'));
        if (row.mode === 'gaz') {
          row.gasKm = row.km;
          syncGasKmInput(row.km);
        }
      }
    }
    if (f === 'station' && el.value) {
      STATE.meta.stations = STATE.meta.stations || [];
      if (!STATE.meta.stations.includes(el.value)) {
        STATE.meta.stations.push(el.value);
        STATE.stationsDirty = true;
        saveMeta({ sections: ['stations'] });
        stationDatalist();
      }
    }
    schedulePaintCalc(f === 'mode');
    markDirty();
  });
  document.getElementById('daily-body').addEventListener('change', e => {
    if (e.target.tagName === 'SELECT') e.target.dispatchEvent(new Event('input', { bubbles: true }));
  });
  document.getElementById('daily-body').addEventListener('blur', e => {
    const el = e.target;
    if (!el || el.tagName !== 'INPUT') return;
    const f = el.getAttribute('data-f');
    if (!f || f === 'mode' || f === 'station' || f === 'extraWhy' || f === 'note') return;
    const d = el.getAttribute('data-d');
    if (!d) return;
    const car = getCar(STATE.car);
    const row = ensureDay(car, d);
    const raw = String(el.value || '').trim();
    rememberDispFrac(row, f, raw);
    if (f === 'gasKm') {
      row.gasKm = raw === '' ? null : n(raw);
      el.value = row.gasKm == null ? '' : vinDisp(row.gasKm, dispFracOf(row, f));
    } else {
      row[f] = n(el.value);
      el.value = vinDisp(row[f], dispFracOf(row, f));
    }
    schedulePaintCalc();
    markDirty();
  }, true);
  document.getElementById('month-input').addEventListener('change', e => changeMonth(e.target.value));
  document.getElementById('btn-save').onclick = saveMonth;
  document.getElementById('btn-recalc').onclick = () => {
    readParamsIntoCar();
    syncDayPricesFromCar(getCar(STATE.car));
    syncOdoChainFromKm(getCar(STATE.car), { force: true });
    renderDailyTable();
    schedulePaintCalc(true);
    renderChips();
    saveMonth();
    toast('Zanjir yangilandi — narx, norma va spidometr bog\'landi');
  };
  document.getElementById('btn-fill-odo').onclick = fillFromOdo;
  document.getElementById('btn-gps-km').onclick = fillFromGps;
  document.getElementById('btn-prev-bal').onclick = () => fillPrevBalance().catch(err => toast(err.message));
  document.getElementById('btn-add-change').onclick = addChange;
  document.getElementById('btn-drv-change').onclick = addDriverChange;
  bindDriverRenameModal();
  document.getElementById('btn-excel').onclick = exportExcel;
  const openImp = () => openImportModal();
  const btnImp = document.getElementById('btn-excel-import');
  const btnImp2 = document.getElementById('btn-import-excel');
  if (btnImp) btnImp.onclick = openImp;
  if (btnImp2) btnImp2.onclick = openImp;
  const impCancel = document.getElementById('import-cancel');
  if (impCancel) impCancel.onclick = closeImportModal;
  const impApply = document.getElementById('import-apply');
  if (impApply) impApply.onclick = () => applyExcelImportModal().catch(err => toast(err.message));
  const impFile = document.getElementById('import-excel-file');
  if (impFile) {
    impFile.onchange = e => {
      const f = e.target.files && e.target.files[0];
      if (f) previewImportFile(f).catch(err => toast(err.message));
    };
  }
  const impResultOk = document.getElementById('import-result-ok');
  if (impResultOk) impResultOk.onclick = closeResultModal;
  ['modal-excel-import', 'modal-excel-confirm', 'modal-excel-result'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('click', e => {
      if (e.target !== el) return;
      if (id === 'modal-excel-import') closeImportModal();
      if (id === 'modal-excel-confirm') {
        const no = document.getElementById('import-confirm-no');
        if (no) no.click();
      }
      if (id === 'modal-excel-result') closeResultModal();
    });
  });
  document.getElementById('btn-backup').onclick = downloadBackup;
  document.getElementById('btn-restore').onclick = () => document.getElementById('restore-file').click();
  document.getElementById('restore-file').onchange = e => {
    const f = e.target.files && e.target.files[0];
    if (f) restoreBackup(f).catch(err => toast(err.message));
    e.target.value = '';
  };
  document.getElementById('btn-reload').onclick = () => reloadOriginal().catch(err => toast(err.message));
  document.getElementById('docs-badge').onclick = () => setTab('docs');
  window.setTab = setTab;
  const logoutBtn = document.getElementById('btn-logout');
  if (logoutBtn) logoutBtn.onclick = async () => {
    flushFormToState();
    if (STATE.dirty) await saveMonth();
    vmLogout();
  };
  window.addEventListener('beforeunload', (ev) => {
    if (window.VM_USER && window.VM_USER.role === 'viewer') {
      STATE.dirty = false;
      return;
    }
    flushFormToState();
    writeLocalMonth();
    if (STATE.dirty) {
      flushSaveKeepalive();
      ev.preventDefault();
      ev.returnValue = '';
    }
  });
  window.addEventListener('pagehide', () => {
    if (window.VM_USER && window.VM_USER.role === 'viewer') return;
    flushFormToState();
    writeLocalMonth();
    if (STATE.dirty) flushSaveKeepalive();
  });
  document.addEventListener('visibilitychange', () => {
    if (window.VM_USER && window.VM_USER.role === 'viewer') return;
    if (document.visibilityState === 'hidden') {
      flushFormToState();
      writeLocalMonth();
      if (STATE.dirty) flushSaveKeepalive();
    } else if (document.visibilityState === 'visible' && STATE.dirty) {
      saveMonth().catch(() => {});
    }
  });
  if (!STATE.heartbeatTimer) {
    STATE.heartbeatTimer = setInterval(() => {
      if (window.VM_USER && window.VM_USER.role === 'viewer') return;
      if (STATE.dirty && !STATE.saveInFlight) saveMonth().catch(() => {});
    }, 20000);
  }
}

async function refreshGpsKmAuto() {
  const now = new Date();
  const ym = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
  if (STATE.month !== ym) return;
  const ae = document.activeElement;
  if (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) return;
  try {
    const gps = await vmApi('/api/office/fuel/gps-km?month=' + encodeURIComponent(ym)).catch(() => ({ days: {} }));
    STATE.gpsKm = gps.days || {};
    let n = 0;
    fleet().forEach(f => {
      const k = fillGpsPlate(f.car, true);
      if (k) syncOdoChainFromKm(getCar(f.car));
      n += k;
    });
    if (n) {
      if (window.VM_USER && window.VM_USER.role === 'viewer') {
        STATE.dirty = false;
      } else {
        STATE.dirty = true;
      }
      clearTimeout(STATE.saveTimer);
      await saveMonth();
      renderAll();
      const st = document.getElementById('save-st');
      if (st) st.textContent = 'GPS avto: ' + n + ' kun yangilandi';
    }
  } catch (e) {
    console.warn('fuel gps auto:', e);
  }
}

(async function init() {
  const user = await vmMe();
  vmApplyChrome(user);
  vmGatePage(user);
  vmStartHeartbeat();
  bind();
  window.setTab = setTab;
  await loadAll();
  const hash = String(location.hash || '').replace(/^#/, '').toLowerCase();
  const q = new URLSearchParams(location.search || '');
  const tabWant = hash || String(q.get('tab') || '').toLowerCase();
  if (tabWant === 'docs') {
    try { await setTab('docs'); } catch (e) {}
  }
  if (typeof window.vmRefreshDocsBadge === 'function') {
    window.vmRefreshDocsBadge().catch(() => {});
  }
  setInterval(() => refreshGpsKmAuto().catch(() => {}), 5 * 60 * 1000);
})().catch(err => {
  toast(err.message || 'Yuklanmadi');
});