"""River Planner — Firebase Cloud Functions (Python).

Endpoints:
  sample_elevation    — callable; samples a DEM provider along a route
                        (Copernicus GLO-30 or ALOS AW3D30).
  telemetry_stations  — callable; estações telemétricas da ANA próximas à rota.
  telemetry_series    — callable; série adotada (cota/vazão/chuva) das estações.
"""

from firebase_admin import initialize_app
from firebase_functions import https_fn

import ana
import dem
import gusage

initialize_app()

MAX_POINTS = 20_000


def _require_auth(req: https_fn.CallableRequest) -> None:
    if req.auth is None:
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.UNAUTHENTICATED,
            message="Authentication required.",
        )
    provider = (req.auth.token.get("firebase") or {}).get("sign_in_provider")
    if provider == "anonymous":
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.UNAUTHENTICATED,
            message="Anonymous sign-in is not allowed.",
        )


@https_fn.on_call(timeout_sec=300, memory=512)
def sample_elevation(req: https_fn.CallableRequest) -> dict:
    _require_auth(req)

    source = (req.data or {}).get("source", "COPERNICUS_GLO30")
    provider = dem.PROVIDERS.get(source) if isinstance(source, str) else None
    if provider is None:
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.INVALID_ARGUMENT,
            message=f"Unknown elevation source: {source!r}",
        )

    coords = (req.data or {}).get("coords")
    if not isinstance(coords, list) or not coords:
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.INVALID_ARGUMENT,
            message="Expected {coords: [[lon, lat], ...]}",
        )
    if len(coords) > MAX_POINTS:
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.INVALID_ARGUMENT,
            message=f"Too many points (max {MAX_POINTS}).",
        )

    points: list[tuple[float, float]] = []
    for c in coords:
        try:
            lon, lat = float(c[0]), float(c[1])
        except (TypeError, ValueError, IndexError):
            raise https_fn.HttpsError(
                code=https_fn.FunctionsErrorCode.INVALID_ARGUMENT,
                message="Each coordinate must be [lon, lat].",
            )
        if not (-180 <= lon <= 180 and -90 <= lat <= 90):
            raise https_fn.HttpsError(
                code=https_fn.FunctionsErrorCode.INVALID_ARGUMENT,
                message="Coordinate out of range.",
            )
        points.append((lon, lat))

    lengths = req.data.get("pixelPathLengths")
    if lengths is not None:
        if (not isinstance(lengths, list)
                or not all(type(n) is int and n >= 2 for n in lengths)
                or sum(lengths) != len(points)):
            raise https_fn.HttpsError(
                code=https_fn.FunctionsErrorCode.INVALID_ARGUMENT,
                message="Invalid pixel path lengths.",
            )
        paths = []
        offset = 0
        for size in lengths:
            path = points[offset:offset + size]
            offset += size
            # Only short local paths are needed for break validation.
            if sum(abs(a - x) + abs(b - y) for (a, b), (x, y)
                   in zip(path, path[1:])) > 0.02:
                raise https_fn.HttpsError(
                    code=https_fn.FunctionsErrorCode.INVALID_ARGUMENT,
                    message="Pixel path too long.",
                )
            paths.append(dem.path_cells(path, provider))
        return {"pixels": paths, "sourceId": provider.id}

    samples = dem.sample_points(points, provider)
    return {
        "elevations": [p["elev"] for p in samples],
        "native": [p["native"] for p in samples],
        "waterMask": [p["wbm"] for p in samples],
        "tiles": dem.tiles_for_points(points, provider),
        "source": provider.label,
        "sourceId": provider.id,
        "version": provider.version,
    }


@https_fn.on_call(timeout_sec=180, secrets=[ana.ANA_SENHA])
def telemetry_stations(req: https_fn.CallableRequest) -> dict:
    _require_auth(req)
    coords = (req.data or {}).get("coords")
    if not isinstance(coords, list) or len(coords) < 2:
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.INVALID_ARGUMENT,
            message="Expected {coords: [[lon, lat], ...]}",
        )
    try:
        points = [(float(c[0]), float(c[1])) for c in coords]
    except (TypeError, ValueError, IndexError):
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.INVALID_ARGUMENT,
            message="Each coordinate must be [lon, lat].",
        )
    try:
        return {"stations": ana.stations_for_route(points)}
    except Exception as e:
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.INTERNAL,
            message=f"Falha ao consultar a ANA: {e}",
        )


@https_fn.on_call(timeout_sec=180, secrets=[ana.ANA_SENHA])
def telemetry_series(req: https_fn.CallableRequest) -> dict:
    _require_auth(req)
    data = req.data or {}
    codes = data.get("codes")
    rng = data.get("range", "DIAS_7")
    if (not isinstance(codes, list) or not codes or len(codes) > 10
            or not all(isinstance(c, str) and c.isdigit() for c in codes)):
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.INVALID_ARGUMENT,
            message="Expected {codes: ['<codigo>', ...]} (até 10).",
        )
    try:
        return {"series": ana.adopted_series(codes, rng)}
    except ValueError as e:
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.INVALID_ARGUMENT,
            message=str(e),
        )
    except Exception as e:
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.INTERNAL,
            message=f"Falha ao consultar a ANA: {e}",
        )


@https_fn.on_call(timeout_sec=300, secrets=[ana.ANA_SENHA])
def telemetry_stats(req: https_fn.CallableRequest) -> dict:
    _require_auth(req)
    code = (req.data or {}).get("code")
    if not isinstance(code, str) or not code.isdigit():
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.INVALID_ARGUMENT,
            message="Expected {code: '<codigo>'}.",
        )
    try:
        return {"stats": ana.station_stats(code)}
    except Exception as e:
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.INTERNAL,
            message=f"Falha ao consultar a ANA: {e}",
        )


@https_fn.on_call(timeout_sec=60, secrets=[ana.ANA_SENHA])
def telemetry_at(req: https_fn.CallableRequest) -> dict:
    _require_auth(req)
    data = req.data or {}
    code = data.get("code")
    day = data.get("date")
    if not isinstance(code, str) or not code.isdigit() or not isinstance(day, str):
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.INVALID_ARGUMENT,
            message="Expected {code: '<codigo>', date: 'yyyy-MM-dd'}.",
        )
    try:
        return ana.values_at(code, day)
    except Exception as e:
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.INTERNAL,
            message=f"Falha ao consultar a ANA: {e}",
        )


@https_fn.on_call(timeout_sec=60)
def gmaps_usage(req: https_fn.CallableRequest) -> dict:
    _require_auth(req)
    try:
        return gusage.monthly_usage()
    except Exception as e:
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.INTERNAL,
            message=f"Falha ao consultar o Cloud Monitoring: {e}",
        )
