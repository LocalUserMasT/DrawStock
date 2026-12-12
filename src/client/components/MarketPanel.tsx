import { useEffect, useMemo, useState } from "react";
import { buyCost, sellProceeds } from "../../shared/market";
import type { MarketPublic, MeView, StockPublic } from "../../shared/protocol";
import { RULES, formatYen } from "../../shared/rules";
import { seriesColor } from "./PriceChart";

export function changeText(diff: number): string {
  if (diff > 0) return `▲ ${formatYen(diff, { sign: true })}`;
  if (diff < 0) return `▼ ${formatYen(diff)}`;
  return "― ±0円";
}

/** ドボンに選ばれたらペナルティ対象になるか：自分が上場した銘柄（初期銘柄を除く）か、最大同時保有が基準以上 */
export function dobonRisk(stock: StockPublic, me: MeView | null): { listed: boolean; maxHeld: number; held: boolean } {
  const maxHeld = me?.maxHeld?.[stock.id] ?? 0;
  return {
    listed: !!me && !stock.initial && stock.listedBy === me.playerId,
    maxHeld,
    held: maxHeld >= RULES.dobonShareThreshold,
  };
}

/** 新規上場銘柄に「NEW」を表示する時間 */
const NEW_BADGE_MS = 15_000;

interface Props {
  market: MarketPublic | null;
  me: MeView | null;
  canTrade: boolean;
  isDrawer: boolean;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onTrade: (stockId: string, side: "buy" | "sell", qty: number) => void;
  onList: (label: string, qty: number) => void;
  closedReason: string | null;
  /** サーバー時刻（新規上場銘柄の購入解禁までのカウントダウン用） */
  now: number;
}

export function MarketPanel(props: Props) {
  const { market, me, canTrade, isDrawer, selectedId, onSelect, closedReason } = props;
  const holdings = useMemo(() => new Map(me?.holdings.map((h) => [h.stockId, h]) ?? []), [me]);
  const stocks = market?.stocks ?? [];
  const selected = stocks.find((s) => s.id === selectedId) ?? null;

  return (
    <section className="panel market" aria-label="市場">
      <header className="panel-head">
        <h2>市場</h2>
        {closedReason && <span className="badge closed">{closedReason}</span>}
        {!isDrawer && me && (
          <span className="market-cash">
            現金 <strong>{formatYen(me.cash)}</strong>
          </span>
        )}
      </header>
      {stocks.length === 0 ? (
        <p className="muted pad">まだ銘柄がありません。{canTrade ? "下の「新規上場」から答えを上場できます。" : ""}</p>
      ) : (
        <table className="stock-table">
          <thead>
            <tr>
              <th scope="col">上場</th>
              <th scope="col">銘柄</th>
              <th scope="col" className="num">株価</th>
              <th scope="col" className="num">初値比</th>
              <th scope="col" className="num">保有</th>
            </tr>
          </thead>
          <tbody>
            {stocks.map((s) => {
              const h = holdings.get(s.id);
              const diff = s.price - s.basePrice;
              return (
                <tr
                  key={s.id}
                  className={`${s.id === selectedId ? "selected" : ""} ${diff > 0 ? "up" : diff < 0 ? "down" : ""}`}
                  onClick={() => onSelect(s.id === selectedId ? null : s.id)}
                  tabIndex={0}
                  onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onSelect(s.id === selectedId ? null : s.id)}
                  aria-selected={s.id === selectedId}
                >
                  <td>
                    <span className="dot" style={{ background: seriesColor(s.listingSeq) }} aria-hidden />#{s.listingSeq}
                  </td>
                  <td className="label-cell">
                    <span className="stock-label">{s.label}</span>
                    {!s.initial && props.now - s.listedAt < NEW_BADGE_MS && <span className="badge new">NEW</span>}
                    <span className="sub">{s.initial ? "初期銘柄" : `${s.listedByName} 上場`}</span>
                  </td>
                  <td className="num strong">{formatYen(s.closePrice ?? s.price)}</td>
                  <td className="num change">{changeText(diff)}</td>
                  <td className="num">
                    {h ? `${h.qty}株` : "—"}
                    {(() => {
                      const risk = dobonRisk(s, me);
                      return risk.listed || risk.held ? (
                        <span className="dobon-mark" title="この銘柄がドボンに選ばれるとペナルティ対象です" aria-label="ドボン注意">
                          ⚠
                        </span>
                      ) : null;
                    })()}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {!isDrawer && (
        <div className="order-dock">
          {selected ? (
            <OrderPanel
              key={selected.id}
              stock={selected}
              me={me}
              canTrade={canTrade}
              now={props.now}
              onTrade={props.onTrade}
              onClose={() => onSelect(null)}
            />
          ) : (
            canTrade && <ListingForm me={me} stockCount={stocks.length} onList={props.onList} />
          )}
        </div>
      )}
    </section>
  );
}

function OrderPanel({
  stock,
  me,
  canTrade,
  now,
  onTrade,
  onClose,
}: {
  stock: StockPublic;
  me: MeView | null;
  canTrade: boolean;
  now: number;
  onTrade: Props["onTrade"];
  onClose: () => void;
}) {
  const [qty, setQty] = useState(1);
  const held = me?.holdings.find((h) => h.stockId === stock.id)?.qty ?? 0;
  const q = stock.netShares;
  const buy = buyCost(q, qty, stock.basePrice);
  const sell = qty <= held ? sellProceeds(q, qty, stock.basePrice) : null;
  const cash = me?.cash ?? 0;
  const risk = dobonRisk(stock, me);
  const threshold = RULES.dobonShareThreshold;
  const rate = RULES.dobonPenaltyPercent;

  return (
    <div className="order-panel" aria-label={`${stock.label} の注文`}>
      <div className="order-head">
        <strong>
          #{stock.listingSeq} {stock.label}
        </strong>
        <span className="muted">現在 {formatYen(stock.price)}・保有 {held}株</span>
        <button className="btn ghost small" onClick={onClose} aria-label="閉じる">
          ×
        </button>
      </div>
      <div className="qty-row">
        <span>数量</span>
        <button className="btn small" onClick={() => setQty(Math.max(1, qty - 1))} disabled={qty <= 1} aria-label="1株減らす">
          −
        </button>
        <output className="qty">{qty}株</output>
        <button className="btn small" onClick={() => setQty(Math.min(RULES.maxOrderQty, qty + 1))} disabled={qty >= RULES.maxOrderQty} aria-label="1株増やす">
          ＋
        </button>
        <button className="btn small ghost" onClick={() => setQty(RULES.maxOrderQty)}>
          最大
        </button>
      </div>
      <div className="trade-buttons">
        <button className="btn buy" disabled={!canTrade || buy > cash} onClick={() => onTrade(stock.id, "buy", qty)}>
          <span>買う</span>
          <small>見積 {formatYen(buy)}</small>
        </button>
        <button className="btn sell" disabled={!canTrade || sell === null} onClick={() => sell !== null && onTrade(stock.id, "sell", qty)}>
          <span>売る</span>
          <small>{sell === null ? "保有不足" : `見積 ${formatYen(sell)}`}</small>
        </button>
      </div>
      <p className="fine">
        1株ごとに価格が{formatYen(RULES.priceStep)}動きます。購入後 {formatYen(stock.price + qty * RULES.priceStep)}
        {buy > cash && canTrade ? "・現金不足" : ""}
      </p>
      <p className="fine">
        現在の保有株数：{held}株・今回の最大保有株数：{risk.maxHeld}株
      </p>
      {risk.listed && (
        <p className="dobon-warn">
          ⚠ ドボン注意：あなたが上場した銘柄です。この銘柄がドボンに選ばれると、保有株数に関係なく精算後資産の{rate}%が徴収されます。
        </p>
      )}
      {!risk.listed && risk.held && (
        <p className="dobon-warn">
          ⚠ ドボン注意：今回 {risk.maxHeld}株を同時に保有しました。この銘柄がドボンに選ばれると、精算後資産の{rate}%が徴収されます（売却しても対象のままです）。
        </p>
      )}
      {!risk.listed && !risk.held && held + qty >= threshold && (
        <p className="dobon-warn soft">
          この注文で同時保有が{held + qty}株になります。{threshold}株以上になると、ドボンに選ばれた場合に精算後資産の{rate}%が徴収されます。
        </p>
      )}
    </div>
  );
}

function ListingForm({ me, stockCount, onList }: { me: MeView | null; stockCount: number; onList: Props["onList"] }) {
  const [label, setLabel] = useState("");
  const [qty, setQty] = useState(0);
  const used = me?.listingsThisRound ?? 0;
  const left = RULES.maxListingsPerPlayer - used;
  // 支払い：上場手数料＋同時購入の代金（初値から1株ごとに上がる）
  const cost = buyCost(0, qty, RULES.listedInitialPrice);
  const total = RULES.listingFee + cost;
  const cash = me?.cash ?? 0;
  const full = stockCount >= RULES.maxStocksPerRound;
  const [cooldown, setCooldown] = useState(false);
  useEffect(() => {
    if (!cooldown) return;
    const t = setTimeout(() => setCooldown(false), RULES.listingIntervalMs);
    return () => clearTimeout(t);
  }, [cooldown]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim()) return;
    onList(label, qty);
    setLabel("");
    setQty(0);
    setCooldown(true);
  };

  return (
    <form className="listing-form" onSubmit={submit}>
      <div className="order-head">
        <strong>新規上場</strong>
        <span className="muted">
          手数料 {formatYen(RULES.listingFee)}・あと {left} 銘柄
        </span>
      </div>
      <input
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        maxLength={RULES.maxLabelLength}
        placeholder="答えだと思う言葉（20文字まで）"
        aria-label="上場する答え"
        disabled={left <= 0 || full}
        enterKeyHint="done"
      />
      <div className="qty-row">
        <span>同時に買う</span>
        <button type="button" className="btn small" onClick={() => setQty(Math.max(0, qty - 1))} disabled={qty <= 0} aria-label="同時購入を1株減らす">
          −
        </button>
        <output className="qty">{qty}株</output>
        <button
          type="button"
          className="btn small"
          onClick={() => setQty(Math.min(RULES.maxListingBuyQty, qty + 1))}
          disabled={qty >= RULES.maxListingBuyQty}
          aria-label="同時購入を1株増やす"
        >
          ＋
        </button>
        <button type="button" className="btn small ghost" onClick={() => setQty(RULES.maxListingBuyQty)}>
          最大
        </button>
      </div>
      <button className="btn primary wide" disabled={!label.trim() || left <= 0 || full || total > cash || cooldown}>
        {qty > 0
          ? `上場して${qty}株買う（合計 ${formatYen(total)}）`
          : `上場する（手数料 ${formatYen(total)}）`}
      </button>
      <p className="fine">
        {full
          ? "銘柄数が上限に達しています"
          : left <= 0
            ? "このラウンドの上場枠を使い切りました"
            : `初値 ${formatYen(RULES.listedInitialPrice)}・上場と同時に${RULES.maxListingBuyQty}株まで買えます${qty > 0 ? `（手数料 ${formatYen(RULES.listingFee)}＋購入 ${formatYen(cost)}）` : ""}${total > cash ? "・現金不足" : ""}。表記ゆれ（ネコ／ねこ／ﾈｺ）は同じ銘柄とみなされます。`}
      </p>
    </form>
  );
}
