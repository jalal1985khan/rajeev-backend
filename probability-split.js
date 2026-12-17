'use strict';

const {PLAYERS,estimate}=require('./intelligence/jev/probability');
const minimum=100;

function splitSettingsError(settings){
  if(settings.autoClickNumber!=='auto'||settings.autoClickSmartStreak||settings.autoClickAmountMode!=='auto')
    return 'Probability split needs History-based targeting, Auto amounts and Smart 11-streak off.';
  const cap=settings.autoClickAmount;
  if(!Number.isSafeInteger(cap)||cap<2*minimum||cap>1e8)
    return 'Probability split needs a whole-rupee maximum of at least ₹200 and at most ₹100,000,000.';
  const fee=settings.historyCommissionPct;
  if(!Number.isFinite(fee)||fee<0||fee>100) return 'Set the exchange fee or No fee for probability split.';
}

// Clamp the smallest shares first, then distribute fractional rupees by largest remainder.
function allocate(ranked,p,cap){
  let balance=cap, count=ranked.length;
  const amounts=ranked.map(()=>minimum);
  let weight=ranked.reduce((sum,n)=>sum+p[n],0);
  while(count>1 && balance*p[ranked[count-1]]/weight<minimum){
    weight-=p[ranked[--count]];
    balance-=minimum;
  }
  // Shares start at the ₹100 minimum; distribute the balance above the minima.
  // A minimum stake can carry only a whole number of rupees, so any fractional
  // remainder must come from the extra rupees instead.
  const fractions=[];
  const base=balance-count*minimum;
  for(let i=0;i<count;i++){
    const share=base*p[ranked[i]]/weight;
    amounts[i]=minimum+Math.floor(share);
    fractions.push({i,remainder:share-Math.floor(share)});
  }
  const extra=cap-amounts.reduce((a,b)=>a+b,0);
  fractions.sort((a,b)=>b.remainder-a.remainder||a.i-b.i);
  for(let i=0;i<extra;i++) amounts[fractions[i].i]++;
  if(amounts.some(v=>!Number.isSafeInteger(v)||v<minimum)||amounts.reduce((a,b)=>a+b,0)!==cap)
    throw Error('Could not allocate the round maximum safely.');
  return amounts;
}

function planSplit({rounds,settings,trace,observation,session},at){
  const issue=splitSettingsError(settings);
  if(issue) throw Error(issue);
  const cap=settings.autoClickAmount,fee=settings.historyCommissionPct;
  if(cap!==session.limits.splitCap) throw Error('Round maximum changed. Start a new session to confirm the split amount.');
  const {round,odds}=observation.snapshot;
  const {p,sample}=estimate(rounds,round,at);
  const order=[...PLAYERS].sort((a,b)=>p[b]-p[a]||b-a);
  trace?.('Probability split · '+sample+' attributed results · '+order.map(n=>'P'+n+' '+(p[n]*100).toFixed(1)+'%').join(' · '));
  if(!sample) throw Error('Probability split is waiting for attributed round history.');
  let best=null;
  for(let count=2;count<=4;count++){
    if(count*minimum>cap){trace?.('Top '+count+' needs at least ₹'+count*minimum);continue;}
    const ranked=order.slice(0,count);
    const amounts=allocate(ranked,p,cap);
    const legs=ranked.map((number,i)=>({number,price:odds.back[number],side:'back',amount:amounts[i]}));
    const net=require('./positions').returnsFor(legs,fee);
    const ev=PLAYERS.reduce((sum,n)=>sum+p[n]*net[n],0);
    const worstLoss=Math.max(0,-Math.min(...Object.values(net)));
    trace?.('Top '+count+' · '+legs.map(l=>'P'+l.number+' ₹'+l.amount).join(' + ')+
      ' · estimated net ₹'+ev.toFixed(2)+' · worst loss ₹'+worstLoss);
    // Older sessions only approved positive returns. Keep fewer orders on a tie.
    const floor=session.limits.acceptNegativeSplit===true ? -Infinity : 0;
    if(ev>(best?.ev??floor)+1e-8) best={kind:'split',target:order[0],legs,fee,net,reserve:cap,worstLoss,ev,sample};
  }
  if(!best) throw Error('Probability split skipped. No eligible group has a positive estimated return after fees.');
  trace?.('Selected top '+best.legs.length+' · estimated net ₹'+best.ev.toFixed(2)+(best.ev<0?' · negative return accepted for this session':''));
  return best;
}
module.exports={planSplit,splitSettingsError};
