const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export async function showCandidateAssessments({ api, shell, launch }) {
  shell('<main class="page"><div class="page-heading"><h1>My assessments</h1><button id="refresh-my-assessments" class="secondary" type="button">Refresh</button></div><p id="assessment-list-status" role="status">Loading your assessments…</p><div id="candidate-assessment-content"></div></main>');
  document.getElementById('refresh-my-assessments').onclick = () => showCandidateAssessments({ api, shell, launch });
  try {
    const { assessments } = await api('/assessments');
    let completed = false;
    const draw = () => {
      const available = assessments.filter(a => a.status !== 'completed'), done = assessments.filter(a => a.status === 'completed');
      document.getElementById('assessment-list-status').textContent = 'Choose an assessment to begin or resume. An attempt is used only when you launch the examination.';
      document.getElementById('candidate-assessment-content').innerHTML = `<div class="candidate-assessment-tabs" role="tablist" aria-label="Assessment lists"><button id="available-assessments" role="tab" aria-controls="candidate-assessment-cards" aria-selected="${!completed}" tabindex="${completed ? -1 : 0}">Available (${available.length})</button><button id="completed-assessments" role="tab" aria-controls="candidate-assessment-cards" aria-selected="${completed}" tabindex="${completed ? 0 : -1}">Completed (${done.length})</button></div><div id="candidate-assessment-cards" class="candidate-assessment-cards" role="tabpanel" aria-labelledby="${completed ? 'completed' : 'available'}-assessments">${(completed ? done : available).map(a => `<article class="card" data-assessment-id="${escape(a.id)}"><div class="eyebrow">${escape(a.id)}</div><h2>${escape(a.name)}</h2><p>${a.durationSeconds / 60} minutes · ${a.questionCount} ${a.questionCount === 1 ? 'question' : 'questions'}</p><div class="detail"><span>Attempts used</span><b>${a.attemptsUsed} / ${a.maxAttempts}</b></div><div class="detail"><span>Attempts remaining</span><b>${a.attemptsRemaining}</b></div>${a.attempts.length ? `<details><summary>Attempt history</summary>${a.attempts.map((e, i) => `<p>Attempt ${i + 1} · ${e.submittedAt ? 'Submitted' : 'In progress'}${e.score ? ` · Score ${e.score.correct}/${e.score.total}` : ''}</p>`).join('')}</details>` : ''}${completed ? '<p class="good">Completed · No attempts remaining</p>' : `<button class="primary" data-launch-assessment="${escape(a.id)}">${a.status === 'in-progress' ? 'Resume assessment' : a.attemptsUsed ? 'Try again' : 'Start assessment'}</button>`}<p class="assessment-card-error error" role="alert"></p></article>`).join('') || `<p class="card">${completed ? 'No completed assessments yet.' : 'No available assessments. Your proctor can enroll you in a new assessment.'}</p>`}</div>`;
      document.getElementById('available-assessments').onclick = () => { completed = false; draw(); };
      document.getElementById('completed-assessments').onclick = () => { completed = true; draw(); };
      document.querySelector('.candidate-assessment-tabs').onkeydown = event => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { event.preventDefault(); completed = event.key === 'End' || (event.key !== 'Home' && !completed); draw(); document.getElementById(completed ? 'completed-assessments' : 'available-assessments').focus(); } };
      document.querySelectorAll('[data-launch-assessment]').forEach(button => { button.onclick = async () => {
        const buttons = document.querySelectorAll('[data-launch-assessment]'); buttons.forEach(b => { b.disabled = true; });
        try { await launch(button.dataset.launchAssessment); }
        catch (error) { button.closest('article').querySelector('.assessment-card-error').textContent = error.message; buttons.forEach(b => { b.disabled = false; }); }
      }; });
    };
    draw();
  } catch (error) { document.getElementById('assessment-list-status').textContent = error.message; }
}
