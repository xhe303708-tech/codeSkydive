// Replace a small local file atomically: write a sibling temp file, fsync it, then rename over
// the target. A process killed before the rename leaves the old file complete; a crash may leave
// a sibling temp file. The directory fsync is best effort (Windows cannot open a directory for
// fsync), so this is process-crash safe and as power-loss safe as the platform allows.
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function writeFileAtomic(file, text, { mode = 0o600 } = {}) {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, text, { mode });
    const fd = openSync(temp, "r+");
    try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temp, file);
    try {
      const dfd = openSync(dirname(file), "r");
      try { fsyncSync(dfd); } finally { closeSync(dfd); }
    } catch { /* Windows cannot fsync a directory */ }
  } catch (e) {
    try { rmSync(temp, { force: true }); } catch { /* already gone */ }
    throw e;
  }
}
