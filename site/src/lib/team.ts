// A team's profile: everything its page shows, counted from the season files
// (the rounds lib/driver.ts already builds once per build, team ids resolved).
// Section 1, the hero, approved 30/11/2026 (mockup: the owner's
// _design/team-f1/hero.html).
//
// The constructors' championship of each year: race + sprint points; a team
// excluded that year (data/exclusions.json, McLaren 2007) scores nothing and
// isn't ranked. Ties: more wins, then the name. Titles are seasons-index.json's
// (decided, the same rule as careers.json), so a title won with races to go counts.

import { existsSync, readFileSync } from 'node:fs';
import { loadSeasonsIndex } from '@f1hub/shared/data/load';
import { context, type Round } from './driver';
import { namesIn, teamLogo } from './home';

export type TeamCar = { readonly pos: number; readonly out: string | null };

export type TeamRace = {
    readonly year: number;
    /** "Qatar" / "Catar": the short name, for "Qatar GP" / "GP de Catar". */
    readonly short: string;
    readonly iso: string | null;
    /** Its cars, best finish first (two, or more in the early 90s). */
    readonly cars: readonly TeamCar[];
    readonly pts: number;
    readonly win: boolean;
};

export type TeamYear = {
    readonly year: number;
    /** Among constructors; null when excluded. */
    readonly pos: number | null;
    readonly pts: number;
    readonly done: boolean;
    readonly rounds: number;
    readonly raced: number;
    /** Still in play for a team, under the current rules: 43 a race (1st + 2nd), 15 a sprint. */
    readonly inPlay: number;
    readonly wins: number;
    readonly podiums: number;
    readonly poles: number;
    readonly champion: boolean;
    /** Its drivers that year, by races then first race. */
    readonly lineup: readonly string[];
    /** The leader when it isn't, or the one behind when it leads. */
    readonly rival: { readonly name: string; readonly pts: number } | null;
};

export type TopDriver = {
    readonly id: string;
    readonly first: string;
    readonly last: string;
    readonly iso: string | null;
    readonly from: number;
    readonly to: number;
    readonly races: number;
    readonly wins: number;
};

export type TeamProfile = {
    readonly id: string;
    readonly name: string;
    readonly logo: string | null;
    /** The car's side view (img/teams/<id>-car.png), for a team on the grid. */
    readonly car: string | null;
    readonly active: boolean;
    readonly nationality: { readonly name: string; readonly iso: string | null } | null;
    readonly base: { readonly city: string; readonly country: string } | null;
    readonly drivers: number;
    readonly totals: {
        readonly titles: number;
        readonly titleYears: readonly number[];
        readonly wins: number;
        readonly podiums: number;
        readonly poles: number;
        readonly oneTwos: number;
        readonly points: number;
        readonly races: number;
        readonly seasons: number;
    };
    readonly seasons: readonly TeamYear[];
    /** Its last five races, newest first. */
    readonly last: readonly TeamRace[];
    /** Most races for it first (then wins). */
    readonly top: readonly TopDriver[];
};

const round1 = (n: number) => Math.round(n * 10) / 10;
const titleCase = (slug: string) => slug.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

type Excluded = Readonly<Record<string, { readonly constructors?: Readonly<Record<string, string>> }>>;

let tables: Map<number, { id: string; pts: number; wins: number }[]> | null = null;

/** Every season's constructors' table, once per build. */
function constructorTables(dataDir: URL) {
    if (tables) return tables;
    const ctx = context(dataDir);
    const file = new URL('exclusions.json', dataDir);
    const excluded: Excluded = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    const name = (id: string) => ctx.teams[id]?.name ?? titleCase(id);
    tables = new Map();
    for (const [year, S] of ctx.seasons) {
        const out = new Set(Object.keys(excluded[year]?.constructors ?? {}));
        const by = new Map<string, { id: string; pts: number; wins: number }>();
        for (const r of S.rounds) for (const x of r.rows) {
            if (out.has(x.team)) continue;
            const t = by.get(x.team) ?? { id: x.team, pts: 0, wins: 0 };
            t.pts += x.pts;
            if (x.pos === 1 && !x.out) t.wins++;
            by.set(x.team, t);
        }
        tables.set(year, [...by.values()].map((t) => ({ ...t, pts: round1(t.pts) }))
            .sort((a, b) => b.pts - a.pts || b.wins - a.wins || name(a.id).localeCompare(name(b.id))));
    }
    return tables;
}

/** Every team with a profile: every team that started a race in the archive. */
export function teamIds(dataDir: URL): string[] {
    const ids = new Set<string>();
    for (const S of context(dataDir).seasons.values()) for (const r of S.rounds) for (const x of r.rows) if (x.out !== 'DNS') ids.add(x.team);
    return [...ids].sort();
}

/** One team's profile; Grand Prix and country names in the page's language. */
export function buildTeam(dataDir: URL, id: string, locale: string): TeamProfile {
    const ctx = context(dataDir);
    const names = namesIn(dataDir, locale);
    const t = ctx.teams[id];
    const shortOf = (r: Round) => names.gp(r.id, r.name).replace(/\s*Grand Prix\b/, '').replace(/^Gran Premio\s+(de\s+)?/, '').trim();
    const nameOf = (d: string) => {
        const x = ctx.drivers[d];
        if (x) return { first: x.firstName, last: x.lastName };
        const parts = titleCase(d).split(' ');
        return { first: parts.slice(0, -1).join(' '), last: parts.at(-1) ?? d };
    };
    const champions = new Map(loadSeasonsIndex(dataDir).seasons.flatMap((s) => (s.teamChampion ? [[s.year, s.teamChampion.id] as const] : [])));
    const all = constructorTables(dataDir);

    const totals = { titles: 0, titleYears: [] as number[], wins: 0, podiums: 0, poles: 0, oneTwos: 0, points: 0, races: 0, seasons: 0 };
    const seasons: TeamYear[] = [];
    const races: TeamRace[] = [];
    const crew = new Map<string, { from: number; to: number; races: number; wins: number }>();
    const everyone = new Set<string>();

    for (const [year, S] of [...ctx.seasons].sort((a, b) => a[0] - b[0])) {
        // A race it started: a car that wasn't a DNS (that car still shows in the row, as DNS)
        const mine = S.rounds.map((r) => ({ r, rows: r.rows.filter((x) => x.team === id) })).filter((m) => m.rows.some((x) => x.out !== 'DNS'));
        if (!mine.length) continue;
        let wins = 0, podiums = 0, poles = 0;
        const seen = new Map<string, number>();
        for (const { r, rows } of mine) {
            const done = rows.filter((x) => !x.out);
            const w = done.filter((x) => x.pos === 1).length;
            wins += w;
            podiums += done.filter((x) => x.pos <= 3).length;
            if (r.pole && r.rows.some((x) => x.driver === r.pole && x.team === id)) poles++;
            if (done.some((x) => x.pos === 1) && done.some((x) => x.pos === 2)) totals.oneTwos++;
            for (const x of rows) {
                if (x.out === 'DNS') continue;
                everyone.add(x.driver);
                seen.set(x.driver, (seen.get(x.driver) ?? 0) + 1);
                const c = crew.get(x.driver) ?? { from: year, to: year, races: 0, wins: 0 };
                c.to = year; c.races++; if (x.pos === 1 && !x.out) c.wins++;
                crew.set(x.driver, c);
            }
            races.push({
                year, short: shortOf(r), iso: r.iso,
                cars: [...rows].sort((a, b) => a.pos - b.pos).map((x) => ({ pos: x.pos, out: x.out })),
                pts: round1(rows.reduce((s, x) => s + x.pts, 0)), win: w > 0,
            });
        }
        const table = all.get(year) ?? [];
        const k = table.findIndex((x) => x.id === id);
        const me = table[k];
        const rival = k === 0 ? table[1] : table[0];
        const left = S.rounds.filter((r) => !r.raced);
        const champion = champions.get(year) === id;
        if (champion) totals.titleYears.push(year);
        totals.wins += wins; totals.podiums += podiums; totals.poles += poles;
        totals.points += me?.pts ?? 0; totals.races += mine.length; totals.seasons++;
        seasons.push({
            year, pos: me ? k + 1 : null, pts: me?.pts ?? 0, done: S.done, rounds: S.rounds.length, raced: S.rounds.length - left.length,
            inPlay: left.reduce((s, r) => s + 43 + (r.sprint ? 15 : 0), 0), wins, podiums, poles, champion,
            lineup: [...seen].sort((a, b) => b[1] - a[1]).map(([d]) => nameOf(d).last),
            rival: rival ? { name: ctx.teams[rival.id]?.name ?? titleCase(rival.id), pts: rival.pts } : null,
        });
    }
    if (!seasons.length) throw new Error(`No races for ${id}`);
    totals.titles = totals.titleYears.length;
    totals.points = round1(totals.points);

    const active = seasons.at(-1)!.year === ctx.latest;
    const city = t?.base ? ctx.cities[t.base] : undefined;
    const country = (cid: string | undefined) => (cid ? names.country(cid, ctx.countries[cid]?.name ?? titleCase(cid)) : null);
    const car = `img/teams/${id}-car.png`;
    return {
        id,
        name: t?.name ?? titleCase(id),
        logo: teamLogo(ctx.repoRoot, id),
        car: active && existsSync(new URL(car, ctx.repoRoot)) ? car : null,
        active,
        nationality: t?.nationality ? { name: country(t.nationality)!, iso: ctx.countries[t.nationality]?.isoCode ?? null } : null,
        base: city && t?.base ? { city: names.city(t.base, city.name), country: country(city.country) ?? '' } : null,
        drivers: everyone.size,
        totals,
        seasons,
        last: races.slice(-5).reverse(),
        top: [...crew].map(([d, c]) => ({ id: d, ...nameOf(d), iso: ctx.countries[ctx.drivers[d]?.nationality ?? '']?.isoCode ?? null, ...c }))
            .sort((a, b) => b.races - a.races || b.wins - a.wins).slice(0, 5),
    };
}

/** The season the hero opens on: the one on now, or the best it finished (position, wins, latest). */
export function featuredTeamSeason(T: Pick<TeamProfile, 'active' | 'seasons'>): TeamYear {
    const best = [...T.seasons].filter((s) => s.done && s.pos)
        .sort((a, b) => a.pos! - b.pos! || b.wins - a.wins || b.year - a.year)[0];
    return T.active ? T.seasons.at(-1)! : best ?? T.seasons.at(-1)!;
}

// ── Section 2, the lineage (approved 01/12/2026, mockup: the owner's
// _design/team-f1/lineage.html) ─────────────────────────────────────────────
// Every name the same team raced under (teams.json's predecessors, followed
// both ways), one row each, oldest first. A name that comes back (Renault,
// Sauber) keeps its row. Two names in one season (Midland, then Spyker from
// round 15 of 2006): the one that raced first goes first, and each fills only
// its part of that year. A predecessor with no race in the data (Toleman)
// shows its last year only.

export type LineageSeason = {
    readonly year: number;
    readonly pos: number | null;
    readonly pts: number;
    readonly wins: number;
    readonly champion: boolean;
    /** In a season shared with another name: its rounds, and its share of the year (0–1). */
    readonly part: { readonly first: number; readonly last: number; readonly a: number; readonly b: number } | null;
};

export type LineageName = {
    readonly id: string;
    readonly name: string;
    readonly logo: string | null;
    /** Its page, when it has one (it started a race in the data). */
    readonly linked: boolean;
    /** Each unbroken run under this name; `from` null for a name from before the data. */
    readonly eras: readonly { readonly from: number | null; readonly to: number }[];
    readonly seasons: readonly LineageSeason[];
    readonly wins: number;
    readonly titles: number;
};

export type Lineage = {
    readonly first: number;
    readonly last: number;
    readonly names: readonly LineageName[];
    readonly wins: number;
    readonly titles: number;
};

type Stint = { first: number; last: number; rounds: number };
let stints: Map<string, Map<number, Stint>> | null = null;

/** Each team's first and last round of every season it raced, once per build. */
function teamStints(dataDir: URL) {
    if (stints) return stints;
    stints = new Map();
    for (const [year, S] of context(dataDir).seasons) for (const r of S.rounds) {
        for (const team of new Set(r.rows.filter((x) => x.out !== 'DNS').map((x) => x.team))) {
            const by = stints.get(team) ?? new Map<number, Stint>();
            const s = by.get(year);
            if (s) { s.first = Math.min(s.first, r.round); s.last = Math.max(s.last, r.round); }
            else by.set(year, { first: r.round, last: r.round, rounds: S.rounds.length });
            stints.set(team, by);
        }
    }
    return stints;
}

/** The team's lineage, or null when it raced under one name only. */
export function buildLineage(dataDir: URL, id: string): Lineage | null {
    const ctx = context(dataDir);
    const runs = teamStints(dataDir);
    const tables = constructorTables(dataDir);
    const champions = new Map(loadSeasonsIndex(dataDir).seasons.flatMap((s) => (s.teamChampion ? [[s.year, s.teamChampion.id] as const] : [])));
    const edges = Object.values(ctx.teams).flatMap((t) => (t.predecessors ?? []).map((p) => ({ from: p.team, to: t.id, year: p.year })));

    // The family: every team linked to this one, either way
    const family = new Set([id]);
    for (const todo = [id]; todo.length;) {
        const x = todo.pop()!;
        for (const e of edges) for (const [a, b] of [[e.from, e.to], [e.to, e.from]] as const) {
            if (a === x && !family.has(b)) { family.add(b); todo.push(b); }
        }
    }
    if (family.size < 2) return null;

    // The eras: each unbroken run of seasons under one name
    const eras: { id: string; from: number | null; to: number }[] = [];
    for (const t of family) {
        const years = [...(runs.get(t)?.keys() ?? [])].sort((a, b) => a - b);
        for (const y of years) {
            const last = eras.at(-1);
            if (last?.id === t && last.to === y - 1) last.to = y;
            else eras.push({ id: t, from: y, to: y });
        }
    }
    for (const e of edges) if (family.has(e.from) && !runs.has(e.from) && !eras.some((x) => x.id === e.from)) {
        eras.push({ id: e.from, from: null, to: e.year - 1 });
    }
    // Oldest first; two names that started the same season, by their first round
    const round = (e: (typeof eras)[number]) => (e.from == null ? 0 : runs.get(e.id)!.get(e.from)!.first);
    eras.sort((a, b) => (a.from ?? a.to) - (b.from ?? b.to) || round(a) - round(b));

    // One row per name
    const order = [...new Set(eras.map((e) => e.id))];
    if (order.length < 2) return null;
    const names: LineageName[] = order.map((t) => {
        const mine = eras.filter((e) => e.id === t);
        const seasons: LineageSeason[] = mine.filter((e) => e.from != null).flatMap((e) => {
            const out: LineageSeason[] = [];
            for (let y = e.from!; y <= e.to; y++) {
                const s = runs.get(t)!.get(y)!;
                const table = tables.get(y) ?? [];
                const k = table.findIndex((x) => x.id === t);
                const shared = order.some((o) => o !== t && runs.get(o)?.has(y));
                out.push({
                    year: y, pos: k >= 0 ? k + 1 : null, pts: table[k]?.pts ?? 0, wins: table[k]?.wins ?? 0, champion: champions.get(y) === t,
                    part: shared ? { first: s.first, last: s.last, a: (s.first - 1) / s.rounds, b: s.last / s.rounds } : null,
                });
            }
            return out;
        });
        return {
            id: t,
            name: ctx.teams[t]?.name ?? titleCase(t),
            logo: teamLogo(ctx.repoRoot, t),
            linked: runs.has(t),
            eras: mine.map(({ from, to }) => ({ from, to })),
            seasons,
            wins: seasons.reduce((n, s) => n + s.wins, 0),
            titles: seasons.filter((s) => s.champion).length,
        };
    });
    const years = names.flatMap((x) => x.seasons.map((s) => s.year));
    return {
        first: Math.min(...years),
        last: Math.max(...years),
        names,
        wins: names.reduce((n, x) => n + x.wins, 0),
        titles: names.reduce((n, x) => n + x.titles, 0),
    };
}
