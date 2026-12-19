import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ComposedChart, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Activity, ArrowDownRight, ArrowRight, ArrowUpRight, Check, CircleHelp, Clock3, Info, MapPin, Maximize2, Minus, RefreshCw, Search, ShieldCheck, X } from "lucide-react";
import { isDemoMode, roadlensApi } from "../api/client";
import { useRoadlensData } from "../hooks/useRoadlensData";
import type { AnalyticsContext } from "../layouts/AnalyticsLayout";
import { useAuth } from "../auth/AuthContext";
import { VictoriaMap } from "../components/VictoriaMap";
import { DetailPopup } from "../components/DetailPopup";
import { MetricExplorerPopup } from "../components/MetricExplorerPopup";
import { PublicHeader } from "../components/PublicHeader";
import { Badge, Button, Card, DataState, PanelHeading } from "../components/ui";
import type { AnalysisData, CommunityReportInput, Hotspot, Metric, Period, RiskLevel, TrendPoint } from "../types/analytics";

const COLORS = ["#dc2626", "#f59e0b", "#2563eb", "#16a34a", "#8b5cf6", "#64748b"];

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
    <span>{mode === "live" ? "Connected data · check coverage." : "Kenya Ma3Route records · Nairobi map focus · not live."}</span>{updatedAt && <small className="mode-timestamp">THROUGH · {updatedAt}</small>}</div>;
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

function annualTrendForPeriod(trend: TrendPoint[]) {
  return trend;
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
      <span><strong>Map details</strong><small>{demo ? "NAIROBI CRASH RECORDS" : "LOCATION INSIGHT"}</small></span>
      <button type="button" className="map-window-toggle" aria-label={`${minimized ? "Restore" : "Minimize"} map details`} aria-expanded={!minimized} title={minimized ? "Restore map details" : "Minimize map details"} onClick={() => setMinimized((value) => !value)}>
        <span className="map-window-live"><i />{minimized ? "MINIMIZED" : "OPEN"}</span>
        {minimized ? <Maximize2 size={14} /> : <Minus size={15} />}
      </button>
    </div>
    <div className="map-window-content" hidden={minimized}>{point ? <>
      <div className="map-window-title-row"><h3>{point.name}</h3><Badge className={`risk-badge risk-badge-${point.level}`}>{clusterLevelLabel(point.level)}</Badge></div>
      <p className="map-window-summary">{point.summary ?? "Historical location cell · 0.01° bin."}</p>
      <div className="map-window-stats">
        <div><strong>{point.incidents.toLocaleString()}</strong><span>CODED OBSERVATIONS</span></div>
        <div><strong>{(point.fatalityMentions ?? 0).toLocaleString()}</strong><span>FATALITY TERM FLAGS</span></div>
        <div><strong>{point.mainCrashType}</strong><span>REPORT TAG</span></div>
      </div>
      {link && <Link to="/analytics/hotspots" className="map-window-link">View all locations <ArrowRight size={13} /></Link>}
    </> : <div className="map-window-empty"><strong>No location in view</strong><span>Adjust the filters to show crash report locations.</span></div>}</div>
  </aside>;
}

export function OverviewPage() {
  const { period, search } = useOutletContext<AnalyticsContext>();
  const { data, meta, loading, error, reload } = useRoadlensData((signal) => roadlensApi.overview(period, isDemoMode ? undefined : search, signal), [period, search]);
  const annualTrend = useMemo(() => annualTrendForPeriod(data?.annualTrend ?? []), [data?.annualTrend]);
  const [riskFilter, setRiskFilter] = useState<RiskLevel | "all">("all");
  const [crashTypeFilter, setCrashTypeFilter] = useState("all");
  const [tagFilter, setTagFilter] = useState<"all" | "fatality">("all");
  const [selected, setSelected] = useState<Hotspot | null>(null);
  const [detail, setDetail] = useState<AnalyticsDetail | null>(null);
  const [detailMinimized, setDetailMinimized] = useState(false);
  const [metricExplorer, setMetricExplorer] = useState<Metric | null>(null);
  const [explorerMinimized, setExplorerMinimized] = useState(false);
  const detailCloseRef = useRef<HTMLButtonElement | null>(null);
  const visiblePoints = useMemo(() => (data?.hotspots ?? []).filter((point) => (riskFilter === "all" || point.level === riskFilter) && (crashTypeFilter === "all" || point.mainCrashType === crashTypeFilter) && (tagFilter === "all" || (point.fatalityMentions ?? 0) > 0) && (!search.trim() || `${point.name} ${point.mainCrashType}`.toLowerCase().includes(search.trim().toLowerCase()))), [data, riskFilter, crashTypeFilter, tagFilter, search]);
  const visibleSelected = visiblePoints.find((point) => point.id === selected?.id) ?? null;
  const mapPoint = visibleSelected ?? visiblePoints[0] ?? null;
  const periodLabel = meta?.mode === "demo"
    ? period === "all" ? "Kenya Ma3Route dataset · Nairobi map focus" : `${({ "30d": "2012–2015", "90d": "2016–2019", "12m": "2020–2023", all: "All available data" } satisfies Record<Period, string>)[period]} · historical records`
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
    if (/linked ma3route reports|hotspot/iu.test(metric.label)) {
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
      note: meta?.mode === "demo" ? "This value is calculated from the supplied Kenya Ma3Route crash report records." : "This indicator reflects the data returned by the connected analytics service.",
    });
  };
  return <>
    <PageTitle eyebrow="ROAD SAFETY · NAIROBI" title="Crash report overview" detail={`Kenya Ma3Route records · map centered on Nairobi · ${periodLabel}.`} action={<div className="overview-page-actions"><Link className="button button-primary" to="/analytics/emergency"><MapPin size={14} />Explore a crash site</Link><Button variant="secondary" icon={<RefreshCw size={14} />} onClick={reload}>Refresh</Button></div>} />
    <DataState loading={loading} error={error} retry={reload} title="No overview data available" detail="The analytics service has not returned overview results yet.">
      {data && <>
        <DemoNote mode={meta?.mode} />
        <div className="metric-grid">{data.metrics.map((metric, index) => <MetricTile key={metric.label} {...metric} index={index} onOpen={() => openMetricDetail(metric)} />)}</div>
        <div className="overview-grid overview-grid-top">
          <InteractiveAnalyticsCard className="chart-panel trend-panel-large" label="Ma3Route report counts by year chart" onOpen={() => {
            const total = annualTrend.reduce((sum, point) => sum + point.accidents, 0);
            const peak = annualTrend.reduce<(typeof annualTrend)[number] | null>((current, point) => !current || point.accidents > current.accidents ? point : current, null);
            showDetail({
              title: period === "all" ? "Ma3Route report counts by year" : "Report counts in selected period",
              description: period === "all" ? "Annual sums of the source n_crash_reports field." : "Sum of source report counts in the selected year range.",
              entries: [
                { label: "Linked report counts", value: total.toLocaleString() },
                { label: period === "all" ? "Years shown" : "Period shown", value: annualTrend.length.toLocaleString() },
                { label: period === "all" ? "First year" : "Selected range", value: annualTrend[0]?.label ?? "—" },
                { label: "Most reports", value: peak ? `${peak.label} · ${peak.accidents.toLocaleString()}` : "No annual records" },
              ],
              note: meta?.mode === "demo" ? "These annual counts are calculated from the supplied Kenya Ma3Route crash report records." : "These are records returned by the connected service; coverage can vary by place and time.",
            });
          }}>
            <PanelHeading title={period === "all" ? "Report counts by year" : "Report counts in selected period"} detail={period === "all" ? "Complete calendar years" : "Selected year range"} action={<span className="chart-period-label">{annualTrend.length ? `${annualTrend[0].label} — ${annualTrend.at(-1)?.label}` : "NO TREND DATA"}
              <span>·</span> {meta?.mode === "demo" ? "NAIROBI DATA" : "SERVICE"}</span>} />
            <div className="chart-area chart-tall">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart accessibilityLayer data={annualTrend} onClick={(chartState, event) => {
                  if (typeof chartState.activeTooltipIndex !== "number") return;
                  const point = annualTrend[chartState.activeTooltipIndex];
                  if (!point) return;
                  event.stopPropagation();
                  showDetail({
                    title: point.label,
                    description: `Ma3Route report totals in ${point.label}.`,
                    entries: [
                      { label: "Linked report counts", value: point.accidents.toLocaleString() },
                      { label: "Coded observations", value: (point.observations ?? point.accidents).toLocaleString() },
                    ],
                    note: meta?.mode === "demo" ? "Annual values are calculated from the supplied Kenya Ma3Route records." : "Annual values reflect records returned by the connected service.",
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
                  <Area type="monotone" dataKey="accidents" name="Linked report counts" stroke="#2563eb" strokeWidth={2.3} fill="url(#trendFill)" activeDot={{ r: 5, strokeWidth: 2, stroke: "#fff" }} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <div className="chart-legend">
              <span>
                <i className="legend-line legend-blue" />Linked Ma3Route report counts</span>
                <span>{meta?.mode === "demo" ? "Source: Ma3Route Kenya records" : "Source: connected service"}</span>
                </div>
          </InteractiveAnalyticsCard>

          <InteractiveAnalyticsCard className="chart-panel weekday-panel" label="Ma3Route report counts by weekday chart" onOpen={() => {
            const total = data.weekdayDistribution.reduce((sum, point) => sum + point.value, 0);
            const peak = data.weekdayDistribution.reduce<(typeof data.weekdayDistribution)[number] | null>((current, point) => !current || point.value > current.value ? point : current, null);
            const weekendTotal = data.weekdayDistribution.filter((point) => /^(sat|sun)/i.test(point.name)).reduce((sum, point) => sum + point.value, 0);
            showDetail({
              title: "Report counts by weekday",
              description: "Reported records grouped by weekday across the selected reporting period.",
              entries: [
                { label: "Tag rows represented", value: total.toLocaleString() },
                { label: "Highest day", value: peak ? `${peak.name} · ${peak.value.toLocaleString()}` : "No weekday records" },
                { label: "Weekend records", value: weekendTotal.toLocaleString() },
              ],
              note: "The day-of-week grouping shows when records occurred. It does not account for differences in traffic volume.",
            });
          }}>
            <PanelHeading title="Report counts by weekday" detail="Source report counts across the week" action={<span className="panel-icon">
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
                      entries: [{ label: "Linked report counts", value: point.value.toLocaleString() }],
                      note: "These are historical counts, not a measure of crash risk per trip or per road user.",
                    });
                  }} margin={{ top: 10, right: 8, left: -23, bottom: 0 }}>
                    <CartesianGrid stroke="#edf1f5" vertical={false} />
                    <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 12 }} dy={8} />
                    <YAxis axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 12 }} />
                    <Tooltip contentStyle={{ border: "1px solid #e2e8f0", borderRadius: 9, fontSize: 14 }} />
                    <Bar dataKey="value" name="Linked report counts" fill="#89a9dd" radius={[4, 4, 0, 0]} maxBarSize={26} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
          </InteractiveAnalyticsCard>
        </div>

        <div className="overview-grid overview-grid-bottom">
          <InteractiveAnalyticsCard className="chart-panel map-panel-analytics" label="Past crash locations map" onOpen={() => showDetail({
            title: "Past crash locations",
              description: "Ma3Route location groups displayed with the active filters.",
            entries: [
              { label: "Locations shown", value: visiblePoints.length.toLocaleString() },
              { label: "Observation count band", value: riskFilter === "all" ? "All groups" : clusterLevelLabel(riskFilter) },
              { label: "Report-tag filter", value: crashTypeFilter === "all" ? "All tags" : crashTypeFilter },
              ...(mapPoint ? [{ label: "Selected location", value: mapPoint.name }, { label: "Coded observations", value: mapPoint.incidents.toLocaleString() }, { label: "Linked report count", value: (mapPoint.reports ?? mapPoint.incidents).toLocaleString() }] : []),
            ],
            note: "Filters use observation count, report tag, and text flags. A fatality term is not a verified fatality outcome.",
          })}>
            <PanelHeading title="Crash report locations" detail="Select a cell for details" action={<Link className="button button-ghost button-sm" to="/analytics/hotspots">Open map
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
                <span>REPORT TAG</span>
                <select value={crashTypeFilter} onChange={(event) => { setCrashTypeFilter(event.target.value); setSelected(null); }}>
                  <option value="all">All tags</option>{Array.from(new Set(data.hotspots.map((point) => point.mainCrashType))).map((type) => <option key={type}>{type}</option>)}
                </select>
              </label>
                <label>
                <span>TEXT FLAG</span>
                <select value={tagFilter} onChange={(event) => { setTagFilter(event.target.value as "all" | "fatality"); setSelected(null); }}>
                  <option value="all">All cells</option><option value="fatality">Fatality terms present</option>
                </select>
              </label>
            </div>
            <div className="overview-map">
              <VictoriaMap points={visiblePoints} onSelect={setSelected} selectedId={mapPoint?.id} compact center={[-1.286, 36.817]} zoom={9} sourceLabel={meta?.mode === "demo" ? "NAIROBI · MA3ROUTE RECORDS" : "BACKEND LOCATIONS"} />{visiblePoints.length === 0 &&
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
            <InteractiveAnalyticsCard className="chart-panel severity-panel" label="Narrative text flag breakdown" onOpen={() => {
              const total = data.severityDistribution.reduce((sum, item) => sum + item.value, 0);
              const largest = data.severityDistribution.reduce<(typeof data.severityDistribution)[number] | null>((current, item) => !current || item.value > current.value ? item : current, null);
              showDetail({
                title: "Narrative text flags",
                description: "Rows tagged by terms in the Ma3Route report text. A row can have more than one tag.",
                entries: [
                  { label: "Tag rows represented", value: total.toLocaleString() },
                  { label: "Most frequent tag", value: largest ? `${largest.name} · ${largest.value.toLocaleString()}` : "No tag data" },
                  ...data.severityDistribution.map((item) => ({ label: item.name, value: item.value.toLocaleString() })),
                ],
                note: meta?.mode === "demo" ? "Text tags are not verified casualty outcomes, severity classes, or mutually exclusive categories." : "Categories and counts reflect the records returned by the connected service.",
              });
            }}>
              <PanelHeading title="Narrative text flags" detail="Overlapping tags found in report text" />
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
                      description: "Coded observations containing this narrative text flag.",
                      entries: [
                        { label: "Records", value: item.value.toLocaleString() },
                        { label: "Share of all tag rows", value: `${total ? Math.round(item.value / total * 1000) / 10 : 0}%` },
                      ],
                      note: "Text tags can overlap and are not verified casualty outcomes.",
                    });
                  }}>
                    <Pie data={data.severityDistribution} dataKey="value" nameKey="name" innerRadius="68%" outerRadius="92%" paddingAngle={3} stroke="none">{data.severityDistribution.map((item, index) => <Cell key={item.name} fill={item.color ?? COLORS[index % COLORS.length]} />)}</Pie>
                    <Tooltip contentStyle={{ borderRadius: 8, fontSize: 14 }} /></PieChart>
                </ResponsiveContainer>
                <div className="donut-center">
                  <strong>{data.severityDistribution.reduce((sum, item) => sum + item.value, 0).toLocaleString()}</strong>
                  <span>TAG ROWS</span>
                </div>
              </div>

              <div className="severity-legend">{data.severityDistribution.map((item, index) =>
                <button type="button" key={item.name} onClick={(event) => { event.stopPropagation();
                  const total = data.severityDistribution.reduce((sum, category) => sum + category.value, 0);
                  showDetail({
                    title: item.name,
                    description: "Coded observations containing this narrative text flag.",
                    entries: [
                      { label: "Records", value: item.value.toLocaleString() },
                      { label: "Share of all tag rows", value: `${total ? Math.round(item.value / total * 1000) / 10 : 0}%` },
                    ],
                    note: "Text tags can overlap and are not verified casualty outcomes.",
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
                title: "Report tags",
                description: "Counts of coded observations carrying each narrative text flag.",
                entries: [
                  { label: "Tag rows represented", value: total.toLocaleString() },
                  { label: "Largest group", value: largest ? `${largest.name} · ${largest.value.toLocaleString()}` : "No crash-type data" },
                  ...data.crashTypeDistribution.map((item) => ({ label: item.name, value: item.value.toLocaleString() })),
                ],
                note: "These are record counts; they do not adjust for traffic exposure or indicate cause.",
              });
            }}>
              <PanelHeading title="Report tags" detail="Narrative flags · categories can overlap" />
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
                    description: "Coded observations carrying this narrative text flag.",
                      entries: [
                        { label: "Records", value: item.value.toLocaleString() },
                        { label: "Share of all tag rows", value: `${total ? Math.round(item.value / total * 1000) / 10 : 0}%` },
                      ],
                      note: "Text tags can overlap and do not describe verified outcomes or causes.",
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
    {metricExplorer && data && <MetricExplorerPopup metric={metricExplorer} data={data} period={period} periodLabel={periodLabel} sourceLabel={meta?.mode === "demo" ? "Kenya Ma3Route dataset · Nairobi map focus" : "Connected analytics service"} closeRef={detailCloseRef} minimized={explorerMinimized} onMinimize={() => setExplorerMinimized(true)} onRestore={() => setExplorerMinimized(false)} onClose={() => { setExplorerMinimized(false); setMetricExplorer(null); }} />}
    {detail && <AnalyticsDetailPopup detail={detail} sourceLabel={meta?.mode === "demo" ? "Kenya Ma3Route dataset · Nairobi map focus" : "Connected analytics service"} closeRef={detailCloseRef} minimized={detailMinimized} onMinimize={() => setDetailMinimized(true)} onRestore={() => setDetailMinimized(false)} onClose={() => { setDetailMinimized(false); setDetail(null); }} />}
  </>;
}

export function AccidentAnalysisPage() {
  const { period, showDetail } = useOutletContext<AnalyticsContext>();
  const { data, loading, error, reload } = useRoadlensData((signal) => roadlensApi.analysis(period, signal), [period]);
  const [selectedYear, setSelectedYear] = useState("");
  const annualTrend = useMemo(() => annualTrendForPeriod(data?.annualTrend ?? []), [data?.annualTrend]);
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
    <PageTitle eyebrow="ACCIDENT ANALYTICS · NAIROBI" title="Crash report trends." detail="Ma3Route report counts by year, month, day, hour, and narrative tag." action={<Badge className="page-count-badge">2012–2023</Badge>} />
    <DataState loading={loading} error={error} retry={reload} title="No accident data" detail="Trend data is unavailable.">
      {data && <>
        <div className="analysis-stat-row">
          <div><span>ANNUAL TREND</span><strong>{annualWindow}</strong></div>
          <div><span>LINKED REPORT COUNTS</span><strong>{summary?.totalRecords ?? "—"}</strong></div>
          <div><span>PEAK 2-HOUR WINDOW</span><strong>{summary?.peakWindow ?? "—"}</strong></div>
          <div><span>WEEKEND SHARE</span><strong>{summary?.weekendShare ?? "—"}</strong></div>
        </div>
        <div className="analysis-chart-grid">
          <Card className="chart-panel wide-chart">
            <PanelHeading title={period === "all" ? "Report counts by year" : "Report counts in selected period"} detail={period === "all" ? "Complete calendar years" : "Selected year range"} />
            <div className="chart-area chart-xl"><ResponsiveContainer width="100%" height="100%">
              <LineChart accessibilityLayer data={annualTrend} onClick={(chartState, event) => {
                const index = chartState.activeTooltipIndex;
                if (typeof index !== "number") return;
                const point = annualTrend[index];
                if (!point) return;
                event.stopPropagation();
                showDetail({ title: point.label, description: `Linked Ma3Route report counts for ${point.label}.`, entries: [{ label: "Linked report counts", value: point.accidents.toLocaleString() }, { label: "Coded observations", value: (point.observations ?? 0).toLocaleString() }], note: "Report counts are source field totals, not independently verified crash or casualty counts." });
              }} margin={{ top: 14, right: 16, left: -12, bottom: 4 }}>
                <CartesianGrid stroke="#edf1f5" vertical={false} />
                <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 12 }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 12 }} />
                <Tooltip contentStyle={{ borderRadius: 8, fontSize: 13 }} />
                <Line type="monotone" dataKey="accidents" name="Linked report counts" stroke="#2563eb" strokeWidth={2.5} dot={{ fill: "#fff", stroke: "#2563eb", strokeWidth: 2, r: 3 }} activeDot={{ r: 5 }} />
              </LineChart>
            </ResponsiveContainer></div>
          </Card>
          {data.monthlyTrend?.length ? <Card className="chart-panel">
            <PanelHeading title="Ma3Route report counts by month" detail={period === "all" ? "Select a complete year" : "Monthly total in selected period"} action={period === "all" ? <label className="compact-select"><span>YEAR</span><select value={selectedYear} onChange={(event) => setSelectedYear(event.target.value)}>{availableYears.map((year) => <option key={year} value={year}>{year}</option>)}</select></label> : undefined} />
            <div className="chart-area chart-xl"><ResponsiveContainer width="100%" height="100%">
              <LineChart accessibilityLayer data={monthlyData} margin={{ top: 14, right: 10, left: -18, bottom: 4 }}>
                <CartesianGrid stroke="#edf1f5" vertical={false} />
                <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 11 }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 11 }} />
                <Tooltip contentStyle={{ borderRadius: 8, fontSize: 13 }} />
                <Line type="monotone" dataKey="accidents" name="Linked report counts" stroke="#0f9f87" strokeWidth={2.4} dot={{ fill: "#fff", stroke: "#0f9f87", strokeWidth: 2, r: 3 }} activeDot={{ r: 5 }} />
              </LineChart>
            </ResponsiveContainer></div>
          </Card> : null}
          <Card className="chart-panel">
            <PanelHeading title="Report counts by weekday" detail="Linked report counts" />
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
                <Area type="monotone" dataKey="accidents" name="Linked report counts" stroke="#2563eb" fill="url(#analysisHourFill)" strokeWidth={2.4} />
              </AreaChart>
            </ResponsiveContainer></div>
          </Card>
          <Card className="chart-panel wide-chart">
            <PanelHeading title="Narrative text tags" detail="Rows with each source tag · may overlap" />
            <div className="chart-area chart-xl"><ResponsiveContainer width="100%" height="100%">
              <BarChart accessibilityLayer data={data.roadTypeDistribution} layout="vertical" margin={{ top: 8, right: 18, left: 12, bottom: 4 }}>
                <CartesianGrid stroke="#edf1f5" horizontal={false} />
                <XAxis type="number" axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 11 }} />
                <YAxis type="category" dataKey="name" width={90} axisLine={false} tickLine={false} tick={{ fill: "#657284", fontSize: 11 }} />
                <Tooltip contentStyle={{ borderRadius: 8, fontSize: 13 }} />
                <Bar dataKey="value" name="Tagged observations" fill="#89a9dd" radius={[0, 4, 4, 0]} maxBarSize={22} />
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
  const hasPlacementOutputs = Boolean(data && (sites.length || data.recommendedFacilities.length || data.demandZones.length || scenarios.length));
  return <>
    <PageTitle eyebrow="NAIROBI · SERVICE PLANNING" title="Ambulance placement." detail="Candidate sites and demand coverage from connected Nairobi model outputs." action={<Badge className="page-count-badge">MODEL OUTPUTS</Badge>} />
    <DataState loading={loading} error={error} retry={reload} title="No placement outputs" detail="No candidate sites, demand zones, or Nairobi placement results have been supplied.">
      {data && (hasPlacementOutputs ? <>
        <div className="summary-tiles optimization-summary">
          <MetricTile label="Candidate sites" value={data.summary.candidateSiteCount} helper="Supplied Nairobi site set" index={0} />
          <MetricTile label="Proposed stations" value={data.recommendedFacilities.length} helper={data.sitingMethod.selectedScenario} index={1} />
          <MetricTile label="Demand zones" value={data.summary.demandZoneCount} helper="Supplied demand locations" index={2} />
          <MetricTile label="Weighted demand" value={data.summary.annualWeightedDemand.toLocaleString(undefined, { maximumFractionDigits: 1 })} helper="Source model units" index={3} />
        </div>
        <div className="optimization-layout">
          <Card className="optimization-map-card"><PanelHeading title="Candidate sites and demand" detail="Model locations supplied by the connected service" /><div className="optimization-map"><VictoriaMap points={[]} facilities={sites} demandZones={data.demandZones} center={[-1.286, 36.817]} zoom={9} sourceLabel="NAIROBI · MODEL OUTPUTS" /></div><div className="optimization-map-legend"><span><i className="optimization-dot" />Recommended</span><span><i className="optimization-dot optimization-dot-pmedian" />Candidate</span><span><i className="optimization-dot optimization-dot-demand" />Demand zone</span></div></Card>
          <div className="optimization-side">
            <Card className="chart-panel"><PanelHeading title="Weighted response estimate" detail="Minutes · lower is better" /><div className="chart-area chart-xl"><ResponsiveContainer width="100%" height="100%"><BarChart accessibilityLayer data={scenarios.filter((scenario) => scenario.weightedResponseMinutes != null)} margin={{ top: 12, right: 12, left: -8, bottom: 12 }}><CartesianGrid stroke="#edf1f5" vertical={false} /><XAxis dataKey="name" interval={0} angle={-12} textAnchor="end" height={52} axisLine={false} tickLine={false} tick={{ fill: "#718197", fontSize: 10 }} /><YAxis axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 11 }} unit=" min" /><Tooltip formatter={(value) => [`${Number(value).toFixed(2)} min`, "Weighted response"]} contentStyle={{ borderRadius: 8, fontSize: 12 }} /><Bar dataKey="weightedResponseMinutes" name="Weighted response" fill="#0f9f87" radius={[4, 4, 0, 0]} maxBarSize={38} /></BarChart></ResponsiveContainer></div></Card>
            <Card className="optimization-scenario-card"><PanelHeading title="Scenario comparison" detail={data.sitingMethod.algorithm} /><div className="optimization-table-wrap"><table className="optimization-scenario-table"><thead><tr><th>Scenario</th><th>Sites</th><th>≤10 min</th><th>Capacity</th></tr></thead><tbody>{scenarios.map((scenario) => <tr key={scenario.name}><td>{scenario.name}</td><td>{scenario.sitesOpened}</td><td>{scenario.demandWithinTenMinutesPercent == null ? "—" : `${scenario.demandWithinTenMinutesPercent.toFixed(1)}%`}</td><td>{scenario.maximumCapacityUtilizationPercent == null ? "Unconstrained" : `${scenario.maximumCapacityUtilizationPercent.toFixed(1)}%`}</td></tr>)}</tbody></table></div><div className="optimization-source-note"><Info size={13} />{data.sitingMethod.limitations}</div></Card>
          </div>
        </div>
      </> : <div className="optimization-layout"><Card className="optimization-map-card"><PanelHeading title="Nairobi crash report map" detail="Historical context for placement analysis" /><div className="optimization-map"><VictoriaMap points={[]} center={[-1.286, 36.817]} zoom={9} sourceLabel="NAIROBI · HISTORICAL REPORTS" /></div></Card><Card className="optimization-scenario-card"><PanelHeading title="Placement outputs" detail="Not supplied in current Nairobi files" /><div className="optimization-source-note"><Info size={14} />Candidate stations, demand zones, P-Median/MILP results, weighted distances, and coverage scores are not included in the supplied Kenya crash files. No station count or objective score is reported here.</div><div className="dispatch-context-links"><Link to="/analytics/hotspots">Review crash report locations <ArrowRight size={13} /></Link></div></Card></div>)}
    </DataState>
  </>;
}

export function HotspotsPage() {
  const { period, search } = useOutletContext<AnalyticsContext>();
  const { data, meta, loading, error, reload } = useRoadlensData((signal) => roadlensApi.hotspots(period, isDemoMode ? undefined : search, signal), [period, search]);
  const [selected, setSelected] = useState<Hotspot | null>(null);
  const [level, setLevel] = useState<RiskLevel | "all">("all");
  const [fatalityTermsOnly, setFatalityTermsOnly] = useState(false);
  const [mapLayer, setMapLayer] = useState<"uniform" | "count">("uniform");
  const points = useMemo(() => (data?.locations ?? []).filter((point) => (level === "all" || point.level === level) && (!fatalityTermsOnly || (point.fatalityMentions ?? 0) > 0) && (!search.trim() || `${point.name} ${point.mainCrashType}`.toLowerCase().includes(search.trim().toLowerCase()))), [data, level, fatalityTermsOnly, search]);
  const visibleSelected = points.find((point) => point.id === selected?.id) ?? null;
  const mapPoint = visibleSelected ?? points[0] ?? null;
  const identifiedHotspots = data?.identifiedHotspots ?? [];
  return <>
    <PageTitle eyebrow="GEOGRAPHICAL ANALYTICS · NAIROBI" title="Crash report locations." detail="Ma3Route observations grouped in 0.01° coordinate bins." action={<Badge className="page-count-badge">{points.length.toLocaleString()} BINS</Badge>} />
    <DataState loading={loading} error={error} retry={reload} title="No locations yet" detail="Location groups are unavailable.">
      {data && <>
        <div className="summary-tiles">{data.summary.map((metric, index) => <MetricTile key={metric.label} {...metric} index={index} />)}</div>
        <div className="hotspot-explorer">
          <Card className="hotspot-map-card">
            <PanelHeading title="Crash location map" detail="Select a cell" action={<div className="hotspot-filters"><label className="compact-select"><span>OBSERVATION COUNT</span><select value={level} onChange={(event) => { setLevel(event.target.value as RiskLevel | "all"); setSelected(null); }}><option value="all">All</option><option value="high">High</option><option value="moderate">Medium</option><option value="lower">Low</option></select></label><label className="compact-select"><span>TEXT FLAG</span><select value={fatalityTermsOnly ? "flagged" : "all"} onChange={(event) => { setFatalityTermsOnly(event.target.value === "flagged"); setSelected(null); }}><option value="all">All cells</option><option value="flagged">Fatality terms present</option></select></label></div>} />
            <div className="map-layer-switch" role="group" aria-label="Map marker size"><button type="button" aria-pressed={mapLayer === "uniform"} className={mapLayer === "uniform" ? "selected" : ""} onClick={() => setMapLayer("uniform")}>Same size</button><button type="button" aria-pressed={mapLayer === "count"} className={mapLayer === "count" ? "selected" : ""} onClick={() => setMapLayer("count")}>Scale by count</button></div>
            <div className="hotspot-large-map"><VictoriaMap points={points} onSelect={setSelected} selectedId={mapPoint?.id} scaleMarkers={mapLayer === "count"} center={mapPoint ? [mapPoint.latitude, mapPoint.longitude] : [-1.286, 36.817]} zoom={mapPoint ? 11 : 9} focusCoordinate={mapPoint ? [mapPoint.latitude, mapPoint.longitude] : null} focusZoom={11} sourceLabel="NAIROBI · MA3ROUTE LOCATION BINS" />{points.length === 0 && <div className="map-results-empty" role="status">No cells match these filters.</div>}<MapInsightWindow point={mapPoint} demo={meta?.mode === "demo"} /></div>
          <div className="map-panel-footer"><div className="risk-legend"><span><i className="risk-dot risk-high" />More observations</span><span><i className="risk-dot risk-moderate" />Mid-range count</span><span><i className="risk-dot risk-lower" />Fewer observations</span><span><Info size={12} />0.01° historical bin</span></div></div>
          </Card>
          <Card className="cluster-list-card"><PanelHeading title="Location bins" detail={`${points.length.toLocaleString()} in view`} /><div className="cluster-list" tabIndex={0} aria-label="Scrollable crash report locations">{points.length ? points.map((point) => <button type="button" key={point.id} onClick={() => setSelected(point)} className={`cluster-list-item ${mapPoint?.id === point.id ? "cluster-selected" : ""}`}><span className={`cluster-dot cluster-${point.level}`} /><span className="cluster-info"><strong>{point.name}</strong><small>{point.mainCrashType} · {point.incidents.toLocaleString()} observations</small></span><span className="cluster-count">{(point.reports ?? point.incidents).toLocaleString()}<small>reports</small></span></button>) : <div className="cluster-search-empty"><strong>No locations match.</strong><span>Adjust search or count.</span></div>}<div className="historical-warning"><Info size={14} />Report counts are not risk rates.</div></div></Card>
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
              <Bar xAxisId="count" dataKey="crashCount" name="Linked report counts" fill="#4f7db8" radius={[0, 4, 4, 0]} maxBarSize={20} />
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
    <PageTitle eyebrow="NAIROBI · REPORT ANALYTICS" title="Narrative text tags." detail="Counts of coded report rows carrying each text flag." action={<Badge className="page-count-badge">NOT CASUALTY DATA</Badge>} />
    <DataState loading={loading} error={error} retry={reload} title="No tag counts available" detail="Report text tag counts have not been returned yet.">
      {data && <>
        <DemoNote mode={meta?.mode} updatedAt={meta?.updatedAt} />
        <div className="analysis-chart-grid">
          <Card className="chart-panel wide-chart">
            <PanelHeading title="Rows by narrative tag" detail="Tags can overlap within a report" />
            <div className="chart-area chart-xl">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart accessibilityLayer data={data.byCrashType} layout="vertical" onClick={(chartState, event) => {
                  const index = chartState.activeTooltipIndex;
                  if (typeof index !== "number") return;
                  const point = data.byCrashType[index];
                  if (!point) return;
                  event.stopPropagation();
                  showDetail({ title: point.name, description: "Coded observation rows carrying this narrative text flag.", entries: [{ label: "Tagged observations", value: point.value.toLocaleString() }], note: "A text flag is not a verified injury or fatality outcome. Tags may overlap." });
                }} margin={{ top: 8, right: 20, left: 24, bottom: 4 }}>
                  <CartesianGrid stroke="#edf1f5" horizontal={false} />
                  <XAxis type="number" axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 12 }} />
                  <YAxis type="category" dataKey="name" axisLine={false} tickLine={false} tick={{ fill: "#657284", fontSize: 11 }} width={170} />
                  <Tooltip contentStyle={{ borderRadius: 8, fontSize: 14 }} />
                  <Bar dataKey="value" name="Tagged observations" fill="#d97733" radius={[0, 4, 4, 0]} barSize={15} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>
          <Card className="chart-panel">
            <PanelHeading title="Report counts by time of day" detail="Grouped into two-hour intervals" />
            <div className="chart-area chart-xl">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart accessibilityLayer data={data.byTime} margin={{ top: 12, right: 14, left: -12, bottom: 4 }}>
                  <CartesianGrid stroke="#edf1f5" vertical={false} />
                  <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 10 }} />
                  <YAxis axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 12 }} />
                  <Tooltip contentStyle={{ borderRadius: 8, fontSize: 14 }} />
                  <Area type="monotone" dataKey="accidents" name="Linked report counts" stroke="#2563eb" fill="#dbeafe" strokeWidth={2.4} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </Card>
        </div>
        <div className="method-limitation"><Info size={15} /><span>These are narrative tags derived from report text. The supplied Kenya crash files do not provide verified severity, injury, or fatality outcomes.</span></div>
      </>}
    </DataState>
  </>;
}

export function RiskFactorsPage() {
  const { period, showDetail } = useOutletContext<AnalyticsContext>();
  const { data, meta, loading, error, reload } = useRoadlensData((signal) => roadlensApi.riskFactors(period, signal), [period]);
  return <>
    <PageTitle eyebrow="NAIROBI · REPORT ANALYTICS" title="Narrative tag frequency." detail="Compare text flags across coded report rows." action={<Badge className="page-count-badge">DESCRIPTIVE</Badge>} />
    <DataState loading={loading} error={error} retry={reload} title="No related details available" detail="More crash records are needed to show patterns here.">
      {data && <>
        <DemoNote mode={meta?.mode} updatedAt={meta?.updatedAt} />
        <div className="risk-factors-layout">
          <Card className="factor-ranking-card">
            <PanelHeading title="Share of rows carrying each tag" detail="Coded observations · tags may overlap" action={<CircleHelp size={16} className="subtle-icon" />} />
            <div className="factor-list">{data.factors.map((item, index) => <div className="factor-row" key={item.factor}>
              <span className="factor-rank">{String(index + 1).padStart(2, "0")}</span>
              <span className="factor-name">{item.factor}<small>{item.direction}</small></span>
              <div className="factor-track"><span style={{ width: `${Math.min(100, item.importance * 100)}%` }} /></div>
              <strong>{(item.importance * 100).toFixed(1)}<small>%</small></strong>
            </div>)}</div>
            <div className="factor-source-note"><Info size={14} />Percentages are text tag frequency across observations. They are not model importance, per-trip risk, severity, or evidence of cause.</div>
          </Card>
          <div className="risk-side-col">
            <Card className="chart-panel">
              <PanelHeading title="Tag share" detail="Share of coded observations carrying each flag" />
              <div className="chart-area chart-medium">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart accessibilityLayer data={data.associations} layout="vertical" onClick={(chartState, event) => {
                    const index = chartState.activeTooltipIndex;
                    if (typeof index !== "number") return;
                    const point = data.associations[index];
                    if (!point) return;
                    event.stopPropagation();
                    showDetail({ title: point.name, description: "Share of coded observation rows carrying this narrative text flag.", entries: [{ label: "Share of observations", value: `${(point.value * 100).toFixed(1)}%` }, { label: "Narrative tag", value: point.name }], note: "This is a text flag, not an outcome, a risk rate, or a cause." });
                  }} margin={{ top: 8, right: 20, left: 20, bottom: 4 }}>
                    <CartesianGrid stroke="#edf1f5" horizontal={false} />
                    <XAxis type="number" domain={[0, 1]} tickFormatter={(value) => `${Math.round(value * 100)}%`} axisLine={false} tickLine={false} tick={{ fill: "#8491a0", fontSize: 11 }} />
                    <YAxis type="category" dataKey="name" axisLine={false} tickLine={false} tick={{ fill: "#657284", fontSize: 10 }} width={170} />
                    <Tooltip formatter={(value) => `${(Number(value) * 100).toFixed(1)}% of records`} contentStyle={{ borderRadius: 8, fontSize: 13 }} />
                    <Bar dataKey="value" name="Share of observations" fill="#7595c6" radius={[0, 4, 4, 0]} barSize={12} />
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
  return <>
    <PageTitle eyebrow="NAIROBI · RESPONSE PLANNING" title="Prediction and routing outputs." detail="Model and route results appear when Nairobi artifacts are connected." action={<Link className="button button-primary" to="/analytics/emergency"><MapPin size={14} />Explore crash reports</Link>} />
    <div className="dispatch-model-banner"><div className="prediction-icon"><Info size={20} /></div><div><strong>No Nairobi prediction results supplied.</strong><span>The Ma3Route files include historical report counts and narrative tags, but no trained Nairobi model evaluation or routing outputs.</span></div></div>
    <div className="dispatch-model-grid">
      <Card className="dispatch-flow-card"><PanelHeading title="Available data" detail="From supplied Kenya Ma3Route CSVs" /><ul><li>33,659 algorithm and manually coded observations.</li><li>Linked Ma3Route report counts and dates.</li><li>Coordinates grouped into 0.01° bins.</li><li>Overlapping narrative text flags.</li></ul></Card>
      <Card className="dispatch-limits-card"><PanelHeading title="Outputs not included" detail="No estimates shown" /><ul><li>Prediction scores or validated severity.</li><li>Ambulance stations and candidate placements.</li><li>Hospital transport distances and response times.</li><li>Road routes or algorithm comparisons.</li></ul><div className="dispatch-context-links"><Link to="/analytics/optimization">Placement analysis <ArrowRight size={13} /></Link></div></Card>
    </div>
  </>;
}

export function EmergencyResponsePage() {
  const { period, search } = useOutletContext<AnalyticsContext>();
  const { data, meta, loading, error, reload } = useRoadlensData(
    (signal) => roadlensApi.hotspots(period, isDemoMode ? undefined : search, signal),
    [period, search],
  );
  const locations = data?.locations ?? [];
  const [selectedId, setSelectedId] = useState("");
  const selected = locations.find((point) => point.id === selectedId) ?? locations[0] ?? null;

  useEffect(() => {
    if (!locations.length) {
      setSelectedId("");
      return;
    }
    if (!locations.some((point) => point.id === selectedId)) setSelectedId(locations[0].id);
  }, [locations, selectedId]);

  return <>
    <PageTitle eyebrow="NAIROBI · CRASH-SITE RESPONSE" title="Crash location explorer." detail="Select a historical report group to inspect its recorded details." action={<Badge className="page-count-badge">HISTORICAL</Badge>} />
    <div className="dispatch-usage-note"><Info size={15} /><span>Historical reports only. The supplied files contain no live dispatch, Nairobi ambulance stations, hospitals, or road-route results.</span></div>
    <DataState loading={loading} error={error} retry={reload} title="No Nairobi crash locations" detail="Location groups are unavailable in the current data source.">
      {data && <div className="dispatch-layout">
        <Card className="dispatch-map-card">
          <PanelHeading title="Ma3Route report map" detail="Select any point to view its grouped report data" />
          <div className="dispatch-map"><VictoriaMap points={locations} selectedId={selected?.id} showSelectedCrashPopup onSelect={(point) => setSelectedId(point.id)} center={[-1.286, 36.817]} zoom={9} sourceLabel="NAIROBI · MA3ROUTE HISTORICAL RECORDS" /></div>
          <div className="dispatch-map-foot"><span>{locations.length.toLocaleString()} mapped 0.01° report groups</span><span>Nairobi, Kenya</span></div>
        </Card>
        <div className="dispatch-side-column">
          <Card className="dispatch-site-card">
            <PanelHeading title="Selected report group" detail="Aggregated historical records" action={<Badge className="route-demo-badge">{meta?.mode === "demo" ? "MA3ROUTE" : "CONNECTED"}</Badge>} />
            {selected ? <>
              <label className="form-field"><span>LOCATION CELL</span><select aria-label="Select a Nairobi report location" value={selected.id} onChange={(event) => setSelectedId(event.target.value)}>{locations.map((point) => <option key={point.id} value={point.id}>{point.name} · {point.incidents.toLocaleString()} observations</option>)}</select></label>
              <dl className="dispatch-site-facts">
                <div><dt>Coded observations</dt><dd>{selected.incidents.toLocaleString()}</dd></div>
                <div><dt>Linked report count</dt><dd>{(selected.reports ?? selected.incidents).toLocaleString()}</dd></div>
                <div><dt>Most frequent text tag</dt><dd>{selected.mainCrashType}</dd></div>
                <div><dt>Rows with fatality terms</dt><dd>{(selected.fatalityMentions ?? 0).toLocaleString()}</dd></div>
                <div><dt>Recorded date range</dt><dd>{selected.earliestCrashDate ?? "—"} – {selected.latestCrashDate ?? "—"}</dd></div>
              </dl>
              <div className="dispatch-coordinate-help">Coordinates are a rounded 0.01° location bin, not an exact crash site. Text tags are not verified injury or fatality outcomes.</div>
            </> : <p className="dispatch-source-state">No report group selected.</p>}
          </Card>
          <Card className="dispatch-response-card">
            <PanelHeading title="Response and routing data" detail="Not included in this Nairobi snapshot" />
            <div className="dispatch-data-caveat"><Info size={15} /><span>Ambulance response times, hospital transport distance, station coverage, and Dijkstra/A* comparisons need Nairobi facility and road-network inputs. They are not estimated from these crash reports.</span></div>
          </Card>
        </div>
      </div>}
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
      <PageTitle eyebrow="COMMUNITY DATA" title="Report a crash." detail="Add a location and a few details." action={<Badge className="page-count-badge">NAIROBI</Badge>} />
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
              <div className="report-location-map"><VictoriaMap points={[]} onMapChoose={(latitude, longitude) => { setSelectedCoordinates([latitude, longitude]); setLocation(`${latitude.toFixed(5)}, ${longitude.toFixed(5)}`); setPinMessage("Location pinned on the map."); }} chosenCoordinate={selectedCoordinates} sourceLabel="NAIROBI LOCATION PIN" /></div>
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
    "30d": "2012–2015",
    "90d": "2016–2019",
    "12m": "2020–2023",
    all: "All years · 2012–2023",
  };

  return <>
    <PageTitle eyebrow="WORKSPACE PREFERENCES" title="Dashboard settings." detail="Set the date range and location filter." action={<Badge className="page-count-badge">SESSION SETTINGS</Badge>} />
    <div className="settings-layout">
      <Card className="settings-card settings-primary-card">
        <PanelHeading title="Dashboard preferences" detail="Changes apply immediately to the analytics workspace." />
        <div className="settings-fields">
          <label className="form-field">
            <span>REPORTING WINDOW</span>
            <select value={period} onChange={(event) => setPeriod(event.target.value as Period)}>
              <option value="30d">2012–2015</option>
              <option value="90d">2016–2019</option>
              <option value="12m">2020–2023</option>
              <option value="all">All years · 2012–2023</option>
            </select>
            <small>Filters the historical reporting window used by analytics tabs.</small>
          </label>
          <label className="form-field">
            <span>LOCATION SEARCH</span>
            <div className="settings-search-wrap"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search a road, area, or crash-type group" /><button type="button" onClick={() => setSearch("")} disabled={!search} aria-label="Clear location search"><X size={15} /></button></div>
            <small>Filters matching locations on the overview and hotspot map.</small>
          </label>
        </div>
        <div className="settings-current"><span className="settings-current-icon"><Clock3 size={17} /></span><div><strong>{periodNames[period]}</strong><small>Historical record window</small></div><Badge className={isDemoMode ? "demo-badge" : "live-data-badge"}><span />{isDemoMode ? "LOCAL DATA" : "CONNECTED"}</Badge></div>
      </Card>
      <div className="settings-side-column">
        <Card className="settings-card">
          <PanelHeading title="Your workspace" detail="Signed-in account" />
          <div className="settings-profile"><span className="settings-avatar">{user?.name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</span><div><strong>{user?.name}</strong><small>{user?.email}</small></div></div>
          <div className="settings-readonly-row"><span>Workspace</span><strong>Nairobi Road Safety · historical reports</strong></div>
          <div className="settings-readonly-row"><span>Account access</span><strong>Authenticated</strong></div>
        </Card>
        <Card className="settings-card settings-source-card">
          <span className="settings-source-icon"><Activity size={17} /></span>
          <strong>Data source</strong>
          <p>{isDemoMode ? "This workspace uses supplied Kenya Ma3Route historical records, with the map focused on Nairobi." : "Analytics are connected to the configured RoadLens service."}</p>
          <small>{isDemoMode ? "Historical records are not live data." : "Coverage depends on the connected service."}</small>
        </Card>
      </div>
    </div>
  </>;
}
