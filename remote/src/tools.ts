// The MCP tools: same names, arguments and behaviour as tools/mcp.mjs, served statelessly at /mcp.
import { McpServer } from '@modelcontextprotocol/server';
import { createMcpHandler, getMcpAuthContext } from 'agents/mcp/server';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { firestore, ownerFor, type AppEnv, type Props } from './access';
import { COLLS, FIELDS, HomeBase, TITLE, checkFields } from './lib';

const INSTRUCTIONS = 'Home Base is the household logbook (house, cars, yard, projects) at https://dhumphre.github.io/HomeBase/. Assets are things maintained; the schedule holds recurring tasks with next-due dates; log entries are work done; to-dos are open work. Spices (collection spices) are the jars in the kitchen, one document each: category is one of Whole Spice, Ground Spice, Dried Herb, Seasoning Blend, Oily Seeds, Salt & Sugar, Pantry Item; stock is have, low or out; bestBy is the date printed on the jar and bought the purchase date. Expired or expiring soon is worked out by the site from those dates, not stored. Refer to assets, tasks and to-dos by name. Dates are YYYY-MM-DD. Car tasks are tracked by months and by miles (every+unit and everyMiles on the task, lastMiles = odometer when last done; odometer/odometerOn on the car) and come due at whichever is first, estimated from the car\'s driving rate. Cars often share task names, so pass the car\'s name as asset when completing a car task, and carry the odometer reading as mileage so the task\'s last-done miles and the car\'s odometer move with it; record plain readings with the odometer tool.';
const COLL = z.enum(COLLS); const AREA = z.enum(['House', 'Car', 'Yard', 'Other']); const DONE_BY = z.enum(['Me', 'Contractor', 'Dealer or shop']);
const FIELD_LIST = Object.entries(FIELDS).map(([c, f]) => `${c}: ${f.join(', ')}`).join('; ');
const E = env as unknown as AppEnv;

/** The signed-in household member's logbook; re-checks the access list (cached a minute) so a removed account is cut off. */
async function logbook(): Promise<HomeBase> {
  const props = getMcpAuthContext()?.props as Partial<Props> | undefined;
  if (!props?.email) throw new Error('Not signed in.');
  const owner = await ownerFor(E, props.email);
  if (!owner) throw new Error(`${props.email} is not on the household list.`);
  return new HomeBase(firestore(E), owner, E.HOUSEHOLD_TZ || 'UTC');
}

const text = (v: unknown) => ({ content: [{ type: 'text' as const, text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] });
function createServer() {
  const server = new McpServer({ name: 'homebase', version: '1.1.0' }, { instructions: INSTRUCTIONS });
  const tool = (name: string, description: string, shape: z.ZodRawShape, fn: (hb: HomeBase, args: any) => Promise<unknown>) =>
    server.registerTool(name, { description, inputSchema: z.object(shape) }, async (args: any) => {
      try { return text(await fn(await logbook(), args)); }
      catch (e) { return { content: [{ type: 'text' as const, text: `Error: ${(e as Error).message}` }], isError: true }; }
    });

  tool('status', 'What is overdue and due within 30 days (by date or by estimated miles, each with a label), open to-dos, each car (odometer, when it was read, miles/day, next task up), car tasks that still need an odometer reading or a last-done mileage, and tasks with no date yet.', {}, hb => hb.status());
  tool('list', 'List documents in a collection, optionally filtered by exact field values (e.g. area=Car, asset=<id>, status=open).', { collection: COLL, filters: z.record(z.string(), z.string()).optional() }, (hb, a) => hb.list(a.collection, a.filters || {}));
  tool('get', 'One document by id, exact name, or unique part of its name.', { collection: COLL, query: z.string() }, (hb, a) => hb.find(a.collection, a.query));
  tool('add', 'Create a document from the collection\'s known fields (the same as update lists); an unknown field is refused, naming the nearest known one and the valid fields, and nothing is saved. id, created and updated are filled in by the server and cannot be given. Prefer the specific tools when one fits.', { collection: COLL, data: z.record(z.string(), z.any()) }, (hb, a) => hb.create(a.collection, checkFields(a.collection, a.data)));
  tool('update', `Merge fields into a document found by id or name (e.g. set everyMiles/lastMiles on a car task by its id). Only the collection's known fields are accepted, and null clears one; an unknown field is refused, naming the nearest known one (lastDoneMiles: did you mean lastMiles?) and the valid fields, and nothing is saved. id, created and updated are kept by the server and cannot be set. Fields: ${FIELD_LIST}.`, { collection: COLL, query: z.string(), data: z.record(z.string(), z.any()) }, async (hb, a) => { checkFields(a.collection, a.data); const r = await hb.find(a.collection, a.query); await hb.merge(a.collection, r.id as string, a.data); return `Updated ${a.collection} ${r.id} (${r[TITLE[a.collection as keyof typeof TITLE]]})`; });
  tool('remove', 'Delete a document found by id or name. Confirm with the person first.', { collection: COLL, query: z.string() }, async (hb, a) => { const r = await hb.remove(a.collection, a.query); return `Deleted ${a.collection} ${r.id} (${r[TITLE[a.collection as keyof typeof TITLE]]})`; });
  tool('log_work', 'Record work that was done (a maintenance log entry), optionally against an asset. A mileage on a car\'s entry also moves the car\'s odometer forward when the reading is newer.', { item: z.string(), asset: z.string().optional(), date: z.string().optional(), cost: z.number().optional(), mileage: z.number().optional().describe('odometer reading at the time, for cars'), doneBy: DONE_BY.optional(), notes: z.string().optional(), area: AREA.optional() }, (hb, a) => hb.logWork(a));
  tool('complete_task', 'Mark a scheduled task done: logs it (tagged with the task), sets lastDone and, with mileage, lastMiles, and rolls the next-due date forward from the completion date (a miles-only task gets no date). For a car task pass the car\'s name as asset, since cars often share task names, and the odometer reading as mileage; the car\'s odometer moves forward when the reading is newer, and a reading below the last known one is recorded with a warning.', { task: z.string().describe('task name, part of it, or id'), asset: z.string().optional().describe('the asset the task belongs to; pass the car\'s name for car tasks (e.g. "Legacy" or "the truck")'), date: z.string().optional(), cost: z.number().optional(), mileage: z.number().optional().describe('odometer reading when it was done, for car tasks'), notes: z.string().optional(), doneBy: DONE_BY.optional() }, (hb, a) => hb.complete(a.task, a));
  tool('odometer', 'Record a car\'s odometer reading (miles) as of a date, today unless given. Readings drive the by-miles due estimates; a reading below the last known one is kept with a warning.', { asset: z.string().describe('the car\'s name'), miles: z.number(), date: z.string().optional() }, (hb, a) => hb.setOdometer(a.asset, a.miles, a.date));
  tool('add_todo', 'Add an open to-do, optionally tied to an asset.', { name: z.string(), asset: z.string().optional(), due: z.string().optional(), priority: z.enum(['high', 'medium', 'low']).optional(), notes: z.string().optional(), area: z.string().optional() }, (hb, a) => hb.addTodo(a));
  tool('add_asset', 'Add something to maintain (appliance, car, tool, supplies). Pass room to place it on the house map.', { name: z.string(), area: z.enum(['House', 'Car', 'Yard', 'Other']).optional(), type: z.string().optional(), make: z.string().optional(), serial: z.string().optional(), year: z.number().optional(), purchased: z.string().optional(), specs: z.string().optional(), contact: z.string().optional(), manual: z.string().optional(), notes: z.string().optional().describe('markdown'), room: z.string().optional() }, (hb, a) => hb.addAsset(a));
  tool('add_schedule', 'Add a recurring task, usually tied to an asset. every+unit is the time interval (months, weeks, years); everyMiles the mileage interval; a car task may have either or both ("every 6 months or 6,000 miles") and comes due at whichever is first. Omit every for a miles-only task. lastMiles is the odometer when it was last done, without which no by-miles estimate can be made.', { task: z.string(), asset: z.string().optional(), every: z.number().optional().describe('time interval count; defaults to 12 months when neither every nor everyMiles is given'), unit: z.enum(['months', 'weeks', 'years', 'miles']).optional().describe('months, weeks or years; "miles" is accepted and converted to everyMiles'), everyMiles: z.number().optional().describe('mileage interval, e.g. 6000'), lastMiles: z.number().optional().describe('odometer when last done'), nextDue: z.string().optional(), lastDone: z.string().optional(), season: z.string().optional(), notes: z.string().optional(), area: AREA.optional() }, (hb, a) => hb.addSchedule(a));
  tool('place_on_map', 'Put an asset in a room on the house map.', { asset: z.string(), room: z.string() }, (hb, a) => hb.place(a.asset, a.room));
  tool('map', 'Floors, rooms, doors and placed assets of the house map.', {}, hb => hb.mapSummary());
  tool('household', 'Who can open this logbook (Google accounts on the access list); add or remove an email (remove also cancels a pending invite). invite gives a Google account a separate, empty logbook of its own (for someone managing a different house), set up the first time they sign in to the site; until then its entry shows invite: true.', { add: z.string().optional(), remove: z.string().optional(), invite: z.string().optional() }, async (hb, a) => { if (a.add) await hb.share(a.add); if (a.invite) await hb.invite(a.invite); if (a.remove) await hb.unshare(a.remove); return hb.shares(); });
  return server;
}

export const mcpHandler = createMcpHandler(createServer, { route: '/mcp' });
