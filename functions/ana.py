"""Cliente da API HidroWebService da ANA — estações telemétricas.

Auth: OAUth/v1 com Identificador/Senha → token JWT válido por 60 min (cacheado).
Inventário: HidroInventarioEstacoes/v1 exige um filtro — usamos Unidade Federativa,
escolhida pela interseção do bbox da rota com os bboxes aproximados das UFs.
Séries: HidroinfoanaSerieTelemetricaAdotada/v2 (até 10 estações por chamada,
intervalos DIAS_2…DIAS_30). "Data de Busca (yyyy-MM-dd)" é a âncora final da
janela — MESES_12 encadeia 13 janelas de 30 dias para cobrir um ano.
"""

import json
import math
import os
import time
import urllib.parse
import urllib.request

from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta

from firebase_functions import params

BASE = "https://www.ana.gov.br/hidrowebservice/EstacoesTelemetricas"

# Identificador (CPF/CNPJ) de acesso à API HidroWebService — só o usuário, não é
# segredo; pode ser sobrescrito via env var ANA_ID.
ANA_ID = os.environ.get("ANA_ID") or "04274410000181"
ANA_SENHA = params.SecretParam(
    "ANA_SENHA",
    description="Senha de acesso à API HidroWebService da ANA.",
)

# Bboxes aproximados (oeste, sul, leste, norte) só para escolher os inventários.
UF_BOUNDS = {
    "AC": (-74.0, -11.2, -66.6, -4.3), "AL": (-38.3, -10.5, -35.1, -8.8),
    "AM": (-73.9, -9.9, -56.0, 2.3), "AP": (-54.9, -2.4, -49.8, 5.3),
    "BA": (-46.7, -18.4, -37.3, -8.5), "CE": (-41.5, -10.4, -37.2, -2.7),
    "DF": (-48.4, -16.1, -47.2, -15.4), "ES": (-41.9, -21.4, -39.6, -17.8),
    "GO": (-53.3, -19.6, -46.3, -12.3), "MA": (-48.8, -10.4, -41.7, -1.0),
    "MG": (-51.1, -23.0, -39.8, -14.1), "MS": (-58.2, -24.1, -51.6, -17.1),
    "MT": (-61.7, -18.1, -50.1, -7.3), "PA": (-59.9, -13.4, -46.0, 2.7),
    "PB": (-38.8, -8.4, -34.7, -6.0), "PE": (-41.4, -9.5, -32.3, -7.8),
    "PI": (-46.0, -11.0, -40.3, -2.7), "PR": (-54.7, -26.8, -47.9, -22.4),
    "RJ": (-44.9, -23.4, -40.9, -20.7), "RN": (-38.7, -7.0, -34.9, -4.8),
    "RO": (-66.7, -13.7, -59.7, -7.9), "RR": (-64.9, -1.6, -58.8, 5.3),
    "RS": (-57.7, -33.8, -49.6, -27.0), "SC": (-53.9, -29.4, -48.3, -25.9),
    "SE": (-38.3, -11.6, -36.3, -9.5), "SP": (-53.2, -25.4, -44.1, -19.7),
    "TO": (-50.8, -13.5, -45.7, -5.1),
}

RANGES = {"DIAS_2", "DIAS_7", "DIAS_14", "DIAS_21", "DIAS_30"}
YEAR_RANGE = "MESES_12"
YEAR_WINDOWS = 13  # 13 × DIAS_30 ≈ 390 dias → últimos ~12 meses
MAX_STATION_DISTANCE_KM = 200.0
MAX_STATIONS = 15

_cached_token: str | None = None
_token_exp = 0.0
_inventory: dict[str, list[dict]] = {}


def _request(path: str, query: dict[str, str] | None = None,
             retry_auth: bool = True, attempts: int = 3) -> dict:
    url = f"{BASE}/{path}"
    if query:
        url += "?" + urllib.parse.urlencode(query)
    for i in range(attempts):
        req = urllib.request.Request(url, headers={"Authorization": f"Bearer {_token()}"})
        try:
            with urllib.request.urlopen(req, timeout=120) as res:
                return json.loads(res.read())
        except urllib.error.HTTPError as e:
            if e.code == 401 and retry_auth:
                _refresh_token()
                retry_auth = False
                continue
            if e.code in (502, 503, 504) and i < attempts - 1:
                time.sleep(2 * (i + 1))
                continue
            raise


def _refresh_token() -> str:
    global _cached_token, _token_exp
    req = urllib.request.Request(
        f"{BASE}/OAUth/v1",
        headers={"Identificador": ANA_ID, "Senha": ANA_SENHA.value},
    )
    with urllib.request.urlopen(req, timeout=30) as res:
        data = json.loads(res.read())
    _cached_token = data["items"]["tokenautenticacao"]
    _token_exp = time.time() + 50 * 60  # margem sobre os 60 min de validade
    return _cached_token


def _token() -> str:
    if not _cached_token or time.time() >= _token_exp:
        return _refresh_token()
    return _cached_token


def _haversine(a: tuple[float, float], b: tuple[float, float]) -> float:
    lon1, lat1, lon2, lat2 = map(math.radians, (*a, *b))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 6371.0 * 2 * math.asin(math.sqrt(h))


def _ufs_for_bbox(w: float, s: float, e: float, n: float) -> list[str]:
    return [uf for uf, (bw, bs, be, bn) in UF_BOUNDS.items()
            if bw <= e and be >= w and bs <= n and bn >= s]


def _inventory_uf(uf: str) -> list[dict]:
    if uf not in _inventory:
        data = _request("HidroInventarioEstacoes/v1", {"Unidade Federativa": uf})
        _inventory[uf] = data.get("items") or []
    return _inventory[uf]


def _num(v) -> float | None:
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def stations_for_route(coords: list[tuple[float, float]],
                       max_km: float = MAX_STATION_DISTANCE_KM,
                       limit: int = MAX_STATIONS) -> list[dict]:
    """Estações telemétricas ordenadas pela distância à rota."""
    if len(coords) < 2:
        return []
    # Amostra a rota para manter o cálculo barato mesmo com geometrias densas.
    step = max(1, len(coords) // 1500)
    pts = coords[::step]
    if pts[-1] != coords[-1]:
        pts.append(coords[-1])
    cum = [0.0]
    for i in range(1, len(pts)):
        cum.append(cum[-1] + _haversine(pts[i - 1], pts[i]))

    margin = max_km / 111.0 + 0.2
    west = min(p[0] for p in pts) - margin
    east = max(p[0] for p in pts) + margin
    south = min(p[1] for p in pts) - margin
    north = max(p[1] for p in pts) + margin

    out = []
    for uf in _ufs_for_bbox(west, south, east, north):
        for st in _inventory_uf(uf):
            if st.get("Tipo_Estacao_Telemetrica") != "1":
                continue
            lat, lon = _num(st.get("Latitude")), _num(st.get("Longitude"))
            if lat is None or lon is None:
                continue
            best, route_km = max_km, None
            for i, p in enumerate(pts):
                d = _haversine(p, (lon, lat))
                if d < best:
                    best, route_km = d, cum[i]
            if route_km is None:
                continue
            out.append({
                "code": st.get("codigoestacao"),
                "name": (st.get("Estacao_Nome") or "").strip(),
                "river": (st.get("Rio_Nome") or "").strip(),
                "kind": st.get("Tipo_Estacao") or "",
                "uf": st.get("UF_Estacao") or uf,
                "municipality": st.get("Municipio_Nome") or "",
                "point": [lon, lat],
                "distKm": round(best, 1),
                "routeKm": round(route_km, 1),
                "operating": st.get("Operando") == "1",
                "drainageKm2": _num(st.get("Area_Drenagem")),
            })
    out.sort(key=lambda s: s["distKm"])
    return out[:limit]


def _series_window(codes: list[str], rng: str, end: date | None = None) -> list[dict]:
    query = {
        "Codigos_Estacoes": ",".join(codes),
        "Tipo Filtro Data": "DATA_LEITURA",
        "Range Intervalo de busca": rng,
    }
    if end:
        query["Data de Busca (yyyy-MM-dd)"] = end.isoformat()
    return _request("HidroinfoanaSerieTelemetricaAdotada/v2", query).get("items") or []


def adopted_series(codes: list[str], rng: str) -> dict[str, list[dict]]:
    """Série telemétrica adotada (cota cm, vazão m³/s, chuva mm) por estação."""
    if not codes or len(codes) > 10:
        raise ValueError("Informe entre 1 e 10 estações.")
    if rng == YEAR_RANGE:
        ends = [date.today() - timedelta(days=30 * i) for i in range(YEAR_WINDOWS)]

        def fetch(end: date) -> list[dict]:
            # Janela que falha após os retries vira lacuna na série, não erro total.
            try:
                return _series_window(codes, "DIAS_30", end)
            except Exception:
                return []

        items: list[dict] = []
        with ThreadPoolExecutor(max_workers=4) as pool:
            for part in pool.map(fetch, ends):
                items.extend(part)
        cutoff = (date.today() - timedelta(days=365)).isoformat()
        items = [i for i in items if (i.get("Data_Hora_Medicao") or "") >= cutoff]
    elif rng in RANGES:
        items = _series_window(codes, rng)
    else:
        raise ValueError(f"Range inválido: {rng}")

    by_t: dict[str, dict[str, dict]] = {c: {} for c in codes}
    for item in items:
        code = str(item.get("codigoestacao") or "")
        t = (item.get("Data_Hora_Medicao") or "").strip()
        if code not in by_t or not t:
            continue
        by_t[code][t[:16]] = {
            "t": t[:16],
            "cota": _num(item.get("Cota_Adotada")),
            "vazao": _num(item.get("Vazao_Adotada")),
            "chuva": _num(item.get("Chuva_Adotada")),
        }
    return {c: sorted(d.values(), key=lambda p: p["t"]) for c, d in by_t.items()}
