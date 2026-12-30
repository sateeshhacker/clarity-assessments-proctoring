import { WebSocket } from 'ws';
import { verifyPassword, publicCandidate } from './config.js';

// Monitoring is assignment-scoped; assessment management never exposes answers or credentials.
export function createProctorPortal({ app, manager, candidates, proctors, exams, attempts, publicDir, assessments }) {
  const proctorFor = req => [...proctors.values()].find(p => p.id === req.session?.proctorId);
  const auth = (req, res, next) => proctorFor(req) ? next() : res.status(401).json({ error: 'Please sign in as a proctor.' });
  const assigned = id => [...candidates.values()].filter(c => c.proctorId === id);
  for (const proctor of proctors.values()) if (assigned(proctor.id).length > 10) throw new Error(`At most 10 candidates can be assigned to ${proctor.id}.`);

  function snapshot(id) {
    const metrics = new Map(manager.diagnostics().candidates.map(c => [c.candidateId, c]));
    return assigned(id).map(candidate => {
      const entry = manager.candidates.get(candidate.id);
      const exam = exams.get(candidate.id);
      const expired = !!exam?.deadline && Date.now() >= exam.deadline;
      return {
        candidateId: candidate.id, name: candidate.name, examId: candidate.examId,
        examName: candidate.examName, proctorId: id,
        connected: false, streaming: false, totalChunks: 0, totalBytes: 0,
        averageBitrate: 0, lastChunkAt: null, streamingDurationSeconds: 0, reconnectionCount: 0,
        ...metrics.get(candidate.id),
        cameraActive: entry?.connected ? entry.cameraActive : null,
        screenActive: entry?.connected ? entry.screenActive : null,
        stalled: !!entry?.streams.camera.streaming && Date.now() - Math.max(entry.streams.camera.lastChunkAt || 0, entry.streams.camera.generationStartedAt || 0) > 8000,
        screenStalled: !!entry?.streams.screen.streaming && Date.now() - Math.max(entry.streams.screen.lastChunkAt || 0, entry.streams.screen.generationStartedAt || 0) > 8000,
        examStatus: exam?.submittedAt || expired ? 'Submitted' : exam?.startedAt ? 'In progress' : 'Not started',
        deadline: exam?.deadline || null, submittedAt: exam?.submittedAt || (expired ? exam.deadline : null),
      };
    });
  }

  app.post('/api/proctor/login', (req, res, next) => {
    const key = `proctor:${req.ip}`;
    const record = attempts.get(key) || { count: 0, until: Date.now() + 60000 };
    if (record.until < Date.now()) { record.count = 0; record.until = Date.now() + 60000; }
    attempts.set(key, record);
    if (++record.count > 15) return res.status(429).json({ error: 'Too many attempts. Try again in one minute.' });
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || username.length > 100 || password.length > 256) return res.status(400).json({ error: 'Enter a valid username and password.' });
    const account = proctors.get(username);
    if (!verifyPassword(password, account) || !account) return res.status(401).json({ error: 'Invalid username or password.' });
    manager.closeSession(req.sessionID);
    req.session.regenerate(err => {
      if (err) return next(err);
      req.session.proctorId = account.id;
      req.session.save(err => err ? next(err) : res.json({ proctor: publicCandidate(account) }));
    });
  });
  app.get('/api/proctor/assessments', auth, (req, res) => res.json(assessments.list(proctorFor(req).id)));
  const manage = action => (req, res, next) => {
    try { res.json(action(req, proctorFor(req).id)); }
    catch (error) { if (error.status) res.status(error.status).json({ error: error.message }); else next(error); }
  };
  app.post('/api/proctor/assessments', auth, manage((req, actor) => assessments.create(req.body, actor)));
  app.post('/api/proctor/assessments/:id/enrollment', auth, manage((req, actor) => assessments.enroll(req.params.id, req.body, actor)));
  app.get('/api/proctor/assessments/:id/paper', auth, manage((req, actor) => assessments.paper(req.params.id, actor)));
  app.post('/api/proctor/assessments/:id/paper', auth, manage((req, actor) => assessments.savePaper(req.params.id, req.body, actor)));
  app.post('/api/proctor/assessments/:id/publish', auth, manage((req, actor) => assessments.publish(req.params.id, actor)));
  app.get('/api/proctor/me', auth, (req, res) => res.json({ proctor: publicCandidate(proctorFor(req)), maxCandidates: 10 }));
  app.get('/api/proctor/candidates', auth, (req, res) => res.json({ candidates: snapshot(proctorFor(req).id), serverNow: Date.now() }));
  app.post('/api/proctor/logout', auth, (req, res) => {
    manager.closeSession(req.sessionID);
    req.session.destroy(() => { res.clearCookie('proctor.sid'); res.json({ ok: true }); });
  });
  app.get(['/proctor', '/proctor/login'], (req, res) => {
    if (req.path === '/proctor' && !proctorFor(req)) return res.redirect('/proctor/login');
    res.sendFile(publicDir + 'proctor.html');
  });

  function handleConnection(ws, req, account) {
    let proctor;
    try { proctor = manager.registerProctor(account.id, ws, req.sessionID); }
    catch { ws.close(1008, 'Proctor already has an active dashboard.'); return; }
    ws.alive = true;
    const send = (type, data = {}) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > 2 * 1048576) { ws.close(1013, 'Slow receiver'); return; }
      ws.send(JSON.stringify({ type, ...data }));
    };
    const fail = message => { send('ERROR', { message }); ws.close(1008, message); };
    const status = () => send('CANDIDATE_SNAPSHOT', { candidates: snapshot(account.id), serverNow: Date.now() });
    const allowed = { has: id => assigned(account.id).some(c => c.id === id), [Symbol.iterator]: function* () { yield* assigned(account.id).map(c => c.id); } };
    const validSelection = ids => Array.isArray(ids) && ids.length <= 10 && new Set(ids).size === ids.length && ids.every(id => typeof id === 'string' && allowed.has(id));
    const timeout = setTimeout(() => { if (!proctor.registered) fail('Registration timed out.'); }, 10000);
    let rateStart = Date.now(), rateCount = 0;
    const interval = setInterval(() => { if (proctor.registered) status(); }, 2000);
    ws.on('pong', () => { ws.alive = true; });
    ws.on('message', (data, binary) => {
      if (Date.now() - rateStart > 1000) { rateStart = Date.now(); rateCount = 0; }
      if (++rateCount > 30) return fail('Too many control messages.');
      if (binary || data.length > 4096) return fail('Only bounded JSON control messages are allowed.');
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return fail('Invalid JSON.'); }
      if (!msg || typeof msg !== 'object' || (msg.proctorId && msg.proctorId !== account.id)) return fail('Proctor identity mismatch.');
      if (msg.type === 'REGISTER_PROCTOR') {
        if (proctor.registered) return fail('Already registered.');
        const ids = msg.candidateIds ?? [...allowed];
        const screenIds = msg.screenCandidateIds ?? ids;
        if (!validSelection(ids) || !validSelection(screenIds)) return fail('Candidate selection is not authorized.');
        proctor.registered = true; clearTimeout(timeout);
        send('PROCTOR_CONNECTED', { proctorId: account.id, maxCandidates: 10 });
        send('CHAT_HISTORY', { messages: manager.chatHistoryForProctor(account.id) });
        status();
        manager.setSubscriptions(proctor, ids, screenIds);
        send('SUBSCRIPTIONS_UPDATED', { candidateIds: [...proctor.selected], screenCandidateIds: [...proctor.screenSelected] });
        return;
      }
      if (!proctor.registered) return fail('Register first.');
      switch (msg.type) {
        case 'HEARTBEAT': send('HEARTBEAT', { serverTime: Date.now() }); break;
        case 'SUBSCRIBE_CANDIDATES': {
          const screenIds = msg.screenCandidateIds ?? msg.candidateIds;
          if (!validSelection(msg.candidateIds) || !validSelection(screenIds)) return fail('Candidate selection is not authorized.');
          manager.setSubscriptions(proctor, msg.candidateIds, screenIds);
          send('SUBSCRIPTIONS_UPDATED', { candidateIds: [...proctor.selected], screenCandidateIds: [...proctor.screenSelected] }); break;
        }
        case 'REQUEST_STREAM_RESTART':
          if (!allowed.has(msg.candidateId) || !proctor.selected.has(msg.candidateId)) return fail('Candidate selection is not authorized.');
          if (msg.streamKind !== undefined && !['camera', 'screen'].includes(msg.streamKind)) return fail('Invalid stream kind.');
          send('RESTART_REQUESTED', { candidateId: msg.candidateId, streamKind: msg.streamKind, requested: manager.requestRestart(proctor, msg.candidateId, msg.streamKind) }); break;
        case 'CHAT_MESSAGE': {
          const text = typeof msg.text === 'string' ? msg.text.trim() : '';
          if (!text || text.length > 1000) return fail('Chat message must be 1 to 1000 characters.');
          const target = msg.target;
          if (target !== 'all' && !allowed.has(target)) return fail('Candidate chat target is not authorized.');
          const record = manager.addChatMessage({
            proctorId: account.id,
            candidateId: target === 'all' ? null : target,
            target,
            scope: target === 'all' ? 'all' : 'direct',
            senderRole: 'proctor',
            senderName: account.name,
            text,
          });
          send('CHAT_MESSAGE', { message: record });
          if (target === 'all') {
            for (const candidateId of allowed) manager.sendChatToCandidate(candidateId, record);
          } else {
            manager.sendChatToCandidate(target, record);
          }
          break;
        }
        default: fail('Unknown proctor control event.');
      }
    });
    ws.on('error', () => {});
    ws.on('close', () => {
      clearTimeout(timeout); clearInterval(interval);
      if (manager.proctors.get(account.id) === proctor) manager.proctors.delete(account.id);
    });
  }
  return { proctorFor, handleConnection };
}
