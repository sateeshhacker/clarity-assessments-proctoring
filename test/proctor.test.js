import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { createApp } from '../server/app.js';
import { candidates as defaults, proctors as defaultProctors } from '../server/config.js';
import { SessionManager } from '../server/session-manager.js';

const candidates = new Map(defaults);
candidates.set('unassigned', { ...defaults.get('candidate01'), id: 'OTHER001', username: 'unassigned', proctorId: 'PROCTOR002' });
let runtime, base, candidateCookie, proctorCookie;
const origin = 'http://localhost:3000';
before(async () => {
  runtime = createApp({ origin, candidates });
  runtime.server.listen(0, '127.0.0.1'); await once(runtime.server, 'listening');
  base = `http://127.0.0.1:${runtime.server.address().port}`;
});
after(async () => runtime.close());

async function request(path, body, cookie = '', requestOrigin = origin) {
  return fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { Origin: requestOrigin, Cookie: cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
}
function socket(cookie = proctorCookie, path = '/ws/proctor', requestOrigin = origin) {
  const ws = new WebSocket(base.replace('http:', 'ws:') + path, { headers: { Cookie: cookie || '', Origin: requestOrigin } });
  ws.on('error', () => {}); return ws;
}
async function rejected(cookie, path, code, requestOrigin) {
  const ws = socket(cookie, path, requestOrigin);
  const actual = await new Promise(resolve => ws.on('unexpected-response', (req, res) => { res.resume(); ws.terminate(); resolve(res.statusCode); }));
  assert.equal(actual, code);
}
function message(ws, type) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { ws.off('message', listener); reject(new Error(`Timed out waiting for ${type}`)); }, 3000);
    const listener = (data, binary) => {
      if (binary) return;
      const parsed = JSON.parse(data);
      if (parsed.type === type) { clearTimeout(timeout); ws.off('message', listener); resolve(parsed); }
    };
    ws.on('message', listener);
  });
}
async function register() {
  const ws = socket(); await once(ws, 'open');
  const ready = message(ws, 'SUBSCRIPTIONS_UPDATED'); ws.send(JSON.stringify({ type: 'REGISTER_PROCTOR' })); await ready; return ws;
}
async function close(ws) { const done = once(ws, 'close'); ws.close(); await done; }

test('Proctor routes require authentication and origin-checked login', async () => {
  assert.equal((await request('/proctor')).status, 302);
  assert.equal((await request('/api/proctor/candidates')).status, 401);
  assert.equal((await request('/api/proctor/login', { username: 'proctor01', password: 'wrong' })).status, 401);
  assert.equal((await request('/api/proctor/login', {}, '', 'https://other.example')).status, 403);
});

test('Separate proctor and candidate cookies preserve strict role separation', async () => {
  const login = await request('/api/proctor/login', { username: 'proctor01', password: 'Proctor@123' });
  assert.equal(login.status, 200); proctorCookie = login.headers.get('set-cookie').split(';')[0];
  assert.match(proctorCookie, /^proctor.sid=/);
  assert.match(login.headers.get('set-cookie'), /HttpOnly/);
  const data = await login.json(); assert.equal(data.proctor.id, 'PROCTOR001'); assert.equal(data.proctor.passwordHash, undefined);
  const candidateLogin = await request('/api/login', { username: 'candidate01', password: 'Candidate@123' });
  candidateCookie = candidateLogin.headers.get('set-cookie').split(';')[0];
  assert.equal((await request('/api/me', undefined, proctorCookie)).status, 401);
  assert.equal((await request('/api/proctor/me', undefined, candidateCookie)).status, 401);
  const both = candidateCookie + '; ' + proctorCookie;
  assert.equal((await request('/api/me', undefined, both)).status, 200);
  assert.equal((await request('/api/proctor/me', undefined, both)).status, 200);
});

test('Roster contains only assigned candidates including offline candidates', async () => {
  const data = await (await request('/api/proctor/candidates', undefined, proctorCookie)).json();
  const expectedIds = Array.from({ length: 10 }, (_, i) => `CAND${String(i + 1).padStart(3, '0')}`);
  assert.deepEqual(data.candidates.map(c => c.candidateId), expectedIds);
  assert.ok(!data.candidates.some(c => c.candidateId === 'OTHER001'));
  assert.equal(data.candidates[0].connected, false);
  assert.equal(data.candidates[0].cameraActive, null);
  assert.equal(data.candidates[0].examStatus, 'Not started');
  assert.equal(data.candidates[0].passwordHash, undefined);
  assert.equal(data.candidates[0].answers, undefined);
});

test('WebSocket authentication rejects wrong roles, origin and duplicate viewers', async () => {
  await rejected('', '/ws/proctor', 401);
  await rejected(candidateCookie, '/ws/proctor', 401);
  await rejected(proctorCookie, '/ws', 401);
  await rejected(proctorCookie, '/ws/proctor', 403, 'https://other.example');
  const ws = await register(); await rejected(proctorCookie, '/ws/proctor', 409); await close(ws);
});

test('Proctor cannot spoof identity or subscribe to an unassigned candidate', async () => {
  let ws = socket(); await once(ws, 'open');
  let error = message(ws, 'ERROR'), closed = once(ws, 'close');
  ws.send(JSON.stringify({ type: 'REGISTER_PROCTOR', proctorId: 'PROCTOR002' }));
  assert.match((await error).message, /identity/); await closed;
  ws = await register(); error = message(ws, 'ERROR'); closed = once(ws, 'close');
  ws.send(JSON.stringify({ type: 'SUBSCRIBE_CANDIDATES', candidateIds: ['OTHER001'] }));
  assert.match((await error).message, /authorized/); await closed;
});

test('Viewer heartbeat, selective subscriptions and authorized restart requests', async () => {
  const ws = await register();
  let result = message(ws, 'HEARTBEAT'); ws.send(JSON.stringify({ type: 'HEARTBEAT' })); assert.ok((await result).serverTime);
  result = message(ws, 'SUBSCRIPTIONS_UPDATED'); ws.send(JSON.stringify({ type: 'SUBSCRIBE_CANDIDATES', candidateIds: [] })); assert.deepEqual((await result).candidateIds, []);
  result = message(ws, 'ERROR'); const closed = once(ws, 'close');
  ws.send(JSON.stringify({ type: 'REQUEST_STREAM_RESTART', candidateId: 'CAND001' })); assert.match((await result).message, /authorized/); await closed;
});

test('A late viewer requests fresh initialization and receives camera and screen status', async () => {
  const candidate = socket(candidateCookie, '/ws'); await once(candidate, 'open');
  let ready = message(candidate, 'CONNECTION_ESTABLISHED'); candidate.send(JSON.stringify({ type: 'REGISTER_CANDIDATE' })); await ready;
  await request('/api/consent', { consent: true }, candidateCookie);
  await request('/api/exam/start', {}, candidateCookie);
  candidate.send(JSON.stringify({ type: 'CANDIDATE_STATUS', cameraActive: true, screenActive: true }));
  ready = message(candidate, 'STREAM_STARTED'); candidate.send(JSON.stringify({ type: 'STREAM_STARTED', streamKind: 'camera', mimeType: 'video/webm;codecs=vp8', generation: 'first-cam' })); await ready;
  ready = message(candidate, 'STREAM_STARTED'); candidate.send(JSON.stringify({ type: 'STREAM_STARTED', streamKind: 'screen', mimeType: 'video/webm;codecs=vp8', generation: 'first-scr' })); await ready;
  const restarts = [];
  candidate.on('message', data => { const m = JSON.parse(data); if (m.type === 'RESTART_STREAM') restarts.push(m.streamKind); });
  const viewer = await register();
  await new Promise(r => setTimeout(r, 100));
  assert.deepEqual(restarts.sort(), ['camera', 'screen']);
  assert.equal(runtime.manager.proctors.get('PROCTOR001').generations.has('CAND001:camera'), false);
  assert.equal(runtime.manager.proctors.get('PROCTOR001').generations.has('CAND001:screen'), false);
  let stream = message(viewer, 'STREAM_STARTED');
  candidate.send(JSON.stringify({ type: 'STREAM_STARTED', streamKind: 'camera', mimeType: 'video/webm;codecs=vp8', generation: 'fresh-cam' }));
  assert.equal((await stream).generation, 'fresh-cam');
  stream = message(viewer, 'STREAM_STARTED');
  candidate.send(JSON.stringify({ type: 'STREAM_STARTED', streamKind: 'screen', mimeType: 'video/webm;codecs=vp8', generation: 'fresh-scr' }));
  assert.equal((await stream).generation, 'fresh-scr');
  assert.equal(runtime.manager.proctors.get('PROCTOR001').generations.get('CAND001:camera'), 'fresh-cam');
  assert.equal(runtime.manager.proctors.get('PROCTOR001').generations.get('CAND001:screen'), 'fresh-scr');
  const roster = await (await request('/api/proctor/candidates', undefined, proctorCookie)).json();
  assert.equal(roster.candidates[0].cameraActive, true);
  assert.equal(roster.candidates[0].screenActive, true);
  assert.equal(roster.candidates[0].totalBytes, 0); // No synthetic video is used by protocol tests.
  await close(viewer); assert.equal(candidate.readyState, WebSocket.OPEN);
  await close(candidate);
});

test('Two-way chat supports candidate messages, broadcasts, individual replies, and history', async () => {
  const c1 = socket(candidateCookie, '/ws'); await once(c1, 'open');
  let c1Ready = message(c1, 'CONNECTION_ESTABLISHED'); c1.send(JSON.stringify({ type: 'REGISTER_CANDIDATE' })); await c1Ready;
  const cand2Login = await request('/api/login', { username: 'candidate02', password: 'Candidate@123' });
  const cand2Cookie = cand2Login.headers.get('set-cookie').split(';')[0];
  const c2 = socket(cand2Cookie, '/ws'); await once(c2, 'open');
  let c2Ready = message(c2, 'CONNECTION_ESTABLISHED'); c2.send(JSON.stringify({ type: 'REGISTER_CANDIDATE' })); await c2Ready;
  const viewer = await register();

  const proctorGot = message(viewer, 'CHAT_MESSAGE');
  const c1Echo = message(c1, 'CHAT_MESSAGE');
  c1.send(JSON.stringify({ type: 'CHAT_MESSAGE', text: 'Hello proctor' }));
  assert.equal((await proctorGot).message.candidateId, 'CAND001');
  assert.equal((await c1Echo).message.text, 'Hello proctor');

  const c1GotBroadcast = message(c1, 'CHAT_MESSAGE');
  const c2GotBroadcast = message(c2, 'CHAT_MESSAGE');
  viewer.send(JSON.stringify({ type: 'CHAT_MESSAGE', target: 'all', text: 'Check instructions' }));
  assert.equal((await c1GotBroadcast).message.scope, 'all');
  assert.equal((await c2GotBroadcast).message.text, 'Check instructions');

  const c1GotDirect = message(c1, 'CHAT_MESSAGE');
  let c2ReceivedDirect = false;
  const c2Spy = data => { if (JSON.parse(data).type === 'CHAT_MESSAGE') c2ReceivedDirect = true; };
  c2.on('message', c2Spy);
  viewer.send(JSON.stringify({ type: 'CHAT_MESSAGE', target: 'CAND001', text: 'Direct reply to 01' }));
  assert.equal((await c1GotDirect).message.text, 'Direct reply to 01');
  await new Promise(r => setTimeout(r, 50));
  assert.equal(c2ReceivedDirect, false);
  c2.off('message', c2Spy);

  const err = message(viewer, 'ERROR'), closed = once(viewer, 'close');
  viewer.send(JSON.stringify({ type: 'CHAT_MESSAGE', target: 'OTHER001', text: 'Unauthorized' }));
  assert.match((await err).message, /authorized/);
  await closed;

  await close(c1); await close(c2);
  const c1Re = socket(candidateCookie, '/ws'); await once(c1Re, 'open');
  const history = message(c1Re, 'CHAT_HISTORY'); c1Re.send(JSON.stringify({ type: 'REGISTER_CANDIDATE' }));
  const histMsgs = (await history).messages;
  assert.ok(histMsgs.some(m => m.text === 'Hello proctor'));
  assert.ok(histMsgs.some(m => m.text === 'Check instructions'));
  assert.ok(histMsgs.some(m => m.text === 'Direct reply to 01'));
  await close(c1Re);
});

test('Proctor logout closes viewer and invalidates cookie without logging out candidate', async () => {
  const ws = await register(); const closed = once(ws, 'close');
  assert.equal((await request('/api/proctor/logout', {}, proctorCookie)).status, 200); await closed;
  assert.equal((await request('/api/proctor/me', undefined, proctorCookie)).status, 401);
  assert.equal((await request('/api/me', undefined, candidateCookie)).status, 200);
  await rejected(proctorCookie, '/ws/proctor', 401);
});

test('Configuration rejects more than ten assigned candidates', () => {
  const accounts = new Map(Array.from({ length: 11 }, (_, i) => [`candidate${i}`, { ...defaults.get('candidate01'), id: `C${i}` }]));
  assert.throws(() => createApp({ candidates: accounts, proctors: defaultProctors }), /At most 10/);
});

test('Slow viewer is disconnected without affecting the candidate transport', () => {
  const manager = new SessionManager(); let closeCode;
  const source = { readyState: WebSocket.OPEN };
  const candidate = manager.registerCandidate({ id: 'C', proctorId: 'P' }, source, 'candidate-session');
  const viewer = manager.registerProctor('P', { readyState: WebSocket.OPEN, bufferedAmount: 3 * 1048576, close(code) { closeCode = code; } }, 'viewer-session');
  viewer.registered = true; viewer.selected.add('C');
  manager.forward(candidate, { type: 'STREAM_STARTED', generation: 'generation' });
  assert.equal(closeCode, 1013); assert.equal(candidate.ws, source); assert.equal(candidate.connected, true);
});
