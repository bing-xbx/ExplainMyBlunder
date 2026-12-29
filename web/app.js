// Interactive chess board with game reviews, move explanations and exploratory variations.
// Analysis is provided by the browser core or a compatible local API.
// Variations show the continuation after the played move and the suggested alternative.
import { Chessground } from '/vendor/chessground/chessground.min.js';
import { configure } from '/deployment.js';
import * as account from '/account.js';
import { paidAnalyticsEnabled, trackPaidInteraction } from '/paid-analytics.js';
import { createCoachClient } from '/coach-client.js';
import { gameHighlights, materialOf } from '/highlights.js';
import { mountGameReport } from '/game-report.js';


const GLYPH = { blunder: '??', mistake: '?', inaccuracy: '?!' };
const JUDGE = { blunder: 'Blunder', mistake: 'Mistake', inaccuracy: 'Inaccuracy' };

// The two kinds of wrong (the Python/TS core decides which): your move gives them
// a chance, or a better move was there and you missed it.
const KIND = {
  mine: { allowed: 'Gives them a chance', missed: 'Missed chance', best: 'Top engine move' },
  theirs: { allowed: 'Gives you a chance', missed: 'They missed a chance', best: 'Top engine move' },
};
const kindOf = (card) => card?.kind || 'missed';
// A card is "mine" unless the core marked it as the opponent's move.
const mineOf = (card) => card?.mine !== false;
// What the gap is made of: pieces (material), only the engine's score (positional), or mate.
// Positional is exactly when the card's text says material ends the same (card.evalGap).
const natureOf = (card) => (!card ? null : card.lineA?.mate || card.lineB?.mate || card.lineA?.projectedMate || card.lineB?.projectedMate ? 'mate' : card.lineA?.openCapture || card.lineB?.openCapture ? null : card.evalGap ? 'positional' : 'material');
// The chip for a judged move: its kind, or "explaining…" while the phone still builds the card.
const chipFor = (m, card) => (card ? `<span class="kind kind-${kindOf(card)}${mineOf(card) ? '' : ' theirs'}">${kindLabel(card)}</span>`
  : m.pending ? '<span class="kind pending">explaining…</span>' : '');
const kindLabel = (card, kind) => {
  const k = kind || kindOf(card);
  const nature = k !== 'best' && natureOf(card);
  return KIND[mineOf(card) ? 'mine' : 'theirs'][k] + (nature ? ` (${nature})` : '');
};

const BRUSHES = {
  opponentHighlight: { key: 'oh', color: '#4a9ed4', opacity: 0.85, lineWidth: 10 },
  played: { key: 'pl', color: '#d64545', opacity: 0.85, lineWidth: 10 },
  best: { key: 'bs', color: '#3aa655', opacity: 0.85, lineWidth: 10 },
  next: { key: 'nx', color: '#7c7c7c', opacity: 0.45, lineWidth: 9 },
  hanging: { key: 'hg', color: '#e03131', opacity: 0.9, lineWidth: 6 },
  forked: { key: 'fk', color: '#f08c00', opacity: 0.9, lineWidth: 6 },
  pinned: { key: 'pn', color: '#9c36b5', opacity: 0.85, lineWidth: 8 },
  threat: { key: 'th', color: '#e03131', opacity: 0.7, lineWidth: 8 },
  defender: { key: 'df', color: '#868e96', opacity: 0.75, lineWidth: 7 },
  trapped: { key: 'tp', color: '#e8590c', opacity: 0.9, lineWidth: 6 },
  idea: { key: 'id', color: '#2f9e44', opacity: 0.5, lineWidth: 9 },
  gain: { key: 'gn', color: '#2f9e44', opacity: 0.9, lineWidth: 6 },
};
const TAG_COLORS = {
  hanging: '#e03131', forked: '#f08c00', pinned: '#9c36b5', trapped: '#e8590c', threat: '#e03131',
  defender: '#495057', gain: '#2f9e44', idea: '#2f9e44', lost: '#495057', escape: '#e8590c', feature: '#1864ab',
};
const DEFAULT_BRUSHES = {
  green: { key: 'g', color: '#15781B', opacity: 1, lineWidth: 10 },
  red: { key: 'r', color: '#882020', opacity: 1, lineWidth: 10 },
  blue: { key: 'b', color: '#003088', opacity: 1, lineWidth: 10 },
  yellow: { key: 'y', color: '#e68f00', opacity: 1, lineWidth: 10 },
  paleBlue: { key: 'pb', color: '#003088', opacity: 0.4, lineWidth: 15 },
  paleGreen: { key: 'pg', color: '#15781B', opacity: 0.4, lineWidth: 15 },
  paleRed: { key: 'pr', color: '#882020', opacity: 0.4, lineWidth: 15 },
  paleGrey: { key: 'pgr', color: '#4a4a4a', opacity: 0.35, lineWidth: 15 },
};

const $ = (id) => document.getElementById(id);
let lookupEnabled = false, servicesReady = false;
let lookupNote = $('lookup-message').textContent;
for (const button of document.querySelectorAll('.reload-services')) button.onclick = () => location.reload();
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// Card text, escaped, with the core's **feature terms** in bold.
const rich = (s) => escapeHtml(s).replace(/\*\*(.+?)\*\*/g, '<b class="feat">$1</b>');
const other = (c) => (c === 'white' ? 'black' : 'white');

const state = {
  root: null, node: null, headers: {}, review: null, reviews: [],
  inaccuracies: false, // Settings: also explain inaccuracies (off: they are not shown at all)
  you: null,        // 'white' | 'black' | null: your side, shown at the bottom
  flipped: false,   // the Flip button; kept across every view until a new game is loaded
  compare: null,    // node whose two line endpoints are shown side by side
  analysis: null, seq: 0, abort: null, cache: new Map(),
};

const orientation = () => (state.flipped ? other(state.you || 'white') : state.you || 'white');

const cgConfig = (extra = {}) => ({ drawable: { enabled: true, brushes: { ...DEFAULT_BRUSHES, ...BRUSHES } }, ...extra });
const cg = Chessground($('board'), cgConfig({
  movable: { free: false, showDests: true, events: { after: onUserMove } },
  draggable: { showGhost: true },
  highlight: { lastMove: true, check: true },
  animation: { enabled: true, duration: 200 },
}));
const miniA = Chessground($('cmpA'), cgConfig({ viewOnly: true, coordinates: false }));
const miniB = Chessground($('cmpB'), cgConfig({ viewOnly: true, coordinates: false }));

const backend = { local: null }; // the browser analysis module when a local API is unavailable
// web/config.json: `backend` is the paid service's address (null: none), `upgrade_url` the page
// that sells the paid plan (null: the coach shows "Coming soon").
// `github_url`: the "star us on GitHub" link at the bottom and in About (hidden while null).
// `plans`: the prices shown on the Subscribe buttons (text, e.g. "$5 a month"); `paddle`: for the /pay page.
const appConfig = { backend: null, coach: null, reports: null, upgrade_url: null, github_url: null, plans: null, paddle: null };
let coachClient = null;
let reportUI = null;
// The free app on a phone has no LLM: the chat panel points to the paid coach instead.
const configuredCoach = () => appConfig.coach != null;
const freePlan = () => !!backend.local && !account.enabled() && !configuredCoach();
// With a backend in config.json, a signed-in subscriber's questions go to the paid coach.
const coachMode = () => !!backend.local && account.enabled() && !configuredCoach();

async function chooseBackend() {
  const params = new URLSearchParams(location.search);
  const onPc = ['127.0.0.1', 'localhost'].includes(location.hostname);
  let localAvailable = false;
  if (onPc) {
    try {
      const res = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      localAvailable = res.ok && (res.headers.get('Content-Type') || '').startsWith('application/json');
    } catch (e) { /* no server: run on this device */ }
  }
  const native = localAvailable && params.get('local') !== '1';
  if (!native) backend.local = await import('/core.js');
  // The hosted board, PGN and examples must not wait on online configuration.
  const services = connectServices(onPc, native, localAvailable, params);
  if (onPc) await services;
}

async function connectServices(onPc, native, localAvailable, params) {
  const tier = await configure(appConfig);
  if (!onPc) await appReady;
  // Only dismiss the pending lookup guidance. Preserve other errors and the draft.
  if ($('error').textContent === lookupNote) showError('');
  lookupEnabled = onPc || tier === 'production';
  servicesReady = lookupEnabled || tier === 'test';
  $('paid-analytics-notice').hidden = !paidAnalyticsEnabled();
  $('game-accounts').hidden = $('mygames-refresh').hidden = !lookupEnabled;
  for (const id of ['user','user-cc','autosync','find-games']) $(id).disabled = !lookupEnabled;
  for (const option of $('source').options) option.disabled = option.value !== 'paste' && !lookupEnabled;
  $('lookup-note').hidden = lookupEnabled;
  $('reload-config').hidden = servicesReady;
  if (lookupEnabled) {
    $('input').placeholder = 'Game link, PGN or FEN';
  } else {
    pickSource('paste');
    lookupNote = servicesReady ? 'Online game lookup is unavailable on staging. Try an example or paste a PGN.'
      : 'Online services are unavailable. Try an example or paste a PGN.';
    $('lookup-message').textContent = lookupNote;
    $('coach-message').textContent = 'The online coach is unavailable.';
  }
  $('coach-state').hidden = servicesReady;
  $('chat-body').hidden = !servicesReady;
  for (const button of document.querySelectorAll('.ai-btn')) button.hidden = !servicesReady;
  if (!onPc) {
    renderMyGames();
    if (servicesReady) showVersion();
    if (lookupEnabled) {
      if ($('autosync').checked && ($('user').value.trim() || $('user-cc').value.trim()) && navigator.onLine) startSync();
      if (!state.review || gamesVisible()) refreshLichessGames();
    }
  }
  if (configuredCoach()) {
    try { coachClient = createCoachClient(appConfig.coach, { origin: location.origin, localAvailable }); }
    catch { coachClient = null; }
  }
  renderCoachSelector();
  showSupport();
  const reportsEnabled = appConfig.reports?.enabled === true;
  if (servicesReady) reportUI = mountGameReport({local:native, account, enabled:reportsEnabled,
    anonymous:appConfig.reports?.anonymous===true, api:appConfig.reports?.api, verifyReply:appConfig.reports?.verifyReply,
    ownerPreview:appConfig.reports?.owner_preview===true,
    getReview:()=>state.review, openPlan:()=>account.signedIn()?togglePlan():$('chat-plus-signin').click()});
  await account.init(configuredCoach() && !reportsEnabled ? null : appConfig.backend, renderPlan).catch(() => {});
  if (!configuredCoach() || reportsEnabled) afterCheckout();
  $('plan-wrap').hidden = !account.enabled();
  showPlusCard();
  if (native) return;
  document.body.classList.add('local');
  // Offline support for the installed app; disabled on localhost during development.
  if ('serviceWorker' in navigator && (!onPc || params.get('sw') === '1')) watchForUpdates();
}

// A new version is downloaded whole by the service worker (sw.js), then waits. Ready at launch:
// switch at once, before you start anything. Ready later: a "New version" button switches when you tap it.
async function watchForUpdates() {
  const sw = navigator.serviceWorker;
  let reg;
  try { reg = await sw.register('/sw.js'); } catch (e) { return; }
  const hadController = !!sw.controller;
  let reloading = false;
  // Taking control can reload the document after the new cache is already ready.
  sw.addEventListener('controllerchange', () => {
    if (hadController && !reloading) { reloading = true; location.reload(); }
  });
  const offer = (worker) => {
    const btn = $('update');
    btn.hidden = false;
    btn.onclick = () => { btn.disabled = true; worker.postMessage('activate'); };
  };
  const waitInstalled = (worker) => worker.addEventListener('statechange', () => {
    if (worker.state === 'installed' && sw.controller) offer(worker);
  });
  if (reg.waiting && sw.controller) reg.waiting.postMessage('activate'); // downloaded last time: switch now
  else if (reg.installing) waitInstalled(reg.installing);
  reg.addEventListener('updatefound', () => waitInstalled(reg.installing));
  // An installed app on a phone can stay suspended for days; look for a new version when it comes back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') reg.update().catch(() => {});
  });
}

async function api(path, body = {}, signal) {
  if (backend.local) return backend.local.localApi(path, body, signal);
  const res = await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
// An error stays until your next tap or key press, so it never sticks to an unrelated view.
let errorShown = false;
function showError(msg) {
  $('error').textContent = msg || '';
  errorShown = !!msg;
}
for (const ev of ['pointerdown', 'keydown']) {
  document.addEventListener(ev, () => { if (errorShown) showError(''); }, true); // fires before the action's own error
}

// ---------- the move tree ----------

function makeNode(rec, parent, kind, extra = {}) {
  const n = { rec, parent, children: [], kind, ...extra };
  if (parent) parent.children.push(n);
  return n;
}

const gameChild = (n) => n.children.find((c) => c.kind === 'game');
const isVariation = (n) => n.kind !== 'game';
const showMistakes = () => $('show-mistakes').checked;
const shownJudgement = judgement => (judgement !== 'mistake' || showMistakes())
  && (judgement !== 'inaccuracy' || state.inaccuracies);
const visibleMoment = node => node.kind === 'game' && !shownJudgement(node.moment?.judgement) ? null : node.moment;

function mainline() {
  const out = [];
  for (let n = state.root; n; n = gameChild(n)) out.push(n);
  return out;
}

function nearestGameNode(n) {
  while (n && isVariation(n)) n = n.parent;
  return n || state.root;
}

function addLine(parent, plies, kind, line, firstK) {
  let p = parent, first = null;
  plies.forEach((rec, j) => {
    p = makeNode(rec, p, kind, { line, k: firstK + j }); // k: 1-based ply number within the line
    first = first || p;
  });
  return first;
}

// A judged move gets its explanation: Line A minus its first move (which IS this move)
// continues from it; Line B is an alternative to it, from the same position.
function attachCard(node, moment) {
  const card = moment.card;
  node.moment = moment;
  node.card = card;
  const a = [...card.lineA.plies, ...card.lineA.extra];
  const b = [...card.lineB.plies, ...card.lineB.extra];
  node.annot = a[0];                 // what this move does, drawn on the position after it
  node.parent.preAnnot = card.start; // e.g. the threat you ignored, drawn before it
  node.afterLine = addLine(node, a.slice(1), 'after', card.lineA, 2);
  node.bestLine = addLine(node.parent, b, 'best', card.lineB, 1);
  const passLine = { end: 2, cashed: null };
  // "Imagine they skip a move": the best move's threat, from the position after the best move.
  if (card.passes?.idea && node.bestLine) node.ideaPass = addLine(node.bestLine, card.passes.idea, 'pass', passLine, 1);
  // "Imagine you skip a move": what they already threatened before your move. Left out when
  // their reply in the line after your move is that very threat: the line already shows it.
  const threat = card.passes?.threat;
  const repeats = threat && a[1] && a[1].uci === threat[threat.length - 1].uci;
  if (threat && !repeats) node.threatPass = addLine(node.parent, card.passes.threat, 'pass', passLine, 1);
  for (const n of [node.afterLine, node.bestLine, node.ideaPass, node.threatPass]) if (n) n.cardOwner = node;
}

function buildTree(records, review) {
  const root = makeNode(records[0], null, 'game');
  const nodes = [root];
  for (let i = 1; i < records.length; i++) nodes.push(makeNode(records[i], nodes[i - 1], 'game'));
  for (const m of review?.moments || []) {
    const n = nodes[m.index];
    if (!n) continue;
    if (m.judgement === 'inaccuracy' && !state.inaccuracies) continue;
    if (m.card) attachCard(n, m);
    else n.moment = m;
  }
  if (review) markHighlights(nodes, review);
  return root;
}

function markHighlights(nodes, review) {
  for (const node of nodes) node.highlight = null;
  for (const item of gameHighlights(nodes.map(node => node.rec), review.moments || [])) {
    if (item.kind === 'material_reply' && !$('show-highlights').checked) continue;
    nodes[item.ply].highlight = item;
  }
}

function cardOwnerOf(node) {
  for (let n = node; n; n = n.parent) if (n.cardOwner) return n.cardOwner;
  return null;
}

// ---------- loading ----------

// Your side in a game: either of your names (Lichess, chess.com) as White or Black.
function sideOf(headers, user) {
  for (const name of [user, $('user-cc').value.trim()]) {
    if (!name) continue;
    const u = name.toLowerCase();
    if ((headers.White || '').toLowerCase() === u) return 'white';
    if ((headers.Black || '').toLowerCase() === u) return 'black';
  }
  return null;
}

function setGame(records, headers, review = null, example = null) {
  $('example-guide').hidden = !example;
  if (!example && new URLSearchParams(location.search).has('example')) {
    const url = new URL(location.href);
    url.searchParams.delete('example');
    history.replaceState(null, '', url);
  }
  state.headers = headers || {};
  state.review = review;
  state.you = review?.you || sideOf(state.headers, $('user').value.trim());
  state.flipped = false; // a new game starts with your side at the bottom
  state.compare = null;
  state.root = buildTree(records, review);
  resetChat();
  renderMoments();
  show(state.root); // always start from the first move, like Lichess
  publishReviewState();
}

// Optional same-page extensions can follow a reviewed game and navigate its board.
function publishReviewState() {
  document.dispatchEvent(new CustomEvent('review-state', { detail: { id: state.review?.id || null, side: state.you } }));
}
document.addEventListener('review-state-request', publishReviewState);
document.addEventListener('review-navigate', ({ detail }) => {
  if (detail?.id !== state.review?.id || !Number.isInteger(detail.ply)) return;
  const node = mainline()[detail.ply];
  if (!node) return;
  if (['white', 'black'].includes(detail.side)) { state.you = detail.side; state.flipped = false; renderMoments(); }
  show(node);
});

// Public examples use the same review renderer as a player's game. They are
// held in memory: opening a demo never imports or replaces a saved review.
async function openExample(slug) {
  const response = await fetch('/examples/catalog.json');
  if (!response.ok) throw new Error('The example list could not load.');
  const examples = await response.json();
  const example = examples.find((item) => item.slug === slug);
  if (!example || !/^[a-z0-9-]+$/.test(example.slug)) throw new Error('That example was not found.');
  const result = await fetch('/examples/' + example.slug + '/review.json');
  if (!result.ok) throw new Error('The example review could not load.');
  const review = await result.json();
  const core = backend.local || await import('/core.js');
  if (!core.isSafeReview(review) || !review.moments.some((m) => m.index === example.ply && m.card)) {
    throw new Error('This example review is not valid.');
  }
  setGame(review.records, review.headers, review, example);
  $('example-title').textContent = example.title;
  $('example-instructions').textContent = example.guide;
  show(mainline()[example.ply]);
}

// A pasted Lichess or chess.com link becomes the game's PGN; anything else is used as pasted.
async function pastedGame(text) {
  const core = backend.local || await import('/core.js');
  const link = core.parseGameLink(text);
  if (!link) {
    if (core.looksLikeUrl(text)) throw new Error('That link is not a Lichess or chess.com game.');
    return text;
  }
  if (!lookupEnabled) throw Error(lookupNote);
  setProgress(`Fetching the game from ${link.site === 'lichess' ? 'Lichess' : 'chess.com'}…`);
  try {
    return await core.pgnFromLink(link, [$('user-cc').value.trim()]);
  } finally {
    setProgress('');
  }
}

// Which of your usernames plays in this game (so "you" is the right side), else the first one.
function yourNameIn(pgn) {
  const names = [$('user').value.trim(), $('user-cc').value.trim()].filter(Boolean);
  const players = [/\[White "([^"]*)"\]/.exec(pgn)?.[1], /\[Black "([^"]*)"\]/.exec(pgn)?.[1]].map((x) => (x || '').toLowerCase());
  return names.find((n) => players.includes(n.toLowerCase())) || names[0] || '';
}

async function load(text) {
  showError('');
  try {
    text = await pastedGame(text.trim());
    const data = await api('/api/load', { text });
    setGame(data.records, data.headers);
  } catch (e) { showError(e.message); }
}

// ---------- explanations arriving (phone: built after the moves are judged) ----------

const cards = { id: null, version: -1, timer: null };

function watchCards(review) {
  clearTimeout(cards.timer);
  cards.id = review?.id ?? null;
  cards.version = -1;
  if (!backend.local || !review?.moments?.some((m) => m.pending)) return;
  const tick = async () => {
    if (cards.id !== review.id || state.review?.id !== review.id) return;
    let st;
    try { st = await api('/api/cards/status', { id: review.id }); } catch (e) { return; }
    if (cards.version !== -1 && st.version !== cards.version) await mergeCards(review.id);
    cards.version = st.version;
    if (st.pending.length) cards.timer = setTimeout(tick, 1500);
    else if (state.review?.moments?.some((m) => m.pending)) await mergeCards(review.id);
  };
  tick();
}

// Attach the cards that arrived to the moves already on screen, without moving the board.
async function mergeCards(id) {
  let r;
  try { r = await api('/api/review', { id }); } catch (e) { return; }
  if (state.review?.id !== id) return;
  const main = mainline();
  for (const m of r.moments) {
    const n = main[m.index];
    if (!n) continue;
    if (m.card && !n.card) attachCard(n, m);
    else n.moment = m;
  }
  state.review = r;
  refreshAnnotations(main);
}

function refreshAnnotations(main) {
  markHighlights(main, state.review);
  if (!state.compare) renderContext();
  renderMoments();
  renderMoves();
  renderExplain();
  if (!state.compare) {
    renderCaption();
    cg.setAutoShapes(shapesFor(state.node));
  }
}

// You are looking at a judged move whose explanation is not ready: build that one next.
function askForCard(node) {
  const m = node?.moment;
  if (backend.local && m?.pending && state.review) api('/api/cards/first', { id: state.review.id, index: m.index }).catch(() => {});
}

async function openReview(id, ply = 0) {
  // No showError(''): this also runs when a background review finishes, and must not hide
  // an unrelated error you just got. Errors clear on your next tap instead.
  try {
    // a game reviewed before "Also explain inaccuracies" was on gets them queued now
    if (state.inaccuracies && backend.local) await api('/api/cards/inaccuracies', { id }).catch(() => {});
    const r = await api('/api/review', { id });
    setGame(r.records, r.headers, r);
    if (Number.isSafeInteger(ply) && ply > 0 && ply < r.records.length) show(mainline()[ply]);
    renderGameList();
    watchCards(r);
  } catch (e) { showError(e.message); }
}

async function refreshReviews(selectId) {
  try {
    const { reviews } = await api('/api/reviews');
    state.reviews = reviews;
    renderMyGames();
    return reviews;
  } catch (e) { return []; /* the list is a convenience */ }
}

// ---------- saved game accounts and automatic review ----------

let autoOpened = null; // the review opened automatically at start, if the user is still on it

async function saveSettings(changes) {
  try {
    const cfg = await api('/api/settings/save', changes);
    const changed = useRecentAccounts(cfg);
    if (changed && !('lichess_user' in changes) && gamesVisible()) refreshLichessGames();
    showError('');
    return cfg;
  } catch (e) { showError(e.message); return null; }
}

// The bar in the header: a fraction 0..1 (null hides the bar) and what is being waited for.
function setProgress(text, fraction = null) {
  $('progress').textContent = text || '';
  const bar = $('progress-bar');
  bar.hidden = fraction === null || !text;
  bar.firstElementChild.style.width = `${Math.round(Math.max(0, Math.min(1, fraction ?? 0)) * 100)}%`;
}

function watchSync(job) {
  const status = $('progress');
  const tick = async () => {
    let s;
    try { s = await api('/api/review/status', { job }); } catch (e) { setProgress(''); return; }
    if (s.state === 'queued' || s.state === 'running') {
      if (s.stage === 'review' && s.total) {
        const game = Math.min(s.done + 1, s.total);
        const within = s.positions ? s.positions.done / s.positions.total : 0;
        setProgress(`Judging your new game${s.total > 1 ? `s: ${game} of ${s.total}` : ''}` +
          (s.positions ? `, move ${s.positions.done} of ${s.positions.total}` : '') + '…', (s.done + within) / s.total);
      } else {
        setProgress('Looking for your new games…', 0);
      }
      setTimeout(tick, 1000);
      return;
    }
    setProgress('');
    if (s.state === 'error') { showError('Sync failed: ' + s.error); return; }
    const reviews = await refreshReviews();
    refreshLichessGames(false);
    if (!s.new?.length) {
      status.textContent = 'Up to date: no new games.';
      setTimeout(() => { if (status.textContent.startsWith('Up to date')) status.textContent = ''; }, 6000);
      return;
    }
    status.textContent = `${s.new.length} new game${s.new.length > 1 ? 's' : ''} reviewed.`;
    // Open the newest one, unless you have moved on to something else meanwhile.
    const stillOnAuto = autoOpened === null ? state.review === null : state.review?.id === autoOpened;
    if (stillOnAuto && reviews.length) openReview(reviews[0].id);
  };
  tick();
}

async function startSync() {
  if (!lookupEnabled) return;
  try {
    const { job } = await api('/api/sync/start', { automatic: true, version: recent.version });
    watchSync(job);
  } catch (e) { showError(e.message); }
}

// Which site a game is from: the core gives it; older lists fall back to the id.
const siteOf = (r) => r.site || (String(r.id).startsWith('chesscom-') ? 'chess.com' : 'Lichess');

// The header's popovers: one open at a time, closed by a click outside or Escape.
const POPOVERS = { examples: 'examples-btn', look: 'look-btn', settings: 'settings-btn' };
function togglePopover(name, open = $(name).hidden) {
  for (const [id, button] of Object.entries(POPOVERS)) {
    const show = id === name && open;
    $(id).hidden = !show;
    $(button).setAttribute('aria-expanded', String(show));
  }
}
for (const [id, button] of Object.entries(POPOVERS)) {
  if (id !== 'settings') $(button).onclick = () => togglePopover(id);
}
document.addEventListener('pointerdown', (e) => {
  for (const [id, button] of Object.entries(POPOVERS)) {
    if (!$(id).hidden && !$(id).contains(e.target) && !$(button).contains(e.target)) togglePopover(id, false);
  }
  // On wide screens the game report opens over the page, like a popover.
  if (!compact.matches && document.body.dataset.sheet === 'report' &&
      !$('game-report')?.contains(e.target) && !$('report-btn').contains(e.target)) setSheet('explain');
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const open = Object.keys(POPOVERS).find((id) => !$(id).hidden);
  if (open) { togglePopover(open, false); $(POPOVERS[open]).focus(); }
  else if (!compact.matches && document.body.dataset.sheet === 'report') { setSheet('explain'); $('report-btn').focus(); }
});

function toggleSettings(open = $('settings').hidden) {
  if (open) for (const id of ['user', 'user-cc']) $(`set-${id}`).value = $(id).value;
  togglePopover('settings', open);
}

// The field beside "Lichess / chess.com / Paste a game". Both usernames stay saved, whichever shows.
function pickSource(value) {
  $('source').value = value;
  $('user').hidden = value !== 'lichess';
  $('user-cc').hidden = value !== 'chesscom';
  $('account-form').hidden = value === 'paste';
  $('loader').hidden = value !== 'paste';
}
$('source').onchange = (e) => {
  pickSource(e.target.value);
  $({ lichess: 'user', chesscom: 'user-cc', paste: 'input' }[e.target.value]).focus();
};

// The one games list (beside the board; on narrow screens the Games tab).
function renderGameList() {
  renderMyGames();
}

async function init() {
  setSheet('explain');
  placeControls();
  await chooseBackend();
  let cfg = { lichess_user: null, auto_sync: false };
  try { cfg = await api('/api/settings', lookupEnabled ? {} : { skipSync:true }); } catch (e) { /* older server: no settings */ }
  useRecentAccounts(cfg);
  $('user').value = cfg.lichess_user || localStorage.getItem('user') || '';
  $('user-cc').value = cfg.chesscom_user || localStorage.getItem('userCc') || '';
  const hasAccounts = !!($('user').value.trim() || $('user-cc').value.trim());
  if ($('source').value !== 'paste') pickSource($('user-cc').value.trim() && !$('user').value.trim() ? 'chesscom' : 'lichess');
  $('auto-review-option').hidden = !hasAccounts;
  $('find-games').disabled = !lookupEnabled;
  $('autosync').checked = !!cfg.auto_sync;
  state.inaccuracies = !!cfg.explain_inaccuracies;
  $('inaccuracies').checked = state.inaccuracies;
  $('inaccuracies-label').hidden = !backend.local; // a compatible local API may only explain blunders and mistakes
  showVersion();
  const reviews = await refreshReviews();
  const exampleSlug = new URLSearchParams(location.search).get('example');
  if (exampleSlug !== null) {
    try { await openExample(exampleSlug); }
    catch (e) {
      await load('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
      showError(e.message);
    }
    return;
  }
  const link = new URLSearchParams(location.search);
  if (link.has('review') && reviews.some(r => r.id === link.get('review'))) {
    await openReview(link.get('review'), Number(link.get('ply')));
    return;
  }
  // On a machine set up for one player, open their latest reviewed game straight away.
  const names = [cfg.lichess_user, cfg.chesscom_user].filter(Boolean).map((n) => n.toLowerCase());
  const mine = names.length && reviews.filter((r) => [r.white, r.black].some((n) => names.includes((n || '').toLowerCase())));
  if (mine && mine.length) {
    autoOpened = mine[0].id;
    await openReview(mine[0].id);
  } else {
    await load('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  }
  if (cfg.syncJob) watchSync(cfg.syncJob); // started by the server at launch
  refreshLichessGames();
}

// One button for what you pasted: a game is reviewed; a position (no moves) is shown to explore,
// since there is nothing to review. "or just show it" puts a game on the board without reviewing.
async function startReview() {
  showError('');
  let text = $('input').value.trim();
  if (!text && !lookupEnabled) { showError(lookupNote); return; }
  if (!text) { showError('Paste a game link or a PGN to review, or a position (FEN) to explore.'); return; }
  try {
    text = await pastedGame(text);
    const user = yourNameIn(text);
    const data = await api('/api/load', { text });
    if (data.records.length <= 1) { setGame(data.records, data.headers); return; }
    const { job } = await api('/api/review/start', { text, user });
    watchReview(job);
  } catch (e) { showError(e.message); }
}

// One review job: progress while the moves are judged, then open the game (explanations follow).
function watchReview(job) {
  setProgress('Reviewing…', 0);
  const poll = async () => {
    let s;
    try { s = await api('/api/review/status', { job }); } catch (e) { setProgress(''); showError(e.message); return; }
    if (s.state === 'done') {
      setProgress('');
      await refreshReviews(s.id);
      refreshLichessGames(false);
      openReview(s.id);
    } else if (s.state === 'error') {
      setProgress('');
      showError('Review failed: ' + s.error);
    } else {
      setProgress(s.total ? `Judging the moves: ${s.done} of ${s.total}…` : 'Reviewing…', s.total ? s.done / s.total : 0);
      setTimeout(poll, 800);
    }
  };
  poll();
}

// ---------- one games list: your recent online games, then your other reviews ----------

// Your recent Lichess and chess.com games (phone), fetched when you have a username.
let submission = 0;
const gamesVisible = () => !compact.matches || document.body.dataset.sheet === 'games';
const emptyList = (accounts, version) => ({ accounts, version, games: [], errors: [], loaded: false, offline: false });
let recent = emptyList([null, null], 0);

function savedNames() {
  return recent.accounts.map((name, i) => name && (i ? 'chess.com ' : 'Lichess ') + name).filter(Boolean).join(' and ');
}

function useRecentAccounts(cfg) {
  const accounts = [cfg.lichess_user || null, cfg.chesscom_user || null];
  const version = cfg.accountVersion ?? 0;
  $('autosync').checked = !!cfg.auto_sync;
  if (version === recent.version && accounts.every((name, i) => name === recent.accounts[i])) return false;
  const inputs = [$('user'), $('user-cc')];
  // Keep the whole draft together when either field has been edited.
  const clean = inputs.every((e, i) => e.value === (recent.accounts[i] || ''));
  if (clean) inputs.forEach((e, i) => { e.value = accounts[i] || ''; });
  recent = emptyList(accounts, version);
  picked.clear();
  $('account-status').textContent = '';
  renderMyGames();
  return true;
}

async function readAccounts() {
  try { return useRecentAccounts(await api('/api/recent/settings')); }
  catch {
    recent = emptyList([null, null], -1);
    picked.clear();
    $('account-status').textContent = 'Could not read saved accounts. Reload to try again.';
    renderMyGames();
    return false;
  }
}

async function checkAccounts() {
  if (lookupEnabled && backend.local && await readAccounts() && gamesVisible()) refreshLichessGames();
}
window.addEventListener('focus', checkAccounts);
window.addEventListener('pageshow', checkAccounts);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkAccounts(); });

async function refreshLichessGames(force = true) {
  if (!lookupEnabled || !backend.local) return;
  await readAccounts();
  if (!recent.accounts.some(Boolean) || (!force && !recent.loaded)) return;
  if (recent.pending) return recent.pending;
  const owner = recent;
  owner.pending = (async () => {
    let result;
    try { result = await api('/api/recent/games', { max: 20, accounts: owner.accounts, version: owner.version }); }
    catch { /* Verify ownership before displaying an error. */ }
    if (owner !== recent) return;
    const changed = await readAccounts();
    if (owner !== recent) {
      if (changed && gamesVisible()) refreshLichessGames();
      return;
    }
    owner.pending = null;
    if (result) Object.assign(owner, result, { loaded: true, offline: false });
    else owner.offline = true;
    renderGamesSelect();
  })();
  renderGamesSelect();
  return owner.pending;
}

function renderGamesSelect() {
  renderMyGames();
}

// ---------- showing a position ----------

function moveNumber(plyAfter) {
  const p = plyAfter - 1;
  return { n: Math.floor(p / 2) + 1, white: p % 2 === 0 };
}
const moveLabel = (rec, force) => {
  const { n, white } = moveNumber(rec.ply);
  return white ? `${n}. ` : force ? `${n}… ` : '';
};

function show(node) {
  state.node = node;
  const list = $('moments-body');
  list.querySelector('[aria-current="true"]')?.setAttribute('aria-current', 'false');
  if (node.kind === 'game') list.querySelector(`[data-ply="${node.rec.ply}"]`)?.setAttribute('aria-current', 'true');
  askForCard(node.moment ? node : cardOwnerOf(node));
  state.compare = null;
  const rec = node.rec;
  $('compare').hidden = true;
  if ($('board').hidden) {
    $('board').hidden = false;
    cg.redrawAll(); // it measured 0 wide while Compare hid it; arrows need the real size
  }
  cg.set({
    fen: rec.fen, orientation: orientation(), turnColor: rec.turn,
    lastMove: rec.lastMove || undefined, check: rec.check,
    movable: { color: rec.outcome ? undefined : rec.turn, dests: new Map(Object.entries(rec.dests || {})) },
  });
  cg.setAutoShapes(shapesFor(node));
  renderPlayers();
  renderContext();
  renderCaption();
  renderMoves();
  renderExplain();
  $('to-game').hidden = !isVariation(node);
  requestAnalysis(rec.fen);
}

function annotationsOf(node) {
  if (node.kind === 'game' || node.kind === 'user') {
    const items = [];
    if (node.annot && visibleMoment(node)) items.push(node.annot);
    if (node.preAnnot && node.children.some(c => c.card && c.card.start === node.preAnnot && visibleMoment(c))) items.push(node.preAnnot);
    return items;
  }
  return [node.rec];
}

function shapesFor(node) {
  const shapes = [];
  const tagsOn = {};
  // A judged move: the best move instead, as a green arrow (the highlighted squares already show the move played).
  const m = visibleMoment(node);
  if (m && (node.kind === 'game' || node.kind === 'user') && m.best && !m.isBest) {
    shapes.push({ orig: m.best.slice(0, 2), dest: m.best.slice(2, 4), brush: 'best' });
  }
  if (node.highlight?.kind === 'material_reply' && node.rec.lastMove) {
    const [orig, dest] = node.rec.lastMove;
    shapes.push({ orig, dest, brush: state.you && node.highlight.color !== state.you ? 'opponentHighlight' : 'best' });
  }
  const untagged = [];
  for (const src of annotationsOf(node)) {
    for (const ar of src.arrows || []) {
      shapes.push({ orig: ar.from, dest: ar.to, brush: BRUSHES[ar.kind] ? ar.kind : 'threat' });
      if (ar.kind === 'threat') untagged.push(ar.to);
    }
    for (const an of src.annotations || []) {
      if (BRUSHES[an.kind]) shapes.push({ orig: an.square, brush: an.kind });
      if (an.label) {
        const i = (tagsOn[an.square] = (tagsOn[an.square] ?? -1) + 1);
        shapes.push({ orig: an.square, customSvg: { html: tagSvg(an.label, TAG_COLORS[an.kind] || '#495057', i) } });
      }
    }
  }
  // "This piece now attacks that one": say so on the target, unless it already has a tag.
  for (const sq of new Set(untagged)) {
    if (tagsOn[sq] === undefined) shapes.push({ orig: sq, customSvg: { html: tagSvg('attacks', TAG_COLORS.threat, (tagsOn[sq] = 0)) } });
  }
  if (node.kind === 'after' || node.kind === 'best' || node.kind === 'pass') {
    const next = node.children[0];
    if (next?.rec.lastMove) shapes.push({ orig: next.rec.lastMove[0], dest: next.rec.lastMove[1], brush: 'next' });
  }
  return shapes;
}

function tagSvg(text, color, row = 0) {
  // Drawn in the square's 100x100 box: a small badge along the top edge (row 0), then below.
  const t = escapeHtml(text).slice(0, 14);
  const w = Math.min(98, 12 + t.length * 9.5);
  const y = 1 + row * 27;
  return `<g><rect x="1" y="${y}" rx="7" width="${w}" height="24" fill="${color}" opacity="0.95"/>` +
    `<text x="7" y="${y + 18}" font-size="17" font-family="Source Sans 3, sans-serif" font-weight="600" fill="#fff">${t}</text></g>`;
}

// The two names beside the board, in the order they sit at it, and what game this is.
function renderPlayers() {
  const rec = state.node.rec;
  const mat = materialOf(rec);
  const h = state.headers;
  const bar = (color) => {
    const name = h[color === 'white' ? 'White' : 'Black'];
    const elo = h[color === 'white' ? 'WhiteElo' : 'BlackElo'];
    const lead = mat[color] - mat[other(color)];
    const notes = [
      elo && elo !== '?' ? `<span>${escapeHtml(elo)}</span>` : '',
      state.you === color ? '<span class="you">you</span>' : '',
      rec.turn === color && !rec.outcome ? '<span class="to-move">to move</span>' : '',
      lead > 0 ? `<span class="lead" title="material lead">+${lead}</span>` : '',
    ].filter(Boolean).join(' ');
    return `<b>${escapeHtml(name && name !== '?' ? name : color === 'white' ? 'White' : 'Black')}</b> ` +
      `<span class="notes"><span class="dot ${color}" title="${color}"></span>${notes}</span>`;
  };
  const bottom = orientation();
  $('player-bottom').innerHTML = bar(bottom);
  $('player-top').innerHTML = bar(other(bottom));
  $('game-info').textContent = gameInfo(h);
}

// "21 June 1851" from a PGN date; only the year when the day is unknown (or 1 January, which old games use for that).
function gameDate(text) {
  const [year, month, day] = String(text || '').split(/[ T]/)[0].split('.');
  if (!/^\d{4}$/.test(year)) return '';
  if (!/^\d\d$/.test(month) || !/^\d\d$/.test(day) || `${month}.${day}` === '01.01') return year;
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

// "The Evergreen Game, Berlin 1852, White won", from whichever headers the game has.
function gameInfo(h) {
  const known = (x) => (x && !/^[?.\s-]*$/.test(x) && !/^https?:/.test(x) ? x : '');
  const date = gameDate(h.Date || h.UTCDate);
  const site = known(h.Site);
  const place = site && site !== h.Event && !/lichess|chess\.com/i.test(site) ? site : '';
  const result = { '1-0': 'White won', '0-1': 'Black won', '1/2-1/2': 'Draw' }[h.Result] || '';
  return [known(h.Event), [place, date].filter(Boolean).join(' '), result].filter(Boolean).join(', ');
}

function lineTitle(node) {
  const owner = cardOwnerOf(node);
  if (node.kind === 'after' && owner) return `Best play after ${mineOf(owner.card) ? 'your' : 'their'} move ${moveLabel(owner.rec, true)}${owner.rec.san}`;
  if (node.kind === 'best' && owner?.bestLine) return `Better was ${moveLabel(owner.bestLine.rec, true)}${owner.bestLine.rec.san}`;
  if (node.kind === 'pass') {
    const first = firstOfLine(node);
    const who = first.rec.turn === (state.you || 'white') ? 'they skip their move' : 'you skip your move';
    return `Imagine ${who}: what the threat is`;
  }
  return 'Your own moves';
}

function renderContext() {
  const node = state.node;
  const el = $('context');
  $('board-wrap').className = isVariation(node) ? `var-${node.kind}` : '';
  if (!isVariation(node)) {
    const m = visibleMoment(node);
    const where = node === state.root ? 'start position' : `after ${moveLabel(node.rec, true)}${node.rec.san}`;
    el.className = 'ctx-game';
    el.innerHTML = `<b>Game</b>, ${escapeHtml(where)}`;
    if (m) el.insertAdjacentHTML('beforeend', ` <span class="j-${m.judgement}">${GLYPH[m.judgement]} ${JUDGE[m.judgement]}</span>`);
    else if (node.highlight) el.insertAdjacentHTML('beforeend', ` <span class="${moveNoteClass(node.highlight)}">${moveNoteLabel(node.highlight)}</span>`);
    return;
  }
  const delta = node.rec.delta;
  el.className = `ctx-var ctx-${node.kind}`;
  el.innerHTML = `<b>${escapeHtml(lineTitle(node))}</b>` +
    (delta !== undefined && !(node.kind === 'pass' && delta === 0)
      ? ` <span class="muted">Material for ${mineOf(cardOwnerOf(node)?.card) ? 'you' : 'them'} <span class="${delta < 0 ? 'neg' : delta > 0 ? 'pos' : ''}">${signed(delta)}</span> ${node.kind === 'pass' ? 'if the threat lands' : 'since before the move'}</span>`
      : '');
}

function renderCaption() {
  const node = state.node;
  const cap = $('caption');
  let html = '';
  if (node.kind === 'pass') {
    html = escapeHtml(node.rec.caption || '');
  } else if (node.kind === 'after' || node.kind === 'best') {
    const L = node.line;
    html = (node.k === L.cashed ? (node.kind === 'best' ? '★ ' : '⚠ ') : '') + escapeHtml(node.rec.caption || '') +
      (node.k === L.end ? ' <b>The line has settled here.</b>' : node.k > L.end ? ' <span class="muted">(after the line settled)</span>' : '');
  } else if (node.highlight) {
    html = `<b class="${moveNoteClass(node.highlight)}">${moveNoteLabel(node.highlight)}.</b> ${escapeHtml(node.highlight.text)}`;
  } else if (visibleMoment(node)) {
    const m = visibleMoment(node);
    const kind = m.isBest ? 'best' : node.card ? kindOf(node.card) : null;
    const mine = mineOf(node.card);
    html = (mine ? '' : '<span class="whose">Their move</span> ') +
      (m.judgement ? `<b class="j-${m.judgement}">${JUDGE[m.judgement]}.</b> ` : '') +
      (kind ? `<span class="kind kind-${kind}${mine ? '' : ' theirs'}">${kindLabel(node.card, kind)}</span> ` : '') +
      (m.isBest ? 'This is the engine’s top move.' : !node.card ? `Best was ${escapeHtml(m.bestSan)}.`
        : rich(kind === 'allowed' ? node.card.reasons?.lost || node.card.summary : node.card.summary));
  }
  cap.hidden = !html;
  cap.innerHTML = html;
  // On a judged or highlighted game move the explanation beside the board already says this.
  cap.classList.toggle('repeats', !['after', 'best', 'pass'].includes(node.kind));
}

// ---------- the move list ----------

const signed = (x) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x);
const PIECE = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight' };
// A move in figurine notation: the piece's letter stays in the text, under its picture.
function sanHtml(rec) {
  const role = PIECE[rec.san[0]];
  if (!role) return escapeHtml(rec.san);
  return `<span class="fig cg-wrap"><piece class="${role} ${other(rec.turn)}"></piece>${rec.san[0]}</span>${escapeHtml(rec.san.slice(1))}`;
}

function moveSpan(node, opts = {}) {
  const el = document.createElement('span');
  const m = visibleMoment(node);
  const L = node.line;
  el.className = ['mv', node === state.node ? 'current' : '', m ? `j-${m.judgement}` : '',
    L && node.k > L.end ? 'extra' : '', L && node.k === L.cashed ? (node.kind === 'best' ? 'gain' : 'loss') : '',
    node.kind === 'user' ? 'user' : ''].filter(Boolean).join(' ');
  const isPass = node.rec.san === '(pass)';
  const number = opts.number && !isPass ? moveLabel(node.rec, opts.forceNumber) : '';
  el.innerHTML = (number ? `<span class="n">${number}</span>` : '') + (isPass ? '(pass)' : sanHtml(node.rec)) + (m ? GLYPH[m.judgement] || '' : '');
  if (isPass) el.classList.add('pass');
  if (node.rec.caption) el.title = node.rec.caption;
  if (node.highlight) el.classList.add(...moveNoteClass(node.highlight).split(' '));
  el.onclick = () => show(node);
  return el;
}

// One variation, inline: "4… Qg5 5. Bxf7+ Kd8 6. O-O Qxe5 | 7. c3"
function renderInline(start) {
  const line = document.createElement('span');
  line.className = 'inline';
  let first = true;
  for (let n = start, next; n; n = next) {
    // The lines of a try you asked to explain live in its explanation; here only your own moves go on.
    next = n.kind === 'user' && n.card ? n.children.find((c) => c.kind === 'user') : n.children[0];
    line.append(moveSpan(n, { number: true, forceNumber: first }), ' ');
    // Material has settled: the rest of the line shows once you follow it there.
    if (n.line && n.k === n.line.end && n.children.length) {
      const on = document.createElement('button');
      on.className = 'settle';
      on.textContent = '…';
      on.title = 'The line has settled here. Continue it';
      on.onclick = () => show(n.children[0]);
      line.append(on);
    }
    if (n === state.node && n.line && n.k >= n.line.end) line.classList.add('on');
    first = false;
    for (const alt of n.children) { // your own tries inside a variation
      if (alt.kind !== 'user' || alt === next) continue;
      const sub = document.createElement('div');
      sub.className = 'subvar';
      sub.appendChild(renderInline(alt));
      line.appendChild(sub);
    }
  }
  return line;
}

// ---------- the explanation of one move ----------

// The move as a heading: "11… b5?". It leads back to that move from inside a variation.
function moveTitle(node) {
  const m = visibleMoment(node);
  const title = document.createElement('h2');
  title.className = 'move-title';
  const go = document.createElement('button');
  go.onclick = () => show(node);
  go.innerHTML = escapeHtml(moveLabel(node.rec, true) + node.rec.san) +
    (m?.judgement ? `<span class="j-${m.judgement}">${GLYPH[m.judgement]}</span>` : '');
  title.classList.toggle('long', go.textContent.length > 9);
  title.appendChild(go);
  return title;
}

function commentFor(node) {
  const m = node.moment, card = node.card;
  const c = document.createElement('div');
  c.className = 'comment';
  c.appendChild(moveTitle(node));
  const para = (cls, html) => {
    if (html) c.insertAdjacentHTML('beforeend', `<p class="${cls}">${html}</p>`);
  };
  const verdict = `<b class="j-${m.judgement}">${JUDGE[m.judgement]}.</b>`;
  if (!card) {
    para('c-kind', verdict);
    para('lead-text', `${escapeHtml(m.bestSan)} was best.`);
    if (m.pending) para('muted', 'The explanation is being worked out; it appears here in a moment.');
    return c;
  }
  const r = card.reasons || {};
  const mine = mineOf(card);
  const kind = m.isBest ? 'best' : kindOf(card);
  const whatIf = node.kind === 'user' ? 'What if: ' : '';
  para('c-kind', m.isBest ? `${whatIf}the engine’s top move.`
    : `${whatIf}${mine ? '' : '<span class="whose">Their move.</span> '}${verdict} ${kindLabel(card, kind)}`);
  // The lesson first, in one sentence; the engine's wider summary closes the explanation.
  const lead = kind === 'allowed' ? r.lost : kind === 'missed' ? r.gaveUp : null;
  para('lead-text', rich(lead || card.summary));

  const row = (cls, label, start, note, text) => {
    if (!start) return null;
    const box = document.createElement('div');
    box.className = `vline v-${cls}`;
    box.innerHTML = `<div class="vhead"><span class="vlabel">${label}</span><span class="muted">${note || ''}</span></div>`;
    box.appendChild(renderInline(start));
    if (text) box.insertAdjacentHTML('beforeend', `<p>${rich(text)}</p>`);
    return box;
  };
  // What a line is worth to the player who moved: the engine's score where material ends level.
  const worth = (line, score) => (score != null ? signed(score) : line.mate ? 'checkmate'
    : line.delta ? `material ${signed(line.delta)}` : 'material even');
  const san = escapeHtml(m.san), best = escapeHtml(m.bestSan);
  const after = row('after', `After ${san}`, node.afterLine, worth(card.lineA, card.evalGap?.afterPlayed),
    kind === 'missed' ? r.lost : null);
  const better = row('best', m.isBest ? `Next best: ${best}` : `Better was ${best}`, node.bestLine,
    worth(card.lineB, card.evalGap?.afterBest), kind === 'allowed' ? r.gaveUp : null);
  const threat = row('pass', mine ? 'Their threat, if you had skipped a move' : 'Your threat, if they had skipped a move', node.threatPass);
  const idea = row('pass', `Its threat, if ${mine ? 'they' : 'you'} skipped a move`, node.ideaPass);
  const lines = document.createElement('div');
  lines.className = 'subs';
  lines.append(...(kind === 'missed' ? [better, idea, after, threat] : [after, threat, better, idea]).filter(Boolean));
  c.appendChild(lines);
  const actions = document.createElement('div');
  actions.className = 'card-actions';
  actions.appendChild(compareButton(node));
  if (node.kind !== 'user' && !m.isBest) {
    const ai = document.createElement('button');
    ai.className = 'key ai-btn';
    ai.hidden = !servicesReady;
    ai.innerHTML = `${CROWNED_PAWN}<span>Explain with AI</span>`;
    ai.title = 'Ask the coach about this move (one coach question)';
    ai.onclick = (e) => { e.stopPropagation(); trackPaidInteraction('explain_ai_click'); explainWithAi(node); };
    actions.appendChild(ai);
  }
  c.appendChild(actions);
  if (lead) para('muted', rich(card.summary));
  if (r.position) para('muted position', rich(r.position)); // material ends level: the clearest positional differences
  return c;
}

const CROWNED_PAWN = '<svg aria-hidden="true" width="34" height="34" viewBox="0 0 64 64" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="m14 9 9 8 9-12 9 12 9-8-5 19-5 5 3 13 10 10v4H11v-4l10-10 3-13-5-5Z" stroke="#fff" stroke-opacity=".75" stroke-width="3"/><circle cx="32" cy="30" r="7" fill="#fff"/><path d="M28 37h8l2 10 7 7v5H19v-5l7-7Z" fill="#fff"/></svg>';

const lineEnd = (card, line) => line.plies[line.end - 1] || card.start;

// Opens Compare, and previews it: the quarter of the board where the two final positions differ most.
function compareButton(node) {
  const btn = document.createElement('button');
  btn.className = 'key compare-btn';
  const open = state.compare === node;
  btn.setAttribute('aria-pressed', String(open));
  const [a, b] = [node.card.lineA, node.card.lineB].map((line) => squaresOf(lineEnd(node.card, line).fen));
  const quarter = differingQuarter(a, b);
  btn.innerHTML = `<span class="thumbs" aria-hidden="true">${thumbHtml(a, quarter, 'after')}${thumbHtml(b, quarter, 'best')}</span>` +
    `<span>${open ? 'Back to the board' : 'Compare positions'}</span>`;
  btn.title = 'Compare where both lines end';
  btn.onclick = () => (state.compare === node ? show(state.node) : openCompare(node));
  return btn;
}

// A FEN's pieces as 64 squares in reading order from the side you see the board from.
function squaresOf(fen) {
  const squares = [...fen.split(' ')[0].replaceAll('/', '')].flatMap((ch) => (/\d/.test(ch) ? Array(Number(ch)).fill('') : [ch]));
  return orientation() === 'black' ? squares.reverse() : squares;
}

function differingQuarter(a, b) {
  const quarters = [[0, 0], [0, 4], [4, 0], [4, 4]]; // top row, left column of each 4x4 quarter
  const differences = ([top, left]) => a.filter((piece, i) => piece !== b[i] &&
    Math.floor(i / 8) >= top && Math.floor(i / 8) < top + 4 && i % 8 >= left && i % 8 < left + 4).length;
  return quarters.reduce((most, q) => (differences(q) > differences(most) ? q : most));
}

const ROLE = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
function thumbHtml(squares, [top, left], cls) {
  let pieces = '';
  for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) {
    const piece = squares[(top + row) * 8 + left + col];
    if (!piece) continue;
    const color = piece === piece.toUpperCase() ? 'white' : 'black';
    pieces += `<piece class="${ROLE[piece.toLowerCase()]} ${color}" style="left:${col * 25}%;top:${row * 25}%"></piece>`;
  }
  return `<span class="thumb cg-wrap t-${cls}">${pieces}</span>`;
}

function moveNoteLabel(note) {
  if (note.kind === 'checkmate') return 'Checkmate';
  if (note.kind === 'mating_reply') return 'Mating continuation';
  return 'Material highlight';
}

function moveNoteClass(note) {
  const kind = note.kind === 'material_reply' ? 'highlight-label' : 'mate-label';
  return state.you && note.color !== state.you ? kind + ' opponent-note' : kind;
}

function highlightComment(node) {
  const c = document.createElement('div');
  c.className = 'comment move-note';
  c.appendChild(moveTitle(node));
  c.insertAdjacentHTML('beforeend', `<p class="c-kind"><b class="${moveNoteClass(node.highlight)}">${moveNoteLabel(node.highlight)}</b></p>
    <p class="lead-text">${escapeHtml(node.highlight.text)}</p>`);
  return c;
}

// The game as a scoresheet: White's and Black's move side by side, your own tries under the move they replace.
function renderMoves() {
  const box = $('moves');
  box.innerHTML = '';
  let row = null;
  const main = mainline();
  const tries = (nodes) => {
    if (!nodes.length) return;
    const block = document.createElement('div');
    block.className = 'block';
    for (const alt of nodes) {
      const line = document.createElement('div');
      line.className = 'vline v-user';
      line.appendChild(renderInline(alt));
      block.appendChild(line);
    }
    box.appendChild(block);
    row = null; // the next move starts a fresh row, with "…" if it is Black's
  };
  for (const node of main.slice(1)) {
    const { n, white } = moveNumber(node.rec.ply);
    if (white || !row) {
      row = document.createElement('div');
      row.className = 'row';
      row.innerHTML = `<span class="num">${n}.</span>`;
      if (!white) row.insertAdjacentHTML('beforeend', '<span class="mv placeholder">…</span>');
      box.appendChild(row);
    }
    row.appendChild(moveSpan(node));
    tries(node.parent.children.filter((alt) => alt.kind === 'user'));
  }
  const last = main[main.length - 1];
  tries(last.children.filter((c) => c.kind === 'user')); // your moves after the game's last move
  if (last.rec.outcome) {
    const result = document.createElement('div');
    result.className = 'result';
    result.textContent = String(last.rec.outcome);
    box.appendChild(result);
  }
  if (main.length === 1 && !box.childElementCount) box.innerHTML = '<p class="muted">The moves appear here.</p>';
  $('next-mistake').hidden = !judgedNodes().length;
  $('to-mate').hidden = !main.some(isMate);
  keepMoveInView();
}

// Scroll only the list, never the page, so the current move keeps a little of the game around it.
function keepMoveInView() {
  const box = $('moves'), current = box.querySelector('.mv.current');
  if (!box.clientHeight) return;
  if (!current) { if (state.node === state.root) box.scrollTop = 0; return; }
  const list = box.getBoundingClientRect(), move = current.getBoundingClientRect(), around = move.height * 2;
  if (move.top - around < list.top || move.bottom + around > list.bottom) {
    box.scrollTop += move.top - list.top - (list.height - move.height) / 2;
  }
}

const judgedNodes = () => mainline().filter((n) => visibleMoment(n) && (n.card || n.moment.pending));
const isMate = (n) => n.highlight?.kind === 'checkmate' || n.rec.san?.endsWith('#');
$('next-mistake').onclick = () => {
  const judged = judgedNodes(), at = nearestGameNode(state.node).rec.ply;
  const next = judged.find((n) => n.rec.ply > at) || judged[0];
  if (next) jumpToMove(next);
};
$('to-mate').onclick = () => {
  const mate = mainline().find(isMate);
  if (mate) jumpToMove(mate);
};

function jumpToMove(node) {
  show(node);
}

function renderMoments() {
  const sec = $('moments');
  const box = $('moments-body');
  const r = state.review;
  if (!r) { sec.hidden = true; box.replaceChildren(); return; }
  const all = r.moments.filter(m => (m.card || m.pending) && shownJudgement(m.judgement));
  const nodes = mainline();
  const notes = nodes.filter(n => n.highlight);
  const material = notes.filter(n => n.highlight.kind === 'material_reply');
  const firstSide = state.you || 'white';
  const sideCounts = (first, total) => state.you
    ? `${first} yours, ${total - first} theirs`
    : `${first} by White, ${total - first} by Black`;
  sec.hidden = false;
  box.replaceChildren();
  const addMoment = (node, label, className = '') => {
    const move = document.createElement('button');
    move.className = `moment ${className}`;
    move.innerHTML = label;
    move.dataset.ply = node.rec.ply;
    move.setAttribute('aria-current', String(node === state.node));
    move.onclick = () => jumpToMove(node);
    box.appendChild(move);
  };
  const waiting = all.filter((m) => m.pending).length;
  if (waiting) {
    const done = all.length - waiting;
    $('moments-title').textContent = `Explaining the mistakes in this game: ${done} of ${all.length}`;
    box.insertAdjacentHTML('beforeend', `<div class="moments-wait"><span class="pbar"><span class="pbar-fill" style="width:${Math.round(done / all.length * 100)}%"></span></span>` +
      '<span class="muted">Select a move below to see its position.</span></div>');
  } else {
    const highlights = sideCounts(material.filter(n => n.highlight.color === firstSide).length, material.length);
    const parts = [];
    if ($('show-highlights').checked) parts.push(`Highlights: ${highlights}`);
    for (const judgement of ['blunder', 'mistake', 'inaccuracy']) {
      if (!shownJudgement(judgement)) continue;
      const moves = all.filter(m => m.judgement === judgement);
      const label = { blunder: 'Blunders', mistake: 'Mistakes', inaccuracy: 'Inaccuracies' }[judgement];
      parts.push(`${label}: ${sideCounts(moves.filter(m => m.color === firstSide).length, moves.length)}`);
    }
    $('moments-title').innerHTML = parts.map((part) => `<span>${part}</span>`).join('');
  }
  if (!all.length && !notes.length) box.insertAdjacentHTML('beforeend', '<div class="muted">No annotated moves found.</div>');
  const judged = new Map(all.map(m => [m.index, m]));
  nodes.forEach((node, index) => {
    if (node.highlight) {
      const who = node.parent.rec.turn;
      const side = state.you ? (who === state.you ? 'Your move' : 'Opponent’s move') :
        (who === 'white' ? 'White' : 'Black');
      addMoment(node, `<b>${escapeHtml(moveLabel(node.rec, true) + node.rec.san)}</b> <span class="${moveNoteClass(node.highlight)}">${side}: ${moveNoteLabel(node.highlight)}</span>`);
      return;
    }
    const m = judged.get(index);
    if (!m) return;
    const isMine = !state.you || m.color === state.you;
    addMoment(node, `<b>${escapeHtml(moveLabel(node.rec, true) + m.san)}<span class="j-${m.judgement}">${GLYPH[m.judgement]}</span></b> ` +
      `<span class="muted">best ${escapeHtml(m.bestSan)}</span> ` +
      `${chipFor(m, m.card)}`, isMine ? '' : 'theirs');
  });
}

// ---------- layout: three columns, or the board with tabs ----------

// Narrow: the columns beside the board become tabs. Phone: the board on top, the tabs at the bottom.
const compact = window.matchMedia('(max-width: 1199px)');
const phone = window.matchMedia('(max-width: 820px)');

// The page beside the board: the explanation for where you are (this move, the move a variation
// belongs to, or the move about to be played from here), else the list of moments to look at.
function renderExplain() {
  const box = $('explain-body');
  const node = state.node;
  const owner = node.moment ? node : cardOwnerOf(node) || node.children.find((c) => c.card);
  const explained = !!node.highlight || !!(owner && visibleMoment(owner));
  $('explanation-col').classList.toggle('explained', explained);
  $('game-head').hidden = !state.root.children.length && !state.headers.White && !state.headers.Black;
  $('moments').hidden = !state.review;
  if (node.highlight) { box.replaceChildren(highlightComment(node)); return; }
  if (explained) { box.replaceChildren(commentFor(owner)); return; }
  box.replaceChildren();
  const say = (cls, text) => box.insertAdjacentHTML('beforeend', `<p class="${cls}">${text}</p>`);
  if (!state.review && node === state.root && !node.children.some((c) => c.kind === 'game')) { renderStart(box); return; }
  if (node !== state.root) box.appendChild(moveTitle(node));
  if (node.kind === 'user') {
    say('lead-text', 'Your own move.');
    if (!$('whatif').checked) say('muted', 'Turn on “Explain moves I try” to compare moves like this with the best one.');
    return;
  }
  if (!state.review) {
    say('lead-text', 'This game is not reviewed yet.');
    say('muted', 'Press Review to find its mistakes and see why they were mistakes.');
    return;
  }
  const judged = judgedNodes();
  const waiting = judged.filter((n) => n.moment.pending).length;
  if (node !== state.root) say('lead-text', 'No mistake at this move.');
  else if (!judged.length && !waiting) say('lead-text', 'No blunders or mistakes in this game.');
}

// Nothing is open yet: what this page is for, and three ways to begin.
function renderStart(box) {
  const start = state.node.rec.fen.startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR ');
  if (!start) {
    box.innerHTML = `<h2 class="move-title long">${state.node.rec.turn === 'white' ? 'White' : 'Black'} to move</h2>
      <p class="lead-text">Drag a piece to try a move and see how it compares with the best one.</p>`;
    return;
  }
  box.innerHTML = `<h2 class="move-title long">See why your move was a mistake</h2>
    <p class="lead-text">Open one of your games, or start with an example that is already reviewed.</p>`;
  const list = document.createElement('div');
  list.className = 'start-list';
  if (compact.matches) {
    const games = document.createElement('button');
    games.textContent = 'Open your own game';
    games.onclick = () => setSheet('games');
    list.appendChild(games);
  }
  for (const link of $('examples').querySelectorAll('a[href*="example="]')) list.appendChild(link.cloneNode(true));
  box.appendChild(list);
}

function setSheet(name) {
  document.body.dataset.sheet = name;
  if (name === 'games' && lookupEnabled && !recent.loaded && !recent.offline) refreshLichessGames();
  document.querySelectorAll('#sheet-tabs button').forEach((b) => {
    b.classList.toggle('active', b.dataset.sheet === name);
    b.setAttribute('aria-pressed', String(b.dataset.sheet === name));
  });
  $('report-btn').setAttribute('aria-expanded', String(name === 'report'));
  if (name === 'moves') keepMoveInView(); // it had no size to scroll while hidden
  document.dispatchEvent(new CustomEvent('sheet-change', { detail: name }));
}

// The same controls, moved to where each layout has room for them.
function placeControls() {
  const move = (id, parent, before = null) => {
    if ($(id).parentElement !== parent) parent.insertBefore($(id), before);
  };
  const narrow = compact.matches, small = phone.matches;
  if (narrow) move('open-game', $('games'), $('games').firstElementChild);
  else move('open-game', $('top'), $('status'));
  if (narrow) move('examples-btn', $('open-game'));
  else move('examples-btn', $('app-nav'), $('app-nav').firstElementChild);
  if (small) move('whatif-label', $('settings-reviews'), $('show-mistakes').parentElement);
  else move('whatif-label', $('nav'));
  if (small) move('score', $('nav'));
  else move('score', $('engine'), $('engine').firstElementChild);
  if (small) move('engine', $('moves-panel'));
  else move('engine', $('board-col'), $('here'));
  // Beside the board everything shows at once: no tab stays selected behind it.
  if (!narrow && document.body.dataset.sheet !== 'explain') setSheet('explain');
  document.body.classList.toggle('phone', small);
  if (state.node) { renderExplain(); keepMoveInView(); }
}

$('sheet-tabs').addEventListener('click', event => {
  const button = event.target.closest('button[data-sheet]');
  if (button) setSheet(button.dataset.sheet);
});
$('report-btn').onclick = () => setSheet(document.body.dataset.sheet === 'report' ? 'explain' : 'report');
compact.addEventListener('change', placeControls);
phone.addEventListener('change', placeControls);

// ---------- compare ----------

function openCompare(node) {
  const c = node.card;
  if (!c) return;
  if (state.node !== node && !isVariation(state.node)) show(node);
  state.compare = node;
  cg.setAutoShapes([]); // arrows are drawn on the next frame, when the hidden board measures 0 wide
  $('board').hidden = true;
  $('compare').hidden = false;
  for (const [mini, rec] of [[miniA, lineEnd(c, c.lineA)], [miniB, lineEnd(c, c.lineB)]]) {
    mini.set({ fen: rec.fen, orientation: orientation(), turnColor: rec.turn, lastMove: rec.lastMove || undefined, check: rec.check });
    mini.redrawAll();
  }
  const cls = (x) => (x < 0 ? 'neg' : x > 0 ? 'pos' : '');
  const who = mineOf(c) ? 'you' : 'them';
  const caption = (san, line) => `<b>After ${escapeHtml(san)}</b> <span class="muted">material for ${who} <span class="${cls(line.delta)}">${signed(line.delta)}</span></span>`;
  $('cmpAcap').innerHTML = caption(node.moment.san, c.lineA);
  $('cmpBcap').innerHTML = caption(node.moment.bestSan, c.lineB);
  const gap = c.lineB.delta - c.lineA.delta;
  $('context').className = 'ctx-var ctx-compare';
  $('context').innerHTML = `<b>Where both lines end.</b> <span class="muted">${gap ? `Material differs by ${Math.abs(gap)} for ${gap > 0 ? 'the best move' : `the move ${who === 'you' ? 'you' : 'they'} played`}.` : 'Material is the same in both.'}</span> <button id="close-compare" class="soft">Close</button>`;
  $('close-compare').onclick = () => show(state.node);
  $('caption').hidden = false;
  $('caption').innerHTML = rich(c.summary);
  $('caption').classList.add('repeats');
  renderExplain();
}

// ---------- moving pieces ----------

const sameMove = (rec, uci) => rec?.uci && rec.uci.slice(0, 4) === uci.slice(0, 4);

async function playUci(uci) {
  const from = state.node;
  const existing = from.children.find((c) => sameMove(c.rec, uci));
  if (existing) { show(existing); return existing; }
  const rec = await api('/api/move', { fen: from.rec.fen, uci });
  const node = makeNode(rec, from, 'user');
  show(node);
  return node;
}

async function onUserMove(orig, dest) {
  const from = state.node;
  try {
    const node = await playUci(orig + dest);
    if ($('whatif').checked && node.kind === 'user' && !node.card) await explainTry(node, from);
  } catch (e) { showError(e.message); show(state.node); }
}

async function explainTry(node, from) {
  showError('');
  $('progress').textContent = 'Explaining your move…';
  try {
    const m = await api('/api/whatif', { fen: from.rec.fen, uci: node.rec.uci });
    attachCard(node, m);
    if (state.node === node) show(node);
    else renderMoves();
  } catch (e) {
    showError(e.message);
  } finally {
    $('progress').textContent = '';
  }
}

async function playPvUpTo(k) {
  const pv = state.analysis?.pvUci || [];
  try { for (let i = 0; i <= k && i < pv.length; i++) await playUci(pv[i]); } catch (e) { showError(e.message); }
}

// ---------- engine ----------

let debounce = null;
function requestAnalysis(fen) {
  clearTimeout(debounce);
  state.abort?.abort();
  state.analysis = null;
  const cached = state.cache.get(fen);
  if (cached) { renderAnalysis(cached); return; }
  $('score').textContent = '…';
  $('depth').textContent = '';
  $('pv').innerHTML = ''; // never show the previous position's line under this one
  debounce = setTimeout(async () => {
    const seq = ++state.seq;
    state.abort = new AbortController();
    try {
      const res = await api('/api/analyse', { fen, movetime_ms: 700 }, state.abort.signal);
      state.cache.set(fen, res);
      if (seq === state.seq && state.node.rec.fen === fen) renderAnalysis(res);
    } catch (e) {
      if (e.name !== 'AbortError') showError('Engine: ' + e.message);
    }
  }, 120);
}

function formatScore(res) {
  if (res.gameOver) return res.gameOver;
  if (res.mate !== null && res.mate !== undefined) return (res.mate > 0 ? '#' : '#-') + Math.abs(res.mate);
  const v = res.cp / 100;
  return (v > 0 ? '+' : '') + v.toFixed(2);
}

function renderAnalysis(res) {
  state.analysis = res;
  const score = formatScore(res);
  $('score').textContent = score;
  $('depth').textContent = res.depth ? `depth ${res.depth}` : '';
  if (res.engine) $('engine-name').textContent = res.engine;

  const wc = res.gameOver ? (res.gameOver === '1-0' ? 1 : res.gameOver === '0-1' ? -1 : 0) : res.wc;
  const bar = $('evalbar');
  bar.classList.toggle('flipped', orientation() === 'black');
  bar.style.setProperty('--wcp', `${((wc + 1) / 2) * 100}%`);

  const pv = $('pv');
  pv.innerHTML = '';
  (res.pv || []).forEach((san, i) => {
    const ply = res.startPly + i;
    const white = ply % 2 === 0;
    const n = Math.floor(ply / 2) + 1;
    if (white) pv.insertAdjacentText('beforeend', `${n}. `);
    else if (i === 0) pv.insertAdjacentText('beforeend', `${n}… `);
    const m = document.createElement('span');
    m.className = 'm';
    m.textContent = san;
    m.onclick = () => playPvUpTo(i);
    pv.appendChild(m);
    pv.insertAdjacentText('beforeend', ' ');
  });
  // The engine's arrow only where the board has no explanation of its own.
  if (!state.compare && !shapesFor(state.node).length && res.best) {
    cg.setAutoShapes([{ orig: res.best.slice(0, 2), dest: res.best.slice(2, 4), brush: 'paleBlue' }]);
  }
}

// ---------- chat ----------

const chat = { history: [], busy: false };

function numbered(nodes) {
  return nodes.map((n, i) => moveLabel(n.rec, i === 0) + n.rec.san + (n.moment ? GLYPH[n.moment.judgement] || '' : '')).join(' ');
}

function pathTo(node) {
  const out = [];
  for (let n = node; n && n.parent; n = n.parent) out.unshift(n);
  return out;
}

function lineForChat(start) {
  const out = [];
  for (let n = start; n; n = n.children[0]) {
    out.push({ move: moveLabel(n.rec, out.length === 0) + n.rec.san, what_happens: n.rec.caption || '',
               material_change_for_you: n.rec.delta, settled_here: !!(n.line && !n.line.openCapture && n.k === n.line.end) });
    if (n.line && n.k >= n.line.end) break;
  }
  return out;
}

function explanationFor(node) {
  const owner = node.card ? node : cardOwnerOf(node) || node.children.find((c) => c.card);
  if (!owner?.card) return null;
  const m = owner.moment, c = owner.card;
  return {
    move: moveLabel(owner.rec, true) + m.san, judgement: m.judgement || null, best_move: m.bestSan, is_engine_top_move: !!m.isBest,
    kind_of_wrong: m.isBest ? 'none' : kindOf(c) === 'allowed' ? 'your move gives them a chance (explain how they take advantage)'
      : 'missed chance (explain why the best move is better)',
    summary: c.summary, what_your_move_allowed: c.reasons?.lost, what_the_best_move_gives: c.reasons?.gaveUp,
    why_that_idea_disappeared: c.reasons?.gone,
    nature_of_the_gap: natureOf(c), positional_differences_where_the_lines_end: c.reasons?.position || null,
    line_after_your_move: [{ move: moveLabel(owner.rec, true) + owner.rec.san, what_happens: owner.annot?.caption || '' },
      ...(owner.afterLine ? lineForChat(owner.afterLine) : [])],
    line_with_best_move: owner.bestLine ? lineForChat(owner.bestLine) : [],
    best_moves_threat_if_they_skip_a_move: owner.ideaPass ? lineForChat(owner.ideaPass) : null,
    their_threat_before_your_move_if_you_skip_a_move: owner.threatPass ? lineForChat(owner.threatPass) : null,
  };
}

function chatContext() {
  const node = state.node;
  const h = state.headers;
  const you = state.you || 'white';
  const shown = [];
  for (const src of annotationsOf(node)) {
    for (const an of src.annotations || []) if (an.label) shown.push(`${an.label} on ${an.square}`);
    for (const ar of src.arrows || []) shown.push(`${ar.kind} arrow ${ar.from}->${ar.to}`);
  }
  const a = state.analysis && state.analysis.fen === node.rec.fen ? state.analysis : null;
  const pov = (x) => (you === 'white' ? x : -x);
  return {
    you,
    players: { white: `${h.White || 'White'}${h.WhiteElo ? ' (' + h.WhiteElo + ')' : ''}`, black: `${h.Black || 'Black'}${h.BlackElo ? ' (' + h.BlackElo + ')' : ''}` },
    result: h.Result || null,
    game_moves: numbered(mainline().slice(1)),
    judged_moves: mainline().filter((n) => n.moment).map((n) =>
      `${moveLabel(n.rec, true)}${n.rec.san}${GLYPH[n.moment.judgement] || ''} (${n.moment.color}, ${n.moment.judgement}; best ${n.moment.bestSan})`),
    board_now: {
      fen: node.rec.fen,
      where: $('context').innerText,
      is_the_real_game: !isVariation(node),
      moves_from_start: numbered(pathTo(node)),
      side_to_move: node.rec.turn,
      caption_under_board: $('caption').hidden ? null : $('caption').innerText,
      marks_on_board: shown,
    },
    explanation: explanationFor(node),
    engine_now: a && !a.gameOver ? {
      eval_for_you: a.mate != null ? `mate in ${pov(a.mate)}` : (pov(a.cp) / 100).toFixed(2),
      best_line: (a.pv || []).join(' '),
    } : null,
  };
}

function renderChatText(t) {
  return escapeHtml(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
}

function addMsg(role, text, extra = {}) {
  const el = document.createElement('div');
  el.className = `msg ${role}`;
  el.innerHTML = (extra.where ? `<div class="where">${escapeHtml(extra.where)}</div>` : '') + renderChatText(text) +
    (extra.tools?.length ? `<div class="meta">checked with: ${extra.tools.map((t) => escapeHtml(String(t.tool).replaceAll('_', ' '))).join(', ')}</div>` : '') +
    (extra.unchecked?.length ? `<div class="warn">⚠ not checked against the engine: ${escapeHtml(extra.unchecked.join(', '))}</div>` : '');
  $('chat-log').appendChild(el);
  showChatEnd();
}

// The newest message in view: in its own list, and in the column the coach shares with the explanation.
function showChatEnd() {
  $('chat-log').scrollTop = $('chat-log').scrollHeight;
  if (!compact.matches) $('explanation-col').scrollTop = $('explanation-col').scrollHeight;
}

// "Like it?": a star on GitHub, from config.json; hidden while github_url is not set.
function showSupport() {
  const links = [['support-star', appConfig.github_url]];
  for (const [id, url] of links) {
    const ok = typeof url === 'string' && /^https:\/\//.test(url);
    $(id).hidden = !ok;
    if (ok) $(id).href = url;
  }
  $('support').hidden = links.every(([id]) => $(id).hidden);
}

// The version of the app files (what the service worker installed), for "About", and the GPL source
// link: the repository's site-<version> tag contains the matching application source.
async function showVersion() {
  try {
    const text = await (await fetch('/sw.js')).text();
    const v = /VERSION = "([^"]+)"/.exec(text)?.[1];
    const b = /const BUILT = (\{[^;\n]*\});/.exec(text);
    const stamp = b ? JSON.parse(b[1]) : null;
    // The app update time in your own time zone, to the minute.
    const when = stamp && new Date(stamp.time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    if (v) $('about-version').textContent = stamp ? `version ${when}${stamp.local ? ' + local changes' : ''} (${v})` : `version ${v}`;
    const repo = typeof appConfig.github_url === 'string' && /^https:\/\//.test(appConfig.github_url) ? appConfig.github_url.replace(/\/+$/, '') : null;
    if (repo && v) {
      $('about-source').href = `${repo}/tree/site-${v}`;
      $('about-source').title = 'View source for this version on GitHub (GPL-3.0)';
    } else {
      $('about-source').removeAttribute('href');
      $('about-source').removeAttribute('title');
    }
  } catch (e) { /* offline before the first install */ }
}

function showPlusCard() {
  if (!servicesReady) return;
  if (configuredCoach()) {
    $('coach-plus-badge').hidden = true;
    $('chat-plus').hidden = false;
    $('chat-plus').querySelector('p').textContent = coachClient?.selected?.kind === 'local-chat'
      ? 'Your local coach runs through this app on your computer. It receives your question, conversation and game context. Switching coaches starts a new conversation. Answers can contain mistakes.'
      : 'Ask about your game, a reviewed move or a position you try. No sign-in needed. Your question, recent conversation, current position and relevant analysis go directly to the online coach. Player names and the full game are not sent automatically. Daily limits apply. Answers can contain mistakes.';
    $('chat-plus-signin').hidden = true;
    $('chat-plus-soon').hidden = true;
    $('chat-plus-link').hidden = true;
    return;
  }
  $('coach-plus-badge').hidden = !backend.local;
  if (coachMode()) {
    $('chat-plus').hidden = account.paid();
    $('chat-plus-signin').hidden = account.signedIn();
    $('chat-plus-soon').hidden = true;
    $('chat-plus-link').hidden = true;
    return;
  }
  if (!freePlan()) return;
  $('chat-plus').hidden = false;
  if (appConfig.upgrade_url) {
    $('chat-plus-link').href = appConfig.upgrade_url;
    $('chat-plus-link').hidden = false;
    $('chat-plus-soon').hidden = true;
  }
}

// In the free app a question gets a short pointer to the coach, not an error.
function answerFreePlan(text) {
  addMsg('user', text, { where: $('context').innerText });
  $('chat-input').value = '';
  const msg = 'That is a question for the coach, which is part of the paid plan. ' +
    (coachMode() ? (account.signedIn() ? 'Subscribe in Settings to ask it.' : 'Sign in from Settings to ask it.')
      : appConfig.upgrade_url ? 'It answers in plain words and checks every move with the engine.' : 'It is coming soon.');
  addMsg('assistant', msg);
  if (appConfig.upgrade_url) {
    const a = $('chat-plus-link').cloneNode(true);
    a.removeAttribute('id');
    $('chat-log').lastElementChild.appendChild(document.createElement('br'));
    $('chat-log').lastElementChild.appendChild(a);
  }
}

const TOOL_LABEL = { engine_analyse: 'the engine', play_moves: 'the line', move_facts: 'what the move does', threats: 'the threats' };

function renderCoachSelector() {
  const select = $('coach-select');
  select.replaceChildren();
  for (const target of coachClient?.targets || []) {
    const option = document.createElement('option');
    option.value = target.id;
    option.textContent = target.label;
    select.appendChild(option);
  }
  select.value = coachClient?.selected?.id || '';
  $('coach-selector').hidden = (coachClient?.targets.length || 0) < 2;
  select.onchange = () => {
    if (chat.busy || !coachClient) return;
    coachClient.select(select.value);
    preparedPosition = null;
    chat.history = [];
    $('chat-log').replaceChildren();
    $('chat-count').textContent = '';
    $('chat-status').textContent = 'New conversation with ' + coachClient.selected.label + '.';
    showPlusCard();
  };
}

// Prepare only local chess evidence, once per draft. Never pre-send text,
// history or a provider request. Send can join the same in-flight search.
let preparedPosition = null;
function positionEvidence(tools, fen, you) {
  const job = preparedPosition;
  if (job && job.fen === fen && job.you === you && job.tools === tools) return job.result;
  return tools.runCoachTool('engine_analyse', { fen, lines: 3 }, you, tools.coachEvaluator());
}

$('chat-input').addEventListener('input', async () => {
  const target = coachClient?.selected;
  if (account.enabled() || chat.busy || preparedPosition || !backend.local || !state.node ||
      target?.kind !== 'position-v1' || !target.endpoint || !$('chat-input').value.trim()) return;
  const fen = state.node.rec.fen, you = state.you || 'white';
  let result;
  try {
    result = positionEvidence(backend.local, fen, you);
    preparedPosition = { tools: backend.local, fen, you, result };
    await result;
  } catch {
    // A failed speculative check must not prevent a normal attempt on Send.
    if (preparedPosition?.result === result) preparedPosition = null;
  }
});

async function askConfigured(question, context) {
  if (!coachClient) throw new Error('This coach is currently unavailable.');
  const history = chat.history.map(turn => ({...turn}));
  if (coachClient.selected?.kind === 'local-chat') {
    return coachClient.send({question,history,context});
  }
  const node = state.node;
  const owner = node.card ? node : cardOwnerOf(node) || node.children.find(c => c.card);
  const card = owner?.card;
  const review = card?.start?.fen && card.lineA?.plies?.length && card.lineB?.plies?.length
    ? { fen: card.start.fen, played: card.lineA.plies.slice(0, 12).map(p => p.uci),
        better: card.lineB.plies.slice(0, 12).map(p => p.uci) } : null;
  $('chat-status').textContent = 'Checking the position with the engine…';
  const conversation = chat.history;
  const tools = backend.local || await import('/core.js');
  const engine = await positionEvidence(tools, context.board_now.fen, context.you);
  if (chat.history !== conversation) return;
  $('chat-status').textContent = 'Asking the coach…';
  return coachClient.send({question,context,history,analysis:{engine,review}});
}

// The paid coach: one call per round; the server asks for engine tools, this device runs them.
async function askCoach(history, context) {
  const question_id = crypto.randomUUID().replace(/-/g, '');
  const steps = [], tools = [];
  for (;;) {
    const r = await account.api('POST', '/v1/coach', { question_id, history, context, steps });
    if (r.status === 'done') return { reply: r.reply, unchecked: r.unchecked, tools };
    const results = [];
    for (const u of r.tool_uses) {
      $('chat-status').textContent = `Checking ${TOOL_LABEL[u.name] || 'with the engine'}…`;
      try {
        const out = await backend.local.runCoachTool(u.name, u.input, context.you, backend.local.coachEvaluator());
        results.push({ tool_use_id: u.id, content: JSON.stringify(out), is_error: false });
        tools.push({ tool: u.name, input: u.input, error: false });
      } catch (e) {
        results.push({ tool_use_id: u.id, content: `Error: ${e.message}`, is_error: true });
        tools.push({ tool: u.name, input: u.input, error: true });
      }
    }
    steps.push({ assistant: r.assistant, tool_results: results });
  }
}

async function sendChat(text, source = 'chat') {
  if (!servicesReady) return;
  const conversation = chat.history;
  await appReady;
  if (conversation !== chat.history) return;
  text = (text || '').trim();
  if (!text || chat.busy) return;
  setSheet('chat');
  if (source === 'chat') trackPaidInteraction('coach_chat_submit');
  if (freePlan() || (coachMode() && !account.paid())) { answerFreePlan(text); return; }
  chat.busy = true;
  $('coach-select').disabled = true;
  addMsg('user', text, { where: $('context').innerText });
  conversation.push({ role: 'user', text });
  $('chat-input').value = '';
  $('chat-status').textContent = configuredCoach() ? 'Asking the coach…' : 'Thinking, and checking with the engine…';
  const pending = document.createElement('div');
  pending.className = 'msg coach-pending';
  pending.setAttribute('role', 'status');
  pending.setAttribute('aria-live', 'polite');
  pending.textContent = 'Coach is thinking…';
  $('chat-log').appendChild(pending);
  showChatEnd();
  $('chat-send').disabled = true;
  $('chat-send').textContent = 'Waiting…';
  $('chat-send').setAttribute('aria-busy', 'true');
  try {
    const r = configuredCoach() ? await askConfigured(text, chatContext())
      : coachMode() ? await askCoach(chat.history, chatContext())
      : await api('/api/chat', { history: chat.history, context: chatContext() });
    if (chat.history !== conversation) return; // Another game replaced this conversation.
    if (coachMode()) account.refreshMe();
    chat.history.push({ role: 'assistant', text: r.reply });
    addMsg('assistant', r.reply, r);
    $('chat-count').textContent = `(${chat.history.length / 2} question${chat.history.length > 2 ? 's' : ''})`;
  } catch (e) {
    if (chat.history !== conversation) return;
    conversation.pop();
    addMsg('assistant', e.message);
  } finally {
    preparedPosition = null;
    chat.busy = false;
    pending.remove();
    $('chat-send').disabled = false;
    $('chat-send').textContent = 'Ask';
    $('chat-send').setAttribute('aria-busy', 'false');
    $('coach-select').disabled = false;
    $('chat-status').textContent = '';
  }
}

// "Explain this with AI": the coach, asked about this card's move; one coach question. It replaced
// the LLM rewording of the cards (2026-10-23): one paid feature, one quota.
function explainWithAi(node) {
  if (state.node !== node) show(node);
  const m = node.moment;
  const what = JUDGE[m.judgement];
  sendChat(what ? `Explain ${m.san} simply: why is it a ${what.toLowerCase()}, and what was better?`
    : `Explain ${m.san} simply: what does it do, and was there something better?`, 'card');
}

// ---------- the account (only with a backend in config.json) ----------

function renderPlan() {
  reportUI?.refreshAccess();
  const me = account.info();
  const signed = account.signedIn();
  const serverLogin = appConfig.backend?.session_login === true;
  const singleAccount = appConfig.backend?.single_account === true;
  const reportPreview = appConfig.reports?.owner_preview === true;
  $('plan-email-row').hidden = serverLogin;
  $('plan-signin-help').textContent = reportPreview
    ? 'Sign in for Game reports in the private preview. Your saved reviews stay on this device.' : serverLogin
    ? 'Sign in for the coach. Your reviews stay on this device.'
    : 'Sign in for the coach. No password: we email you a code. Your reviews stay on this device.';
  $('plan-send').textContent = serverLogin ? 'Sign in' : 'Send me a code';
  $('plan-delete').hidden = singleAccount;
  $('plan-out').hidden = signed;
  $('plan-in').hidden = !signed;
  if (signed && me) {
    $('plan-who').textContent = me.email || '';
    $('plan-usage').textContent = me.usage_summary || (me.owner ? 'Owner account: no limits.'
      : `${me.active ? `Coach plan (${me.plan || 'monthly'})` : 'No plan yet'}. This month: ${me.usage.coach} of ${me.quota.coach} coach questions.`);
    $('plan-buy').hidden = singleAccount || reportPreview || me.active;
    const price = (plan, fallback) => appConfig.plans?.[plan] ? `${fallback} · ${appConfig.plans[plan]}` : fallback;
    $('plan-monthly').textContent = price('monthly', 'Subscribe monthly');
    $('plan-annual').textContent = price('annual', 'Subscribe yearly');
    $('plan-manage-row').hidden = !me.active || me.owner;
  }
  showPlusCard();
  if (state.node) renderExplain();
}

function togglePlan() {
  toggleSettings(true);
}

const planStatus = (t) => { $('plan-status').textContent = t || ''; };

async function planStep(fn, busyText, doneText = '') {
  planStatus(busyText);
  try {
    const out = await fn();
    planStatus(typeof doneText === 'function' ? doneText(out) : doneText);
  } catch (e) {
    planStatus(e.message);
  }
}

$('chat-plus-signin').onclick = () => {
  if (appConfig.backend?.session_login === true) return location.assign('/start');
  togglePlan();
  $('plan-email').focus();
};
$('plan-send').onclick = () => planStep(async () => {
  if (appConfig.backend?.session_login === true) return location.assign('/start');
  await account.sendCode($('plan-email').value);
  $('plan-code-row').hidden = false;
  $('plan-code-actions').hidden = false;
  $('plan-code').focus();
}, 'Sending…', 'We emailed you a code.');
$('plan-enter').onclick = () => planStep(async () => {
  await account.enterCode($('plan-code').value);
  $('plan-code').value = '';
  $('plan-code-row').hidden = true;
  $('plan-code-actions').hidden = true;
}, 'Signing in…');
$('plan-monthly').onclick = () => planStep(() => account.subscribe('monthly'), 'Opening the checkout…');
$('plan-annual').onclick = () => planStep(() => account.subscribe('annual'), 'Opening the checkout…');

// Back from the checkout (/pay sends you to /?paid=1): the plan switches on when Paddle's webhook
// reaches the service, usually within seconds; until then, "Activating…".
async function afterCheckout() {
  if (new URLSearchParams(location.search).get('paid') !== '1' || !account.signedIn()) return;
  history.replaceState(null, '', location.pathname);
  togglePlan();
  for (let i = 0; i < 20; i++) {
    planStatus('Activating your plan…');
    if ((await account.refreshMe())?.active) { planStatus('Your plan is active. Thank you!'); return; }
    await new Promise((r) => setTimeout(r, 3000));
  }
  planStatus('The payment is still being confirmed. It shows here once it is; reload in a minute.');
}
$('plan-manage').onclick = () => planStep(() => account.manage(), 'Opening…');
$('plan-signout').onclick = () => planStep(() => account.signOut());
$('plan-delete').onclick = () => {
  if (!confirm('Delete your account? This cancels your subscription and deletes everything stored for you on the service. ' +
               'The reviews on this device stay.')) return;
  planStep(() => account.deleteAccount(), 'Deleting…', 'Your account is deleted.');
};

function resetChat() {
  preparedPosition = null;
  $('chat-input').value = '';
  chat.history = [];
  $('chat-log').innerHTML = '';
  $('chat-count').textContent = '';
}

// Under an explanation the list of key moments folds to its title; the choice is remembered.
// Where there is nothing to explain the list is the page, always open (style.css).
function foldMoments(open) {
  $('moments').classList.toggle('collapsed', !open);
  $('moments-toggle').setAttribute('aria-expanded', String(open));
}
$('moments-toggle').onclick = () => {
  const open = $('moments').classList.contains('collapsed');
  foldMoments(open);
  localStorage.setItem('keyMomentsOpen', open ? '1' : '0');
};
foldMoments(localStorage.getItem('keyMomentsOpen') === '1');

$('chat-send').onclick = () => sendChat($('chat-input').value);
$('chat-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat($('chat-input').value); }
});
document.querySelectorAll('#chat-suggest .chip').forEach((b) => (b.onclick = () => sendChat(b.textContent)));

// ---------- controls ----------

function flip() {
  state.flipped = !state.flipped;
  const comparing = state.compare;
  show(state.node);
  if (comparing) openCompare(comparing);
  if (state.analysis) renderAnalysis(state.analysis);
}

function firstOfLine(node) {
  let n = node;
  while (n.parent && n.parent.kind === node.kind) n = n.parent;
  return n;
}

function nav(action) {
  if (state.compare) { show(state.node); return; } // any navigation closes Compare first
  const node = state.node;
  if (action === 'prev' && node.parent) show(node.parent);
  else if (action === 'next' && node.children[0]) show(node.children[0]);
  else if (action === 'start') show(isVariation(node) ? firstOfLine(node) : state.root);
  else if (action === 'end') { let n = node; while (n.children[0]) n = n.children[0]; show(n); }
}

function toGame() {
  if (state.compare) { show(state.node); return; }
  if (isVariation(state.node)) show(nearestGameNode(state.node));
}

document.querySelectorAll('[data-nav]').forEach((b) => (b.onclick = () => nav(b.dataset.nav)));
$('to-game').onclick = toGame;
$('flip').onclick = flip;
$('load').onclick = async () => {
  const text = $('input').value;
  await appReady;
  return load(text);
};
$('review').onclick = async () => { await appReady; return startReview(); };
$('account-form').onsubmit = async (e) => {
  e.preventDefault();
  if (!lookupEnabled) return;
  const ticket = ++submission;
  const lichess = $('user').value.trim(), chesscom = $('user-cc').value.trim();
  if (!lichess && !chesscom) {
    $('account-status').textContent = 'Enter a Lichess or chess.com username to find your games.';
    $($('source').value === 'chesscom' ? 'user-cc' : 'user').focus();
    return;
  }
  $('find-games').disabled = true;
  $('account-status').textContent = 'Finding your recent games…';
  const cfg = await saveSettings({ lichess_user: lichess, chesscom_user: chesscom });
  $('find-games').disabled = false;
  if (ticket !== submission) return;
  if (!cfg) {
    $('account-status').textContent = $('error').textContent;
  } else {
    const owner = recent;
    $('account-status').textContent = 'Finding your recent games for ' + savedNames() + '…';
    localStorage.setItem('user', lichess);
    localStorage.setItem('userCc', chesscom);
    $('auto-review-option').hidden = false;
    recent.loaded = false;
    await refreshLichessGames(true);
    if (ticket !== submission || owner !== recent) return;
    $('account-status').textContent = savedNames() + '. ' + (recent.offline ? 'Could not fetch games. Check your connection and try again.'
      : recent.errors.length ? recent.errors.join(' ')
      : recent.games.length ? 'Pick the games to review.'
      : 'No recent games found. Check your usernames or paste a game instead.');
    renderMyGames();
    if (compact.matches) setSheet('games');
  }
};
$('save-accounts').onclick = () => {
  if (!lookupEnabled) return;
  for (const id of ['user', 'user-cc']) $(id).value = $(`set-${id}`).value.trim();
  if ($('source').value === 'paste' || !$($('source').value === 'chesscom' ? 'user-cc' : 'user').value) pickSource($('user').value ? 'lichess' : 'chesscom');
  toggleSettings(false);
  $('account-form').requestSubmit();
};
$('settings-btn').onclick = () => toggleSettings();
$('settings-done').onclick = () => toggleSettings(false);
for (const [id, key] of [['show-mistakes', 'showMistakes'], ['show-highlights', 'showHighlights']]) {
  const control = $(id);
  control.checked = localStorage.getItem(key) !== '0';
  control.onchange = () => {
    localStorage.setItem(key, control.checked ? '1' : '0');
    if (!state.review) return;
    if (id === 'show-mistakes' && !control.checked) {
      const owner = state.compare || cardOwnerOf(state.node);
      if (owner?.kind === 'game' && !visibleMoment(owner)) show(owner);
    }
    refreshAnnotations(mainline());
  };
}
$('inaccuracies').onchange = async (e) => {
  e.target.blur();
  const cfg = await saveSettings({ explain_inaccuracies: e.target.checked });
  if (!cfg) { e.target.checked = !e.target.checked; return; }
  state.inaccuracies = !!cfg.explain_inaccuracies;
  if (state.review) {
    const at = state.node?.rec?.ply ?? 0;
    await openReview(state.review.id);
    const n = mainline()[at];
    if (n) show(n);
  }
};
$('autosync').onchange = async (e) => {
  if (!lookupEnabled) return;
  e.target.blur();
  const cfg = await saveSettings({ auto_sync: e.target.checked });
  if (!cfg) { e.target.checked = !e.target.checked; return; }
  if (cfg.auto_sync) startSync(); // turning it on reviews your newest game now
};
// ---------- My games: your recent online games; you pick which to review ----------

const picked = new Set();     // unreviewed games ticked for "Review selected"
const batch = { running: false };

function renderMyGames() {
  const box = $('mygames-list');
  const reviews = state.reviews || [];
  const reviewed = new Map(reviews.map((r) => [r.id, r]));
  const hasName = recent.accounts.some(Boolean);
  const section = (text) => box.insertAdjacentHTML('beforeend', `<h3 class="mg-section">${text}</h3>`);
  const note = (text) => { if (text) box.insertAdjacentHTML('beforeend', `<p class="muted">${text}</p>`); };
  const open = (id) => async () => { await openReview(id); if (compact.matches) setSheet('explain'); };
  const place = box.scrollTop;
  box.innerHTML = '';
  const shown = new Set();

  // One line per game: a box to tick or a dot when reviewed, who played, and when or how it went.
  // The rest (site, speed, result) is in the tooltip, and on wider lists in the line itself.
  const addRow = (g, r, names, facts) => {
    const row = document.createElement(r ? 'button' : 'div');
    row.className = `mg-row${r ? ' reviewed' : ''}${state.review?.id === g.id ? ' current' : ''}`;
    row.dataset.id = g.id;
    row.title = facts.filter(Boolean).join(', ');
    const more = `<span class="mg-more muted">${escapeHtml(facts.filter(Boolean).join(', '))}</span>`;
    if (r) {
      row.innerHTML = `<span class="mg-dot" aria-hidden="true"></span><span class="mg-what">${names}${more}</span>` +
        `<span class="counts" title="${r.blunders} blunders, ${r.mistakes} mistakes">${[r.blunders && `${r.blunders}??`, r.mistakes && `${r.mistakes}?`].filter(Boolean).join(' ')}</span>`;
      row.onclick = open(g.id);
    } else {
      const off = batch.running ? 'disabled' : '';
      row.innerHTML = `<label><input type="checkbox" ${picked.has(g.id) ? 'checked' : ''} ${off}><span class="mg-what">${names}${more}</span></label>` +
        `<span class="mg-day muted">${escapeHtml(shortDay(g.played))}</span><button class="soft mg-one" ${off}>Review</button>`;
      row.querySelector('input').onchange = (e) => { e.target.checked ? picked.add(g.id) : picked.delete(g.id); renderMyGamesFoot(); };
      row.querySelector('.mg-one').onclick = () => reviewBatch([g.id]);
    }
    box.appendChild(row);
  };
  const surname = (name) => String(name || '').trim().split(/\s+/).pop(); // usernames are one word
  const both = (g) => `<b title="${escapeHtml(g.white)} and ${escapeHtml(g.black)}">${escapeHtml(surname(g.white))}, ${escapeHtml(surname(g.black))}</b>`;

  if (!lookupEnabled) note(reviews.length ? '' : 'Reviewed games stay here, on this device.');
  else if (recent.version < 0) note('Could not read saved accounts. Reload to try again.');
  else if (!hasName) note(reviews.length ? '' : 'Enter a username to list your recent games. Reviewed games stay here, on this device.');
  else if (!recent.loaded) note(recent.offline ? 'Could not reach Lichess or chess.com. Are you online?' : recent.pending ? 'Fetching your recent games…' : 'Press Refresh to load your recent games.');
  else if (!recent.games.length) note('No games found for that username yet.');
  if (recent.errors.length) note(escapeHtml(recent.errors.join(' ')));
  for (const g of recent.games) {
    shown.add(g.id);
    addRow(g, reviewed.get(g.id), g.opponent ? `<b>${escapeHtml(g.opponent)}</b>` : both(g),
      [g.opponent && g.outcome, g.speed, gameDate(g.played), g.site]);
  }

  const others = reviews.filter((r) => !shown.has(r.id));
  if (others.length && recent.games.length) section('Other reviews');
  for (const r of others) {
    addRow(r, r, both(r), [gameDate(r.played || r.date), r.result, siteOf(r) === 'pasted' ? '' : siteOf(r)]);
  }
  box.scrollTop = place;
  renderMyGamesFoot();
}

// "12 May", or the year for an older game.
function shortDay(played) {
  const [year, month, day] = (played || '').split(/[ T]/)[0].split(/[.-]/).map(Number);
  if (!year || !month || !day) return year ? String(year) : '';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return year === new Date().getFullYear() ? `${day} ${months[month - 1]}` : String(year);
}

function renderMyGamesFoot() {
  for (const id of [...picked]) if ((state.reviews || []).some((r) => r.id === id)) picked.delete(id);
  const open = recent.games.filter((g) => !(state.reviews || []).some((r) => r.id === g.id));
  const btn = $('mygames-review');
  btn.hidden = !open.length && !batch.running;
  btn.disabled = batch.running || !picked.size;
  btn.textContent = batch.running ? 'Reviewing…' : picked.size ? `Review ${picked.size} selected` : 'Review selected';
  $('mygames-newest').hidden = !open.length || batch.running;
}

// The newest 5 games you haven't reviewed, skipping the ones you have.
function pickNewest(n = 5) {
  picked.clear();
  const done = new Set((state.reviews || []).map((r) => r.id));
  for (const g of recent.games) {
    if (picked.size >= n) break;
    if (!done.has(g.id)) picked.add(g.id);
  }
  renderMyGames();
}

// Reviews run one after another; each finished game shows ✓ in the list at once, so you can
// open it while the rest continue. At the end the first one opens, unless you moved on.
async function reviewBatch(ids) {
  if (!lookupEnabled || batch.running || !ids.length) return;
  const owner = recent;
  if (await readAccounts() || owner !== recent || batch.running) {
    if (owner !== recent && gamesVisible()) refreshLichessGames();
    return;
  }
  batch.running = true;
  picked.clear();
  renderMyGames();
  const startedOn = state.review?.id ?? null;
  let first = null;
  try {
    for (let i = 0; i < ids.length; i++) {
      const prefix = ids.length > 1 ? `Game ${i + 1} of ${ids.length}: ` : '';
      let job;
      if (owner !== recent) break;
      try { ({ job } = await api('/api/recent/review', { id: ids[i], version: owner.version })); }
      catch (e) { await checkAccounts(); showError(e.message); continue; }
      for (;;) {
        let s;
        try { s = await api('/api/review/status', { job }); } catch (e) { showError(e.message); break; }
        if (s.state === 'done') { first ??= s.id; break; }
        if (s.state === 'error') { showError('Review failed: ' + s.error); break; }
        setProgress(`${prefix ? `${prefix}judging` : 'Judging'} the moves${s.total ? `: ${s.done} of ${s.total}` : ''}…`, (i + (s.total ? s.done / s.total : 0)) / ids.length);
        await new Promise((r) => setTimeout(r, 800));
      }
      await refreshReviews();
    }
  } finally {
    batch.running = false;
    setProgress('');
    renderMyGames();
  }
  if (first && (state.review?.id ?? null) === startedOn) openReview(first);
}

$('mygames-refresh').onclick = () => { recent.loaded = false; renderMyGames(); refreshLichessGames(true); };
$('mygames-newest').onclick = () => pickNewest(5);
$('mygames-review').onclick = () => reviewBatch(recent.games.map((g) => g.id).filter((id) => picked.has(id)));
// What if is on unless you turned it off (it costs only engine time on this device, no LLM).
$('whatif').checked = localStorage.getItem('whatif') !== '0';
$('whatif').onchange = (e) => { localStorage.setItem('whatif', e.target.checked ? '1' : '0'); e.target.blur(); renderExplain(); };
document.addEventListener('keydown', (e) => {
  // Text fields keep their keys; checkboxes and buttons do not.
  const t = e.target;
  if (t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || (t.tagName === 'INPUT' && t.type !== 'checkbox')) return;
  const map = { ArrowLeft: 'prev', ArrowRight: 'next', Home: 'start', End: 'end' };
  if (map[e.key]) { e.preventDefault(); nav(map[e.key]); } // the only keyboard shortcuts: navigation
});

// The desktop divider changes the shared board size, including Compare and the eval bar.
function initBoardSplitter() {
  const divider = $('board-splitter'), main = divider.parentElement;
  const key = 'boardPanelWidth';
  let preferred = null, drag = null;
  try {
    const saved = Number(localStorage.getItem(key));
    if (Number.isFinite(saved) && saved >= 280 && saved <= 4000) preferred = saved;
  } catch { /* resizing still works when storage is unavailable */ }

  // Everything right of the divider is the explanation; it keeps at least --explanation-min.
  function bounds() {
    const css = getComputedStyle(main);
    const right = main.getBoundingClientRect().right - parseFloat(css.paddingRight) - divider.getBoundingClientRect().right;
    const available = $('board-wrap').getBoundingClientRect().width + right - parseFloat(css.getPropertyValue('--explanation-min'));
    return { min: 280, max: Math.max(280, Math.floor(available)) };
  }
  function apply(width) {
    if (phone.matches) return;
    const { min, max } = bounds();
    const size = Math.round(Math.max(min, Math.min(max, width)));
    main.style.setProperty('--board', `${size}px`);
    divider.setAttribute('aria-valuemin', min);
    divider.setAttribute('aria-valuemax', max);
    divider.setAttribute('aria-valuenow', size);
    divider.setAttribute('aria-valuetext', `Board width ${size} pixels`);
    cg.redrawAll(); miniA.redrawAll(); miniB.redrawAll();
  }
  function remember() {
    preferred = $('board-wrap').getBoundingClientRect().width;
    try { localStorage.setItem(key, String(preferred)); } catch { /* optional persistence */ }
  }
  function finish() {
    if (!drag) return;
    drag = null;
    document.body.classList.remove('resizing-board');
    if (!phone.matches) remember();
  }
  function update() {
    finish();
    main.style.removeProperty('--board');
    if (!phone.matches) apply(preferred ?? $('board-wrap').getBoundingClientRect().width);
  }
  divider.addEventListener('pointerdown', e => {
    if (phone.matches || e.button !== 0) return;
    e.preventDefault();
    divider.focus({ preventScroll: true });
    drag = { id: e.pointerId, x: e.clientX, width: $('board-wrap').getBoundingClientRect().width };
    divider.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing-board');
  });
  divider.addEventListener('pointermove', e => {
    if (drag?.id === e.pointerId) apply(drag.width + e.clientX - drag.x);
  });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) divider.addEventListener(event, finish);
  divider.addEventListener('keydown', e => {
    if (phone.matches || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    const { min, max } = bounds();
    const current = $('board-wrap').getBoundingClientRect().width;
    apply(e.key === 'Home' ? min : e.key === 'End' ? max : current + (e.key === 'ArrowRight' ? 20 : -20));
    remember();
  });
  divider.addEventListener('dblclick', () => {
    preferred = null;
    try { localStorage.removeItem(key); } catch { /* optional persistence */ }
    update();
  });
  window.addEventListener('resize', update);
  update();
}

initBoardSplitter();
// Finish startup before user load/review/chat actions.
const appReady = init();
