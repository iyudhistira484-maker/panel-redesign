import { AuthFlow } from "./auth-flow";
import { translate } from "./i18n";
import { createRoot } from "react-dom/client";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import "./companion.css";

type Server = {
  id: string;
  name: string;
  description: string;
  state: string;
  panelUrl: string;
  owner: boolean;
  canQuickStart?: boolean;
};
const demo = new URLSearchParams(location.search).get("demo") === "1";
const demoServers: Server[] = [
  {
    id: "survival",
    name: "Survival SMP",
    description: "Dunia utama komunitas Minecraft.",
    state: "unknown",
    panelUrl: "",
    owner: false,
  },
  {
    id: "lobby",
    name: "Lobby Nusantara",
    description: "Lobi dan akses awal pemain.",
    state: "installing",
    panelUrl: "",
    owner: false,
  },
  {
    id: "arsip",
    name: "Arsip Musim 01",
    description: "Dunia arsip untuk musim sebelumnya.",
    state: "suspended",
    panelUrl: "",
    owner: false,
  },
];
const demoChecks = [
  { protocol: "http", status: "healthy", checkedAt: "2026-11-24T10:08:00Z" },
  { protocol: "tcp", status: "healthy", checkedAt: "2026-11-24T10:07:00Z" },
  {
    protocol: "http",
    status: "unreachable",
    checkedAt: "2026-11-24T10:04:00Z",
  },
];
async function demoRequest(path: string, method = "GET") {
  if (method !== "GET") return new Response(null, { status: 405 });
  if (path === "companion/servers")
    return Response.json({ items: demoServers });
  const server = demoServers.find(
    (item) =>
      path.startsWith(`companion/servers/${item.id}`) &&
      path.split("/")[2] === item.id,
  );
  if (!server) return new Response(null, { status: 404 });
  if (path.endsWith("/health"))
    return Response.json({ items: server.id === "survival" ? demoChecks : [] });
  if (path.endsWith("/incidents"))
    return Response.json({
      muted: false,
      notifications: server.id === "survival" ? [demoChecks[2]] : [],
      notes:
        server.id === "survival"
          ? [
              {
                id: 1,
                note: "Contoh: koneksi pulih setelah pemeriksaan jaringan.",
                at: "2026-11-24T10:09:00Z",
              },
            ]
          : [],
    });
  return Response.json(server);
}
const request = (path: string, init?: RequestInit) =>
  demo
    ? demoRequest(path, init?.method)
    : fetch(`/api/v1/${path}`, {
        ...init,
        signal: init?.signal ?? AbortSignal.timeout(8000),
        cache: "no-store",
      });
const post = (path: string, data?: object) =>
  request(`auth/${path}`, {
    method: "POST",
    headers: {
      "x-relay-request": "1",
      ...(data ? { "content-type": "application/json" } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
  });
const states: Record<string, string> = {
  unknown: "Belum dipantau",
  installing: "Instalasi",
  suspended: "Ditangguhkan",
};
function Companion() {
  const [phase, setPhase] = useState("checking"),
    [secret, setSecret] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    void request("account")
      .then((reply) => setPhase(reply.ok ? "signed" : "login"))
      .catch(() => setPhase("login"));
  }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const reply =
        phase === "challenge"
          ? await post("challenge", { code: secret.trim() })
          : await post("login", { email: data.get("email"), password: secret });
      if (!reply.ok) throw new Error();
      setPhase((await reply.json()).twoFactorRequired ? "challenge" : "signed");
    } catch {
      setError("Tidak bisa masuk. Periksa data atau coba lagi.");
    } finally {
      setSecret("");
      setBusy(false);
    }
  }
  async function logout() {
    setBusy(true);
    setError("");
    try {
      if (!(await post("logout")).ok) throw new Error();
      setPhase("login");
    } catch {
      setError("Sesi belum bisa ditutup.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main>
      <header>
        <strong>Relay</strong>
        <span>Pendamping Pterodactyl</span>
        {phase === "signed" && (
          <button type="button" onClick={() => void logout()} disabled={busy}>
            Keluar
          </button>
        )}
      </header>
      {error && <p role="alert">{error}</p>}
      {phase === "checking" ? (
        <output>Memeriksa sesi…</output>
      ) : phase === "signed" ? (
        <Dashboard expired={() => setPhase("login")} />
      ) : (
        <div className="companion-auth">
          <div className="companion-auth-copy">
            <div className="companion-kicker">RELAY / AKSES WORKSPACE</div>
            <form onSubmit={submit}>
              <h1>
                {phase === "challenge" ? "Verifikasi dua langkah" : "Masuk"}
              </h1>
              <p>
                Masuk untuk melihat server, kesehatan layanan, dan riwayat
                insiden.
              </p>
              {phase !== "challenge" && (
                <label>
                  Email
                  <input
                    name="email"
                    type="email"
                    autoComplete="username"
                    required
                  />
                </label>
              )}
              <label>
                {phase === "challenge" ? "Kode verifikasi" : "Kata sandi"}
                <input
                  type={phase === "challenge" ? "text" : "password"}
                  autoComplete={
                    phase === "challenge" ? "one-time-code" : "current-password"
                  }
                  value={secret}
                  onChange={(event) => setSecret(event.target.value)}
                  required
                />
              </label>
              <button type="submit" disabled={busy}>
                {phase === "challenge" ? "Verifikasi" : "Masuk"}
              </button>
            </form>
            <a className="demo-link" href="?demo=1#/">
              Lihat demo dengan data contoh →
            </a>
          </div>
          <aside className="companion-auth-art">
            <AuthFlow t={(key) => translate("id", key)} />
          </aside>
        </div>
      )}
    </main>
  );
}
function Dashboard({ expired }: { expired: () => void }) {
  const [route, setRoute] = useState(location.hash),
    [search, setSearch] = useState(""),
    [filter, setFilter] = useState(""),
    [attempt, reload] = useState(0);
  const [result, setResult] = useState<{
    route: string;
    attempt: number;
    items: Server[];
    error?: string;
  }>();
  const detail = route.startsWith("#/server/"),
    id = route.slice(9);
  useEffect(() => {
    const update = () => setRoute(location.hash);
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const reply = await request(
          `companion/servers${detail ? `/${encodeURIComponent(id)}` : ""}`,
          {
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(8000),
            ]),
          },
        );
        if (controller.signal.aborted) return;
        if (reply.status === 401) {
          expired();
          return;
        }
        if (!reply.ok) {
          setResult({
            route,
            attempt,
            items: [],
            error:
              reply.status === 404
                ? "Server tidak ditemukan atau tidak diizinkan."
                : reply.status === 403
                  ? "Akun Pterodactyl belum terhubung atau akses ditolak."
                  : "Pterodactyl tidak dapat dihubungi.",
          });
          return;
        }
        const data = await reply.json();
        if (!controller.signal.aborted)
          setResult({ route, attempt, items: detail ? [data] : data.items });
      } catch {
        if (!controller.signal.aborted)
          setResult({
            route,
            attempt,
            items: [],
            error: "Pterodactyl tidak dapat dihubungi.",
          });
      }
    })();
    return () => controller.abort();
  }, [route, detail, id, attempt, expired]);
  const view =
    result?.route === route && result.attempt === attempt ? result : undefined;
  const visible =
    view?.items.filter(
      (item) =>
        detail ||
        ((!filter || item.state === filter) &&
          item.name.toLowerCase().includes(search.trim().toLowerCase())),
    ) ?? [];
  return (
    <section>
      <div className="heading">
        <div>
          {detail && <a href="#/">← Semua server</a>}
          <h1>{detail ? "Detail server" : "Server Anda"}</h1>
          <p>Inventaris baca-saja dari Pterodactyl.</p>
        </div>
        <button type="button" onClick={() => reload(attempt + 1)}>
          Perbarui
        </button>
      </div>
      {!detail && (
        <div className="filters">
          <label>
            Cari server
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <label>
            Status
            <select
              aria-label="Status"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            >
              <option value="">Semua status</option>
              {Object.entries(states).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {!view ? (
        <output>Memuat server…</output>
      ) : view.error ? (
        <p role="alert">{view.error}</p>
      ) : visible.length === 0 ? (
        <output>Tidak ada server yang cocok.</output>
      ) : (
        <ul aria-label="Daftar server">
          {visible.map((item) => (
            <li key={item.id}>
              <div>
                <h2>
                  {detail ? (
                    item.name
                  ) : (
                    <a href={`#/server/${item.id}`}>{item.name}</a>
                  )}
                </h2>
                {detail && <p>{item.description || "Tidak ada deskripsi."}</p>}
              </div>
              <span>{states[item.state]}</span>
              {detail && item.panelUrl && (
                <a href={item.panelUrl} target="_blank" rel="noreferrer">
                  Buka di Pterodactyl
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
      {detail && visible.length === 1 && (
        <>
          <HealthHistory id={id} attempt={attempt} />
          <Incidents key={id} id={id} owner={visible[0].owner} />
          {visible[0].canQuickStart && (
            <QuickStart key={`start-${id}`} id={id} />
          )}
        </>
      )}
    </section>
  );
}
type Check = { protocol: string; status: string; checkedAt: string };
function HealthHistory({ id, attempt }: { id: string; attempt: number }) {
  const [result, setResult] = useState<{
    id: string;
    attempt: number;
    items?: Check[];
  }>();
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const reply = await request(
          `companion/servers/${encodeURIComponent(id)}/health`,
          {
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(8000),
            ]),
          },
        );
        if (!reply.ok) throw new Error();
        const data = await reply.json();
        if (!controller.signal.aborted)
          setResult({ id, attempt, items: data.items });
      } catch {
        if (!controller.signal.aborted) setResult({ id, attempt });
      }
    })();
    return () => controller.abort();
  }, [id, attempt]);
  const view =
    result?.id === id && result.attempt === attempt ? result : undefined;
  const labels: Record<string, string> = {
    healthy: "Sehat",
    unreachable: "Tidak terjangkau",
    probe_error: "Probe bermasalah",
  };
  return (
    <section aria-label="Timeline Kesehatan">
      <h2>Timeline Kesehatan</h2>
      <p>Hasil probe layanan, bukan status Wings.</p>
      {!view ? (
        <output>Memuat riwayat…</output>
      ) : !view.items ? (
        <output>Riwayat tidak tersedia.</output>
      ) : view.items.length === 0 ? (
        <output>Belum ada riwayat probe.</output>
      ) : (
        <ol>
          {view.items.map((item, index) => (
            <li key={`${item.checkedAt}-${item.protocol}-${index}`}>
              <strong>
                {item.protocol.toUpperCase()} · {labels[item.status]}
              </strong>
              <time dateTime={item.checkedAt}>{item.checkedAt}</time>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
function Incidents({ id, owner }: { id: string; owner: boolean }) {
  const base = `companion/servers/${encodeURIComponent(id)}`;
  const [data, setData] = useState<{
    notes: { id: number; note: string; at: string }[];
    muted: boolean;
    notifications: Check[];
  }>();
  const [warning, setWarning] = useState(false),
    [busy, setBusy] = useState(false),
    [note, setNote] = useState("");
  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const response = await request(`${base}/incidents`, {
          signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(8000)])
            : undefined,
        });
        if (!response.ok) throw new Error();
        const records = await response.json();
        if (!signal?.aborted) {
          setData(records);
          setWarning(false);
        }
      } catch {
        if (!signal?.aborted) {
          setData(undefined);
          setWarning(true);
        }
      }
    },
    [base],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  async function save(action: string, body: object) {
    setBusy(true);
    setWarning(false);
    try {
      const response = await request(`${base}/${action}`, {
        method: "POST",
        headers: { "x-relay-request": "1", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error();
      if (action === "incident-note") setNote("");
      await load();
    } catch {
      setWarning(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Pusat Insiden">
      <h2>Pusat Insiden</h2>
      {warning && (
        <p role="alert">
          Data belum terkonfirmasi. Periksa sebelum mengulang tindakan.
        </p>
      )}
      {data && (
        <>
          {!demo && (
            <a href={`/api/v1/${base}/incident-export`} download>
              Ekspor ringkasan
            </a>
          )}{" "}
          {!demo && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void save("incident-mute", { muted: !data.muted })}
            >
              {data.muted ? "Aktifkan notifikasi" : "Senyapkan notifikasi"}
            </button>
          )}
          <h3>Notifikasi dalam aplikasi</h3>
          <output>
            {data.muted
              ? "Notifikasi disenyapkan."
              : `${data.notifications.length} catatan gangguan.`}
          </output>
          <h3>Catatan penanganan</h3>
          <ul>
            {data.notes.map((item) => (
              <li key={item.id}>
                <span>{item.note}</span>
                <time dateTime={item.at}>{item.at}</time>
              </li>
            ))}
          </ul>
          {owner && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (!busy && note.trim()) void save("incident-note", { note });
              }}
            >
              <label>
                Catatan insiden
                <textarea
                  value={note}
                  maxLength={500}
                  onChange={(event) => setNote(event.target.value)}
                  required
                />
              </label>
              <button type="submit" disabled={busy}>
                Simpan catatan
              </button>
            </form>
          )}
        </>
      )}
    </section>
  );
}
function QuickStart({ id }: { id: string }) {
  const [confirm, setConfirm] = useState(false),
    [operation, setOperation] = useState<{
      requestId: string;
      status: string;
    }>(),
    [busy, setBusy] = useState(false);
  const base = `companion/servers/${encodeURIComponent(id)}/quick-start`;
  const [lookup, setLookup] = useState("loading");
  const [retry, setRetry] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry explicitly restarts the lookup
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await request(base, {
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(8000),
          ]),
        });
        if (!response.ok) throw new Error();
        const { operation } = await response.json();
        if (!controller.signal.aborted) {
          setOperation(operation ?? undefined);
          setLookup("ready");
        }
      } catch {
        if (!controller.signal.aborted) setLookup("failed");
      }
    })();
    return () => controller.abort();
  }, [base, retry]);
  async function run(check: boolean) {
    const requestId = operation?.requestId ?? crypto.randomUUID();
    setBusy(true);
    setConfirm(false);
    setOperation({ requestId, status: "pending" });
    try {
      const response = check
        ? await request(`${base}/${requestId}`)
        : await request(base, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-relay-request": "1",
            },
            body: JSON.stringify({ requestId, confirm: true }),
          });
      if (response.ok) {
        const result = await response.json();
        setOperation({ requestId, status: result.status });
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Aksi cepat">
      <h2>Aksi cepat</h2>
      {lookup === "loading" && <p>Memeriksa permintaan mulai sebelumnya…</p>}
      {lookup === "failed" && (
        <button
          type="button"
          onClick={() => {
            setLookup("loading");
            setRetry(retry + 1);
          }}
        >
          Coba muat ulang status aksi
        </button>
      )}
      {lookup === "ready" && !operation && (
        <button type="button" disabled={busy} onClick={() => setConfirm(true)}>
          Mulai server
        </button>
      )}
      {confirm && (
        <button type="button" onClick={() => void run(false).catch(() => {})}>
          Konfirmasi mulai
        </button>
      )}
      {operation && (
        <output>
          {operation.status === "verified"
            ? "Server teramati berjalan."
            : operation.status === "rejected"
              ? "Permintaan mulai ditolak."
              : "Mulai belum terkonfirmasi."}
        </output>
      )}
      {operation?.status === "pending" && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(true).catch(() => {})}
        >
          Periksa hasil mulai
        </button>
      )}
    </section>
  );
}
const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    demo ? (
      <main>
        <header>
          <strong>Relay</strong>
          <span className="demo-badge">DEMO · DATA CONTOH</span>
          <a href="./">Kembali ke login</a>
        </header>
        <p>
          Pratinjau baca-saja. Tidak terhubung ke Pterodactyl dan tidak mengirim
          tindakan ke server.
        </p>
        <Dashboard expired={demoExpired} />
      </main>
    ) : (
      <Companion />
    ),
  );
function demoExpired() {}
