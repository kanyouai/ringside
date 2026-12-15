# Ringside

**Open-source AI phone agent you host yourself. The AI makes the calls; you watch every one from ringside and can take over live.**

A self-hosted calling app for small teams. Import contacts, call them yourself from the
browser, or let an AI voice agent call the ones who agreed to it, then review every call
with its recording, transcript and outcome.

[Try the demo](#try-the-demo) · [**Tutorial**](docs/TUTORIAL.md) · [Install](#install) · [Skills and MCP](docs/extensions.md) · [Contribute](CONTRIBUTING.md) · [MIT license](LICENSE)

Maintained by KanyouAI. The app keeps its database and downloaded recordings on your server. Live calls send data to the providers and optional tools you configure.

![Ringside overview with simulated calls](docs/screenshots/overview.png)

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/live-call.png" alt="A live AI call with its transcript"><br><sub><b>Watch live.</b> Transcript as it happens, with Take over and Hang up.</sub></td>
    <td width="50%"><img src="docs/screenshots/voice-agent.png" alt="Voice agent settings"><br><sub><b>Plain-English agent setup.</b> Business, goal, approved offer, limits.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/campaign-preview.png" alt="Campaign preview"><br><sub><b>Preview before you launch.</b> Who will be called, who is excluded and why.</sub></td>
    <td><img src="docs/screenshots/call-detail.png" alt="Call details"><br><sub><b>Every call reviewed.</b> Recording, transcript, summary, AI-inferred outcome.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/import-check.png" alt="Import check"><br><sub><b>Safe imports.</b> Every problem row shown before anything is saved.</sub></td>
    <td><img src="docs/screenshots/overview-dark.png" alt="Overview in dark mode"><br><sub><b>Light and dark</b>, desktop and phone.</sub></td>
  </tr>
</table>

New here? The **[step-by-step tutorial](docs/TUTORIAL.md)** goes from a 10-minute demo to your first real test call.

> **Status:** pre-release. The automated tests use mocked Twilio and mocked AI providers.
> Real calls depend on your provider accounts and must be checked with a test call (see
> [First test call](#first-test-call)). Read [Limitations](#limitations) before using it with real contacts.

---

## What it does

| Area | What you get |
|---|---|
| **Contacts** | Import CSV/XLSX. Columns are detected; you check every problem row before anything is saved. Duplicates are skipped. Numbers are normalised to international format, with an explicit country for numbers without a country code. |
| **Human calling** | A browser phone (Twilio Voice SDK): queue, power dialer, outcomes with keyboard shortcuts, call-backs, notes, scripts. |
| **AI agent** | Describe your business, goal, approved offer, FAQs and limits in plain fields; the instructions are built from them (no AI call needed). Raw prompt editing is under Advanced. Each call stores the exact instructions it used. |
| **Skills and MCP** | Write reusable instructions, import Markdown, approve lookups for the voice agent and grant read-only reporting access to MCP clients. |
| **Campaigns** | Pick a list, calling hours and time zone, concurrency and retries. A preview shows who will be called and who is excluded and why, before you confirm. Pause, stop, an app-wide stop, and a separate "end live calls" control. |
| **Calls** | Line status (what happened on the phone) kept separate from the business outcome, with who set it: a person, the system, or **AI-inferred**. Transcript, summary, recording, confirmed actions (texts actually sent, opt-outs), estimated cost with its basis. |
| **Safety rails** | Do-not-call list (hard block, immediate on opt-out), UK TPS screening support, server-side calling hours, AI calls only to contacts with recorded consent, eligibility rechecked right before dialling, audit log. |
| **Setup** | `npm run setup` writes `.env` with random secrets. The first account is created in the browser with a one-time code from the server log. A guided Set up page connects Twilio (with a preview of every change), saves AI keys, and runs readiness checks. |
| **Demo mode** | Synthetic contacts and simulated calls. Demo mode cannot reach a real phone. |

### Who it is for

Small businesses and agencies that make their own outbound calls and want to keep call data
on their own server. You need to be comfortable running a Docker app on a Linux server and
creating accounts with Twilio and the AI providers.

### Responsibility

This is software, not legal advice. Consent fields, calling windows and suppression lists
help you follow the rules; they do not make any calling activity lawful. Automated and AI
calls are regulated in most countries (for example consent requirements for automated
marketing calls, TPS in the UK, TCPA in the US). Importing a number never records consent.
You are responsible for how you use the app.

---

## Try the demo

Install Node.js 22 or newer. On Windows, double-click **Demo.cmd** to install missing dependencies and open the demo in your browser. On any platform, run these commands from the project folder.

```sh
git clone https://github.com/kanyouai/ringside.git
cd ringside
npm ci
npm run demo
```

Open [127.0.0.1:3000](http://127.0.0.1:3000). The default demo binds to this computer, signs you into a temporary workspace, and resets when the server stops. It skips your project’s `.env`. Use fictional data only. To reopen an older, password-protected demo in `data/demo/`, use `npm run demo -- --saved`.

1. Select **Simulate call** on Overview, then **Start simulation**. Watch the scripted transcript in Campaigns. The completed test appears in Calls.
2. Open **Skills**, choose an example, save it and select **Preview instructions**. You can also import a Markdown file.
3. In **MCP connections**, create a read-only token to try a client against the simulated statistics. External tool discovery requires the full app.

## Set up a persistent workspace on your computer

Stop the demo with Ctrl+C. From an installed checkout, run the following.

```sh
npm run setup -- --local
npm start
```

If PowerShell blocks npm scripts, use `npm.cmd` in place of `npm`.

On a fresh install, open [localhost:3000](http://localhost:3000) and enter the one-time setup code from the terminal. Use **Voice agent**, **Skills** and **MCP connections** before setting up phone service. Changes are saved to the local SQLite database. If a `.env` exists, setup preserves the existing addresses and non-placeholder secrets. Check those settings before starting.

## Skills and MCP

Admins can write and import reusable agent instructions and connect external Streamable HTTP servers. Approve individual read-only lookups for the bundled voice agent. For the other direction, clients can use `/mcp` with a separate revocable bearer token to read aggregate call metrics and campaign status. See the [setup examples and limits](docs/extensions.md).

---

## Requirements and costs

| You need | Why | Cost |
|---|---|---|
| A Linux server with Docker, a public IP, ports 80/443 open | Runs the app, the AI agent and HTTPS | Your hosting plan; 2 GB RAM is enough for the app |
| Two DNS names (or [sslip.io](https://sslip.io) names for your IP) | One for the app, one for the agent; HTTPS is required for webhooks and the browser microphone | — |
| A **Twilio** account and a phone number with voice | Places, receives and records calls; texts; number lookups | Per-minute call rates, monthly number rental, per-message and lookup fees. Some countries require an approved regulatory bundle before you can buy a number. |
| **OpenRouter**, **Deepgram**, **ElevenLabs** keys (the supported default) | Language model, speech-to-text, voice for the AI agent | Usage-based. Other providers (Cartesia, self-hosted Whisper, Piper, Kokoro) are supported. |

The app shows **estimated** costs: billed minutes × the rate you set in Settings, plus the
agent's own estimate of AI usage. Your provider invoices are the real cost. Check each
provider's current prices before you start.

Human calling needs only Twilio. AI calling needs Twilio and the AI keys.

---

## Install

### 1. Get the code and create `.env`

```bash
# Open a terminal in the downloaded or cloned project folder.
npm run setup          # needs Node.js; or: cp .env.example .env and set the two secrets yourself
```

`npm run setup` asks for your app domain and writes `.env` with two random 64-character
secrets (`SESSION_SECRET`, `AI_AGENT_SHARED_SECRET`). It never overwrites an existing `.env`;
it only fills in placeholder secrets. No provider keys are needed in `.env`: you add them in
the app.

Without Node.js on the server, copy `.env.example` to `.env` and set at least `APP_URL`,
`APP_DOMAIN`, `AGENT_DOMAIN`, `ACME_EMAIL`, `AI_AGENT_WS_URL` and the two secrets
(`openssl rand -hex 32`).

The app **refuses to start in production** if a secret is a placeholder or shorter than
32 characters, if `APP_URL` is not `https://`, or if Twilio signature checks are turned off.
The log says exactly what to fix.

### 2. Point DNS at the server

Two A records for `APP_DOMAIN` and `AGENT_DOMAIN` → your server's IP. No domain? Use
`dialer.<ip-with-dashes>.sslip.io` and `agent.<ip-with-dashes>.sslip.io`.

### 3. Start

```bash
docker compose up -d --build
docker compose logs app        # look for: [setup] … one-time setup code: XXXX-XXXX
```

Caddy obtains HTTPS certificates on the first visit (up to a minute). Open your `APP_URL`,
enter the setup code, and create the administrator account. The code works once, and only
while no account exists.

Already running Coolify/Traefik on ports 80/443? Use
`docker compose -f docker-compose.traefik.yml up -d --build` instead. It skips Caddy and joins
the `coolify` network. Set `AI_AGENT_HEALTH_URL=http://kanyou-agent:8080/health`.

### 4. Follow Set up

After signing in you land on **Set up**:

1. **Public app address**: confirms `APP_URL` is public HTTPS.
2. **Connect Twilio**: paste the Account SID and Auth Token, choose your number, and review
   a table of every change (the number's webhooks, a TwiML App and an API key for browser
   calling). Nothing in your Twilio account changes until you tick the box and apply.
3. **AI provider keys**: OpenRouter, Deepgram, ElevenLabs and a voice ID, each with a Test button.
   Keys are encrypted with `SESSION_SECRET` and never shown again.
4. **Agent**: business name, goal, approved offer, FAQs, limits.
5. **Readiness checks**: configuration, credentials, provider configuration, public
   addresses, agent health. Public reachability is reported as *not checked*: only a real
   call proves Twilio can reach your server.
6. **Test call**.

---

## First test call

1. **Voice agent → Test call**: enter your own mobile number, tick the confirmation, press
   **Call me with the agent**. Test calls respect the Do-not-call list and are written to the
   audit log. Twilio charges apply.
2. Answer. The agent should say it is an AI assistant for your business. Talk over it (it
   should stop), ask a question from your FAQs, then say goodbye.
3. Watch the live transcript under **Campaigns**. Afterwards, **Calls** shows the line status,
   the AI-inferred outcome, transcript, summary and (a few seconds later) the recording.
4. Human calling: **Contacts → Import** the [example file](public/example-contacts.csv), edit
   one contact to your own number, then **Dialer → Call** and allow the microphone.
5. Failure drill: `docker compose stop agent`, then try to start a campaign. It pauses and
   places no call. `docker compose start agent` to recover.

Only after this works, import real contacts, record consent on the ones who agreed to AI
calls, and launch a small campaign.

---

## Using it

- **Overview**: setup progress, problems that need you (calls to review, paused campaigns,
  failed downloads), recent calls and campaigns, real metrics only.
- **Contacts**: import, check rows, choose the country for numbers without a code. Each list
  shows ready / needs TPS / invalid / do-not-call / called / interested.
  Record AI-call consent per contact, with how it was given.
- **Voice agent**: what the agent says and must never say. Advanced: raw instructions, voice,
  model, max call length, voicemail behaviour.
- **Campaigns**: new campaign → preview → confirm → launch. **Pause** stops new calls;
  live calls continue. **Stop** also cancels everyone waiting. **Stop all AI calling** blocks
  every new AI call app-wide (only an admin can resume). **End all live AI calls** hangs up now.
- **Calls**: filter by line status, outcome and who set it. Calls in **Needs review** are
  ones Twilio never confirmed (timeout or a restart mid-dial); they are never retried
  automatically. Check the Twilio console before calling that person again.
- **Dialer**: human calling with queue, power dialer and call-backs.
- **Settings**: API keys, calling rules, recordings and retention, SMS templates, inbound
  routing, Do-not-call list, team, audit log.

---

## How calls stay safe and correct

- Call status only moves forward; duplicate or late Twilio callbacks are ignored, and a
  finished call is finalised exactly once, so retries are never queued twice.
- A Twilio timeout does not prove a call wasn't placed: such calls go to **Needs review**, and
  a background job adopts the real call if Twilio reports one.
- After a restart, half-placed calls go to review; campaign jobs that were mid-dial are
  never redialled.
- Contacts are rechecked (consent, Do-not-call, TPS, calling hours) right before dialling.
- Concurrency is limited per campaign and app-wide; Twilio cuts every AI call 30 s after the
  agent's maximum length.
- Opt-outs (STOP replies, "don't call me" to the agent, Do-not-call outcomes) apply immediately.
- Agent requests are HMAC-signed with replay protection; agent results are applied once,
  and AI outcomes are labelled as inferred. A person's outcome is never overwritten by the AI.
- Recording downloads only send Twilio credentials to `api.twilio.com`.

Details for agent builders: [AGENT_API.md](AGENT_API.md).

---

## Limitations

- **Single instance.** One app container per database. Job claims are atomic, but the
  campaign loop and live-event fan-out assume one process. No Redis, no horizontal scaling.
- **Live provider behaviour is untested here.** Twilio, Deepgram, OpenRouter and ElevenLabs
  are mocked in the automated tests. Verify with your own test calls.
- **No calendar integration.** The agent can only *request* a meeting; a person confirms it.
- **Human transfer** (agent → your browser) needs someone signed in with the browser phone
  online; otherwise a call-back is scheduled.
- **Time zones:** calling hours use the campaign's time zone (default `DEFAULT_TIMEZONE`), not
  each contact's own time zone.
- **TPS:** no live TPS API; import a screened file from a TPS service (UK).
- **Latency** figures on the agent's `/health` are the agent's own timings, not end-to-end
  latency heard on the phone. No latency target is claimed.
- Roles are `admin` and `caller`; callers can import, call and run campaigns, but cannot
  change settings, keys or resume app-wide AI calling.

---

## Backup and restore

Persistent app data is in `./data`: `dialer.db` (SQLite) and `recordings/`. API keys and external MCP tokens saved in the
app are encrypted with `SESSION_SECRET`, so **keep a copy of `.env` somewhere safe as well**;
without it, saved keys must be re-entered.

**Backup** (safe while the app runs):

```bash
chmod +x scripts/backup.sh
./scripts/backup.sh            # → backups/kanyou-YYYY-MM-DD.tar.gz (database + recordings), keeps 14 days
# nightly: crontab -e →  30 2 * * * /path/to/ringside/scripts/backup.sh >> /var/log/kanyou-backup.log 2>&1
```

It uses SQLite's online backup API (`server/backup.js`), so the copy is consistent. Copy the
archives off the server regularly.

**Restore:**

```bash
docker compose stop app agent
mkdir -p /tmp/restore && tar -xzf backups/kanyou-YYYY-MM-DD.tar.gz -C /tmp/restore
cp /tmp/restore/backups/dialer-latest.db data/dialer.db
rm -f data/dialer.db-wal data/dialer.db-shm
cp -r /tmp/restore/recordings/. data/recordings/
docker compose start app agent
```

Backup-then-restore is tested against a disposable database (`test/backup.test.js`).
Practise a restore on a spare machine before you need it.

## Upgrades and migrations

```bash
./scripts/backup.sh
git pull                      # or copy the new release over the old files
docker compose up -d --build
```

Database migrations run automatically on start-up. They are numbered, additive, and recorded
in SQLite's `user_version`, so a database is never migrated twice. Upgrading from a database
created before the migrations existed is tested (`test/backup.test.js`).

---

## Troubleshooting

| Problem | What to check |
|---|---|
| App exits at start with `[config] …` | The log names the value to fix in `.env` (placeholder secret, `APP_URL` not https, signature checks off). |
| No HTTPS certificate | DNS must point at the server, and ports 80/443 must be open (server firewall and the hosting panel). `docker compose logs caddy` |
| Lost the setup code | `docker compose logs app \| grep setup`. A new code is printed on each start while no account exists. |
| Readiness: "Agent service is unavailable" | `docker compose ps` and `docker compose logs agent`. `AI_AGENT_HEALTH_URL` must reach the agent (`http://kanyou-agent:8080/health` with Compose). |
| Readiness: agent "missing provider keys" | Add or test the keys on Set up or Settings → API keys. |
| Twilio webhooks fail with 403 | `APP_URL` must match the address Twilio calls exactly (https, no trailing slash). |
| "This call was not prepared by the dialer" | The TwiML App's Voice URL must be `APP_URL/twilio/voice` ("Connect Twilio" sets it). |
| AI answers but stays silent | Check the voice key and voice ID; `docker compose logs agent` shows TTS errors. |
| A call shows **Needs review** | Twilio did not confirm it. Look it up in the Twilio console before calling that person again. |
| No recording | Recordings arrive a few seconds after the call ends. `docker compose logs app` shows download errors; the Overview lists failed downloads. |

Logs: `docker compose logs -f app agent caddy`.

---

## Development

```bash
npm ci
npm ci --prefix agent
npm run setup -- --local     # http://localhost:3000, ./data
npm run dev                  # app with auto-reload
npm test                     # app tests (mocked Twilio and agent)
npm test --prefix agent       # agent tests (mock speech, model and voice)
npm run check                # syntax check of every JS file
```

Twilio cannot reach `localhost`, so real calls need a server or a tunnel with a public HTTPS
address. If you switch Node.js major versions, run `npm rebuild better-sqlite3`.

```
server/          Express API, Twilio webhooks, agent API, campaign runner, migrations (db.js)
public/          the web app (plain HTML/CSS/JS, no build step)
agent/           reference voice AI agent (own container)
scripts/         setup, demo, backup, syntax check
test/            app tests          agent/test/  agent tests
docs/            tutorial, Skills and MCP guide, synthetic-data screenshots
```

See [CONTRIBUTING.md](CONTRIBUTING.md) to contribute and [SECURITY.md](SECURITY.md) to
report a vulnerability.

## License

Ringside and its voice agent are available under the [MIT license](LICENSE). Third-party dependencies retain their own licenses.
