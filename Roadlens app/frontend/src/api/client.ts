import axios from "axios";
import {
  demoAnalysis,
  demoCoverage,
  demoHotspots,
  demoMeta,
  demoOverview,
  demoPredictions,
  demoRiskFactors,
  demoSeverity,
  demoPeriodData,
} from "./mock";
import type {
  AnalysisData,
  ApiMeta,
  CommunityReport,
  CommunityReportInput,
  EmergencyCoverageData,
  HotspotsData,
  ModelMetric,
  OverviewData,
  Period,
  PredictionsData,
  RiskFactorsData,
  SeverityData,
} from "../types/analytics";

const baseURL = import.meta.env.VITE_API_BASE_URL?.trim();
export const isDemoMode = !baseURL;
export const http = axios.create({ baseURL, timeout: 15_000, withCredentials: true, headers: { Accept: "application/json" } });
http.interceptors.response.use(
  (response) => response,
  (error: unknown) => {
    if (axios.isAxiosError(error)) {
      const status = error.response?.status;
      const serverMessage = typeof error.response?.data?.detail === "string" ? error.response.data.detail : null;
      const message = status === 401
        ? "This view requires a RoadLens account. Sign in to continue."
        : status === 403
          ? "Your account does not have permission to view this information."
          : serverMessage ?? (error.response ? "The analytics service returned an error." : "The analytics service could not be reached.");
      return Promise.reject(new Error(message));
    }
    return Promise.reject(error);
  },
);

const wait = (duration = 220, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) {
    reject(new DOMException("The request was cancelled.", "AbortError"));
    return;
  }
  let timeout = 0;
  const handleAbort = () => {
    window.clearTimeout(timeout);
    reject(new DOMException("The request was cancelled.", "AbortError"));
  };
  timeout = window.setTimeout(() => {
    signal?.removeEventListener("abort", handleAbort);
    resolve();
  }, duration);
  signal?.addEventListener("abort", handleAbort, { once: true });
});
const params = (period: Period, search?: string) => ({ period, ...(search ? { search } : {}) });

async function demo<T>(data: T, signal?: AbortSignal): Promise<{ data: T; meta: ApiMeta }> {
  await wait(220, signal);
  return { data, meta: demoMeta };
}

async function get<T>(url: string, fallback: T, query?: Record<string, string>, signal?: AbortSignal) {
  if (isDemoMode) return demo(fallback, signal);
  const response = await http.get<T>(url, { params: query, signal });
  return { data: response.data, meta: { mode: "live" as const, updatedAt: response.headers["last-modified"] ?? new Date().toISOString() } };
}

export const roadlensApi = {
  overview: (period: Period, search?: string, signal?: AbortSignal) => get<OverviewData>("/api/v1/overview", demoPeriodData("overview", period, demoOverview), params(period, search), signal),
  analysis: (period: Period, signal?: AbortSignal) => get<AnalysisData>("/api/v1/accidents/trends", demoPeriodData("analysis", period, demoAnalysis), params(period), signal),
  hotspots: (period: Period, search?: string, signal?: AbortSignal) => get<HotspotsData>("/api/v1/hotspots", demoPeriodData("hotspots", period, demoHotspots), params(period, search), signal),
  severity: (period: Period, signal?: AbortSignal) => get<SeverityData>("/api/v1/severity/analysis", demoPeriodData("severity", period, demoSeverity), params(period), signal),
  riskFactors: (period: Period, signal?: AbortSignal) => get<RiskFactorsData>("/api/v1/risk-factors", demoPeriodData("riskFactors", period, demoRiskFactors), params(period), signal),
  predictions: (period: Period, signal?: AbortSignal) => get<PredictionsData>("/api/v1/predictions", demoPredictions, params(period), signal),
  modelPerformance: (period: Period, signal?: AbortSignal) => get<ModelMetric[]>("/api/v1/models/performance", demoSeverity.models, params(period), signal),
  distributions: (period: Period, signal?: AbortSignal) => get<Pick<OverviewData, "monthlyDistribution" | "weekdayDistribution" | "severityDistribution" | "crashTypeDistribution">>("/api/v1/accidents/distribution", { monthlyDistribution: demoOverview.monthlyDistribution, weekdayDistribution: demoOverview.weekdayDistribution, severityDistribution: demoOverview.severityDistribution, crashTypeDistribution: demoOverview.crashTypeDistribution }, params(period), signal),
  coverage: async (signal?: AbortSignal): Promise<{ data: EmergencyCoverageData; meta: ApiMeta }> => get("/api/v1/emergency/coverage", demoCoverage, undefined, signal),
  submitReport: async (body: CommunityReportInput): Promise<{ data: CommunityReport; meta: ApiMeta }> => {
    if (isDemoMode && import.meta.env.DEV) {
      const result = await demo({ id: `RL-DEMO-${Math.floor(100 + Math.random() * 900)}`, incidentType: body.incidentType, location: body.location, submittedAt: new Date().toISOString().slice(0, 10), status: "Pending verification" as const });
      return result;
    }
    const response = await axios.post<CommunityReport>("/api/v1/reports", body);
    return { data: response.data, meta: { mode: "live", updatedAt: new Date().toISOString() } };
  },
};
