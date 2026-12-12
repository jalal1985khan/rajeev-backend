'use strict';
const {PLAYERS,vector}=require('../intelligence/probability');
const {calibration}=require('../intelligence/calibration');
const {predictions}=require('../strategies/benchmark');
const {random}=require('./card-engine');
const {bankroll}=require('./bankroll');

function backtest(rows,fee,{seed=42,warmup=20,initial=100}={}) {
  if(!Number.isInteger(warmup)||warmup<1) throw Error('Invalid warmup');
  bankroll([],fee,initial);
  const boundary=Math.max(warmup,Math.floor(rows.length*0.8));
  const train=vector(()=>0), rand=random(seed);
  const names=Object.keys(predictions(train,8,random(seed)));
  const samples=Object.fromEntries(names.map(name=>[name,[]]));
  // Pre-pass: one round ID can be observed several times. Agreement means one
  // physical round polled again; conflict means the outcome is ambiguous.
  const occurrences=new Map();
  for(const [i,row] of rows.entries()) {
    if(!PLAYERS.includes(row.n)||!Number.isSafeInteger(row.t)||row.t<(i?rows[i-1].t:-1)||row.device_id!==rows[0].device_id)
      throw Error('Expected one ordered device history');
    const id=row.round||row.quote?.round;
    if(!id) continue;
    const entry=occurrences.get(id)||{winner:row.n,count:0,disputed:false};
    entry.count++;
    if(entry.winner!==row.n) entry.disputed=true;
    occurrences.set(id,entry);
  }
  const exclusions={duplicateRound:0,disputedRound:0,gap:0,noPrior:0,tiedTime:0};
  const priceMiss={missingQuote:0,roundMismatch:0,quoteTiming:0,missingPrice:0};
  const seen=new Set();
  let last=null, time=-1, sampled=0;
  for(const [i,row] of rows.entries()) {
    const q=row.quote, id=row.round||q?.round, entry=id?occurrences.get(id):null;
    if(entry?.count>1) {
      // Duplicate observations are excluded from scoring like the paper report.
      // Agreeing polls keep the previous result observable; conflicting polls
      // break the prediction chain because the true outcome is unknown.
      if(i>=warmup) exclusions[entry.disputed?'disputedRound':'duplicateRound']++;
      if(entry.disputed) last=null;
      else if(!seen.has(id)) { seen.add(id); if(i<boundary) train[row.n]++; last=row.n; }
      time=row.t;
      continue;
    }
    if(i>=warmup && last && !row.gap && row.t>time) {
      // Freeze fitted parameters at the split. The previous result remains observable.
      const picks=predictions(train,last,rand);
      const quoted=typeof q?.round==='string' && q.round && q.round===id &&
        Number.isSafeInteger(q.t) && q.t>time && q.t<row.t &&
        PLAYERS.every(n=>Number.isFinite(q.back?.[n]) && q.back[n]>1 && q.back[n]<1000);
      if(!quoted) {
        priceMiss[typeof q?.round!=='string'||!q.round?'missingQuote'
          :q.round!==id?'roundMismatch'
          :!(Number.isSafeInteger(q.t)&&q.t>time&&q.t<row.t)?'quoteTiming':'missingPrice']++;
      }
      sampled++;
      for(const [name,forecast] of Object.entries(picks)) {
        samples[name].push({...forecast,i,winner:row.n,price:quoted?q.back[forecast.pick]:null});
      }
    } else if(i>=warmup) {
      exclusions[row.gap?'gap':last?'tiedTime':'noPrior']++;
    }
    if(i<boundary) train[row.n]++;
    time=row.t; last=row.n;
  }
  function score(items) {
    const priced=items.filter(x=>x.price!==null);
    const common=bankroll(priced,fee,Math.max(1,priced.length));
    return {...calibration(items),quoted:priced.length,commonROI:common.roi,bankroll:bankroll(priced,fee,initial)};
  }
  const agents={};
  for(const [name,items] of Object.entries(samples)) {
    const walk=items.filter(x=>x.i<boundary), test=items.filter(x=>x.i>=boundary);
    const folds=Array.from({length:4},(_,k)=>score(walk.slice(Math.floor(k*walk.length/4),Math.floor((k+1)*walk.length/4))));
    const rates=folds.map(f=>f.accuracy).filter(x=>x!=null);
    agents[name]={walkForward:score(walk),holdout:score(test),folds,
      accuracyRange:rates.length===4?Math.max(...rates)-Math.min(...rates):null};
  }
  const base=agents.probability;
  for(const agent of Object.values(agents)) {
    const delta=period=>agent[period].n?agent[period].accuracy-base[period].accuracy:null;
    agent.validation={walkDelta:delta('walkForward'),testDelta:delta('holdout'),
      patternFailed:agent.holdout.n?delta('walkForward')>0 && delta('holdout')<=0:null};
  }
  return {seed,warmup,commissionPct:fee,split:Math.min(boundary,rows.length),
    summary:{rows:rows.length,sampled,exclusions,priceMiss},agents};
}
module.exports={backtest};
