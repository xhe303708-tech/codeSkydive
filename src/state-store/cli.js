// `codeskydive state`: export the SQLite state as JSON or replace it from such an export. The
// export includes token hashes (never plaintext secrets), runs, the current thread and imported
// usage records; the file is written atomically with mode 0600.
import { readFileSync } from "node:fs";
import { writeFileAtomic } from "../atomic-file.js";
import { StateStore, defaultStatePath } from "./index.js";

const USAGE = "usage: codeskydive state export [file] | import <file>";

export function stateCommand(argv, { path = defaultStatePath(), log = console.log, err = console.error } = {}) {
  const [action, file, extra] = argv;
  if (extra || !["export", "import"].includes(action) || (action === "import" && !file)) {
    err(`codeskydive state: ${USAGE}`);
    return 2;
  }
  let store;
  try {
    store = new StateStore(path);
    if (action === "export") {
      const doc = store.exportState();
      const text = `${JSON.stringify(doc, null, 2)}\n`;
      if (file) {
        writeFileAtomic(file, text);
        log(`exported ${file}`);
      } else {
        log(text.trimEnd());
      }
      return 0;
    }
    const doc = JSON.parse(readFileSync(file, "utf8"));
    const counts = store.importState(doc);
    log(`imported ${counts.tokens} tokens, ${counts.runs} runs, ${counts.thread} thread, ${counts.usage} usage records`);
    return 0;
  } catch (e) {
    err(`codeskydive state: ${e.message}`);
    return 2;
  } finally {
    store?.close();
  }
}
