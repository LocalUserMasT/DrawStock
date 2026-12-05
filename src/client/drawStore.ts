// 現在ラウンドの描画イベントを保持し、Canvas に再生させる。
import type { DrawEventView, DrawPayload } from "../shared/protocol";

type Listener = (e: { kind: "reset" } | { kind: "append"; payload: DrawPayload }) => void;

export class DrawStore {
  roundId: string | null = null;
  events: DrawPayload[] = [];
  lastSeq = 0;
  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: Parameters<Listener>[0]) {
    for (const fn of this.listeners) fn(e);
  }

  reset(roundId: string | null, draws: DrawEventView[] = []) {
    this.roundId = roundId;
    this.events = draws.map((d) => d.payload);
    this.lastSeq = draws.length ? draws[draws.length - 1].drawSeq : 0;
    this.emit({ kind: "reset" });
  }

  ensureRound(roundId: string | null) {
    if (roundId !== this.roundId) this.reset(roundId);
  }

  /** サーバー配信のイベント。欠番を検出したら false を返す（呼び出し側が再同期） */
  applyRemote(roundId: string, ev: DrawEventView): boolean {
    this.ensureRound(roundId);
    if (ev.drawSeq <= this.lastSeq) return true;
    if (ev.drawSeq !== this.lastSeq + 1) return false;
    this.lastSeq = ev.drawSeq;
    this.events.push(ev.payload);
    this.emit({ kind: "append", payload: ev.payload });
    return true;
  }

  /** 描画担当者のローカル描画（サーバーからは返ってこない）。画面には描画済みなので通知しない */
  appendLocal(payload: DrawPayload, notify = false) {
    this.events.push(payload);
    if (notify) this.emit({ kind: "append", payload });
  }
}
