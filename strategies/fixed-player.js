'use strict';
const {vector,PLAYERS}=require('../intelligence/probability');
function fixed(pick) {
  if(!PLAYERS.includes(pick)) throw Error('Unknown player');
  return {pick,probabilities:vector(n=>Number(pick===n))};
}
module.exports={fixed};
