# Part 3: Workspace recovery and billing

[Design note (PDF)](design-note.pdf) · [Markdown source](design-note.md) · [Written walkthrough](../docs/walkthrough.md#part-3-separate-a-retry-from-another-purchase)

This part is a design, not deployed or runnable code.

**Key assumption:** The database decides which revision is committed and which credit decisions are durable. A provider receipt or lookup is needed to confirm usage when a call is interrupted. If there is no reliable outcome, keep the hold and reconcile rather than dispatching again.

**With another day:** Test snapshot publication and ledger settlement against a real database and a simulated provider. Stop the worker before and after each commit, then check that restore uses the last committed revision and the same operation never creates a second ledger debit.
