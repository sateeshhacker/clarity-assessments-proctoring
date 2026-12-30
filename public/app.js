import { showCandidateAssessments } from './candidate-assessments.js';
import { Monitor } from './monitor.js';
import { examMarkup } from './exam-layout.js';
import { CandidateChat } from './candidate-chat.js';
let chatWidget;
const root = document.querySelector('#app');
let me, exam, questions = [], monitor, current = 0, answers = {}, review = [], revision = 0, timer, poll, serverOffset = 0, submitting = false, syncBusy = false, chatMessages = [];
let check = { browser: false, camera: false, permission: false, screen: false, internet: navigator.onLine, websocket: false, format: false };
const $ = id => document.getElementById(id);
const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function api(path, body) {
  let response;
  try { response = await fetch(`/api${path}`, { method: body === undefined ? 'GET' : 'POST', headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) }); } catch { throw new Error('Cannot reach the server. Check your connection and try again.'); }
  const data = await response.json();
  if (!response.ok) { const error = new Error(data.error || 'Request failed'); error.status = response.status; error.exam = data.exam; throw error; }
  return data;
}
const key = () => `clarity:${me.candidate.id}:${me.candidate.examId}:${exam.attemptId}`;
function persist(pendingSubmission = false) { try { localStorage.setItem(key(), JSON.stringify({ startedAt: exam.startedAt, answers, review, revision, current, pendingSubmission })); } catch { if ($('save-status')) $('save-status').textContent = 'Device storage unavailable. Keep this tab open.'; } }
function restore() {
  answers = exam.answers; review = exam.review; revision = exam.revision;
  try { const local = JSON.parse(localStorage.getItem(key())); if (local?.startedAt === exam.startedAt && local.revision >= revision) { answers = local.answers; review = local.review; revision = local.revision; current = Math.min(questions.length - 1, Math.max(0, Number(local.current) || 0)); return local.pendingSubmission; } } catch {}
  return false;
}
function header(mode = '') { return `<header class="header"><a class="brand" href="/assessments"><span class="brand-icon">C</span> clarity<span class="brand-light">assessments</span></a><span class="header-label">${mode || 'CANDIDATE WORKSPACE'}</span>${me ? '<button class="text-button" id="logout">Sign out ↗</button>' : '<span class="secure-label">● Secure assessment portal</span>'}</header>`; }
function bindLogout() { if ($('logout')) $('logout').onclick = async () => { if (exam?.startedAt && !exam.submittedAt && !confirm('Sign out? Your timer will continue, and saved answers will remain available.')) return; chatMessages = []; monitor?.cleanup(); try { await api('/logout', {}); location.href = '/'; } catch (error) { alert(error.message); } }; }
function steps(active) { return `<nav class="steps" aria-label="Assessment setup">${['Instructions', 'System check', 'Examination'].map((name, i) => `<span class="${i + 1 === active ? 'active' : i + 1 < active ? 'done' : ''}"><b>${i + 1 < active ? '✓' : i + 1}</b>${name}</span>`).join('<i></i>')}</nav>`; }
function shell(content, step = 0) { document.body.classList.remove('exam-mode'); chatWidget?.unmount(); root.innerHTML = header() + (step ? steps(step) : '') + content + '<footer>Clarity Assessments <span>Candidate support · Contact your examination administrator</span></footer>'; bindLogout(); }
function navigate(path) { history.pushState({}, '', path); render(); }
function login() {
  document.body.classList.remove('exam-mode'); chatWidget?.unmount();
  root.innerHTML = header() + `<main class="login-layout"><section class="login-intro"><div class="eyebrow">YOUR NEXT CHAPTER STARTS HERE</div><h1>A clear path.<br>A fair assessment.</h1><p>A focused space to show what you know.<br>Get set up, settle in, and do your best.</p><div class="intro-graphic" aria-hidden="true"><div class="graphic-card"><span class="tiny">YOUR ASSESSMENT JOURNEY</span><div>✓ <span>Prepare your workspace</span></div><div>✓ <span>Check your connection</span></div><div>03 <span>Make your mark</span></div></div><div class="graphic-dot"></div></div><div class="intro-foot">PRIVATE BY DESIGN <span>•</span> BUILT FOR FOCUS</div></section><section class="login-form-wrap"><form id="login-form" class="login-form"><div class="eyebrow">CANDIDATE SIGN IN</div><h2>Welcome to your assessment</h2><p>Sign in with the credentials provided by your examination administrator.</p><label for="username">Username</label><input id="username" name="username" autocomplete="username" required placeholder="Enter your username" maxlength="100"><label for="password">Password</label><div class="password-field"><input id="password" name="password" type="password" autocomplete="current-password" required placeholder="Enter your password" maxlength="256"><button type="button" id="show-password" aria-label="Show password">Show</button></div><div id="login-error" class="error" role="alert"></div><button class="primary full" id="login-button" type="submit">Sign in <span>→</span></button><div class="login-note"><b>Before you begin</b><br>Have your webcam ready, prepare to share your entire screen, and choose a quiet, well-lit space with a stable internet connection.</div><p class="help-text">Having trouble signing in?<br>Contact your examination administrator.</p></form></section></main>`;
  $('show-password').onclick = () => { const show = $('password').type === 'password'; $('password').type = show ? 'text' : 'password'; $('show-password').textContent = show ? 'Hide' : 'Show'; $('show-password').setAttribute('aria-label', show ? 'Hide password' : 'Show password'); };
  $('login-form').onsubmit = async event => { event.preventDefault(); $('login-button').disabled = true; $('login-button').textContent = 'Signing in…'; $('login-error').textContent = ''; try { await api('/login', { username: $('username').value.trim(), password: $('password').value }); await loadMe(); navigate('/assessments'); } catch (error) { $('login-error').textContent = error.message; $('login-button').disabled = false; $('login-button').textContent = 'Sign in →'; } };
}
function instructions() {
  const c = me.candidate;
  shell(`<main class="page"><div class="page-heading"><div><div class="eyebrow">LET’S GET YOU READY</div><h1>Before you begin</h1><p>Take a moment to review your assessment details and requirements.</p></div><span class="badge">● Assigned assessment</span></div><div class="instructions-grid"><section class="card"><div class="section-title"><span class="number-icon">01</span><h2>Examination instructions</h2></div><ol class="instruction-list"><li><b>Make time to focus</b><p>You have ${c.durationSeconds / 60} minutes to answer ${questions.length} multiple-choice questions. The timer starts when you launch the examination and continues if you disconnect.</p></li><li><b>Move at your own pace</b><p>Navigate between questions, save answers, and mark questions for review before submitting.</p></li><li><b>Keep your workspace clear</b><p>Work independently in a quiet room. Keep your face visible and share your entire screen for the duration of the assessment.</p></li><li><b>Finish with confidence</b><p>Review your answers before submitting. Your examination closes automatically when time runs out.</p></li></ol><div class="disclosure"><b>Webcam & screen monitoring disclosure</b><p>Your webcam video and screen recording are transmitted to this assessment server while the examination is active. Audio is disabled. Your assigned proctor can view your live webcam, shared screen, and monitoring status. Recordings are not stored.</p></div><label class="consent"><input type="checkbox" id="consent" ${exam.consent ? 'checked' : ''}><span>I have read the instructions and consent to webcam and screen monitoring during this examination.</span></label><div class="error" role="alert" id="page-error"></div><button id="proceed" class="primary" ${exam.consent ? '' : 'disabled'}>Proceed to system check →</button></section><aside><section class="card assessment-card"><div class="eyebrow">YOUR ASSESSMENT</div><h2>${escape(c.examName)}</h2><div class="detail"><span>Candidate</span><b>${escape(c.name)}</b></div><div class="detail"><span>Candidate ID</span><b>${escape(c.id)}</b></div><div class="detail"><span>Examination ID</span><b>${escape(c.examId)}</b></div><div class="assessment-stats"><div><b>${c.durationSeconds / 60}</b><span>minutes</span></div><div><b>${questions.length}</b><span>questions</span></div></div></section><section class="card requirements"><h3>What you’ll need</h3><p>◉ A working webcam</p><p>▣ Full-screen sharing enabled</p><p>↗ A stable internet connection</p><p>☀ A quiet, well-lit room</p></section></aside></div></main>`, 1);
  $('consent').onchange = () => $('proceed').disabled = !$('consent').checked;
  $('proceed').onclick = async () => { try { await api('/consent', { consent: $('consent').checked }); exam.consent = true; navigate('/system-check'); } catch (error) { $('page-error').textContent = error.message; } };
}
function statusUpdate(status) {
  check.camera = status.camera; check.permission = status.camera; check.screen = status.screen; check.websocket = status.connected;
  const bothTransmitting = status.transmitting && status.screenTransmitting;
  const anyTransmitting = status.transmitting || status.screenTransmitting;
  const stateMap = {
    camera: [status.camera ? 'Camera active' : 'Camera inactive', status.camera],
    screen: [status.screen ? 'Screen shared' : 'Screen not shared', status.screen],
    connection: [status.connected ? 'WebSocket connected' : status.reconnecting ? 'Reconnecting…' : 'WebSocket disconnected', status.connected],
    transmission: [bothTransmitting ? 'Camera & screen transmitting' : anyTransmitting ? 'Partial transmission' : 'Transmission paused', bothTransmitting],
  };
  for (const [id, [text, good]] of Object.entries(stateMap)) if ($(id + '-status')) { $(id + '-status').textContent = text; $(id + '-status').className = `status ${good ? 'good' : 'warn'}`; }
  if ($('monitor-message')) $('monitor-message').textContent = status.message;
  document.querySelector('.monitoring-card')?.classList.toggle('has-issue', !status.camera || !status.screen || !status.connected);
  chatWidget?.updateConnection(status.connected);
  updateChecks();
}
function handleChat(event) {
  if (event.type === 'history') chatMessages = [...event.messages];
  else if (event.type === 'message' && event.message && !chatMessages.some(m => m.id === event.message.id)) chatMessages.push(event.message);
  chatMessages = chatMessages.slice(-500);
  drawChat();
}
function drawChat() {
  if (!me) return;
  chatWidget ??= new CandidateChat("clarity-chat-read:" + me.candidate.id + ':' + me.candidate.examId);
  chatWidget.setMessages(chatMessages);
}
function ensureMonitor() { if (!monitor) monitor = new Monitor(me.video, me.screen, statusUpdate, handleChat); return monitor; }
function updateChecks() { for (const [id, passed] of Object.entries(check)) if ($('check-' + id)) { $('check-' + id).textContent = passed ? 'Passed' : 'Not ready'; $('check-' + id).className = 'check-result ' + (passed ? 'good' : 'warn'); } if ($('launch')) $('launch').disabled = !Object.values(check).every(Boolean); }
async function shareScreenOnly() {
  $('check-error').textContent = '';
  try { await ensureMonitor().screen($('screen-preview')); }
  catch (error) { $('check-error').textContent = error.message; check.screen = false; }
  updateChecks();
}
async function runChecks() {
  $('check-error').textContent = ''; $('run-checks').disabled = true;
  check.browser = !!(navigator.mediaDevices?.getUserMedia && navigator.mediaDevices?.getDisplayMedia && window.MediaRecorder && window.WebSocket && window.isSecureContext);
  check.format = !!window.MediaRecorder && me.video.mimeTypes.some(type => MediaRecorder.isTypeSupported(type));
  try { await api('/me'); check.internet = navigator.onLine; } catch { check.internet = false; }
  try {
    await ensureMonitor().camera($('preview'));
    ensureMonitor().connect();
    if (!monitor.status.screen) await ensureMonitor().screen($('screen-preview'));
  } catch (error) {
    $('check-error').textContent = error.message;
    check.camera = monitor?.status.camera || false;
    check.permission = check.camera;
    check.screen = monitor?.status.screen || false;
  }
  updateChecks(); $('run-checks').disabled = false;
}
function systemCheck() {
  if (!exam.consent) return navigate('/instructions');
  shell(`<main class="page"><div class="page-heading"><div><div class="eyebrow">A QUICK CHECK, A SMOOTH START</div><h1>Let’s check your setup</h1><p>Allow camera access and share your screen when prompted. Your assessment timer has not started${exam.startedAt ? ' again; your existing timer continues' : ''}.</p></div></div><div class="check-grid"><section class="card"><h2>System readiness</h2><p>All checks must pass before you can launch.</p><div class="check-list">${Object.entries({ browser: 'Browser compatibility', camera: 'Camera availability', permission: 'Camera permission', screen: 'Screen sharing active', internet: 'Server & internet connectivity', websocket: 'WebSocket connection', format: 'Supported recording format' }).map(([id, label]) => `<div><span>${label}</span><span id="check-${id}" class="check-result warn">Not checked</span></div>`).join('')}</div><div class="error" id="check-error" role="alert"></div><div class="check-actions"><button class="secondary" id="run-checks">Run system check</button><button class="secondary" id="share-screen">Share screen</button></div><div class="launch-block"><p>Your webcam and screen share will remain active throughout the examination.</p><button class="primary full" id="launch" disabled>${exam.startedAt ? 'Resume' : 'Launch'} examination →</button></div></section><section class="card"><div class="preview-heading"><h2>Camera & screen previews</h2><span class="badge">Audio off</span></div><div class="previews-stack"><div><span class="preview-label">Webcam preview</span><div class="video-wrap"><video id="preview" autoplay muted playsinline></video></div></div><div><span class="preview-label">Screen share preview</span><div class="video-wrap screen-wrap"><video id="screen-preview" autoplay muted playsinline></video></div></div></div><p id="monitor-message" aria-live="polite">Run the check to enable your camera and screen share.</p><div class="tip"><b>Picture-perfect setup</b><p>Position your camera at eye level and share your entire screen so your proctor can monitor the full workspace.</p></div></section></div></main>`, 2);
  if (monitor?.channels.camera.stream) monitor.attach($('preview'), 'camera');
  if (monitor?.channels.screen.stream) monitor.attach($('screen-preview'), 'screen');
  $('run-checks').onclick = runChecks;
  $('share-screen').onclick = shareScreenOnly;
  $('launch').onclick = async () => { $('launch').disabled = true; try { const data = await api('/exam/start', { attemptId: exam.attemptId }); exam = data.exam; serverOffset = data.serverNow - Date.now(); navigate('/exam'); } catch (error) { $('check-error').textContent = error.message; updateChecks(); } };
  updateChecks();
}
function examPage() {
  if (!exam.startedAt) return navigate('/system-check');
  if (exam.submittedAt) return navigate('/complete');
  if (!monitor?.status.camera || !monitor?.status.screen || !monitor?.status.connected) return navigate('/system-check');
  const pending = restore();
  document.body.classList.add('exam-mode');
  root.innerHTML = examMarkup(me.candidate);
  window.scrollTo(0, 0);
  monitor.attach($('preview'), 'camera'); monitor.attach($('screen-preview'), 'screen'); monitor.startExam(); statusUpdate(monitor.status);
  $('previous').onclick = () => move(-1); $('next').onclick = () => move(1); $('save-next').onclick = () => { sync(); move(1); };
  $('mark-review').onclick = () => { const id = questions[current].id; review = review.includes(id) ? review.filter(x => x !== id) : [...review, id]; changed(); drawQuestion(); };
  $('clear-answer').onclick = () => { delete answers[questions[current].id]; changed(); drawQuestion(); };
  $('submit').onclick = () => { $('submit-summary').textContent = `You have answered ${Object.keys(answers).length} of ${questions.length} questions and marked ${review.length} for review.`; $('submit-dialog').showModal(); };
  $('cancel-submit').onclick = () => $('submit-dialog').close(); $('confirm-submit').onclick = () => submit(false);
  $('retry-camera').onclick = async () => { try { monitor.stopRecorder('camera'); await monitor.camera($('preview')); monitor.connect(); monitor.startRecorder('camera'); } catch (error) { monitor.update({ camera: false, transmitting: false, message: error.message }); } };
  $('retry-screen').onclick = async () => { try { monitor.stopRecorder('screen'); await monitor.screen($('screen-preview')); monitor.connect(); monitor.startRecorder('screen'); } catch (error) { monitor.update({ screen: false, screenTransmitting: false, message: error.message }); } };
  drawChat();
  chatWidget.mount(text => monitor.sendChat(text));
  chatWidget.updateConnection(monitor.status.connected);
  drawQuestion(); tick(); timer = setInterval(tick, 1000); poll = setInterval(sync, 5000); if (pending) submit(true);
}
function changed() { revision++; persist(); sync(); }
function move(delta) { current = Math.min(questions.length - 1, Math.max(0, current + delta)); persist(); drawQuestion(); $('question-title').focus(); }
function drawQuestion() {
  const q = questions[current];
  $('question-count').textContent = `QUESTION ${current + 1} OF ${questions.length}`; $('question-progress').style.width = `${(current + 1) * 100 / questions.length}%`;
  $('question-area').innerHTML = `<h2 id="question-title" tabindex="-1">${escape(q.text)}</h2><p class="question-hint">Select one answer below.</p><fieldset class="options"><legend class="sr-only">Answer options</legend>${q.options.map((option, index) => `<label class="option ${answers[q.id] === index ? 'selected' : ''}"><input type="radio" name="answer" value="${index}" ${answers[q.id] === index ? 'checked' : ''}><span class="option-letter">${'ABCD'[index]}</span><span>${escape(option)}</span></label>`).join('')}</fieldset>`;
  document.querySelectorAll('input[name="answer"]').forEach(input => input.onchange = () => { answers[q.id] = Number(input.value); changed(); drawQuestion(); document.querySelector(`input[value="${input.value}"]`).focus(); });
  $('palette').innerHTML = questions.map((item, i) => `<button class="palette-button ${answers[item.id] !== undefined ? 'answered' : ''} ${review.includes(item.id) ? 'review' : ''} ${i === current ? 'current' : ''}" aria-label="Question ${i + 1}, ${answers[item.id] !== undefined ? 'answered' : 'unanswered'}${review.includes(item.id) ? ', marked for review' : ''}" ${i === current ? 'aria-current="step"' : ''} data-index="${i}">${i + 1}</button>`).join('');
  document.querySelectorAll('[data-index]').forEach(button => button.onclick = () => { current = Number(button.dataset.index); persist(); drawQuestion(); });
  $('answered-count').textContent = `${Object.keys(answers).length}/${questions.length}`; $('mark-review').textContent = review.includes(q.id) ? '⚑ Remove review mark' : '⚑ Mark for review'; $('previous').disabled = current === 0; $('next').disabled = current === questions.length - 1; $('save-next').textContent = current === questions.length - 1 ? 'Save answer ✓' : 'Save & next →';
}
async function sync() {
  if (syncBusy || submitting || !exam?.startedAt || exam.submittedAt || location.pathname !== '/exam') return;
  syncBusy = true;
  try { await api('/exam/progress', { answers, review, revision, attemptId: exam.attemptId }); if ($('save-status')) $('save-status').textContent = '✓ All answers synced to the server'; }
  catch (error) { if (error.exam?.submittedAt) { exam = error.exam; monitor?.cleanup(); navigate('/complete'); } else if ($('save-status')) $('save-status').textContent = 'Saved on this device · Waiting to reconnect'; }
  finally { syncBusy = false; }
}
const formatTime = seconds => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
function tick() { const left = Math.max(0, Math.ceil((exam.deadline - Date.now() - serverOffset) / 1000)); if ($('timer')) { $('timer').textContent = formatTime(left); $('timer').classList.toggle('urgent', left <= 60); } if ($('stream-duration')) $('stream-duration').textContent = `${formatTime(monitor.status.startedAt ? Math.floor((Date.now() - monitor.status.startedAt) / 1000) : 0)} elapsed`; if (!left) submit(true); }
async function submit(automatic) {
  if (submitting) return; submitting = true; clearInterval(timer); clearInterval(poll); persist(true); monitor?.cleanup(); $('submit-dialog')?.close();
  try { const data = await api('/exam/submit', { answers, review, revision, attemptId: exam.attemptId }); exam = data.exam; try { localStorage.removeItem(key()); } catch {} submitting = false; navigate('/complete'); }
  catch (error) { shell(`<main class="page narrow"><section class="card completion"><span class="completion-icon">↻</span><h1>Submission pending</h1><p>${automatic ? 'The examination has ended.' : 'Your answers are saved on this device.'} Camera, screen sharing, and streaming have stopped.</p><p id="pending-error" role="alert">${escape(error.message)}</p><p>Keep this tab open. We’ll retry automatically when the server is available. The server accepts only answers synced before its deadline.</p><button class="primary" id="retry-submit">Retry submission</button></section></main>`); submitting = false; $('retry-submit').onclick = () => submit(true); poll = setInterval(() => submit(true), 10000); }
}
function complete() { monitor?.cleanup(); shell(`<main class="page narrow"><section class="card completion"><span class="completion-icon">✓</span><div class="eyebrow">ASSESSMENT COMPLETE</div><h1>You’re all done.</h1><p>Your examination has been submitted successfully.</p><div class="receipt"><div class="detail"><span>Candidate</span><b>${escape(me.candidate.name)}</b></div><div class="detail"><span>Examination</span><b>${escape(me.candidate.examId)}</b></div><div class="detail"><span>Answers received</span><b>${Object.keys(exam.answers).length} of ${questions.length}</b></div><div class="detail"><span>Submitted at</span><b>${escape(new Date(exam.submittedAt).toLocaleString())}</b></div></div><p class="good">Your camera, screen sharing, and monitoring connection are now off.</p><p>${exam.score ? `Score: ${exam.score.correct} / ${exam.score.total}` : "Your administrator will share any next steps."}</p><button id="back-to-assessments" class="secondary">Back to my assessments</button><button id="finish" class="primary">Sign out</button></section></main>`); $('finish').onclick = () => $('logout').click(); $('back-to-assessments').onclick = () => navigate('/assessments'); }
async function diagnostics() { shell(`<main class="page"><div class="eyebrow">DEVELOPMENT DIAGNOSTICS</div><h1>Transmission overview</h1><p>Live server counters for your candidate session. No video is stored.</p><div id="metrics" class="metrics"></div><p id="diagnostics-error" role="alert"></p></main>`); const update = async () => { try { const data = await api('/diagnostics'); const e = data.candidates[0]; $('metrics').innerHTML = e ? Object.entries({ 'Candidate ID': e.candidateId, 'Assigned proctor': e.proctorId, 'Connection': e.connected ? 'Connected' : 'Disconnected', 'Camera streaming': e.cameraStreaming ? 'Active' : 'Stopped', 'Screen streaming': e.screenStreaming ? 'Active' : 'Stopped', 'Total chunks': e.totalChunks, 'Total bytes': e.totalBytes.toLocaleString(), 'Average total bitrate': `${(e.averageBitrate / 1000).toFixed(1)} Kbps`, 'Camera bitrate': `${(e.cameraBitrate / 1000).toFixed(1)} Kbps`, 'Screen bitrate': `${(e.screenBitrate / 1000).toFixed(1)} Kbps`, 'Last chunk': e.lastChunkAt || 'Waiting', 'Stream elapsed': `${e.streamingDurationSeconds}s`, 'Reconnections': e.reconnectionCount, 'Active candidate connections': data.activeConnections, 'Camera generation': e.cameraGeneration || 'Waiting', 'Screen generation': e.screenGeneration || 'Waiting' }).map(([k, v]) => `<section class="card metric"><span>${escape(k)}</span><b>${escape(v)}</b></section>`).join('') : '<section class="card">No candidate connection yet. Run the system check to connect.</section>'; } catch (error) { if ($('diagnostics-error')) $('diagnostics-error').textContent = error.message; } }; await update(); poll = setInterval(update, 2000); }
async function loadMe() { me = await api('/me'); exam = me.exam; serverOffset = me.serverNow - Date.now(); questions = (await api('/questions')).questions; }
async function assessmentList() {
  monitor?.cleanup(); monitor = null; chatWidget?.unmount(); chatWidget = null; chatMessages = [];
  await showCandidateAssessments({ api, shell, launch: async id => {
    await api(`/assessments/${encodeURIComponent(id)}/select`, {});
    await loadMe(); current = 0; answers = {}; review = []; revision = 0;
    check = { browser: false, camera: false, permission: false, screen: false, internet: navigator.onLine, websocket: false, format: false };
    navigate('/instructions');
  } });
}
function render() {
  clearInterval(timer); clearInterval(poll);
  if (!me) return login();
  if (['/', '/assessments'].includes(location.pathname)) return assessmentList();
  if (exam.submittedAt && location.pathname !== '/diagnostics') return complete();
  if ((monitor?.activeExam && location.pathname !== '/exam') || !['/exam', '/system-check'].includes(location.pathname)) monitor?.cleanup();
  ({ '/instructions': instructions, '/system-check': systemCheck, '/exam': examPage, '/complete': () => exam.submittedAt ? complete() : navigate('/assessments'), '/diagnostics': diagnostics }[location.pathname] || assessmentList)();
}
window.addEventListener('popstate', render);
window.addEventListener('pagehide', () => monitor?.cleanup());
window.addEventListener('offline', () => { check.internet = false; updateChecks(); if ($('save-status')) $('save-status').textContent = 'Offline · Answers saved on this device'; });
window.addEventListener('online', () => { check.internet = true; updateChecks(); sync(); });
try { await loadMe(); render(); } catch (error) { if (error.status === 401) { me = null; history.replaceState({}, '', '/'); login(); } else { login(); $('login-error').textContent = error.message; } }

