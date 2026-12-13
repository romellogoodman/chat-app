import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  // This folder is the project root (a stray lockfile in the home folder would otherwise win).
  outputFileTracingRoot: process.cwd(),
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    root: process.cwd(),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
