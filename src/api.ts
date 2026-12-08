import { useCallback, useEffect, useRef, useState } from "react";

export async function request<T = unknown>(url: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error ?? `The server returned ${response.status}.`);
  return data as T;
}

/** Fetches a URL, and keeps refetching each second while `pollWhile` holds for the latest data. */
export function useResource<T>(url: string | null, pollWhile?: (data: T) => boolean) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef(pollWhile);
  pollRef.current = pollWhile;
  const generation = useRef(0);

  const reload = useCallback(async () => {
    if (!url) return;
    const mine = ++generation.current;
    try {
      const next = await request<T>(url);
      if (mine === generation.current) {
        setData(next);
        setError(null);
      }
    } catch (e) {
      if (mine === generation.current) setError((e as Error).message);
    }
  }, [url]);

  useEffect(() => {
    setData(null);
    void reload();
  }, [reload]);

  const polling = data !== null && !!pollRef.current?.(data);
  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(() => void reload(), 1000);
    return () => clearInterval(timer);
  }, [polling, reload]);

  return { data, error, reload, setData };
}

/** Wraps an async action with busy and error state, so failures show beside the control that caused them. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await action();
    } catch (e) {
      setError((e as Error).message);
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run };
}

export function useHashRoute(): [string[], (path: string) => void] {
  const parse = () => window.location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const [parts, setParts] = useState(parse);
  useEffect(() => {
    const onChange = () => setParts(parse());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return [parts, (path) => (window.location.hash = path)];
}

const MAX_BYTES = 3.5 * 1024 * 1024;
const MAX_EDGE = 2400;

/** The API limits image size, so large references are downsized before they reach the server. */
export async function prepareImage(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const edge = Math.max(bitmap.width, bitmap.height);
  if (file.size <= MAX_BYTES && edge <= MAX_EDGE) return file;
  const scale = Math.min(1, MAX_EDGE / edge);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.9, 0.8, 0.65, 0.5]) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob && blob.size <= MAX_BYTES) return blob;
  }
  throw new Error("That image is too large to attach.");
}
