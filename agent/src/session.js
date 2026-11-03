// One live phone call: Twilio Media Stream in, STT → LLM → TTS → Twilio out.
import { config } from './config.js';
import { createStt, sttName } from './stt/index.js';
import { streamChat, complete } from './llm/openai.js';
import { tts } from './tts/index.js';
import { dialer, verifyStreamToken, refreshRemoteConfig } from './dialer.js';

export const sessions = new Map(); // callId -> CallSession
export const latencies = []; // recent reply latencies (ms), for /health

const TOOLS = [
  ['end_call', 'Hang up. Use after saying a short goodbye, when the conversation is over.', { reason: { type: 'string' } }],
  ['send_preview_sms', 'Text the preview website link to the person you are talking to.', {}],
  ['book_callback', 'Schedule a call-back. time_iso is the agreed time in ISO 8601 with offset.', { time_iso: { type: 'string' }, note: { type: 'string' } }],
  ['book_meeting', 'Book a call with Ibrahem. time_iso is the agreed time in ISO 8601 with offset.', { time_iso: { type: 'string' } }],
  ['record_email', 'Save the email address they gave you.', { email: { type: 'string' } }],
  ['mark_do_not_call', 'They asked not to be called again. Apologise briefly first; the call ends after.', {}],
  ['transfer_to_human', 'They want to speak to a person (Ibrahem) right now.', {}],
].map(([name, description, properties]) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties } } }));

const FILLERS = ['Mm-hm.', 'Right,', 'Okay,', 'Sure,'];
const fillerCache = new Map(); // voice -> Buffer[]

const ukNow = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', dateStyle: 'full', timeStyle: 'short' }).format(new Date());

export class CallSession {
  constructor(ws, log = console) {
    this.ws = ws;
    this.log = log;
    this.streamSid = null;
    this.callId = null;
    this.messages = [];
    this.transcript = [];
    this.flags = { email: null, callback_time: null, meeting_time: null, do_not_call: false, sms_sent: false, transferred: false };
    this.pendingMarks = new Set();
    this.markSeq = 0;
    this.turn = null;
    this.turnSeq = 0;
    this.chain = Promise.resolve();
    this.usage = { in: 0, out: 0, ttsChars: 0, inboundMs: 0 };
    this.turnLatencies = [];
    this.ended = false;
    this.endAfterSpeech = false;
    this.lastPartialAt = 0;
    this.playedWaiters = [];
    ws.on('message', (raw) => this.onMessage(raw).catch((e) => this.log.error(`[call ${this.callId}] ${e.stack || e.message}`)));
    ws.on('close', () => this.end('ws-closed'));
    ws.on('error', (e) => this.log.warn(`[call ${this.callId}] ws error: ${e.message}`));
  }

  // ── Twilio stream events ─────────────────────────────
  async onMessage(raw) {
    const msg = JSON.parse(raw);
    switch (msg.event) {
      case 'start': return this.begin(msg.start);
      case 'media':
        if (msg.media.track && msg.media.track !== 'inbound') return;
        this.usage.inboundMs += 20;
        this.stt?.write(Buffer.from(msg.media.payload, 'base64'));
        return;
      case 'mark':
        this.pendingMarks.delete(msg.mark?.name);
        if (!this.pendingMarks.size) { const w = this.playedWaiters.splice(0); w.forEach((fn) => fn()); }
        return;
      case 'stop': return this.end('stop');
      default:
    }
  }

  async begin(start) {
    this.streamSid = start.streamSid;
    const p = start.customParameters || {};
    this.callId = Number(p.callId);
    if (!this.callId || !verifyStreamToken(this.callId, p.token)) {
      this.log.warn('[agent] rejected stream with a missing/invalid token');
      this.ws.close(1008, 'invalid token');
      return;
    }
    sessions.set(this.callId, this);
    this.startedAt = Date.now();
    await refreshRemoteConfig(); // pick up keys/models edited in the dialer
    this.ctx = await dialer.context(this.callId);
    const s = this.ctx.settings;
    this.voice = s.voice || undefined;
    this.model = s.model || undefined;
    this.log.info(`[call ${this.callId}] started — ${this.ctx.lead.business || this.ctx.call.to} (${p.direction || 'outbound'}${p.answeredBy ? `, ${p.answeredBy}` : ''})`);
    dialer.event(this.callId, 'status', { text: 'Agent connected', sessionId: this.streamSid });
    this.warmFillers();

    const maxMs = (s.maxCallSeconds || config.defaultMaxCallSeconds) * 1000;
    this.maxTimer = setTimeout(() => this.wrapUp(), maxMs);

    if (String(p.answeredBy || '').startsWith('machine') && s.voicemailAction === 'leave_message') {
      await this.say(s.voicemailMessage);
      await this.waitPlayed(20_000);
      return this.hangup('voicemail left');
    }

    this.stt = createStt();
    this.stt.on('speech', () => { if (sttName() !== 'deepgram') this.bargeIn('voice'); });
    this.stt.on('partial', (text) => this.onPartial(text));
    this.stt.on('utterance', (text) => this.onUtterance(text));
    this.stt.on('error', (e) => this.log.warn(`[call ${this.callId}] STT error: ${e.message}`));

    const lead = this.ctx.lead;
    this.messages.push({
      role: 'system',
      content: `${s.systemPrompt}

You are speaking on a live phone call. Reply in one or two short spoken sentences — no lists, no markdown, no emojis.
Never say you're about to use a tool; just use it. If they talk over you, stop and listen.
Current UK time: ${ukNow()}.
Lead: ${JSON.stringify({ business: lead.business, contact: lead.contactName, city: lead.city, trade: lead.niche, reviews: lead.reviews, rating: lead.rating, previewUrl: lead.previewUrl, email: lead.email })}`,
    });
    const first = s.firstMessage;
    if (p.direction === 'inbound') await this.speakTurn("Hi, you've reached Kanyou AI — I'm Ibrahem's AI assistant. How can I help?");
    else if (first) await this.speakTurn(first);
  }

  // ── Caller speech ────────────────────────────────────
  onPartial(text) {
    if (Date.now() - this.lastPartialAt > 300) {
      this.lastPartialAt = Date.now();
      dialer.event(this.callId, 'transcript_partial', { speaker: 'lead', text });
    }
    if (this.isSpeaking() && text.split(/\s+/).filter(Boolean).length >= config.bargeInMinWords) this.bargeIn('words');
  }

  onUtterance(text) {
    if (this.ended || this.endAfterSpeech) return;
    this.turnEndAt = Date.now();
    this.transcript.push({ role: 'user', text, at: new Date().toISOString() });
    dialer.event(this.callId, 'transcript_final', { speaker: 'lead', text });
    this.log.info(`[call ${this.callId}] lead: ${text}`);
    if (this.isSpeaking()) this.bargeIn('utterance');
    if (this.turn) this.turn.ctrl.abort(); // they added more while we were thinking: start over with everything
    this.messages.push({ role: 'user', content: text });
    this.respond().catch((e) => this.log.error(`[call ${this.callId}] respond: ${e.message}`));
  }

  /** Caller talked over the agent: stop audio now and drop the rest of the reply. */
  bargeIn(why) {
    if (!this.isSpeaking()) return;
    this.send({ event: 'clear', streamSid: this.streamSid });
    this.pendingMarks.clear();
    this.playedWaiters.splice(0).forEach((fn) => fn());
    if (this.turn) { this.turn.ctrl.abort(); this.turn.interrupted = true; }
    this.log.info(`[call ${this.callId}] barge-in (${why})`);
  }

  // ── Replying ─────────────────────────────────────────
  async respond(depth = 0) {
    const turn = { id: ++this.turnSeq, ctrl: new AbortController(), firstAudioAt: null, text: '', tools: [], interrupted: false };
    this.turn = turn;
    const filler = depth === 0 ? setTimeout(() => this.playFiller(turn), config.fillerAfterMs) : null;
    let pending = '';
    const flushSentences = (force = false) => {
      const re = /^(.+?[.!?…])(\s+|$)/s;
      let m;
      while ((m = re.exec(pending)) && (m[2] || force)) {
        this.queueSpeech(m[1].trim(), turn);
        pending = pending.slice(m[0].length);
      }
      if (force && pending.trim()) { this.queueSpeech(pending.trim(), turn); pending = ''; }
      else if (pending.length > 160) { // long clause with no full stop yet: cut at a comma
        const cut = pending.lastIndexOf(', ');
        if (cut > 40) { this.queueSpeech(pending.slice(0, cut + 1).trim(), turn); pending = pending.slice(cut + 2); }
      }
    };
    try {
      const usage = {};
      for await (const ev of streamChat({ messages: this.messages, tools: TOOLS, model: this.model, signal: turn.ctrl.signal, usage })) {
        if (turn.ctrl.signal.aborted) break;
        if (ev.type === 'text') { turn.text += ev.text; pending += ev.text; flushSentences(); }
        if (ev.type === 'tool') turn.tools.push(ev);
      }
      this.usage.in += usage.in || 0;
      this.usage.out += usage.out || 0;
      if (!turn.ctrl.signal.aborted) flushSentences(true);
    } catch (e) {
      if (e.name !== 'AbortError') {
        this.log.error(`[call ${this.callId}] LLM error: ${e.message}`);
        if (!turn.text) this.queueSpeech('Sorry, could you say that again?', turn);
      }
    } finally {
      clearTimeout(filler);
    }
    await this.chain;
    if (turn.ctrl.signal.aborted && !turn.text) return;

    const said = turn.interrupted ? `${turn.text.trim()}…` : turn.text.trim();
    const assistant = { role: 'assistant', content: said || null };
    if (turn.tools.length) assistant.tool_calls = turn.tools.map((t) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args) } }));
    this.messages.push(assistant);
    if (said) {
      this.transcript.push({ role: 'agent', text: said, at: new Date().toISOString() });
      dialer.event(this.callId, 'transcript_final', { speaker: 'agent', text: said });
    }
    if (this.turn === turn) this.turn = null;
    if (!turn.tools.length || turn.interrupted) return;

    let needsReply = false;
    for (const t of turn.tools) {
      const result = await this.runTool(t.name, t.args || {});
      this.messages.push({ role: 'tool', tool_call_id: t.id, content: JSON.stringify(result) });
      if (result.reply) needsReply = true;
    }
    if (this.endAfterSpeech) {
      if (!said) await this.speakTurn('Okay, thanks for your time. Bye!');
      await this.waitPlayed(10_000);
      return this.hangup(this.flags.do_not_call ? 'do not call' : 'conversation finished');
    }
    if (needsReply && !said && depth < 1) await this.respond(depth + 1);
  }

  async runTool(name, args) {
    dialer.event(this.callId, 'tool_call', { text: name.replace(/_/g, ' '), data: args });
    this.log.info(`[call ${this.callId}] tool ${name} ${JSON.stringify(args)}`);
    try {
      switch (name) {
        case 'end_call': this.endAfterSpeech = true; return { ok: true };
        case 'mark_do_not_call': this.flags.do_not_call = true; this.endAfterSpeech = true; return { ok: true };
        case 'record_email': this.flags.email = args.email || null; return { ok: true, reply: true };
        case 'book_callback': this.flags.callback_time = args.time_iso || null; return { ok: true, booked: args.time_iso, reply: true };
        case 'book_meeting': this.flags.meeting_time = args.time_iso || null; return { ok: true, booked: args.time_iso, reply: true };
        case 'send_preview_sms':
          await dialer.sendSms(this.callId);
          this.flags.sms_sent = true;
          return { ok: true, sent: true, reply: true };
        case 'transfer_to_human': {
          await this.waitPlayed(8000);
          const r = await dialer.transfer(this.callId);
          if (r.transferred) { this.flags.transferred = true; return { ok: true, transferred: true }; }
          this.flags.callback_time = r.callbackAt;
          return { ok: true, transferred: false, note: 'Ibrahem is not available right now; a call-back was booked for the next business morning. Tell them.', reply: true };
        }
        default: return { ok: false, error: `unknown tool ${name}` };
      }
    } catch (e) {
      this.log.warn(`[call ${this.callId}] tool ${name} failed: ${e.message}`);
      return { ok: false, error: e.message, reply: true };
    }
  }

  // ── Speaking ─────────────────────────────────────────
  queueSpeech(text, turn) {
    this.chain = this.chain.then(() => this.speakSegment(text, turn)).catch((e) => {
      if (e.name !== 'AbortError') this.log.warn(`[call ${this.callId}] TTS error: ${e.message}`);
    });
  }

  async speakSegment(text, turn) {
    if (turn.ctrl.signal.aborted || this.ended) return;
    this.usage.ttsChars += text.length;
    turn.speaking = true;
    try {
      for await (const chunk of tts(text, { voice: this.voice, signal: turn.ctrl.signal })) {
        if (turn.ctrl.signal.aborted || this.ended) return;
        if (!turn.firstAudioAt) {
          turn.firstAudioAt = Date.now();
          if (this.turnEndAt) {
            const ms = turn.firstAudioAt - this.turnEndAt;
            this.turnLatencies.push(ms);
            latencies.push(ms); if (latencies.length > 100) latencies.shift();
            this.log.info(`[latency] call ${this.callId} turn ${turn.id}: ${ms} ms from end of speech to reply audio`);
            dialer.event(this.callId, 'latency', { data: { ms, turn: turn.id } });
            this.turnEndAt = null;
          }
        }
        this.sendAudio(chunk);
      }
    } finally {
      turn.speaking = false;
    }
    this.sendMark();
  }

  /** Speak a fixed line as an agent turn (first message, goodbyes). */
  async speakTurn(text) {
    const turn = { id: ++this.turnSeq, ctrl: new AbortController(), text };
    this.turn = turn;
    this.queueSpeech(text, turn);
    await this.chain;
    if (this.turn === turn) this.turn = null;
    this.messages.push({ role: 'assistant', content: text });
    this.transcript.push({ role: 'agent', text, at: new Date().toISOString() });
    dialer.event(this.callId, 'transcript_final', { speaker: 'agent', text });
  }

  async say(text) { await this.speakTurn(text); }

  async warmFillers() {
    const key = this.voice || 'default';
    if (fillerCache.has(key)) return;
    fillerCache.set(key, []);
    for (const f of FILLERS) {
      try {
        const parts = [];
        for await (const c of tts(f, { voice: this.voice })) parts.push(c);
        fillerCache.get(key).push(Buffer.concat(parts));
      } catch { /* fillers are optional */ }
    }
  }

  playFiller(turn) {
    if (turn.firstAudioAt || turn.ctrl.signal.aborted || this.isSpeaking()) return;
    const list = fillerCache.get(this.voice || 'default') || [];
    if (!list.length) return;
    this.sendAudio(list[Math.floor(Math.random() * list.length)]);
    this.sendMark();
    if (this.turnEndAt) this.log.info(`[latency] call ${this.callId} turn ${turn.id}: filler at ${Date.now() - this.turnEndAt} ms`);
  }

  sendAudio(buf) {
    for (let i = 0; i < buf.length; i += 3200) { // 400 ms per message
      this.send({ event: 'media', streamSid: this.streamSid, media: { payload: buf.subarray(i, i + 3200).toString('base64') } });
    }
  }

  sendMark() {
    const name = `m${++this.markSeq}`;
    this.pendingMarks.add(name);
    this.send({ event: 'mark', streamSid: this.streamSid, mark: { name } });
  }

  isSpeaking() { return this.pendingMarks.size > 0 || Boolean(this.turn?.speaking); }

  waitPlayed(timeoutMs = 15_000) {
    if (!this.pendingMarks.size) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(resolve, timeoutMs);
      this.playedWaiters.push(() => { clearTimeout(t); resolve(); });
    });
  }

  send(obj) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(obj)); }

  // ── Ending ───────────────────────────────────────────
  async wrapUp() {
    if (this.ended || this.endAfterSpeech) return;
    this.endAfterSpeech = true;
    this.turn?.ctrl.abort();
    await this.speakTurn("I'll let you go — I'll text you the link so you can have a look. Thanks, bye!");
    await this.waitPlayed(10_000);
    this.hangup('max call length');
  }

  async hangup(reason) {
    if (this.hangingUp) return;
    this.hangingUp = true;
    this.log.info(`[call ${this.callId}] hanging up (${reason})`);
    dialer.event(this.callId, 'hangup_requested', { text: reason });
    try { await dialer.hangup(this.callId); } catch (e) { this.log.warn(`[call ${this.callId}] hangup via dialer failed: ${e.message}`); }
    setTimeout(() => { try { this.ws.close(); } catch { /* already closed */ } }, 3000);
  }

  async end(reason) {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.maxTimer);
    this.turn?.ctrl.abort();
    this.stt?.close();
    sessions.delete(this.callId);
    if (!this.callId || !this.ctx) return;
    this.log.info(`[call ${this.callId}] ended (${reason}) after ${Math.round((Date.now() - this.startedAt) / 1000)}s`);
    try { await dialer.result(await this.buildResult()); } catch (e) { this.log.error(`[call ${this.callId}] could not post result: ${e.message}`); }
  }

  async buildResult() {
    const lines = this.transcript.map((t) => `${t.role === 'agent' ? 'Agent' : 'Lead'}: ${t.text}`).join('\n');
    let analysis = {};
    if (this.transcript.some((t) => t.role === 'user')) {
      try {
        const { text, usage } = await complete({
          json: true, model: this.model,
          messages: [
            { role: 'system', content: `You review sales call transcripts. Current UK time: ${ukNow()}. Reply with JSON only: {"summary": one or two sentences, "outcome": one of "interested","meeting_booked","callback","not_interested","voicemail","wrong_number","no_answer", "interested": boolean, "email": string|null, "callback_time": ISO 8601|null, "meeting_time": ISO 8601|null, "do_not_call": boolean}` },
            { role: 'user', content: lines },
          ],
        });
        this.usage.in += usage.in; this.usage.out += usage.out;
        analysis = JSON.parse(text.replace(/^```(json)?|```$/g, '').trim());
      } catch (e) {
        this.log.warn(`[call ${this.callId}] summary failed: ${e.message}`);
      }
    }
    const f = this.flags;
    const c = config.cost;
    const cost = (this.usage.inboundMs / 60000) * c.sttPerMin + (this.usage.in / 1000) * c.llmPer1kIn
      + (this.usage.out / 1000) * c.llmPer1kOut + (this.usage.ttsChars / 1000) * c.ttsPer1kChars;
    return {
      callId: this.callId,
      transcript: this.transcript.map(({ role, text }) => ({ role: role === 'agent' ? 'assistant' : 'user', text })),
      summary: analysis.summary || (this.transcript.length ? 'Call ended.' : 'No conversation.'),
      outcome: f.do_not_call ? 'do_not_call' : f.meeting_time ? 'meeting_booked' : f.callback_time ? 'callback' : analysis.outcome || (this.transcript.some((t) => t.role === 'user') ? null : 'no_answer'),
      interested: analysis.interested ?? (f.sms_sent || Boolean(f.meeting_time)),
      email: f.email || analysis.email || null,
      callback_time: f.callback_time || analysis.callback_time || null,
      meeting_time: f.meeting_time || analysis.meeting_time || null,
      do_not_call: f.do_not_call || Boolean(analysis.do_not_call),
      cost_estimate: Math.round(cost * 10000) / 10000,
      latency_ms: this.turnLatencies,
    };
  }
}
