'use strict';

const game = require('../lib/game');
const { decideAutoBet, evaluateBankrollLimits } = require('../lib/edge');

const skip = (reason, stopReason = null) => ({ shouldBet: false, reason, stopReason });
const cutoff = 5;
const validPrice = value => Number.isFinite(value) && value > 1 && value < 1000;

// A decision is a function of one account's persisted state and a single clock reading.
// Request fields identify that state or report execution problems. They never supply prices,
// preferences, spending limits or a replacement session.
function evaluate({ settings, limits, session, rounds, observation, request, now }) {
  const strict = request.execute === true || request.sessionId !== undefined || request.observedAt !== undefined;
  const snapshot = observation?.snapshot;
  const observedAt = Number(observation?.observed_at);
  const startBalance = Number(session?.start_balance);
  const startedAt = new Date(session?.started_at).getTime();
  const balance = snapshot?.balance ?? Number(session?.balance);
  const risk = { settings, limits, session, now, stake: settings.autoClickAmount };
  if (settings.autoClick !== true) return skip('Auto-click is disabled.');
  if (request.sessionArmed === false) return skip('Auto-click was not enabled at session start.');
  if (!Number.isFinite(risk.stake) || risk.stake <= 0) return skip('Invalid auto-click amount.');
  if (!session || session.ended_at || session.active === false || (strict && session.id !== request.sessionId)) {
    return skip('No matching active session.', 'session');
  }
  if (!Number.isFinite(startBalance) || startBalance < 0 || !Number.isFinite(startedAt) ||
      startedAt > now || session.start_balance == null || session.started_at == null) return skip('Invalid session state.');
  for (const field of ['budget', 'lossLimit', 'profitTarget', 'timeLimitMin']) {
    if (limits[field] != null && (!Number.isFinite(limits[field]) || limits[field] < 0)) return skip('Invalid session limits.');
  }
  // A fresh quote cannot undo a stop already reached by the session balance endpoint.
  for (const value of [Number(session.balance ?? startBalance), balance]) {
    const check = evaluateBankrollLimits({ ...risk, balance: value });
    if (!check.allowed) return { ...skip(check.reason, check.reached), targetBalance: check.targetBalance };
  }
  if (settings.autoClickReceiptHold || request.receiptHold) return skip('Check My Bet before resuming auto-click.');
  if (request.pendingBet) return skip('Waiting for the previous bet result.');
  if (settings.autoClickPauseAfterLoss && (settings.autoClickWaitingForPrediction || request.waitingForPrediction)) {
    return skip('Paused after loss until two predictions match.');
  }
  if (request.resultGap || observation?.result_gap || snapshot?.resultGapPending) return skip('Waiting for continuous round results.');
  if (!snapshot || !Number.isSafeInteger(observedAt) || now < observedAt || now - observedAt >= 3000) {
    return { ...skip('Missing or stale browser observation.'), edge: { edgeType: 'none' } };
  }
  if (snapshot.disconnected) return skip('Game disconnected.');
  if (snapshot.marketClosed) return skip('Market closed.');
  if (!snapshot.round || (strict && (!request.deviceId || observedAt !== request.observedAt ||
      snapshot.round !== request.round || observedAt < startedAt))) return skip('Market or observation changed.');
  if (strict && rounds.at(-1)?.t > observedAt) return skip('Waiting for a quote after the latest result.');
  if (strict && Number(session.balance_sequence) > observedAt) return skip('Waiting for a quote after the latest balance update.');
  if (strict && rounds.some(row => row.quote?.round === snapshot.round)) return skip('Market already settled.');
  const remaining = snapshot.timer;
  // Legacy analytics clients allow an unknown timer. Only bound decisions carry execution authority.
  if (strict || remaining != null) {
    if (!Number.isInteger(remaining) || remaining < 0 || remaining > 30) return skip('Invalid betting clock.');
    if (remaining * 1000 - (now - observedAt) <= cutoff * 1000) return skip('Betting clock reached the start cutoff.');
    if (remaining > 25) return skip('Waiting for the betting window.');
  }
  if (strict && (!Array.isArray(snapshot.results) || snapshot.results.length < 5)) return skip('Missing result strip.');
  const { back, lay } = snapshot.odds || snapshot;
  if (!game.PLAYERS.every(n => validPrice(back?.[n])) ||
      (lay != null && !game.PLAYERS.every(n => validPrice(lay[n])))) return skip('Missing or invalid market odds.');

  const pick = String(settings.autoClickNumber ?? 'auto');
  const history = rounds.map(row => row.n);
  let decision;
  if (settings.autoClickSmartStreak || pick !== 'auto') {
    let number = Number(pick), amount = risk.stake, mode = 'fixed';
    if (settings.autoClickSmartStreak) {
      const step = game.smartStreakStep(history, amount, {
        trigger: settings.autoClickSmartStreakTrigger, mult: settings.autoClickSmartStreakMult,
      });
      if (!step || step.action !== 'bet') return skip(step?.reason || 'Waiting for streak history.');
      ({ number, amount } = step);
      mode = 'streak';
    } else if (pick === 'prediction') {
      if (!history.length) return skip('Waiting for prediction history.');
      number = game.autoPrediction(history).number;
      mode = 'prediction';
    }
    if (!game.isPlayer(number)) return skip('No valid target player.');
    const check = evaluateBankrollLimits({ ...risk, balance, stake: amount });
    if (!check.allowed) return skip(check.reason, check.reached);
    decision = { shouldBet: true, mode, number, amount, side: 'back', minimumOdds: back[number],
      maximumOdds: null, targetBalance: check.targetBalance, reason: 'Approved by ' + mode + ' strategy.' };
  } else {
    decision = decideAutoBet({ ...risk, balance, remaining, rounds, back, lay });
  }
  if (!decision.shouldBet) return decision;
  // Analytics can evaluate historical quotes. An order needs a current price on its own side.
  const livePrice = (decision.side === 'lay' ? lay : back)?.[decision.number];
  if (!validPrice(livePrice)) return skip('Selected side has no live odds.');
  if (decision.side === 'lay') decision.maximumOdds = livePrice;
  else decision.minimumOdds = livePrice;
  if (!strict) return decision;

  const sessionEnd = limits.timeLimitMin > 0 ? startedAt + limits.timeLimitMin * 60000 : Infinity;
  const expiresAt = Math.min(observedAt + 3000, observedAt + (remaining - cutoff) * 1000, sessionEnd);
  return { ...decision, sessionId: session.id, round: snapshot.round, observedAt, expiresAt, cutoff };
}

// The client journals the receipt across restarts. Only a matching market in the
// server's round log settles it. Never count a recovery hit using a future result.
function decidePlay(input) {
  const { rounds, settings, request } = input;
  const pending = request.receipt;
  let lossAt = request.lossAt;
  // Preserve recovery even if the desktop lost the acknowledgment or restarted.
  for (const review of [settings.receiptReview, settings.desktopReview]) {
    if (review?.outcome === 'lost' && Number.isSafeInteger(review.at) &&
        (!Number.isSafeInteger(lossAt) || review.at > lossAt)) lossAt = review.at;
  }
  const updates = {};
  if (pending) {
    if (!Number.isSafeInteger(pending.observedAt)) {
      return { ...skip('Unidentified previous receipt. Check My Bet.'), reviewReceipt: true };
    }
    // A delayed result can arrive after an unrelated row. Only an unambiguous
    // quote for the submitted market can settle a receipt, never a player match.
    const later = rounds.filter(r => r.t > pending.observedAt && r.t <= input.now);
    const matches = later.filter(r => r.quote?.round === pending.marketRound);
    if (!later.length && input.now - pending.observedAt < 150000) {
      return skip('Waiting for the previous bet result.');
    }
    const row = matches[0];
    if (!pending.marketRound || matches.length !== 1 || row.gap ||
        (row.round && row.round !== pending.marketRound) || !game.isPlayer(row.n) ||
        !game.isPlayer(pending.number) || !['back', 'lay'].includes(pending.side)) {
      return { ...skip('Previous bet could not be matched. Check My Bet.'), reviewReceipt: true };
    }
    updates.settledRound = pending.marketRound;
    const lost = pending.side === 'lay' ? row.n === pending.number : row.n !== pending.number;
    if (lost && settings.autoClickPauseAfterLoss) lossAt = Math.max(Number.isSafeInteger(lossAt) ? lossAt : 0, row.t);
  }
  if (Number.isSafeInteger(lossAt)) {
    let hits = 0;
    if (settings.autoClickPauseAfterLoss) {
      for (let i = 1; i < rounds.length && hits < 2; i++) {
        const row = rounds[i];
        if (row.t <= lossAt || row.gap) continue;
        const signal = game.autoPrediction(rounds.slice(0, i).map(r => r.n));
        if (signal.number === row.n) hits++;
      }
      if (hits < 2) return { ...updates, ...skip('Paused after loss. Prediction hits: ' + hits + '/2.'), lossAt };
    }
    updates.lossAt = null;
  }
  return { ...updates, ...evaluate(input) };
}

function sessionStop(session, balance, now) {
  // Balance updates only settle reached limits. No prospective stake is at risk here.
  return evaluateBankrollLimits({ session, balance, now, limits: session.limits, limitsOnly: true }).reached;
}

module.exports = { decidePlay, sessionStop };
