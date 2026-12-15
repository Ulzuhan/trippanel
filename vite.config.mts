import { defineConfig } from "vite";

// Each entry point also runs in isolation (a worker, an OAuth request or
// a downloaded HTML file). Don't share chunks between these documents.
const entries: Record<string, string> = {
  horizon: "src/main.tsx",
  "demo-header": "src/demo-header.tsx",
  "push-worker": "src/push-worker.ts",
  "mcp-consent": "src/Consent.tsx",
  "passenger-guide": "src/PassengerGuide.tsx",
  offline: "src/offline.tsx",
};
export default defineConfig(({ mode }) => {
  const name = mode === "production" ? "horizon" : mode;
  return {
    publicDir: false,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      target: "es2022",
      outDir: "web",
      emptyOutDir: false,
      lib: { entry: entries[name], name: "TripPanel", formats: ["iife"], fileName: () => name + ".js" },
    },
  };
});
