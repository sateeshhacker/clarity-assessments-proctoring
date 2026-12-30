import { mountQuestionAuthor } from './question-author.js';
import { mountAssessments } from './assessment-admin.js';
import { StreamPlayer } from './stream-player.js';
import { icon, headerMarkup, dashboardMarkup } from './proctor-layout.js';

const root = document.querySelector('#proctor-app');
const tiles = new Map();
const unreadCounts = new Map();
const flaggedIds = new Set();
let activeFilter = 'all', chatOpen = false, uiTimer, roster = [], clockOffset = 0;
let account, socket, retryTimer, connectionTimer, heartbeat, retryAttempt = 0;
let running = false, connected = false, pendingChunk = null, lastHeartbeat = 0, focusedId = null, chatMessages = [];
const $ = id => document.getElementById(id);
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

async function api(path, body) {
  let response;
  try {
    response = await fetch(`/api/proctor${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000),
    });
  } catch { throw new Error('Cannot reach the server. Check your connection and retry.'); }
  const data = await response.json();
  if (!response.ok) { const error = new Error(data.error || 'Request failed'); error.status = response.status; throw error; }
  return data;
}

function header(signedIn = false) { return headerMarkup(signedIn ? account : null); }

function login(message = '') {
  cleanup();
  root.innerHTML = header() + `<main class="proctor-login"><section class="proctor-intro"><div class="eyebrow">ONE WORKSPACE. EVERY CANDIDATE.</div><h1>Keep a clear view<br>of every assessment.</h1><p>Live webcam feeds, screen sharing, and real-time chat for the candidates assigned to you.</p><div class="proctor-benefits"><span>◉ 10 live camera & screen streams</span><span>◧ Interactive camera & screen focus</span><span>✉ Broadcast & individual candidate chat</span></div></section><form id="proctor-login-form" class="login-form card"><div class="eyebrow">AUTHORIZED PROCTORS</div><h2>Proctor sign in</h2><p>Use your proctor credentials to open your monitoring workspace.</p><label for="proctor-username">Username</label><input id="proctor-username" autocomplete="username" maxlength="100" required><label for="proctor-password">Password</label><div class="password-field"><input id="proctor-password" type="password" autocomplete="current-password" maxlength="256" required><button id="proctor-show-password" type="button" aria-label="Show password">Show</button></div><p class="error" role="alert" id="proctor-login-error">${escape(message)}</p><button id="proctor-sign-in" class="primary full">Open monitoring workspace →</button><p class="help-text">Your proctor session is separate from the candidate portal.</p></form></main>`;
  $('proctor-show-password').onclick = () => {
    const show = $('proctor-password').type === 'password';
    $('proctor-password').type = show ? 'text' : 'password';
    $('proctor-show-password').textContent = show ? 'Hide' : 'Show';
    $('proctor-show-password').setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  };
  $('proctor-login-form').onsubmit = async event => {
    event.preventDefault();
    $('proctor-sign-in').disabled = true;
    $('proctor-sign-in').textContent = 'Signing in…';
    $('proctor-login-error').textContent = '';
    try {
      const data = await api('/login', { username: $('proctor-username').value.trim(), password: $('proctor-password').value });
      account = data.proctor;
      history.replaceState({}, '', '/proctor');
      await dashboard();
    } catch (error) {
      if ($('proctor-login-error')) $('proctor-login-error').textContent = error.message;
      if ($('proctor-sign-in')) { $('proctor-sign-in').disabled = false; $('proctor-sign-in').textContent = 'Open monitoring workspace →'; }
    }
  };
}

async function dashboard() {
  const data = await api('/candidates');
  root.innerHTML = dashboardMarkup(account);
  const loadAssessments = mountAssessments(api);
  const loadQuestions = mountQuestionAuthor(api);
  const tabs = ['monitoring', 'assessments', 'questions'];
  const switchTab = async name => {
    for (const tab of tabs) {
      const active = tab === name;
      $(tab === 'assessments' ? 'assessment-panel' : `${tab}-panel`).hidden = !active;
      $(`${tab}-tab`).setAttribute('aria-selected', String(active)); $(`${tab}-tab`).tabIndex = active ? 0 : -1;
    }
    if (name === 'assessments') await loadAssessments();
    if (name === 'questions') await loadQuestions();
  };
  tabs.forEach(name => { $(`${name}-tab`).onclick = () => switchTab(name); });
  document.querySelector('.portal-tabs').onkeydown = event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const current = tabs.findIndex(name => $(`${name}-tab`).getAttribute('aria-selected') === 'true');
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? 2 : (current + (event.key === 'ArrowLeft' ? 2 : 1)) % 3;
    $(`${tabs[next]}-tab`).focus(); switchTab(tabs[next]);
  };
  $('proctor-logout').onclick = async () => {
    cleanup();
    try { await api('/logout', {}); history.replaceState({}, '', '/proctor/login'); login(); }
    catch (error) { $('proctor-banner').textContent = error.message; }
  };
  $('proctor-reconnect').onclick = () => {
    running = true;
    clearTimeout(retryTimer);
    if (socket && socket.readyState < WebSocket.CLOSED) socket.close(4000, 'Viewer reconnect');
    else connect();
  };
  $('candidate-search').oninput = filterTiles;
  $('focus-back-btn').onclick = () => setFocus(null);
  document.querySelectorAll('[data-filter]').forEach(button => button.onclick = () => {
    activeFilter = button.dataset.filter;
    document.querySelectorAll('[data-filter]').forEach(item => { item.classList.toggle('active', item === button); item.setAttribute('aria-pressed', String(item === button)); });
    if (focusedId) setFocus(null);
    filterTiles();
  });
  $('toggle-chat').onclick = () => { if (focusedId) { $('proctor-focus-chat-input').focus(); return; } chatOpen = !chatOpen; applyPanelLayout(); };
  $('close-home-chat').onclick = () => { chatOpen = false; applyPanelLayout(); };
  $('toggle-details').onclick = () => { const visible = $('candidate-grid').classList.toggle('show-details'); $('toggle-details').setAttribute('aria-pressed', String(visible)); };
  $('export-status').onclick = exportStatus;
  $('workspace-fullscreen').onclick = async () => { try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); } catch { $('proctor-banner').textContent = 'Full screen is unavailable in this browser window.'; } };
  $('focus-flag').onclick = () => { const tile = tiles.get(focusedId); if (tile) toggleFlag(tile); };
  try { const stored = JSON.parse(sessionStorage.getItem(`proctor-flags:${account.id}`) || '[]'); if (Array.isArray(stored)) stored.slice(0, 10).forEach(id => flaggedIds.add(id)); } catch {}
  $('proctor-home-chat-form').onsubmit = event => {
    event.preventDefault();
    const text = $('proctor-home-chat-input').value.trim();
    const target = $('proctor-chat-target').value;
    if (!text) return;
    if (!connected) { $('proctor-home-chat-error').textContent = 'Monitoring connection unavailable.'; return; }
    send('CHAT_MESSAGE', { target, text });
    $('proctor-home-chat-input').value = '';
    $('proctor-home-chat-error').textContent = '';
  };
  $('proctor-focus-chat-form').onsubmit = event => {
    event.preventDefault();
    const text = $('proctor-focus-chat-input').value.trim();
    if (!text || !focusedId) return;
    if (!connected) { $('proctor-focus-chat-error').textContent = 'Monitoring connection unavailable.'; return; }
    send('CHAT_MESSAGE', { target: focusedId, text });
    $('proctor-focus-chat-input').value = '';
    $('proctor-focus-chat-error').textContent = '';
  };
  applySnapshot(data.candidates);
  drawChats();
  if (!window.MediaSource) $('proctor-banner').textContent = 'This browser cannot play MediaSource streams. Open this portal in current Chrome or Edge. Status monitoring is still available.';
  running = true;
  uiTimer = setInterval(() => { updateSessionClock(); drawRailFrames(); }, 1000);
  connect();
}

function updateChatTargetOptions(candidates) {
  const select = $('proctor-chat-target');
  if (!select) return;
  const previous = select.value;
  select.innerHTML = '<option value="all">All candidates (broadcast)</option>' +
    candidates.map(c => `<option value="${escape(c.candidateId)}">${escape(c.name)} (${escape(c.candidateId)})</option>`).join('');
  if (previous && (previous === 'all' || candidates.some(c => c.candidateId === previous))) select.value = previous;
}

function renderChatList(container, messages, showReplyActions) {
  if (!container) return;
  if (!messages.length) {
    container.innerHTML = '<p class="chat-empty">No messages yet.</p>';
    return;
  }
  container.innerHTML = messages.map(m => {
    const isProctor = m.senderRole === 'proctor';
    const label = isProctor
      ? (m.scope === 'all' ? 'You → All candidates' : `You → ${escape(m.candidateId)}`)
      : `${escape(m.senderName || m.candidateId)} (${escape(m.candidateId)})`;
    const time = new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const actions = showReplyActions && !isProctor && m.candidateId
      ? `<div class="chat-item-actions"><button type="button" class="text-button chat-reply-btn" data-reply-id="${escape(m.candidateId)}">Reply</button><button type="button" class="text-button chat-focus-btn" data-focus-id="${escape(m.candidateId)}">View candidate</button></div>`
      : '';
    return `<div class="proctor-chat-item ${isProctor ? 'from-proctor' : 'from-candidate'} ${m.scope === 'all' ? 'broadcast' : ''}"><div class="chat-item-head"><b>${label}</b><span>${escape(time)}</span></div><p>${escape(m.text)}</p>${actions}</div>`;
  }).join('');
  if (showReplyActions) {
    container.querySelectorAll('[data-reply-id]').forEach(btn => btn.onclick = () => {
      $('proctor-chat-target').value = btn.dataset.replyId;
      $('proctor-home-chat-input').focus();
    });
    container.querySelectorAll('[data-focus-id]').forEach(btn => btn.onclick = () => {
      setFocus(btn.dataset.focusId, 'camera');
    });
  }
  container.scrollTop = container.scrollHeight;
}

function drawChats() {
  if ($('home-chat-count')) $('home-chat-count').textContent = chatMessages.length;
  if ($('messages-dot')) $('messages-dot').hidden = ![...unreadCounts.values()].some(n => n > 0);
  renderChatList($('proctor-home-chat-messages'), chatMessages, true);
  if (focusedId) {
    const filtered = chatMessages.filter(m => m.scope === 'all' || m.candidateId === focusedId);
    renderChatList($('proctor-focus-chat-messages'), filtered, false);
  }
}

function setFocus(candidateId, primary = 'camera') {
  focusedId = candidateId;
  if (candidateId) unreadCounts.delete(candidateId);
  const workspace = $('proctor-workspace'), grid = $('candidate-grid');
  if (workspace) workspace.classList.toggle('is-focused', !!candidateId);
  if (grid) grid.classList.toggle('has-focus', !!candidateId);
  if ($('proctor-summary')) $('proctor-summary').hidden = !!candidateId;
  if ($('proctor-toolbar')) $('proctor-toolbar').hidden = !!candidateId;
  applyPanelLayout();
  if ($('focus-summary')) $('focus-summary').hidden = !candidateId;
  if ($('candidate-rail')) $('candidate-rail').hidden = !candidateId;

  const selectedTile = candidateId ? tiles.get(candidateId) : null;
  if ($('workspace-title')) $('workspace-title').textContent = selectedTile ? `${selectedTile.state.name} (${selectedTile.state.candidateId})` : 'Assessment overview';
  if ($('workspace-subtitle')) $('workspace-subtitle').textContent = selectedTile
    ? `Focused monitoring · ${selectedTile.state.examName} (${selectedTile.state.examId}). Click camera or screen to enlarge.`
    : `Welcome, ${account.name}. Click any candidate’s camera or screen preview to focus.`;
  if (selectedTile && $('focus-chat-title')) {
    $('focus-chat-title').textContent = `Chat with ${selectedTile.state.name}`;
    $('focus-chat-subtitle').textContent = `${selectedTile.state.candidateId} · Direct replies & broadcasts`;
  }

  for (const [id, tile] of tiles) {
    const isFocused = id === candidateId;
    tile.element.classList.toggle('focused', isFocused);
    tile.element.dataset.primary = isFocused ? primary : 'camera';
    const focusBtn = tile.element.querySelector('.expand-view');
    focusBtn.setAttribute('aria-expanded', String(isFocused));
    focusBtn.innerHTML = icon(isFocused ? 'grid' : 'expand');
    focusBtn.setAttribute('aria-label', isFocused ? 'Back to all candidates' : `Focus ${tile.state.name}`);
    focusBtn.title = isFocused ? 'Back to all candidates' : 'Focus candidate';
    tile.element.querySelector('.swap-view').hidden = !isFocused;
    tile.element.querySelector('.camera-ratio').textContent = 'Live cam';
    tile.element.querySelector('.screen-ratio').textContent = 'Screen';
    updateUnreadBadge(tile);
    if (isFocused) {
      tile.players.camera.video.play().catch(() => {});
      tile.players.screen.video.play().catch(() => {});
    }
  }
  filterTiles();
  drawChats();
  renderRail();
  updateSessionClock();
}

function updateUnreadBadge(tile) {
  const count = unreadCounts.get(tile.state.candidateId) || 0;
  const badge = tile.element.querySelector('.unread-badge');
  if (!badge) return;
  badge.hidden = count === 0;
  badge.textContent = count === 1 ? '1 new msg' : `${count} new msgs`;
}

function createTile(candidate) {
  const element = document.createElement('article');
  element.className = 'candidate-tile';
  element.dataset.candidateId = candidate.candidateId;
  element.dataset.primary = 'camera';
  element.innerHTML = `<div class="tile-heading"><div><h3>${escape(candidate.name)}</h3><span>${escape(candidate.candidateId)} <i>·</i> ${escape(candidate.examId)}</span></div><div class="tile-badges"><span class="unread-badge" hidden></span><span class="exam-state">Not started</span></div></div><div class="tile-media"><div class="media-pane camera-pane" role="button" tabindex="0" aria-label="Focus ${escape(candidate.name)} live camera"><video class="camera-video" autoplay muted playsinline aria-label="${escape(candidate.name)} live webcam"></video><span class="video-placeholder camera-placeholder">Waiting for candidate</span><span class="pane-tag camera-ratio">Live cam</span><span class="live-chip camera-live" hidden>● LIVE</span></div><div class="media-pane screen-pane" role="button" tabindex="0" aria-label="Focus ${escape(candidate.name)} screen share"><video class="screen-video" autoplay muted playsinline aria-label="${escape(candidate.name)} shared screen"></video><span class="video-placeholder screen-placeholder">Waiting for screen</span><span class="pane-tag screen-ratio">Screen</span><span class="live-chip screen-live" hidden>● SCREEN</span></div></div><div class="tile-body"><div class="tile-signals"><span class="status connection-signal">Offline</span><span class="status camera-signal">Camera unknown</span><span class="status screen-signal">Screen unknown</span><span class="status stream-signal">Not transmitting</span></div><p class="playback-state" aria-live="polite">Waiting for candidate</p><div class="tile-metrics"><div><span>Incoming bitrate</span><b class="bitrate">—</b></div><div><span>Chunks received</span><b class="chunks">0</b></div><div><span>Last video</span><b class="last-video">—</b></div><div><span>Reconnects</span><b class="reconnects">0</b></div></div><div class="tile-actions"><button class="secondary pause-view" aria-pressed="false">Pause viewing</button><button class="text-button restart-view">Resume playback</button><button class="text-button swap-view" hidden>Swap view</button><button class="text-button expand-view" aria-expanded="false">Expand ↗</button></div></div>`;
  $('candidate-grid').append(element);
  const tile = { element, enabled: true, state: candidate, lastRestarts: { camera: 0, screen: 0 }, retries: { camera: null, screen: null }, blocked: { camera: false, screen: false }, states: { camera: 'Waiting for candidate', screen: 'Waiting for screen' } };
  const makePlayer = kind => new StreamPlayer(element.querySelector(`.${kind}-video`), (message, kindState) => {
    tile.states[kind] = message;
    element.querySelector(`.${kind}-live`).hidden = kindState !== 'live';
    const placeholder = element.querySelector(`.${kind}-placeholder`);
    placeholder.hidden = kindState === 'live';
    placeholder.textContent = kindState === 'live' ? '' : message;
    tile.blocked[kind] = kindState === 'error';
    element.querySelector('.playback-state').textContent = kind === 'camera' ? message : `${tile.states.camera} · Screen: ${message}`;
  }, () => requestRestart(tile, kind));

  tile.players = { camera: makePlayer('camera'), screen: makePlayer('screen') };

  const activatePane = kind => {
    const isFocused = focusedId === candidate.candidateId;
    if (!isFocused || element.dataset.primary !== kind) {
      setFocus(candidate.candidateId, kind);
    }
  };
  const bindPane = (selector, kind) => {
    const pane = element.querySelector(selector);
    pane.onclick = event => { event.stopPropagation(); activatePane(kind); };
    pane.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); activatePane(kind); } };
  };
  bindPane('.camera-pane', 'camera');
  bindPane('.screen-pane', 'screen');

  element.querySelector('.pause-view').onclick = () => {
    tile.enabled = !tile.enabled;
    tile.blocked = { camera: false, screen: false };
    clearTimeout(tile.retries.camera); clearTimeout(tile.retries.screen);
    tile.retries = { camera: null, screen: null };
    element.querySelector('.pause-view').textContent = tile.enabled ? 'Pause viewing' : 'Resume viewing';
    element.querySelector('.pause-view').setAttribute('aria-pressed', String(!tile.enabled));
    tile.players.camera.reset(tile.enabled ? 'Waiting for a fresh stream…' : 'Viewing paused');
    tile.players.screen.reset(tile.enabled ? 'Waiting for screen share…' : 'Viewing paused');
    send('SUBSCRIBE_CANDIDATES', { candidateIds: selectedIds(), screenCandidateIds: selectedIds() });
    if (tile.enabled) scheduleRecovery(tile);
  };
  element.querySelector('.restart-view').onclick = () => {
    if (!tile.enabled) element.querySelector('.pause-view').click();
    tile.blocked = { camera: false, screen: false };
    tile.players.camera.video.play().catch(() => {});
    tile.players.screen.video.play().catch(() => {});
    requestRestart(tile);
  };
  element.querySelector('.swap-view').onclick = () => {
    const next = element.dataset.primary === 'screen' ? 'camera' : 'screen';
    setFocus(candidate.candidateId, next);
  };
  element.querySelector('.expand-view').onclick = () => {
    if (focusedId === candidate.candidateId) setFocus(null);
    else setFocus(candidate.candidateId, 'camera');
  };
  const flagButton = document.createElement('button');
  flagButton.className = 'flag-view icon-button';
  flagButton.type = 'button';
  flagButton.innerHTML = icon('flag');
  flagButton.setAttribute('aria-label', `Flag ${candidate.name} in this tab`);
  flagButton.title = 'Flag for review in this tab';
  flagButton.onclick = () => toggleFlag(tile);
  element.querySelector('.tile-media').append(flagButton);
  const statusRing = document.createElement('span');
  statusRing.className = 'candidate-status-ring';
  statusRing.innerHTML = icon('ring');
  statusRing.title = candidate.examStatus;
  element.querySelector('.tile-media').append(statusRing);
  const muteBadge = document.createElement('span');
  muteBadge.className = 'audio-badge';
  muteBadge.innerHTML = icon('mute');
  muteBadge.title = 'Audio disabled';
  element.querySelector('.tile-media').append(muteBadge);
  const oldPause = element.querySelector('.pause-view').onclick;
  element.querySelector('.pause-view').onclick = () => { oldPause(); decorateActions(tile); };
  decorateActions(tile);
  tiles.set(candidate.candidateId, tile);
  return tile;
}

function applySnapshot(candidates) {
  roster = candidates;
  updateChatTargetOptions(candidates);
  const activeIds = new Set(candidates.map(c => c.candidateId));
  for (const [id, tile] of tiles) if (!activeIds.has(id)) {
    clearTimeout(tile.retries.camera); clearTimeout(tile.retries.screen);
    tile.players.camera.destroy();
    tile.players.screen.destroy();
    tile.element.remove();
    tiles.delete(id);
    if (focusedId === id) setFocus(null);
  }
  for (const candidate of candidates) {
    const tile = tiles.get(candidate.candidateId) || createTile(candidate);
    tile.state = candidate;
    const element = tile.element;
    const signal = (selector, message, good) => { const node = element.querySelector(selector); node.textContent = message; node.className = `${selector.slice(1)} status ${good ? 'good' : 'warn'}`; };
    signal('.connection-signal', candidate.connected ? 'Connected' : 'Offline', candidate.connected);
    signal('.camera-signal', candidate.cameraActive === null ? 'Camera unknown' : candidate.cameraActive ? 'Camera active' : 'Camera inactive', candidate.cameraActive === true);
    signal('.screen-signal', candidate.screenActive === null ? 'Screen unknown' : candidate.screenActive ? 'Screen active' : 'Screen inactive', candidate.screenActive === true);
    const anyStalled = candidate.stalled || candidate.screenStalled;
    signal('.stream-signal', anyStalled ? 'Stream stalled' : candidate.streaming ? 'Transmitting' : 'Not transmitting', candidate.streaming && !anyStalled);
    element.querySelector('.exam-state').textContent = candidate.examStatus;
    element.querySelector('.bitrate').textContent = `${(candidate.averageBitrate / 1000).toFixed(1)} Kbps`;
    element.querySelector('.chunks').textContent = candidate.totalChunks.toLocaleString();
    element.querySelector('.last-video').textContent = candidate.lastChunkAt ? new Date(candidate.lastChunkAt).toLocaleTimeString() : '—';
    element.querySelector('.reconnects').textContent = candidate.reconnectionCount;
    const attention = candidate.examStatus === 'In progress' && (!candidate.connected || candidate.cameraActive === false || candidate.screenActive === false || anyStalled);
    element.classList.toggle('needs-attention', attention);
    element.classList.toggle('is-flagged', flaggedIds.has(candidate.candidateId));
    element.dataset.examState = candidate.examStatus;
    element.querySelector('.candidate-status-ring').title = candidate.examStatus;

    const camActive = candidate.examStatus !== 'Submitted' && candidate.connected && candidate.cameraStreaming !== false && (candidate.cameraStreaming || candidate.streaming);
    const scrActive = candidate.examStatus !== 'Submitted' && candidate.connected && candidate.screenStreaming;
    if (!tile.enabled || !camActive) {
      const msg = !tile.enabled ? 'Viewing paused' : candidate.examStatus === 'Submitted' ? 'Examination submitted' : !candidate.connected ? 'Candidate offline' : 'Waiting for candidate video';
      if (tile.players.camera.generation || tile.states.camera !== msg) tile.players.camera.reset(msg);
    } else if (!tile.players.camera.generation && !tile.blocked.camera) {
      scheduleRecovery(tile, 'camera');
    }
    if (!tile.enabled || !scrActive) {
      const msg = !tile.enabled ? 'Viewing paused' : candidate.examStatus === 'Submitted' ? 'Examination submitted' : !candidate.connected ? 'Candidate offline' : 'Waiting for screen share';
      if (tile.players.screen.generation || tile.states.screen !== msg) tile.players.screen.reset(msg);
    } else if (!tile.players.screen.generation && !tile.blocked.screen) {
      scheduleRecovery(tile, 'screen');
    }
  }
  $('assigned-count').textContent = candidates.length;
  $('flagged-count').textContent = candidates.filter(c => flaggedIds.has(c.candidateId)).length;
  $('in-progress-count').textContent = candidates.filter(c => c.examStatus === 'In progress').length;
  $('offline-count').textContent = candidates.filter(c => !c.connected).length;
  $('connected-count').textContent = candidates.filter(c => c.connected).length;
  $('streaming-count').textContent = candidates.filter(c => c.streaming && !c.stalled && !c.screenStalled).length;
  $('attention-count').textContent = candidates.filter(c => c.examStatus === 'In progress' && (!c.connected || c.cameraActive === false || c.screenActive === false || c.stalled || c.screenStalled)).length;
  $('submitted-count').textContent = candidates.filter(c => c.examStatus === 'Submitted').length;
  $('roster-updated').textContent = `Status updated ${new Date().toLocaleTimeString()}`;
  filterTiles();
  updateSessionClock();
  if (focusedId) renderRail();
}

function filterTiles() {
  if (focusedId) {
    for (const [id, tile] of tiles) tile.element.hidden = id !== focusedId;
    if ($('empty-roster')) $('empty-roster').hidden = true;
    return;
  }
  const query = $('candidate-search').value.toLowerCase().trim();
  let visible = 0;
  for (const tile of tiles.values()) {
    const c = tile.state;
    const matches = activeFilter === 'all' || (activeFilter === 'flagged' && flaggedIds.has(c.candidateId)) || (activeFilter === 'progress' && c.examStatus === 'In progress') || (activeFilter === 'submitted' && c.examStatus === 'Submitted') || (activeFilter === 'offline' && !c.connected) || (activeFilter === 'attention' && tile.element.classList.contains('needs-attention'));
    tile.element.hidden = !matches || !`${c.name} ${c.candidateId}`.toLowerCase().includes(query);
    if (!tile.element.hidden) visible++;
  }
  $('empty-roster').hidden = visible > 0;
}
const selectedIds = () => [...tiles].filter(([, tile]) => tile.enabled).map(([id]) => id);
function send(type, data = {}) { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type, ...data })); }
function scheduleRecovery(tile, kind) {
  if (!kind) { scheduleRecovery(tile, 'camera'); scheduleRecovery(tile, 'screen'); return; }
  if (tile.retries[kind] || !connected || !tile.enabled || tile.state.examStatus === 'Submitted' || tile.blocked[kind]) return;
  tile.retries[kind] = setTimeout(() => {
    tile.retries[kind] = null;
    const streaming = kind === 'screen' ? tile.state.screenStreaming : tile.state.cameraStreaming !== false;
    if (streaming && !tile.players[kind].generation && !tile.blocked[kind]) requestRestart(tile, kind);
  }, 4000);
}
function requestRestart(tile, streamKind) {
  if (!connected || !tile.enabled) return;
  if (!streamKind) { requestRestart(tile, 'camera'); requestRestart(tile, 'screen'); return; }
  if (tile.blocked[streamKind]) return;
  if (Date.now() - tile.lastRestarts[streamKind] < 4000) { scheduleRecovery(tile, streamKind); return; }
  tile.lastRestarts[streamKind] = Date.now();
  send('REQUEST_STREAM_RESTART', { candidateId: tile.state.candidateId, streamKind });
  scheduleRecovery(tile, streamKind);
}

function decorateActions(tile) {
  const configs = [
    ['.pause-view', tile.enabled ? 'pause' : 'play', tile.enabled ? 'Pause viewing' : 'Resume viewing'],
    ['.restart-view', 'refresh', 'Restart live playback'],
    ['.swap-view', 'screen', 'Swap camera and screen'],
    ['.expand-view', focusedId === tile.state.candidateId ? 'grid' : 'expand', focusedId === tile.state.candidateId ? 'Back to all candidates' : 'Focus candidate'],
  ];
  for (const [selector, symbol, label] of configs) {
    const button = tile.element.querySelector(selector);
    button.innerHTML = icon(symbol);
    button.setAttribute('aria-label', label);
    button.title = label;
  }
  tile.element.querySelector('.flag-view').setAttribute('aria-pressed', String(flaggedIds.has(tile.state.candidateId)));
}

function applyPanelLayout() {
  if (!$('proctor-workspace')) return;
  $('proctor-workspace').classList.toggle('chat-open', !focusedId && chatOpen);
  $('home-chat-panel').hidden = !!focusedId || !chatOpen;
  $('focus-chat-panel').hidden = !focusedId;
  $('toggle-chat').setAttribute('aria-pressed', String(!!focusedId || chatOpen));
}

function toggleFlag(tile) {
  const id = tile.state.candidateId;
  if (flaggedIds.has(id)) flaggedIds.delete(id); else flaggedIds.add(id);
  tile.element.classList.toggle('is-flagged', flaggedIds.has(id));
  tile.element.querySelector('.flag-view').setAttribute('aria-pressed', String(flaggedIds.has(id)));
  try { sessionStorage.setItem(`proctor-flags:${account.id}`, JSON.stringify([...flaggedIds])); } catch {}
  $('flagged-count').textContent = roster.filter(c => flaggedIds.has(c.candidateId)).length;
  filterTiles(); updateSessionClock(); renderRail();
}

function updateSessionClock() {
  if (!$('header-time-remaining')) return;
  const c = tiles.get(focusedId)?.state;
  const deadline = c?.deadline || Math.max(0, ...roster.filter(item => item.examStatus === 'In progress').map(item => item.deadline || 0));
  const seconds = deadline ? Math.max(0, Math.ceil((deadline - Date.now() - clockOffset) / 1000)) : 0;
  const time = deadline ? `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor(seconds % 3600 / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}` : 'Not started';
  $('header-time-remaining').textContent = time;
  $('header-exam-id').textContent = c?.examId || [...new Set(roster.map(item => item.examId))].join(' · ') || 'No assignment';
  if (c) {
    $('focused-name').textContent = c.name;
    $('focused-id').textContent = c.candidateId;
    $('focused-avatar').textContent = c.name.split(' ').map(n => n[0]).slice(0, 2).join('');
    $('focused-exam-state').textContent = c.examStatus;
    $('focused-time').textContent = `Time remaining ${time}`;
    $('focus-flag').setAttribute('aria-pressed', String(flaggedIds.has(c.candidateId)));
  }
}

function renderRail() {
  const rail = $('candidate-rail');
  if (!rail || !focusedId) return;
  const signature = [...tiles.keys()].join('|');
  if (rail.dataset.roster !== signature) {
    rail.dataset.roster = signature;
    rail.innerHTML = [...tiles].map(([id, tile]) => `<button class="rail-candidate" data-rail-id="${escape(id)}" aria-label="Focus ${escape(tile.state.name)}"><canvas width="240" height="135" aria-hidden="true"></canvas><span class="rail-fallback">${escape(tile.state.name.split(' ').map(n => n[0]).slice(0, 2).join(''))}</span><span class="rail-caption"><b>${escape(tile.state.name)}</b><span>${escape(id)}</span></span><span class="rail-flag">${icon('flag')}</span></button>`).join('');
    rail.querySelectorAll('[data-rail-id]').forEach(button => button.onclick = () => setFocus(button.dataset.railId));
  }
  rail.querySelectorAll('[data-rail-id]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.railId === focusedId));
    button.classList.toggle('flagged', flaggedIds.has(button.dataset.railId));
  });
  drawRailFrames();
}

function drawRailFrames() {
  if (!focusedId || !$('candidate-rail')) return;
  $('candidate-rail').querySelectorAll('[data-rail-id]').forEach(button => {
    const tile = tiles.get(button.dataset.railId), canvas = button.querySelector('canvas');
    const video = tile?.players.camera.video;
    const live = tile?.state.connected && video?.readyState >= 2 && tile.enabled;
    button.classList.toggle('has-preview', live);
    if (live) { try { canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height); } catch {} }
    else canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
  });
}

function exportStatus() {
  const columns = ['Candidate ID', 'Name', 'Exam', 'Exam status', 'Connected', 'Camera active', 'Screen active', 'Chunks received', 'Incoming bitrate (bps)', 'Flagged in this tab'];
  const quote = value => `"${String(value ?? '').replace(/^[=+@-]/, "'$&").replaceAll('"', '""')}"`;
  const rows = roster.map(c => [c.candidateId, c.name, c.examId, c.examStatus, c.connected, c.cameraActive, c.screenActive, c.totalChunks, c.averageBitrate, flaggedIds.has(c.candidateId)]);
  const url = URL.createObjectURL(new Blob([[columns, ...rows].map(row => row.map(quote).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url; link.download = `monitoring-${account.id}.csv`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function connectionStatus(message, live = false) {
  if (!$('proctor-connection-status')) return;
  $('proctor-connection-status').textContent = message;
  $('proctor-connection-status').className = `status ${live ? 'good' : 'warn'}`;
}
function connect() {
  if (!running || (socket && socket.readyState < WebSocket.CLOSED)) return;
  clearTimeout(retryTimer);
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws/proctor`);
  socket = ws; ws.binaryType = 'arraybuffer'; pendingChunk = null;
  connectionStatus(retryAttempt ? 'Reconnecting…' : 'Connecting…');
  connectionTimer = setTimeout(() => ws.close(), 10000);
  ws.onopen = async () => {
    try {
      const current = await api('/candidates');
      if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
      applySnapshot(current.candidates);
      send('REGISTER_PROCTOR', { candidateIds: selectedIds(), screenCandidateIds: selectedIds() });
    } catch { ws.close(4000, 'Refresh roster before reconnecting'); }
  };
  ws.onmessage = event => {
    if (typeof event.data !== 'string') {
      const metadata = pendingChunk; pendingChunk = null;
      if (!metadata || metadata.bytes !== event.data.byteLength) { ws.close(4002, 'Invalid media framing'); return; }
      const tile = tiles.get(metadata.candidateId);
      const kind = metadata.streamKind || 'camera';
      if (tile?.enabled) tile.players[kind]?.append(event.data, metadata.generation);
      return;
    }
    let data; try { data = JSON.parse(event.data); } catch { ws.close(4002, 'Invalid control data'); return; }
    if (pendingChunk) { ws.close(4002, 'Missing binary frame'); return; }
    switch (data.type) {
      case 'PROCTOR_CONNECTED':
        connected = true; retryAttempt = 0; lastHeartbeat = Date.now(); clearTimeout(connectionTimer);
        connectionStatus('Monitoring connected', true);
        $('proctor-banner').textContent = 'Only your assigned candidates are visible. Audio is disabled; video is not recorded.';
        clearInterval(heartbeat);
        heartbeat = setInterval(() => { if (Date.now() - lastHeartbeat > 25000) ws.close(4000, 'Heartbeat timeout'); else send('HEARTBEAT'); }, 8000);
        break;
      case 'HEARTBEAT': lastHeartbeat = Date.now(); break;
      case 'CANDIDATE_SNAPSHOT': clockOffset = data.serverNow - Date.now(); applySnapshot(data.candidates); break;
      case 'CHAT_HISTORY':
        chatMessages = [...(data.messages || [])];
        drawChats();
        break;
      case 'CHAT_MESSAGE':
        if (data.message && !chatMessages.some(m => m.id === data.message.id)) {
          chatMessages.push(data.message);
          if (data.message.senderRole === 'candidate' && data.message.candidateId && focusedId !== data.message.candidateId) {
            unreadCounts.set(data.message.candidateId, (unreadCounts.get(data.message.candidateId) || 0) + 1);
            const tile = tiles.get(data.message.candidateId);
            if (tile) updateUnreadBadge(tile);
          }
          drawChats();
        }
        break;
      case 'CHUNK_METADATA': pendingChunk = data; break;
      case 'STREAM_STARTED': {
        const tile = tiles.get(data.candidateId);
        const kind = data.streamKind || 'camera';
        if (tile?.enabled) { clearTimeout(tile.retries[kind]); tile.retries[kind] = null; tile.players[kind]?.start(data); }
        break;
      }
      case 'STREAM_STOPPED': {
        const kind = data.streamKind || 'camera';
        tiles.get(data.candidateId)?.players[kind]?.reset(kind === 'screen' ? 'Screen share stopped' : 'Candidate stream stopped');
        break;
      }
      case 'ERROR': $('proctor-banner').textContent = data.message; break;
    }
  };
  ws.onerror = () => connectionStatus('Connection unavailable');
  ws.onclose = async event => {
    if (socket !== ws) return;
    connected = false; pendingChunk = null; clearTimeout(connectionTimer); clearInterval(heartbeat);
    for (const tile of tiles.values()) {
      clearTimeout(tile.retries.camera); clearTimeout(tile.retries.screen); tile.retries = { camera: null, screen: null };
      tile.players.camera.reset('Monitoring disconnected');
      tile.players.screen.reset('Monitoring disconnected');
    }
    if (!running) return;
    if (event.code === 1008) { running = false; connectionStatus('Session ended'); $('proctor-banner').textContent = `${event.reason || 'Session ended'}. Sign out and sign in again.`; return; }
    connectionStatus('Reconnecting…');
    $('proctor-banner').textContent = 'Monitoring is disconnected. Candidate statuses are stale until reconnection. Close any other dashboard signed in as this proctor.';
    try { await api('/me'); }
    catch (error) { if (error.status === 401) { history.replaceState({}, '', '/proctor/login'); login('Your proctor session expired. Please sign in again.'); return; } }
    if (!running) return;
    const delay = Math.min(30000, 1000 * 2 ** Math.min(retryAttempt++, 5)) + Math.random() * 400;
    retryTimer = setTimeout(connect, delay);
  };
}

function cleanup() {
  running = false; connected = false; focusedId = null; chatMessages = []; unreadCounts.clear();
  clearTimeout(retryTimer); clearTimeout(connectionTimer); clearInterval(heartbeat);
  clearInterval(uiTimer); activeFilter = 'all'; chatOpen = false; roster = []; flaggedIds.clear();
  socket?.close(1000, 'Viewer left'); socket = null;
  pendingChunk = null;
  for (const tile of tiles.values()) { clearTimeout(tile.retries.camera); clearTimeout(tile.retries.screen); tile.players.camera.destroy(); tile.players.screen.destroy(); }
  tiles.clear();
}
window.addEventListener('keydown', event => { if (event.key === 'Escape' && focusedId) setFocus(null); });
window.addEventListener('pagehide', cleanup);
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
try {
  account = (await api('/me')).proctor;
  history.replaceState({}, '', '/proctor');
  await dashboard();
} catch (error) { login(error.status === 401 ? '' : error.message); }
