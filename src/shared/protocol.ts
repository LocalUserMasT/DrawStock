// 8.2節：WebSocket メッセージ定義。サーバー・クライアント共通。

export type Phase =
  | "LOBBY"
  | "PREPARING"
  | "ACTIVE"
  | "DRAW_ONLY"
  | "JUDGING"
  | "SETTLING"
  | "ROUND_RESULT"
  | "FINISHED";

export type ErrorCode =
  | "INVALID_INPUT"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "WRONG_PHASE"
  | "STALE_ROUND"
  | "ROUND_CLOSED"
  | "INSUFFICIENT_FUNDS"
  | "INSUFFICIENT_SHARES"
  | "PRICE_MOVED"
  | "DUPLICATE_STOCK"
  | "LISTING_LIMIT"
  | "UNKNOWN_STOCK"
  | "RATE_LIMIT"
  | "ROOM_FULL"
  | "NAME_TAKEN"
  | "GAME_STARTED"
  | "NOT_FOUND";

// ---------- 公開 DTO（正解・トークン・他人の保有株は含めない） ----------

export interface PlayerPublic {
  id: string;
  nickname: string;
  seat: number;
  isHost: boolean;
  connected: boolean;
  eliminated: boolean;
  /** 直近の精算後残高（取引中の残高は本人にのみ配信） */
  settledCash: number;
}

export interface RoundPublic {
  roundId: string;
  number: number;
  drawerId: string;
  startedAt: number | null;
  prepareDeadline: number | null;
  marketDeadline: number | null;
  drawDeadline: number | null;
  judgeDeadline: number | null;
  resultDeadline: number | null;
}

export interface RoomPublic {
  code: string;
  status: Phase;
  hostId: string;
  players: PlayerPublic[];
  roundIndex: number;
  totalRounds: number;
  round: RoundPublic | null;
}

/** 価格履歴の 1 点：[ラウンド開始からの経過 ms, 価格] */
export type PricePoint = [number, number];

export interface StockPublic {
  id: string;
  label: string;
  listingSeq: number;
  listedAt: number;
  listedByName: string;
  initial: boolean;
  /** 純発行株数 q（見積計算用。価格上限域では価格から逆算できないため公開する） */
  netShares: number;
  price: number;
  closePrice: number | null;
  history: PricePoint[];
}

export interface MarketPublic {
  roundId: string;
  version: number;
  closed: boolean;
  stocks: StockPublic[];
}

export interface HoldingView {
  stockId: string;
  qty: number;
  /** 残存株の取得原価合計 */
  cost: number;
}

export interface MeView {
  playerId: string;
  cash: number;
  holdings: HoldingView[];
  listingsThisRound: number;
  /** 4.7節：損益計算用（評価額・含み損益は市場価格からクライアントで計算） */
  openingCash: number;
  realizedByStock: Record<string, number>;
  listingFees: number;
  drawerReward: number;
  marketVersion: number;
}

/** 4.8節：公開するのは集計値のみ（銘柄別保有・原価・現金内訳は含めない） */
export interface LeaderboardEntry {
  playerId: string;
  nickname: string;
  rank: number;
  totalAssets: number;
  roundPnl: number;
  cumulativePnl: number;
  isDrawer: boolean;
  eliminated: boolean;
}

export interface Leaderboard {
  roundId: string | null;
  marketVersion: number;
  /** 確定値（精算後）なら true */
  final: boolean;
  entries: LeaderboardEntry[];
}

export interface JudgmentStock {
  id: string;
  label: string;
  listingSeq: number;
}

export interface RoundResultPlayer {
  playerId: string;
  nickname: string;
  /** 正解株の精算額 */
  redemption: number;
  /** 描画報酬 */
  reward: number;
  /** ラウンド損益（ラウンド終了時残高 − 開始時残高） */
  pnl: number;
  cashAfter: number;
  eliminated: boolean;
  /** 正解株の保有数（閉鎖時） */
  winningQty: number;
}

export interface RoundResult {
  roundId: string;
  number: number;
  drawerId: string;
  prompt: string;
  /** 無効ラウンドの理由（判定タイムアウト・担当切断）。null なら通常精算 */
  aborted: null | "JUDGE_TIMEOUT" | "DRAWER_LEFT";
  selectedStockIds: string[];
  winningStockId: string | null;
  settlePrice: number | null;
  closePrices: Record<string, number>;
  stocks: JudgmentStock[];
  players: RoundResultPlayer[];
}

export interface RankingEntry {
  playerId: string;
  nickname: string;
  cash: number;
  rank: number;
  eliminated: boolean;
}

// ---------- 描画 ----------

export type Tool = "pen" | "eraser";

export interface StrokePayload {
  kind: "stroke";
  strokeId: string;
  tool: Tool;
  color: string;
  width: number;
  points: [number, number][];
}

export interface ClearPayload {
  kind: "clear";
}

export type DrawPayload = StrokePayload | ClearPayload;

export interface DrawEventView {
  drawSeq: number;
  payload: DrawPayload;
}

// ---------- クライアント → サーバー ----------

export type ClientMessage =
  | { type: "start_game" }
  | { type: "set_initial_stocks"; roundId: string; labels: string[] }
  | {
      type: "draw_batch";
      roundId: string;
      strokeId: string;
      tool: Tool;
      color: string;
      width: number;
      points: [number, number][];
    }
  | { type: "clear_canvas"; roundId: string }
  | {
      type: "trade";
      orderId: string;
      roundId: string;
      stockId: string;
      side: "buy" | "sell";
      qty: number;
      /** 購入：支払上限 / 売却：受取下限 */
      limitTotal: number;
    }
  | { type: "create_stock"; orderId: string; roundId: string; label: string; qty: number; limitTotal: number }
  | { type: "submit_judgment"; roundId: string; selectedStockIds: string[] }
  | { type: "sync_request"; lastDrawSeq: number }
  | { type: "kick"; playerId: string }
  | { type: "leave" }
  | { type: "rematch" }
  | { type: "ping" };

// ---------- サーバー → クライアント ----------

export type OrderResult =
  | {
      orderId: string;
      ok: true;
      kind: "trade" | "listing";
      side: "buy" | "sell";
      stockId: string;
      qty: number;
      /** 売買代金（上場手数料を除く） */
      amount: number;
      fee: number;
    }
  | { orderId: string; ok: false; code: ErrorCode; message: string; existingStockId?: string };

export type ServerPayload =
  | { type: "room_state"; room: RoomPublic }
  | { type: "private_prompt"; roundId: string; prompt: string }
  | { type: "round_start"; round: RoundPublic; market: MarketPublic }
  | { type: "draw_event"; roundId: string; event: DrawEventView }
  | { type: "market_update"; market: MarketPublic }
  | { type: "trade_result"; result: OrderResult }
  | { type: "balance_update"; me: MeView }
  | { type: "leaderboard_update"; leaderboard: Leaderboard }
  | { type: "market_closed"; roundId: string; closePrices: Record<string, number>; drawDeadline: number }
  | { type: "judgment_request"; roundId: string; stocks: JudgmentStock[]; deadline: number }
  | {
      type: "judgment_result";
      roundId: string;
      prompt: string;
      selectedStockIds: string[];
      winningStockId: string | null;
    }
  | { type: "round_end"; result: RoundResult }
  | { type: "game_end"; ranking: RankingEntry[] }
  | {
      type: "snapshot";
      room: RoomPublic;
      market: MarketPublic | null;
      me: MeView;
      prompt: string | null;
      judgment: { roundId: string; stocks: JudgmentStock[]; deadline: number } | null;
      lastResult: RoundResult | null;
      ranking: RankingEntry[] | null;
      /** 役割に応じて null（描画担当のプレイ中・判定中） */
      leaderboard: Leaderboard | null;
      draws: DrawEventView[];
    }
  | { type: "kicked" }
  | { type: "pong" }
  | { type: "error"; code: ErrorCode; message: string };

export type ServerMessage = ServerPayload & { v: number; serverTime: number };
