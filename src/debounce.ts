/**
 * Sales often send one question as several messages ("hi" -> screenshot -> the question).
 * We wait until the same sender has been quiet in the same chat for `waitMs`, then handle once.
 */
export class Debouncer<T> {
  private timers = new Map<string, NodeJS.Timeout>();
  private buffers = new Map<string, T[]>();

  constructor(
    private waitMs: number,
    private onFlush: (key: string, items: T[]) => Promise<void>,
  ) {}

  push(key: string, item: T, waitMs: number = this.waitMs): void {
    const buf = this.buffers.get(key) ?? [];
    buf.push(item);
    this.buffers.set(key, buf);

    const existing = this.timers.get(key);
    if (existing) clearTimeout(existing);

    this.timers.set(
      key,
      setTimeout(() => {
        const items = this.buffers.get(key) ?? [];
        this.buffers.delete(key);
        this.timers.delete(key);
        this.onFlush(key, items).catch((err) => console.error('[debounce] flush failed', err));
      }, waitMs),
    );
  }
}
