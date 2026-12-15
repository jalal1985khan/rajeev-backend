'use strict';
const {reconcile}=require('./reconciliation');
const states=new Set(['not-attempted','partial','verified','uncertain','expired','cutoff','round-changed','market-closed',
  'clock-unreadable','price-changed','context-changed','failed','interrupted']);
async function recordExecution(db,account,body) {
  const {round,observedAt,receivedAt,submittedAt,finishedAt,status,sessionId,deviceId}=body;
  if (!states.has(status)||typeof round!=='string'||!round||round.length>80||
      ![observedAt,receivedAt,finishedAt].every(Number.isSafeInteger)||
      receivedAt<observedAt||finishedAt<receivedAt||
      (submittedAt!==null && (!Number.isSafeInteger(submittedAt)||submittedAt<receivedAt||submittedAt>finishedAt))||
      (status==='verified' && submittedAt===null)) return 400;
  const event={status,receivedAt,submittedAt,finishedAt,
    decisionToSubmitMs:submittedAt===null?null:submittedAt-receivedAt,
    observationToDecisionMs:receivedAt-observedAt};
  if(body.legs!==undefined) {
    if(!Array.isArray(body.legs)||body.legs.length>4||body.legs.some(x=>!states.has(x))) return 400;
    event.legs=body.legs;
  }
  const saved=await db.query(
    `UPDATE monitor_play_claims SET instruction=instruction||jsonb_build_object('execution',$6::jsonb)
     WHERE account_id=$1 AND device_id=$2 AND session_id=$3 AND round_id=$4 AND observed_at=$5
     AND (NOT (instruction ? 'basket') OR $6::jsonb->>'status'<>'verified' OR
       (jsonb_array_length(instruction->'basket'->'legs')=jsonb_array_length($6::jsonb->'legs')
       AND $6::jsonb->'legs' <@ '["verified"]'::jsonb))
     AND (NOT (instruction ? 'execution') OR instruction->'execution'=$6::jsonb)`,
    [account,deviceId,sessionId,round,observedAt,JSON.stringify(event)]);
  return saved.rowCount?200:409;
}
async function lifecycle(db,account,deviceId) {
  const {rows}=await db.query(
    `SELECT c.round_id,c.observed_at,c.instruction,c.session_id,
       ARRAY(SELECT r.payload FROM monitor_rounds r WHERE r.account_id=c.account_id
         AND r.device_id=c.device_id AND r.payload->'quote'->>'round'=c.round_id
         AND (r.payload->>'t')::bigint>c.observed_at LIMIT 2) AS matches
     FROM monitor_play_claims c WHERE c.account_id=$1 AND c.device_id=$2
     ORDER BY c.observed_at DESC LIMIT 100`,[account,deviceId]);
  const {rows:[visual]}=await db.query(
    "SELECT payload FROM monitor_runtime_documents WHERE account_id=$1 AND device_id=$2 AND name='visual-results.json'",
    [account,deviceId]);
  const now=Date.now();
  return rows.map(({round_id:round,observed_at,session_id:sessionId,instruction,matches})=>{
    const {basket,execution,decidedAt,expiresAt}=instruction;
    const {number,side}=basket?.legs[0]||instruction;
    const observedAt=Number(observed_at);
    let status=execution?.status || (now>expiresAt?'missing-execution':'claimed');
    const evidence=visual?.payload?.find(x=>x.round===round);
    let winner=null;
    if(status==='verified') {
      const result=reconcile({number,side,basket,observedAt,marketRound:round},matches,now,evidence);
      status=result.settledRound?(result.lost?'lost':result.net===0?'even':'won'):result.reviewReceipt?'review':'pending-result';
      winner=result.row?.n??null;
    }
    const review=instruction.review;
    // A single claim stores the approved stake. Price bounds are not fill prices.
    const stake=!basket && execution?.status==='verified' && Number.isFinite(instruction.amount)
      ? {amount:instruction.amount} : {};
    return {round,sessionId,number,side,basket,...stake,observedAt,decidedAt,expiresAt,execution,
      status:review?'reviewed':status,winner,review,visual:evidence?.status};
  });
}
module.exports={recordExecution,lifecycle};
