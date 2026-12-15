# Deploy the PostgreSQL backend

Use Node.js 22. Extract the bundle and run the commands from its root. Configure
`DATABASE_URL` in the backend service environment. Use full TLS verification
with the DigitalOcean CA certificate available on the server. Set
`sslmode=verify-full` and `sslrootcert` to the certificate’s absolute path in
the connection URL. An env file can also be loaded with Node’s `--env-file`
option.

```sh
npm ci --omit=dev
node backend/server.js migrate
node backend/server.js
```

The API binds to `127.0.0.1:4331` by default. Put it behind an HTTPS reverse
proxy and run the process under your service manager. The optional
`BIND_HOST` and `PORT` environment variables set the listener. GET
`/healthz` reports process liveness. GET `/readyz` returns HTTP 200 when the API can query
PostgreSQL and HTTP 503 when it cannot. After deployment, verify account access
with an authenticated GET to `/v1/rounds?limit=1`.

The existing Mac and legacy data already have separate accounts in the
database. Reuse the private Mac import identity for the imported Mac profile.
For a new account, run `node backend/server.js create-account`. It prints the
new account token once. Store account tokens securely and use
`Authorization: Bearer <token>` for API requests.

Launch the Mac wrapper with these environment variables:

- `V32_BACKEND_URL` is the HTTPS API address. Local testing accepts HTTP on loopback.
- `V32_BACKEND_TOKEN` is the account token.
- `V32_BACKEND_DEVICE_ID` is the device UUID from the matching private import identity.
- `V32_BACKEND_ATTRIBUTION=1` activates backend-owned capture and settings for that profile.

Complete the local backlog import before activating backend attribution. The
first backend capture claims the device’s round stream. The API then rejects
legacy completed-round uploads and local imports for that device.

The backend capture path has been tested using a demo browser and DigitalOcean
PostgreSQL. The daily-use Mac profile still needs live acceptance testing.
## Automated play

Run `node backend/server.js migrate` before updating the service and desktop together.
The migration creates `monitor_play_claims`. The desktop needs a configured backend,
an active session started with Auto-click enabled and an acknowledged browser observation.
Without the backend, automated submission stays off.

The desktop sends `POST /v1/auto-click/decision` after the observation is accepted.
For example, the following request asks for a preview using persisted state.

```json
{
  "deviceId": "11111111-1111-4111-8111-111111111111",
  "sessionId": "22222222-2222-4222-8222-222222222222",
  "round": "TABLE123",
  "observedAt": 1800000000000
}
```

The IDs and timestamp must match the session and latest device observation. Saved
preferences select the strategy. Session limits are frozen at session start.
History mode evaluates the odds and statistical evidence for Back and Lay.
Prediction mode uses the same automatic pick as analytics. Fixed targets use Back.
Smart streak takes precedence when enabled and the backend checks the adjusted stake.
Decisions use up to 1,000 device rounds. Prices must be fresh, with more than five
seconds and at most 25 seconds on the clock. A skip includes `reason` and a reached
limit includes `stopReason`. Legacy requests without a session and observation
identity can preview a strategy with an unknown timer and cannot claim a round.

The desktop includes `execute: true` and its session consent and receipt journal.
Approval requires an atomic claim per account and round. The app checks `claimed`,
session, round, observation, expiry and the returned price bound before submitting.
A lost response consumes the claim. A claim records permission, never proof of
acceptance. The browser verifies the receipt, which the backend matches to a quoted
round on the next decision. An ambiguous result requires review in My Bet.

Run `npm test` from the project root. With PostgreSQL tools available,
`node --test tests/postgres-demo.js` also tests the API against a temporary
database on a private socket, including two competing claims.

# rajeev-backend

To open the Mac app from Finder, put the same connection values in
`~/Library/Application Support/V-32 Monitor/backend-client.json`:

```json
{
  "url": "https://monitor.example.com",
  "token": "<account token>",
  "deviceId": "<matching device UUID>",
  "attribution": true
}
```

Set file permissions to `0600` and relaunch the app after editing it. Environment
variables can override individual fields. Keep the PostgreSQL connection string
on the backend host.

## Ubuntu Droplet service

The bundle includes `backend/deploy/v32-backend.service` for systemd and
`backend/deploy/Caddyfile.example` for HTTPS. Extract the release into
`/opt/v32-monitor` and install dependencies there. The service expects Node 22
at `/usr/bin/node`, a dedicated `v32-monitor` system user and group, and a
root-owned `/etc/v32-monitor/backend.env` with permissions `0600`. Make the
cluster CA readable by the service and keep it outside home directories.

Run the migration using the protected service environment. Install the unit
as `/etc/systemd/system/v32-backend.service`, reload systemd, and start the
service. Check `http://127.0.0.1:4331/healthz` from the droplet. Add the Caddy
site block using your actual API hostname, integrating it with any existing
proxy configuration. Point that hostname’s DNS record at the droplet and
allow the proxy’s HTTP and HTTPS traffic. The Mac app uses the resulting
HTTPS base URL.

## Gecko.v2 Build downloads

The /admin sign-in page lists public installers from backend/dist/downloads. The server only streams the filenames listed in downloads.js. Keep credentials and private builds outside this directory. The Android build is debug-signed, Windows installers are unsigned and Mac archives are ad-hoc signed.

After all builds complete, run `node scripts/stage-downloads.js` from the monitor repository. Transfer the contents of backend/dist/downloads separately from Git to /opt/v32-monitor/backend/dist/downloads on the server. Upload under temporary filenames and rename after verification, or use rsync with its default temporary files. Verify with `shasum -a 256 -c SHA256SUMS.txt` in the destination. Restart the backend when deploying changed server code. Files appear on page refresh.
