export type BenchmarkPhase =
  | "bootstrap"
  | "initial_collapse"
  | "steady_state_input"
  | "steady_state_scroll"
  | "restore"
  | "integrity_assertions";

export interface BenchmarkIdentity {
  trialId: string;
  condition: string;
  buildHash: string;
}

export interface BenchmarkInstrumentationOptions {
  identity: BenchmarkIdentity;
  applicablePhases: readonly BenchmarkPhase[];
  now?: () => number;
  requestFrame?: (callback: (timestamp: number) => void) => number;
  cancelFrame?: (handle: number) => void;
  setTimer?: (callback: () => void, timeoutMs: number) => number;
  clearTimer?: (handle: number) => void;
  inputFrameTimeoutMs?: number;
  mark?: (name: string) => void;
  measure?: (name: string, startMark: string, endMark: string) => void;
  onInputSample?: (count: number) => void;
}

interface BenchmarkInputSnapshot {
  trustedInputEvents: number;
  samples: number[];
  overlappingInputMeasurements: number;
  unexpectedInputEvents: number;
}

export interface BenchmarkSnapshot {
  identity: BenchmarkIdentity;
  applicablePhases: readonly BenchmarkPhase[];
  phaseManifest: {
    applicable: readonly BenchmarkPhase[];
    notApplicable: readonly BenchmarkPhase[];
    validation: "PASS";
  };
  input: BenchmarkInputSnapshot;
  phases: Readonly<Record<BenchmarkPhase, { start: number | null; end: number | null }>>;
  valid: boolean;
  invalidReasons: readonly string[];
}

export interface BenchmarkInstrumentation {
  recordInput(event: Pick<InputEvent, "isTrusted">): void;
  startPhase(phase: BenchmarkPhase): void;
  endPhase(phase: BenchmarkPhase): void;
  markDocumentHidden(): void;
  finalize(): BenchmarkSnapshot;
  snapshot(): BenchmarkSnapshot;
}

export function createBenchmarkInstrumentation(options: BenchmarkInstrumentationOptions): BenchmarkInstrumentation {
  const now = options.now ?? performance.now.bind(performance);
  const requestFrame = options.requestFrame ?? (callback => window.requestAnimationFrame(callback));
  const cancelFrame = options.cancelFrame ?? (handle => window.cancelAnimationFrame(handle));
  const setTimer = options.setTimer ?? ((callback, timeoutMs) => window.setTimeout(callback, timeoutMs));
  const clearTimer = options.clearTimer ?? (handle => window.clearTimeout(handle));
  const timeoutMs = options.inputFrameTimeoutMs ?? 1_000;
  const phases = Object.fromEntries(([
    "bootstrap",
    "initial_collapse",
    "steady_state_input",
    "steady_state_scroll",
    "restore",
    "integrity_assertions",
  ] as const).map(phase => [phase, { start: null, end: null }])) as Record<BenchmarkPhase, { start: number | null; end: number | null }>;
  const input: BenchmarkInputSnapshot = {
    trustedInputEvents: 0,
    samples: [],
    overlappingInputMeasurements: 0,
    unexpectedInputEvents: 0,
  };
  const allPhases = Object.keys(phases) as BenchmarkPhase[];
  const phaseManifest = {
    applicable: [...options.applicablePhases],
    notApplicable: allPhases.filter(phase => !options.applicablePhases.includes(phase)),
    validation: "PASS" as const,
  };
  const invalidReasons: string[] = [];
  let pending = false;
  let activePhase: BenchmarkPhase | null = null;
  let frameHandle: number | null = null;
  let timeoutHandle: number | null = null;
  let finalized = false;

  const label = (phase: BenchmarkPhase, boundary: "start" | "end" | "measure") =>
    `planloop:g2m:v1:${options.identity.trialId}:${options.identity.condition}:${phase}:${boundary}`;
  const invalidate = (reason: string) => {
    if (!invalidReasons.includes(reason)) invalidReasons.push(reason);
  };
  const clearPending = () => {
    pending = false;
    if (timeoutHandle !== null) clearTimer(timeoutHandle);
    timeoutHandle = null;
    frameHandle = null;
  };

  return {
    recordInput(event) {
      if (!event.isTrusted) {
        input.unexpectedInputEvents += 1;
        invalidate("unexpected_or_untrusted_input_event");
        return;
      }
      input.trustedInputEvents += 1;
      if (pending) {
        input.overlappingInputMeasurements += 1;
        invalidate("overlapping_input_measurement");
        return;
      }
      pending = true;
      const startedAt = now();
      frameHandle = requestFrame(timestamp => {
        if (!pending) return;
        input.samples.push(timestamp - startedAt);
        clearPending();
        options.onInputSample?.(input.samples.length);
      });
      timeoutHandle = setTimer(() => {
        if (!pending) return;
        if (frameHandle !== null) cancelFrame(frameHandle);
        invalidate("input_to_next_frame_timeout");
        clearPending();
      }, timeoutMs);
    },
    startPhase(phase) {
      if (!options.applicablePhases.includes(phase)) {
        invalidate(`unexpected_phase_start:${phase}`);
        return;
      }
      if (activePhase !== null) {
        invalidate(`phase_overlap:${activePhase}:${phase}`);
        return;
      }
      if (phases[phase].start !== null) {
        invalidate(`duplicate_phase_start:${phase}`);
        return;
      }
      phases[phase].start = now();
      activePhase = phase;
      options.mark?.(label(phase, "start"));
    },
    endPhase(phase) {
      if (!options.applicablePhases.includes(phase)) {
        invalidate(`unexpected_phase_end:${phase}`);
        return;
      }
      if (activePhase !== phase || phases[phase].start === null) {
        invalidate(`phase_end_without_matching_start:${phase}`);
        return;
      }
      const endedAt = now();
      if (endedAt <= phases[phase].start) {
        invalidate(`non_monotonic_phase_interval:${phase}`);
        return;
      }
      phases[phase].end = endedAt;
      activePhase = null;
      options.mark?.(label(phase, "end"));
      options.measure?.(label(phase, "measure"), label(phase, "start"), label(phase, "end"));
    },
    markDocumentHidden() {
      invalidate("document_hidden_during_trial");
    },
    finalize() {
      if (finalized) {
        invalidate("duplicate_payload_snapshot");
        return this.snapshot();
      }
      finalized = true;
      if (activePhase !== null) invalidate(`unterminated_phase:${activePhase}`);
      for (const phase of options.applicablePhases) {
        if (phases[phase].start === null || phases[phase].end === null) invalidate(`missing_phase_marker:${phase}`);
      }
      if (pending) invalidate("input_measurement_pending_at_finalize");
      if (input.trustedInputEvents !== 50) invalidate(`trusted_input_event_count:${input.trustedInputEvents}`);
      if (input.samples.length !== 50) invalidate(`input_sample_count:${input.samples.length}`);
      if (input.overlappingInputMeasurements !== 0 && !invalidReasons.includes("overlapping_input_measurement")) invalidate("overlapping_input_measurement");
      if (input.unexpectedInputEvents !== 0 && !invalidReasons.includes("unexpected_or_untrusted_input_event")) invalidate("unexpected_or_untrusted_input_event");
      return this.snapshot();
    },
    snapshot() {
      return {
        identity: options.identity,
        applicablePhases: options.applicablePhases,
        phaseManifest,
        input: { ...input, samples: [...input.samples] },
        phases: Object.fromEntries(Object.entries(phases).map(([phase, interval]) => [phase, { ...interval }])) as BenchmarkSnapshot["phases"],
        valid: invalidReasons.length === 0,
        invalidReasons: [...invalidReasons],
      };
    },
  };
}
