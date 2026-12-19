import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { gateRead, openGate } from "../scanner/confirm";
import { createDetector } from "../scanner/detector";

export type StreamStatus = "starting" | "live" | "denied" | "unavailable" | "failed";
export type CameraStatus = StreamStatus | "asleep";

const IDLE_MS = 2 * 60_000;
const STRUGGLE_MS = 5_000;

function statusFor(error: unknown): StreamStatus {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "denied";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "unavailable";
  return "failed";
}

/**
 * The rear camera in `video` while `active`, asked for at `ideal` size. It stops when the page is
 * hidden and starts again when it is shown, and `retry` starts it again after a failure.
 */
export function useCameraStream(
  video: RefObject<HTMLVideoElement | null>,
  active: boolean,
  ideal: { width: number; height: number },
): {
  status: StreamStatus;
  size: { width: number; height: number } | null;
  retry: () => void;
} {
  const [status, setStatus] = useState<StreamStatus>("starting");
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [session, setSession] = useState(0);
  const { width, height } = ideal;

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new session restarts the camera
  useEffect(() => {
    const element = video.current;
    if (!element || !active) return;
    let stream: MediaStream | undefined;
    let stopped = false;
    const stop = () => {
      stopped = true;
      for (const track of stream?.getTracks() ?? []) track.stop();
      element.srcObject = null;
    };
    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setStatus("unavailable");
        return;
      }
      setStatus("starting");
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment", width: { ideal: width }, height: { ideal: height } },
          audio: false,
        });
      } catch (error) {
        if (!stopped) setStatus(statusFor(error));
        return;
      }
      if (stopped) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      element.srcObject = stream;
      const firstFrame = () => {
        if (stopped) return;
        setSize({ width: element.videoWidth, height: element.videoHeight });
        setStatus("live");
      };
      if (typeof element.requestVideoFrameCallback === "function") {
        element.requestVideoFrameCallback(firstFrame);
      } else element.addEventListener("loadeddata", firstFrame, { once: true });
      await element.play().catch(() => undefined);
    };
    const visibility = () => {
      if (document.visibilityState === "hidden") {
        stop();
        setStatus("starting");
      } else setSession((s) => s + 1);
    };
    void start();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      stop();
    };
  }, [video, active, session, width, height]);

  const retry = useCallback(() => setSession((s) => s + 1), []);
  // A stopped stream is starting again by the time anyone looks.
  return { status: active ? status : "starting", size, retry };
}

/**
 * Runs the rear camera for one visit of the add screen and reads barcodes from it. The stream
 * stays on between items, stops when the page is hidden, while it is `paused`, or after two
 * minutes without a read, and never blocks the rest of the UI.
 */
export function useCamera(
  video: RefObject<HTMLVideoElement | null>,
  options: { onRead: (code: string) => void; armed: boolean; paused: boolean },
): { status: CameraStatus; struggling: boolean; wake: () => void } {
  const [asleep, setAsleep] = useState(false);
  const [struggling, setStruggling] = useState(false);
  const [lastRead, setLastRead] = useState(0);
  const onRead = useRef(options.onRead);
  onRead.current = options.onRead;
  const { paused } = options;
  const stream = useCameraStream(video, !paused && !asleep, { width: 1280, height: 720 });
  const live = stream.status === "live";

  useEffect(() => {
    const element = video.current;
    if (!element || !live) return;
    let stopped = false;
    let frame = 0;
    let gate = openGate;
    let idle = 0;
    const detector = createDetector();
    const resetIdle = () => {
      clearTimeout(idle);
      idle = window.setTimeout(() => setAsleep(true), IDLE_MS);
    };
    const scan = async () => {
      if (stopped) return;
      const codes = await detector.detect(element).catch(() => []);
      if (stopped) return;
      const step = gateRead(gate, codes[0]?.rawValue ?? null, performance.now());
      gate = step.gate;
      if (step.accepted !== null) {
        resetIdle();
        setLastRead(Date.now());
        onRead.current(step.accepted);
      }
      frame = requestAnimationFrame(() => void scan());
    };
    resetIdle();
    frame = requestAnimationFrame(() => void scan());
    return () => {
      stopped = true;
      clearTimeout(idle);
      cancelAnimationFrame(frame);
    };
  }, [video, live]);

  const status: CameraStatus = asleep ? "asleep" : stream.status;

  // biome-ignore lint/correctness/useExhaustiveDependencies: each read restarts the struggle timer
  useEffect(() => {
    setStruggling(false);
    if (status !== "live" || !options.armed) return;
    const timer = setTimeout(() => setStruggling(true), STRUGGLE_MS);
    return () => clearTimeout(timer);
  }, [status, options.armed, lastRead]);

  const { retry } = stream;
  const wake = useCallback(() => {
    setAsleep(false);
    retry();
  }, [retry]);
  return { status, struggling, wake };
}
