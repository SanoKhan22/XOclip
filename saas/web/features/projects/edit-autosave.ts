/**
 * Debounced autosave for the clip editor (Goals.md G2.4.6).
 *
 * Autosave here means "save once the creator has stopped typing", not "save on every keystroke". Ten caption edits in
 * quick succession are one request; a save in flight is never doubled, because two concurrent writes at the same base is
 * exactly how a clip acquires two revisions for one edit.
 *
 * It suspends itself in the two situations where continuing would be actively harmful:
 *
 * - **during a conflict**, where a save would overwrite the other tab's work without anyone choosing;
 * - **after a failure**, where retrying automatically turns a dropped connection into a request storm.
 *
 * Both resume only when the creator acts, which keeps the failure visible instead of hiding it behind a retry loop.
 */
export const AUTOSAVE_DELAY_MS = 1200;

type Timers = {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
};

/** Structural clock, so the whole behaviour is testable without waiting in real time. */
function realTimers(): Timers {
  return {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  };
}

export class Autosaver {
  private timer: unknown = null;
  private inFlight = false;
  private pendingAfterFlight = false;
  private suspended = false;
  private readonly delay: number;
  private readonly timers: Timers;
  private readonly save: () => Promise<void>;

  constructor(options: { delay?: number; timers?: Timers; save: () => Promise<void> }) {
    this.delay = options.delay ?? AUTOSAVE_DELAY_MS;
    this.timers = options.timers ?? realTimers();
    this.save = options.save;
  }

  /** A change happened. Restarts the debounce; never saves synchronously. */
  touch(): void {
    if (this.suspended) return;
    if (this.inFlight) {
      // Remember that work arrived during the save, so it is not silently dropped when the save lands.
      this.pendingAfterFlight = true;
      return;
    }
    this.arm();
  }

  suspend(): void {
    this.suspended = true;
    this.cancel();
  }

  resume(): void {
    this.suspended = false;
  }

  /** Drop any pending save, e.g. when the clip is closed or a manual save just happened. */
  cancel(): void {
    if (this.timer !== null) {
      this.timers.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private arm(): void {
    this.cancel();
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      void this.fire();
    }, this.delay);
  }

  private async fire(): Promise<void> {
    if (this.suspended || this.inFlight) return;
    this.inFlight = true;
    this.pendingAfterFlight = false;
    try {
      await this.save();
    } catch {
      // A failure suspends autosave rather than retrying: the creator must see it and decide.
      this.suspended = true;
      this.inFlight = false;
      return;
    }
    this.inFlight = false;
    // Work that arrived mid-save is saved once, after the save that was already running.
    if (this.pendingAfterFlight && !this.suspended) this.arm();
  }
}
