'use strict';
const {random}=require('../simulation/card-engine');
const {PLAYERS,fair}=require('./probability');
// Compare marginal frequencies to exact odds and the largest transition deviation
// to permutations with the same winner counts and the same capture boundaries.
function randomness(rows,seed=42,repetitions=199) {
  if(!Number.isInteger(repetitions)||repetitions<19||repetitions>9999) throw Error('Invalid repetitions');
  const rand=random(seed), values=rows.map(r=>r.n-8), n=values.length;
  const edges=[];
  for(let i=1;i<n;i++) if(!rows[i].gap && rows[i].t>rows[i-1].t) edges.push(i);
  if(n<30||edges.length<20) return {status:'insufficient',n,pairs:edges.length};
  function marginal(v) {
    const counts=[0,0,0,0];
    for(const x of v) counts[x]++;
    return PLAYERS.reduce((s,p)=>s+(counts[p-8]-n*fair[p])**2/(n*fair[p]),0);
  }
  function dependence(v) {
    const cells=Array(16).fill(0), a=[0,0,0,0], b=[0,0,0,0];
    for(const i of edges) {a[v[i-1]]++; b[v[i]]++; cells[4*v[i-1]+v[i]]++;}
    return Math.max(...cells.map((count,k)=>{
      const expected=a[k>>2]*b[k%4]/edges.length;
      return Math.abs(count-expected)/Math.sqrt(Math.max(1,expected));
    }));
  }
  const m=marginal(values), d=dependence(values), shuffled=values.slice();
  let extremeM=1, extremeD=1;
  for(let r=0;r<repetitions;r++){
    const sample=[];
    for(let i=n-1;i>=0;i--){
      const j=Math.floor(rand()*(i+1));
      [shuffled[i],shuffled[j]]=[shuffled[j],shuffled[i]];
      let x=rand(), k=0;
      while(k<3 && (x-=fair[8+k])>0) k++;
      sample.push(k);
    }
    if(marginal(sample)>=m) extremeM++;
    if(dependence(shuffled)>=d) extremeD++;
  }
  const fairP=extremeM/(1+repetitions), independenceP=extremeD/(1+repetitions);
  return {status:'tested',seed,repetitions,n,pairs:edges.length,fairP,independenceP,
    flags:{frequency:fairP<=0.025,transition:independenceP<=0.025}};
}
module.exports={randomness};
