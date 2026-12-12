'use strict';
// Bound background work so parallel analytics requests cannot starve the decision server.
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
let busy=false;
async function research(rows,fee) {
  if(busy) return null;
  busy=true;
  try {
    return await new Promise((resolve,reject)=>{
      const worker=new Worker(__filename,{workerData:{rows,fee}});
      worker.once('message',resolve);
      worker.once('error',reject);
      worker.once('exit',code=>{if(code) reject(Error('Research worker exited'));});
    });
  } finally {busy=false;}
}
if(!isMainThread && parentPort && require.main===module) {
  parentPort.postMessage(require('./history-report').historyReport(workerData.rows,workerData.fee));
}
module.exports={research};
