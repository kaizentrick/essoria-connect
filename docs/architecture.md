# Architecture

```mermaid
flowchart LR
  A[Agent using HTTP] --> H[Authenticated MCP endpoint]
  B[Agent using stdio] --> P[Local stdio bridge]
  P --> H
  Q[Account and QR page] --> T[Permission checked tools]
  H --> T
  T --> S[Persistent session manager]
  S --> W[Baileys WhatsApp Web sockets]
  S --> D[(Local SQLite)]
  O[OAuth consent and grants] --> H
```

`src/driver.ts` is the only transport adapter. Tests inject a simulated adapter;
production uses the pinned Baileys package. `src/sessions.ts` owns one runtime
per account, coalesces simultaneous starts, serializes provider events and sends,
persists credentials and Signal keys, and handles QR expiry and reconnects.

`src/store.ts` uses Node's SQLite module with WAL, account-scoped indexes and
AES-256-GCM encrypted records bound to their record identity. Signal key writes
commit before the adapter promise resolves. It does not use the example
multi-file auth store. The database writer lease expires after 20 seconds and is
renewed every 5 seconds; session key writes and sends check ownership. A process
that loses the lease closes its service. Stdio clients never own this lease or
open a second WhatsApp socket.

An account is bound to its first phone identity. If a later pairing reports a
different phone, the service stops that session, invalidates account credentials
and rejects its incoming history. The operator must create another account.
Logout removes cryptographic session state while preserving local history. It
also invalidates previously issued account keys and dependent OAuth grants.

`src/access.ts` verifies owner/account keys. Account keys are stored by hash in
encrypted records with permissions, expiry and credential epoch. `src/mcp.ts`
checks permissions and account scope regardless of which transport invokes it.
Responses never include raw auth credentials. Provider text and group metadata
are returned as untrusted data.

`src/oauth.mjs` implements authorization-code grants on the MCP SDK auth router:
PKCE S256, exact registered redirect matching, resource binding, CSRF validation,
consent, one-use codes, refresh rotation and grant revocation. OAuth records are
encrypted with a key derived from the master key and authenticated to the record
identity. Native account-key revocation is rechecked for OAuth requests. The
owner access key is checked by digest in existing owner grants after rotation.

`src/service.ts` serves stateless Streamable HTTP MCP requests, the dashboard at
`/dashboard` and OAuth metadata. Stateless HTTP requests still share the
persistent session manager. `src/cli.ts stdio` is a protocol bridge to that
service. Standard MCP clients do not need an OpenAI, Anthropic, Google or other
model API key here.

The dashboard exchanges the direct operator key for an in-memory server session.
Reloads require both a strict HttpOnly cookie scoped to `/api/operator` and a
random tab value in session storage. Only this value and the section name are
kept across reloads, with history state as a fallback if storage is unavailable.
The session only covers the directory, support and the five instance operations
used by the dashboard. MCP and the general tools API still require their own
bearer authorization. Account keys and OAuth grants stay in page memory and
cannot create operator sessions.
The dashboard checks response generation and expiry before displaying a QR.

History synchronization is incremental and bounded by the linked-device
protocol. `available` means local messages exist but the legacy percentage has
no verified batch. `syncProgress` refers to a saved batch, and
`latest_batch_received` only confirms that batch reached 100%. Older chunks
and manual requests still contribute messages without resetting the checkpoint.
The checkpoint is scoped to a pairing and committed after messages and receipts.

QR history reads group a phone address and a LID only within the account. For
historical sent echoes without an alias, the temporary view requires reciprocal
device mappings and a shared outgoing provider ID with matching text. The view
retains the highest receipt and unread count and leaves the original encrypted
rows in place. It is rebuilt on open. Group membership and recipient checks
query the connected account.

Primary transport references: [QR pairing](https://baileys.wiki/authentication/qr-code),
[session persistence](https://baileys.wiki/authentication/session-management),
[JID identity](https://baileys.wiki/concepts/jids) and
[history synchronization](https://baileys.wiki/advanced/history-sync).
