// Offline coordinate/shots/permission unit runner: runs the Lane 10 test files through
// `node --test` and forwards the child's exit status. No live helper, no real window.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { repoRoot } from "./lib/smoke-client.mjs";

const files = [
  "test/win-coords.test.js",
  "test/win-shots.test.js",
  "test/win-permission.test.js",
].map((f) => resolve(repoRoot, f));

console.log(`verify-coords-offline: running ${files.length} test file(s) offline`);
const child = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit", cwd: repoRoot });
const code = child.status ?? 1;
if (code === 0) console.log("verify-coords-offline: PASS");
else console.error(`verify-coords-offline: FAIL (exit ${code})`);
process.exit(code);
