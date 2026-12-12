'use strict';
function bankroll(trials,fee,initial=100) {
  if(!Number.isFinite(initial)||initial<1||!Number.isFinite(fee)||fee<0||fee>100) throw Error('Invalid bankroll or commission');
  let balance=initial,peak=initial,maxDrawdown=0,played=0,losses=0,longestLoss=0;
  for(const {pick,winner,price} of trials) {
    if(balance<1) break;
    if(!Number.isFinite(price)||price<=1) throw Error('Invalid price');
    balance+=pick===winner?(price-1)*(1-fee/100):-1;
    played++;
    losses=pick===winner?0:losses+1;
    longestLoss=Math.max(longestLoss,losses);
    peak=Math.max(peak,balance);
    maxDrawdown=Math.max(maxDrawdown,peak-balance);
  }
  return {initial,balance,played,netUnits:balance-initial,roi:played?(balance-initial)/played:null,
    maxDrawdown,longestLoss,ruined:balance<1};
}
module.exports={bankroll};
