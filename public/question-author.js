const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const empty = () => ({ text: '', options: ['', '', '', ''], correctAnswer: '' });
export function mountQuestionAuthor(api) {
  const panel = document.getElementById('questions-panel');
  let paper, dirty = false, busy = false;
  const collect = () => ({ maxAttempts: Number(panel.querySelector('#paper-attempts').value), questions: [...panel.querySelectorAll('.authored-question')].map(row => ({ text: row.querySelector('textarea').value, options: [...row.querySelectorAll('[data-option]')].map(i => i.value), correctAnswer: row.querySelector('select').value === '' ? '' : Number(row.querySelector('select').value) })) });
  function draw() {
    const readonly = !paper.canEdit;
    panel.querySelector('#paper-content').innerHTML = `<div class="assessment-card"><h2>${escape(paper.name)}</h2><p class="assessment-note">${readonly ? 'Published paper is locked. Create a new draft to change questions or attempt limits.' : 'Write the questions used only for this assessment. Choose one correct answer for each question. The answer key is never sent to candidates.'}</p><form id="paper-form"><label for="paper-attempts">Allowed attempts per candidate</label><input id="paper-attempts" type="number" min="1" max="10" required value="${paper.maxAttempts}" ${readonly ? 'disabled' : ''}><div id="paper-questions">${paper.questions.map((q, i) => `<fieldset class="authored-question" ${readonly ? 'disabled' : ''}><legend>Question ${i + 1}</legend><label for="paper-q-${i}">Question text</label><textarea id="paper-q-${i}" required maxlength="2000" rows="3">${escape(q.text)}</textarea><div class="paper-options">${q.options.map((option, n) => `<label for="paper-q-${i}-o-${n}">Option ${'ABCD'[n]}<input id="paper-q-${i}-o-${n}" data-option="${n}" value="${escape(option)}" required maxlength="500"></label>`).join('')}</div><label for="paper-answer-${i}">Correct answer</label><select id="paper-answer-${i}" required><option value="">Select the correct option</option>${q.options.map((_, n) => `<option value="${n}" ${q.correctAnswer === n ? 'selected' : ''}>Option ${'ABCD'[n]}</option>`).join('')}</select>${readonly ? '' : `<button type="button" data-remove-question="${i}">Remove question ${i + 1}</button>`}</fieldset>`).join('')}</div>${readonly ? '' : '<div class="paper-actions"><button type="button" id="paper-add">Add question</button><button type="submit" id="paper-save" class="primary">Save questions & attempts</button></div>'}<p id="paper-feedback" role="status" aria-live="polite"></p></form></div>`;
    if (readonly) return;
    panel.querySelector('#paper-form').oninput = () => { dirty = true; panel.querySelector('#paper-feedback').textContent = 'Unsaved changes'; };
    panel.querySelector('#paper-add').onclick = () => {
      Object.assign(paper, collect());
      if (paper.questions.length >= 100) { panel.querySelector('#paper-feedback').textContent = 'Maximum 100 questions per assessment.'; return; }
      paper.questions.push(empty()); dirty = true; draw(); panel.querySelector('.authored-question:last-child textarea').focus();
    };
    panel.querySelectorAll('[data-remove-question]').forEach(button => { button.onclick = () => { Object.assign(paper, collect()); paper.questions.splice(Number(button.dataset.removeQuestion), 1); dirty = true; draw(); }; });
    panel.querySelector('#paper-form').onsubmit = async event => {
      event.preventDefault(); if (busy) return;
      busy = true; const body = collect(); panel.querySelector('#paper-save').disabled = true;
      panel.querySelector('#paper-feedback').textContent = 'Saving question paper…';
      try { await api(`/assessments/${paper.id}/paper`, body); Object.assign(paper, body); dirty = false; panel.querySelector('#paper-assessment').selectedOptions[0].textContent = `${paper.name} · draft · ${body.questions.length} questions`; panel.querySelector('#paper-feedback').textContent = `Saved ${body.questions.length} questions and ${body.maxAttempts} allowed attempts. Return to Assessments & enrollment to publish.`; }
      catch (error) { panel.querySelector('#paper-feedback').textContent = error.message; }
      finally { busy = false; panel.querySelector('#paper-save').disabled = false; }
    };
  }
  return async () => {
    if (dirty || busy) return;
    panel.innerHTML = '<p role="status">Loading question papers…</p>';
    try {
      const data = await api('/assessments'), options = data.assessments.filter(a => a.canReadPaper);
      const selected = options.find(a => a.id === paper?.id) || options.filter(a => a.canEdit).at(-1) || options.at(-1);
      panel.innerHTML = `<div class="assessment-heading"><div><span class="panel-eyebrow">QUESTION AUTHORING</span><h1>Questions & answers</h1><p>Build a separate question paper and set the attempt limit for each assessment.</p></div></div><label class="paper-select-label" for="paper-assessment">Choose your assessment</label><select id="paper-assessment">${options.map(a => `<option value="${escape(a.id)}" ${a.id === selected?.id ? 'selected' : ''}>${escape(a.name)} · ${a.status} · ${a.questionCount} questions</option>`).join('')}</select><div id="paper-content"></div>`;
      if (!selected) { panel.querySelector('#paper-content').textContent = 'Create an assessment draft in Assessments & enrollment first.'; return; }
      const open = async id => { paper = await api(`/assessments/${id}/paper`); if (!paper.questions.length && paper.canEdit) paper.questions = [empty()]; draw(); };
      panel.querySelector('#paper-assessment').onchange = async event => {
        if (dirty && !confirm('Discard unsaved question changes?')) { event.target.value = paper.id; return; }
        dirty = false;
        try { await open(event.target.value); } catch (error) { panel.querySelector('#paper-content').textContent = error.message; }
      };
      await open(selected.id);
    } catch (error) { panel.textContent = error.message; }
  };
}
