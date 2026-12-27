// @ts-check
// The package's semver reaches protocol clients; versionLabel is the human-facing product label. Keeping
// the two separate lets a competition/test build say "比赛测试版本 0.01" without breaking semver tooling.
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
export const VERSION = pkg.version;
export const VERSION_LABEL = pkg.versionLabel ?? pkg.version;
