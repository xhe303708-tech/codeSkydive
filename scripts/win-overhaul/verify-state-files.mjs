// State-file schema + atomic round-trip verification. Default writes only into a temp dir; the
// real <stateDir> files are read-only inspected unless `--real` is passed. Never mutates real
// user state in the default run.
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { parseArgs, repoRoot } from "./lib/smoke-client.mjs";
import { platform } from "../../src/platform/index.js";

const imp = (rel) => import(pathToFileURL(join(repoRoot, rel)).href);

const args = parseArgs(process.argv.slice(2));
const real = args.real === true;
const failures = [];
const check = (cond, label) => { if (!cond) failures.push(label); };

const MODES = ["always-ask", "ask-risky", "allow-all"];

async function main() {
  const tmp = mkdtempSync(join(tmpdir(), "osd-state-verify-"));
  let policy, admin;
  try {
    policy = await imp("src/agent/permission-policy.js");
  } catch (e) { failures.push(`permission-policy.js not loadable: ${e.message}`); }
  try {
    admin = await imp("src/executor/native/admin-channel.js");
  } catch (e) { failures.push(`admin-channel.js not loadable: ${e.message}`); }

  // --- Temp dir: permission policy round-trip ---
  if (policy) {
    const get = policy.getPermissionMode;
    const set = policy.setPermissionMode;
    check(typeof get === "function" && typeof set === "function", "policy get/set exports exist");
    if (get && set) {
      check(get({ stateDir: tmp }) === "ask-risky", "absent policy defaults to ask-risky");
      for (const mode of MODES) {
        set(mode, { stateDir: tmp });
        check(get({ stateDir: tmp }) === mode, `policy round-trip ${mode}`);
        const file = join(tmp, "execution-permission.json");
        check(existsSync(file), `execution-permission.json written for ${mode}`);
        const parsed = JSON.parse(readFileSync(file, "utf8"));
        check(MODES.includes(parsed.mode), `persisted mode ${parsed.mode} in schema`);
      }
      try { set("bogus", { stateDir: tmp }); failures.push("invalid mode was accepted"); }
      catch { check(get({ stateDir: tmp }) === "ask-risky" || MODES.includes(get({ stateDir: tmp })), "invalid mode not persisted"); }
    }
  }

  // --- Temp dir: admin-control defaults + atomic patch round-trip ---
  if (admin) {
    const status = admin.adminControlStatus;
    const writePatch = admin.writeAdminControlPatch;
    check(typeof status === "function" && typeof writePatch === "function", "admin status/write exports exist");
    if (status && writePatch) {
      const def = status({ dir: tmp });
      check(def.enabled === false && def.pipe === "" && typeof def.integrity === "string", "admin-control defaults present");
      writePatch({ enabled: true, pipe: "x", pid: 7, healthy: true }, { dir: tmp });
      const after = status({ dir: tmp });
      check(after.enabled === true && after.pipe === "x" && after.pid === 7, "admin patch persisted");
      const file = join(tmp, admin.ADMIN_FILE);
      check(existsSync(file), "admin-control.json written");
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      check(typeof parsed.enabled === "boolean", "enabled boolean");
      check(typeof parsed.pipe === "string", "pipe string");
      check(typeof parsed.pid === "number", "pid number");
    }
  }

  // --- Real state dir: read-only inspection (never written) ---
  const stateDir = platform.stateDir();
  const realFiles = ["execution-permission.json", "admin-control.json"].map((f) => join(stateDir, f));
  for (const file of realFiles) {
    if (!existsSync(file)) continue;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      check(parsed && typeof parsed === "object", `${file} parses`);
      if (file.endsWith("execution-permission.json")) {
        check(parsed.mode == null || MODES.includes(parsed.mode), `${file} mode schema`);
      } else if (parsed.enabled != null) {
        check(typeof parsed.enabled === "boolean", "real admin enabled boolean");
        check(typeof parsed.pipe === "string", "real admin pipe string");
      }
    } catch (e) { failures.push(`${file} unreadable: ${e.message}`); }
  }

  if (real) console.error("note: --real was passed; this script still does not write the real state dir");
  const result = { stateDir, failures, ok: failures.length === 0 };
  console.log(JSON.stringify(result));
  rmSync(tmp, { recursive: true, force: true });
  process.exit(result.ok ? 0 : 1);
}

main().catch((e) => { console.error(`verify-state-files: ${e.message}`); process.exit(1); });
