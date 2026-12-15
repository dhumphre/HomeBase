// Home Base: a private logbook for the house, the cars and the projects.
// Single-page app. Data lives in Firestore under users/{uid}/{collection}/{id}, synced live.

import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import { initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence, GoogleAuthProvider, signInWithCredential, onAuthStateChanged, signOut } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import { initializeFirestore, getFirestore, persistentLocalCache, collection, doc, getDoc, getDocFromServer, setDoc, updateDoc, deleteField, deleteDoc, onSnapshot, writeBatch } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { getStorage, ref as storageRef, uploadBytesResumable, getDownloadURL, deleteObject } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-storage.js';

const FIREBASE_CONFIG = {
  apiKey: "AIzaSyAw57oCNI8tpI6Lqs7KdoyvI_MGPZDFnYY",
  authDomain: "trailhead-almanac.firebaseapp.com",
  projectId: "trailhead-almanac",
  storageBucket: "trailhead-almanac.firebasestorage.app",
  messagingSenderId: "164229632017",
  appId: "1:164229632017:web:fb5a1be5dfd28a2465e1b0"
};
// The project's Web OAuth client (the one Firebase made for it), which signIn() sends to Google. Its "Authorized redirect URIs" in the
// Google Cloud console (APIs & Services, Credentials) must hold the app's address, https://dhumphre.github.io/HomeBase/, exactly.
const GOOGLE_CLIENT_ID = '164229632017-u2bd6aakoa322qcioubvksei6k08c9cg.apps.googleusercontent.com';

// ---------------------------------------------------------------- helpers
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/-/g, '').slice(0, 20);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const parseDate = s => { if (!s) return null; const [y, m, d] = String(s).split('-').map(Number); const dt = new Date(y, m - 1, d); return isNaN(dt) || !(y >= 1000) ? null : dt; };
// Date and number formats cost tens of microseconds each to build, so each kind is built once and reused. The date ones are
// rebuilt on each draw (render empties DATE_FMT), so they follow the device's time zone after a trip.
const DATE_FMT = {};
const dfmt = (k, o) => DATE_FMT[k] ||= new Intl.DateTimeFormat(undefined, o);
const MD = { month: 'short', day: 'numeric' }, MDY = { month: 'short', day: 'numeric', year: 'numeric' }, LONG = { month: 'long', day: 'numeric', year: 'numeric' };
const fmtDate = s => { const d = parseDate(s); return d ? (d.getFullYear() === new Date().getFullYear() ? dfmt('md', MD) : dfmt('mdy', MDY)).format(d) : ''; };
const daysUntil = s => { const d = parseDate(s); if (!d) return null; const t = parseDate(today()); return Math.round((d - t) / 86400000); };
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const pageDate = p => p.updated ? fmtDate(ymd(new Date(p.updated))) : ''; // when a wiki page was last edited, with the year when it is not this one, as fmtDate does
const addDays = (s, n) => { const d = parseDate(s) || parseDate(today()); d.setDate(d.getDate() + n); return ymd(d); };
const daysBetween = (a, b) => { const p = parseDate(a), q = parseDate(b); return p && q ? Math.round((q - p) / 86400000) : null; };
const NUM = new Intl.NumberFormat(); const miles = n => NUM.format(Number(n)); // number formats do not depend on the time zone, so they are built once
// Months and years stay inside the month they land in: Jan 31 + 1 month is Feb 28 (not Mar 3, as setMonth would make it), and
// Feb 29 + 1 year is Feb 28
const addInterval = (s, n, unit) => { const d = parseDate(s) || parseDate(today()); if (unit === 'weeks') { d.setDate(d.getDate() + 7 * n); return ymd(d); } const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + (unit === 'years' ? 12 * n : n)); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); return ymd(d); };
// A number from a record, or null when it is blank or not a number ('$45', '45,000', which the connector's generic tools can store):
// shown as nothing, not $NaN or NaN mi, and a junk lastMiles is no baseline, as the connector reads it too
const finiteOf = v => { const n = v == null || v === '' ? NaN : Number(v); return Number.isFinite(n) ? n : null; };
const USD = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 0 }); // both set: older Safari throws on a maximum under the currency's 2
const USD_CENTS = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Totals are in whole dollars. exact: one entry's own cost, to the cent when it has cents ($79.99, $186.50, but $245), so it can be
// checked against the receipt
const money = (n, exact) => { const v = finiteOf(n); return v == null ? '' : (exact && Math.round(v * 100) % 100 ? USD_CENTS : USD).format(v); };
const slugify = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 80) || 'page';
const dueLabel = s => { const n = daysUntil(s); if (n == null) return ['', 'm']; if (n < 0) return [`${-n}d overdue`, 'm over']; if (n === 0) return ['today', 'm due']; if (n <= 30) return [`in ${n}d`, 'm due']; return [fmtDate(s), 'm']; };
const by = (k, dir = 1) => (a, b) => ((a[k] ?? '') > (b[k] ?? '') ? 1 : (a[k] ?? '') < (b[k] ?? '') ? -1 : 0) * dir;

let toastTimer;
// toast(msg), toast(msg, true) for an error, or toast(msg, { error, action: { label, run } }): an action shows as a button
// (usually Undo) and keeps the toast up 6 s, longer while the pointer or focus is on it. { actions: [...] } offers several, Undo
// first (dropFiles reads the first button as the Undo): they sit together, and on a narrow screen go under the message as a pair.
function toast(msg, opt = false) {
  const o = opt && typeof opt === 'object' ? opt : { error: !!opt }, acts = (o.actions || [o.action]).filter(a => a && a.run);
  const t = $('#toast'); t.className = 'toast' + (o.error ? ' error' : '') + (acts.length ? ' has-act' : '') + (acts.length > 1 ? ' has-acts' : ''); t.hidden = false;
  t.replaceChildren(Object.assign(document.createElement('span'), { textContent: msg }));
  const ms = acts.length ? 6000 : o.error ? 5000 : Math.max(2200, Math.min(7000, msg.length * 45)); // long messages stay long enough to read
  const arm = d => { clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, d); };
  if (acts.length) {
    const bs = acts.map(a => { const b = Object.assign(document.createElement('button'), { type: 'button', className: 'toast-act', textContent: a.label || 'Undo' });
      b.onclick = () => { clearTimeout(toastTimer); const kb = document.activeElement === b; t.hidden = true; try { a.run(); } catch (e) { toast(`Couldn't ${(a.label || 'undo').toLowerCase()} (${e.message}).`, true); }
        if (kb && (document.activeElement === b || document.activeElement === document.body)) $('#main').focus({ preventScroll: true }); }; return b; }); // the hidden button drops focus: the keyboard goes on from the page, not from nowhere
    if (bs.length > 1) { const g = Object.assign(document.createElement('span'), { className: 'toast-acts' }); g.append(...bs); t.append(g); } else t.append(bs[0]);
  }
  t._hold = acts.length ? () => arm(2500) : null; // what letting go of it does: 2.5 s more
  arm(ms);
}
// Held while the pointer or the focus is on it, until both have left. focusin/focusout (which bubble, unlike focus/blur) have no
// on- properties, so these are listened for once here rather than set per toast.
for (const ev of ['pointerenter', 'focusin', 'pointerleave', 'focusout']) $('#toast').addEventListener(ev, e => {
  const t = e.currentTarget; if (!t._hold) return;
  if (ev === 'pointerenter' || ev === 'focusin') clearTimeout(toastTimer);
  else if (ev === 'pointerleave' ? !t.contains(document.activeElement) : !t.contains(e.relatedTarget) && !t.matches(':hover')) t._hold();
});
// A tick or a Mark done redraws its control away and the focus falls to the page: while the toast offers buttons, Tab (Shift+Tab)
// goes to them first, not to the top of the page, many stops and six seconds from Undo. Focus on one keeps the toast up.
document.addEventListener('keydown', e => {
  if (e.key !== 'Tab' || e.ctrlKey || e.altKey || e.metaKey || (document.activeElement && document.activeElement !== document.body) || $('dialog[open]')) return;
  const bs = [...document.querySelectorAll('#toast:not([hidden]) .toast-act')]; if (!bs.length) return;
  e.preventDefault(); bs[e.shiftKey ? bs.length - 1 : 0].focus();
});
// No signal: Firestore keeps edits on the device and sends them when it is back, so a chip says so instead of leaving the user
// to wonder. The class on <html> lifts the toast above the chip.
const setOffline = off => { document.documentElement.classList.toggle('is-offline', off); $('#offline').hidden = !off; };
addEventListener('offline', () => setOffline(true)); addEventListener('online', () => setOffline(false));
if (!navigator.onLine) setOffline(true);
// Installable: sw.js keeps the app files so Home Base opens with no signal. A relative URL, as the live site sits under /HomeBase/.
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(e => console.warn('Service worker not registered:', e.message)));

// ---------------------------------------------------------------- schema
const AREAS = ['House', 'Car', 'Yard', 'Pets', 'Other'];
// A cat's coat: what it is called on the pet's page, and how the map draws it (catSvg). pat is the marking, size how big it stands.
const COATS = {
  'Brown tabby': { pat: 'tabby', size: 1, tail: 'fur', fur: '#8c7b66', mark: '#4d4338', mark2: '#4d4338', bib: '#bfae93', paw: '#8c7b66', eye: '#a9d68f' },
  'Brown tabby, long hair': { pat: 'tabby', size: 1.16, tail: 'fur', fur: '#8c7b66', mark: '#4d4338', mark2: '#4d4338', bib: '#bfae93', paw: '#8c7b66', eye: '#a9d68f' },
  'Grey tabby': { pat: 'tabby', size: 1, tail: 'fur', fur: '#8f949b', mark: '#4b4f56', mark2: '#4b4f56', bib: '#c3c7cc', paw: '#8f949b', eye: '#a9d68f' },
  'Orange tabby': { pat: 'tabby', size: 1, tail: 'fur', fur: '#dc9a52', mark: '#b06a2a', mark2: '#b06a2a', bib: '#f3e3cc', paw: '#f3e3cc', eye: '#c9a94a' },
  'Calico': { pat: 'calico', size: 1, tail: 'mark2', fur: '#f3efe6', mark: '#d98b3f', mark2: '#4f443a', bib: '#f3efe6', paw: '#f3efe6', eye: '#c9a94a' },
  'Tuxedo': { pat: 'tux', size: 1, tail: 'fur', fur: '#2a2a30', mark: '#2a2a30', mark2: '#2a2a30', bib: '#f1eee7', paw: '#f1eee7', eye: '#d9c95a' },
  'Black': { pat: 'solid', size: 1, tail: 'fur', fur: '#2a2a30', mark: '#2a2a30', mark2: '#2a2a30', bib: '#2a2a30', paw: '#2a2a30', eye: '#d9c95a' },
  'White': { pat: 'solid', size: 1, tail: 'fur', fur: '#f3efe6', mark: '#f3efe6', mark2: '#f3efe6', bib: '#f3efe6', paw: '#f3efe6', eye: '#8fc1e0' },
  'Grey': { pat: 'solid', size: 1, tail: 'fur', fur: '#8f949b', mark: '#8f949b', mark2: '#8f949b', bib: '#8f949b', paw: '#8f949b', eye: '#d9c95a' },
  'Orange': { pat: 'solid', size: 1, tail: 'fur', fur: '#dc9a52', mark: '#dc9a52', mark2: '#dc9a52', bib: '#f3e3cc', paw: '#dc9a52', eye: '#c9a94a' }
};
// Spices: how many years a jar of each kind keeps when it has no printed date. Salt, sugar and pantry items have no such rule and
// go by the date on the package alone.
const SPICE_LIFE = { 'Whole Spice': 4, 'Ground Spice': 3, 'Dried Herb': 2, 'Seasoning Blend': 2, 'Oily Seeds': 1 };
const SPICE_CATS = [...Object.keys(SPICE_LIFE), 'Salt & Sugar', 'Pantry Item'];
// The Game Shelf: what a game plays on and where it is owned are lists, each from a set that grows. These come first, in this order;
// then any other value a game already uses (gameValues), so the shelf's filters list each store once however it was typed. The
// connector (tools/lib.mjs, remote/src/lib.ts) keeps the same lists and the same other names for them (GAME_ALIASES).
const GAME_PLATFORMS = ['PC', 'PlayStation 5', 'PlayStation 4', 'Xbox Series X|S', 'Xbox One', 'Nintendo Switch 2', 'Nintendo Switch', 'Mac', 'iOS', 'Android'];
const GAME_SERVICES = ['Steam', 'Epic Games Store', 'GOG', 'Microsoft Store', 'EA app', 'Ubisoft Connect', 'Battle.net', 'itch.io', 'PlayStation Store', 'PS5 disc', 'PS4 disc', 'Xbox Store', 'Xbox disc', 'Nintendo eShop', 'Switch cartridge'];
const GAME_STATUS = ['Playing', 'Backlog', 'Finished', 'Dropped'];
// To Sell: an asset being sold carries one of these in sale (none: not for sale), and the To Sell section lists it under it.
// For sale is decided but not listed anywhere yet. The connector (tools/lib.mjs, remote/src/lib.ts) names the same fields.
const SALE_STATUS = ['For sale', 'Listed', 'Pending', 'Sold'];
// Released: a whole date, or just the month or the year when that is all that is known.
const GAME_RELEASED = '\\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\\d|3[01]))?)?';
const SCHEMA = {
  // g: the small heading an asset field sits under in the editor, in the order groups lists them
  // on a pet (area Pets, not part of something): noPet fields hide while empty, and petL / petPh are the names the pet's page uses
  assets: { one: 'Asset', many: 'Assets', title: 'name', blurb: 'A furnace, a car, a mower: anything you maintain.', groups: ['Basics', 'Where it is', 'Purchase and life', 'Reference', 'Notes', 'For sale'], fields: [
    { k: 'name', l: 'Name', t: 'text', req: true, wide: true, g: 'Basics' },
    { k: 'area', l: 'Area', t: 'select', opts: AREAS, g: 'Basics' },
    { k: 'room', l: 'Room on the map', t: 'room', noPet: true, g: 'Where it is' },
    { k: 'parent', l: 'Installed in / part of', t: 'asset', g: 'Where it is' },
    { k: 'facing', l: 'Facing', t: 'facing', g: 'Where it is' },
    { k: 'stored', l: 'In the room', t: 'stored', noPet: true, g: 'Where it is' }, // drawn, or kept in its storage (map.stored)
    { k: 'type', l: 'Type', t: 'text', ph: 'Furnace, water heater, sedan', petL: 'Species', petPh: 'Cat, dog', g: 'Basics' },
    { k: 'make', l: 'Make / model', t: 'text', petL: 'Breed', g: 'Basics' },
    { k: 'serial', l: 'Serial / VIN', t: 'text', wide: true, noPet: true, g: 'Reference' },
    { k: 'year', l: 'Year', t: 'number', noPet: true, g: 'Basics' },
    { k: 'color', l: 'Color', t: 'text', ph: 'White, khaki, silver', car: true, g: 'Basics' },
    { k: 'born', l: 'Born', t: 'date', pet: true, g: 'Basics' },
    { k: 'sex', l: 'Sex', t: 'select', opts: ['', 'Female', 'Male'], pet: true, g: 'Basics' },
    { k: 'weight', l: 'Weight', t: 'text', ph: '11.4 lb', pet: true, g: 'Basics' },
    { k: 'coat', l: 'Coat (a cat with one walks the map)', t: 'select', opts: ['', ...Object.keys(COATS)], pet: true, g: 'Basics' },
    { k: 'chip', l: 'Microchip', t: 'text', pet: true, wide: true, g: 'Reference' },
    { k: 'purchased', l: 'Purchased', t: 'date', petL: 'Here since', g: 'Purchase and life' },
    { k: 'life', l: 'Typical life (years)', t: 'number', ph: 'blank: typical for its kind', noPet: true, g: 'Purchase and life' },
    { k: 'odometer', l: 'Odometer (mi)', t: 'number', car: true, min: 1, g: 'Purchase and life' },
    { k: 'odometerOn', l: 'Odometer read on', t: 'date', car: true, g: 'Purchase and life' },
    { k: 'specs', l: 'Specs', t: 'long', ph: 'Filter size, oil spec, tire size', petPh: 'Food, litter, collar size', wide: true, g: 'Reference' },
    { k: 'contact', l: 'Contact', t: 'text', ph: 'Plumber, dealer, warranty line', petL: 'Vet', petPh: 'Clinic and phone', wide: true, g: 'Reference' },
    { k: 'manual', l: 'Manual URL', t: 'url', wide: true, noPet: true, g: 'Reference' },
    { k: 'notes', l: 'Notes (markdown)', t: 'md', wide: true, g: 'Notes' },
    // sale: the rest of the group shows once a status is picked (or while one of them holds something), so every other asset's editor keeps one line for it
    { k: 'sale', l: 'Status', t: 'select', opts: ['', ...SALE_STATUS], noPet: true, g: 'For sale' },
    { k: 'condition', l: 'Condition', t: 'text', ph: 'Works great, a few scratches', sale: true, wide: true, g: 'For sale' },
    { k: 'asking', l: 'Asking ($)', t: 'number', min: 0, sale: true, g: 'For sale' },
    { k: 'listedAt', l: 'Listed on', t: 'text', ph: 'Craigslist, Facebook Marketplace', sale: true, g: 'For sale' },
    { k: 'soldFor', l: 'Sold for ($)', t: 'number', min: 0, sale: true, g: 'For sale' },
    { k: 'soldOn', l: 'Sold on', t: 'date', sale: true, g: 'For sale' } ] },
  log: { one: 'Log entry', many: 'Maintenance log', title: 'item', blurb: 'Something you did or had done.', fields: [
    { k: 'item', l: 'What was done', t: 'text', req: true, wide: true },
    { k: 'date', l: 'Date', t: 'date', req: true, def: today },
    { k: 'area', l: 'Area', t: 'select', opts: AREAS },
    { k: 'asset', l: 'Asset', t: 'asset', wide: true },
    { k: 'cost', l: 'Cost ($)', t: 'number' },
    { k: 'doneBy', l: 'Done by', t: 'select', opts: ['Me', 'Contractor', 'Dealer or shop', 'Vet'] },
    { k: 'mileage', l: 'Odometer (mi)', t: 'number', car: true, min: 1 },
    { k: 'notes', l: 'Notes (markdown)', t: 'md', wide: true } ] },
  schedule: { one: 'Scheduled task', many: 'Schedule', title: 'task', blurb: 'Recurring upkeep with a next-due date.', fields: [
    { k: 'task', l: 'Task', t: 'text', req: true, wide: true },
    { k: 'area', l: 'Area', t: 'select', opts: AREAS },
    { k: 'asset', l: 'Asset', t: 'asset' },
    { k: 'every', l: 'Every', t: 'number', def: () => 12 },
    { k: 'unit', l: 'Unit', t: 'select', opts: ['months', 'weeks', 'years'] },
    { k: 'nextDue', l: 'Next due', t: 'date' },
    { k: 'lastDone', l: 'Last done', t: 'date' },
    { k: 'everyMiles', l: 'Or every (miles)', t: 'number', ph: '6000', car: true, min: 1 },
    { k: 'lastMiles', l: 'Last done at (mi)', t: 'number', car: true, min: 1 },
    { k: 'season', l: 'Season', t: 'select', opts: ['', 'Spring', 'Summer', 'Fall', 'Winter'] },
    { k: 'notes', l: 'Notes', t: 'md', wide: true } ] },
  todos: { one: 'To-do', many: 'To-dos', title: 'name', blurb: 'Open work, big or small.', fields: [
    { k: 'name', l: 'To-do', t: 'text', req: true, wide: true },
    { k: 'status', l: 'Status', t: 'select', opts: ['open', 'doing', 'waiting', 'done'] },
    { k: 'priority', l: 'Priority', t: 'select', opts: ['', 'high', 'medium', 'low'] },
    { k: 'due', l: 'Due', t: 'date' },
    { k: 'area', l: 'Area', t: 'select', opts: [...AREAS, 'Projects'] },
    { k: 'asset', l: 'Asset', t: 'asset', wide: true },
    { k: 'notes', l: 'Notes', t: 'md', wide: true } ] },
  projects: { one: 'Project', many: 'Projects', title: 'name', blurb: 'Where it lives and how it was built.', fields: [
    { k: 'name', l: 'Name', t: 'text', req: true, wide: true },
    { k: 'status', l: 'Status', t: 'select', opts: ['idea', 'active', 'live', 'parked', 'archived'] },
    { k: 'started', l: 'Started', t: 'date' },
    { k: 'liveUrl', l: 'Live URL', t: 'url', wide: true },
    { k: 'repo', l: 'Repo', t: 'url', wide: true },
    { k: 'services', l: 'Services (comma separated)', t: 'text', ph: 'GitHub Pages, Firebase' },
    { k: 'tags', l: 'Tags (comma separated)', t: 'text', ph: 'web, hiking' },
    { k: 'summary', l: 'One-line summary', t: 'text', wide: true },
    { k: 'body', l: 'Notes (markdown)', t: 'md', wide: true } ] },
  pages: { one: 'Page', many: 'Pages', title: 'title', blurb: 'A wiki page. Link to others with [[Title]].', fields: [
    { k: 'title', l: 'Title', t: 'text', req: true, wide: true },
    { k: 'area', l: 'Area', t: 'select', opts: ['', ...AREAS, 'Projects'] },
    { k: 'body', l: 'Body (markdown)', t: 'md', wide: true } ] },
  // One per prescription or supplement a pet is on. Current until its Until date has passed; with none, ongoing.
  meds: { one: 'Medication', many: 'Medications', title: 'name', blurb: 'Something a pet takes: dose, how often, until when.', fields: [
    { k: 'name', l: 'Medication', t: 'text', req: true, wide: true },
    { k: 'asset', l: 'For (pet)', dl: 'Pet', t: 'asset', wide: true },
    { k: 'dose', l: 'Dose', t: 'text', ph: '50 mg, half a tablet' },
    { k: 'freq', l: 'How often', t: 'text', ph: 'Twice a day with food' },
    { k: 'reason', l: 'For what', t: 'text', ph: 'Arthritis, thyroid', wide: true },
    { k: 'started', l: 'Started', t: 'date' },
    { k: 'until', l: 'Until (blank: ongoing)', t: 'date' },
    { k: 'refill', l: 'Refill by', t: 'date' },
    { k: 'by', l: 'Prescribed by', t: 'text' },
    { k: 'notes', l: 'Notes (markdown)', t: 'md', wide: true } ] },
  // One per jar. Its status (expired, expiring soon, good) is worked out when shown (spiceState), never saved.
  spices: { one: 'Spice', many: 'Spices', title: 'name', blurb: 'A jar on the rack, with its best-by date.', fields: [
    { k: 'name', l: 'Spice', t: 'text', req: true, wide: true },
    { k: 'category', l: 'Category', t: 'select', opts: ['', ...SPICE_CATS] },
    { k: 'where', l: 'Kept in', t: 'text', ph: 'Spice rack, spice drawer', def: () => 'Spice rack' },
    { k: 'stock', l: 'Stock', t: 'select', opts: ['have', 'low', 'out'], def: () => 'have' },
    { k: 'bestBy', l: 'Best by (on the jar)', t: 'date' },
    { k: 'bought', l: 'Bought', t: 'date' },
    { k: 'notes', l: 'Notes', t: 'md', wide: true } ] },
  // One per game, wherever it is owned. Kept apart from the house: no Home card, no place in the New picker (n and + add a game only
  // on the shelf) and none in Search (finderSearch lists the collections it looks in one by one, and games is not among them).
  // Metacritic's two scores are stored as its page shows them, with the day they were read; a game with none shows blank, never 0.
  // show: how its page shows the value.
  games: { one: 'Game', many: 'Game Shelf', title: 'title', blurb: 'A game you own: where, on what, and its Metacritic scores.', groups: ['Basics', 'Where you own it', 'Metacritic', 'Notes'], fields: [
    { k: 'title', l: 'Title', t: 'text', req: true, wide: true, g: 'Basics' },
    { k: 'released', l: 'Released', t: 'text', ph: '2025-03-14, or 2025-03, or 2025', pat: GAME_RELEASED, patMsg: 'A date such as 2025-03-14, or just 2025-03 or 2025', show: v => esc(releaseText(v)), g: 'Basics' },
    { k: 'status', l: 'Status', t: 'select', opts: ['', ...GAME_STATUS], g: 'Basics' },
    { k: 'platforms', l: 'Platforms', t: 'tags', opts: GAME_PLATFORMS, more: 'Another platform', wide: true, g: 'Where you own it' },
    { k: 'services', l: 'Services and copies', dl: 'Services', t: 'tags', opts: GAME_SERVICES, more: 'Another service or copy', wide: true, g: 'Where you own it' },
    { k: 'metascore', l: 'Metascore (0–100)', t: 'number', min: 0, max: 100, step: 1, show: v => scoreBadge('meta', v, true), g: 'Metacritic' },
    { k: 'userScore', l: 'User score (0–10)', t: 'number', min: 0, max: 10, step: 0.1, show: v => scoreBadge('user', v, true), g: 'Metacritic' },
    { k: 'scoresOn', l: 'Scores read on', t: 'date', g: 'Metacritic' },
    { k: 'metacritic', l: 'Metacritic page', t: 'url', ph: 'https://www.metacritic.com/game/…', show: v => webLink(v), wide: true, g: 'Metacritic' },
    { k: 'notes', l: 'Notes (markdown)', t: 'md', wide: true, g: 'Notes' } ] }
};
const COLLS = Object.keys(SCHEMA);

// ---------------------------------------------------------------- state
const state = { user: null, owner: null, ready: false, route: { view: 'home', id: null }, filters: {}, editing: {}, odoWarn: null };
const store = Object.fromEntries(COLLS.map(c => [c, {}]));
const list = c => Object.values(store[c]);
// The cats' house and cast change only when the layout or the assets do (each snapshot brings new objects): catGen counts those,
// and what the cats work out from them is kept until it moves on (mapCats, catHouse, catScene, catLife)
let catGen = 0, catSeen = [];
const catFresh = () => { if (catSeen[0] !== store.map || catSeen[1] !== store.assets) { catSeen = [store.map, store.assets]; catGen++; } };
const assetName = id => (store.assets[id] || {}).name || '';
const isPet = a => !!a && a.area === 'Pets' && !a.parent;
const isCar = a => !!a && a.area === 'Car' && !a.parent; // a wheel set installed in a car is a part of it, not a car
const pageBySlug = slug => list('pages').find(p => p.slug === slug) || list('pages').find(p => slugify(p.title) === slug); // a renamed page still answers to its title

// ---------------------------------------------------------------- firebase
const app = initializeApp(FIREBASE_CONFIG);
// getAuth's own persistence, without its popup and redirect helper: sign-in does not use it (signIn() below), and on phones and
// Safari it would load a frame from trailhead-almanac.firebaseapp.com at every start.
const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence] });
let db;
try { db = initializeFirestore(app, { localCache: persistentLocalCache() }); } catch { db = getFirestore(app); }
let unsubs = [];

// All household data lives under one owner's user id; the access list says which accounts may open it.
const dataUid = () => state.owner || state.user.uid;
function userDoc(coll, id) { return doc(db, 'users', dataUid(), coll, id); }

async function save(coll, data) {
  const id = data.id || uid();
  const now = Date.now();
  const clean = { ...data, id, updated: now, created: data.created || now };
  if (coll === 'pages') clean.slug = clean.slug || slugify(clean.title);
  for (const k of Object.keys(clean)) if (clean[k] === undefined) delete clean[k];
  store[coll][id] = clean; // optimistic
  render();
  // Not awaited: with the offline cache a write settles only once the server has it, and what follows (a toast and its Undo, the
  // next page) must not wait for a connection. A refused write still says so when the answer comes.
  setDoc(userDoc(coll, id), clean).catch(e => toast(`Couldn't save (${e.code || e.message}).`, true));
  return clean;
}
// Delete at once, no "are you sure": the toast offers Undo, which puts the document back as it was. Nothing else is written with a
// delete (parts, log entries and tasks that point at it keep their links), so the one document is all Undo has to bring back.
// The toast does not wait for the server either (offline that is not until the device reconnects); a refused delete puts it back.
// undone(doc): what the caller does after an Undo, like going back to the page the delete left.
function remove(coll, id, undone) {
  const gone = store[coll][id]; delete store[coll][id]; render();
  deleteDoc(userDoc(coll, id)).catch(e => { if (gone && !store[coll][id]) { store[coll][id] = gone; render(); if (undone) undone(gone); } toast(`Couldn't delete (${e.code || e.message}).`, true); });
  const name = gone && gone[SCHEMA[coll].title];
  toast(name ? `Deleted “${name}”` : 'Deleted', gone ? { action: { label: 'Undo', run: () => { restore(coll, gone); toast(name ? `“${name}” is back` : 'Restored'); if (undone) undone(gone); } } } : false);
  if (gone && Array.isArray(gone.files) && gone.files.length) dropFiles(gone.files); // its photos and files leave Storage once that Undo has passed
}
// Undo's write: the copy kept from before, word for word (same id, created and updated), so the record is as if nothing happened.
// Like save(): on screen at once, settled with the server in the background.
function restore(coll, d) {
  store[coll][d.id] = d; render();
  setDoc(userDoc(coll, d.id), d).catch(e => toast(`Couldn't undo (${e.code || e.message}).`, true));
}
// Undo's delete, for a record the undone action wrote (the log entry a Done added): gone without a toast of its own.
function unwrite(coll, id) {
  delete store[coll][id]; render();
  deleteDoc(userDoc(coll, id)).catch(e => toast(`Couldn't undo (${e.code || e.message}).`, true));
}

// Ready (state.ready: the skeletons give way, a kept scroll comes back) once every list and the map layout have answered once, a
// failed one included, or the page keeps its skeleton for good; Home's drawing sits above the rest, so the layout counts too.
// synced: the lists whose listener has delivered and not failed since. Only when all have may a file nobody lists leave Storage
// (flushDrops): a list that did not load could be the one still listing it.
const synced = new Set();
function subscribeAll() {
  unsubscribeAll();
  let pending = COLLS.length + 1, flushSoon = true;
  const once = () => { let first = true; return () => { if (first) { first = false; if (--pending === 0) state.ready = true; } }; };
  const mapIn = once();
  unsubs.push(onSnapshot(doc(db, 'users', dataUid(), 'map', 'layout'), snap => { store.map = snap.exists() ? snap.data() : null; mapIn(); render(); }, () => { mapIn(); render(); }));
  for (const c of COLLS) {
    const arrived = once();
    const u = onSnapshot(collection(db, 'users', dataUid(), c), snap => {
      const next = {};
      snap.forEach(d => { next[d.id] = d.data(); });
      store[c] = next; synced.add(c);
      arrived();
      render();
      if (flushSoon && COLLS.every(x => synced.has(x))) { flushSoon = false; setTimeout(flushDrops, 4000); } // removals left from before (closed, offline, signed out); a few seconds, so the server's word can follow the cache's
    }, e => { synced.delete(c); toast(`Live sync stopped for ${c} (${e.code || e.message}).`, true); arrived(); render(); });
    unsubs.push(u);
  }
}
function unsubscribeAll() { for (const u of unsubs) u(); unsubs = []; synced.clear(); }

// Google sign-in is a plain trip from this page to Google's sign-in page and back to this address, and the ID token Google sends
// back is handed to Firebase. Firebase's own popup and redirect go through its helper on trailhead-almanac.firebaseapp.com, another
// site than this one, and Safari (on an iPhone above all) breaks both: it keeps that helper's storage apart while it is framed here,
// so the redirect comes back signed out, and the popup opens only once the helper has answered, which Safari can block as not
// coming from the tap (firebase.google.com/docs/auth/web/redirect-best-practices). For the trip, sessionStorage keeps this tab's
// own state and nonce (an answer the tab did not ask for, as from a link made elsewhere, signs nothing in) and the route to come
// back to.
const SIGNIN = 'hb.signin';
function signIn() {
  const msg = $('#landing-msg'); msg.hidden = true;
  const rnd = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  const trip = { state: rnd(), nonce: rnd(), back: /^#\//.test(location.hash) ? location.hash : '' };
  try { sessionStorage.setItem(SIGNIN, JSON.stringify(trip)); }
  catch { msg.textContent = "Sign-in needs to keep a note in this browser for the trip to Google and back, and the browser refused. If Safari's Block All Cookies is on, turn it off and try again."; msg.hidden = false; return; }
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.search = new URLSearchParams({ client_id: GOOGLE_CLIENT_ID, redirect_uri: new URL('./', location.href).href, response_type: 'id_token', scope: 'openid email profile', nonce: trip.nonce, state: trip.state, prompt: 'select_account' }).toString();
  location.assign(u.href);
}
// Back from Google: the answer is the hash (#state=…&id_token=…, or #error=…), read and put away here, before the router reads it.
const signInBack = (() => {
  const h = location.hash;
  if (/^#\//.test(h) || !/(?:^#|&)(?:id_token|error)=/.test(h)) return null;
  let trip = null;
  try { trip = JSON.parse(sessionStorage.getItem(SIGNIN)); sessionStorage.removeItem(SIGNIN); } catch {}
  history.replaceState(null, '', location.pathname + location.search + (trip && trip.back || ''));
  return { p: new URLSearchParams(h.slice(1)), trip };
})();

let authed = false; // sign-in is known (either way): until then render() leaves the boot wordmark up rather than flash the sign-in card
// Google's answer becoming a Firebase sign-in: until that settles, the signed-out state Firebase starts with is passed over, so the
// boot wordmark stays up rather than flash the sign-in card.
let signingIn = signInBack && (async () => {
  const { p, trip } = signInBack, token = p.get('id_token'), err = p.get('error'), msg = $('#landing-msg'), say = t => { msg.textContent = t; msg.hidden = false; };
  if (err) { if (err !== 'access_denied') say(`Sign-in failed (${err}).`); return; } // access_denied: Cancel on Google's page
  let nonce = null; try { nonce = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).nonce; } catch {}
  if (!token || !trip || p.get('state') !== trip.state || nonce !== trip.nonce) { say("Sign-in didn't finish: the answer from Google wasn't for this tab. Try again."); return; }
  try { await signInWithCredential(auth, GoogleAuthProvider.credential(token)); }
  catch (e) { say(`Sign-in failed (${e && (e.code || e.message)}).`); }
})().finally(() => { signingIn = null; if (!authed && !auth.currentUser) { authed = true; render(); } }); // signed in: onAuthStateChanged takes it from here
onAuthStateChanged(auth, async user => {
  if (!user && signingIn) return;
  authed = true;
  state.user = user; state.owner = null; state.ready = false;
  for (const c of COLLS) store[c] = {};
  store.map = null;
  unsubscribeAll();
  if (user) {
    // Only accounts on the household list get in; the list is kept outside the app.
    let owner = null;
    try {
      const ref = doc(db, 'access', String(user.email || '').toLowerCase());
      const snap = await getDoc(ref);
      if (snap.exists()) {
        const a = snap.data();
        // An invite to a separate logbook: claim it on first sign-in, so this account owns its own, empty one.
        // The claim needs the server: the invite is read there (a cached copy may be out of date), and both steps give up after
        // 15 s, since offline a queued write would keep the sign-in waiting with no word.
        if (a.invite && !a.owner) {
          const within = p => Promise.race([p, new Promise((_, no) => setTimeout(() => no(Object.assign(new Error('timed out'), { code: 'timeout' })), 15000))]);
          try {
            const live = await within(getDocFromServer(ref)), b = live.exists() ? live.data() : null;
            if (b && b.owner) owner = b.owner;
            else if (b && b.invite) { await within(updateDoc(ref, { owner: user.uid, invite: deleteField() })); owner = user.uid; }
          }
          catch (e) {
            await signOut(auth); const msg = $('#landing-msg'), code = e && e.code || '';
            msg.textContent = code === 'permission-denied' ? 'Your invite could not be set up: the site does not allow it yet. Ask whoever invited you.'
              : code === 'timeout' || code === 'unavailable' ? 'Couldn\u2019t set up your logbook: no connection. Try again once you\u2019re online.'
              : `Couldn't set up your logbook (${code || e && e.message || 'offline'}). Try again in a moment.`;
            msg.hidden = false; return;
          }
        }
        else owner = a.owner;
      }
    }
    catch (e) {
      if (e && e.code === 'permission-denied') owner = user.uid; // rules without an access list yet: fall back to this account's own data
      else { await signOut(auth); const msg = $('#landing-msg'); msg.textContent = `Couldn't check the household list (${e && e.code || e && e.message || 'offline'}). Try again in a moment.`; msg.hidden = false; return; }
    }
    if (!owner) {
      await signOut(auth);
      const msg = $('#landing-msg'); msg.textContent = `${user.email || 'That account'} isn't on the household list, so there is nothing to show. Ask the owner to add it to theirs, or to invite it to a logbook of its own.`; msg.hidden = false;
      return;
    }
    state.owner = owner; subscribeAll();
  }
  render();
});

// ---------------------------------------------------------------- markdown
// [[Title]] or [[Title|shown text]] leads to the wiki page with that title, else to the asset, else the project, of that name (any
// case, accents and spacing aside), so [[Water heater]] works with no page written for it. Nothing by that name: a missing link.
const WIKI_RE = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
const wikiKey = s => fnorm(s).trim().replace(/\s+/g, ' ');
function wikiTarget(target) {
  const k = wikiKey(target); if (!/[\p{L}\p{N}]/u.test(k)) return null; // [[ ]] or [[?]] is no name, not the name of a thing that has none (nor slugify's fallback "page")
  const page = pageBySlug(slugify(target)); if (page) return { kind: 'pages', id: page.id, href: `#/pages/${page.slug || slugify(page.title)}` };
  const a = list('assets').find(x => wikiKey(x.name) === k); if (a) return { kind: 'assets', id: a.id, href: `#/assets/${a.id}`, tip: `Asset: ${a.name}` };
  const p = list('projects').find(x => wikiKey(x.name) === k); return p ? { kind: 'projects', id: p.id, href: `#/projects/${p.id}`, tip: `Project: ${p.name}` } : null;
}
// Each [[ ]] goes through marked as a placeholder and comes back as a link, so marked decides what is code: in a code span or block
// (fenced, indented or typed as <code>) and inside a tag it is put back as written, and a link in a table row keeps its | out of the
// cell split. links[i].live: it was drawn as a link (all mentionsOf counts). The label is marked inline, as when it went with the text.
function wikiParse(text) {
  const links = [], src = String(text).replace(/[]/g, '').replace(WIKI_RE, (raw, target, label) => `${links.push({ raw, target, label, to: wikiTarget(target) }) - 1}`);
  const html = marked.parse(src, { gfm: true, breaks: true }).replace(/<code\b[\s\S]*?<\/code>|<[^>]*>|(\d+)/gi, (m, n) => {
    if (n == null) return m.replace(/(\d+)/g, (_, i) => esc(links[i].raw));
    const l = links[n], to = l.to; if (!to && !/[\p{L}\p{N}]/u.test(wikiKey(l.target))) return esc(l.raw); l.live = true; // [[ ]] or [[?]] names nothing: left as typed, not a link to slugify's "page"
    return `<a class="wiki${to ? '' : ' missing'}" href="${esc(to ? to.href : `#/pages/${slugify(l.target)}`)}" data-title="${esc(l.target.trim())}"${to && to.tip ? ` title="${esc(to.tip)}"` : ''}>${marked.parseInline(esc(l.label || l.target), { gfm: true, breaks: true })}</a>`;
  });
  return { html, links };
}
// "Mentioned in" on an asset's or a project's page, and "Linked from" on a page: the pages, projects and asset notes whose [[links]]
// lead to it as md() draws them (so a page titled the same as the asset takes the link, and the asset does not list it)
function mentionsOf(kind, id) {
  const to = t => String(t || '').includes('[[') && wikiParse(t).links.some(l => l.live && l.to && l.to.kind === kind && l.to.id === id);
  const of = (coll, name, body, what, href) => list(coll).filter(x => !(coll === kind && x.id === id) && to(x[body])).map(x => ({ name: x[name], what, href: href(x) })).sort((p, q) => String(p.name).localeCompare(String(q.name)));
  return [...of('pages', 'title', 'body', 'Page', p => `#/pages/${p.slug || slugify(p.title)}`), ...of('projects', 'name', 'body', 'Project', p => `#/projects/${p.id}`), ...of('assets', 'name', 'notes', 'Asset notes', a => `#/assets/${a.id}`)];
}
function md(text) {
  if (!text) return '';
  return DOMPurify.sanitize(shortLinks(wikiParse(text).html), { ADD_ATTR: ['target'] });
}
// A link whose text is its own address reads as host/…/last-part, with the whole address in the tooltip, so a list of manual
// URLs fits a phone. Done before sanitizing, on an inert template.
function shortLinks(html) {
  if (!html.includes('://')) return html;
  const t = document.createElement('template'); t.innerHTML = html; const bare = s => s.replace(/^https?:\/\//i, '').replace(/\/$/, '');
  for (const a of t.content.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href'); if (!/^https?:\/\//i.test(href) || a.children.length || bare(a.textContent.trim()) !== bare(href)) continue;
    try {
      const u = new URL(href); const seg = u.pathname.split('/').filter(Boolean); let last = seg.length ? seg[seg.length - 1] : ''; try { last = decodeURIComponent(last); } catch {}
      a.textContent = [u.hostname.replace(/^www\./, ''), seg.length > 1 ? '…' : '', last].filter(Boolean).join('/') + (u.search ? '?…' : ''); a.title = a.title ? `${a.title}\n${href}` : href; // keep a title the author gave
    } catch {}
  }
  return t.innerHTML;
}

// ---------------------------------------------------------------- routing
// A list's filters ride in the hash's query, so a reload, Back and a copied link show the same list: #/log?area=Car&q=oil. Each list
// names the keys it keeps, in URL order, and what each may hold: one of a fixed set, an asset that still exists, or any text.
// Anything else is dropped, and so is a default, so a plain #/log stays plain. A hash with a query, even an empty one (#/todos? from
// a Home tile), sets that list's filters exactly, and so does any hash Back, Forward or a reload lands on (the hash was kept in step
// while that entry was current, so plain there means no filter); a new entry with a plain hash keeps the filters in memory and the
// hash is rewritten to show them, so a sidebar link back to a list does not wipe its filter. A new list (or a new filter key) joins
// by adding its line here; a key without one stays in memory only, and the hash leaves it alone.
const HASH_FILTERS = {
  log: { area: AREAS, asset: 'asset', by: 'text', q: 'text' },
  schedule: { area: AREAS, when: ['overdue', 'soon', 'setup'], asset: 'asset', group: ['season'], q: 'text' },
  todos: { area: [...AREAS, 'Projects'], q: 'text' },
  assets: { area: AREAS, group: ['room'], q: 'text' },
  pages: { q: 'text' },
  spices: { show: ['buy', 'expired', 'soon', 'good'], q: 'text' },
  games: { status: GAME_STATUS, platform: 'text', service: 'text', sort: ['released', 'meta', 'user'], group: ['service', 'status', 'none'], q: 'text' },
  costs: { year: 'text' } // a year, or COST_UNDATED; costs() ignores one that has no costs
};
// a filter value the list would use, or '' (an asset id is only checked once the data is in: before that, nothing is known)
const filterOk = (kind, v) => typeof v !== 'string' || !v ? '' : Array.isArray(kind) ? (kind.includes(v) ? v : '') : kind === 'asset' && state.ready && !store.assets[v] ? '' : v;
const readFilters = (view, p) => { const out = {}; for (const [k, kind] of Object.entries(HASH_FILTERS[view])) { const v = filterOk(kind, p.get(k)); if (v) out[k] = v; } return out; };
const filterQuery = view => { const f = state.filters[view] || {}, p = new URLSearchParams(); for (const [k, kind] of Object.entries(HASH_FILTERS[view])) { const v = filterOk(kind, f[k]); if (v) p.set(k, v); } return p.toString(); };
const urlFilters = (view, query) => { const f = { ...state.filters[view] }; for (const k in HASH_FILTERS[view]) delete f[k]; return { ...f, ...readFilters(view, new URLSearchParams(query || '')) }; }; // the keys the hash owns, exactly
// The hash in parts: path ('log/abc'), view, id (decoded; a bad escape is kept as typed rather than stopping the app) and the query
// (null when there is no '?'). Ids and slugs never hold a '?', so a query never leaks into one.
function hashParts() {
  const raw = location.hash.replace(/^#\/?/, ''), i = raw.indexOf('?'), path = i < 0 ? raw : raw.slice(0, i);
  const [view = 'home', ...rest] = path.split('/'); let id = null;
  if (rest.length) { id = rest.join('/'); try { id = decodeURIComponent(id); } catch {} }
  return { path, view: view || 'home', id, query: i < 0 ? null : raw.slice(i + 1) };
}
function parseHash(known) { // known: an entry seen before (Back, Forward), whose hash is the list's filters even when plain
  const { view, id, query } = hashParts();
  if ((query != null || known) && !id && HASH_FILTERS[view]) state.filters[view] = urlFilters(view, query);
  return { view, id };
}
// After a render the hash says what the list shows, rewritten in place (no history entry, no hashchange). While a search box is
// typed in, only once typing pauses or the box is left, so a word is one write rather than one a key (Safari refuses more than
// 100 in 30 s). Nothing is written while the hash already names another place: a move is on its way (location.hash changes at
// once, hashchange runs later) and must not be overwritten. want/got: a hash the browser spells its own way is written once.
// at: the hash as last seen here (popstate below).
const hashSync = { t: 0, want: '', got: '', at: location.hash, late: {} };
// late: an entry left before its write came (Back from the box, a reload: neither can rewrite the entry being left), by entry key in
// sessionStorage too; its hash is put right on the way back to it.
try { hashSync.late = JSON.parse(sessionStorage.getItem('hb.late') || '{}') || {}; } catch {}
const lateSave = () => { try { sessionStorage.setItem('hb.late', JSON.stringify(hashSync.late)); } catch {} };
function noteLate() { const r = state.route; if (!hashSync.t || r.id || !HASH_FILTERS[r.view]) return; const qs = filterQuery(r.view); hashSync.late[scrollMemo.key] = `#/${r.view}${qs ? `?${qs}` : ''}`; lateSave(); }
function takeLate(k) { const h = k && hashSync.late[k]; if (!h) return; delete hashSync.late[k]; lateSave(); try { history.replaceState(history.state, '', h); } catch {} }
function syncHash() {
  clearTimeout(hashSync.t); hashSync.t = 0;
  const h = hashParts(), { view, id } = state.route;
  if (id || !HASH_FILTERS[view] || h.view !== view || h.id !== id) return; // a detail page, a page without filters, or a move under way
  if (hashSync.late[scrollMemo.key]) { delete hashSync.late[scrollMemo.key]; lateSave(); } // the entry is written now (back from the bfcache after a pagehide)
  const qs = filterQuery(view), want = `#/${h.path}${qs ? `?${qs}` : ''}`;
  if (want === location.hash || (want === hashSync.want && location.hash === hashSync.got)) return;
  try { history.replaceState(history.state, '', want); hashSync.want = want; hashSync.got = hashSync.at = location.hash; } catch {}
}
const typingFilter = () => { const a = document.activeElement; return !!a && a.matches('input[data-filter]'); };
document.addEventListener('focusout', e => { if (hashSync.t && !keep.swapping && e.target.matches && e.target.matches('input[data-filter]')) syncHash(); }); // left the box: write now, before a click moves on

// Back and Forward land where the page was left, and a reload where it was. Each history entry gets a key in history.state (a new
// entry, from a link or location.hash, arrives with none), and scrollY is kept under that key, in sessionStorage too. A new entry
// starts at the top, as before. A kept position goes back once, after the render that follows the move, or, when the data is not
// in yet (a reload), after the first render that has it; later snapshots leave the scroll alone.
try { history.scrollRestoration = 'manual'; } catch {}
const scrollMemo = { key: '', at: {}, pending: null, t: 0 };
try { scrollMemo.at = JSON.parse(sessionStorage.getItem('hb.scroll') || '{}') || {}; } catch {}
const entryKey = () => { const st = history.state && typeof history.state === 'object' ? history.state : null; if (st && st.hb) return st.hb; const k = `e${uid().slice(0, 12)}`; try { history.replaceState({ ...(st || {}), hb: k }, ''); } catch {} return k; };
function saveScroll() {
  const m = scrollMemo; if (!m.key) return; delete m.at[m.key]; m.at[m.key] = Math.round(scrollY); // re-added, so the trim below keeps the entries used last
  const ks = Object.keys(m.at); for (const k of ks.slice(0, Math.max(0, ks.length - 80))) delete m.at[k]; // the last 80 entries are plenty
  try { sessionStorage.setItem('hb.scroll', JSON.stringify(m.at)); } catch {}
}
const applyScroll = () => { const m = scrollMemo; if (m.pending == null || (m.pending && !state.ready)) return; const y = m.pending; m.pending = null; window.scrollTo(0, y); fabAway.y = scrollY; };
addEventListener('scroll', () => { if (!scrollMemo.t) scrollMemo.t = setTimeout(() => { scrollMemo.t = 0; saveScroll(); }, 200); }, { passive: true });
// The phone's round + steps aside while the page scrolls down (rows' Done and ⋯ pass under its spot) and is back on the way up,
// near the top and on every new page. A position brought back by Back or a reload (applyScroll) counts as where it starts, not as
// scrolling down.
const fabAway = { y: 0 };
addEventListener('scroll', () => { const y = Math.max(0, scrollY), d = y - fabAway.y; if (Math.abs(d) < 6) return; $('#app').classList.toggle('fab-away', d > 0 && y > 80); fabAway.y = y; }, { passive: true });
addEventListener('hashchange', () => { $('#app').classList.remove('fab-away'); fabAway.y = scrollY; });
addEventListener('pagehide', () => { noteLate(); saveScroll(); }); // a word still waiting for its write is kept for the reload
// What render() does last: the tab's title, the hash's filters and, once, the scroll a move brought back.
function settleRoute(view, id) {
  document.title = pageTitle(view, id);
  if (typingFilter()) { clearTimeout(hashSync.t); hashSync.t = setTimeout(syncHash, 400); } else syncHash();
  hashSync.at = location.hash; applyScroll();
}
// The tab says where you are: a record's own name on its page ("Furnace · Home Base"), a list's name on a list.
function pageTitle(view, id) {
  const s = SCHEMA[view]; if (view === 'home') return 'Home Base';
  let name = view === 'help' && id === 'connect' ? 'Connect your AI agent' : s ? s.many : navLabel(view); // the sidebar's name: To Sell, not "Sell"
  if (id && s) { const d = view === 'pages' ? pageBySlug(id) : store[view][id]; name = d ? String(d[s.title] || '').trim() || s.one : view === 'pages' ? id.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : state.ready ? 'Not found' : name; } // a wiki link to a page not yet written is named as its page is
  return `${name} · Home Base`;
}
window.addEventListener('hashchange', () => {
  saveScroll(); // the page being left, before the new one changes the height
  noteLate(); clearTimeout(hashSync.t); hashSync.t = 0;
  const back = history.state && typeof history.state === 'object' && history.state.hb; takeLate(back);
  state.route = parseHash(!!back); state.odoWarn = null; scrollMemo.key = back || entryKey();
  scrollMemo.pending = back ? scrollMemo.at[back] ?? 0 : 0; // Back or Forward: where it was; a new entry: the top
  render(); applyScroll(); hashSync.at = location.hash;
  const main = $('#main'); if (main && !$('#editor').open) main.focus({ preventScroll: true });
});
// Back or Forward between two entries with the same hash fires popstate but no hashchange (a script set a list's plain hash while
// the hash carried its filters). Same list, same filters: only the entry changes, so its scroll comes back and saves go under it.
addEventListener('popstate', () => {
  const k = history.state && typeof history.state === 'object' && history.state.hb; if (!k || k === scrollMemo.key || location.hash !== hashSync.at) return; // a different hash: hashchange follows
  saveScroll(); scrollMemo.key = k; scrollMemo.pending = scrollMemo.at[k] ?? 0; applyScroll();
});
// A list's own link (the sidebar's Log while on the Log) is a plain #/log while the hash may carry the list's filters: followed, it
// would push a second entry for the same page. Like tapping the current tab, it goes back to the top instead.
document.addEventListener('click', e => {
  const a = e.target.closest && e.target.closest('a[href^="#/"]'); if (!a || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  const href = a.getAttribute('href'); if (href.includes('?') || href.slice(2) !== hashParts().path) return;
  e.preventDefault(); window.scrollTo(0, 0);
});
scrollMemo.key = entryKey(); takeLate(scrollMemo.key); state.route = parseHash(); hashSync.at = location.hash;
scrollMemo.pending = scrollMemo.at[scrollMemo.key] ?? null; // a reload: back where it was once the data is in

const NAV = [
  ['home', 'Home', '⌂'], ['map', 'Map', 'M'], ['log', 'Log', 'L'], ['schedule', 'Schedule', 'S'], ['todos', 'To-dos', 'T'],
  ['assets', 'Assets', 'A'], ['sell', 'To Sell', 'O'], ['spices', 'Spices', 'I'], ['projects', 'Projects', 'P'], ['pages', 'Pages', 'W'], ['games', 'Game Shelf', 'V'], ['settings', 'Settings', '⚙'], ['help', 'Help', 'E']
];

// ---------------------------------------------------------------- render
// A list's search box redraws its list once typing pauses, not on every key (input handler below): each redraw rebuilds the page
// before the letter can show, which on a phone with a long log lags well behind the typing. Never mid-press, so a click begun on
// the list as it was shown still lands; down: when a press began (one held a second is let go, in case its pointerup never came).
const typed = { t: 0, down: 0 };
for (const [ev, v] of [['pointerdown', 1], ['pointerup', 0], ['pointercancel', 0]]) addEventListener(ev, () => { typed.down = v && performance.now(); }, true);
function typedRender() { typed.t = typed.down && performance.now() - typed.down < 1000 ? setTimeout(typedRender, 50) : 0; if (!typed.t) render(); }
let drawnDay = ''; // the day the page was last drawn for: due labels, overdue groups and the nav badges all count from it
function render() {
  clearTimeout(typed.t); typed.t = 0; // any redraw shows the latest words, so a search box's waiting one is not needed
  for (const k in DATE_FMT) delete DATE_FMT[k]; // date formats are rebuilt each draw, in the device's time zone now
  const appEl = $('#app');
  if (!state.user) { if (!authed) return; appEl.dataset.state = 'out'; $('#landing').hidden = false; $('#shell').hidden = true; return; }
  if (mapState.drag) { if (state.route.view === 'map') { mapState.pendingRender = true; return; } mapState.drag = null; mapState.pendingRender = false; } // never re-render mid-drag; leaving the map drops the drag
  if (mapState.gesture) { if (state.route.view === 'map' && mapState.gesture.isConnected) { mapState.pendingRender = true; return; } mapState.gesture = null; } // nor mid-pan or pinch: the gesture lives on in the drawing it began on
  appEl.dataset.state = 'in'; $('#landing').hidden = true; $('#shell').hidden = false;
  drawnDay = today(); catFresh();
  renderNav();
  const { view, id } = state.route;
  const views = { home, map, log, costs, schedule, todos, assets, meds, sell, spices, projects, pages, games, settings, help };
  const fn = views[view] || home;
  const main = $('#main'); let html, broke = false;
  try { html = state.ready || view === 'help' ? fn(id) : skeleton(view, id); }
  catch (e) { // a record the page can't read must not leave the last page up under the new address and nav
    broke = true; console.error(e); const name = esc(navLabel(view));
    html = `${head(name, { crumbs: id ? `<a href="#/${view}">${name}</a>` : '' })}<div class="card"><div class="empty">This page couldn't be drawn (${esc(e.message)}). The rest of Home Base still works: <a href="#/">go Home</a>.</div></div>`;
  }
  const kept = keepState(main); // a live update must not wipe what is being typed
  keep.swapping = true; main.innerHTML = html; keep.swapping = false; main.classList.toggle('wide', view === 'map');
  restoreState(main, kept);
  if (view === 'map' && !broke) bindMap();
  catRun(); // the cats now on the page that walk get going
  const svc = $('[data-svc-filter]'); if (svc && svc.value) applySvcFilter(svc); // a live update keeps the history filtered
  settleRoute(view, id); // the tab's title, the filters in the hash, the scroll Back brings back
}

// Until the first snapshots are in (state.ready) a route shows its outline in bars, not zeros and "Nothing due". A section's name
// is known without data, so its heading shows at once (a detail page's is not). Each snapshot rebuilds #main, so the fade-in and
// the pulse take their timing from a clock kept across rebuilds (negative delays), or every rebuild would start them over.
const skel = { t0: 0, map: null };
const hadMap = () => { try { return localStorage.getItem('hb.homemap') !== '0'; } catch { return true; } }; // homeModel() notes it; unknown (first visit, new device) draws the sheet
function skeleton(view, id) {
  const now = performance.now(); if (!$('#main > .skel')) skel.t0 = now;
  const v = NAV.some(n => n[0] === view) || view === 'costs' ? view : 'home', bar = w => `<span class="sk" style="width:${w}"></span>`; // costs: a view render() knows that the sidebar does not list
  const rows = n => `<ul class="rows">${Array.from({ length: n }, (_, i) => `<li>${bar(`${[58, 42, 66, 50, 36, 62][i % 6]}%`)}<span class="spacer"></span>${bar('12%')}</li>`).join('')}</ul>`;
  const card = n => `<section class="card"><header>${bar('34%')}</header>${rows(n)}</section>`;
  const title = id ? bar('min(420px, 60vw)') : v === 'home' ? 'Home Base' : esc(SCHEMA[v] ? SCHEMA[v].many : navLabel(v));
  const eyebrow = id ? '' : v === 'home' ? new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) : bar('120px');
  const tile = `<div class="tile"><div class="n">${bar('2.2ch')}</div><div class="l">${bar('72%')}</div></div>`;
  const body = id ? `<div class="grid">${card(5)}${card(3)}</div>`
    : v === 'home' ? `${hadMap() ? '<div class="sk-sheet home"></div>' : ''}<div class="tiles">${tile.repeat(4)}</div><div class="grid top">${card(6)}${card(6)}${card(5)}${card(5)}</div>`
    : v === 'map' ? '<div class="sk-sheet map"></div>'
    : v === 'settings' ? `<div class="grid top">${card(1)}${card(2)}${card(4)}</div>`
    : v === 'costs' ? `<div class="tiles">${tile.repeat(2)}</div>${card(5)}<div class="cost-grid alone">${card(4)}${card(6)}</div>` // the two totals, by year, then by area over by asset
    : `<div class="toolbar">${bar('min(360px, 100%)')}${bar('min(420px, 100%)')}${bar('min(200px, 100%)')}</div>${card(8)}`; // the search box, the area buttons and a select, wrapping as they do
  return `<div class="skel" aria-busy="true" style="--sk-in:${Math.round(skel.t0 + 200 - now)}ms;--sk-t:${-Math.round(now % 2800)}ms">
    ${id || v === 'costs' ? `<div class="crumbs">${bar(id ? '140px' : '3em')}</div>` : ''}<div class="page-head"><div>${eyebrow ? `<span class="eyebrow">${eyebrow}</span>` : ''}<h1>${title}</h1></div><div class="actions">${v === 'settings' ? '' : bar(v === 'home' && !id ? '196px' : '110px')}</div></div>
    ${body}<p class="vh">Loading the logbook…</p></div>`; // read where the content will be; not a live region, or each rebuild would say it again
}

// Every snapshot (another device, or Claude through the MCP tools) rebuilds #main under whoever is typing. So the box being typed
// in keeps its text, caret and scroll, a box edited and left keeps its text, <details data-keep="key"> keeps open or shut for the
// session, and an element with data-keep-scroll="key" keeps its scroll. Boxes and scroll carry over only within the same route.
const keep = { open: new Map(), route: null, swapping: false }; // swapping: a focused box removed by the rebuild blurs, which is not leaving it
const routeKey = () => `${state.route.view}/${state.route.id || ''}`;
const keepable = el => /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && !/^(checkbox|radio|file|button|submit|reset|image|hidden)$/.test(el.type);
// A name for a box that survives the rebuild: data-keep, its id, or the attributes the app's own handlers already key on.
function keepKey(el) {
  const d = el.dataset, odo = el.closest('form[data-odo]');
  return d.keep || (el.id && `#${el.id}`) || (d.filter && `filter:${d.filter}:${d.key}`) || (d.svcFilter && `svc:${d.svcFilter}`) || (odo && `odo:${odo.dataset.odo}`) || (d.map && `map:${d.map}:${d.id || ''}`) || (el.name && `name:${el.name}`) || '';
}
// Chrome fires change (then blur) on a typed-in box as the rebuild removes it, which would save a half-typed room name from inside
// render(). Swallow it: the restored box fires change itself when it is really left (restoreState).
window.addEventListener('change', e => { if (keep.swapping) e.stopImmediatePropagation(); }, true);
function keepState(main) {
  const out = { focus: null, values: [], scroll: [] };
  for (const d of main.querySelectorAll('details[data-keep]')) keep.open.set(d.dataset.keep, d.open);
  if (keep.route !== routeKey()) return out;
  const act = document.activeElement;
  if (act && act.dataset && act.dataset.keepFocus && main.contains(act)) out.btn = act.dataset.keepFocus; // a button the keyboard is on (data-keep-focus="key") keeps focus too
  out.here = [...main.querySelectorAll('details[data-keep-here][open]')].map(d => d.dataset.keepHere); // a menu left open (a row's ⋯) stays open through a redraw of the same page, never into a later visit
  for (const el of main.querySelectorAll('input, textarea, select')) {
    const k = keepable(el) && keepKey(el); if (!k) continue;
    if (el === act) out.focus = { k, value: el.value, s: el.selectionStart, e: el.selectionEnd, dir: el.selectionDirection, top: el.scrollTop };
    else if (el.tagName !== 'SELECT' && el.value !== el.defaultValue) out.values.push([k, el.value]); // typed into, then left
  }
  for (const el of main.querySelectorAll('[data-keep-scroll]')) out.scroll.push([el.dataset.keepScroll, el.scrollTop]);
  out.segs = [...main.querySelectorAll('.toolbar .seg')].map(s => s.scrollLeft);
  return out;
}
function restoreState(main, kept) {
  keep.route = routeKey();
  for (const d of main.querySelectorAll('details[data-keep]')) if (keep.open.has(d.dataset.keep)) d.open = keep.open.get(d.dataset.keep);
  for (const [k, top] of kept.scroll) { const el = main.querySelector(`[data-keep-scroll="${CSS.escape(k)}"]`); if (el) el.scrollTop = top; }
  // A phone's filter bars scroll sideways: a tap or a live update leaves the bar where the finger left it, and a fresh visit (a link,
  // Back) shows the picked option. Not scrollIntoView, which would also pull the page up to the toolbar on every live update.
  main.querySelectorAll('.toolbar .seg').forEach((s, i) => { if (s.scrollWidth <= s.clientWidth) return; if (kept.segs && kept.segs[i] != null) { s.scrollLeft = kept.segs[i]; return; } const b = s.querySelector('[aria-pressed="true"]'), d = b ? b.getBoundingClientRect().right - s.getBoundingClientRect().right : 0; if (d > 0) s.scrollLeft = d + 24; });
  for (const k of kept.here || []) { const d = main.querySelector(`details[data-keep-here="${CSS.escape(k)}"]`); if (d) { d.open = true; if (d.matches('.row-menu')) placeMenu(d); } } // before focus, so a button inside can take it back
  if (kept.btn) { const b = main.querySelector(`[data-keep-focus="${CSS.escape(kept.btn)}"]`); if (b) b.focus({ preventScroll: true }); }
  if (!kept.focus && !kept.values.length) return;
  const boxes = new Map(); for (const el of main.querySelectorAll('input, textarea, select')) { const k = keepable(el) && keepKey(el); if (k && !boxes.has(k)) boxes.set(k, el); }
  const put = (el, v) => { if (el.tagName !== 'SELECT' || [...el.options].some(o => o.value === v)) el.value = v; };
  for (const [k, v] of kept.values) { const el = boxes.get(k); if (el) put(el, v); }
  const f = kept.focus, el = f && boxes.get(f.k); if (!el) return;
  put(el, f.value); el.focus({ preventScroll: true });
  if (f.s != null) try { el.setSelectionRange(f.s, f.e, f.dir || 'none'); } catch {} // number and date boxes have no caret to set
  el.scrollTop = f.top;
  // A value set from script never fires change on blur, so a rename typed across a rebuild would never save: fire it by hand.
  if (el.tagName !== 'SELECT' && el.value !== el.defaultValue) { let fired = false; el.addEventListener('change', () => { fired = true; }, { once: true }); el.addEventListener('blur', () => { if (!fired && !keep.swapping && el.value !== el.defaultValue) el.dispatchEvent(new Event('change', { bubbles: true })); }, { once: true }); }
}

// On a phone (760 px and below) the sidebar's links give way to a tab bar for the four places used most, and More opens a sheet
// with the rest. Line icons, drawn in currentColor so they follow the theme.
const TABS = ['home', 'map', 'schedule', 'todos'], MORE = ['log', 'costs', 'assets', 'sell', 'spices', 'projects', 'pages', 'games', 'settings', 'help']; // costs: not in the sidebar, where the Log's header links to it
const NAV_ICO = {
  home: '<path d="M4 10.5 12 4l8 6.5V20h-5.5v-5.5h-5V20H4z"/>',
  map: '<path d="M9 4.5 3.5 6.8v12.7L9 17.2l6 2.3 5.5-2.3V4.5L15 6.8zM9 4.5v12.7M15 6.8v12.7"/>',
  schedule: '<rect x="4" y="5.5" width="16" height="14.5" rx="2"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
  todos: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8.5 12.2 2.4 2.4 4.6-5"/>',
  more: '<circle cx="5.5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="18.5" cy="12" r="1.6" fill="currentColor"/>',
  log: '<rect x="5" y="3.5" width="14" height="17" rx="2"/><path d="M9 8h6M9 12h6M9 16h3.5"/>',
  costs: '<path d="M4 20h16M6.5 20v-6M11 20V9M15.5 20v-8.5M20 20V5"/>',
  assets: '<path d="M12 3.5 20 8v8l-8 4.5L4 16V8zM4 8l8 4.5L20 8M12 12.5v8"/>',
  spices: '<path d="M8.5 3.5h7v3h-7zM7.5 6.5h9l1.5 3.5v8.5a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V10zM9.5 14h5"/>', // a jar with its label
  sell: '<path d="M3.5 4.8v6.4a1.5 1.5 0 0 0 .44 1.06l8 8a1.5 1.5 0 0 0 2.12 0l6.4-6.4a1.5 1.5 0 0 0 0-2.12l-8-8A1.5 1.5 0 0 0 11.2 3.3H5a1.5 1.5 0 0 0-1.5 1.5z"/><circle cx="8" cy="7.8" r="1.4"/>', // a price tag
  projects: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  pages: '<path d="M7 3.5h7l4.5 4.5v11a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5zM14 3.5V8h4.5"/>',
  games: '<path d="M7.5 7.5h9a4 4 0 0 1 4 4v3.2a2.8 2.8 0 0 1-5 1.7l-1.2-1.4h-4.6l-1.2 1.4a2.8 2.8 0 0 1-5-1.7v-3.2a4 4 0 0 1 4-4zM8 10v3.5M6.25 11.75h3.5"/><circle cx="15.5" cy="11" r=".9" fill="currentColor"/><circle cx="17.25" cy="13" r=".9" fill="currentColor"/>', // a controller
  help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.6a2.5 2.5 0 1 1 3.7 2.2c-.8.5-1.3 1-1.3 2M12 16.8v.2"/>',
  settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'
};
const navIco = k => `<svg class="ni" viewBox="0 0 24 24" aria-hidden="true">${NAV_ICO[k]}</svg>`;
const navLabel = v => (NAV.find(n => n[0] === v) || [])[1] || v[0].toUpperCase() + v.slice(1); // a view not in the sidebar (Costs) by its route
const navKey = x => x.getAttribute('href') || x.dataset.action;
// Unchanged nav is left alone; when a live update does change it (a count moved), focus goes back to the same link.
const setHtml = (el, h) => {
  if (!el || el._html === h) return;
  const f = el.contains(document.activeElement) && navKey(document.activeElement);
  el.innerHTML = h; el._html = h;
  if (f) { const x = [...el.querySelectorAll('a, button')].find(x => navKey(x) === f); if (x) x.focus(); }
};
const moreExpanded = () => { const b = $('#tabbar [data-action="more"]'); if (b) b.setAttribute('aria-expanded', $('#more-sheet').open); }; // set outside the markup, so opening does not rewrite the bar
function renderNav() {
  const todoOpen = list('todos').filter(t => t.status !== 'done'), openTodos = todoOpen.length, lateTodos = todoOpen.filter(t => daysUntil(t.due) < 0).length; // undated: null, never late
  let dueSoon = 0, overdue = 0; for (const s of list('schedule')) { const n = dueInfo(s).eff; if (n != null && n <= 30) { dueSoon++; if (n < 0) overdue++; } }
  const cur = state.route.view, toBuy = list('spices').filter(s => spiceBuy(spiceState(s))).length; // running low or out
  const selling = list('assets').filter(onSale).length; // for sale and not sold yet
  const sec = cur === 'meds' ? 'assets' : cur; // Medications has no link of its own: it lives under Assets, as a pet's do
  // A count is red while anything in it is overdue, and is spelled out for screen readers, in the sidebar and the tab bar alike
  const late = v => v === 'schedule' ? overdue : v === 'todos' ? lateTodos : 0;
  const say = (v, label, n) => !n ? '' : v === 'todos' ? `${label}, ${n} open${lateTodos ? `, ${lateTodos} overdue` : ''}` : v === 'spices' ? `${label}, ${n} to buy` : v === 'sell' ? `${label}, ${n} not sold yet` : `${label}, ${n} due within 30 days${overdue ? `, ${overdue} overdue` : ''}`;
  setHtml($('#nav'), NAV.map(([v, label, k]) => {
    const count = v === 'todos' ? openTodos : v === 'schedule' ? dueSoon : v === 'spices' ? toBuy : v === 'sell' ? selling : 0, s = say(v, label, count);
    // the link is named by its label (and count): the key letter beside it is for the G shortcut, which shows it on its own
    return `<a href="#/${v === 'home' ? '' : v}" ${sec === v || (cur === 'costs' && v === 'log') ? 'aria-current="page"' : ''}${s ? ` aria-label="${s}"` : ''}><span class="k" aria-hidden="true"${goKey(v, k) ? ` data-go="${goKey(v, k)}"` : ''}>${k}</span>${label}${count ? `<span class="count${late(v) ? ' over' : ''}">${count}</span>` : ''}</a>`;
  }).join(''));
  // Tab bar: the count rides on the icon.
  setHtml($('#tabbar'), TABS.map(v => {
    const n = v === 'todos' ? openTodos : v === 'schedule' ? dueSoon : 0, label = navLabel(v), s = say(v, label, n);
    return `<a href="#/${v === 'home' ? '' : v}" ${cur === v ? 'aria-current="page"' : ''}${s ? ` aria-label="${s}"` : ''}><span class="ti">${navIco(v)}${n ? `<span class="count${late(v) ? ' over' : ''}">${n}</span>` : ''}</span><span class="tl">${label}</span></a>`;
  }).join('') + `<button type="button" data-action="more" aria-haspopup="dialog" ${MORE.includes(sec) ? `aria-current="true" aria-label="More (current: ${navLabel(sec)})"` : ''}><span class="ti">${navIco('more')}</span><span class="tl">More</span></button>`);
  setHtml($('#more-list'), MORE.map(v => { const n = store[v] ? list(v).length : 0; return `<a href="#/${v}" ${sec === v ? 'aria-current="page"' : ''}>${navIco(v)}<span class="t">${navLabel(v)}</span>${n ? `<span class="m">${n}</span>` : ''}</a>`; }).join(''));
  moreExpanded();
}
// More: opens on the current section (or the first), arrow keys move, and a pick, Esc, a tap on the backdrop or growing past
// phone width closes it.
document.addEventListener('click', e => {
  if (!e.target.closest('[data-action="more"]')) return;
  const d = $('#more-sheet'); if (!d.open) d.showModal(); (d.querySelector('.more-list a[aria-current]') || d.querySelector('.more-list a')).focus(); moreExpanded();
});
$('#more-sheet').addEventListener('click', e => { if (e.target === e.currentTarget || e.target.closest('.more-list a')) e.currentTarget.close(); });
// Closed: if a live update replaced the More button while the sheet was up, focus has nowhere to return, so give it the new one.
$('#more-sheet').addEventListener('close', () => { moreExpanded(); if (document.activeElement === document.body) { const b = $('#tabbar [data-action="more"]'); if (b) b.focus(); } });
// While the sheet is up it owns the keyboard: page shortcuts underneath (n, /, [ ], Delete on the map, the map's Esc) wait until
// it closes. Caught on document, so a key still counts when focus has dropped to <body>; Esc still closes the dialog natively.
document.addEventListener('keydown', e => {
  const d = $('#more-sheet'); if (!d.open) return;
  e.stopPropagation(); if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') e.preventDefault(); // Ctrl+K waits too, rather than go to the browser
  if (!/^(ArrowDown|ArrowUp|Home|End)$/.test(e.key)) return;
  const links = [...d.querySelectorAll('.more-list a')], i = links.indexOf(document.activeElement), last = links.length - 1;
  const j = e.key === 'Home' ? 0 : e.key === 'End' ? last : i < 0 ? (e.key === 'ArrowDown' ? 0 : last) : (i + (e.key === 'ArrowDown' ? 1 : last)) % links.length;
  e.preventDefault(); links[j].focus();
}, true);
window.addEventListener('hashchange', () => { const d = $('#more-sheet'); if (d.open) d.close(); }); // Back while it is open
matchMedia('(min-width: 761px)').addEventListener('change', e => { const d = $('#more-sheet'); if (e.matches && d.open) d.close(); });
// How far the phone's fixed foot reaches up into the window: the tab bar, and the round + standing over its right end (0 where
// neither shows). Whatever opens or scrolls into view near the bottom (a row's ⋯ menu, the map's cards) stops above it.
function bottomCover() { let c = 0; for (const el of [$('#tabbar'), $('#fab')]) if (el && el.offsetHeight) c = Math.max(c, parseFloat(getComputedStyle(el).bottom) + el.offsetHeight); return c; } // where each rests: the + counts while stepped aside, as it comes back

// G then a section's letter goes there: the sidebar's mono letters, and H for Home (whose mark is ⌂). Taken from NAV, so a section
// added there gets its key. G arms for 1.5 s and lights the letters; the next key goes, or disarms and then does what it always
// does (Esc only disarms). Never while typing or under a dialog. ? opens the list of every shortcut.
const goKey = (v, k) => v === 'home' ? 'H' : /^[A-Z]$/.test(k) ? k : '';
const goKeys = () => Object.fromEntries(NAV.map(([v, , k]) => [goKey(v, k).toLowerCase(), v]).filter(([k]) => k));
const typingIn = t => (t.tagName === 'INPUT' ? !/^(checkbox|radio|button|submit|reset|file|image|range|color)$/.test(t.type) : /^(TEXTAREA|SELECT)$/.test(t.tagName)) || t.isContentEditable; // a ticked to-do's checkbox keeps focus, and is no box to type in
let goTimer = 0;
function goArm(on) {
  clearTimeout(goTimer); $('#app').classList.toggle('go-armed', on); $('#go-hint').hidden = !on;
  if (on) { $('#go-legend').innerHTML = Object.entries(goKeys()).map(([k, v]) => `<span><kbd>${k.toUpperCase()}</kbd>${esc(navLabel(v))}</span>`).join(''); goTimer = setTimeout(() => goArm(false), 1500); }
}
document.addEventListener('keydown', e => {
  if (e.isComposing || /^(Shift|Control|Alt|Meta|CapsLock|AltGraph)$/.test(e.key)) return; // Shift on its way to a ? or a capital
  if ($('#app').classList.contains('go-armed')) {
    if (e.repeat) return; // G held down
    goArm(false);
    if (e.key === 'Escape') { if (!typingIn(e.target) && !document.querySelector('dialog[open]')) { e.preventDefault(); e.stopImmediatePropagation(); } return; } // not also the map card or a menu; a dialog opened meanwhile still closes
    const v = !e.ctrlKey && !e.metaKey && !e.altKey && !typingIn(e.target) && !document.querySelector('dialog[open]') && goKeys()[e.key.toLowerCase()];
    if (v) { e.preventDefault(); e.stopImmediatePropagation(); if (hashParts().path === (v === 'home' ? '' : v)) window.scrollTo(0, 0); else location.hash = v === 'home' ? '#/' : `#/${v}`; return; } // the list already shown (filtered or not): to its top, as its own link does
  }
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || !state.user || typingIn(e.target) || document.querySelector('dialog[open]')) return;
  if (e.key === 'g' || e.key === 'G') { e.preventDefault(); goArm(true); }
  else if (e.key === '?') { e.preventDefault(); openKeys(); }
});
addEventListener('blur', () => goArm(false));
// The list (index.html #keys): Go to and New item are filled from NAV and PICK_KEYS, so they cannot drift from the keys that work.
// While it is up it owns the keyboard like the More sheet (page shortcuts underneath wait); Esc, ? again or the backdrop close it.
function openKeys() {
  const d = $('#keys'); if (d.open) return;
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  $('#keys-go').innerHTML = Object.entries(goKeys()).map(([k, v]) => `<div><dt><kbd>G</kbd> <kbd>${k.toUpperCase()}</kbd></dt><dd>${esc(navLabel(v))}</dd></div>`).join('');
  $('#keys-new').innerHTML = Object.entries(PICK_KEYS).filter(([c]) => SCHEMA[c]).map(([c, k]) => `<div><dt><kbd>${k}</kbd></dt><dd>${esc(SCHEMA[c].one)}</dd></div>`).join('');
  for (const m of d.querySelectorAll('kbd.mod')) m.textContent = mac ? '⌘' : 'Ctrl';
  d._back = document.activeElement; d.showModal(); d.querySelector('.keys-body').scrollTop = 0;
}
document.addEventListener('keydown', e => {
  const d = $('#keys'); if (!d.open) return;
  e.stopPropagation(); if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); d.close(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') e.preventDefault(); // the finder waits, and the browser's own Ctrl+K does not take it
}, true);
document.addEventListener('click', e => { if (e.target.closest('[data-action="keys"]')) openKeys(); });
$('#keys').addEventListener('click', e => { if (e.target === e.currentTarget) e.currentTarget.close(); }); // the backdrop
$('#keys').addEventListener('close', e => { const d = e.currentTarget, b = d._back, a = document.activeElement; d._back = null; if (a !== document.body && !d.contains(a)) return; if (b && b.isConnected) b.focus(); else $('#main').focus({ preventScroll: true }); }); // the browser hands focus back itself; this is for one that leaves it on the page, or still on the closed dialog's × when a redraw replaced the opener

const head = (title, { eyebrow = '', actions = '', crumbs = '' } = {}) => `
  ${crumbs ? `<div class="crumbs">${crumbs}</div>` : ''}
  <div class="page-head"><div>${eyebrow ? `<span class="eyebrow">${eyebrow}</span>` : ''}<h1>${title}</h1></div><div class="actions">${actions}</div></div>`;
const btn = (label, action, extra = '', cls = 'btn small') => `<button class="${cls}" type="button" data-action="${action}" ${extra}>${label}</button>`;
const chip = (v, cls = '') => v ? `<span class="chip ${cls || String(v).toLowerCase()}">${esc(v)}</span>` : '';
const assetLink = id => id && store.assets[id] ? `<a href="#/assets/${id}">${esc(assetName(id))}</a>` : '';

// ----- home
// Home's cards are told apart before a heading is read: each header carries a line icon in a hue of its own (styles.css .card.hc),
// the section's own icon from the nav where it has one. Due soon takes its hue from what it holds (overdue, due, or neither).
const HC_ICO = {
  setup: '<circle cx="12" cy="12" r="8" stroke-dasharray="2.6 3.2"/><path d="M12 8.8v6.4M8.8 12h6.4"/>', // a slot still to fill
  aging: '<path d="M7 4h10M7 20h10M8.5 4v2.5c0 2.6 3.5 3.4 3.5 5.5s-3.5 2.9-3.5 5.5V20M15.5 4v2.5c0 2.6-3.5 3.4-3.5 5.5s3.5 2.9 3.5 5.5V20"/>' // an hourglass
};
const hcHead = (ico, title, more = '') => `<header><span class="hc-ico"><svg class="ni" viewBox="0 0 24 24" aria-hidden="true">${HC_ICO[ico] || NAV_ICO[ico]}</svg></span><h2>${title}</h2>${more}</header>`;
// A log entry's date as a calendar leaf at the head of its row: the month over the day, the full date on hover.
const dateStub = s => { const d = parseDate(s); return d ? `<span class="when" title="${esc(dfmt('long', LONG).format(d))}"><i>${esc(dfmt('m', { month: 'short' }).format(d))}</i><b>${d.getDate()}</b></span>` : `<span class="when"><b>–</b></span>`; };
function home() {
  const sched = list('schedule').map(s => ({ s, eff: dueInfo(s).eff })).filter(x => x.eff != null).sort((a, b) => a.eff - b.eff);
  const due = sched.filter(x => x.eff <= 30).map(x => x.s);
  const overdue = sched.filter(x => x.eff < 0).length;
  const todos = list('todos').filter(t => t.status !== 'done').sort(todoOrder).slice(0, 8);
  const recent = list('log').sort(by('date', -1)).slice(0, 6);
  const projects = list('projects').filter(p => ['live', 'active'].includes(p.status)).sort(by('name'));
  const pages = list('pages').sort(by('updated', -1)).slice(0, 5);
  const empty = COLLS.every(c => c === 'games' || !list(c).length); // the Game Shelf is not the house: games alone still show the start
  // The tiles are links to the list each counts: Schedule narrowed to overdue or to the next 30 days (its "soon" is the tile's 0 to
  // 30 days), and To-dos and the log with their filters cleared (the empty query), so the list opens on what the number counted.
  // A card's "all" clears them the same way, so all means all. Each is also named for its list, or a screen reader hears five "all"s.
  return `
    ${head('Home Base', { eyebrow: new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }), actions: btn('+ Log work', 'new', 'data-coll="log"', 'btn primary small') + btn('+ To-do', 'new', 'data-coll="todos"') })}
    ${empty && state.ready ? `<div class="callout"><p><b>Fresh start.</b> Add starter content to get a typical house schedule and a how-to page, or begin from a blank slate.</p>${btn('Add starter content', 'seed', '', 'btn primary small')}</div>` : ''}
    ${homeModel()}
    <div class="tiles">
      <a class="tile ${overdue ? 'warn' : ''}" href="#/schedule?when=overdue"><div class="n">${overdue}</div><div class="l">overdue</div></a>
      <a class="tile ${due.length - overdue ? 'soon' : ''}" href="#/schedule?when=soon"><div class="n">${due.length - overdue}</div><div class="l">due in 30 days</div></a>
      <a class="tile" href="#/todos?"><div class="n">${list('todos').filter(t => t.status !== 'done').length}</div><div class="l">open to-dos</div></a>
      <a class="tile" href="#/log?"><div class="n">${list('log').filter(l => { const n = daysUntil(l.date); return n != null && n >= -90; }).length}</div><div class="l">logged, 90 days</div></a>
    </div>
    <div class="grid top">
      <section class="card hc k-due ${overdue ? 'over' : due.length ? 'soon' : ''}">${hcHead('schedule', 'Due soon', '<a class="more" href="#/schedule?" aria-label="All scheduled tasks">all</a>')}
        ${due.length ? `<ul class="rows wrap">${due.map(s => { const [lbl, cls] = dueText(s); const where = assetName(s.asset) || s.area || ''; return `<li class="${/\bover\b/.test(cls) ? 'over' : /\bdue\b/.test(cls) ? 'soon' : ''}"><a class="t" href="#/schedule/${s.id}">${esc(s.task)}<span class="sub"><span class="${cls}">${lbl}</span>${where ? ` · ${esc(where)}` : ''}</span></a>${doneBtn(s)}</li>`; }).join('')}</ul>` : `<div class="empty">Nothing due in the next month.</div>`}
        ${seasonLine()}
      </section>
      ${setupCard()}
      <section class="card hc k-todos">${hcHead('todos', 'Open to-dos', '<a class="more" href="#/todos?" aria-label="All to-dos">all</a>')}
        ${todos.length ? `<ul class="rows">${todos.map(todoRow).join('')}</ul>` : `<div class="empty">No open to-dos.</div>`}
      </section>
      <section class="card hc k-log">${hcHead('log', 'Recent work', '<a class="more" href="#/log?" aria-label="All logged work">all</a>')}
        ${recent.length ? `<ul class="rows wrap">${recent.map(l => `<li>${dateStub(l.date)}<a class="t" href="#/log/${l.id}">${esc(l.item)}<span class="sub">${esc(assetName(l.asset) || l.area || '')}${logCost(l) ? ' · ' + money(l.cost, true) : ''}</span></a></li>`).join('')}</ul>` : `<div class="empty">No work logged yet.</div>`}
      </section>
      <section class="card hc k-projects">${hcHead('projects', 'Projects', '<a class="more" href="#/projects" aria-label="All projects">all</a>')}
        ${projects.length ? `<ul class="rows">${projects.map(p => `<li><a class="t" href="#/projects/${p.id}">${esc(p.name)}<span class="sub">${esc(p.summary || '')}</span></a>${chip(p.status)}${webHref(p.liveUrl) ? `<a class="m" href="${esc(webHref(p.liveUrl))}" target="_blank" rel="noopener">open ↗</a>` : ''}</li>`).join('')}</ul>` : `<div class="empty">No live projects.</div>`}
      </section>
      ${(() => { const aging = list('assets').map(a => ({ a, lf: lifespan(a) })).filter(x => x.lf && x.lf.pct >= .7).sort((x, y) => y.lf.pct - x.lf.pct).slice(0, 6); return aging.length ? `<section class="card hc k-aging">${hcHead('aging', 'Getting on in years', '<a class="more" href="#/assets">assets</a>')}
        <ul class="rows">${aging.map(({ a, lf }) => `<li><a class="t" href="#/assets/${a.id}">${esc(a.name)}<span class="sub">${esc(a.make || a.type || '')}</span>${lifeBar(lf)}</a><span class="m ${lf.pct >= 1 ? 'due' : ''}">${lf.pct >= 1 ? 'past typical life' : `${lf.age.years} of ~${lf.years} yrs`}</span></li>`).join('')}</ul></section>` : ''; })()}
      <section class="card hc k-pages">${hcHead('pages', 'Recently edited pages', '<a class="more" href="#/pages?" aria-label="All pages">all</a>')}
        ${pages.length ? `<ul class="rows">${pages.map(p => `<li><a class="t" href="#/pages/${p.slug}">${esc(p.title)}</a>${chip(p.area)}<span class="m">${pageDate(p)}</span></li>`).join('')}</ul>` : `<div class="empty">No pages yet. Pages are free-form notes: a house overview, a car's quirks, a contractor list.</div>`}
      </section>
    </div>`;
}

// Tasks the schedule cannot place yet, each with the one thing that fixes it: a car with no odometer reading (one row for the car,
// since one reading serves all its mileage tasks), a mileage task on no car or on something that is not one (Set car…), a task with
// no baseline (Set last done…), a task with no date (Set date…). Labels as dueText's, buttons as doneBtn's (ghost for a setup step).
// Six rows show; the rest fold under "more". No card when every task has a footing.
function setupCard() {
  const cars = new Map(), rows = [], name = s => `${assetName(s.asset) || s.area || '~'} ${s.task}`, KIND = { car: 0, base: 1, date: 2 };
  for (const s of list('schedule')) {
    const i = dueInfo(s), car = s.asset && store.assets[s.asset]; if (i.eff != null || i.sold) continue; // sold: stopped, nothing to set up
    if (i.needsOdometer && isCar(car)) { if (!cars.has(car.id)) cars.set(car.id, []); cars.get(car.id).push(s); }
    else rows.push({ s, kind: i.needsOdometer ? 'car' : noBasis(s, i) ? 'base' : 'date' }); // needsOdometer off a car: no reading can ever come
  }
  const ghost = 'btn small ghost';
  const odoRow = ([id, ts]) => `<li><a class="t" href="#/assets/${id}">${esc(assetName(id))}<span class="sub"><span class="m need">no odometer reading</span> · ${ts.length === 1 ? esc(ts[0].task) : `${ts.length} tasks wait on it`}</span></a>${btn('Add reading…', 'odo-go', `data-id="${id}" aria-label="Add reading: ${esc(assetName(id))}"`, ghost)}</li>`;
  const taskRow = ({ s, kind }) => {
    const where = kind === 'car' ? (s.asset ? `${assetName(s.asset)} has no odometer` : 'no car') : assetName(s.asset) || s.area || '';
    const [label, cls] = kind === 'car' ? ['needs odometer', 'need'] : kind === 'base' ? ['no baseline', 'need'] : ['no date', ''];
    const fix = kind === 'car' ? btn('Set car…', 'edit-car', `data-id="${s.id}" aria-label="Set car: ${esc(s.task)}"`, ghost) : kind === 'base' ? btn('Set last done…', 'baseline', `data-id="${s.id}" aria-label="Set last done: ${esc(s.task)}"`, ghost) : btn('Set date…', 'edit-due', `data-id="${s.id}" aria-label="Set date: ${esc(s.task)}"`, ghost);
    return `<li><a class="t" href="#/schedule/${s.id}">${esc(s.task)}<span class="sub"><span class="m ${cls}">${label}</span>${where ? ` · ${esc(where)}` : ''}</span></a>${fix}</li>`;
  };
  const all = [...[...cars].sort((p, q) => assetName(p[0]).localeCompare(assetName(q[0]))).map(odoRow), ...rows.sort((p, q) => (KIND[p.kind] - KIND[q.kind]) || name(p.s).localeCompare(name(q.s))).map(taskRow)];
  if (!all.length) return '';
  return `<section class="card hc k-setup setup">${hcHead('setup', 'Needs setup', `<span class="more">${all.length}</span>`)}
    <ul class="rows wrap">${all.slice(0, 6).join('')}</ul>
    ${all.length > 6 ? `<details class="setup-more" data-keep="home-setup"><summary>${all.length - 6} more</summary><ul class="rows wrap">${all.slice(6).join('')}</ul></details>` : ''}</section>`;
}

// The house on the Home page: the same model as the map, smaller and quiet, its pads coloured by status.
// Clicking a component opens the map with that component selected; clicking a room name frames the room; anywhere else opens the map.
function homeModel() {
  const m = mapData(); const floor = m.floors.find(f => f.id === mapState.floor) || m.floors[0]; const rooms = m.rooms.filter(r => r.floor === floor.id);
  if (skel.map !== !!rooms.length) try { localStorage.setItem('hb.homemap', (skel.map = !!rooms.length) ? '1' : '0'); } catch {} // the next start-up's skeleton draws the sheet only if there was a drawing
  if (!rooms.length) return '';
  const doors = m.doors.filter(d => d.floor === floor.id); const placed = resolvePlaced(floor.id).filter(p => !p.lost); placed.forEach((p, i) => { p.n = i + 1; });
  const summary = roomSummary(placed, rooms); const counts = { over: 0, soon: 0, todo: 0, need: 0, base: 0 };
  for (const p of placed) { const st = assetStatusDeep(p.a.id); if (counts[st.cls] != null) counts[st.cls]++; if (st.needs === 'odometer') counts.need++; else if (st.needs) counts.base++; }
  const line = [counts.over ? `${counts.over} overdue` : '', counts.soon ? `${counts.soon} due soon` : '', counts.todo ? `${counts.todo} with to-dos` : '', counts.need ? `${counts.need} need${counts.need > 1 ? '' : 's'} a reading` : '', counts.base ? `${counts.base} with no baseline` : ''].filter(Boolean).join(' · ') || 'all quiet';
  return `<div class="map-wrap iso mini home-model" style="${skyAt(Date.now(), m.north).sheet}" data-action="home-map" role="link" tabindex="0" aria-label="Open the map">
      ${isoSvg(rooms, doors, placed, m.bg[floor.id], summary, { id: 'home-svg', mini: true })}
      <div class="sheet-title"><b>${esc(floor.name)}</b><span>${placed.length} component${placed.length === 1 ? '' : 's'} · ${esc(line)}</span><span>Open the map ›</span></div>
    </div>`;
}

// The checkbox sits in a label (.tick) that grows to a 44 px target on a phone without moving anything; the priority is a word, not a
// colour alone.
function todoRow(t) {
  const [lbl, cls] = t.status === 'done' ? [parseDate(t.doneOn) ? `done ${fmtDate(t.doneOn)}` : '', 'm'] : t.due ? dueLabel(t.due) : ['', 'm']; // a done one says when, not how overdue it was
  const pri = Object.hasOwn(PRI, t.priority) ? `<span class="chip ${t.priority}" title="${esc(t.priority)} priority">${esc(t.priority)}<span class="vh"> priority</span></span>` : '';
  const st = t.status === 'waiting' || t.status === 'doing' ? chip(t.status) : '', where = assetName(t.asset) || t.area || '';
  // The name has the row's whole width and wraps, so a narrow card shows all of it; priority, status, when it is due and what it is
  // for go on the line under it.
  return `<li class="todo${t.status === 'done' ? ' done' : ''}"><label class="tick"><input type="checkbox" data-action="toggle-todo" data-id="${t.id}" data-keep-focus="todo:${t.id}" ${t.status === 'done' ? 'checked' : ''} aria-label="Mark done: ${esc(t.name)}"></label>
    <a class="t" href="#/todos/${t.id}"><span class="nm">${esc(t.name)}</span>${pri || st || lbl || where ? `<span class="sub">${pri}${st}${lbl ? `<span class="${cls}">${lbl}</span>` : ''}${where ? `<span class="where">${esc(where)}</span>` : ''}</span>` : ''}</a></li>`;
}
// Open to-dos, most pressing first: high, medium, then low or none; within a priority the soonest due (undated last), then by name.
const PRI = { high: 0, medium: 1, low: 2 }, priRank = p => Object.hasOwn(PRI, p) ? PRI[p] : 2;
const todoOrder = (a, b) => priRank(a.priority) - priRank(b.priority) || String(a.due || '9999').localeCompare(String(b.due || '9999')) || String(a.name || '').localeCompare(String(b.name || ''));

// ----- log
// Newest first, a group per year whose header carries its count and spend; entries with no date (old service records that only
// have a mileage) come last as "undated", by asset, highest mileage first. Filters: area, search, asset (a thing and its parts, as on
// Schedule) and done by (state.filters.log.asset, .by; LOG_NOBY for entries that do not say). Stacked rows up to 1100 px: a phone,
// and a tablet or narrow window, where beside the sidebar the six columns would squeeze names to three lines or scroll sideways.
const LOG_NOBY = '-';
const logNarrow = matchMedia('(max-width: 1100px)');
logNarrow.addEventListener('change', () => { if (state.user && state.route.view === 'log' && !state.route.id) render(); }); // crossing the line swaps table and rows
const logYear = r => { const d = parseDate(r.date); return d ? String(d.getFullYear()) : ''; }; // '' = undated
const logMi = r => finiteOf(r.mileage);
const logDay = r => { const d = parseDate(r.date); return d ? dfmt('md', MD).format(d) : '<span class="undated">undated</span>'; }; // the year is the group's
function log(id) {
  if (id) return detail('log', id);
  const f = state.filters.log || {}; const asset = f.asset && store.assets[f.asset] ? f.asset : ''; // a deleted asset filters nothing
  const all = list('log'); const dated = r => parseDate(r.date) ? r.date : '';
  let rows = all.slice().sort((a, b) => dated(b).localeCompare(dated(a)) || (!dated(a) && !dated(b) ? assetName(a.asset).localeCompare(assetName(b.asset)) : 0) || (logMi(b) ?? -1) - (logMi(a) ?? -1) || String(a.item).localeCompare(String(b.item))); // undated: a car's paper log reads as one run, not mixed with another car's readings
  if (f.area) rows = rows.filter(r => r.area === f.area);
  if (asset) { const mine = withParts(asset); rows = rows.filter(r => mine.has(r.asset)); }
  if (f.by) rows = rows.filter(r => f.by === LOG_NOBY ? !r.doneBy : r.doneBy === f.by);
  if (f.q) rows = rows.filter(r => `${r.item} ${r.notes || ''} ${assetName(r.asset)} ${r.doneBy || ''}`.toLowerCase().includes(f.q.toLowerCase()));
  const sum = rs => rs.reduce((a, r) => a + (Number(r.cost) || 0), 0), total = sum(rows);
  const groups = []; for (const r of rows) { const y = logYear(r), g = groups[groups.length - 1]; if (g && g.y === y) g.rows.push(r); else groups.push({ y, rows: [r] }); } // sorted, so a year's entries are together
  const yrNote = g => `${g.rows.length} entr${g.rows.length === 1 ? 'y' : 'ies'}${sum(g.rows) ? ` · ${money(sum(g.rows))}` : ''}`;
  // the things with entries (on themselves or a part), in the chosen area; the chosen one stays listed whatever the area
  const owners = list('assets').filter(a => a.id === asset || ((!f.area || a.area === f.area) && all.some(r => r.asset && isInside(store.assets[r.asset], a.id)))).sort(by('name'));
  const opts = SCHEMA.log.fields.find(x => x.k === 'doneBy').opts, rank = v => opts.includes(v) ? opts.indexOf(v) : opts.length;
  const bys = [...new Set([...all.map(r => r.doneBy), f.by !== LOG_NOBY && f.by].filter(Boolean))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)); // the form's order, then anyone typed in
  const extra = `<div class="toolbar-more"><select data-filter="log" data-key="asset" aria-label="Asset"><option value="">All assets</option>${owners.map(a => `<option value="${a.id}" ${a.id === asset ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select>
    <select data-filter="log" data-key="by" aria-label="Done by"><option value="">Done by anyone</option>${bys.map(v => `<option value="${esc(v)}" ${v === f.by ? 'selected' : ''}>Done by ${esc(v)}</option>`).join('')}${all.some(r => !r.doneBy) || f.by === LOG_NOBY ? `<option value="${LOG_NOBY}" ${f.by === LOG_NOBY ? 'selected' : ''}>Done by (not recorded)</option>` : ''}</select></div>`;
  const narrowed = f.q || f.area || asset || f.by;
  const body = !rows.length ? `<div class="card"><div class="empty">${all.length ? 'No entries match.' : 'Nothing logged. Use “Log work” to add the first entry.'}${all.length && narrowed ? `<div class="row" style="margin-top:10px">${btn('Show all entries', 'log-clear')}</div>` : ''}</div></div>`
    : logNarrow.matches ? groups.map(g => `<section class="section log-year"><h2>${g.y || 'Undated'} <span class="n">${yrNote(g)}</span></h2><div class="card"><ul class="rows log-rows">${g.rows.map(r => logItem(r, asset)).join('')}</ul></div></section>`).join('')
    : logTable(groups, yrNote, rows.some(r => logMi(r) != null));
  return `
    ${head('Maintenance log', { eyebrow: `${rows.length === all.length ? '' : `${rows.length} of `}${all.length} entr${all.length === 1 ? 'y' : 'ies'}${total ? ' · ' + money(total) : ''}`, actions: '<a class="btn small" href="#/costs">Costs</a>' + btn('+ Log work', 'new', 'data-coll="log"', 'btn primary small') })}
    ${toolbar('log', f, all.length ? extra : '')}
    ${body}`;
}
// The wide table: one tbody per year under a header row, so the columns line up across years. Odometer only when an entry shown has one.
function logTable(groups, yrNote, odo) {
  const cols = odo ? 6 : 5;
  return `<div class="card table-wrap"><table class="table log-table"><thead><tr><th>Date</th><th>What</th>${odo ? '<th class="num">Odometer</th>' : ''}<th>Asset</th><th>By</th><th class="num">Cost</th></tr></thead>
    ${groups.map(g => `<tbody><tr class="log-yr"><th colspan="${cols}" scope="rowgroup">${g.y || 'Undated'} <span class="n">${yrNote(g)}</span></th></tr>
      ${g.rows.map(r => { const note = plainText(r.notes), mi = logMi(r); return `<tr data-row-href="#/log/${r.id}"><td class="num">${logDay(r)}</td><td class="what"><a href="#/log/${r.id}">${esc(r.item)}</a>${note ? `<div class="note">${esc(note)}</div>` : ''}</td>${odo ? `<td class="num">${mi != null ? `${miles(mi)} mi` : ''}</td>` : ''}<td class="asset"${assetName(r.asset) ? ` title="${esc(assetName(r.asset))}"` : ''}>${assetLink(r.asset) || chip(r.area)}</td><td class="by">${esc(r.doneBy || '')}</td><td class="num">${money(r.cost, true)}</td></tr>`; }).join('')}</tbody>`).join('')}
  </table></div>`;
}
// A stacked row for a phone: the title (the link), then date, mileage, asset and who on one wrapping line, then the notes; cost at
// the right. shown: the asset the list is filtered to, not repeated on every row (a part's name still is).
function logItem(r, shown = '') {
  const note = plainText(r.notes), mi = logMi(r);
  const meta = [`<span class="m">${logDay(r)}</span>`, mi != null && `<span class="m">${miles(mi)} mi</span>`, esc(shown && r.asset === shown ? '' : assetName(r.asset) || r.area || ''), esc(r.doneBy || '')].filter(Boolean).join(' · '); // date and miles in mono, names in the body face (narrower)
  return `<li data-row-href="#/log/${r.id}"><div class="t"><a href="#/log/${r.id}">${esc(r.item)}</a><span class="sub">${meta}</span>${note ? `<span class="note">${esc(note)}</span>` : ''}</div>${logCost(r) != null ? `<span class="m">${money(r.cost, true)}</span>` : ''}</li>`; // a $0 cost shows, as in the table
}
// A log row opens its entry wherever it is clicked. The title stays the link that the keyboard, a middle click and Ctrl+click use;
// a click on another link (the asset) goes there, and one that ends a text selection is left alone so the notes can be copied.
document.addEventListener('click', e => {
  const row = e.target.closest('[data-row-href]'); if (!row || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  if (e.target.closest('a, button, input, select, textarea, summary, label') || String(getSelection() || '')) return;
  location.hash = row.dataset.rowHref;
});
document.addEventListener('click', e => { const el = e.target.closest('[data-action="log-clear"]'); if (el) { state.filters.log = {}; render(); refocusSearch(e, 'log'); } });

// ----- costs
// Spend from log.cost, reached from the Log's header (and More on a phone). Per year, newest first, undated last; then, for the year
// picked (state.filters.costs.year: '' for all, a year, or COST_UNDATED), per area and per asset, a part's spend counted in the
// thing it is installed in (the row the Assets page gives it), whose row unfolds to its parts. Biggest first; asset rows past
// COST_TOP fold under "Show all". Every row is a link to the Log filtered to it (the listener below); amounts as the Log's money().
const COST_UNDATED = '-', COST_TOP = 8;
const logCost = r => finiteOf(r.cost); // null: no cost given (0 is one)
const topAsset = a => { for (let i = 0; a && !isTopAsset(a) && i < 12; i++) a = store.assets[a.parent]; return a; };
const costYearLabel = y => y === COST_UNDATED ? 'Undated' : y;
function costs() {
  const all = list('log'), costed = all.filter(r => logCost(r) != null), f = state.filters.costs || {};
  const sum = rs => rs.reduce((s, r) => s + logCost(r), 0), entries = n => `${n} entr${n === 1 ? 'y' : 'ies'}`;
  const groupBy = (rs, key) => { const m = new Map(); for (const r of rs) { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); } return m; };
  const hd = head('Costs', { crumbs: '<a href="#/log">Log</a>', eyebrow: all.length ? `${costed.length} of ${entries(all.length)} with a cost` : 'from the maintenance log', actions: btn('+ Log work', 'new', 'data-coll="log"', 'btn primary small') });
  if (!costed.length) return `${hd}<div class="card"><div class="empty">${all.length ? `No entry in the log has a cost yet. Give one a cost and it is added up here by year, area and asset.<div class="row" style="margin-top:10px"><a class="btn small" href="#/log">Open the log</a></div>` : 'Nothing logged yet. Log work with its cost and it is added up here by year, area and asset.'}</div></div>`;
  const byYear = groupBy(costed, r => logYear(r) || COST_UNDATED);
  const years = [...byYear.keys()].sort((a, b) => (a === COST_UNDATED) - (b === COST_UNDATED) || b.localeCompare(a));
  const yr = years.includes(f.year) ? f.year : '', inYr = yr ? byYear.get(yr) : costed, yrTotal = sum(inYr); // a year left with no costs shows them all
  const share = v => { const p = yrTotal > 0 && v > 0 ? v / yrTotal * 100 : 0; return p ? ` · ${p < 1 ? '&lt;1' : Math.round(p)}%` : ''; }; // of the year picked; a sliver is "<1%", not 0%
  // A row: a link to the Log (go: its href, the Log with its filters in the query, and the year the listener scrolls to; none for a
  // row the Log cannot filter to), a bar against the card's biggest, the amount. The bar is decoration: the link's text carries the
  // amount (the spaces keep a screen reader's words apart).
  const to = (k, v) => `href="${esc(`#/log?${k ? new URLSearchParams({ [k]: v }) : ''}`)}"`; // #/log? alone: the whole Log, its filters cleared
  const line = (label, sub, v, max, go, cls = '') => { const tag = go ? 'a' : 'div', w = max > 0 && v > 0 ? Math.max(1, Math.round(v / max * 1000) / 10) : 0;
    return `<${tag} class="cost-line${cls}"${go ? ` data-cost-log ${go}` : ''}><span class="t">${label}${sub ? ` <span class="sub">${sub}</span>` : ''}</span> <span class="cbar" aria-hidden="true"><i style="width:${w}%"></i></span> <span class="amt">${money(v)}</span></${tag}>`; };
  const yMax = Math.max(...years.map(y => sum(byYear.get(y)))), thisYear = today().slice(0, 4);
  // Every year from this one (or a later dated entry) back to the first, so a year with nothing spent shows as such; a run of them is one row.
  const yearRows = [], gap = (hi, lo) => yearRows.push(`<li>${line(hi === lo ? String(hi) : `${hi}–${lo}`, 'no costs', 0, yMax, '', ' yr none gap')}</li>`), dated = years.filter(y => y !== COST_UNDATED).map(Number);
  for (let y = Math.max(Number(thisYear), ...dated), run = null; dated.length && y >= Math.min(...dated); y--) {
    if (!byYear.has(String(y))) { run ??= y; continue; }
    if (run != null) { gap(run, y + 1); run = null; }
    yearRows.push(`<li>${line(String(y), entries(byYear.get(String(y)).length), sum(byYear.get(String(y))), yMax, `${to()} data-year="${y}"`, ' yr')}</li>`);
  }
  if (byYear.has(COST_UNDATED)) yearRows.push(`<li>${line('<span class="undated">Undated</span>', entries(byYear.get(COST_UNDATED).length), sum(byYear.get(COST_UNDATED)), yMax, `${to()} data-year="${COST_UNDATED}"`, ' yr')}</li>`);
  const areas = [...groupBy(inYr, r => r.area || '')].map(([k, rs]) => ({ k, rs, v: sum(rs) })).sort((p, q) => (p.k === '') - (q.k === '') || q.v - p.v || p.k.localeCompare(q.k));
  const aMax = Math.max(...areas.map(x => x.v));
  const areaRows = areas.map(({ k, rs, v }) => `<li>${k ? line(esc(k), entries(rs.length) + share(v), v, aMax, `${to('area', k)} data-year="${yr}"`) : line('No area', entries(rs.length) + share(v), v, aMax, '', ' none')}</li>`).join('');
  const hosts = [...groupBy(inYr, r => { const a = r.asset && store.assets[r.asset]; return a ? topAsset(a).id : ''; })].map(([id, rs]) => ({ id, rs, v: sum(rs) }))
    .sort((p, q) => (!p.id) - (!q.id) || q.v - p.v || assetName(p.id).localeCompare(assetName(q.id))); // "No asset" last, as "No area" is
  const hMax = Math.max(...hosts.map(x => x.v));
  // A host's fold: each part installed in it straight (with whatever sits in that part, as the Log's asset filter counts it),
  // then the host's own spend, which has no Log filter of its own. Bars on the hosts' scale, so a part reads against the list.
  const hostRow = ({ id, rs, v }) => {
    if (!id) return `<li>${line('No asset', entries(rs.length) + share(v), v, hMax, '', ' none')}</li>`;
    const a = store.assets[id], row = line(esc(a.name), `${esc(assetArea(a))} · ${entries(rs.length)}${share(v)}`, v, hMax, `${to('asset', id)} data-year="${yr}"`);
    const kids = parts(id).filter(c => !isTopAsset(c)).map(c => { const mine = withParts(c.id), krs = rs.filter(r => mine.has(r.asset)); return { c, rs: krs, v: sum(krs) }; }).filter(x => x.rs.length).sort((p, q) => q.v - p.v || p.c.name.localeCompare(q.c.name));
    if (!kids.length) return `<li>${row}</li>`;
    const own = rs.filter(r => r.asset === id), n = kids.length;
    return `<li>${row}<details class="cost-parts" data-keep="cost-parts-${id}"><summary data-keep-focus="cost-parts:${id}" aria-label="${esc(a.name)}: ${n} part${n === 1 ? '' : 's'} with costs"><span class="chev" aria-hidden="true">▸</span>${n} part${n === 1 ? '' : 's'}</summary><ul class="rows cost-rows">${kids.map(k => `<li>${line(esc(k.c.name), entries(k.rs.length), k.v, hMax, `${to('asset', k.c.id)} data-year="${yr}"`)}</li>`).join('')}${own.length ? `<li>${line(`${esc(a.name)} itself`, entries(own.length), sum(own), hMax, '', ' none')}</li>` : ''}</ul></details></li>`;
  };
  const tail = hosts.slice(COST_TOP), period = yr ? costYearLabel(yr) : 'all years';
  const yearSeg = years.length > 1 ? `<div class="toolbar cost-filter"><div class="seg cost-years" role="group" aria-label="Year for the area and asset totals"><span class="seg-l" aria-hidden="true">Year</span>${['', ...years].map(y => `<button type="button" aria-pressed="${yr === y}" data-filter="costs" data-key="year" data-value="${y}" data-keep-focus="costs-year:${y}">${y ? costYearLabel(y) : 'All'}</button>`).join('')}</div></div>` : '';
  const total = sum(costed);
  return `
    ${hd}
    <div class="tiles">
      <div class="tile"><div class="n">${money(total)}</div><div class="l">spent in all</div></div>
      <div class="tile"><div class="n">${money(byYear.has(thisYear) ? sum(byYear.get(thisYear)) : 0)}</div><div class="l">spent in ${thisYear}</div></div>
    </div>
    <section class="card"><header><h2>By year</h2><span class="more amt">${money(total)}</span></header><ul class="rows cost-rows years">${yearRows.join('')}</ul></section>
    ${yearSeg}
    <div class="cost-grid${yearSeg ? '' : ' alone'}">
      <section class="card"><header><h2>By area</h2><span class="more amt">${esc(period)} · ${money(yrTotal)}</span></header><ul class="rows cost-rows">${areaRows}</ul></section>
      <section class="card"><header><h2>By asset</h2><span class="more amt">${esc(period)} · ${money(yrTotal)}</span></header><ul class="rows cost-rows">${hosts.slice(0, COST_TOP).map(hostRow).join('')}</ul>
        ${tail.length ? `<details class="setup-more cost-more" data-keep="cost-all"><summary data-keep-focus="cost-all"><span class="closed">Show all ${hosts.length}</span><span class="opened">Show the top ${COST_TOP}</span></summary><ul class="rows cost-rows">${tail.map(hostRow).join('')}</ul></details>` : ''}</section>
    </div>`;
}
// A costs row opens the Log filtered to it, by its href: its asset (with its parts, as the Log's asset filter counts them) or its
// area, the filter in the hash as the Log keeps it, so Back, a reload and a new tab show the same list. With a year picked, the Log
// then opens at that year's group, once the route change has rendered it and scrolled to the top.
document.addEventListener('click', e => {
  const a = e.target.closest('a[data-cost-log]'); if (!a || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  const { year } = a.dataset;
  if (year) addEventListener('hashchange', () => requestAnimationFrame(() => { const want = costYearLabel(year), h = [...document.querySelectorAll('.log-year > h2, .log-yr > th')].find(x => x.firstChild && x.firstChild.textContent.trim() === want); if (h) h.scrollIntoView({ block: 'start' }); }), { once: true });
});

// After a "Show all ..." button clears a list's filters, the redraw takes the button away. Pressed from the keyboard, focus goes to the
// now-empty search box rather than falling to the page; a tap leaves focus alone, so a phone's keyboard does not open over the list.
const refocusSearch = (e, coll) => { if (!e.detail) { const q = $(`#main input[data-filter="${coll}"][data-key="q"]`); if (q) q.focus(); } };
function toolbar(coll, f, extra = '') { // extra: more filter controls after the area buttons (a page's own seg or select)
  const areas = coll === 'todos' ? [...AREAS, 'Projects'] : AREAS;
  return `<div class="toolbar">
    <input type="search" placeholder="Search" value="${esc(f.q || '')}" data-filter="${coll}" data-key="q">
    <div class="seg">${['', ...areas].map(a => `<button type="button" aria-pressed="${(f.area || '') === a}" data-filter="${coll}" data-key="area" data-value="${a}">${a || 'All'}</button>`).join('')}</div>${extra}
  </div>`;
}

// ----- schedule
// Tasks grouped by their due estimate (dueInfo().eff, by date or by miles): overdue, the next 30 days (counted as Home's "due in
// 30 days" tile counts them: today to 30 days out), later, needs setup (no estimate at all), and last the stopped tasks of things
// that were sold. When narrows to one group (state.filters.schedule.when: '', 'overdue', 'soon', 'setup'); the asset select keeps a
// thing's tasks and its parts'. i: the task's dueInfo.
const whenOf = i => i.sold ? 'sold' : i.eff == null ? 'setup' : i.eff < 0 ? 'overdue' : i.eff <= 30 ? 'soon' : 'later';
const SCHED_GROUPS = [['overdue', 'Overdue', 'Nothing overdue.'], ['soon', 'Next 30 days', 'Nothing due in the next 30 days.'], ['later', 'Later', ''], ['setup', 'Needs setup', 'Every task has a due date.'], ['sold', 'Stopped: sold', '']];
// Group by (state.filters.schedule.group): '' by due estimate, as above, or 'season' by the task's season field: the season we are
// in first, then round the year from it, then the tasks with no season as "Any time". Seasons go by month, northern hemisphere:
// winter Dec–Feb, spring Mar–May, summer Jun–Aug, fall Sep–Nov. The filters apply either way; within a season, soonest due first.
const SEASONS = ['Winter', 'Spring', 'Summer', 'Fall']; // in this order so that the index is Math.floor(((month + 1) % 12) / 3)
const seasonNow = (d = new Date()) => SEASONS[Math.floor(((d.getMonth() + 1) % 12) / 3)];
const seasonOf = s => { const v = String(s.season || '').trim().toLowerCase(); return v === 'autumn' ? 'Fall' : SEASONS.find(x => x.toLowerCase() === v) || ''; }; // as the editor stores it, or as a tool typed it
const seasonMonths = n => { const i = SEASONS.indexOf(n), m = k => new Date(2000, (i * 3 + 11 + k) % 12, 1).toLocaleDateString(undefined, { month: 'short' }); return `${m(0)}–${m(2)}`; };
const seasonEnd = (d = new Date()) => { const m = d.getMonth(); return ymd(new Date(d.getFullYear() + (m === 11 ? 1 : 0), [1, 4, 7, 10][SEASONS.indexOf(seasonNow(d))] + 1, 0)); }; // the last day of the season we are in (Dec's winter ends next Feb)
// A section per season, with its months; one with no tasks still shows (a line saying how to fill it) while nothing narrows the list.
function seasonGroups(rows, whole) {
  const now = seasonNow(), i = SEASONS.indexOf(now);
  const out = [0, 1, 2, 3].map(k => SEASONS[(i + k) % 4]).map(n => [`season ${n.toLowerCase()}${n === now ? ' now' : ''}`, n, rows.filter(s => seasonOf(s) === n), `<span class="months">${seasonMonths(n)}${n === now ? ' · now' : ''}</span>`, `No ${n.toLowerCase()} tasks. Set a task’s Season in its editor to list it here.`]);
  out.push(['season any', 'Any time', rows.filter(s => !seasonOf(s)), '<span class="months">no season set</span>', '']);
  return rows.length ? out.filter(g => g[2].length || (whole && g[4])) : [];
}
// Home's pointer to this season's checklist, when the season has tasks: how many, and how many are still due before it ends (or
// have no date yet). It opens Schedule grouped by season with nothing else narrowing it (the hash's query sets the filters exactly).
function seasonLine() {
  const now = seasonNow(), mine = list('schedule').filter(s => seasonOf(s) === now && !dueInfo(s).sold); if (!mine.length) return ''; // a sold thing's tasks are stopped
  const toEnd = daysUntil(seasonEnd()), left = mine.filter(s => { const e = dueInfo(s).eff; return e == null || e <= toEnd; }).length, n = mine.length;
  return `<a class="season-line" href="#/schedule?group=season"><span class="l">This season</span> <span>${now} · ${seasonMonths(now)}: ${n} task${n === 1 ? '' : 's'}, ${left ? `${left} still to do` : 'none left to do'}</span></a>`;
}
function schedule(id) {
  if (id) return detail('schedule', id);
  const f = state.filters.schedule || {}; const asset = f.asset && store.assets[f.asset] ? f.asset : ''; // a deleted asset filters nothing
  const all = list('schedule'); const info = new Map(all.map(s => [s.id, dueInfo(s)])), when = s => whenOf(info.get(s.id));
  let rows = all.sort((a, b) => (info.get(a.id).eff ?? 1e9) - (info.get(b.id).eff ?? 1e9) || String(a.task).localeCompare(String(b.task)));
  if (f.area) rows = rows.filter(r => r.area === f.area);
  if (asset) { const mine = withParts(asset); rows = rows.filter(r => mine.has(r.asset)); }
  if (f.q) rows = rows.filter(r => `${r.task} ${r.notes || ''} ${assetName(r.asset)}`.toLowerCase().includes(f.q.toLowerCase()));
  if (f.when) rows = rows.filter(r => when(r) === f.when);
  const groups = f.group === 'season' ? seasonGroups(rows, !(f.q || f.area || asset || f.when)) : SCHED_GROUPS.map(([k, label]) => [k, label, rows.filter(s => when(s) === k)]).filter(g => g[2].length);
  // the things that have tasks (on themselves or a part), in the chosen area; the chosen one stays listed whatever the area
  const owners = list('assets').filter(a => a.id === asset || ((!f.area || a.area === f.area) && all.some(s => s.asset && isInside(store.assets[s.asset], a.id)))).sort(by('name'));
  const extra = `<div class="toolbar-more"><div class="seg" role="group" aria-label="When">${[['', 'All'], ['overdue', 'Overdue'], ['soon', 'Soon'], ['setup', 'Needs setup']].map(([v, l]) => `<button type="button" aria-pressed="${(f.when || '') === v}" data-filter="schedule" data-key="when" data-value="${v}">${l}</button>`).join('')}</div>
    <select data-filter="schedule" data-key="asset" aria-label="Asset"><option value="">All assets</option>${owners.map(a => `<option value="${a.id}" ${a.id === asset ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select>
    <div class="seg group-by" role="group" aria-label="Group by"><span class="seg-l" aria-hidden="true">Group by</span>${[['', 'Due date'], ['season', 'Season']].map(([v, l]) => `<button type="button" aria-pressed="${(f.group === 'season' ? 'season' : '') === v}" data-filter="schedule" data-key="group" data-value="${v}" data-keep-focus="sched-group:${v}">${l}</button>`).join('')}</div></div>`;
  const narrowed = f.q || f.area || asset; const none = !all.length ? 'No scheduled tasks yet.' : (!narrowed && (SCHED_GROUPS.find(g => g[0] === f.when) || [])[2]) || 'No tasks match.';
  return `
    ${head('Schedule', { eyebrow: `recurring upkeep · ${rows.length === all.length ? '' : `${rows.length} of `}${all.length} task${all.length === 1 ? '' : 's'}`, actions: (all.length || list('todos').some(t => t.status !== 'done' && parseDate(t.due)) ? btn('Add to calendar (.ics)', 'sched-ics', 'title="Download a calendar file with every due date and a reminder for each, the day before when there is still time"') : '') + btn('+ Scheduled task', 'new', 'data-coll="schedule"', 'btn primary small') })}
    ${toolbar('schedule', f, extra)}
    ${groups.length ? groups.map(([k, label, g, note = '', empty = '']) => `<section class="section sched-group ${k}"><h2>${label} <span class="n">${g.length}</span>${note && ` ${note}`}</h2>
      ${g.length ? `<div class="card"><ul class="rows wrap">${g.map(s => schedRow(s, asset)).join('')}</ul></div>` : `<p class="season-empty">${empty}</p>`}</section>`).join('')
    : `<div class="card"><div class="empty">${none}${all.length && (narrowed || f.when) ? `<div class="row" style="margin-top:10px">${btn('Show all tasks', 'sched-clear')}</div>` : ''}</div></div>`}`;
}
// A schedule row as on Home (status first on the sub line, so a phone squeezes the details, not the title), with the interval bar
// the car page shows and, for a task with a date, the skip/snooze menu beside Done. shown: the asset the list is filtered to, not
// repeated on every row (a part's name still is).
function schedRow(s, shown = '') {
  const [lbl, cls] = dueText(s); const mi = finiteOf(s.lastMiles) != null ? `${miles(s.lastMiles)} mi` : '';
  const last = s.lastDone ? `last ${fmtDate(s.lastDone)}${mi ? ` at ${mi}` : ''}` : mi ? `last at ${mi}` : '';
  return `<li><a class="t" href="#/schedule/${s.id}">${esc(s.task)}<span class="sub"><span class="${cls}">${esc(lbl)}</span>${[shown && s.asset === shown ? '' : assetName(s.asset) || s.area || '', intervalText(s), last].filter(Boolean).map(x => ` · ${esc(x)}`).join('')}</span>${intervalBar(s, cls)}</a>${laterMenu(s)}${doneBtn(s)}</li>`;
}
// Skip and snooze move a task's date without logging anything. Skip: one interval on from the date it has. Snooze: a week or a
// month on from that date, or from today when the date is already past, so a snoozed task is not still overdue. A snooze that lands
// on the skip's date (a monthly or weekly task) is left out, so the menu never offers the same date twice.
function laterOpts(s) {
  const from = daysUntil(s.nextDue) < 0 ? today() : s.nextDue, every = Number(s.every);
  const skip = every > 0 && s.unit !== 'miles' ? addInterval(s.nextDue, every, s.unit || 'months') : '';
  return [skip && ['skip', 'Skip this one', skip], ['week', 'Snooze 1 week', addDays(from, 7)], ['month', 'Snooze 1 month', nextMonth(from)]].filter(o => o && (o[0] === 'skip' || o[2] !== skip));
}
// A month on, kept inside the next month (addInterval clamps): Jan 31 snoozes to Feb 28
const nextMonth = s => addInterval(s, 1, 'months');
const laterMenu = s => !parseDate(s.nextDue) || dueInfo(s).sold ? '' : `<details class="row-menu" data-id="${s.id}" data-keep-here="later:${s.id}"><summary class="btn small ghost" title="Skip or snooze" aria-label="Skip or snooze: ${esc(s.task)}" data-keep-focus="later:${s.id}">⋯</summary><div class="menu">
  ${laterOpts(s).map(([k, l, to]) => `<button type="button" data-action="sched-later" data-id="${s.id}" data-by="${k}" data-keep-focus="later:${s.id}:${k}">${l}<span class="m">${fmtDate(to)}</span></button>`).join('')}${dueInfo(s).everyMiles ? '<p>Moves the date only; the mileage still counts.</p>' : ''}</div></details>`;
document.addEventListener('click', e => {
  for (const d of document.querySelectorAll('details.row-menu[open]')) if (!d.contains(e.target)) d.open = false; // a click elsewhere shuts it
  const el = e.target.closest('[data-action]'); if (!el) return;
  if (el.dataset.action === 'sched-clear') { state.filters.schedule = { group: (state.filters.schedule || {}).group }; render(); refocusSearch(e, 'schedule'); return; } // keeps the grouping, as Assets' does
  if (el.dataset.action !== 'sched-later') return;
  const s = store.schedule[el.dataset.id]; const o = s && laterOpts(s).find(x => x[0] === el.dataset.by); if (!o) return;
  const was = s.nextDue, id = s.id, task = s.task, d = el.closest('details'); d.open = false;
  if (!e.detail) d.querySelector('summary').focus(); // chosen by keyboard: back on the row's ⋯, which data-keep-focus carries through this redraw and the snapshot's
  save('schedule', { ...s, nextDue: o[2] }); // redraws at once; a failed write replaces this toast with its own
  toast(o[0] === 'skip' ? `Skipped “${task}”: next due ${fmtDate(o[2])}` : `Snoozed “${task}” to ${fmtDate(o[2])}`, { action: { label: 'Undo', run: () => {
    const cur = store.schedule[id]; if (!cur) { toast(`“${task}” was deleted, so there is nothing to undo`); return; }
    if (cur.nextDue !== o[2]) { toast(`“${task}” has changed since, so it was left as it is`); return; } // done or edited meanwhile: keep that
    save('schedule', { ...cur, nextDue: was }); toast(`“${task}” is due ${fmtDate(was)} again`); } } });
});
// One menu open at a time; it opens upward when there is no room below, and slides right rather than off a narrow screen's left
// edge. Esc shuts it and puts focus back on its button. A redraw that reopens it places it at once (restoreState), not a frame late.
function placeMenu(d) {
  const m = d.querySelector('.menu'); d.classList.remove('up'); m.style.right = '';
  if (m.getBoundingClientRect().bottom > innerHeight - 8 - bottomCover()) d.classList.add('up'); // a phone's tab bar and + count as the window's foot
  const left = m.getBoundingClientRect().left; if (left < 8) m.style.right = `${Math.floor(left - 8)}px`;
}
document.addEventListener('toggle', e => {
  const d = e.target; if (!d.matches || !d.matches('details.row-menu') || !d.open) return;
  for (const o of document.querySelectorAll('details.row-menu[open]')) if (o !== d) o.open = false;
  placeMenu(d);
}, true);
document.addEventListener('keydown', e => { if (e.key !== 'Escape') return; const d = e.target.closest && e.target.closest('details.row-menu[open]'); if (d) { e.preventDefault(); d.open = false; d.querySelector('summary').focus(); } });

// Add to calendar: an iCalendar file (RFC 5545) with an all-day event for each task that has a due estimate and each open to-do with
// a due date, each with a reminder (icsAlarm). A task due by miles goes on the day the car's pace projects (dueInfo), marked "est.";
// anything already overdue goes on today, with its reminder still ahead of the export. UIDs are the items' ids and SEQUENCE grows with
// the export time, so importing a newer file moves the same events rather than adding copies. A snapshot: download it again to refresh.
const icsText = s => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n?|\n/g, '\\n');
const icsBytes = s => new TextEncoder().encode(s).length;
const icsFold = line => { const out = []; let cur = '', n = 0; for (const ch of line.match(/\\.|[\s\S]/gu) || []) { const b = icsBytes(ch); if (n + b > (out.length ? 74 : 75)) { out.push(cur); cur = ''; n = 0; } cur += ch; n += b; } out.push(cur); return out.join('\r\n '); }; // 75 octets a line, a continuation's leading space included; never inside a character or an escape such as \,
const icsDay = s => ymd(parseDate(s)).replace(/-/g, ''); // a day as a DATE value
const longDate = s => { const d = parseDate(s); return d ? dfmt('mdy', MDY).format(d) : ''; }; // with the year: a calendar outlives this one
// When an all-day event's reminder fires, as a TRIGGER from the day's midnight: 9:00 the day before; once that has passed at the export,
// 9:00 on the day; on today after 9:00, the next quarter hour at least 5 minutes off. Calendars skip a reminder whose time has passed.
const icsAlarm = (day, now) => { const min = Math.round((now - parseDate(day)) / 60000), m = min < -900 ? -900 : min < 540 ? 540 : Math.min(1439, Math.ceil((min + 5) / 15) * 15); return m < 0 ? `-PT${-m / 60}H` : `PT${Math.floor(m / 60)}H${m % 60 ? `${m % 60}M` : ''}`; };
function icsFile() {
  const now = new Date(), stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, ''), seq = Math.floor(now / 60000), t0 = today(), base = location.origin + location.pathname;
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Home Base//Schedule//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Home Base', `X-WR-CALDESC:${icsText('Upkeep and to-dos from Home Base')}`];
  const event = (id, day, summary, desc, url) => lines.push('BEGIN:VEVENT', `UID:${id}@homebase`, `DTSTAMP:${stamp}`, `SEQUENCE:${seq}`, `DTSTART;VALUE=DATE:${icsDay(day)}`, `DTEND;VALUE=DATE:${icsDay(addDays(day, 1))}`,
    `SUMMARY:${icsText(summary)}`, `DESCRIPTION:${icsText([...desc, `Open in Home Base: ${url}`].filter(Boolean).join('\n'))}`, `URL:${url}`, 'TRANSP:TRANSPARENT',
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(summary)}`, `TRIGGER:${icsAlarm(day, now)}`, 'END:VALARM', 'END:VEVENT');
  const note = s => { const t = [...plainText(s)]; return t.length > 400 ? t.slice(0, 399).join('') + '…' : t.join(''); }; // cut by characters, never inside an emoji
  let nTasks = 0, nTodos = 0;
  for (const s of list('schedule').sort(by('task'))) {
    const i = dueInfo(s); if (!Number.isFinite(i.eff)) continue; // needs setup (no date to give), or a mileage that is not a number
    // By miles, "over" is known only when the last reading is past the interval; when miles were left then but the pace says the day
    // has come, the task goes on today as "about now", still an estimate (the Schedule row says "due about now (est.)").
    const est = i.basis === 'miles', over = i.eff < 0, milesOver = est && i.milesLeft < 0, day = over ? t0 : est ? addDays(t0, i.eff) : s.nextDue, where = assetName(s.asset) || s.area || '';
    const iv = intervalText(s), mi = finiteOf(s.lastMiles) != null ? ` at ${miles(s.lastMiles)} mi` : '', last = s.lastDone ? `Last done ${longDate(s.lastDone)}${mi}` : mi ? `Last done${mi}` : '';
    const reading = est ? `the last odometer reading (${miles(i.odo.miles)} mi on ${longDate(i.odo.on)})` : '', pace = est ? `the car’s pace (about ${miles(Math.round(i.odo.perDay))} mi a day${i.odo.estimated ? ', a guess until there are more readings' : ''})` : '';
    const when = milesOver ? `${miles(-i.milesLeft)} mi over by ${reading}: overdue, so it is on today.`
      : est ? `About ${miles(i.milesLeft)} mi were left at ${reading}. ${over ? `By ${pace} it is due about now, so it is on today. ` : ''}The date is an estimate from ${over ? 'that pace' : pace}.`
      : over ? `Was due ${longDate(s.nextDue)}: overdue, so it is on today.` : '';
    event(s.id, day, `${milesOver || (over && !est) ? 'Overdue: ' : over ? 'Due about now: ' : ''}${s.task}${where ? ` · ${where}` : ''}${est && !milesOver ? ' (est.)' : ''}`, [when, iv === 'no interval' ? '' : `${iv[0].toUpperCase()}${iv.slice(1)}.`, last, note(s.notes)], `${base}#/schedule/${s.id}`); nTasks++;
  }
  for (const t of list('todos').filter(t => t.status !== 'done' && parseDate(t.due)).sort(by('due'))) {
    const over = daysUntil(t.due) < 0, where = assetName(t.asset) || t.area || '';
    event(t.id, over ? t0 : t.due, `${over ? 'Overdue to-do' : 'To-do'}: ${t.name}${where ? ` · ${where}` : ''}`, [over ? `Was due ${longDate(t.due)}: overdue, so it is on today.` : '', [t.priority && `Priority: ${t.priority}`, t.status && t.status !== 'open' && `Status: ${t.status}`].filter(Boolean).join(' · '), note(t.notes)], `${base}#/todos/${t.id}`); nTodos++;
  }
  lines.push('END:VCALENDAR');
  return { text: lines.map(icsFold).join('\r\n') + '\r\n', nTasks, nTodos };
}
document.addEventListener('click', e => {
  if (!e.target.closest('[data-action="sched-ics"]')) return;
  const { text, nTasks, nTodos } = icsFile(), plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (!nTasks && !nTodos) { toast('Nothing has a due date yet, so there is nothing to put in a calendar'); return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' })); a.download = 'home-base.ics'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast(`Saved home-base.ics: ${plural(nTasks, 'task')}${nTodos ? ` and ${plural(nTodos, 'to-do')}` : ''}. Open it to add them to your calendar; a newer file updates the same events.`);
});

// ----- todos
function todos(id) {
  if (id) return detail('todos', id);
  const f = state.filters.todos || {};
  const all = list('todos'), allOpen = all.filter(t => t.status !== 'done').length; let rows = all;
  if (f.area) rows = rows.filter(r => r.area === f.area);
  if (f.q) rows = rows.filter(r => `${r.name} ${r.notes || ''} ${assetName(r.asset) || r.area || ''}`.toLowerCase().includes(f.q.toLowerCase())); // what its row shows: the thing it is for, or its area
  const open = rows.filter(t => t.status !== 'done').sort(todoOrder);
  // Done: the day each was done first (or with none, the day it was last saved), so a later edit does not bring an old one to the top.
  // The latest 25 show; the rest fold under "N older", still on the page (Prev and Next on a to-do step through them too).
  const doneKey = t => parseDate(t.doneOn) ? t.doneOn : t.updated ? ymd(new Date(t.updated)) : '';
  const allDone = rows.filter(t => t.status === 'done').sort((a, b) => doneKey(b).localeCompare(doneKey(a)) || (b.updated || 0) - (a.updated || 0)), done = allDone.slice(0, 25);
  return `
    ${head('To-dos', { eyebrow: `${open.length === allOpen ? '' : `${open.length} of `}${allOpen} open`, actions: btn('+ To-do', 'new', 'data-coll="todos"', 'btn primary small') })}
    ${toolbar('todos', f)}
    <div class="card">${open.length ? `<ul class="rows">${open.map(todoRow).join('')}</ul>` : allOpen && (f.q || f.area) ? `<div class="empty">No open to-dos match.<div class="row" style="margin-top:10px">${btn('Show all to-dos', 'todos-clear')}</div></div>` : `<div class="empty">Nothing open.</div>`}</div>
    ${done.length ? `<div class="section todo-done"><h2>Done <span class="n">${allDone.length}</span></h2><div class="card"><ul class="rows">${done.map(todoRow).join('')}</ul>${allDone.length > done.length ? `<details class="setup-more" data-keep="todos-done"><summary>${allDone.length - done.length} older</summary><ul class="rows">${allDone.slice(done.length).map(todoRow).join('')}</ul></details>` : ''}</div></div>` : ''}`;
}
document.addEventListener('click', e => { if (e.target.closest('[data-action="todos-clear"]')) { state.filters.todos = {}; render(); refocusSearch(e, 'todos'); } }); // area and search, all a to-do filter has

// ----- spices
// A jar is replaced by the date printed on it, or with none printed, the day it was bought plus its category's shelf life
// (SPICE_LIFE). Its state is worked out from today each time it is shown: out (none in the house), expired, soon (within SPICE_SOON
// days), good, or undated (nothing to go by). low: running low, whatever the date says. To buy goes by stock alone: running low
// or out. An expired jar that is still full is not on it; the Expired group and filter show those.
const SPICE_SOON = 60;
function spiceState(s) {
  const b = parseDate(s.bought), y = SPICE_LIFE[s.category];
  const by = parseDate(s.bestBy) ? s.bestBy : b && y ? ymd(new Date(b.getFullYear() + y, b.getMonth(), b.getDate())) : '', days = daysUntil(by);
  return { by, days, printed: !!parseDate(s.bestBy), low: s.stock === 'low', k: s.stock === 'out' ? 'out' : days == null ? 'undated' : days < 0 ? 'expired' : days <= SPICE_SOON ? 'soon' : 'good' };
}
const spiceBuy = st => st.k === 'out' || st.low;
function spiceLabel(s) { // [text, class], as dueLabel gives them
  const st = spiceState(s), on = longDate(st.by), word = st.printed ? 'best by' : 'replace by';
  return st.k === 'out' ? ['out', 'm'] : st.k === 'undated' ? ['no date', 'm need'] : st.k === 'expired' ? [`expired ${on}`, 'm over'] : st.k === 'soon' ? [`${word} ${on}, ${st.days ? `in ${st.days}d` : 'today'}`, 'm due'] : [`${word} ${on}`, 'm'];
}
// class: the Schedule's group colours, which mean the same here
const SPICE_GROUPS = [['expired', 'Expired', 'overdue'], ['soon', 'Expiring soon', 'soon'], ['good', 'Good', ''], ['undated', 'No date', 'setup'], ['out', 'Out', '']];
function spiceRow(s) {
  const [lbl, cls] = spiceLabel(s);
  return `<li><a class="t" href="#/spices/${s.id}">${esc(s.name)}<span class="sub"><span class="${cls}">${esc(lbl)}</span>${[s.category, s.where].filter(Boolean).map(x => ` · ${esc(x)}`).join('')}</span></a>${spiceBtns(s)}</li>`;
}
// A jar's two quick actions, on its row and its page. Low: one tap puts it on the To buy list, or takes it off (not shown for a jar
// that is out: there is none to run low). Replaced: a new jar came home, so the editor opens with it in stock, bought today and
// the old best-by date cleared, waiting for the new one (left empty, the date comes from the category's shelf life).
const spiceBtns = s => `${s.stock === 'out' ? '' : `<button class="btn small" type="button" data-action="spice-low" data-id="${s.id}" data-keep-focus="spice-low:${s.id}" aria-pressed="${s.stock === 'low'}" aria-label="Running low: ${esc(s.name)}" title="${s.stock === 'low' ? 'Running low: on the To buy list. Click to take it off.' : 'Mark as running low'}">Low</button>`}${btn('Replaced…', 'spice-replaced', `data-id="${s.id}" aria-label="Replaced: ${esc(s.name)}" title="A new jar: back in stock, bought today, with a new best-by date"`)}`;
async function spiceLow(id) {
  const s = store.spices[id]; if (!s) return; const low = s.stock !== 'low', n = s.name || 'spice';
  const saved = await save('spices', { ...s, stock: low ? 'low' : 'have' });
  toast(low ? `“${n}” is running low: on the To buy list` : `“${n}” is no longer running low`, { action: { label: 'Undo', run: () => { const cur = store.spices[id]; if (cur && cur.updated === saved.updated) restore('spices', s); else toast(`“${n}” has changed since, so it was left as it is`); } } });
}
function spiceReplaced(id) {
  const s = store.spices[id]; if (!s) return;
  openEditor('spices', { ...s, stock: 'have', bought: today(), bestBy: null });
  $('#editor-title').textContent = `Replaced: ${s.name || 'spice'}`; $('#editor')._after = () => toast(`“${s.name || 'Spice'}” replaced`);
  const b = $('#f-bestBy'); if (b) b.focus();
}
// Grouped by state, the longest expired first. Filters (state.filters.spices): q searches name, category, place and notes; show
// narrows to one state, or to 'buy': the shopping list.
function spices(id) {
  if (id) return detail('spices', id);
  const f = state.filters.spices || {}, all = list('spices'), st = new Map(all.map(s => [s.id, spiceState(s)]));
  let rows = all.slice().sort((a, b) => String(st.get(a.id).by || '9999').localeCompare(String(st.get(b.id).by || '9999')) || String(a.name || '').localeCompare(String(b.name || '')));
  if (f.q) { const q = fnorm(f.q); rows = rows.filter(s => fnorm(`${s.name} ${s.category || ''} ${s.where || ''} ${s.notes || ''}`).includes(q)); }
  if (f.show === 'buy') rows = rows.filter(s => spiceBuy(st.get(s.id))); else if (f.show) rows = rows.filter(s => st.get(s.id).k === f.show);
  const groups = SPICE_GROUPS.map(([k, label, cls]) => [k, label, cls, rows.filter(s => st.get(s.id).k === k)]).filter(g => g[3].length);
  const have = all.filter(s => st.get(s.id).k !== 'out').length, buy = all.filter(s => spiceBuy(st.get(s.id))).length;
  return `
    ${head('Spices', { eyebrow: `${have} on hand · ${buy} to buy`, actions: btn('+ Spice', 'new', 'data-coll="spices"', 'btn primary small') })}
    <div class="toolbar"><input type="search" placeholder="Search spices" value="${esc(f.q || '')}" data-filter="spices" data-key="q">
      <div class="seg" role="group" aria-label="Show">${[['', 'All'], ['buy', 'To buy'], ['expired', 'Expired'], ['soon', 'Expiring soon'], ['good', 'Good']].map(([v, l]) => `<button type="button" aria-pressed="${(f.show || '') === v}" data-filter="spices" data-key="show" data-value="${v}">${l}</button>`).join('')}</div></div>
    ${groups.length ? groups.map(([k, label, cls, g]) => `<section class="section sched-group ${cls}"><h2>${label} <span class="n">${g.length}</span></h2><div class="card"><ul class="rows wrap spice-rows">${g.map(spiceRow).join('')}</ul></div></section>`).join('')
    : `<div class="card"><div class="empty">${all.length ? 'No spices match.' : 'No spices yet. Add a jar with its best-by date and it is flagged when it needs replacing.'}</div></div>`}`;
}

// ----- the Game Shelf
// One record per game (SCHEMA.games). Platforms and services are lists; a record typed by hand may hold one string, which counts
// as a list (comma separated). Two spellings of a value share a key, case, spaces and punctuation aside ("ps5 disc" is "PS5 disc"),
// so the filters and groups list each one once.
const gameList = (g, k) => (Array.isArray(g[k]) ? g[k] : typeof g[k] === 'string' ? g[k].split(',') : []).map(x => String(x ?? '').trim()).filter(Boolean);
const tagKey = s => fnorm(s).replace(/[^a-z0-9]/g, '');
// Other names for the known values, by key, as the connector takes them too (GAME_ALIASES in tools/lib.mjs and remote/src/lib.ts)
const GAME_ALIASES = {
  platforms: { windows: 'PC', ps5: 'PlayStation 5', ps5pro: 'PlayStation 5', playstation5pro: 'PlayStation 5', ps4: 'PlayStation 4', ps4pro: 'PlayStation 4', xboxseriesx: 'Xbox Series X|S', xboxseriess: 'Xbox Series X|S', xboxseries: 'Xbox Series X|S', xsx: 'Xbox Series X|S', xb1: 'Xbox One', switch: 'Nintendo Switch', switch1: 'Nintendo Switch', switch2: 'Nintendo Switch 2', macos: 'Mac', osx: 'Mac', iphone: 'iOS', ipad: 'iOS' },
  services: { epic: 'Epic Games Store', epicgames: 'Epic Games Store', egs: 'Epic Games Store', gogcom: 'GOG', msstore: 'Microsoft Store', windowsstore: 'Microsoft Store', origin: 'EA app', ea: 'EA app', eaplay: 'EA app', uplay: 'Ubisoft Connect', ubisoft: 'Ubisoft Connect', bnet: 'Battle.net', blizzard: 'Battle.net', itch: 'itch.io', psn: 'PlayStation Store', psstore: 'PlayStation Store', playstationnetwork: 'PlayStation Store', ps5physical: 'PS5 disc', physicalps5: 'PS5 disc', physicalps5game: 'PS5 disc', ps5disk: 'PS5 disc', ps5bluray: 'PS5 disc', ps4physical: 'PS4 disc', physicalps4: 'PS4 disc', physicalps4game: 'PS4 disc', ps4disk: 'PS4 disc', xboxdisk: 'Xbox disc', physicalxbox: 'Xbox disc', eshop: 'Nintendo eShop', switchcart: 'Switch cartridge', physicalswitch: 'Switch cartridge', physicalswitchgame: 'Switch cartridge' }
};
const gameKnown = k => k === 'platforms' ? GAME_PLATFORMS : GAME_SERVICES;
// One value as the shelf keeps it: the known spelling where it is one (or another name for one), else as typed.
const gameValue = (k, v) => { const t = String(v ?? '').trim(), key = tagKey(t); return gameKnown(k).find(x => tagKey(x) === key) || GAME_ALIASES[k][key] || t; };
// The values a list field offers: the known set in its order, then the others games use (and extra), A to Z, each once.
function gameValues(k, extra = []) {
  const seen = new Set(gameKnown(k).map(tagKey)), more = [];
  for (const v of [...list('games').flatMap(g => gameList(g, k)), ...extra]) { const c = gameValue(k, v), key = tagKey(c); if (key && !seen.has(key)) { seen.add(key); more.push(c); } }
  return [...gameKnown(k), ...more.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))];
}
// What a list field saves: each value once, in the shelf's spelling (gameValues), in the order given; [] for none.
function gameTags(k, vals) {
  const opts = gameValues(k), seen = new Set(), out = [];
  for (const v of vals) { const c = gameValue(k, v), key = tagKey(c); if (!key || seen.has(key)) continue; seen.add(key); out.push(opts.find(o => tagKey(o) === key) || c); }
  return out;
}
const hasTag = (g, k, v) => { const key = tagKey(gameValue(k, v)); return gameList(g, k).some(x => tagKey(gameValue(k, x)) === key); };
// A score as stored, or null: a game Metacritic has not scored has none, never a 0. Metascore 0 to 100, user score 0 to 10.
const gameScore = (kind, v) => { if (v == null || v === '') return null; const n = Number(v), top = kind === 'meta' ? 100 : 10; return Number.isFinite(n) && n >= 0 && n <= top ? n : null; };
// Metacritic's colours: favourable from 75 (7.5), mixed from 50 (5.0), the rest unfavourable. A row with no score keeps an empty
// slot, so the column stays lined up. page: on the game's own page, where the label beside it already says which score it is.
function scoreBadge(kind, v, page = false) {
  const n = gameScore(kind, v), what = kind === 'meta' ? 'Metascore' : 'User score';
  if (n == null) return page ? '' : `<span class="score ${kind} none" title="No ${what.toLowerCase()}"></span>`;
  const top = kind === 'meta' ? 100 : 10, cls = n >= top * 0.75 ? 'good' : n >= top * 0.5 ? 'mixed' : 'bad', txt = kind === 'meta' ? String(Math.round(n)) : n.toFixed(1);
  return `<span class="score ${kind} ${cls}" title="${what} ${txt}">${page ? '' : `<span class="vh">${what} </span>`}${txt}</span>`;
}
// Released, as typed (2025-03-14, 2025-03 or 2025) shown as Mar 14, 2025, Mar 2025 or 2025; anything else as it is.
const RELEASED_RE = new RegExp(`^(?:${GAME_RELEASED})$`);
function releaseText(s) {
  const t = String(s ?? '').trim(); if (!RELEASED_RE.test(t)) return t;
  const [y, m, d] = t.split('-').map(Number), dt = new Date(y, (m || 1) - 1, d || 1); dt.setFullYear(y); // a year under 100 stays itself
  return d ? dfmt('mdy', MDY).format(dt) : m ? dfmt('my', { month: 'short', year: 'numeric' }).format(dt) : String(y);
}
const releaseKey = s => { const t = String(s ?? '').trim(); return RELEASED_RE.test(t) ? `${t}-00-00`.slice(0, 10) : ''; }; // 2025 sorts as the start of 2025
const gameTitleKey = t => fnorm(t).replace(/^(the|a|an)\s+/, ''); // The Witcher files under W
// A web address from the data, or '' (a javascript: or other address must not become a link: the MCP tools and other members write these)
const webHref = v => /^https?:\/\//i.test(String(v || '')) ? String(v) : '';
const webLink = v => /^https?:\/\//i.test(String(v)) ? `<a href="${esc(v)}" target="_blank" rel="noopener">${esc(String(v).replace(/^https?:\/\/(www\.)?/i, ''))}</a>` : esc(v);
// k: the list the rows are grouped by, which the line under the title leaves out (its heading says it)
function gameRow(g, k) {
  const sub = [releaseText(g.released), k !== 'services' ? gameList(g, 'services').join(', ') : '', k !== 'platforms' ? gameList(g, 'platforms').join(', ') : ''].filter(Boolean);
  return `<li><a class="t" href="#/games/${g.id}">${esc(g.title)}${sub.length ? `<span class="sub">${sub.map(esc).join(' · ')}</span>` : ''}</a>${k !== 'status' ? chip(g.status) : ''}<span class="scores">${scoreBadge('meta', g.metascore)}${scoreBadge('user', g.userScore)}</span></li>`;
}
const GAME_SORTS = [['', 'Title'], ['released', 'Released'], ['meta', 'Metascore'], ['user', 'User score']];
const GAME_GROUPS = [['', 'Platform'], ['service', 'Service'], ['status', 'Status'], ['none', 'None']];
// The shelf. Filters (state.filters.games): q searches title, release, status, platforms, services and notes (every word); status,
// platform and service narrow; sort is title (A to Z, a leading The aside), released (newest first) or a score (highest first),
// with what has none last; group is platform (the default), service, status or none. A game on two platforms is under each.
function games(id) {
  if (id) return detail('games', id);
  const f = state.filters.games || {}, all = list('games'), words = fnorm(f.q).split(/\s+/).filter(Boolean);
  const rows = all.filter(g => (!words.length || (h => words.every(w => h.includes(w)))(fnorm([g.title, g.released, releaseText(g.released), g.status, ...gameList(g, 'platforms'), ...gameList(g, 'services'), g.notes].join(' '))))
    && (!f.status || g.status === f.status) && (!f.platform || hasTag(g, 'platforms', f.platform)) && (!f.service || hasTag(g, 'services', f.service)));
  const byTitle = (a, b) => gameTitleKey(a.title).localeCompare(gameTitleKey(b.title), undefined, { numeric: true }) || String(a.title).localeCompare(String(b.title));
  const score = k => g => gameScore(k, k === 'meta' ? g.metascore : g.userScore) ?? -1;
  rows.sort(f.sort === 'released' ? (a, b) => releaseKey(b.released).localeCompare(releaseKey(a.released)) || byTitle(a, b) : f.sort === 'meta' || f.sort === 'user' ? (a, b) => score(f.sort)(b) - score(f.sort)(a) || byTitle(a, b) : byTitle);
  const grp = ['service', 'status', 'none'].includes(f.group) ? f.group : '', lk = grp === 'service' ? 'services' : grp === '' ? 'platforms' : grp;
  let groups;
  if (grp === 'none') groups = [['All games', rows]];
  else if (grp === 'status') groups = [...[...new Set([...GAME_STATUS, ...rows.map(g => g.status).filter(Boolean)])].map(v => [v, rows.filter(g => g.status === v)]), ['No status', rows.filter(g => !g.status)]];
  else { const pick = grp === 'service' ? f.service : f.platform; groups = [...(pick ? [gameValue(lk, pick)] : gameValues(lk)).map(v => [v, rows.filter(g => hasTag(g, lk, v))]), ...(pick ? [] : [[grp === 'service' ? 'No service' : 'No platform', rows.filter(g => !gameList(g, lk).length)]])]; } // filtered to one: only its group, not the others those games are also on
  groups = groups.filter(g => g[1].length);
  // the platforms and services games are on, each with how many; the one picked stays listed whatever the count
  const pickList = (k, key, label) => {
    const cur = f[key] || '', n = v => all.filter(g => hasTag(g, k, v)).length, vals = gameValues(k, cur ? [cur] : []).filter(v => n(v) || (cur && tagKey(v) === tagKey(gameValue(k, cur))));
    return `<select data-filter="games" data-key="${key}" aria-label="${label}"><option value="">All ${label.toLowerCase()}</option>${vals.map(v => `<option value="${esc(v)}" ${cur && tagKey(v) === tagKey(gameValue(k, cur)) ? 'selected' : ''}>${esc(v)} (${n(v)})</option>`).join('')}</select>`;
  };
  const seg = (key, label, opts, cls = '') => `<div class="seg${cls}" role="group" aria-label="${label}"><span class="seg-l" aria-hidden="true">${label}</span>${opts.map(([v, l]) => `<button type="button" aria-pressed="${(f[key] || '') === v}" data-filter="games" data-key="${key}" data-value="${v}" data-keep-focus="games-${key}:${v}">${l}</button>`).join('')}</div>`;
  const cols = rows.some(g => gameScore('meta', g.metascore) != null || gameScore('user', g.userScore) != null) ? '<span class="score-cols" aria-hidden="true"><span>Meta</span><span>User</span></span>' : ''; // headings over the score columns
  const playing = all.filter(g => g.status === 'Playing').length, narrowed = words.length || f.status || f.platform || f.service;
  const preset = `data-coll="games"${f.platform ? ` data-game-platform="${esc(gameValue('platforms', f.platform))}"` : ''}${f.service ? ` data-game-service="${esc(gameValue('services', f.service))}"` : ''}${f.status ? ` data-game-status="${esc(f.status)}"` : ''}`; // a game added while filtered starts on that platform, service or status
  return `
    ${head('Game Shelf', { eyebrow: `${rows.length === all.length ? '' : `${rows.length} of `}${all.length} game${all.length === 1 ? '' : 's'}${playing ? ` · ${playing} playing` : ''}`, actions: btn('+ Game', 'new', preset, 'btn primary small') })}
    <div class="toolbar"><input type="search" placeholder="Search games" value="${esc(f.q || '')}" data-filter="games" data-key="q">
      <div class="seg" role="group" aria-label="Status">${[['', 'All'], ...GAME_STATUS.map(s => [s, s])].map(([v, l]) => `<button type="button" aria-pressed="${(f.status || '') === v}" data-filter="games" data-key="status" data-value="${v}">${l}</button>`).join('')}</div>
      ${all.length ? `<div class="toolbar-more">${pickList('platforms', 'platform', 'Platforms')}${pickList('services', 'service', 'Services')}${seg('sort', 'Sort', GAME_SORTS)}${seg('group', 'Group by', GAME_GROUPS, ' group-by')}</div>` : ''}</div>
    ${groups.length ? groups.map(([label, g]) => `<section class="section sched-group game-group"><h2>${esc(label)} <span class="n">${g.length}</span>${cols}</h2><div class="card"><ul class="rows wrap game-rows">${g.map(x => gameRow(x, lk)).join('')}</ul></div></section>`).join('')
    : `<div class="card"><div class="empty">${all.length ? 'No games match.' : 'No games yet. Add one with + Game: where you own it, what it plays on, when it came out and its Metacritic scores.'}${all.length && narrowed ? `<div class="row" style="margin-top:10px">${btn('Show all games', 'games-clear')}</div>` : ''}</div></div>`}`;
}
// Show all games: the filters go, the sort and grouping stay
document.addEventListener('click', e => { if (!e.target.closest('[data-action="games-clear"]')) return; const f = state.filters.games || {}; state.filters.games = { sort: f.sort, group: f.group }; render(); refocusSearch(e, 'games'); });
// A list field in the editor (a game's platforms, its services): a tick for each value the shelf knows (gameValues) and any this
// record holds, and a box for others, comma separated. Saved as a list (gameTags), or nothing when none is ticked or typed.
function tagsBox(id, f, v) {
  const mine = gameList({ v }, 'v'), have = new Set(mine.map(x => tagKey(gameValue(f.k, x))));
  return `<div class="tags" role="group" aria-labelledby="${id}-l">${gameValues(f.k, mine).map(o => `<label class="tag"><input type="checkbox" name="${f.k}" value="${esc(o)}"${have.has(tagKey(o)) ? ' checked' : ''}><span>${esc(o)}</span></label>`).join('')}</div>
    <input id="${id}" type="text" class="tags-more" placeholder="${esc(f.more)}: type it, or several, comma separated" aria-label="${esc(f.more)}, comma separated" autocomplete="off">`;
}
// n, + New and the phone's round +: on the Game Shelf they add a game (it is not in the picker); anywhere else they open the picker.
function newHere() {
  if (state.route.view !== 'games') return openPicker();
  const b = !state.route.id && $('#main [data-action="new"][data-coll="games"]'); if (b) b.click(); else openEditor('games'); // the list's own button carries its filters
}

// ----- To Sell
// Things being sold are assets with a sale status (SALE_STATUS), set in the editor's For sale fields, so each keeps its specs,
// history and files while it is sold and after. The list groups them by status; sold ones fold away under the rest with what
// they went for. The sidebar counts the ones not sold yet.
const onSale = a => !!a.sale && a.sale !== 'Sold';
// A sold thing has left the house, so it leaves the map, and so does anything installed in it: not drawn, stored, counted or
// offered for placing. Its map field stays, so a sale that falls through (the status set back) puts it back where it stood.
const goneWith = a => { for (let x = a, i = 0; x && i < 12; x = x.parent ? store.assets[x.parent] : null, i++) if (x.sale === 'Sold') return true; return false; };
const SALE_GROUP = { 'For sale': 'Not listed yet', Listed: 'Listed', Pending: 'Sale pending' };
function saleRow(a) {
  const sold = a.sale === 'Sold', what = [a.condition, sold ? '' : a.listedAt].filter(Boolean).join(' · ') || [a.type, a.make].filter(Boolean).join(' · ');
  const price = money(sold ? a.soldFor : a.asking, true);
  return `<li><a class="t" href="#/assets/${a.id}">${esc(a.name)}${what ? `<span class="sub">${esc(what)}</span>` : ''}</a>${price ? `<span class="m">${sold ? '' : 'asking '}${price}</span>` : ''}${sold && a.soldOn ? `<span class="m">${fmtDate(a.soldOn)}</span>` : ''}</li>`;
}
function sell() {
  const all = list('assets').filter(a => a.sale), open = all.filter(onSale), sold = all.filter(a => a.sale === 'Sold').sort(by('soldOn', -1));
  const asking = open.reduce((t, a) => t + (finiteOf(a.asking) || 0), 0), got = sold.reduce((t, a) => t + (finiteOf(a.soldFor) || 0), 0);
  const byName = (x, y) => String(x.name || '').localeCompare(String(y.name || ''), undefined, { sensitivity: 'base', numeric: true });
  const groups = [...Object.keys(SALE_GROUP).map(k => [SALE_GROUP[k], open.filter(a => a.sale === k)]), ['Other', open.filter(a => !SALE_GROUP[a.sale])]].filter(g => g[1].length); // Other: a status the connector was given by hand
  const eyebrow = [`${open.length} for sale`, asking ? `asking ${money(asking)}` : '', got ? `${money(got)} sold` : ''].filter(Boolean).join(' · ');
  return `
    ${head('To Sell', { eyebrow, actions: btn('+ Item', 'new', 'data-coll="assets" data-sale="For sale"', 'btn primary small') })}
    ${groups.length ? groups.map(([label, rows]) => `<section class="section sched-group"><h2>${esc(label)} <span class="n">${rows.length}</span></h2><div class="card"><ul class="rows wrap">${rows.sort(byName).map(saleRow).join('')}</ul></div></section>`).join('')
      : `<div class="card"><div class="empty">Nothing for sale${sold.length ? ' just now' : ''}. Add something with + Item, or open an asset, choose Edit and give it a status under For sale.</div></div>`}
    ${sold.length ? `<details class="section sold-past" data-keep="sell-sold"><summary>Sold <span class="more">${sold.length}</span></summary><div class="card"><ul class="rows wrap">${sold.map(saleRow).join('')}</ul></div></details>` : ''}`;
}

// ----- assets
// A row per top-level thing with a status dot and what is next (assetStatusDeep: the worst of the thing and its parts); its parts
// fold away beneath it. Filters (state.filters.assets): q searches name, type, make, serial and specs (every word, on the thing or
// the names of what it sits in; case and accents ignored), area, and group: '' by area or 'room' by where it stands on the map (placeOf). A fold opens by itself while a part is
// due or overdue, or while the search found a part. That reason, with the parts it names, is in its data-keep key, so a fold shut
// by hand stays shut while they are the same, and another search's finds or another part falling due opens it again.
const isTopAsset = a => !a.parent || !store.assets[a.parent] || isInside(store.assets[a.parent], a.id); // a part of a deleted host, or of a loop, is a row of its own
const assetHay = a => fnorm([a.name, a.type, a.make, a.serial, a.specs].filter(Boolean).join(' '));
const hostHay = a => { const n = []; for (let p = a, i = 0; p && p.parent && i < 12; i++) { p = store.assets[p.parent]; if (p) n.push(p.name); } return fnorm(n.join(' ')); }; // the names of what it sits in: "pc gpu" finds the PC's GPU, as the finder does
const assetArea = a => AREAS.includes(a.area) ? a.area : 'Other';
const hasWord = (hay, w) => hay.includes(w) || hay.includes(stem(w)); // "filters" finds a filter, as the finder's marks do
// everything installed in a thing, however deep, but not a thing that is a row of its own (the other half of a parent loop)
const partIds = id => { const out = []; const walk = pid => { for (const c of parts(pid)) if (!isTopAsset(c) && !out.includes(c.id)) { out.push(c.id); walk(c.id); } }; walk(id); return out; };
const idsKey = ids => { let h = 7; for (const c of [...ids].sort().join()) h = (h * 31 + c.charCodeAt(0)) | 0; return (h >>> 0).toString(36); }; // a short stand-in for a set of ids
// What a row says about its upkeep: [text, class, the task (a tooltip), the part it is on]. The worst state, as assetStatusDeep
// words it, or when all is well, when the next task is due. Nothing for a thing with nothing scheduled: the grey dot says it.
function assetDue(id, st) {
  const on = st.from ? st.from.name : '', label = st.from ? assetStatus(st.from.id).label : st.label; // "24d overdue on GPU", not "GPU: 24d overdue": the coloured part first, where a phone does not cut it
  if (st.cls === 'over' || st.cls === 'soon') return [label, st.cls === 'over' ? 'm over' : 'm due', '', on];
  if (st.cls === 'ok') { const mine = withParts(id); const next = list('schedule').filter(s => mine.has(s.asset)).map(s => ({ s, e: dueInfo(s).eff })).filter(x => x.e != null).sort((p, q) => p.e - q.e)[0]; return next ? [`next ${dueText(next.s)[0]}`, 'm', next.s.task, next.s.asset !== id ? assetName(next.s.asset) : ''] : [label, 'm', '', on]; }
  return st.cls === 'todo' ? [label, 'm', '', on] : st.needs ? [label, 'm need', '', on] : st.items.length ? [label, 'm', '', on] : ['', '', '', '']; // an open to-do (purple dot) is not in the amber that says a task needs setting up
}
// A row: dot, name, then status first on the sub line (a phone cuts the type, not the status). While searching, the words are
// marked, and a hit in specs or serial, which the row does not show, gets a line of its own saying where it was.
function assetRow(a, cx, depth = 0) {
  const st = cx.stOf(a.id), [due, cls, task, on] = assetDue(a.id, st), lf = lifespan(a), what = [a.type, a.make].filter(Boolean).join(' · '), w = cx.words;
  const vis = fnorm(`${a.name} ${what}`), unseen = w.filter(x => !hasWord(vis, x)), where = unseen.length ? [['specs', a.specs], ['serial', a.serial]].map(([k, v]) => [k, whyMatched([v], unseen, 72)]).find(x => x[1]) : null;
  const life = lf && lf.pct >= .8 ? `${lf.pct >= 1 ? 'past typical life' : `${lf.age.years} of ~${lf.years} yrs`}` : '', lc = lf && lf.pct >= 1 ? 'due' : ''; // at the right; on a phone, a line of its own (CSS), so the title keeps the width
  return `<li${depth ? ` class="part" style="--depth:${depth}"` : ''}><i class="dot ${st.cls}" title="${esc(st.label)}"></i><a class="t" href="#/assets/${a.id}">${hl(a.name, w)}<span class="sub">${due ? `<span class="${cls}"${task ? ` title="${esc(task)}"` : ''}>${esc(due)}</span>${on ? ` on ${esc(on)}` : ''}${what ? ' · ' : ''}` : ''}${hl(what, w)}</span>${life ? `<span class="m life-s ${lc}">${life}</span>` : ''}${where ? `<span class="why"><i>${where[0]}</i> ${hl(where[1], w)}</span>` : ''}</a>${life ? `<span class="m life ${lc}">${life}</span>` : ''}${a.year ? `<span class="m yr">${esc(a.year)}</span>` : ''}</li>`;
}
// A host's parts, indented by depth. only: while searching, the parts that matched; a part shows when it matched or leads to one that did.
function assetPartRows(pid, depth, only, cx, seen) {
  let html = '';
  for (const c of parts(pid)) { if (seen.has(c.id) || isTopAsset(c)) continue; seen.add(c.id); const below = assetPartRows(c.id, depth + 1, only, cx, seen); if (!only || only.has(c.id) || below) html += assetRow(c, cx, depth) + below; }
  return html;
}
function assets(id) {
  if (id) return assetDetail(id);
  const f = state.filters.assets || {}; const all = list('assets'), m = mapData(), byRoom = f.group === 'room' && m.rooms.length > 0;
  const words = fnorm(f.q).split(/\s+/).filter(Boolean), hay = new Map(all.map(a => [a.id, assetHay(a)])), up = new Map(all.map(a => [a.id, hostHay(a)]));
  // every word on the thing or on what it sits in, and one at least on the thing itself, so "pc" does not open the PC's fold
  const hit = x => words.some(w => hasWord(hay.get(x), w)) && words.every(w => hasWord(hay.get(x), w) || hasWord(up.get(x), w));
  const sts = new Map(), stOf = x => sts.get(x) || sts.set(x, assetStatusDeep(x)).get(x), cx = { stOf, words };
  const tops = all.filter(isTopAsset).sort(by('name')), rows = [];
  for (const a of tops) {
    if (f.area && assetArea(a) !== f.area) continue;
    const inside = partIds(a.id), found = words.length ? new Set(inside.filter(hit)) : null;
    if (words.length && !hit(a.id) && !found.size) continue;
    rows.push({ a, inside, found: found && found.size ? found : null });
  }
  // By area in the app's order; by room floor by floor, then the things pinned outside any room, then those not on the map.
  const groupOf = a => { if (!byRoom) { const ar = assetArea(a); return { key: ar, label: ar, rank: AREAS.indexOf(ar) }; }
    const pl = placeOf(a); if (pl.room) return { key: pl.key, label: pl.path.join(' › '), room: pl.room, rank: m.floors.findIndex(x => x.id === pl.room.floor) };
    return goneWith(a) ? { key: '~sold', label: 'Sold', rank: 1e8 } : a.map ? { key: '~pinned', label: 'Pinned on the map', rank: 1e6 } : { key: '~none', label: 'Not on the map', rank: 1e7 }; }; // sold: off the map, last
  const groups = new Map(); for (const r of rows) { const g = groupOf(r.a); if (!groups.has(g.key)) groups.set(g.key, { ...g, rows: [] }); groups.get(g.key).rows.push(r); }
  const hostRow = ({ a, inside, found }) => {
    if (!inside.length) return assetRow(a, cx);
    const due = inside.filter(x => ['over', 'soon'].includes(stOf(x).cls)), n = inside.length, count = `${found ? `${found.size} of ${n} part${n === 1 ? '' : 's'} match` : `${n} part${n === 1 ? '' : 's'}`}`;
    const why = found ? `:q-${idsKey(found)}` : due.length ? `:due-${idsKey(due)}` : ''; // which parts opened it: other finds or another part falling due open it again
    return assetRow(a, cx) + `<li class="aparts"><details data-keep="aparts-${a.id}${why}"${why ? ' open' : ''}><summary data-keep-focus="aparts:${a.id}" aria-label="${esc(a.name)} · ${count}"><span class="chev" aria-hidden="true">▸</span>${count}</summary><ul class="rows wrap">${assetPartRows(a.id, 1, found, cx, new Set([a.id]))}</ul></details></li>`;
  };
  const card = g => `<section class="card"><header><h2>${esc(g.label)} <span class="n">${g.rows.length}</span></h2>${g.room ? `<a class="more" href="#/map" data-action="map-goto" data-floor="${esc(g.room.floor)}" data-focus="${esc(roomKey(g.room))}" title="Show ${esc(g.room.name)} on the map">map</a>` : ''}</header><ul class="rows wrap asset-rows">${g.rows.map(hostRow).join('')}</ul></section>`;
  const extra = m.rooms.length ? `<div class="seg group-by" role="group" aria-label="Group by"><span class="seg-l" aria-hidden="true">Group by</span>${[['', 'Area'], ['room', 'Room']].map(([v, l]) => `<button type="button" aria-pressed="${(byRoom ? 'room' : '') === v}" data-filter="assets" data-key="group" data-value="${v}">${l}</button>`).join('')}</div>` : '';
  const nParts = all.length - tops.length, eyebrow = !all.length ? 'things you maintain' : words.length || f.area ? `${rows.length} of ${tops.length} things you maintain`
    : `${tops.length} thing${tops.length === 1 ? '' : 's'} you maintain${nParts ? ` · ${nParts} part${nParts === 1 ? '' : 's'}` : ''}`; // short enough for one line on a phone
  return `
    ${head('Assets', { eyebrow, actions: btn('+ Asset', 'new', 'data-coll="assets"', 'btn primary small') })}
    ${all.length ? toolbar('assets', f, extra) : ''}
    ${rows.length ? `<div class="grid asset-groups">${[...groups.values()].sort((x, y) => x.rank - y.rank || x.label.localeCompare(y.label)).map(card).join('')}</div>`
    : all.length ? `<div class="card"><div class="empty">No assets match.<div class="row" style="margin-top:10px">${btn('Show all assets', 'assets-clear')}</div></div></div>`
    : `<div class="card"><div class="empty">No assets yet. Start with the furnace, the water heater and each car. Put the filter size or oil spec in Specs and it's one tap away at the store.</div></div>`}`;
}
document.addEventListener('click', e => { if (e.target.closest('[data-action="assets-clear"]')) { state.filters.assets = { group: (state.filters.assets || {}).group }; render(); refocusSearch(e, 'assets'); } }); // clears the search and area, keeps the grouping

function assetDetail(id) {
  const a = store.assets[id];
  if (!a) return head('Not found', { crumbs: `<a href="#/assets">Assets</a>` });
  const mine = withParts(id); const onPart = x => x.asset !== id && mine.has(x.asset); // rows that belong to something installed in this
  const history = serviceOrder(list('log').filter(l => mine.has(l.asset)));
  const sched = (() => { const all = list('schedule').filter(s => mine.has(s.asset)).map(s => ({ s, i: dueInfo(s) })); const dated = all.filter(x => x.i.eff != null).sort((p, q) => p.i.eff - q.i.eff); return [...dated, ...all.filter(x => x.i.eff == null)].map(x => x.s); })();
  const open = list('todos').filter(t => mine.has(t.asset) && t.status !== 'done').sort(todoOrder);
  const spent = history.reduce((s, l) => s + (Number(l.cost) || 0), 0);
  const room = assetRoom(a); const host = a.parent ? store.assets[a.parent] : null; const inside = parts(id); const carrier = hostOf(a); const carrierRoom = carrier && assetRoom(carrier);
  const props = [['Area', chip(a.area)], ['Installed in', host ? `<a href="#/assets/${host.id}">${esc(host.name)}</a>` : ''], ['Type', esc(a.type)], ['Make / model', esc(a.make)], ['Year', esc(a.year)], ['Color', isCar(a) ? esc(a.color) : ''], ['Purchased', fmtDate(a.purchased)], ['Age', (() => { const age = ageOf(a), lf = lifespan(a); return age ? `${ageText(age)} · ${esc(age.since)}${lf ? `${lifeBar(lf)}<span class="sub">${esc(lf.text)}</span>` : ''}` : ''; })()], ['Contact', esc(a.contact)], ['Manual', webHref(a.manual) ? `<a href="${esc(webHref(a.manual))}" target="_blank" rel="noopener">${/\.pdf(\?|$)/i.test(a.manual) ? 'PDF' : 'open'} ↗</a>` : esc(a.manual)], ['On map', isPet(a) || goneWith(a) ? '' : isStored(a) && room ? `<a href="#/map" data-action="map-goto" data-floor="${esc(a.map.floor)}" data-focus="${esc(roomKey(room))}">in ${esc(room.name)}'s storage</a>` : a.map && (room || a.map.x != null) ? `<a href="#/map" data-action="map-goto" data-floor="${esc(a.map.floor)}" data-focus="${esc(room ? roomKey(room) : '')}">${esc(room ? room.name : floorName(a.map.floor))}</a>` : carrier ? `<a href="#/map" data-action="map-goto" data-floor="${esc(carrier.map.floor)}" data-focus="${esc(carrierRoom ? roomKey(carrierRoom) : '')}">with ${esc(carrier.name)}${carrierRoom ? ` in ${esc(carrierRoom.name)}` : ''}</a>` : btn('Place on map', 'map-place', `data-id="${id}"`, 'btn small')], ['Spent', spent ? money(spent) : ''],
    ['For sale', a.sale ? `<a href="#/sell">${esc(a.sale)}</a>${a.sale !== 'Sold' && finiteOf(a.asking) != null ? ` · asking ${money(a.asking, true)}` : ''}` : ''], ['Condition', a.sale ? esc(a.condition) : ''], ['Listed on', a.sale && a.sale !== 'Sold' ? esc(a.listedAt) : ''],
    ['Sold', a.sale === 'Sold' ? [money(a.soldFor, true), fmtDate(a.soldOn)].filter(Boolean).join(' · ') : '']].filter(([, v]) => v); // what it is selling for, and where, while it is on To Sell
  const car = isCar(a), pet = isPet(a);
  const doing = pet && COATS[a.coat] && mapData().rooms.length ? (catShown = catSig(catScene()), catDoing(a.id)) : null; // what it is up to on the map, which a click shows
  if (pet) props.splice(0, props.length, ...[['Area', chip(a.area)], ['Right now', doing ? `<a href="#/map" data-action="map-goto" data-floor="${esc(doing.floor)}" data-focus="${esc(doing.room ? roomKey(doing.room) : '')}">${esc(doing.text)}</a>` : ''], ['Species', esc(a.type)], ['Breed', esc(a.make)], ['Coat', esc(a.coat)], ['Sex', esc(a.sex)], ['Age', (() => { const age = ageOf(a); return age ? `${ageText(age)} · ${esc(age.since)}` : ''; })()], ['Weight', esc(a.weight)], ['Microchip', esc(a.chip)], ['Vet', esc(a.contact)], ['Vet bills', spent ? money(spent) : '']].filter(([, v]) => v));
  // Status first on each row's sub line (rows wrap), so on a phone the task name keeps the width and the status is never cut off.
  const schedHtml = `<div class="section"><h2>${car ? 'Service intervals' : pet ? 'Care schedule' : 'Schedule'}</h2>
          <div class="card">${sched.length ? `<ul class="rows wrap intervals">${sched.map(s => { const [lbl, cls] = dueText(s); return `<li><a class="t" href="#/schedule/${s.id}">${esc(s.task)}<span class="sub"><span class="${cls}">${esc(lbl)}</span> · ${onPart(s) ? `${esc(assetName(s.asset))} · ` : ''}${esc(intervalText(s))}${s.lastDone ? ` · last ${fmtDate(s.lastDone)}` : ''}${finiteOf(s.lastMiles) != null ? ` at ${miles(s.lastMiles)} mi` : ''}</span>${intervalBar(s, cls)}</a>${doneBtn(s)}</li>`; }).join('')}</ul>` : `<div class="empty">${pet ? 'Nothing scheduled: add the yearly check-up, vaccines, flea and tick treatment.' : 'Nothing scheduled for this.'}</div>`}</div></div>`;
  const todosHtml = open.length ? `<div class="section"><h2>Open to-dos</h2><div class="card"><ul class="rows">${open.map(todoRow).join('')}</ul></div></div>` : '';
  const historyHtml = `<details class="section svc" ${svcOpen() ? 'open' : ''}><summary><h2>${pet ? 'Vet history' : 'Service history'} <span class="more" id="svc-count">${history.length}</span></h2></summary>
          ${car && history.length > 1 ? `<input type="search" class="svc-search" data-svc-filter="${id}" placeholder="Search: oil, tires, 2024, >90k" value="${esc((state.filters.svc || {})[id] || '')}" aria-label="Search service history">` : ''}
          <div class="card">${history.length ? `<ul class="rows" id="svc-rows">${history.map(l => `<li data-q="${esc(svcText(l))}" data-cost="${Number(l.cost) || 0}" data-mi="${esc(l.mileage ?? '')}"><a class="t" href="#/log/${l.id}">${esc(l.item)}<span class="sub">${[onPart(l) ? assetName(l.asset) : '', l.doneBy || '', logMi(l) ? `${miles(l.mileage)} mi` : ''].filter(Boolean).map(esc).join(' · ')}</span></a><span class="m">${money(l.cost, true)}</span><span class="m">${fmtDate(l.date)}</span></li>`).join('')}</ul><div class="empty" id="svc-none" hidden>No service matches that.</div>` : `<div class="empty">${pet ? 'No visits logged yet. Each visit can carry its own notes, cost and files.' : 'No work logged for this yet.'}</div>`}</div></details>`;
  // A car's notes are mostly links to manuals, read once in a while: they go last, under a heading. Anything else keeps its notes on top.
  const notesHtml = !a.notes ? '' : car ? `<div class="section"><h2>Notes</h2><div class="page-body prose">${md(a.notes)}</div></div>` : `<div class="page-body prose">${md(a.notes)}</div>`;
  const filesHtml = filesBlock('assets', a, pet ? 'Nothing attached yet: vet records, vaccine certificates, lab results, a photo. Up to 25 MB each' : undefined); // after the notes, which often say what photo or label to add
  // With nothing attached it waits at the bottom, under the schedule and history (a car's always does); with files it sits on top.
  // The place is settled when the page opens and holds for the visit, so the upload rows and the first file land where + Add file
  // was tapped, and removing the last file (or its Undo) leaves the block where it was; the next visit settles it afresh.
  if (filesAt.route !== state.route) filesAt = { route: state.route, low: !fileList(a).length }; const low = !car && filesAt.low;
  // What is installed in it, one row each with its status dot (the worst of the part and anything inside it), linking to the part.
  const containsHtml = inside.length ? `<section class="card contains"><header><h2>Contains</h2><span class="more">${inside.length}</span></header><ul class="rows wrap">${inside.map(c => { const st = assetStatusDeep(c.id); return `<li><span class="dot ${st.cls}" title="${esc(st.label)}" aria-hidden="true"></span><a class="t" href="#/assets/${c.id}">${esc(c.name)}<span class="sub">${esc(st.label)}</span></a></li>`; }).join('')}</ul></section>` : '';
  const said = mentionsOf('assets', id), mentionsHtml = said.length ? `<section class="card contains mentions"><header><h2>Mentioned in</h2><span class="more">${said.length}</span></header><ul class="rows wrap">${said.map(m => `<li><a class="t" href="${esc(m.href)}">${esc(m.name)}<span class="sub">${m.what}</span></a></li>`).join('')}</ul></section>` : ''; // the wiki links that lead here
  return `
    ${head(esc(a.name), { crumbs: `<a href="#/assets">Assets</a> / ${esc(a.area || '')}`, actions: btn(pet ? '+ Vet visit' : '+ Log work', 'new', `data-coll="log" data-asset="${id}" data-area="${esc(a.area || '')}"${pet ? ' data-done-by="Vet"' : ''}`, 'btn primary small') + (pet ? btn('+ Medication', 'new', `data-coll="meds" data-asset="${id}"`) : '') + btn('+ Schedule', 'new', `data-coll="schedule" data-asset="${id}" data-area="${esc(a.area || '')}"`) + btn('+ To-do', 'new', `data-coll="todos" data-asset="${id}" data-area="${esc(a.area || '')}"`) + btn('Edit', 'edit', `data-coll="assets" data-id="${id}"`) })}
    ${refBlock(a)}
    ${car ? carDash(a) : ''}
    <div class="detail">
      <div>${car ? schedHtml + todosHtml + historyHtml + notesHtml + filesHtml : pet ? notesHtml + medsBlock(id) + (low ? '' : filesHtml) + schedHtml + todosHtml + historyHtml + (low ? filesHtml : '') : notesHtml + (low ? '' : filesHtml) + schedHtml + todosHtml + historyHtml + (low ? filesHtml : '')}</div>
      <aside class="side"><div class="card"><dl class="props">${props.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></div>${containsHtml}${mentionsHtml}</aside>
    </div>`;
}
// Medications: what a pet is on now, then what it has finished. A row says the dose and how often, and flags a refill coming up:
// first on the sub line, as a status is, so a phone cuts the details and not the refill.
const medCurrent = m => !parseDate(m.until) || daysUntil(m.until) >= 0;
function medRow(m, withPet) {
  const [rl, rc] = m.refill && medCurrent(m) ? dueLabel(m.refill) : ['', ''], refill = rl && daysUntil(m.refill) <= 30 ? `<span class="${rc}">refill ${esc(rl)}</span>` : '';
  const what = [withPet ? assetName(m.asset) : '', m.dose, m.freq, m.reason].filter(Boolean).map(esc).join(' · ');
  const when = !medCurrent(m) ? `ended ${fmtDate(m.until)}` : parseDate(m.until) ? `until ${fmtDate(m.until)}` : m.started ? `since ${fmtDate(m.started)}` : 'ongoing';
  return `<li><a class="t" href="#/meds/${m.id}">${esc(m.name)}<span class="sub">${refill ? refill + ' · ' : ''}${what || 'no dose noted'}</span></a><span class="m">${esc(when)}</span></li>`;
}
const medLists = rows => { const cur = rows.filter(medCurrent).sort(by('name')), past = rows.filter(m => !medCurrent(m)).sort(by('until', -1)); return { cur, past }; };
function medsBlock(id) {
  const { cur, past } = medLists(list('meds').filter(m => m.asset === id));
  return `<div class="section"><div class="section-head"><h2>Medications${cur.length ? ` <span class="more">${cur.length}</span>` : ''}</h2>${list('meds').length ? '<a class="all" href="#/meds" aria-label="Medications for all pets">all pets</a>' : ''}</div>
    <div class="card">${cur.length ? `<ul class="rows wrap">${cur.map(m => medRow(m)).join('')}</ul>` : `<div class="empty">Not on anything just now.</div>`}</div>
    ${past.length ? `<details class="meds-past" data-keep="meds-past-${id}"><summary>Finished <span class="more">${past.length}</span></summary><div class="card"><ul class="rows wrap">${past.map(m => medRow(m)).join('')}</ul></div></details>` : ''}</div>`;
}
// Every medication in the house, on one page: linked from a pet's Medications heading and from Settings, and lit as Assets in the
// navigation, as it has no link of its own.
function meds(id) {
  if (id) return detail('meds', id);
  const { cur, past } = medLists(list('meds'));
  const card = (label, rows) => rows.length ? `<section class="card"><header><h2>${label} <span class="n">${rows.length}</span></h2></header><ul class="rows wrap">${rows.map(m => medRow(m, true)).join('')}</ul></section>` : '';
  return `${head('Medications', { crumbs: '<a href="#/assets">Assets</a>', eyebrow: `${cur.length} current`, actions: btn('+ Medication', 'new', 'data-coll="meds"', 'btn primary small') })}
    ${cur.length || past.length ? `<div class="grid">${card('Current', cur)}${card('Finished', past)}</div>` : `<div class="card"><div class="empty">${(pets => pets.length ? `No medications yet. Add one with + Medication, or from a pet's page: ${pets.map(p => `<a href="#/assets/${p.id}">${esc(p.name)}</a>`).join(', ')}.` : 'No medications yet. Add a pet under Assets (area Pets), then its medications from its page.')(list('assets').filter(isPet))}</div></div>`}`;
}
// Specs and the serial or VIN: what gets read off at a parts counter or typed into a form, so they sit full width under the title,
// each with a Copy button. Line breaks in Specs are kept; a VIN stays on one line.
const refBlock = a => { const items = [['Specs', a.specs, 'specs'], ['Serial / VIN', a.serial, 'serial']].filter(([, v]) => v != null && String(v).trim() !== ''); return items.length ? `<section class="ref card">${items.map(([l, v, k]) => `<div class="ref-item ref-${k}"><div class="ref-head"><span class="lbl">${l}</span>${btn('Copy', 'copy', `data-copy="ref-${k}" data-what="${l}" aria-label="Copy ${k === 'specs' ? 'specs' : 'serial or VIN'}"`, 'btn tiny')}</div>${k === 'serial' ? `<code class="ref-text" id="ref-${k}">${esc(v)}</code>` : `<p class="ref-text" id="ref-${k}">${esc(String(v).trim())}</p>`}</div>`).join('')}</section>` : ''; };
// Copy: the text of the element data-copy names, to the clipboard. Where the browser refuses (no clipboard access, an old browser)
// the text is selected instead, so the phone's own Copy or Ctrl+C finishes the job.
document.addEventListener('click', e => {
  const b = e.target.closest('[data-action="copy"]'); const el = b && document.getElementById(b.dataset.copy); if (!el) return;
  const what = b.dataset.what || 'Text', text = el.textContent.trim();
  const pick = () => { const r = document.createRange(); r.selectNodeContents(el); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); toast("Couldn't reach the clipboard, so the text is selected, ready to copy."); };
  if (!navigator.clipboard || !navigator.clipboard.writeText) { pick(); return; }
  navigator.clipboard.writeText(text).then(() => toast(`${what} copied`), pick);
});

// Files: photos, receipts and manuals on an asset, log entry, to-do or project, kept in Firebase Storage. The record lists them,
// files: [{ name, path, url, type, size, added }]; each object sits in the household's folder, users/<owner>/files/<collection>/
// <id>/<time>-<name>, which storage.rules opens to the access list only. url is the download URL, which carries its own token, so
// an <img> shows it with no signed-in request. Uploads in flight live in `uploads`, not on the record, so a live update redraws
// them with their progress; the record gets a file once it is in Storage.
const FILE_MAX = 25 * 1024 * 1024, FILE_PX = 2400; // the cap storage.rules sets; a photo's long side once downscaled
const FILE_ACCEPT = 'image/*,.pdf,.txt,.md,.csv,.rtf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.odp';
const FILE_EXT = { pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', rtf: 'application/rtf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet', odp: 'application/vnd.oasis.opendocument.presentation', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif' };
// The content types storage.rules lets in (keep the two the same): photos, PDF, plain text and office documents. Not SVG: it can
// carry script, which would run when its thumbnail opens full size.
const FILE_OK = /^(image\/(jpeg|png|gif|webp|avif|bmp|heic|heif|tiff)|application\/pdf|text\/(plain|markdown|csv|rtf)|application\/(rtf|msword|vnd\.ms-(excel|powerpoint)|vnd\.openxmlformats-officedocument\.[\w.-]+|vnd\.oasis\.opendocument\.[\w.-]+))$/;
const fileExt = n => ((String(n || '').match(/\.([a-z0-9]{1,5})$/i) || [])[1] || '').toLowerCase();
const fileType = f => { const t = FILE_OK.test(f.type || '') ? f.type : FILE_EXT[fileExt(f.name)] || ''; return FILE_OK.test(t) ? t : null; }; // the browser's type, or the extension's when it has none (a .heic on Windows, a .md)
const fileSize = v => { const n = Number(v); return !(n > 0 && n < Infinity) ? '' : n >= 1048576 ? `${(n / 1048576).toFixed(n >= 10485760 ? 0 : 1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${Math.round(n)} B`; }; // '' unless a size: the MCP tools can write anything there
const fileShows = f => /^image\/(jpeg|png|gif|webp|avif|bmp)$/.test(f.type || ''); // a thumbnail; HEIC and TIFF most browsers cannot draw, so they are chips (as is an SVG an agent listed)
// Which entry an × removes: its Storage path, or, for a link an agent listed through the MCP tools with no path, its URL.
const fileKey = f => String(f.path || f.url || '');
const fileName = f => { if (f.name) return String(f.name); const s = String(f.url || '').split(/[?#]/)[0].split('/').pop(); try { return decodeURIComponent(s) || 'File'; } catch { return s || 'File'; } }; // a link with no name: the end of its URL
const bgHref = v => /^data:image\/(jpeg|png|webp);base64,/.test(String(v || '')) ? String(v) : ''; // a floor plan's picture (mapBackground stores a JPEG data: address)
const fileHref = u => /^(https:|blob:)/i.test(String(u || '')) ? String(u) : ''; // the record's URL (the MCP tools can write one) opens only as a web or in-page address
const safeName = n => { const m = String(n || '').normalize('NFKD').replace(/\p{M}/gu, '').match(/^(.*?)(\.[a-z0-9]{1,5})?$/is); return (m[1].replace(/[^\w-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-|-$/g, '').slice(0, 72) || 'file') + (m[2] || '').toLowerCase(); }; // a Storage path's name: plain letters, accents dropped, extension kept
let fileStamp = 0; const stamp = () => (fileStamp = Math.max(Date.now(), fileStamp + 1)); // two "image.jpg" from one pick never share a path
let bucket_ = null; const bucket = () => bucket_ || (bucket_ = getStorage(app));
const uploads = new Map(); // "coll/id" -> [{ key, name, pct, task, stop, prep }]
// An upload's bar, or a word while it has none yet: waiting its turn, or a photo being downscaled first.
const upState = u => u.task ? 'up' : u.prep ? 'prep' : 'wait';
const upBar = u => { const p = Math.round(u.pct * 100); return u.task ? `<span class="ibar" role="progressbar" aria-label="Uploading ${esc(u.name)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}"><i style="width:${p}%"></i></span>` : `<span class="up-wait">${u.prep ? 'preparing' : 'waiting'}</span>`; };
// One helper for every page that has files: thumbnails for photos (lazy, full size in a new tab), a chip with type and size for
// anything else, a progress row per upload, and Add file (the input behind it takes several at once; desktop can drop them on).
// With nothing attached it is the heading and one line, so it does not push the schedule and history down (on an asset's page it
// goes last). A thumbnail's image has no alt text: the caption beside it in the same link names the file, so a screen reader says it once.
// none: what to attach, said for the kind of record.
const fileList = d => (Array.isArray(d.files) ? d.files : []).filter(f => f && typeof f === 'object' && (f.path || /^https:/i.test(String(f.url || ''))));
let filesAt = { route: null, low: false }; // where an asset's Files block sits for this visit (state.route), settled when the page opens: see assetDetail
function filesBlock(coll, d, none = 'Nothing attached yet: a photo of the label, a receipt, the manual. Up to 25 MB each') {
  const k = `${coll}/${d.id}`, files = fileList(d), ups = uploads.get(k) || [];
  const pics = files.filter(f => fileShows(f) && fileHref(f.url)), docs = files.filter(f => !pics.includes(f));
  const x = f => `<button type="button" class="file-x" data-action="file-remove" data-coll="${coll}" data-id="${esc(d.id)}" data-file="${esc(fileKey(f))}" aria-label="Remove ${esc(fileName(f))}" title="Remove">×</button>`;
  const meta = f => { const sz = fileSize(f.size); return `<span class="nm">${esc(fileName(f))}</span>${sz ? `<span class="sz">${esc(sz)}</span>` : ''}`; };
  const open = (f, inner, cls) => { const h = fileHref(f.url), sz = fileSize(f.size); return h ? `<a class="${cls}" href="${esc(h)}" target="_blank" rel="noopener" title="${esc(fileName(f))}${sz ? ` · ${esc(sz)}` : ''}">${inner}</a>` : `<span class="${cls}">${inner}</span>`; };
  const pct = u => u.task ? `${Math.round(u.pct * 100)}%` : '';
  const drop = '<span class="drop-word">, or drop them here</span>';
  return `<section class="section files" data-files="${esc(k)}" aria-labelledby="files-h">
    <h2><span id="files-h">Files</span>${files.length ? ` <span class="more">${files.length}</span>` : ''}${btn('+ Add file', 'file-add', 'data-keep-focus="files-add" aria-describedby="files-hint"')}</h2>
    ${files.length || ups.length ? `<div class="card files-card">
      ${pics.length ? `<ul class="thumbs">${pics.map(f => `<li>${open(f, `<img src="${esc(fileHref(f.url))}" alt="" loading="lazy" decoding="async"><span class="cap">${meta(f)}</span>`, 'thumb')}${x(f)}</li>`).join('')}</ul>` : ''}
      ${docs.length ? `<ul class="fchips">${docs.map(f => `<li>${open(f, `<span class="ext">${esc(fileExt(fileName(f)).toUpperCase() || 'FILE')}</span>${meta(f)}`, 'fchip')}${x(f)}</li>`).join('')}</ul>` : ''}
      ${ups.length ? `<ul class="uploads">${ups.map(u => `<li data-upload="${u.key}" data-st="${upState(u)}"><span class="nm">${esc(u.name)}</span>${upBar(u)}<span class="pct">${pct(u)}</span><button type="button" class="file-x" data-action="file-cancel" data-key="${u.key}" aria-label="Stop uploading ${esc(u.name)}" title="Stop">×</button></li>`).join('')}</ul>` : ''}
      <p class="files-hint" id="files-hint">Photos, PDFs and documents up to 25 MB${drop}.</p>
    </div>` : `<p class="files-hint solo" id="files-hint">${none}${drop}.</p>`}
    <input type="file" multiple hidden accept="${FILE_ACCEPT}" data-files-input data-coll="${coll}" data-id="${esc(d.id)}">
  </section>`;
}
// Between redraws only the bar moves; when an upload starts (or its photo starts downscaling) the word gives way to the bar.
const showPct = u => {
  const li = document.querySelector(`[data-upload="${u.key}"]`); if (!li) return; const p = Math.round(u.pct * 100), st = upState(u);
  if (li.dataset.st !== st) { li.dataset.st = st; li.children[1].outerHTML = upBar(u); } // the × keeps focus: only the bar cell is redrawn
  else if (u.task) { li.querySelector('i').style.width = `${p}%`; li.querySelector('[role="progressbar"]').setAttribute('aria-valuenow', p); }
  li.querySelector('.pct').textContent = u.task ? `${p}%` : '';
};
const unrow = (k, u) => { const a = (uploads.get(k) || []).filter(x => x !== u); if (a.length) uploads.set(k, a); else uploads.delete(k); };
// An editor open on the record saves from the copy it opened with: keep that copy's files current, or its Save would drop them.
const filesBase = (coll, id, files) => { const d = $('#editor'); if (d.open && d.dataset.coll === coll && d.dataset.id === id && d._base) d._base = { ...d._base, files }; };
// A photo longer than FILE_PX on its long side goes up as a JPEG of that size (a phone's 4 MB shot comes to well under 1 MB, and its
// EXIF, location included, stays behind). GIFs (they may move), HEIC (most browsers cannot draw it) and smaller photos go as they are.
const shrinks = type => /^image\/(jpeg|png|webp)$/.test(type);
async function shrinkPhoto(file, type) {
  if (!shrinks(type)) return null;
  const url = URL.createObjectURL(file), img = new Image(); img.src = url;
  try {
    await img.decode(); const s = FILE_PX / Math.max(img.naturalWidth, img.naturalHeight); if (!(s < 1)) return null; // turned upright by the browser, as an <img> is
    const c = Object.assign(document.createElement('canvas'), { width: Math.round(img.naturalWidth * s), height: Math.round(img.naturalHeight * s) }), g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, c.width, c.height); // white under a transparent PNG
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.86));
    return blob && blob.size < file.size ? { blob, name: file.name.replace(/\.[^.]*$/, '') + '.jpg', type: 'image/jpeg' } : null;
  } catch { return null; } finally { URL.revokeObjectURL(url); }
}
// Why an upload failed, in words. A bucket that was never created answers 404 (storage/unknown); one whose rules were never
// deployed, or that refuses the file, answers storage/unauthorized.
const storageWhy = e => { const c = String((e && e.code) || ''); return c === 'gone' ? 'its record was deleted while it went up' : c === 'signed-out' ? 'you were signed out' : !navigator.onLine || c === 'storage/retry-limit-exceeded' ? `the connection dropped (${c || 'offline'})` : /unauthorized|unauthenticated/.test(c) ? `Storage may not be set up yet, or its rules refused the file (${c})` : /unknown|bucket-not-found|project-not-found|no-default-bucket|invalid-default-bucket/.test(c) ? `Storage may not be set up yet (${c})` : c === 'storage/quota-exceeded' ? `the Storage quota is used up (${c})` : c || (e && e.message) || 'unknown error'; };
// Add picked or dropped files to a record: each checked (type, size), a large photo downscaled (one at a time, so twenty phone
// shots do not decode at once), then sent up while the next one is prepared. Each joins the record as it lands; one toast at the
// end says what was added and what was not, and why.
async function addFiles(coll, id, picked) {
  const fs = [...picked]; if (!fs.length || !store[coll] || !store[coll][id]) return;
  if (!navigator.onLine) { toast(`You're offline. Files go up only with a connection, so ${fs.length === 1 ? `“${fs[0].name}” was` : `${fs.length} files were`} not added.`, true); return; }
  const k = `${coll}/${id}`, left = [], jobs = [], broke = [];
  const rows = fs.flatMap(f => { const type = fileType(f); if (!type) { left.push(`“${f.name}” is not a photo, PDF or document`); return []; } return [{ key: uid(), name: f.name, pct: 0, task: null, stop: false, prep: false, f, type }]; });
  if (rows.length) { uploads.set(k, [...(uploads.get(k) || []), ...rows]); render(); }
  // What needs no downscaling starts at once, then photos from the smallest, so a small one does not wait on a big one's decode.
  for (const u of [...rows].sort((p, q) => shrinks(p.type) - shrinks(q.type) || (shrinks(p.type) ? p.f.size - q.f.size : 0))) {
    let name = u.f.name;
    try { // one file's failure (signed out meanwhile, Storage not loading) is reported with the rest, not thrown
      if (!u.stop && shrinks(u.type)) { u.prep = true; showPct(u); }
      const small = u.stop ? null : await shrinkPhoto(u.f, u.type), blob = small ? small.blob : u.f, type = small ? small.type : u.type; if (small) name = small.name;
      if (u.stop || blob.size > FILE_MAX || !blob.size) { if (!u.stop) left.push(blob.size ? `“${name}” is ${fileSize(blob.size)}, over the 25 MB limit` : `“${name}” is empty`); unrow(k, u); render(); continue; }
      if (!state.user) throw Object.assign(new Error('signed out'), { code: 'signed-out' });
      const path = `users/${dataUid()}/files/${coll}/${id}/${stamp()}-${safeName(name)}`, r = storageRef(bucket(), path);
      // A download keeps the file's own name. Every upload gets a new path and is never changed, so browsers may keep it for a year
      // (a page redrawn on each live update shows its photos from the cache).
      u.task = uploadBytesResumable(r, blob, { contentType: type, cacheControl: 'private, max-age=31536000, immutable', contentDisposition: `inline; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}` });
      showPct(u);
      jobs.push(new Promise((ok, no) => u.task.on('state_changed', s => { u.pct = s.totalBytes ? s.bytesTransferred / s.totalBytes : 0; showPct(u); }, no, () => getDownloadURL(r).then(url => ok({ name, path, url, type, size: blob.size, added: Date.now() }), no)))
        .then(entry => {
          unrow(k, u); const cur = store[coll][id];
          if (!cur) { deleteObject(r).catch(() => {}); throw Object.assign(new Error('gone'), { code: 'gone', fileName: name }); } // the record was deleted while it went up
          const files = [...(Array.isArray(cur.files) ? cur.files : []), entry]; filesBase(coll, id, files); save(coll, { ...cur, files }); return entry;
        }, e => { unrow(k, u); render(); throw Object.assign(e || {}, { fileName: name }); }));
    } catch (e) { unrow(k, u); render(); broke.push(Object.assign(e instanceof Error ? e : new Error(String(e)), { fileName: name })); }
  }
  const res = await Promise.allSettled(jobs), added = res.filter(x => x.status === 'fulfilled').map(x => x.value);
  const failed = [...broke, ...res.filter(x => x.status === 'rejected').map(x => x.reason)].filter(e => !(e && e.code === 'storage/canceled'));
  const msg = [added.length ? (added.length === 1 ? `Added “${added[0].name}”.` : `Added ${added.length} files.`) : '',
    failed.length ? `Couldn't upload ${failed.length === 1 ? `“${failed[0].fileName}”` : `${failed.length} files`}: ${storageWhy(failed[0])}.` : '',
    left.length ? `${left.length === 1 ? left[0] : `${left.length} files were left out: ${left.slice(0, 2).join('; ')}${left.length > 2 ? '; …' : ''}`}${left.length === 1 ? ', so it was left out' : ''}.` : ''].filter(Boolean).join(' ');
  const bad = !!(failed.length || left.length); if (msg) toast(bad ? msg : msg.replace(/\.$/, ''), bad); // a lone "Added …" reads like the app's other toasts, with no full stop
}
// Remove at once, with Undo (back in its old place). The Storage object goes only later (dropFiles).
// key is fileKey(): the Storage path, or a path-less link's URL (dropFiles leaves those alone, having nothing in Storage).
const focusAdd = () => { const add = $('#main .files [data-action="file-add"]'); if (add) add.focus({ preventScroll: true }); }; // the × that had focus is gone with its row
function removeFile(coll, id, key) {
  const cur = store[coll][id], files = cur && Array.isArray(cur.files) ? cur.files : [], i = files.findIndex(f => f && fileKey(f) === key); if (i < 0) return;
  const gone = files[i], rest = files.filter((_, j) => j !== i);
  filesBase(coll, id, rest); save(coll, { ...cur, files: rest });
  focusAdd();
  toast(`Removed “${fileName(gone)}”`, { action: { label: 'Undo', run: () => {
    const now = store[coll][id]; if (!now) throw new Error(`its ${SCHEMA[coll].one.toLowerCase()} is gone`);
    const fs = Array.isArray(now.files) ? [...now.files] : []; if (!fs.some(f => f && fileKey(f) === key)) fs.splice(Math.min(i, fs.length), 0, gone);
    filesBase(coll, id, fs); save(coll, { ...now, files: fs }); toast(`“${fileName(gone)}” is back`);
  } } });
  dropFiles([gone]);
}
// A file's Storage object goes once Undo can no longer bring it back (the toast offering it has closed; it stays up while the
// pointer is on it) and no record lists the file: a to-do and the log entry Log it made from it may share one. Each removal goes
// at once into a queue in localStorage (hb.drops: path -> the time it may go), so a page closed inside the Undo window (which
// counts as closing the toast), a device offline or an account signed out still has the object deleted later: on the next start
// once every list is in, when the signal comes back, or when the next removal's toast closes (flushDrops).
// held: the paths whose Undo is still on screen here. A file removed, brought back and removed again belongs to the latest removal
// only, so the first one's toast cannot let it go while the second Undo is still on offer.
const DROPS = 'hb.drops', held = new Map(), dropping = new Set(); let dropMem = {}, dropTimer = 0; // dropMem: the queue where localStorage is refused
const dropQueue = () => { try { const q = JSON.parse(localStorage.getItem(DROPS) || '{}'); if (q && typeof q === 'object') return (dropMem = q); } catch {} return { ...dropMem }; };
const dropWrite = q => { dropMem = q; try { if (Object.keys(q).length) localStorage.setItem(DROPS, JSON.stringify(q)); else localStorage.removeItem(DROPS); } catch {} };
function dropFiles(files) {
  const b = $('#toast .toast-act'), me = {}, paths = files.filter(f => f && typeof f.path === 'string').map(f => f.path); if (!paths.length) return; // b: the Undo just offered
  const at = ms => { const q = dropQueue(), t = Date.now() + ms; for (const p of paths) if (held.get(p) === me) q[p] = t; dropWrite(q); }; // another tab waits as long
  for (const p of paths) held.set(p, me);
  at(6500);
  const wait = () => {
    if (b && b.isConnected && !$('#toast').hidden) { at(3000); setTimeout(wait, 1500); return; }
    at(0); for (const p of paths) if (held.get(p) === me) held.delete(p);
    flushDrops();
  };
  setTimeout(wait, 6500);
}
// Deletes what may go: due, not held, in this household's folder, and listed by no record, judged only once every list has come in
// without failing (synced). One listed again (Undo, or shared with another record) leaves the queue as it is; one Storage cannot
// reach or refuses stays for the next try; one already gone counts as deleted.
function flushDrops() {
  clearTimeout(dropTimer); dropTimer = 0;
  if (!state.user || !navigator.onLine || !COLLS.every(c => synced.has(c))) return;
  const q = dropQueue(), now = Date.now(), mine = `users/${dataUid()}/files/`, used = new Set(COLLS.flatMap(c => list(c).flatMap(d => Array.isArray(d.files) ? d.files.map(f => f && f.path) : [])));
  const settle = (p, t) => { const cur = dropQueue(); if (cur[p] === t) { delete cur[p]; dropWrite(cur); } }; // unless removed again meanwhile
  let next = Infinity;
  for (const [p, t] of Object.entries(q)) {
    if (!p.startsWith(mine) || held.has(p) || dropping.has(p)) continue;
    if (used.has(p)) { settle(p, t); continue; }
    const due = Number(t) || 0; if (due > now) { next = Math.min(next, due); continue; }
    dropping.add(p);
    Promise.resolve().then(() => deleteObject(storageRef(bucket(), p)))
      .then(() => settle(p, t), e => { if (e && e.code === 'storage/object-not-found') settle(p, t); else console.warn(`Couldn't remove ${p} from Storage yet (it stays queued):`, e && (e.code || e.message)); })
      .finally(() => dropping.delete(p));
  }
  if (next < Infinity) dropTimer = setTimeout(flushDrops, Math.max(0, next - now) + 100);
}
addEventListener('pagehide', e => { // the Undo goes with the page: what it held may go now (a page kept for Back keeps its toast)
  if (e.persisted || !held.size) return; const q = dropQueue(), now = Date.now();
  for (const p of held.keys()) if (q[p] != null && q[p] > now) q[p] = now;
  dropWrite(q);
});
addEventListener('online', () => flushDrops());
const takeFiles = inp => { const fs = [...(inp.files || [])]; inp.value = ''; if (fs.length) addFiles(inp.dataset.coll, inp.dataset.id, fs); };
document.addEventListener('click', e => {
  const b = e.target.closest('[data-action^="file-"]'); if (!b) return;
  const a = b.dataset.action;
  // A live update that redraws the page while the picker is open takes this input out of the page, where the change below never
  // hears it: then it answers through its own onchange.
  if (a === 'file-add') { const inp = b.closest('.files').querySelector('[data-files-input]'); inp.onchange = () => { if (!inp.isConnected) takeFiles(inp); }; inp.click(); }
  else if (a === 'file-remove') removeFile(b.dataset.coll, b.dataset.id, b.dataset.file);
  else if (a === 'file-cancel') { // a row still waiting goes at once; one going up goes when its task reports the cancel
    for (const [k, ups] of uploads) for (const u of ups) if (u.key === b.dataset.key) { u.stop = true; if (u.task) u.task.cancel(); else { unrow(k, u); render(); } }
    focusAdd();
  }
});
document.addEventListener('change', e => { if (e.target.matches && e.target.matches('[data-files-input]')) takeFiles(e.target); });
// Drop files on the Files card (desktop). While files are dragged over a page that has one, a drop anywhere else does nothing,
// rather than the browser leaving the app to show the file.
const dragsFiles = e => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files') && !!$('#main .files[data-files]') && !$('dialog[open]');
const dropZone = e => e.target.closest && e.target.closest('#main .files[data-files]');
const unmark = but => { for (const s of document.querySelectorAll('.files.drop')) if (s !== but) s.classList.remove('drop'); };
document.addEventListener('dragover', e => { if (!dragsFiles(e)) return; e.preventDefault(); const z = dropZone(e); e.dataTransfer.dropEffect = z ? 'copy' : 'none'; unmark(z); if (z) z.classList.add('drop'); });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) unmark(null); }); // left the window
document.addEventListener('drop', e => { if (!dragsFiles(e)) return; e.preventDefault(); unmark(null); const z = dropZone(e); if (!z) return; const [coll, id] = z.dataset.files.split('/'); addFiles(coll, id, e.dataTransfer.files); });

// Typical service life in years by kind of thing (appliance-industry and insurer tables); an asset's own 'life' field overrides it.
const LIFE = [
  [/fridge|refrigerator|freezer/i, 13], [/dishwasher/i, 10], [/washer|washing/i, 11], [/dryer/i, 13], [/microwave/i, 9], [/toaster/i, 7], [/\brange\b|oven|stove|cooktop/i, 14],
  [/\btv\b|television|oled|qled/i, 8], [/receiver|amplifier|soundbar/i, 12], [/speaker|subwoofer/i, 20],
  [/water heater/i, 11], [/furnace|boiler/i, 18], [/heat pump|air cond|condenser|mini.?split|\bac\b/i, 15], [/surge protector/i, 7], [/panel|breaker/i, 30],
  [/garage door/i, 12], [/roof/i, 22], [/mower|tractor|snow ?blower/i, 10], [/generator/i, 20], [/router|wifi|modem/i, 5], [/thermostat/i, 10],
  [/\btires?\b|\btyres?\b|wheel set|wheels and tires/i, 6], [/crosstrek|outback|forester|legacy|subaru|\bcar\b|sedan|suv|truck|crossover/i, 15]];
function lifespan(a) {
  if (isPet(a)) return null; // a pet has an age, not a service life
  const t = `${a.name} ${a.type || ''} ${a.make || ''} ${a.area || ''}`; const years = a.life != null && a.life !== '' ? Number(a.life) : (LIFE.find(([re]) => re.test(t)) || [])[1];
  const age = ageOf(a); if (!years || !age) return null;
  const pct = age.days / (years * 365.25);
  return { years, age, pct, text: pct >= 1 ? `past its typical ${years}-year life` : `${age.years} of ~${years} typical years` };
}
const lifeBar = lf => lf ? `<span class="ibar life ${lf.pct >= .8 ? 'soon' : ''}"><i style="width:${Math.min(100, lf.pct * 100).toFixed(0)}%"></i></span>` : '';
const yrs = n => `${n} yr${n === 1 ? '' : 's'}`; const ageText = age => age.years < 1 ? 'under a year' : yrs(age.years);
const lifeLine = a => { const lf = lifespan(a); return lf ? `<div class="tip-line">${lf.pct >= 1 ? `${ageText(lf.age)} old, past its typical ${lf.years}-year life` : `${ageText(lf.age)} old · typical life ~${yrs(lf.years)}`}</div>` : ''; };
// A car's dashboard: the odometer (with a one-line update), what is next, a year of spending and its age.
function ageOf(a) {
  const from = a.born || a.purchased || (/^\d{4}$/.test(String(a.year || '')) ? `${a.year}-07-01` : null); if (!from) return null;
  const days = -daysUntil(from); if (!Number.isFinite(days) || days < 0) return null;
  const f = parseDate(from), t = parseDate(today()); if (!f) return null; // both local midnight, as daysUntil reads them
  const years = t.getFullYear() - f.getFullYear() - (t.getMonth() < f.getMonth() || (t.getMonth() === f.getMonth() && t.getDate() < f.getDate()) ? 1 : 0); // whole years by the calendar, so the count goes up on the birthday itself, not a day or so after
  return { years, days, since: a.born ? `born ${fmtDate(a.born)}` : a.purchased ? `${isPet(a) ? 'here since' : 'bought'} ${fmtDate(a.purchased)}` : isPet(a) ? `born ${a.year}` : `${a.year} model` };
}
function carDash(a) {
  const odo = odometerOf(a.id);
  const next = list('schedule').filter(s => s.asset === a.id).map(s => ({ s, i: dueInfo(s) })).filter(x => x.i.eff != null).sort((p, q) => p.i.eff - q.i.eff)[0];
  const mine = withParts(a.id); const spent = list('log').filter(l => mine.has(l.asset) && (daysUntil(l.date) ?? -Infinity) >= -365).reduce((t, l) => t + (Number(l.cost) || 0), 0);
  const age = ageOf(a);
  const odd = odoOdd(a.id); const w = state.odoWarn && state.odoWarn.id === a.id ? state.odoWarn : null; // w: a new reading held back until confirmed (bad: not a number; said: already announced, so a redraw does not read it out again)
  const oddWhy = odd && esc(`Readings out of order: ${odd.why}. ${odd.id ? 'Open the entry' : "Edit the car's reading"} to fix it.`);
  const oddChip = !odd ? '' : odd.id ? `<a class="chip warn" href="#/log/${odd.id}" title="${oddWhy}">⚠ Out of order · ${fmtDate(odd.on)}</a>` : `<button type="button" class="chip warn" data-action="edit" data-coll="assets" data-id="${a.id}" title="${oddWhy}">⚠ Out of order · ${fmtDate(odd.on)}</button>`;
  return `<div class="tiles car-dash">
    <div class="tile odo"><div class="n">${odo ? miles(odo.miles) : '—'}</div><div class="l">${odo ? `odometer · read ${fmtDate(odo.on)}${odo.estimated ? '' : ` · ~${miles(Math.round(odo.perDay * 365))} mi/yr`}` : 'odometer · no reading yet'}</div>
      ${odd ? `<div class="odo-odd">${oddChip}</div>` : ''}
      <form class="odo-form" data-odo="${a.id}"><input type="text" inputmode="numeric" autocomplete="off" placeholder="${odo ? 'New reading' : 'Reading today'}" aria-label="Odometer reading" value="${w ? esc(String(w.miles)) : ''}"${w ? ' aria-invalid="true" aria-describedby="odo-warn"' : ''}><button class="btn small" type="submit">${w && !w.bad ? 'Save anyway' : 'Update'}</button></form>
      ${w ? `<p class="field-note warn" id="odo-warn"${w.said ? '' : ' role="alert"'}>${esc(w.msg)}</p>` : ''}</div>
    <div class="tile next ${next ? (next.i.eff < 0 ? 'warn' : next.i.eff <= 30 ? 'soon' : '') : ''}"><div class="n small">${next ? esc(next.s.task) : 'Nothing due'}</div><div class="l">next up${next ? ` · ${esc(dueText(next.s)[0])}` : ''}</div></div>
    <div class="tile spent"><div class="n">${money(spent) || '$0'}</div><div class="l">spent, 12 months</div></div>
    <div class="tile age"><div class="n">${age ? (age.years < 1 ? '<1' : age.years) : '—'}</div><div class="l">${age ? `${age.years > 1 ? 'yrs' : 'yr'} old · ${esc(age.since)}` : 'age unknown'}</div></div>
  </div>`;
}

// ----- projects
const commaList = v => (Array.isArray(v) ? v : String(v ?? '').split(',')).map(t => String(t).trim()).filter(Boolean); // tags and services, typed "a, b" or sent as a list
function projects(id) {
  if (id) return projectDetail(id);
  const rows = list('projects').sort((a, b) => ['live', 'active', 'idea', 'parked', 'archived'].indexOf(a.status) - ['live', 'active', 'idea', 'parked', 'archived'].indexOf(b.status) || (a.name > b.name ? 1 : -1));
  return `
    ${head('Projects', { eyebrow: `${rows.length} projects`, actions: btn('+ Project', 'new', 'data-coll="projects"', 'btn primary small') })}
    ${rows.length ? `<div class="grid">${rows.map(p => `<section class="card"><header><h2><a href="#/projects/${p.id}">${esc(p.name)}</a></h2>${chip(p.status)}</header>
      <div style="padding:12px 16px;font-size:14px;color:var(--ink-2)">${esc(p.summary || '')}</div>
      <div style="padding:0 16px 12px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">${webHref(p.liveUrl) ? `<a class="btn small" href="${esc(webHref(p.liveUrl))}" target="_blank" rel="noopener">Open ↗</a>` : ''}${webHref(p.repo) ? `<a class="btn small ghost" href="${esc(webHref(p.repo))}" target="_blank" rel="noopener">Repo</a>` : ''}${commaList(p.tags).map(t => chip(t, 'tag')).join('')}</div></section>`).join('')}</div>`
    : `<div class="card"><div class="empty">No projects yet. Keep each one's live link, repo, the services it runs on and how it was built.</div></div>`}`;
}

function projectDetail(id) {
  const p = store.projects[id];
  if (!p) return head('Not found', { crumbs: `<a href="#/projects">Projects</a>` });
  const props = [['Status', chip(p.status)], ['Started', fmtDate(p.started)], ['Live', webHref(p.liveUrl) ? `<a href="${esc(webHref(p.liveUrl))}" target="_blank" rel="noopener">${esc(String(p.liveUrl).replace(/^https?:\/\//, ''))}</a>` : ''], ['Repo', webHref(p.repo) ? `<a href="${esc(webHref(p.repo))}" target="_blank" rel="noopener">${esc(String(p.repo).replace(/^https?:\/\//, ''))}</a>` : ''], ['Services', esc(commaList(p.services).join(', '))], ['Tags', esc(commaList(p.tags).join(', '))]].filter(([, v]) => v);
  return `
    ${head(esc(p.name), { crumbs: `<a href="#/projects">Projects</a>`, actions: (webHref(p.liveUrl) ? `<a class="btn small" href="${esc(webHref(p.liveUrl))}" target="_blank" rel="noopener">Open ↗</a>` : '') + btn('Edit', 'edit', `data-coll="projects" data-id="${id}"`) })}
    <div class="detail">
      <div>${p.summary ? `<p style="font-size:17px;color:var(--ink-2);margin:0 0 16px">${esc(p.summary)}</p>` : ''}
        <div class="page-body prose">${p.body ? md(p.body) : '<p style="color:var(--ink-3)">No notes yet. Edit to add how it was built, what it depends on, and how to update it.</p>'}${(m => m.length ? `<div class="page-meta">Mentioned in ${m.map(x => `<a href="${esc(x.href)}">${esc(x.name)}</a>`).join(', ')}</div>` : '')(mentionsOf('projects', id))}</div>${filesBlock('projects', p, 'Nothing attached yet: screenshots, a diagram, a receipt. Up to 25 MB each')}</div>
      <aside class="card"><dl class="props">${props.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></aside>
    </div>`;
}

// ----- pages (wiki)
function pages(slug) {
  if (slug) return pageView(slug);
  const f = state.filters.pages || {};
  let rows = list('pages').sort(by('title'));
  if (f.q) rows = rows.filter(p => `${p.title} ${p.body}`.toLowerCase().includes(f.q.toLowerCase()));
  const groups = {};
  for (const p of rows) (groups[p.area || 'General'] ||= []).push(p);
  return `
    ${head('Pages', { eyebrow: 'the wiki', actions: btn('+ Page', 'new', 'data-coll="pages"', 'btn primary small') })}
    <div class="toolbar"><input type="search" placeholder="Search pages" value="${esc(f.q || '')}" data-filter="pages" data-key="q"></div>
    ${rows.length ? `<div class="grid">${Object.entries(groups).map(([area, items]) => `<section class="card"><header><h2>${esc(area)}</h2><span class="more">${items.length}</span></header><ul class="rows">${items.map(p => `<li><a class="t" href="#/pages/${p.slug}">${esc(p.title)}<span class="sub">${esc(String(p.body ?? '').replace(/[#*_\[\]>`]/g, '').split('\n').find(l => l.trim()) || '')}</span></a><span class="m">${pageDate(p)}</span></li>`).join('')}</ul></section>`).join('')}</div>`
    : `<div class="card"><div class="empty">No pages yet. Good first pages: a house overview with shutoff locations, each car's quirks, a list of people you call.</div></div>`}`;
}

function pageView(slug) {
  const p = pageBySlug(slug);
  if (!p) {
    const title = slug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    return `${head(esc(title), { crumbs: `<a href="#/pages">Pages</a>` })}<div class="callout"><p>This page doesn't exist yet.</p>${btn('Create it', 'new', `data-coll="pages" data-title="${esc(title)}" data-slug="${esc(slug)}"`, 'btn primary small')}</div>`;
  }
  const editing = state.editing.page === p.id;
  const backlinks = mentionsOf('pages', p.id); // the links md() draws to this page, from pages, projects and asset notes
  return `
    ${head(esc(p.title), { crumbs: `<a href="#/pages">Pages</a>${p.area ? ' / ' + esc(p.area) : ''}`, actions: editing ? '' : btn('Edit', 'edit-page', `data-id="${p.id}"`, 'btn primary small') + btn('Properties', 'edit', `data-coll="pages" data-id="${p.id}"`) })}
    ${editing ? `<div class="md-editor"><textarea id="page-editor" spellcheck="true">${esc(p.body || '')}</textarea>
        <div class="bar">${btn('Save', 'save-page', `data-id="${p.id}"`, 'btn primary small')}${btn('Cancel', 'cancel-page', '', 'btn small')}<span class="hint">Markdown. Link to another page with [[Page title]]. Ctrl+Enter saves.</span></div></div>`
      : `<div class="page-body"><div class="prose">${p.body ? md(p.body) : '<p style="color:var(--ink-3)">Empty page. Click Edit to write it.</p>'}</div>
        <div class="page-meta">Updated ${new Date(p.updated).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}${backlinks.length ? ` · Linked from ${backlinks.map(b => `<a href="${esc(b.href)}">${esc(b.name)}</a>`).join(', ')}` : ''}</div></div>`}`;
}

// ----- generic detail for log / schedule / todos
function detail(coll, id) {
  const d = store[coll][id];
  const s = SCHEMA[coll];
  if (!d) return head('Not found', { crumbs: `<a href="#/${coll}">${s.many}</a>` });
  const title = d[s.title];
  // Leave out a row that repeats what the page already shows: a game's Metacritic page is the header's button, and a jar's printed
  // best-by date is in its Status (a jar that is out says only "out", so it keeps the row)
  const st = coll === 'spices' && spiceState(d), dup = f => (coll === 'games' && f.k === 'metacritic' && /^https?:\/\//i.test(d.metacritic || '')) || (st && f.k === 'bestBy' && st.printed && st.k !== 'out');
  const rows = s.fields.filter(f => f.k !== s.title && f.t !== 'md' && !dup(f) && d[f.k] !== undefined && d[f.k] !== '' && d[f.k] !== null && !Number.isNaN(d[f.k]) && !(f.t === 'tags' && !gameList(d, f.k).length)).map(f => {
    let v = d[f.k];
    if (f.show) v = f.show(v); else if (f.t === 'tags') v = `<span class="chips">${gameList(d, f.k).map(x => `<span class="chip">${esc(x)}</span>`).join(' ')}</span>`; else if (f.t === 'asset') v = assetLink(v) || '<span class="m">deleted asset</span>'; else if (f.t === 'date') v = fmtDate(v); else if (f.k === 'cost') v = money(v, true) || esc(v); else if (['mileage', 'everyMiles', 'lastMiles'].includes(f.k)) v = finiteOf(v) == null ? esc(v) : miles(v) + ' mi'; else if (f.t === 'select') v = chip(v); else v = esc(v); // a junk cost or mileage ('$45', '45,000') as it is stored, so Edit can put it right
    return [f.dl || f.l.replace(/ *\([^)]*\)$/, ''), v, f.k]; // its page's label: the editor's, without the hint in brackets ('Cost ($)' is Cost), or dl; and its field
  });
  if (coll === 'schedule') { // Every, Unit and Or every (miles) read as one line, as the Schedule row says it ("every month or 6,000 mi")
    const ivl = new Set(['every', 'unit', 'everyMiles']), at = rows.findIndex(r => ivl.has(r[2]));
    if (at >= 0) rows.splice(0, rows.length, ...rows.map((r, i) => i === at ? ['Interval', esc(intervalText(d))] : r).filter(r => !ivl.has(r[2]))); // in the first one's place
    const [lbl, cls] = dueText(d); rows.unshift(['Due', `<span class="${cls}">${esc(lbl)}</span>`]); if (d.schedule === undefined && d.asset && isCar(store.assets[d.asset])) { const odo = odometerOf(d.asset); rows.push(['Odometer', odo ? `${miles(odo.miles)} mi · ${fmtDate(odo.on)}` : 'no reading yet']); } }
  if (coll === 'spices') { const [lbl, cls] = spiceLabel(d); rows.unshift(['Status', `<span class="${cls}">${esc(lbl)}</span>`]); }
  if (coll === 'log' && d.schedule && store.schedule[d.schedule]) rows.push(['From task', `<a href="#/schedule/${d.schedule}">${esc(store.schedule[d.schedule].task)}</a>`]);
  if (coll === 'todos' && d.status === 'done' && parseDate(d.doneOn)) rows.splice(rows.findIndex(r => r[0] === 'Status') + 1, 0, ['Done on', esc(fmtDate(d.doneOn))]);
  const logged = coll === 'todos' && d.status === 'done' && store.assets[d.asset] && todoEntry(d); if (logged) rows.push(['Logged', `<a href="#/log/${logged.id}">${esc(fmtDate(logged.date) || 'Log entry')}</a>`]); // see logTodo
  const notes = d.notes || d.body;
  const extra = coll === 'games' ? (/^https?:\/\//i.test(d.metacritic || '') ? `<a class="btn small" href="${esc(d.metacritic)}" target="_blank" rel="noopener">Metacritic ↗</a>` : '') : coll === 'spices' ? spiceBtns(d) : coll === 'schedule' ? (noBasis(d) ? btn('Set last done…', 'baseline', `data-id="${id}"`, 'btn small') : '') + btn('Mark done…', 'complete-sheet', `data-id="${id}"`, 'btn primary small') : coll === 'todos' && d.status !== 'done' ? btn('Mark done', 'toggle-todo', `data-id="${id}"`, 'btn primary small') : coll === 'todos' && store.assets[d.asset] && !logged ? btn('Log it…', 'todo-log', `data-id="${id}" title="Add this work to the log"`) : '';
  return `
    ${head(esc(title), { crumbs: `${pager(coll, id)}<a href="#/${coll}">${s.many}</a>`, actions: extra + btn('Edit', 'edit', `data-coll="${coll}" data-id="${id}"`) + btn('Duplicate', 'duplicate', `data-coll="${coll}" data-id="${id}"`) })}
    <div class="detail">
      <div>${notes ? `<div class="page-body prose">${md(notes)}</div>` : `<p class="no-notes">No notes yet. ${btn('+ Add notes', 'edit-notes', `data-coll="${coll}" data-id="${id}"`)}</p>`}${['schedule', 'spices', 'games'].includes(coll) ? '' : filesBlock(coll, d, { meds: 'Nothing attached yet: the prescription label, a pharmacy receipt, the vet\'s instructions. Up to 25 MB each', log: isPet(store.assets[d.asset]) ? 'Nothing attached yet: the invoice, the visit summary, lab results. Up to 25 MB each' : 'Nothing attached yet: the receipt or invoice, a photo of the work. Up to 25 MB each', todos: 'Nothing attached yet: a photo of the problem, a quote. Up to 25 MB each' }[coll])}</div>
      <aside class="card"><dl class="props">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl></aside>
    </div>`;
}
// A list page's records in the order it shows them, its filters included: read off the page's own links, so stepping cannot drift
// from the list whatever its sort or grouping (log newest first, undated last; schedule soonest due first; to-dos open by due
// date, then done). A record the filter hides (opened from Home or the finder) steps through the unfiltered list instead.
function listOrder(coll, id) {
  const page = { log, schedule, todos, spices, games }[coll]; if (!page) return [];
  const ids = () => [...new Set(Array.from(page().matchAll(new RegExp(`href="#/${coll}/([^"]+)"`, 'g')), m => m[1]))]; // the rows' links (href, data-row-href) only: a note's text is escaped, so a link written in it never counts
  let out = ids(); if (out.includes(id)) return out;
  const f = state.filters[coll]; state.filters[coll] = {}; try { out = ids(); } finally { state.filters[coll] = f; }
  return out;
}
// Previous / Next for a log, task or to-do page, in its list's order; [ and ] do the same from the keyboard.
function pager(coll, id) {
  const ids = listOrder(coll, id), i = ids.indexOf(id); if (i < 0 || ids.length < 2) return '';
  const step = (k, rel, label) => k && store[coll][k] ? `<a class="btn tiny" href="#/${coll}/${esc(k)}" rel="${rel}" data-step="${rel}" title="${rel === 'prev' ? 'Previous' : 'Next'}: ${esc(store[coll][k][SCHEMA[coll].title] || '')} (key ${rel === 'prev' ? '[' : ']'})">${label}</a>` : `<span class="btn tiny" role="link" aria-disabled="true">${label}</span>`;
  return `<nav class="pager" aria-label="Step through ${SCHEMA[coll].many.toLowerCase()}">${step(ids[i - 1], 'prev', '‹ Prev')}<span class="pos">${i + 1} / ${ids.length}</span>${step(ids[i + 1], 'next', 'Next ›')}</nav>`;
}
document.addEventListener('keydown', e => {
  if ((e.key !== '[' && e.key !== ']') || e.metaKey || (e.ctrlKey && !e.altKey) || /input|textarea|select/i.test(e.target.tagName) || e.target.isContentEditable || document.querySelector('dialog[open]')) return; // a bracket typed with AltGr (Ctrl+Alt) or Option counts
  const a = document.querySelector(`#main .pager [data-step="${e.key === '[' ? 'prev' : 'next'}"]`); if (a) { e.preventDefault(); a.click(); }
});
// Duplicate: the editor opens as a new record holding this one's details. A log entry is dated today and drops its odometer reading
// (an old reading dated today would put the car's odometer backwards) and its task link (the copy did not roll the task, and it gets
// no "Counts as" either, which would offer to); a task starts with no last-done date or mileage; a to-do starts open. Saving goes
// to the new copy. Files stay with the original: a copy is usually another round of the job, and this one's photos and receipts
// are not its (sharing them would be safe, as dropFiles keeps a Storage object while any record lists it; Log it does share).
document.addEventListener('click', e => {
  const el = e.target.closest('[data-action="duplicate"]'); const coll = el && el.dataset.coll, d = coll && store[coll] && store[coll][el.dataset.id]; if (!d) return;
  const { id, created, updated, files, ...copy } = d;
  if (coll === 'log') { copy.date = today(); delete copy.mileage; delete copy.schedule; }
  if (coll === 'schedule') { delete copy.lastDone; delete copy.lastMiles; }
  if (coll === 'todos') { copy.status = 'open'; delete copy.doneOn; }
  openEditor(coll, copy); const cf = $('#counts-field'); if (cf) cf.remove(); // the _after below would take the place of its roll
  $('#editor-title').textContent = `Duplicate ${SCHEMA[coll].one.toLowerCase()}`;
  $('#editor')._after = saved => { toast(`${SCHEMA[coll].one} saved`); location.hash = `#/${coll}/${saved.id}`; };
});

// ----- settings
// The browser bar takes the page's colour. With the system theme the two theme-color metas follow it by their media queries; a theme
// chosen in Appearance sets both to that theme's background, read from the page so it follows the CSS (on a change and at start-up).
// index.html's inline script has already done the start-up one and kept each meta's own colour in data-sys.
const themeMetas = [...document.querySelectorAll('meta[name="theme-color"]')].map(m => [m, m.dataset.sys || m.content]);
const syncThemeColor = () => { const bg = document.documentElement.dataset.theme && getComputedStyle(document.body).backgroundColor; for (const [m, sys] of themeMetas) m.content = bg || sys; };
function settings() {
  const counts = COLLS.map(c => `<li><a class="t" href="#/${c}">${SCHEMA[c].many}</a><span class="m">${list(c).length}</span></li>`).join('');
  const theme = document.documentElement.dataset.theme || 'system';
  return `
    ${head('Settings', { eyebrow: 'this account' })}
    <div class="grid top">
      <section class="card"><header><h2>Appearance</h2></header><div style="padding:14px 16px"><div class="seg" role="group" aria-label="Theme">${[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([t, l]) => `<button type="button" aria-pressed="${theme === t}" data-action="theme" data-value="${t}">${l}</button>`).join('')}</div></div></section>
      <section class="card"><header><h2>Backup</h2></header><div style="padding:14px 16px;display:grid;gap:10px">
        <p style="margin:0;color:var(--ink-2);font-size:14px">Everything syncs to your account. Export a JSON copy now and then anyway: every list and the map layout, and it restores with Import.</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap">${btn('Export JSON', 'export')}<label class="btn small" tabindex="0">Import JSON<input type="file" accept="application/json" data-action="import" hidden></label></div></div></section>
      <section class="card"><header><h2>What's stored</h2></header><ul class="rows">${counts}</ul></section>
      <section class="card"><header><h2>Starter content</h2></header><div style="padding:14px 16px;display:grid;gap:10px"><p style="margin:0;color:var(--ink-2);font-size:14px">Adds a typical house schedule and a how-to page. Skips anything with the same name that already exists.</p><div class="row">${btn('Add starter content', 'seed')}</div></div></section>
      <section class="card keys-card"><header><h2>Keyboard</h2></header><div style="padding:14px 16px;display:grid;gap:10px"><p style="margin:0;color:var(--ink-2);font-size:14px">Search, add and go to any section from the keyboard. Press <kbd>?</kbd> anywhere for the list.</p><div class="row">${btn('Keyboard shortcuts', 'keys', 'aria-haspopup="dialog"')}</div></div></section>
      <section class="card"><header><h2>Help</h2></header><div style="padding:14px 16px;display:grid;gap:10px"><p style="margin:0;color:var(--ink-2);font-size:14px">How Home Base works, and how to <a href="#/help/connect">connect your AI agent</a>.</p><div class="row"><a class="btn small" href="#/help">Open help</a></div></div></section>
      ${accountCard()}
    </div>`;
}
// Settings › Account: who is signed in, and the only Sign out (on every screen size; the sidebar no longer carries one).
function accountCard() {
  const u = state.user, name = u.displayName || '', email = u.email || '', first = (name || email || '?').trim()[0] || '?';
  return `<section class="card"><header><h2>Account</h2></header><div class="account">
    <div class="who-line"><span class="avatar" aria-hidden="true">${esc(first.toUpperCase())}</span><div class="t"><b>${esc(name || email || 'Signed in')}</b>${name && email ? `<span class="m">${esc(email)}</span>` : ''}</div></div>
    <p>One shared household logbook, readable only by the accounts on its access list.</p>
    <div class="row">${btn('Sign out', 'signout')}</div></div></section>`;
}
document.addEventListener('click', e => { if (!e.target.closest('[data-action="signout"]')) return; history.replaceState(null, '', location.pathname + location.search); state.route = parseHash(); document.title = 'Home Base'; signOut(auth); }); // the sign-in page is no Settings page, and the next sign-in starts at Home

// ----- help
// #/help is the guide; #/help/connect, connecting an AI agent, has an address of its own so it can be sent to someone. Neither needs
// the data, so render() shows them without waiting for it. The tools and the sign-in described here are remote/src (tools.ts, index.ts).
const MCP_URL = 'https://homebase-mcp.dhumphre.workers.dev/mcp';
const copyBlock = (id, what, text) => `<div class="help-copy"><pre><code id="help-${id}">${esc(text)}</code></pre>${btn('Copy', 'copy', `data-copy="help-${id}" data-what="${what}" aria-label="Copy ${what}"`, 'btn tiny')}</div>`;
const helpCard = (title, body) => `<section class="card"><header><h2>${title}</h2></header><div class="prose help-body">${body}</div></section>`;
function help(id) { return id === 'connect' ? helpConnect() : helpHome(); }
function helpHome() {
  return `
    ${head('Help', { eyebrow: 'how it works' })}
    <a class="card help-lead" href="#/help/connect"><b>Connect your AI agent</b><span>Let Claude, or another agent, read and update this logbook for you: “I changed the furnace filter today.”</span></a>
    <div class="grid top">
      ${helpCard('Start here', `<ol>
        <li><b>Add your things.</b> Press <b>+ New</b> (the round + on a phone) and add an <a href="#/assets">asset</a> for anything you maintain: the furnace, a car, the mower.</li>
        <li><b>Say what recurs.</b> On an asset, <b>+ Schedule</b> adds a task such as “Change filter, every 3 months”.</li>
        <li><b>Mark it done.</b> That writes the log entry and sets the next due date.</li></ol>
        <p>New logbook? <a href="#/settings">Settings</a> can add a typical house schedule to begin from.</p>`)}
      ${helpCard('What goes where', `<ul>
        <li><a href="#/schedule">Schedule</a>: upkeep that comes round again</li>
        <li><a href="#/todos">To-dos</a>: one-off work still to do</li>
        <li><a href="#/log">Log</a>: work that was done, with its <a href="#/costs">costs</a></li>
        <li><a href="#/assets">Assets</a>: the things themselves, with specs, serials and files</li>
        <li><a href="#/sell">To Sell</a>: things you are getting rid of, with condition, asking price and where they are listed. Set <b>For sale</b> in an asset's editor, or add one from To Sell. Once it is <b>Sold</b> it leaves the map and its scheduled tasks stop coming due; both come back if the sale falls through</li>
        <li><a href="#/map">Map</a>: the house drawn room by room, and where each asset is. Small things with no spot of their own (a hose, a tarp, spares) can be kept in a room's storage instead: set <b>In the room</b> in the asset's editor, or <b>Put in storage</b> on the map. The map's list shows them under the room</li>
        <li><a href="#/spices">Spices</a>: the jars, when they expire and what to buy</li>
        <li>Pets: add each one under <a href="#/assets">Assets</a> with the area Pets. Its page holds its medications, vet visits, care schedule and files (records, vaccine certificates, lab results); a cat with a coat chosen walks the <a href="#/map">map</a></li>
        <li><a href="#/projects">Projects</a> and <a href="#/pages">Pages</a>: longer notes; link them with <code>[[Title]]</code></li>
        <li><a href="#/games">Game Shelf</a>: the games you own, where you own them, and their Metacritic scores. It keeps to itself: Search and Home leave it out, and <b>+ New</b> adds a game only from the shelf</li></ul>`)}
      ${helpCard('Cars', `<p>A car task can repeat by months, by miles, or both, and comes due at whichever is first. Home Base estimates the miles from your odometer readings, so add one now and then. To get estimates, a task needs its <b>Last done at (mi)</b>.</p>`)}
      ${helpCard('Finding things', `<p>Press <kbd>Ctrl</kbd> <kbd>K</kbd> (<kbd>⌘</kbd> <kbd>K</kbd> on a Mac), or use Search, to look through everything but the Game Shelf, which has a search of its own. <kbd>?</kbd> lists every keyboard shortcut.</p>`)}
      ${helpCard('Offline, undo and backup', `<p>With no signal the logbook still opens, and your changes sync when you are back online. Uploading files needs a connection.</p><p>After a delete, the message at the bottom offers <b>Undo</b> for a few seconds. For a lasting copy, use <b>Export JSON</b> in <a href="#/settings">Settings</a>; it does not include the attached photos and files themselves.</p>`)}
    </div>`;
}
function helpConnect() {
  const email = (state.user && state.user.email) || '';
  const acc = (key, title, body, open) => `<details class="card help-acc" data-keep="help:${key}" ${open ? 'open' : ''}><summary>${title}</summary><div class="prose help-body">${body}</div></details>`;
  const json = k => JSON.stringify({ [k]: { homebase: k === 'servers' ? { type: 'http', url: MCP_URL } : { url: MCP_URL } } }, null, 2);
  return `
    ${head('Connect your AI agent', { crumbs: '<a href="#/help">Help</a> / Connect' })}
    <div class="help-col">
      <p class="help-intro">Once connected, you can talk to your agent instead of filling in forms. It works with any agent that supports remote MCP servers with OAuth sign-in. There is no key or password to copy: you sign in with Google.</p>
      ${helpCard('Your connector address', `${copyBlock('url', 'Address', MCP_URL)}<p>The address is the same for everyone. What an agent can open depends on the Google account you sign in with${email ? `: use <b>${esc(email)}</b>` : ''}.</p>`)}
      <h2 class="help-h">Set it up</h2>
      ${acc('claude', 'Claude (web, desktop and phone)', `<ol>
        <li>On a computer, open <a href="https://claude.ai/customize/connectors" target="_blank" rel="noopener">Customize › Connectors</a>.</li>
        <li>Choose <b>+ Add</b>, then <b>Add custom connector</b>.</li>
        <li>Name it <b>Home Base</b>, paste the address above and choose <b>Continue</b>.</li>
        <li>Continue past the detected sign-in settings. If asked, pick <b>Sign in now</b> and <b>Use Claude’s published identity</b>, then <b>Add</b>.</li>
        <li>Choose <b>Allow and sign in</b>, then your Google account.</li>
        <li>In a chat, turn it on under <b>+ › Connectors</b>.</li></ol>
        <p>It then works in Claude’s phone app too. The free plan allows one custom connector; on Team and Enterprise an owner adds it first, under Organization settings.</p>`, true)}
      ${acc('code', 'Claude Code', `<p>Run this in a terminal (<code>--scope user</code> makes it available in every folder):</p>${copyBlock('code', 'Command', `claude mcp add --scope user --transport http homebase ${MCP_URL}`)}<p>Then start <code>claude</code>, type <code>/mcp</code>, pick <b>homebase</b> and sign in. If you already added Home Base in Claude, check <code>/mcp</code> first: it may be listed there already.</p>`)}
      ${acc('chatgpt', 'ChatGPT', `<p>Custom servers depend on your plan and are set up on the web, not in the phone app. Business, Enterprise and Edu support them fully (an admin may have to add it); OpenAI describes Pro as read-only.</p><ol>
        <li>Open <a href="https://chatgpt.com/plugins" target="_blank" rel="noopener">Plugins</a>, choose the plus button, then <b>Add custom MCP server</b>.</li>
        <li>Name it <b>Home Base</b>, paste the address as <b>Server URL</b> and set authentication to <b>OAuth</b>.</li>
        <li>Accept the notice, choose <b>Create as a plugin</b> and install it.</li>
        <li>Start a new chat and type <b>@</b> to select it.</li></ol>`)}
      ${acc('cursor', 'Cursor', `<p>Put this in <code>~/.cursor/mcp.json</code> (merge it if the file exists), then sign in when Cursor asks:</p>${copyBlock('cursor', 'Settings', json('mcpServers'))}`)}
      ${acc('vscode', 'VS Code (Copilot)', `<p>From the Command Palette run <b>MCP: Add Server</b>, choose <b>HTTP</b>, paste the address and name it <b>homebase</b>. Or add this to <code>mcp.json</code>:</p>${copyBlock('vscode', 'Settings', json('servers'))}`)}
      ${acc('other', 'Another agent', `<p>Look for “remote MCP server” or “custom connector”. Choose <b>Streamable HTTP</b> and <b>OAuth</b>, paste the address, and leave any client ID, secret or key empty.</p>`)}
      <p class="help-note">These apps move their menus around; if a step does not match, look for “MCP” or “connectors” in the app’s settings.</p>
      ${helpCard('Try saying', `<ul>
        <li>“What’s overdue at the house?”</li>
        <li>“I changed the furnace filter today, it cost $18.”</li>
        <li>“The car is at 48,200 miles.”</li>
        <li>“Remind me to clean the gutters by November 1.”</li>
        <li>“We’re low on cumin.”</li>
        <li>“Add a water heater to the garage, installed in 2021, and flush it every year.”</li></ul>
        <p>For a reminder it adds a to-do with that date; Home Base sends no notifications.</p>`)}
      ${helpCard('What it can do', `<p>Once connected, an agent can read your records, add and change them, delete them, edit the map, and change who has access. It cannot see other people’s logbooks, and it cannot undo a delete, so keep your app’s approval prompts on for deletes and for access changes.</p>
        <p>What it reads goes to the company that makes your agent. Attached files are not opened, but their names and download links are part of the record, and a link opens for whoever has it.</p>
        <p>The connector takes “today” as Pacific time; elsewhere, give the date when it matters.</p>`)}
      ${helpCard('If it doesn’t work', `<ul>
        <li><b>“Not on the household list”</b>: you picked a different Google account, or this one has not been added. Connect again and choose the right one. If you were invited to a logbook of your own, sign in to this site once first.</li>
        <li><b>Connected, but the agent ignores it</b>: turn the connector on for that chat, and say “in Home Base”.</li>
        <li><b>It stopped working</b>: disconnect and connect again in your agent’s settings.</li>
        <li><b>To disconnect</b>: remove it in your agent’s settings. Nothing in the logbook changes.</li></ul>`)}
    </div>`;
}

// ---------------------------------------------------------------- map
// Rooms live in one document (map/layout); each asset carries its own map position {floor, x, y}.
const MAP_W = 1200, MAP_H = 800, SNAP = 10;
const mapState = { floor: null, mode: 'view', view: 'iso', selected: null, thing: null, placing: null, tool: null, drag: null, gesture: null, pendingRender: false, hover: null, cam: null, focus: null, sel: null, labels: null, list: 'all', help: false };
try { const v = localStorage.getItem('hb.mapview'); if (v === 'plan' || v === 'iso') mapState.view = v; } catch {}
try { const v = localStorage.getItem('hb.maplabels'); if (v === '1' || v === '0') mapState.labels = v === '1'; if (localStorage.getItem('hb.maplist') === 'attention') mapState.list = 'attention'; } catch {}
// Room names on the drawing: Plan only, printed on the sheet, on unless turned off. The 3D drawing has none floating over it: a room's
// name shows in the corner when it is pointed at, tapped or zoomed into (editing the layout still names every room on its floor).
const labelsOn = () => mapState.view === 'plan' && (mapState.labels ?? true);
// From this width the list is a rail beside the drawing and the title block stands on it (styles.css says the same); crossing it
// redraws the map, since the plan's strip for the title block is in its viewBox
const MAP_RAIL = '(min-width: 1360px)';
matchMedia(MAP_RAIL).addEventListener('change', () => { if (state.user && state.route && state.route.view === 'map') { mapState.reclear = true; render(); } }); // reclear: an open card leaving the rail floats on the drawing, so the camera clears it (bindMap)
function mapData() {
  const m = store.map || {};
  // windows: on outside walls, shaped like doors; north: the compass bearing the top of the plan faces (0, north), for the sun
  return { floors: m.floors && m.floors.length ? m.floors : [{ id: 'main', name: 'Main floor' }], rooms: m.rooms || [], doors: m.doors || [], windows: m.windows || [], north: m.north || 0, bg: m.bg || {} };
}
function floorName(id) { const f = mapData().floors.find(f => f.id === id); return f ? f.name : ''; }
function roomAt(pos) { return mapData().rooms.find(r => r.floor === pos.floor && pos.x >= r.x && pos.x <= r.x + r.w && pos.y >= r.y && pos.y <= r.y + r.h) || null; }
// A component is either assigned to a room (map:{floor, room}) and laid out automatically, or pinned by hand (map:{floor, x, y}).
function assetRoom(a) { if (!a || !a.map) return null; if (a.map.room) return mapData().rooms.find(r => r.floor === a.map.floor && roomKey(r) === a.map.room) || null; return a.map.x != null ? roomAt(a.map) : null; }
// A room's storage: small things with no place of their own on the drawing (a hose, a tarp, a spare part) keep their room as
// map.room with map.stored set. They are not drawn or laid out (resolvePlaced passes them over); the map's list shows them under
// their room, folded, and their page says where they are kept. Anything installed in one goes along with it, as parts do.
const isStored = a => !!(a && a.map && a.map.stored && a.map.room);
const storedOn = floorId => list('assets').filter(a => isStored(a) && a.map.floor === floorId && !hostOf(a) && !goneWith(a));
function roomValue(a) { if (!a || !a.map) return ''; if (a.map.room) return `${a.map.floor}|${a.map.room}`; const r = assetRoom(a); return r ? `${r.floor}|${roomKey(r)}` : ''; }
function roomOptions(cur) {
  const m = mapData(); const seen = new Set(); const opts = [];
  for (const f of m.floors) for (const r of m.rooms.filter(r => r.floor === f.id).sort(by('name'))) { const v = `${f.id}|${roomKey(r)}`; if (seen.has(v)) continue; seen.add(v); opts.push(`<option value="${esc(v)}" ${cur === v ? 'selected' : ''}>${esc(r.name)}${r.kind === 'outdoor' ? ' (outdoor)' : ''}${m.floors.length > 1 ? ` · ${esc(f.name)}` : ''}</option>`); }
  return `<option value="">— not on the map —</option>${opts.join('')}`;
}
// Where every component on a floor stands: hand-placed ones as stored; room-assigned ones packed to scale in rows from the back-left
// corner of the room (biggest piece first, biggest things first), the way appliances line a wall and cars fill a drive.
function resolvePlaced(floorId) {
  const m = mapData(); const rooms = m.rooms.filter(r => r.floor === floorId); const groups = roomGroups(rooms);
  const out = [], byRoom = new Map();
  for (const a of list('assets')) {
    if (!a.map || a.map.floor !== floorId || hostOf(a) || isStored(a) || goneWith(a)) continue; // in a room's storage: listed with the room (storedOn), not drawn; sold: gone
    if (a.map.room) { if (!byRoom.has(a.map.room)) byRoom.set(a.map.room, []); byRoom.get(a.map.room).push(a); }
    else if (a.map.x != null) out.push({ a, shape: assetShape(a, roomAt(a.map)), x: a.map.x, y: a.map.y, auto: false });
  }
  for (const [k, items] of byRoom) {
    const group = groups.get(k);
    if (!group) { items.forEach(a => out.push({ a, shape: assetShape(a), x: null, y: null, auto: true, lost: true })); continue; }
    const pieces = [...group].sort((p, q) => q.w * q.h - p.w * p.h); const gap = 8, pad = 10;
    const queue = items.map(a => ({ a, shape: assetShape(a, pieces[0]) })).sort((p, q) => q.shape.w * q.shape.d - p.shape.w * p.shape.d || String(p.a.name).localeCompare(String(q.a.name)));
    let i = 0;
    for (const r of pieces) {
      let cx = r.x + pad, cy = r.y + pad, rowH = 0;
      while (i < queue.length) {
        const { a, shape } = queue[i];
        if (cx > r.x + pad && cx + shape.w > r.x + r.w - pad) { cx = r.x + pad; cy += rowH + gap; rowH = 0; }
        if (cy > r.y + pad && cy + shape.d > r.y + r.h - pad) break; // this piece is full
        out.push({ a, shape, x: Math.round(cx + shape.w / 2), y: Math.round(cy + shape.d / 2), auto: true });
        cx += shape.w + gap; rowH = Math.max(rowH, shape.d); i++;
      }
      if (i >= queue.length) break;
    }
    for (; i < queue.length; i++) { const r = pieces[0]; out.push({ a: queue[i].a, shape: queue[i].shape, x: Math.round(r.x + r.w / 2 + (i % 3) * 6), y: Math.round(r.y + r.h / 2 + (i % 3) * 6), auto: true, crowded: true }); }
  }
  if (out.some(p => p.shape.wall && p.x != null)) { const walls = wallPieces(rooms.filter(r => r.kind !== 'outdoor'), []); for (const p of out) if (p.shape.wall && p.x != null) hangOnWall(p, walls); }
  return out;
}
// A TV whose type says it hangs on the wall goes flat against the wall behind it, when one stands within a foot or so of its back
// (or a little into it), and is drawn hung there (shape.mount: that wall's height and thickness; objectFaces). With none, it stands.
function hangOnWall(p, walls) {
  const { w, d, facing } = p.shape, ns = facing === 's' || facing === 'n', sgn = facing === 's' || facing === 'e' ? 1 : -1, back = ns ? p.y - sgn * d / 2 : p.x - sgn * w / 2; let best = null;
  for (const q of walls) {
    if (q.horiz !== ns) continue; const along = ns ? p.x : p.y, ends = ns ? [q.x0, q.x1] : [q.y0, q.y1]; if (along < Math.min(...ends) || along > Math.max(...ends)) continue;
    const face = (ns ? q.y0 : q.x0) + sgn * q.t / 2, gap = (back - face) * sgn; // how far its back stands out from the wall's face
    if (gap >= -q.t && gap <= 14 && (!best || Math.abs(gap) < Math.abs(best.gap))) best = { q, face, gap };
  }
  if (!best) return;
  if (ns) p.y = best.face + sgn * d / 2; else p.x = best.face + sgn * w / 2;
  p.shape = { ...p.shape, mount: { h: best.q.h, t: best.q.t } };
}
const WORST = ['over', 'soon', 'todo', 'ok', 'none'];
// Per room: how many components and the worst status among them, for the badge under the room name.
function roomSummary(placed, rooms) {
  const out = new Map();
  for (const p of placed) { const r = p.a.map.room ? rooms.find(x => roomKey(x) === p.a.map.room) : roomAt({ floor: p.a.map.floor, x: p.x, y: p.y }); if (!r) continue; const k = roomKey(r); const cls = assetStatusDeep(p.a.id).cls; const cur = out.get(k) || { n: 0, cls: 'none' }; cur.n++; if (WORST.indexOf(cls) < WORST.indexOf(cur.cls)) cur.cls = cls; out.set(k, cur); }
  return out;
}
const onWall = (d, r) => d.dir === 'h' ? (r.y === d.y || r.y + r.h === d.y) && d.x > r.x && d.x < r.x + r.w : (r.x === d.x || r.x + r.w === d.x) && d.y > r.y && d.y < r.y + r.h;
// The room a window looks out of, and which way out is on the plan (nx, ny): an indoor room on one side of it all along it and
// nothing indoors on the other. null: the window is on no outside wall (a room drawn against it, or its room gone).
function windowRoom(rooms, wn) {
  const ins = rooms.filter(r => r.floor === wn.floor && r.kind !== 'outdoor'), h = wn.dir === 'h', along = [-wn.w / 2 + 2, 0, wn.w / 2 - 2];
  const at = (s, k) => { const x = h ? wn.x + s : wn.x + k, y = h ? wn.y + k : wn.y + s; return ins.find(r => x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h) || null; };
  for (const k of [-1, 1]) {
    const inside = along.map(s => at(s, -2 * k)); if (!inside.every(r => r && roomKey(r) === roomKey(inside[1])) || along.some(s => at(s, 2 * k))) continue;
    return { room: inside[1], nx: h ? 0 : k, ny: h ? k : 0 };
  }
  return null;
}
// When no piece of a room is left on a floor, the components assigned to it go back to the unplaced list rather than vanishing
// (entry: the undo step that took the room, so undoing it puts them back too).
async function unplaceLost(floor, key, entry = null) {
  if (mapData().rooms.some(r => r.floor === floor && roomKey(r) === key)) return;
  for (const a of list('assets')) if (a.map && a.map.floor === floor && a.map.room === key) { if (entry) (entry.assets ||= []).push({ id: a.id, map: a.map }); await save('assets', { ...a, map: null }); }
}
// Undo for the layout editor, in memory for this visit: each step holds the layout from before it (rooms, doors, floors and
// images, each object copied) and/or the map positions things had before it, newest last, at most 20. Ctrl+Z and the toolbar's
// Undo take back the newest; a toast's Undo takes back its own step (and any made after it).
const mapUndo = [];
const lastUndo = () => mapUndo[mapUndo.length - 1] || null;
const copyMap = m => ({ floors: m.floors.map(f => ({ ...f })), rooms: m.rooms.map(r => ({ ...r })), doors: m.doors.map(d => ({ ...d })), windows: m.windows.map(w => ({ ...w })), north: m.north, bg: { ...m.bg } });
function pushUndo(step) { mapUndo.push({ floor: mapState.floor, ...step }); if (mapUndo.length > 20) mapUndo.shift(); return lastUndo(); }
let undoShown = null; // the step the toast on screen offers, and that toast's text, so taking the step back another way (Ctrl+Z) takes the offer down
const undoToast = (msg, step = lastUndo()) => { toast(msg, step ? { action: { label: 'Undo', run: () => undoMap(step) } } : false); undoShown = step && { step, el: $('#toast').firstChild }; };
async function undoMap(step = null) {
  if (step && !mapUndo.includes(step)) return; // taken back already
  if (!mapUndo.length) { toast('Nothing to undo'); return; }
  let map = null, floor = null; const places = new Map(), popped = [];
  while (mapUndo.length) { const s = mapUndo.pop(); popped.push(s); if (s.map) map = s.map; floor = s.floor; for (const p of s.assets || []) places.set(p.id, p.map); if (!step || s === step) break; } // oldest wins
  if (undoShown && popped.includes(undoShown.step) && $('#toast').firstChild === undoShown.el) $('#toast').hidden = true; // its Undo would do nothing now
  if (floor && (map || mapData()).floors.some(f => f.id === floor)) mapState.floor = floor; // back to the floor the step was made on
  if (map && !map.rooms.some(r => r.id === mapState.selected)) mapState.selected = null;
  const saving = map ? [saveMap(map, { undo: false })] : [];
  for (const [id, was] of places) { const a = store.assets[id]; if (a) saving.push(save('assets', { ...a, map: was || null })); }
  if (!saving.length) render();
  await Promise.all(saving);
}
document.addEventListener('click', e => {
  const el = e.target.closest('[data-action="map-undo"], [data-action="map-room-close"]'); if (!el) return;
  if (el.dataset.action === 'map-undo') undoMap(); // focus stays on Undo, or Select once there is nothing left (refocusTool)
  else { mapState.selected = null; mapState.thing = null; render(); }
});
// Ctrl+Z (Cmd+Z) while editing the layout, unless a text box has the key (it undoes its own typing) or a dialog is open. A map name
// box with nothing typed in it yet (a room just drawn has its name box focused) has no typing to undo: the layout undo takes the key.
document.addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z' || state.route.view !== 'map' || mapState.mode !== 'edit' || mapState.drag) return;
  const t = e.target, fresh = t.tagName === 'INPUT' && t.dataset.map && t.value === t.defaultValue;
  if ((/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && !fresh) || t.isContentEditable || document.querySelector('dialog[open]')) return;
  e.preventDefault(); if (fresh) { t.blur(); mapState.refocus = { a: 'map-undo' }; } undoMap(); // blurred first, so the undo's rebuild does not put the box (and its room) back in focus; the keyboard lands on Undo (or Select, refocusTool) instead of the page
});
async function saveMap(patch, { undo = true } = {}) {
  const was = mapData();
  if (undo && !Object.keys(patch).every(k => k === 'bg' ? patch.bg === was.bg : JSON.stringify(patch[k]) === JSON.stringify(was[k]))) pushUndo({ map: copyMap(was) }); // a save that changes nothing is no step
  const m = { ...mapData(), ...patch, id: 'layout', updated: Date.now() };
  if (patch.rooms) { m.doors = m.doors.filter(d => m.rooms.some(r => r.floor === d.floor && onWall(d, r))); m.windows = m.windows.filter(w => windowRoom(m.rooms, w)); }
  store.map = m; render();
  try { await setDoc(doc(db, 'users', dataUid(), 'map', 'layout'), m); }
  catch (e) { toast(`Couldn't save the map (${e.code || e.message}).`, true); }
}
// Odometer readings for a car: its own recorded reading plus every log entry carrying mileage; the newest wins, and the two readings
// farthest apart give the pace (miles a day) that turns "3,500 miles to go" into a date. With one reading the pace is a guess (~1,000 a month).
function carReadings(id) {
  const a = store.assets[id]; if (!a) return []; const out = [];
  if (a.odometer != null && a.odometer !== '' && parseDate(a.odometerOn)) out.push({ miles: Number(a.odometer), on: a.odometerOn, id: null }); // an undated reading cannot be placed, so it does not count
  for (const l of list('log')) if (l.asset === id && l.mileage != null && l.mileage !== '' && parseDate(l.date)) out.push({ miles: Number(l.mileage), on: l.date, id: l.id }); // id: the log entry it came from
  return out.filter(r => isFinite(r.miles) && r.miles > 0).sort((p, q) => p.on < q.on ? -1 : p.on > q.on ? 1 : p.miles - q.miles);
}
// Whether a reading fits a car's others by date: it may not be lower than one taken earlier or higher than one taken later. Readings
// on the same day can go either way (a correction), and undated ones cannot be placed, so neither counts. skip: the entry being edited.
// now: a reading for right now (the car page's box, or work logged for today), so one lower than a reading taken earlier today (a
// dropped digit) counts. skipStored: leave out the car's own reading, when the save will move it along with the entry it was copied from.
function odoConflict(carId, mi, date, skip = null, now = false, skipStored = false) {
  if (!(mi > 0) || !parseDate(date)) return '';
  const rs = carReadings(carId).filter(r => r.id == null ? !skipStored : !skip || r.id !== skip);
  const hi = rs.filter(r => (r.on < date || (now && r.on === date)) && r.miles > mi).sort((p, q) => q.miles - p.miles)[0], lo = rs.filter(r => r.on > date && r.miles < mi).sort((p, q) => p.miles - q.miles)[0];
  return hi ? `${miles(mi)} mi is lower than ${miles(hi.miles)} mi, read ${hi.on === date ? 'earlier today' : fmtDate(hi.on)}.` : lo ? `${miles(mi)} mi is higher than ${miles(lo.miles)} mi, read later on ${fmtDate(lo.on)}.` : '';
}
// The reading most out of step with a car's others by date (on a tie, the later one), for the warning on its odometer tile. A log
// entry and the car's own reading that say the same thing on the same day count once, as the entry, so the warning can link to it.
function odoOdd(carId) {
  const rs = []; for (const r of carReadings(carId)) { const twin = rs.find(x => x.on === r.on && x.miles === r.miles); if (!twin) rs.push({ ...r }); else if (!twin.id) twin.id = r.id; }
  let worst = null;
  for (const r of rs) { const vs = rs.filter(x => (x.on < r.on && x.miles > r.miles) || (x.on > r.on && x.miles < r.miles)); if (vs.length && (!worst || vs.length >= worst.vs.length)) worst = { ...r, vs }; }
  if (!worst) return null;
  const hi = worst.vs.filter(x => x.on < worst.on).sort((p, q) => q.miles - p.miles)[0], lo = worst.vs.filter(x => x.on > worst.on).sort((p, q) => p.miles - q.miles)[0];
  return { ...worst, why: `${miles(worst.miles)} mi on ${fmtDate(worst.on)} is ${hi ? `lower than ${miles(hi.miles)} mi on ${fmtDate(hi.on)}` : `higher than ${miles(lo.miles)} mi on ${fmtDate(lo.on)}`}` };
}
function odometerOf(id) {
  const r = carReadings(id); if (!r.length) return null;
  const first = r[0], last = r[r.length - 1]; let perDay = 33, estimated = true;
  const days = daysBetween(first.on, last.on);
  if (days >= 30 && last.miles > first.miles) { perDay = Math.min(150, Math.max(5, (last.miles - first.miles) / days)); estimated = false; }
  return { miles: last.miles, on: last.on, perDay, estimated, since: Math.max(0, -daysUntil(last.on)) }; // since: how old the reading is, in days
}
// When a task is due: by its date, by its mileage interval (projected onto the calendar with the car's pace), or whichever comes first.
function dueInfo(s) {
  const days = s.nextDue ? daysUntil(s.nextDue) : null;
  const everyMiles = s.everyMiles != null && s.everyMiles !== '' ? Number(s.everyMiles) : s.unit === 'miles' && s.every ? Number(s.every) : null;
  // sold: its thing (or what that is installed in) has left the house, so the task is stopped: never due, nothing to set up. Its
  // dates and interval are kept, so a sale that falls through (the status set back) starts it again.
  if (goneWith(store.assets[s.asset])) return { days: null, everyMiles, milesLeft: null, estDays: null, eff: null, basis: null, needsOdometer: false, needsBaseline: false, odo: null, sold: true };
  const i = { days, everyMiles, milesLeft: null, estDays: null, eff: days, basis: days != null ? 'date' : null, needsOdometer: false, needsBaseline: false, odo: null };
  if (everyMiles) {
    const odo = s.asset ? odometerOf(s.asset) : null; i.odo = odo;
    if (!odo) i.needsOdometer = true;
    else if (finiteOf(s.lastMiles) == null) i.needsBaseline = true;
    else { i.milesLeft = Math.round(Number(s.lastMiles) + everyMiles - odo.miles); i.estDays = Math.round(i.milesLeft / odo.perDay - odo.since); if (i.milesLeft < 0) i.estDays = Math.min(i.estDays, -1); if (i.eff == null || i.estDays < i.eff) { i.eff = i.estDays; i.basis = 'miles'; } } // the reading is as of its date; the car has kept driving since
  }
  return i;
}
// Miles were left at the last reading, but the car's pace says they have been driven since: one wording for it everywhere (with
// none left it is simply due). Not "in N mi", which reads as miles still to go, nor a negative "mi over".
const paceDue = i => !!i && i.basis === 'miles' && i.milesLeft >= 0 && i.estDays <= 0 ? (i.milesLeft ? 'due about now (est.)' : 'due now') : '';
// Whether the service history is unfolded: remembered per browser, open until it is first folded away.
const svcOpen = () => { try { return localStorage.getItem('hb.svcOpen') !== '0'; } catch { return true; } };
document.addEventListener('toggle', e => { if (e.target.matches && e.target.matches('details.svc')) try { localStorage.setItem('hb.svcOpen', e.target.open ? '1' : '0'); } catch {} }, true);
// Everything a service entry can be found by: what was done, notes, who did it, the part it was on, the mileage (with and without
// commas), the date (as stored, spelled out, and so the year) and the cost.
function svcText(l) {
  const d = parseDate(l.date); const n = Number(l.mileage); const hasMi = l.mileage !== '' && l.mileage != null && Number.isFinite(n);
  return fnorm([l.item, l.notes, l.doneBy, assetName(l.asset), hasMi ? `${n} ${miles(n)} mi` : '', l.date, d ? dfmt('long', LONG).format(d) : '', l.cost ? `$${l.cost}` : ''].filter(Boolean).join(' '));
}
// Filter a car's service history in place as the box is typed in. Every word must appear somewhere in an entry; ">90k" or "<60000"
// keeps entries at or above (below) that mileage. The count beside the heading shows the matches and what they cost.
function applySvcFilter(input) {
  const ul = $('#svc-rows'); if (!ul) return;
  const q = fnorm(input.value).trim(); (state.filters.svc ||= {})[input.dataset.svcFilter] = input.value;
  const num = t => { const m = /^(\d+(?:\.\d+)?)(k)?$/.exec(t.replace(/,/g, '')); return m ? Number(m[1]) * (m[2] ? 1000 : 1) : null; };
  const tests = q.split(/\s+/).filter(Boolean).map(t => {
    const cmp = /^([<>])(.+)$/.exec(t);
    if (cmp && num(cmp[2]) != null) { const v = num(cmp[2]); return (txt, li) => { const m = Number(li.dataset.mi); return li.dataset.mi !== '' && Number.isFinite(m) && (cmp[1] === '>' ? m >= v : m <= v); }; }
    const k = /^\d+k$/.test(t) ? String(num(t)).slice(0, -3) : null; // "98k" finds 98,xxx miles
    return txt => txt.includes(t) || txt.includes(stem(t)) || (k != null && new RegExp(`(^|\\D)${k}\\d{3}(\\D|$)`).test(txt));
  });
  let n = 0, cost = 0;
  for (const li of ul.children) { const show = tests.every(f => f(li.dataset.q, li)); li.hidden = !show; if (show) { n++; cost += Number(li.dataset.cost) || 0; } }
  $('#svc-count').textContent = q ? `${n} of ${ul.children.length}${cost ? ` · ${money(cost)}` : ''}` : String(ul.children.length);
  $('#svc-none').hidden = n > 0;
}
document.addEventListener('input', e => { if (e.target.matches && e.target.matches('[data-svc-filter]')) applySvcFilter(e.target); });

// The short due label for a task and its colour class, like dueLabel but aware of mileage.
// Service history, newest first. Entries with an odometer reading sort by it, since many old entries have miles but no date.
// An entry with only a date gets the mileage of the dated entries around it (clamped at the ends), so it lands in place;
// with no entries carrying both, or for entries with neither, it falls back to date order. Ties go to the later date.
function serviceOrder(logs) {
  const mi = l => { const n = Number(l.mileage); return l.mileage !== '' && l.mileage != null && Number.isFinite(n) ? n : null; };
  const pairs = logs.filter(l => l.date && mi(l) != null).map(l => [l.date, mi(l)]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  const atDate = d => { if (!pairs.length) return null; let best = pairs[0][1]; for (const [pd, m] of pairs) { if (pd <= d) best = Math.max(best, m); } return best; };
  const key = l => mi(l) ?? (l.date ? atDate(l.date) : null);
  return logs.map(l => ({ l, k: key(l) })).sort((a, b) => {
    if (a.k != null && b.k != null && a.k !== b.k) return b.k - a.k;
    if ((a.k == null) !== (b.k == null)) return a.k == null ? 1 : -1;
    return (b.l.date || '').localeCompare(a.l.date || '');
  }).map(x => x.l);
}

function dueText(s) {
  const i = dueInfo(s);
  if (i.basis === 'miles') { const cls = i.eff < 0 ? 'm over' : i.eff <= 30 ? 'm due' : 'm'; if (i.milesLeft < 0) return [`${miles(-i.milesLeft)} mi over`, cls]; const now = paceDue(i); if (now) return [now, cls]; const est = i.estDays <= 60 ? ` · ~${fmtDate(addDays(today(), i.estDays))}` : ''; return [`in ${miles(i.milesLeft)} mi${est}`, cls]; }
  if (i.basis === 'date') return dueLabel(s.nextDue);
  if (i.sold) return ['stopped: sold', 'm'];
  if (i.needsOdometer) return ['needs odometer', 'm need'];
  if (noBasis(s, i)) return ['no baseline', 'm need']; // the button beside it says "Set last done…"; this says why
  return ['no date', 'm'];
}
// Nothing to go on: no due estimate by date or by miles, and no baseline to count from: a mileage task on a car with a reading but
// no last-done mileage (needsBaseline), or a task with an interval that was never done at all. A task with no interval is not one
// (a last-done date would still give it no due date), nor a task with a baseline whose car only lacks a reading (doneBtn).
const hasBase = s => !!s.lastDone || finiteOf(s.lastMiles) != null;
const noBasis = (s, i = dueInfo(s)) => !i.sold && i.eff == null && (i.needsBaseline || (!hasBase(s) && (!!i.everyMiles || !!Number(s.every))));
const intervalText = s => { const parts = []; if (s.every && s.unit !== 'miles') { const u = s.unit || 'months'; parts.push(Number(s.every) === 1 ? `every ${u.replace(/s$/, '')}` : `every ${s.every} ${u}`); } const i = dueInfo(s); if (i.everyMiles) parts.push(`${parts.length ? 'or ' : 'every '}${miles(i.everyMiles)} mi`); return parts.join(' ') || 'no interval'; }; // one of a unit reads "every month", not "every 1 months"
// The Done button for a task row. Whenever a task has a due estimate (by date or by miles, overdue or not) it is Done: one tap for
// house and yard tasks, "Done…" for car and mileage tasks, whose sheet asks for the reading (completeSchedule). A task with
// nothing to go on asks when it was last done (openBaseline); one with a baseline whose car has no reading yet asks for the reading.
// Each is named for its task (for a reading, its car), as the Done sheet's title is, so a screen reader hears which one passDone's
// focus has moved on to, not "Done" again.
const doneBtn = (s, cls = 'btn small') => {
  const i = dueInfo(s), car = s.asset && store.assets[s.asset];
  const kf = `data-keep-focus="done:${s.id}"`; // a redraw (the Done's own save) puts the keyboard back on the same task's button
  if (i.sold) return ''; // stopped: its thing was sold
  if (noBasis(s, i)) return btn('Set last done…', 'baseline', `data-id="${s.id}" ${kf} aria-label="Set last done: ${esc(s.task)}"`, cls + ' ghost');
  if (i.eff == null && i.needsOdometer && isCar(car)) return btn('Add reading…', 'odo-go', `data-id="${car.id}" ${kf} aria-label="Add reading: ${esc(car.name)}"`, cls + ' ghost');
  return btn(isCar(car) || i.everyMiles ? 'Done…' : 'Done', 'complete', `data-id="${s.id}" ${kf} aria-label="Done: ${esc(s.task)}"`, cls);
};
// The thin bar under a task's row: its fill is how far through its interval the task is (the larger of time and miles, the miles
// projected at the car's pace since the last reading, as dueInfo does); its colour is the row's due label's, so it agrees with the
// label and the group the row is in (cls: dueText's class, which both callers already have).
function intervalBar(s, cls = dueText(s)[1]) {
  const i = dueInfo(s); const fr = []; if (i.sold) return ''; // stopped: no way through any interval
  if (s.lastDone && s.every && s.unit !== 'miles') { const total = daysBetween(s.lastDone, s.nextDue > s.lastDone && parseDate(s.nextDue) ? s.nextDue : addInterval(s.lastDone, Number(s.every), s.unit || 'months')); if (total > 0) fr.push(-daysUntil(s.lastDone) / total); } // to the next due date, which a skip or snooze may have moved
  if (i.everyMiles && i.odo && finiteOf(s.lastMiles) != null) fr.push((i.odo.miles + i.odo.perDay * i.odo.since - Number(s.lastMiles)) / i.everyMiles);
  if (!fr.length) return '';
  const f = Math.max(0, Math.min(1.15, Math.max(...fr)));
  return `<span class="ibar ${/\bover\b/.test(cls) ? 'over' : /\bdue\b/.test(cls) ? 'soon' : ''}"><i style="width:${Math.min(100, f * 100).toFixed(0)}%"></i></span>`;
}
function assetStatus(id) {
  const all = list('schedule').filter(s => s.asset === id).map(s => ({ s, i: dueInfo(s) }));
  const dated = all.filter(x => x.i.eff != null).sort((p, q) => p.i.eff - q.i.eff);
  const items = [...dated.map(x => x.s), ...all.filter(x => x.i.eff == null).map(x => x.s)];
  const worst = dated.length ? dated[0].i.eff : null; const top = dated[0] ? dated[0].i : null;
  const todos = list('todos').filter(t => t.asset === id && t.status !== 'done');
  const mine = withParts(id); const last = list('log').filter(l => mine.has(l.asset)).sort(by('date', -1))[0] || null;
  const needs = all.some(x => x.i.needsOdometer) ? 'odometer' : all.some(x => noBasis(x.s, x.i)) ? 'baseline' : null; // as its rows say
  const cls = worst == null ? (todos.length ? 'todo' : 'none') : worst < 0 ? 'over' : worst <= 30 ? 'soon' : 'ok';
  const label = paceDue(top) || (cls === 'over' ? (top.basis === 'miles' ? `${miles(-top.milesLeft)} mi over` : `${-worst}d overdue`)
    : cls === 'soon' ? (top.basis === 'miles' ? `due in ${miles(top.milesLeft)} mi` : worst === 0 ? 'due today' : `due in ${worst}d`)
    : cls === 'ok' ? 'all good' : cls === 'todo' ? `${todos.length} open to-do${todos.length > 1 ? 's' : ''}`
    : needs === 'odometer' ? 'needs an odometer reading' : needs === 'baseline' ? 'no baseline' : goneWith(store.assets[id]) ? 'sold' : all.length ? `${all.length} task${all.length > 1 ? 's' : ''}, no date yet` : 'nothing scheduled'); // sold: its tasks are stopped (dueInfo)
  return { cls, worst, todos, items, last, label, needs };
}
// Docking: parts(id) are the assets installed in it; hostOf(a) is the placed asset that carries a docked part on the map; isInside guards against loops.
const parts = id => list('assets').filter(a => a.parent === id).sort(by('name'));
// An asset and everything installed in it, however deep (loops guarded): work on a car's wheel set belongs in the car's history too.
function withParts(id) { const ids = new Set([id]); const walk = pid => { for (const c of parts(pid)) if (!ids.has(c.id)) { ids.add(c.id); walk(c.id); } }; walk(id); return ids; }
function isInside(a, rootId) { let p = a; for (let i = 0; p && i < 12; i++) { if (p.id === rootId) return true; p = p.parent ? store.assets[p.parent] : null; } return false; }
function hostOf(a) { let p = a && a.parent ? store.assets[a.parent] : null; for (let i = 0; p && !p.map && p.parent && i < 12; i++) p = store.assets[p.parent]; return p && p.map ? p : null; }
// The status of an asset together with everything installed in it: the worst one wins, and the label says which part it came from.
function assetStatusDeep(id) {
  let worst = { ...assetStatus(id), from: null, parts: [] }; const seen = new Set([id]);
  const walk = pid => { for (const c of parts(pid)) { if (seen.has(c.id)) continue; seen.add(c.id); worst.parts.push(c); const st = assetStatus(c.id); if (WORST.indexOf(st.cls) < WORST.indexOf(worst.cls)) worst = { ...worst, ...st, from: c, parts: worst.parts }; walk(c.id); } };
  walk(id); if (worst.from) worst.label = `${worst.from.name}: ${worst.label}`; return worst;
}
const ICONS = [[/(garden|flower|raised) bed|planter/i, '🌱'], [/\b(bed|mattress)\b/i, '🛏️'], [/couch|sofa|sectional|loveseat|settee/i, '🛋️'], [/furnace|heat pump|boiler|hvac/i, '🔥'], [/water heater/i, '🚿'], [/wheel|tire|tyre/i, '🛞'], [/bulb/i, '💡'], [/\bpc\b|computer|desktop|laptop|\bmonitor\b/i, '🖥️'], [/cooler|\bfans?\b/i, '🌀'], [/graphics card|\bgpu\b|(?<!food )processor|\bcpu\b|motherboard|memory|\bram\b|\bssd\b|nvme|hard drive|power supply|\bpsu\b/i, '💾'], [/head unit|\bstereo\b|\bradio\b/i, '📻'], [/\bcars?\b|truck|suv|wagon|sedan|subaru|toyota|honda|ford|jeep|tesla/i, '🚗'], [/mower|tractor/i, '🚜'], [/fridge|refrigerator|freezer/i, '🧊'], [/(?<!dish)washer|dryer|laundry/i, '🧺'], [/dishwasher/i, '🍽️'], [/range|oven|stove|cooktop/i, '🍳'], [/air cond|\bac\b|mini.?split/i, '❄️'], [/sprinkler|irrigation|hose/i, '💦'], [/roof|chimney/i, '🏠'], [/gutter/i, '🌧️'], [/panel|electric|breaker/i, '⚡'], [/garage door/i, '🚪'], [/sump|pump|\bwell\b|septic/i, '💧'], [/generator|battery|solar/i, '🔋'], [/tree|garden|lawn/i, '🌳'], [/bike|bicycle/i, '🚲'], [/smoke|detector|alarm/i, '🚨'], [/window|skylight/i, '🪟'], [/deck|fence|\bshed\b/i, '🪵'], [/entertainment center|media console|tv stand|tv cabinet|credenza|sideboard/i, '🗄️'], [/\btv\b|television|oled|qled/i, '📺'], [/receiver|amplifier|soundbar|speaker|stereo|subwoofer/i, '🔊'], [/router|wifi|network|modem/i, '📡'], [/thermostat/i, '🌡️'], [/fireplace|wood stove/i, '🪵'], [/hot tub|\bspa\b|\bpool\b/i, '🛁'], [/grill|bbq|smoker/i, '🍖'], [/spice/i, '🧂'], [/supplies|spares?|\bbins?\b|storage/i, '📦']];
// A car's paint, from the first colour word its Color field knows ("Crystal White Pearl" is white, "Desert Khaki" khaki) or a #rrggbb
// in it; with none, the drawing's own grey-blue. Hues come before pearl and metallic, which only say white or silver on their own.
const PAINTS = [[/black|ebony|onyx/i, '#30353c'], [/white|ivory/i, '#eef0ec'], [/khaki|\btan\b|beige|sand|desert|champagne/i, '#ada78c'], [/silver/i, '#c2c8ce'], [/gr[ae]y|graphite|charcoal|gunmetal|magnetite/i, '#737a82'],
  [/red|maroon|burgundy|crimson/i, '#b5332f'], [/blue|navy/i, '#2f5f9e'], [/green|olive/i, '#55705a'], [/orange/i, '#d8752c'], [/yellow|gold/i, '#d6b23c'], [/brown|bronze|copper/i, '#735a44'], [/pearl|cream/i, '#eef0ec'], [/metallic/i, '#c2c8ce']];
const carPaint = a => { const t = String((a && a.color) || ''), hex = /#[0-9a-f]{6}\b/i.exec(t); return hex ? hex[0] : (PAINTS.find(([re]) => re.test(t)) || [])[1] || null; };
const paintStyle = a => { const p = isCar(a) && carPaint(a); return p ? ` style="--paint:${p}"` : ''; };
const isTall = a => !!(SHAPES.find(([re]) => re.test(`${a.name} ${a.type || ''} ${a.make || ''}`)) || [])[1]?.tall;
// A car's icon wherever an emoji would stand: its side, nose to the left as the emoji's is, in its paint. A sedan has a boot and a long
// rear window; a crossover (SHAPES' tall) stands higher on bigger wheels, with an upright tailgate, roof rails and black sills and arches.
function carGlyph(a) {
  const tall = isTall(a), r = tall ? 3.7 : 3.4, cy = 18 - r, ax = tall ? [9, 27.2] : [8.8, 27];
  const body = tall ? 'M1.6 14.9V10.9Q1.7 9.9 2.9 9.6L10.6 7.9L15 3.9Q15.5 3.4 16.3 3.4H28.4Q29.3 3.4 29.8 4.1L33.6 9Q34.4 9.9 34.4 11V14.3Q34.4 14.9 33.8 14.9Z' : 'M1.6 15.4V12.3Q1.7 11.3 2.8 11L10.6 9.3L15.3 5.3Q15.9 4.8 16.7 4.8H22.6Q23.6 4.8 24.3 5.3L29.6 9L33.2 9.5Q34.4 9.7 34.4 10.9V14.8Q34.4 15.4 33.8 15.4Z';
  const glass = tall ? 'M12.1 8.1L15.7 4.8H19.7V8.1ZM20.7 4.8H25.5V8.1H20.7ZM26.5 4.8H28.3L31.2 8.1H26.5Z' : 'M12.4 9.3L16.3 6H19.6V9.3ZM20.6 6H22.8L27.4 9.3H20.6Z';
  const arch = x => `M${x - r - 1.1} ${tall ? 14.9 : 15.4}V${cy}A${r + 1.1} ${r + 1.1} 0 0 1 ${x + r + 1.1} ${cy}V${tall ? 14.9 : 15.4}Z`;
  return `<svg class="car-glyph" viewBox="0 0 36 19" aria-hidden="true"${paintStyle(a)}><path class="p" d="${body}"/>${tall ? `<path class="c" d="M1.6 14.9V13.2H34.4V14.9Z${ax.map(arch).join('')}"/><path class="rail" d="M17.2 2.6H27.6M18 2.6V3.4M26.8 2.6V3.4"/>` : `<path class="well" d="${ax.map(arch).join('')}"/>`}<path class="g" d="${glass}"/><path class="hl" d="${tall ? 'M1.6 11.2H3.6V12.2H1.6Z' : 'M1.6 12.4H3.8V13.2H1.6Z'}"/><path class="tl" d="${tall ? 'M32.6 9.6H34.3V11.2H33.4Z' : 'M32.4 10.2H34.4V11.2H32.4Z'}"/>${ax.map(x => `<circle class="t" cx="${x}" cy="${cy}" r="${r}"/><circle class="r" cx="${x}" cy="${cy}" r="${(r * 0.52).toFixed(2)}"/>`).join('')}</svg>`;
}
// The same car from above, for the plan: drawn nose down (+y) over its footprint, then turned to its facing.
function planCar(w, d, facing, tall) {
  const u = w / 2 - 3, v = d / 2 - 3, c1 = v - d * (tall ? 0.29 : 0.27), t1 = v - d * (tall ? 0.42 : 0.4), t0 = -v + d * (tall ? 0.1 : 0.3), c0 = -v + d * (tall ? 0.03 : 0.13), iu = u * 0.8, ib = u * 0.9;
  const quad = (a, b, c, e) => `M${f1(a[0])} ${f1(a[1])}L${f1(b[0])} ${f1(b[1])}L${f1(c[0])} ${f1(c[1])}L${f1(e[0])} ${f1(e[1])}Z`;
  return `<g class="plan-car" transform="rotate(${{ s: 0, n: 180, e: -90, w: 90 }[facing] || 0})"><rect class="p" x="${f1(-u)}" y="${f1(-v)}" width="${f1(2 * u)}" height="${f1(2 * v)}" rx="${f1(u * 0.34)}"/>
      <path class="g" d="${quad([-ib, c1], [ib, c1], [iu, t1], [-iu, t1])}${quad([-ib, c0], [ib, c0], [iu, t0], [-iu, t0])}${[-1, 1].map(k => quad([k * ib, c1 - 4], [k * (iu + 1.5), t1 - 1], [k * (iu + 1.5), t0 + 1], [k * ib, c0 + 4])).join('')}"/>
      ${tall ? `<path class="rail" d="M${f1(-iu + 2.5)} ${f1(t0 + 5)}V${f1(t1 - 6)}M${f1(iu - 2.5)} ${f1(t0 + 5)}V${f1(t1 - 6)}"/>` : ''}
      <path class="hl" d="${[-1, 1].map(k => quad([k * u * 0.9, v - 5.5], [k * u * 0.45, v - 2.4], [k * u * 0.45, v - 1], [k * u * 0.93, v - 3.6])).join('')}"/><path class="tl" d="${[-1, 1].map(k => quad([k * u * 0.92, -v + 5.5], [k * u * 0.4, -v + 2.6], [k * u * 0.4, -v + 1], [k * u * 0.94, -v + 3.4])).join('')}"/></g>`;
}
// A fan up on the ceiling (a bath's exhaust fan in its square grille, or a ceiling fan with its blades in the open), by name or type; a
// PC's case fans and a furnace's fan timer are not. Its blades: five, each swept round from the hub (r0) to the rim (r1), as plan points.
const VENT_FAN = /\b(exhaust|extractor|vent(ilation|ing)?|bath(room)?) fan\b/i, isCeilFan = a => { const t = `${a.name} ${a.type || ''}`; return VENT_FAN.test(t) || /\bceiling fan\b(?! (light )?(bulb|remote|switch|timer|part)s?\b)/i.test(t); };
const fanBlades = (r0, r1, sweep = 0.5) => Array.from({ length: 5 }, (_, i) => { const t = i / 5 * 2 * Math.PI, at = (r, a) => [r * Math.cos(t + a), r * Math.sin(t + a)], m = (r0 + r1) / 2; return [at(r0, -0.25), at(m, sweep * 0.2 - 0.2), at(r1 * 0.96, sweep - 0.3), at(r1, sweep), at(r1 * 0.96, sweep + 0.3), at(m, sweep * 0.6 + 0.35), at(r0, 0.45)]; });
const fanPath = (r0, r1, sweep) => fanBlades(r0, r1, sweep).map(b => `M${b.map(([x, y]) => `${f1(x)} ${f1(y)}`).join('L')}Z`).join('');
// Its icon in a list, and the same fan from below for the plan (grille: the square it sits in)
const fanGlyph = () => `<svg class="fan-glyph" viewBox="-12 -12 24 24" aria-hidden="true"><rect x="-11" y="-11" width="22" height="22" rx="3.5"/><path d="${fanPath(2.2, 8.6)}"/><circle r="2"/></svg>`;
const planFan = (w, d, grille) => { const r = Math.min(w, d) / 2; return `<g class="plan-fan">${grille ? `<circle class="well" r="${f1(r * 0.84)}"/>` : ''}<path d="${fanPath(r * 0.2, r * (grille ? 0.78 : 0.96), grille ? 0.5 : 0.1)}"/><circle class="hub" r="${f1(r * 0.2)}"/></g>`; };
function assetIcon(a) { if (isCar(a)) return carGlyph(a); if (isPet(a)) return '🐈'; if (isCeilFan(a)) return fanGlyph(); const t = `${a.name} ${a.type || ''} ${a.make || ''}`; for (const [re, ic] of ICONS) if (re.test(t)) return ic; return a.area === 'Car' ? '🚗' : a.area === 'Yard' ? '🌿' : '🔧'; }
const SCALE = 11; // map units per foot: the garage is 250 units across, about a 23 ft two-car garage
const ft = v => Math.round(v * SCALE);
const feetOf = (w, h) => `${Math.round(w / SCALE)}′ × ${Math.round(h / SCALE)}′`; // a room's size as the editor shows it, from map units
// What a component is and how big it stands on the map: footprint w (across) x d (deep) x h (tall) in feet, and how it is drawn.
const FRIDGE_H = 5.8; // a shelf unit stands as tall as the fridge beside it
const SHAPES = [
  [/crosstrek|outback|forester|suv|wagon|truck|jeep|4runner|pickup|minivan|van\b/i, { kind: 'car', w: 6, d: 15, h: 5.4, tall: true }],
  [/\bcar\b|sedan|subaru|toyota|honda|ford|tesla|legacy|civic|accord|camry|coupe|hatchback/i, { kind: 'car', w: 6, d: 15.5, h: 4.7 }],
  [/(garden|flower|raised|pet|dog|cat) bed|planter/i, { kind: 'box', w: 2.5, d: 2.5, h: 1 }], // no bed to sleep in
  [/\b(cal(ifornia)? )?king\b.*\b(bed|mattress)\b/i, { kind: 'bed', w: 6.6, d: 7.1, h: 3.8 }],
  [/\b(twin|single|bunk)\b.*\b(bed|mattress)\b/i, { kind: 'bed', w: 3.5, d: 6.7, h: 3.2 }],
  [/\b(full|double)\b.*\b(bed|mattress)\b/i, { kind: 'bed', w: 4.7, d: 6.7, h: 3.4 }],
  [/\b(bed|mattress|bed frame)\b/i, { kind: 'bed', w: 5.3, d: 7, h: 3.6 }], // a queen
  [/sectional|l-?shaped|corner (couch|sofa)/i, { kind: 'sectional', w: 9.5, d: 7, h: 2.8 }],
  [/loveseat|love seat/i, { kind: 'couch', w: 5.2, d: 3.1, h: 2.8 }],
  [/couch|sofa|settee/i, { kind: 'couch', w: 7.2, d: 3.1, h: 2.8 }],
  [/entertainment center|media console|tv stand|tv cabinet|credenza|sideboard/i, { kind: 'console', w: 6, d: 1.7, h: 2 }],
  [/\btv\b|television|oled|qled/i, { kind: 'tv', w: 4.8, d: 0.9, h: 2.9 }],
  [/receiver|amplifier|soundbar|console|player/i, { kind: 'box', w: 1.5, d: 1.3, h: 0.6 }],
  [/dishwasher/i, { kind: 'box', w: 2, d: 2, h: 2.9 }],
  [/washer|washing/i, { kind: 'washer', w: 2.3, d: 2.4, h: 3.2 }],
  [/dryer/i, { kind: 'dryer', w: 2.3, d: 2.4, h: 3.2 }],
  [/fridge|refrigerator|freezer/i, { kind: 'fridge', w: 3, d: 2.6, h: FRIDGE_H }],
  [/spice rack|shelving|\bshelf\b|shelves|bookcase/i, { kind: 'shelf', w: 2.5, d: 1, h: FRIDGE_H }], // before the supplies bin, which a spice rack's type would match
  [/range|oven|stove|cooktop/i, { kind: 'range', w: 2.5, d: 2.3, h: 3 }],
  [/water heater|tank/i, { kind: 'cyl', w: 1.9, d: 1.9, h: 5 }],
  [/furnace|boiler|hvac|heat pump|air handler/i, { kind: 'box', w: 2.2, d: 2.6, h: 4.6 }],
  [/air cond|condenser|mini.?split|\bac\b/i, { kind: 'fan', w: 3, d: 3, h: 2.6 }],
  [/mower|tractor|snow ?blower/i, { kind: 'box', w: 2.2, d: 5.5, h: 3.2 }],
  [/generator|battery/i, { kind: 'box', w: 2.4, d: 3.5, h: 2 }],
  [/panel|breaker/i, { kind: 'box', w: 1.4, d: 0.6, h: 3.2 }],
  [/bulb|spare|filter|box of|\bbin\b|supplies|parts|kit/i, { kind: 'bin', w: 1.6, d: 1.6, h: 1.2 }],
];
// A fan on the ceiling (isCeilFan), ahead of the list above. up: it hangs at the ceiling, its top at the height of the back walls, with the
// floor under it free (isoSvg, isoObject; the cats walk under it). The exhaust fan is drawn over its true 13 in. or so, to be seen.
const CEIL_FAN = { vent: { kind: 'ceilfan', up: true, grille: true, w: 1.8, d: 1.8, h: 0.35 }, open: { kind: 'ceilfan', up: true, w: 4.3, d: 4.3, h: 0.5 } };
function assetShape(a, room = null) {
  const t = `${a.name} ${a.type || ''} ${a.make || ''}`; let sh = null; for (const [re, x] of SHAPES) if (re.test(t)) { sh = x; break; }
  if (isCeilFan(a)) sh = CEIL_FAN[VENT_FAN.test(t) ? 'vent' : 'open'];
  if (!sh) sh = isCar(a) ? SHAPES[1][1] : { kind: 'box', w: 2.2, d: 2.2, h: 2.4 };
  // facing: the way the nose points (n = toward the back of the map, s = toward the viewer, e, w); parked outdoors a car faces the house
  const facing = (a.map && a.map.facing) || (room && room.kind === 'outdoor' ? 'n' : 's'); const across = facing === 'e' || facing === 'w';
  // A size set on the component itself (map.w across, map.d deep, as it faces, map.h tall, in map units) wins over its kind's: a long
  // shelf, a wide bench, a low cubby unit
  const own = k => { const v = a.map ? Number(a.map[k]) : NaN; return v > 0 ? Math.round(v) : null; }; const sw = own('w') ?? ft(sh.w), sd = own('d') ?? ft(sh.d);
  return { ...sh, w: across ? sd : sw, d: across ? sw : sd, h: own('h') ?? ft(sh.h), facing, icon: assetIcon(a), left: sh.kind === 'sectional' && /\bleft\b|\blaf\b/i.test(t), wall: sh.kind === 'tv' && /\bwall[- ]?(mount|hung)|\bon the wall\b/i.test(t) };
}
// What a component keeps of its map record when it moves: the way it faces and any size set on it
const keepOnMove = m => m ? Object.fromEntries(['facing', 'w', 'd', 'h'].filter(k => m[k] != null && m[k] !== '').map(k => [k, m[k]])) : {};
// Turning a component on the map (edit mode: the turn handle, R and Shift+R, the selected thing's card). Only components turn: a
// room piece is a rectangle whose corner handle already swaps its width and depth, and turning one would pull it off its doors and
// away from the pieces it joins. TURN runs clockwise seen from above; a turn saves map.facing like the editor's Facing field and the
// turn tool, as one step of the layout undo.
const TURN = ['n', 'e', 's', 'w'];
// A facing is kept as a way on the plan (n: its front to the top of the plan, away from you); it is named by the compass, the plan's
// top facing the way the layout says (mapData().north, to the nearest quarter turn), so a shelf on a north wall faces south.
const WAY = { n: 'away from you', e: 'to the right', s: 'toward you', w: 'to the left' }, POINTS = ['North', 'East', 'South', 'West'];
const quarter = () => ((Math.round((mapData().north || 0) / 90) % 4) + 4) % 4;
const compassOf = f => POINTS[(TURN.indexOf(f) + quarter()) % 4];
const faceName = f => `${compassOf(f)}: front ${WAY[f]}`;
const byCompass = () => TURN.map((_, i) => TURN[(i - quarter() + 4) % 4]); // the plan ways in compass order, the one facing north first
const facingOf = a => assetShape(a, assetRoom(a)).facing;
async function turnThing(id, by = 1, to = null) {
  const a = store.assets[id]; if (!a || !a.map) return;
  const cur = facingOf(a), next = to || TURN[(TURN.indexOf(cur) + by + 4) % 4]; if (next === cur) return;
  pushUndo({ assets: [{ id: a.id, map: a.map }] });
  await save('assets', { ...a, map: { ...a.map, facing: next } });
}
// Take a component off the map; the toast's Undo (or Ctrl+Z) puts it back where it stood
// Into its room's storage (on: listed with the room, not drawn) or back out of it, laid out in the room with its other things.
// A thing pinned by hand goes into the room it stands in. Undo puts its map back as it was.
async function storeThing(as, on) {
  const r = assetRoom(as); if (!as.map || !r) return;
  const step = pushUndo({ assets: [{ id: as.id, map: as.map }] }); if (mapState.thing === as.id) mapState.thing = null;
  const map = { floor: r.floor, room: roomKey(r), ...keepOnMove(as.map) }; if (on) map.stored = true;
  const saving = save('assets', { ...as, map }); undoToast(on ? `${as.name} put in ${r.name}'s storage` : `${as.name} drawn in ${r.name}`, step); await saving;
}
async function unplaceThing(as) {
  const step = pushUndo({ assets: [{ id: as.id, map: as.map || null }] }); const copy = { ...as }; delete copy.map; store.assets[as.id] = copy;
  if (mapState.thing === as.id) mapState.thing = null;
  const saving = save('assets', { ...copy, map: null }); undoToast(`${as.name} taken off the map`, step); await saving;
}
// The front of a footprint centred on (x, y): its front edge, k in from the side, as two plan points (plan markers draw it), and
// a chevron pointing that way on top (the 3D models)
function frontEdge(x, y, w, d, facing, k = 3) {
  const hw = w / 2 - k, hd = d / 2 - k;
  return facing === 'n' ? [[x - hw, y - hd], [x + hw, y - hd]] : facing === 'e' ? [[x + hw, y - hd], [x + hw, y + hd]] : facing === 'w' ? [[x - hw, y - hd], [x - hw, y + hd]] : [[x - hw, y + hd], [x + hw, y + hd]];
}
function frontChevron(x, y, w, d, facing) {
  const [ux, uy] = { n: [0, -1], e: [1, 0], s: [0, 1], w: [-1, 0] }[facing] || [0, 1], L = Math.max(5, Math.min(w, d) * 0.3);
  return [[x + ux * L * 0.4 - uy * L * 0.7, y + uy * L * 0.4 + ux * L * 0.7], [x + ux * L, y + uy * L], [x + ux * L * 0.4 + uy * L * 0.7, y + uy * L * 0.4 - ux * L * 0.7]];
}
// A control drawn on the drawing at a constant size on screen, whatever the drawing's scale: placed at (x, y) in drawing units and
// scaled by bindEdit (sizeHandles). The turn handle stands off the thing's corner by (ox, oy) screen pixels.
const turnHandle = (id, x, y, ox, oy) => `<g class="turn" data-turn="${id}" data-at="${f1(x)},${f1(y)}" transform="translate(${f1(x)},${f1(y)})"><title>Turn right (R)</title><g transform="translate(${ox},${oy})"><circle r="14"/><path d="M0 -6.5A6.5 6.5 0 1 1 -6.5 0M-9.5 1.8L-6.5 -1.6L-3.5 1.8"/></g></g>`;

// Rooms with the same name on a floor join into one shape: shared color, no wall along their seams, one label.
const roomKey = r => (r.name || '').trim().toLowerCase();
function roomGroups(rooms) { const g = new Map(); for (const r of rooms) { const k = roomKey(r); if (!g.has(k)) g.set(k, []); g.get(k).push(r); } return g; }
function groupStyle(group) { const main = [...group].sort((a, b) => b.w * b.h - a.w * a.h)[0]; return { main, color: main.color ?? 0 }; }
// The exterior edges of one rectangle: each side is cut where sibling rectangles start or end, and pieces that face into a sibling are dropped.
function roomEdges(r, group, doors = [], cutters = null) {
  const others = group.filter(o => o.id !== r.id); const cutAt = (cutters || others).filter(o => o.id !== r.id);
  const inside = (x, y) => others.some(o => x > o.x && x < o.x + o.w && y > o.y && y < o.y + o.h);
  const sides = [['top', r.x, r.y, r.x + r.w, r.y, 0, -1], ['right', r.x + r.w, r.y, r.x + r.w, r.y + r.h, 1, 0], ['bottom', r.x, r.y + r.h, r.x + r.w, r.y + r.h, 0, 1], ['left', r.x, r.y, r.x, r.y + r.h, -1, 0]];
  const edges = [];
  for (const [side, x0, y0, x1, y1, nx, ny] of sides) {
    const horiz = y0 === y1, lo = horiz ? x0 : y0, hi = horiz ? x1 : y1;
    const cuts = [...new Set([lo, hi, ...cutAt.flatMap(o => horiz ? [o.x, o.x + o.w] : [o.y, o.y + o.h]).filter(v => v > lo && v < hi)])].sort((a, b) => a - b);
    for (let i = 0; i + 1 < cuts.length; i++) {
      const a = cuts[i], b = cuts[i + 1], mid = (a + b) / 2;
      if (inside((horiz ? mid : x0) + nx * 0.5, (horiz ? y0 : mid) + ny * 0.5)) continue;
      // carve out any door that sits on this stretch of wall
      const gaps = doors.filter(d => horiz ? d.dir === 'h' && d.y === y0 && d.x - d.w / 2 < b && d.x + d.w / 2 > a : d.dir === 'v' && d.x === x0 && d.y - d.w / 2 < b && d.y + d.w / 2 > a)
        .map(d => [Math.max(a, (horiz ? d.x : d.y) - d.w / 2), Math.min(b, (horiz ? d.x : d.y) + d.w / 2)]).sort((p, q) => p[0] - q[0]);
      let cur = a;
      for (const [g0, g1] of gaps) { if (g0 > cur) edges.push(horiz ? { side, x0: cur, y0, x1: g0, y1: y0 } : { side, x0, y0: cur, x1: x0, y1: g0 }); cur = Math.max(cur, g1); }
      if (cur < b) edges.push(horiz ? { side, x0: cur, y0, x1: b, y1: y0 } : { side, x0, y0: cur, x1: x0, y1: b });
    }
  }
  return edges;
}

// Traced from the robot-vacuum map of the house (Nov 2026), plus the garage off the living room by the front door. Same-named pieces join.
const HOUSE_LAYOUT = [
  ['Study', 50, 30, 170, 100, 2], ['Guest Bath', 220, 40, 70, 90, 0], ['Hallway', 190, 130, 100, 40, 4], ['Hallway', 190, 170, 50, 130, 4],
  ['Guest Bedroom', 50, 130, 140, 170, 3], ['Primary Bedroom', 290, 100, 170, 150, 0], ['Guest Bedroom 2', 460, 60, 110, 110, 3], ['Primary Bath', 330, 250, 140, 90, 1],
  ['Living Room', 170, 300, 160, 220, 5], ['Living Room', 330, 340, 370, 260, 5], ['Garage', 700, 340, 240, 260, 1]];
const HOUSE_DOORS = [[205, 130, 'h', 30], [255, 130, 'h', 36], [290, 150, 'v', 36], [190, 230, 'v', 36], [215, 300, 'h', 50], [360, 250, 'h', 36], [460, 135, 'v', 36], [700, 560, 'v', 36], [660, 600, 'h', 36], [820, 600, 'h', 120]];
async function loadHouseLayout() {
  const m = mapData(); const here = m.rooms.filter(r => r.floor === mapState.floor);
  if (here.length && !confirm(`Replace the ${here.length} room${here.length > 1 ? 's' : ''} on ${floorName(mapState.floor)} with the traced house layout? Components keep their positions.`)) return;
  const rooms = [...m.rooms.filter(r => r.floor !== mapState.floor), ...HOUSE_LAYOUT.map(([name, x, y, w, h, color]) => ({ id: uid(), floor: mapState.floor, name, x, y, w, h, color }))];
  const doors = [...m.doors.filter(d => d.floor !== mapState.floor), ...HOUSE_DOORS.map(([x, y, dir, w]) => ({ id: uid(), floor: mapState.floor, x, y, dir, w }))];
  mapState.selected = null; const saving = saveMap({ rooms, doors }); undoToast('House layout loaded'); await saving;
}

// Plan room names stand on a layer over the things, so no thing covers a name and no later room clips one. Each takes the first
// spot in its room that the things leave clear: top, middle, then bottom (a paved area from its front, where the cars are not),
// else, at full size, the first. Editing (fit), a name too wide for its room goes on two lines, then down to 70% of its size, then
// on its side in a room taller than wide, and is left off when none of that fits clear of the things (the sheet's corner still
// names the room under the pointer). With Labels on, fitLabels sizes and fits the one-line name instead, and may move it to its
// room's top, middle, bottom or a side, to get it clear of the things. things: boxes round what stands on the floor.
const splitName = name => { const cuts = [...name].flatMap((c, i) => c === ' ' ? [i] : []); if (!cuts.length) return null; const i = cuts.reduce((b, j) => Math.max(j, name.length - j) < Math.max(b, name.length - b) ? j : b); return [name.slice(0, i), name.slice(i + 1)]; }; // the space that best balances two lines
function planLabel(r, sum, fit, things) {
  const name = r.name.toUpperCase(), cx = r.x + r.w / 2, key = esc(roomKey(r)), across = ls => Math.max(...ls.map(l => l.length)) * 9.1; // 13-unit Plex Mono at .1em tracking
  let ways = [{ ls: [name], k: 1 }];
  if (fit) {
    const flat = [[name], splitName(name)].filter(Boolean).map(ls => ({ ls, k: Math.min(1, (r.w - 12) / across(ls)) }));
    ways = [...flat.filter(w => w.k === 1), ...flat.filter(w => w.k < 1 && w.k >= 0.7).sort((p, q) => q.k - p.k)];
    if (r.h > r.w) { const k = Math.min(1, (r.h - 16) / across([name])); if (k >= 0.7) ways.push({ ls: [name], k, side: true }); }
  }
  const clear = b => !things.some(t => b.x0 < t.x1 && b.x1 > t.x0 && b.y0 < t.y1 && b.y1 > t.y0);
  let got = null;
  for (const w of ways) {
    const { ls, k, side } = w, chip = sum && !side ? 28 : 0; // a name on its side goes without its count chip
    const bw = side ? 14 * k : Math.max(across(ls) * k, chip ? 36 : 0), bh = side ? across(ls) * k : 10 * k + (ls.length - 1) * 15 * k + (chip || 4 * k);
    if (fit && bh > r.h - 12) continue;
    const spots = [[side ? r.y + 8 : r.y + 24 - 10 * k, false], [r.y + (r.h - bh) / 2, false], [r.y + r.h - 8 - bh, true]]; if (r.kind === 'outdoor') spots.reverse();
    const at = spots.find(([top]) => clear({ x0: cx - bw / 2, x1: cx + bw / 2, y0: top, y1: top + bh }));
    if (at) { got = { ...w, bh, top: at[0], low: at[1] }; break; }
    if (!got && k === 1 && !side) got = { ...w, bh, top: spots[0][0], low: spots[0][1] }; // nowhere clear: a full-size name at its first spot, over the things, unless a later way finds a clear one (a shrunk or turned name over things is left off)
  }
  if (!got) return `<g class="plabel nofit" data-focus="${key}" data-label-for="${r.id}"></g>`;
  const { ls, k, side, top, low } = got, size = k < 1 ? ` style="font-size:${f1(13 * k)}px"` : '';
  if (side) { const cy = f1(top + got.bh / 2); return `<g class="plabel side" data-focus="${key}" data-label-for="${r.id}"><text class="room-label" x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central" transform="rotate(-90 ${cx} ${cy})"${size}>${esc(name)}</text></g>`; }
  const ty = top + 10 * k, lh = 15 * k;
  return `<g class="plabel ${low ? 'low' : ''}" data-focus="${key}" data-label-for="${r.id}"><text class="room-label" x="${cx}" y="${f1(ty)}" text-anchor="middle"${size}>${ls.length > 1 ? ls.map((l, i) => `<tspan x="${cx}" dy="${i ? f1(lh) : 0}">${esc(l)}</tspan>`).join('') : esc(ls[0])}</text>${badge(sum, cx, ty + (ls.length - 1) * lh + 8)}</g>`;
}
// The layout editor's tools, in a strip on the drawing, with a line under them saying what the active one does. Select is the
// default and also draws a room on empty space, as before; Draw room draws over rooms, things and doors too, for one piece.
const TOOL_ICONS = {
  select: '<path d="M4 2.5l8.5 5.4-3.9 1 2.3 4.1-1.6.9-2.3-4.1L4 12.4z"/>',
  draw: '<rect x="2.5" y="3.5" width="11" height="9" rx="1" stroke-dasharray="2.4 1.8"/>',
  door: '<path d="M1.5 13.5h3M11.5 13.5h3M4.5 13.5v-9a9 9 0 0 1 9 9"/>',
  wide: '<path d="M1.5 8h3.5M11 8h3.5M5 4.5v7M11 4.5v7"/>',
  window: '<rect x="2.5" y="3" width="11" height="10" rx=".8"/><path d="M8 3v10M2.5 8h11"/>',
  undo: '<path d="M5.5 3L2.5 6l3 3M2.5 6h7a3.8 3.8 0 0 1 0 7.6H7"/>',
  done: '<path d="M3 8.5l3.2 3.2L13 4.8"/>',
};
const toolIcon = k => `<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">${TOOL_ICONS[k]}</svg>`;
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']; // the bearings the plan can face, 22.5° apart
function editTools(placingAsset, thing = null) {
  const cur = mapState.tool || 'select';
  const tool = (v, label) => `<button type="button" class="tool" data-action="map-tool" data-value="${v}" aria-pressed="${cur === v}" title="${label}">${toolIcon(v)}<span>${label}</span></button>`;
  const touch = matchMedia('(hover: none)').matches, tap = touch ? 'tap' : 'click', Tap = touch ? 'Tap' : 'Click', back = touch ? '' : ' Esc goes back to Select.'; // a touch screen taps, and has no Esc key
  const hint = placingAsset ? `<b>${Tap} the drawing</b> to pin ${esc(placingAsset.name)} there. <button type="button" class="link" data-action="map-place-cancel">Cancel</button>`
    : cur === 'door' ? `<b>${Tap} a wall</b> to add a door; ${tap} a door to remove it.${back}`
    : cur === 'wide' ? `<b>${Tap} a wall</b> to open it up wide; ${tap} an opening to remove it.${back}`
    : cur === 'window' ? `<b>${Tap} an outside wall</b> to add a window; ${tap} a window to remove it. For the sun, the top of the plan faces <select class="mini" data-action="map-north" aria-label="Which way the top of the plan faces">${COMPASS.map((c, i) => `<option value="${i * 22.5}" ${Math.abs(mapData().north - i * 22.5) < 1 ? 'selected' : ''}>${c}</option>`).join('')}</select>.${back}`
    : cur === 'draw' ? `<b>Drag</b> to draw a room piece, over another room too; same-named pieces join.${back}`
    : thing ? (touch ? `<b>Tap ⟳</b> to turn ${esc(thing.name)}; drag it to move it.` : `<b>R</b> turns ${esc(thing.name)} right, <b>Shift R</b> left (or click ⟳); drag it to move it. Esc lets go.`)
    : `Drag a room to move it, ${mapState.view === 'iso' ? "the picked one’s" : 'its'} corner to resize, empty space to draw one, a thing to pin it. ${Tap} a thing to turn it, a door to remove it.`; // one line from 1100 px up
  return `<div class="map-tools-bar"><div class="map-tools" role="group" aria-label="Layout tools">${tool('select', 'Select')}${tool('draw', 'Draw room')}${tool('door', 'Door')}${tool('wide', 'Wide opening')}${tool('window', 'Window')}<span class="sep" aria-hidden="true"></span>`
    + `<button type="button" class="tool" data-action="map-undo" title="Undo (Ctrl+Z)" aria-keyshortcuts="Control+Z" ${mapUndo.length ? '' : 'disabled'}>${toolIcon('undo')}<span>Undo</span></button>`
    + `<button type="button" class="tool done" data-action="map-mode" data-value="view" title="Done editing">${toolIcon('done')}<span>Done</span></button></div><p class="map-tools-hint">${hint}</p></div>`;
}
// The selected room piece's fields, in a card on the drawing beside the piece (placeRoomCard); on a phone, under the drawing
function roomCard(sel, group) {
  const color = groupStyle(group).color;
  return `<section class="map-room-card" id="map-room-card" aria-label="Selected room">
    <header><b>Room piece</b><span class="size" title="Across × deep">${feetOf(sel.w, sel.h)}</span><button type="button" class="icon" data-action="map-room-close" aria-label="Close" title="Close (Esc)">×</button></header>
    <label class="field"><span>Name</span><input type="text" id="room-name" value="${esc(sel.name)}" data-map="room-name" data-id="${sel.id}" data-keep="room-name:${sel.id}" autocomplete="off"></label>
    <div class="swatches" role="group" aria-label="Color">${[0, 1, 2, 3, 4, 5].map(i => `<button type="button" class="swatch t${i} ${color === i ? 'on' : ''}" data-action="map-room-color" data-value="${i}" aria-label="Color ${i + 1}" aria-pressed="${color === i}"></button>`).join('')}</div>
    <p class="hint">${group.length > 1 ? `One of ${group.length} pieces of ${esc(sel.name)}. ` : ''}Pieces with the same name join into one room, for L-shapes.${sel.kind === 'outdoor' ? ' Outdoor: paved ground with no walls, like a driveway or patio.' : ''}</p>
    <div class="row">${btn(sel.kind === 'outdoor' ? 'Make it a room' : 'Make it outdoor', 'map-room-kind', `data-value="${sel.kind === 'outdoor' ? '' : 'outdoor'}"`)}${btn('Delete piece', 'map-del-room', '', 'btn small danger')}</div>
  </section>`;
}
// The selected component's card, in the room card's place: which way it faces (the arrows point the way the front points on this
// view of the drawing), turn buttons, and taking it off the map
function thingCard(p) {
  const { a, shape } = p, room = assetRoom(a), touch = matchMedia('(hover: none)').matches;
  const arrow = mapState.view === 'iso' ? { n: '↗', e: '↘', s: '↙', w: '↖' } : { n: '↑', e: '→', s: '↓', w: '←' };
  return `<section class="map-room-card map-thing-card" id="map-thing-card" aria-label="Selected component">
    <header><b>Component</b><span class="size" title="Across × deep, as it faces">${feetOf(shape.w, shape.d)}</span><button type="button" class="icon" data-action="map-room-close" aria-label="Close" title="Close (Esc)">×</button></header>
    <p class="thing-name"><span class="glyph" aria-hidden="true">${assetIcon(a)}</span><span>${esc(a.name)}</span></p>
    <div class="field"><span>Facing</span><div class="seg face" role="group" aria-label="Facing">${byCompass().map(f => `<button type="button" data-action="map-face" data-value="${f}" aria-pressed="${shape.facing === f}" aria-label="${faceName(f)}" title="${faceName(f)}"><span aria-hidden="true">${arrow[f]}</span> ${compassOf(f)[0]}</button>`).join('')}</div></div>
    <div class="row">${btn('⟲ Turn left', 'map-turn', `data-value="-1" title="Turn left${touch ? '' : ' (Shift+R)'}" aria-keyshortcuts="Shift+R"`)}${btn('⟳ Turn right', 'map-turn', `data-value="1" title="Turn right${touch ? '' : ' (R)'}" aria-keyshortcuts="R"`)}</div>
    <p class="hint">${a.map.room ? `Laid out in ${esc(room ? room.name : 'its room')} with the room's other things; drag it to pin it by hand.` : `Pinned by hand${room ? ` in ${esc(room.name)}` : ''}; drag it to move it.`}</p>
    <div class="row">${room ? btn('Put in storage', 'map-store', `data-id="${a.id}" title="Keep it in ${esc(room.name)}'s storage: listed with the room, not drawn"`) : ''}${btn('Take off the map', 'map-unplace', `data-id="${a.id}"`)}<a class="btn small ghost" href="#/assets/${a.id}">Open page ↗</a></div>
  </section>`;
}

function map() {
  if (keep.route !== routeKey()) mapState.help = false; // coming (back) to the map: the "?" popover starts closed
  const m = mapData();
  if (!mapState.floor || !m.floors.some(f => f.id === mapState.floor)) mapState.floor = m.floors[0].id;
  const floor = m.floors.find(f => f.id === mapState.floor);
  const rooms = m.rooms.filter(r => r.floor === floor.id);
  const doors = m.doors.filter(d => d.floor === floor.id), windows = m.windows.filter(w => w.floor === floor.id && windowRoom(rooms, w));
  const entries = resolvePlaced(floor.id); const placed = entries.filter(p => !p.lost); placed.forEach((p, i) => { p.n = i + 1; });
  const unplaced = list('assets').filter(a => !hostOf(a) && !isPet(a) && !goneWith(a) && (!a.map || entries.some(p => p.lost && p.a.id === a.id))).sort(by('name'));
  const summary = roomSummary(placed, rooms);
  const edit = mapState.mode === 'edit';
  const sel = edit && mapState.selected ? rooms.find(r => r.id === mapState.selected) : null;
  const placingAsset = mapState.placing ? store.assets[mapState.placing] : null;
  const thingP = edit && !sel && !placingAsset && !mapState.tool && mapState.thing ? placed.find(p => p.a.id === mapState.thing) || null : null; // the component selected for turning (one off this floor, or gone, is let go)
  if (!thingP) mapState.thing = null;

  const groups = roomGroups(rooms);
  const labels = !edit && labelsOn();
  const roomsSvg = rooms.map(r => {
    const group = groups.get(roomKey(r)); const { color } = groupStyle(group);
    return `<g class="room t${color} ${sel && sel.id === r.id ? 'sel' : ''}" data-room="${r.id}">
      <rect class="floor ${r.kind === 'outdoor' ? 'outdoor' : ''}" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}"/>
      <path class="wall ${r.kind === 'outdoor' ? 'curb' : ''}" d="${roomEdges(r, group, doors).map(e => `M${e.x0} ${e.y0}L${e.x1} ${e.y1}`).join('')}"/>
      ${edit ? `<rect class="handle" data-handle="${r.id}" x="${r.x + r.w - 14}" y="${r.y + r.h - 14}" width="14" height="14" rx="3"/>` : ''}
    </g>`; }).join('');
  // the names, one per room on its biggest piece, over the things (planLabel); a thing's box takes in its parts count
  const things = placed.map(({ a, x, y, shape: { w, d } }) => { const num = parts(a.id).length ? 9 : 0; return { x0: x - w / 2 - 4, x1: x + w / 2 + Math.max(4, num), y0: y - d / 2 - Math.max(4, num), y1: y + d / 2 + 4 }; });
  const labelsSvg = [...groups.values()].map(g => groupStyle(g).main).map(r => planLabel(r, summary.get(roomKey(r)), !labels, things)).join('');
  // plan doors: shut, a length of wall in the door's colour; a wide opening is a thinner sill across the gap
  const doorsSvg = doors.map(d => {
    const h = d.dir === 'h', hw = d.w / 2, x0 = h ? d.x - hw : d.x, y0 = h ? d.y : d.y - hw, x1 = h ? d.x + hw : d.x, y1 = h ? d.y : d.y + hw;
    return `<g class="door${d.open || d.w >= 80 ? ' wide' : ''}" data-door="${d.id}"><line class="sill" x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}"/>${edit ? `<rect class="hit" x="${d.x - hw - 6}" y="${d.y - hw - 6}" width="${d.w + 12}" height="${d.w + 12}"/>` : ''}</g>`; }).join('');
  // plan windows: the glass in the wall, pale, with the line of the pane down its middle
  const windowsSvg = windows.map(w => {
    const h = w.dir === 'h', hw = w.w / 2, x0 = h ? w.x - hw : w.x, y0 = h ? w.y : w.y - hw, x1 = h ? w.x + hw : w.x, y1 = h ? w.y : w.y + hw;
    return `<g class="window" data-window="${w.id}"><line class="glass" x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}"/><line class="pane" x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}"/>${edit ? `<rect class="hit" x="${h ? x0 - 4 : x0 - 10}" y="${h ? y0 - 10 : y0 - 4}" width="${h ? w.w + 8 : 20}" height="${h ? 20 : w.w + 8}"/>` : ''}</g>`; }).join('');
  const markersSvg = placed.map(({ a, x, y, auto, n, shape }) => { const st = assetStatusDeep(a.id); const { w, d } = shape; const gs = Math.max(11, Math.min(26, Math.min(w, d) * 0.6)); const fe = edit && frontEdge(0, 0, w, d, shape.facing); return `<g class="marker ${shape.up ? 'up ' : ''}${st.cls} ${auto ? 'auto' : ''} ${thingP && thingP.a.id === a.id ? 'sel' : ''}" data-asset="${a.id}" data-x="${x}" data-y="${y}" transform="translate(${x},${y})"${paintStyle(a)}>
      <rect class="foot-ring" x="${-w / 2 - 6}" y="${-d / 2 - 6}" width="${w + 12}" height="${d + 12}" rx="7"/><rect class="foot" x="${-w / 2}" y="${-d / 2}" width="${w}" height="${d}" rx="3"/>${fe ? `<path class="front" d="M${f1(fe[0][0])} ${f1(fe[0][1])}L${f1(fe[1][0])} ${f1(fe[1][1])}"/>` : ''}
      ${shape.kind === 'car' ? planCar(Math.min(w, d), Math.max(w, d), shape.facing, shape.tall) : shape.up ? planFan(w, d, shape.grille) : `<text class="glyph" y="${gs * 0.36}" text-anchor="middle" font-size="${gs}">${assetIcon(a)}</text>`}
      ${st.parts.length ? `<g class="num"><circle cx="${w / 2}" cy="${-d / 2}" r="9"/><text x="${w / 2}" y="${-d / 2 + 3.5}" text-anchor="middle">${st.parts.length}</text></g>` : ''}
    </g>`; }).join('');
  const pinsSvg = placed.map(({ a, x, y, shape: { d } }) => thingPin(a, x, y - d / 2 - 4)).join(''); // over the room names, as in 3D
  const bg = bgHref(m.bg[floor.id]) ? `<image href="${esc(bgHref(m.bg[floor.id]))}" x="0" y="0" width="${MAP_W}" height="${MAP_H}" preserveAspectRatio="xMidYMid meet" class="bgimg"/>` : '';
  const iso = mapState.view === 'iso'; // editing works in either view (3D maps the pointer back onto the plan: bindMap's pt)

  // a floor switcher only with a second floor to switch to (one floor's name is on the title block; Edit layout adds floors)
  const floorTabs = m.floors.length < 2 ? '' : `<div class="seg">${m.floors.map(f => `<button type="button" aria-pressed="${f.id === floor.id}" data-action="map-floor" data-id="${f.id}">${esc(f.name)}</button>`).join('')}</div>`;
  const viewTabs = `<div class="seg"><button type="button" aria-pressed="${iso}" data-action="map-view" data-value="iso" data-keep-focus="map-view:iso">3D</button><button type="button" aria-pressed="${!iso}" data-action="map-view" data-value="plan" data-keep-focus="map-view:plan">Plan</button></div>${edit || iso ? '' : `<div class="seg"><button type="button" aria-pressed="${labels}" data-action="map-labels" data-keep-focus="map-labels">Labels</button></div>`}`; // data-keep-focus: pressed from the keyboard, the rebuilt button keeps it
  const statusRows = placed.map(({ a, n }) => ({ a, n, st: assetStatusDeep(a.id) }));
  const worstRow = statusRows.filter(r => needsLook(r.st.cls)).sort((x, y) => WORST.indexOf(x.st.cls) - WORST.indexOf(y.st.cls))[0];
  const worstLine = worstRow ? (() => { const more = statusRows.filter(r => r !== worstRow && r.st.cls === worstRow.st.cls).length; return `<span class="worst-line"><button type="button" class="worst ${worstRow.st.cls}" data-action="map-show" data-id="${worstRow.a.id}">${LOOK[worstRow.st.cls]}: ${esc(worstRow.a.name)}${more ? ` +${more}` : ''}</button></span>`; })() : ''; // its own line, so the page head stays one row

  // editing: the floor and its image in the side panel; the tools and the selected room's card stand on the drawing (editTools, roomCard)
  const panel = edit ? `
      <section class="card"><header><h2>Editing ${esc(floor.name)}</h2></header>
        <div class="map-panel">
          <label class="field"><span>Floor name</span><input type="text" value="${esc(floor.name)}" data-map="floor-name" data-id="${floor.id}" data-keep="floor-name:${floor.id}"></label>
          <div class="row">${btn('+ Floor', 'map-add-floor')}${btn('Load traced house', 'map-load-house')}${m.floors.length > 1 && !rooms.length && !placed.length ? btn('Delete floor', 'map-del-floor', '', 'btn small danger') : ''}</div>
          <div class="field"><span>Floor plan image (optional)</span><span class="row">${m.bg[floor.id] ? btn('Remove image', 'map-bg-remove', '', 'btn small') : ''}<label class="btn small" tabindex="0">Upload<input type="file" accept="image/*" data-action="map-bg" hidden></label></span></div>
        </div>
      </section>
      <section class="card"><header><h2>Place components</h2><span class="more">${unplaced.length}</span></header>
        ${unplaced.length ? `<ul class="rows">${unplaced.map(a => `<li class="place-row"><span class="t">${assetIcon(a)} ${esc(a.name)}<span class="sub">${esc(a.area || '')}</span></span><span class="row place-ctl"><select class="mini" data-map="place-room" data-id="${a.id}" aria-label="Room for ${esc(a.name)}"><option value="">Room…</option>${roomOptions('').replace(/^<option[^>]*>[^<]*<\/option>/, '')}</select>${btn(mapState.placing === a.id ? 'Pinning…' : 'Pin', 'map-place', `data-id="${a.id}" aria-pressed="${mapState.placing === a.id}"`, mapState.placing === a.id ? 'btn small primary' : 'btn small ghost')}</span></li>`).join('')}</ul>` : `<div class="empty">Every asset is on the map. Add more under Assets.</div>`}
      </section>
      ${(st => st.length ? `<section class="card"><header><h2>In storage</h2><span class="more">${st.length}</span></header><ul class="rows">${st.sort(by('name')).map(a => `<li><span class="t">${assetIcon(a)} ${esc(a.name)}<span class="sub">${esc((assetRoom(a) || {}).name || '')}</span></span>${btn('Draw it', 'map-unstore', `data-id="${a.id}" aria-label="Draw ${esc(a.name)} on the map"`, 'btn small ghost')}</li>`).join('')}</ul></section>` : '')(storedOn(floor.id))}
      ${placed.length ? `<section class="card"><header><h2>On this floor</h2></header><ul class="rows">${placed.map(p => p.a).sort(by('name')).map(a => `<li><span class="t"><button type="button" class="link pick" data-action="map-pick" data-id="${a.id}" aria-pressed="${mapState.thing === a.id}">${assetIcon(a)} ${esc(a.name)}</button><span class="sub">${a.map.room ? esc((assetRoom(a) || {}).name || '') : 'pinned'}</span></span>${btn('Unplace', 'map-unplace', `data-id="${a.id}"`, 'btn small ghost')}</li>`).join('')}</ul></section>` : ''}`
    : mapList(floor, statusRows);

  // the plan fits the rooms when just looking, with a strip above for the Find pill and, where the title block stands on the
  // drawing (the rail width up; narrower, it steps under the plan), one below for it; editing shows the whole canvas to draw on,
  // run out past an edge only where a room or thing lies beyond it (so a yard behind the house can still be seen and moved).
  // With the title under it, a plan in a taller box sits at the bottom, so the spare height goes to the pill, not above the title.
  // With the title on it, data-foot keeps the fitted box, and bindCamera runs the strip on down until the rooms clear the title (planFoot).
  const below = matchMedia(MAP_RAIL).matches ? 110 : 40;
  const pb = !rooms.length ? [0, 0, MAP_W, MAP_H] : edit ? (() => {
    const bx = [...rooms.map(r => [r.x, r.y, r.x + r.w, r.y + r.h]), ...placed.filter(p => p.x != null).map(p => [p.x - p.shape.w / 2, p.y - p.shape.d / 2, p.x + p.shape.w / 2, p.y + p.shape.d / 2])];
    const lo = i => Math.min(...bx.map(b => b[i])), hi = i => Math.max(...bx.map(b => b[i]));
    const x0 = lo(0) < 0 ? lo(0) - 20 : 0, y0 = lo(1) < 0 ? lo(1) - 20 : 0, x1 = hi(2) > MAP_W ? hi(2) + 20 : MAP_W, y1 = hi(3) > MAP_H ? hi(3) + 20 : MAP_H;
    return [x0, y0, x1 - x0, y1 - y0];
  })() : (() => { const x0 = Math.min(...rooms.map(r => r.x)) - 40, y0 = Math.min(...rooms.map(r => r.y)) - 110; return [x0, y0, Math.max(...rooms.map(r => r.x + r.w)) + 40 - x0, Math.max(...rooms.map(r => r.y + r.h)) + below - y0]; })();
  // the selected thing's card renders with the page (so a rebuild keeps its scroll): in the rail in place of the list where there is
  // one, else floating on the drawing (on a phone, under it). bindMap's selHere makes the same call.
  const rail = !edit && matchMedia(MAP_RAIL).matches, selA = !edit && store.assets[mapState.sel], cardId = selA && placed.some(p => p.a.id === (hostOf(selA) || selA).id) ? selA.id : null;
  const cardEl = `<div class="map-card" id="map-card" role="region" aria-labelledby="map-card-name" tabindex="-1" ${cardId ? `data-id="${cardId}"` : 'hidden'}>${cardId ? cardHtml(cardId, rail) : ''}</div>`;
  const sheet = edit ? `x="${pb[0]}" y="${pb[1]}" width="${pb[2]}" height="${pb[3]}"` : `x="-600" y="-600" width="${MAP_W + 1200}" height="${MAP_H + 1200}"`; // the paper runs past the canvas when the view reaches beyond it
  const planSvg = `<svg id="map-svg" viewBox="${pb.join(' ')}" ${!edit && rooms.length && below === 110 ? `data-foot="${pb.join(' ')}"` : ''} ${below < 110 && !edit ? 'preserveAspectRatio="xMidYMax meet"' : ''} xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <defs><pattern id="grid" width="${SNAP * 5}" height="${SNAP * 5}" patternUnits="userSpaceOnUse"><path d="M ${SNAP * 5} 0 L 0 0 0 ${SNAP * 5}" class="gridline"/></pattern></defs>
          <rect ${sheet} class="ground"/>${bg}<rect ${sheet} fill="url(#grid)" class="gridfill"/>
          <g id="rooms">${roomsSvg}</g><g id="doors">${doorsSvg}</g><g id="windows">${windowsSvg}</g><g id="markers">${markersSvg}</g><g id="plabels">${labelsSvg}</g><g class="thing-pins">${pinsSvg}</g>${thingP ? `<g id="handles">${(() => { const { x, y, shape: { w, d } } = thingP, right = x - w / 2 < 60; return turnHandle(thingP.a.id, right ? x + w / 2 : x - w / 2, y - d / 2, right ? 13 : -13, -13); })()}</g>` : ''}<g id="scratch"></g>
        </svg>`;

  return `
    ${head('Map', { eyebrow: `${new Set(m.rooms.map(r => `${r.floor}|${roomKey(r)}`)).size} rooms · ${list('assets').filter(a => !goneWith(a) && ((a.map && (a.map.x != null || m.rooms.some(r => r.floor === a.map.floor && roomKey(r) === a.map.room))) || hostOf(a))).length} of ${list('assets').filter(a => !isPet(a) && !goneWith(a)).length} components placed${edit ? '' : worstLine}`, actions: floorTabs + viewTabs + (edit ? btn('Done editing', 'map-mode', 'data-value="view"', 'btn primary small') : btn('Edit layout', 'map-mode', 'data-value="edit"', 'btn small')) })}
    ${!rooms.length && !edit ? `<div class="callout"><p><b>No rooms on ${esc(floor.name)} yet.</b> Draw a few rooms, or upload a floor plan image as the background, then place components. Rough is fine; this is a stage, not a survey.</p><div class="row">${btn('Load my house', 'map-load-house', '', 'btn primary small')}${btn('Edit layout', 'map-mode', 'data-value="edit"', 'btn small')}</div></div>` : ''}
    <div class="map-layout ${edit ? '' : 'railed'}">
      <div class="map-wrap ${edit ? 'edit' : ''} ${placingAsset || mapState.tool === 'door' || mapState.tool === 'wide' || mapState.tool === 'window' ? 'placing' : ''} ${iso ? 'iso' : 'plan'} ${labels ? 'labels' : ''}"${iso && !edit ? ` style="${skyAt(Date.now(), m.north).sheet}"` : ''}>
        ${edit ? editTools(placingAsset, thingP && thingP.a) : ''}
        ${iso ? isoSvg(rooms, doors, placed, m.bg[floor.id], summary, edit ? { edit: { sel: sel && sel.id, thing: thingP && thingP.a.id } } : { under: below < 110 }) : planSvg}
        <div class="map-tip" id="map-tip" hidden></div>
        ${rail ? '' : cardEl}${sel ? roomCard(sel, groups.get(roomKey(sel)) || [sel]) : thingP ? thingCard(thingP) : ''}
        <button type="button" class="btn small map-reset" data-action="map-reset" hidden>Whole floor</button>
        ${edit ? '' : `<button type="button" class="map-find" data-action="find"><span class="ico" aria-hidden="true">⌕</span>Find something<kbd>Ctrl K</kbd></button>
        <button type="button" class="map-help" data-action="map-help" aria-expanded="${mapState.help}" aria-controls="map-help-pop" aria-label="How to read the drawing">?</button>
        <div class="map-help-pop" id="map-help-pop" role="note" ${mapState.help ? '' : 'hidden'}><b>Reading the drawing</b><ul>
          <li>Scroll or pinch to zoom, drag to pan. Double-click empty ground for the whole floor.</li>
          <li>Point at (or tap) a room to name it in the corner; click its floor to zoom in. In Plan, <b>Labels</b> writes the names on the floor; zoom in for rooms too small to fit one.</li>
          <li>Point at a thing for its name and status; click or tap it for its card. <b>Open page</b> leaves the map.</li>
          <li>A number on a thing counts the parts docked inside it.</li>
          <li>The light is the light outside now: the sun or moon out past the house the way it lies, the house's shadow, and after dark the windows lit. Windows you add (<b>Edit layout</b>, <b>Window</b>) let the sun in, and say there which way the top of the plan faces.</li>
          <li><kbd>[</kbd> <kbd>]</kbd> step through things, <kbd>Esc</kbd> closes, <kbd>Ctrl K</kbd> searches everything.</li></ul></div>`}
        <div class="sheet-title"><b>${esc(floor.name)}<span class="sheet-room" id="sheet-room"></span></b><span>${new Set(rooms.map(roomKey)).size} rooms · ${placed.length} component${placed.length === 1 ? '' : 's'}${doors.length ? ` · ${doors.length} doors` : ''}${windows.length ? ` · ${windows.length} window${windows.length === 1 ? '' : 's'}` : ''}</span><span class="sheet-view"><span class="sv">${edit ? `Editing layout · ${iso ? '3D' : 'Plan'}` : iso ? 'Isometric · 30°' : 'Plan'} · Home Base${northArrow(m.north, iso)}</span>${labels ? '<span class="map-crowd"></span>' : ''}</span>
          <span class="map-key" role="group" aria-label="Key"><i class="over"></i>overdue<i class="soon"></i>due soon<i class="todo"></i>to-do<i class="ok"></i>ok<i class="none"></i>none</span></div>
      </div>
      <aside class="map-side ${edit ? '' : 'rail'} ${rail && cardId ? 'carded' : ''}">${panel}${rail ? cardEl : ''}</aside>
    </div>`;
}

// The rail beside the drawing: what stands on this floor, in the order the drawing numbers it, with docked parts folded under
// their host (open by itself only when a part needs a look). "Needs attention" keeps just the overdue, due-soon and to-do ones.
const needsLook = cls => cls === 'over' || cls === 'soon' || cls === 'todo';
const LOOK = { over: 'Overdue', soon: 'Due soon', todo: 'Open to-do' };
const partsLook = new Map(), partsTouched = new Set(); // host id → whether one of its parts needed a look at the last render; folds the user opened or shut since
function mapList(floor, rows) {
  const look = mapState.list === 'attention', hits = rows.filter(r => needsLook(r.st.cls));
  // a fold keeps its open/shut for the session (data-keep), except that a part newly needing a look unfolds it again, and a fold
  // that unfolded by itself folds again once nothing in it needs a look (unless the user has toggled it since). In the remembered
  // state too, since the change may have come while the map was not on screen or the list showed only attention
  for (const { a, st } of rows) if (st.parts.length) {
    const open = st.parts.some(c => needsLook(assetStatus(c.id).cls)), k = `parts-${a.id}`;
    if (partsLook.has(a.id) && partsLook.get(a.id) !== open && (open || !partsTouched.has(k))) { keep.open.set(k, open); partsTouched.delete(k); const was = document.querySelector(`details[data-keep="${k}"]`); if (was) was.open = open; } // the live fold too: keepState reads it after this
    partsLook.set(a.id, open);
  }
  const seg = `<div class="seg map-list-seg"><button type="button" aria-pressed="${!look}" data-action="map-list" data-value="all">All <span>${rows.length}</span></button><button type="button" aria-pressed="${look}" data-action="map-list" data-value="attention">Needs attention <span>${hits.length}</span></button></div>`;
  const room = a => esc((assetRoom(a) || {}).name || 'pinned');
  const partRow = (c, host) => { const cs = assetStatus(c.id); const via = c.parent && c.parent !== host.id ? store.assets[c.parent] : null; return `<li class="part" data-hl="${host.id}"><span class="key dim">↳</span><a class="t" href="#/assets/${c.id}"><span class="nm">${assetIcon(c)} ${esc(c.name)}</span><span class="sub">${via ? `in ${esc(via.name)} · ` : ''}${esc(cs.label)}</span></a><i class="dot ${cs.cls}"></i></li>`; };
  const row = ({ a, st }) => {
    const line = `<span class="key icon">${assetIcon(a)}</span><a class="t" href="#/assets/${a.id}"><span class="nm">${esc(a.name)}</span><span class="sub">${room(a)}${st.parts.length ? ` · ${st.parts.length} inside` : ''} · ${esc(st.label)}</span></a>`;
    if (!st.parts.length) return `<li data-hl="${a.id}">${line}<i class="dot ${st.cls}"></i></li>`;
    if (look) { const due = st.parts.filter(c => needsLook(assetStatus(c.id).cls)); return `<li class="host" data-hl="${a.id}"><div class="host-line">${line}<i class="dot ${st.cls}"></i></div>${due.length ? `<ul class="rows keyed">${due.map(c => partRow(c, a)).join('')}</ul>` : ''}</li>`; } // parts nest under their host, so the count is of rows
    return `<li class="host" data-hl="${a.id}"><details data-keep="parts-${a.id}" ${partsLook.get(a.id) ? 'open' : ''}><summary>${line}<span class="twist" aria-hidden="true"></span><i class="dot ${st.cls}"></i></summary><ul class="rows keyed">${st.parts.map(c => partRow(c, a)).join('')}</ul></details></li>`;
  };
  // each room's storage, after the drawn things: one fold per room, its things linked. Stored things needing a look show while only those are listed
  const byRoom = new Map(); for (const a of storedOn(floor.id)) { const k = a.map.room; if (!byRoom.has(k)) byRoom.set(k, []); byRoom.get(k).push(a); }
  const stores = [...byRoom].map(([k, items]) => { const r = mapData().rooms.find(x => x.floor === floor.id && roomKey(x) === k); return { k, name: r ? r.name : k, items: items.sort(by('name')) }; }).sort((x, y) => x.name.localeCompare(y.name));
  const storeRow = ({ k, name, items }) => {
    const sts = items.map(a => ({ a, st: assetStatusDeep(a.id) })), want = look ? sts.filter(x => needsLook(x.st.cls)) : sts; if (!want.length) return '';
    const worst = sts.map(x => x.st.cls).sort((x, y) => WORST.indexOf(x) - WORST.indexOf(y))[0];
    const item = ({ a, st }) => `<li class="part"><span class="key dim">↳</span><a class="t" href="#/assets/${a.id}"><span class="nm">${assetIcon(a)} ${esc(a.name)}</span><span class="sub">${esc(st.label)}</span></a><i class="dot ${st.cls}"></i></li>`;
    const line = `<span class="key icon">📦</span><span class="t"><span class="nm">${esc(name)} storage</span><span class="sub">${items.length} thing${items.length === 1 ? '' : 's'} kept here</span></span>`;
    return look ? `<li class="host"><div class="host-line">${line}<i class="dot ${worst}"></i></div><ul class="rows keyed">${want.map(item).join('')}</ul></li>`
      : `<li class="host stored"><details data-keep="stored-${esc(floor.id)}-${esc(k)}"><summary>${line}<span class="twist" aria-hidden="true"></span><i class="dot ${worst}"></i></summary><ul class="rows keyed">${want.map(item).join('')}</ul></details></li>`;
  };
  const storeHtml = stores.map(storeRow).join('');
  const shown = look ? hits : rows;
  const body = !rows.length && !stores.length ? `<div class="empty">Nothing on this floor yet. Give an asset a room (edit the asset, or Edit layout here) and it appears.</div>`
    : !shown.length && !storeHtml ? `<div class="empty">Nothing on ${esc(floor.name)} needs attention.</div>` : `<ul class="rows keyed">${shown.map(row).join('')}${storeHtml}</ul>`;
  return `<section class="card map-list"><header><h2>On ${esc(floor.name)}</h2>${rows.length || stores.length ? seg : ''}</header><div class="map-list-scroll" data-keep-scroll="map-rail">${body}</div></section>`;
}
// The list filter, the Labels toggle, the eyebrow's worst line (selects it on the drawing) and the "?" popover. The popover also
// closes when a card opens (selectAsset) and when the map is left (map()), so it never stays open unseen.
function closeHelp() { mapState.help = false; const pop = $('#map-help-pop'), b = $('.map-help'); if (pop) pop.hidden = true; if (b) b.setAttribute('aria-expanded', 'false'); return b; }
document.addEventListener('click', e => {
  const el = e.target.closest('[data-action]'); const a = el && el.dataset.action; const pop = $('#map-help-pop');
  if (pop && !pop.hidden && a !== 'map-help' && !e.target.closest('#map-help-pop')) closeHelp(); // a click anywhere else closes it
  const fold = e.target.closest('details[data-keep^="parts-"] > summary'); if (fold && !e.target.closest('a')) partsTouched.add(fold.parentElement.dataset.keep); // the user's own open/shut (Enter and Space on a summary click it too)
  if (a === 'map-list') { mapState.list = el.dataset.value === 'attention' ? 'attention' : 'all'; try { localStorage.setItem('hb.maplist', mapState.list); } catch {} const sc = $('.map-list-scroll'); if (sc) sc.scrollTop = 0; render(); }
  else if (a === 'map-labels') { mapState.labels = !labelsOn(); try { localStorage.setItem('hb.maplabels', mapState.labels ? '1' : '0'); } catch {} render(); }
  else if (a === 'map-show') { const it = store.assets[el.dataset.id]; if (it) { Object.assign(mapState, { mode: 'view', sel: it.id, focusAsset: it.id, placing: null, tool: null, cardKey: 'card' }); render(); } } // cardKey: focus goes into the card the rebuild opens
  else if (a === 'map-help' && pop) { mapState.help = pop.hidden; pop.hidden = !mapState.help; el.setAttribute('aria-expanded', String(mapState.help)); }
});
document.addEventListener('keydown', e => { const pop = $('#map-help-pop'); if (e.key === 'Escape' && pop && !pop.hidden && pop.offsetParent && !document.querySelector('dialog[open]')) { const b = closeHelp(); if (b) b.focus(); e.stopImmediatePropagation(); } }); // Esc closes the popover before anything else, while it shows; over it, a dialog (finder, editor, picker) takes Esc for itself

// Count badge next to a room name, colored by the worst status inside.
function badge(sum, x, y, anchor = 'middle') { if (!sum) return ''; const w = sum.n > 9 ? 36 : 28; const bx = anchor === 'start' ? x : x - w / 2; return `<g class="chip ${sum.cls}"><rect x="${bx}" y="${y}" width="${w}" height="20" rx="10"/><text x="${bx + w / 2}" y="${y + 14.5}" text-anchor="middle">${sum.n}</text></g>`; }

// Isometric view: the plan projected at 30° and built like an architect's model on a blueprint sheet. Exterior walls at the back stand full
// height; every other wall is cut low (a section cut) so each room stays open. Walls are solid boxes, the floor is a slab, doors swing.
const ISO_H = 64, ISO_L = 22, ISO_CHUNK = 40, SLAB = 10, WALL_EXT = 10, WALL_INT = 6;
const isoP = (x, y, z = 0) => ({ X: (x - y) * 0.866, Y: (x + y) * 0.5 - z });
// The other way, for editing in 3D: the plan point a drawing point q stands over, at height z (isoP's inverse)
const planOf = (q, z = 0) => ({ x: q.x / 1.732 + q.y + z, y: q.y + z - q.x / 1.732 });
// The floor under q: indoors at 0, else a paved area's ground at -SLAB (pinning a thing there)
function floorPt(q) {
  const at = p => roomAt({ floor: mapState.floor, ...p }), p = planOf(q), r = at(p); if (r && r.kind !== 'outdoor') return p;
  const o = planOf(q, -SLAB), ro = at(o); return ro && ro.kind === 'outdoor' ? o : p;
}
// Where a click on the 3D drawing meets a wall, for Door and Wide opening: of the heights up the walls that the point could stand
// at, the highest one inside a wall is the face the eye sees there (higher is nearer the viewer). None: the floor under it, and
// placeDoor takes the nearest wall within reach as in Plan.
function isoWallPoint(q) {
  const pieces = wallPieces(mapData().rooms.filter(r => r.floor === mapState.floor && r.kind !== 'outdoor'), []); let best = null;
  for (let z = 0; z <= ISO_H; z += 2) {
    const p = planOf(q, z);
    for (const w of pieces) {
      if (z > w.h + 1) continue;
      const t = w.horiz ? Math.min(Math.max(p.x, w.x0), w.x1) : Math.min(Math.max(p.y, w.y0), w.y1), dist = w.horiz ? Math.hypot(p.x - t, p.y - w.y0) : Math.hypot(p.x - w.x0, p.y - t);
      if (dist <= w.t / 2 + 3 && (!best || z > best.z)) best = { z, p };
    }
  }
  return best ? best.p : planOf(q);
}
const f1 = n => n.toFixed(1);
const isoPts = arr => arr.map(p => `${f1(p.X)},${f1(p.Y)}`).join(' ');
// A solid box from z=0 up to h: its top and the two faces that face the camera (+x on the right, +y on the left).
const isoBox = (x0, y0, x1, y1, h, cls = '', z0 = 0) => `<g class="box ${cls}"><polygon class="fy" points="${isoPts([isoP(x0, y1, z0), isoP(x1, y1, z0), isoP(x1, y1, z0 + h), isoP(x0, y1, z0 + h)])}"/><polygon class="fx" points="${isoPts([isoP(x1, y0, z0), isoP(x1, y1, z0), isoP(x1, y1, z0 + h), isoP(x1, y0, z0 + h)])}"/><polygon class="ft" points="${isoPts([isoP(x0, y0, z0 + h), isoP(x1, y0, z0 + h), isoP(x1, y1, z0 + h), isoP(x0, y1, z0 + h)])}"/></g>`;
// Every wall piece on a floor, cut wherever any room starts or ends and with door gaps carved; exterior when no room lies on its other side.
function wallPieces(rooms, doors) {
  const groups = roomGroups(rooms); const out = [];
  for (const r of rooms) for (const e of roomEdges(r, groups.get(roomKey(r)), doors, rooms)) {
    const horiz = e.y0 === e.y1, mx = (e.x0 + e.x1) / 2, my = (e.y0 + e.y1) / 2;
    const nx = horiz ? 0 : e.side === 'left' ? -1 : 1, ny = horiz ? (e.side === 'top' ? -1 : 1) : 0;
    const ext = !rooms.some(o => o.id !== r.id && mx + nx > o.x && mx + nx < o.x + o.w && my + ny > o.y && my + ny < o.y + o.h);
    const back = e.side === 'top' || e.side === 'left';
    out.push({ ...e, horiz, room: r, ext, h: ext && back ? ISO_H : ISO_L, t: ext ? WALL_EXT : WALL_INT });
  }
  return out;
}
// ---- the sun through the windows. Where the sun is comes off the clock: the date and time, for a latitude of 45° north and the
// Pacific clock's own meridian (120° west, so the sun is highest about noon standard time). Good to a degree or two, which is
// plenty for a patch of light on the floor.
const SUN_LAT = 45, SUN_LON = -120, rad = d => d * Math.PI / 180;
// Its bearing (degrees clockwise from north) and height over the horizon (degrees) at time t
function sunAt(t) {
  const d = new Date(t), n = (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 0)) / 864e5, lat = rad(SUN_LAT);
  const dec = rad(23.44 * Math.sin(rad(360 / 365 * (284 + n)))), B = rad(360 / 365 * (n - 81)), eot = 9.87 * Math.sin(2 * B) - 7.53 * Math.cos(B) - 1.5 * Math.sin(B); // minutes the sundial runs ahead of the clock
  const H = rad((d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60 + 4 * SUN_LON + eot) / 4 - 180); // the hour angle: 0 at solar noon
  const el = Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(H));
  return { az: Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(lat) - Math.tan(dec) * Math.cos(lat)) * 180 / Math.PI + 180, el: el * 180 / Math.PI };
}
// The moon: its bearing and height as the sun's, how much of it is lit (0 new, 1 full) and whether it is growing. Its chief wobbles
// only, good to a degree or so: plenty to draw it.
function moonAt(t) {
  const d = t / 864e5 - 10957.5, e = rad(23.4397), lat = rad(SUN_LAT); // d: days from noon on 1 January 2000
  const L = rad(218.316 + 13.176396 * d), M = rad(134.963 + 13.064993 * d), F = rad(93.272 + 13.22935 * d);
  const l = L + rad(6.289) * Math.sin(M), b = rad(5.128) * Math.sin(F); // where it stands along the sun's path, and off it
  const ra = Math.atan2(Math.sin(l) * Math.cos(e) - Math.tan(b) * Math.sin(e), Math.cos(l)), dec = Math.asin(Math.sin(b) * Math.cos(e) + Math.cos(b) * Math.sin(e) * Math.sin(l));
  const H = rad(280.16 + 360.9856235 * d + SUN_LON) - ra, el = Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(H));
  const Ms = rad(357.5291 + 0.98560028 * d), Ls = Ms + rad(1.9148 * Math.sin(Ms) + 0.02 * Math.sin(2 * Ms) + 0.0003 * Math.sin(3 * Ms)) + rad(102.9372) + Math.PI; // the sun's place on its path
  const k = ((l - Ls) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI); // how far round from the sun: 0 new, half a turn full
  return { az: Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(lat) - Math.tan(dec) * Math.cos(lat)) * 180 / Math.PI + 180, el: el * 180 / Math.PI, lit: (1 - Math.cos(k)) / 2, waxing: k < Math.PI };
}
const clamp01 = v => Math.max(0, Math.min(1, v));
const mixHex = (a, b, t) => '#' + [1, 3, 5].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('');
// The light outside at time t, for a plan whose top faces north: the sun and moon, each with (x, y), its way on the plan; night (0 by
// day, 1 once the sun is 8° down); warm, the sun low and golden; the shadow the house casts (its way per unit of length, its length
// and how dark), from the sun or else a bright moon; and the colours that follow, the outer faces of the walls and the slab (vars,
// for the drawing) and the sheet (for the sheet it lies on). The inside keeps its own colours: its lights are on.
function skyAt(t, north = 0) {
  const way = b => { const a = rad(b.az - north); return { ...b, x: Math.sin(a), y: -Math.cos(a) }; };
  const sun = way(sunAt(t)), moon = way(moonAt(t)), night = clamp01((2 - sun.el) / 10), up = clamp01(sun.el / 8), warm = sun.el > 0 ? clamp01(1 - sun.el / 18) : 0;
  const moonUp = clamp01(moon.el / 8) * moon.lit;
  const face = (nx, ny) => { // a wall facing (nx, ny): lit as the sun falls on it, by day; by the moon, faintly, by night
    const d = Math.max(0, sun.x * nx + sun.y * ny) * Math.cos(rad(sun.el)), m = Math.max(0, moon.x * nx + moon.y * ny) * Math.cos(rad(moon.el)) * moonUp;
    return mixHex(mixHex('#6f86a6', mixHex('#f4f8fc', '#ffd08a', warm * 0.55), 0.3 + 0.7 * up * d), mixHex('#2e4364', '#7d93b5', 0.1 + 0.55 * m), night);
  };
  const cast = sun.el > 0 ? { x: -sun.x, y: -sun.y, len: Math.min(170, ISO_H * 1.3 / Math.tan(rad(Math.max(sun.el, 1)))), op: 0.2 + 0.25 * up }
    : night > 0.9 && moonUp > 0.3 ? { x: -moon.x, y: -moon.y, len: Math.min(150, ISO_H * 1.3 / Math.tan(rad(moon.el))), op: 0.3 * moonUp } : null;
  return { sun, moon, night, warm, cast,
    vars: `--out-x:${face(1, 0)};--out-y:${face(0, 1)};--slab-x:${mixHex('#16325a', '#0a1a33', night)};--slab-y:${mixHex('#0c1f3b', '#050f22', night)}`,
    sheet: `--sheet-0:${mixHex('#1f4a7c', '#122a4c', night)};--sheet:${mixHex('#1c4270', '#0c1f3d', night)};--sheet-2:${mixHex('#112a4d', '#06122a', night)}` };
}
// The convex hull of [x, y] points
function hull(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]), cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), lo = [], hi = [];
  for (const q of p) { while (lo.length > 1 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of p.reverse()) { while (hi.length > 1 && cr(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop(); hi.push(q); }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}
// The sun, or the moon while the sun is down, on the drawing: at its edge (view, inset), the way it lies from the middle as seen from
// above the house, higher up the higher it stands; slid along the edge, if need be, to the nearest place clear of the house (sil: its
// outline on the drawing), and behind everything. Sized to the drawing, so a phone shows it as large. The moon shows its phase, lit on
// the right while it grows.
function skyBody(sky, sil, view, sfx) {
  const b = sky.sun.el > -1 ? sky.sun : sky.moon.el > 0 ? sky.moon : null; if (!b) return '';
  const u = (view[2] - view[0]) / 100, g = Math.cos(rad(Math.max(0, b.el))), dX = (b.x - b.y) * 0.866 * g, dY = (b.x + b.y) * 0.5 * g - Math.sin(rad(Math.max(0, b.el)));
  const x0 = view[0] + 3.4 * u, y0 = view[1] + 3.4 * u, x1 = view[2] - 3.4 * u, y1 = view[3] - 3.4 * u, W = x1 - x0, H = y1 - y0, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  if (W <= 0 || H <= 0) return '';
  const t = Math.min(dX ? (dX > 0 ? x1 - cx : x0 - cx) / dX : Infinity, dY ? (dY > 0 ? y1 - cy : y0 - cy) / dY : Infinity), ex = cx + dX * t, ey = cy + dY * t;
  const at = q => { q = ((q % (2 * (W + H))) + 2 * (W + H)) % (2 * (W + H)); return q < W ? [x0 + q, y0] : q < W + H ? [x1, y0 + q - W] : q < 2 * W + H ? [x1 - (q - W - H), y1] : [x0, y1 - (q - 2 * W - H)]; };
  const q0 = Math.abs(ey - y0) < 1e-6 ? ex - x0 : Math.abs(ex - x1) < 1e-6 ? W + ey - y0 : Math.abs(ey - y1) < 1e-6 ? W + H + x1 - ex : 2 * W + H + y1 - ey;
  const seg = (P, A, B) => { const vx = B[0] - A[0], vy = B[1] - A[1], k = clamp01(((P[0] - A[0]) * vx + (P[1] - A[1]) * vy) / (vx * vx + vy * vy || 1)); return Math.hypot(P[0] - A[0] - k * vx, P[1] - A[1] - k * vy); };
  const inside = P => sil.length > 2 && sil.every((A, i) => { const B = sil[(i + 1) % sil.length]; return (B[0] - A[0]) * (P[1] - A[1]) - (B[1] - A[1]) * (P[0] - A[0]) >= 0; }) || sil.every((A, i) => { const B = sil[(i + 1) % sil.length]; return (B[0] - A[0]) * (P[1] - A[1]) - (B[1] - A[1]) * (P[0] - A[0]) <= 0; });
  const vw = view[2] - view[0], vh = view[3] - view[1], under = P => (P[0] > view[2] - 0.32 * vw && P[1] < view[1] + 0.16 * vh) || (P[0] < view[0] + 0.36 * vw && P[1] > view[3] - 0.18 * vh); // the page's buttons (top right) and title (bottom left) stand over these
  const clear = P => !under(P) && !inside(P) && sil.every((A, i) => seg(P, A, sil[(i + 1) % sil.length]) > 3 * u);
  let P = null;
  for (let k = 0; k * 2 * u < W + H && !P; k++) for (const sg of k ? [1, -1] : [1]) { const Q = at(q0 + sg * k * 2 * u); if (clear(Q)) { P = Q; break; } }
  if (!P) return '';
  const tr = `transform="translate(${f1(P[0])},${f1(P[1])})"`;
  if (b === sky.sun) return `<g class="sky-sun${sky.warm > 0.6 ? ' low' : ''}" ${tr}><circle r="${f1(3.2 * u)}" fill="url(#sunglow${sfx})"/><circle class="disc" r="${f1(1.1 * u)}"/></g>`;
  const r = u, f = b.lit, rx = r * Math.abs(1 - 2 * f), w = b.waxing; // the lit edge round one side, then the shadow's edge back
  return `<g class="sky-moon" ${tr}><circle r="${f1(2.6 * u)}" fill="url(#moonglow${sfx})" style="opacity:${(0.3 + 0.7 * f).toFixed(2)}"/><circle class="dark" r="${f1(r)}"/><path class="lit" d="M0 ${f1(-r)}A${f1(r)} ${f1(r)} 0 0 ${w ? 1 : 0} 0 ${f1(r)}A${f1(rx)} ${f1(r)} 0 0 ${(f < 0.5) === w ? 0 : 1} 0 ${f1(-r)}Z"/></g>`;
}
// A polygon ([x, y] points) cut to what of it lies in the rectangle r
function clipRect(pts, r) {
  for (const [i, lim, dir] of [[0, r.x, 1], [0, r.x + r.w, -1], [1, r.y, 1], [1, r.y + r.h, -1]]) {
    const out = [];
    for (let j = 0; j < pts.length; j++) {
      const p = pts[j], q = pts[(j + 1) % pts.length], pin = (p[i] - lim) * dir >= 0, qin = (q[i] - lim) * dir >= 0;
      if (pin) out.push(p);
      if (pin !== qin) { const t = (lim - p[i]) / (q[i] - p[i]); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
    }
    if (!(pts = out).length) break;
  }
  return pts;
}
// A window is 4 ft across unless its wall is shorter, its sill 3 ft up and its head at 6 ft 8 in: true heights, which the light
// is worked out from (a wall standing full height in 3D draws the window at them, scaled as the wall is)
const WIN_W = ft(4), WIN_SILL = ft(3), WIN_HEAD = ft(6.67);
let sunDrawn = 0; // when a drawing last showed the light outside (catTick draws it again as the sun and moon move on)
// The sunlight on the floor: through each window with the sun on its outside and at least 4° up, its four panes cast down into
// the room, cut to the room (a same-named room's other pieces too, as no wall stands between them). Each: the window, its room,
// the patches ([x, y] polygons on the plan; none when the light lands on the far wall, short of the floor), P(s, h), the spot on
// the floor lit through the window s of the way along it and h up, and wall(p): the panes' light on wall piece p, where the sun is
// low enough to reach the room's back wall (top or left, the faces the drawing shows) before the floor.
function sunBeams(rooms, windows, north, sun) {
  if (sun.el < 4) return [];
  const a = rad(sun.az - north), sx = Math.sin(a), sy = -Math.cos(a), k = 1 / Math.tan(rad(sun.el)), out = []; // (sx, sy): toward the sun on the plan
  for (const wn of windows) {
    const at = windowRoom(rooms, wn); if (!at || sx * at.nx + sy * at.ny < 0.06) continue;
    const h = wn.dir === 'h', P = (s, z) => [(h ? wn.x + (s - 0.5) * wn.w : wn.x) - sx * k * z, (h ? wn.y : wn.y + (s - 0.5) * wn.w) - sy * k * z];
    const pieces = rooms.filter(r => r.floor === wn.floor && r.kind !== 'outdoor' && roomKey(r) === roomKey(at.room)), gs = 1.2 / wn.w, gz = 1.2, zm = (WIN_SILL + WIN_HEAD) / 2, polys = [];
    const panes = []; for (const [s0, s1] of [[gs, 0.5 - gs], [0.5 + gs, 1 - gs]]) for (const [z0, z1] of [[WIN_SILL + gz, zm - gz], [zm + gz, WIN_HEAD - gz]]) panes.push([[s0, z0], [s1, z0], [s1, z1], [s0, z1]]);
    for (const pane of panes) { const q = pane.map(([s, z]) => P(s, z)); for (const r of pieces) { const c = clipRect(q, r); if (c.length > 2) polys.push(c); } }
    // on a back wall of the room: [u, z] polygons, u along the wall and z the true height, on its face toward the room, cut to the
    // wall's length and to its height as drawn (a wall cut low shows only the light low on it)
    const wall = p => {
      if (roomKey(p.room) !== roomKey(at.room) || (p.side !== 'top' && p.side !== 'left')) return [];
      const hz = p.horiz, to = hz ? sy : sx, face = (hz ? p.y0 : p.x0) + p.t / 2; if (to < 0.02) return []; // the light goes toward the wall
      const hit = s => { const [x, y] = P(s, 0), t = ((hz ? y : x) - face) / to; return [hz ? x - sx * t : y - sy * t, t]; };
      if (hit(0)[1] <= 0 || hit(1)[1] <= 0) return []; // the wall stands behind the window, not across the room from it
      const r = { x: hz ? p.x0 : p.y0, y: 0, w: hz ? p.x1 - p.x0 : p.y1 - p.y0, h: p.h * ft(8) / ISO_H }, res = [];
      for (const pane of panes) { const c = clipRect(pane.map(([s, z]) => { const [u, t] = hit(s); return [u, z - t / k]; }), r); if (c.length > 2) res.push(c); }
      return res;
    };
    out.push({ win: wn, room: at.room, floor: wn.floor, polys, P, wall });
  }
  return out;
}
// The north arrow on the sheet: which way north lies on the drawing, as Plan lays the plan out or as 3D turns it.
// A shaped <i>: a mark in the title block's line of text, turned with a transform
function northArrow(north, iso) {
  const a = rad(-north), dx = Math.sin(a), dy = -Math.cos(a), X = iso ? (dx - dy) * 0.866 : dx, Y = iso ? (dx + dy) * 0.5 : dy;
  return ` · <span class="north" title="North"><i aria-hidden="true" style="transform:rotate(${f1(Math.atan2(X, -Y) * 180 / Math.PI)}deg)"></i>N</span>`;
}
// A window on wall piece p, the part of it from a to b along the wall. On a wall standing full height (the back of the house): its
// frame, glass and glazing bars on the face toward the room. On a wall cut low: the glass where the cut goes through it, along the
// top of the wall. cls: sun, the sun coming in through it (the drawing's own .lit marks a picked component); night, the lights on.
function winFace(p, w, a, b, cls) {
  const c = p.horiz ? w.x : w.y, w0 = Math.max(a, c - w.w / 2), w1 = Math.min(b, c + w.w / 2); if (w1 - w0 < 0.1) return '';
  const ht = p.t / 2, P = q => `${f1(q.X)} ${f1(q.Y)}`, g = s => `<g class="win${cls ? ' ' + cls : ''}" data-window="${w.id}">${s}</g>`;
  if (p.h < ISO_H) {
    const q = (s, k) => p.horiz ? isoP(s, p.y0 + k, p.h + 0.05) : isoP(p.x0 + k, s, p.h + 0.05);
    return g(`<polygon class="win-glass" points="${isoPts([q(w0, -ht + 1.5), q(w1, -ht + 1.5), q(w1, ht - 1.5), q(w0, ht - 1.5)])}"/><path class="win-bar" d="M${P(q(w0, 0))}L${P(q(w1, 0))}"/>`);
  }
  const f = (p.horiz ? p.y0 : p.x0) + ht + 0.05, q = (s, z) => p.horiz ? isoP(s, f, z) : isoP(f, s, z), k = ISO_H / ft(8), Z0 = WIN_SILL * k, Z1 = WIN_HEAD * k, zm = (Z0 + Z1) / 2, fr = 1.6;
  const g0 = Math.max(w0, c - w.w / 2 + fr), g1 = Math.min(w1, c + w.w / 2 - fr);
  let s = `<polygon class="win-frame" points="${isoPts([q(w0, Z0 - 1.2), q(w1, Z0 - 1.2), q(w1, Z1), q(w0, Z1)])}"/>`;
  if (g1 > g0) s += `<polygon class="win-glass" points="${isoPts([q(g0, Z0 + fr), q(g1, Z0 + fr), q(g1, Z1 - fr), q(g0, Z1 - fr)])}"/><path class="win-bar" d="M${P(q(g0, zm))}L${P(q(g1, zm))}${c > g0 && c < g1 ? `M${P(q(c, Z0 + fr))}L${P(q(c, Z1 - fr))}` : ''}"/>`;
  return g(s);
}
const wallAt = (pieces, d) => pieces.find(p => p.horiz ? d.dir === 'h' && p.y0 === d.y && d.x >= p.x0 - d.w && d.x <= p.x1 + d.w : d.dir === 'v' && p.x0 === d.x && d.y >= p.y0 - d.w && d.y <= p.y1 + d.w);
// The house's outline on the 3D drawing, [X, Y] points round it: its rooms from the ground to the top of the walls
const houseSil = rooms => hull(rooms.flatMap(r => [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]].flatMap(([x, y]) => [isoP(x, y, ISO_H), isoP(x, y, -SLAB)]).map(p => [p.X, p.Y])));
// Is footprint A [x0, y0, x1, y1] wholly behind footprint B, as the 3D drawing looks on (from +x, +y): its far side at or short of B's
// near side on either axis. Both ways at once, they stand side by side across the screen and neither hides the other.
const behindBox = (A, B) => A[2] <= B[0] + 0.01 || A[3] <= B[1] + 0.01;
const inFront = (A, B) => behindBox(B, A) && !behindBox(A, B); // A stands in front of B, hiding it where they overlap on the screen
// The painter's order for the 3D drawing: back to front by depth (x + y of the middle), except that of two things with a footprint
// (walls, components) the one wholly behind the other comes first whatever their middles say. A long shelf against a wall stands in
// front of every block of that wall, though the blocks near its ends have middles nearer the eye than its own. Things without one
// (door leaves, cats and their props) keep their depth among the rest.
function depthSort(ents) {
  const by = ents.slice().sort((p, q) => p.d - q.d || p.k - q.k), n = by.length, after = by.map(() => []), need = new Array(n).fill(0);
  const sx = b => [b[0] - b[3], b[2] - b[1]]; // across the screen, X goes with x - y
  for (let i = 0; i < n; i++) { const A = by[i].box; if (!A) continue; const a = sx(A);
    for (let j = 0; j < n; j++) { const B = by[j].box; if (i === j || !B || !inFront(B, A)) continue; const b = sx(B); if (a[1] <= b[0] || b[1] <= a[0]) continue; after[i].push(j); need[j]++; } }
  const host = new Map(by.map((e, i) => [e.aid, i]).filter(([a]) => a != null)); by.forEach((e, i) => { const j = e.over != null ? host.get(e.over) : undefined; if (j != null) { after[j].push(i); need[i]++; } }); // a cat on a thing is drawn after it (it has no box of its own, so this makes no ring)
  const out = [], done = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    let i = 0; while (i < n && (done[i] || need[i])) i++;
    if (i === n) i = done.indexOf(0); // a ring of things each behind the next (boxes that cross): the hindmost by depth goes first
    done[i] = 1; out.push(by[i]); for (const j of after[i]) need[j]--;
  }
  return out;
}
// A wall that stands in front of a component and covers the top or the middle of it goes see-through (class see), so a thing out
// behind the house, like the AC beyond a back wall, or a tall one behind a low wall, can still be seen through it: every block of
// wall in front of it that covers any of its top or half-way corners, not only the block over its middle.
function seeThrough(ents) {
  const things = ents.filter(e => e.eye && e.box), walls = ents.filter(e => e.h != null && e.box); if (!things.length && !ents.some(e => e.peek)) return;
  const inside = (poly, q) => poly.every((a, i) => { const b = poly[(i + 1) % poly.length]; return (b[0] - a[0]) * (q.Y - a[1]) - (b[1] - a[1]) * (q.X - a[0]) >= 0; });
  const sil = new Map(walls.map(e => { const [x0, y0, x1, y1] = e.box; return [e, hull([[x0, y0], [x1, y0], [x1, y1], [x0, y1]].flatMap(([x, y]) => [0, e.h].map(z => { const P = isoP(x, y, z); return [P.X, P.Y]; })))]; }));
  for (const t of things) {
    const front = walls.filter(e => inFront(e.box, t.box)); if (!front.some(e => t.eye.some(q => inside(sil.get(e), q)))) continue;
    for (const e of front) if (t.eye.some(q => inside(sil.get(e), q)) || t.rim.some(q => inside(sil.get(e), q))) e.see = true;
  }
  for (const e of walls) if (e.see) e.html = e.html.replace('<g class="wall ', '<g class="wall see ');
  // a cat walking by (catRun) as each spot along its way would have it: the walls in front that cover the cat there, numbered
  // (data-w) and listed on its slot there (data-see), for catRun to make see-through (see-cat) while it is there
  let n = 0;
  for (const t of ents) {
    if (!t.peek) continue; const ids = [];
    for (const e of walls) if (inFront(e.box, t.peek.box) && t.peek.eye.some(q => inside(sil.get(e), q))) ids.push(e.wid ??= ++n);
    if (ids.length) t.html = t.html.replace('<g data-slot=', `<g data-see="${ids.join(' ')}" data-slot=`);
  }
  for (const e of walls) if (e.wid) e.html = e.html.replace('<g class="wall ', `<g data-w="${e.wid}" class="wall `);
}
// Floors and slab first, then walls, door leaves and components sorted by depth, room names on top.
function isoSvg(rooms, doors, placed, bgData, summary = new Map(), opts = {}) {
  const svgId = opts.id || 'map-svg', sfx = svgId === 'map-svg' ? '' : `-${svgId}`; // defs ids must be unique when two drawings share a page
  const ed = opts.edit || null; // editing: { sel: the selected room piece, thing: the selected component }; the whole canvas shows, as in Plan, to draw on
  const xs = [...rooms.flatMap(r => [r.x, r.x + r.w]), ...placed.map(p => p.x)], ys = [...rooms.flatMap(r => [r.y, r.y + r.h]), ...placed.map(p => p.y)];
  const has = xs.length > 0 && !ed;
  const gx0 = has ? Math.min(...xs) - 140 : 0, gy0 = has ? Math.min(...ys) - 140 : 0, gx1 = has ? Math.max(...xs) + 140 : MAP_W, gy1 = has ? Math.max(...ys) + 140 : MAP_H;
  const all = ed ? [isoP(0, 0, ISO_H), isoP(MAP_W, 0, ISO_H), isoP(0, MAP_H, -SLAB - 16), isoP(MAP_W, MAP_H, -SLAB - 16)] : [];
  for (const r of rooms) all.push(isoP(r.x, r.y, ISO_H), isoP(r.x + r.w, r.y, ISO_H), isoP(r.x, r.y + r.h, -SLAB - 16), isoP(r.x + r.w, r.y + r.h, -SLAB - 16), isoP(r.x + r.w, r.y), isoP(r.x, r.y + r.h));
  const indoor = rooms.filter(r => r.kind !== 'outdoor');
  for (const p of placed) { p.z0 = baseZOf(p); const { w, d, h } = p.shape; all.push(isoP(p.x - w / 2, p.y + d / 2, p.z0 - 6), isoP(p.x + w / 2, p.y + d / 2, p.z0 - 6), isoP(p.x + w / 2, p.y - d / 2, p.z0 + (p.shape.up ? ISO_H : h + 40))); }
  if (!all.length) all.push(isoP(gx0, gy0), isoP(gx1, gy0), isoP(gx1, gy1), isoP(gx0, gy1));
  const minX = Math.min(...all.map(p => p.X)) - 36, maxX = Math.max(...all.map(p => p.X)) + 36, minY = Math.min(...all.map(p => p.Y)) - 36, maxY = Math.max(...all.map(p => p.Y)) + 36;

  const groups = roomGroups(rooms); const pieces = wallPieces(indoor, doors);
  const shadows = [], slab = [], floors = [], ground = [], flat = [], ents = [], labels = [], pins = [];
  // the windows on this floor's outside walls, and the sun on the floor through them as it is now
  const lay = mapData(), floorId = (rooms[0] || {}).floor, wins = lay.windows.filter(w => w.floor === floorId && windowRoom(rooms, w));
  const beams = sunBeams(rooms, wins, lay.north, sunAt(Date.now())), lit = new Set(beams.map(b => b.win.id));
  const sky = ed ? null : skyAt(Date.now(), lay.north), cs = sky && sky.cast, pools = []; if (sky) sunDrawn = Date.now(); // editing: plain light, to draw by
  const winCls = w => sky && sky.night > 0.5 ? 'night' : lit.has(w.id) ? 'sun' : '';
  for (const b of beams) for (const pl of b.polys) flat.push(`<polygon class="sunbeam" points="${isoPts(pl.map(([x, y]) => isoP(x, y)))}"/>`);
  const taken = []; const free = r => !taken.some(t => r.x0 < t.x1 + 14 && r.x1 > t.x0 - 14 && r.y0 < t.y1 + 6 && r.y1 > t.y0 - 6);
  let clash = false; const claim = (cands, box) => { const ok = cands.find(c => free(box(c))); clash = !ok; const hit = ok || cands[0]; taken.push(box(hit)); return hit; }; // clash: no spot was free (editing hides that name)
  for (const r of rooms) {
    const group = groups.get(roomKey(r)); const { color } = groupStyle(group); const cls = `room t${color}${ed && ed.sel === r.id ? ' sel' : ''}`;
    if (r.kind === 'outdoor') { ground.push(`<g class="${cls}" data-room="${r.id}"><polygon class="floor outdoor" points="${isoPts([isoP(r.x, r.y, -SLAB), isoP(r.x + r.w, r.y, -SLAB), isoP(r.x + r.w, r.y + r.h, -SLAB), isoP(r.x, r.y + r.h, -SLAB)])}"/></g>`); continue; }
    // its shadow: cast on the ground away from the sun (or a bright moon), as long as the light is low; else soft, just under it
    const c = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
    shadows.push(`<polygon points="${isoPts(cs ? hull([...c, ...c.map(([x, y]) => [x + cs.x * cs.len, y + cs.y * cs.len])]).map(([x, y]) => isoP(x, y, -SLAB)) : c.map(([x, y]) => isoP(x, y, -SLAB - 14)))}"/>`);
    floors.push(`<g class="${cls}" data-room="${r.id}"><polygon class="floor" points="${isoPts([isoP(r.x, r.y), isoP(r.x + r.w, r.y), isoP(r.x + r.w, r.y + r.h), isoP(r.x, r.y + r.h)])}"/></g>`);
  }
  // room names: biggest rooms claim their spot first; a name tries the back of its room, then the middle, then the front
  for (const r of rooms.filter(r => groupStyle(groups.get(roomKey(r))).main.id === r.id).sort((a, b) => b.w * b.h - a.w * a.h)) {
    const name = r.name.toUpperCase(); const w = name.length * 14.1; const sum = summary.get(roomKey(r)); const full = w + (sum ? 36 : 0);
    const cx = r.x + r.w / 2, zr = r.kind === 'outdoor' ? -SLAB : 0; const spots = [[cx, r.y + 26], [cx, r.y + r.h / 2], [cx, r.y + r.h - 22], [cx, r.y + Math.min(r.h - 22, 70)]]; if (r.kind === 'outdoor') spots.splice(0, 4, spots[2], spots[1], spots[0]); // paved areas are named at the front, where the cars are not
    const cands = spots.map(([x, y]) => isoP(x, y, zr));
    const L = claim(cands, c => ({ x0: c.X - full / 2, x1: c.X + full / 2, y0: c.Y - 12, y1: c.Y + 16 }));
    const others = cands.filter(c => Math.hypot(c.X - L.X, c.Y - L.Y) > 2), bx = L.X - full / 2, alt = others.map(c => `${f1(c.X - L.X)},${f1(c.Y - L.Y)}`).join(' '); // the other spots, for fitLabels
    // how wide the room's floor is, across the screen, at each spot (this one, then the others): fitLabels keeps a name in it
    const corners = [isoP(r.x, r.y, zr), isoP(r.x + r.w, r.y, zr), isoP(r.x + r.w, r.y + r.h, zr), isoP(r.x, r.y + r.h, zr)];
    const span = c => { const xs = corners.flatMap((p, i) => { const q = corners[(i + 1) % 4]; return (p.Y - c.Y) * (q.Y - c.Y) <= 0 && p.Y !== q.Y ? [p.X + (q.X - p.X) * (c.Y - p.Y) / (q.Y - p.Y)] : []; }); return xs.length ? Math.max(...xs) - Math.min(...xs) : 0; };
    labels.push(`<g class="rlabel ${r.kind === 'outdoor' ? 'outdoor' : ''}${clash ? ' clash' : ''}" data-focus="${esc(roomKey(r))}" data-label-for="${r.id}" data-alt="${alt}" data-span="${[L, ...others].map(c => f1(span(c))).join(' ')}"><text class="room-label" x="${f1(bx)}" y="${f1(L.Y + 6)}">${esc(name)}</text><line class="rule" x1="${f1(bx)}" y1="${f1(L.Y + 14)}" x2="${f1(bx + w)}" y2="${f1(L.Y + 14)}"/>${badge(sum, bx + w + 8, L.Y - 10, 'start')}</g>`);
  }
  for (const p of pieces) {
    if (p.ext && (p.side === 'bottom' || p.side === 'right')) slab.push(`<polygon class="${p.side === 'bottom' ? 'fy' : 'fx'}" points="${isoPts(p.side === 'bottom' ? [isoP(p.x0, p.y1), isoP(p.x1, p.y1), isoP(p.x1, p.y1, -SLAB), isoP(p.x0, p.y1, -SLAB)] : [isoP(p.x1, p.y0), isoP(p.x1, p.y1), isoP(p.x1, p.y1, -SLAB), isoP(p.x1, p.y0, -SLAB)])}"/>`);
    const lo = p.horiz ? p.x0 : p.y0, hi = p.horiz ? p.x1 : p.y1, ht = p.t / 2;
    const onIt = p.ext ? wins.filter(w => (p.horiz ? w.dir === 'h' && w.y === p.y0 : w.dir === 'v' && w.x === p.x0) && (p.horiz ? w.x : w.y) + w.w / 2 > lo && (p.horiz ? w.x : w.y) - w.w / 2 < hi) : [];
    // the sun on this wall's face, through a window across the room: each block takes its part, from where the block before it ends
    // (that one's light under this one's overlap is covered by it), on the face, under any window here
    const sunOn = beams.flatMap(b => b.wall(p)), fz = (p.horiz ? p.y0 : p.x0) + ht + 0.05, zk = ISO_H / ft(8);
    const sunPart = (a2, b) => sunOn.map(pl => clipRect(pl, { x: a2, y: -1, w: b - a2, h: 1e4 })).filter(c => c.length > 2).map(c => `<polygon class="sunbeam" points="${isoPts(c.map(([u, z]) => p.horiz ? isoP(u, fz, z * zk) : isoP(fz, u, z * zk)))}"/>`).join('');
    for (let a = lo; a < hi; a += ISO_CHUNK) {
      const b = Math.min(hi, a + ISO_CHUNK), a2 = a === lo ? a - ht : a - 0.6, b2 = b === hi ? b + ht : b + 0.6;
      const box = p.horiz ? [a2, p.y0 - ht, b2, p.y0 + ht] : [p.x0 - ht, a2, p.x0 + ht, b2];
      // a window across this block of wall is drawn with it, so it sorts among the things as the wall does (a cat on the sill in front):
      // its part over the whole block, the overlap at each end too, as the next block covers the end of this one where they meet
      ents.push({ d: (box[0] + box[2]) / 2 + (box[1] + box[3]) / 2, k: 0, box, h: p.h, html: `<g class="wall ${p.ext ? `ext${p.side === 'bottom' ? ' out-y' : p.side === 'right' ? ' out-x' : ''}` : 'int'}${ed && ed.sel === p.room.id ? ' sel' : ''}" data-room="${p.room.id}">${isoBox(...box, p.h)}${sunOn.length ? sunPart(a2, b) : ''}${onIt.map(w => winFace(p, w, a2, b2, winCls(w))).join('')}</g>` });
    }
  }
  for (const d of doors) { const { floor, leaf, depth } = isoDoor(d, wallAt(pieces, d), !!ed); flat.push(floor); if (leaf) ents.push({ d: depth, k: 0.5, html: leaf }); }
  // after dark, the light from each front window on the ground outside it: a soft pool laid on the ground, half under the house
  if (sky && sky.night > 0.3) for (const w of wins) {
    const at = windowRoom(rooms, w); if (!at || at.nx + at.ny < 1) continue;
    const h = w.dir === 'h', o = WALL_EXT / 2, rx = h ? w.w * 0.8 : 36, ry = h ? 36 : w.w * 0.8;
    pools.push(`<ellipse cx="${f1(h ? w.x : w.x + o)}" cy="${f1(h ? w.y + o : w.y)}" rx="${f1(rx)}" ry="${f1(ry)}"/>`);
  }
  // What is on the ceiling is as high as anything drawn, so it goes over it all (nothing here reaches up in front of it), with a plumb
  // line to a mark on the floor straight under it, to show which room it is in
  const above = placed.filter(p => p.shape.up), pinUp = p => { if (!opts.mini) { const T = isoP(p.x, p.y, p.z0 + thingTop(p) + 4); pins.push(thingPin(p.a, T.X, T.Y)); } };
  for (const p of above) {
    const F = isoP(p.x, p.y, p.z0), T = isoP(p.x, p.y, drawnZ(p.shape, p.z0)), r = Math.min(p.shape.w, p.shape.d) * 0.36;
    flat.push(`<ellipse class="plumb-mark" cx="${f1(F.X)}" cy="${f1(F.Y)}" rx="${f1(r * 1.22)}" ry="${f1(r * 0.71)}"/>`); ents.push({ d: p.x + p.y, k: 1, html: `<path class="plumb" d="M${f1(F.X)} ${f1(F.Y)}V${f1(T.Y)}"/>` }); pinUp(p);
  }
  for (const p of placed) { if (p.shape.up) continue; const { w, d, h } = p.shape; ents.push({ d: p.x + p.y, k: 1, aid: p.a.id, html: isoObject(p, ed), box: [p.x - w / 2, p.y - d / 2, p.x + w / 2, p.y + d / 2], eye: [isoP(p.x, p.y, p.z0 + h), isoP(p.x, p.y, p.z0 + h / 2)], rim: [[p.x - w / 2, p.y - d / 2], [p.x + w / 2, p.y - d / 2], [p.x + w / 2, p.y + d / 2], [p.x - w / 2, p.y + d / 2]].flatMap(([x, y]) => [isoP(x, y, p.z0 + h), isoP(x, y, p.z0 + h / 2)]) }); pinUp(p); }
  if (!ed) { const cats = catsOn(indoor); flat.push(...cats.flat); ents.push(...cats.ents); catWalks.set(svgId, cats.walks); } else catWalks.delete(svgId);
  seeThrough(ents); ents.splice(0, ents.length, ...depthSort(ents));
  // editing: over everything, a resize handle at the selected room piece's front corner (the one nearest the viewer, as Plan's sits
  // at the bottom right; one per piece would crowd a small drawing) and the selected component's turn handle under its pad's front corner; scratch takes the shapes drawn while
  // dragging, in plan units (the group carries the projection), and scratch-top their size tags, upright
  const handles = ed ? rooms.filter(r => r.id === ed.sel).map(r => { const c = isoP(r.x + r.w, r.y + r.h, r.kind === 'outdoor' ? -SLAB : 0); return `<g class="rhandle" data-handle="${r.id}" data-at="${f1(c.X)},${f1(c.Y)}" transform="translate(${f1(c.X)},${f1(c.Y)})"><circle class="handle" r="${matchMedia('(hover: none)').matches ? 10 : 6}"/></g>`; }).join('')
    + (() => { const p = ed.thing && placed.find(q => q.a.id === ed.thing); if (!p) return ''; const c = isoP(p.x + p.shape.w / 2 + 4, p.y + p.shape.d / 2 + 4, drawnZ(p.shape, p.z0)); return turnHandle(p.a.id, c.X, c.Y, 0, 22); })() : '';
  const plane = 'matrix(0.866,0.5,-0.866,0.5,0,0)';
  // under: the title block stands under the drawing (below the rail width), so the model sits at the bottom of a taller box, as Plan does
  return `<svg id="${svgId}"${sky ? ` style="${sky.vars}"` : ''}${opts.under ? ' preserveAspectRatio="xMidYMax meet"' : ''} viewBox="${minX.toFixed(0)} ${minY.toFixed(0)} ${(maxX - minX).toFixed(0)} ${(maxY - minY).toFixed(0)}" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <pattern id="grid${sfx}" width="${SNAP * 5}" height="${SNAP * 5}" patternUnits="userSpaceOnUse"><path d="M ${SNAP * 5} 0 L 0 0 0 ${SNAP * 5}" class="gridline"/></pattern>
        <pattern id="grid2${sfx}" width="${SNAP * 10}" height="${SNAP * 10}" patternUnits="userSpaceOnUse"><path d="M ${SNAP * 10} 0 L 0 0 0 ${SNAP * 10}" class="gridline major"/></pattern>
        <radialGradient id="fade${sfx}"><stop offset="35%" stop-color="#fff"/><stop offset="100%" stop-color="#000"/></radialGradient>
        <mask id="gmask${sfx}"><rect x="${gx0}" y="${gy0}" width="${gx1 - gx0}" height="${gy1 - gy0}" fill="url(#fade${sfx})"/></mask>
        <filter id="soft${sfx}" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${cs ? 4 : 9}"/></filter>
        ${sky ? `<radialGradient id="sunglow${sfx}"><stop offset="0" stop-color="#ffe9a8" stop-opacity=".85"/><stop offset="1" stop-color="#ffe9a8" stop-opacity="0"/></radialGradient>
        <radialGradient id="moonglow${sfx}"><stop offset="0" stop-color="#cfe0ff" stop-opacity=".45"/><stop offset="1" stop-color="#cfe0ff" stop-opacity="0"/></radialGradient>
        <radialGradient id="pool${sfx}"><stop offset="0" stop-color="#ffd88a" stop-opacity=".6"/><stop offset=".55" stop-color="#ffd88a" stop-opacity=".2"/><stop offset="1" stop-color="#ffd88a" stop-opacity="0"/></radialGradient>` : ''}
      </defs>
      <g transform="${plane}" ${ed ? '' : `mask="url(#gmask${sfx})"`}>
        ${ed ? `<rect class="canvas" x="0" y="0" width="${MAP_W}" height="${MAP_H}"/>` : ''}
        ${bgHref(bgData) ? `<image href="${esc(bgHref(bgData))}" x="0" y="0" width="${MAP_W}" height="${MAP_H}" preserveAspectRatio="xMidYMid meet" class="bgimg"/>` : ''}
        <rect x="${gx0}" y="${gy0}" width="${gx1 - gx0}" height="${gy1 - gy0}" fill="url(#grid${sfx})"/><rect x="${gx0}" y="${gy0}" width="${gx1 - gx0}" height="${gy1 - gy0}" fill="url(#grid2${sfx})"/>
      </g>
      ${sky ? `<g class="sky">${skyBody(sky, houseSil(indoor), [minX, minY, maxX, maxY], sfx)}</g>` : ''}
      ${ground.join('')}<g class="shadow" filter="url(#soft${sfx})"${cs ? ` style="opacity:${cs.op.toFixed(2)}"` : ''}>${shadows.join('')}</g>
      ${pools.length ? `<g class="win-pools" fill="url(#pool${sfx})" transform="translate(0,${SLAB}) ${plane}" style="opacity:${sky.night.toFixed(2)}">${pools.join('')}</g>` : ''}
      <g class="slab">${slab.join('')}</g>
      ${floors.join('')}${flat.join('')}${ents.map(e => e.html).join('')}${above.map(p => isoObject(p, ed)).join('')}${labels.join('')}${pins.length ? `<g class="thing-pins">${pins.join('')}</g>` : ''}
      ${ed ? `<g id="handles">${handles}</g><g id="scratch" transform="${plane}"></g><g id="scratch-top"></g>` : ''}
    </svg>`;
}
// A door: a threshold across the gap and (unless it is a wide opening) its leaf, shut, filling the gap a little thinner than the wall.
function isoDoor(d, wall, edit = false) {
  const h = d.dir === 'h', hw = d.w / 2, H = wall ? wall.h : ISO_L, wide = d.open || d.w >= 80;
  const hit = edit ? `<polygon class="hit" points="${isoPts(h ? [isoP(d.x - hw, d.y - 12), isoP(d.x + hw, d.y - 12), isoP(d.x + hw, d.y + 12), isoP(d.x - hw, d.y + 12)] : [isoP(d.x - 12, d.y - hw), isoP(d.x + 12, d.y - hw), isoP(d.x + 12, d.y + hw), isoP(d.x - 12, d.y + hw)])}"/>` : ''; // editing: the gap is the door's to click, to remove it
  const sill = h ? [isoP(d.x - hw, d.y - 3), isoP(d.x + hw, d.y - 3), isoP(d.x + hw, d.y + 3), isoP(d.x - hw, d.y + 3)] : [isoP(d.x - 3, d.y - hw), isoP(d.x + 3, d.y - hw), isoP(d.x + 3, d.y + hw), isoP(d.x - 3, d.y + hw)];
  const floor = `<g class="door iso" data-door="${d.id}"><polygon class="sill" points="${isoPts(sill)}"/>${hit}</g>`;
  if (wide) return { floor, leaf: '', depth: 0 };
  const leaf = h ? isoBox(d.x - hw, d.y - 1.5, d.x + hw, d.y + 1.5, H, 'leaf') : isoBox(d.x - 1.5, d.y - hw, d.x + 1.5, d.y + hw, H, 'leaf');
  return { floor, leaf: `<g class="door iso" data-door="${d.id}">${leaf}</g>`, depth: d.x + d.y };
}
// ---------------------------------------------------------------- the cats
// Every pet (an asset in area Pets) with a coat chosen lives on the map, and a click on it opens its card; until one has a coat, the
// three house cats stand in, unnamed. Nothing a cat does is stored: it all comes off the clock and the house as drawn, so everyone
// looking at the same moment sees the same cats doing the same things. Each cat's own time is dealt in spells (a nap, a drink, a
// game, some mischief), likelier or not by the hour on the household's clock (Pacific, as the connector's "today"); breakfast and
// dinner bring them all to their bowls; and now and then two of them do something together, which takes both off their own plans
// while it lasts. Where it happens follows from the house: the bed and the couch (on them, and under them), the tops of things, the
// shut doors, the TV, a patch of sun on the floor, a windowsill, the robot vacuum, and the bowls along a kitchen wall.
// Between one thing and the next a cat walks over, round the furniture and through the doors (catWalksIn; catRun moves it), and some
// things are done on the move: zoomies, a patrol, a chase, a toy carried about, the laser dot, a ride on the robot vacuum.
const catRng = seed => () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const catHash = s => { let h = 0; for (const ch of String(s)) h = Math.imul(h, 31) + ch.charCodeAt(0) | 0; return h; };
const CATS = ['Brown tabby, long hair', 'Calico', 'Tuxedo'].map((c, i) => ({ ...COATS[c], key: i * 7919 + 101 }));
// in id order, each with its own leanings (from its key, so they hold from one look to the next): how much it sleeps, plays, makes trouble.
// Worked out once a render (catGen), as everything below asks for them many times over.
const mapCats = () => {
  if (mapCats.gen === catGen) return mapCats.v;
  const pets = list('assets').filter(a => isPet(a) && COATS[a.coat]).sort(by('id'));
  mapCats.gen = catGen;
  const v = (pets.length ? pets.map(a => ({ ...COATS[a.coat], pet: a, name: a.name, key: catHash(a.id) })) : CATS).map((c, i) => { const r = catRng(c.key ^ 0x5bd1e995); return { ...c, i, likes: { sleep: 0.8 + r() * 0.5, play: 0.6 + r() * 0.9, mischief: 0.5 + r() * 1.1 } }; });
  for (const c of v) c.bond = v.map(d => d === c ? null : catBond(c, d)); // how it gets on with each of the others, by their i
  // where each eats along the row of bowls: in id order, but with no two foes side by side if a third can sit between them
  const orders = a => a.length < 2 ? [a] : a.flatMap((x, k) => orders([...a.slice(0, k), ...a.slice(k + 1)]).map(o => [x, ...o]));
  const bowl = k => Math.min(k, Math.min(v.length, 4) - 1), seats = v.length > 5 ? [v] : orders(v); // four food bowls at most: the rest share the last
  const clash = o => { let n = 0; o.forEach((c, k) => o.forEach((d, l) => { if (k < l && catFoes(c, d.i) && bowl(l) - bowl(k) <= 1) n++; })); return n; };
  seats.reduce((best, o) => clash(o) < clash(best) ? o : best).forEach((c, k) => { c.seat = k; });
  return mapCats.v = v;
};
// How cat a gets on with cat b (CAT_BONDS): 'friends', 'chases' or 'flees' (foes, the first named or the second), or null
const catBond = (a, b) => { const n = a.name || '', m = b.name || ''; for (const [kind, p, q] of CAT_BONDS) { if (p.test(n) && q.test(m)) return kind === 'foes' ? 'chases' : kind; if (q.test(n) && p.test(m)) return kind === 'foes' ? 'flees' : kind; } return null; };
const catFoes = (a, j) => a.bond[j] === 'chases' || a.bond[j] === 'flees';
const bondKind = b => b === 'chases' || b === 'flees' ? 'foes' : b || 'none';
// Motion held back (the system's reduce-motion setting): nobody walks anywhere, and what is done on the move is drawn standing still
const catStill = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const PT_PARTS = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
const ptOffset = t => { const p = {}; for (const x of PT_PARTS.formatToParts(t)) p[x.type] = +x.value; return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute) - Math.floor(t / 60000) * 60000) / 60000); }; // minutes from UTC: -480, or -420 in summer
const dayPart = h => h < 5.5 || h >= 23 ? 0 : h < 8 ? 1 : h < 17 ? 2 : h < 20 ? 3 : 4; // night, dawn, day, dusk, evening
const pickW = (ws, rnd) => { let x = rnd() * ws.reduce((s, w) => s + w, 0); for (let i = 0; i < ws.length; i++) if (ws[i] > 0 && (x -= ws[i]) <= 0) return i; return Math.max(0, ws.findLastIndex(w => w > 0)); };
// A cat's own spells: what, how likely by the part of the day (night, dawn, day, dusk, evening), and for how many minutes (from, to)
const CAT_DOINGS = [
  ['sleep', [10, 2, 6, 2, 4], [25, 80]], ['sunbeam', [0, 2, 4, 2, 0], [20, 50]], ['rest', [2, 3, 3, 3, 3], [8, 25]],
  ['groom', [1, 2, 2, 2, 2], [3, 8]], ['play', [0.5, 3, 1.5, 3, 2], [3, 8]], ['zoomies', [0.5, 1, 0.3, 1, 0.6], [2, 3]],
  ['patrol', [1, 2, 2, 2, 2], [2, 6]], ['drink', [1, 1.2, 1.2, 1.2, 1.2], [2, 3]], ['snack', [0.3, 0.4, 0.6, 0.4, 0.6], [2, 4]],
  ['watch', [0.5, 1, 1, 1, 2.5], [5, 20]], ['box', [0.5, 0.6, 0.8, 0.6, 0.8], [10, 35]], ['stretch', [0.4, 0.8, 0.6, 0.6, 0.6], [2, 2]],
  ['mischief', [1, 1.2, 1, 1.5, 1.5], [3, 10]], ['knead', [0.6, 0.6, 0.6, 0.8, 1.2], [2, 5]], ['tail', [0.3, 1, 0.6, 1, 0.8], [1, 2]],
  ['fly', [0.1, 0.4, 0.8, 0.8, 0.3], [2, 6]], ['birds', [0, 1.2, 1.5, 0.6, 0], [5, 20]], ['knock', [0.4, 0.8, 0.5, 0.8, 0.8], [1, 3]],
  ['hide', [0.3, 0.4, 0.6, 0.4, 0.4], [5, 25]], ['splash', [0.3, 0.4, 0.4, 0.4, 0.4], [1, 3]], ['roll', [0.2, 0.8, 0.8, 0.8, 0.6], [2, 4]],
  ['blink', [0.2, 0.6, 0.8, 0.8, 1], [2, 5]], ['ride', [0, 0.2, 1, 0.3, 0], [6, 18]], ['poo', [0.2, 1, 1, 1, 1], [4, 10]],
  ['litter', [0.3, 0.6, 0.5, 0.6, 0.5], [2, 4]], ['catnip', [0, 0.3, 0.4, 0.7, 0.9], [3, 7]], ['yowl', [0.9, 0.2, 0, 0, 0.3], [1, 3]],
  ['wall', [0.4, 0.3, 0.4, 0.4, 0.6], [2, 6]], ['sploot', [0.3, 0.5, 1.2, 0.6, 0.4], [6, 20]], ['bag', [0.2, 0.4, 0.6, 0.5, 0.5], [5, 20]],
  ['laser', [0, 0, 0, 0.8, 1.2], [2, 4]], ['carry', [0.6, 0.6, 0.3, 0.6, 0.8], [2, 5]], ['supervise', [0, 0.3, 1.2, 0.3, 0], [4, 12]],
  ['laundry', [0.2, 0.2, 1, 0.5, 0.3], [15, 45]], ['hairball', [0.1, 0.15, 0.15, 0.15, 0.15], [1, 2]]];
// only between these hours: birds about, the robot vacuum out, someone home with the laser pointer (a sunbeam waits for the sun to be 10° up)
const CAT_HOURS = { birds: [7.5, 16.5], ride: [9, 18], supervise: [9, 18], laser: [17, 22.5] };
const CAT_ONLY = { poo: /^MC$/i }; // only the cat of this name does it: MC, sitting next to a pile of poo that's on fire
// How two of them get on, by name, either way round. Friends curl up together most nights, wash each other, touch noses and
// play-fight. Foes never do any of that: the first chases the second about and lies in wait for it, the second hisses at the
// first, and each keeps well away from the other when at its own thing (CAT_APART). Two not named here get on as cats will.
const CAT_BONDS = [['friends', /^moby$/i, /^murphy$/i], ['foes', /^mc$/i, /^murphy$/i]];
const CAT_APART = 36; // how much further off than any other cat a foe keeps (plan units: about three feet more)
// ...and what two of them do together, the same way, by how they get on (a pile of sleepers takes in a third now and then, if it
// is on good terms with both). In a chase or an ambush between foes the one that does it is the chaser; in a standoff, the hisser.
const CAT_PAIRS = {
  friends: [['pile', [20, 2, 4, 2, 10], [25, 45]], ['groom2', [1, 2, 2, 2, 2], [4, 10]], ['wrestle', [0.3, 2, 1, 2, 1.5], [2, 5]], ['chase', [0.2, 1, 0.3, 1, 0.6], [2, 3]],
    ['boop', [0.5, 1.5, 1.5, 1.5, 1.5], [2, 3]], ['ambush', [0.1, 0.6, 0.3, 0.6, 0.5], [2, 4]]],
  foes: [['chase', [0.3, 3, 1, 3, 2], [2, 3]], ['standoff', [0.3, 1.5, 1, 1.5, 1.5], [1, 3]], ['ambush', [0.2, 1.2, 0.6, 1.2, 1], [2, 4]], ['stare', [0.3, 1, 1, 1, 1], [3, 8]]],
  none: [['pile', [3, 1, 2, 1, 2], [15, 35]], ['groom2', [1, 2, 2, 2, 2], [4, 10]], ['wrestle', [0.3, 2, 1, 2, 1.5], [2, 5]], ['chase', [0.5, 1.5, 0.5, 1.5, 1], [2, 3]], ['boop', [0.5, 1.5, 1.5, 1.5, 1.5], [2, 3]],
    ['stare', [0.5, 1, 1, 1, 1], [3, 8]], ['standoff', [0.2, 0.6, 0.4, 0.7, 0.7], [1, 3]], ['ambush', [0.2, 1.2, 0.6, 1.2, 1], [2, 4]]],
  // a house where none of them is named in CAT_BONDS: as they always were
  plain: [['pile', [6, 1, 3, 1, 3], [15, 35]], ['groom2', [1, 2, 2, 2, 2], [4, 10]], ['wrestle', [0.3, 2, 1, 2, 1.5], [2, 5]], ['chase', [0.5, 1.5, 0.5, 1.5, 1], [2, 3]], ['boop', [0.5, 1.5, 1.5, 1.5, 1.5], [2, 3]],
    ['stare', [0.5, 1, 1, 1, 1], [3, 8]], ['standoff', [0.2, 0.6, 0.4, 0.7, 0.7], [1, 3]], ['ambush', [0.2, 1.2, 0.6, 1.2, 1], [2, 4]]],
};
// how likely two meet in a given 45 minutes, by part of the day: in a house with friends most of all at night, to sleep; foes meet
// only on a quicker round of their own (CAT_SPAT), most at dawn and dusk
const CAT_PAIR_ODDS = [0.85, 0.6, 0.6, 0.6, 0.7], CAT_PAIR_PLAIN = 0.6;
const CAT_SPAT = 20, CAT_SPAT_ODDS = [0.02, 0.3, 0.12, 0.3, 0.22];
const CAT_MEALS = [[7, 'breakfast'], [17.5, 'dinner']];
const CAT_DAY = 180, CAT_PAIR = 45; // a cat's spells are dealt afresh every three hours, each cat from its own minute; two may meet once in 45 minutes
const CAT_LIKES = { sleep: 'sleep', sunbeam: 'sleep', knead: 'sleep', laundry: 'sleep', sploot: 'sleep', play: 'play', zoomies: 'play', tail: 'play', fly: 'play', roll: 'play', catnip: 'play', laser: 'play', carry: 'play',
  mischief: 'mischief', box: 'mischief', knock: 'mischief', splash: 'mischief', ride: 'mischief', bag: 'mischief', yowl: 'mischief' };
const likeOf = (cat, k) => CAT_LIKES[k] ? cat.likes[CAT_LIKES[k]] : 1;
function catSpell(cat, m, hourAt) {
  const off = ((cat.key % CAT_DAY) + CAT_DAY) % CAT_DAY, a0 = Math.floor((m - off) / CAT_DAY) * CAT_DAY + off, rnd = catRng(a0 * 31 + cat.key);
  for (let t = a0, prev = ''; ;) {
    const h = hourAt(t), ws = CAT_DOINGS.map(([k, w]) => k === prev || (CAT_HOURS[k] && (h < CAT_HOURS[k][0] || h >= CAT_HOURS[k][1])) || (CAT_ONLY[k] && !CAT_ONLY[k].test(cat.name || '')) || (k === 'sunbeam' && sunAt(t * 60000).el < 10) ? 0 : w[dayPart(h)] * likeOf(cat, k));
    const [what, , [lo, hi]] = CAT_DOINGS[pickW(ws, rnd)], len = Math.round(lo + rnd() * (hi - lo)), seed = rnd() * 2147483647 | 0;
    if (t + len > m || t + len >= a0 + CAT_DAY) return { what, from: t, to: Math.min(t + len, a0 + CAT_DAY), seed, hour: h };
    t += len; prev = what;
  }
}
// Breakfast at 7 and dinner at 5:30: each cat eats for 7 to 12 minutes, and most come and wait for it beforehand
function catMeal(cat, m, hourAt) {
  const h = hourAt(m);
  for (const [mh, meal] of CAT_MEALS) {
    let dm = (h - mh) * 60; if (dm > 720) dm -= 1440; if (dm < -720) dm += 1440;
    const at = Math.round(m - dm), r = catRng(at * 7 + cat.key), eat = 7 + Math.floor(r() * 6), wait = r() < 0.7 ? 5 + Math.floor(r() * 15) : 0;
    if (dm >= 0 && dm < eat) return { what: 'eat', meal, from: at, to: at + eat, seed: at ^ cat.key, hour: h };
    if (dm < 0 && dm >= -wait) return { what: 'wait', meal, from: at - wait, to: at, seed: at ^ cat.key, hour: h };
  }
  return null;
}
function catPair(cats, m, hourAt) {
  if (cats.length < 2) return null;
  const w0 = Math.floor(m / CAT_PAIR) * CAT_PAIR, rnd = catRng(w0 * 7 + 4099), part = dayPart(hourAt(w0)), bonded = cats.some(c => c.bond.some(Boolean));
  if (rnd() > (bonded ? CAT_PAIR_ODDS[part] : CAT_PAIR_PLAIN)) return null;
  // which two (never foes: they have catSpat): each pair as likely as what it would get up to just now, so the friends are the
  // ones curled up at night
  const pairs = []; for (const a of cats) for (const b of cats) if (a.i < b.i && !catFoes(a, b.i)) { const t = CAT_PAIRS[bonded ? bondKind(a.bond[b.i]) : 'plain']; pairs.push({ a, b, t, w: t.reduce((n, p) => n + p[1][part], 0) }); }
  if (!pairs.length) return null;
  const { a, b, t } = pairs[pickW(pairs.map(p => p.w), rnd)];
  return catMeet(cats, a, b, t, part, w0, CAT_PAIR, rnd, m, hourAt);
}
// Foes, besides: in each 20 minutes one may go after the other (a chase, a hiss, an ambush, a stare)
function catSpat(cats, m, hourAt) {
  const foes = []; for (const a of cats) for (const b of cats) if (a.i < b.i && catFoes(a, b.i)) foes.push([a, b]); if (!foes.length) return null;
  const w0 = Math.floor(m / CAT_SPAT) * CAT_SPAT, rnd = catRng(w0 * 13 + 7919), part = dayPart(hourAt(w0));
  if (rnd() > CAT_SPAT_ODDS[part]) return null;
  const [a, b] = foes[Math.floor(rnd() * foes.length)];
  return catMeet(cats, a, b, CAT_PAIRS.foes, part, w0, CAT_SPAT, rnd, m, hourAt);
}
// What a and b get up to in the window from w0 (span minutes), from their table t; null if minute m is not in it. Foes the right way
// round: the chaser first, but the hisser first in a standoff; anyone else either way.
function catMeet(cats, a, b, t, part, w0, span, rnd, m, hourAt) {
  const [what, , [lo, hi]] = t[pickW(t.map(p => p[1][part]), rnd)];
  const len = Math.min(span, Math.round(lo + rnd() * (hi - lo))), from = w0 + Math.floor(rnd() * (span - len)), swap = rnd() < 0.5;
  const bond = a.bond[b.i], first = bond === 'chases' ? a : bond === 'flees' ? b : null;
  const who = first ? (what === 'standoff' ? [first === a ? b : a, first] : [first, first === a ? b : a]) : swap ? [b, a] : [a, b];
  if (what === 'pile' && cats.length > 2 && rnd() < 0.35) { const third = cats.find(c => !who.includes(c) && who.every(w => !catFoes(c, w.i))); if (third) who.push(third); }
  return m >= from && m < from + len ? { what, from, to: from + len, seed: rnd() * 2147483647 | 0, who, hour: hourAt(from), bond: bondKind(bond) } : null;
}
// What every cat is doing at a moment: a meal first, then what it is doing with another, else its own spell. It changes only on the
// minute, so it is worked out for the middle of each minute and kept (a few dozen minutes of them: catSince looks back).
function catScene(now = Date.now()) {
  catFresh();
  const mm = Math.floor(now / 60000), memo = catScene.memo && catScene.memo.gen === catGen ? catScene.memo : (catScene.memo = { gen: catGen, at: new Map() });
  let v = memo.at.get(mm); if (v) return v;
  if (memo.at.size > 90) memo.at.clear();
  v = catSceneAt(mm * 60000 + 30000); memo.at.set(mm, v); return v;
}
function catSceneAt(now) {
  const cats = mapCats(), m = now / 60000, off = ptOffset(now), hourAt = t => (((t + off) / 60) % 24 + 24) % 24;
  const out = cats.map(cat => ({ cat, ...(catMeal(cat, m, hourAt) || catSpell(cat, m, hourAt)) }));
  // two together, unless at a meal; of two meetings at once, the one already under way
  const ev = [catPair(cats, m, hourAt), catSpat(cats, m, hourAt)].filter(e => e && e.who.every(c => !out[c.i].meal)).sort((a, b) => a.from - b.from)[0];
  if (ev) ev.who.forEach(c => Object.assign(out[c.i], { what: ev.what, from: ev.from, to: ev.to, seed: ev.seed, hour: ev.hour, pair: ev }));
  return out;
}
const catSig = scene => scene.map(o => `${o.what}@${o.from}`).join(' ');
// When each cat took up what it is doing now (ms): the start of the earliest minute, looking back up to half an hour, from which its
// doing (its own, a meal, or something with another) has gone on unchanged. A walk there starts then, and what goes round and round
// keeps its time from then.
function catSince(scene, now) {
  const m0 = Math.floor(now / 60000), one = o => `${o.what}@${o.from}`, since = scene.map(() => m0); let live = scene.map((o, i) => i);
  for (let k = 1; k <= 30 && live.length; k++) { const s = catScene((m0 - k) * 60000); live = live.filter(i => s[i] && one(s[i]) === one(scene[i]) && (since[i] = m0 - k, true)); }
  return since.map(m => m * 60000);
}

// ---- where it happens: the house as a cat sees it, in plan units
const ROOMS_LIKE = { bed: /bed ?room|nursery/i, bath: /bath|toilet|powder|\bwc\b|shower/i, hall: /hall|entry|landing|foyer|corridor|stair/i, living: /living|family|\bden\b|lounge|great room/i, kitchen: /kitchen|dining|pantry/i, garage: /garage|workshop|\bshop\b|shed/i, laundry: /laundry|utility|mud ?room/i, closet: /closet|storage|wardrobe/i };
const roomLike = (r, k) => ROOMS_LIKE[k].test(r.name || '');
const FRONT = { s: [0, 1], n: [0, -1], e: [1, 0], w: [-1, 0] }; // which way a facing points on the plan
const OPP = { s: 'n', n: 's', e: 'w', w: 'e' };
const facingTo = (dx, dy) => Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'e' : 'w') : dy > 0 ? 's' : 'n';
const WARM = /\bpc\b|computer|desktop|laptop|server|router|modem|console|receiver/i; // what is warm to sit on
const nounOf = a => { const n = String(a.name || '').trim(); return /\s[A-Z0-9]/.test(n) || /^[A-Z0-9]{2}/.test(n) ? n : n.charAt(0).toLowerCase() + n.slice(1); }; // "Queen bed" is "the queen bed"; "Desktop PC" keeps its capitals
const planBox = (b, p) => { const t = UV_TURN[p.shape.facing] || UV_TURN.s, [ax, ay] = t(b.u0, b.v0), [bx, by] = t(b.u1, b.v1); return { x0: p.x + Math.min(ax, bx), x1: p.x + Math.max(ax, bx), y0: p.y + Math.min(ay, by), y1: p.y + Math.max(ay, by), z0: b.z0, z1: b.z1 }; };
const planPt = (p, u, v) => { const [dx, dy] = (UV_TURN[p.shape.facing] || UV_TURN.s)(u, v); return [p.x + dx, p.y + dy]; };
// The tops a cat can settle on, each with the parts of the thing that could stand between a cat there and the eye: a bed's covers
// and pillows, a couch's seat, back and arms, a TV stand's strip in front of the TV, and the top of anything waist to head high
function perchOf(p) {
  const { kind, h } = p.shape, [W, D] = modelWD(p.shape), g = { p, kind, noun: nounOf(p.a), surfaces: [], blocks: [] };
  if (kind === 'bed' || kind === 'couch' || kind === 'sectional') { for (const b of furnBoxes(p.shape)) { const pb = planBox(b, p); g.blocks.push(pb); if (b.perch) g.surfaces.push({ ...pb, z: b.z1, type: b.perch }); } return g; }
  if (!['washer', 'dryer', 'fridge', 'range', 'console', 'box', 'bin'].includes(kind) || Math.min(W, D) < ft(1.5) || h < ft(1.2) || h > ft(6.5)) return null;
  g.tv = kind === 'console' && parts(p.a.id).some(c => assetShape(c).kind === 'tv');
  if (g.tv) { const tw = Math.min(W * 0.9, ft(4.8)); g.blocks.push(planBox({ u0: -tw / 2, v0: -ft(0.45), u1: tw / 2, v1: ft(0.2), z0: h, z1: h + ft(3.15) }, p)); g.surfaces.push({ ...planBox({ u0: -W / 2 + 3, v0: ft(0.25), u1: W / 2 - 3, v1: D / 2 - 1, z0: 0, z1: h }, p), z: h, type: 'tv' }); }
  else g.surfaces.push({ x0: p.x - p.shape.w / 2 + 2, x1: p.x + p.shape.w / 2 - 2, y0: p.y - p.shape.d / 2 + 2, y1: p.y + p.shape.d / 2 - 2, z: h, type: 'top' });
  return g;
}
// Would a part of what a cat is on stand between it and the eye (which looks down the plan's diagonal, rising a unit for each unit
// it comes nearer on both x and y)? Tested along the cat's middle, just over the top it is on and at most of its height.
const hiddenBy = (blocks, x, y, z, r, tall) => blocks.some(b => [-0.6, 0, 0.6].some(k => [3, tall].some(dz => { const px = x + k * r, py = y - k * r, t0 = Math.max(b.x0 - px, b.y0 - py, 0), t1 = Math.min(b.x1 - px, b.y1 - py); return t1 > t0 && z + dz + t0 < b.z1 - 0.5; })));
// (a spot taken by a foe of the cat being placed, h.me, is given a wider berth, above or below it as well: not on the bed it is
// under, nor the seat of the couch whose back it is lying along)
const takenAt = (h, floor, x, y, z, r) => h.taken.some(t => { if (t.floor !== floor) return false; const foe = !!(h.me && t.cat != null && catFoes(h.me, t.cat)); return (foe || Math.abs(t.z - z) < 12) && Math.hypot(t.x - x, t.y - y) < t.r + r + (foe ? CAT_APART : 0); });
const roomOf = (h, floor, x, y, pad = 0) => h.all.find(r => r.floor === floor && r.kind !== 'outdoor' && x >= r.x + pad && x <= r.x + r.w - pad && y >= r.y + pad && y <= r.y + r.h - pad) || null;
const floorClear = (h, floor, x, y, r, but = null) => !h.things.some(p => p !== but && p.floor === floor && Math.abs(p.x - x) < p.shape.w / 2 + r && Math.abs(p.y - y) < p.shape.d / 2 + r)
  && !(h.station && h.station.floor === floor && x > h.station.x0 - r && x < h.station.x1 + r && y > h.station.y0 - r && y < h.station.y1 + r) && !takenAt(h, floor, x, y, 0, r);
// The house as the cats find it. What stands in it is worked out once a render (base, which keeps the floor grids catGrid makes
// too); what a placing fills in starts afresh each time: the spots taken, and whether the robot vacuum is out (rider).
function catHouse(n) {
  const memo = catHouse.memo;
  if (memo && memo.gen === catGen && memo.n === n) return { ...memo.base, base: memo.base, taken: [], rider: false };
  const m = mapData(), rooms = m.rooms.filter(r => r.kind !== 'outdoor' && r.w >= 44 && r.h >= 44).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const things = m.floors.flatMap(f => resolvePlaced(f.id)).filter(p => !p.lost && p.x != null).map(p => ({ ...p, floor: p.a.map.floor, room: roomAt({ floor: p.a.map.floor, x: p.x, y: p.y }) }))
    .filter(p => p.room && p.room.kind !== 'outdoor' && !p.shape.up).sort((p, q) => String(p.a.id).localeCompare(String(q.a.id)));
  const h = { rooms, all: m.rooms, doors: m.doors, windows: m.windows.filter(w => windowRoom(m.rooms, w)), north: m.north, things, taken: [], station: null, grids: {} };
  h.perches = things.map(perchOf).filter(Boolean); h.station = bowlStation(h, n);
  catHouse.memo = { gen: catGen, n, base: h };
  return { ...h, base: h, taken: [], rider: false };
}
// The bowls: one of water and then one of food for each cat (up to four), the water first so a cat splashing in it from the start of
// the row stands behind it, where it does not hide it; on a mat along a kitchen wall (else the laundry's), at the first
// stretch of wall that things and doors leave clear with room in front for the cats; back walls first, as they are in plain view
function bowlStation(h, n) {
  n = Math.max(1, Math.min(4, n)); const len = (n + 1) * 18 + 8, dep = 16, room = 26;
  const hit = (r, X0, Y0, X1, Y1) => h.things.some(p => p.floor === r.floor && p.x + p.shape.w / 2 + 6 > X0 && p.x - p.shape.w / 2 - 6 < X1 && p.y + p.shape.d / 2 + 6 > Y0 && p.y - p.shape.d / 2 - 6 < Y1);
  for (const r of [...h.rooms.filter(r => roomLike(r, 'kitchen')), ...h.rooms.filter(r => roomLike(r, 'laundry'))]) for (const side of ['top', 'left', 'bottom', 'right']) {
    const horiz = side === 'top' || side === 'bottom', [nx, ny] = { top: [0, 1], left: [1, 0], bottom: [0, -1], right: [-1, 0] }[side];
    for (let s = 16; s + len <= (horiz ? r.w : r.h) - 16; s += 10) {
      const a = (horiz ? r.x : r.y) + s, x0 = horiz ? a : side === 'left' ? r.x + 6 : r.x + r.w - 6 - dep, y0 = horiz ? (side === 'top' ? r.y + 6 : r.y + r.h - 6 - dep) : a, x1 = horiz ? x0 + len : x0 + dep, y1 = horiz ? y0 + dep : y0 + len;
      const fx0 = nx > 0 ? x1 : nx < 0 ? x0 - room : x0, fx1 = nx > 0 ? x1 + room : nx < 0 ? x0 : x1, fy0 = ny > 0 ? y1 : ny < 0 ? y0 - room : y0, fy1 = ny > 0 ? y1 + room : ny < 0 ? y0 : y1;
      const door = h.doors.some(d => d.floor === r.floor && (horiz ? d.dir === 'h' && d.y === (side === 'top' ? r.y : r.y + r.h) && Math.abs(d.x - (x0 + x1) / 2) < d.w / 2 + len / 2 + 8 : d.dir === 'v' && d.x === (side === 'left' ? r.x : r.x + r.w) && Math.abs(d.y - (y0 + y1) / 2) < d.w / 2 + len / 2 + 8));
      if (door || hit(r, x0, y0, x1, y1) || hit(r, fx0, fy0, fx1, fy1)) continue;
      const bowls = Array.from({ length: n + 1 }, (_, i) => { const c = a + 13 + i * 18; return { x: horiz ? c : (x0 + x1) / 2, y: horiz ? (y0 + y1) / 2 : c, water: i === 0 }; });
      return { floor: r.floor, room: r, x0, y0, x1, y1, nx, ny, facing: facingTo(-nx, -ny), bowls };
    }
  }
  return null;
}
function roomFor(h, rnd, prefs = {}) {
  const ws = h.rooms.map(r => { let w = Math.sqrt(r.w * r.h); for (const k in ROOMS_LIKE) if (roomLike(r, k)) w *= prefs[k] ?? (k === 'garage' ? 0 : k === 'closet' ? 0.3 : 1); return w; });
  return ws.some(w => w > 0) ? h.rooms[pickW(ws, rnd)] : null;
}
function floorSpot(h, room, rnd, r = 14, pad = 20) {
  if (!room) return null;
  for (let t = 0; t < 30; t++) { const x = room.x + pad + rnd() * Math.max(0, room.w - 2 * pad), y = room.y + pad + rnd() * Math.max(0, room.h - 2 * pad); if (floorClear(h, room.floor, x, y, r)) return { floor: room.floor, room, x, y, z: 0 }; }
  return null;
}
const catFloor = (h, rnd, prefs, r = 14) => { for (let t = 0; t < 6; t++) { const s = floorSpot(h, roomFor(h, rnd, prefs), rnd, r); if (s) return s; } return null; };
function perchSpot(h, g, rnd, types, r = 9, tall = 14) {
  const ss = g.surfaces.filter(s => types.includes(s.type)); if (!ss.length) return null;
  for (let t = 0; t < 24; t++) {
    const s = ss[Math.floor(rnd() * ss.length)], at = (a0, a1) => a1 - a0 > 2 * r ? a0 + r + rnd() * (a1 - a0 - 2 * r) : (a0 + a1) / 2, x = at(s.x0, s.x1), y = at(s.y0, s.y1);
    if (!hiddenBy(g.blocks, x, y, s.z, r, tall) && !takenAt(h, g.p.floor, x, y, s.z, r)) return { floor: g.p.floor, room: g.p.room, x, y, z: s.z, s, on: g.p };
  }
  return null;
}
// the first of the options, taken at random by weight, with a spot free: [perches, weight, top types, text for it]
function onSomething(h, rnd, opts, r, tall) {
  const live = opts.filter(o => o[0].length && o[1] > 0);
  while (live.length) { const i = pickW(live.map(o => o[1]), rnd), [gs, , types, text] = live[i], g = gs[Math.floor(rnd() * gs.length)], s = perchSpot(h, g, rnd, types, r, tall); if (s) return { ...s, text: text(g, s) }; live.splice(i, 1); }
  return null;
}
// in front of a thing, looking at it, in the same room
function frontOf(h, p, gap, r = 12) {
  const [fx, fy] = FRONT[p.shape.facing] || FRONT.s, half = fx ? p.shape.w / 2 : p.shape.d / 2, x = p.x + fx * (half + gap), y = p.y + fy * (half + gap), room = roomOf(h, p.floor, x, y, 6);
  return room && roomKey(room) === roomKey(p.room) && floorClear(h, p.floor, x, y, r, p) ? { floor: p.floor, room, x, y, z: 0, facing: facingTo(-fx, -fy) } : null;
}
// would anything on the floor stand between a cat at s and the eye (the back of a rack that faces away, the fridge beside it, a couch's far arm)?
const behindIt = (h, s, tall = 22) => hiddenBy(h.things.filter(q => q.floor === s.floor).flatMap(q => q.shape.kind === 'couch' || q.shape.kind === 'sectional' || q.shape.kind === 'bed' ? furnBoxes(q.shape).map(b => planBox(b, q)) : [{ x0: q.x - q.shape.w / 2, x1: q.x + q.shape.w / 2, y0: q.y - q.shape.d / 2, y1: q.y + q.shape.d / 2, z1: (q.z0 || 0) + q.shape.h }]), s.x, s.y, 0, 0, tall);
// beside a thing, looking at it: the first of the spots (u, v about it, as its model has them) that is clear, in its room and in view
function besideIt(h, p, spots) {
  for (const [u, v] of spots) { const [x, y] = planPt(p, u, v), room = roomOf(h, p.floor, x, y, 6); if (!room || roomKey(room) !== roomKey(p.room) || !floorClear(h, p.floor, x, y, 7, p)) continue; const s = { floor: p.floor, room, x, y, z: 0, facing: facingTo(p.x - x, p.y - y) }; if (!behindIt(h, s)) return s; }
  return null;
}
// By each shut door (a wide opening is no door to wait at), on each indoor side of it, gap in from the wall, looking at it
function doorSides(h, gap) {
  const out = [];
  for (const d of h.doors) {
    if (d.open || d.w >= 80) continue;
    const sides = h.all.filter(r => r.floor === d.floor && onWall(d, r));
    for (const r of sides) {
      if (!h.rooms.includes(r)) continue;
      const k = d.dir === 'h' ? (r.y === d.y ? 1 : -1) : (r.x === d.x ? 1 : -1), other = sides.find(o => roomKey(o) !== roomKey(r)) || null;
      out.push({ floor: d.floor, room: r, x: d.dir === 'h' ? d.x : d.x + k * gap, y: d.dir === 'h' ? d.y + k * gap : d.y, z: 0, facing: d.dir === 'h' ? (k > 0 ? 'n' : 's') : (k > 0 ? 'w' : 'e'), other: other && other.kind !== 'outdoor' ? other : null });
    }
  }
  return out;
}
// n more places next to s1, sep apart along x or y, where fits(x, y) gives the height there (null: no room)
function beside(s1, sep, n, rnd, fits) {
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]], k0 = Math.floor(rnd() * 4), out = [];
  for (let i = 0; i < 4 && out.length < n; i++) { const [dx, dy] = dirs[(k0 + i) % 4], x = s1.x + dx * sep, y = s1.y + dy * sep, z = fits(x, y); if (z != null && !out.some(q => Math.hypot(q.x - x, q.y - y) < sep * 0.8)) out.push({ ...s1, x, y, z, dir: [dx, dy] }); }
  return out.length === n ? out : null;
}
// Up on an outside wall that faces the eye (bottom or right: drawn low, so a cat on it shows and the birds out past it do too), every
// 16 units along it, clear of doors, with open ground outside: the sill, and where a bird might be out there
// With windows drawn, the sills are theirs: each window on such a wall, at its middle.
function windowSills(h, out = 22) {
  const res = [], inRoom = (floor, x, y) => h.all.some(q => q.floor === floor && x > q.x && x < q.x + q.w && y > q.y && y < q.y + q.h);
  if (h.windows.length) {
    for (const wn of h.windows) {
      const at = windowRoom(h.all, wn); if (!at || at.nx + at.ny < 1 || roomLike(at.room, 'garage') || roomLike(at.room, 'closet') || inRoom(wn.floor, wn.x + at.nx * out, wn.y + at.ny * out)) continue;
      res.push({ floor: wn.floor, room: at.room, x: wn.x, y: wn.y, z: ISO_L, facing: at.ny ? 's' : 'e', bx: wn.x + at.nx * out, by: wn.y + at.ny * out });
    }
    return res;
  }
  for (const r of h.rooms) {
    if (roomLike(r, 'garage') || roomLike(r, 'closet')) continue;
    for (const [nx, ny] of [[0, 1], [1, 0]]) {
      const len = ny ? r.w : r.h;
      for (let s = 24; s <= len - 24; s += 16) {
        const wx = ny ? r.x + s : r.x + r.w, wy = ny ? r.y + r.h : r.y + s;
        if (inRoom(r.floor, wx + nx * 4, wy + ny * 4) || inRoom(r.floor, wx + nx * out, wy + ny * out)) continue;
        if (h.doors.some(d => d.floor === r.floor && (ny ? d.dir === 'h' && d.y === wy && Math.abs(d.x - wx) < d.w / 2 + 14 : d.dir === 'v' && d.x === wx && Math.abs(d.y - wy) < d.w / 2 + 14))) continue;
        res.push({ floor: r.floor, room: r, x: wx, y: wy, z: ISO_L, facing: ny ? 's' : 'e', bx: wx + nx * out, by: wy + ny * out });
      }
    }
  }
  return res;
}
// Has a room a stretch of wall with the outdoors beyond it (no indoor room on the other side: open ground, or a yard or driveway),
// where the sun could come in? Tested every 12 units along each wall, just outside it.
function outsideWall(h, r) {
  const indoor = (x, y) => h.all.some(q => q.floor === r.floor && q.kind !== 'outdoor' && x >= q.x && x <= q.x + q.w && y >= q.y && y <= q.y + q.h); // edges in, so a point where two rooms meet is indoors
  for (let s = 12; s <= r.w - 12; s += 12) if (!indoor(r.x + s, r.y - 4) || !indoor(r.x + s, r.y + r.h + 4)) return true;
  for (let s = 12; s <= r.h - 12; s += 12) if (!indoor(r.x - 4, r.y + s) || !indoor(r.x + r.w + 4, r.y + s)) return true;
  return false;
}
// Just out from under a bed or couch, on a side that faces the eye (bottom or right on the plan; never a bed's head end)
function underSides(gs) {
  const out = [];
  for (const g of gs) for (const side of ['s', 'e']) {
    const p = g.p; if (g.kind === 'bed' && side === OPP[p.shape.facing]) continue;
    const [nx, ny] = FRONT[side]; out.push({ g, side, x: nx ? p.x + p.shape.w / 2 : p.x, y: ny ? p.y + p.shape.d / 2 : p.y, span: (nx ? p.shape.d : p.shape.w) * 0.3 });
  }
  return out;
}
// A robot vacuum out of its dock: from just in front of it, the longest clear straight run across its room (at least 30 units)
const VACUUM = /robot(ic)? ?vac|roomba|roborock|deebot|\beufy\b|vacuum/i;
function ridePath(h, vac, rnd) {
  const [fx, fy] = FRONT[vac.shape.facing] || FRONT.s, half = fx ? vac.shape.w / 2 : vac.shape.d / 2, clear = (x, y) => !!roomOf(h, vac.floor, x, y, 14) && floorClear(h, vac.floor, x, y, 11, vac);
  let a = { x: vac.x + fx * (half + 14), y: vac.y + fy * (half + 14) };
  if (!clear(a.x, a.y)) { const f = floorSpot(h, vac.room, rnd, 14); if (!f) return null; a = f; }
  let best = null;
  for (const [dx, dy] of [[fx, fy], [-fy, fx], [fy, -fx], [-fx, -fy]]) { let n = 0; while (n < 15 && clear(a.x + dx * (n + 1) * 6, a.y + dy * (n + 1) * 6)) n++; if (n >= 5 && (!best || n > best.n)) best = { n, dx, dy }; }
  return best && { a: { floor: vac.floor, room: roomOf(h, vac.floor, a.x, a.y) || vac.room, x: a.x, y: a.y, z: 0 }, b: { x: a.x + best.dx * best.n * 6, y: a.y + best.dy * best.n * 6 } };
}

// ---- getting about. The floor as a cat gets about it: a grid of cells CAT_CELL across, open where a room's floor is clear of its
// walls (and across a doorway, a wide opening, or the seam between two pieces of one room) and of the things standing on it. Made
// once a render for each floor (catHouse's base keeps them). A shut door is no bar: it swings open as a cat comes through (catRun).
const CAT_CELL = 6, CAT_STEP = 36, CAT_WALK_MAX = 20, CAT_STRIDE = 13; // units a second at a walk; the longest a walk there takes (s); a stride
function catGrid(h, floor) {
  if (h.grids[floor] !== undefined) return h.grids[floor];
  const rooms = h.all.filter(r => r.floor === floor && r.kind !== 'outdoor'); if (!rooms.length) return h.grids[floor] = null;
  const G = CAT_CELL, M = 7, X0 = Math.min(...rooms.map(r => r.x)) - G, Y0 = Math.min(...rooms.map(r => r.y)) - G; // M: how near a wall a cat's middle comes
  const W = Math.ceil((Math.max(...rooms.map(r => r.x + r.w)) - X0) / G) + 2, H = Math.ceil((Math.max(...rooms.map(r => r.y + r.h)) - Y0) / G) + 2, ok = new Uint8Array(W * H);
  const fill = (x0, y0, x1, y1, v) => { for (let j = Math.max(0, Math.ceil((y0 - Y0) / G - 0.5)), j1 = Math.min(H - 1, Math.floor((y1 - Y0) / G - 0.5)); j <= j1; j++) for (let i = Math.max(0, Math.ceil((x0 - X0) / G - 0.5)), i1 = Math.min(W - 1, Math.floor((x1 - X0) / G - 0.5)); i <= i1; i++) ok[j * W + i] = v; };
  for (const r of rooms) fill(r.x + M, r.y + M, r.x + r.w - M, r.y + r.h - M, 1);
  for (const r of rooms) for (const q of rooms) { // a seam: q just right of or below r, and of the same room
    if (r === q || roomKey(r) !== roomKey(q)) continue;
    if (r.x + r.w === q.x) { const a = Math.max(r.y, q.y) + M, b = Math.min(r.y + r.h, q.y + q.h) - M; if (b > a) fill(q.x - M - 1, a, q.x + M + 1, b, 1); }
    if (r.y + r.h === q.y) { const a = Math.max(r.x, q.x) + M, b = Math.min(r.x + r.w, q.x + q.w) - M; if (b > a) fill(a, q.y - M - 1, b, q.y + M + 1, 1); }
  }
  for (const d of h.doors) if (d.floor === floor) { const hw = d.w / 2 - 6; if (hw > 2) { if (d.dir === 'v') fill(d.x - M - 2, d.y - hw, d.x + M + 2, d.y + hw, 1); else fill(d.x - hw, d.y - M - 2, d.x + hw, d.y + M + 2, 1); } }
  for (const p of h.things) if (p.floor === floor) fill(p.x - p.shape.w / 2 - 5, p.y - p.shape.d / 2 - 5, p.x + p.shape.w / 2 + 5, p.y + p.shape.d / 2 + 5, 0);
  const g = { floor, X0, Y0, W, H, ok, cx: c => X0 + (c % W + 0.5) * G, cy: c => Y0 + (Math.floor(c / W) + 0.5) * G };
  g.open = (x, y) => { const i = Math.floor((x - X0) / G), j = Math.floor((y - Y0) / G); return i >= 0 && j >= 0 && i < W && j < H && ok[j * W + i] === 1; };
  g.clear = (x0, y0, x1, y1) => { const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 3); for (let i = 0; i <= n; i++) if (!g.open(x0 + (x1 - x0) * i / (n || 1), y0 + (y1 - y0) * i / (n || 1))) return false; return true; };
  return h.grids[floor] = g;
}
// The open cell nearest (x, y), within reach and in the same room (never one through a wall); -1: none
function cellNear(h, g, x, y, room, reach = 66) {
  const i0 = Math.floor((x - g.X0) / CAT_CELL), j0 = Math.floor((y - g.Y0) / CAT_CELL), R = Math.ceil(reach / CAT_CELL), k = room && roomKey(room); let best = -1, bd = Infinity;
  for (let j = Math.max(0, j0 - R); j <= Math.min(g.H - 1, j0 + R); j++) for (let i = Math.max(0, i0 - R); i <= Math.min(g.W - 1, i0 + R); i++) {
    const c = j * g.W + i; if (!g.ok[c]) continue; const cx = g.cx(c), cy = g.cy(c), d = Math.hypot(cx - x, cy - y); if (d >= bd) continue;
    if (k) { const r = roomOf(h, g.floor, cx, cy); if (!r || roomKey(r) !== k) continue; }
    best = c; bd = d;
  }
  return best;
}
// The way from cell s to cell t, a cell at a time along or across (A*, a turn costing two cells more, so it keeps to a few long
// straights, as a cat goes about a house): its cells from s to t, or null when there is none
function gridRoute(g, s, t) {
  const { W, H, ok } = g, cost = new Float32Array(W * H * 4).fill(Infinity), back = new Int32Array(W * H * 4).fill(-1), hk = [], hv = []; let top = 0;
  const push = (k, v) => { let i = hk.length; hk.push(k); hv.push(v); while (i) { const p = (i - 1) >> 1; if (hk[p] <= k) break; hk[i] = hk[p]; hv[i] = hv[p]; i = p; } hk[i] = k; hv[i] = v; };
  const pop = () => { const v = hv[0], k = hk.pop(), x = hv.pop(); top = hk.length ? hk[0] : k; if (hk.length) { top = hk[0]; let i = 0; for (;;) { let c = 2 * i + 1; if (c >= hk.length) break; if (c + 1 < hk.length && hk[c + 1] < hk[c]) c++; if (hk[c] >= k) break; hk[i] = hk[c]; hv[i] = hv[c]; i = c; } hk[i] = k; hv[i] = x; } return v; };
  const tx = t % W, ty = Math.floor(t / W), est = c => Math.abs(c % W - tx) + Math.abs(Math.floor(c / W) - ty), DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];
  for (let d = 0; d < 4; d++) { cost[s * 4 + d] = 0; push(est(s), s * 4 + d); }
  while (hk.length) {
    const k0 = hk[0], st = pop(), c = st >> 2, d = st & 3, g0 = cost[st]; if (k0 > g0 + est(c) + 1e-6) continue; // a stale entry: reached more cheaply since
    if (c === t) { const cells = []; for (let x = st; x >= 0; x = back[x]) cells.push(x >> 2); return cells.reverse(); }
    const cx = c % W, cy = Math.floor(c / W);
    for (let e = 0; e < 4; e++) {
      const nx = cx + DX[e], ny = cy + DY[e]; if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const n = ny * W + nx; if (!ok[n]) continue; const ns = n * 4 + e, ng = g0 + 1 + (e === d ? 0 : 2);
      if (ng < cost[ns]) { cost[ns] = ng; back[ns] = st; push(ng + est(n), ns); }
    }
  }
  return null;
}
// Where a thing drawn at (x, y, z) sorts among the drawing's things, and just after what (k): on top of something, after that thing
const catDepth = o => [o.depth ?? (o.on ? o.on.x + o.on.y : o.x + o.y), o.on || o.depth ? 1.2 : 0.8];
// The walk from a to b ({ floor, room, x, y, z, on }): down off what a is on, the grid's way across the house, up onto what b is on.
// As segments: from a to b ([x, y, z]), len, the way it faces (f), its pose, hop (how high a jump arcs) and the depth of each end of
// a jump (da, db). Its pace: a walk, or a trot when the way is long, so it gets there within CAT_WALK_MAX seconds. Null: no way.
function catWalk(h, a, b) {
  if (a.floor !== b.floor) return null;
  const g = catGrid(h, b.floor); if (!g) return null;
  const s = cellNear(h, g, a.x, a.y, a.room), t = cellNear(h, g, b.x, b.y, b.room); if (s < 0 || t < 0) return null;
  const cells = s === t ? [s] : gridRoute(g, s, t); if (!cells) return null;
  const turns = cells.filter((c, i) => i === 0 || i === cells.length - 1 || cells[i + 1] - c !== c - cells[i - 1]).map(c => [g.cx(c), g.cy(c), 0]);
  const A = [a.x, a.y, a.z || 0], B = [b.x, b.y, b.z || 0], segs = [];
  const go = (p, q, hop, from = null, to = null) => {
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]); if (len < 0.5 && Math.abs(q[2] - p[2]) < 0.5) return;
    const seg = { a: p, b: q, len, hop, f: len > 3 ? facingTo(q[0] - p[0], q[1] - p[1]) : segs.length ? segs[segs.length - 1].f : b.facing || 's' };
    if (hop) { [seg.da, seg.ka] = catDepth(from || { x: p[0], y: p[1] }); [seg.db, seg.kb] = catDepth(to || { x: q[0], y: q[1] }); }
    segs.push(seg);
  };
  go(A, turns[0], A[2] > 1 ? 7 + A[2] * 0.12 : 0, a, null);
  for (let i = 1; i < turns.length; i++) go(turns[i - 1], turns[i], 0);
  go(turns[turns.length - 1], B, B[2] > 1 ? 7 + B[2] * 0.12 : 0, null, b);
  if (!segs.length) return null;
  const hops = segs.filter(x => x.hop).length, far = segs.reduce((n, x) => n + (x.hop ? 0 : x.len), 0), v = Math.max(CAT_STEP, far / Math.max(1, CAT_WALK_MAX - 1 - hops * 0.55));
  for (const x of segs) { x.d = x.hop ? 0.55 : x.len / v; x.pose = x.hop ? 'run' : 'walk'; }
  // the shut doors it goes through, and when (catRun swings each open as it comes)
  let t0 = 0; const doors = [];
  for (const x of segs) {
    if (!x.hop) for (const d of h.doors) {
      if (d.floor !== b.floor || d.open || d.w >= 80) continue;
      const k = d.dir === 'v' ? 0 : 1, at = d.dir === 'v' ? d.x : d.y, p0 = x.a[k], p1 = x.b[k]; if ((p0 - at) * (p1 - at) >= 0) continue;
      const f = (at - p0) / (p1 - p0), o = x.a[1 - k] + (x.b[1 - k] - x.a[1 - k]) * f; if (Math.abs(o - (d.dir === 'v' ? d.y : d.x)) > d.w / 2) continue;
      doors.push({ id: d.id, t: t0 + x.d * f, push: Math.sign(p1 - p0), dir: d.dir, x: d.x, y: d.y, w: d.w });
    }
    t0 += x.d;
  }
  return { segs, doors };
}
// A lap of open floor in a room, for what goes round: a rectangle round a spot in it (its middle first, then a few more), the
// longest that fits, as big as size lets it be; else the longest straight run through one, there and back. pts: its corners in
// turn; round: it goes round (else back and forth).
function roomLap(h, room, rnd, size = 1, round = false) { // round: only a way round, never a straight there and back
  const g = catGrid(h, room.floor); if (!g) return null;
  const k = roomKey(room), inside = (x, y) => { const r = roomOf(h, room.floor, x, y); return r && roomKey(r) === k; };
  let best = null, line = null;
  const cs = [{ x: room.x + room.w / 2, y: room.y + room.h / 2 }]; for (let t = 0; t < 7; t++) { const c = floorSpot(h, room, rnd, 10, 18); if (c) cs.push(c); }
  for (const c of cs) {
    if (!g.open(c.x, c.y)) continue;
    const hx0 = (Math.min(c.x - room.x, room.x + room.w - c.x) - 12) * size, hy0 = (Math.min(c.y - room.y, room.y + room.h - c.y) - 12) * size;
    for (let f = 1; f >= 0.3; f *= 0.85) {
      const hx = hx0 * f, hy = hy0 * f; if (hx < 14 || hy < 14 || (best && 4 * (hx + hy) <= best.n)) break;
      const pts = [[c.x - hx, c.y - hy], [c.x + hx, c.y - hy], [c.x + hx, c.y + hy], [c.x - hx, c.y + hy]];
      if (pts.every(p => inside(...p)) && pts.every((p, i) => g.clear(...p, ...pts[(i + 1) % 4])) && lapFree(h, room.floor, { pts, round: true })) { best = { n: 4 * (hx + hy), pts, round: true }; break; }
    }
    for (const [dx, dy] of [[1, 0], [0, 1]]) { // and the longest straight through it, along or across
      const run = s => { let n = 0; while (n < 40 && g.open(c.x + s * dx * (n + 1) * 6, c.y + s * dy * (n + 1) * 6) && inside(c.x + s * dx * (n + 1) * 6, c.y + s * dy * (n + 1) * 6)) n++; return n * 6 * size; };
      const p = run(-1), q = run(1), pts = [[c.x - dx * p, c.y - dy * p], [c.x + dx * q, c.y + dy * q]];
      if (p + q >= 48 && (!line || p + q > line.n) && lapFree(h, room.floor, { pts, round: false })) line = { n: p + q, pts, round: false };
    }
  }
  const lap = round ? best : best && (!line || best.n >= line.n) ? best : line; // a lap round, unless a straight there and back goes further
  return lap && { pts: lap.pts, round: lap.round };
}
// Whether a way round passes clear of every cat already settled on that floor (by a cat's width; well clear of a foe of the cat
// that would go round it, h.me)
const lapFree = (h, floor, lap) => !h.taken.some(t => { if (t.floor !== floor || t.z > 12) return false; const foe = !!(h.me && t.cat != null && catFoes(h.me, t.cat)); return (foe || t.cat != null) && lapGap(lap, t.x, t.y) < t.r + 10 + (foe ? CAT_APART : 0); });
// The laser dot's dance: a few spots about a room, each reached along and then across, there and back; else a lap
function dotDance(h, room, rnd) {
  const g = catGrid(h, room.floor); if (!g) return null;
  const pts = []; let prev = null;
  for (let t = 0; t < 24 && pts.length < 7; t++) {
    const s = floorSpot(h, room, rnd, 10, 18); if (!s || !g.open(s.x, s.y)) continue;
    const p = [s.x, s.y]; if (prev && Math.hypot(p[0] - prev[0], p[1] - prev[1]) < 30) continue;
    if (prev) { const mid = [p[0], prev[1]]; if (!g.clear(...prev, ...mid) || !g.clear(...mid, ...p)) continue; if (Math.abs(mid[0] - prev[0]) > 2 && Math.abs(mid[1] - p[1]) > 2) pts.push(mid); }
    pts.push(p); prev = p;
  }
  return pts.length >= 3 ? { pts, round: false } : roomLap(h, room, rnd, 0.7);
}
// Going round: the segments of one time round a lap (or there and back), at speed (units a second) in pose, resting rest seconds at
// each corner in restPose; z, how high it goes (on the robot vacuum). With where it starts and the way it first faces.
function catLoop(lap, room, pose, speed, rest, restPose, z = 0, turn = false) { // turn: at each stop, round to face the way it came
  const pts = lap.pts.map(p => [p[0], p[1], z]), way = lap.round ? [...pts, pts[0]] : [...pts, ...pts.slice(0, -1).reverse()], segs = [];
  for (let i = 1; i < way.length; i++) {
    const a = way[i - 1], b = way[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len < 1) continue;
    const f = facingTo(b[0] - a[0], b[1] - a[1]); segs.push({ a, b, len, d: len / speed, pose, f, gallop: pose === 'run' });
    if (rest > 0) segs.push({ a: b, b, len: 0, d: rest, pose: restPose, f: turn ? OPP[f] : f, rest: true });
  }
  return segs.length ? { segs, start: { floor: room.floor, room, x: pts[0][0], y: pts[0][1], z }, f0: segs[0].f, wait: restPose } : null;
}
// A lap's way kept clear of the others' spots: points every 20 units or so along it
function claimLap(h, loop, cat = null) {
  for (const s of loop.segs) if (!s.rest) { const n = Math.max(2, Math.ceil(s.len / 20)); for (let k = 0; k < n; k++) h.taken.push({ floor: loop.start.floor, x: s.a[0] + (s.b[0] - s.a[0]) * k / n, y: s.a[1] + (s.b[1] - s.a[1]) * k / n, z: 0, r: 12, cat }); }
}
// How far (x, y) is from a lap's way
const lapGap = (lap, x, y) => Math.min(...lap.pts.map((p, i) => { const q = lap.pts[(i + 1) % lap.pts.length], dx = q[0] - p[0], dy = q[1] - p[1], l = dx * dx + dy * dy || 1, t = Math.max(0, Math.min(1, ((x - p[0]) * dx + (y - p[1]) * dy) / l)); return Math.hypot(p[0] + dx * t - x, p[1] + dy * t - y); }));
// Where a loop has got to t seconds into it, and the way it faces there
function loopAt(loop, t) {
  const dur = loop.segs.reduce((n, s) => n + s.d, 0); t = ((t % dur) + dur) % dur;
  for (const s of loop.segs) { if (t <= s.d) { const f = s.d ? t / s.d : 1; return { ...loop.start, x: s.a[0] + (s.b[0] - s.a[0]) * f, y: s.a[1] + (s.b[1] - s.a[1]) * f, z: s.a[2], facing: s.f }; } t -= s.d; }
  return { ...loop.start, facing: loop.f0 };
}
// Where a placed cat is at time T (ms): along its walker's way, if it has one, else where it was placed
function catAt(h, c, T) {
  const p = c.walker && walkerAt(c.walker, T);
  return p ? { floor: c.floor, room: roomOf(h, c.floor, p.x, p.y) || c.room, x: p.x, y: p.y, z: p.z, on: null, facing: p.s.f } : c;
}
// A walker: the timeline a cat (or the robot vacuum on its own) goes by. First the walk there (walk, from catWalk) starting at t0, then,
// when it does something on the move (loop), a rest at the start of that until CAT_WALK_MAX seconds from t0, then the loop round and
// round from there. Each segment gets its start (t, seconds from t0) and how far along the way it begins (s0, for the stride).
// arrive: when the walk there ends (ms), which what waits for it there waits for. lead: how far ahead in its loop it runs (a chase).
function walkerOf(t0, walk, loop, lead = 0) {
  const segs = walk ? walk.segs.slice() : []; let t = segs.reduce((n, s) => n + s.d, 0); const arrive = t0 + t * 1000;
  if (loop) { const p = loopAt(loop, lead), at = [p.x, p.y, p.z || 0]; segs.push({ a: at, b: at, len: 0, d: Math.max(0.01, CAT_WALK_MAX - t), pose: loop.wait, f: walk && walk.segs.length ? walk.segs[walk.segs.length - 1].f : p.facing, rest: true }); }
  const intro = segs.length; if (loop) segs.push(...loop.segs.map(s => ({ ...s })));
  let tt = 0, s0 = 0; for (const s of segs) { s.t = tt; s.s0 = s0; tt += s.d; s0 += s.len; }
  const introDur = segs.slice(0, intro).reduce((n, s) => n + s.d, 0);
  return { t0, segs, intro, introDur, loopDur: loop ? tt - introDur : 0, arrive, lead, doors: walk ? walk.doors : [] };
}
// Where a walker is at time T (ms): the point, how high, its segment and how far through it (f), and how far it has come (dist); null
// before it starts, and once a walk with nothing on the move after it is over
function walkerAt(w, T) {
  let t = (T - w.t0) / 1000; if (t < 0) return null;
  if (t >= w.introDur) { if (!w.loopDur) return null; t = w.introDur + (((t - w.introDur + w.lead) % w.loopDur) + w.loopDur) % w.loopDur; }
  let lo = 0, hi = w.segs.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (w.segs[m].t <= t) lo = m; else hi = m - 1; }
  const s = w.segs[lo], f = s.d > 0 ? Math.min(1, Math.max(0, (t - s.t) / s.d)) : 1, e = s.hop ? f * f * (3 - 2 * f) : f;
  return { x: s.a[0] + (s.b[0] - s.a[0]) * e, y: s.a[1] + (s.b[1] - s.a[1]) * e, z: s.a[2] + (s.b[2] - s.a[2]) * e + (s.hop ? s.hop * 4 * f * (1 - f) : 0), s, f, i: lo, dist: s.s0 + s.len * f };
}

// ---- one cat at what it is doing: where, which pose and way round, the line its card shows, and what is out with it
function catPlace(h, o) {
  const rnd = catRng(o.seed ^ o.cat.key), K = SCALE * 1.2 * o.cat.size, part = dayPart(o.hour);
  h.me = o.cat; // its spot kept well off a foe's
  const put = (s, pose, facing, text, more = {}) => { h.taken.push({ floor: s.floor, x: s.x, y: s.y, z: s.z || 0, r: more.r || 12, cat: o.cat.i }); if (more.loop) claimLap(h, more.loop, o.cat.i); return { cat: o.cat, do: o.what, floor: s.floor, room: s.room, x: s.x, y: s.y, z: s.z || 0, on: s.on || null, pose, facing, shut: false, text, ...more }; };
  const any = () => 'snew'[Math.floor(rnd() * 4)], along = s => s.s && s.s.x1 - s.s.x0 > s.s.y1 - s.s.y0 ? (rnd() < 0.5 ? 'e' : 'w') : rnd() < 0.5 ? 'n' : 's';
  const of = (...ks) => h.perches.filter(g => ks.includes(g.kind)), couches = of('couch', 'sectional'), warm = h.perches.filter(g => g.kind === 'dryer' || (g.kind === 'box' && WARM.test(g.p.a.name || '')));
  const floor = (prefs, r = 14) => catFloor(h, rnd, prefs, r), inThe = s => s.room ? ` in the ${s.room.name}` : '';
  const asleep = (s, text) => { const back = s.s && s.s.type === 'back'; return put(s, back ? 'loaf' : ['curl', 'curl', 'sprawl', 'loaf'][Math.floor(rnd() * 4)], back ? along(s) : any(), text, { shut: true, zz: true }); };
  const first = opts => { while (opts.length) { const k = pickW(opts.map(x => x[0]), rnd), [, at, go] = opts.splice(k, 1)[0], s = at(); if (s) return go(s); } return null; };
  switch (o.what) {
    case 'sleep': {
      const s = rnd() < 0.8 && onSomething(h, rnd, [[of('bed'), part === 0 ? 6 : 3, ['bed', 'pillow'], g => `Asleep on the ${g.noun}`], [couches, part === 0 ? 1.5 : 4, ['seat', 'back'], (g, s) => s.s.type === 'back' ? `Asleep along the back of the ${g.noun}` : `Napping on the ${g.noun}`], [warm, 0.7, ['top'], g => `Napping on the ${g.noun}, where it's warm`]], 9, 10);
      const f = s || floor({ bed: 2, living: 1.5, bath: 0.2, hall: 0.4, kitchen: 0.6 }); if (f) return asleep(f, s ? s.text : `Napping${inThe(f)}`);
      break;
    }
    case 'sunbeam': {
      // with windows drawn, in the light through one of them: a spot as far along the window and up it each time (so the cat stays
      // where it lies in the patch as the sun moves it), clear of things; none lit just now, a rest instead
      if (h.windows.length) {
        const lit = h.beams.filter(b => b.polys.length);
        while (lit.length) {
          const b = lit.splice(Math.floor(rnd() * lit.length), 1)[0];
          const half = u => u < 0.5 ? 0.16 + u * 0.6 : 0.54 + (u - 0.5) * 0.6; // a fraction across, off the bar's shadow in the middle
          for (let t = 0; t < 12; t++) {
            const [x, y] = b.P(half(rnd()), WIN_SILL + half(rnd()) * (WIN_HEAD - WIN_SILL)), r = roomOf(h, b.floor, x, y, 20);
            if (r && roomKey(r) === roomKey(b.room) && floorClear(h, b.floor, x, y, 14)) return put({ floor: b.floor, room: r, x, y, z: 0 }, ['sprawl', 'belly', 'curl'][Math.floor(rnd() * 3)], any(), `Napping in a sunbeam${inThe({ room: r })}`, { shut: true, zz: true, r: 16 });
          }
        }
        break;
      }
      // no windows drawn: a patch of its own, in a room with a wall to the outdoors, where the sun could come in
      const f = catFloor({ ...h, rooms: h.rooms.filter(r => outsideWall(h, r)) }, rnd, { bath: 0.3, closet: 0, hall: 0.5, kitchen: 0.7 }, 18); if (f) return put(f, ['sprawl', 'belly', 'curl'][Math.floor(rnd() * 3)], any(), `Napping in a sunbeam${inThe(f)}`, { shut: true, zz: true, sun: o.hour < 12 ? 1 : -1, r: 18 }); break; }
    case 'rest': {
      const s = rnd() < 0.6 && onSomething(h, rnd, [[couches, 2, ['back'], g => `Loafing along the back of the ${g.noun}`], [couches, 1.5, ['seat'], g => `Lounging on the ${g.noun}`], [of('bed'), 1.5, ['bed'], g => `Lounging on the ${g.noun}`]], 9, 12);
      if (s) return put(s, 'loaf', s.s.type === 'back' ? along(s) : any(), s.text);
      const f = floor({ living: 1.5, bed: 1.2 }); if (f) { const sit = rnd() < 0.4; return put(f, sit ? 'sit' : 'loaf', any(), `${sit ? 'Sitting' : 'Loafing'}${inThe(f)}`); }
      break;
    }
    case 'groom': {
      const s = rnd() < 0.5 && onSomething(h, rnd, [[of('bed'), 2, ['bed'], g => `Washing up on the ${g.noun}`], [couches, 2, ['seat'], g => `Washing up on the ${g.noun}`]], 9, 22);
      const f = s || floor({ bath: 0.5 }); if (f) return put(f, 'groom', any(), s ? s.text : `Washing up${inThe(f)}`, { shut: true });
      break;
    }
    case 'play': {
      const f = floor({ living: 2, hall: 1.5, kitchen: 0.8, bath: 0.3 }, 22); if (!f) break;
      const toy = ['mouse', 'yarn', 'crinkle'][Math.floor(rnd() * 3)], pose = ['pounce', 'pounce', 'belly', 'stand'][Math.floor(rnd() * 4)], facing = any(), [fx, fy] = FRONT[facing], reach = (pose === 'belly' ? 0.95 : 1.25) * K;
      return put(f, pose, facing, { mouse: `Hunting a toy mouse${inThe(f)}`, yarn: `Batting a ball of yarn around the ${f.room.name}`, crinkle: `Chasing a crinkle ball around the ${f.room.name}` }[toy], { toy: { kind: toy, x: f.x + fx * reach, y: f.y + fy * reach }, r: 22 });
    }
    case 'zoomies': { // flat out round the room (or up and down a hall), a gallop of two strides
      for (let t = 0; t < 5; t++) {
        const r = roomFor(h, rnd, { hall: 4, living: 2, bath: 0, closet: 0 }); if (!r || Math.max(r.w, r.h) < 100) continue;
        const f = floorSpot(h, r, rnd, 18); if (!f) continue;
        const lap = roomLap(h, r, rnd, 1), loop = lap && catLoop(lap, r, 'run', 115, lap.round ? 0 : 0.35, 'pounce');
        if (t < 4 && (!loop || loop.segs.reduce((n, s) => n + s.d, 0) < 2.5)) continue; // too tight a room to tear round: another
        return put(f, 'run', r.w >= r.h ? (rnd() < 0.5 ? 'e' : 'w') : rnd() < 0.5 ? 'n' : 's', roomLike(r, 'hall') ? `Racing up and down the ${r.name}` : `Doing zoomies around the ${r.name}`, { speed: true, r: 18, loop });
      }
      break;
    }
    case 'patrol': { // a slow round of the room, stopping at each corner to look about
      const f = floor({ hall: 3, garage: 0.25 * o.cat.likes.mischief }); if (!f) break;
      const lap = roomLap(h, f.room, rnd, 0.8), loop = lap && catLoop(lap, f.room, 'walk', 26, 1.8, 'sit');
      return put(f, 'stand', any(), roomLike(f.room, 'garage') ? `Sneaking around the ${f.room.name}` : rnd() < 0.5 ? `On patrol${inThe(f)}` : `Checking on the ${f.room.name}`, { loop });
    }
    case 'carry': { // a toy mouse in its mouth, carried about the room and called over (prrt!) each time it stops
      const f = floor({ living: 2, hall: 2, bed: 1.2, bath: 0.2, closet: 0 }); if (!f) break;
      const lap = roomLap(h, f.room, rnd, 0.6), loop = lap && catLoop(lap, f.room, 'walk', 30, 1.5, 'sit');
      return put(f, 'sit', any(), `Carrying a toy mouse around the ${f.room.name}`, { loop, hold: true, say: 'prrt!' });
    }
    case 'laser': { // someone home with the laser pointer: the red dot darts from spot to spot about a room, the cat a moment behind it
      for (let t = 0; t < 4; t++) {
        const r = roomFor(h, rnd, { living: 3, hall: 2, bed: 1.5, kitchen: 1, bath: 0, closet: 0, garage: 0 }); if (!r) continue;
        const lap = dotDance(h, r, rnd), loop = lap && lapFree(h, r.floor, lap) && catLoop(lap, r, 'run', 80, 0.8, 'pounce'); if (!loop || !floorClear(h, r.floor, loop.start.x, loop.start.y, 12)) continue;
        const [fx, fy] = FRONT[loop.f0];
        return put(loop.start, 'pounce', loop.f0, `Chasing the laser dot around the ${r.name}`, { loop, dot: { x: loop.start.x + fx * 1.3 * K, y: loop.start.y + fy * 1.3 * K }, r: 18 });
      }
      break;
    }
    case 'litter': { // in the litter box, digging, or sitting up in it looking anywhere else
      const f = floor({ bath: 3, laundry: 3, closet: 1.5, garage: 1, hall: 0.2, living: 0.1, bed: 0.1, kitchen: 0 }, 18); if (!f) break;
      const dig = rnd() < 0.6, facing = any();
      return put(f, dig ? 'stand' : 'sit', facing, dig ? `Digging in the litter box${inThe(f)}` : `Busy in the litter box${inThe(f)}`, { tray: true, dig, r: 18 });
    }
    case 'catnip': { const f = floor({ living: 2, bed: 1.5, hall: 1, bath: 0.2, closet: 0 }, 20); if (f) return put(f, 'belly', any(), `Rolling in catnip${inThe(f)}`, { roll: true, nip: true, r: 20 }); break; }
    case 'yowl': { // the small hours: sitting up, yowling at nothing in particular
      const f = floor({ hall: 3, living: 1.5, kitchen: 1, bed: 0.3, bath: 0.6, closet: 0 }); if (f) return put(f, 'sit', rnd() < 0.5 ? 's' : 'e', `Yowling at nothing${inThe(f)}`, { say: 'MROWWW', mouth: true });
      break;
    }
    case 'wall': { // close up to a back wall, staring at it (at what, nobody knows)
      for (let t = 0; t < 10; t++) {
        const r = roomFor(h, rnd, { hall: 2, living: 1.5, bed: 1, kitchen: 1, bath: 0.5, closet: 0, garage: 0 }); if (!r || r.w < 60 || r.h < 60) continue;
        const up = rnd() < 0.5, x = up ? r.x + 24 + rnd() * (r.w - 48) : r.x + 16, y = up ? r.y + 16 : r.y + 24 + rnd() * (r.h - 48), rr = roomOf(h, r.floor, x, y);
        if (!rr || roomKey(rr) !== roomKey(r) || !floorClear(h, r.floor, x, y, 10) || h.doors.some(d => d.floor === r.floor && Math.hypot(d.x - x, d.y - y) < d.w / 2 + 16)) continue;
        return put({ floor: r.floor, room: rr, x, y, z: 0 }, 'sit', up ? 'n' : 'w', `Staring at the wall in the ${r.name}`, { say: '?' });
      }
      break;
    }
    case 'sploot': { const f = floor({ kitchen: 2, bath: 1.5, hall: 2, living: 1, closet: 0 }, 16); if (f) return put(f, 'sploot', any(), `Splooting on the cool floor${inThe(f)}`, { r: 16 }); break; }
    case 'bag': { // a paper bag on its side, the cat inside it with only its face at the opening; now and then the bag rustles
      const f = floor({ kitchen: 2, living: 1.5, hall: 1, bed: 0.5, bath: 0, closet: 0.5 }, 18); if (f) return put(f, 'loaf', rnd() < 0.5 ? 's' : 'e', `In a paper bag${inThe(f)}`, { bag: true, r: 18 });
      break;
    }
    case 'laundry': { // curled up asleep in the basket of clean laundry
      const f = floor({ laundry: 1.5, bed: 3, closet: 1, living: 1, kitchen: 0, bath: 0.3 }, 18); if (f) return put(f, 'curl', any(), `Asleep in the laundry basket${inThe(f)}`, { basket: true, shut: true, zz: true, r: 18 });
      break;
    }
    case 'hairball': { // hunched and heaving, and then there it is (on the bed, as often as not)
      const s = rnd() < 0.45 && onSomething(h, rnd, [[of('bed'), 2, ['bed'], g => `Coughing up a hairball on the ${g.noun}`]], 9, 12);
      const f = s || floor({ living: 2, bed: 1.5, hall: 1, kitchen: 0.5, bath: 0.3, closet: 0 }, 16); if (!f) break;
      const facing = rnd() < 0.5 ? 's' : 'e', [fx, fy] = FRONT[facing];
      return put(f, 'hunch', facing, s ? s.text : `Coughing up a hairball${inThe(f)}`, { say: 'hk hk', ball: { x: f.x + fx * 1.15 * K, y: f.y + fy * 1.15 * K, z: f.z || 0 } });
    }
    case 'supervise': { // the robot vacuum out on its rounds, the cat sitting off to one side of them, keeping an eye on it
      const vac = !h.rider && h.things.find(p => VACUUM.test(`${p.a.name} ${p.a.type || ''} ${p.a.specs || ''}`)), lap = vac && roomLap(h, vac.room, rnd, 0.75); if (!lap) break;
      const loop = catLoop(lap, vac.room, 'vac', 8, 1.2, 'vac'), mx = lap.pts.reduce((n, p) => n + p[0], 0) / lap.pts.length, my = lap.pts.reduce((n, p) => n + p[1], 0) / lap.pts.length;
      for (let t = 0; t < 16; t++) {
        const s = floorSpot(h, vac.room, rnd, 12); if (!s) break; const d = lapGap(lap, s.x, s.y); if (d < 18 || d > 70) continue;
        h.rider = true; claimLap(h, loop);
        return put(s, rnd() < 0.6 ? 'sit' : 'loaf', facingTo(mx - s.x, my - s.y), `Keeping an eye on the ${nounOf(vac.a)}`, { vacLoop: loop });
      }
      break;
    }
    case 'stretch': { const f = floor({}, 16); if (f) return put(f, 'pounce', any(), `Having a good stretch${inThe(f)}`); break; }
    case 'box': { const f = floor({ bath: 0.2, closet: 1 }, 18); if (f) { const nap = rnd() < 0.4; return put(f, 'loaf', rnd() < 0.5 ? 'e' : 's', `${nap ? 'Asleep' : 'Sitting'} in a cardboard box${inThe(f)}`, { box: true, shut: nap, zz: nap, r: 18 }); } break; }
    case 'drink': case 'snack': case 'eat': case 'wait': {
      const st = h.station; if (!st) break;
      if (o.what === 'wait' && rnd() < 0.35) { const fr = of('fridge').map(g => frontOf(h, g.p, 16)).find(Boolean); if (fr) return put(fr, 'sit', fr.facing, `Staring at the fridge, waiting for ${o.meal}`, { say: 'mrrp?' }); }
      const b = o.what === 'drink' ? st.bowls[0] : st.bowls[1 + Math.min(o.cat.seat, st.bowls.length - 2)], back = o.what === 'wait' ? 0.8 * K + 14 : 0.82 * K - 3;
      const s = { floor: st.floor, room: st.room, x: b.x + st.nx * back, y: b.y + st.ny * back, z: 0 };
      if (o.what === 'drink' && takenAt(h, s.floor, s.x, s.y, 0, 6)) return put({ ...s, x: s.x - Math.abs(st.ny) * 16 + st.nx * 12, y: s.y - Math.abs(st.nx) * 16 + st.ny * 12 }, 'sit', st.facing, 'Waiting for a turn at the water bowl');
      return put(s, o.what === 'wait' ? 'sit' : 'crouch', st.facing, { eat: `Eating ${o.meal}`, wait: `Waiting for ${o.meal}`, snack: 'Having a snack', drink: 'Having a drink of water' }[o.what], { shut: o.what !== 'wait', r: 8, say: o.what === 'wait' && rnd() < 0.6 ? 'mrrp?' : null });
    }
    case 'watch': {
      const s = first([
        ...h.things.filter(p => p.shape.kind === 'tv' || h.perches.some(g => g.p === p && g.tv)).map(p => [part === 4 ? 3 : 1, () => frontOf(h, p, ft(3.5)), s => put(s, 'sit', s.facing, 'Watching TV')]),
        ...h.things.filter(p => p.shape.kind === 'washer' || p.shape.kind === 'dryer').map(p => [0.6, () => frontOf(h, p, ft(2)), s => put(s, 'sit', s.facing, `Watching the ${nounOf(p.a)}`)]),
        ...doorSides(h, 18).map(d => [0.5, () => floorClear(h, d.floor, d.x, d.y, 10) ? d : null, s => put(s, rnd() < 0.7 ? 'sit' : 'loaf', s.facing, s.other ? `Waiting at the door to the ${s.other.name}` : 'Waiting by the door to outside')])]);
      if (s) return s;
      break;
    }
    case 'mischief': {
      const s = first([
        ...of('fridge').map(g => [1.2, () => perchSpot(h, g, rnd, ['top'], 9, 20), s => put(s, rnd() < 0.6 ? 'sit' : 'loaf', any(), `Up on top of the ${g.noun}`)]),
        ...of('range').map(g => [0.8, () => perchSpot(h, g, rnd, ['top'], 9, 20), s => put(s, 'sit', any(), `Sitting on the ${g.noun}`)]),
        ...h.perches.filter(g => g.tv).map(g => [1.2, () => perchSpot(h, g, rnd, ['tv'], 6, 10), s => put(s, rnd() < 0.5 ? 'loaf' : 'sprawl', along(s), 'Lying in front of the TV')]),
        ...warm.filter(g => g.kind === 'box').map(g => [0.8, () => perchSpot(h, g, rnd, ['top'], 9, 14), s => put(s, 'loaf', any(), `Sitting on the ${g.noun}, where it's warm`)]),
        ...of('washer', 'dryer').map(g => [0.4, () => perchSpot(h, g, rnd, ['top'], 9, 20), s => put(s, 'sit', any(), `Sitting on the ${g.noun}`)]),
        ...of('bed').map(g => [0.7, () => perchSpot(h, g, rnd, ['pillow'], 8, 10), s => put(s, 'curl', any(), 'Hogging the pillows', { shut: true, zz: true })]),
        // rearing up at a thing, on a side of it the eye can see (a sofa's either arm or a sectional's free one, else its back; a rack's front or an end)
        ...couches.map(g => [1.5, () => { const [W, D] = modelWD(g.p.shape), e = W / 2 + 0.48 * K, arm = g.p.shape.kind === 'sectional' ? [[(g.p.shape.left ? 1 : -1) * e, -D / 2 + ft(1.9)]] : rnd() < 0.5 ? [[-e, 0], [e, 0]] : [[e, 0], [-e, 0]]; return besideIt(h, g.p, [...arm, [(rnd() - 0.5) * W * 0.6, -D / 2 - 0.48 * K]]); }, s => put(s, 'rear', s.facing, `Scratching the ${g.noun}`, { r: 8 })]),
        ...h.things.filter(p => p.shape.kind === 'shelf').map(p => [1, () => { const [W, D] = modelWD(p.shape), g = 0.48 * K, e = rnd() < 0.5 ? 1 : -1; return besideIt(h, p, [[0, D / 2 + g], [e * (W / 2 + g), 0], [-e * (W / 2 + g), 0]]); }, s => put(s, 'rear', s.facing, `Pawing at the ${nounOf(p.a)}`, { r: 8 })]),
        ...h.rooms.filter(r => roomLike(r, 'bath')).map(r => [0.8, () => floorSpot(h, r, rnd, 20, 24), s => {
          const facing = any(), [fx, fy] = FRONT[facing], at = (f, l) => [s.x + fx * f * K - fy * l * K, s.y + fy * f * K + fx * l * K], [rx, ry] = at(1.3, 0), [cx, cy] = at(0.6, 0.8), [ex, ey] = at(-1.9, -0.5);
          return put(s, rnd() < 0.5 ? 'belly' : 'pounce', facing, `Unrolling the toilet paper in the ${r.name}`, { tp: { rx, ry, cx, cy, ex, ey }, r: 20 });
        }]),
        ...doorSides(h, 0.5 * K).filter(d => d.facing === 'n' || d.facing === 'w').map(d => [0.8, () => floorClear(h, d.floor, d.x, d.y, 7) ? d : null, s => put(s, 'rear', s.facing, s.other ? `Scratching at the door to the ${s.other.name}` : 'Scratching at the door to go out', { r: 8 })]), // the side nearer the eye: on the other, the door and its wall hide the cat
        ...h.rooms.filter(r => roomLike(r, 'garage')).map(r => [0.5, () => floorSpot(h, r, rnd, 14), s => put(s, 'stand', any(), `Sneaking around the ${r.name}`)])]);
      if (s) return s;
      break;
    }
    case 'knead': { // treading on something soft, eyes shut
      const s = rnd() < 0.85 && onSomething(h, rnd, [[of('bed'), 3, ['bed'], g => `Making biscuits on the ${g.noun}`], [couches, 3, ['seat'], g => `Making biscuits on the ${g.noun}`]], 9, 16);
      const f = s || floor({ bed: 2, living: 1.5, bath: 0, closet: 0.3 }); if (f) return put(f, 'knead', any(), s ? s.text : `Making biscuits${inThe(f)}`, { shut: true });
      break;
    }
    case 'tail': { const f = floor({ living: 2, hall: 1.5, bed: 1, bath: 0.2, closet: 0 }, 18); if (f) return put(f, 'stand', 's', `Chasing its own tail${inThe(f)}`, { spin: true, r: 18 }); break; }
    case 'fly': {
      const f = floor({ kitchen: 2, living: 1.5, bath: 0.5, closet: 0 }, 18); if (!f) break;
      const swat = rnd() < 0.5; return put(f, swat ? 'rear' : 'sit', any(), `${swat ? 'Swatting at' : 'Watching'} a fly${inThe(f)}`, { fly: true, r: 18 });
    }
    case 'birds': {
      const w = windowSills(h).filter(s => !takenAt(h, s.floor, s.x, s.y, s.z, 12)); if (!w.length) break;
      const s = w[Math.floor(rnd() * w.length)], [nx, ny] = FRONT[s.facing], side = (rnd() - 0.5) * 24;
      return put(s, rnd() < 0.7 ? 'sit' : 'loaf', s.facing, `Watching birds from the windowsill${inThe(s)}`, { bird: { x: s.bx + ny * side, y: s.by + nx * side }, depth: s.x + s.y + 20, say: 'ek ek ek' });
    }
    case 'knock': { // on top of something, pushing a mug off its front or right-hand edge
      const s = onSomething(h, rnd, [[of('range', 'box', 'washer', 'dryer', 'fridge', 'console'), 2, ['top', 'tv'], g => `Knocking things off the ${g.noun}`]], 9, 16); if (!s) break;
      const p = s.on, sides = rnd() < 0.5 ? ['s', 'e'] : ['e', 's'];
      for (const side of sides) {
        const [nx, ny] = FRONT[side], lx = nx ? p.x + p.shape.w / 2 + 7 : s.x, ly = ny ? p.y + p.shape.d / 2 + 7 : s.y;
        if (!roomOf(h, p.floor, lx, ly, 4) || !floorClear(h, p.floor, lx, ly, 3, p)) continue;
        const x = nx ? Math.max(s.s.x0 + 4, s.s.x1 - 0.55 * K) : s.x, y = ny ? Math.max(s.s.y0 + 4, s.s.y1 - 0.55 * K) : s.y;
        return put({ ...s, x, y }, 'stand', side, s.text, { knock: { sx: nx ? s.s.x1 - 2 : x, sy: ny ? s.s.y1 - 2 : y, sz: s.z, lx, ly } });
      }
      break;
    }
    case 'hide': { // under the bed (or a couch), only its eyes and the tip of its tail showing
      const sides = underSides([...of('bed'), ...couches].filter(g => g.kind === 'bed' || rnd() < 0.5));
      while (sides.length) {
        const u = sides.splice(Math.floor(rnd() * sides.length), 1)[0], [nx, ny] = FRONT[u.side], along = (rnd() - 0.5) * 2 * u.span, x = u.x + ny * along, y = u.y + nx * along;
        if (roomOf(h, u.g.p.floor, x + nx * 8, y + ny * 8, 2) && floorClear(h, u.g.p.floor, x + nx * 8, y + ny * 8, 6, u.g.p)) return put({ floor: u.g.p.floor, room: u.g.p.room, x, y, z: 0 }, 'peek', u.side, `Hiding under the ${u.g.noun}`, { r: 8 });
      }
      break;
    }
    case 'splash': { // paws in the water bowl, reaching in from the start of the row, behind it, so the splashing shows (else from in front)
      const st = h.station; if (!st) break;
      const b = st.bowls[0], ax = Math.abs(st.ny), ay = Math.abs(st.nx), side = { floor: st.floor, room: st.room, x: b.x - ax * 0.7 * K, y: b.y - ay * 0.7 * K, z: 0 };
      const free = !h.things.some(p => p.floor === st.floor && Math.abs(p.x - side.x) < p.shape.w / 2 + 10 && Math.abs(p.y - side.y) < p.shape.d / 2 + 10); // the mat is no bar here, as it is to floorClear
      const s = free && roomOf(h, st.floor, side.x, side.y, 8) ? { ...side, facing: facingTo(ax, ay) } : { floor: st.floor, room: st.room, x: b.x + st.nx * 0.62 * K, y: b.y + st.ny * 0.62 * K, z: 0, facing: st.facing };
      if (!takenAt(h, s.floor, s.x, s.y, 0, 6)) return put(s, 'pounce', s.facing, 'Splashing in the water bowl', { splash: { x: b.x, y: b.y }, r: 8 });
      break;
    }
    case 'roll': { const f = floor({ living: 2, bed: 1.5, hall: 1, bath: 0.2, closet: 0 }, 18); if (f) return put(f, 'belly', any(), `Rolling around on the floor${inThe(f)}`, { roll: true, r: 16 }); break; }
    case 'blink': { // looking out of the drawing, eyes closing slowly now and then
      const s = rnd() < 0.5 && onSomething(h, rnd, [[of('bed'), 2, ['bed'], g => `Slow-blinking at you from the ${g.noun}`], [couches, 2, ['seat', 'back'], g => `Slow-blinking at you from the ${g.noun}`]], 9, 16);
      const f = s || floor({ living: 2, bed: 1.5, kitchen: 1, bath: 0.2, closet: 0 }); if (!f) break;
      const back = s && s.s.type === 'back', facing = back ? (s.s.x1 - s.s.x0 > s.s.y1 - s.s.y0 ? 'e' : 's') : rnd() < 0.5 ? 's' : 'e';
      return put(f, back || rnd() < 0.4 ? 'loaf' : 'sit', facing, s ? s.text : `Slow-blinking at you${inThe(f)}`, { blink: true });
    }
    case 'ride': { // on the robot vacuum, back and forth across its room
      const vac = !h.rider && h.things.find(p => VACUUM.test(`${p.a.name} ${p.a.type || ''} ${p.a.specs || ''}`)), path = vac && ridePath(h, vac, rnd); if (!path) break;
      h.rider = true; for (let i = 1; i <= 4; i++) h.taken.push({ floor: vac.floor, x: path.a.x + (path.b.x - path.a.x) * i / 4, y: path.a.y + (path.b.y - path.a.y) * i / 4, z: 0, r: 12 });
      const loop = catLoop({ pts: [[path.a.x, path.a.y], [path.b.x, path.b.y]], round: false }, path.a.room, 'ride', 7, 1.4, 'ride', RIDE_H);
      return put({ ...path.a, z: RIDE_H }, 'loaf', facingTo(path.b.x - path.a.x, path.b.y - path.a.y), `Riding the ${nounOf(vac.a)} around the ${path.a.room.name}`, { ride: path.b, depth: (path.a.x + path.a.y + path.b.x + path.b.y) / 2, loop });
    }
    case 'poo': { // sitting up, looking out at you as if nothing were the matter, the burning pile at his side nearer the eye (clear of his tail)
      for (let t = 0; t < 4; t++) {
        const f = floor({ living: 2, kitchen: 1, hall: 1, bed: 1, bath: 0.5, closet: 0 }, 24); if (!f) break;
        const facing = rnd() < 0.5 ? 's' : 'e', px = f.x + (facing === 's' ? 1.05 : 0.1) * K, py = f.y + (facing === 's' ? 0.1 : 1.05) * K;
        if (!roomOf(h, f.floor, px, py, 6)) continue;
        h.taken.push({ floor: f.floor, x: px, y: py, z: 0, r: 8 });
        return put(f, 'sit', facing, `Sitting next to a pile of poo that's on fire${inThe(f)}`, { poo: { x: px, y: py } });
      }
      break;
    }
  }
  if (o.what !== 'rest') return catPlace(h, { ...o, what: 'rest' }); // nowhere for it just now: a rest instead
  const f = catFloor(h, rnd, {}, 12) || (h.rooms.length ? (r => ({ floor: r.floor, room: r, x: r.x + r.w / 2, y: r.y + r.h / 2, z: 0 }))(h.rooms[0]) : null);
  return f ? put(f, 'sit', any(), `Sitting${inThe(f)}`) : null;
}
// ---- two (or three) at something together; null when the house has no room for it, and they go about their own business instead
function catPlacePair(h, ev) {
  const rnd = catRng(ev.seed), who = ev.who, part = dayPart(ev.hour), name = c => c.name || 'another cat', others = c => who.filter(x => x !== c).map(name).join(' and '), foes = ev.bond === 'foes';
  h.me = null; // the two are set where they are meant to be, foes or not
  const rec = (c, s, pose, facing, text, more = {}) => { h.taken.push({ floor: s.floor, x: s.x, y: s.y, z: s.z || 0, r: 12, cat: c.i }); if (more.loop) claimLap(h, more.loop, c.i); return { cat: c, do: ev.what, floor: s.floor, room: s.room, x: s.x, y: s.y, z: s.z || 0, on: s.on || null, pose, facing, shut: false, text, ...more }; };
  if (ev.what === 'pile' || ev.what === 'groom2') { // side by side on the bed, the couch, or a floor
    const sep = 15, n = who.length - 1, opts = [[h.perches.filter(g => g.kind === 'bed'), part === 0 ? 5 : 2, ['bed']], [h.perches.filter(g => g.kind === 'couch' || g.kind === 'sectional'), part === 0 ? 1 : 3, ['seat']]].filter(x => x[0].length);
    let spots = null, where = '';
    while (!spots && opts.length) {
      const [gs, , types] = opts.splice(pickW(opts.map(x => x[1]), rnd), 1)[0];
      for (const g of gs) for (let t = 0; t < 6 && !spots; t++) {
        const s1 = perchSpot(h, g, rnd, types, 9, 12); if (!s1) break;
        const more = beside(s1, sep, n, rnd, (x, y) => { const s = g.surfaces.find(q => types.includes(q.type) && x > q.x0 + 3 && x < q.x1 - 3 && y > q.y0 + 3 && y < q.y1 - 3); return s && !hiddenBy(g.blocks, x, y, s.z, 9, 12) && !takenAt(h, g.p.floor, x, y, s.z, 8) ? s.z : null; });
        if (more) { spots = [s1, ...more]; where = ` on the ${g.noun}`; }
      }
    }
    for (let t = 0; t < 6 && !spots; t++) {
      const s1 = floorSpot(h, roomFor(h, rnd, { bed: 2, living: 2, bath: 0.2, hall: 0.5 }), rnd, 14 + sep * n); if (!s1) continue;
      const more = beside(s1, sep, n, rnd, (x, y) => roomOf(h, s1.floor, x, y, 14) ? 0 : null); if (more) { spots = [s1, ...more]; where = ` in the ${s1.room.name}`; }
    }
    if (!spots) return null;
    if (ev.what === 'pile') { // friends snuggle
      const f0 = 'snew'[Math.floor(rnd() * 4)], snug = who.every(a => who.every(b => a === b || a.bond[b.i] === 'friends'));
      return who.map((c, i) => rec(c, spots[i], 'curl', i % 2 ? OPP[f0] : f0, `${snug ? 'Snuggled' : 'Curled'} up with ${others(c)}${where}`, { shut: true, zz: i === 0 }));
    }
    const [A, B] = who, [dx, dy] = spots[1].dir;
    return [rec(A, spots[0], 'sit', facingTo(dx, dy), `Grooming ${name(B)}${where}`, { heart: true }), rec(B, spots[1], 'loaf', facingTo(-dy, dx), `Being groomed by ${name(A)}${where}`, { shut: true })];
  }
  // the rest on a floor, the two along a line across a clear stretch of it
  const [A, B] = who, sep = { wrestle: 24, chase: 32, boop: 0.95 * SCALE * 1.2 * (A.size + B.size) + 2, stare: 54, standoff: 36, ambush: 50 }[ev.what];
  for (let t = 0; t < 8; t++) {
    const r = roomFor(h, rnd, ev.what === 'chase' ? { hall: 4, living: 2, bath: 0, closet: 0 } : { living: 2, hall: 1.5, bed: 1.2, bath: 0.3, closet: 0.2 }); if (!r) continue;
    const [ux, uy] = (ev.what === 'chase' ? r.w >= r.h : rnd() < 0.5) ? [1, 0] : [0, 1], c = floorSpot(h, r, rnd, sep / 2 + 14); if (!c) continue;
    const a = { ...c, x: c.x - ux * sep / 2, y: c.y - uy * sep / 2 }, b = { ...c, x: c.x + ux * sep / 2, y: c.y + uy * sep / 2 };
    if (!roomOf(h, r.floor, a.x, a.y, 14) || !roomOf(h, r.floor, b.x, b.y, 14)) continue;
    const toB = facingTo(ux, uy), toA = OPP[toB];
    if (ev.what === 'wrestle') return [rec(A, a, 'belly', toB, `Wrestling with ${name(B)}`, { cloud: { x: c.x, y: c.y } }), rec(B, b, 'pounce', toA, `Wrestling with ${name(A)}`)];
    if (ev.what === 'chase') { // round the room, the one being chased half a second ahead; a foe being chased turns at each stop and hisses
      // (round and round: there and back, the one in front would turn at the end and run through the other)
      const [p, q, f] = rnd() < 0.5 ? [a, b, toB] : [b, a, toA], lap = roomLap(h, r, rnd, 1, true), rest = foes ? 0.9 : 0; if (!lap) continue;
      const loop = lap && catLoop(lap, r, 'run', 80, rest, 'pounce'), flee = foes ? lap && catLoop(lap, r, 'run', 80, rest, 'arch', 0, true) : loop;
      // a whole stop ahead, so the chaser comes up as it sets off again rather than running into it
      return [rec(A, p, 'run', f, `Chasing ${name(B)} around the ${r.name}`, { speed: true, loop }), rec(B, q, 'run', f, `Running from ${name(A)}`, { speed: true, loop: flee, lead: rest + 0.5, ...(foes ? { say: 'hsss!' } : {}) })];
    }
    if (ev.what === 'standoff') return foes // the one being bullied puffed up and hissing, the bully low and staring it down (from the far side, its face to us)
      ? [rec(A, b, 'arch', toA, `Hissing at ${name(B)}`, { say: 'hsss!' }), rec(B, a, 'pounce', toB, `Staring ${name(A)} down`)]
      : [rec(A, a, 'arch', toB, `Hissing at ${name(B)}`, { say: 'hsss!' }), rec(B, b, 'arch', toA, `In a standoff with ${name(A)}`, { say: 'hsss!', late: true })];
    if (ev.what === 'ambush') { // one low and wiggling, the other looking the other way; then the pounce, and a jump
      const P = isoP(b.x - a.x, b.y - a.y, 0);
      return [rec(A, a, 'pounce', toB, `Lying in wait for ${name(B)}`, { lunge: { X: P.X * 0.55, Y: P.Y * 0.55 } }), rec(B, b, 'sit', toB, `About to be ambushed by ${name(A)}`, { say: foes ? 'hsss!' : '!', startle: true })];
    }
    if (ev.what === 'boop') return [rec(A, a, 'stand', toB, `Touching noses with ${name(B)}`, { heart: true }), rec(B, b, 'stand', toA, `Touching noses with ${name(A)}`)];
    return [rec(A, a, 'sit', toB, `Having a staring contest with ${name(B)}`), rec(B, b, 'sit', toA, `Having a staring contest with ${name(A)}`)];
  }
  return null;
}
// The cats as they are now: each placed (the pair first, since it needs the most room), with the house it was worked out in. Each
// has since, when it took up what it is doing, and walker, its way over to it from where it was then (unless walks is false, as
// when motion is held back) and what it does on the move after. Nothing in it changes within a minute, so it is kept for the minute.
function catLife(now = Date.now(), walks = !catStill()) {
  catFresh();
  const mm = Math.floor(now / 60000), key = `${catGen} ${mm} ${walks}`, memo = catLife.memo || (catLife.memo = new Map());
  const was = memo.get(key); if (was) return was;
  if (memo.size > 12) memo.clear();
  const T = mm * 60000, scene = catScene(T), h = catHouse(scene.length), at = new Map(), ev = (scene.find(o => o.pair) || {}).pair;
  h.beams = sunBeams(h.all, h.windows, h.north, sunAt(T + 30000)); // the sun on the floor through the windows, as the drawing has it
  if (ev) for (const c of catPlacePair(h, ev) || []) at.set(c.cat.i, c);
  for (const o of scene) if (!at.has(o.cat.i)) { const c = catPlace(h, o.pair ? { ...o, what: 'rest' } : o); if (c) at.set(o.cat.i, c); }
  const since = catSince(scene, T), cats = scene.map(o => at.get(o.cat.i)).filter(Boolean);
  for (const c of cats) {
    c.since = since[c.cat.i]; let walk = null;
    if (walks) { // from where it was the moment before it took this up (along its round, if it was going round)
      const prev = catLife(c.since - 1, false).cats.find(q => q.cat.i === c.cat.i), to = c.loop ? { ...loopAt(c.loop, c.lead || 0), on: null } : c;
      if (prev && prev.floor === c.floor) walk = catWalk(h, catAt(h, prev, c.since), to);
    }
    c.walker = walk || c.loop ? walkerOf(c.since, walk, c.loop, c.lead || 0) : null;
    if (c.vacLoop) c.vacWalker = walkerOf(c.since, null, c.vacLoop);
  }
  const life = { house: h, cats, sig: catSig(scene), walks, at: T };
  memo.set(key, life); return life;
}
const catDoing = id => catLife().cats.find(c => c.cat.pet && c.cat.pet.id === id) || null;
const catLine = id => { const c = catDoing(id); return c ? `<div class="tip-line cat-doing">${esc(c.text)}</div>` : ''; }; // a pet's tip and card say what it is up to

// A cat as a small model, in the same frame as a component (u across, v along, the nose at +v), in cat lengths: about 1.2 ft a unit,
// a little over life size so it reads on the drawing. Each piece is a box with its markings laid on; pieces are drawn back to front.
// z0 lifts it onto whatever it is on. The pieces that move go in groups CSS turns and shifts by class, each about its own pivot (on
// the drawing, in px): a-head (at the neck), a-ear-l and a-ear-r, a-tail (a tail held up, at its root), a-tip (the far half of a tail
// lying down), a-paw-l and a-paw-r (front paws), a-leg-a and a-leg-b (the legs in diagonal pairs, as they move at a walk) and a-rump.
// opt: hold (a toy mouse in its mouth), mouth (open: a yowl, a hiss).
function catSvg(cat, pose, facing, x, y, asleep, z0 = 0, opt = {}) {
  const K = SCALE * 1.2 * cat.size, parts = [], S = pts => pts.map(p => p.map(n => n * K)), turn = UV_TURN[facing] || UV_TURN.s;
  const at = (u, v, w) => { const [dx, dy] = turn(u * K, v * K), P = isoP(x + dx, y + dy, z0 + w * K); return `${f1(P.X)}px ${f1(P.Y)}px`; };
  let grp = []; // the groups the pieces made just now go in, outermost first, each with its pivot
  const within = (cls, u, v, w, fn) => { const was = grp; grp = [...grp, [cls, at(u, v, w)]]; fn(); grp = was; };
  const box = (a0, b0, a1, b1, zA, zB, cls) => { const f = []; faceBox(f, a0 * K, b0 * K, a1 * K, b1 * K, zA * K, zB * K, cls); parts.push({ u: (a0 + a1) / 2, v: (b0 + b1) / 2, z: zA, f, g: grp }); return f; };
  const top = (f, a0, b0, a1, b1, z, cls) => f.push({ cls, n: [0, 0, 1], pts: S([[a0, b0, z + 0.01], [a1, b0, z + 0.01], [a1, b1, z + 0.01], [a0, b1, z + 0.01]]) });
  const front = (f, a0, a1, v, zA, zB, cls) => f.push({ cls, n: [0, 1, 0], pts: S([[a0, v + 0.01, zA], [a1, v + 0.01, zA], [a1, v + 0.01, zB], [a0, v + 0.01, zB]]) });
  const coat = (f, a0, b0, a1, b1, z) => { // along the back: a tabby's stripes, a calico's patches
    const w = a1 - a0, d = b1 - b0;
    if (cat.pat === 'tabby') for (let v = b0 + 0.14; v < b1 - 0.06; v += 0.24) top(f, a0, v, a1, v + 0.08, z, 'mark');
    if (cat.pat === 'calico') { top(f, a0, b0 + d * 0.06, a0 + w * 0.62, b0 + d * 0.4, z, 'mark'); top(f, a0 + w * 0.36, b0 + d * 0.48, a1, b0 + d * 0.92, z, 'mark2'); top(f, a0, b0 + d * 0.6, a0 + w * 0.36, b0 + d * 0.84, z, 'mark'); }
  };
  const head = (cu, v0, hz, flat = false) => within('a-head', cu, v0 + 0.12, hz + 0.1, () => {
    const f = box(cu - 0.3, v0, cu + 0.3, v0 + 0.5, hz, hz + 0.5, 'fur'), v1 = v0 + 0.5, zt = hz + 0.5;
    if (cat.pat === 'tabby') for (const du of [-0.14, 0, 0.14]) top(f, cu + du - 0.03, v0 + 0.2, cu + du + 0.03, v1, zt, 'mark');
    if (cat.pat === 'calico') { top(f, cu - 0.3, v0, cu - 0.03, v1, zt, 'mark'); top(f, cu + 0.03, v0, cu + 0.3, v1, zt, 'mark2'); }
    front(f, cu - 0.17, cu + 0.17, v1, hz, hz + 0.22, 'bib');
    for (const k of [-1, 1]) front(f, cu + k * 0.15 - 0.065, cu + k * 0.15 + 0.065, v1, hz + (asleep ? 0.31 : 0.27), hz + (asleep ? 0.34 : 0.39), asleep ? 'shut' : 'eye');
    front(f, cu - 0.04, cu + 0.04, v1, hz + 0.16, hz + 0.22, 'nose');
    if (opt.mouth) front(f, cu - 0.08, cu + 0.08, v1, hz + 0.03, hz + 0.13, 'mouth');
    for (const k of [-1, 1]) within(k < 0 ? 'a-ear-l' : 'a-ear-r', cu + k * 0.21, v0 + 0.21, zt, () => flat // flat: laid back, as in a hiss
      ? box(cu + k * 0.27 - 0.09, v0 + 0.08, cu + k * 0.27 + 0.09, v0 + 0.24, zt - 0.06, zt + 0.05, cat.pat === 'calico' ? (k < 0 ? 'mark' : 'mark2') : 'fur')
      : box(cu + k * 0.21 - 0.09, v0 + 0.14, cu + k * 0.21 + 0.09, v0 + 0.28, zt, zt + 0.18, cat.pat === 'calico' ? (k < 0 ? 'mark' : 'mark2') : 'fur'));
    if (opt.hold) { box(cu - 0.08, v1, cu + 0.08, v1 + 0.26, hz + 0.02, hz + 0.14, 'held'); box(cu - 0.02, v1 + 0.26, cu + 0.02, v1 + 0.4, hz + 0.02, hz + 0.05, 'held-tail'); }
  });
  const leg = (cu, cv, z1) => { box(cu - 0.08, cv - 0.08, cu + 0.08, cv + 0.08, 0.12, z1, 'fur'); box(cu - 0.08, cv - 0.08, cu + 0.08, cv + 0.08, 0, 0.12, 'paw'); }; // white socks on a tuxedo
  const paw = (k, fn, u, v, w) => within(k < 0 ? 'a-paw-l' : 'a-paw-r', u, v, w, fn);
  // a tail lying down, in two halves, the far one (tip: the side it ends at) flicking; and a tail held up, swaying at its root
  const tail = (a0, b0, a1, b1, zA, zB, tip) => {
    const c = cat.tail, alongV = tip === 'v0' || tip === 'v1', m = alongV ? (b0 + b1) / 2 : (a0 + a1) / 2;
    if (alongV) { const [n0, n1, t0, t1] = tip === 'v1' ? [b0, m, m, b1] : [m, b1, b0, m]; box(a0, n0, a1, n1, zA, zB, c); within('a-tip', (a0 + a1) / 2, m, zA, () => box(a0, t0, a1, t1, zA, zB, c)); }
    else { const [n0, n1, t0, t1] = tip === 'u1' ? [a0, m, m, a1] : [m, a1, a0, m]; box(n0, b0, n1, b1, zA, zB, c); within('a-tip', m, (b0 + b1) / 2, zA, () => box(t0, b0, t1, b1, zA, zB, c)); }
  };
  const tailUp = (a0, b0, a1, b1, zA, zB) => within('a-tail', (a0 + a1) / 2, (b0 + b1) / 2, zA, () => box(a0, b0, a1, b1, zA, zB, cat.tail));
  if (pose === 'sit' || pose === 'groom') { // upright on its haunches, front paws together, tail round its side; washing up, one paw at its mouth
    tail(0.36, -0.6, 0.5, 0.2, 0, 0.14, 'v1'); const b = box(-0.38, -0.55, 0.38, 0.2, 0, 0.7, 'fur'); coat(b, -0.38, -0.55, 0.38, 0, 0.7);
    const c = box(-0.3, 0, 0.3, 0.42, 0, 1.1, 'fur'); front(c, -0.2, 0.2, 0.42, 0.12, 1, 'bib');
    if (pose === 'groom') { paw(-1, () => box(-0.26, 0.42, -0.06, 0.6, 0, 0.14, 'paw'), -0.16, 0.42, 0); paw(1, () => box(0.04, 0.6, 0.22, 0.78, 0.98, 1.14, 'paw'), 0.13, 0.5, 0.7); head(0, 0.16, 1); }
    else { for (const k of [-1, 1]) paw(k, () => box(k * 0.16 - 0.1, 0.42, k * 0.16 + 0.1, 0.6, 0, 0.14, 'paw'), k * 0.16, 0.42, 0.07); head(0, 0.2, 1); }
  } else if (pose === 'loaf') { // paws tucked under
    tail(0.4, -0.7, 0.54, 0.1, 0, 0.14, 'v1'); const b = box(-0.4, -0.7, 0.4, 0.4, 0, 0.6, 'fur'); coat(b, -0.4, -0.7, 0.4, 0.3, 0.6); front(b, -0.24, 0.24, 0.4, 0.04, 0.5, 'bib');
    head(0, 0.3, 0.38);
  } else if (pose === 'sprawl') { // flat on its side, legs and tail out
    const b = box(-0.5, -0.75, 0.5, 0.45, 0, 0.36, 'fur'); coat(b, -0.5, -0.75, 0.18, 0.45, 0.36); if (cat.pat === 'tux') top(b, 0.14, -0.6, 0.5, 0.4, 0.36, 'bib');
    box(0.5, 0.15, 1, 0.3, 0, 0.13, 'paw'); box(0.5, -0.55, 1, -0.4, 0, 0.13, 'paw'); tail(-0.1, -1.25, 0.06, -0.75, 0, 0.13, 'v0');
    head(-0.05, 0.4, 0);
  } else if (pose === 'stand') { // on all fours, tail up; at a walk the legs go in diagonal pairs
    for (const [cu, cv, pair, k] of [[-0.18, 0.3, 'a', -1], [0.18, 0.3, 'b', 1], [-0.18, -0.5, 'b', 0], [0.18, -0.5, 'a', 0]])
      within(`a-leg-${pair}`, cu, cv, 0.42, () => k ? paw(k, () => leg(cu, cv, 0.42), cu, cv, 0.42) : leg(cu, cv, 0.42));
    const b = box(-0.25, -0.62, 0.25, 0.42, 0.38, 0.8, 'fur'); coat(b, -0.25, -0.62, 0.25, 0.42, 0.8); front(b, -0.17, 0.17, 0.42, 0.4, 0.74, 'bib');
    tailUp(-0.05, -0.72, 0.05, -0.62, 0.7, 1.35); head(0, 0.36, 0.62);
  } else if (pose === 'arch') { // on tiptoe, back up in a hump, tail puffed out, ears flat: a hiss
    for (const [cu, cv] of [[-0.18, 0.3], [0.18, 0.3], [-0.18, -0.5], [0.18, -0.5]]) leg(cu, cv, 0.62);
    const b = box(-0.26, -0.62, 0.26, 0.42, 0.58, 0.98, 'fur'); coat(b, -0.26, -0.62, 0.26, 0.42, 0.98); front(b, -0.17, 0.17, 0.42, 0.6, 0.92, 'bib');
    const hump = box(-0.22, -0.4, 0.22, 0.18, 0.98, 1.16, 'fur'); coat(hump, -0.22, -0.4, 0.22, 0.18, 1.16);
    tailUp(-0.11, -0.8, 0.11, -0.6, 0.85, 1.62); head(0, 0.36, 0.62, true);
  } else if (pose === 'crouch' || pose === 'hunch') { // low over a bowl, nose in it; or hunched, neck out low, heaving
    const hu = pose === 'hunch';
    tail(0.32, -0.62, 0.46, 0.12, 0, 0.14, 'v1'); const b = box(-0.32, -0.6, 0.32, hu ? 0.2 : 0.3, 0, hu ? 0.62 : 0.5, 'fur'); coat(b, -0.32, -0.6, 0.32, hu ? 0.2 : 0.3, hu ? 0.62 : 0.5);
    if (hu) { const c = box(-0.24, 0.2, 0.24, 0.44, 0.04, 0.4, 'fur'); front(c, -0.15, 0.15, 0.44, 0.06, 0.34, 'bib'); }
    for (const k of [-1, 1]) paw(k, () => box(k * 0.16 - 0.08, hu ? 0.44 : 0.3, k * 0.16 + 0.08, hu ? 0.62 : 0.5, 0, 0.12, 'paw'), k * 0.16, 0.4, 0.06);
    head(0, hu ? 0.46 : 0.32, hu ? 0.06 : 0.04);
  } else if (pose === 'pounce') { // chest down and rump up, tail high: about to spring, or a long stretch
    within('a-rump', 0, -0.15, 0.3, () => {
      tailUp(-0.05, -0.78, 0.05, -0.68, 0.55, 1.15); for (const k of [-1, 1]) leg(k * 0.18, -0.54, 0.4);
      const r = box(-0.26, -0.7, 0.26, -0.15, 0.32, 0.72, 'fur'); coat(r, -0.26, -0.7, 0.26, -0.15, 0.72);
    });
    const f = box(-0.26, -0.15, 0.26, 0.35, 0.06, 0.46, 'fur'); coat(f, -0.26, -0.15, 0.26, 0.35, 0.46); front(f, -0.16, 0.16, 0.35, 0.08, 0.4, 'bib');
    for (const k of [-1, 1]) paw(k, () => box(k * 0.15 - 0.08, 0.35, k * 0.15 + 0.08, 0.72, 0, 0.12, 'paw'), k * 0.15, 0.35, 0.06);
    head(0, 0.3, 0.12);
  } else if (pose === 'rear') { // up on its hind legs, forepaws on whatever is in front of it
    tail(-0.05, -1, 0.05, -0.4, 0, 0.12, 'v0'); for (const k of [-1, 1]) box(k * 0.17 - 0.09, -0.4, k * 0.17 + 0.09, -0.05, 0, 0.14, 'paw');
    const hh = box(-0.26, -0.42, 0.26, 0.05, 0, 0.5, 'fur'); coat(hh, -0.26, -0.42, 0.26, 0.05, 0.5);
    const c = box(-0.24, -0.12, 0.24, 0.22, 0.4, 1.3, 'fur'); front(c, -0.16, 0.16, 0.22, 0.5, 1.2, 'bib');
    for (const k of [-1, 1]) paw(k, () => box(k * 0.13 - 0.07, 0.3, k * 0.13 + 0.07, 0.52, 1.3, 1.44, 'paw'), k * 0.13, 0.2, 1.3);
    head(0, -0.02, 1.3);
  } else if (pose === 'run') { // flat out: forelegs reaching, hind legs kicked back, tail streaming
    box(-0.05, -1.35, 0.05, -0.72, 0.55, 0.67, cat.tail); for (const k of [-1, 1]) box(k * 0.16 - 0.07, -1, k * 0.16 + 0.07, -0.66, 0.08, 0.22, 'paw');
    for (const k of [-1, 1]) box(k * 0.14 - 0.07, 0.55, k * 0.14 + 0.07, 0.95, 0.06, 0.2, 'paw');
    const b = box(-0.24, -0.72, 0.24, 0.55, 0.22, 0.62, 'fur'); coat(b, -0.24, -0.72, 0.24, 0.55, 0.62); front(b, -0.15, 0.15, 0.55, 0.24, 0.56, 'bib');
    head(0, 0.5, 0.4);
  } else if (pose === 'run2') { // the other half of a gallop: all four feet gathered under it, back up, tail high
    box(-0.05, -0.92, 0.05, -0.64, 0.62, 0.98, cat.tail); for (const k of [-1, 1]) box(k * 0.16 - 0.07, -0.44, k * 0.16 + 0.07, -0.2, 0.02, 0.18, 'paw');
    for (const k of [-1, 1]) box(k * 0.14 - 0.07, 0.08, k * 0.14 + 0.07, 0.32, 0.02, 0.18, 'paw');
    const b = box(-0.24, -0.64, 0.24, 0.42, 0.26, 0.72, 'fur'); coat(b, -0.24, -0.64, 0.24, 0.42, 0.72); front(b, -0.15, 0.15, 0.42, 0.28, 0.66, 'bib');
    head(0, 0.38, 0.46);
  } else if (pose === 'knead') { // haunches down and chest up, treading with one front paw and then the other
    tail(0.36, -0.62, 0.5, 0.12, 0, 0.14, 'v1'); const b = box(-0.36, -0.6, 0.36, 0.1, 0, 0.6, 'fur'); coat(b, -0.36, -0.6, 0.36, 0.1, 0.6);
    const c = box(-0.28, 0.02, 0.28, 0.38, 0.12, 0.84, 'fur'); front(c, -0.18, 0.18, 0.38, 0.18, 0.76, 'bib');
    for (const k of [-1, 1]) paw(k, () => { box(k * 0.15 - 0.07, 0.38, k * 0.15 + 0.07, 0.56, 0.12, 0.36, 'fur'); box(k * 0.15 - 0.07, 0.38, k * 0.15 + 0.07, 0.58, 0, 0.12, 'paw'); }, k * 0.15, 0.47, 0.2);
    head(0, 0.3, 0.8);
  } else if (pose === 'belly') { // on its back, paws in the air
    const b = box(-0.4, -0.6, 0.4, 0.42, 0, 0.4, 'fur'); top(b, -0.24, -0.45, 0.24, 0.3, 0.4, 'bib');
    for (const [cu, cv, k] of [[-0.24, 0.2, -1], [0.24, 0.2, 1], [-0.24, -0.4, 0], [0.24, -0.4, 0]]) {
      const pw = () => box(cu - 0.07, cv - 0.07, cu + 0.07, cv + 0.07, 0.4, 0.72, 'paw');
      if (k) paw(k, pw, cu, cv, 0.4); else within(cu < 0 ? 'a-leg-a' : 'a-leg-b', cu, cv, 0.4, pw);
    }
    tail(-0.05, -1.15, 0.05, -0.6, 0, 0.12, 'v0'); head(0, 0.42, 0);
  } else if (pose === 'sploot') { // flat on its belly, hind legs straight out behind like a frog's
    const b = box(-0.32, -0.6, 0.32, 0.35, 0, 0.32, 'fur'); coat(b, -0.32, -0.6, 0.32, 0.35, 0.32); front(b, -0.18, 0.18, 0.35, 0.02, 0.26, 'bib');
    for (const k of [-1, 1]) { box(k * 0.2 - 0.07, -1.02, k * 0.2 + 0.07, -0.6, 0, 0.12, 'fur'); box(k * 0.2 - 0.07, -1.14, k * 0.2 + 0.07, -1.02, 0, 0.12, 'paw'); }
    tail(-0.05, -1.3, 0.05, -0.6, 0, 0.1, 'v0');
    for (const k of [-1, 1]) paw(k, () => box(k * 0.15 - 0.07, 0.35, k * 0.15 + 0.07, 0.62, 0, 0.1, 'paw'), k * 0.15, 0.4, 0.05);
    head(0, 0.3, 0.1);
  } else { // curled up, nose to tail: the tail round the front, its tip at the side of the head (into it, it showed through his face)
    const b = box(-0.52, -0.5, 0.52, 0.4, 0, 0.42, 'fur'); coat(b, -0.52, -0.5, 0.52, 0.4, 0.42);
    tail(-0.6, 0.4, -0.1, 0.55, 0, 0.14, 'u1'); head(0.22, 0.22, 0);
  }
  const t = { s: (u, v) => u + v, n: (u, v) => -u - v, e: (u, v) => v - u, w: (u, v) => u - v }[facing];
  const key = p => t(p.u, p.v) + p.z * 1.5; // nearer the eye, and whatever stands on something, last
  const wrap = (g, s) => g.reduceRight((s, [cls, o]) => `<g class="${cls}" style="transform-origin:${o}">${s}</g>`, s);
  return parts.sort((p, q) => key(p) - key(q)).map(p => wrap(p.g, renderFaces(p.f, x, y, z0, facing))).join('');
}
// What is out with the cats, drawn to the same scale: the bowls, a toy, a cardboard box, a sunny patch of floor, the toilet paper
const CAT_PLANE = 'matrix(0.866,0.5,-0.866,0.5,0,0)'; // plan units laid flat on the floor
function bowlSvg(x, y, water) {
  const r = 5, hh = 2.6, N = 14, rim = [], fill = []; let side = '';
  const at = (k, a, z) => isoP(x + r * k * Math.cos(a), y + r * k * Math.sin(a), z);
  for (let i = 0; i < N; i++) { const a0 = i / N * 2 * Math.PI, a1 = (i + 1) / N * 2 * Math.PI, m = (a0 + a1) / 2; rim.push(at(1, a0, hh)); fill.push(at(0.72, a0, hh)); if (Math.cos(m) + Math.sin(m) > 0) side += `<polygon class="side" points="${isoPts([at(0.86, a0, 0), at(0.86, a1, 0), at(1, a1, hh), at(1, a0, hh)])}"/>`; }
  return `<g class="cat-prop cat-bowl">${side}<polygon class="rim" points="${isoPts(rim)}"/><polygon class="${water ? 'water' : 'food'}" points="${isoPts(fill)}"/></g>`;
}
function toySvg(kind, x, y) {
  if (kind === 'mouse') { const P = isoP(x, y, 1.5); return `<g class="cat-prop cat-toy mouse">${isoBox(x - 3.2, y - 2, x + 3.2, y + 2, 3)}<path class="tail" d="M${f1(P.X - 3)} ${f1(P.Y + 1)}q-4 3 -8 1"/></g>`; }
  const P = isoP(x, y, 3);
  return `<g class="cat-prop cat-toy ${kind}"><circle cx="${f1(P.X)}" cy="${f1(P.Y)}" r="${kind === 'yarn' ? 3.6 : 2.8}"/>${kind === 'yarn' ? `<path d="M${f1(P.X - 3)} ${f1(P.Y - 1.2)}q3 2.6 6 0M${f1(P.X - 2.4)} ${f1(P.Y + 1.8)}q2.4 -3 5 -1.4"/>` : ''}</g>`;
}
// a cardboard box round a cat: its far walls (inside showing) and flaps go under the cat, its near walls and flaps over it
function boxAround(x, y, alongX) {
  const hw = alongX ? 12 : 9.5, hd = alongX ? 9.5 : 12, H = 10, F = 7, x0 = x - hw, x1 = x + hw, y0 = y - hd, y1 = y + hd;
  const q = (cls, ...pts) => `<polygon class="${cls}" points="${isoPts(pts)}"/>`;
  return [`<g class="cat-prop cat-box">${q('in', isoP(x0, y0, 1), isoP(x1, y0, 1), isoP(x1, y1, 1), isoP(x0, y1, 1))}${q('in fy', isoP(x0, y0, 0), isoP(x1, y0, 0), isoP(x1, y0, H), isoP(x0, y0, H))}${q('in fx', isoP(x0, y0, 0), isoP(x0, y1, 0), isoP(x0, y1, H), isoP(x0, y0, H))}${q('flap', isoP(x0, y0, H), isoP(x1, y0, H), isoP(x1, y0 - F * 0.5, H + F * 0.8), isoP(x0, y0 - F * 0.5, H + F * 0.8))}${q('flap', isoP(x0, y0, H), isoP(x0, y1, H), isoP(x0 - F * 0.5, y1, H + F * 0.8), isoP(x0 - F * 0.5, y0, H + F * 0.8))}</g>`,
    `<g class="cat-prop cat-box">${q('fy', isoP(x0, y1, 0), isoP(x1, y1, 0), isoP(x1, y1, H), isoP(x0, y1, H))}${q('fx', isoP(x1, y0, 0), isoP(x1, y1, 0), isoP(x1, y1, H), isoP(x1, y0, H))}${q('flap', isoP(x0, y1, H), isoP(x1, y1, H), isoP(x1, y1 + F * 0.7, H - F * 0.5), isoP(x0, y1 + F * 0.7, H - F * 0.5))}${q('flap', isoP(x1, y0, H), isoP(x1, y1, H), isoP(x1 + F * 0.7, y1, H - F * 0.5), isoP(x1 + F * 0.7, y0, H - F * 0.5))}</g>`];
}
// An open container round a cat, in the cat's own frame (u across, v along it): its inside (the floor, and the inner faces of its
// walls) to go under the cat and the outside of its walls to go over it. Open at the top (a litter tray, a laundry basket) or at the
// front, +v (a paper bag on its side). Faces are classed in or out (and floor), and CSS colours them by cls.
function tubAround(x, y, facing, u, v0, v1, H, cls, open = 'top', floorZ = 0.3, more = null) {
  const inner = [{ cls: 'in floor', n: [0, 0, 1], pts: [[-u, v0, floorZ], [u, v0, floorZ], [u, v1, floorZ], [-u, v1, floorZ]] }], outer = [];
  const wall = (pts, n) => { inner.push({ cls: 'in', n: n.map(k => -k), pts }); outer.push({ cls: 'out', n, pts }); };
  wall([[-u, v0, 0], [-u, v1, 0], [-u, v1, H], [-u, v0, H]], [-1, 0, 0]); wall([[u, v0, 0], [u, v1, 0], [u, v1, H], [u, v0, H]], [1, 0, 0]);
  wall([[-u, v0, 0], [u, v0, 0], [u, v0, H], [-u, v0, H]], [0, -1, 0]);
  if (open === 'top') wall([[-u, v1, 0], [u, v1, 0], [u, v1, H], [-u, v1, H]], [0, 1, 0]);
  else outer.push({ cls: 'out', n: [0, 0, 1], pts: [[-u, v0, H], [u, v0, H], [u, v1, H], [-u, v1, H]] });
  if (more) more(inner, outer);
  const P = isoP(x, y, 0), g = s => `<g class="cat-prop ${cls}" style="transform-origin:${f1(P.X)}px ${f1(P.Y)}px">${s}</g>`;
  return [g(renderFaces(inner, x, y, 0, facing)), g(renderFaces(outer, x, y, 0, facing))];
}
// a laundry basket: clothes in the bottom, and a sleeve and a sock hung over the rim (only those on the sides in view are drawn)
const basketAround = (x, y, facing, K) => tubAround(x, y, facing, 0.7 * K, -0.66 * K, 0.82 * K, 0.34 * K, 'cat-basket', 'top', 0.08 * K, (inner, outer) => {
  const u = 0.7 * K, v0 = -0.66 * K, v1 = 0.82 * K, H = 0.34 * K;
  inner.push({ cls: 'cloth c1', n: [0, 0, 1], pts: [[-u * 0.9, v0 * 0.8, 0.12 * K], [u * 0.3, v0 * 0.9, 0.12 * K], [u * 0.6, v1 * 0.2, 0.12 * K], [-u * 0.7, v1 * 0.5, 0.12 * K]] });
  for (const [n, pts, c] of [[[1, 0, 0], [[u + 0.3, -0.2 * K, H * 0.2], [u + 0.3, 0.12 * K, H * 0.3], [u + 0.3, 0.16 * K, H + 0.2], [u + 0.3, -0.24 * K, H + 0.2]], 'c2'], [[0, 1, 0], [[0.1 * K, v1 + 0.3, H * 0.35], [0.26 * K, v1 + 0.3, H * 0.35], [0.3 * K, v1 + 0.3, H + 0.2], [0.06 * K, v1 + 0.3, H + 0.2]], 'c3'],
    [[-1, 0, 0], [[-u - 0.3, 0.2 * K, H * 0.4], [-u - 0.3, 0.44 * K, H * 0.3], [-u - 0.3, 0.48 * K, H + 0.2], [-u - 0.3, 0.16 * K, H + 0.2]], 'c3'], [[0, -1, 0], [[-0.3 * K, v0 - 0.3, H * 0.3], [0, v0 - 0.3, H * 0.4], [0.04 * K, v0 - 0.3, H + 0.2], [-0.34 * K, v0 - 0.3, H + 0.2]], 'c2']])
    outer.push({ cls: `cloth ${c}`, n, pts });
});
// Litter flicked out behind a cat digging (bx, by: back, on the drawing, a px at a time), a fleck of catnip, a hairball, the laser's
// red dot, a cloud of dust and stars round two cats wrestling, motes turning in a sunbeam, and what a cat says, in a bubble
const litterBits = (P, bx, by) => `<g class="cat-prop cat-kick" transform="translate(${f1(P.X)},${f1(P.Y)})">${[[1, 0, 0], [0.7, 0.35, -0.27], [1.2, -0.3, -0.54]].map(([k, o, d]) => `<circle r=".75" style="--jx:${f1(bx * 9 * k - by * o * 6)}px;--jy:${f1(by * 9 * k + bx * o * 6)}px;--o:${d}s"/>`).join('')}</g>`;
const nipSvg = (x, y, K) => { const r = catRng(Math.round(x * 7 + y * 13)); let s = ''; for (let i = 0; i < 10; i++) { const a = r() * 6.283, d = K * (0.55 + r() * 0.75); s += `<circle class="cat-nip" cx="${f1(x + Math.cos(a) * d)}" cy="${f1(y + Math.sin(a) * d)}" r="${f1(0.55 + r() * 0.6)}"/>`; } return s; };
const hairballSvg = b => { const P = isoP(b.x, b.y, b.z); return `<g class="cat-prop cat-hairball" transform="translate(${f1(P.X)},${f1(P.Y)})"><ellipse class="shade" rx="2.6" ry="1.1"/><ellipse class="ball" cy="-.9" rx="2.1" ry="1.3"/><ellipse class="shine" cx="-.6" cy="-1.5" rx=".7" ry=".32"/></g>`; };
const dotSvg = () => `<g class="cat-laser"><ellipse class="glow" rx="5" ry="2.9"/><ellipse class="dot" rx="1.7" ry="1"/></g>`;
const cloudSvg = P => `<g class="cat-prop cat-cloud" transform="translate(${f1(P.X)},${f1(P.Y - 5)})"><g class="spin">${[[-10, 2, 4.2], [-5, -5, 5], [3, -6.5, 4.6], [10, -1, 4.4], [7, 5, 4], [-2, 6, 4.4]].map(([cx, cy, r]) => `<circle cx="${cx}" cy="${cy}" r="${r}"/>`).join('')}</g>`
  + `<text class="star" x="-11" y="-8">✶</text><text class="star s2" x="9" y="-10">✶</text><text class="star s3" x="1" y="9">#!</text></g>`;
const motesSvg = P => `<g class="cat-prop cat-motes" transform="translate(${f1(P.X)},${f1(P.Y)})">${[[-7, -5, 0], [2, -12, -2.1], [8, -3, -4.3], [-2, -18, -1.2]].map(([mx, my, o]) => `<circle cx="${mx}" cy="${my}" r=".55" style="--o:${o}s"/>`).join('')}</g>`;
const sayBubble = (P, text, late = false) => { const w = text.length * 3.3 + 5; return `<g class="cat-say${late ? ' late' : ''}" transform="translate(${f1(P.X)},${f1(P.Y)})"><g class="pop"><rect x="${f1(-w / 2)}" y="-9" width="${f1(w)}" height="7" rx="2.6"/><path d="M-1.4 -2.1l.9 2.4l1.9 -2.4"/><text y="-3.7">${esc(text)}</text></g></g>`; };
// the light through a window lying on the floor, slanting one way in the morning and the other in the afternoon (plan units)
const sunSvg = (x, y, dir) => { let s = ''; for (const i of [0, 1]) for (const j of [0, 1]) { const x0 = x - 21 + i * 22, y0 = y - 14 + j * 15, x1 = x0 + 20, y1 = y0 + 13, sh = v => (v - y) * 0.45 * dir; s += `<polygon class="cat-sun" points="${f1(x0 + sh(y0))},${f1(y0)} ${f1(x1 + sh(y0))},${f1(y0)} ${f1(x1 + sh(y1))},${f1(y1)} ${f1(x0 + sh(y1))},${f1(y1)}"/>`; } return s; };
const speedLines = (x, y, z, facing, K) => { const [fx, fy] = FRONT[facing]; let d = ''; for (const [k, dz, off] of [[1.45, 0.3, -0.22], [1.7, 0.5, 0], [1.45, 0.7, 0.22]]) { const sx = x - fx * k * K - fy * off * K, sy = y - fy * k * K + fx * off * K, A = isoP(sx, sy, z + dz * K), B = isoP(sx - fx * 0.75 * K, sy - fy * 0.75 * K, z + dz * K); d += `M${f1(A.X)} ${f1(A.Y)}L${f1(B.X)} ${f1(B.Y)}`; } return `<path class="cat-speed" d="${d}"/>`; };
// A fly buzzing about (P: where, on the drawing), a bird hopping on the ground, a mug that goes over an edge (drawn where it lands,
// and sent up to where it starts from), ripples and drops in the water bowl, the robot vacuum a cat rides, and what shows of a cat
// under a bed: its eyes in the dark beneath it
const flySvg = P => `<g class="cat-prop cat-fly"><g transform="translate(${f1(P.X)},${f1(P.Y)})"><g class="buzz"><ellipse class="wing" cx="-.9" cy="-.9" rx="1.3" ry=".6"/><ellipse class="wing" cx=".9" cy="-.9" rx="1.3" ry=".6"/><ellipse class="body" rx="1.1" ry=".8"/></g></g></g>`;
function birdSvg(x, y) {
  const P = isoP(x, y, 0);
  return `<g class="cat-prop cat-bird" transform="translate(${f1(P.X)},${f1(P.Y)})"><ellipse class="shade" rx="2.6" ry="1"/><g class="hop"><path class="leg" d="M-.6 -1.5v1.5M.6 -1.5v1.5"/><path class="body" d="M-2 -2.6l-2.8 -1.4l.5 2z"/><ellipse class="body" cy="-2.9" rx="2.6" ry="1.7"/><ellipse class="breast" cx="1" cy="-2.4" rx="1.4" ry="1.1"/><circle class="body" cx="2.2" cy="-4.6" r="1.3"/><path class="beak" d="M3.3 -4.9l1.5 .4l-1.5 .4z"/><circle class="eye" cx="2.6" cy="-4.9" r=".3"/></g></g>`;
}
function mugSvg(m) {
  const P0 = isoP(m.sx, m.sy, m.sz), P1 = isoP(m.lx, m.ly, 0);
  return `<g class="cat-prop cat-fall" style="--dx:${f1(P0.X - P1.X)}px;--dy:${f1(P0.Y - P1.Y)}px">${isoBox(m.lx - 1.8, m.ly - 1.8, m.lx + 1.8, m.ly + 1.8, 4, 'cat-mug')}</g>`;
}
function splashSvg(x, y) {
  const P = isoP(x, y, 2.7);
  return `<g class="cat-prop cat-splash" transform="translate(${f1(P.X)},${f1(P.Y)})"><ellipse class="ring" rx="4.4" ry="2.5"/><ellipse class="ring" rx="4.4" ry="2.5"/>${[[-4, 0], [1, -0.4], [5, -0.75]].map(([jx, o]) => `<circle class="drop" r=".7" style="--jx:${jx}px;--o:${o}s"/>`).join('')}</g>`;
}
const RIDE_H = 4; // how high a robot vacuum stands, for the cat on it
function vacSvg(x, y) {
  const r = 7.5, P = isoP(x, y, RIDE_H), Q = isoP(x, y, 0), rx = r * 1.2247, ry = r * 0.7071; // a circle on the plan is this ellipse on the drawing
  return `<g class="cat-prop cat-vac"><ellipse class="shade" cx="${f1(Q.X)}" cy="${f1(Q.Y + 0.6)}" rx="${f1(rx + 1)}" ry="${f1(ry + 0.6)}"/><path class="side" d="M${f1(P.X - rx)} ${f1(P.Y)}L${f1(Q.X - rx)} ${f1(Q.Y)}A${f1(rx)} ${f1(ry)} 0 0 0 ${f1(Q.X + rx)} ${f1(Q.Y)}L${f1(P.X + rx)} ${f1(P.Y)}Z"/><ellipse class="top" cx="${f1(P.X)}" cy="${f1(P.Y)}" rx="${f1(rx)}" ry="${f1(ry)}"/><circle class="led" cx="${f1(P.X + rx * 0.45)}" cy="${f1(P.Y + ry * 0.35)}" r=".9"/></g>`;
}
function peekSvg(c) {
  const { x, y } = c, s = c.facing === 's', q = (u, z) => s ? isoP(x + u, y + 0.4, z) : isoP(x + 0.4, y + u, z), eye = u => { const P = q(u, 2.5); return `<ellipse class="eye" cx="${f1(P.X)}" cy="${f1(P.Y)}" rx="1.05" ry=".85"/>`; };
  return `<polygon class="gap" points="${isoPts([q(-8, 0.4), q(8, 0.4), q(8, 4.6), q(-8, 4.6)])}"/>${eye(-1.9)}${eye(1.9)}`;
}
// A pile of poo that's on fire: three coils, a glint on each, flames licking up off the top one and smoke drifting from them.
// Each flame is a teardrop on its base (cx, b), w either side of the middle and h tall, its tip leaning by lean.
function pooSvg(x, y) {
  const P = isoP(x, y, 0), flame = (cls, cx, b, w, h, lean) => `<path class="flame ${cls}" d="M${f1(cx - w)} ${f1(b)}C${f1(cx - w)} ${f1(b - h * 0.45)} ${f1(cx + lean * 0.2)} ${f1(b - h * 0.6)} ${f1(cx + lean)} ${f1(b - h)}C${f1(cx + lean * 0.4 + w * 0.3)} ${f1(b - h * 0.55)} ${f1(cx + w)} ${f1(b - h * 0.4)} ${f1(cx + w)} ${f1(b)}Q${f1(cx)} ${f1(b + w * 0.5)} ${f1(cx - w)} ${f1(b)}Z"/>`;
  const coil = (cy, rx, ry) => `<ellipse class="coil" cy="${cy}" rx="${rx}" ry="${ry}"/><ellipse class="shine" cx="${f1(-rx * 0.4)}" cy="${f1(cy - ry * 0.4)}" rx="${f1(rx * 0.3)}" ry="${f1(ry * 0.3)}"/>`;
  return `<g class="cat-prop cat-poo" transform="translate(${f1(P.X)},${f1(P.Y)})"><ellipse class="shade" rx="6.4" ry="2.8"/>${coil(-1.9, 5.4, 2.6)}${coil(-4.5, 4.2, 2.2)}${coil(-6.8, 2.9, 1.7)}`
    + `${flame('out', -1.6, -7.2, 1.5, 6.5, -1.2)}${flame('out', 1.7, -7.2, 1.5, 7.5, 1.2)}${flame('out', 0, -7.6, 2.5, 11, 0.5)}${flame('mid', 0, -7.7, 1.7, 8, 0.3)}${flame('core', 0, -7.9, 0.9, 4.5, 0)}`
    + `<circle class="smoke" cx=".6" cy="-19" r="1.6"/><circle class="smoke" cx="-.4" cy="-19" r="1.6"/></g>`;
}
// One placed cat onto the drawing: its shadow, props and any sunny patch on the floor (flat), the cat and what stands with it among
// the things (ents, by depth: on top of something, just after that thing). Its z's, heart, bubble or speed lines go with it. What
// moves is set going from the clock (--age, seconds into the day; --el, seconds since it got there), so everyone sees it in step
// and a redraw picks it up where it was; --ph sets each cat's fidgets (a blink, an ear, its tail) off at moments of its own. A cat on
// its way over is drawn walking (walkerOut) and everything here held back until it arrives (cat-hold); one at something done on the
// move is drawn only as its walker.
function catDraw(c, out, now, moving) {
  const { cat, x, y, z } = c, K = SCALE * 1.2 * cat.size, t = now / 1000, pet = cat.pet;
  const clock = `--age:${(-(t % 86400)).toFixed(2)}s;--ph:${(-(((cat.key % 1000) + 1000) % 1000) / 100).toFixed(2)}s;--el:${(-(now - (c.walker && !c.loop ? c.walker.arrive : c.since ?? now)) / 1000).toFixed(1)}s`;
  const vars = `--fur:${cat.fur};--mark:${cat.mark};--mark2:${cat.mark2};--bib:${cat.bib};--paw:${cat.paw};--eye:${cat.eye};${clock}`, timed = s => `<g style="${clock}">${s}</g>`;
  const cls = `cat${pet ? ' pet' : ''} do-${c.do || 'rest'} p-${c.pose}${c.zz ? ' zz' : ''}`, data = pet ? ` data-asset="${pet.id}"` : '', [fx0, fy0] = FRONT[c.facing] || FRONT.s;
  const here = `${vars};--kx:${f1((fx0 - fy0) * 0.866)};--ky:${f1((fx0 + fy0) * 0.5)}`; // and its forward on the drawing, for what it reaches out to
  const go = moving && c.walker && (c.loop || c.walker.arrive > now), mine = { flat: [], ents: [] }, flat = s => mine.flat.push(`<g transform="${CAT_PLANE}">${s}</g>`);
  const d = c.depth ?? (c.on ? c.on.x + c.on.y : x + y), k = c.on || c.depth ? 1.2 : 0.8, box = c.on || z ? undefined : [x - 3, y - 3, x + 3, y + 3];
  if (go && c.loop) { // all of it on the move: the walker is the cat (with the laser's dot ahead of it, or the robot vacuum waiting where it gets on)
    walkerOut(c, c.walker, 'cat', out, now, vars, cls, data);
    if (c.dot) walkerOut(c, walkerOf(c.since, null, c.loop, 0.35), 'dot', out, now, clock, 'cat-dotwalk', '', 'd');
    const t1 = c.since + CAT_WALK_MAX * 1000;
    if (c.ride && t1 > now) { const p = loopAt(c.loop, 0); out.ents.push({ d: p.x + p.y, k: 0.75, html: `<g class="cat-gone" style="animation-delay:${Math.round(t1 - now)}ms">${vacSvg(p.x, p.y)}</g>` }); }
    return;
  }
  if (c.pose === 'peek') { // under something: the eyes in the dark beneath it, and the tail out along the floor
    const [nx, ny] = FRONT[c.facing], at = (u, n) => `${f1(x + ny * u + nx * n)} ${f1(y + nx * u + ny * n)}`;
    mine.flat.push(`<g transform="${CAT_PLANE}" class="cat-tailout ${cat.tail || 'fur'}" style="--fur:${cat.fur};--mark:${cat.mark};--mark2:${cat.mark2};${clock}"><path d="M${at(6, -2)}Q${at(13, 4)} ${at(9, 9)}"/></g>`);
    mine.ents.push({ d: x + y + 0.5, k: 1.3, html: `<g class="${cls} cat-peek"${data} style="${here}">${peekSvg(c)}</g>` });
  } else {
    if (c.sun) flat(sunSvg(x, y, c.sun));
    if (!z) flat(`<ellipse class="cat-shadow" cx="${f1(x)}" cy="${f1(y)}" rx="${f1(SCALE * cat.size)}" ry="${f1(SCALE * cat.size)}"/>`);
    if (c.spin) flat(`<circle class="cat-swirl" cx="${f1(x)}" cy="${f1(y)}" r="${f1(K * 1.05)}" style="${clock}"/>`);
    if (c.nip) flat(`<g class="cat-nips" style="${clock}">${nipSvg(x, y, K)}</g>`);
    if (c.tp) { const p = c.tp; flat(`<path class="cat-tp" d="M${f1(p.rx)} ${f1(p.ry)}Q${f1(p.cx)} ${f1(p.cy)} ${f1(x)} ${f1(y)}T${f1(p.ex)} ${f1(p.ey)}"/>`); const R = isoP(p.rx, p.ry, 3); mine.ents.push({ d: p.rx + p.ry, k: 0.7, html: `<g class="cat-prop cat-roll"><circle cx="${f1(R.X)}" cy="${f1(R.Y)}" r="3.2"/><circle class="hole" cx="${f1(R.X)}" cy="${f1(R.Y)}" r="1.1"/></g>` }); }
    const low = ['curl', 'sprawl', 'loaf', 'belly', 'sploot', 'crouch', 'hunch'].includes(c.pose);
    let signs = '';
    if (c.zz) { const P = isoP(x, y, z + K * 1.05); signs += `<g class="cat-zz">${[0, 1, 2].map(i => `<text x="${f1(P.X + 5)}" y="${f1(P.Y)}" style="animation-delay:${f1(-((t + i * 1.3) % 3.9))}s">z</text>`).join('')}</g>`; }
    if (c.heart) { const P = isoP(x, y, z + K * 1.75); signs += `<text class="cat-heart" x="${f1(P.X)}" y="${f1(P.Y)}" style="animation-delay:${f1(-(t % 2.6))}s">♥</text>`; }
    if (c.speed) signs += speedLines(x, y, z, c.facing, K);
    if (c.say) signs += sayBubble(isoP(x, y, z + K * (low ? 1.25 : c.pose === 'arch' ? 2.05 : 1.85)), c.say, c.late);
    const ring = z ? `<polygon class="cat-shadow" points="${isoPts(Array.from({ length: 12 }, (_, i) => isoP(x + SCALE * cat.size * Math.cos(i * Math.PI / 6), y + SCALE * cat.size * Math.sin(i * Math.PI / 6), z + 0.3)))}"/>` : '';
    // what it sits in: far side under it, near side over it
    const around = c.box ? boxAround(x, y, c.facing === 'e' || c.facing === 'w') : c.tray ? tubAround(x, y, c.facing, 0.52 * K, -0.86 * K, 0.72 * K, 0.22 * K, 'cat-tray', 'top', 0.13 * K)
      : c.bag ? tubAround(x, y, c.facing, 0.46 * K, -0.8 * K, 0.27 * K, 0.8 * K, 'cat-bag', 'front', 0.04 * K) : c.basket ? basketAround(x, y, c.facing, K) : null;
    if (around) mine.ents.push({ d, k: k - 0.01, box, html: timed(around[0]) }, { d, k: k + 0.01, box, html: timed(around[1]) });
    // chasing its tail: drawn facing each way in turn, a quarter of a turn every 0.3 s; rolling rocks it; a slow blink closes its eyes
    let body = c.spin ? ['s', 'w', 'n', 'e'].map((f, i) => `<g class="cat-spin" style="animation-delay:${(-(((t - i * 0.3) % 1.2 + 1.2) % 1.2)).toFixed(2)}s">${catSvg(cat, c.pose, f, x, y, c.shut, z)}</g>`).join('') : catSvg(cat, c.pose, c.facing, x, y, c.shut, z, { hold: c.hold, mouth: c.mouth });
    if (c.roll) body = `<g class="cat-rolling">${body}</g>`;
    if (c.blink) body = `<g class="cat-blink">${body}</g>`;
    if (c.lunge) body = `<g class="cat-lunge" style="--lx:${f1(c.lunge.X)}px;--ly:${f1(c.lunge.Y)}px">${body}</g>`;
    if (c.startle) body = `<g class="cat-startle">${body}</g>`;
    const B = isoP(x, y, z), html = `<g class="${cls}"${data} style="${here}">${ring}<g class="a-breathe" style="transform-origin:${f1(B.X)}px ${f1(B.Y)}px">${body}</g>${signs}</g>`;
    if (c.ride) mine.ents.push({ d, k, html: `<g class="cat-ride">${vacSvg(x, y)}${html}</g>` }); // held back from moving: on the robot vacuum, standing
    else { const eye = box ? [isoP(x, y, z + K * 0.9), isoP(x, y, z + K * 0.4)] : undefined; mine.ents.push({ d, k, box, html, eye, rim: eye, over: c.on ? c.on.a.id : undefined }); } // a wall in front of it goes see-through (seeThrough); on a thing, it is drawn after it (depthSort)
    if (c.toy) mine.ents.push({ d: c.toy.x + c.toy.y, k: 0.7, html: timed(toySvg(c.toy.kind, c.toy.x, c.toy.y)) });
    if (c.fly) { const [fx, fy] = FRONT[c.facing], P = isoP(x + fx * 0.8 * K, y + fy * 0.8 * K, z + (c.pose === 'rear' ? 2 : 1.7) * K); mine.ents.push({ d, k: k + 0.02, html: timed(flySvg(P)) }); }
    if (c.bird) mine.ents.push({ d: c.bird.x + c.bird.y, k: 0.7, html: timed(birdSvg(c.bird.x, c.bird.y)) });
    if (c.knock) mine.ents.push({ d: c.knock.lx + c.knock.ly, k: 0.7, html: timed(mugSvg(c.knock)) });
    if (c.splash) mine.ents.push({ d: c.splash.x + c.splash.y, k: 0.65, html: timed(splashSvg(c.splash.x, c.splash.y)) });
    if (c.poo) { flat(`<circle class="cat-glow" cx="${f1(c.poo.x)}" cy="${f1(c.poo.y)}" r="11" style="${clock}"/>`); mine.ents.push({ d: c.poo.x + c.poo.y, k: 0.7, html: timed(pooSvg(c.poo.x, c.poo.y)) }); }
    if (c.ball) { const b = c.ball, eye = b.z ? undefined : [isoP(b.x, b.y, 1.5)]; // one on the floor sees a wall in front of it through as well
      mine.ents.push({ d: b.z ? d : b.x + b.y, k: b.z ? k + 0.02 : 0.7, html: timed(hairballSvg(b)), box: eye && [b.x - 2, b.y - 2, b.x + 2, b.y + 2], eye, rim: eye }); }
    if (c.dot) { const P = isoP(c.dot.x, c.dot.y, 0); mine.flat.push(`<g transform="translate(${f1(P.X)},${f1(P.Y)})">${dotSvg()}</g>`); }
    if (c.cloud) mine.ents.push({ d: c.cloud.x + c.cloud.y + 30, k: 1.5, html: timed(cloudSvg(isoP(c.cloud.x, c.cloud.y, 0))) });
    if (c.tray && c.dig) { const [fx, fy] = FRONT[c.facing], P = isoP(x - fx * 0.55 * K, y - fy * 0.55 * K, 0.3 * K), Q = isoP(-fx, -fy, 0); mine.ents.push({ d, k: k + 0.02, html: timed(litterBits(P, Q.X, Q.Y)) }); }
    if (c.do === 'sunbeam') mine.ents.push({ d, k: k + 0.02, html: timed(motesSvg(isoP(x, y, z + K * 0.6))) });
  }
  if (c.vacLoop) { // the robot vacuum on its rounds, the cat watching
    if (moving) walkerOut(c, c.vacWalker, 'vac', out, now, clock, 'cat-vacwalk', '', 'v');
    else { const p = c.vacLoop.start; mine.ents.push({ d: p.x + p.y, k: 0.75, html: vacSvg(p.x, p.y) }); }
  }
  if (go) { // on its way over: the walker, and all that is here held back until it arrives
    walkerOut(c, c.walker, 'cat', out, now, vars, `cat${pet ? ' pet' : ''} do-walk`, data);
    const left = Math.round(c.walker.arrive - now);
    if (left > 0) { const hold = s => `<g class="cat-hold" style="animation-duration:${left}ms">${s}</g>`; mine.flat = mine.flat.map(hold); for (const e of mine.ents) e.html = hold(e.html); }
  }
  out.flat.push(...mine.flat); out.ents.push(...mine.ents);
}
// Which of a walker's frames shows at p (walkerAt): its pose and way round there; at a gallop the two halves of a stride in turn
const catFrameOf = (kind, p) => kind !== 'cat' ? `${kind}-s` : p.s.hop ? `run-${p.s.f}` : p.s.gallop ? `${Math.floor(p.dist / (CAT_STRIDE * 1.4)) % 2 ? 'run2' : 'run'}-${p.s.f}` : `${p.s.pose}-${p.s.f}`;
// A walker onto the drawing: the cat (kind cat; or the robot vacuum on its own, vac; or the laser's red dot, dot), drawn in each pose
// and way round its way takes it (frames, all but one hidden), with its shadow, for catRun to move from the clock. It sorts among
// the things by slots: empty markers left along its way at the depth of each spot there, catRun moving it to just after the one it
// is nearest. The dot goes flat on the floor, under everything that stands on it.
function walkerOut(c, w, kind, out, now, vars, cls, data, sfx = '') {
  const { cat } = c, K = SCALE * 1.2 * cat.size, key = `${cat.i}${sfx}`, p = walkerAt(w, now), frames = new Map(), gal = w.segs.some(s => s.gallop);
  const add = (pose, f) => frames.set(`${pose}-${f}`, [pose, f]);
  for (const s of w.segs) { if (kind !== 'cat') { add(kind, 's'); break; } if (s.hop) add('run', s.f); else if (s.gallop) { add('run', s.f); add('run2', s.f); } else add(s.pose, s.f); }
  const cur = p ? catFrameOf(kind, p) : '';
  const body = (pose, f) => kind === 'dot' ? dotSvg() : kind === 'vac' ? vacSvg(0, 0)
    : pose === 'ride' ? `<g transform="translate(0,${RIDE_H})">${vacSvg(0, 0)}</g>${catSvg(cat, 'loaf', f, 0, 0, false, 0)}`
    : catSvg(cat, pose === 'walk' ? 'stand' : pose, f, 0, 0, false, 0, { hold: c.hold }) + (gal && (pose === 'run' || pose === 'run2') ? speedLines(0, 0, 0, f, K) : '');
  let fr = '';
  for (const [name, [pose, f]] of frames) { const [fx, fy] = FRONT[f]; fr += `<g data-f="${name}" class="f-${pose}" style="--kx:${f1((fx - fy) * 0.866)};--ky:${f1((fx + fy) * 0.5)}"${name === cur ? '' : ' display="none"'}>${body(pose, f)}</g>`; }
  const P = p ? isoP(p.x, p.y, p.z) : { X: 0, Y: 0 }, Q = p ? isoP(p.x, p.y, 0) : P;
  const say = kind === 'cat' && c.say ? `<g class="w-say" display="none">${sayBubble(isoP(0, 0, K * (c.loop && c.loop.wait === 'arch' ? 2.05 : 1.85)), c.say)}</g>` : ''; // (higher over an arched back)
  const shade = kind === 'cat' ? `<g class="w-shade" transform="translate(${f1(Q.X)},${f1(Q.Y)})"><polygon class="cat-shadow" points="${isoPts(Array.from({ length: 12 }, (_, i) => isoP(SCALE * cat.size * Math.cos(i * Math.PI / 6), SCALE * cat.size * Math.sin(i * Math.PI / 6), 0)))}"/></g>` : '';
  const el = `<g class="${cls} walker" data-walk="${key}"${data} style="${vars}"${p ? '' : ' display="none"'}>${shade}<g class="w-body" transform="translate(${f1(P.X)},${f1(P.Y)})">${fr}${say}</g></g>`;
  const wk = { key, w, kind, say: !!say, K, slots: [], cur, j: 0 }; out.walks.push(wk);
  if (kind === 'dot') { out.flat.push(el); return; }
  // slots: every few units along the way; at each end of a jump, the depth of what it jumps off or onto
  const slots = wk.slots, put = (x, y, z, d, k) => { if (!slots.some(q => Math.abs(q.x - x) + Math.abs(q.y - y) < 5 && Math.abs(q.z - z) < 3)) slots.push({ j: slots.length, x, y, z, d, k }); };
  const step = Math.max(9, w.segs.reduce((n, s) => n + (s.hop ? 0 : s.len), 0) / 70);
  for (const s of w.segs) {
    if (s.hop) { put(...s.a, s.da, s.ka); put(...s.b, s.db, s.kb); continue; }
    const n = Math.max(1, Math.ceil(s.len / step)); for (let i = 0; i <= n; i++) { const f = i / n, x = s.a[0] + (s.b[0] - s.a[0]) * f, y = s.a[1] + (s.b[1] - s.a[1]) * f; put(x, y, s.a[2], x + y, 0.8); }
  }
  if (p) wk.j = catSlot(slots, p);
  for (const s of slots) out.ents.push({ d: s.d, k: s.k, box: s.z > 6 ? undefined : [s.x - 3, s.y - 3, s.x + 3, s.y + 3], html: `<g data-slot="${key}:${s.j}"></g>${s.j === wk.j ? el : ''}`,
    peek: kind === 'cat' ? { box: [s.x - 3, s.y - 3, s.x + 3, s.y + 3], eye: [isoP(s.x, s.y, s.z + K * 0.9), isoP(s.x, s.y, s.z + K * 0.4)] } : null });
}
const catSlot = (slots, p) => { let j = 0, b = Infinity; for (const s of slots) { const e = (s.x - p.x) ** 2 + (s.y - p.y) ** 2 + (s.z - p.z) ** 2; if (e < b) { b = e; j = s.j; } } return j; };
// The cats on the floor being drawn (rooms: its indoor rooms), with their bowls; a cat on another floor just now is not drawn
let catShown = ''; // what the cats were doing when a page last showed them (catTick)
function catsOn(rooms) {
  const out = { flat: [], ents: [], walks: [] }, floor = rooms[0] && rooms[0].floor; if (!floor) return out;
  const now = Date.now(), moving = !catStill(), life = catLife(now, moving), st = life.house.station; catShown = life.sig;
  if (st && st.floor === floor) { out.flat.push(`<g transform="${CAT_PLANE}"><rect class="cat-mat" x="${f1(st.x0)}" y="${f1(st.y0)}" width="${f1(st.x1 - st.x0)}" height="${f1(st.y1 - st.y0)}" rx="5"/></g>`); for (const b of st.bowls) out.ents.push({ d: b.x + b.y, k: 0.6, html: bowlSvg(b.x, b.y, b.water) }); }
  for (const c of life.cats) if (c.floor === floor) catDraw(c, out, now, moving);
  return out;
}
// The minute clock, run too when the tab comes back into view (and never while something is being dragged). Once the date has
// turned, whatever page is up is drawn again, so its "today", due labels, overdue groups and nav badges move on a day. A page with
// cats on it keeps up with them: it is drawn again if any cat has started doing something else since it was drawn (and the layout
// is not being edited), or every 5 minutes as the sun and moon move
function catTick() {
  if (document.hidden || !state.user || !state.ready || !state.route || mapState.drag) return;
  if (today() !== drawnDay) { render(); return; } // past midnight: every 'today', 'in 1d', overdue group and badge moves on a day, whatever the page
  const { view, id } = state.route, a = view === 'assets' && id ? store.assets[id] : null;
  const shows = view === 'map' ? mapState.view === 'iso' && mapState.mode !== 'edit' : view === 'home' ? !!$('#home-svg') : !!(a && isPet(a) && COATS[a.coat]);
  if (shows && (catSig(catScene()) !== catShown || (Date.now() - sunDrawn > 5 * 60000 && document.querySelector('svg .sky')))) render();
}
(function catClock() { setTimeout(() => { catTick(); catClock(); }, 60000 - Date.now() % 60000 + 40); })(); // just after each minute turns, when what they do changes
document.addEventListener('visibilitychange', catTick);
// ---- the walkers, kept going: each frame, every walker on the page is put where the clock says it is along its way, in the frame
// for its pose and way round there, its legs set going at a walk (--sa: how far the one pair swings forward, the other back; --la
// and --lb: how high each pair lifts) and its tail swinging (--tr), and after the slot it is nearest; a wall that would hide it
// there goes see-through, and a shut door it is going through stands open.
const catWalks = new Map(); // the walkers each drawing (by its svg's id) was drawn with
function catRun() {
  const live = [], doors = [], walls = [];
  for (const [id, walks] of catWalks) {
    const svg = document.getElementById(id); if (!svg) { catWalks.delete(id); continue; }
    const byDoor = new Map(); svg.querySelectorAll('.door[data-door]').forEach(e => byDoor.set(e.dataset.door, [...(byDoor.get(e.dataset.door) || []), e]));
    for (const [k, els] of byDoor) doors.push({ id: `${id} ${k}`, els, open: false });
    svg.querySelectorAll('.wall[data-w]').forEach(e => walls.push({ id: `${id} ${e.dataset.w}`, els: [e], open: false }));
    for (const wk of walks) {
      const el = svg.querySelector(`[data-walk="${wk.key}"]`); if (!el) continue;
      live.push({ ...wk, svg: id, el, body: el.querySelector('.w-body'), shade: el.querySelector('.w-shade'), sayEl: el.querySelector('.w-say'), sayOn: false,
        frames: new Map([...el.querySelectorAll('[data-f]')].map(f => [f.dataset.f, f])), slotEls: wk.slots.map(s => svg.querySelector(`[data-slot="${wk.key}:${s.j}"]`)), shown: !el.hasAttribute('display'), legs: '' });
    }
  }
  catRun.live = live; catRun.doors = doors; catRun.walls = walls;
  catView.disconnect(); catRun.off = false; for (const id of catWalks.keys()) catView.observe(document.getElementById(id)); // the new drawing watched, the old one let go; on screen until it says not
  if (live.length && !catRun.raf) catRun.raf = requestAnimationFrame(catFrame);
}
// A drawing scrolled off the screen (Home scrolled down to its lists, the Map's list on a phone) is not kept going: its walkers stop
// and its cats' motions are not moved on until it is back. Where they are comes from the clock, so they pick up where they'd be.
const catView = new IntersectionObserver(es => {
  for (const e of es) e.target.catOff = !e.isIntersecting;
  catRun.off = ![...catWalks.keys()].some(id => { const s = document.getElementById(id); return s && !s.catOff; });
  if (!catRun.off && (catRun.live || []).length && !catRun.raf) catRun.raf = requestAnimationFrame(catFrame);
}, { rootMargin: '100px' });
// A walker is put where it is at most about sixty times a second (a faster screen would only draw it more often), and thirty on a
// phone or tablet, where each drawing of the map costs more and the battery runs down: where it is comes from the clock, not from
// how many frames there have been, so it goes at the same pace either way.
const CAT_GAP = matchMedia('(pointer: coarse)').matches ? 28 : 12;
function catFrame(now) {
  if (catRun.off) { catRun.raf = 0; return; } // off the screen: catView starts it again
  if (now - (catRun.at || 0) < CAT_GAP) { catRun.raf = requestAnimationFrame(catFrame); return; }
  catRun.raf = 0; catRun.at = now; const T = Date.now(), ajar = new Set(), see = new Set(); let more = false;
  for (const r of catRun.live) if (r.el.isConnected && catStep(r, T, ajar)) { more = true; for (const w of r.see || []) see.add(w); }
  const flip = (list, on, cls) => { for (const x of list) { const v = on.has(x.id); if (v !== x.open) { x.open = v; for (const e of x.els) e.classList.toggle(cls, v); } } };
  flip(catRun.doors, ajar, 'ajar'); flip(catRun.walls, see, 'see-cat');
  if (catBeat.all.size && now - (catBeat.at || 0) > CAT_BEAT - 10) catBeatStep();
  if (more) catRun.raf = requestAnimationFrame(catFrame);
}
function catStep(r, T, ajar) {
  const p = walkerAt(r.w, T);
  if (!p) { if (r.shown) { r.el.setAttribute('display', 'none'); r.shown = false; } return T < r.w.t0; } // not set out yet, or there
  if (!r.shown) { r.el.removeAttribute('display'); r.shown = true; }
  const walk = r.kind === 'cat' && !p.s.rest && !p.s.hop && !p.s.gallop, ph = p.dist / CAT_STRIDE * 2 * Math.PI;
  const P = isoP(p.x, p.y, p.z), bob = walk ? Math.abs(Math.sin(ph)) * 0.45 : 0, tr = `translate(${f1(P.X)},${f1(P.Y - bob)})`;
  if (tr !== r.tr) { r.tr = tr; r.body.setAttribute('transform', tr); if (r.shade) { const Q = isoP(p.x, p.y, 0); r.shade.setAttribute('transform', `translate(${f1(Q.X)},${f1(Q.Y)})`); } }
  const name = catFrameOf(r.kind, p);
  if (name !== r.cur) { const a = r.frames.get(r.cur), b = r.frames.get(name); if (a) a.setAttribute('display', 'none'); if (b) b.removeAttribute('display'); r.cur = name; }
  const f = r.frames.get(name), tail = f && (f.tail ||= [...f.querySelectorAll('.a-tail, .a-tip')]);
  if (tail && tail.length) { // swinging once to each side every two steps at a walk, quick and small at a run, slow at rest
    const tr = f1(walk ? 7 * Math.sin(ph / 2) : p.s.rest ? 7 * Math.sin(T / 3400 * Math.PI) : 4 * Math.sin(ph));
    if (tr !== r.tail || name !== r.tailOn) { r.tail = tr; r.tailOn = name; for (const e of tail) e.style.setProperty('--tr', tr + 'deg'); }
  }
  if (r.kind === 'cat') {
    const sa = walk ? Math.sin(ph) * 0.13 * r.K : 0, la = walk ? Math.max(0, Math.cos(ph)) * 0.09 * r.K : 0, lb = walk ? Math.max(0, -Math.cos(ph)) * 0.09 * r.K : 0, legs = `${f1(sa)} ${f1(la)} ${f1(lb)}`;
    if (legs !== r.legs || name !== r.legsOn) { // set on the legs themselves: set on the walker, every piece of it would be restyled
      r.legs = legs; r.legsOn = name;
      if (f) for (const e of f.legs ||= f.querySelectorAll('.a-leg-a, .a-leg-b')) { e.style.setProperty('--sa', f1(sa)); e.style.setProperty('--la', f1(la)); e.style.setProperty('--lb', f1(lb)); }
    }
    if (r.sayEl) { const on = !!p.s.rest && p.s.d < 5 && p.f > 0.15 && p.f < 0.85; if (on !== r.sayOn) { r.sayOn = on; if (on) r.sayEl.removeAttribute('display'); else r.sayEl.setAttribute('display', 'none'); } }
  }
  if (r.slots.length) { const j = catSlot(r.slots, p), s = r.slotEls[j]; if ((j !== r.j || !r.see) && s) { if (j !== r.j) { r.j = j; s.after(r.el); } r.see = (s.dataset.see || '').split(' ').filter(Boolean).map(w => `${r.svg} ${w}`); } }
  for (const dr of r.w.doors) if (Math.abs(T - (r.w.t0 + dr.t * 1000)) < 1100) ajar.add(`${r.svg} ${dr.id}`);
  return true;
}
// ---- the cats' own motions (their CSS keyframes: breathing, blinks, a tail, a bubble) are moved on together a dozen times a second,
// not every frame: each one, once it starts, is paused, and then all are set on to where the clock has them in one go, so the map is
// drawn again for them a dozen times a second (once for them all) rather than sixty; while a walker is going, on one of its frames.
// A walker runs none (catStep moves all of it). All that is read comes first and all that is set after: a read after a set would
// have the browser work out every style again each time.
const CAT_BEAT = 1000 / 12;
const catBeat = { all: new Set(), timer: 0 };
document.addEventListener('animationstart', e => {
  if (!e.animationName.startsWith('cat-') || e.target.closest('[data-walk]')) return;
  for (const a of e.target.getAnimations()) if (a.animationName && a.animationName.startsWith('cat-')) catBeat.all.add(a);
  if (!catBeat.timer) catBeat.timer = setTimeout(catBeatOn, CAT_BEAT);
});
function catBeatOn() { // while a walker is going, its frames carry the beat, so that one drawing does for both
  catBeat.timer = 0; if (!catBeat.all.size) return;
  if (!document.hidden && !catRun.raf) catBeatStep(catRun.off);
  catBeat.timer = setTimeout(catBeatOn, document.hidden ? 1000 : CAT_BEAT);
}
function catBeatStep(still) { // still: the drawing is off the screen, so what has just started is paused (a redraw starts them all) but nothing is moved on
  const tl = document.timeline.currentTime, fresh = []; catBeat.at = performance.now();
  for (const a of catBeat.all) {
    if (still && a.off != null) { const el = a.effect && a.effect.target; if (!el || !el.isConnected) catBeat.all.delete(a); continue; } // already paused: left be (its playState would have every style worked out)
    const st = a.playState, el = a.effect && a.effect.target;
    if (st === 'idle' || !el || !el.isConnected) catBeat.all.delete(a); // gone with its drawing
    else if (st === 'running') { a.off = a.currentTime - tl; fresh.push(a); } // where it is against the page's clock, kept from now on
  }
  for (const a of fresh) a.pause();
  if (!still) for (const a of catBeat.all) if (a.off != null) a.currentTime = tl + a.off;
}
// Every component is modelled in its own frame (u across, v along, the front at +v) as a list of faces, then turned to face shape.facing
// and projected; only faces that look toward the camera are drawn, in the order listed, shaded by which way they look.
const faceBox = (faces, a0, b0, a1, b1, zA, zB, cls) => faces.push({ cls, n: [0, 0, 1], pts: [[a0, b0, zB], [a1, b0, zB], [a1, b1, zB], [a0, b1, zB]] }, { cls, n: [1, 0, 0], pts: [[a1, b0, zA], [a1, b1, zA], [a1, b1, zB], [a1, b0, zB]] }, { cls, n: [-1, 0, 0], pts: [[a0, b0, zA], [a0, b1, zA], [a0, b1, zB], [a0, b0, zB]] }, { cls, n: [0, 1, 0], pts: [[a0, b1, zA], [a1, b1, zA], [a1, b1, zB], [a0, b1, zB]] }, { cls, n: [0, -1, 0], pts: [[a0, b0, zA], [a1, b0, zA], [a1, b0, zB], [a0, b0, zB]] });
// a circle: flat on top (plane 'z'), or standing on the front face ('v') or a side face ('u')
const faceRing = (faces, cu, cv, r, z, cls, plane = 'z', side = 1) => { const pts = []; for (let i = 0; i < 16; i++) { const t = i / 16 * Math.PI * 2, c = Math.cos(t), s = Math.sin(t); pts.push(plane === 'z' ? [cu + r * c, cv + r * s, z] : plane === 'v' ? [cu + r * c, cv, z + r * s] : [cu, cv + r * c, z + r * s]); } faces.push({ cls, n: plane === 'z' ? [0, 0, 1] : plane === 'v' ? [0, side, 0] : [side, 0, 0], pts }); };
// a flat face through pts whose outward side is the one away from c (the middle of the solid it belongs to)
const faceAt = (faces, cls, pts, c) => { const [p, q, r] = pts, e = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], g = [r[0] - p[0], r[1] - p[1], r[2] - p[2]]; let n = [e[1] * g[2] - e[2] * g[1], e[2] * g[0] - e[0] * g[2], e[0] * g[1] - e[1] * g[0]]; const l = Math.hypot(...n) || 1; n = n.map(x => x / l); if (n[0] * (p[0] - c[0]) + n[1] * (p[1] - c[1]) + n[2] * (p[2] - c[2]) < 0) n = n.map(x => -x); faces.push({ cls, n, pts }); };
// the part of a four-cornered face from s0 to s1 along its base and t0 to t1 up it: a window in a door, a lamp on a bumper
const facePane = ([A, B, C, D], s0, s1, t0, t1) => { const at = (s, t) => [0, 1, 2].map(i => (A[i] + (B[i] - A[i]) * s) * (1 - t) + (D[i] + (C[i] - D[i]) * s) * t); return [at(s0, t0), at(s1, t0), at(s1, t1), at(s0, t1)]; };
// A car to scale, in its paint (CSS reads --paint off the marker). Bottom up, so what stands higher is drawn over what it stands on:
// the lower body, its bonnet sloping to the nose; wheels in their arches; lamps and a grille; then the glasshouse, set in from the
// sides with raked glass between the pillars. A sedan has a long rear window over a boot. tall is a hatchback crossover: more
// clearance on bigger wheels, an upright tailgate, roof rails, and black cladding along the sills, the arches and the bumpers.
function carFaces(w, d, h, tall) {
  const faces = [], u1 = w / 2, u0 = -u1, v1 = d / 2, v0 = -v1;
  const clear = ft(tall ? 0.75 : 0.5), belt = ft(tall ? 3.3 : 3.05), nose = ft(tall ? 2.8 : 2.45), roof = tall ? h - ft(0.24) : h, wr = ft(tall ? 1.16 : 1.08);
  const cowl = v1 - d * (tall ? 0.29 : 0.27), mid = [0, 0, (clear + belt) / 2];
  // lower body: its side outline (v along, z up), carried across the width
  const prof = [[v0, clear], [v0, belt - ft(0.2)], [v0 + d * 0.025, belt], [cowl, belt], [v1 - d * 0.045, nose], [v1, nose - ft(0.35)], [v1, clear]];
  for (const u of [u0, u1]) faces.push({ cls: 'body', n: [Math.sign(u), 0, 0], pts: prof.map(([v, z]) => [u, v, z]) });
  for (let i = 0; i < prof.length - 1; i++) { const [va, za] = prof[i], [vb, zb] = prof[i + 1]; faceAt(faces, 'body', [[u0, va, za], [u1, va, za], [u1, vb, zb], [u0, vb, zb]], mid); }
  const fz = nose - ft(0.35), rz = belt - ft(0.2); // how high the upright front and back stand
  if (tall) { const sill = clear + ft(0.5), bump = clear + ft(0.7);
    for (const k of [-1, 1]) faces.push({ cls: 'trim', n: [k, 0, 0], pts: [[k * (u1 + 0.4), v0, clear], [k * (u1 + 0.4), v1, clear], [k * (u1 + 0.4), v1, sill], [k * (u1 + 0.4), v0, sill]] });
    faces.push({ cls: 'trim', n: [0, 1, 0], pts: [[u0, v1 + 0.4, clear], [u1, v1 + 0.4, clear], [u1, v1 + 0.4, bump], [u0, v1 + 0.4, bump]] }, { cls: 'trim', n: [0, -1, 0], pts: [[u0, v0 - 0.4, clear], [u1, v0 - 0.4, clear], [u1, v0 - 0.4, bump], [u0, v0 - 0.4, bump]] }); }
  // wheels: the arch (a crossover's is clad, a sedan's just the dark of the well), the tyre, the alloy
  for (const k of [-1, 1]) for (const vv of [v0 + d * (tall ? 0.21 : 0.225), v1 - d * 0.2]) {
    const ra = wr * (tall ? 1.24 : 1.12), arch = [[k * (u1 + 0.6), vv + ra, clear]]; for (let i = 0; i <= 10; i++) { const t = i / 10 * Math.PI; arch.push([k * (u1 + 0.6), vv + ra * Math.cos(t), wr + ra * Math.sin(t)]); } arch.push([k * (u1 + 0.6), vv - ra, clear]);
    faces.push({ cls: tall ? 'trim' : 'well', n: [k, 0, 0], pts: arch }); faceRing(faces, k * (u1 + 1), vv, wr, wr, 'wheel', 'u', k); faceRing(faces, k * (u1 + 1.3), vv, wr * 0.58, wr, 'rim', 'u', k); }
  // lamps wrap the corners; the grille sits between the headlamps
  const front = [[u0, v1 + 0.7, clear], [u1, v1 + 0.7, clear], [u1, v1 + 0.7, fz], [u0, v1 + 0.7, fz]], back = [[u1, v0 - 0.7, clear], [u0, v0 - 0.7, clear], [u0, v0 - 0.7, rz], [u1, v0 - 0.7, rz]];
  faces.push({ cls: 'grille', n: [0, 1, 0], pts: facePane(front, 0.3, 0.7, tall ? 0.52 : 0.42, 0.9) });
  for (const [s0, s1] of [[0.03, 0.27], [0.73, 0.97]]) faces.push({ cls: 'lamp', n: [0, 1, 0], pts: facePane(front, s0, s1, 0.66, 0.94) }, { cls: 'tail', n: [0, -1, 0], pts: facePane(back, s0 < 0.5 ? 0.02 : 0.68, s0 < 0.5 ? 0.32 : 0.98, tall ? 0.66 : 0.7, tall ? 0.93 : 0.9) });
  for (const k of [-1, 1]) { const su = k * (u1 + 0.7), z = t => clear + (fz - clear) * t, zr = t => clear + (rz - clear) * t;
    faces.push({ cls: 'lamp', n: [k, 0, 0], pts: [[su, v1 - d * 0.045, z(0.7)], [su, v1, z(0.66)], [su, v1, z(0.94)], [su, v1 - d * 0.045, z(1.02)]] }, { cls: 'tail', n: [k, 0, 0], pts: [[su, v0, zr(tall ? 0.66 : 0.7)], [su, v0 + d * 0.04, zr(tall ? 0.72 : 0.74)], [su, v0 + d * 0.04, zr(tall ? 0.9 : 0.88)], [su, v0, zr(tall ? 0.93 : 0.9)]] }); }
  // glasshouse: wider at the belt than at the roof, the screen and the back glass raked
  const ib = w * 0.035, it = w * 0.13, g0 = v0 + d * (tall ? 0.015 : 0.115), t0 = v0 + d * (tall ? 0.095 : 0.315), t1 = v1 - d * (tall ? 0.45 : 0.42), top = [0, 0, (belt + roof) / 2];
  const B = (u, v) => [u, v, belt], R = (u, v) => [u, v, roof], bu = u1 - ib, tu = u1 - it;
  const screen = [B(-bu, cowl), B(bu, cowl), R(tu, t1), R(-tu, t1)], rear = [B(bu, g0), B(-bu, g0), R(-tu, t0), R(tu, t0)];
  faceAt(faces, 'body', screen, top); faceAt(faces, 'glass', facePane(screen, 0.07, 0.93, 0.1, 0.92), top);
  faceAt(faces, 'body', rear, top); faceAt(faces, 'glass', facePane(rear, 0.08, 0.92, tall ? 0.3 : 0.1, 0.9), top);
  for (const k of [-1, 1]) { const side = [B(k * bu, g0), B(k * bu, cowl), R(k * tu, t1), R(k * tu, t0)]; faceAt(faces, 'body', side, top);
    for (const [s0, s1] of tall ? [[0.07, 0.26], [0.3, 0.6], [0.64, 0.95]] : [[0.12, 0.5], [0.54, 0.94]]) faceAt(faces, 'glass', facePane(side, s0, s1, 0.12, 0.86), top); }
  faces.push({ cls: 'body', n: [0, 0, 1], pts: [R(-tu, t0), R(tu, t0), R(tu, t1), R(-tu, t1)] });
  if (tall) for (const k of [-1, 1]) { const ru = k * (tu - w * 0.035); faceBox(faces, ru - w * 0.02, t0 + d * 0.05, ru + w * 0.02, t1 - d * 0.04, roof, h, 'trim'); }
  return faces;
}
// A thing's own frame turned to face on the plan (renderFaces), and its width and depth in that frame
const UV_TURN = { s: (u, v) => [u, v], n: (u, v) => [-u, -v], e: (u, v) => [v, -u], w: (u, v) => [-v, u] };
const modelWD = sh => sh.facing === 'e' || sh.facing === 'w' ? [sh.d, sh.w] : [sh.w, sh.d];
// A bed, a sofa and an L-shaped sectional, as boxes in the model's own frame (front at +v), each with what it is (its colour) and,
// where a cat could settle on it, which kind of top it is: the cats read the same boxes for where to sit and what stands between
// them and the eye (perchOf). A sectional's return is on the right as you face it, on the left when its name or type says left (LAF).
function furnBoxes(shape) {
  const [W, D] = modelWD(shape), H = shape.h, u0 = -W / 2, u1 = W / 2, v0 = -D / 2, v1 = D / 2, B = [];
  const bx = (a0, b0, a1, b1, z0, z1, cls, perch = null) => B.push({ u0: a0, v0: b0, u1: a1, v1: b1, z0, z1, cls, perch });
  if (shape.kind === 'bed') { // headboard and frame, the covers, a blanket folded over the foot, two pillows
    const hb = ft(0.25), base = ft(1), top = ft(1.85), fold = Math.round(D * 0.2), pt = top + ft(0.4);
    bx(u0, v0, u1, v0 + hb, 0, H, 'frame'); bx(u0, v0 + hb, u1, v1, 0, base, 'frame');
    bx(u0 + 1, v0 + hb + 1, u1 - 1, v1 - fold, base, top, 'duvet', 'bed'); bx(u0 + 0.5, v1 - fold, u1 - 0.5, v1 - 0.5, base, top + 1, 'throw', 'bed');
    bx(u0 + ft(0.25), v0 + hb + ft(0.25), -ft(0.08), v0 + hb + ft(1.45), top, pt, 'pillow', 'pillow'); bx(ft(0.08), v0 + hb + ft(0.25), u1 - ft(0.25), v0 + hb + ft(1.45), top, pt, 'pillow', 'pillow');
    return B;
  }
  const bt = ft(0.8), aw = ft(0.6), base = ft(1.05), seat = ft(1.55), arm = ft(2.15), sd = Math.min(D, ft(3.1)), gap = 0.6;
  const cushions = (a0, b0, a1, b1, alongU) => { const len = alongU ? a1 - a0 : b1 - b0, n = Math.max(1, Math.round(len / ft(2.6))); for (let i = 0; i < n; i++) if (alongU) bx(a0 + len * i / n + gap, b0 + gap, a0 + len * (i + 1) / n - gap, b1, base, seat, 'cushion', 'seat'); else bx(a0 + gap, b0 + len * i / n + gap, a1 - gap, b0 + len * (i + 1) / n - gap, base, seat, 'cushion', 'seat'); };
  if (shape.kind === 'sectional') { // the back round two sides, an arm at each open end, the seat in cushions; built with the return on the right (+u), then turned over
    const rw = Math.min(ft(3.2), W / 2);
    bx(u0, v0, u1, v0 + bt, 0, H, 'fabric', 'back'); bx(u1 - bt, v0 + bt, u1, v1, 0, H, 'fabric', 'back');
    bx(u0, v0 + bt, u0 + aw, v0 + sd, 0, arm, 'fabric', 'arm'); bx(u1 - rw, v1 - aw, u1 - bt, v1, 0, arm, 'fabric', 'arm');
    bx(u0 + aw, v0 + bt, u1 - bt, v0 + sd, 0, base, 'fabric'); bx(u1 - rw, v0 + sd, u1 - bt, v1 - aw, 0, base, 'fabric');
    cushions(u0 + aw, v0 + bt, u1 - rw, v0 + sd, true); cushions(u1 - rw, v0 + bt, u1 - bt, v0 + sd, true); cushions(u1 - rw, v0 + sd, u1 - bt, v1 - aw, false);
    if (shape.left) for (const b of B) [b.u0, b.u1] = [-b.u1, -b.u0];
    return B;
  }
  bx(u0, v0, u1, v0 + bt, 0, H, 'fabric', 'back'); bx(u0, v0 + bt, u0 + aw, v1, 0, arm, 'fabric', 'arm'); bx(u1 - aw, v0 + bt, u1, v1, 0, arm, 'fabric', 'arm');
  bx(u0 + aw, v0 + bt, u1 - aw, v1, 0, base, 'fabric'); cushions(u0 + aw, v0 + bt, u1 - aw, v1, true);
  return B;
}
// Boxes back to front as the eye sees them once turned to face: one goes first when it lies wholly on the far side of the other along
// x, y or z (the eye looks from +x, +y and above); a tangle falls back to their middles
function isoOrder(boxes, facing) {
  const t = UV_TURN[facing] || UV_TURN.s, out = [];
  const W = boxes.map(b => { const [ax, ay] = t(b.u0, b.v0), [bx, by] = t(b.u1, b.v1); return { b, x0: Math.min(ax, bx), x1: Math.max(ax, bx), y0: Math.min(ay, by), y1: Math.max(ay, by), z0: b.z0, z1: b.z1 }; });
  const behind = (A, B) => A.x1 <= B.x0 + 0.01 || A.y1 <= B.y0 + 0.01 || A.z1 <= B.z0 + 0.01, before = (A, B) => behind(A, B) && !behind(B, A), mid = A => A.x0 + A.x1 + A.y0 + A.y1;
  while (W.length) { let i = W.findIndex(A => !W.some(B => B !== A && before(B, A))); if (i < 0) i = W.reduce((m, A, j) => mid(A) < mid(W[m]) ? j : m, 0); out.push(W.splice(i, 1)[0].b); }
  return out;
}
// A TV's screen in its own frame: the front face's v and how high the screen runs. One hung on a wall (shape.mount) is thin and flush
// with it, up off the floor with its foot just over where the inside walls are cut; one on its stand is deeper and stands low.
const TV_UP = ISO_L + 3;
const tvScreen = s => { const d = s.facing === 'e' || s.facing === 'w' ? s.w : s.d; return s.mount ? { v: -d / 2 + d * 0.45, z0: TV_UP, z1: TV_UP + s.h - ft(0.25) } : { v: -d / 2 + d * 0.7, z0: ft(0.25), z1: s.h }; };
// Appliances and furniture: the front (controls, door, screen) is at +v.
function objectFaces(shape, hasTv) {
  const { kind, h } = shape; const across = shape.facing === 'e' || shape.facing === 'w'; const w = across ? shape.d : shape.w, d = across ? shape.w : shape.d;
  const u0 = -w / 2, u1 = w / 2, v0 = -d / 2, v1 = d / 2; const faces = [];
  if (kind === 'car') return carFaces(w, d, h, shape.tall);
  if (kind === 'bed' || kind === 'couch' || kind === 'sectional') { for (const b of isoOrder(furnBoxes(shape), shape.facing)) faceBox(faces, b.u0, b.v0, b.u1, b.v1, b.z0, b.z1, b.cls); return faces; }
  if (kind === 'washer' || kind === 'dryer') { faceBox(faces, u0, v0, u1, v1, 0, h, 'appliance'); faceBox(faces, u0, v0, u1, v0 + d * 0.2, h, h + ft(0.3), 'strip'); faceRing(faces, 0, v1 + 0.5, w * (kind === 'washer' ? 0.3 : 0.26), h * 0.45, 'port', 'v'); }
  else if (kind === 'fridge') { faceBox(faces, u0, v0, u1, v1, 0, h, 'appliance'); faces.push({ cls: 'seam', n: [0, 1, 0], pts: [[u0, v1 + 0.5, h * 0.64 - 0.4], [u1, v1 + 0.5, h * 0.64 - 0.4], [u1, v1 + 0.5, h * 0.64 + 0.4], [u0, v1 + 0.5, h * 0.64 + 0.4]] }); }
  else if (kind === 'shelf') { faceBox(faces, u0, v0, u1, v1, 0, h, 'cabinet'); for (const k of [0.2, 0.4, 0.6, 0.8]) faces.push({ cls: 'seam', n: [0, 1, 0], pts: [[u0, v1 + 0.5, h * k - 0.4], [u1, v1 + 0.5, h * k - 0.4], [u1, v1 + 0.5, h * k + 0.4], [u0, v1 + 0.5, h * k + 0.4]] }); }
  else if (kind === 'range') { faceBox(faces, u0, v0, u1, v1, 0, h, 'appliance'); for (const [du, dv] of [[-0.22, -0.22], [0.22, -0.22], [-0.22, 0.22], [0.22, 0.22]]) faceRing(faces, du * w, dv * d, w * 0.13, h + 0.5, 'burner'); }
  else if (kind === 'fan') { faceBox(faces, u0, v0, u1, v1, 0, h, 'appliance'); faceRing(faces, 0, 0, w * 0.36, h + 0.5, 'burner'); }
  else if (kind === 'ceilfan') { // seen through the ceiling, so its blades face up
    const r = w / 2;
    if (shape.grille) { faceBox(faces, u0, v0, u1, v1, 0, h, 'appliance'); faceRing(faces, 0, 0, r * 0.84, h + 0.1, 'burner'); }
    for (const b of fanBlades(r * 0.2, r * (shape.grille ? 0.78 : 0.96), shape.grille ? 0.5 : 0.1)) faces.push({ cls: 'blade', n: [0, 0, 1], pts: b.map(([u, v]) => [u, v, h + 0.2]) });
    faceRing(faces, 0, 0, r * 0.2, h + 0.4, 'hub');
  }
  else if (kind === 'tv') {
    const sc = tvScreen(shape), m = shape.mount;
    if (!m) faceBox(faces, -w * 0.18, v0, w * 0.18, v1, 0, ft(0.25), 'strip'); // its stand
    else if (m.h < sc.z1 + 4) faceBox(faces, u0 - 4, v0 - m.t, u1 + 4, v0, m.h, sc.z1 + 4, 'panel'); // the wall it hangs on, where the drawing cuts that wall lower than the TV
    faceBox(faces, u0, v0, u1, sc.v, sc.z0, sc.z1, 'screen');
  }
  else if (kind === 'console') {
    faceBox(faces, u0, v0, u1, v1, 0, h, 'cabinet');
    for (const du of [-w / 6, w / 6]) faces.push({ cls: 'seam', n: [0, 1, 0], pts: [[du - 0.4, v1 + 0.5, ft(0.2)], [du + 0.4, v1 + 0.5, ft(0.2)], [du + 0.4, v1 + 0.5, h - ft(0.2)], [du - 0.4, v1 + 0.5, h - ft(0.2)]] });
    if (hasTv) { const tw = Math.min(w * 0.9, ft(4.8)), th = ft(2.9); faceBox(faces, -tw * 0.18, -ft(0.45), tw * 0.18, ft(0.45), h, h + ft(0.25), 'strip'); faceBox(faces, -tw / 2, -ft(0.45), tw / 2, ft(0.2), h + ft(0.25), h + ft(0.25) + th, 'screen'); }
  }
  else faceBox(faces, u0, v0, u1, v1, 0, h, 'crate');
  return faces;
}
function renderFaces(faces, cx, cy, z0, facing) {
  const turn = UV_TURN[facing] || UV_TURN.s;
  let out = '';
  for (const f of faces) {
    const [nx, ny] = turn(f.n[0], f.n[1]); const nz = f.n[2];
    if (!(0.612 * (nx + ny) + 0.5 * nz > 1e-6)) continue; // it looks away from the camera, which stands 30° up and square on to neither wall
    out += `<polygon class="${f.cls} ${nz >= Math.max(nx, ny) ? 'ft' : nx > ny ? 'fx' : 'fy'}" points="${isoPts(f.pts.map(([u, v, z]) => { const [dx, dy] = turn(u, v); return isoP(cx + dx, cy + dy, z0 + z); }))}"/>`;
  }
  return out;
}
function baseZOf(p) { const r = p.a.map.room ? mapData().rooms.find(x => x.floor === p.a.map.floor && roomKey(x) === p.a.map.room) : roomAt({ floor: p.a.map.floor, x: p.x, y: p.y }); return r && r.kind === 'outdoor' ? -SLAB : 0; }
// The pins' layer keeps them one size on screen: --pscale is the drawing units per screen pixel with the viewBox at v. The camera
// sets it at each frame it moves, and a resize of the drawing sets it again (bindCamera).
const pinScale = (svg, v = vbOf(svg), box = svg.getBoundingClientRect()) => { const g = svg.querySelector('.thing-pins'); if (g) g.style.setProperty('--pscale', (1 / (Math.min(box.width / v.w, box.height / v.h) || 1)).toFixed(3)); };
// The height a thing's model is drawn from: what it stands on (z0), or for one on the ceiling (shape.up) just under the tops of the back walls
const drawnZ = (shape, z0) => shape.up ? ISO_H - shape.h : z0;
// How high a thing's model stands: its own height, and a docked TV on a console; a TV hung on a wall, the top of the wall behind it; a fan on the ceiling, the ceiling.
const thingTop = p => p.shape.up ? ISO_H : p.shape.mount ? tvScreen(p.shape).z1 + 4 : p.shape.h + (p.shape.kind === 'console' && parts(p.a.id).some(c => assetShape(c).kind === 'tv') ? ft(3.2) : 0);
// A pin with its point at (X, Y), over a thing, on the layer of pins over everything else (.thing-pins): shown only while the thing
// is picked or its row in the list is pointed at, the same size on screen at any zoom (pinScale), and never in the pointer's way
// (styles.css). It carries the thing's id, so light() lights it with the thing.
const thingPin = (a, X, Y) => `<g class="thing-pin ${assetStatusDeep(a.id).cls}" data-asset="${a.id}" transform="translate(${f1(X)},${f1(Y)})"><g class="pin-in"><path d="M0 0C-2.5-5-9-9.5-9-16a9 9 0 0 1 18 0c0 6.5-6.5 11-9 16z"/><circle cy="-16" r="3.6"/></g></g>`;
// ---- a Frame TV's art: what it shows is drawn here, flat like the rest of the house, in its own 160 x 90 frame (the picture's left
// at 0, its top at 0), and set onto the screen's face by tvArt. Mostly landscapes, at some time of day; now and then a print on a
// mat: shapes in colour, flowers in a vase, or one of the cats at a window. Each picture comes from a seed, so the same turn of the
// clock always draws the same one, on every drawing and after every redraw.
const ART_HEX = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
const artMix = (a, b, t) => '#' + ART_HEX(a).map((v, i) => Math.round(v + (ART_HEX(b)[i] - v) * t).toString(16).padStart(2, '0')).join('');
const artSky = { // top and foot of the sky, the sun (or moon) and the land from far to near
  dawn: { sky: ['#e9a9b4', '#fbe3c9'], sun: '#fff1d6', land: ['#c99db2', '#9b7a99', '#614d6c'], water: '#e7b9b9' },
  day: { sky: ['#6fa8dc', '#d6ebf6'], sun: '#fff7dd', land: ['#9fbad3', '#6d8fab', '#3f5f78'], water: '#7fb1d6' },
  gold: { sky: ['#f0a35e', '#fde2a9'], sun: '#fff0c4', land: ['#d49a6a', '#a8694a', '#6d3f33'], water: '#5f8fae' },
  dusk: { sky: ['#4b3f7f', '#f29c6b'], sun: '#ffd49a', land: ['#8e6b98', '#5c4776', '#33284d'], water: '#c98a86' },
  night: { sky: ['#0d1834', '#2f4677'], sun: '#f3efd9', land: ['#2f4370', '#202f52', '#131d37'], water: '#24386a' },
};
const artPoly = (pts, fill, op) => `<polygon points="${pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')}" fill="${fill}"${op ? ` fill-opacity="${op}"` : ''}/>`;
// A skyline of hills or peaks across the picture at height y (rough: how jagged), closed down to the foot
function artRidge(rnd, y, amp, n, rough, fill, op) {
  const pts = [[0, 90]]; const ph = rnd() * 6, f = 1 + rnd() * 2;
  for (let i = 0; i <= n; i++) { const x = i / n * 160; pts.push([x, y - amp * (0.55 + 0.45 * Math.sin(ph + x / 160 * Math.PI * f)) * (1 - rough + rough * rnd() * 2)]); }
  pts.push([160, 90]); return artPoly(pts, fill, op);
}
// Rolling hills as smooth curves: a crest at height y, rising and falling amp, closed down to the foot
function artHill(rnd, y, amp, fill) {
  const k = 2 + Math.floor(rnd() * 2), xs = Array.from({ length: k + 1 }, (_, i) => i / k * 160), ys = xs.map(() => y - rnd() * amp);
  let d = `M0 90L0 ${ys[0].toFixed(1)}`; for (let i = 1; i <= k; i++) { const m = (xs[i - 1] + xs[i]) / 2; d += `C${m.toFixed(1)} ${ys[i - 1].toFixed(1)} ${m.toFixed(1)} ${ys[i].toFixed(1)} ${xs[i].toFixed(1)} ${ys[i].toFixed(1)}`; }
  return `<path d="${d}L160 90Z" fill="${fill}"/>`;
}
const artSkyFill = (p, id, to = 90) => `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p.sky[0]}"/><stop offset="1" stop-color="${p.sky[1]}"/></linearGradient><rect width="160" height="${to}" fill="url(#${id})"/>`;
const artStars = (rnd, n, h) => Array.from({ length: n }, () => `<circle cx="${(rnd() * 160).toFixed(1)}" cy="${(rnd() * h).toFixed(1)}" r="${(0.3 + rnd() * 0.5).toFixed(2)}" fill="#fff" fill-opacity="${(0.5 + rnd() * 0.5).toFixed(2)}"/>`).join('');
const artSun = (p, x, y, r, time) => time === 'night' ? `<circle cx="${x}" cy="${y}" r="${r * 0.8}" fill="${p.sun}"/><circle cx="${x + r * 0.35}" cy="${y - r * 0.2}" r="${r * 0.7}" fill="${p.sky[0]}" fill-opacity=".9"/>` // a crescent
  : `<circle cx="${x}" cy="${y}" r="${r * 1.7}" fill="${p.sun}" fill-opacity=".25"/><circle cx="${x}" cy="${y}" r="${r}" fill="${p.sun}"/>`;
const artCloud = (rnd, x, y, s, fill) => `<g fill="${fill}" fill-opacity=".85"><ellipse cx="${x}" cy="${y}" rx="${9 * s}" ry="${2.6 * s}"/><ellipse cx="${x - 3 * s}" cy="${y - 1.8 * s}" rx="${4.5 * s}" ry="${2.6 * s}"/><ellipse cx="${x + 3 * s}" cy="${y - 2.4 * s}" rx="${3.8 * s}" ry="${2.8 * s}"/></g>`;
const artPine = (x, y, h, fill) => { const w = h * 0.36; return artPoly([[x, y - h], [x + w * 0.55, y - h * 0.55], [x + w * 0.3, y - h * 0.55], [x + w, y], [x - w, y], [x - w * 0.3, y - h * 0.55], [x - w * 0.55, y - h * 0.55]], fill); };
const ART_SCENES = {
  peaks(rnd, id, time) { // mountains, snow on the far ones, now and then a still lake under them
    const p = artSky[time], lake = rnd() < 0.5, foot = lake ? 64 : 90, sx = 25 + rnd() * 110;
    let s = artSkyFill(p, id) + (time === 'night' ? artStars(rnd, 40, 45) : '') + artSun(p, sx, 18 + rnd() * 14, 6, time);
    if (time === 'day' || time === 'gold') s += artCloud(rnd, 20 + rnd() * 120, 14 + rnd() * 10, 1 + rnd() * 0.5, '#fff');
    const far = artMix(p.land[0], p.sky[1], 0.35), peaks = [];
    const n = 3 + Math.floor(rnd() * 3); for (let i = 0; i < n; i++) { const x = (i + 0.3 + rnd() * 0.4) / n * 180 - 10, h = 26 + rnd() * 22, w = 22 + rnd() * 18; peaks.push([x, h, w]); }
    for (const [x, h, w] of peaks) { const top = foot - 18 - h; s += artPoly([[x - w, foot - 12], [x, top], [x + w, foot - 12]], far) + artPoly([[x - w * 0.28, top + h * 0.28], [x, top], [x + w * 0.28, top + h * 0.28], [x + w * 0.1, top + h * 0.22], [x - w * 0.05, top + h * 0.3]], artMix('#ffffff', p.sky[1], time === 'night' ? 0.55 : 0.15)); }
    s += artRidge(rnd, foot - 10, 16, 14, 0.25, p.land[1]) + artRidge(rnd, foot - 2, 10, 10, 0.2, p.land[2]);
    if (lake) s += `<rect y="${foot}" width="160" height="${90 - foot}" fill="${p.water}"/><g fill="${p.sun}" fill-opacity=".35">${[0, 1, 2, 3].map(i => `<rect x="${(sx - 8 + i * 2).toFixed(1)}" y="${foot + 3 + i * 5}" width="${16 - i * 4}" height="1.2" rx=".6"/>`).join('')}</g><rect y="${foot}" width="160" height="1.2" fill="${p.land[2]}" fill-opacity=".6"/>`;
    return s;
  },
  hills(rnd, id, time) { // rolling farmland: cypresses, a farmhouse on a crest, rows down the near slope
    const t = time === 'night' ? 'dusk' : time, p = artSky[t], green = t === 'gold' || t === 'dusk' ? ['#c9b56a', '#a3944f', '#77703c'] : ['#a9c98a', '#80aa66', '#5b8a4c'];
    let s = artSkyFill(p, id) + artSun(p, 20 + rnd() * 120, 16 + rnd() * 12, 5.5, t) + artCloud(rnd, 30 + rnd() * 100, 12 + rnd() * 8, 0.9, '#fff');
    s += artHill(rnd, 50, 10, artMix(green[0], p.sky[1], 0.45)) + artHill(rnd, 60, 12, green[0]);
    const hx = 30 + rnd() * 100, hy = 56 + rnd() * 4; s += `<rect x="${hx}" y="${hy - 5}" width="9" height="5" fill="#f1e4cc"/>` + artPoly([[hx - 1, hy - 5], [hx + 4.5, hy - 8.5], [hx + 10, hy - 5]], '#b5553f');
    for (let i = 0; i < 4; i++) { const x = hx - 10 - i * 4 - rnd() * 2, y = hy + 1 + rnd() * 2; s += `<ellipse cx="${x.toFixed(1)}" cy="${(y - 6).toFixed(1)}" rx="1.4" ry="6" fill="#3d5a35"/>`; }
    s += artHill(rnd, 72, 8, green[1]); for (let i = 0; i < 6; i++) s += `<path d="M${-20 + i * 36} 90Q${40 + i * 14} 78 ${70 + i * 10} 72" stroke="${green[2]}" stroke-width="1.2" fill="none" stroke-opacity=".5"/>`;
    return s + artHill(rnd, 84, 5, green[2]);
  },
  coast(rnd, id, time) { // the sea to the horizon, the sun laid on it, a headland and now and then its lighthouse or a sail
    const p = artSky[time], hz = 50 + rnd() * 8, sx = 30 + rnd() * 100, left = rnd() < 0.5;
    let s = artSkyFill(p, id, hz) + (time === 'night' ? artStars(rnd, 30, hz - 10) : '') + artSun(p, sx, hz - 10 - rnd() * 16, 6.5, time);
    s += `<rect y="${hz}" width="160" height="${90 - hz}" fill="${p.water}"/><rect y="${hz}" width="160" height="${90 - hz}" fill="${p.land[2]}" fill-opacity=".25"/>`;
    s += `<g fill="${p.sun}" fill-opacity=".5">${Array.from({ length: 7 }, (_, i) => `<rect x="${(sx - 10 + rnd() * 6 + i).toFixed(1)}" y="${(hz + 2 + i * 4.5).toFixed(1)}" width="${(14 - i * 1.2 + rnd() * 4).toFixed(1)}" height="1.1" rx=".5"/>`).join('')}</g>`;
    const cx = left ? 0 : 160, d = left ? 1 : -1, cw = 40 + rnd() * 18; s += artPoly([[cx, hz - 22], [cx + d * cw * 0.5, hz - 20], [cx + d * cw * 0.8, hz - 6], [cx + d * cw, hz + 4], [cx + d * cw * 0.8, 90], [cx, 90]], p.land[2]);
    if (rnd() < 0.5) { const lx = cx + d * cw * 0.35, ly = hz - 21; s += artPoly([[lx - 1.8, ly], [lx - 1.1, ly - 12], [lx + 1.1, ly - 12], [lx + 1.8, ly]], '#f3efe6') + `<rect x="${lx - 1.4}" y="${ly - 8}" width="2.8" height="2" fill="#c0463c"/><rect x="${lx - 1.3}" y="${ly - 14.5}" width="2.6" height="2.5" fill="${time === 'night' || time === 'dusk' ? '#ffe9a6' : '#2b3446'}"/>`; }
    else { const bx = left ? 100 + rnd() * 30 : 20 + rnd() * 30, by = hz + 8; s += artPoly([[bx, by], [bx + 0.6, by - 11], [bx + 6, by - 1]], '#f8f4ea') + artPoly([[bx - 4, by], [bx + 8, by], [bx + 6, by + 2], [bx - 2, by + 2]], '#3b3f4a'); }
    return s;
  },
  dunes(rnd, id, time) { // sand to the sky, each dune lit on one side and in shade on the other, a cactus or two
    const t = time === 'day' ? 'gold' : time === 'dawn' ? 'gold' : time, p = artSky[t], sand = t === 'night' ? ['#5a5f86', '#3e4268'] : t === 'dusk' ? ['#d68f6a', '#9c5c55'] : ['#efc07f', '#c98d55'];
    let s = artSkyFill(p, id) + (t === 'night' ? artStars(rnd, 45, 50) : '') + artSun(p, 30 + rnd() * 100, 22 + rnd() * 10, 8, t);
    for (let i = 0; i < 4; i++) { // each dune runs right across: up from the left to its crest, down to the right, the far side of the crest in shade
      const y = 54 + i * 10, x = 20 + rnd() * 120, l = y + 4 + rnd() * 10, r = y + 4 + rnd() * 10, lit = artMix(sand[0], p.sky[1], 0.35 - i * 0.1), shade = artMix(sand[1], p.sky[1], 0.35 - i * 0.1);
      s += `<path d="M-2 90L-2 ${l.toFixed(1)}Q${(x * 0.6).toFixed(1)} ${(y - 2).toFixed(1)} ${x.toFixed(1)} ${(y - 8).toFixed(1)}Q${(x + (160 - x) * 0.4).toFixed(1)} ${(y - 4).toFixed(1)} 162 ${r.toFixed(1)}L162 90Z" fill="${lit}"/><path d="M${x.toFixed(1)} ${(y - 8).toFixed(1)}Q${(x + (160 - x) * 0.4).toFixed(1)} ${(y - 4).toFixed(1)} 162 ${r.toFixed(1)}L162 90L${(x + 14).toFixed(1)} 90Q${(x + 4).toFixed(1)} ${(y + 8).toFixed(1)} ${x.toFixed(1)} ${(y - 8).toFixed(1)}Z" fill="${shade}"/>`; }
    if (rnd() < 0.7) { const x = 20 + rnd() * 120, y = 80 + rnd() * 6, c = t === 'night' ? '#2a3a3a' : '#4f7a4a'; s += `<g fill="${c}"><rect x="${x - 1.2}" y="${y - 12}" width="2.4" height="12" rx="1.2"/><rect x="${x - 5}" y="${y - 9}" width="2" height="5" rx="1"/><rect x="${x - 5}" y="${y - 5}" width="5" height="1.8" rx=".9"/><rect x="${x + 3}" y="${y - 10}" width="2" height="4" rx="1"/><rect x="${x}" y="${y - 7}" width="5" height="1.8" rx=".9"/></g>`; }
    return s;
  },
  forest(rnd, id, time) { // a lake in the pines: the far shore's trees, their image in the still water, near trees framing it
    const p = artSky[time], hz = 50 + rnd() * 6, tree = artMix(p.land[2], '#1f3b2c', 0.55), far = artMix(tree, p.sky[1], 0.5);
    let s = artSkyFill(p, id, hz) + (time === 'night' ? artStars(rnd, 35, hz - 15) : '') + artSun(p, 25 + rnd() * 110, 14 + rnd() * 16, 5.5, time) + artRidge(rnd, hz - 6, 10, 10, 0.15, artMix(p.land[0], p.sky[1], 0.4));
    let shore = ''; for (let x = -4; x < 166; x += 3 + rnd() * 3) shore += artPine(x, hz, 7 + rnd() * 7, far);
    s += shore + `<rect y="${hz}" width="160" height="${90 - hz}" fill="${p.water}"/><g transform="translate(0 ${2 * hz}) scale(1 -1)" opacity=".35">${shore}</g><rect y="${hz}" width="160" height="${90 - hz}" fill="${p.sky[1]}" fill-opacity=".12"/>`;
    for (let i = 0; i < 4; i++) s += `<rect x="${(10 + rnd() * 140).toFixed(1)}" y="${(hz + 4 + rnd() * 26).toFixed(1)}" width="${(6 + rnd() * 12).toFixed(1)}" height=".8" rx=".4" fill="#fff" fill-opacity=".3"/>`;
    for (const x of [4 + rnd() * 10, 150 - rnd() * 10, rnd() < 0.5 ? 22 + rnd() * 8 : 132 + rnd() * 8]) s += artPine(x, 92, 34 + rnd() * 20, tree);
    return s;
  },
  aurora(rnd, id) { // a winter night: the northern lights over snowy hills, a cabin with its window lit
    const p = artSky.night; let s = artSkyFill(p, id) + artStars(rnd, 60, 60);
    const hue = rnd() < 0.7 ? ['#5ef2b0', '#3bc7c9'] : ['#9d7bf0', '#5ef2b0'];
    for (let i = 0; i < 3; i++) { const y = 18 + i * 9 + rnd() * 6, a = rnd() * 14; s += `<path d="M-10 ${y + a}C30 ${y - 14} 60 ${y + 18} 90 ${y}S140 ${y - 10} 170 ${y + 6}L170 ${y + 22}C140 ${y + 8} 110 ${y + 30} 80 ${y + 16}S20 ${y + 10} -10 ${y + a + 18}Z" fill="${hue[i % 2]}" fill-opacity="${(0.14 + rnd() * 0.12).toFixed(2)}"/>`; }
    s += artHill(rnd, 62, 8, '#9fb2d3') + artHill(rnd, 72, 8, '#c9d6ea');
    const cx = 30 + rnd() * 100, cy = 74; s += `<rect x="${cx}" y="${cy - 6}" width="12" height="6" fill="#4a3428"/>` + artPoly([[cx - 1.5, cy - 6], [cx + 6, cy - 11], [cx + 13.5, cy - 6]], '#eef3fa') + `<rect x="${cx + 7.5}" y="${cy - 4.5}" width="2.6" height="2.4" fill="#ffd77a"/><rect x="${cx + 2}" y="${cy - 4}" width="2.2" height="4" fill="#2d2019"/>`;
    for (const x of [cx - 8, cx + 20, cx + 25]) s += artPine(x, cy + 1, 9 + rnd() * 5, '#1d3340');
    return s + artHill(rnd, 84, 4, '#e6edf6');
  },
  fields(rnd, id, time) { // rows of lavender or wheat running off to the horizon, one tree
    const t = time === 'night' ? 'dusk' : time, p = artSky[t], lav = rnd() < 0.5, hz = 46 + rnd() * 6, vx = 30 + rnd() * 100;
    const row = lav ? ['#8a6fbf', '#6b52a0'] : ['#e6c36a', '#c79b45'], soil = lav ? '#7c9a5a' : '#b98d4a';
    let s = artSkyFill(p, id, hz) + artSun(p, 20 + rnd() * 120, 14 + rnd() * 14, 6, t) + artCloud(rnd, 20 + rnd() * 120, 10 + rnd() * 10, 1.1, '#fff') + artRidge(rnd, hz, 5, 8, 0.2, artMix(p.land[0], p.sky[1], 0.4));
    s += `<rect y="${hz}" width="160" height="${90 - hz}" fill="${soil}"/>`;
    for (let i = -12; i <= 12; i++) { const x0 = vx + i * 1.2, x1 = vx + i * 22; s += artPoly([[x0 - 0.4, hz], [x0 + 0.4, hz], [x1 + 6.5, 90], [x1 - 6.5, 90]], i % 2 ? row[0] : row[1]); }
    const tx = vx < 80 ? 105 + rnd() * 30 : 20 + rnd() * 30, ty = hz + 3; s += `<rect x="${tx - 0.7}" y="${ty - 7}" width="1.4" height="7" fill="#4d3a2a"/><ellipse cx="${tx}" cy="${ty - 10}" rx="7" ry="5" fill="#3f6a3c"/><ellipse cx="${tx - 2}" cy="${ty - 12}" rx="4" ry="3.2" fill="#4f7d47"/>`;
    return s;
  },
};
// The prints, each on a mat: drawn at the picture's own size and set, a little smaller, in the window cut in the mat
const ART_PRINTS = {
  shapes(rnd) { // a few blocks and circles in a mid-century palette
    const pal = [['#e4572e', '#f3a712', '#29335c', '#a8c686', '#f0e6d2'], ['#264653', '#2a9d8f', '#e9c46a', '#f4a261', '#e76f51'], ['#3d405b', '#e07a5f', '#81b29a', '#f2cc8f', '#f4f1de']][Math.floor(rnd() * 3)];
    let s = `<rect width="160" height="90" fill="${pal[4]}"/>`;
    if (rnd() < 0.5) { const a = 40 + rnd() * 55, b = 28 + rnd() * 34; s += `<rect width="${a}" height="90" fill="${pal[0]}"/><rect x="${a}" y="${b}" width="${160 - a}" height="${90 - b}" fill="${pal[2]}"/><circle cx="${a + (160 - a) / 2}" cy="${b}" r="${16 + rnd() * 10}" fill="${pal[1]}"/><rect x="${a - 14}" y="${b + 14}" width="28" height="28" fill="${pal[3]}"/>`; }
    else for (let i = 0; i < 5; i++) s += `<circle cx="${(20 + rnd() * 120).toFixed(1)}" cy="${(16 + rnd() * 58).toFixed(1)}" r="${(9 + rnd() * 19).toFixed(1)}" fill="${pal[i % 4]}" fill-opacity=".85"/>`;
    return s;
  },
  bloom(rnd) { // flowers in a vase on a table
    const wall = ['#efe3cf', '#dfe7e2', '#ece0e4'][Math.floor(rnd() * 3)], vase = ['#3f6f8f', '#c9714b', '#6b7f5a'][Math.floor(rnd() * 3)];
    let s = `<rect width="160" height="90" fill="${wall}"/><rect y="68" width="160" height="22" fill="#a77d58"/><rect y="68" width="160" height="2" fill="#c49a72"/>`;
    for (let i = 0; i < 8; i++) { const a = -1.3 + i * 0.37 + rnd() * 0.2, x = 80 + Math.sin(a) * (22 + rnd() * 12), y = 42 - Math.cos(a) * (20 + rnd() * 12), c = ['#d9534f', '#f0ad4e', '#f7f2e8', '#c77dba', '#e98aa5'][Math.floor(rnd() * 5)];
      s += `<path d="M80 54Q${((80 + x) / 2).toFixed(1)} ${(y + 10).toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}" stroke="#4e7a3f" stroke-width="1.3" fill="none"/><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(4 + rnd() * 3).toFixed(1)}" fill="${c}"/><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="1.4" fill="#f6d55c"/>`; }
    return s + `<path d="M69 71C64 62 69 54 74 52L86 52C91 54 96 62 91 71Z" fill="${vase}"/><rect x="73" y="49" width="14" height="4" rx="1.5" fill="${artMix(vase, '#000000', 0.2)}"/>`;
  },
  cat(rnd, id, cats) { // one of the house's own cats on a sill, from behind, looking out at the moon
    const c = cats[Math.floor(rnd() * cats.length)], p = artSky[rnd() < 0.5 ? 'night' : 'dusk'], sill = '#e8dccb';
    let s = artSkyFill(p, id) + artStars(rnd, 30, 45) + `<circle cx="${(110 + rnd() * 25).toFixed(1)}" cy="${(18 + rnd() * 8).toFixed(1)}" r="7" fill="#f3efd9"/>` + artRidge(rnd, 62, 10, 8, 0.2, p.land[1]);
    s += `<rect y="68" width="160" height="22" fill="${sill}"/><rect y="67" width="160" height="2.5" fill="#f4ece0"/><rect x="78" width="5" height="68" fill="${sill}"/><rect y="32" width="160" height="3" fill="${sill}"/>`;
    const x = 42 + rnd() * 10, fur = c.fur; // sitting: haunches, body, head with ears, the tail down over the sill
    s += `<path d="M${x + 11} 68C${x + 22} 70 ${x + 24} 80 ${x + 19} 87" stroke="${c.pat === 'calico' ? c.mark2 : fur}" stroke-width="4" fill="none" stroke-linecap="round"/><ellipse cx="${x}" cy="60" rx="12.5" ry="9.5" fill="${fur}"/><ellipse cx="${x}" cy="48" rx="9" ry="10.5" fill="${fur}"/><circle cx="${x}" cy="35" r="7" fill="${fur}"/>`;
    s += artPoly([[x - 6.4, 32.5], [x - 5.8, 24], [x - 1.4, 29.5]], fur) + artPoly([[x + 6.4, 32.5], [x + 5.8, 24], [x + 1.4, 29.5]], fur);
    if (c.pat === 'tabby') for (let i = 0; i < 4; i++) s += `<path d="M${x - 9.5 + i * 0.7} ${44 + i * 5.5}Q${x} ${47 + i * 5.5} ${x + 9.5 - i * 0.7} ${44 + i * 5.5}" stroke="${c.mark}" stroke-width="1.6" fill="none" stroke-opacity=".7"/>`;
    if (c.pat === 'calico') s += `<ellipse cx="${x - 4}" cy="47" rx="5" ry="5.5" fill="${c.mark}"/><ellipse cx="${x + 5.5}" cy="58" rx="5.5" ry="5" fill="${c.mark2}"/><circle cx="${x + 3}" cy="33.5" r="3.6" fill="${c.mark}"/>`;
    return s;
  },
};
// What turn k of the clock shows (key: the TV's own, so two Frames show different things): a landscape mostly, at the time of day
// its seed picks, else a print. Each run of a dozen turns deals the landscapes in a shuffle with no scene twice running, and two
// prints between them, never side by side.
const ART_LANDS = ['peaks', 'coast', 'hills', 'forest', 'dunes', 'fields', 'peaks', 'coast', 'aurora', 'forest'];
const ART_TIMES = ['dawn', 'day', 'day', 'gold', 'dusk', 'night'];
function artPick(k, key) {
  const run = Math.floor(k / 12), r = catRng(Math.imul(run, 2654435761) ^ key), deck = [...ART_LANDS];
  for (let n = 0; n < 8; n++) { for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; } if (deck.every((x, i) => !i || x !== deck[i - 1])) break; }
  deck.splice(6 + Math.floor(r() * 4), 0, 'print'); deck.splice(1 + Math.floor(r() * 4), 0, 'print');
  return { scene: deck[k % 12], seed: catRng(Math.imul(k, 40503) ^ key)() * 2147483647 | 0 };
}
let artSeq = 0; // ids for the pictures' sky gradients: one page may hold several drawings, each with its own
function artSvg(k, key, cats) {
  const { scene, seed } = artPick(k, key), rnd = catRng(seed), id = `art-sky-${++artSeq}`;
  if (scene !== 'print') return ART_SCENES[scene](rnd, id, ART_TIMES[Math.floor(rnd() * ART_TIMES.length)]);
  const kinds = cats.length ? ['shapes', 'bloom', 'cat'] : ['shapes', 'bloom'], kind = kinds[Math.floor(rnd() * kinds.length)];
  return `<rect width="160" height="90" fill="#f2ede3"/><rect x="23" y="12" width="114" height="66" fill="#d8d0c2"/><g transform="translate(24 13) scale(.7 .71)">${ART_PRINTS[kind](rnd, id, cats)}</g>`; // the mat, the window's bevel, the print in it
}
// A Frame TV: a TV whose name, type or make calls it a Frame (as Samsung's The Frame) or speaks of art mode. It shows pictures.
const frameTv = a => !!a && /\bframe\b|\bart ?mode\b/i.test(`${a.name} ${a.type || ''} ${a.make || ''}`) && assetShape(a).kind === 'tv';
const ART_TURN = 20000; // how long one picture stays up
const artTurn = (t = Date.now()) => Math.floor(t / ART_TURN);
// The picture on a Frame TV's screen: the face in front of the screen (u across from -hw to hw, at v = vf, from zA up to zB, turned to
// face) is found on the drawing, and the picture is set on it whole, skewed as the face is, inside a thin bezel. A screen turned away
// from the camera shows nothing. The picture is the one for this turn of the clock, so a redraw shows the same one (artFlip moves it on).
function tvArt(a, cx, cy, z0, facing, hw, vf, zA, zB) {
  const turn = UV_TURN[facing] || UV_TURN.s, [nx, ny] = turn(0, 1); if (!(nx + ny > 0)) return '';
  const b = hw * 0.045, at = (u, z) => { const [dx, dy] = turn(u, vf); return isoP(cx + dx, cy + dy, z0 + z); };
  const L = at(-hw + b, zB - b), R = at(hw - b, zB - b), D = at(-hw + b, zA + b), k = artTurn(), key = catHash(a.id);
  const m = [(R.X - L.X) / 160, (R.Y - L.Y) / 160, (D.X - L.X) / 90, (D.Y - L.Y) / 90, L.X, L.Y].map(n => +n.toFixed(4)).join(' ');
  return `<g class="tv-art" data-art="${key}" data-k="${k}" transform="matrix(${m})"><svg width="160" height="90" viewBox="0 0 160 90"><g class="art-pic">${artSvg(k, key, mapCats())}</g></svg><polygon class="art-glass" points="0,0 72,0 30,90 0,90"/></g>`;
}
// Each turn of the clock, every Frame TV on the screen fades the next picture in over the last (at once, if motion is turned down).
// One scrolled off the screen, or on a page in the background, is left as it is: it catches up at the first turn it is seen.
function artFlip() {
  if (document.hidden) return; const k = artTurn();
  for (const g of document.querySelectorAll('.tv-art')) {
    if (+g.dataset.k === k) continue; const r = g.getBoundingClientRect(); if (!r.width || r.bottom < 0 || r.top > innerHeight) continue;
    const svg = g.querySelector('svg'), old = [...svg.children]; g.dataset.k = k;
    svg.insertAdjacentHTML('beforeend', `<g class="art-pic fresh">${artSvg(k, +g.dataset.art, mapCats())}</g>`);
    setTimeout(() => old.forEach(e => e.remove()), catStill() ? 0 : 1500);
  }
}
(function artClock() { setTimeout(() => { artFlip(); artClock(); }, ART_TURN - Date.now() % ART_TURN + 20); })();
// Draw one component as a small model to scale, standing at (x, y) with its base at height z0, with its number. It has no name on
// the drawing: pointing at it gives its name and status, and a click or tap opens its card.
function isoObject({ a, x, y, auto, n, shape, z0: base = 0 }, ed = null) {
  const z0 = drawnZ(shape, base); // one on the ceiling has its pad up there round it, like a piece of the ceiling
  const st = assetStatusDeep(a.id); const { kind, w, d, h } = shape;
  const x0 = x - w / 2, x1 = x + w / 2, y0 = y - d / 2, y1 = y + d / 2;
  const hasTv = kind === 'console' && st.parts.some(c => assetShape(c).kind === 'tv'); const top = shape.mount ? tvScreen(shape).z1 + 4 : h + (hasTv ? ft(3.2) : 0);
  let parts = '';
  if (kind === 'cyl') { // a tank: a 14-sided prism, each side shaded by where it faces
    const N = 14, r = w / 2; let side = ''; const cap = [];
    for (let i = 0; i < N; i++) { const t0 = i / N * 2 * Math.PI, t1 = (i + 1) / N * 2 * Math.PI; const nx = Math.cos((t0 + t1) / 2), ny = Math.sin((t0 + t1) / 2); cap.push(isoP(x + r * Math.cos(t0), y + r * Math.sin(t0), z0 + h)); if (nx + ny > 0) { const p0 = [x + r * Math.cos(t0), y + r * Math.sin(t0)], p1 = [x + r * Math.cos(t1), y + r * Math.sin(t1)]; side += `<polygon style="fill:color-mix(in srgb, var(--model-x) ${Math.round((nx + 1) * 50)}%, var(--model-y))" points="${isoPts([isoP(p0[0], p0[1], z0), isoP(p1[0], p1[1], z0), isoP(p1[0], p1[1], z0 + h), isoP(p0[0], p0[1], z0 + h)])}"/>`; } }
    parts = `<g class="tank">${side}<polygon class="ft" points="${isoPts(cap)}"/></g>`;
  } else parts = renderFaces(objectFaces(shape, hasTv), x, y, z0, shape.facing);
  if (kind === 'tv' && frameTv(a)) { const across = shape.facing === 'e' || shape.facing === 'w', fw = across ? d : w, sc = tvScreen(shape); parts += tvArt(a, x, y, z0, shape.facing, fw / 2, sc.v, sc.z0, sc.z1); } // the screen's face, as objectFaces has it
  else if (hasTv) { const tv = st.parts.find(c => assetShape(c).kind === 'tv'); if (frameTv(tv)) { const tw = Math.min((shape.facing === 'e' || shape.facing === 'w' ? d : w) * 0.9, ft(4.8)); parts += tvArt(tv, x, y, z0, shape.facing, tw / 2, ft(0.2), h + ft(0.25), h + ft(0.25) + ft(2.9)); } } // a Frame on a console
  if (kind === 'box' || kind === 'bin') { const size = Math.max(11, Math.min(30, Math.min(w, d) * 0.6)); const G = isoP(x, y, z0 + h); parts += `<text class="glyph" x="${f1(G.X)}" y="${f1(G.Y + size * 0.36)}" text-anchor="middle" font-size="${size}">${shape.icon}</text>`; }
  if (ed) parts += `<polyline class="front" points="${isoPts(frontChevron(x, y, w, d, shape.facing).map(([u, v]) => isoP(u, v, z0 + top + 1)))}"/>`; // editing: which way it faces, on its top
  const pad = isoPts([isoP(x0 - 4, y0 - 4, z0), isoP(x1 + 4, y0 - 4, z0), isoP(x1 + 4, y1 + 4, z0), isoP(x0 - 4, y1 + 4, z0)]);
  const N = isoP(x1, y0, z0 + top);
  return `<g class="marker obj iso ${shape.up ? 'up ' : ''}${st.cls} ${auto ? 'auto' : ''} ${ed && ed.thing === a.id ? 'sel' : ''}" data-asset="${a.id}" data-x="${x}" data-y="${y}"${paintStyle(a)}>
      <polygon class="pad" points="${pad}"/>${parts}
      ${st.parts.length ? `<g class="num" aria-label="${st.parts.length} inside"><circle cx="${f1(N.X + 9)}" cy="${f1(N.Y - 9)}" r="10"/><text x="${f1(N.X + 9)}" y="${f1(N.Y - 5)}" text-anchor="middle">${st.parts.length}</text></g>` : ''}
    </g>`;
}

function tipHtml(id) {
  const a = store.assets[id]; if (!a) return '';
  const st = assetStatusDeep(id);
  const next = st.items.slice(0, 3).map(s => { const [lbl, cls] = dueText(s); return `<li><span>${esc(s.task)}</span><span class="${cls.replace('m', '').trim()}">${lbl}</span></li>`; }).join('');
  const odo = isCar(a) ? odometerOf(a.id) : null;
  return `<div class="tip-head"><span class="glyph">${assetIcon(a)}</span><div><b>${esc(a.name)}</b><div class="sub">${esc([a.type, a.make].filter(Boolean).join(' · '))}</div></div><i class="dot ${st.cls}"></i></div>
    ${isPet(a) ? catLine(id) : ''}<div class="tip-status ${st.cls}">${esc(st.label)}</div>
    ${isCar(a) ? `<div class="tip-line mono">${odo ? `${miles(odo.miles)} mi · read ${fmtDate(odo.on)}` : 'No odometer reading yet'}</div>` : ''}${lifeLine(a)}
    ${next ? `<ul class="tip-list">${next}</ul>` : ''}
    ${st.parts.length ? `<div class="tip-line clamp">Inside: ${esc(st.parts.map(c => c.name).join(', '))}</div>` : ''}
    ${st.todos.length ? `<div class="tip-line">${st.todos.length} open to-do${st.todos.length > 1 ? 's' : ''}: ${esc(st.todos.slice(0, 2).map(t => t.name).join(', '))}</div>` : ''}
    ${st.last ? `<div class="tip-line">Last: ${esc(st.last.item)} · ${fmtDate(st.last.date)}</div>` : '<div class="tip-line">No work logged yet</div>'}
    ${a.specs ? `<div class="tip-line mono clamp">${esc(a.specs)}</div>` : ''}
    <div class="tip-foot">Click for details</div>`; // a long specs or parts line is cut at two lines: the card has it all
}
// The card that opens when a component is clicked: its status, the parts docked inside it (click one to go to it), and the way to its
// page. The head (name, status, close) and the foot (Open page, + Log work) stay put while the body scrolls (a rebuild keeps that
// scroll for the same thing only, so another thing's card opens at its top). rail: it stands in the
// rail in place of the list, so its head also has a back arrow to the list.
function cardHtml(id, rail = false) {
  const a = store.assets[id]; if (!a) return '';
  const st = assetStatus(id), deep = assetStatusDeep(id); const inside = parts(id); const host = a.parent ? store.assets[a.parent] : null; const room = assetRoom(hostOf(a) || a); // deep: the head says what the marker and the rail's row say (a part's to-do counts)
  const next = st.items.slice(0, 4).map(s => { const [lbl, cls] = dueText(s); return `<li class="task"><span class="nm">${esc(s.task)}</span><span class="when ${cls.replace('m', '').trim()}">${lbl}</span>${doneBtn(s, 'btn tiny')}</li>`; }).join(''); // name on its own line, then status and button
  const odo = isCar(a) ? odometerOf(a.id) : null;
  return `<header class="card-head">${rail ? `<button type="button" class="icon card-back" data-close aria-label="Back to the list" title="Back to the list">←</button>` : ''}<span class="glyph" aria-hidden="true">${assetIcon(a)}</span><div class="ttl"><b id="map-card-name">${esc(a.name)}</b><div class="sub">${esc([a.type, a.make].filter(Boolean).join(' · '))}</div></div><i class="dot ${deep.cls}" title="${esc(deep.label)}"></i><button type="button" class="icon card-x" data-close aria-label="Close" title="Close (Esc)">×</button></header>
    <div class="card-body" data-keep-scroll="map-card:${a.id}">
    ${isPet(a) ? catLine(id) : ''}<div class="tip-status ${deep.cls}">${esc(deep.label)}</div>
    ${isCar(a) ? `<div class="tip-line mono">${odo ? `${miles(odo.miles)} mi · read ${fmtDate(odo.on)}` : 'No odometer reading yet'}</div>` : ''}${lifeLine(a)}
    ${host ? `<div class="tip-line">Inside <button type="button" class="link" data-sel="${host.id}">${esc(host.name)}</button>${room ? ` · ${esc(room.name)}` : ''}</div>` : room ? `<div class="tip-line">${esc(room.name)}</div>` : ''}
    ${inside.length ? `<div class="tip-sub">Inside this</div><ul class="tip-parts">${inside.map(c => { const cs = assetStatus(c.id); return `<li><button type="button" data-sel="${c.id}"><span class="glyph">${assetIcon(c)}</span><span class="t">${esc(c.name)}<span class="sub">${esc(cs.label)}</span></span><i class="dot ${cs.cls}"></i></button></li>`; }).join('')}</ul>` : ''}
    ${next ? `<ul class="tip-list">${next}</ul>` : ''}
    ${st.todos.length ? `<div class="tip-line">${st.todos.length} open to-do${st.todos.length > 1 ? 's' : ''}: ${esc(st.todos.slice(0, 2).map(t => t.name).join(', '))}</div>` : ''}
    ${st.last ? `<div class="tip-line">Last: ${esc(st.last.item)} · ${fmtDate(st.last.date)}</div>` : '<div class="tip-line">No work logged yet</div>'}
    ${a.specs ? `<div class="tip-line mono">${esc(a.specs)}</div>` : ''}
    <div class="row card-more">${btn('+ To-do', 'new', `data-coll="todos" data-asset="${a.id}" data-area="${esc(a.area || '')}"`, 'btn small ghost')}${webHref(a.manual) ? `<a class="btn small ghost" href="${esc(webHref(a.manual))}" target="_blank" rel="noopener">Manual ↗</a>` : ''}</div>
    </div>
    <footer class="card-foot"><a class="btn small primary" href="#/assets/${a.id}">Open page ↗</a>${btn('+ Log work', 'new', `data-coll="log" data-asset="${a.id}" data-area="${esc(a.area || '')}"`)}</footer>`;
}
// Which control in the card has focus, so a rebuild (a live update, or the card's own Done) can put focus back on the same one (bindMap)
const cardKey = el => el.id === 'map-card' ? 'card' : el.dataset.sel ? `sel:${el.dataset.sel}` : el.dataset.action ? `${el.dataset.action}:${el.dataset.id || el.dataset.coll || ''}` : el.hasAttribute('data-close') ? `close:${el.className}` : el.getAttribute('href') || 'card';
document.addEventListener('focusin', e => { const c = e.target.closest && e.target.closest('#map-card'); mapState.cardKey = c ? cardKey(e.target) : null; });

function bindMap() {
  const svg = $('#map-svg'); if (!svg) return;
  const wrap = svg.parentElement; const tip = $('#map-tip');
  wrap.classList.add('fitting'); // the rebuilt drawing takes its camera and label sizes at once, without animating from scratch (see the end)
  bindCamera(svg, wrap);
  // editing works on plan units: in 3D a pointer is taken down onto the floor (z 0) through the projection, so a drag's moves,
  // sizes and snapping are the plan's; pinning finds a paved area's lower ground and the door tools the wall the eye sees (floorPt, isoWallPoint)
  const isoView = wrap.classList.contains('iso');
  const raw = e => svgPoint(svg, e.clientX, e.clientY);
  const pt = e => isoView ? planOf(raw(e)) : raw(e);
  const isoShift = (dx, dy) => `${f1((dx - dy) * 0.866)}px ${f1((dx + dy) * 0.5)}px`; // a plan move as a move on the 3D drawing (CSS translate, which adds to any transform an element has)
  const snap = v => Math.round(v / SNAP) * SNAP;
  const clamp = (v, max) => Math.max(0, Math.min(max, v));
  const keep = (v, was, max) => Math.min(Math.max(v, Math.min(0, was)), Math.max(max, was)); // a move keeps a piece on the canvas, or no further off it than it was
  const room = id => mapData().rooms.find(r => r.id === id);

  // room names stay out of the way until the pointer is over the room (or a component in it); a tap does the same on a touch screen
  const roomUnder = el => {
    const f = el.closest && el.closest('[data-focus]'); if (f) return f.dataset.focus;
    const rm = el.closest && el.closest('[data-room]'); if (rm) { const r = room(rm.dataset.room); return r ? roomKey(r) : null; }
    const mk = el.closest && el.closest('[data-asset]'); const a = mk && store.assets[mk.dataset.asset]; const r = a && assetRoom(hostOf(a) || a); return r ? roomKey(r) : null;
  };
  let shownRoom = null;
  const showRoom = key => { if (key === shownRoom) return; shownRoom = key; mapState.hoverRoom = key; svg.querySelectorAll('[data-focus].show').forEach(l => l.classList.remove('show')); if (key) svg.querySelectorAll(`[data-focus="${CSS.escape(key)}"]`).forEach(l => l.classList.add('show')); roomHud(svg); };
  const card = $('#map-card'), side = card.closest('.map-side'); // side: the rail, when the card stands in it in place of the list
  const light = id => { svg.querySelectorAll('[data-asset].lit').forEach(m => m.classList.remove('lit')); if (id) svg.querySelectorAll(`[data-asset="${id}"]`).forEach(mk => mk.classList.add('lit')); }; // things only: the moon's bright face is a .lit too
  // select a component: open its card, light where it stands (its host, if it is docked), and optionally bring the camera to it.
  // how: set when a click or key opened it, so focus moves into the card (and back on close) and the camera clears the card;
  // a rebuild restoring the card passes none
  function selectAsset(id, focus = false, how = null) {
    const a = store.assets[id]; if (!a) { closeCard(); return; }
    const ae = document.activeElement; if (how && ae && ae !== document.body && ae.id !== 'main' && !card.contains(ae)) mapState.cardFrom = ae; // a click on the drawing focuses #main, which is no control to go back to
    const fresh = card.hidden || card.dataset.id !== id;
    mapState.sel = id; if (card.dataset.id !== id) { card.innerHTML = cardHtml(id, !!side); card.dataset.id = id; }
    if (how) mapState.cardFit = null; const fit = mapState.cardFit; // a rebuild keeps the body as short as the phone scroll below made it
    if (fit && fit.id === id) card.style.setProperty('--card-fit', `${fit.px}px`); else card.style.removeProperty('--card-fit');
    card.hidden = false; if (side) side.classList.add('carded'); tip.hidden = true; if (mapState.help) closeHelp(); // the card hides the popover, so close it
    if (how && fresh) card.querySelector('.card-body').scrollTop = 0;
    const carrier = hostOf(a) || a; light(carrier.id);
    if (focus) focusAsset(svg, wrap, carrier.id); else if (how) clearCard(svg, wrap, carrier.id);
    if (!how) return;
    card.focus({ preventScroll: true });
    if (!side && !cardCover(svg, wrap)) { // a phone: the card opens under the drawing, so scroll it into view, but only as far as the thing itself stays in sight below the bar at the top
      const c = card.getBoundingClientRect(), mk = svg.querySelector(`.marker[data-asset="${CSS.escape(carrier.id)}"]`), m = mk ? mk.getBoundingClientRect() : c;
      const need = c.bottom + 12 + Math.max(barCover(innerHeight - 1), bottomCover()) - innerHeight, lack = Math.min(need, Math.min(c.top, m.top) - barCover(0) - 12); // the + over the tab bar's end too
      // a short phone: the scroll stops with the thing just under the bar at the top, so the body gives up the rest (down to a few
      // lines) and the foot still clears the +. --card-fit caps it in the phone rule only, so a window widened past 760 px drops it.
      const short = need - Math.max(0, lack); if (short > 0) { const px = Math.max(96, Math.floor(card.querySelector('.card-body').getBoundingClientRect().height - short)); mapState.cardFit = { id, px }; card.style.setProperty('--card-fit', `${px}px`); }
      if (lack > 0) scrollBy({ top: lack, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
  }
  // how far a sticky or fixed bar at the top (y 0) or the bottom (y innerHeight - 1) of the window reaches in, whatever the shell's markup
  function barCover(y) {
    for (let el = document.elementFromPoint(innerWidth / 2, y); el && el !== document.body && el !== document.documentElement; el = el.parentElement) if (/sticky|fixed/.test(getComputedStyle(el).position)) { const r = el.getBoundingClientRect(); return Math.max(0, y ? innerHeight - r.top : r.bottom); }
    return 0;
  }
  function closeCard() {
    const inCard = card.contains(document.activeElement), back = mapState.cardFrom, cc = mapState.cardCam, was = store.assets[mapState.sel], floated = cardCover(svg, wrap) > 0;
    Object.assign(mapState, { sel: null, cardFrom: null, cardCam: null, cardKey: null, cardFit: null }); card.hidden = true; if (side) side.classList.remove('carded'); light(null);
    if (floated) { const now = clampCam(mapState.cam); if (cc && sameCam(mapState.cam, cc.after)) setCam(svg, wrap, cc.before); else if (!sameCam(now, mapState.cam)) setCam(svg, wrap, now); } // the floor slides back unless moved since; else it keeps within the floor again
    if (!inCard) return; // focus that was in the card goes back where it came from, or (rail) to the thing's row in the list, or to the page
    const row = side && was && side.querySelector(`[data-hl="${CSS.escape((hostOf(was) || was).id)}"] .t`);
    const to = back && back.isConnected && back.getClientRects().length ? back : row || $('#main');
    to.focus({ preventScroll: true }); if (to === row) row.scrollIntoView({ block: 'nearest' });
  }
  card.addEventListener('click', e => { const hit = e.target.closest('a, button'); if (hit) mapState.cardKey = cardKey(hit); const sel = e.target.closest('[data-sel]'); if (sel) { selectAsset(sel.dataset.sel, true, 'user'); return; } if (e.target.closest('[data-close]')) closeCard(); });
  const selA = store.assets[mapState.sel]; const selHere = selA && mapState.mode === 'view' && resolvePlaced(mapState.floor).some(p => !p.lost && p.a.id === (hostOf(selA) || selA).id);
  if (selHere) { selectAsset(mapState.sel); if (mapState.reclear) clearCard(svg, wrap, (hostOf(selA) || selA).id); } else { Object.assign(mapState, { sel: null, cardFrom: null, cardCam: null, cardKey: null }); card.hidden = true; if (side) side.classList.remove('carded'); }
  mapState.reclear = false;
  // the window narrows or widens: a floating card clears its thing again (past 760 px it starts floating), and a card that stops
  // floating gives the floor back. The 1360 px crossing rebuilds the page instead (MAP_RAIL). The first size is the one just drawn.
  if (mapState.cardRo) mapState.cardRo.disconnect();
  let wsz = `${wrap.clientWidth}x${wrap.clientHeight}`, wt = 0;
  const cro = mapState.cardRo = new ResizeObserver(() => {
    if (!wrap.isConnected) { cro.disconnect(); return; }
    const sz = `${wrap.clientWidth}x${wrap.clientHeight}`; if (sz === wsz) return; wsz = sz;
    clearTimeout(wt); wt = setTimeout(() => { const a = store.assets[mapState.sel]; if (!wrap.isConnected || !a || card.hidden || mapState.mode !== 'view') return; if (cardCover(svg, wrap)) clearCard(svg, wrap, (hostOf(a) || a).id); else { const now = clampCam(mapState.cam); if (!sameCam(now, mapState.cam)) setCam(svg, wrap, now); } }, 150);
  });
  cro.observe(wrap);
  if (selHere && mapState.cardKey && (document.activeElement === document.body || document.activeElement.id === 'main')) { const k = mapState.cardKey; (k === 'card' ? card : [...card.querySelectorAll('a, button')].find(x => cardKey(x) === k) || card).focus({ preventScroll: true }); } // focus that was in the card stays there through the rebuild; map-show and a finder pick send it in (#main: where a closed finder hands focus back)
  function showTip(id, e) {
    if (!id || mapState.mode === 'edit' || id === mapState.sel) { tip.hidden = true; return; }
    if (tip.dataset.id !== id) { tip.innerHTML = tipHtml(id); tip.dataset.id = id; }
    tip.hidden = false;
    const r = wrap.getBoundingClientRect(); let x = e.clientX - r.left + 16, y = e.clientY - r.top + 16;
    if (x + tip.offsetWidth > r.width - 8) x = e.clientX - r.left - tip.offsetWidth - 16;
    if (y + tip.offsetHeight > r.height - 8) y = Math.max(8, r.height - tip.offsetHeight - 8);
    tip.style.left = `${x}px`; tip.style.top = `${y}px`;
  }

  svg.addEventListener('pointermove', e => {
    const p = pt(e); const d = mapState.drag;
    if (d && e.pointerId !== d.pointerId) return; // a second finger does not steer the first one's drag
    if (d) {
      const dx = snap(p.x - d.start.x), dy = snap(p.y - d.start.y);
      if (isoView && d.type !== 'draw') { // 3D: the piece's floor, walls, name and handle slide; a thing's model; a resize shows the new outline
        if (d.type === 'room') d.els.forEach(el => { el.style.translate = isoShift(dx, dy); });
        else if (d.type === 'asset') { const sx = keep(snap(d.orig.x + dx), d.orig.x, MAP_W) - d.orig.x, sy = keep(snap(d.orig.y + dy), d.orig.y, MAP_H) - d.orig.y; d.els.forEach(el => { el.style.translate = isoShift(sx, sy); }); }
        else if (d.type === 'resize') { const w = Math.max(40, d.orig.w + dx), h = Math.max(40, d.orig.h + dy); if (!d.rect) { d.rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); d.rect.setAttribute('class', 'drawing'); d.rect.setAttribute('rx', '6'); $('#scratch', svg).append(d.rect); } d.rect.setAttribute('x', d.orig.x); d.rect.setAttribute('y', d.orig.y); d.rect.setAttribute('width', w); d.rect.setAttribute('height', h); sizeTag(svg, d, d.orig.x, d.orig.y, w, h); d.el.style.translate = isoShift(w - d.orig.w, h - d.orig.h); }
        return;
      }
      if (d.type === 'room') { d.el.setAttribute('transform', `translate(${dx},${dy})`); if (d.lbl) d.lbl.setAttribute('transform', `translate(${dx},${dy})`); } // its name, on the layer over the things, goes along
      else if (d.type === 'asset') { const nx = keep(snap(d.orig.x + dx), d.orig.x, MAP_W), ny = keep(snap(d.orig.y + dy), d.orig.y, MAP_H); d.el.setAttribute('transform', `translate(${nx},${ny})`); for (const el of d.els) if (el.dataset.turn) el.style.translate = `${nx - d.orig.x}px ${ny - d.orig.y}px`; }
      else if (d.type === 'resize') { const w = Math.max(40, d.orig.w + dx), h = Math.max(40, d.orig.h + dy); const fl = d.el.querySelector('rect.floor'); fl.setAttribute('width', w); fl.setAttribute('height', h); const pw = d.el.querySelector('path.wall'); if (pw) pw.setAttribute('d', `M${d.orig.x} ${d.orig.y}h${w}v${h}h${-w}z`); const hd = d.el.querySelector('.handle'); hd.setAttribute('x', d.orig.x + w - 14); hd.setAttribute('y', d.orig.y + h - 14); sizeTag(svg, d, d.orig.x, d.orig.y, w, h); }
      else if (d.type === 'draw') { const x = Math.min(d.start.x, p.x), y = Math.min(d.start.y, p.y), w = Math.abs(snap(p.x) - snap(d.start.x)), h = Math.abs(snap(p.y) - snap(d.start.y)); d.rect.setAttribute('x', snap(x)); d.rect.setAttribute('y', snap(y)); d.rect.setAttribute('width', w); d.rect.setAttribute('height', h); sizeTag(svg, d, snap(x), snap(y), w, h); }
      return;
    }
    const g = e.target.closest('[data-asset]'); const hid = g ? g.dataset.asset : null;
    showRoom(roomUnder(e.target));
    if (hid !== mapState.hover) { svg.querySelectorAll('.hov').forEach(m => m.classList.remove('hov')); if (hid) svg.querySelectorAll(`[data-asset="${hid}"]`).forEach(m => m.classList.add('hov')); mapState.hover = hid; }
    showTip(hid, e);
  });
  svg.addEventListener('pointerleave', () => { showRoom(null); if (!mapState.drag) tip.hidden = true; svg.querySelectorAll('.hov').forEach(m => m.classList.remove('hov')); mapState.hover = null; });

  svg.addEventListener('pointercancel', e => { if (mapState.drag && e.pointerId === mapState.drag.pointerId) { mapState.drag = null; render(); } });
  svg.addEventListener('pointerdown', e => {
    if (mapState.mode !== 'edit' || e.button !== 0 || mapState.drag) return;
    const p = pt(e);
    if (mapState.placing) {
      const a = store.assets[mapState.placing]; mapState.placing = null; const at = isoView ? floorPt(raw(e)) : p;
      if (a) { const step = pushUndo({ assets: [{ id: a.id, map: a.map || null }] }); save('assets', { ...a, map: { floor: mapState.floor, x: clamp(snap(at.x), MAP_W), y: clamp(snap(at.y), MAP_H), ...keepOnMove(a.map) } }); undoToast(`${a.name} placed`, step); } else render();
      return;
    }
    const turn = e.target.closest('[data-turn]'); if (turn) { e.preventDefault(); turnThing(turn.dataset.turn, 1); return; } // the selected thing's ⟳
    // Select, Door, Wide opening and Window take a door or window out with a click (the toast can put it back); Draw room draws over them all
    const draw = mapState.tool === 'draw', door = !draw && e.target.closest('[data-door]'), win = !draw && e.target.closest('[data-window]');
    if (door) { saveMap({ doors: mapData().doors.filter(d => d.id !== door.dataset.door) }); undoToast('Door removed'); return; }
    if (win) { saveMap({ windows: mapData().windows.filter(w => w.id !== win.dataset.window) }); undoToast('Window removed'); return; }
    if (mapState.tool === 'door' || mapState.tool === 'wide') { placeDoor(isoView ? isoWallPoint(raw(e)) : p, mapState.tool === 'wide' ? 120 : 36); return; }
    if (mapState.tool === 'window') { placeWindow(isoView ? isoWallPoint(raw(e)) : p); return; }
    const handle = !draw && e.target.closest('[data-handle]'), marker = !draw && e.target.closest('[data-asset]'), rm = !draw && e.target.closest('[data-room]');
    e.preventDefault(); try { svg.setPointerCapture(e.pointerId); } catch {}
    const pid = e.pointerId, all = sel => [...svg.querySelectorAll(sel)];
    if (handle) mapState.drag = { type: 'resize', id: handle.dataset.handle, start: p, orig: { ...room(handle.dataset.handle) }, el: handle.closest('g'), pointerId: pid };
    else if (marker) { const id = marker.dataset.asset; mapState.drag = { type: 'asset', id, start: p, orig: { x: Number(marker.dataset.x), y: Number(marker.dataset.y) }, el: marker, els: all(`[data-asset="${CSS.escape(id)}"]`), pointerId: pid }; mapState.selected = null; mapState.thing = id; const th = svg.querySelector('[data-turn]'); if (th && th.dataset.turn !== id) th.remove(); } // pressed, a thing is selected (to turn); its handle goes along with a drag, another's goes
    else if (rm) { const id = rm.dataset.room; mapState.selected = id; mapState.thing = null; mapState.drag = { type: 'room', id, start: p, orig: { ...room(id) }, el: rm, lbl: svg.querySelector(`[data-label-for="${CSS.escape(id)}"]`), els: [...all(`[data-room="${CSS.escape(id)}"], [data-handle="${CSS.escape(id)}"]`), ...all(`[data-label-for="${CSS.escape(id)}"]`)], pointerId: pid }; }
    else { const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); rect.setAttribute('class', 'drawing'); rect.setAttribute('rx', '8'); $('#scratch', svg).append(rect); mapState.selected = null; mapState.thing = null; mapState.drag = { type: 'draw', start: p, rect, pointerId: pid }; }
    if (marker) { const th = svg.querySelector(`[data-turn="${CSS.escape(marker.dataset.asset)}"]`); if (th) mapState.drag.els.push(th); }
    // preventDefault keeps focus in a name box, whose rename would then be lost when the redraw removes it: leave it now, so it
    // saves (against its own room, see the change handler). The drag is already set, so the save's redraw waits for pointerup.
    const ae = document.activeElement; if (ae && ae.dataset && ae.dataset.map && /^(INPUT|TEXTAREA)$/.test(ae.tagName)) ae.blur();
  });

  svg.addEventListener('pointerup', async e => {
    const d = mapState.drag; if (!d || e.pointerId !== d.pointerId) return;
    mapState.drag = null;
    const p = pt(e); const dx = snap(p.x - d.start.x), dy = snap(p.y - d.start.y);
    const m = mapData(); const shared = (dr, r) => m.rooms.some(o => o.id !== r.id && o.floor === r.floor && o.kind !== 'outdoor' && onWall(dr, o)); // on another room's wall too (paved areas have no walls)
    if (d.type === 'room') {
      const old = m.rooms.find(r => r.id === d.id);
      if (old && (dx || dy)) {
        const nr = { ...old, x: keep(old.x + dx, old.x, MAP_W - old.w), y: keep(old.y + dy, old.y, MAP_H - old.h) }; const ddx = nr.x - old.x, ddy = nr.y - old.y;
        // doors on this room's own walls move with it; a door shared with a neighbouring room that stays put stays on the neighbour's wall
        const doors = m.doors.map(dr => dr.floor === old.floor && onWall(dr, old) && !shared(dr, old) ? { ...dr, x: dr.x + ddx, y: dr.y + ddy } : dr);
        const windows = m.windows.map(w => w.floor === old.floor && onWall(w, old) ? { ...w, x: w.x + ddx, y: w.y + ddy } : w); // on an outside wall, so the room's own
        await saveMap({ rooms: m.rooms.map(r => r.id === d.id ? nr : r), doors, windows });
      } else render();
    }
    else if (d.type === 'resize') {
      const old = m.rooms.find(r => r.id === d.id);
      if (old) {
        const nr = { ...old, w: Math.max(40, d.orig.w + dx), h: Math.max(40, d.orig.h + dy) };
        const follow = dr => { if (dr.floor !== old.floor || shared(dr, old)) return dr; if (dr.dir === 'v' && dr.x === old.x + old.w && dr.y > old.y && dr.y < old.y + old.h) return { ...dr, x: nr.x + nr.w }; if (dr.dir === 'h' && dr.y === old.y + old.h && dr.x > old.x && dr.x < old.x + old.w) return { ...dr, y: nr.y + nr.h }; return dr; };
        await saveMap({ rooms: m.rooms.map(r => r.id === d.id ? nr : r), doors: m.doors.map(follow), windows: m.windows.map(follow) }); // doors and windows on the moving right and bottom walls go with them
      } else render();
    }
    else if (d.type === 'asset') { const a = store.assets[d.id]; const pos = { floor: mapState.floor, x: keep(snap(d.orig.x + dx), d.orig.x, MAP_W), y: keep(snap(d.orig.y + dy), d.orig.y, MAP_H), ...keepOnMove(a.map) }; if (dx || dy) { pushUndo({ assets: [{ id: a.id, map: a.map || null }] }); await save('assets', { ...a, map: pos }); } else render(); } // a press without a move only selects it (to turn); pinning a room's thing takes a drag. Pinned, it keeps the way it faces
    else if (d.type === 'draw') {
      d.rect.remove();
      const cx = v => clamp(snap(v), MAP_W), cy = v => clamp(snap(v), MAP_H); // a drag that started in the margin still draws on the canvas
      const x = Math.min(cx(d.start.x), cx(p.x)), y = Math.min(cy(d.start.y), cy(p.y)), w = Math.abs(cx(p.x) - cx(d.start.x)), h = Math.abs(cy(p.y) - cy(d.start.y));
      if (w >= 40 && h >= 40) { const r = { id: uid(), floor: mapState.floor, name: 'New room', x, y, w, h, color: m.rooms.length % 6 }; mapState.selected = r.id; if (mapState.tool === 'draw') mapState.tool = null; saveMap({ rooms: [...m.rooms, r] }); const inp = $('#room-name'); if (inp) { inp.focus(); inp.select(); } } // Draw room draws one piece, then it is Select again, with the new piece's name ready to type
      else render();
    }
    if (mapState.pendingRender) { mapState.pendingRender = false; render(); }
  });

  svg.addEventListener('click', e => {
    if (mapState.mode !== 'view' || mapState.panned) return;
    const target = e.target === svg ? document.elementFromPoint(e.clientX, e.clientY) || e.target : e.target; // in case the pointer was captured
    const f = target.closest('[data-focus]'); if (f) { focusRoom(svg, wrap, f.dataset.focus); return; }
    if (e.pointerType === 'touch' || e.pointerType === 'pen') showRoom(roomUnder(target));
    const g = target.closest('[data-asset]'); if (g) { selectAsset(g.dataset.asset, false, 'user'); return; }
    if (mapState.sel) { closeCard(); return; }
    const rm = target.closest('[data-room]'); const r = rm && room(rm.dataset.room); if (r && e.detail === 1) focusRoom(svg, wrap, roomKey(r));
  });
  if (mapState.onKey) document.removeEventListener('keydown', mapState.onKey); // one at a time: every rebuild binds the new drawing's
  document.addEventListener('keydown', mapState.onKey = function onKey(e) {
    if (!document.body.contains(svg)) { document.removeEventListener('keydown', onKey); return; }
    if (/input|textarea|select/i.test(e.target.tagName) || document.querySelector('dialog[open]') || mapState.mode !== 'view') return;
    if (e.key === 'Escape' && mapState.sel) { closeCard(); return; }
    const placed = resolvePlaced(mapState.floor).filter(p => !p.lost);
    if ((e.key === '[' || e.key === ']') && placed.length) { e.preventDefault(); const cur = placed.findIndex(p => p.a.id === (store.assets[mapState.sel] ? (hostOf(store.assets[mapState.sel]) || store.assets[mapState.sel]).id : null)); const nx = cur < 0 ? (e.key === ']' ? 0 : placed.length - 1) : (cur + (e.key === ']' ? 1 : placed.length - 1)) % placed.length; selectAsset(placed[nx].a.id, true, 'key'); }
  });
  svg.addEventListener('dblclick', e => { if (mapState.mode !== 'view') return; const rm = e.target.closest('[data-room]'); const r = rm && mapData().rooms.find(x => x.id === rm.dataset.room); if (r) focusRoom(svg, wrap, roomKey(r)); else setCam(svg, wrap, null); });
  if (mapState.focus) { const k = mapState.focus; mapState.focus = null; focusRoom(svg, wrap, k, false); }
  if (mapState.focusAsset) { const id = mapState.focusAsset; mapState.focusAsset = null; const a = store.assets[id]; if (a) focusAsset(svg, wrap, (hostOf(a) || a).id, false); }
  if (mapState.ro) { mapState.ro.disconnect(); mapState.ro = null; }
  if (wrap.classList.contains('labels')) {
    fitLabels(svg, wrap); const ro = mapState.ro = new ResizeObserver(() => { if (svg.isConnected) { if (Math.abs(svg.getBoundingClientRect().width - (svg._w || 0)) > 1) forgetLabels(svg, wrap); fitLabels(svg, wrap); } else { ro.disconnect(); if (mapState.ro === ro) mapState.ro = null; } }); ro.observe(svg); ro.observe($('#main')); // a wider or narrower drawing changes how big the names must be (and how Chrome sets their text); leaving the map resizes #main, and the old drawing is let go
    if (document.fonts && document.fonts.status !== 'loaded') document.fonts.ready.then(() => { if (svg.isConnected) { forgetLabels(svg, wrap); fitLabels(svg, wrap); } }); // names measured in the fallback font are measured again in IBM Plex Mono
  }
  for (const el of svg.querySelectorAll('.rlabel, .plabel')) getComputedStyle(el).opacity; wrap.classList.remove('fitting'); // the names' styles settle before transitions come back
  bindEdit(svg, wrap);
  // pointing at or tabbing to a row in the side list lights its thing; off the rows, the picked thing's host (or nothing) stays lit
  const selHost = () => { const a = store.assets[mapState.sel]; return a ? (hostOf(a) || a).id : null; };
  const lightRow = el => { const li = el.closest('[data-hl]'); light(li ? li.dataset.hl : selHost()); };
  wrap.parentElement.addEventListener('pointerover', e => lightRow(e.target));
  wrap.parentElement.addEventListener('focusin', e => { if (e.target.closest('[data-hl]')) lightRow(e.target); });
  wrap.parentElement.addEventListener('focusout', e => { const to = e.relatedTarget; if (e.target.closest('[data-hl]') && !(to && to.closest && to.closest('[data-hl]'))) light(selHost()); });
}

// ---- camera: the SVG viewBox is the camera. Zoom around the cursor (wheel or pinch), drag to pan, click a room name to frame it.
const vbOf = svg => { const v = svg.viewBox.baseVal; return { x: v.x, y: v.y, w: v.width, h: v.height }; };
// a screen position in the drawing's own units, through the SVG's matrix (exact even when the drawing is letterboxed in its box)
function svgPoint(svg, clientX, clientY) { const m = svg.getScreenCTM(); if (!m) return { x: 0, y: 0 }; const p = svg.createSVGPoint(); p.x = clientX; p.y = clientY; const q = p.matrixTransform(m.inverse()); return { x: q.x, y: q.y }; }
// Where the drawing stands in its box on screen: every camera has the floor's shape, centred across and (plan under a title) at the bottom
function contentBox(svg) {
  const b = svg.getBoundingClientRect(), v = mapState.base || vbOf(svg), ppu = Math.min(b.width / v.w, b.height / v.h) || 1, w = v.w * ppu, h = v.h * ppu;
  return { left: b.left + (b.width - w) / 2, top: b.top + (b.height - h) * (/YMax/.test(svg.getAttribute('preserveAspectRatio') || '') ? 1 : 0.5), width: w, height: h };
}
// The share of the drawing's width a floating card covers on its right (0 in the rail, on a phone, or with no card open)
function cardCover(svg, wrap) {
  const c = wrap.querySelector(':scope > .map-card'); if (!c || c.hidden || getComputedStyle(c).position !== 'absolute') return 0;
  const k = contentBox(svg); return k.width ? Math.max(0, Math.min(0.9, (k.left + k.width - c.getBoundingClientRect().left + 12) / k.width)) : 0;
}
// The floating card covers the right of the drawing: when the selected thing would stand under it (or off the drawing) once the
// camera reaches its target, the camera slides, at the same zoom and no further than it must, until the thing stands clear just left
// of the card. Closing the card slides the floor back (bindMap's closeCard).
function clearCard(svg, wrap, id) {
  const mk = svg.querySelector(`.marker[data-asset="${CSS.escape(id)}"]`), card = wrap.querySelector(':scope > .map-card'); if (!mk || !cardCover(svg, wrap)) return;
  const k = contentBox(svg), c = card.getBoundingClientRect(), w = wrap.getBoundingClientRect(), t = mapState.cam || mapState.base, sc = k.width / t.w; // sc: screen pixels per unit at the target
  const q = mk.getBoundingClientRect(), p = svgPoint(svg, q.left, q.top), p2 = svgPoint(svg, q.right, q.bottom); // the thing in drawing units, whatever frame an animation is on
  const r = { left: k.left + (p.x - t.x) * sc, top: k.top + (p.y - t.y) * sc, width: (p2.x - p.x) * sc, height: (p2.y - p.y) * sc }; r.right = r.left + r.width; r.bottom = r.top + r.height; // and on screen at the target
  const fl = k.left + 12, fr = c.left - 12, ft = Math.max(k.top, w.top) + 12, fb = Math.min(k.top + k.height, w.bottom) - 12;
  if (r.left >= fl && r.right <= fr && r.top >= ft && r.bottom <= fb) return; // in the clear already: the camera stays
  const within = (v, lo, hi) => lo > hi ? (lo + hi) / 2 : Math.min(Math.max(v, lo), hi); // too big for the space: its middle
  const sx = within(r.left + r.width / 2, fl + 24 + r.width / 2, fr - 24 - r.width / 2), sy = within(r.top + r.height / 2, ft + 24 + r.height / 2, fb - 24 - r.height / 2);
  const cc = mapState.cardCam, before = cc && sameCam(mapState.cam, cc.after) ? cc.before : mapState.cam; // a second card keeps the view from before the first
  setCam(svg, wrap, { x: (p.x + p2.x) / 2 - (sx - k.left) / sc, y: (p.y + p2.y) / 2 - (sy - k.top) / sc, w: t.w, h: t.h });
  mapState.cardCam = { before, after: mapState.cam };
}
// Whole floor (the button): beside a floating card, the whole floor slides over as far as the selected thing needs to stand clear
function wholeFloor(svg, wrap) { setCam(svg, wrap, null); const a = store.assets[mapState.sel]; if (a) clearCard(svg, wrap, (hostOf(a) || a).id); }
const sameCam =(p, q) => (!p && !q) || (!!p && !!q && ['x', 'y', 'w', 'h'].every(k => Math.abs(p[k] - q[k]) < 0.5));
// keep the zoom between 1x and 8x and the view over the floor. pad: the share a floating card covers, which the floor may slide out
// from under (so at 1x too, where the view is otherwise the whole floor)
function clampCam(cam, pad = 0) {
  const base = mapState.base; if (!cam) return null;
  const w = Math.min(base.w, Math.max(base.w / 8, cam.w)), h = w * base.h / base.w;
  const out = { x: Math.min(Math.max(cam.x, base.x - w * 0.25), base.x + base.w - w * 0.75 * (1 - pad)), y: Math.min(Math.max(cam.y, base.y - h * 0.25), base.y + base.h - h * 0.75), w, h };
  return w >= base.w - 0.5 && (!pad || sameCam({ ...out, x: base.x, y: base.y }, out)) ? null : out;
}
function setCam(svg, wrap, cam, animate = true) {
  const base = mapState.base, pad = cardCover(svg, wrap);
  cam = clampCam(cam, pad);
  const target = cam || base; const from = vbOf(svg);
  mapState.cam = cam ? { ...cam, floor: mapState.floor, view: mapState.view } : null;
  svg.querySelectorAll('[data-focus].pin').forEach(l => l.classList.remove('pin'));
  wrap.classList.toggle('zoomed', !!cam && base.w / target.w >= 1.8); wrap.classList.toggle('framed', !!cam); // framed: off the whole floor, so the title block takes a pane (styles.css)
  const box = svg.getBoundingClientRect(); const ppu = Math.min(box.width / target.w, box.height / target.h) || 1; // screen pixels per map unit
  wrap.style.setProperty('--lscale', Math.min(1, 1.1 / ppu).toFixed(3)); // labels keep a readable size on screen as the camera comes closer
  fitLabels(svg, wrap, ppu);
  wrap.querySelector('.map-reset').hidden = !cam || (pad > 0 && cam.w >= base.w - 0.5); roomHud(svg); // at 1x beside a floating card the floor is only slid over for the card: no more floor to show. The title's room goes with the pin dropped above (focusRoom pins it again)
  const apply = v => { svg.setAttribute('viewBox', `${v.x.toFixed(1)} ${v.y.toFixed(1)} ${v.w.toFixed(1)} ${v.h.toFixed(1)}`); pinScale(svg, v, box); };
  if (!animate || matchMedia('(prefers-reduced-motion: reduce)').matches) { cancelAnimationFrame(mapState.anim); apply(target); return; } // a slide still running would carry on over this camera
  const t0 = performance.now(); cancelAnimationFrame(mapState.anim);
  const step = now => { const t = Math.min(1, (now - t0) / 240), e = 1 - Math.pow(1 - t, 3); apply({ x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e, w: from.w + (target.w - from.w) * e, h: from.h + (target.h - from.h) * e }); if (t < 1) mapState.anim = requestAnimationFrame(step); };
  mapState.anim = requestAnimationFrame(step);
}
// With Labels on, every room name stands on the drawing, 10.5-21 px tall on screen whatever the zoom. Names may not cover each other,
// and must fit their room (in 3D, its floor's width at the spot); a name can take its room's other spots (3D), or two lines and, only to
// get clear of the things, its room's top, middle, bottom or a side (Plan). As many names as
// fit at 8 px are placed first (biggest rooms first), then each grows as far as its neighbours allow. Only a name that fits nowhere
// steps aside (.crowd), and the title block counts those. Names are click-through (styles.css). Sizes come from getBBox in drawing
// units, measured once per drawing (and again after a resize or a late web font) with the camera on the whole floor: Chrome sets
// SVG text at its size on screen, so a box measured zoomed in comes out a little different, and the same camera must always give
// the same names. A pan keeps the zoom, so it changes nothing here.
const forgetLabels = (svg, wrap) => { svg._things = null; for (const l of svg.querySelectorAll('.rlabel, .plabel')) l._ways = null; wrap._ppu = null; }; // measure again on the next pass
function fitLabels(svg, wrap, ppu = null) {
  if (!wrap.classList.contains('labels')) return;
  if (ppu == null) { const box = svg.getBoundingClientRect(), v = mapState.cam || mapState.base || vbOf(svg); ppu = Math.min(box.width / v.w, box.height / v.h) || 1; } // the camera's target, not a frame of its animation
  if (wrap._ppu === ppu) return; wrap._ppu = ppu;
  const iso = wrap.classList.contains('iso'), px = iso ? 19 : 13; // the room-label font size in drawing units
  const sAt = p => Math.min(Math.max(1, 10.5 / (px * p)), (iso ? 21 : 15) / (px * p)), s = sAt(ppu);
  const lo = Math.min(s, 8 / (px * ppu)), ks = [0, 1, 2, 3].map(i => s * Math.pow(lo / s, i / 3)); // four sizes, the last 8 px on screen
  const m = mapData(), here = m.rooms.filter(r => r.floor === mapState.floor), area = k => here.filter(r => roomKey(r) === k).reduce((n, r) => n + r.w * r.h, 0);
  const scaled = (b, k, at = 0.5, ax = 0.5, dx = 0, dy = 0) => { const ox = b.x + b.width * ax, oy = b.y + b.height * at; return { x0: ox - (ox - b.x) * k + dx, x1: ox + (b.x + b.width - ox) * k + dx, y0: oy - (oy - b.y) * k + dy, y1: oy + (b.y + b.height - oy) * k + dy }; }; // at, ax: where the transform origin sits (0 top/left to 1 bottom/right)
  const px6 = 6 / ppu, px1 = 1 / ppu, hit = (p, q) => p.x0 < q.x1 + px6 && p.x1 > q.x0 - px6 && p.y0 < q.y1 + px1 && p.y1 > q.y0 - px1; // 6 px apart side by side, so two names do not read as one; stacked, the text box's own leading is the gap
  const els = [...svg.querySelectorAll(iso ? '.rlabel' : '.plabel')].sort((p, q) => area(q.dataset.focus) - area(p.dataset.focus));
  let settle = false; // a pass outside bindMap that measures sets its names without animating them (see the end)
  if (!svg._things || els.some(el => !el._ways)) { // measured on the whole floor with the names at the size they take there, then the camera and sizes go back
    const vb = svg.getAttribute('viewBox'), b0 = mapState.base || vbOf(svg), box = svg.getBoundingClientRect();
    settle = !wrap.classList.contains('fitting'); wrap.classList.add('fitting'); svg.setAttribute('viewBox', `${b0.x} ${b0.y} ${b0.w} ${b0.h}`); wrap.style.setProperty('--rscale', sAt(Math.min(box.width / b0.w, box.height / b0.h) || 1).toFixed(3)); for (const el of els) el.style.removeProperty('--s');
    for (const el of els) if (!el._ways) { // the ways this name can stand: 3D at each spot isoSvg found in its room, Plan on one line or (two or more words) on two
      const r = el._room = !iso && here.filter(r => roomKey(r) === el.dataset.focus).sort((p, q) => q.w * q.h - p.w * p.h)[0]; // Plan: the room's biggest piece
      const ms = iso ? [] : [false, true].flatMap(two => planLines(el, two) ? [{ two, b: el.getBBox() }] : []); // set, then measure, each in turn
      // Plan, at planLabel's spot first, then with its box's top, middle or bottom at the room's (ay: that point of the box, ty: where it goes), then a quarter of the way to either side
      const spots = r ? [[0, null, 0], [0, 0, r.y + 10], [0, 0.5, r.y + r.h / 2], [0, 1, r.y + r.h - 8], [-r.w / 4, null, 0], [r.w / 4, null, 0]] : [[0, null, 0]];
      el._ways = iso ? [[0, 0], ...(el.dataset.alt || '').split(' ').filter(Boolean).map(p => p.split(',').map(Number))].map(([dx, dy], i) => ({ dx, dy, b: el.getBBox(), span: Number((el.dataset.span || '').split(' ')[i]) || 0 }))
        : spots.flatMap(([dx, ay, ty]) => ms.map(m => ({ ...m, dx, dy: 0, ay, ty })));
      el._at = iso ? 0.5 : el.classList.contains('low') ? 1 : 0;
    }
    // a thing's own shape, not the ring that marks it when picked; plan markers stand at a translate
    svg._things = svg._things || [...svg.querySelectorAll('.marker')].map(m => { const t = m.transform.baseVal.consolidate(), e = t ? t.matrix.e : 0, f = t ? t.matrix.f : 0; const bs = [...m.children].filter(c => c.getBBox && !c.classList.contains('foot-ring')).map(c => c.getBBox()).filter(b => b.width || b.height); if (!bs.length) bs.push(m.getBBox()); return { x0: Math.min(...bs.map(b => b.x)) + e, x1: Math.max(...bs.map(b => b.x + b.width)) + e, y0: Math.min(...bs.map(b => b.y)) + f, y1: Math.max(...bs.map(b => b.y + b.height)) + f }; });
    svg._w = box.width; if (vb) svg.setAttribute('viewBox', vb);
  }
  wrap.style.setProperty('--rscale', s.toFixed(3));
  const inRoom = (el, b, w) => iso ? !w.span || b.x1 - b.x0 <= w.span * 1.3 : !el._room || (b.x0 >= el._room.x - 4 && b.x1 <= el._room.x + el._room.w + 4 && b.y0 >= el._room.y - 2 && b.y1 <= el._room.y + el._room.h + 2); // inside its room, give or take a little: in 3D the floor's width across the screen at the spot, in Plan its walls (4 units: half a wall and the last letter's spacing)
  const things = svg._things;
  const clear = b => !things.some(t => b.x0 < t.x1 && b.x1 > t.x0 && b.y0 < t.y1 && b.y1 > t.y0);
  // the first way that fits, biggest size first; with dodge, at each size a spot clear of the things on the floor is tried before
  // the others (a name never shrinks just to dodge a thing). Plan's moved spots are only for getting clear: else planLabel's spot
  const first = (el, sizes, others, dodge) => { for (const k of sizes) for (const d of dodge ? [true, false] : [false]) for (let w of el._ways) {
    if (!iso && !d && (w.ay != null || w.dx)) continue;
    let b = scaled(w.b, k, el._at, 0.5, w.dx, w.dy); if (w.ay != null) { const dy = w.ty - (b.y0 + w.ay * (b.y1 - b.y0)); b = { ...b, y0: b.y0 + dy, y1: b.y1 + dy }; w = { ...w, dy }; }
    if (inRoom(el, b, w) && !others.some(t => hit(b, t)) && (!d || clear(b))) return { ...w, k, b }; } return null; };
  // first as many names as fit at the smallest size, then each (biggest rooms first) grows as far as the names around it allow
  const got = new Map();
  for (const el of els) { const g = first(el, [lo], [...got.values()].map(v => v.b), false); if (g) got.set(el, g); }
  for (const [el, g] of got) got.set(el, first(el, ks.filter(k => k > g.k - 1e-6), [...got].filter(([e]) => e !== el).map(([, v]) => v.b), true) || g);
  for (const el of els) {
    const g = got.get(el); if (!iso) planLines(el, !!(g && g.two));
    el.classList.toggle('crowd', !g); if (!g) continue;
    el.style.setProperty('--s', g.k.toFixed(3)); el.style.setProperty('--at', `${g.dx}px, ${g.dy}px`);
  }
  const hidden = els.length - got.size, cue = wrap.querySelector('.map-crowd'); if (cue) cue.textContent = hidden ? `${hidden} name${hidden === 1 ? '' : 's'} hidden · zoom in` : '';
  if (settle) { for (const el of els) getComputedStyle(el).transform; wrap.classList.remove('fitting'); }
}
// Plan: a name of two or more words can stand on two lines, broken at the space that best balances them; its count chip moves a
// line down with it (a paved area's name, which hangs from the front of the area, grows upward instead). False: no space to break at.
function planLines(el, two) {
  const t = el.querySelector('.room-label'); if (!t) return false; const name = el.dataset.name || (el.dataset.name = t.textContent);
  const cuts = [...name].flatMap((c, i) => c === ' ' ? [i] : []); if (two && !cuts.length) return false;
  if (el.dataset.two === String(two) || (!two && !el.dataset.two)) return true;
  el.dataset.two = two; const chip = el.querySelector('.chip'), low = el.classList.contains('low'), lh = 15;
  if (!two) { t.textContent = name; if (chip) chip.removeAttribute('transform'); return true; }
  const i = cuts.reduce((b, j) => Math.max(j, name.length - j) < Math.max(b, name.length - b) ? j : b), x = t.getAttribute('x');
  t.innerHTML = `<tspan x="${x}" dy="${low ? -lh : 0}">${esc(name.slice(0, i))}</tspan><tspan x="${x}" dy="${lh}">${esc(name.slice(i + 1))}</tspan>`;
  if (chip && !low) chip.setAttribute('transform', `translate(0 ${lh})`);
  return true;
}
function focusRoom(svg, wrap, key, animate = true) {
  const pieces = mapData().rooms.filter(r => r.floor === mapState.floor && roomKey(r) === key); if (!pieces.length) return;
  const pts = [];
  for (const r of pieces) { const zr = r.kind === 'outdoor' ? -SLAB : 0; const cs = [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]]; for (const [x, y] of cs) { if (mapState.view === 'iso') { pts.push(isoP(x, y, zr - 6)); pts.push(isoP(x, y, zr + 110)); } else pts.push({ X: x, Y: y }); } }
  const x0 = Math.min(...pts.map(p => p.X)) - 40, x1 = Math.max(...pts.map(p => p.X)) + 40, y0 = Math.min(...pts.map(p => p.Y)) - 30, rb = Math.max(...pts.map(p => p.Y)); let y1 = rb + 50;
  const base = mapState.base, t = svg.dataset.foot && wrap.querySelector('.sheet-title');
  // Plan beside the rail: the title block, with its pane once framed, stands on the foot of the drawing, so the frame runs on down until
  // the room's bottom (rb) ends clear of it: its height, its 18 px from the sheet's edge, the pane's 8 px and 16 px of air (as planFoot does
  // for the whole floor). A wide room keeps its size and only slides up (yw); past that the frame grows taller, as little as it takes.
  if (t) { const b = svg.getBoundingClientRect(), need = t.offsetHeight + 18 + 8 + 16, hw = (x1 - x0) * base.h / base.w, c = Math.min(b.width * base.h / base.w, b.height); // c / the frame's height: screen px per unit
    if (b.height > need * 2) { const yw = 2 * (rb - (b.height / 2 - need) * hw / c) - y0; y1 = Math.max(y1, yw - y0 <= hw ? yw : y0 + (rb - y0) * c / (b.height / 2 + c / 2 - need)); } }
  let w = x1 - x0, h = y1 - y0;
  if (w / h < base.w / base.h) w = h * base.w / base.h; else h = w * base.h / base.w;
  setCam(svg, wrap, { x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - h / 2, w, h }, animate);
  if (mapState.cam) svg.querySelectorAll(`[data-focus="${CSS.escape(key)}"]`).forEach(l => l.classList.add('pin'));
  roomHud(svg);
}
// The room under the pointer (or the one the camera frames) named in the corner of the sheet, with how many things are in it.
function roomHud(svg) {
  const el = document.getElementById('sheet-room'); if (!el) return;
  const pin = svg.querySelector('[data-focus].pin'); const key = mapState.hoverRoom || (pin && pin.dataset.focus);
  const r = key && mapData().rooms.find(x => x.floor === mapState.floor && roomKey(x) === key);
  if (!r) { el.textContent = ''; el.closest('.sheet-title').classList.remove('has-room'); return; }
  const n = list('assets').filter(a => placeOf(a).key === `${mapState.floor}|${key}`).length;
  el.innerHTML = `<i aria-hidden="true">›</i>${esc(r.name)}${n ? `<small>${n} thing${n === 1 ? '' : 's'}</small>` : ''}`; el.closest('.sheet-title').classList.add('has-room');
}
function focusAsset(svg, wrap, id, animate = true) {
  const p = resolvePlaced(mapState.floor).find(p => p.a.id === id && !p.lost); if (!p) return;
  const { w, d, h } = p.shape; const z0 = baseZOf(p); const pts = [];
  const top = thingTop(p) + 30; // its top, and room for its parts count or its pin
  for (const [x, y] of [[p.x - w / 2, p.y - d / 2], [p.x + w / 2, p.y - d / 2], [p.x - w / 2, p.y + d / 2], [p.x + w / 2, p.y + d / 2]]) { if (mapState.view === 'iso') { pts.push(isoP(x, y, z0 - 10)); pts.push(isoP(x, y, z0 + top)); } else pts.push({ X: x, Y: y }); }
  const m = mapState.view === 'iso' ? 60 : 80;
  const x0 = Math.min(...pts.map(q => q.X)) - m, x1 = Math.max(...pts.map(q => q.X)) + m, y0 = Math.min(...pts.map(q => q.Y)) - m, y1 = Math.max(...pts.map(q => q.Y)) + m;
  const base = mapState.base; let cw = Math.max(x1 - x0, base.w / 6), ch = Math.max(y1 - y0, base.h / 6);
  if (cw / ch < base.w / base.h) cw = ch * base.w / base.h; else ch = cw * base.h / base.w;
  const free = 1 - cardCover(svg, wrap); // centred in the space left of a floating card
  setCam(svg, wrap, { x: (x0 + x1) / 2 - cw * free / 2, y: (y0 + y1) / 2 - ch / 2, w: cw, h: ch }, animate);
}
// Plan beside the rail: the title block stands on the foot of the drawing at a fixed size on screen, so the whole-floor view runs on
// down (never shrinks) until the rooms end clear of it: its height, its 18 px from the sheet's edge and 16 px of air.
function planFoot(svg, wrap) {
  const f = svg.dataset.foot, t = wrap.querySelector('.sheet-title'); if (!f || !t) return false;
  const [x, y, w, h] = f.split(' ').map(Number), b = svg.getBoundingClientRect(), need = t.offsetHeight + 18 + 16, k = h - 110; // k: the strip above and the rooms, in units
  const s = b.width / w, H1 = 2 * (need - b.height / 2) / s + 2 * k; // still as wide as the box (centred, the spare height shared above and below)
  const H = b.height <= need * 2 ? h : Math.max(h, H1 * s <= b.height ? H1 : k * b.height / (b.height - need)); // else as tall as the box, a little narrower
  const v = { x, y, w, h: H }; if (mapState.base && sameCam(v, mapState.base)) return false;
  mapState.base = v; return true;
}
function bindCamera(svg, wrap) {
  mapState.base = null; if (planFoot(svg, wrap)) { const b = mapState.base; svg.setAttribute('viewBox', `${b.x} ${b.y} ${b.w} ${b.h.toFixed(1)}`); }
  mapState.base = vbOf(svg);
  const cam = mapState.cam; if (cam && cam.floor === mapState.floor && cam.view === mapState.view && mapState.mode === 'view') setCam(svg, wrap, cam, false); else { mapState.cam = null; wrap.querySelector('.map-reset').hidden = true; pinScale(svg); }
  const pinRo = new ResizeObserver(() => { // a wider or narrower window, or a phone turned; beside the rail the plan's foot is fitted again first
    if (!svg.isConnected) { pinRo.disconnect(); return; }
    if (planFoot(svg, wrap)) { const b = mapState.base; if (mapState.cam) setCam(svg, wrap, mapState.cam, false); else { svg.setAttribute('viewBox', `${b.x} ${b.y} ${b.w} ${b.h.toFixed(1)}`); fitLabels(svg, wrap); } }
    pinScale(svg);
  }); pinRo.observe(svg);
  const unit = () => { const m = svg.getScreenCTM(); return m ? 1 / m.a : 1; }; // svg units per screen pixel
  const zoomAt = (clientX, clientY, factor) => { const v = vbOf(svg); const q = svgPoint(svg, clientX, clientY); setCam(svg, wrap, { x: q.x - (q.x - v.x) / factor, y: q.y - (q.y - v.y) / factor, w: v.w / factor, h: v.h / factor }, false); }; // the point under the cursor stays put
  svg.addEventListener('wheel', e => { if (mapState.mode !== 'view') return; e.preventDefault(); zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0016)); }, { passive: false });
  const pointers = new Map(); let pan = null, pinch = null;
  svg.addEventListener('pointerdown', e => {
    if (mapState.mode !== 'view' || e.button !== 0) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); // capture only once a pan really starts, or a plain click would be retargeted to the svg
    mapState.panned = false;
    if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) }; pan = null; }
    else pan = { x: e.clientX, y: e.clientY, v: vbOf(svg) };
  });
  svg.addEventListener('pointermove', e => {
    if (!pointers.has(e.pointerId)) return;
    if (!e.buttons) { end(e); return; } // let go off the drawing, so its pointerup never came here: forget the press, or a plain hover would pan and hold every redraw
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const grab = () => { for (const id of pointers.keys()) try { svg.setPointerCapture(id); } catch {} mapState.gesture = svg; }; // captured, so its pointerup comes here: redraws wait for it (render)
    if (pinch && pointers.size === 2) { const [a, b] = [...pointers.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y); if (d > 0 && pinch.d > 0) zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, d / pinch.d); pinch.d = d; if (!mapState.panned) grab(); mapState.panned = true; return; }
    if (!pan) return;
    const dx = e.clientX - pan.x, dy = e.clientY - pan.y; if (!mapState.panned && Math.hypot(dx, dy) < 4) return;
    if (!mapState.panned) grab(); mapState.panned = true; wrap.classList.add('panning'); const u = unit();
    if (mapState.cam || vbOf(svg).w < mapState.base.w || cardCover(svg, wrap)) setCam(svg, wrap, { x: pan.v.x - dx * u, y: pan.v.y - dy * u, w: pan.v.w, h: pan.v.h }, false);
  });
  // the last finger up: a redraw held back by the pan runs after the click that follows, which must still see this drawing
  const end = e => { pointers.delete(e.pointerId); if (pointers.size < 2) pinch = null; if (!pointers.size) { pan = null; wrap.classList.remove('panning'); if (mapState.gesture === svg) mapState.gesture = null; setTimeout(() => { mapState.panned = false; if (mapState.pendingRender && !mapState.drag && !mapState.gesture) { mapState.pendingRender = false; render(); } }, 0); } };
  svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end);
  svg.addEventListener('lostpointercapture', e => { if (e.target === svg && pointers.has(e.pointerId)) end(e); }); // a capture lost with no pointerup; only the svg's own: a touch starts captured to the shape under it, and grab() moving that here bubbles up too
}

// Put a door on the nearest wall to the click, centered on the click and kept inside that stretch of wall.
function placeDoor(p, w) {
  const m = mapData(); const rooms = m.rooms.filter(r => r.floor === mapState.floor && r.kind !== 'outdoor'); const groups = roomGroups(rooms);
  let best = null;
  for (const r of rooms) for (const e of roomEdges(r, groups.get(roomKey(r)))) {
    const horiz = e.y0 === e.y1;
    const t = horiz ? Math.min(Math.max(p.x, e.x0), e.x1) : Math.min(Math.max(p.y, e.y0), e.y1);
    const dist = horiz ? Math.hypot(p.x - t, p.y - e.y0) : Math.hypot(p.x - e.x0, p.y - t);
    if (dist <= 16 && (!best || dist < best.dist)) best = { dist, e, horiz, t };
  }
  if (!best) { toast('Click closer to a wall'); return; }
  // the stretch of this wall that faces the same room as the click (or the outside): an opening stays between the two rooms it joins
  const { e, horiz } = best; const nx = horiz ? 0 : e.side === 'left' ? -1 : 1, ny = horiz ? (e.side === 'top' ? -1 : 1) : 0;
  const lo0 = horiz ? e.x0 : e.y0, hi0 = horiz ? e.x1 : e.y1;
  const across = v => { const x = (horiz ? v : e.x0) + nx * 0.5, y = (horiz ? e.y0 : v) + ny * 0.5; const o = rooms.find(o => x > o.x && x < o.x + o.w && y > o.y && y < o.y + o.h); return o ? roomKey(o) : null; };
  const t0 = Math.min(Math.max(best.t, lo0 + 1), hi0 - 1); const who = across(t0);
  let a = t0, b = t0; while (a - 1 > lo0 && across(a - 1) === who) a = Math.max(lo0, a - SNAP / 2); while (b + 1 < hi0 && across(b + 1) === who) b = Math.min(hi0, b + SNAP / 2);
  a = Math.max(lo0, Math.round(a / SNAP) * SNAP); b = Math.min(hi0, Math.round(b / SNAP) * SNAP);
  const width = Math.min(w, b - a); // a wall shorter than the opening is opened along its whole length
  if (width < 20) { toast('That stretch of wall is too short for an opening'); return; }
  const c = Math.min(Math.max(Math.round(best.t / SNAP) * SNAP, a + width / 2), b - width / 2);
  const d = { id: uid(), floor: mapState.floor, x: horiz ? c : e.x0, y: horiz ? e.y0 : c, dir: horiz ? 'h' : 'v', w: width, ...(w >= 80 ? { open: true } : {}) }; // open: a doorless opening, however narrow the wall made it
  // a new opening replaces a door that sits wholly inside it on the same wall line (a door that only overlaps it stays)
  const inside = o => o.floor === d.floor && o.dir === d.dir && (horiz ? o.y === d.y : o.x === d.x) && Math.abs((horiz ? o.x - d.x : o.y - d.y)) + o.w / 2 <= d.w / 2;
  saveMap({ doors: [...m.doors.filter(o => !inside(o)), d] });
}
// Put a window on the outside wall nearest the click, 4 ft wide (less where the wall is shorter), centered on the click and kept to
// the stretch of that wall with the outdoors beyond it, clear of its doors and other windows and a little in from its corners
function placeWindow(p) {
  const m = mapData(); const rooms = m.rooms.filter(r => r.floor === mapState.floor && r.kind !== 'outdoor'); const groups = roomGroups(rooms);
  let best = null;
  for (const r of rooms) for (const e of roomEdges(r, groups.get(roomKey(r)))) {
    const horiz = e.y0 === e.y1, t = horiz ? Math.min(Math.max(p.x, e.x0), e.x1) : Math.min(Math.max(p.y, e.y0), e.y1);
    const dist = horiz ? Math.hypot(p.x - t, p.y - e.y0) : Math.hypot(p.x - e.x0, p.y - t);
    if (dist <= 16 && (!best || dist < best.dist)) best = { dist, e, horiz, t };
  }
  if (!best) { toast('Click closer to a wall'); return; }
  const { e, horiz } = best, nx = horiz ? 0 : e.side === 'left' ? -1 : 1, ny = horiz ? (e.side === 'top' ? -1 : 1) : 0, lo0 = (horiz ? e.x0 : e.y0) + 6, hi0 = (horiz ? e.x1 : e.y1) - 6;
  const indoors = v => { const x = (horiz ? v : e.x0) + nx * 0.5, y = (horiz ? e.y0 : v) + ny * 0.5; return rooms.some(o => x > o.x && x < o.x + o.w && y > o.y && y < o.y + o.h); };
  const taken = v => [...m.doors, ...m.windows].some(o => o.floor === mapState.floor && o.dir === (horiz ? 'h' : 'v') && (horiz ? o.y === e.y0 : o.x === e.x0) && Math.abs((horiz ? o.x : o.y) - v) < o.w / 2 + 2);
  const t0 = Math.min(Math.max(best.t, lo0), hi0);
  if (indoors(t0)) { toast('Windows go on outside walls'); return; }
  if (taken(t0)) { toast('There’s a door or window there already'); return; }
  let a = t0, b = t0; while (a - 1 > lo0 && !indoors(a - 1) && !taken(a - 1)) a = Math.max(lo0, a - SNAP / 2); while (b + 1 < hi0 && !indoors(b + 1) && !taken(b + 1)) b = Math.min(hi0, b + SNAP / 2);
  const width = Math.min(WIN_W, Math.floor((b - a) / SNAP) * SNAP);
  if (width < 20) { toast('That stretch of wall is too short for a window'); return; }
  const c = Math.round(Math.min(Math.max(Math.round(best.t / SNAP) * SNAP, a + width / 2), b - width / 2));
  saveMap({ windows: [...m.windows, { id: uid(), floor: mapState.floor, x: horiz ? c : e.x0, y: horiz ? e.y0 : c, dir: horiz ? 'h' : 'v', w: width }] });
}
// While a room is drawn or resized its size in feet stands in its middle, about 13 px tall on screen whatever the drawing's size
function sizeTag(svg, d, x, y, w, h) {
  const top = $('#scratch-top', svg); // 3D: the tag stands upright over the projected middle
  if (!d.tag) { d.tag = document.createElementNS('http://www.w3.org/2000/svg', 'text'); d.tag.setAttribute('class', 'size-tag'); d.tag.setAttribute('text-anchor', 'middle'); d.tag.setAttribute('dominant-baseline', 'central'); (top || $('#scratch', svg)).append(d.tag); }
  const m = svg.getScreenCTM(), u = m && m.a ? 1 / m.a : 1, c = top ? isoP(x + w / 2, y + h / 2) : { X: x + w / 2, Y: y + h / 2 };
  d.tag.style.fontSize = `${(13 * u).toFixed(1)}px`; d.tag.setAttribute('x', f1(c.X)); d.tag.setAttribute('y', f1(c.Y)); d.tag.textContent = feetOf(w, h);
}
// The selected room's card stands beside its piece on the drawing: right of it, else left, level with its top and inside the
// drawing; when neither side has room (a wide piece on a narrow screen) it takes the right edge. On a phone it sits under the
// drawing instead (styles.css), so it keeps no place of its own there.
function placeRoomCard(svg, wrap) {
  const c = wrap.querySelector(':scope > .map-room-card'), f = svg.querySelector('.room.sel .floor') || svg.querySelector('.marker.sel .foot, .marker.sel .pad'); if (!c) return; // a room piece's card, or a component's
  if (!f || getComputedStyle(c).position !== 'absolute') { c.style.left = c.style.top = ''; return; }
  const w = wrap.getBoundingClientRect(), s = svg.getBoundingClientRect(), r = f.getBoundingClientRect(), cw = c.offsetWidth, ch = c.offsetHeight, g = 12, lo = s.left - w.left + g, hi = s.right - w.left - g - cw;
  let left = r.right - w.left + g; if (left > hi) left = r.left - w.left - g - cw; if (left < lo) left = hi;
  c.style.left = `${Math.round(left)}px`; c.style.top = `${Math.round(Math.max(s.top - w.top + g, Math.min(r.top - w.top, s.bottom - w.top - g - ch)))}px`;
}
// A rebuild replaces the toolbar and the room card, which drops keyboard focus to the page: the button that had it takes it back,
// else one doing the same thing (Make it outdoor / a room, Done / Edit layout), else Select. A press elsewhere, or focus moving on, forgets it.
const toolKey = el => { const b = el && el.closest && el.closest('.map-tools-bar button, .map-tools-bar select, .map-room-card button'); return b ? { a: b.dataset.action, v: b.dataset.value } : null; };
document.addEventListener('focusin', e => { mapState.refocus = toolKey(e.target); });
document.addEventListener('pointerdown', e => { if (!toolKey(e.target)) mapState.refocus = null; }, true);
window.addEventListener('hashchange', () => { mapState.refocus = null; });
function refocusTool() {
  const k = mapState.refocus, ae = document.activeElement; mapState.refocus = null; if (!k || (ae && ae !== document.body)) return; // focusing it below records it again
  const on = s => [...document.querySelectorAll(`#main ${s}`)].find(b => !b.disabled && b.offsetParent), a = `[data-action="${CSS.escape(k.a || '')}"]`;
  const b = (k.v != null && on(`${a}[data-value="${CSS.escape(k.v)}"]`)) || on(a) || on('.map-tools [data-value="select"]'); if (b) b.focus({ preventScroll: true });
}
function bindEdit(svg, wrap) {
  if (mapState.editRo) { mapState.editRo.disconnect(); mapState.editRo = null; }
  refocusTool();
  if (mapState.mode !== 'edit') { mapState.cardFor = null; return; }
  const card = wrap.querySelector(':scope > .map-room-card'), key = mapState.selected || mapState.thing;
  if (!card) mapState.cardFor = null;
  else if (mapState.cardFor !== key) { mapState.cardFor = key; const foot = bottomCover(); if (getComputedStyle(card).position !== 'absolute' && card.getBoundingClientRect().bottom > innerHeight - foot) { card.style.scrollMarginBottom = `${foot + 8}px`; card.scrollIntoView({ block: 'nearest' }); } } // on a phone the card is under the drawing: a newly picked piece's (or thing's) card scrolls up just far enough to show whole, above the tab bar and +
  const fit = () => { sizeHandles(svg); if (card) placeRoomCard(svg, wrap); };
  fit();
  const ro = mapState.editRo = new ResizeObserver(() => { if (wrap.isConnected) fit(); else { ro.disconnect(); if (mapState.editRo === ro) mapState.editRo = null; } }); // the drawing scales with the window
  ro.observe(wrap);
}
// The handles drawn at a constant size on screen (turnHandle, the 3D resize handles): each scaled by the drawing units in a pixel
function sizeHandles(svg) {
  const m = svg.getScreenCTM(), u = m && m.a ? 1 / m.a : 1;
  for (const g of svg.querySelectorAll('[data-at]')) g.setAttribute('transform', `translate(${g.dataset.at}) scale(${u.toFixed(3)})`);
}
// Delete a room piece at once; the toast's Undo brings it back, with the things that left the map when the room's last piece went
async function deleteRoomPiece(piece) {
  mapState.selected = null;
  const saving = saveMap({ rooms: mapData().rooms.filter(r => r.id !== piece.id) }), step = lastUndo();
  undoToast('Room piece deleted', step); await saving; await unplaceLost(piece.floor, roomKey(piece), step);
}

async function mapBackground(file) {
  const img = new Image(); const url = URL.createObjectURL(file);
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
  const scale = Math.min(1, 1600 / img.width, 1100 / img.height);
  const c = document.createElement('canvas'); c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
  let q = 0.82, data = c.toDataURL('image/jpeg', q);
  while (data.length > 850000 && q > 0.4) { q -= 0.1; data = c.toDataURL('image/jpeg', q); }
  if (data.length > 850000) { toast('That image is too large even after shrinking. Try a cropped version.', true); return; }
  await saveMap({ bg: { ...mapData().bg, [mapState.floor]: data } });
  toast('Floor plan added');
}

document.addEventListener('click', async e => {
  const el = e.target.closest('[data-action^="map-"]'); if (!el) return;
  const a = el.dataset.action; const m = mapData();
  if (a === 'map-mode') { mapState.mode = el.dataset.value; mapState.selected = null; mapState.thing = null; mapState.placing = null; mapState.tool = null; mapState.cam = null; render(); }
  else if (a === 'map-reset') { wholeFloor($('#map-svg'), el.parentElement); }
  else if (a === 'map-tool') { const v = el.dataset.value; mapState.tool = v === 'select' || mapState.tool === v ? null : v; mapState.placing = null; if (mapState.tool) mapState.selected = mapState.thing = null; render(); } // the active tool again is Select; another tool puts the room card away; focus stays on the tool (refocusTool)
  else if (a === 'map-view') { // zoomed in, the other view frames the same room, or the picked thing if it is on screen
    const svg = $('#map-svg'), pin = svg && svg.querySelector('[data-focus].pin'), sel = store.assets[mapState.sel], mk = sel && svg && svg.querySelector(`.marker[data-asset="${CSS.escape((hostOf(sel) || sel).id)}"]`);
    if (mapState.mode === 'view' && mapState.cam && mapState.cam.w < mapState.base.w - 0.5) { // only a real zoom: the 1x slide beside a floating card is still the whole floor
      if (pin) mapState.focus = pin.dataset.focus; // a pinned name means the camera is exactly that room's frame (setCam drops the pin on any other move)
      else if (mk) { const r = mk.getBoundingClientRect(), w = svg.parentElement.getBoundingClientRect(); if (r.right > w.left && r.left < w.right && r.bottom > w.top && r.top < w.bottom) mapState.focusAsset = sel.id; }
    }
    mapState.view = el.dataset.value; mapState.cam = null; mapState.reclear = true; try { localStorage.setItem('hb.mapview', mapState.view); } catch {} render(); }
  else if (a === 'map-floor') { mapState.floor = el.dataset.id; mapState.selected = null; mapState.thing = null; mapState.cam = null; render(); }
  else if (a === 'map-goto') { mapState.floor = el.dataset.floor; mapState.mode = 'view'; mapState.cam = null; mapState.focus = el.dataset.focus || null; }
  else if (a === 'map-add-floor') { const f = { id: uid(), name: `Floor ${m.floors.length + 1}` }; mapState.floor = f.id; saveMap({ floors: [...m.floors, f] }); const inp = $('[data-map="floor-name"]'); if (inp) { inp.focus(); inp.select(); } }
  else if (a === 'map-del-floor') { if (m.floors.length > 1 && confirm(`Delete ${floorName(mapState.floor)}?`)) { const bg = { ...m.bg }; delete bg[mapState.floor]; const floors = m.floors.filter(f => f.id !== mapState.floor); const doors = m.doors.filter(d => d.floor !== mapState.floor), windows = m.windows.filter(w => w.floor !== mapState.floor); mapState.floor = floors[0].id; await saveMap({ floors, bg, doors, windows }); } }
  else if (a === 'map-del-room') { const piece = m.rooms.find(r => r.id === mapState.selected); if (piece) await deleteRoomPiece(piece); } // no confirm: the toast has Undo
  else if (a === 'map-room-kind') { const cur = m.rooms.find(r => r.id === mapState.selected); if (cur) await saveMap({ rooms: m.rooms.map(r => { if (!(r.floor === cur.floor && roomKey(r) === roomKey(cur))) return r; const { kind, ...rest } = r; return el.dataset.value ? { ...rest, kind: el.dataset.value } : rest; }) }); }
  else if (a === 'map-room-color') { const cur = m.rooms.find(r => r.id === mapState.selected); if (cur) await saveMap({ rooms: m.rooms.map(r => r.floor === cur.floor && roomKey(r) === roomKey(cur) ? { ...r, color: Number(el.dataset.value) } : r) }); }
  else if (a === 'map-load-house') { await loadHouseLayout(); }
  else if (a === 'map-place') { mapState.placing = el.dataset.id; mapState.tool = null; mapState.mode = 'edit'; if (state.route.view !== 'map') location.hash = '#/map'; else { render(); const w = $('.map-wrap'), r = w && w.getBoundingClientRect(); if (r && (r.top < 0 || r.bottom > innerHeight)) w.scrollIntoView({ block: 'center' }); } } // Pin, in the list under the drawing, brings the drawing back into view to click on
  else if (a === 'map-place-cancel') { mapState.placing = null; render(); }
  else if (a === 'map-unplace') { const as = store.assets[el.dataset.id]; if (as) await unplaceThing(as); }
  else if (a === 'map-store' || a === 'map-unstore') { const as = store.assets[el.dataset.id]; if (as) await storeThing(as, a === 'map-store'); }
  else if (a === 'map-turn') { if (mapState.thing) await turnThing(mapState.thing, Number(el.dataset.value) || 1); } // focus stays on the button (refocusTool)
  else if (a === 'map-face') { if (mapState.thing) await turnThing(mapState.thing, 0, el.dataset.value); }
  else if (a === 'map-pick') { const id = el.dataset.id, off = mapState.thing === id; if (document.activeElement !== el) el.focus({ preventScroll: true }); Object.assign(mapState, { thing: off ? null : id, selected: null, tool: null, placing: null, refocus: off ? null : { a: 'map-turn', v: '1' } }); render(); if (off) { const b = $(`[data-action="map-pick"][data-id="${CSS.escape(id)}"]`); if (b) b.focus(); } } // from the list beside the drawing: the thing's card opens with focus on Turn right; picked again, it is let go
  else if (a === 'map-bg-remove') { const bg = { ...m.bg }; delete bg[mapState.floor]; const saving = saveMap({ bg }); undoToast('Floor plan image removed'); await saving; }
});
document.addEventListener('change', async e => {
  const t = e.target;
  if (t.dataset.action === 'map-bg' && t.files[0]) { mapBackground(t.files[0]).catch(() => toast("Couldn't read that image.", true)); return; }
  // A name box renames its own floor or room (data-id): by the time change arrives, a click on the canvas may have selected another.
  // A blank name is refused, so the box shows the stored name again; a handled box is also made to match its default, so the
  // rebuild after the save does not carry the typed text over as an unsaved edit (keepState).
  const settle = (v, was) => { t.value = t.defaultValue = v || (was != null ? was : t.defaultValue); };
  if (t.dataset.action === 'map-north') { await saveMap({ north: Number(t.value) || 0 }); return; } // focus comes back to it after the rebuild (refocusTool)
  if (t.dataset.map === 'floor-name') { const v = t.value.trim(), fid = t.dataset.id || mapState.floor; settle(v, (mapData().floors.find(f => f.id === fid) || {}).name); if (v) await saveMap({ floors: mapData().floors.map(f => f.id === fid ? { ...f, name: v } : f) }); }
  if (t.dataset.map === 'room-name') { const v = t.value.trim(), rid = t.dataset.id || mapState.selected; settle(v, (mapData().rooms.find(r => r.id === rid) || {}).name); if (v) { const m = mapData(); const cur = m.rooms.find(r => r.id === rid); const twin = cur && m.rooms.find(r => r.id !== cur.id && r.floor === cur.floor && roomKey(r) === v.toLowerCase()); const oldKey = cur && roomKey(cur); const top = lastUndo(), saving = saveMap({ rooms: m.rooms.map(r => r.id === rid ? { ...r, name: v, color: twin ? (twin.color ?? 0) : r.color } : r) }), step = lastUndo() !== top ? lastUndo() : null; await saving;
    // the last piece with the old name takes its room-assigned components along (and undoing the rename brings them back)
    if (cur && !mapData().rooms.some(r => r.floor === cur.floor && roomKey(r) === oldKey)) for (const a of list('assets')) if (a.map && a.map.room === oldKey && a.map.floor === cur.floor) { if (step) (step.assets ||= []).push({ id: a.id, map: a.map }); await save('assets', { ...a, map: { ...a.map, room: v.toLowerCase() } }); } } }
  if (t.dataset.map === 'place-room') { const a = store.assets[t.dataset.id]; const v = t.value; if (a && v) { const [floor, ...rest] = v.split('|'); const step = pushUndo({ assets: [{ id: a.id, map: a.map || null }] }); const saving = save('assets', { ...a, map: { floor, room: rest.join('|'), ...keepOnMove(a.map) } }); undoToast(`${a.name} placed`, step); await saving; } }
});
document.addEventListener('keydown', e => {
  if (state.route.view !== 'map' || mapState.mode !== 'edit' || mapState.drag || document.querySelector('dialog[open]')) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable, plain = !typing && !e.ctrlKey && !e.metaKey && !e.altKey;
  if ((e.key === 'Delete' || e.key === 'Backspace') && mapState.selected && !typing) { e.preventDefault(); const piece = mapData().rooms.find(r => r.id === mapState.selected); if (piece) deleteRoomPiece(piece); else { mapState.selected = null; render(); } }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && mapState.thing && !typing) { e.preventDefault(); const as = store.assets[mapState.thing]; if (as && as.map) unplaceThing(as); }
  // R turns the selected thing right (clockwise from above), Shift+R left; [ and ] select the previous, next thing on the floor, as when looking
  if (plain && e.key.toLowerCase() === 'r' && mapState.thing) { e.preventDefault(); turnThing(mapState.thing, e.shiftKey ? -1 : 1); }
  if (plain && (e.key === '[' || e.key === ']')) {
    const placed = resolvePlaced(mapState.floor).filter(p => !p.lost); if (!placed.length) return; e.preventDefault();
    const cur = placed.findIndex(p => p.a.id === mapState.thing), nx = cur < 0 ? (e.key === ']' ? 0 : placed.length - 1) : (cur + (e.key === ']' ? 1 : placed.length - 1)) % placed.length;
    Object.assign(mapState, { thing: placed[nx].a.id, selected: null, tool: null, placing: null }); render();
  }
  // Esc: out of a name box with its name put back (Enter or leaving the box saves), else out of a tool or a pin back to Select, else the room (or thing) card shuts
  if (e.key === 'Escape') { if (typing) { if (e.target.dataset.map) { if (e.target.tagName === 'INPUT') e.target.value = e.target.defaultValue; e.target.blur(); } } else if (mapState.placing || mapState.tool) { mapState.placing = null; mapState.tool = null; render(); } else if (mapState.selected || mapState.thing) { mapState.selected = null; mapState.thing = null; render(); } }
});

// ---------------------------------------------------------------- editor dialog
function openEditor(coll, data = {}, presets = {}) {
  const s = SCHEMA[coll];
  const isNew = !data.id;
  $('#editor-title').textContent = `${isNew ? 'New' : 'Edit'} ${s.one.toLowerCase()}`;
  const fields = $('#editor-fields');
  const one = (f, solo) => { // solo: the only field under its heading, which names it, so its own label is for screen readers only
    const v = data[f.k] ?? presets[f.k] ?? (isNew && f.def ? f.def() : '');
    const id = `f-${f.k}`;
    let input;
    if (f.t === 'select') input = `<select id="${id}" name="${f.k}">${f.opts.map(o => `<option value="${esc(o)}" ${String(v) === String(o) ? 'selected' : ''}>${esc(o) || '—'}</option>`).join('')}${v && !f.opts.some(o => String(o) === String(v)) ? `<option value="${esc(v)}" selected>${esc(v)}</option>` : ''}</select>`;
    else if (f.t === 'asset') input = assetBox(id, f, store.assets[v] ? v : '', data.id); // a deleted asset starts empty, as the select it replaced did
    else if (f.t === 'room') { const cur = roomValue(data); input = `<select id="${id}" name="${f.k}" data-initial="${esc(cur)}">${roomOptions(cur)}</select>`; }
    else if (f.t === 'stored') { const cur = isStored(data) ? '1' : ''; input = `<select id="${id}" name="${f.k}" data-initial="${cur}"><option value="" ${cur ? '' : 'selected'}>Drawn on the map</option><option value="1" ${cur ? 'selected' : ''}>Kept in its storage, not drawn</option></select>`; }
    else if (f.t === 'facing') { const cur = (data.map && data.map.facing) || ''; input = `<select id="${id}" name="${f.k}" data-initial="${esc(cur)}">${[['', 'Default'], ...['s', 'n', 'e', 'w'].map(f => [f, faceName(f)])].map(([v, l]) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`; } // short enough not to clip; syncFacing names the default
    else if (f.t === 'md') input = mdBox(id, f, v);
    else if (f.t === 'long') input = `<textarea id="${id}" name="${f.k}" class="grow" rows="2" spellcheck="false" ${f.ph ? `placeholder="${esc(f.ph)}"` : ''}>${esc(v)}</textarea>`; // plain text that may run to lines (Specs): grows with it
    else if (f.t === 'tags') input = tagsBox(id, f, v); // a game's platforms or services: ticks, and a box for more
    else input = `<input id="${id}" name="${f.k}" type="${f.t === 'md' ? 'text' : f.t}" value="${esc(v)}" ${f.req ? 'required' : ''} ${f.ph ? `placeholder="${esc(f.ph)}"` : ''} ${f.pat ? `pattern="${esc(f.pat)}" title="${esc(f.patMsg || '')}"` : ''} ${f.t === 'number' ? `step="${f.step ?? 'any'}" inputmode="decimal"${f.min != null ? ` min="${f.min}"` : ''}${f.max != null ? ` max="${f.max}"` : ''}` : ''}>`; // pat: the form will not save what does not fit (a game's Released)
    // a house-only field hides on a pet unless it already holds something, decided here so it never vanishes while being cleared
    const held = f.t === 'room' ? !!roomValue(data) : f.t === 'stored' ? isStored(data) : v !== '' && v != null;
    const petNames = f.petL || f.petPh ? ` data-l="${esc(f.l)}" data-pet-l="${esc(f.petL || f.l)}"${f.petPh ? ` data-ph="${esc(f.ph || '')}" data-pet-ph="${esc(f.petPh)}"` : ''}` : ''; // syncCar swaps these in and out
    return `<div class="field ${f.wide ? 'wide' : ''} ${f.car ? 'car-only' : ''} ${f.sale ? 'sale-only' : ''} ${f.pet ? 'pet-only' : ''} ${f.noPet && !held ? 'not-pet' : ''} ${f.t === 'md' ? 'md-field' : ''}"${petNames}><label for="${f.t === 'asset' ? `${id}-q` : id}"${f.t === 'tags' ? ` id="${id}-l"` : ''}${solo ? ' class="vh"' : ''}>${esc(f.l)}</label>${input}</div>`; // an asset field's label names its text box; a list field's names its ticks too
  };
  // under headings: a field with no (known) group still shows, under More, or saving would look for an input that is not there;
  // a heading over a single field reads that field's label, so "(markdown)" stays in sight
  const gOf = f => s.groups.includes(f.g) ? f.g : 'More';
  fields.innerHTML = s.groups ? [...s.groups, 'More'].map(g => { const fs = s.fields.filter(f => gOf(f) === g); return fs.length ? `<fieldset class="fset"><legend>${esc(fs.length === 1 ? fs[0].l : g)}</legend>${fs.map(f => one(f, fs.length === 1)).join('')}</fieldset>` : ''; }).join('') : s.fields.map(f => one(f)).join('');
  // mileage fields and Color belong to cars: shown when the record's area is Car or its asset is one
  const syncCar = () => {
    const ar = $('#f-area'), as = $('#f-asset'), pa = $('#f-parent'); const chosen = as && as.value ? store.assets[as.value] : null;
    const notACar = (chosen && !isCar(chosen)) || !!(pa && pa.value); // a part of a car, or anything installed in something, has no odometer of its own
    const holds = [...fields.querySelectorAll('.car-only input')].some(i => i.value !== '');
    fields.classList.toggle('car', !!(isCar(chosen) || (ar && ar.value === 'Car' && !notACar) || holds));
    const pet = !!((ar && ar.value === 'Pets' && !(pa && pa.value)) || [...fields.querySelectorAll('.pet-only input, .pet-only select')].some(i => i.value !== ''));
    fields.classList.toggle('pet', pet); // a pet's own fields: born, sex, weight, coat, microchip
    const sl = $('#f-sale'); fields.classList.toggle('sale', !!((sl && sl.value) || [...fields.querySelectorAll('.sale-only input')].some(i => i.value !== ''))); // an asset being sold: condition, asking, where listed, sold for and on
    for (const d of fields.querySelectorAll('[data-pet-l]')) { d.querySelector('label').textContent = pet ? d.dataset.petL : d.dataset.l; const i = d.querySelector('input, textarea'); if (i && d.dataset.petPh) i.placeholder = pet ? d.dataset.petPh : d.dataset.ph; } }; // and the pet page's names: Species, Breed, Vet
  fields._syncCar = syncCar; if (!fields._carBound) { fields._carBound = true; fields.addEventListener('change', e => { if (e.target.id === 'f-area' || e.target.id === 'f-asset' || e.target.id === 'f-parent' || e.target.id === 'f-sale') fields._syncCar(); }); } syncCar(); // #editor-fields outlives every editor: bound once, to the open one's check
  const dlg = $('#editor');
  dlg.dataset.coll = coll; dlg.dataset.id = data.id || '';
  dlg._base = data; dlg._odoLive = false; dlg._after = null; editorOdoNote(null); editorDateNote(); editorDueNote(); syncFacing(); editorDirty(false); // _after: a cancelled Done sheet's roll must not ride on this one (openDoneSheet sets its own after this)
  $('#editor-delete').hidden = isNew;
  const assetSel = $('#f-asset'), areaSel = $('#f-area');
  if (assetSel && areaSel) { areaSel.addEventListener('change', () => { areaSel.dataset.touched = '1'; }); assetSel.addEventListener('change', () => { const a = store.assets[assetSel.value]; if (a && a.area && !areaSel.dataset.touched && [...areaSel.options].some(o => o.value === a.area)) areaSel.value = a.area; }); }
  if (coll === 'log' && isNew && !data.schedule) countsField(); // the Done sheet already knows its task
  dlg.showModal(); fields.querySelectorAll('.grow').forEach(growArea); fields.scrollTop = 0;
  const first = fields.querySelector('input, select, textarea'); if (first) first.focus();
  dlg._start = editorVals(s); dlg._was = data.id && store[coll][data.id] ? { ...store[coll][data.id] } : null; // the form and the record on opening: see the editor's submit
}
// The form's values, one string per field (a game's ticked tags and its typed ones together): what Save compares with the opening
// ones to tell a field edited here from one left alone.
function editorVals(s) { return Object.fromEntries(s.fields.map(f => { const el = $(`#f-${f.k}`), v = el ? el.value : ''; return [f.k, f.t === 'tags' ? [...$('#editor-fields').querySelectorAll(`.tags input[name="${f.k}"]:checked`)].map(i => i.value).concat(v).join('\n') : v]; })); }
// "Counts as", under the asset of a new log entry: that asset's scheduled tasks, preset to the one the title best matches (or none)
// until a task is picked by hand. Saving with a task links the entry and rolls the task on from it, as its Done would, but only
// forward (submit): the note says when the entry is older than what the task counts from, so saving would only link it.
function countsField() {
  const as = $('#f-asset'), item = $('#f-item'); if (!as) return;
  const box = Object.assign(document.createElement('div'), { className: 'field wide', id: 'counts-field' });
  box.innerHTML = `<label for="f-counts">Counts as</label><select id="f-counts"></select>`; as.closest('.field').after(box);
  const sel = $('#f-counts'), dt = $('#f-date'), mt = $('#f-mileage');
  const say = t => {
    const date = dt && parseDate(dt.value) ? dt.value : null, mi = mt && Number(mt.value) > 0 && $('#editor-fields').classList.contains('car') ? Number(mt.value) : null, f = movesTask(t, date, mi);
    if (f.date || f.mi) return `Saving also marks this task done, counted from this entry’s ${f.date && f.mi ? 'date and mileage' : f.date ? 'date' : 'mileage'}.`;
    const last = [t.lastDone ? fmtDate(t.lastDone) : '', finiteOf(t.lastMiles) != null ? `${miles(t.lastMiles)} mi` : ''].filter(Boolean).join(' at ');
    return last ? `It was last done later (${last}), so saving links this entry to it and leaves its due date as it is.` : 'Saving links this entry to the task; with no date or reading it moves nothing.';
  };
  const note = () => { const t = store.schedule[sel.value]; fieldNote(sel, t ? say(t) : '', 'muted'); };
  [dt, mt].forEach(el => el && el.addEventListener('input', note));
  const fill = () => {
    const tasks = as.value ? list('schedule').filter(s => s.asset === as.value).sort(by('task')) : []; box.hidden = !tasks.length;
    const keep = sel.dataset.touched && tasks.some(t => t.id === sel.value) ? sel.value : (bestTask(item ? item.value : '', tasks) || {}).id || '';
    sel.innerHTML = `<option value="">— none —</option>${tasks.map(t => `<option value="${t.id}">${esc(t.task)}</option>`).join('')}`; sel.value = keep; note();
  };
  as.addEventListener('change', () => { delete sel.dataset.touched; fill(); });
  if (item) item.addEventListener('input', () => { if (!sel.dataset.touched) { const v = (bestTask(item.value, [...sel.options].map(o => store.schedule[o.value]).filter(Boolean)) || {}).id || ''; if (v !== sel.value) { sel.value = v; note(); } } });
  sel.addEventListener('change', () => { sel.dataset.touched = '1'; note(); });
  fill();
}
// Asset fields: a box that finds as you type, not a select of 35 names. Part of a name, type or make, or of what it is installed in,
// narrows the list; parts sit indented under their hosts, and a matching part keeps its hosts above it (muted) so the tree still reads.
// The last five picked come first. The value is still an asset id, in a hidden #f-asset (#f-parent) that the rest of the editor reads
// and listens to: a pick sends input and change on it, so Area follows the asset, Counts as refills and the odometer check knows the
// car. Typed text is never saved as some other asset: an empty box clears the choice, a whole name picks it, anything else holds Save.
const recentAssets = () => { try { const r = JSON.parse(localStorage.getItem('hb.recentAssets') || '[]'); return Array.isArray(r) ? r.filter(x => typeof x === 'string').slice(0, 5) : []; } catch { return []; } };
const rememberAsset = id => { try { localStorage.setItem('hb.recentAssets', JSON.stringify([id, ...recentAssets().filter(x => x !== id)].slice(0, 5))); } catch {} };
const assetBox = (id, f, v, self) => `<div class="combo" data-self="${esc(self || '')}" data-shown="${esc(v ? store.assets[v].name : '')}"><input id="${id}-q" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-list" autocomplete="off" spellcheck="false" placeholder="None. Type to find one" value="${esc(v ? store.assets[v].name : '')}">`
  + `<button type="button" class="combo-clear" tabindex="-1" aria-label="Clear ${esc(f.l.toLowerCase())}"${v ? '' : ' hidden'}>×</button>`
  + `<input type="hidden" id="${id}" name="${f.k}" value="${esc(v)}"><ul id="${id}-list" class="combo-list" role="listbox" aria-label="${esc(f.l)}" hidden></ul></div>`; // the clear button is for a pointer: keys clear by emptying the box, or None
const comboEls = box => ({ q: box.querySelector('[role="combobox"]'), val: box.querySelector('input[type="hidden"]'), lb: box.querySelector('[role="listbox"]'), clr: box.querySelector('.combo-clear') });
const comboPending = box => { const t = comboEls(box).q.value.trim(); return !!t && fnorm(t) !== fnorm((box.dataset.shown || '').trim()); }; // typed: not what the box was last set to (data-shown), so a name with a stray space, or one renamed while the editor is open, still stands
const comboPool = box => list('assets').filter(a => !(box.dataset.self && isInside(a, box.dataset.self))); // a thing cannot be part of itself or of its own parts
// hl() as the box matches: a word of one or two letters is lit only at a word's start ("ac" in "Furnace and AC" lights the AC alone)
function comboHl(text, ws, fuzzy = false) {
  const t = String(text ?? ''), { n, from } = normMap(t), on = new Array(t.length).fill(false), mark = (a, b) => { for (let k = a; k < b; k++) on[from[k]] = true; };
  for (const w of ws) { let hit = false; for (const x of new Set([w, stem(w)])) for (let i = n.indexOf(x); i >= 0; i = n.indexOf(x, i + 1)) if (w.length > 2 || !i || /[^a-z0-9]/.test(n[i - 1])) { hit = true; mark(i, i + x.length); }
    const sp = !hit && fuzzy && fuzzySpan(n, w); if (sp) mark(...sp); }
  let out = '', o = false; for (let k = 0; k < t.length; k++) { if (on[k] !== o) { out += o ? '</mark>' : '<mark>'; o = on[k]; } out += esc(t[k]); } return out + (o ? '</mark>' : '');
}
// wordScore at the best place in the field, not the first: "ac" is a whole word in "Furnace and AC", though it shows up inside Furnace first
const comboScore = (f, w, fz) => { const s = wordScore(f, w, fz), x = stem(w), ts = s < 3 ? f.split(/[^a-z0-9]+/) : []; return ts.some(t => t === w || t === x) ? 3 : s < 2 && ts.some(t => t.startsWith(x)) ? 2 : s; };
// The options for what is typed (all of them while the box shows the chosen name or nothing); returns the one to light first
function comboFill(box) {
  const { q, val, lb } = comboEls(box), cur = val.value, text = q.value.trim(), pool = comboPool(box), ids = new Set(pool.map(a => a.id));
  const byName = (x, y) => String(x.name || '').localeCompare(String(y.name || ''), undefined, { sensitivity: 'base', numeric: true });
  const kids = new Map(); for (const a of pool) { const p = a.parent && ids.has(a.parent) ? a.parent : ''; if (!kids.has(p)) kids.set(p, []); kids.get(p).push(a); }
  const tree = [], seen = new Set(), walk = (p, d) => { for (const a of (kids.get(p) || []).sort(byName)) if (!seen.has(a.id)) { seen.add(a.id); tree.push({ a, d }); walk(a.id, d + 1); } };
  walk('', 0); pool.filter(a => !seen.has(a.id)).sort(byName).forEach(a => tree.push({ a, d: 0 })); // a parent loop has no top: listed anyway
  const ups = a => { const n = []; let p = a.parent && store.assets[a.parent]; for (let i = 0; p && i < 12; i++) { n.push(p); p = p.parent && store.assets[p.parent]; } return n; };
  const ws = comboPending(box) ? fnorm(text).split(/[^a-z0-9]+/).filter(Boolean) : [], fits = (s, w) => w.length < 3 ? s >= 2 : s > 0; // one or two letters only at a word's start
  // How each word lands: in the name (3), the type or make (2), the name as a typo of 4+ letters (1.5), a host's name (1). The weakest
  // word sets the tier, so Enter lights the best fit, not the first row: typing the car's name lights the car, not a recent part in it.
  const rate = a => { const nm = fnorm(a.name), tm = [a.make, a.type].filter(Boolean).map(fnorm), up = fnorm(ups(a).map(p => p.name).join(' ')), r = { tier: 3, sc: 0, own: [], why: [] };
    for (const w of ws) { const n = comboScore(nm, w, true), t = Math.max(0, ...tm.map(x => comboScore(x, w, false))), u = comboScore(up, w, false);
      const [c, s] = n >= 1 && fits(n, w) ? [3, n] : fits(t, w) ? [2, t] : fits(n, w) ? [1.5, n] : fits(u, w) ? [1, u] : [0, 0];
      if (c === 2) r.why.push(w); else if (c > 1) r.own.push(w); r.tier = Math.min(r.tier, c); r.sc += s; }
    r.rank = r.tier * 1000 + r.sc * 10 + (nm.trim() === fnorm(text) ? 5 : 0); return r; };
  const rated = ws.length ? new Map(pool.map(a => [a.id, rate(a)])) : null, hit = rated && new Set(pool.filter(a => rated.get(a.id).tier).map(a => a.id));
  const shown = hit && new Set([...hit].flatMap(id => [id, ...ups(store.assets[id]).map(p => p.id)]));
  const where = a => { const p = placeOf(a).path; return p.length ? p.join(' › ') : a.area || ''; };
  const rows = [], held = document.getElementById(`${q.id}-note`); let k = 0, def = -1, best = -1;
  if (held && held.classList.contains('warn') && held.textContent) rows.push(`<li class="combo-hold" role="presentation">${esc(held.textContent)}</li>`); // a held save says why on top of the list, which covers the note under the box
  const opt = (a, d, ctx) => { const i = k++, r = rated && rated.get(a.id); if (hit ? !ctx && r.rank > best : def < 0 && text && a.id === cur) { def = i; if (r) best = r.rank; }
    const by = r && r.why.length && [a.make, a.type].find(x => x && r.why.some(w => fits(comboScore(fnorm(x), w, false), w))), why = by ? comboHl(whyMatched([by], r.why) || by, r.why) : ''; // found by its make or type: that, lit, says why
    const sub = [why, d ? '' : esc(where(a))].filter(Boolean).join(' · ');
    return `<li role="option" id="${lb.id}-${i}" data-id="${a.id}" title="${esc(a.name)}" aria-selected="false" class="${d ? 'part' : ''}${ctx ? ' ctx' : ''}${a.id === cur ? ' cur' : ''}" style="--d:${d}"><span class="ic" aria-hidden="true">${assetIcon(a)}</span><span class="t"><span class="nm">${comboHl(a.name, r ? r.own : [], true)}</span>${ctx ? '<span class="vh">, shown for a part that matches</span>' : ''}${sub ? `<span class="sub">${sub}</span>` : ''}</span>${a.id === cur ? '<span class="ck" aria-hidden="true">✓</span>' : ''}</li>`; };
  const group = (t, items) => items.length ? `<li class="combo-grp" role="group" aria-label="${t}"><div class="combo-sep" aria-hidden="true">${t}</div><ul role="none">${items.join('')}</ul></li>` : ''; // a named group, so a recent one listed twice is told apart by ear too
  if (cur && !hit) { if (!text) def = k; rows.push(`<li role="option" id="${lb.id}-${k++}" data-id="" aria-selected="false" class="none"><span class="ic" aria-hidden="true">–</span><span class="t"><span class="nm">None</span></span></li>`); } // an emptied box lights None, so Enter clears
  const rec = recentAssets().filter(id => ids.has(id) && (!hit || rated.get(id).tier > 1)); // under a filter only what fits on its own: a part found by its host's name shows under that host
  const recs = rec.map(id => opt(store.assets[id], 0, false)), all = tree.filter(x => !shown || shown.has(x.a.id)).map(({ a, d }) => opt(a, d, hit && !hit.has(a.id))); // in this order: the ids count down the list
  if (recs.length) rows.push(group('Recent', recs), group(hit ? 'All matches' : 'All', all)); else rows.push(...all);
  if (hit && !hit.size) rows.push(`<li class="combo-empty" role="presentation">Nothing matches “${esc(text)}”.</li>`);
  lb.innerHTML = rows.join(''); return def;
}
function comboShow(box, at) { // at: 'first' or 'last' for an arrow key that opens it on nothing lit
  const { q, lb } = comboEls(box), def = comboFill(box), n = lb.querySelectorAll('[role="option"]').length;
  lb.hidden = false; q.setAttribute('aria-expanded', 'true'); box._moved = false; comboPlace(box);
  comboActive(box, def >= 0 ? def : at === 'first' ? 0 : at === 'last' ? n - 1 : -1);
}
// The list in sight without losing the box: no taller than the room under the box in the fields (less on a phone with its keyboard up),
// and the fields scrolled to show its foot only as far as the box stays in view. Not scrollIntoView, which would move the box away too.
function comboPlace(box) {
  const { q, lb } = comboEls(box), sc = box.closest('.fields'); if (!sc || lb.hidden) return;
  const room = sc.clientHeight - q.offsetHeight - 24; lb.style.maxHeight = room < 300 ? `min(42dvh, ${Math.max(120, room)}px)` : '';
  const r = sc.getBoundingClientRect(), top = q.getBoundingClientRect().top - r.top - 8, over = lb.getBoundingClientRect().bottom - r.bottom + 8;
  const by = top < 0 ? top : over > 0 ? Math.min(over, top) : 0; if (by) sc.scrollTop += by;
}
if (window.visualViewport) visualViewport.addEventListener('resize', () => requestAnimationFrame(() => { const box = comboBox(document.activeElement); if (box) comboPlace(box); })); // a keyboard that came up under an open list (after --kb is set)
function comboHide(box) { const { q, lb } = comboEls(box); lb.hidden = true; q.setAttribute('aria-expanded', 'false'); q.removeAttribute('aria-activedescendant'); box._at = -1; }
function comboActive(box, i, still) {
  const { q, lb } = comboEls(box), opts = lb.querySelectorAll('[role="option"]'); opts.forEach(o => o.setAttribute('aria-selected', 'false'));
  box._at = opts.length && i >= 0 ? Math.min(i, opts.length - 1) : -1; const o = opts[box._at];
  if (!o) { q.removeAttribute('aria-activedescendant'); return; }
  o.setAttribute('aria-selected', 'true'); q.setAttribute('aria-activedescendant', o.id); if (still) return;
  const t = o.offsetTop, b = t + o.offsetHeight; if (t < lb.scrollTop) lb.scrollTop = o === opts[0] ? 0 : t - 4; else if (b > lb.scrollTop + lb.clientHeight) lb.scrollTop = b - lb.clientHeight + 4; // within the list only
}
function comboPick(box, id) {
  const { q, val, clr } = comboEls(box), was = val.value; val.value = id || ''; q.value = box.dataset.shown = assetName(val.value); clr.hidden = !val.value; comboHide(box); fieldNote(q, '', 'muted');
  if (val.value) rememberAsset(val.value);
  if (was !== val.value) ['input', 'change'].forEach(t => val.dispatchEvent(new Event(t, { bubbles: true })));
}
const comboTake = box => { const o = comboEls(box).lb.querySelectorAll('[role="option"]')[box._at]; if (o) comboPick(box, o.dataset.id); return !!o; };
// Typed text, settled before it counts: an empty box clears the choice, a name typed out in full picks it. Anything else says so
// (on leaving the box) or holds the save (hard).
function comboSettle(box, hard) {
  const { q, val } = comboEls(box), t = q.value.trim(); if (q.value === (box.dataset.shown || '')) return true; // untouched: even a blank-looking name stands
  if (!t) { if (val.value) comboPick(box, ''); else q.value = ''; return true; }
  if (!comboPending(box)) return true;
  const same = comboPool(box).filter(a => fnorm(a.name).trim() === fnorm(t)); if (same.length === 1) { comboPick(box, same[0].id); return true; }
  const n = document.getElementById(`${q.id}-note`); if (n) n.setAttribute('role', hard ? 'alert' : 'status'); // the first keystroke made the note, as a status: a held save is an alert, as fieldNote's warnings are
  fieldNote(q, hard ? 'Pick one from the list, or empty the box to save without one.' : 'Not picked yet: choose one from the list, or empty the box.', hard ? 'warn' : 'muted'); return false;
}
const comboBox = el => el && el.closest && el.closest('.combo');
$('#editor-fields').addEventListener('input', e => {
  const box = e.target.matches('[role="combobox"]') && comboBox(e.target); if (!box) return;
  const { q, val, clr } = comboEls(box); clr.hidden = !q.value && !val.value; fieldNote(q, '', 'muted'); comboShow(box);
});
$('#editor-fields').addEventListener('keydown', e => {
  const box = e.target.matches('[role="combobox"]') && comboBox(e.target); if (!box) return;
  const { lb } = comboEls(box), open = !lb.hidden, n = lb.querySelectorAll('[role="option"]').length, quiet = () => { e.preventDefault(); e.stopPropagation(); };
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const d = e.key === 'ArrowDown' ? 1 : -1; e.preventDefault();
    if (e.altKey) { if (d > 0 && !open) comboShow(box); else if (d < 0 && open) comboHide(box); return; }
    if (!open) { comboShow(box, d > 0 ? 'first' : 'last'); return; }
    if (n) { comboActive(box, box._at < 0 ? (d > 0 ? 0 : n - 1) : (box._at + d + n) % n); box._moved = true; }
  } else if (e.key === 'Enter' && !e.isComposing) {
    if (e.ctrlKey || e.metaKey) { if (open && (comboPending(box) || box._moved) && comboTake(box)) return; if (comboPending(box) && !comboSettle(box, true)) { quiet(); comboShow(box); } return; } // what is lit is picked, then the form saves
    if (open) { e.preventDefault(); if (!comboTake(box)) comboHide(box); return; } // a pick, never a save
    if (comboPending(box) && !comboSettle(box, true)) { e.preventDefault(); comboShow(box); }
  } else if (e.key === 'Escape') { // the list first, then the typing; only then does Esc reach the dialog
    if (open) { quiet(); comboHide(box); } else if (comboPending(box)) { quiet(); const { q, val, clr } = comboEls(box); q.value = box.dataset.shown || ''; clr.hidden = !val.value; fieldNote(q, '', 'muted'); }
  } else if (e.key === 'Tab' && open) { if ((comboPending(box) || box._moved) && comboTake(box)) return; comboHide(box); }
});
$('#editor-fields').addEventListener('mousedown', e => { if (e.target.closest('.combo-list, .combo-clear')) e.preventDefault(); }); // the box keeps the focus, so leaving it does not close the list under the click
$('#editor-fields').addEventListener('click', e => {
  const box = comboBox(e.target); if (!box) return; const { q, lb } = comboEls(box);
  const o = e.target.closest('[role="option"]'); if (o) { if (e.detail < 2 && performance.now() - (box._opened || 0) > 400) comboPick(box, o.dataset.id); q.focus(); return; } // not the rest of a double click that opened the list: comboPlace may have scrolled an option under it
  if (e.target.closest('.combo-clear')) { comboPick(box, ''); q.focus(); comboShow(box); box._opened = performance.now(); return; }
  if (e.target === q && lb.hidden) { comboShow(box); box._opened = performance.now(); if (!comboPending(box)) q.select(); } // typing then replaces the chosen name, as after Tab
});
$('#editor-fields').addEventListener('pointermove', e => { const o = e.target.closest('.combo-list [role="option"]'); if (!o || o.getAttribute('aria-selected') === 'true') return; const box = comboBox(o); comboActive(box, [...comboEls(box).lb.querySelectorAll('[role="option"]')].indexOf(o), true); });
$('#editor-fields').addEventListener('focusout', e => { const box = comboBox(e.target); if (!box || box.contains(e.relatedTarget)) return; comboHide(box); comboSettle(box, false); });
// Markdown fields: Write / Preview tabs over the box; Preview shows md() of what is written now. Its links stay put (a page link would
// open under the editor, a missing page's would swap this form for a new page's); links out open in a new tab.
const mdBox = (id, f, v) => `<div class="md-tabs" role="tablist" aria-label="${esc(f.l)}"><button type="button" role="tab" id="${id}-tw" aria-controls="${id}-w" aria-selected="true">Write</button><button type="button" role="tab" id="${id}-tp" aria-controls="${id}-p" aria-selected="false" tabindex="-1">Preview</button></div>`
  + `<div class="md-pane" id="${id}-w" role="tabpanel" aria-labelledby="${id}-tw"><textarea id="${id}" name="${f.k}" spellcheck="true">${esc(v)}</textarea></div><div class="md-pane md-preview prose" id="${id}-p" role="tabpanel" aria-labelledby="${id}-tp" tabindex="0" hidden></div>`;
function mdTab(tab, focus) {
  const field = tab.closest('.field'), ta = field.querySelector('textarea'), pv = field.querySelector('.md-preview'), prev = tab.id.endsWith('-tp');
  tab.parentElement.querySelectorAll('[role="tab"]').forEach(t => { t.setAttribute('aria-selected', String(t === tab)); t.tabIndex = t === tab ? 0 : -1; });
  if (prev) { if (!ta.parentElement.hidden) pv.style.minHeight = `${ta.offsetHeight}px`; pv.innerHTML = md(ta.value) || '<p class="md-empty">Nothing to preview yet.</p>'; } // as tall as the box it stands in for, so the dialog does not jump
  ta.parentElement.hidden = prev; pv.hidden = !prev;
  if (focus) (focus === 'tab' ? tab : ta).focus();
}
$('#editor-fields').addEventListener('click', e => {
  const tab = e.target.closest('.md-tabs [role="tab"]'); if (tab) { mdTab(tab, tab.id.endsWith('-tw') ? 'text' : null); return; }
  const lab = e.target.closest('.md-field > label'); if (lab) { const w = lab.parentElement.querySelector('.md-tabs [role="tab"]'); if (w && w.getAttribute('aria-selected') !== 'true') mdTab(w, 'text'); return; } // its label, under Preview: back to Write, in the box
  if (!e.target.closest('.md-preview')) return; e.stopPropagation(); // nothing in a preview acts on the page behind
  const l = e.target.closest('a[href]'); if (!l) return; if (/^https?:/i.test(l.getAttribute('href'))) { l.target = '_blank'; l.rel = 'noopener'; } else e.preventDefault();
});
$('#editor-fields').addEventListener('keydown', e => { // arrow keys move between the tabs, as tabs do
  const tab = e.target.closest && e.target.closest('.md-tabs [role="tab"]'); if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault(); const ts = [...tab.parentElement.children], i = ts.indexOf(tab); mdTab(ts[e.key === 'Home' ? 0 : e.key === 'End' ? ts.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + ts.length) % ts.length], 'tab');
});

$('#editor-form').addEventListener('submit', async e => {
  e.preventDefault();
  const loose = [...$('#editor-fields').querySelectorAll('.combo')].find(b => !comboSettle(b, true)); if (loose) { comboEls(loose).q.focus(); comboShow(loose); return; } // an asset typed but not picked
  const dlg = $('#editor'); const coll = dlg.dataset.coll; const s = SCHEMA[coll];
  // Saved over the record as it is now, not as the editor found it: a field left alone here keeps what another device (or an agent
  // through the MCP tools) gave it meanwhile (a Done, an odometer reading, a file), while a field edited here wins. With nothing
  // changed elsewhere it is as before.
  const b0 = dlg._base || {}, was = dlg._was, fresh = b0.id && store[coll][b0.id], cur = fresh || b0, now = editorVals(s), start = dlg._start || {};
  const theirs = k => !!(fresh && was) && now[k] === start[k] && JSON.stringify(fresh[k] ?? null) !== JSON.stringify(was[k] ?? null);
  const out = { ...cur };
  const carOk = $('#editor-fields').classList.contains('car') || s.fields.some(f => f.car && dlg._base && dlg._base[f.k] != null && dlg._base[f.k] !== '');
  for (const f of s.fields) {
    const el = $(`#f-${f.k}`); let v = el.value;
    if (f.car && !carOk) continue; // mileage fields that were never shown and never held anything stay untouched
    if (f.pet && !$('#editor-fields').classList.contains('pet')) continue; // the same for a pet's fields on anything else
    if (theirs(f.k)) continue; // not edited here, changed elsewhere since it opened: the newer value stays
    if (f.t === 'room') { if (v !== el.dataset.initial) { const [floor, ...rest] = v.split('|'); out.map = v ? { floor, room: rest.join('|'), ...keepOnMove(cur.map) } : null; } continue; }
    if (f.t === 'stored') { const m = out.map; if (m && (m.room || v)) { const r = !m.room && assetRoom({ map: m }); out.map = r ? { floor: r.floor, room: roomKey(r), ...keepOnMove(m) } : { ...m }; if (v && out.map.room) out.map.stored = true; else delete out.map.stored; } continue; } // follows the room chosen above; a pinned thing goes into the room it stands in
    if (f.t === 'facing') { if (v !== el.dataset.initial) { const m = out.map; if (m) { out.map = { ...m }; if (v) out.map.facing = v; else delete out.map.facing; } } continue; }
    if (f.t === 'tags') { const vals = gameTags(f.k, [...[...$('#editor-fields').querySelectorAll(`.tags input[name="${f.k}"]:checked`)].map(i => i.value), ...v.split(',')]); out[f.k] = vals.length ? vals : null; continue; } // ticked, then typed
    if (f.t === 'number') v = v === '' ? null : Number(v);
    if (f.req && (v === '' || v == null)) { el.focus(); return; }
    out[f.k] = v === '' ? null : v;
  }
  if (coll === 'pages') { const wanted = dlg._base.slug || slugify(out.title); out.slug = wanted; const clash = list('pages').find(p => p.slug === wanted && p.id !== out.id); if (clash) out.slug = `${wanted}-${uid().slice(0, 4)}`; }
  if (coll === 'assets' && out.odometer != null && !out.odometerOn) out.odometerOn = today(); // a reading needs a date to count
  if (coll === 'assets' && out.sale === 'Sold' && !parseDate(out.soldOn)) out.soldOn = today(); // marked Sold here: today, unless it says when
  if (coll === 'todos') out.doneOn = out.status !== 'done' ? null : cur.status === 'done' ? cur.doneOn ?? null : today(); // done here: today, as its tick says; already done: its own date, or none; reopened: no date
  if (coll === 'schedule' && out.unit === 'miles') { if (out.everyMiles == null) out.everyMiles = out.every; out.every = null; out.unit = 'months'; } // an old miles-only row becomes a mileage interval
  if (coll === 'schedule' && !parseDate(out.nextDue) && parseDate(out.lastDone) && Number(out.every) > 0) out.nextDue = addInterval(out.lastDone, Number(out.every), out.unit || 'months'); // a last-done date and an interval give the next date, as a Done would
  const odo = editorOdo(); // a reading out of step with the car's others waits for a second Save
  if (odo && dlg._odoSeen !== odo.sig) { const n = editorOdoNote(odo); if (n) n.scrollIntoView({ block: 'nearest' }); return; }
  // The car's own reading was copied from this entry (Done sheet): a corrected reading or date moves the copy too, or the stale
  // copy would turn into the next out-of-order reading on the car page right after the fix.
  const b = dlg._base, twin = coll === 'log' && odoTwin(b);
  const cnt = !b.id && $('#f-counts'), task = cnt && cnt.value && !$('#counts-field').hidden ? store.schedule[cnt.value] : null; // "Counts as": tagged like a Done's entry, and rolled after the save
  if (task) out.schedule = task.id;
  const after = dlg._after || (task ? (saved, o) => rollSchedule(task, saved, o && o.confirmed, false) : null); dlg._after = null; // forward only: it may be old history
  dlg.close();
  const saved = await save(coll, out);
  if (twin && out.asset === b.asset && out.mileage > 0 && parseDate(out.date) && (Number(out.mileage) !== Number(b.mileage) || out.date !== b.date)) await save('assets', { ...store.assets[b.asset], odometer: Number(out.mileage), odometerOn: out.date });
  if (after) await after(saved, { confirmed: !!odo }); else toast(`${s.one} saved`);
  if (!dlg._base.id && ['assets', 'projects', 'pages'].includes(coll)) location.hash = coll === 'pages' ? `#/pages/${saved.slug}` : `#/${coll}/${saved.id}`;
});
$('#editor-delete').addEventListener('click', () => {
  const dlg = $('#editor'); const coll = dlg.dataset.coll; const id = dlg.dataset.id;
  // Deleted from its own page: the list it lands on, and Undo goes back to the page if nothing has moved on since. Another record
  // opened over a page (from the finder, say) leaves that page where it is. A wiki page's route holds its slug, not its id.
  const r = state.route, onIt = r.view === coll && r.id && (coll === 'pages' ? (pageBySlug(r.id) || {}).id === id : r.id === id);
  const from = onIt ? location.hash : null, to = `#/${coll}`;
  dlg.close(); remove(coll, id, from ? () => { if (location.hash.split('?')[0] === to) location.hash = from; } : null); // the list's hash may carry its filters
  if (from) location.hash = to;
});
document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => { const d = b.closest('dialog'); if (d.id === 'editor' && holdEditor()) return; d.close(); }));
// A line under an editor field: the odometer warning, or the muted aside for a date after today. It is made empty when the editor
// opens and after that only its text changes: screen readers read out a live region's new text, not a region that arrives full.
// The warning is an alert, the aside a status; the same text is not set again, so a keystroke does not read it out twice.
function fieldNote(input, text, cls) {
  const id = `${input.id}-note`; let n = document.getElementById(id); text = text || '';
  if (!n) { n = document.createElement('p'); n.id = id; n.setAttribute('role', cls === 'warn' ? 'alert' : 'status'); input.closest('.field').append(n); }
  n.className = `field-note ${cls}`; if (n.textContent !== text) n.textContent = text;
  if (text) input.setAttribute('aria-describedby', id); else input.removeAttribute('aria-describedby');
  return text ? n : null;
}
// The odometer check in the log editor, and so in the Done sheet: a reading on a car, checked against the car's others by date.
// A reading, date and car left as they were saved is not checked again, so fixing a typo in the notes of an odd entry stays one click.
function editorOdo() {
  const dlg = $('#editor'), b = dlg._base || {}, val = k => { const el = $(`#f-${k}`); return el && el.value !== '' ? el.value : null; };
  if (dlg.dataset.coll !== 'log' || !$('#editor-fields').classList.contains('car')) return null;
  const mi = val('mileage'), date = val('date'), asset = val('asset');
  if (mi == null || !isCar(store.assets[asset])) return null;
  if (String(mi) === String(b.mileage ?? '') && date === (b.date || null) && asset === (b.asset || null)) return null;
  // Work dated today means "now", as in the car page's box: lower than a reading from earlier today is held too. The car's own reading
  // copied from this entry moves with the save, so it is left out, or a date fix would be held over the very value it replaces.
  const msg = odoConflict(asset, Number(mi), date, b.id || null, date === today(), asset === b.asset && odoTwin(b)); return msg ? { msg, sig: [asset, mi, date].join('|') } : null;
}
// The car's own reading was copied from this saved log entry (the Done sheet does that): same car, same day, same miles. Saving the
// entry moves the copy with it (editor submit), and the check above leaves the copy out.
const odoTwin = b => { const car = b && b.id && store.assets[b.asset]; return !!(isCar(car) && b.mileage != null && b.mileage !== '' && car.odometerOn === b.date && Number(car.odometer) === Number(b.mileage)); };
// Show (or clear) the odometer warning: the reason under the field, and Save turned into "Save anyway" for the reading it names.
function editorOdoNote(o) {
  const dlg = $('#editor'); dlg._odoSeen = o ? o.sig : null; if (o) dlg._odoLive = true; $('#editor-save').textContent = o ? 'Save anyway' : 'Save';
  const mi = $('#f-mileage'); if (!mi) return null;
  if (o) mi.setAttribute('aria-invalid', 'true'); else mi.removeAttribute('aria-invalid');
  return fieldNote(mi, o ? o.msg : '', 'warn');
}
// Work dated after today is allowed (booked ahead, or a slip in the date picker) but said out loud: it would head Recent work and
// move its task's last-done date into the future.
function editorDateNote() {
  const d = $('#f-date'); if (!d || $('#editor').dataset.coll !== 'log') return;
  const n = daysUntil(d.value); fieldNote(d, n > 0 ? `After today (${n === 1 ? 'tomorrow' : `in ${n} days`}). It will count as done on that date.` : '', 'muted');
}
// A task's Next due left empty is worked out on Save from Last done and Every (editor submit), so the date it will get is said under it
function editorDueNote() {
  const n = $('#f-nextDue'); if (!n || $('#editor').dataset.coll !== 'schedule') return;
  const last = $('#f-lastDone').value, every = Number($('#f-every').value), unit = $('#f-unit').value || 'months';
  fieldNote(n, !parseDate(n.value) && parseDate(last) && every > 0 && unit !== 'miles' ? `Left empty: due ${fmtDate(addInterval(last, every, unit))}, counted from Last done.` : '', 'muted');
}
$('#editor-fields').addEventListener('input', e => {
  if (e.target.id === 'f-date') editorDateNote();
  if (/^f-(nextDue|lastDone|every|unit)$/.test(e.target.id)) editorDueNote();
  // Once warned, check as it is edited, until the editor closes: a value that fits on the way (the year 0202 while 2026 is typed,
  // or another car picked and then this one again) clears the note, and a conflict after it brings the note back.
  if ($('#editor')._odoLive && /^f-(mileage|date|asset)$/.test(e.target.id)) editorOdoNote(editorOdo());
});
$('#editor').addEventListener('close', () => { if (!$('#editor').open) $('#editor')._after = null; }); // cancelling the Done sheet rolls nothing (a close arriving late, the next sheet already open, leaves that one's alone: openEditor cleared the old one)
// Unsaved changes: anything typed or picked marks the editor dirty. Then the first Cancel, × or Esc only asks: Cancel turns into
// "Discard changes?" and takes the focus (so a screen reader says it), and a second one discards. Editing again takes the question
// back. Save and Delete close it as before. Chrome lets a page hold Esc once per user action, so a second Esc closes it regardless.
// openEditor starts each one clean; not the close event, which can arrive late (a hidden tab) and would wipe the next one's state.
function editorDirty(on) { const d = $('#editor'); d._dirty = on; editorAsk(false); }
function editorAsk(on) { const d = $('#editor'), c = $('#editor footer [data-close]'); d._asked = on; c.textContent = on ? 'Discard changes?' : 'Cancel'; c.classList.toggle('danger', on); if (on) c.focus(); }
function holdEditor() { const d = $('#editor'); if (!d._dirty || d._asked) return false; editorAsk(true); return true; } // true: held, asked instead of closing
$('#editor-form').addEventListener('input', e => { const d = $('#editor'); if (!e.target.matches('[role="combobox"]')) d._dirty = true; if (d._asked) editorAsk(false); }); // an asset box counts once something is picked (its hidden input): typing undone with Esc changed nothing
$('#editor-form').addEventListener('change', e => { if (!e.target.matches('[role="combobox"]')) $('#editor')._dirty = true; }); // not a reason to take the question back: a field left for the Cancel button fires it
$('#editor').addEventListener('cancel', e => { if (e.cancelable && holdEditor()) e.preventDefault(); }); // Esc, and Back on Android
// Ctrl/Cmd+Enter saves from any field, notes included, through the form's own checks (required fields, "Save anyway"). One save per
// press: a held key repeats, and the repeat would get past the "Save anyway" hold it just raised (so would a held Enter in a field).
$('#editor-form').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.isComposing) return; const save = e.ctrlKey || e.metaKey;
  if (save || (e.repeat && e.target.tagName === 'INPUT')) e.preventDefault(); if (save && !e.repeat) $('#editor-form').requestSubmit($('#editor-save'));
});
// Facing only means something on the map: shown once the thing has a room (or keeps the spot it was placed on), its default named
// as assetShape works it out: things in an outdoor room face the house (the top of the plan), the rest face the viewer (its bottom).
function syncFacing() {
  const rm = $('#f-room'), fc = $('#f-facing'); if (!rm || !fc) return; const b = $('#editor')._base || {};
  const kept = rm.value === rm.dataset.initial && !!b.map, [fl, ...k] = rm.value.split('|');
  const r = rm.value ? mapData().rooms.find(x => x.floor === fl && roomKey(x) === k.join('|')) : kept ? assetRoom(b) : null;
  fc.closest('.field').hidden = !(rm.value || kept); fc.options[0].textContent = `Default (${compassOf(r && r.kind === 'outdoor' ? 'n' : 's').toLowerCase()})`;
}
$('#editor-fields').addEventListener('change', e => { if (e.target.id === 'f-room') syncFacing(); });
// Specs grows with what it holds: CSS field-sizing where the browser has it, else its height follows its content
const growArea = el => { if (CSS.supports('field-sizing', 'content')) return; el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px`; };
$('#editor-fields').addEventListener('input', e => { if (e.target.classList.contains('grow')) growArea(e.target); });
// On a phone the editor is a full-height sheet with Save at its foot; an on-screen keyboard covers the foot unless the sheet ends
// above it (--kb, used by the phone rule only). Pinch-zoom also shrinks the visual viewport, so a zoomed page is left alone. Kept up
// while the editor is closed too, or a keyboard folding away after it closed would leave the next sheet short.
if (window.visualViewport) { const vv = visualViewport, fit = () => { const d = $('#editor'), kb = vv.scale > 1.01 ? 0 : Math.max(0, document.documentElement.clientHeight - vv.height - vv.offsetTop); d.style.setProperty('--kb', `${Math.round(kb)}px`); }; vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); }

// The New picker: the two most often added first, each with a key that picks it while the picker is open (n, then L for a log entry)
const PICK_KEYS = { log: 'L', todos: 'T', assets: 'A', schedule: 'S', projects: 'P', pages: 'W', spices: 'I' }; // games are not offered here: the Game Shelf's own + Game (and n there) adds one
function openPicker() {
  if ($('#picker').open) return; // n again while it is open
  $('#picker-grid').innerHTML = [...Object.keys(PICK_KEYS), ...COLLS.filter(c => !PICK_KEYS[c] && c !== 'games')].filter(c => SCHEMA[c]).map(c => `<button type="button" data-action="new" data-coll="${c}"${PICK_KEYS[c] ? ` aria-keyshortcuts="${PICK_KEYS[c]}"` : ''}><b>${SCHEMA[c].one}${PICK_KEYS[c] ? `<kbd aria-hidden="true">${PICK_KEYS[c]}</kbd>` : ''}</b><span>${SCHEMA[c].blurb}</span></button>`).join('');
  $('#picker').showModal();
}
$('#picker').addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  const c = Object.keys(PICK_KEYS).find(k => PICK_KEYS[k] === e.key.toUpperCase()); if (!c) return;
  e.preventDefault(); e.stopPropagation(); $(`#picker-grid [data-coll="${c}"]`).click(); // the shared "new" action closes the picker and opens the editor
});

// ---------------------------------------------------------------- actions
async function completeSchedule(id, el = null, kb = false) {
  const s = store.schedule[id]; if (!s) return;
  const a = s.asset ? store.assets[s.asset] : null;
  if (isCar(a) || dueInfo(s).everyMiles) { openDoneSheet(s); return; }
  if (el) passDone(el, kb);
  const entry = await save('log', { item: s.task, date: today(), area: s.area || null, asset: s.asset || null, doneBy: 'Me', notes: null, schedule: s.id });
  await rollSchedule(s, entry);
}
// A one-tap Done sends its task on down the list (or off Home's), and focus left on it would follow it there, out of sight, where
// another Enter logs it again. So from the keyboard focus goes on to the next task's button (the one before, for the last), which
// data-keep-focus carries through the redraw; with none, or after a click, it goes to the page (or the map card) the button was on.
function passDone(el, kb) {
  const box = el.closest('#map-card') || $('#main'), all = [...box.querySelectorAll('[data-keep-focus^="done:"]')], i = all.indexOf(el), to = kb && (all[i + 1] || all[i - 1]);
  (to || box).focus({ preventScroll: !to });
}
// A held Enter on a task's button acts once: not once per repeat, nor on whatever focus moves to meanwhile (passDone's next task, which
// may be a "Set last done…" whose dialog then focuses its first pick, or the odometer box behind "Add reading…"). So from an Enter on
// one of those buttons, and on one, repeats are swallowed until the key comes up: on window in the capture phase, ahead of the
// baseline dialog's stopPropagation.
let heldDone = false;
window.addEventListener('keydown', e => {
  if (e.key !== 'Enter') return; const onDone = !!(e.target.closest && e.target.closest('[data-keep-focus^="done:"]'));
  if (!e.repeat) heldDone = onDone; else if (heldDone || onDone) { e.preventDefault(); e.stopPropagation(); }
}, true);
window.addEventListener('keyup', e => { if (e.key === 'Enter') heldDone = false; }, true);
// The sheet behind Done for a car (and behind "Mark done…" anywhere): the log editor prefilled for this task; saving it rolls the task.
function openDoneSheet(s) {
  const a = s.asset ? store.assets[s.asset] : null; const odo = a ? odometerOf(a.id) : null;
  const lastBy = (list('log').filter(l => l.asset === s.asset && l.doneBy).sort(by('date', -1))[0] || {}).doneBy || 'Me';
  openEditor('log', { schedule: s.id }, { item: s.task, area: s.area || (a && a.area) || 'House', asset: s.asset || '', date: today(), doneBy: lastBy });
  $('#editor-title').textContent = `Done: ${s.task}`;
  $('#editor')._after = (saved, o) => rollSchedule(store.schedule[s.id] || s, saved, o && o.confirmed); // the task as it is by then, not as the sheet found it
  const mi = $('#f-mileage'); if (mi && isCar(a)) { mi.placeholder = odo ? `last ${miles(odo.miles)} mi · ${fmtDate(odo.on)}` : 'odometer now'; mi.focus(); }
}
// What a title is about, for matching work to tasks: its words lower-cased, accents and a plural s dropped, without the filler
// that half the titles share, so "Oil and filter change" and "Oil change" meet on "oil" and not on "and" or "change".
const TITLE_FILLER = new Set(['and', 'the', 'for', 'with', 'from', 'new', 'replace', 'replaced', 'change', 'changed', 'check', 'service', 'serviced']);
const titleWords = t => new Set(fnorm(t).split(/[^a-z0-9]+/).map(stem).filter(w => w.length > 2 && !TITLE_FILLER.has(w)));
// The task a piece of work most likely completes: the most title words shared, and at least half of the task's own, so "Oil change"
// is "Oil and filter change" while "New brakes" is not taken for "Brake fluid exchange". null when nothing fits that well.
function bestTask(item, tasks) {
  const iw = titleWords(item); let best = null, top = 0;
  for (const t of tasks) { const tw = titleWords(t.task), n = [...tw].filter(w => iw.has(w)).length, sc = n + n / (tw.size + iw.size); if (n && n * 2 >= tw.size && sc > top) { best = t; top = sc; } }
  return best;
}
// "Set last done…": the work is usually in the history already (an oil change logged at 96,627 mi), so it is offered first: the task's
// asset's entries that share a title word with it and could count (a date for a timed task, a mileage for a mileage one), latest
// first by mileage, then date (serviceOrder). Likely ones go first: sharing half the task's words, and half of those no other task on
// the asset uses ("oil" for the oil change, "engine", "cabin", "air" for the air filters), so an air-filter job that shares only
// "filter", or an "engine coolant" one, sits under "Other matches", while a combined "Oil and filter change, engine air filter" is
// likely for both. None that fit, or "None of these", goes on to the Done sheet for today.
function baselineCands(s) {
  const tw = titleWords(s.task), i = dueInfo(s), timed = !!Number(s.every) && s.unit !== 'miles';
  const pool = list('log').filter(l => s.asset ? l.asset === s.asset : !l.asset && (!s.area || l.area === s.area)); // a task on no asset: loose work in its area
  const theirs = new Set(list('schedule').filter(t => t.id !== s.id && (s.asset ? t.asset === s.asset : !t.asset && t.area === s.area)).flatMap(t => [...titleWords(t.task)]));
  const own = [...tw].filter(w => !theirs.has(w)); // the task's own words; none (every word shared with another task): the half rule alone
  const fits = l => (timed && parseDate(l.date)) || (i.everyMiles && Number(l.mileage) > 0);
  return serviceOrder(pool.filter(fits)).map(l => ({ l, shared: new Set([...titleWords(l.item)].filter(w => tw.has(w))) })).filter(x => x.shared.size)
    .map(x => ({ ...x, strong: x.shared.size * 2 >= tw.size && own.filter(w => x.shared.has(w)).length * 2 >= own.length }))
    .sort((p, q) => q.strong - p.strong); // stable: service order within each
}
// The title with the shared words marked, as the finder marks a match
const markWords = (t, ws) => String(t || '').split(/([\p{L}\p{N}]+)/u).map((p, k) => k % 2 && ws.has(stem(fnorm(p))) ? `<mark>${esc(p)}</mark>` : esc(p)).join('');
function baselineDlg() {
  let d = $('#baseline'); if (d) return d;
  d = Object.assign(document.createElement('dialog'), { id: 'baseline', className: 'editor baseline' }); d.setAttribute('aria-labelledby', 'baseline-title');
  d.innerHTML = `<form method="dialog"><header><h2 id="baseline-title"></h2><button class="icon" type="button" data-close aria-label="Close">×</button></header>
    <div class="baseline-body"><p class="baseline-lead" id="baseline-lead"></p><ul class="rows baseline-rows" id="baseline-rows"></ul></div>
    <footer><button class="btn" type="button" data-action="baseline-new">None of these, log it now</button><span class="spacer"></span><button class="btn" type="button" data-close>Cancel</button></footer></form>`;
  d.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => d.close()));
  d.addEventListener('keydown', e => e.stopPropagation()); // keys stay in the modal: the page's shortcuts (map [ ] and Escape, n, /) check only #editor and #picker; Escape still closes it natively
  d.addEventListener('close', () => { if (document.activeElement === document.body) $('#main').focus({ preventScroll: true }); }); // the button that opened it went with the redraw (its row left a Needs setup filter)
  $('#editor').after(d); return d;
}
function openBaseline(s) {
  const cands = baselineCands(s); if (!cands.length) { openDoneSheet(s); return; }
  const d = baselineDlg(); d.dataset.id = s.id; const where = assetName(s.asset) || (s.area ? `${s.area} work` : 'the log');
  $('#baseline-title').textContent = `Last done: ${s.task}`;
  $('#baseline-lead').innerHTML = `Already in ${esc(where)}'s history? Pick the last time; the task counts on from its ${dueInfo(s).everyMiles ? 'mileage and date' : 'date'}. Nothing new is logged.`;
  $('#baseline-rows').innerHTML = cands.map(({ l, shared, strong }, k) => `${!strong && k && cands[k - 1].strong ? '<li class="sep">Other matches</li>' : ''}<li><button type="button" class="pick" data-action="baseline-pick" data-log="${l.id}"><span class="t">${markWords(l.item, shared)}<span class="sub">${[Number(l.mileage) > 0 ? `${miles(l.mileage)} mi` : '', l.date ? fmtDate(l.date) : 'undated', l.doneBy || ''].filter(Boolean).map(esc).join(' · ')}</span></span><span class="go" aria-hidden="true">›</span></button></li>`).join('');
  d.showModal(); const first = d.querySelector('.pick'); if (first) first.focus();
}
// The picked entry becomes the baseline: the task's last-done mileage (from its own asset's work) and date move up to the entry's,
// never back, and the next date is counted from it as a Done would (rollSchedule). The entry is linked to the task if it was not
// linked to one. Nothing is logged; Undo puts the task back (undoDone) and unlinks the entry.
async function setBaseline(s, l) {
  const next = { ...s }, mi = Number(l.mileage) > 0 && (l.asset || null) === (s.asset || null) ? Number(l.mileage) : null;
  if (mi != null && !(Number(s.lastMiles) >= mi)) next.lastMiles = mi;
  if (parseDate(l.date) && !(s.lastDone && s.lastDone >= l.date)) { next.lastDone = l.date; next.nextDue = s.every && s.unit !== 'miles' ? addInterval(l.date, Number(s.every), s.unit || 'months') : null; }
  if (next.lastMiles === s.lastMiles && next.lastDone === s.lastDone) { toast(`“${s.task}” already counts from later work than that.`); return; }
  const rolled = (await save('schedule', next)).updated;
  const linked = !l.schedule ? await save('log', { ...l, schedule: s.id }) : null;
  const from = [next.lastMiles !== s.lastMiles ? `${miles(next.lastMiles)} mi` : '', next.lastDone !== s.lastDone ? fmtDate(next.lastDone) : ''].filter(Boolean).join(' on ');
  const i = dueInfo(next), when = i.basis === 'miles' ? (i.milesLeft < 0 ? `${miles(-i.milesLeft)} mi overdue` : `next in ${miles(i.milesLeft)} mi`) : i.basis === 'date' ? `next due ${fmtDate(next.nextDue)}${i.days < 0 ? `, ${-i.days}d overdue` : ''}` : dueText(next)[0];
  toast(`“${s.task}” counts from ${from}: ${when}`, { action: { label: 'Undo', run: () => {
    const e = store.log[l.id]; if (linked && e && e.updated === linked.updated) restore('log', l); // unlinked unless edited since
    undoDone({ task: s, car: null, log: null, read: null, rolled }); } } });
}
document.addEventListener('click', e => {
  const el = e.target.closest('[data-action^="baseline"]'); if (!el) return;
  const a = el.dataset.action, d = $('#baseline'), s = store.schedule[a === 'baseline' ? el.dataset.id : d && d.dataset.id];
  if (a !== 'baseline' && d) d.close(); if (!s) return;
  if (a === 'baseline') openBaseline(s);
  else if (a === 'baseline-new') openDoneSheet(s);
  else if (a === 'baseline-pick') { const l = store.log[el.dataset.log]; if (l) setBaseline(s, l); }
});
// "Add reading…": the car's page with the caret in its odometer box (after the route change has drawn the page and focused it).
function goOdo(id) {
  const focus = () => { const i = $(`form[data-odo="${id}"] input`); if (i) { i.focus({ preventScroll: true }); i.scrollIntoView({ block: 'center' }); } };
  if (state.route.view === 'assets' && state.route.id === id) { focus(); return; }
  window.addEventListener('hashchange', () => setTimeout(focus), { once: true }); location.hash = `#/assets/${id}`;
}
document.addEventListener('click', e => {
  const el = e.target.closest('[data-action="odo-go"], [data-action="edit-due"], [data-action="edit-car"]'); if (!el) return;
  if (el.dataset.action === 'odo-go') goOdo(el.dataset.id);
  else { const s = store.schedule[el.dataset.id]; if (s) { openEditor('schedule', s); const f = $(el.dataset.action === 'edit-due' ? '#f-nextDue' : '#f-asset-q'); if (f) { f.focus(); if (comboBox(f)) comboShow(comboBox(f)); } } } // "Set date…" / "Set car…": the task editor at that field (the asset's box, its list open)
});
// Whether work on a date and at a mileage is later than what a task counts from: each moves the task on only when it is newer (a same-day
// date or an equal reading moves nothing). Shared by "Counts as" (rollSchedule with back off) and its note under the select.
const movesTask = (s, date, mi) => ({ date: !!date && !(s.lastDone && s.lastDone >= date), mi: mi != null && !(Number(s.lastMiles) >= mi) });
// Roll a task forward from the log entry that completed it: last done, the mileage baseline, and the next date (or none, never a stale one).
// The toast offers Undo: the task as it was, the car's reading as it was, and the new log entry gone.
// back: false for work logged by hand that "Counts as" the task, which is often old history: then the date and the mileage each move
// only forward (as setBaseline's do), an undated entry moves no date and no reading, and work older on both counts is linked only.
async function rollSchedule(s, entry, confirmed = false, back = true) { // confirmed: the odometer warning was already shown and accepted
  const dated = parseDate(entry.date) ? entry.date : null, date = dated || today(); const next = { ...s };
  const mi = entry.mileage != null && entry.mileage !== '' && Number(entry.mileage) > 0 ? Number(entry.mileage) : null; // 0 is not a reading
  const carId = entry.asset || s.asset; const sameCar = !entry.asset || entry.asset === s.asset;
  const fwd = back ? { date: true, mi: true } : movesTask(s, dated, sameCar ? mi : null);
  if (fwd.date) { next.lastDone = date; next.nextDue = s.every && s.unit !== 'miles' ? addInterval(date, Number(s.every), s.unit || 'months') : null; }
  if (mi != null && sameCar && fwd.mi) next.lastMiles = mi; // a baseline only makes sense on the task's own car
  if (!back && !fwd.date && !(mi != null && sameCar && fwd.mi)) { // older on both counts: the entry is linked (submit) and the task stays put
    const last = [s.lastDone ? fmtDate(s.lastDone) : '', finiteOf(s.lastMiles) != null ? `${miles(s.lastMiles)} mi` : ''].filter(Boolean).join(' at ');
    toast(`Logged “${entry.item}”, linked to “${s.task}”${last ? `, which already counts from later work (${last})` : ''}`); return;
  }
  const was = { task: store.schedule[s.id] || s, car: carId && store.assets[carId], log: entry.id, read: mi != null && { mi, date } }; // for Undo, before anything moves
  was.rolled = (await save('schedule', next)).updated; // the task as the Done left it, to tell a later edit apart
  const warn = mi != null && carId && (back || dated) ? await bumpOdometer(carId, mi, date) : ''; // an undated old entry is no reading for today
  const i = dueInfo(next), over = i.milesLeft != null && i.milesLeft < 0;
  const due = [next.nextDue ? `next due ${fmtDate(next.nextDue)}` : '', i.milesLeft == null ? '' : over ? `${miles(-i.milesLeft)} mi overdue` : `${next.nextDue ? 'or' : 'next'} in ${miles(i.milesLeft)} mi`].filter(Boolean).join(over ? ', ' : ' ');
  toast(`Logged “${entry.item && entry.item !== s.task ? `${entry.item}” as “${s.task}` : s.task}”${due ? `, ${due}` : ''}${warn && !confirmed ? `. ${warn}` : ''}`, { action: { label: 'Undo', run: () => undoDone(was) } });
}
// Undo a Done. Only what the Done changed goes back, and only while it still stands: the car gets back its reading (and the time it
// was last saved) while it still holds the Done's reading, so a newer one from the car page or another device stays; the task comes
// back word for word unless it was edited since, and then only its last-done, next-due and mileage baseline go back.
function undoDone({ task, car, log, read, rolled }) {
  const putBack = (cur, old, keys) => { const back = { ...cur }; for (const k of keys) if (k in old) back[k] = old[k]; else delete back[k]; return back; };
  const a = car && store.assets[car.id], moved = a && (a.odometer !== car.odometer || a.odometerOn !== car.odometerOn);
  const ours = moved && read && Number(a.odometer) === read.mi && a.odometerOn === read.date;
  if (ours) restore('assets', putBack(a, car, ['odometer', 'odometerOn', 'created', 'updated']));
  const t = store.schedule[task.id];
  if (t) restore('schedule', t.updated === rolled ? task : putBack(t, task, ['lastDone', 'nextDue', 'lastMiles'])); // deleted since (another device): it stays deleted
  if (log) unwrite('log', log);
  toast(!t ? `“${task.task}” was deleted since, so it was not put back` : `“${task.task}” is back as it was${moved && !ours ? `; ${a.name || 'the car'} keeps its newer reading` : ''}`);
}
// A new odometer reading. It moves the car's reading when it is the newest (same day: the higher one); an explicit update always does.
// Returns a warning to show when the reading is lower than the latest known one and is not simply backdated. Same day counts only for
// today, as in odoConflict's "now", so the toast after a Done never calls out a reading the log editor let through without a word.
async function bumpOdometer(assetId, mi, date, force = false) {
  const a = store.assets[assetId]; if (!a) return '';
  const cur = odometerOf(assetId);
  const warn = cur && mi < cur.miles && (date > cur.on || (date === cur.on && date === today())) ? `${miles(mi)} mi is lower than the last reading, ${miles(cur.miles)} mi on ${fmtDate(cur.on)}` : '';
  const stored = a.odometer != null && a.odometer !== '' && parseDate(a.odometerOn) ? { miles: Number(a.odometer), on: a.odometerOn } : null;
  if (!force && stored && (stored.on > date || (stored.on === date && stored.miles > mi))) return warn;
  await save('assets', { ...a, odometer: mi, odometerOn: date });
  return warn;
}
// A typed reading: a text box (so a live update can put the caret back, which a number box hides) that takes "99,500" too.
const odoNum = s => Math.round(Number(String(s).replace(/[,\s]/g, '')));
// The car page's odometer box. A reading out of step with the car's others is held back with the reason under the box and the
// button turned to "Save anyway"; pressing it again saves. The hold lives in state.odoWarn so a live update redraws it.
// role=alert reads the reason out once, on the redraw that sets the hold, not again on every keystroke or live update after it.
const holdOdo = w => { state.odoWarn = w; render(); w.said = true; };
document.addEventListener('submit', async e => {
  const f = e.target.closest('form[data-odo]'); if (!f) return;
  e.preventDefault(); const inp = f.querySelector('input'); const v = odoNum(inp.value); const id = f.dataset.odo;
  if (!inp.value.trim()) { inp.focus(); return; }
  if (!isFinite(v) || v <= 0) { holdOdo({ id, miles: inp.value, msg: 'Type the reading in miles, like 99,500.', bad: true }); const b = $(`form[data-odo="${id}"] input`); if (b) b.focus({ preventScroll: true }); return; }
  const msg = odoConflict(id, v, today(), null, true), held = state.odoWarn && !state.odoWarn.bad && state.odoWarn.id === id && state.odoWarn.miles === v;
  if (msg && !held) { const onBtn = document.activeElement === f.querySelector('button'); holdOdo({ id, miles: v, msg }); if (onBtn) { const b = $(`form[data-odo="${id}"] button`); if (b) b.focus({ preventScroll: true }); } return; }
  state.odoWarn = null; inp.value = ''; // an accepted reading leaves the box empty, not restored by the redraw
  const warn = await bumpOdometer(id, v, today(), true); toast(`Odometer: ${miles(v)} mi${warn && !held ? `. ${warn}` : ''}`);
});
// Editing a held reading checks it again as it is typed: the reason updates, or goes away with the hold when the reading fits.
document.addEventListener('input', e => {
  const f = e.target.closest && e.target.closest('form[data-odo]'); if (!f || !state.odoWarn || state.odoWarn.id !== f.dataset.odo) return;
  const v = odoNum(e.target.value); const msg = !state.odoWarn.bad && v > 0 ? odoConflict(f.dataset.odo, v, today(), null, true) : ''; // typing clears a not-a-number note
  state.odoWarn = msg ? { ...state.odoWarn, miles: v, msg } : null; render();
});
// Tick or untick a to-do. Undo puts back the copy from before, so a "waiting" or "doing" to-do ticked by mistake keeps its status.
// Ticked, with an asset: Log it too, for the work as a log entry (logTodo), unless it is logged already (todoEntry, as its page says).
async function toggleTodo(id) {
  const t = store.todos[id]; if (!t) return; const done = t.status !== 'done', n = t.name || 'to-do';
  const saved = await save('todos', { ...t, status: done ? 'done' : 'open', doneOn: done ? today() : null });
  const back = () => t.status === 'done' ? `“${n}” is done again` : t.status === 'waiting' || t.status === 'doing' ? `“${n}” is back to ${t.status}` : `“${n}” is open again`;
  const undo = { label: 'Undo', run: () => {
    const cur = store.todos[id]; if (!cur) { toast(`“${n}” was deleted, so there is nothing to undo`); return; }
    if (cur.updated !== saved.updated) { toast(`“${n}” has changed since, so it was left as it is`); return; } // edited meanwhile (another device): keep that
    restore('todos', t); toast(back()); } };
  toast(done ? `Done: “${n}”` : `Reopened “${n}”`, { actions: [undo, done && store.assets[t.asset] && !todoEntry(t) && { label: 'Log it', run: () => logTodo(store.todos[id] || { ...t, doneOn: today() }) }] });
}
// "Log it": a done to-do as a log entry, in the editor prefilled the way the Done sheet is: its name, asset, area (the asset's when the
// to-do's is not one a log entry has), the day it was done, its notes; the car's last reading as the mileage hint, left to type.
// Counts as then offers the asset's task the name matches. Its files can come along, ticked: the entry lists the same Storage
// objects, which stay while any record lists them (dropFiles), so removing one from either record leaves the other's.
const todoFiles = t => (Array.isArray(t.files) ? t.files : []).filter(f => f && typeof f === 'object' && (f.path || fileHref(f.url)));
// A log entry for the same asset under the same name, made since the to-do (not last year's of the same job): what Log it made,
// so the done to-do's page links it instead of offering it again
const todoEntry = t => { const n = fnorm(t.name).trim(); return !!n && list('log').filter(l => l.asset === t.asset && fnorm(l.item).trim() === n && !(l.created < t.created)).sort(by('created', -1))[0]; };
function logTodo(t) {
  const a = store.assets[t.asset]; if (!a) throw new Error('its asset is gone');
  const odo = isCar(a) ? odometerOf(a.id) : null, fs = todoFiles(t);
  const lastBy = (list('log').filter(l => l.asset === a.id && l.doneBy).sort(by('date', -1))[0] || {}).doneBy || 'Me';
  openEditor('log', fs.length ? { files: fs } : {}, { item: t.name || '', area: AREAS.includes(t.area) ? t.area : AREAS.includes(a.area) ? a.area : 'House', asset: a.id, date: parseDate(t.doneOn) ? t.doneOn : today(), doneBy: lastBy, notes: t.notes || '' });
  $('#editor-title').textContent = `Log: ${t.name || 'to-do'}`;
  if (fs.length) { // after the notes: one tick for all of them, named so it is plain which
    const dlg = $('#editor'), box = Object.assign(document.createElement('div'), { className: 'field wide', id: 'carry-field' }), names = fs.map(fileName);
    box.innerHTML = `<span class="carry-cap" aria-hidden="true">Files</span><label class="carry"><input type="checkbox" id="f-carry" checked><span>Attach the to-do’s ${fs.length === 1 ? 'file' : `${fs.length} files`}<span class="sub">${esc(names.slice(0, 3).join(', '))}${names.length > 3 ? `, and ${names.length - 3} more` : ''}</span></span></label>`;
    ($('#f-notes') || $('#f-item')).closest('.field').after(box);
    $('#f-carry').addEventListener('change', e => { const { files, ...rest } = dlg._base || {}; dlg._base = e.target.checked ? { ...rest, files: fs } : rest; });
  }
  const mi = $('#f-mileage'); if (mi && isCar(a)) { mi.placeholder = odo ? `last ${miles(odo.miles)} mi · ${fmtDate(odo.on)}` : 'odometer now'; mi.focus(); }
}
// The to-do's page, once it is done: Log it… while no entry has its name (the toast's offer has gone after 6 s)
document.addEventListener('click', e => { const b = e.target.closest('[data-action="todo-log"]'), t = b && store.todos[b.dataset.id]; if (t) try { logTodo(t); } catch (err) { toast(`Couldn't log it (${err.message}).`, true); } });
function exportJSON() {
  const data = Object.fromEntries(COLLS.map(c => [c, list(c)]));
  const blob = new Blob([JSON.stringify({ exported: new Date().toISOString(), ...data, map: store.map || null }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `home-base-${today()}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function importJSON(file) {
  try {
    const data = JSON.parse(await file.text());
    let n = 0; const writes = [];
    for (const c of COLLS) for (const d of (data[c] || [])) { if (!d.id) continue; writes.push([userDoc(c, d.id), d]); }
    if (data.map && typeof data.map === 'object') writes.push([doc(db, 'users', dataUid(), 'map', 'layout'), { ...data.map, id: 'layout' }]);
    for (let i = 0; i < writes.length; i += 400) { const batch = writeBatch(db); for (const [ref, d] of writes.slice(i, i + 400)) { batch.set(ref, d, { merge: true }); n++; } await batch.commit(); } // a batch holds 500 writes at most
    toast(`Imported ${n} records${data.map ? ', map included' : ''}`);
  } catch (e) { toast(`Import failed (${e.message})`, true); }
}

async function seed() {
  const have = (c, k, v) => list(c).some(d => String(d[k] || '').toLowerCase() === v.toLowerCase());
  const batch = writeBatch(db); let n = 0;
  const put = (c, d) => { const id = uid(); const now = Date.now(); const doc_ = { ...d, id, created: now, updated: now }; if (c === 'pages') doc_.slug = slugify(d.title); batch.set(userDoc(c, id), doc_); n++; };
  const sched = [
    ['Replace furnace filter', 'House', 3, 'months', '2027-02-01', 'Record the filter size on the furnace asset so it is one tap away at the store.'],
    ['Test smoke and CO detectors, replace batteries', 'House', 6, 'months', '2027-03-14', 'Pair with the clock changes in March and November.'],
    ['Clean gutters and downspouts', 'House', 6, 'months', '2027-04-15', 'Spring after the pollen, fall after the leaves.'],
    ['Flush water heater', 'House', 12, 'months', '2027-06-01', 'Check the anode rod every few years.'],
    ['Service furnace or heat pump', 'House', 12, 'months', '2027-09-15', 'Book before the first cold snap.'],
    ['Drain hoses and winterize outdoor faucets', 'Yard', 12, 'months', '2026-11-28', 'Due now if not already done this year.'],
    ['Oil change', 'Car', 6, 'months', null, 'Add the car as an asset with its oil spec and last service mileage.', 6000],
    ['Rotate tires', 'Car', 6, 'months', null, 'Usually with every oil change.', 6000],
    ['Replace engine and cabin air filters', 'Car', 12, 'months', null, 'Record both part numbers on the car asset.', 12000]
  ];
  for (const [task, area, every, unit, nextDue, notes, everyMiles] of sched) if (!have('schedule', 'task', task)) put('schedule', { task, area, every, unit, nextDue, notes, asset: null, lastDone: null, season: null, everyMiles: everyMiles || null, lastMiles: null });
  if (!have('pages', 'title', 'Start here')) put('pages', { title: 'Start here', area: '', body: '# Start here\n\nThis is your logbook. A few habits make it earn its keep:\n\n- **Log work the day it happens.** From Home, hit *Log work*. Link it to the asset so the asset page builds its own history.\n- **Put part numbers on assets.** Filter sizes, oil spec, tire size, the plumber\'s number. Open the asset at the store.\n- **Let Schedule do the remembering.** When something is due, press *Done* and it logs the work and rolls the date forward.\n- **Write pages for the rest.** Where the water shutoff is, how the sprinkler controller works, what the mechanic said. Link pages with double brackets, like [[House overview]].\n\nAsk Claude to log, look up or summarize any of this.' });
  if (!have('pages', 'title', 'House overview')) put('pages', { title: 'House overview', area: 'House', body: '# House overview\n\n## Shutoffs\n\n- Water main: \n- Gas: \n- Electrical panel: \n\n## People to call\n\n| Who | For | Number |\n| --- | --- | --- |\n|  |  |  |\n\n## Quirks\n\n- ' });
  if (!n) { toast('Starter content is already here'); return; }
  try { await batch.commit(); toast(`Added ${n} starter items`); } catch (e) { toast(`Couldn't add starter content (${e.code || e.message})`, true); }
}

// One-tap Done and a to-do's tick save and redraw at once, so the row moves off and the next slides under the pointer (on a to-do's
// page, Log it… takes Mark done's place): the second click of a double-click, or a second tap soon after, would act on that one too.
// So a click with detail 2+ on one of them is dropped, and so is one on another of them at the same spot within 0.7 s; keyboard
// activations (detail 0) are left alone. Capture phase, ahead of todo-log's own listener; preventDefault keeps a checkbox as it was.
let lastQuick = { t: -1e9, key: '', x: 0, y: 0 };
document.addEventListener('click', e => {
  const el = e.target.closest && e.target.closest('[data-action="complete"], [data-action="toggle-todo"], [data-action="todo-log"]'); if (!el || !e.detail) return;
  const key = `${el.dataset.action}:${el.dataset.id}`, near = Math.hypot(e.clientX - lastQuick.x, e.clientY - lastQuick.y) < 24;
  if (e.detail > 1 || (e.timeStamp - lastQuick.t < 700 && near && key !== lastQuick.key)) { e.preventDefault(); e.stopPropagation(); return; }
  lastQuick = { t: e.timeStamp, key, x: e.clientX, y: e.clientY };
}, true);
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-action]'); if (!el) return;
  const a = el.dataset.action;
  if (a === 'new') {
    $('#picker').open && $('#picker').close();
    const presets = {}; if (el.dataset.asset) presets.asset = el.dataset.asset; if (el.dataset.area) presets.area = el.dataset.area; if (el.dataset.doneBy) presets.doneBy = el.dataset.doneBy; if (el.dataset.title) presets.title = el.dataset.title; if (el.dataset.sale) presets.sale = el.dataset.sale;
    if (el.dataset.gamePlatform) presets.platforms = [el.dataset.gamePlatform]; if (el.dataset.gameService) presets.services = [el.dataset.gameService]; if (el.dataset.gameStatus) presets.status = el.dataset.gameStatus; // the Game Shelf's filters
    const base = el.dataset.slug ? { slug: el.dataset.slug } : {};
    openEditor(el.dataset.coll, base, presets);
  }
  else if (a === 'edit') openEditor(el.dataset.coll, store[el.dataset.coll][el.dataset.id]);
  else if (a === 'edit-notes') { openEditor(el.dataset.coll, store[el.dataset.coll][el.dataset.id]); const f = $('#f-notes'); if (f) f.focus(); } // "+ Add notes": the editor at its Notes box
  else if (a === 'home-map') { const g = e.target.closest('[data-asset]'), f = e.target.closest('[data-focus]'); mapState.mode = 'view'; mapState.cam = null; mapState.sel = null; mapState.placing = null; mapState.tool = null; if (g) { mapState.sel = g.dataset.asset; mapState.focusAsset = g.dataset.asset; } else if (f) mapState.focus = f.dataset.focus; location.hash = '#/map'; }
  else if (a === 'complete') completeSchedule(el.dataset.id, el, !e.detail); // detail 0: Enter or Space, not a click
  else if (a === 'complete-sheet') { const sch = store.schedule[el.dataset.id]; if (sch) openDoneSheet(sch); }
  else if (a === 'toggle-todo') toggleTodo(el.dataset.id);
  else if (a === 'spice-low') spiceLow(el.dataset.id);
  else if (a === 'spice-replaced') spiceReplaced(el.dataset.id);
  else if (a === 'edit-page') { state.editing.page = el.dataset.id; render(); $('#page-editor').focus(); }
  else if (a === 'cancel-page') { state.editing.page = null; render(); }
  else if (a === 'save-page') { const p = store.pages[el.dataset.id]; state.editing.page = null; await save('pages', { ...p, body: $('#page-editor').value }); toast('Page saved'); }
  else if (a === 'seed') seed();
  else if (a === 'export') exportJSON();
  else if (a === 'theme') { const v = el.dataset.value; try { if (v === 'system') { delete document.documentElement.dataset.theme; localStorage.removeItem('hb.theme'); } else { document.documentElement.dataset.theme = v; localStorage.setItem('hb.theme', v); } } catch {} syncThemeColor(); render(); }
});
document.addEventListener('click', e => {
  const b = e.target.closest('button[data-filter]'); if (!b) return;
  (state.filters[b.dataset.filter] ||= {})[b.dataset.key] = b.dataset.value; render();
});
document.addEventListener('input', e => {
  const i = e.target.closest('input[data-filter]'); if (!i) return;
  (state.filters[i.dataset.filter] ||= {})[i.dataset.key] = i.value; // noted at once: the hash, Back and a live redraw use it
  clearTimeout(hashSync.t); hashSync.t = setTimeout(syncHash, 400); // armed here too, so leaving the box before the redraw still writes the hash
  clearTimeout(typed.t); typed.t = setTimeout(typedRender, 120); // the list follows once typing pauses; render keeps the box focused, caret and all
});
document.addEventListener('change', e => { const s = e.target.closest && e.target.closest('select[data-filter]'); if (s) { (state.filters[s.dataset.filter] ||= {})[s.dataset.key] = s.value; render(); } }); // a filter's select, such as Schedule's asset
document.addEventListener('change', e => { if (e.target.dataset.action === 'import' && e.target.files[0]) importJSON(e.target.files[0]); });
document.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === 'Tab') && typed.t && e.target.matches && e.target.matches('input[data-filter]')) render(); // Enter, a phone's Search key: the results at once; Tab: the list redrawn while the box still has focus, or the late redraw would drop the control Tab moved to
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('label.btn')) { const inp = e.target.querySelector('input[type="file"]'); if (inp) { e.preventDefault(); inp.click(); } }
  if (e.key === 'Enter' && e.target.dataset && e.target.dataset.action === 'home-map') { e.preventDefault(); e.target.click(); }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.id === 'page-editor') { e.preventDefault(); $('[data-action="save-page"]').click(); }
  if (e.key === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey && state.user && !typingIn(e.target) && !document.querySelector('dialog[open]')) { e.preventDefault(); newHere(); }
});
// wiki links to pages that don't exist yet open the editor prefilled
document.addEventListener('click', e => {
  const a = e.target.closest('a.wiki.missing'); if (!a) return;
  e.preventDefault(); openEditor('pages', { slug: slugify(a.dataset.title) }, { title: a.dataset.title });
});

// ---------------------------------------------------------------- finder (Ctrl+K)
// One box that finds anything: a thing by its name, type, model, serial, specs or notes, or by where it is ("garage", "fridge"),
// and the to-dos, tasks, log entries, pages and projects that mention it. Every word must match somewhere; names count most.
// A room chip narrows the search to one room. Enter shows a thing on the map, lit and with its card open, and opens anything else.
const finder = { q: '', scope: null, sel: 0, items: [] };
const fnorm = s => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
const stem = w => w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w;
// how well one query word fits one field: a whole word, the start of a word, anywhere inside, or (fuzzy fields only) a typo of it
function wordScore(field, w, fuzzy) {
  if (!field) return 0;
  for (const x of w === stem(w) ? [w] : [w, stem(w)]) {
    const at = field.indexOf(x); if (at < 0) continue;
    const start = at === 0 || /[^a-z0-9]/.test(field[at - 1]); const end = at + x.length >= field.length || /[^a-z0-9]/.test(field[at + x.length]);
    return start && end ? 3 : start ? 2 : 1;
  }
  return fuzzy && fuzzySpan(field, w) ? 0.4 : 0;
}
// A typo: the typed word's letters in order inside one word of the field, spread over at most twice its length ("furnce" finds
// Furnace). Only for words of 4+ letters, so "oil" never lights up "Generator inlet". Returns [from, to) or null.
function fuzzySpan(field, w) {
  if (w.length < 4 || !/^[a-z0-9]+$/.test(w)) return null;
  for (let i = field.indexOf(w[0]); i >= 0; i = field.indexOf(w[0], i + 1)) {
    let k = 1, j = i + 1;
    for (; k < w.length && j < field.length && j - i < 2 * w.length && /[a-z0-9]/.test(field[j]); j++) if (field[j] === w[k]) k++;
    if (k === w.length) return [i, j];
  }
  return null;
}
// fields: [[text, weight, fuzzy?], ...] → { s, fz }. s is 0 unless every word lands somewhere; fz when some word landed only as a typo.
function scoreFields(fields, words) {
  let s = 0, fz = false;
  for (const w of words) { let best = 0, real = false; for (const [t, wt, f] of fields) { const v = wordScore(t, w, f); if (v >= 1) real = true; best = Math.max(best, v * wt); } if (!best) return { s: 0, fz }; s += best; fz ||= !real; }
  return { s, fz };
}
// typo matches only fill a group that has nothing better
const realFirst = hits => hits.some(h => !h.fz) ? hits.filter(h => !h.fz) : hits;
// fnorm a character at a time, keeping where each normalized character came from: "…" becomes "...", so indexes into fnorm(t) drift
function normMap(t) { let n = ''; const from = []; for (let k = 0; k < t.length; k++) { const c = fnorm(t[k]); n += c; for (let j = 0; j < c.length; j++) from.push(k); } return { n, from }; }
// the matched words marked in a piece of text (and, in a name searched with typos allowed, the letters a typo matched)
function hl(text, words, fuzzy = false) {
  const t = String(text ?? ''); if (!words.length) return esc(t);
  const { n, from } = normMap(t); const marks = new Array(t.length).fill(false); const mark = (a, b) => { for (let k = a; k < b; k++) marks[from[k]] = true; };
  for (const w of words) {
    let hit = false; for (const x of new Set([w, stem(w)])) { let i = n.indexOf(x); while (i >= 0) { hit = true; mark(i, i + x.length); i = n.indexOf(x, i + x.length); } }
    const sp = !hit && fuzzy && fuzzySpan(n, w); if (sp) mark(...sp);
  }
  let out = '', on = false; for (let k = 0; k < t.length; k++) { if (marks[k] !== on) { out += on ? '</mark>' : '<mark>'; on = marks[k]; } out += esc(t[k]); } return out + (on ? '</mark>' : '');
}
// Markdown as one line of plain text, for a snippet. Only the syntax goes: links to their text, # and > at a line's start, list
// bullets, emphasis that wraps words, backticks, code fences, rules and a table's pipes. A # or _ that is text stays ("invoice
// #4471", "scan_2024.pdf", "5W-30 ~6k mi"), and a backslash escape keeps its character.
function plainText(s) {
  const lines = String(s || '').replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (m, t, l) => l || t).replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<((?:https?|mailto):[^>\s]+)>/g, '$1').split(/\r?\n/);
  const rule = l => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(l) || /^\s*([*_=-])(\s*\1){2,}\s*$/.test(l); // a table's rule row, ---, ***, ===
  const table = lines.some(l => l.includes('|') && rule(l)); // a real table: every pipe in the note is a cell edge
  const emph = t => t.replace(/(?<!\\)\*\*(?=\S)(.+?)(?<=[^\s\\])\*\*/g, '$1').replace(/(?<![\w\\])__(?=\S)(.+?)(?<=[^\s\\])__(?!\w)/g, '$1')
    .replace(/(?<![\\~])(~~?)(?=[^\s~])(.+?)(?<=[^\s~\\])\1(?!~)/g, '$2').replace(/(?<![\w\\])\*(?=[^\s*])(.+?)(?<=[^\s\\])\*(?!\w)/g, '$1').replace(/(?<![\w\\])_(?=[^\s_])(.+?)(?<=[^\s\\])_(?!\w)/g, '$1');
  const out = []; let fence = false;
  for (let l of lines) {
    if (/^\s*(```|~~~)/.test(l)) { fence = !fence; continue; } // a fence's code stays as written, the fence goes
    if (fence) { out.push(l); continue; }
    if (rule(l)) continue;
    l = l.replace(/^\s*(>\s?)+/, '');
    if (/^\s*#{1,6}(\s|$)/.test(l)) l = l.replace(/^\s*#{1,6}\s*/, '').replace(/\s+#+\s*$/, ''); // "## Heading ##"; "#4471" is no heading
    l = l.replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/, ''); // a bullet and its task box; "1." stays, it says something
    if (table ? l.includes('|') : /^\s*\|.*\|\s*$/.test(l)) l = l.replace(/(?<!\\)\|/g, ' ');
    out.push(l.split(/(`+[^`]+`+)/).map((p, i) => i % 2 ? p.replace(/`/g, '') : emph(p).replace(/`/g, '')).join('')); // code spans keep their * and _
  }
  return out.join(' ').replace(/\\([\\`*_{}\[\]()#+\-.!|~>])/g, '$1').replace(/\s+/g, ' ').trim();
}
// Why a row matched when its name does not show it: the first text that holds one of the words, cut to max characters around
// the match (snapped to spaces nearby), with … where it was cut. A phone row shows about 40 characters, so the text is cut in
// front only when the match starts past the 24th, and then with no more than 16 characters of lead-in, even near the end.
function whyMatched(texts, words, max = 48) {
  if (!words.length) return '';
  for (const t of texts.map(x => String(x || '')).filter(Boolean)) {
    const { n, from } = normMap(t);
    for (const w of words) for (const x of new Set([w, stem(w)])) {
      const i = n.indexOf(x); if (i < 0) continue;
      const at = from[i], end = from[i + x.length - 1] + 1;
      let s = at <= 24 ? 0 : at - Math.min(16, Math.max(0, (max - (end - at)) >> 1)), e = Math.min(t.length, Math.max(s + max, end));
      const sp = t.indexOf(' ', s); if (s > 0 && sp >= 0 && sp < at && sp - s < 12) s = sp + 1;
      const ep = t.lastIndexOf(' ', e); if (e < t.length && ep >= end && e - ep < 12) e = ep;
      return `${s > 0 ? '…' : ''}${t.slice(s, e).trim()}${e < t.length ? '…' : ''}`;
    }
  }
  return '';
}
// the snippet as its own line under the sub line, which a long path or "asset · interval · next date" fills on a phone
const whyLine = (why, words) => why ? `<span class="why">${hl(why, words)}</span>` : '';
// where a thing is, as a path: floor (when there are several) › room › the things it sits inside
function placeOf(a) {
  const chain = []; let p = a.parent ? store.assets[a.parent] : null;
  for (let i = 0; p && i < 12; i++) { chain.unshift(p.name); p = p.parent ? store.assets[p.parent] : null; }
  const carrier = goneWith(a) ? null : hostOf(a) || (a.map ? a : null); const r = carrier ? assetRoom(carrier) : null; // sold: in no room any more
  const floor = carrier && carrier.map && mapData().floors.length > 1 ? floorName(carrier.map.floor) : '';
  return { room: r, key: r ? `${r.floor}|${roomKey(r)}` : '', path: [floor, r ? r.name : (carrier && carrier.map ? 'Pinned on the map' : ''), ...chain].filter(Boolean) };
}
function finderRooms() {
  const seen = new Map();
  for (const r of mapData().rooms) { const k = `${r.floor}|${roomKey(r)}`; if (!seen.has(k)) seen.set(k, { key: k, floor: r.floor, name: r.name, n: 0 }); }
  for (const a of list('assets')) { const k = placeOf(a).key; if (seen.has(k)) seen.get(k).n++; }
  return [...seen.values()].sort((x, y) => y.n - x.n || x.name.localeCompare(y.name));
}
// Command palette: the finder runs things as well as finding them. With the box empty, Actions (new work, each car's odometer) and
// Go to (each section but the one open) head the list. Typed words find them as other rows are found: the name weighs 9, under a
// thing's own name (10) and over a to-do's or a page's title (8), so "log" or "odo" leads with the action while an asset called
// "Log splitter" stays on top; the sub line counts a little and is lit like any match; also: synonyms, found but not shown.
// Each runs what its button runs (openEditor, openPicker, goOdo, the section's link).
const GO_SUB = { home: ['What is due and what was done lately', 'dashboard start'], map: ['The house, room by room', 'floor plan'], schedule: ['Recurring upkeep, by when it is due', 'due overdue'], todos: ['Open work, big or small', 'todos todo'], log: ['Everything done, by year', 'maintenance history'], assets: ['Every thing in the house and the cars', 'things equipment'], projects: ['Where each lives and how it was built', ''], pages: ['The wiki', 'notes'], games: ['The games you own, kept apart from the house', 'video games game shelf'], help: ['How it works, and connecting an AI agent', 'guide how to connect ai agent claude chatgpt mcp connector'], settings: ['Theme, account, import and export', 'preferences dark light sign out backup'], costs: ['Spend by year, area and asset', 'cost money spent spending'] };
function finderActions(words) {
  const acts = [
    { label: 'Log work', sub: SCHEMA.log.blurb, also: 'add new entry record', glyph: '✓', keys: ['N', 'L'], run: () => openEditor('log') },
    { label: 'New to-do', sub: SCHEMA.todos.blurb, also: 'add todo', glyph: '☐', keys: ['N', 'T'], run: () => openEditor('todos') },
    { label: 'New scheduled task', sub: SCHEMA.schedule.blurb, also: 'add schedule reminder', glyph: '↻', keys: ['N', 'S'], run: () => openEditor('schedule') },
    { label: 'New…', sub: 'An asset, a project, a page or anything else', also: 'add create', glyph: '+', keys: ['N'], run: openPicker },
    ...(matchMedia('(max-width: 760px), (hover: none)').matches ? [] : [{ label: 'Keyboard shortcuts', sub: 'Every key Home Base answers to', also: 'keys hotkeys help', glyph: '?', keys: ['?'], run: openKeys }]), // not on a phone, where Settings hides its card too
    ...list('assets').filter(isCar).sort(by('name')).map(a => { const o = odometerOf(a.id); return { label: 'Update odometer', of: a.name, sub: o ? `${miles(o.miles)} mi, read ${fmtDate(o.on)}` : 'No reading yet', also: 'mileage miles reading', glyph: assetIcon(a), run: () => goOdo(a.id) }; })];
  // Go to: the sidebar's sections, each with its G-then-letter key, and Costs (no sidebar link, no key: the Log's header leads to it)
  const r = state.route, gos = [...NAV, ['costs', 'Costs', '']].filter(([v]) => !(v === r.view && !r.id)).map(([v, label, k]) => ({ label, sub: (GO_SUB[v] || [])[0], also: (GO_SUB[v] || [])[1] || '', nav: true, glyph: navIco(v), keys: goKey(v, k) ? ['G', goKey(v, k)] : null, run: () => { location.hash = v === 'home' ? '#/' : `#/${v}`; } }));
  const score = x => { // each word at the start of a word (or a typo of the name): "odo" inside "todo" is no reason to offer New to-do
    if (!words.length) return { s: 1, fz: false }; const f = [[fnorm(x.label), 9, true], [fnorm(x.of ? `for ${x.of}` : ''), 4], [fnorm(x.sub), 2], [fnorm(x.also), 1],
      [x.nav && words.includes('go') ? 'go to' : '', 6]], m = scoreFields(f, words); // "go (to)" finds the Go to rows; "to" alone is in too many words for that
    return m.s && words.every(w => f.some(([t]) => wordScore(t, w, false) >= 2) || fuzzySpan(f[0][0], w)) ? m : { s: 0, fz: false }; };
  const keys = ks => `<span class="fkeys" title="Shortcut: ${ks.join(', then ')}" aria-hidden="true">${ks.map(k => `<kbd>${k}</kbd>`).join('')}</span>`;
  const row = (x, go) => ({ kind: 'action', id: `${x.label} ${x.of || ''}`, go, alt: '', run: x.run, // finderGo runs it
    html: `<span class="glyph">${x.glyph}</span><span class="t"><span class="nm">${hl(x.of ? `${x.label} for ${x.of}` : x.label, words, true)}</span>${x.sub ? `<span class="sub">${hl(x.sub, words)}</span>` : ''}</span>${x.keys ? keys(x.keys) : ''}<span class="go">${go === 'run' ? 'Run' : 'Open'}</span>` });
  return [['Actions', acts, 'run'], ['Go to', gos, 'open']].map(([label, xs, go]) => {
    const hits = realFirst(xs.map(x => ({ x, ...score(x) })).filter(h => h.s)); if (words.length) hits.sort((p, q) => q.s - p.s); // ties keep the list's order
    return hits.length ? [label, hits.slice(0, words.length ? 5 : 99).map(({ x }) => row(x, go)), hits[0].s] : null;
  }).filter(Boolean);
}
function finderSearch() {
  const words = fnorm(finder.q).split(/[^a-z0-9.#/-]+/).filter(Boolean); const scope = finder.scope;
  const groups = []; const rooms = finderRooms(); // [label, rows, best score, stays on top]
  if (!scope && words.length) {
    const hits = realFirst(rooms.map(r => ({ r, ...scoreFields([[fnorm(r.name), 10, true], [fnorm(floorName(r.floor)), 2]], words) })).filter(x => x.s)).sort((x, y) => y.s - x.s).slice(0, 4);
    if (hits.length) groups.push(['Rooms', hits.map(({ r }) => ({ kind: 'room', id: r.key, go: 'zoom in on the map', html: `<span class="glyph">▦</span><span class="t"><span class="nm">${hl(r.name, words, true)}</span><span class="sub">${esc(floorName(r.floor))} · ${r.n} thing${r.n === 1 ? '' : 's'}</span></span><span class="go">Tab to look inside · Enter to zoom</span>` })), hits[0].s, true]);
  }
  let things = [];
  for (const a of list('assets')) {
    const pl = placeOf(a); if (scope && pl.key !== scope) continue;
    const m = words.length ? scoreFields([[fnorm(a.name), 10, true], [fnorm(`${a.type || ''} ${a.make || ''}`), 5], [fnorm(`${a.serial || ''} ${a.specs || ''} ${a.contact || ''}`), 3], [fnorm(pl.path.join(' ')), 3], [fnorm(a.area), 2], [fnorm(a.notes), 1]], words) : { s: 1, fz: false };
    if (!m.s) continue;
    // say why it matched when the name and the path do not show it
    const miss = words.filter(w => !wordScore(fnorm(a.name), w, true) && !wordScore(fnorm(pl.path.join(' ')), w, false));
    const extra = whyMatched([a.type, a.make, a.specs, a.serial, a.contact, plainText(a.notes), a.area, a.notes], miss); // the raw notes last: a word only in a link's address
    const st = assetStatus(a.id); const onMap = !goneWith(a) && !!(pl.room || hostOf(a) || (a.map && a.map.x != null));
    things.push({ s: m.s + (a.parent ? 0 : 0.5), raw: m.s, fz: m.fz, name: words.length ? a.name : [...pl.path, a.name].join(' › '), kind: 'asset', id: a.id, // unfiltered, a part lists right under what it is in
      go: onMap ? 'show on map' : 'open', alt: onMap ? 'open page' : '',
      html: `<span class="glyph">${assetIcon(a)}</span><span class="t"><span class="nm">${hl(a.name, words, true)}</span><span class="sub">${pl.path.length ? `<span class="path">${pl.path.map(x => hl(x, words)).join('<i>›</i>')}</span>` : `<span class="path dim">${goneWith(a) ? 'Sold' : 'Not on the map'}</span>`}</span>${whyLine(extra, words)}</span><i class="dot ${st.cls}" title="${esc(st.label)}"></i><span class="go">${onMap ? 'Show on map' : 'Open'}</span>` });
  }
  things = realFirst(things).sort((x, y) => (words.length ? y.s - x.s : 0) || String(x.name).localeCompare(String(y.name)));
  if (things.length) groups.push([scope ? `In ${(rooms.find(r => r.key === scope) || {}).name || 'this room'}` : 'Things', things.slice(0, words.length ? 12 : 80), Math.max(...things.map(t => t.raw)), !!scope]);
  if (!scope) { const acts = finderActions(words); if (words.length) groups.push(...acts); else groups.unshift(...acts); } // the command palette: with the box empty it heads the list
  if (words.length) {
    const inScope = id => !scope || !!(id && store.assets[id] && placeOf(store.assets[id]).key === scope);
    const other = (coll, label, glyph, title, sub, more) => { // more(x): the other texts it can be found by, in the order a snippet is taken from
      const hits = realFirst(list(coll).filter(x => inScope(x.asset)).map(x => ({ x, ...scoreFields([[fnorm(x[title]), 8, true], [fnorm(assetName(x.asset)), 3], [fnorm(more(x).join(' ')), 1]], words) })).filter(h => h.s)).sort((p, q) => q.s - p.s).slice(0, 5);
      const edits = ['todos', 'schedule', 'log', 'spices'].includes(coll); // these open their page; Shift+Enter edits them in place
      if (hits.length) groups.push([label, hits.map(({ x }) => {
        const miss = words.filter(w => !wordScore(fnorm(x[title]), w, true) && !wordScore(fnorm(sub(x)), w, false)); const why = whyMatched([...more(x).map(plainText), ...more(x)], miss); // raw last: a word only in a link's address
        return { kind: coll, id: x.id, go: 'open', alt: edits ? 'edit' : '', html: `<span class="glyph">${glyph}</span><span class="t"><span class="nm">${hl(x[title], words, true)}</span><span class="sub">${hl(sub(x), words)}</span>${whyLine(why, words)}</span><span class="go">Open</span>` };
      }), hits[0].s]);
    };
    other('todos', 'To-dos', '☐', 'name', x => [x.status, assetName(x.asset), x.due && `due ${fmtDate(x.due)}`].filter(Boolean).join(' · '), x => [x.notes, x.area]);
    other('schedule', 'Schedule', '↻', 'task', x => [assetName(x.asset), intervalText(x), x.nextDue && `next ${fmtDate(x.nextDue)}`].filter(Boolean).join(' · '), x => [x.notes, x.area]);
    other('log', 'Log', '✓', 'item', x => [fmtDate(x.date), assetName(x.asset), x.cost ? money(x.cost, true) : ''].filter(Boolean).join(' · '), x => [x.notes, x.area, x.doneBy]);
    if (!scope) {
      other('meds', 'Medications', '💊', 'name', x => [assetName(x.asset), x.dose, x.freq].filter(Boolean).join(' · '), x => [x.reason, x.by, x.notes]);
      other('spices', 'Spices', '🧂', 'name', x => [spiceLabel(x)[0], x.where].filter(Boolean).join(' · '), x => [x.category, x.where, x.notes]);
      other('pages', 'Pages', '¶', 'title', x => x.area || 'Page', x => [x.body]);
      other('projects', 'Projects', '◆', 'name', x => [x.status, x.summary].filter(Boolean).join(' · '), x => [x.summary, x.tags, x.body]);
    }
    // Rooms stay on top (so the first row is a room and Tab looks inside it), and so do the things of the room searched in;
    // the other groups follow by their best match, ties in the order things, actions, go to, to-dos, schedule, log, pages, projects
    groups.sort((x, y) => !!y[3] - !!x[3] || y[2] - x[2]);
  }
  return { groups, rooms, words };
}
function renderFinder() {
  const { groups, rooms, words } = finderSearch();
  finder.items = groups.flatMap(([, items]) => items); finder.sel = Math.min(finder.sel, Math.max(0, finder.items.length - 1));
  const sc = rooms.find(r => r.key === finder.scope);
  $('#finder-scope').hidden = !sc; $('#finder-scope').innerHTML = sc ? `${esc(sc.name)}<span aria-hidden="true">×</span>` : '';
  $('#finder-chips').innerHTML = rooms.filter(r => r.n).map(r => `<button type="button" data-scope="${esc(r.key)}" aria-pressed="${r.key === finder.scope}">${esc(r.name)}<span>${r.n}</span></button>`).join('');
  let i = 0;
  $('#finder-results').innerHTML = groups.length
    ? groups.map(([label, items]) => `<li class="fgroup" role="presentation"><span>${esc(label)}</span>${sc && label.startsWith('In ') ? `<button type="button" class="link" data-zoom="${esc(finder.scope)}">Zoom in on the map</button>` : ''}</li>${items.map(it => `<li role="option" id="fr-${i}" data-i="${i}" aria-selected="${i++ === finder.sel}">${it.html}</li>`).join('')}`).join('')
    : `<li class="fempty">${words.length ? `Nothing matches <b>${esc(finder.q)}</b>${sc ? ` in ${esc(sc.name)}. <button type="button" class="link" data-unscope>Search everywhere</button>` : '.'}` : sc ? `Nothing in ${esc(sc.name)} yet.` : 'Type to search, or pick a room.'}</li>`;
  $('#finder-q').setAttribute('aria-activedescendant', finder.items.length ? `fr-${finder.sel}` : '');
  $('#finder-q').placeholder = sc ? `Search ${sc.name}…` : 'Find a thing, a part number, a room…';
  const cur = $(`#fr-${finder.sel}`); if (cur) cur.scrollIntoView({ block: 'nearest' });
  finderFoot();
}
// the footer says what Enter, Shift+Enter and Tab do for the selected row
function finderFoot() {
  const it = finder.items[finder.sel];
  $('#finder-enter').hidden = !it; $('#finder-enter b').textContent = it ? it.go : '';
  $('#finder-alt').hidden = !it || !it.alt; $('#finder-alt b').textContent = it && it.alt || '';
  $('#finder-tab').hidden = !it || it.kind !== 'room';
}
function openFinder(scope) {
  const d = $('#finder'); if (!state.user) return;
  const pin = state.route.view === 'map' && document.querySelector('#map-svg [data-focus].pin'); // zoomed into a room: the search starts there
  finder.scope = scope !== undefined ? scope : pin ? `${mapState.floor}|${pin.dataset.focus}` : null;
  finder.sel = 0; renderFinder();
  if (!d.open) d.showModal();
  $('#finder-results').scrollTop = 0; // the first row is selected: scrolled while closed (renderFinder cannot), the list would hide it
  const q = $('#finder-q'); q.value = finder.q; q.focus(); q.select();
}
function goMap() { if (state.route.view === 'map') render(); else location.hash = '#/map'; }
function finderGo(it, alt = false) {
  if (!it) return; $('#finder').close(); finder.q = '';
  if (it.run) { // a command palette row (finderActions) leaves an open editor or picker: unsaved changes ask first, as its Cancel does
    const ed = $('#editor'); if (ed.open) { if (holdEditor()) return; ed.close(); } if ($('#picker').open) $('#picker').close();
    it.run(); return;
  }
  if (it.kind === 'asset') {
    const a = store.assets[it.id]; const carrier = a && !goneWith(a) && (hostOf(a) || (a.map ? a : null)); // sold: its page, not the map
    if (!alt && isStored(carrier) && assetRoom(carrier)) { Object.assign(mapState, { floor: carrier.map.floor, mode: 'view', focus: carrier.map.room, sel: null, cam: null, placing: null, tool: null }); goMap(); return; } // kept in a room's storage: the room it is in
    const there = carrier && resolvePlaced(carrier.map.floor).some(p => !p.lost && p.a.id === carrier.id);
    if (alt || !there) { location.hash = `#/assets/${it.id}`; return; }
    Object.assign(mapState, { floor: carrier.map.floor, mode: 'view', sel: it.id, focusAsset: it.id, cam: null, placing: null, tool: null, cardKey: 'card' }); goMap(); // cardKey: focus goes into the card, as from map-show
  } else if (it.kind === 'room') { const [floor, ...k] = it.id.split('|'); Object.assign(mapState, { floor, mode: 'view', focus: k.join('|'), sel: null, cam: null, placing: null, tool: null }); goMap(); }
  else if (it.kind === 'pages') { const p = store.pages[it.id]; location.hash = `#/pages/${p.slug || slugify(p.title)}`; }
  else if (it.kind === 'projects') location.hash = `#/projects/${it.id}`;
  else if (alt && store[it.kind][it.id]) openEditor(it.kind, store[it.kind][it.id]); // a to-do, task or log entry: Shift+Enter edits it in place
  else location.hash = `#/${it.kind}/${it.id}`;
}
const finderMove = d => { const n = finder.items.length; if (n) { finder.sel = (finder.sel + d + n) % n; renderFinder(); } };
const finderScope = key => { finder.scope = key; finder.q = $('#finder-q').value = ''; finder.sel = 0; renderFinder(); $('#finder-q').focus(); };
$('#finder-q').addEventListener('input', e => { finder.q = e.target.value; finder.sel = 0; renderFinder(); });
$('#finder-q').addEventListener('keydown', e => {
  const it = finder.items[finder.sel];
  if (e.key === 'ArrowDown') { e.preventDefault(); finderMove(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); finderMove(-1); }
  else if (e.key === 'Enter') { e.preventDefault(); finderGo(it, e.shiftKey || e.ctrlKey || e.metaKey); }
  else if (e.key === 'Backspace' && !e.target.value && finder.scope) { e.preventDefault(); finder.scope = null; renderFinder(); }
  else if (e.key === 'Tab' && !e.shiftKey && it && it.kind === 'room') { e.preventDefault(); finderScope(it.id); } // Tab on a room: look inside it
});
$('#finder').addEventListener('click', e => {
  if (e.target === e.currentTarget) { e.currentTarget.close(); return; } // a click on the backdrop
  const chip = e.target.closest('[data-scope]'); if (chip) { finderScope(finder.scope === chip.dataset.scope ? null : chip.dataset.scope); return; }
  if (e.target.closest('#finder-scope') || e.target.closest('[data-unscope]')) { finder.scope = null; renderFinder(); $('#finder-q').focus(); return; }
  const z = e.target.closest('[data-zoom]'); if (z) { finderGo({ kind: 'room', id: z.dataset.zoom }); return; }
  const li = e.target.closest('[data-i]'); if (li) finderGo(finder.items[Number(li.dataset.i)], e.shiftKey || e.ctrlKey || e.metaKey);
});
$('#finder-results').addEventListener('pointermove', e => {
  const li = e.target.closest('[data-i]'); if (!li || Number(li.dataset.i) === finder.sel) return;
  finder.sel = Number(li.dataset.i); $('#finder-results').querySelectorAll('[aria-selected="true"]').forEach(x => x.setAttribute('aria-selected', 'false')); li.setAttribute('aria-selected', 'true'); $('#finder-q').setAttribute('aria-activedescendant', li.id); finderFoot();
});
document.addEventListener('keydown', e => {
  const typing = typingIn(e.target);
  if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing && !$('#editor').open && !$('#picker').open)) { if (!state.user) return; e.preventDefault(); if ($('#finder').open) $('#finder-q').select(); else if (!document.querySelector('dialog[open]')) openFinder(); } // not over the editor (its unsaved-changes question) or the New picker: a pick would land under them
});
document.addEventListener('click', e => { const b = e.target.closest('[data-action="find"]'); if (b) openFinder(); });

$('#landing-signin').addEventListener('click', signIn);
$('#new-btn').addEventListener('click', newHere);
$('#fab').addEventListener('click', newHere);
syncThemeColor(); // the saved theme itself was set by index.html's inline script, before the boot wordmark painted

window.HB = { state, store, render, save, SCHEMA }; // handy in the console
render();
