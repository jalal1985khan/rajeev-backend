'use strict';
const {sizeStake}=require('./sizing');
const {PLAYERS,isPlayer}=require('../lib/game');
const {evaluateBankrollLimits,wilsonBounds,backEv,layEv}=require('../lib/edge');

// A session explicitly opts in. A legacy toggle never enables multiple wagers.
function validPlan(plan) {
  return plan && typeof plan.back==='boolean' &&
    (plan.lay==='others' || (Array.isArray(plan.lay) && plan.lay.length<=3 &&
      plan.lay.every(isPlayer) && new Set(plan.lay).size===plan.lay.length &&
      (plan.back || plan.lay.length>0)));
}
function returnsFor(legs,fee=0) {
  if(!Number.isFinite(fee)||fee<0||fee>100||!legs.length||legs.length>4) throw Error('Invalid combination');
  const net=Object.fromEntries(PLAYERS.map(winner=>{
    let cents=0;
    for(const {number,amount,side,price} of legs) {
      if(!isPlayer(number)||!['back','lay'].includes(side)||!Number.isSafeInteger(amount)||amount<1||
        !Number.isFinite(price)||price<=1||price>=1000) throw Error('Invalid position');
      const sign=side==='lay'?-1:1;
      const raw=sign*amount*(number===winner?price-1:-1);
      cents+=Math.floor(raw*100+1e-8);
    }
    return [winner,(cents>0?Math.floor(cents*(100-fee)/100):cents)/100];
  }));
  return net;
}
function planPositions(target,plan,odds,cap,fee=0,input) {
  if(!validPlan(plan)||!isPlayer(target)||!Number.isFinite(cap)||cap<1||cap>1e8)
    throw Error('Invalid position plan or round risk cap.');
  const lays=plan.lay==='others'?PLAYERS.filter(p=>p!==target):plan.lay;
  if(lays.includes(target)) throw Error('Cannot Lay the predicted winner.');
  const legs=[...(plan.back?[{number:target,side:'back'}]:[]),...lays.map(number=>({number,side:'lay'}))];
  let units=0;
  for(const leg of legs) {
    const price=odds?.[leg.side]?.[leg.number];
    if(!Number.isFinite(price)||price<=1||price>=1000) throw Error('Missing or invalid '+leg.side+' odds for P'+leg.number+'.');
    leg.price=price;
    units+=leg.side==='lay'?Math.max(1,price-1):1;
  }
  // Reserve all liabilities without credit for any opposing winnings. Also cap total stake.
  const maximum=Math.floor(cap/units);
  const amount=input?sizeStake(input,legs,maximum,true):maximum;
  if(amount<1) throw Error('Round cap cannot cover every position.');
  for(const leg of legs) leg.amount=amount;
  const reserve=legs.reduce((sum,l)=>sum+Math.ceil(100*l.amount*(l.side==='lay'?Math.max(1,l.price-1):1)-1e-8),0)/100;
  if(reserve>cap) throw Error('Rounded exposure exceeds round cap.');
  const net=returnsFor(legs,fee);
  return {target,legs,fee,reserve,net,worstLoss:Math.max(0,-Math.min(...Object.values(net)))};
}
// History mode uses only completed, unambiguous observations. Treat an
// insufficient or conflicting sample as a reason to wait, never a forced Lay.
function historyPlan(rounds,odds,fee,trace) {
  const seen=new Set(), counts=new Map(PLAYERS.map(n=>[n,0]));
  let n=0;
  for(const row of rounds) {
    if(row.gap||!isPlayer(row.n)||(row.round&&row.quote?.round&&row.round!==row.quote.round)) continue;
    const key=row.round||row.quote?.round;
    if(!key) continue;
    if(seen.has(key)) throw Error('Duplicate round in combination history.');
    seen.add(key); n++; counts.set(row.n,counts.get(row.n)+1);
  }
  trace?.(`Combination sample · ${n} of ${rounds.length} rows attributed · need 100 unique rounds`);
  if(n<100) throw Error('Waiting for 100 attributed results for combination history.');
  const ranks=PLAYERS.map(number=>{
    const {low,high,rate}=wilsonBounds(counts.get(number),n);
    return {number,rate,back:backEv(low,odds.back?.[number],fee/100),
      lay:layEv(high,odds.lay?.[number],fee/100)};
  }).sort((a,b)=>b.rate-a.rate);
  const target=ranks[0].number;
  if(trace) for(const r of ranks) {
    const back=r.number===target, ev=back?r.back:r.lay;
    trace(`Combination · ${back?'Back':'Lay'} P${r.number} · ${counts.get(r.number)}/${n} · ${back?'lower':'upper'} Wilson EV ${ev==null?'unavailable':(ev*100).toFixed(3)+'%'} · ${ev>0?'included':'excluded, requires EV > 0'}`);
  }
  const plan={back:ranks[0].back>0,lay:ranks.slice(1).filter(r=>r.lay>0)
    .sort((a,b)=>b.lay-a.lay).map(r=>r.number)};
  if(!plan.back&&!plan.lay.length) throw Error('No combination meets the historical price checks.');
  return {plan,target,sample:n};
}
function expand(decision,input) {
  const {session,settings,request,observation,limits,now}=input;
  const plan=session?.limits?.positions;
  if(!plan||!decision.shouldBet) return decision;
  const reject=reason=>({shouldBet:false,reason});
  if(request.execute && request.positionProtocol!==1) return reject('This session requires a combination-capable desktop.');
  if(plan!=='history' && decision.side!=='back') return reject('No Back prediction for this combination.');
  if(settings.autoClickSmartStreak) return reject('Combination mode requires a fixed round risk cap.');
  try {
    const snapshot=observation.snapshot;
    const fee=settings.historyCommissionPct??0;
    const selection=plan==='history'?historyPlan(input.rounds,snapshot.odds,fee,input.trace):{plan,target:decision.number};
    const basket=planPositions(selection.target,selection.plan,snapshot.odds,settings.autoClickAmount,fee,input);
    if(input.trace) {
      for(const l of basket.legs) input.trace(`Planned · ${l.side} P${l.number} ₹${l.amount} @ ${l.price} · liability ₹${(l.amount*(l.side==='lay'?l.price-1:1)).toFixed(2)}`);
      input.trace(`Reserve ₹${basket.reserve} / ₹${settings.autoClickAmount} cap · worst loss with all filled ₹${basket.worstLoss} · fee ${fee}%`);
      input.trace('Projected net by winner · '+Object.entries(basket.net).map(([n,v])=>'P'+n+' ₹'+v).join(' · '));
    }
    if(selection.sample) basket.sample=selection.sample;
    for(const balance of [snapshot.balance,Number(session.balance??session.start_balance)]) {
      if(!Number.isFinite(balance)) return reject('Missing balance for combined exposure.');
      const check=evaluateBankrollLimits({session,settings,limits,balance,stake:basket.reserve,now});
      if(!check.allowed) return reject(check.reason);
    }
    return {shouldBet:true,mode:'positions',basket,round:decision.round,sessionId:decision.sessionId,
      observedAt:decision.observedAt,cutoff:decision.cutoff,expiresAt:decision.expiresAt,
      reason:'Approved combined positions for P'+basket.target+'.'};
  } catch(error) {return reject(error.message);}
}
module.exports={historyPlan,validPlan,returnsFor,planPositions,expand};
