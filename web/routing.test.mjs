import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { lineString } from '@turf/helpers';

const { outputFiles } = await build({
  stdin: { contents: `export * from './src/lib/network'; export * from './src/lib/geo'; export * from './src/lib/refine';`, resolveDir: process.cwd() },
  bundle: true, write: false, format: 'esm',
});
const moduleUrl = `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`;
const { snap, trace, resample, processElevations, straightKm,
  processProfile, slopeWindows, slopeStretches, slopeFeatures, slopeQuality, elevationGaps,
  breakCandidates, validatedBreaks, MIN_MEDIAN_DROP_M, MIN_PIXEL_GAP_M,
  lowOsmCoverage, lengthKm, pointAtKm, refineRoute, refineNewRoute, originSummary } = await import(moduleUrl);

const area = [-0.01, -0.01, 0.01, 0.01];
const way = (name, points) => ({
  tags: { name }, geometry: points.map(p => p && { lon: p[0], lat: p[1] }),
});

test('a 2 m/km gradient survives isolated spikes, missing data and a short last sample', () => {
  const distKm = Array.from({ length: 41 }, (_, i) => i / 10).concat(4.023);
  const raw = distKm.map(km => 200 - km * 2);
  raw[5] -= 50;
  raw[17] += 40;
  raw[25] = raw[26] = null;
  const smooth = processElevations(raw, -1, distKm);
  for (const w of [0.5, 1, 2, 5]) {
    for (const { slope, a, b } of slopeWindows({ distKm, smooth }, w)) {
      assert.ok(Math.abs(slope - 2) < 1e-8);
      assert.ok(Math.abs(b - a - Math.min(w, 4.023)) < 1e-8);
    }
  }
  const pooled = processElevations([10, 4, 8, 2]);
  assert.ok([10, 6, 6, 2].every((value, i) => Math.abs(pooled[i] - value) < 1e-8));
});

test('a sustained 4.75 m step stays between its original stations in either flow direction', () => {
  const distKm = Array.from({ length: 61 }, (_, i) => i * 0.03);
  const raw = distKm.map((_, i) => i < 30 ? 100 : 95.25);
  raw[19] -= 12;
  raw[37] += 20;
  const cells = { 30: [{ elev: [100, 100, 100], wbm: [0, 0, 0] },
    { elev: [95.25, 95.25, 95.25], wbm: [0, 0, 0] }] };
  const smooth = processElevations(raw, -1, distKm, cells);
  assert.deepEqual(smooth, distKm.map((_, i) => i < 30 ? 100 : 95.25));
  // On an upstream leg the same physical step is a rise in route order; it is
  // still detected in flow order once the leg is reversed.
  const up = processElevations(distKm.map((_, i) => i <= 30 ? 95.25 : 100), 0, distKm,
    { 31: [{ elev: [100, 100, 100], wbm: [0, 0, 0] },
      { elev: [95.25, 95.25, 95.25], wbm: [0, 0, 0] }] });
  assert.deepEqual(up, distKm.map((_, i) => i <= 30 ? 95.25 : 100));
  for (const w of [0.5, 1]) {
    assert.ok(Math.abs(slopeWindows({ distKm, smooth }, w)[30].slope - 4.75 / w) < 1e-8);
  }
});

test('Rio Grande: MSK 0->2 transition is flagged artefact near -21.87144, -44.12760', () => {
  // Mask-conditioned bilinear, 30 m; index 16 is nearest the coordinate.
  // Native cells: stations 24-31 sit on an edited channel shelf (1045.5, MSK 2)
  // isolated inside ~1050 terrain, and station 17 is an MSK 2 island at 1046.0.
  const raw = [1051.8, 1054.89, 1051.09, 1048.78, 1047.73, 1047.5, 1048.51,
    1050.72, 1051.61, 1053.99, 1053.5, 1050.73, 1050.44, 1051.94, 1052.68,
    1052.74, 1051.74, 1046.0, 1048.84, 1050.99, 1051.97, 1054.51, 1053.61,
    1053.2, 1045.56, 1045.5, 1045.5, 1053.0, 1045.5, 1045.5, 1045.5, 1045.5,
    1051.58];
  const distKm = raw.map((_, i) => i * 0.03);
  // Only candidate: the channel edge at index 24. Upstream starts with the
  // MSK 2 island then four 0 cells in a row; downstream is the MSK 2 shelf —
  // a persistent 0->2 transition, so it is flagged but still fails the pixel
  // gap (1046.0 - 1045.5 = 0.5 m) and receives normal smoothing.
  const breakCells = { 24: [{ elev: [1046.0, 1052.04, 1055.1, 1054.26, 1055.16, 1053.36],
      wbm: [2, 0, 0, 0, 0, 0] },
    { elev: [1045.5, 1045.5, 1045.5, 1054.73, 1045.5, 1045.5], wbm: [2, 2, 2, 0, 2, 2] }] };
  assert.deepEqual(validatedBreaks(raw, distKm, -1, breakCells)
      .map(b => [b.index, b.status, b.artefact]), [[24, 'rejected', true]]);
  const smooth = processElevations(raw, -1, distKm, breakCells);
  // Within 150 m of the coordinate no step reaches the 3 m threshold.
  for (let i = 1; i < raw.length; i++) {
    if (Math.abs(i - 0.5 - 16) * 0.03 <= 0.150 + 1e-8) {
      assert.ok(smooth[i - 1] - smooth[i] < MIN_MEDIAN_DROP_M);
    }
  }
});

test('Rio Grande: WBM-conditioned sampling keeps the edited shelf flat near -21.61409, -44.10645', () => {
  // Mask-conditioned bilinear, 30 m; index 16 is nearest the coordinate.
  // Stations 0, 4, 6-8, 10 and 19, 21-28 are class-3 channel cells flattened by
  // water editing at 1004.0 / 1003.5; conditioning keeps them flat
  // instead of pulling terrain neighbours into the interpolation.
  const raw = [1004.0, 1012.46, 1013.54, 1011.29, 1004.0, 1011.66, 1004.0,
    1004.0, 1004.0, 1012.91, 1004.0, 1012.73, 1018.83, 1016.6, 1014.83,
    1016.05, 1012.68, 1010.02, 1010.61, 1003.5, 1008.29, 1003.5, 1003.5,
    1003.5, 1003.5, 1003.5, 1003.5, 1003.5, 1003.5, 1015.42, 1014.87,
    1014.81, 1015.34];
  const distKm = raw.map((_, i) => i * 0.03);
  assert.deepEqual(raw.slice(21, 29), Array(8).fill(1003.5));
  // Real cells around each candidate: terrain and channel cells interleave.
  const breakCells = {
    6: [{ elev: [1004.0, 1020.74, 1017.66, 1012.98, 1004.0, 1004.0], wbm: [3, 0, 0, 0, 3, 3] },
      { elev: [1004.0, 1004.0, 1018.82, 1004.0, 1019.37, 1004.0, 1004.0, 1019.34], wbm: [3, 3, 0, 3, 0, 3, 3, 0] }],
    19: [{ elev: [1017.57, 1023.3, 1014.49, 1021.29, 1003.5, 1009.48], wbm: [0, 0, 0, 0, 3, 0] },
      { elev: [1011.67, 1003.5, 1012.23, 1003.5, 1003.5], wbm: [0, 3, 0, 3, 3] }],
    21: [{ elev: [1021.29, 1003.5, 1009.48, 1018.13, 1003.5, 1016.42, 1011.67], wbm: [0, 3, 0, 0, 3, 0, 0] },
      { elev: [1012.23, 1003.5, 1003.5, 1003.5, 1003.5, 1003.5], wbm: [0, 3, 3, 3, 3, 3] }] };
  const breaks = validatedBreaks(raw, distKm, -1, breakCells);
  // Only the upper channel edge (terrain 1010.61 -> shelf 1003.5) has a real
  // pixel gap; the weave of edited and terrain cells elsewhere is rejected,
  // so no drops are invented inside the plateau.
  assert.deepEqual(breaks.map(b => [b.index, b.status]),
    [[6, 'rejected'], [19, 'confirmed'], [21, 'rejected']]);
  const smooth = processElevations(raw, -1, distKm, breakCells);
  assert.ok(smooth[18] - smooth[19] > MIN_MEDIAN_DROP_M);
  assert.ok(Math.max(...smooth.slice(19, 29)) - Math.min(...smooth.slice(19, 29)) < 0.5);
});

test('Rio Grande: native cells confirm the drop near -21.88820, -44.16099', () => {
  // Mask-conditioned bilinear, 30 m from the start of BHO6 1257170,
  // then 4684634 and 2888776. Stations 8-11 and 13 are MSK 2 land-water cells
  // at 1052.5; conditioning keeps them flat instead of blending the banks in.
  const raw = [1056.27, 1056.65, 1056.52, 1056.52, 1056.41, 1057.18, 1057.65,
    1054.76, 1052.5, 1052.5, 1052.5, 1052.5, 1055.48, 1052.5, 1059.70,
    1059.81, 1059.40, 1057.14, 1057.06, 1059.87, 1061.64, 1061.49, 1060.70,
    1058.02, 1058.04, 1058.61, 1059.10, 1055.62, 1054.71, 1054.62, 1054.84,
    1055.79, 1058.95, 1060.47, 1059.28, 1061.68];
  const distKm = raw.map((_, i) => i * 0.03);
  assert.deepEqual(breakCandidates(raw, distKm, -1).map(b => b.index), [8, 27]);
  // Native cells beside the fall: a mid-ramp cell sits inside 30 m of the
  // break, so the first downstream triple is all low (1052.5, MSK 2 land-water
  // cells — the 0->2 transition is flagged artefact, but the pixel gap still
  // confirms the drop). The 1059/1055 step at index 27 has no matching low
  // plateau and is rejected without pixels.
  const breakCells = { 8: [{ elev: [1056.89, 1056.26, 1056.08], wbm: [0, 0, 0] },
    { elev: [1052.5, 1052.5, 1052.5], wbm: [2, 2, 2] }] };
  assert.deepEqual(validatedBreaks(raw, distKm, -1, breakCells)
      .map(b => [b.index, b.status, b.artefact]),
    [[8, 'confirmed', true], [27, 'rejected', false]]);
  const smooth = processElevations(raw, -1, distKm, breakCells);
  assert.ok(smooth[7] - smooth[8] > MIN_MEDIAN_DROP_M);
  assert.ok(slopeWindows({ distKm, smooth }, 0.5)[8].slope > 5);
  assert.ok(smooth.every((v, i) => !i || v <= smooth[i - 1]));
});

test('Rio Grande: no abrupt break near -21.86958, -44.13442 within 150 m', () => {
  // GLO-30 bilinear, 30 m; index 14 is the station nearest the coordinate.
  const raw = [1050.59, 1051.14, 1052.47, 1051.92, 1052.2, 1052.22, 1053.55,
    1053.43, 1052.25, 1052.44, 1052.41, 1050.1, 1049.4, 1052.15, 1051.84,
    1050.73, 1049.33, 1047.98, 1047.77, 1047.98, 1049.59, 1049.9, 1051.8,
    1054.89, 1051.09, 1048.78, 1047.73, 1047.5, 1048.51];
  const distKm = raw.map((_, i) => i * 0.03);
  // The only 3 m median candidate sits 315 m away, at index 25. The raster
  // edge beside the coordinate drops ~7 m between two cells, but its real
  // pixel gap is 1054.04 -> 1048.77, under the 2 m threshold.
  assert.ok(Math.min(1054.04, 1052.32, 1049.24) - Math.max(1048.77, 1048.51, 1047.9) < MIN_PIXEL_GAP_M);
  const smooth = processElevations(raw, -1, distKm, {});
  for (let i = 1; i < raw.length; i++) {
    if (Math.abs(i - 0.5 - 14) * 0.03 <= 0.150 + 1e-8) {
      assert.ok(smooth[i - 1] - smooth[i] < MIN_MEDIAN_DROP_M);
    }
  }
});

test('a steep continuous ramp is not converted into steps', () => {
  const raw = Array.from({ length: 40 }, (_, i) => 100 - i);
  assert.deepEqual(processElevations(raw), raw);
});

test('interpolated gaps do not count as evidence for a new level', () => {
  const raw = Array(30).fill(100);
  raw[10] = raw[11] = 94;
  raw[12] = raw[13] = raw[14] = null;
  const smooth = processElevations(raw);
  assert.ok(smooth.at(-1) > 99);
});

test('legacy profiles discard lateral minima and use centreline elevations', () => {
  const line = lineString([[0, 0], [0.02, 0]]);
  const distKm = [0, 0.25, 0.5, 0.75, 1, 1.25];
  const raw = distKm.map(d => 12 - d);
  const legacy = { distKm, raw, smooth: distKm.map(() => 0), minima: distKm.map(() => 1), radiusM: 50 };
  const profile = processProfile(line, legacy);
  assert.deepEqual(profile.smooth, raw);
  assert.equal(profile.raw, legacy.raw);
  assert.equal(profile.radiusM, undefined);
  assert.equal(profile.minima, undefined);
  assert.equal(legacy.smooth[0], 0);
  assert.deepEqual(slopeQuality(profile, 0.25, 1), { count: 4, missing: 0, deviation: 0 });
  assert.deepEqual(slopeQuality({ ...profile, raw: [12, 15, null, 10, 14, 15] }, 0.25, 1),
    { count: 3, missing: 1, deviation: 3 });
  const gaps = elevationGaps({ distKm, raw: [1, null, null, 4, 5, null], sampleStepM: 250 });
  assert.equal(gaps.missing, 3);
  assert.equal(gaps.total, 6);
  assert.ok(Math.abs(gaps.ranges[0][0] - 0.125) < 1e-8 && Math.abs(gaps.ranges[0][1] - 0.625) < 1e-8);
  assert.ok(Math.abs(gaps.ranges[1][0] - 1.125) < 1e-8 && gaps.ranges[1][1] === 1.25);
});

test('warn only for known OSM coverage below 90% of the route distance', () => {
  const coverage = x => lowOsmCoverage(lineString([[0, 0], [x, 0], [1, 0]],
    { bho6: {}, originRuns: [[1, 'osm'], [2, 'bho6']] }));
  assert.equal(coverage(0.99), null);
  assert.equal(coverage(0.90), null);
  assert.ok(Math.abs(coverage(0.85) - 0.85) < 1e-8);
  const points = [[0, 0], [1, 0]];
  assert.equal(lowOsmCoverage(lineString(points, { bho6: {} })), 0);
  assert.equal(lowOsmCoverage(lineString(points, { bho6: {}, osmRefined: true })), null);
  assert.equal(lowOsmCoverage(lineString(points)), null);
});

test('a drop stays local and the chart and map use the same moving window', () => {
  const line = lineString([[0, 0], [0.02, 0], [0.04, 0]]);
  const samples = resample(line);
  const profile = processProfile(line, { ...samples, raw: samples.distKm.map(d => d < 2 ? 100 : 90) });
  const windows = slopeWindows(profile, 0.5);
  const features = slopeFeatures(line, profile, 0.5, 'absolute').features;
  assert.equal(windows[33].slope, 0);
  assert.equal(windows[67].slope, 20);
  assert.equal(windows[100].slope, 0);
  assert.deepEqual(features.map(f => f.properties.slope), windows.map(s => s.slope));
  assert.deepEqual(features.at(-1).geometry.coordinates.at(-1), [0.04, 0]);
  assert.ok(features.flatMap(f => f.geometry.coordinates).some(([x]) => x === 0.02));
});

test('OSM refinement preserves confluence and remaps chainage on both legs', () => {
  const coords = [[0, 0], [0.001, 0], [0.003, 0], [0.006, 0]];
  const line = lineString(coords, { bho6: {} });
  const km = lengthKm(line) / 2;
  line.properties.bho6 = { rivers: [{ name: 'Rio A', km }, { name: 'Rio B', km, upstream: true }], upstreamFromKm: km };
  const a = [0.001, 0.0003], b = [0.002, 0.0002], c = [0.004, -0.0003];
  const ways = [way('Rio A', [coords[0], a, b, coords[2]]), way('Rio B', [coords[3], c, coords[2]])];
  const { next } = refineRoute(line, ways, area);
  assert.deepEqual(next.geometry.coordinates, [coords[0], a, b, coords[2], c, coords[3]]);
  const info = next.properties.bho6;
  assert.ok(info.upstreamFromKm > km);
  assert.equal(info.rivers[0].km, info.upstreamFromKm);
  assert.equal(info.rivers[1].km, lengthKm(next) - info.upstreamFromKm);
  assert.deepEqual(pointAtKm(next, info.upstreamFromKm), coords[2]);
  assert.equal(line.properties.bho6.upstreamFromKm, km);
  assert.equal(refineRoute(next, ways, area), null);
});

test('Rio Grande: follow the entire OSM bend across connected ways regardless of BHO6 offset', () => {
  const coords = [[-0.006, 0], [-0.002, 0], [0.002, 0], [0.006, 0]];
  const line = lineString(coords, { bho6: {} });
  line.properties.bho6.rivers = [{ name: 'Rio Grande', km: lengthKm(line) }];
  const before = [coords[0], [-0.004, 0.0001], [-0.002, 0.0001]];
  const after = [[0.002, 0.0001], [0.004, 0.0001], coords[3]];
  const bend = [0, 0.005];
  const refine = points => refineRoute(line, [way('Rio Grande', points)], area).next.geometry.coordinates;
  const continuous = [...before, bend, ...after];
  assert.deepEqual(refine(continuous), continuous);
  const split = [way('Rio Grande', [bend, ...after]), way('Rio Grande', [...before, bend])];
  assert.deepEqual(refineRoute(line, split, area).next.geometry.coordinates, continuous);
  const separate = [...before, coords[1], coords[2], ...after];
  assert.deepEqual(refine([...before, null, ...after]), separate);
  assert.deepEqual(refineRoute(line, [way('Rio Grande', before), way('Rio Grande', after)], area)
    .next.geometry.coordinates, separate);
});

test('entry and exit project onto sparse OSM segments while the original endpoints stay fixed', () => {
  const start = [-0.004, 0.0004], stop = [0.004, 0.0004];
  const route = lineString([start, [0, 0.0004], stop], { bho6: {} });
  route.properties.bho6.rivers = [{ name: 'Rio A', km: lengthKm(route) }];
  const osm = way('Rio A', [[-0.009, 0], [0.009, 0]]);
  const { next } = refineRoute(route, [osm], area);
  const c = next.geometry.coordinates;
  assert.deepEqual(c[0], start);
  assert.deepEqual(c.at(-1), stop);
  assert.ok(straightKm(c[1], [-0.004, 0]) < 1e-6);
  assert.ok(straightKm(c[2], [0.004, 0]) < 1e-6);
  assert.equal(refineRoute(next, [osm], area), null);
  const totals = originSummary(next);
  assert.deepEqual(totals.map(s => s.source), ['link', 'osm']);
  assert.ok(Math.abs(totals[0].km - 0.0885) < 0.001);
  assert.ok(Math.abs(totals[0].km + totals[1].km - lengthKm(next)) < 1e-8);
});

test('no OSM shortcut across gaps, wrong rivers or reversed ways', () => {
  const a = [0, 0], b = [0.003, 0], mid = [0.0015, 0.0002];
  const route = lineString([a, b], { bho6: { rivers: [{ name: 'Rio A', km: 0.334 }] } });
  const ways = [way('Rio B', [a, mid, b]), way('Rio A', [a, mid, null, b]),
    way('Rio A', [b, mid, a])];
  for (const candidate of ways) assert.equal(refineRoute(route, [candidate], area), null);
  assert.equal(refineRoute(route, [way('Rio A', [a, mid, b])], [-0.01, -0.01, 0.002, 0.01]), null);
});

const originalFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = originalFetch;
});

// Synthetic BHO6 tile: two branches converge at J, plus an unrelated outlet.
const J = [0.2, 0.2];
function reach(code, next, name, from, to) {
  const data = Buffer.alloc(35);
  data.writeUInt32LE(code);
  data.writeUInt32LE(next, 4);
  data.writeFloatLE(code, 8);
  data.writeUInt32LE(2, 12);
  data.writeUInt16LE(1, 16);
  data.write(name, 18);
  for (let i = 0; i < 2; i++) {
    data.writeInt32LE(Math.round(from[i] * 1e7), 19 + i * 4);
    data.writeInt32LE(Math.round((to[i] - from[i]) * 1e7), 27 + i * 4);
  }
  return data;
}
const fixture = gzipSync(Buffer.concat([
  reach(1, 3, 'A', [0.1, 0.2], J),
  reach(2, 3, 'B', [0.2, 0.1], J),
  reach(3, 0, 'C', J, [0.3, 0.2]),
  reach(4, 0, 'D', [0.1, 0.3], [0.2, 0.3]),
]));
globalThis.fetch = async path => {
  if (path.endsWith('index.json')) return Response.json({ '0.5_0_0': 1 });
  return new Response(fixture);
};
const [a, b, c, d, earlier] = await Promise.all(
  [[0.15, 0.2], [0.2, 0.15], [0.25, 0.2], [0.15, 0.3], [0.12, 0.2]].map(async p => (await snap(p))[0])
);

test('tributaries meet without including the common downstream reach', async () => {
  const { coords, info } = await trace([a, b]);
  assert.deepEqual(coords, [a.point, J, b.point]);
  assert.deepEqual(info.rivers.map(r => [r.name, r.upstream]), [['A', false], ['B', true]]);
  assert.equal(info.upstreamFromKm, info.rivers[0].km);
  const samples = resample(lineString(coords, { bho6: info }));
  const turn = samples.distKm.indexOf(info.upstreamFromKm);
  assert.deepEqual(samples.coords[turn], J);
  const raw = samples.distKm.map(d => Math.abs(d - info.upstreamFromKm));
  const smooth = processElevations(raw, turn);
  assert.ok(smooth[0] > smooth[turn] && smooth.at(-1) > smooth[turn]);
  const profile = processProfile(lineString(coords, { bho6: info }), { ...samples, raw });
  const windows = slopeWindows(profile, 5);
  const stretches = slopeStretches(profile, 5);
  assert.equal(stretches[turn - 1].b, info.upstreamFromKm);
  assert.equal(stretches[turn].a, info.upstreamFromKm);
  assert.ok(windows.slice(0, turn).every(w => Math.abs(w.slope - 1) < 1e-8));
  assert.ok(windows.slice(turn).every(w => Math.abs(w.slope + 1) < 1e-8));
});

test('both directions on the same reach and across a junction', async () => {
  for (const [from, to] of [[earlier, a], [a, c]]) {
    const down = await trace([from, to]);
    const up = await trace([to, from]);
    assert.equal(down.info.upstreamFromKm, undefined);
    assert.equal(up.info.upstreamFromKm, 0);
    assert.deepEqual(up.coords, down.coords.reverse());
  }
  assert.deepEqual(processElevations([5, 10], 0), [5, 10]);
});

test('coincident points and separate outlets are not routes', async () => {
  await assert.rejects(trace([a, a]), /coincidem/);
  await assert.rejects(trace([a, d]), /conexão/);
});

test('national OSM tiles join shared nodes across cells and reuse cached content', async t => {
  const fetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetch; });
  const calls = [];
  const first = [1, 'Rio A', 41, 42, [[-100000, 0], [0, 5000]]];
  const second = [2, 'Rio A', 42, 43, [[0, 5000], [100000, 0]]];
  globalThis.fetch = async url => {
    calls.push(url);
    if (url.endsWith('/index.json')) return Response.json({ tiles: { '-1_0': 'west', '0_0': 'east' } });
    const rows = url.endsWith('west.bin') ? [first] : [first, second];
    return new Response(gzipSync(rows.map(row => JSON.stringify(row)).join('\n')));
  };
  const line = lineString([[-0.01, 0], [0.01, 0]], { bho6: { rivers: [{ name: 'Rio A', km: 2.23 }] } });
  for (let i = 0; i < 2; i++) {
    const result = await refineNewRoute(line, new AbortController().signal);
    assert.deepEqual(result.geometry.coordinates, [[-0.01, 0], [0, 0.0005], [0.01, 0]]);
    assert.equal(originSummary(result)[0].km, lengthKm(result));
  }
  assert.equal(calls.filter(url => url.endsWith('.bin')).length, 2);
  assert.ok(calls.every(url => url.startsWith('/osm/')));
});

test('secondary Overpass fills the response cache when tiles and primary are down', async t => {
  const fetch = globalThis.fetch, caches = globalThis.caches;
  t.after(() => { globalThis.fetch = fetch; globalThis.caches = caches; });
  const cache = new Map();
  globalThis.caches = { open: async () => ({
    match: async key => cache.get(key)?.clone(), put: async (key, response) => cache.set(key, response),
    keys: async () => [...cache.keys()],
  }) };
  const calls = [];
  const coords = [[-44, -20], [-43.995, -20]];
  const line = lineString(coords, { bho6: { rivers: [{ name: 'Rio A', km: 0.53 }] } });
  globalThis.fetch = async url => {
    if (url.startsWith('/')) return new Response('<html/>');
    calls.push(new URL(url).hostname);
    if (calls.length === 1) return new Response(null, { status: 503 });
    return Response.json({ elements: [way('Rio A', [coords[0], [-43.998, -19.999], coords[1]])] });
  };
  for (let i = 0; i < 2; i++) {
    const result = await refineNewRoute(line, new AbortController().signal);
    assert.equal(result.properties.osmRefined, true);
  }
  assert.deepEqual(calls, ['overpass-api.de', 'overpass.private.coffee']);
});

test('new routes sample elevations only after OSM refinement, with BHO6 fallback and cancellation', async t => {
  const { outputFiles } = await build({
    entryPoints: ['src/store.ts'], bundle: true, write: false, format: 'esm',
    define: { 'import.meta.env': '{}', 'import.meta.url': JSON.stringify(import.meta.url), 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'mock-elevation', setup(build) {
      build.onResolve({ filter: /firebase/ }, ({ path }) => ({ path, namespace: 'mock' }));
      const stubs = {
        'firebase/app': 'export const initializeApp = () => ({});',
        'firebase/auth': 'export const getAuth = () => null; export const connectAuthEmulator = () => {};'
          + ' export const onAuthStateChanged = () => () => {};',
        'firebase/firestore': 'export const doc = () => null; export const collection = () => null;'
          + ' export const getDoc = async () => ({ exists: () => false });'
          + ' export const getDocs = async () => ({ docs: [] });'
          + ' export const setDoc = async () => {}; export const addDoc = async () => ({});'
          + ' export const updateDoc = async () => {}; export const deleteDoc = async () => {};'
          + ' export const increment = (n) => n; export const query = (q) => q;'
          + ' export const where = () => null; export const serverTimestamp = () => null;'
          + ' export const getFirestore = () => null; export const connectFirestoreEmulator = () => {};',
        'firebase/functions': 'export const httpsCallable = () => globalThis.sampleElevation;'
          + ' export const getFunctions = () => null; export const connectFunctionsEmulator = () => {};',
        'firebase/storage': 'export const ref = () => null; export const uploadBytes = async () => ({});'
          + ' export const getDownloadURL = async () => ""; export const deleteObject = async () => {};'
          + ' export const getStorage = () => null; export const connectStorageEmulator = () => {};',
      };
      build.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => ({
        contents: stubs[path] ?? 'export const app = null; export const auth = null;'
          + ' export const db = null; export const fns = {}; export const storage = null;'
          + ' export const firebaseConfigured = false;',
      }));
    } }],
  });
  const { useStore } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
  const worker = globalThis.Worker, fetch = globalThis.fetch;
  t.after(() => { globalThis.Worker = worker; globalThis.fetch = fetch; delete globalThis.sampleElevation; });
  const start = [-44, -21], bend = [-43.998, -20.9996], end = [-43.996, -21], last = [-43.75, -21];
  const coords = [start, end, last];
  const km = lengthKm(lineString(coords, { bho6: {} }));
  const info = { rivers: [{ name: 'Rio A', km }] };
  globalThis.Worker = class {
    postMessage({ id }) { this.onmessage({ data: { id, result: { coords, info } } }); }
  };
  const samples = [];
  globalThis.sampleElevation = async ({ coords, pixelPathLengths }) => {
    if (pixelPathLengths) return { data: { pixels: pixelPathLengths.map(() => null) } };
    samples.push(coords);
    return { data: { elevations: coords.map((_, i) => 200 - i),
      native: coords.map((_, i) => 200 - i), waterMask: coords.map(() => 0) } };
  };
  let query;
  globalThis.fetch = async url => {
    query = new URL(url).searchParams.get('data');
    return Response.json({ elements: [way('Rio A', [start, bend, end])] });
  };
  const state = useStore.getState;
  const choice = [{ point: start }, { point: last }];
  useStore.setState({ choice });
  await state().calculateRoute();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(query.match(/way\[/g).length >= 2);
  const { route, profile } = state();
  assert.deepEqual(route.line.geometry.coordinates, [start, bend, end, last]);
  assert.ok(route.lengthKm > km);
  assert.deepEqual(samples, [resample(route.line).coords]);
  assert.equal(profile.sampleStepM, 30);
  assert.deepEqual(profile.distKm.slice(0, 3), [0, 0.03, 0.06]);
  assert.ok(straightKm(samples[0][1], pointAtKm(route.line, 0.03)) < 1e-8);
  assert.notEqual(samples[0][1][1], start[1]);
  assert.equal(profile.distKm.at(-1), route.lengthKm);
  globalThis.fetch = async () => new Response(null, { status: 503 });
  useStore.setState({ choice });
  await state().calculateRoute();
  assert.deepEqual(state().route.line.geometry.coordinates, coords);
  assert.deepEqual(samples[1], resample(state().route.line).coords);
  await new Promise(resolve => setImmediate(resolve));
  const previous = state().profile;
  await state().retryOsm();
  assert.equal(state().profile, previous);
  assert.equal(samples.length, 2);
  globalThis.fetch = async () => Response.json({ elements: [way('Rio A', [start, bend, end])] });
  await state().retryOsm();
  assert.deepEqual(state().route.line.geometry.coordinates, [start, bend, end, last]);
  assert.deepEqual(originSummary(state().route.line).map(s => s.source), ['osm', 'bho6']);
  assert.deepEqual(samples[2], resample(state().route.line).coords);
  assert.equal(state().profile.distKm.at(-1), state().route.lengthKm);
  globalThis.fetch = async (_, { signal }) => {
    state().clearAll();
    signal.throwIfAborted();
  };
  useStore.setState({ choice });
  await state().calculateRoute();
  assert.equal(state().route, null);
  assert.equal(samples.length, 3);
});

test('upstream travel requires confirmation and changing points discards the preview', async t => {
  const { outputFiles } = await build({
    entryPoints: ['src/store.ts'], bundle: true, write: false, format: 'esm',
    define: { 'import.meta.env': '{}', 'import.meta.url': JSON.stringify(import.meta.url), 'process.env.NODE_ENV': '"production"' },
  });
  const { useStore } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
  const worker = globalThis.Worker;
  t.after(() => { globalThis.Worker = worker; });
  globalThis.Worker = class {
    async postMessage({ id, input }) {
      this.onmessage({ data: { id, result: await trace(input) } });
    }
  };
  const state = useStore.getState;
  useStore.setState({ choice: [a, c] });
  await state().calculateRoute();
  const original = state().route;
  assert.ok(original);
  useStore.setState({ choice: [a, b] });
  await state().calculateRoute();
  assert.equal(state().route, original);
  assert.ok(state().pendingRoute);
  state().setPoints(a.point, c.point);
  assert.equal(state().pendingRoute, null);
  useStore.setState({ choice: [c, a] });
  await state().calculateRoute();
  await state().calculateRoute(true);
  assert.equal(state().pendingRoute, null);
  assert.deepEqual(state().route.line.geometry.coordinates, [c.point, J, a.point]);
});

test('Alto Parnaiba regression with local BHO6 tiles', async t => {
  const root = new URL('./public/bho6/v1/', import.meta.url);
  const manifest = await readFile(new URL('index.json', root), 'utf8').catch(() => null);
  if (!manifest) return t.skip('Local BHO6 required');
  // Load a fresh module so the synthetic manifest cannot mask real tiles.
  const network = await import(moduleUrl + '#real');
  globalThis.fetch = async path => new Response(await readFile(new URL(path.split('/').at(-1), root)));
  const [start] = await network.snap([-46.2407, -9.772408333333]);
  const [end] = await network.snap([-45.9282, -9.12453888889]);
  const down = await network.trace([start, end]);
  assert.equal(down.info.reaches, 83);
  assert.deepEqual(down.info.rivers.map(r => Number(r.km.toFixed(2))), [39.60, 55.12, 23.64]);
  const up = await network.trace([end, start]);
  assert.equal(up.info.upstreamFromKm, 0);
  assert.deepEqual(up.coords, down.coords.reverse());
});

test('Rio Cipo uses the national OSM river through the Pedro Sabino crossing without Overpass', async t => {
  const root = new URL('./public/', import.meta.url);
  for (const file of ['bho6/v1/index.json', 'osm/v1/index.json']) {
    if (!await readFile(new URL(file, root)).catch(() => null)) return t.skip('Local tiles required');
  }
  const network = await import(moduleUrl + '#cipo');
  const calls = [];
  globalThis.fetch = async path => {
    calls.push(path);
    return new Response(await readFile(new URL(path.slice(1), root)));
  };
  const rio = async point => (await network.snap(point)).find(c => c.name === 'Rio Cipó');
  const result = await network.trace([await rio([-43.74935, -19.21117]), await rio([-43.76129, -19.20328])]);
  const line = lineString(result.coords, { bho6: result.info });
  const next = await network.refineNewRoute(line, new AbortController().signal);
  assert.ok(calls.every(url => url.startsWith('/')));
  const osm = network.originSummary(next).find(s => s.source === 'osm');
  assert.ok(osm && osm.km > 2);
  assert.ok(next.geometry.coordinates.some(p => straightKm(p, [-43.7585296, -19.206969]) < 0.03));
  assert.equal(network.resample(next).distKm.at(-1), network.lengthKm(next));
});
