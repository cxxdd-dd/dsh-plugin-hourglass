import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BEIJING_OFFSET_MS,
  COVERED_YEARS,
  DEFAULT_CONFIG,
  HOLIDAY_RANGES,
  MODES,
  clockInBeijing,
  formatDurationZh,
  holidayNameFor,
  isPeakAt,
  normalizeConfig,
  providerMatches,
  scheduleAt,
} from '../src/schedule.js';

const at = (iso) => Date.parse(iso);

test('Beijing clock conversion is fixed UTC+8 and independent of the host timezone', () => {
  const midnightUtc = Date.UTC(2026, 11, 16, 16, 0, 0);
  assert.equal(BEIJING_OFFSET_MS, 28800000);
  assert.deepEqual(
    { date: clockInBeijing(midnightUtc).date, time: clockInBeijing(midnightUtc).time, weekday: clockInBeijing(midnightUtc).weekday },
    { date: '2026-12-17', time: '00:00:00', weekday: 4 },
  );
  assert.equal(clockInBeijing(Date.parse('2026-12-17T13:21:09.999+08:00')).time, '13:21:09');
  assert.throws(() => clockInBeijing(Number.NaN), RangeError);
});

test('Thursday 2026-12-17: both peak windows, lunch valley, and exact half-open boundaries', () => {
  const cases = [
    ['2026-12-17T08:59:59.999+08:00', false, 'before-hours', '2026-12-17T09:00:00+08:00'],
    ['2026-12-17T09:00:00.000+08:00', true, 'weekday-window', '2026-12-17T12:00:00+08:00'],
    ['2026-12-17T11:59:59.999+08:00', true, 'weekday-window', '2026-12-17T12:00:00+08:00'],
    ['2026-12-17T12:00:00.000+08:00', false, 'lunch', '2026-12-17T14:00:00+08:00'],
    ['2026-12-17T13:59:59.999+08:00', false, 'lunch', '2026-12-17T14:00:00+08:00'],
    ['2026-12-17T14:00:00.000+08:00', true, 'weekday-window', '2026-12-17T18:00:00+08:00'],
    ['2026-12-17T17:59:59.999+08:00', true, 'weekday-window', '2026-12-17T18:00:00+08:00'],
    ['2026-12-17T18:00:00.000+08:00', false, 'after-hours', '2026-12-18T09:00:00+08:00'],
  ];
  for (const [iso, expectedPeak, expectedReason, expectedNext] of cases) {
    const snapshot = scheduleAt(at(iso));
    assert.equal(snapshot.isPeak, expectedPeak, iso);
    assert.equal(snapshot.reason, expectedReason, iso);
    assert.equal(snapshot.nextChangeAt, at(expectedNext), iso);
    assert.equal(snapshot.band, expectedPeak ? 'peak' : 'valley', iso);
    assert.equal(snapshot.coverage.covered, true, iso);
  }
  assert.equal(scheduleAt(at('2026-12-17T09:30:00+08:00')).window, 'morning');
  assert.equal(scheduleAt(at('2026-12-17T14:30:00+08:00')).window, 'afternoon');
  assert.equal(scheduleAt(at('2026-12-17T12:30:00+08:00')).window, null);
});

test('UTC timestamps are classified after conversion to Beijing time', () => {
  assert.equal(isPeakAt(Date.parse('2026-12-17T01:00:00Z')), true); // 09:00 Beijing
  assert.equal(isPeakAt(Date.parse('2026-12-16T17:00:00Z')), false); // 01:00 Beijing
  assert.equal(isPeakAt(Date.parse('2026-12-17T10:00:00Z')), false); // 18:00 Beijing
});

test('Friday evening and the whole weekend roll forward to Monday 09:00', () => {
  // The last Friday peak step resumes at 18:00; after that the weekend is open.
  assert.equal(scheduleAt(at('2026-12-18T17:59:59.999+08:00')).nextChangeAt, at('2026-12-18T18:00:00+08:00'));
  const fridayEvening = scheduleAt(at('2026-12-18T18:00:00+08:00'));
  assert.equal(fridayEvening.isPeak, false);
  assert.equal(fridayEvening.nextChangeAt, at('2026-12-21T09:00:00+08:00'));
  const saturday = scheduleAt(at('2026-12-19T10:00:00+08:00'));
  assert.equal(saturday.isPeak, false);
  assert.equal(saturday.reason, 'weekend');
  assert.equal(saturday.nextChangeAt, at('2026-12-21T09:00:00+08:00'));
  const sunday = scheduleAt(at('2026-12-20T16:00:00+08:00'));
  assert.equal(sunday.reason, 'weekend');
  assert.equal(sunday.nextChangeAt, at('2026-12-21T09:00:00+08:00'));
  assert.equal(scheduleAt(at('2026-12-21T09:00:00+08:00')).isPeak, true);
});

test('weekday after-hours rolls to the next weekday, not always to the next day', () => {
  assert.equal(scheduleAt(at('2026-12-21T19:00:00+08:00')).nextChangeAt, at('2026-12-22T09:00:00+08:00'));
  assert.equal(scheduleAt(at('2026-12-24T19:00:00+08:00')).nextChangeAt, at('2026-12-25T09:00:00+08:00'));
  assert.equal(scheduleAt(at('2026-12-25T19:00:00+08:00')).nextChangeAt, at('2026-12-28T09:00:00+08:00'));
});

test('2026 National Day is off-peak all day and resumes on the next working morning', () => {
  const holiday = scheduleAt(at('2026-10-01T10:00:00+08:00'));
  assert.equal(holiday.isPeak, false);
  assert.equal(holiday.reason, 'holiday');
  assert.equal(holiday.holiday, '国庆节');
  assert.equal(holiday.nextChangeAt, at('2026-10-08T09:00:00+08:00'));
  assert.equal(scheduleAt(at('2026-09-30T17:00:00+08:00')).nextChangeAt, at('2026-09-30T18:00:00+08:00'));
  assert.equal(scheduleAt(at('2026-09-30T18:30:00+08:00')).nextChangeAt, at('2026-10-08T09:00:00+08:00'));
});

test('every official 2026 and 2027 holiday date is valley, including a weekday Chinese New Year', () => {
  for (const range of HOLIDAY_RANGES) {
    const start = at(`${range.start}T10:30:00+08:00`);
    const end = at(`${range.end}T10:30:00+08:00`);
    for (let day = start; day <= end; day += 86400000) {
      const snapshot = scheduleAt(day);
      assert.equal(snapshot.isPeak, false, snapshot.date);
      assert.equal(snapshot.reason, 'holiday', snapshot.date);
      assert.equal(snapshot.holiday, range.name, snapshot.date);
    }
  }
  assert.deepEqual(COVERED_YEARS, [2026, 2027]);
  const springFestival2027 = scheduleAt(at('2027-02-08T10:00:00+08:00')); // Monday
  assert.equal(springFestival2027.isPeak, false);
  assert.equal(springFestival2027.nextChangeAt, at('2027-02-15T09:00:00+08:00'));
  assert.equal(isPeakAt(at('2027-06-09T10:00:00+08:00')), false); // Dragon Boat, Wednesday
  assert.equal(scheduleAt(at('2027-06-09T10:00:00+08:00')).nextChangeAt, at('2027-06-10T09:00:00+08:00'));
});

test('weekend make-up working days are still valley: 2027-02-14 and 2026-05-09', () => {
  // Sunday 2027-02-14 is an official make-up workday between Spring Festival and Monday.
  const sundayMakeup = scheduleAt(at('2027-02-14T10:00:00+08:00'));
  assert.equal(sundayMakeup.weekday, 0);
  assert.equal(sundayMakeup.isPeak, false);
  assert.equal(sundayMakeup.reason, 'weekend');
  assert.equal(sundayMakeup.nextChangeAt, at('2027-02-15T09:00:00+08:00'));
  // Some make-up workdays are not adjacent to their holiday, e.g. 2026-05-09 (Saturday).
  const saturdayMakeup = scheduleAt(at('2026-05-09T10:00:00+08:00'));
  assert.equal(saturdayMakeup.weekday, 6);
  assert.equal(saturdayMakeup.isPeak, false);
  assert.equal(saturdayMakeup.nextChangeAt, at('2026-05-11T09:00:00+08:00'));
});

test('a normal weekday immediately before a holiday ends at 18:00', () => {
  // 2026-02-13 is Friday and a normal working day; holiday starts Sunday 02-15.
  const friday = scheduleAt(at('2026-02-13T16:00:00+08:00'));
  assert.equal(friday.isPeak, true);
  assert.equal(friday.nextChangeAt, at('2026-02-13T18:00:00+08:00'));
  const saturday = scheduleAt(at('2026-02-14T10:00:00+08:00'));
  assert.equal(saturday.reason, 'weekend');
  const sunday = scheduleAt(at('2026-02-15T10:00:00+08:00'));
  assert.equal(sunday.reason, 'holiday');
});

test('uncovered years use the weekday/weekend fallback and say so', () => {
  const future = scheduleAt(at('2028-01-03T10:00:00+08:00')); // Monday
  assert.equal(future.isPeak, true);
  assert.equal(future.coverage.year, 2028);
  assert.equal(future.coverage.covered, false);
  assert.deepEqual(future.coverage.coveredYears, [2026, 2027]);
  assert.equal(holidayNameFor('2028-01-01'), undefined);
});

test('extraHolidays supplements the official calendar and validates dates', () => {
  const future = scheduleAt(at('2028-01-03T10:00:00+08:00'), { extraHolidays: ['2028-01-03'] });
  assert.equal(future.isPeak, false);
  assert.equal(future.reason, 'holiday');
  assert.equal(future.holiday, '自定义假日');
  assert.equal(future.nextChangeAt, at('2028-01-04T09:00:00+08:00'));
  assert.throws(() => isPeakAt(at('2026-12-17T10:00:00+08:00'), ['2026-02-30']), RangeError);
});

test('normalizeConfig applies safe defaults and rejects typos or malformed values', () => {
  assert.deepEqual(normalizeConfig(undefined), DEFAULT_CONFIG);
  assert.equal(Object.isFrozen(normalizeConfig()), true);
  assert.deepEqual([...MODES], ['auto', 'allow', 'pause']);
  assert.deepEqual(normalizeConfig({ mode: 'pause', providers: ['*'], extraHolidays: ['2028-01-03', '2028-01-03', '2028-01-04'] }), {
    mode: 'pause', providers: ['*'], extraHolidays: ['2028-01-03', '2028-01-04'],
  });
  assert.throws(() => normalizeConfig({ mode: 'off' }), TypeError);
  assert.throws(() => normalizeConfig({ mode: 'auto', provider: [] }), /unknown config key/);
  assert.throws(() => normalizeConfig({ providers: 'deepseek-account' }), /must be an array/);
  assert.throws(() => normalizeConfig({ providers: [''] }), /non-empty/);
  assert.throws(() => normalizeConfig({ providers: ['deep*seek'] }), /trailing/);
  assert.throws(() => normalizeConfig({ extraHolidays: ['2026-02-30'] }), /invalid extraHolidays/);
  assert.throws(() => normalizeConfig({ extraHolidays: '2028-01-03' }), /must be an array/);
  assert.throws(() => normalizeConfig([]), /must be an object/);
});

test('provider matching targets only official adapters by default and supports opt-in patterns', () => {
  assert.equal(providerMatches('deepseek-account', DEFAULT_CONFIG.providers), true);
  assert.equal(providerMatches('deepseek-official', DEFAULT_CONFIG.providers), true);
  assert.equal(providerMatches('a', DEFAULT_CONFIG.providers), false);
  assert.equal(providerMatches('deepseek-reseller', DEFAULT_CONFIG.providers), false);
  assert.equal(providerMatches(undefined, DEFAULT_CONFIG.providers), false);
  assert.equal(providerMatches('anything', ['*']), true);
  assert.equal(providerMatches('deepseek-reseller', ['deepseek-*']), true);
  assert.equal(providerMatches('deepseek-', ['deepseek-*']), true);
  assert.equal(providerMatches('x-deepseek-reseller', ['deepseek-*']), false);
});

test('duration text is compact and useful for command replies', () => {
  assert.equal(formatDurationZh(0), '0 秒');
  assert.equal(formatDurationZh(45_000), '45 秒');
  assert.equal(formatDurationZh(90_000), '1 分钟 30 秒');
  assert.equal(formatDurationZh(3_900_000), '1 小时 5 分钟');
  assert.equal(formatDurationZh(93_600_000), '1 天 2 小时');
});
