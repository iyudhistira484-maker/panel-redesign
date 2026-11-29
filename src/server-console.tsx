import { consoleSnapshotLimit, isConsoleMarker } from "./console-markers";
import { useCallback, useEffect, useState } from "react";
import type { Locale } from "./i18n";
import { Button } from "./ui";

type Snapshot = { lines: string[]; truncated: boolean };
export function ServerConsole({
  id,
  locale,
  autoLoad = false,
}: {
  id: string;
  locale: Locale;
  autoLoad?: boolean;
}) {
  const en = locale === "en";
  const [result, setResult] = useState<Snapshot | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const [live, setLive] = useState(false);
  const [connected, setConnected] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  useEffect(() => {
    if (!live) return;
    const source = new EventSource(
      `/api/v1/servers/${encodeURIComponent(id)}/console/live`,
    );
    source.addEventListener("ready", () => setConnected(true));
    source.addEventListener("line", (event) => {
      const line = JSON.parse(event.data);
      if (isConsoleMarker(line))
        setLines((current) => [
          ...current.slice(1 - consoleSnapshotLimit),
          line,
        ]);
    });
    source.onerror = () => {
      setConnected(false);
      if (source.readyState === EventSource.CLOSED) setLive(false);
    };
    return () => source.close();
  }, [id, live]);
  const load = useCallback(
    async (signal?: AbortSignal) => {
      setResult(null);
      setStatus("loading");
      try {
        const response = await fetch(
          `/api/v1/servers/${encodeURIComponent(id)}/console`,
          {
            cache: "no-store",
            credentials: "same-origin",
            signal: signal
              ? AbortSignal.any([signal, AbortSignal.timeout(10000)])
              : AbortSignal.timeout(10000),
          },
        );
        if (!response.ok) throw new Error("Console unavailable");
        const data = (await response.json()) as Snapshot;
        if (
          !Array.isArray(data?.lines) ||
          data.lines.length > consoleSnapshotLimit ||
          !data.lines.every(isConsoleMarker) ||
          typeof data.truncated !== "boolean"
        )
          throw new Error("Invalid fixture snapshot");
        if (signal?.aborted) return;
        setResult(data);
        setStatus("idle");
      } catch {
        if (!signal?.aborted) setStatus("error");
      }
    },
    [id],
  );
  useEffect(() => {
    if (!autoLoad) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [autoLoad, load]);
  return (
    <div aria-busy={status === "loading"}>
      <Button disabled={status === "loading"} onClick={() => void load()}>
        {en ? "Read staging console" : "Baca konsol staging"}
      </Button>
      <Button
        onClick={() => {
          setConnected(false);
          setLines([]);
          setLive(!live);
        }}
      >
        {live
          ? en
            ? "Stop live logs"
            : "Hentikan log langsung"
          : en
            ? "Follow live logs"
            : "Ikuti log langsung"}
      </Button>
      {live && (
        <section aria-label={en ? "Live logs" : "Log langsung"}>
          <output>
            {connected
              ? en
                ? "Connected"
                : "Terhubung"
              : en
                ? "Connecting"
                : "Menyambung"}
          </output>
          <pre>{lines.join("\n")}</pre>
        </section>
      )}
      {status === "error" && (
        <p role="alert">
          {en
            ? "Console snapshot unavailable or restricted to the owner."
            : "Cuplikan konsol tidak tersedia atau hanya dapat dibaca oleh pemilik."}
        </p>
      )}
      {result &&
        (result.lines.length ? (
          <section
            aria-label={en ? "Wings console snapshot" : "Cuplikan konsol Wings"}
          >
            <pre>{result.lines.join("\n")}</pre>
          </section>
        ) : (
          <output>
            {en
              ? "No approved console marker found."
              : "Tidak ada penanda konsol yang diizinkan."}
          </output>
        ))}
      {result?.truncated && (
        <p>{en ? "Snapshot truncated." : "Cuplikan dipotong."}</p>
      )}
    </div>
  );
}
