// Lazy loader for coords.js so the smoke scripts degrade cleanly if it is not present yet.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { repoRoot } from "./smoke-client.mjs";

let cached = null;
export async function importCoords() {
  if (!cached) cached = await import(pathToFileURL(join(repoRoot, "src", "vision", "coords.js")).href);
  return cached;
}
