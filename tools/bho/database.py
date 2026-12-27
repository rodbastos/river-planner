import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "data/geoft_bho_trecho_drenagem.gpkg"
TABLE = "geoft_bho_trecho_drenagem"
RTREE = f"rtree_{TABLE}_geom"


def connect():
    db = sqlite3.connect(SOURCE.as_uri() + "?mode=ro", uri=True)
    metadata = db.execute(
        "SELECT column_name, srs_id FROM gpkg_geometry_columns WHERE table_name=?",
        (TABLE,),
    ).fetchone()
    if metadata != ("geom", 4674):
        raise ValueError("Expected BHO6 geom in SIRGAS 2000 (EPSG:4674)")
    return db


def wkb(blob):
    # GeoPackageBinary: fixed header followed by an optional XY/Z/M envelope.
    envelope = (blob[3] >> 1) & 7
    return blob[8 + (0, 32, 48, 48, 64)[envelope]:]
