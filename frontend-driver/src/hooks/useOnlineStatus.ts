import { useState, useEffect } from "react";
import { processSyncQueue } from "../sync/syncEngine";

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(navigator.onLine);

  useEffect(() => {
    const goOnline = async () => {
      setIsOnline(true);
      // Auto-sync when back online
      try {
        await processSyncQueue();
      } catch (err) {
        console.error("Queue sync on reconnect failed:", err);
      }
    };

    const goOffline = () => setIsOnline(false);

    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);

    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);

  return isOnline;
}
