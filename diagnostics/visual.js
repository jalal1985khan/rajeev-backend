'use strict';
const documentName='visual-results.json';
function validate(proof,snapshot,at) {
  if(!proof||!snapshot.round||snapshot.disconnected||(!snapshot.marketClosed && snapshot.timer!==0)||
    proof.round!==snapshot.round||!Number.isSafeInteger(proof.at)||proof.at>at||at-proof.at>4500||
    !Array.isArray(proof.players)||proof.players.length!==4) return null;
  const players=[];
  for(const [index,card] of proof.players.entries()) {
    if(!Number.isInteger(card?.rank)||card.rank<6||card.rank>13||card.total!==index+8+card.rank) return null;
    players.push({rank:card.rank,total:card.total});
  }
  const totals=players.map(p=>p.total), high=Math.max(...totals);
  const winner=totals.indexOf(high)===totals.lastIndexOf(high)?8+totals.indexOf(high):null;
  return {round:proof.round,at:proof.at,players,winner};
}
function compare(proof,rows,now) {
  const matches=rows.filter(row=>row.quote?.round===proof.round || row.round===proof.round);
  const row=matches[0];
  const status=proof.conflict?'conflicting-frames':!proof.winner?'tie-unresolved':
    !row?(now-proof.at>=150000?'missing-result':'waiting'):
    matches.length!==1||row.gap||(row.round && row.quote?.round && row.round!==row.quote.round)?
      'ambiguous':row.n===proof.winner?'verified':'mismatch';
  return {...proof,status,browserWinner:matches.length===1?row.n:null};
}
function update(history,proof,rows,now) {
  const entries=(history||[]).slice();
  if(proof){
    const index=entries.findIndex(r=>r.round===proof.round);
    if(index<0) entries.unshift(proof);
    else if(entries[index].winner!==proof.winner) entries[index]={...entries[index],conflict:true};
  }
  return entries.slice(0,100).map(entry=>{
    if(!rows.some(r=>r.round===entry.round||r.quote?.round===entry.round) && entry.browserWinner) return entry;
    return compare(entry,rows,now);
  });
}
module.exports={documentName,validate,compare,update};
