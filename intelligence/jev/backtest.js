'use strict';
const {evaluate,score}=require('./joint-ev');
const {PLAYERS}=require('./probability');
const {summarize}=require('./reports');
const {decidePlay}=require('../../rules');
function baseline(decision,odds,model,fee){
  const {side,number,amount}=decision;
  const legs=!decision.shouldBet?[]:decision.basket?.legs||[{side,number,amount,price:odds[side][number]}];
  return {...score(legs,model.p,fee),reason:decision.reason};
}
// Compare strategy choices at equal unit stakes, independently of session path.
function backtest(rows,{fee,cap,stake=100,settings={},positions}={}){
  if(!Array.isArray(rows)||rows.length>10000)throw Error('Expected up to 10000 ordered rows');
  if(!Number.isFinite(fee)||fee<0||fee>100||!Number.isSafeInteger(cap)||cap<1||cap>1e8||
    !Number.isSafeInteger(stake)||stake<100||stake>cap)throw Error('Check commission, cap and paper stake');
  const seen=new Set(),duplicates=new Set(),history=[],records=[],excluded={};
  for(const [i,r] of rows.entries()){
    if(!Number.isSafeInteger(r.t)||r.t<0||(i&&rows[i-1].t>r.t)||r.device_id!==rows[0].device_id)
      throw Error('Expected one ordered device history');
    const id=r.round||r.quote?.round;
    if(seen.has(id))duplicates.add(id);
    seen.add(id);
  }
  const boundary=Math.max(5,Math.floor(.8*rows.length));
  const skip=key=>{excluded[key]=(excluded[key]||0)+1;};
  const prefs={...settings,autoClick:true,autoClickAmountMode:'fixed',autoClickFixedAmount:stake,
    autoClickAmount:cap,historyCommissionPct:fee};
  const limits={budget:cap,lossLimit:cap,profitTarget:0,timeLimitMin:0,positions};
  for(const [i,r] of rows.entries()){
    const q=r.quote,id=r.round||q?.round;
    if(!id||duplicates.has(id)||r.gap||!PLAYERS.includes(r.n)||(q?.round&&id!==q.round)){
      skip('ambiguousOrGap');continue;
    }
    if(i<boundary||history.length<5)skip('training');
    else if(!q?.round||!Number.isSafeInteger(q.t)||q.t<=rows[i-1].t||q.t>=r.t||
      !Number.isInteger(q.remaining)||q.remaining<=5||q.remaining>25)skip('timing');
    else if(!['back','lay'].every(s=>PLAYERS.every(n=>Number.isFinite(q[s]?.[n])&&q[s][n]>1&&q[s][n]<1000)))
      skip('missingPrices');
    else{
      const odds={back:q.back,lay:q.lay};
      const input={rounds:history,round:id,at:q.t,odds,cap,fee,stake};
      const start=performance.now();
      const {model,selected,eligible}=evaluate(input);
      const ms=performance.now()-start;
      const decision=decidePlay({rounds:history,settings:prefs,limits,now:q.t,
        session:{id:'paper',started_at:new Date(q.t-1),start_balance:cap*2,balance:cap*2,limits},
        observation:{observed_at:q.t,snapshot:{round:id,timer:q.remaining,odds:{back:q.back,lay:q.lay},
          results:history.slice(-5).map(x=>x.n).reverse(),balance:cap*2}},
        request:{deviceId:'paper',round:id,observedAt:q.t,sessionId:'paper',positionProtocol:1}});
      records.push({round:id,at:q.t,odds,winner:r.n,model,selected,eligible,ms,baseline:baseline(decision,q,model,fee)});
    }
    history.push(r);
    if(history.length>1000)history.shift();
  }
  return {...summarize(records),boundary,excluded,fee,cap,stake,records};
}
module.exports={backtest,baseline};
