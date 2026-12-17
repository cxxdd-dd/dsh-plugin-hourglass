/**
 * Host-wide gate state. One instance belongs to the Host plugin and every
 * conversation awaits the same decision, so a manual mode change wakes all
 * eligible conversations together.
 */

import {
  DEFAULT_CONFIG,
  MODES,
  formatDurationZh,
  normalizeConfig,
  providerMatches,
  scheduleAt,
  clockInBeijing,
} from './schedule.js';

const MAX_TIMER_MS = 2_147_000_000;

/** Create an abort error that follows AbortSignal semantics. */
export function abortReason(signal) {
  if (signal?.reason !== undefined) return signal.reason;
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return error;
}

export class Gate {
  /**
   * @param {object} [rawConfig]
   * @param {{now?: () => number, setTimer?: (fn: () => void, ms: number) => unknown, clearTimer?: (handle: unknown) => void}} [runtime]
   */
  constructor(rawConfig = DEFAULT_CONFIG, runtime = {}) {
    this.config = normalizeConfig(rawConfig);
    this.mode = this.config.mode;
    this.now = runtime.now ?? (() => Date.now());
    this.setTimer = runtime.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = runtime.clearTimer ?? ((handle) => clearTimeout(handle));
    this.waiters = new Map();
    this.nextWaiterId = 0;
    this.disposed = false;
  }

  _schedule(now) {
    return scheduleAt(now, { extraHolidays: this.config.extraHolidays });
  }

  _decideAt(now) {
    const schedule = this._schedule(now);
    if (this.mode === 'allow') {
      return { closed: false, reason: 'manual-allow', opensAt: null, schedule };
    }
    if (this.mode === 'pause') {
      return { closed: true, reason: 'manual-pause', opensAt: null, schedule };
    }
    if (schedule.isPeak) {
      return { closed: true, reason: 'peak', opensAt: schedule.nextChangeAt, schedule };
    }
    return { closed: false, reason: 'off-peak', opensAt: null, schedule };
  }

  /** Effective decision for a concrete model provider at an instant. */
  evaluate(provider, now = this.now()) {
    const decision = this._decideAt(now);
    // An explicit pause is host-wide, including conversations on adapters
    // outside the automatic price-schedule scope. Force-allow and auto leave
    // unrelated providers alone.
    if (decision.reason === 'manual-pause') return decision;
    if (!providerMatches(provider, this.config.providers)) {
      return { closed: false, reason: 'out-of-scope', opensAt: null, schedule: decision.schedule };
    }
    return decision;
  }

  /**
   * Wait until this provider's model step is allowed. Returns immediately in
   * valley/manual-allow/out-of-scope. Aborting removes only this waiter.
   */
  async waitForProvider(provider, signal, meta = {}) {
    if (signal?.aborted) throw abortReason(signal);
    const initial = this.evaluate(provider, this.now());
    if (!initial.closed || this.disposed) {
      return this.disposed ? { ...initial, closed: false, reason: 'plugin-disposed' } : initial;
    }

    return new Promise((resolve, reject) => {
      const waiter = {
        id: ++this.nextWaiterId,
        provider,
        sessionId: meta.sessionId,
        agentId: meta.agentId,
        signal,
        timer: null,
        onAbort: null,
        settled: false,
        since: this.now(),
        resolve,
        reject,
      };
      if (signal !== undefined) {
        waiter.onAbort = () => {
          if (waiter.settled) return;
          this._releaseWaiter(waiter);
          waiter.settled = true;
          reject(abortReason(signal));
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      this.waiters.set(waiter.id, waiter);
      this._rearm(waiter);
    });
  }

  _releaseWaiter(waiter) {
    if (waiter.timer !== null) {
      this.clearTimer(waiter.timer);
      waiter.timer = null;
    }
    if (waiter.signal !== undefined && waiter.onAbort !== null) {
      waiter.signal.removeEventListener('abort', waiter.onAbort);
    }
    this.waiters.delete(waiter.id);
  }

  _resolveWaiter(waiter, decision) {
    if (waiter.settled) return;
    waiter.settled = true;
    this._releaseWaiter(waiter);
    waiter.resolve({ ...decision, closed: false });
  }

  _rearm(waiter) {
    if (waiter.settled) return;
    if (waiter.timer !== null) {
      this.clearTimer(waiter.timer);
      waiter.timer = null;
    }
    if (this.disposed) {
      this._resolveWaiter(waiter, {
        closed: false,
        reason: 'plugin-disposed',
        opensAt: null,
        schedule: this._schedule(this.now()),
      });
      return;
    }
    const now = this.now();
    const decision = this.evaluate(waiter.provider, now);
    if (!decision.closed) {
      this._resolveWaiter(waiter, decision);
      return;
    }
    // Only automatic peak waits have a known automatic opening time.
    // A manual pause stays parked until setMode() or disposal.
    if (decision.reason === 'peak' && decision.opensAt !== null) {
      const delay = Math.min(MAX_TIMER_MS, Math.max(1, decision.opensAt - now));
      waiter.timer = this.setTimer(() => {
        waiter.timer = null;
        this._rearm(waiter);
      }, delay);
    }
  }

  /** Change the process-wide mode and re-evaluate every parked conversation. */
  setMode(mode) {
    if (!MODES.includes(mode)) throw new RangeError(`dsh-plugin-hourglass: unknown mode "${String(mode)}"`);
    if (this.disposed) throw new Error('dsh-plugin-hourglass: gate has been disposed');
    this.mode = mode;
    for (const waiter of [...this.waiters.values()]) this._rearm(waiter);
  }

  /** Release every waiter fail-open when the plugin is unloaded/reloaded. */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const waiter of [...this.waiters.values()]) {
      this._resolveWaiter(waiter, {
        closed: false,
        reason: 'plugin-disposed',
        opensAt: null,
        schedule: this._schedule(this.now()),
      });
    }
  }

  /** JSON-serialisable state for commands and the UI chip. */
  getStatus(now = this.now()) {
    const decision = this._decideAt(now);
    const schedule = decision.schedule;
    return {
      version: 1,
      now,
      mode: this.mode,
      closed: this.disposed ? false : decision.closed,
      reason: this.disposed ? 'plugin-disposed' : decision.reason,
      opensAt: decision.opensAt,
      waiting: this.waiters.size,
      providers: [...this.config.providers],
      schedule: {
        isPeak: schedule.isPeak,
        band: schedule.band,
        reason: schedule.reason,
        window: schedule.window,
        ...(schedule.holiday === undefined ? {} : { holiday: schedule.holiday }),
        date: schedule.date,
        time: schedule.time,
        weekday: schedule.weekday,
        nextChangeAt: schedule.nextChangeAt,
        calendarCovered: schedule.coverage.covered,
        year: schedule.coverage.year,
        coveredYears: [...schedule.coverage.coveredYears],
      },
    };
  }
}

const MODE_LABELS = {
  auto: '自动',
  allow: '强制放行',
  pause: '手动暂停',
};

/** Format a status snapshot as a compact chat reply. */
export function formatStatusZh(status) {
  const s = status.schedule;
  const weekday = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][s.weekday];
  const band = s.isPeak ? '高峰' : '谷期';
  const detail = s.holiday !== undefined
    ? `节假日（${s.holiday}）`
    : s.isPeak
      ? (s.window === 'morning' ? '上午高峰 09:00–12:00' : '下午高峰 14:00–18:00')
      : { weekend: '周末', lunch: '午间谷期 12:00–14:00', 'before-hours': '09:00 前', 'after-hours': '18:00 后' }[s.reason] ?? '空闲时段';
  let gate;
  if (status.reason === 'manual-pause') {
    gate = '已暂停，新的模型调用会一直等待，直到切回自动或放行';
  } else if (status.reason === 'manual-allow') {
    gate = '已强制放行，不受峰谷时段限制';
  } else if (status.closed) {
    gate = status.opensAt === null
      ? '高峰暂停中；下一次放行时间未知'
      : `高峰暂停中；预计 ${formatDurationZh(status.opensAt - status.now)} 后（${clockInBeijing(status.opensAt).time}）自动恢复`;
  } else {
    gate = '放行中，模型调用不受阻挡';
  }
  const lines = [
    `⏳ 错峰闸门 · ${MODE_LABELS[status.mode]}`,
    `北京时间 ${s.date} ${s.time} ${weekday} · ${band}（${detail}）`,
    `状态：${gate}`,
    `等待中的步进：${status.waiting} · 作用范围：${status.providers.join('、')}`,
  ];
  if (!s.calendarCovered) {
    lines.push(`⚠ 内置节假日表仅覆盖 ${s.coveredYears.join('、')} 年；${s.year} 年暂按周末/工作日判断，请更新插件或配置 extraHolidays。`);
  }
  return lines.join('\n');
}
