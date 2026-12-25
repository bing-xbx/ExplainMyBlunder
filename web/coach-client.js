// Provider-independent browser transport. Credentials and model selection belong to the server.
const loopback = host => host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
const privateHost = host => loopback(host) || host.endsWith('.localhost') || host.includes(':') ||
  /^(?:0|10|127)\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host) ||
  /^172\.(?:1[6-9]|2\d|3[01])\./.test(host) || /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host);

async function readReply(response) {
  const reader = response.body?.getReader();
  if (!reader) throw Error('The coach returned an empty response.');
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 32768) { await reader.cancel(); throw Error('The coach response was too large.'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const raw = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { raw.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(raw)); }
  catch { throw Error('The coach returned an invalid response.'); }
}

export function createCoachClient(config, {origin, localAvailable = false, transport = fetch} = {}) {
  const page = new URL(origin);
  if (!config || !Array.isArray(config.backends) || !config.backends.length || config.backends.length > 8) throw Error('Invalid coach configuration.');
  const ids = new Set();
  const targets = [];
  for (const entry of config.backends) {
    if (!entry || !/^[a-z][a-z0-9_-]{0,31}$/.test(entry.id) || ids.has(entry.id) ||
      typeof entry.label !== 'string' || !entry.label.trim() || entry.label.length > 60) throw Error('Invalid coach configuration.');
    ids.add(entry.id);
    if (entry.kind === 'local-chat') {
      if (entry.api !== '') throw Error('The local coach must use this local app.');
      if (loopback(page.hostname) && localAvailable) targets.push({...entry, endpoint:page.origin + '/api/chat'});
    } else if (entry.kind === 'position-v1') {
      let endpoint = null;
      if (entry.api !== null) {
        const api = new URL(entry.api);
        const development = loopback(page.hostname) && loopback(api.hostname);
        if (entry.api !== api.origin || api.username || api.password ||
          (api.protocol !== 'https:' && !(development && api.protocol === 'http:')) ||
          (!development && privateHost(api.hostname))) throw Error('Use a public HTTPS coach origin.');
        endpoint = api.origin + '/v1/coach' + (globalThis.embReleaseQuery || '');
      }
      targets.push({...entry, endpoint});
    } else throw Error('Unknown coach protocol.');
  }
  // A local app keeps its local coach unless the person explicitly switches online.
  let selected = targets.find(target => target.kind === 'local-chat') || targets.find(target => target.id === config.default) || null;
  return {
    targets,
    get selected() { return selected; },
    select(id) {
      const target = targets.find(target => target.id === id);
      if (!target) throw Error('This coach is not available in this app.');
      selected = target;
    },
    async send(input) {
      const target = selected;
      if (!target?.endpoint) throw Error('This coach is currently unavailable.');
      const local = target.kind === 'local-chat';
      const {question,context,history,analysis} = input;
      const body = local ? {history,context} : {
        question, fen:context.board_now.fen, you:context.you, engine:analysis.engine, review:analysis.review,
        history:history.slice(-7,-1).map(turn=>({role:turn.role,text:turn.text.slice(0,512)})),
      };
      const raw = JSON.stringify(body);
      if (!raw || new TextEncoder().encode(raw).length > (local ? 65536 : 32768)) throw Error('The question context is too large.');
      const response = await transport(target.endpoint, {method:'POST', credentials:'omit', redirect:'error',
        signal:AbortSignal.timeout(local ? 180000 : 70000),
        headers:{'Content-Type':'application/json', 'X-Api-Level':'1'}, body:raw});
      if (target.verifyReply || (!local && globalThis.embReleaseQuery)) target.verifyReply(response);
      const data = await readReply(response);
      if (!response.ok) throw Error(typeof data.error === 'string' ? data.error.slice(0,512) : 'The coach is temporarily unavailable.');
      if ((!local && data.status !== 'done') || typeof data.reply !== 'string' || !data.reply.trim() ||
        !Array.isArray(data.unchecked || []) || (data.unchecked || []).some(x => typeof x !== 'string')) throw Error('The coach returned an invalid answer.');
      return {reply:data.reply, unchecked:data.unchecked || [], tools:Array.isArray(data.tools) ? data.tools : []};
    },
  };
}
