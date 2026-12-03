/** 时钟端口：便于测试时冻结时间。 */

export interface Clock {
  now(): number;
}

export const systemClock: Clock = {
  now: () => Date.now(),
};

/** 固定时钟，测试用；可手动推进。 */
export class FixedClock implements Clock {
  private current: number;

  constructor(start: number) {
    this.current = start;
  }

  now(): number {
    return this.current;
  }

  set(ts: number): void {
    this.current = ts;
  }

  advance(ms: number): void {
    this.current += ms;
  }
}
