import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { applyCommand, createInitialState } from '../js/rules.js';

const script = readFileSync(new URL('../score-script.js', import.meta.url), 'utf8');
const players = [{ id: 'alice' }, { id: 'bob' }];
function host() {
  const sandbox = {};
  runInNewContext(script, sandbox);
  const game = sandbox.game;
  let state;
  const invoke = (event, ctx) => {
    const result = JSON.parse(JSON.stringify(game[event]({ sessionState: state, players, now: 100, random: 0.1, ...ctx })));
    if (result.sessionState) state = result.sessionState;
    return result;
  };
  return {
    start: (ctx) => invoke('createSession', ctx),
    tick: (now) => invoke('onTick', { now }),
    command: (from, data) => invoke('onPlayerMessage', { message: { from, data } }),
  };
}

test('queue and invite sessions run the same authoritative classic rules', () => {
  for (const origin of [{ matchmaking: { queue: 'classic' } }, {}]) {
    for (const cells of [[0, 3, 1, 4, 2], [0, 1, 2, 4, 3, 5, 7, 6, 8]]) {
      const session = host();
      assert.equal(session.start(origin).sessionState.turn, 1);
      const sync = session.command('bob', { type: 'sync' });
      assert.deepEqual(sync.broadcast[0].to, ['bob']);
      assert.equal(session.command('mallory', { type: 'sync' }).ok, false);
      assert.equal(session.command('bob', { type: 'place', cell: 4, version: 0 }).ok, false);
      assert.equal(session.command('alice', { type: 'result', scores: { 'high-score': 99999 } }).ok, false);
      let expected = createInitialState({});
      for (const [version, cell] of cells.entries()) {
        const player = expected.currentPlayer;
        const id = players[player - 1].id;
        const actual = session.command(id, { type: 'place', cell, version, player: 3 - player });
        assert.equal(actual.ok, true);
        expected = applyCommand(expected, { type: 'place', cell, player }).state;
        assert.deepEqual(actual.sessionState.board, expected.board);
        assert.equal(actual.sessionState.status, expected.status);
        assert.equal(actual.sessionState.winner, expected.winner);
        assert.deepEqual(actual.sessionState.line, expected.winLine);
        assert.equal(!!actual.result, expected.status === 'terminal');
        assert.equal(session.command(id, { type: 'place', cell, version }).ok, false);
      }
    }
  }
});

test('timeout and resignation finish from the authenticated seat', () => {
  const session = host();
  const start = session.start({});
  assert.equal(session.tick(start.sessionState.deadline - 1).result, undefined);
  assert.equal(session.tick(start.sessionState.deadline).sessionState.winner, 2);
  assert.equal(session.tick(start.sessionState.deadline + 1).result, undefined);
  session.start({});
  assert.equal(session.command('bob', { type: 'resign', player: 1 }).sessionState.winner, 1);
});

test('one-player score sessions still post existing leaderboard results', () => {
  const session = host();
  const solo = { players: [{ id: 'alice' }, { id: 'ai', ai: true }] };
  assert.equal(session.start(solo).sessionState.kind, 'solo');
  const posted = session.command('alice', { type: 'result', scores: { 'high-score': 500 } });
  assert.deepEqual(posted.scores, { 'high-score': { alice: 500 } });
  assert.deepEqual(posted.broadcast[0].data.accepted, ['high-score']);
  assert.equal(session.start({ ...solo, matchmaking: { queue: 'classic' } }).ok, false);
});
