import Resolver from '@forge/resolver';
import { getFindings, getMetrics, getProjectConfig, registerProject, saveProjectConfig, getTriageQueue } from './services/storage';
import { auditProject } from './services/triage';
import { resolveFinding, updateTriageItem } from './services/workflows';
import { jiraUserGet, getIssueAsUser, searchIssuesAsUser } from './services/jira';
import type { ContextFinding, ProjectConfig, TriageItem } from './shared/types';
import { canViewConfluencePage, getIssueLinkedConfluencePages } from './services/confluence';
import { daysSince } from './shared/text';
import { initializeProjectBaselines } from './services/baselines';
import { getTeamworkGraphContext } from './services/teamworkGraph';

const resolver = new Resolver();

function accountIdFromContext(context: any): string | undefined {
  return context?.accountId ?? context?.principal?.accountId ?? context?.user?.accountId;
}

function cloudIdFromContext(context: any): string | undefined {
  const fromInstallContext = String(context?.installContext ?? '').match(/^ari:cloud:[^:]+::site\/([^/]+)$/i)?.[1];
  const installedContext = context?.installation?.contexts?.find((item: any) => item?.cloudId)?.cloudId;
  return context?.cloudId ?? installedContext ?? fromInstallContext;
}

function requireProjectContext(payload: any): { projectId: string; projectKey: string } {
  const projectId = String(payload?.projectId ?? '').trim();
  const projectKey = String(payload?.projectKey ?? '').trim().toUpperCase();
  if (!/^\d+$/.test(projectId) || !/^[A-Z][A-Z0-9_]+$/.test(projectKey)) {
    throw new Error('The Jira project context is missing. Reopen ContextGuard from a project settings page.');
  }
  return { projectId, projectKey };
}

async function requireProjectPermission(projectKey: string, permission: 'ADMINISTER_PROJECTS' | 'BROWSE_PROJECTS' | 'ADMINISTER'): Promise<void> {
  const response = await jiraUserGet<{ permissions?: Record<string, { havePermission?: boolean }> }>(
    `/rest/api/3/mypermissions?projectKey=${encodeURIComponent(projectKey)}&permissions=${permission}`
  );
  if (!response.permissions?.[permission]?.havePermission) {
    throw new Error(permission === 'ADMINISTER_PROJECTS'
      ? 'Only users with project administration permission can change ContextGuard settings.'
      : permission === 'ADMINISTER'
        ? 'Only Jira administrators can archive issues.'
        : 'You do not have permission to audit this Jira project.');
  }
}

resolver.define('getIssueFindings', async ({ payload, context }) => {
  const issueKey = String(payload?.issueKey ?? '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(issueKey)) throw new Error('A valid Jira issue key is required.');
  // Read under the current user so Jira issue-security restrictions are respected.
  const issue = await getIssueAsUser(issueKey);
  const [storedFindings, connectedContext, linkedConfluencePages] = await Promise.all([
    getFindings(issueKey),
    getTeamworkGraphContext(issue.id, cloudIdFromContext(context)),
    getIssueLinkedConfluencePages(issue.key, issue.fields.description, accountIdFromContext(context)).catch(() => []),
  ]);
  const findings = storedFindings.filter((finding) => finding.status === 'active');
  const visible: ContextFinding[] = [];
  for (const finding of findings) {
    if (finding.type === 'duplicate' && finding.targetType === 'jira') {
      try { await getIssueAsUser(finding.targetId); visible.push(finding); } catch { /* target is not visible to this user */ }
      continue;
    }
    if (finding.type === 'prior_decision' && finding.targetType === 'confluence') {
      if (await canViewConfluencePage(finding.targetId)) visible.push(finding);
      continue;
    }
    if (finding.type === 'scope_drift') {
      const sourceIds = finding.sourcePageIds ?? [];
      const checks = await Promise.all(sourceIds.map((id) => canViewConfluencePage(id)));
      if (checks.every(Boolean)) visible.push(finding);
    }
  }
  return { findings: visible, connectedContext, linkedConfluencePages };
});

resolver.define('resolveFinding', async ({ payload }) => {
  const issueKey = String(payload?.issueKey ?? '').trim().toUpperCase();
  const findingId = String(payload?.findingId ?? '').trim();
  const action = payload?.action;
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(issueKey) || !findingId) throw new Error('Invalid finding action request.');
  if (!['dismiss', 'accept', 'link-close', 'split', 'reference'].includes(action)) throw new Error('Unsupported finding action.');
  await getIssueAsUser(issueKey);
  const finding = (await getFindings(issueKey)).find((item) => item.id === findingId);
  if (!finding) throw new Error('This ContextGuard finding no longer exists. Refresh the issue and try again.');
  if (finding.targetType === 'confluence' && !(await canViewConfluencePage(finding.targetId))) {
    throw new Error('You no longer have access to the Confluence decision referenced by this finding. No Jira changes were made.');
  }
  if (action === 'link-close' && finding.type === 'duplicate' && finding.targetType === 'jira') {
    await getIssueAsUser(finding.targetId);
  }
  if (action === 'split' && finding.sourcePageIds?.length) {
    const visibleSources = await Promise.all(finding.sourcePageIds.map((id) => canViewConfluencePage(id)));
    if (visibleSources.some((visible) => !visible)) throw new Error('One or more Confluence requirements sources are not visible to your account. No follow-up issue was created.');
  }
  return resolveFinding(issueKey, findingId, action);
});

async function filterQueueByCurrentUser(queue: TriageItem[]): Promise<TriageItem[]> {
  const visible: TriageItem[] = [];
  for (let index = 0; index < queue.length; index += 50) {
    const batch = queue.slice(index, index + 50);
    const keys = batch.map((item) => item.issueKey).filter((key) => /^[A-Z][A-Z0-9_]+-\d+$/.test(key));
    if (keys.length === 0) continue;
    const visibleIssues = await searchIssuesAsUser(`key in (${keys.map((key) => `"${key}"`).join(', ')})`, ['key'], keys.length).catch(() => []);
    const visibleKeys = new Set(visibleIssues.map((issue) => issue.key));
    visible.push(...batch.filter((item) => visibleKeys.has(item.issueKey)));
  }
  return visible;
}

resolver.define('getProjectSettings', async ({ payload }) => {
  const { projectId, projectKey } = requireProjectContext(payload);
  await requireProjectPermission(projectKey, 'BROWSE_PROJECTS');
  const verifiedProject = await jiraUserGet<{ key?: string }>(`/rest/api/3/project/${encodeURIComponent(projectId)}`);
  if (verifiedProject.key?.toUpperCase() !== projectKey) throw new Error('The requested project does not match the current Jira project.');
  await registerProject(projectId, projectKey);
  const [config, metrics, storedQueue] = await Promise.all([getProjectConfig(projectId, projectKey), getMetrics(projectId), getTriageQueue(projectId)]);
  const visibleQueue = await filterQueueByCurrentUser(storedQueue);
  return { config, metrics, queue: visibleQueue };
});

resolver.define('saveProjectSettings', async ({ payload }) => {
  const { projectId, projectKey } = requireProjectContext(payload);
  const verifiedProject = await jiraUserGet<{ key?: string }>(`/rest/api/3/project/${encodeURIComponent(projectId)}`);
  if (verifiedProject.key?.toUpperCase() !== projectKey) throw new Error('The requested project does not match the current Jira project.');
  await requireProjectPermission(projectKey, 'ADMINISTER_PROJECTS');
  const current = await getProjectConfig(projectId, projectKey);
  const config: ProjectConfig = {
    ...current,
    staleDays: Number(payload?.staleDays ?? current.staleDays),
    activeSprintOnly: Boolean(payload?.activeSprintOnly),
    duplicateDetectionEnabled: Boolean(payload?.duplicateDetectionEnabled),
    scopeDriftEnabled: Boolean(payload?.scopeDriftEnabled),
    backlogAuditEnabled: Boolean(payload?.backlogAuditEnabled),
    confluenceSpaceKeys: String(payload?.confluenceSpaceKeys ?? '').split(',').map((value: string) => value.trim()).filter(Boolean),
  };
  return saveProjectConfig(config);
});

resolver.define('initializeProjectBaselines', async ({ payload }) => {
  const { projectId, projectKey } = requireProjectContext(payload);
  await requireProjectPermission(projectKey, 'ADMINISTER_PROJECTS');
  const verifiedProject = await jiraUserGet<{ id?: string; key?: string }>(`/rest/api/3/project/${encodeURIComponent(projectId)}`);
  if (verifiedProject.key?.toUpperCase() !== projectKey || String(verifiedProject.id) !== projectId) {
    throw new Error('The requested project does not match the current Jira project.');
  }
  return initializeProjectBaselines(projectKey);
});

resolver.define('runAuditNow', async ({ payload }) => {
  const { projectId, projectKey } = requireProjectContext(payload);
  const verifiedProject = await jiraUserGet<{ key?: string }>(`/rest/api/3/project/${encodeURIComponent(projectId)}`);
  if (verifiedProject.key?.toUpperCase() !== projectKey) throw new Error('The requested project does not match the current Jira project.');
  await requireProjectPermission(projectKey, 'BROWSE_PROJECTS');
  const result = await auditProject(projectId, projectKey);
  const visibleQueue = await filterQueueByCurrentUser(result.queue);
  const visibleIssues = await searchIssuesAsUser(`project = "${projectKey}" AND statusCategory != Done ORDER BY updated ASC`, ['key'], 1000).catch(() => []);
  return { scanned: visibleIssues.length, candidates: visibleQueue.filter((item) => item.status === 'pending').length, queue: visibleQueue };
});

resolver.define('triageAction', async ({ payload }) => {
  const { projectId, projectKey } = requireProjectContext(payload);
  const itemId = String(payload?.itemId ?? '');
  const action = payload?.action;
  if (!itemId || !['keep', 'snooze', 'archive'].includes(action)) throw new Error('Invalid triage action.');
  const queue = await getTriageQueue(projectId);
  const item = queue.find((entry) => entry.id === itemId);
  if (!item || item.projectKey.toUpperCase() !== projectKey || item.projectId !== projectId) throw new Error('The triage item does not belong to the selected project.');
  const liveIssue = await getIssueAsUser(item.issueKey);
  if (String(liveIssue.fields.project.id) !== projectId) throw new Error('The triage issue no longer belongs to the selected project.');
  if (action === 'archive') {
    await requireProjectPermission(projectKey, 'ADMINISTER');
    if (item.category !== 'archive_candidate') throw new Error('Only backlog archive candidates can be archived.');
    if (liveIssue.fields.issuetype?.subtask) throw new Error('Jira cannot archive a subtask directly. Archive its parent issue only after reviewing the parent and all subtasks.');
    if (liveIssue.fields.status?.statusCategory?.key === 'done') throw new Error('This issue is already Done. Refresh the backlog audit before taking another action.');
    const updatedMillis = Date.parse(String(liveIssue.fields.updated ?? ''));
    const auditedMillis = Date.parse(item.updatedAt);
    if (!Number.isFinite(updatedMillis) || !Number.isFinite(auditedMillis) || updatedMillis > auditedMillis) {
      throw new Error('This issue changed after the last audit. Run a fresh backlog audit and review the updated candidate before archiving.');
    }
    const config = await getProjectConfig(projectId, projectKey);
    if (daysSince(liveIssue.fields.updated) < config.staleDays) {
      throw new Error('This issue no longer meets the configured stale threshold. Run a fresh backlog audit before archiving.');
    }
    const activeSprint = await searchIssuesAsUser(`key = "${item.issueKey}" AND sprint in openSprints()`, ['key'], 1);
    if (activeSprint.some((issue) => issue.key === item.issueKey)) {
      throw new Error('This issue is now in an active sprint and cannot be archived from the triage queue.');
    }
  }
  return updateTriageItem(projectId, itemId, action);
});

export const handler = resolver.getDefinitions();
