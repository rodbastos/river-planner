"""Compile named OSM waterways into independently cacheable 1-degree tiles."""

import argparse
import gzip
import hashlib
import json
import tempfile
from collections import defaultdict
from pathlib import Path

import osmium

ROOT = Path(__file__).resolve().parents[2]
OUTPUT = ROOT / "web/public/osm/v1"
UNIT = 10_000_000


def extract(source, target):
    # Resolve locations only for waterway nodes, not every node in Brazil.
    ways = (osmium.FileProcessor(source, osmium.osm.WAY)
            .with_filter(osmium.filter.TagFilter(("waterway", "river"), ("waterway", "stream")))
            .with_filter(osmium.filter.KeyFilter("name")))
    with osmium.BackReferenceWriter(target, ref_src=source) as writer:
        for way in ways:
            if way.tags["name"].strip() and way.tags.get("area") != "yes":
                writer.add_way(way)


def compile_tiles(source, spool, output):
    processor = (osmium.FileProcessor(source).with_locations("sparse_mem_array")
                 .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY)))
    buffers = defaultdict(bytearray)

    def flush():
        for key, data in buffers.items():
            with (spool / key).open("ab") as stream:
                stream.write(data)
        buffers.clear()

    total = 0
    for way in processor:
        nodes = way.nodes
        if len(nodes) < 2 or any(not node.location.valid() for node in nodes):
            continue
        xy = [(node.location.x, node.location.y) for node in nodes]
        # Keep the entire ordered way, including endpoint IDs for joining
        # adjacent ways. Duplicate across tile boundaries; deduplicate by ID on read.
        row = [way.id, way.tags["name"], nodes[0].ref, nodes[-1].ref, xy]
        raw = json.dumps(row, ensure_ascii=False, separators=(",", ":")).encode() + b"\n"
        xs, ys = zip(*xy)
        for x in range(min(xs) // UNIT, max(xs) // UNIT + 1):
            for y in range(min(ys) // UNIT, max(ys) // UNIT + 1):
                buffers[f"{x}_{y}"].extend(raw)
        total += 1
        if total % 5000 == 0:
            flush()
    flush()
    if not total:
        raise ValueError("No named waterways found")
    output.mkdir(exist_ok=True, parents=True)
    tiles = {}
    for path in sorted(spool.iterdir()):
        data = gzip.compress(path.read_bytes(), compresslevel=5, mtime=0)
        digest = hashlib.sha256(data).hexdigest()[:16]
        (output / f"{digest}.bin").write_bytes(data)
        tiles[path.name] = digest
    manifest = {"ways": total, "tiles": tiles, "copyright": "OpenStreetMap contributors, ODbL 1.0"}
    temp = output / "index.tmp"
    temp.write_text(json.dumps(manifest, separators=(",", ":")), encoding="utf8")
    temp.replace(output / "index.json")
    print(f"{total} ways, {len(tiles)} tiles")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("pbf", type=Path)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(dir=args.pbf.parent) as tmp:
        filtered = Path(tmp) / "rivers.osm.pbf"
        spool = Path(tmp) / "tiles"
        spool.mkdir()
        print("Extracting named rivers and streams...", flush=True)
        extract(args.pbf, filtered)
        print("Building tiles...", flush=True)
        compile_tiles(filtered, spool, args.output)
