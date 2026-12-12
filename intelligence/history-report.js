'use strict';

// Offline only. Input is a chronological NDJSON export from a single capture source.
const {rolling}=require('./statistics');
const {transitions:matrix}=require('./transitions');
const {randomness}=require('./randomness');
const {backtest}=require('../simulation/backtest');
const {simulate}=require('../simulation/monte-carlo');
const {PLAYERS:players}=require('./probability');
function historyReport(rows, commissionPct) {
  if (!Number.isFinite(commissionPct) || commissionPct < 0 || commissionPct >= 100)
    throw new Error('Supply a commission percentage in [0,100).');
  const seen = new Set(), duplicates = new Set();
  let last = -1;
  for (const row of rows) {
    if (!players.includes(row?.n) || !Number.isSafeInteger(row.t) || row.t < last ||
        row.device_id !== rows[0].device_id) throw new Error('Expected ordered rounds from one source.');
    last = row.t;
    const id = row.quote?.round;
    if (id && seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  const windows=rolling(rows), conditional=matrix(rows);
  const transitions=Object.fromEntries(Object.entries(conditional).map(([p,r])=>[p,r.counts]));
  const agents = Object.fromEntries(['P10','P11','previous'].map(name =>
    [name,{wins:0,netUnits:0,peak:0,maxDrawdown:0}]));
  const exclusions = {noPrior:rows.length ? 1 : 0, gap:0, tiedTime:0, missingQuote:0,
    duplicateQuote:0, roundMismatch:0, invalidTime:0, missingPrice:0};
  let eligible = 0;
  for (let i=1; i<rows.length; i++) {
    const row = rows[i], prior = rows[i-1], q = row.quote;
    if (row.gap) { exclusions.gap++; continue; }
    if (prior.t === row.t) { exclusions.tiedTime++; continue; }

    if (typeof q?.round !== 'string' || !q.round) { exclusions.missingQuote++; continue; }
    if (duplicates.has(q.round)) { exclusions.duplicateQuote++; continue; }
    if (row.round && row.round !== q.round) { exclusions.roundMismatch++; continue; }
    if (!Number.isSafeInteger(q.t) || q.t <= prior.t || q.t >= row.t) {
      exclusions.invalidTime++;
      continue;
    }
    const picks = {P10:10,P11:11,previous:prior.n};
    if (!Object.values(picks).every(n => Number.isFinite(q.back?.[n]) && q.back[n]>1 && q.back[n]<1000)) {
      exclusions.missingPrice++;
      continue;
    }
    eligible++;
    for (const [name,n] of Object.entries(picks)) {
      const agent = agents[name], hit = n === row.n;
      if (hit) agent.wins++;
      agent.netUnits += hit ? (q.back[n]-1)*(1-commissionPct/100) : -1;
      agent.peak = Math.max(agent.peak,agent.netUnits);
      agent.maxDrawdown = Math.max(agent.maxDrawdown,agent.peak-agent.netUnits);
    }
  }
  for (const agent of Object.values(agents)) {
    agent.roi = eligible ? agent.netUnits/eligible : null;
    delete agent.peak;
  }
  return {rounds:rows.length, windows, transitions, conditional, tests:randomness(rows),
    combinations:Object.fromEntries(players.map(target=>[target,
      require('../simulation/positions').comparePositions(rows,target,100,commissionPct)])),
    simulation:simulate(), evaluation:backtest(rows,commissionPct), paper:{commissionPct,eligible,excluded:rows.length-eligible,exclusions,agents}};
}
function reportsBySource(rows, commissionPct) {
  const groups = new Map();
  for (const row of rows) {
    const source = row?.device_id;
    if (typeof source !== 'string' || !source.trim()) throw new Error('Each row requires device_id.');
    if (!groups.has(source)) groups.set(source, []);
    groups.get(source).push(row);
  }
  return Array.from(groups, ([device_id,items]) => ({device_id, report:historyReport(items,commissionPct)}));
}
module.exports = { historyReport, reportsBySource };
if (require.main === module) {
  const lines = require('node:fs').readFileSync(0,'utf8').split(/\r?\n/).filter(line => line.trim());
  const report = process.argv[3] === '--by-source' ? reportsBySource : historyReport;
  console.log(JSON.stringify(report(lines.map(line => JSON.parse(line)),Number(process.argv[2])),null,2));
}
