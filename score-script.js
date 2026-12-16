// StarHermit authority for classic online matches and solo leaderboard posts.
//
// Flow (StarHermit.submitScores in starhermit-sdk.js): the client opens a practice
// session (POST /games/{slug}/sessions/ai), sends {type:'result', scores:{key:n}} on
// the gameplay socket, and this script range-checks each score against its board and
// returns it in `scores`, then ends the session. Runs in the platform's Jint sandbox:
// one file, no imports, no Date/Math.random.
'use strict';

// BOARDS:BEGIN — JSON, read by tools/leaderboards.mjs to create the boards.
var BOARDS = {
  "high-score": { "name": "High score", "scoreType": "integer", "sortDirection": "desc", "minScore": 0, "maxScore": 100000 }
};
// BOARDS:END

function valid(board, v) {
  if (typeof v !== 'number' || !isFinite(v)) return false;
  if (board.scoreType !== 'decimal' && Math.floor(v) !== v) return false;
  if (board.scoreType === 'time-ms' && v < 0) return false;
  if (board.minScore != null && v < board.minScore) return false;
  if (board.maxScore != null && v > board.maxScore) return false;
  return true;
}

var LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
var TURN_MS = 60000;

function broadcastMatch(state, to) {
  var output = { ok: true, sessionState: state, broadcast: [{ to: to || 'all', data: { type: 'alignment', match: state } }] };
  if (state.status === 'terminal') {
    output.result = { kind: state.winner ? (state.winner === 1 ? 'x' : 'o') : 'draw', reason: state.reason };
  }
  return output;
}

function endMatch(state, winner, reason) {
  state.status = 'terminal';
  state.winner = winner;
  state.reason = reason;
  state.summary = { status: 'finished' };
  return broadcastMatch(state);
}

function expiredMatch(state, now) {
  if (state && state.kind === 'match' && state.status === 'active' && now >= state.deadline) {
    return endMatch(state, state.turn === 1 ? 2 : 1, 'timeout');
  }
  return null;
}

function startMatch(ctx, humans) {
  var first = ctx.random < 0.5 ? 0 : 1;
  var ids = [humans[first].id, humans[1 - first].id];
  var deadline = ctx.now + TURN_MS;
  return broadcastMatch({
    kind: 'match', board: [0, 0, 0, 0, 0, 0, 0, 0, 0], ids: ids, turn: 1, version: 0,
    status: 'active', winner: 0, reason: null, line: null, deadline: deadline,
    summary: { status: 'active', turnPlayerId: ids[0], deadline: deadline },
  });
}

function matchCommand(ctx, state, data) {
  var from = ctx.message.from;
  var seat = state.ids.indexOf(from) + 1;
  if (!seat) return { ok: false, error: 'Not a player' };
  if (state.status !== 'active') return { ok: false, error: 'Round finished' };
  var timeout = expiredMatch(state, ctx.now);
  if (timeout) return timeout;
  if (data.type === 'sync') return broadcastMatch(state, [from]);
  if (data.type === 'resign') return endMatch(state, 3 - seat, 'resign');
  if (data.type !== 'place' || data.version !== state.version || seat !== state.turn ||
      !Number.isInteger(data.cell) || data.cell < 0 || data.cell >= 9 || state.board[data.cell] !== 0) {
    return { ok: false, error: 'Illegal move' };
  }
  state.board[data.cell] = seat;
  state.version++;
  state.line = LINES.find(function (line) {
    return line.every(function (cell) { return state.board[cell] === seat; });
  }) || null;
  if (state.line) return endMatch(state, seat, 'line-complete');
  if (state.version === 9) return endMatch(state, 0, 'board-full');
  state.turn = 3 - seat;
  state.deadline = ctx.now + TURN_MS;
  state.summary = { status: 'active', turnPlayerId: state.ids[state.turn - 1], deadline: state.deadline };
  return broadcastMatch(state);
}

globalThis.game = {
  tickRateHz: 0.5,
  queues: [{ key: 'classic', teams: 2, teamSize: 1 }],

  createSession: function (ctx) {
    var humans = ctx.players.filter(function (p) { return !p.ai; });
    if (humans.length === 2) return startMatch(ctx, humans);
    if (humans.length !== 1 || ctx.matchmaking) return { ok: false, error: 'Two players required' };
    return { ok: true, sessionState: { kind: 'solo', startedAt: ctx.now, summary: { status: 'active' } } };
  },

  onPlayerMessage: function (ctx) {
    var data = ctx.message.data || {};
    if (ctx.sessionState && ctx.sessionState.kind === 'match') return matchCommand(ctx, ctx.sessionState, data);
    if (data.type !== 'result' || !data.scores || typeof data.scores !== 'object') {
      return { ok: false, error: 'Unknown command' };
    }
    var from = ctx.message.from;
    var scores = {}, accepted = [], n = 0;
    for (var key in BOARDS) {
      if (!Object.prototype.hasOwnProperty.call(BOARDS, key)) continue;
      if (!Object.prototype.hasOwnProperty.call(data.scores, key) || n >= 16) continue;
      var v = data.scores[key];
      if (!valid(BOARDS[key], v)) continue;
      scores[key] = {}; scores[key][from] = v; accepted.push(key); n++;
    }
    var state = ctx.sessionState || {};
    state.summary = { status: 'finished' };
    return {
      ok: true,
      sessionState: state,
      scores: scores,
      broadcast: [{ to: [from], data: { type: 'result-ack', accepted: accepted } }],
      result: { kind: 'finished', reason: 'result' }
    };
  },

  onTick: function (ctx) { return expiredMatch(ctx.sessionState, ctx.now) || { ok: true }; }
};
