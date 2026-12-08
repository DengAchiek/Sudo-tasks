import type { RefObject } from "react";
import { Activity, AlertTriangle, BarChart3, Clock3, Database, Info, MapPin, Minus, ShieldCheck, Users, X, type LucideIcon } from "lucide-react";

export interface DetailPopupEntry {
  label: string;
  value: string;
}

export interface DetailPopupData {
  title: string;
  description: string;
  entries: DetailPopupEntry[];
  note: string;
}

function iconForDetail(title: string): LucideIcon {
  if (/injur|fatal|killed|people|users|passenger/iu.test(title)) return Users;
  if (/location|hotspot|crash site|station|hospital|facility|road/iu.test(title)) return MapPin;
  if (/severity|risk|serious|safety/iu.test(title)) return ShieldCheck;
  if (/time|period|hour|response|duration/iu.test(title)) return Clock3;
  if (/error|fail|status|warning/iu.test(title)) return AlertTriangle;
  if (/chart|trend|year|month|distribution|model|accuracy|precision|recall/iu.test(title)) return BarChart3;
  return Activity;
}

function primaryEntryIndex(entries: DetailPopupEntry[]) {
  const currentValue = entries.findIndex((entry) => /^current value$/iu.test(entry.label));
  if (currentValue >= 0) return currentValue;
  const metricValue = entries.findIndex((entry) => /total|record count|report count|requests|accounts|accuracy|precision|recall|f1|roc.?auc|distance|response|highest|peak|share|percentage/iu.test(entry.label));
  if (metricValue >= 0) return metricValue;
  const numericValue = entries.findIndex((entry) => !/period|window|source|context|category|status|location|type/iu.test(entry.label) && /\d/u.test(entry.value));
  if (numericValue >= 0) return numericValue;
  return entries.findIndex((entry) => !/period|window|source|context/iu.test(entry.label));
}

export function DetailPopup({
  detail,
  sourceLabel,
  sectionLabel = "Metric Details",
  closeRef,
  onMinimize,
  onClose,
}: {
  detail: DetailPopupData;
  sourceLabel: string;
  sectionLabel?: string;
  closeRef: RefObject<HTMLButtonElement | null>;
  onMinimize: () => void;
  onClose: () => void;
}) {
  const Icon = iconForDetail(detail.title);
  const populatedEntries = detail.entries.filter((entry) => entry.label.trim() && entry.value.trim() && !/^(?:—|-|n\/a)$/iu.test(entry.value.trim()));
  const primaryIndex = primaryEntryIndex(populatedEntries);
  const primary = primaryIndex >= 0 ? populatedEntries[primaryIndex] : { label: "Section", value: detail.title || "Details" };
  const contextEntries = populatedEntries.filter((_, index) => index !== primaryIndex);
  const isCurrentValue = /^current value$/iu.test(primary.label);
  const primaryLabel = isCurrentValue ? `Total ${detail.title}` : primary.label;
  const category = isCurrentValue ? sectionLabel : sectionLabel === "Metric Details" ? "Analysis Details" : sectionLabel;

  return <div className="detail-popup-backdrop" role="presentation" onClick={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section className="detail-popup-dialog" role="dialog" aria-modal="true" aria-labelledby="detail-popup-title" aria-describedby="detail-popup-description" onClick={(event) => event.stopPropagation()}>
      <header className="detail-popup-header">
        <div className="detail-popup-brand-icon"><Users size={24} aria-hidden="true" /></div>
        <div className="detail-popup-brand"><strong>RoadLens</strong><span>·</span><span>{category}</span></div>
        <div className="detail-popup-window-actions">
          <button type="button" className="detail-popup-action" aria-label="Minimize details" title="Minimize details" onClick={onMinimize}><Minus size={17} /></button>
          <button ref={closeRef} type="button" className="detail-popup-action detail-popup-action-close" aria-label="Close details" title="Close details" onClick={onClose}><X size={21} /></button>
        </div>
      </header>

      <div className="detail-popup-content">
        <h2 id="detail-popup-title">{detail.title}</h2>
        <p id="detail-popup-description">{detail.description}</p>

        <section className="detail-popup-hero" aria-label={primaryLabel}>
          <div className="detail-popup-hero-icon"><Icon size={37} aria-hidden="true" /></div>
          <div className="detail-popup-hero-value"><span>{primaryLabel}</span><strong>{primary.value}</strong></div>
          <span className="detail-popup-source"><Database size={15} aria-hidden="true" />{sourceLabel}</span>
        </section>

        {contextEntries.length > 0 && <dl className="detail-popup-context">{contextEntries.map((entry, index) => <div key={`${entry.label}-${entry.value}`} className={`detail-popup-context-item detail-popup-context-${index % 2}`}>
          {index % 2 === 0 ? <Database size={21} aria-hidden="true" /> : <ShieldCheck size={21} aria-hidden="true" />}
          <span><dt>{entry.label}</dt><dd>{entry.value}</dd></span>
        </div>)}</dl>}

        <aside className="detail-popup-about"><Info size={22} aria-hidden="true" /><div><strong>About this {isCurrentValue ? "metric" : "analysis"}</strong><p>{detail.note}</p></div></aside>
      </div>

      <footer className="detail-popup-footer"><button type="button" onClick={onClose}>Close</button></footer>
    </section>
  </div>;
}
