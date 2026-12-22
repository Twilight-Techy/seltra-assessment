import assert from "node:assert/strict";
import test from "node:test";
import { applyInOrder, initialState } from "../../dist/part-1-run-state/src/state.js";

test("a resume retains only earlier work and requires fresh verification", () => {
  const state = initialState();
  const event = (type, data = {}) => applyInOrder(state, { type, data });
  event("step.completed", { step: 1 });
  event("step.completed", { step: 2 });
  event("build.verify.passed");
  event("run.failed", { retryable: true });
  event("run.resumed", { fromStep: 2 });
  assert.deepEqual([...state.completedSteps], [1]);
  assert.equal(state.attempt, 2);
  assert.equal(state.status, "building");
  event("run.completed");
  assert.equal(state.status, "completed_unverified");
});

test("a nonretryable failure cannot be resumed", () => {
  const state = initialState();
  applyInOrder(state, { type: "run.failed", data: { retryable: false } });
  applyInOrder(state, { type: "run.resumed", data: { fromStep: 1 } });
  assert.equal(state.status, "failed");
  assert.equal(state.attempt, 1);
});

test("a later verification failure invalidates the earlier pass", () => {
  const state = initialState();
  applyInOrder(state, { type: "build.verify.passed", data: {} });
  applyInOrder(state, { type: "build.verify.failed", data: {} });
  applyInOrder(state, { type: "step.started", data: { step: 2 } });
  assert.equal(state.status, "repairing");
  applyInOrder(state, { type: "run.completed", data: {} });
  assert.equal(state.status, "completed_unverified");
});
