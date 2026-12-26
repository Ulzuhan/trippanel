import { defineConfig } from "vite";
import { createHash } from "node:crypto";
import { copyFileSync, readFileSync } from "node:fs";

// Build the viewer first. The worker can then verify every byte it saves.
// The application, API, private downloads and third-party tiles are never part of this list.
function deviceManifest() {
  copyFileSync("node_modules/pdfjs-dist/LICENSE", "web/device-pdf-LICENSE.txt");
  for (const [source, name] of [
    ["pdf", "device-pdf"],
    ["pdf.worker", "device-pdf-worker"],
  ]) {
    copyFileSync("node_modules/pdfjs-dist/legacy/build/" + source + ".min.mjs", "web/" + name + ".mjs");
  }
  const files = [
    "device.html",
    "device-start.js",
    "device.js",
    "device.css",
    "device-pdf.mjs",
    "device-pdf-worker.mjs",
    "land.json",
    "fonts/sofia-sans-latin.woff2",
    "fonts/sofia-sans-latin-ext.woff2",
    "kc/spacegrotesk-700.woff2",
    "app-icon.png",
    "app.webmanifest",
  ];
  return Object.fromEntries(
    files.map((file) => [
      "/" + file,
      createHash("sha256")
        .update(readFileSync("web/" + file))
        .digest("hex"),
    ]),
  );
}

// Each entry point also runs in isolation (a worker, an OAuth request or
// a downloaded HTML file). Don't share chunks between these documents.
const entries: Record<string, string> = {
  horizon: "src/main.tsx",
  "demo-header": "src/demo-header.tsx",
  "push-worker": "src/push-worker.ts",
  "mcp-consent": "src/Consent.tsx",
  "passenger-guide": "src/PassengerGuide.tsx",
  offline: "src/offline.tsx",
  device: "src/device/index.tsx",
  "device-start": "src/device/start.ts",
};
export default defineConfig(({ mode }) => {
  const name = mode === "production" ? "horizon" : mode;
  return {
    publicDir: false,
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      ...(name === "push-worker" ? { __DEVICE_FILES__: JSON.stringify(deviceManifest()) } : {}),
    },
    build: {
      target: "es2022",
      outDir: "web",
      emptyOutDir: false,
      lib: { entry: entries[name], name: "TripPanel", formats: ["iife"], fileName: () => name + ".js" },
    },
  };
});
