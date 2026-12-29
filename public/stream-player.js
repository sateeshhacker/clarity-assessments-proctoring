// One independent MediaSource decoder per candidate and recorder generation.
// No Blob recordings or replay cache: pending bytes and buffered time are bounded.
export class StreamPlayer {
  constructor(video, onState, onRestart) {
    this.video = video;
    this.onState = onState;
    this.onRestart = onRestart;
    this.queue = [];
    this.queuedBytes = 0;
    this.generation = null;
    this.lastDataAt = 0;
    this.lastProgressAt = 0;
    this.video.onplaying = () => {
      this.lastProgressAt = Date.now();
      this.onState('Playing live video', 'live');
    };
    this.video.ontimeupdate = () => { this.lastProgressAt = Date.now(); };
    this.video.onerror = () => { if (this.generation) this.fail('Decoder interrupted. Recovering…'); };
    this.watchdog = setInterval(() => {
      if (this.generation && Date.now() - this.lastProgressAt > 12000) this.fail('Playback stalled. Requesting a fresh stream…');
    }, 2000);
  }

  start({ generation, mimeType }) {
    this.reset();
    if (!window.MediaSource || !MediaSource.isTypeSupported(mimeType)) {
      this.onState(`Playback unsupported for ${mimeType}. Use current Chrome or Edge.`, 'error');
      return;
    }
    this.generation = generation;
    this.lastProgressAt = Date.now();
    this.onState('Receiving stream initialization…', 'waiting');
    const source = new MediaSource();
    this.source = source;
    this.url = URL.createObjectURL(source);
    this.video.src = this.url;
    source.addEventListener('sourceopen', () => {
      if (this.source !== source || !this.generation) return;
      try {
        this.buffer = source.addSourceBuffer(mimeType);
        this.buffer.addEventListener('updateend', () => {
          if (this.source !== source) return;
          this.followLiveEdge();
          this.pump();
        });
        this.buffer.addEventListener('error', () => {
          if (this.source === source) this.fail('Stream decoding failed. Recovering…');
        });
        this.pump();
      } catch { this.fail('Unable to initialize playback. Recovering…'); }
    }, { once: true });
  }

  append(data, generation) {
    if (this.generation !== generation) return;
    if (this.queuedBytes + data.byteLength > 1024 * 1024 || this.queue.length >= 120) {
      this.fail('Playback queue full. Restarting at the live edge…');
      return;
    }
    this.lastDataAt = Date.now();
    this.queue.push(data);
    this.queuedBytes += data.byteLength;
    this.pump();
  }

  followLiveEdge() {
    if (!this.buffer?.buffered.length) return;
    const start = this.buffer.buffered.start(0);
    const end = this.buffer.buffered.end(this.buffer.buffered.length - 1);
    if (end - this.video.currentTime > 1.8 || this.video.currentTime < start || this.video.currentTime > end + 0.5) {
      this.video.currentTime = Math.max(start, end - 0.4);
    }
    if (this.video.paused) this.video.play().catch(() => this.onState('Select Resume playback to allow video.', 'waiting'));
  }

  pump() {
    const buffer = this.buffer;
    if (!buffer || buffer.updating || this.source?.readyState !== 'open') return;
    try {
      // Keep only a small recent playback window; remove requires updateend too.
      if (buffer.buffered.length) {
        const end = buffer.buffered.end(buffer.buffered.length - 1);
        const trimTo = Math.min(end - 6, this.video.currentTime - 2);
        if (trimTo > buffer.buffered.start(0) + 3) { buffer.remove(0, trimTo); return; }
      }
      const next = this.queue.shift();
      if (!next) return;
      this.queuedBytes -= next.byteLength;
      buffer.appendBuffer(next);
    } catch { this.fail('Playback buffer unavailable. Recovering…'); }
  }

  fail(message) {
    this.reset();
    this.onState(message, 'waiting');
    this.onRestart();
  }

  reset(message) {
    this.generation = null;
    this.queue = [];
    this.queuedBytes = 0;
    const source = this.source;
    this.source = null;
    if (this.buffer && source?.readyState === 'open') {
      try { if (this.buffer.updating) this.buffer.abort(); source.removeSourceBuffer(this.buffer); } catch {}
    }
    this.buffer = null;
    this.video.pause();
    this.video.removeAttribute('src');
    this.video.load();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
    if (message) this.onState(message, 'waiting');
  }

  destroy() {
    clearInterval(this.watchdog);
    this.video.onplaying = null;
    this.video.ontimeupdate = null;
    this.video.onerror = null;
    this.reset();
  }
}
