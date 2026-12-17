'use strict';

const {sizeStake}=require('./sizing');
const {expand,independentPlan,layCount}=require('./positions');
const {reconcile}=require('./diagnostics/reconciliation');
const game = require('../lib/game');
const { decideAutoBet, evaluateBankrollLimits } = require('../lib/edge');

const skip = (reason, stopReason = null) => ({ shouldBet: false, reason, stopReason });
const cutoff = 5;
const validPrice = value => Number.isFinite(value) && value > 1 && value < 1000;

// A decision is a function of one account's persisted state and a single clock reading.
// Request fields identify that state or report execution problems. They never supply prices,
// preferences, spending limits or a replacement session.
function evaluate({ settings, limits, session, rounds, observation, request, now, trace, jevLiveEnabled }) {
  const strict = request.execute === true || request.sessionId !== undefined || request.observedAt !== undefined;
  const snapshot = observation?.snapshot;
  const observedAt = Number(observation?.observed_at);
  const startBalance = Number(session?.start_balance);
  const startedAt = new Date(session?.started_at).getTime();
  const balance = snapshot?.balance ?? Number(session?.balance);
  const risk = { settings, limits, session, now, stake: settings.autoClickAmountMode==='fixed'?settings.autoClickFixedAmount:Math.min(100,settings.autoClickAmount) };
  trace?.(`Session · auto ${settings.autoClick ? 'on':'off'} · armed ${request.sessionArmed !== false} · strategy ${settings.autoClickSmartStreak?'streak':settings.autoClickNumber ?? 'auto'} · cap ₹${settings.autoClickAmount} · ${session?.limits?.positions ? 'combinations':'single'} · ${rounds.length} history rows`);
  trace?.(`Limits · budget ₹${limits.budget||0} · loss ₹${limits.lossLimit||0} · profit ₹${limits.profitTarget||0} · elapsed ${Number.isFinite(startedAt)?Math.floor((now-startedAt)/1000):'?'}s · limit ${limits.timeLimitMin||0} min (0 = off)`);
  trace?.('Loss check · '+(limits.riskControls?.afterSettlement?'after settlement':'before submission')+
    ' · automatic 2× target '+(limits.riskControls?.target2x===false?'off':'on'));
  if (settings.autoClick !== true) return skip('Auto-click is disabled.');
  if (request.sessionArmed === false) return skip('Auto-click was not enabled at session start.');
  if (!['auto','fixed'].includes(settings.autoClickAmountMode??'auto') ||
      !Number.isFinite(settings.autoClickAmount) || !Number.isFinite(risk.stake) ||
      risk.stake>settings.autoClickAmount || risk.stake <= 0) return skip('Invalid auto-click amount.');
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
    trace?.(`Bankroll · ₹${value} − ₹${startBalance} = ₹${(value-startBalance).toFixed(2)} · loss room ₹${check.remainingLossBudget??'unlimited'} · 2× target ₹${check.targetBalance??'—'} · ${check.allowed?'pass':check.reason}`);
    if (!check.allowed) return { ...skip(check.reason, check.reached), targetBalance: check.targetBalance };
  }
  if (settings.autoClickReceiptHold || request.receiptHold) return skip('Check My Bet before resuming auto-click.');
  if (request.pendingBet) return skip('Waiting for the previous bet result.');
  if (settings.autoClickPauseAfterLoss && (settings.autoClickWaitingForPrediction || request.waitingForPrediction)) {
    return skip('Paused after loss. Required prediction hits: ' + (settings.autoClickRecoveryTarget ?? 2) + '.');
  }
  trace?.(`Market · ${snapshot?.disconnected?'disconnected':snapshot?.marketClosed?'closed':snapshot?'no closure reported':'missing'} · gap ${!!(request.resultGap||observation?.result_gap||snapshot?.resultGapPending)} · age ${Number.isFinite(observedAt)?now-observedAt:'?'} ms / 3000 ms · clock ${snapshot?.timer??'?'}s · window >${cutoff}s to 25s`);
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
  trace?.('Quotes · Back / Lay · '+game.PLAYERS.map(n=>'P'+n+' '+(back?.[n]??'—')+' / '+(lay?.[n]??'—')).join(' · '));
  if (!game.PLAYERS.every(n => validPrice(back?.[n])) ||
      (lay != null && !game.PLAYERS.every(n => validPrice(lay[n])))) return skip('Missing or invalid market odds.');

  const independent=session.limits?.positions==='independent';
  const split=session.limits?.positions==='split';
  if(split && (session.limits.confirmSplit!==true || request.execute!==true || request.sessionArmed!==true ||
      request.positionProtocol!==1 || request.splitProtocol!==1))
    return skip('Probability split requires a confirmed session and an armed, compatible client.');
  const jev=session.limits?.positions==='jev';
  if (jev) {
    if (jevLiveEnabled!==true || session.limits.confirmJev!==true || request.execute!==true ||
        request.sessionArmed!==true || request.positionProtocol!==1) return skip('JEV live play requires an enabled server and a confirmed, armed combination session.');
    if(settings.autoClickNumber!=='auto'||settings.autoClickSmartStreak) return skip('JEV requires automatic targeting with Smart streak off.');
  }
  let decision=(jev||split) ? {shouldBet:true} : selectStrategy({settings,risk,rounds,balance,remaining,back,lay,trace,
    backOnly:independent || layCount(session.limits?.positions)>0});
  if (independent) {
    if (decision.stopReason) return decision;
    try {
      const selection=independentPlan(decision,{rounds,observation,settings,trace,now});
      decision={shouldBet:true,selection};
    } catch(error) {return skip(error.message);}
  } else if (!jev && !split) {
    if (!decision.shouldBet) return decision;
    trace?.(`Base selection · ${decision.mode} · ${decision.side} P${decision.number} ·  ${decision.reason}`);
    // Analytics can evaluate historical quotes. An order needs a current price on its own side.
    const livePrice = (decision.side === 'lay' ? lay : back)?.[decision.number];
    if (!validPrice(livePrice)) return skip('Selected side has no live odds.');
    if (decision.side === 'lay') decision.maximumOdds = livePrice;
    else decision.minimumOdds = livePrice;
    if (!session.limits?.positions) {
      const units=decision.side==='lay'?Math.max(1,livePrice-1):1;
      const maximum=units===1?settings.autoClickAmount:Math.floor(settings.autoClickAmount/units);
      try {
        decision.amount=sizeStake({rounds,observation,settings,trace,now,boost:decision.amount/risk.stake},
          [{number:decision.number,side:decision.side,price:livePrice}],maximum);
      } catch(error) { return skip(error.message); }
      for(const value of [Number(session.balance??startBalance),balance]) {
        const check=evaluateBankrollLimits({...risk,balance:value,stake:decision.amount,side:decision.side,odds:livePrice});
        if(!check.allowed) return skip(check.reason,check.reached);
      }
    }
  }
  if (!strict) return decision;

  const sessionEnd = limits.timeLimitMin > 0 ? startedAt + limits.timeLimitMin * 60000 : Infinity;
  const expiresAt = Math.min(observedAt + 3000, observedAt + (remaining - cutoff) * 1000, sessionEnd);
  trace?.(`Timing · approval valid for ${expiresAt-now} ms at evaluation, limited by quote age, cutoff and session end`);
  return { ...decision, sessionId: session.id, round: snapshot.round, observedAt, expiresAt, cutoff };
}

function selectStrategy({settings,risk,rounds,balance,remaining,back,lay,trace,backOnly}) {
  const pick = String(settings.autoClickNumber ?? 'auto');
  const history = rounds.map(row => row.n);
  if (settings.autoClickSmartStreak || pick !== 'auto') {
    let number = Number(pick), amount = risk.stake, mode = 'fixed';
    if (settings.autoClickSmartStreak) {
      const step = game.smartStreakStep(history, amount, {
        trigger: settings.autoClickSmartStreakTrigger, mult: settings.autoClickSmartStreakMult,
      });
      trace?.(`Streak · trigger ${settings.autoClickSmartStreakTrigger} · multiplier ${settings.autoClickSmartStreakMult} · recent ${history.slice(-8).join(', ')} · ${step?.action??'waiting'}`);
      if (!step || step.action !== 'bet') return skip(step?.reason || 'Waiting for streak history.');
      ({ number, amount } = step);
      mode = 'streak';
    } else if (pick === 'prediction') {
      if (!history.length) return skip('Waiting for prediction history.');
      number = game.autoPrediction(history).number;
      mode = 'prediction';
    }
    if (!game.isPlayer(number)) return skip('No valid target player.');
    const check = evaluateBankrollLimits({ ...risk, balance, stake: risk.stake });
    if (!check.allowed) return skip(check.reason, check.reached);
    return { shouldBet: true, mode, number, amount, side: 'back', minimumOdds: back[number],
      maximumOdds: null, targetBalance: check.targetBalance, reason: 'Approved by ' + mode + ' strategy.' };
  } else {
    return decideAutoBet({ ...risk, settings:{...settings,autoClickAmount:risk.stake}, balance, remaining, rounds, back, lay, backOnly, trace });
  }
}

// The client journals the receipt across restarts. Only a matching market in the
// server's round log settles it. Never count a recovery hit using a future result.
function decidePlay(input) {
  const { rounds, settings, request } = input;
  const pending = request.receipt;
  const target = settings.autoClickRecoveryTarget ?? 2;
  let lossAt = request.lossAt;
  const reset = settings.recoveryResetAt;
  if (Number.isSafeInteger(reset) && (!Number.isSafeInteger(lossAt) || reset > lossAt)) lossAt = reset;
  // Preserve recovery even if the desktop lost the acknowledgment or restarted.
  for (const review of [settings.receiptReview, settings.desktopReview]) {
    if (review?.outcome === 'lost' && Number.isSafeInteger(review.at) &&
        (!Number.isSafeInteger(lossAt) || review.at > lossAt)) lossAt = review.at;
  }
  const updates = {};
  if (pending) {
    const evidence=input.observation?.visual?.find(x=>x.round===pending.marketRound);
    const result = reconcile(pending,rounds,input.now,evidence);
    input.trace?.(`Recovery · round ${pending.marketRound} · ${result.settledRound?'winner P'+result.row.n+' · '+(result.lost?'loss':'no loss')+(result.net==null?'':' · net ₹'+result.net):result.reason}`);
    if (!result.settledRound) return result;
    const {lost,row,settledRound}=result;
    updates.settledRound=settledRound;
    if (lost && settings.autoClickPauseAfterLoss) lossAt = Math.max(Number.isSafeInteger(lossAt) ? lossAt : 0, row.t);
  }
  if (Number.isSafeInteger(lossAt)) {
    let hits = 0;
    if (settings.autoClickPauseAfterLoss) {
      if (!Number.isInteger(target) || target < 1 || target > 100) return skip('Invalid prediction hit requirement.');
      for (let i = 1; i < rounds.length && hits < target; i++) {
        const row = rounds[i];
        if (!Number.isFinite(row.t) || row.t <= lossAt || row.t > input.now || row.gap) continue;
        const signal = game.autoPrediction(rounds.slice(0, i).map(r => r.n));
        if (signal.number === row.n) hits++;
      }
      updates.recovery = {hits,target};
      input.trace?.('Recovery · prediction hits since '+(lossAt===reset?'reset':'loss')+' '+hits+'/'+target);
      if (hits < target) return { ...updates, ...skip('Paused after loss. Prediction hits: ' + hits + '/' + target + '.'), lossAt };
    }
    updates.lossAt = null;
    // A completed, timestamped recovery supersedes a stale client waiting flag.
    if (Number.isSafeInteger(reset)) input = {...input,request:{...request,waitingForPrediction:false}};
  }
  const base = evaluate(input);
  if (!base.shouldBet && input.session?.limits?.positions)
    input.trace?.('Combinations · not evaluated because the base decision blocked play');
  return { ...updates, ...expand(base,input) };
}

function sessionStop(session, balance, now) {
  // Balance updates only settle reached limits. No prospective stake is at risk here.
  return evaluateBankrollLimits({ session, balance, now, limits: session.limits, limitsOnly: true }).reached;
}

module.exports = { decidePlay, sessionStop };
