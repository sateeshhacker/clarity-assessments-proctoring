const KINDS = ['camera', 'screen'];

export class Monitor {
  constructor(videoConfig, screenConfig, onStatus, onChat) {
    this.configs = { camera: videoConfig, screen: screenConfig || videoConfig };
    this.onStatus = onStatus;
    this.onChat = onChat;
    this.status = { camera: false, screen: false, connected: false, transmitting: false, screenTransmitting: false, reconnecting: false, message: 'Camera and screen not started', startedAt: null };
    this.channels = {
      camera: { stream: null, recorder: null, restartTimer: null, mimeType: null },
      screen: { stream: null, recorder: null, restartTimer: null, mimeType: null },
    };
    this.running = false; this.attempt = 0; this.activeExam = false; this.ws = null;
  }

  update(patch = {}) {
    const prevCamera = this.status.camera, prevScreen = this.status.screen, prevConnected = this.status.connected;
    Object.assign(this.status, patch);
    if (this.status.connected && (prevCamera !== this.status.camera || prevScreen !== this.status.screen || prevConnected !== this.status.connected)) {
      this.send('CANDIDATE_STATUS', { cameraActive: this.status.camera, screenActive: this.status.screen });
    }
    this.onStatus(this.status);
  }

  selectMimeType(kind) {
    const supported = this.configs[kind].mimeTypes.find(type => MediaRecorder.isTypeSupported(type));
    if (!supported) throw new Error(`This browser has no supported ${kind} recording format.`);
    this.channels[kind].mimeType = supported;
    return supported;
  }

  async camera(video) {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !window.WebSocket) throw new Error('Use a current Chrome, Edge, Firefox or Safari browser on localhost or HTTPS.');
    this.selectMimeType('camera');
    this.stopTracks('camera');
    try {
      const cfg = this.configs.camera;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { width: { ideal: cfg.width }, height: { ideal: cfg.height }, frameRate: { ideal: cfg.frameRate, max: cfg.frameRate } } });
      this.channels.camera.stream = stream;
      this.attach(video, 'camera');
      for (const track of stream.getVideoTracks()) {
        track.onended = () => { this.stopRecorder('camera'); this.update({ camera: false, transmitting: false, message: 'Camera disconnected. Restore it with Retry camera.' }); };
        track.onmute = () => this.update({ camera: false, message: 'Camera is temporarily unavailable.' });
        track.onunmute = () => this.update({ camera: true, message: 'Camera restored.' });
      }
      this.update({ camera: true, message: this.status.screen ? 'Camera and screen ready' : 'Camera ready; share your screen next.' });
    } catch (error) {
      const messages = {
        NotAllowedError: 'Camera permission denied. Allow camera access in your browser site settings, then retry.',
        NotFoundError: 'No camera was found. Connect a webcam, then retry.',
        NotReadableError: 'The camera is busy or unavailable. Close other camera apps, then retry.',
        OverconstrainedError: 'The camera cannot use these settings. Try another camera.',
      };
      throw new Error(messages[error.name] || error.message || 'Unable to open camera.');
    }
  }

  async screen(video) {
    if (!navigator.mediaDevices?.getDisplayMedia || !window.MediaRecorder || !window.WebSocket) throw new Error('Screen sharing is not supported in this browser.');
    this.selectMimeType('screen');
    this.stopTracks('screen');
    try {
      const cfg = this.configs.screen;
      const stream = await navigator.mediaDevices.getDisplayMedia({ audio: false, video: { width: { ideal: cfg.width }, height: { ideal: cfg.height }, frameRate: { ideal: cfg.frameRate, max: cfg.frameRate } } });
      this.channels.screen.stream = stream;
      this.attach(video, 'screen');
      for (const track of stream.getVideoTracks()) {
        track.onended = () => { this.stopRecorder('screen'); this.update({ screen: false, screenTransmitting: false, message: 'Screen sharing stopped. Select Share screen to resume.' }); };
      }
      this.update({ screen: true, message: this.status.camera ? 'Camera and screen ready' : 'Screen sharing ready.' });
    } catch (error) {
      const messages = {
        NotAllowedError: 'Screen sharing permission denied or canceled. Select Share screen and choose your screen to continue.',
        NotFoundError: 'No screen source was available to share.',
        AbortError: 'Screen sharing was canceled. Select Share screen to try again.',
      };
      throw new Error(messages[error.name] || error.message || 'Unable to start screen sharing.');
    }
  }

  attach(video, kind = 'camera') {
    const stream = this.channels[kind]?.stream;
    if (video && stream) { video.srcObject = stream; video.play().catch(() => {}); }
  }

  connect() {
    if (this.running && this.ws && this.ws.readyState < 3) return;
    this.running = true; clearTimeout(this.retryTimer);
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`);
    this.ws = ws;
    this.update({ reconnecting: this.attempt > 0, message: this.attempt ? 'Reconnecting to monitoring server…' : 'Connecting to monitoring server…' });
    const timeout = setTimeout(() => { ws.close(); }, 8000);
    ws.onopen = () => { this.send('REGISTER_CANDIDATE'); };
    ws.onmessage = event => {
      let data; try { data = JSON.parse(event.data); } catch { return; }
      if (data.type === 'CONNECTION_ESTABLISHED') {
        clearTimeout(timeout); this.attempt = 0; this.lastHeartbeat = Date.now();
        this.update({ connected: true, reconnecting: false, message: 'Monitoring connection ready' });
        clearInterval(this.heartbeat);
        this.heartbeat = setInterval(() => { if (Date.now() - this.lastHeartbeat > 25000) ws.close(); else this.send('HEARTBEAT'); }, 8000);
        if (this.activeExam) { this.send('EXAM_STARTED'); this.startRecorder(); }
      }
      if (data.type === 'HEARTBEAT') this.lastHeartbeat = Date.now();
      if (data.type === 'CHAT_HISTORY') this.onChat?.({ type: 'history', messages: data.messages || [] });
      if (data.type === 'CHAT_MESSAGE' && data.message) this.onChat?.({ type: 'message', message: data.message });
      if (data.type === 'RESTART_STREAM' && this.activeExam) {
        const kinds = data.streamKind && KINDS.includes(data.streamKind) ? [data.streamKind] : KINDS;
        for (const kind of kinds) { this.stopRecorder(kind); this.startRecorder(kind); }
      }
      if (data.type === 'ERROR') this.update({ message: data.message });
    };
    ws.onerror = () => this.update({ message: 'Monitoring connection unavailable. Check your network and close any other candidate tab.' });
    ws.onclose = event => {
      if (this.ws !== ws) return;
      clearTimeout(timeout); clearInterval(this.heartbeat); this.stopRecorder();
      this.update({ connected: false, transmitting: false, screenTransmitting: false });
      if (!this.running) return;
      if (event.code === 1008 || event.code === 1000) { this.running = false; this.update({ reconnecting: false, message: event.reason || 'Monitoring session ended. Sign in again if needed.' }); return; }
      const delay = Math.min(30000, 1000 * 2 ** Math.min(this.attempt++, 5)) + Math.random() * 500;
      this.update({ reconnecting: true, message: 'Connection lost. Reconnecting automatically; answers stay on this device.' });
      this.retryTimer = setTimeout(() => this.connect(), delay);
    };
  }

  send(type, data = {}) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type, ...data })); }

  sendChat(text) {
    if (!this.status.connected || this.ws?.readyState !== WebSocket.OPEN) return false;
    this.send('CHAT_MESSAGE', { text });
    return true;
  }

  startExam() { this.activeExam = true; this.send('EXAM_STARTED'); this.startRecorder(); }

  startRecorder(kind) {
    if (!kind) { for (const k of KINDS) this.startRecorder(k); return; }
    const channel = this.channels[kind], cfg = this.configs[kind];
    if (!this.activeExam || !this.status.connected || !this.status[kind] || channel.recorder || !this.running) return;
    if (this.ws.bufferedAmount > cfg.maxBufferedBytes / 2) { channel.restartTimer = setTimeout(() => this.startRecorder(kind), 500); return; }
    const mimeType = channel.mimeType || this.selectMimeType(kind);
    const generation = crypto.randomUUID();
    let recorder;
    try { recorder = new MediaRecorder(channel.stream, { mimeType, videoBitsPerSecond: cfg.bitrate }); } catch (error) { this.update({ message: `${kind} recording unavailable: ${error.message}` }); return; }
    channel.recorder = recorder;
    this.send('STREAM_STARTED', { streamKind: kind, mimeType, generation });
    const kindByte = Uint8Array.of(kind === 'screen' ? 2 : 1);
    recorder.ondataavailable = event => {
      if (channel.recorder !== recorder || !event.data.size) return;
      if (this.ws?.readyState !== WebSocket.OPEN || this.ws.bufferedAmount + event.data.size > cfg.maxBufferedBytes || event.data.size > 512 * 1024) {
        this.stopRecorder(kind);
        this.update({ ...(kind === 'camera' ? { transmitting: false } : { screenTransmitting: false }), message: 'Network congestion. Restarting the recording stream…' });
        channel.restartTimer = setTimeout(() => this.startRecorder(kind), 1000);
        return;
      }
      this.ws.send(new Blob([kindByte, event.data]));
      this.update({ ...(kind === 'camera' ? { transmitting: true } : { screenTransmitting: true }), startedAt: this.status.startedAt || Date.now(), message: 'Camera and screen transmitting' });
    };
    recorder.onerror = () => {
      this.stopRecorder(kind);
      this.update({ ...(kind === 'camera' ? { transmitting: false } : { screenTransmitting: false }), message: `${kind === 'screen' ? 'Screen' : 'Camera'} recording failed. Use recovery controls.` });
    };
    try { recorder.start(cfg.chunkMs); } catch (error) { this.stopRecorder(kind); this.update({ message: error.message }); }
  }

  stopRecorder(kind) {
    if (!kind) { for (const k of KINDS) this.stopRecorder(k); return; }
    const channel = this.channels[kind];
    clearTimeout(channel.restartTimer);
    const recorder = channel.recorder;
    channel.recorder = null;
    if (recorder && recorder.state !== 'inactive') { recorder.ondataavailable = null; recorder.onerror = null; recorder.stop(); }
    if (recorder) this.send('STREAM_STOPPED', { streamKind: kind });
    this.update(kind === 'camera' ? { transmitting: false } : { screenTransmitting: false });
  }

  stopTracks(kind) {
    if (!kind) { for (const k of KINDS) this.stopTracks(k); return; }
    const channel = this.channels[kind];
    channel.stream?.getTracks().forEach(track => { track.onended = null; track.onmute = null; track.onunmute = null; track.stop(); });
    channel.stream = null;
  }

  cleanup() {
    this.running = false; this.activeExam = false;
    clearTimeout(this.retryTimer); clearInterval(this.heartbeat);
    this.stopRecorder(); this.stopTracks();
    this.ws?.close(1000, 'Candidate left');
    this.update({ camera: false, screen: false, connected: false, transmitting: false, screenTransmitting: false, reconnecting: false });
  }
}