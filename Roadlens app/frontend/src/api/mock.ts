import type {
  AnalysisData,
  ApiMeta,
  EmergencyCoverageData,
  HotspotsData,
  OverviewData,
  PredictionsData,
  RiskFactorsData,
  SeverityData,
  Period,
} from "../types/analytics";
import dashboard from "./victoria-dashboard.json";

export const demoMeta: ApiMeta = { mode: "demo", updatedAt: dashboard.meta.endDate };
export const demoOverview = dashboard.overview as OverviewData;
export const demoAnalysis = dashboard.analysis as AnalysisData;
export const demoHotspots = dashboard.hotspots as HotspotsData;
export const demoSeverity = dashboard.severity as SeverityData;
export const demoRiskFactors = dashboard.riskFactors as RiskFactorsData;
export const demoPredictions = dashboard.predictions as PredictionsData;
export const demoCoverage = dashboard.coverage as EmergencyCoverageData;

type PeriodSnapshot = {
  overview: OverviewData;
  analysis: AnalysisData;
  hotspots: HotspotsData;
  severity: SeverityData;
  riskFactors: RiskFactorsData;
};
const periodSnapshots = (dashboard as typeof dashboard & { periods?: Partial<Record<Period, Partial<PeriodSnapshot>>> }).periods;
export const demoPeriodData = <K extends keyof PeriodSnapshot>(key: K, period: Period, fallback: PeriodSnapshot[K]): PeriodSnapshot[K] =>
  (periodSnapshots?.[period]?.[key] as PeriodSnapshot[K] | undefined) ?? fallback;
