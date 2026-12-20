# Miller Family portal — home-only uploads

Cloudflare Pages serves the existing family portal. The former `/michael/` business page is retired: its static content is removed and directory-scoped middleware returns HTTP 410. The offline Little Glitch IT project was archived on the owner's Windows desktop before removal. Authenticated uploads are forwarded through a Cloudflare Tunnel to a loopback-only Node.js receiver on the home Windows computer. Uploaded file contents are NOT written to R2 or another cloud object store. Cloudflare processes the HTTPS request in transit; this is not end-to-end encryption that hides file contents from Cloudflare.

## Cloudflare Pages

- Production branch: `main`; framework: None; build command: blank; output directory: `docs`; root: repository root.
- Root `functions/` provides `/auth` and `/upload`.
- Set production `FAMILY_USER`, `FAMILY_PASS`, and a strong random `SESSION_SECRET`. Password and signing keys must be encrypted secrets, never committed.
- Set production `HOME_UPLOAD_URL` to the dedicated tunnel hostname with path `/v1/upload` and `HOME_UPLOAD_SECRET` to an independent, random 256-bit secret shared only with the home receiver.
- Do NOT give untrusted preview deployments production credentials, tunnel credentials, or the home upload secret.
- No `FAMILY_BUCKET` binding is needed. Existing cloud objects are not migrated or deleted by this change.

## Home receiver

`home/run.mjs <private-config.json>` runs using a supported Node.js LTS runtime and binds only `127.0.0.1`. The config contains `secret`, `storageRoot`, `storageId`, `dataRoot`, and `port` (8787). Keep it outside the repository with restricted Windows ACLs. The storage marker `.storage-id` under `storageRoot` must match the configured identity: an offline or reassigned drive must fail closed, never fall back to C:.

The tunnel routes only `/v1/upload` and `/v1/health` to the receiver. All other paths return 404. No incoming router/firewall ports are opened. Request signatures cover the file ID, timestamp, safe filename, size, and SHA256. The receiver checks authentication before writing, limits file size to 25 MiB, writes an exclusive temporary file, checks size/hash, flushes it, and publishes without overwriting another file. The website accepts only a matching HMAC-signed persistence receipt before reporting success. This is not an independent backup or a guarantee against later drive failure.

On Windows, run uploader and tunnel as separate startup tasks under LOCAL SERVICE, not Administrator. Grant that identity read/execute access to program/config files and modify access only to upload/log directories. Keep the tunnel credential in a protected token file, not command-line arguments. Disable automatic binary replacement; verify official release checksums before updating. Test tasks without restarting the desktop.

The home PC, tunnel tasks, and correct external drive must be online. Offline uploads fail rather than being retained in the cloud. If confirmation is lost, check the upload folder before retrying. Browsing/downloads and multi-user accounts are not implemented. Uploaded files are untrusted data; do not execute them automatically. Keep Windows Defender enabled.

## Authentication

Signed seven-day sessions use Secure, HttpOnly, SameSite=Strict cookies; POSTs require same-origin requests and responses are non-cacheable. Rotating SESSION_SECRET revokes current sessions. Signing out clears only that browser's cookie. Use a strong generated password and Cloudflare rate limiting for `/auth` before expanding access.

## Security appendix: durable login protection and minimal audit

Before deploying this auth handler, initialize D1 with `migrations/0001_security.sql` and bind that database as `SECURITY_DB`. Apex, www, and every trusted deployment alias must use the **same database**, not separate per-host databases. Untrusted previews must not receive production bindings or secrets. The schema is outside the public `docs/` directory; there is no HTTP audit-query endpoint.

- `login_limits`: primary key `client_ip`, bounded JSON array `attempts` (at most 10 UTC epoch seconds), `attempt_count` (1–11), `blocked_until`, and indexed `updated_at`. A parameterized atomic UPSERT/RETURNING admits at most 10 login attempts per rolling 900 seconds per authoritative IP, including successful attempts. Denials do not extend the window. The first denial writes the bounded sentinel; subsequent denials perform no limiter/audit writes until capacity returns, apart from periodic maintenance. HTTP 429 includes integer `Retry-After` and no cookie.
- Only Cloudflare's `CF-Connecting-IP` is used. Bounded IPv4/IPv6 validation and IPv6 canonicalization prevent malformed or textual-alias keys. Forwarding headers, usernames, hostname, and query strings never form the key. Missing trusted IP, missing binding, or storage errors fail closed with HTTP 503. There is no disable flag. The deployment must preserve Cloudflare's authoritative header; do not place an untrusted direct origin or header-rewriting Worker in front of this handler.
- `audit_events`: random UUID `event_id` for login events (logout uses the nonsecret `logout:<canonical-IP>:<15-minute-bucket>` deduplication key), UTC epoch-second `occurred_at`, fixed `event_type` (`login_success`, `login_failure`, `login_invalid`, `login_rate_limited`, `logout`), bounded `client_ip`, optional two-letter `country`, and `http_status`. No usernames, passwords, form data, cookies, tokens, user agents, query strings, filenames, or contents are recorded. Successful-login audit insertion is awaited before cookie issuance; an audit failure returns 503 without a cookie. Only the first rate-limit transition is audited per blocked interval. Logout runs before the login limiter and always clears the cookie even if audit storage is unavailable. Anonymous or invalid-session logouts are not audited; authenticated logouts use `INSERT OR IGNORE` to store at most one row per canonical trusted client IP per fixed 900-second UTC bucket, independently of login capacity.
- `recent_audit_events` is the administrator-only SQL view for the last 30 days. Query that view, not the backing table, for logical retention. `security_maintenance` stores a singleton cleanup lease. Login traffic triggers cleanup at most once per minute, deleting at most 100 expired audit rows (older than 30 days) and 100 expired counter rows (older than one day) per call using timestamp indexes. Idle or high-volume databases can retain an expired physical backlog. `maintenance/security-retention.js` supplies a separately deployed daily Cron Worker (same `SECURITY_DB`, no public route, workers.dev and preview URLs disabled); each run deletes at most 10,000 expired rows per table in indexed batches. Its schedule and database binding must be read back after deployment. Logical 30-day visibility is enforced even if bounded physical cleanup has backlog; this is not an immediate-erasure guarantee for provider backups. The repository alone does not install cloud resources. A maintenance failure fails login closed; logout remains available.

Limits: shared NAT users share the allowance; distributed IPs can bypass a per-IP limit. D1 availability is required for login, not existing-session verification. Counter updates and audit inserts are separate durable operations: an outage between them can consume an attempt or lose a rate-limit transition event, but cannot authorize a successful login without its awaited audit insert. This is not a tamper-evident audit service. MFA remains deferred. Password verification, session signing/verification, and upload handling are unchanged.

Tests use Node's real `node:sqlite` adapter (including independent worker-thread connections to one SQLite file), not SQL-text mocks. Run `npm test` on a Node version supporting `node:sqlite`.

## Checks

Run `npm test`. Tests include real loopback/filesystem receiver integration plus Pages signing, cloud-write prohibition, request size limits, receipt validation, UI confirmation, and retirement of the business route. For the retirement release, verify live GET/HEAD responses for `/michael`, `/michael/`, `/michael/index.html` and a descendant path, along with the unaffected portal and authenticated file access. Releases changing uploads also require a real authenticated website upload and a SHA256 readback from the Windows destination, plus a home-offline failure check.
