import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssessments } from '../server/assessments.js';
import { candidates, proctors } from '../server/config.js';
import { SessionManager } from '../server/session-manager.js';

test('Multiple enrollments, isolated attempts, scoring, exhaustion, expiry and restart persistence', () => {
  const folder = mkdtempSync(join(tmpdir(), 'attempt-history-'));
  const dataFile = join(folder, 'assessments.json');
  const roster = new Map([...candidates].map(([k, v]) => [k, { ...v }]));
  let service = createAssessments({ candidates: roster, proctors, exams: new Map(), manager: new SessionManager(), dataFile });
  const person = roster.get('candidate01');
  const make = (name, text, correctAnswer) => {
    const a = service.create({ name, durationMinutes: 10 }, 'PROCTOR001');
    service.savePaper(a.id, { maxAttempts: 2, questions: [{ text, options: ['A','B','C','D'], correctAnswer }] }, 'PROCTOR001');
    service.enroll(a.id, { candidateIds: ['CAND001'] }, 'PROCTOR001'); service.publish(a.id, 'PROCTOR001'); return a.id;
  };
  try {
    const first = make('Paper one', 'First question only?', 2), second = make('Paper two', 'Second question only?', 1);
    assert.equal(service.candidateList(person.id).length, 3);
    assert.equal(service.candidateList('CAND002').length, 1);
    assert.throws(() => service.select(roster.get('candidate02'), first), /not enrolled/);
    service.select(person, first);
    assert.equal(service.candidateList(person.id).find(a => a.id === first).attemptsUsed, 0);
    assert.deepEqual(service.publicQuestions(person).map(q => q.text), ['First question only?']);
    const attempt = service.start(person);
    assert.equal(service.start(person).attemptId, attempt.attemptId);
    assert.equal(service.candidateList(person.id).find(a => a.id === first).attemptsUsed, 1);
    assert.throws(() => service.select(person, second), /Finish your current/);
    attempt.answers = { 1: 2 }; service.finish(attempt);
    assert.deepEqual(attempt.score, { correct: 1, total: 1 });
    assert.equal(service.candidateList(person.id).find(a => a.id === first).status, 'available');
    service.select(person, second); assert.deepEqual(service.publicQuestions(person).map(q => q.text), ['Second question only?']);
    service.select(person, first); const again = service.start(person);
    assert.notEqual(again.attemptId, attempt.attemptId); assert.deepEqual(again.answers, {});
    // Persist a running attempt, restart, and ensure it resumes without consuming another attempt.
    service = createAssessments({ candidates: roster, proctors, exams: new Map(), manager: new SessionManager(), dataFile });
    assert.equal(service.start(person).attemptId, again.attemptId);
    const restored = service.currentState(person); restored.deadline = Date.now() - 1;
    assert.equal(service.candidateList(person.id).find(a => a.id === first).status, 'completed');
    assert.throws(() => service.select(person, first), /No attempts remain/);
    service = createAssessments({ candidates: roster, proctors, exams: new Map(), manager: new SessionManager(), dataFile });
    assert.equal(service.candidateList(person.id).find(a => a.id === first).attemptsRemaining, 0);
    service.select(person, second); assert.equal(service.start(person).attemptNumber, 1);
    assert.equal(service.candidateList(person.id).find(a => a.id === second).attemptsRemaining, 1);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
