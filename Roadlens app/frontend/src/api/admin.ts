import type { AdminMetrics, AdminRange } from "../types/analytics";

export interface AdminInvite {
  inviteUrl: string;
  expiresAt: number;
}

export async function loadAdminMetrics(range: AdminRange, signal?: AbortSignal): Promise<AdminMetrics> {
  const response = await fetch(`/api/admin/metrics?range=${range}`, {
    method: "GET",
    credentials: "same-origin",
    headers: { Accept: "application/json" },
    signal,
  });
  const result = await response.json().catch(() => ({})) as AdminMetrics | { error?: string };
  if (!response.ok) {
    throw new Error("error" in result && result.error ? result.error : "Application metrics are unavailable.");
  }
  return result as AdminMetrics;
}

export async function createAdminInvite(email: string): Promise<AdminInvite> {
  const response = await fetch("/api/admin/admin-invites", {
    method: "POST",
    credentials: "same-origin",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  const result = await response.json().catch(() => ({})) as AdminInvite | { error?: string };
  if (!response.ok) {
    throw new Error("error" in result && result.error ? result.error : "Administrator invite could not be created.");
  }
  return result as AdminInvite;
}
