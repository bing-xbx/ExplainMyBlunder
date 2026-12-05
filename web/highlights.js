// Positive move commentary from the played game and the settled engine continuation.
const VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

export function materialOf(rec) {
  return rec.material || materialFromFen(rec.fen);
}

function materialFromFen(fen) {
  const out = { white: 0, black: 0 };
  for (const ch of fen.split(' ')[0]) {
    const v = VALUES[ch.toLowerCase()];
    if (v) out[ch === ch.toUpperCase() ? 'white' : 'black'] += v;
  }
  return out;
}

const PIECES = { q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };

function missingPieces(before, after, color) {
  const groups = [];
  for (const [key, name] of Object.entries(PIECES)) {
    const symbol = color === 'white' ? key.toUpperCase() : key;
    const count = before.split(symbol).length - after.split(symbol).length;
    if (count === 1) groups.push('a ' + name);
    if (count > 1) groups.push((['', '', 'two', 'three', 'four'][count] || count) + ' ' + name + 's');
  }
  return groups.join(' and ');
}

function explainReply(records, ply, rows, color, mate) {
  const reply = rows[1], facts = reply.facts || {};
  const fork = facts.fork?.length >= 2 ? facts.fork.slice(0, 2) : [];
  let last = rows.length - 1;
  if (!mate) {
    while (last > 0 && !/[x=]/.test(rows[last].san)) last--;
    if (last < 1 || (!fork.length && !/[x=+#]/.test(reply.san))) return null;
    // A later gain after quiet maneuvering cannot be credited to this reply.
    for (let i = 2; i <= last; i++) {
      if (!/[x=+#]/.test(rows[i].san) && !rows[i-1].san.endsWith('+') && !(i === 2 && fork.length)) return null;
    }
  }
  let action;
  if (fork.length) action = ' forks ' + fork.map(t => 'the ' + t.piece + ' on ' + t.square).join(' and ');
  else if (facts.captures) {
    const square = reply.uci.slice(2, 4);
    const ep = facts.captures === 'pawn' && facts.piece === 'pawn' && !pieceOn(rows[0].fen, square);
    action = ' captures the ' + facts.captures + ' on ' + (ep ? square[0] + reply.uci[1] + ' en passant' : square);
  } else if (reply.san.endsWith('+')) action = ' gives check';
  else action = '';
  const side = color === 'white' ? 'White' : 'Black';
  const sequence = rows.slice(2, last + 1);
  const played = sequence.every((r, i) => r.uci === records[ply + i + 1]?.uci);
  const prefix = sequence.length ? (played ? ' The game continued ' : ' One engine continuation is ') + sequence.map(r => r.san).join(' ') + '.' : '';
  if (mate) return reply.san + action + '.' + prefix + ' ' + side + ' delivers checkmate with ' + rows[last].san + '.';
  const before = records[ply-2].fen.split(' ')[0], after = rows[last].fen.split(' ')[0];
  const captured = missingPieces(before, after, color === 'white' ? 'black' : 'white');
  const lost = missingPieces(before, after, color);
  const promotion = rows.slice(0, last + 1).find(r => r.san.includes('='));
  if (!promotion && !sequence.length && !fork.length && !lost && facts.captures && captured === 'a ' + facts.captures) {
    return reply.san + action.replace(' captures ', ' wins ') + '.';
  }
  const result = promotion ? promotion.san + ' promotes the pawn to a ' + PIECES[promotion.san.match(/=([QRBN])/)[1].toLowerCase()] + '.' :
    (captured ? side + ' wins ' + captured + (lost ? ' for ' + lost : '') + '.' : '');
  if (!result) return null;
  return reply.san + action + '.' + prefix + ' ' + result;
}

function pieceOn(fen, square) {
  const rank = fen.split(' ')[0].split('/')[8 - Number(square[1])];
  return rank.replace(/[1-8]/g, n => '.'.repeat(Number(n)))[square.charCodeAt(0) - 97] !== '.';
}

export function gameHighlights(records, moments) {
  const judged = new Map(moments.map(m => [m.index, m]));
  const highlights = [];
  for (let ply = 1; ply < records.length; ply++) {
    const rec = records[ply], previous = records[ply - 1];
    const color = previous.turn;
    const win = color === 'white' ? '1-0' : '0-1';
    const move = { ply, color, san: rec.san };
    if (rec.check && rec.outcome === win) {
      highlights.push({ ...move, kind: 'checkmate', text: 'This move delivered checkmate.' });
      continue;
    }
    const card = judged.get(ply - 1)?.card;
    if (ply < 2 || judged.get(ply)?.judgement || card?.kind !== 'allowed') continue;
    const line = card.lineA, rows = line?.plies;
    if (line?.openCapture || !Array.isArray(rows) || rows.length < 2 || rows.length !== line.end) continue;
    if (rows[0].uci !== previous.uci || rows[0].fen !== previous.fen ||
        rows[1].uci !== rec.uci || rows[1].fen !== rec.fen) continue;
    const end = rows[rows.length - 1];
    const mate = end.outcome === win && end.check;
    if (!mate && (end.outcome || line.projectedMate)) continue;
    const opponent = rec.turn;
    const before = materialFromFen(records[ply - 2].fen), after = materialFromFen(end.fen);
    const gain = after[color] - after[opponent] - (before[color] - before[opponent]);
    if (!mate && gain <= 0) continue;
    const text = explainReply(records, ply, rows, color, mate);
    if (text) highlights.push({ ...move, kind: mate ? 'mating_reply' : 'material_reply', text });
  }
  return highlights;
}
