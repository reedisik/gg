/* SereAero — PWA pentru monitorizarea mai multor sere aeroponice (ESP32)
 * Surse de date: Demo (simulat), Firebase Realtime Database (stream SSE REST), ESP32 local (HTTP).
 * Fără dependențe externe: funcționează offline după prima încărcare.
 */
'use strict';

/* ================== 1. Definiția senzorilor ================== */
// key = cheia din JSON-ul trimis de ESP32. min/max = interval optim implicit (editabil în Setări).
const GROUPS = [
  { id: 'clima', name: 'Climă interior', hw: 'SHT31 · VEML7700', sensors: [
    { key: 'air_temp', name: 'Temperatură aer', unit: '°C', dec: 1, min: 18, max: 26 },
    { key: 'air_hum', name: 'Umiditate aer', unit: '%', dec: 0, min: 55, max: 80 },
    { key: 'lux', name: 'Lumină', unit: 'lux', dec: 0, min: 8000, max: 60000 },
  ]},
  { id: 'solutie', name: 'Soluție nutritivă', hw: 'ADS1115 · DS18B20 ×2', sensors: [
    { key: 'ph', name: 'pH', unit: '', dec: 2, min: 5.5, max: 6.5 },
    { key: 'ec', name: 'Conductivitate EC', unit: 'mS/cm', dec: 2, min: 1.2, max: 2.4 },
    { key: 'sol_temp', name: 'Temp. soluție', unit: '°C', dec: 1, min: 18, max: 22 },
    { key: 'root_temp', name: 'Temp. rădăcini', unit: '°C', dec: 1, min: 18, max: 24 },
  ]},
  { id: 'ceata', name: 'Presiune & ceață', hw: 'ADS1115 A1 · traductor 0–10 bar', sensors: [
    { key: 'pressure', name: 'Presiune linie', unit: 'bar', dec: 2, min: 5.5, max: 8.0 },
    { key: 'mist_cycles', name: 'Cicluri ceață azi', unit: '', dec: 0, min: null, max: null },
  ]},
  { id: 'rezervor', name: 'Rezervor', hw: 'JSN-SR04T · 2 flotoare', sensors: [
    { key: 'level_pct', name: 'Nivel apă', unit: '%', dec: 0, min: 25, max: 100 },
    { key: 'level_cm', name: 'Distanță senzor', unit: 'cm', dec: 1, min: null, max: null },
    { key: 'float_low', name: 'Flotor minim', type: 'bool', on: 'Apă OK', off: 'NIVEL MINIM', badWhen: false },
    { key: 'float_high', name: 'Flotor maxim', type: 'bool', on: 'Plin', off: 'Sub maxim', badWhen: null },
  ]},
  { id: 'energie12', name: 'Energie 12V', hw: 'INA226', sensors: [
    { key: 'v12', name: 'Tensiune', unit: 'V', dec: 2, min: 11.5, max: 12.8 },
    { key: 'i12', name: 'Curent', unit: 'A', dec: 2, min: 0, max: 10 },
    { key: 'p12', name: 'Putere', unit: 'W', dec: 1, min: 0, max: 120 },
  ]},
  { id: 'retea', name: 'Rețea 230V', hw: 'PZEM-004T', sensors: [
    { key: 'ac_v', name: 'Tensiune rețea', unit: 'V', dec: 1, min: 207, max: 253 },
    { key: 'ac_i', name: 'Curent', unit: 'A', dec: 2, min: 0, max: 10 },
    { key: 'ac_p', name: 'Putere', unit: 'W', dec: 0, min: 0, max: 2000 },
    { key: 'ac_e', name: 'Energie totală', unit: 'kWh', dec: 2, min: null, max: null },
    { key: 'ac_f', name: 'Frecvență', unit: 'Hz', dec: 1, min: 49.5, max: 50.5 },
    { key: 'ac_pf', name: 'Factor putere', unit: '', dec: 2, min: 0.8, max: 1 },
  ]},
  { id: 'sistem', name: 'Sistem ESP32', hw: 'Wi-Fi · NTP', sensors: [
    { key: 'rssi', name: 'Semnal Wi-Fi', unit: 'dBm', dec: 0, min: -75, max: -20 },
    { key: 'uptime', name: 'Funcționare', unit: 'h', dec: 1, min: null, max: null },
  ]},
];
const SENSORS = GROUPS.flatMap(g => g.sensors.map(s => ({ ...s, group: g.id })));
const NUMERIC = SENSORS.filter(s => s.type !== 'bool');
const BYKEY = Object.fromEntries(SENSORS.map(s => [s.key, s]));

const ACTUATORS = [
  { key: 'pump', name: 'Pompă înaltă presiune', sub: 'GPIO26 · MOSFET', type: 'bool' },
  { key: 'valve', name: 'Electrovalvă duze', sub: 'GPIO27 · ciclu ceață', type: 'bool' },
  { key: 'mix', name: 'Pompă amestec', sub: 'GPIO14 · recirculare', type: 'bool' },
  { key: 'led', name: 'Bandă LED', sub: 'GPIO25 · PWM 1 kHz', type: 'pwm' },
];
const CARD_KEYS = ['air_temp', 'air_hum', 'ph', 'ec', 'pressure', 'level_pct'];
const HIST_MAX = 240;
const OFFLINE_MS = 30000;

/* ================== 2. Stare & persistență ================== */
// STORE = date permanente pe dispozitiv; TEMP = sesiune fără „Ține-mă minte” (se șterge la închiderea browserului)
const mkStore = area => ({
  get(k, d) { try { const v = area().getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { area().setItem(k, JSON.stringify(v)); } catch {} },
  remove(k) { try { area().removeItem(k); } catch {} },
  keys() { try { const a = area(); return Array.from({ length: a.length }, (_, i) => a.key(i)); } catch { return []; } },
});
const STORE = mkStore(() => window.localStorage);
const TEMP = mkStore(() => window.sessionStorage);
// Chei per utilizator: fiecare cont are propriile sere, praguri și istoric
const LS = {
  k(key) { return `sere.u.${state.user.id}.${key}`; },
  get(key, d) { return STORE.get(this.k(key), d); },
  set(key, v) { STORE.set(this.k(key), v); },
  remove(key) { STORE.remove(this.k(key)); },
};
const DEFAULT_THR = Object.fromEntries(NUMERIC.map(s => [s.key, { min: s.min, max: s.max }]));
const state = {
  user: null,
  greenhouses: [],
  thr: { ...DEFAULT_THR },
  notify: false,
  live: {},      // id -> ultimul obiect de date
  last: {},      // id -> timestamp ultima recepție
  hist: {},      // id -> { key: [[t, v], ...] }
  conn: {},      // id -> conector activ
  err: {},       // id -> mesaj eroare
  view: { name: 'home' },
  notified: {},
};
function demoGreenhouses() {
  return [
    { id: uid(), name: 'Sera 1 — Salată', location: 'Cluj-Napoca', source: 'demo', seed: 1 },
    { id: uid(), name: 'Sera 2 — Căpșuni', location: 'Florești', source: 'demo', seed: 2 },
    { id: uid(), name: 'Sera 3 — Plante aromatice', location: 'Apahida', source: 'demo', seed: 3 },
  ];
}
function loadUserData(keepView = false) {
  const view = state.view;
  state.greenhouses = LS.get('list', null);
  if (!state.greenhouses) { state.greenhouses = demoGreenhouses(); saveList(); }
  state.thr = { ...DEFAULT_THR, ...LS.get('thr', {}) };
  state.notify = LS.get('notify', false);
  Object.assign(state, { live: {}, last: {}, hist: {}, err: {}, notified: {}, view: { name: 'home' } });
  if (keepView && view.name === 'detail' && gh(view.id)) state.view = view;
}
function uid() { return Math.random().toString(36).slice(2, 10); }
function saveList() { LS.set('list', state.greenhouses); scheduleSync(); }
function gh(id) { return state.greenhouses.find(g => g.id === id); }

/* ================== 2b. Conturi online (server Vercel + Redis) ================== */
const SESSION = {
  token() { return STORE.get('sere.token', null) || TEMP.get('sere.token', null); },
  user() { return STORE.get('sere.me', null) || TEMP.get('sere.me', null); },
  save(token, user, remember) {
    this.clear(); const st = remember ? STORE : TEMP;
    st.set('sere.token', token); st.set('sere.me', user); st.set('sere.remember', !!remember);
    const known = STORE.get('sere.known', []).filter(n => n.toLowerCase() !== user.username.toLowerCase());
    STORE.set('sere.known', [user.username, ...known].slice(0, 5));
  },
  setToken(token) { (STORE.get('sere.token', null) ? STORE : TEMP).set('sere.token', token); },
  remember() { return !!STORE.get('sere.token', null); },
  clear() { for (const s of [STORE, TEMP]) { s.remove('sere.token'); s.remove('sere.me'); s.remove('sere.remember'); } },
};
async function api(path, { method = 'GET', body, auth = true } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const t = SESSION.token(); if (auth && t) headers.Authorization = 'Bearer ' + t;
  let r;
  try { r = await fetch('/api/' + path, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' }); }
  catch { const e = new Error('Fără conexiune la internet'); e.offline = true; throw e; }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(j.error || `Eroare server (${r.status})`); e.status = r.status; e.code = j.code;
    if (r.status === 401 && auth && state.user) { endSession(); toast(e.message); }
    throw e;
  }
  return j;
}

// Sincronizare: serele, pragurile și notificările se salvează în cont; istoricul rămâne pe fiecare dispozitiv.
let syncT = null, syncState = 'ok';
function setSync(s) { syncState = s; scheduleRender(); }
function scheduleSync() {
  if (!state.user) return;
  LS.set('dirty', true); setSync('pending');
  clearTimeout(syncT); syncT = setTimeout(pushSync, 700);
}
async function pushSync() {
  if (!state.user) return;
  try {
    const r = await api('data', { method: 'PUT', body: { greenhouses: state.greenhouses, thr: state.thr, notify: state.notify } });
    LS.set('updated', r.updated); LS.set('dirty', false); setSync('ok');
  } catch (e) { if (e.status !== 401) setSync('err'); }
}
function applyServerData(d) {
  if (Array.isArray(d.greenhouses)) LS.set('list', d.greenhouses);
  if (d.thr) LS.set('thr', d.thr);
  if (d.notify !== undefined) LS.set('notify', d.notify);
  LS.set('updated', d.updated || Date.now()); LS.set('dirty', false);
}
async function pullSync() {
  if (!state.user) return;
  try {
    const { data } = await api('data');
    if (LS.get('dirty', false)) { await pushSync(); return; }
    if ((data.updated || 0) > LS.get('updated', 0)) {
      for (const g of state.greenhouses) { if (state.hist[g.id]) LS.set('hist.' + g.id, state.hist[g.id]); disconnect(g.id); }
      applyServerData(data); loadUserData(true);
      state.greenhouses.forEach(connect); build(); toast('Date actualizate din cont');
    }
    setSync('ok');
  } catch (e) { if (e.status !== 401) setSync(e.offline ? 'offline' : 'err'); }
}
addEventListener('online', () => { if (state.user) pullSync(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.user) pullSync(); });
setInterval(() => { if (state.user && document.visibilityState === 'visible') pullSync(); }, 60000);

// Conturi locale din versiunea anterioară: verificare parolă pentru mutarea lor online
const LEGACY = {
  users() { return STORE.get('sere.users', []); },
  find(name) { const n = name.trim().toLowerCase(); return this.users().find(u => u.username.toLowerCase() === n); },
  async hash(password, saltHex) {
    if (saltHex == null) return '';
    const enc = new TextEncoder();
    if (crypto.subtle) {
      const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
      const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: hexToBytes(saltHex), iterations: 150000 }, key, 256);
      return 'pbkdf2$' + bytesToHex(new Uint8Array(bits));
    }
    let h = saltHex + password;
    for (let i = 0; i < 5000; i++) h = sha256(h + password);
    return 'sha$' + h;
  },
  async verify(user, password) { return !!user && (await this.hash(password, user.salt)) === user.hash; },
  dataOf(user) {
    const pre = `sere.u.${user.id}.`;
    return { greenhouses: STORE.get(pre + 'list', null) || undefined, thr: STORE.get(pre + 'thr', null) || undefined, notify: STORE.get(pre + 'notify', false) };
  },
  moveTo(old, newId) { // istoricul local trece la noul ID, apoi contul local se șterge
    const pre = `sere.u.${old.id}.`;
    for (const k of STORE.keys()) if (k && k.startsWith(pre)) { const v = STORE.get(k, null); STORE.remove(k); if (k.startsWith(pre + 'hist.')) STORE.set(`sere.u.${newId}.` + k.slice(pre.length), v); }
    STORE.set('sere.users', this.users().filter(u => u.id !== old.id));
  },
};
function hexToBytes(h) { return new Uint8Array(h.match(/../g).map(x => parseInt(x, 16))); }
function bytesToHex(b) { return Array.from(b, x => x.toString(16).padStart(2, '0')).join(''); }
function sha256(str) { // implementare compactă, folosită doar când crypto.subtle lipsește
  const K = [], H = [], isP = n => { for (let i = 2; i * i <= n; i++) if (n % i === 0) return false; return true; };
  for (let n = 2, c = 0; c < 64; n++) if (isP(n)) { if (c < 8) H[c] = (Math.pow(n, 1 / 2) * 2 ** 32) | 0; K[c++] = (Math.pow(n, 1 / 3) * 2 ** 32) | 0; }
  const bytes = Array.from(new TextEncoder().encode(str)); const l = bytes.length * 8;
  bytes.push(0x80); while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(i > 3 ? 0 : (l >>> (i * 8)) & 255);
  const r = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < bytes.length; o += 64) {
    const w = []; for (let i = 0; i < 16; i++) w[i] = (bytes[o + i * 4] << 24) | (bytes[o + i * 4 + 1] << 16) | (bytes[o + i * 4 + 2] << 8) | bytes[o + i * 4 + 3];
    for (let i = 16; i < 64; i++) { const s0 = r(w[i - 15], 7) ^ r(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = r(w[i - 2], 17) ^ r(w[i - 2], 19) ^ (w[i - 2] >>> 10); w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0; }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, h].forEach((v, i) => H[i] = (H[i] + v) | 0);
  }
  return H.map(v => (v >>> 0).toString(16).padStart(8, '0')).join('');
}

/* ================== 3. Conectori de date ================== */
function ingest(id, data) {
  if (!data || typeof data !== 'object') return;
  const prev = state.live[id] || {};
  const merged = { ...prev, ...data };
  state.live[id] = merged;
  state.last[id] = Date.now();
  state.err[id] = null;
  const t = Date.now();
  const h = state.hist[id] || (state.hist[id] = {});
  for (const s of SENSORS) {
    const v = merged[s.key];
    if (v === undefined || v === null) continue;
    const arr = h[s.key] || (h[s.key] = []);
    arr.push([t, s.type === 'bool' ? (v ? 1 : 0) : Number(v)]);
    if (arr.length > HIST_MAX) arr.splice(0, arr.length - HIST_MAX);
  }
  checkAlarms(id);
  scheduleRender();
}

// --- Demo: simulare realistă a unei sere aeroponice ---
class DemoConn {
  constructor(g) {
    this.g = g; const k = g.seed || 1;
    this.s = {
      air_temp: 21 + k, air_hum: 68 - k * 2, lux: 30000 + k * 5000, ph: 5.9 + k * 0.05, ec: 1.6 + k * 0.15,
      sol_temp: 19.5, root_temp: 20.5, pressure: 6.8, level_cm: 18 + k * 4, ac_e: 120 + k * 37, mist_cycles: 140 + k * 11,
      uptime: 30 + k * 7, rssi: -55 - k * 4,
    };
    this.cmd = { pump: true, valve: false, mix: false, led: 70, auto: true };
    this.tick = 0;
    this.timer = setInterval(() => this.step(), 2000);
    this.step();
  }
  rw(key, sd, lo, hi, pull, target) {
    let v = this.s[key] + (Math.random() - 0.5) * sd + (target - this.s[key]) * pull;
    this.s[key] = Math.min(hi, Math.max(lo, v));
    return this.s[key];
  }
  step() {
    const s = this.s, c = this.cmd, k = this.g.seed || 1; this.tick++;
    if (c.auto) { // ciclu ceață: 4 s ON la fiecare 20 s (comprimat pentru demo)
      const ph = this.tick % 10; c.valve = ph < 2; c.mix = this.tick % 30 < 5;
      if (s.pressure < 6.0) c.pump = true; if (s.pressure > 7.4) c.pump = false; // histerezis acumulator
      if (ph === 0) s.mist_cycles++;
    }
    const drift = k === 3 ? 0.02 : 0;  // sera 3 are pH care urcă lent → alarmă
    const d = {
      air_temp: this.rw('air_temp', 0.25, 12, 34, 0.03, 21.5 + k * 0.8),
      air_hum: this.rw('air_hum', 1.2, 30, 95, 0.04, 70 - k * 3),
      lux: Math.round(this.rw('lux', 1800, 0, 90000, 0.05, 25000 + k * 9000)),
      ph: this.rw('ph', 0.02, 4.5, 7.8, k === 3 ? 0 : 0.05, 6.0),
      ec: this.rw('ec', 0.02, 0.5, 3.5, 0.05, 1.5 + k * 0.2),
      sol_temp: this.rw('sol_temp', 0.08, 14, 28, 0.04, 19.5 + k * 0.3),
      root_temp: this.rw('root_temp', 0.08, 14, 30, 0.04, 20.5 + k * 0.4),
      pressure: (s.pressure = Math.min(8.4, Math.max(3, c.valve ? s.pressure - 0.35 - Math.random() * 0.2 : c.pump ? s.pressure + 0.25 : s.pressure - 0.05))),
      level_cm: (s.level_cm = Math.min(70, s.level_cm + (c.valve ? 0.06 : 0.005))),
      ac_e: (s.ac_e += 0.0003),
      mist_cycles: s.mist_cycles,
      uptime: (s.uptime += 2 / 3600),
      rssi: Math.round(this.rw('rssi', 2, -90, -35, 0.1, -55 - k * 4)),
    };
    if (k === 3) this.s.ph = Math.min(7.2, this.s.ph + drift), d.ph = this.s.ph;
    if (d.level_cm > 62) s.level_cm = 18; // reumplere
    const tankH = 75;
    d.level_pct = Math.max(0, Math.min(100, (1 - (d.level_cm - 10) / (tankH - 10)) * 100));
    d.float_low = d.level_pct > 12; d.float_high = d.level_pct > 92;
    d.v12 = 12.25 - (c.pump ? 0.25 : 0) - (c.led / 100) * 0.2 + (Math.random() - 0.5) * 0.04;
    d.i12 = (c.pump ? 4.2 : 0) + (c.valve ? 0.6 : 0) + (c.mix ? 1.1 : 0) + (c.led / 100) * 3.5 + 0.18 + Math.random() * 0.1;
    d.p12 = d.v12 * d.i12;
    d.ac_v = 228 + (Math.random() - 0.5) * 6; d.ac_p = d.p12 / 0.88 + 6; d.ac_i = d.ac_p / d.ac_v / 0.93;
    d.ac_f = 50 + (Math.random() - 0.5) * 0.08; d.ac_pf = 0.92 + (Math.random() - 0.5) * 0.04;
    Object.assign(d, { pump: c.pump, valve: c.valve, mix: c.mix, led: c.led, auto: c.auto, ts: Date.now() });
    ingest(this.g.id, d);
  }
  async send(cmd) { Object.assign(this.cmd, cmd); this.step(); }
  close() { clearInterval(this.timer); }
}

// --- Firebase Realtime Database prin REST streaming (EventSource) ---
// Structură: /sere/{id}/live  (scris de ESP32)  și  /sere/{id}/cmd  (scris de aplicație)
class FirebaseConn {
  constructor(g) {
    this.g = g;
    this.base = (g.fbUrl || '').replace(/\/+$/, '');
    this.path = encodeURIComponent(g.fbPath || 'sera1');
    this.q = g.fbAuth ? `?auth=${encodeURIComponent(g.fbAuth)}` : '';
    this.open();
  }
  open() {
    if (!this.base) { state.err[this.g.id] = 'Lipsește URL-ul Firebase'; scheduleRender(); return; }
    try {
      this.es = new EventSource(`${this.base}/sere/${this.path}/live.json${this.q}`);
    } catch (e) { state.err[this.g.id] = 'URL Firebase invalid'; scheduleRender(); return; }
    const onPut = (ev, patch) => {
      try {
        const { path, data } = JSON.parse(ev.data);
        if (path === '/') { if (data) ingest(this.g.id, data); return; }
        const keys = path.split('/').filter(Boolean);
        if (keys.length === 1) ingest(this.g.id, patch ? data : { [keys[0]]: data });
      } catch {}
    };
    this.es.addEventListener('put', e => onPut(e, false));
    this.es.addEventListener('patch', e => onPut(e, true));
    this.es.addEventListener('auth_revoked', () => { state.err[this.g.id] = 'Token Firebase expirat'; scheduleRender(); });
    this.es.addEventListener('cancel', () => { state.err[this.g.id] = 'Acces refuzat (reguli Firebase)'; scheduleRender(); });
    this.es.onerror = () => { state.err[this.g.id] = 'Reconectare la Firebase…'; scheduleRender(); };
  }
  async send(cmd) {
    const r = await fetch(`${this.base}/sere/${this.path}/cmd.json${this.q}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...cmd, ts: Date.now() }),
    });
    if (!r.ok) throw new Error('Firebase ' + r.status);
  }
  close() { this.es && this.es.close(); }
}

// --- ESP32 local: GET /api/data, POST /api/cmd ---
class LocalConn {
  constructor(g) {
    this.g = g; this.base = (g.localUrl || '').replace(/\/+$/, '');
    const ms = Math.max(1, Number(g.pollSec) || 3) * 1000;
    this.poll(); this.timer = setInterval(() => this.poll(), ms);
  }
  async poll() {
    if (!this.base) { state.err[this.g.id] = 'Lipsește adresa ESP32'; scheduleRender(); return; }
    try {
      const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 4000);
      const r = await fetch(`${this.base}/api/data`, { signal: ctl.signal, cache: 'no-store' });
      clearTimeout(to);
      if (!r.ok) throw new Error(r.status);
      ingest(this.g.id, await r.json());
    } catch (e) {
      state.err[this.g.id] = location.protocol === 'https:' && this.base.startsWith('http:')
        ? 'Blocat: pagina HTTPS nu poate citi http:// local' : 'ESP32 indisponibil';
      scheduleRender();
    }
  }
  async send(cmd) {
    const r = await fetch(`${this.base}/api/cmd`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
    if (!r.ok) throw new Error('ESP32 ' + r.status);
    setTimeout(() => this.poll(), 300);
  }
  close() { clearInterval(this.timer); }
}

function connect(g) {
  disconnect(g.id);
  state.hist[g.id] = state.hist[g.id] || LS.get('hist.' + g.id, {});
  const C = g.source === 'firebase' ? FirebaseConn : g.source === 'local' ? LocalConn : DemoConn;
  state.conn[g.id] = new C(g);
}
function disconnect(id) { if (state.conn[id]) { state.conn[id].close(); delete state.conn[id]; } }
async function sendCmd(id, cmd) {
  const c = state.conn[id]; if (!c) return;
  try { await c.send(cmd); toast('Comandă trimisă'); }
  catch (e) { toast('Comanda a eșuat: ' + e.message); }
}
setInterval(() => { if (!state.user) return; for (const g of state.greenhouses) if (state.hist[g.id]) LS.set('hist.' + g.id, state.hist[g.id]); }, 30000);

/* ================== 4. Evaluare praguri & alarme ================== */
function level(key, v) {
  const s = BYKEY[key]; if (!s || v === undefined || v === null) return 'na';
  if (s.type === 'bool') return s.badWhen !== null && s.badWhen !== undefined && Boolean(v) === s.badWhen ? 'bad' : 'ok';
  const t = state.thr[key] || {}; const lo = t.min, hi = t.max;
  if (lo == null && hi == null) return 'ok';
  if ((lo != null && v < lo) || (hi != null && v > hi)) return 'bad';
  if (lo != null && hi != null) { const m = (hi - lo) * 0.07; if ((lo !== 0 && v < lo + m) || v > hi - m) return 'near'; }
  return 'ok';
}
function status(id) {
  if (!state.last[id]) return state.err[id] ? 'off' : 'wait';
  if (Date.now() - state.last[id] > OFFLINE_MS) return 'off';
  const d = state.live[id]; let w = false;
  for (const s of SENSORS) { const l = level(s.key, d[s.key]); if (l === 'bad') return 'alarm'; if (l === 'near') w = true; }
  return w ? 'warn' : 'ok';
}
const STATUS_TXT = { ok: 'Normal', warn: 'Atenție', alarm: 'Alarmă', off: 'Offline', wait: 'Se conectează' };
function alarmsOf(id) {
  const d = state.live[id] || {}; const out = [];
  for (const s of SENSORS) {
    const l = level(s.key, d[s.key]); if (l !== 'bad' && l !== 'near') continue;
    const t = state.thr[s.key] || {};
    const msg = s.type === 'bool' ? `${s.name}: ${d[s.key] ? s.on : s.off}`
      : `${s.name} ${fmt(s, d[s.key])} ${s.unit} — interval ${fmtN(t.min, s.dec)}…${fmtN(t.max, s.dec)}`;
    out.push({ key: s.key, lvl: l, msg });
  }
  return out.sort((a, b) => (a.lvl === 'bad' ? -1 : 1));
}
function checkAlarms(id) {
  if (!state.notify || !('Notification' in window) || Notification.permission !== 'granted') return;
  const g = gh(id); if (!g) return;
  for (const a of alarmsOf(id)) {
    if (a.lvl !== 'bad') continue;
    const k = id + a.key; const now = Date.now();
    if (state.notified[k] && now - state.notified[k] < 10 * 60000) continue;
    state.notified[k] = now;
    const opts = { body: a.msg, icon: 'icons/icon-192.png', tag: k };
    try { navigator.serviceWorker.getRegistration().then(r => r ? r.showNotification(g.name, opts) : new Notification(g.name, opts)).catch(() => {}); }
    catch { try { new Notification(g.name, opts); } catch {} }
  }
}

/* ================== 5. Formatare ================== */
const nf = {};
function fmtN(v, dec = 1) {
  if (v === undefined || v === null || Number.isNaN(Number(v))) return '—';
  const f = nf[dec] || (nf[dec] = new Intl.NumberFormat('ro-RO', { minimumFractionDigits: dec, maximumFractionDigits: dec }));
  return f.format(Number(v));
}
function fmt(s, v) { return s.type === 'bool' ? (v ? s.on : s.off) : fmtN(v, s.dec); }
function ago(t) {
  if (!t) return 'fără date';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 5) return 'acum'; if (s < 60) return `acum ${s}s`; if (s < 3600) return `acum ${Math.round(s / 60)} min`; return `acum ${Math.round(s / 3600)} h`;
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SRC_TXT = { demo: 'Demo', firebase: 'Firebase', local: 'ESP32 local' };

/* ================== 6. Randare ================== */
const $ = s => document.querySelector(s);
const view = $('#view');
let renderQueued = false;
function scheduleRender() { if (!renderQueued) { renderQueued = true; requestAnimationFrame(() => { renderQueued = false; update(); }); } }

function go(v) { state.view = v; build(); view.focus({ preventScroll: true }); window.scrollTo(0, 0); }

function build() {
  const crumbs = $('#crumbs');
  if (state.view.name === 'detail' && gh(state.view.id)) {
    const g = gh(state.view.id);
    crumbs.innerHTML = `<span>/</span><span>${esc(g.name)}</span>`;
    view.innerHTML = detailHTML(g);
    bindDetail(g);
  } else {
    state.view = { name: 'home' };
    crumbs.innerHTML = '';
    view.innerHTML = homeHTML();
    bindHome();
  }
  update();
}

function homeHTML() {
  const n = state.greenhouses.length;
  return `
    <div class="page-head">
      <div><p class="eyebrow">Monitorizare</p><h1>Sere aeroponice</h1><p>${n} ${n === 1 ? 'seră conectată' : 'sere conectate'} · actualizare în timp real</p></div>
      <button class="btn primary" id="addGh">+ Adaugă seră</button>
    </div>
    <div class="summary" id="summary"></div>
    <div class="gh-grid" id="ghGrid">
      ${state.greenhouses.map(g => `<button class="gh-card" data-id="${g.id}" aria-label="Deschide ${esc(g.name)}"></button>`).join('')}
      <button class="add-card" id="addGh2"><div><span>+</span>Adaugă o seră nouă</div></button>
    </div>`;
}
function bindHome() {
  $('#addGh').onclick = $('#addGh2').onclick = () => openGhDialog();
  view.querySelectorAll('.gh-card').forEach(el => el.onclick = () => go({ name: 'detail', id: el.dataset.id }));
}
function updateHome() {
  let ok = 0, alarm = 0, off = 0, power = 0;
  for (const g of state.greenhouses) {
    const st = status(g.id); const d = state.live[g.id] || {};
    if (st === 'ok' || st === 'warn') ok++; if (st === 'alarm') alarm++; if (st === 'off' || st === 'wait') off++;
    if (st !== 'off' && d.ac_p) power += Number(d.ac_p);
    const el = view.querySelector(`.gh-card[data-id="${g.id}"]`); if (!el) continue;
    const act = ['pump', 'valve', 'mix'].map(k => `<i class="${d[k] ? 'on' : ''}">${{ pump: 'Pompă', valve: 'Ceață', mix: 'Amestec' }[k]}</i>`).join('') + `<i class="${d.led > 0 ? 'on' : ''}">LED ${d.led ?? 0}%</i>`;
    el.innerHTML = `
      <div class="row1"><div><h3>${esc(g.name)}</h3><div class="loc">${esc(g.location || '—')} · ${SRC_TXT[g.source]}</div></div>
        <span class="badge ${st}">${STATUS_TXT[st]}</span></div>
      <div class="gh-mini">${CARD_KEYS.map(k => { const s = BYKEY[k]; const l = level(k, d[k]);
        return `<div class="${l}"><div class="k">${s.name}</div><div class="x num">${fmt(s, d[k])}<small>${s.unit}</small></div></div>`; }).join('')}</div>
      <div class="gh-foot"><div class="gh-actors">${act}</div><span>${state.err[g.id] && st === 'off' ? esc(state.err[g.id]) : ago(state.last[g.id])}</span></div>`;
  }
  const sum = $('#summary');
  if (sum) sum.innerHTML = `
    <div class="kpi"><div class="l">Sere online</div><div class="v num">${ok + alarm}/${state.greenhouses.length}</div></div>
    <div class="kpi ${alarm ? 'alert' : ''}"><div class="l">În alarmă</div><div class="v num">${alarm}</div></div>
    <div class="kpi"><div class="l">Offline</div><div class="v num">${off}</div></div>
    <div class="kpi"><div class="l">Putere totală</div><div class="v num">${fmtN(power, 0)} W</div></div>`;
}

function detailHTML(g) {
  return `
    <div class="detail-head">
      <div><p class="eyebrow">${esc(g.location || 'Seră')} · ${SRC_TXT[g.source]}</p>
        <h1>${esc(g.name)} <span class="badge" id="dStatus"></span></h1>
        <div class="meta" id="dMeta"></div></div>
      <div class="detail-actions">
        <button class="btn ghost" id="backBtn">← Toate serele</button>
        <button class="btn ghost" id="csvBtn">Export CSV</button>
        <button class="btn ghost" id="editBtn">Editează</button>
      </div>
    </div>
    <div class="alerts" id="dAlerts"></div>
    ${GROUPS.map(gr => `
      <section class="group"><div class="group-head"><h2>${gr.name}</h2><span>${gr.hw}</span></div>
        <div class="s-grid">${gr.sensors.map(s => `
          <button class="sensor ${s.type === 'bool' ? 'bool' : ''}" data-key="${s.key}" aria-label="Grafic ${esc(s.name)}">
            <div class="top"><span class="name">${s.name}</span><span class="delta num"></span></div>
            <div class="val num">—</div>
            ${s.type === 'bool' ? '' : '<canvas></canvas>'}
            <div class="range"><span class="rg"></span><span class="mm num"></span></div>
          </button>`).join('')}</div></section>`).join('')}
    <section class="group"><div class="group-head"><h2>Actuatoare</h2><span>MOSFET + diodă · comenzi către ESP32</span></div>
      <div class="act-grid">
        <div class="actuator"><div class="top"><div><div class="name">Mod automat</div><div class="sub">ciclurile rulează pe ESP32</div></div>
          <button class="switch" role="switch" data-act="auto" aria-label="Mod automat"></button></div>
          <div class="mode">În mod automat, comenzile manuale sunt blocate.</div></div>
        ${ACTUATORS.map(a => `<div class="actuator"><div class="top"><div><div class="name">${a.name}</div><div class="sub">${a.sub}</div></div>
          ${a.type === 'bool' ? `<button class="switch" role="switch" data-act="${a.key}" aria-label="${a.name}"></button>` : `<span class="num" id="ledVal">—</span>`}</div>
          ${a.type === 'pwm' ? `<input type="range" min="0" max="100" step="5" data-act="${a.key}" aria-label="Intensitate LED">` : ''}</div>`).join('')}
      </div></section>`;
}
function bindDetail(g) {
  $('#backBtn').onclick = () => go({ name: 'home' });
  $('#editBtn').onclick = () => openGhDialog(g);
  $('#csvBtn').onclick = () => exportCSV(g);
  view.querySelectorAll('.sensor').forEach(el => el.onclick = () => openChart(g, el.dataset.key));
  view.querySelectorAll('.switch').forEach(el => el.onclick = () => {
    const k = el.dataset.act; const cur = el.getAttribute('aria-checked') === 'true';
    el.setAttribute('aria-checked', String(!cur)); sendCmd(g.id, { [k]: !cur });
  });
  const r = view.querySelector('input[type=range]');
  r.oninput = () => { $('#ledVal').textContent = r.value + '%'; };
  r.onchange = () => sendCmd(g.id, { led: Number(r.value) });
}
function updateDetail(g) {
  const d = state.live[g.id] || {}; const st = status(g.id);
  const b = $('#dStatus'); b.className = 'badge ' + st; b.textContent = STATUS_TXT[st];
  $('#dMeta').textContent = `Ultima citire: ${ago(state.last[g.id])}${state.err[g.id] ? ' · ' + state.err[g.id] : ''}`;
  $('#dAlerts').innerHTML = alarmsOf(g.id).map(a => `<div class="alert-row ${a.lvl === 'near' ? 'warn' : ''}">${a.lvl === 'bad' ? '⚠' : '◔'} ${esc(a.msg)}</div>`).join('');
  const h = state.hist[g.id] || {};
  view.querySelectorAll('.sensor').forEach(el => {
    const k = el.dataset.key, s = BYKEY[k], v = d[k], l = level(k, v);
    el.classList.toggle('bad', l === 'bad'); el.classList.toggle('near', l === 'near');
    el.querySelector('.val').innerHTML = `${fmt(s, v)}${s.unit && s.type !== 'bool' ? `<small>${s.unit}</small>` : ''}`;
    const t = state.thr[k] || {};
    el.querySelector('.rg').textContent = s.type === 'bool' ? '' : (t.min != null || t.max != null ? `optim ${fmtN(t.min, s.dec)}–${fmtN(t.max, s.dec)}` : 'informativ');
    const arr = h[k] || [];
    if (s.type !== 'bool' && arr.length > 1) {
      const vals = arr.map(p => p[1]); const prev = vals[Math.max(0, vals.length - 16)]; const diff = v - prev;
      const de = el.querySelector('.delta'); const eps = Math.pow(10, -s.dec);
      de.className = 'delta num ' + (Math.abs(diff) < eps ? 'flat' : diff > 0 ? 'up' : 'down');
      de.textContent = Math.abs(diff) < eps ? '→' : (diff > 0 ? '↑ ' : '↓ ') + fmtN(Math.abs(diff), s.dec);
      el.querySelector('.mm').textContent = `${fmtN(Math.min(...vals), s.dec)} / ${fmtN(Math.max(...vals), s.dec)}`;
      spark(el.querySelector('canvas'), vals, t, l);
    }
  });
  view.querySelectorAll('.switch').forEach(el => {
    const k = el.dataset.act; el.setAttribute('aria-checked', String(!!d[k]));
    el.disabled = k !== 'auto' && !!d.auto;
  });
  const r = view.querySelector('input[type=range]');
  if (r && document.activeElement !== r) { r.value = d.led ?? 0; $('#ledVal').textContent = (d.led ?? '—') + '%'; }
  if (r) r.disabled = !!d.auto;
}
function update() {
  const off = !navigator.onLine; const n = $('#netState');
  const bad = off || syncState === 'err' || syncState === 'offline';
  n.className = 'net' + (bad ? ' off' : syncState === 'pending' ? ' pend' : '');
  n.textContent = off || syncState === 'offline' ? 'Offline' : syncState === 'err' ? 'Nesincronizat' : syncState === 'pending' ? 'Se salvează…' : 'Sincronizat';
  n.title = 'Sere și praguri salvate în cont';
  if (state.view.name === 'detail') { const g = gh(state.view.id); if (g) updateDetail(g); }
  else updateHome();
  if ($('#chartDlg').open && chartCtx) drawBig();
}
setInterval(scheduleRender, 5000); // actualizează „acum Xs” și detectarea offline

/* ================== 7. Grafice canvas ================== */
function css(v) { return getComputedStyle(document.documentElement).getPropertyValue(v).trim(); }
function setupCanvas(c) {
  const dpr = window.devicePixelRatio || 1; const w = c.clientWidth, h = c.clientHeight;
  if (c.width !== w * dpr || c.height !== h * dpr) { c.width = w * dpr; c.height = h * dpr; }
  const x = c.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, w, h); return { x, w, h };
}
function spark(c, vals, t, l) {
  const { x, w, h } = setupCanvas(c); if (!w) return;
  let lo = Math.min(...vals), hi = Math.max(...vals); if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.15; lo -= pad; hi += pad;
  const Y = v => h - 2 - ((v - lo) / (hi - lo)) * (h - 4);
  if (t.min != null && t.max != null) {
    x.fillStyle = css('--accent-soft'); const y1 = Math.max(0, Y(t.max)), y2 = Math.min(h, Y(t.min));
    if (y2 > y1) x.fillRect(0, y1, w, y2 - y1);
  }
  x.beginPath(); vals.forEach((v, i) => { const px = (i / (vals.length - 1)) * w; i ? x.lineTo(px, Y(v)) : x.moveTo(px, Y(v)); });
  x.strokeStyle = l === 'bad' ? css('--danger') : l === 'near' ? css('--warn') : css('--accent'); x.lineWidth = 1.6; x.lineJoin = 'round'; x.stroke();
}

let chartCtx = null, hoverX = null;
function openChart(g, key) {
  const s = BYKEY[key]; chartCtx = { g, s };
  $('#chartGh').textContent = g.name; $('#chartTitle').textContent = s.name + (s.unit ? ` (${s.unit})` : '');
  $('#chartDlg').showModal(); drawBig();
}
function drawBig() {
  const { g, s } = chartCtx; const arr = (state.hist[g.id] || {})[s.key] || []; const c = $('#bigChart');
  const { x, w, h } = setupCanvas(c); const t = state.thr[s.key] || {};
  $('#chartN').textContent = arr.length;
  const vals = arr.map(p => p[1]);
  const st = vals.length ? { cur: vals.at(-1), min: Math.min(...vals), max: Math.max(...vals), avg: vals.reduce((a, b) => a + b, 0) / vals.length } : {};
  const f = v => s.type === 'bool' ? (v >= 0.5 ? s.on : s.off) : fmtN(v, s.dec);
  $('#chartStats').innerHTML = vals.length ? `<div>Acum<b class="num">${f(st.cur)}</b></div><div>Minim<b class="num">${f(st.min)}</b></div><div>Maxim<b class="num">${f(st.max)}</b></div>${s.type === 'bool' ? '' : `<div>Medie<b class="num">${fmtN(st.avg, s.dec)}</b></div>`}` : '<div>Încă nu există date.</div>';
  if (arr.length < 2) return;
  const L = 52, R = 12, T = 10, B = 26; const W = w - L - R, H = h - T - B;
  let lo = Math.min(st.min, t.min ?? st.min), hi = Math.max(st.max, t.max ?? st.max);
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; } const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
  const t0 = arr[0][0], t1 = arr.at(-1)[0];
  const X = tt => L + ((tt - t0) / Math.max(1, t1 - t0)) * W, Y = v => T + H - ((v - lo) / (hi - lo)) * H;
  x.font = '11px ' + css('--font'); x.fillStyle = css('--faint'); x.strokeStyle = css('--border'); x.lineWidth = 1;
  for (let i = 0; i <= 4; i++) { const v = lo + ((hi - lo) * i) / 4; const y = Y(v); x.beginPath(); x.moveTo(L, y); x.lineTo(w - R, y); x.stroke(); x.textAlign = 'right'; x.fillText(fmtN(v, s.dec), L - 8, y + 4); }
  x.textAlign = 'center';
  for (let i = 0; i <= 4; i++) { const tt = t0 + ((t1 - t0) * i) / 4; x.textAlign = i === 0 ? 'left' : i === 4 ? 'right' : 'center'; x.fillText(new Date(tt).toLocaleTimeString('ro-RO', { hour: '2-digit', minute: '2-digit', second: '2-digit' }), X(tt), h - 8); }
  if (t.min != null && t.max != null) { x.fillStyle = css('--accent-soft'); x.fillRect(L, Y(t.max), W, Y(t.min) - Y(t.max)); }
  x.beginPath(); arr.forEach(([tt, v], i) => i ? x.lineTo(X(tt), Y(v)) : x.moveTo(X(tt), Y(v)));
  x.strokeStyle = css('--accent'); x.lineWidth = 2; x.lineJoin = 'round'; x.stroke();
  if (hoverX != null && hoverX >= L) {
    const tt = t0 + ((hoverX - L) / W) * (t1 - t0); let best = arr[0];
    for (const p of arr) if (Math.abs(p[0] - tt) < Math.abs(best[0] - tt)) best = p;
    const px = X(best[0]), py = Y(best[1]);
    x.strokeStyle = css('--border-2'); x.beginPath(); x.moveTo(px, T); x.lineTo(px, T + H); x.stroke();
    x.fillStyle = css('--accent'); x.beginPath(); x.arc(px, py, 4, 0, 7); x.fill();
    const label = `${f(best[1])} ${s.unit} · ${new Date(best[0]).toLocaleTimeString('ro-RO')}`;
    x.font = '600 12px ' + css('--font'); const tw = x.measureText(label).width + 16; const bx = Math.min(Math.max(px - tw / 2, L), w - R - tw);
    x.fillStyle = css('--text'); x.fillRect(bx, T, tw, 24); x.fillStyle = css('--bg'); x.textAlign = 'left'; x.fillText(label, bx + 8, T + 16);
  }
}
$('#bigChart').addEventListener('pointermove', e => { const r = e.currentTarget.getBoundingClientRect(); hoverX = e.clientX - r.left; drawBig(); });
$('#bigChart').addEventListener('pointerleave', () => { hoverX = null; drawBig(); });
$('#chartClose').onclick = () => $('#chartDlg').close();
$('#chartDlg').addEventListener('close', () => { chartCtx = null; hoverX = null; });

/* ================== 8. Dialog seră ================== */
const ghDlg = $('#greenhouseDlg'), ghForm = $('#ghForm');
let editing = null;
const HINTS = {
  demo: 'Date simulate local, utile pentru test. Sera 3 simulează o creștere de pH (alarmă).',
  firebase: 'ESP32 scrie în <code>/sere/&lt;ID&gt;/live</code>, aplicația trimite comenzi în <code>/sere/&lt;ID&gt;/cmd</code>.',
  local: 'ESP32 răspunde la <code>GET /api/data</code> și <code>POST /api/cmd</code>. Funcționează doar dacă aplicația e deschisă prin http:// în aceeași rețea.',
};
function syncSrc() {
  const v = ghForm.source.value;
  ghForm.querySelectorAll('.src-fields').forEach(el => el.classList.toggle('show', el.dataset.src === v));
  $('#srcHint').innerHTML = HINTS[v];
}
$('#srcSel').onchange = syncSrc;
function openGhDialog(g = null) {
  editing = g; ghForm.reset();
  $('#ghDlgTitle').textContent = g ? 'Editează sera' : 'Adaugă seră';
  $('#ghDelete').hidden = !g;
  if (g) for (const k of ['name', 'location', 'source', 'fbUrl', 'fbPath', 'fbAuth', 'localUrl', 'pollSec']) if (g[k] != null) ghForm[k].value = g[k];
  syncSrc(); ghDlg.showModal(); ghForm.name.focus();
}
ghDlg.addEventListener('close', () => {
  if (ghDlg.returnValue !== 'ok') return;
  const f = Object.fromEntries(new FormData(ghForm));
  if (!f.name.trim()) return;
  if (editing) { Object.assign(editing, f); connect(editing); toast('Seră actualizată'); }
  else { const g = { id: uid(), seed: 1 + Math.floor(Math.random() * 3), ...f }; state.greenhouses.push(g); connect(g); toast('Seră adăugată'); }
  saveList(); build();
});
$('#ghDelete').onclick = () => {
  if (!editing) return;
  const id = editing.id; disconnect(id);
  state.greenhouses = state.greenhouses.filter(g => g.id !== id);
  delete state.live[id]; delete state.hist[id]; LS.remove('hist.' + id);
  saveList(); ghDlg.close('cancel'); toast('Seră ștearsă'); go({ name: 'home' });
};

/* ================== 9. Setări praguri ================== */
const setDlg = $('#settingsDlg');
function fillThr(thr) {
  $('#thrGrid').innerHTML = '<div class="h">Variabilă</div><div class="h">Minim</div><div class="h">Maxim</div>' +
    NUMERIC.map(s => `<div class="n">${s.name}<small>${s.unit}</small></div>
      <input type="number" step="any" name="${s.key}.min" value="${thr[s.key]?.min ?? ''}" aria-label="${s.name} minim">
      <input type="number" step="any" name="${s.key}.max" value="${thr[s.key]?.max ?? ''}" aria-label="${s.name} maxim">`).join('');
}
$('#settingsBtn').onclick = () => { fillThr(state.thr); $('#notifChk').checked = state.notify; setDlg.showModal(); };
$('#thrReset').onclick = () => fillThr(DEFAULT_THR);
setDlg.addEventListener('close', async () => {
  if (setDlg.returnValue !== 'ok') return;
  const thr = {};
  for (const s of NUMERIC) {
    const a = $(`#thrGrid [name="${s.key}.min"]`).value, b = $(`#thrGrid [name="${s.key}.max"]`).value;
    thr[s.key] = { min: a === '' ? null : Number(a), max: b === '' ? null : Number(b) };
  }
  state.thr = thr; LS.set('thr', thr);
  state.notify = $('#notifChk').checked;
  if (state.notify && 'Notification' in window && Notification.permission === 'default') {
    try { await Notification.requestPermission(); } catch {}
  }
  LS.set('notify', state.notify); scheduleSync(); toast('Praguri salvate'); scheduleRender();
});

/* ================== 10. Export CSV ================== */
function exportCSV(g) {
  const h = state.hist[g.id] || {}; const rows = new Map();
  for (const s of SENSORS) for (const [t, v] of h[s.key] || []) { const r = rows.get(t) || {}; r[s.key] = v; rows.set(t, r); }
  const head = ['timp', ...SENSORS.map(s => s.key + (s.unit ? `_${s.unit}` : ''))];
  const lines = [head.join(';')];
  [...rows.keys()].sort().forEach(t => { const r = rows.get(t); lines.push([new Date(t).toISOString(), ...SENSORS.map(s => r[s.key] ?? '')].join(';')); });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv' }));
  a.download = `${g.name.replace(/[^\w-]+/g, '_')}_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove(); toast(`${rows.size} rânduri exportate`);
}

/* ================== 11. Temă, toast, PWA ================== */
function setTheme(t) { document.documentElement.dataset.theme = t; STORE.set('sere.theme', t); document.querySelector('meta[name=theme-color]').content = t === 'dark' ? '#0f1714' : '#f3f5f1'; scheduleRender(); }
setTheme(STORE.get('sere.theme', matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
$('#themeBtn').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
$('#homeBtn').onclick = () => go({ name: 'home' });
let toastT; function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2200); }
addEventListener('online', scheduleRender); addEventListener('offline', scheduleRender);
addEventListener('resize', scheduleRender);

let deferredPrompt = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; $('#installBtn').hidden = false; });
$('#installBtn').onclick = async () => { if (!deferredPrompt) return; deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; $('#installBtn').hidden = true; };
addEventListener('load', () => {
  try { if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {}); } catch {} // blocat în iframe-uri sandbox
});

/* ================== 12. Pornire ================== */
/* ================== 12. Autentificare & pornire ================== */
let authMode = 'login';
const authForm = $('#authForm');
function knownNames() {
  const names = [...STORE.get('sere.known', []), ...LEGACY.users().map(u => u.username)];
  return [...new Map(names.map(n => [n.toLowerCase(), n])).values()].slice(0, 5);
}
function setAuthMode(m) {
  authMode = m;
  $('#tabLogin').setAttribute('aria-selected', String(m === 'login'));
  $('#tabRegister').setAttribute('aria-selected', String(m === 'register'));
  authForm.querySelector('.reg-only').hidden = m !== 'register';
  authForm.password.autocomplete = m === 'register' ? 'new-password' : 'current-password';
  $('#authSubmit').textContent = m === 'register' ? 'Creează cont' : 'Intră în cont';
  $('#authErr').textContent = '';
  const names = m === 'login' ? knownNames() : [];
  $('#knownUsers').innerHTML = names.map(n => `<button type="button" data-u="${esc(n)}">${esc(n)}</button>`).join('');
  $('#knownUsers').querySelectorAll('button').forEach(b => b.onclick = () => { authForm.username.value = b.dataset.u; authForm.password.focus(); });
}
$('#tabLogin').onclick = () => setAuthMode('login');
$('#tabRegister').onclick = () => setAuthMode('register');

async function registerOnline(username, password, remember, data) {
  const r = await api('register', { method: 'POST', auth: false, body: { username, password, remember, data } });
  SESSION.save(r.token, r.user, remember);
  return r.user;
}
authForm.onsubmit = async e => {
  e.preventDefault();
  const f = authForm, err = $('#authErr'), btn = $('#authSubmit');
  const username = f.username.value.trim(), password = f.password.value, remember = f.remember.checked;
  err.textContent = ''; btn.disabled = true; btn.textContent = 'Se verifică…';
  try {
    let user, data, msg;
    if (authMode === 'register') {
      if (password !== f.password2.value) throw new Error('Parolele nu coincid');
      data = { greenhouses: demoGreenhouses(), updated: Date.now() };
      user = await registerOnline(username, password, remember, { greenhouses: data.greenhouses });
      msg = `Cont creat. Bine ai venit, ${user.username}`;
    } else {
      if (!username) throw new Error('Introdu numele de utilizator');
      try {
        const r = await api('login', { method: 'POST', auth: false, body: { username, password, remember } });
        SESSION.save(r.token, r.user, remember); user = r.user;
        data = (await api('data')).data; msg = `Bine ai revenit, ${user.username}`;
      } catch (ex) {
        // Cont creat în versiunea locală? Îl mutăm online cu aceeași parolă și aceleași sere.
        const old = ex.code === 'no_user' && LEGACY.find(username);
        if (!old || !(await LEGACY.verify(old, password))) throw ex;
        const ld = LEGACY.dataOf(old);
        user = await registerOnline(old.username, password, remember, ld);
        LEGACY.moveTo(old, user.id);
        data = { ...ld, updated: Date.now() }; msg = 'Contul local a fost mutat online';
      }
    }
    f.reset(); f.remember.checked = true;
    startSession(user, data);
    toast(msg);
  } catch (ex) { err.textContent = ex.message; }
  finally { btn.disabled = false; btn.textContent = authMode === 'register' ? 'Creează cont' : 'Intră în cont'; }
};
function showAuth() {
  document.querySelectorAll('.pw-wrap').forEach(w => setPwVisible(w.querySelector('input'), w.querySelector('.pw-eye'), false));
  $('#appShell').hidden = true; $('#authView').hidden = false;
  setAuthMode(knownNames().length ? 'login' : 'register');
  setTimeout(() => (authForm.username.value ? authForm.password : authForm.username).focus(), 50);
}
function startSession(user, serverData) {
  state.user = user;
  if (serverData) applyServerData(serverData);
  loadUserData();
  $('#accountName').textContent = user.username;
  $('#authView').hidden = true; $('#appShell').hidden = false;
  state.greenhouses.forEach(connect);
  build();
  if (!serverData) pullSync(); else setSync('ok');
}
function endSession() {
  clearTimeout(syncT);
  for (const g of state.greenhouses) { if (state.hist[g.id]) LS.set('hist.' + g.id, state.hist[g.id]); disconnect(g.id); }
  if (state.user) for (const k of ['list', 'thr', 'notify', 'updated', 'dirty']) LS.remove(k); // nu lăsăm configurările pe dispozitiv
  SESSION.clear(); state.user = null; state.greenhouses = [];
  document.querySelectorAll('dialog[open]').forEach(d => d.close());
  showAuth();
}

// Dialog cont
const accDlg = $('#accountDlg');
$('#accountBtn').onclick = () => {
  const u = state.user; $('#accTitle').textContent = u.username;
  $('#accMeta').textContent = `Cont online · creat pe ${new Date(u.created).toLocaleDateString('ro-RO')} · ${state.greenhouses.length} sere · intri de pe orice dispozitiv`;
  $('#pwForm').reset(); $('#pwErr').textContent = ''; $('#delConfirm').hidden = true; $('#delErr').textContent = '';
  accDlg.showModal();
};
$('#accClose').onclick = () => accDlg.close();
$('#logoutBtn').onclick = async () => {
  if (LS.get('dirty', false)) await pushSync();
  accDlg.close(); endSession(); toast('Ai ieșit din cont');
};
$('#pwForm').onsubmit = async e => {
  e.preventDefault(); const f = e.target;
  try {
    const r = await api('password', { method: 'POST', body: { old: f.old.value, new: f.new.value, remember: SESSION.remember() } });
    SESSION.setToken(r.token); f.reset(); $('#pwErr').textContent = '';
    toast('Parola a fost schimbată. Celelalte dispozitive vor cere autentificare.');
  } catch (ex) { if (ex.status !== 401) $('#pwErr').textContent = ex.message; }
};
$('#accDelete').onclick = () => { $('#delConfirm').hidden = false; $('#delPw').focus(); };
$('#delNo').onclick = () => { $('#delConfirm').hidden = true; };
$('#delYes').onclick = async () => {
  try {
    await api('account', { method: 'DELETE', body: { password: $('#delPw').value } });
    const name = state.user.username;
    for (const k of STORE.keys()) if (k && k.startsWith(`sere.u.${state.user.id}.`)) STORE.remove(k);
    STORE.set('sere.known', STORE.get('sere.known', []).filter(n => n !== name));
    for (const g of state.greenhouses) disconnect(g.id);
    state.greenhouses = []; accDlg.close(); endSession(); toast('Cont șters');
  } catch (ex) { if (ex.status !== 401) $('#delErr').textContent = ex.message; }
};

// Buton „arată / ascunde parola” pentru toate câmpurile de parolă
const EYE = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M3 3l18 18M10.6 5.1A10.6 10.6 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17.3 17.3 0 0 0 2 12s3.6 7 10 7a10 10 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function setPwVisible(inp, btn, show) {
  inp.type = show ? 'text' : 'password';
  btn.innerHTML = show ? EYE_OFF : EYE;
  btn.setAttribute('aria-pressed', String(show));
  btn.setAttribute('aria-label', show ? 'Ascunde parola' : 'Arată parola');
  btn.title = show ? 'Ascunde parola' : 'Arată parola';
}
function addPwToggles() {
  document.querySelectorAll('input[type=password]').forEach(inp => {
    if (inp.parentElement.classList.contains('pw-wrap')) return;
    const wrap = document.createElement('span'); wrap.className = 'pw-wrap';
    inp.parentNode.insertBefore(wrap, inp); wrap.appendChild(inp);
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'pw-eye';
    setPwVisible(inp, btn, false); wrap.appendChild(btn);
    btn.addEventListener('mousedown', e => e.preventDefault()); // păstrează focusul în câmp
    btn.addEventListener('click', e => {
      e.preventDefault();
      const pos = inp.selectionStart;
      setPwVisible(inp, btn, inp.type === 'password');
      inp.focus(); try { inp.setSelectionRange(pos, pos); } catch {}
    });
    // La resetarea formularului sau închiderea dialogului, parola se ascunde din nou
    inp.form?.addEventListener('reset', () => setPwVisible(inp, btn, false));
    inp.closest('dialog')?.addEventListener('close', () => setPwVisible(inp, btn, false));
  });
}
addPwToggles();

(function boot() {
  const token = SESSION.token(), user = SESSION.user();
  if (token && user) startSession(user); // pornește din cache (merge și offline), apoi sincronizează
  else showAuth();
})();
