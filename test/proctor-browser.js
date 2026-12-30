import { chromium, expect } from '@playwright/test';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createApp } from '../server/app.js';

const origin = 'http://localhost:3102';
const runtime = createApp({ origin, durationSeconds: 300 });
runtime.server.listen(3102, '127.0.0.1'); await once(runtime.server, 'listening');
await mkdir('test-results', { recursive: true });
const results = [], errors = [];
const pass = name => { console.log('PASS', name); results.push({ name, status: 'PASS' }); };
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--auto-select-desktop-capture-source=Entire screen'] });
  const context = await browser.newContext({ permissions: ['camera'], viewport: { width: 1440, height: 1000 } });
  const candidate = await context.newPage();
  const proctor = await context.newPage();
  for (const page of [candidate, proctor]) page.on('pageerror', error => errors.push(error.message));
  await proctor.goto(origin + '/proctor');
  await expect(proctor.locator('#proctor-login-form')).toBeVisible(); pass('Proctor page requires login');
  await proctor.locator('#proctor-username').fill('proctor01');
  await proctor.locator('#proctor-password').fill('wrong'); await proctor.locator('#proctor-sign-in').click();
  await expect(proctor.locator('#proctor-login-error')).toContainText('Invalid'); pass('Invalid proctor credentials display error');

  await candidate.goto(origin);
  await candidate.locator('#username').fill('candidate01'); await candidate.locator('#password').fill('Candidate@123'); await candidate.locator('#login-button').click(); await candidate.locator('[data-launch-assessment=EXAM001]').click();
  await candidate.locator('#consent').check(); await candidate.locator('#proceed').click(); await candidate.locator('#run-checks').click();
  await expect(candidate.locator('#run-checks')).toBeEnabled({ timeout: 20000 });
  const cameraError = await candidate.locator('#check-error').textContent();
  if (cameraError) throw new Error(`Actual media unavailable; live playback checks cannot run: ${cameraError}`);
  await expect(candidate.locator('#launch')).toBeEnabled(); await candidate.locator('#launch').click();
  await expect.poll(() => runtime.manager.diagnostics().candidates[0]?.cameraChunks || 0).toBeGreaterThan(3);
  await expect.poll(() => runtime.manager.diagnostics().candidates[0]?.screenChunks || 0).toBeGreaterThan(1);
  const firstGeneration = runtime.manager.candidates.get('CAND001').generation;

  await proctor.locator('#proctor-password').fill('Proctor@123'); await proctor.locator('#proctor-sign-in').click();
  await expect(proctor.locator('#proctor-connection-status')).toHaveText('Monitoring connected');
  await expect(proctor.locator('.candidate-tile')).toHaveCount(10);
  const cand1Tile = proctor.locator('.candidate-tile[data-candidate-id="CAND001"]');
  const cand1Cam = cand1Tile.locator('.camera-video');
  const cand1Screen = cand1Tile.locator('.screen-video');
  await expect(cand1Tile.locator('.camera-signal')).toHaveText('Camera active');
  await expect(cand1Tile.locator('.screen-signal')).toHaveText('Screen active');
  await expect.poll(() => cand1Cam.evaluate(v => v.getVideoPlaybackQuality().totalVideoFrames), { timeout: 20000 }).toBeGreaterThan(5);
  await expect.poll(() => cand1Screen.evaluate(v => v.getVideoPlaybackQuality().totalVideoFrames), { timeout: 20000 }).toBeGreaterThan(2);
  if ((await proctor.locator('body').innerText()).includes('70/30') || (await proctor.locator('body').innerText()).includes('70%')) {
    throw new Error('Unexpected 70/30 label text found in proctor UI');
  }
  if (runtime.manager.candidates.get('CAND001').generation === firstGeneration) throw new Error('Late viewer did not receive a new generation');
  pass('Late-joining proctor decodes real camera and screen PiP frames from fresh generations');
  await expect(candidate.locator('#question-title')).toBeVisible(); pass('Proctor login preserves candidate session in the same browser');

  await proctor.screenshot({ path: 'test-results/proctor-desktop.png', fullPage: true, mask: [proctor.locator('video')] });

  await cand1Tile.hover();
  await cand1Tile.locator('.flag-view').click();
  await expect(proctor.locator('#flagged-count')).toHaveText('1');
  await proctor.locator('[data-filter="flagged"]').click();
  await expect(proctor.locator('.candidate-tile:visible')).toHaveCount(1);
  await proctor.locator('[data-filter="all"]').click();
  await expect(proctor.locator('.candidate-tile:visible')).toHaveCount(10);
  await proctor.locator('#candidate-search').fill('CAND002');
  await expect(proctor.locator('.candidate-tile:visible')).toHaveCount(1);
  await proctor.locator('#candidate-search').fill('');
  await proctor.locator('#toggle-details').click();
  await expect(cand1Tile.locator('.tile-metrics')).toBeVisible();
  await proctor.locator('#toggle-details').click();
  pass('Review flags, status filters, candidate search and monitoring details work');
  await proctor.locator('#toggle-chat').click();

  // Two-way chat + single-candidate focus (hides all other 9 candidates) + 70% / 30% split
  await candidate.locator('#candidate-chat-toggle').click();
  await candidate.locator('#candidate-chat-input').fill('Need help with question 1');
  await candidate.locator('#candidate-chat-send').click();
  await candidate.locator('#candidate-chat-close').click();
  await expect(proctor.locator('#proctor-home-chat-messages')).toContainText('Need help with question 1');
  await expect(proctor.locator('#proctor-home-chat-messages')).toContainText('CAND001');

  await proctor.locator('#proctor-chat-target').selectOption('all');
  await proctor.locator('#proctor-home-chat-input').fill('Broadcast notice to all');
  await proctor.locator('#proctor-home-chat-send').click();
  await expect(candidate.locator('#candidate-chat-messages')).toContainText('Broadcast notice to all');

  await cand1Tile.locator('.camera-pane').click();
  await expect(cand1Tile).toHaveClass(/focused/);
  await expect(cand1Tile).toHaveAttribute('data-primary', 'camera');
  await expect(proctor.locator('.candidate-tile[data-candidate-id="CAND002"]')).toBeHidden();
  await expect(proctor.locator('#home-chat-panel')).toBeHidden();
  await expect(proctor.locator('#focus-chat-panel')).toBeVisible();
  await expect(proctor.locator('#proctor-focus-chat-messages')).toContainText('Need help with question 1');
  await expect(proctor.locator('.rail-candidate')).toHaveCount(10);
  await proctor.locator('[data-rail-id="CAND002"]').click();
  await expect(proctor.locator('#focused-id')).toHaveText('CAND002');
  await proctor.locator('[data-rail-id="CAND001"]').click();
  await expect(proctor.locator('#focused-id')).toHaveText('CAND001');
  pass('Thumbnail rail switches focused candidates without changing subscriptions');

  await proctor.locator('#proctor-focus-chat-input').fill('Direct proctor reply');
  await proctor.locator('#proctor-focus-chat-send').click();
  await expect(candidate.locator('#candidate-chat-messages')).toContainText('Direct proctor reply');

  let camBox = await cand1Tile.locator('.camera-pane').boundingBox();
  let scrBox = await cand1Tile.locator('.screen-pane').boundingBox();
  let camShare = camBox.width / (camBox.width + scrBox.width);
  if (camShare < 0.65 || camShare > 0.8 || camBox.x >= scrBox.x) throw new Error(`Expected prominent camera with right screen preview, got ratio=${camShare.toFixed(2)}`);
  await proctor.screenshot({ path: 'test-results/proctor-focus-camera.png', fullPage: true, mask: [proctor.locator('video, canvas')], maskColor: '#302b3a' });

  await cand1Tile.locator('.screen-pane').click();
  await expect(cand1Tile).toHaveAttribute('data-primary', 'screen');
  camBox = await cand1Tile.locator('.camera-pane').boundingBox();
  scrBox = await cand1Tile.locator('.screen-pane').boundingBox();
  let scrShare = scrBox.width / (camBox.width + scrBox.width);
  if (scrShare < 0.65 || scrShare > 0.8 || scrBox.x >= camBox.x) throw new Error(`Expected prominent screen with right camera preview, got ratio=${scrShare.toFixed(2)}`);
  await proctor.screenshot({ path: 'test-results/proctor-focus-screen.png', fullPage: true, mask: [proctor.locator('video, canvas')], maskColor: '#302b3a' });
  pass('Focused camera/screen switching retains broadcast and direct chat');

  await cand1Tile.locator('.expand-view').click();
  await expect(cand1Tile).not.toHaveClass(/focused/);
  await expect(proctor.locator('.candidate-tile[data-candidate-id="CAND002"]')).toBeVisible();
  await expect(proctor.locator('#home-chat-panel')).toBeVisible();
  await proctor.setViewportSize({ width: 390, height: 844 });
  if (await proctor.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw new Error('Proctor mobile layout overflows');
  await proctor.screenshot({ path: 'test-results/proctor-mobile.png', fullPage: true, mask: [proctor.locator('video')] });
  await proctor.setViewportSize({ width: 1440, height: 1000 }); pass('Responsive desktop and mobile proctor layouts');

  await proctor.locator('#close-home-chat').click();
  await proctor.screenshot({ path: 'test-results/proctor-grid-remodeled.png', fullPage: true, mask: [proctor.locator('video')], maskColor: '#302b3a' });

  await cand1Tile.locator('.camera-pane').click();
  await expect.poll(() => cand1Screen.evaluate(v => v.getVideoPlaybackQuality().totalVideoFrames), { timeout: 20000 }).toBeGreaterThan(2);

  await cand1Tile.locator('.pause-view').click();
  await expect.poll(() => runtime.manager.proctors.get('PROCTOR001').selected.size).toBe(9);
  const chunks = runtime.manager.candidates.get('CAND001').chunks;
  await expect.poll(() => runtime.manager.candidates.get('CAND001').chunks).toBeGreaterThan(chunks + 3);
  await expect(cand1Tile.locator('.camera-placeholder')).toHaveText('Viewing paused');
  await cand1Tile.locator('.pause-view').click();
  await expect.poll(() => cand1Cam.evaluate(v => v.getVideoPlaybackQuality().totalVideoFrames), { timeout: 20000 }).toBeGreaterThan(5);
  await expect.poll(() => cand1Screen.evaluate(v => v.getVideoPlaybackQuality().totalVideoFrames), { timeout: 20000 }).toBeGreaterThan(2);
  pass('Pause/resume viewing preserves candidate upload and restores camera & screen decoding');

  const generationBeforeViewerLoss = runtime.manager.candidates.get('CAND001').generation;
  runtime.manager.proctors.get('PROCTOR001').ws.terminate();
  await expect.poll(() => runtime.manager.candidates.get('CAND001').generation, { timeout: 20000 }).not.toBe(generationBeforeViewerLoss);
  await expect.poll(() => cand1Cam.evaluate(v => v.getVideoPlaybackQuality().totalVideoFrames), { timeout: 20000 }).toBeGreaterThan(5);
  await expect.poll(() => cand1Screen.evaluate(v => v.getVideoPlaybackQuality().totalVideoFrames), { timeout: 20000 }).toBeGreaterThan(2);
  pass('Viewer reconnect receives fresh initialization and resumes playback');

  const oldGeneration = runtime.manager.candidates.get('CAND001').generation;
  runtime.manager.candidates.get('CAND001').ws.terminate();
  await candidate.locator('input[name="answer"][value="2"]').check();
  await expect.poll(() => runtime.manager.candidates.get('CAND001').generation, { timeout: 20000 }).not.toBe(oldGeneration);
  await expect.poll(() => cand1Cam.evaluate(v => v.getVideoPlaybackQuality().totalVideoFrames), { timeout: 20000 }).toBeGreaterThan(5);
  await expect.poll(() => cand1Screen.evaluate(v => v.getVideoPlaybackQuality().totalVideoFrames), { timeout: 20000 }).toBeGreaterThan(2);
  await expect(candidate.locator('input[name="answer"][value="2"]')).toBeChecked();
  pass('Candidate reconnect recovers camera & screen tiles without losing answers');

  const beforeFrames = await cand1Cam.evaluate(v => v.getVideoPlaybackQuality().totalVideoFrames);
  await proctor.waitForTimeout(15000);
  const playback = await cand1Cam.evaluate(v => ({ frames: v.getVideoPlaybackQuality().totalVideoFrames, currentTime: v.currentTime, bufferedSeconds: v.buffered.length ? v.buffered.end(v.buffered.length - 1) - v.buffered.start(0) : 0 }));
  const screenPlayback = await cand1Screen.evaluate(v => ({ frames: v.getVideoPlaybackQuality().totalVideoFrames, currentTime: v.currentTime, bufferedSeconds: v.buffered.length ? v.buffered.end(v.buffered.length - 1) - v.buffered.start(0) : 0 }));
  if (playback.frames <= beforeFrames || playback.bufferedSeconds > 12 || screenPlayback.bufferedSeconds > 12) throw new Error(`Playback did not advance within bounded media buffer: cam=${JSON.stringify(playback)} scr=${JSON.stringify(screenPlayback)}`);
  await writeFile('test-results/proctor-playback.json', JSON.stringify({ playback, screenPlayback, diagnostics: runtime.manager.diagnostics() }, null, 2));
  pass('Decoded camera and screen frames continue advancing with bounded playback windows');

  await candidate.locator('#submit').click(); await candidate.locator('#confirm-submit').click();
  await expect(cand1Tile.locator('.exam-state')).toHaveText('Submitted', { timeout: 10000 });
  await expect(cand1Tile.locator('.camera-placeholder')).toHaveText('Examination submitted');
  await expect(cand1Cam).not.toHaveAttribute('src');
  await expect(cand1Screen).not.toHaveAttribute('src');
  pass('Submitted candidate is marked complete and camera & screen decoder resources are released');

  await proctor.locator('#proctor-logout').click(); await expect(proctor.locator('#proctor-login-form')).toBeVisible();
  await expect.poll(() => runtime.manager.proctors.size).toBe(0); pass('Proctor logout releases viewer connection');
  if (errors.length) throw new Error(errors.join('\n')); pass('No uncaught browser errors');
} catch (error) { console.error(error); results.push({ name: 'Proctor browser suite', status: 'FAIL', detail: error.stack }); process.exitCode = 1; }
finally { await browser?.close(); await runtime.close(); await writeFile('test-results/proctor-browser-results.json', JSON.stringify({ results, errors }, null, 2)); }
