'use strict';
const {calibration}=require('../calibration');
const {best,fair}=require('../probability');
function summarize(records){
  const settled=records.filter(r=>r.winner!=null);
  function totals(key){
    let net=0,peak=0,maxDrawdown=0,reserved=0,plays=0,wins=0,expected=0;
    for(const r of settled){
      const entry=r[key];
      if(!entry.legs.length)continue;
      const change=entry.net[r.winner];
      plays++;wins+=Number(change>0);
      net+=Math.round(change*100);
      expected+=entry.ev;
      reserved+=entry.reserve;
      peak=Math.max(peak,net);
      maxDrawdown=Math.max(maxDrawdown,peak-net);
    }
    return {plays,wins,winRate:plays?wins/plays:null,net:net/100,expected,reserved,
      roi:reserved?net/100/reserved:null,maxDrawdown:maxDrawdown/100};
  }
  const times=records.map(r=>r.ms).filter(Number.isFinite).sort((a,b)=>a-b);
  const forecasts=settled.map(r=>({winner:r.winner,probabilities:r.model.p,pick:best(r.model.p)}));
  const prior=settled.map(r=>({winner:r.winner,probabilities:fair,pick:best(fair)}));
  return {calibration:calibration(forecasts),fairPriorBrier:calibration(prior).brier,paperOnly:true,assumption:'Full fills at recorded prices',rounds:records.length,
    settled:settled.length,pending:records.length-settled.length,
    p95ComputeMs:times.length?times[Math.ceil(times.length*.95)-1]:null,
    baseline:totals('baseline'),jev:totals('selected')};
}
module.exports={summarize};
