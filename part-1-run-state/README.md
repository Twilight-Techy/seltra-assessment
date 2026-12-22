# Part 1: Run-state reducer

Use `npm test` from the repository root. After a build, the entry point is `dist/part-1-run-state/src/index.js`.

Each run has its own cursor and pending map. When an event arrives, the reducer records it and applies consecutive events starting at the cursor plus one. No event after a gap can affect the attempt, completed steps or verification. For example, Seltra's `run_d` has sequence 8 and 9 buffered at cursor 6; it reports a gap at 7 instead of reporting completion. If 7 arrives and nothing in that attempt passed verification, the run becomes `completed_unverified`.

A checkpoint contains the folded state, its cursor, the pending events and the duplicate index. Restoring it does not replay the history. Save the checkpoint atomically if using it with a durable event source; the reducer does not itself acknowledge events or claim to provide a storage transaction.

## Assumptions

- Sequence numbers are positive safe integers assigned per run. Other sequence numbers are ignored. An unseen run has no snapshot. A known internal gap reports `stalled` unless the applied prefix is already terminal. A quiet run without a known gap does not become stalled based on wall-clock time.
- A retryable failure waits for a valid resume. Resume increments the current attempt, keeps only steps strictly before `fromStep`, and clears verification. Ordinary tool failures are not terminal run failures. A failed verification clears a prior pass and enters repair.
- A duplicate is the same run, sequence, ID, type, timestamp and JSON payload. Object-key order does not matter. Conflicting content at a sequence number, or reuse of an event ID at a new sequence, quarantines that run. Its snapshot throws `EventConflictError` instead of returning a state chosen by arrival order. This is also true after a checkpoint. Recovery requires a trusted corrected stream; silently picking the first delivery would make the result nondeterministic.
- The checkpoint is versioned and intended for trusted storage. The runtime API accepts typed JSON events. Unknown event types consume their sequence number but do not change the state.

For valid input, each unique event is buffered and folded once, using expected constant-time map operations apart from payload normalization and state changes. Returning a snapshot also scans the uncommitted sequence span to report every missing number and sorts the completed step numbers. The duplicate index retains evidence for committed events so a late conflicting delivery is still detectable after restart.

## With another day

I would connect the checkpoint seam to a durable event source and test a restart on both sides of the checkpoint commit. After the restart, a replayed delivery should not advance the run twice, and no acknowledged event should be missing from the restored state.

## Code and tests

- [Reducer, pending buffer, and checkpoints](src/index.ts)
- [Ordered state transitions](src/state.ts)
- [Fixture and reducer tests](test/reducer.test.mjs) and [state transition tests](test/state.test.mjs)
- [Focused walkthrough](../docs/walkthrough.md#part-1-dont-infer-progress-across-a-gap)
