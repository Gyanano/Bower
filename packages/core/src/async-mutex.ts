/**
 * Lightweight FIFO asynchronous mutex for serializing per-vault and per-file mutations.
 */
export class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;

  isLocked(): boolean {
    return this.pending > 0;
  }

  async runExclusive<T>(task: () => Promise<T> | T, options?: { onWait?: () => void }): Promise<T> {
    const mustWait = this.pending > 0;
    this.pending += 1;
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const waitForTurn = this.tail;
    this.tail = waitForTurn.then(
      () => next,
      () => next,
    );

    try {
      if (mustWait) {
        options?.onWait?.();
      }
      await waitForTurn;
      return await task();
    } finally {
      this.pending -= 1;
      release();
    }
  }
}
