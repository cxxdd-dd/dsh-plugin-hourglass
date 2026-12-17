import test from 'node:test';
import assert from 'node:assert/strict';

import { Gate, formatStatusZh } from '../src/gate.js';
import { scheduleAt } from '../src/schedule.js';

const at = (iso) => Date.parse(iso);
const VALLEY = '2026-12-17T13:00:00+08:00';
const PEAK = '2026-12-17T10:00:00+08:00';

function fakeRuntime(startIso) {
  let now = at(startIso);
  let nextId = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimer(fn, ms) {
      const id = ++nextId;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer(id) { timers.delete(id) },
    get timerCount() { return timers.size },
    nextTimerAt() {
      const values = [...timers.values()].map((timer) => timer.at).sort((a, b) => a - b);
      return values[0];
    },
    /** Simulate a host timer that woke up before its wall-clock deadline. */
    fireNextEarly(earlyMs) {
      let chosenId;
      let chosen;
      for (const [id, timer] of timers) {
        if (chosen === undefined || timer.at < chosen.at) {
          chosenId = id;
          chosen = timer;
        }
      }
      if (chosen === undefined) throw new Error('no timer to fire');
      timers.delete(chosenId);
      now = Math.max(now, chosen.at - earlyMs);
      chosen.fn();
    },
    /** Move the fake wall clock forward, firing due timers in chronological order. */
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let chosenId;
        let chosen;
        for (const [id, timer] of timers) {
          if (timer.at <= target && (chosen === undefined || timer.at < chosen.at)) {
            chosenId = id;
            chosen = timer;
          }
        }
        if (chosen === undefined) break;
        timers.delete(chosenId);
        now = chosen.at;
        chosen.fn();
      }
      now = target;
    },
    set(value) { now = value },
  };
}

function deferredFlag(promise) {
  const flag = { settled: false, value: undefined, error: undefined };
  promise.then(
    (value) => { flag.settled = true; flag.value = value },
    (error) => { flag.settled = true; flag.error = error },
  );
  return flag;
}

test('valley and off-scope calls pass immediately without creating timers or waiters', async () => {
  const runtime = fakeRuntime(VALLEY);
  const gate = new Gate({}, runtime);
  const controller = new AbortController();
  const decision = await gate.waitForProvider('deepseek-account', controller.signal);
  assert.equal(decision.closed, false);
  assert.equal(decision.reason, 'off-peak');
  assert.equal(gate.getStatus().waiting, 0);
  assert.equal(gate.getStatus().closed, false);
  assert.equal(runtime.timerCount, 0);
  gate.setMode('allow');
  assert.equal((await gate.waitForProvider('deepseek-account', controller.signal)).reason, 'manual-allow');
  gate.dispose();
});

test('auto peak parks the model step and wakes it at the exact 12:00 valley boundary', async () => {
  const runtime = fakeRuntime(PEAK);
  const gate = new Gate({ mode: 'auto' }, runtime);
  const controller = new AbortController();
  const waiting = gate.waitForProvider('deepseek-account', controller.signal);
  const flag = deferredFlag(waiting);
  await Promise.resolve();
  assert.equal(flag.settled, false);
  assert.equal(gate.getStatus().waiting, 1);
  assert.equal(gate.getStatus().closed, true);
  assert.equal(gate.getStatus().opensAt, at('2026-12-17T12:00:00+08:00'));
  assert.equal(runtime.nextTimerAt(), at('2026-12-17T12:00:00+08:00'));
  runtime.advance(at('2026-12-17T11:59:59.999+08:00') - runtime.now());
  await Promise.resolve();
  assert.equal(flag.settled, false);
  assert.equal(gate.getStatus().waiting, 1);
  runtime.advance(1);
  const decision = await waiting;
  assert.equal(decision.reason, 'off-peak');
  assert.equal(decision.schedule.isPeak, false);
  assert.equal(gate.getStatus().waiting, 0);
  assert.equal(runtime.timerCount, 0);
  gate.dispose();
});

test('afternoon peak waits until 18:00, not merely the next hour', async () => {
  const runtime = fakeRuntime('2026-12-17T17:59:59.500+08:00');
  const gate = new Gate({}, runtime);
  const waiting = gate.waitForProvider('deepseek-account');
  const flag = deferredFlag(waiting);
  assert.equal(runtime.nextTimerAt(), at('2026-12-17T18:00:00+08:00'));
  runtime.advance(499);
  assert.equal(flag.settled, false);
  runtime.advance(1);
  assert.equal((await waiting).reason, 'off-peak');
  gate.dispose();
});

test('a Friday afternoon step waits only until 18:00, then the weekend is open for new calls', async () => {
  const runtime = fakeRuntime('2026-12-18T17:00:00+08:00');
  const gate = new Gate({}, runtime);
  const waiting = gate.waitForProvider('deepseek-account');
  const flag = deferredFlag(waiting);
  assert.equal(runtime.nextTimerAt(), at('2026-12-18T18:00:00+08:00'));
  runtime.advance(at('2026-12-18T17:59:59+08:00') - runtime.now());
  assert.equal(flag.settled, false);
  runtime.advance(1000);
  const decision = await waiting;
  assert.equal(decision.reason, 'off-peak');
  assert.equal(decision.schedule.date, '2026-12-18');
  assert.equal(decision.schedule.time, '18:00:00');
  assert.equal(decision.schedule.reason, 'after-hours');
  // A request arriving during the weekend passes immediately, with Monday's opening as the next change.
  runtime.advance(at('2026-12-19T10:00:00+08:00') - runtime.now());
  const weekend = await gate.waitForProvider('deepseek-account');
  assert.equal(weekend.reason, 'off-peak');
  assert.equal(weekend.schedule.reason, 'weekend');
  assert.equal(weekend.schedule.nextChangeAt, at('2026-12-21T09:00:00+08:00'));
  gate.dispose();
});

test('all eligible conversations share one gate and wake together; unrelated provider is untouched', async () => {
  const runtime = fakeRuntime(PEAK);
  const gate = new Gate({}, runtime);
  const first = gate.waitForProvider('deepseek-account', undefined, { sessionId: 's1' });
  const second = gate.waitForProvider('deepseek-official', undefined, { sessionId: 's2' });
  const thirdFlag = deferredFlag(gate.waitForProvider('deepseek-account'));
  await Promise.resolve();
  assert.equal(gate.getStatus().waiting, 3);
  const custom = await gate.waitForProvider('a');
  assert.equal(custom.reason, 'out-of-scope');
  assert.equal(custom.closed, false);
  assert.equal(gate.getStatus().waiting, 3);
  runtime.advance(2 * 60 * 60 * 1000); // 12:00
  assert.equal((await first).reason, 'off-peak');
  assert.equal((await second).reason, 'off-peak');
  await Promise.resolve();
  assert.equal(thirdFlag.settled, true);
  assert.equal(thirdFlag.value.closed, false);
  assert.equal(thirdFlag.value.reason, 'off-peak');
  assert.equal(gate.getStatus().waiting, 0);
  gate.dispose();
});

test('aborting a queued conversation clears only its waiter and timer, and never calls a model', async () => {
  const runtime = fakeRuntime(PEAK);
  const gate = new Gate({}, runtime);
  const controller = new AbortController();
  const aborted = gate.waitForProvider('deepseek-account', controller.signal);
  const survivor = gate.waitForProvider('deepseek-official', new AbortController().signal);
  await Promise.resolve();
  assert.equal(gate.getStatus().waiting, 2);
  const reason = Object.assign(new Error('user cancelled'), { name: 'AbortError' });
  controller.abort(reason);
  await assert.rejects(aborted, (error) => error === reason);
  assert.equal(gate.getStatus().waiting, 1);
  assert.equal(runtime.timerCount, 1);
  runtime.advance(2 * 60 * 60 * 1000);
  assert.equal((await survivor).reason, 'off-peak');
  assert.equal(gate.getStatus().waiting, 0);
  assert.equal(runtime.timerCount, 0);
  gate.dispose();
});

test('an already-aborted signal rejects immediately without parking', async () => {
  const runtime = fakeRuntime(PEAK);
  const gate = new Gate({}, runtime);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(gate.waitForProvider('deepseek-account', controller.signal), { name: 'AbortError' });
  assert.equal(gate.getStatus().waiting, 0);
  assert.equal(runtime.timerCount, 0);
  gate.dispose();
});

test('manual pause parks calls indefinitely and manual allow releases them immediately', async () => {
  const runtime = fakeRuntime(VALLEY);
  const gate = new Gate({}, runtime);
  gate.setMode('pause');
  assert.equal(gate.getStatus().reason, 'manual-pause');
  assert.equal(gate.getStatus().closed, true);
  const first = gate.waitForProvider('deepseek-account');
  const second = gate.waitForProvider('deepseek-official');
  const firstFlag = deferredFlag(first);
  const secondFlag = deferredFlag(second);
  await Promise.resolve();
  assert.equal(gate.getStatus().waiting, 2);
  assert.equal(runtime.timerCount, 0);
  runtime.advance(4 * 60 * 60 * 1000);
  await Promise.resolve();
  assert.equal(firstFlag.settled, false);
  assert.equal(secondFlag.settled, false);
  gate.setMode('allow');
  assert.equal((await first).reason, 'manual-allow');
  assert.equal((await second).reason, 'manual-allow');
  assert.equal(gate.getStatus().waiting, 0);
  assert.equal(gate.getStatus().closed, false);
  assert.equal(gate.getStatus().schedule.isPeak, true); // 17:00 is peak, but manual allow bypasses it
  gate.dispose();
});

test('force-allow during peak bypasses the gate and reports the underlying peak schedule', async () => {
  const runtime = fakeRuntime(PEAK);
  const gate = new Gate({}, runtime);
  gate.setMode('allow');
  assert.equal(gate.getStatus().closed, false);
  assert.equal(gate.getStatus().reason, 'manual-allow');
  assert.equal(gate.getStatus().schedule.isPeak, true);
  assert.equal((await gate.waitForProvider('deepseek-account')).reason, 'manual-allow');
  assert.equal(runtime.timerCount, 0);
  gate.dispose();
});

test('switching auto peak to manual pause cancels its timer; switching to allow releases it', async () => {
  const runtime = fakeRuntime(PEAK);
  const gate = new Gate({}, runtime);
  const waiting = gate.waitForProvider('deepseek-account');
  const flag = deferredFlag(waiting);
  assert.equal(runtime.timerCount, 1);
  gate.setMode('pause');
  assert.equal(runtime.timerCount, 0);
  runtime.advance(2 * 60 * 60 * 1000); // 12:00 comes, but this is an explicit pause
  await Promise.resolve();
  assert.equal(flag.settled, false);
  assert.equal(gate.getStatus().waiting, 1);
  gate.setMode('auto'); // still peak at 12:xx? no: 12:00 is lunch valley, so this opens!
  assert.equal((await waiting).reason, 'off-peak');
  assert.equal(flag.settled, true);
  gate.dispose();
});

test('switching auto peak to pause then allow keeps the same waiter alive and resolves on allow', async () => {
  const runtime = fakeRuntime(PEAK);
  const gate = new Gate({}, runtime);
  const waiting = gate.waitForProvider('deepseek-account');
  const flag = deferredFlag(waiting);
  gate.setMode('pause');
  runtime.advance(30_000);
  assert.equal(runtime.timerCount, 0);
  assert.equal(flag.settled, false);
  gate.setMode('allow');
  assert.equal((await waiting).reason, 'manual-allow');
  gate.dispose();
});

test('switching pause back to auto during actual peak re-arms the automatic wake timer', async () => {
  const runtime = fakeRuntime(PEAK);
  const gate = new Gate({ mode: 'pause' }, runtime);
  const waiting = gate.waitForProvider('deepseek-account');
  const flag = deferredFlag(waiting);
  runtime.advance(30_000);
  assert.equal(runtime.timerCount, 0);
  gate.setMode('auto');
  assert.equal(runtime.timerCount, 1);
  assert.equal(runtime.nextTimerAt(), at('2026-12-17T12:00:00+08:00'));
  runtime.advance(at('2026-12-17T12:00:00+08:00') - runtime.now());
  assert.equal((await waiting).reason, 'off-peak');
  assert.equal(flag.settled, true);
  gate.dispose();
});

test('a new step after lunch is gated again at 14:00 and survives an early timer firing', async () => {
  const runtime = fakeRuntime('2026-12-17T12:00:00+08:00');
  const gate = new Gate({}, runtime);
  assert.equal((await gate.waitForProvider('deepseek-account')).reason, 'off-peak');
  runtime.advance(2 * 60 * 60 * 1000);
  const waiting = gate.waitForProvider('deepseek-account');
  const flag = deferredFlag(waiting);
  assert.equal(runtime.nextTimerAt(), at('2026-12-17T18:00:00+08:00'));
  // Simulate a host timer firing 250 ms early; the gate re-arms until truly open.
  runtime.advance(at('2026-12-17T18:00:00+08:00') - runtime.now() - 250);
  runtime.fireNextEarly(250);
  assert.equal(flag.settled, false);
  assert.equal(runtime.nextTimerAt(), at('2026-12-17T18:00:00+08:00'));
  assert.equal(gate.getStatus().waiting, 1);
  runtime.advance(250);
  assert.equal((await waiting).reason, 'off-peak');
  assert.equal(runtime.timerCount, 0);
  gate.dispose();
});

test('provider patterns opt in custom adapters; official gate state is unchanged', async () => {
  const runtime = fakeRuntime(PEAK);
  const gate = new Gate({ providers: ['deepseek-*', 'my-local'] }, runtime);
  assert.equal(gate.getStatus().closed, true);
  const outside = await gate.waitForProvider('openai');
  assert.equal(outside.closed, false);
  assert.equal(outside.reason, 'out-of-scope');
  const reseller = gate.waitForProvider('deepseek-reseller');
  const local = gate.waitForProvider('my-local');
  const resellerFlag = deferredFlag(reseller);
  const localFlag = deferredFlag(local);
  await Promise.resolve();
  assert.equal(resellerFlag.settled, false);
  assert.equal(localFlag.settled, false);
  assert.equal(gate.getStatus().waiting, 2);
  gate.setMode('allow');
  assert.equal((await reseller).reason, 'manual-allow');
  assert.equal((await local).reason, 'manual-allow');
  gate.dispose();
});

test('manual pause also parks out-of-scope providers because scope is checked first', async () => {
  const runtime = fakeRuntime(VALLEY);
  const gate = new Gate({ providers: ['deepseek-official'] }, runtime);
  gate.setMode('pause');
  const waiting = gate.waitForProvider('a');
  const flag = deferredFlag(waiting);
  await Promise.resolve();
  assert.equal(flag.settled, false);
  gate.setMode('auto'); // valley -> allow all
  assert.equal((await waiting).reason, 'out-of-scope');
  gate.dispose();
});

test('dispose unblocks all waiters fail-open and clears timers and abort listeners', async () => {
  const runtime = fakeRuntime(PEAK);
  const gate = new Gate({}, runtime);
  const controller = new AbortController();
  const waiting = gate.waitForProvider('deepseek-account', controller.signal);
  const second = gate.waitForProvider('deepseek-official');
  assert.equal(runtime.timerCount, 2);
  gate.dispose();
  assert.equal((await waiting).reason, 'plugin-disposed');
  assert.equal((await second).reason, 'plugin-disposed');
  assert.equal(runtime.timerCount, 0);
  assert.equal(gate.getStatus().waiting, 0);
  assert.equal(gate.getStatus().closed, false);
  assert.equal((await gate.waitForProvider('deepseek-account', controller.signal)).reason, 'plugin-disposed');
  assert.throws(() => gate.setMode('auto'), /disposed/);
  controller.abort(); // listener was removed and cannot affect a settled waiter
  gate.dispose(); // idempotent
});

test('extraHolidays keeps a weekday vacation in valley and removes its auto timer', async () => {
  const runtime = fakeRuntime('2028-01-03T10:00:00+08:00'); // Monday, not in built-in calendar
  const open = new Gate({}, runtime);
  const autoWaiting = open.waitForProvider('deepseek-account');
  const autoFlag = deferredFlag(autoWaiting);
  assert.equal(open.getStatus().closed, true);
  assert.equal(open.getStatus().schedule.calendarCovered, false);
  assert.equal(runtime.timerCount, 1);
  open.dispose();
  await autoWaiting;
  assert.equal(autoFlag.settled, true);

  const vacation = new Gate({ extraHolidays: ['2028-01-03'] }, runtime);
  assert.equal(vacation.getStatus().closed, false);
  assert.equal(vacation.getStatus().schedule.isPeak, false);
  assert.equal((await vacation.waitForProvider('deepseek-account')).reason, 'off-peak');
  vacation.dispose();
});

test('status is JSON-serialisable and command text explains auto, forced allow, pause, holidays and coverage', () => {
  const runtime = fakeRuntime(PEAK);
  const gate = new Gate({}, runtime);
  const status = gate.getStatus();
  assert.deepEqual(JSON.parse(JSON.stringify(status)), status);
  assert.equal(status.mode, 'auto');
  assert.equal(status.providers.length, 2);
  assert.match(formatStatusZh(status), /高峰暂停中/);
  assert.match(formatStatusZh(status), /12:00:00/);
  gate.setMode('allow');
  assert.match(formatStatusZh(gate.getStatus()), /已强制放行/);
  gate.setMode('pause');
  assert.match(formatStatusZh(gate.getStatus()), /已暂停/);
  gate.dispose();

  const holidayRuntime = fakeRuntime('2026-10-01T10:00:00+08:00');
  const holidayGate = new Gate({}, holidayRuntime);
  assert.match(formatStatusZh(holidayGate.getStatus()), /节假日（国庆节）/);
  holidayGate.dispose();

  const futureRuntime = fakeRuntime('2028-01-03T10:00:00+08:00');
  const futureGate = new Gate({}, futureRuntime);
  assert.match(formatStatusZh(futureGate.getStatus()), /仅覆盖 2026、2027 年/);
  futureGate.dispose();
  assert.equal(scheduleAt(at(PEAK)).isPeak, true);
});

test('setMode rejects unknown values and an unhandled waiting step never spins a timer', async () => {
  const runtime = fakeRuntime(PEAK);
  const gate = new Gate({}, runtime);
  assert.throws(() => gate.setMode('sleep'), /unknown mode/);
  const unhandled = gate.waitForProvider('deepseek-account');
  unhandled.catch(() => {});
  gate.dispose();
  await unhandled;
});
