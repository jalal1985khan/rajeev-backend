'use strict';
const {PLAYERS,estimate}=require('./probability');
const {combinations}=require('./combinations');
const {exposure,stress}=require('./risk-analysis');
const {returnsFor}=require('../../positions');
function score(legs,p,fee){
  const net=legs.length?returnsFor(legs,fee):Object.fromEntries(PLAYERS.map(n=>[n,0]));
  let ev=0,lossChance=0;
  for(const n of PLAYERS){
    ev+=p[n]*net[n];
    if(net[n]<0)lossChance+=p[n];
  }
  return {legs,net,ev,lossChance,...exposure(legs),worstLoss:Math.max(0,-Math.min(...Object.values(net)))};
}
function evaluate({rounds,round,at,odds,cap,fee,stake=100}){
  if(!round||!Number.isSafeInteger(at))throw Error('Missing market identity');
  const model=estimate(rounds,round,at);
  const candidates=combinations(odds,cap,fee,stake).map(b=>score(b.legs,model.p,fee));
  const skip=score([],model.p,fee);
  let best=skip;
  for(const c of candidates){
    if(c.ev>best.ev+1e-8 || (Math.abs(c.ev-best.ev)<=1e-8&&c.reserve<best.reserve))best=c;
  }
  return {paperOnly:true,round,at,model,fee,cap,stake,eligible:candidates.length,
    selected:{...best,stress:stress(best.legs,fee)},candidates:[skip,...candidates]};
}
module.exports={score,evaluate};
