'use strict';
const {PLAYERS}=require('./probability');
const {planPositions}=require('../../positions');

// One Back at most. Lay-only subsets have no unique target, so enumerate once.
const plans=[];
for(const target of [null,...PLAYERS]){
  const others=PLAYERS.filter(n=>n!==target);
  for(let mask=target?0:1;mask<1<<others.length;mask++){
    const lay=others.filter((n,i)=>mask&(1<<i));
    if(lay.length===4)continue;
    plans.push({target:target||PLAYERS.find(n=>!lay.includes(n)),back:!!target,lay});
  }
}
function combinations(odds,cap,fee,stake){
  if(!Number.isFinite(fee)||fee<0||fee>100)throw Error('Explicit commission percentage required');
  if(!Number.isSafeInteger(cap)||cap<1||cap>1e8||!Number.isSafeInteger(stake)||stake<100||stake>1e8)
    throw Error('Invalid cap or paper stake');
  for(const side of ['back','lay'])for(const n of PLAYERS){
    const price=odds?.[side]?.[n];
    if(!Number.isFinite(price)||price<=1||price>=1000)throw Error('Incomplete Back/Lay market');
  }
  const input={settings:{autoClickAmountMode:'fixed',autoClickFixedAmount:stake}};
  const baskets=[];
  for(const plan of plans){
    const units=Number(plan.back)+plan.lay.reduce((s,n)=>s+Math.max(1,odds.lay[n]-1),0);
    if(Math.floor(cap/units)<stake)continue;
    try{baskets.push(planPositions(plan.target,plan,odds,cap,fee,input));}
    catch(e){if(e.message!=='Rounded exposure exceeds round cap.')throw e;}
  }
  return baskets;
}
module.exports={combinations};
