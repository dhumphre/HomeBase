// Files on a record (attach_file, hb.mjs attach): a PDF manual, a receipt, a photo, put in Firebase Storage exactly where the site's own
// Add file puts it (app.js addFiles), and listed on the record as { name, path, url, type, size, added }, so the site shows it under
// Files. The file comes from a path on this computer or a web address. A port of remote/src/files.ts (keep the two in step); the remote
// server's upload links are not needed here, since this server can read the file itself.
import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { getStorage } from 'firebase-admin/storage';
import * as hb from './lib.mjs';

// Where files on records live (app.js firebaseConfig.storageBucket); HB_BUCKET for another project.
export const BUCKET = process.env.HB_BUCKET || 'trailhead-almanac.firebasestorage.app';
// Keep in step with FILE_MAX, FILE_OK and FILE_EXT in app.js (and storage.rules, remote/src/files.ts): up to 25 MB; photos, PDF, plain
// text and office documents. Not SVG, which can carry script that runs when the file is opened.
export const FILE_MAX = 25 * 1024 * 1024;
const FILE_OK = /^(image\/(jpeg|png|gif|webp|avif|bmp|heic|heif|tiff)|application\/pdf|text\/(plain|markdown|csv|rtf)|application\/(rtf|msword|vnd\.ms-(excel|powerpoint)|vnd\.openxmlformats-officedocument\.[\w.-]+|vnd\.oasis\.opendocument\.[\w.-]+))$/;
const FILE_EXT = { pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', rtf: 'application/rtf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet', odp: 'application/vnd.oasis.opendocument.presentation', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif' };
const EXT_OF = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };
/** The collections whose records carry files (FIELDS lists files for them); the site shows a Files section on each. */
export const FILE_COLLS = ['assets', 'log', 'todos', 'projects', 'meds'];

export const fileExt = n => ((String(n || '').match(/\.([a-z0-9]{1,5})$/i) || [])[1] || '').toLowerCase();
export const fileSize = n => n >= 1048576 ? `${(n / 1048576).toFixed(n >= 10485760 ? 0 : 1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;
/** A Storage path's name, as app.js safeName: plain letters, accents dropped, extension kept. */
export const safeName = n => { const m = String(n || '').normalize('NFKD').replace(/\p{M}/gu, '').match(/^(.*?)(\.[a-z0-9]{1,5})?$/is); return (m[1].replace(/[^\w-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-|-$/g, '').slice(0, 72) || 'file') + (m[2] || '').toLowerCase(); };
let fileStamp = 0; const stamp = () => (fileStamp = Math.max(Date.now(), fileStamp + 1));
/** Where the site keeps a record's file: users/<owner>/files/<collection>/<id>/<time>-<name>. */
export const filePath = (owner, c, id, name) => `users/${owner}/files/${c}/${id}/${stamp()}-${safeName(name)}`;
const disposition = name => `inline; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;

// What the bytes are, where they say so themselves. A PDF or photo is believed only when its bytes agree, so an error page a server
// sends with a 200 (or a login page in front of the real link) is refused instead of stored as a broken "manual.pdf".
const starts = (b, s, at = 0) => s.every((x, i) => b[at + i] === x);
function sniff(b) {
  const head = new TextDecoder('latin1').decode(b.subarray(0, 1024));
  if (head.includes('%PDF-')) return 'application/pdf';
  if (starts(b, [0x89, 0x50, 0x4e, 0x47])) return 'image/png';
  if (starts(b, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts(b, [0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  if (starts(b, [0x52, 0x49, 0x46, 0x46]) && starts(b, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  return null;
}
const looksHtml = b => /^\s*<(!doctype|html|head|body|\?xml|svg)/i.test(new TextDecoder().decode(b.subarray(0, 256)));
const CHECKED = /^(application\/pdf|image\/(jpeg|png|gif|webp))$/;
/** The content type to store the file as, or an error saying why it cannot be attached. declared: what the server said. */
export function fileType(bytes, name, declared = '') {
  if (!bytes.byteLength) throw new Error(`“${name}” is empty.`);
  const said = String(declared).split(';')[0].trim().toLowerCase(), seen = sniff(bytes);
  if (seen) return seen;
  if (looksHtml(bytes) || said === 'text/html') throw new Error(`“${name}” is a web page, not a file. Find the direct link to the file itself (for a PDF, one that downloads or opens the PDF).`);
  const claimed = (FILE_OK.test(said) ? said : '') || FILE_EXT[fileExt(name)] || '';
  if (!claimed) throw new Error(`“${name}” is not a photo, PDF or document the site accepts${said ? ` (it came as ${said})` : ''}.`);
  if (CHECKED.test(claimed)) throw new Error(`“${name}” is not really a ${EXT_OF[claimed].toUpperCase()}: its contents are something else.`);
  return claimed;
}
/** name with the extension its type uses, when it lacks one (a PDF served as "download?id=7" becomes "download.pdf"). */
export const withExt = (name, type) => FILE_EXT[fileExt(name)] === type || !EXT_OF[type] ? name : `${name.replace(/\.$/, '')}.${EXT_OF[type]}`;
const over = (name, n) => new Error(`“${name}” is ${(n / 1048576).toFixed(1)} MB, over the 25 MB limit.`);

const dispName = h => { if (!h) return ''; const star = h.match(/filename\*\s*=\s*[^']*'[^']*'([^;]+)/i); if (star) { try { return decodeURIComponent(star[1].trim().replace(/^"|"$/g, '')); } catch {} } const m = h.match(/filename\s*=\s*"?([^";]+)"?/i); return m ? m[1].trim() : ''; };
const urlName = u => { try { return decodeURIComponent(new URL(u).pathname.split('/').pop() || ''); } catch { return ''; } };
/** Download a file from a web address, refused once it passes FILE_MAX. */
export async function download(url, name) {
  let u; try { u = new URL(url); } catch { throw new Error(`"${url}" is not a web address.`); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(`"${url}" is not a web address (http or https).`);
  let res;
  try { res = await fetch(u, { redirect: 'follow', headers: { Accept: 'application/pdf,image/*,*/*;q=0.8', 'User-Agent': 'Mozilla/5.0 (compatible; HomeBase file fetch)' }, signal: AbortSignal.timeout(60_000) }); }
  catch (e) { throw new Error(`Could not download ${u.host}: ${e.message}`); }
  if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new Error(`${u.host} answered ${res.status} ${res.statusText} for that link.`); }
  const given = String(name || '').trim() || dispName(res.headers.get('content-disposition')) || urlName(res.url || u.toString()) || 'file';
  const len = res.headers.get('content-length'); if (len && Number(len) > FILE_MAX) { await res.body?.cancel().catch(() => {}); throw over(given, Number(len)); }
  const parts = []; let total = 0;
  for await (const chunk of res.body || []) { total += chunk.byteLength; if (total > FILE_MAX) throw over(given, total); parts.push(chunk); }
  const bytes = new Uint8Array(Buffer.concat(parts));
  let type;
  try { type = fileType(bytes, given, res.headers.get('content-type') || ''); }
  catch (e) { if (/web page/.test(e.message)) throw new Error(`That link (${u.host}${u.pathname}) leads to a web page, not a file. Find the direct link to the file itself (for a PDF, one that downloads or opens the PDF).`); throw e; }
  return { bytes, name: withExt(given, type), type };
}
/** Read a file on this computer. */
export async function local(file, name) {
  const s = await stat(file).catch(() => { throw new Error(`No file at ${file}.`); });
  const given = String(name || '').trim() || basename(file);
  if (!s.isFile()) throw new Error(`${file} is not a file.`);
  if (s.size > FILE_MAX) throw over(given, s.size);
  const bytes = new Uint8Array(await readFile(file)), type = fileType(bytes, given);
  return { bytes, name: withExt(given, type), type };
}

/** Put the file in Storage and add it to the record's files; if the record cannot take it (deleted meanwhile), the object goes again. */
export async function attach(c, rec, got) {
  const path = filePath(await hb.owner(), c, rec.id, got.name), token = randomUUID(), obj = getStorage().bucket(BUCKET).file(path);
  // The same object the site writes: its own name on download, cached a year (every upload gets a new path), and a download token,
  // which makes its URL the one getDownloadURL gives the site.
  await obj.save(Buffer.from(got.bytes), { resumable: false, contentType: got.type, preconditionOpts: { ifGenerationMatch: 0 }, metadata: { cacheControl: 'private, max-age=31536000, immutable', contentDisposition: disposition(got.name), metadata: { firebaseStorageDownloadTokens: token } } });
  const url = `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
  const entry = { name: got.name, path, url, type: got.type, size: got.bytes.byteLength, added: Date.now() };
  try { await hb.addFile(c, rec.id, entry); }
  catch (e) { await obj.delete().catch(() => {}); throw e; }
  return entry;
}
export const attachedText = (c, rec, e) => `Attached “${e.name}” (${e.type === 'application/pdf' ? 'PDF' : e.type}, ${fileSize(e.size)}) to ${c} ${rec.id} (${rec[hb.TITLE[c]]}). It is under Files on that page of the site.`;
/** attach_file and hb.mjs attach: a file (path on this computer) or url onto the record named by q in collection c. */
export async function attachFile(c = 'assets', q, { file, url, name } = {}) {
  if (!FILE_COLLS.includes(c)) throw new Error(`Files go on ${FILE_COLLS.join(', ')}, not ${c}.`);
  if (!file === !url) throw new Error('Give either file (a path on this computer) or url (a web address), not both.');
  const rec = await hb.find(c, q);
  return attachedText(c, rec, await attach(c, rec, file ? await local(file, name) : await download(url, name)));
}
