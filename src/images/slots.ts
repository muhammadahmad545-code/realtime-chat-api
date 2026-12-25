const LOOK_AGAIN_MS = 200;

/** Limits how much is held in memory at one moment, in total and per person or address. */
export class Slots {
  private total = 0;
  private readonly byKey = new Map<string, number>();

  constructor(
    private readonly most: number,
    private readonly mostPerKey: number,
  ) {}

  /** Gives back what to call when it is done, or null when there is no room. */
  take(key: string, size = 1): (() => void) | null {
    const mine = this.byKey.get(key) ?? 0;
    if (this.total + size > this.most || mine + size > this.mostPerKey) {
      return null;
    }
    this.total += size;
    this.byKey.set(key, mine + size);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.total -= size;
      const left = this.byKey.get(key)! - size;
      if (left) this.byKey.set(key, left);
      else this.byKey.delete(key);
    };
  }
}

/**
 * Waits a moment for room in all of these. Null when there is none, or when whoever
 * asked has gone.
 */
export async function takeSoon(
  wanted: { slots: Slots; key: string; size: number }[],
  patience: number,
  gone: () => boolean,
): Promise<(() => void) | null> {
  for (const end = Date.now() + patience; ; ) {
    const taken: (() => void)[] = [];
    for (const { slots, key, size } of wanted) {
      const done = slots.take(key, size);
      if (done) taken.push(done);
    }
    const release = () => taken.forEach((done) => done());
    if (taken.length === wanted.length) return release;
    release();
    if (Date.now() >= end || gone()) return null;
    await new Promise((next) => setTimeout(next, LOOK_AGAIN_MS));
    if (gone()) return null;
  }
}
