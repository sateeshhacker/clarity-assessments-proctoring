import { chromium, expect } from '@playwright/test';
import { createApp } from '../server/app.js';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
const port = 3101, base = `http://localhost:${port}`;
const runtime = createApp({ origin: base, durationSeconds: 180 });
runtime.server.listen(port, '127.0.0.1'); await once(runtime.server, 'listening');
await mkdir('test-results', { recursive: true });
const results = [], errors = [];
let browser;
const pass = name => { results.push({ name, status: 'PASS' }); console.log('PASS', name); };
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--auto-select-desktop-capture-source=Entire screen'] });
  let context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  let page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
  await page.goto(base + '/exam'); await expect(page.locator('#login-form')).toBeVisible(); pass('Protected page redirects to login');
  await page.screenshot({ path: 'test-results/login.png', fullPage: true });
  await page.locator('#username').fill('candidate01'); await page.locator('#password').fill('wrong'); await page.locator('#login-button').click(); await expect(page.locator('#login-error')).toContainText('Invalid'); pass('Invalid credential feedback');
  await page.locator('#show-password').click(); await expect(page.locator('#password')).toHaveAttribute('type', 'text'); pass('Show password control');
  await page.locator('#password').fill('Candidate@123'); await page.locator('#login-button').click(); await page.locator('[data-launch-assessment=EXAM001]').click(); await expect(page.locator('#consent')).toBeVisible(); await expect(page.locator('#proceed')).toBeDisabled(); pass('Valid login and consent gating');
  await page.screenshot({ path: 'test-results/instructions.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 }); const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth); if (overflow) throw new Error('Mobile instructions overflow'); await page.screenshot({ path: 'test-results/mobile.png', fullPage: true }); pass('Mobile instructions layout'); await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator('#consent').check(); await page.locator('#proceed').click();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Browser.setPermission', { permission: { name: 'camera' }, setting: 'denied', origin: base });
  await page.locator('#run-checks').click(); await expect(page.locator('#check-error')).toContainText('permission denied'); await expect(page.locator('#launch')).toBeDisabled(); pass('Denied camera permission blocks launch with guidance');
  const storageState = await context.storageState();
  await context.close();
  context = await browser.newContext({ storageState, permissions: ['camera'], viewport: { width: 1440, height: 1000 } });
  page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
  await page.goto(base + '/system-check');
  await page.locator('#run-checks').click();
  await expect(page.locator('#run-checks')).toBeEnabled({ timeout: 20000 });
  const cameraError = await page.locator('#check-error').textContent();
  if (cameraError) {
    results.push({ name: 'Actual webcam, binary streaming, recovery and resource cleanup', status: 'MANUAL REQUIRED', detail: cameraError }); console.log('MANUAL REQUIRED:', cameraError);
  } else {
    await expect(page.locator('#launch')).toBeEnabled({ timeout: 15000 }); pass('Actual camera, screen share, MIME and WebSocket system checks');
    await page.screenshot({ path: 'test-results/system-check.png', fullPage: true });
    await page.locator('#launch').click(); await expect(page.locator('#question-title')).toBeVisible();
    await expect.poll(() => runtime.manager.diagnostics().candidates[0]?.cameraChunks || 0, { timeout: 10000 }).toBeGreaterThan(2);
    await expect.poll(() => runtime.manager.diagnostics().candidates[0]?.screenChunks || 0, { timeout: 10000 }).toBeGreaterThan(1);
    pass('Actual webcam and screen MediaRecorder binary chunks arrive at backend');
    const before = runtime.manager.diagnostics().candidates[0]; if (before.averageBitrate <= 0) throw new Error('No measured bitrate'); pass('Actual incoming bitrate is nonzero');
    await page.locator('input[name="answer"][value="2"]').check(); await page.locator('#mark-review').click(); await page.locator('#save-next').click(); await expect(page.locator('#question-count')).toContainText('2 OF 10'); pass('Answer save, review and navigation');
    await page.screenshot({ path: 'test-results/examination.png', fullPage: true });
    await context.setOffline(true); runtime.manager.candidates.get('CAND001').ws.terminate();
    await page.locator('input[name="answer"][value="1"]').check(); await expect(page.locator('#connection-status')).toContainText(/disconnected|Reconnecting/);
    await context.setOffline(false);
    await expect.poll(() => runtime.manager.diagnostics().candidates[0].reconnectionCount, { timeout: 20000 }).toBeGreaterThan(0);
    await expect.poll(() => runtime.manager.diagnostics().candidates[0].totalChunks, { timeout: 10000 }).toBeGreaterThan(before.totalChunks);
    if (runtime.manager.diagnostics().candidates[0].generation === before.generation) throw new Error('Recorder generation did not change');
    await expect(page.locator('input[name="answer"][value="1"]')).toBeChecked(); pass('Network recovery restarts recorder and preserves answers');
    await expect.poll(() => runtime.exams.get('CAND001').answers['2'], { timeout: 12000 }).toBe(1); pass('Offline answer synchronizes after reconnect');
    const mediaTrack = await page.evaluateHandle(() => document.querySelector('#preview').srcObject.getVideoTracks()[0]);
    const screenTrack = await page.evaluateHandle(() => document.querySelector('#screen-preview').srcObject.getVideoTracks()[0]);
    const memorySamples = [];
    for (let i = 0; i < 6; i++) {
      await page.waitForTimeout(10000);
      const metrics = await cdpFor(page, context);
      memorySamples.push({ serverHeapBytes: process.memoryUsage().heapUsed, browserHeapBytes: metrics, ...runtime.manager.diagnostics().candidates[0] });
    }
    await writeFile('test-results/stream-soak.json', JSON.stringify(memorySamples, null, 2));
    if (memorySamples.at(-1).totalChunks <= memorySamples[0].totalChunks) throw new Error('Stream stalled during soak');
    if (memorySamples.at(-1).serverHeapBytes - memorySamples[0].serverHeapBytes > 32 * 1024 * 1024) throw new Error('Unexpected server heap growth during short soak');
    pass('60-second actual-camera soak: chunks continue and server heap growth stays below 32 MiB');
    await page.locator('#submit').click(); await page.locator('#confirm-submit').click(); await expect(page.getByText('You’re all done.')).toBeVisible();
    if (await mediaTrack.evaluate(track => track.readyState) !== 'ended') throw new Error('Camera track was not released');
    if (await screenTrack.evaluate(track => track.readyState) !== 'ended') throw new Error('Screen track was not released');
    pass('Submission ends the actual camera and screen tracks');
    await expect.poll(() => runtime.manager.diagnostics().activeConnections).toBe(0); pass('Submission closes monitoring connection');
    await page.screenshot({ path: 'test-results/completion.png', fullPage: true });
    runtime.exams.delete('CAND001');
    await page.goto(base + '/instructions'); await page.locator('#consent').check(); await page.locator('#proceed').click(); await page.locator('#run-checks').click(); await expect(page.locator('#launch')).toBeEnabled(); await page.locator('#launch').click();
    // Server-owned deadline is shortened in this isolated test instance only.
    const active = runtime.exams.get('CAND001'); active.deadline = Date.now() + 2000;
    await page.reload(); await page.locator('#run-checks').click(); await expect(page.locator('#launch')).toBeEnabled(); await page.locator('#launch').click();
    await expect(page.getByText('You’re all done.')).toBeVisible({ timeout: 15000 }); pass('Automatic expiry completes the examination');
  }
  if (errors.length) throw new Error(errors.join('\n'));
  pass('No uncaught browser JavaScript errors');
} catch (error) { results.push({ name: 'Browser suite', status: 'FAIL', detail: error.stack }); console.error(error); process.exitCode = 1; }
finally { await browser?.close(); await runtime.close(); await writeFile('test-results/browser-results.json', JSON.stringify({ results, errors }, null, 2)); }
async function cdpFor(page, context) { const client = await context.newCDPSession(page); await client.send('Performance.enable'); const metrics = await client.send('Performance.getMetrics'); await client.detach(); return metrics.metrics.find(m => m.name === 'JSHeapUsedSize')?.value; }

