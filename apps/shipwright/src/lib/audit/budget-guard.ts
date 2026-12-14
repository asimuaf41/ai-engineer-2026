// The audit's ONE shared budget, counted live (Day 19). Pure: the database write and the "stop now" switch are passed in, so the
// plain Node test runner can drive it with fakes.
//
// The five AI reviews run at the same time. Each model step's cost is written to the database as the step ends (addCost), which answers
// with the TOTAL of the whole audit. When that total passes the budget, this agent is told to stop. So every review sees what the others
// spent, and a crash loses nothing that was already written.
//
// Writes go one after the other (never in parallel), so the totals come back in order. A failed write fails CLOSED: the agent stops,
// because spending without being able to count it would break the budget. What could not be written is added later by the caller
// (`unrecordedUsd`).
export type BudgetGuard = {
  onStepCost(usd: number): void;
  flush(): Promise<void>; // wait for the last write
  readonly recordedUsd: number; // what is safely in the database
  readonly writeFailed: boolean;
};

export function createBudgetGuard(options: { budgetUsd: number; addCost: (usd: number) => Promise<number>; abort: () => void; onWriteError?: (error: unknown) => void }): BudgetGuard {
  let chain: Promise<void> = Promise.resolve();
  let recorded = 0;
  let writeFailed = false;

  return {
    onStepCost(usd) {
      chain = chain.then(async () => {
        // After a failed write nothing more is written: the caller adds the rest in one go.
        if (writeFailed) return;
        try {
          const total = await options.addCost(usd);
          recorded += usd;
          if (total > options.budgetUsd) options.abort();
        } catch (error) {
          writeFailed = true;
          options.onWriteError?.(error);
          options.abort();
        }
      });
    },
    flush: () => chain,
    get recordedUsd() {
      return recorded;
    },
    get writeFailed() {
      return writeFailed;
    },
  };
}

// What the agent spent that the guard did NOT write (a failed write): the caller adds it, so the bill is always complete.
export const unrecordedUsd = (totalUsd: number, guard: Pick<BudgetGuard, "recordedUsd">): number => Math.max(0, Math.round((totalUsd - guard.recordedUsd) * 1_000_000) / 1_000_000);
