import { useEffect, useMemo, useState } from "react";
import type { Redistribution, RoundResult, RoundResultPlayer } from "../../shared/protocol";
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
  const [resultOpen, setResultOpen] = useState(true);
  const [tab, setTab] = useState<MobileTab>("trade");
  const account = useAccount(state.market, state.me);

  // 重複上場・上場成功時に該当銘柄を選択
  useEffect(() => {
    if (state.focusStockId) {
      setSelectedId(state.focusStockId);
      setTab("trade"); // スマホでは売買タブへ切り替える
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
  // 描画担当者にはプレイ中の損益・ランキングを表示しない（不正判定の抑制）。精算後は表示。
  // 非表示中は説明文も出さず、パネルごと省く
  const showMyPnl = !isDrawer || settled;
  const rankingHidden = status === "JUDGING" || status === "SETTLING" ? "判定中はランキングを非表示にしています" : null;
  // 描画担当のプレイ中は株価・市場も出さず、描画画面だけにする（精算後は通常表示）
  const drawerOnly = isDrawer && !settled;
  const tabs = drawerOnly ? [] : MOBILE_TABS;
  // 損益・ランキングのタブが消えたときは売買タブへ戻す
  const activeTab = tabs.some((t) => t.id === tab) ? tab : "trade";
  const panelClass = (t: MobileTab) => `tabbed${activeTab === t ? " tab-on" : ""}`;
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
        {/* 現金の内訳は損益表に出すので、ヘッダーは総資産と今回の損益だけ。損益表を出さない描画担当中は現金のみ */}
        <div className="tb-money">
          {account && showMyPnl ? (
            <>
              <span>
                総資産 <strong>{formatYen(account.totalAssets)}</strong>
              </span>
              <span>
                今回 <Signed value={account.roundPnl} />
              </span>
            </>
          ) : (
            <span>
              現金 <strong>{formatYen(state.me?.cash ?? 0)}</strong>
            </span>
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
      {state.redistribution &&
        state.redistribution.roundNumber === room.roundIndex &&
        state.redistributionClosed !== state.redistribution.roundNumber &&
        status !== "ROUND_RESULT" && (
          <RedistributionPanel
            result={state.redistribution}
            myId={session.playerId}
            onClose={() => api.closeRedistribution(state.redistribution!.roundNumber)}
          />
        )}

      <div className={`game-grid${drawerOnly ? " drawer-only" : ""}`}>
        <div className="main-col">
        <div className="stage">
          {status === "PREPARING" && isDrawer && round ? (
            <PreparePanel api={api} roundId={round.roundId} prompt={prompt} seconds={secondsLeft(round.prepareDeadline, now)} />
          ) : (
            <>
              <DrawingCanvas
                store={api.draws}
                canDraw={canDraw}
                onBatch={(b) => round && api.send({ type: "draw_batch", roundId: round.roundId, ...b })}
                onClear={() => round && api.send({ type: "clear_canvas", roundId: round.roundId })}
              />
              {status === "PREPARING" && <div className="stage-note">{drawer?.nickname} さんがお題を確認しています…</div>}
            </>
          )}
          {status === "JUDGING" && !isDrawer && <div className="stage-note">{drawer?.nickname} さんが正解を判定しています…</div>}
          {tabs.length > 0 && (
          <nav className="mobile-tabs" role="tablist" aria-label="表示切替">
            {tabs.map((t) => (
              <button key={t.id} role="tab" aria-selected={activeTab === t.id} className={activeTab === t.id ? "on" : ""} onClick={() => setTab(t.id)}>
                {t.label}
              </button>
            ))}
          </nav>
          )}
        </div>

        {showMyPnl && (
          <>
            <div className={panelClass("pnl")}>
              <MyPnlPanel market={state.market} me={state.me} settled={settled} />
            </div>
            <div className={panelClass("rank")}>
              <RankingPanel leaderboard={state.leaderboard} players={room.players} myId={session.playerId} hiddenReason={rankingHidden} />
            </div>
          </>
        )}
        </div>

        {!drawerOnly && (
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
            now={now}
            onTrade={(stockId, side, qty) =>
              round && api.order({ type: "trade", orderId: newOrderId(), roundId: round.roundId, stockId, side, qty })
            }
            onList={(label, qty) =>
              round && api.order({ type: "create_stock", orderId: newOrderId(), roundId: round.roundId, label, qty })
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
        )}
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

const KIND_LABEL: Record<NonNullable<RoundResult["stockKinds"][string]>, string> = {
  correct: "◎ 正解",
  synonym: "△ 同義（後発）",
  incorrect: "✕ 不正解",
  dobon: "☠ ドボン",
};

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
      return {
        label: RULES.marketCloseBeforeEndMs === 0 ? "回答中・終了まで" : "取引中・市場閉鎖まで",
        seconds: secondsLeft(round.marketDeadline, now),
      };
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
  const [dobonId, setDobonId] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
    // 正解候補に選んだ銘柄はドボンにできない
    if (next.has(id) && dobonId === id) setDobonId(null);
  };
  const submit = (ids: string[]) => {
    setSent(true);
    api.send({ type: "submit_judgment", roundId: j.roundId, selectedStockIds: ids, dobonStockId: dobonId });
  };
  // ドボン候補：正解候補に選んでいない銘柄すべて（初期銘柄も含む）
  const dobonCandidates = j.stocks.filter((s) => !selected.has(s.id));
  return (
    <div className="modal-backdrop">
      <div className="modal panel pad judge" role="dialog" aria-labelledby="judge-title">
        <h2 id="judge-title">正解の判定</h2>
        <p>
          お題 <strong>{api.state.prompt?.text}</strong> と<strong>同じ意味</strong>の銘柄をすべて選んでください。
        </p>
        <p className="fine">選んだ中で最も早く上場された1銘柄だけが正解（閉鎖時株価の1.5倍）になります。後から上場された同義語は1.0倍です。残り {secondsLeft(j.deadline, now)} 秒。</p>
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
        <h3>ドボン銘柄（任意・1つまで）</h3>
        <p className="fine">
          お題と明らかに違う銘柄を選ぶと、その上場者と、{RULES.dobonShareThreshold}株以上を同時に持った人から精算後資産の{RULES.dobonPenaltyPercent}%を徴収します（初期銘柄は保有者のみ対象）。正解候補に選んだ銘柄は選べません。
        </p>
        <ul className="judge-list">
          <li>
            <label>
              <input type="radio" name="dobon" checked={dobonId === null} onChange={() => setDobonId(null)} />
              <span className="stock-label">ドボンなし</span>
            </label>
          </li>
          {dobonCandidates.map((s) => (
            <li key={s.id}>
              <label>
                <input type="radio" name="dobon" checked={dobonId === s.id} onChange={() => setDobonId(s.id)} />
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
                <>正解なし：全銘柄を閉鎖時株価の1.0倍で精算</>
              )}
            </p>
            <p className="verdict">
              {result.dobonStockId ? (
                <>
                  ドボン銘柄：<strong>{result.stocks.find((s) => s.id === result.dobonStockId)?.label ?? "?"}</strong>
                  ・徴収 {formatYen(result.dobon?.collected ?? 0)}／再分配 {formatYen(result.dobon?.distributed ?? 0)}
                </>
              ) : (
                <>今回のドボン銘柄はありません</>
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
                  <th scope="col" className="num">精算単価</th>
                </tr>
              </thead>
              <tbody>
                {result.stocks.map((s) => {
                  const kind = result.stockKinds[s.id] ?? "incorrect";
                  return (
                    <tr key={s.id} className={kind === "correct" ? "up" : kind === "dobon" ? "crash" : ""}>
                      <td>#{s.listingSeq}</td>
                      <td>{s.label}</td>
                      <td className="num">{formatYen(result.closePrices[s.id])}</td>
                      <td>{KIND_LABEL[kind]}</td>
                      <td className="num strong">
                        {formatYen(result.settleUnits[s.id] ?? result.closePrices[s.id])}（×{kind === "correct" ? "1.5" : "1.0"}）
                      </td>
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
        {mine && !result.aborted && <MySettlement result={result} mine={mine} />}
        <div className="table-scroll">
        <table className="stock-table compact">
          <thead>
            <tr>
              <th scope="col">プレイヤー</th>
              <th scope="col" className="num">株式精算</th>
              <th scope="col" className="num">ドボン</th>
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
                <td className="num">{p.redemption ? formatYen(p.redemption) : "—"}</td>
                <td className="num">
                  {p.dobonReason && <span className="sub">{DOBON_REASON[p.dobonReason]}</span>}
                  {p.dobonPenalty ? <span className="signed neg">−{formatYen(p.dobonPenalty)}</span> : null}
                  {p.dobonBonus ? <span className="signed pos">+{formatYen(p.dobonBonus)}</span> : null}
                  {!p.dobonPenalty && !p.dobonBonus ? "—" : null}
                </td>
                <td className="num">{p.reward ? formatYen(p.reward, { sign: true }) : "—"}</td>
                <td className="num change">{formatYen(p.pnl, { sign: true })}</td>
                <td className="num strong">{formatYen(p.cashAfter)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        <ResultAck api={api} session={session} />
        <p className="fine">次のラウンドまで {seconds} 秒（全員が確認完了を押すとすぐに進みます）。株価チャートは閉じると確認できます。</p>
      </div>
    </div>
  );
}

const DOBON_REASON: Record<NonNullable<RoundResultPlayer["dobonReason"]>, string> = {
  listed: "上場者",
  held: "大量保有",
  listed_and_held: "上場者・大量保有",
};

/** 自分の精算明細：銘柄別の保有数・単価・精算額・損益と、ドボンの理由・ペナルティ前資産 */
function MySettlement({ result, mine }: { result: RoundResult; mine: RoundResultPlayer }) {
  const label = (id: string) => result.stocks.find((s) => s.id === id);
  const total = mine.settlements.reduce((a, l) => a + l.amount, 0);
  const totalPnl = mine.settlements.reduce((a, l) => a + l.amount - l.cost, 0);
  return (
    <>
      <h3>あなたの精算明細</h3>
      {mine.settlements.length === 0 ? (
        <p className="muted">精算する保有株はありませんでした。</p>
      ) : (
        <div className="table-scroll">
          <table className="stock-table compact">
            <thead>
              <tr>
                <th scope="col">銘柄</th>
                <th scope="col">判定</th>
                <th scope="col" className="num">保有</th>
                <th scope="col" className="num">精算単価</th>
                <th scope="col" className="num">精算額</th>
                <th scope="col" className="num">精算損益</th>
              </tr>
            </thead>
            <tbody>
              {mine.settlements.map((l) => {
                const st = label(l.stockId);
                const kind = result.stockKinds[l.stockId] ?? "incorrect";
                return (
                  <tr key={l.stockId}>
                    <td>
                      #{st?.listingSeq} {st?.label ?? "?"}
                    </td>
                    <td>{KIND_LABEL[kind]}</td>
                    <td className="num">{l.qty}株</td>
                    <td className="num">{formatYen(l.unit)}</td>
                    <td className="num strong">{formatYen(l.amount)}</td>
                    <td className="num">
                      <Signed value={l.amount - l.cost} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" colSpan={4}>
                  合計
                </th>
                <td className="num strong">{formatYen(total)}</td>
                <td className="num">
                  <Signed value={totalPnl} />
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      {result.dobonStockId && (
        <p className={mine.dobonReason ? "dobon-warn" : "fine"}>
          {mine.dobonReason ? (
            <>
              ドボン対象（{DOBON_REASON[mine.dobonReason]}）：ペナルティ前資産 {formatYen(mine.assetBeforeDobon)} の
              {RULES.dobonPenaltyPercent}% ＝ −{formatYen(mine.dobonPenalty)}
            </>
          ) : mine.dobonBonus ? (
            <>ドボン資金の再分配で +{formatYen(mine.dobonBonus)} を受け取りました（ペナルティ前資産 {formatYen(mine.assetBeforeDobon)}）。</>
          ) : (
            <>あなたはドボン対象ではありません（ペナルティ前資産 {formatYen(mine.assetBeforeDobon)}）。</>
          )}
        </p>
      )}
    </>
  );
}

/** 4.10節：累進課税・資産再分配の結果（第 2 ラウンド以降の開始時に表示。閉じるまで残る） */
function RedistributionPanel({ result, myId, onClose }: { result: Redistribution; myId: string; onClose: () => void }) {
  const mine = result.players.find((p) => p.playerId === myId);
  const rates = RULES.taxBrackets.map((b) => `${formatYen(b.from)}超 ${b.percent}%`).join("・");
  return (
    <section className="panel redistribution" aria-label="資産再分配結果">
      <header className="panel-head">
        <h2>資産再分配結果（ラウンド {result.roundNumber} 開始時）</h2>
        <button className="btn ghost small" onClick={onClose}>
          閉じる
        </button>
      </header>
      {result.collected === 0 ? (
        <p className="muted pad">今回は課税・再分配はありませんでした（全員の資産が近いか、課税対象がいないため）。</p>
      ) : (
        <>
          <div className="redist-summary">
            <span>
              平均資産 <strong>{formatYen(Math.round(result.average))}</strong>
            </span>
            <span>
              徴収総額 <strong>{formatYen(result.collected)}</strong>
            </span>
            <span className="muted">税率：{rates}（各金額帯の部分にだけ課税）</span>
          </div>
          {mine && (
            <p className="redist-mine">
              あなた：納税 {mine.tax ? <span className="signed neg">−{formatYen(mine.tax)}</span> : "0円"}・受取{" "}
              {mine.bonus ? <span className="signed pos">+{formatYen(mine.bonus)}</span> : "0円"}
            </p>
          )}
          <div className="table-scroll">
            <table className="stock-table compact">
              <thead>
                <tr>
                  <th scope="col">プレイヤー</th>
                  <th scope="col" className="num">課税前資産</th>
                  <th scope="col" className="num">徴収額</th>
                  <th scope="col" className="num">配分額</th>
                  <th scope="col" className="num">再分配後資産</th>
                  <th scope="col" className="num">増減</th>
                </tr>
              </thead>
              <tbody>
                {result.players.map((p) => (
                  <tr key={p.playerId} className={p.playerId === myId ? "selected" : ""}>
                    <td>
                      {p.nickname}
                      {p.playerId === myId && <span className="badge me">あなた</span>}
                    </td>
                    <td className="num">{formatYen(p.before)}</td>
                    <td className="num">{p.tax ? <span className="signed neg">−{formatYen(p.tax)}</span> : "—"}</td>
                    <td className="num">{p.bonus ? <span className="signed pos">+{formatYen(p.bonus)}</span> : "—"}</td>
                    <td className="num strong">{formatYen(p.after)}</td>
                    <td className="num">
                      <Signed value={p.after - p.before} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

/** 「確認完了」ボタンと、確認済みの人数 */
function ResultAck({ api, session }: { api: RoomApi; session: Session }) {
  const room = api.state.room!;
  const round = room.round;
  if (!round) return null;
  const acks = round.resultAcks ?? [];
  const done = acks.includes(session.playerId);
  const online = room.players.filter((p) => p.connected);
  const doneCount = online.filter((p) => acks.includes(p.id)).length;
  return (
    <div className="row">
      <button className="btn primary" disabled={done} onClick={() => api.send({ type: "result_ack", roundId: round.roundId })}>
        {done ? "確認済み" : "確認完了"}
      </button>
      <span className="muted">
        確認済み {doneCount}/{online.length}人
      </span>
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
