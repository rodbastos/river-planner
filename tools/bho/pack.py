"""Compile the national GeoPackage into versioned, static browser tiles."""

import gzip
import json
import math
import struct
import tempfile
from collections import defaultdict
from contextlib import closing
from pathlib import Path

import numpy as np
import shapely

from database import ROOT, TABLE, connect, wkb

OUTPUT = ROOT / "web/public/bho6/v1"
HEADER = struct.Struct("<IIfIH")


def pack(rows, lines, step, padding, tiles):
    # One header, UTF-8 name, then delta-coded int32 lon/lat pairs at 1e-7 degrees.
    counts = shapely.get_num_coordinates(lines)
    starts = counts.cumsum() - counts
    coords = np.rint(shapely.get_coordinates(lines) * 1e7).astype("<i4")
    deltas = np.diff(coords, axis=0, prepend=coords[:1])
    deltas[starts] = coords[starts]
    raw = memoryview(deltas).cast("B")
    bounds = shapely.bounds(lines) + [-padding, -padding, padding, padding]
    cells = np.floor(bounds / step).astype(int).tolist()
    for row, n, start, (a, b, c, d) in zip(rows, counts.tolist(), starts.tolist(), cells):
        code, successor, area, name, _ = row
        label = (name or "").encode()
        record = HEADER.pack(code, successor or 0, area, n, len(label)) + label
        record += raw[start*8:(start+n)*8]
        # Replicate over boundaries, including the 300 m snap search radius.
        for x in range(a, c+1):
            for y in range(b, d+1):
                tiles[f"{step}_{x}_{y}"].extend(record)


def compile_network(db, spool):
    cursor = db.execute(f"SELECT cotrecho,nutrjus,nuareamont,noriocomp,geom FROM {TABLE}")
    total = 0
    while rows := cursor.fetchmany(50000):
        lines = shapely.from_wkb([wkb(r[4]) for r in rows])
        if np.any(shapely.get_num_geometries(lines) != 1):
            raise ValueError("Expected single-part BHO6 geometries")
        tiles = defaultdict(bytearray)
        pack(rows, lines, 0.5, 0.005, tiles)
        areas = np.array([r[2] for r in rows])
        for step, threshold, tolerance in [(2, 250, 0.00075), (10, 25000, 0.008)]:
            indices = np.flatnonzero(areas >= threshold)
            if len(indices):
                simplified = shapely.simplify(lines[indices], tolerance, preserve_topology=False)
                pack([rows[i] for i in indices], simplified, step, 0, tiles)
        for key, records in tiles.items():
            with (spool / key).open("ab") as f:
                f.write(records)
        total += len(rows)
        if total % 500000 == 0:
            print(total, flush=True)

    OUTPUT.mkdir(parents=True, exist_ok=True)
    sizes = {}
    for path in sorted(spool.iterdir()):
        data = gzip.compress(path.read_bytes(), compresslevel=4, mtime=0)
        (OUTPUT / f"{path.name}.bin").write_bytes(data)
        sizes[path.name] = len(data)
    (OUTPUT / "index.json").write_text(json.dumps(sizes, separators=(",", ":")))
    print(total, "reaches,", len(sizes), "tiles,", sum(sizes.values()), "bytes")


if __name__ == "__main__":
    with closing(connect()) as connection, tempfile.TemporaryDirectory(dir=ROOT / "data") as tmp:
        compile_network(connection, Path(tmp))
