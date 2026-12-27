const $ = (s) => document.querySelector(s);
/** Build DOM nodes. Text always goes in as text nodes, so user content cannot inject HTML. */
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== false) n.setAttribute(k, v);
  n.append(...kids.flat().filter((k) => k !== null && k !== undefined));
  return n;
};
const store = {
  get() { try { return JSON.parse(localStorage.getItem('krik')); } catch { return null; } },
  set(v) { try { v ? localStorage.setItem('krik', JSON.stringify(v)) : localStorage.removeItem('krik'); } catch { /* private mode */ } },
};

let session = store.get();
let matchId = 'demo';
let socket;
let lastSeq = 0;
let balls = [];
let open = null;
let mine = [];
let generation = 0; // bumps on match switch so stale responses are ignored

async function api(path, body) {
  const res = await fetch(`/api${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body && { 'content-type': 'application/json' }), ...(session && { authorization: `Bearer ${session.token}` }) },
    body: body && JSON.stringify(body),
  }).catch(() => { throw new Error('You appear to be offline'); });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session && !path.startsWith('/auth')) setSession(null);
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

/* ---------- scoreboard and feed ---------- */
const chip = (t) => el('span', { class: `dot ${t === 'W' ? 'W' : t === '4' ? 'b4' : t === '6' ? 'b6' : ''}` }, t);
const label = (b) => (b.wicket ? 'W' : b.extraType === 'wide' ? 'Wd' : b.extraType === 'noball' ? 'Nb' : b.extraType === 'legbye' ? 'Lb' : String(b.runs.total));

function renderScore(s) {
  const box = $('#score');
  box.setAttribute('aria-busy', 'false');
  if (!s) return box.replaceChildren(el('p', { class: 'empty' }, 'This match has not started yet.'));
  box.replaceChildren(...[
    el('p', {}, `${s.battingTeam} · innings ${s.innings}`),
    el('p', { class: 'total' }, `${s.runs}/${s.wickets}`, el('small', {}, `${s.overs} ov · RR ${s.runRate.toFixed(2)}`)),
    s.target === null ? null : el('p', {}, s.result || `Target ${s.target}: need ${s.need} from ${s.ballsLeft} balls`),
    el('p', {}, `${s.striker}* · ${s.nonStriker}`),
    el('div', { class: 'over', 'aria-label': `This over: ${s.thisOver.join(', ')}` }, s.thisOver.map(chip)),
  ].filter(Boolean));
}

const ballItem = (b) => el('li', { 'data-seq': b.seq },
  el('span', { class: 'no' }, `${b.over - 1}.${b.ball}`), chip(label(b)),
  el('span', { class: 'line' }, b.commentary || `${b.bowler} to ${b.striker}`));

function addBall(b) {
  if (b.seq <= lastSeq) return; // duplicate after a reconnect
  lastSeq = b.seq;
  const previous = balls.at(-1);
  balls.push(b);
  if (balls.length > 200) balls.shift();
  $('#feed').prepend(ballItem(b));
  while ($('#feed').children.length > 60) $('#feed').lastChild.remove();
  $('#feed-empty').hidden = true;
  renderScore(b.score);
  setOpen(b.open);
  if (!$('#p-card').hidden) scheduleRefresh();
  // Announce only the big moments so screen readers are not flooded.
  if (b.wicket || b.runs.bat >= 4 || b.overComplete) $('#announce').textContent = `${b.commentary || ''} ${b.score.runs} for ${b.score.wickets}`;
  if (!previous || b.overComplete || b.wicket || previous.innings !== b.innings) scheduleRefresh();
}

let refreshTimer;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { loadCard(); loadMine(); if (!$('#p-board').hidden) loadLeaders(); }, 300);
}

function renderSummary(s) {
  $('#summary').hidden = !s;
  if (s) $('#summary').replaceChildren(el('h2', {}, `Innings summary: ${s.headline}`), el('ul', {}, s.highlights.map((h) => el('li', {}, h))));
}

function renderCard(card) {
  if (!card) return $('#scorecard').replaceChildren(el('p', { class: 'empty' }, 'No scorecard yet.'));
  const table = (title, heads, rows) => el('table', {}, el('caption', {}, title),
    el('thead', {}, el('tr', {}, heads.map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, rows.map((r) => el('tr', {}, r.map((c) => el('td', {}, c))))));
  $('#scorecard').replaceChildren(
    table(`Batting (extras ${card.extras})`, ['Batter', 'R', 'B', '4s', '6s'],
      card.batting.map((b) => [[b.name, el('small', {}, b.out || 'not out')], b.runs, b.balls, b.fours, b.sixes])),
    table('Bowling', ['Bowler', 'O', 'R', 'W'], card.bowling.map((w) => [w.name, w.overs, w.runs, w.wickets])),
  );
}

async function loadCard() {
  const g = generation;
  try { const d = await api(`/matches/${matchId}`); if (g === generation) renderCard(d.scorecard); } catch { /* next over retries */ }
}

/* ---------- predictions and leaderboard ---------- */
function setOpen(next) {
  const changed = JSON.stringify(next) !== JSON.stringify(open);
  open = next;
  if (changed) $('#predict-msg').textContent = '';
  renderPredict();
}

function renderPredict() {
  if (!open) return;
  $('#open-title').textContent = `Innings ${open.innings}, over ${open.over}`;
  const picked = mine.find((p) => p.game === open.game && p.innings === open.innings && p.over === open.over);
  for (const b of document.querySelectorAll('[data-bucket]')) {
    b.setAttribute('aria-pressed', String(picked?.bucket === b.dataset.bucket));
    b.disabled = Boolean(picked);
  }
}

async function loadMine() {
  const g = generation;
  const list = $('#mine');
  if (!session) { mine = []; renderPredict(); return list.replaceChildren(el('li', {}, 'Log in to predict and appear on the leaderboard.')); }
  try {
    const d = await api(`/matches/${matchId}/predictions`);
    if (g !== generation) return;
    mine = d.predictions;
    list.replaceChildren(...(mine.length ? mine.map((p) => el('li', {},
      `Innings ${p.innings}, over ${p.over}: ${p.bucket} — `,
      p.status === 'scored' ? `${p.overRuns} runs, +${p.points} points` : p.status === 'void' ? 'over not bowled' : 'waiting'))
      : [el('li', {}, 'No predictions yet.')]));
    renderPredict();
  } catch (e) { list.replaceChildren(el('li', { class: 'error' }, e.message)); }
}

async function loadLeaders() {
  const g = generation;
  const box = $('#leaders');
  if (!box.children.length) box.replaceChildren(el('p', { class: 'skeleton' }, 'Loading leaderboard…'));
  try {
    const { leaderboard } = await api(`/matches/${matchId}/leaderboard`);
    if (g !== generation) return;
    box.replaceChildren(leaderboard.length ? el('table', {}, el('caption', {}, 'Leaderboard'),
      el('thead', {}, el('tr', {}, ['Fan', 'Exact', 'Played', 'Points'].map((h) => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, leaderboard.map((r) => el('tr', {}, el('td', {}, `${r.rank}. ${r.name}`), el('td', {}, r.exact), el('td', {}, r.predictions), el('td', {}, r.points)))))
      : el('p', { class: 'empty' }, 'No predictions yet. Be the first.'));
  } catch (e) {
    const retry = el('button', { type: 'button' }, 'Try again');
    retry.onclick = loadLeaders;
    box.replaceChildren(el('p', { class: 'error' }, e.message), retry);
  }
}

document.querySelectorAll('[data-bucket]').forEach((button) => button.addEventListener('click', async () => {
  if (!session) return openAuth();
  if (!open) return;
  try {
    await api(`/matches/${matchId}/predictions`, { innings: open.innings, over: open.over, bucket: button.dataset.bucket });
    $('#predict-msg').textContent = 'Locked in.';
  } catch (e) { $('#predict-msg').textContent = e.message; }
  loadMine();
}));

/* ---------- chat and ask ---------- */
const seenChat = new Set();
function addChat(m) {
  if (seenChat.has(m.id)) return;
  seenChat.add(m.id);
  const list = $('#chat');
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  list.append(el('li', {}, el('strong', {}, `${m.name}: `), m.text));
  if (atBottom) list.scrollTop = list.scrollHeight;
  $('#chat-empty').hidden = true;
}
async function loadChat() {
  const g = generation;
  try { const d = await api(`/matches/${matchId}/chat`); if (g === generation) d.messages.forEach(addChat); }
  catch (e) { $('#chat-msg').textContent = e.message; }
}

$('#chat-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (!session) return openAuth();
  const input = $('#chat-text');
  const button = ev.target.querySelector('button');
  button.disabled = true;
  $('#chat-msg').textContent = '';
  try {
    const { message } = await api(`/matches/${matchId}/chat`, { text: input.value });
    addChat(message);
    input.value = '';
  } catch (e) { $('#chat-msg').textContent = e.message; }
  button.disabled = false;
  input.focus();
});

async function askQuestion(question) {
  if (!session) return openAuth();
  const item = el('li', {}, el('strong', {}, question), el('br'), el('span', {}, 'Checking the scorebook…'));
  $('#answers').prepend(item);
  try { item.lastChild.textContent = (await api(`/matches/${matchId}/ask`, { question })).answer; }
  catch (e) { item.lastChild.textContent = e.message; item.lastChild.className = 'error'; }
}
$('#ask-form').addEventListener('submit', (ev) => { ev.preventDefault(); askQuestion($('#ask-text').value.trim()); $('#ask-text').value = ''; });
document.querySelectorAll('.chips button').forEach((b) => b.addEventListener('click', () => askQuestion(b.textContent)));

/* ---------- realtime ---------- */
let retry = 0;
let retryTimer;
function connect() {
  clearTimeout(retryTimer);
  const g = generation;
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?matchId=${matchId}&since=${lastSeq}`);
  socket = ws;
  ws.onopen = () => {
    if (retry) { loadChat(); scheduleRefresh(); }
    retry = 0;
    status('● Live', false);
  };
  ws.onmessage = (ev) => {
    if (g !== generation) return;
    const m = JSON.parse(ev.data);
    if (m.type === 'ball') addBall(m);
    else if (m.type === 'chat') addChat(m);
    else if (m.type === 'commentary') {
      const line = $(`#feed li[data-seq="${m.seq}"] .line`);
      if (line) line.textContent = m.commentary;
    } else if (m.type === 'leaderboard') scheduleRefresh();
    else if (m.type === 'summary') renderSummary(m);
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    status('Connection lost. Reconnecting and catching up…', true);
    retryTimer = setTimeout(connect, Math.min(10000, 500 * 2 ** retry++) * (0.5 + Math.random() / 2));
  };
}
const status = (text, bad) => { $('#conn').textContent = text; $('#conn').classList.toggle('bad', bad); };
addEventListener('offline', () => socket?.close());
addEventListener('online', () => { if (socket?.readyState !== WebSocket.OPEN) connect(); });

async function openMatch(id) {
  generation++;
  const g = generation;
  clearTimeout(retryTimer);
  const old = socket;
  socket = null;
  old?.close();
  matchId = id; lastSeq = 0; balls = []; open = null; mine = []; retry = 0; seenChat.clear();
  for (const s of ['#feed', '#chat', '#answers', '#leaders', '#scorecard']) $(s).replaceChildren();
  $('#feed-empty').hidden = false; $('#chat-empty').hidden = false;
  status('Connecting…', false);
  try {
    const d = await api(`/matches/${id}`);
    if (g !== generation) return;
    renderScore(d.score); renderCard(d.scorecard); renderSummary(d.summary); setOpen(d.open);
    d.balls.forEach(addBall);
    lastSeq = d.lastSeq;
    connect(); loadChat(); loadMine();
  } catch (e) {
    if (g !== generation) return;
    const again = el('button', { type: 'button' }, 'Try again');
    again.onclick = () => openMatch(id);
    $('#score').replaceChildren(el('p', { class: 'error' }, e.message), again);
    status('Not connected', true);
  }
}

/* ---------- auth ---------- */
let signingUp = false;
const openAuth = () => { $('#auth-msg').textContent = ''; $('#auth').showModal(); };
function setSession(s) {
  session = s;
  store.set(s);
  $('#account').textContent = s ? `Log out ${s.user.name}` : 'Log in';
  loadMine();
}
$('#account').addEventListener('click', () => (session ? setSession(null) : openAuth()));
$('#auth-close').addEventListener('click', () => $('#auth').close());
$('#auth-switch').addEventListener('click', () => {
  signingUp = !signingUp;
  $('#auth-title').textContent = signingUp ? 'Create account' : 'Log in';
  $('#auth-switch').textContent = signingUp ? 'Have an account? Log in' : 'New here? Create an account';
  $('#name-row').hidden = !signingUp;
  $('#name-row input').required = signingUp;
});
$('#auth-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const form = Object.fromEntries(new FormData(ev.target));
  try {
    setSession(await api(`/auth/${signingUp ? 'signup' : 'login'}`, form));
    ev.target.reset();
    $('#auth').close();
  } catch (e) { $('#auth-msg').textContent = e.message; }
});

/* ---------- tabs ---------- */
const tabs = [...document.querySelectorAll('[role="tab"]')];
function selectTab(tab) {
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
  }
  if (tab.id === 't-board') loadLeaders();
  if (tab.id === 't-card') loadCard();
}
tabs.forEach((t, i) => {
  t.addEventListener('click', () => selectTab(t));
  t.addEventListener('keydown', (ev) => {
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[ev.key];
    if (next === undefined) return;
    ev.preventDefault();
    const target = tabs[(next + tabs.length) % tabs.length];
    selectTab(target);
    target.focus();
  });
});

$('#match').addEventListener('change', (ev) => openMatch(ev.target.value));
setSession(session);
api('/matches').then(({ matches }) => $('#match').replaceChildren(...matches.map((m) => el('option', { value: m.id }, m.title))))
  .catch(() => $('#match').replaceChildren(el('option', { value: 'demo' }, 'Demo match')));
openMatch(matchId);
