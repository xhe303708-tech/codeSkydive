// Optional buffered append log for the service's own diagnostics. Synchronous writes are the
// default so a SIGKILL cannot drop the tail; a positive CODESKYDIVE_LOG_BUFFER_MS (logBufferMs)
// opts into batched, async writes. process.exit still flushes the buffer synchronously.
import { appendFile, appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const live = new Set();
let hooked = false;

function exitHook() {
  if (hooked) return;
  hooked = true;
  process.on("exit", () => { for (const sink of live) sink.flushSync(); });
}

export class LogFile {
  constructor(file, { flushMs = 250, maxLines = 64, mode = 0o600 } = {}) {
    Object.assign(this, { file, flushMs, maxLines, mode, lines: [], timer: null, writing: Promise.resolve() });
    live.add(this);
    exitHook();
  }

  write(line) {
    this.lines.push(String(line));
    if (this.lines.length >= this.maxLines) this.flush();
    else if (!this.timer) {
      this.timer = setTimeout(() => { this.timer = null; this.flush(); }, this.flushMs);
      this.timer.unref?.();
    }
  }

  // Resolves once every line written so far is on disk. An append failure is swallowed: logging
  // must never fail an action, and the next write still gets its own order slot.
  flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (!this.lines.length) return this.writing;
    const text = this.lines.join("");
    this.lines = [];
    this.writing = this.writing.then(() => new Promise((ok) => {
      try { mkdirSync(dirname(this.file), { recursive: true }); } catch { /* append reports it */ }
      appendFile(this.file, text, { mode: this.mode }, () => ok());
    }));
    return this.writing;
  }

  flushSync() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (!this.lines.length) return;
    const text = this.lines.join("");
    this.lines = [];
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      appendFileSync(this.file, text, { mode: this.mode });
    } catch { /* best effort during process exit */ }
  }

  close() {
    live.delete(this);
    return this.flush();
  }
}

// The service log function: durable synchronous appends by default. A positive flushMs opts into
// LogFile's batched async writes (faster; the last buffered lines can be lost on SIGKILL).
export function openLog(file, { flushMs = 0 } = {}) {
  if (!(flushMs > 0)) {
    const log = (message) => {
      try { appendFileSync(file, `${new Date().toISOString()} ${process.pid} ${message}\n`); }
      catch { /* logging must not kill the service when the log file is not writable */ }
    };
    log.flush = async () => {};
    log.close = async () => {};
    return log;
  }
  const sink = new LogFile(file, { flushMs });
  const log = (message) => sink.write(`${new Date().toISOString()} ${process.pid} ${message}\n`);
  log.flush = () => sink.flush();
  log.close = () => sink.close();
  return log;
}
