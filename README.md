# Clarity Assessments — Candidate & Proctor Portals

A working online assessment and live proctoring proof of concept using HTML, CSS, browser JavaScript, Node.js, Express, `express-session`, and `ws`. Each candidate streams both live webcam video (`getUserMedia`) and screen recording (`getDisplayMedia`) as binary WebSocket messages to the Node.js server. The proctor can monitor a 10-candidate grid or focus on a large camera/screen feed with a secondary preview, live thumbnail rail, and candidate chat. No WebRTC, media server, Base64 video, or persistent video recording storage is used.

## Run locally

Requires Node.js 22 or newer and a browser with camera access, MediaRecorder, and MediaSource support (current Chrome or Edge recommended).

```powershell
npm ci
npm start
```

Open **http://localhost:3000** for the candidate portal and **http://localhost:3000/proctor** for the proctor portal. Use `localhost` (not `127.0.0.1`) because the origin allowlist intentionally rejects alternate hosts. The server binds to loopback only.

### Default local credentials

**Candidates (`CAND001`–`CAND010`):**

Ten candidate accounts (`candidate01` through `candidate10`, IDs `CAND001` through `CAND010`) are configured in `server/config.js` and assigned to `PROCTOR001` for `EXAM001`.

| Field | Value |
|---|---|
| Usernames | `candidate01` … `candidate10` |
| Password | `Candidate@123` (or `CANDIDATE_PASSWORD` env override) |
| Candidate names / IDs | `Test Candidate 01` (`CAND001`) … `Test Candidate 10` (`CAND010`) |
| Exam | General Aptitude Assessment / `EXAM001` |
| Proctor assignment | `PROCTOR001` |
| Duration | 30 minutes |

**Proctors (`PROCTOR001`–`PROCTOR003`):**

| Field | Value |
|---|---|
| Usernames | `proctor01`, `proctor02`, `proctor03` |
| Password | `Proctor@123` |
| Proctors | Test Proctor 01–03 / `PROCTOR001`–`PROCTOR003` |
| Capacity | Up to 10 assigned candidates |

Candidate workflow: sign in at `/` → choose an enrolled assessment from Available → read instructions → consent → run system check (camera + screen share) → allow camera and share screen → launch examination. Candidate diagnostics are available at **http://localhost:3000/diagnostics** after candidate login (open in a separate tab; it does not claim a second streaming connection).

During the examination, the branding header, setup steps, and footer are removed. The compact workspace keeps questions, navigation, the timer, submission, and monitoring inside the viewport. Exceptionally long content or very small/zoomed viewports can scroll within the question/sidebar region while the page itself stays fixed.

Proctor chat is collapsed to the message icon beside the timer. A numbered badge counts unread proctor messages and announcements; candidate replies do not count. Opening the conversation marks visible messages read. Read IDs are kept per candidate/exam in tab session storage, so reconnecting does not count the same history again. New messages do not move focus from an answer, Escape closes chat, and failed sends retain the draft for retry.

Proctor workflow: sign in at `/proctor` (even in the same browser, using the separate `proctor.sid` cookie) → view all 10 assigned candidate live cameras and screen previews → click any camera or screen to open focused monitoring. The focused view includes a thumbnail rail for switching candidates, a large primary feed, a secondary preview, and individual chat. Click the secondary preview to swap camera and screen; use the back button or Escape to return to the grid. The messages toolbar button opens broadcast/individual chat in the grid.

### Assessment management

The **Assessments & enrollment** tab creates drafts and enrolls candidates in multiple assessments. In **Questions & answers**, the creator writes 1–100 single-choice questions, supplies the answer key and sets 1–10 allowed attempts. New assessments cannot publish without their own paper. Candidates choose from Available and Completed assessment lists; launching uses one attempt, resuming does not, and exhausted assessments move to Completed. The selected assessment determines which proctor receives webcam and screen streams. Drafts, papers, enrollments, answers, scores and attempt history persist locally in the gitignored `data/assessments.json`. Existing published assessments retain their previous sample paper; published papers are locked.

See [the full verification guide](docs/ASSESSMENT-MANAGEMENT.md) for account details, workflow, API, persistence boundaries and tests. Run `npm run test:assessment:ui` for the new browser checks.

### Reference-based proctor design

The proctor portal uses the supplied screenshots as a visual reference: charcoal backgrounds, purple accents, compact status filters, video-first cards, and a focused view with thumbnails and a right-hand communication panel. Clarity branding and authenticated candidate data remain in place.

- Filter by all candidates, manually flagged, in progress, submitted, offline, or needing attention; search by name or ID.
- Use the flag on a card (or in the focused header) to mark it for review. Flags are **local to the browser tab**, survive reloads using session storage, and are not shared server-side or treated as misconduct findings.
- The information button reveals transmission statistics; the report button downloads the current authorized roster and counters as CSV.
- The reconnect and full-screen buttons control the dashboard; pause viewing never pauses the candidate's exam.
- Thumbnails show frames from existing live players. Offline candidates have explicit placeholders; no sample portraits or mock video are used.

Only one attempt is supported per candidate per server lifetime. Restart the server to reset the demonstration. A restart clears server sessions, answers, attempt deadlines, and metrics; this is not a durable assessment system. Browser answer drafts are scoped to the candidate, exam, and attempt start time, so a new attempt does not import an old draft.

## Source map

```text
server/
  index.js             Loopback HTTP startup and shutdown
  app.js               Candidate auth, assessment APIs, WS upgrade, candidate WS protocol & heartbeat
  proctor.js           Proctor auth, roster/snapshot APIs, and /ws/proctor control handler
  config.js            Configured candidate/proctor accounts, password verification, media defaults
  questions.js         Ten sample questions
  session-manager.js   Candidate/proctor ownership, 10-candidate limit, selective forwarding, diagnostics
public/
  index.html           Candidate application shell
  app.js               Candidate login, consent, checks, questions, recovery and submission
  exam-layout.js       Header-free examination markup and chat popover
  candidate-exam.css   Viewport-sized examination layout
  candidate-chat.js    Unread badge, read state, popover and draft handling
  monitor.js           Candidate camera, MediaRecorder, backpressure and WS lifecycle
  styles.css           Shared responsive styling
  proctor.html         Proctor application shell
  proctor.js           Proctor login, dashboard grid, search, pause/resume, reconnect & metrics
  proctor-layout.js    Reference-based markup, toolbar and accessible SVG icons
  proctor.css          Proctor workspace responsive styling
  stream-player.js     Per-tile MediaSource decoder with bounded playback window & stall watchdog
test/
  backend.test.js      Candidate HTTP/WS integration and session manager tests
  proctor.test.js      Proctor HTTP/WS integration, role separation, late-join & capacity tests
  browser.js           Chrome candidate tests using an actual available webcam
  proctor-browser.js   Chrome candidate + proctor live playback and recovery tests
  proctor-ui.js        Reference layout, filters, flags, CSV and mobile checks
  proctor-capacity.js  Chrome 10-candidate simultaneous live streaming & playback test
docs/
  API.md               HTTP and WebSocket contracts (candidate and proctor)
  TESTING.md           Executed results and remaining manual checks
```

## Configuration

Video defaults live in `server/config.js`: camera (`video`) uses 640 × 360 ideal resolution, 15 FPS maximum, 300,000 bit/s target, ~250 ms chunks; screen share (`screen`) uses 1280 × 720 ideal resolution, 5 FPS maximum, 350,000 bit/s target, ~500 ms chunks, both with audio disabled. MIME preference is VP8 WebM, then VP9 WebM, WebM, and MP4, using `MediaRecorder.isTypeSupported()`. Device and browser behavior can change actual resolution, bitrate and chunk timing. [MDN documents timeslice timing limitations](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder/dataavailable_event).

Candidates and proctors are `Map`s keyed by username in `server/config.js`. Ten candidates (`candidate01`–`candidate10` / `CAND001`–`CAND010`) and one proctor (`proctor01` / `PROCTOR001`) are configured by default; up to 10 candidates can be assigned to a single proctor, and `createProctorPortal()` rejects configurations assigning more than 10 candidates to any proctor. Never expose `passwordHash` through `publicCandidate()`.

Environment options (PowerShell):

```powershell
$env:PORT = '3000'
$env:APP_ORIGIN = 'http://localhost:3000'
# Optional overrides for local development passwords:
$env:CANDIDATE_PASSWORD = 'your-local-password'
$env:PROCTOR_PASSWORD = 'your-proctor-password'
# Optional stable session signing secret; otherwise random at each startup:
$env:SESSION_SECRET = 'replace-with-a-long-random-secret'
npm start
```

For HTTPS / Render deployment, [render.yaml](render.yaml) is included (`NODE_ENV=production`, `npm ci --omit=dev`, `npm start`, `healthCheckPath: /healthz`, auto-generated `SESSION_SECRET`). The server binds to `0.0.0.0:$PORT` in production and automatically accepts `APP_ORIGIN` or Render's `RENDER_EXTERNAL_URL` for strict origin validation, secure cookies, and `wss://` upgrades behind Render's TLS proxy. Production at scale also requires replacing the development memory session store, adding durable exam storage, stronger account administration and distributed rate limiting. Express explicitly identifies its [MemoryStore as development-only](https://expressjs.com/en/resources/middleware/session/).

## Reliability and assessment behavior

- **Role-separated sessions:** Candidate (`assessment.sid`) and proctor (`proctor.sid`) sessions use separate HTTP-only `SameSite=Strict` cookies, exact `Origin` checks, login rate limiting (15 attempts/IP/minute per role), CSP, and server-owned identities.
- **Single active WebSocket per role account:** One active WebSocket per candidate (`/ws`) and one active dashboard WebSocket per proctor (`/ws/proctor`). A second tab is rejected with HTTP 409; stale transports clear through 10-second ping/pong detection.
- **Independent candidate progress:** Answers and review flags save locally immediately and sync after edits and every five seconds. Server revisions prevent older requests overwriting newer progress. Exam navigation and submission do not depend on video delivery or proctor status.
- **Authoritative server deadline:** Reloading or disconnecting does not reset the timer. At expiry the browser stops capture and submits, and the server independently freezes the attempt at its deadline. Answers received after the deadline are not accepted.
- **Bounded buffering & generation recovery:** Candidate WebSocket send backpressure is bounded to 1 MiB; incoming messages are limited to 512 KiB; video over 2 MiB/s is rejected. Reconnections, congestion recovery, or proctor late-join/resume requests start a fresh `MediaRecorder` generation so decoders always receive a clean initialization segment.
- **Selective proctor forwarding & bounded playback:** The server forwards `CHUNK_METADATA` + binary chunks only to the assigned proctor when subscribed and aligned on the current generation. Slow proctor sockets exceeding 2 MiB bufferedAmount are closed with code 1013 without affecting candidate capture. Each `StreamPlayer` maintains a bounded `MediaSource` buffer (trimming past segments) and a stall watchdog.
- **Resource cleanup & no video retention:** Server counters are aggregate metrics only (`[stream diagnostics]` logs every 15 seconds). Leaving the exam, submitting, signing out, or unloading stops tracks, resets decoders, and closes sockets.

## Tests

```powershell
npm test
npm run test:browser
npm run test:proctor
npm run test:proctor:ui
npm run test:proctor:capacity
```

Browser tests use installed Google Chrome (`channel: 'chrome'`), real `getUserMedia`, and the actual available camera. They do not use fake-media flags, generated video, or mocked counters. They run isolated servers on ports 3101 (`browser.js`), 3102 (`proctor-browser.js`), and 3103 (`proctor-capacity.js`). If a webcam cannot be accessed, dependent checks are reported accordingly. Test cameras and browsers are closed in cleanup even on failure.

Results, screenshots, and metrics are written under ignored `test-results/`. See [testing notes](docs/TESTING.md) and [protocol documentation](docs/API.md).
