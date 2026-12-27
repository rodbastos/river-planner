"""River Planner — Firebase Cloud Functions (Python).

Endpoints:
  sample_elevation  — callable; samples Copernicus DEM GLO-30 along a route.
"""

from firebase_admin import initialize_app
from firebase_functions import https_fn

import dem

initialize_app()

MAX_POINTS = 20_000


@https_fn.on_call(timeout_sec=300, memory=512)
def sample_elevation(req: https_fn.CallableRequest) -> dict:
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

    elevations = dem.sample_elevations(points)
    return {
        "elevations": elevations,
        "tiles": dem.tiles_for_points(points),
        "source": "Copernicus DEM GLO-30",
    }
