/** Allows `limit` actions per key in each time window. */
export class RateLimiter {
  private readonly windows = new Map<string, { ends: number; used: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  allow(key: string, now = Date.now()): boolean {
    const window = this.windows.get(key);
    if (!window || window.ends <= now) {
      this.forgetOld(now);
      this.windows.set(key, { ends: now + this.windowMs, used: 1 });
      return true;
    }
    window.used += 1;
    return window.used <= this.limit;
  }

  private forgetOld(now: number) {
    if (this.windows.size < 1000) return;
    for (const [key, window] of this.windows) {
      if (window.ends <= now) this.windows.delete(key);
    }
  }
}
