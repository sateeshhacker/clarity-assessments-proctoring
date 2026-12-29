const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = id => document.getElementById(id);

export class CandidateChat {
  constructor(storageKey) {
    this.storageKey = storageKey;
    this.messages = [];
    this.read = new Set();
    this.open = false;
    this.connected = false;
    try { const ids = JSON.parse(sessionStorage.getItem(storageKey) || '[]'); if (Array.isArray(ids)) ids.slice(-500).forEach(id => this.read.add(id)); } catch {}
  }
  mount(send) {
    this.unmount();
    this.controller = new AbortController();
    const options = { signal: this.controller.signal };
    $('candidate-chat-toggle').onclick = () => this.toggle(!this.open);
    $('candidate-chat-close').onclick = () => this.toggle(false);
    $('candidate-chat-latest').onclick = () => { this.scrollBottom(); this.markRead(); };
    $('candidate-chat-messages').addEventListener('scroll', () => { if (this.atBottom()) this.markRead(); }, options);
    document.addEventListener('visibilitychange', () => { if (this.open && this.atBottom()) this.markRead(); }, options);
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && this.open && !$('submit-dialog')?.open) { event.preventDefault(); this.toggle(false); } }, options);
    $('candidate-chat-form').onsubmit = event => {
      event.preventDefault();
      const text = $('candidate-chat-input').value.trim();
      if (!text) return;
      if (!send(text)) { $('candidate-chat-status').textContent = 'Connection unavailable. Your draft is kept; try again after reconnection.'; return; }
      $('candidate-chat-input').value = '';
      $('candidate-chat-status').textContent = '';
      this.scrollBottom(); this.markRead();
    };
    this.draw(); this.updateBadge(); this.updateConnection(this.connected);
  }
  unmount() { this.controller?.abort(); this.open = false; }
  setMessages(messages) {
    const atBottom = this.open && this.atBottom();
    this.messages = [...new Map(messages.map(message => [message.id, message])).values()].slice(-500);
    this.draw(atBottom);
    if (atBottom) this.markRead();
    this.updateBadge();
  }
  atBottom() {
    const list = $('candidate-chat-messages');
    return !!list && list.scrollHeight - list.scrollTop - list.clientHeight < 36;
  }
  scrollBottom() { const list = $('candidate-chat-messages'); if (list) list.scrollTop = list.scrollHeight; }
  toggle(open) {
    this.open = open;
    $('candidate-chat-panel').hidden = !open;
    $('candidate-chat-toggle').setAttribute('aria-expanded', String(open));
    if (open) { this.draw(true); this.scrollBottom(); this.markRead(); $('candidate-chat-input').focus({ preventScroll: true }); }
    else $('candidate-chat-toggle').focus({ preventScroll: true });
    this.updateBadge();
  }
  markRead() {
    if (!this.open || document.visibilityState !== 'visible') return;
    for (const message of this.messages) if (message.senderRole === 'proctor') this.read.add(message.id);
    this.read = new Set([...this.read].slice(-500));
    try { sessionStorage.setItem(this.storageKey, JSON.stringify([...this.read])); } catch {}
    this.updateBadge();
  }
  updateBadge() {
    const badge = $('candidate-chat-unread'), toggle = $('candidate-chat-toggle');
    if (!badge || !toggle) return;
    const count = this.messages.filter(m => m.senderRole === 'proctor' && !this.read.has(m.id)).length;
    badge.textContent = count > 99 ? '99+' : String(count);
    badge.hidden = count === 0;
    toggle.setAttribute('aria-label', `${this.open ? 'Close' : 'Open'} proctor chat${count ? `, ${count} unread message${count === 1 ? '' : 's'}` : ''}`);
    toggle.title = count ? `${count} unread proctor message${count === 1 ? '' : 's'}` : 'Chat with your proctor';
    if ($('candidate-chat-latest')) $('candidate-chat-latest').hidden = !this.open || count === 0;
    if (count !== this.lastUnread) {
      $('candidate-chat-announcement').textContent = count ? `${count} unread message${count === 1 ? '' : 's'} from your proctor.` : '';
      this.lastUnread = count;
    }
  }
  updateConnection(connected) {
    this.connected = connected;
    if ($('candidate-chat-connection')) $('candidate-chat-connection').textContent = connected ? 'Connected to assessment server' : 'Reconnecting · Your draft is kept';
  }
  draw(scroll = false) {
    const list = $('candidate-chat-messages');
    if (!list) return;
    const previousTop = list.scrollTop;
    if (!this.messages.length) list.innerHTML = '<p class="chat-empty">Your proctor is here to help.<br>Send a message whenever you need assistance.</p>';
    else list.innerHTML = this.messages.map(m => {
      const mine = m.senderRole === 'candidate';
      const sender = mine ? 'You' : `${escape(m.senderName || 'Proctor')}${m.scope === 'all' ? ' · Announcement' : ''}`;
      const time = new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      return `<div class="chat-bubble ${mine ? 'mine' : 'theirs'} ${m.scope === 'all' ? 'broadcast' : ''}"><div class="chat-meta"><b>${sender}</b><span>${escape(time)}</span></div><p>${escape(m.text)}</p></div>`;
    }).join('');
    if (scroll) this.scrollBottom(); else list.scrollTop = previousTop;
  }
}
