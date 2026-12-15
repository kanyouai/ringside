# Ringside tutorial

This tutorial takes you from nothing to your first AI-called campaign, step by step.

- **Part 1 (10 minutes):** try everything on your own computer in demo mode. You need no accounts or keys, and demo mode cannot phone anyone.
- **Part 2 (about an hour):** put Ringside on a server, connect Twilio and the AI providers, and make a real test call to your own phone.

All screenshots come from demo mode and use made-up businesses and numbers.

---

## Part 1: try it in demo mode

### 1. Start the demo

You need [Node.js](https://nodejs.org) 22 or newer.

```sh
git clone https://github.com/kanyouai/ringside.git
cd ringside
npm ci
npm run demo
```

On Windows you can also double-click **Demo.cmd** in the project folder.

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). You are signed in automatically. The demo only listens on your own computer, uses made-up contacts, and resets each time you stop it (Ctrl+C).

### 2. Look around the Overview

![Overview with calls, outcomes and quick actions](screenshots/overview.png)

The Overview shows your calls for the last 7 days:

- how many were connected
- who was interested
- what the AI decided for each call

**Recent calls** opens any call. **Quick actions** take you to the common jobs.

Dark mode is the moon button at the bottom left.

![Overview in dark mode](screenshots/overview-dark.png)

### 3. Watch a simulated AI call

Select **Simulate call** (top right on Overview), then **Start simulation**.

You land on **Campaigns**, where the live transcript appears as the call happens. **Hang up** ends a live call. With a real server you also get **Take over**, which moves the call to a person in the browser.

![A live AI call with its transcript](screenshots/live-call.png)

### 4. Tell the agent about your business

Open **Voice agent**. Instead of writing a long prompt, you fill in plain fields:

- your business name and what it does
- the goal of the call
- the offer and prices the agent may mention (empty means no prices at all)
- the questions it should ask, and approved answers to common questions
- what it must never do, and when it should stop or hand over to a person

![Voice agent settings](screenshots/voice-agent.png)

**Preview instructions** shows the exact text the agent will get. Ringside adds safety rules on top: the agent always says it is an AI, never promises anything you didn't write, and ends the call when someone says "don't call me". Every call keeps a copy of the instructions it used.

### 5. Import contacts

Go to **Contacts → Import contacts** and pick a CSV or Excel file. The **Example CSV** link downloads a sample.

1. Ringside guesses which column is which. Fix any wrong guesses.
2. Choose the country for numbers written without a country code.
3. Select **Check rows**. Every problem row is listed (bad numbers, duplicates), and nothing is saved yet.
4. Select **Import**.

![Import check showing problem rows before saving](screenshots/import-check.png)

Each import becomes a list. The list shows how many contacts are ready, need a TPS check, are invalid, or are on the Do-not-call list.

![Contact lists](screenshots/contacts.png)

> **Importing a number is not consent.** The AI only calls a contact when you open them, choose **AI calls**, tick **This person agreed to an automated (AI) call**, and note how they agreed. Everyone else stays on **I call** (you call them yourself from the Dialer).

### 6. Launch a campaign

Go to **Campaigns → New campaign**:

1. Choose the list, the time zone and the calling hours.
2. Choose how many calls run at once and how many retries are allowed. Only "no answer", "busy" and "voicemail" are retried.
3. Select **Preview contacts**. Ringside shows who will be called and who is left out, and why.
4. Tick the confirmation and select **Launch**.

![Campaign preview with excluded contacts and reasons](screenshots/campaign-preview.png)

While it runs you see progress, live calls, and **Pause** and **Stop** buttons.

**Emergency controls** stop every AI call in the app or hang up all live calls at once.

![A running campaign](screenshots/campaign-running.png)

### 7. Review the calls

**Calls** lists every call. You can filter by list, outcome, line status, length or date, and export to CSV.

![Call history](screenshots/calls.png)

Open a call to see:

- what happened on the phone line
- the business outcome
- the transcript, the summary and the recording

Outcomes the AI guessed are marked **AI-inferred**. If one is wrong, change it, and the AI will never overwrite your choice.

![Call details with transcript and AI-inferred outcome](screenshots/call-detail.png)

### 8. Optional: Skills and MCP

- **Skills** are reusable instructions for situations like "handle a busy caller". Start from an example or import a Markdown file.
- **MCP connections** let the agent use read-only lookups from your own tools during a call. They also let an AI assistant read your call statistics with a token you can revoke.

See [Skills and MCP](extensions.md) for the details.

![Skills](screenshots/skills.png)

![MCP connections](screenshots/mcp.png)

Ringside also works on a phone screen.

<img src="screenshots/mobile-campaigns.png" alt="Campaigns on a phone" width="300">

---

## Part 2: make real calls

> Real calls cost money and are regulated. Twilio and the AI providers bill you per minute and per use. Before calling anyone, check the rules where you and your contacts are, for example consent for automated calls, TPS in the UK or the TCPA in the US.

### What you need

| Item | Used for |
|---|---|
| A Linux server with Docker, ports 80 and 443 open | Runs Ringside, the voice agent and HTTPS |
| Two domain names pointing at the server (or free [sslip.io](https://sslip.io) names) | One for the app, one for the agent |
| A [Twilio](https://www.twilio.com) account and a phone number with voice | Placing, receiving and recording calls |
| [OpenRouter](https://openrouter.ai), [Deepgram](https://deepgram.com) and [ElevenLabs](https://elevenlabs.io) keys | The AI agent's brain, ears and voice |

You only need Twilio for calls you make yourself. The AI keys are only needed for AI calls.

### 1. Install on the server

```sh
git clone https://github.com/kanyouai/ringside.git
cd ringside
npm run setup              # asks for your domains and writes .env with random secrets
docker compose up -d --build
docker compose logs app    # look for the one-time setup code
```

No Node.js on the server? Copy `.env.example` to `.env` and fill it in by hand. The [README](../README.md#install) explains each value.

Already running Coolify or Traefik? Use `docker compose -f docker-compose.traefik.yml up -d --build` instead.

### 2. Create your account

Open your app address. Enter the setup code from the log, then create the administrator account. The code works once, and only while no account exists.

### 3. Follow the Setup guide

![Setup guide](screenshots/setup-guide.png)

The **Setup guide** walks you through:

1. **Connect Twilio.** Paste your Account SID and Auth Token, then choose your number. Ringside shows every change it will make in your Twilio account before you approve it.
2. **AI keys.** Add the OpenRouter, Deepgram and ElevenLabs keys and a voice ID. Each one has a **Test** button. Keys are stored encrypted and never shown again.
3. **Readiness checks.** These confirm the configuration, credentials and agent are in order. They cannot prove that Twilio can reach your server; only a real call proves that.

### 4. Make a test call to your own phone

In **Voice agent → Test call**:

1. Enter **your own** number.
2. Tick the confirmation.
3. Select **Call me with the agent**.

When you answer, check that:

- the agent says it is an AI assistant for your business
- it stops talking when you talk over it
- it answers a question from your FAQ list
- it ends the call politely when you say goodbye

Then open **Calls** and check the transcript, the summary and the recording.

### 5. Start small

1. Import your real contacts.
2. Record consent only for the people who agreed to AI calls.
3. Launch a small campaign with 1 call at a time.
4. Watch the first calls live, and use **Take over** if a person should step in.

Increase the numbers only when you are happy with the results.

---

## If something goes wrong

The [README troubleshooting table](../README.md#troubleshooting) covers the common problems:

- no HTTPS certificate
- a lost setup code
- the agent showing as unavailable
- Twilio webhooks returning 403
- silent calls
- calls marked **Needs review**

Still stuck? [Open an issue](https://github.com/kanyouai/ringside/issues) and describe what you did and what you saw. Leave out keys, phone numbers and other personal data.
