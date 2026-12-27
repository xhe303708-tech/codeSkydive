// Side-effect startup shim: import first so process.env carries both CODESKYDIVE_* and legacy
// OPENSKYDIVE_* before any other project module evaluates its top-level env reads.
import { syncEnvAliases } from "./env-compat.js";

syncEnvAliases();
