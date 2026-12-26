import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./theme.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

// Hydrate initial SSR data embedded in HTML so first paint has zero loading flash & zero duplicate RPC calls
type InitialDataPayload = {
  queries?: Array<{ queryKey: unknown[]; data: unknown }>;
};
const initialData = (window as unknown as { __INITIAL_DATA__?: InitialDataPayload }).__INITIAL_DATA__;
if (initialData && Array.isArray(initialData.queries)) {
  for (const entry of initialData.queries) {
    if (Array.isArray(entry.queryKey) && entry.data !== undefined) {
      queryClient.setQueryData(entry.queryKey, entry.data);
    }
  }
}

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("missing #root element");

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
