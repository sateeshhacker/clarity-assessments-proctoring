const paths = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  users: '<circle cx="9" cy="7" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 4a3 3 0 0 1 0 6M21 21v-3a6 6 0 0 0-4-5"/>',
  flag: '<path d="M5 21V3m0 1c5-3 9 3 14 0v10c-5 3-9-3-14 0"/>',
  ring: '<circle cx="12" cy="12" r="9" stroke-opacity=".25"/><path d="M12 3a9 9 0 1 1-9 9"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m7 12 3 3 7-7"/>',
  offline: '<circle cx="12" cy="12" r="9"/><path d="m8 8 8 8m0-8-8 8"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  play: '<path d="m8 4 12 8-12 8Z"/>',
  chat: '<path d="M21 11a8 8 0 0 1-8 8H5l-4 3V11a9 9 0 0 1 20 0Z"/><path d="M6 10h10M6 14h6"/>',
  refresh: '<path d="M20 7A9 9 0 1 0 21 15M20 3v5h-5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6l4 2"/>',
  report: '<path d="M6 3h8l4 4v14H6Zm8 0v5h4M9 12h6M9 16h6"/>',
  expand: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',
  back: '<path d="m10 5-7 7 7 7M3 12h18"/>',
  camera: '<path d="M8 6l2-3h4l2 3h5v14H3V6Z"/><circle cx="12" cy="13" r="4"/>',
  screen: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v1"/>',
  mute: '<path d="M11 4 5 9H2v6h3l6 5ZM16 9l6 6m0-6-6 6"/>',
  search: '<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
};
export function icon(name) { return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.grid}</svg>`; }
const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tool = (id, name, label) => `<button id="${id}" class="icon-button" type="button" aria-label="${label}" title="${label}">${icon(name)}</button>`;

export function headerMarkup(account) {
  const initials = account ? account.name.split(' ').map(n => n[0]).slice(0, 2).join('') : 'C';
  return `<header class="invigilator-header"><a class="invigilator-brand" href="/proctor"><span class="brand-symbol">${icon('grid')}</span><span>clarity<span class="brand-caption">LIVE INVIGILATION</span></span></a>${account ? `<div class="session-meta"><span>Assessment</span><b id="header-exam-id">Assigned session</b></div><div class="session-meta remaining-meta"><span>Time remaining</span><b id="header-time-remaining">Not started</b></div><div class="proctor-identity"><span class="identity-copy"><b>${escape(account.name)}</b><span>${escape(account.id)}</span></span><span class="proctor-avatar">${escape(initials)}</span><button id="proctor-logout" class="text-button">Sign out</button></div>` : '<a class="text-button portal-switch" href="/">Candidate sign in ↗</a>'}</header>`;
}

export function dashboardMarkup(account) {
  const filter = (value, symbol, countId, label, extra = '') => `<button class="summary-filter ${value === 'all' ? 'active' : ''} ${extra}" data-filter="${value}" aria-pressed="${value === 'all'}" title="${label}"><span class="filter-icon">${icon(symbol)}</span><b id="${countId}">0</b><span class="filter-label">${label}</span></button>`;
  return `${headerMarkup(account)}<div class="portal-tabs" role="tablist" aria-label="Proctor workspace"><button id="monitoring-tab" type="button" role="tab" aria-selected="true" aria-controls="monitoring-panel">Live monitoring</button><button id="assessments-tab" type="button" role="tab" aria-selected="false" aria-controls="assessment-panel" tabindex="-1">Assessments & enrollment</button><button id="questions-tab" type="button" role="tab" aria-selected="false" aria-controls="questions-panel" tabindex="-1">Questions & answers</button></div><section id="questions-panel" class="assessment-page" role="tabpanel" aria-labelledby="questions-tab" hidden></section><section id="assessment-panel" class="assessment-page" role="tabpanel" aria-labelledby="assessments-tab" hidden></section><main id="monitoring-panel" class="proctor-page" role="tabpanel" aria-labelledby="monitoring-tab">
    <div class="monitor-toolbar">
      <nav id="proctor-summary" class="proctor-summary" aria-label="Filter candidates">
        ${filter('all', 'users', 'assigned-count', 'All candidates')}
        ${filter('flagged', 'flag', 'flagged-count', 'Flagged', 'red-filter')}
        ${filter('progress', 'ring', 'in-progress-count', 'In progress', 'orange-filter')}
        ${filter('submitted', 'check', 'submitted-count', 'Submitted', 'green-filter')}
        ${filter('offline', 'offline', 'offline-count', 'Offline')}
        ${filter('attention', 'info', 'attention-count', 'Attention', 'amber-filter')}
      </nav>
      <div class="workspace-tools">
        <button id="toggle-chat" class="icon-button" aria-label="Open candidate messages" aria-pressed="false" title="Candidate messages">${icon('chat')}<span id="messages-dot" class="notification-dot" hidden></span></button>
        ${tool('toggle-details', 'info', 'Toggle monitoring details')}
        ${tool('proctor-reconnect', 'refresh', 'Reconnect dashboard')}
        ${tool('export-status', 'report', 'Download monitoring status')}
        ${tool('workspace-fullscreen', 'expand', 'Toggle full screen')}
      </div>
    </div>
    <div id="proctor-toolbar" class="proctor-toolbar"><div class="overview-title"><h1 id="workspace-title">Candidate overview</h1><span id="connected-count">0</span><span class="overview-connected">connected</span><span id="streaming-count" class="sr-only">0</span></div><div class="toolbar-right"><span id="proctor-connection-status" class="status warn" aria-live="polite">Connecting…</span><label class="search-label"><span class="sr-only">Find a candidate</span>${icon('search')}<input id="candidate-search" type="search" placeholder="Find candidate…"></label></div></div>
    <div id="focus-summary" class="focus-summary" hidden><button id="focus-back-btn" class="icon-button" aria-label="Back to all candidates" title="Back to all candidates">${icon('back')}</button><span id="focused-avatar" class="candidate-avatar">TC</span><div class="focused-identity"><h1 id="focused-name"></h1><span id="focused-id"></span></div><span id="focused-exam-state" class="focus-exam-state"></span><span class="focus-clock">${icon('clock')}<span id="focused-time"></span></span><button id="focus-flag" class="icon-button" title="Flag this candidate in this tab" aria-label="Flag this candidate in this tab" aria-pressed="false">${icon('flag')}</button></div>
    <div id="proctor-banner" class="proctor-banner" role="status">Only assigned candidates are visible. Audio is off; video is not recorded.</div>
    <div id="proctor-workspace" class="proctor-workspace">
      <nav id="candidate-rail" class="candidate-rail" aria-label="Switch focused candidate" hidden></nav>
      <div id="candidate-grid" class="candidate-grid"></div>
      <aside id="home-chat-panel" class="proctor-chat-panel" hidden><div class="chat-panel-header"><div><span class="panel-eyebrow">COMMUNICATION</span><h2>Candidate messages</h2></div><span class="badge" id="home-chat-count">0</span><button id="close-home-chat" class="icon-button" aria-label="Close messages">${icon('close')}</button></div><div id="proctor-home-chat-messages" class="proctor-chat-messages" aria-live="polite"></div><form id="proctor-home-chat-form" class="proctor-chat-form"><label class="chat-target-label" for="proctor-chat-target">Send to<select id="proctor-chat-target"><option value="all">All candidates (broadcast)</option></select></label><div class="chat-input-row"><input id="proctor-home-chat-input" type="text" maxlength="1000" placeholder="Write a message…" autocomplete="off" required aria-label="Message candidates"><button class="primary" id="proctor-home-chat-send" type="submit">Send</button></div><p id="proctor-home-chat-error" class="small error" role="alert"></p></form></aside>
      <aside id="focus-chat-panel" class="proctor-chat-panel" hidden><div class="chat-panel-header"><div><span class="panel-eyebrow">DIRECT CONVERSATION</span><h2 id="focus-chat-title">Candidate chat</h2><p id="focus-chat-subtitle">Direct messages & broadcasts</p></div>${icon('chat')}</div><div id="proctor-focus-chat-messages" class="proctor-chat-messages" aria-live="polite"></div><form id="proctor-focus-chat-form" class="proctor-chat-form"><div class="chat-input-row"><input id="proctor-focus-chat-input" type="text" maxlength="1000" placeholder="Message this candidate…" autocomplete="off" required aria-label="Message focused candidate"><button class="primary" id="proctor-focus-chat-send" type="submit">Send</button></div><p id="proctor-focus-chat-error" class="small error" role="alert"></p></form></aside>
    </div>
    <p id="empty-roster" class="empty-roster" hidden>No candidates match this filter.</p>
    <div class="workspace-footer"><span id="roster-updated">Waiting for server status</span><span>${icon('mute')} Audio disabled<span class="footer-divider">·</span>Live monitoring<span class="footer-divider">·</span>Up to 10 candidates</span></div>
  </main>`;
}
