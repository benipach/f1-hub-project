// Session dates, from what the season files hold to what is actually known.
//
// What the season files hold (test/dates.test.ts keeps checking it):
//   - Every date is UTC with "Z" (main normalized 2026 on 13/10/2026).
//   - Sessions loaded from Ergast (scripts/lib/jolpica.ts): when Ergast doesn't
//     know the start time it writes midnight (every race before 2005, most
//     qualifying sessions from 2005 to 2025 and three sprints), so only the day
//     is known. Their endDate is made up, start + 1 h (+ 4 h for races), and
//     written by toISOString, with milliseconds: "2025-03-16T08:00:00.000Z".
//   - Sessions synced with OpenF1 by the auto-fill (2026 on) have a real start
//     and end, written to the second: "2026-03-08T06:00:00Z".
//   - Historical practice sessions have no date, and qualifying from 1994 to
//     2005 sometimes has null.

/** When a session takes place, as precisely as the data knows it. */
export type SessionTime =
    /** Start (and, when known, end) in UTC: "2026-10-25T19:00:00Z". */
    | { readonly kind: 'datetime'; readonly start: string; readonly end: string | null }
    /** Only the day is known ("1998-03-08"): the source has no start time. */
    | { readonly kind: 'date'; readonly date: string };

const UTC = /(?:\.\d{3})?Z$/;
const UTC_MIDNIGHT = /T00:00:00(?:\.0+)?Z$/;
const MADE_UP_END = /\.\d{3}Z$/;

/** Whether an endDate is the real end of the session (OpenF1), not Ergast's guess. */
export function isRealEnd(endDate: string | null | undefined): endDate is string {
    return !!endDate && !MADE_UP_END.test(endDate);
}

/** A raw date to UTC, to the second: "2025-03-16T08:00:00.000Z" → "2025-03-16T08:00:00Z". */
export function toUtc(raw: string): string {
    const date = new Date(raw);
    if (!UTC.test(raw) || Number.isNaN(date.getTime())) throw new Error(`Not a UTC date: "${raw}"`);
    return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * A session's `date` and `endDate` as one SessionTime, or null when the
 * session has no date at all.
 */
export function normalizeSessionTime(date: string | null | undefined, endDate?: string | null): SessionTime | null {
    if (!date) return null;
    // A real end means OpenF1 gave the time, so even midnight is a time.
    if (!isRealEnd(endDate)) {
        if (UTC_MIDNIGHT.test(date)) return { kind: 'date', date: date.slice(0, 10) };
        return { kind: 'datetime', start: toUtc(date), end: null };
    }
    return { kind: 'datetime', start: toUtc(date), end: toUtc(endDate) };
}
