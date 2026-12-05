import { useEffect, useRef, useState } from "react";
import type { StrokePayload, Tool } from "../../shared/protocol";
import { RULES } from "../../shared/rules";
import type { DrawStore } from "../drawStore";
import { clearCanvas, newRenderState, renderPayload } from "../render";

const COLORS = ["#222222", "#e03131", "#f08c00", "#ffd43b", "#2f9e44", "#1971c2", "#7048e8", "#a0522d", "#f783ac", "#868e96"];
const WIDTHS = [2, 4, 8, 16, 28];
const BATCH_MS = 33;

interface Props {
  store: DrawStore;
  canDraw: boolean;
  onBatch?: (b: Omit<StrokePayload, "kind">) => void;
  onClear?: () => void;
  hidden?: boolean;
}

export function DrawingCanvas({ store, canDraw, onBatch, onClear, hidden }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderRef = useRef(newRenderState());
  const [color, setColor] = useState(COLORS[0]);
  const [width, setWidth] = useState(4);
  const [tool, setTool] = useState<Tool>("pen");
  const toolRef = useRef({ color, width, tool });
  toolRef.current = { color, width, tool };
  const onBatchRef = useRef(onBatch);
  onBatchRef.current = onBatch;

  // サイズ変更（DPR 考慮）と全再生
  useEffect(() => {
    const canvas = canvasRef.current!;
    const wrap = wrapRef.current!;
    const ctx = canvas.getContext("2d")!;
    const redraw = () => {
      renderRef.current = newRenderState();
      clearCanvas(ctx);
      for (const p of store.events) renderPayload(ctx, p, renderRef.current);
    };
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const w = Math.max(1, Math.round(wrap.clientWidth * dpr));
      const h = Math.max(1, Math.round((w * RULES.canvasHeight) / RULES.canvasWidth));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        redraw();
      }
    };
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);
    resize();
    redraw();
    const unsub = store.subscribe((e) => {
      if (e.kind === "reset") redraw();
      else renderPayload(ctx, e.payload, renderRef.current);
    });
    return () => {
      ro.disconnect();
      unsub();
    };
  }, [store]);

  // ポインター入力（描画担当のみ）
  useEffect(() => {
    if (!canDraw) return;
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    let strokeId: string | null = null;
    let strokeSeq = 0;
    let buffer: [number, number][] = [];
    let pointerId: number | null = null;
    let flushTimer: ReturnType<typeof setInterval> | null = null;

    const norm = (e: PointerEvent): [number, number] => {
      const r = canvas.getBoundingClientRect();
      const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
      return [Math.round(x * 10000) / 10000, Math.round(y * 10000) / 10000];
    };

    const flush = () => {
      if (!strokeId || buffer.length === 0) return;
      const { color, width, tool } = toolRef.current;
      while (buffer.length) {
        const points = buffer.splice(0, RULES.maxPointsPerBatch);
        const batch = { strokeId, tool, color: tool === "eraser" ? "#ffffff" : color, width, points };
        store.appendLocal({ kind: "stroke", ...batch });
        onBatchRef.current?.(batch);
      }
    };

    const addPoint = (pt: [number, number]) => {
      const { color, width, tool } = toolRef.current;
      renderPayload(
        ctx,
        { kind: "stroke", strokeId: strokeId!, tool, color: tool === "eraser" ? "#ffffff" : color, width, points: [pt] },
        renderRef.current,
      );
      buffer.push(pt);
    };

    const down = (e: PointerEvent) => {
      if (pointerId !== null || (e.pointerType === "mouse" && e.button !== 0)) return;
      e.preventDefault();
      pointerId = e.pointerId;
      canvas.setPointerCapture(e.pointerId);
      strokeId = `s${Date.now().toString(36)}${(strokeSeq++).toString(36)}`;
      addPoint(norm(e));
      flushTimer = setInterval(flush, BATCH_MS);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      e.preventDefault();
      const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [e];
      for (const ce of events.length ? events : [e]) addPoint(norm(ce));
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      flush();
      if (flushTimer) clearInterval(flushTimer);
      flushTimer = null;
      pointerId = null;
      strokeId = null;
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
    return () => {
      if (flushTimer) clearInterval(flushTimer);
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
    };
  }, [canDraw, store]);

  return (
    <div className="canvas-block">
      <div ref={wrapRef} className={`canvas-wrap${canDraw ? " drawable" : ""}`}>
        <canvas ref={canvasRef} aria-label="お絵描きキャンバス" />
        {hidden && <div className="canvas-hidden">描画を非表示にしています</div>}
      </div>
      {canDraw && (
        <div className="toolbar" role="toolbar" aria-label="描画ツール">
          <div className="tool-group">
            {COLORS.map((c) => (
              <button
                key={c}
                className={`swatch${tool === "pen" && color === c ? " on" : ""}`}
                style={{ background: c }}
                aria-label={`色 ${c}`}
                onClick={() => {
                  setColor(c);
                  setTool("pen");
                }}
              />
            ))}
          </div>
          <div className="tool-group">
            {WIDTHS.map((w) => (
              <button key={w} className={`width-btn${width === w ? " on" : ""}`} aria-label={`太さ ${w}`} onClick={() => setWidth(w)}>
                <span style={{ width: Math.min(w, 22), height: Math.min(w, 22) }} />
              </button>
            ))}
          </div>
          <div className="tool-group">
            <button className={`btn small${tool === "eraser" ? " on" : ""}`} onClick={() => setTool(tool === "eraser" ? "pen" : "eraser")}>
              消しゴム
            </button>
            <button
              className="btn small danger"
              onClick={() => {
                store.appendLocal({ kind: "clear" }, true);
                onClear?.();
              }}
            >
              全消去
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
