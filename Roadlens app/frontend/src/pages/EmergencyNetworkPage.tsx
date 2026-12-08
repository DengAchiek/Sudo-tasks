import { useEffect, useMemo, useState } from "react";
import { Link, useOutletContext, useSearchParams } from "react-router-dom";
import { Crosshair, Info, MapPin, RefreshCw, Route as RouteIcon, Siren, TriangleAlert } from "lucide-react";
import { isDemoMode, roadlensApi } from "../api/client";
import { VictoriaMap } from "../components/VictoriaMap";
import { Badge, Button, Card, PanelHeading } from "../components/ui";
import { useRoadlensData } from "../hooks/useRoadlensData";
import type { AnalyticsContext } from "../layouts/AnalyticsLayout";
import type { ApiMeta, EmergencyFacility, Hotspot } from "../types/analytics";

const STATION_QUERY_URL = "https://services.ga.gov.au/gis/rest/services/Emergency_Management_Facilities/MapServer/0/query";
const DEMO_ROUTER = "https://router.project-osrm.org";

interface StationFeature {
  id?: number | string;
  properties?: Record<string, unknown>;
  geometry?: { type?: string; coordinates?: unknown };
}
interface RouteCandidate {
  distance: number;
  duration: number;
  geometry: { coordinates: [number, number][] };
}
interface RouteResult {
  code?: string;
  routes?: RouteCandidate[];
}
interface StationCollection {
  type?: string;
  features?: StationFeature[];
}

async function loadAmbulanceStations(signal: AbortSignal): Promise<{ data: EmergencyFacility[]; meta: ApiMeta }> {
  const query = new URLSearchParams({
    where: "CLASS = 'AMBULANCE STATION'",
    outFields: "OBJECTID,FACILITY_NAME,FACILITY_STATE,FACILITY_OPERATIONALSTATUS,FACILITY_ADDRESS,FACILITY_ATTRIBUTE_DATE,FACILITY_REVISED",
    returnGeometry: "true",
    outSR: "4326",
    f: "geojson",
  });
  const response = await fetch(`${STATION_QUERY_URL}?${query}`, { signal, headers: { Accept: "application/geo+json, application/json" } });
  if (!response.ok) throw new Error("Victoria ambulance stations could not be loaded.");
  const collection = await response.json() as StationCollection;
  const stations = (collection.features ?? []).flatMap((feature, featureIndex) => {
    const properties = feature.properties ?? {};
    const geometry = feature.geometry;
    const raw = geometry?.coordinates;
    if (!Array.isArray(raw) || typeof raw[0] !== "number" || typeof raw[1] !== "number") return [];
    const [longitude, latitude] = raw as [number, number];
    const state = String(properties.facility_state ?? properties.FACILITY_STATE ?? "").trim();
    const inVictoriaBounds = latitude >= -39.3 && latitude <= -33.8 && longitude >= 140.8 && longitude <= 150.2;
    const stateMatchesVictoria = /^(vic|victoria)/iu.test(state);
    if (!stateMatchesVictoria && !(state.length === 0 && inVictoriaBounds)) return [];
    const name = String(properties.facility_name || properties.FACILITY_NAME || `Ambulance station ${featureIndex + 1}`);
    const address = String(properties.facility_address || properties.FACILITY_ADDRESS || "").trim();
    const id = String(feature.id ?? properties.OBJECTID ?? featureIndex);
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return [];
    return [{
      id,
      name: address ? `${name} · ${address}` : name,
      type: "emergency-center" as const,
      latitude,
      longitude,
      availability: "unknown" as const,
    }];
  });
  if (!stations.length) throw new Error("No ambulance stations were returned by the Victoria emergency-services map.");
  return { data: stations, meta: { mode: "live", updatedAt: new Date().toISOString() } };
}

function distanceKm(from: [number, number], to: [number, number]) {
  const rad = (degrees: number) => degrees * Math.PI / 180;
  const dLat = rad(to[0] - from[0]);
  const dLon = rad(to[1] - from[1]);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(from[0])) * Math.cos(rad(to[0])) * Math.sin(dLon / 2) ** 2;
  return 6371.0088 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDistance(meters: number) {
  return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`;
}

function formatDuration(seconds: number) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
}

export function EmergencyNetworkPage() {
  const { period } = useOutletContext<AnalyticsContext>();
  const [searchParams] = useSearchParams();
  const requestedCrashId = searchParams.get("crash") ?? "";
  const { data: stationData, loading: stationsLoading, error: stationsError, reload: reloadStations } = useRoadlensData(loadAmbulanceStations, []);
  const { data: crashData, error: crashesError, reload: reloadCrashes } = useRoadlensData(
    (signal) => roadlensApi.hotspots(period, undefined, signal),
    [period],
  );
  const stations = stationData ?? [];
  const crashes = crashData?.locations ?? [];
  const [selectedCrashId, setSelectedCrashId] = useState("");
  const [selectedStationId, setSelectedStationId] = useState("");
  const [pinnedDestination, setPinnedDestination] = useState<[number, number] | null>(null);
  const [ambulancePosition, setAmbulancePosition] = useState<[number, number] | null>(null);
  const [routeCoordinates, setRouteCoordinates] = useState<[number, number][] | null>(null);
  const [routeStats, setRouteStats] = useState<{ distance: number; duration: number; originName: string } | null>(null);
  const [routeError, setRouteError] = useState("");
  const [routeConsent, setRouteConsent] = useState(false);
  const [routeLoading, setRouteLoading] = useState(false);

  useEffect(() => {
    if (!crashes.length) {
      setSelectedCrashId("");
      return;
    }
    setSelectedCrashId((current) => crashes.some((point) => point.id === requestedCrashId) ? requestedCrashId : crashes.some((point) => point.id === current) ? current : crashes[0].id);
  }, [crashes, requestedCrashId]);

  const selectedCrash = crashes.find((point) => point.id === selectedCrashId) ?? crashes[0] ?? null;
  const destination: [number, number] | null = pinnedDestination ?? (selectedCrash ? [selectedCrash.latitude, selectedCrash.longitude] : null);
  const nearestStation = useMemo(() => {
    if (!destination) return stations[0] ?? null;
    return stations.reduce<EmergencyFacility | null>((nearest, station) => {
      if (!nearest) return station;
      return distanceKm(destination, [station.latitude, station.longitude]) < distanceKm(destination, [nearest.latitude, nearest.longitude]) ? station : nearest;
    }, null);
  }, [destination?.[0], destination?.[1], stations]);

  useEffect(() => {
    if (ambulancePosition) return;
    setSelectedStationId(nearestStation?.id ?? "");
  }, [ambulancePosition, nearestStation?.id]);

  const selectedStation = stations.find((station) => station.id === selectedStationId) ?? nearestStation;
  const origin: [number, number] | null = ambulancePosition ?? (selectedStation ? [selectedStation.latitude, selectedStation.longitude] : null);
  const routeBase = import.meta.env.VITE_OSRM_BASE_URL?.trim() || (isDemoMode ? DEMO_ROUTER : "");
  const reloadAll = () => { reloadStations(); reloadCrashes(); };

  const useAmbulanceLocation = () => {
    setRouteError("");
    if (!navigator.geolocation) {
      setRouteError("Location access is unavailable in this browser.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setAmbulancePosition([coords.latitude, coords.longitude]);
        setRouteCoordinates(null);
        setRouteStats(null);
      },
      () => setRouteError("Could not read ambulance location. Select a station instead."),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 15_000 },
    );
  };

  const buildRoute = async () => {
    if (!origin || !destination || !routeBase || !routeConsent) return;
    setRouteLoading(true);
    setRouteError("");
    setRouteCoordinates(null);
    setRouteStats(null);
    const [originLatitude, originLongitude] = origin;
    const [destinationLatitude, destinationLongitude] = destination;
    const url = new URL(`${routeBase.replace(/\/+$/u, "")}/route/v1/driving/${originLongitude},${originLatitude};${destinationLongitude},${destinationLatitude}`);
    url.search = new URLSearchParams({ alternatives: "3", steps: "false", geometries: "geojson", overview: "full" }).toString();
    try {
      const response = await fetch(url, { headers: { Accept: "application/json" } });
      if (!response.ok) throw new Error("The road-routing service is unavailable.");
      const result = await response.json() as RouteResult;
      const shortestOffered = result.routes?.filter((route) => route.geometry?.coordinates?.length > 1).sort((left, right) => left.distance - right.distance)[0];
      if (result.code !== "Ok" || !shortestOffered) throw new Error("No road route was returned for these points.");
      setRouteCoordinates(shortestOffered.geometry.coordinates.map(([longitude, latitude]) => [latitude, longitude]));
      setRouteStats({ distance: shortestOffered.distance, duration: shortestOffered.duration, originName: ambulancePosition ? "Ambulance location" : selectedStation?.name ?? "Selected station" });
    } catch (reason) {
      setRouteError(reason instanceof Error ? reason.message : "Could not calculate a route.");
    } finally {
      setRouteLoading(false);
    }
  };

  const chooseCrash = (point: Hotspot) => {
    setSelectedCrashId(point.id);
    setPinnedDestination(null);
    setRouteCoordinates(null);
    setRouteStats(null);
  };

  const chooseMapPoint = (latitude: number, longitude: number) => {
    setPinnedDestination([latitude, longitude]);
    setRouteCoordinates(null);
    setRouteStats(null);
    setRouteError("");
  };

  return <>
    <div className="page-title-row"><div><div className="page-eyebrow"><span />VICTORIA · EMERGENCY NETWORK</div><h1>Stations and routes.</h1><p>Browse stations and preview road routes.</p></div><Link className="button button-secondary button-md" to="/analytics/emergency"><MapPin size={14} />Crash response</Link></div>
    <div className="dispatch-usage-note"><TriangleAlert size={15} /><span>Route preview only · verify traffic, access, and road closures before use.</span></div>
    <div className="dispatch-workspace emergency-network-workspace">
      <Card className="emergency-network-map-card">
        <PanelHeading title="Victoria ambulance stations" detail={stationsLoading ? "Loading station locations…" : `${stations.length.toLocaleString()} stations`} action={<Badge className="route-demo-badge">{isDemoMode ? "SAMPLE ROUTE" : routeBase ? "ROUTING READY" : "ROUTING OFF"}</Badge>} />
        <div className="emergency-network-map"><VictoriaMap points={crashes} reversePointOrder={false} facilities={stations} selectedId={selectedCrash?.id} onSelect={chooseCrash} chosenCoordinate={destination} focusChosenCoordinate={false} routeOriginCoordinate={origin ?? undefined} onMapChoose={chooseMapPoint} routeCoordinates={routeCoordinates ?? undefined} sourceLabel="VICTORIA STATIONS · CRASH ROUTE · OPENSTREETMAP" /></div>
        <div className="emergency-map-legend"><span><i className="emergency-legend-station" />Station</span><span><i className="emergency-legend-origin" />Start</span><span><i className="emergency-legend-crash" />Crash site</span><span><i className="emergency-legend-route" />Route</span></div>
        <div className="emergency-source-links"><a href="https://services.ga.gov.au/gis/rest/services/Emergency_Management_Facilities/MapServer/0" target="_blank" rel="noreferrer">Station locations · Geoscience Australia</a><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">Map data · OpenStreetMap</a></div>
      </Card>

      <div className="emergency-network-side">
        <Card className="emergency-route-card">
          <PanelHeading title="Route to crash site" detail="Choose a start and destination." />
          <div className="emergency-route-fields">
            <label className="form-field"><span>CRASH SITE</span><select value={pinnedDestination ? "map-pin" : selectedCrash?.id ?? ""} onChange={(event) => {
              const next = event.target.value;
              if (next === "map-pin") return;
              const point = crashes.find((item) => item.id === next);
              if (point) chooseCrash(point);
            }} disabled={!crashes.length}><option value="map-pin" disabled={!pinnedDestination}>{pinnedDestination ? "Pinned map location" : "Click map to pin a site"}</option>{crashes.map((point) => <option key={point.id} value={point.id}>{point.name}</option>)}</select></label>
            <div className="emergency-origin-label"><span>AMBULANCE START</span><Button type="button" variant="secondary" size="sm" icon={<Crosshair size={13} />} onClick={useAmbulanceLocation}>Use current location</Button></div>
            {ambulancePosition ? <div className="emergency-origin-current"><Crosshair size={14} /><span>Ambulance location · {ambulancePosition[0].toFixed(4)}, {ambulancePosition[1].toFixed(4)}</span><button type="button" onClick={() => { setAmbulancePosition(null); setRouteCoordinates(null); setRouteStats(null); setRouteError(""); }}>Use station</button></div> : <label className="form-field"><span>STATION</span><select value={selectedStation?.id ?? ""} onChange={(event) => { setSelectedStationId(event.target.value); setRouteCoordinates(null); setRouteStats(null); }} disabled={!stations.length}><option value="" disabled>Select a station</option>{stations.map((station) => <option key={station.id} value={station.id}>{station.name}</option>)}</select></label>}
            <div className="emergency-route-destination"><MapPin size={14} /><span>{destination ? pinnedDestination ? `Pinned site · ${destination[0].toFixed(5)}, ${destination[1].toFixed(5)}` : selectedCrash?.name ?? "Selected crash site" : "Pin or choose a crash site"}</span></div>
            <label className="emergency-route-consent"><input type="checkbox" checked={routeConsent} onChange={(event) => setRouteConsent(event.target.checked)} /><span>Share start and crash coordinates with the routing service.</span></label>
            <Button type="button" disabled={!origin || !destination || !routeBase || !routeConsent || routeLoading} icon={routeLoading ? <RefreshCw size={14} className="spin" /> : <RouteIcon size={14} />} onClick={buildRoute}>{routeLoading ? "Finding route…" : "Find shortest offered route"}</Button>
            {!routeBase && <p className="dispatch-source-state">Connect an approved OSRM-compatible router with `VITE_OSRM_BASE_URL` to enable routes on live data.</p>}
            {isDemoMode && <p className="dispatch-source-state">Demo mode sends the selected coordinates to the public OSRM routing demo.</p>}
            {routeError && <p className="dispatch-source-state source-error" role="alert">{routeError}</p>}
            {routeStats && <div className="emergency-route-result" role="status"><div><span>SHORTEST OFFERED</span><strong>{formatDistance(routeStats.distance)}</strong></div><div><span>ESTIMATED DRIVE</span><strong>{formatDuration(routeStats.duration)}</strong></div><small>From {routeStats.originName}. Estimate may omit live traffic and emergency vehicle rules.</small></div>}
          </div>
        </Card>

        <Card className="emergency-station-context">
          <PanelHeading title="Stations near selected site" detail={nearestStation ? "Closest by straight-line distance" : "No station data"} />
          {nearestStation && destination ? <div className="emergency-nearest-station"><Siren size={16} /><div><strong>{nearestStation.name}</strong><span>{distanceKm(destination, [nearestStation.latitude, nearestStation.longitude]).toFixed(1)} km · direct distance</span></div></div> : <p className="dispatch-source-state">Station and crash locations will show here when data loads.</p>}
          <div className="dispatch-data-caveat"><Info size={14} /><span>Live crew and vehicle availability are not supplied.</span></div>
        </Card>
      </div>
    </div>
    {(stationsError || crashesError) && <div className="emergency-network-errors" role="status"><span>{stationsError || crashesError}</span><Button type="button" variant="secondary" size="sm" onClick={reloadAll}>Retry</Button></div>}
    <p className="emergency-network-footnote">No live traffic, ambulance rules, or dispatch connection.</p>
  </>;
}
