// Session layer: owns the game-state machine, issues validated commands to
// the rules engine, drives the practice AI, accumulates authoritative
// (platform-time) clocks, records replay envelopes and manages series,
// undo and lesson flows. Rendering and UI consume immutable snapshots.
import {
  createInitialState, applyCommand, legalCells, scoreBreakdown, stateHash,
  createReplayEnvelope, serialize, deserialize, defaultConfig,
} from './rules.js';
import { PracticeAI, difficultyById } from './ai.js';
import { unlockAchievement, dailyStreak, roundRecordKey } from './storage.js';
import { LESSONS, JOURNEY_STAGES, CONTENT_VERSION } from './content.js';

let idCounter = 0;
/** A match id (command ids); no crypto needed. */
export function randomId() {
  idCounter = (idCounter + 1) >>> 0;
  return 'm-' + Math.floor(Math.random() * 1e9).toString(36) + '-' + idCounter.toString(36);
}

export const PHASE = {
  BOOT: 'boot',
  TITLE: 'title',
  PROFILE: 'profile-ready',
  MODE_SELECT: 'mode-select',
  PREPARING: 'preparing',
  TUTORIAL: 'tutorial',
  COUNTDOWN: 'countdown',
  ACTIVE: 'active',
  PAUSED: 'paused',
  RECONNECTING: 'reconnecting',
  RESOLVING: 'resolving',
  RESULTS: 'results',
  PROGRESSION: 'progression',
};

const BUILD_VERSION = '1.0.0';

class Emitter {
  constructor() {
    this.listeners = {};
  }
  on(event, fn) {
    (this.listeners[event] ||= []).push(fn);
    return () => this.off(event, fn);
  }
  off(event, fn) {
    this.listeners[event] = (this.listeners[event] || []).filter((f) => f !== fn);
  }
  emit(event, payload) {
    for (const fn of (this.listeners[event] || []).slice()) fn(payload);
  }
}

export class GameSession extends Emitter {
  // timers: { setTimeout, clearTimeout, setInterval, clearInterval } (the
  // engine client passes fixed-step timers so rounds replay exactly; default
  // the host's). think(ai, state, player, done): the AI's move, done(cell,
  // rngState) — the engine client searches on a worker; by default the
  // search runs here at once.
  constructor({ platform, store, audio, timers, think }) {
    super();
    this.timers = timers || globalThis;
    this.think = think || ((ai, state, player, done) => done(ai.chooseCell(state, player), ai.rng.state));
    this.aiToken = 0;
    this.platform = platform;
    this.store = store;
    this.audio = audio;
    this.phase = PHASE.BOOT;
    this.phaseOwner = 'bootstrap';
    this.phaseReason = 'init';
    this.match = null; // current match context
    this.state = null; // current rules snapshot (immutable)
    this.stateStack = []; // for undo
    this.turnStartedAt = 0;
    this.pausedAccumMs = 0;
    this.aiTimer = null;
    this.clockTimer = null;
    this.resolveTimer = null;
    this.lesson = null; // active lesson context
    this.masteryStageIds = JOURNEY_STAGES.filter((s) => s.mastery).map((s) => s.id);
  }

  setPhase(phase, owner, reason) {
    if (this.phase === phase) return;
    this.phase = phase;
    this.phaseOwner = owner;
    this.phaseReason = reason;
    this.emit('phase', { phase, owner, reason });
  }

  // ---- match lifecycle ----

  // options: { mode, config, seed, ai, humanPlayer, series, contentId, theme,
  //           ranked, assists, par, goals, contentName }
  startMatch(options) {
    this.clearTimers();
    const aiDifficulty = options.ai ? difficultyById(options.ai) : null;
    const assists = { ...(options.assists || {}) };
    const config = defaultConfig({ ...(options.config || {}) });
    if (assists.timingAssist) {
      // Opting into timing assistance marks the match unranked even on
      // rulesets without a clock, so the UI promise stays consistent.
      if (config.timeLimitMs > 0) config.timeLimitMs = Math.floor(config.timeLimitMs * 1.5);
      assists.timingAssistApplied = true;
    }
    this.match = {
      id: randomId(),
      initialOptions: JSON.parse(JSON.stringify(options)),
      mode: options.mode || 'practice',
      contentId: options.contentId || null,
      contentName: options.contentName || 'Friendly Round',
      config,
      seed: options.seed >>> 0,
      aiDifficulty,
      humanPlayer: options.humanPlayer || 1,
      seriesLength: options.series || 1,
      seriesNeeded: Math.floor((options.series || 1) / 2) + 1,
      roundIndex: 0,
      rounds: [], // {winner, reason, score (human), breakdown}
      seriesScore: { 1: 0, 2: 0 },
      theme: options.theme || 'slate',
      ranked: !!options.ranked,
      assists,
      par: options.par || { marks: 5, timeMs: 90000 },
      goals: options.goals || ['win-series'],
      startedAt: this.platform.serverNow(),
    };
    this.ai = aiDifficulty ? new PracticeAI(aiDifficulty.id, this.match.seed ^ 0x51ab) : null;
    this.lesson = null;
    this.setPhase(PHASE.PREPARING, 'session', 'match-created');
    this.startRound();
  }

  startRound() {
    this.clearTimers();
    const m = this.match;
    m.roundIndex += 1;
    // Alternate who opens between rounds for fairness.
    const config = { ...m.config, firstPlayer: m.roundIndex % 2 === 1 ? m.config.firstPlayer : (m.config.firstPlayer === 1 ? 2 : 1) };
    this.state = createInitialState(config, (m.seed + m.roundIndex * 7919) >>> 0);
    this.stateStack = [this.state];
    this.replay = createReplayEnvelope({
      seed: this.state.seed, config, buildVersion: BUILD_VERSION, contentVersion: CONTENT_VERSION,
    });
    this.setPhase(PHASE.COUNTDOWN, 'session', `round-${m.roundIndex}`);
    this.emit('round-start', this.snapshotInfo());
    this.emit('state', this.state);
    const casualStart = ['practice', 'local'].includes(m.mode) && !config.timeLimitMs;
    const delay = casualStart ? 0 : this.audio?.settings?.accessibility?.reducedMotion ? 150 : 900;
    this.resolveTimer = this.timers.setTimeout(() => this.beginTurn(), delay);
  }

  beginTurn() {
    if (!this.state || this.state.status !== 'active') return;
    this.setPhase(PHASE.ACTIVE, 'session', 'turn-begin');
    this.turnStartedAt = this.platform.serverNow();
    this.startClockWatch();
    if (this.ai && this.state.currentPlayer !== this.match.humanPlayer) {
      this.scheduleAI();
    }
    this.emit('state', this.state);
  }

  scheduleAI() {
    const thinking = 450 + (this.state.turnNumber % 3) * 150; // readable pace, not instant
    this.aiTimer = this.timers.setTimeout(() => {
      if (this.phase !== PHASE.ACTIVE || !this.state || this.state.status !== 'active') return;
      const player = this.state.currentPlayer;
      this.askAI(this.state, player, (cell) => {
        if (this.phase !== PHASE.ACTIVE || !this.state || this.state.status !== 'active' || this.state.currentPlayer !== player) return;
        if (cell >= 0) this.commit({ player, type: 'place', cell });
      });
    }, thinking);
  }

  // The AI's choice through think(); a pause, undo or new round in the
  // meantime drops the answer (and leaves the AI's stream as it was).
  askAI(state, player, use) {
    const token = ++this.aiToken;
    const ai = this.ai;
    this.thinking = true;
    this.think(ai, state, player, (cell, rngState) => {
      if (token !== this.aiToken || ai !== this.ai) return;
      this.thinking = false;
      if (rngState != null) ai.rng.state = rngState >>> 0;
      use(cell);
    });
  }

  // Human (or AI) entry point: build a validated command and apply it.
  placeCell(cell, player = this.match?.mode === 'local' ? this.state?.currentPlayer : this.match?.humanPlayer) {
    if (this.phase !== PHASE.ACTIVE) return { ok: false, reason: 'not-active' };
    return this.commit({ player, type: 'place', cell });
  }

  resign() {
    if (!this.state || this.state.status !== 'active') return { ok: false, reason: 'not-active' };
    const player = this.match?.mode === 'local' ? this.state.currentPlayer : this.match?.humanPlayer;
    return this.commit({ player: player || this.state.currentPlayer, type: 'resign' });
  }

  commit({ player, type, cell }) {
    if (!this.state) return { ok: false, reason: 'no-state' };
    const elapsedMs = Math.max(0, this.platform.serverNow() - this.turnStartedAt);
    const cmd = {
      id: `${this.match.id}-r${this.match.roundIndex}-t${this.state.turnNumber}`,
      player, type, cell, elapsedMs,
    };
    const res = applyCommand(this.state, cmd);
    if (!res.ok) {
      // A rejected command still mutates authoritative state (it counts an
      // invalid action against the actor), so the replay envelope must record
      // it too — otherwise the invalid-action count can never be reproduced
      // from the accepted-only command log and every later hash mismatches.
      // Duplicate-command rejects are idempotent no-ops (no state change), so
      // they are deliberately not recorded.
      if (res.reason !== 'duplicate-command') {
        this.state = res.state; // counts invalids
        this.replay.commands.push(cmd);
        this.replay.stateHashes.push(stateHash(this.state));
      }
      this.emit('invalid', { reason: res.reason, cell, player });
      this.emit('state', this.state);
      return res;
    }
    this.state = res.state;
    this.stateStack.push(this.state);
    this.replay.commands.push(cmd);
    this.replay.stateHashes.push(stateHash(this.state));
    this.emit('move', { cmd, state: this.state });
    this.emit('state', this.state);
    if (this.audio) {
      if (type === 'place') this.audio.placeImpact(player);
    }
    if (this.state.status === 'terminal') {
      this.finishRound();
    } else {
      this.turnStartedAt = this.platform.serverNow();
      if (this.audio) this.audio.turnPass();
      if (this.ai && this.state.currentPlayer !== this.match.humanPlayer) this.scheduleAI();
    }
    return res;
  }

  startClockWatch() {
    this.stopClockWatch();
    const limit = this.state?.config?.timeLimitMs;
    if (!limit) return;
    this.clockTimer = this.timers.setInterval(() => {
      if (this.phase !== PHASE.ACTIVE || !this.state || this.state.status !== 'active') return;
      const player = this.state.currentPlayer;
      const used = this.state.playerTimeMs[player] + (this.platform.serverNow() - this.turnStartedAt);
      const remaining = limit - used;
      this.emit('clock', { player, remainingMs: Math.max(0, remaining), limitMs: limit });
      if (remaining <= 0) {
        this.commit({ player, type: 'timeout' });
      } else if (remaining < 5000 && Math.floor(remaining / 1000) !== Math.floor((remaining + 250) / 1000)) {
        if (this.audio) this.audio.clockWarning();
      }
    }, 250);
  }

  stopClockWatch() {
    if (this.clockTimer) this.timers.clearInterval(this.clockTimer);
    this.clockTimer = null;
  }

  finishRound() {
    this.stopClockWatch();
    if (this.aiTimer) this.timers.clearTimeout(this.aiTimer);
    this.setPhase(PHASE.RESOLVING, 'session', this.state.terminalReason);
    const m = this.match;
    const s = this.state;
    m.seriesScore[s.winner] = (m.seriesScore[s.winner] || 0) + (s.winner ? 1 : 0);
    const diffPct = m.aiDifficulty ? m.aiDifficulty.difficultyPct : 100;
    const breakdown = scoreBreakdown(s, m.humanPlayer, {
      parMs: m.par.timeMs, parMarks: m.par.marks, difficultyPct: diffPct,
    });
    this.replay.terminalResult = { winner: s.winner, reason: s.terminalReason };
    const roundResult = {
      round: m.roundIndex, winner: s.winner, reason: s.terminalReason,
      humanWon: s.winner === m.humanPlayer, draw: s.winner === 0,
      breakdown, replay: this.replay,
      humanMarks: s.marksPlaced[m.humanPlayer],
      humanTimeMs: s.playerTimeMs[m.humanPlayer],
    };
    m.rounds.push(roundResult);
    roundResult.record = this.recordRound(roundResult);
    this.emit('round-end', roundResult);
    if (this.audio) {
      if (roundResult.humanWon || (m.mode === 'local' && !roundResult.draw)) this.audio.win();
      else if (roundResult.draw) this.audio.draw();
      else this.audio.lose();
    }
    const delay = this.audio?.settings?.accessibility?.reducedMotion ? 400 : 1600;
    this.resolveTimer = this.timers.setTimeout(() => this.afterRound(roundResult), delay);
  }

  afterRound(roundResult) {
    const m = this.match;
    const decided =
      m.seriesScore[1] >= m.seriesNeeded ||
      m.seriesScore[2] >= m.seriesNeeded ||
      (m.mode === 'local' && m.roundIndex >= m.seriesLength) ||
      (m.seriesLength === 1);
    if (!decided) {
      this.startRound();
      return;
    }
    // Series decision: draws in a 1-round match stand; otherwise most round
    // wins takes the series, tie broken by total score components order.
    let outcome;
    if (m.seriesLength === 1) {
      outcome = roundResult.humanWon ? 'win' : roundResult.draw ? 'draw' : 'loss';
    } else {
      const aiPlayer = m.humanPlayer === 1 ? 2 : 1;
      if (m.seriesScore[m.humanPlayer] > m.seriesScore[aiPlayer]) outcome = 'win';
      else if (m.seriesScore[m.humanPlayer] < m.seriesScore[aiPlayer]) outcome = 'loss';
      else outcome = 'draw';
    }
    this.finishMatch(outcome);
  }

  finishMatch(outcome) {
    const m = this.match;
    const aggregate = this.aggregateScore(outcome);
    const result = {
      matchId: m.id, mode: m.mode, contentId: m.contentId, contentName: m.contentName,
      outcome, rounds: m.rounds, seriesScore: { ...m.seriesScore },
      breakdown: aggregate, theme: m.theme, ranked: m.ranked && !this.assistsUsed(),
      assistsUsed: this.assistsUsed(),
      durationMs: this.platform.serverNow() - m.startedAt,
      stars: 0,
      achievementsUnlocked: [],
    };
    if (m.mode === 'journey' && outcome === 'win') {
      result.stars = this.computeStars();
    }
    if (m.mode !== 'local') result.achievementsUnlocked = this.recordProgress(result);
    this.setPhase(PHASE.RESULTS, 'session', 'match-complete');
    this.emit('match-end', result);
    this.setPhase(PHASE.PROGRESSION, 'session', 'results-recorded');
  }

  aggregateScore(outcome) {
    const m = this.match;
    const byKey = new Map();
    for (const r of m.rounds) {
      for (const c of r.breakdown.components) {
        byKey.set(c.key, { key: c.key, label: c.label, value: (byKey.get(c.key)?.value || 0) + c.value });
      }
    }
    const components = [...byKey.values()];
    if (m.seriesLength > 1 && outcome === 'win') {
      components.push({ key: 'series', label: `Series won (best of ${m.seriesLength})`, value: 250 });
    }
    return { components, total: components.reduce((s, c) => s + c.value, 0) };
  }

  computeStars() {
    const m = this.match;
    let stars = 1;
    const wonRounds = m.rounds.filter((r) => r.humanWon);
    if (wonRounds.some((r) => r.humanMarks <= m.par.marks)) stars = 2;
    const totalTime = m.rounds.reduce((s, r) => s + r.humanTimeMs, 0);
    if (stars === 2 && totalTime <= m.par.timeMs) stars = 3;
    return stars;
  }

  assistsUsed() {
    const a = this.match?.assists || {};
    return !!(a.timingAssistApplied || a.undoUsed || a.hintUsed);
  }

  recordRound(round) {
    const prog = this.store.loadProgression();
    const { config, aiDifficulty, humanPlayer } = this.match;
    const key = roundRecordKey(this.match.mode, config, aiDifficulty?.id, humanPlayer);
    const record = (prog.stats.roundRecords[key] ||= {
      wins: 0, losses: 0, draws: 0, streak: 0, lastPlayedAt: 0,
    });
    const change = round.draw ? 0 : round.humanWon ? 1 : -1;
    record[round.draw ? 'draws' : round.humanWon ? 'wins' : 'losses']++;
    record.streak = change === 0 ? 0 : change + (Math.sign(record.streak) === change ? record.streak : 0);
    record.lastPlayedAt = this.platform.serverNow();
    this.emit('progress-saved', this.store.saveProgression(prog));
    return record;
  }

  // Persist progression and compute achievement unlocks.
  recordProgress(result) {
    const prog = this.store.loadProgression();
    const unlocked = [];
    const tryUnlock = (key) => {
      const r = unlockAchievement(prog, key, this.platform.serverNow());
      prog.achievements = r.progression.achievements;
      if (r.unlocked) unlocked.push(r.unlocked);
    };
    const wonRounds = result.rounds.filter((r) => r.humanWon).length;
    prog.stats.roundsPlayed += result.rounds.length;
    prog.stats.roundsWon += wonRounds;
    prog.stats.roundsDrawn += result.rounds.filter((r) => r.draw).length;
    prog.stats.totalScore += result.breakdown.total;
    const modeStats = (prog.stats.byMode[result.mode] ||= { played: 0, won: 0 });
    modeStats.played += 1;
    if (result.outcome === 'win') modeStats.won += 1;

    if (wonRounds > 0) tryUnlock('first_line');
    if (prog.stats.roundsPlayed >= 100) tryUnlock('century');
    if (
      result.outcome === 'win' && this.match.config.boardSize === 5 &&
      this.match.config.winLength === 4 && this.match.aiDifficulty?.id === 'expert'
    ) {
      tryUnlock('grand_slate');
    }

    if (result.mode === 'journey' && result.contentId) {
      const prev = prog.journey[result.contentId] || { stars: 0, bestScore: 0 };
      prog.journey[result.contentId] = {
        stars: Math.max(prev.stars, result.stars),
        bestScore: Math.max(prev.bestScore, result.breakdown.total),
        completedAt: this.platform.serverNow(),
      };
    }
    if (result.mode === 'challenge' && result.contentId && result.outcome === 'win') {
      const prev = prog.challenges[result.contentId] || { bestScore: 0 };
      prog.challenges[result.contentId] = {
        bestScore: Math.max(prev.bestScore, result.breakdown.total),
        completedAt: this.platform.serverNow(),
      };
    }
    if (result.mode === 'daily' && result.contentId) {
      const prev = prog.dailies[result.contentId];
      // Only the first (ranked) attempt of the day updates the daily record;
      // unranked replays never overwrite it. An assisted first attempt is
      // recorded but flagged as excluded from ranking.
      if ((result.ranked || !prev) && (!prev || result.breakdown.total > prev.score)) {
        prog.dailies[result.contentId] = {
          score: result.breakdown.total,
          won: result.outcome === 'win',
          completedAt: this.platform.serverNow(),
          excludedFromRanking: result.assistsUsed || !result.ranked,
        };
      }
      const todayIso = new Date(this.platform.serverNow()).toISOString().slice(0, 10);
      if (dailyStreak(prog.dailies, todayIso) >= 5) tryUnlock('daily_streak_5');
    }
    // Mastery achievement: all journey mastery stages completed.
    if (this.masteryStageIds?.length && this.masteryStageIds.every((id) => (prog.journey[id]?.stars || 0) > 0)) {
      tryUnlock('journey_mastery');
    }
    if (LESSONS.every((l) => prog.lessons[l.id])) tryUnlock('quick_study');

    const sealed = this.store.saveProgression(prog);
    // The platform adapter mirrors the sealed document to the cloud slot.
    this.emit('progress-saved', sealed);
    if (unlocked.length && this.audio) this.audio.achievement();
    return unlocked;
  }

  // ---- undo (practice & lessons only; marks the match as assisted) ----

  canUndo() {
    if (!this.match) return false;
    if (!['practice', 'learn', 'journey'].includes(this.match.mode)) return false;
    if (this.match.ranked) return false;
    if (!this.state || this.state.status !== 'active') return false;
    return this.stateStack.length > 1;
  }

  undo() {
    if (!this.canUndo()) return { ok: false, reason: 'undo-unavailable' };
    if (this.aiTimer) this.timers.clearTimeout(this.aiTimer);
    this.aiToken++;
    this.thinking = false;
    // Roll back to the most recent state where the human is to move.
    const human = this.match.humanPlayer;
    let target = null;
    for (let i = this.stateStack.length - 2; i >= 0; i--) {
      const s = this.stateStack[i];
      if (s.status === 'active' && s.currentPlayer === human) {
        target = i;
        break;
      }
    }
    if (target == null) return { ok: false, reason: 'nothing-to-undo' };
    this.stateStack = this.stateStack.slice(0, target + 1);
    this.state = this.stateStack[this.stateStack.length - 1];
    this.match.assists.undoUsed = true;
    this.turnStartedAt = this.platform.serverNow();
    this.emit('undo', { state: this.state });
    this.emit('state', this.state);
    if (this.audio) this.audio.uiBack();
    return { ok: true, state: this.state };
  }

  // ---- pause / resume (solo simulation freezes; UI never blocks rules) ----

  isPausable() {
    return [PHASE.ACTIVE, PHASE.TUTORIAL, PHASE.COUNTDOWN].includes(this.phase);
  }

  pause(reason = 'user') {
    if (!this.isPausable()) return false;
    if (this.aiTimer) { this.timers.clearTimeout(this.aiTimer); this.aiTimer = null; }
    this.aiToken++;
    this.thinking = false;
    // During countdown the round-opening timer is pending; freeze it too.
    if (this.resolveTimer) { this.timers.clearTimeout(this.resolveTimer); this.resolveTimer = null; }
    this.stopClockWatch();
    this.pausedFrom = this.phase;
    this.pausedAt = this.platform.serverNow();
    this.setPhase(PHASE.PAUSED, 'session', reason);
    this.saveLocalSnapshot();
    return true;
  }

  resume() {
    if (this.phase !== PHASE.PAUSED) return;
    const from = this.pausedFrom || PHASE.ACTIVE;
    this.pausedFrom = null;
    if (from === PHASE.COUNTDOWN) {
      // The countdown timer was cleared on pause; run the round opening now.
      this.beginTurn();
      return;
    }
    // Shift the turn clock forward by the paused span.
    this.turnStartedAt += this.platform.serverNow() - this.pausedAt;
    this.setPhase(from, 'session', 'resume');
    this.startClockWatch();
    if (this.state?.status === 'active' && this.state.currentPlayer !== this.match?.humanPlayer) {
      if (this.lesson) this.scheduleLessonAi();
      else if (this.ai) this.scheduleAI();
    }
    this.emit('state', this.state);
  }

  saveLocalSnapshot() {
    if (!this.match || this.state?.status !== 'active') return;
    // Lessons are short and restartable, and their lesson context is not part
    // of the snapshot — restoring one would leave the UI without it.
    if (['learn', 'online'].includes(this.match.mode)) return;
    this.store.saveSnapshot('active-match', {
      savedAt: this.platform.serverNow(),
      match: { ...this.match, rounds: this.match.rounds.map((r) => ({ ...r, replay: undefined })) },
      stateJson: serialize(this.state),
      stackJson: this.stateStack.map(serialize),
      replay: this.replay,
      pausedFrom: this.pausedFrom || this.phase,
      turnElapsed: Math.max(0, (this.phase === PHASE.PAUSED ? this.pausedAt : this.platform.serverNow()) - this.turnStartedAt),
    });
  }

  loadLocalSnapshot() {
    const snap = this.store.loadSnapshot('active-match');
    if (!snap || !snap.stateJson) return false;
    try {
      if (snap.match?.mode === 'learn') {
        // Lesson context is not snapshotted; never restore one.
        this.store.clearSnapshot('active-match');
        return false;
      }
      this.match = snap.match;
      this.state = deserialize(snap.stateJson);
      this.stateStack = (snap.stackJson || [snap.stateJson]).map(deserialize);
      this.ai = this.match.aiDifficulty ? new PracticeAI(this.match.aiDifficulty.id, this.match.seed ^ 0x51ab) : null;
      this.replay = createReplayEnvelope({ seed: this.state.seed, config: this.state.config, buildVersion: BUILD_VERSION, contentVersion: CONTENT_VERSION });
      if (snap.replay) this.replay = snap.replay;
      this.pausedAt = this.platform.serverNow();
      this.turnStartedAt = this.pausedAt - (Number.isFinite(snap.turnElapsed) ? Math.max(0, snap.turnElapsed) : 0);
      this.pausedFrom = snap.pausedFrom === PHASE.COUNTDOWN ? PHASE.COUNTDOWN : PHASE.ACTIVE;
      this.setPhase(PHASE.PAUSED, 'session', 'snapshot-restored');
      this.emit('state', this.state);
      return true;
    } catch {
      this.store.clearSnapshot('active-match');
      return false;
    }
  }

  hasLocalSnapshot() {
    return !!this.store.loadSnapshot('active-match');
  }

  discardLocalSnapshot() {
    this.store.clearSnapshot('active-match');
  }

  abandonMatch() {
    this.clearTimers();
    if (this.match?.mode !== 'online') this.discardLocalSnapshot();
    this.match = null;
    this.state = null;
    this.stateStack = [];
    this.setPhase(PHASE.MODE_SELECT, 'session', 'match-abandoned');
  }

  // ---- Learn mode ----

  startLesson(lesson) {
    this.clearTimers();
    this.lesson = { def: lesson, stepIndex: 0, repliesLeft: 0 };
    const step = lesson.steps[0];
    this.match = {
      id: randomId(), mode: 'learn', contentId: lesson.id, contentName: lesson.name,
      config: { ...step.config }, seed: 1000 + lesson.index, aiDifficulty: step.ai ? difficultyById(step.ai) : null,
      humanPlayer: 1, seriesLength: 1, seriesNeeded: 1, roundIndex: 1, rounds: [],
      seriesScore: { 1: 0, 2: 0 }, theme: 'slate', ranked: false, assists: {},
      par: { marks: 5, timeMs: 600000 }, goals: ['lesson'], startedAt: this.platform.serverNow(),
    };
    this.ai = step.ai ? new PracticeAI(step.ai, 4242) : null;
    this.state = createInitialState(this.match.config, this.match.seed);
    this.stateStack = [this.state];
    this.setPhase(PHASE.TUTORIAL, 'session', `lesson-${lesson.id}-step-0`);
    this.emit('lesson-step', this.lessonStepInfo());
    this.emit('state', this.state);
    this.turnStartedAt = this.platform.serverNow();
  }

  lessonStepInfo() {
    const { def, stepIndex } = this.lesson;
    const step = def.steps[stepIndex];
    return {
      lesson: def, step, stepIndex, totalSteps: def.steps.length,
      highlightCells: step.highlightCells || [],
      isLast: stepIndex === def.steps.length - 1,
    };
  }

  lessonPlace(cell) {
    if (this.phase !== PHASE.TUTORIAL || !this.lesson) return { ok: false, reason: 'not-in-lesson' };
    const { def, stepIndex } = this.lesson;
    const step = def.steps[stepIndex];
    const req = step.require;
    if (this.state.status !== 'active') return { ok: false, reason: 'not-active' };
    if (this.state.currentPlayer !== this.match.humanPlayer) return { ok: false, reason: 'out-of-turn' };

    // Requirement check happens BEFORE committing, using the same legality API.
    const legal = legalCells(this.state, this.match.humanPlayer);
    if (!legal.includes(cell)) {
      this.emit('invalid', { reason: this.state.board[cell] ? 'cell-occupied' : 'out-of-bounds', cell, player: 1 });
      return { ok: false, reason: 'illegal' };
    }
    if (req.kind === 'place-cell' && req.cell !== cell) {
      this.emit('invalid', { reason: 'lesson-wrong-cell', cell, player: 1 });
      return { ok: false, reason: 'wrong-cell' };
    }
    const res = this.commitLessonMove(cell);
    if (!res.ok) return res;
    this.afterLessonMove(step);
    return res;
  }

  commitLessonMove(cell) {
    const cmd = {
      id: `${this.match.id}-t${this.state.turnNumber}`,
      player: this.state.currentPlayer, type: 'place', cell,
      elapsedMs: Math.max(0, this.platform.serverNow() - this.turnStartedAt),
    };
    const res = applyCommand(this.state, cmd);
    if (!res.ok) {
      this.emit('invalid', { reason: res.reason, cell, player: cmd.player });
      return res;
    }
    this.state = res.state;
    this.stateStack.push(this.state);
    this.emit('move', { cmd, state: this.state });
    this.emit('state', this.state);
    if (this.audio) this.audio.placeImpact(cmd.player);
    return res;
  }

  afterLessonMove(step) {
    const req = step.require;
    const s = this.state;
    const human = this.match.humanPlayer;
    const terminal = s.status === 'terminal';
    const humanWon = terminal && s.winner === human;
    const humanLost = terminal && s.winner !== 0 && s.winner !== human;

    if (humanLost || (req.kind === 'win' && terminal && !humanWon)) {
      this.emit('lesson-failed-step', { text: 'That did not meet the goal. The step resets — try again.' });
      this.resetLessonStep();
      return;
    }
    if (req.kind === 'win' && humanWon) return this.advanceLessonStep();
    if (req.kind === 'finish-round' && terminal) return this.advanceLessonStep();
    if (req.kind === 'place-cell') return this.advanceLessonStep();

    if (req.kind === 'place-any') {
      if (!step.ai) return this.advanceLessonStep();
      this.lesson.placed = (this.lesson.placed || 0) + 1;
      const exchangesNeeded = step.aiReplies || 1;
      if (terminal) return this.advanceLessonStep();
      if (this.lesson.placed >= exchangesNeeded) this.lesson.advanceAfterAi = true;
      this.scheduleLessonAi();
      return;
    }
    // win / finish-round still open: the scripted rival replies.
    if (step.ai && !terminal) this.scheduleLessonAi();
  }

  scheduleLessonAi() {
    if (this.aiTimer) this.timers.clearTimeout(this.aiTimer);
    this.aiTimer = this.timers.setTimeout(() => this.lessonAiMove(), 650);
  }

  lessonAiMove() {
    if (this.phase !== PHASE.TUTORIAL || !this.lesson || this.state.status !== 'active') return;
    const step = this.lesson.def.steps[this.lesson.stepIndex];
    const human = this.match.humanPlayer;
    this.askAI(this.state, this.state.currentPlayer, (cell) => {
      if (this.phase !== PHASE.TUTORIAL || !this.lesson || this.state.status !== 'active') return;
      if (cell >= 0) this.lessonAiReply(step, human, cell);
    });
  }

  lessonAiReply(step, human, cell) {
    this.commitLessonMove(cell);
    if (this.state.status === 'terminal') {
      const lost = this.state.winner !== 0 && this.state.winner !== human;
      if (step.require.kind === 'finish-round' && !lost) return this.advanceLessonStep();
      if (step.require.kind === 'place-any') return this.advanceLessonStep();
      this.emit('lesson-failed-step', { text: 'The rival got there first. The step resets — try again.' });
      this.resetLessonStep();
      return;
    }
    if (this.lesson.advanceAfterAi) {
      this.lesson.advanceAfterAi = false;
      return this.advanceLessonStep();
    }
    this.turnStartedAt = this.platform.serverNow();
  }

  advanceLessonStep() {
    const { def } = this.lesson;
    if (this.aiTimer) this.timers.clearTimeout(this.aiTimer);
    if (this.lesson.stepIndex + 1 >= def.steps.length) {
      // Lesson complete.
      const prog = this.store.loadProgression();
      prog.lessons[def.id] = { completedAt: this.platform.serverNow() };
      const unlocked = [];
      if (LESSONS.every((l) => prog.lessons[l.id])) {
        const r = unlockAchievement(prog, 'quick_study', this.platform.serverNow());
        prog.achievements = r.progression.achievements;
        if (r.unlocked) unlocked.push(r.unlocked);
      }
      this.store.saveProgression(prog);
      this.setPhase(PHASE.RESULTS, 'session', 'lesson-complete');
      this.emit('lesson-complete', { lesson: def, achievementsUnlocked: unlocked });
      return;
    }
    this.lesson.stepIndex += 1;
    this.resetLessonStep(true);
  }

  resetLessonStep(advanced = false) {
    const step = this.lesson.def.steps[this.lesson.stepIndex];
    this.lesson.placed = 0;
    this.lesson.advanceAfterAi = false;
    this.state = createInitialState({ ...step.config }, this.match.seed + this.lesson.stepIndex);
    this.stateStack = [this.state];
    this.ai = step.ai ? new PracticeAI(step.ai, 4242 + this.lesson.stepIndex) : null;
    this.turnStartedAt = this.platform.serverNow();
    this.setPhase(PHASE.TUTORIAL, 'session', `lesson-step-${this.lesson.stepIndex}`);
    this.emit('lesson-step', this.lessonStepInfo());
    this.emit('state', this.state);
    this.emit(advanced ? 'lesson-advanced' : 'lesson-reset', {});
  }

  snapshotInfo() {
    const m = this.match;
    return {
      round: m.roundIndex, seriesLength: m.seriesLength, seriesScore: { ...m.seriesScore },
      humanPlayer: m.humanPlayer, config: this.state.config, seed: this.state.seed,
    };
  }

  clearTimers() {
    this.aiToken++;
    this.thinking = false;
    if (this.aiTimer) this.timers.clearTimeout(this.aiTimer);
    if (this.resolveTimer) this.timers.clearTimeout(this.resolveTimer);
    this.aiTimer = null;
    this.resolveTimer = null;
    this.stopClockWatch();
  }
}
