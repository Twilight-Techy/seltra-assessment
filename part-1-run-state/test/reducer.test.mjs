import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createReducer, EventConflictError } from "../../dist/part-1-run-state/src/index.js";

const fixture = readFileSync(new URL("./fixtures/run-events.jsonl", import.meta.url), "utf8")
  .trim().split(/\r?\n/).map(JSON.parse);

const expected = {
  run_a: { status: "completed", attempt: 1, completedSteps: [1, 2, 3, 4], contiguousThrough: 25, missing: [] },
  run_b: { status: "completed", attempt: 1, completedSteps: [1, 2, 3, 4, 5], contiguousThrough: 28, missing: [] },
  run_c: { status: "completed", attempt: 2, completedSteps: [1, 2, 3], contiguousThrough: 18, missing: [] },
  run_d: { status: "stalled", attempt: 1, completedSteps: [1], contiguousThrough: 6, missing: [7] },
  run_e: { status: "awaiting_approval", attempt: 1, completedSteps: [], contiguousThrough: 2, missing: [] },
};

function event(seq, type, data = {}, runId = "run") {
  return { id: `${runId}-${seq}`, runId, seq, type, at: "2026-11-20T09:00:00.000Z", data };
}

function reducerFor(events) {
  const reducer = createReducer();
  events.forEach(reducer.apply);
  return reducer;
}

function randomFrom(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

function shuffledWithDuplicates(events, random) {
  const shuffled = events.flatMap(e => random() < 0.35 ? [e, e] : [e]);
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

test("all five snapshots match the independently specified fixture outcomes", () => {
  assert.equal(fixture.length, 102);
  const reducer = reducerFor(fixture);
  for (const [runId, snapshot] of Object.entries(expected)) {
    assert.deepEqual(reducer.snapshot(runId), snapshot, runId);
  }
});

test("1,000 seeded permutations with added duplicates produce the same snapshots", () => {
  for (let seed = 1; seed <= 1000; seed++) {
    const reducer = reducerFor(shuffledWithDuplicates(fixture, randomFrom(seed)));
    for (const [runId, snapshot] of Object.entries(expected)) {
      assert.deepEqual(reducer.snapshot(runId), snapshot, `seed ${seed}, ${runId}`);
    }
  }
});

test("run_d remains stalled until the missing event arrives, then completes unverified", () => {
  const reducer = reducerFor(fixture);
  assert.deepEqual(reducer.snapshot("run_d"), expected.run_d);
  reducer.apply(event(7, "step.started", { step: 2 }, "run_d"));
  assert.deepEqual(reducer.snapshot("run_d"), {
    status: "completed_unverified", attempt: 1,
    completedSteps: [1, 2], contiguousThrough: 9, missing: [],
  });
});

test("a JSON checkpoint restores the pending tail and detects repeats after the cursor", () => {
  const first = event(1, "run.created");
  const second = event(2, "build.verify.passed");
  const third = event(3, "run.completed");
  const reducer = reducerFor([third, first]);
  assert.deepEqual(reducer.snapshot("run"), {
    status: "stalled", attempt: 1, completedSteps: [], contiguousThrough: 1, missing: [2],
  });
  const saved = JSON.parse(JSON.stringify(reducer.checkpoint()));
  const restored = createReducer(saved);
  restored.apply(first);
  restored.apply(second);
  assert.deepEqual(restored.snapshot("run"), reducerFor([first, second, third]).snapshot("run"));
  assert.equal(restored.snapshot("run").status, "completed");
  restored.apply({ ...first, data: { attempt: 2 } });
  assert.throws(() => restored.snapshot("run"), EventConflictError);
});

test("a conflicting duplicate quarantines only that run in either order", () => {
  const a = event(1, "run.created", { attempt: 1 });
  const b = { ...a, data: { attempt: 2 } };
  const other = event(1, "run.created", {}, "other");
  for (const delivery of [[a, other, b], [b, a, other]]) {
    const reducer = reducerFor(delivery);
    assert.throws(() => reducer.snapshot("run"), {
      name: "EventConflictError", message: "Run run contains conflicting events.",
    });
    assert.equal(reducer.snapshot("other").attempt, 1);
    assert.throws(() => createReducer(reducer.checkpoint()).snapshot("run"), EventConflictError);
  }
});

test("key order inside equivalent duplicate payloads has no effect", () => {
  const reducer = reducerFor([
    event(1, "run.created", { attempt: 1, nested: { a: 1, b: 2 } }),
    event(1, "run.created", { nested: { b: 2, a: 1 }, attempt: 1 }),
  ]);
  assert.equal(reducer.snapshot("run").attempt, 1);
});

test("starting a retry at step one clears every old step; invalid seq values are ignored", () => {
  const reducer = reducerFor([
    event(0, "build.verify.passed"),
    event(-5, "run.failed"),
    event(1, "run.created"),
    event(2, "step.completed", { step: 1 }),
    event(3, "step.completed", { step: 2 }),
    event(4, "run.failed", { retryable: true }),
    event(5, "run.resumed", { fromStep: 1, attempt: 2 }),
    event(6, "run.completed"),
  ]);
  assert.deepEqual(reducer.snapshot("run"), {
    status: "completed_unverified", attempt: 2, completedSteps: [], contiguousThrough: 6, missing: [],
  });
});
