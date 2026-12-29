"""River Planner — Firebase Cloud Functions (Python).

Endpoints:
  sample_elevation    — callable; samples a DEM provider along a route
                        (Copernicus GLO-30 or ALOS AW3D30).
  telemetry_stations  — callable; estações telemétricas da ANA próximas à rota.
  telemetry_series    — callable; série adotada (cota/vazão/chuva) das estações.
"""

import re
import urllib.parse

import requests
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


# Resolve shortlinks do Google Maps (maps.app.goo.gl, goo.gl/maps, google.com/maps).
# O fetch do redirect não roda no browser por CORS — por isso fica na function.
# Não usa API key: só lê a URL final e extrai place_id (ChIJ), coordenada e nome.
_LINK_OK = re.compile(
    r"^https?://(maps\.app\.goo\.gl|goo\.gl/maps|maps\.google\.[\w.]+|"
    r"www\.google\.[\w.]+/maps)[^\s]*$", re.IGNORECASE)


@https_fn.on_call(timeout_sec=30)
def gmaps_resolve(req: https_fn.CallableRequest) -> dict:
    _require_auth(req)
    url = str((req.data or {}).get("url") or "").strip()
    if not _LINK_OK.match(url):
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.INVALID_ARGUMENT,
            message="Cole um link maps.app.goo.gl ou google.com/maps.",
        )
    try:
        res = requests.get(url, timeout=15, allow_redirects=True,
                           headers={"User-Agent": "Mozilla/5.0"})
        final = res.url
    except requests.RequestException as e:
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.INTERNAL,
            message=f"Falha ao resolver o link: {e}",
        )
    out: dict = {"url": final}
    m = (re.search(r"/@(-?\d+\.\d+),(-?\d+\.\d+)", final)
         or re.search(r"!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)", final))
    if m:
        out["lat"], out["lng"] = float(m.group(1)), float(m.group(2))
    m = (re.search(r"!1s(ChIJ[\w-]+)", final)
         or re.search(r"query_place_id=([\w-]+)", final))
    if m:
        out["placeId"] = m.group(1)
    m = re.search(r"/place/([^/@?#]+)", final)
    if m:
        out["name"] = urllib.parse.unquote_plus(m.group(1))
    if "lat" not in out and "placeId" not in out:
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.INTERNAL,
            message="O link não aponta para um lugar ou coordenada.",
        )
    return out
