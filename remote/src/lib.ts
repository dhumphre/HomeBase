// The Home Base data logic, ported from tools/lib.mjs (keep the two in step) onto the Firestore REST layer.
// Every document carries id (20 hex chars), created and updated (ms epoch).
import { Firestore, type Doc } from './firestore';

export const COLLS = ['assets', 'log', 'schedule', 'todos', 'projects', 'pages', 'spices'] as const;
export type Coll = (typeof COLLS)[number];
export const TITLE: Record<Coll, string> = { assets: 'name', log: 'item', schedule: 'task', todos: 'name', projects: 'name', pages: 'title', spices: 'name' };
// Every field the site (app.js SCHEMA and its writes) and the tools read or write, per collection; id, created and updated are the server's.
// The add and update tools refuse any other key, so a misspelt field (lastDoneMiles for lastMiles) cannot land where nothing reads it.
// files: the site's attachments on assets, log entries, to-dos and projects, each { name, path, url, type, size, added }, the file
// itself an object at path in Firebase Storage (the tools leave those objects alone). Keep identical to FIELDS in tools/lib.mjs.
export const FIELDS: Record<Coll, readonly string[]> = {
  assets: ['name', 'area', 'type', 'make', 'serial', 'year', 'color', 'purchased', 'life', 'odometer', 'odometerOn', 'specs', 'contact', 'manual', 'notes', 'map', 'parent', 'files'],
  log: ['item', 'date', 'area', 'asset', 'cost', 'doneBy', 'mileage', 'notes', 'schedule', 'files'],
  schedule: ['task', 'area', 'asset', 'every', 'unit', 'everyMiles', 'lastMiles', 'nextDue', 'lastDone', 'season', 'notes'],
  todos: ['name', 'status', 'priority', 'due', 'area', 'asset', 'notes', 'doneOn', 'files'],
  projects: ['name', 'status', 'started', 'liveUrl', 'repo', 'services', 'tags', 'summary', 'body', 'files'],
  pages: ['title', 'area', 'body', 'slug'],
  spices: ['name', 'category', 'where', 'stock', 'bestBy', 'bought', 'notes'], // a jar; the site works its status out from bestBy, or bought plus the category's shelf life
};
export const SERVER_FIELDS: readonly string[] = ['id', 'created', 'updated'];
// A jar's stock, and the categories the site knows a shelf life for (app.js SPICE_CATS); the spice tool refuses anything else, which
// the site would show but never count. Keep identical to tools/lib.mjs.
export const SPICE_STOCK = ['have', 'low', 'out'] as const;
export const SPICE_CATS = ['Whole Spice', 'Ground Spice', 'Dried Herb', 'Seasoning Blend', 'Oily Seeds', 'Salt & Sugar', 'Pantry Item'] as const;
// Words that mean a field without being spelt like it, checked before the spelling match, so a log entry's 'miles' means mileage, not files.
// Keys are lower case with no separators (dueDate and due_date are both duedate). Keep identical to ALIASES in tools/lib.mjs.
const ALIASES: Partial<Record<Coll, Record<string, string>>> = {
  assets: { mileage: 'odometer', miles: 'odometer' },
  log: { miles: 'mileage', odometer: 'mileage', odo: 'mileage' },
  schedule: { mileage: 'lastMiles', miles: 'lastMiles', odometer: 'lastMiles', duedate: 'nextDue', due: 'nextDue', interval: 'every' },
  todos: { done: 'status', completed: 'status', complete: 'status' },
};
// Hints shown in place of "did you mean": keys the site keeps inside map, and aliases that need a word on what goes where. Keys as in ALIASES.
// The facing hint is the one message that differs from tools/lib.mjs, on purpose: this server has no turn tool, and its update merges into map.
const milesHint = 'lastMiles is the reading when it was last done; everyMiles is the miles between services';
const doneHint = 'a finished to-do has status "done", with the date in doneOn';
const ELSEWHERE: Partial<Record<Coll, Record<string, string>>> = {
  assets: { room: 'a room is kept inside map; place_on_map puts an asset in one', facing: 'facing is kept inside map as map.facing; update with {"map": {"facing": "n"}}, which merges into map' },
  schedule: { mileage: milesHint, miles: milesHint },
  todos: { done: doneHint, completed: doneHint, complete: doneHint },
};
/** o[k] when it is o's own (never Object.prototype's: a key named constructor is just unknown). */
const own = <T>(o: Record<string, T> | undefined, k: string): T | undefined => o && Object.hasOwn(o, k) ? o[k] : undefined;
const normKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const editDistance = (a: string, b: string): number => { let row = Array.from({ length: b.length + 1 }, (_, j) => j); for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); row = next; } return row[b.length]; };
const within = (a: string, b: string): boolean => { let i = 0; for (const ch of b) if (ch === a[i]) i++; return i === a.length; }; // a's letters appear in b, in order
const prefixLen = (a: string, b: string): number => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i; }; // how many starting letters a and b share
/** The known field a stray key most likely meant, comparing lower case without separators: an alias above; else a few edits away with the
 *  same first letter (so miles is not files); one name starting the other, or whole inside it (pageSlug -> slug); or one name's letters in
 *  order inside the other when both start alike and the shorter is half the longer or shares its first four letters (lastDoneMiles ->
 *  lastMiles, but not intervalMonths -> item). Fewest edits wins; on a tie the field sharing more starting letters with the key (dueOn ->
 *  due, not doneOn; state -> status, not started; lifeYears -> life, not year), then the longer, more specific name. null when nothing is close. */
export function nearestField(c: Coll, key: string): string | null {
  const k = normKey(key); const alias = own(ALIASES[c], k); if (alias) return alias;
  let best: string | null = null, bestD = Infinity, bestP = -1;
  for (const f of FIELDS[c]) {
    const n = normKey(f), d = editDistance(k, n), p = prefixLen(k, n), long = Math.max(k.length, n.length), short = Math.min(k.length, n.length);
    const inOrder = k[0] === n[0] && (short * 2 >= long || k.slice(0, 4) === n.slice(0, 4)) && (within(k, n) || within(n, k));
    const close = (k[0] === n[0] && d <= Math.max(1, Math.floor(long / 3))) || (short >= 4 && (k.includes(n) || n.includes(k) || inOrder)) || (short >= 3 && (k.startsWith(n) || n.startsWith(k)));
    if (close && (d < bestD || (d === bestD && (p > bestP || (p === bestP && best != null && f.length > best.length))))) { best = f; bestD = d; bestP = p; }
  }
  return best;
}
/** Refuses data with keys that are not fields of collection c (naming each, the nearest field, and the valid ones) or that the server
 *  keeps (id, created, updated). A null value is fine: it clears the field. Returns data unchanged when every key is known. */
export function checkFields(c: string, data: Doc): Doc {
  const coll = checkColl(c), known = FIELDS[coll], keys = Object.keys(data || {});
  const managed = keys.filter(k => SERVER_FIELDS.includes(k)), unknown = keys.filter(k => !known.includes(k) && !SERVER_FIELDS.includes(k));
  if (!managed.length && !unknown.length) return data;
  const why = (k: string) => { const moved = own(ELSEWHERE[coll], normKey(k)); if (moved) return ` (${moved})`; const near = nearestField(coll, k); return near ? ` (did you mean ${near}?)` : ''; };
  const parts: string[] = [];
  if (unknown.length) parts.push(`${coll} has no field${unknown.length > 1 ? 's' : ''} ${unknown.map(k => `"${k}"${why(k)}`).join(', ')}.`);
  if (managed.length) parts.push(`${managed.join(', ')} ${managed.length > 1 ? 'are' : 'is'} kept by the server and cannot be set; leave ${managed.length > 1 ? 'them' : 'it'} out of data.`);
  throw new Error(`${parts.join(' ')} Nothing was saved. Fields of ${coll}: ${known.join(', ')}.`);
}

export const uid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 20);
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** Today's date in the household's time zone (the Worker itself runs in UTC). */
export const today = (tz: string): string => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
};
export const addInterval = (s: string, n: number, unit: string): string => { const d = new Date(`${s}T12:00:00`); if (unit === 'weeks') d.setDate(d.getDate() + 7 * n); else if (unit === 'years') d.setFullYear(d.getFullYear() + n); else d.setMonth(d.getMonth() + n); return ymd(d); };
export const addDays = (s: string, n: number): string => { const d = new Date(`${s}T12:00:00`); d.setDate(d.getDate() + n); return ymd(d); };
export const daysBetween = (a: string, b: string): number => Math.round((new Date(`${b}T12:00:00`).getTime() - new Date(`${a}T12:00:00`).getTime()) / 864e5);
export const daysUntil = (s: unknown, tz: string): number | null => s ? daysBetween(today(tz), String(s)) : null;
export const slugify = (s: unknown) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 80) || 'page';
export const fmtMiles = (n: unknown) => Math.round(Number(n)).toLocaleString('en-US');
export const isCar = (a: Doc | null | undefined): boolean => !!a && a.area === 'Car' && !a.parent; // a wheel set installed in a car is a part of it, not a car (the site agrees)
const num = (v: unknown): number | null => v == null || v === '' ? null : Number(v);
// Numbers bound for Firestore: absent ('' or null) becomes null; anything that is not a finite number is refused, so NaN never gets stored.
const finite = (v: unknown, what: string): number | null => { const n = num(v); if (n != null && !Number.isFinite(n)) throw new Error(`${what} must be a number, got "${v}".`); return n; };
const positive = (v: unknown, what: string, of = 'miles'): number | null => { const n = num(v); if (n != null && !(Number.isFinite(n) && n > 0)) throw new Error(`${what} must be a number of ${of}, got "${v}".`); return n; };
const clean = (o: Doc): Doc => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const str = (v: unknown) => String(v ?? '');
/** A YYYY-MM-DD date as given, or today (now) when none is. */
const isoDate = (s: unknown, now: string): string => { if (s && !/^\d{4}-\d{2}-\d{2}$/.test(String(s))) throw new Error(`Date must be YYYY-MM-DD, not "${s}".`); return s ? String(s) : now; };

export function checkColl(c: string): Coll { if (!(COLLS as readonly string[]).includes(c)) throw new Error(`Collection must be one of ${COLLS.join(', ')}`); return c as Coll; }

// Rows matching q: the id, else the exact title(s), else case-insensitive substrings of the title.
const matches = (rows: Doc[], t: string, q: string): Doc[] => { const n = String(q).toLowerCase(); const byId = rows.find(r => r.id === q); if (byId) return [byId]; const exact = rows.filter(r => str(r[t]).toLowerCase() === n); return exact.length ? exact : rows.filter(r => str(r[t]).toLowerCase().includes(n)); };
const one = (c: Coll, q: string, m: Doc[]): Doc => { if (m.length === 1) return m[0]; if (!m.length) throw new Error(`No ${c.replace(/s$/, '')} matches "${q}".`); throw new Error(`"${q}" matches several ${c}: ${m.map(r => `${r[TITLE[c]]} (${r.id})`).join('; ')}`); };

// ---- Car math, shared with the site (app.js and tools/lib.mjs mirror these exactly). Today is passed in as now, in the household's time zone. ----
export interface Reading { miles: number; on: string }
export interface Rate { perDay: number; estimated: boolean }
export type CarReading = Reading & { perDay: number };
export interface DueInfo { days: number | null; milesLeft: number | null; estDays: number | null; eff: number | null; basis: 'date' | 'miles' | null; everyMiles: number | null; needsOdometer: boolean; needsBaseline: boolean }
const isYmd = (s: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const posMiles = (v: unknown): number | null => { const n = v == null || v === '' ? NaN : Number(v); return Number.isFinite(n) && n > 0 ? n : null; }; // a usable odometer value, else null
const everyMilesOf = (s: Doc): number | null => Number(s.everyMiles != null && s.everyMiles !== '' ? s.everyMiles : s.unit === 'miles' ? s.every : null) || null; // unit 'miles' is the legacy spelling of everyMiles
const baseline = (s: Doc): number => s.lastMiles == null || s.lastMiles === '' ? NaN : Number(s.lastMiles); // the odometer when the task was last done; NaN when unknown or junk
// An asset's stored reading, when it is a positive mileage on a real date (an undated reading cannot be placed, so it does not count).
const stored = (a: Doc | null | undefined): Reading | null => { const m = a ? posMiles(a.odometer) : null; return a && m && isYmd(a.odometerOn) ? { miles: m, on: String(a.odometerOn) } : null; };
// Every reading for an asset, oldest first (same day: lower miles first): its stored reading plus each dated log entry carrying a positive mileage. Any asset may carry readings, not only cars.
const readings = (a: Doc | null | undefined, logs: Doc[] | null | undefined): Reading[] => {
  const s = stored(a);
  const fromLog = (logs || []).filter(l => a && l.asset === a.id && isYmd(l.date)).map(l => ({ miles: posMiles(l.mileage), on: String(l.date) })).filter((r): r is Reading => r.miles != null);
  return [...(s ? [s] : []), ...fromLog].sort((p, q) => p.on < q.on ? -1 : p.on > q.on ? 1 : p.miles - q.miles);
};
/** The latest reading { miles, on } (newest date; on a tie the higher miles), or null when the asset has none. */
export function odometerOf(asset: Doc | null | undefined, logs: Doc[] | null | undefined): Reading | null { const r = readings(asset, logs); return r.length ? r[r.length - 1] : null; }
/** Miles per day from the first and last readings, when they are at least 30 days apart and the miles went up (clamped to 5..150); otherwise about 1,000 miles a month. */
export function mileRate(asset: Doc | null | undefined, logs: Doc[] | null | undefined): Rate {
  const r = readings(asset, logs);
  if (r.length > 1) { const first = r[0], last = r[r.length - 1], days = daysBetween(first.on, last.on); if (days >= 30 && last.miles > first.miles) return { perDay: Math.min(150, Math.max(5, (last.miles - first.miles) / days)), estimated: false }; }
  return { perDay: 33, estimated: true };
}
/** When a task is due, by date and/or by miles. car is { miles, on, perDay } for the task's asset, or null; now is today (YYYY-MM-DD). */
export function dueInfo(s: Doc, car: CarReading | null, now: string): DueInfo {
  const days = s.nextDue ? daysBetween(now, String(s.nextDue)) : null; const everyMiles = everyMilesOf(s);
  let milesLeft: number | null = null, estDays: number | null = null, needsOdometer = false, needsBaseline = false;
  if (everyMiles) {
    const last = baseline(s);
    if (!car) needsOdometer = true; else if (!Number.isFinite(last)) needsBaseline = true;
    else { milesLeft = Math.round(last + everyMiles - car.miles); const since = Math.max(0, daysBetween(car.on, now)); estDays = Math.round(milesLeft / car.perDay - since); if (milesLeft < 0) estDays = Math.min(estDays, -1); } // the reading is as of its date; the car has kept driving since
  }
  let eff = days, basis: DueInfo['basis'] = days != null ? 'date' : null; if (estDays != null && (eff == null || estDays < eff)) { eff = estDays; basis = 'miles'; }
  return { days, milesLeft, estDays, eff, basis, everyMiles, needsOdometer, needsBaseline };
}
/** Short label for a dueInfo: "in 1,200 mi · ~2027-01-15", "in 200 mi · about now", "300 mi over", "12d overdue", "today", "in 12d", a date, or why nothing can be said. */
export function dueText(i: DueInfo, now: string): string {
  if (i.basis === 'miles') { const left = i.milesLeft as number, est = i.estDays as number; return left < 0 ? `${fmtMiles(-left)} mi over` : `in ${fmtMiles(left)} mi${est <= 0 ? ' · about now' : est <= 60 ? ` · ~${addDays(now, est)}` : ''}`; }
  if (i.basis === 'date') { const d = i.days as number; return d < 0 ? `${-d}d overdue` : d === 0 ? 'today' : d <= 30 ? `in ${d}d` : addDays(now, d); }
  return i.needsOdometer ? 'needs an odometer reading' : i.needsBaseline ? 'set last done' : 'no date';
}

export interface Room { id?: string; name?: string; floor?: string; x: number; y: number; w: number; h: number; color?: number }
export interface Spot { floor?: string; x: number; y: number }
export function roomSpot(rooms: Room[], name: string, slot = 0): Spot | null {
  const rs = rooms.filter(r => str(r.name).toLowerCase() === String(name).toLowerCase()); if (!rs.length) return null;
  const r = rs.sort((a, b) => b.w * b.h - a.w * a.h)[0]; const snap = (v: number) => Math.round(v / 10) * 10;
  const fx = [0.5, 0.3, 0.7, 0.5, 0.3, 0.7][slot % 6], fy = [0.5, 0.35, 0.35, 0.75, 0.7, 0.7][slot % 6];
  return { floor: r.floor, x: snap(r.x + r.w * fx), y: snap(r.y + r.h * fy) };
}

/** One household's logbook: the subcollections of users/{owner}. */
export class HomeBase {
  constructor(private db: Firestore, readonly owner: string, private tz: string) {}
  private coll(c: Coll) { return `users/${this.owner}/${c}`; }
  today() { return today(this.tz); }

  async all(c: string): Promise<Doc[]> { return this.db.list(this.coll(checkColl(c))); }
  async create(c: string, data: Doc): Promise<Doc> {
    const id = uid(); const now = Date.now(); const doc: Doc = { ...clean(data), id, created: now, updated: now };
    if (c === 'pages' && !doc.slug) doc.slug = slugify(doc.title);
    await this.db.set(`${this.coll(checkColl(c))}/${id}`, doc); return doc;
  }
  async merge(c: string, id: string, data: Doc): Promise<void> { await this.db.merge(`${this.coll(checkColl(c))}/${id}`, { ...clean(data), updated: Date.now() }); }
  async remove(c: string, q: string): Promise<Doc> { const r = await this.find(c, q); await this.db.delete(`${this.coll(checkColl(c))}/${r.id}`); return r; }

  // One document by id, exact title, or a unique case-insensitive substring of the title.
  async find(c: string, q: string): Promise<Doc> { const coll = checkColl(c); return one(coll, q, matches(await this.all(coll), TITLE[coll], q)); }
  findAsset(q: unknown): Promise<Doc | null> { return q ? this.find('assets', String(q)) : Promise.resolve(null); }
  // A schedule row. Both cars share task names ("Oil and filter change"), so with assetQ only that asset's tasks are considered; without it a tie lists the owners.
  async findTask(q: string, assetQ?: unknown): Promise<Doc> {
    const [rows, assets] = await Promise.all([this.all('schedule'), this.all('assets')]); const a = assetQ ? one('assets', String(assetQ), matches(assets, 'name', String(assetQ))) : null;
    const owner = (r: Doc) => assets.find(x => x.id === r.asset)?.name;
    const m = matches(a ? rows.filter(r => r.asset === a.id) : rows, 'task', q); if (m.length === 1) return m[0];
    if (!m.length) throw new Error(`No task matches "${q}"${a ? ` for ${a.name}` : ''}.`);
    const owners = [...new Set(m.map(owner).filter(Boolean))];
    throw new Error(`"${q}" matches several: ${m.map(r => `${r.task} (${owner(r) || 'no asset'}, id ${r.id})`).join('; ')}.${a || !owners.length ? '' : ` Add asset: ${owners.join(' or ')}`}`);
  }

  async list(c: string, filters: Record<string, unknown> = {}): Promise<Doc[]> {
    let rows = await this.all(c); const t = TITLE[checkColl(c)];
    for (const [k, v] of Object.entries(filters)) if (v != null && v !== '') rows = rows.filter(r => str(r[k]).toLowerCase() === String(v).toLowerCase());
    return rows.sort((a, b) => str(a[t]).localeCompare(str(b[t])));
  }

  // Records a reading against an asset: the stored odometer moves when the reading is newer (or force). A reading below the latest known one and dated on or after it is kept but flagged; a backdated entry is not.
  private async recordReading(a: Doc, miles: number, on: string, logs: Doc[], force = false): Promise<{ previous: Reading | null; latest: Reading | null; warning: string | undefined }> {
    const prev = odometerOf(a, logs), was = stored(a); const newer = force || !was || on > was.on || (on === was.on && miles > was.miles);
    if (newer) await this.merge('assets', a.id as string, { odometer: miles, odometerOn: on });
    const latest = odometerOf(newer ? { ...a, odometer: miles, odometerOn: on } : a, [...logs, { asset: a.id, date: on, mileage: miles }]);
    return { previous: prev, latest, warning: prev && miles < prev.miles && on >= prev.on ? `${fmtMiles(miles)} mi is below the last known reading of ${fmtMiles(prev.miles)} mi on ${prev.on}.` : undefined };
  }
  // Sets an odometer outright (any asset is allowed, with a warning when it is not in area Car).
  async setOdometer(assetQ: string, miles: unknown, date?: unknown) {
    const m = positive(miles, 'miles'); if (m == null) throw new Error('miles is required: the odometer reading.'); const on = isoDate(date, this.today());
    const a = await this.find('assets', assetQ); const r = await this.recordReading(a, m, on, await this.all('log'), true);
    return clean({ asset: a.name, previous: r.previous, odometer: { miles: m, on }, warning: [!isCar(a) ? (a.parent ? `${a.name} is part of another asset, not a car of its own.` : `${a.name} is in area ${a.area || 'none'}, not Car.`) : null, r.warning].filter(Boolean).join(' ') || undefined });
  }

  async status() {
    const [sched, todos, assets, logs] = await Promise.all([this.all('schedule'), this.all('todos'), this.all('assets'), this.all('log')]);
    const now = this.today();
    const name = (id: unknown) => (assets.find(a => a.id === id) || {}).name || null;
    type Odo = { reading: CarReading | null; rate: Rate };
    const odo = new Map<unknown, Odo>(assets.map((a): [unknown, Odo] => { const o = odometerOf(a, logs), r = mileRate(a, logs); return [a.id, { reading: o ? { ...o, perDay: r.perDay } : null, rate: r }]; })); // every asset, since a task is projected from its own asset's readings
    const cars = assets.filter(isCar).map(a => ({ id: a.id, name: a.name, ...(odo.get(a.id) as Odo) }));
    const rows = sched.map(s => { const i = dueInfo(s, odo.get(s.asset)?.reading ?? null, now); return { id: s.id, task: s.task, asset: name(s.asset), assetId: s.asset || null, nextDue: s.nextDue || null, ...i, label: dueText(i, now) }; });
    type Row = (typeof rows)[number];
    const due = rows.filter(r => r.eff != null).sort((a, b) => (a.eff as number) - (b.eff as number)); const brief = (r: Row) => ({ id: r.id, task: r.task, asset: r.asset });
    return {
      overdue: due.filter(r => (r.eff as number) < 0),
      dueSoon: due.filter(r => (r.eff as number) >= 0 && (r.eff as number) <= 30),
      openTodos: todos.filter(t => t.status !== 'done').map(t => ({ id: t.id, name: t.name, status: t.status || 'open', asset: name(t.asset), due: t.due || null, priority: t.priority || null })),
      cars: cars.map(c => { const next = due.find(r => r.assetId === c.id); return { name: c.name, id: c.id, odometer: c.reading ? c.reading.miles : null, readOn: c.reading ? c.reading.on : null, staleDays: c.reading ? -daysBetween(now, c.reading.on) : null, perDay: Math.round(c.rate.perDay * 10) / 10, estimatedRate: c.rate.estimated, nextUp: next ? { task: next.task, label: next.label } : null }; }),
      needsOdometer: rows.filter(r => r.needsOdometer).map(brief),
      needsBaseline: rows.filter(r => r.needsBaseline).map(brief),
      unscheduled: rows.filter(r => r.eff == null && !r.everyMiles).map(r => { const s = sched.find(x => x.id === r.id); return { ...brief(r), every: s?.every, unit: s?.unit }; }),
    };
  }

  async logWork({ item, asset, date, area, cost, doneBy, mileage, notes }: Doc) {
    const miles = positive(mileage, 'mileage'), paid = finite(cost, 'cost'), t = isoDate(date, this.today()); const a = await this.findAsset(asset);
    const logs = a && miles != null ? await this.all('log') : null; // read before the new entry so the odometer check compares against prior readings; any asset's reading moves
    const d = await this.create('log', { item, date: t, area: area || (a ? a.area : null) || null, asset: a ? a.id : null, cost: paid, doneBy: doneBy || 'Me', mileage: miles, notes: notes || null });
    if (!logs || !a || miles == null) return d; const r = await this.recordReading(a, miles, t, logs); return clean({ ...d, odometer: r.latest, warning: r.warning });
  }

  // Mirrors the site's Done button: a log entry tagged with the schedule id; lastDone (and lastMiles when a reading is given) move to the completion; the next-due date rolls forward from it, or clears for a miles-only task so no stale date lingers.
  async complete(q: string, { asset, date, cost, mileage, notes, doneBy }: Doc = {}) {
    const miles = positive(mileage, 'mileage'), paid = finite(cost, 'cost'), t = isoDate(date, this.today()); const s = await this.findTask(q, asset);
    const a = s.asset ? (await this.all('assets')).find(x => x.id === s.asset) || null : null; const logs = a && miles != null ? await this.all('log') : null;
    await this.create('log', { item: s.task, date: t, area: s.area || null, asset: s.asset || null, doneBy: doneBy || 'Me', cost: paid, mileage: miles, notes: notes || null, schedule: s.id });
    const next: Doc = { lastDone: t, nextDue: s.every && s.unit !== 'miles' ? addInterval(t, Number(s.every), (s.unit as string) || 'months') : null }; if (miles != null) next.lastMiles = miles;
    await this.merge('schedule', s.id as string, next);
    const r = logs && a && miles != null ? await this.recordReading(a, miles, t, logs) : null; const everyMiles = everyMilesOf(s), was = baseline(s), last = miles ?? (Number.isFinite(was) ? was : null);
    const nextAtMiles = everyMiles && last != null ? last + everyMiles : null; const odo = r ? r.latest : a ? odometerOf(a, await this.all('log')) : null;
    return clean({ task: s.task, asset: a ? a.name : null, done: t, nextDue: next.nextDue, nextAtMiles, milesLeft: nextAtMiles != null && odo ? nextAtMiles - odo.miles : null, odometer: odo, warning: r ? r.warning : undefined });
  }

  async addTodo({ name, asset, due, priority, status, area, notes }: Doc) {
    const a = await this.findAsset(asset);
    return this.create('todos', { name, status: status || 'open', priority: priority || '', due: due || null, area: area || (a ? a.area : null) || null, asset: a ? a.id : null, notes: notes || null });
  }

  // A jar on the Spices tab, by name: sets the fields given on the one jar that matches (id, exact name, or a unique part of it), or
  // adds the jar when none does (added: true in the result, so a misspelt name does not pass unnoticed). replaced: a new jar came
  // home, so it is in stock, bought today unless bought is given, and the old best-by date goes unless a new one is given.
  async setSpice({ name, stock, category, where, bestBy, bought, notes, replaced }: Doc): Promise<Doc> {
    const n = str(name).trim(); if (!n) throw new Error('Name the spice.');
    if (stock != null && !(SPICE_STOCK as readonly unknown[]).includes(stock)) throw new Error(`stock must be one of ${SPICE_STOCK.join(', ')}, not "${stock}".`);
    if (category != null && !(SPICE_CATS as readonly unknown[]).includes(category)) throw new Error(`category must be one of ${SPICE_CATS.join(', ')}, not "${category}".`);
    const day = (s: unknown, what: string) => { if (s != null && !/^\d{4}-\d{2}-\d{2}$/.test(String(s))) throw new Error(`${what} must be YYYY-MM-DD, not "${s}".`); return s; };
    const set: Doc = clean({ stock, category, where, bestBy: day(bestBy, 'bestBy'), bought: day(bought, 'bought'), notes });
    if (replaced) { set.stock = stock || 'have'; set.bought = bought || this.today(); set.bestBy = bestBy || null; }
    const m = matches(await this.all('spices'), 'name', n); if (m.length > 1) one('spices', n, m); // several: says which, and stops
    if (!m.length) return { ...await this.create('spices', { name: n, category: null, where: null, stock: 'have', bestBy: null, bought: null, notes: null, ...set }), added: true };
    await this.merge('spices', m[0].id as string, set); return { ...m[0], ...set, added: false };
  }

  // every+unit is the time interval, everyMiles the mileage one; a car task may have either or both. unit 'miles' (legacy) becomes everyMiles and is never stored.
  async addSchedule({ task, asset, every, unit, everyMiles, lastMiles, nextDue, lastDone, season, area, notes }: Doc) {
    let u = unit ? String(unit) : null, n = positive(every, 'every', u === 'miles' ? 'miles' : u || 'months'), em = positive(everyMiles, 'everyMiles'); const lm = positive(lastMiles, 'lastMiles');
    if (u === 'miles') { em = em ?? n; n = null; u = null; }
    if (n == null && em == null) n = 12;
    const a = await this.findAsset(asset);
    return this.create('schedule', { task, area: area || (a ? a.area : null) || 'House', asset: a ? a.id : null, every: n, unit: u || 'months', everyMiles: em, lastMiles: lm, nextDue: nextDue || null, lastDone: lastDone || null, season: season || null, notes: notes || null });
  }

  async layout(): Promise<Doc> { return (await this.db.get(`users/${this.owner}/map/layout`)) || { floors: [{ id: 'main', name: 'Main floor' }], rooms: [], doors: [] }; }
  async addAsset({ name, area, type, make, serial, year, purchased, specs, contact, manual, notes, room }: Doc) {
    let map: Spot | null = null, placedIn: unknown = null;
    if (room) { const m = await this.layout(); const here = (await this.all('assets')).filter(a => a.map).length; map = roomSpot((m.rooms as Room[]) || [], String(room), here); placedIn = map ? room : null; }
    const doc = await this.create('assets', { name, area: area || 'House', type: type || null, make: make || null, serial: serial || null, year: num(year), purchased: purchased || null, specs: specs || null, contact: contact || null, manual: manual || null, notes: notes || '', map });
    return { ...doc, placedIn };
  }
  async place(assetQ: string, room: string) {
    const a = await this.find('assets', assetQ); const m = await this.layout();
    const taken = (await this.all('assets')).filter(x => x.map && x.id !== a.id).map(x => { const s = x.map as Spot; return `${s.x},${s.y}`; });
    let spot: Spot | null = null; for (let i = 0; i < 6 && !spot; i++) { const s = roomSpot((m.rooms as Room[]) || [], room, i); if (!s) break; if (!taken.includes(`${s.x},${s.y}`)) spot = s; }
    if (!spot) throw new Error(`No room named "${room}" on the map.`);
    await this.merge('assets', a.id as string, { map: spot }); return { asset: a.name, room, ...spot };
  }
  async mapSummary() {
    const m = await this.layout(); const assets = await this.all('assets'); const floors = (m.floors as Doc[]) || [{ id: 'main', name: 'Main floor' }];
    const rooms = (m.rooms as Room[]) || [], doors = (m.doors as Doc[]) || [];
    return {
      floors: floors.map(f => ({ ...f, rooms: rooms.filter(r => r.floor === f.id).map(r => ({ id: r.id, name: r.name, x: r.x, y: r.y, w: r.w, h: r.h, color: r.color ?? 0 })), doors: doors.filter(d => d.floor === f.id), assets: assets.filter(a => a.map && (a.map as Spot).floor === f.id).map(a => ({ id: a.id, name: a.name, x: (a.map as Spot).x, y: (a.map as Spot).y })) })),
      unplaced: assets.filter(a => !a.map).map(a => a.name),
    };
  }

  // Household access list: access/{email} -> { owner } lets that Google account open the owner's data (the rules check it).
  // An invite, access/{email} -> { invite: true, invitedBy }, gives that account a separate, empty logbook of its own:
  // it claims the invite (owner = its own uid) the first time it signs in to the site. Same logic as ../tools/lib.mjs:
  // an entry belongs to its owner once it has one (a member, or a claimed invite), and to the household that sent it while it is
  // a pending invite; no household can change another's entries. An invited household is one whose own entry still carries
  // invitedBy after the claim (share() keeps that mark); only the others hand out new logbooks.
  private async entry(e: string) {
    const d = await this.db.get(`access/${e}`);
    if (d && (d.owner || d.invitedBy || null) !== this.owner) throw new Error(`${e} is on another household's list; that household has to remove it.`);
    return d;
  }
  async share(email: string) {
    const e = String(email).trim().toLowerCase(); const d = await this.entry(e);
    const keep = d && d.owner === this.owner ? { added: d.added || Date.now(), ...(d.invitedBy ? { invitedBy: d.invitedBy } : {}) } : { added: Date.now() };
    await this.db.set(`access/${e}`, { owner: this.owner, email: e, ...keep }); return e;
  }
  async invite(email: string) {
    const e = String(email).trim().toLowerCase();
    if ((await this.db.list('access')).some(a => a.owner === this.owner && a.invitedBy)) throw new Error('Only the original household can invite someone to a logbook of their own.');
    const d = await this.entry(e); if (d && !d.owner) return e; // already invited, not signed in yet
    if (d) throw new Error(`${e} is already a member of this household; remove it first to give it a logbook of its own.`);
    await this.db.set(`access/${e}`, { invite: true, invitedBy: this.owner, email: e, added: Date.now() });
    return e;
  }
  /** Removes a member, or cancels a pending invite. */
  async unshare(email: string) { const e = String(email).trim().toLowerCase(); await this.entry(e); await this.db.delete(`access/${e}`); return e; }
  /** This household's members and its pending invites (other households' entries are theirs). */
  async shares() { return (await this.db.list('access')).filter(a => a.owner === this.owner || (!a.owner && a.invitedBy === this.owner)); }
}
