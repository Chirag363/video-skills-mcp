import { memoryStatus } from "../memory.js";

const MEMORY_POLL_MS = 1000;

interface Waiting {
  needMb: number;
  start: () => void;
}

export interface SlotOptions {
  max: number;
  /** How long a job may wait for memory before it fails. */
  maxWaitMs: number;
  /** Left out when the check is turned off. */
  memory?: typeof memoryStatus;
}

/** First in, first out queue for heavy work, shared by all agents. A job starts when a slot and enough memory are free. */
export class RenderSlots {
  private active = 0;
  private reservedMb = 0;
  private readonly waiting: Waiting[] = [];
  private poll?: NodeJS.Timeout;

  constructor(private readonly options: SlotOptions) {}

  public stats(): { active: number; queued: number; maxConcurrent: number; waitingForMemory: boolean } {
    return {
      active: this.active,
      queued: this.waiting.length,
      maxConcurrent: this.options.max,
      waitingForMemory: this.active < this.options.max && this.waiting.length > 0,
    };
  }

  /** Throws when a job of this size could never start here. */
  public assertPossible(needMb: number): void {
    const total = this.options.memory?.().totalMb;
    if (!total) return;
    const usable = Math.round(total - process.memoryUsage.rss() / 1024 ** 2);
    if (needMb > usable) {
      throw new Error(
        `This job needs about ${needMb} MB of memory and the server has ${usable} MB for jobs. Use a smaller frame size, or raise the memory limit.`
      );
    }
  }

  /** Runs `work` when its turn comes. Aborting while it waits drops it from the queue and resolves undefined. */
  public async run<T>(work: () => Promise<T>, needMb = 0, signal?: AbortSignal): Promise<T | undefined> {
    if (signal?.aborted) return undefined;
    this.assertPossible(needMb);
    const started = await new Promise<boolean>((resolve, reject) => {
      const leave = (): void => {
        const at = this.waiting.indexOf(entry);
        if (at >= 0) this.waiting.splice(at, 1);
        clearTimeout(timer);
        signal?.removeEventListener("abort", drop);
      };
      const drop = (): void => {
        leave();
        resolve(false);
        this.next();
      };
      const entry: Waiting = {
        needMb,
        start: () => {
          leave();
          resolve(true);
        },
      };
      // Counted from here, but only checked for the job whose turn it is: waiting for other jobs is not a failure.
      let timer: NodeJS.Timeout | undefined;
      const giveUp = (): void => {
        if (this.waiting[0] !== entry || this.active > 0) {
          timer = setTimeout(giveUp, this.options.maxWaitMs);
          return;
        }
        leave();
        reject(new Error(`Not enough free memory: this job needs about ${needMb} MB. Try again when the machine is less busy.`));
        this.next();
      };
      timer = setTimeout(giveUp, this.options.maxWaitMs);
      signal?.addEventListener("abort", drop, { once: true });
      this.waiting.push(entry);
      this.next();
    });
    if (!started) return undefined;
    try {
      return await work();
    } finally {
      this.active--;
      this.reservedMb -= needMb;
      this.next();
    }
  }

  private next(): void {
    clearTimeout(this.poll);
    while (this.active < this.options.max && this.waiting.length > 0) {
      const { needMb, start } = this.waiting[0];
      const memory = this.options.memory?.();
      // A job that just started has not used its share yet, so the total has to fit as well.
      if (memory && (needMb > memory.availableMb || (this.active > 0 && this.reservedMb + needMb > memory.totalMb))) {
        this.poll = setTimeout(() => this.next(), MEMORY_POLL_MS);
        return;
      }
      this.active++;
      this.reservedMb += needMb;
      start();
    }
  }
}
