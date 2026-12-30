import express from 'express';
import session from 'express-session';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { candidates as defaultCandidates, proctors as defaultProctors, publicCandidate, verifyPassword, video, screen } from './config.js';
import { SessionManager } from './session-manager.js';
import { createAssessments } from './assessments.js';
import { createProctorPortal } from './proctor.js';

export function createApp({ origin = process.env.APP_ORIGIN || 'http://localhost:3000', durationSeconds, diagnosticsLog = false, candidates = defaultCandidates, proctors = defaultProctors, assessmentDataFile } = {}) {
  candidates = new Map([...candidates].map(([key, value]) => [key, { ...value }]));
  const production = process.env.NODE_ENV === 'production';
  if (production && (!process.env.SESSION_SECRET || !origin.startsWith('https://'))) throw new Error('Production requires SESSION_SECRET and an HTTPS APP_ORIGIN. Replace the development memory session store before deployment.');
  const app = express();
  if (production) app.set('trust proxy', 1);
  app.disable('x-powered-by');
  const store = new session.MemoryStore();
  const sessionParser = session({ name: 'assessment.sid', secret: process.env.SESSION_SECRET || randomBytes(32).toString('hex'), resave: false, saveUninitialized: false, store, cookie: { httpOnly: true, sameSite: 'strict', secure: production, maxAge: 4 * 60 * 60 * 1000 } });
  const proctorSessionParser = session({ name: 'proctor.sid', secret: process.env.SESSION_SECRET || randomBytes(32).toString('hex'), resave: false, saveUninitialized: false, store, cookie: { httpOnly: true, sameSite: 'strict', secure: production, maxAge: 4 * 60 * 60 * 1000 } });
  const manager = new SessionManager();
  const attempts = new Map();
  const exams = new Map();
  const assessments = createAssessments({ candidates, proctors, exams, manager, dataFile: assessmentDataFile });
  app.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Permissions-Policy': 'camera=(self), microphone=(), display-capture=(self)', 'Content-Security-Policy': `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self' ${production ? 'wss:' : 'ws: wss:'}; frame-ancestors 'none'; base-uri 'self'; form-action 'self'` });
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method) && req.headers.origin !== origin) return res.status(403).json({ error: 'Invalid request origin.' });
    next();
  });
  app.use(express.json({ limit: '256kb' }), (req, res, next) => (req.path === '/proctor' || req.path.startsWith('/proctor/') || req.path.startsWith('/api/proctor/') ? proctorSessionParser : sessionParser)(req, res, next));
  const candidateFor = req => [...candidates.values()].find(c => c.id === req.session?.candidateId);
  const auth = (req, res, next) => candidateFor(req) ? next() : res.status(401).json({ error: 'Please sign in.' });
  function state(req) {
    const exam = assessments.currentState(candidateFor(req));
    if (exam.submittedAt) manager.closeSession(req.sessionID);
    return exam;
  }
  const attemptMatches = (req, exam) => req.body?.attemptId === exam.attemptId || (candidateFor(req).examId === 'EXAM001' && req.body?.attemptId === undefined);

  app.post('/api/login', (req, res, next) => {
    const key = req.ip;
    const record = attempts.get(key) || { count: 0, until: Date.now() + 60000 };
    if (record.until < Date.now()) { record.count = 0; record.until = Date.now() + 60000; }
    attempts.set(key, record);
    if (++record.count > 15) return res.status(429).json({ error: 'Too many attempts. Try again in one minute.' });
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || username.length > 100 || password.length > 256) return res.status(400).json({ error: 'Enter a valid username and password.' });
    const candidate = candidates.get(username);
    if (!verifyPassword(password, candidate) || !candidate) return res.status(401).json({ error: 'Invalid username or password.' });
    manager.closeSession(req.sessionID);
    req.session.regenerate(err => { if (err) return next(err); req.session.candidateId = candidate.id; req.session.save(err => err ? next(err) : res.json({ candidate: publicCandidate(candidate) })); });
  });
  app.post('/api/logout', auth, (req, res) => { manager.closeSession(req.sessionID); req.session.destroy(() => { res.clearCookie('assessment.sid'); res.json({ ok: true }); }); });
  app.get('/api/me', auth, (req, res) => res.json({ candidate: publicCandidate(candidateFor(req)), video, screen, exam: state(req), serverNow: Date.now() }));
  app.post('/api/consent', auth, (req, res) => { if (req.body?.consent !== true) return res.status(400).json({ error: 'Consent is required.' }); state(req).consent = true; res.json({ ok: true }); });
  app.get('/api/questions', auth, (req, res) => res.json({ questions: assessments.publicQuestions(candidateFor(req)) }));
  app.get('/api/assessments', auth, (req, res) => res.json({ assessments: assessments.candidateList(req.session.candidateId) }));
  app.post('/api/assessments/:id/select', auth, (req, res) => res.json(assessments.select(candidateFor(req), req.params.id)));
  app.post('/api/exam/start', auth, (req, res) => {
    const exam = state(req), entry = manager.candidates.get(req.session.candidateId);
    if (!attemptMatches(req, exam)) return res.status(409).json({ error: 'Assessment attempt changed. Return to My assessments and select it again.' });
    if (!exam.consent) return res.status(403).json({ error: 'Consent is required.' });
    if (exam.submittedAt) return res.status(409).json({ error: 'This examination has already been submitted.' });
    if (!entry?.registered || !entry.connected || entry.sessionId !== req.sessionID) return res.status(409).json({ error: 'Complete the WebSocket system check first.' });
    assessments.start(candidateFor(req), durationSeconds);
    res.json({ exam, serverNow: Date.now() });
  });
  function validateProgress(body, candidate) {
    const paper = assessments.publicQuestions(candidate), ids = new Set(paper.map(q => String(q.id)));
    return body && body.answers && typeof body.answers === 'object' && !Array.isArray(body.answers) && Object.keys(body.answers).length <= paper.length && Object.entries(body.answers).every(([k, v]) => ids.has(k) && Number.isInteger(v) && v >= 0 && v < paper.find(q => String(q.id) === k).options.length) && Array.isArray(body.review) && body.review.length <= paper.length && body.review.every(v => Number.isInteger(v) && ids.has(String(v))) && Number.isSafeInteger(body.revision) && body.revision >= 0;
  }
  app.post('/api/exam/progress', auth, (req, res) => {
    if (!validateProgress(req.body, candidateFor(req))) return res.status(400).json({ error: 'Invalid examination progress.' });
    const exam = state(req);
    if (!attemptMatches(req, exam)) return res.status(409).json({ error: 'Assessment attempt changed. Reload My assessments.' });
    if (!exam.startedAt || exam.submittedAt) return res.status(409).json({ error: 'Examination is not active.', exam });
    if (req.body.revision >= exam.revision) Object.assign(exam, { answers: req.body.answers, review: [...new Set(req.body.review)], revision: req.body.revision });
    assessments.persist();
    res.json({ exam });
  });
  app.post('/api/exam/submit', auth, (req, res) => {
    if (!validateProgress(req.body, candidateFor(req))) return res.status(400).json({ error: 'Invalid examination progress.' });
    const exam = state(req);
    if (!attemptMatches(req, exam)) return res.status(409).json({ error: 'Assessment attempt changed. Reload My assessments.' });
    if (!exam.startedAt) return res.status(409).json({ error: 'Examination has not started.' });
    if (!exam.submittedAt) { if (req.body.revision >= exam.revision) Object.assign(exam, { answers: req.body.answers, review: req.body.review, revision: req.body.revision }); exam.submittedAt = Date.now(); }
    assessments.finish(exam);
    manager.closeSession(req.sessionID);
    assessments.persist();
    res.json({ exam });
  });
  app.get('/healthz', (req, res) => res.json({ ok: true }));
  app.get('/api/diagnostics', auth, (req, res) => res.json(manager.diagnostics(req.session.candidateId)));
  const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
  const proctorPortal = createProctorPortal({ app, manager, candidates, proctors, exams, attempts, publicDir, assessments });
  app.get(['/', '/assessments', '/instructions', '/system-check', '/exam', '/complete', '/diagnostics'], (req, res) => {
    if (req.path !== '/' && !candidateFor(req)) return res.redirect('/');
    res.sendFile(publicDir + 'index.html');
  });
  app.use(express.static(publicDir, { index: false }));
  app.use((err, req, res, next) => { console.error('Request error:', err.message); res.status(err.status || 500).json({ error: err.status ? err.message : 'The server could not process this request.' }); });
  const server = createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 + 16, perMessageDeflate: false });
  server.on('upgrade', (req, socket, head) => {
    const reject = code => { socket.write(`HTTP/1.1 ${code} Rejected\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    if (!['/ws', '/ws/proctor'].includes(req.url) || req.headers.origin !== origin) return reject(403);
    const isProctor = req.url === '/ws/proctor';
    (isProctor ? proctorSessionParser : sessionParser)(req, { getHeader() {}, setHeader() {}, writeHead() {}, end() {} }, () => {
      const candidate = isProctor ? proctorPortal.proctorFor(req) : candidateFor(req);
      if (!candidate || new Date(req.session.cookie.expires) <= new Date()) return reject(401);
      const old = (isProctor ? manager.proctors : manager.candidates).get(candidate.id);
      if (old?.ws && old.ws.readyState !== WebSocket.CLOSED) return reject(409);
      wss.handleUpgrade(req, socket, head, ws => isProctor ? proctorPortal.handleConnection(ws, req, candidate) : wss.emit('connection', ws, req, candidate));
    });
  });
  wss.on('connection', (ws, req, candidate) => {
    let entry;
    try { entry = manager.registerCandidate(candidate, ws, req.sessionID); } catch (e) { ws.close(1008, e.message.slice(0, 100)); return; }
    ws.alive = true;
    const send = (type, data = {}) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type, ...data })); };
    const fail = message => { send('ERROR', { message }); ws.close(1008, message.slice(0, 100)); };
    const registrationTimeout = setTimeout(() => { if (!entry.registered) fail('Registration timed out.'); }, 10000);
    let rateWindow = Date.now(), rateBytes = 0;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('message', (data, binary) => {
      if (binary) {
        if (data.length < 2) return fail('Invalid binary media frame.');
        const streamKind = data[0] === 1 ? 'camera' : data[0] === 2 ? 'screen' : null;
        if (!streamKind) return fail('Unknown media stream kind.');
        const payload = data.subarray(1);
        const stream = entry.streams[streamKind];
        if (!entry.registered || !stream.streaming || state(req).submittedAt) return fail('No active recording stream.');
        if (Date.now() - rateWindow > 1000) { rateWindow = Date.now(); rateBytes = 0; }
        rateBytes += payload.length;
        if (rateBytes > 4 * 1024 * 1024) return fail('Stream rate limit exceeded.');
        const now = Date.now();
        entry.bytes += payload.length; entry.chunks++; entry.lastChunkAt = now; entry.firstChunkAt ??= now;
        stream.bytes += payload.length; stream.chunks++; stream.lastChunkAt = now; stream.firstChunkAt ??= now;
        manager.forward(entry, payload, true, streamKind); return;
      }
      if (data.length > 4096) return fail('Control message too large.');
      let msg; try { msg = JSON.parse(data.toString()); } catch { return fail('Invalid JSON.'); }
      if (!msg || typeof msg !== 'object') return fail('Invalid control event.');
      if (msg.candidateId && msg.candidateId !== candidate.id) return fail('Candidate identity mismatch.');
      if (msg.type === 'REGISTER_CANDIDATE') {
        entry.registered = true; clearTimeout(registrationTimeout);
        send('CONNECTION_ESTABLISHED', { candidateId: candidate.id, proctorId: candidate.proctorId });
        send('CHAT_HISTORY', { messages: manager.chatHistoryForCandidate(candidate.id, candidate.proctorId) });
        return;
      }
      if (!entry.registered) return fail('Register first.');
      switch (msg.type) {
        case 'CANDIDATE_STATUS':
          if (typeof msg.cameraActive !== 'boolean' || (msg.screenActive !== undefined && typeof msg.screenActive !== 'boolean')) return fail('Invalid camera or screen status.');
          entry.cameraActive = msg.cameraActive;
          if (msg.screenActive !== undefined) entry.screenActive = msg.screenActive;
          break;
        case 'HEARTBEAT': send('HEARTBEAT', { serverTime: Date.now() }); break;
        case 'EXAM_STARTED': if (!state(req).startedAt || state(req).submittedAt) return fail('Examination is not active.'); send('EXAM_STARTED'); break;
        case 'STREAM_STARTED': {
          const streamKind = msg.streamKind ?? 'camera';
          const streamConfig = streamKind === 'screen' ? screen : streamKind === 'camera' ? video : null;
          if (!streamConfig || !state(req).startedAt || state(req).submittedAt || !streamConfig.mimeTypes.includes(msg.mimeType) || typeof msg.generation !== 'string' || msg.generation.length > 80) return fail('Invalid stream initialization.');
          const stream = entry.streams[streamKind];
          stream.streaming = true; stream.generation = msg.generation; stream.generationStartedAt = Date.now();
          entry.streaming = entry.streams.camera.streaming || entry.streams.screen.streaming;
          if (streamKind === 'camera') { entry.generation = msg.generation; entry.generationStartedAt = stream.generationStartedAt; }
          manager.forward(entry, { type: 'STREAM_STARTED', streamKind, mimeType: msg.mimeType, generation: msg.generation }, false, streamKind);
          send('STREAM_STARTED', { streamKind, generation: msg.generation });
          break;
        }
        case 'STREAM_STOPPED': {
          const streamKind = msg.streamKind ?? 'camera';
          if (!['camera', 'screen'].includes(streamKind)) return fail('Invalid stream kind.');
          entry.streams[streamKind].streaming = false;
          entry.streaming = entry.streams.camera.streaming || entry.streams.screen.streaming;
          manager.forward(entry, { type: 'STREAM_STOPPED', streamKind }, false, streamKind);
          break;
        }
        case 'CHAT_MESSAGE': {
          const text = typeof msg.text === 'string' ? msg.text.trim() : '';
          if (!text || text.length > 1000) return fail('Chat message must be 1 to 1000 characters.');
          const record = manager.addChatMessage({
            proctorId: candidate.proctorId,
            candidateId: candidate.id,
            target: candidate.proctorId,
            scope: 'direct',
            senderRole: 'candidate',
            senderName: candidate.name,
            text,
          });
          send('CHAT_MESSAGE', { message: record });
          manager.sendChatToProctor(candidate.proctorId, record);
          break;
        }
        case 'EXAM_SUBMITTED': if (!state(req).submittedAt) return fail('Submit examination through the API first.'); ws.close(1000, 'Exam submitted'); break;
        default: fail('Unknown control event.');
      }
    });
    ws.on('error', () => {});
    ws.on('close', () => {
      clearTimeout(registrationTimeout);
      if (entry.ws === ws) {
        entry.connected = false; entry.streaming = false; entry.ws = null;
        for (const streamKind of ['camera', 'screen']) {
          if (entry.streams[streamKind].streaming) {
            entry.streams[streamKind].streaming = false;
            manager.forward(entry, { type: 'STREAM_STOPPED', streamKind }, false, streamKind);
          }
        }
      }
    });
  });
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false; ws.ping();
    }
    for (const entry of manager.candidates.values()) if (entry.connected) store.get(entry.sessionId, (err, sess) => {
      if (err || !sess || new Date(sess.cookie.expires) <= new Date()) entry.ws?.close(1008, 'Session expired');
      const exam = exams.get(entry.id);
      if (exam?.deadline && Date.now() >= exam.deadline) { assessments.expire(exam); entry.ws?.close(1000, 'Exam time expired'); }
    });
    for (const entry of manager.proctors.values()) store.get(entry.sessionId, (err, sess) => {
      if (err || !sess || new Date(sess.cookie.expires) <= new Date()) entry.ws?.close(1008, 'Session expired');
    });
    for (const [key, value] of attempts) if (value.until < Date.now()) attempts.delete(key);
    // MemoryStore.all() also evicts expired development sessions.
    store.all(() => {});
  }, 10000);
  const logTimer = diagnosticsLog && setInterval(() => { if (manager.candidates.size) console.log('[stream diagnostics]', JSON.stringify(manager.diagnostics())); }, 15000);
  const close = () => new Promise(resolve => { clearInterval(heartbeat); clearInterval(logTimer); for (const ws of wss.clients) ws.terminate(); wss.close(); server.close(resolve); server.closeAllConnections(); });
  return { app, server, manager, exams, close };
}
