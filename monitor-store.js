const { createMonitorStore } = require('../lib/store');
const captureCheckpoint = 'capture-state.json';

async function hasBackendCapture(db, accountId, deviceId) {
  const result = await db.query(
    'SELECT 1 FROM monitor_runtime_documents WHERE account_id=$1 AND device_id=$2 AND name=$3',
    [accountId, deviceId, captureCheckpoint]
  );
  return result.rowCount > 0;
}

async function withMonitorStore(pool, accountId, deviceId, run) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const account = await db.query('SELECT id FROM monitor_accounts WHERE id=$1 FOR UPDATE', [accountId]);
    if (!account.rowCount) throw new Error('Monitor account does not exist.');
    const params = [accountId, deviceId];
    const { rows: rounds } = await db.query(
      'SELECT sequence, payload FROM monitor_rounds WHERE account_id=$1 AND device_id=$2 ORDER BY sequence', params
    );
    const { rows: imported } = await db.query(
      'SELECT name, payload FROM monitor_import_documents WHERE account_id=$1 AND device_id=$2', params
    );
    const { rows: current } = await db.query(
      'SELECT name, payload FROM monitor_runtime_documents WHERE account_id=$1 AND device_id=$2', params
    );
    const docs = new Map([...imported, ...current].map(row => [row.name, row.payload]));
    const changed = new Map(), appended = [];
    const write = (name, value) => {
      const payload = structuredClone(value);
      docs.set(name, payload);
      changed.set(name, payload);
    };
    const store = createMonitorStore({
      readJson: (name, fallback) => docs.has(name) ? structuredClone(docs.get(name)) : fallback,
      writeJson: write,
      readLines: name => name === 'rounds.ndjson'
        ? [...rounds.map(row => row.payload), ...structuredClone(appended)]
        : structuredClone(docs.get(name) ?? []),
      appendLines(name, rows) {
        if (name === 'rounds.ndjson') appended.push(...structuredClone(rows));
        else write(name, [...(docs.get(name) ?? []), ...rows]);
      },
    });
    const result = await run(store, { db, readDocument: name => docs.get(name), writeDocument: write });
    if (appended.length) {
      const sequence = BigInt(rounds.at(-1)?.sequence ?? -1) + 1n;
      await db.query(
        `INSERT INTO monitor_rounds (account_id, device_id, sequence, payload)
         SELECT $1,$2,$3::bigint + ordinal - 1,item
         FROM jsonb_array_elements($4::jsonb) WITH ORDINALITY AS records(item, ordinal)`,
        [...params, sequence.toString(), JSON.stringify(appended)]
      );
    }
    for (const [name, value] of changed) {
      await db.query(
        `INSERT INTO monitor_runtime_documents (account_id, device_id, name, payload) VALUES ($1,$2,$3,$4::jsonb)
         ON CONFLICT (account_id, device_id, name) DO UPDATE SET payload=EXCLUDED.payload`,
        [...params, name, JSON.stringify(value)]
      );
    }
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

module.exports = { withMonitorStore, hasBackendCapture, captureCheckpoint };
