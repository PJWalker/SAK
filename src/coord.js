// Windows on the same folder share the work. One window (the "leader", chosen with a Web
// Lock) watches the folder for outside changes and builds the indexes; the others take its
// results from the shared cache and from messages, instead of each rescanning everything.
// When the leader closes, another window takes over by itself.
//
// Messages (BroadcastChannel 'sak:<vault key>'):
//   {type:'changed', from, notes:[{path, text|null, lm, size}], dirs?}  notes written or found changed
//   {type:'scan', from}        a window asks the leader to look for outside changes now
//   {type:'indexed', from}     the leader saved fresh index data to the cache

export class Coordinator {
  constructor(key, { onLeader, onMessage } = {}) {
    this.key = key;
    this.id = Math.random().toString(36).slice(2);
    this.leader = false;
    this.onLeader = onLeader;
    this.onMessage = onMessage;
    this.channel = null;
    try {
      this.channel = new BroadcastChannel('sak:' + key);
      this.channel.onmessage = (e) => { if (e.data?.from !== this.id) this.onMessage?.(e.data); };
    } catch { /* no channel: this window works alone */ }
  }

  /** Resolves once this window knows whether it leads. Waits in the queue to lead later. */
  async start() {
    const locks = navigator.locks;
    if (!locks || !this.channel) { this._become(); return true; }
    let release;
    const hold = new Promise((r) => (release = r));
    this.stop = () => release();
    try {
      const got = await new Promise((res) => {
        locks.request('sak-index:' + this.key, { ifAvailable: true }, (lock) => {
          if (!lock) { res(false); return null; }
          res(true); this._become();
          return hold;
        }).catch(() => res(null));
      });
      if (got === null) { this._become(); return true; } // locks refused: work alone
      if (!got) {
        // queue up: becomes leader when the current one closes
        locks.request('sak-index:' + this.key, () => { this._become(); return hold; }).catch(() => {});
      }
      return got;
    } catch { this._become(); return true; }
  }
  _become() { if (this.leader) return; this.leader = true; this.onLeader?.(); }

  post(msg) { try { this.channel?.postMessage({ ...msg, from: this.id }); } catch { /* closed */ } }
  close() { this.stop?.(); try { this.channel?.close(); } catch { /* ignore */ } }
}
