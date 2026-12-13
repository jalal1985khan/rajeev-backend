'use strict';
const {fixture}=require('./demo');
const {backtest}=require('./backtest');
const {summarize}=require('./reports');
const options={fee:2,cap:1000,stake:100,settings:{autoClickNumber:'prediction'}};
const runs=Array.from({length:10},(_,i)=>backtest(fixture(1000,42+i),options));
const report=summarize(runs.flatMap(r=>r.records));
console.log(JSON.stringify({source:'synthetic',seeds:'42–51',options,
  ahead:runs.filter(r=>r.jev.net>r.baseline.net).length,
  ...report},null,2));
