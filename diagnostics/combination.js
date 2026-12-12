'use strict';
// The desktop reports receipt evidence. Only the originally reserved prices,
// sides and amounts are used for settlement. Refuse a second unresolved claim.
async function outstanding(pool,accountId,deviceId,request) {
  const {rows:[claim]}=await pool.query(
    `SELECT round_id,device_id,observed_at,instruction FROM monitor_play_claims
     WHERE account_id=$1 AND instruction ? 'basket' AND NOT instruction ? 'review'
       AND NOT instruction ? 'settlement'
       AND COALESCE(instruction->'execution'->>'status','') NOT IN
         ('expired','cutoff','round-changed','market-closed','clock-unreadable','price-changed','context-changed','failed')
     ORDER BY observed_at DESC LIMIT 1`,[accountId]);
  if(!claim) {
    if(!request.receipt?.basket) return null;
    // A response can be lost after the settlement commit.
    const {rows:[saved]}=await pool.query(
      `SELECT instruction FROM monitor_play_claims WHERE account_id=$1 AND device_id=$2
        AND round_id=$3 AND observed_at=$4 AND instruction ? 'settlement'`,
      [accountId,deviceId,request.receipt.marketRound,request.receipt.observedAt]);
    if(!saved?.instruction.basket) return 'No matching combination claim. Check My Bet.';
    const basket=saved.instruction.basket;
    request.receipt={...request.receipt,basket,number:basket.legs[0].number,side:basket.legs[0].side};
    return null;
  }
  if(claim.device_id!==deviceId) return 'Waiting for the originating device to resolve its combination.';
  const receipt=request.receipt;
  const execution=claim.instruction.execution;
  if(!execution && Date.now()<claim.instruction.expiresAt+15000)
    return 'Waiting for the combination execution report.';
  const recover=()=>({shouldBet:false,reviewReceipt:true,reason:'Review the earlier combination in My Bet.',
    combinationReview:{marketRound:claim.round_id,observedAt:Number(claim.observed_at),
      basket:claim.instruction.basket,matched:claim.instruction.basket.legs.filter((_,i)=>execution?.legs?.[i]==='verified')}});
  if(execution?.status!=='verified') return recover();
  if(receipt?.marketRound!==claim.round_id || receipt.observedAt!==Number(claim.observed_at))
    return recover();
  const basket=claim.instruction.basket;
  request.receipt={marketRound:claim.round_id,observedAt:receipt.observedAt,basket,
    number:basket.legs[0].number,side:basket.legs[0].side};
  return null;
}
// Serialize claims across desktop devices even if they report different round IDs.
async function reserve(pool,accountId,sql,params) {
  const db=await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT id FROM monitor_accounts WHERE id=$1 FOR UPDATE',[accountId]);
    const busy=await outstanding(db,accountId,params[3],{});
    const claim=busy?{rowCount:0}:await db.query(sql,params);
    await db.query('COMMIT');
    return claim;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {db.release();}
}
module.exports={outstanding,reserve};
