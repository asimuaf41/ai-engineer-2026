import "./src/env";

import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@repo/ai", "@repo/ui"],
  // oxc-parser is a native add-on (a .node file). The bundler can't place that in a chunk, so Node loads it directly.
  serverExternalPackages: ["oxc-parser"],
  // An invite link holds a secret token. The dev server would print it, in the address of the page and in the arguments of the
  // accept action, so neither is logged. (Development only: these settings do nothing in production.)
  logging: {
    serverFunctions: false,
    incomingRequests: { ignore: [/\/invite\//, /next=%2Finvite/] },
  },
};

export default nextConfig;
