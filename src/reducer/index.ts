import {
  applyInOrder, initialState, isTerminal,
  type Json, type RunEvent, type RunState, type RunStatus,
} from "./state.js";

export type { RunEvent, RunStatus } from "./state.js";

export interface Snapshot {
  status: RunStatus;
  attempt: number;
  completedSteps: number[];
  contiguousThrough: number;
  missing: number[];
}

interface ActiveRun {
  kind: "active";
  state: RunState;
  cursor: number;
  highestSeen: number;
  pending: Map<number, RunEvent>;
  seen: Map<number, string>;
  positions: Map<string, number>;
}

type Run = ActiveRun | { kind: "conflict" };

interface SavedRun {
  state: Omit<RunState, "completedSteps"> & { completedSteps: number[] };
  cursor: number;
  highestSeen: number;
  pending: RunEvent[];
  seen: [number, string][];
  positions: [string, number][];
}

export interface ReducerCheckpoint {
  version: 1;
  runs: [string, SavedRun | null][];
}

export class EventConflictError extends Error {
  constructor(runId: string) {
    super(`Run ${runId} contains conflicting events.`);
    this.name = "EventConflictError";
  }
}

function newRun(): ActiveRun {
  return {
    kind: "active",
    state: initialState(),
    cursor: 0,
    highestSeen: 0,
    pending: new Map(),
    seen: new Map(),
    positions: new Map(),
  };
}

function canonicalJson(value: Json): Json {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value).sort().map(key => [key, canonicalJson(value[key])]),
  );
}

function eventKey(event: RunEvent): string {
  return JSON.stringify([event.id, event.type, event.at, canonicalJson(event.data)]);
}

function restoreRun(saved: SavedRun | null): Run {
  if (!saved) return { kind: "conflict" };
  return {
    kind: "active",
    state: { ...saved.state, completedSteps: new Set(saved.state.completedSteps) },
    cursor: saved.cursor,
    highestSeen: saved.highestSeen,
    pending: new Map(saved.pending.map(event => [event.seq, event])),
    seen: new Map(saved.seen),
    positions: new Map(saved.positions),
  };
}

function saveRun(run: Run): SavedRun | null {
  if (run.kind === "conflict") return null;
  return {
    state: { ...run.state, completedSteps: [...run.state.completedSteps] },
    cursor: run.cursor,
    highestSeen: run.highestSeen,
    pending: [...run.pending.values()],
    seen: [...run.seen],
    positions: [...run.positions],
  };
}

export function createReducer(checkpoint?: ReducerCheckpoint) {
  if (checkpoint && checkpoint.version !== 1) {
    throw new Error("Unsupported reducer checkpoint version.");
  }

  const runs = new Map<string, Run>();
  if (checkpoint) {
    for (const [runId, saved] of structuredClone(checkpoint.runs)) {
      runs.set(runId, restoreRun(saved));
    }
  }

  return {
    apply(event: RunEvent): void {
      const { runId, id, seq } = event;
      if (!Number.isSafeInteger(seq) || seq <= 0) return;

      const run = runs.get(runId) ?? newRun();
      if (run.kind === "conflict") return;
      const key = eventKey(event);
      const seen = run.seen.get(seq);
      const position = run.positions.get(id);

      if ((seen !== undefined && seen !== key) || (position !== undefined && position !== seq)) {
        // A conflict invalidates the whole run, including any state already derived.
        runs.set(runId, { kind: "conflict" });
        return;
      }
      if (seen !== undefined) return;

      runs.set(runId, run);
      run.seen.set(seq, key);
      run.positions.set(id, seq);
      run.pending.set(seq, structuredClone(event));
      run.highestSeen = Math.max(run.highestSeen, seq);

      for (let next = run.pending.get(run.cursor + 1); next; next = run.pending.get(run.cursor + 1)) {
        applyInOrder(run.state, next);
        run.pending.delete(next.seq);
        run.cursor = next.seq;
      }
    },

    snapshot(runId: string): Snapshot | undefined {
      const run = runs.get(runId);
      if (!run) return undefined;
      if (run.kind === "conflict") throw new EventConflictError(runId);

      const missing: number[] = [];
      for (let seq = run.cursor + 1; seq <= run.highestSeen; seq++) {
        if (!run.pending.has(seq)) missing.push(seq);
      }

      const { status, attempt, completedSteps } = run.state;
      return {
        status: missing.length > 0 && !isTerminal(status) ? "stalled" : status,
        attempt,
        completedSteps: [...completedSteps].sort((a, b) => a - b),
        contiguousThrough: run.cursor,
        missing,
      };
    },

    checkpoint(): ReducerCheckpoint {
      return structuredClone({
        version: 1,
        runs: [...runs].map(([runId, run]) => [runId, saveRun(run)]),
      });
    },
  };
}
