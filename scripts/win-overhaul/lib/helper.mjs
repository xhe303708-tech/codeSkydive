// Spawn this benchmark's OWN isolated native helper on a private named pipe. A runner must never
// attach to the user's default `codeskydive-native` pipe; each bench gets a fresh child it kills.
import { spawn } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { NativeClient } from "../../../src/executor/native/client.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

export function helperExe() {
  const candidates = [
    process.env.OSD_BENCH_HELPER_EXE,
    path.join(process.env.TEMP || os.tmpdir(), "osd-cargo-target", "release", "codeskydive-native.exe"),
    path.join(repoRoot, "native-win", "target", "release", "codeskydive-native.exe"),
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) ?? candidates[0];
}

// Full PowerShell path: the bench PATH may lack System32 / the v1.0 dir, so a bare `powershell.exe`
// spawn returns ENOENT. Fall back to the bare name only if the full path does not exist.
export function powershellPath() {
  const root = process.env.SystemRoot || "C:\\Windows";
  const p = path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return existsSync(p) ? p : "powershell.exe";
}

export function benchPipe() {
  const rand = Math.random().toString(36).slice(2, 8);
  return `\\\\.\\pipe\\osd-bench-${process.pid}-${rand}`;
}

export function spawnHelper(pipe) {
  const exe = helperExe();
  return spawn(exe, ["--pipe", pipe], {
    windowsHide: true, stdio: "ignore", detached: false,
    env: { ...process.env, CODESKYDIVE_NATIVE_SOCK: pipe },
  });
}

export function connectClient(pipe) {
  return new NativeClient({ path: pipe, launch: null, launchWaitMs: 5000 });
}
