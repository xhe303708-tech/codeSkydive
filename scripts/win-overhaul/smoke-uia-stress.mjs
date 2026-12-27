// Live UIA stress smoke: rounds of health + read-only `ax` against an isolated helper on an
// isolated pipe. Never clicks, never focuses. Kills only the child it spawned. Coordinator runs
// this post-integration; syntax-checked offline in Lane 10.
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs, testPipe, defaultHelper, spawnHelper, connect, cleanup, isUiaError, repoRoot } from "./lib/smoke-client.mjs";

const args = parseArgs(process.argv.slice(2));
const rounds = Number(args.rounds ?? 40);
const helper = args.helper || defaultHelper();
const pipePath = args.pipe || testPipe();
const app = args.app || null;

if (!helper) {
  console.error("no helper binary: pass --helper <path> or build the isolated release first");
  process.exit(2);
}

let child = null;
let client = null;

async function main() {
  child = spawnHelper(helper, pipePath);
  console.log(`smoke-uia-stress: helper pid=${child.pid} pipe=${pipePath} rounds=${rounds} app=${app ?? "(none)"}`);

  let lastErr = null;
  for (let attempt = 0; attempt < 10; attempt++) {
    try { client = await connect(pipePath, () => {}); break; }
    catch (e) { lastErr = e; await sleep(500); }
  }
  if (!client) throw new Error(`helper did not open on ${pipePath}: ${lastErr?.message ?? lastErr}`);

  let uiaErrors = 0;
  let frameOk = 0;
  let hresult05 = 0;

  for (let i = 0; i < rounds; i++) {
    try {
      await client.call("health", {}, { timeoutMs: 5000, launch: false });
      if (app) {
        await client.call("ax", { app, full: true }, { timeoutMs: 10000, launch: false });
      }
      frameOk++;
    } catch (err) {
      if (isUiaError(err)) uiaErrors++;
      if (/0x80004005/i.test(String(err?.native ?? err?.code ?? err?.message ?? ""))) hresult05++;
      lastErr = err;
    }
  }

  const ok = uiaErrors === 0 && frameOk >= rounds;
  const summary = { rounds, frameOk, uiaErrors, hresult05, ok };
  console.log(JSON.stringify(summary));
  if (!ok) {
    console.error(`last error: ${lastErr?.message ?? lastErr}`);
    process.exitCode = 1;
  }
}

main()
  .catch((e) => { console.error(`smoke-uia-stress: ${e.message}`); process.exitCode = 1; })
  .finally(async () => { await cleanup({ child, client }); });
