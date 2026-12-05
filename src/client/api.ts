// 8.1節 HTTP API。参加トークンは sessionStorage（タブ単位）に保存し、URL には載せない。

export interface Session {
  code: string;
  playerId: string;
  token: string;
}

const key = (code: string) => `drawstock:session:${code.toUpperCase()}`;

export function loadSession(code: string): Session | null {
  try {
    const raw = sessionStorage.getItem(key(code));
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

export function saveSession(s: Session) {
  sessionStorage.setItem(key(s.code), JSON.stringify(s));
}

export function clearSession(code: string) {
  sessionStorage.removeItem(key(code));
}

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error ?? "ERROR", data.message ?? errorText(data.error));
  return data as T;
}

function errorText(code?: string): string {
  switch (code) {
    case "NOT_FOUND":
      return "ルームが見つかりません";
    case "RATE_LIMIT":
      return "操作が多すぎます。しばらく待ってください";
    case "INVALID_INPUT":
      return "入力が正しくありません";
    default:
      return "通信に失敗しました";
  }
}

export async function createRoom(nickname: string): Promise<Session> {
  const s = await post<Session>("/api/rooms", { nickname });
  saveSession(s);
  return s;
}

export async function joinRoom(code: string, nickname: string): Promise<Session> {
  const s = await post<Session>(`/api/rooms/${encodeURIComponent(code.toUpperCase())}/join`, { nickname });
  saveSession(s);
  return s;
}

/** 保存済みトークンが有効か確認。無効なら null */
export async function checkSession(code: string): Promise<Session | null> {
  const s = loadSession(code);
  if (!s) return null;
  const res = await fetch(`/api/rooms/${encodeURIComponent(code)}/session`, {
    headers: { authorization: `Bearer ${s.token}` },
  });
  if (res.status === 401 || res.status === 404) {
    clearSession(code);
    return null;
  }
  if (!res.ok) throw new ApiError("ERROR", "通信に失敗しました");
  return s;
}
