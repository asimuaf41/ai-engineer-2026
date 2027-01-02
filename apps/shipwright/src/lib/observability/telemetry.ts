// The telemetry options of every AI SDK call. Every generateText / streamText passes one (telemetry.test.ts checks it): once
// tracing is registered, the AI SDK records inputs and outputs unless told not to.
// audit and fix read a customer's code: nothing of it is recorded. Only the eval (our own golden repos) records it. Pure.
export type TelemetryKind = "audit" | "fix" | "chat";

export function aiTelemetry({ functionId, kind, isEval = false }: { functionId: string; kind: TelemetryKind; isEval?: boolean }) {
  const record = kind === "chat" || isEval;
  return { functionId, recordInputs: record, recordOutputs: record };
}
