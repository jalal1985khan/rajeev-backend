const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { hasBackendCapture } = require('./monitor-store');

const documents = ['settings.json', 'session.json', 'sessions.ndjson', 'practice.json',
  'odds.json', 'meta.json', 'bet-tracking.json', 'paper-decision.json'];

async function main(directory, identityFile) {
  if (!directory || !identityFile || !process.env.DATABASE_URL) {
    throw new Error('Usage: import-local.js <data-directory> <private-identity-file>');
  }
  const read = name => {
    try {
      const raw = readFileSync(join(directory, name), 'utf8');
      return name.endsWith('.ndjson')
        ? raw.split('\n').filter(line => line.trim()).map(line => JSON.parse(line))
        : JSON.parse(raw);
    } catch (error) {
      if (error.code !== 'ENOENT' || name === 'rounds.ndjson') throw error;
      return undefined;
    }
  };
  const rounds = read('rounds.ndjson');
  const saved = documents.map(name => [name, read(name)]).filter(([, value]) => value !== undefined);
  let identity;
  try { identity = JSON.parse(readFileSync(identityFile, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    identity = { accountId: randomUUID(), deviceId: randomUUID(), token: randomBytes(32).toString('hex') };
    writeFileSync(identityFile, JSON.stringify(identity), { mode: 0o600, flag: 'wx' });
  }
  const { accountId, deviceId, token } = identity;
  const db = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 8000 });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query('INSERT INTO monitor_accounts(id, token_hash) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING',
      [accountId, createHash('sha256').update(token).digest('hex')]);
    await db.query('SELECT id FROM monitor_accounts WHERE id=$1 FOR UPDATE', [accountId]);
    if (await hasBackendCapture(db, accountId, deviceId)) {
      throw new Error('Import is closed for a device using backend round attribution.');
    }
    const { rows: [report] } = await db.query(`
      WITH incoming AS (
        SELECT ordinal - 1 AS sequence, item
        FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS entries(item, ordinal)
      ), inserted AS (
        INSERT INTO monitor_rounds(account_id, device_id, sequence, payload)
        SELECT $1, $2, sequence, item FROM incoming
        ON CONFLICT DO NOTHING RETURNING sequence
      )
      SELECT (SELECT count(*) FROM inserted)::int AS inserted,
        count(*) FILTER (WHERE stored.payload IS DISTINCT FROM incoming.item AND inserted.sequence IS NULL)::int AS conflicts
      FROM incoming LEFT JOIN inserted USING (sequence)
      LEFT JOIN monitor_rounds stored ON stored.account_id=$1 AND stored.device_id=$2 AND stored.sequence=incoming.sequence
    `, [accountId, deviceId, JSON.stringify(rounds)]);
    if (report.conflicts) throw new Error('Existing database rounds conflict with the import.');
    for (const [name, value] of saved) {
      await db.query(`
        INSERT INTO monitor_import_documents(account_id, device_id, name, payload)
        VALUES ($1,$2,$3,$4::jsonb)
        ON CONFLICT (account_id, device_id, name) DO UPDATE SET payload=EXCLUDED.payload
      `, [accountId, deviceId, name, JSON.stringify(value)]);
    }
    await db.query('COMMIT');
    console.log(JSON.stringify({ source: directory, rounds: rounds.length, ...report, documents: saved.length }));
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    await db.end();
  }
}

main(...process.argv.slice(2)).catch(error => {
  console.error('Import failed:', error.code || error.message);
  process.exitCode = 1;
});
