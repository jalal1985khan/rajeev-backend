const { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const derive = promisify(scrypt);
const hash = value => createHash('sha256').update(value).digest('hex');

async function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  return salt + ':' + (await derive(password, salt, 64)).toString('hex');
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > 8192) throw new Error('Body too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks));
}

const validUsername = name => typeof name === 'string' && /^[a-z0-9._-]{3,64}$/.test(name);
const validPassword = password => typeof password === 'string' && password.length >= 12 && password.length <= 128;

async function createUser(db, { username, password, accountId, deviceId, admin = false }) {
  if (!validUsername(username) || !validPassword(password)) throw new Error('Use a lowercase username and a password of 12–128 characters.');
  const id = randomUUID();
  await db.query(
    'INSERT INTO monitor_users (id, account_id, device_id, username, password_hash, admin) VALUES ($1,$2,$3,$4,$5,$6)',
    [id, accountId, deviceId, username, await passwordHash(password), admin]
  );
  return id;
}

function createAuth(pool) {
  let activeChecks = 0;
  const attempts = new Map();

  async function principal(token) {
    if (!token) return null;
    const { rows } = await pool.query(
      `SELECT u.id, u.account_id, u.admin FROM monitor_login_sessions s
       JOIN monitor_users u ON u.id=s.user_id
       WHERE s.token_hash=$1 AND s.expires_at>now() AND u.enabled`, [hash(token)]
    );
    return rows[0] || null;
  }

  async function handle(req, path, token, send) {
    if (path === '/v1/auth/login' && req.method === 'POST') {
      const now = Date.now();
      const address = req.socket.remoteAddress;
      let body;
      try { body = await readBody(req); } catch { return send(400, { error: 'Invalid sign-in request.' }); }
      if (!validUsername(body?.username) || !validPassword(body?.password)) return send(401, { error: 'Invalid username or password.' });
      const key = address + ':' + body.username;
      for (const [k, entry] of attempts) if (entry.until <= now) attempts.delete(k);
      const entry = attempts.get(key) || { count: 0, until: now + 60000 };
      if (entry.count >= 8 || activeChecks >= 4 || attempts.size >= 4096) return send(429, { error: 'Try again shortly.' });
      entry.count++;
      attempts.set(key, entry);
      activeChecks++;
      try {
        const { rows: [user] } = await pool.query(
          'SELECT id, account_id, device_id, admin, enabled, password_hash FROM monitor_users WHERE username=$1', [body.username]
        );
        const expected = user?.password_hash || '0'.repeat(32) + ':' + '0'.repeat(128);
        const actual = await passwordHash(body.password, expected.split(':')[0]);
        if (!timingSafeEqual(Buffer.from(expected), Buffer.from(actual)) || !user?.enabled) {
          return send(401, { error: 'Invalid username or password.' });
        }
        const session = randomBytes(32).toString('hex');
        await pool.query(`INSERT INTO monitor_login_sessions VALUES ($1,$2,now()+interval '12 hours')`, [hash(session), user.id]);
        attempts.delete(key);
        return send(200, { token: session, accountId: user.account_id, deviceId: user.device_id, admin: user.admin });
      } finally { activeChecks--; }
    }
    const user = await principal(token);
    if (path === '/v1/auth/logout' && req.method === 'POST') {
      if (!user) return send(401, { error: 'Sign in first.' });
      await pool.query('DELETE FROM monitor_login_sessions WHERE token_hash=$1', [hash(token)]);
      return send(200, { ok: true });
    }
    if (!user?.admin) return send(403, { error: 'Admin sign-in required.' });
    if (path === '/v1/admin/users' && req.method === 'GET') {
      const { rows } = await pool.query('SELECT id, username, enabled, admin FROM monitor_users ORDER BY username');
      return send(200, { users: rows });
    }
    let body;
    try { body = await readBody(req); } catch { return send(400, { error: 'Invalid request.' }); }
    if (path === '/v1/admin/users' && req.method === 'POST') {
      if (!validUsername(body?.username) || !validPassword(body?.password)) {
        return send(400, { error: 'Use a lowercase username and a password of 12–128 characters.' });
      }
      const db = await pool.connect();
      try {
        await db.query('BEGIN');
        const accountId = randomUUID();
        await db.query('INSERT INTO monitor_accounts VALUES ($1,$2)', [accountId, hash(randomBytes(32))]);
        const id = await createUser(db, { ...body, accountId, deviceId: randomUUID(), admin: false });
        await db.query('COMMIT');
        return send(201, { id });
      } catch (error) {
        await db.query('ROLLBACK');
        if (error.code === '23505') return send(409, { error: 'Username already exists.' });
        throw error;
      } finally { db.release(); }
    }
    if (path === '/v1/admin/users/status' && req.method === 'POST') {
      if (typeof body?.id !== 'string' || !/^[0-9a-f-]{36}$/.test(body.id) || typeof body.enabled !== 'boolean' || body.id === user.id) {
        return send(400, { error: 'Choose another user and an enabled status.' });
      }
      const result = await pool.query(
        `WITH changed AS (
           UPDATE monitor_users SET enabled=$2 WHERE id=$1 AND NOT admin RETURNING id
         ), revoked AS (
           DELETE FROM monitor_login_sessions WHERE user_id IN (SELECT id FROM changed) AND NOT $2
         ) SELECT id FROM changed`, [body.id, body.enabled]
      );
      return result.rowCount ? send(200, { ok: true }) : send(404, { error: 'User not found.' });
    }
    return send(404, { error: 'Not found.' });
  }
  return { handle, principal };
}

module.exports = { createAuth, createUser };
