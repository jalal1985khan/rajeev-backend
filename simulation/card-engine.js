'use strict';
const {PLAYERS,vector}=require('../intelligence/probability');
function random(seed) {
  if (!Number.isSafeInteger(seed)) throw Error('Expected integer seed');
  let x=seed>>>0 || 0x917ac375;
  return ()=>{ x^=x<<13; x^=x>>>17; x^=x<<5; return (x>>>0)/4294967296; };
}
function deal(rand) {
  const deck=Array.from({length:32},(_,i)=>i);
  const hands=vector(()=>[]), totals=vector(n=>n);
  let alive=PLAYERS;
  while(alive.length>1 && deck.length>=alive.length) {
    for(const n of alive) {
      const i=Math.floor(rand()*deck.length), id=deck[i];
      deck[i]=deck[deck.length-1]; deck.pop();
      const rank=6+Math.floor(id/4);
      hands[n].push({rank,suit:'SHDC'[id%4]});
      totals[n]+=rank;
    }
    const top=Math.max(...alive.map(n=>totals[n]));
    alive=alive.filter(n=>totals[n]===top);
  }
  return {hands,totals,winner:alive.length===1?alive[0]:alive[Math.floor(rand()*alive.length)]};
}
module.exports={deal,random};
