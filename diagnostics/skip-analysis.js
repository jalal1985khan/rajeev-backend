'use strict';
// Input is newest first.
function analyzeSkips(events) {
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
    return {blockedRequests,rounds:[...rounds.values()]};
}
module.exports={analyzeSkips};
