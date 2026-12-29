# API and WebSocket protocol

All responses are JSON except application pages. Candidate routes use the `assessment.sid` session cookie and proctor routes (`/proctor`, `/proctor/*`, `/api/proctor/*`, `/ws/proctor`) use the `proctor.sid` session cookie. All mutating API requests require the configured exact `Origin` header; a normal same-origin browser sends it automatically. Failed requests return `{ "error": "description" }`. Never log credentials or session cookies.

## Candidate HTTP endpoints

| Method | Path | Request | Behavior |
|---|---|---|---|
| POST | `/api/login` | `{username,password}` | Creates a regenerated candidate session and returns public candidate fields; 401 invalid credentials, 429 after 15 attempts/IP/minute |
| POST | `/api/logout` | `{}` | Destroys candidate session and closes its sockets |
| GET | `/api/me` | — | Public candidate, video configuration, exam state and server time |
| POST | `/api/consent` | `{consent:true}` | Records monitoring consent for this candidate attempt |
| GET | `/api/questions` | — | Ten question IDs, text, options; no answer key |
| POST | `/api/exam/start` | `{}` | Requires consent and registered authenticated WS; creates or resumes the server deadline |
| POST | `/api/exam/progress` | `{answers,review,revision}` | Saves valid progress for an active attempt; ignores older revisions |
| POST | `/api/exam/submit` | `{answers,review,revision}` | Idempotent final submission, closes monitoring; expired attempts retain only previously synced answers |
| GET | `/api/diagnostics` | — | Authenticated candidate's stream statistics and aggregate active connection count |

## Proctor HTTP endpoints

| Method | Path | Request | Behavior |
|---|---|---|---|
| POST | `/api/proctor/login` | `{username,password}` | Creates a regenerated proctor session (`proctor.sid`) and returns public proctor fields; 401 invalid credentials, 429 after 15 attempts/IP/minute |
| GET | `/api/proctor/me` | — | Public proctor fields and `maxCandidates` (10) |
| GET | `/api/proctor/candidates` | — | Assigned candidate roster with connection, camera, stream metrics, stall flag, and exam status (no credentials or answers) |
| POST | `/api/proctor/logout` | `{}` | Destroys proctor session and closes its `/ws/proctor` socket without affecting candidates |

All endpoints except login require the matching role's authentication (401 otherwise). Protected candidate pages redirect unauthenticated users to `/`; `/proctor` redirects unauthenticated users to `/proctor/login`. The shared static shell and JS contain no credentials; authorization is enforced on APIs and WebSocket upgrades.

Progress example:

```json
{"answers":{"1":2,"2":1},"review":[2],"revision":3}
```

Question IDs are 1–10. Answers are zero-based option indexes 0–3. `revision` is a nonnegative safe integer. Review entries must be question IDs. The HTTP JSON limit is 16 KiB. The backend validates each body; arbitrary question/option IDs are rejected.

Exam state has `consent`, `startedAt`, `deadline`, `submittedAt` (epoch milliseconds or null), `answers`, `review` and `revision`. `/api/me` and `/api/exam/start` include `serverNow` to offset the displayed countdown from local clock differences.

## WebSocket handshakes

- **Candidate:** Connect to `ws://localhost:3000/ws` (`wss://.../ws` in HTTPS). Sends `assessment.sid`.
- **Proctor:** Connect to `ws://localhost:3000/ws/proctor` (`wss://.../ws/proctor` in HTTPS). Sends `proctor.sid`.

The server validates path, exact `Origin`, role session, and duplicate connection ownership before accepting. Rejections use HTTP 401, 403, or 409.

Each socket must register within 10 seconds. Candidate and proctor identities are derived from their server sessions; supplying a mismatched `candidateId` or `proctorId` closes the connection. Binary data before registration or an active stream is rejected on `/ws`, and binary frames from the browser on `/ws/proctor` are rejected.

## Candidate JSON control events (`/ws`)

| Event | Direction | Fields / semantics |
|---|---|---|
| `REGISTER_CANDIDATE` | client → server | No identity needed; optional `candidateId` must match the session |
| `CONNECTION_ESTABLISHED` | server → client | `candidateId`, `proctorId`; registration accepted |
| `CANDIDATE_STATUS` | client → server | `cameraActive` (boolean), optional `screenActive` (boolean); updates proctor-visible device states |
| `EXAM_STARTED` | both | Client announces active exam after successful HTTP start; server validates and acknowledges |
| `STREAM_STARTED` | both | Client sends `streamKind` (`camera` or `screen`), supported `mimeType`, and unique string `generation`; server acknowledges and forwards to subscribed proctor |
| `STREAM_STOPPED` | client → server | Ends current recorder generation for `streamKind` (`camera` or `screen`); forwarded to subscribed proctor |
| `RESTART_STREAM` | server → client | `streamKind`, `reason`; requests a fresh `MediaRecorder` generation for that stream so a joining/focusing/recovering proctor receives initialization bytes |
| `HEARTBEAT` | both | Application liveness; response includes `serverTime` |
| `CHAT_HISTORY` | server → client | Initial recent chat `messages` (direct + proctor broadcasts) sent on registration |
| `CHAT_MESSAGE` | both | Candidate sends `{ text }` (1–1000 chars); server routes to assigned proctor and echoes `{ message }` |
| `EXAM_SUBMITTED` | client → server | Optional notification after successful HTTP submission |
| `ERROR` | server → client | `message`; invalid protocol messages close with policy code 1008 |

## Proctor JSON control events (`/ws/proctor`)

| Event | Direction | Fields / semantics |
|---|---|---|
| `REGISTER_PROCTOR` | client → server | Optional `proctorId` (must match session), `candidateIds` (camera subscriptions, max 10), and optional `screenCandidateIds` (screen subscriptions, defaults to `candidateIds`) |
| `PROCTOR_CONNECTED` | server → client | `proctorId`, `maxCandidates` (10) |
| `SUBSCRIPTIONS_UPDATED` | server → client | `candidateIds` and `screenCandidateIds` currently subscribed for live video |
| `SUBSCRIBE_CANDIDATES` | client → server | `candidateIds` and optional `screenCandidateIds` arrays; updates active tile subscriptions (e.g., all 10 cameras in grid + focused candidate screen in 70/30 split) and triggers fresh stream initialization |
| `CANDIDATE_SNAPSHOT` | server → client | Periodic (2s) `candidates` array and `serverNow` for all assigned candidates (camera + screen status & metrics) |
| `REQUEST_STREAM_RESTART` | client → server | `candidateId`, optional `streamKind` (`camera` or `screen`); rate-limited (3s per candidate+stream) request for a new recorder generation |
| `RESTART_REQUESTED` | server → client | `candidateId`, `streamKind`, `requested` (boolean) |
| `STREAM_STARTED` | server → client | Forwarded `candidateId`, `streamKind`, `mimeType`, `generation` for subscribed stream |
| `STREAM_STOPPED` | server → client | Forwarded `candidateId`, `streamKind` when candidate stops or disconnects |
| `CHUNK_METADATA` | server → client | `candidateId`, `streamKind`, `generation`, `bytes`; immediately precedes the corresponding binary video payload |
| `HEARTBEAT` | both | Application liveness; response includes `serverTime` |
| `CHAT_HISTORY` | server → client | Recent `messages` across assigned candidates and proctor broadcasts sent on registration |
| `CHAT_MESSAGE` | both | Proctor sends `{ target: 'all' \| candidateId, text }` (1–1000 chars); server delivers to all or selected candidate and echoes `{ message }` |
| `ERROR` | server → client | `message`; invalid protocol messages close with policy code 1008 |

Control messages are limited to 4 KiB (proctor sockets also rate-limit control messages to 30/second). Both clients send application heartbeats every 8 seconds and reconnect if unanswered for 25 seconds. Server transport pings every 10 seconds detect missing pongs and recheck session validity and exam deadlines.

## Binary media and generation boundaries

1. Candidate sends `STREAM_STARTED` with `streamKind` (`camera` or `screen`), a fresh `generation` ID, and selected `mimeType`.
2. Candidate starts a `MediaRecorder` for that stream (`camera` ~250 ms, `screen` ~500 ms).
3. Candidate sends every nonempty `dataavailable` Blob over `/ws` prefixed by a 1-byte binary stream header (`0x01` = camera, `0x02` = screen), in order.
4. On stop, disconnect, oversized chunk, `RESTART_STREAM`, or backpressure, the candidate discards the affected recorder output, sends `STREAM_STOPPED`, and starts a fresh generation when ready without interrupting the other stream.
5. For subscribed proctors whose `proctor.generations.get(`${candidateId}:${streamKind}`)` matches the current `generation`, the server strips the 1-byte prefix and forwards `CHUNK_METADATA` JSON immediately followed by the raw binary payload.
6. The proctor maintains independent `camera` and `screen` `StreamPlayer` (`MediaSource`) decoders per tile, trims older buffered video to keep a bounded live window, and subscribes to all 10 live cameras in the overview grid plus the focused candidate's live screen stream in the 70% / 30% split view.

No replay cache or persistent video storage exists. Maximum WS message: 512 KiB (+ framing byte). Maximum candidate send buffer: 1 MiB. Maximum combined server video rate per candidate: 4 MiB per one-second window. Maximum proctor `bufferedAmount` before slow-receiver disconnect (1013): 2 MiB. Compression is disabled.

## Diagnostics

`/api/diagnostics` returns:

```json
{
  "activeConnections": 0,
  "candidates": []
}
```

After a real connection, each candidate entry includes `candidateId`, `proctorId`, `connected`, `streaming`, `totalChunks`, `totalBytes`, `averageBitrate` (bits/s), `lastChunkAt` (ISO timestamp or null), `streamingDurationSeconds`, `reconnectionCount`, and `generation`. Counters accumulate across reconnections for the server lifetime.
