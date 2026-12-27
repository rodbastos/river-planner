import argparse
import json
import math
import xml.etree.ElementTree as ET
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from time import perf_counter

from pyproj import Geod, Transformer
from shapely import LineString, Point, from_wkb
from shapely.geometry import mapping
from shapely.ops import substring, transform

from database import ROOT, RTREE, TABLE, connect, wkb

GEOD = Geod(ellps="GRS80")
FIELDS = "cotrecho,nutrjus,noriocomp,nuareamont,geom"


class RouteError(ValueError):
    pass


@dataclass
class Reach:
    code: int
    next_code: int | None
    name: str | None
    area: float | None
    line: LineString

    @classmethod
    def decode(cls, row):
        geometry = from_wkb(wkb(row[-1]))
        if geometry.geom_type == "MultiLineString":
            if len(geometry.geoms) != 1:
                raise RouteError(f"Trecho multipartes: {row[0]}")
            geometry = geometry.geoms[0]
        return cls(*row[:-1], geometry)


@dataclass
class Snap:
    reach: Reach
    offset: float
    distance_m: float


def projection(lon, lat):
    return Transformer.from_crs(
        4674, f"+proj=aeqd +lat_0={lat} +lon_0={lon} +ellps=GRS80", always_xy=True
    ).transform


class Network:
    def __init__(self, db):
        self.db = db
        self.exceptions = None

    def get(self, code):
        row = self.db.execute(f"SELECT {FIELDS} FROM {TABLE} WHERE fid=?", (code,)).fetchone()
        if not row or row[0] != code:
            # Only pay for a sequential scan if the route needs an exceptional ID.
            if self.exceptions is None:
                self.exceptions = dict(self.db.execute(
                    f"SELECT cotrecho,fid FROM {TABLE} WHERE cotrecho != fid"
                ))
            if code not in self.exceptions:
                raise RouteError(f"Trecho ausente: {code}")
            row = self.db.execute(
                f"SELECT {FIELDS} FROM {TABLE} WHERE fid=?", (self.exceptions[code],)
            ).fetchone()
        return Reach.decode(row)

    def candidates(self, lon, lat, radius_m=300):
        project = projection(lon, lat)
        dy = radius_m / 110000
        dx = dy / math.cos(math.radians(lat))
        rows = self.db.execute(f"""
            SELECT {FIELDS} FROM {RTREE} JOIN {TABLE} ON fid=id
            WHERE minx<=? AND maxx>=? AND miny<=? AND maxy>=?
        """, (lon + dx, lon - dx, lat + dy, lat - dy))
        matches = []
        for row in rows:
            reach = Reach.decode(row)
            line = transform(project, reach.line)
            nearest = line.interpolate(line.project(Point(0, 0)))
            distance = nearest.distance(Point(0, 0))
            if distance <= radius_m:
                # Store the position in the original line's coordinate system.
                x, y = project(nearest.x, nearest.y, direction="INVERSE")
                matches.append(Snap(reach, reach.line.project(Point(x, y)), distance))
        if not matches:
            raise RouteError(f"Nenhum trecho a {radius_m} m de {lon}, {lat}")
        return sorted(matches, key=lambda s: (s.distance_m, s.reach.code))


def trace(network, start, finish):
    seen = set()
    reach = start.reach
    coords, rivers = [], []
    while True:
        if reach.code in seen:
            raise RouteError(f"Ciclo no trecho {reach.code}")
        seen.add(reach.code)
        last = reach.code == finish.reach.code
        a = start.offset if len(seen) == 1 else 0
        b = finish.offset if last else reach.line.length
        if b < a:
            raise RouteError("Desembarque a montante do embarque")
        part = substring(reach.line, a, b)
        if coords and coords[-1] != part.coords[0]:
            raise RouteError(f"Geometria desconectada no trecho {reach.code}")
        coords.extend(list(part.coords)[int(bool(coords)):])
        if part.length:
            if not rivers or rivers[-1]["name"] != reach.name:
                rivers.append({"name": reach.name, "km": 0.0})
            rivers[-1]["km"] += GEOD.geometry_length(part) / 1000
        if last:
            break
        if not reach.next_code:
            raise RouteError("Desembarque inacessivel a jusante; confira a ordem e os rios")
        reach = network.get(reach.next_code)
    if not rivers:
        raise RouteError("Embarque e desembarque coincidentes")
    line = LineString(coords)
    return line, {"reaches": len(seen), "km": GEOD.geometry_length(line) / 1000,
                  "rivers": rivers}


def read_kml(path):
    points, reference = {}, None
    for item in ET.parse(path).findall(".//{*}Placemark"):
        name = item.findtext("{*}name")
        if name not in ("Embarque", "Desembarque", "BHO6"):
            continue
        for kind in ("Point", "LineString"):
            text = item.findtext(f".//{{*}}{kind}/{{*}}coordinates")
            if text:
                pairs = [tuple(map(float, p.split(",")[:2])) for p in text.split()]
                if kind == "Point":
                    points[name] = pairs[0]
                elif name == "BHO6":
                    reference = LineString(pairs)
    return points["Embarque"], points["Desembarque"], reference


def describe(snap):
    return dict(cotrecho=snap.reach.code, name=snap.reach.name,
                distance_m=snap.distance_m, area_km2=snap.reach.area)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--kml", type=Path, default=ROOT / "Tracados-Alto-Parnaiba.kml")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    origin, destination, reference = read_kml(args.kml)
    with closing(connect()) as db:
        network = Network(db)
        t0 = perf_counter()
        starts = network.candidates(*origin)
        finishes = network.candidates(*destination)
        t1 = perf_counter()
        line, report = trace(network, starts[0], finishes[0])
        t2 = perf_counter()
    report.update(start_candidates=list(map(describe, starts)),
                  finish_candidates=list(map(describe, finishes)),
                  snap_ms=(t1-t0)*1000, trace_ms=(t2-t1)*1000)
    if reference is not None:
        project = projection(*origin)
        metric = transform(project, line)
        report["bho6_reference"] = {
            "km": GEOD.geometry_length(reference) / 1000,
            "hausdorff_m": metric.hausdorff_distance(transform(project, reference)),
        }
    print(json.dumps(report, indent=2))
    if args.output:
        feature = dict(type="Feature", geometry=mapping(line), properties=report)
        with args.output.open("x", encoding="utf-8") as out:
            json.dump(feature, out)


if __name__ == "__main__":
    main()
