'use strict';
const game=require('../../lib/game');
function reconcile(pending,rounds,now,evidence) {
  const skip=reason=>({shouldBet:false,reason,stopReason:null});
    if (!Number.isSafeInteger(pending.observedAt)) {
      return { ...skip('Unidentified previous receipt. Check My Bet.'), reviewReceipt: true };
    }
    // A delayed result can arrive after an unrelated row. Only an unambiguous
    // quote for the submitted market can settle a receipt, never a player match.
    const later = rounds.filter(r => r.t > pending.observedAt && r.t <= now);
    const matches = later.filter(r => r.quote?.round === pending.marketRound);
    if (!later.length && now - pending.observedAt < 150000) {
      return skip('Waiting for the previous bet result.');
    }
    const row = matches[0];
    if (!pending.marketRound || matches.length !== 1 || row.gap ||
        (row.round && row.round !== pending.marketRound) || !game.isPlayer(row.n) ||
        !game.isPlayer(pending.number) || !['back', 'lay'].includes(pending.side)) {
      const reason = !matches.length ? (later.some(r=>r.gap) ? 'Capture gap without a matching market' : 'No matching market quote')
        : matches.length>1 ? 'Multiple results for one market' : row.gap ? 'Result has a capture gap' : 'Receipt and result disagree';
      return { ...skip(reason+'. Check My Bet.'), reviewReceipt: true };
    }

    if (evidence && (evidence.conflict || (evidence.winner && evidence.winner!==row.n))) {
      return {...skip('Visual and browser results conflict. Check My Bet.'),reviewReceipt:true};
    }
    if (pending.basket) {
      try {
        const {legs,fee}=pending.basket;
        const net=require('../positions').returnsFor(legs,fee)[row.n];
        return {settledRound:pending.marketRound,lost:net<0,net,row};
      } catch {
        return {...skip('Invalid combination receipt. Check My Bet.'),reviewReceipt:true};
      }
    }
    const lost = pending.side === 'lay' ? row.n === pending.number : row.n !== pending.number;
    return {settledRound:pending.marketRound,lost,row};
}
module.exports={reconcile};
