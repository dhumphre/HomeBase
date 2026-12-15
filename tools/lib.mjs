// Shared data layer for the command-line tool (hb.mjs) and the MCP server (mcp.mjs).
// Talks to Firestore with the Firebase Admin SDK and a service-account key kept OUTSIDE the repo:
//   %USERPROFILE%\.homebase\service-account.json   (or HB_SERVICE_ACCOUNT=<path>)
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

export const COLLS = ['assets', 'log', 'schedule', 'todos', 'projects', 'pages', 'spices', 'meds', 'games'];
export const TITLE = { assets: 'name', log: 'item', schedule: 'task', todos: 'name', projects: 'name', pages: 'title', spices: 'name', meds: 'name', games: 'title' };
// Every field the site (app.js SCHEMA and its writes) and the tools read or write, per collection; id, created and updated are the server's.
// The add and update tools refuse any other key, so a misspelt field (lastDoneMiles for lastMiles) cannot land where nothing reads it.
// files: the site's attachments on assets, log entries, to-dos and projects, each { name, path, url, type, size, added }, the file
// itself an object at path in Firebase Storage (attach_file adds one; no tool deletes them). Keep identical to FIELDS in remote/src/lib.ts.
export const FIELDS = {
  assets: ['name', 'area', 'type', 'make', 'serial', 'year', 'color', 'purchased', 'life', 'odometer', 'odometerOn', 'specs', 'contact', 'manual', 'notes', 'map', 'parent', 'files', 'born', 'sex', 'weight', 'coat', 'chip', 'sale', 'condition', 'asking', 'listedAt', 'soldFor', 'soldOn'], // born to chip: a pet's (area Pets); sale to soldOn: something being sold (the site's To Sell)
  log: ['item', 'date', 'area', 'asset', 'cost', 'doneBy', 'mileage', 'notes', 'schedule', 'files'],
  schedule: ['task', 'area', 'asset', 'every', 'unit', 'everyMiles', 'lastMiles', 'nextDue', 'lastDone', 'season', 'notes'],
  todos: ['name', 'status', 'priority', 'due', 'area', 'asset', 'notes', 'doneOn', 'files'],
  projects: ['name', 'status', 'started', 'liveUrl', 'repo', 'services', 'tags', 'summary', 'body', 'files'],
  pages: ['title', 'area', 'body', 'slug'],
  meds: ['name', 'asset', 'dose', 'freq', 'reason', 'started', 'until', 'refill', 'by', 'notes', 'files'], // what a pet takes; asset is the pet's id, current until its until date passes
  spices: ['name', 'category', 'where', 'stock', 'bestBy', 'bought', 'notes'], // a jar; the site works its status out from bestBy, or bought plus the category's shelf life
  games: ['title', 'released', 'status', 'platforms', 'services', 'metascore', 'userScore', 'scoresOn', 'metacritic', 'notes'], // the Game Shelf: platforms and services are lists (gameData)
};
export const SERVER_FIELDS = ['id', 'created', 'updated'];
// A jar's stock, and the categories the site knows a shelf life for (app.js SPICE_CATS); the spice tool refuses anything else, which
// the site would show but never count. Keep identical to remote/src/lib.ts.
export const SPICE_STOCK = ['have', 'low', 'out'];
export const SPICE_CATS = ['Whole Spice', 'Ground Spice', 'Dried Herb', 'Seasoning Blend', 'Oily Seeds', 'Salt & Sugar', 'Pantry Item'];
// What each tool tells the client about itself (MCP annotations), which Claude's apps use to decide when to ask before a call: read only
// looks; write adds or sets the fields the tool is for; web does so with something it may download from the internet; destroy can
// delete, overwrite or clear anything, or take someone's access away.
// Every tool needs a row: the remote server will not compile without one and the local one will not start. Keep identical to remote/src/lib.ts.
export const TOOL_KINDS = {
  read: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  write: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  web: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  destroy: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
};
export const TOOLS = {
  status: ['What is due', 'read'], list: ['List documents', 'read'], get: ['Get a document', 'read'], map: ['House map', 'read'],
  add: ['Add a document', 'write'], log_work: ['Log work done', 'write'], complete_task: ['Complete a scheduled task', 'write'], odometer: ['Record an odometer reading', 'write'],
  add_todo: ['Add a to-do', 'write'], add_asset: ['Add an asset', 'write'], add_schedule: ['Add a recurring task', 'write'], spice: ['Update or add a spice', 'write'],
  place_on_map: ['Place an asset on the map', 'write'], add_room: ['Add a room to the map', 'write'], add_door: ['Add a door to the map', 'write'], dock: ['Install one asset in another', 'write'], turn: ['Turn an asset on the map', 'write'],
  attach_file: ['Attach a file', 'web'],
  update: ['Update a document', 'destroy'], remove: ['Delete a document', 'destroy'], remove_room: ['Remove a room from the map', 'destroy'], remove_door: ['Remove a door from the map', 'destroy'], household: ['Household access', 'destroy'],
};
// Words that mean a field without being spelt like it, checked before the spelling match, so a log entry's 'miles' means mileage, not files.
// Keys are lower case with no separators (dueDate and due_date are both duedate). Keep identical to ALIASES in remote/src/lib.ts.
const ALIASES = {
  assets: { mileage: 'odometer', miles: 'odometer', forsale: 'sale', salestatus: 'sale', price: 'asking', askingprice: 'asking', listedon: 'listedAt', listed: 'listedAt', soldprice: 'soldFor', saleprice: 'soldFor', solddate: 'soldOn' },
  log: { miles: 'mileage', odometer: 'mileage', odo: 'mileage' },
  schedule: { mileage: 'lastMiles', miles: 'lastMiles', odometer: 'lastMiles', duedate: 'nextDue', due: 'nextDue', interval: 'every' },
  todos: { done: 'status', completed: 'status', complete: 'status' },
  games: { name: 'title', game: 'title', platform: 'platforms', console: 'platforms', system: 'platforms', service: 'services', store: 'services', stores: 'services', storefront: 'services', launcher: 'services', ownedon: 'services', metacriticscore: 'metascore', criticscore: 'metascore', meta: 'metascore', userrating: 'userScore', releasedate: 'released', releasedon: 'released', release: 'released', url: 'metacritic', link: 'metacritic', metacriticurl: 'metacritic', scoresdate: 'scoresOn', fetched: 'scoresOn', fetchedon: 'scoresOn' },
};
// Hints shown in place of "did you mean": keys the site keeps inside map, and aliases that need a word on what goes where. Keys as in ALIASES.
// Keep identical to ELSEWHERE in remote/src/lib.ts.
const milesHint = 'lastMiles is the reading when it was last done; everyMiles is the miles between services';
const doneHint = 'a finished to-do has status "done", with the date in doneOn';
const ELSEWHERE = {
  assets: { room: 'a room is kept inside map; place_on_map puts an asset in one', facing: 'facing is kept inside map as map.facing; use place_on_map with facing, or turn', width: 'a drawn width is kept inside map as map.w, in map units (about 11 per foot)', depth: 'a drawn depth is kept inside map as map.d, in map units (about 11 per foot)' },
  schedule: { mileage: milesHint, miles: milesHint },
  todos: { done: doneHint, completed: doneHint, complete: doneHint },
};
const own = (o, k) => o && Object.hasOwn(o, k) ? o[k] : undefined; // never Object.prototype's: a key named constructor is just unknown
const normKey = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
const editDistance = (a, b) => { let row = Array.from({ length: b.length + 1 }, (_, j) => j); for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); row = next; } return row[b.length]; };
const within = (a, b) => { let i = 0; for (const ch of b) if (ch === a[i]) i++; return i === a.length; }; // a's letters appear in b, in order
const prefixLen = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i; }; // how many starting letters a and b share
// The known field a stray key most likely meant, comparing lower case without separators: an alias above; else a few edits away with the same
// first letter (so miles is not files); one name starting the other, or whole inside it (pageSlug -> slug); or one name's letters in order inside
// the other when both start alike and the shorter is half the longer or shares its first four letters (lastDoneMiles -> lastMiles, but not
// intervalMonths -> item). Fewest edits wins; on a tie the field sharing more starting letters with the key (dueOn -> due, not doneOn;
// state -> status, not started; lifeYears -> life, not year), then the longer, more specific name. null when nothing is close.
export function nearestField(c, key) {
  const k = normKey(key); const alias = own(own(ALIASES, c), k); if (alias) return alias;
  let best = null, bestD = Infinity, bestP = -1;
  for (const f of own(FIELDS, c) || []) {
    const n = normKey(f), d = editDistance(k, n), p = prefixLen(k, n), long = Math.max(k.length, n.length), short = Math.min(k.length, n.length);
    const inOrder = k[0] === n[0] && (short * 2 >= long || k.slice(0, 4) === n.slice(0, 4)) && (within(k, n) || within(n, k));
    const close = (k[0] === n[0] && d <= Math.max(1, Math.floor(long / 3))) || (short >= 4 && (k.includes(n) || n.includes(k) || inOrder)) || (short >= 3 && (k.startsWith(n) || n.startsWith(k)));
    if (close && (d < bestD || (d === bestD && (p > bestP || (p === bestP && f.length > best.length))))) { best = f; bestD = d; bestP = p; }
  }
  return best;
}
// Refuses data with keys that are not fields of collection c (naming each, the nearest field, and the valid ones) or that the server
// keeps (id, created, updated). A null value is fine: it clears the field. Returns data unchanged when every key is known.
export function checkFields(c, data) {
  const known = FIELDS[checkColl(c)]; const keys = Object.keys(data || {});
  const managed = keys.filter(k => SERVER_FIELDS.includes(k)), unknown = keys.filter(k => !known.includes(k) && !SERVER_FIELDS.includes(k));
  if (!managed.length && !unknown.length) return data;
  const why = k => { const moved = own(own(ELSEWHERE, c), normKey(k)); if (moved) return ` (${moved})`; const near = nearestField(c, k); return near ? ` (did you mean ${near}?)` : ''; };
  const parts = [];
  if (unknown.length) parts.push(`${c} has no field${unknown.length > 1 ? 's' : ''} ${unknown.map(k => `"${k}"${why(k)}`).join(', ')}.`);
  if (managed.length) parts.push(`${managed.join(', ')} ${managed.length > 1 ? 'are' : 'is'} kept by the server and cannot be set; leave ${managed.length > 1 ? 'them' : 'it'} out of data.`);
  throw new Error(`${parts.join(' ')} Nothing was saved. Fields of ${c}: ${known.join(', ')}.`);
}
// ---- The Game Shelf (collection games): one document per game, kept apart from the household logbook. Keep identical to remote/src/lib.ts,
// and the lists and other names to app.js (GAME_PLATFORMS, GAME_SERVICES, GAME_STATUS, GAME_ALIASES), so the site and the tools agree.
// platforms and services are lists from a set that grows: a known value, or another name for one, takes the shelf's spelling; a value a
// game already uses keeps that game's spelling; anything else is kept as given and reported as new. So the shelf's filters list each once.
export const GAME_PLATFORMS = ['PC', 'PlayStation 5', 'PlayStation 4', 'Xbox Series X|S', 'Xbox One', 'Nintendo Switch 2', 'Nintendo Switch', 'Mac', 'iOS', 'Android'];
export const GAME_SERVICES = ['Steam', 'Epic Games Store', 'GOG', 'Microsoft Store', 'EA app', 'Ubisoft Connect', 'Battle.net', 'itch.io', 'PlayStation Store', 'PS5 disc', 'PS4 disc', 'Xbox Store', 'Xbox disc', 'Nintendo eShop', 'Switch cartridge'];
export const GAME_STATUS = ['Playing', 'Backlog', 'Finished', 'Dropped'];
// Keys as tagKey makes them: lower case, letters and digits only ("Physical PS5 game" is physicalps5game).
const GAME_ALIASES = {
  platforms: { windows: 'PC', ps5: 'PlayStation 5', ps5pro: 'PlayStation 5', playstation5pro: 'PlayStation 5', ps4: 'PlayStation 4', ps4pro: 'PlayStation 4', xboxseriesx: 'Xbox Series X|S', xboxseriess: 'Xbox Series X|S', xboxseries: 'Xbox Series X|S', xsx: 'Xbox Series X|S', xb1: 'Xbox One', switch: 'Nintendo Switch', switch1: 'Nintendo Switch', switch2: 'Nintendo Switch 2', macos: 'Mac', osx: 'Mac', iphone: 'iOS', ipad: 'iOS' },
  services: { epic: 'Epic Games Store', epicgames: 'Epic Games Store', egs: 'Epic Games Store', gogcom: 'GOG', msstore: 'Microsoft Store', windowsstore: 'Microsoft Store', origin: 'EA app', ea: 'EA app', eaplay: 'EA app', uplay: 'Ubisoft Connect', ubisoft: 'Ubisoft Connect', bnet: 'Battle.net', blizzard: 'Battle.net', itch: 'itch.io', psn: 'PlayStation Store', psstore: 'PlayStation Store', playstationnetwork: 'PlayStation Store', ps5physical: 'PS5 disc', physicalps5: 'PS5 disc', physicalps5game: 'PS5 disc', ps5disk: 'PS5 disc', ps5bluray: 'PS5 disc', ps4physical: 'PS4 disc', physicalps4: 'PS4 disc', physicalps4game: 'PS4 disc', ps4disk: 'PS4 disc', xboxdisk: 'Xbox disc', physicalxbox: 'Xbox disc', eshop: 'Nintendo eShop', switchcart: 'Switch cartridge', physicalswitch: 'Switch cartridge', physicalswitchgame: 'Switch cartridge' },
};
const GAME_LISTS = ['platforms', 'services'];
const RELEASED = /^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/; // 2025-03-14, or 2025-03 or 2025 when that is all that is known
const tagKey = s => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
const gameList = v => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map(x => String(x ?? '').trim()).filter(Boolean);
const blank = v => v == null || v === '';
// One list value in the shelf's spelling, or null when it is none the shelf knows yet. inUse: the values games already hold.
const gameValue = (k, v, inUse = []) => { const key = tagKey(v), known = k === 'platforms' ? GAME_PLATFORMS : GAME_SERVICES; return known.find(x => tagKey(x) === key) || own(GAME_ALIASES[k], key) || inUse.find(x => tagKey(x) === key) || null; };
/** Checks and tidies the data of a games add (isNew) or update, given the games already on the shelf. Returns the data to save, with
 *  platforms and services as lists in the shelf's spelling, and notes the values that are new to the shelf. A blank field becomes null,
 *  which clears it: a game Metacritic has not scored has no score, never a 0. Anything that does not fit is refused, naming it. */
export function gameData(data, games = [], isNew = false) {
  const out = { ...data }, added = [];
  if (isNew && blank(String(out.title ?? '').trim())) throw new Error('A game needs a title. Nothing was saved.');
  for (const k of GAME_LISTS) {
    if (out[k] === undefined) continue;
    if (out[k] !== null && !Array.isArray(out[k]) && typeof out[k] !== 'string') throw new Error(`${k} is a list of names, such as ${JSON.stringify(k === 'platforms' ? ['PC', 'PlayStation 5'] : ['Steam', 'PS5 disc'])}. Nothing was saved.`);
    const inUse = games.flatMap(g => gameList(g[k])), vals = [], seen = new Set();
    for (const v of gameList(out[k])) { const c = gameValue(k, v, inUse), val = c || v, key = tagKey(val); if (!key || seen.has(key)) continue; seen.add(key); vals.push(val); if (!c) added.push(val); }
    out[k] = vals.length ? vals : null;
  }
  if (out.metascore !== undefined) { if (blank(out.metascore)) out.metascore = null; else { const n = Number(out.metascore); if (!Number.isInteger(n) || n < 0 || n > 100) throw new Error(`metascore is Metacritic's critic score, a whole number from 0 to 100, not "${out.metascore}". Leave it out, or null, when the game has none. Nothing was saved.`); out.metascore = n; } }
  if (out.userScore !== undefined) { if (blank(out.userScore)) out.userScore = null; else { const n = Number(out.userScore); if (!Number.isFinite(n) || n < 0 || n > 10) throw new Error(`userScore is Metacritic's user score, from 0 to 10 with one decimal (8.6, not 86), not "${out.userScore}". Leave it out, or null, when the game has none or Metacritic shows tbd. Nothing was saved.`); out.userScore = Math.round(n * 10) / 10; } }
  if (out.released !== undefined) { if (blank(out.released)) out.released = null; else { const t = String(out.released).trim(); if (!RELEASED.test(t)) throw new Error(`released is the day the game came out as YYYY-MM-DD, or YYYY-MM or YYYY when that is all that is known, not "${out.released}". Nothing was saved.`); out.released = t; } }
  if (out.scoresOn !== undefined) { if (blank(out.scoresOn)) out.scoresOn = null; else if (!/^\d{4}-\d{2}-\d{2}$/.test(String(out.scoresOn))) throw new Error(`scoresOn is the day the scores were read, YYYY-MM-DD, not "${out.scoresOn}". Nothing was saved.`); }
  if (out.status !== undefined) { if (blank(out.status)) out.status = null; else { const s = GAME_STATUS.find(x => x.toLowerCase() === String(out.status).trim().toLowerCase()); if (!s) throw new Error(`status is one of ${GAME_STATUS.join(', ')}, not "${out.status}". Nothing was saved.`); out.status = s; } }
  if (out.metacritic !== undefined) { if (blank(out.metacritic)) out.metacritic = null; else if (!/^https?:\/\/\S+$/i.test(String(out.metacritic))) throw new Error(`metacritic is the address of the game's page on Metacritic, not "${out.metacritic}". Nothing was saved.`); }
  return { data: out, added: [...new Set(added)] };
}
// A filter value matches a games list field when the list holds it under any of its names; any other field must equal it (case aside).
const fieldIs = (c, r, k, v) => c === 'games' && GAME_LISTS.includes(k) ? gameList(r[k]).some(x => tagKey(gameValue(k, x) || x) === tagKey(gameValue(k, v) || v)) : String(r[k] ?? '').toLowerCase() === String(v).toLowerCase();
const newNote = added => added.length ? `New on the shelf's lists: ${added.join(', ')}. If one is a store or platform already listed under another name, use that name instead.` : undefined;
export const keyPath = process.env.HB_SERVICE_ACCOUNT || join(homedir(), '.homebase', 'service-account.json');

export const uid = () => randomUUID().replace(/-/g, '').slice(0, 20);
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const today = () => ymd(new Date());
// Months and years keep the day of the month, or take the month's last day when it is shorter (Jan 31 + 1 month = Feb 28), as the site does
export const addInterval = (s, n, unit) => { const d = new Date(`${s}T12:00:00`); if (unit === 'weeks') { d.setDate(d.getDate() + 7 * n); return ymd(d); } const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + (unit === 'years' ? 12 * n : n)); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); return ymd(d); };
export const addDays = (s, n) => { const d = new Date(`${s}T12:00:00`); d.setDate(d.getDate() + n); return ymd(d); };
export const daysBetween = (a, b) => Math.round((new Date(`${b}T12:00:00`) - new Date(`${a}T12:00:00`)) / 864e5);
export const daysUntil = s => s ? daysBetween(today(), s) : null;
export const slugify = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 80) || 'page';
export const fmtMiles = n => Math.round(Number(n)).toLocaleString('en-US');
export const isCar = a => !!a && a.area === 'Car' && !a.parent; // a wheel set installed in a car is a part of it, not a car (the site agrees)
const num = v => v == null || v === '' ? null : Number(v);
// Numbers bound for Firestore: absent ('' or null) becomes null; anything that is not a finite number is refused, so NaN never gets stored.
const finite = (v, what) => { const n = num(v); if (n != null && !Number.isFinite(n)) throw new Error(`${what} must be a number, got "${v}".`); return n; };
const positive = (v, what, of = 'miles') => { const n = num(v); if (n != null && !(Number.isFinite(n) && n > 0)) throw new Error(`${what} must be a number of ${of}, got "${v}".`); return n; };
const clean = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const isoDate = s => { if (s && !/^\d{4}-\d{2}-\d{2}$/.test(String(s))) throw new Error(`Date must be YYYY-MM-DD, not "${s}".`); return s || today(); };

let db, UID, ready;
// The data belongs to the household owner: HB_UID; or the household of HB_EMAIL (any member's address: its access entry's owner);
// or the original household, the one owner on the access list that was not invited (see invitedOwners); or the only user in the project.
export function init() { return ready || (ready = connect()); }
async function connect() {
  if (!existsSync(keyPath)) throw new Error(`No service-account key at ${keyPath}. Firebase console > Project settings > Service accounts > Generate new private key, save it there.`);
  initializeApp({ credential: cert(JSON.parse(readFileSync(keyPath, 'utf8'))) });
  db = getFirestore();
  if (process.env.HB_UID) UID = process.env.HB_UID;
  else if (process.env.HB_EMAIL) {
    const e = process.env.HB_EMAIL.trim().toLowerCase(), a = (await db.collection('access').doc(e).get()).data();
    if (a && !a.owner) throw new Error(`${e} is invited but has not signed in to the site yet, so its logbook does not exist yet.`);
    UID = a ? a.owner : (await getAuth().getUserByEmail(e)).uid;
  }
  else {
    const originals = originalOwners((await db.collection('access').get()).docs.map(d => d.data()));
    if (originals.length > 1) throw new Error(`The access list has ${originals.length} households that were not invited; set HB_EMAIL to one of their members.`);
    if (originals.length) UID = originals[0];
    else {
      const { users } = await getAuth().listUsers(10);
      if (users.length !== 1) throw new Error(`Several users and no access list; set HB_EMAIL. Users: ${users.map(u => `${u.email} ${u.uid}`).join(', ')}`);
      UID = users[0].uid;
    }
  }
  return { db, UID };
}
const coll = c => db.collection('users').doc(UID).collection(c);
const mapRef = () => db.collection('users').doc(UID).collection('map').doc('layout');
export function checkColl(c) { if (!COLLS.includes(c)) throw new Error(`Collection must be one of ${COLLS.join(', ')}`); return c; }

export async function all(c) { await init(); return (await coll(checkColl(c)).get()).docs.map(d => d.data()); }
// A game's data goes through gameData on its way in, whatever the tool; create returns its note on new list values alongside the
// document, and merge returns it, for the tools to pass on.
export async function create(c, data) { await init(); const g = c === 'games' ? gameData(data, await all('games'), true) : null; if (g) data = g.data; const id = uid(); const now = Date.now(); const doc = { ...clean(data), id, created: now, updated: now }; if (c === 'pages' && !doc.slug) doc.slug = slugify(doc.title); await coll(checkColl(c)).doc(id).set(doc); const note = g && newNote(g.added); return note ? { ...doc, note } : doc; }
export async function merge(c, id, data) { await init(); const g = c === 'games' ? gameData(data, await all('games')) : null; if (g) data = g.data; await coll(checkColl(c)).doc(id).set({ ...clean(data), updated: Date.now() }, { merge: true }); return g ? newNote(g.added) : undefined; }
/** Add one entry to a record's files (see files.mjs), keeping any the site adds at the same moment. */
export async function addFile(c, id, entry) { await init(); await coll(checkColl(c)).doc(id).update({ files: FieldValue.arrayUnion(entry), updated: Date.now() }); }
/** The household owner's uid, whose Storage folder holds its files. */
export async function owner() { await init(); return UID; }
export async function remove(c, q) { const r = q && typeof q === 'object' ? q : await find(c, q); await coll(checkColl(c)).doc(r.id).delete(); return r; } // q: id/name, or an already-found row

// Rows matching q: the id, else the exact title(s), else case-insensitive substrings of the title.
const matches = (rows, t, q) => { const n = String(q).toLowerCase(); const byId = rows.find(r => r.id === q); if (byId) return [byId]; const exact = rows.filter(r => String(r[t] || '').toLowerCase() === n); return exact.length ? exact : rows.filter(r => String(r[t] || '').toLowerCase().includes(n)); };
const one = (c, q, m) => { if (m.length === 1) return m[0]; if (!m.length) throw new Error(`No ${c.replace(/s$/, '')} matches "${q}".`); throw new Error(`"${q}" matches several ${c}: ${m.map(r => `${r[TITLE[c]]} (${r.id})`).join('; ')}`); };
// One document by id, exact title, or a unique case-insensitive substring of the title.
export async function find(c, q) { return one(c, q, matches(await all(c), TITLE[c], q)); }
export const findAsset = async q => q ? find('assets', q) : null;
// A schedule row. Both cars share task names ("Oil and filter change"), so with assetQ only that asset's tasks are considered; without it a tie lists the owners.
export async function findTask(q, assetQ) {
  const [rows, assets] = await Promise.all([all('schedule'), all('assets')]); const a = assetQ ? one('assets', assetQ, matches(assets, 'name', assetQ)) : null;
  const owner = r => (assets.find(x => x.id === r.asset) || {}).name;
  const m = matches(a ? rows.filter(r => r.asset === a.id) : rows, 'task', q); if (m.length === 1) return m[0];
  if (!m.length) throw new Error(`No task matches "${q}"${a ? ` for ${a.name}` : ''}.`);
  const owners = [...new Set(m.map(owner).filter(Boolean))];
  throw new Error(`"${q}" matches several: ${m.map(r => `${r.task} (${owner(r) || 'no asset'}, id ${r.id})`).join('; ')}.${a || !owners.length ? '' : ` Add asset: ${owners.join(' or ')}`}`);
}

export async function list(c, filters = {}) {
  let rows = await all(c);
  for (const [k, v] of Object.entries(filters)) if (v != null && v !== '') rows = rows.filter(r => fieldIs(c, r, k, v)); // a game's platforms or services: one of them
  return rows.sort((a, b) => String(a[TITLE[c]] || '').localeCompare(String(b[TITLE[c]] || '')));
}

// ---- Car math, shared with the site (app.js mirrors these exactly) ----
const isYmd = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const realYmd = s => isYmd(s) && ymd(new Date(`${s}T12:00:00`)) === s; // a real calendar day, not only its shape
const posMiles = v => { const n = v == null || v === '' ? NaN : Number(v); return Number.isFinite(n) && n > 0 ? n : null; }; // a usable odometer value, else null
const everyMilesOf = s => Number(s.everyMiles != null && s.everyMiles !== '' ? s.everyMiles : s.unit === 'miles' ? s.every : null) || null; // unit 'miles' is the legacy spelling of everyMiles
const baseline = s => s.lastMiles == null || s.lastMiles === '' ? NaN : Number(s.lastMiles); // the odometer when the task was last done; NaN when unknown or junk
// An asset's stored reading, when it is a positive mileage on a real date (an undated reading cannot be placed, so it does not count).
const stored = a => { const m = a ? posMiles(a.odometer) : null; return m && isYmd(a.odometerOn) ? { miles: m, on: a.odometerOn } : null; };
// Every reading for an asset, oldest first (same day: lower miles first): its stored reading plus each dated log entry carrying a positive mileage. Any asset may carry readings, not only cars.
const readings = (a, logs) => { const s = stored(a); return [...(s ? [s] : []), ...(logs || []).filter(l => a && l.asset === a.id && isYmd(l.date)).map(l => ({ miles: posMiles(l.mileage), on: l.date })).filter(r => r.miles)].sort((p, q) => p.on < q.on ? -1 : p.on > q.on ? 1 : p.miles - q.miles); };
// The latest reading { miles, on } (newest date; on a tie the higher miles), or null when the asset has none.
export function odometerOf(asset, logs) { const r = readings(asset, logs); return r.length ? r[r.length - 1] : null; }
// Miles per day from the first and last readings, when they are at least 30 days apart and the miles went up (clamped to 5..150); otherwise about 1,000 miles a month.
export function mileRate(asset, logs) {
  const r = readings(asset, logs);
  if (r.length > 1) { const first = r[0], last = r[r.length - 1], days = daysBetween(first.on, last.on); if (days >= 30 && last.miles > first.miles) return { perDay: Math.min(150, Math.max(5, (last.miles - first.miles) / days)), estimated: false }; }
  return { perDay: 33, estimated: true };
}
// When a task is due, by date and/or by miles. car is { miles, on, perDay } for the task's asset, or null.
export function dueInfo(s, car) {
  const days = s.nextDue ? daysUntil(s.nextDue) : null; const everyMiles = everyMilesOf(s);
  let milesLeft = null, estDays = null, needsOdometer = false, needsBaseline = false;
  if (everyMiles) {
    const last = baseline(s);
    if (!car) needsOdometer = true; else if (!Number.isFinite(last)) needsBaseline = true;
    else { milesLeft = Math.round(last + everyMiles - car.miles); const since = Math.max(0, daysBetween(car.on, today())); estDays = Math.round(milesLeft / car.perDay - since); if (milesLeft < 0) estDays = Math.min(estDays, -1); } // the reading is as of its date; the car has kept driving since
  }
  let eff = days, basis = days != null ? 'date' : null; if (estDays != null && (eff == null || estDays < eff)) { eff = estDays; basis = 'miles'; }
  return { days, milesLeft, estDays, eff, basis, everyMiles, needsOdometer, needsBaseline };
}
// Short label for a dueInfo: "in 1,200 mi · ~2027-01-15", "in 200 mi · about now", "300 mi over", "12d overdue", "today", "in 12d", a date, or why nothing can be said.
export function dueText(i) {
  if (i.basis === 'miles') return i.milesLeft < 0 ? `${fmtMiles(-i.milesLeft)} mi over` : `in ${fmtMiles(i.milesLeft)} mi${i.estDays <= 0 ? ' · about now' : i.estDays <= 60 ? ` · ~${addDays(today(), i.estDays)}` : ''}`;
  if (i.basis === 'date') return i.days < 0 ? `${-i.days}d overdue` : i.days === 0 ? 'today' : i.days <= 30 ? `in ${i.days}d` : addDays(today(), i.days);
  return i.needsOdometer ? 'needs an odometer reading' : i.needsBaseline ? 'set last done' : 'no date';
}
// Records a reading against an asset: the stored odometer moves when the reading is newer (or force). A reading below the latest known one and dated on or after it is kept but flagged; a backdated entry is not.
async function recordReading(a, miles, on, logs, force) {
  const prev = odometerOf(a, logs), was = stored(a); const newer = force || !was || on > was.on || (on === was.on && miles > was.miles);
  if (newer) await coll('assets').doc(a.id).update({ odometer: miles, odometerOn: on, updated: Date.now() });
  const latest = odometerOf(newer ? { ...a, odometer: miles, odometerOn: on } : a, [...logs, { asset: a.id, date: on, mileage: miles }]);
  return { previous: prev, latest, warning: prev && miles < prev.miles && on >= prev.on ? `${fmtMiles(miles)} mi is below the last known reading of ${fmtMiles(prev.miles)} mi on ${prev.on}.` : undefined };
}
// Sets an odometer outright (any asset is allowed, with a warning when it is not in area Car).
export async function setOdometer(assetQ, miles, date) {
  const m = positive(miles, 'miles'); if (m == null) throw new Error('miles is required: the odometer reading.'); const on = isoDate(date);
  const a = await find('assets', assetQ); const r = await recordReading(a, m, on, await all('log'), true);
  return clean({ asset: a.name, previous: r.previous, odometer: { miles: m, on }, warning: [!isCar(a) ? (a.parent ? `${a.name} is part of another asset, not a car of its own.` : `${a.name} is in area ${a.area || 'none'}, not Car.`) : null, r.warning].filter(Boolean).join(' ') || undefined });
}

// Sold, or installed in something sold: gone from the house, as the site has it: off its map, and its scheduled tasks stopped (never
// due). The map field and the task dates are kept, so a sale that falls through (sale set back) brings both back. Same in remote/src/lib.ts.
const soldWith = assets => { const byId = new Map(assets.map(a => [a.id, a])); return a => { for (let x = a, i = 0; x && i < 12; x = x.parent ? byId.get(x.parent) : null, i++) if (x.sale === 'Sold') return true; return false; }; };

export async function status() {
  const [sched, todos, assets, logs] = await Promise.all([all('schedule'), all('todos'), all('assets'), all('log')]);
  const name = id => (assets.find(a => a.id === id) || {}).name || null; const gone = soldWith(assets);
  const odo = new Map(assets.map(a => { const o = odometerOf(a, logs), r = mileRate(a, logs); return [a.id, { reading: o ? { ...o, perDay: r.perDay } : null, rate: r }]; })); // every asset, since a task is projected from its own asset's readings
  const cars = assets.filter(a => isCar(a) && !gone(a)).map(a => ({ id: a.id, name: a.name, ...odo.get(a.id) }));
  const rows = sched.filter(s => !gone(assets.find(a => a.id === s.asset))).map(s => { const i = dueInfo(s, (odo.get(s.asset) || {}).reading || null); return { id: s.id, task: s.task, asset: name(s.asset), assetId: s.asset || null, nextDue: s.nextDue || null, ...i, label: dueText(i) }; }); // a sold thing's tasks are stopped
  const due = rows.filter(r => r.eff != null).sort((a, b) => a.eff - b.eff); const brief = r => ({ id: r.id, task: r.task, asset: r.asset });
  return {
    overdue: due.filter(r => r.eff < 0),
    dueSoon: due.filter(r => r.eff >= 0 && r.eff <= 30),
    openTodos: todos.filter(t => t.status !== 'done').map(t => ({ id: t.id, name: t.name, status: t.status || 'open', asset: name(t.asset), due: t.due || null, priority: t.priority || null })),
    cars: cars.map(c => { const next = due.find(r => r.assetId === c.id); return { name: c.name, id: c.id, odometer: c.reading ? c.reading.miles : null, readOn: c.reading ? c.reading.on : null, staleDays: c.reading ? -daysUntil(c.reading.on) : null, perDay: Math.round(c.rate.perDay * 10) / 10, estimatedRate: c.rate.estimated, nextUp: next ? { task: next.task, label: next.label } : null }; }),
    needsOdometer: rows.filter(r => r.needsOdometer).map(brief),
    needsBaseline: rows.filter(r => r.needsBaseline).map(brief),
    unscheduled: rows.filter(r => r.eff == null && !r.everyMiles).map(r => { const s = sched.find(s => s.id === r.id); return { ...brief(r), every: s.every, unit: s.unit }; }),
  };
}

export async function logWork({ item, asset, date, area, cost, doneBy, mileage, notes }) {
  const miles = positive(mileage, 'mileage'), paid = finite(cost, 'cost'), t = isoDate(date); const a = await findAsset(asset);
  const logs = a && miles != null ? await all('log') : null; // read before the new entry so the odometer check compares against prior readings; any asset's reading moves
  const d = await create('log', { item, date: t, area: area || (a ? a.area : null) || null, asset: a ? a.id : null, cost: paid, doneBy: doneBy || 'Me', mileage: miles, notes: notes || null });
  if (!logs) return d; const r = await recordReading(a, miles, t, logs); return clean({ ...d, odometer: r.latest, warning: r.warning });
}

// Mirrors the site's Done button: a log entry tagged with the schedule id; lastDone (and lastMiles when a reading is given) move to the completion; the next-due date rolls forward from it, or clears for a miles-only task so no stale date lingers.
export async function complete(q, { asset, date, cost, mileage, notes, doneBy } = {}) {
  const miles = positive(mileage, 'mileage'), paid = finite(cost, 'cost'), t = isoDate(date); const s = await findTask(q, asset);
  const a = s.asset ? (await all('assets')).find(x => x.id === s.asset) : null; const logs = a && miles != null ? await all('log') : null;
  await create('log', { item: s.task, date: t, area: s.area || null, asset: s.asset || null, doneBy: doneBy || 'Me', cost: paid, mileage: miles, notes: notes || null, schedule: s.id });
  const next = { lastDone: t, nextDue: s.every && s.unit !== 'miles' ? addInterval(t, Number(s.every), s.unit || 'months') : null }; if (miles != null) next.lastMiles = miles;
  await merge('schedule', s.id, next);
  const r = logs ? await recordReading(a, miles, t, logs) : null; const everyMiles = everyMilesOf(s), was = baseline(s), last = next.lastMiles ?? (Number.isFinite(was) ? was : null);
  const nextAtMiles = everyMiles && last != null ? last + everyMiles : null; const odo = r ? r.latest : a ? odometerOf(a, await all('log')) : null;
  return clean({ task: s.task, asset: a ? a.name : null, done: t, nextDue: next.nextDue, nextAtMiles, milesLeft: nextAtMiles != null && odo ? nextAtMiles - odo.miles : null, odometer: odo, warning: r ? r.warning : undefined });
}

export async function addTodo({ name, asset, due, priority, status, area, notes }) {
  const a = await findAsset(asset);
  return create('todos', { name, status: status || 'open', priority: priority || '', due: due || null, area: area || (a ? a.area : null) || null, asset: a ? a.id : null, notes: notes || null });
}

// A jar on the Spices tab, by name: sets the fields given on the one jar that matches (id, exact name, or a unique part of it), or
// adds the jar when none does (added: true in the result, so a misspelt name does not pass unnoticed). replaced: a new jar came
// home, so it is in stock, bought today unless bought is given, and the old best-by date goes unless a new one is given.
export async function setSpice({ name, stock, category, where, bestBy, bought, notes, replaced }) {
  const n = String(name || '').trim(); if (!n) throw new Error('Name the spice.');
  if (stock != null && !SPICE_STOCK.includes(stock)) throw new Error(`stock must be one of ${SPICE_STOCK.join(', ')}, not "${stock}".`);
  if (category != null && !SPICE_CATS.includes(category)) throw new Error(`category must be one of ${SPICE_CATS.join(', ')}, not "${category}".`);
  const day = (s, what) => { if (s != null && !/^\d{4}-\d{2}-\d{2}$/.test(String(s))) throw new Error(`${what} must be YYYY-MM-DD, not "${s}".`); return s; };
  const set = clean({ stock, category, where, bestBy: day(bestBy, 'bestBy'), bought: day(bought, 'bought'), notes });
  if (replaced) { set.stock = stock || 'have'; set.bought = bought || today(); set.bestBy = bestBy || null; }
  const m = matches(await all('spices'), 'name', n); if (m.length > 1) one('spices', n, m); // several: says which, and stops
  if (!m.length) return { ...await create('spices', { name: n, category: null, where: null, stock: 'have', bestBy: null, bought: null, notes: null, ...set }), added: true };
  await merge('spices', m[0].id, set); return { ...m[0], ...set, added: false };
}

// every+unit is the time interval, everyMiles the mileage one; a car task may have either or both. unit 'miles' (legacy) becomes everyMiles and is never stored.
export async function addSchedule({ task, asset, every, unit, everyMiles, lastMiles, nextDue, lastDone, season, area, notes }) {
  let u = unit || null, n = positive(every, 'every', u === 'miles' ? 'miles' : u || 'months'), em = positive(everyMiles, 'everyMiles'); const lm = positive(lastMiles, 'lastMiles');
  if (u === 'miles') { em = em ?? n; n = null; u = null; }
  if (n == null && em == null) n = 12;
  for (const [k, v] of [['lastDone', lastDone], ['nextDue', nextDue]]) if (v && !realYmd(v)) throw new Error(`${k} must be a real date, YYYY-MM-DD, not "${v}".`);
  const a = await findAsset(asset);
  return create('schedule', { task, area: area || (a ? a.area : null) || 'House', asset: a ? a.id : null, every: n, unit: u || 'months', everyMiles: em, lastMiles: lm, nextDue: nextDue || (n && isYmd(lastDone) ? addInterval(lastDone, n, u || 'months') : null), lastDone: lastDone || null, season: season || null, notes: notes || null }); // a last-done date and an interval give the next date, as on the site
}

export async function layout() { await init(); return (await mapRef().get()).data() || { floors: [{ id: 'main', name: 'Main floor' }], rooms: [], doors: [] }; }
// Components are assigned to a room by name (map:{floor, room}); the site lays them out inside it. Hand-pinned ones carry x,y instead.
// map.w and map.d (map units, about 11 per foot; across and deep as it faces) override the size the site draws a component at.
export function roomRef(rooms, name) { const key = String(name || '').trim().toLowerCase(); const r = rooms.find(r => String(r.name || '').trim().toLowerCase() === key); return r ? { floor: r.floor, room: key } : null; }
export async function addAsset({ name, area, type, make, serial, year, purchased, specs, contact, manual, notes, room }) {
  let map = null, placedIn = null;
  if (room) { const m = await layout(); map = roomRef(m.rooms || [], room); placedIn = map ? room : null; }
  const doc = await create('assets', { name, area: area || 'House', type: type || null, make: make || null, serial: serial || null, year: finite(year, 'year'), purchased: purchased || null, specs: specs || null, contact: contact || null, manual: manual || null, notes: notes || '', map });
  return { ...doc, placedIn };
}
// facing (optional): which way a car or other long object points: n (toward the back of the map), s (toward the viewer), e, w. Outdoors a car faces n by default.
export async function place(assetQ, room, facing, stored) {
  const a = await find('assets', assetQ); const m = await layout();
  const ref = roomRef(m.rooms || [], room); if (!ref) throw new Error(`No room named "${room}" on the map. Rooms: ${[...new Set((m.rooms || []).map(r => r.name))].join(', ')}`);
  if (facing && !['n', 's', 'e', 'w'].includes(facing)) throw new Error('facing must be n, s, e or w'); if (facing || (a.map && a.map.facing)) ref.facing = facing || a.map.facing; // moving a car keeps the way it points
  for (const k of ['w', 'd']) if (a.map && a.map[k] != null) ref[k] = a.map[k]; // and a component keeps a size set on it
  if (stored ?? (a.map && a.map.stored)) ref.stored = true; // in the room's storage: listed with the room, not drawn (stored left out keeps what it was)
  await coll('assets').doc(a.id).update({ map: ref, updated: Date.now() }); return { asset: a.name, room, floor: ref.floor, facing: ref.facing || null, stored: !!ref.stored }; // update() replaces the map field; set-merge would keep old x,y
}
// A door sits on a wall of room r when it lies on one of r's edges, strictly inside that edge (the site's test; doors on no wall are pruned on save).
export const onWall = (d, r) => d.dir === 'h' ? (r.y === d.y || r.y + r.h === d.y) && d.x > r.x && d.x < r.x + r.w : (r.x === d.x || r.x + r.w === d.x) && d.y > r.y && d.y < r.y + r.h;
const hasWall = (rooms, d) => (rooms || []).some(r => r.floor === d.floor && onWall(d, r));
export async function saveLayout(patch) { await init(); const m = await layout(); const next = { ...m, ...patch, id: 'layout', updated: Date.now() }; next.doors = (next.doors || []).filter(d => hasWall(next.rooms, d)); await mapRef().set(next); return next; }
// A room piece: same-named pieces join into one room; kind 'outdoor' is paved ground with no walls (driveway, patio). Units: about 11 per foot.
export async function addRoom({ name, x, y, w, h, color, kind, floor }) {
  const m = await layout(); const f = floor || (m.floors && m.floors[0] ? m.floors[0].id : 'main'); const key = String(name).trim().toLowerCase();
  const twin = (m.rooms || []).find(r => r.floor === f && String(r.name || '').trim().toLowerCase() === key);
  const r = { id: uid(), floor: f, name: String(name).trim(), x: Number(x), y: Number(y), w: Number(w), h: Number(h), color: color != null ? Number(color) : twin ? (twin.color ?? 0) : (m.rooms || []).length % 6 };
  if (kind === 'outdoor' || (kind == null && twin && twin.kind === 'outdoor')) r.kind = 'outdoor';
  await saveLayout({ rooms: [...(m.rooms || []), r] }); return r;
}
// Removing the last piece of a room on a floor unplaces the components assigned to it (map: null) instead of losing them; doors left on no wall go too.
export async function removeRoom(q) {
  const m = await layout(); const rk = r => String(r.name || '').trim().toLowerCase(); const key = String(q).trim().toLowerCase(); const gone = (m.rooms || []).filter(r => r.id === q || rk(r) === key);
  if (!gone.length) throw new Error(`No room "${q}". Rooms: ${[...new Set((m.rooms || []).map(r => r.name))].join(', ')}`);
  const rooms = m.rooms.filter(r => !gone.includes(r)); const lost = gone.filter(g => !rooms.some(r => r.floor === g.floor && rk(r) === rk(g)));
  const orphans = lost.length ? (await all('assets')).filter(a => a.map && a.map.room && lost.some(g => g.floor === a.map.floor && rk(g) === String(a.map.room).toLowerCase())) : [];
  const saved = await saveLayout({ rooms }); for (const a of orphans) await coll('assets').doc(a.id).update({ map: null, updated: Date.now() });
  return { removed: gone, unplaced: orphans.map(a => a.name), doorsRemoved: (m.doors || []).length - (saved.doors || []).length };
}
export async function addDoor({ x, y, dir, w, floor }) {
  const m = await layout(); const d = { id: uid(), floor: floor || (m.floors && m.floors[0] ? m.floors[0].id : 'main'), x: Number(x), y: Number(y), dir: dir === 'v' ? 'v' : 'h', w: Number(w) || 36 };
  if (!hasWall(m.rooms, d)) throw new Error(`No ${d.dir === 'h' ? 'left-right' : 'up-down'} wall passes through ${d.x},${d.y} on floor ${d.floor}; a door must sit on a room's edge.`);
  await saveLayout({ doors: [...(m.doors || []), d] }); return d;
}
export async function removeDoor(id) { const m = await layout(); const d = (m.doors || []).find(d => d.id === id); if (!d) throw new Error(`No door ${id}`); await saveLayout({ doors: m.doors.filter(x => x.id !== id) }); return d; }
// Docking: a part installed in another asset (surge protector in the panel, filter in the furnace) rides with it on the map and rolls its status up.
export async function dock(assetQ, parentQ) {
  const a = await find('assets', assetQ); const p = parentQ ? await find('assets', parentQ) : null;
  if (p) { if (p.id === a.id) throw new Error('An asset cannot be installed in itself.'); let q = p; for (let i = 0; q && i < 12; i++) { if (q.parent === a.id) throw new Error(`${p.name} is already inside ${a.name}.`); q = q.parent ? (await all('assets')).find(x => x.id === q.parent) : null; } }
  await coll('assets').doc(a.id).update({ parent: p ? p.id : null, ...(p ? { map: null } : {}), updated: Date.now() });
  return { asset: a.name, in: p ? p.name : null };
}
export async function turn(assetQ, facing) {
  const a = await find('assets', assetQ); if (!a.map) throw new Error(`${a.name} is not on the map; place it first.`); if (!['n', 's', 'e', 'w'].includes(facing)) throw new Error('facing must be n, s, e or w');
  await coll('assets').doc(a.id).update({ map: { ...a.map, facing }, updated: Date.now() }); return { asset: a.name, facing };
}
export async function mapSummary() {
  const m = await layout(); const every = await all('assets'); const floors = m.floors || [{ id: 'main', name: 'Main floor' }];
  const gone = soldWith(every), assets = every.filter(a => !gone(a)); // sold things are off the site's map
  return { floors: floors.map(f => ({ ...f, rooms: (m.rooms || []).filter(r => r.floor === f.id).map(r => ({ id: r.id, name: r.name, x: r.x, y: r.y, w: r.w, h: r.h, color: r.color ?? 0 })), doors: (m.doors || []).filter(d => d.floor === f.id), assets: assets.filter(a => a.map && a.map.floor === f.id).map(a => ({ id: a.id, name: a.name, parts: assets.filter(c => c.parent === a.id).map(c => c.name), room: a.map.room || ((m.rooms || []).find(r => r.floor === f.id && a.map.x >= r.x && a.map.x <= r.x + r.w && a.map.y >= r.y && a.map.y <= r.y + r.h) || {}).name || null, pinned: a.map.x != null ? [a.map.x, a.map.y] : null, ...(a.map.stored ? { stored: true } : {}) })) })), unplaced: assets.filter(a => !a.map && !(a.parent && assets.some(p => p.id === a.parent && p.map))).map(a => a.name) };
}
export async function dump() { const out = {}; for (const c of COLLS) out[c] = await all(c); out.map = await layout(); return out; }

// Household access list: access/{email} -> { owner } lets that Google account open the owner's data (the rules check it).
// An invite, access/{email} -> { invite: true, invitedBy }, gives that account a separate, empty logbook of its own:
// it claims the invite (owner = its own uid) the first time it signs in to the site.
// Same logic as ../remote/src/lib.ts. An entry belongs to its owner once it has one (a member, or an invite that has been claimed),
// and to the household that sent it while it is a pending invite; no household can change another's entries.
// An invited household is one whose own entry still carries invitedBy after the claim; share() keeps that mark.
const accessDoc = e => db.collection('access').doc(String(e).trim().toLowerCase());
const holder = a => a ? (a.owner || a.invitedBy || null) : null;
const invitedOwners = list => new Set(list.filter(a => a.owner && a.invitedBy).map(a => a.owner));
const originalOwners = list => { const inv = invitedOwners(list); return [...new Set(list.filter(a => a.owner && !inv.has(a.owner)).map(a => a.owner))]; };
const EMAIL = /^[^\s/@]+@[^\s/@]+\.[^\s/@]+$/; // keep identical to remote/src/lib.ts; no '/', which would make a deeper document path
async function entry(e) { if (!EMAIL.test(e)) throw new Error(`"${e}" is not an email address.`); const d = await accessDoc(e).get(), a = d.exists ? d.data() : null; if (a && holder(a) !== UID) throw new Error(`${e} is on another household's list; that household has to remove it.`); return a; }
export async function share(email) { await init(); const e = String(email).trim().toLowerCase(); const a = await entry(e); const keep = a && a.owner === UID ? { added: a.added || Date.now(), ...(a.invitedBy ? { invitedBy: a.invitedBy } : {}) } : { added: Date.now() }; await accessDoc(e).set({ owner: UID, email: e, ...keep }); return e; }
// Only a household that was not itself invited hands out new logbooks.
export async function invite(email) {
  await init(); const e = String(email).trim().toLowerCase();
  if (invitedOwners((await db.collection('access').get()).docs.map(d => d.data())).has(UID)) throw new Error('Only the original household can invite someone to a logbook of their own.');
  const a = await entry(e); if (a && !a.owner) return e; // already invited, not signed in yet
  if (a) throw new Error(`${e} is already a member of this household; remove it first to give it a logbook of its own.`);
  await accessDoc(e).set({ invite: true, invitedBy: UID, email: e, added: Date.now() }); return e;
}
// Removes a member, or cancels a pending invite.
export async function unshare(email) { await init(); const e = String(email).trim().toLowerCase(); await entry(e); await accessDoc(e).delete(); return e; }
// This household's members and its pending invites (other households' entries are theirs).
export async function shares() { await init(); return (await db.collection('access').get()).docs.map(d => d.data()).filter(a => a.owner === UID || (!a.owner && a.invitedBy === UID)); }
