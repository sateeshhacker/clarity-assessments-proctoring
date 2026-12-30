import { scryptSync, timingSafeEqual } from 'node:crypto';
const salt = 'assessment-local-poc';
const passwordHash = scryptSync(process.env.CANDIDATE_PASSWORD || 'Candidate@123', salt, 64);
export const candidates = new Map(
  Array.from({ length: 10 }, (_, index) => {
    const num = String(index + 1).padStart(2, '0');
    const idNum = String(index + 1).padStart(3, '0');
    const username = `candidate${num}`;
    return [
      username,
      {
        name: `Test Candidate ${num}`,
        id: `CAND${idNum}`,
        username,
        examId: 'EXAM001',
        proctorId: 'PROCTOR001',
        examName: 'General Aptitude Assessment',
        durationSeconds: 1800,
        passwordHash,
      },
    ];
  })
);
export const proctors = new Map(Array.from({ length: 3 }, (_, index) => {
  const num = String(index + 1).padStart(2, '0');
  const username = `proctor${num}`;
  return [username, { name: `Test Proctor ${num}`, id: `PROCTOR${String(index + 1).padStart(3, '0')}`, username, passwordHash: scryptSync(process.env.PROCTOR_PASSWORD || 'Proctor@123', salt, 64) }];
}));
export function verifyPassword(password, candidate) { return timingSafeEqual(scryptSync(password, salt, 64), candidate?.passwordHash || Buffer.alloc(64)); }
export function publicCandidate(c) { const { passwordHash, ...safe } = c; return safe; }
export const video = { width: 640, height: 360, frameRate: 15, bitrate: 300000, chunkMs: 250, maxBufferedBytes: 1048576, mimeTypes: ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm', 'video/mp4'] };
export const screen = { width: 1280, height: 720, frameRate: 5, bitrate: 350000, chunkMs: 500, maxBufferedBytes: 1048576, mimeTypes: ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm', 'video/mp4'] };