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
from datetime import date, datetime, timedelta

from firebase_admin import firestore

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
MAX_STATION_DISTANCE_KM = 200.0
INVENTORY_TTL_DAYS = 7
# Campos do inventário que persistimos (o payload bruto da ANA tem ~2 MB/UF).
INV_FIELDS = (
    "codigoestacao", "Estacao_Nome", "Rio_Nome", "Tipo_Estacao",
    "Tipo_Estacao_Telemetrica", "Operando", "Latitude", "Longitude",
    "Municipio_Nome", "UF_Estacao", "Area_Drenagem",
    "Data_Periodo_Desc_liquida_Inicio", "Data_Periodo_Escala_Inicio",
    "Data_Periodo_Pluviometro_Inicio",
)
# Séries convencionais diárias (endpoint, prefixo dos slots, campo do início no
# inventário). Registro por mês com slots _01.._31 — histórico de décadas.
CONV = {
    "vazao": ("HidroSerieVazao/v1", "Vazao", "Data_Periodo_Desc_liquida_Inicio"),
    "cota": ("HidroSerieCotas/v1", "Cota", "Data_Periodo_Escala_Inicio"),
    "chuva": ("HidroSerieChuva/v1", "Chuva", "Data_Periodo_Pluviometro_Inicio"),
}
MAX_STATIONS = 15

_cached_token: str | None = None
_token_exp = 0.0
_inventory: dict[str, list[dict]] = {}


def _db():
    """Cliente Firestore (Admin SDK) — exige initialize_app() já feito."""
    return firestore.client()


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
    """Inventário da UF: memória → Firestore (TTL 7d) → API ANA."""
    if uf in _inventory:
        return _inventory[uf]
    doc = _db().collection("ana_inventory").document(uf)
    try:
        data = doc.get().to_dict() or {}
        fetched = data.get("fetchedAt")
        if fetched and (datetime.now() - datetime.fromisoformat(fetched)).days \
                < INVENTORY_TTL_DAYS:
            _inventory[uf] = data.get("items") or []
            return _inventory[uf]
    except Exception:
        pass  # sem Firestore: segue direto para a API
    items = _request("HidroInventarioEstacoes/v1", {"Unidade Federativa": uf}).get("items") or []
    # Só telemétricas (as únicas que usamos) — sem isso UFs grandes passam de 1 MB.
    slim = [{k: i.get(k) for k in INV_FIELDS if i.get(k) is not None}
            for i in items if i.get("Tipo_Estacao_Telemetrica") == "1"]
    _inventory[uf] = slim
    try:
        doc.set({"fetchedAt": datetime.now().isoformat(timespec="seconds"),
                 "items": slim})
    except Exception:
        pass
    return slim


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

    ufs = _ufs_for_bbox(west, south, east, north)

    def inv(uf: str) -> list[dict]:
        try:
            return _inventory_uf(uf)
        except Exception:
            return []  # UF fora do ar não derruba a busca

    # UFs em paralelo — inventário frio custa ~17 s cada em sequência.
    with ThreadPoolExecutor(max_workers=5) as pool:
        inventories = dict(zip(ufs, pool.map(inv, ufs)))
    if ufs and not any(inventories.values()):
        raise RuntimeError("Inventário da ANA indisponível.")

    out = []
    for uf in ufs:
        for st in inventories.get(uf) or []:
            if st.get("Tipo_Estacao_Telemetrica") != "1":
                continue
            lat, lon = _num(st.get("Latitude")), _num(st.get("Longitude"))
            if lat is None or lon is None:
                continue
            # Pre-filtro barato: fora da bbox da rota nem calcula haversine
            # (era O(estações × pontos da rota) ≈ 9M chamadas — vários segundos).
            if lon < west or lon > east or lat < south or lat > north:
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


def _series_window(codes: list[str], rng: str, end: date) -> list[dict]:
    return _request("HidroinfoanaSerieTelemetricaAdotada/v2", {
        "Codigos_Estacoes": ",".join(codes),
        "Tipo Filtro Data": "DATA_LEITURA",
        "Data de Busca (yyyy-MM-dd)": end.isoformat(),
        "Range Intervalo de busca": rng,
    }).get("items") or []


def _point(item: dict) -> dict | None:
    t = (item.get("Data_Hora_Medicao") or "").strip()
    if not t:
        return None
    return {
        "t": t[:16],
        "cota": _num(item.get("Cota_Adotada")),
        "vazao": _num(item.get("Vazao_Adotada")),
        "chuva": _num(item.get("Chuva_Adotada")),
    }


def _anchors(a: date, b: date) -> list[date]:
    """Âncoras (datas finais) de janelas de 30 dias cobrindo [a, b]."""
    out = [b]
    while out[-1] - timedelta(days=30) >= a:
        out.append(out[-1] - timedelta(days=30))
    return out


def _cache_read(code: str) -> dict[str, dict]:
    """t -> ponto, lido dos docs mensais da estação no Firestore."""
    out: dict[str, dict] = {}
    col = _db().collection("telemetry_cache").document(code).collection("months")
    for doc in col.stream():
        for p in doc.to_dict().get("points") or []:
            out[p["t"]] = p
    return out


def _cache_write(code: str, merged: dict[str, dict], months: set[str]) -> None:
    """Regrava os docs mensais alterados e o lastFetch da estação."""
    db = _db()
    root = db.collection("telemetry_cache").document(code)
    batch = db.batch()
    for month in months:
        pts = sorted((p for p in merged.values() if p["t"].startswith(month)),
                     key=lambda p: p["t"])
        batch.set(root.collection("months").document(month), {"points": pts})
    batch.set(root, {"lastFetch": datetime.now().isoformat(timespec="seconds")},
              merge=True)
    batch.commit()


def _station_series(code: str, days: int) -> list[dict]:
    """Série de uma estação servida do cache do Firestore + delta da API.

    Só busca na ANA o que falta: meses anteriores ao cache (se o período pedido
    começa antes) e o delta desde a última medição. Se o cache foi atualizado
    há menos de 15 min (o intervalo de medição), a API nem é chamada.
    """
    today = date.today()
    start = today - timedelta(days=days)

    meta = (_db().collection("telemetry_cache").document(code)
            .get().to_dict() or {})
    last_fetch = meta.get("lastFetch")
    fresh = bool(last_fetch) and (datetime.now() - datetime.fromisoformat(
        last_fetch)).total_seconds() < 15 * 60

    cached = _cache_read(code)
    ts = sorted(cached)

    anchors: set[date] = set()
    if not ts:
        anchors.update(_anchors(start, today))
    else:
        if ts[0][:10] > start.isoformat():
            anchors.update(_anchors(start, date.fromisoformat(ts[0][:10])))
        if not fresh:
            anchors.update(_anchors(date.fromisoformat(ts[-1][:10]), today))

    merged = dict(cached)
    if anchors:
        def fetch(end: date) -> list[dict]:
            try:
                return _series_window([code], "DIAS_30", end)
            except Exception:
                # Janela que falha vira lacuna na série, não erro total.
                return []

        touched: set[str] = set()
        with ThreadPoolExecutor(max_workers=4) as pool:
            for items in pool.map(fetch, sorted(anchors, reverse=True)):
                for item in items:
                    p = _point(item)
                    if p and p["t"] >= start.isoformat():
                        merged[p["t"]] = p
                        touched.add(p["t"][:7])
        if not merged:
            raise ValueError("A estação não retornou dados no período.")
        if touched:
            try:
                _cache_write(code, merged, touched)
            except Exception:
                pass  # cache indisponível não deve derrubar a resposta

    return [merged[t] for t in sorted(merged) if t >= start.isoformat()]


def adopted_series(codes: list[str], rng: str) -> dict[str, list[dict]]:
    """Série telemétrica adotada (cota cm, vazão m³/s, chuva mm) por estação."""
    if not codes or len(codes) > 10:
        raise ValueError("Informe entre 1 e 10 estações.")
    if rng == YEAR_RANGE:
        days = 365
    elif rng in RANGES:
        days = int(rng.split("_")[1])
    else:
        raise ValueError(f"Range inválido: {rng}")
    return {c: _station_series(c, days) for c in codes}


def values_at(code: str, day: str) -> dict:
    """Cota e vazão médias de um dia na série telemétrica adotada.

    Cacheada em telemetry_cache/{code}/days/{YYYY-MM-DD} — dado histórico
    não muda; resposta quente é uma leitura de doc. Se o dia não tem leitura,
    usa o dia anterior mais próximo dentro de uma janela de 7 dias."""
    try:
        target = date.fromisoformat(day)
    except ValueError:
        return {"date": day, "cota": None, "vazao": None}
    doc = None
    try:
        doc = _db().collection("telemetry_cache").document(code) \
            .collection("days").document(day)
        hit = doc.get().to_dict()
        if hit is not None:
            return hit
    except Exception:
        pass
    by_day: dict[str, list[dict]] = {}
    for r in _series_window([code], "DIAS_7", target):
        p = _point(r)
        if p:
            by_day.setdefault(p["t"][:10], []).append(p)
    sel = max((d for d in by_day if d <= day), default=None)
    out = {"date": sel, "cota": None, "vazao": None}
    if sel:
        cota = [p["cota"] for p in by_day[sel] if p["cota"] is not None]
        vazao = [p["vazao"] for p in by_day[sel] if p["vazao"] is not None]
        out["cota"] = round(sum(cota) / len(cota), 1) if cota else None
        out["vazao"] = round(sum(vazao) / len(vazao), 2) if vazao else None
    try:
        if doc is not None:
            doc.set(out)
    except Exception:
        pass
    return out


def _station_inv(code: str) -> dict:
    """Registro do inventário cacheado de uma estação (varre os docs por UF)."""
    try:
        for doc in _db().collection("ana_inventory").stream():
            for st in doc.to_dict().get("items") or []:
                if st.get("codigoestacao") == code:
                    return st
    except Exception:
        pass
    return {}


def _conv_history(code: str, path: str, prefix: str, first_year: int) -> dict:
    """{(ano, mês, dia): valor} da série convencional (janelas anuais)."""
    years = list(range(max(first_year, 1950), date.today().year + 1))

    def fetch(y: int) -> list[dict]:
        try:
            return _request(path, {
                "Código da Estação": code,
                "Tipo Filtro Data": "DATA_LEITURA",
                "Data Inicial (yyyy-MM-dd)": f"{y}-01-01",
                "Data Final (yyyy-MM-dd)": f"{y}-12-31",
            }).get("items") or []
        except Exception:
            return []

    out: dict[tuple[int, int, int], float] = {}
    with ThreadPoolExecutor(max_workers=8) as pool:
        for items in pool.map(fetch, years):
            for it in items:
                dh = it.get("Data_Hora_Dado") or ""
                if len(dh) < 7:
                    continue
                y, m = int(dh[:4]), int(dh[5:7])
                for dd in range(1, 32):
                    v = _num(it.get(f"{prefix}_{dd:02d}"))
                    if v is not None:
                        out[(y, m, dd)] = v
    return out


def _pct(vals: list[float], p: float) -> float | None:
    if not vals:
        return None
    s = sorted(vals)
    k = (len(s) - 1) * p
    f, c = math.floor(k), math.ceil(k)
    return round(s[f] + (s[c] - s[f]) * (k - f), 2)


DOY_WINDOW = 15  # ±15 dias em torno de cada dia do ano (~1 mês) suaviza a banda


def _climatology(hist: dict, monthly_total: bool) -> dict:
    """Mediana e P10/P90. Sem monthly_total: por dia do ano (365 buckets; cada
    dia agrega ±15 dias vizinhos de todos os anos — diário sem o ruído).
    Chuva: total mensal de cada ano (12 buckets) — a métrica certa para precip."""
    if monthly_total:
        # total mensal de cada ano → percentis entre anos, por mês do ano
        by_month: list[list[float]] = [[] for _ in range(12)]
        totals: dict[tuple[int, int], float] = {}
        for (y, m, _d), v in hist.items():
            totals[(y, m)] = totals.get((y, m), 0.0) + v
        for (y, m), s in totals.items():
            by_month[m - 1].append(s)
        return {
            "median": [_pct(v, 0.5) for v in by_month],
            "p10": [_pct(v, 0.1) for v in by_month],
            "p90": [_pct(v, 0.9) for v in by_month],
            "years": len({y for y, _, _ in hist}),
        }

    daily: dict[int, list[float]] = {}
    for (y, m, d), v in hist.items():
        try:
            doy = date(y, m, d).timetuple().tm_yday
        except ValueError:
            continue
        if doy > 59:  # 29/2 soma no bucket de 28/2 → 365 dias climatológicos
            doy -= 1
        daily.setdefault(doy, []).append(v)
    out = {"median": [], "p10": [], "p90": []}
    for d in range(1, 366):
        vals = [v for w in range(d - DOY_WINDOW, d + DOY_WINDOW + 1)
                for v in daily.get(((w - 1) % 365) + 1, [])]
        out["median"].append(_pct(vals, 0.5))
        out["p10"].append(_pct(vals, 0.1))
        out["p90"].append(_pct(vals, 0.9))
    out["years"] = len({y for y, _, _ in hist})
    return out


def station_stats(code: str) -> dict:
    """Climatologia (mediana/P10/P90 mensal) da estação, cacheada 1 ano.

    Usa as séries convencionais diárias (HidroSerieVazao/Cotas/Chuva), que
    trazem décadas de histórico em registros mensais compactos — um único
    fetch pesado por estação, gravado em telemetry_cache/{code}.stats.
    """
    root = _db().collection("telemetry_cache").document(code)
    stats = (root.get().to_dict() or {}).get("stats") or {}
    computed = stats.get("computedAt")
    if (stats.get("version") == 2 and computed
            and (datetime.now() - datetime.fromisoformat(computed)).days < 365):
        return stats

    inv = _station_inv(code)
    kinds = ["chuva"] if inv.get("Tipo_Estacao") == "Pluviometrica" else ["vazao", "cota"]
    out = {"version": 2,
           "computedAt": datetime.now().isoformat(timespec="seconds"), "vars": {}}
    for kind in kinds:
        path, prefix, period_field = CONV[kind]
        ini = (inv.get(period_field) or "1950")[:4]
        hist = _conv_history(code, path, prefix,
                             int(ini) if ini[:4].isdigit() else 1950)
        if hist:
            out["vars"][kind] = _climatology(hist, monthly_total=(kind == "chuva"))
    try:
        root.set({"stats": out}, merge=True)
    except Exception:
        pass
    return out
