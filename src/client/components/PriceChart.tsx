// 4.6節：横軸＝経過時間、縦軸＝価格の折れ線（取引成立時に更新する階段状の系列）。
import {
  Chart,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
  Legend,
  type ChartDataset,
  type Plugin,
} from "chart.js";
import { useEffect, useRef } from "react";
import type { MarketPublic } from "../../shared/protocol";
import { MINOR_PER_COIN, RULES } from "../../shared/rules";

Chart.register(LinearScale, LineController, LineElement, PointElement, Tooltip, Legend);

/** 系列色は上場順で固定（並び順で塗り替えない）。9 銘柄目以降は中立色 */
export function seriesColor(listingSeq: number): string {
  const css = getComputedStyle(document.documentElement);
  if (listingSeq >= 1 && listingSeq <= 8) return css.getPropertyValue(`--series-${listingSeq}`).trim() || "#257de0";
  return css.getPropertyValue("--series-other").trim() || "#9c9c9c";
}

/** 系列が 4 本以下なら線の右端に銘柄名を直接表示（文字色は本文色） */
const directLabels: Plugin<"line"> = {
  id: "directLabels",
  afterDatasetsDraw(chart) {
    const visible = chart.data.datasets.filter((_, i) => chart.isDatasetVisible(i));
    if (visible.length > 4) return;
    const { ctx } = chart;
    const css = getComputedStyle(document.documentElement);
    ctx.save();
    ctx.font = "12px system-ui, sans-serif";
    ctx.fillStyle = css.getPropertyValue("--text-secondary").trim() || "#666";
    ctx.textBaseline = "middle";
    const items: { label: string; x: number; y: number }[] = [];
    chart.data.datasets.forEach((ds, i) => {
      if (!chart.isDatasetVisible(i)) return;
      const meta = chart.getDatasetMeta(i);
      const last = meta.data[meta.data.length - 1];
      if (!last) return;
      items.push({ label: String(ds.label ?? ""), x: last.x, y: last.y - 9 });
    });
    // 重なりを避けるため、上から順に最低 14px 間隔へ押し広げる
    items.sort((a, b) => a.y - b.y);
    for (let i = 1; i < items.length; i++) items[i].y = Math.max(items[i].y, items[i - 1].y + 14);
    for (const it of items) {
      const w = ctx.measureText(it.label).width;
      ctx.fillText(it.label, Math.min(it.x + 6, chart.chartArea.right - w), it.y);
    }
    ctx.restore();
  },
};

interface Props {
  market: MarketPublic;
  selectedId: string | null;
  /** 個別表示なら選択銘柄だけを描く */
  single: boolean;
  /** 現在の経過時間（ms）。取引中は最後の価格をここまで延ばす */
  elapsedMs: number;
}

export function PriceChart({ market, selectedId, single, elapsedMs }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<Chart<"line"> | null>(null);

  useEffect(() => {
    const css = getComputedStyle(document.documentElement);
    const grid = css.getPropertyValue("--grid").trim() || "#e5e5e5";
    const text = css.getPropertyValue("--text-secondary").trim() || "#666";
    const chart = new Chart(canvasRef.current!, {
      type: "line",
      data: { datasets: [] },
      options: {
        animation: false,
        responsive: true,
        maintainAspectRatio: false,
        parsing: false,
        interaction: { mode: "nearest", axis: "x", intersect: false },
        scales: {
          x: {
            type: "linear",
            min: 0,
            max: (RULES.drawMs - RULES.marketCloseBeforeEndMs) / 1000,
            title: { display: true, text: "経過時間（秒）", color: text },
            grid: { color: grid },
            ticks: { color: text, stepSize: 10 },
          },
          y: {
            type: "linear",
            suggestedMin: 0,
            suggestedMax: 30,
            title: { display: true, text: "株価（C）", color: text },
            grid: { color: grid },
            ticks: { color: text },
          },
        },
        plugins: {
          legend: { position: "bottom", labels: { color: text, boxWidth: 12, boxHeight: 2, usePointStyle: false, sort: (a, b) => (a.datasetIndex ?? 0) - (b.datasetIndex ?? 0) },
          },
          tooltip: {
            callbacks: {
              title: (items) => `${Math.floor(items[0].parsed.x ?? 0)} 秒`,
              label: (item) => `${item.dataset.label}: ${item.parsed.y} C`,
            },
          },
        },
      },
      plugins: [directLabels],
    });
    chartRef.current = chart;
    return () => chart.destroy();
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const endSec = Math.min(elapsedMs, RULES.drawMs - RULES.marketCloseBeforeEndMs) / 1000;
    const stocks = single ? market.stocks.filter((s) => s.id === selectedId) : market.stocks;
    const datasets: ChartDataset<"line">[] = stocks.map((s) => {
      const color = seriesColor(s.listingSeq);
      const pts = s.history.map(([t, p]) => ({ x: t / 1000, y: p / MINOR_PER_COIN }));
      const lastPt = pts[pts.length - 1];
      if (lastPt && endSec > lastPt.x) pts.push({ x: endSec, y: lastPt.y });
      const emphasized = !selectedId || single || s.id === selectedId;
      return {
        label: `#${s.listingSeq} ${s.label}`,
        data: pts,
        borderColor: color,
        backgroundColor: color,
        borderWidth: s.id === selectedId ? 3 : 2,
        borderDash: s.listingSeq > 8 ? [4, 3] : undefined,
        stepped: "before",
        pointRadius: 0,
        pointHoverRadius: 5,
        pointHitRadius: 10,
        order: s.id === selectedId ? 0 : 1,
        segment: emphasized ? undefined : { borderColor: () => color + "66" },
      };
    });
    const maxPrice = Math.max(30, ...market.stocks.flatMap((s) => s.history.map(([, p]) => p / MINOR_PER_COIN)));
    chart.options.scales!.y!.suggestedMax = Math.min(110, Math.ceil((maxPrice + 5) / 10) * 10);
    chart.data.datasets = datasets;
    chart.update("none");
  }, [market, selectedId, single, elapsedMs]);

  return (
    <div className="chart-box">
      <canvas ref={canvasRef} role="img" aria-label="株価推移グラフ。各銘柄の数値は銘柄一覧の表を参照" />
    </div>
  );
}
