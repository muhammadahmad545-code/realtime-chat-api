import { HttpException, HttpStatus } from '@nestjs/common';

export const tooFast = (problem: string) =>
  new HttpException(problem, HttpStatus.TOO_MANY_REQUESTS);

/** Allows `limit` actions per key in each time window. */
export class RateLimiter {
  private readonly windows = new Map<string, { ends: number; used: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Counts one action. False when it is one too many. */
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

  /** Counts one action, and refuses it with this text when it is one too many. */
  check(key: string, problem: string) {
    if (!this.allow(key)) throw tooFast(problem);
  }

  /** One action was fine after all, and does not count. */
  giveBack(key: string) {
    const window = this.windows.get(key);
    if (window) window.used -= 1;
  }

  /** Is the limit used up? Does not count anything. */
  isFull(key: string, now = Date.now()): boolean {
    const window = this.windows.get(key);
    return !!window && window.ends > now && window.used >= this.limit;
  }

  private forgetOld(now: number) {
    if (this.windows.size < 1000) return;
    for (const [key, window] of this.windows) {
      if (window.ends <= now) this.windows.delete(key);
    }
  }
}

/** Counted per person: people on the same network share one address. */
export class SearchLimit extends RateLimiter {
  constructor() {
    super(60, 60_000);
  }

  check(username: string) {
    super.check(username, 'You are searching very quickly. Wait a moment.');
  }
}
