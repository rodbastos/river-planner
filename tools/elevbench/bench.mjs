/**
 * Benchmark de fontes de elevação — compara COPERNICUS_GLO30 e ALOS_AW3D30
 * com exatamente o mesmo pipeline de processamento (geo.ts + dem.py).
 *
 * Uso (na raiz do repo):
 *   node tools/elevbench/bench.mjs [--json] [rota.kml]
 *
 * Gera a rota na BHO6 pelos pontos A e C abaixo (Rio Grande, MG), amostra
 * cada provider via tools/elevbench/sample.py (venv de functions/) e imprime,
 * por ponto de validação: elevação bruta/nativa/tratada, rupturas e desnível/
 * declividade nas janelas de 100 m a 2 km. As coordenadas são casos de
 * validação — nenhuma regra do algoritmo depende delas.
 */
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const WEB = join(ROOT, 'web');
const PY = join(ROOT, 'functions', 'venv', 'Scripts', 'python.exe');
const SAMPLE = join(ROOT, 'tools', 'elevbench', 'sample.py');
const JSON_OUT = process.argv.includes('--json');

const webRequire = createRequire(join(WEB, 'package.json'));
const { build } = webRequire('esbuild');

// Pontos de validação no Rio Grande, MG (ver AGENTS.md / routing.test.mjs).
const SPOTS = [
  { id: 'A', lon: -44.16099, lat: -21.88820, note: 'queda real ~5 m' },
  { id: 'B', lon: -44.13442, lat: -21.86958, note: 'falso positivo conhecido' },
  { id: 'C', lon: -44.10645, lat: -21.61409, note: 'queda 3–4 m + 1 m a 50 m' },
  { id: 'D', lon: -44.12760, lat: -21.87144, note: 'trecho plano, falso positivo' },
];
const SLOPE_WINDOWS_KM = [0.1, 0.2, 0.3, 0.5, 1, 2];
const PROVIDERS = ['COPERNICUS_GLO30', 'ALOS_AW3D30'];

const { outputFiles } = await build({
  stdin: {
    contents: `export * from './src/lib/network'; export * from './src/lib/geo';`,
    resolveDir: WEB,
  },
  bundle: true, write: false, format: 'esm',
});
const moduleUrl = `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`;
const geo = await import(moduleUrl);
const { snap, trace, resample, processProfile, breakCandidates, pixelPaths,
  breakDiagnostics, slopeWindows, straightKm, lengthKm, chainage } = geo;

// Tiles BHO6 locais: web/public/bho6/v1 (mesmos servidos pelo hosting).
globalThis.fetch = async (path) => {
  const rel = String(path).replace(/^\/bho6\/v1\//, '');
  const buf = await readFile(join(WEB, 'public', 'bho6', 'v1', rel));
  return new Response(buf, { headers: { 'content-type': 'application/octet-stream' } });
};

function nearestCands(list) {
  return list.find(c => /rio grande/i.test(c.name)) ?? list[0];
}

async function snapOnRioGrande(pt) {
  const cands = await snap(pt);
  const c = nearestCands(cands);
  if (!c) throw new Error(`Sem rio a 300 m de ${pt}`);
  return c;
}

function sample(provider, payload) {
  const out = execFileSync(PY, [SAMPLE, provider], {
    input: JSON.stringify(payload), cwd: ROOT, maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(out.toString('utf8'));
}

// Rota: ~15 vértices de margem a montante de A e a jusante de C, para que as
// medianas 30–150 m dos dois lados tenham contexto nos extremos.
const [aSnap, cSnap] = await Promise.all([
  snapOnRioGrande([SPOTS[0].lon, SPOTS[0].lat]),
  snapOnRioGrande([SPOTS[2].lon, SPOTS[2].lat]),
]);
const margin = 15;
const putIn = aSnap.line[Math.max(0, Math.floor(aSnap.position) - margin)];
const takeOut = cSnap.line[Math.min(cSnap.line.length - 1, Math.ceil(cSnap.position) + margin)];
const [sA, sC] = await Promise.all([snapOnRioGrande(putIn), snapOnRioGrande(takeOut)]);
let traced = await trace([sA, sC]);
if (traced.info.upstreamFromKm != null) traced = await trace([sC, sA]);

const line = { type: 'Feature', properties: { bho6: traced.info },
  geometry: { type: 'LineString', coordinates: traced.coords } };
const totalKm = lengthKm(line);
const km = chainage(line);
console.log(`Rota: ${totalKm.toFixed(2)} km · ${traced.info.rivers.map(r => `${r.name}${r.upstream ? ' (subida)' : ''}`).join(' → ')}`);
if (traced.info.upstreamFromKm != null) {
  console.log(`Aviso: trecho contra a correnteza a partir de ${traced.info.upstreamFromKm.toFixed(2)} km`);
}

// Cada ponto precisa estar perto da rota traçada.
const verts = line.geometry.coordinates;
const spotKm = SPOTS.map(s => {
  let best = Infinity, idx = 0;
  verts.forEach((v, i) => {
    const d = straightKm([s.lon, s.lat], v);
    if (d < best) { best = d; idx = i; }
  });
  if (best > 0.3) console.log(`AVISO: ponto ${s.id} a ${(best * 1000).toFixed(0)} m do traçado`);
  return { ...s, km: km[idx], vertex: idx };
});

const { distKm, coords } = resample(line);
console.log(`${distKm.length} estações a cada 30 m`);

const profiles = {};
for (const source of PROVIDERS) {
  console.log(`\nAmostrando ${source}…`);
  const sampled = sample(source, { coords });
  const raw = sampled.elevations;
  const turn = distKm.indexOf(line.properties?.bho6?.upstreamFromKm);
  const paths = [], keys = [];
  for (const { index } of breakCandidates(raw, distKm, turn)) {
    paths.push(...pixelPaths(line, distKm, index));
    keys.push(index);
  }
  const breakCells = {};
  if (paths.length) {
    const { pixels } = sample(source, { paths });
    if (pixels.length === paths.length) {
      keys.forEach((k, i) => { breakCells[k] = [pixels[2 * i], pixels[2 * i + 1]]; });
    }
  }
  profiles[source] = processProfile(line, {
    distKm, coords, raw, native: sampled.native, waterMask: sampled.waterMask,
    sampleStepM: 30, breakCells, algoVersion: 2, elevationSource: source,
  });
}

const fmt = (v, d = 2) => v == null || Number.isNaN(v) ? '—' : v.toFixed(d);
const report = { routeKm: totalKm, rivers: traced.info.rivers, spots: [] };

for (const spot of spotKm) {
  console.log(`\n===== ${spot.id} (${spot.lon}, ${spot.lat}) — ${spot.note} · km ${fmt(spot.km, 3)} =====`);
  const entry = { ...spot, providers: {} };
  for (const source of PROVIDERS) {
    const p = profiles[source];
    // Estação mais próxima do ponto.
    let idx = 0, best = Infinity;
    coords.forEach((c, i) => {
      const d = straightKm([spot.lon, spot.lat], c);
      if (d < best) { best = d; idx = i; }
    });
    const turn = p.upstreamFromKm == null ? -1 : distKm.indexOf(p.upstreamFromKm);
    const breaks = breakDiagnostics(p.raw, distKm, turn, p.breakCells, source)
      .filter(b => Math.abs((distKm[b.index - 1] + distKm[b.index]) / 2 - distKm[idx]) <= 0.150 + 1e-8);
    const windows = SLOPE_WINDOWS_KM.map(w => {
      const s = slopeWindows(p, w)[idx];
      return { windowKm: w, a: s.a, b: s.b, dropM: s.drop, slopeMKm: s.slope };
    });
    entry.providers[source] = {
      station: idx, distKm: distKm[idx], offsetM: best * 1000,
      raw: p.raw[idx], native: p.native?.[idx], smooth: p.smooth[idx],
      breaks, windows,
    };
    console.log(`\n  [${source}] estação ${idx} (km ${fmt(distKm[idx], 3)}, ${fmt(best * 1000, 0)} m do ponto)`);
    console.log(`    bruta ${fmt(p.raw[idx])} · nativa ${fmt(p.native?.[idx])} · tratada ${fmt(p.smooth[idx])}`);
    if (!breaks.length) console.log('    sem rupturas candidatas a ±150 m');
    for (const b of breaks) {
      console.log(`    ruptura idx ${b.index} (km ${fmt((distKm[b.index - 1] + distKm[b.index]) / 2, 3)}): ` +
        `${b.status} · desnível entre medianas ${fmt(b.medianDrop)} m · pixel gap ${fmt(b.pixelGap)} m` +
        `${b.artefact ? ' · artefact' : ''} · ${b.reason}`);
    }
    console.log('    janela | desnível (m) | declividade (m/km)');
    for (const w of windows) {
      console.log(`    ${fmt(w.windowKm * 1000, 0).padStart(4)} m | ${fmt(w.dropM).padStart(7)} | ${fmt(w.slopeMKm)}`);
    }
  }
  report.spots.push(entry);
}

if (JSON_OUT) {
  const out = join(ROOT, 'tools', 'elevbench', 'report.json');
  await writeFile(out, JSON.stringify(report, null, 2));
  console.log(`\nRelatório salvo em ${out}`);
}
