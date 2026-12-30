import { WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';

const STREAM_KINDS = ['camera', 'screen'];
const MAX_CHAT_HISTORY = 200;
const emptyStream = () => ({ streaming: false, generation: null, generationStartedAt: null, chunks: 0, bytes: 0, firstChunkAt: null, lastChunkAt: null });
const bitrateOf = s => s.firstChunkAt ? Math.round(s.bytes * 8000 / Math.max(1000, (s.streaming ? Date.now() : s.lastChunkAt) - s.firstChunkAt)) : 0;

export class SessionManager {
  constructor() { this.candidates = new Map(); this.proctors = new Map(); this.chatMessages = []; }
  registerCandidate(candidate, ws, sessionId) {
    const old = this.candidates.get(candidate.id);
    if (old?.ws && old.ws.readyState !== WebSocket.CLOSED) throw new Error('Candidate already has an active connection. Close the other tab first.');
    const assigned = [...this.candidates.values()].filter(c => c.proctorId === candidate.proctorId && c.id !== candidate.id && c.connected);
    if (assigned.length >= 10) throw new Error('Proctor capacity reached.');
    const streams = old?.streams || { camera: emptyStream(), screen: emptyStream() };
    for (const kind of STREAM_KINDS) { streams[kind].streaming = false; streams[kind].generation = null; }
    const entry = { id: candidate.id, proctorId: candidate.proctorId, chunks: 0, bytes: 0, firstChunkAt: null, lastChunkAt: null, ...old, proctorId: candidate.proctorId, streams, ws, sessionId, connected: true, streaming: false, cameraActive: null, screenActive: null, registered: false, generation: null, reconnects: (old?.reconnects ?? -1) + 1 };
    this.candidates.set(candidate.id, entry); return entry;
  }
  registerProctor(id, ws, sessionId) {
    const old = this.proctors.get(id);
    if (old?.ws && old.ws.readyState !== WebSocket.CLOSED) throw new Error('Proctor already has an active dashboard.');
    const entry = { id, ws, sessionId, registered: false, selected: new Set(), screenSelected: new Set(), generations: new Map(), restartTimes: new Map() };
    this.proctors.set(id, entry);
    return entry;
  }
  setSubscriptions(proctor, ids, screenIds = ids) {
    const selected = new Set(ids);
    const screenSelected = new Set(screenIds);
    for (const id of proctor.selected) if (!selected.has(id)) proctor.generations.delete(`${id}:camera`);
    for (const id of proctor.screenSelected) if (!screenSelected.has(id)) proctor.generations.delete(`${id}:screen`);
    for (const id of selected) if (!proctor.selected.has(id)) {
      proctor.generations.delete(`${id}:camera`);
      this.requestRestart(proctor, id, 'camera');
    }
    for (const id of screenSelected) if (!proctor.screenSelected.has(id)) {
      proctor.generations.delete(`${id}:screen`);
      this.requestRestart(proctor, id, 'screen');
    }
    proctor.selected = selected;
    proctor.screenSelected = screenSelected;
  }
  requestRestart(proctor, id, streamKind) {
    if (!streamKind) {
      let sent = false;
      for (const kind of STREAM_KINDS) if (this.requestRestart(proctor, id, kind)) sent = true;
      return sent;
    }
    const entry = this.candidates.get(id);
    const stream = entry?.streams?.[streamKind];
    if (!stream?.streaming || entry.proctorId !== proctor.id || entry.ws?.readyState !== WebSocket.OPEN) return false;
    const key = `${id}:${streamKind}`;
    if (Date.now() - (proctor.restartTimes.get(key) || 0) < 3000) return false;
    proctor.restartTimes.set(key, Date.now());
    // Never forward dependent chunks to a viewer that missed this generation's header.
    proctor.generations.delete(key);
    entry.ws.send(JSON.stringify({ type: 'RESTART_STREAM', streamKind, reason: 'Viewer needs stream initialization' }));
    return true;
  }
  forward(entry, payload, binary = false, streamKind = 'camera') {
    const proctor = this.proctors.get(entry.proctorId);
    const subscribed = streamKind === 'screen' ? proctor?.screenSelected?.has(entry.id) : proctor?.selected.has(entry.id);
    if (!proctor?.registered || !subscribed || proctor.ws.readyState !== WebSocket.OPEN) return;
    const key = `${entry.id}:${streamKind}`;
    const stream = entry.streams[streamKind];
    if (binary && proctor.generations.get(key) !== stream.generation) return;
    if (proctor.ws.bufferedAmount + (binary ? payload.length : 4096) > 2 * 1048576) { proctor.ws.close(1013, 'Slow receiver; reconnect and request a new stream'); return; }
    if (!binary && payload.type === 'STREAM_STARTED') proctor.generations.set(key, stream.generation);
    if (!binary && payload.type === 'STREAM_STOPPED') proctor.generations.delete(key);
    if (binary) {
      proctor.ws.send(JSON.stringify({ type: 'CHUNK_METADATA', candidateId: entry.id, streamKind, generation: stream.generation, bytes: payload.length }));
    }
    proctor.ws.send(binary ? payload : JSON.stringify({ ...payload, candidateId: entry.id, streamKind }), { binary });
  }
  addChatMessage(message) {
    const record = { id: randomUUID(), timestamp: Date.now(), ...message };
    this.chatMessages.push(record);
    if (this.chatMessages.length > MAX_CHAT_HISTORY) this.chatMessages.shift();
    return record;
  }
  chatHistoryForCandidate(candidateId, proctorId) {
    return this.chatMessages.filter(m => m.proctorId === proctorId && (m.scope === 'all' || m.candidateId === candidateId));
  }
  chatHistoryForProctor(proctorId) {
    return this.chatMessages.filter(m => m.proctorId === proctorId);
  }
  sendChatToProctor(proctorId, record) {
    const proctor = this.proctors.get(proctorId);
    if (proctor?.registered && proctor.ws?.readyState === WebSocket.OPEN) {
      proctor.ws.send(JSON.stringify({ type: 'CHAT_MESSAGE', message: record }));
    }
  }
  sendChatToCandidate(candidateId, record) {
    const entry = this.candidates.get(candidateId);
    if (entry?.registered && entry.ws?.readyState === WebSocket.OPEN) {
      entry.ws.send(JSON.stringify({ type: 'CHAT_MESSAGE', message: record }));
    }
  }
  diagnostics(id) {
    const all = [...this.candidates.values()];
    return {
      activeConnections: all.filter(e => e.connected).length,
      candidates: all.filter(e => !id || e.id === id).map(e => ({
        candidateId: e.id, proctorId: e.proctorId, connected: e.connected, streaming: e.streaming,
        totalChunks: e.chunks, totalBytes: e.bytes, averageBitrate: bitrateOf(e),
        lastChunkAt: e.lastChunkAt ? new Date(e.lastChunkAt).toISOString() : null,
        streamingDurationSeconds: e.firstChunkAt ? Math.round(((e.streaming ? Date.now() : e.lastChunkAt) - e.firstChunkAt) / 1000) : 0,
        reconnectionCount: e.reconnects, generation: e.generation,
        cameraStreaming: e.streams.camera.streaming, cameraChunks: e.streams.camera.chunks, cameraBytes: e.streams.camera.bytes, cameraBitrate: bitrateOf(e.streams.camera), cameraGeneration: e.streams.camera.generation,
        screenStreaming: e.streams.screen.streaming, screenChunks: e.streams.screen.chunks, screenBytes: e.streams.screen.bytes, screenBitrate: bitrateOf(e.streams.screen), screenLastChunkAt: e.streams.screen.lastChunkAt ? new Date(e.streams.screen.lastChunkAt).toISOString() : null, screenGeneration: e.streams.screen.generation,
      })),
    };
  }
  closeSession(sid) { for (const e of [...this.candidates.values(), ...this.proctors.values()]) if (e.sessionId === sid) e.ws?.close(1008, 'Session ended'); }
}