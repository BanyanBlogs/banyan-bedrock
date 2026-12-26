import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isAiModConfigured } from "./ai-mod.js";
import { createBanyanApp } from "./app.js";
import { seedDemoIfEmpty } from "./seed-demo.js";
import { createStore } from "./store/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 8080);
const host = process.env.HOST || "0.0.0.0";
const distDir =
  process.env.DIST_DIR ||
  (fs.existsSync(path.resolve(__dirname, "..", "dist"))
    ? path.resolve(__dirname, "..", "dist")
    : path.resolve(__dirname, "..", "..", "dist"));

async function main() {
  const store = createStore();
  await store.init();
  if (process.env.SEED_DEMO_DATA === "1") {
    await seedDemoIfEmpty(store);
  }

  const handleRequest = createBanyanApp({
    store,
    distDir,
    trustProxy: process.env.TRUST_PROXY === "1" || Boolean(process.env.K_SERVICE),
  });

  const server = http.createServer((req, res) => {
    void handleRequest(req, res);
  });

  server.listen(port, host, () => {
    console.log(
      `Banyan server (${store.driverName}, safety-filter=${isAiModConfigured() ? "active" : "standby"}) listening on http://${host}:${port}`,
    );
  });

  const shutdown = async () => {
    server.close();
    await store.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

main().catch((err) => {
  console.error("Failed to start Banyan server:", err);
  process.exit(1);
});
