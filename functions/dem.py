"""DEM sampling via Cloud Optimized GeoTIFFs over HTTP range requests.

Two providers share the same pipeline; each supplies its own tile URLs,
geotransform, nodata and validity mask:

COPERNICUS_GLO30 — https://copernicus-dem-30m.s3.amazonaws.com/
  Copernicus_DSM_COG_10_S10_00_W047_00_DEM/Copernicus_DSM_COG_10_S10_00_W047_00_DEM.tif
  Copernicus_DSM_COG_10_S10_00_W047_00_DEM/AUXFILES/Copernicus_DSM_COG_10_S10_00_W047_00_WBM.tif
  The Water Body Mask (WBM) is a same-grid uint8 classification: 0 none,
  1 ocean, 2 lake, 3 river. Classes 2 and 3 are edited water surfaces.

ALOS_AW3D30 — JAXA Earth API COG collection (level 3 = 1°x1° tiles, 1 arcsec)
  https://s3.ap-northeast-1.wasabisys.com/je-pds/cog/v1/
    JAXA.EORC_ALOS.PRISM_AW3D30.v3.2_global/2021-02/3/
      W045.00-W044.00/W045.00-S22.00-W044.00-S21.00-DSM.tiff
      W045.00-W044.00/W045.00-S22.00-W044.00-S21.00-MSK.tiff
  The MSK is a same-grid uint8 bitfield: bits 0-1 give the surface class
  (0 valid, 1 cloud/snow — invalid, 2 land water/low correlation, 3 sea) and
  bits 2-7 identify which DEM filled a void (>= 4: valid data from another
  source). DSM is int16 with nodata -9999.

Tiles are 1 degree x 1 degree, EPSG:4326, float32/int16 elevations. Mask
lookups always go through each dataset's own transform — the two grids are
not assumed to share pixel alignment. Only HTTP range requests are
performed — nothing is stored.
"""

from __future__ import annotations

import math
from functools import lru_cache
from itertools import pairwise
from typing import Callable, NamedTuple

import numpy as np
import rasterio
from rasterio.errors import RasterioIOError
from rasterio.windows import Window

BUCKET = "https://copernicus-dem-30m.s3.amazonaws.com"
ALOS_BASE = (
    "https://s3.ap-northeast-1.wasabisys.com/je-pds/cog/v1/"
    "JAXA.EORC_ALOS.PRISM_AW3D30.v3.2_global/2021-02/3"
)

# Mask classes considered water surfaces for the conditioned bilinear.
# Copernicus WBM: 2 lake, 3 river. ALOS MSK low bits: 2 land water/low
# correlation, 3 sea.
WBM_WATER = (2, 3)


class Provider(NamedTuple):
    id: str
    label: str
    version: str
    dem_url: Callable[[int, int], str]    # (lat_deg, lon_deg) -> tile URL
    mask_url: Callable[[int, int], str]   # (lat_deg, lon_deg) -> mask URL
    surface: Callable                     # mask value(s) -> surface class
    invalid: Callable                     # mask value(s) -> bool / bool array
    has_invalid: bool                     # whether the mask can invalidate pixels


def _stem(lat_deg: int, lon_deg: int) -> str:
    lat_part = f"{'N' if lat_deg >= 0 else 'S'}{abs(lat_deg):02d}"
    lon_part = f"{'E' if lon_deg >= 0 else 'W'}{abs(lon_deg):03d}"
    return f"Copernicus_DSM_COG_10_{lat_part}_00_{lon_part}_00"


def _tile_name(lat_deg: int, lon_deg: int) -> str:
    return f"{BUCKET}/{_stem(lat_deg, lon_deg)}_DEM/{_stem(lat_deg, lon_deg)}_DEM.tif"


def _wbm_name(lat_deg: int, lon_deg: int) -> str:
    return f"{BUCKET}/{_stem(lat_deg, lon_deg)}_DEM/AUXFILES/{_stem(lat_deg, lon_deg)}_WBM.tif"


def _alos_name(lat_deg: int, lon_deg: int, kind: str) -> str:
    west = f"{'E' if lon_deg >= 0 else 'W'}{abs(lon_deg):06.2f}"
    east = f"{'E' if lon_deg + 1 >= 0 else 'W'}{abs(lon_deg + 1):06.2f}"
    south = f"{'N' if lat_deg >= 0 else 'S'}{abs(lat_deg):05.2f}"
    north = f"{'N' if lat_deg + 1 >= 0 else 'S'}{abs(lat_deg + 1):05.2f}"
    return f"{ALOS_BASE}/{west}-{east}/{west}-{south}-{east}-{north}-{kind}.tiff"


COPERNICUS_GLO30 = Provider(
    id="COPERNICUS_GLO30",
    label="Copernicus DEM 30m",
    version="GLO-30",
    dem_url=_tile_name,
    mask_url=_wbm_name,
    surface=lambda v: v,
    # The WBM classifies surfaces; it carries no validity information.
    invalid=lambda v: np.zeros(np.asarray(v).shape, dtype=bool),
    has_invalid=False,
)

ALOS_AW3D30 = Provider(
    id="ALOS_AW3D30",
    label="ALOS AW3D30",
    version="v3.2",
    dem_url=lambda lat, lon: _alos_name(lat, lon, "DSM"),
    mask_url=lambda lat, lon: _alos_name(lat, lon, "MSK"),
    surface=lambda v: np.asarray(v) & 3,
    # Only the unfilled cloud/snow class is unreliable; pixels filled by
    # another DEM (>= 4) are valid elevations.
    invalid=lambda v: np.asarray(v) == 1,
    has_invalid=True,
)

PROVIDERS = {p.id: p for p in (COPERNICUS_GLO30, ALOS_AW3D30)}


def tiles_for_points(points: list[tuple[float, float]],
                     provider: Provider = COPERNICUS_GLO30) -> list[str]:
    """Return the set of COG tile URLs needed to cover lon/lat points."""
    keys = {(math.floor(lat), math.floor(lon)) for lon, lat in points}
    return [provider.dem_url(lat, lon) for lat, lon in sorted(keys)]


@lru_cache(maxsize=32)
def _open_tile(url: str):
    return rasterio.open(url)


def _open_mask(provider: Provider, lat_deg: int, lon_deg: int):
    """Mask dataset for a tile, or None when the aux file is missing."""
    try:
        return _open_tile(provider.mask_url(lat_deg, lon_deg))
    except RasterioIOError:
        return None


def _mask_cell(ds, mask, row: int, col: int) -> tuple[int, int]:
    """The mask pixel under a DEM cell, honouring each grid's transform."""
    if mask.transform == ds.transform:
        return row, col
    lon, lat = ds.transform * (col + 0.5, row + 0.5)
    return mask.index(lon, lat)


def _mask_window(ds, mask, x0: int, y0: int, x1: int, y1: int) -> np.ndarray:
    """Mask values matching a DEM pixel window, aligned by coordinates."""
    h, w = y1 - y0 + 1, x1 - x0 + 1
    if mask.transform == ds.transform:
        return mask.read(1, window=Window(x0, y0, w, h))[:h, :w]
    out = np.empty((h, w), dtype="uint8")
    for r in range(h):
        for c in range(w):
            lon, lat = ds.transform * (x0 + c + 0.5, y0 + r + 0.5)
            mr, mc = mask.index(lon, lat)
            out[r, c] = mask.read(1, window=Window(mc, mr, 1, 1))[0, 0]
    return out


def _crossings(a: float, b: float):
    """Fractions along a segment where a coordinate crosses an integer."""
    for edge in range(math.floor(min(a, b)) + 1, math.ceil(max(a, b))):
        yield (edge - a) / (b - a)


def _path_pixels(path, provider: Provider):
    # Split at tile boundaries first: pixel widths can differ across tiles.
    for (x, y), (u, v) in pairwise(path):
        def point(t):
            return x + (u - x) * t, y + (v - y) * t

        tiles = sorted({0., 1., *_crossings(x, u), *_crossings(y, v)})
        for start, end in pairwise(tiles):
            lon, lat = point((start + end) / 2)
            key = (math.floor(lat), math.floor(lon))
            url = provider.dem_url(*key)
            ds = _open_tile(url)
            col, row = ~ds.transform * point(start)
            last_col, last_row = ~ds.transform * point(end)
            edges = sorted({0., 1., *_crossings(col, last_col), *_crossings(row, last_row)})
            for left, right in pairwise(edges):
                # Identify every cell traversed, including short corner crossings.
                t = (left + right) / 2
                r = min(ds.height - 1, max(0, math.floor(row + t * (last_row - row))))
                c = min(ds.width - 1, max(0, math.floor(col + t * (last_col - col))))
                yield key, r, c


def path_cells(path: list[tuple[float, float]], provider: Provider = COPERNICUS_GLO30,
               limit: int = 12):
    """DEM elevation and mask class of each distinct native cell on the path.

    Returns {"elev": [...], "wbm": [...]} or None on any unreadable or
    provider-invalid cell.
    """
    seen = set()
    elev, wbm = [], []
    try:
        for key, row, col in _path_pixels(path, provider):
            cell = (key, row, col)
            if cell in seen:
                continue
            seen.add(cell)
            ds = _open_tile(provider.dem_url(*key))
            value = float(ds.read(1, window=Window(col, row, 1, 1))[0, 0])
            if not math.isfinite(value) or value == ds.nodata:
                return None
            mask = _open_mask(provider, *key)
            cls = None
            if mask is not None:
                mrow, mcol = _mask_cell(ds, mask, row, col)
                cls = int(mask.read(1, window=Window(mcol, mrow, 1, 1))[0, 0])
                if provider.invalid(cls):
                    return None
            wbm.append(cls)
            elev.append(value)
            if len(elev) == limit:
                break
    except RasterioIOError:
        return None
    return {"elev": elev, "wbm": wbm} if elev else None


def _bilinear_sample(dataset, lon: float, lat: float, wbm=None,
                     provider: Provider = COPERNICUS_GLO30) -> dict:
    """Bilinear interpolation of the tile at lon/lat, conditioned on the mask.

    When the centre cell is marked as water, only neighbours of the same
    surface class contribute; without support the native centre value is
    used. Returns {"elev", "native", "wbm"} — fields are None without data.
    """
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

    row, col = dataset.index(lon, lat)
    center = dataset.read(1, window=Window(col, row, 1, 1))[0, 0]
    native = float(center) if math.isfinite(center) and center != nodata else None

    classes = None
    cls = None
    if wbm is not None:
        mrow, mcol = _mask_cell(dataset, wbm, row, col)
        cls = int(wbm.read(1, window=Window(mcol, mrow, 1, 1))[0, 0])
        # Pixels the provider marks invalid (e.g. ALOS cloud/snow) do not
        # contribute — neither as neighbours nor as the native reading.
        if provider.invalid(cls):
            native = None
        if provider.has_invalid or provider.surface(cls) in WBM_WATER:
            classes = _mask_window(dataset, wbm, x0, y0, x1, y1)
            arr[provider.invalid(classes)] = np.nan

    if np.isnan(arr).all():
        return {"elev": native, "native": native, "wbm": cls}

    # A window on the last row/column can be 1x2, 2x1 or 1x1.
    weights = np.outer([1 - dy, dy], [1 - dx, dx])[:arr.shape[0], :arr.shape[1]]
    weights[np.isnan(arr)] = 0

    if cls is not None and provider.surface(cls) in WBM_WATER:
        weights[provider.surface(classes) != provider.surface(cls)] = 0

    total = weights.sum()
    if total > 0:
        elev = float(np.nansum(arr * weights) / total)
    else:
        elev = native
    return {"elev": elev, "native": native, "wbm": cls}


def sample_points(points: list[tuple[float, float]],
                  provider: Provider = COPERNICUS_GLO30) -> list[dict]:
    """Sample the provider's DEM for (lon, lat) points: conditioned bilinear
    elevation, native cell value and mask class per point."""
    results: list[dict] = [{"elev": None, "native": None, "wbm": None}] * len(points)

    # Group point indices by tile so each tile is opened once.
    groups: dict[tuple[int, int], list[int]] = {}
    for i, (lon, lat) in enumerate(points):
        groups.setdefault((math.floor(lat), math.floor(lon)), []).append(i)

    for key, idxs in groups.items():
        try:
            ds = _open_tile(provider.dem_url(*key))
            mask = _open_mask(provider, *key)
        except RasterioIOError:
            continue
        for i in idxs:
            lon, lat = points[i]
            try:
                results[i] = _bilinear_sample(ds, lon, lat, mask, provider)
            except Exception:
                pass

    return results


def sample_elevations(points: list[tuple[float, float]],
                      provider: Provider = COPERNICUS_GLO30) -> list[float | None]:
    """Sample DEM elevations for a list of (lon, lat) tuples.

    Returns one elevation (meters) per point, or None when no data.
    """
    return [p["elev"] for p in sample_points(points, provider)]
