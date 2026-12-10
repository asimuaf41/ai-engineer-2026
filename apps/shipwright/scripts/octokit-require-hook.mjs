// Only for scripts/eval-fix.ts (loaded with --import). The GitHub libraries (@octokit/*) ship ONLY an "import" entry, but tsx runs this
// app's .ts files as CommonJS, so require("@octokit/...") finds no entry and the run stops. This adds the "import" condition for
// @octokit/* and nothing else (adding it everywhere breaks tslib). No effect on the Next.js app: it is not imported by it.
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "octokit" || specifier.startsWith("@octokit/")) {
      return nextResolve(specifier, { ...context, conditions: [...context.conditions, "import"] });
    }
    return nextResolve(specifier, context);
  },
});
