import { beforeEach, describe, expect, it } from "vitest";
import type { ClientMessage, OrderResult, ServerPayload } from "../shared/protocol";
import { RULES } from "../shared/rules";
import { computeAccount } from "../shared/pnl";
import { Game } from "./game";

const YEN = 100;
/** 描画時間・市場閉鎖時刻（ラウンド開始からの ms） */
const DRAW = RULES.drawMs;
const CLOSE = RULES.drawMs - RULES.marketCloseBeforeEndMs;

function seeded(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed / 2 ** 31;
  };
}

class Harness {
  game: Game;
  now = 1_000_000;
  ids = 0;
  ordersSeq = 0;
  inbox: Record<string, ServerPayload[]> = {};
  players: string[] = [];

  constructor(n = 3) {
    this.game = Game.create("ABCDEF", { random: seeded(42), newId: () => `id${++this.ids}` }, this.now);
    for (let i = 0; i < n; i++) {
      const r = this.game.join(`P${i}`, `hash${i}`, this.now);
      if (!r.ok) throw new Error(r.message);
      this.players.push(r.playerId);
      this.game.setConnected(r.playerId, true, this.now);
    }
    this.flush();
  }

  flush() {
    for (const o of this.game.takeOutbox()) {
      for (const pid of this.players) {
        const hit =
          o.to.kind === "all" ||
          (o.to.kind === "only" && o.to.playerId === pid) ||
          (o.to.kind === "except" && o.to.playerId !== pid);
        if (hit) (this.inbox[pid] ??= []).push(o.msg);
      }
    }
  }

  send(pid: string, msg: ClientMessage) {
    this.game.handle(pid, msg, this.now);
    this.flush();
  }

  advance(ms: number) {
    this.now += ms;
    this.game.tick(this.now);
    this.flush();
  }

  last<T extends ServerPayload["type"]>(pid: string, type: T): Extract<ServerPayload, { type: T }> | undefined {
    const box = this.inbox[pid] ?? [];
    for (let i = box.length - 1; i >= 0; i--) if (box[i].type === type) return box[i] as Extract<ServerPayload, { type: T }>;
    return undefined;
  }

  get round() {
    return this.game.state.round!;
  }
  get drawer() {
    return this.round.drawerId;
  }
  get investors() {
    return this.players.filter((p) => p !== this.drawer);
  }
  cash(pid: string) {
    return this.game.player(pid)!.cash;
  }
  stock(label: string) {
    return this.round.stocks.find((s) => s.label === label)!;
  }

  start(initial: string[] = []) {
    this.send(this.players[0], { type: "start_game" });
    this.send(this.drawer, { type: "set_initial_stocks", roundId: this.round.roundId, labels: initial });
  }

  buy(pid: string, label: string, qty: number, limitTotal = 10_000_000): OrderResult {
    const orderId = `o${++this.ordersSeq}`;
    this.send(pid, { type: "trade", orderId, roundId: this.round.roundId, stockId: this.stock(label).id, side: "buy", qty, limitTotal });
    return this.last(pid, "trade_result")!.result;
  }

  sell(pid: string, label: string, qty: number, limitTotal = 0): OrderResult {
    const orderId = `o${++this.ordersSeq}`;
    this.send(pid, { type: "trade", orderId, roundId: this.round.roundId, stockId: this.stock(label).id, side: "sell", qty, limitTotal });
    return this.last(pid, "trade_result")!.result;
  }

  list(pid: string, label: string, qty: number, limitTotal = 10_000_000): OrderResult {
    const orderId = `o${++this.ordersSeq}`;
    this.send(pid, { type: "create_stock", orderId, roundId: this.round.roundId, label, qty, limitTotal });
    return this.last(pid, "trade_result")!.result;
  }

  judge(pid: string, labels: string[], roundId = this.round.roundId) {
    this.send(pid, { type: "submit_judgment", roundId, selectedStockIds: labels.map((l) => this.stock(l).id) });
  }
}

describe("ロビーと開始", () => {
  it("2 人未満では開始できない・ホスト以外は開始できない", () => {
    const h = new Harness(1);
    h.send(h.players[0], { type: "start_game" });
    expect(h.last(h.players[0], "error")?.code).toBe("INVALID_INPUT");
    const h3 = new Harness(3);
    h3.send(h3.players[1], { type: "start_game" });
    expect(h3.last(h3.players[1], "error")?.code).toBe("FORBIDDEN");
  });

  it("開始後は新規参加不可、同名不可、7 人目は満員", () => {
    const h = new Harness(6);
    expect(h.game.join("P0", "x", h.now)).toMatchObject({ ok: false, code: "ROOM_FULL" });
    const h2 = new Harness(3);
    expect(h2.game.join("ｐ0", "x", h2.now)).toMatchObject({ ok: false, code: "NAME_TAKEN" });
    h2.start();
    expect(h2.game.join("Z", "y", h2.now)).toMatchObject({ ok: false, code: "GAME_STARTED" });
  });

  it("お題は担当者にだけ届き、公開 DTO に含まれない", () => {
    const h = new Harness(3);
    h.send(h.players[0], { type: "start_game" });
    const prompt = h.round.prompt;
    expect(h.last(h.drawer, "private_prompt")?.prompt).toBe(prompt);
    for (const inv of h.investors) {
      expect(h.last(inv, "private_prompt")).toBeUndefined();
      const snap = h.game.snapshotFor(inv);
      expect(JSON.stringify(snap)).not.toContain(prompt);
      expect(JSON.stringify(h.inbox[inv])).not.toContain(prompt);
    }
    expect(JSON.stringify(h.inbox)).not.toContain("hash0");
  });
});

describe("1 ラウンドの流れ", () => {
  let h: Harness;
  beforeEach(() => {
    h = new Harness(3);
    h.start(["スマホ", "ケーキ"]);
  });

  it("初期銘柄は 20円・登録順に上場、市場は 110 秒で閉鎖、描画は 120 秒まで", () => {
    expect(CLOSE).toBe(110_000);
    expect(DRAW).toBe(120_000);
    expect(h.game.state.status).toBe("ACTIVE");
    expect(h.round.stocks.map((s) => [s.label, s.listingSeq])).toEqual([["スマホ", 1], ["ケーキ", 2]]);
    const [a] = h.investors;
    h.advance(CLOSE - 1);
    expect(h.buy(a, "スマホ", 1).ok).toBe(true);
    h.advance(1);
    expect(h.game.state.status).toBe("DRAW_ONLY");
    expect(h.buy(a, "スマホ", 1)).toMatchObject({ ok: false, code: "ROUND_CLOSED" });
    expect(h.list(a, "スマートフォン", 0)).toMatchObject({ ok: false, code: "ROUND_CLOSED" });
    h.send(h.drawer, { type: "draw_batch", roundId: h.round.roundId, strokeId: "s1", tool: "pen", color: "#222222", width: 4, points: [[0.1, 0.1]] });
    expect(h.last(a, "draw_event")?.event.drawSeq).toBe(1);
    h.advance(RULES.marketCloseBeforeEndMs);
    expect(h.game.state.status).toBe("JUDGING");
    h.send(h.drawer, { type: "draw_batch", roundId: h.round.roundId, strokeId: "s2", tool: "pen", color: "#222222", width: 4, points: [[0.1, 0.1]] });
    expect(h.last(h.drawer, "error")?.code).toBe("ROUND_CLOSED");
    expect(h.last(h.drawer, "judgment_request")?.stocks.map((s) => s.label)).toEqual(["スマホ", "ケーキ"]);
  });

  it("スマホ／スマートフォンを両方選ぶと先発のスマホだけが正解。精算・報酬・引継ぎ", () => {
    const [a, b] = h.investors;
    // A：スマホを 10 株（20+30+…+110 = 650円）
    expect(h.buy(a, "スマホ", 10)).toMatchObject({ ok: true, amount: 650 * YEN });
    // B：スマートフォンを上場して 5 株同時購入（手数料 30 + 20..60 の 200 = 230円）
    expect(h.list(b, "スマートフォン", 5)).toMatchObject({ ok: true, fee: 30 * YEN, amount: 200 * YEN });
    // B：スマホを 5 株（上限なし：120+130+140+150+160 = 700円）
    expect(h.buy(b, "スマホ", 5)).toMatchObject({ ok: true, amount: 700 * YEN });
    expect(h.stock("スマートフォン").listingSeq).toBe(3);
    h.advance(CLOSE);
    expect(h.stock("スマホ").closePrice).toBe(170 * YEN);
    h.advance(RULES.marketCloseBeforeEndMs);
    h.judge(h.drawer, ["スマートフォン", "スマホ"]);
    const res = h.game.state.lastResult!;
    expect(res.winningStockId).toBe(h.stock("スマホ").id);
    expect(res.selectedStockIds).toEqual([h.stock("スマホ").id, h.stock("スマートフォン").id]);
    expect(res.settlePrice).toBe(255 * YEN); // 1.5 × 170円
    // A：10 × 255 = 2,550円 受取
    expect(h.cash(a)).toBe(1000 * YEN - 650 * YEN + 2550 * YEN);
    // B：スマホ 5 × 255 = 1,275円、スマートフォン株は 0円
    expect(h.cash(b)).toBe(1000 * YEN - 230 * YEN - 700 * YEN + 1275 * YEN);
    // 報酬：1 人目の描画担当なので 正解株の終値 170円 × 4 株分 = 680円
    expect(h.cash(h.drawer)).toBe(1000 * YEN + 680 * YEN);
    expect(res.players.find((p) => p.playerId === h.drawer)?.reward).toBe(680 * YEN);
    expect(h.game.state.status).toBe("ROUND_RESULT");
    expect(h.round.holdings).toEqual({});
    // 判定の再送で二重精算しない
    h.judge(h.drawer, ["スマホ"]);
    expect(h.cash(a)).toBe(1000 * YEN - 650 * YEN + 2550 * YEN);
    // 次ラウンドへ残高引継ぎ
    const before = h.cash(a);
    h.advance(RULES.resultMs);
    expect(h.game.state.status).toBe("PREPARING");
    expect(h.round.number).toBe(2);
    expect(h.cash(a)).toBe(before);
  });

  it("正解なし（空集合）なら全銘柄 0円、報酬 0", () => {
    const [a] = h.investors;
    h.buy(a, "ケーキ", 3);
    h.advance(DRAW);
    h.judge(h.drawer, []);
    expect(h.game.state.lastResult!.winningStockId).toBeNull();
    expect(h.cash(a)).toBe(1000 * YEN - 90 * YEN); // 20+30+40
    expect(h.cash(h.drawer)).toBe(1000 * YEN);
    expect(h.game.state.lastResult!.players.find((p) => p.playerId === h.drawer)?.reward).toBe(0);
  });

  it("他人による判定・別ラウンド ID・他ラウンドの銘柄は拒否", () => {
    const [a] = h.investors;
    h.advance(DRAW);
    h.judge(a, ["スマホ"]);
    expect(h.last(a, "error")?.code).toBe("FORBIDDEN");
    h.judge(h.drawer, ["スマホ"], "old-round");
    expect(h.last(h.drawer, "error")?.code).toBe("STALE_ROUND");
    h.send(h.drawer, { type: "submit_judgment", roundId: h.round.roundId, selectedStockIds: ["nope"] });
    expect(h.last(h.drawer, "error")?.code).toBe("UNKNOWN_STOCK");
    expect(h.game.state.status).toBe("JUDGING");
  });

  it("初期銘柄はゲーム中の上場より優先される", () => {
    const [a] = h.investors;
    h.list(a, "スマートフォン", 0);
    h.advance(DRAW);
    h.judge(h.drawer, ["スマートフォン", "スマホ"]);
    expect(h.game.state.lastResult!.winningStockId).toBe(h.stock("スマホ").id);
  });

  it("描画担当者は売買・上場できない", () => {
    expect(h.buy(h.drawer, "スマホ", 1)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(h.list(h.drawer, "ねこ", 0)).toMatchObject({ ok: false, code: "FORBIDDEN" });
  });
});

describe("取引", () => {
  let h: Harness;
  beforeEach(() => {
    h = new Harness(3);
    h.start(["ねこ"]);
  });

  it("同じ注文 ID の再送は同じ結果を返し、二重に約定しない", () => {
    const [a] = h.investors;
    const msg: ClientMessage = { type: "trade", orderId: "dup", roundId: h.round.roundId, stockId: h.stock("ねこ").id, side: "buy", qty: 2, limitTotal: 10_000 };
    h.send(a, msg);
    const first = h.last(a, "trade_result")!.result;
    h.send(a, msg);
    expect(h.last(a, "trade_result")!.result).toEqual(first);
    expect(h.stock("ねこ").q).toBe(2);
    expect(h.cash(a)).toBe(1000 * YEN - 50 * YEN); // 20+30
  });

  it("許容金額超過は PRICE_MOVED で約定しない", () => {
    const [a, b] = h.investors;
    h.buy(b, "ねこ", 1);
    expect(h.buy(a, "ねこ", 1, 20 * YEN)).toMatchObject({ ok: false, code: "PRICE_MOVED" });
    expect(h.cash(a)).toBe(1000 * YEN);
    h.buy(a, "ねこ", 2);
    // q=3 から 2 株売却：40+30 = 70円 < 下限 80円
    expect(h.sell(a, "ねこ", 2, 80 * YEN)).toMatchObject({ ok: false, code: "PRICE_MOVED" });
  });

  it("残高不足・保有不足・数量上限", () => {
    const [a] = h.investors;
    expect(h.sell(a, "ねこ", 1)).toMatchObject({ ok: false, code: "INSUFFICIENT_SHARES" });
    expect(h.game.meView(a).holdings).toEqual([]);
    expect(h.buy(a, "ねこ", 11)).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    h.game.player(a)!.cash = 50 * YEN;
    expect(h.buy(a, "ねこ", 5)).toMatchObject({ ok: false, code: "INSUFFICIENT_FUNDS" });
  });

  it("一部売却は平均取得原価で比例配分、最終売却で原価 0", () => {
    const [a] = h.investors;
    h.buy(a, "ねこ", 3); // 20+30+40 = 90円
    h.sell(a, "ねこ", 1); // 40円、原価 30円を配分
    expect(h.game.meView(a).holdings[0]).toEqual({ stockId: h.stock("ねこ").id, qty: 2, cost: 60 * YEN });
    h.sell(a, "ねこ", 2);
    expect(h.game.meView(a).holdings).toEqual([]);
    expect(h.cash(a)).toBe(1000 * YEN);
  });

  it("誤答株でも途中売却の利益は保持される", () => {
    const [a, b] = h.investors;
    h.buy(a, "ねこ", 5); // 20+30+40+50+60 = 200円
    h.buy(b, "ねこ", 8); // 70+80+…+140 = 840円
    h.sell(a, "ねこ", 5); // 140+130+120+110+100 = 600円
    h.advance(DRAW);
    h.judge(h.drawer, []);
    expect(h.cash(a)).toBe(1400 * YEN);
  });
});

describe("自由上場", () => {
  let h: Harness;
  beforeEach(() => {
    h = new Harness(3);
    h.start(["ねこ"]);
  });

  it("30円 徴収、既存銘柄の価格は不変、上場連番は一意", () => {
    const [a, b] = h.investors;
    h.buy(a, "ねこ", 4);
    const p = h.game.marketPublic()!.stocks[0].price;
    expect(h.list(a, "いぬ", 0)).toMatchObject({ ok: true, fee: 30 * YEN, amount: 0 });
    expect(h.cash(a)).toBe(1000 * YEN - 140 * YEN - 30 * YEN); // 20+30+40+50、手数料 30
    h.list(b, "うさぎ", 0);
    expect(h.game.marketPublic()!.stocks.map((s) => s.listingSeq)).toEqual([1, 2, 3]);
    expect(h.game.marketPublic()!.stocks[0].price).toBe(p);
  });

  it("同時購入は公開前に完了している（最初の market_update で既に約定後価格）", () => {
    const [a, b] = h.investors;
    h.inbox[b] = [];
    h.list(a, "いぬ", 3);
    const updates = h.inbox[b].filter((m) => m.type === "market_update");
    expect(updates).toHaveLength(1);
    const inu = (updates[0] as Extract<ServerPayload, { type: "market_update" }>).market.stocks.find((s) => s.label === "いぬ")!;
    expect(inu.price).toBe(50 * YEN); // 20 + 10 × 3
  });

  it("表記ゆれの重複は無料で拒否し既存銘柄へ案内", () => {
    const [a] = h.investors;
    expect(h.list(a, "ﾈｺ", 3)).toMatchObject({ ok: false, code: "DUPLICATE_STOCK", existingStockId: h.stock("ねこ").id });
    expect(h.cash(a)).toBe(1000 * YEN);
    expect(h.round.stocks).toHaveLength(1);
  });

  it("資金不足なら手数料も含め全取消", () => {
    const [a] = h.investors;
    h.game.player(a)!.cash = 20 * YEN;
    expect(h.list(a, "いぬ", 2)).toMatchObject({ ok: false, code: "INSUFFICIENT_FUNDS" });
    expect(h.cash(a)).toBe(20 * YEN);
    expect(h.round.stocks).toHaveLength(1);
    expect(h.round.nextListingSeq).toBe(2);
  });

  it("1 人 3 銘柄・登録間隔 2 秒", () => {
    const [a] = h.investors;
    expect(h.list(a, "a1", 0).ok).toBe(true);
    expect(h.list(a, "a2", 0)).toMatchObject({ ok: false, code: "RATE_LIMIT" });
    h.advance(2000);
    expect(h.list(a, "a2", 0).ok).toBe(true);
    h.advance(2000);
    expect(h.list(a, "a3", 0).ok).toBe(true);
    h.advance(2000);
    expect(h.list(a, "a4", 0)).toMatchObject({ ok: false, code: "LISTING_LIMIT" });
  });
});

describe("例外系の進行", () => {
  it("判定タイムアウトはラウンド無効・開始時残高へ復元", () => {
    const h = new Harness(3);
    h.start(["ねこ"]);
    const [a] = h.investors;
    h.buy(a, "ねこ", 5);
    h.advance(DRAW + RULES.judgeMs);
    expect(h.game.state.lastResult!.aborted).toBe("JUDGE_TIMEOUT");
    expect(h.cash(a)).toBe(1000 * YEN);
  });

  it("描画担当が 10 秒以内に復帰しなければラウンド中止・ロールバック", () => {
    const h = new Harness(3);
    h.start(["ねこ"]);
    const [a] = h.investors;
    h.buy(a, "ねこ", 5);
    h.game.setConnected(h.drawer, false, h.now);
    h.advance(9_000);
    expect(h.game.state.status).toBe("ACTIVE");
    h.advance(1_000);
    expect(h.game.state.lastResult!.aborted).toBe("DRAWER_LEFT");
    expect(h.cash(a)).toBe(1000 * YEN);
  });

  it("復帰すれば継続", () => {
    const h = new Harness(3);
    h.start(["ねこ"]);
    h.game.setConnected(h.drawer, false, h.now);
    h.advance(5_000);
    h.game.setConnected(h.drawer, true, h.now);
    h.advance(6_000);
    expect(h.game.state.status).toBe("ACTIVE");
  });

  it("準備時間切れなら初期銘柄なしで開始、銘柄がなければ正解なしで自動精算", () => {
    const h = new Harness(3);
    h.send(h.players[0], { type: "start_game" });
    h.advance(RULES.prepareMs);
    expect(h.game.state.status).toBe("ACTIVE");
    h.advance(DRAW);
    expect(h.game.state.status).toBe("ROUND_RESULT");
    expect(h.game.state.lastResult!.winningStockId).toBeNull();
  });

  it("破産者は以降プレイ不可・担当スキップ、残り 1 人で終了", () => {
    const h = new Harness(3);
    h.start(["ねこ", "いぬ"]);
    const [a, b] = h.investors;
    const drawer1 = h.drawer;
    h.game.player(a)!.cash = RULES.initialPrice;
    h.buy(a, "ねこ", 1);
    h.game.player(b)!.cash = RULES.initialPrice;
    h.buy(b, "いぬ", 1);
    h.advance(DRAW);
    h.judge(h.drawer, []);
    expect(h.game.player(a)!.eliminated).toBe(true);
    expect(h.game.player(b)!.eliminated).toBe(true);
    h.advance(RULES.resultMs);
    expect(h.game.state.status).toBe("FINISHED");
    expect(h.game.state.ranking![0]).toMatchObject({ playerId: drawer1, rank: 1 });
    expect(h.game.state.ranking![1].rank).toBe(2);
    expect(h.game.state.ranking![2].rank).toBe(2); // 同額は同順位
  });

  it("全員が 1 回ずつ描いたら終了し、再戦でロビーへ戻る", () => {
    const h = new Harness(3);
    h.send(h.players[0], { type: "start_game" });
    const drawers = new Set<string>();
    for (let i = 0; i < 3; i++) {
      drawers.add(h.drawer);
      h.send(h.drawer, { type: "set_initial_stocks", roundId: h.round.roundId, labels: [] });
      h.advance(DRAW + RULES.resultMs);
    }
    expect(drawers.size).toBe(3);
    expect(h.game.state.status).toBe("FINISHED");
    h.send(h.players[0], { type: "rematch" });
    expect(h.game.state.status).toBe("LOBBY");
  });
});

describe("2 人プレイ", () => {
  it("2 人で開始でき、交互に 1 回ずつ描いて 2 ラウンドで終了する", () => {
    const h = new Harness(2);
    h.send(h.players[0], { type: "start_game" });
    expect(h.game.state.status).toBe("PREPARING");
    const drawers: string[] = [];
    for (let i = 0; i < 2; i++) {
      drawers.push(h.drawer);
      h.send(h.drawer, { type: "set_initial_stocks", roundId: h.round.roundId, labels: ["ねこ"] });
      const [inv] = h.investors;
      expect(h.investors).toHaveLength(1);
      expect(h.buy(inv, "ねこ", 2)).toMatchObject({ ok: true, amount: 50 * YEN });
      h.advance(DRAW);
      h.judge(h.drawer, ["ねこ"]);
      // 描画報酬：終値 40円 × （1 人目 4 株分／2 人目 5 株分）
      expect(h.game.state.lastResult!.players.find((p) => p.playerId === h.drawer)?.reward).toBe(40 * YEN * (4 + i));
      h.advance(RULES.resultMs);
    }
    expect(new Set(drawers).size).toBe(2);
    expect(h.game.state.status).toBe("FINISHED");
  });
});

describe("損益表・ライブランキング（4.7・4.8節）", () => {
  const acct = (h: Harness, pid: string) => {
    const prices: Record<string, number> = {};
    for (const s of h.game.marketPublic()?.stocks ?? []) prices[s.id] = s.closePrice ?? s.price;
    return computeAccount(h.game.meView(pid), prices);
  };
  const entry = (h: Harness, pid: string) => h.game.leaderboard().entries.find((e) => e.playerId === pid)!;

  it("部分売却・上場手数料・精算・報酬を反映し、総資産差分と内訳が一致する", () => {
    const h = new Harness(3);
    h.start(["ねこ", "いぬ"]);
    const [a, b] = h.investors;
    h.buy(a, "ねこ", 4); // 20+30+40+50 = 140円
    h.buy(b, "ねこ", 2);
    h.sell(a, "ねこ", 2); // 70+60 = 130円、原価 70円 → 確定 +60円
    h.list(a, "うさぎ", 2); // 手数料 30 + 50
    h.buy(a, "いぬ", 1);
    let acc = acct(h, a);
    expect(acc.realized).toBe(60 * YEN);
    expect(acc.listingFees).toBe(30 * YEN);
    expect(acc.roundPnl).toBe(acc.realized + acc.unrealized - acc.listingFees + acc.drawerReward);
    expect(acc.roundPnl).toBe(acc.totalAssets - 1000 * YEN);
    h.advance(DRAW);
    h.judge(h.drawer, ["ねこ"]);
    acc = acct(h, a);
    expect(acc.unrealized).toBe(0);
    expect(acc.totalAssets).toBe(h.cash(a));
    expect(acc.roundPnl).toBe(acc.realized - acc.listingFees);
    expect(acc.rows.map((r) => r.stockId).sort()).toEqual([h.stock("ねこ").id, h.stock("いぬ").id, h.stock("うさぎ").id].sort());
    const d = acct(h, h.drawer);
    expect(d.drawerReward).toBeGreaterThan(0);
    expect(d.roundPnl).toBe(d.drawerReward);
  });

  it("他人の取引で価格が動くと、取引していない保有者の評価額も更新される", () => {
    const h = new Harness(3);
    h.start(["ねこ"]);
    const [a, b] = h.investors;
    h.buy(a, "ねこ", 1);
    const before = entry(h, a).totalAssets;
    h.inbox[a] = [];
    h.buy(b, "ねこ", 5);
    expect(entry(h, a).totalAssets).toBe(before + 5 * RULES.priceStep);
    const lb = h.last(a, "leaderboard_update")!.leaderboard;
    expect(lb.entries.find((e) => e.playerId === a)!.totalAssets).toBe(before + 5 * RULES.priceStep);
    expect(lb.marketVersion).toBe(h.round.marketVersion);
  });

  it("描画担当にはプレイ中・判定中に配信せず、精算後は全員へ配信", () => {
    const h = new Harness(3);
    h.start(["ねこ"]);
    const [a] = h.investors;
    h.buy(a, "ねこ", 1);
    expect(h.last(h.drawer, "leaderboard_update")).toBeUndefined();
    expect(h.last(a, "leaderboard_update")).toBeDefined();
    expect((h.game.snapshotFor(h.drawer) as { leaderboard: unknown }).leaderboard).toBeNull();
    h.advance(DRAW);
    expect(h.game.state.status).toBe("JUDGING");
    expect((h.game.snapshotFor(a) as { leaderboard: unknown }).leaderboard).toBeNull();
    h.inbox[a] = [];
    h.judge(h.drawer, ["ねこ"]);
    expect(h.last(h.drawer, "leaderboard_update")?.leaderboard.final).toBe(true);
    expect(h.last(a, "leaderboard_update")?.leaderboard.final).toBe(true);
  });

  it("公開ランキングに他人の銘柄別保有・原価・現金は含まれない", () => {
    const h = new Harness(3);
    h.start(["ねこ"]);
    h.buy(h.investors[0], "ねこ", 3);
    const keys = new Set(h.game.leaderboard().entries.flatMap((e) => Object.keys(e)));
    expect([...keys].sort()).toEqual(["cumulativePnl", "eliminated", "isDrawer", "nickname", "playerId", "rank", "roundPnl", "totalAssets"]);
  });

  it("ラウンド無効時は損益もリセット、次ラウンドの開始時現金は引継ぎ後の残高", () => {
    const h = new Harness(3);
    h.start(["ねこ"]);
    const [a] = h.investors;
    h.list(a, "いぬ", 1);
    h.advance(DRAW + RULES.judgeMs);
    expect(acct(h, a).listingFees).toBe(0);
    expect(acct(h, a).roundPnl).toBe(0);
    h.advance(RULES.resultMs);
    expect(h.game.meView(a).openingCash).toBe(h.cash(a));
  });
});
