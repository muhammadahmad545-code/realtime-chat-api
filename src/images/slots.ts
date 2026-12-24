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
