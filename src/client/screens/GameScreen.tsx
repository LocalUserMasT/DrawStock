import { useEffect, useMemo, useState } from "react";
import type { RoundResult } from "../../shared/protocol";
import { RULES, formatYen } from "../../shared/rules";
import { clearSession, type Session } from "../api";
import { DrawingCanvas } from "../components/DrawingCanvas";
import { MarketPanel } from "../components/MarketPanel";
import { MyPnlPanel, RankingPanel, Signed, useAccount } from "../components/PnlPanels";
import { PriceChart } from "../components/PriceChart";
import { newOrderId, secondsLeft, useServerNow } from "../hooks";
import { navigate } from "../router";
import type { RoomApi } from "../useRoom";

export function GameScreen({ api, session }: { api: RoomApi; session: Session }) {
  const { state } = api;
  const room = state.room!;
  const round = room.round;
  const now = useServerNow(api.serverNow);
  const me = room.players.find((p) => p.id === session.playerId);
  const isDrawer = !!round && round.drawerId === session.playerId;
  const drawer = room.players.find((p) => p.id === round?.drawerId);
  const status = room.status;
  const marketOpen = status === "ACTIVE" && !!round?.marketDeadline && now < round.marketDeadline;
  const canTrade = marketOpen && !isDrawer && !me?.eliminated;
  const canDraw = isDrawer && (status === "ACTIVE" || status === "DRAW_ONLY") && !!round?.drawDeadline && now < round.drawDeadline;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [chartSingle, setChartSingle] = useState(false);
  const [hideDrawing, setHideDrawing] = useState(false);
  const [resultOpen, setResultOpen] = useState(true);
  const [tab, setTab] = useState<MobileTab>("trade");
  const account = useAccount(state.market, state.me);

  // 重複上場・上場成功時に該当銘柄を選択
  useEffect(() => {
    if (state.focusStockId) {
      setSelectedId(state.focusStockId);
      api.focus(null);
    }
  }, [state.focusStockId, api]);
  useEffect(() => {
    setSelectedId(null);
    setResultOpen(true);
  }, [round?.roundId]);

  if (status === "FINISHED") return <FinalResult api={api} session={session} />;

  const phase = phaseInfo(status, round, now, isDrawer, drawer?.nickname ?? "?");
  const settled = status === "ROUND_RESULT";
  // 描画担当者にはプレイ中の損益・ランキングを表示しない（不正判定の抑制）。精算後は表示
  const showMyPnl = !isDrawer || settled;
  const rankingHidden =
    status === "JUDGING" || status === "SETTLING"
      ? "判定中はランキングを非表示にしています"
      : isDrawer && !settled
        ? "描画担当中はランキングを表示しません。正解発表・精算後に表示されます。"
        : null;
  const panelClass = (t: MobileTab) => `tabbed${tab === t ? " tab-on" : ""}`;
  const elapsed = round?.startedAt ? now - round.startedAt : 0;
  const prompt = state.prompt && state.prompt.roundId === round?.roundId ? state.prompt.text : null;

  return (
    <main className="game">
      <header className="topbar">
        <div className="tb-round">
          ラウンド {room.roundIndex}/{room.totalRounds}
          <span className="muted"> ・描画 {drawer?.nickname ?? "?"}</span>
        </div>
        <div className={`tb-phase phase-${status.toLowerCase()}`} aria-live="polite">
          <span className="phase-label">{phase.label}</span>
          {phase.seconds !== null && <span className="phase-time">{phase.seconds}秒</span>}
        </div>
        <div className="tb-money">
          <span>
            現金 <strong>{formatYen(state.me?.cash ?? 0)}</strong>
          </span>
          {account && showMyPnl && (
            <>
              <span>
                総資産 <strong>{formatYen(account.totalAssets)}</strong>
              </span>
              <span>
                今回 <Signed value={account.roundPnl} />
              </span>
            </>
          )}
        </div>
      </header>

      {isDrawer && prompt && status !== "ROUND_RESULT" && (
        <div className="prompt-bar">
          お題：<strong>{prompt}</strong>
          <span className="muted">（あなただけに表示・文字や数字で答えを書かないでください）</span>
        </div>
      )}
      {me?.eliminated && <div className="info-bar">破産したため、観戦のみです。</div>}

      <div className="game-grid">
        <div className="main-col">
        <div className="stage">
          {status === "PREPARING" && isDrawer && round ? (
            <PreparePanel api={api} roundId={round.roundId} prompt={prompt} seconds={secondsLeft(round.prepareDeadline, now)} />
          ) : (
            <>
              <DrawingCanvas
                store={api.draws}
                canDraw={canDraw}
                hidden={hideDrawing && !isDrawer}
                onBatch={(b) => round && api.send({ type: "draw_batch", roundId: round.roundId, ...b })}
                onClear={() => round && api.send({ type: "clear_canvas", roundId: round.roundId })}
              />
              {status === "PREPARING" && <div className="stage-note">{drawer?.nickname} さんがお題を確認しています…</div>}
              {!isDrawer && (
                <button className="btn ghost small hide-toggle" onClick={() => setHideDrawing(!hideDrawing)}>
                  {hideDrawing ? "描画を表示" : "描画を隠す"}
                </button>
              )}
            </>
          )}
          {status === "JUDGING" && !isDrawer && <div className="stage-note">{drawer?.nickname} さんが正解を判定しています…</div>}
          <nav className="mobile-tabs" role="tablist" aria-label="表示切替">
            {MOBILE_TABS.map((t) => (
              <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => setTab(t.id)}>
                {t.label}
              </button>
            ))}
          </nav>
        </div>

        <div className={panelClass("pnl")}>
          {showMyPnl ? (
            <MyPnlPanel market={state.market} me={state.me} settled={settled} />
          ) : (
            <section className="panel pad muted">描画担当中は損益表を表示しません。精算後に表示されます。</section>
          )}
        </div>
        <div className={panelClass("rank")}>
          <RankingPanel leaderboard={state.leaderboard} players={room.players} myId={session.playerId} hiddenReason={rankingHidden} />
        </div>
        </div>

        <div className="side">
          <div className={panelClass("trade")}>
          <MarketPanel
            market={state.market}
            me={state.me}
            canTrade={canTrade}
            isDrawer={isDrawer}
            selectedId={selectedId}
            onSelect={setSelectedId}
            closedReason={status === "PREPARING" ? null : marketOpen ? null : "市場閉鎖"}
            onTrade={(stockId, side, qty, limitTotal) =>
              round && api.order({ type: "trade", orderId: newOrderId(), roundId: round.roundId, stockId, side, qty, limitTotal })
            }
            onList={(label, qty, limitTotal) =>
              round && api.order({ type: "create_stock", orderId: newOrderId(), roundId: round.roundId, label, qty, limitTotal })
            }
          />
          </div>
          {state.market && state.market.stocks.length > 0 && (
            <section className={`panel ${panelClass("chart")}`} aria-label="株価チャート">
              <header className="panel-head">
                <h2>株価推移</h2>
                <div className="seg" role="group" aria-label="表示切替">
                  <button className={!chartSingle ? "on" : ""} onClick={() => setChartSingle(false)}>
                    全銘柄
                  </button>
                  <button className={chartSingle ? "on" : ""} disabled={!selectedId} onClick={() => setChartSingle(true)}>
                    選択銘柄
                  </button>
                </div>
              </header>
              <PriceChart market={state.market} selectedId={selectedId} single={chartSingle && !!selectedId} elapsedMs={elapsed} />
            </section>
          )}
        </div>
      </div>

      {status === "JUDGING" && isDrawer && state.judgment && <JudgePanel api={api} now={now} />}
      {status === "ROUND_RESULT" && state.lastResult && resultOpen && (
        <RoundResultView
          result={state.lastResult}
          api={api}
          session={session}
          seconds={secondsLeft(round?.resultDeadline ?? null, now)}
          onClose={() => setResultOpen(false)}
        />
      )}
      {status === "ROUND_RESULT" && !resultOpen && (
        <button className="btn primary floating" onClick={() => setResultOpen(true)}>
          結果を表示
        </button>
      )}
    </main>
  );
}

type MobileTab = "trade" | "chart" | "pnl" | "rank";
const MOBILE_TABS: { id: MobileTab; label: string }[] = [
  { id: "trade", label: "売買" },
  { id: "chart", label: "チャート" },
  { id: "pnl", label: "損益" },
  { id: "rank", label: "ランキング" },
];

function phaseInfo(
  status: string,
  round: NonNullable<RoomApi["state"]["room"]>["round"],
  now: number,
  isDrawer: boolean,
  drawerName: string,
): { label: string; seconds: number | null } {
  if (!round) return { label: "", seconds: null };
  switch (status) {
    case "PREPARING":
      return { label: isDrawer ? "準備：初期銘柄を設定" : `${drawerName} が準備中`, seconds: secondsLeft(round.prepareDeadline, now) };
    case "ACTIVE":
      return { label: "取引中・市場閉鎖まで", seconds: secondsLeft(round.marketDeadline, now) };
    case "DRAW_ONLY":
      return { label: "市場閉鎖・描画終了まで", seconds: secondsLeft(round.drawDeadline, now) };
    case "JUDGING":
      return { label: "判定中", seconds: secondsLeft(round.judgeDeadline, now) };
    case "SETTLING":
      return { label: "精算中", seconds: null };
    case "ROUND_RESULT":
      return { label: "結果・次のラウンドまで", seconds: secondsLeft(round.resultDeadline, now) };
    default:
      return { label: status, seconds: null };
  }
}

function PreparePanel({ api, roundId, prompt, seconds }: { api: RoomApi; roundId: string; prompt: string | null; seconds: number }) {
  const [labels, setLabels] = useState<string[]>(() => Array(RULES.maxInitialStocks).fill(""));
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    api.send({ type: "set_initial_stocks", roundId, labels: labels.map((l) => l.trim()).filter(Boolean) });
  };
  return (
    <form className="panel pad prepare" onSubmit={submit}>
      <p className="muted">あなたが描画担当です。お題は秘密です。</p>
      <div className="secret-prompt">
        <span>お題</span>
        <strong>{prompt ?? "…"}</strong>
      </div>
      <h3>初期銘柄（任意・{RULES.maxInitialStocks}個まで）</h3>
      <p className="fine">
        回答候補を最初から上場できます。正解を含めても含めなくても構いません。初期銘柄は途中で上場された銘柄より先の上場順になります。
      </p>
      <div className="initial-inputs">
        {labels.map((l, i) => (
          <input
            key={i}
            value={l}
            maxLength={RULES.maxLabelLength}
            placeholder={`候補 ${i + 1}`}
            onChange={(e) => setLabels(labels.map((x, j) => (j === i ? e.target.value : x)))}
            aria-label={`初期銘柄 ${i + 1}`}
          />
        ))}
      </div>
      <button className="btn primary wide">描画スタート（{RULES.drawMs / 1000}秒）</button>
      <p className="fine">あと {seconds} 秒で自動的に開始します。</p>
    </form>
  );
}

function JudgePanel({ api, now }: { api: RoomApi; now: number }) {
  const j = api.state.judgment!;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sent, setSent] = useState(false);
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };
  const submit = (ids: string[]) => {
    setSent(true);
    api.send({ type: "submit_judgment", roundId: j.roundId, selectedStockIds: ids });
  };
  return (
    <div className="modal-backdrop">
      <div className="modal panel pad judge" role="dialog" aria-labelledby="judge-title">
        <h2 id="judge-title">正解の判定</h2>
        <p>
          お題 <strong>{api.state.prompt?.text}</strong> と<strong>同じ意味</strong>の銘柄をすべて選んでください。
        </p>
        <p className="fine">選んだ中で最も早く上場された1銘柄だけが正解になります（後から上場された同義語は0円）。残り {secondsLeft(j.deadline, now)} 秒。</p>
        <ul className="judge-list">
          {j.stocks.map((s) => (
            <li key={s.id}>
              <label>
                <input type="checkbox" checked={selected.has(s.id)} onChange={() => toggle(s.id)} />
                <span className="seq">上場 #{s.listingSeq}</span>
                <span className="stock-label">{s.label}</span>
              </label>
            </li>
          ))}
        </ul>
        <div className="row">
          <button className="btn primary" disabled={sent || selected.size === 0} onClick={() => submit([...selected])}>
            {selected.size}件を選んで決定
          </button>
          <button className="btn" disabled={sent} onClick={() => submit([])}>
            該当なし
          </button>
        </div>
      </div>
    </div>
  );
}

function RoundResultView({
  result,
  api,
  session,
  seconds,
  onClose,
}: {
  result: RoundResult;
  api: RoomApi;
  session: Session;
  seconds: number;
  onClose: () => void;
}) {
  const winner = result.stocks.find((s) => s.id === result.winningStockId);
  const drawerName = result.players.find((p) => p.playerId === result.drawerId)?.nickname ?? "?";
  const mine = result.players.find((p) => p.playerId === session.playerId);
  const sorted = useMemo(() => [...result.players].sort((a, b) => b.cashAfter - a.cashAfter), [result]);
  void api;
  return (
    <div className="modal-backdrop">
      <div className="modal panel pad result" role="dialog" aria-labelledby="result-title">
        <div className="result-head">
          <h2 id="result-title">ラウンド {result.number} 結果</h2>
          <button className="btn ghost small" onClick={onClose}>
            閉じる
          </button>
        </div>
        <div className="reveal">
          <span>お題</span>
          <strong>{result.prompt}</strong>
          <span className="muted">（描画 {drawerName}）</span>
        </div>
        {result.aborted ? (
          <p className="info-bar">
            {result.aborted === "JUDGE_TIMEOUT" ? "判定時間切れのため" : "描画担当が切断したため"}
            ラウンドは無効になり、全員の残高をラウンド開始時に戻しました。
          </p>
        ) : (
          <>
            <p className="verdict">
              {winner ? (
                <>
                  正解銘柄：<strong>#{winner.listingSeq} {winner.label}</strong>
                  ・閉鎖時 {formatYen(result.closePrices[winner.id])} × 1.5 ＝ <strong>{formatYen(result.settlePrice!)}</strong>／株
                </>
              ) : (
                <>正解なし：全銘柄 0円で精算</>
              )}
            </p>
            <div className="table-scroll">
            <table className="stock-table compact">
              <thead>
                <tr>
                  <th scope="col">上場</th>
                  <th scope="col">銘柄</th>
                  <th scope="col" className="num">閉鎖時</th>
                  <th scope="col">判定</th>
                  <th scope="col" className="num">精算</th>
                </tr>
              </thead>
              <tbody>
                {result.stocks.map((s) => {
                  const win = s.id === result.winningStockId;
                  const sel = result.selectedStockIds.includes(s.id);
                  return (
                    <tr key={s.id} className={win ? "up" : "crash"}>
                      <td>#{s.listingSeq}</td>
                      <td>{s.label}</td>
                      <td className="num">{formatYen(result.closePrices[s.id])}</td>
                      <td>{win ? "◎ 正解" : sel ? "△ 同義（後発）" : "✕ 不正解"}</td>
                      <td className="num strong">{win ? formatYen(result.settlePrice!) : "0円 ▼暴落"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
          </>
        )}
        {mine && (
          <p className={`my-pnl ${mine.pnl > 0 ? "up" : mine.pnl < 0 ? "down" : ""}`}>
            あなたのラウンド損益 <strong>{formatYen(mine.pnl, { sign: true })}</strong>
          </p>
        )}
        <div className="table-scroll">
        <table className="stock-table compact">
          <thead>
            <tr>
              <th scope="col">プレイヤー</th>
              <th scope="col" className="num">正解株精算</th>
              <th scope="col" className="num">描画報酬</th>
              <th scope="col" className="num">損益</th>
              <th scope="col" className="num">残高</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((p) => (
              <tr key={p.playerId} className={p.pnl > 0 ? "up" : p.pnl < 0 ? "down" : ""}>
                <td>
                  {p.nickname}
                  {p.playerId === result.drawerId && <span className="badge">描画</span>}
                  {p.eliminated && <span className="badge closed">破産</span>}
                </td>
                <td className="num">{p.redemption ? `${formatYen(p.redemption)}（${p.winningQty}株）` : "—"}</td>
                <td className="num">{p.reward ? formatYen(p.reward, { sign: true }) : "—"}</td>
                <td className="num change">{formatYen(p.pnl, { sign: true })}</td>
                <td className="num strong">{formatYen(p.cashAfter)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        <p className="fine">次のラウンドまで {seconds} 秒。株価チャートは閉じると確認できます。</p>
      </div>
    </div>
  );
}

function FinalResult({ api, session }: { api: RoomApi; session: Session }) {
  const room = api.state.room!;
  const ranking = api.state.ranking ?? [];
  const isHost = room.hostId === session.playerId;
  return (
    <main className="final">
      <section className="panel pad">
        <h1>最終結果</h1>
        <ol className="ranking">
          {ranking.map((r) => (
            <li key={r.playerId} className={r.rank === 1 ? "winner" : ""}>
              <span className="rank">{r.rank}位</span>
              <span className="name">
                {r.nickname}
                {r.playerId === session.playerId && <span className="badge me">あなた</span>}
                {r.eliminated && <span className="badge closed">破産</span>}
              </span>
              <span className="num strong">{formatYen(r.cash)}</span>
            </li>
          ))}
        </ol>
        <p className="fine">順位は精算後の現金のみで決まります。同額は同順位です。</p>
        <div className="row">
          {isHost ? (
            <button className="btn primary" onClick={() => api.send({ type: "rematch" })}>
              再戦（ロビーへ）
            </button>
          ) : (
            <span className="muted">ホストが再戦を選べます</span>
          )}
          <button
            className="btn"
            onClick={() => {
              clearSession(room.code);
              navigate("/");
            }}
          >
            退出
          </button>
        </div>
      </section>
    </main>
  );
}
