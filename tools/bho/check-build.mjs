// Exercise the bundled worker against the actual static files before hosting.
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dist = fileURLToPath(new URL('../../web/dist/', import.meta.url));
const folder = join(dist, 'bho6/v1');
const sizes = JSON.parse(await readFile(join(folder, 'index.json'), 'utf8'));
let bytes = 0;
for (const [key, size] of Object.entries(sizes)) {
  assert.equal((await stat(join(folder, `${key}.bin`))).size, size, key);
  bytes += size;
}
console.log(`${Object.keys(sizes).length} BHO6 tiles, ${bytes} bytes`);

let reply;
globalThis.self = { postMessage: data => { reply = data; } };
let transfer = 0;
globalThis.fetch = async path => {
  const buffer = await readFile(join(dist, path));
  transfer += buffer.length;
  return new Response(buffer);
};
const assets = join(dist, 'assets');
const worker = (await readdir(assets)).find(name => /^hydro\.worker-.*\.js$/.test(name));
assert.ok(worker, 'Missing BHO6 worker');
await import(pathToFileURL(join(assets, worker)));

async function run(kind, input) {
  reply = null;
  await self.onmessage({ data: { kind, input, id: 1 } });
  if (reply.error) throw new Error(reply.error);
  return reply.result;
}

const [start] = await run('snap', [-46.2407, -9.772408333333]);
const [finish] = await run('snap', [-45.9282, -9.12453888889]);
assert.equal(start.code, 2572987);
assert.equal(finish.code, 1316101);
assert.deepEqual([Math.round(start.meters), Math.round(finish.meters)], [21, 97]);
const { coords, info } = await run('trace', [start, finish]);
assert.equal(info.reaches, 83);
assert.deepEqual(info.rivers.map(r => +r.km.toFixed(2)), [39.6, 55.12, 23.64]);
assert.deepEqual(info.areas.map(Math.round), [1020, 12786]);
assert.deepEqual(coords[0], start.point);
assert.deepEqual(coords.at(-1), finish.point);
console.log(`Alto Parnaiba: ${coords.length} vertices, ${transfer} bytes fetched`);
const endpoint = { ...start, point: start.line.at(-1), position: start.line.length - 1 };
const forward = await run('trace', [start, endpoint]);
assert.equal(forward.info.reaches, 1);
assert.equal(forward.info.upstreamFromKm, undefined);
const reverse = await run('trace', [endpoint, start]);
assert.equal(reverse.info.upstreamFromKm, 0);
assert.deepEqual(reverse.coords, forward.coords.reverse());
assert.deepEqual(await run('snap', [0, 0]), []);
for (const zoom of [6, 9, 13]) {
  const { named, unnamed } = await run('view',
    { bounds: [-46.3, -9.8, -45.8, -9.1], zoom, labelsOnly: false });
  if (zoom >= 9) assert.ok(named.length || unnamed.some(group => group.length));
}
console.log('BHO6 worker OK');
