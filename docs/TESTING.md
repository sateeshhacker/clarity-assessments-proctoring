# Executed tests and remaining checks

Executed locally on 2026-12-29 with Node.js, Windows, installed Google Chrome, and the machine's actual webcam. Browser integration runs on isolated ports (`3101` for candidate portal, `3102` for proctor portal, `3103` for 10-candidate capacity); the user-facing instance runs on port `3000` with the normal 30-minute duration. Browser tests use shorter server durations for test execution. No fake webcam flags, mock MediaRecorder, synthesized video, or invented stream metrics were used.

## Results

### Candidate examination viewport and unread chat update

`npm run test:candidate:ui` passed **10/10 checks** with actual camera and screen capture on isolated port 3105. It verified:

- No branding header, setup steps, footer, or permanently open chat card during the exam.
- No document scrolling or clipped primary controls at 1920×860, 1366×625, 1366×600, 1280×720, 1024×768, 390×844, and 360×740. All ten sample questions fit without question-region scrolling at 1366×625.
- Direct messages and broadcasts increase the unread badge without stealing answer focus; opening chat clears read counts, and candidate replies do not count as unread.
- Escape closes chat and returns focus to the chat button.
- Reconnection history does not duplicate unread counts; offline drafts survive a failed send and can be sent after recovery.
- Camera and screen streaming continue; submitting restores the normal completion page and removes the chat popover.

Screenshots: `test-results/candidate-exam-compact.png`, `candidate-exam-mobile.png`, and `candidate-exam-chat.png`. Media previews are masked in these test screenshots. The viewport checks cover the current sample questions; unusually long question content remains accessible through an internal question scrollbar.

### Latest proctor UI remodel verification

The screenshot-based dark proctor redesign was verified against the existing camera, screen-sharing, and chat implementation:

- `npm test`: **21/21 passed**.
- `npm run test:proctor`: **15/15 passed** using actual camera and screen capture, including decoded playback, two-way chat, candidate focus, thumbnail navigation, flags, filters, and connection recovery.
- `npm run test:proctor:ui`: **6/6 passed** using the actual configured roster in its offline state: reference grid/focus layout, mobile viewport fit, status filters, per-tab flag persistence, CSV download, and no uncaught UI errors.
- Screenshot checks exposed a collapsed mobile status-filter row; its flex sizing was corrected and the mobile checks passed afterward.

New reference-layout screenshots are `test-results/proctor-reference-grid.png`, `proctor-reference-focus.png`, `proctor-reference-mobile-grid.png`, and `proctor-reference-mobile-focus.png`. These show actual offline candidates, with no fabricated video. Actual-stream test screenshots mask the video and thumbnail regions. The new focused layout uses a large primary feed plus a right-hand preview and chat panel; the earlier fixed 70/30 layout described in the historical results below has been replaced.

### Previous media and capacity verification

- `npm test`: **21/21 tests passed** (10 candidate backend tests in `test/backend.test.js` + 11 proctor/chat backend tests in `test/proctor.test.js`).
- `npm run test:browser`: **17/17 checks passed**, no uncaught browser JavaScript errors (including real `getUserMedia` + `getDisplayMedia` dual-stream upload and track cleanup).
- `npm run test:proctor`: **13/13 checks passed**, no uncaught browser JavaScript errors (including 70%/30% camera-primary and screen-primary split focus & dual-stream playback).
- `npm run test:proctor:capacity`: **6/6 checks passed** (10 simultaneous real-camera + real-screen candidate streams `candidate01`–`candidate10`, all 10 cameras decoding in grid + focused `CAND004` live screen share decoding in 70/30 split view), no uncaught browser JavaScript errors.
- `npm audit --omit=dev`: **0 vulnerabilities reported**.
- Local server `GET http://localhost:3000/` and `GET http://localhost:3000/proctor/login`: **HTTP 200**.

## Candidate portal coverage (`test/backend.test.js`, `test/browser.js`)

| Scenario | Actual result |
|---|---|
| 1. Valid login | Passed in HTTP and real browser |
| 2. Invalid credentials | Passed in HTTP and browser; visible error |
| 3. Protected page without authentication | Passed; redirect and API 401 |
| 4. Grant camera permission | Passed with actual camera in Chrome |
| 5. Deny camera permission | Passed; recovery message and disabled launch |
| 6. Launch examination | Passed after mandatory checks |
| 7. Live webcam preview | Passed; actual preview verified in browser |
| 8. WebSocket connection | Passed; registration and heartbeat verified |
| 9. Binary video received | Passed using actual camera and MediaRecorder |
| 10. Incoming bitrate | Passed; server measured nonzero bitrate |
| 11. Temporary network loss | Tested with browser offline mode and forced server socket termination |
| 12. Automatic reconnect | Passed; connection count increased and fresh recorder generation arrived |
| 13. Progress preserved | Passed; offline answer remained selected and later synced to server |
| 14. Duplicate stream session prevented | Passed; second authenticated WS rejected with HTTP 409 |
| 15. Submit examination | Passed; confirmation and completion receipt |
| 16. Release resources | Passed; actual MediaStreamTrack became `ended`, server active connections became zero |
| 17. Automatic submission | Passed in browser with shortened test deadline and independently in backend test |
| 18. Bounded memory | Short 60-second actual-camera smoke test passed; long-duration leak freedom is not established |

## Proctor portal & 10-candidate scaling coverage (`test/proctor.test.js`, `test/proctor-browser.js`, `test/proctor-capacity.js`)

| Scenario | Actual result |
|---|---|
| Proctor authentication, origin check & role separation | Passed; `proctor.sid` and `assessment.sid` stay independent in the same browser; wrong role rejected with 401 on HTTP and WS |
| Roster scoping & data isolation | Passed; only assigned candidates appear; passwords and exam answers are never exposed to proctors |
| Duplicate viewer & spoofing rejection | Passed; second `/ws/proctor` rejected with 409; spoofed `proctorId` or unassigned subscription closes with `ERROR` |
| Late-joining proctor playback | Passed; joining after candidate stream started triggers `RESTART_STREAM`, fresh generation, and decoded video frames |
| Pause / resume tile viewing | Passed; pausing stops forwarding to that tile while candidate upload continues; resuming requests a fresh generation |
| Viewer & candidate reconnection recovery | Passed; terminating either socket independently recovers playback and preserves candidate answers |
| Slow receiver protection | Passed in unit test; proctor socket over buffer limit closes with 1013 without disrupting candidate |
| Submission & logout cleanup | Passed; submitted candidate tile clears video `src` and marks `Submitted`; proctor logout closes `/ws/proctor` |
| 10-candidate capacity limit | Passed; assigning 11 candidates to one proctor throws during setup |
| 10 simultaneous live streams | Passed; 10 independent Chrome contexts (`candidate01`–`candidate10` / `CAND001`–`CAND010`) streamed camera + screen to server while all 10 cameras decoded in grid and focused `CAND004` screen decoded in 70/30 split |
| Interactive 70% / 30% split UI | Passed; clicking candidate camera opened 70% camera / 30% screen split, and clicking screen flipped to 70% screen / 30% camera |
| Independent 1-of-10 recovery | Passed; terminating `CAND004` caused only `CAND004` to generate new camera/screen streams while the other 9 stayed unchanged |

## Measured streaming evidence

### 60-second candidate soak (`test-results/stream-soak.json`)

| Measurement | First sample | Last sample |
|---|---:|---:|
| Received chunks (camera + screen) | 66 | 336 |
| Received bytes (camera + screen) | 405,825 | 1,977,931 |
| Average total bitrate | 247,078 bit/s | 250,434 bit/s |
| Stream observation window | 13 s | 63 s |
| Reconnection count | 1 | 1 |
| Node heap used | 46,291,488 bytes | 46,856,856 bytes |
| Browser JS heap used | 3,765,324 bytes | 3,056,796 bytes |

### Proctor single-candidate playback (`test-results/proctor-playback.json`)

- Decoded camera frames: **239** (`currentTime`: **15.84 s**, buffered window: **2.46 s**); decoded screen frames: **44** (`currentTime`: **9.02 s**).
- Candidate metrics: **202** total chunks (**141** camera + **61** screen), **1,231,164** bytes, **247,570** bit/s total average bitrate (**175,225** bit/s camera + **73,022** bit/s screen), **40 s** elapsed, **1** reconnection.

### 10-candidate simultaneous dual-stream test (`test-results/proctor-capacity-metrics.json`)

- Active candidate connections: **10** (`CAND001`–`CAND010`), all streaming both camera and screen binary chunks to the server.
- Decoded live camera frames across all 10 tiles: **207 to 877** frames.
- Bounded MSE playback buffers across the 10 live cameras: **3.20 s to 8.87 s** (all under the 12 s threshold).
- Average total incoming bitrates across the 10 candidates: **144,865 to 175,426 bit/s**.
- Server/test process Node heap used: **51,333,640 bytes** (~49.0 MiB).

## Manual checks still recommended

1. Run a complete 30-minute multi-candidate attempt with DevTools memory monitoring and intermittent outages across 10 separate client machines/cameras. Local capacity testing shared one physical webcam across 10 Chrome contexts on loopback.
2. Test supported Edge, Firefox, and Safari versions against both portals (MSE playback in `StreamPlayer` requires MediaSource codec support).
3. Unplug the camera, block it at the operating-system level, and reserve it exclusively in another app to verify hardware-specific error states.
4. Exercise prolonged upload and download congestion with browser network throttling.
5. Test a deployed TLS reverse proxy and secure cookies after configuring HTTPS, WSS, and a production session store.

## Reproduce

```powershell
npm ci
npm test
npm run test:browser
npm run test:proctor
npm run test:proctor:capacity
```

Browser tests request actual camera access. Close applications holding the camera first.


## Assessment management update

See [ASSESSMENT-MANAGEMENT.md](ASSESSMENT-MANAGEMENT.md) for verification steps. The full automated suite passes 27 checks, the new assessment browser suite passes 7 checks, and the existing proctor UI regression suite passes 6 checks. Screenshots: `test-results/assessment-enrollment.png`, `assessment-mapping.png`, and `assessment-mobile.png`.


## Proctor-authored papers and multiple attempts

Latest verification: 28 automated checks; 6 question/attempt browser checks; 8 assessment-management browser checks; 10 candidate exam/chat checks; 6 proctor UI checks. The question/attempt browser test completes two real camera/screen attempts, checks server-side scores and stale-attempt rejection, then verifies Completed placement and an independent second assessment. See [the current workflow and API guide](ASSESSMENT-MANAGEMENT.md). Earlier single-assessment descriptions above are historical.
