import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { lineString } from '@turf/helpers';

const { outputFiles } = await build({
  stdin: { contents: `export * from './src/lib/network'; export * from './src/lib/geo';`, resolveDir: process.cwd() },
  bundle: true, write: false, format: 'esm',
});
const moduleUrl = `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`;
const { snap, trace, resample, processElevations, lateralSamples, sectionMinima, straightKm,
  prepareDrag, lengthKm, pointAtKm } = await import(moduleUrl);

test('drag moves a local stretch without changing endpoints or the original track', () => {
  const line = lineString([0, 1, 2, 3, 4, 5, 6].map(i => [i * 0.001, 0]));
  const moved = prepareDrag(line, 3, 0, 200).finish([0.003, 0.001]);
  const coords = moved.geometry.coordinates;
  assert.deepEqual(coords[3], [0.003, 0.001]);
  assert.ok(coords[2][1] > 0 && coords[2][1] < 0.001);
  for (const i of [0, 1, 5, 6]) assert.deepEqual(coords[i], line.geometry.coordinates[i]);
  assert.equal(line.geometry.coordinates[3][1], 0);
  assert.ok(lengthKm(moved) > lengthKm(line));
});

test('cross sections follow the local direction, including both endpoints', () => {
  const line = lineString([[-41, -5], [-41, -4.99], [-40.99, -4.99]]);
  const profile = resample(line);
  const sides = lateralSamples(line, profile, 50);
  assert.equal(sides.length, profile.coords.length * 4);
  for (const i of [0, profile.coords.length - 1]) {
    const center = profile.coords[i];
    const section = sides.slice(i * 4, i * 4 + 4);
    assert.deepEqual(section.map(p => Math.round(straightKm(p, center) * 1000)), [25, 25, 50, 50]);
    const axis = i === 0 ? 0 : 1;
    assert.ok((section[0][axis] - center[axis]) * (section[3][axis] - center[axis]) < 0);
    assert.ok(section.every(p => Math.abs(p[1 - axis] - center[1 - axis]) < 1e-7));
  }
});

test('cross sections retain lower center samples and ignore missing DEM values', () => {
  const raw = [100, 30, null, null];
  const sides = [90, 80, null, 95, 40, 50, 60, 70, null, null, -2, null, null, null, null, null];
  assert.deepEqual(sectionMinima(raw, sides, 50).get(50), [80, 30, -2, null]);
  assert.deepEqual(raw, [100, 30, null, null]);
});

test('widening the search only samples new bands and preserves narrower profiles', () => {
  const line = lineString([[-41, -5], [-41, -4.999]]);
  const profile = resample(line);
  const outer = lateralSamples(line, profile, 300, 50);
  assert.equal(outer.length, 40);
  assert.equal(Math.round(straightKm(profile.coords[0], outer[0]) * 1000), 75);
  assert.equal(Math.round(straightKm(profile.coords[0], outer[19]) * 1000), 300);
  const heights = outer.map(() => 150);
  heights[6] = 70; // 150 m from the first station
  heights[39] = 40; // 300 m from the second station
  const bands = sectionMinima([100, 90], heights, 300, 50);
  assert.deepEqual(bands.get(100), [100, 90]);
  assert.deepEqual(bands.get(150), [70, 90]);
  assert.deepEqual(bands.get(300), [70, 40]);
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

test('inserting a point before a confluence preserves the turn and remeasures both legs', async () => {
  const { coords, info } = await trace([a, b]);
  const original = lineString(coords, { bho6: info });
  const edited = prepareDrag(original, 0, 0.5, 0).finish([0.175, 0.21]);
  const updated = edited.properties.bho6;
  assert.equal(edited.geometry.coordinates.length, 4);
  assert.ok(updated.upstreamFromKm > info.upstreamFromKm);
  assert.equal(updated.rivers[0].km, updated.upstreamFromKm);
  assert.deepEqual(pointAtKm(edited, updated.upstreamFromKm), J);
  assert.ok(Math.abs(updated.rivers[1].km - info.rivers[1].km) < 1e-8);
  assert.equal(original.geometry.coordinates.length, 3);
  assert.ok(resample(edited).distKm.includes(updated.upstreamFromKm));
});

test('coincident points and separate outlets are not routes', async () => {
  await assert.rejects(trace([a, a]), /coincidem/);
  await assert.rejects(trace([a, d]), /conexão/);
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
