"""CLI de amostragem DEM para o benchmark de providers (bench.mjs).

Uso (rodar com o venv de functions/):
  python tools/elevbench/sample.py <PROVIDER> < input.json > output.json

input.json:
  {"coords": [[lon, lat], ...]}       -> {"elevations": [...], "native": [...],
                                          "waterMask": [...]}
  {"paths":  [[[lon,lat], ...], ...]} -> {"pixels": [{"elev": [...],
                                          "wbm": [...]} | null, ...]}
"""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "functions"))

import dem  # noqa: E402


def main() -> None:
    source = sys.argv[1] if len(sys.argv) > 1 else "COPERNICUS_GLO30"
    provider = dem.PROVIDERS.get(source)
    if provider is None:
        sys.exit(f"Provider desconhecido: {source}. Opções: {list(dem.PROVIDERS)}")

    data = json.load(sys.stdin)
    if "coords" in data:
        points = [(float(lon), float(lat)) for lon, lat in data["coords"]]
        samples = dem.sample_points(points, provider)
        print(json.dumps({
            "elevations": [p["elev"] for p in samples],
            "native": [p["native"] for p in samples],
            "waterMask": [p["wbm"] for p in samples],
        }))
    elif "paths" in data:
        paths = [[(float(lon), float(lat)) for lon, lat in p] for p in data["paths"]]
        print(json.dumps({"pixels": [dem.path_cells(p, provider) for p in paths]}))
    else:
        sys.exit("Esperado {coords: [...]} ou {paths: [...]}")


if __name__ == "__main__":
    main()
