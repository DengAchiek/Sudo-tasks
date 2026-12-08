import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ComposedChart, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Activity, ArrowDownRight, ArrowRight, ArrowUpRight, Check, CircleHelp, Clock3, Info, MapPin, Maximize2, Minus, RefreshCw, Search, ShieldCheck, TriangleAlert, X } from "lucide-react";
import { isDemoMode, roadlensApi } from "../api/client";
import { useRoadlensData } from "../hooks/useRoadlensData";
import type { AnalyticsContext } from "../layouts/AnalyticsLayout";
import { useAuth } from "../auth/AuthContext";
import { VictoriaMap } from "../components/VictoriaMap";
import { DetailPopup } from "../components/DetailPopup";
import { MetricExplorerPopup } from "../components/MetricExplorerPopup";
import { PublicHeader } from "../components/PublicHeader";
import { Badge, Button, Card, DataState, PanelHeading } from "../components/ui";
import { loadVictoriaRouteGraph, type GraphRoute, type RouteAlgorithm, type VictoriaRouteGraph } from "../analytics/emergencyRouting";
import type { AnalysisData, ApiMeta, CommunityReportInput, EmergencyFacility, Hotspot, Metric, Period, RiskLevel, TrendPoint } from "../types/analytics";

const COLORS = ["#dc2626", "#f59e0b", "#2563eb", "#16a34a", "#8b5cf6", "#64748b"];
const DEMO_ROUTER = "https://router.project-osrm.org";
const HOSPITAL_QUERY_URL = "https://services5.arcgis.com/OvOcYIrJnM97ABBA/ArcGIS/rest/services/Declared_Public_Hospitals/FeatureServer/0/query";

interface HospitalFeature { id?: number | string; properties?: Record<string, unknown>; geometry?: { type?: string; coordinates?: unknown } }
interface HospitalCollection { features?: HospitalFeature[] }
interface RoutedLeg { distance: number; duration: number; coordinates: [number, number][] }
interface RouteMethodComparison { distance: number; duration: number; computationMs: number }
interface EmergencyRouteResults {
  station: EmergencyFacility;
  hospital: EmergencyFacility;
  ambulanceToCrash: RoutedLeg;
  crashToHospital: RoutedLeg;
  engine: "local" | "osrm";
  algorithm?: RouteAlgorithm;
  graphStationCount?: number;
  graphStationTotal?: number;
  comparisons?: { dijkstra: RouteMethodComparison; astar: RouteMethodComparison };
}

async function loadVictoriaHospitals(signal: AbortSignal): Promise<{ data: EmergencyFacility[]; meta: ApiMeta }> {
  const query = new URLSearchParams({
    where: "HSPTL_ST = 'VIC'",
    outFields: "OBJECTID,DRVD_HSPTL_NM,HSPTL_TYP,DRVD_HSPTL_STREET,DRVD_HSPTL_SUBRB_NM,HSPTL_ST",
    returnGeometry: "true",
    outSR: "4326",
    f: "geojson",
  });
  const response = await fetch(`${HOSPITAL_QUERY_URL}?${query}`, { signal, headers: { Accept: "application/geo+json, application/json" } });
  if (!response.ok) throw new Error("Victoria public hospitals could not be loaded from the Department of Health directory.");
  const collection = await response.json() as HospitalCollection;
  const facilities = (collection.features ?? []).flatMap((feature, index) => {
    const properties = feature.properties ?? {};
    const geometry = feature.geometry?.coordinates;
    if (!Array.isArray(geometry) || typeof geometry[0] !== "number" || typeof geometry[1] !== "number") return [];
    const [longitude, latitude] = geometry as [number, number];
    if (latitude < -39.3 || latitude > -33.8 || longitude < 140.8 || longitude > 150.2) return [];
    const state = String(properties.HSPTL_ST ?? properties.hsptl_st ?? "").trim();
    if (!/^(vic|victoria)$/iu.test(state)) return [];
    const name = String(properties.DRVD_HSPTL_NM ?? properties.drvd_hsptl_nm ?? `Public hospital ${index + 1}`);
    const suburb = String(properties.DRVD_HSPTL_SUBRB_NM ?? properties.drvd_hsptl_subrb_nm ?? "").trim();
    const address = String(properties.DRVD_HSPTL_STREET ?? properties.drvd_hsptl_street ?? "").trim();
    const type = String(properties.HSPTL_TYP ?? properties.hsptl_typ ?? "").trim();
    const extra = [suburb, address].filter(Boolean).join(" · ");
    return [{
      id: `public-hospital-${String(feature.id ?? properties.OBJECTID ?? properties.objectid ?? index)}`,
      name: [name, type, extra].filter(Boolean).join(" · "),
      type: "hospital" as const,
      latitude,
      longitude,
      availability: "unknown" as const,
    }];
  });
  if (!facilities.length) throw new Error("The public-hospital directory returned no hospitals in Victoria.");
  return { data: facilities, meta: { mode: "live", updatedAt: new Date().toISOString() } };
}

async function previewRoadRoute(base: string, from: [number, number], to: [number, number], signal: AbortSignal): Promise<RoutedLeg> {
  const url = new URL(`${base.replace(/\/+$/u, "")}/route/v1/driving/${from[1]},${from[0]};${to[1]},${to[0]}`);
  url.search = new URLSearchParams({ alternatives: "2", steps: "false", geometries: "geojson", overview: "full" }).toString();
  const response = await fetch(url, { signal, headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("The road-routing service could not calculate both route legs.");
  const result = await response.json() as { code?: string; routes?: Array<{ distance: number; duration: number; geometry?: { coordinates?: [number, number][] } }> };
  const route = result.routes?.filter((item) => (item.geometry?.coordinates?.length ?? 0) > 1).sort((left, right) => left.duration - right.duration || left.distance - right.distance)[0];
  if (result.code !== "Ok" || !route?.geometry?.coordinates) throw new Error("A road route could not be found for one of the selected legs.");
  return { distance: route.distance, duration: route.duration, coordinates: route.geometry.coordinates.map(([longitude, latitude]) => [latitude, longitude]) };
}

async function previewRoadTable(
  base: string,
  coordinates: Array<[number, number]>,
  sources: number[],
  destinations: number[],
  signal: AbortSignal,
) {
  const points = coordinates.map(([latitude, longitude]) => `${longitude},${latitude}`).join(";");
  const url = new URL(`${base.replace(/\/+$/u, "")}/table/v1/driving/${points}`);
  url.search = new URLSearchParams({
    sources: sources.join(";"),
    destinations: destinations.join(";"),
    annotations: "distance,duration",
  }).toString();
  const response = await fetch(url, { signal, headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("The road-routing service could not compare the selected facilities.");
  const result = await response.json() as { code?: string; distances?: Array<Array<number | null>>; durations?: Array<Array<number | null>> };
  if (result.code !== "Ok" || !result.distances || !result.durations) throw new Error("The road-routing service could not compare the selected facilities.");
  return result;
}

function localRouteLeg(route: GraphRoute): RoutedLeg {
  return { distance: route.distanceMeters, duration: route.durationSeconds, coordinates: route.coordinates };
}

function compareRouteMethods(
  graph: VictoriaRouteGraph,
  station: EmergencyFacility,
  hospital: EmergencyFacility,
  crash: [number, number],
): EmergencyRouteResults["comparisons"] {
  const compare = (algorithm: RouteAlgorithm): RouteMethodComparison | null => {
    const ambulance = graph.route([station.latitude, station.longitude], crash, algorithm);
    const transport = graph.route(crash, [hospital.latitude, hospital.longitude], algorithm);
    if (!ambulance || !transport) return null;
    return {
      distance: ambulance.distanceMeters + transport.distanceMeters,
      duration: ambulance.durationSeconds + transport.durationSeconds,
      computationMs: ambulance.computationMs + transport.computationMs,
    };
  };
  const dijkstra = compare("dijkstra");
  const astar = compare("astar");
  return dijkstra && astar ? { dijkstra, astar } : undefined;
}

function formatRouteDistance(meters: number) {
  return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`;
}

function formatRouteDuration(seconds: number) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
}

function haversineDistanceKm(from: [number, number], to: [number, number]) {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const latitudeDelta = radians(to[0] - from[0]);
  const longitudeDelta = radians(to[1] - from[1]);
  const a = Math.sin(latitudeDelta / 2) ** 2 + Math.cos(radians(from[0])) * Math.cos(radians(to[0])) * Math.sin(longitudeDelta / 2) ** 2;
  return 6371.0088 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

interface DetailEntry { label: string; value: string }
interface AnalyticsDetail { title: string; description: string; entries: DetailEntry[]; note: string }

function InteractiveAnalyticsCard({ className = "", label, onOpen, children }: { className?: string; label: string; onOpen: () => void; children: ReactNode }) {
  function handleClick(event: MouseEvent<HTMLElement>) {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.closest("a,button,input,select,textarea,[role='button'],[role='link'],.overview-map,.map-filter-row")) return;
    onOpen();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    onOpen();
  }

  return <Card className={`analytics-detail-card ${className}`} role="group" tabIndex={0} aria-label={`${label}. Press Enter for details.`} aria-haspopup="dialog" title="Click or press Enter to view details" onClick={handleClick} onKeyDown={handleKeyDown}>
    {children}
  </Card>;
}

function AnalyticsDetailPopup({ detail, sourceLabel, closeRef, minimized, onMinimize, onRestore, onClose }: { detail: AnalyticsDetail; sourceLabel: string; closeRef: RefObject<HTMLButtonElement | null>; minimized: boolean; onMinimize: () => void; onRestore: () => void; onClose: () => void }) {
  if (minimized) return <button type="button" className="detail-restore-control" onClick={onRestore}><Maximize2 size={15} />Restore details</button>;
  return <DetailPopup detail={detail} sourceLabel={sourceLabel} sectionLabel="Metric Details" closeRef={closeRef} onMinimize={onMinimize} onClose={onClose} />;
}

function PageTitle({ eyebrow, title, detail, action }: { eyebrow: string; title: string; detail: string; action?: ReactNode }) {
  return <div className="page-title-row">
    <div>
      <div className="page-eyebrow"><span />{eyebrow}</div>
      <h1>{title}</h1><p>{detail}</p></div>{action}</div>;
}

function DemoNote({ mode, updatedAt }: { mode?: "demo" | "live"; updatedAt?: string }) {
  return <div className={`data-mode-note ${mode === "live" ? "mode-live" : ""}`}>
    <Info size={14} />
    <span>{mode === "live" ? "Connected data · check coverage." : "Victoria historical data · not live."}</span>{updatedAt && <small className="mode-timestamp">THROUGH · {updatedAt}</small>}</div>;
}

function summarizeAnalysis(data: AnalysisData) {
  const yearly = data.annualTrend.filter((point) => Number.isFinite(point.accidents));
  const total = yearly.reduce((sum, point) => sum + point.accidents, 0);
  const firstYear = yearly[0]?.label;
  const lastYear = yearly.at(-1)?.label;
  const weekend = data.weekdayDistribution.filter((point) => /^(sat|sun)/i.test(point.name));
  const weekTotal = data.weekdayDistribution.reduce((sum, point) => sum + point.value, 0);
  const weekendTotal = weekend.reduce((sum, point) => sum + point.value, 0);
  const peak = data.hourlyDistribution.reduce<(typeof data.hourlyDistribution)[number] | null>(
    (current, point) => current === null || point.accidents > current.accidents ? point : current,
    null,
  );
  const hourMatch = peak?.label.trim().match(/^([01]?\d|2[0-3])(?::[0-5]\d)?$/);
  const peakWindow = hourMatch
    ? `${hourMatch[1].padStart(2, "0")}:00–${String((Number(hourMatch[1]) + 2) % 24).padStart(2, "0")}:00`
    : peak?.label ?? "—";

  return {
    reportingWindow: firstYear && lastYear ? firstYear === lastYear ? firstYear : `${firstYear} — ${lastYear}` : "—",
    totalRecords: yearly.length ? total.toLocaleString() : "—",
    peakWindow,
    weekendShare: weekend.length && weekTotal > 0 ? `${Math.round((weekendTotal / weekTotal) * 100)}%` : "—",
  };
}

function annualTrendForPeriod(trend: TrendPoint[], period: Period) {
  if (period === "all") return trend.filter((point) => point.label !== "2026");
  if (!trend.length) return [];
  return [{
    label: "Selected period",
    accidents: trend.reduce((sum, point) => sum + point.accidents, 0),
    fatalities: trend.reduce((sum, point) => sum + (point.fatalities ?? 0), 0),
    injuries: trend.reduce((sum, point) => sum + (point.injuries ?? 0), 0),
  }];
}

function monthlyTrendForPeriod(trend: NonNullable<AnalysisData["monthlyTrend"]>, period: Period, selectedYear: string) {
  if (period === "all") return trend.filter((point) => String(point.year) === selectedYear);
  const byMonth = new Map<string, number>();
  for (const point of trend) byMonth.set(point.label, (byMonth.get(point.label) ?? 0) + point.accidents);
  const monthOrder = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return monthOrder.flatMap((label) => byMonth.has(label) ? [{ label, accidents: byMonth.get(label)! }] : []);
}

function clusterLevelLabel(level: RiskLevel) {
  return level === "high" ? "Higher record count" : level === "moderate" ? "Mid-range record count" : "Lower record count";
}

function readerFriendlyMetricLabel(label: string) {
  if (/^detected clusters$/iu.test(label)) return "Nearby report groups";
  if (/^highest cluster count$/iu.test(label)) return "Most reports in one area";
  if (/^clusters with fatal reports$/iu.test(label)) return "Areas with fatal crashes";
  if (/^detected hotspots$/iu.test(label)) return "Possible hotspots";
  return label;
}

function readerFriendlyMetricHelper(helper?: string) {
  if (!helper) return "";
  return helper
    .replace(/illustrative DBSCAN output/giu, "Groups of nearby crash records")
    .replace(/DBSCAN clusters?/giu, "nearby report groups")
    .replace(/demo records/giu, "crash records")
    .replace(/sample cluster/giu, "location group");
}

function MetricTile({ label, value, unit, change, helper, index, onOpen }: { label: string; value: string | number; unit?: string; change?: number | null; helper?: string; index: number; onOpen?: () => void }) {
  const good = typeof change === "number" && change < 0;
  const plainHelper = readerFriendlyMetricHelper(helper);
  const contents = <>
    <div className="metric-tile-label">{readerFriendlyMetricLabel(label)}
      <span className="metric-index">0{index + 1}</span></div>
      <div className="metric-main-value">{value}
        <small>{unit}</small></div>
        <div className="metric-tile-foot">{typeof change === "number" ?
          <span className={`metric-change ${good ? "change-good" : "change-warn"}`}>{change < 0 ? <ArrowDownRight size={13} /> : <ArrowUpRight size={13} />}{Math.abs(change).toFixed(1)}%
          <span>vs. previous period</span></span> : null}
          {plainHelper && <span className="metric-helper">{plainHelper}</span>}</div>
  </>;
  return onOpen
    ? <InteractiveAnalyticsCard className={`metric-tile metric-tile-${index}`} label={`${readerFriendlyMetricLabel(label)}: ${value}${unit ? ` ${unit}` : ""}`} onOpen={onOpen}>{contents}</InteractiveAnalyticsCard>
    : <Card className={`metric-tile metric-tile-${index}`}>{contents}</Card>;
}

function MapInsightWindow({ point, demo, link = false }: { point: Hotspot | null; demo: boolean; link?: boolean }) {
  const [minimized, setMinimized] = useState(false);
  return <aside className={`map-insight-window ${minimized ? "is-minimized" : ""}`} aria-label="Map location window" aria-live="polite">
    <div className="map-window-heading">
      <span className="map-window-icon"><MapPin size={15} /></span>
      <span><strong>Map details</strong><small>{demo ? "VICTORIA CRASH DATA" : "LOCATION INSIGHT"}</small></span>
      <button type="button" className="map-window-toggle" aria-label={`${minimized ? "Restore" : "Minimize"} map details`} aria-expanded={!minimized} title={minimized ? "Restore map details" : "Minimize map details"} onClick={() => setMinimized((value) => !value)}>
        <span className="map-window-live"><i />{minimized ? "MINIMIZED" : "OPEN"}</span>
        {minimized ? <Maximize2 size={14} /> : <Minus size={15} />}
      </button>
    </div>
    <div className="map-window-content" hidden={minimized}>{point ? <>
      <div className="map-window-title-row"><h3>{point.name}</h3><Badge className={`risk-badge risk-badge-${point.level}`}>{clusterLevelLabel(point.level)}</Badge></div>
      <p className="map-window-summary">{point.severeCrashes == null ? "Historical location cell." : `${point.severeCrashes.toLocaleString()} fatal or serious records · 0.01° cell.`}</p>
      <div className="map-window-stats">
        <div><strong>{point.incidents.toLocaleString()}</strong><span>REPORTS</span></div>
        <div><strong>{point.fatalities.toLocaleString()}</strong><span>PEOPLE KILLED</span></div>
        <div><strong>{point.mainCrashType}</strong><span>MOST COMMON CRASH TYPE</span></div>
      </div>
      {link && <Link to="/analytics/hotspots" className="map-window-link">View all locations <ArrowRight size={13} /></Link>}
    </> : <div className="map-window-empty"><strong>No location in view</strong><span>Adjust the filters to show crash report locations.</span></div>}</div>
  </aside>;
}

export function OverviewPage() {
  const { period, search } = useOutletContext<AnalyticsContext>();
  const { data, meta, loading, error, reload } = useRoadlensData((signal) => roadlensApi.overview(period, isDemoMode ? undefined : search, signal), [period, search]);
  const annualTrend = useMemo(() => annualTrendForPeriod(data?.annualTrend ?? [], period), [data?.annualTrend, period]);
  const [riskFilter, setRiskFilter] = useState<RiskLevel | "all">("all");
  const [crashTypeFilter, setCrashTypeFilter] = useState("all");
  const [severityFilter, setSeverityFilter] = useState<"all" | "severe">("all");
  const [selected, setSelected] = useState<Hotspot | null>(null);
  const [detail, setDetail] = useState<AnalyticsDetail | null>(null);
  const [detailMinimized, setDetailMinimized] = useState(false);
  const [metricExplorer, setMetricExplorer] = useState<Metric | null>(null);
  const [explorerMinimized, setExplorerMinimized] = useState(false);
  const detailCloseRef = useRef<HTMLButtonElement | null>(null);
  const visiblePoints = useMemo(() => (data?.hotspots ?? []).filter((point) => (riskFilter === "all" || point.level === riskFilter) && (crashTypeFilter === "all" || point.mainCrashType === crashTypeFilter) && (severityFilter === "all" || (point.severeCrashes ?? 0) > 0) && (!search.trim() || `${point.name} ${point.mainCrashType}`.toLowerCase().includes(search.trim().toLowerCase()))), [data, riskFilter, crashTypeFilter, severityFilter, search]);
  const visibleSelected = visiblePoints.find((point) => point.id === selected?.id) ?? null;
  const mapPoint = visibleSelected ?? visiblePoints[0] ?? null;
  const periodLabel = meta?.mode === "demo"
    ? period === "all" ? "Victoria historical dataset" : `${({ "30d": "Last 30 days", "90d": "Last 90 days", "12m": "Last 12 months", all: "All available data" } satisfies Record<Period, string>)[period]} · historical records`
    : ({ "30d": "last 30 days", "90d": "last 90 days", "12m": "last 12 months", all: "all available data" } satisfies Record<Period, string>)[period];
  const showDetail = (item: AnalyticsDetail) => {
    setMetricExplorer(null);
    setExplorerMinimized(false);
    setDetailMinimized(false);
    setDetail({ ...item, entries: [{ label: "Reporting period", value: periodLabel }, ...item.entries] });
  };

  useEffect(() => {
    const dialogOpen = Boolean((detail && !detailMinimized) || (metricExplorer && !explorerMinimized));
    if (!dialogOpen) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    const handleDialogKeys = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setDetail(null);
        setDetailMinimized(false);
        setMetricExplorer(null);
        setExplorerMinimized(false);
      } else if (event.key === "Tab") {
        event.preventDefault();
        detailCloseRef.current?.focus();
      }
    };
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", handleDialogKeys);
    detailCloseRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleDialogKeys);
      previousFocus?.focus();
    };
  }, [detail, detailMinimized, metricExplorer, explorerMinimized]);

  const openMetricDetail = (metric: Metric) => {
    if (/(crash|accident|injur|killed|fatalit|hotspot)/iu.test(metric.label)) {
      setDetail(null);
      setDetailMinimized(false);
      setExplorerMinimized(false);
      setMetricExplorer(metric);
      return;
    }
    const friendlyLabel = readerFriendlyMetricLabel(metric.label);
    const metricValue = `${metric.value}${metric.unit ? ` ${metric.unit}` : ""}`;
    showDetail({
      title: friendlyLabel,
      description: `A summary indicator for ${friendlyLabel.toLowerCase()} in the current RoadLens overview.`,
      entries: [
        { label: "Current value", value: metricValue },
        ...(typeof metric.change === "number" ? [{ label: "Change from previous period", value: `${metric.change > 0 ? "+" : ""}${metric.change.toFixed(1)}%` }] : []),
        ...(readerFriendlyMetricHelper(metric.helper) ? [{ label: "How to read it", value: readerFriendlyMetricHelper(metric.helper) }] : []),
      ],
      note: meta?.mode === "demo" ? "This value is calculated from the supplied Victoria crash records." : "This indicator reflects the data returned by the connected analytics service.",
    });
  };
  return <>
    <PageTitle eyebrow="ROAD SAFETY · OPERATIONS" title="Crash response overview" detail={`Victoria crash records · ${periodLabel}.`} action={<div className="overview-page-actions"><Link className="button button-primary" to="/analytics/emergency"><MapPin size={14} />Match a crash site</Link><Button variant="secondary" icon={<RefreshCw size={14} />} onClick={reload}>Refresh</Button></div>} />
    <DataState loading={loading} error={error} retry={reload} title="No overview data available" detail="The analytics service has not returned overview results yet.">
      {data && <>
        <DemoNote mode={meta?.mode} />
        <div className="metric-grid">{data.metrics.map((metric, index) => <MetricTile key={metric.label} {...metric} index={index} onOpen={() => openMetricDetail(metric)} />)}</div>
        <div className="overview-grid overview-grid-top">
          <InteractiveAnalyticsCard className="chart-panel trend-panel-large" label="Crashes by year chart" onOpen={() => {
            const total = annualTrend.reduce((sum, point) => sum + point.accidents, 0);
            const peak = annualTrend.reduce<(typeof annualTrend)[number] | null>((current, point) => !current || point.accidents > current.accidents ? point : current, null);
            showDetail({
              title: period === "all" ? "Crashes by year" : "Crashes in selected period",
              description: period === "all" ? "Annual crash-record totals through the last complete calendar year." : "Crash-record total for the selected date period.",
              entries: [
                { label: "Reported records", value: total.toLocaleString() },
                { label: period === "all" ? "Years shown" : "Period shown", value: annualTrend.length.toLocaleString() },
                { label: period === "all" ? "First year" : "Selected range", value: annualTrend[0]?.label ?? "—" },
                { label: "Most reports", value: peak ? `${peak.label} · ${peak.accidents.toLocaleString()}` : "No annual records" },
              ],
              note: meta?.mode === "demo" ? "These annual counts are calculated from the supplied Victoria crash records." : "These are records returned by the connected service; coverage can vary by place and time.",
            });
          }}>
            <PanelHeading title={period === "all" ? "Crashes by year" : "Crashes in selected period"} detail={period === "all" ? "Complete calendar years" : "Selected date range"} action={<span className="chart-period-label">{annualTrend.length ? `${annualTrend[0].label} — ${annualTrend.at(-1)?.label}` : "NO TREND DATA"}
              <span>·</span> {meta?.mode === "demo" ? "VICTORIA DATA" : "SERVICE"}</span>} />
            <div className="chart-area chart-tall">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart accessibilityLayer data={annualTrend} onClick={(chartState, event) => {
                  if (typeof chartState.activeTooltipIndex !== "number") return;
                  const point = annualTrend[chartState.activeTooltipIndex];
                  if (!point) return;
                  event.stopPropagation();
                  showDetail({
                    title: point.label,
                    description: point.label === "Selected period" ? "Crash records within the selected date range." : "Crash records in this calendar year.",
                    entries: [
                      { label: "Crash records", value: point.accidents.toLocaleString() },
                      { label: "People killed", value: (point.fatalities ?? 0).toLocaleString() },
                      { label: "Injury reports", value: (point.injuries ?? 0).toLocaleString() },
                    ],
                    note: meta?.mode === "demo" ? "Annual values are calculated from the supplied Victoria records." : "Annual values reflect records returned by the connected service.",
                  });
                }} margin={{ top: 15, right: 16, left: -16, bottom: 0 }}>
                  <defs>
                    <linearGradient id="trendFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#2563eb" stopOpacity={.14} />
                      <stop offset="100%" stopColor="#2563eb" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="#edf1f5" vertical={false} />
                  <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 13 }} dy={8} />
                  <YAxis axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 13 }} />
                  <Tooltip contentStyle={{ border: "1px solid #e2e8f0", borderRadius: 9, fontSize: 14, boxShadow: "0 8px 30px #172b4212" }} />
                  <Area type="monotone" dataKey="accidents" name="Reported accidents" stroke="#2563eb" strokeWidth={2.3} fill="url(#trendFill)" activeDot={{ r: 5, strokeWidth: 2, stroke: "#fff" }} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <div className="chart-legend">
              <span>
                <i className="legend-line legend-blue" />Reported accident records</span>
                <span>{meta?.mode === "demo" ? "Source: supplied Victoria dataset" : "Source: connected service"}</span>
                </div>
          </InteractiveAnalyticsCard>

          <InteractiveAnalyticsCard className="chart-panel weekday-panel" label="Accidents by day chart" onOpen={() => {
            const total = data.weekdayDistribution.reduce((sum, point) => sum + point.value, 0);
            const peak = data.weekdayDistribution.reduce<(typeof data.weekdayDistribution)[number] | null>((current, point) => !current || point.value > current.value ? point : current, null);
            const weekendTotal = data.weekdayDistribution.filter((point) => /^(sat|sun)/i.test(point.name)).reduce((sum, point) => sum + point.value, 0);
            showDetail({
              title: "Accidents by day",
              description: "Reported records grouped by weekday across the selected reporting period.",
              entries: [
                { label: "Records represented", value: total.toLocaleString() },
                { label: "Highest day", value: peak ? `${peak.name} · ${peak.value.toLocaleString()}` : "No weekday records" },
                { label: "Weekend records", value: weekendTotal.toLocaleString() },
              ],
              note: "The day-of-week grouping shows when records occurred. It does not account for differences in traffic volume.",
            });
          }}>
            <PanelHeading title="Accidents by day" detail="Reported records across the week" action={<span className="panel-icon">
              <Clock3 size={16} /></span>} />
              <div className="chart-area chart-medium">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart accessibilityLayer data={data.weekdayDistribution} onClick={(chartState, event) => {
                    if (typeof chartState.activeTooltipIndex !== "number") return;
                    const point = data.weekdayDistribution[chartState.activeTooltipIndex];
                    if (!point) return;
                    event.stopPropagation();
                    showDetail({
                      title: point.name,
                      description: "Reported records grouped under this day of the week.",
                      entries: [{ label: "Crash records", value: point.value.toLocaleString() }],
                      note: "These are historical counts, not a measure of crash risk per trip or per road user.",
                    });
                  }} margin={{ top: 10, right: 8, left: -23, bottom: 0 }}>
                    <CartesianGrid stroke="#edf1f5" vertical={false} />
                    <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 12 }} dy={8} />
                    <YAxis axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 12 }} />
                    <Tooltip contentStyle={{ border: "1px solid #e2e8f0", borderRadius: 9, fontSize: 14 }} />
                    <Bar dataKey="value" name="Accidents" fill="#89a9dd" radius={[4, 4, 0, 0]} maxBarSize={26} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
          </InteractiveAnalyticsCard>
        </div>

        <div className="overview-grid overview-grid-bottom">
          <InteractiveAnalyticsCard className="chart-panel map-panel-analytics" label="Past crash locations map" onOpen={() => showDetail({
            title: "Past crash locations",
            description: "Crash report groups currently displayed on the map using your selected filters.",
            entries: [
              { label: "Locations shown", value: visiblePoints.length.toLocaleString() },
              { label: "Report count filter", value: riskFilter === "all" ? "All groups" : clusterLevelLabel(riskFilter) },
              { label: "Crash-type filter", value: crashTypeFilter === "all" ? "All crash types" : crashTypeFilter },
              ...(mapPoint ? [{ label: "Selected location", value: mapPoint.name }, { label: "Reports at selected location", value: mapPoint.incidents.toLocaleString() }] : []),
            ],
            note: "Filters apply to the returned location groups. Severe means at least one fatal or serious crash record in the cell.",
          })}>
            <PanelHeading title="Crash hotspots" detail="Select a cell for details" action={<Link className="button button-ghost button-sm" to="/analytics/hotspots">Open map
            <ArrowRight size={13} /></Link>} />
            <div className="map-filter-row">
              <label>
                  <span>COUNT</span>
                <select value={riskFilter} onChange={(event) => { setRiskFilter(event.target.value as RiskLevel | "all"); setSelected(null); }}>
                  <option value="all">All groups</option>
                  <option value="high">High</option>
                  <option value="moderate">Mid</option>
                  <option value="lower">Low</option>
                </select>
              </label>
              <label>
                <span>CRASH TYPE</span>
                <select value={crashTypeFilter} onChange={(event) => { setCrashTypeFilter(event.target.value); setSelected(null); }}>
                  <option value="all">All crash types</option>{Array.from(new Set(data.hotspots.map((point) => point.mainCrashType))).map((type) => <option key={type}>{type}</option>)}
                </select>
              </label>
              <label>
                <span>SEVERITY</span>
                <select value={severityFilter} onChange={(event) => { setSeverityFilter(event.target.value as "all" | "severe"); setSelected(null); }}>
                  <option value="all">All cells</option><option value="severe">Has fatal/serious</option>
                </select>
              </label>
            </div>
            <div className="overview-map">
              <VictoriaMap points={visiblePoints} onSelect={setSelected} selectedId={mapPoint?.id} compact sourceLabel={meta?.mode === "demo" ? "VICTORIA CRASH RECORDS" : "BACKEND LOCATIONS"} />{visiblePoints.length === 0 &&
              <div className="map-results-empty" role="status">No map locations match these filters.</div>}
              <MapInsightWindow point={mapPoint} demo={meta?.mode === "demo"} link />
              </div>
              <div className="map-panel-footer">
                <div className="risk-legend">
                  <span>
                    <i className="risk-dot risk-high" />High count</span>
                    <span>
                      <i className="risk-dot risk-moderate" />Mid</span>
                      <span>
                        <i className="risk-dot risk-lower" />Low</span></div>{visibleSelected &&
                        <div className="selected-map-point"><MapPin size={13} />
                        <strong>{visibleSelected.name}</strong>
                        <span>{visibleSelected.incidents.toLocaleString()} records</span>
                        </div>}
                      </div>
            </InteractiveAnalyticsCard>
          <div className="overview-side-charts">
            <InteractiveAnalyticsCard className="chart-panel severity-panel" label="Reported severity breakdown" onOpen={() => {
              const total = data.severityDistribution.reduce((sum, item) => sum + item.value, 0);
              const largest = data.severityDistribution.reduce<(typeof data.severityDistribution)[number] | null>((current, item) => !current || item.value > current.value ? item : current, null);
              showDetail({
                title: "Reported severity",
                description: "Crash report counts grouped by the severity categories returned by the service.",
                entries: [
                  { label: "Records represented", value: total.toLocaleString() },
                  { label: "Largest category", value: largest ? `${largest.name} · ${largest.value.toLocaleString()}` : "No severity data" },
                  ...data.severityDistribution.map((item) => ({ label: item.name, value: item.value.toLocaleString() })),
                ],
                note: meta?.mode === "demo" ? "Severity counts are calculated from the cleaned Victoria records." : "Severity labels and counts reflect the records returned by the connected service.",
              });
            }}>
              <PanelHeading title="Reported severity" detail={meta?.mode === "demo" ? "Historical record breakdown" : "Connected service breakdown"} />
              <div className="severity-chart-row">
              <div className="severity-donut">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart accessibilityLayer onClick={(chartState, event) => {
                    if (typeof chartState.activeTooltipIndex !== "number") return;
                    const item = data.severityDistribution[chartState.activeTooltipIndex];
                    if (!item) return;
                    event.stopPropagation();
                    const total = data.severityDistribution.reduce((sum, category) => sum + category.value, 0);
                    showDetail({
                      title: item.name,
                      description: "Crash reports in this severity category.",
                      entries: [
                        { label: "Records", value: item.value.toLocaleString() },
                        { label: "Share of displayed records", value: `${total ? Math.round(item.value / total * 1000) / 10 : 0}%` },
                      ],
                      note: "A report count describes records in this response. It is not a forecast or a measure of risk per trip.",
                    });
                  }}>
                    <Pie data={data.severityDistribution} dataKey="value" nameKey="name" innerRadius="68%" outerRadius="92%" paddingAngle={3} stroke="none">{data.severityDistribution.map((item, index) => <Cell key={item.name} fill={item.color ?? COLORS[index % COLORS.length]} />)}</Pie>
                    <Tooltip contentStyle={{ borderRadius: 8, fontSize: 14 }} /></PieChart>
                </ResponsiveContainer>
                <div className="donut-center">
                  <strong>{data.severityDistribution.reduce((sum, item) => sum + item.value, 0).toLocaleString()}</strong>
                  <span>{meta?.mode === "demo" ? "LOCAL DATA" : "TOTAL"}</span>
                </div>
              </div>

              <div className="severity-legend">{data.severityDistribution.map((item, index) =>
                <button type="button" key={item.name} onClick={(event) => { event.stopPropagation();
                  const total = data.severityDistribution.reduce((sum, category) => sum + category.value, 0);
                  showDetail({
                    title: item.name,
                    description: "Crash reports in this severity category.",
                    entries: [
                      { label: "Records", value: item.value.toLocaleString() },
                      { label: "Share of displayed records", value: `${total ? Math.round(item.value / total * 1000) / 10 : 0}%` },
                    ],
                    note: "A report count describes records in this response. It is not a forecast or a measure of risk per trip.",
                  });
                }}>
                  <i style={{ backgroundColor: item.color ?? COLORS[index % COLORS.length] }} />
                  <span>{item.name}</span>
                  <strong>{item.value.toLocaleString()}</strong>
                </button>)}
              </div>
              </div>
            </InteractiveAnalyticsCard>

            <InteractiveAnalyticsCard className="chart-panel user-panel" label="Crash types represented chart" onOpen={() => {
              const total = data.crashTypeDistribution.reduce((sum, item) => sum + item.value, 0);
              const largest = data.crashTypeDistribution.reduce<(typeof data.crashTypeDistribution)[number] | null>((current, item) => !current || item.value > current.value ? item : current, null);
              showDetail({
                title: "Crash types represented",
                description: "Crash records grouped by the crash-type category in the returned data.",
                entries: [
                  { label: "Records represented", value: total.toLocaleString() },
                  { label: "Largest group", value: largest ? `${largest.name} · ${largest.value.toLocaleString()}` : "No crash-type data" },
                  ...data.crashTypeDistribution.map((item) => ({ label: item.name, value: item.value.toLocaleString() })),
                ],
                note: "These are record counts; they do not adjust for traffic exposure or indicate cause.",
              });
            }}>
              <PanelHeading title="Crash types represented" detail={meta?.mode === "demo" ? "In historical crash records" : "In returned incident records"} />
              <div className="chart-area chart-user">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart accessibilityLayer data={data.crashTypeDistribution} layout="vertical" onClick={(chartState, event) => {
                    if (typeof chartState.activeTooltipIndex !== "number") return;
                    const item = data.crashTypeDistribution[chartState.activeTooltipIndex];
                    if (!item) return;
                    event.stopPropagation();
                    const total = data.crashTypeDistribution.reduce((sum, category) => sum + category.value, 0);
                    showDetail({
                      title: item.name,
                      description: "Crash records attributed to this crash-type category.",
                      entries: [
                        { label: "Records", value: item.value.toLocaleString() },
                        { label: "Share of represented records", value: `${total ? Math.round(item.value / total * 1000) / 10 : 0}%` },
                      ],
                      note: "A record count does not account for each group’s traffic volume or exposure on the road.",
                    });
                  }} margin={{ top: 0, right: 15, left: 20, bottom: 0 }}>
                    <CartesianGrid stroke="#edf1f5" horizontal={false} />
                    <XAxis type="number" hide />
                    <YAxis type="category" dataKey="name" axisLine={false} tickLine={false} tick={{ fill: "#657284", fontSize: 13 }} width={76} />
                    <Tooltip contentStyle={{ borderRadius: 8, fontSize: 14 }} />
                    <Bar dataKey="value" name="Records" radius={[0, 4, 4, 0]} barSize={10}>{data.crashTypeDistribution.map((item, index) => <Cell key={item.name} fill={item.color ?? COLORS[index % COLORS.length]} />)}</Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </InteractiveAnalyticsCard>
          </div>
        </div>

      </>}
    </DataState>
    {metricExplorer && data && <MetricExplorerPopup metric={metricExplorer} data={data} period={period} periodLabel={periodLabel} sourceLabel={meta?.mode === "demo" ? "Victoria historical dataset" : "Connected analytics service"} closeRef={detailCloseRef} minimized={explorerMinimized} onMinimize={() => setExplorerMinimized(true)} onRestore={() => setExplorerMinimized(false)} onClose={() => { setExplorerMinimized(false); setMetricExplorer(null); }} />}
    {detail && <AnalyticsDetailPopup detail={detail} sourceLabel={meta?.mode === "demo" ? "Victoria historical dataset" : "Connected analytics service"} closeRef={detailCloseRef} minimized={detailMinimized} onMinimize={() => setDetailMinimized(true)} onRestore={() => setDetailMinimized(false)} onClose={() => { setDetailMinimized(false); setDetail(null); }} />}
  </>;
}

export function AccidentAnalysisPage() {
  const { period, showDetail } = useOutletContext<AnalyticsContext>();
  const { data, loading, error, reload } = useRoadlensData((signal) => roadlensApi.analysis(period, signal), [period]);
  const [selectedYear, setSelectedYear] = useState("");
  const annualTrend = useMemo(() => annualTrendForPeriod(data?.annualTrend ?? [], period), [data?.annualTrend, period]);
  const availableYears = useMemo(() => [...new Set((data?.monthlyTrend ?? []).map((point) => point.year).filter((year) => year !== 2026))], [data?.monthlyTrend]);
  useEffect(() => {
    if (!availableYears.length) return;
    if (!availableYears.some((year) => String(year) === selectedYear)) setSelectedYear(String(availableYears.at(-1)));
  }, [availableYears, selectedYear]);
  const monthlyData = monthlyTrendForPeriod(data?.monthlyTrend ?? [], period, selectedYear);
  const summary = data ? summarizeAnalysis(data) : null;
  const annualWindow = annualTrend.length
    ? annualTrend[0].label === "Selected period" ? "Selected period" : `${annualTrend[0].label} — ${annualTrend.at(-1)?.label}`
    : "—";
  return <>
    <PageTitle eyebrow="ACCIDENT ANALYTICS" title="Crash trends." detail="Counts by year, month, day, hour, and road type." action={<Badge className="page-count-badge">HISTORICAL</Badge>} />
    <DataState loading={loading} error={error} retry={reload} title="No accident data" detail="Trend data is unavailable.">
      {data && <>
        <div className="analysis-stat-row">
          <div><span>ANNUAL TREND</span><strong>{annualWindow}</strong></div>
          <div><span>CRASH RECORDS</span><strong>{summary?.totalRecords ?? "—"}</strong></div>
          <div><span>PEAK 2-HOUR WINDOW</span><strong>{summary?.peakWindow ?? "—"}</strong></div>
          <div><span>WEEKEND SHARE</span><strong>{summary?.weekendShare ?? "—"}</strong></div>
        </div>
        <div className="analysis-chart-grid">
          <Card className="chart-panel wide-chart">
            <PanelHeading title={period === "all" ? "Crashes by year" : "Crashes in selected period"} detail={period === "all" ? "Complete calendar years" : "Selected date range"} />
            <div className="chart-area chart-xl"><ResponsiveContainer width="100%" height="100%">
              <LineChart accessibilityLayer data={annualTrend} onClick={(chartState, event) => {
                const index = chartState.activeTooltipIndex;
                if (typeof index !== "number") return;
                const point = annualTrend[index];
                if (!point) return;
                event.stopPropagation();
                showDetail({ title: point.label, description: point.label === "Selected period" ? "Recorded crash data within the selected date range." : `Recorded crash data for ${point.label}.`, entries: [{ label: "Crash records", value: point.accidents.toLocaleString() }, { label: "People killed", value: (point.fatalities ?? 0).toLocaleString() }, { label: "People injured", value: (point.injuries ?? 0).toLocaleString() }], note: "Historical records; counts do not adjust for traffic volume." });
              }} margin={{ top: 14, right: 16, left: -12, bottom: 4 }}>
                <CartesianGrid stroke="#edf1f5" vertical={false} />
                <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 12 }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 12 }} />
                <Tooltip contentStyle={{ borderRadius: 8, fontSize: 13 }} />
                <Line type="monotone" dataKey="accidents" name="Crash records" stroke="#2563eb" strokeWidth={2.5} dot={{ fill: "#fff", stroke: "#2563eb", strokeWidth: 2, r: 3 }} activeDot={{ r: 5 }} />
              </LineChart>
            </ResponsiveContainer></div>
          </Card>
          {data.monthlyTrend?.length ? <Card className="chart-panel">
            <PanelHeading title="Crashes by month" detail={period === "all" ? "Select a complete year" : "Monthly total in selected period"} action={period === "all" ? <label className="compact-select"><span>YEAR</span><select value={selectedYear} onChange={(event) => setSelectedYear(event.target.value)}>{availableYears.map((year) => <option key={year} value={year}>{year}</option>)}</select></label> : undefined} />
            <div className="chart-area chart-xl"><ResponsiveContainer width="100%" height="100%">
              <LineChart accessibilityLayer data={monthlyData} margin={{ top: 14, right: 10, left: -18, bottom: 4 }}>
                <CartesianGrid stroke="#edf1f5" vertical={false} />
                <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 11 }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 11 }} />
                <Tooltip contentStyle={{ borderRadius: 8, fontSize: 13 }} />
                <Line type="monotone" dataKey="accidents" name="Crash records" stroke="#0f9f87" strokeWidth={2.4} dot={{ fill: "#fff", stroke: "#0f9f87", strokeWidth: 2, r: 3 }} activeDot={{ r: 5 }} />
              </LineChart>
            </ResponsiveContainer></div>
          </Card> : null}
          <Card className="chart-panel">
            <PanelHeading title="By day of week" detail="Crash records" />
            <div className="chart-area chart-xl"><ResponsiveContainer width="100%" height="100%">
              <BarChart accessibilityLayer data={data.weekdayDistribution} margin={{ top: 12, right: 8, left: -17, bottom: 4 }}>
                <CartesianGrid stroke="#edf1f5" vertical={false} />
                <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 12 }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 11 }} />
                <Tooltip contentStyle={{ borderRadius: 8, fontSize: 13 }} />
                <Bar dataKey="value" name="Records" fill="#f5a623" radius={[4, 4, 0, 0]} maxBarSize={30} />
              </BarChart>
            </ResponsiveContainer></div>
          </Card>
          <Card className="chart-panel wide-chart">
            <PanelHeading title="By hour" detail="Two-hour intervals" />
            <div className="chart-area chart-xl"><ResponsiveContainer width="100%" height="100%">
              <AreaChart accessibilityLayer data={data.hourlyDistribution} margin={{ top: 12, right: 14, left: -12, bottom: 4 }}>
                <defs><linearGradient id="analysisHourFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#2563eb" stopOpacity={0.2} /><stop offset="100%" stopColor="#2563eb" stopOpacity={0} /></linearGradient></defs>
                <CartesianGrid stroke="#edf1f5" vertical={false} />
                <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 10 }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 11 }} />
                <Tooltip contentStyle={{ borderRadius: 8, fontSize: 13 }} />
                <Area type="monotone" dataKey="accidents" name="Crash records" stroke="#2563eb" fill="url(#analysisHourFill)" strokeWidth={2.4} />
              </AreaChart>
            </ResponsiveContainer></div>
          </Card>
          <Card className="chart-panel wide-chart">
            <PanelHeading title="By road class" detail="Top recorded classes" />
            <div className="chart-area chart-xl"><ResponsiveContainer width="100%" height="100%">
              <BarChart accessibilityLayer data={data.roadTypeDistribution} layout="vertical" margin={{ top: 8, right: 18, left: 12, bottom: 4 }}>
                <CartesianGrid stroke="#edf1f5" horizontal={false} />
                <XAxis type="number" axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 11 }} />
                <YAxis type="category" dataKey="name" width={90} axisLine={false} tickLine={false} tick={{ fill: "#657284", fontSize: 11 }} />
                <Tooltip contentStyle={{ borderRadius: 8, fontSize: 13 }} />
                <Bar dataKey="value" name="Crash records" fill="#89a9dd" radius={[0, 4, 4, 0]} maxBarSize={22} />
              </BarChart>
            </ResponsiveContainer></div>
          </Card>
        </div>
      </>}
    </DataState>
  </>;
}

export function AmbulanceOptimizationPage() {
  const { data, loading, error, reload } = useRoadlensData((signal) => roadlensApi.coverage(signal), []);
  const sites = useMemo(() => {
    const recommendedIds = new Set((data?.recommendedFacilities ?? []).map((site) => site.id));
    return (data?.proposedFacilities ?? []).map((site) => ({ ...site, recommended: recommendedIds.has(site.id) }));
  }, [data?.proposedFacilities, data?.recommendedFacilities]);
  const scenarios = data?.sitingMethod.scenarios ?? [];
  return <>
    <PageTitle eyebrow="AMBULANCE OPTIMIZATION" title="Placement analysis." detail="Compare candidate sites, demand zones, and placement scenarios." action={<Badge className="page-count-badge">MODEL OUTPUTS</Badge>} />
    <DataState loading={loading} error={error} retry={reload} title="No placement outputs" detail="Candidate sites and scenario scores are unavailable.">
      {data && <>
        <div className="summary-tiles optimization-summary">
          <MetricTile label="Candidate sites" value={data.summary.candidateSiteCount.toLocaleString()} helper="Supplied site set" index={0} />
          <MetricTile label="Proposed stations" value={data.recommendedFacilities.length.toLocaleString()} helper={data.sitingMethod.selectedScenario} index={1} />
          <MetricTile label="Demand zones" value={data.summary.demandZoneCount.toLocaleString()} helper="Weighted historical locations" index={2} />
          <MetricTile label="Weighted demand" value={data.summary.annualWeightedDemand.toLocaleString(undefined, { maximumFractionDigits: 1 })} helper="Annualized demand units" index={3} />
        </div>
        <div className="optimization-layout">
          <Card className="optimization-map-card">
            <PanelHeading title="Candidate sites and demand" detail="Purple: selected p=6 · amber: candidate · orange: demand zone" />
            <div className="optimization-map">
              <VictoriaMap points={[]} facilities={sites} demandZones={data.demandZones} center={[-37.3, 144.4]} zoom={5.7} sourceLabel="VICTORIA · MODEL INPUTS" />
            </div>
            <div className="optimization-map-legend"><span><i className="optimization-dot" />Recommended p=6</span><span><i className="optimization-dot optimization-dot-pmedian" />Other candidate</span><span><i className="optimization-dot optimization-dot-demand" />Demand zone</span></div>
          </Card>
          <div className="optimization-side">
            <Card className="chart-panel">
              <PanelHeading title="Weighted response estimate" detail="Minutes · lower is better" />
              <div className="chart-area chart-xl"><ResponsiveContainer width="100%" height="100%">
                <BarChart accessibilityLayer data={scenarios.filter((scenario) => scenario.weightedResponseMinutes != null)} margin={{ top: 12, right: 12, left: -8, bottom: 12 }}>
                  <CartesianGrid stroke="#edf1f5" vertical={false} />
                  <XAxis dataKey="name" interval={0} angle={-12} textAnchor="end" height={52} axisLine={false} tickLine={false} tick={{ fill: "#718197", fontSize: 10 }} />
                  <YAxis axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 11 }} unit=" min" />
                  <Tooltip formatter={(value) => [`${Number(value).toFixed(2)} min`, "Weighted response"]} contentStyle={{ borderRadius: 8, fontSize: 12 }} />
                  <Bar dataKey="weightedResponseMinutes" name="Weighted response" radius={[4, 4, 0, 0]} maxBarSize={38}>{scenarios.map((scenario) => <Cell key={scenario.name} fill={scenario.name.startsWith("P-Median") ? "#4f7db8" : "#0f9f87"} />)}</Bar>
                </BarChart>
              </ResponsiveContainer></div>
            </Card>
            <Card className="optimization-scenario-card">
              <PanelHeading title="Scenario comparison" detail="P-Median vs capacitated MILP" />
              <div className="optimization-table-wrap"><table className="optimization-scenario-table"><thead><tr><th>Scenario</th><th>Sites</th><th>≤10 min</th><th>Capacity</th></tr></thead><tbody>{scenarios.map((scenario) => <tr key={scenario.name}><td><span className={`optimization-dot ${scenario.name.startsWith("P-Median") ? "optimization-dot-pmedian" : ""}`} />{scenario.name}</td><td>{scenario.sitesOpened}</td><td>{scenario.demandWithinTenMinutesPercent == null ? "—" : `${scenario.demandWithinTenMinutesPercent.toFixed(1)}%`}</td><td>{scenario.maximumCapacityUtilizationPercent == null ? "Unconstrained" : `${scenario.maximumCapacityUtilizationPercent.toFixed(1)}%`}</td></tr>)}</tbody></table></div>
              <div className="optimization-source-note"><Info size={13} />Station assignments and raw solver objective values are not in the supplied export.</div>
            </Card>
          </div>
        </div>
      </>}
    </DataState>
  </>;
}

export function HotspotsPage() {
  const { period, search } = useOutletContext<AnalyticsContext>();
  const { data, meta, loading, error, reload } = useRoadlensData((signal) => roadlensApi.hotspots(period, isDemoMode ? undefined : search, signal), [period, search]);
  const [selected, setSelected] = useState<Hotspot | null>(null);
  const [level, setLevel] = useState<RiskLevel | "all">("all");
  const [severeOnly, setSevereOnly] = useState(false);
  const [mapLayer, setMapLayer] = useState<"uniform" | "count">("uniform");
  const points = useMemo(() => (data?.locations ?? []).filter((point) => (level === "all" || point.level === level) && (!severeOnly || (point.severeCrashes ?? 0) > 0) && (!search.trim() || `${point.name} ${point.mainCrashType}`.toLowerCase().includes(search.trim().toLowerCase()))), [data, level, severeOnly, search]);
  const visibleSelected = points.find((point) => point.id === selected?.id) ?? null;
  const mapPoint = visibleSelected ?? points[0] ?? null;
  const identifiedHotspots = data?.identifiedHotspots ?? [];
  return <>
    <PageTitle eyebrow="GEOGRAPHICAL ANALYTICS" title="Crash hotspots." detail="Historical location cells and DBSCAN model hotspots." action={<Badge className="page-count-badge">{points.length.toLocaleString()} CELLS</Badge>} />
    <DataState loading={loading} error={error} retry={reload} title="No locations yet" detail="Location groups are unavailable.">
      {data && <>
        <div className="summary-tiles">{data.summary.map((metric, index) => <MetricTile key={metric.label} {...metric} index={index} />)}</div>
        <div className="hotspot-explorer">
          <Card className="hotspot-map-card">
            <PanelHeading title="Crash location map" detail="Select a cell" action={<div className="hotspot-filters"><label className="compact-select"><span>COUNT</span><select value={level} onChange={(event) => { setLevel(event.target.value as RiskLevel | "all"); setSelected(null); }}><option value="all">All</option><option value="high">High</option><option value="moderate">Medium</option><option value="lower">Low</option></select></label><label className="compact-select"><span>SEVERITY</span><select value={severeOnly ? "severe" : "all"} onChange={(event) => { setSevereOnly(event.target.value === "severe"); setSelected(null); }}><option value="all">All cells</option><option value="severe">Fatal/serious</option></select></label></div>} />
            <div className="map-layer-switch" role="group" aria-label="Map marker size"><button type="button" aria-pressed={mapLayer === "uniform"} className={mapLayer === "uniform" ? "selected" : ""} onClick={() => setMapLayer("uniform")}>Same size</button><button type="button" aria-pressed={mapLayer === "count"} className={mapLayer === "count" ? "selected" : ""} onClick={() => setMapLayer("count")}>Scale by count</button></div>
            <div className="hotspot-large-map"><VictoriaMap points={points} onSelect={setSelected} selectedId={mapPoint?.id} scaleMarkers={mapLayer === "count"} crashRoadLayer center={mapPoint ? [mapPoint.latitude, mapPoint.longitude] : [-36.6, 145.35]} zoom={mapPoint ? 11.5 : 5.7} focusCoordinate={mapPoint ? [mapPoint.latitude, mapPoint.longitude] : null} focusZoom={11.5} sourceLabel="HISTORICAL CRASH CELLS · VICMAP" />{points.length === 0 && <div className="map-results-empty" role="status">No cells match these filters.</div>}<MapInsightWindow point={mapPoint} demo={meta?.mode === "demo"} /></div>
            <div className="map-panel-footer"><div className="risk-legend crash-road-legend"><span><i className="crash-line-swatch" />Crash hotspot road links</span><span><Info size={12} />0.01° historical cell</span></div></div>
          </Card>
          <Card className="cluster-list-card"><PanelHeading title="Location cells" detail={`${points.length.toLocaleString()} in view`} /><div className="cluster-list" tabIndex={0} aria-label="Scrollable crash locations">{points.length ? points.map((point) => <button type="button" key={point.id} onClick={() => setSelected(point)} className={`cluster-list-item ${mapPoint?.id === point.id ? "cluster-selected" : ""}`}><span className={`cluster-dot cluster-${point.level}`} /><span className="cluster-info"><strong>{point.name}</strong><small>{point.mainCrashType} · {point.severeCrashes == null ? "severity n/a" : `${point.severeCrashes.toLocaleString()} fatal/serious`}</small></span><span className="cluster-count">{point.incidents.toLocaleString()}<small>records</small></span></button>) : <div className="cluster-search-empty"><strong>No locations match.</strong><span>Adjust search or count.</span></div>}<div className="historical-warning"><Info size={14} />Counts are not risk rates.</div></div></Card>
        </div>
        {identifiedHotspots.length > 0 && <Card className="chart-panel dbscan-hotspot-panel">
          <PanelHeading title="Model-identified hotspots" detail="Full-period DBSCAN · count + fatal/serious share" />
          <div className="chart-area chart-xl"><ResponsiveContainer width="100%" height="100%">
            <ComposedChart accessibilityLayer data={identifiedHotspots} layout="vertical" margin={{ top: 6, right: 30, left: 8, bottom: 4 }}>
              <CartesianGrid stroke="#edf1f5" horizontal={false} />
              <XAxis xAxisId="count" type="number" axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 11 }} />
              <XAxis xAxisId="share" type="number" domain={[0, 1]} hide />
              <YAxis type="category" dataKey="primaryRoad" width={100} axisLine={false} tickLine={false} tick={{ fill: "#657284", fontSize: 11 }} />
              <Tooltip formatter={(value, name) => name === "Severe share" ? `${(Number(value) * 100).toFixed(1)}%` : Number(value).toLocaleString()} contentStyle={{ borderRadius: 8, fontSize: 12 }} />
              <Legend verticalAlign="top" height={24} />
              <Bar xAxisId="count" dataKey="crashCount" name="Crash records" fill="#4f7db8" radius={[0, 4, 4, 0]} maxBarSize={20} />
              <Line xAxisId="share" dataKey="severeShare" name="Severe share" stroke="#dc2626" strokeWidth={2} dot={{ r: 3 }} />
            </ComposedChart>
          </ResponsiveContainer></div>
        </Card>}
      </>}
    </DataState>
  </>;
}

export function SeverityPage() {
  const { period, showDetail } = useOutletContext<AnalyticsContext>();
  const { data, meta, loading, error, reload } = useRoadlensData((signal) => roadlensApi.severity(period, signal), [period]);
  return <>
    <PageTitle eyebrow="CRASH OUTCOMES" title="Crash severity." detail="Fatal and serious records by type and time." action={<Badge className="page-count-badge">HISTORICAL</Badge>} />
    <DataState loading={loading} error={error} retry={reload} title="No outcome details available" detail="Crash outcome details have not been returned yet.">
      {data && <>
        <DemoNote mode={meta?.mode} updatedAt={meta?.updatedAt} />
        <div className="analysis-chart-grid">
          <Card className="chart-panel wide-chart">
            <PanelHeading title="Fatal or serious crashes by crash type" detail="Counts from cleaned crash records" />
            <div className="chart-area chart-xl">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart accessibilityLayer data={data.byCrashType} layout="vertical" onClick={(chartState, event) => {
                  const index = chartState.activeTooltipIndex;
                  if (typeof index !== "number") return;
                  const point = data.byCrashType[index];
                  if (!point) return;
                  event.stopPropagation();
                  showDetail({ title: point.name, description: "Crash records of this type classified as fatal or serious.", entries: [{ label: "Fatal or serious crash records", value: point.value.toLocaleString() }], note: "Counts describe recorded crashes. They do not adjust for traffic volume." });
                }} margin={{ top: 8, right: 20, left: 24, bottom: 4 }}>
                  <CartesianGrid stroke="#edf1f5" horizontal={false} />
                  <XAxis type="number" axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 12 }} />
                  <YAxis type="category" dataKey="name" axisLine={false} tickLine={false} tick={{ fill: "#657284", fontSize: 11 }} width={170} />
                  <Tooltip contentStyle={{ borderRadius: 8, fontSize: 14 }} />
                  <Bar dataKey="value" name="Fatal or serious crash records" fill="#d97733" radius={[0, 4, 4, 0]} barSize={15} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>
          <Card className="chart-panel">
            <PanelHeading title="Crash records by time of day" detail="Grouped into two-hour intervals" />
            <div className="chart-area chart-xl">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart accessibilityLayer data={data.byTime} margin={{ top: 12, right: 14, left: -12, bottom: 4 }}>
                  <CartesianGrid stroke="#edf1f5" vertical={false} />
                  <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 10 }} />
                  <YAxis axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 12 }} />
                  <Tooltip contentStyle={{ borderRadius: 8, fontSize: 14 }} />
                  <Area type="monotone" dataKey="accidents" name="Crash records" stroke="#2563eb" fill="#dbeafe" strokeWidth={2.4} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </Card>
        </div>
        <div className="method-limitation"><Info size={15} /><span>Severity is descriptive context. The crash-site response workflow does not use final injury outcomes to choose an emergency center.</span></div>
      </>}
    </DataState>
  </>;
}

export function RiskFactorsPage() {
  const { period, showDetail } = useOutletContext<AnalyticsContext>();
  const { data, meta, loading, error, reload } = useRoadlensData((signal) => roadlensApi.riskFactors(period, signal), [period]);
  return <>
    <PageTitle eyebrow="CRASH RECORDS" title="Severity patterns." detail="Compare fatal or serious records across conditions." action={<Badge className="page-count-badge">DESCRIPTIVE</Badge>} />
    <DataState loading={loading} error={error} retry={reload} title="No related details available" detail="More crash records are needed to show patterns here.">
      {data && <>
        <DemoNote mode={meta?.mode} updatedAt={meta?.updatedAt} />
        <div className="risk-factors-layout">
          <Card className="factor-ranking-card">
            <PanelHeading title="Fatal or serious share within each group" detail="Percent of records in the listed group" action={<CircleHelp size={16} className="subtle-icon" />} />
            <div className="factor-list">{data.factors.map((item, index) => <div className="factor-row" key={item.factor}>
              <span className="factor-rank">{String(index + 1).padStart(2, "0")}</span>
              <span className="factor-name">{item.factor}<small>{item.direction}</small></span>
              <div className="factor-track"><span style={{ width: `${Math.min(100, item.importance * 100)}%` }} /></div>
              <strong>{(item.importance * 100).toFixed(1)}<small>%</small></strong>
            </div>)}</div>
            <div className="factor-source-note"><Info size={14} />These percentages describe recorded crashes within each group. They are not model importance, per-trip risk, or evidence that a condition caused a crash.</div>
          </Card>
          <div className="risk-side-col">
            <Card className="chart-panel">
              <PanelHeading title="Share by recorded condition" detail="Fatal or serious records within each group" />
              <div className="chart-area chart-medium">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart accessibilityLayer data={data.associations} layout="vertical" onClick={(chartState, event) => {
                    const index = chartState.activeTooltipIndex;
                    if (typeof index !== "number") return;
                    const point = data.associations[index];
                    if (!point) return;
                    event.stopPropagation();
                    showDetail({ title: point.name, description: "Share of crash records in this group classified as fatal or serious.", entries: [{ label: "Fatal or serious share", value: `${(point.value * 100).toFixed(1)}%` }, { label: "Recorded condition", value: point.name }], note: "This is a descriptive comparison and does not show that the condition caused a crash." });
                  }} margin={{ top: 8, right: 20, left: 20, bottom: 4 }}>
                    <CartesianGrid stroke="#edf1f5" horizontal={false} />
                    <XAxis type="number" domain={[0, 1]} tickFormatter={(value) => `${Math.round(value * 100)}%`} axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 11 }} />
                    <YAxis type="category" dataKey="name" axisLine={false} tickLine={false} tick={{ fill: "#657284", fontSize: 10 }} width={170} />
                    <Tooltip formatter={(value) => `${(Number(value) * 100).toFixed(1)}% of records`} contentStyle={{ borderRadius: 8, fontSize: 13 }} />
                    <Bar dataKey="value" name="Fatal or serious share" fill="#7595c6" radius={[0, 4, 4, 0]} barSize={12} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>
            {data.insights.map((insight) => <div className="factor-source-note" key={insight}><Info size={14} />{insight}</div>)}
          </div>
        </div>
      </>}
    </DataState>
  </>;
}

export function PredictionsPage() {
  const steps = [
    { number: "01", title: "Load crash context", detail: "Analysis, location, and severity fill in automatically." },
    { number: "02", title: "Choose a site", detail: "Select a Victoria crash-location group or pin a site." },
    { number: "03", title: "Find a station", detail: "View mapped Ambulance Victoria stations and nearby options." },
    { number: "04", title: "Preview a route", detail: "Review a mapped road route and its distance estimate." },
  ];
  return <>
    <PageTitle eyebrow="RESPONSE WORKFLOW · VICTORIA" title="Crash response workflow." detail="Linked crash context, station locations, and route previews." action={<Link className="button button-primary" to="/analytics/emergency"><MapPin size={14} />Crash response</Link>} />
    <div className="dispatch-model-banner"><div className="prediction-icon"><ShieldCheck size={20} /></div><div><strong>Planning and route preview.</strong><span>Historical crash data is not a live incident feed. Routes are estimates, not dispatch instructions.</span></div></div>
    <div className="dispatch-model-grid">
      <Card className="dispatch-flow-card"><PanelHeading title="Response steps" detail="Automatic data and map tools" /><div className="dispatch-flow-list">{steps.map((step) => <div className="dispatch-flow-step" key={step.number}><span>{step.number}</span><div><strong>{step.title}</strong><p>{step.detail}</p></div></div>)}</div><div className="dispatch-context-links"><Link to="/analytics/emergency-centers">Open stations and routes <ArrowRight size={13} /></Link></div></Card>
      <Card className="dispatch-limits-card"><PanelHeading title="Not connected" detail="Live operations" /><ul><li>Vehicle position and crew availability.</li><li>Live traffic, road closures, and ambulance restrictions.</li><li>Dispatch notifications or control-room integration.</li></ul><div className="dispatch-data-caveat"><Info size={15} /><span>Use the route view for planning only. It does not send alerts or assign an ambulance.</span></div></Card>
    </div>
  </>;
}

export function EmergencyResponsePage() {
  const { period, search } = useOutletContext<AnalyticsContext>();
  const { data: locationData, meta: locationMeta, loading: locationsLoading, error: locationsError, reload: reloadLocations } = useRoadlensData(
    (signal) => roadlensApi.hotspots(period, isDemoMode ? undefined : search, signal),
    [period, search],
  );
  const { data: severityData, meta: severityMeta, loading: severityLoading, error: severityError, reload: reloadSeverity } = useRoadlensData(
    (signal) => roadlensApi.severity(period, signal),
    [period],
  );
  const { data: analysisData, meta: analysisMeta, loading: analysisLoading, error: analysisError, reload: reloadAnalysis } = useRoadlensData(
    (signal) => roadlensApi.analysis(period, signal),
    [period],
  );
  const { data: coverageData, error: coverageError } = useRoadlensData(
    (signal) => roadlensApi.coverage(signal),
    [],
  );
  const { data: hospitals, loading: hospitalsLoading, error: hospitalsError } = useRoadlensData(loadVictoriaHospitals, []);
  const [selectedLocationId, setSelectedLocationId] = useState("");
  const [mapResetKey, setMapResetKey] = useState(0);
  const [densityLayer, setDensityLayer] = useState(false);
  const [routeConsent, setRouteConsent] = useState(false);
  const [routeAlgorithm, setRouteAlgorithm] = useState<RouteAlgorithm>("dijkstra");
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeError, setRouteError] = useState("");
  const [routeResults, setRouteResults] = useState<EmergencyRouteResults | null>(null);
  const routerBase = import.meta.env.VITE_OSRM_BASE_URL?.trim() || (isDemoMode ? DEMO_ROUTER : "");

  const locations = useMemo(() => {
    const allLocations = locationData?.locations ?? [];
    const query = isDemoMode ? search.trim().toLocaleLowerCase() : "";
    return query ? allLocations.filter((point) => `${point.name} ${point.mainCrashType}`.toLocaleLowerCase().includes(query)) : allLocations;
  }, [locationData, search]);
  useEffect(() => {
    if (!locations.length) {
      setSelectedLocationId("");
      return;
    }
    setSelectedLocationId((current) => locations.some((point) => point.id === current) ? current : locations[0].id);
  }, [locations]);

  const selectedLocation = locations.find((point) => point.id === selectedLocationId) ?? null;
  const recommendedSites = coverageData?.recommendedFacilities ?? [];
  const selectedProposedSite = useMemo(() => {
    if (!selectedLocation || !recommendedSites.length) return null;
    const crashCoordinate: [number, number] = [selectedLocation.latitude, selectedLocation.longitude];
    return recommendedSites.reduce<EmergencyFacility | null>((nearest, site) => {
      if (!nearest) return site;
      const point: [number, number] = [site.latitude, site.longitude];
      const nearestCoordinate: [number, number] = [nearest.latitude, nearest.longitude];
      return haversineDistanceKm(crashCoordinate, point) < haversineDistanceKm(crashCoordinate, nearestCoordinate) ? site : nearest;
    }, null);
  }, [selectedLocation?.latitude, selectedLocation?.longitude, recommendedSites]);
  const hospitalCandidates = useMemo(() => {
    if (!selectedLocation || !hospitals?.length) return [];
    const crashCoordinate: [number, number] = [selectedLocation.latitude, selectedLocation.longitude];
    return [...hospitals]
      .sort((left, right) => haversineDistanceKm(crashCoordinate, [left.latitude, left.longitude]) - haversineDistanceKm(crashCoordinate, [right.latitude, right.longitude]))
      .slice(0, 8);
  }, [selectedLocation?.latitude, selectedLocation?.longitude, hospitals]);
  const nearestHospital = hospitalCandidates[0] ?? null;
  const displayStation = routeResults?.station ?? selectedProposedSite;
  const displayHospital = routeResults?.hospital ?? nearestHospital;

  useEffect(() => {
    if (!selectedLocation || !recommendedSites.length || !hospitalCandidates.length) {
      setRouteResults(null);
      setRouteLoading(false);
      setRouteError("");
      return;
    }
    const controller = new AbortController();
    const crashCoordinate: [number, number] = [selectedLocation.latitude, selectedLocation.longitude];
    setRouteLoading(true);
    setRouteResults(null);
    setRouteError("");
    const calculate = async () => {
      try {
        let graph: VictoriaRouteGraph | null = null;
        try {
          graph = await loadVictoriaRouteGraph();
        } catch (reason: unknown) {
          if (!routeConsent || !routerBase) throw reason;
        }
        if (controller.signal.aborted) return;
        if (graph) {
          const localStationRoutes = recommendedSites.flatMap((site) => {
            const route = graph!.route([site.latitude, site.longitude], crashCoordinate, routeAlgorithm);
            return route ? [{ site, route }] : [];
          });
          const localHospitalRoutes = hospitalCandidates.flatMap((hospital) => {
            const route = graph!.route(crashCoordinate, [hospital.latitude, hospital.longitude], routeAlgorithm);
            return route ? [{ hospital, route }] : [];
          });

          if (localStationRoutes.length && localHospitalRoutes.length) {
            const station = localStationRoutes.reduce((best, current) => current.route.durationSeconds < best.route.durationSeconds ? current : best);
            const hospital = localHospitalRoutes.reduce((best, current) => current.route.durationSeconds < best.route.durationSeconds ? current : best);
            const comparisons = compareRouteMethods(graph, station.site, hospital.hospital, crashCoordinate);
            if (!controller.signal.aborted) setRouteResults({
              station: station.site,
              hospital: hospital.hospital,
              ambulanceToCrash: localRouteLeg(station.route),
              crashToHospital: localRouteLeg(hospital.route),
              engine: "local",
              algorithm: routeAlgorithm,
              graphStationCount: localStationRoutes.length,
              graphStationTotal: recommendedSites.length,
              comparisons,
            });
            return;
          }
        }

        if (!routeConsent) {
          setRouteError("The focused Melbourne road graph cannot connect the selected location to a station and hospital. Allow statewide road routing to calculate both legs.");
          return;
        }
        if (!routerBase) throw new Error("Set VITE_OSRM_BASE_URL to enable the consented statewide road-routing fallback.");

        const crashIndex = recommendedSites.length;
        const hospitalIndex = crashIndex + 1;
        const coordinates: Array<[number, number]> = [
          ...recommendedSites.map((site) => [site.latitude, site.longitude] as [number, number]),
          crashCoordinate,
          ...hospitalCandidates.map((hospital) => [hospital.latitude, hospital.longitude] as [number, number]),
        ];
        const destinations = [crashIndex, ...hospitalCandidates.map((_, index) => hospitalIndex + index)];
        const table = await previewRoadTable(
          routerBase,
          coordinates,
          [...recommendedSites.map((_, index) => index), crashIndex],
          destinations,
          controller.signal,
        );
        const stationChoice = recommendedSites
          .map((site, index) => ({ site, duration: table.durations?.[index]?.[0] }))
          .filter((choice): choice is { site: EmergencyFacility; duration: number } => typeof choice.duration === "number" && Number.isFinite(choice.duration))
          .sort((left, right) => left.duration - right.duration)[0];
        const hospitalRow = recommendedSites.length;
        const hospitalChoice = hospitalCandidates
          .map((hospital, index) => ({ hospital, duration: table.durations?.[hospitalRow]?.[index + 1] }))
          .filter((choice): choice is { hospital: EmergencyFacility; duration: number } => typeof choice.duration === "number" && Number.isFinite(choice.duration))
          .sort((left, right) => left.duration - right.duration)[0];
        if (!stationChoice || !hospitalChoice) throw new Error("No connected road route was found to a proposed station and public hospital for this location.");
        const [ambulanceToCrash, crashToHospital] = await Promise.all([
          previewRoadRoute(routerBase, [stationChoice.site.latitude, stationChoice.site.longitude], crashCoordinate, controller.signal),
          previewRoadRoute(routerBase, crashCoordinate, [hospitalChoice.hospital.latitude, hospitalChoice.hospital.longitude], controller.signal),
        ]);
        if (!controller.signal.aborted) setRouteResults({
          station: stationChoice.site,
          hospital: hospitalChoice.hospital,
          ambulanceToCrash,
          crashToHospital,
          engine: "osrm",
        });
      } catch (reason: unknown) {
        if (!controller.signal.aborted) setRouteError(reason instanceof Error ? reason.message : "Road-route previews could not be calculated.");
      } finally {
        if (!controller.signal.aborted) setRouteLoading(false);
      }
    };
    void calculate();
    return () => controller.abort();
  }, [routeConsent, routeAlgorithm, selectedLocation?.id, selectedLocation?.latitude, selectedLocation?.longitude, recommendedSites, hospitalCandidates, routerBase]);

  const severityForCrashType = selectedLocation && severityData
    ? severityData.byCrashType.find((point) => point.name.trim().toLocaleLowerCase() === selectedLocation.mainCrashType.trim().toLocaleLowerCase())
    : undefined;
  const accidentSummary = analysisData ? summarizeAnalysis(analysisData) : null;
  const retryAll = () => { reloadLocations(); reloadSeverity(); reloadAnalysis(); };
  const clearSelectedLocation = () => {
    setSelectedLocationId("");
    setMapResetKey((current) => current + 1);
  };
  const routeLayers = routeResults && selectedLocation ? [
    { id: "ambulance-crash", coordinates: routeResults.ambulanceToCrash.coordinates, color: "#0878c9" },
    { id: "crash-hospital", coordinates: routeResults.crashToHospital.coordinates, color: "#16a34a" },
  ] : [];
  const routeFacilities = [
    ...recommendedSites,
    ...(displayHospital ? [displayHospital] : []),
  ];
  const totalRouteDistance = routeResults ? routeResults.ambulanceToCrash.distance + routeResults.crashToHospital.distance : 0;
  const totalRouteDuration = routeResults ? routeResults.ambulanceToCrash.duration + routeResults.crashToHospital.duration : 0;

  return <>
    <PageTitle eyebrow="VICTORIA · EMERGENCY RESPONSE" title="Crash-site response." detail="Historical crash cell · ambulance route · hospital route." action={<Badge className="page-count-badge">VICTORIA</Badge>} />
    <div className="dispatch-usage-note"><TriangleAlert size={15} /><span>Historical locations only · no live incidents or ambulance availability.</span></div>
    <DataState loading={locationsLoading} error={locationsError} retry={retryAll} title="No Victoria crash locations available" detail="Crash locations will appear here when the linked hotspot data is available.">
      {locationData && <>
        <div className="dispatch-summary-grid">
          <div><span>SELECTED LOCATION</span><strong>{selectedLocation?.name ?? "No location selected"}</strong><small>Auto-filled from Crash locations</small></div>
          <div><span>HISTORICAL CRASH RECORDS</span><strong>{selectedLocation?.incidents.toLocaleString() ?? "—"}</strong><small>Grouped location count</small></div>
          <div><span>FATALITY RECORDS</span><strong>{selectedLocation?.fatalities.toLocaleString() ?? "—"}</strong><small>At this historical location</small></div>
          <div><span>ANALYSIS WINDOW</span><strong>{accidentSummary?.reportingWindow ?? "Loading…"}</strong><small>Victoria accident analysis</small></div>
        </div>

        <div className="dispatch-workspace">
          <div className="dispatch-primary-column">
            <Card className="dispatch-map-card">
              <PanelHeading title={densityLayer ? "Crash density" : "Crash location points"} detail={densityLayer ? "Select a zone to view routes." : "Select a historical crash cell."} action={<div className="dispatch-map-actions">{selectedLocation && <button type="button" className="dispatch-clear-selection" onClick={clearSelectedLocation}><X size={13} />Clear</button>}<div className="dispatch-layer-switch" role="group" aria-label="Crash map layer"><button type="button" aria-pressed={densityLayer} className={densityLayer ? "active" : ""} onClick={() => setDensityLayer(true)}>Density</button><button type="button" aria-pressed={!densityLayer} className={!densityLayer ? "active" : ""} onClick={() => setDensityLayer(false)}>Points</button></div></div>} />
              <div className="dispatch-map"><VictoriaMap key={mapResetKey} points={locations} reversePointOrder={false} selectedId={selectedLocation?.id} showSelectedCrashPopup onSelect={(point) => setSelectedLocationId(point.id)} facilities={routeFacilities} densityLayer={densityLayer} routeLayers={routeLayers} sourceLabel={locationMeta?.mode === "demo" ? densityLayer ? "VICTORIA HISTORICAL CRASH DENSITY" : "VICTORIA HISTORICAL CRASH GROUPS" : densityLayer ? "BACKEND CRASH DENSITY" : "BACKEND CRASH GROUPS"} /></div>
              <div className="dispatch-map-key" aria-label="Map legend">{densityLayer ? <span><i className="dispatch-legend-density" />Crash density</span> : <><span><i className="dispatch-point-high" />Higher record count</span><span><i className="dispatch-point-moderate" />Mid-range count</span><span><i className="dispatch-point-lower" />Lower count</span></>}<span><i className="dispatch-legend-site" />Proposed ambulance site</span><span><i className="dispatch-legend-hospital" />Public hospital</span>{routeResults && <><span><i className="dispatch-route-line-ambulance" />Ambulance dispatch</span><span><i className="dispatch-route-line-hospital" />Hospital transport</span></>}</div>
              <div className="dispatch-map-foot"><span>{locations.length.toLocaleString()} mapped historical crash-location groups{densityLayer ? " · warmer zones have higher counts" : " · select any point for response context"}</span><span>Victoria</span></div>
            </Card>

            <Card className="dispatch-incident-card">
              <PanelHeading title="Selected crash location" detail="Linked automatically to accident and severity data." action={<Badge className="route-demo-badge">AUTO-FILLED</Badge>} />
              <div className="dispatch-incident-form">
                <label className="form-field"><span>VICTORIA CRASH LOCATION</span><select aria-label="Select a Victoria crash location" value={selectedLocation?.id ?? ""} onChange={(event) => setSelectedLocationId(event.target.value)} disabled={!locations.length}><option value="" disabled>Select a location</option>{locations.map((point) => <option value={point.id} key={point.id}>{point.name} · {point.incidents.toLocaleString()} records</option>)}</select></label>
                {selectedLocation ? <>
                  <dl className="dispatch-site-facts">
                    <div><dt>Coordinates</dt><dd>{selectedLocation.latitude.toFixed(5)}, {selectedLocation.longitude.toFixed(5)}</dd></div>
                    <div><dt>Most recorded crash type</dt><dd>{selectedLocation.mainCrashType || "Not available"}</dd></div>
                    <div><dt>Crash group count band</dt><dd>{clusterLevelLabel(selectedLocation.level)}</dd></div>
                    <div><dt>Latest record in group</dt><dd>{selectedLocation.latestCrashDate ? `${selectedLocation.latestCrashDate}${selectedLocation.latestCrashTime ? ` · ${selectedLocation.latestCrashTime.slice(0, 5)}` : ""}` : "Date/time not available"}</dd></div>
                    <div><dt>Record date range</dt><dd>{selectedLocation.earliestCrashDate && selectedLocation.latestCrashDate ? `${selectedLocation.earliestCrashDate} – ${selectedLocation.latestCrashDate}` : "Not available"}</dd></div>
                    <div><dt>Records in group</dt><dd>{selectedLocation.incidents.toLocaleString()}</dd></div>
                    <div><dt>Historical fatality records</dt><dd>{selectedLocation.fatalities.toLocaleString()}</dd></div>
                  </dl>
                  <div className="dispatch-coordinate-help">A grouped historical point, not the exact site of a new crash.</div>
                  <div className="dispatch-context-links"><Link to="/analytics/hotspots">Crash locations <ArrowRight size={13} /></Link></div>
                </> : <div className="dispatch-empty-context">No location matches this search. Clear or change the dashboard search.</div>}
              </div>
            </Card>
          </div>

          <div className="dispatch-side-column">
            <Card className="dispatch-analysis-card">
              <PanelHeading title="2. Accident analysis" detail="Automatically linked from the Accident analysis section." action={<Badge className="route-demo-badge">{analysisLoading ? "LOADING" : analysisError ? "UNAVAILABLE" : analysisMeta?.mode === "demo" ? "HISTORICAL" : "CONNECTED"}</Badge>} />
              {analysisLoading && <p className="dispatch-source-state">Loading linked accident analysis…</p>}
              {analysisError && <p className="dispatch-source-state source-error" role="alert">Accident analysis is unavailable: {analysisError}</p>}
              {accidentSummary && <dl className="dispatch-site-facts">
                <div><dt>Reporting window</dt><dd>{accidentSummary.reportingWindow}</dd></div>
                <div><dt>Historical crash records</dt><dd>{accidentSummary.totalRecords}</dd></div>
                <div><dt>Busiest recorded period</dt><dd>{accidentSummary.peakWindow}</dd></div>
                <div><dt>Weekend share of records</dt><dd>{accidentSummary.weekendShare}</dd></div>
              </dl>}
              <div className="dispatch-context-links"><Link to="/analytics/accidents">Open accident analysis <ArrowRight size={13} /></Link></div>
            </Card>

            <Card className="dispatch-severity-card">
              <PanelHeading title="3. Severity context" detail="Historical outcome context" action={<Badge className="route-demo-badge">{severityLoading ? "LOADING" : severityError ? "UNAVAILABLE" : severityMeta?.mode === "demo" ? "HISTORICAL" : "CONNECTED"}</Badge>} />
              {severityLoading && <p className="dispatch-source-state">Loading linked severity data…</p>}
              {severityError && <p className="dispatch-source-state source-error" role="alert">Severity analytics is unavailable: {severityError}</p>}
              <dl className="dispatch-site-facts">
                <div><dt>Fatality records in selected location group</dt><dd>{selectedLocation?.fatalities.toLocaleString() ?? "—"}</dd></div>
                <div><dt>Fatal or serious records of this crash type · Victoria</dt><dd>{severityForCrashType?.value.toLocaleString() ?? (selectedLocation ? "No matching type" : "—")}</dd></div>
                <div><dt>Severity of a new individual crash</dt><dd>Not available</dd></div>
              </dl>
              <div className="dispatch-data-caveat"><Info size={15} /><span>Crash-type totals are statewide context, not a site-level prediction.</span></div>
              <div className="dispatch-context-links"><Link to="/analytics/severity">Open severity analysis <ArrowRight size={13} /></Link></div>
            </Card>

            <Card className="dispatch-response-card">
              <PanelHeading title="4. Ambulance and hospital routes" detail="Two road legs from the selected historical crash cell." action={<Badge className="route-demo-badge">{routeLoading ? "ROUTING" : routeResults ? "ROUTES READY" : "PREVIEW"}</Badge>} />
              {coverageError && <p className="dispatch-source-state source-error" role="alert">Proposed ambulance sites unavailable: {coverageError}</p>}
              {displayStation ? <div className="dispatch-route-endpoint"><i className="dispatch-route-station" /><div><strong>{displayStation.name}</strong><small>{routeResults?.engine === "local" ? `Fastest of ${routeResults.graphStationCount} locally routable p=6 candidates (${routeResults.graphStationCount}/${routeResults.graphStationTotal} in graph) · ${displayStation.latitude.toFixed(5)}, ${displayStation.longitude.toFixed(5)}` : routeResults?.engine === "osrm" ? `Fastest estimated road time among ${recommendedSites.length} optimized p=6 proposals · ${displayStation.latitude.toFixed(5)}, ${displayStation.longitude.toFixed(5)}` : `Nearest selected p=6 proposal by straight-line distance · ${displayStation.latitude.toFixed(5)}, ${displayStation.longitude.toFixed(5)}`}</small></div></div> : <p className="dispatch-source-state">Loading the proposed p=6 ambulance sites…</p>}
              {displayHospital ? <div className="dispatch-route-endpoint"><i className="dispatch-route-hospital" /><div><strong>{displayHospital.name.split(" · ")[0]}</strong><small>{routeResults?.engine === "local" ? `Fastest graph route among ${hospitalCandidates.length} nearby public hospitals · emergency capability not verified` : routeResults?.engine === "osrm" ? `Fastest estimated road time among ${hospitalCandidates.length} nearby public hospitals · capability not verified` : "Nearest mapped public hospital by straight-line distance · emergency capability not verified"}</small></div></div> : hospitalsLoading ? <p className="dispatch-source-state">Loading Victoria public hospitals…</p> : <p className="dispatch-source-state source-error" role="alert">{hospitalsError || "No mapped Victoria public hospitals are available."}</p>}
              <div className="dispatch-route-algorithm" role="group" aria-label="Local road graph route algorithm"><span>LOCAL GRAPH</span><button type="button" aria-pressed={routeAlgorithm === "dijkstra"} className={routeAlgorithm === "dijkstra" ? "selected" : ""} onClick={() => setRouteAlgorithm("dijkstra")}>Dijkstra</button><button type="button" aria-pressed={routeAlgorithm === "astar"} className={routeAlgorithm === "astar" ? "selected" : ""} onClick={() => setRouteAlgorithm("astar")}>A*</button></div>
              <label className="dispatch-route-consent"><input type="checkbox" checked={routeConsent} onChange={(event) => setRouteConsent(event.target.checked)} /><span>Allow the statewide router if this location is outside the local graph. Coordinates are shared with that service.</span></label>
              {!routerBase && routeConsent && <p className="dispatch-source-state">Set `VITE_OSRM_BASE_URL` to enable the consented statewide fallback.</p>}
              {routeLoading && <p className="dispatch-source-state" role="status">Calculating both road routes…</p>}
              {routeError && <p className="dispatch-source-state source-error" role="alert">{routeError}</p>}
              {routeResults && <div className="dispatch-route-results" role="status">
                <div><span><i className="dispatch-route-line-ambulance" />AMBULANCE DISPATCH · {routeResults.engine === "local" ? routeResults.algorithm?.toUpperCase() : "OSRM"}</span><strong>{formatRouteDistance(routeResults.ambulanceToCrash.distance)} · {formatRouteDuration(routeResults.ambulanceToCrash.duration)}</strong><small>{routeResults.station.name}</small></div>
                <div><span><i className="dispatch-route-line-hospital" />HOSPITAL TRANSPORT · {routeResults.engine === "local" ? routeResults.algorithm?.toUpperCase() : "OSRM"}</span><strong>{formatRouteDistance(routeResults.crashToHospital.distance)} · {formatRouteDuration(routeResults.crashToHospital.duration)}</strong><small>{routeResults.hospital.name.split(" · ")[0]}</small></div>
                <div className="dispatch-route-total"><span>COMPLETE JOURNEY</span><strong>{formatRouteDistance(totalRouteDistance)} · {formatRouteDuration(totalRouteDuration)}</strong><small>Estimated dispatch and transport legs combined</small></div>
              </div>}
              {routeResults?.comparisons && <div className="dispatch-algorithm-comparison" aria-label="Dijkstra and A star route comparison"><strong>Dijkstra vs A* · same local route graph</strong><div><span>Algorithm</span><span>Total distance</span><span>Travel time</span><span>Search time</span></div>{(["dijkstra", "astar"] as const).map((algorithm) => <div key={algorithm} className={routeAlgorithm === algorithm ? "active" : ""}><span>{algorithm === "astar" ? "A*" : "Dijkstra"}</span><span>{formatRouteDistance(routeResults.comparisons![algorithm].distance)}</span><span>{formatRouteDuration(routeResults.comparisons![algorithm].duration)}</span><span>{routeResults.comparisons![algorithm].computationMs.toFixed(1)} ms</span></div>)}</div>}
              <details className="dispatch-method-details">
                <summary>Model details</summary>
                <p><strong>{coverageData?.sitingMethod.algorithm ?? "Capacitated p-median MILP"}</strong> · {coverageData?.sitingMethod.selectedScenario ?? "Capacitated (p=6)"} · {coverageData?.summary.candidateSiteCount ?? "—"} candidate sites · {coverageData?.summary.demandZoneCount ?? "—"} demand zones.</p>
                <p>Zone assignments and raw objective values are absent. This route view selects the fastest routable p=6 site. Local routes use the Melbourne graph (650 m snap); statewide fallback requires consent.</p>
                {coverageData?.sitingMethod.scenarios.length ? <div className="dispatch-scenario-table-wrap"><table className="dispatch-scenario-table"><thead><tr><th>Scenario</th><th>Sites</th><th>Weighted response</th><th>Demand ≤10 min</th><th>Capacity use</th></tr></thead><tbody>{coverageData.sitingMethod.scenarios.map((scenario) => <tr key={scenario.name} className={scenario.name === coverageData.sitingMethod.selectedScenario ? "selected" : ""}><td>{scenario.name}</td><td>{scenario.sitesOpened}</td><td>{scenario.weightedResponseMinutes == null ? "—" : `${scenario.weightedResponseMinutes.toFixed(2)} min`}</td><td>{scenario.demandWithinTenMinutesPercent == null ? "—" : `${scenario.demandWithinTenMinutesPercent.toFixed(1)}%`}</td><td>{scenario.maximumCapacityUtilizationPercent == null ? "Unconstrained" : `${scenario.maximumCapacityUtilizationPercent.toFixed(1)}%`}</td></tr>)}</tbody></table></div> : null}
                <p>Public-hospital capability and availability are not supplied.</p>
              </details>
              <div className="dispatch-hospital-source"><a href="https://services5.arcgis.com/OvOcYIrJnM97ABBA/ArcGIS/rest/services/Declared_Public_Hospitals/FeatureServer/0" target="_blank" rel="noreferrer">Public-hospital points · Australian Government Department of Health</a></div>
            </Card>
          </div>
        </div>
      </>}
    </DataState>
  </>;
}

export function CommunityReportsPage() {
  const [location, setLocation] = useState("");
  const [selectedCoordinates, setSelectedCoordinates] = useState<[number, number] | null>(null);
  const [submitted, setSubmitted] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [pinMessage, setPinMessage] = useState("");

  const pinCurrentLocation = () => {
    if (!navigator.geolocation) {
      setPinMessage("Location access is unavailable. Click the map to place a pin.");
      return;
    }
    setPinMessage("Finding your location…");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const pin: [number, number] = [coords.latitude, coords.longitude];
        setSelectedCoordinates(pin);
        setLocation(`${pin[0].toFixed(5)}, ${pin[1].toFixed(5)}`);
        setPinMessage("Location pinned. Click the map to adjust.");
      },
      () => setPinMessage("Could not read your location. Allow location access or click the map."),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 },
    );
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    const body: CommunityReportInput = {
      location: String(formData.get("location")),
      occurredAt: String(formData.get("occurredAt")),
      incidentType: String(formData.get("incidentType")),
      roadUsers: formData.getAll("roadUsers").map(String),
      description: String(formData.get("description")),
      website: String(formData.get("website") ?? ""),
      ...(selectedCoordinates ? { latitude: selectedCoordinates[0], longitude: selectedCoordinates[1] } : {}),
    };
    setSubmitting(true);
    setSubmitted(null);
    setFormError(null);
    try {
      const result = await roadlensApi.submitReport(body);
      const notice = result.meta.mode === "demo" ? " · Local preview; not stored" : " · Stored, not verified";
      setSubmitted(`${result.data.id} · ${result.data.status}${notice}`);
      form.reset();
      setLocation("");
      setSelectedCoordinates(null);
      setPinMessage("");
    } catch (reason) {
      setFormError(reason instanceof Error ? reason.message : "The report service is unavailable.");
    } finally {
      setSubmitting(false);
    }
  };

  return <div className="redesign-landing public-report-page">
    <PublicHeader />
    <main className="public-report-main">
      <PageTitle eyebrow="COMMUNITY DATA" title="Report a crash." detail="Add a location and a few details." action={<Badge className="page-count-badge">VICTORIA</Badge>} />
      <div className="report-disclaimer"><ShieldCheck size={17} /><div><strong>Reports are unverified and do not trigger dispatch.</strong><span>Leave out names and private details. Contact emergency services directly for urgent help.</span></div></div>

      <div className="report-layout">
        <Card className="report-form-card">
          <PanelHeading title="Crash details" detail="* Required" />
          <form className="report-form" onSubmit={submit}>
            <label className="report-honeypot" aria-hidden="true">Website<input name="website" tabIndex={-1} autoComplete="off" /></label>
            <label className="form-field"><span>INCIDENT LOCATION *</span><input name="location" required maxLength={200} value={location} onChange={(event) => setLocation(event.target.value)} placeholder="Road, landmark, or pinned coordinates" /></label>

            <div className="report-location-picker">
              <div className="report-location-picker-head"><strong>Pin the crash location</strong><span>Click the map or use your device location</span></div>
              <div className="report-map-toolbar">
                <Button type="button" variant="secondary" size="sm" icon={<MapPin size={14} />} onClick={pinCurrentLocation}>Use my location</Button>
                {selectedCoordinates && <Button type="button" variant="ghost" size="sm" icon={<X size={13} />} onClick={() => { const pinLabel = `${selectedCoordinates[0].toFixed(5)}, ${selectedCoordinates[1].toFixed(5)}`; setSelectedCoordinates(null); if (location === pinLabel) setLocation(""); setPinMessage("Pin removed."); }}>Clear pin</Button>}
              </div>
              <div className="report-location-map"><VictoriaMap points={[]} onMapChoose={(latitude, longitude) => { setSelectedCoordinates([latitude, longitude]); setLocation(`${latitude.toFixed(5)}, ${longitude.toFixed(5)}`); setPinMessage("Location pinned on the map."); }} chosenCoordinate={selectedCoordinates} sourceLabel="VICTORIA LOCATION PIN" /></div>
              {pinMessage && <small className="report-pin-message" role="status">{pinMessage}</small>}
              {selectedCoordinates && <small className="report-pin-coordinates">Pinned · {selectedCoordinates[0].toFixed(5)}, {selectedCoordinates[1].toFixed(5)}</small>}
            </div>

            <div className="form-row">
              <label className="form-field"><span>DATE AND TIME *</span><input type="datetime-local" name="occurredAt" required /></label>
              <label className="form-field"><span>INCIDENT TYPE *</span><select name="incidentType" required defaultValue=""><option value="" disabled>Select type</option><option>Collision</option><option>Pedestrian incident</option><option>Motorcycle incident</option><option>Single-vehicle incident</option><option>Other road incident</option></select></label>
            </div>
            <fieldset className="form-field"><legend>ROAD USERS</legend><div className="checkbox-group">{["Pedestrian", "Motorcyclist", "Cyclist", "Passenger", "Driver"].map((roadUser) => <label key={roadUser}><input type="checkbox" name="roadUsers" value={roadUser} /><span>{roadUser}</span></label>)}</div></fieldset>
            <label className="form-field"><span>DESCRIPTION *</span><textarea name="description" rows={3} required maxLength={800} placeholder="Briefly describe what happened. Leave out names and private details." /></label>
            <div className="report-data-note"><Info size={14} /><span>We store the report and map pin for data collection. No contact details are collected.</span></div>
            <label className="privacy-consent"><input type="checkbox" required /><span>I agree that this report may be reviewed for road-safety analysis.</span></label>
            <Button type="submit" disabled={submitting} icon={submitting ? <RefreshCw size={14} className="spin" /> : <ArrowRight size={15} />}>{submitting ? "Saving…" : "Submit report"}</Button>
            {submitted && <div className="success-message"><Check size={15} /><span><strong>Report received.</strong> {submitted}</span></div>}
            {formError && <p className="form-error" role="alert">{formError}</p>}
          </form>
        </Card>

        <div className="report-side">
          <Card className="report-status-card"><PanelHeading title="What we collect" detail="For review and analysis" /><ul className="report-collect-list"><li>Location or map pin</li><li>Incident time and type</li><li>Road users involved</li><li>Short description</li></ul></Card>
          <Card className="report-explainer"><span className="explainer-icon"><Info size={16} /></span><strong>Report status</strong><ol><li><span>1</span><div><b>Collected</b><small>Stored in the RoadLens database.</small></div></li><li><span>2</span><div><b>Unverified</b><small>Not an official crash record.</small></div></li><li><span>3</span><div><b>No dispatch</b><small>This form does not alert responders.</small></div></li></ol></Card>
        </div>
      </div>
    </main>
  </div>;
}

export function SettingsPage() {
  const { period, search, setPeriod, setSearch } = useOutletContext<AnalyticsContext>();
  const { user } = useAuth();
  const periodNames: Record<Period, string> = {
    "30d": "Last 30 days",
    "90d": "Last 90 days",
    "12m": "Last 12 months",
    all: "All available data",
  };

  return <>
    <PageTitle eyebrow="WORKSPACE PREFERENCES" title="Dashboard settings." detail="Set the date range and location filter." action={<Badge className="page-count-badge">SESSION SETTINGS</Badge>} />
    <div className="settings-layout">
      <Card className="settings-card settings-primary-card">
        <PanelHeading title="Dashboard preferences" detail="Changes apply immediately to the analytics workspace." />
        <div className="settings-fields">
          <label className="form-field">
            <span>REPORTING WINDOW</span>
            <select value={period} onChange={(event) => setPeriod(event.target.value as Period)} disabled={isDemoMode}>
              <option value="30d">Last 30 days</option>
              <option value="90d">Last 90 days</option>
              <option value="12m">Last 12 months</option>
              <option value="all">All available data</option>
            </select>
            <small>{isDemoMode ? "The local dataset shows all available records from 2012–2026." : "Updates the time filter used by analytics tabs."}</small>
          </label>
          <label className="form-field">
            <span>LOCATION SEARCH</span>
            <div className="settings-search-wrap"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search a road, area, or crash-type group" /><button type="button" onClick={() => setSearch("")} disabled={!search} aria-label="Clear location search"><X size={15} /></button></div>
            <small>Filters matching locations on the overview and hotspot map.</small>
          </label>
        </div>
        <div className="settings-current"><span className="settings-current-icon"><Clock3 size={17} /></span><div><strong>{isDemoMode ? "All records · 2012–2026" : periodNames[period]}</strong><small>Historical record window</small></div><Badge className={isDemoMode ? "demo-badge" : "live-data-badge"}><span />{isDemoMode ? "LOCAL DATA" : "CONNECTED"}</Badge></div>
      </Card>
      <div className="settings-side-column">
        <Card className="settings-card">
          <PanelHeading title="Your workspace" detail="Signed-in account" />
          <div className="settings-profile"><span className="settings-avatar">{user?.name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</span><div><strong>{user?.name}</strong><small>{user?.email}</small></div></div>
          <div className="settings-readonly-row"><span>Workspace</span><strong>Victoria Road Safety · historical records</strong></div>
          <div className="settings-readonly-row"><span>Account access</span><strong>Authenticated</strong></div>
        </Card>
        <Card className="settings-card settings-source-card">
          <span className="settings-source-icon"><Activity size={17} /></span>
          <strong>Data source</strong>
          <p>{isDemoMode ? "This workspace uses the supplied Victoria historical snapshot." : "Analytics are connected to the configured RoadLens service."}</p>
          <small>{isDemoMode ? "Historical records are not live data." : "Coverage depends on the connected service."}</small>
        </Card>
      </div>
    </div>
  </>;
}
