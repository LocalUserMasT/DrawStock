// Cloudflare Worker：ルーム作成・参加・WebSocket 接続のルーティング（8.1節）。
// 静的アセット（React アプリ）は Workers Static Assets が配信し、/api/* だけがここに来る。
import { RoomDO, TOKEN_PROTOCOL_PREFIX, WS_SUBPROTOCOL, type Env } from "./room";

export { RoomDO };

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 紛らわしい I/O/0/1 を除く
const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
const MAX_BODY_BYTES = 2048;

// ルーム作成頻度の制限（isolate 単位のベストエフォート）
const createLog = new Map<string, number[]>();
const CREATE_LIMIT = 10;
const CREATE_WINDOW_MS = 60_000;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const parts = url.pathname.split("/").filter(Boolean); // ["api","rooms",code?,action?]
    if (parts[0] !== "api" || parts[1] !== "rooms") return json({ error: "NOT_FOUND" }, 404);

    if (req.method !== "GET" && !sameOrigin(req, url)) return json({ error: "FORBIDDEN" }, 403);

    // POST /api/rooms：ルーム作成、ホスト用参加トークン発行
    if (parts.length === 2 && req.method === "POST") {
      if (!allowCreate(req.headers.get("cf-connecting-ip") ?? "local")) {
        return json({ error: "RATE_LIMIT", message: "ルーム作成が多すぎます。しばらく待ってください" }, 429);
      }
      const body = await readJson<{ nickname?: unknown }>(req);
      if (!body) return json({ error: "INVALID_INPUT" }, 400);
      const token = newToken();
      const tokenHash = await sha256(token);
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = newCode();
        const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        const res = await stub.fetch("https://room/init", {
          method: "POST",
          body: JSON.stringify({ code, nickname: body.nickname, tokenHash }),
        });
        if (res.status === 409) continue; // コード衝突
        const data = (await res.json()) as { playerId?: string; error?: string; message?: string };
        if (!res.ok) return json(data, res.status);
        return json({ code, playerId: data.playerId, token });
      }
      return json({ error: "UNAVAILABLE" }, 503);
    }

    const code = (parts[2] ?? "").toUpperCase();
    if (!CODE_RE.test(code)) return json({ error: "NOT_FOUND", message: "ルームコードが不正です" }, 404);
    const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
    const action = parts[3];

    // POST /api/rooms/{code}/join：ニックネームで参加、参加トークン発行
    if (action === "join" && req.method === "POST") {
      const body = await readJson<{ nickname?: unknown }>(req);
      if (!body) return json({ error: "INVALID_INPUT" }, 400);
      const token = newToken();
      const tokenHash = await sha256(token);
      const res = await stub.fetch("https://room/join", {
        method: "POST",
        body: JSON.stringify({ nickname: body.nickname, tokenHash }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) return json(data, res.status);
      return json({ code, playerId: data.playerId, token });
    }

    // GET /api/rooms/{code}/session：保存済みトークンが有効か確認（再読込時）
    if (action === "session" && req.method === "GET") {
      const token = bearer(req);
      if (!token) return json({ error: "UNAUTHORIZED" }, 401);
      return stub.fetch("https://room/session", { headers: { "x-token-hash": await sha256(token) } });
    }

    // GET /api/rooms/{code}/ws：認証済み WebSocket へアップグレード
    // トークンは URL に載せず Sec-WebSocket-Protocol で受け取る
    if (action === "ws" && req.method === "GET") {
      if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") return json({ error: "UPGRADE_REQUIRED" }, 426);
      if (!sameOrigin(req, url)) return json({ error: "FORBIDDEN" }, 403);
      const protocols = (req.headers.get("sec-websocket-protocol") ?? "").split(",").map((s) => s.trim());
      const token = protocols.find((p) => p.startsWith(TOKEN_PROTOCOL_PREFIX))?.slice(TOKEN_PROTOCOL_PREFIX.length);
      if (!protocols.includes(WS_SUBPROTOCOL) || !token) return json({ error: "UNAUTHORIZED" }, 401);
      const headers = new Headers(req.headers);
      headers.set("x-token-hash", await sha256(token));
      return stub.fetch(new Request("https://room/ws", { headers }));
    }

    return json({ error: "NOT_FOUND" }, 404);
  },
} satisfies ExportedHandler<Env>;

function sameOrigin(req: Request, url: URL): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true; // 非ブラウザクライアント（Cookie 等を使わないためトークン必須で十分）
  try {
    return new URL(origin).host === url.host;
  } catch {
    return false;
  }
}

function allowCreate(ip: string): boolean {
  const now = Date.now();
  const log = (createLog.get(ip) ?? []).filter((t) => now - t < CREATE_WINDOW_MS);
  if (log.length >= CREATE_LIMIT) return false;
  log.push(now);
  createLog.set(ip, log);
  if (createLog.size > 5000) createLog.clear();
  return true;
}

async function readJson<T>(req: Request): Promise<T | null> {
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" ? (v as T) : null;
  } catch {
    return null;
  }
}

function bearer(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  return h.startsWith("Bearer ") ? h.slice(7) : null;
}

function newCode(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

/** 推測困難な参加トークン（256 bit、base64url） */
function newToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
