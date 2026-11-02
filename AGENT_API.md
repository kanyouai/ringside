# Agent API — connect your own voice AI agent

Kanyou Dialer doesn't depend on Vapi, Retell, Bland or any hosted voice platform.
Twilio places and records every call. When the lead answers, Twilio hands the live
audio to **your agent**, and your agent talks back to the dialer over a small signed HTTP API.

The reference agent in [`/agent`](agent/) implements everything below. You can use it
as-is, change it, or replace it with your own (LiveKit, Pipecat, Asterisk, anything).

```
           ┌──────────── Twilio ────────────┐
 Lead ◀───▶│ PSTN call (recorded, dual)     │
           │  └─ <Connect><Stream> ─────────┼──── WSS (μ-law 8 kHz) ───▶  Your agent
           └────────────────────────────────┘                                │
 Dialer ◀───────────────── HTTPS, HMAC-signed (this document) ───────────────┘
```

---

## 1. How the call reaches your agent

Choose the mode in **AI calls → Agent settings → Connection mode** (or `AI_AGENT_MODE` in `.env`).

### Media Streams mode (default) — `AI_AGENT_MODE=stream`

The dialer answers Twilio's webhook with:

```xml
<Response>
  <Connect>
    <Stream url="wss://agent.example.com/twilio-stream" name="call-42">
      <Parameter name="callId"      value="42"/>
      <Parameter name="leadId"      value="17"/>
      <Parameter name="business"    value="Northern Quarter Plumbing"/>
      <Parameter name="contactName" value="Dave Hughes"/>
      <Parameter name="reviews"     value="57"/>
      <Parameter name="previewUrl"  value="https://preview.kanyou.ai/nq"/>
      <Parameter name="script"      value="Hi, is that Dave? I'm an AI assistant calling for Ibrahem…"/>
      <Parameter name="answeredBy"  value="human"/>
      <Parameter name="direction"   value="outbound"/>
      <Parameter name="token"       value="1767225600.9f2c…"/>
    </Stream>
  </Connect>
</Response>
```

This is a **bidirectional** Media Stream. Your WebSocket server receives Twilio's
messages (`connected`, `start`, `media`, `mark`, `dtmf`, `stop`). The parameters arrive in
`start.customParameters`. Audio is **μ-law, 8000 Hz, mono, base64**, about 20 ms per `media` message.

To speak, send Twilio:

| Message | Purpose |
|---|---|
| `{"event":"media","streamSid":"MZ…","media":{"payload":"<base64 μ-law 8k>"}}` | Play audio to the lead |
| `{"event":"mark","streamSid":"MZ…","mark":{"name":"m1"}}` | Twilio echoes it back once everything before it has played |
| `{"event":"clear","streamSid":"MZ…"}` | Stop playback immediately (barge-in) |

When your WebSocket closes, Twilio moves past `<Connect>` and the call ends. To hang up
cleanly, call [`/api/agent/actions/hangup`](#post-apiagentactionshangup) instead.

### SIP mode — `AI_AGENT_MODE=sip`

For agents that accept SIP (LiveKit SIP, Asterisk, FreeSWITCH…):

```xml
<Dial answerOnBridge="true">
  <Sip>sip:agent@sip.example.com?X-CallId=42&amp;X-LeadId=17&amp;X-Business=…&amp;X-Token=…</Sip>
</Dial>
```

The same values as above arrive as `X-` SIP headers (`X-CallId`, `X-LeadId`, `X-Business`,
`X-ContactName`, `X-Reviews`, `X-PreviewUrl`, `X-Script`, `X-AnsweredBy`, `X-Direction`, `X-Token`).

### Verify the token (both modes)

Reject any stream whose token doesn't verify. That way only calls the dialer placed can use your agent.

```
token = "<exp>.<sig>"
sig   = hex( HMAC_SHA256( AI_AGENT_SHARED_SECRET, "stream.<callId>.<exp>" ) )
valid if exp (unix seconds) is in the future and sig matches (constant-time compare)
```

---

## 2. Signing requests to the dialer

Every request to `/api/agent/*` needs two headers:

```
X-Kanyou-Timestamp: 1767225600                      (unix seconds, must be within 5 minutes)
X-Kanyou-Signature: hex(HMAC_SHA256(secret, "<timestamp>.<METHOD>.<path>.<rawBody>"))
```

`path` includes the query string (for example `/api/agent/lead/42`). `rawBody` is the exact
JSON string you send, or an empty string for `GET`.

```js
import crypto from 'node:crypto';
function headers(method, path, body = '') {
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', process.env.AI_AGENT_SHARED_SECRET)
    .update(`${ts}.${method}.${path}.${body}`).digest('hex');
  return { 'Content-Type': 'application/json', 'X-Kanyou-Timestamp': String(ts), 'X-Kanyou-Signature': sig };
}
```

```python
import hmac, hashlib, time, json
def headers(method, path, body=''):
    ts = str(int(time.time()))
    sig = hmac.new(SECRET.encode(), f"{ts}.{method}.{path}.{body}".encode(), hashlib.sha256).hexdigest()
    return {'Content-Type': 'application/json', 'X-Kanyou-Timestamp': ts, 'X-Kanyou-Signature': sig}
```

Unsigned, stale or tampered requests get `401`.

---

## 3. Endpoints

Base URL: the dialer. Inside docker-compose that's `http://app:3000`; from outside it's your `APP_URL`.

### `GET /api/agent/lead/:callId`

Fetch everything the agent needs at the start of a call.

```json
{
  "call": { "id": 42, "direction": "outbound", "answeredBy": "human", "isTest": false,
            "from": "+447700900000", "to": "+441614960123", "twilioCallSid": "CA…" },
  "lead": { "id": 17, "business": "Northern Quarter Plumbing", "contactName": "Dave Hughes",
            "phone": "+441614960123", "email": null, "website": null,
            "previewUrl": "https://preview.kanyou.ai/nq", "city": "Manchester", "niche": "Plumber",
            "rating": 4.8, "reviews": 57, "notes": "Facebook page only", "attempts": 1 },
  "settings": {
    "systemPrompt": "You are \"Kanyou AI follow-up caller\"… (variables already filled in)",
    "firstMessage": "Hi, is that Dave Hughes? I'm an AI assistant calling for Ibrahem…",
    "rules": "- Always disclose you are an AI assistant…",
    "voice": null, "model": null,
    "maxCallSeconds": 120,
    "voicemailAction": "hangup",
    "voicemailMessage": "Hi, this is an AI assistant calling for Ibrahem…",
    "timezone": "Europe/London"
  }
}
```

`voice` and `model` are `null` unless set in Agent settings. In that case use your own defaults.
Edit the prompt, first message and rules in the dialer under **AI calls → Agent settings**.

### `POST /api/agent/event`

Live events. The dialer shows them on the **AI calls** page as they happen.

```json
{ "callId": 42, "type": "transcript_final", "speaker": "lead", "text": "Yes, send it over" }
```

| `type` | Fields | Shown as |
|---|---|---|
| `transcript_partial` | `speaker` (`lead`/`agent`), `text` | grey in-progress bubble |
| `transcript_final` | `speaker`, `text` | chat bubble; also appended to the call's transcript |
| `tool_call` | `text`, optional `data` | small event line ("send preview sms") |
| `hangup_requested` | `text` (reason) | event line |
| `status` | `text`, optional `sessionId` | — (stored as the agent session id) |
| `latency` | `data: { ms, turn }` | — |

### `POST /api/agent/result`

Send this once, when the call ends. The dialer saves it, maps the outcome, adds the number to
the DNC list if `do_not_call` is true, and schedules the call-back if a time is given.

```json
{
  "callId": 42,
  "transcript": [ { "role": "assistant", "text": "Hi, is that Dave…" }, { "role": "user", "text": "Yes" } ],
  "summary": "Dave wants the preview link; call back Thursday 2pm.",
  "outcome": "callback",
  "interested": true,
  "email": "dave@example.com",
  "callback_time": "2026-11-05T14:00:00+00:00",
  "meeting_time": null,
  "do_not_call": false,
  "cost_estimate": 0.031,
  "latency_ms": [640, 580, 710]
}
```

`transcript` can also be a plain string. Outcome mapping (case-insensitive, spaces or dashes allowed):

| You send | Dialer outcome |
|---|---|
| `do_not_call: true` (always wins) | Do not call → number added to DNC |
| `meeting_time` set, or `meeting`, `meeting_booked`, `booked` | Meeting booked |
| `callback`, `call_back`, `call back later`, or `callback_time` set | Call back later (at `callback_time`, else next business day 10:00 UK) |
| `interested`, `send_preview`, `preview_sent`, or `interested: true` | Interested – send preview |
| `not_interested`, `no` | Not interested |
| `voicemail`, `no_answer`, `busy`, `wrong_number` | same |

Response: `{ "ok": true, "outcome": "callback" }`.

### `POST /api/agent/actions/send-sms`

```json
{ "callId": 42 }                                     // uses your default SMS template
{ "callId": 42, "templateId": "missed" }             // a specific template
{ "callId": 42, "body": "Custom text…" }             // your own text
```
Returns `{ "ok": true, "sid": "SM…", "body": "…" }`, or `409` if the number is on the DNC list.

### `POST /api/agent/actions/transfer`

```json
{ "callId": 42 }
```
If you have the dialer open (your browser phone is online), the live call is moved to your browser:
`{ "transferred": true, "userId": 1 }`. Your WebSocket will close, which is expected.
If you're offline, a call-back is booked instead: `{ "transferred": false, "callbackAt": "2026-11-03T10:00:00.000Z" }`.
Tell the lead Ibrahem will call them back.

### `POST /api/agent/actions/hangup`

```json
{ "callId": 42 }
```
Ends the call through Twilio. Returns `{ "ok": true }`.

---

## 4. Health check

The dialer calls `AI_AGENT_HEALTH_URL` before **every** AI call. If it doesn't return HTTP 200
within 3 seconds (or returns `{"ok": false}`), no call is placed and any running campaign is
**paused** with the reason shown on the AI calls page.

```json
GET /health → 200 { "ok": true, "activeCalls": 1, "providers": {…}, "latencyMs": { "p50": 610, "p90": 840 } }
```

---

## 5. Rules your agent must follow

These are also in the default prompt. Keep them if you write your own agent:

1. Say up front that it's an **AI assistant calling for Ibrahem from Kanyou AI**.
2. Keep calls under `maxCallSeconds` (default 2 minutes).
3. Never quote prices.
4. If the person asks not to be called: apologise, end the call immediately, and send `do_not_call: true`.
5. Only call people who consented. The dialer enforces this before dialling.

---

## 6. The reference agent (`/agent`)

| Part | Default | Swap with `.env` |
|---|---|---|
| Speech-to-text | Deepgram streaming (`nova-3`, μ-law in directly) | `STT_PROVIDER=whisper` + `WHISPER_URL=http://whisper:8000/v1` (any OpenAI-compatible transcription server) |
| LLM | OpenRouter: `openai/gpt-6-luna`, falling back to `anthropic/claude-haiku-5.5` if it errors (both $0.10/$0.50 per 1M tokens, reasoning off) | `LLM_MODEL`, `LLM_FALLBACK_MODELS`, `LLM_REASONING_EFFORT`; any OpenAI-compatible `LLM_BASE_URL` works (Kimi, vLLM, Ollama…) |
| Text-to-speech | ElevenLabs (`ulaw_8000` stream) | `TTS_PROVIDER=cartesia`, `piper` (`TTS_URL`, WAV), or `kokoro` (`TTS_URL=http://kokoro:8880/v1`) |

What it does on every call:
- Streams the LLM reply sentence by sentence into TTS, so speech starts before the reply is finished.
- **Barge-in**: when the lead talks over the agent, it sends `clear` and drops the rest of the reply.
- **Filler**: if the reply hasn't started after `FILLER_AFTER_MS` (650 ms), it plays a short "Mm-hm." to hide the delay.
- Tools: `end_call`, `send_preview_sms`, `book_callback`, `book_meeting`, `record_email`, `mark_do_not_call`, `transfer_to_human`.
- Wraps up politely at the max call length.
- Logs latency for each turn (`[latency] call 42 turn 3: 612 ms`) and reports p50/p90 on `/health`.
- Answering machine: with `voicemailAction = leave_message`, it says the voicemail message and hangs up.

Add a provider by writing one file (see `agent/src/stt/` and `agent/src/tts/index.js`).
STT emits `speech` / `partial` / `utterance`; TTS is an async generator of μ-law 8 kHz buffers.
`agent/src/audio.js` has μ-law ⇄ PCM16, resampling and WAV helpers.

Run its tests (no API keys needed, mock providers): `cd agent && npm test`.
