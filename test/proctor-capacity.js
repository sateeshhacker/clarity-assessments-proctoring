import { chromium, expect } from '@playwright/test';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createApp } from '../server/app.js';
import { candidates } from '../server/config.js';

// Ten independent real getUserMedia + getDisplayMedia / MediaRecorder pipelines
// using configured candidate01..candidate10 accounts. No generated video payloads.
const origin = 'http://localhost:3103';
const runtime = createApp({ origin, durationSeconds: 600 });
runtime.server.listen(3103, '127.0.0.1'); await once(runtime.server, 'listening');
await mkdir('test-results', { recursive: true });
const results = [], errors = [];
const pass = name => { console.log('PASS', name); results.push({ name, status: 'PASS' }); };
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--auto-select-desktop-capture-source=Entire screen'] });
  const viewerContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const viewer = await viewerContext.newPage(); viewer.on('pageerror', e => errors.push(e.message));
  const login = await viewerContext.request.post(origin + '/api/proctor/login', { headers: { Origin: origin }, data: { username: 'proctor01', password: 'Proctor@123' } });
  if (!login.ok()) throw new Error('Proctor login failed');
  await viewer.goto(origin + '/proctor');
  await expect(viewer.locator('.candidate-tile')).toHaveCount(10);
  await expect(viewer.locator('#proctor-connection-status')).toHaveText('Monitoring connected');
  pass('Ten assigned offline candidates appear before they connect');

  for (const [username] of candidates) {
    const context = await browser.newContext({ permissions: ['camera'] });
    const page = await context.newPage(); page.on('pageerror', e => errors.push(e.message));
    const response = await context.request.post(origin + '/api/login', { headers: { Origin: origin }, data: { username, password: 'Candidate@123' } });
    if (!response.ok()) throw new Error(`Login failed for ${username}`);
    await context.request.post(origin + '/api/consent', { headers: { Origin: origin }, data: { consent: true } });
    await page.goto(origin + '/system-check'); await page.locator('#run-checks').click();
    await expect(page.locator('#run-checks')).toBeEnabled({ timeout: 20000 });
    const error = await page.locator('#check-error').textContent();
    if (error) throw new Error(`Actual media unavailable for ${username}: ${error}`);
    await expect(page.locator('#launch')).toBeEnabled(); await page.locator('#launch').click();
    await expect(page.locator('#question-title')).toBeVisible();
    console.log('Connected actual camera & screen:', username);
  }
  await expect(viewer.locator('#connected-count')).toHaveText('10', { timeout: 15000 });
  await expect(viewer.locator('#streaming-count')).toHaveText('10', { timeout: 15000 });
  await expect.poll(() => runtime.manager.diagnostics().candidates.filter(c => c.cameraChunks > 2 && c.screenChunks >= 1).length, { timeout: 25000 }).toBe(10);
  const camFrames = () => viewer.locator('.camera-video').evaluateAll(videos => videos.map(v => v.getVideoPlaybackQuality().totalVideoFrames));
  await expect.poll(async () => (await camFrames()).filter(n => n > 5).length, { timeout: 30000 }).toBe(10);
  pass('All ten camera streams decode simultaneously while all ten screen shares stream to server');
  await viewer.screenshot({ path: 'test-results/proctor-ten-candidates.png', fullPage: true, mask: [viewer.locator('video')] });

  // Focus CAND004 into 70%/30% split view and verify live screen share decoding & swap
  const cand4Tile = viewer.locator('.candidate-tile[data-candidate-id="CAND004"]');
  await cand4Tile.locator('.screen-pane').click();
  await expect(cand4Tile).toHaveClass(/focused/);
  await expect(cand4Tile).toHaveAttribute('data-primary', 'screen');
  await expect.poll(() => cand4Tile.locator('.screen-video').evaluate(v => v.getVideoPlaybackQuality().totalVideoFrames), { timeout: 25000 }).toBeGreaterThan(0);
  pass('Focusing CAND004 in 70/30 split view decodes its live screen share alongside all 10 live cameras');
  await cand4Tile.locator('.expand-view').click();

  const generations = new Map([...runtime.manager.candidates].map(([id, e]) => [id, { cam: e.streams.camera.generation, scr: e.streams.screen.generation }]));
  runtime.manager.candidates.get('CAND004').ws.terminate();
  await expect.poll(() => runtime.manager.candidates.get('CAND004').streams.camera.generation, { timeout: 20000 }).not.toBe(generations.get('CAND004').cam);
  await expect.poll(async () => (await camFrames()).filter(n => n > 5).length, { timeout: 30000 }).toBe(10);
  for (const [id, gen] of generations) {
    if (id !== 'CAND004' && (runtime.manager.candidates.get(id).streams.camera.generation !== gen.cam || runtime.manager.candidates.get(id).streams.screen.generation !== gen.scr)) {
      throw new Error(`${id} restarted when only CAND004 disconnected`);
    }
  }
  pass('One candidate reconnects without restarting the other nine camera/screen streams');

  const beforeCam = await camFrames();
  await viewer.waitForTimeout(15000);
  const afterCam = await camFrames();
  if (afterCam.some((value, i) => value <= beforeCam[i])) throw new Error('A candidate camera decoder stopped advancing');
  const buffers = await viewer.locator('.camera-video').evaluateAll(videos => videos.map(v => v.buffered.length ? v.buffered.end(v.buffered.length - 1) - v.buffered.start(0) : 0));
  if (buffers.some(value => value > 12)) throw new Error('Playback window exceeded the bound');
  await writeFile('test-results/proctor-capacity-metrics.json', JSON.stringify({ camFrames: afterCam, bufferedSeconds: buffers, diagnostics: runtime.manager.diagnostics(), serverHeapBytes: process.memoryUsage().heapUsed }, null, 2));
  pass('All ten live decoders continue advancing with bounded playback buffers');
  if (errors.length) throw new Error(errors.join('\n'));
  pass('No uncaught JavaScript errors during 10-candidate dual-stream capacity check');
} catch (error) { console.error(error); results.push({ name: 'Capacity suite', status: 'FAIL', detail: error.stack }); process.exitCode = 1; }
finally { await browser?.close(); await runtime.close(); await writeFile('test-results/proctor-capacity-results.json', JSON.stringify({ results, errors }, null, 2)); }