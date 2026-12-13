'use strict';
const {deal,random}=require('../../simulation/card-engine');
const {backtest}=require('./backtest');
function fixture(count=1000,seed=42){
  const rand=random(seed);
  return Array.from({length:count},(_,i)=>{
    const t=(i+1)*30000,round='demo-'+i;
    return {t,round,n:deal(rand).winner,quote:{t:t-10000,round,remaining:10,
      back:{8:12,9:5.95,10:3.2,11:2.08},lay:{8:13.5,9:6.5,10:3.6,11:2.25}}};
  });
}
if(require.main===module){
  const file=process.argv.slice(2).find(arg=>arg!=='--details');
  const input=file?JSON.parse(require('node:fs').readFileSync(file,'utf8')):
    {rows:fixture(),fee:2,cap:1000,stake:100,settings:{autoClickNumber:'prediction'}};
  const report=backtest(input.rows,input);
  if(!process.argv.includes('--details'))delete report.records;
  console.log(JSON.stringify({source:file?'provided':'synthetic',...report},null,2));
}
module.exports={fixture};
