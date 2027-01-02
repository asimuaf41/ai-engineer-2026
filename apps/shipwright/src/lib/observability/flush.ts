// "Send the waiting traces now", for code that must not load the tracing packages. langfuse.ts plugs in the real one; without
// tracing this does nothing. On a serverless host the function freezes after the response, so spans have to leave before that.
const holder = globalThis as { [key: symbol]: (() => Promise<void>) | undefined };
const KEY = Symbol.for("shipwright.traces.flush");

export function setTraceFlusher(flusher: () => Promise<void>): void {
  holder[KEY] = flusher;
}

export async function flushTraces(): Promise<void> {
  try {
    await holder[KEY]?.();
  } catch (error) {
    console.warn(`[tracing] flush failed: ${error instanceof Error ? error.name : "unknown"}`);
  }
}

// The same plug for a trace's name. Without it a trace is called after its model ("invoke_agent claude-…").
type Namer = <T>(name: string, run: () => T) => T;
const NAMER = Symbol.for("shipwright.traces.name");
const namers = globalThis as { [key: symbol]: Namer | undefined };

export function setTraceNamer(namer: Namer): void {
  namers[NAMER] = namer;
}

export function withTraceName<T>(name: string, run: () => T): T {
  const namer = namers[NAMER];
  return namer ? namer(name, run) : run();
}
