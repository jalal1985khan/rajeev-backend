'use strict';
const {returnsFor}=require('../../positions');
function exposure(legs){
  const reserve=legs.reduce((sum,l)=>sum+Math.ceil(l.amount*100*(l.side==='lay'?Math.max(1,l.price-1):1)-1e-8),0)/100;
  const liability=legs.reduce((sum,l)=>sum+(l.side==='lay'?Math.ceil(l.amount*(l.price-1)*100-1e-8):0),0)/100;
  return {reserve,liability};
}
// Stress all nonempty fill subsets, including positions left without a hedge.
function stress(legs,fee){
  let worstLoss=0,worstMask=0;
  for(let mask=1;mask<1<<legs.length;mask++){
    const net=returnsFor(legs.filter((_,i)=>mask&(1<<i)),fee);
    const loss=-Math.min(...Object.values(net));
    if(loss>worstLoss){worstLoss=loss;worstMask=mask;}
  }
  return {worstLoss,worstMask};
}
module.exports={exposure,stress};
