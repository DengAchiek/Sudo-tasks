import { useEffect, useMemo, useRef, useState } from "react";
import { CircleMarker, GeoJSON, MapContainer, Polyline, Popup, TileLayer, Tooltip, ZoomControl } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import { useMap, useMapEvents } from "react-leaflet";
import { DomUtil, latLngBounds, type CircleMarker as LeafletCircleMarker, type Layer } from "leaflet";
import type { DemandZone, EmergencyFacility, Hotspot } from "../types/analytics";

type Props = { points: Hotspot[]; onSelect?: (point: Hotspot) => void; selectedId?: string; showSelectedCrashPopup?: boolean; facilities?: EmergencyFacility[]; demandZones?: DemandZone[]; compact?: boolean; preview?: boolean; scaleMarkers?: boolean; reversePointOrder?: boolean; sourceLabel?: string; onMapChoose?: (latitude: number, longitude: number) => void; chosenCoordinate?: [number, number] | null; focusCoordinate?: [number, number] | null; focusZoom?: number; routeOriginCoordinate?: [number, number]; center?: [number, number]; zoom?: number; focusChosenCoordinate?: boolean; routeCoordinates?: [number, number][] };
type RouteLayer = { id: string; coordinates: [number, number][]; color: string };
type RoadPosition = [number, number, ...number[]];
type RoadLine = RoadPosition[];
type RoadFeature = { type: "Feature"; id?: string | number; geometry: { type: string; coordinates: unknown } | null; properties: Record<string, unknown> | null };
type RoadFeatureCollection = { type: "FeatureCollection"; features: RoadFeature[] };

const tileUrl = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";
const attribution = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const riskColors = { high: "#dc2626", moderate: "#f59e0b", lower: "#16a34a" };
const countBands = { high: "higher count", moderate: "mid-range count", lower: "lower count" };

function MapClickHandler({ onMapChoose }: { onMapChoose: (latitude: number, longitude: number) => void }) {
  useMapEvents({ click: (event) => onMapChoose(event.latlng.lat, event.latlng.lng) });
  return null;
}

function MapFocus({ coordinate, enabled, focusZoom }: { coordinate: [number, number] | null; enabled: boolean; focusZoom: number }) {
  const map = useMap();
  useEffect(() => {
    if (coordinate && enabled) map.flyTo(coordinate, Math.max(map.getZoom(), focusZoom), { duration: 0.35 });
  }, [coordinate?.[0], coordinate?.[1], enabled, focusZoom, map]);
  return null;
}

function RouteFocus({ coordinates }: { coordinates: [number, number][] }) {
  const map = useMap();
  useEffect(() => {
    if (coordinates.length > 1) map.fitBounds(latLngBounds(coordinates), { padding: [48, 48], maxZoom: 14, animate: true });
  }, [coordinates, map]);
  return null;
}

function RouteLines({ route }: { route: RouteLayer }) {
  return <>
    <Polyline positions={route.coordinates} pathOptions={{ color: "#f8fafc", weight: 10, opacity: .95, lineCap: "round", lineJoin: "round" }} />
    <Polyline positions={route.coordinates} pathOptions={{ color: route.color, weight: 5, opacity: 1, lineCap: "round", lineJoin: "round" }} />
  </>;
}

function CrashDensityLayer({ points }: { points: Hotspot[] }) {
  const map = useMap();
  useEffect(() => {
    const pane = map.getPane("crash-density") ?? map.createPane("crash-density");
    pane.style.zIndex = "350";
    pane.style.pointerEvents = "none";
    const canvas = document.createElement("canvas");
    canvas.className = "leaflet-zoom-animated crash-density-canvas";
    pane.appendChild(canvas);
    const context = canvas.getContext("2d");
    if (!context) {
      canvas.remove();
      return;
    }
    const maxIncidents = Math.max(1, ...points.map((point) => point.incidents));
    let frame = 0;
    const draw = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const size = map.getSize();
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        const topLeft = map.containerPointToLayerPoint([0, 0]);
        canvas.style.width = `${size.x}px`;
        canvas.style.height = `${size.y}px`;
        canvas.width = Math.max(1, Math.round(size.x * ratio));
        canvas.height = Math.max(1, Math.round(size.y * ratio));
        DomUtil.setPosition(canvas, topLeft);
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        context.clearRect(0, 0, size.x, size.y);
        context.globalCompositeOperation = "source-over";
        for (const point of points) {
          const layerPoint = map.latLngToLayerPoint([point.latitude, point.longitude]);
          const x = layerPoint.x - topLeft.x;
          const y = layerPoint.y - topLeft.y;
          const intensity = Math.min(1, Math.sqrt(point.incidents / maxIncidents));
          const radius = 13 + intensity * 23;
          const gradient = context.createRadialGradient(x, y, 1, x, y, radius);
          gradient.addColorStop(0, `rgba(218, 38, 38, ${0.56 * intensity})`);
          gradient.addColorStop(0.3, `rgba(242, 132, 33, ${0.42 * intensity})`);
          gradient.addColorStop(0.62, `rgba(247, 204, 57, ${0.25 * intensity})`);
          gradient.addColorStop(1, "rgba(247, 204, 57, 0)");
          context.fillStyle = gradient;
          context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
        }
      });
    };
    map.on("moveend zoomend resize", draw);
    draw();
    return () => {
      window.cancelAnimationFrame(frame);
      map.off("moveend zoomend resize", draw);
      canvas.remove();
    };
  }, [map, points]);
  return null;
}

function getRoadLines(feature: RoadFeature): RoadLine[] {
  const geometry = feature.geometry;
  if (!geometry) return [];
  if (geometry.type === "LineString" && Array.isArray(geometry.coordinates)) return [geometry.coordinates as RoadLine];
  if (geometry.type === "MultiLineString" && Array.isArray(geometry.coordinates)) return geometry.coordinates as RoadLine[];
  return [];
}

function distanceToRoadMeters(point: Hotspot, lines: RoadLine[]) {
  const longitudeScale = Math.cos(point.latitude * Math.PI / 180) * 111_320;
  let nearest = Number.POSITIVE_INFINITY;
  for (const line of lines) {
    for (let index = 1; index < line.length; index += 1) {
      const [lon1, lat1] = line[index - 1];
      const [lon2, lat2] = line[index];
      const ax = (lon1 - point.longitude) * longitudeScale;
      const ay = (lat1 - point.latitude) * 111_320;
      const bx = (lon2 - point.longitude) * longitudeScale;
      const by = (lat2 - point.latitude) * 111_320;
      const dx = bx - ax;
      const dy = by - ay;
      const lengthSquared = dx * dx + dy * dy;
      const t = lengthSquared ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSquared)) : 0;
      nearest = Math.min(nearest, Math.hypot(ax + t * dx, ay + t * dy));
    }
  }
  return nearest;
}

function CrashRoadSegments({ points, selectedId, onSelect, scaleMarkers }: { points: Hotspot[]; selectedId?: string; onSelect?: (point: Hotspot) => void; scaleMarkers: boolean }) {
  const map = useMap();
  const [roads, setRoads] = useState<RoadFeatureCollection | null>(null);
  const [zoom, setZoom] = useState(map.getZoom());
  const [state, setState] = useState<"loading" | "ready" | "zoom" | "error">("zoom");

  useEffect(() => {
    const source = '<a href="https://discover.data.vic.gov.au/dataset/vicmap-transport-road-line">Vicmap Transport roads</a> · State of Victoria, CC BY 4.0';
    map.attributionControl.addAttribution(source);
    return () => { map.attributionControl.removeAttribution(source); };
  }, [map]);

  useEffect(() => {
    let controller: AbortController | undefined;
    let timer: number | undefined;
    let request = 0;
    const load = () => {
      window.clearTimeout(timer);
      setZoom(map.getZoom());
      if (map.getZoom() < 9) {
        controller?.abort();
        setRoads(null);
        setState("zoom");
        return;
      }
      timer = window.setTimeout(async () => {
        controller?.abort();
        controller = new AbortController();
        const currentRequest = ++request;
        const bounds = map.getBounds();
        const url = new URL("https://opendata.maps.vic.gov.au/geoserver/ows");
        url.searchParams.set("service", "WFS");
        url.searchParams.set("version", "1.0.0");
        url.searchParams.set("request", "GetFeature");
        url.searchParams.set("typeName", "open-data-platform:tr_road");
        url.searchParams.set("outputFormat", "application/json");
        url.searchParams.set("srsName", "EPSG:4326");
        url.searchParams.set("maxFeatures", "5000");
        url.searchParams.set("bbox", `${bounds.getWest()},${bounds.getSouth()},${bounds.getEast()},${bounds.getNorth()}`);
        setState("loading");
        try {
          const response = await fetch(url, { signal: controller.signal, headers: { Accept: "application/json" } });
          if (!response.ok) throw new Error(`Road map returned ${response.status}`);
          const payload = await response.json() as RoadFeatureCollection;
          if (currentRequest !== request) return;
          if (payload.type !== "FeatureCollection" || !Array.isArray(payload.features)) throw new Error("Road map data was not GeoJSON");
          const visiblePoints = points.filter((point) => bounds.contains([point.latitude, point.longitude]));
          const matched = new Map<string, { feature: RoadFeature; point: Hotspot; distance: number }>();
          for (const point of visiblePoints) {
            const nearest = payload.features
              .map((feature, index) => ({ feature, index, distance: distanceToRoadMeters(point, getRoadLines(feature)) }))
              .filter((item) => Number.isFinite(item.distance))
              .sort((a, b) => a.distance - b.distance)
              .slice(0, 3);
            for (const item of nearest) {
              if (item.distance > 350) continue;
              const key = String(item.feature.id ?? item.feature.properties?.OBJECTID ?? item.feature.properties?.id ?? `road-${item.index}`);
              const previous = matched.get(key);
              if (!previous || item.distance < previous.distance || point.incidents > previous.point.incidents) {
                matched.set(key, { feature: item.feature, point, distance: item.distance });
              }
            }
          }
          const features = [...matched.entries()].map(([key, item]) => ({
            ...item.feature,
            id: key,
            properties: { ...(item.feature.properties ?? {}), __crashId: item.point.id, __crashName: item.point.name, __incidents: item.point.incidents, __level: item.point.level, __distance: Math.round(item.distance) },
          }));
          setRoads({ type: "FeatureCollection", features });
          setState("ready");
        } catch (error) {
          if (controller?.signal.aborted || (error instanceof Error && error.name === "AbortError")) return;
          if (currentRequest === request) {
            setRoads(null);
            setState("error");
          }
        }
      }, 280);
    };
    map.on("moveend zoomend", load);
    load();
    return () => {
      window.clearTimeout(timer);
      controller?.abort();
      map.off("moveend zoomend", load);
    };
  }, [map, points]);

  const pointById = useMemo(() => new Map(points.map((point) => [point.id, point])), [points]);
  const featurePoint = (feature?: RoadFeature) => {
    const id = feature?.properties?.__crashId;
    return typeof id === "string" ? pointById.get(id) : undefined;
  };
  const visibleRoads = roads ?? { type: "FeatureCollection" as const, features: [] };
  return <>
    {visibleRoads.features.length > 0 && <GeoJSON data={visibleRoads} style={(feature) => {
      const incidents = Number(feature?.properties?.__incidents ?? 0);
      const selected = feature?.properties?.__crashId === selectedId;
      return { color: selected ? "#a20f17" : "#df272c", weight: scaleMarkers ? Math.min(8, 3 + Math.sqrt(incidents) / 10) : selected ? 6 : 4.5, opacity: selected ? 1 : .86, lineCap: "round", lineJoin: "round", className: "crash-road-segment" };
    }} onEachFeature={(feature, layer: Layer) => {
      const roadFeature = feature as RoadFeature;
      const point = featurePoint(roadFeature);
      if (!point) return;
      layer.bindTooltip(`${point.name} · ${point.incidents.toLocaleString()} records · nearby road segment`);
      layer.on("click", () => onSelect?.(point));
    }} />}
    <div className="crash-road-status" role="status">{state === "zoom" || zoom < 9 ? "Zoom in to view crash road segments" : state === "loading" ? "Loading road segments…" : state === "error" ? "Victoria road map unavailable" : visibleRoads.features.length ? `${visibleRoads.features.length} nearby road segments · historical hotspots` : "No hotspot roads in this view"}</div>
  </>;
}

function ClusterMarker({ point, selected, radius, scaleMarkers, densityLayer, showSelectedCrashPopup, onSelect }: { point: Hotspot; selected: boolean; radius: number; scaleMarkers: boolean; densityLayer: boolean; showSelectedCrashPopup: boolean; onSelect?: (point: Hotspot) => void }) {
  const markerRef = useRef<LeafletCircleMarker | null>(null);
  const color = riskColors[point.level];

  useEffect(() => {
    const element = markerRef.current?.getElement();
    if (!element || !onSelect) return;

    element.setAttribute("role", "button");
    element.setAttribute("tabindex", "0");
    element.setAttribute("aria-pressed", String(selected));
    element.setAttribute("aria-label", `${point.name}, ${point.incidents.toLocaleString()} records, ${countBands[point.level]} report count${selected ? ", selected" : ""}. Press Enter or Space to select.`);
    const handleKeyDown: EventListener = (event) => {
      const keyboardEvent = event as KeyboardEvent;
      if (keyboardEvent.key !== "Enter" && keyboardEvent.key !== " ") return;
      keyboardEvent.preventDefault();
      onSelect(point);
    };
    element.addEventListener("keydown", handleKeyDown);
    return () => element.removeEventListener("keydown", handleKeyDown);
  }, [onSelect, point, selected]);

  return <CircleMarker ref={markerRef} center={[point.latitude, point.longitude]} radius={radius} pathOptions={densityLayer && !selected ? { color: "transparent", fillColor: color, opacity: 0, fillOpacity: 0.01, weight: 1 } : { color, fillColor: color, fillOpacity: scaleMarkers ? .16 : .2, weight: scaleMarkers ? 1 : selected ? 3 : 2 }} eventHandlers={{ click: () => onSelect?.(point) }}>
    <Tooltip direction="top" offset={[0, -7]}><strong>{point.name}</strong><br />{point.incidents.toLocaleString()} observations · {countBands[point.level]}</Tooltip>
    {showSelectedCrashPopup && <Popup className="dispatch-crash-point-popup" autoPan={false} closeButton>
      <div className="dispatch-crash-popup-content">
        <span className="dispatch-crash-popup-eyebrow">SELECTED HISTORICAL REPORT GROUP</span>
        <strong className="dispatch-crash-popup-title">{point.name}</strong>
        <div className="dispatch-crash-popup-metrics"><div><span>Coded observations</span><strong>{point.incidents.toLocaleString()}</strong></div><div><span>Fatality-term rows</span><strong>{(point.fatalityMentions ?? 0).toLocaleString()}</strong></div></div>
        <dl><div><dt>Most common report tag</dt><dd>{point.mainCrashType || "Not available"}</dd></div><div><dt>Count band</dt><dd>{countBands[point.level]} · by observation count</dd></div><div><dt>Latest record</dt><dd>{point.latestCrashDate ? `${point.latestCrashDate}${point.latestCrashTime ? ` · ${point.latestCrashTime.slice(0, 5)}` : ""}` : "Not available"}</dd></div><div><dt>Coordinates</dt><dd>{point.latitude.toFixed(5)}, {point.longitude.toFixed(5)}</dd></div></dl>
        <small>Grouped Ma3Route observations · not a live incident</small>
      </div>
    </Popup>}
  </CircleMarker>;
}

export function VictoriaMap({ points, onSelect, selectedId, showSelectedCrashPopup = false, facilities = [], demandZones = [], compact = false, preview = false, scaleMarkers = false, reversePointOrder = true, densityLayer = false, crashRoadLayer = false, routeLayers = [], sourceLabel = "Map data", onMapChoose, chosenCoordinate, focusCoordinate, focusZoom = 13, routeOriginCoordinate, center = [-1.286, 36.817], zoom = 8.1, focusChosenCoordinate = true, routeCoordinates }: Props & { densityLayer?: boolean; crashRoadLayer?: boolean; routeLayers?: RouteLayer[] }) {
  const mapPoints = reversePointOrder ? [...points].reverse() : points;
  return <div className={`victoria-map ${compact ? "map-compact" : ""} ${preview ? "map-preview" : ""}`}>
    <MapContainer center={center} zoom={zoom} minZoom={3} maxZoom={18} scrollWheelZoom={!preview} zoomControl={false} dragging={!preview} doubleClickZoom={!preview} attributionControl>
      <TileLayer url={tileUrl} attribution={attribution} maxZoom={19} />
      {!preview && <ZoomControl position="topright" />}
      {densityLayer && <CrashDensityLayer points={mapPoints} />}
      {crashRoadLayer && <CrashRoadSegments points={mapPoints} selectedId={selectedId} onSelect={onSelect} scaleMarkers={scaleMarkers} />}
      {onMapChoose && <MapClickHandler onMapChoose={onMapChoose} />}
      {(focusCoordinate || chosenCoordinate) && <MapFocus coordinate={focusCoordinate ?? chosenCoordinate ?? null} enabled={focusChosenCoordinate} focusZoom={focusZoom} />}
      {routeLayers.length > 0 && <RouteFocus coordinates={routeLayers.flatMap((route) => route.coordinates)} />}
      {routeLayers.length === 0 && routeCoordinates && routeCoordinates.length > 1 && <RouteFocus coordinates={routeCoordinates} />}
      {routeLayers.filter((route) => route.coordinates.length > 1).map((route) => <RouteLines key={route.id} route={route} />)}
      {routeCoordinates && routeCoordinates.length > 1 && <>
        <Polyline positions={routeCoordinates} pathOptions={{ color: "#f8fafc", weight: 10, opacity: .95, lineCap: "round", lineJoin: "round" }} />
        <Polyline positions={routeCoordinates} pathOptions={{ color: "#0878c9", weight: 5, opacity: 1, lineCap: "round", lineJoin: "round" }} />
      </>}
      {!crashRoadLayer && mapPoints.map((point) => {
        const selected = point.id === selectedId;
        const radius = scaleMarkers ? Math.min(36, 10 + Math.sqrt(point.incidents) * .7) : selected ? 10 : 7;
        return <ClusterMarker key={point.id} point={point} selected={selected} radius={densityLayer && !selected ? 12 : radius} scaleMarkers={scaleMarkers} densityLayer={densityLayer} showSelectedCrashPopup={showSelectedCrashPopup} onSelect={onSelect} />;
      })}
      {facilities.map((facility) => {
        const centerMarker = facility.type === "emergency-center";
        const color = centerMarker
          ? facility.availability === "unavailable" ? "#94a3b8" : "#0f9f87"
          : facility.type === "hospital" ? "#2563eb" : facility.recommended ? "#8b5cf6" : "#f59e0b";
        return <CircleMarker key={facility.id} center={[facility.latitude, facility.longitude]} radius={centerMarker ? 8 : 7} pathOptions={{ color: "#fff", fillColor: color, fillOpacity: 1, weight: 2 }}>
          <Tooltip>{centerMarker ? `${facility.name} · emergency center · ${facility.availability ?? "availability unknown"}` : facility.type === "hospital" ? `${facility.name} · hospital` : `${facility.name} · ${facility.recommended ? "recommended p=6 site" : "candidate site"} · ${facility.historicalCrashes?.toLocaleString() ?? "—"} historical crashes`}</Tooltip>
        </CircleMarker>;
      })}
      {demandZones.map((zone) => <CircleMarker key={zone.id} center={[zone.latitude, zone.longitude]} radius={4} pathOptions={{ color: "#fff", fillColor: "#e56a21", fillOpacity: .88, weight: 1 }}><Tooltip>{zone.name} · {zone.totalCrashes.toLocaleString()} crashes · {zone.urbanArea}</Tooltip></CircleMarker>)}
      {chosenCoordinate && <CircleMarker center={chosenCoordinate} radius={9} pathOptions={{ color: "#fff", fillColor: "#dc2626", fillOpacity: .95, weight: 2 }}><Tooltip>Selected incident location</Tooltip></CircleMarker>}
      {routeOriginCoordinate && <CircleMarker center={routeOriginCoordinate} radius={9} pathOptions={{ color: "#fff", fillColor: "#1769aa", fillOpacity: 1, weight: 3 }}><Tooltip>Route starts here</Tooltip></CircleMarker>}
    </MapContainer>
    <div className="map-attribution-label">{sourceLabel}</div>
  </div>;
}
