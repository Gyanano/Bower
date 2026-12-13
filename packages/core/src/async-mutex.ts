/**
 * Lightweight FIFO asynchronous mutex for serializing per-vault and per-file mutations.
 */
export class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();

  async runExclusive<T>(task: () => Promise<T> | T): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const waitForTurn = this.tail;
    this.tail = waitForTurn.then(
      () => next,
      () => next,
    );

    await waitForTurn;
    try {
      return await task();
    } finally {
      release();
    }
  }
}
