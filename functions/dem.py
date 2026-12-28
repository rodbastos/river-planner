"""Copernicus DEM GLO-30 sampling via Cloud Optimized GeoTIFFs on AWS.

Public bucket layout:
  https://copernicus-dem-30m.s3.amazonaws.com/
    Copernicus_DSM_COG_10_S10_00_W047_00_DEM/Copernicus_DSM_COG_10_S10_00_W047_00_DEM.tif

Tiles are 1 degree x 1 degree, EPSG:4326, float32 elevations.
Only HTTP range requests are performed — nothing is stored.
"""

from __future__ import annotations

import math
from functools import lru_cache
from itertools import pairwise

import numpy as np
import rasterio
from rasterio.errors import RasterioIOError
from rasterio.windows import Window

BUCKET = "https://copernicus-dem-30m.s3.amazonaws.com"


def _tile_name(lat_deg: int, lon_deg: int) -> str:
    lat_part = f"{'N' if lat_deg >= 0 else 'S'}{abs(lat_deg):02d}"
    lon_part = f"{'E' if lon_deg >= 0 else 'W'}{abs(lon_deg):03d}"
    stem = f"Copernicus_DSM_COG_10_{lat_part}_00_{lon_part}_00_DEM"
    return f"{BUCKET}/{stem}/{stem}.tif"


def tiles_for_points(points: list[tuple[float, float]]) -> list[str]:
    """Return the set of COG tile URLs needed to cover lon/lat points."""
    keys = {(math.floor(lat), math.floor(lon)) for lon, lat in points}
    return [_tile_name(lat, lon) for lat, lon in sorted(keys)]


@lru_cache(maxsize=16)
def _open_tile(url: str):
    return rasterio.open(url)


def _crossings(a: float, b: float):
    """Fractions along a segment where a coordinate crosses an integer."""
    for edge in range(math.floor(min(a, b)) + 1, math.ceil(max(a, b))):
        yield (edge - a) / (b - a)


def _path_pixels(path):
    # Split at tile boundaries first: pixel widths can differ across tiles.
    for (x, y), (u, v) in pairwise(path):
        def point(t):
            return x + (u - x) * t, y + (v - y) * t

        tiles = sorted({0., 1., *_crossings(x, u), *_crossings(y, v)})
        for start, end in pairwise(tiles):
            lon, lat = point((start + end) / 2)
            url = _tile_name(math.floor(lat), math.floor(lon))
            ds = _open_tile(url)
            col, row = ~ds.transform * point(start)
            last_col, last_row = ~ds.transform * point(end)
            edges = sorted({0., 1., *_crossings(col, last_col), *_crossings(row, last_row)})
            for left, right in pairwise(edges):
                # Identify every cell traversed, including short corner crossings.
                t = (left + right) / 2
                r = min(ds.height - 1, max(0, math.floor(row + t * (last_row - row))))
                c = min(ds.width - 1, max(0, math.floor(col + t * (last_col - col))))
                yield url, r, c


def first_three_pixels(path: list[tuple[float, float]]) -> list[float] | None:
    """Read native cells in path order. Missing data invalidates the side."""
    seen = set()
    values = []
    try:
        for url, row, col in _path_pixels(path):
            key = (url, row, col)
            if key in seen:
                continue
            seen.add(key)
            ds = _open_tile(url)
            value = float(ds.read(1, window=Window(col, row, 1, 1))[0, 0])
            if not math.isfinite(value) or value == ds.nodata:
                return None
            values.append(value)
            if len(values) == 3:
                return values
    except RasterioIOError:
        return None
    return None


def _bilinear_sample(dataset, lon: float, lat: float) -> float | None:
    """Bilinear interpolation of the tile at lon/lat. None when nodata."""
    # GDAL's affine transform references pixel corners. Elevations are at
    # pixel centres, including for the GLO-30 PixelIsPoint GeoTIFFs.
    fx, fy = ~dataset.transform * (lon, lat)
    w, h = dataset.width, dataset.height
    fx = min(max(fx - 0.5, 0.0), w - 1)
    fy = min(max(fy - 0.5, 0.0), h - 1)

    x0, y0 = int(math.floor(fx)), int(math.floor(fy))
    dx, dy = fx - x0, fy - y0

    x1 = min(x0 + 1, w - 1)
    y1 = min(y0 + 1, h - 1)

    arr = dataset.read(
        1, window=Window(x0, y0, x1 - x0 + 1, y1 - y0 + 1)
    ).astype("float64")
    nodata = dataset.nodata
    if nodata is not None:
        arr[arr == nodata] = np.nan

    if np.isnan(arr).all():
        return None

    # A window on the last row/column can be 1x2, 2x1 or 1x1.
    weights = np.outer([1 - dy, dy], [1 - dx, dx])[:arr.shape[0], :arr.shape[1]]
    weights[np.isnan(arr)] = 0
    total = weights.sum()
    return float(np.nansum(arr * weights) / total) if total > 0 else None


def sample_elevations(points: list[tuple[float, float]]) -> list[float | None]:
    """Sample GLO-30 elevations for a list of (lon, lat) tuples.

    Returns one elevation (meters) per point, or None when no data.
    """
    results: list[float | None] = [None] * len(points)

    # Group point indices by tile so each tile is opened once.
    groups: dict[tuple[int, int], list[int]] = {}
    for i, (lon, lat) in enumerate(points):
        groups.setdefault((math.floor(lat), math.floor(lon)), []).append(i)

    for key, idxs in groups.items():
        url = _tile_name(*key)
        try:
            ds = _open_tile(url)
        except RasterioIOError:
            continue
        for i in idxs:
            lon, lat = points[i]
            try:
                results[i] = _bilinear_sample(ds, lon, lat)
            except Exception:
                results[i] = None

    return results
