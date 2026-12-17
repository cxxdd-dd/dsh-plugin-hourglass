/**
 * DeepSeek's published off-peak schedule, with no runtime dependencies.
 *
 * All boundaries are Beijing time (UTC+8, no daylight saving time):
 *   peak    Monday–Friday, 09:00–12:00 and 14:00–18:00
 *   valley  everything else, including weekends and Chinese public holidays
 *
 * Make-up working days that fall on a weekend stay in the valley: the
 * official rule is based on the weekday and public holidays, not on whether
 * an employer asks someone to work that Saturday or Sunday.
 */

export const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export const DEFAULT_PROVIDERS = Object.freeze([
  'deepseek-account',
  'deepseek-official',
]);

export const MODES = Object.freeze(['auto', 'allow', 'pause']);

/** Official public-holiday rest days, inclusive. Weekend make-up workdays are intentionally omitted. */
export const HOLIDAY_RANGES = Object.freeze([
  // 2026 — 国办发明电〔2025〕7号
  Object.freeze({ year: 2026, name: '元旦', start: '2026-01-01', end: '2026-01-03' }),
  Object.freeze({ year: 2026, name: '春节', start: '2026-02-15', end: '2026-02-23' }),
  Object.freeze({ year: 2026, name: '清明节', start: '2026-04-04', end: '2026-04-06' }),
  Object.freeze({ year: 2026, name: '劳动节', start: '2026-05-01', end: '2026-05-05' }),
  Object.freeze({ year: 2026, name: '端午节', start: '2026-06-19', end: '2026-06-21' }),
  Object.freeze({ year: 2026, name: '中秋节', start: '2026-09-25', end: '2026-09-27' }),
  Object.freeze({ year: 2026, name: '国庆节', start: '2026-10-01', end: '2026-10-07' }),
  // 2027 — 国办发明电〔2026〕10号
  Object.freeze({ year: 2027, name: '元旦', start: '2027-01-01', end: '2027-01-03' }),
  Object.freeze({ year: 2027, name: '春节', start: '2027-02-05', end: '2027-02-13' }),
  Object.freeze({ year: 2027, name: '清明节', start: '2027-04-03', end: '2027-04-05' }),
  Object.freeze({ year: 2027, name: '劳动节', start: '2027-05-01', end: '2027-05-05' }),
  Object.freeze({ year: 2027, name: '端午节', start: '2027-06-09', end: '2027-06-09' }),
  Object.freeze({ year: 2027, name: '中秋节', start: '2027-09-15', end: '2027-09-15' }),
  Object.freeze({ year: 2027, name: '国庆节', start: '2027-10-01', end: '2027-10-07' }),
]);

export const COVERED_YEARS = Object.freeze([2026, 2027]);

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/u;

function parseDateKeyUtc(key) {
  if (typeof key !== 'string') return undefined;
  const match = DATE_KEY_RE.exec(key);
  if (match === null) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const value = Date.UTC(year, month - 1, day);
  const date = new Date(value);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return undefined;
  }
  return value;
}

function expandHolidayRanges(ranges) {
  const dates = new Map();
  for (const range of ranges) {
    const start = parseDateKeyUtc(range.start);
    const end = parseDateKeyUtc(range.end);
    if (start === undefined || end === undefined || end < start) {
      throw new RangeError(`dsh-plugin-hourglass: invalid holiday range ${range.start}..${range.end}`);
    }
    for (let value = start; value <= end; value += DAY_MS) {
      const key = new Date(value).toISOString().slice(0, 10);
      dates.set(key, { name: range.name, year: range.year });
    }
  }
  return dates;
}

const BUILTIN_HOLIDAYS = expandHolidayRanges(HOLIDAY_RANGES);

function pad2(value) {
  return String(value).padStart(2, '0');
}

/**
 * Convert an epoch-millisecond instant to Beijing wall-clock fields.
 * @param {number} now epoch milliseconds
 */
export function clockInBeijing(now) {
  if (typeof now !== 'number' || !Number.isFinite(now)) {
    throw new RangeError('dsh-plugin-hourglass: now must be a finite epoch-millisecond number');
  }
  const date = new Date(now + BEIJING_OFFSET_MS);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  return {
    year,
    month,
    day,
    weekday: date.getUTCDay(),
    hours: date.getUTCHours(),
    minutes: date.getUTCMinutes(),
    seconds: date.getUTCSeconds(),
    date: `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`,
    time: `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}:${pad2(date.getUTCSeconds())}`,
    minutesOfDay: date.getUTCHours() * 60 + date.getUTCMinutes(),
  };
}

/**
 * Resolve the holiday name for a Beijing calendar date.
 * @param {string} dateKey YYYY-MM-DD
 * @param {Iterable<string>} [extraHolidays]
 */
export function holidayNameFor(dateKey, extraHolidays = []) {
  const builtin = BUILTIN_HOLIDAYS.get(dateKey);
  if (builtin !== undefined) return builtin.name;
  for (const extra of extraHolidays) {
    if (extra === dateKey) return '自定义假日';
  }
  return undefined;
}

function phaseAt(now, extraSet) {
  const clock = clockInBeijing(now);
  const extra = extraSet?.has(clock.date) === true;
  const holiday = holidayNameFor(clock.date, extra ? [clock.date] : []);
  const weekend = clock.weekday === 0 || clock.weekday === 6;
  let isPeak = false;
  let window = null;
  let reason;

  if (holiday !== undefined) {
    reason = 'holiday';
  } else if (weekend) {
    reason = 'weekend';
  } else if (clock.minutesOfDay >= 9 * 60 && clock.minutesOfDay < 12 * 60) {
    isPeak = true;
    window = 'morning';
    reason = 'weekday-window';
  } else if (clock.minutesOfDay >= 14 * 60 && clock.minutesOfDay < 18 * 60) {
    isPeak = true;
    window = 'afternoon';
    reason = 'weekday-window';
  } else if (clock.minutesOfDay >= 12 * 60 && clock.minutesOfDay < 14 * 60) {
    reason = 'lunch';
  } else if (clock.minutesOfDay < 9 * 60) {
    reason = 'before-hours';
  } else {
    reason = 'after-hours';
  }

  return { isPeak, window, reason, holiday, clock };
}

function normalizeExtraHolidays(extraHolidays) {
  if (extraHolidays === undefined) return new Set();
  const set = new Set();
  for (const key of extraHolidays) {
    if (parseDateKeyUtc(key) === undefined) {
      throw new RangeError(`dsh-plugin-hourglass: invalid extra holiday date ${String(key)}`);
    }
    set.add(key);
  }
  return set;
}

/** Whether the official schedule is in a peak window at this instant. */
export function isPeakAt(now, extraHolidays = []) {
  return phaseAt(now, normalizeExtraHolidays(extraHolidays)).isPeak;
}

/**
 * Find the next instant at which the peak/valley classification flips.
 * Schedule transitions only occur at whole-minute boundaries.
 */
function findNextChange(now, isPeak, extraSet) {
  let boundary = (Math.floor(now / MINUTE_MS) + 1) * MINUTE_MS;
  const limit = 370 * 24 * 60; // generous bound; official valleys never come close to this
  for (let step = 0; step < limit; step++, boundary += MINUTE_MS) {
    if (phaseAt(boundary, extraSet).isPeak !== isPeak) return boundary;
  }
  return null;
}

/**
 * Complete, serialisable schedule snapshot for one instant.
 * @param {number} [now]
 * @param {{extraHolidays?: readonly string[]}} [options]
 */
export function scheduleAt(now = Date.now(), options = {}) {
  const extraSet = normalizeExtraHolidays(options.extraHolidays);
  const phase = phaseAt(now, extraSet);
  const { year } = phase.clock;
  return {
    now,
    isPeak: phase.isPeak,
    band: phase.isPeak ? 'peak' : 'valley',
    reason: phase.reason,
    window: phase.window,
    holiday: phase.holiday,
    date: phase.clock.date,
    time: phase.clock.time,
    weekday: phase.clock.weekday,
    nextChangeAt: findNextChange(now, phase.isPeak, extraSet),
    coverage: {
      year,
      covered: COVERED_YEARS.includes(year),
      coveredYears: [...COVERED_YEARS],
    },
  };
}

export const DEFAULT_CONFIG = Object.freeze({
  mode: 'auto',
  providers: DEFAULT_PROVIDERS,
  extraHolidays: Object.freeze([]),
});

function normalizeProviders(value) {
  if (value === undefined) return [...DEFAULT_PROVIDERS];
  if (!Array.isArray(value)) {
    throw new TypeError('dsh-plugin-hourglass: config.providers must be an array of provider IDs or patterns');
  }
  const result = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw new TypeError('dsh-plugin-hourglass: config.providers entries must be non-empty strings');
    }
    const pattern = item.trim();
    const firstStar = pattern.indexOf('*');
    if (firstStar !== -1 && firstStar !== pattern.length - 1) {
      throw new TypeError(`dsh-plugin-hourglass: provider pattern "${pattern}" only supports a trailing *`);
    }
    if (!result.includes(pattern)) result.push(pattern);
  }
  return result;
}

function normalizeExtraHolidayList(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new TypeError('dsh-plugin-hourglass: config.extraHolidays must be an array of YYYY-MM-DD dates');
  }
  const result = [];
  for (const item of value) {
    if (parseDateKeyUtc(item) === undefined) {
      throw new TypeError(`dsh-plugin-hourglass: invalid extraHolidays date "${String(item)}" (expected YYYY-MM-DD)`);
    }
    if (!result.includes(item)) result.push(item);
  }
  return result;
}

/**
 * Validate the plugin's small, optional config. Invalid values fail loudly
 * instead of silently turning an intended pause into an open gate.
 */
export function normalizeConfig(raw) {
  if (raw !== undefined && raw !== null && (typeof raw !== 'object' || Array.isArray(raw))) {
    throw new TypeError('dsh-plugin-hourglass: plugin config must be an object');
  }
  const input = raw ?? {};
  for (const key of Object.keys(input)) {
    if (!['mode', 'providers', 'extraHolidays'].includes(key)) {
      throw new TypeError(`dsh-plugin-hourglass: unknown config key "${key}"`);
    }
  }
  const mode = input.mode ?? DEFAULT_CONFIG.mode;
  if (!MODES.includes(mode)) {
    throw new TypeError(`dsh-plugin-hourglass: config.mode must be one of ${MODES.join(', ')}`);
  }
  return Object.freeze({
    mode,
    providers: Object.freeze(normalizeProviders(input.providers)),
    extraHolidays: Object.freeze(normalizeExtraHolidayList(input.extraHolidays)),
  });
}

/** Match a concrete model provider against the configured exact IDs and trailing-* patterns. */
export function providerMatches(provider, patterns) {
  if (typeof provider !== 'string' || provider.length === 0) return false;
  for (const pattern of patterns) {
    if (pattern === '*' || pattern === provider) return true;
    if (pattern.endsWith('*') && provider.startsWith(pattern.slice(0, -1))) return true;
  }
  return false;
}

/** Human-readable duration for slash-command output. */
export function formatDurationZh(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts = [];
  if (days > 0) parts.push(`${days} 天`);
  if (hours > 0) parts.push(`${hours} 小时`);
  if (minutes > 0) parts.push(`${minutes} 分钟`);
  if (seconds > 0 || parts.length === 0) parts.push(`${seconds} 秒`);
  return parts.join(' ');
}
