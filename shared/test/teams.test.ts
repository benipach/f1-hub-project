// The TypeScript resolveTeamId() must answer exactly like the legacy one in
// js/shared/teams.js, which the old pages and the data scripts
// (scripts/lib/data.ts) still use. Rather than a handful of examples, this runs both over every `team`
// value in the season files, with and without the teams.json catalog.

import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resolveTeamId, slugifyTeam, TEAM_SLUG_ALIASES, teamSlug } from '../src/data/teams';

const ROOT = new URL('../../', import.meta.url);

function readJson(path: string): unknown {
    return JSON.parse(readFileSync(new URL(path, ROOT), 'utf8'));
}

type LegacyTeams = {
    resolveTeamId: (rawTeam: string, teamsData?: Record<string, unknown>) => string;
    teamSlug: (rawTeam: string) => string;
    TEAM_SLUG_ALIASES: Record<string, string>;
};

// teams.js is a classic browser script (top-level consts, no exports), so it's
// evaluated as-is, the same way scripts/lib/data.ts loads it.
const legacy = new Function(
    readFileSync(new URL('js/shared/teams.js', ROOT), 'utf8')
        + '\nreturn { resolveTeamId, teamSlug, TEAM_SLUG_ALIASES };',
)() as LegacyTeams;

const teams = readJson('data/teams.json') as Record<string, unknown>;

// Every distinct `team` value across all sessions of all seasons.
const rawTeams = (() => {
    const values = new Set<string>();
    const seasons = readdirSync(new URL('data/seasons/', ROOT)).filter((name) => /^season\d{4}\.json$/.test(name));
    for (const name of seasons) {
        const season = readJson(`data/seasons/${name}`) as Record<string, { sessions?: Record<string, { results?: { team?: string }[] }> }>;
        for (const gp of Object.values(season)) {
            for (const session of Object.values(gp.sessions ?? {})) {
                for (const row of session.results ?? []) if (row.team) values.add(row.team);
            }
        }
    }
    return [...values].sort();
})();

describe('legacy aliases', () => {
    it('the port has exactly the aliases of the legacy file, with the same targets', () => {
        expect({ ...TEAM_SLUG_ALIASES }).toEqual(legacy.TEAM_SLUG_ALIASES);
    });
});

describe('same answers as js/shared/teams.js', () => {
    it('finds the team values in data/', () => {
        expect(rawTeams.length).toBeGreaterThan(150);
    });

    it('resolveTeamId with teams.json, for every team value', () => {
        const diffs = rawTeams
            .map((raw) => ({ raw, legacy: legacy.resolveTeamId(raw, teams), port: resolveTeamId(raw, teams) }))
            .filter((row) => row.legacy !== row.port);
        expect(diffs).toEqual([]);
    });

    it('resolveTeamId without a catalog, for every team value', () => {
        const diffs = rawTeams.filter((raw) => legacy.resolveTeamId(raw) !== resolveTeamId(raw));
        expect(diffs).toEqual([]);
    });

    it('teamSlug, for every team value', () => {
        const diffs = rawTeams.filter((raw) => legacy.teamSlug(raw) !== teamSlug(raw));
        expect(diffs).toEqual([]);
    });
});

describe('resolveTeamId', () => {
    it.each([
        ['Mercedes-AMG', 'mercedes'],
        ['Red Bull', 'red-bull-racing'],
        ['red-bull-racing-honda-rbpt', 'red-bull-racing'],
        ['aston-martin-aramco-mercedes', 'aston-martin'],
        ['rb', 'racing-bulls'],
        ['str', 'toro-rosso'],
        ['lambo-lamborghini', 'modena'],
        ['venturi-lamborghini', 'larrousse'],
    ])('%s → %s', (raw, id) => {
        expect(resolveTeamId(raw, teams)).toBe(id);
    });

    it('falls back to the slug when no id matches', () => {
        expect(resolveTeamId('Some New Team', teams)).toBe('some-new-team');
    });

    it("doesn't match Object.prototype keys", () => {
        expect(resolveTeamId('Constructor', {})).toBe('constructor');
        expect(resolveTeamId('Constructor', { ferrari: {} })).toBe('constructor');
    });

    it('slugifyTeam trims and collapses separators', () => {
        expect(slugifyTeam('  Red Bull Racing / Honda RBPT ')).toBe('red-bull-racing-honda-rbpt');
    });
});
