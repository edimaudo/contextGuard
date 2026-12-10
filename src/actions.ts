import { getIssueAsUser, getRecentCommentsAsUser, searchIssuesAsUser, getProjectFromIssue, createFollowUpIssue, jiraUserGet, addIssueLabel, addComment } from './services/jira';
import { searchConfluencePages, getIssueLinkedConfluencePages, mergeConfluencePages, canViewConfluencePage } from './services/confluence';
import { getTeamworkGraphContext } from './services/teamworkGraph';
import { analyzeDuplicatesAndDecisions, analyzeScopeDrift } from './services/analysis';
import { auditProject } from './services/triage';
import { persistCandidateFindings, persistScopeFinding } from './services/findings';
import { getFindings, getProjectConfig, getActionRecord, setActionRecord, incrementMetric, updateFindingStatus, getIssueBaseline } from './services/storage';
import { resolveFinding, updateTriageItem } from './services/workflows';
import { normalizeText, wordCount, daysSince } from './shared/text';
import { MIN_COMMENT_WORDS } from './shared/constants';

function requireIssueKey(value: unknown): string {
  const key = String(value ?? '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(key)) throw new Error('Provide a valid Jira issue key, such as TEAM-123.');
  return key;
}

function actionAccountId(context?: any): string | undefined {
  return context?.accountId ?? context?.principal?.accountId ?? context?.user?.accountId;
}

function actionCloudId(context?: any): string | undefined {
  const fromInstallContext = String(context?.installContext ?? '').match(/^ari:cloud:[^:]+::site\/([^/]+)$/i)?.[1];
  const installedContext = context?.installation?.contexts?.find((item: any) => item?.cloudId)?.cloudId;
  return context?.cloudId ?? installedContext ?? fromInstallContext;
}

export async function findDuplicateAction(payload: any, context?: any): Promise<Record<string, unknown>> {
  const issueKey = requireIssueKey(payload?.issueKey ?? payload?.input1ToFindDuplicateIssuesAndDecisions ?? payload?.input1ToFindDuplicateIssues ?? payload?.context?.jira?.issueKey ?? context?.jira?.issueKey);
  const issue = await getIssueAsUser(issueKey);
  const { id: projectId, key: projectKey } = getProjectFromIssue(issue);
  const config = await getProjectConfig(projectId, projectKey);
  const candidates = await searchIssuesAsUser(
    `project = "${projectKey}" AND created >= -90d AND key != "${issueKey}" ORDER BY updated DESC`,
    ['summary', 'description', 'project', 'issuetype', 'status', 'created', 'updated'],
    100,
  );
  const [linkedPages, searchedPages, connectedContext] = await Promise.all([
    getIssueLinkedConfluencePages(issue.key, issue.fields.description, actionAccountId(context)).catch(() => []),
    searchConfluencePages(`${issue.fields.summary} ${normalizeText(issue.fields.description)}`, config.confluenceSpaceKeys, 8, true).catch(() => []),
    getTeamworkGraphContext(issue.id, actionCloudId(context)),
  ]);
  const pages = mergeConfluencePages(linkedPages, searchedPages);
  const analyses = await analyzeDuplicatesAndDecisions(issue, candidates, pages, connectedContext);
  const saved = await persistCandidateFindings(issue, projectId, analyses);
  return {
    issueKey,
    scannedJiraIssues: candidates.length,
    scannedConfluencePages: pages.length,
    teamworkGraphArtifacts: connectedContext.map(({ type, title, url, status, description }) => ({ type, title, url, status, description })),
    findings: saved.map(({ type, targetType, targetId, targetTitle, summary, reason, confidence, evidence }) => ({ type, targetType, targetId, targetTitle, summary, reason, confidence, evidence })),
    message: saved.length ? `ContextGuard found ${saved.length} relevant finding(s) for ${issueKey}.` : `No high-confidence duplicate or prior-decision finding was identified for ${issueKey}.`,
  };
}

export async function splitScopeAction(payload: any, context?: any): Promise<Record<string, unknown>> {
  const issueKey = requireIssueKey(payload?.issueKey ?? payload?.input1ToSplitScopeExpansionIntoBacklogWork ?? payload?.input1ToSplitScope ?? payload?.context?.jira?.issueKey ?? context?.jira?.issueKey);
  const suppliedRequirement = String(payload?.requirement ?? payload?.input2ToSplitScopeExpansionIntoBacklogWork ?? payload?.input2ToSplitScope ?? '').trim();
  const issue = await getIssueAsUser(issueKey);
  const { id: projectId, key: projectKey } = getProjectFromIssue(issue);
  const baseline = await getIssueBaseline(issueKey);
  const comparisonIssue = baseline?.description?.trim()
    ? { ...issue, fields: { ...issue.fields, description: baseline.description } }
    : undefined;
  const findings = await getFindings(issueKey);
  let activeFinding = findings.find((item) => item.type === 'scope_drift' && item.status === 'active');
  if (activeFinding?.sourcePageIds?.length) {
    const visibleSources = await Promise.all(activeFinding.sourcePageIds.map((id) => canViewConfluencePage(id)));
    if (visibleSources.some((visible) => !visible)) activeFinding = undefined;
  }

  // When no saved alert exists, inspect recent visible comments before asking the user to restate the scope change.
  if (!suppliedRequirement && !activeFinding && !comparisonIssue) {
    return { issueKey, status: 'needs_baseline', message: 'This issue has no scope baseline yet. Initialize existing issue baselines from ContextGuard project settings, or provide a requirement for manual review.' };
  }

  if (!suppliedRequirement && !activeFinding) {
    const recentComments = await getRecentCommentsAsUser(issueKey, 10, actionAccountId(context));
    const config = await getProjectConfig(projectId, projectKey);
    for (const comment of recentComments) {
      const commentText = normalizeText(comment.body);
      if (wordCount(commentText) <= MIN_COMMENT_WORDS) continue;
      const [linkedPages, searchedPages, connectedContext] = await Promise.all([
        getIssueLinkedConfluencePages(issue.key, issue.fields.description, actionAccountId(context)).catch(() => []),
        searchConfluencePages(`${issue.fields.summary} ${commentText}`, config.confluenceSpaceKeys, 5, true).catch(() => []),
        getTeamworkGraphContext(issue.id, actionCloudId(context)),
      ]);
      const pages = mergeConfluencePages(linkedPages, searchedPages);
      const analysis = await analyzeScopeDrift(comparisonIssue!, commentText, pages, connectedContext);
      if (analysis?.isDrift && analysis.confidence >= 0.68) {
        await persistScopeFinding(issue, projectId, analysis, String(comment.id ?? `rovo-${Date.now()}`));
        activeFinding = (await getFindings(issueKey)).find((item) => item.type === 'scope_drift' && item.status === 'active');
        if (activeFinding) break;
      }
    }
  }

  if (!suppliedRequirement && !activeFinding) {
    return { issueKey, status: 'needs_input', message: `No high-confidence scope expansion was found in the recent comments for ${issueKey}. Provide the specific new requirement to split if it should be tracked separately.` };
  }

  const requirement = suppliedRequirement || activeFinding!.summary || activeFinding!.reason;
  const idempotencyKey = activeFinding?.id
    ? `rovo-split:${activeFinding.id}`
    : `rovo-split:${issueKey}:${requirement.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 80)}`;
  const previous = await getActionRecord<{ state?: string; issueKey?: string; metricCounted?: boolean }>(idempotencyKey);
  const created = await createFollowUpIssue(
    issue,
    requirement,
    activeFinding?.evidence.join('; ') ?? 'Requirement supplied directly by the user through Backlog Janitor.',
    idempotencyKey,
  );
  if (!previous?.metricCounted) {
    await incrementMetric(projectId, 'scopeItemsSplitOff');
    const progress = await getActionRecord<Record<string, unknown>>(idempotencyKey);
    await setActionRecord(idempotencyKey, { ...(progress ?? {}), metricCounted: true });
  }
  if (activeFinding) await updateFindingStatus(issueKey, activeFinding.id, 'resolved');
  return { issueKey, followUpIssueKey: created.key, status: previous?.state === 'completed' ? 'already_created' : 'created', message: `Created linked follow-up ${created.key}.` };
}

export async function auditBacklogAction(payload: any, context?: any): Promise<Record<string, unknown>> {
  const projectKey = String(payload?.projectKey ?? payload?.input1ToAuditStaleBacklog ?? payload?.context?.jira?.projectKey ?? context?.jira?.projectKey ?? '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]+$/.test(projectKey)) throw new Error('Provide a valid Jira project key, such as TEAM.');
  const project = await jiraUserGet<{ id: string; key: string }>('/rest/api/3/project/' + encodeURIComponent(projectKey));
  const permission = await jiraUserGet<{ permissions?: Record<string, { havePermission?: boolean }> }>(`/rest/api/3/mypermissions?projectKey=${encodeURIComponent(projectKey)}&permissions=BROWSE_PROJECTS`);
  if (!permission.permissions?.BROWSE_PROJECTS?.havePermission) throw new Error('You do not have permission to audit this Jira project.');

  const result = await auditProject(String(project.id), project.key);
  const pendingCandidates = result.queue.filter((item) => item.status === 'pending');
  const visibleKeys = new Set<string>();
  for (let index = 0; index < pendingCandidates.length; index += 50) {
    const batch = pendingCandidates.slice(index, index + 50);
    const keys = batch.map((item) => item.issueKey).filter((key) => /^[A-Z][A-Z0-9_]+-\d+$/.test(key));
    if (keys.length === 0) continue;
    const jqlKeys = keys.map((key) => `"${key}"`).join(', ');
    const visible = await searchIssuesAsUser(`key in (${jqlKeys})`, ['key'], keys.length).catch(() => []);
    for (const issue of visible) visibleKeys.add(issue.key);
  }
  let pending = pendingCandidates.filter((item) => visibleKeys.has(item.issueKey));
  const visibleIssues = await searchIssuesAsUser(`project = "${projectKey}" AND statusCategory != Done ORDER BY updated ASC`, ['key'], 1000).catch(() => []);

  const confirmationValue = payload?.confirmArchive ?? payload?.input2ToAuditStaleBacklog;
  const confirmArchive = confirmationValue === true || String(confirmationValue ?? '').toLowerCase() === 'true';
  const requestedKeys = String(payload?.issueKeys ?? payload?.input3ToAuditStaleBacklog ?? '')
    .split(/[\s,;]+/)
    .map((value) => value.trim().toUpperCase())
    .filter(Boolean);
  const archivedResults: Array<{ issueKey: string; status: string; detail?: string }> = [];

  if (confirmArchive) {
    if (requestedKeys.length === 0) throw new Error('No issue keys were supplied for the confirmed archive operation. Run the audit first, review the list, and then supply the exact issue keys after confirmation.');
    if (requestedKeys.length > 25) throw new Error('A single Rovo archive action is limited to 25 issues. Split larger lists into separately confirmed batches.');
    const adminPermission = await jiraUserGet<{ permissions?: Record<string, { havePermission?: boolean }> }>(`/rest/api/3/mypermissions?projectKey=${encodeURIComponent(projectKey)}&permissions=ADMINISTER`);
    if (!adminPermission.permissions?.ADMINISTER?.havePermission) throw new Error('Jira administrator permission is required to archive issues. No issues were changed.');
    const candidateByKey = new Map(pending
      .filter((item) => item.category === 'archive_candidate' && visibleKeys.has(item.issueKey))
      .map((item) => [item.issueKey, item]));
    const uniqueKeys = [...new Set(requestedKeys)];
    const invalidKeys = uniqueKeys.filter((key) => !candidateByKey.has(key));
    if (invalidKeys.length > 0) {
      throw new Error(`These keys are not currently visible, pending archive candidates in ${projectKey}: ${invalidKeys.join(', ')}. No issues were changed. Run a fresh audit and confirm only eligible candidates.`);
    }
    const config = await getProjectConfig(String(project.id), project.key);
    for (const issueKey of uniqueKeys) {
      const current = await getIssueAsUser(issueKey);
      const candidate = candidateByKey.get(issueKey)!;
      const currentUpdated = current.fields.updated ? new Date(current.fields.updated).getTime() : 0;
      const candidateUpdated = candidate.updatedAt ? new Date(candidate.updatedAt).getTime() : 0;
      if (
        current.fields.status?.statusCategory?.key === 'done'
        || current.fields.issuetype?.subtask
        || !Number.isFinite(currentUpdated)
        || !Number.isFinite(candidateUpdated)
        || currentUpdated > candidateUpdated
        || daysSince(current.fields.updated) < config.staleDays
      ) {
        throw new Error(`${issueKey} changed after the audit or no longer meets the archive requirements. No archive batch has been started; run a new audit and review the updated candidate list.`);
      }
      const activeSprint = await searchIssuesAsUser(`key = "${issueKey}" AND sprint in openSprints()`, ['key'], 1);
      if (activeSprint.some((issue) => issue.key === issueKey)) {
        throw new Error(`${issueKey} is now in an active sprint. No archive batch has been started; run a fresh audit.`);
      }
    }

    for (const issueKey of uniqueKeys) {
      const item = candidateByKey.get(issueKey)!;
      try {
        const operationKey = `rovo-bulk-archive:${item.id}`;
        const { getActionRecord, setActionRecord } = await import('./services/storage');
        let progress = await getActionRecord<{ labeled?: boolean; commented?: boolean }>(operationKey);
        const annotationWarnings: string[] = [];
        if (!progress?.labeled) {
          try {
            await addIssueLabel(issueKey, 'contextguard-stale');
            progress = { ...(progress ?? {}), labeled: true };
            await setActionRecord(operationKey, progress);
          } catch (error) {
            annotationWarnings.push(`Label not added: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        if (!progress?.commented) {
          try {
            await addComment(issueKey, `ContextGuard backlog audit: this issue was identified as a stale archive candidate and selected for an archive attempt after explicit user confirmation. The Jira archive operation is being submitted. Reason: ${item.reason}`);
            progress = { ...(progress ?? {}), labeled: Boolean(progress?.labeled), commented: true };
            await setActionRecord(operationKey, progress);
          } catch (error) {
            annotationWarnings.push(`Comment not added: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        const archived = await updateTriageItem(String(project.id), item.id, 'archive');
        const archiveDetail = String(archived.message ?? '');
        archivedResults.push({ issueKey, status: 'archived', detail: [archiveDetail, ...annotationWarnings].filter(Boolean).join(' ') });
      } catch (error) {
        archivedResults.push({ issueKey, status: 'failed', detail: error instanceof Error ? error.message : String(error) });
      }
    }
    const archivedSet = new Set(archivedResults.filter((item) => item.status === 'archived').map((item) => item.issueKey));
    pending = pending.filter((item) => !archivedSet.has(item.issueKey));
  }

  return {
    projectKey,
    scanned: visibleIssues.length,
    candidates: pending.length,
    pending: pending.length,
    categories: {
      archiveCandidates: pending.filter((item) => item.category === 'archive_candidate').length,
      unblockedReadyItems: pending.filter((item) => item.category === 'unblocked_ready').length,
      staleActiveWork: pending.filter((item) => item.category === 'stale_active').length,
      zombieSprintItems: pending.filter((item) => item.category === 'zombie_sprint').length,
    },
    items: pending.slice(0, 30).map((item) => ({ issueKey: item.issueKey, summary: item.summary, category: item.category, reason: item.reason, updatedAt: item.updatedAt })),
    archiveResults: archivedResults,
    message: confirmArchive
      ? `Confirmed archive action completed for ${archivedResults.filter((item) => item.status === 'archived').length} of ${archivedResults.length} requested issues. Review failures before retrying.`
      : `Backlog audit completed for ${projectKey}. This pass is report-only; ask for explicit confirmation before archiving the listed candidates.`,
  };
}

export async function reviewScopeAction(issueKeyInput: string, proposedChange: string, context?: any): Promise<Record<string, unknown>> {
  const issueKey = requireIssueKey(issueKeyInput);
  const issue = await getIssueAsUser(issueKey);
  const baseline = await getIssueBaseline(issueKey);
  if (!baseline?.description?.trim()) {
    return { status: 'needs_baseline', message: 'This issue has no scope baseline yet. Initialize existing issue baselines from ContextGuard project settings before reviewing scope drift.' };
  }
  const comparisonIssue = { ...issue, fields: { ...issue.fields, description: baseline.description } };
  const { id: projectId, key: projectKey } = getProjectFromIssue(issue);
  const config = await getProjectConfig(projectId, projectKey);
  const [linkedPages, searchedPages] = await Promise.all([
    getIssueLinkedConfluencePages(issue.key, issue.fields.description, actionAccountId(context)).catch(() => []),
    searchConfluencePages(`${issue.fields.summary} ${proposedChange}`, config.confluenceSpaceKeys, 5, true),
  ]);
  const pages = mergeConfluencePages(linkedPages, searchedPages);
  const connectedContext = await getTeamworkGraphContext(issue.id, actionCloudId(context));
  const comparison = await analyzeScopeDrift(comparisonIssue, proposedChange, pages, connectedContext);
  if (!comparison) return { status: 'not_analyzed', message: 'The scope analysis could not produce a validated result.' };
  const saved = await persistScopeFinding(issue, projectId, comparison, `rovo-${Date.now()}`);
  return { status: saved ? 'scope_drift' : 'no_scope_drift', finding: saved, message: saved ? 'Potential scope expansion detected and saved to the issue context.' : 'No high-confidence scope expansion was identified.' };
}
