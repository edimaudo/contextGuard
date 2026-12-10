import { kvs } from '@forge/kvs';
import { DEFAULT_CONFIG, EMPTY_METRICS } from '../shared/constants';
import type { ContextFinding, ImpactMetrics, ProjectConfig, TriageItem } from '../shared/types';

export async function getValue<T>(key: string, fallback: T): Promise<T> {
  const value = await kvs.get(key);
  return (value === undefined || value === null ? fallback : value) as T;
}

export async function setValue<T>(key: string, value: T): Promise<void> {
  await kvs.set(key, value as any);
}

export async function getProjectConfig(projectId: string, projectKey: string): Promise<ProjectConfig> {
  const fallback: ProjectConfig = {
    projectId,
    projectKey,
    ...DEFAULT_CONFIG,
    updatedAt: new Date().toISOString(),
  };
  const stored = await getValue<Partial<ProjectConfig>>(`project:${projectId}:config`, {});
  return { ...fallback, ...stored, projectId, projectKey };
}

export async function saveProjectConfig(config: ProjectConfig): Promise<ProjectConfig> {
  const normalized: ProjectConfig = {
    ...config,
    staleDays: Math.max(7, Math.min(365, Math.floor(Number(config.staleDays) || 45))),
    confluenceSpaceKeys: [...new Set(config.confluenceSpaceKeys.map((key) => key.trim().toUpperCase()).filter(Boolean))],
    updatedAt: new Date().toISOString(),
  };
  await setValue(`project:${config.projectId}:config`, normalized);
  await registerProject(config.projectId, config.projectKey);
  return normalized;
}

export async function registerProject(projectId: string, projectKey: string): Promise<void> {
  const registry = await getValue<Array<{ projectId: string; projectKey: string }>>('registry:projects', []);
  const byId = new Map(registry.map((item) => [item.projectId, item]));
  byId.set(projectId, { projectId, projectKey });
  await setValue('registry:projects', [...byId.values()].slice(-250));
}

export async function getRegisteredProjects(): Promise<Array<{ projectId: string; projectKey: string }>> {
  return getValue('registry:projects', []);
}

export async function getFindings(issueKey: string): Promise<ContextFinding[]> {
  return getValue(`issue:${issueKey}:findings`, []);
}

export async function upsertFinding(finding: ContextFinding): Promise<ContextFinding> {
  const current = await getFindings(finding.issueKey);
  const index = current.findIndex((item) => item.id === finding.id);
  let persisted: ContextFinding;
  if (index >= 0) {
    // Replayed Jira events must not reactivate a finding that a person has already
    // dismissed, accepted, or resolved. New evidence gets a new stable source ID.
    persisted = {
      ...current[index],
      ...finding,
      status: current[index].status,
      updatedAt: new Date().toISOString(),
    };
    current[index] = persisted;
  } else {
    persisted = finding;
    current.unshift(persisted);
  }
  await setValue(`issue:${finding.issueKey}:findings`, current.slice(0, 30));
  return persisted;
}

export async function updateFindingStatus(issueKey: string, findingId: string, status: ContextFinding['status']): Promise<ContextFinding | undefined> {
  const current = await getFindings(issueKey);
  const item = current.find((finding) => finding.id === findingId);
  if (!item) return undefined;
  item.status = status;
  item.updatedAt = new Date().toISOString();
  await setValue(`issue:${issueKey}:findings`, current);
  return item;
}

export async function getTriageQueue(projectId: string): Promise<TriageItem[]> {
  return getValue(`project:${projectId}:triage`, []);
}

export async function setTriageQueue(projectId: string, queue: TriageItem[]): Promise<void> {
  await setValue(`project:${projectId}:triage`, queue.slice(0, 500));
}

export async function getMetrics(projectId: string): Promise<ImpactMetrics> {
  return getValue(`project:${projectId}:metrics`, EMPTY_METRICS);
}

export async function incrementMetric(projectId: string, metric: keyof ImpactMetrics, amount = 1): Promise<ImpactMetrics> {
  const metrics = await getMetrics(projectId);
  if (metric === 'lastAuditAt') return metrics;
  (metrics[metric] as number) = Math.max(0, Number(metrics[metric] || 0) + amount);
  await setValue(`project:${projectId}:metrics`, metrics);
  return metrics;
}

export async function markAuditComplete(projectId: string): Promise<void> {
  const metrics = await getMetrics(projectId);
  metrics.auditsRun += 1;
  metrics.lastAuditAt = new Date().toISOString();
  await setValue(`project:${projectId}:metrics`, metrics);
}

export async function getActionRecord<T>(key: string): Promise<T | undefined> {
  return (await kvs.get(`action:${key}`)) as T | undefined;
}

export async function setActionRecord<T>(key: string, value: T): Promise<void> {
  await setValue(`action:${key}`, value);
}

export async function setIssueBaseline(
  issueKey: string,
  baseline: { summary: string; description: string; capturedAt: string; source?: 'issue_created' | 'project_initialization' | 'first_seen' },
): Promise<boolean> {
  // Empty descriptions cannot protect scope. Do not persist them as permanent baselines;
  // a first non-empty description may establish the baseline later.
  if (!baseline.description.trim()) return false;
  const existing = await kvs.get(`issue:${issueKey}:baseline`) as { description?: string } | undefined;
  if (existing?.description?.trim()) return false;
  await setValue(`issue:${issueKey}:baseline`, baseline);
  return true;
}

export async function getIssueBaseline(issueKey: string): Promise<{ summary: string; description: string; capturedAt: string; source?: 'issue_created' | 'project_initialization' | 'first_seen' } | undefined> {
  return (await kvs.get(`issue:${issueKey}:baseline`)) as { summary: string; description: string; capturedAt: string; source?: 'issue_created' | 'project_initialization' | 'first_seen' } | undefined;
}
