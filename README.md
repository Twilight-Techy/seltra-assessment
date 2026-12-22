# Seltra assessment

This repository contains the run-state reducer and tenant-safe preview proxy. It also includes the workspace recovery and billing design note.

## Setup

Use Node.js 20 or later.

```sh
npm ci
npm test
```

The test command compiles TypeScript and runs the reducer and local proxy suites. No cloud account, app deployment, or credentials are needed. Neither part has a runtime package dependency; the WebSocket package is used by the tests only.

## Parts

| Part | Documentation | Source | Tests |
| --- | --- | --- | --- |
| 1. Run-state reducer | [Reducer notes](part-1-run-state/README.md) | [Buffer and checkpoints](part-1-run-state/src/index.ts), [state transitions](part-1-run-state/src/state.ts) | [Fixture and reducer](part-1-run-state/test/reducer.test.mjs), [state transitions](part-1-run-state/test/state.test.mjs) |
| 2. Tenant-safe preview proxy | [Proxy notes](part-2-preview-proxy/README.md) | [Server](part-2-preview-proxy/src/server.ts), [routing](part-2-preview-proxy/src/routing.ts), [credentials](part-2-preview-proxy/src/token.ts) | [Local proxy](part-2-preview-proxy/test/preview-proxy.test.mjs), [routing and token checks](part-2-preview-proxy/test/preview-boundary.test.mjs) |
| 3. Workspace recovery and billing | [Part 3 notes](part-3-workspace-recovery/README.md), [Three-page design note](part-3-workspace-recovery/design-note.pdf), [Markdown](part-3-workspace-recovery/design-note.md) | Design only | Not implemented |

The [written walkthrough](docs/walkthrough.md) gives focused commands, expected results, and the areas I would investigate further.

## Assumptions and with another day

- **Part 1:** Sequence numbers are positive safe integers assigned per run. State advances only across a contiguous prefix. A known gap can stall an active run; silence alone does not. Checkpoints are loaded from trusted storage. With another day, I would test checkpoint persistence and event acknowledgement across a crash using a durable event source.
- **Part 2:** The app registry and configured public origin are trusted. A TLS edge and trusted bootstrap handle browser session issuance. The mock suite does not establish production origin isolation, browser cookie behavior, or full hostile-input coverage. With another day, I would test an actual HMR app in a browser iframe on a dedicated preview origin and verify cookie and expiry behavior end to end.
- **Part 3:** The database is authoritative for committed revisions and credit decisions. If provider usage cannot be confirmed, the reservation stays held for reconciliation. With another day, I would exercise snapshot publication and ledger settlement across crashes against a real database and a simulated provider.

## AI disclosure

I used OpenAI Codex for help with design, implementation, testing, and documentation.
