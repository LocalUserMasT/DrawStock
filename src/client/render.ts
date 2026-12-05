// 描画イベントの再生（7.1節）。座標は 0〜1 に正規化済み、太さは基準キャンバス 800×500 上の値。
import type { DrawPayload } from "../shared/protocol";
import { RULES } from "../shared/rules";

export interface RenderState {
  last: Map<string, [number, number]>;
}

export const newRenderState = (): RenderState => ({ last: new Map() });

export function clearCanvas(ctx: CanvasRenderingContext2D) {
  const { width, height } = ctx.canvas;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}

export function renderPayload(ctx: CanvasRenderingContext2D, p: DrawPayload, st: RenderState) {
  if (p.kind === "clear") {
    clearCanvas(ctx);
    st.last.clear();
    return;
  }
  const { width, height } = ctx.canvas;
  const scale = width / RULES.canvasWidth;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.strokeStyle = p.color;
  ctx.fillStyle = p.color;
  ctx.lineWidth = p.width * scale;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const prev = st.last.get(p.strokeId);
  const pts = p.points.map(([x, y]) => [x * width, y * height] as [number, number]);
  if (!prev && pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0][0], pts[0][1], (p.width * scale) / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    const start = prev ? [prev[0] * width, prev[1] * height] : pts[0];
    ctx.moveTo(start[0], start[1]);
    for (const [x, y] of pts) ctx.lineTo(x, y);
    ctx.stroke();
  }
  st.last.set(p.strokeId, p.points[p.points.length - 1]);
  ctx.restore();
}
