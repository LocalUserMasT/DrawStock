import { useEffect, useState } from "react";
import { RULES } from "../../shared/rules";
import { ApiError, checkSession, clearSession, joinRoom, type Session } from "../api";
import { navigate } from "../router";
import { useRoom } from "../useRoom";
import { GameScreen } from "./GameScreen";
import { Lobby } from "./Lobby";

export function RoomPage({ code }: { code: string }) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    checkSession(code)
      .then(setSession)
      .catch(() => setError("サーバーに接続できません"));
  }, [code]);

  if (error) return <Centered>{error}</Centered>;
  if (session === undefined) return <Centered>読み込み中…</Centered>;
  if (session === null) return <JoinForm code={code} onJoined={setSession} />;
  return <ConnectedRoom session={session} />;
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <main className="centered">
      <div className="panel pad">{children}</div>
    </main>
  );
}

function JoinForm({ code, onJoined }: { code: string; onJoined: (s: Session) => void }) {
  const [nickname, setNickname] = useState(() => localStorage.getItem("drawstock:nickname") ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      localStorage.setItem("drawstock:nickname", nickname);
      onJoined(await joinRoom(code, nickname));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "参加できませんでした");
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="centered">
      <form className="panel pad join-form" onSubmit={submit}>
        <h1 className="logo-small">
          DRAW <span>STOCK</span>
        </h1>
        <p>
          ルーム <strong className="code">{code}</strong> に参加します
        </p>
        <label className="field">
          ニックネーム
          <input value={nickname} onChange={(e) => setNickname(e.target.value)} maxLength={RULES.maxNicknameLength} required autoFocus />
        </label>
        <button className="btn primary wide" disabled={busy || !nickname.trim()}>
          参加する
        </button>
        {error && <p className="error-text">{error}</p>}
        <button type="button" className="btn ghost wide" onClick={() => navigate("/")}>
          ホームへ戻る
        </button>
      </form>
    </main>
  );
}

function ConnectedRoom({ session }: { session: Session }) {
  const api = useRoom(session);
  const { state } = api;
  useEffect(() => {
    if (state.conn === "kicked") clearSession(session.code);
  }, [state.conn, session.code]);

  if (state.conn === "kicked") {
    return (
      <Centered>
        <p>ルームから退出しました。</p>
        <button className="btn primary" onClick={() => navigate("/")}>
          ホームへ
        </button>
      </Centered>
    );
  }
  if (!state.room) return <Centered>接続中…</Centered>;
  return (
    <>
      {state.conn === "reconnecting" && <div className="conn-banner">再接続中…</div>}
      {state.room.status === "LOBBY" ? <Lobby api={api} session={session} /> : <GameScreen api={api} session={session} />}
      <Notices api={api} />
    </>
  );
}

function Notices({ api }: { api: ReturnType<typeof useRoom> }) {
  const { notices } = api.state;
  useEffect(() => {
    if (notices.length === 0) return;
    const first = notices[0];
    const t = setTimeout(() => api.dismiss(first.id), first.kind === "error" ? 4500 : first.kind === "listing" ? 5000 : 3000);
    return () => clearTimeout(t);
  }, [notices, api]);
  return (
    <div className="notices" role="status" aria-live="polite">
      {notices.map((n) => (
        <button
          key={n.id}
          className={`notice ${n.kind}`}
          onClick={() => {
            // 新規上場通知はクリックでその銘柄の取引画面へ
            if (n.stockId) api.focus(n.stockId);
            api.dismiss(n.id);
          }}
        >
          {n.kind === "ok" ? "✓ " : n.kind === "error" ? "✕ " : n.kind === "listing" ? "📈 " : "ℹ "}
          {n.text}
        </button>
      ))}
    </div>
  );
}
