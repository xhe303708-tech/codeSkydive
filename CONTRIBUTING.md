# Contributing to codeSkydive

Thanks for helping. Outside contributions are welcome: bug reports, benchmark results, docs, tests and code.

## Before you start

1. Coordinate with the maintainers before a larger change, so the approach is agreed before you write it.
2. Keep one change focused on one topic.
3. Report security problems privately to the maintainers, never in a public thread.
4. Never include secrets, personal data, private screenshots, logs or file paths in a report or demo.

## Repository layout

| Path | What | Language |
|---|---|---|
| `src/`, `bin/`, `test/` | core service: engine, executors, vision providers, MCP over stdio and HTTP | plain JavaScript (ESM, Node >= 20), no build step |
| `src/agent/` | built-in agent loop | plain JavaScript |
| `native/` | macOS helper | Swift |
| `native-win/` | Windows helper | Rust |
| `app/` | macOS app | Swift |
| `bench/` | benchmarks | plain JavaScript |

## Code rules

- Match the language of the directory you change (table above). Do not add TypeScript, Python or a build step.
- Agree on any new dependency before adding it.
- Aim for files of 200 lines or fewer; 300 is the hard limit.
- Docs, code comments and commit messages are in English.
- App UI text is written in English in the Swift source; add every new string to both
  `app/Resources/zh-Hans.lproj` and `app/Resources/zh-Hant.lproj`.
- Every executor request must end with the executor's `reset()`.
- Original work only: never copy another product's assets, icons, copy or visuals.

## Tests

- `npm test` runs the unit tests. They use fakes, temp dirs and port 0, so they are safe to run any time.
- Live tests (`test/e2e-*.js`, `bench/*`) drive real apps and the pointer. They wait their turn in a host-wide queue:
  reuse `test/live-setup.js` the way `test/e2e-http.js` does, so a script approves and starts its apps in the
  background and revokes those approvals on exit. Run a command that does not queue itself with
  `codeskydive queue -- <command>`.
- Use invented text only.
- Say which tests you ran and on which OS version.

## Commits and review

- Write the commit body with four short sections: `Changes:`, `Validation:`, `Impact:` and `Traceability:`.
- A change users will notice gets one `What's new:` line per feature in the body, written for users.
- By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
- Every change is reviewed before it is merged. Reviewers may ask for changes, split a change, or decline one that
  does not fit the project; they will say why.
