# Durable workspaces and exactly-once billing

Seltra technical assessment | Part 3 | Ibrahim Makanjuola

## 1. Save the work, not the sandbox

**Use object storage for bytes and Postgres for decisions.** The sandbox is disposable. A saved workspace revision, its matching run checkpoint, and credit decisions are not.

### What a revision contains

An immutable snapshot contains the workspace source, user edits, generated assets needed by the app, nonsecret build configuration, and dependency lockfiles. Its manifest records the workspace ID, parent revision, runtime image digest, format version, and the size and SHA-256 digest of each file. The database stores the manifest reference and digest, the revision number, and the matching run checkpoint: attempt, contiguous event cursor, derived state, and durable step/output references. Keep secrets in a vault and store references only. Do not snapshot process memory, caches, dependency directories, raw credentials, or bound ports.

### Publish a save

Freeze the changed tree at a save boundary, then upload its immutable files and manifest under a workspace-scoped prefix. In one database transaction, check the expected parent revision and current worker generation, then publish the revision and matching run checkpoint together. The save or step is acknowledged only after commit. A stalled worker cannot publish after its lease is replaced: every authoritative write checks the generation, not just the lease expiry. If the upload succeeds but the transaction loses the race, the upload is unreferenced and can be collected after a grace period. Ordinary editor saves use the same revision check so an older build cannot overwrite a newer user edit.

### Restore into a fresh sandbox

Read the current revision from the database primary, not the newest object by timestamp. Verify workspace, revision, schema/runtime compatibility, and manifest/file digests before staging files. Recreate the pinned runtime, restore vault references and recorded outputs, then make the staged tree live and load the associated checkpoint. Restore never calls a model. If the pointer moves during staging, recheck it before activation; if a file is missing or corrupt, fail the restore visibly. A known-good older revision can be shown read-only, clearly labeled, but cannot silently replace the current revision.

**Boundary:** no acknowledged edit or completed step should disappear. Bytes only in a lost sandbox's memory are not recoverable. If a tool action may already have happened but has no durable result, stop at that step until its outcome can be established. Restore and deliberate resumption are separate operations.

## 2. Reserve before dispatch, settle once

Use integer microcredits. An account's spendable balance is `balance - held`. Compute the maximum charge from a pinned price version and bounded input and output usage. Do not route uncapped work through this path.

```text
credit_accounts(workspace_id PK, balance, held)
model_calls(workspace_id, operation_id, request_digest, price_version,
            reservation, status, provider_receipt, actual, result_ref)
  PK (workspace_id, operation_id)
credit_ledger(entry_id PK, workspace_id, kind, operation_id, delta, created_at)
  UNIQUE (workspace_id, operation_id) WHERE kind = 'model_charge'
```

Every model debit must reference an existing operation and have a non-null operation ID. The exact debit key is **`(workspace_id, operation_id)`**. Allocate and save the operation UUID in the durable run journal before dispatch. The same logical call reuses it across transport retries and worker restarts; a genuinely new model call gets a new ID. Reject attempts to reuse an ID with a different request digest. Keep the identity for the life of the corresponding ledger record, not a short transport retry window.

**Reserve.** In one transaction, lock the workspace account row, then look up the operation. If it already exists, return its saved status or result without holding more credits. Otherwise, if the spendable balance covers the cap, create the operation and increase `held`. If it does not, record a decline for that ID; a new user-authorized attempt can get a new ID. Enforce `0 <= held <= balance` in the database. All credit writers take the account lock first.

**Dispatch and meter.** A worker claims a reserved operation with a conditional state change before dispatch. Use the same provider idempotency key if supported. Persist the provider receipt, usage, and result reference on the operation before settlement, without replacing a conflicting receipt. Compute actual cost from validated, nonnegative usage at the reserved price. If the provider confirms no usage, release the hold without a debit. If partial billable usage is confirmed, charge just that amount. Unknown usage or a reported amount greater than the cap goes to reconciliation; do not retry blindly, release the hold on a timer, or overdraw the account.

**Settle.** Lock the account and operation in that order. If already settled, return the saved decision. Otherwise, for a recorded receipt with actual cost between zero and the cap, insert the uniquely keyed debit, reduce `balance` by actual usage and `held` by the full reservation, and mark the operation settled in the same transaction. A recovery worker scans recorded-but-unsettled calls. Ledger credits, debits and refunds are append-only; corrections are separate entries.

**Trade-off:** a single lock per workspace makes the balance rule simple, at the cost of serializing short credit transactions. No lock spans a model call. Exactly-once refers to the customer ledger, not an unverifiable external provider execution. Pending holds can temporarily reduce spendable credits.

## 3. Walk through the failures

### Sandbox evicted mid-step

The database still points at revision 12 and its matching cursor. The replacement worker acquires a new generation and verifies and restores revision 12 without making a model call. If the previous worker uploaded revision 13 but never committed, it is not a saved revision. If a model call or tool action was already recorded, reuse its stored result. If dispatch was recorded but the outcome is unknown, reconcile it before retrying. An old worker cannot publish its revision after the replacement takes ownership.

### Backend restarts after usage is recorded

A call held six credits and has a durable four-credit receipt. If settlement never committed, the hold remains six and the balance is unchanged. Recovery debits four once and removes all six from `held`. If settlement committed but the response was lost, the operation is already settled and the retry returns the stored result. It neither debits four again nor releases the hold again.

### Two builds need the same last credit

The workspace starts with balance one and no holds. A and B have different operation IDs. A locks the row first and reserves one; B then sees no spendable credit and never calls the provider. If A settles for one, the final balance and held amount are both zero. If A's reply is lost, retrying A with the original ID still returns the recorded result. If A is confirmed to have incurred no usage, releasing its hold makes the credit available for a new request.

## Measure first

1. **Ledger reconciliation:** page immediately for any workspace whose stored balance differs from the sum of ledger entries, or whose held amount differs from its active reservations. Reconcile from a consistent database snapshot.
2. **Restore failures:** alert when over 1% of restores fail in a rolling hour with at least 20 attempts. Count corrupt, missing, or incompatible snapshot failures; report revision races separately.
3. **Unresolved holds:** alert when any dispatched or usage-recorded hold is still unresolved after 15 minutes. Break down whether the provider outcome is missing or settlement is stuck. Do not release holds as an alert side effect.
