import type { JiraIssue } from './shared/types';
import { normalizeText, wordCount } from './shared/text';
import { MIN_COMMENT_WORDS } from './shared/constants';
import { getProjectFromIssue, getIssueAsUser, searchIssuesAsUser, isInActiveSprint } from './services/jira';
import { getIssueLinkedConfluencePages, mergeConfluencePages, searchConfluencePages } from './services/confluence';
import { getTeamworkGraphContext } from './services/teamworkGraph';
import { analyzeDuplicatesAndDecisions, analyzeScopeDrift } from './services/analysis';
import { persistCandidateFindings, persistScopeFinding } from './services/findings';
import { getProjectConfig, setIssueBaseline, getIssueBaseline } from './services/storage';
import { auditRegisteredProjects } from './services/triage';

function issueKeyFromEvent(event: any): string | undefined {
  const key = event?.issue?.key ?? event?.issue?.fields?.key;
  return typeof key === 'string' && /^[A-Z][A-Z0-9_]+-\d+$/i.test(key) ? key.toUpperCase() : undefined;
}

function actorFromEvent(event: any, context: any): string | undefined {
  return event?.user?.accountId
    ?? event?.actor?.accountId
    ?? event?.atlassianId
    ?? context?.principal?.accountId
    ?? context?.accountId
    ?? context?.user?.accountId;
}

function cloudIdFromContext(context: any): string | undefined {
  const fromInstallContext = String(context?.installContext ?? '').match(/^ari:cloud:[^:]+::site\/([^/]+)$/i)?.[1];
  const installedContext = context?.installation?.contexts?.find((item: any) => item?.cloudId)?.cloudId;
  return context?.cloudId ?? installedContext ?? fromInstallContext;
}

async function loadIssue(key: string, accountId?: string): Promise<JiraIssue> {
  // Event processing must use the initiating user's visibility, not app-wide access.
  return getIssueAsUser(key, accountId);
}

async function runDuplicateGuard(issue: JiraIssue, createdEventDescription?: string, actorAccountId?: string, cloudId?: string): Promise<void> {
  const { id: projectId, key: projectKey } = getProjectFromIssue(issue);
  const config = await getProjectConfig(projectId, projectKey);

  // Capture the initial requirements even when duplicate detection is disabled;
  // scope-drift detection depends on this baseline later in the issue lifecycle.
  await setIssueBaseline(issue.key, {
    summary: issue.fields.summary,
    description: createdEventDescription || normalizeText(issue.fields.description),
    capturedAt: new Date().toISOString(),
    source: 'issue_created',
  });

  if (!config.duplicateDetectionEnabled) return;

  const jql = `project = "${projectKey}" AND created >= -90d AND key != "${issue.key}" ORDER BY updated DESC`;
  const candidates = await searchIssuesAsUser(
    jql,
    ['summary', 'description', 'project', 'issuetype', 'status', 'created', 'updated'],
    100,
    actorAccountId,
  );
  const [linkedPages, searchedPages, connectedContext] = await Promise.all([
    getIssueLinkedConfluencePages(issue.key, issue.fields.description, actorAccountId).catch(() => []),
    searchConfluencePages(`${issue.fields.summary} ${normalizeText(issue.fields.description)}`, config.confluenceSpaceKeys, 8, actorAccountId ?? true).catch((error) => {
      console.warn('ContextGuard Confluence retrieval skipped for this issue', error);
      return [];
    }),
    getTeamworkGraphContext(issue.id, cloudId),
  ]);
  const pages = mergeConfluencePages(linkedPages, searchedPages);
  const findings = await analyzeDuplicatesAndDecisions(issue, candidates, pages, connectedContext);
  await persistCandidateFindings(issue, projectId, findings);
}

async function runScopeGuard(parentIssue: JiraIssue, proposedChange: string, sourceId?: string, actorAccountId?: string, cloudId?: string): Promise<void> {
  const { id: projectId, key: projectKey } = getProjectFromIssue(parentIssue);
  const config = await getProjectConfig(projectId, projectKey);
  if (!config.scopeDriftEnabled) return;
  if (config.activeSprintOnly && !(await isInActiveSprint(parentIssue.key, actorAccountId))) return;

  const baseline = await getIssueBaseline(parentIssue.key);
  // If an older issue has no usable baseline yet, establish its first-observed
  // description and begin drift monitoring on subsequent changes.
  if (!baseline?.description?.trim()) {
    const firstObservedDescription = normalizeText(parentIssue.fields.description);
    if (firstObservedDescription.trim()) {
      await setIssueBaseline(parentIssue.key, {
        summary: parentIssue.fields.summary,
        description: firstObservedDescription,
        capturedAt: new Date().toISOString(),
        source: 'first_seen',
      });
    }
    return;
  }
  const comparisonIssue: JiraIssue = { ...parentIssue, fields: { ...parentIssue.fields, description: baseline.description } };
  const [linkedPages, searchedPages, connectedContext] = await Promise.all([
    getIssueLinkedConfluencePages(parentIssue.key, parentIssue.fields.description, actorAccountId).catch(() => []),
    searchConfluencePages(`${parentIssue.fields.summary} ${proposedChange}`, config.confluenceSpaceKeys, 5, actorAccountId ?? true).catch((error) => {
      console.warn('ContextGuard could not retrieve requirements pages during scope analysis', error);
      return [];
    }),
    getTeamworkGraphContext(parentIssue.id, cloudId),
  ]);
  const pages = mergeConfluencePages(linkedPages, searchedPages);
  const analysis = await analyzeScopeDrift(comparisonIssue, proposedChange, pages, connectedContext);
  if (analysis) await persistScopeFinding(parentIssue, projectId, analysis, sourceId);
}

export async function onIssueCreated(event: any, context?: any): Promise<void> {
  if (event?.selfGenerated) return;
  const issueKey = issueKeyFromEvent(event);
  if (!issueKey) return;
  try {
    const actorAccountId = actorFromEvent(event, context);
    const cloudId = cloudIdFromContext(context);
    const issue = await loadIssue(issueKey, actorAccountId);
    if (issue.fields.parent?.key) {
      // A newly created subtask can represent a new deliverable added to a parent sprint issue.
      const parent = await loadIssue(issue.fields.parent.key, actorAccountId);
      const subtaskText = `${issue.fields.summary}\n${normalizeText(issue.fields.description)}`;
      if (subtaskText.trim()) await runScopeGuard(parent, subtaskText, `subtask-${issue.key}`, actorAccountId, cloudId);
      return;
    }
    await runDuplicateGuard(issue, normalizeText(event?.issue?.fields?.description), actorAccountId, cloudId);
  } catch (error) {
    console.error('ContextGuard issue-created processing failed', { issueKey, error });
  }
}

export async function onIssueCommented(event: any, context?: any): Promise<void> {
  if (event?.selfGenerated) return;
  const issueKey = issueKeyFromEvent(event);
  const commentId = event?.comment?.id ? String(event.comment.id) : undefined;
  if (!issueKey) return;
  const commentText = normalizeText(event?.comment?.body);
  // The Jira event payload does not consistently expose a selfGenerated flag.
  // Every comment written by ContextGuard is prefixed and must not recursively retrigger analysis.
  if (/^ContextGuard(?:\s|:)/i.test(commentText)) return;
  if (wordCount(commentText) <= MIN_COMMENT_WORDS) return;
  try {
    const actorAccountId = actorFromEvent(event, context);
    const issue = await loadIssue(issueKey, actorAccountId);
    await runScopeGuard(issue, commentText, commentId, actorAccountId, cloudIdFromContext(context));
  } catch (error) {
    console.error('ContextGuard issue-commented processing failed', { issueKey, commentId, error });
  }
}

export async function onIssueUpdated(event: any, context?: any): Promise<void> {
  if (event?.selfGenerated) return;
  const issueKey = issueKeyFromEvent(event);
  if (!issueKey) return;
  const changes: Array<{ field?: string; from?: unknown; to?: unknown }> = event?.changelog?.items ?? [];
  const descriptionChanged = changes.some((item) => String(item.field ?? '').toLowerCase() === 'description');
  if (!descriptionChanged) return;
  try {
    const actorAccountId = actorFromEvent(event, context);
    const currentIssue = await loadIssue(issueKey, actorAccountId);
    if (currentIssue.fields.parent?.key) return;
    const baseline = await getIssueBaseline(issueKey);
    const currentDescription = normalizeText(currentIssue.fields.description);
    if (!baseline?.description?.trim()) {
      if (currentDescription.trim()) {
        await setIssueBaseline(issueKey, {
          summary: currentIssue.fields.summary,
          description: currentDescription,
          capturedAt: new Date().toISOString(),
          source: 'first_seen',
        });
      }
      return;
    }
    if (!currentDescription || currentDescription === baseline.description) return;
    await runScopeGuard(
      { ...currentIssue, fields: { ...currentIssue.fields, description: baseline.description } },
      `Updated issue description (possible scope expansion): ${currentDescription}`,
      `description-update-${new Date(event.timestamp ?? Date.now()).getTime()}`,
      actorAccountId,
      cloudIdFromContext(context),
    );
  } catch (error) {
    console.error('ContextGuard issue-updated processing failed', { issueKey, error });
  }
}

export async function onWeeklyAudit(): Promise<void> {
  await auditRegisteredProjects();
}
