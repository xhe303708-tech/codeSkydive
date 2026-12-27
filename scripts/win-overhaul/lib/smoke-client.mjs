// Shared harness for the Lane 10 smoke/verification scripts. Every helper it spawns owns an
// isolated named pipe; cleanup kills only that child process, never another PID or pipe.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const here = fileURLToPath(new URL(".", import.meta.url));
export const repoRoot = resolve(here, "../../..");

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next == null || next.startsWith("--")) { out[key] = true; }
      else { out[key] = next; i++; }
    }
  }
  return out;
}

// Isolated per-process pipe: never touches the default `codeskydive-native-<user>` pipe.
export function testPipe(pid = process.pid) {
  return `\\\\.\\pipe\\codeskydive-test-${pid}`;
}

export function defaultHelper() {
  const candidates = [
    process.env.CODESKYDIVE_TEST_HELPER,
    join(process.env.LOCALAPPDATA || "", "Temp", "osd-overhaul-build", "native-target", "release", "codeskydive-native.exe"),
    join(repoRoot, "native-win", "target", "release", "codeskydive-native.exe"),
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) ?? null;
}

export function spawnHelper(helperPath, pipePath) {
  const child = spawn(helperPath, [], {
    env: { ...process.env, CODESKYDIVE_NATIVE_SOCK: pipePath },
    stdio: ["ignore", "ignore", "ignore"],
    windowsHide: true,
  });
  child.unref();
  return child;
}

export async function connect(pipePath, log = () => {}) {
  const { NativeClient } = await import(pathToFileURL(join(repoRoot, "src", "executor", "native", "client.js")).href);
  const client = new NativeClient({ path: pipePath, log, launch: null, launchWaitMs: 5000 });
  await client.open({ launch: false });
  return client;
}

// Tear down the one helper this script spawned: reset op, close our client, kill only the child.
export async function cleanup({ child, client }) {
  try { if (client) await client.call("reset", {}, { timeoutMs: 3000, launch: false }); } catch { /* ignore */ }
  try { if (client) client.close(); } catch { /* ignore */ }
  if (child && !child.killed) { try { child.kill("SIGTERM"); } catch { /* ignore */ } }
}

// Classify a helper reply/error as a UIA failure.
export function isUiaError(err) {
  const text = String(err?.native ?? err?.code ?? err?.message ?? err);
  return /0x80004005|UIA|uia|ElementNotAvailable|NoElement|Provider|HRESULT/i.test(text);
}
