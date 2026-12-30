import { createApp } from './app.js';
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
const origin = process.env.APP_ORIGIN || process.env.RENDER_EXTERNAL_URL || `http://localhost:${port}`;
const runtime = createApp({ origin, diagnosticsLog: true, assessmentDataFile: process.env.ASSESSMENT_DATA_FILE || 'data/assessments.json' });
runtime.server.listen(port, host, () => {
  console.log(`Candidate portal: ${origin}`);
  console.log(`Proctor portal: ${origin}/proctor`);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await runtime.close(); process.exit(0); });