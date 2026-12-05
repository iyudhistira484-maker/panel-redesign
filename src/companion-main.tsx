import { Dashboard, demo, request } from "./companion-dashboard";
import { AuthFlow } from "./auth-flow";
import { translate } from "./i18n";
import { createRoot } from "react-dom/client";
import { useEffect, useState, type FormEvent } from "react";
import "./companion.css";

const post = (path: string, data?: object) =>
  request(`auth/${path}`, {
    method: "POST",
    headers: {
      "x-relay-request": "1",
      ...(data ? { "content-type": "application/json" } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
  });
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
