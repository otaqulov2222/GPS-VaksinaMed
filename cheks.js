'use strict';
/* Zapravka cheklari — sandbox. Yoqilg'i/GPS hisobiga yozilmaydi. */
if (/\/chek\/?$/.test(location.pathname || '')) {
  document.documentElement.classList.add('page-chek');
  const mark = () => document.body && document.body.classList.add('page-chek');
  if (document.body) mark();
  else document.addEventListener('DOMContentLoaded', mark);
}

const VMCheks = {
  items: [],
  openPlate: '',
  selectedId: '',
  periodYm: '',
  periodDay: '',
  scanning: false,
  scanner: null,
  libPromise: null,
  paperItem: null,
  paperFromScan: false,
  paperDup: false,
  highlightId: '',
  deletedIds: null,
  nativeStream: null,
  nativeLoop: null,
  nativeVideo: null,
  seenIds: null,
  pollTimer: null,
  pendingTimer: null,
  lastPing: '',

  money(v) {
    if (v == null || v === '') return '';
    const n = Number(v);
    if (!Number.isFinite(n)) return '';
    return Math.round(n).toLocaleString('uz-UZ').replace(/,/g, ' ') + " so'm";
  },

  moneyOrWait(v) {
    return this.money(v) || 'kutilmoqda';
  },

  som(v, empty) {
    if (v == null || v === '') return empty == null ? 'kutilmoqda' : empty;
    const n = Number(v);
    if (!Number.isFinite(n)) return empty == null ? 'kutilmoqda' : empty;
    const neg = n < 0;
    const abs = Math.abs(n);
    const parts = abs.toFixed(2).split('.');
    const grouped = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return (neg ? '-' : '') + grouped + '.' + parts[1];
  },

  drivers() {
    let list = [];
    if (typeof fleetDriversLive === 'function') list = fleetDriversLive();
    else if (window.VMOffice && typeof VMOffice.driversList === 'function') list = VMOffice.driversList();
    else list = window.DRIVERS || [];
    return list.map(raw => (typeof resolveDriver === 'function' ? resolveDriver(raw.car, raw) : raw));
  },

  driverOf(plate) {
    const k = this.plateKey(plate);
    return this.drivers().find(d => this.plateKey(d.car) === k) || { car: plate, shortName: '', fullName: '' };
  },

  plateKey(p) {
    if (typeof fleetPlateKey === 'function') return fleetPlateKey(p);
    return String(p || '').replace(/\s+/g, '').toUpperCase();
  },

  forPlate(plate) {
    const k = this.plateKey(plate);
    return this.items.filter(x => this.plateKey(x.plate) === k);
  },

  ymNow() {
    const now = new Date();
    return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
  },

  currentYm() {
    const ym = String(this.periodYm || '').slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(ym)) return ym;
    this.periodYm = this.ymNow();
    return this.periodYm;
  },

  shiftYm(ym, delta) {
    const m = String(ym || this.currentYm()).match(/^(\d{4})-(\d{2})$/);
    if (!m) return this.ymNow();
    const d = new Date(Number(m[1]), Number(m[2]) - 1 + Number(delta || 0), 1);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  },

  monthTitle(ym) {
    const months = [
      'Yanvar', 'Fevral', 'Mart', 'Aprel', 'May', 'Iyun',
      'Iyul', 'Avgust', 'Sentabr', 'Oktabr', 'Noyabr', 'Dekabr'
    ];
    const m = String(ym || '').match(/^(\d{4})-(\d{2})$/);
    if (!m) return 'Oy';
    const idx = Number(m[2]) - 1;
    return (months[idx] || m[2]) + ' ' + m[1];
  },

  rowDateKey(r) {
    const raw = String((r && (r.paidAt || r.createdAt)) || '');
    const iso = raw.replace(' ', 'T');
    if (/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso.slice(0, 10);
    const m = raw.match(/^(\d{2})\.(\d{2})\.(\d{4})/);
    if (m) return m[3] + '-' + m[2] + '-' + m[1];
    return '';
  },

  inMonth(r, ym) {
    const key = this.rowDateKey(r);
    return !!(key && key.slice(0, 7) === ym);
  },

  inDay(r, day) {
    return this.rowDateKey(r) === String(day || '');
  },

  currentDay() {
    const d = String(this.periodDay || '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d.slice(0, 7) === this.currentYm()) return d;
    return '';
  },

  periodLabel(ym, day) {
    if (day) {
      const m = String(day).match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (m) return Number(m[3]) + ' ' + this.monthTitle(m[1] + '-' + m[2]);
    }
    return this.monthTitle(ym);
  },

  filterPeriod(list, ym, day) {
    const y = ym || this.currentYm();
    const d = day == null ? this.currentDay() : day;
    if (d) return (list || []).filter((r) => this.inDay(r, d));
    return (list || []).filter((r) => this.inMonth(r, y));
  },

  forPlatePeriod(plate, ym, day) {
    return this.filterPeriod(this.forPlate(plate), ym, day);
  },

  daysWithData(ym) {
    const set = new Set();
    (this.items || []).forEach((r) => {
      const key = this.rowDateKey(r);
      if (key && key.slice(0, 7) === ym) set.add(key);
    });
    return set;
  },

  todayStr() {
    const n = new Date();
    return n.getFullYear() + '-' + String(n.getMonth() + 1).padStart(2, '0') + '-' + String(n.getDate()).padStart(2, '0');
  },

  setPeriod(ym) {
    const next = String(ym || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(next)) return;
    if (next === this.currentYm() && !this.periodDay) return;
    this.periodYm = next;
    if (this.periodDay && this.periodDay.slice(0, 7) !== next) this.periodDay = '';
    this._renderSig = '';
    try {
      localStorage.setItem('vm_chek_period', next);
      localStorage.setItem('vm_chek_day', this.periodDay || '');
    } catch (e) {}
    this.render();
  },

  setDay(day) {
    const ds = String(day || '');
    if (ds && !/^\d{4}-\d{2}-\d{2}$/.test(ds)) return;
    if (ds) {
      this.periodYm = ds.slice(0, 7);
      this.periodDay = ds;
    } else {
      this.periodDay = '';
    }
    this._renderSig = '';
    try {
      localStorage.setItem('vm_chek_period', this.periodYm);
      localStorage.setItem('vm_chek_day', this.periodDay || '');
    } catch (e) {}
    this.render();
  },

  stats(list, ym, day) {
    const filtered = this.filterPeriod(list, ym, day);
    const sum = (arr) => arr.reduce((s, r) => s + (Number(r.amount) || 0), 0);
    return {
      count: (list || []).length,
      sum: sum(list || []),
      monthCount: filtered.length,
      monthSum: sum(filtered)
    };
  },

  when(r) {
    const raw = String((r && (r.paidAt || r.createdAt)) || '');
    const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (!m) return raw || '—';
    return m[3] + '.' + m[2] + '.' + m[1] + (m[4] ? ('  ' + m[4] + ':' + m[5]) : '');
  },

  ofdKind(r) {
    if (r && Number(r.amount) > 0) return 'ok';
    if (r && (r.ofdPending || !r.ofdOk)) return 'wait';
    return 'wait';
  },

  ofdLabel(r) {
    if (r && r.ofdOk && Number(r.amount) > 0) return 'OFD tasdiqlagan';
    if (r && Number(r.amount) > 0) return r.manual ? 'Summa kiritilgan' : 'OFD tasdiqlagan';
    if (r && r.manual) return 'Summa kiritilgan';
    return 'OFD kutilmoqda';
  },

  ofdStamp(r) {
    const qr = String((r && r.qr) || '');
    const m = qr.match(/[?&]c=(\d{12,14})/i);
    if (m) {
      const c = m[1];
      return c.length === 12 ? c + '00' : c.slice(0, 14);
    }
    const paid = String((r && r.paidAt) || '').replace(/\D/g, '');
    if (paid.length >= 14) return paid.slice(0, 14);
    if (paid.length === 12) return paid + '00';
    return '';
  },

  /** Shu chekning OFD havolasi — boshqa chekdan emas, o‘ylab topilgan emas. */
  ofdLinkOf(r) {
    if (!r) return '';
    const term = String(r.terminalId || '').replace(/\s+/g, '').trim();
    const rno = String(r.receiptNo || '').replace(/\s+/g, '').trim();
    const sig = String(r.fiscalSign || '').replace(/\s+/g, '').trim();
    const stamp = this.ofdStamp(r);
    const stored = String(r.qr || '').trim();
    // Skanerdan saqlangan havola shu chekka tegishli bo‘lsa — aynan shuni ishlatamiz
    if (stored && term && rno) {
      const sameTerm = stored.indexOf(term) !== -1;
      const sameR = new RegExp('[?&]r=' + rno.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:&|$)', 'i').test(stored);
      const sameS = !sig || stored.indexOf(sig) !== -1;
      if (sameTerm && sameR && sameS) return stored.slice(0, 500);
    }
    // Aks holda shu qatorning o‘z Terminal/Chek/FB/sana qiymatlaridan OFD havola
    if (term && rno && stamp && sig) {
      const q = new URLSearchParams({
        t: term.slice(0, 40),
        r: rno.slice(0, 40),
        c: stamp.slice(0, 14),
        s: sig.slice(0, 40)
      });
      return 'https://ofd.soliq.uz/check?' + q.toString();
    }
    return '';
  },

  async ofdHmac(term, payno) {
    const ts = String(Math.floor(Date.now() / 1000));
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode('thisIsPaymentSecretKey123@#'),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const buf = await crypto.subtle.sign('HMAC', key, enc.encode(term + ':' + payno + ':' + ts));
    const sig = Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
    return { ts, sig };
  },

  fleetTerminalSeeds() {
    const base = ['LG420211628460', 'VG544170024111', 'VG544170049533'];
    const extra = [];
    try {
      const pool = JSON.parse(localStorage.getItem('vm_chek_fm_pool') || '[]');
      if (Array.isArray(pool)) pool.slice(0, 20).forEach((t) => extra.push(t));
    } catch (e) {}
    (this.items || []).forEach((r) => {
      if (r && r.ofdOk && r.terminalId) extra.push(r.terminalId);
    });
    if (this.paperItem && this.paperItem.terminalId) extra.push(this.paperItem.terminalId);
    const out = [];
    const seen = {};
    base.concat(extra).forEach((t) => {
      t = String(t || '').replace(/\s+/g, '').trim();
      if (!this.isOfdTerminal(t) || seen[t]) return;
      seen[t] = 1;
      out.push(t);
    });
    return out;
  },

  ofdAmountOf(data) {
    if (!data || typeof data !== 'object') return 0;
    const blob = (data.data && typeof data.data === 'object') ? data.data : data;
    const cash = Number(blob.cashTotal);
    const card = Number(blob.cardTotal);
    const pay = (Number.isFinite(cash) ? cash : 0) + (Number.isFinite(card) ? card : 0);
    if (pay > 0) return pay;
    const keys = ['totalSum', 'total', 'amount', 'sum', 'jami', 'receiptTotal'];
    for (let i = 0; i < keys.length; i++) {
      const n = Number(blob[keys[i]]);
      if (Number.isFinite(n) && n > 0) return n;
    }
    const items = blob.paymentDetails || blob.items || blob.productList || blob.products;
    if (Array.isArray(items) && items.length) {
      let acc = 0;
      items.forEach((it) => {
        const s = Number((it && (it.price != null ? it.price : (it.sum || it.total || it.amount))) || 0);
        if (Number.isFinite(s)) acc += s;
      });
      if (acc > 0) return acc;
    }
    return 0;
  },

  stampCandidatesManual(when) {
    const out = [];
    const seen = {};
    const addRaw = (s) => {
      s = String(s || '').replace(/\D/g, '');
      if (s.length === 12) s += '00';
      if (s.length < 14) return;
      s = s.slice(0, 14);
      if (seen[s]) return;
      seen[s] = 1;
      out.push(s);
    };
    const add = (d) => {
      if (!(d instanceof Date) || Number.isNaN(d.getTime())) return;
      addRaw(
        String(d.getFullYear())
        + String(d.getMonth() + 1).padStart(2, '0')
        + String(d.getDate()).padStart(2, '0')
        + String(d.getHours()).padStart(2, '0')
        + String(d.getMinutes()).padStart(2, '0')
        + '00'
      );
    };
    if (when) {
      const norm = this.normalizeStamp(when);
      if (norm) addRaw(norm);
    }
    const now = new Date();
    add(now);
    add(new Date(now.getTime() - 60000));
    add(new Date(now.getTime() - 86400000));
    return out;
  },

  async fetchOfdAt(term, payno, stamp, sign) {
    term = String(term || '').replace(/\s+/g, '').trim();
    payno = String(payno || '').replace(/\s+/g, '').trim();
    stamp = String(stamp || '').replace(/\D/g, '').slice(0, 14);
    sign = String(sign || '').replace(/\s+/g, '').trim();
    if (!term || !payno || stamp.length < 12 || !crypto.subtle) return null;
    if (stamp.length === 12) stamp += '00';
    const { ts, sig } = await this.ofdHmac(term, payno);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    try {
      const res = await fetch('https://new-ofd.soliq.uz/api/payment', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Timestamp': ts,
          'X-Signature': sig
        },
        body: JSON.stringify({
          terminalId: term,
          paymentNo: payno,
          paymentDate: stamp,
          paymentType: 'CHECK',
          ...(sign ? { fiscalSign: sign } : {})
        }),
        signal: ctrl.signal
      });
      const data = await res.json().catch(() => null);
      if (!data || typeof data !== 'object') return null;
      if (data.message) this._ofdLastMsg = String(data.message).trim();
      if (/shakllan/i.test(String(data.message || ''))) this._ofdPendingSeen = term;
      if (!(this.ofdAmountOf(data) > 0)) return null;
      return { ofd: data, terminalId: term, stamp, receiptNo: payno, fiscalSign: sign };
    } catch (e) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  },

  async fetchOfdRaw(row) {
    const term = String((row && row.terminalId) || '');
    const payno = String((row && row.receiptNo) || '');
    const stamp = this.ofdStamp(row);
    const sign = String((row && row.fiscalSign) || '');
    const hit = await this.fetchOfdAt(term, payno, stamp, sign);
    return hit ? hit.ofd : null;
  },

  /** Qisman FM/Terminal (masalan oxirgi 4–6 raqam yoki 12 raqam) ni to‘liq 14 belgiga kengaytirish */
  expandTerminalCandidatesClient(rawTerm, pool) {
    const out = [];
    const seen = {};
    const add = (t) => {
      t = String(t || '').replace(/\s+/g, '').toUpperCase().trim();
      if (!this.isOfdTerminal(t) || seen[t]) return;
      seen[t] = 1;
      out.push(t);
    };
    const raw = String(rawTerm || '').replace(/\s+/g, '').toUpperCase().trim();
    const allKnown = [];
    const kSeen = {};
    const pushK = (t) => {
      t = String(t || '').replace(/\s+/g, '').toUpperCase().trim();
      if (!this.isOfdTerminal(t) || kSeen[t]) return;
      kSeen[t] = 1;
      allKnown.push(t);
    };
    if (this.paperItem && this.isOfdTerminal(this.paperItem.terminalId)) pushK(this.paperItem.terminalId);
    (pool || []).forEach(pushK);
    this.fleetTerminalSeeds().forEach(pushK);

    if (this.isOfdTerminal(raw)) {
      add(raw);
    } else if (raw) {
      const digits = raw.replace(/\D/g, '');
      // 1) Mavjud bazadagi terminallardan oxiri/ichidan mosini birinchi qo‘yamiz
      if (digits.length >= 3) {
        allKnown.filter((t) => t.endsWith(digits) || t.includes(digits)).forEach(add);
      }
      // 2) 12 ta raqam bo‘lsa — odatiy 2 harfli prefikslar
      if (digits.length === 12) {
        ['LG', 'VG', 'YZ', 'UZ', 'EZ', 'EP', 'NZ', 'AZ'].forEach((p) => add(p + digits));
      }
    }
    allKnown.forEach(add);
    return out;
  },

  /** Brauzerdan Soliq OFD — parallel terminal urinishlari */
  async lookupManualClient(receiptNo, fiscalSign, terminalId, pool, when) {
    this._ofdPendingSeen = null;
    this._ofdLastMsg = '';
    const t0 = Date.now();
    const DEADLINE_MS = 7000; // server qidiruviga joy qolsin (klient timeout 20s)
    const exactTerm = this.isOfdTerminal(terminalId) ? terminalId : '';
    const terms = exactTerm ? [exactTerm] : this.expandTerminalCandidatesClient(terminalId, pool);
    const stamps = this.stampCandidatesManual(when);
    // 1. Aniq terminal bo'lsa: avval FB bilan, topilmasa FB siz ham tekshiramiz (1 raqam xato o'qilgan bo'lishi mumkin)
    if (exactTerm) {
      for (let s = 0; s < stamps.length; s++) {
        if (Date.now() - t0 > DEADLINE_MS) break;
        const hit = await this.fetchOfdAt(exactTerm, receiptNo, stamps[s], fiscalSign);
        if (hit && hit.ofd) return hit;
        if (fiscalSign && Date.now() - t0 < DEADLINE_MS) {
          const hitNoFb = await this.fetchOfdAt(exactTerm, receiptNo, stamps[s], '');
          if (hitNoFb && hitNoFb.ofd) return hitNoFb;
        }
      }
      return null;
    }
    // 2. Terminal to'liq bo'lmasa: parallel 5 tadan batch
    for (let s = 0; s < stamps.length; s++) {
      if (Date.now() - t0 > DEADLINE_MS) break;
      const stamp = stamps[s];
      const limit = s === 0 ? Math.min(terms.length, 20) : Math.min(terms.length, 12);
      for (let i = 0; i < limit; i += 5) {
        if (Date.now() - t0 > DEADLINE_MS) break;
        const batch = terms.slice(i, i + 5);
        const hits = await Promise.all(
          batch.map((t) => this.fetchOfdAt(t, receiptNo, stamp, fiscalSign))
        );
        const ok = hits.find((h) => h && h.ofd);
        if (ok) return ok;
      }
    }
    return null;
  },

  async postRefresh(row) {
    const body = { id: row && row.id };
    const ofd = await this.fetchOfdRaw(row);
    if (ofd) body.ofd = ofd;
    return vmApi('/api/office/cheks/refresh', {
      method: 'POST',
      body: JSON.stringify(body),
      timeoutMs: ofd ? 12000 : 18000
    });
  },

  normalizeStamp(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    let m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (m) {
      const dd = String(m[1]).padStart(2, '0');
      const mm = String(m[2]).padStart(2, '0');
      const yyyy = m[3];
      const hh = String(m[4] || '0').padStart(2, '0');
      const mi = String(m[5] || '0').padStart(2, '0');
      const ss = String(m[6] || '0').padStart(2, '0');
      return yyyy + mm + dd + hh + mi + ss;
    }
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (m) {
      const hh = String(m[4] || '0').padStart(2, '0');
      const mi = String(m[5] || '0').padStart(2, '0');
      const ss = String(m[6] || '0').padStart(2, '0');
      return m[1] + m[2] + m[3] + hh + mi + ss;
    }
    const digits = s.replace(/\D/g, '');
    if (digits.length >= 14) return digits.slice(0, 14);
    if (digits.length === 12) return digits + '00';
    if (digits.length === 8) return digits + '000000';
    return digits.length >= 8 ? digits : '';
  },

  buildOfdUrl(fields) {
    const term = String((fields && fields.terminalId) || '').replace(/\s+/g, '').trim();
    const rno = String((fields && fields.receiptNo) || '').replace(/\s+/g, '').trim();
    const fb = String((fields && fields.fiscalSign) || '').replace(/\s+/g, '').trim();
    let stamp = this.normalizeStamp(fields && fields.when);
    if (!rno) return { ok: false, error: 'Chek № ni yozing' };
    if (!fb) return { ok: false, error: 'FB raqamini yozing' };
    if (!stamp || stamp.length < 8) {
      const now = new Date();
      stamp = String(now.getFullYear())
        + String(now.getMonth() + 1).padStart(2, '0')
        + String(now.getDate()).padStart(2, '0')
        + String(now.getHours()).padStart(2, '0')
        + String(now.getMinutes()).padStart(2, '0')
        + String(now.getSeconds()).padStart(2, '0');
    }
    if (!term) return { ok: false, error: 'Terminal kerak (yoki avvalgi cheklar bo‘lsin)' };
    const q = new URLSearchParams({ t: term.slice(0, 40), r: rno.slice(0, 40), c: stamp, s: fb.slice(0, 40) });
    return { ok: true, qr: 'https://ofd.soliq.uz/check?' + q.toString() };
  },

  isOfdTerminal(raw) {
    const t = String(raw || '').replace(/\s+/g, '').trim();
    return /^[A-Za-z0-9]{14}$/.test(t);
  },

  termStorageKey(plate) {
    return 'vm_chek_fm_' + this.plateKey(plate || this.openPlate);
  },

  rememberTerminal(plate, term) {
    const t = String(term || '').replace(/\s+/g, '').trim();
    if (!this.isOfdTerminal(t)) return;
    try {
      localStorage.setItem(this.termStorageKey(plate), t);
      const poolKey = 'vm_chek_fm_pool';
      let pool = [];
      try { pool = JSON.parse(localStorage.getItem(poolKey) || '[]'); } catch (e2) { pool = []; }
      if (!Array.isArray(pool)) pool = [];
      pool = [t].concat(pool.filter((x) => x !== t)).slice(0, 40);
      localStorage.setItem(poolKey, JSON.stringify(pool));
    } catch (e) {}
  },

  knownTerminalPool() {
    const out = [];
    const seen = {};
    const add = (t) => {
      t = String(t || '').replace(/\s+/g, '').trim();
      if (!this.isOfdTerminal(t) || seen[t]) return;
      seen[t] = 1;
      out.push(t);
    };
    const plate = this.openPlate;
    (this.forPlate(plate) || []).forEach((r) => { if (r && r.ofdOk) add(r.terminalId); });
    (this.items || []).forEach((r) => { if (r && r.ofdOk) add(r.terminalId); });
    try {
      add(localStorage.getItem(this.termStorageKey(plate)));
      const pool = JSON.parse(localStorage.getItem('vm_chek_fm_pool') || '[]');
      if (Array.isArray(pool)) pool.forEach(add);
    } catch (e) {}
    return out;
  },

  lastTerminalFor(plate) {
    const pool = this.knownTerminalPool();
    if (pool.length) {
      this.rememberTerminal(plate || this.openPlate, pool[0]);
      return pool[0];
    }
    return '';
  },

  parseManualPaste(text) {
    const s = String(text || '');
    if (!s.trim()) return null;
    const out = {};
    // 1) Agar OFD havola (URL) joylangan bo‘lsa — t, r, c, s ni darhol olamiz
    const urlM = s.match(/https?:\/\/[^\s"'<>]+/i);
    if (urlM) {
      const parsedUrl = this.parseQr(urlM[0]);
      if (parsedUrl) {
        if (parsedUrl.terminalId) out.terminalId = parsedUrl.terminalId.toUpperCase();
        if (parsedUrl.receiptNo) out.receiptNo = parsedUrl.receiptNo;
        if (parsedUrl.fiscalSign) out.fiscalSign = parsedUrl.fiscalSign;
        if (parsedUrl.stamp) out.paidAt = parsedUrl.stamp;
      }
    }
    // 2) Matn / OCR ichidan FM, Chek №, FB, Sana
    if (!out.terminalId) {
      const fm =
        s.match(/\b((?:LG|VG|YZ|UZ|EZ|EP|NZ|AZ|NG|PG|Y2|Y0|Z0|FM|FC|FS)[A-Za-z0-9]{12})\b/i)
        || s.match(/(?:FM|ФМ|Terminal|Терминал|NKM|НКМ)\s*[:№#]?\s*([A-Za-z]{2}\d{12})\b/i)
        || s.match(/\b([A-Za-z]{2}\d{12})\b/);
      if (fm) out.terminalId = fm[1].toUpperCase();
    }
    if (!out.receiptNo) {
      const rno =
        s.match(/(?:Chek\s*№|Chek\s*No|Chek|Чек\s*№|Чек\s*No|Чек|receipt)\s*[:№#]?\s*(\d{2,12})/i)
        || s.match(/\b№\s*(\d{2,12})\b/);
      if (rno) out.receiptNo = rno[1];
    }
    if (!out.fiscalSign) {
      const fb =
        s.match(/(?:FB|ФБ|fiscal\s*sign|fiskal\s*belgi|фискал[ьн]*\s*признак|fiskal|фискал)\s*[:№#]?\s*(\d{8,16})/i)
        || s.match(/\b(\d{12})\b/);
      if (fb) out.fiscalSign = fb[1];
    }
    if (!out.paidAt) {
      const when =
        s.match(/(\d{1,2}[.\-/]\d{1,2}[.\-/]\d{2,4}\s+\d{1,2}:\d{2}(?::\d{2})?)/)
        || s.match(/(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)/)
        || s.match(/(\d{14})/);
      if (when) out.paidAt = when[1];
    }
    return (out.terminalId || out.receiptNo || out.fiscalSign) ? out : null;
  },

  applyManualPaste() {
    const el = document.getElementById('chek-m-paste');
    const text = String((el && el.value) || '');
    const parsed = this.parseManualPaste(text) || {};
    // FM matnda yo‘q bo‘lsa — zapravka nomi bo‘yicha (saqlangan cheklardan) topamiz
    let byName = '';
    if (!parsed.terminalId) {
      byName = this.matchTerminalByMerchant(text);
      if (byName) parsed.terminalId = byName;
    }
    if (!parsed.terminalId && !parsed.receiptNo && !parsed.fiscalSign) return false;
    const term = document.getElementById('chek-m-term');
    const rno = document.getElementById('chek-m-rno');
    const fb = document.getElementById('chek-m-fb');
    const when = document.getElementById('chek-m-when');
    if (parsed.terminalId && term) term.value = parsed.terminalId;
    if (parsed.receiptNo && rno) rno.value = parsed.receiptNo;
    if (parsed.fiscalSign && fb) fb.value = parsed.fiscalSign;
    if (parsed.paidAt && when) when.value = parsed.paidAt;
    this.paintTermChips();
    this.setManualStatus(
      (byName ? 'Zapravka nomi bo‘yicha FM topildi' : 'Matndan o‘qildi')
      + (parsed.terminalId ? (': FM ' + parsed.terminalId) : '')
      + (parsed.receiptNo ? (', Chek ' + parsed.receiptNo) : '')
      + (parsed.fiscalSign ? (', FB ' + parsed.fiscalSign) : ''),
      'ok'
    );
    return true;
  },

  parseQr(raw) {
    let s = String(raw || '').trim();
    if (!s) return null;
    if (s.startsWith('http://')) s = 'https://' + s.slice(7);
    let u;
    try {
      u = new URL(/^https?:\/\//i.test(s) ? s : ('https://' + s.replace(/^\/+/, '')));
    } catch (e) {
      return null;
    }
    const host = String(u.hostname || '').replace(/^www\./i, '').toLowerCase();
    const t = (u.searchParams.get('t') || u.searchParams.get('T') || '').trim();
    const r = (u.searchParams.get('r') || u.searchParams.get('R') || '').trim();
    const c = (u.searchParams.get('c') || u.searchParams.get('C') || '').trim();
    const sig = (u.searchParams.get('s') || u.searchParams.get('S') || '').trim();
    const ofd = /ofd\.soliq|fact\.soliq|new-ofd|my\.soliq/.test(host) || (t && r && c && sig);
    if (!ofd) return null;
    const digits = String(c).replace(/\D/g, '');
    let paidAt = '';
    if (digits.length >= 14) {
      paidAt = digits.slice(0, 4) + '-' + digits.slice(4, 6) + '-' + digits.slice(6, 8)
        + ' ' + digits.slice(8, 10) + ':' + digits.slice(10, 12) + ':' + digits.slice(12, 14);
    } else if (digits.length >= 8) {
      paidAt = digits.slice(0, 4) + '-' + digits.slice(4, 6) + '-' + digits.slice(6, 8);
    }
    return {
      qr: s.slice(0, 500),
      terminalId: t.slice(0, 40),
      receiptNo: r.slice(0, 40),
      fiscalSign: sig.slice(0, 40),
      paidAt,
      plate: this.openPlate,
      merchant: '',
      amount: null,
      items: [],
      ofdOk: false,
      ofdPending: true,
      ofdNote: 'Chek saqlandi. OFD dan o‘qilmoqda…'
    };
  },

  cardBadge(r) {
    if (!r) return '';
    if (r.cardNumber) return String(r.cardNumber);
    if (r.cardLast4) return '•••• ' + String(r.cardLast4);
    return '';
  },

  /* OFD/OCR kartasi yo'q yoki park bilan mos emas */
  needsCard(r) {
    if (!r || !r.ofdOk) return false;
    const isCard = r.cardTotal > 0 || r.payMethod === 'Bank kartasi' || r.cardType;
    if (!isCard) return false;
    if (r.cardMatch === 'mismatch') return true;
    if (r.cardLast4 || r.cardNumber) return false;
    return true; // OFD bermadi — qog‘oz OCR kerak
  },

  cardMatchBadge(r) {
    if (!r) return '';
    if (r.cardMatch === 'ok') return '<span class="chek-card-match ok">✓ Chek kartasi park kartasi bilan mos</span>';
    if (r.cardMatch === 'mismatch') return '<span class="chek-card-match bad">⚠ Chekdagi karta park kartasiga mos emas — boshqa karta!</span>';
    if (r.cardMatch === 'ofd_missing' && r.fleetCardLast4) {
      return '<span class="chek-card-match warn">OFD bermadi — qog‘oz OCR (park: •••• ' + this.esc(r.fleetCardLast4) + ')</span>';
    }
    if (r.cardMatch === 'ofd_missing') {
      return '<span class="chek-card-match warn">OFD bermadi — qog‘ozdan avtomatik o‘qiladi</span>';
    }
    if (r.cardMatch === 'fleet_missing' && r.cardLast4) {
      return '<span class="chek-card-match warn">Parkda karta yo‘q — Boshqaruvga kiriting</span>';
    }
    return '';
  },

  extractCardFromText(text) {
    const s = String(text || '');
    if (!s) return '';
    const lineRe = /(?:karta|card|pan|humo|uzcard|visa|mastercard|pl\.?\s*karta)/i;
    const maskOnLine = /(?:(\d{4})\s*)?[*\u2022•xX.]{2,8}\s*(\d{4})/gi;
    const lines = s.split(/[\r\n]+/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!lineRe.test(line)) continue;
      // Maska ustun — yil/vaqt (2026) ni kartaga olmasin
      let first4 = '';
      let last4 = '';
      let mm;
      maskOnLine.lastIndex = 0;
      while ((mm = maskOnLine.exec(line))) {
        if (mm[1]) first4 = mm[1];
        last4 = mm[2] || '';
      }
      if (last4) return last4;
      const bare = line.match(/(?:karta|card|pan)\s*[:№]?\s*(\d{4})\b/i);
      if (bare) return bare[1];
    }
    const blockRe = /(?:karta|card|pan|humo|uzcard|visa|mastercard|pl\.?\s*karta)[^0-9\n]{0,40}((?:\d{4}|\*{4}|X{4}|•{4})(?:\s*(?:\d{4}|\*{4}|X{4}|•{4})){1,4})/ig;
    let bm;
    let lastBlock = '';
    while ((bm = blockRe.exec(s))) {
      const chunk = String(bm[1] || '');
      if (!/[*•xX]/i.test(chunk)) continue;
      const groups = chunk.match(/\d{4}/g);
      if (groups && groups.length) lastBlock = groups[groups.length - 1];
    }
    if (lastBlock) return lastBlock;
    const maskRe = /(?:(?:\d{4})\s*[*\u2022•xX.]{2,8}\s*(\d{4})|(?:[*•xX]{4}|XXXX)\s*(\d{4}))/gi;
    let m;
    let last = '';
    while ((m = maskRe.exec(s))) last = m[1] || m[2] || '';
    return last || '';
  },

  loadTesseract() {
    if (window.Tesseract) return Promise.resolve();
    if (this._tessLoad) return this._tessLoad;
    this._tessLoad = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('OCR yuklanmadi'));
      document.head.appendChild(s);
    });
    return this._tessLoad;
  },

  async ocrPaperText(dataUrl) {
    if (!dataUrl) return '';
    try {
      await this.loadTesseract();
      const res = await window.Tesseract.recognize(dataUrl, 'eng', {
        logger: function () {},
        tessedit_pageseg_mode: '6'
      });
      return String((res && res.data && res.data.text) || '')
        .replace(/[ \t]+/g, ' ')
        .trim()
        .slice(0, 2000);
    } catch (e) {
      return '';
    }
  },

  captureVideoShot(video) {
    try {
      const v = video;
      if (!v || v.readyState < 2) return '';
      const vw = v.videoWidth || 0;
      const vh = v.videoHeight || 0;
      if (vw < 40 || vh < 40) return '';
      const c = document.createElement('canvas');
      const max = 1200;
      const sc = Math.min(1, max / Math.max(vw, vh));
      c.width = Math.max(1, Math.round(vw * sc));
      c.height = Math.max(1, Math.round(vh * sc));
      const ctx = c.getContext('2d');
      if (!ctx) return '';
      ctx.drawImage(v, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.82);
    } catch (e) {
      return '';
    }
  },

  async fileToDataUrl(file) {
    return new Promise((resolve) => {
      try {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => resolve('');
        reader.readAsDataURL(file);
      } catch (e) {
        resolve('');
      }
    });
  },

  async applyOcrCardToItem(item, dataUrl) {
    if (!item || !item.id || String(item.id).indexOf('tmp') === 0) return null;
    if (!dataUrl) return null;
    if (item.cardSource === 'ofd' && item.cardLast4) return item;
    this.toast('Qog‘ozdan karta o‘qilmoqda…');
    const text = await this.ocrPaperText(dataUrl);
    if (!text) {
      this.toast('OCR ishlamadi — chekni yorug‘roq qilib qayta skanerlang');
      return null;
    }
    const last4 = this.extractCardFromText(text);
    if (!last4) {
      this.toast('Qog‘ozda karta raqami topilmadi — butun chekni kadrga oling');
      return null;
    }
    try {
      const d = await vmApi('/api/office/cheks/update', {
        method: 'POST',
        body: JSON.stringify({
          id: item.id,
          fromOcr: true,
          ocrText: text
        })
      });
      if (d.item) {
        this.applyItems([d.item].concat(Array.isArray(d.items) ? d.items : []));
        if (d.item.cardMatch === 'mismatch') {
          this.toast('⚠ OCR: chek kartasi park bilan mos emas!');
        } else if (d.item.cardMatch === 'ok') {
          this.toast('✓ OCR: chek kartasi park bilan mos');
        } else {
          this.toast('OCR: karta o‘qildi •••• ' + String(d.item.cardLast4 || last4));
        }
        return d.item;
      }
    } catch (e) {
      this.toast((e && e.message) || 'OCR karta saqlanmadi');
    }
    return null;
  },

  hasOfdGps(r) {
    if (!r) return false;
    const lat = Number(r.ofdLat);
    const lng = Number(r.ofdLng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
    if (Math.abs(lat) < 0.5 && Math.abs(lng) < 0.5) return false;
    return lat >= 37 && lat <= 46 && lng >= 55 && lng <= 74;
  },

  placeMapsHref(r) {
    if (this.hasOfdGps(r)) {
      const lat = Number(r.ofdLat);
      const lng = Number(r.ofdLng);
      // Yandex — Soliq OFD dagi xarita bilan bir xil, lekin TO‘G‘RI nuqta
      return 'https://yandex.uz/maps/?ll=' + encodeURIComponent(lng + ',' + lat)
        + '&z=16&pt=' + encodeURIComponent(lng + ',' + lat) + '&l=map';
    }
    const addr = String((r && r.address) || '').trim();
    if (addr) return 'https://yandex.uz/maps/?text=' + encodeURIComponent(addr);
    return '';
  },

  /** OFD Soliq dagi kabi interaktiv Yandex xarita — lekin 0.0 emas, haqiqiy GPS. */
  placeBlockHtml(r, opts) {
    const addr = String((r && r.address) || '').trim();
    const maps = this.placeMapsHref(r);
    if (!addr && !this.hasOfdGps(r)) return '';
    const top = !!(opts && opts.top);
    let mapBox = '';
    if (this.hasOfdGps(r)) {
      const lat = Number(r.ofdLat);
      const lng = Number(r.ofdLng);
      const widget =
        'https://yandex.uz/map-widget/v1/?ll=' + encodeURIComponent(lng + ',' + lat)
        + '&z=16&pt=' + encodeURIComponent(lng + ',' + lat) + '&l=map';
      const staticImg =
        'https://static-maps.yandex.ru/1.x/?lang=uz_UZ'
        + '&ll=' + encodeURIComponent(lng + ',' + lat)
        + '&size=450,240&z=16&l=map'
        + '&pt=' + encodeURIComponent(lng + ',' + lat + ',pm2rdm');
      mapBox = `<div class="chek-place-map-wrap">
        <iframe class="chek-place-iframe" title="Zapravka xaritasi" loading="lazy"
          src="${this.esc(widget)}" width="100%" height="260" allowfullscreen style="border:0"></iframe>
        <noscript><a class="chek-place-map" href="${this.esc(maps)}" target="_blank" rel="noopener noreferrer">
          <img src="${this.esc(staticImg)}" alt="Zapravka xaritasi" width="450" height="240">
        </a></noscript>
      </div>
      <div class="chek-place-actions">
        <a class="chek-place-open" href="${this.esc(maps)}" target="_blank" rel="noopener noreferrer">Yandex xaritada ochish</a>
        <a class="chek-place-open" href="https://maps.google.com/?q=${encodeURIComponent(lat + ',' + lng)}" target="_blank" rel="noopener noreferrer">Google Maps</a>
      </div>`;
    } else if (maps) {
      mapBox = `<a class="chek-place-map chek-place-map-link" href="${this.esc(maps)}" target="_blank" rel="noopener noreferrer">📍 Manzilni xaritada ko‘rish</a>`;
    }
    const gpsLine = this.hasOfdGps(r)
      ? `<div class="chek-place-gps">${this.esc(Number(r.ofdLat).toFixed(5) + ', ' + Number(r.ofdLng).toFixed(5))}</div>`
      : '';
    const note = top
      ? `<div class="chek-place-note">Soliq OFD xaritasi ba’zan bo‘sh (GPS 0.0). Bu yerda to‘g‘ri joylashuv.</div>`
      : '';
    return `<div class="chek-place${top ? ' is-top' : ''}">
      ${note}
      ${addr ? `<div class="chek-place-addr">${maps ? `<a href="${this.esc(maps)}" target="_blank" rel="noopener noreferrer">${this.esc(addr)}</a>` : this.esc(addr)}</div>` : ''}
      ${mapBox}
      ${gpsLine}
    </div>`;
  },

  preferRow(old, neu) {
    if (!old) return neu;
    if (!neu) return old;
    const out = Object.assign({}, old, neu);
    const keys = ['amount', 'merchant', 'inn', 'items', 'address', 'cardType', 'cardNumber', 'cardLast4', 'cardSource', 'fleetCard', 'fleetCardLast4', 'cardMatch', 'cardExpected', 'cardExpectedLast4', 'payMethod', 'kkmName', 'vatTotal', 'cardTotal', 'cashTotal', 'qr', 'terminalId', 'receiptNo', 'plate'];
    keys.forEach((k) => {
      const nv = neu[k];
      const ov = old[k];
      const empty = nv == null || nv === '' || (Array.isArray(nv) && !nv.length);
      const filled = ov != null && ov !== '' && !(Array.isArray(ov) && !ov.length);
      if (empty && filled) out[k] = ov;
    });
    const neuGps = this.hasOfdGps(neu);
    const oldGps = this.hasOfdGps(old);
    if (neuGps) {
      out.ofdLat = neu.ofdLat;
      out.ofdLng = neu.ofdLng;
      if (neu.ofdGpsSource) out.ofdGpsSource = neu.ofdGpsSource;
    } else if (oldGps) {
      out.ofdLat = old.ofdLat;
      out.ofdLng = old.ofdLng;
      if (old.ofdGpsSource) out.ofdGpsSource = old.ofdGpsSource;
    } else {
      out.ofdLat = null;
      out.ofdLng = null;
      delete out.ofdGpsSource;
    }
    if (old.ofdOk && !neu.ofdOk) {
      out.ofdOk = true;
      out.ofdPending = false;
      if (old.ofdNote) out.ofdNote = old.ofdNote;
    }
    return out;
  },

  applyItems(next) {
    if (!Array.isArray(next)) return false;
    if (!this.seenIds) this.seenIds = new Set();
    if (!this.deletedIds) this.deletedIds = new Set();
    const byId = new Map();
    (this.items || []).forEach((x) => {
      if (x && x.id && !this.deletedIds.has(String(x.id))) byId.set(String(x.id), x);
    });
    next.forEach((x) => {
      if (!x || !x.id) return;
      const id = String(x.id);
      if (this.deletedIds.has(id)) return;
      byId.set(id, this.preferRow(byId.get(id), x));
      this.seenIds.add(id);
    });
    const merged = Array.from(byId.values()).sort((a, b) => {
      const ta = String(a.paidAt || a.createdAt || '');
      const tb = String(b.paidAt || b.createdAt || '');
      return tb.localeCompare(ta);
    });
    const sig = merged.map((x) => [x.id, x.ofdOk, x.amount, x.merchant].join(':')).join('|');
    const prev = (this.items || []).map((x) => [x.id, x.ofdOk, x.amount, x.merchant].join(':')).join('|');
    this.items = merged;
    merged.forEach((x) => {
      if (x && x.ofdOk) this.rememberTerminal(x.plate, x.terminalId);
    });
    if (this.paperItem) {
      const freshPaper = merged.find((x) => String(x.id) === String(this.paperItem.id));
      if (freshPaper && (freshPaper.ofdOk !== this.paperItem.ofdOk || freshPaper.amount !== this.paperItem.amount || freshPaper.merchant !== this.paperItem.merchant)) {
        this.paperItem = freshPaper;
        this.openPaper(freshPaper, this.paperFromScan, this.paperDup);
      }
    }
    return sig !== prev;
  },

  async load(fromPoll) {
    try {
      this._loadBusy = true;
      let d;
      try {
        d = await vmApi('/api/office/cheks');
      } finally {
        this._loadBusy = false;
      }
      const next = Array.isArray(d.items) ? d.items : [];
      const first = this.seenIds == null;
      if (first) this.seenIds = new Set();
      const fresh = (!first && fromPoll && !this._busy && !this.scanning)
        ? next.filter((x) => x.id && !this.seenIds.has(String(x.id)))
        : [];
      const changed = this.applyItems(next);
      if (fresh.length) {
        const row = this.items.find((x) => String(x.id) === String(fresh[0].id)) || fresh[0];
        this.openPlate = row.plate || this.openPlate;
        if (row.id != null) {
          this.selectedId = String(row.id);
          this.highlightId = row.id;
        }
        this.pingLive(row);
        this._renderSig = '';
        this.render();
        this.flash();
        this.beep();
        this.openPaper(row, true, false);
        return;
      }
      if (fromPoll) this.kickPending();
      if (fromPoll && !changed && !first) return;
    } catch (e) {
      if (!fromPoll) this.items = [];
    }
    this.render();
    if (!fromPoll) this.kickPending(true);
  },

  pingLive(row) {
    const d = this.driverOf(row && row.plate);
    const who = (d.shortName || d.fullName || row.plate || 'Mashina').trim();
    this.lastPing = who + ' · yangi chek tushdi';
    const live = document.getElementById('chek-live-text');
    if (live) live.textContent = this.lastPing;
  },

  isDriverUser() {
    return !!(window.VM_USER && window.VM_USER.role === 'driver');
  },

  driverPlate() {
    return String((window.VM_USER && window.VM_USER.car) || '').trim();
  },

  renderPeriodBar(ym, day) {
    const host = document.getElementById('chek-period');
    if (!host) return;
    const title = this.monthTitle(ym);
    const label = this.periodLabel(ym, day);
    const today = this.todayStr();
    const withData = this.daysWithData(ym);
    const m = String(ym).match(/^(\d{4})-(\d{2})$/);
    const yNum = m ? Number(m[1]) : new Date().getFullYear();
    const mNum = m ? Number(m[2]) - 1 : new Date().getMonth();
    const firstDow = new Date(yNum, mNum, 1).getDay();
    const offset = firstDow === 0 ? 6 : firstDow - 1;
    const daysIn = new Date(yNum, mNum + 1, 0).getDate();
    let grid = '';
    for (let i = 0; i < offset; i++) grid += '<div class="cal-day cal-day-empty"></div>';
    for (let d = 1; d <= daysIn; d++) {
      const ds = ym + '-' + String(d).padStart(2, '0');
      const fut = ds > today;
      let cls = 'cal-day';
      if (fut) cls += ' cal-day-future';
      else if (ds === today) cls += ' is-today';
      if (withData.has(ds)) cls += ' has-data';
      if (day && ds === day) cls += ' active';
      const tip = withData.has(ds) ? (ds + ' · chek bor') : ds;
      grid += fut
        ? `<div class="${cls}" title="${this.esc(tip)}">${d}</div>`
        : `<button type="button" class="${cls}" data-chek-day="${ds}" title="${this.esc(tip)}">${d}</button>`;
    }
    const dayCount = withData.size;
    const dayStats = day ? this.stats(this.items, ym, day) : null;
    const statusText = day
      ? (dayStats.monthCount ? (dayStats.monthCount + ' chek') : 'Chek yo‘q')
      : (dayCount + ' kun');
    const statusCls = day
      ? (dayStats.monthCount ? 'chip chip-green' : 'chip chip-gray')
      : 'chip chip-blue';
    host.innerHTML = `
      <div class="chek-cal-card">
        <div class="chek-cal-head">
          <h3>Kalendar</h3>
          <span class="${statusCls}" id="chek-cal-count">${this.esc(statusText)}</span>
        </div>
        <div class="cal-nav">
          <button type="button" id="chek-period-prev" title="Oldingi oy">&lt;</button>
          <span id="chek-cal-month-label">${this.esc(title.toUpperCase())}</span>
          <button type="button" id="chek-period-next" title="Keyingi oy">&gt;</button>
        </div>
        <div class="chek-cal-body">
          <div class="cal-week-labels">
            <span>Du</span><span>Se</span><span>Ch</span><span>Pa</span><span>Ju</span><span>Sh</span><span>Ya</span>
          </div>
          <div class="cal-grid" id="chek-cal-grid">${grid}</div>
        </div>
        <div class="cal-selected-box chek-cal-selected">
          <span id="chek-cal-selected-label">${this.esc(day ? label : ('Butun oy · ' + title))}</span>
          <div class="chek-cal-selected-acts" style="flex-wrap:wrap;gap:6px">
            <button type="button" class="btn btn-light btn-sm" id="chek-period-now">Bugun</button>
            <button type="button" class="btn btn-outline btn-sm" id="chek-cal-month" ${day ? '' : 'disabled'}>Butun oy</button>
            ${this.isDriverUser() ? '' : '<button type="button" class="btn btn-outline btn-sm" id="chek-refresh-all" style="flex:1 1 100%" title="Eski cheklarni Soliq OFD dan qayta tekshirish (karta va GPS)">OFD yangilash</button>'}
          </div>
        </div>
      </div>`;
    const sub = document.querySelector('#chek-top-title .tb-sub');
    if (sub) sub.textContent = 'Zapravka cheklari · ' + label + ' · hisobotga ta’sir qilmaydi';
  },

  render() {
    const fleet = document.getElementById('chek-fleet');
    const view = document.getElementById('chek-car-view');
    const totals = document.getElementById('chek-totals');
    const meta = document.getElementById('chek-board-meta');
    if (!fleet || !view) return;
    const allDrivers = this.drivers();
    const ym = this.currentYm();
    const day = this.currentDay();
    const label = this.periodLabel(ym, day);
    const all = this.stats(this.items, ym, day);
    // Kun tanlanganda — faqat shu kunda cheki bor mashinalar; oy bo‘yicha — hammasi.
    const rows = day
      ? allDrivers.filter((d) => this.forPlatePeriod(d.car || '', ym, day).length > 0)
      : allDrivers;
    const sig = [ym, day, this.openPlate, this.selectedId, this.highlightId, allDrivers.length, rows.length, this.items.map((x) => [x.id, x.ofdOk, x.amount, x.merchant, x.cardLast4, x.cardType, x.ofdLat].join(':')).join(',')].join('|');
    if (sig === this._renderSig) return;
    this._renderSig = sig;
    this.renderPeriodBar(ym, day);
    if (meta) {
      meta.textContent = all.monthCount
        ? (all.monthCount + ' chek · ' + label + ' · ' + (this.money(all.monthSum) || '0 so‘m'))
        : (label + ' · chek yo‘q');
    }
    if (totals) {
      totals.innerHTML = `
        <div class="chek-tot chek-tot-cars">
          <span class="chek-tot-k">${day ? 'Chekli mashina' : 'Park'}</span>
          <b>${day ? rows.length : allDrivers.length}</b>
          <em>${day ? this.esc(label) : (allDrivers.length + ' mashina')}</em>
        </div>
        <div class="chek-tot chek-tot-count">
          <span class="chek-tot-k">Cheklar</span>
          <b>${all.monthCount}</b>
          <em>${this.esc(label)}</em>
        </div>
        <div class="chek-tot chek-tot-sum">
          <span class="chek-tot-k">Jami summa</span>
          <b>${this.money(all.monthSum) || '0 so‘m'}</b>
          <em>${this.esc(label)}</em>
        </div>`;
    }
    if (this.isDriverUser()) {
      const dp = this.driverPlate();
      if (dp) this.openPlate = dp;
    }
    const open = this.openPlate;
    document.body.classList.toggle('page-chek-car', !!open);
    if (open) {
      fleet.hidden = true;
      view.hidden = false;
      if (totals) totals.hidden = true;
      this.renderCar(view, open, ym, day);
      return;
    }
    fleet.hidden = false;
    view.hidden = true;
    view.innerHTML = '';
    if (totals) totals.hidden = false;
    if (!allDrivers.length) {
      fleet.innerHTML = '<div class="chek-empty">Mashinalar ro‘yxati topilmadi.</div>';
      return;
    }
    if (day && !rows.length) {
      fleet.innerHTML = `<div class="chek-fleet-h">
          <div>
            <strong>Mashinalar</strong>
            <span>${this.esc(label)} · chek kiritilmagan</span>
          </div>
          <b>0</b>
        </div>
        <div class="chek-empty">Bu kunda hech qaysi mashinaga chek kiritilmagan. Boshqa kun tanlang yoki QR / qo‘lda kiritish bilan qo‘shing.</div>`;
      return;
    }
    const headSub = day
      ? (rows.length + ' mashinada chek bor · ' + label)
      : (rows.filter((d) => this.forPlatePeriod(d.car || '', ym, '').length > 0).length + ' tasida chek bor · ' + label);
    fleet.innerHTML = `<div class="chek-fleet-h">
        <div>
          <strong>${day ? 'Chekli mashinalar' : 'Mashinalar'}</strong>
          <span>${this.esc(headSub)}</span>
        </div>
        <b>${rows.length}</b>
      </div>` + rows.map((d, i) => {
      const plate = d.car || '';
      const list = this.forPlatePeriod(plate, ym, day);
      const st = this.stats(this.forPlate(plate), ym, day);
      const last = list[0];
      const photo = typeof fleetPhotoHtml === 'function' ? fleetPhotoHtml(plate, 'fb-photo') : '';
      const model = typeof fleetModelOf === 'function' ? fleetModelOf(plate) : '';
      const minfo = model && window.FLEET_MODELS ? window.FLEET_MODELS[model] : null;
      const name = d.shortName || d.fullName || '—';
      const lastLine = last
        ? (this.moneyOrWait(last.amount) + ' · ' + this.when(last))
        : ('Hali chek yo‘q · ' + label);
      const has = st.monthCount > 0;
      return `<button type="button" class="chek-card${has ? ' has-chek' : ' is-empty'}" data-plate="${this.esc(plate)}">
        <span class="chek-n">${i + 1}</span>
        <span class="fb-thumb${minfo ? ' cls-' + minfo.cls : ''}">${photo}</span>
        <span class="chek-who">
          <b>${this.esc(name)}</b>
          <em class="font-mono">${this.esc(plate)}</em>
          <i class="chek-last">${this.esc(lastLine)}</i>
        </span>
        <span class="chek-sum">
          <strong>${this.money(st.monthSum) || '0 so‘m'}</strong>
          <small>${has ? (st.monthCount + ' chek') : 'chek yo‘q'}</small>
        </span>
        <span class="chek-go" aria-hidden="true">›</span>
      </button>`;
    }).join('');
  },

  ensureSelected(list) {
    if (!list || !list.length) {
      this.selectedId = '';
      return null;
    }
    const want = String(this.selectedId || this.highlightId || '');
    let row = want ? list.find((x) => String(x.id) === want) : null;
    if (!row) row = list[0];
    this.selectedId = row && row.id != null ? String(row.id) : '';
    return row;
  },

  previewPaneHtml(row) {
    if (!row) {
      return `<div class="chek-preview-empty">
        <div class="chek-preview-empty-ico" aria-hidden="true">№</div>
        <b>Chek tanlang</b>
        <p>Chapdagi ro‘yxatdan chekni bosing — bu yerda fiskal qog‘oz ko‘rinishi ochiladi.</p>
      </div>`;
    }
    const isDrv = this.isDriverUser();
    return `<div class="chek-paper chek-paper-inline">${this.paperHtml(row, true)}</div>
      <div class="chek-preview-actions">
        <button type="button" class="btn btn-gold chek-act-pdf" data-id="${this.esc(row.id)}">PDF yuklab olish</button>
        ${isDrv ? '' : `<button type="button" class="btn btn-outline chek-act-edit" data-id="${this.esc(row.id)}">Tahrirlash</button>
        <button type="button" class="btn btn-outline chek-act-del" data-id="${this.esc(row.id)}">O‘chirish</button>`}
      </div>`;
  },

  renderCar(view, plate, ym, day) {
    const d = this.driverOf(plate);
    const dayKey = day == null ? this.currentDay() : day;
    const allList = this.forPlate(plate);
    const list = this.forPlatePeriod(plate, ym, dayKey);
    const st = this.stats(allList, ym, dayKey);
    const selected = this.ensureSelected(list);
    const photo = typeof fleetPhotoHtml === 'function' ? fleetPhotoHtml(plate, 'fb-photo') : '';
    const model = typeof fleetModelOf === 'function' ? fleetModelOf(plate) : '';
    const minfo = model && window.FLEET_MODELS ? window.FLEET_MODELS[model] : null;
    const name = d.shortName || d.fullName || '—';
    const title = this.periodLabel(ym, dayKey);
    const rows = list.length
      ? `<ul class="chek-list">${list.map(r => this.miniHtml(r)).join('')}</ul>`
      : `<div class="chek-empty">${this.esc(title)} uchun chek yo‘q. Boshqa kun/oy tanlang yoki QR / qo‘lda kiritish bilan qo‘shing.</div>`;
    const isDrv = this.isDriverUser();
    view.innerHTML = `
      ${isDrv ? '' : '<button type="button" class="chek-back" id="chek-back">← Mashinalar</button>'}
      <div class="chek-car-toolbar">
        <div class="chek-car-head">
          <span class="fb-thumb${minfo ? ' cls-' + minfo.cls : ''}">${photo}</span>
          <span class="chek-who">
            <b>${this.esc(name)}</b>
            <em class="font-mono">${this.esc(plate)}</em>
          </span>
        </div>
        <div class="chek-stats">
          <div class="chek-stat"><span>${this.esc(title)} · cheklar</span><b>${st.monthCount}</b></div>
          <div class="chek-stat"><span>${this.esc(title)} · summa</span><b>${this.money(st.monthSum) || '0 so‘m'}</b></div>
        </div>
        <div class="chek-actions-col">
          <button type="button" class="btn btn-gold chek-add-btn" id="chek-add">QR skaner — kamera o‘zi o‘qiydi</button>
          <button type="button" class="btn btn-outline chek-manual-btn" id="chek-manual-open">Qo‘lda kiritish — Chek № / FB</button>
        </div>
      </div>
      <div class="chek-workspace">
        <div class="chek-col-list">
          <div class="chek-col-h">${this.esc(title)} · cheklar <b>${list.length}</b></div>
          ${rows}
        </div>
        <div class="chek-col-preview">
          <div class="chek-col-h">Chek ko‘rinishi <b>${selected ? (this.money(selected.amount) || 'OFD') : '—'}</b></div>
          <div class="chek-preview-stage" id="chek-preview">${this.previewPaneHtml(selected)}</div>
        </div>
      </div>`;
  },

  miniHtml(r) {
    const kind = this.ofdKind(r);
    const id = this.esc(r.id);
    const neu = this.highlightId && String(this.highlightId) === String(r.id);
    const active = this.selectedId && String(this.selectedId) === String(r.id);
    const mer = r.merchant || r.kkmName || '';
    const amt = this.money(r.amount);
        const cardStr = this.cardBadge(r);
        const cardTag = cardStr ? (' · ' + (r.cardType ? r.cardType + ' ' : '') + cardStr) : '';
        const noCard = this.needsCard(r);
        const cardWarn = noCard
          ? `<i class="chek-pill chek-pill-nocard" title="Karta raqami kiritilmagan — skanerlangan chek o'zinikimi?">⚠ Karta raqami yo'q</i>`
          : '';
        return `<li class="chek-mini-wrap${neu ? ' is-new' : ''}${active ? ' is-active' : ''}${kind === 'ok' ? ' is-ok' : ' is-wait'}${noCard ? ' no-card' : ''}">
      <button type="button" class="chek-mini" data-id="${id}">
        <div class="chek-mini-h">
          <b>${this.esc(amt || 'OFD dan olinmoqda')}</b>
          <small>${this.esc(this.when(r))}</small>
        </div>
        ${mer ? `<em>${this.esc(mer)}</em>` : ''}
        ${r.address ? `<small class="chek-mini-addr">${this.esc(r.address)}</small>` : ''}
        <span>Chek № ${this.esc(r.receiptNo || '—')}${r.terminalId ? ' · ' + this.esc(r.terminalId) : ''}${this.esc(cardTag)}</span>
        <i class="chek-pill ${kind}">${this.esc(this.ofdLabel(r))}</i>
        ${cardWarn}
      </button>
      <div class="chek-mini-acts">
        <button type="button" class="chek-act chek-act-pdf" data-id="${id}">PDF</button>
        ${this.isDriverUser() ? '' : `<button type="button" class="chek-act chek-act-edit" data-id="${id}">Tahrirlash</button>
        <button type="button" class="chek-act chek-act-del" data-id="${id}">O‘chirish</button>`}
      </div>
    </li>`;
  },

  pdfTxt(s) {
    let t = String(s == null ? '' : s);
    if (typeof uzLatin === 'function') t = uzLatin(t);
    return t
      .replace(/№/g, 'No')
      .replace(/[‘’`´]/g, "'")
      .replace(/[“”«»]/g, '"')
      .replace(/[—–]/g, '-')
      .replace(/•/g, '*')
      .replace(/·/g, '|')
      .replace(/…/g, '...')
      .replace(/×/g, 'x')
      .replace(/[^\x20-\x7E]/g, '');
  },

  async ensureJsPdf() {
    const getLib = () => (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
    let JsPDF = getLib();
    if (!JsPDF && typeof ensureJsPdfLib === 'function') {
      try { await ensureJsPdfLib(); } catch (e) {}
      JsPDF = getLib();
    }
    if (!JsPDF) {
      await new Promise((resolve) => {
        const s = document.createElement('script');
        s.src = 'https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js';
        const timer = setTimeout(resolve, 6000);
        s.onload = () => { clearTimeout(timer); resolve(); };
        s.onerror = () => { clearTimeout(timer); resolve(); };
        document.head.appendChild(s);
      });
      JsPDF = getLib();
    }
    if (!JsPDF) throw new Error('PDF moduli yuklanmadi. Internetni tekshiring yoki Ctrl+F5 qiling.');
    return JsPDF;
  },

  /** Server QR (sitedagi qog‘oz chek bilan bir xil manba) → PNG dataURL. Zaxira: canvas / QR kutubxona. */
  async getQrDataUrl(qrUrl, qrId) {
    if (!qrUrl) return '';
    try {
      const url = '/api/office/cheks/qr?s=5&id=' + encodeURIComponent(String(qrId || '').slice(0, 40))
        + '&data=' + encodeURIComponent(qrUrl);
      const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
      if (res.ok) {
        const blob = await res.blob();
        if (blob && blob.size > 40) {
          const dataUrl = await new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result || ''));
            fr.onerror = () => reject(fr.error || new Error('QR o‘qilmadi'));
            fr.readAsDataURL(blob);
          });
          if (dataUrl.indexOf('data:image/png') === 0) return dataUrl;
        }
      }
    } catch (_) {}
    try {
      const canvases = document.querySelectorAll('canvas.chek-ofd-qr[data-qrurl]');
      for (let i = 0; i < canvases.length; i++) {
        if (canvases[i].getAttribute('data-qrurl') === qrUrl && canvases[i].width > 20) {
          return canvases[i].toDataURL('image/png');
        }
      }
    } catch (_) {}
    try {
      await Promise.race([
        this.loadQrDrawLib(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000))
      ]);
      if (window.QRCode && typeof window.QRCode.toCanvas === 'function') {
        const c = document.createElement('canvas');
        await window.QRCode.toCanvas(c, qrUrl, { width: 240, margin: 1, color: { dark: '#000000', light: '#ffffff' } });
        return c.toDataURL('image/png');
      }
    } catch (_) {}
    return '';
  },

  /** Chek PDF — sitedagi qog‘oz chek (paperHtml) bilan bir xil tuzilish, 80mm kassa eni. */
  async buildPdfDoc(row) {
    const JsPDF = await this.ensureJsPdf();
    const T = (s) => this.pdfTxt(s);
    const W = 80;
    const M = 5;
    const CW = W - M * 2;
    const INK = [27, 36, 48];
    const MUTED = [71, 85, 105];
    const GREEN = [15, 122, 62];
    const AMBER = [154, 91, 0];
    const d = this.driverOf(row.plate) || {};
    const merchant = row.merchant || row.kkmName || '';
    const kind = this.ofdKind(row);
    const confirmed = !!row.ofdOk || (row.amount != null && row.amount !== '');
    const pillTxt = this.ofdLabel(row);
    const ofdLink = this.ofdLinkOf(row);
    const qrImg = ofdLink
      ? await this.getQrDataUrl(ofdLink, row.id || row.fiscalSign || row.receiptNo)
      : '';
    const items = (row.items || []).filter((it) => it && it.name).slice(0, 16);
    const vatN = row.vatTotal != null && Number(row.vatTotal) > 0 ? Number(row.vatTotal) : null;
    const cardN = row.cardTotal != null && Number(row.cardTotal) > 0 ? Number(row.cardTotal) : null;
    const cashN = row.cashTotal != null && Number(row.cashTotal) > 0 ? Number(row.cashTotal) : null;
    const cardStr = this.cardBadge(row) || '';
    const payName = row.cardType || row.payMethod || (cardN ? 'PL.KARTA' : (cashN ? 'NAQD' : ''));
    const payLeft = cardN
      ? ('PL.KARTA so\'m' + (row.cardType ? ' · ' + row.cardType : '') + (cardStr ? ' · ' + cardStr : ''))
      : 'NAQD so\'m';
    const payVal = cardN || cashN;
    const fleet4 = String(row.fleetCardLast4 || row.cardExpectedLast4 || '').trim();
    const fleetMask = String(row.fleetCard || row.cardExpected || (fleet4 ? ('**** ' + fleet4) : '')).trim();
    const cardVal = ((row.cardType || '') + (cardStr ? (row.cardType ? ' · ' : '') + cardStr : '')).trim();
    const meta = [
      ['Mashina', row.plate],
      ['Haydovchi', d.shortName || d.fullName],
      ['STIR', row.inn],
      ['Terminal', row.terminalId],
      ['KKM', row.kkmName],
      ['Chek No', row.receiptNo],
      ['FB', row.fiscalSign],
      ['Karta (chek)', cardVal],
      ['Park kartasi', fleetMask]
    ].filter((p) => p[1]).map((p) => [p[0], String(p[1])]);
    if (this.hasOfdGps(row)) {
      meta.push(['Zapravka GPS', Number(row.ofdLat).toFixed(5) + ', ' + Number(row.ofdLng).toFixed(5)]);
    }
    const lh = (size) => size * 0.44;

    const render = (doc, totalH) => {
      const F = (style, size) => {
        doc.setFont('courier', style || 'normal');
        if (size) doc.setFontSize(size);
      };
      const ink = () => doc.setTextColor(INK[0], INK[1], INK[2]);
      const col = (c) => doc.setTextColor(c[0], c[1], c[2]);
      const measure = (txt, style, size) => {
        F(style, size);
        return doc.getTextWidth(txt);
      };
      const dash = (yy) => {
        doc.setDrawColor(183, 192, 204);
        doc.setLineWidth(0.22);
        try { doc.setLineDashPattern([1, 0.9], 0); } catch (_) {}
        doc.line(M, yy, W - M, yy);
        try { doc.setLineDashPattern([], 0); } catch (_) {}
      };
      const teeth = (yy, apexDown) => {
        doc.setFillColor(223, 230, 238);
        for (let x = 0; x < W; x += 3) {
          doc.triangle(x, yy, x + 3, yy, x + 1.5, apexDown ? yy + 2 : yy - 2, 'F');
        }
      };
      const center = (s, yy, size, style, c) => {
        F(style || 'normal', size);
        col(c || INK);
        const lines = doc.splitTextToSize(T(s), CW);
        doc.text(lines, W / 2, yy, { align: 'center' });
        return yy + lines.length * lh(size);
      };
      // Chap (yorliq) va o‘ng (qiymat) — bir qatorda; sig‘masa chapi qisqartiriladi
      const lr = (left, right, yy, size) => {
        let l = T(left);
        const r = T(right);
        const rW = measure(r, 'bold', size);
        if (measure(l, 'normal', size) + rW > CW - 2) {
          let cut = l;
          while (cut.length > 3 && measure(cut + '..', 'normal', size) + rW > CW - 2) {
            cut = cut.slice(0, -1);
          }
          l = cut.replace(/\s+$/, '') + '..';
        }
        F('normal', size);
        col(MUTED);
        doc.text(l, M, yy);
        F('bold', size);
        ink();
        doc.text(r, W - M, yy, { align: 'right' });
        return yy + lh(size) + 1.2;
      };

      if (totalH) {
        doc.setFillColor(255, 254, 248);
        doc.rect(0, 0, W, totalH, 'F');
        teeth(0, true);
      }

      let y = 9;
      y = center(row.cardType || row.payMethod || 'UZCARD', y, 13, 'bold', [26, 79, 160]);
      if (merchant) y = center(merchant, y + 1, 9.5, 'bold');
      if (row.address) y = center(row.address, y + 0.6, 7.2, 'normal', MUTED);
      y += 2;
      const whenTxt = this.when(row);
      if (whenTxt && whenTxt !== '—') y = lr('Sanasi', whenTxt, y, 8);
      y += 1.5;
      y = center('To‘lov qilish', y, 8, 'bold');
      y = center(this.som(row.amount) + ' UZS', y + 0.5, 14, 'bold');
      y = center(confirmed ? 'Tasdiqlangan' : 'OFD kutilmoqda', y + 0.6, 8.5, 'bold', confirmed ? GREEN : AMBER);
      y += 2;
      dash(y);
      y += 5;

      y = center('SOTUV CHEKI', y, 10, 'bold');
      y += 2;
      dash(y);
      y += 4.5;

      if (items.length) {
        items.forEach((it) => {
          const qty = it.qty != null && it.qty !== '' ? Number(it.qty) : NaN;
          const sum = it.sum != null && it.sum !== '' ? Number(it.sum) : NaN;
          const unit = Number.isFinite(qty) && qty !== 0 && Number.isFinite(sum) ? sum / qty : NaN;
          F('bold', 8.2);
          ink();
          const nameLines = doc.splitTextToSize(T(it.name), CW);
          doc.text(nameLines, M, y);
          y += nameLines.length * lh(8.2) + 0.8;
          if (Number.isFinite(qty) && Number.isFinite(unit)) {
            y = lr(String(qty) + ' x ' + this.som(unit, ''), '= ' + this.som(sum, ''), y, 8);
          } else if (Number.isFinite(sum)) {
            y = lr('', '= ' + this.som(sum), y, 8);
          }
          y += 1.6;
        });
      } else {
        y = center('Mahsulot qatori OFD dan kutilmoqda', y, 8, 'normal', MUTED) + 1;
      }
      if (vatN != null) y = lr('QQS 12.00%', '= ' + this.som(vatN), y, 8);
      y += 0.5;
      dash(y);
      y += 5.5;

      F('normal', 9);
      col(MUTED);
      doc.text('JAMI', M, y);
      F('bold', 15);
      ink();
      doc.text('= ' + this.som(row.amount), W - M, y, { align: 'right' });
      y += 7;
      if (vatN != null) y = lr('QQS qiymati', '= ' + this.som(vatN), y, 8);
      if (payVal) y = lr(payLeft, '= ' + this.som(payVal), y, 8);
      else if (payName) y = lr('To‘lov', payName + (cardStr ? ' · ' + cardStr : ''), y, 8);
      y += 0.5;
      dash(y);
      y += 5;

      meta.forEach((p) => {
        y = lr(p[0], p[1], y, 8);
      });

      y += 1.5;
      const pillW = 44;
      const pillBg = kind === 'ok' ? [229, 248, 236] : [255, 244, 214];
      doc.setFillColor(pillBg[0], pillBg[1], pillBg[2]);
      doc.roundedRect((W - pillW) / 2, y - 3.6, pillW, 5.4, 1.6, 1.6, 'F');
      F('bold', 7.4);
      col(kind === 'ok' ? GREEN : AMBER);
      doc.text(T(pillTxt).toUpperCase(), W / 2, y + 0.2, { align: 'center' });
      y += 6.5;

      if (qrImg) {
        const qS = 34;
        const qX = (W - qS) / 2;
        doc.setFillColor(255, 255, 255);
        doc.setDrawColor(213, 219, 227);
        doc.setLineWidth(0.2);
        doc.roundedRect(qX - 2, y - 1.6, qS + 4, qS + 4, 1.5, 1.5, 'FD');
        doc.addImage(qrImg, 'PNG', qX, y, qS, qS);
        y += qS + 5.5;
        y = center('Shu chekning OFD QR (fiskal tekshiruv)', y, 6.5, 'normal', MUTED);
        y += 1;
        F('normal', 5.8);
        col([29, 79, 145]);
        const linkTxt = T(ofdLink);
        const chunks = [];
        let cur = '';
        for (const ch of linkTxt) {
          if (doc.getTextWidth(cur + ch) > CW) {
            chunks.push(cur);
            cur = ch;
          } else {
            cur += ch;
          }
        }
        if (cur) chunks.push(cur);
        const shown = chunks.slice(0, 2);
        shown.forEach((ln, i) => {
          doc.text(ln, W / 2, y + i * lh(5.8), { align: 'center' });
        });
        y += shown.length * lh(5.8) + 1.5;
      }

      dash(y);
      y += 4.5;
      y = center('VaksinaMed | Zapravka cheki', y, 6.5, 'normal', [100, 110, 125]);
      y += 3;
      if (totalH) teeth(totalH, false);
      return y;
    };

    const probe = new JsPDF({ unit: 'mm', format: [W, 400], orientation: 'portrait' });
    const H = Math.ceil(render(probe, 0) + 5);
    const doc = new JsPDF({ unit: 'mm', format: [W, H], orientation: 'portrait' });
    render(doc, H);

    const plateSafe = String(row.plate || 'chek').replace(/\s+/g, '_');
    const noSafe = String(row.receiptNo || row.id || 'ofd').replace(/[^\w.-]+/g, '');
    return { doc, name: 'chek-' + plateSafe + '-' + noSafe + '.pdf' };
  },

  async downloadPdf(idOrRow) {
    const row = (idOrRow && typeof idOrRow === 'object')
      ? idOrRow
      : this.items.find((x) => String(x.id) === String(idOrRow));
    if (!row) {
      this.toast('Chek topilmadi');
      return;
    }
    try {
      this.toast('PDF tayyorlanmoqda…');
      const { doc, name } = await this.buildPdfDoc(row);
      try {
        const blob = doc.output('blob');
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          try { document.body.removeChild(a); } catch (_) {}
          try { URL.revokeObjectURL(url); } catch (_) {}
        }, 1500);
      } catch (_) {
        doc.save(name);
      }
      this.toast('PDF yuklandi');
    } catch (e) {
      this.toast((e && e.message) || 'PDF chiqmadi');
    }
  },

  paperHtml(r, forPreview) {
    const d = this.driverOf(r.plate);
    const merchant = r.merchant || r.kkmName || '';
    const items = (r.items || []).filter(it => it && it.name).slice(0, 16).map(it => {
      const qty = it.qty != null && it.qty !== '' ? Number(it.qty) : NaN;
      const sum = it.sum != null && it.sum !== '' ? Number(it.sum) : NaN;
      const unit = Number.isFinite(qty) && qty !== 0 && Number.isFinite(sum) ? (sum / qty) : NaN;
      const qtyLine = Number.isFinite(qty) && Number.isFinite(unit)
        ? `<div class="chek-p-row"><span>${this.esc(String(qty))} × ${this.esc(this.som(unit, ''))} so'm</span><b>= ${this.esc(this.som(sum, ''))}</b></div>`
        : (Number.isFinite(sum) ? `<div class="chek-p-row"><span></span><b>= ${this.esc(this.som(sum))}</b></div>` : '');
      return `<div class="chek-p-prod"><div class="chek-p-prod-n">${this.esc(it.name)}</div>${qtyLine}</div>`;
    }).join('');
    const vatN = r.vatTotal != null && Number(r.vatTotal) > 0 ? Number(r.vatTotal) : null;
    const cardN = r.cardTotal != null && Number(r.cardTotal) > 0 ? Number(r.cardTotal) : null;
    const cashN = r.cashTotal != null && Number(r.cashTotal) > 0 ? Number(r.cashTotal) : null;
    const payName = r.cardType || r.payMethod || (cardN ? 'PL.KARTA' : (cashN ? 'NAQD' : ''));
    const vat = vatN != null
      ? `<div class="chek-p-row"><span>QQS 12.00%</span><b>= ${this.esc(this.som(vatN))}</b></div>` : '';
    const cardStr = this.cardBadge(r);
    const payLine = (cardN || cashN)
      ? `<div class="chek-p-row"><span>${this.esc(cardN ? ('PL.KARTA so\'m' + (r.cardType ? (' · ' + r.cardType) : '') + (cardStr ? (' · ' + cardStr) : '')) : 'NAQD so\'m')}</span><b>= ${this.esc(this.som(cardN || cashN))}</b></div>`
      : (payName ? `<div class="chek-p-row"><span>To‘lov</span><b>${this.esc(payName + (cardStr ? (' · ' + cardStr) : ''))}</b></div>` : '');
    const vatJami = vatN != null
      ? `<div class="chek-p-row"><span>QQS qiymati</span><b>= ${this.esc(this.som(vatN))}</b></div>` : '';
    const kind = this.ofdKind(r);
    const badTerm = r.terminalId && !this.isOfdTerminal(r.terminalId);
    const warn = kind === 'ok'
      ? ''
      : `<div class="chek-p-warn">${this.esc(
        badTerm
          ? 'FM noto‘g‘ri yoki qisqa. Qog‘ozdagi FM (14 belgi, LG…/VG…/YZ…) bilan qayta kiriting — shunda JAMI to‘liq tushadi.'
          : (r.ofdNote || 'OFD dan to‘liq chek olinmoqda. FM to‘g‘ri bo‘lsa o‘zi tushadi.')
      )}</div>`;
    const dupBanner = (!forPreview && this.paperFromScan && this.paperDup)
      ? `<div class="chek-card-alert" style="margin:0 0 10px;text-align:center;font-weight:700;">⚠ Bu chek oldinroq o‘tgan — tizimga qo‘shgansiz${r.plate ? (' (' + this.esc(r.plate) + ')') : ''}</div>`
      : '';
    const saved = (!forPreview && this.paperFromScan)
      ? `<div class="chek-p-ok">${this.paperDup ? 'Bu chek oldinroq o‘tgan — tizimga qo‘shgansiz' : 'Yangi chek · monitorga tushdi'}</div>`
      : '';
    const amtVal = r.amount != null && r.amount !== '' && Number.isFinite(Number(r.amount))
      ? String(Math.round(Number(r.amount))) : '';
    const cTypeVal = String(r.cardType || 'UZCARD').toUpperCase();
    const ofdLocked = r.cardSource === 'ofd' && !!(r.cardLast4 || r.cardNumber);
    const fleet4 = String(r.fleetCardLast4 || r.cardExpectedLast4 || '').trim();
    const fleetMask = String(r.fleetCard || r.cardExpected || (fleet4 ? ('•••• ' + fleet4) : '')).trim();
    const paperCardHint = fleet4
      ? `Park (solishtirish): <b>•••• ${this.esc(fleet4)}</b>. Qo‘lda raqam yozilmaydi — faqat qog‘oz OCR.`
      : `Parkda karta yo‘q — baribir qog‘ozdan OCR o‘qiydi. Keyin Boshqaruvga park kartasini kiriting.`;
    // Qo‘lda yozish YO‘Q (cheating). Faqat OCR / OFD.
    const cardEditFields = ofdLocked
      ? `<p style="margin:0;color:#0f7a3e;font-size:12px;font-weight:700">OFD dan kelgan karta o‘zgartirilmaydi.</p>`
      : `<p>OFD karta bermadi. <b>Qog‘oz chek suratidan</b> avtomatik o‘qiladi — raqam yozib bo‘lmaydi.</p>
         <p style="margin:6px 0 8px;font-size:12px;color:#7a4700">${paperCardHint}</p>
         <input type="file" id="chek-ocr-file" accept="image/*" capture="environment" hidden>
         <button type="button" class="btn btn-gold chek-scan-alt" id="chek-ocr-shot">Qog‘ozdan o‘qish (kamera/galereya)</button>
         <button type="button" class="btn btn-light chek-scan-alt" id="chek-ocr-retry" style="margin-top:6px">Oxirgi skaner suratini qayta o‘qish</button>`;
    const manual = forPreview ? '' : (r.ofdOk ? `<details class="chek-p-manual"${this.needsCard(r) && !ofdLocked ? ' open' : ''}>
      <summary>Karta nazorati (OCR)</summary>
      ${cardEditFields}
    </details>` : `<details class="chek-p-manual" ${badTerm || kind === 'wait' ? 'open' : ''}>
      <summary>OFD kechiksa — FM ni qayta yozish / summa</summary>
      <p>Avvalo qog‘ozdagi <b>FM</b> (14 belgi) to‘g‘riligini tekshiring. Yoki summani qo‘lda saqlang.</p>
      <button type="button" class="btn btn-light chek-scan-alt" id="chek-retry-fm">FM bilan qayta kiritish</button>
      <label>Summa (so‘m)</label>
      <input type="number" id="chek-manual-amt" min="1" step="1" inputmode="numeric" placeholder="masalan 66500" value="${this.esc(amtVal)}">
      <label>Stansiya nomi</label>
      <input type="text" id="chek-manual-mer" placeholder="Zapravka nomi" value="${this.esc(r.merchant || '')}">
      ${cardEditFields}
      <button type="button" class="btn btn-gold chek-scan-alt" id="chek-manual-save" style="margin-top:8px">Summani saqlash</button>
    </details>`);
    const noCard = this.needsCard(r);
    const mismatch = r.cardMatch === 'mismatch';
    const cardRowClass = (noCard || mismatch) ? ' chek-row-nocard' : '';
    let cardValStr = '';
    if (cardStr) {
      const srcLabel = r.cardSource === 'ofd' ? ' (OFD)'
        : (r.cardSource === 'ocr' ? ' (qog‘oz OCR)'
          : (r.cardSource === 'manual' ? ' (eski qo‘lda)'
            : (r.cardSource === 'fleet' ? ' (eski park)' : '')));
      cardValStr = (r.cardType ? r.cardType + ' · ' : '') + cardStr + srcLabel;
    } else if (r.cardType) {
      cardValStr = r.cardType + ' · OCR kutilmoqda ⚠';
    } else {
      cardValStr = 'OCR kutilmoqda ⚠';
    }
    let cardAlertHtml = this.cardMatchBadge(r) || '';
    if (mismatch) {
      cardAlertHtml = `<div class="chek-card-alert bad">⚠ <b>Boshqa karta!</b> Chek/OCR: ${this.esc(cardStr || ('•••• ' + (r.cardLast4 || '')))} · Park: ${this.esc(fleetMask || '—')}. Sherik yoki boshqa kartadan to‘langan bo‘lishi mumkin.</div>`;
    } else if (noCard) {
      cardAlertHtml = `<div class="chek-card-alert">OFD karta bermadi. Tizim <b>qog‘oz suratidan</b> o‘qiydi (qo‘lda yozish yo‘q)${fleet4 ? ' · park: <b>•••• ' + this.esc(fleet4) + '</b>' : ''}. Pastdan «Qog‘ozdan o‘qish» yoki QR ni butun chek bilan qayta skanerlang.</div>`;
    }

    const ofdLink = this.ofdLinkOf(r);
    const qrId = String(r.id || r.fiscalSign || r.receiptNo || '').slice(0, 40);
    const maps = this.placeMapsHref(r);
    const placeTop = this.placeBlockHtml(r, { top: true });
    const qr = ofdLink
      ? `<div class="chek-p-qrbox">
          <img class="chek-ofd-qr" alt="OFD QR" width="168" height="168"
            src="/api/office/cheks/qr?s=5&amp;id=${encodeURIComponent(qrId)}&amp;data=${encodeURIComponent(ofdLink)}"
            loading="lazy" decoding="async">
          <small>Shu chekning OFD QR (fiskal tekshiruv)</small>
          <a class="chek-ofd-link" href="${this.esc(ofdLink)}" target="_blank" rel="noopener noreferrer">${this.esc(ofdLink.length > 64 ? (ofdLink.slice(0, 56) + '…') : ofdLink)}</a>
          <div class="chek-ofd-map-warn">Soliq sahifasidagi xarita ba’zan bo‘sh (GPS 0.0). To‘g‘ri joylashuv — yuqoridagi xarita.</div>
          ${maps ? `<a class="chek-place-open" href="${this.esc(maps)}" target="_blank" rel="noopener noreferrer">To‘g‘ri xaritani ochish</a>` : ''}
        </div>`
      : '';
    const confirmed = r.ofdOk || (r.amount != null && r.amount !== '');
    return `${dupBanner}
      <div class="chek-uz">
        <div class="chek-uz-brand">${this.esc(r.cardType || r.payMethod || 'UZCARD')}</div>
        ${merchant ? `<div class="chek-uz-mer">${this.esc(merchant)}</div>` : ''}
        ${r.address ? `<div class="chek-uz-addr">${this.esc(r.address)}</div>` : ''}
        <div class="chek-p-row"><span>Sanasi</span><b>${this.esc(this.when(r))}</b></div>
        <div class="chek-uz-pay">To‘lov qilish</div>
        <div class="chek-uz-sum">${this.esc(this.som(r.amount))} UZS</div>
        <div class="chek-uz-ok">${confirmed ? 'Tasdiqlangan' : 'OFD kutilmoqda'}</div>
      </div>
      ${merchant ? `<div class="chek-p-title">${this.esc(merchant)}</div>` : ''}
      ${r.address ? `<div class="chek-p-addr">${maps ? `<a href="${this.esc(maps)}" target="_blank" rel="noopener noreferrer">${this.esc(r.address)}</a>` : this.esc(r.address)}</div>` : ''}
      ${placeTop}
      <div class="chek-p-flag">SOTUV CHEKI</div>
      <hr class="chek-p-line">
      ${items || '<div class="chek-p-sub">Mahsulot qatori OFD dan kutilmoqda</div>'}
      ${vat}
      <hr class="chek-p-line">
      <div class="chek-p-total"><span>JAMI</span><b>= ${this.esc(this.som(r.amount))}</b></div>
      ${vatJami}${payLine}
      <hr class="chek-p-line">
      <div class="chek-p-row"><span>Mashina</span><b>${this.esc(r.plate || '')}</b></div>
      <div class="chek-p-row"><span>Haydovchi</span><b>${this.esc(d.shortName || d.fullName || '—')}</b></div>
      <div class="chek-p-row"><span>STIR</span><b>${this.esc(r.inn || '—')}</b></div>
      ${r.address ? `<div class="chek-p-row"><span>Manzil</span><b>${maps ? `<a href="${this.esc(maps)}" target="_blank" rel="noopener noreferrer" style="color:#0369a1;text-decoration:underline">${this.esc(r.address)}</a>` : this.esc(r.address)}</b></div>` : ''}
      <div class="chek-p-row"><span>Terminal</span><b>${this.esc(r.terminalId || '—')}</b></div>
      ${r.kkmName ? `<div class="chek-p-row"><span>KKM</span><b>${this.esc(r.kkmName)}</b></div>` : ''}
      <div class="chek-p-row"><span>Chek №</span><b>${this.esc(r.receiptNo || '—')}</b></div>
      <div class="chek-p-row"><span>FB</span><b>${this.esc(r.fiscalSign || '—')}</b></div>
      <div class="chek-p-row${cardRowClass}"><span>Karta (chek)</span><b>${this.esc(cardValStr)}</b></div>
      ${fleetMask ? `<div class="chek-p-row"><span>Park kartasi</span><b>${this.esc(fleetMask)}</b></div>` : ''}
      ${cardAlertHtml}
      ${this.hasOfdGps(r) ? `<div class="chek-p-row"><span>Zapravka GPS</span><b><a href="${this.esc(maps)}" target="_blank" rel="noopener noreferrer" style="color:#0369a1;text-decoration:underline">${this.esc(Number(r.ofdLat).toFixed(5) + ', ' + Number(r.ofdLng).toFixed(5))}</a></b></div>` : ''}
      <div class="chek-pill ${kind}" style="margin:12px auto 0;">${this.esc(this.ofdLabel(r))}</div>
      ${qr}
      ${warn}${saved}${manual}`;
  },

  esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  },

  toast(msg) {
    if (typeof showToast === 'function') showToast(msg);
    else if (typeof toast === 'function') toast(msg);
  },

  setStatus(text, kind) {
    const el = document.getElementById('chek-scan-status');
    if (!el) return;
    if (!text) {
      el.className = 'chek-scan-status';
      el.textContent = '';
      return;
    }
    el.className = 'chek-scan-status on' + (kind ? ' ' + kind : '');
    el.textContent = text;
  },

  setManualStatus(text, kind) {
    const el = document.getElementById('chek-manual-status');
    if (!el) return;
    if (!text) {
      el.className = 'chek-scan-status';
      el.textContent = '';
      return;
    }
    el.className = 'chek-scan-status on' + (kind ? ' ' + kind : '');
    el.textContent = text;
  },

  bind() {
    const board = document.getElementById('chek-board');
    if (!board || board._vmChekBound) return;
    board._vmChekBound = true;
    const periodHost = document.getElementById('chek-period');
    if (periodHost && !periodHost._vmChekBound) {
      periodHost._vmChekBound = true;
      periodHost.addEventListener('click', (e) => {
        if (e.target.closest('#chek-period-prev')) {
          this.setPeriod(this.shiftYm(this.currentYm(), -1));
          return;
        }
        if (e.target.closest('#chek-period-next')) {
          this.setPeriod(this.shiftYm(this.currentYm(), 1));
          return;
        }
        if (e.target.closest('#chek-period-now')) {
          this.setDay(this.todayStr());
          return;
        }
        if (e.target.closest('#chek-cal-month')) {
          this.setDay('');
          return;
        }
        if (e.target.closest('#chek-refresh-all')) {
          this.refreshAllOfd();
          return;
        }
        const dayBtn = e.target.closest('[data-chek-day]');
        if (dayBtn) {
          const ds = dayBtn.getAttribute('data-chek-day');
          if (!ds) return;
          if (this.currentDay() === ds) this.setDay('');
          else this.setDay(ds);
        }
      });
    }
    board.addEventListener('click', (e) => {
      const back = e.target.closest('#chek-back');
      if (back) {
        if (this.isDriverUser()) return;
        this.openPlate = '';
        this.selectedId = '';
        this.render();
        return;
      }
      const add = e.target.closest('#chek-add');
      if (add) {
        this.openScan(this.openPlate);
        return;
      }
      const manOpen = e.target.closest('#chek-manual-open');
      if (manOpen) {
        this.openManual(this.openPlate);
        return;
      }
      const pdfBtn = e.target.closest('.chek-act-pdf');
      if (pdfBtn) {
        e.preventDefault();
        const id = pdfBtn.getAttribute('data-id');
        if (id) this.downloadPdf(id);
        return;
      }
      const delBtn = e.target.closest('.chek-act-del');
      if (delBtn) {
        e.preventDefault();
        const id = delBtn.getAttribute('data-id');
        if (id) this.remove(id);
        return;
      }
      const editBtn = e.target.closest('.chek-act-edit');
      if (editBtn) {
        e.preventDefault();
        const id = editBtn.getAttribute('data-id');
        const row = this.items.find(x => String(x.id) === String(id));
        if (row) {
          this.selectedId = String(row.id);
          this.openPaper(row, false, false, { openEdit: true });
        }
        return;
      }
      const mini = e.target.closest('.chek-mini');
      if (mini) {
        const id = mini.getAttribute('data-id');
        const row = this.items.find(x => String(x.id) === String(id));
        if (!row) return;
        this.selectedId = String(row.id);
        this._renderSig = '';
        this.render();
        const preview = document.getElementById('chek-preview');
        if (preview && window.matchMedia && window.matchMedia('(max-width: 980px)').matches) {
          preview.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
        return;
      }
      const card = e.target.closest('.chek-card');
      if (card) {
        const plate = card.getAttribute('data-plate');
        if (plate) {
          this.openPlate = plate;
          this.selectedId = '';
          this._renderSig = '';
          this.render();
          this.kickPending(plate);
        }
      }
    });
    const close = document.getElementById('chek-scan-close');
    if (close) close.onclick = () => this.closeScan();
    const paste = document.getElementById('chek-scan-paste');
    if (paste) paste.onclick = () => this.submitPaste();
    const toManual = document.getElementById('chek-scan-to-manual');
    if (toManual) toManual.onclick = async () => {
      const plate = this.openPlate;
      await this.closeScan();
      this.openManual(plate);
    };
    const live = document.getElementById('chek-scan-live');
    if (live) live.onclick = () => this.startCamera();
    const torch = document.getElementById('chek-scan-torch');
    if (torch) torch.onclick = () => this.toggleTorch();
    const refocus = document.getElementById('chek-scan-refocus');
    if (refocus) refocus.onclick = () => this.refocusCamera();
    const file = document.getElementById('chek-scan-file');
    if (file) file.onchange = (ev) => {
      const f = ev.target.files && ev.target.files[0];
      if (f) this.scanFile(f);
      ev.target.value = '';
    };
    const gal = document.getElementById('chek-scan-gallery');
    if (gal) gal.onchange = (ev) => {
      const f = ev.target.files && ev.target.files[0];
      if (f) this.scanFile(f);
      ev.target.value = '';
    };
    const mClose = document.getElementById('chek-manual-close');
    const mCancel = document.getElementById('chek-manual-cancel');
    if (mClose) mClose.onclick = () => this.closeManual();
    if (mCancel) mCancel.onclick = () => this.closeManual();
    const mSubmit = document.getElementById('chek-manual-submit');
    if (mSubmit) mSubmit.onclick = () => this.submitManual();
    const mModal = document.getElementById('chek-manual-modal');
    if (mModal && !mModal._vmBgClose) {
      mModal._vmBgClose = true;
      mModal.addEventListener('click', (e) => {
        if (e.target === mModal) this.closeManual();
      });
    }
    ['chek-m-term', 'chek-m-rno', 'chek-m-when', 'chek-m-fb'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el || el._vmEnter) return;
      el._vmEnter = true;
      el.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          this.submitManual();
        }
      });
      if (id === 'chek-m-term') {
        el.addEventListener('input', () => {
          const clean = String(el.value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 14);
          if (el.value !== clean) el.value = clean;
        });
        // Yozgan sari tugmalar filtrlanadi (qidiruv)
        el.addEventListener('input', () => this.paintTermChips());
      } else if (id === 'chek-m-rno' || id === 'chek-m-fb') {
        el.addEventListener('input', () => {
          const maxLen = id === 'chek-m-fb' ? 16 : 12;
          const clean = String(el.value || '').replace(/\D/g, '').slice(0, maxLen);
          if (el.value !== clean) el.value = clean;
        });
      } else if (id === 'chek-m-when') {
        el.addEventListener('input', () => {
          const d = String(el.value || '').replace(/\D/g, '').slice(0, 14);
          let out = '';
          if (d.length > 0) out += d.slice(0, 2);
          if (d.length > 2) out += '-' + d.slice(2, 4);
          if (d.length > 4) out += '-' + d.slice(4, 8);
          if (d.length > 8) out += ' ' + d.slice(8, 10);
          if (d.length > 10) out += ':' + d.slice(10, 12);
          if (d.length > 12) out += ':' + d.slice(12, 14);
          if (el.value !== out) el.value = out;
        });
      }
    });
    const mPaste = document.getElementById('chek-m-paste');
    if (mPaste && !mPaste._vmPaste) {
      mPaste._vmPaste = true;
      mPaste.addEventListener('paste', () => {
        setTimeout(() => this.applyManualPaste(), 0);
      });
      mPaste.addEventListener('input', () => {
        if (String(mPaste.value || '').length > 16) this.applyManualPaste();
      });
    }
    const mOcrBtn = document.getElementById('chek-m-ocr-btn');
    const mOcrFile = document.getElementById('chek-m-ocr-file');
    if (mOcrBtn && mOcrFile && !mOcrBtn._vmBound) {
      mOcrBtn._vmBound = true;
      mOcrBtn.onclick = () => { mOcrFile.value = ''; mOcrFile.click(); };
      mOcrFile.onchange = async () => {
        const f = mOcrFile.files && mOcrFile.files[0];
        if (!f) return;
        this.setManualStatus('Rasmdan matn o‘qilmoqda (OCR)…', 'busy');
        try {
          const dataUrl = await new Promise((res, rej) => {
            const rd = new FileReader();
            rd.onload = () => res(rd.result);
            rd.onerror = () => rej(new Error('Rasm o‘qilmadi'));
            rd.readAsDataURL(f);
          });
          const text = await this.ocrPaperText(dataUrl);
          if (!text || !text.trim()) {
            this.setManualStatus('Rasmdan matn chiqmadi — yorug‘roq surat oling yoki qo‘lda yozing', 'bad');
            return;
          }
          if (mPaste) mPaste.value = text.trim().slice(0, 600);
          const ok = this.applyManualPaste();
          if (!ok) {
            this.setManualStatus('Matn o‘qildi, lekin Chek № / FB / FM ajralmadi — pastdagi matndan ko‘rib to‘ldiring', 'bad');
          }
        } catch (err) {
          this.setManualStatus((err && err.message) || 'OCR xato', 'bad');
        }
      };
    }
    const pClose = document.getElementById('chek-paper-close');
    const pDone = document.getElementById('chek-paper-done');
    if (pClose) pClose.onclick = () => this.closePaper();
    if (pDone) pDone.onclick = () => this.closePaper();
    const pAgain = document.getElementById('chek-paper-again');
    if (pAgain) pAgain.onclick = () => {
      const plate = this.openPlate || (this.paperItem && this.paperItem.plate);
      this.closePaper();
      this.openScan(plate);
    };
    const pPdf = document.getElementById('chek-paper-pdf');
    if (pPdf) pPdf.onclick = () => {
      if (this.paperItem) this.downloadPdf(this.paperItem);
      else this.toast('Avval chekni oching');
    };
    const paperModal = document.getElementById('chek-paper-modal');
    if (paperModal && !paperModal._vmBgClose) {
      paperModal._vmBgClose = true;
      paperModal.addEventListener('click', (e) => {
        if (e.target === paperModal) this.closePaper();
      });
    }
    const pDel = document.getElementById('chek-paper-del');
    if (pDel) pDel.onclick = () => {
      const id = this.paperItem && this.paperItem.id;
      if (id) this.remove(id);
    };
    const pRef = document.getElementById('chek-paper-refresh');
    if (pRef) pRef.onclick = () => this.refreshOfd();
    const paper = document.getElementById('chek-paper');
    if (paper && !paper._vmChekBound) {
      paper._vmChekBound = true;
      paper.addEventListener('click', (e) => {
        if (e.target && e.target.id === 'chek-manual-save') this.saveManual();
        if (e.target && e.target.id === 'chek-ocr-shot') {
          const inp = document.getElementById('chek-ocr-file');
          if (inp) inp.click();
        }
        if (e.target && e.target.id === 'chek-ocr-retry') {
          this.retryOcrFromLastShot();
        }
        if (e.target && e.target.id === 'chek-retry-fm') {
          const row = this.paperItem || {};
          this.closePaper();
          this.openManual(row.plate || this.openPlate, false);
          const term = document.getElementById('chek-m-term');
          const rno = document.getElementById('chek-m-rno');
          const fb = document.getElementById('chek-m-fb');
          const when = document.getElementById('chek-m-when');
          if (rno && row.receiptNo) rno.value = String(row.receiptNo);
          if (fb && row.fiscalSign) fb.value = String(row.fiscalSign);
          if (when && row.paidAt) when.value = String(row.paidAt);
          if (term) {
            term.value = '';
            term.focus();
          }
          this.setManualStatus('Qog‘ozdagi FM (14 belgi, LG…/VG…/YZ…) ni yozing — Chek № va FB saqlangan', 'busy');
        }
      });
      paper.addEventListener('change', (e) => {
        if (e.target && e.target.id === 'chek-ocr-file' && e.target.files && e.target.files[0]) {
          this.ocrFromFile(e.target.files[0]);
          e.target.value = '';
        }
      });
    }
    this.armAudio();
    this.startPoll();
    this.loadLib().catch(() => {});
  },

  startPoll() {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      if (document.hidden || this._loadBusy) return;
      this.load(true);
    }, 3000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.load(true);
    });
  },

  needsOfdPlace(x) {
    if (!x || !x.ofdOk) return false;
    const noAddr = !String(x.address || '').trim();
    const noGps = !this.hasOfdGps(x);
    return noAddr || noGps;
  },

  kickPending(forcePlate) {
    if (this._kickBusy) return;
    const now = Date.now();
    const forceAll = forcePlate === true;
    const plate = forceAll ? '' : forcePlate;
    if (!forcePlate && this._kickAt && now - this._kickAt < 2500) return;
    const openKey = this.plateKey(plate || this.openPlate);
    const pending = this.items.filter((x) => {
      if (!x || !x.id || String(x.id).indexOf('tmp') === 0) return false;
      return !x.ofdOk || this.needsOfdPlace(x);
    });
    pending.sort((a, b) => {
      const ap = openKey && this.plateKey(a.plate) === openKey ? 0 : 1;
      const bp = openKey && this.plateKey(b.plate) === openKey ? 0 : 1;
      if (ap !== bp) return ap - bp;
      const ar = Date.parse(String(a.ofdRefreshedAt || '').replace(' ', 'T')) || 0;
      const br = Date.parse(String(b.ofdRefreshedAt || '').replace(' ', 'T')) || 0;
      return ar - br;
    });
    const need = pending.filter((x) => {
      if (forceAll) return true;
      if (this.paperItem && String(this.paperItem.id) === String(x.id)) return true;
      if (plate && this.plateKey(x.plate) === openKey) return true;
      const refreshed = Date.parse(String(x.ofdRefreshedAt || '').replace(' ', 'T'));
      const created = Date.parse(String(x.createdAt || x.paidAt || '').replace(' ', 'T'));
      const age = Number.isFinite(created) ? now - created : 0;
      const gap = age > 86400000 ? 600000 : (age > 3600000 ? 60000 : 5000);
      if (Number.isFinite(refreshed) && now - refreshed < gap) return false;
      return true;
    }).slice(0, 4);
    if (!need.length) return;
    this._kickAt = now;
    this._kickBusy = true;
    (async () => {
      try {
        for (const row of need) {
          try {
            const d = await this.postRefresh(row);
            if (d.item) this.applyItems([d.item].concat(Array.isArray(d.items) ? d.items : []));
            else if (Array.isArray(d.items)) this.applyItems(d.items);
          } catch (e) {}
        }
        this.render();
      } finally {
        this._kickBusy = false;
      }
    })();
  },

  armAudio() {
    const wake = () => {
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        if (!this._ac) this._ac = new AC();
        if (this._ac.state === 'suspended') this._ac.resume();
      } catch (e) {}
    };
    document.addEventListener('click', wake, { passive: true });
    document.addEventListener('touchstart', wake, { passive: true });
  },

  flash() {
    const el = document.getElementById('chek-flash');
    if (!el) return;
    el.classList.remove('on');
    void el.offsetWidth;
    el.classList.add('on');
    setTimeout(() => el.classList.remove('on'), 700);
  },

  beep() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!this._ac) this._ac = new AC();
      const ctx = this._ac;
      if (ctx.state === 'suspended') ctx.resume();
      const ding = (freq, start, dur, vol) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'square';
        o.frequency.setValueAtTime(freq, start);
        g.gain.setValueAtTime(0.0001, start);
        g.gain.exponentialRampToValueAtTime(vol, start + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
        o.connect(g);
        g.connect(ctx.destination);
        o.start(start);
        o.stop(start + dur + 0.02);
      };
      const now = ctx.currentTime;
      ding(1318.5, now, 0.12, 0.22);
      ding(1760, now + 0.13, 0.18, 0.18);
      ding(2093, now + 0.28, 0.16, 0.14);
      if (navigator.vibrate) navigator.vibrate([40, 40, 90]);
    } catch (e) {}
  },

  loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('Skript yuklanmadi'));
      document.head.appendChild(s);
    });
  },

  loadLib() {
    if (window.Html5Qrcode) return Promise.resolve();
    if (this.libPromise) return this.libPromise;
    const build = String(window.__VM_BUILD || '1');
    const urls = [
      '/vendor/html5-qrcode.min.js?v=' + encodeURIComponent(build),
      'https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js',
      'https://cdnjs.cloudflare.com/ajax/libs/html5-qrcode/2.3.8/html5-qrcode.min.js'
    ];
    this.libPromise = (async () => {
      let last = null;
      for (const src of urls) {
        try {
          await this.loadScript(src);
          if (window.Html5Qrcode) return;
        } catch (e) {
          last = e;
        }
      }
      throw last || new Error('QR modul yuklanmadi');
    })();
    return this.libPromise;
  },

  loadJsQr() {
    if (typeof window.jsQR === 'function') return Promise.resolve(true);
    if (this.jsQrPromise) return this.jsQrPromise;
    const build = String(window.__VM_BUILD || '1');
    const urls = [
      '/vendor/jsQR.min.js?v=' + encodeURIComponent(build),
      'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.min.js',
      'https://unpkg.com/jsqr@1.4.0/dist/jsQR.min.js',
      'https://cdnjs.cloudflare.com/ajax/libs/jsQR/1.4.0/jsQR.min.js'
    ];
    this.jsQrPromise = (async () => {
      for (const src of urls) {
        try {
          await this.loadScript(src);
          if (typeof window.jsQR === 'function') return true;
        } catch (e) {}
      }
      this.jsQrPromise = null;
      return typeof window.jsQR === 'function';
    })();
    return this.jsQrPromise;
  },

  /** Qurilmada dekoder haqiqatan ishlashini tekshiradi (yolg‘on «tayyor» yo‘q) */
  async selfTestDecoder() {
    const okLib = await this.loadJsQr();
    if (!okLib || typeof window.jsQR !== 'function') return { ok: false, reason: 'jsQR yuklanmadi' };
    try {
      await this.loadQrDrawLib();
      const c = document.createElement('canvas');
      const sample = 'https://ofd.soliq.uz/check?t=LG420211628460&r=75947&c=20261111200441&s=223241506405';
      await window.QRCode.toCanvas(c, sample, { width: 200, margin: 2, errorCorrectionLevel: 'M' });
      const ctx = c.getContext('2d', { willReadFrequently: true });
      const hit = this.decodeJsQr(ctx.getImageData(0, 0, c.width, c.height));
      if (hit !== sample) return { ok: false, reason: 'jsQR o‘qiy olmadi' };
      return { ok: true, reason: 'dekoder OK' };
    } catch (e) {
      // QRCode chizish yo‘q bo‘lsa — oddiy checkerboard test o‘rniga jsQR mavjudligiga tayanamiz
      return { ok: true, reason: 'jsQR yuklandi' };
    }
  },

  decodeJsQr(imageData) {
    const hit = this.decodeJsQrEx(imageData);
    return hit ? hit.text : '';
  },

  decodeJsQrEx(imageData) {
    if (!imageData || typeof window.jsQR !== 'function') return null;
    try {
      const r = window.jsQR(imageData.data, imageData.width, imageData.height, {
        inversionAttempts: 'attemptBoth'
      });
      if (!r || !r.data) return null;
      return { text: String(r.data).trim(), location: r.location || null };
    } catch (e) {
      return null;
    }
  },

  /** jsQR quiet-zone kerak — yaqin/katta QR uchun oq hoshiya + kichikroq nusxa */
  decodeJsQrRobust(imageData) {
    const hit = this.decodeJsQrRobustEx(imageData);
    return hit ? hit.text : '';
  },

  decodeJsQrRobustEx(imageData) {
    let hit = this.decodeJsQrEx(imageData);
    if (hit) return hit;
    if (!imageData || !imageData.width) return null;
    try {
      if (!this._padCanvas) this._padCanvas = document.createElement('canvas');
      if (!this._srcCanvas) this._srcCanvas = document.createElement('canvas');
      const srcW = imageData.width;
      const srcH = imageData.height;
      const src = this._srcCanvas;
      src.width = srcW;
      src.height = srcH;
      const sctx = src.getContext('2d');
      if (!sctx) return null;
      sctx.putImageData(imageData, 0, 0);
      const sizes = [400, 320, 520];
      for (let i = 0; i < sizes.length; i++) {
        const box = sizes[i];
        const pad = Math.round(box * 0.14);
        const inner = box - pad * 2;
        const c = this._padCanvas;
        c.width = box;
        c.height = box;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        if (!ctx) continue;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, box, box);
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(src, 0, 0, srcW, srcH, pad, pad, inner, inner);
        hit = this.decodeJsQrEx(ctx.getImageData(0, 0, box, box));
        if (hit) return { text: hit.text, location: null };
      }
    } catch (e) {}
    return null;
  },

  ensureScanFrame(host) {
    if (!host) return null;
    let frame = host.querySelector('#chek-scan-frame');
    if (!frame) {
      frame = document.createElement('div');
      frame.id = 'chek-scan-frame';
      frame.className = 'is-hunt';
      frame.setAttribute('aria-hidden', 'true');
      host.appendChild(frame);
    }
    return frame;
  },

  resetScanFrame(host) {
    const frame = this.ensureScanFrame(host);
    if (!frame) return;
    frame.classList.add('is-hunt');
    frame.classList.remove('is-lock');
    frame.style.left = '50%';
    frame.style.top = '50%';
    frame.style.width = '';
    frame.style.height = '';
    frame.style.transform = 'translate(-50%, -50%)';
  },

  /** object-fit:cover — video nuqtani host koordinatasiga */
  mapVideoPointToHost(video, host, vx, vy) {
    const vw = video.videoWidth || 1;
    const vh = video.videoHeight || 1;
    const rect = host.getBoundingClientRect();
    const elW = rect.width || host.clientWidth || 1;
    const elH = rect.height || host.clientHeight || 1;
    const scale = Math.max(elW / vw, elH / vh);
    const dispW = vw * scale;
    const dispH = vh * scale;
    const ox = (elW - dispW) / 2;
    const oy = (elH - dispH) / 2;
    return { x: vx * scale + ox, y: vy * scale + oy };
  },

  snapScanFrameToQr(video, host, corners) {
    const frame = this.ensureScanFrame(host);
    if (!frame || !video || !corners) return;
    const pts = [
      corners.topLeftCorner,
      corners.topRightCorner,
      corners.bottomRightCorner,
      corners.bottomLeftCorner
    ].filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y));
    if (pts.length < 4) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    pts.forEach((p) => {
      const m = this.mapVideoPointToHost(video, host, p.x, p.y);
      minX = Math.min(minX, m.x);
      minY = Math.min(minY, m.y);
      maxX = Math.max(maxX, m.x);
      maxY = Math.max(maxY, m.y);
    });
    const pad = 14;
    const left = Math.max(4, minX - pad);
    const top = Math.max(4, minY - pad);
    const width = Math.max(48, Math.min((host.clientWidth || 300) - left - 4, maxX - minX + pad * 2));
    const height = Math.max(48, Math.min((host.clientHeight || 300) - top - 4, maxY - minY + pad * 2));
    frame.classList.remove('is-hunt');
    frame.classList.add('is-lock');
    frame.style.left = left + 'px';
    frame.style.top = top + 'px';
    frame.style.width = width + 'px';
    frame.style.height = height + 'px';
    frame.style.transform = 'none';
  },

  /** Kadrdan QR — tez markaz + quiet-zone; location saqlanadi */
  decodeFrameQr(video, det) {
    const v = video;
    if (!v || v.readyState < 2) return Promise.resolve('');
    const vw = v.videoWidth || 0;
    const vh = v.videoHeight || 0;
    if (vw < 40 || vh < 40) return Promise.resolve('');
    this._lastQrLoc = null;

    const run = async () => {
      if (det) {
        try {
          const codes = await det.detect(v);
          if (codes && codes[0] && codes[0].rawValue) return String(codes[0].rawValue).trim();
        } catch (e) {}
      }

      if (!this._scanCanvas) this._scanCanvas = document.createElement('canvas');
      if (!this._scanCanvas2) this._scanCanvas2 = document.createElement('canvas');
      const c = this._scanCanvas;
      const maxW = 960;
      const scale = Math.min(1, maxW / vw);
      const cw = Math.max(1, Math.round(vw * scale));
      const ch = Math.max(1, Math.round(vh * scale));
      c.width = cw;
      c.height = ch;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) return '';

      const accept = (hit, meta) => {
        if (!hit || !hit.text) return '';
        if (hit.location && meta) {
          const mapCorner = (p) => {
            if (!p) return null;
            return {
              x: meta.sx + (p.x / meta.outW) * meta.sw,
              y: meta.sy + (p.y / meta.outH) * meta.sh
            };
          };
          const loc = hit.location;
          this._lastQrLoc = {
            topLeftCorner: mapCorner(loc.topLeftCorner),
            topRightCorner: mapCorner(loc.topRightCorner),
            bottomRightCorner: mapCorner(loc.bottomRightCorner),
            bottomLeftCorner: mapCorner(loc.bottomLeftCorner)
          };
        }
        return hit.text;
      };

      const tryCanvas = (canvas, meta) => {
        const cctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!cctx) return '';
        const hit = this.decodeJsQrRobustEx(cctx.getImageData(0, 0, canvas.width, canvas.height));
        return accept(hit, meta || {
          sx: 0,
          sy: 0,
          sw: vw,
          sh: vh,
          outW: canvas.width,
          outH: canvas.height
        });
      };

      const drawCrop = (sx, sy, sw, sh, outW, filter) => {
        const c2 = this._scanCanvas2;
        const outH = Math.max(1, Math.round(outW * (sh / Math.max(1, sw))));
        c2.width = outW;
        c2.height = outH;
        const ctx2 = c2.getContext('2d', { willReadFrequently: true });
        if (!ctx2) return null;
        ctx2.imageSmoothingEnabled = true;
        ctx2.filter = filter || 'none';
        ctx2.drawImage(v, sx, sy, sw, sh, 0, 0, outW, outH);
        ctx2.filter = 'none';
        return { canvas: c2, meta: { sx, sy, sw, sh, outW, outH } };
      };

      // 1) Avval markaz (yashil zona) — tezroq
      const miss = this._scanMiss || 0;
      const fastCrops = [
        { f: 0.72, x: 0.5, y: 0.5 },
        { f: 0.58, x: 0.5, y: 0.5 },
        { f: 0.66, x: 0.5, y: 0.62 }
      ];
      for (let n = 0; n < 2; n++) {
        const crop = fastCrops[(miss + n) % fastCrops.length];
        const side = Math.min(vw, vh) * crop.f;
        let sx = vw * crop.x - side / 2;
        let sy = vh * crop.y - side / 2;
        sx = Math.max(0, Math.min(vw - side, sx));
        sy = Math.max(0, Math.min(vh - side, sy));
        const drawn = drawCrop(sx, sy, side, side, 520, n === 0 ? 'none' : 'contrast(1.45) brightness(1.08) saturate(0)');
        if (drawn) {
          const found = tryCanvas(drawn.canvas, drawn.meta);
          if (found) return found;
        }
      }

      // 2) To‘liq kadr
      ctx.filter = 'none';
      ctx.drawImage(v, 0, 0, cw, ch);
      let found = tryCanvas(c, { sx: 0, sy: 0, sw: vw, sh: vh, outW: cw, outH: ch });
      if (found) return found;

      ctx.filter = 'contrast(1.55) brightness(1.1) saturate(0)';
      ctx.drawImage(v, 0, 0, cw, ch);
      ctx.filter = 'none';
      found = tryCanvas(c, { sx: 0, sy: 0, sw: vw, sh: vh, outW: cw, outH: ch });
      if (found) return found;

      // 3) Qo‘shimcha crop
      const crops = [
        { f: 0.9, x: 0.5, y: 0.5 },
        { f: 0.5, x: 0.5, y: 0.5 },
        { f: 0.7, x: 0.5, y: 0.7 }
      ];
      for (let n = 0; n < 2; n++) {
        const crop = crops[(miss + n) % crops.length];
        const side = Math.min(vw, vh) * crop.f;
        let sx = vw * crop.x - side / 2;
        let sy = vh * crop.y - side / 2;
        sx = Math.max(0, Math.min(vw - side, sx));
        sy = Math.max(0, Math.min(vh - side, sy));
        const drawn = drawCrop(sx, sy, side, side, 480, 'contrast(1.4) brightness(1.08) saturate(0)');
        if (drawn) {
          found = tryCanvas(drawn.canvas, drawn.meta);
          if (found) return found;
        }
      }
      return '';
    };

    return run();
  },

  loadQrDrawLib() {
    if (window.QRCode && typeof window.QRCode.toCanvas === 'function') return Promise.resolve();
    if (this.qrDrawPromise) return this.qrDrawPromise;
    // Avval o‘z serverimizdan (CDN ga bog‘liq emas); eski CDN manzillari 404 bo‘lgan
    const build = String(window.__VM_BUILD || '1');
    const urls = [
      '/vendor/qrcode.min.js?v=' + encodeURIComponent(build),
      'https://cdn.jsdelivr.net/npm/qrcode@1.4.4/build/qrcode.min.js'
    ];
    this.qrDrawPromise = (async () => {
      let last = null;
      for (const src of urls) {
        try {
          await this.loadScript(src);
          if (window.QRCode && typeof window.QRCode.toCanvas === 'function') return;
        } catch (e) {
          last = e;
        }
      }
      throw last || new Error('QR chizish moduli yuklanmadi');
    })();
    return this.qrDrawPromise;
  },

  async paintOfdQr(root) {
    const scope = root || document.getElementById('chek-paper') || document;
    const nodes = scope.querySelectorAll ? scope.querySelectorAll('canvas.chek-ofd-qr[data-qrurl]') : [];
    if (!nodes.length) return;
    try {
      await this.loadQrDrawLib();
    } catch (e) {
      nodes.forEach((c) => {
        const wrap = c.parentNode;
        if (wrap) wrap.innerHTML = '<small style="color:#9a1f1f">QR chizilmadi — PDF da havola bor</small>';
      });
      return;
    }
    for (let i = 0; i < nodes.length; i++) {
      const canvas = nodes[i];
      const url = canvas.getAttribute('data-qrurl') || '';
      if (!url) continue;
      try {
        await window.QRCode.toCanvas(canvas, url, {
          width: 168,
          margin: 1,
          color: { dark: '#0b1f3a', light: '#ffffff' }
        });
      } catch (e) {
        canvas.replaceWith(document.createTextNode('QR xato'));
      }
    }
  },

  openScan(plate) {
    this.openPlate = plate;
    this.render();
    const modal = document.getElementById('chek-scan-modal');
    const title = document.getElementById('chek-scan-title');
    const q = document.getElementById('chek-qr-text');
    const cam = document.getElementById('chek-scan-cam');
    const d = this.driverOf(plate);
    if (title) title.textContent = ((d.shortName || d.fullName || '') + ' · ' + (plate || '')).trim() + ' — QR';
    if (q) q.value = '';
    if (cam) {
      cam.classList.remove('is-on');
      cam.innerHTML = '<span class="chek-scan-ph">Kamera ochilmoqda…</span>';
    }
    this.setStatus('');
    if (modal) {
      modal.classList.add('open');
      modal.setAttribute('aria-hidden', 'false');
    }
    // iPhone: BarcodeDetector yo‘q — jsQR oldindan yuklanadi
    this.loadJsQr().catch(() => {});
    this.startCamera();
  },

  camBox() {
    const host = document.getElementById('chek-scan-cam');
    if (host) host.classList.add('is-on');
    return host;
  },

  videoTrack() {
    const s = this.nativeStream;
    return s && s.getVideoTracks ? (s.getVideoTracks()[0] || null) : null;
  },

  async applyFocusBoost(track) {
    if (!track || !track.getCapabilities) return;
    try {
      const caps = track.getCapabilities() || {};
      const adv = [];
      if (caps.focusMode && caps.focusMode.indexOf('continuous') >= 0) adv.push({ focusMode: 'continuous' });
      else if (caps.focusMode && caps.focusMode.indexOf('single-shot') >= 0) adv.push({ focusMode: 'single-shot' });
      if (caps.exposureMode && caps.exposureMode.indexOf('continuous') >= 0) adv.push({ exposureMode: 'continuous' });
      if (caps.whiteBalanceMode && caps.whiteBalanceMode.indexOf('continuous') >= 0) adv.push({ whiteBalanceMode: 'continuous' });
      // Faqat bir marta 1× — telefoto ochilmasin, keyin qayta zoom qilinmasin
      if (caps.zoom && !this._zoomLocked) {
        const zMin = Number(caps.zoom.min);
        if (Number.isFinite(zMin)) {
          adv.push({ zoom: zMin });
          this._zoomLocked = true;
        }
      }
      if (adv.length) await track.applyConstraints({ advanced: adv });
    } catch (e) {}
  },

  async toggleTorch() {
    const track = this.videoTrack();
    if (!track || !track.getCapabilities) {
      this.toast('Chiroq bu telefonda yo‘q');
      return;
    }
    try {
      const caps = track.getCapabilities() || {};
      if (!caps.torch) {
        this.toast('Chiroq qo‘llab-quvvatlanmaydi');
        return;
      }
      this._torchOn = !this._torchOn;
      await track.applyConstraints({ advanced: [{ torch: !!this._torchOn }] });
      this.setStatus(this._torchOn ? 'Chiroq yoqildi — QR ni tuting' : 'Chiroq o‘chirildi');
    } catch (e) {
      this.toast('Chiroq ochilmadi');
    }
  },

  async refocusCamera() {
    const track = this.videoTrack();
    if (!track) {
      this.startCamera();
      return;
    }
    this.setStatus('Fokus yangilanmoqda…', 'busy');
    try {
      const caps = track.getCapabilities ? (track.getCapabilities() || {}) : {};
      if (caps.focusMode && caps.focusMode.indexOf('single-shot') >= 0) {
        await track.applyConstraints({ advanced: [{ focusMode: 'single-shot' }] });
      }
      await this.applyFocusBoost(track);
      this.setStatus('QR qidirilmoqda — yashil ramkaga tuting');
    } catch (e) {
      this.startCamera();
    }
  },

  async pickBackCameraId() {
    try {
      if (!window.Html5Qrcode || !Html5Qrcode.getCameras) return null;
      const cams = await Html5Qrcode.getCameras();
      if (!cams || !cams.length) return null;
      const scored = cams.map((c) => {
        const label = String(c.label || '').toLowerCase();
        let score = 0;
        if (/back|rear|environment|orqa|world|главн|traseira/i.test(label)) score += 5;
        if (/ultra|wide|0\.5/i.test(label)) score -= 2;
        if (/front|user|selfie|old/i.test(label)) score -= 5;
        return { id: c.id, score };
      }).sort((a, b) => b.score - a.score);
      return (scored[0] && scored[0].id) || cams[cams.length - 1].id;
    } catch (e) {
      return null;
    }
  },

  scanVideoConstraints(deviceId) {
    // 1280 — telefoto/zoom linzani chaqirmaslik uchun (iPhone)
    const base = {
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30 }
    };
    if (deviceId) return Object.assign({ deviceId: { exact: deviceId } }, base);
    return Object.assign({ facingMode: { ideal: 'environment' } }, base);
  },

  async startCamera() {
    const host = this.camBox();
    if (!host) return;
    this._torchOn = false;
    this._zoomLocked = false;
    host.classList.remove('chek-scan-native');
    this.setStatus('Kamera ochilmoqda…', 'busy');
    try {
      await this.stopCamera();

      // Avval dekoder self-test — ishlamasa yolg‘on skaner ochilmaydi
      const probe = await this.selfTestDecoder();
      if (!probe.ok) {
        this.setStatus('QR dekoder yuklanmadi (' + probe.reason + '). «Rasmga olish» yoki qo‘lda kiritish.', 'bad');
        host.classList.remove('is-on');
        host.innerHTML = '<span class="chek-scan-ph">Dekoder yo‘q — rasmga olishni bosing</span>';
        return;
      }

      // 1) Native + lokal jsQR (CSS bilan mos, Html5 canvas buzilishi yo‘q)
      if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        const ok = await this.startNativeCamera(host);
        if (ok) {
          host.classList.add('chek-scan-native');
          this.setStatus('Dekoder OK — QR ni yashil ramkaga tuting');
          return;
        }
      }

      // 2) Html5Qrcode zaxira (vendor)
      try {
        await this.loadLib();
        const camId = await this.pickBackCameraId();
        this.scanner = new window.Html5Qrcode('chek-scan-cam', { verbose: false });
        const box = {
          fps: 10,
          qrbox(viewW, viewH) {
            const edge = Math.floor(Math.min(viewW, viewH) * 0.66);
            return { width: edge, height: edge };
          },
          aspectRatio: 1.777,
          disableFlip: false,
          experimentalFeatures: { useBarCodeDetectorIfSupported: true },
          videoConstraints: this.scanVideoConstraints(camId)
        };
        const onOk = (text) => {
          try {
            const vid = host && host.querySelector('video');
            const shot = this.captureVideoShot(vid);
            if (shot) this._lastPaperDataUrl = shot;
          } catch (_e) {}
          this.onQr(text);
        };
        try {
          await this.scanner.start(camId || { facingMode: 'environment' }, box, onOk, () => {});
        } catch (e1) {
          await this.scanner.start(
            { facingMode: 'environment' },
            Object.assign({}, box, { videoConstraints: this.scanVideoConstraints(null) }),
            onOk,
            () => {}
          );
        }
        this.scanning = true;
        this.setStatus('Dekoder OK — QR ni ramka ichiga tuting');
        this.startJsQrAssist(host);
        return;
      } catch (eHtml) {
        try {
          if (this.scanner) {
            await this.scanner.stop().catch(() => {});
            this.scanner.clear();
          }
        } catch (e2) {}
        this.scanner = null;
      }

      host.classList.remove('is-on');
      host.innerHTML = '<span class="chek-scan-ph">Kamera ochilmadi</span>';
      this.setStatus('Kamera ochilmadi. «Rasmga olish» yoki qo‘lda kiritish.', 'bad');
    } catch (e) {
      host.classList.remove('is-on');
      host.innerHTML = '<span class="chek-scan-ph">Kamera ochilmadi</span>';
      this.setStatus('Kamera ochilmadi. Chiroq / qo‘lda kiritish / rasmga olishni sinang.', 'bad');
    }
  },

  /** Html5 video ustida qo‘shimcha jsQR (iPhone) */
  startJsQrAssist(host) {
    if (typeof window.jsQR !== 'function') return;
    const tryFind = () => {
      if (!this.scanning) return;
      const video = host && host.querySelector ? host.querySelector('video') : null;
      if (!video) {
        this.nativeLoop = setTimeout(tryFind, 200);
        return;
      }
      this.nativeVideo = video;
      this._scanBusy = false;
      this._scanMiss = 0;
      this._scanCanvas = document.createElement('canvas');
      this._scanCanvas2 = document.createElement('canvas');
      this.ensureScanFrame(host);
      this.resetScanFrame(host);
      const tick = async () => {
        if (!this.scanning || !this.nativeVideo) return;
        if (this._scanBusy) {
          this.nativeLoop = setTimeout(tick, 24);
          return;
        }
        this._scanBusy = true;
        try {
          const found = await this.decodeFrameQr(this.nativeVideo, null);
          if (found) {
            if (this._lastQrLoc) this.snapScanFrameToQr(this.nativeVideo, host, this._lastQrLoc);
            try {
              const shot = this.captureVideoShot(this.nativeVideo);
              if (shot) this._lastPaperDataUrl = shot;
            } catch (_e) {}
            this._scanBusy = false;
            this.onQr(found);
            return;
          }
          this._scanMiss = (this._scanMiss || 0) + 1;
        } catch (e) {}
        this._scanBusy = false;
        this.nativeLoop = setTimeout(tick, 36);
      };
      this.nativeLoop = setTimeout(tick, 120);
    };
    tryFind();
  },

  async startNativeCamera(host) {
    try {
      const hasJsQr = await this.loadJsQr();
      // Faqat jsQR — BarcodeDetector yolg‘iz ishonchsiz (bo‘sh stub)
      if (!hasJsQr) return false;

      let stream = null;
      const tries = [
        { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        { facingMode: { exact: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        { facingMode: 'environment' },
        true
      ];
      for (let i = 0; i < tries.length; i++) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: tries[i] === true ? true : tries[i]
          });
          break;
        } catch (e) {}
      }
      if (!stream) return false;
      const video = document.createElement('video');
      video.setAttribute('playsinline', 'true');
      video.setAttribute('webkit-playsinline', 'true');
      video.setAttribute('autoplay', 'true');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      host.innerHTML = '';
      host.appendChild(video);
      this.ensureScanFrame(host);
      this.resetScanFrame(host);
      await video.play();
      const track = stream.getVideoTracks()[0];
      this._zoomLocked = false;
      await this.applyFocusBoost(track);
      this.nativeStream = stream;
      this.nativeVideo = video;
      this.scanning = true;
      this._scanBusy = false;
      this._scanCanvas = document.createElement('canvas');
      this._scanCanvas2 = document.createElement('canvas');
      this._scanMiss = 0;

      const tick = async () => {
        if (!this.scanning || !this.nativeVideo) return;
        if (this._scanBusy) {
          this.nativeLoop = setTimeout(tick, 20);
          return;
        }
        this._scanBusy = true;
        try {
          const found = await this.decodeFrameQr(this.nativeVideo, null);
          if (found) {
            if (this._lastQrLoc) this.snapScanFrameToQr(this.nativeVideo, host, this._lastQrLoc);
            try {
              const shot = this.captureVideoShot(this.nativeVideo);
              if (shot) this._lastPaperDataUrl = shot;
            } catch (_e) {}
            this._scanBusy = false;
            this.onQr(found);
            return;
          }
          this._scanMiss = (this._scanMiss || 0) + 1;
          if (this._scanMiss === 50) {
            this.setStatus('Yashil ramkaga tuting — kerak bo‘lsa chiroqni yoqing');
          } else if (this._scanMiss === 130) {
            this.setStatus('O‘qilmasa «Rasmga olish» yoki qo‘lda kiritish');
          }
        } catch (e) {}
        this._scanBusy = false;
        this.nativeLoop = setTimeout(tick, 32);
      };
      this.nativeLoop = setTimeout(tick, 80);
      this._focusTimer = setInterval(() => {
        if (!this.scanning) return;
        const t = this.videoTrack();
        if (!t || !t.getCapabilities) return;
        try {
          const caps = t.getCapabilities() || {};
          if (caps.focusMode && caps.focusMode.indexOf('continuous') >= 0) return;
          if (caps.focusMode && caps.focusMode.indexOf('single-shot') >= 0) {
            t.applyConstraints({ advanced: [{ focusMode: 'single-shot' }] }).catch(() => {});
          }
        } catch (e) {}
      }, 2500);
      return true;
    } catch (e) {
      this.stopNative();
      return false;
    }
  },

  stopNative() {
    if (this.nativeLoop) {
      try { cancelAnimationFrame(this.nativeLoop); } catch (e) {}
      try { clearTimeout(this.nativeLoop); } catch (e) {}
      this.nativeLoop = null;
    }
    if (this._focusTimer) {
      clearInterval(this._focusTimer);
      this._focusTimer = null;
    }
    if (this.nativeStream) {
      this.nativeStream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
      this.nativeStream = null;
    }
    this.nativeVideo = null;
    this._scanCanvas = null;
    this._scanCanvas2 = null;
    this._scanMiss = 0;
    this._torchOn = false;
    const host = document.getElementById('chek-scan-cam');
    if (host) host.classList.remove('chek-scan-native');
  },

  async stopCamera() {
    this.scanning = false;
    this.stopNative();
    if (this.scanner) {
      try { await this.scanner.stop(); } catch (e) {}
      try { this.scanner.clear(); } catch (e) {}
      this.scanner = null;
    }
  },

  async scanFile(file) {
    this.setStatus('Rasm o‘qilmoqda…', 'busy');
    try {
      await this.stopCamera();
      try {
        const shot = await this.fileToDataUrl(file);
        if (shot) this._lastPaperDataUrl = shot;
      } catch (_e) {}
      let text = '';
      try {
        await this.loadLib();
        const host = this.camBox();
        if (host) host.innerHTML = '';
        const tmp = new window.Html5Qrcode(host ? 'chek-scan-cam' : 'chek-scan-file-sink');
        text = await tmp.scanFile(file, true);
        try { tmp.clear(); } catch (e) {}
      } catch (e1) {
        text = '';
      }
      if (!text) {
        await this.loadJsQr();
        text = await new Promise((resolve) => {
          const img = new Image();
          const url = URL.createObjectURL(file);
          img.onload = () => {
            try {
              const c = document.createElement('canvas');
              const max = 1000;
              const sc = Math.min(1, max / Math.max(img.width, img.height));
              c.width = Math.max(1, Math.round(img.width * sc));
              c.height = Math.max(1, Math.round(img.height * sc));
              const ctx = c.getContext('2d', { willReadFrequently: true });
              ctx.drawImage(img, 0, 0, c.width, c.height);
              const hit = this.decodeJsQr(ctx.getImageData(0, 0, c.width, c.height));
              URL.revokeObjectURL(url);
              resolve(hit || '');
            } catch (e2) {
              URL.revokeObjectURL(url);
              resolve('');
            }
          };
          img.onerror = () => { URL.revokeObjectURL(url); resolve(''); };
          img.src = url;
        });
      }
      if (!text) throw new Error('no-qr');
      await this.onQr(text);
    } catch (e) {
      this.setStatus('QR rasmda topilmadi. Chekdagi QR ni yaqinroq, tekis va yorug‘ qilib oling.', 'bad');
      this.toast('QR rasmda topilmadi');
    }
  },

  submitPaste() {
    const el = document.getElementById('chek-qr-text');
    const t = el && el.value.trim();
    if (!t) { this.toast('QR havolasini yozing'); return; }
    this.onQr(t);
  },

  openManual(plate, keepValues) {
    this.openPlate = plate || this.openPlate;
    this.render();
    const modal = document.getElementById('chek-manual-modal');
    const title = document.getElementById('chek-manual-title');
    const d = this.driverOf(this.openPlate);
    if (title) {
      title.textContent = ((d.shortName || d.fullName || '') + ' · ' + (this.openPlate || '')).trim() + ' — qo‘lda';
    }
    const term = document.getElementById('chek-m-term');
    const rno = document.getElementById('chek-m-rno');
    const when = document.getElementById('chek-m-when');
    const fb = document.getElementById('chek-m-fb');
    const paste = document.getElementById('chek-m-paste');
    const paperTerm = (this.paperItem && this.isOfdTerminal(this.paperItem.terminalId))
      ? String(this.paperItem.terminalId).replace(/\s+/g, '')
      : '';
    const hintTerm = paperTerm || this.lastTerminalFor(this.openPlate);
    if (!keepValues) {
      // Faqat ochiq qog‘oz terminalini qo‘yamiz (shu chek). Eski VG… avto-to‘ldirilmaydi.
      if (term) term.value = paperTerm || '';
      if (rno) rno.value = '';
      if (fb) fb.value = '';
      if (when) when.value = '';
      if (paste) paste.value = '';
    } else if (term && !String(term.value || '').trim() && paperTerm) {
      term.value = paperTerm;
    }
    this.renderManualTermChips();
    this.setManualStatus(paperTerm ? ('Terminal: ' + paperTerm) : '');
    if (modal) {
      modal.classList.add('open');
      modal.setAttribute('aria-hidden', 'false');
    }
    setTimeout(() => { if (rno) rno.focus(); }, 50);
  },

  /** Zapravka nomini solishtirish uchun normallashtirish (OOO/MCHJ/qo‘shtirnoqlarsiz) */
  normMerchant(s) {
    return String(s || '')
      .toUpperCase()
      .replace(/["«»'`’]/g, ' ')
      .replace(/\b(OOO|MCHJ|LLC|AJ|XK|QK)\b/g, ' ')
      .replace(/[^A-Z0-9А-ЯЁ ]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  },

  /** Saqlangan cheklardan: zapravka nomi → terminal (shu mashina birinchi) */
  merchantTerminalMap() {
    const map = [];
    const seen = {};
    const add = (r) => {
      if (!r || !r.ofdOk || !r.merchant || !r.terminalId) return;
      const key = this.normMerchant(r.merchant);
      const term = String(r.terminalId).replace(/\s+/g, '').toUpperCase();
      if (key.length < 5 || seen[key] || !this.isOfdTerminal(term)) return;
      seen[key] = 1;
      map.push({ key, term, name: String(r.merchant).trim() });
    };
    (this.forPlate(this.openPlate) || []).forEach(add);
    (this.items || []).forEach(add);
    return map;
  },

  /** OCR/matn ichida zapravka nomi bo‘lsa — shu nomning terminali (eng uzun mos nom) */
  matchTerminalByMerchant(text) {
    const hay = this.normMerchant(text);
    if (!hay) return '';
    let best = null;
    this.merchantTerminalMap().forEach((m) => {
      if (hay.includes(m.key) && (!best || m.key.length > best.key.length)) best = m;
    });
    return best ? best.term : '';
  },

  renderManualTermChips() {
    const box = document.getElementById('chek-m-term-chips');
    if (!box) return;
    const pool = this.knownTerminalPool().concat(this.fleetTerminalSeeds());
    const names = {};
    (this.items || []).forEach((r) => {
      if (r && r.terminalId && r.merchant && !names[r.terminalId]) {
        names[r.terminalId] = String(r.merchant).replace(/["«»]/g, '').trim();
      }
    });
    const plateTerms = {};
    (this.forPlate(this.openPlate) || []).forEach((r) => {
      if (r && r.ofdOk && r.terminalId) plateTerms[String(r.terminalId).replace(/\s+/g, '').toUpperCase()] = 1;
    });
    const seen = {};
    const list = [];
    pool.forEach((t) => {
      t = String(t || '').replace(/\s+/g, '').toUpperCase().trim();
      if (!this.isOfdTerminal(t) || seen[t]) return;
      seen[t] = 1;
      list.push({ t, full: names[t] || '', star: !!plateTerms[t] });
    });
    // Shu mashinaniki birinchi
    list.sort((a, b) => (b.star - a.star));
    this._termChipList = list;
    this.paintTermChips();
  },

  /** FM maydoniga yozilganiga qarab (qidiruv) tugmalarni filtrlaydi — balandlik oshmaydi */
  paintTermChips() {
    const box = document.getElementById('chek-m-term-chips');
    if (!box) return;
    const inp = document.getElementById('chek-m-term');
    const q = String((inp && inp.value) || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const all = this._termChipList || [];
    const rows = q
      ? all.filter((r) => r.t.includes(q) || (q.length >= 3 && r.full.toUpperCase().replace(/[^A-Z0-9]/g, '').includes(q)))
      : all;
    if (!rows.length) {
      box.innerHTML = q
        ? '<span style="font-size:11px;color:#64748b;white-space:nowrap;">Mos zapravka yo‘q — to‘liq FM yoki qog‘ozdan OCR qiling</span>'
        : '';
      return;
    }
    box.innerHTML = rows.slice(0, 6).map((r) => {
      const short = r.full ? (' · ' + this.esc(r.full.slice(0, 14))) : '';
      const star = r.star ? '★ ' : '';
      return `<button type="button" class="btn btn-light" data-m-term="${this.esc(r.t)}" style="flex:0 0 auto;white-space:nowrap;font-size:11px;padding:3px 8px;border-radius:999px;${r.star ? 'border-color:#1a5fb4;' : ''}">${star}${this.esc(r.t.slice(0, 4))}…${this.esc(r.t.slice(-4))}${short}</button>`;
    }).join('');
    box.querySelectorAll('[data-m-term]').forEach((btn) => {
      btn.onclick = () => {
        const term = document.getElementById('chek-m-term');
        if (term) {
          term.value = btn.getAttribute('data-m-term') || '';
          term.focus();
          this.paintTermChips();
        }
      };
    });
  },

  closeManual() {
    const modal = document.getElementById('chek-manual-modal');
    this.setManualStatus('');
    if (modal) {
      modal.classList.remove('open');
      modal.setAttribute('aria-hidden', 'true');
    }
  },

  async submitManual() {
    if (this._busy) return;
    this.applyManualPaste();
    let receiptNo = String(((document.getElementById('chek-m-rno') || {}).value) || '').replace(/\s+/g, '').trim();
    let fiscalSign = String(((document.getElementById('chek-m-fb') || {}).value) || '').replace(/\s+/g, '').trim();
    let terminalId = String(((document.getElementById('chek-m-term') || {}).value) || '').replace(/\s+/g, '').toUpperCase().trim();
    let when = String(((document.getElementById('chek-m-when') || {}).value) || '').trim();
    if (!receiptNo) {
      this.setManualStatus('Chek № ni yozing', 'bad');
      this.toast('Chek № ni yozing');
      return;
    }
    if (!fiscalSign && !terminalId) {
      this.setManualStatus('FB (fiskal belgi) YOKI FM/Terminal ni yozing', 'bad');
      this.toast('FB yoki FM/Terminal ni yozing');
      return;
    }
    this.setManualStatus('OFD dan to‘liq chek qidirilmoqda…', 'busy');
    this._busy = true;
    this.flash();
    const keep = { receiptNo, fiscalSign, terminalId, when };
    const pool = this.knownTerminalPool().slice(0, 16);
    if (this.paperItem && this.paperItem.terminalId) pool.unshift(this.paperItem.terminalId);

    const applyHit = (d) => {
      if (d && d.item && d.item.ofdOk) {
        this.closeManual();
        this.beep();
        this.applyItems([d.item].concat(Array.isArray(d.items) ? d.items : []));
        this.render();
        this.selectedId = String(d.item.id);
        this.highlightId = d.item.id;
        this.rememberTerminal(this.openPlate, d.item.terminalId);
        this.openPaper(d.item, true, !!d.duplicate);
        this.toast(d.duplicate ? 'Bu chek oldinroq o‘tgan — tizimga qo‘shgansiz' : ('Topildi: ' + (this.money(d.item.amount) || d.item.merchant || 'chek')));
        return true;
      }
      if (d && d.item && d.item.ofdPending) {
        this.closeManual();
        this.beep();
        this.applyItems([d.item].concat(Array.isArray(d.items) ? d.items : []));
        this.render();
        this.selectedId = String(d.item.id);
        this.highlightId = d.item.id;
        if (d.item.terminalId) this.rememberTerminal(this.openPlate, d.item.terminalId);
        this.openPaper(d.item, true, !!d.duplicate);
        this.toast(d.duplicate ? 'Bu chek oldinroq o‘tgan — tizimga qo‘shgansiz' : 'Saqlandi (OFD kutilmoqda) — Soliq chiqarganda o‘zi to‘ldiradi');
        return true;
      }
      return false;
    };

    const saveClientHit = async (hit) => {
      const q = new URLSearchParams({
        t: String(hit.terminalId || '').slice(0, 40),
        r: String(hit.receiptNo || receiptNo).slice(0, 40),
        c: String(hit.stamp || '').slice(0, 14),
        s: String(hit.fiscalSign || fiscalSign).slice(0, 40)
      });
      const body = {
        plate: this.openPlate,
        manualLookup: true,
        clientOfd: true,
        skipServerOfd: true,
        receiptNo: hit.receiptNo || receiptNo,
        fiscalSign: hit.fiscalSign || fiscalSign,
        terminalId: hit.terminalId,
        fm: hit.terminalId,
        paidAt: hit.stamp,
        qr: 'https://ofd.soliq.uz/check?' + q.toString(),
        ofd: hit.ofd,
        knownTerminals: pool
      };
      return vmApi('/api/office/cheks/scan', {
        method: 'POST',
        body: JSON.stringify(body),
        timeoutMs: 15000
      });
    };

    try {
      // 1) Brauzer Soliq (parallel terminallar + sana + qisman FM)
      let clientHit = await this.lookupManualClient(receiptNo, fiscalSign, terminalId, pool, when);
      if (clientHit) {
        this.setManualStatus('Topildi — saqlanmoqda…', 'busy');
        const d = await saveClientHit(clientHit);
        if (applyHit(d)) return;
      }

      // 2) Server zaxira
      this.setManualStatus('Server orqali qidirilmoqda…', 'busy');
      const d2 = await vmApi('/api/office/cheks/scan', {
        method: 'POST',
        body: JSON.stringify({
          plate: this.openPlate,
          manualLookup: true,
          receiptNo,
          fiscalSign: fiscalSign || undefined,
          terminalId: terminalId || undefined,
          fm: terminalId || undefined,
          paidAt: when || undefined,
          allowPending: !!(this.isOfdTerminal(terminalId) && receiptNo && fiscalSign),
          knownTerminals: pool.concat(this.fleetTerminalSeeds()).slice(0, 18)
        }),
        timeoutMs: 20000
      });
      if (applyHit(d2)) return;

      let err = (d2 && d2.error) || 'OFD topilmadi. Chek № + FB ni qog‘ozdan tekshiring. Eng yaxshisi — QR skaner.';
      if (d2 && d2.pending) {
        err = d2.error;
      } else if (this._ofdPendingSeen) {
        err = 'OFD da chek hali shakllanmoqda (terminal «' + this._ofdPendingSeen + '» tasdiqlandi). 2–5 daqiqadan keyin «OFD dan topish» ni qayta bosing.';
      } else if (this.isOfdTerminal(terminalId)) {
        const ofdTxt = this._ofdLastMsg ? (' (OFD: ' + this._ofdLastMsg + ')') : '';
        err = 'OFD da «' + terminalId + '» + Chek № ' + receiptNo + ' topilmadi' + ofdTxt + '. Qog‘ozdagi FM, Chek №, FB va sana-vaqtni tekshiring.';
      } else if (d2 && d2.needFm) {
        err = 'Terminal kerak: qog‘ozdagi Terminal (14 belgi LG…/VG…) ni yozing — «PAX» emas.';
      }
      this.setManualStatus(err, 'bad');
      this.toast(err);
      const termEl = document.getElementById('chek-m-term');
      if (termEl) {
        termEl.value = terminalId || (this.paperItem && this.paperItem.terminalId) || '';
        termEl.focus();
      }
    } catch (e) {
      let msg = (e && e.message) || 'OFD qidiruv xato';
      if (/sekin|abort|timeout/i.test(msg)) {
        msg = 'Server javobi kechikdi (OFD qidiruvi vaqtida tugamadi). 1 daqiqadan keyin «OFD dan topish» ni qayta bosing.';
      }
      this.setManualStatus(msg, 'bad');
      this.toast(msg);
      const rno = document.getElementById('chek-m-rno');
      const fb = document.getElementById('chek-m-fb');
      const term = document.getElementById('chek-m-term');
      if (rno) rno.value = keep.receiptNo;
      if (fb) fb.value = keep.fiscalSign;
      if (term) term.value = keep.terminalId || '';
    } finally {
      this._busy = false;
    }
  },

  async closeScan() {
    await this.stopCamera();
    const modal = document.getElementById('chek-scan-modal');
    const cam = document.getElementById('chek-scan-cam');
    if (cam) {
      cam.classList.remove('is-on');
      cam.innerHTML = '';
    }
    this.setStatus('');
    if (modal) {
      modal.classList.remove('open');
      modal.setAttribute('aria-hidden', 'true');
    }
  },

  paperSig(r) {
    if (!r) return '';
    return [r.id, r.ofdOk, r.amount, r.merchant, r.address, r.inn, r.cardNumber, r.cardLast4, r.cardType, r.cardSource, r.fleetCardLast4, r.cardMatch, r.ofdLat, r.ofdLng, (r.items || []).length, r.ofdNote, this.paperFromScan, this.paperDup].join('|');
  },

  openPaper(row, fromScan, dup, opts) {
    this.paperItem = row;
    this.paperFromScan = !!fromScan;
    this.paperDup = !!dup;
    const box = document.getElementById('chek-paper');
    const modal = document.getElementById('chek-paper-modal');
    const title = document.getElementById('chek-paper-title');
    const again = document.getElementById('chek-paper-again');
    const sig = this.paperSig(row);
    if (box && sig !== this._paperSig) {
      box.innerHTML = this.paperHtml(row);
      this._paperSig = sig;
    }
    if (row && row.ofdOk) this.rememberTerminal(row.plate || this.openPlate, row.terminalId);
    if (title) title.textContent = fromScan ? (dup ? 'Chek avval saqlangan' : 'Yangi fiskal chek') : 'Fiskal chek';
    if (again) again.style.display = '';
    if (modal) {
      modal.classList.add('open');
      modal.setAttribute('aria-hidden', 'false');
    }
    // Karta yo'q — OCR paneli ochilsin (qo‘lda input yo‘q)
    const shouldOpenCard = row && this.needsCard(row);
    if ((opts && opts.openEdit) || shouldOpenCard) {
      const det = box && box.querySelector('.chek-p-manual');
      if (det) {
        det.open = true;
        setTimeout(() => {
          try { det.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) {}
          const ocrBtn = document.getElementById('chek-ocr-shot');
          if (ocrBtn && shouldOpenCard) {
            try { ocrBtn.focus(); } catch (e) {}
          }
        }, 80);
      }
    }
    this.watchPendingPaper();
  },

  watchPendingPaper() {
    const row = this.paperItem;
    const needAmount = row && !row.ofdOk;
    const needPlace = row && this.needsOfdPlace(row);
    if (!row || (!needAmount && !needPlace)) {
      if (this.pendingTimer) {
        clearTimeout(this.pendingTimer);
        this.pendingTimer = null;
      }
      this._watchId = '';
      return;
    }
    const id = String(row.id || '');
    const watchKey = id + ':' + (needAmount ? 'a' : '') + (needPlace ? 'p' : '');
    if (this.pendingTimer && this._watchId === watchKey) return;
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    this._watchId = watchKey;
    this._ofdTries = 0;
    const tick = () => {
      const cur = this.paperItem;
      if (!cur || String(cur.id) !== id) {
        this.pendingTimer = null;
        return;
      }
      const stillNeed = !cur.ofdOk || this.needsOfdPlace(cur);
      if (!stillNeed) {
        this.pendingTimer = null;
        return;
      }
      this.refreshOfd(true);
      this._ofdTries = (this._ofdTries || 0) + 1;
      // Manzil/GPS uchun 2–3 marta yetarli; keyin to‘xtaydi
      if (cur.ofdOk && this._ofdTries >= 3 && this.needsOfdPlace(cur)) {
        this.pendingTimer = null;
        return;
      }
      const wait = this._ofdTries < 8 ? 2500 : 15000;
      this.pendingTimer = setTimeout(tick, wait);
    };
    this.pendingTimer = setTimeout(tick, 500);
  },

  closePaper() {
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    const closed = this.paperItem;
    const modal = document.getElementById('chek-paper-modal');
    if (modal) {
      modal.classList.remove('open');
      modal.setAttribute('aria-hidden', 'true');
    }
    this.paperItem = null;
    this.paperFromScan = false;
    this.paperDup = false;
    this._paperSig = '';
    this._watchId = '';
    if (closed && closed.plate) this.openPlate = closed.plate;
    if (closed && closed.id && String(closed.id).indexOf('tmp') !== 0) {
      this.highlightId = closed.id;
      this.selectedId = String(closed.id);
    }
    this.render();
    this.kickPending();
  },

  async onQr(text) {
    if (this._busy) return;
    const raw = String(text || '').trim();
    const draft = this.parseQr(raw);
    if (!draft) {
      this.setStatus('Bu soliq/OFD chek QR emas. Chekdagi pastki QR ni skanerlang.', 'bad');
      this.toast('Bu OFD chek QR emas');
      return;
    }
    this._busy = true;
    this.flash();
    this.beep();
    this.pingLive(draft);
    const paperShot = this._lastPaperDataUrl || '';
    try {
      await this.closeScan();
      // draft.qr = skanerdan kelgan asl OFD havola
      this.openPaper(Object.assign({ id: 'tmp_scan', qr: raw, qrSource: 'scan' }, draft), true, false);
      // OCR ni scan bilan parallel — UI bloklanmasin
      const ocrPromise = paperShot
        ? this.ocrPaperText(paperShot).catch(() => '')
        : Promise.resolve('');
      const d = await vmApi('/api/office/cheks/scan', {
        method: 'POST',
        body: JSON.stringify({ plate: this.openPlate, qr: raw, qrSource: 'scan' }),
        timeoutMs: 15000
      });
      if (d.item) this.applyItems([d.item].concat(Array.isArray(d.items) ? d.items : []));
      else if (Array.isArray(d.items)) this.applyItems(d.items);
      this.render();
      if (d.item) {
        let item = d.item;
        // OFD kartani bermasa — skaner suratidan OCR (parallel natija)
        const needOcr = !item.cardLast4 && (
          this.needsCard(item) ||
          item.ofdOk ||
          item.cardTotal > 0 ||
          item.cardType ||
          item.payMethod === 'Bank kartasi'
        );
        if (needOcr && paperShot) {
          const ocrText = await ocrPromise;
          if (ocrText && this.extractCardFromText(ocrText)) {
            try {
              const d2 = await vmApi('/api/office/cheks/update', {
                method: 'POST',
                body: JSON.stringify({ id: item.id, fromOcr: true, ocrText: ocrText })
              });
              if (d2.item) {
                this.applyItems([d2.item].concat(Array.isArray(d2.items) ? d2.items : []));
                item = d2.item;
                if (item.cardMatch === 'mismatch') this.toast('⚠ OCR: chek kartasi park bilan mos emas!');
                else if (item.cardLast4) this.toast('OCR: karta •••• ' + item.cardLast4);
              }
            } catch (_e) {
              const ocrItem = await this.applyOcrCardToItem(item, paperShot);
              if (ocrItem) item = ocrItem;
            }
          } else if (this.needsCard(item)) {
            // OCR matn bo‘sh — foydalanuvchi qayta surat olishi mumkin
            this.toast('OFD karta bermadi — «Qog‘ozdan o‘qish» bilan surat oling');
          }
        }
        const keep = this.paperItem && (
          String(this.paperItem.id) === 'tmp_scan' ||
          String(this.paperItem.id) === String(item.id)
        );
        if (keep) {
          this.openPaper(item, true, !!d.duplicate);
          this.refreshOfd(true);
        } else {
          this.highlightId = item.id;
          this.render();
          this.kickPending();
        }
      } else {
        this.toast(d.duplicate ? 'Bu chek oldinroq o‘tgan — tizimga qo‘shgansiz' : 'Chek saqlandi');
      }
    } catch (e) {
      this.toast(e.message || 'Chek saqlanmadi');
      if (this.paperItem && String(this.paperItem.id) === 'tmp_scan') {
        this.paperItem.ofdNote = e.message || 'Serverga yozilmadi. Internetni tekshiring.';
        this.openPaper(this.paperItem, true, false);
      }
    } finally {
      this._busy = false;
    }
  },

  async retryOcrFromLastShot() {
    const item = this.paperItem;
    if (!item || !item.id || String(item.id).indexOf('tmp') === 0) {
      this.toast('Avval chek saqlansin');
      return;
    }
    if (!this._lastPaperDataUrl) {
      this.toast('Oxirgi surat yo‘q — «Qog‘ozdan o‘qish» bilan yangi rasm oling');
      return;
    }
    const updated = await this.applyOcrCardToItem(item, this._lastPaperDataUrl);
    if (updated) {
      this.paperItem = updated;
      this.openPaper(updated, this.paperFromScan, this.paperDup);
      this.render();
    }
  },

  async ocrFromFile(file) {
    const item = this.paperItem;
    if (!item || !item.id || String(item.id).indexOf('tmp') === 0) {
      this.toast('Avval chek saqlansin');
      return;
    }
    const dataUrl = await this.fileToDataUrl(file);
    if (!dataUrl) {
      this.toast('Rasm o‘qilmadi');
      return;
    }
    this._lastPaperDataUrl = dataUrl;
    const updated = await this.applyOcrCardToItem(item, dataUrl);
    if (updated) {
      this.paperItem = updated;
      this.openPaper(updated, this.paperFromScan, this.paperDup);
      this.render();
    }
  },

  async refreshOfd(silent) {
    const id = this.paperItem && this.paperItem.id;
    if (!id || String(id).indexOf('tmp') === 0) return;
    if (!this._refBusyIds) this._refBusyIds = new Set();
    const key = String(id);
    if (this._refBusyIds.has(key)) return;
    this._refBusyIds.add(key);
    if (!silent) this.toast('OFD dan qayta so‘ralmoqda…');
    try {
      const d = await this.postRefresh(this.paperItem);
      if (d.item) this.applyItems([d.item].concat(Array.isArray(d.items) ? d.items : []));
      else if (Array.isArray(d.items)) this.applyItems(d.items);
      if (d.item) {
        let item = d.item;
        if (this.needsCard(item) && this._lastPaperDataUrl && !item.cardLast4) {
          const ocrItem = await this.applyOcrCardToItem(item, this._lastPaperDataUrl);
          if (ocrItem) item = ocrItem;
        }
        const stillOpen = this.paperItem && String(this.paperItem.id) === key;
        if (stillOpen) {
          const was = this.paperItem.ofdOk;
          this.paperItem = item;
          this.openPaper(item, this.paperFromScan, this.paperDup);
          if (!silent) this.toast(item.ofdOk ? 'OFD dan to‘liq chek keldi' : (item.ofdNote || 'Hali shakllanmoqda'));
          else if (item.ofdOk && !was) {
            this.beep();
            this.toast('OFD dan to‘liq chek keldi');
          }
        } else if (item.ofdOk && !this.scanning) {
          this.highlightId = d.item.id;
        }
      }
      this.render();
    } catch (e) {
      if (!silent) this.toast(e.message || 'OFD ochilmadi');
    } finally {
      this._refBusyIds.delete(key);
    }
  },

  async refreshAllOfd() {
    if (this._refreshAllBusy) return;
    this._refreshAllBusy = true;
    const btn = document.getElementById('chek-refresh-all');
    const prevTxt = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'OFD tekshirilmoqda…';
    }
    try {
      const d = await vmApi('/api/office/cheks/refresh-all', {
        method: 'POST',
        body: JSON.stringify({ month: this.currentYm() }),
        timeoutMs: 45000
      });
      if (Array.isArray(d.items)) this.applyItems(d.items);
      this._renderSig = '';
      this.render();
      const chk = Number(d.checked || 0);
      const gps = Number(d.gpsFound || 0);
      const crd = Number(d.cardsFound || 0);
      const rem = Number(d.remaining || 0);
      if (!chk) {
        this.toast('Barcha cheklar allaqachon yangilangan');
      } else {
        this.toast(`${chk} ta chek tekshirildi: ${gps} ta GPS, ${crd} ta karta topildi${rem > 0 ? ` (yana ${rem} ta qoldi)` : ''}`);
      }
    } catch (e) {
      this.toast((e && e.message) || 'OFD dan yangilab bo‘lmadi');
    } finally {
      this._refreshAllBusy = false;
      const curBtn = document.getElementById('chek-refresh-all');
      if (curBtn) {
        curBtn.disabled = false;
        curBtn.textContent = prevTxt || 'OFD yangilash';
      }
    }
  },

  async saveManual() {
    const id = this.paperItem && this.paperItem.id;
    const amt = document.getElementById('chek-manual-amt');
    const mer = document.getElementById('chek-manual-mer');
    if (!id || String(id).indexOf('tmp') === 0) {
      this.toast('Avval chek saqlansin');
      return;
    }
    const body = { id };
    if (mer) body.merchant = mer.value;
    if (amt && String(amt.value).trim()) body.amount = amt.value;
    // Karta qo‘lda yuborilmaydi — faqat OCR
    try {
      const d = await vmApi('/api/office/cheks/update', {
        method: 'POST',
        body: JSON.stringify(body)
      });
      if (d.item) this.applyItems([d.item].concat(Array.isArray(d.items) ? d.items : []));
      else if (Array.isArray(d.items)) this.applyItems(d.items);
      if (d.item) {
        this.paperItem = d.item;
        this.openPaper(d.item, this.paperFromScan, this.paperDup);
      }
      this.render();
      this.toast('Chek yangilandi');
    } catch (e) {
      this.toast(e.message || 'Saqlanmadi');
    }
  },

  async remove(id) {
    if (!id || String(id).indexOf('tmp') === 0) return;
    if (!confirm('Shu chek o‘chirilsinmi? (faqat shu bo‘lim, hisobotga tegmaydi)')) return;
    try {
      if (!this.deletedIds) this.deletedIds = new Set();
      this.deletedIds.add(String(id));
      const d = await vmApi('/api/office/cheks/delete', {
        method: 'POST',
        body: JSON.stringify({ id })
      });
      this.items = (this.items || []).filter((x) => String(x.id) !== String(id));
      if (Array.isArray(d.items)) this.applyItems(d.items);
      this.items = (this.items || []).filter((x) => !this.deletedIds.has(String(x.id)));
      this.closePaper();
      if (String(this.selectedId) === String(id)) this.selectedId = '';
      if (String(this.highlightId) === String(id)) this.highlightId = '';
      this._renderSig = '';
      this.render();
      this.toast('Chek o‘chirildi');
    } catch (e) {
      this.toast(e.message || 'O‘chirilmadi');
    }
  }
};

window.VMCheks = VMCheks;
document.addEventListener('DOMContentLoaded', () => {
  if (!document.getElementById('chek-fleet')) return;
  try {
    const saved = String(localStorage.getItem('vm_chek_period') || '').slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(saved)) VMCheks.periodYm = saved;
    const savedDay = String(localStorage.getItem('vm_chek_day') || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(savedDay)) VMCheks.periodDay = savedDay;
  } catch (e) {}
  if (!VMCheks.periodYm) VMCheks.periodYm = VMCheks.ymNow();
  VMCheks.bind();
  VMCheks.load();
  setTimeout(() => { if (!VMCheks.drivers().length) VMCheks.load(); }, 700);
});
