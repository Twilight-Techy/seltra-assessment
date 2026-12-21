export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface RunEvent {
  id: string;
  runId: string;
  seq: number;
  type: string;
  at: string;
  data: Record<string, Json>;
}

export type RunStatus =
  | "awaiting_plan"
  | "awaiting_approval"
  | "building"
  | "verifying"
  | "repairing"
  | "completed"
  | "completed_unverified"
  | "failed"
  | "stalled";

export interface RunState {
  status: Exclude<RunStatus, "stalled">;
  attempt: number;
  completedSteps: Set<number>;
  verified: boolean;
  canResume: boolean;
}

export function initialState(): RunState {
  return {
    status: "awaiting_plan",
    attempt: 1,
    completedSteps: new Set(),
    verified: false,
    canResume: false,
  };
}

export function isTerminal(status: RunStatus): boolean {
  return status === "completed" || status === "completed_unverified" || status === "failed";
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function applyInOrder(state: RunState, event: RunEvent): void {
  const { data, type } = event;
  if (isTerminal(state.status) && type !== "run.resumed") return;

  switch (type) {
    case "run.created":
      if (event.seq === 1 && positiveInteger(data.attempt)) state.attempt = data.attempt;
      break;
    case "plan.proposed":
      state.status = "awaiting_approval";
      break;
    case "plan.approved":
      state.status = "building";
      break;
    case "step.started":
      if (state.status !== "repairing") state.status = "building";
      break;
    case "step.completed":
      if (positiveInteger(data.step)) state.completedSteps.add(data.step);
      break;
    case "build.verify.started":
      state.status = "verifying";
      break;
    case "build.verify.passed":
      state.verified = true;
      break;
    case "build.verify.failed":
      state.verified = false;
      state.status = "repairing";
      break;
    case "run.completed":
      state.status = state.verified ? "completed" : "completed_unverified";
      break;
    case "run.failed":
      state.status = "failed";
      state.canResume = data.retryable === true;
      break;
    case "run.resumed": {
      const fromStep = data.fromStep;
      if (state.status !== "failed" || !state.canResume || !positiveInteger(fromStep)) return;
      for (const step of state.completedSteps) {
        if (step >= fromStep) state.completedSteps.delete(step);
      }
      state.attempt += 1;
      state.verified = false;
      state.canResume = false;
      state.status = "building";
      break;
    }
  }
}
