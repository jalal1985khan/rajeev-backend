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
`/healthz` reports process liveness. After deployment, verify database access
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
Live wager submission is outside the current backend implementation.
# rajeev-backend
