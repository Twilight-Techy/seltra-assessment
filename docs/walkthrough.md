# Written walkthrough

From the repository root, run `npm ci` and `npm test` with Node.js 20 or later. The full command compiles the TypeScript and runs 18 local tests. The focused commands below use that build. Part 3 is a design walkthrough, not a runnable system.

## Part 1: Don't infer progress across a gap

```sh
node --test --test-name-pattern="run_d remains stalled|1,000 seeded permutations" part-1-run-state/test/reducer.test.mjs
```

- **Gap:** In the fixture, `run_d` receives sequences 8 and 9 while 7 is missing. Its snapshot reports `stalled`, `contiguousThrough: 6` and `missing: [7]`. The test supplies 7; the reducer drains through 9 and returns `completed_unverified`, because this attempt never had a passing verification.
- **Order independence:** The test shuffles and adds duplicates to the fixture 1,000 times. Every permutation must produce the same final snapshots as the original fixture order.
- **Trade-off:** Knowing which events were already applied takes memory. Keeping that evidence across checkpoints lets the reducer detect conflicting history even after restart. The reducer does not itself commit a checkpoint and acknowledge an event as one durable operation.

[Part 1 notes](../part-1-run-state/README.md) · [Reducer entry point](../part-1-run-state/src/index.ts) · [Fixture tests](../part-1-run-state/test/reducer.test.mjs)

## Part 2: Deny before opening a connection

```sh
node --test --test-name-pattern="HTTP authorizes both app and workspace|cookie-authenticated WebSocket relays messages" part-2-preview-proxy/test/preview-proxy.test.mjs
```

- **Authorization:** The mock upstream receives zero requests for credentials that do not match the app or workspace. A correctly scoped request reaches the registered app. Look for the shared authorization decision before the HTTP forwarding path and WebSocket upgrade path.
- **Expiry:** A valid cookie-authenticated WebSocket relays a message from the local mock. Once its token expires, the proxy closes the transport. This is not a browser HMR test.
- **Least certain:** A successful mock run does not prove origin isolation, iframe cookie behavior, or production HMR. The suite does not establish full hostile-input coverage.

[Part 2 notes](../part-2-preview-proxy/README.md) · [Server](../part-2-preview-proxy/src/server.ts) · [Local proxy tests](../part-2-preview-proxy/test/preview-proxy.test.mjs)

## Part 3: Separate a retry from another purchase

Read the [design note](../part-3-workspace-recovery/design-note.pdf), then trace these cases. These are expected outcomes of the design, not measured results.

| Scenario | Expected outcome |
| --- | --- |
| Sandbox is evicted before a newer snapshot is committed | A fresh worker restores the last committed revision and matching checkpoint, without a model call. |
| Backend restarts after usage is recorded | A durable receipt can be settled once. If settlement already committed but the reply was lost, a retry returns the saved decision without a second debit. |
| Two builds race for one remaining credit | The first reservation leaves no spendable balance. The other operation is declined before provider dispatch. |

**Assumption to challenge:** A reliable provider receipt or lookup can establish the outcome of an interrupted call. If it cannot, the design keeps the reservation and marks the operation for reconciliation rather than assuming failure or dispatching again.

[Markdown design note and failure cases](../part-3-workspace-recovery/design-note.md#3-walk-through-the-failures)
