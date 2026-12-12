'use strict';
const {PLAYERS, exact} = require('../../lib/game');
const vector = fn => Object.fromEntries(PLAYERS.map(n=>[n,fn(n)]));
const fair = Object.freeze(exact().win);
function distribution(counts, prior = fair, weight = 0) {
  const total = PLAYERS.reduce((s,n)=>s+(counts[n]||0),0);
  return total+weight ? vector(n=>((counts[n]||0)+weight*prior[n])/(total+weight)) : {...prior};
}
const best = probabilities => PLAYERS.reduce((a,b)=>probabilities[b]>probabilities[a]?b:a);
module.exports = {PLAYERS,vector,fair,distribution,best};
