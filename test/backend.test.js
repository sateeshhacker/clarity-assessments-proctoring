import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { createApp } from '../server/app.js';
import { SessionManager } from '../server/session-manager.js';
let runtime, base, cookie;
before(async () => { runtime = createApp({ origin: 'http://localhost:3000', durationSeconds: 1 }); runtime.server.listen(0, '127.0.0.1'); await once(runtime.server, 'listening'); base = `http://127.0.0.1:${runtime.server.address().port}`; });
after(async () => runtime.close());
async function request(path, body, authenticated = true, origin = 'http://localhost:3000') { return fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { Origin: origin, ...(cookie && authenticated ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' }); }
function socket(headers = {}) { const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws', { headers: { Origin: 'http://localhost:3000', Cookie: cookie, ...headers } }); ws.on('error', () => {}); return ws; }
async function rejectSocket(headers, expected) { const ws = socket(headers); const response = await new Promise(resolve => ws.on('unexpected-response', (req, res) => { res.resume(); ws.terminate(); resolve(res); })); assert.equal(response.statusCode, expected); }
test('Protected pages and APIs reject unauthenticated access', async () => { assert.equal((await request('/healthz', undefined, false)).status, 200); assert.equal((await request('/exam', undefined, false)).status, 302); assert.equal((await request('/api/me', undefined, false)).status, 401); });
test('Invalid credentials and untrusted origins are rejected', async () => { assert.equal((await request('/api/login', { username: 'candidate01', password: 'wrong' }, false)).status, 401); assert.equal((await request('/api/login', {}, false, 'https://untrusted.example')).status, 403); });
test('Valid login creates a protected session and never returns the password', async () => { const response = await request('/api/login', { username: 'candidate01', password: 'Candidate@123' }, false); assert.equal(response.status, 200); cookie = response.headers.get('set-cookie').split(';')[0]; assert.match(response.headers.get('set-cookie'), /HttpOnly/); const text = await response.text(); assert.ok(!text.includes('Candidate@123')); assert.ok(!text.includes('passwordHash')); assert.equal((await request('/api/me')).status, 200); });
test('WebSockets reject missing authentication and wrong origins', async () => { await rejectSocket({ Cookie: '' }, 401); await rejectSocket({ Origin: 'https://untrusted.example' }, 403); });
test('Consent and authenticated WebSocket registration are required to start', async () => { assert.equal((await request('/api/exam/start', {})).status, 403); assert.equal((await request('/api/consent', { consent: false })).status, 400); assert.equal((await request('/api/consent', { consent: true })).status, 200); assert.equal((await request('/api/exam/start', {})).status, 409); });
test('Authenticated identity cannot be replaced by a client candidate ID', async () => { const ws = socket(); await once(ws, 'open'); const message = once(ws, 'message'); ws.send(JSON.stringify({ type: 'REGISTER_CANDIDATE', candidateId: 'CAND999' })); assert.equal(JSON.parse((await message)[0]).type, 'ERROR'); await once(ws, 'close'); });
test('Duplicate connections, progress validation, heartbeat and automatic expiry', async () => {
  const ws = socket(); await once(ws, 'open'); let message = once(ws, 'message'); ws.send(JSON.stringify({ type: 'REGISTER_CANDIDATE' })); assert.equal(JSON.parse((await message)[0]).candidateId, 'CAND001');
  await rejectSocket({}, 409);
  message = once(ws, 'message'); ws.send(JSON.stringify({ type: 'HEARTBEAT' })); assert.equal(JSON.parse((await message)[0]).type, 'HEARTBEAT');
  assert.equal((await request('/api/exam/start', {})).status, 200);
  assert.equal((await request('/api/exam/progress', { answers: { 99: 0 }, review: [], revision: 1 })).status, 400);
  assert.equal((await request('/api/exam/progress', { answers: { 1: 2 }, review: [1], revision: 2 })).status, 200);
  await request('/api/exam/progress', { answers: {}, review: [], revision: 1 });
  assert.equal((await (await request('/api/me')).json()).exam.answers['1'], 2);
  await new Promise(resolve => setTimeout(resolve, 1100));
  const me = await (await request('/api/me')).json(); assert.ok(me.exam.submittedAt); assert.equal(me.exam.submittedAt, me.exam.deadline);
  const submit = await (await request('/api/exam/submit', { answers: { 2: 0 }, review: [], revision: 3 })).json(); assert.deepEqual(submit.exam.answers, { 1: 2 });
  if (ws.readyState !== WebSocket.CLOSED) await once(ws, 'close');
});
test('Diagnostics expose actual counters and no recordings', async () => { const data = await (await request('/api/diagnostics')).json(); assert.equal(data.activeConnections, 0); assert.equal(data.candidates[0].totalBytes, 0); assert.equal(data.candidates[0].totalChunks, 0); assert.ok(data.candidates[0].reconnectionCount >= 1); assert.ok(!JSON.stringify(data).includes('password')); });
test('Logout invalidates HTTP and WebSocket access', async () => { assert.equal((await request('/api/logout', {})).status, 200); assert.equal((await request('/api/me')).status, 401); await rejectSocket({}, 401); });
test('Session manager limits each proctor to ten candidates', () => { const manager = new SessionManager(); for (let i = 0; i < 10; i++) manager.registerCandidate({ id: `test-${i}`, proctorId: 'test-proctor' }, { readyState: WebSocket.OPEN }, 'test'); assert.throws(() => manager.registerCandidate({ id: 'extra', proctorId: 'test-proctor' }, { readyState: WebSocket.OPEN }, 'test'), /capacity/); assert.equal(manager.proctors.size, 0); });
