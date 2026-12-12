'use strict';
const {analyzeSkips}=require('./skip-analysis');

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
    entries.push({event,deviceId:request.deviceId});
    if (entries.length > capacity) entries.shift();
    windows.set(accountId, entries);
    if (windows.size > maxAccounts) windows.delete(windows.keys().next().value);
    publish?.(accountId, event);
  }
  function read(accountId,deviceId=null) {
    const events = (windows.get(accountId) || []).filter(item=>!deviceId || item.deviceId===deviceId)
      .map(item=>item.event).reverse();
    return { capacity,...analyzeSkips(events),events };
  }
  return { record, read };
}
module.exports = { createDecisionLog };
