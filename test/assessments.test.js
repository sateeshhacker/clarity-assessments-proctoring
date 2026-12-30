import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { createApp } from '../server/app.js';
import { createAssessments } from '../server/assessments.js';
import { candidates, proctors } from '../server/config.js';
import { questions } from '../server/questions.js';
import { SessionManager } from '../server/session-manager.js';

function message(ws, type) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { ws.off('message', receive); reject(new Error(`Missing ${type}`)); }, 3000);
    function receive(data, binary) { if (!binary) { const msg = JSON.parse(data); if (msg.type === type) { clearTimeout(timeout); ws.off('message', receive); resolve(msg); } } }
    ws.on('message', receive);
  });
}

test('Assessment enrollment, assignment isolation, active-exam protection and persistence', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'assessment-test-'));
  const dataFile = join(directory, 'assessments.json');
  const origin = 'http://localhost:3000';
  let runtime = createApp({ origin, assessmentDataFile: dataFile });
  async function listen() { runtime.server.listen(0, '127.0.0.1'); await once(runtime.server, 'listening'); }
  await listen();
  const request = (path, body, cookie = '', requestOrigin = origin) => fetch(`http://127.0.0.1:${runtime.server.address().port}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Origin: requestOrigin, Cookie: cookie, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const login = async (username, proctor = true) => {
    const res = await request(proctor ? '/api/proctor/login' : '/api/login', { username, password: proctor ? 'Proctor@123' : 'Candidate@123' });
    assert.equal(res.status, 200); return res.headers.get('set-cookie').split(';')[0];
  };
  const socket = async (cookie, proctor = true) => {
    const ws = new WebSocket(`ws://127.0.0.1:${runtime.server.address().port}${proctor ? '/ws/proctor' : '/ws'}`, { headers: { Origin: origin, Cookie: cookie } });
    await once(ws, 'open'); return ws;
  };
  const cookies = [await login('proctor01'), await login('proctor02'), await login('proctor03')];
  const candidateCookie = await login('candidate01', false);
  let draft, assignments;
  const paper = { maxAttempts: 2, questions: questions.map(q => ({ ...q, correctAnswer: 0 })) };
  try {
    await t.test('Management is authenticated, origin checked, validates inputs and protects draft ownership', async () => {
      assert.equal((await request('/api/proctor/assessments')).status, 401);
      assert.equal((await request('/api/proctor/assessments', {}, candidateCookie)).status, 401);
      assert.equal((await request('/api/proctor/assessments', {}, cookies[0], 'https://other.example')).status, 403);
      assert.equal((await request('/api/proctor/assessments', { name: 'Bad', durationMinutes: 0 }, cookies[0])).status, 400);
      draft = await (await request('/api/proctor/assessments', { name: 'Graduate assessment', durationMinutes: 45 }, cookies[0])).json();
      assert.equal(draft.status, 'draft');
      assert.equal((await request(`/api/proctor/assessments/${draft.id}/enrollment`, { candidateIds: ['CAND001'] }, cookies[1])).status, 403);
      assert.equal((await request(`/api/proctor/assessments/${draft.id}/enrollment`, { candidateIds: ['UNKNOWN'] }, cookies[0])).status, 400);
      assert.equal((await request(`/api/proctor/assessments/${draft.id}/enrollment`, { candidateIds: ['CAND001', 'CAND001'] }, cookies[0])).status, 400);
      assert.equal((await request(`/api/proctor/assessments/${draft.id}/publish`, {}, cookies[0])).status, 400);
    });
    await t.test('Publishing preserves enrollments; selecting an assessment updates isolated viewer rosters', async () => {
      const ws = await socket(cookies[0]); const ready = message(ws, 'PROCTOR_CONNECTED'); ws.send(JSON.stringify({ type: 'REGISTER_PROCTOR' })); await ready;
      const ids = [...candidates.values()].map(c => c.id);
      assert.equal((await request(`/api/proctor/assessments/${draft.id}/enrollment`, { candidateIds: ids }, cookies[0])).status, 200);
      assert.equal((await request(`/api/proctor/assessments/${draft.id}/paper`, paper, cookies[0])).status, 200);
      const closed = once(ws, 'close');
      const result = await request(`/api/proctor/assessments/${draft.id}/publish`, {}, cookies[0]); assert.equal(result.status, 200);
      assignments = (await result.json()).assignments;
      for (let i = 1; i <= 10; i++) {
        const cookie = i === 1 ? candidateCookie : await login(`candidate${String(i).padStart(2, '0')}`, false);
        assert.equal((await request(`/api/assessments/${draft.id}/select`, {}, cookie)).status, 200);
      }
      assert.equal((await closed)[0], 4001);
      assert.equal(new Set(assignments.map(a => a.candidateId)).size, 10);
      const sizes = [...proctors.values()].map(p => assignments.filter(a => a.proctorId === p.id).length);
      assert.deepEqual(sizes.sort(), [3, 3, 4]);
      assert.equal((await request(`/api/proctor/assessments/${draft.id}/publish`, {}, cookies[0])).status, 409);
      const me = await (await request('/api/me', undefined, candidateCookie)).json();
      assert.equal(me.candidate.examId, draft.id); assert.equal(me.candidate.durationSeconds, 2700);
      for (let i = 0; i < 3; i++) {
        const list = await (await request('/api/proctor/candidates', undefined, cookies[i])).json();
        assert.deepEqual(list.candidates.map(c => c.candidateId).sort(), assignments.filter(a => a.proctorId === `PROCTOR00${i + 1}`).map(a => a.candidateId).sort());
        const target = assignments.find(a => a.proctorId !== `PROCTOR00${i + 1}`).candidateId;
        for (const kind of ['camera', 'screen']) {
          const viewer = await socket(cookies[i]); const denied = message(viewer, 'ERROR'); const ended = once(viewer, 'close');
          viewer.send(JSON.stringify({ type: 'REGISTER_PROCTOR', candidateIds: kind === 'camera' ? [target] : [], screenCandidateIds: kind === 'screen' ? [target] : [] }));
          assert.match((await denied).message, /not authorized/); await ended;
        }
      }
    });
    await t.test('Only the assigned proctor receives camera and screen transport frames; reassignment is blocked during activity', async () => {
      const own = Number(assignments.find(a => a.candidateId === 'CAND001').proctorId.slice(-1)) - 1;
      const viewer = await socket(cookies[own]); let ready = message(viewer, 'SUBSCRIPTIONS_UPDATED'); viewer.send(JSON.stringify({ type: 'REGISTER_PROCTOR' })); await ready;
      const other = await socket(cookies[(own + 1) % 3]); ready = message(other, 'SUBSCRIPTIONS_UPDATED'); other.send(JSON.stringify({ type: 'REGISTER_PROCTOR' })); await ready;
      const leaks = []; other.on('message', (data, binary) => { if (binary || JSON.parse(data).candidateId === 'CAND001') leaks.push(data); });
      const candidate = await socket(candidateCookie, false); ready = message(candidate, 'CONNECTION_ESTABLISHED'); candidate.send(JSON.stringify({ type: 'REGISTER_CANDIDATE' })); await ready;
      await request('/api/consent', { consent: true }, candidateCookie); const selectedExam = (await (await request('/api/me', undefined, candidateCookie)).json()).exam; assert.equal((await request('/api/exam/start', { attemptId: selectedExam.attemptId }, candidateCookie)).status, 200);
      for (const [kind, prefix] of [['camera', 1], ['screen', 2]]) {
        ready = message(viewer, 'STREAM_STARTED'); candidate.send(JSON.stringify({ type: 'STREAM_STARTED', streamKind: kind, mimeType: 'video/webm', generation: `test-${kind}` })); await ready;
        const received = new Promise(resolve => { const handler = (data, binary) => { if (binary) { viewer.off('message', handler); resolve(data); } }; viewer.on('message', handler); });
        candidate.send(Buffer.from([prefix, 1, 2, 3])); assert.deepEqual(await received, Buffer.from([1, 2, 3]));
      }
      const another = await (await request('/api/proctor/assessments', { name: 'Later assessment', durationMinutes: 20 }, cookies[0])).json();
      assert.equal((await request(`/api/proctor/assessments/${another.id}/enrollment`, { candidateIds: ['CAND001'] }, cookies[0])).status, 200);
      assert.equal((await request(`/api/assessments/EXAM001/select`, {}, candidateCookie)).status, 409);
      const ended = once(candidate, 'close'); candidate.close(); await ended;
      assert.equal((await request(`/api/proctor/assessments/${another.id}/enrollment`, { candidateIds: ['CAND001'] }, cookies[0])).status, 200);
      assert.deepEqual(leaks, []); viewer.close(); other.close();
    });
    await t.test('Drafts and published mappings survive a server restart without changing assignments', async () => {
      await runtime.close(); runtime = createApp({ origin, assessmentDataFile: dataFile }); await listen();
      const cookie = await login('proctor01'); const data = await (await request('/api/proctor/assessments', undefined, cookie)).json();
      assert.deepEqual(data.assessments.find(a => a.id === draft.id).assignments, assignments);
      assert.ok(data.assessments.some(a => a.name === 'Later assessment' && a.status === 'draft'));
      assert.equal(JSON.stringify(data).includes('passwordHash'), false);
    });
  } finally { await runtime.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('Question authoring validates answer keys and locks published papers', () => {
  const roster = new Map([...candidates].map(([k,v]) => [k, { ...v }]));
  const service = createAssessments({ candidates: roster, proctors, manager: new SessionManager(), exams: new Map() });
  const draft = service.create({ name: 'Authored', durationMinutes: 30 }, 'PROCTOR001');
  service.enroll(draft.id, { candidateIds: ['CAND001'] }, 'PROCTOR001');
  assert.throws(() => service.publish(draft.id, 'PROCTOR001'), /Add questions/);
  assert.throws(() => service.savePaper(draft.id, { maxAttempts: 0, questions: [] }, 'PROCTOR001'), /attempts/);
  assert.throws(() => service.savePaper(draft.id, { maxAttempts: 2, questions: [{ text: 'Test?', options: ['A','B','C','D'], correctAnswer: 4 }] }, 'PROCTOR001'), /correct answer/);
  const paper = { maxAttempts: 2, questions: [{ text: 'Private question?', options: ['A','B','C','D'], correctAnswer: 1 }] };
  service.savePaper(draft.id, paper, 'PROCTOR001');
  assert.throws(() => service.paper(draft.id, 'PROCTOR002'), /creator/);
  assert.equal(JSON.stringify(service.list('PROCTOR002')).includes('correctAnswer'), false);
  service.publish(draft.id, 'PROCTOR001');
  assert.throws(() => service.savePaper(draft.id, paper, 'PROCTOR001'), /locked/);
  service.select(roster.get('candidate01'), draft.id);
  assert.equal(service.publicQuestions(roster.get('candidate01'))[0].text, 'Private question?');
  assert.equal(service.publicQuestions(roster.get('candidate01'))[0].correctAnswer, undefined);
  assert.equal(service.candidateList('CAND001').length, 2);
});
