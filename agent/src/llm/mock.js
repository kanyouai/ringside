// Scripted LLM for offline tests (LLM_BASE_URL=mock).
// Reply depends on what the lead said last; it uses tools like a real model would.
export async function* mockStream(messages) {
  const last = [...messages].reverse().find((m) => m.role === 'user')?.content?.toLowerCase() || '';
  const lastTool = messages[messages.length - 1]?.role === 'tool';
  await new Promise((r) => setTimeout(r, 120));
  if (lastTool) { yield { type: 'text', text: 'Done! ' }; yield { type: 'text', text: 'Thanks so much, bye for now.' }; return; }
  if (/don'?t call|stop calling|remove me/.test(last)) {
    yield { type: 'text', text: 'Sorry about that, I won\'t call again. Goodbye.' };
    yield { type: 'tool', id: 't1', name: 'mark_do_not_call', args: {} };
    return;
  }
  if (/yes|send/.test(last)) {
    yield { type: 'text', text: 'Brilliant. ' };
    yield { type: 'text', text: 'I\'ll text the link over now.' };
    yield { type: 'tool', id: 't2', name: 'send_preview_sms', args: {} };
    return;
  }
  if (/bye|thanks/.test(last)) {
    yield { type: 'text', text: 'Take care, bye!' };
    yield { type: 'tool', id: 't3', name: 'end_call', args: { reason: 'finished' } };
    return;
  }
  yield { type: 'text', text: 'No problem. ' };
  yield { type: 'text', text: 'Would you like me to text you the preview link?' };
}

export async function mockComplete(messages) {
  const convo = messages.map((m) => m.content).join(' ').toLowerCase();
  return {
    text: JSON.stringify({
      summary: /send/.test(convo) ? 'Lead asked for the preview link; SMS sent.' : 'Short call.',
      outcome: /won't call again/.test(convo) ? 'not_interested' : /send/.test(convo) ? 'interested' : 'not_interested',
      interested: /send/.test(convo), email: null, callback_time: null, meeting_time: null, do_not_call: false,
    }),
    usage: { in: 300, out: 60 },
  };
}
