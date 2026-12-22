import { useEffect, useState } from "react";
import { useOnline } from "../ui/useOnline";

// A notification during a read needs one trailing snapshot, regardless of burst size.
export function reconcile(read: () => Promise<unknown>) {
  let reading = false;
  let dirty = false;
  return async () => {
    dirty = true;
    if (reading) return;
    reading = true;
    try {
      while (dirty) {
        dirty = false;
        await read();
      }
    } finally {
      reading = false;
    }
  };
}

export function useStockStream(id: string, live: boolean, refresh: () => Promise<unknown>) {
  const [connected, setConnected] = useState(false);
  const online = useOnline();
  useEffect(() => {
    if (!live || !online || typeof EventSource === "undefined") return;
    let source: EventSource | undefined;
    let retry: number | undefined;
    const close = () => {
      clearTimeout(retry);
      source?.close();
      source = undefined;
      setConnected(false);
    };
    const update = reconcile(refresh);
    const connect = () => {
      close();
      if (document.hidden) return;
      const stream = new EventSource(`/api/households/${id}/events/stream`);
      source = stream;
      stream.onmessage = () => {
        if (stream !== source) return;
        // The first message arrives only after LISTEN, including on reconnect.
        setConnected(true);
        void update();
      };
      stream.onerror = () => {
        if (stream !== source) return;
        close();
        retry = window.setTimeout(connect, 5000);
      };
    };
    connect();
    document.addEventListener("visibilitychange", connect);
    window.addEventListener("pageshow", connect);
    window.addEventListener("pagehide", close);
    return () => {
      close();
      document.removeEventListener("visibilitychange", connect);
      window.removeEventListener("pageshow", connect);
      window.removeEventListener("pagehide", close);
    };
  }, [id, live, online, refresh]);
  return connected;
}
