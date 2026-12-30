import { randomInt, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { questions as demoQuestions } from './questions.js';

const reject = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const demoPaper = () => demoQuestions.map((q, i) => ({ ...q, correctAnswer: [2, 2, 0, 1, 2, 1, 2, 2, 2, 2][i] }));
const blank = examId => ({ examId, attemptId: randomUUID(), consent: false, startedAt: null, deadline: null, submittedAt: null, answers: {}, review: [], revision: 0 });
export function createAssessments({ candidates, proctors, exams, manager, dataFile }) {
  let records = [...new Set([...candidates.values()].map(c => c.examId))].map(id => {
    const members = [...candidates.values()].filter(c => c.examId === id);
    return { id, name: members[0].examName, durationSeconds: members[0].durationSeconds, status: 'published', createdBy: 'system', createdAt: new Date().toISOString(), candidateIds: members.map(c => c.id), assignments: members.map(c => ({ candidateId: c.id, proctorId: c.proctorId })), questions: demoPaper(), maxAttempts: 1, legacyPaper: true };
  });
  let history = {};
  if (dataFile && existsSync(dataFile)) {
    const saved = JSON.parse(readFileSync(dataFile, 'utf8'));
    if (![1, 2].includes(saved.version) || !Array.isArray(saved.records) || !Array.isArray(saved.mappings)) throw new Error('Invalid assessment data file.');
    for (const mapping of saved.mappings) {
      const candidate = [...candidates.values()].find(c => c.id === mapping.id);
      if (!candidate || ![...proctors.values()].some(p => p.id === mapping.proctorId)) throw new Error('Saved assessment references an unknown account.');
      Object.assign(candidate, mapping);
    }
    records = saved.records.map(a => ({ ...a, questions: a.questions ?? (a.status === 'published' ? demoPaper() : []), maxAttempts: a.maxAttempts ?? 1, legacyPaper: a.legacyPaper ?? a.status === 'published' }));
    history = saved.history || {};
    for (const c of candidates.values()) { const last = history[`${c.id}:${c.examId}`]?.at(-1); if (last) exams.set(c.id, last); }
  }
  const persist = (next = records) => {
    if (dataFile) {
      const mappings = [...candidates.values()].map(({ id, examId, examName, durationSeconds, proctorId }) => ({ id, examId, examName, durationSeconds, proctorId }));
      mkdirSync(dirname(dataFile), { recursive: true });
      writeFileSync(dataFile + '.tmp', JSON.stringify({ version: 2, records: next, mappings, history }, null, 2));
      renameSync(dataFile + '.tmp', dataFile);
    }
    records = next;
  };
  const recordFor = id => records.find(a => a.id === id);
  const editable = (id, actor) => {
    const a = recordFor(id);
    if (!a) reject('Assessment not found.', 404);
    if (a.createdBy !== actor) reject('Only the assessment creator can change this draft.', 403);
    if (a.status !== 'draft') reject('Published questions, attempt limits and assignments are locked.', 409);
    return a;
  };
  const enrolled = (candidateId, id) => {
    const a = recordFor(id);
    if (!a || a.status !== 'published' || !a.assignments.some(m => m.candidateId === candidateId)) reject('You are not enrolled in this assessment.', 403);
    return a;
  };
  const score = exam => { const paper = recordFor(exam.examId)?.questions || []; exam.score = { correct: paper.filter(q => exam.answers[q.id] === q.correctAnswer).length, total: paper.length }; };
  const expire = exam => {
    if (exam?.deadline && Date.now() >= exam.deadline && !exam.submittedAt) { exam.submittedAt = exam.deadline; score(exam); persist(); return true; }
    return false;
  };
  const currentState = candidate => {
    let exam = exams.get(candidate.id);
    if (!exam || (exam.examId && exam.examId !== candidate.examId)) { exam = history[`${candidate.id}:${candidate.examId}`]?.at(-1) || blank(candidate.examId); exams.set(candidate.id, exam); }
    expire(exam); return exam;
  };
  const candidateList = id => records.filter(a => a.status === 'published' && a.assignments.some(m => m.candidateId === id)).map(a => {
    const attempts = history[`${id}:${a.id}`] || []; attempts.forEach(expire);
    const active = attempts.find(e => e.startedAt && !e.submittedAt), remaining = Math.max(0, a.maxAttempts - attempts.length);
    return { id: a.id, name: a.name, durationSeconds: a.durationSeconds, questionCount: a.questions.length, proctorId: a.assignments.find(m => m.candidateId === id).proctorId, maxAttempts: a.maxAttempts, attemptsUsed: attempts.length, attemptsRemaining: remaining, status: active ? 'in-progress' : remaining ? 'available' : 'completed', attempts: attempts.map(e => ({ attemptId: e.attemptId, startedAt: e.startedAt, submittedAt: e.submittedAt, score: e.submittedAt ? e.score : null })) };
  });
  const invalidateViewers = () => {
    for (const p of manager.proctors.values()) {
      const allowed = [...candidates.values()].filter(c => c.proctorId === p.id).map(c => c.id);
      manager.setSubscriptions(p, [...p.selected].filter(id => allowed.includes(id)), [...p.screenSelected].filter(id => allowed.includes(id)));
      p.ws.close(4001, 'Assessment selection updated; reconnect dashboard');
    }
  };
  return {
    persist, expire, currentState, candidateList,
    finish(exam) { exam.submittedAt ??= Date.now(); score(exam); persist(); },
    publicQuestions(candidate) { return enrolled(candidate.id, candidate.examId).questions.map(({ correctAnswer, ...q }) => q); },
    list(actor) {
      return {
        assessments: records.map(({ questions, ...a }) => ({ ...a, questionCount: questions.length, canEdit: a.status === 'draft' && a.createdBy === actor, canReadPaper: a.createdBy === actor || a.createdBy === 'system' })),
        candidates: [...candidates.values()].map(c => ({ id: c.id, name: c.name, username: c.username, examId: c.examId, proctorId: c.proctorId, available: true })),
        proctors: [...proctors.values()].map(p => ({ id: p.id, name: p.name, assigned: [...candidates.values()].filter(c => c.proctorId === p.id).length })),
      };
    },
    create(body, actor) {
      const name = typeof body?.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > 120 || !Number.isInteger(body.durationMinutes) || body.durationMinutes < 1 || body.durationMinutes > 240) reject('Enter a title (1–120 characters) and duration (1–240 minutes).');
      if (records.length >= 100) reject('Assessment limit reached.', 409);
      const record = { id: `EXAM-${randomUUID().slice(0, 8).toUpperCase()}`, name, durationSeconds: body.durationMinutes * 60, status: 'draft', createdBy: actor, createdAt: new Date().toISOString(), candidateIds: [], assignments: [], questions: [], maxAttempts: 1, legacyPaper: false };
      persist([...records, record]); return record;
    },
    paper(id, actor) {
      const a = recordFor(id);
      if (!a) reject('Assessment not found.', 404);
      if (a.createdBy !== actor && a.createdBy !== 'system') reject('Only the creator can read this answer key.', 403);
      return { id: a.id, name: a.name, questions: a.questions, maxAttempts: a.maxAttempts, canEdit: a.status === 'draft' && a.createdBy === actor };
    },
    savePaper(id, body, actor) {
      const a = editable(id, actor);
      if (!Number.isInteger(body?.maxAttempts) || body.maxAttempts < 1 || body.maxAttempts > 10) reject('Allowed attempts must be between 1 and 10.');
      if (!Array.isArray(body.questions) || !body.questions.length || body.questions.length > 100) reject('Add between 1 and 100 questions.');
      const questions = body.questions.map((q, i) => {
        if (!q || typeof q.text !== 'string' || !q.text.trim() || q.text.length > 2000 || !Array.isArray(q.options) || q.options.length !== 4 || q.options.some(o => typeof o !== 'string' || !o.trim() || o.length > 500) || !Number.isInteger(q.correctAnswer) || q.correctAnswer < 0 || q.correctAnswer > 3) reject(`Question ${i + 1} needs a question, four options and a correct answer.`);
        if (new Set(q.options.map(o => o.trim().toLowerCase())).size !== 4) reject(`Question ${i + 1} must have four distinct options.`);
        return { id: i + 1, text: q.text.trim(), options: q.options.map(o => o.trim()), correctAnswer: q.correctAnswer };
      });
      const updated = { ...a, questions, maxAttempts: body.maxAttempts, legacyPaper: false };
      persist(records.map(r => r.id === id ? updated : r)); return { ok: true, questionCount: questions.length, maxAttempts: updated.maxAttempts };
    },
    enroll(id, body, actor) {
      const a = editable(id, actor), ids = body?.candidateIds;
      if (!Array.isArray(ids) || ids.length > candidates.size || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || ![...candidates.values()].some(c => c.id === id))) reject('Select valid, unique candidate accounts.');
      const updated = { ...a, candidateIds: ids }; persist(records.map(r => r.id === id ? updated : r)); return { ...updated, questions: undefined };
    },
    publish(id, actor) {
      const a = editable(id, actor);
      if (!a.questions.length) reject('Add questions, correct answers and an attempt limit in Questions & answers before publishing.');
      if (!a.candidateIds.length) reject('Enroll at least one candidate first.');
      const loads = new Map([...proctors.values()].map(p => [p.id, 0]));
      const shuffled = [...a.candidateIds];
      for (let i = shuffled.length - 1; i > 0; i--) { const j = randomInt(i + 1); [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]; }
      const assignments = shuffled.map(candidateId => {
        const minimum = Math.min(...loads.values()), pool = [...loads].filter(([, count]) => count === minimum).map(([id]) => id);
        if (!pool.length) reject('No proctors are configured.', 409);
        const proctorId = pool[randomInt(pool.length)]; loads.set(proctorId, loads.get(proctorId) + 1); return { candidateId, proctorId };
      });
      const updated = { ...a, status: 'published', publishedAt: new Date().toISOString(), assignments };
      persist(records.map(r => r.id === id ? updated : r)); return { ...updated, questions: undefined, questionCount: updated.questions.length };
    },
    select(candidate, id) {
      const a = enrolled(candidate.id, id), current = currentState(candidate);
      if (current.startedAt && !current.submittedAt && candidate.examId !== id) reject('Finish your current assessment before starting another.', 409);
      const entry = manager.candidates.get(candidate.id);
      if (entry?.connected && (candidate.examId !== id || current.submittedAt)) reject('Close the active exam or system-check connection before selecting another attempt.', 409);
      const old = history[`${candidate.id}:${id}`] || []; old.forEach(expire);
      const active = old.find(e => e.startedAt && !e.submittedAt);
      if (!active && old.length >= a.maxAttempts) reject('No attempts remain for this assessment.', 409);
      const proctorId = a.assignments.find(m => m.candidateId === candidate.id).proctorId, changed = candidate.examId !== id;
      if ([...candidates.values()].filter(c => c.id !== candidate.id && c.proctorId === proctorId).length >= 10) reject('Your assigned proctor is at capacity. Try this assessment later.', 409);
      Object.assign(candidate, { examId: id, examName: a.name, durationSeconds: a.durationSeconds, proctorId });
      exams.set(candidate.id, active || (id === current.examId && !current.startedAt ? current : blank(id)));
      if (changed) {
        manager.candidates.delete(candidate.id);
        manager.chatMessages = manager.chatMessages.filter(m => m.scope !== 'all' && m.candidateId !== candidate.id);
        invalidateViewers();
      }
      persist(); return { ok: true };
    },
    start(candidate, durationSeconds) {
      const a = enrolled(candidate.id, candidate.examId), exam = currentState(candidate);
      if (exam.submittedAt) reject('Select this assessment from My assessments to start another available attempt.', 409);
      if (exam.startedAt) return exam;
      const key = `${candidate.id}:${a.id}`, old = history[key] || [];
      if (old.length >= a.maxAttempts) reject('No attempts remain for this assessment.', 409);
      Object.assign(exam, { examId: a.id, startedAt: Date.now(), attemptNumber: old.length + 1 });
      exam.deadline = exam.startedAt + (durationSeconds ?? a.durationSeconds) * 1000;
      history[key] = [...old, exam]; persist(); return exam;
    },
  };
}
