"""River Planner — Firebase Cloud Functions (Python).

Endpoints:
  sample_elevation    — callable; samples the ALOS AW3D30 DEM along a route.
  telemetry_stations  — callable; estações telemétricas da ANA próximas à rota.
  telemetry_series    — callable; série adotada (cota/vazão/chuva) das estações.
"""

import json
import re

from firebase_admin import auth as admin_auth
from firebase_admin import firestore, initialize_app
from firebase_functions import https_fn

import ana
import dem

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


def _require_approved(req: https_fn.CallableRequest) -> None:
    """Operações reservadas do planejador exigem conta Google com e-mail
    verificado (cadastro aberto — sem convite)."""
    _require_auth(req)
    if not req.auth.token.get("email_verified"):
        raise https_fn.HttpsError(
            code=https_fn.FunctionsErrorCode.PERMISSION_DENIED,
            message="Conta sem e-mail verificado.",
        )


@https_fn.on_call(timeout_sec=300, memory=512)
def sample_elevation(req: https_fn.CallableRequest) -> dict:
    _require_approved(req)

    provider = dem.ALOS_AW3D30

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
    _require_approved(req)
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
    _require_approved(req)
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
    _require_approved(req)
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
    _require_approved(req)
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


# ---------------------------------------------------------------------------
# expedition_get — leitura pública de UMA expedição pelo link /e/{id}.
# Endpoint HTTPS (não callable) para aceitar visitantes sem sessão Firebase.
# Devolve apenas os campos necessários à visualização e à cópia — nunca
# ownerId, e-mails ou metadados internos. Não há busca nem listagem pública.
# ---------------------------------------------------------------------------

_EXP_ID = re.compile(r"^[A-Za-z0-9]{15,30}$")

# Campos permitidos por tipo — tudo mais do documento é descartado.
def _clean_number(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def _clean_str(v, limit=2000):
    return v[:limit] if isinstance(v, str) else None


def _clean_waypoints(raw):
    if not isinstance(raw, list):
        return []
    out = []
    for w in raw[:500]:
        if not isinstance(w, dict):
            continue
        point = w.get("point")
        if (not isinstance(point, list) or len(point) != 2
                or not all(isinstance(n, (int, float)) for n in point)):
            continue
        item = {
            "id": _clean_str(w.get("id"), 64) or "",
            "point": [float(point[0]), float(point[1])],
            "note": _clean_str(w.get("note"), 300) or "",
        }
        for key in ("obs", "color", "ref"):
            val = _clean_str(w.get(key), 1000)
            if val is not None:
                item[key] = val
        if w.get("origin") == "bridge":
            item["origin"] = "bridge"
        out.append(item)
    return out


def _clean_json(raw, limit=2_500_000):
    """routeJson/profileJson: texto JSON do usuário, repassado como texto."""
    return raw if isinstance(raw, str) and len(raw) <= limit else None


def _clean_image_filters(raw):
    """Filtros do módulo de imagens: listas de ids e o raio em metros."""
    if not isinstance(raw, dict):
        return None

    def str_list(key, allowed=None):
        v = raw.get(key)
        if not isinstance(v, list):
            return []
        return [x[:64] for x in v[:600] if isinstance(x, str)
                and (allowed is None or x in allowed)]

    radius = raw.get("radius")
    return {
        "points": str_list("points"),
        "sources": str_list("sources", {"commons", "inat", "flickr", "user"}),
        "radius": radius if isinstance(radius, (int, float))
                  and 100 <= radius <= 20000 else None,
    }


@https_fn.on_request(timeout_sec=60)
def expedition_get(req: https_fn.Request) -> https_fn.Response:
    headers = {"Access-Control-Allow-Origin": "*",
               "Access-Control-Allow-Headers": "authorization,content-type",
               "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
               "Content-Type": "application/json; charset=utf-8",
               "Cache-Control": "no-store"}
    if req.method == "OPTIONS":
        return https_fn.Response("", status=204, headers=headers)

    def reply(status: int, body: dict) -> https_fn.Response:
        return https_fn.Response(json.dumps(body), status=status, headers=headers)

    exp_id = req.args.get("id")
    if exp_id is None and req.is_json:
        exp_id = (req.get_json(silent=True) or {}).get("id")
    if not isinstance(exp_id, str) or not _EXP_ID.match(exp_id):
        return reply(400, {"error": "invalid-id"})

    # Autenticação opcional: só serve para saber se quem abre é o dono.
    uid = None
    authz = req.headers.get("authorization", "")
    if authz.startswith("Bearer "):
        try:
            uid = admin_auth.verify_id_token(authz[7:])["uid"]
        except Exception:
            uid = None

    snap = firestore.client().collection("expeditions").document(exp_id).get()
    if not snap.exists:
        return reply(404, {"error": "not-found"})
    data = snap.to_dict() or {}
    mine = uid is not None and uid == data.get("ownerId")

    # Expedições antigas (sem linkAccess) só abrem para o próprio autor —
    # o link público é habilitado no primeiro salvamento/compartilhamento.
    if data.get("linkAccess") is not True and not mine:
        return reply(404, {"error": "not-found"})

    metrics = data.get("metrics")
    expedition = {
        "id": snap.id,
        "mine": mine,
        "name": _clean_str(data.get("name"), 300) or "",
        "routeSource": _clean_str(data.get("routeSource"), 40),
        "putIn": data.get("putIn") if isinstance(data.get("putIn"), list) else None,
        "takeOut": data.get("takeOut") if isinstance(data.get("takeOut"), list) else None,
        "waypoints": _clean_waypoints(data.get("waypoints")),
        "imageFilters": _clean_image_filters(data.get("imageFilters")),
        "metrics": metrics if isinstance(metrics, dict) else None,
        "routeJson": _clean_json(data.get("routeJson")),
        "profileJson": _clean_json(data.get("profileJson")),
        "updatedAt": (
            data["updatedAt"].timestamp() * 1000
            if data.get("updatedAt") is not None
            else None
        ),
    }
    if expedition["routeJson"] is None:
        return reply(404, {"error": "not-found"})
    return reply(200, {"expedition": expedition})
