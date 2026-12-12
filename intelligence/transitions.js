'use strict';
const {vector,distribution} = require('./probability');
function transitions(rows) {
  const counts=vector(()=>vector(()=>0));
  for(let i=1;i<rows.length;i++) {
    const a=rows[i-1], b=rows[i];
    if (!b.gap && b.t>a.t) counts[a.n][b.n]++;
  }
  return vector(n=>{
    const total=Object.values(counts[n]).reduce((a,b)=>a+b);
    return {total,counts:counts[n],probabilities:total?distribution(counts[n]):null};
  });
}
module.exports={transitions};
