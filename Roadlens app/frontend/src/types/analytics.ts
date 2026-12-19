export type Period = "30d" | "90d" | "12m" | "all";
export type RiskLevel = "high" | "moderate" | "lower";
export type AdminRange = "24h" | "7d" | "30d";

export interface AdminMetrics {
  range: AdminRange;
  generatedAt: string;
  summary: {
    requests: number;
    pageViews: number;
    uniqueUsers: number;
    activeUsers: number;
    totalUsers: number;
    newUsers: number;
    averageResponseMs: number;
    maxResponseMs: number;
    errors: number;
    errorRate: number;
  };
  timeline: Array<{
    timestamp: number;
    requests: number;
    pageViews: number;
    errors: number;
    averageResponseMs: number;
    newUsers: number;
  }>;
  topPages: Array<{ path: string; views: number }>;
  slowRoutes: Array<{ route: string; requests: number; errors: number; averageResponseMs: number; maxResponseMs: number }>;
  statusCodes: Array<{ status: number; requests: number }>;
}

export interface ApiMeta {
  mode: "demo" | "live";
  updatedAt: string;
}

export interface Metric {
  label: string;
  value: number | string;
  unit?: string;
  change?: number | null;
  helper?: string;
}

export interface TrendPoint {
  label: string;
  accidents: number;
  fatalities?: number;
  injuries?: number;
  observations?: number;
}

export interface DistributionPoint {
  name: string;
  value: number;
  color?: string;
}

export interface Hotspot {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  incidents: number;
  fatalities?: number;
  fatalityMentions?: number;
  reports?: number;
  tagCounts?: Record<string, number>;
  severeCrashes?: number;
  level: RiskLevel;
  mainCrashType: string;
  earliestCrashDate?: string | null;
  latestCrashDate?: string | null;
  latestCrashTime?: string | null;
  summary?: string;
}

export interface OverviewData {
  metrics: Metric[];
  annualTrend: TrendPoint[];
  monthlyTrend?: Array<{ year: number; label: string; accidents: number }>;
  monthlyDistribution: DistributionPoint[];
  weekdayDistribution: DistributionPoint[];
  severityDistribution: DistributionPoint[];
  crashTypeDistribution: DistributionPoint[];
  hotspots: Hotspot[];
  identifiedHotspots?: Array<{ id: string; crashCount: number; severeShare: number; latitude: number; longitude: number; primaryRoad: string }>;
  insights: string[];
}

export interface AnalysisData {
  annualTrend: TrendPoint[];
  monthlyTrend?: Array<{ year: number; label: string; accidents: number }>;
  weekdayDistribution: DistributionPoint[];
  hourlyDistribution: TrendPoint[];
  roadTypeDistribution: DistributionPoint[];
  insights: string[];
}

export interface HotspotsData {
  summary: Metric[];
  locations: Hotspot[];
  identifiedHotspots?: Array<{ id: string; crashCount: number; severeShare: number; latitude: number; longitude: number; primaryRoad: string }>;
  history: TrendPoint[];
}

export interface ModelMetric {
  model: string;
  accuracy: number;
  precision: number;
  recall: number;
  f1: number;
  auc?: number;
}

export interface SeverityData {
  byCrashType: DistributionPoint[];
  byTime: TrendPoint[];
  models: ModelMetric[];
  confusionMatrix: number[][];
}

export interface RiskFactor {
  factor: string;
  importance: number;
  direction: string;
}

export interface RiskFactorsData {
  factors: RiskFactor[];
  associations: DistributionPoint[];
  insights: string[];
}

export interface PredictionsData {
  models: ModelMetric[];
  validation: TrendPoint[];
  featureImportance: RiskFactor[];
  modelArtifacts: string[];
  notes: string[];
}

export interface EmergencyFacility {
  id: string;
  name: string;
  type: "proposed" | "demand" | "emergency-center" | "hospital";
  latitude: number;
  longitude: number;
  historicalCrashes?: number;
  availability?: "available" | "unavailable" | "unknown";
  recommended?: boolean;
}

export interface DemandZone {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  totalCrashes: number;
  severeCrashes: number;
  urbanArea: string;
  annualWeightedDemand: number;
}

export interface EmergencyCoverageData {
  proposedFacilities: EmergencyFacility[];
  recommendedFacilities: EmergencyFacility[];
  demandZones: DemandZone[];
  sitingMethod: {
    algorithm: string;
    solver: string;
    selectedScenario: string;
    routeMatching: string;
    limitations: string;
    scenarios: Array<{
      name: string;
      status: string;
      sitesOpened: number;
      weightedResponseMinutes: number | null;
      demandWithinTenMinutesPercent: number | null;
      maximumCapacityUtilizationPercent: number | null;
    }>;
  };
  summary: {
    candidateSiteCount: number;
    demandZoneCount: number;
    zoneCrashRecords: number;
    zoneSevereCrashRecords: number;
    annualWeightedDemand: number;
  };
}

export interface CommunityReport {
  id: string;
  incidentType: string;
  location: string;
  submittedAt: string;
  status: "Pending verification" | "Verified" | "Rejected";
}

export interface CommunityReportInput {
  location: string;
  occurredAt: string;
  incidentType: string;
  roadUsers: string[];
  description: string;
  website?: string;
  latitude?: number;
  longitude?: number;
}
