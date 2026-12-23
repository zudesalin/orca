# Cross-computer sync

Bidirectional, whole-profile sync between paired Orca computers. Each computer keeps its own
complete copy of the synced data. A change made on either computer is sent to the other and merged
there; there is no primary computer and nothing is overwritten wholesale.

## How it works

### Identity and state

- Each computer generates a random **device id** (UUID) on first use and stores it in its profile's
  `computer-sync/state.json` (atomic temp-file + rename, at most one state per Orca profile).
  The device id is a sync identity; it is not a pairing secret or credential.
- `state.json` keeps:
  - every known record: key, kind, hybrid logical clock version `(t, c, d)`, content hash,
    tombstone flag, payload for values received from other computers, a local `changeSeq`
    watermark, the authoring device, and local bookkeeping (`localPresent`, `pendingApply`,
    `unmapped`);
  - one cursor per paired environment: `remoteCursor` (the peer's change watermark this computer
    has merged), `sentThroughSeq` (this computer's watermark the peer has acknowledged),
    `syncedOnce`, last exchange/success times, last error and counters;
  - a bounded recent activity log (last 30 lines) shown in Settings.

### Change detection

Each sync round takes a **snapshot** of the local persisted data through adapters (below) and
compares each value's canonical-JSON hash with the hash stored in `state.json`.

- A new key, a changed hash, or content reappearing after a local delete becomes a new local
  version with a fresh clock and `changeSeq`.
- A value whose hash matches an already-known remote version is only marked present; it does not
  create a change, so applying a remote record never echoes it back.
- A key present locally before and missing now becomes a local tombstone.
- A remote record that cannot be applied locally yet (`unmapped`, e.g. a workspace whose local
  checkout does not exist, or bot home files before the bot exists) is never turned into a local
  delete.

Rounds run every **8 s** (poll), after **1.2 s** of debounce following a store write
(`onStateWritten`), and immediately when a paired environment becomes ready or verified
(`onEnvironmentReady` / `onEnvironmentVerified`). The **Sync now** button runs a round at once and
ignores peer backoff.

### Transport and pairing

Sync reuses the existing paired-computer RPC channel (the same pairing store, authentication and
transport as orchestration federation). No new listening port or pairing credential is introduced.

- Wire method: `orchestration.computerSyncExchange`. It is `localOnly`, `not-shared`, requires a
  paired runtime caller (`requireRuntimePairing`), and refuses when the receiving computer has the
  setting off (`computer_sync_disabled`).
- A paired client **pulls**: it sends its own records since the peer's cursor and merges the
  records in the answer. Its request carries `since = remoteCursor`, `full = !syncedOnce`, and up to
  500 records.
- The server merges the request, applies pending writes, and answers with its own records whose
  `changeSeq` is above the client's `since`, excluding records the client itself authored and
  records the client just sent. The answer carries a new cursor.
- One request/response therefore moves changes in **both** directions. When only the client has the
  other computer paired (the common case: computer B dials computer A's server), B's poll loop
  pushes B's changes in the request and pulls A's changes in the response. The server's own loop
  still reconciles local data and applies pending writes even without a paired server of its own.
- Payloads over 512 KiB are skipped locally and rejected if they arrive; histories larger than 500
  records page through the cursor over consecutive exchanges.

### Merge, conflicts and ordering

- Every version is a hybrid logical clock `(t, c, d)`: wall-clock milliseconds, a counter for
  same-millisecond versions, and the authoring device id. Clocks advance past every received
  version, so a local edit after receiving a remote one is always newer.
- Conflict resolution is **record-level last-writer-wins by HLC**. Newer clock wins. If clocks are
  equal and content hashes differ, the lexicographically higher hash wins, so both computers pick
  the same winner deterministically.
- Bot items are finer than record LWW: item state follows the winning version, while **events and
  links are unioned** by content fingerprint (kind + actor + data + timestamp). Imported events get
  new local row ids, `mail = NULL` and `action = 0` so they never send a duplicate notification,
  and `question_event` / `wait_event` / `reassign_event` / `last_event_id` are remapped to local
  ids. A colliding integer item number is moved to `max(number) + 1`.

### Deletion propagation

- Local deletes create tombstones (`deleted: true`, no payload). They travel to the other computer
  and are kept for 30 days after every paired computer has acknowledged them, then pruned.
- Recreating a deleted key with a newer version revives it.
- Non-destructive deletes: a tombstone for a **project**, **workspace/worktree metadata** or
  **setting** is acknowledged but skipped locally. Another computer deleting a project or setting
  must not remove local rows, folders or preferences.
- A **bot** tombstone removes the bot record on the other computer; its home folder on disk is left
  in place so nothing user-authored is destroyed implicitly. **Bot home** file tombstones remove
  that Markdown file. **Item** tombstones delete the item row, its events and its links.

### Loop prevention

- Responses exclude records whose authoring device is the requester (`originDeviceId` /
  `version.d`), and records sent in the same request are never echoed back.
- Merging an identical version + hash is a no-op that does not bump `changeSeq` or the clock.
- Exchanges from the same device id are rejected (`computer_sync_loop`).
- At-least-once delivery may repeat a record once while a cursor catches up; duplicates are no-ops
  and never produce a new version. Tests cover quiet rounds in both directions.

### Reconnect and errors

- A failed exchange keeps `sentThroughSeq` and `remoteCursor` unchanged, so the next attempt
  resends the same records. Consecutive failures back off 1 s, 2 s, 4 s … up to 30 s; a ready,
  verified or manually requested sync retries immediately.
- Removing the pairing stops the loop for that environment. State survives restarts; cursors resume
  where they stopped.
- Per-peer errors and the recent log are visible in Settings and in `computerSync.status`.

## Scope: what syncs and what does not

What leaves a computer is defined by allowlists in `src/shared/computer-sync/computer-sync-scope.ts`
and by the adapters in `src/main/computer-sync/`:

| Domain                                                    | Synced                                                                                                                                                                                                                                                                                                                                                          | Not synced (why)                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Bots** (`bot:<id>`)                                     | Name, agent, avatar, avatar color/outfit/revision metadata, paused state, notifications, members, connector metadata (Slack/Linear/GitHub/Discord/Telegram/Lark link ids that hold no secrets), launch options, permission mode, project id, skill projects, sidebar order, look-around/tidy-up/item preferences, timestamps, other portable bot configuration. | `hostId`, `folder`, `folderWorkspaceId` (local home mapping), `chatSessionId`, `chatStartedAt` (local session pointer), `handedPairedWorkspaces`, `googleAccounts`, `itemsSeen`/`itemsCleared` (per-device read marks), `shares`/`acceptedOffers`/`offerAnswers`/`remoteOfferKickoff` (server-issued grants). URL userinfo and secret-looking query parameters are stripped from all synced strings.               |
| **Bot home** (`bot-home:<botId>:<path>`)                  | `SOUL.md`, `MEMORY.md`, `memory/**/*.md` (depth ≤ 4, ≤ 256 KiB, regular UTF-8 text files).                                                                                                                                                                                                                                                                      | Generated `AGENTS.md`, `CLAUDE.md`, `bot.json`; other folders/files; binaries; symlinks; files over 256 KiB. Path traversal and generated paths are refused on apply.                                                                                                                                                                                                                                              |
| **Projects** (`project:<id>`)                             | Display name, badge color, repo icon, short code.                                                                                                                                                                                                                                                                                                               | Local paths, host setups, remotes/credentials, member repo ids, secret/MCP config, runtime preferences. A project the receiving computer has not set up is `unmapped` and retried; its tombstone is skipped.                                                                                                                                                                                                       |
| **Workspace/worktree metadata** (`worktree:<instanceId>`) | Display name, pinned-name flag, comment, linked issue/PR/Linear issue, suppressed PR, pin, sort order, manual order, board status — keyed by the immutable `instanceId`, never by absolute path.                                                                                                                                                                | Paths, archive/checkout state (`isArchived`, `archivedCheckout`), unread flags, activity timestamps, provenance, diff comments, sparse/base refs. A workspace without a local checkout with that `instanceId` is `unmapped`; its tombstone is skipped.                                                                                                                                                             |
| **Settings** (`setting:<key>`)                            | An allowlist of appearance, editor, diff, terminal, native-chat, confirmation, source-control view and workspace-visibility preferences (~90 keys).                                                                                                                                                                                                             | Credentials, OAuth/cookies, accounts, proxies, local paths/directories, shells, environment variables, machine name, mobile pairing/emulator, pairing state, updates, telemetry, providers, plugins, runtime/session state and `crossComputerSyncEnabled` itself. A second-line denylist regex refuses any allowlisted key that names those concepts. Setting tombstones are skipped so a default is never forced. |
| **Bot items** (`item:<uid>`)                              | Item rows (owner, chat id, source, title, description, done-means, status, close note, snooze, assignee, accounts, timestamps), the full item event log (comments, status changes, links, waits, reassignment) and links.                                                                                                                                       | Binary attachments referenced by comment events (only their descriptors inside event data travel); local chat runtime files. Imported events never send mail again. Without `bot-items.sqlite` the adapter reports `unmapped` and retries.                                                                                                                                                                         |
| **Completed bot chats** (`session:<sessionId>:part:<n>`)  | A read-only archive snapshot of each completed bot chat (session record lease `released`, bot home folder workspace, visible journal items): title, bot id/name, agent/provider, timestamps, item count, and the visible transcript items (messages, reasoning, tool-call inputs/status, status notes, diffs, bot-item notes).                                  | Look around and Tidy-up background runs; active/running/uncertain sessions; the live agent-session journal as a whole; local paths, account homes, provider handle chains, leases, process identity, output blobs and binary attachments; individual item bodies over ~140 KB are truncated to a 4,000-character preview; chats needing more than 200 parts are skipped (previous snapshot kept).                  |

#### Completed bot chat archives

- A bot chat is a session whose record workspace is one of this computer's bot home folder
  workspaces (`folder:<bot.folderWorkspaceId>`). The owner's current `chatSessionId` pointer,
  provider continuation handles and live provider transcripts are not copied; the archive is the
  **completed rendered transcript** already saved in the local journal.
- **Completion and origin policy**: only a record whose lease `claimStatus` is `released` is
  snapshotted. Look around and Tidy-up background runs (recorded in `bot-look-around.json`) are
  maintenance work, never chats, and are excluded from archives. The record, chat head and visible
  journal rows are read in one read-only SQLite transaction, so a session that starts while it is
  being read cannot produce a torn snapshot. A session that becomes active keeps its last completed
  archive frozen and is not updated until it is released again.
- **Format and size**: the canonical transcript JSON is hashed into a `snapshotHash` and stored as
  self-contained parts (`session:<sessionId>:part:<index>`), each a normal sync record below the
  512 KiB record cap (packing budget 240 KB, max 200 parts, far under the cap per part). Every part
  repeats the metadata and snapshot hash; every part is independently mergeable/tombstoned by the
  existing HLC record rules. A receiver/viewer only shows a chat when all `0..totalParts-1` parts
  with the same `snapshotHash` are present; while a new snapshot is arriving, the old complete
  snapshot remains viewable where still present. Parts are written atomically (temp file + rename).
- **Delete and conflicts**: deleting the source session record (e.g. deleting the chat) removes
  the archive parts locally, which become tombstones and delete the archive on the other computer.
  Deleting a bot keeps already-archived chat copies as history until their source sessions go.
  Concurrent updates to the same part resolve by HLC LWW record rules; a newer snapshot has a new
  `snapshotHash`, and old parts beyond the new part count are tombstoned.
- **Viewing**: Settings → General → Cross-computer sync lists **Synced bot chats** (local and
  received complete archives) with title, bot, agent, message count, source computer and update
  time. Expanding a row loads the transcript read-only in place (`computerSync.sessions` /
  `computerSync.session`). It is a historical snapshot: it does not resume the remote provider
  session, and sending new messages in the original native chat stays on the computer where that
  live session exists.
- **Allowed size**: at most 200 parts per snapshot (about 45 MB of transcript text at the 240 KB
  part budget). Normal bot chats in this profile are a few parts. Stores are under
  `<profileDir>/computer-sync/sessions/<sessionId>/part-<n>.json`; native scan signatures are
  cached in `.native-source.json` in that folder.

**Explicitly out of scope for this MVP**

- **Live chat runtime and provider continuation**: the agent-session journal database is not
  copied wholesale. Completed bot chats travel as the read-only transcript archives above; live
  sessions, leases, provider handle chains, agent CLI transcript files, running processes and
  in-flight generation state stay local. Bot `chatSessionId` remains a local pointer; each
  computer's current Home Chat is its own and remote completed chats are viewed in the synced chat
  list.
- **Automations and waits**: schedules, run history and item-wait records are tied to the host
  scheduler, local worktree paths and local dispatch ids. Syncing them could run a job twice and
  point waits at nonexistent local records; they stay local. The item event text mentioning an
  automation still travels with the item event.
- **Credentials, drivers, model caches, logs, lock files**: never read or sent. This includes bot
  tool secrets, connector tokens, Google accounts, OAuth files, cookies, proxy URLs with passwords,
  SQLite WAL/SHM files, `*.lock`/`*.tmp` files and app logs.
- **Large or binary files**: wallet/attachments, bot home binaries, tool output blobs and binary
  transcripts; sync records are capped at 512 KiB, chat archive parts at 240 KB, and session
  snapshots at 200 parts.
- **Machine-local runtime state**: running terminals, PTY bindings, process state, window/layout
  state, terminal scrollback, paired environment tables, update/plugin state.

## Security

- Only a paired Orca runtime can call `orchestration.computerSyncExchange`; phones, browsers,
  plugins and unpaired callers are refused by `requireRuntimePairing`.
- Transport authentication and encryption are those of the existing paired-computer channel; sync
  adds no plaintext network listener.
- Payloads are built from allowlists and sanitized (URL credentials and secret query parameters
  stripped from bot/project strings) before hashing and sending.
- A computer with the switch off refuses both incoming exchanges and its own loop; both computers
  must turn **Cross-computer sync** on.
- `state.json` holds synced values only, not local-only fields, credentials or pairing secrets.
  Imported item events never trigger outgoing mail. Chat archives contain only visible transcript
  content, title and bot/agent metadata; they never include local account paths, provider handles,
  process identity, credentials or raw binary output blobs.
- Synced chat archives are read-only data. Applying a part writes only under
  `<profileDir>/computer-sync/sessions/<sessionId>/part-<index>.json` with an atomic rename and
  never opens or mutates the local agent-session journal database, so local live sessions cannot be
  corrupted by an incoming remote chat snapshot.

## Settings UI and RPC

Settings → General → **Cross-computer sync** contains:

- an on/off switch (off by default, stored as `crossComputerSyncEnabled`);
- this computer's device name/id, last sync time, last inbound exchange time and peer name;
- record count, pending writes and unmapped records (`waiting for local data`);
- **Sync now** button;
- per-peer status with last error, and a collapsible recent activity log;
- **Synced bot chats** list with expandable read-only transcripts of completed bot chats from this
  computer and from the other computer.

Renderer calls use four local runtime RPC methods: `computerSync.status` (`workspace`),
`computerSync.syncNow` (`settings-write`), `computerSync.sessions` (`workspace`) and
`computerSync.session` (`workspace`, `{ sessionId }`). The synced settings allowlist deliberately
excludes the switch itself. Native per-session scan signatures are cached in
`computer-sync/sessions/.native-source.json`. Completed bot chat archives themselves are written
to `computer-sync/sessions/<sessionId>/part-<n>.json`.

## Risks and rollback

- **Switch off**: Settings → General → Cross-computer sync off (or set
  `crossComputerSyncEnabled: false`). The loop stops, pending timers are cleared and incoming
  exchanges are refused with `computer_sync_disabled`. Already-synced data remains.
- **State reset**: stop Orca, move/delete `<profileDir>/computer-sync/state.json`, start Orca and
  enable sync. A new device id is generated and both sides reconcile from their current data
  (existing identical values match by hash and are not re-sent; differing values merge by HLC).
  Keep a backup of the file if you want to restore old cursors.
- **Data rollback**: synced changes land through the same stores as user edits. Orca's profile
  backups (`orca-data.json.bak.*` / profile state database backups) remain the recovery path; take
  a backup of the profile directory before enabling on a large profile. Because conflicts are
  last-writer-wins per record, an old computer that edits the same bot/setting/item later can
  overwrite a newer value by clock.
- **Delayed propagation**: offline computers catch up on the next successful exchange while their
  tombstones are within the 30-day window; deletes older than the window may not propagate to a
  computer that never acknowledged them (tombstones are only pruned after acknowledgement).
- **Non-migratable data**: projects/workspaces not present on the receiving computer stay
  `unmapped` and are counted in Settings; no fake projects or worktrees are created.
- **Chat archive growth**: synced chat parts are stored in the sync state and as archive files.
  Large bot chats make `state.json` and the profile's `computer-sync/sessions/` folder grow; chat
  archives are bounded per snapshot (200 parts) and can be reset together with sync state.
- **Chat archive staleness**: archives are snapshots of completed sessions; an active session's
  newest in-flight messages are not visible remotely until the session returns to `released`.
  Archive viewer items are render-only and items over ~140 KB are truncated previews.
- **Do not** rely on this MVP for secrets, live provider resumption, automations or binary file
  snapshots.

## Enable and verify on two computers

Both computers need an Orca build containing this change and must be paired already (local
`environment list` / pairing flow on the client computer; `zzz` is paired as a client to the local
server in the current setup).

1. On the local computer (the paired server, e.g. `zzz`'s home server) and on `zzz`:
   - Open **Settings → General → Cross-computer sync** and turn the switch **on**.
   - Wait for the first round (or press **Sync now**).
2. Expected local status (server side, which may have no paired server of its own):
   - device name/id shown; records count > 0 after the first round;
   - **Last received from a computer** shows `zzz · <time>`;
   - recent activity includes `Served <zzz>: sent …, received …, accepted …`.
3. Expected `zzz` status (paired client):
   - **Last sync** shows a time and the peer row shows **Computer** / `Synced <time>`;
   - records count > 0; recent activity includes `Synced with …`.
4. Verify propagation both ways:
   - Rename a bot or change its avatar/color on one computer → within a few seconds (or after
     **Sync now**) it appears on the other.
   - Edit `SOUL.md` / `MEMORY.md` in a bot home on one computer → appears in that bot's home on the
     other.
   - Change an allowlisted setting (e.g. `theme` or `terminalFontSize`) → appears on the other.
   - Add/edit a bot item or comment → appears with its events on the other; it does not send a
     second notification.
   - Rename/pin a workspace that exists on both computers (same `instanceId`) → label/pin/comment
     sync while each keeps its own path.
   - Delete a bot or item on one computer → disappears on the other; deleting a project, setting
     or workspace keeps the local record.
   - Open **Synced bot chats** in the section: completed bot chats from both computers are listed;
     expand a remote chat to read its transcript (messages, reasoning, tool calls). Active chats
     appear only after the source chat finishes/returns to rest; modifying a completed chat and
     finishing it again updates the snapshot on the other computer after the next sync; deleting
     the source chat removes its archive on the other computer. The viewer is read-only and does
     not change the native chats or start agents.
5. Inspect state and logs if needed:
   - Windows: `<userData>\profiles\<profileId>\computer-sync\state.json`
     (typically `%APPDATA%\orca\profiles\local-default\computer-sync\state.json`);
     macOS/Linux: the equivalent profile directory.
   - `peers[<environmentId>]` shows `lastSuccessAt`, `lastError`, `remoteCursor`, `sentThroughSeq`;
     `log` holds the recent activity also shown in Settings.
   - A disabled receiver returns `Cross-computer sync is turned off on this computer.`
     (`computer_sync_disabled`) and the sender's peer row shows that error.
6. Turn the switch off on either computer: exchanges stop/refuse; the other side's peer row records
   the error and retries with backoff.

If two computers are paired to each other as servers, both loops run and the same checks apply in
both directions.

## Tests and checks

Unit tests cover the single-machine-testable parts:

```sh
ORCA_BACKGROUND_LAUNCH=1 pnpm test \
  src/shared/computer-sync/computer-sync-scope.test.ts \
  src/main/computer-sync --maxWorkers=2
```

- `computer-sync-scope.test.ts`: credential stripping, project/bot sanitization, settings
  allowlist/denylist, bot-home path rules.
- `sync-engine.test.ts`: initial full sync, incremental two-way edits, HLC conflict + equal-clock
  tie-break, deletion tombstones and recreation, loop prevention / quiet rounds, invalid record
  rejection, cursor paging, unmapped retry.
- `sync-adapters.test.ts`: bot copy with local home re-creation and folder collision, bot-home
  allow/deny and traversal, settings/project/worktree adapters, non-destructive tombstones.
- `bot-items-sync-adapter.test.ts`: real SQLite round trip (events, links, question remap, no mail
  flags), event union, number collision remap, tombstone delete, missing database.
- `computer-sync-service.test.ts`: two services connected by a fake paired transport, bidirectional
  apply, status/log, setting/bot edit propagation, delete propagation, switch-off refusal.
- `session-sync-adapter.test.ts`: real journal SQLite round trip for a completed bot chat with large
  multi-part transcripts, active-session exclusion and frozen snapshot, update snapshot, source
  deletion, oversized item truncation, corrupt archive tolerance, incomplete archive hidden.
- `computer-sync-session-service.test.ts`: two services connected by a fake paired transport move
  completed bot chats both ways, apply a later snapshot update and propagate chat deletion.

Typecheck and lint:

```sh
pnpm tc:node
pnpm tc:web
pnpm tc:cli
oxlint --config .oxlintrc.json <changed files>
oxfmt --check <changed files>
```

The two-computer run against `zzz` is manual: it requires both machines to run the same build and
be paired, which single-machine tests simulate with an in-process paired transport.
