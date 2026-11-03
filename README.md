# Kanyou Dialer

A self-hosted outbound calling app. Upload leads, check which numbers work, then for each
lead choose **I call** (you talk through your laptop mic) or **AI calls** (your own voice AI
agent makes the call). Every call is recorded on your server with its outcome, notes and transcript.

Runs on your own VPS with Docker. No Vapi, Retell or other hosted voice platform:
Twilio carries the calls, and the AI is the agent in [`/agent`](agent/) (or your own, see [AGENT_API.md](AGENT_API.md)).

```
kanyou-dialer/
├── server/              Node.js + Express API, Twilio webhooks, job queue, campaign runner
│   ├── routes/          browser API, Twilio webhooks, agent API
│   ├── lib/             phone numbers, file import, time zones
│   ├── tps/             pluggable TPS provider (stub + screened-CSV import)
│   └── seed.js          creates the admin user from .env
├── public/              the web app (plain HTML/CSS/JS, no build step)
├── agent/               reference voice AI agent (own container)
├── data/                dialer.db, recordings/, backups/  ← back this up
├── test/                automated tests (npm test)
├── scripts/backup.sh    nightly backup
├── AGENT_API.md         how any agent plugs in
├── docker-compose.yml   app + agent + Caddy (automatic HTTPS)
├── Caddyfile
├── .env.example
└── sample_leads.csv     5 fictional UK leads for testing
```

---

## Setup (about 45 minutes)

You need:
- A Linux VPS (Ubuntu 22.04/24.04, 2 GB RAM is plenty) with a public IP, e.g. `195.35.25.139`.
- A **Twilio** account with a UK mobile number (and its approved regulatory bundle).
- Keys for the AI agent: **Deepgram** (speech-to-text), **OpenRouter** (the LLM — one key covers OpenAI and Anthropic models), **ElevenLabs** or **Cartesia** (voice).

### Step 1 — Pick your web addresses

You need two HTTPS addresses: one for the dialer and one for the agent.

**No domain yet?** Use [sslip.io](https://sslip.io). It turns your IP into a hostname with
no DNS setup and works with free HTTPS certificates. For IP `195.35.25.139`:

```
APP_DOMAIN=dialer.195-35-25-139.sslip.io
AGENT_DOMAIN=agent.195-35-25-139.sslip.io
```

**Have a domain?** Add two DNS **A records** pointing to your VPS IP:

| Type | Name | Value |
|---|---|---|
| A | `dialer` | `195.35.25.139` |
| A | `agent` | `195.35.25.139` |

Check with `ping dialer.yourdomain.com`. It should show your VPS IP before you continue.

### Step 2 — Prepare the VPS

SSH in (`ssh root@195.35.25.139`) and run:

```bash
# Docker + compose plugin
curl -fsSL https://get.docker.com | sh

# Open the web ports (skip if you don't use ufw)
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp && ufw --force enable

# Make sure nothing else is using ports 80/443 (no output = good)
ss -ltnp | grep -E ':(80|443)\s'
```

> **Server already runs Coolify (Traefik on 80/443)?** Don't stop it. Use
> `docker-compose.traefik.yml` instead of `docker-compose.yml` in Step 6:
> `docker compose -f docker-compose.traefik.yml up -d --build`. It skips Caddy, joins the `coolify`
> network, and lets the existing Traefik serve `APP_DOMAIN` / `AGENT_DOMAIN` with Let's Encrypt.
> Set `AI_AGENT_HEALTH_URL=http://kanyou-agent:8080/health` in that case.
>
> If something else uses port 80/443 (for example nginx), either stop it or put the dialer behind
> that proxy instead of Caddy: proxy `APP_DOMAIN` → `127.0.0.1:3000` and `AGENT_DOMAIN` →
> `127.0.0.1:8080` with WebSocket upgrades enabled, and remove the `caddy` service.
>
> Hostinger also has a firewall in its panel (**VPS → Firewall rules**). Allow TCP 80 and 443 there too.

### Step 3 — Copy the project to the VPS

From your laptop (Windows PowerShell, in the folder that contains `call agent`):

```powershell
tar -czf kanyou.tgz --exclude=node_modules --exclude=data/dialer.db* --exclude=data/recordings/*.mp3 --exclude=.env --exclude=.dashboard --exclude=.playwright-mcp -C "call agent" .
scp kanyou.tgz root@195.35.25.139:/root/
```

On the VPS:

```bash
mkdir -p /opt/kanyou-dialer && tar -xzf /root/kanyou.tgz -C /opt/kanyou-dialer && cd /opt/kanyou-dialer
```

(Or push the repo to a private GitHub repo and `git clone` it into `/opt/kanyou-dialer`.)

### Step 4 — Set up Twilio

In the [Twilio Console](https://console.twilio.com):

1. **Account SID and Auth Token**: shown on the console home page.
2. **API key** (for browser calls): *Account → API keys & tokens → Create API key* (Standard).
   Save the **SID** (`SK…`) and **Secret**. The secret is only shown once.
3. **TwiML App**: *Voice → Manage → TwiML apps → Create*.
   - Friendly name: `Kanyou Dialer`
   - Voice Request URL: `https://<APP_DOMAIN>/twilio/voice` (HTTP **POST**)
   - Save, then copy its SID (`AP…`).
4. **UK number**: *Phone Numbers → Buy a number* → United Kingdom → Mobile, Voice + SMS.
   UK numbers need an approved **regulatory bundle** (address + ID). Twilio guides you through it, and approval can take 1–3 days.
5. **Point the number at the dialer**: *Phone Numbers → Active numbers → your number*:
   - *A call comes in* → Webhook `https://<APP_DOMAIN>/twilio/voice` (POST)
   - *Call status changes* → `https://<APP_DOMAIN>/twilio/inbound-status` (POST)
   - *A message comes in* → Webhook `https://<APP_DOMAIN>/twilio/sms` (POST)
6. **Geo permissions**: *Voice → Settings → Geo permissions*. Enable **United Kingdom**, plus
   **Malaysia** if your own test number is Malaysian.

### Step 5 — Fill in `.env` (the basics only)

Only the domain, admin login and two random secrets have to be in `.env`. **Every API key (Twilio,
OpenRouter, Deepgram, ElevenLabs) can instead be pasted into the app under Settings → API keys** after
you log in. They are encrypted on your server, and each has a Test button.


```bash
cd /opt/kanyou-dialer
cp .env.example .env
openssl rand -hex 32   # run twice: once for SESSION_SECRET, once for AI_AGENT_SHARED_SECRET
nano .env
```

The values that matter (example for sslip.io):

```ini
APP_URL=https://dialer.195-35-25-139.sslip.io
APP_DOMAIN=dialer.195-35-25-139.sslip.io
AGENT_DOMAIN=agent.195-35-25-139.sslip.io
ACME_EMAIL=you@example.com

ADMIN_EMAIL=you@example.com
ADMIN_PASSWORD=a-long-password-you-will-remember
SESSION_SECRET=<openssl output 1>

TWILIO_ACCOUNT_SID=AC…
TWILIO_AUTH_TOKEN=…
TWILIO_API_KEY_SID=SK…
TWILIO_API_KEY_SECRET=…
TWILIO_TWIML_APP_SID=AP…
TWILIO_CALLER_ID=+447…

AI_AGENT_MODE=stream
AI_AGENT_WS_URL=wss://agent.195-35-25-139.sslip.io/twilio-stream
AI_AGENT_HEALTH_URL=http://kanyou-agent:8080/health
AI_AGENT_SHARED_SECRET=<openssl output 2>

STT_PROVIDER=deepgram
STT_API_KEY=<deepgram key>
LLM_BASE_URL=https://openrouter.ai/api/v1
LLM_API_KEY=<openrouter key>
LLM_MODEL=openai/gpt-6-luna
LLM_FALLBACK_MODELS=anthropic/claude-haiku-5.5
TTS_PROVIDER=elevenlabs
TTS_API_KEY=<elevenlabs key>
TTS_VOICE_ID=<a British voice id from your ElevenLabs voice library>
```

`AI_AGENT_HEALTH_URL=http://kanyou-agent:8080/health` uses Docker's internal network, which is faster and
doesn't depend on DNS. Use `https://<AGENT_DOMAIN>/health` if your agent runs somewhere else.

### Step 6 — Start it

```bash
cd /opt/kanyou-dialer
docker compose up -d --build
docker compose logs -f app      # wait for "Kanyou Dialer listening", then Ctrl+C
docker compose logs agent       # "Kanyou agent listening on :8080 — STT deepgram, …"
```

The first start creates your admin user from `ADMIN_EMAIL` / `ADMIN_PASSWORD` (bcrypt-hashed).
Caddy gets HTTPS certificates automatically on the first visit. This can take up to a minute.

Open **https://dialer.195-35-25-139.sslip.io** (your `APP_URL`) and sign in.
**Settings → Setup & general** shows a checklist. Every line should be green.

To change the admin password later: edit `ADMIN_PASSWORD` in `.env`, then
`docker compose exec app node server/seed.js --reset`.

### Step 7 — Test it before calling real leads

1. **Leads → Upload** `sample_leads.csv`. All columns are detected, and the fictional mobile shows as *Invalid*.
2. Add **your own mobile** as a lead (edit one sample lead's phone in its details drawer).
   Select it, then **TPS clear…** in the bulk bar.
3. **Dialer** → **Call**. Allow the microphone. Check two-way audio, Mute and Hang up.
   Pick an outcome. The recording appears under **Calls** a few seconds later.
4. **AI calls → Test call** → enter your own number → **Call me with the AI**.
   Talk over it (it should stop), ask it to text you the link, then say bye.
   The call shows a transcript, summary and recording under **Calls**.
5. Stop the agent (`docker compose stop agent`) and try **Start AI calls**: the campaign
   pauses and places no call. Start it again with `docker compose start agent`.

### Step 8 — Nightly backups

```bash
chmod +x /opt/kanyou-dialer/scripts/backup.sh
crontab -e
# add this line:
30 2 * * * /opt/kanyou-dialer/scripts/backup.sh >> /var/log/kanyou-backup.log 2>&1
```

This keeps 14 days of `backups/kanyou-YYYY-MM-DD.tar.gz` (database + recordings). Copy them off the
server regularly, for example `scp root@195.35.25.139:/opt/kanyou-dialer/backups/*.tar.gz .` from your laptop.
Hostinger snapshots are a good extra layer.

---

## How to use it

**1. Upload.** *Leads → drop a CSV/XLSX/XLS.* Columns (business, contact, phone, email, website,
preview link, city, trade, rating, reviews, notes) are detected automatically. Fix any wrong column
with the dropdowns, name the list, and import. Duplicates are skipped, both within the file and against
your other lists. Numbers are converted to international format (+44…).

**2. Check.** Numbers are checked in the background (format check + free Twilio Lookup). A progress
bar shows "Checked 230 / 500". Turn on **paid line checks** per list (line type + active line) to
spot dead numbers. The cost is shown before it runs.
Badges: **Ready**, **Needs TPS check**, **Invalid**, **Do not call**, **Called**, **Interested**.

**3. TPS.** UK numbers must be screened against TPS/CTPS before you call them. Screen your list with
a TPS service, then use **Import screened file** on the list page. Checks older than 28 days need redoing.

**4. Choose who calls.** On a lead (or several, using the bulk bar) choose **I call** or **AI calls**.
AI calls only go out to leads where you've ticked *"This person agreed to an automated call"* and
written how they agreed. UK law requires specific consent for automated marketing calls.

**5. Call.**
- *Dialer*: the queue shows Ready leads and call-backs that are due. Press **Call** (or Enter).
  Pick an outcome with keys **1–9**. Turn on **Power dialer** to auto-dial the next lead 3 seconds
  after each outcome (you can pause it). "Call back later" takes UK time and shows your Malaysia time next to it.
- *AI calls*: pick a list, set calls at once, gap, window and attempts, then **Start AI calls**.
  Watch the live transcript, and press **Take over** to move a call to your browser.

**6. Review.** *Calls* lists every call with filters, search, a recording player (streamed from your
server), download, transcript, summary and notes. Click a lead to see its full timeline.
*Dashboard* shows dials, connects, conversations, interest, meetings, minutes and estimated cost,
plus call-backs due today and your best hours to call. **Export CSV** works on any list or call search.

---

## Compliance built in

- **Do-not-call list**: hard block, can't be overridden. "Do not call" outcomes, agent `do_not_call`
  results and SMS "STOP" replies all add to it.
- **TPS**: UK numbers that are unscreened, registered, or checked more than 28 days ago are blocked
  by default. A human call can override this; every override is written to the audit log.
- **Calling window**: enforced on the server (default Mon–Sat 09:00–20:00 UK; AI campaigns Mon–Fri).
- **AI consent**: AI calls only go to leads with recorded consent, and who ticked it and when is logged.
- **Recording notice**: optionally play a notice to the lead, or show yourself a reminder to say it.
- Recordings are only served to logged-in users, and can be deleted from Twilio once saved here
  and auto-deleted after X days (*Settings → Recordings*).

This is tooling, not legal advice. You're responsible for how you use it.

---

## Updating

```bash
cd /opt/kanyou-dialer
# copy the new files over (Step 3), then:
docker compose up -d --build
```

Your data in `data/` is untouched.

## Troubleshooting

| Problem | Fix |
|---|---|
| Browser says the site isn't secure / no certificate | DNS isn't pointing at the VPS yet, or ports 80/443 are closed (VPS firewall **and** Hostinger panel firewall). `docker compose logs caddy` |
| "Phone offline" in the sidebar | A `TWILIO_API_KEY_*`, `TWILIO_TWIML_APP_SID` or `TWILIO_CALLER_ID` is missing. Check *Settings → Setup*. |
| Call says "this call was not prepared" | The TwiML App's Voice URL must be exactly `https://<APP_DOMAIN>/twilio/voice`. |
| Twilio webhooks fail with 403 | `APP_URL` must match the address Twilio calls, exactly (https, no trailing slash). |
| AI calls never start | *AI calls* page shows "Agent offline": `docker compose logs agent`. Check `AI_AGENT_SHARED_SECRET` is the same for both services (it is, if both read `.env`). |
| AI answers but stays silent | Check `TTS_API_KEY` / `TTS_VOICE_ID`, and `docker compose logs agent` for TTS errors. |
| No recording | Recordings arrive a few seconds after the call ends. `docker compose logs app` shows download errors. |

Logs: `docker compose logs -f app agent caddy`.

## Development

```bash
npm install && (cd agent && npm install)
cp .env.example .env     # set APP_URL=http://localhost:3000, DATA_DIR=./data, TWILIO_VALIDATE_SIGNATURE=false
npm run dev              # http://localhost:3000
npm test                 # dialer tests (import, dedupe, compliance, webhooks, agent API, campaigns)
cd agent && npm test     # agent end-to-end test with mock STT/LLM/TTS
```

Twilio can't reach `localhost`, so real calls need the VPS or a tunnel (for example `cloudflared tunnel`).

The database layer (`server/db.js`) uses plain parameterised SQL, ISO timestamps and 0/1 booleans
to keep a move to Postgres simple.
