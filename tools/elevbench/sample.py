"""CLI de amostragem DEM para o benchmark (bench.mjs).

Uso (rodar com o venv de functions/):
  python tools/elevbench/sample.py < input.json > output.json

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
    provider = dem.ALOS_AW3D30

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
