// Durable Object：1 ルームにつき 1 インスタンス（6章）。
// WebSocket 接続・認証、ゲーム進行、描画配信、市場、判定・精算を担い、状態を SQLite に保存する。
import { DurableObject } from "cloudflare:workers";
import type { ClientMessage, DrawEventView, ServerPayload } from "../shared/protocol";
import { PROTOCOL_VERSION, RULES } from "../shared/rules";
import { Game, type GameState, type Outgoing } from "./game";

export interface Env {
  ROOMS: DurableObjectNamespace<RoomDO>;
}

interface Attachment {
  playerId: string;
}

const MAX_MESSAGE_BYTES = 16 * 1024;
const MAX_MESSAGES_PER_SECOND = 80;
export const WS_SUBPROTOCOL = "drawstock.v1";
export const TOKEN_PROTOCOL_PREFIX = "tk.";

export class RoomDO extends DurableObject<Env> {
  private game: Game | null = null;
  private sql: SqlStorage;
  private persistedDraws = 0;
  private persistedRoundId: string | null = null;
  private rate = new Map<string, { start: number; count: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`CREATE TABLE IF NOT EXISTS game_state (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)`);
      this.sql.exec(
        `CREATE TABLE IF NOT EXISTS draw_event (
           round_id TEXT NOT NULL, draw_seq INTEGER NOT NULL, payload TEXT NOT NULL, ts INTEGER NOT NULL,
           PRIMARY KEY (round_id, draw_seq))`,
      );
      this.load();
    });
  }

  private deps() {
    return {
      random: () => {
        const a = new Uint32Array(1);
        crypto.getRandomValues(a);
        return a[0] / 2 ** 32;
      },
      newId: () => crypto.randomUUID().replace(/-/g, "").slice(0, 16),
    };
  }

  private load() {
    const row = this.sql.exec<{ json: string }>(`SELECT json FROM game_state WHERE id = 1`).toArray()[0];
    if (!row) return;
    const state = JSON.parse(row.json) as GameState;
    const game = new Game(state, this.deps());
    const roundId = state.round?.roundId ?? null;
    if (roundId) {
      game.drawLog = this.sql
        .exec<{ draw_seq: number; payload: string }>(
          `SELECT draw_seq, payload FROM draw_event WHERE round_id = ? ORDER BY draw_seq`,
          roundId,
        )
        .toArray()
        .map((r): DrawEventView => ({ drawSeq: r.draw_seq, payload: JSON.parse(r.payload) }));
    }
    this.persistedRoundId = roundId;
    this.persistedDraws = game.drawLog.length;
    this.game = game;
    // 再起動・休止明け：実際に残っている WebSocket から接続状態を復元
    const now = Date.now();
    for (const p of state.players) {
      game.setConnected(p.id, this.ctx.getWebSockets(p.id).length > 0, now);
    }
    game.takeOutbox();
  }

  private save() {
    const game = this.game;
    if (!game) return;
    if (game.dirty) {
      this.sql.exec(
        `INSERT INTO game_state (id, json) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json`,
        JSON.stringify(game.state),
      );
      game.dirty = false;
    }
    const roundId = game.state.round?.roundId ?? null;
    if (roundId !== this.persistedRoundId) {
      // 前ラウンドの描画履歴は不要になったので消去
      this.sql.exec(`DELETE FROM draw_event WHERE round_id IS NOT ?`, roundId);
      this.persistedRoundId = roundId;
      this.persistedDraws = 0;
    }
    if (roundId && game.drawLog.length > this.persistedDraws) {
      const now = Date.now();
      for (const ev of game.drawLog.slice(this.persistedDraws)) {
        this.sql.exec(
          `INSERT OR IGNORE INTO draw_event (round_id, draw_seq, payload, ts) VALUES (?, ?, ?, ?)`,
          roundId,
          ev.drawSeq,
          JSON.stringify(ev.payload),
          now,
        );
      }
      this.persistedDraws = game.drawLog.length;
    }
  }

  /** 状態の永続化 → 送信 → Alarm 再設定。確定注文・精算は保存後に配信する */
  private async commit() {
    const game = this.game;
    if (!game) return;
    this.save();
    this.deliver(game.takeOutbox());
    await this.schedule();
  }

  private async schedule() {
    const game = this.game;
    if (!game) return;
    const wake = game.nextWake();
    const expire = game.state.updatedAt + RULES.roomTtlMs;
    const at = wake === null ? expire : Math.min(wake, expire);
    await this.ctx.storage.setAlarm(at);
  }

  private envelope(msg: ServerPayload, now = Date.now()): string {
    return JSON.stringify({ v: PROTOCOL_VERSION, serverTime: now, ...msg });
  }

  private deliver(out: Outgoing[]) {
    if (out.length === 0) return;
    const sockets = this.ctx.getWebSockets();
    const now = Date.now();
    const kicked = new Set<string>();
    for (const o of out) {
      const text = this.envelope(o.msg, now);
      if (o.msg.type === "kicked" && o.to.kind === "only") kicked.add(o.to.playerId);
      for (const ws of sockets) {
        const att = ws.deserializeAttachment() as Attachment | null;
        if (!att) continue;
        const hit =
          o.to.kind === "all" ||
          (o.to.kind === "only" && o.to.playerId === att.playerId) ||
          (o.to.kind === "except" && o.to.playerId !== att.playerId);
        if (hit) safeSend(ws, text);
      }
    }
    for (const pid of kicked) {
      for (const ws of this.ctx.getWebSockets(pid)) ws.close(4001, "kicked");
    }
  }

  // ======================= HTTP（Worker から転送） =======================

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const now = Date.now();
    switch (url.pathname) {
      case "/init": {
        if (this.game) return json({ error: "EXISTS" }, 409);
        const body = (await req.json()) as { code: string; nickname: string; tokenHash: string };
        const game = Game.create(body.code, this.deps(), now);
        const r = game.join(body.nickname, body.tokenHash, now);
        if (!r.ok) return json({ error: r.code, message: r.message }, 400);
        this.game = game;
        await this.commit();
        return json({ playerId: r.playerId });
      }
      case "/join": {
        if (!this.game) return json({ error: "NOT_FOUND", message: "ルームが見つかりません" }, 404);
        const body = (await req.json()) as { nickname: string; tokenHash: string };
        const r = this.game.join(body.nickname, body.tokenHash, now);
        await this.commit();
        if (!r.ok) return json({ error: r.code, message: r.message }, r.code === "INVALID_INPUT" ? 400 : 409);
        return json({ playerId: r.playerId });
      }
      case "/session": {
        const p = this.game?.playerByTokenHash(req.headers.get("x-token-hash") ?? "");
        if (!p) return json({ error: "UNAUTHORIZED" }, 401);
        return json({ playerId: p.id, nickname: p.nickname, status: this.game!.state.status });
      }
      case "/ws": {
        const game = this.game;
        if (!game) return new Response("not found", { status: 404 });
        const p = game.playerByTokenHash(req.headers.get("x-token-hash") ?? "");
        if (!p) return new Response("unauthorized", { status: 401 });
        const pair = new WebSocketPair();
        const [client, server] = Object.values(pair);
        this.ctx.acceptWebSocket(server, [p.id]);
        server.serializeAttachment({ playerId: p.id } satisfies Attachment);
        game.tick(now);
        game.setConnected(p.id, true, now);
        // 再接続：許可された状態のスナップショットを本人にだけ送る
        safeSend(server, this.envelope(game.snapshotFor(p.id), now));
        await this.commit();
        return new Response(null, {
          status: 101,
          webSocket: client,
          headers: { "Sec-WebSocket-Protocol": WS_SUBPROTOCOL },
        });
      }
    }
    return new Response("not found", { status: 404 });
  }

  // ======================= WebSocket（Hibernation API） =======================

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer) {
    const game = this.game;
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!game || !att) return ws.close(4000, "no session");
    const now = Date.now();
    const size = typeof data === "string" ? data.length * 3 : data.byteLength;
    if (size > MAX_MESSAGE_BYTES) {
      safeSend(ws, this.envelope({ type: "error", code: "INVALID_INPUT", message: "メッセージが大きすぎます" }));
      return;
    }
    const bucket = this.rate.get(att.playerId) ?? { start: now, count: 0 };
    if (now - bucket.start >= 1000) {
      bucket.start = now;
      bucket.count = 0;
    }
    bucket.count++;
    this.rate.set(att.playerId, bucket);
    if (bucket.count > MAX_MESSAGES_PER_SECOND) {
      if (bucket.count === MAX_MESSAGES_PER_SECOND + 1) {
        safeSend(ws, this.envelope({ type: "error", code: "RATE_LIMIT", message: "送信が多すぎます" }));
      }
      return;
    }
    let msg: ClientMessage;
    try {
      msg = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
    } catch {
      safeSend(ws, this.envelope({ type: "error", code: "INVALID_INPUT", message: "JSON ではありません" }));
      return;
    }
    if (!msg || typeof msg !== "object" || typeof (msg as { type?: unknown }).type !== "string") {
      safeSend(ws, this.envelope({ type: "error", code: "INVALID_INPUT", message: "type がありません" }));
      return;
    }
    if (msg.type === "sync_request" || msg.type === "ping") {
      // 本人の当該ソケットにだけ返す（同一プレイヤーの別タブへは送らない）
      game.tick(now);
      const payload: ServerPayload =
        msg.type === "ping"
          ? { type: "pong" }
          : game.snapshotFor(att.playerId, typeof msg.lastDrawSeq === "number" ? msg.lastDrawSeq : 0);
      safeSend(ws, this.envelope(payload, now));
      await this.commit();
      return;
    }
    game.handle(att.playerId, msg, now);
    await this.commit();
  }

  async webSocketClose(ws: WebSocket) {
    await this.onSocketGone(ws);
  }

  async webSocketError(ws: WebSocket) {
    await this.onSocketGone(ws);
  }

  private async onSocketGone(ws: WebSocket) {
    const game = this.game;
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!game || !att) return;
    const remaining = this.ctx.getWebSockets(att.playerId).filter((s) => s !== ws && s.readyState === WebSocket.OPEN);
    if (remaining.length === 0) {
      const now = Date.now();
      game.tick(now);
      game.setConnected(att.playerId, false, now);
      await this.commit();
    }
  }

  async alarm() {
    const game = this.game;
    if (!game) return;
    const now = Date.now();
    if (now >= game.state.updatedAt + RULES.roomTtlMs) {
      // 生データの消去（10章 暫定 24 時間）
      for (const ws of this.ctx.getWebSockets()) ws.close(4002, "expired");
      await this.ctx.storage.deleteAll();
      this.game = null;
      return;
    }
    game.tick(now);
    await this.commit();
  }
}

function safeSend(ws: WebSocket, text: string) {
  try {
    ws.send(text);
  } catch {
    // 切断済み
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
