#!/usr/bin/env node
// The homepage hero's aerial view of each circuit (02/12/2026, owner's idea):
// a satellite photo of the circuit from Mapbox, turned like the site's layout
// drawing, with the lap drawn exactly over the real asphalt.
//
// For each circuit of the season, it writes into data/aerial.json what the
// hero needs to ask Mapbox for that photo (centre, zoom, bearing) and the lap
// as an SVG path in the photo's pixels (a 2560 × 1440 box):
//   1. The lap: the position of a car over one race lap (OpenF1 /location),
//      in order and starting at the timing line, in the circuit's own frame.
//   2. Where it is on Earth: that lap fitted (turn, scale, shift; ICP) onto
//      the circuit's tracks in OpenStreetMap (highway=raceway, Overpass).
//   3. Its angle on the site: the lap turned until it overlaps the circuit's
//      thin layout drawing (img/circuits/thin/<id>-layout.svg).
//   4. The frame: every lap in the same box, 36% of the width wide and at most
//      48% of the height tall, centred at (27%, 45%).
// Usage: node scripts/aerial.ts [season=latest] [circuitId...]
//   (only the circuits named, keeping the others already in the file)
// (TypeScript run by Node 24 as is: it strips the types, nothing to install)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spacedFetch } from './lib/http.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const OUT = path.join(ROOT, 'data', 'aerial.json');

// The box the photo is drawn in, and where the lap goes inside it
const W = 2560, H = 1440;
const BOX_W = 0.36, BOX_H = 0.48, AT_X = 0.27, AT_Y = 0.45;
// Earth's radius in Web Mercator
const R = 6378137;

// Circuits left out, and why: the photo has to show the track
const SKIP: Record<string, string> = {
    madring: 'built in 2025-26: the satellite photos still show the building site',
    // checked by eye on the contact sheet, 02/12/2026: the lap lands on the
    // wrong streets of the old town, the ones whose shape is most like it
    'circuit-de-monaco': 'the lap lands on the wrong streets of the old town',
    'baku-city-circuit': 'the lap lands on the wrong streets of the old town',
};

// OpenF1's name for each circuit (circuit_short_name) and the race to take the lap from
// What to search OpenStreetMap for, when the circuit's own name finds nothing
const SEARCH: Record<string, string> = {
    'suzuka-international-racing-course': 'Suzuka Circuit',
};

// Street circuits: their roads are streets among many others, so the lap is
// searched for only around the circuit's own middle (lat, lon), on the streets
const STREET: Record<string, [number, number]> = {
    'albert-park-circuit': [-37.8497, 144.9680],
    'marina-bay-street-circuit': [1.2914, 103.8620],
    'las-vegas-strip-circuit': [36.1140, -115.1640],
};

const OPENF1: Record<string, { name: string; year: number }> = {
    'albert-park-circuit': { name: 'Melbourne', year: 2025 },
    'shanghai-international-circuit': { name: 'Shanghai', year: 2025 },
    'suzuka-international-racing-course': { name: 'Suzuka', year: 2025 },
    'bahrain-international-circuit': { name: 'Sakhir', year: 2025 },
    'jeddah-corniche-circuit': { name: 'Jeddah', year: 2025 },
    'miami-international-autodrome': { name: 'Miami', year: 2025 },
    'circuit-gilles-villeneuve': { name: 'Montreal', year: 2025 },
    'circuit-de-monaco': { name: 'Monte Carlo', year: 2025 },
    'circuit-de-barcelona-catalunya': { name: 'Catalunya', year: 2025 },
    'red-bull-ring': { name: 'Spielberg', year: 2025 },
    'silverstone-circuit': { name: 'Silverstone', year: 2025 },
    'circuit-de-spa-francorchamps': { name: 'Spa-Francorchamps', year: 2025 },
    'hungaroring': { name: 'Hungaroring', year: 2025 },
    'circuit-zandvoort': { name: 'Zandvoort', year: 2025 },
    'autodromo-nazionale-di-monza': { name: 'Monza', year: 2025 },
    'baku-city-circuit': { name: 'Baku', year: 2025 },
    'sepang-international-circuit': { name: 'Kuala Lumpur', year: 2026 },
    'marina-bay-street-circuit': { name: 'Singapore', year: 2025 },
    'cota': { name: 'Austin', year: 2025 },
    'hermanos-rodriguez': { name: 'Mexico City', year: 2025 },
    'autodromo-jose-carlos-pace': { name: 'Interlagos', year: 2025 },
    'las-vegas-strip-circuit': { name: 'Las Vegas', year: 2025 },
    'lusail-international-circuit': { name: 'Lusail', year: 2025 },
    'yas-marina-circuit': { name: 'Yas Marina Circuit', year: 2025 },
};

type Pt = [number, number];
type Aerial = {
    /** Mapbox Static Images: centre [lon, lat], zoom and bearing for a 1280×720@2x photo */
    readonly center: [number, number];
    readonly zoom: number;
    readonly bearing: number;
    /** The lap in the photo's pixels (2560 × 1440), from the timing line */
    readonly d: string;
    /** How far off the lap sits from OpenStreetMap's tracks, in metres (a check) */
    readonly fitMetres: number;
    readonly source: string;
};

const openf1 = spacedFetch(2100);
const osm = spacedFetch(1500);
const json = async <T>(res: Response, what: string): Promise<T> => {
    if (!res.ok) throw new Error(`${what}: ${res.status} ${res.statusText}`);
    return await res.json() as T;
};
// no answer in 2 minutes counts as a failure (an Overpass request once hung for good)
const wait = () => ({ signal: AbortSignal.timeout(120_000) });
const f1 = <T>(q: string) => openf1(`https://api.openf1.org/v1/${q}`, wait()).then((r) => json<T[]>(r, q));

// ── 1. One race lap from OpenF1 ─────────────────────────────────────────────
async function raceLap(name: string, year: number): Promise<{ lap: Pt[]; source: string }> {
    const sessions = await f1<{ session_key: number; circuit_short_name: string }>(`sessions?session_name=Race&year=${year}`);
    const session = sessions.find((s) => s.circuit_short_name === name);
    if (!session) throw new Error(`no ${year} race at "${name}" in OpenF1`);
    const k = session.session_key;
    // a clean lap in the middle of the race: the quickest of lap 20 that isn't an
    // out lap (or of lap 15 or 25, when OpenF1 lacks lap 20)
    type Lap = { driver_number: number; lap_number: number; date_start: string | null; lap_duration: number | null; is_pit_out_lap: boolean };
    let lap: Lap | undefined;
    for (const n of [20, 15, 25]) {
        const laps = await f1<Lap>(`laps?session_key=${k}&lap_number=${n}`).catch(() => [] as Lap[]);
        lap = laps.filter((l) => l.date_start && l.lap_duration && !l.is_pit_out_lap).sort((a, b) => a.lap_duration! - b.lap_duration!)[0];
        if (lap) break;
    }
    if (!lap) throw new Error(`no clean lap in session ${k}`);
    const from = new Date(lap.date_start!), to = new Date(from.getTime() + lap.lap_duration! * 1000);
    const at = await f1<{ x: number; y: number; date: string }>(
        `location?session_key=${k}&driver_number=${lap.driver_number}&date>=${from.toISOString()}&date<${to.toISOString()}`);
    const pts = at.filter((p) => p.x || p.y).map((p): Pt => [p.x, p.y]);
    if (pts.length < 100) throw new Error(`only ${pts.length} positions for car ${lap.driver_number} in session ${k}`);
    return { lap: pts, source: `OpenF1 session ${k}, car ${lap.driver_number}, lap ${lap.lap_number}` };
}

// ── 2. The circuit's tracks in OpenStreetMap ────────────────────────────────
const mercator = (lon: number, lat: number): Pt => [R * lon * Math.PI / 180, R * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
const lonLat = ([x, y]: Pt): [number, number] => [x / R * 180 / Math.PI, (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * 180 / Math.PI];

// The raceways around the circuit; a street circuit has none (its roads are
// ordinary streets the rest of the year), so then the roads cars use.
async function osmTracks(circuitName: string, streets = false, at?: [number, number]): Promise<{ pts: Pt[]; lat: number }> {
    // where the circuit is: given, or found by its name
    const place = at ? [{ lat: String(at[0]), lon: String(at[1]) }] : await osm(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(circuitName)}`,
        { ...wait(), headers: { 'User-Agent': 'f1hub-scripts/1.0' } }).then((r) => json<{ lat: string; lon: string }[]>(r, 'nominatim'));
    if (!place[0]) throw new Error(`OpenStreetMap doesn't know "${circuitName}"`);
    const ways = streets ? 'way["highway"~"^(raceway|motorway|trunk|primary|secondary|tertiary|unclassified|residential|service|living_street)$"]' : 'way["highway"="raceway"]';
    const query = `[out:json][timeout:90];${ways}(around:${at ? 2500 : streets ? 3000 : 4000},${place[0].lat},${place[0].lon});out geom tags;`;
    let res: Response | undefined;
    for (const server of ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter']) {
        res = await osm(server, { ...wait(), method: 'POST', body: new URLSearchParams({ data: query }), headers: { 'User-Agent': 'f1hub-scripts/1.0' } }).catch(() => undefined);
        if (res?.ok) break;
    }
    if (!res) throw new Error('Overpass did not answer');
    const data = await json<{ elements: { tags?: Record<string, string>; geometry?: { lat: number; lon: number }[] }[] }>(res, 'overpass');
    // every raceway but karting tracks, cut into points 4 m apart
    const pts: Pt[] = [];
    for (const way of data.elements) {
        if (way.tags?.['sport'] === 'karting' || /kart/i.test(way.tags?.['name'] ?? '') || !way.geometry) continue;
        const g = way.geometry.map((n) => mercator(n.lon, n.lat));
        for (let i = 1; i < g.length; i++) {
            const [a, b] = [g[i - 1]!, g[i]!];
            const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4));
            for (let s = 0; s < n; s++) pts.push([a[0] + (b[0] - a[0]) * s / n, a[1] + (b[1] - a[1]) * s / n]);
        }
    }
    if (pts.length < 200) {
        if (!streets) return osmTracks(circuitName, true);
        throw new Error(`too few road points near "${circuitName}" (${pts.length})`);
    }
    return { pts, lat: Number(place[0].lat) };
}

// ── Fitting one shape onto another (turn and shift) ─────────────────────
// Nearest points through a grid of cells
function nearest(cloud: Pt[], cell: number) {
    const grid = new Map<string, Pt[]>();
    const key = (x: number, y: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
    for (const p of cloud) { const k = key(p[0], p[1]); (grid.get(k) ?? grid.set(k, []).get(k)!).push(p); }
    return (p: Pt): [Pt, number] => {
        const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell);
        let best: Pt = cloud[0]!, bd = Infinity;
        // up to 8 cells around: past that the point is simply far (it counts as 8 cells)
        for (let r = 1; r <= 8 && bd === Infinity; r *= 2) {
            for (let i = cx - r; i <= cx + r; i++) for (let j = cy - r; j <= cy + r; j++) {
                for (const q of grid.get(`${i},${j}`) ?? []) {
                    const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
                    if (d < bd) { bd = d; best = q; }
                }
            }
        }
        return bd === Infinity ? [p, 8 * cell] : [best, Math.sqrt(bd)];
    };
}
type Sim = { s: number; c: number; n: number; tx: number; ty: number };
const apply = (t: Sim, [x, y]: Pt): Pt => [t.s * (t.c * x - t.n * y) + t.tx, t.s * (t.n * x + t.c * y) + t.ty];
// The turn and shift that best map the pairs a → b at scale s (least squares)
function solve(a: Pt[], b: Pt[], s: number): Sim {
    const ma = mean(a), mb = mean(b);
    let p = 0, q = 0;
    a.forEach(([x, y], i) => {
        const [u, v] = [x - ma[0], y - ma[1]], [u2, v2] = [b[i]![0] - mb[0], b[i]![1] - mb[1]];
        p += u * u2 + v * v2; q += u * v2 - v * u2;
    });
    const ang = Math.atan2(q, p), c = Math.cos(ang), n = Math.sin(ang);
    return { s, c, n, tx: mb[0] - s * (c * ma[0] - n * ma[1]), ty: mb[1] - s * (n * ma[0] + c * ma[1]) };
}
const mean = (p: Pt[]): Pt => [p.reduce((t, q) => t + q[0], 0) / p.length, p.reduce((t, q) => t + q[1], 0) / p.length];
const spread = (p: Pt[]) => { const m = mean(p); return Math.sqrt(p.reduce((t, q) => t + (q[0] - m[0]) ** 2 + (q[1] - m[1]) ** 2, 0) / p.length); };
// Mean distance of the closest 90% of the points (the rest may sit on a pit lane OSM lacks)
const cost = (pts: Pt[], near: (p: Pt) => [Pt, number]) => {
    const d = pts.map((p) => near(p)[1]).sort((a, b) => a - b);
    const keep = d.slice(0, Math.ceil(d.length * 0.9));
    return keep.reduce((t, v) => t + v, 0) / keep.length;
};

// Places the lap onto the tracks. OpenF1's frame is north-up in metres
// (measured on Hungaroring, Zandvoort and Monza, 02/12/2026: turned 1° at
// most, never mirrored) and in decimetres, and Web Mercator stretches by
// 1 / cos(latitude): so the scale is known, the turn is searched only within
// 3°, and what's really searched is the shift, every 100 m up to `reach`
// around the middle of the tracks; the best few starts are refined by ICP.
// The tracks have more than the lap (pit lanes, other layouts, drag strips,
// a city's other streets), so the lap goes onto them, never the other way.
function fitOnto(lap: Pt[], cloud: Pt[], lat: number, reach = 800): { t: Sim; metres: number } {
    const near = nearest(cloud, 25);
    const s = 0.1 / Math.cos(lat * Math.PI / 180);
    const ml = mean(lap), mc = mean(cloud);
    const tries: { t: Sim; e: number }[] = [];
    for (let deg = -3; deg <= 3; deg++) {
        const a = deg * Math.PI / 180, c = Math.cos(a), n = Math.sin(a);
        for (let dx = -reach; dx <= reach; dx += 100) for (let dy = -reach; dy <= reach; dy += 100) {
            const t: Sim = { s, c, n, tx: mc[0] + dx - s * (c * ml[0] - n * ml[1]), ty: mc[1] + dy - s * (n * ml[0] + c * ml[1]) };
            tries.push({ t, e: cost(lap.map((p) => apply(t, p)), near) });
        }
    }
    tries.sort((a, b) => a.e - b.e);
    let best = { t: tries[0]!.t, metres: Infinity };
    for (const start of tries.slice(0, 10)) {
        let t = start.t;
        for (let it = 0; it < 40; it++) {
            const moved = lap.map((p) => apply(t, p));
            const pairs = moved.map((p, i) => ({ i, m: near(p) })).sort((a, b) => a.m[1] - b.m[1]).slice(0, Math.ceil(lap.length * 0.85));
            t = solve(pairs.map((q) => lap[q.i]!), pairs.map((q) => q.m[0]), s);
        }
        const metres = cost(lap.map((p) => apply(t, p)), near) * Math.cos(lat * Math.PI / 180);
        if (metres < best.metres) best = { t, metres };
    }
    return best;
}

// ── 3. The angle of the site's layout drawing ───────────────────────────────
// Points along every path of the SVG (lines and cubic curves)
function svgPoints(svg: string): Pt[] {
    const pts: Pt[] = [];
    for (const [, d] of svg.matchAll(/ d="([^"]+)"/g)) {
        const t = d!.match(/[A-Za-z]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
        let i = 0, cmd = '', x = 0, y = 0, sx = 0, sy = 0;
        const n = () => Number(t[i++]);
        while (i < t.length) {
            if (/[A-Za-z]/.test(t[i]!)) cmd = t[i++]!;
            const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase();
            if (C === 'Z') { x = sx; y = sy; continue; }
            if (C === 'M' || C === 'L') {
                const a = n(), b = n(); x = rel ? x + a : a; y = rel ? y + b : b;
                if (C === 'M') { sx = x; sy = y; cmd = rel ? 'l' : 'L'; }
                pts.push([x, y]);
            } else if (C === 'H') { const a = n(); x = rel ? x + a : a; pts.push([x, y]); }
            else if (C === 'V') { const a = n(); y = rel ? y + a : a; pts.push([x, y]); }
            else if (C === 'C') {
                const o = rel ? [x, y, x, y, x, y] : [0, 0, 0, 0, 0, 0];
                const [x1, y1, x2, y2, x3, y3] = [n(), n(), n(), n(), n(), n()].map((q, j) => q + o[j]!) as [number, number, number, number, number, number];
                for (let s = 1; s <= 6; s++) {
                    const u = s / 6, m = 1 - u;
                    pts.push([m ** 3 * x + 3 * m * m * u * x1 + 3 * m * u * u * x2 + u ** 3 * x3, m ** 3 * y + 3 * m * m * u * y1 + 3 * m * u * u * y2 + u ** 3 * y3]);
                }
                x = x3; y = y3;
            } else i++;
        }
    }
    return pts;
}
// Degrees, clockwise on screen, that turn the lap (y down, north up) like the drawing
function drawingAngle(lapDown: Pt[], drawing: Pt[]): number {
    const norm = (p: Pt[]) => { const m = mean(p), r = spread(p); return p.map(([x, y]): Pt => [(x - m[0]) / r, (y - m[1]) / r]); };
    const a = norm(drawing), b = norm(lapDown), near = nearest(a, 0.05);
    let best = { e: Infinity, deg: 0 };
    for (let deg = 0; deg < 360; deg += 0.5) {
        const r = deg * Math.PI / 180, c = Math.cos(r), n = Math.sin(r);
        const e = b.reduce((t, [x, y]) => t + near([x * c - y * n, x * n + y * c])[1] ** 2, 0);
        if (e < best.e) best = { e, deg };
    }
    return best.deg;
}

// ── 4. The frame ────────────────────────────────────────────────────────────
function frame(geo: Pt[], deg: number) {
    // y down, turned clockwise by deg around the lap's middle
    const down = geo.map(([x, y]): Pt => [x, -y]);
    const m = mean(down), a = deg * Math.PI / 180, c = Math.cos(a), n = Math.sin(a);
    const turned = down.map(([x, y]): Pt => [(x - m[0]) * c - (y - m[1]) * n, (x - m[0]) * n + (y - m[1]) * c]);
    const xs = turned.map((p) => p[0]), ys = turned.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    // Mapbox takes zoom to two decimals: the scale comes from the rounded zoom.
    // At zoom z the world is 512·2^z points wide, 1024·2^z pixels at @2x.
    const want = Math.max((x1 - x0) / (W * BOX_W), (y1 - y0) / (H * BOX_H));
    const zoom = Math.round(Math.log2(2 * Math.PI * R / (1024 * want)) * 100) / 100;
    const mpp = 2 * Math.PI * R / (1024 * 2 ** zoom);
    // the photo's middle, in the turned frame, then back to the map
    const mx = (x0 + x1) / 2 + (W / 2 - W * AT_X) * mpp, my = (y0 + y1) / 2 + (H / 2 - H * AT_Y) * mpp;
    const centre: Pt = [m[0] + mx * c + my * n, -(m[1] - mx * n + my * c)];
    const px = turned.map(([x, y]): Pt => [W / 2 + (x - mx) / mpp, H / 2 + (y - my) / mpp]);
    const d = px.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('') + 'Z';
    const [lon, lat] = lonLat(centre);
    // the bearing is the compass direction at the top: turning the map clockwise by deg puts 360 - deg there
    return { center: [+lon.toFixed(6), +lat.toFixed(6)] as [number, number], zoom, bearing: +((360 - deg) % 360).toFixed(1), d };
}

// ── Run ─────────────────────────────────────────────────────────────────────
const [seasonArg, ...only] = process.argv.slice(2);
const latest = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'latest.json'), 'utf8')) as { latestSeason: number };
const season = Number(seasonArg && seasonArg !== 'latest' ? seasonArg : latest.latestSeason);
const gps = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'seasons', `season${season}.json`), 'utf8')) as Record<string, { circuitId?: string }>;
const circuits = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'circuits.json'), 'utf8')) as Record<string, { id: string; name: string }>;
const out: Record<string, Aerial> = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {};

const ids = [...new Set(Object.values(gps).map((g) => g.circuitId).filter((id): id is string => !!id))]
    .filter((id) => !only.length || only.includes(id));
for (const id of ids) {
    if (SKIP[id]) { console.log(`– ${id}: skipped, ${SKIP[id]}`); delete out[id]; continue; }
    const src = OPENF1[id], circuit = circuits[id];
    const svgFile = path.join(ROOT, 'img', 'circuits', 'thin', `${id}-layout.svg`);
    if (!src || !circuit || !fs.existsSync(svgFile)) { console.warn(`⚠️ ${id}: no OpenF1 name, circuit or thin layout`); continue; }
    console.log(`… ${id}`);
    try {
        const { lap, source } = await raceLap(src.name, src.year);
        const street = STREET[id];
        const { pts: cloud, lat } = street ? await osmTracks(circuit.name, true, street) : await osmTracks(SEARCH[id] ?? circuit.name);
        let { t, metres } = fitOnto(lap, cloud, lat, street ? 600 : 800);
        // raceways that only cover part of the lap (a street section, an old map): try the streets too
        if (!street && metres > 6) {
            const streets = await osmTracks(SEARCH[id] ?? circuit.name, true);
            const again = fitOnto(lap, streets.pts, streets.lat);
            if (again.metres < metres) ({ t, metres } = again);
        }
        if (metres > 15) throw new Error(`the lap doesn't sit on OpenStreetMap's roads (off by ${metres.toFixed(1)} m)`);
        const geo = lap.map((p) => apply(t, p));
        const deg = drawingAngle(geo.map(([x, y]): Pt => [x, -y]), svgPoints(fs.readFileSync(svgFile, 'utf8')));
        out[id] = { ...frame(geo, deg), fitMetres: +metres.toFixed(1), source };
        console.log(`✓ ${id}: off the OSM tracks by ${metres.toFixed(1)} m, turned ${deg}°`);
    } catch (e) {
        console.warn(`⚠️ ${id}: ${(e as Error).message}`);
    }
}
fs.writeFileSync(OUT, JSON.stringify(Object.fromEntries(Object.entries(out).sort()), null, 1) + '\n');
console.log(`data/aerial.json: ${Object.keys(out).length} circuits`);
