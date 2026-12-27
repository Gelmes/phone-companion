// Crewbell's /v1/client/* in peerlink's shapes: shared by the server (server/crewclient.js) and the phone
// (direct.js, a hub paired from the phone). No Node or DOM here: the caller brings the transport and
// the state.
//
// Crewbell keeps everything for the user in one Inbox: questions and FYIs point at a message (ref_id), the
// rest (permission, spawn, proposal, workflow gate) are approvals. The phone shows questions and FYIs as
// messages and the rest as approval cards.
//
//   hub(method, path, body) -> { status, body }   a call to <hub>/v1/client/<path>
//   emit(event, data)        'message' (new), 'update' ({id, state, needs_answer}), 'inbox' (approval list)
//   active()                 whether the hub is reachable now (resync is skipped otherwise)
//   lastId / setLastId(id)   the newest message id seen, kept by the caller
//   onFresh(message)         a new question or task, newer than lastId (the server pushes it)
//   onApprovals(list, first) the approval list changed (first = the first list after connecting)
export const APPROVAL_KINDS = new Set(['permission', 'spawn', 'proposal', 'workflow_gate']);
export const num = (id) => Number(String(id || '').replace(/^\D+/, '')) || 0;

export function createCrewCore({ hub, emit, active, lastId, setLastId, onFresh, onApprovals }) {
  let raw = { items: [], messages: [], all: [] };   // last fetch from the hub (all: every message, for ask threads)
  const byMsg = new Map();                 // message id -> what the phone has
  let approvals = [];
  let seenApprovals = false;
  let syncing = null;

  const names = new Map();                 // agent id -> name, from GET agents (fetched again when an unknown id shows up)
  const nameOf = (agentId) => names.get(agentId) || raw.messages.find((m) => m.from_agent_id === agentId)?.from_name || agentId || 'an agent';

  function toMessage(m, item) {
    const open = item?.status === 'open';
    const question = !!m.expects_reply || item?.kind === 'question';
    const state = question ? (open ? 'open' : item ? (item.status === 'dismissed' ? 'dismissed' : 'answered') : 'open')
      : (open ? 'unread' : 'read');
    return {
      id: m.id, ts: m.ts, from: m.from_agent_id, from_name: m.from_name, text: m.text,
      kind: m.kind === 'task' ? 'task' : question ? 'question' : 'info',
      options: m.options || [], needs_answer: question && open, state,
      default: item?.default || undefined, default_after: item?.default_after || undefined,
      reply_to: m.reply_to, files: m.files, inbox_id: item?.id,
    };
  }
  // An item's ask thread (Reply / ask, Crewbell's POST inbox/{id}/ask): the hub's, or the messages that reply to it.
  const threadOf = (i) => (i.thread || raw.all.filter((m) => m.reply_to === i.id).sort((a, b) => num(a.id) - num(b.id)))
    .map((m) => ({ id: m.id, ts: m.ts, mine: !m.from_agent_id || m.from_agent_id === 'user', who: m.from_name, text: m.text }));
  // A card mirrored from peerlink has no Crewbell agent to ask: the agent still runs in peerlink.
  const askable = (i) => !!i.agent_id && i.agent_id !== 'user' && !i.via_peerlink;
  const toApproval = (i) => ({
    kind: 'approval', id: i.id, who: i.agent_name || nameOf(i.agent_id), title: i.title, text: i.body,
    options: i.options || [], ts: i.created_at, since: i.created_at, crewbell_kind: i.kind, ask: askable(i), thread: threadOf(i),
  });

  async function fetchAll() {
    const [box, feed] = await Promise.all([hub('GET', 'inbox?status=all'), hub('GET', 'messages?limit=200')]);
    if (box.status !== 200 || feed.status !== 200) return false;
    // Oldest first, so lastId only moves forward while we walk the list.
    const mine = (feed.body.messages || []).filter((m) => m.to_kind === 'user').sort((a, b) => num(a.id) - num(b.id));
    raw = { items: box.body.items || [], messages: mine, all: feed.body.messages || [] };
    if (raw.items.some((i) => i.agent_id && i.agent_id !== 'user' && !i.agent_name && !names.has(i.agent_id))) {
      const ag = await hub('GET', 'agents');
      for (const a of ag.body?.agents || []) names.set(a.id, a.canonical_name);
    }
    return true;
  }
  const itemFor = (msgId) => raw.items.find((i) => i.ref_id === msgId && (i.kind === 'question' || i.kind === 'fyi' || i.kind === 'task'));

  // Refetch and tell the phone what changed (new or changed messages, the approvals list).
  function resync() {
    if (syncing || !active()) return syncing;
    syncing = (async () => {
      if (!(await fetchAll())) return;
      for (const m of raw.messages) {
        const x = toMessage(m, itemFor(m.id));
        const was = byMsg.get(m.id);
        byMsg.set(m.id, x);
        if (!was) {
          emit('message', x);
          const fresh = num(m.id) > num(lastId());
          if (fresh) setLastId(m.id);
          if (fresh && (x.needs_answer || x.kind === 'task')) onFresh?.(x, m);
        } else if (was.state !== x.state || was.needs_answer !== x.needs_answer) {
          emit('update', { id: x.id, state: x.state, needs_answer: x.needs_answer });
        }
      }
      const next = raw.items.filter((i) => i.status === 'open' && APPROVAL_KINDS.has(i.kind)).map(toApproval);
      if (JSON.stringify(next) !== JSON.stringify(approvals)) {
        onApprovals?.(next, !seenApprovals);
        approvals = next;
        emit('inbox', approvals);
      }
      seenApprovals = true;
    })().finally(() => { syncing = null; });
    return syncing;
  }

  const resolve = async (itemId, resolution) => {
    const r = await hub('POST', `inbox/${encodeURIComponent(itemId)}/resolve`, { resolution });
    resync();
    return r;
  };
  // A question's answer resolves its Inbox item (Crewbell routes it to the agent). Anything else is a reply
  // to that agent.
  async function answer(id, text) {
    const t = String(text || '').trim();
    if (!t) return { status: 400, body: { error: 'empty answer' } };
    if (!raw.messages.length) await fetchAll();
    const item = itemFor(id);
    if (item && item.status === 'open') return resolve(item.id, t);
    const m = raw.messages.find((x) => x.id === id);
    if (!m) return { status: 404, body: { error: 'no such message' } };
    const r = await hub('POST', 'messages', { to: m.from_agent_id, text: t, reply_to: id });
    resync();
    return r;
  }

  // peerlink's client API paths, translated where Crewbell has them; 501 otherwise.
  async function call(method, p, body) {
    const [route, query = ''] = String(p).split('?');
    const q = new URLSearchParams(query);
    if (route === 'me' && method === 'GET') {
      const r = await hub('GET', 'me');
      return r.status === 200 ? { status: 200, body: { ...r.body, status: 'active', hub: 'crewbell' } } : r;
    }
    if (route === 'inbox' && method === 'GET') {
      await resync();
      return { status: 200, body: { items: approvals } };
    }
    if (route === 'inbox' && method === 'POST') {
      // The phone answers a question as {kind: 'question', id: <message id>, action: 'reply', text}.
      if (body?.kind === 'question') return answer(body.id, body.text);
      const item = raw.items.find((i) => i.id === body?.id);
      if (!item) return { status: 404, body: { error: 'no such inbox item' } };
      const want = body.action === 'reply' ? body.text : body.action;
      const opt = (item.options || []).find((o) => o.toLowerCase().startsWith(String(want || '').toLowerCase()));
      return resolve(item.id, opt || String(want || '').replace(/^./, (c) => c.toUpperCase()));
    }
    const ask = route.match(/^inbox\/([^/]+)\/ask$/);
    if (ask && method === 'POST') {
      const r = await hub('POST', `inbox/${encodeURIComponent(ask[1])}/ask`, { text: String(body?.text || '').trim() });
      resync();
      return r;
    }
    if (route === 'messages' && method === 'GET') {
      await resync();
      const after = num(q.get('after'));
      const list = [...byMsg.values()].filter((m) => !after || num(m.id) > after).sort((a, b) => b.ts - a.ts);
      return { status: 200, body: { messages: list.slice(0, Number(q.get('limit')) || 200) } };
    }
    const m = route.match(/^messages\/([^/]+)\/(read|dismiss)$/);
    if (m && method === 'POST') {
      const item = itemFor(m[1]);
      if (m[2] === 'read' || !item || item.status !== 'open') return { status: 200, body: { ok: true } };
      return resolve(item.id, 'Dismissed');
    }
    if (route === 'send' && method === 'POST') {
      const r = await hub('POST', 'messages', { to: body?.to, text: body?.text });
      resync();
      return r;
    }
    if (route === 'peers' && method === 'GET') {
      const r = await hub('GET', 'agents');
      if (r.status !== 200) return r;
      const peers = (r.body.agents || []).filter((a) => a.status !== 'retired').map((a) => ({
        id: a.id, name: a.canonical_name, cwd: a.cwd, space: a.space, role: a.role, summary: a.summary || a.headline,
        branch: a.branch, model: a.model, effort: a.effort, busy: a.busy, status: a.status,
        live: a.status === 'online' || a.status === 'live', sleeping: a.status === 'sleeping', cli: a.cli_kind, run_style: a.run_style,
        last_activity: a.last_activity_at || 0, busy_since: a.last_activity_at || 0,
      }));
      return { status: 200, body: { peers } };
    }
    if (route === 'tasks' && method === 'GET') return hub('GET', `tasks${query ? `?${query}` : ''}`);
    // Alerts from the hub itself (Web Push): its key (never made by asking: create=0), the phone's key handed over
    // (held until the owner allows it on the hub), and the phone's subscription.
    if (route === 'push/key' && method === 'GET') return hub('GET', 'push/key?create=0');
    if (route === 'push/key' && method === 'POST') return hub('POST', 'push/key', body);
    if (route === 'push/subscribe' && method === 'POST') return hub('POST', 'push/subscribe', body?.subscription || body);
    return { status: 501, body: { error: 'not available on Crewbell yet' } };
  }

  return { resync, answer, call, approvals: () => approvals };
}
