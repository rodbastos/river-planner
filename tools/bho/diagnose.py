import json
import zlib
from collections import Counter
from contextlib import closing
from time import perf_counter

import numpy as np
import shapely

from database import RTREE, SOURCE, TABLE, connect, wkb


def diagnose(db):
    started = perf_counter()
    size = db.execute(f"SELECT max(cotrecho) FROM {TABLE}").fetchone()[0] + 1
    # Zero is reserved for the end of a path. Index directly by cotrecho.
    fids = np.zeros(size, dtype=np.uint32)
    downstream = np.zeros_like(fids)
    origins = np.zeros_like(fids)
    ends = np.zeros_like(fids)
    tiles = {1: Counter(), 0.5: Counter()}
    vertices = total = multipart = geom_bytes = 0
    fields = "noriocomp nuareamont nucomptrec nustrahler cobacia nutrjus".split()
    populated = Counter()
    query = db.execute(f"""
        SELECT fid,cotrecho,noorigem,nodestino,geom,
               {','.join(fields)} FROM {TABLE}
    """)
    while rows := query.fetchmany(20000):
        total += len(rows)
        fid, code, origin, end, blobs, *attrs = zip(*rows)
        ids = np.asarray(code, dtype=np.int64)
        if ids.min() <= 0 or np.any(fids[ids]) or len(np.unique(ids)) != len(ids):
            raise ValueError("Invalid or duplicate cotrecho")
        fids[ids], origins[ids], ends[ids] = fid, origin, end
        downstream[ids] = [v or 0 for v in attrs[-1]]
        for field, values in zip(fields, attrs):
            populated[field] += len(rows) - values.count(None)
        lines = shapely.from_wkb([wkb(b) for b in blobs])
        vertices += int(shapely.get_num_coordinates(lines).sum())
        multipart += int((shapely.get_num_geometries(lines) > 1).sum())
        lengths = np.fromiter(map(len, blobs), dtype=np.int64)
        geom_bytes += int(lengths.sum())
        bounds = shapely.bounds(lines)
        centers = (bounds[:, :2] + bounds[:, 2:]) / 2
        for step, counts in tiles.items():
            # One canonical copy per reach, assigned by bounding-box center.
            x, y = np.floor(centers / step).astype(int).T
            keys, indices = np.unique(x * 1000 + y, return_inverse=True)
            counts.update(dict(zip(keys, np.bincount(indices.ravel(), weights=lengths))))

    present = fids != 0
    exceptions = np.flatnonzero(present & (fids != np.arange(size)))
    valid = (downstream < size) & present[downstream.clip(max=size-1)]
    missing = (downstream != 0) & ~valid
    jumps = np.where(valid, downstream, 0)
    mismatches = valid & (ends != origins[jumps])
    # After >= N jumps only paths that enter a cycle remain nonzero.
    for _ in range(size.bit_length()):
        jumps = jumps[jumps]
    report = {
        "source_bytes": SOURCE.stat().st_size,
        "version": db.execute(f"SELECT dsversao FROM {TABLE} LIMIT 1").fetchone()[0],
        "reaches": total, "vertices": vertices, "multipart": multipart,
        "geometry_bytes": geom_bytes, "non_null": populated,
        "rtree_entries": db.execute(f"SELECT count(*) FROM {RTREE}").fetchone()[0],
        "fid_exceptions": len(exceptions),
        "terminals": int((present & (downstream == 0)).sum()),
        "missing_downstream": int(missing.sum()),
        "node_mismatches": int(mismatches.sum()),
        "paths_entering_cycles": int(np.count_nonzero(jumps)),
        "downstream_uint32_bytes": downstream.nbytes,
        "downstream_zlib_bytes": len(zlib.compress(downstream)),
        "geometry_bytes_by_grid_degrees": {
            step: dict(cells=len(counts), **dict(zip(
                ("median", "p95", "max"),
                np.percentile(list(counts.values()), [50, 95, 100]).tolist(),
            ))) for step, counts in tiles.items()
        },
        "seconds": round(perf_counter() - started, 2),
    }
    return report


if __name__ == "__main__":
    with closing(connect()) as connection:
        print(json.dumps(diagnose(connection), indent=2))
