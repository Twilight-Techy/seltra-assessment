# Seltra assessment

This repository contains Part 1, the run-state reducer. The preview proxy and design note are not included yet.

## Run it

Use Node.js 20 or later.

```sh
npm ci
npm test
```

TypeScript is a build-only dependency. The reducer has no runtime dependencies. After `npm run build`, the entry point is `dist/reducer/index.js`.

```ts
import { createReducer } from "./dist/reducer/index.js";

const reducer = createReducer();
reducer.apply(event);
const state = reducer.snapshot(event.runId);

const saved = JSON.stringify(reducer.checkpoint());
// Store saved durably before acknowledging a delivery.
const restored = createReducer(JSON.parse(saved));
```

## How Part 1 works

Each run has its own cursor and pending map. When an event arrives, the reducer records it and applies consecutive events starting at the cursor plus one. No event after a gap can affect the attempt, completed steps or verification. For example, Seltra's `run_d` has sequence 8 and 9 buffered at cursor 6; it reports a gap at 7 instead of reporting completion. If 7 arrives and nothing in that attempt passed verification, the run becomes `completed_unverified`.

A checkpoint contains the folded state, its cursor, the pending events and the duplicate index. Restoring it does not replay the history. Save the checkpoint atomically if using it with a durable event source; the reducer does not itself acknowledge events or claim to provide a storage transaction.

## Assumptions

- Sequence numbers are positive safe integers assigned per run. Other sequence numbers are ignored. An unseen run has no snapshot. A known internal gap reports `stalled` unless the applied prefix is already terminal. A quiet run without a known gap does not become stalled based on wall-clock time.
- A retryable failure waits for a valid resume. Resume increments the current attempt, keeps only steps strictly before `fromStep`, and clears verification. Ordinary tool failures are not terminal run failures. A failed verification clears a prior pass and enters repair.
- A duplicate is the same run, sequence, ID, type, timestamp and JSON payload. Object-key order does not matter. Conflicting content at a sequence number, or reuse of an event ID at a new sequence, quarantines that run. Its snapshot throws `EventConflictError` instead of returning a state chosen by arrival order. This is also true after a checkpoint. Recovery requires a trusted corrected stream; silently picking the first delivery would make the result nondeterministic.
- The checkpoint is versioned and intended for trusted storage. The runtime API accepts typed JSON events. Unknown event types consume their sequence number but do not change the state.

For valid input, each unique event is buffered and folded once, using expected constant-time map operations apart from payload normalization and state changes. Returning a snapshot also scans the uncommitted sequence span to report every missing number and sorts the completed step numbers. The duplicate index retains evidence for committed events so a late conflicting delivery is still detectable after restart.

## If I had another day

I would test checkpoint/acknowledgement boundaries against a real durable queue and database. At production scale I would return missing ranges instead of materializing an unbounded list, and bound duplicate-index retention only once the upstream producer guarantees old sequences can't be redelivered or revised.

## AI disclosure

OpenAI Codex helped design Part 1, wrote the implementation and tests, ran the local verification, and drafted this README. No human review or test run is claimed here until it happens.
