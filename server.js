const http = require('node:http');
const {splitSettingsError}=require('./probability-split');
const {downloadLinks,serveDownload}=require('./downloads');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const game = require('../lib/game');
const visual=require('./diagnostics/visual');
const { createDecisionLog } = require('./diagnostics/decision-log');
const { decidePlay, sessionStop } = require('./rules');
const { analyzeRounds } = require('./analytics');
const { withMonitorStore, hasBackendCapture, captureCheckpoint } = require('./monitor-store');
const { createMonitor } = require('../server');
const { createAuth, createUser } = require('./auth');

const MAX_JSON_BYTES = 256 * 1024;
const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
async function readJsonBody(req, { emptyAsObject = false, requirePlainObject = false, tooLargeError = 'Request body too large.' } = {}) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_JSON_BYTES) {
      const error = new Error(tooLargeError);
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (emptyAsObject && raw.trim() === '') return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const error = new Error('Invalid JSON.');
    error.status = 400;
    throw error;
  }
  if (requirePlainObject && !isPlainObject(parsed)) {
    const error = new Error('Request body must be a JSON object.');
    error.status = 400;
    throw error;
  }
  return parsed;
}

const hash = token => createHash('sha256').update(token).digest('hex');
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const validRound = row => row && game.isPlayer(row.n) &&
  Number.isSafeInteger(row.t) && row.t >= 0 && row.t <= 8640000000000000;
const limitFields = ['budget', 'lossLimit', 'profitTarget', 'timeLimitMin'];
function savedLimitFields(settings) {
  const fields=Object.fromEntries(limitFields.map(key=>[key,settings[key]??0]));
  if (settings.riskControls) fields.riskControls=settings.riskControls;
  return fields;
}
const breaksHistory = row => row.gap || (row.round && row.quote?.round && row.round !== row.quote.round);

function roundPredictions(item) {
  if (breaksHistory(item.payload)) return null;
  const history = [];
  let sequence = BigInt(item.sequence) - 1n;
  for (const previous of item.previous) {
    if (BigInt(previous.sequence) !== sequence || breaksHistory(previous.payload) || !validRound(previous.payload)) break;
    history.push(previous.payload.n);
    sequence--;
  }
  if (!history.length) return null;
  history.reverse();
  const { method } = game.autoChoose(history);
  return {
    auto: game.SYSTEMS[method](history), autoMethod: method.replace('Always ', ''),
    hot: game.SYSTEMS['Hottest in last 20'](history),
    rep: game.SYSTEMS['Repeat last winner'](history),
    pat: game.SYSTEMS['Pattern: after the last 2 results'](history),
  };
}
const readLimitsSql = `COALESCE(
  (SELECT payload FROM monitor_session_limits WHERE account_id = $1),
  (SELECT payload FROM monitor_import_documents
   WHERE account_id = $1 AND name = 'settings.json' ORDER BY device_id LIMIT 1)
)`;
const expireSessionSql = `UPDATE monitor_sessions SET ended_at=now(), end_reason='time'
  WHERE account_id=$1 AND ended_at IS NULL AND (limits->>'timeLimitMin')::numeric > 0
    AND extract(epoch FROM now() - started_at) / 60 >= (limits->>'timeLimitMin')::numeric`;
const readPreferencesSql = `SELECT COALESCE(
    (SELECT payload FROM monitor_import_documents
     WHERE account_id=$1 AND name='settings.json' ORDER BY device_id LIMIT 1),
    '{}'::jsonb
  ) || COALESCE((SELECT payload FROM monitor_preferences WHERE account_id=$1), '{}'::jsonb) AS payload,
  (SELECT device_id::text || '/' || xmin::text FROM monitor_import_documents
   WHERE account_id=$1 AND name='settings.json' ORDER BY device_id LIMIT 1) AS source_version`;

// A review applies only to the imported settings revision the user saw.
function preferencesFor(accountId, row) {
  const settings = { ...row?.payload };
  if (!settings.autoClickReceiptHold) return { settings, backendHold: null };
  const key = hash(JSON.stringify([accountId, row.source_version, settings.autoClickReceiptHoldReason]));
  if (settings.receiptReview?.backendHold !== key) return { settings, backendHold: key };
  settings.autoClickReceiptHold = false;
  delete settings.autoClickReceiptHoldReason;
  return { settings, backendHold: null };
}

async function recordReview(pool, accountId, review) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT id FROM monitor_accounts WHERE id=$1 FOR UPDATE', [accountId]);
    const { rows: [row] } = await db.query(readPreferencesSql, [accountId]);
    const { settings, backendHold } = preferencesFor(accountId, row);
    const previous = settings[review.backendHold ? 'receiptReview' : 'desktopReview'];
    if (previous?.id === review.id) {
      await db.query('COMMIT');
      const same = previous.outcome === review.outcome && previous.backendHold === review.backendHold;
      return same && (!backendHold || !review.backendHold) ? previous : { conflict: true, backendHold };
    }
    if (review.backendHold && review.backendHold !== backendHold) {
      await db.query('ROLLBACK');
      return { conflict: true, backendHold };
    }
    const saved = { ...review, at: Date.now() };
    if(review.claim) {
      await db.query(`UPDATE monitor_play_claims SET instruction=instruction||jsonb_build_object('review',$4::jsonb)
        WHERE account_id=$1 AND round_id=$2 AND observed_at=$3 AND NOT (instruction ? 'review')`,
        [accountId,review.claim.round,review.claim.observedAt,JSON.stringify({at:saved.at,outcome:saved.outcome})]);
    }
    const patch = review.backendHold ? { receiptReview: saved } : { desktopReview: saved };
    await db.query(`INSERT INTO monitor_preferences(account_id,payload) VALUES ($1,$2::jsonb)
      ON CONFLICT (account_id) DO UPDATE SET payload=monitor_preferences.payload || EXCLUDED.payload`,
      [accountId, JSON.stringify(patch)]);
    await db.query('COMMIT');
    return saved;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

// Keep preferences, the session, the round log and the quote on one PostgreSQL snapshot.
async function readDecisionState(pool, accountId, deviceId) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows: [prefRow] } = await db.query(readPreferencesSql, [accountId]);
    const { settings, backendHold } = preferencesFor(accountId, prefRow);
    const { rows: [session] } = await db.query(
      `SELECT id, started_at, start_balance, limits, COALESCE(balance,start_balance) AS balance, balance_sequence
       FROM monitor_sessions WHERE account_id=$1 AND ended_at IS NULL`, [accountId]
    );
    const { rows: [limitsRow] } = await db.query(`SELECT ${readLimitsSql} AS payload`, [accountId]);
    const limits = Object.fromEntries(limitFields.map(key =>
      [key, session?.limits?.[key] ?? limitsRow?.payload?.[key] ?? 0]));

    // Limits are frozen at session start. Later preference edits apply to the next session.
    limits.riskControls=session?.limits?.riskControls ?? {};
    const { rows: roundRows } = await db.query(
      `SELECT device_id, payload FROM monitor_rounds
       WHERE account_id=$1 AND ($2::uuid IS NULL OR device_id = $2)
       ORDER BY (payload->>'t')::bigint DESC, device_id DESC, sequence DESC
       LIMIT 1000`,
      [accountId, deviceId]
    );
    const rounds = roundRows
      .slice()
      .reverse()
      .map(row => {
        const payload = isPlainObject(row?.payload) ? row.payload : null;
        if (!validRound(payload)) return null;
        return row?.device_id != null
          ? { ...payload, device_id: row.device_id }
          : payload;
      })
      .filter(Boolean);

    const { rows: [observation] } = await db.query(
      `SELECT observed_at, snapshot,
         (SELECT payload->'capture'->'resultGapPending' FROM monitor_runtime_documents
          WHERE account_id=o.account_id AND device_id=o.device_id AND name='capture-state.json') AS result_gap,
         (SELECT payload FROM monitor_runtime_documents
          WHERE account_id=o.account_id AND device_id=o.device_id AND name='visual-results.json') AS visual
       FROM monitor_browser_observations o
       WHERE account_id=$1 AND ($2::uuid IS NULL OR device_id=$2)
       ORDER BY observed_at DESC LIMIT 1`, [accountId, deviceId]
    );
    await db.query('COMMIT');
    return { settings, backendHold, limits, session, rounds, observation };
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

function jevSettingsError(settings) {
  if(process.env.V32_JEV_LIVE!=='1') return 'JEV is unavailable on this server.';
  if(settings.autoClickNumber!=='auto'||settings.autoClickSmartStreak)
    return 'With JEV requires History-based targeting and Smart 11-streak off.';
  if(!Number.isFinite(settings.historyCommissionPct)) return 'Select the exchange fee or No fee for JEV.';
  if(settings.autoClick && (!Number.isSafeInteger(settings.autoClickAmount)||settings.autoClickAmount<100||
      (settings.autoClickAmountMode==='fixed'&&settings.autoClickFixedAmount<100)))
    return 'JEV requires a whole-rupee round maximum and at least ₹100 per bet.';
}

function createApi(pool, { downloadDir=join(__dirname,'dist','downloads'), decisionLog = createDecisionLog(), jevShadow = process.env.V32_JEV_SHADOW === '1' } = {}) {
  const shadow=jevShadow ? require('./intelligence/jev/shadow').createShadow() : null;
  const auth = createAuth(pool);
  const api=http.createServer(async (req, res) => {
    const send = (status, data) => res.writeHead(status, {
      'Content-Type': 'application/json', 'Cache-Control': 'no-store',
    }).end(JSON.stringify(data));

    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/healthz') {
        return send(200, { ok: true });
      }
      if (req.method === 'GET' && url.pathname === '/readyz') {
        try {
          await pool.query({
            text: 'SELECT id FROM monitor_accounts LIMIT 0',
            query_timeout: 3000,
          });
          return send(200, { ok: true });
        } catch {
          return send(503, { ok: false });
        }
      }
      const token = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization || '')?.[1];
      if (req.method === 'GET' && url.pathname === '/gecko.png') {
        return res.writeHead(200, {'Content-Type':'image/png'}).end(readFileSync(join(__dirname,'gecko.png')));
      }
      if (['GET','HEAD'].includes(req.method) && url.pathname.startsWith('/downloads/')) {
        return await serveDownload(req,res,downloadDir,url.pathname);
      }
      if (req.method === 'GET' && url.pathname === '/admin') {
        const links=await downloadLinks(downloadDir);
        return res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
        }).end(readFileSync(join(__dirname, 'admin.html'),'utf8').replace('<!-- downloads -->',links));
      }
      if (url.pathname.startsWith('/v1/auth/') || url.pathname.startsWith('/v1/admin/')) {
        return await auth.handle(req, url.pathname, token, send);
      }
      if (!token) return send(401, { error: 'Account token required.' });
      const user = await auth.principal(token);
      const account = user ? { id: user.account_id } : (await pool.query(
        `SELECT a.id FROM monitor_accounts a WHERE a.token_hash = $1
         AND NOT EXISTS (SELECT 1 FROM monitor_users u WHERE u.account_id=a.id)`, [hash(token)]
      )).rows[0];
      if (!account) return send(401, { error: 'Invalid account token.' });
      if (req.method === 'GET' && url.pathname === '/v1/odds/exact') {
        const known = {};
        for (const [player, card] of url.searchParams) {
          const value = Number(card);
          if (!game.PLAYERS.includes(Number(player)) || String(Number(player)) !== player ||
              !Number.isInteger(value) || value < 6 || value > 13 || Object.hasOwn(known, player)) {
            return send(400, { error: 'Supply one card value from 6 through 13 per player.' });
          }
          known[player] = value;
        }
        return send(200, { win: game.exact(known).win });
      }
      const observations = url.pathname === '/v1/browser/observation';
      const captureControl = url.pathname === '/v1/browser/capture';
      const practiceAction = ['/v1/practice/start', '/v1/practice/stop'].includes(url.pathname);
      if (observations && req.method === 'GET') {
        const deviceId = url.searchParams.get('deviceId');
        if (!uuid.test(deviceId || '')) return send(400, { error: 'A device UUID is required.' });
        const { rows } = await pool.query(
          'SELECT observed_at, snapshot FROM monitor_browser_observations WHERE account_id=$1 AND device_id=$2',
          [account.id, deviceId]
        );
        return send(200, { observation: rows[0] || null });
      }
      if (req.method === 'GET' && url.pathname === '/v1/rounds.csv') {
        const { rows } = await pool.query(
          `SELECT payload FROM monitor_rounds WHERE account_id=$1
           ORDER BY (payload->>'t')::bigint, device_id, sequence`, [account.id]
        );
        const lines = ['time,winner,round_id,gap'];
        for (const { payload } of rows) {
          if (!validRound(payload)) continue;
          const id = typeof payload.round === 'string' && /^[a-z0-9][a-z0-9_-]{0,79}$/i.test(payload.round)
            ? payload.round : '';
          lines.push(`${new Date(payload.t).toISOString()},${payload.n},${id},${payload.gap ? 1 : 0}`);
        }
        return res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
          'Content-Disposition': 'attachment; filename="Gecko.v2-rounds.csv"',
        }).end(lines.join('\n') + '\n');
      }
      if (req.method === 'GET' && url.pathname === '/v1/session/history') {
        await pool.query(expireSessionSql, [account.id]);
        const { rows } = await pool.query(
          `SELECT payload FROM monitor_import_documents
           WHERE account_id=$1 AND name='sessions.ndjson' ORDER BY device_id LIMIT 1`,
          [account.id]
        );
        const finished = await pool.query(
          `SELECT id, started_at, ended_at, start_balance, balance, end_reason, limits
           FROM monitor_sessions WHERE account_id=$1 AND ended_at IS NOT NULL
           ORDER BY ended_at DESC, id DESC LIMIT 30`, [account.id]
        );
        const imported = Array.isArray(rows[0]?.payload) ? rows[0].payload : [];
        const sessions = finished.rows.map(row => {
          const startBalance = Number(row.start_balance);
          const balance = Number(row.balance ?? row.start_balance);
          return {
            id: row.id, active: false, startedAt: row.started_at.getTime(), endedAt: row.ended_at.getTime(),
            startBalance, balance, net: balance - startBalance, settings: row.limits,
            reason: row.end_reason ? `limit: ${row.end_reason}` : 'ended',
          };
        });
        return send(200, { sessions: [...sessions, ...imported]
          .sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0)).slice(0, 30) });
      }
      const sessionLimits = url.pathname === '/v1/settings/session-limits';
      const preferences = url.pathname === '/v1/settings';
      if (preferences && req.method === 'GET') {
        const { rows: [saved] } = await pool.query(readPreferencesSql, [account.id]);
        const { rows: [limits] } = await pool.query(`SELECT ${readLimitsSql} AS payload`, [account.id]);
        const { settings } = preferencesFor(account.id, saved);
        for (const key of limitFields) if (limits.payload && Object.hasOwn(limits.payload, key)) settings[key] = limits.payload[key];
        if(limits.payload?.riskControls) settings.riskControls=limits.payload.riskControls;
        return send(200, { settings, recoveryControls:true, riskControlsSupported:true, fixedStakeSupported:true, pairedLaySupported:true, splitSupported:true, negativeSplitSupported:true, jevModelSettings:true, jevLiveSupported:process.env.V32_JEV_LIVE==='1' });
      }
      const sessionAction = new Map([
        ['/v1/session', 'current'], ['/v1/session/start', 'start'], ['/v1/session/start-positions','start'], ['/v1/session/end', 'end'],
        ['/v1/session/balance', 'balance'],
      ]).get(url.pathname);
      if (sessionAction === 'current' && req.method === 'GET') {
        await pool.query(expireSessionSql, [account.id]);
        const { rows } = await pool.query(
          `SELECT id, started_at, start_balance, limits, COALESCE(balance,start_balance) AS balance, balance_sequence
           FROM monitor_sessions WHERE account_id=$1 AND ended_at IS NULL`,
          [account.id]
        );
        return send(200, { session: rows[0] || null });
      }
      if (sessionAction && (sessionAction === 'current' || req.method !== 'POST')) {
        return send(405, { error: 'Unsupported session operation.' });
      }
      if (sessionLimits && req.method === 'GET') {
        const { rows } = await pool.query(
          `SELECT ${readLimitsSql} AS payload`, [account.id]
        );
        const payload = rows[0]?.payload;
        return send(200, { limits: payload
          ? savedLimitFields(payload) : null });
      }
      if (url.pathname === '/v1/history/research' && req.method === 'GET') {
        const deviceId = url.searchParams.get('deviceId');
        if (!deviceId || !uuid.test(deviceId)) return send(400,{error:'Specify a device UUID.'});
        const {rows} = await pool.query(
          'SELECT payload FROM monitor_rounds WHERE account_id=$1 AND device_id=$2 ORDER BY sequence DESC LIMIT 1000',
          [account.id,deviceId]);
        const {rows:[pref]} = await pool.query(readPreferencesSql,[account.id]);
        const fee = pref.payload.historyCommissionPct ?? 0;
        if (!Number.isFinite(fee) || fee<0 || fee>=100) return send(400,{error:'Invalid commission.'});
        const data = rows.reverse().map(r=>r.payload);
        if (data.some((r,i)=>!validRound(r) || (i && r.t<data[i-1].t)))
          return send(409,{error:'Inconsistent device history.'});
        const report = await require('./intelligence/research').research(data,fee);
        return report ? send(200,{paperOnly:true,report}) : send(503,{error:'Research busy. Retry later.'});
      }
      const analytics = url.pathname === '/v1/history/analytics';
      if (req.method === 'GET' && (analytics || url.pathname === '/v1/history/strategy-review')) {
        const deviceId = url.searchParams.get('deviceId');
        if (deviceId !== null && !uuid.test(deviceId)) return send(400, { error: 'Invalid device UUID.' });
        const { rows } = await pool.query(
          `SELECT payload FROM monitor_rounds WHERE account_id = $1
           AND ($2::uuid IS NULL OR device_id = $2)
           ORDER BY (payload->>'t')::bigint DESC, device_id DESC, sequence DESC LIMIT 1000`,
          [account.id, deviceId]
        );
        const { rows: settings } = await pool.query(readPreferencesSql, [account.id]);
        const fee = settings[0]?.payload?.historyCommissionPct;
        const commission = Number.isFinite(fee) && fee >= 0 && fee <= 100 ? fee : null;
        let back = null;
        if (deviceId) {
          const { rows: [observation] } = await pool.query(
            `SELECT snapshot FROM monitor_browser_observations WHERE account_id=$1 AND device_id=$2
             AND observed_at BETWEEN $3 AND $4`, [account.id, deviceId, Date.now() - 3000, Date.now()]
          );
          const snapshot = observation?.snapshot;
          if (snapshot?.round && snapshot.results?.length >= 5 && !snapshot.disconnected &&
              !snapshot.marketClosed && snapshot.timer > 5 && snapshot.timer <= 30) back = snapshot.odds?.back ?? null;
        }
        if (analytics) {
          const recent = rows.map(row => row.payload).filter(validRound);
          const win = game.exact().win;
          return send(200, { ...analyzeRounds(recent.map(row => row.n).reverse(), win, back, recent, true), win, back });
        }
        const review = game.reviewQuotedRounds(rows.reverse().map(row => row.payload), back, commission, game.exact().win);
        return send(200, { ...review, currentPaper: review.next });
      }
      if (url.pathname === '/v1/auto-click/review') {
        if (req.method !== 'POST') return send(405, { error: 'Use POST.' });
        let body;
        try {
          body = await readJsonBody(req, { requirePlainObject: true });
        } catch (error) {
          return send(error.status || 400, { error: error.message });
        }
        const { id, outcome, backendHold } = body;
        if (typeof id !== 'string' || !uuid.test(id) || !['won','lost','void'].includes(outcome) ||
            !(backendHold === null || (typeof backendHold === 'string' && /^[a-f0-9]{64}$/.test(backendHold)))) {
          return send(400, { error: 'Invalid receipt review.' });
        }
        const claim=body.claim;
        if (claim!==undefined && (backendHold || typeof claim?.round!=='string' ||
            !/^[a-z0-9_-]{1,80}$/i.test(claim.round)||!Number.isSafeInteger(claim.observedAt)))
          return send(400,{error:'Invalid review claim.'});
        const review = await recordReview(pool, account.id, { id, outcome, backendHold,
          ...(claim?{claim:{round:claim.round,observedAt:claim.observedAt}}:{}) });
        if (review.conflict) return send(409, { ...review, error: 'Receipt review changed. Check My Bet again.' });
        return send(200, { ok: true, review });
      }
      if (url.pathname === '/v1/auto-click/execution') {
        if (req.method !== 'POST') return send(405,{error:'Use POST.'});
        let body;
        try { body=await readJsonBody(req,{requirePlainObject:true}); }
        catch(error) { return send(error.status||400,{error:error.message}); }
        if (![body.sessionId,body.deviceId].every(id=>typeof id==='string' && uuid.test(id)))
          return send(400,{error:'Invalid execution identity.'});
        const code=await require('./diagnostics/lifecycle').recordExecution(pool,account.id,body);
        return send(code,code===200?{ok:true}:{error:'Invalid or conflicting execution report.'});
      }
      if (url.pathname === '/v1/browser/verification' && req.method==='POST') {
        let body;
        try {body=await readJsonBody(req,{requirePlainObject:true});}
        catch(error){return send(error.status||400,{error:error.message});}
        const {deviceId,captureId}=body;
        if(![deviceId,captureId].every(id=>typeof id==='string' && uuid.test(id)))
          return send(400,{error:'Invalid capture identity.'});
        const verified=await withMonitorStore(pool,account.id,deviceId,async(store,tx)=>{
          const control=tx.readDocument('capture-control.json');
          if(!control?.active||control.captureId!==captureId) return null;
          const {rows:[live]}=await tx.db.query(
            'SELECT snapshot FROM monitor_browser_observations WHERE account_id=$1 AND device_id=$2',
            [account.id,deviceId]);
          const now=Date.now();
          const proof=live && visual.validate(body.proof,live.snapshot,now);
          if(!proof) return null;
          const entries=visual.update(tx.readDocument(visual.documentName),proof,store.loadRounds().slice(-100),now);
          tx.writeDocument(visual.documentName,entries);
          return entries.find(item=>item.round===proof.round);
        });
        return verified?send(200,{verified}):send(409,{error:'Frame does not match the closed market.'});
      }
      if (url.pathname === '/v1/browser/verification' && req.method==='GET') {
        const deviceId=url.searchParams.get('deviceId');
        if (!deviceId||!uuid.test(deviceId)) return send(400,{error:'Specify a device UUID.'});
        const {rows:[saved]}=await pool.query(
          'SELECT payload FROM monitor_runtime_documents WHERE account_id=$1 AND device_id=$2 AND name=$3',
          [account.id,deviceId,visual.documentName]);
        const results=(saved?.payload||[]).map(item=>item.status==='waiting'?
          visual.compare(item,[],Date.now()):item);
        return send(200,{results});
      }
      if (shadow && req.method==='GET' && url.pathname==='/v1/history/jev') {
        const deviceId=url.searchParams.get('deviceId');
        if(!uuid.test(deviceId||''))return send(400,{error:'Specify a device UUID.'});
        return send(200,shadow.read(account.id,deviceId));
      }
      if (url.pathname === '/v1/auto-click/lifecycle' && req.method==='GET') {
        const deviceId=url.searchParams.get('deviceId');
        if(!deviceId||!uuid.test(deviceId)) return send(400,{error:'Specify a device UUID.'});
        const claims=await require('./diagnostics/lifecycle').lifecycle(pool,account.id,deviceId);
        return send(200,{claims,...decisionLog.read(account.id,deviceId)});
      }
      if (url.pathname === '/v1/auto-click/diagnostics') {
        if (req.method !== 'GET') return send(405, { error: 'Use GET.' });
        return send(200, decisionLog.read(account.id));
      }
      if (url.pathname === '/v1/auto-click/decision') {
        if (req.method !== 'POST') return send(405, { error: 'Use POST.' });
        let body;
        try {
          body = await readJsonBody(req, {
            emptyAsObject: true,
            requirePlainObject: true,
            tooLargeError: 'Decision request too large.',
          });
        } catch (error) {
          return send(error.status || 400, { error: error.message });
        }

        const deviceId = body.deviceId === undefined || body.deviceId === null ? null : body.deviceId;
        if (deviceId !== null && (typeof deviceId !== 'string' || !uuid.test(deviceId))) {
          return send(400, { error: 'Invalid device UUID.' });
        }

        const hasExplicitBalance = body.balance !== undefined && body.balance !== null;
        if (hasExplicitBalance && (!Number.isFinite(body.balance) || body.balance < 0)) {
          return send(400, { error: 'Balance must be a finite number >= 0.' });
        }

        const report = body.calculations === true ? require('./diagnostics/calculations').calculations() : null;
        let state;
        const finish = result => {
          try {
            decisionLog.record(account.id, body, state, result);
          } catch {
            // Logging failure must never turn a committed claim into a failed request.
            console.error('Decision diagnostics unavailable');
          }
          if(shadow && state && body.execute===true){
            res.once('finish',()=>setImmediate(()=>{
              try{shadow.observe(account.id,body,state,result);}
              catch{console.error('JEV shadow sample unavailable');}
            }));
          }
          return send(200, report ? {...result, calculations:report.finish(result)} : result);
        };
        const expired = await pool.query(expireSessionSql, [account.id]);
        if (expired.rowCount) return finish({ shouldBet: false, stopReason: 'time', reason: 'Session time limit reached.' });
        state = await readDecisionState(pool, account.id, deviceId);
        const { session, observation } = state;
        if (state.backendHold) return finish({
          shouldBet: false, reviewReceipt: true, backendHold: state.backendHold,
          reason: 'An earlier backend wager needs review. Check My Bet.',
        });
        if (body.execute===true && (session?.limits?.positions || body.receipt?.basket || body.positionProtocol===1)) {
          const problem=await require('./diagnostics/combination').outstanding(pool,account.id,deviceId,body);
          if(problem) return finish(typeof problem==='string'?{shouldBet:false,reason:problem}:problem);
        }
        const decision = decidePlay({ ...state, jevLiveEnabled:process.env.V32_JEV_LIVE==='1', request: body, now: Date.now(), trace:report?.trace });
        if (body.execute === true && decision.lossAt === null && Number.isSafeInteger(state.settings.recoveryResetAt)) {
          // A delayed poll cannot clear a newer reset.
          await pool.query(`UPDATE monitor_preferences SET payload=payload-'recoveryResetAt'
            WHERE account_id=$1 AND payload->>'recoveryResetAt'=$2`,[account.id,String(state.settings.recoveryResetAt)]);
        }
        if(body.execute===true && decision.settledRound && body.receipt?.basket) {
          await pool.query(`UPDATE monitor_play_claims SET instruction=instruction||jsonb_build_object('settlement',$4::jsonb)
            WHERE account_id=$1 AND round_id=$2 AND device_id=$3 AND instruction ? 'basket'`,
            [account.id,decision.settledRound,deviceId,JSON.stringify({at:Date.now(),lossAt:decision.lossAt??null})]);
        }
        if (body.execute === true && decision.shouldBet) {
          if (!decision.expiresAt || !deviceId) {
            return finish({ shouldBet: false, reason: 'Execution requires a session and an exact browser observation.' });
          }
          const { number, amount, side, minimumOdds, maximumOdds, expiresAt, mode } = decision;
          const reserve = decision.basket ? require('./diagnostics/combination').reserve : (db,id,sql,params)=>db.query(sql,params);
          const claim = await reserve(pool,account.id,
            `INSERT INTO monitor_play_claims (account_id, round_id, session_id, device_id, observed_at, instruction)
             SELECT s.account_id, $2, s.id, o.device_id, o.observed_at, $6::jsonb
             FROM monitor_sessions s JOIN monitor_browser_observations o USING (account_id)
             WHERE s.account_id=$1 AND s.id=$3 AND s.ended_at IS NULL AND o.device_id=$4
               AND o.observed_at=$5 AND o.snapshot->>'round'=$2 AND clock_timestamp() < to_timestamp($7::double precision / 1000)
               AND s.balance_sequence=$8
             ON CONFLICT (account_id, round_id) DO NOTHING`,
            [account.id, decision.round, session.id, deviceId, decision.observedAt,
              JSON.stringify({ number, amount, side, minimumOdds, maximumOdds, basket:decision.basket, expiresAt, mode, decidedAt:Date.now() }),
              expiresAt, session.balance_sequence]
          );
          if (!claim.rowCount) return finish({ settledRound:decision.settledRound,lossAt:decision.lossAt,shouldBet: false, reason: 'Round already claimed or session or observation changed.' });
          decision.claimed = true;
        }
        return finish({
          balance: observation?.snapshot?.balance ?? (session ? Number(session.balance) : null),
          startBalance: session ? Number(session.start_balance) : null,
          edge: null, stopReason: null, targetBalance: null, ...decision,
        });
      }
      if (!practiceAction && !captureControl && !observations && !sessionAction && !sessionLimits && !preferences && url.pathname !== '/v1/rounds') return send(404, { error: 'Not found.' });
      if ((practiceAction || captureControl) && req.method !== 'POST') return send(405, { error: 'Use POST.' });
      if (req.method === 'GET') {
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const limit = Number(url.searchParams.get('limit') ?? 200);
        const from = url.searchParams.has('fromMs') ? Number(url.searchParams.get('fromMs')) : null;
        const to = url.searchParams.has('toMs') ? Number(url.searchParams.get('toMs')) : null;
        const predictions = url.searchParams.get('includePredictions') === '1';
        if (!Number.isSafeInteger(offset) || offset < 0 ||
            !Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
          return send(400, { error: 'Invalid pagination.' });
        }
        if ([from, to].some(value => value !== null && !Number.isSafeInteger(value)) ||
            (from !== null && to !== null && from > to)) {
          return send(400, { error: 'Invalid date range.' });
        }
        const { rows: [result] } = await pool.query(
          `WITH matching AS (
             SELECT device_id, sequence, payload, (payload->>'t')::bigint AS captured_at
             FROM monitor_rounds WHERE account_id = $1
               AND ($4::bigint IS NULL OR (payload->>'t')::bigint >= $4)
               AND ($5::bigint IS NULL OR (payload->>'t')::bigint <= $5)
           ), page AS (
             SELECT * FROM matching ORDER BY captured_at DESC, device_id DESC, sequence DESC LIMIT $2 OFFSET $3
           )
           SELECT (SELECT count(*) FROM matching) AS total,
             COALESCE(jsonb_agg(jsonb_build_object(
               'device_id', page.device_id, 'sequence', page.sequence::text, 'payload', page.payload,
               'previous', COALESCE(history.previous, '[]'::jsonb)
             ) ORDER BY captured_at DESC, page.device_id DESC, page.sequence DESC), '[]'::jsonb) AS items
           FROM page LEFT JOIN LATERAL (
             SELECT jsonb_agg(jsonb_build_object('sequence', prior.sequence::text, 'payload', prior.payload)
               ORDER BY prior.sequence DESC) AS previous
             FROM (
               SELECT sequence, payload FROM monitor_rounds
               WHERE $6::boolean AND account_id=$1 AND device_id=page.device_id AND sequence<page.sequence
               ORDER BY sequence DESC LIMIT 200
             ) prior
           ) history ON true`,
          [account.id, limit, offset, from, to, predictions]
        );
        const items = result.items.map(({ previous, ...item }) => predictions
          ? { ...item, preds: roundPredictions({ ...item, previous }) } : item);
        return send(200, { items, total: Number(result.total), offset, limit });
      }
      if (req.method !== 'POST') return send(405, { error: 'Use GET or POST.' });
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 256 * 1024) {
          send(413, { error: 'Round batch too large.' });
          return;
        }
        chunks.push(chunk);
      }
      let batch;
      try { batch = JSON.parse(Buffer.concat(chunks)); }
      catch { return send(400, { error: 'Invalid JSON.' }); }
      if (practiceAction) {
        const deviceId = batch?.deviceId;
        if (typeof deviceId !== 'string' || !uuid.test(deviceId)) return send(400, { error: 'A device UUID is required.' });
        const result = await withMonitorStore(pool, account.id, deviceId, store => {
          let practice = store.loadPractice();
          if (url.pathname.endsWith('/start')) {
            const checked = game.checkPractice(batch);
            if (!checked.ok) return checked;
            if (Object.values(checked.practice).some(v => typeof v === 'number' && !Number.isFinite(v))) {
              return { error: 'Practice amounts must be finite.' };
            }
            if (!store.loadTableOdds()?.back) return { error: 'Wait until the backend has read the table odds.' };
            practice = game.newPractice(checked.practice, store.loadRounds().map(row => row.n));
          } else if (practice?.active) {
            practice = { ...practice, active: false, stopped: 'you', stoppedAt: Date.now() };
          }
          store.savePractice(practice);
          return { practice };
        });
        return send(result.error ? 400 : 200, result);
      }
      if (captureControl) {
        const { deviceId, captureId, action } = batch || {};
        if (typeof deviceId !== 'string' || !uuid.test(deviceId) ||
            typeof captureId !== 'string' || !uuid.test(captureId) || !['start', 'stop'].includes(action)) {
          return send(400, { error: 'Invalid capture request.' });
        }
        let gameUrl;
        if (action === 'start') {
          try { gameUrl = new URL(batch.url); } catch {}
          if (!gameUrl || !['http:', 'https:'].includes(gameUrl.protocol) ||
              gameUrl.username || gameUrl.password || gameUrl.href.length > 2048) {
            return send(400, { error: 'Enter a valid game address.' });
          }
        }
        const capture = await withMonitorStore(pool, account.id, deviceId, async (store, tx) => {
          const current = tx.readDocument('capture-control.json');
          if (action === 'stop' && current?.captureId !== captureId) return null;
          if (action === 'start' && current?.captureId === captureId) return current;
          const state = { captureId, active: action === 'start' };
          tx.writeDocument('capture-control.json', state);
          tx.writeDocument(captureCheckpoint, null);
          const practice = store.loadPractice();
          if (practice?.active && (practice.marketRound || practice.nextOdds)) {
            store.savePractice({ ...practice, marketRound: null, nextOdds: null });
          }
          await tx.db.query('DELETE FROM monitor_browser_observations WHERE account_id=$1 AND device_id=$2', [account.id, deviceId]);
          if (gameUrl) store.saveUrl(gameUrl.href);
          return state;
        });
        return capture ? send(200, { capture }) : send(409, { error: 'Capture has already changed.' });
      }
      if (observations) {
        const { deviceId, observedAt, snapshot } = batch || {};
        if (typeof deviceId !== 'string' || !uuid.test(deviceId) || !Number.isSafeInteger(observedAt) ||
            observedAt < 0 || observedAt > Date.now() + 60000 || !snapshot || typeof snapshot !== 'object' ||
            (snapshot.results != null && (!Array.isArray(snapshot.results) || snapshot.results.length > 200 ||
              !snapshot.results.every(game.isPlayer)))) {
          return send(400, { error: 'Invalid browser observation.' });
        }
        const clean = {
          results: snapshot.results ?? null,
          round: typeof snapshot.round === 'string' && /^[a-z0-9_-]{5,40}$/i.test(snapshot.round) ? snapshot.round : null,
          balance: Number.isFinite(snapshot.balance) && snapshot.balance >= 0 ? snapshot.balance : null,
          timer: Number.isFinite(snapshot.timer) && snapshot.timer >= 0 && snapshot.timer <= 30 ? snapshot.timer : null,
          ...(snapshot.ridersCard32===true ? {ridersCard32:true} : {}),
          marketClosed: snapshot.marketClosed === true,
          disconnected: snapshot.disconnected === true,
        };
        const proof=visual.validate(snapshot.visual,clean,observedAt);
        if (snapshot.visual && !proof) clean.visualIssue='Invalid visual reading';
        if (proof) clean.visual=proof;
        const odds = {};
        for (const kind of ['back', 'lay', 'odd', 'even']) {
          const table = snapshot.odds?.[kind];
          if (game.PLAYERS.every(player => Number.isFinite(table?.[player]) && table[player] > 1 && table[player] < 1000)) {
            odds[kind] = Object.fromEntries(game.PLAYERS.map(player => [player, table[player]]));
          }
        }
        const saveObservation = db => db.query(
          `INSERT INTO monitor_browser_observations (account_id, device_id, observed_at, snapshot)
           VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT (account_id,device_id) DO UPDATE
           SET observed_at=EXCLUDED.observed_at, snapshot=EXCLUDED.snapshot
           WHERE monitor_browser_observations.observed_at < EXCLUDED.observed_at`,
          [account.id, deviceId, observedAt, JSON.stringify({ ...clean, odds })]
        );
        if (batch.attributeRounds === true) {
          const result = await withMonitorStore(pool, account.id, deviceId, async (store, tx) => {
            const control = tx.readDocument('capture-control.json');
            if (control && (!control.active || batch.captureId !== control.captureId)) return { accepted: false };
            const saved = await saveObservation(tx.db);
            if (!saved.rowCount) return { accepted: false };
            const savedState = tx.readDocument(captureCheckpoint);
            const { rows: [preferences] } = await tx.db.query(readPreferencesSql, [account.id]);
            const monitor = createMonitor({
              store: {
                ...store,
                loadSettings: () => preferences.payload,
              },
              observationState: savedState, embedded: { close() {} },
            });
            try {
              monitor.onSnapshot({ ...clean, odds }, observedAt);
              const checkpoint = monitor.observationState();
              checkpoint.capture.startedAt ??= observedAt;
              tx.writeDocument(captureCheckpoint, checkpoint);
              const { capture, total, values, gaps, recent, tableOdds, paperRevision, practice, liveValues: capturedValues } = monitor.state();
              const priorVisual=tx.readDocument(visual.documentName);
              if(proof || priorVisual?.length) {
                const results=visual.update(priorVisual,proof,recent,observedAt);
                if(JSON.stringify(results)!==JSON.stringify(priorVisual)) tx.writeDocument(visual.documentName,results);
                capture.visualVerification=results[0];
              }
              const liveValues = capture.startedAt === observedAt
                ? recent.filter(round => round.t >= observedAt).map(round => round.n).reverse()
                : capturedValues;
              const command = clean.disconnected && preferences.payload.autoReconnect !== false
                ? 'reconnect' : null;
              return { accepted: true, command, state: { capture, total, values, gaps, recent, tableOdds, paperRevision, practice, liveValues } };
            } finally {
              await monitor.close({ preserveObservation: true });
            }
          });
          return send(200, result);
        }
        const db = await pool.connect();
        try {
          await db.query('BEGIN');
          await db.query('SELECT id FROM monitor_accounts WHERE id=$1 FOR UPDATE', [account.id]);
          if (await hasBackendCapture(db, account.id, deviceId)) {
            await db.query('ROLLBACK');
            return send(409, { error: 'This device uses backend round attribution.' });
          }
          const result = await saveObservation(db);
          await db.query('COMMIT');
          return send(200, { accepted: Boolean(result.rowCount) });
        } catch (error) {
          await db.query('ROLLBACK');
          throw error;
        } finally {
          db.release();
        }
      }
      if (sessionAction) {
        if (typeof batch?.id !== 'string' || !uuid.test(batch.id)) {
          return send(400, { error: 'A session UUID is required.' });
        }
        if (sessionAction === 'balance') {
          const { balance, sequence } = batch;
          if (!Number.isFinite(balance) || balance < 0 || !Number.isSafeInteger(sequence) || sequence < 0) {
            return send(400, { error: 'Provide a valid balance and observation sequence.' });
          }
          const db = await pool.connect();
          try {
            await db.query('BEGIN');
            const { rows: [session] } = await db.query(
              'SELECT * FROM monitor_sessions WHERE account_id=$1 AND id=$2 FOR UPDATE',
              [account.id, batch.id]
            );
            if (!session) {
              await db.query('ROLLBACK');
              return send(404, { error: 'Session not found.' });
            }
            if (sequence === Number(session.balance_sequence) && balance !== Number(session.balance)) {
              await db.query('ROLLBACK');
              return send(409, { error: 'Observation sequence already has a different balance.' });
            }
            let current = session;
            if (!session.ended_at && sequence > Number(session.balance_sequence)) {
              const endReason = sessionStop(session, balance, Date.now());
              const { rows } = await db.query(
                `UPDATE monitor_sessions SET balance=$3, balance_sequence=$4, end_reason=$5,
                   ended_at=CASE WHEN $5::text IS NULL THEN NULL ELSE now() END
                 WHERE account_id=$1 AND id=$2 RETURNING *`,
                [account.id, batch.id, balance, sequence, endReason]
              );
              current = rows[0];
            }
            await db.query('COMMIT');
            const { account_id, ...result } = current;
            return send(200, { session: result });
          } catch (error) {
            await db.query('ROLLBACK');
            throw error;
          } finally {
            db.release();
          }
        }
        if (sessionAction === 'end') {
          const { rows } = await pool.query(
            `UPDATE monitor_sessions SET ended_at=COALESCE(ended_at, now())
             WHERE account_id=$1 AND id=$2 RETURNING id, ended_at`,
            [account.id, batch.id]
          );
          return rows[0] ? send(200, { session: rows[0] }) : send(404, { error: 'Session not found.' });
        }
        const balance = batch.startBalance;
        if (!Number.isFinite(balance) || balance < 0) {
          return send(400, { error: 'Enter a valid starting balance.' });
        }
        const { rows: [saved] } = await pool.query(`SELECT ${readLimitsSql} AS payload`, [account.id]);
        const checked = game.checkSettings(saved?.payload || {});
        if (!checked.ok) return send(409, { error: 'Save valid session limits first.' });
        const limits = savedLimitFields(checked.settings);
        if (url.pathname==='/v1/session/start-positions' && !batch.positions)
          return send(400,{error:'Missing position configuration.'});
        const {rows:[preferencesRow]}=await pool.query(readPreferencesSql,[account.id]);
        const prefs=preferencesRow.payload;
        const wantsJev=prefs.autoClick===true && prefs.autoClickModel==='jev';
        const wantsSplit=prefs.autoClick===true && prefs.autoClickModel==='split';
        if ((batch.positions==='jev')!==wantsJev || (batch.positions==='split')!==wantsSplit)
          return send(409,{error:'Session model does not match Monitor settings. Reload and start again.'});
        if (batch.positions!==undefined) {
          if(wantsSplit){
            if(url.pathname!=='/v1/session/start-positions'||batch.confirmSplit!==true||
              batch.splitProtocol!==1||batch.splitCap!==prefs.autoClickAmount)
              return send(409,{error:'Confirm probability split and the current round maximum before starting.'});
            const problem=splitSettingsError(prefs);
            if(problem) return send(409,{error:problem});
            limits.confirmSplit=true;
            if(batch.acceptNegativeSplit===true) limits.acceptNegativeSplit=true;
            limits.splitCap=prefs.autoClickAmount;
          }
          if(batch.positions==='jev'){
            if(process.env.V32_JEV_LIVE!=='1'||url.pathname!=='/v1/session/start-positions'||batch.confirmJev!==true)
              return send(409,{error:'JEV live play requires server enablement and explicit confirmation.'});
            const problem=jevSettingsError(prefs);
            if(problem) return send(409,{error:problem});
            limits.confirmJev=true;
          }
          const named=['split','jev','history','independent'].includes(batch.positions) || require('./positions').layCount(batch.positions)>0;
          if(batch.positionProtocol!==1 || (!named && !require('./positions').validPlan(batch.positions)))
            return send(400,{error:'Invalid Back/Lay session configuration.'});
          limits.positions=named?batch.positions:{back:batch.positions.back,lay:batch.positions.lay};
        }
        await pool.query(expireSessionSql, [account.id]);
        const { rows } = await pool.query(
          `INSERT INTO monitor_sessions (account_id, id, start_balance, limits)
           VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT DO NOTHING
           RETURNING id, started_at, start_balance, limits`,
          [account.id, batch.id, balance, JSON.stringify(limits)]
        );
        if (rows[0]) return send(201, { session: rows[0] });
        const existing = await pool.query(
          `SELECT id, started_at, start_balance, limits FROM monitor_sessions
           WHERE account_id=$1 AND id=$2 AND ended_at IS NULL AND start_balance=$3`,
          [account.id, batch.id, balance]
        );
        return existing.rows[0] ? send(200, { session: existing.rows[0] })
          : send(409, { error: 'An active session or reused session ID prevents starting.' });
      }
      if (sessionLimits || preferences) {
        if (!batch || !limitFields.every(key => typeof batch[key] === 'number')) {
          return send(400, { error: 'Provide numeric budget, loss limit, profit target, and time limit.' });
        }
        const checked = game.checkSettings(batch);
        if (!checked.ok) return send(400, { error: checked.error });
        const limits = savedLimitFields(checked.settings);
        if (preferences) {
          const settings = { ...checked.settings };
          if(settings.autoClickModel==='split'){
            const problem=splitSettingsError(settings);
            if(problem) return send(400,{error:problem});
          }
          if(settings.autoClickModel==='jev'){
            const problem=jevSettingsError(settings);
            if(problem) return send(400,{error:problem});
          }
          if (batch.resetRecovery === true) {
            if (!settings.autoClickPauseAfterLoss) return send(400,{error:'Enable pause after loss before resetting.'});
            settings.recoveryResetAt = Date.now();
            settings.autoClickWaitingForPrediction = false;
          } else if (!settings.autoClickPauseAfterLoss) {
            settings.recoveryResetAt = null;
          }
          for (const key of limitFields) delete settings[key];
          delete settings.riskControls;
          await pool.query(
            `WITH updated AS (
               INSERT INTO monitor_preferences (account_id, payload) VALUES ($1, $2::jsonb)
               ON CONFLICT (account_id) DO UPDATE SET payload=monitor_preferences.payload || EXCLUDED.payload
             )
             INSERT INTO monitor_session_limits (account_id, payload) VALUES ($1,$3::jsonb)
             ON CONFLICT (account_id) DO UPDATE SET payload=EXCLUDED.payload`,
            [account.id, JSON.stringify(settings), JSON.stringify(limits)]
          );
          return send(200, { settings: { ...settings, ...limits } });
        }
        await pool.query(
          `INSERT INTO monitor_session_limits (account_id, payload) VALUES ($1, $2::jsonb)
           ON CONFLICT (account_id) DO UPDATE SET payload = EXCLUDED.payload`,
          [account.id, JSON.stringify(limits)]
        );
        return send(200, { limits });
      }
      const { deviceId, offset, items } = batch || {};
      if (typeof deviceId !== 'string' || !uuid.test(deviceId) ||
          !Number.isSafeInteger(offset) || offset < 0 || !Array.isArray(items) ||
          !items.length || items.length > 200 || !Number.isSafeInteger(offset + items.length) ||
          !items.every(validRound)) return send(400, { error: 'Invalid round batch.' });
      const db = await pool.connect();
      try {
        await db.query('BEGIN');
        await db.query('SELECT id FROM monitor_accounts WHERE id=$1 FOR UPDATE', [account.id]);
        if (await hasBackendCapture(db, account.id, deviceId)) {
          await db.query('ROLLBACK');
          return send(409, { error: 'This device uses backend round attribution.' });
        }
        const parameters = [account.id, deviceId, offset, JSON.stringify(items)];
        const result = await db.query(
          `INSERT INTO monitor_rounds (account_id, device_id, sequence, payload)
           SELECT $1, $2, $3::bigint + ordinal - 1, item
           FROM jsonb_array_elements($4::jsonb) WITH ORDINALITY AS batch(item, ordinal)
           ON CONFLICT (account_id, device_id, sequence) DO NOTHING`, parameters
        );
        const { rows } = await db.query(
          `SELECT stored.sequence
           FROM jsonb_array_elements($4::jsonb) WITH ORDINALITY AS batch(item, ordinal)
           JOIN monitor_rounds stored ON stored.account_id=$1 AND stored.device_id=$2
             AND stored.sequence=$3::bigint + ordinal - 1
           WHERE stored.payload IS DISTINCT FROM batch.item LIMIT 1`, parameters
        );
        if (rows.length) {
          await db.query('ROLLBACK');
          return send(409, { error: 'Stored round differs from uploaded data.', sequence: rows[0].sequence });
        }
        await db.query('COMMIT');
        return send(200, { next: offset + items.length, inserted: result.rowCount });
      } catch (error) {
        await db.query('ROLLBACK');
        throw error;
      } finally {
        db.release();
      }
    } catch (error) {
      console.error('Backend request failed', error.code || error.name);
      if (!res.headersSent) send(500, { error: 'Backend request failed.' });
    }
  });
  if(shadow)api.once('close',()=>shadow.close());
  return api;
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const command = process.argv[2];
  if (command === 'migrate' || command === 'create-account' || command === 'create-user') {
    try {
      if (command === 'migrate') {
        await pool.query(readFileSync(join(__dirname, 'schema.sql'), 'utf8'));
      } else if (command === 'create-user') {
        const [username, accountId, deviceId, role] = process.argv.slice(3);
        const password = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
        const id = await createUser(pool, { username, password, accountId, deviceId, admin: role === 'admin' });
        console.log(JSON.stringify({ id }));
      } else {
        const id = randomUUID();
        const token = randomBytes(32).toString('hex');
        await pool.query('INSERT INTO monitor_accounts VALUES ($1, $2)', [id, hash(token)]);
        console.log(JSON.stringify({ id, token }));
      }
    } finally {
      await pool.end();
    }
    return;
  }
  await pool.query('SELECT id FROM monitor_accounts LIMIT 0');
  const decisionLog = createDecisionLog({
    publish(accountId, event) {
      if (!process.stdout.writableNeedDrain) {
        console.log(JSON.stringify({ type: 'v32.decision', account: hash(accountId).slice(0,16), ...event }));
      }
    },
  });
  createApi(pool, { decisionLog }).listen(Number(process.env.PORT || 4331), process.env.BIND_HOST || '127.0.0.1');
}

module.exports = { createApi };
if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
