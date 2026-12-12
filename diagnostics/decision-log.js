'use strict';

// Keep a bounded per-account window. One poll is one evaluation, never a receipt.
function createDecisionLog({ maxAccounts = 128, capacity = 250, publish } = {}) {
  const windows = new Map();
  function record(accountId, request, state, result, at = Date.now()) {
    const snapshot = state?.observation?.snapshot;
    const observedAt = Number(state?.observation?.observed_at);
    const settings = state?.settings;
    const pick = String(settings?.autoClickNumber ?? 'auto');
    const strategy = !settings ? null : settings.autoClickSmartStreak ? 'streak'
      : ['8','9','10','11'].includes(pick) ? 'P' + pick
      : ['auto','prediction'].includes(pick) ? pick : 'unknown';
    const round = snapshot?.round;
    const event = {
      at, strategy, execute: request.execute === true,
      round: typeof round === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(round) ? round : null,
      timer: Number.isInteger(snapshot?.timer) ? snapshot.timer : null,
      observationAgeMs: Number.isSafeInteger(observedAt) ? at - observedAt : null,
      outcome: result.claimed ? 'claimed' : result.shouldBet ? 'preview'
        : result.stopReason ? 'stop' : result.reviewReceipt ? 'review' : 'skip',
      player: [8,9,10,11].includes(result.number) ? result.number : null,
      reason: String(result.reason || result.stopReason || 'Unspecified').slice(0,240),
    };
    const entries = windows.get(accountId) || [];
    windows.delete(accountId);
    entries.push(event);
    if (entries.length > capacity) entries.shift();
    windows.set(accountId, entries);
    if (windows.size > maxAccounts) windows.delete(windows.keys().next().value);
    publish?.(accountId, event);
  }
  function read(accountId) {
    const events = (windows.get(accountId) || []).slice().reverse();
    const counts = new Map();
    for (const event of events) {
      if (!event.execute || !['skip','review','stop'].includes(event.outcome)) continue;
      counts.set(event.reason, (counts.get(event.reason) || 0) + 1);
    }
    const blockedRequests = Array.from(counts, ([reason, count]) => ({reason,count}))
      .sort((a,b) => b.count - a.count);
    // Newest first. A later duplicate poll cannot erase a successful claim.
    const rounds = new Map();
    for (const event of events) {
      if (!event.execute || !event.round) continue;
      const entry = rounds.get(event.round) || {round:event.round, polls:0,
        outcome:event.outcome, reason:event.reason};
      entry.polls++;
      if (event.outcome === 'claimed') {
        entry.outcome = 'claimed';
        entry.reason = event.reason;
      }
      rounds.set(event.round, entry);
    }
    return { capacity, blockedRequests, rounds: [...rounds.values()], events };
  }
  return { record, read };
}
module.exports = { createDecisionLog };
