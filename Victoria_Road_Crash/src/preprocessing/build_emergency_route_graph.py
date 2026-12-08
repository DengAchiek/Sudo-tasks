"""Build a compact browser asset from the supplied Melbourne GraphML network."""

from __future__ import annotations

import gzip
import json
import xml.etree.ElementTree as ET
from pathlib import Path


VICTORIA_ROOT = Path(__file__).resolve().parents[2]
REPOSITORY_ROOT = VICTORIA_ROOT.parent
SOURCE = VICTORIA_ROOT / "outputs/models/routable_risk_graph.graphml"
OUTPUT = REPOSITORY_ROOT / "Roadlens app" / "frontend/public/data/victoria-emergency-road-graph.json.gz"
NS = {"g": "http://graphml.graphdrawing.org/xmlns"}


def main() -> None:
    if not SOURCE.exists():
        raise FileNotFoundError(f"Routing graph not found: {SOURCE}")

    graphml = ET.parse(SOURCE).getroot()
    attribute_names = {
        element.get("id"): element.get("attr.name")
        for element in graphml.findall("g:key", NS)
    }
    graph = graphml.find("g:graph", NS)
    if graph is None:
        raise ValueError("GraphML does not contain a graph.")

    nodes = graph.findall("g:node", NS)
    node_index = {node.get("id"): index for index, node in enumerate(nodes)}
    coordinates: list[list[float]] = []
    for node in nodes:
        values = {
            attribute_names.get(item.get("key")): item.text
            for item in node.findall("g:data", NS)
        }
        latitude = float(values["y"])
        longitude = float(values["x"])
        coordinates.append([round(latitude, 6), round(longitude, 6)])

    edges: list[list[object]] = []
    maximum_effective_speed = 0.0
    for edge in graph.findall("g:edge", NS):
        values = {
            attribute_names.get(item.get("key")): item.text
            for item in edge.findall("g:data", NS)
        }
        length = float(values.get("length") or 0)
        travel_time = float(values.get("emg_travel_time") or 0)
        source = node_index.get(edge.get("source"))
        target = node_index.get(edge.get("target"))
        if source is None or target is None or length <= 0 or travel_time <= 0:
            continue
        maximum_effective_speed = max(maximum_effective_speed, length / travel_time)

        geometry = values.get("geometry", "")
        if geometry.startswith("LINESTRING (") and geometry.endswith(")"):
            geometry = geometry[len("LINESTRING ("):-1]
            geometry = ";".join(
                ",".join(str(round(float(value), 6)) for value in pair.strip().split())
                for pair in geometry.split(",")
            )
        else:
            geometry = ""
        edges.append([source, target, round(length, 2), round(travel_time, 3), geometry])

    payload = {
        "version": 1,
        "algorithmNote": "Directed OSMnx road graph; edge weights are saved emergency travel-time estimates.",
        "heuristicSpeedMps": round(maximum_effective_speed, 6),
        "nodes": coordinates,
        "edges": edges,
    }
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    encoded = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    with OUTPUT.open("wb") as raw:
        with gzip.GzipFile(fileobj=raw, mode="wb", compresslevel=9, mtime=0) as compressed:
            compressed.write(encoded)

    print(
        f"Wrote {len(coordinates):,} nodes and {len(edges):,} directed edges "
        f"to {OUTPUT.relative_to(ROOT)} ({OUTPUT.stat().st_size / (1024 * 1024):.2f} MiB gzipped)."
    )


if __name__ == "__main__":
    main()
