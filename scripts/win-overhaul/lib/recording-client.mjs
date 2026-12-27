// Recording proxy around NativeClient: times every native call, writes one timeline record per
// atomic action into the evidence pack, and enforces the bench anti-cheat rules. Local-only
// grounding -> modelMs is always 0; localExecMs is measured around the actual helper call.
const URL_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const OPEN_OPS = new Set(["open", "openApp", "open_app"]);

export function createRecordingClient({ client, evidence = null }) {
  function guard(op, args) {
    if (!OPEN_OPS.has(op)) return;
    if (args.url || args.file || URL_RE.test(String(args.target ?? ""))) {
      throw new Error(`anti-cheat: ${op} must not carry a URL or file path`);
    }
  }

  return {
    get raw() { return client; },

    async open(opts) { return client.open(opts); },

    async call(op, args = {}, opts = {}) {
      guard(op, args);
      const t0 = performance.now();
      let reply;
      try {
        reply = await client.call(op, args, opts);
        return reply;
      } finally {
        const ms = Math.round(performance.now() - t0);
        evidence?.recordAction({
          op, args,
          via: reply?.via ?? null,
          effect: reply?.effect ?? null,
          changed_ratio: reply?.changed_ratio ?? null,
          verified: reply?.verified ?? null,
          point: reply?.point ?? null,
          ms, modelMs: 0, localExecMs: ms,
        });
      }
    },

    async close() { await client.close(); },
  };
}
