'use strict';
const {planPositions}=require('../positions');
const {PLAYERS}=require('../intelligence/probability');
// Compare all nonempty subsets on the same complete, pre-result market rows.
function comparePositions(rows,target,cap,fee=0) {
  const others=PLAYERS.filter(n=>n!==target);
  const plans=Array.from({length:15},(_,i)=>({back:Boolean((i+1)&1),
    lay:others.filter((_,k)=>(i+1)&(2<<k))}));
  const scores=plans.map(plan=>({plan,rounds:0,net:0,exposure:0}));
  const seen=new Set(),duplicates=new Set();
  for(const {quote:q} of rows) {
    if(seen.has(q?.round)) duplicates.add(q?.round);
    seen.add(q?.round);
  }
  for(const [i,r] of rows.entries()){
    const q=r.quote;
    if(!i||r.gap||!q?.round||duplicates.has(q.round)||!PLAYERS.includes(r.n)||
       (r.round&&r.round!==q.round)||!(q.t>rows[i-1].t&&q.t<r.t)) continue;
    let baskets;
    try {baskets=plans.map(p=>planPositions(target,p,q,cap,fee));} catch {continue;}
    baskets.forEach((basket,j)=>{
      scores[j].rounds++;
      scores[j].net+=basket.net[r.n];
      scores[j].exposure+=basket.reserve;
    });
  }
  return scores.map(s=>({...s,roi:s.exposure?s.net/s.exposure:null}));
}
module.exports={comparePositions};
