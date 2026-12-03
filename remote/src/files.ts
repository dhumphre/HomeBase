// Files on a record (attach_file): a PDF manual, a receipt, a photo, put in Firebase Storage exactly where the site's own Add file puts
// it (app.js addFiles), and listed on the record as { name, path, url, type, size, added }, so the site shows it under Files.
// The file comes from a web address the server downloads, or from a one-time upload link the tool hands out (for a file on the
// computer Claude Code runs on), which the Worker serves at /upload/<token>.
import { accessToken, b64url, type Doc, type ServiceAccount } from './firestore';
import type { HomeBase } from './lib';

// Keep in step with FILE_MAX, FILE_OK and FILE_EXT in app.js (and storage.rules, tools/lib.mjs): up to 25 MB; photos, PDF, plain text
// and office documents. Not SVG, which can carry script that runs when the file is opened.
export const FILE_MAX = 25 * 1024 * 1024;
const FILE_OK = /^(image\/(jpeg|png|gif|webp|avif|bmp|heic|heif|tiff)|application\/pdf|text\/(plain|markdown|csv|rtf)|application\/(rtf|msword|vnd\.ms-(excel|powerpoint)|vnd\.openxmlformats-officedocument\.[\w.-]+|vnd\.oasis\.opendocument\.[\w.-]+))$/;
const FILE_EXT: Record<string, string> = { pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', rtf: 'application/rtf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet', odp: 'application/vnd.oasis.opendocument.presentation', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif' };
const EXT_OF: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };
/** The collections whose records carry files (FIELDS lists files for them); the site shows a Files section on each. */
export const FILE_COLLS = ['assets', 'log', 'todos', 'projects', 'meds'] as const;
export type FileColl = (typeof FILE_COLLS)[number];

export const fileExt = (n: unknown) => ((String(n || '').match(/\.([a-z0-9]{1,5})$/i) || [])[1] || '').toLowerCase();
export const fileSize = (n: number) => n >= 1048576 ? `${(n / 1048576).toFixed(n >= 10485760 ? 0 : 1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;
/** A Storage path's name, as app.js safeName: plain letters, accents dropped, extension kept. */
export const safeName = (n: unknown) => { const m = String(n || '').normalize('NFKD').replace(/\p{M}/gu, '').match(/^(.*?)(\.[a-z0-9]{1,5})?$/is)!; return (m[1].replace(/[^\w-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-|-$/g, '').slice(0, 72) || 'file') + (m[2] || '').toLowerCase(); };
let fileStamp = 0; const stamp = () => (fileStamp = Math.max(Date.now(), fileStamp + 1));
/** Where the site keeps a record's file: users/<owner>/files/<collection>/<id>/<time>-<name>. */
export const filePath = (owner: string, c: string, id: string, name: string) => `users/${owner}/files/${c}/${id}/${stamp()}-${safeName(name)}`;
const disposition = (name: string) => `inline; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;

// What the bytes are, where they say so themselves. A PDF or photo is believed only when its bytes agree, so an error page a server
// sends with a 200 (or a login page in front of the real link) is refused instead of stored as a broken "manual.pdf".
const starts = (b: Uint8Array, s: number[], at = 0) => s.every((x, i) => b[at + i] === x);
function sniff(b: Uint8Array): string | null {
  const head = new TextDecoder('latin1').decode(b.subarray(0, 1024));
  if (head.includes('%PDF-')) return 'application/pdf';
  if (starts(b, [0x89, 0x50, 0x4e, 0x47])) return 'image/png';
  if (starts(b, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts(b, [0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  if (starts(b, [0x52, 0x49, 0x46, 0x46]) && starts(b, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  return null;
}
const looksHtml = (b: Uint8Array) => /^\s*<(!doctype|html|head|body|\?xml|svg)/i.test(new TextDecoder().decode(b.subarray(0, 256)));
/** A file that cannot be attached as it is (HTTP 422 from the upload link). */
const refuse = (msg: string) => Object.assign(new Error(msg), { status: 422 });
const CHECKED = /^(application\/pdf|image\/(jpeg|png|gif|webp))$/;
/** The content type to store the file as, or an error saying why it cannot be attached. declared: what the server or uploader said. */
export function fileType(bytes: Uint8Array, name: string, declared = ''): string {
  if (!bytes.byteLength) throw refuse(`“${name}” is empty.`);
  const said = String(declared).split(';')[0].trim().toLowerCase(), seen = sniff(bytes);
  if (seen) return seen;
  if (looksHtml(bytes) || said === 'text/html') throw refuse(`“${name}” is a web page, not a file. Find the direct link to the file itself (for a PDF, one that downloads or opens the PDF).`);
  const claimed = (FILE_OK.test(said) ? said : '') || FILE_EXT[fileExt(name)] || '';
  if (!claimed) throw refuse(`“${name}” is not a photo, PDF or document the site accepts${said ? ` (it came as ${said})` : ''}.`);
  if (CHECKED.test(claimed)) throw refuse(`“${name}” is not really a ${EXT_OF[claimed].toUpperCase()}: its contents are something else.`);
  return claimed;
}
/** name with the extension its type uses, when it lacks one (a PDF served as "download?id=7" becomes "download.pdf"). */
export const withExt = (name: string, type: string) => FILE_EXT[fileExt(name)] === type || !EXT_OF[type] ? name : `${name.replace(/\.$/, '')}.${EXT_OF[type]}`;

/** A request or response body, refused once it passes FILE_MAX, without holding more than that. */
export async function readCapped(body: ReadableStream<Uint8Array> | null, length: string | null, name: string): Promise<Uint8Array> {
  const over = (n: number) => Object.assign(new Error(`“${name}” is ${(n / 1048576).toFixed(1)} MB, over the 25 MB limit.`), { status: 413 });
  if (length && Number(length) > FILE_MAX) throw over(Number(length));
  if (!body) return new Uint8Array();
  const reader = body.getReader(), parts: Uint8Array[] = []; let total = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    total += value.byteLength; if (total > FILE_MAX) { await reader.cancel().catch(() => {}); throw over(total); }
    parts.push(value);
  }
  const out = new Uint8Array(total); let at = 0; for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}

const dispName = (h: string | null) => { if (!h) return ''; const star = h.match(/filename\*\s*=\s*[^']*'[^']*'([^;]+)/i); if (star) { try { return decodeURIComponent(star[1].trim().replace(/^"|"$/g, '')); } catch {} } const m = h.match(/filename\s*=\s*"?([^";]+)"?/i); return m ? m[1].trim() : ''; };
const urlName = (u: string) => { try { return decodeURIComponent(new URL(u).pathname.split('/').pop() || ''); } catch { return ''; } };
export interface Got { bytes: Uint8Array; name: string; type: string }
/** Download a file from a public web address (the Worker cannot reach private addresses: global_fetch_strictly_public). */
export async function download(url: string, name?: string): Promise<Got> {
  let u: URL; try { u = new URL(url); } catch { throw new Error(`"${url}" is not a web address.`); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(`"${url}" is not a web address (http or https).`);
  let res: Response;
  try { res = await fetch(u.toString(), { redirect: 'follow', headers: { Accept: 'application/pdf,image/*,*/*;q=0.8', 'User-Agent': 'Mozilla/5.0 (compatible; HomeBase file fetch)' }, signal: AbortSignal.timeout(60_000) }); }
  catch (e) { throw new Error(`Could not download ${u.host}: ${(e as Error).message}`); }
  if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new Error(`${u.host} answered ${res.status} ${res.statusText} for that link.`); }
  const given = String(name || '').trim() || dispName(res.headers.get('content-disposition')) || urlName(res.url || u.toString()) || 'file';
  const bytes = await readCapped(res.body, res.headers.get('content-length'), given);
  let type: string;
  try { type = fileType(bytes, given, res.headers.get('content-type') || ''); }
  catch (e) { if (/web page/.test((e as Error).message)) throw new Error(`That link (${u.host}${u.pathname}) leads to a web page, not a file. Find the direct link to the file itself (for a PDF, one that downloads or opens the PDF).`); throw e; }
  return { bytes, name: withExt(given, type), type };
}

/** The household's Firebase Storage bucket over its JSON API, with the same service account as Firestore. */
export class Bucket {
  constructor(private sa: ServiceAccount, readonly name: string) {}
  /** Store an object at path, only if nothing is there yet (so an upload link works once), and return its download URL: the same
   *  token URL getDownloadURL gives the site, which an <a> or <img> opens with no sign-in. */
  async put(path: string, bytes: Uint8Array, type: string, fileName: string): Promise<string> {
    const token = crypto.randomUUID(), boundary = `hb${crypto.randomUUID().replace(/-/g, '')}`;
    const meta = { name: path, contentType: type, cacheControl: 'private, max-age=31536000, immutable', contentDisposition: disposition(fileName), metadata: { firebaseStorageDownloadTokens: token } };
    const body = new Blob([`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${type}\r\n\r\n`, bytes, `\r\n--${boundary}--\r\n`]);
    const res = await fetch(`https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(this.name)}/o?uploadType=multipart&ifGenerationMatch=0`, { method: 'POST', headers: { Authorization: `Bearer ${await accessToken(this.sa)}`, 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
    if (res.status === 412) throw Object.assign(new Error('That upload link has already been used.'), { status: 409 });
    if (!res.ok) { const d: any = await res.json().catch(() => ({})); throw new Error(`Storage ${res.status}: ${d?.error?.message || res.statusText}`); }
    return `https://firebasestorage.googleapis.com/v0/b/${this.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
  }
  async delete(path: string): Promise<void> { await fetch(`https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(this.name)}/o/${encodeURIComponent(path)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${await accessToken(this.sa)}` } }); }
}

/** Put the file in Storage and add it to the record's files; if the record cannot take it (deleted meanwhile), the object goes again. */
export async function attach(bucket: Bucket, hb: HomeBase, c: FileColl, rec: Doc, got: Got, path = filePath(hb.owner, c, String(rec.id), got.name)): Promise<Doc> {
  const url = await bucket.put(path, got.bytes, got.type, got.name);
  const entry: Doc = { name: got.name, path, url, type: got.type, size: got.bytes.byteLength, added: Date.now() };
  try { await hb.addFile(c, String(rec.id), entry); }
  catch (e) { await bucket.delete(path).catch(() => {}); throw e; }
  return entry;
}
export const attachedText = (c: string, rec: Doc, title: string, e: Doc) => `Attached “${e.name}” (${String(e.type) === 'application/pdf' ? 'PDF' : e.type}, ${fileSize(Number(e.size))}) to ${c} ${rec.id} (${rec[title]}). It is under Files on that page of the site.`;

// ---- Upload links: for a file on the computer Claude Code runs on, which cannot travel as a tool argument. The link carries what it
// is for, signed with a key derived from the service-account secret, so the Worker keeps no state for it. It lasts LINK_MS, and works
// once: its Storage path is fixed in the link and the upload is refused if an object is already there.
export const LINK_MS = 30 * 60_000;
export interface Link { v: 1; email: string; owner: string; c: FileColl; id: string; name: string; path: string; exp: number }
const enc = new TextEncoder();
const linkKey = async (secret: string) => crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', enc.encode(`homebase upload link v1\n${secret}`)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
const unb64 = (s: string) => { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)); const out = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i); return out; };
export async function signLink(secret: string, link: Link): Promise<string> {
  const body = b64url(JSON.stringify(link));
  return `${body}.${b64url(await crypto.subtle.sign('HMAC', await linkKey(secret), enc.encode(body)))}`;
}
/** The link's claims, or why it is not good (forged, damaged or out of date). */
export async function readLink(secret: string, token: string): Promise<Link> {
  const [body, sig, extra] = String(token).split('.');
  let ok = false; try { ok = !!body && !!sig && extra === undefined && await crypto.subtle.verify('HMAC', await linkKey(secret), unb64(sig), enc.encode(body)); } catch {}
  if (!ok) throw Object.assign(new Error('This upload link is not valid. Ask for a new one with attach_file.'), { status: 403 });
  const link = JSON.parse(new TextDecoder().decode(unb64(body))) as Link;
  if (link.v !== 1 || !(link.exp > Date.now())) throw Object.assign(new Error('This upload link has expired. Ask for a new one with attach_file.'), { status: 410 });
  return link;
}
/** Refuse a name the upload could not be checked against: the link fixes the name, so it must say what kind of file it is. */
export function linkName(name: unknown): string {
  const n = String(name || '').trim().replace(/[\\/]+/g, '_');
  if (!n) throw new Error('Give the file\'s name, with its extension (e.g. "Owner\'s Manual.pdf"), to get an upload link.');
  if (!FILE_EXT[fileExt(n)]) throw new Error(`"${n}" needs an extension the site accepts, such as .pdf, .jpg or .docx.`);
  return n;
}
