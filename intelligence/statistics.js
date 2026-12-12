'use strict';
const {vector,distribution}=require('./probability');
const {interval}=require('./confidence');
function rolling(rows,sizes=[10,25,50,100,500,1000]) {
  return sizes.map(size=>{
    const sample=rows.slice(-size), wins=vector(()=>0);
    for(const row of sample) wins[row.n]++;
    return {size,observed:sample.length,wins,probabilities:sample.length?distribution(wins):null,
      intervals95:vector(n=>interval(wins[n],sample.length))};
  });
}
module.exports={rolling};
