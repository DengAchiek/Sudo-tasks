import { useEffect, useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { ArrowRight, Info } from "lucide-react";
import { isDemoMode, roadlensApi } from "../api/client";
import { VictoriaMap } from "../components/VictoriaMap";
import { Badge, Card, DataState, PanelHeading } from "../components/ui";
import { useRoadlensData } from "../hooks/useRoadlensData";
import type { AnalyticsContext } from "../layouts/AnalyticsLayout";
import type { Hotspot } from "../types/analytics";

export function EmergencyNetworkPage() {
  const { period, search } = useOutletContext<AnalyticsContext>();
  const { data, meta, loading, error, reload } = useRoadlensData(
    (signal) => roadlensApi.hotspots(period, isDemoMode ? undefined : search, signal),
    [period, search],
  );
  const locations = data?.locations ?? [];
  const [selected, setSelected] = useState<Hotspot | null>(null);
  const current = locations.find((point) => point.id === selected?.id) ?? locations[0] ?? null;

  useEffect(() => {
    if (selected && locations.some((point) => point.id === selected.id)) return;
    setSelected(locations[0] ?? null);
  }, [locations, selected]);

  return <main className="page-content">
    <div className="page-title-row"><div><div className="page-eyebrow"><span />NAIROBI · RESPONSE NETWORK</div><h1>Emergency network.</h1><p>Historical crash report locations and available response data.</p></div><Badge className="page-count-badge">{meta?.mode === "demo" ? "HISTORICAL" : "CONNECTED"}</Badge></div>
    <div className="dispatch-usage-note"><Info size={15} /><span>The supplied Nairobi files have no ambulance station, hospital, or dispatch location records.</span></div>
    <DataState loading={loading} error={error} retry={reload} title="No Nairobi location data" detail="Historical crash report locations are unavailable.">
      {data && <div className="emergency-network-layout">
        <Card className="emergency-network-map-card"><PanelHeading title="Crash report groups" detail="Select a marker for source data" /><div className="emergency-network-map"><VictoriaMap points={locations} selectedId={current?.id} showSelectedCrashPopup onSelect={setSelected} center={[-1.286, 36.817]} zoom={9} sourceLabel="NAIROBI · MA3ROUTE REPORTS" /></div></Card>
        <Card className="emergency-network-details"><PanelHeading title="Response facilities" detail="Not present in this dataset" />
          <div className="dispatch-data-caveat"><Info size={15} /><span>Station coverage, demand assignments, hospital distance, and response-time estimates need separate Nairobi service location data.</span></div>
          {current && <dl className="dispatch-site-facts"><div><dt>Selected location</dt><dd>{current.name}</dd></div><div><dt>Coded observations</dt><dd>{current.incidents.toLocaleString()}</dd></div><div><dt>Linked Ma3Route reports</dt><dd>{(current.reports ?? current.incidents).toLocaleString()}</dd></div><div><dt>Report tag</dt><dd>{current.mainCrashType}</dd></div></dl>}
          <div className="dispatch-context-links"><Link to="/analytics/emergency">Open crash-site explorer <ArrowRight size={13} /></Link></div>
        </Card>
      </div>}
    </DataState>
  </main>;
}
