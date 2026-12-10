import type { JiraIssue, QueueCategory, TriageItem } from '../shared/types';
import { DEFAULT_AUDIT_BATCH_SIZE } from '../shared/constants';
import { daysSince } from '../shared/text';
import { getProjectConfig, getTriageQueue, markAuditComplete, setTriageQueue, getRegisteredProjects, getValue, setValue, registerProject } from './storage';
import { getIssue, searchIssues } from './jira';

function issueSprintHistory(issue: JiraIssue): Array<{ name?: string; state?: string }> {
  const found: Array<{ name?: string; state?: string }> = [];
  for (const [fieldName, value] of Object.entries(issue.fields ?? {})) {
    if (!fieldName.toLowerCase().startsWith('customfield_') || !Array.isArray(value)) continue;
    const sprintEntries = value.filter((entry) => entry && typeof entry === 'object' && ('state' in entry || 'sprintId' in entry || 'startDate' in entry));
    if (sprintEntries.length > 0) {
      for (const entry of sprintEntries) found.push({ name: entry.name, state: String(entry.state ?? '').toLowerCase() });
    }
  }
  return found;
}

async function hasResolvedBlocker(issue: JiraIssue): Promise<boolean> {
  const links = issue.fields.issuelinks ?? [];
  const blockers = links
    .filter((link: any) => {
      const linked = link.inwardIssue ?? link.outwardIssue;
      // In an issue's link record, the inward description applies when this issue is
      // the inward endpoint; the outward description applies when it is the outward endpoint.
      const currentIssueRelationship = link.inwardIssue ? link.type?.outward : link.type?.inward;
      return /blocked by/i.test(String(currentIssueRelationship ?? '')) && Boolean(linked?.key);
    })
    .slice(0, 5);

  for (const link of blockers) {
    const linkedKey = String((link.inwardIssue ?? link.outwardIssue)?.key ?? '');
    if (!linkedKey) continue;
    try {
      const blocker = await getIssue(linkedKey);
      const blockerStatus = String(blocker.fields.status?.statusCategory?.key ?? blocker.fields.status?.name ?? '').toLowerCase();
      const resolved = blockerStatus === 'done' || ['resolved', 'closed', 'complete', 'completed'].includes(blockerStatus);
      const resolutionDate = blocker.fields.resolutiondate;
      if (resolved && resolutionDate && daysSince(resolutionDate) >= 7) return true;
    } catch (error) {
      console.warn('ContextGuard could not verify blocker resolution date', { issueKey: issue.key, linkedKey, error });
    }
  }
  return false;
}

async function classifyIssue(issue: JiraIssue, projectId: string, projectKey: string, staleDays: number): Promise<Array<Omit<TriageItem, 'status' | 'snoozedUntil'>>> {
  const summary = issue.fields.summary ?? '(No summary)';
  const updatedAt = issue.fields.updated ?? '';
  const age = daysSince(updatedAt);
  const statusCategory = issue.fields.status?.statusCategory?.key;
  if (statusCategory === 'done' || issue.fields.issuetype?.subtask) return [];

  const sprintHistory = issueSprintHistory(issue);
  const activeSprint = sprintHistory.some((sprint) => sprint.state === 'active');
  const closedSprintCount = sprintHistory.filter((sprint) => sprint.state === 'closed').length;
  const items: Array<Omit<TriageItem, 'status' | 'snoozedUntil'>> = [];
  const add = (category: QueueCategory, reason: string) => items.push({
    id: `${category}:${issue.key}`,
    projectId,
    projectKey,
    issueKey: issue.key,
    summary,
    category,
    reason,
    updatedAt,
  });

  if (await hasResolvedBlocker(issue)) add('unblocked_ready', 'A linked blocking issue was resolved at least seven days ago. Recheck whether this issue can move forward.');
  if (activeSprint && closedSprintCount >= 2) add('zombie_sprint', `This issue is in an active sprint and appears in ${closedSprintCount} previously closed sprints.`);
  if (age >= staleDays) {
    if (activeSprint || statusCategory === 'indeterminate') {
      add('stale_active', `No update for ${age} days while work is in progress${activeSprint ? ' in an active sprint' : ''}.`);
    } else if (statusCategory === 'new') {
      add('archive_candidate', `No update for ${age} days; this issue remains in a not-started status and is not in an active sprint.`);
    }
  }
  return items;
}

export async function auditProject(projectId: string, projectKey: string): Promise<{ scanned: number; candidates: number; queue: TriageItem[] }> {
  await registerProject(projectId, projectKey);
  const config = await getProjectConfig(projectId, projectKey);
  if (!config.backlogAuditEnabled) return { scanned: 0, candidates: 0, queue: await getTriageQueue(projectId) };

  const issues = await searchIssues(
    `project = "${projectKey}" AND statusCategory != Done ORDER BY updated ASC`,
    ['summary', 'status', 'updated', 'issuetype', 'issuelinks', 'parent', '*all'],
    DEFAULT_AUDIT_BATCH_SIZE * 10,
  );
  const classified: Array<Array<Omit<TriageItem, 'status' | 'snoozedUntil'>>> = [];
  for (let index = 0; index < issues.length; index += 20) {
    const batch = issues.slice(index, index + 20);
    classified.push(...await Promise.all(batch.map((issue) => classifyIssue(issue, projectId, projectKey, config.staleDays))));
  }
  const candidates = classified.flat();
  const existingQueue = await getTriageQueue(projectId);
  const existingById = new Map(existingQueue.map((item) => [item.id, item]));
  const refreshed = candidates.map((candidate): TriageItem => {
    const previous = existingById.get(candidate.id);
    if (previous?.status === 'kept' || previous?.status === 'archived') return previous;
    if (previous?.status === 'snoozed' && previous.snoozedUntil && new Date(previous.snoozedUntil).getTime() > Date.now()) return { ...candidate, status: 'snoozed', snoozedUntil: previous.snoozedUntil };
    return { ...candidate, status: 'pending' };
  });
  const candidateIds = new Set(refreshed.map((item) => item.id));
  const retained = existingQueue.filter((item) => ['kept', 'archived'].includes(item.status) && !candidateIds.has(item.id));
  const queue = [...refreshed, ...retained].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  await setTriageQueue(projectId, queue);
  await markAuditComplete(projectId);
  return { scanned: issues.length, candidates: refreshed.length, queue };
}

export async function auditRegisteredProjects(): Promise<void> {
  const projects = await getRegisteredProjects();
  if (projects.length === 0) return;
  const offset = await getValue<number>('registry:weekly-audit-offset', 0);
  const start = offset % projects.length;
  const batch = [...projects.slice(start, start + 10), ...projects.slice(0, Math.max(0, start + 10 - projects.length))];
  for (const project of batch) {
    try {
      await auditProject(project.projectId, project.projectKey);
    } catch (error) {
      console.error('ContextGuard scheduled audit failed for project', project.projectKey, error);
    }
  }
  await setValue('registry:weekly-audit-offset', (start + batch.length) % projects.length);
}

