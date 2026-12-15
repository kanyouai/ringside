// Any OpenAI-compatible chat completions endpoint (OpenRouter, Kimi, vLLM, Ollama, …).
// streamChat() yields { type: 'text', text } and { type: 'tool', id, name, args } events.
import { config } from '../config.js';
import { mockStream, mockComplete } from './mock.js';

const isMock = () => config.llm.baseUrl === 'mock';

const isOpenRouter = () => config.llm.baseUrl.includes('openrouter.ai');

/** Primary model first, then fallbacks, without duplicates. */
export function modelChain(model) {
  return [...new Set([model || config.llm.model, ...config.llm.fallbackModels])];
}

function reasoningField() {
  const effort = config.llm.reasoningEffort;
  if (!effort || effort === 'off') return {};
  // Other OpenAI-compatible servers may reject unknown fields, so only send it to
  // OpenRouter unless LLM_REASONING_EFFORT was set explicitly.
  return isOpenRouter() || config.llm.reasoningExplicit ? { reasoning: { effort } } : {};
}

/**
 * POST to the first model in the chain that answers. Falls through to the next
 * model on HTTP errors or network failures (never after streaming has started).
 */
async function postWithFallback(body, signal, model) {
  let lastErr;
  for (const m of modelChain(model)) {
    try {
      return await postOnce({ ...body, model: m, ...reasoningField() }, signal);
    } catch (e) {
      if (e.name === 'AbortError' || signal?.aborted) throw e;
      if (e.status === 400 && /reason/i.test(e.message) && reasoningField().reasoning) {
        try { return await postOnce({ ...body, model: m }, signal); } catch (e2) { lastErr = e2; continue; }
      }
      lastErr = e;
      console.warn(`[llm] ${m} failed (${e.message.slice(0, 120)}) — trying next model`);
    }
  }
  throw lastErr;
}

async function postOnce(body, signal) {
  const res = await fetch(`${config.llm.baseUrl}/chat/completions`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.llm.apiKey}`,
      'HTTP-Referer': 'https://github.com/kanyouai/ringside', // OpenRouter attribution (ignored elsewhere)
      'X-Title': 'Ringside agent',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw Object.assign(new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`), { status: res.status });
  return res;
}

/** Stream a chat completion. usage: { in, out } is filled in when the stream ends. */
export async function* streamChat({ messages, tools, model, signal, usage = {} }) {
  if (isMock()) { yield* mockStream(messages, tools); return; }
  const res = await postWithFallback({
    messages, tools: tools?.length ? tools : undefined,
    temperature: config.llm.temperature, max_tokens: config.llm.maxTokens,
    stream: true, stream_options: { include_usage: true },
  }, signal, model);

  const calls = new Map(); // index -> { id, name, args }
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      let json;
      try { json = JSON.parse(data); } catch { continue; }
      if (json.usage) { usage.in = json.usage.prompt_tokens || 0; usage.out = json.usage.completion_tokens || 0; }
      const delta = json.choices?.[0]?.delta;
      if (!delta) continue;
      if (delta.content) yield { type: 'text', text: delta.content };
      for (const tc of delta.tool_calls || []) {
        const cur = calls.get(tc.index) || { id: '', name: '', args: '' };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        calls.set(tc.index, cur);
      }
    }
  }
  for (const c of calls.values()) {
    let args = {};
    try { args = c.args ? JSON.parse(c.args) : {}; } catch { /* model sent bad JSON */ }
    yield { type: 'tool', id: c.id || `call_${Math.random().toString(36).slice(2)}`, name: c.name, args };
  }
}

/** Non-streaming completion, used for the end-of-call summary (JSON mode where supported). */
export async function complete({ messages, model, json = false }) {
  if (isMock()) return mockComplete(messages);
  const res = await postWithFallback({
    messages, temperature: 0.1, max_tokens: 500,
    ...(json ? { response_format: { type: 'json_object' } } : {}),
  }, undefined, model);
  const data = await res.json();
  return { text: data.choices?.[0]?.message?.content || '', usage: { in: data.usage?.prompt_tokens || 0, out: data.usage?.completion_tokens || 0 } };
}
