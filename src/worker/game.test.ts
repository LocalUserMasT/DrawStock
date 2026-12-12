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

  buy(pid: string, label: string, qty: number): OrderResult {
    const orderId = `o${++this.ordersSeq}`;
    this.send(pid, { type: "trade", orderId, roundId: this.round.roundId, stockId: this.stock(label).id, side: "buy", qty });
    return this.last(pid, "trade_result")!.result;
  }

  sell(pid: string, label: string, qty: number): OrderResult {
    const orderId = `o${++this.ordersSeq}`;
    this.send(pid, { type: "trade", orderId, roundId: this.round.roundId, stockId: this.stock(label).id, side: "sell", qty });
    return this.last(pid, "trade_result")!.result;
  }

  list(pid: string, label: string, qty = 0): OrderResult {
    const orderId = `o${++this.ordersSeq}`;
    this.send(pid, { type: "create_stock", orderId, roundId: this.round.roundId, label, qty });
    return this.last(pid, "trade_result")!.result;
  }

  judge(pid: string, labels: string[], roundId = this.round.roundId, dobon: string | null = null) {
    this.send(pid, {
      type: "submit_judgment",
      roundId,
      selectedStockIds: labels.map((l) => this.stock(l).id),
      dobonStockId: dobon === null ? null : this.stock(dobon).id,
    });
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

  it("初期銘柄は 20円・登録順に上場、回答時間 120 秒の終了まで描画と売買が続き、終了と同時に判定へ", () => {
    expect(CLOSE).toBe(120_000);
    expect(DRAW).toBe(120_000);
    expect(h.game.state.status).toBe("ACTIVE");
    expect(h.round.stocks.map((s) => [s.label, s.listingSeq])).toEqual([["スマホ", 1], ["ケーキ", 2]]);
    const [a] = h.investors;
    h.advance(DRAW - 1);
    // 終了直前まで売買・上場・描画ができる
    expect(h.buy(a, "スマホ", 1).ok).toBe(true);
    expect(h.list(a, "スマートフォン").ok).toBe(true);
    h.send(h.drawer, { type: "draw_batch", roundId: h.round.roundId, strokeId: "s1", tool: "pen", color: "#222222", width: 4, points: [[0.1, 0.1]] });
    expect(h.last(a, "draw_event")?.event.drawSeq).toBe(1);
    h.advance(1);
    // 終了と同時に締切価格を固定して判定へ（描画のみの時間はない）
    expect(h.game.state.status).toBe("JUDGING");
    expect(h.stock("スマホ").closePrice).toBe(30 * YEN);
    expect(h.buy(a, "スマホ", 1)).toMatchObject({ ok: false, code: "ROUND_CLOSED" });
    expect(h.list(a, "ぶどう")).toMatchObject({ ok: false, code: "ROUND_CLOSED" });
    h.send(h.drawer, { type: "draw_batch", roundId: h.round.roundId, strokeId: "s2", tool: "pen", color: "#222222", width: 4, points: [[0.1, 0.1]] });
    expect(h.last(h.drawer, "error")?.code).toBe("ROUND_CLOSED");
    expect(h.last(h.drawer, "judgment_request")?.stocks.map((s) => s.label)).toEqual(["スマホ", "ケーキ", "スマートフォン"]);
  });

  it("スマホ／スマートフォンを両方選ぶと先発のスマホだけが正解。精算・報酬・引継ぎ", () => {
    const [a, b] = h.investors;
    // A：スマホを 10 株（20+30+…+110 = 650円）
    expect(h.buy(a, "スマホ", 10)).toMatchObject({ ok: true, amount: 650 * YEN });
    // B：スマートフォンを上場（手数料 20円のみ・同時購入なし）
    expect(h.list(b, "スマートフォン")).toMatchObject({ ok: true, fee: 20 * YEN, amount: 0, qty: 0 });
    // B：スマホを 5 株（上限なし：120+130+140+150+160 = 700円）
    expect(h.buy(b, "スマホ", 5)).toMatchObject({ ok: true, amount: 700 * YEN });
    // B：スマートフォンを 2 株（初値 50円：50+60 = 110円。待機なしですぐ買える）
    expect(h.buy(b, "スマートフォン", 2)).toMatchObject({ ok: true, amount: 110 * YEN });
    expect(h.stock("スマートフォン").listingSeq).toBe(3);
    h.advance(CLOSE);
    expect(h.stock("スマホ").closePrice).toBe(170 * YEN);
    expect(h.stock("スマートフォン").closePrice).toBe(70 * YEN);
    h.advance(RULES.marketCloseBeforeEndMs);
    h.judge(h.drawer, ["スマートフォン", "スマホ"]);
    const res = h.game.state.lastResult!;
    expect(res.winningStockId).toBe(h.stock("スマホ").id);
    expect(res.selectedStockIds).toEqual([h.stock("スマホ").id, h.stock("スマートフォン").id]);
    expect(res.settlePrice).toBe(255 * YEN); // 1.5 × 170円
    expect(res.stockKinds[h.stock("スマートフォン").id]).toBe("synonym");
    expect(res.settleUnits[h.stock("スマートフォン").id]).toBe(70 * YEN); // 後発同義語は 1.0 倍
    // A：10 × 255 = 2,550円 受取
    expect(h.cash(a)).toBe(1000 * YEN - 650 * YEN + 2550 * YEN);
    // B：スマホ 5 × 255 = 1,275円 ＋ スマートフォン 2 × 70 = 140円
    expect(h.cash(b)).toBe(1000 * YEN - 20 * YEN - 700 * YEN - 110 * YEN + 1275 * YEN + 140 * YEN);
    expect(res.players.find((p) => p.playerId === b)?.redemption).toBe(1415 * YEN);
    // 報酬：1 人目の描画担当なので 正解株の終値 170円 × 4 株分 = 680円
    expect(h.cash(h.drawer)).toBe(1000 * YEN + 680 * YEN);
    expect(res.players.find((p) => p.playerId === h.drawer)?.reward).toBe(680 * YEN);
    expect(h.game.state.status).toBe("ROUND_RESULT");
    expect(h.round.holdings).toEqual({});
    // 判定の再送で二重精算しない
    h.judge(h.drawer, ["スマホ"]);
    expect(h.cash(a)).toBe(1000 * YEN - 650 * YEN + 2550 * YEN);
    // 次ラウンドへ残高引継ぎ（第 2 ラウンド開始時に累進課税・再分配。総額は不変）
    const total = () => h.players.reduce((sum, pid) => sum + h.cash(pid), 0);
    const before = h.cash(a);
    const totalBefore = total();
    h.advance(RULES.resultMs);
    expect(h.game.state.status).toBe("PREPARING");
    expect(h.round.number).toBe(2);
    const red = h.game.state.redistribution!;
    expect(red.roundNumber).toBe(2);
    expect(red.players.find((p) => p.playerId === a)).toMatchObject({ before, tax: 95 * YEN, bonus: 0 }); // (2,900 − 1,000) × 5%
    expect(h.cash(a)).toBe(before - 95 * YEN);
    expect(total()).toBe(totalBefore);
    expect(h.round.startCash[a]).toBe(h.cash(a));
  });

  it("正解なし（空集合）なら全銘柄 1.0 倍で精算、報酬 0", () => {
    const [a] = h.investors;
    h.buy(a, "ケーキ", 3);
    h.advance(DRAW);
    h.judge(h.drawer, []);
    expect(h.game.state.lastResult!.winningStockId).toBeNull();
    // 20+30+40 = 90円で買い、閉鎖時 50円 × 3 株 = 150円で精算
    expect(h.cash(a)).toBe(1000 * YEN - 90 * YEN + 150 * YEN);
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
    h.list(a, "スマートフォン");
    h.advance(DRAW);
    h.judge(h.drawer, ["スマートフォン", "スマホ"]);
    expect(h.game.state.lastResult!.winningStockId).toBe(h.stock("スマホ").id);
  });

  it("描画担当者は売買・上場できない", () => {
    expect(h.buy(h.drawer, "スマホ", 1)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(h.list(h.drawer, "ねこ")).toMatchObject({ ok: false, code: "FORBIDDEN" });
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
    const msg: ClientMessage = { type: "trade", orderId: "dup", roundId: h.round.roundId, stockId: h.stock("ねこ").id, side: "buy", qty: 2 };
    h.send(a, msg);
    const first = h.last(a, "trade_result")!.result;
    h.send(a, msg);
    expect(h.last(a, "trade_result")!.result).toEqual(first);
    expect(h.stock("ねこ").q).toBe(2);
    expect(h.cash(a)).toBe(1000 * YEN - 50 * YEN); // 20+30
  });

  it("注文は届いた時点の価格でそのまま約定する（価格ずれの許容額は扱わない）", () => {
    const [a, b] = h.investors;
    h.buy(b, "ねこ", 1); // 他の人の買いで 20円 → 30円
    expect(h.buy(a, "ねこ", 1)).toMatchObject({ ok: true, amount: 30 * YEN });
    // q=2 から 1 株売却：30円
    expect(h.sell(a, "ねこ", 1)).toMatchObject({ ok: true, amount: 30 * YEN });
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

  it("20円 徴収、既存銘柄の価格は不変、上場連番は一意", () => {
    const [a, b] = h.investors;
    h.buy(a, "ねこ", 4);
    const p = h.game.marketPublic()!.stocks[0].price;
    expect(h.list(a, "いぬ")).toMatchObject({ ok: true, fee: 20 * YEN, amount: 0 });
    expect(h.cash(a)).toBe(1000 * YEN - 140 * YEN - 20 * YEN); // 20+30+40+50、手数料 20
    h.list(b, "うさぎ");
    expect(h.game.marketPublic()!.stocks.map((s) => s.listingSeq)).toEqual([1, 2, 3]);
    expect(h.game.marketPublic()!.stocks[0].price).toBe(p);
  });

  it("上場は初値 50円・手数料 20円で公開し、描画担当以外の全員に上場通知を送る", () => {
    const [a, b] = h.investors;
    h.inbox[b] = [];
    h.inbox[h.drawer] = [];
    const r = h.list(a, "いぬ");
    expect(r).toMatchObject({ ok: true, qty: 0, amount: 0, fee: 20 * YEN });
    expect(h.cash(a)).toBe(980 * YEN);
    expect(h.game.meView(a).holdings).toEqual([]);
    const updates = h.inbox[b].filter((m) => m.type === "market_update");
    expect(updates).toHaveLength(1);
    const inu = (updates[0] as Extract<ServerPayload, { type: "market_update" }>).market.stocks.find((s) => s.label === "いぬ")!;
    expect(inu).toMatchObject({ price: 50 * YEN, basePrice: 50 * YEN, netShares: 0 });
    // 描画担当には送らない（描画画面だけを表示するため）
    expect((h.inbox[h.drawer] ?? []).filter((m) => m.type === "stock_listed")).toHaveLength(0);
    for (const pid of h.investors) {
      const n = (h.inbox[pid] ?? []).filter((m) => m.type === "stock_listed");
      expect(n).toHaveLength(1);
      expect(n[0]).toMatchObject({ label: "いぬ", listedBy: a, initialPrice: 50 * YEN, price: 50 * YEN, listedAt: h.now });
    }
  });

  it("上場と同時に 5 株まで購入でき、購入待機なしで誰でもすぐ買える", () => {
    const [a, b] = h.investors;
    h.inbox[b] = [];
    // 手数料 20円＋5 株（50+60+70+80+90 = 350円）
    expect(h.list(a, "いぬ", 5)).toMatchObject({ ok: true, qty: 5, amount: 350 * YEN, fee: 20 * YEN });
    expect(h.cash(a)).toBe(1000 * YEN - 370 * YEN);
    expect(h.stock("いぬ")).toMatchObject({ q: 5 });
    expect(h.game.meView(a).holdings).toEqual([expect.objectContaining({ stockId: h.stock("いぬ").id, qty: 5, cost: 350 * YEN })]);
    expect(h.game.meView(a).maxHeld[h.stock("いぬ").id]).toBe(5);
    expect(h.game.meView(a).listingFees).toBe(20 * YEN);
    // 公開時点で上場者の購入は完了している（通知の株価は 100円）
    const n = h.inbox[b].find((m) => m.type === "stock_listed") as Extract<ServerPayload, { type: "stock_listed" }>;
    expect(n.price).toBe(100 * YEN);
    // 上場直後でも、上場者も他の人もすぐ買える
    expect(h.buy(b, "いぬ", 1)).toMatchObject({ ok: true, amount: 100 * YEN });
    expect(h.buy(a, "いぬ", 1)).toMatchObject({ ok: true, amount: 110 * YEN });
    // 上場者の株も売却でき、全株売却後も銘柄は残る
    expect(h.sell(a, "いぬ", 6).ok).toBe(true);
    expect(h.round.stocks.some((s) => s.label === "いぬ")).toBe(true);
  });

  it("同時購入は 0〜5 株、資金不足なら上場ごと取り消し、閉鎖直前まで上場できる", () => {
    const [a] = h.investors;
    expect(h.list(a, "いぬ", 6)).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(h.list(a, "いぬ", -1)).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(h.cash(a)).toBe(1000 * YEN);
    expect(h.round.stocks.some((s) => s.label === "いぬ")).toBe(false);
    // 残高 380円：手数料 20円＋5 株 350円 = 370円は可、残り 10円では手数料も払えない
    h.buy(a, "ねこ", 10); // 20+30+…+110 = 650円
    expect(h.cash(a)).toBe(350 * YEN);
    expect(h.list(a, "うさぎ", 5)).toMatchObject({ ok: false, code: "INSUFFICIENT_FUNDS" }); // 370円 > 350円
    expect(h.cash(a)).toBe(350 * YEN);
    expect(h.round.stocks.some((s) => s.label === "うさぎ")).toBe(false);
    expect(h.list(a, "うさぎ", 4).ok).toBe(true); // 20 + 260 = 280円
    expect(h.cash(a)).toBe(70 * YEN);
    // 市場閉鎖の直前でも上場できる
    h.advance(CLOSE - 1);
    expect(h.list(h.investors[1], "きつね").ok).toBe(true);
    h.advance(1);
    expect(h.list(h.investors[1], "たぬき")).toMatchObject({ ok: false, code: "ROUND_CLOSED" });
  });

  it("表記ゆれの重複は無料で拒否し既存銘柄へ案内", () => {
    const [a] = h.investors;
    expect(h.list(a, "ﾈｺ")).toMatchObject({ ok: false, code: "DUPLICATE_STOCK", existingStockId: h.stock("ねこ").id });
    expect(h.cash(a)).toBe(1000 * YEN);
    expect(h.round.stocks).toHaveLength(1);
  });

  it("資金不足なら手数料も含め全取消", () => {
    const [a] = h.investors;
    h.game.player(a)!.cash = 19 * YEN;
    expect(h.list(a, "いぬ")).toMatchObject({ ok: false, code: "INSUFFICIENT_FUNDS" });
    expect(h.cash(a)).toBe(19 * YEN);
    expect(h.round.stocks).toHaveLength(1);
    expect(h.round.nextListingSeq).toBe(2);
  });

  it("1 人 3 銘柄・登録間隔 2 秒", () => {
    const [a] = h.investors;
    expect(h.list(a, "a1").ok).toBe(true);
    expect(h.list(a, "a2")).toMatchObject({ ok: false, code: "RATE_LIMIT" });
    h.advance(2000);
    expect(h.list(a, "a2").ok).toBe(true);
    h.advance(2000);
    expect(h.list(a, "a3").ok).toBe(true);
    h.advance(2000);
    expect(h.list(a, "a4")).toMatchObject({ ok: false, code: "LISTING_LIMIT" });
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
    // 不正解株も 1.0 倍で精算されるので、保有なし・現金 0 で精算を迎えると破産
    h.game.player(a)!.cash = 0;
    h.game.player(b)!.cash = 0;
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
    h.list(a, "うさぎ"); // 手数料 20（同時購入なし）
    h.buy(a, "いぬ", 1);
    let acc = acct(h, a);
    expect(acc.realized).toBe(60 * YEN);
    expect(acc.listingFees).toBe(20 * YEN);
    expect(acc.roundPnl).toBe(acc.realized + acc.unrealized - acc.listingFees + acc.drawerReward);
    expect(acc.roundPnl).toBe(acc.totalAssets - 1000 * YEN);
    h.advance(DRAW);
    h.judge(h.drawer, ["ねこ"]);
    acc = acct(h, a);
    expect(acc.unrealized).toBe(0);
    expect(acc.totalAssets).toBe(h.cash(a));
    expect(acc.roundPnl).toBe(acc.realized - acc.listingFees);
    expect(acc.rows.map((r) => r.stockId).sort()).toEqual([h.stock("ねこ").id, h.stock("いぬ").id].sort());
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
    h.list(a, "いぬ");
    h.advance(DRAW + RULES.judgeMs);
    expect(acct(h, a).listingFees).toBe(0);
    expect(acct(h, a).roundPnl).toBe(0);
    h.advance(RULES.resultMs);
    expect(h.game.meView(a).openingCash).toBe(h.cash(a));
  });
});

describe("ドボン銘柄（3章）", () => {
  it("上場者は保有なしでも対象。徴収額は平均未満・非対象者へ配分され、描画報酬はその後", () => {
    const h = new Harness(3);
    h.start(["ねこ"]);
    const [a, b] = h.investors;
    h.list(a, "ぞう"); // 誰も買わない
    h.game.player(b)!.cash = 500 * YEN;
    h.advance(DRAW);
    h.judge(h.drawer, ["ねこ"], h.round.roundId, "ぞう");
    const res = h.game.state.lastResult!;
    expect(res.dobonStockId).toBe(h.stock("ぞう").id);
    expect(res.stockKinds[h.stock("ぞう").id]).toBe("dobon");
    const pa = res.players.find((p) => p.playerId === a)!;
    const pb = res.players.find((p) => p.playerId === b)!;
    const pd = res.players.find((p) => p.playerId === h.drawer)!;
    // A：980円の 8% = 78.40円。平均 826.67円未満で非対象は B だけ → B が全額受け取る
    expect(pa).toMatchObject({ assetBeforeDobon: 980 * YEN, dobonReason: "listed", dobonPenalty: 7840, dobonBonus: 0 });
    expect(pb).toMatchObject({ assetBeforeDobon: 500 * YEN, dobonReason: null, dobonPenalty: 0, dobonBonus: 7840 });
    // 描画担当はペナルティ前の資産（報酬付与前）で判定し、報酬は別に付与（終値 20円 × 4 株）
    expect(pd).toMatchObject({ assetBeforeDobon: 1000 * YEN, dobonBonus: 0, reward: 80 * YEN });
    expect(res.dobon).toMatchObject({ collected: 7840, distributed: 7840 });
    expect(h.cash(a)).toBe(90160); // 901.60円
    expect(h.cash(b)).toBe(57840); // 578.40円
    expect(h.cash(h.drawer)).toBe(1080 * YEN);
    expect(h.game.meView(a)).toMatchObject({ dobonPenalty: 7840, dobonBonus: 0 });
  });

  it("最大同時保有 10 株以上で対象（全売却後も）、売買を繰り返しても最大 5 株なら対象外", () => {
    const h = new Harness(4);
    h.start(["ねこ"]);
    const [a, b, c] = h.investors;
    h.list(a, "ぞう");
    h.buy(b, "ぞう", 5);
    h.buy(b, "ぞう", 5); // 5 株 + 追加 5 株 = 10 株
    h.sell(b, "ぞう", 10);
    expect(h.game.meView(b).maxHeld[h.stock("ぞう").id]).toBe(10); // 0 株になっても記録は残る
    h.buy(c, "ぞう", 5);
    h.sell(c, "ぞう", 5);
    h.buy(c, "ぞう", 5); // 最大同時保有は 5 株
    h.advance(DRAW);
    h.judge(h.drawer, ["ねこ"], h.round.roundId, "ぞう");
    const res = h.game.state.lastResult!;
    const reason = (pid: string) => res.players.find((p) => p.playerId === pid)!.dobonReason;
    expect(reason(a)).toBe("listed");
    expect(reason(b)).toBe("held");
    expect(reason(c)).toBeNull();
    // c のぞう株 5 株は閉鎖時株価の 1.0 倍で精算（ドボンでも株は通常どおり）
    const line = res.players.find((p) => p.playerId === c)!.settlements.find((l) => l.stockId === h.stock("ぞう").id)!;
    expect(line).toMatchObject({ qty: 5, unit: h.stock("ぞう").closePrice, amount: 5 * h.stock("ぞう").closePrice! });
    // 残存取得原価：買い直した 5 株分 50 + 60 + 70 + 80 + 90 = 350 円（精算損益 = 500 − 350 = +150 円）
    expect(line.cost).toBe(350 * YEN);
    expect(line.amount - line.cost).toBe(150 * YEN);
    // 徴収総額と配分総額が一致し、ドボン処理の前後で資産合計は変わらない（報酬を除く）
    expect(res.dobon!.collected).toBe(res.dobon!.distributed);
    const before = res.players.reduce((s, p) => s + p.assetBeforeDobon, 0);
    const after = res.players.reduce((s, p) => s + p.cashAfter - p.reward, 0);
    expect(after).toBe(before);
  });

  it("上場者が 10 株以上持っても徴収は 1 回（8%）", () => {
    const h = new Harness(3);
    h.start(["ねこ"]);
    const [a] = h.investors;
    h.list(a, "ぞう");
    h.buy(a, "ぞう", 10);
    h.advance(DRAW);
    h.judge(h.drawer, ["ねこ"], h.round.roundId, "ぞう");
    const pa = h.game.state.lastResult!.players.find((p) => p.playerId === a)!;
    expect(pa.dobonReason).toBe("listed_and_held");
    expect(pa.dobonPenalty).toBe(Math.floor((pa.assetBeforeDobon * 8) / 100));
  });

  it("正解候補（後発同義語を含む）はドボンに選べない。ドボンなしも選べる", () => {
    const h = new Harness(3);
    h.start(["スマホ"]);
    const [a] = h.investors;
    h.list(a, "スマートフォン");
    h.advance(2000);
    h.list(a, "ぞう");
    h.advance(DRAW);
    h.judge(h.drawer, ["スマホ"], h.round.roundId, "スマホ");
    expect(h.last(h.drawer, "error")?.code).toBe("INVALID_INPUT");
    h.judge(h.drawer, ["スマホ", "スマートフォン"], h.round.roundId, "スマートフォン");
    expect(h.last(h.drawer, "error")?.code).toBe("INVALID_INPUT");
    expect(h.game.state.status).toBe("JUDGING");
    expect(h.last(h.drawer, "judgment_request")!.stocks.map((s) => s.initial)).toEqual([true, false, false]);
    h.judge(h.drawer, ["スマホ"]);
    const res = h.game.state.lastResult!;
    expect(res.dobonStockId).toBeNull();
    expect(res.dobon).toBeNull();
    expect(res.players.every((p) => p.dobonPenalty === 0 && p.dobonBonus === 0)).toBe(true);
  });
  it("初期銘柄もドボンに選べる。描画担当は上場者扱いにせず、10 株以上の保有者だけが対象", () => {
    const h = new Harness(3);
    h.start(["スマホ", "ぞう"]);
    const [a, b] = h.investors;
    h.buy(a, "ぞう", 10);
    h.buy(b, "ぞう", 3);
    h.advance(DRAW);
    h.judge(h.drawer, ["スマホ"], h.round.roundId, "ぞう");
    const res = h.game.state.lastResult!;
    expect(res.dobonStockId).toBe(h.stock("ぞう").id);
    const reason = (pid: string) => res.players.find((p) => p.playerId === pid)!.dobonReason;
    expect(reason(h.drawer)).toBeNull();
    expect(reason(a)).toBe("held");
    expect(reason(b)).toBeNull();
  });
});

describe("累進課税・資産再分配（4章）", () => {
  it("第 1 ラウンドでは課税せず、第 2 ラウンド開始時に 1 回だけ。最終ラウンド後は課税しない", () => {
    const h = new Harness(2);
    h.send(h.players[0], { type: "start_game" });
    expect(h.game.state.redistribution).toBeNull();
    const [p0, p1] = h.players;
    h.send(h.drawer, { type: "set_initial_stocks", roundId: h.round.roundId, labels: [] });
    h.game.player(p0)!.cash = 10000 * YEN;
    h.game.player(p1)!.cash = 500 * YEN;
    h.advance(DRAW + RULES.resultMs);
    const red = h.game.state.redistribution!;
    expect(red.roundNumber).toBe(2);
    expect(red.average).toBe(5250 * YEN);
    // P0：900円徴収、P1：不足額 4,750円 → 900円全額を受け取る
    expect(red.players.map((p) => [p.tax, p.bonus])).toEqual([
      [900 * YEN, 0],
      [0, 900 * YEN],
    ]);
    expect(h.cash(p0)).toBe(9100 * YEN);
    expect(h.cash(p1)).toBe(1400 * YEN);
    expect(h.round.startCash[p0]).toBe(9100 * YEN);
    // 同じ tick を繰り返しても二重課税しない
    h.advance(0);
    expect(h.cash(p0)).toBe(9100 * YEN);
    // 最終ラウンド後はゲーム終了、課税しない
    h.send(h.drawer, { type: "set_initial_stocks", roundId: h.round.roundId, labels: [] });
    h.advance(DRAW + RULES.resultMs);
    expect(h.game.state.status).toBe("FINISHED");
    expect(h.game.state.redistribution!.roundNumber).toBe(2);
  });

  it("破産者も再分配の対象で、現金を受け取れば次ラウンドから復帰する", () => {
    const h = new Harness(3);
    h.start([]);
    const [a, b] = h.investors;
    h.game.player(a)!.cash = 0;
    h.game.player(b)!.cash = 5000 * YEN;
    h.advance(DRAW);
    expect(h.game.player(a)!.eliminated).toBe(true);
    h.advance(RULES.resultMs);
    const red = h.game.state.redistribution!;
    const ra = red.players.find((p) => p.playerId === a)!;
    expect(ra.before).toBe(0);
    expect(ra.bonus).toBeGreaterThan(0);
    expect(h.game.player(a)!.eliminated).toBe(false);
    expect(red.players.reduce((s, p) => s + p.after, 0)).toBe(red.players.reduce((s, p) => s + p.before, 0));
    // 他の人と同じく redistribution メッセージと snapshot で結果を受け取れる
    expect(h.last(a, "redistribution")?.result.roundNumber).toBe(2);
    expect((h.game.snapshotFor(a) as Extract<ServerPayload, { type: "snapshot" }>).redistribution?.roundNumber).toBe(2);
  });
});

describe("ラウンド結果の確認完了", () => {
  const ack = (h: Harness, pid: string) => h.send(pid, { type: "result_ack", roundId: h.round.roundId });

  it("結果表示は 60 秒。接続中の全員が確認完了を押すと待たずに次のラウンドへ", () => {
    expect(RULES.resultMs).toBe(60_000);
    const h = new Harness(3);
    h.start(["ねこ"]);
    h.advance(DRAW);
    h.judge(h.drawer, []);
    expect(h.game.state.status).toBe("ROUND_RESULT");
    const [p0, p1, p2] = h.players;
    ack(h, p0);
    ack(h, p0); // 連打しても 1 人分
    expect(h.game.roundPublic()!.resultAcks).toEqual([p0]);
    ack(h, p1);
    expect(h.game.state.status).toBe("ROUND_RESULT");
    ack(h, p2);
    expect(h.game.state.status).toBe("PREPARING");
    expect(h.round.number).toBe(2);
    expect(h.game.roundPublic()!.resultAcks).toEqual([]);
  });

  it("切断中の人は待たない。未確認の人が切断しても次へ進む", () => {
    const h = new Harness(3);
    h.start(["ねこ"]);
    h.advance(DRAW);
    h.judge(h.drawer, []);
    const [p0, p1, p2] = h.players;
    h.game.setConnected(p2, false, h.now);
    ack(h, p0);
    expect(h.game.state.status).toBe("ROUND_RESULT");
    ack(h, p1);
    expect(h.game.state.status).toBe("PREPARING");
    // 次のラウンド：p0 だけ確認した状態で p1 が切断すると p2（切断中）を待たずに進む
    h.send(h.drawer, { type: "set_initial_stocks", roundId: h.round.roundId, labels: [] });
    h.game.setConnected(p2, true, h.now);
    h.advance(DRAW);
    ack(h, p0);
    ack(h, p2);
    expect(h.game.state.status).toBe("ROUND_RESULT");
    h.game.setConnected(p1, false, h.now);
    expect(h.game.state.status).toBe("PREPARING");
  });

  it("最終ラウンドで全員が確認すると終了。結果表示中以外は拒否", () => {
    const h = new Harness(2);
    h.send(h.players[0], { type: "start_game" });
    ack(h, h.players[0]);
    expect(h.last(h.players[0], "error")?.code).toBe("WRONG_PHASE");
    for (let i = 0; i < 2; i++) {
      h.send(h.drawer, { type: "set_initial_stocks", roundId: h.round.roundId, labels: [] });
      h.advance(DRAW);
      for (const pid of h.players) ack(h, pid);
    }
    expect(h.game.state.status).toBe("FINISHED");
  });
});
