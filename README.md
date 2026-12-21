# Seltra assessment

This repository contains the run-state reducer and tenant-safe preview proxy. It also includes the workspace recovery and billing design note.

## Setup

Use Node.js 20 or later.

```sh
npm ci
npm test
```

The test command compiles TypeScript and runs the reducer and local proxy suites. No cloud account, app deployment, or credentials are needed. Neither part has a runtime package dependency; the WebSocket package is used by the tests only.

## Parts and walkthroughs

- [Part 1: Run-state reducer](docs/part-1-reducer.md). Walk through the missing event in `run_d`, retry state, and the checkpoint boundary.
- [Part 2: Preview proxy](docs/part-2-preview-proxy.md). Walk through authorization, redirect handling, and an open WebSocket expiring.
- [Part 3: Workspace recovery and billing](docs/design-note.pdf), with [Markdown source](docs/design-note.md).

[Written walkthrough](docs/walkthrough.md): what to run, what to look for, and what remains uncertain.

## Assumptions and another day

The linked walkthroughs contain each part's assumptions. For the reducer, the next step would be testing atomic checkpoint and acknowledgement against durable storage. For the proxy, the next step would be browser-level testing with a real HMR application and a dedicated preview origin for each tenant, including cookie and iframe behavior. The current local tests do not establish production browser isolation. For the design, the next step would be fault-injection tests around snapshot publication and ledger settlement using a real database and a simulated provider.

## AI disclosure

OpenAI Codex helped design and implement Parts 1 and 2, wrote and ran the local tests, and drafted the technical documentation, Part 3 design note, and written walkthrough.
