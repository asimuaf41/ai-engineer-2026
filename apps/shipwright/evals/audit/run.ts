// pnpm eval:audit (the runner itself is runner.ts).
// The app's settings are checked while the modules load, so a missing one throws before the runner can catch it. Exit 1 means
// "the gate failed"; this is "could not run", which is 2.
import("./runner").catch((error: unknown) => {
  console.error(`\nThe eval could not start: ${error instanceof Error ? error.name : "unknown error"}. Check the settings in the app's env file.`);
  process.exit(2);
});
