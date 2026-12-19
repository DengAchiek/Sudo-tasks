import { useEffect, useMemo, useState, type RefObject } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { BarChart3, Database, Download, Info, Minus, Printer, X } from "lucide-react";
import type { Metric, OverviewData, Period } from "../types/analytics";

type MetricKind = "accidents" | "injuries" | "fatalities" | "severity" | "hotspots";
type ExplorerView = "annual" | "monthly" | "severity" | "crashType" | "weekday" | "hotspots";

const CHART_COLORS = ["#24b8ad", "#f3ad48", "#7798dc", "#df6872", "#9b83da", "#73bc8e", "#5f9faf"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function metricKind(label: string): MetricKind | null {
  if (/crash|accident|records? recorded/iu.test(label)) return "accidents";
  if (/injur/iu.test(label)) return "injuries";
  if (/killed|fatalit/iu.test(label)) return "fatalities";
  if (/fatal or serious|severe/iu.test(label)) return "severity";
  if (/hotspot/iu.test(label)) return "hotspots";
  return null;
}

function metricTitle(kind: MetricKind, original: string) {
  if (kind === "accidents") return /ma3route/iu.test(original) ? "Linked report counts" : "Total accidents";
  if (kind === "injuries") return "People injured";
  if (kind === "fatalities") return "Fatalities";
  return original;
}

function formattedCount(value: number) {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value);
}

function AnimatedValue({ value, className = "" }: { value: string | number; className?: string }) {
  const raw = String(value);
  const match = raw.match(/^([^\d-]*)(-?[\d,]+(?:\.\d+)?)(.*)$/u);
  const target = match ? Number(match[2].replace(/,/gu, "")) : null;
  const decimals = match?.[2].split(".")[1]?.length ?? 0;
  const [shown, setShown] = useState(raw);

  useEffect(() => {
    if (target === null || !Number.isFinite(target)) {
      setShown(raw);
      return;
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(raw);
      return;
    }
    let frame = 0;
    const started = performance.now();
    const duration = 680;
    const animate = (now: number) => {
      const progress = Math.min(1, (now - started) / duration);
      const eased = 1 - (1 - progress) ** 3;
      const current = target * eased;
      const number = new Intl.NumberFormat(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(current);
      setShown(`${match?.[1] ?? ""}${number}${match?.[3] ?? ""}`);
      if (progress < 1) frame = window.requestAnimationFrame(animate);
    };
    frame = window.requestAnimationFrame(animate);
    return () => window.cancelAnimationFrame(frame);
  }, [raw, target, decimals]);

  return <span className={className}>{shown}</span>;
}

function toCsvCell(value: unknown) {
  const string = String(value ?? "");
  return `"${string.replace(/"/gu, '""')}"`;
}

export function MetricExplorerPopup({
  metric,
  data,
  period,
  periodLabel,
  sourceLabel,
  closeRef,
  minimized,
  onMinimize,
  onRestore,
  onClose,
}: {
  metric: Metric;
  data: OverviewData;
  period: Period;
  periodLabel: string;
  sourceLabel: string;
  closeRef: RefObject<HTMLButtonElement | null>;
  minimized: boolean;
  onMinimize: () => void;
  onRestore: () => void;
  onClose: () => void;
}) {
  const kind = metricKind(metric.label) ?? "accidents";
  const [view, setView] = useState<ExplorerView>(kind === "severity" ? "severity" : kind === "hotspots" ? "hotspots" : "annual");
  const annualRows = useMemo(() => {
    const metricField = kind === "injuries" ? "injuries" : kind === "fatalities" ? "fatalities" : "accidents";
    const rows = period === "all" ? data.annualTrend.filter((point) => point.label !== "2026") : data.annualTrend;
    if (period === "all") return rows.flatMap((point) => {
      const value = point[metricField];
      return typeof value === "number" ? [{ label: point.label, value }] : [];
    });
    const values = rows.flatMap((point) => typeof point[metricField] === "number" ? [point[metricField] as number] : []);
    return values.length ? [{ label: "Selected period", value: values.reduce((sum, value) => sum + value, 0) }] : [];
  }, [data.annualTrend, kind, period]);
  const yearOptions = useMemo(() => annualRows.map((point) => point.label).filter((label) => /^\d{4}$/u.test(label)), [annualRows]);
  const [fromYear, setFromYear] = useState(yearOptions[0] ?? "");
  const [toYear, setToYear] = useState(yearOptions.at(-1) ?? "");
  const [monthYear, setMonthYear] = useState(yearOptions.at(-1) ?? "");
  const allViews = useMemo(() => {
    if (kind === "accidents") return ["annual", ...(data.monthlyTrend?.length ? ["monthly"] : []), "severity", "crashType", "weekday"] as ExplorerView[];
    if (kind === "severity") return ["severity", "crashType"] as ExplorerView[];
    if (kind === "hotspots") return ["hotspots"] as ExplorerView[];
    return ["annual"] as ExplorerView[];
  }, [data.monthlyTrend, kind]);
  const selectedView = allViews.includes(view) ? view : allViews[0];
  const filteredAnnualRows = useMemo(() => {
    if (period !== "all" || !fromYear || !toYear) return annualRows;
    return annualRows.filter((point) => Number(point.label) >= Number(fromYear) && Number(point.label) <= Number(toYear));
  }, [annualRows, fromYear, period, toYear]);
  const filteredMonthlyRows = useMemo(() => (data.monthlyTrend ?? [])
    .filter((point) => period !== "all" ? true : point.year !== 2026 && String(point.year) === monthYear)
    .sort((left, right) => left.year - right.year || MONTHS.indexOf(left.label) - MONTHS.indexOf(right.label))
    .map((point) => ({ label: period === "all" ? point.label : `${point.label} ${point.year}`, value: point.accidents })), [data.monthlyTrend, monthYear, period]);
  const severityRows = useMemo(() => data.severityDistribution.map((point) => ({ name: point.name, value: point.value, color: point.color })), [data.severityDistribution]);
  const crashTypeRows = useMemo(() => data.crashTypeDistribution.map((point) => ({ name: point.name, value: point.value })), [data.crashTypeDistribution]);
  const weekdayRows = useMemo(() => data.weekdayDistribution.map((point) => ({ name: point.name, value: point.value })), [data.weekdayDistribution]);
  const hotspotRows = useMemo(() => (data.identifiedHotspots ?? []).map((point) => ({ name: point.primaryRoad || `Hotspot ${point.id}`, value: point.crashCount, severeShare: point.severeShare })), [data.identifiedHotspots]);
  const yearViewTotal = filteredAnnualRows.reduce((sum, point) => sum + point.value, 0);
  const monthlyViewTotal = filteredMonthlyRows.reduce((sum, point) => sum + point.value, 0);
  const categoryRows = selectedView === "severity" ? severityRows : selectedView === "crashType" ? crashTypeRows : selectedView === "weekday" ? weekdayRows : selectedView === "hotspots" ? hotspotRows : [];
  const categoryViewTotal = categoryRows.reduce((sum, point) => sum + point.value, 0);
  const representedTotal = selectedView === "annual" ? yearViewTotal : selectedView === "monthly" ? monthlyViewTotal : categoryViewTotal;
  const viewLabel = selectedView === "annual" ? "Historical trend" : selectedView === "monthly" ? "Monthly trend" : selectedView === "severity" ? "By narrative tag" : selectedView === "crashType" ? "By report tag" : selectedView === "weekday" ? "By day of week" : "Hotspot groups";
  const headlineLabel = kind === "accidents" ? /ma3route/iu.test(metric.label) ? "Linked report counts" : "Crash records" : kind === "injuries" ? "People injured" : kind === "fatalities" ? "People killed" : metric.label;

  if (minimized) return <button type="button" className="metric-explorer-restore-control" onClick={onRestore} aria-label={`Restore ${metricTitle(kind, metric.label)} explorer`}><BarChart3 size={15} />Restore metric explorer</button>;

  const exportCsv = () => {
    const rows = selectedView === "annual" ? filteredAnnualRows.map((point) => [point.label, point.value])
      : selectedView === "monthly" ? filteredMonthlyRows.map((point) => [point.label, point.value])
        : categoryRows.map((point) => [point.name, point.value]);
    const header = selectedView === "annual" || selectedView === "monthly" ? ["Period", headlineLabel] : ["Category", "Crash records"];
    const metadata = [["Metric", headlineLabel], ["Dashboard period", periodLabel], ["Visualization", viewLabel], ["Source", sourceLabel]];
    const csv = [...metadata, [], header, ...rows].map((row) => row.map(toCsvCell).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `roadlens-${headlineLabel.toLowerCase().replace(/[^a-z0-9]+/gu, "-")}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return <div className="metric-explorer-backdrop" role="presentation" onClick={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section className="metric-explorer-dialog" role="dialog" aria-modal="true" aria-labelledby="metric-explorer-title" aria-describedby="metric-explorer-description" onClick={(event) => event.stopPropagation()}>
      <header className="metric-explorer-header">
        <div className="metric-explorer-brand-mark"><BarChart3 size={22} aria-hidden="true" /></div>
        <div className="metric-explorer-brand"><strong>RoadLens</strong><span>·</span><span>Metric explorer</span></div>
        <div className="metric-explorer-actions">
          <button type="button" className="metric-explorer-icon-button" title="Minimize explorer" aria-label="Minimize explorer" onClick={onMinimize}><Minus size={16} /></button>
          <button ref={closeRef} type="button" className="metric-explorer-icon-button metric-explorer-close" title="Close explorer" aria-label="Close explorer" onClick={onClose}><X size={19} /></button>
        </div>
      </header>

      <div className="metric-explorer-content">
        <div className="metric-explorer-title-row"><div><span className="metric-explorer-eyebrow">INTERACTIVE DATA EXPLORATION</span><h2 id="metric-explorer-title">{metricTitle(kind, metric.label)}</h2><p id="metric-explorer-description">Explore the current value, its historical trend, and available breakdowns.</p></div>
          <div className="metric-explorer-headline"><span>{headlineLabel}</span><AnimatedValue value={`${metric.value}${metric.unit ? ` ${metric.unit}` : ""}`} /><small>{periodLabel}</small></div>
        </div>

        <div className="metric-explorer-toolbar" aria-label="Data filters and export">
          <label className="metric-explorer-select"><span>View</span><select value={selectedView} onChange={(event) => setView(event.target.value as ExplorerView)} aria-label="Chart view">{allViews.map((option) => <option value={option} key={option}>{option === "annual" ? "Annual trend" : option === "monthly" ? "Monthly trend" : option === "severity" ? "Narrative text flags" : option === "crashType" ? "Report tags" : option === "weekday" ? "Day of week" : "Hotspots"}</option>)}</select></label>
          {selectedView === "annual" && period === "all" && yearOptions.length > 0 && <div className="metric-explorer-year-filter"><label className="metric-explorer-select"><span>From year</span><select value={fromYear} onChange={(event) => { setFromYear(event.target.value); if (Number(event.target.value) > Number(toYear)) setToYear(event.target.value); }} aria-label="Trend start year">{yearOptions.map((year) => <option key={year}>{year}</option>)}</select></label><label className="metric-explorer-select"><span>To year</span><select value={toYear} onChange={(event) => { setToYear(event.target.value); if (Number(event.target.value) < Number(fromYear)) setFromYear(event.target.value); }} aria-label="Trend end year">{yearOptions.map((year) => <option key={year}>{year}</option>)}</select></label></div>}
          {selectedView === "monthly" && period === "all" && yearOptions.length > 0 && <label className="metric-explorer-select"><span>Year</span><select value={monthYear} onChange={(event) => setMonthYear(event.target.value)} aria-label="Monthly trend year">{yearOptions.map((year) => <option key={year}>{year}</option>)}</select></label>}
          <div className="metric-explorer-export"><button type="button" onClick={exportCsv}><Download size={14} />CSV</button><button type="button" onClick={() => window.print()} title="Open print dialog to save this report as a PDF"><Printer size={14} />PDF</button></div>
        </div>

        <div className="metric-explorer-stat-row">
          <div><span>{selectedView === "severity" || selectedView === "crashType" ? "Tag rows represented" : "Counts represented"}</span><strong><AnimatedValue value={formattedCount(representedTotal)} /></strong></div>
          <div><span>Current dashboard period</span><strong>{periodLabel}</strong></div>
          <div><span>Visualization</span><strong>{viewLabel}</strong></div>
        </div>

        <section className="metric-explorer-chart-panel" aria-label={viewLabel}>
          <div className="metric-explorer-chart-heading"><div><strong>{viewLabel}</strong><span>{selectedView === "annual" && period === "all" && fromYear && toYear ? `${fromYear}–${toYear}` : periodLabel}</span></div><span className="metric-explorer-live-indicator"><i />SOURCE DATA</span></div>
          <div className="metric-explorer-chart-area">
            {selectedView === "annual" && filteredAnnualRows.length > 0 && <ResponsiveContainer width="100%" height="100%"><AreaChart accessibilityLayer data={filteredAnnualRows} margin={{ top: 16, right: 16, left: 0, bottom: 4 }}><defs><linearGradient id="metricExplorerTrend" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#2bbdad" stopOpacity={0.34} /><stop offset="100%" stopColor="#2bbdad" stopOpacity={0.02} /></linearGradient></defs><CartesianGrid stroke="#2d4a55" strokeDasharray="3 5" vertical={false} /><XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: "#a8bdc6", fontSize: 11 }} /><YAxis axisLine={false} tickLine={false} tick={{ fill: "#a8bdc6", fontSize: 11 }} tickFormatter={(value: number) => formattedCount(value)} /><Tooltip formatter={(value) => [formattedCount(Number(value)), headlineLabel]} contentStyle={{ border: "1px solid #416671", borderRadius: 10, background: "#0c202b", color: "#edf5f7", fontSize: 12 }} /><Area type="monotone" dataKey="value" name={headlineLabel} stroke="#42d2bd" strokeWidth={3} fill="url(#metricExplorerTrend)" activeDot={{ r: 6, fill: "#72ead4", stroke: "#09242a", strokeWidth: 2 }} /></AreaChart></ResponsiveContainer>}
            {selectedView === "monthly" && filteredMonthlyRows.length > 0 && <ResponsiveContainer width="100%" height="100%"><BarChart accessibilityLayer data={filteredMonthlyRows} margin={{ top: 16, right: 10, left: 0, bottom: 4 }}><CartesianGrid stroke="#2d4a55" strokeDasharray="3 5" vertical={false} /><XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: "#a8bdc6", fontSize: 11 }} /><YAxis axisLine={false} tickLine={false} tick={{ fill: "#a8bdc6", fontSize: 11 }} tickFormatter={(value: number) => formattedCount(value)} /><Tooltip formatter={(value) => [formattedCount(Number(value)), headlineLabel]} contentStyle={{ border: "1px solid #416671", borderRadius: 10, background: "#0c202b", color: "#edf5f7", fontSize: 12 }} /><Bar dataKey="value" name={headlineLabel} fill="#2bbdad" radius={[5, 5, 0, 0]} maxBarSize={34}>{filteredMonthlyRows.map((point, index) => <Cell key={point.label} fill={CHART_COLORS[index % CHART_COLORS.length]} />)}</Bar></BarChart></ResponsiveContainer>}
            {selectedView === "severity" && severityRows.length > 0 && <ResponsiveContainer width="100%" height="100%"><PieChart accessibilityLayer><Tooltip formatter={(value) => [formattedCount(Number(value)), "Tagged observations"]} contentStyle={{ border: "1px solid #416671", borderRadius: 10, background: "#0c202b", color: "#edf5f7", fontSize: 12 }} /><Legend verticalAlign="bottom" height={34} wrapperStyle={{ color: "#bfd0d6", fontSize: 11 }} /><Pie data={severityRows} dataKey="value" nameKey="name" innerRadius="53%" outerRadius="78%" paddingAngle={3} stroke="#0c202b" strokeWidth={3}>{severityRows.map((point, index) => <Cell key={point.name} fill={point.color ?? CHART_COLORS[index % CHART_COLORS.length]} />)}</Pie></PieChart></ResponsiveContainer>}
            {(selectedView === "crashType" || selectedView === "weekday" || selectedView === "hotspots") && categoryRows.length > 0 && <ResponsiveContainer width="100%" height="100%"><BarChart accessibilityLayer data={categoryRows} layout="vertical" margin={{ top: 10, right: 22, left: 8, bottom: 4 }}><CartesianGrid stroke="#2d4a55" strokeDasharray="3 5" horizontal={false} /><XAxis type="number" axisLine={false} tickLine={false} tick={{ fill: "#a8bdc6", fontSize: 10 }} tickFormatter={(value: number) => formattedCount(value)} /><YAxis type="category" dataKey="name" width={150} axisLine={false} tickLine={false} tick={{ fill: "#c0cfd5", fontSize: 10 }} /><Tooltip formatter={(value) => [formattedCount(Number(value)), selectedView === "hotspots" ? "Observations in group" : selectedView === "weekday" ? headlineLabel : "Tagged observations"]} contentStyle={{ border: "1px solid #416671", borderRadius: 10, background: "#0c202b", color: "#edf5f7", fontSize: 12 }} /><Bar dataKey="value" name={selectedView === "weekday" ? headlineLabel : "Tagged observations"} fill="#2bbdad" radius={[0, 5, 5, 0]} maxBarSize={21}>{categoryRows.map((point, index) => <Cell key={point.name} fill={CHART_COLORS[index % CHART_COLORS.length]} />)}</Bar></BarChart></ResponsiveContainer>}
            {((selectedView === "annual" && !filteredAnnualRows.length) || (selectedView === "monthly" && !filteredMonthlyRows.length) || (selectedView !== "annual" && selectedView !== "monthly" && !categoryRows.length)) && <div className="metric-explorer-empty"><BarChart3 size={22} /><strong>No data for this view</strong><span>The current API response does not include values for this breakdown.</span></div>}
          </div>
        </section>

        <details className="metric-explorer-source-details"><summary><Database size={15} />Data source and notes</summary><div><p><strong>Source:</strong> {sourceLabel}</p><p><strong>Reporting window:</strong> {periodLabel}</p>{data.insights.slice(0, 3).map((insight) => <p key={insight}>{insight}</p>)}</div></details>
      </div>
      <footer className="metric-explorer-footer"><span><Info size={14} />Values reflect the selected dashboard data, not a risk rate.</span><button type="button" onClick={onClose}>Close explorer</button></footer>
    </section>
  </div>;
}
