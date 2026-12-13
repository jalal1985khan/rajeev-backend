'use strict';
const {Worker,isMainThread,parentPort}=require('node:worker_threads');
const {summarize}=require('./reports');
const {PLAYERS}=require('../../../lib/game');

// No network, database, execution or credential inputs in the worker.
if(!isMainThread&&require.main===module){
  const {evaluate}=require('./joint-ev');
  const {baseline}=require('./backtest');
  parentPort.on('message',job=>{
    try{
      const start=performance.now();
      const {candidates,...record}=evaluate(job);
      record.odds=job.odds;
      record.baseline=baseline(job.decision,job.odds,record.model,job.fee);
      record.ms=performance.now()-start;
      parentPort.postMessage({record});
    }catch(e){parentPort.postMessage({error:e.message});}
  });
}
function createShadow(){
  const streams=new Map();
  let worker,busy=false,closed=false;
  const key=(account,device)=>JSON.stringify([account,device]);
  function read(account,device){
    const stream=streams.get(key(account,device));
    const records=stream?.records||[];
    return {...summarize(records),dropped:stream?.dropped||0,error:stream?.error||null,records:records.slice().reverse()};
  }
  function observe(account,request,state,decision){
    const device=request.deviceId,obs=state?.observation,snap=obs?.snapshot;
    const at=Number(obs?.observed_at),round=snap?.round;
    if(closed||!device||request.execute!==true||!round||request.round!==round||
      request.observedAt!==at||!state.session||request.sessionId!==state.session.id)return;
    const id=key(account,device);
    const stream=streams.get(id)||{records:[],dropped:0};
    streams.delete(id);streams.set(id,stream);
    if(streams.size>64)streams.delete(streams.keys().next().value);
    const matches=new Map();
    for(const r of state.rounds){
      const q=r.quote?.round;
      if(q)matches.set(q,matches.has(q)?null:r);
    }
    for(const record of stream.records){
      const r=matches.get(record.round);
      if(!matches.has(record.round))continue;
      record.winner=r&&!r.gap&&(!r.round||r.round===record.round)&&r.t>record.at&&r.t<=at&&PLAYERS.includes(r.n)?r.n:null;
    }
    // First eligible observation per market. Never override a safety hold or place an order.
    if(stream.records.some(r=>r.round===round)||stream.pending===round||
      decision.stopReason||decision.reviewReceipt||request.receiptHold||request.pendingBet||request.waitingForPrediction||request.resultGap||obs.result_gap||
      (state.session.limits?.positions&&request.positionProtocol!==1)||request.sessionArmed===false||!state.settings.autoClick||snap.marketClosed||snap.disconnected||
      !Number.isInteger(snap.timer)||snap.timer<=5||snap.timer>25||!Array.isArray(snap.results)||snap.results.length<5||
      matches.has(round)||snap.timer*1000-(Date.now()-at)<=5000||Date.now()-at>=3000||at>Date.now()||(!decision.claimed&&decision.shouldBet)||
      /already claimed|observation changed/i.test(decision.reason||''))return;
    if(busy){stream.dropped++;return;}
    if(!worker){
      worker=new Worker(__filename,{env:{},execArgv:[]});
      worker.unref();
      worker.on('error',()=>{});
      const current=worker;
      current.on('exit',()=>{
        if(worker!==current)return;
        worker=null;busy=false;
        for(const s of streams.values())if(s.pending){s.pending=null;s.error='Worker exited';}
      });
    }
    const job={round,at,rounds:state.rounds.map(r=>({n:r.n,t:r.t,round:r.round,gap:r.gap,quote:{round:r.quote?.round}})),
      odds:snap.odds,cap:state.settings.autoClickAmount,fee:state.settings.historyCommissionPct,
      stake:state.settings.autoClickAmountMode==='fixed'?state.settings.autoClickFixedAmount:100,
      decision:{shouldBet:decision.shouldBet,reason:decision.reason,number:decision.number,
        side:decision.side,amount:decision.amount,basket:decision.basket}};
    worker.postMessage(job);
    busy=true;stream.pending=round;
    worker.once('message',({record,error})=>{
      busy=false;stream.pending=null;stream.error=error||null;
      if(record){stream.records.push(record);if(stream.records.length>100)stream.records.shift();}
    });
  }
  return {observe,read,close(){closed=true;return worker?.terminate();}};
}
module.exports={createShadow};
