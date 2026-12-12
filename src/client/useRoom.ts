// ルームへの WebSocket 接続と、サーバーから許可された状態の保持。
import { useCallback, useEffect, useReducer, useRef } from "react";
import type {
  ClientMessage,
  JudgmentStock,
  Leaderboard,
  MarketPublic,
  MeView,
  OrderResult,
  RankingEntry,
  Redistribution,
  RoomPublic,
  RoundResult,
  ServerMessage,
} from "../shared/protocol";
import { PROTOCOL_VERSION, RULES, formatYen } from "../shared/rules";
import type { Session } from "./api";
import { DrawStore } from "./drawStore";

export interface Notice {
  id: number;
  kind: "ok" | "error" | "info" | "listing";
  text: string;
  /** 新規上場通知：クリックでこの銘柄の取引画面へ */
  stockId?: string;
}

export interface RoomState {
  conn: "connecting" | "open" | "reconnecting" | "kicked";
  room: RoomPublic | null;
  market: MarketPublic | null;
  me: MeView | null;
  prompt: { roundId: string; text: string } | null;
  judgment: { roundId: string; stocks: JudgmentStock[]; deadline: number } | null;
  lastResult: RoundResult | null;
  ranking: RankingEntry[] | null;
  /** 全員のライブランキング。描画担当のプレイ中・判定中は null */
  leaderboard: Leaderboard | null;
  notices: Notice[];
  /** 重複上場時に案内する既存銘柄 */
  focusStockId: string | null;
  /** 直近の累進課税・資産再分配の結果 */
  redistribution: Redistribution | null;
  /** 閉じた再分配結果のラウンド番号 */
  redistributionClosed: number | null;
  /** 通知済みの上場（同じ上場の通知を重複表示しない） */
  listedSeen: string[];
}

type Action =
  | { type: "conn"; conn: RoomState["conn"] }
  | { type: "msg"; msg: ServerMessage }
  | { type: "notice"; kind: Notice["kind"]; text: string }
  | { type: "dismiss"; id: number }
  | { type: "focus"; stockId: string | null }
  | { type: "closeRedistribution"; roundNumber: number };

const initial: RoomState = {
  conn: "connecting",
  room: null,
  market: null,
  me: null,
  prompt: null,
  judgment: null,
  lastResult: null,
  ranking: null,
  leaderboard: null,
  notices: [],
  focusStockId: null,
  redistribution: null,
  redistributionClosed: null,
  listedSeen: [],
};

let noticeSeq = 0;
function pushNotice(s: RoomState, kind: Notice["kind"], text: string, stockId?: string): RoomState {
  return { ...s, notices: [...s.notices.slice(-3), { id: ++noticeSeq, kind, text, stockId }] };
}

/** 新しい版の市場情報だけを採用する（同一ラウンド内の古い配信を無視） */
function newerMarket(cur: MarketPublic | null, next: MarketPublic | null): MarketPublic | null {
  if (!next) return cur;
  if (cur && cur.roundId === next.roundId && next.version < cur.version) return cur;
  return next;
}

function reducer(s: RoomState, a: Action): RoomState {
  switch (a.type) {
    case "conn":
      return { ...s, conn: a.conn };
    case "notice":
      return pushNotice(s, a.kind, a.text);
    case "dismiss":
      return { ...s, notices: s.notices.filter((n) => n.id !== a.id) };
    case "focus":
      return { ...s, focusStockId: a.stockId };
    case "closeRedistribution":
      return { ...s, redistributionClosed: a.roundNumber };
    case "msg":
      break;
  }
  const m = a.msg;
  switch (m.type) {
    case "snapshot":
      return {
        ...s,
        room: m.room,
        market: m.market,
        me: m.me,
        prompt: m.prompt && m.room.round ? { roundId: m.room.round.roundId, text: m.prompt } : null,
        judgment: m.judgment,
        lastResult: m.lastResult,
        ranking: m.ranking,
        leaderboard: m.leaderboard,
        redistribution: m.redistribution,
      };
    case "room_state": {
      const roundChanged = m.room.round?.roundId !== s.room?.round?.roundId;
      return {
        ...s,
        room: m.room,
        prompt: roundChanged ? null : s.prompt,
        judgment: m.room.status === "JUDGING" ? s.judgment : null,
        lastResult: m.room.status === "ROUND_RESULT" || m.room.status === "FINISHED" ? s.lastResult : null,
        ranking: m.room.status === "FINISHED" ? s.ranking : null,
        market: roundChanged ? null : s.market,
        // 判定中は全員のランキングを隠す。ラウンドが変わったら次の配信を待つ
        leaderboard: roundChanged || m.room.status === "JUDGING" || m.room.status === "LOBBY" ? null : s.leaderboard,
        focusStockId: roundChanged ? null : s.focusStockId,
      };
    }
    case "private_prompt":
      return { ...s, prompt: { roundId: m.roundId, text: m.prompt } };
    case "round_start":
      return { ...s, market: newerMarket(s.market, m.market) };
    case "market_update":
      return { ...s, market: newerMarket(s.market, m.market) };
    case "stock_listed": {
      // 同じ上場の通知は 1 回だけ。上場者本人には完了通知が出るので省く
      if (s.listedSeen.includes(m.stockId)) return s;
      const seen = { ...s, listedSeen: [...s.listedSeen.slice(-30), m.stockId] };
      if (m.listedBy === s.me?.playerId) return seen;
      // 描画担当には通知しない（サーバーも送らないが、念のため）
      if (s.room?.round?.drawerId === s.me?.playerId) return seen;
      const bought = m.price > m.initialPrice ? `（現在 ${formatYen(m.price)}）` : "";
      return pushNotice(seen, "listing", `新規上場！「${m.label}」 初期株価 ${formatYen(m.initialPrice)}${bought}`, m.stockId);
    }
    case "redistribution":
      return { ...s, redistribution: m.result };
    case "market_closed":
      // 先行閉鎖がない場合は描画終了と同時なので、閉鎖の通知は出さない
      if (RULES.marketCloseBeforeEndMs === 0) return s;
      return pushNotice(s, "info", `市場が閉鎖されました。残り${RULES.marketCloseBeforeEndMs / 1000}秒は描画のみです`);
    case "balance_update":
      return { ...s, me: m.me };
    case "leaderboard_update": {
      const cur = s.leaderboard;
      const next = m.leaderboard;
      // 同一ラウンドの古い市場バージョンは無視（確定値は常に採用）
      if (cur && cur.roundId === next.roundId && next.marketVersion < cur.marketVersion && !next.final) return s;
      return { ...s, leaderboard: next };
    }
    case "judgment_request":
      return { ...s, judgment: { roundId: m.roundId, stocks: m.stocks, deadline: m.deadline } };
    case "judgment_result":
      return { ...s, judgment: null };
    case "round_end":
      return { ...s, lastResult: m.result, judgment: null };
    case "game_end":
      return { ...s, ranking: m.ranking };
    case "trade_result":
      return applyOrderResult(s, m.result);
    case "error":
      return pushNotice(s, "error", m.message);
    case "kicked":
      return { ...s, conn: "kicked" };
    case "pong":
      return s;
  }
  return s;
}

function applyOrderResult(s: RoomState, r: OrderResult): RoomState {
  const label = (id: string) => s.market?.stocks.find((x) => x.id === id)?.label ?? "銘柄";
  if (!r.ok) {
    const next = pushNotice(s, "error", r.message);
    return r.existingStockId ? { ...next, focusStockId: r.existingStockId } : next;
  }
  const coins = (n: number) => formatYen(n);
  const text =
    r.kind === "listing"
      ? `「${label(r.stockId)}」を上場しました（手数料 ${coins(r.fee)}${r.qty ? `・${r.qty}株購入 ${coins(r.amount)}` : ""}）`
      : r.side === "buy"
        ? `「${label(r.stockId)}」を${r.qty}株購入（${coins(r.amount)}）`
        : `「${label(r.stockId)}」を${r.qty}株売却（${coins(r.amount)}）`;
  return { ...pushNotice(s, "ok", text), focusStockId: r.kind === "listing" ? r.stockId : s.focusStockId };
}

export interface RoomApi {
  state: RoomState;
  send: (msg: ClientMessage) => void;
  /** 注文 ID 付きの注文。切断中なら再接続後に同じ ID で再送する */
  order: (msg: Extract<ClientMessage, { type: "trade" | "create_stock" }>) => void;
  serverNow: () => number;
  draws: DrawStore;
  notify: (kind: Notice["kind"], text: string) => void;
  dismiss: (id: number) => void;
  focus: (stockId: string | null) => void;
  closeRedistribution: (roundNumber: number) => void;
}

export function useRoom(session: Session): RoomApi {
  const [state, dispatch] = useReducer(reducer, initial);
  const wsRef = useRef<WebSocket | null>(null);
  const offsets = useRef<number[]>([]);
  const pending = useRef(new Map<string, ClientMessage>());
  const drawsRef = useRef(new DrawStore());
  const draws = drawsRef.current;

  useEffect(() => {
    let closed = false;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pingTimer: ReturnType<typeof setInterval> | undefined;

    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const ws = new WebSocket(`${proto}://${location.host}/api/rooms/${session.code}/ws`, [
        "drawstock.v1",
        `tk.${session.token}`,
      ]);
      wsRef.current = ws;
      offsets.current = [];

      ws.onopen = () => {
        retry = 0;
        dispatch({ type: "conn", conn: "open" });
        // 切断中に未確定だった注文を同じ注文 ID で再送（サーバー側で冪等）
        for (const msg of pending.current.values()) ws.send(JSON.stringify({ v: PROTOCOL_VERSION, ...msg }));
        pingTimer = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ v: PROTOCOL_VERSION, type: "ping" })), 20_000);
      };

      ws.onmessage = (ev) => {
        let msg: ServerMessage;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        // サーバー時刻のずれ：受信時の (serverTime − 端末時刻) の最大値を採用（遅延分を除く）
        const o = offsets.current;
        o.push(msg.serverTime - Date.now());
        if (o.length > 30) o.shift();

        if (msg.type === "snapshot") {
          draws.reset(msg.room.round?.roundId ?? null, msg.draws);
        } else if (msg.type === "room_state") {
          draws.ensureRound(msg.room.round?.roundId ?? null);
        } else if (msg.type === "draw_event") {
          if (!draws.applyRemote(msg.roundId, msg.event)) {
            ws.send(JSON.stringify({ v: PROTOCOL_VERSION, type: "sync_request", lastDrawSeq: 0 }));
          }
          return; // 描画は React の状態に載せない
        } else if (msg.type === "trade_result") {
          pending.current.delete(msg.result.orderId);
        } else if (msg.type === "round_start") {
          // 新ラウンドでは古い未確定注文は意味を持たない
          pending.current.clear();
        }
        dispatch({ type: "msg", msg });
      };

      ws.onclose = (ev) => {
        clearInterval(pingTimer);
        if (closed) return;
        if (ev.code === 4001) {
          dispatch({ type: "conn", conn: "kicked" });
          return;
        }
        dispatch({ type: "conn", conn: "reconnecting" });
        const delay = Math.min(5000, 500 * 2 ** retry++);
        timer = setTimeout(connect, delay);
      };
    };

    connect();
    const onVisible = () => {
      if (document.visibilityState === "visible" && wsRef.current?.readyState === WebSocket.CLOSED) {
        clearTimeout(timer);
        connect();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      closed = true;
      clearTimeout(timer);
      clearInterval(pingTimer);
      document.removeEventListener("visibilitychange", onVisible);
      wsRef.current?.close();
    };
  }, [session.code, session.token, draws]);

  const send = useCallback((msg: ClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ v: PROTOCOL_VERSION, ...msg }));
    else dispatch({ type: "notice", kind: "error", text: "接続中です。少し待ってください" });
  }, []);

  const order = useCallback((msg: Extract<ClientMessage, { type: "trade" | "create_stock" }>) => {
    pending.current.set(msg.orderId, msg);
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ v: PROTOCOL_VERSION, ...msg }));
  }, []);

  const serverNow = useCallback(() => {
    const o = offsets.current;
    return Date.now() + (o.length ? Math.max(...o) : 0);
  }, []);

  const notify = useCallback((kind: Notice["kind"], text: string) => dispatch({ type: "notice", kind, text }), []);
  const dismiss = useCallback((id: number) => dispatch({ type: "dismiss", id }), []);
  const focus = useCallback((stockId: string | null) => dispatch({ type: "focus", stockId }), []);
  const closeRedistribution = useCallback((roundNumber: number) => dispatch({ type: "closeRedistribution", roundNumber }), []);

  return { state, send, order, serverNow, draws, notify, dismiss, focus, closeRedistribution };
}
