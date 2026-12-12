'use strict';
const {PLAYERS} = require('./probability');
const {interval}=require('./confidence');
function calibration(trials) {
  const bins=Array.from({length:10},()=>({n:0,sum:0,hits:0}));
  let squared=0,hits=0;
  for(const {pick,probabilities,winner} of trials) {
    const p=probabilities[pick], bin=bins[Math.min(9,Math.floor(10*p))];
    bin.n++; bin.sum+=p;
    if (pick===winner) {hits++; bin.hits++;}
    for(const n of PLAYERS) squared+=(probabilities[n]-Number(n===winner))**2;
  }
  const n=trials.length;
  return {n,hits,accuracy:n?hits/n:null,interval95:interval(hits,n),brier:n?squared/n:null,
    bins:bins.filter(b=>b.n).map(b=>({n:b.n,forecast:b.sum/b.n,observed:b.hits/b.n}))};
}
module.exports={calibration};
