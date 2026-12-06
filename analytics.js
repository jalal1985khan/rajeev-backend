const V32 = require('../lib/game');
const V32Models = require('../lib/models');

function analyzeRounds(values, win, odds, recent, withExact = false, liveN = 0) {
  const scored = values.slice(-1000);
  const bt = V32.backtest(scored, win, odds || undefined);
  // Latest rounds: each pick made from the rounds before that row only (recent is newest first).
  const latest = [];
  recent.slice(0, 10).forEach((r, i) => {
    const idx = values.length - 1 - i;
    if (idx < 1 || values[idx] !== r.n) return;
    const h = values.slice(0, idx), a = V32.autoChoose(h);
    latest.push({ t: r.t, round: r.round, gap: !!r.gap, n: r.n, auto: V32.SYSTEMS[a.method](h), autoMethod: a.method.replace('Always ', ''),
      hot: V32.SYSTEMS['Hottest in last 20'](h), rep: V32.SYSTEMS['Repeat last winner'](h), pat: V32.SYSTEMS['Pattern: after the last 2 results'](h) });
  });
  const f = V32.fairness(values, win);
  const obs = { n: values.length, counts: V32.counts(values), runs: V32.longestStreaks(values), chi: f.chi, unusual: !!f.unusual };
  const t0 = performance.now();
  const lab = V32Models.train(values, { prior: win, odds });
  // The live view's auto pick, and how Auto has done since capture started (walk-forward).
  const nextAuto = V32.autoChoose(values);
  let aHits = 0, aN = 0, lastAuto = null;
  for (let k = Math.max(1, values.length - liveN); k < values.length; k++) {
    const h = values.slice(0, k), g = V32.SYSTEMS[V32.autoChoose(h).method](h);
    aN++; if (g === values[k]) aHits++;
    if (k === values.length - 1) lastAuto = g;
  }
  const liveAuto = { nextPick: V32.SYSTEMS[nextAuto.method](values), nextMethod: nextAuto.method, hitRate: nextAuto.hitRate, rounds: nextAuto.rounds, aHits, aN, lastAuto };
  const out = { scored: scored.length, bt, lab, latest, obs, liveAuto, real: values.length, ms: performance.now() - t0, at: Date.now() };
  if (withExact) out.exactAll = { exact: V32.exact(), cardNames: V32.CARD_NAMES };
  return out;
}

module.exports = { analyzeRounds };
