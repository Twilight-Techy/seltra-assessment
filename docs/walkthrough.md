# Written walkthrough

Run `npm ci` and `npm test` from the repository root. Parts 1 and 2 have 18 local tests in total. Part 3 is a design, not a deployed system.

## Part 1: Don't infer progress across a gap

Start at `run_d` in the fixture. Sequence 9 says completed, but 7 is absent: the frontier stays at 6. Feed in 7 and the run becomes `completed_unverified`, not completed. That gives a faster proof than reading every event rule. The same test suite compares the final snapshots across 1,000 seeded permutations with added duplicates.

The choice I would discuss first is conflict handling. Retaining duplicate evidence after the cursor costs memory, but otherwise a restored reducer could silently accept conflicting history. This implementation quarantines a conflicting run instead of picking the first payload. [Reducer details](part-1-reducer.md)

## Part 2: Deny before opening a connection

Send a valid token for one app to another and confirm that neither sandbox receives a request. Then relay a valid WebSocket message and watch the connection close at token expiry. The shared authorization function runs before either forwarding path.

The part I would test next is the real browser boundary: preview origin, cookie behavior, and HMR in an actual iframe. The current tests use local mock apps. They do not establish browser-origin isolation or cover parser attack reproduction. [Proxy details](part-2-preview-proxy.md)

## Part 3: Separate a retry from another purchase

Give a workspace one credit and start two different calls. Only one gets a reservation. Lose the winner's response and retry that same operation: the recorded result comes back with no second debit. Then evict the sandbox and restore the committed revision and checkpoint without a model call.

The assumption I'd challenge is provider reconciliation. Without a reliable provider receipt or lookup, neither a timeout nor an empty response tells us whether work happened. The design preserves the hold and makes the uncertainty visible rather than silently retrying. [Design note](design-note.pdf)
