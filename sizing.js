'use strict';
const {isPlayer}=require('../lib/game');
const {wilsonBounds,backEv,layEv}=require('../lib/edge');

function attributedWinners({rounds,observation,now}) {
  const sample=new Map();
  for(const row of rounds) {
    const id=row.round||row.quote?.round;
    if(!id || id===observation.snapshot.round || row.gap || !isPlayer(row.n) ||
       (row.round && row.quote?.round && row.round!==row.quote.round) ||
       (row.t!=null && (!Number.isFinite(row.t)||row.t>(observation.observed_at??now)))) continue;
    // Exclude ambiguous and repeated round IDs entirely.
    sample.set(id,sample.has(id)?null:row.n);
  }
  return [...sample.values()].filter(isPlayer);
}

// Size only after selection. Never increase a stake to recover a prior loss.
function sizeStake(input, legs, maximum, combined=false) {
  const {settings,trace}=input;
  if(settings.autoClickAmountMode==='fixed') {
    const amount=settings.autoClickFixedAmount;
    if(!Number.isSafeInteger(amount)||amount<1) throw Error('Invalid fixed stake.');
    if(combined && amount<100) throw Error('Combinations require at least ₹100 per bet.');
    trace?.(`Fixed stake · ₹${amount} × ${legs.length} · maximum ₹${maximum} each including Lay liability · round cap ₹${settings.autoClickAmount}`);
    if(amount>maximum) throw Error('Fixed stake of ₹'+amount+' per bet exceeds the round cap including Lay liability.');
    return amount;
  }
  const minimum=combined?100:Math.min(100,settings.autoClickAmount);
  if(maximum<minimum) throw Error('Round cap cannot cover ₹100 per bet including Lay liability.');
  const winners=attributedWinners(input);
  const fee=(settings.historyCommissionPct??0)/100;
  let fraction=1;
  for(const {number,side,price} of legs) {
    const wins=winners.filter(n=>n===number).length;
    const {low,high}=wilsonBounds(wins,winners.length);
    const ev=side==='lay'?layEv(high,price,fee):backEv(low,price,fee);
    // Heuristic, not a win probability. Require 100 unique results and
    // a conservative return of 50% per unit risk for the full ceiling.
    fraction=Math.min(fraction,winners.length<100?0:Math.max(0,ev*2));
    trace?.(`Sizing · ${side} P${number} @ ${price} · ${wins}/${winners.length} wins · conservative EV ${(ev*100).toFixed(2)}% · fee ${fee*100}%`);
  }
  if(input.boost>1 && fraction>0) {
    fraction=Math.min(1,fraction*input.boost);
    trace?.('Streak sizing · positive fraction × '+input.boost+' within cap');
  }
  const amount=fraction===1?maximum:minimum+100*Math.floor((maximum-minimum)*fraction/100);
  trace?.(`Automatic stake · ${winners.length<100?'under 100 results, minimum':'weakest EV × 2, capped at 100%'} · ${(fraction*100).toFixed(1)}% of ₹${minimum}–₹${maximum} range · ₹${amount} each · round cap ₹${settings.autoClickAmount}`);
  return amount;
}
module.exports={sizeStake,attributedWinners};
