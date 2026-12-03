# Home Base remote MCP server

A Cloudflare Worker that serves the Home Base logbook over MCP (Streamable HTTP) so Claude can use it from the phone app, claude.ai and Claude Code on any machine. It is the OAuth server for those clients, signs people in with Google, and admits only Google accounts on the Firestore household list (`access/{email}`). The tools are the same as the local server in `../tools` (`status`, `list`, `get`, `add`, `update`, `remove`, `log_work`, `complete_task`, `odometer`, `add_todo`, `add_asset`, `add_schedule`, `place_on_map`, `add_room`, `remove_room`, `add_door`, `remove_door`, `dock`, `turn`, `map`, `spice`, `attach_file`, `household`); `src/lib.ts` is a port of `../tools/lib.mjs`, and `src/files.ts` of `../tools/files.mjs`, so keep each pair in step.

- Worker: `https://homebase-mcp.dhumphre.workers.dev`
- MCP endpoint: `https://homebase-mcp.dhumphre.workers.dev/mcp`
- Google callback: `https://homebase-mcp.dhumphre.workers.dev/callback`

## How it is wired

| Piece | Where |
| --- | --- |
| OAuth server for MCP clients (`/authorize`, `/token`, `/register`, discovery) | `@cloudflare/workers-oauth-provider`, state in the `OAUTH_KV` namespace |
| Consent page and Google sign-in | `src/index.ts`, `src/pages.ts` |
| Household check | `src/access.ts`: the lowercased email must have an `access/{email}` document; its `owner` field is the uid whose data is served. Re-checked on every tool call (cached a minute) and on every token refresh. |
| Firestore | `src/firestore.ts`: the REST API with an access token minted from the service-account key (RS256 JWT signed with WebCrypto). No firebase-admin. |
| Tools | `src/tools.ts` (`createMcpHandler` from `agents`, MCP SDK v2) |
| Files (`attach_file`) | `src/files.ts`: puts a file in the Storage bucket (`FIREBASE_BUCKET`) over the JSON API with the same service account, at the path the site's Add file uses, with a download token, and adds it to the record's `files`. It comes from a web address the Worker downloads, or from an upload link: `PUT /upload/<token>`, served by `src/index.ts`, signed with a key derived from `FIREBASE_SERVICE_ACCOUNT`, good for 30 minutes and one file. |

Plain vars live in `wrangler.jsonc` (`MCP_RESOURCE`, `FIREBASE_PROJECT`, `FIREBASE_BUCKET`, `HOUSEHOLD_TZ`, the time zone used for "today").

## Secrets

Set once with `npx wrangler secret put <NAME>` from this folder (it prompts for the value; nothing is stored in the repo):

| Secret | Value |
| --- | --- |
| `GOOGLE_CLIENT_ID` | OAuth client ID (Web application) from the Google Cloud console, project `trailhead-almanac`, with the callback URL above as an authorized redirect URI |
| `GOOGLE_CLIENT_SECRET` | Its client secret |
| `FIREBASE_SERVICE_ACCOUNT` | The service-account JSON, piped in: `Get-Content $HOME\.homebase\service-account.json -Raw \| npx wrangler secret put FIREBASE_SERVICE_ACCOUNT` |

## Deploy

A push to `main` that changes anything under `remote/` deploys by itself: `.github/workflows/deploy-connector.yml` installs, type-checks and runs `wrangler deploy`. It can also be run by hand from the repository's Actions tab (Deploy connector → Run workflow). It needs one repository secret, `CLOUDFLARE_API_TOKEN`: a Cloudflare API token made from the "Edit Cloudflare Workers" template (dash.cloudflare.com → My Profile → API Tokens), stored with `gh secret set CLOUDFLARE_API_TOKEN --repo dhumphre/HomeBase`, which prompts for the value. If the token expires or is revoked the workflow fails at its last step; make a new token and set the secret again.

By hand, from this machine:

```powershell
cd C:\Git\HomeBase\remote
npm install
npx wrangler login        # once per machine, in an interactive terminal
npx wrangler types        # regenerates worker-configuration.d.ts for the type check (npm run check)
npx wrangler deploy
```

`npx wrangler tail` streams live logs. The `OAUTH_KV` namespace id in `wrangler.jsonc` was created with `npx wrangler kv namespace create OAUTH_KV`.

## Connect a client

- **claude.ai / phone app**: Settings → Connectors → Add custom connector, name `Home Base`, URL `https://homebase-mcp.dhumphre.workers.dev/mcp`. Approve the consent page, sign in with a household Google account.
- **Claude Code**:

```powershell
claude mcp add --transport http homebase-remote https://homebase-mcp.dhumphre.workers.dev/mcp
```

then `/mcp` inside Claude Code to authenticate.

## Who may sign in

Anyone whose email has an `access/{email}` document. Add or remove people with the `household` tool, or locally with `node tools/hb.mjs share <email>` / `unshare <email>`. Everyone else sees "Not on the household list".

### A separate logbook for another house

Deploy `firestore.rules` before the first invite: without its invite clause the site cannot set the new logbook up, and the invitee is told to ask whoever invited them.

`household` with `invite: <email>` (or `node tools/hb.mjs invite <email>`) writes `access/{email}` as `{ invite: true, invitedBy }` with no owner. The first time that person signs in to the site, it claims the invite: the rules let it set `owner` to its own uid and drop `invite`, and nothing else, so it gets an empty logbook under its own `users/{uid}` and can never point itself at anyone else's. After that they can connect Claude with the same connector URL and `share` their own household members. Only the original household can invite, from the connector or the local tools. Each household's `household` tool lists and removes only its own entries. Inviting an address that is already invited does nothing; remove cancels a pending invite.

The local tools default to the original household (the one owner on the list that was not invited); set `HB_EMAIL=<any member's email>` to run `hb.mjs` against another household's logbook. An invite counts once claimed: an invited household's own entry keeps `invitedBy`, and only households without that mark can invite. Every household's `household` tool can change only its own entries and its own pending invites.
