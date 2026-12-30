import { chromium, expect } from '@playwright/test';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';

const origin = 'http://localhost:3106';
const runtime = createApp({ origin });
runtime.server.listen(3106, '127.0.0.1'); await once(runtime.server, 'listening');
await mkdir('test-results', { recursive: true });
let browser;
const errors = [], results = [];
const pass = name => { results.push({ name, status: 'PASS' }); console.log('PASS', name); };
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  await context.request.post(origin + '/api/proctor/login', { headers: { Origin: origin }, data: { username: 'proctor01', password: 'Proctor@123' } });
  const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin + '/proctor');
  await expect(page.locator('#proctor-connection-status')).toHaveText('Monitoring connected');
  await page.getByRole('tab', { name: 'Assessments & enrollment' }).click();
  await expect(page.locator('#assessment-name')).toBeVisible();
  await expect(page.locator('#monitoring-panel')).toBeHidden();
  await page.locator('#assessment-name').fill('Graduate aptitude · January intake');
  await page.locator('#assessment-duration').fill('45');
  await page.getByRole('button', { name: 'Create draft', exact: true }).click();
  await expect(page.locator('#assessment-feedback')).toContainText('Draft created');
  await page.locator('#assessment-publish').click();
  await expect(page.locator('#assessment-publish-feedback')).toContainText('Select at least one candidate');
  await expect(page.locator('#assessment-publish-feedback')).toBeInViewport();
  pass('Empty enrollment shows actionable feedback beside the publish button');
  await page.locator('#assessment-select-all').click();
  await expect(page.locator('[name=candidate]:checked')).toHaveCount(10);
  await page.screenshot({ path: 'test-results/assessment-enrollment.png', fullPage: true });
  await page.locator('#assessment-publish').click();
  await expect(page.locator('#assessment-publish-feedback')).toContainText('Add questions');
  await expect(page.locator('#assessment-publish-feedback')).toBeInViewport();
  await expect(page.locator('#assessment-publish')).toBeEnabled();
  pass('Missing question papers show an actionable publish error');
  const records = await (await context.request.get(origin + '/api/proctor/assessments')).json();
  const draft = records.assessments.find(a => a.name === 'Graduate aptitude · January intake');
  await context.request.post(`${origin}/api/proctor/assessments/${draft.id}/paper`, { headers: { Origin: origin }, data: { maxAttempts: 2, questions: [{ text: 'Which is first?', options: ['A', 'B', 'C', 'D'], correctAnswer: 0 }] } });
  await page.locator('#assessment-publish').click();
  await expect(page.locator('#assessment-feedback')).toContainText('Assessment published');
  await expect(page.locator('.assessment-detail > .assessment-table-wrap tbody tr')).toHaveCount(10);
  await expect(page.locator('#assessment-publish')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/assessment-mapping.png', fullPage: true });
  pass('Publish automatically saves unsaved selections and displays ten locked mappings');
  for (let i = 1; i <= 10; i++) {
    const person = await browser.newContext();
    await person.request.post(origin + '/api/login', { headers: { Origin: origin }, data: { username: `candidate${String(i).padStart(2, '0')}`, password: 'Candidate@123' } });
    const result = await person.request.post(`${origin}/api/assessments/${draft.id}/select`, { headers: { Origin: origin }, data: {} });
    assert.equal(result.status(), 200); await person.close();
  }
  await page.getByRole('tab', { name: 'Live monitoring', exact: true }).click();
  await expect(page.locator('#proctor-connection-status')).toHaveText('Monitoring connected', { timeout: 15000 });
  const count = await page.locator('.candidate-tile').count(); assert.ok(count === 3 || count === 4);
  pass('Existing dashboard reconnects and shows only the newly assigned candidates');
  for (const number of ['02', '03']) {
    const other = await browser.newContext();
    await other.request.post(origin + '/api/proctor/login', { headers: { Origin: origin }, data: { username: `proctor${number}`, password: 'Proctor@123' } });
    const otherPage = await other.newPage(); otherPage.on('pageerror', error => errors.push(error.message)); await otherPage.goto(origin + '/proctor');
    await expect(otherPage.locator('#proctor-connection-status')).toHaveText('Monitoring connected');
    const roster = await (await other.request.get(origin + '/api/proctor/candidates')).json();
    await expect(otherPage.locator('.candidate-tile')).toHaveCount(roster.candidates.length);
    assert.ok(roster.candidates.every(c => c.proctorId === `PROCTOR0${number}`)); await other.close();
  }
  pass('Both additional proctor accounts see their own assigned roster');
  await page.getByRole('tab', { name: 'Assessments & enrollment' }).click();
  await expect(page.locator('#assessment-name')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: 'test-results/assessment-mobile.png', fullPage: true });
  pass('Management layout fits a mobile viewport without horizontal page overflow');
  await page.reload();
  await page.getByRole('tab', { name: 'Assessments & enrollment' }).click();
  await expect(page.locator('.assessment-detail > .assessment-table-wrap tbody tr')).toHaveCount(10);
  pass('Published assessment remains visible after browser reload');
  assert.deepEqual(errors, []); pass('No uncaught browser errors');
} finally {
  await writeFile('test-results/assessment-ui-results.json', JSON.stringify({ results, errors }, null, 2));
  await browser?.close(); await runtime.close();
}
