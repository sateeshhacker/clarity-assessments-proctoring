# Assessments, question papers and candidate attempts

Open http://localhost:3000/proctor. Local proctor accounts are `proctor01`, `proctor02`, and `proctor03`, password `Proctor@123`. Candidate accounts are `candidate01` through `candidate10`, password `Candidate@123`. Environment password overrides still apply.

## Proctor workflow

1. In **Assessments & enrollment**, create a draft with a title and duration (1–240 minutes).
2. Open **Questions & answers** and select that draft.
3. Enter 1–100 questions. Each question has four distinct answer options and one correct answer.
4. Set **Allowed attempts per candidate** (1–10) and save the question paper.
5. Return to **Assessments & enrollment**, select candidates, and choose **Randomly assign & publish**. Enrollment is saved automatically; publishing requires a saved question paper.
6. Inspect the fixed proctor mapping. Candidates are randomly balanced across the configured proctors for this assessment.

Only the creator can edit a draft or read its answer key. Published papers, answer keys, attempt limits and enrollment are locked so all candidates take the same paper. Other proctors can view enrollment metadata, but not another creator's private answer key or unassigned live streams. The legacy system sample paper is visible to proctors as a read-only reference.

## Candidate workflow

1. Sign in at http://localhost:3000. **My assessments** lists all published assessments in which the candidate is enrolled.
2. **Available** includes unstarted assessments, in-progress attempts, and submitted assessments with attempts left. Cards show questions, duration, used attempts, remaining attempts and attempt history.
3. Select **Start assessment**, **Resume assessment**, or **Try again**. Choosing an assessment and performing checks does not consume an attempt.
4. Read the instructions, consent, and complete the actual camera/screen checks. **Launch examination** consumes one attempt and starts its timer.
5. Refreshing or reconnecting resumes the same attempt. Its deadline continues, including across server restarts.
6. Submit the examination or let its timer expire. Answers are scored on the server. The completion screen provides **Back to my assessments**.
7. If attempts remain, the assessment offers **Try again**. Once the final attempt is submitted or expires, it appears under **Completed** and cannot launch again. An active final attempt stays resumable until it ends.
8. Use **Refresh** on My assessments to see newly published enrollments.

Candidates can be enrolled in multiple assessments, but can take only one at a time. Starting another assessment is blocked while the selected assessment has an unfinished attempt. New enrollment never replaces an earlier enrollment or interrupts an active exam. Each assessment has its own questions, answers, score and attempt history. Questions in one paper do not appear in another paper; correct answers are never included in candidate API responses.

## Proctor visibility and capacity

The selected assessment determines the candidate's current proctor. Selecting another assessment clears stale subscriptions and reconnects proctor dashboards to the new roster. Only the selected assessment's assigned proctor receives webcam, screen, status and direct chat. Candidate identity and subscriptions are checked server-side; video forwarding checks the selected mapping independently.

The management table separates **Enrolled in this assessment** from **Selected across assessments**. A candidate may be enrolled in several papers, but selects only one at a time. Up to ten selected candidates are allowed for each proctor; selecting an assessment whose proctor is full returns a retry-later message. Enrollment counts are not concurrent stream counts.

Use separate browser profiles or private windows for different proctor accounts. Candidate and proctor sessions have separate cookies, so one candidate and one proctor can use the same browser.

## Persistence and existing data

Papers, mappings, selected assessments, attempt counters, started deadlines, answers and scores are stored in `data/assessments.json` (override using `ASSESSMENT_DATA_FILE`). Updates use a temporary file and rename. The directory is excluded from Git. Login sessions and chat remain in memory. Local persistence is not durable storage on a free cloud host with an ephemeral disk; external persistence remains necessary for deployment durability.

Existing version-1 records are migrated in memory and saved in version-2 format on the next write. Previously published assessments, including SSC_CGL and EXAM001, retain their existing sample paper and get a one-attempt limit. No existing enrollment is deleted. Create a new draft for a custom paper. Existing legacy running attempts from the pre-upgrade server were not stored on disk and cannot be recovered after that server restarts. A backup of the pre-upgrade assessment file is in `data/assessments.before-papers.json`.

Camera and screen media are live-only and are not archived. Question types other than four-option single-choice, scheduling, new account creation, email invitations, and saved recording playback are not included.

## API

Proctor APIs require a proctor session. Candidate APIs require a candidate session. Writes require the configured Origin.

| Method | Endpoint | Purpose |
|---|---|---|
| GET / POST | /api/proctor/assessments | List assessments / create a draft |
| GET / POST | /api/proctor/assessments/:id/paper | Read creator's paper / save questions and maxAttempts |
| POST | /api/proctor/assessments/:id/enrollment | Set draft candidateIds |
| POST | /api/proctor/assessments/:id/publish | Publish the authored paper and random mapping |
| GET | /api/assessments | Candidate's enrolled assessments and attempt summaries |
| POST | /api/assessments/:id/select | Select an enrolled assessment or prepare a permitted retry |
| GET | /api/questions | Selected paper without correct answers |
| POST | /api/exam/start | Start or resume the selected attempt |
| POST | /api/exam/progress | Save validated answers for the current attemptId |
| POST | /api/exam/submit | Submit and score the current attemptId |

New assessment attempts require their attemptId for start/progress/submit. Stale submissions from previous attempts are rejected. Legacy EXAM001 retains compatibility for old clients omitting attemptId.

## Verification

- `npm test`: 28 passing checks, including enrollment isolation, answer-key access, paper validation, ownership, fixed published papers, selected-proctor routing, multi-assessment attempts, scoring, expiration, exhaustion and restart persistence.
- `npm run test:questions:ui`: six passing browser checks, including authoring, candidate login/list, two real-camera/screen attempts, scoring, stale-attempt rejection, Completed placement and choosing a separate paper.
- `npm run test:assessment:ui`: eight passing browser checks.
- `npm run test:candidate:ui`: ten passing checks for viewport fit, actual streams, chat and reconnect behavior.
- `npm run test:proctor:ui`: six passing grid/focus/mobile regression checks.

Browser screenshots and JSON reports are in `test-results`, excluded from Git. Webcam and screen media are masked in exported screenshots. Test servers use isolated state and do not add demo test papers to your localhost assessment list.
