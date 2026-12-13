'use strict';
const {PLAYERS,vector,fair,distribution}=require('../probability');
const {attributedWinners}=require('../../sizing');

// Fixed before evaluation. Never fit this weight against the holdout.
function estimate(rounds,round,at){
  const history=rounds.filter(r=>Number.isSafeInteger(r.t)&&r.t>=0&&r.t<at);
  const winners=attributedWinners({rounds:history,observation:{observed_at:at,snapshot:{round}}});
  const counts=vector(()=>0);
  for(const n of winners)counts[n]++;
  return {counts,sample:winners.length,priorWeight:100,p:distribution(counts,fair,100)};
}
module.exports={PLAYERS,estimate};
