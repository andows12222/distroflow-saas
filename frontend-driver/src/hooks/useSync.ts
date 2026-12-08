import { useEffect, useRef } from "react";
import { processSyncQueue } from "../sync/syncEngine";

export function useSync() {
  const intervalRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    // Initial sync if online
    if (navigator.onLine) {
      processSyncQueue().catch((err) => console.error("Initial queue sync failed:", err));
    }

    // Sync every 2 minutes when online
    intervalRef.current = setInterval(() => {
      if (navigator.onLine) {
        processSyncQueue().catch((err) => console.error("Periodic sync failed:", err));
      }
    }, 2 * 60 * 1000);

    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, []);
}
