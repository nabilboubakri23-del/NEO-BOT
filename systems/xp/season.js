/**
 * Weekly season clock: a season runs from Monday 00:00 to the next Monday 00:00
 * in SEASON.timeZone. Pure functions of a timestamp.
 */

import { SEASON } from './xpRules.js';

const DAY = 86_400_000;
const formatters = new Map();

const partsOf = (now, timeZone) => {
    if (!formatters.has(timeZone)) {
        formatters.set(timeZone, new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    }
    const p = Object.fromEntries(formatters.get(timeZone).formatToParts(new Date(now)).map((x) => [x.type, x.value]));
    return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
};

/** Local calendar day "YYYY-MM-DD" (daily limits reset at local midnight). */
export const dayKey = (now, timeZone = SEASON.timeZone) => {
    const { y, m, d } = partsOf(now, timeZone);
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

/** { startedAt, endsAt } of the season that contains `now`. */
export const seasonBounds = (now, timeZone = SEASON.timeZone) => {
    const { y, m, d, h, mi, s } = partsOf(now, timeZone);
    const localAsUtc = Date.UTC(y, m - 1, d, h, mi, s);
    const offset = localAsUtc - Math.floor(now / 1000) * 1000; // zone offset at `now`
    const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
    const sinceMonday = (weekday + 6) % 7;
    const startedAt = Date.UTC(y, m - 1, d - sinceMonday) - offset;
    return { startedAt, endsAt: startedAt + SEASON.days * DAY };
};
