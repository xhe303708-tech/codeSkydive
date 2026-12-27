// `codeskydive restart`: restart the service on the port, whoever hosts it. codeSkydive.app hosts it
// (under the app's Accessibility and Screen Recording grants) and starts it again when its node
// process exits cleanly, so a SIGTERM to the listener is a restart. On Windows codeSkydive.exe hosts it
// and restarts it on codeskydive://restart (a signal there would be a hard kill). Waits until /health
// answers from a new process.
import { platform } from "./platform/index.js";

const health = (port) => fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) }).then((r) => r.json()).catch(() => null);
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

export function listener(port, os = platform) { return os.listener(port); }

export async function restart(port = 18790, { waitMs = 30000, os = platform } = {}) {
  const pid = listener(port, os);
  if (!os.restartHost) {
    console.error(`codeskydive restart: no app hosts the service on this platform yet, so nothing would start it again${pid ? ` (pid ${pid} serves ${port})` : ""}; stop it and run \`codeskydive serve\``);
    return 1;
  }
  if (!pid) {
    console.error(`codeskydive restart: nothing listens on ${port}; open ${os.restartHost} to start the service`);
    return 1;
  }
  const before = (await health(port))?.started;
  try { await os.stopService(pid, port); } catch (e) { console.error(`codeskydive restart: ${e.message}`); return 1; }
  const t0 = Date.now();
  while (Date.now() - t0 < waitMs) {
    await sleep(250);
    const h = await health(port);
    if (h?.started && h.started !== before) {
      console.log(`codeskydive restart: pid ${listener(port)} serves ${port} (started ${h.started}, ax_trusted ${h.ax_trusted}) after ${Date.now() - t0} ms`);
      return 0;
    }
  }
  console.error(`codeskydive restart: asked pid ${pid} to stop, but no new service answered on ${port} within ${waitMs / 1000} s; is ${os.restartHost} running and hosting the service?`);
  return 1;
}
