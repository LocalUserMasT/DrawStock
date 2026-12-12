// ゲーム進行・市場・判定・精算の純粋なロジック（9.1節の状態遷移）。
// 通信・永続化は持たず、時刻と乱数は外から渡す。送信すべきメッセージは outbox に積む。
import { buyCost, costRemovedOnSell, drawerReward, priceAt, sellProceeds, settlePrice } from "../shared/market";
import { canonicalLabel, displayLabel, validateLabel } from "../shared/normalize";
import { computeAccount, rankBy } from "../shared/pnl";
import type {
  ClientMessage,
  DrawEventView,
  DrawPayload,
  ErrorCode,
  JudgmentStock,
  Leaderboard,
  MarketPublic,
  MeView,
  OrderResult,
  Phase,
  PlayerPublic,
  PricePoint,
  RankingEntry,
  RoomPublic,
  RoundPublic,
  RoundResult,
  ServerPayload,
  StockPublic,
} from "../shared/protocol";
import { RULES } from "../shared/rules";
import { PROMPTS, type Prompt } from "./prompts";

// ---------- 永続化される状態 ----------

export interface PlayerState {
  id: string;
  nickname: string;
  tokenHash: string;
  seat: number;
  cash: number;
  settledCash: number;
  eliminated: boolean;
  connected: boolean;
  lastListingAt: number;
}

export interface StockState {
  id: string;
  label: string;
  canonical: string;
  listingSeq: number;
  listedAt: number;
  listedBy: string;
  initial: boolean;
  /** 純発行株数 q（全保有株数の合計） */
  q: number;
  closePrice: number | null;
  history: PricePoint[];
}

export interface HoldingState {
  qty: number;
  cost: number;
}

export interface RoundState {
  roundId: string;
  number: number;
  drawerId: string;
  promptId: string;
  prompt: string;
  prepareDeadline: number | null;
  startedAt: number | null;
  marketDeadline: number | null;
  drawDeadline: number | null;
  judgeDeadline: number | null;
  resultDeadline: number | null;
  drawerGraceDeadline: number | null;
  stocks: StockState[];
  nextListingSeq: number;
  holdings: Record<string, Record<string, HoldingState>>;
  listingsBy: Record<string, number>;
  marketVersion: number;
  startCash: Record<string, number>;
  /** 4.7節：ラウンド内の会計（確定損益・上場手数料・描画報酬） */
  accounts?: Record<string, RoundAccount>;
  settledAt: number | null;
}

export interface RoundAccount {
  realizedByStock: Record<string, number>;
  listingFees: number;
  drawerReward: number;
}

export interface GameState {
  code: string;
  status: Phase;
  hostId: string;
  players: PlayerState[];
  nextSeat: number;
  drawOrder: string[];
  /** drawOrder 上の現在位置（未開始は −1） */
  turnIndex: number;
  roundCounter: number;
  usedPromptIds: string[];
  round: RoundState | null;
  lastResult: RoundResult | null;
  ranking: RankingEntry[] | null;
  /** `${playerId}:${orderId}` → 結果。同じ注文 ID の再送には同じ結果を返す */
  orders: Record<string, OrderResult>;
  createdAt: number;
  updatedAt: number;
}

export type Target = { kind: "all" } | { kind: "only"; playerId: string } | { kind: "except"; playerId: string };
export interface Outgoing {
  to: Target;
  msg: ServerPayload;
}

export interface Deps {
  random: () => number;
  newId: () => string;
}

class GameError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public extra: { existingStockId?: string } = {},
  ) {
    super(message);
  }
}

const ALL: Target = { kind: "all" };
const only = (playerId: string): Target => ({ kind: "only", playerId });

const ACTIVE_PHASES: Phase[] = ["PREPARING", "ACTIVE", "DRAW_ONLY", "JUDGING"];

export class Game {
  outbox: Outgoing[] = [];
  /** 現在ラウンドの描画履歴（永続化は呼び出し側が draw_event テーブルへ追記） */
  drawLog: DrawEventView[] = [];
  /** 状態を永続化すべき変更があったか */
  dirty = false;
  /** 描画レート制限（メモリのみ） */
  private drawWindow = { start: 0, count: 0 };

  constructor(
    public state: GameState,
    private deps: Deps,
  ) {}

  static create(code: string, deps: Deps, now: number): Game {
    return new Game(
      {
        code,
        status: "LOBBY",
        hostId: "",
        players: [],
        nextSeat: 0,
        drawOrder: [],
        turnIndex: -1,
        roundCounter: 0,
        usedPromptIds: [],
        round: null,
        lastResult: null,
        ranking: null,
        orders: {},
        createdAt: now,
        updatedAt: now,
      },
      deps,
    );
  }

  takeOutbox(): Outgoing[] {
    const out = this.outbox;
    this.outbox = [];
    return out;
  }

  private send(to: Target, msg: ServerPayload) {
    this.outbox.push({ to, msg });
  }

  private touch(now: number) {
    this.dirty = true;
    this.state.updatedAt = now;
  }

  player(id: string): PlayerState | undefined {
    return this.state.players.find((p) => p.id === id);
  }

  playerByTokenHash(hash: string): PlayerState | undefined {
    return this.state.players.find((p) => p.tokenHash === hash);
  }

  // ======================= ロビー =======================

  join(nickname: unknown, tokenHash: string, now: number): { ok: true; playerId: string } | { ok: false; code: ErrorCode; message: string } {
    if (this.state.status !== "LOBBY") return { ok: false, code: "GAME_STARTED", message: "対戦開始後は参加できません" };
    if (this.state.players.length >= RULES.maxPlayers) return { ok: false, code: "ROOM_FULL", message: "満員です" };
    const problem = validateLabel(nickname, RULES.maxNicknameLength);
    if (problem) return { ok: false, code: "INVALID_INPUT", message: `ニックネームは1〜${RULES.maxNicknameLength}文字で入力してください` };
    const name = displayLabel(nickname as string);
    const key = canonicalLabel(name);
    if (this.state.players.some((p) => canonicalLabel(p.nickname) === key)) {
      return { ok: false, code: "NAME_TAKEN", message: "同じニックネームの参加者がいます" };
    }
    const id = this.deps.newId();
    this.state.players.push({
      id,
      nickname: name,
      tokenHash,
      seat: this.state.nextSeat++,
      cash: RULES.initialCash,
      settledCash: RULES.initialCash,
      eliminated: false,
      connected: false,
      lastListingAt: 0,
    });
    if (!this.state.hostId) this.state.hostId = id;
    this.touch(now);
    this.broadcastRoom();
    return { ok: true, playerId: id };
  }

  setConnected(playerId: string, connected: boolean, now: number) {
    const p = this.player(playerId);
    if (!p || p.connected === connected) return;
    p.connected = connected;
    const r = this.state.round;
    if (r && r.drawerId === playerId && ACTIVE_PHASES.includes(this.state.status)) {
      r.drawerGraceDeadline = connected ? null : now + RULES.drawerGraceMs;
    }
    this.touch(now);
    this.broadcastRoom();
  }

  private removePlayer(playerId: string, now: number) {
    const s = this.state;
    s.players = s.players.filter((p) => p.id !== playerId);
    if (s.hostId === playerId) {
      // 参加順（seat）で権限移譲
      const next = [...s.players].sort((a, b) => a.seat - b.seat)[0];
      s.hostId = next ? next.id : "";
    }
    this.touch(now);
    this.broadcastRoom();
  }

  // ======================= メッセージ処理 =======================

  handle(playerId: string, msg: ClientMessage, now: number) {
    this.tick(now);
    const p = this.player(playerId);
    if (!p) {
      this.send(only(playerId), { type: "error", code: "UNAUTHORIZED", message: "参加者ではありません" });
      return;
    }
    try {
      switch (msg.type) {
        case "start_game":
          return this.startGame(p, now);
        case "set_initial_stocks":
          return this.setInitialStocks(p, msg.roundId, msg.labels, now);
        case "draw_batch":
          return this.drawBatch(p, msg, now);
        case "clear_canvas":
          return this.clearCanvas(p, msg.roundId, now);
        case "trade":
          return this.order(p, msg.orderId, now, () => this.trade(p, msg, now));
        case "create_stock":
          return this.order(p, msg.orderId, now, () => this.createStock(p, msg, now));
        case "submit_judgment":
          return this.submitJudgment(p, msg.roundId, msg.selectedStockIds, now);
        case "sync_request":
          return this.send(only(p.id), this.snapshotFor(p.id, msg.lastDrawSeq));
        case "kick":
          return this.kick(p, msg.playerId, now);
        case "leave":
          if (this.state.status !== "LOBBY") throw new GameError("WRONG_PHASE", "対戦中は退出できません");
          this.send(only(p.id), { type: "kicked" });
          return this.removePlayer(p.id, now);
        case "rematch":
          return this.rematch(p, now);
        case "ping":
          return this.send(only(p.id), { type: "pong" });
        default:
          throw new GameError("INVALID_INPUT", "不明なメッセージです");
      }
    } catch (e) {
      if (e instanceof GameError) {
        this.send(only(p.id), { type: "error", code: e.code, message: e.message });
      } else {
        throw e;
      }
    }
  }

  private requireHost(p: PlayerState) {
    if (this.state.hostId !== p.id) throw new GameError("FORBIDDEN", "ホストのみ操作できます");
  }

  private requireRound(roundId: unknown): RoundState {
    const r = this.state.round;
    if (!r || typeof roundId !== "string" || r.roundId !== roundId) {
      throw new GameError("STALE_ROUND", "ラウンドが一致しません");
    }
    return r;
  }

  private kick(p: PlayerState, targetId: unknown, now: number) {
    this.requireHost(p);
    if (this.state.status !== "LOBBY") throw new GameError("WRONG_PHASE", "ロビーでのみ退出させられます");
    if (typeof targetId !== "string" || targetId === p.id || !this.player(targetId)) {
      throw new GameError("INVALID_INPUT", "対象が不正です");
    }
    this.send(only(targetId), { type: "kicked" });
    this.removePlayer(targetId, now);
  }

  // ======================= 進行 =======================

  private startGame(p: PlayerState, now: number) {
    this.requireHost(p);
    const s = this.state;
    if (s.status !== "LOBBY") throw new GameError("WRONG_PHASE", "既に開始しています");
    if (s.players.length < RULES.minPlayers) {
      throw new GameError("INVALID_INPUT", `${RULES.minPlayers}人以上で開始できます`);
    }
    for (const pl of s.players) {
      pl.cash = RULES.initialCash;
      pl.settledCash = RULES.initialCash;
      pl.eliminated = false;
      pl.lastListingAt = 0;
    }
    // サーバーが描画順を確定（Fisher–Yates）
    const order = s.players.map((pl) => pl.id);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(this.deps.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    s.drawOrder = order;
    s.turnIndex = -1;
    s.roundCounter = 0;
    s.lastResult = null;
    s.ranking = null;
    this.nextRound(now);
  }

  private activePlayers(): PlayerState[] {
    return this.state.players.filter((p) => !p.eliminated);
  }

  private nextRound(now: number) {
    const s = this.state;
    if (this.activePlayers().length <= 1) return this.finish(now);
    // 破産者・退出者の担当はスキップ
    let idx = s.turnIndex + 1;
    while (idx < s.drawOrder.length) {
      const d = this.player(s.drawOrder[idx]);
      if (d && !d.eliminated) break;
      idx++;
    }
    if (idx >= s.drawOrder.length) return this.finish(now);
    s.turnIndex = idx;
    s.roundCounter++;
    const drawerId = s.drawOrder[idx];
    const prompt = this.pickPrompt();
    const startCash: Record<string, number> = {};
    for (const pl of s.players) startCash[pl.id] = pl.cash;
    const drawer = this.player(drawerId)!;
    s.round = {
      roundId: this.deps.newId(),
      number: s.roundCounter,
      drawerId,
      promptId: prompt.id,
      prompt: prompt.answer,
      prepareDeadline: now + RULES.prepareMs,
      startedAt: null,
      marketDeadline: null,
      drawDeadline: null,
      judgeDeadline: null,
      resultDeadline: null,
      drawerGraceDeadline: drawer.connected ? null : now + RULES.drawerGraceMs,
      stocks: [],
      nextListingSeq: 1,
      holdings: {},
      listingsBy: {},
      marketVersion: 0,
      startCash,
      accounts: {},
      settledAt: null,
    };
    s.status = "PREPARING";
    this.drawLog = [];
    this.touch(now);
    this.broadcastRoom();
    this.send(only(drawerId), { type: "private_prompt", roundId: s.round.roundId, prompt: prompt.answer });
    this.broadcastMarket();
    for (const pl of s.players) this.send(only(pl.id), { type: "balance_update", me: this.meView(pl.id) });
    this.broadcastLeaderboard();
  }

  private pickPrompt(): Prompt {
    const s = this.state;
    let pool = PROMPTS.filter((p) => !s.usedPromptIds.includes(p.id));
    if (pool.length === 0) {
      s.usedPromptIds = [];
      pool = PROMPTS;
    }
    const chosen = pool[Math.floor(this.deps.random() * pool.length)];
    s.usedPromptIds.push(chosen.id);
    return chosen;
  }

  private setInitialStocks(p: PlayerState, roundId: unknown, labels: unknown, now: number) {
    const r = this.requireRound(roundId);
    if (this.state.status !== "PREPARING") throw new GameError("WRONG_PHASE", "準備中のみ設定できます");
    if (r.drawerId !== p.id) throw new GameError("FORBIDDEN", "描画担当者のみ設定できます");
    if (!Array.isArray(labels) || labels.length > RULES.maxInitialStocks) {
      throw new GameError("INVALID_INPUT", `初期銘柄は${RULES.maxInitialStocks}個までです`);
    }
    const seen = new Set<string>();
    const accepted: { label: string; canonical: string }[] = [];
    for (const raw of labels) {
      if (typeof raw === "string" && raw.trim() === "") continue; // 空欄は無視
      const problem = validateLabel(raw, RULES.maxLabelLength);
      if (problem) throw new GameError("INVALID_INPUT", labelProblemMessage(problem));
      const label = displayLabel(raw as string);
      const canonical = canonicalLabel(label);
      if (seen.has(canonical)) throw new GameError("DUPLICATE_STOCK", `「${label}」が重複しています`);
      seen.add(canonical);
      accepted.push({ label, canonical });
    }
    // 初期銘柄の上場順は登録順で確定（ゲーム中の上場より先）
    for (const a of accepted) {
      r.stocks.push({
        id: this.deps.newId(),
        label: a.label,
        canonical: a.canonical,
        listingSeq: r.nextListingSeq++,
        listedAt: now,
        listedBy: p.id,
        initial: true,
        q: 0,
        closePrice: null,
        history: [],
      });
    }
    this.startActive(now);
  }

  private startActive(now: number) {
    const r = this.state.round!;
    r.startedAt = now;
    r.prepareDeadline = null;
    r.marketDeadline = now + RULES.drawMs - RULES.marketCloseBeforeEndMs;
    r.drawDeadline = now + RULES.drawMs;
    for (const st of r.stocks) {
      st.listedAt = now;
      st.history = [[0, priceAt(st.q)]];
    }
    r.marketVersion++;
    this.state.status = "ACTIVE";
    this.touch(now);
    this.broadcastRoom();
    this.send(ALL, { type: "round_start", round: this.roundPublic()!, market: this.marketPublic()! });
    this.broadcastLeaderboard();
  }

  private closeMarket(now: number) {
    const r = this.state.round!;
    const closePrices: Record<string, number> = {};
    for (const st of r.stocks) {
      st.closePrice = priceAt(st.q);
      closePrices[st.id] = st.closePrice;
    }
    r.marketVersion++;
    this.state.status = "DRAW_ONLY";
    this.touch(now);
    this.broadcastRoom();
    this.send(ALL, { type: "market_closed", roundId: r.roundId, closePrices, drawDeadline: r.drawDeadline! });
    this.broadcastMarket();
    this.broadcastLeaderboard();
  }

  private beginJudging(now: number) {
    const r = this.state.round!;
    this.state.status = "JUDGING";
    r.judgeDeadline = now + RULES.judgeMs;
    this.touch(now);
    if (r.stocks.length === 0) {
      // 銘柄がなければ判定の余地はない：正解なしで精算
      return this.settle([], null, now);
    }
    this.broadcastRoom();
    this.send(only(r.drawerId), {
      type: "judgment_request",
      roundId: r.roundId,
      stocks: this.judgmentStocks(),
      deadline: r.judgeDeadline,
    });
  }

  private judgmentStocks(): JudgmentStock[] {
    const r = this.state.round!;
    return [...r.stocks]
      .sort((a, b) => a.listingSeq - b.listingSeq)
      .map((s) => ({ id: s.id, label: s.label, listingSeq: s.listingSeq }));
  }

  private submitJudgment(p: PlayerState, roundId: unknown, ids: unknown, now: number) {
    const r = this.requireRound(roundId);
    if (this.state.status !== "JUDGING") throw new GameError("WRONG_PHASE", "判定中ではありません");
    if (r.drawerId !== p.id) throw new GameError("FORBIDDEN", "描画担当者のみ判定できます");
    if (!Array.isArray(ids) || ids.length > r.stocks.length) throw new GameError("INVALID_INPUT", "選択が不正です");
    const selected: StockState[] = [];
    for (const id of ids) {
      const st = r.stocks.find((s) => s.id === id);
      if (!st) throw new GameError("UNKNOWN_STOCK", "当該ラウンドの銘柄ではありません");
      if (!selected.includes(st)) selected.push(st);
    }
    // 選択集合のうち最小の listing_seq を持つ銘柄だけを正解とする
    const winner = selected.reduce<StockState | null>((w, s) => (!w || s.listingSeq < w.listingSeq ? s : w), null);
    const orderedIds = [...selected].sort((a, b) => a.listingSeq - b.listingSeq).map((s) => s.id);
    this.settle(orderedIds, winner, now);
  }

  private settle(selectedIds: string[], winner: StockState | null, now: number) {
    const s = this.state;
    const r = s.round!;
    if (r.settledAt !== null) return; // 二重精算防止
    s.status = "SETTLING";
    const winnerClose = winner ? (winner.closePrice ?? priceAt(winner.q)) : null;
    const sp = winnerClose !== null ? settlePrice(winnerClose) : null;
    const redemption: Record<string, number> = {};
    const winningQty: Record<string, number> = {};
    for (const pl of s.players) {
      // 確定損益：精算受取額 − 残存取得原価（不正解株は受取 0）
      for (const [stockId, hold] of Object.entries(r.holdings[pl.id] ?? {})) {
        const paid = winner && stockId === winner.id && sp !== null ? hold.qty * sp : 0;
        this.addRealized(pl.id, stockId, paid - hold.cost);
      }
      const h = winner ? r.holdings[pl.id]?.[winner.id] : undefined;
      if (h && h.qty > 0 && sp !== null) {
        const amount = h.qty * sp;
        redemption[pl.id] = amount;
        winningQty[pl.id] = h.qty;
        pl.cash += amount;
      }
    }
    // 保有株はすべて精算して数量 0 に（不正解株は 0円）
    r.holdings = {};
    // 描画順はラウンド番号（実際に描いた順。1 始まり）
    const reward = drawerReward(r.number, winnerClose);
    const drawer = this.player(r.drawerId);
    if (drawer) {
      drawer.cash += reward;
      this.account(drawer.id).drawerReward += reward;
    }
    r.settledAt = now;
    this.state.lastResult = this.buildResult(null, selectedIds, winner, sp, redemption, winningQty, reward, now);
    this.send(ALL, {
      type: "judgment_result",
      roundId: r.roundId,
      prompt: r.prompt,
      selectedStockIds: selectedIds,
      winningStockId: winner?.id ?? null,
    });
    this.enterResult(now);
  }

  private abortRound(reason: "JUDGE_TIMEOUT" | "DRAWER_LEFT", now: number) {
    const s = this.state;
    const r = s.round!;
    if (r.settledAt !== null) return;
    // 取引前残高へロールバック
    for (const pl of s.players) {
      if (r.startCash[pl.id] !== undefined) pl.cash = r.startCash[pl.id];
    }
    r.holdings = {};
    r.accounts = {};
    if (r.marketDeadline !== null && r.stocks.every((st) => st.closePrice === null)) {
      for (const st of r.stocks) st.closePrice = priceAt(st.q);
    }
    r.settledAt = now;
    s.lastResult = this.buildResult(reason, [], null, null, {}, {}, 0, now);
    this.enterResult(now);
  }

  private buildResult(
    aborted: RoundResult["aborted"],
    selectedIds: string[],
    winner: StockState | null,
    sp: number | null,
    redemption: Record<string, number>,
    winningQty: Record<string, number>,
    reward: number,
    now: number,
  ): RoundResult {
    const s = this.state;
    const r = s.round!;
    const closePrices: Record<string, number> = {};
    for (const st of r.stocks) closePrices[st.id] = st.closePrice ?? priceAt(st.q);
    for (const pl of s.players) {
      if (!pl.eliminated && pl.cash <= 0) {
        pl.cash = 0;
        pl.eliminated = true; // 破産：次ラウンド以降プレイ不可（観戦のみ）
      }
      pl.settledCash = pl.cash;
    }
    void now;
    return {
      roundId: r.roundId,
      number: r.number,
      drawerId: r.drawerId,
      prompt: r.prompt,
      aborted,
      selectedStockIds: selectedIds,
      winningStockId: winner?.id ?? null,
      settlePrice: sp,
      closePrices,
      stocks: this.judgmentStocks(),
      players: s.players.map((pl) => ({
        playerId: pl.id,
        nickname: pl.nickname,
        redemption: redemption[pl.id] ?? 0,
        reward: pl.id === r.drawerId ? reward : 0,
        pnl: pl.cash - (r.startCash[pl.id] ?? pl.cash),
        cashAfter: pl.cash,
        eliminated: pl.eliminated,
        winningQty: winningQty[pl.id] ?? 0,
      })),
    };
  }

  private enterResult(now: number) {
    const s = this.state;
    const r = s.round!;
    s.status = "ROUND_RESULT";
    r.resultDeadline = now + RULES.resultMs;
    r.drawerGraceDeadline = null;
    r.marketVersion++;
    this.touch(now);
    this.broadcastRoom();
    this.broadcastMarket();
    this.send(ALL, { type: "round_end", result: s.lastResult! });
    for (const pl of s.players) this.send(only(pl.id), { type: "balance_update", me: this.meView(pl.id) });
    this.broadcastLeaderboard();
  }

  private finish(now: number) {
    const s = this.state;
    s.status = "FINISHED";
    s.ranking = this.computeRanking();
    if (s.round) {
      s.round.resultDeadline = null;
      s.round.drawerGraceDeadline = null;
    }
    this.touch(now);
    this.broadcastRoom();
    this.send(ALL, { type: "game_end", ranking: s.ranking });
    this.broadcastLeaderboard();
  }

  computeRanking(): RankingEntry[] {
    const sorted = [...this.state.players].sort((a, b) => b.cash - a.cash);
    return sorted.map((p) => ({
      playerId: p.id,
      nickname: p.nickname,
      cash: p.cash,
      // 同額は同順位（1, 1, 3 …）
      rank: sorted.findIndex((q) => q.cash === p.cash) + 1,
      eliminated: p.eliminated,
    }));
  }

  private rematch(p: PlayerState, now: number) {
    this.requireHost(p);
    const s = this.state;
    if (s.status !== "FINISHED") throw new GameError("WRONG_PHASE", "最終結果の後に再戦できます");
    s.status = "LOBBY";
    s.round = null;
    s.lastResult = null;
    s.ranking = null;
    s.drawOrder = [];
    s.turnIndex = -1;
    s.orders = {};
    this.drawLog = [];
    for (const pl of s.players) {
      pl.cash = RULES.initialCash;
      pl.settledCash = RULES.initialCash;
      pl.eliminated = false;
    }
    this.touch(now);
    this.broadcastRoom();
  }

  // ======================= 締切処理 =======================

  /** 期限到来した遷移をすべて処理する。Alarm が遅延しても各操作の前に呼ぶ */
  tick(now: number) {
    for (let guard = 0; guard < 10; guard++) {
      const s = this.state;
      const r = s.round;
      if (!r) return;
      if (
        r.drawerGraceDeadline !== null &&
        now >= r.drawerGraceDeadline &&
        ACTIVE_PHASES.includes(s.status) &&
        !this.player(r.drawerId)?.connected
      ) {
        this.abortRound("DRAWER_LEFT", r.drawerGraceDeadline);
        continue;
      }
      if (s.status === "PREPARING" && r.prepareDeadline !== null && now >= r.prepareDeadline) {
        this.startActive(r.prepareDeadline);
      } else if (s.status === "ACTIVE" && now >= r.marketDeadline!) {
        this.closeMarket(r.marketDeadline!);
      } else if (s.status === "DRAW_ONLY" && now >= r.drawDeadline!) {
        this.beginJudging(r.drawDeadline!);
      } else if (s.status === "JUDGING" && now >= r.judgeDeadline!) {
        this.abortRound("JUDGE_TIMEOUT", r.judgeDeadline!);
      } else if (s.status === "ROUND_RESULT" && now >= r.resultDeadline!) {
        this.nextRound(r.resultDeadline!);
      } else {
        return;
      }
    }
  }

  /** 次に tick が必要な時刻 */
  nextWake(): number | null {
    const s = this.state;
    const r = s.round;
    if (!r) return null;
    const c: (number | null)[] = [r.drawerGraceDeadline];
    switch (s.status) {
      case "PREPARING":
        c.push(r.prepareDeadline);
        break;
      case "ACTIVE":
        c.push(r.marketDeadline);
        break;
      case "DRAW_ONLY":
        c.push(r.drawDeadline);
        break;
      case "JUDGING":
        c.push(r.judgeDeadline);
        break;
      case "ROUND_RESULT":
        c.push(r.resultDeadline);
        break;
      default:
        return null;
    }
    const xs = c.filter((x): x is number => x !== null);
    return xs.length ? Math.min(...xs) : null;
  }

  // ======================= 市場 =======================

  private order(p: PlayerState, orderId: unknown, now: number, exec: () => OrderResult) {
    if (typeof orderId !== "string" || orderId.length < 1 || orderId.length > 64) {
      throw new GameError("INVALID_INPUT", "注文IDが不正です");
    }
    const key = `${p.id}:${orderId}`;
    const prev = this.state.orders[key];
    if (prev) {
      // 再送には同じ結果を返す
      this.send(only(p.id), { type: "trade_result", result: prev });
      this.send(only(p.id), { type: "balance_update", me: this.meView(p.id) });
      return;
    }
    let result: OrderResult;
    try {
      result = exec();
    } catch (e) {
      if (!(e instanceof GameError)) throw e;
      result = { orderId, ok: false, code: e.code, message: e.message, ...e.extra };
    }
    this.state.orders[key] = result;
    this.touch(now);
    // 市場情報を先に配信し、約定結果の表示時に新銘柄名を参照できるようにする
    if (result.ok) {
      this.broadcastMarket();
      this.broadcastLeaderboard();
    }
    this.send(only(p.id), { type: "trade_result", result });
    if (result.ok) this.send(only(p.id), { type: "balance_update", me: this.meView(p.id) });
  }

  private requireTrading(p: PlayerState, roundId: unknown, now: number): RoundState {
    const r = this.requireRound(roundId);
    if (this.state.status !== "ACTIVE" || r.marketDeadline === null || now >= r.marketDeadline) {
      throw new GameError("ROUND_CLOSED", "市場は閉鎖されています");
    }
    if (r.drawerId === p.id) throw new GameError("FORBIDDEN", "描画担当者は取引できません");
    if (p.eliminated) throw new GameError("FORBIDDEN", "破産したため取引できません");
    return r;
  }

  private trade(p: PlayerState, msg: Extract<ClientMessage, { type: "trade" }>, now: number): OrderResult {
    const r = this.requireTrading(p, msg.roundId, now);
    const st = r.stocks.find((s) => s.id === msg.stockId);
    if (!st) throw new GameError("UNKNOWN_STOCK", "銘柄が見つかりません");
    if (!isIntIn(msg.qty, 1, RULES.maxOrderQty)) throw new GameError("INVALID_INPUT", `数量は1〜${RULES.maxOrderQty}株です`);
    if (!isIntIn(msg.limitTotal, 0, Number.MAX_SAFE_INTEGER)) throw new GameError("INVALID_INPUT", "許容金額が不正です");
    if (msg.side !== "buy" && msg.side !== "sell") throw new GameError("INVALID_INPUT", "売買方向が不正です");
    const h: HoldingState = { ...(r.holdings[p.id]?.[st.id] ?? { qty: 0, cost: 0 }) };
    let amount: number;
    if (msg.side === "buy") {
      amount = buyCost(st.q, msg.qty);
      if (amount > msg.limitTotal) throw new GameError("PRICE_MOVED", "価格が変動し、許容金額を超えました");
      if (amount > p.cash) throw new GameError("INSUFFICIENT_FUNDS", "現金が不足しています");
      p.cash -= amount;
      h.qty += msg.qty;
      h.cost += amount;
      st.q += msg.qty;
    } else {
      if (h.qty < msg.qty) throw new GameError("INSUFFICIENT_SHARES", "保有株数が不足しています");
      amount = sellProceeds(st.q, msg.qty);
      if (amount < msg.limitTotal) throw new GameError("PRICE_MOVED", "価格が変動し、受取額が許容額を下回りました");
      p.cash += amount;
      const removed = costRemovedOnSell(h.qty, h.cost, msg.qty);
      this.addRealized(p.id, st.id, amount - removed);
      h.cost -= removed;
      h.qty -= msg.qty;
      st.q -= msg.qty;
    }
    const holdings = (r.holdings[p.id] ??= {});
    if (h.qty === 0) delete holdings[st.id];
    else holdings[st.id] = h;
    this.recordPrice(r, st, now);
    return { orderId: msg.orderId, ok: true, kind: "trade", side: msg.side, stockId: st.id, qty: msg.qty, amount, fee: 0 };
  }

  private createStock(p: PlayerState, msg: Extract<ClientMessage, { type: "create_stock" }>, now: number): OrderResult {
    const r = this.requireTrading(p, msg.roundId, now);
    const problem = validateLabel(msg.label, RULES.maxLabelLength);
    if (problem) throw new GameError("INVALID_INPUT", labelProblemMessage(problem));
    if (!isIntIn(msg.qty, 0, RULES.maxListingBuyQty)) {
      throw new GameError("INVALID_INPUT", `同時購入は0〜${RULES.maxListingBuyQty}株です`);
    }
    if (!isIntIn(msg.limitTotal, 0, Number.MAX_SAFE_INTEGER)) throw new GameError("INVALID_INPUT", "許容金額が不正です");
    const label = displayLabel(msg.label);
    const canonical = canonicalLabel(label);
    const existing = r.stocks.find((s) => s.canonical === canonical);
    if (existing) {
      // 重複時は手数料を徴収せず既存銘柄へ案内
      throw new GameError("DUPLICATE_STOCK", `「${existing.label}」として上場済みです`, { existingStockId: existing.id });
    }
    if ((r.listingsBy[p.id] ?? 0) >= RULES.maxListingsPerPlayer) {
      throw new GameError("LISTING_LIMIT", `上場は1人${RULES.maxListingsPerPlayer}銘柄までです`);
    }
    if (r.stocks.length >= RULES.maxStocksPerRound) {
      throw new GameError("LISTING_LIMIT", `銘柄数が上限（${RULES.maxStocksPerRound}）に達しています`);
    }
    if (now - p.lastListingAt < RULES.listingIntervalMs) {
      throw new GameError("RATE_LIMIT", "上場の間隔が短すぎます");
    }
    const cost = buyCost(0, msg.qty);
    const total = RULES.listingFee + cost;
    if (total > msg.limitTotal) throw new GameError("PRICE_MOVED", "許容金額を超えています");
    if (total > p.cash) throw new GameError("INSUFFICIENT_FUNDS", "現金が不足しています");
    // ここから先は失敗しない：上場・手数料・購入・価格更新を一括で確定
    const st: StockState = {
      id: this.deps.newId(),
      label,
      canonical,
      listingSeq: r.nextListingSeq++,
      listedAt: now,
      listedBy: p.id,
      initial: false,
      q: 0,
      closePrice: null,
      history: [[now - r.startedAt!, priceAt(0)]],
    };
    r.stocks.push(st);
    r.listingsBy[p.id] = (r.listingsBy[p.id] ?? 0) + 1;
    p.lastListingAt = now;
    p.cash -= total;
    this.account(p.id).listingFees += RULES.listingFee;
    if (msg.qty > 0) {
      const holdings = (r.holdings[p.id] ??= {});
      holdings[st.id] = { qty: msg.qty, cost };
      st.q = msg.qty;
      this.recordPrice(r, st, now);
    } else {
      r.marketVersion++;
    }
    return {
      orderId: msg.orderId,
      ok: true,
      kind: "listing",
      side: "buy",
      stockId: st.id,
      qty: msg.qty,
      amount: cost,
      fee: RULES.listingFee,
    };
  }

  private recordPrice(r: RoundState, st: StockState, now: number) {
    st.history.push([now - r.startedAt!, priceAt(st.q)]);
    r.marketVersion++;
  }

  // ======================= 描画 =======================

  private requireDrawing(p: PlayerState, roundId: unknown, now: number): RoundState {
    const r = this.requireRound(roundId);
    if (r.drawerId !== p.id) throw new GameError("FORBIDDEN", "描画担当者のみ描けます");
    if ((this.state.status !== "ACTIVE" && this.state.status !== "DRAW_ONLY") || now >= r.drawDeadline!) {
      throw new GameError("ROUND_CLOSED", "描画時間外です");
    }
    if (now - this.drawWindow.start >= 1000) this.drawWindow = { start: now, count: 0 };
    if (++this.drawWindow.count > RULES.maxBatchesPerSecond) throw new GameError("RATE_LIMIT", "描画の送信が多すぎます");
    return r;
  }

  private drawBatch(p: PlayerState, msg: Extract<ClientMessage, { type: "draw_batch" }>, now: number) {
    const r = this.requireDrawing(p, msg.roundId, now);
    if (typeof msg.strokeId !== "string" || msg.strokeId.length < 1 || msg.strokeId.length > 40) {
      throw new GameError("INVALID_INPUT", "strokeId が不正です");
    }
    if (msg.tool !== "pen" && msg.tool !== "eraser") throw new GameError("INVALID_INPUT", "ツールが不正です");
    if (typeof msg.color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(msg.color)) {
      throw new GameError("INVALID_INPUT", "色が不正です");
    }
    if (typeof msg.width !== "number" || !(msg.width >= RULES.minStrokeWidth && msg.width <= RULES.maxStrokeWidth)) {
      throw new GameError("INVALID_INPUT", "太さが不正です");
    }
    if (!Array.isArray(msg.points) || msg.points.length < 1 || msg.points.length > RULES.maxPointsPerBatch) {
      throw new GameError("INVALID_INPUT", "点数が不正です");
    }
    const points: [number, number][] = [];
    for (const pt of msg.points) {
      if (!Array.isArray(pt) || pt.length !== 2) throw new GameError("INVALID_INPUT", "座標が不正です");
      const [x, y] = pt;
      if (typeof x !== "number" || typeof y !== "number" || !(x >= 0 && x <= 1 && y >= 0 && y <= 1)) {
        throw new GameError("INVALID_INPUT", "座標が範囲外です");
      }
      points.push([Math.round(x * 10000) / 10000, Math.round(y * 10000) / 10000]);
    }
    this.appendDraw(r, p.id, {
      kind: "stroke",
      strokeId: msg.strokeId,
      tool: msg.tool,
      color: msg.tool === "eraser" ? "#ffffff" : msg.color.toLowerCase(),
      width: Math.round(msg.width * 10) / 10,
      points,
    });
  }

  private clearCanvas(p: PlayerState, roundId: unknown, now: number) {
    const r = this.requireDrawing(p, roundId, now);
    this.appendDraw(r, p.id, { kind: "clear" });
  }

  private appendDraw(r: RoundState, drawerId: string, payload: DrawPayload) {
    const event: DrawEventView = { drawSeq: this.drawLog.length + 1, payload };
    this.drawLog.push(event);
    this.send({ kind: "except", playerId: drawerId }, { type: "draw_event", roundId: r.roundId, event });
  }

  // ======================= 公開 DTO =======================

  roundPublic(): RoundPublic | null {
    const r = this.state.round;
    if (!r) return null;
    return {
      roundId: r.roundId,
      number: r.number,
      drawerId: r.drawerId,
      startedAt: r.startedAt,
      prepareDeadline: r.prepareDeadline,
      marketDeadline: r.marketDeadline,
      drawDeadline: r.drawDeadline,
      judgeDeadline: r.judgeDeadline,
      resultDeadline: r.resultDeadline,
    };
  }

  roomPublic(): RoomPublic {
    const s = this.state;
    const players: PlayerPublic[] = [...s.players]
      .sort((a, b) => a.seat - b.seat)
      .map((p) => ({
        id: p.id,
        nickname: p.nickname,
        seat: p.seat,
        isHost: p.id === s.hostId,
        connected: p.connected,
        eliminated: p.eliminated,
        settledCash: p.settledCash,
      }));
    return {
      code: s.code,
      status: s.status,
      hostId: s.hostId,
      players,
      roundIndex: s.round?.number ?? 0,
      totalRounds: s.status === "LOBBY" ? s.players.length : s.drawOrder.length,
      round: this.roundPublic(),
    };
  }

  marketPublic(): MarketPublic | null {
    const r = this.state.round;
    if (!r) return null;
    const stocks: StockPublic[] = [...r.stocks]
      .sort((a, b) => a.listingSeq - b.listingSeq)
      .map((st) => ({
        id: st.id,
        label: st.label,
        listingSeq: st.listingSeq,
        listedAt: st.listedAt,
        listedByName: this.player(st.listedBy)?.nickname ?? "?",
        initial: st.initial,
        netShares: st.q,
        price: priceAt(st.q),
        closePrice: st.closePrice,
        history: st.history,
      }));
    return {
      roundId: r.roundId,
      version: r.marketVersion,
      closed: this.state.status !== "ACTIVE",
      stocks,
    };
  }

  meView(playerId: string): MeView {
    const p = this.player(playerId);
    const r = this.state.round;
    const holdings = r?.holdings[playerId] ?? {};
    return {
      playerId,
      cash: p?.cash ?? 0,
      holdings: Object.entries(holdings).map(([stockId, h]) => ({ stockId, qty: h.qty, cost: h.cost })),
      listingsThisRound: r?.listingsBy[playerId] ?? 0,
      openingCash: r?.startCash[playerId] ?? p?.cash ?? 0,
      realizedByStock: { ...(r?.accounts?.[playerId]?.realizedByStock ?? {}) },
      listingFees: r?.accounts?.[playerId]?.listingFees ?? 0,
      drawerReward: r?.accounts?.[playerId]?.drawerReward ?? 0,
      marketVersion: r?.marketVersion ?? 0,
    };
  }

  snapshotFor(playerId: string, afterDrawSeq = 0): ServerPayload {
    const s = this.state;
    const r = s.round;
    const isDrawer = !!r && r.drawerId === playerId;
    const inRound = ACTIVE_PHASES.includes(s.status);
    return {
      type: "snapshot",
      room: this.roomPublic(),
      market: this.marketPublic(),
      me: this.meView(playerId),
      prompt: isDrawer && inRound ? r!.prompt : null,
      judgment:
        isDrawer && s.status === "JUDGING"
          ? { roundId: r!.roundId, stocks: this.judgmentStocks(), deadline: r!.judgeDeadline! }
          : null,
      lastResult: s.status === "ROUND_RESULT" || s.status === "FINISHED" ? s.lastResult : null,
      ranking: s.ranking,
      leaderboard: this.leaderboardVisibleTo(playerId) ? this.leaderboard() : null,
      draws: this.drawLog.filter((d) => d.drawSeq > afterDrawSeq),
    };
  }

  private account(playerId: string): RoundAccount {
    const r = this.state.round!;
    r.accounts ??= {};
    return (r.accounts[playerId] ??= { realizedByStock: {}, listingFees: 0, drawerReward: 0 });
  }

  private addRealized(playerId: string, stockId: string, amount: number) {
    const a = this.account(playerId);
    a.realizedByStock[stockId] = (a.realizedByStock[stockId] ?? 0) + amount;
  }

  /** 4.8節：全員の評価総資産・ラウンド損益・累計損益（同じ市場バージョンの価格で計算） */
  leaderboard(): Leaderboard {
    const s = this.state;
    const r = s.round;
    const prices: Record<string, number> = {};
    for (const st of r?.stocks ?? []) prices[st.id] = st.closePrice ?? priceAt(st.q);
    const rows = s.players.map((p) => {
      const me = this.meView(p.id);
      const acc = computeAccount(me, prices);
      return { p, acc };
    });
    return {
      roundId: r?.roundId ?? null,
      marketVersion: r?.marketVersion ?? 0,
      final: s.status === "ROUND_RESULT" || s.status === "FINISHED",
      entries: rankBy(rows, (x) => x.acc.totalAssets).map(({ item: { p, acc }, rank }) => ({
        playerId: p.id,
        nickname: p.nickname,
        rank,
        totalAssets: acc.totalAssets,
        roundPnl: acc.roundPnl,
        cumulativePnl: acc.cumulativePnl,
        isDrawer: r?.drawerId === p.id,
        eliminated: p.eliminated,
      })),
    };
  }

  /** 判定中は全員に非表示。プレイ中は描画担当者に送らない（不正判定の抑制）。精算後は全員 */
  leaderboardVisibleTo(playerId: string): boolean {
    const s = this.state;
    if (s.status === "LOBBY" || s.status === "JUDGING" || s.status === "SETTLING") return false;
    if (s.status === "ROUND_RESULT" || s.status === "FINISHED") return true;
    return s.round?.drawerId !== playerId;
  }

  private broadcastLeaderboard() {
    const s = this.state;
    if (s.status === "LOBBY" || s.status === "JUDGING" || s.status === "SETTLING") return;
    const msg: ServerPayload = { type: "leaderboard_update", leaderboard: this.leaderboard() };
    if (s.status === "ROUND_RESULT" || s.status === "FINISHED" || !s.round) this.send(ALL, msg);
    else this.send({ kind: "except", playerId: s.round.drawerId }, msg);
  }

  private broadcastRoom() {
    this.send(ALL, { type: "room_state", room: this.roomPublic() });
  }

  private broadcastMarket() {
    const m = this.marketPublic();
    if (m) this.send(ALL, { type: "market_update", market: m });
  }
}

function isIntIn(x: unknown, min: number, max: number): x is number {
  return typeof x === "number" && Number.isInteger(x) && x >= min && x <= max;
}

function labelProblemMessage(problem: string): string {
  switch (problem) {
    case "EMPTY":
      return "空の名前は登録できません";
    case "TOO_LONG":
      return `${RULES.maxLabelLength}文字以内で入力してください`;
    default:
      return "使用できない文字が含まれています";
  }
}
