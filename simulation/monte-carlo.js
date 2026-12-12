'use strict';
const {random,deal}=require('./card-engine');
const {vector,distribution,fair}=require('../intelligence/probability');
const {interval}=require('../intelligence/confidence');
function simulate(rounds=10000,seed=42) {
  if(!Number.isInteger(rounds)||rounds<1||rounds>1000000) throw Error('Invalid simulation size');
  const rand=random(seed), wins=vector(()=>0);
  for(let i=0;i<rounds;i++) wins[deal(rand).winner]++;
  return {rounds,seed,wins,probabilities:distribution(wins),exact:fair,intervals95:vector(n=>interval(wins[n],rounds))};
}
module.exports={simulate};
