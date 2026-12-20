// Tests live in test/, mirroring what they cover (test/lib/… for src/lib, test/desktop/… for
// desktop/lib). Node by default; a file that needs the DOM says so with a
// `// @vitest-environment …` comment at its top.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
});
