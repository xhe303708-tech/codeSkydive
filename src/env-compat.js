// Environment variable compatibility after the codeSkydive brand rename: CODESKYDIVE_* is the
// primary prefix and legacy OPENSKYDIVE_* stays supported. When both are set, CODESKYDIVE_* wins.
const NEW_PREFIX = "CODESKYDIVE_";
const OLD_PREFIX = "OPENSKYDIVE_";

// Returns a plain-object view of env with both prefixes populated to the same value.
export function withEnvAliases(env = {}) {
  const src = env || {};
  const out = { ...src };
  for (const k of Object.keys(src)) {
    if (k.startsWith(OLD_PREFIX)) {
      const nk = NEW_PREFIX + k.slice(OLD_PREFIX.length);
      if (out[nk] === undefined) out[nk] = src[k];
    }
  }
  for (const k of Object.keys(out)) {
    if (k.startsWith(NEW_PREFIX) && out[k] !== undefined) {
      out[OLD_PREFIX + k.slice(NEW_PREFIX.length)] = out[k];
    }
  }
  return out;
}

// Mirrors aliases into a mutable environment object (process.env) at process startup, so direct
// process.env.CODESKYDIVE_* reads and spawned child processes both see either prefix.
export function syncEnvAliases(env = process.env) {
  const merged = withEnvAliases(env);
  for (const [k, v] of Object.entries(merged)) {
    if ((k.startsWith(NEW_PREFIX) || k.startsWith(OLD_PREFIX)) && env[k] !== v) env[k] = String(v);
  }
  return env;
}
