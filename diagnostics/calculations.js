'use strict';

// Only bounded display strings cross the API. Never serialize request bodies or raw history.
function calculations() {
  const lines = [];
  const trace = line => {
    if (lines.length < 72) lines.push(String(line).slice(0, 310));
  };
  function finish(result) {
    if (result.claimed) trace('Claim · reserved for this device, awaiting desktop execution');
    return [...lines, (result.shouldBet ? 'Approved' : 'Stopped before submission') +
      ' · ' + String(result.reason || result.stopReason || 'No reason supplied').slice(0,310)];
  }
  return {trace,finish};
}
module.exports = {calculations};
