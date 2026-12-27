// The rolling event log for the HUD: each published event gets its sequence number, the newest
// events stay replayable for a late SSE subscriber, and live subscribers get each event at once.
// Extracted from RunManager so run lifecycle and event delivery can change independently.
export class RunLog {
  constructor({ keep = 2000 } = {}) {
    this.events = [];
    this.seq = 0;
    this.keep = keep;
    this.subscribers = new Set();
  }

  publish(e) {
    const ev = { seq: ++this.seq, ...e };
    this.events.push(ev);
    if (this.events.length > this.keep) this.events.splice(0, this.events.length - this.keep);
    for (const fn of this.subscribers) fn(ev);
    return ev;
  }

  // Events after seq `after` (all kept events when undefined), then live ones until unsubscribed.
  subscribe(fn, after) {
    for (const ev of this.events) if (after === undefined || ev.seq > after) fn(ev);
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }
}
