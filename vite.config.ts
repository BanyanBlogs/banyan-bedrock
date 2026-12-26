import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { createBanyanApp } from "./server/app";
import { createStore } from "./server/store/index";

function banyanBackendPlugin(): Plugin {
  const store = createStore();
  let initPromise: Promise<void> | null = null;
  let handler: ReturnType<typeof createBanyanApp> | null = null;

  const ensureReady = async () => {
    if (!initPromise) {
      initPromise = store.init().then(() => {
        handler = createBanyanApp({ store });
      });
    }
    await initPromise;
    return handler!;
  };

  return {
    name: "banyan-api-backend",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url || "/";
        if (!url.startsWith("/api/") && !/^\/(u|@|profile)(\/|$)/i.test(url)) {
          next();
          return;
        }
        void ensureReady()
          .then((h) => h(req, res, next))
          .catch((err) => {
            res.statusCode = 500;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
          });
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url || "/";
        if (!url.startsWith("/api/") && !/^\/(u|@|profile)(\/|$)/i.test(url)) {
          next();
          return;
        }
        void ensureReady()
          .then((h) => h(req, res, next))
          .catch((err) => {
            res.statusCode = 500;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
          });
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), banyanBackendPlugin()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ["react", "react-dom", "@tanstack/react-query"],
          icons: ["lucide-react"],
        },
      },
    },
  },
});
