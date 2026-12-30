const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function mountAssessments(api) {
  const panel = document.getElementById('assessment-panel');
  let state, selectedId, busy = false;
  function feedback(message, isError = false) {
    for (const id of ['assessment-feedback', 'assessment-publish-feedback']) {
      const node = panel.querySelector(`#${id}`);
      if (node) { node.textContent = message; node.classList.toggle('is-error', isError); }
    }
    if (isError) panel.querySelector('#assessment-publish-feedback')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  const showError = error => feedback(error.message, true);
  async function load() {
    state = await api('/assessments');
    if (!state.assessments.some(a => a.id === selectedId)) selectedId = state.assessments.at(-1)?.id;
    render();
  }
  async function perform(action, success, publishing = false) {
    if (busy) return;
    busy = true;
    const publishButton = panel.querySelector('#assessment-publish');
    if (publishing && publishButton) { publishButton.textContent = 'Assigning & publishing…'; publishButton.setAttribute('aria-busy', 'true'); feedback('Saving selected candidates and assigning proctors…'); }
    panel.querySelectorAll('button').forEach(b => { b.disabled = true; });
    try { await action(); await load(); feedback(success); if (publishing) panel.querySelector('.assessment-detail')?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
    catch (error) { showError(error); }
    finally {
      busy = false; panel.querySelectorAll('button').forEach(b => { b.disabled = false; });
      const button = panel.querySelector('#assessment-publish');
      if (button) { button.textContent = 'Randomly assign & publish'; button.removeAttribute('aria-busy'); }
    }
  }
  function render() {
    const record = state.assessments.find(a => a.id === selectedId);
    panel.innerHTML = `<div class="assessment-heading"><div><span class="panel-eyebrow">ASSESSMENT MANAGEMENT</span><h1>Create, enroll & assign</h1><p>Publish an assessment to randomly assign enrolled candidates to available proctors.</p></div><button id="assessment-refresh" type="button">Refresh</button></div>
      <p id="assessment-feedback" role="status" aria-live="polite"></p>
      <div class="assessment-columns"><section class="assessment-card"><h2>Create assessment</h2><form id="assessment-create"><label for="assessment-name">Assessment title</label><input id="assessment-name" maxlength="120" required placeholder="e.g. Graduate aptitude assessment"><label for="assessment-duration">Duration in minutes</label><input id="assessment-duration" type="number" min="1" max="240" value="30" required><p class="assessment-note">After creating a draft, add its questions, correct answers and attempt limit in Questions & answers.</p><button class="primary" type="submit">Create draft</button></form><h2 class="assessment-list-heading">Assessments</h2><div class="assessment-list">${state.assessments.map(a => `<button type="button" data-assessment="${escape(a.id)}" aria-pressed="${a.id === selectedId}"><b>${escape(a.name)}</b><span>${escape(a.id)} · ${a.status} · ${a.candidateIds.length} candidates</span></button>`).join('')}</div></section>
      <section class="assessment-card assessment-detail">${record ? `<div class="assessment-detail-heading"><div><span class="panel-eyebrow">${escape(record.id)} · ${record.status.toUpperCase()}</span><h2>${escape(record.name)}</h2><p>${record.durationSeconds / 60} minutes · ${record.questionCount} questions · ${record.maxAttempts} allowed attempts · Created by ${escape(record.createdBy)}</p></div></div>
        ${record.canEdit ? `<form id="assessment-enroll"><h3>Enroll candidates</h3><p class="assessment-note">Candidates can enroll in multiple assessments. Publishing adds this assessment to their list without interrupting an active attempt.</p><div class="assessment-selection-tools"><button id="assessment-select-all" type="button">Select available</button><button id="assessment-select-none" type="button">Clear selection</button></div><div class="enrollment-list">${state.candidates.map(c => `<label class="enrollment-row"><input type="checkbox" name="candidate" value="${escape(c.id)}" ${record.candidateIds.includes(c.id) ? 'checked' : ''} ${!c.available ? 'disabled' : ''}><span><b>${escape(c.name)}</b><small>${escape(c.id)} · ${escape(c.username)} · ${escape(c.examId)}</small></span><span class="enrollment-state">${c.available ? 'Available' : 'Exam active / connected'}</span></label>`).join('')}</div><div class="assessment-actions"><button type="submit">Save enrollment</button><span>${record.candidateIds.length} saved</span></div></form><div class="assessment-publish"><h3>Assign proctors & publish</h3><p>Your selected candidates are saved automatically when you publish. The server randomly balances this assessment across the proctor pool. A candidate can take one assessment at a time. Published mappings are locked.</p><button id="assessment-publish" class="primary" type="button" aria-describedby="assessment-publish-feedback">Randomly assign & publish</button><p id="assessment-publish-feedback" role="status" aria-live="polite" aria-atomic="true"></p></div>` : `<h3>Candidate-to-proctor mapping</h3><p class="assessment-note">${record.status === 'draft' ? 'Only the creator can edit this draft.' : 'This assessment’s proctor assignments stay fixed. The candidate can choose any enrolled assessment; only its assigned proctor receives live streams.'}</p><div class="assessment-table-wrap"><table><thead><tr><th>Candidate</th><th>Assigned proctor</th><th>Selected assessment</th></tr></thead><tbody>${record.assignments.map(a => { const c = state.candidates.find(c => c.id === a.candidateId); return `<tr><td>${escape(c?.name || a.candidateId)}<small>${escape(a.candidateId)}</small></td><td>${escape(a.proctorId)}</td><td>${escape(c?.examId || '—')}</td></tr>`; }).join('') || '<tr><td colspan="3">No published assignments yet.</td></tr>'}</tbody></table></div>`}` : '<p>Create an assessment to begin.</p>'}
      <div class="proctor-capacity"><h3>Proctor assignments</h3><p class="assessment-note">Enrollment counts belong to this assessment. Selected candidates include all assessments; one candidate can select only one assessment at a time.</p><div class="assessment-table-wrap"><table><thead><tr><th>Proctor</th><th>Enrolled in this assessment</th><th>Selected across assessments</th></tr></thead><tbody>${state.proctors.map(p => { const count = record?.assignments.filter(a => a.proctorId === p.id).length || 0; return `<tr><td>${escape(p.name)}<small>${escape(p.id)}</small></td><td><b>${count}</b></td><td>${p.assigned} / 10</td></tr>`; }).join('')}</tbody></table></div></div></section></div>`;
    panel.querySelector('#assessment-refresh').onclick = () => perform(async () => {}, 'Assignment details refreshed.');
    panel.querySelectorAll('[data-assessment]').forEach(b => { b.onclick = () => { selectedId = b.dataset.assessment; render(); }; });
    panel.querySelector('#assessment-create').onsubmit = event => {
      event.preventDefault();
      const body = { name: panel.querySelector('#assessment-name').value, durationMinutes: Number(panel.querySelector('#assessment-duration').value) };
      perform(async () => { const created = await api('/assessments', body); selectedId = created.id; }, 'Draft created. Select candidates and save enrollment.');
    };
    if (record?.canEdit) {
      panel.querySelector('#assessment-select-all').onclick = () => panel.querySelectorAll('[name=candidate]:not(:disabled)').forEach(c => { c.checked = true; });
      panel.querySelector('#assessment-select-none').onclick = () => panel.querySelectorAll('[name=candidate]').forEach(c => { c.checked = false; });
      panel.querySelector('#assessment-enroll').onsubmit = event => {
        event.preventDefault();
        const candidateIds = [...panel.querySelectorAll('[name=candidate]:checked')].map(c => c.value);
        perform(() => api(`/assessments/${record.id}/enrollment`, { candidateIds }), 'Enrollment saved. Ready to assign proctors.');
      };
      panel.querySelector('#assessment-publish').onclick = () => {
        const selected = [...panel.querySelectorAll('[name=candidate]:checked')].map(c => c.value).sort();
        if (!selected.length) { showError(new Error('Select at least one candidate above, then click Randomly assign & publish.')); return; }
        perform(async () => {
          await api(`/assessments/${record.id}/enrollment`, { candidateIds: selected });
          await api(`/assessments/${record.id}/publish`, {});
        }, 'Assessment published. Proctor mappings saved; monitoring dashboards reconnect automatically.', true);
      };
    }
  }
  return async () => {
    panel.innerHTML = '<p id="assessment-feedback" role="status">Loading assessments…</p>';
    try { await load(); } catch (error) { showError(error); }
  };
}
