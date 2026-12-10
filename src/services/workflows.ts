import { incrementMetric, updateFindingStatus, getFindings, getTriageQueue, setTriageQueue } from './storage';
import { addComment, archiveIssues, createFollowUpIssue, getIssueAsUser, linkIssues, transitionIssueToDone } from './jira';
import { canViewConfluencePage } from './confluence';
import type { ContextFinding } from '../shared/types';

export async function resolveFinding(issueKey: string, findingId: string, action: 'dismiss' | 'accept' | 'link-close' | 'split' | 'reference'): Promise<Record<string, unknown>> {
  const findings = await getFindings(issueKey);
  const finding = findings.find((item) => item.id === findingId);
  if (!finding) throw new Error('This ContextGuard finding no longer exists. Refresh the issue and try again.');
  if (finding.status !== 'active') return { status: finding.status, message: 'This finding has already been handled.' };

  if (action === 'dismiss') {
    await updateFindingStatus(issueKey, findingId, 'dismissed');
    return { status: 'dismissed', message: 'Finding dismissed.' };
  }
  if (action === 'reference') {
    if (finding.type !== 'prior_decision' || finding.targetType !== 'confluence') throw new Error('Reference decision is available only for Confluence decision findings.');
    if (!(await canViewConfluencePage(finding.targetId))) throw new Error('You do not have access to the Confluence decision referenced by this finding.');
    const reference = finding.targetUrl ? ` ${finding.targetUrl}` : ` (Confluence page ID: ${finding.targetId})`;
    await addComment(issueKey, `ContextGuard found a potentially relevant prior decision: ${finding.targetTitle}.${reference} Context: ${finding.reason}`);
    await updateFindingStatus(issueKey, findingId, 'resolved');
    return { status: 'resolved', message: 'Decision reference added to the Jira issue.' };
  }
  if (action === 'accept') {
    await addComment(issueKey, `ContextGuard: The scope addition was accepted into the current sprint. Finding: ${finding.summary}`);
    await updateFindingStatus(issueKey, findingId, 'accepted');
    return { status: 'accepted', message: 'Scope addition accepted and documented on the issue.' };
  }
  if (action === 'link-close') {
    if (finding.type !== 'duplicate' || finding.targetType !== 'jira') throw new Error('Link and close is available only for Jira duplicate findings.');
    const operationKey = `duplicate-resolution:${finding.id}`;
    const { getActionRecord, setActionRecord } = await import('./storage');
    let progress = await getActionRecord<{ linked?: boolean; commented?: boolean; transitioned?: boolean; metricCounted?: boolean; referencedDecisionIds?: string[] }>(operationKey);
    if (!progress?.linked) {
      await linkIssues(issueKey, finding.targetId, 'Duplicate');
      progress = { ...(progress ?? {}), linked: true };
      await setActionRecord(operationKey, progress);
    }
    if (!progress?.commented) {
      const relatedDecisions = (await getFindings(issueKey)).filter((item) => item.type === 'prior_decision' && item.status === 'active');
      const visibleDecisions: ContextFinding[] = [];
      for (const decision of relatedDecisions) {
        if (await canViewConfluencePage(decision.targetId)) visibleDecisions.push(decision);
      }
      const decisionLines = visibleDecisions.map((item) => `- ${item.targetTitle}: ${item.targetUrl || `Confluence page ${item.targetId}`}`);
      const decisionText = decisionLines.length ? `\n\nRelevant prior decision(s):\n${decisionLines.join('\n')}` : '';
      await addComment(issueKey, `ContextGuard identified ${finding.targetId} as a likely duplicate. Refer to ${finding.targetId} before continuing work. Reason: ${finding.reason}${decisionText}`);
      progress = { ...(progress ?? {}), linked: true, commented: true, referencedDecisionIds: visibleDecisions.map((item) => item.id) };
      await setActionRecord(operationKey, progress);
    }
    if (!progress?.transitioned) {
      await transitionIssueToDone(issueKey);
      progress = { ...(progress ?? {}), linked: true, commented: true, transitioned: true };
      await setActionRecord(operationKey, progress);
    }
    if (!progress?.metricCounted) {
      await incrementMetric(finding.projectId, 'duplicatesResolved');
      progress = { ...progress, metricCounted: true };
      await setActionRecord(operationKey, progress);
    }
    await updateFindingStatus(issueKey, findingId, 'resolved');
    for (const decisionId of (progress as any).referencedDecisionIds ?? []) {
      await updateFindingStatus(issueKey, decisionId, 'resolved');
    }
    return { status: 'resolved', message: `Linked ${issueKey} to ${finding.targetId}, referenced any accessible prior decisions, added a comment, and transitioned the duplicate to Done.` };
  }
  if (action === 'split') {
    if (finding.type !== 'scope_drift') throw new Error('Split into backlog is available only for scope-drift findings.');
    const source = await getIssueAsUser(issueKey);
    const idempotencyKey = `split:${finding.id}`;
    const { getActionRecord, setActionRecord } = await import('./storage');
    const existing = await getActionRecord<{ state?: string; issueKey?: string; metricCounted?: boolean }>(idempotencyKey);
    const created = await createFollowUpIssue(source, finding.summary || finding.reason, finding.evidence.join('; '), idempotencyKey);
    if (!existing?.metricCounted) {
      await incrementMetric(finding.projectId, 'scopeItemsSplitOff');
      const progress = await getActionRecord<Record<string, unknown>>(idempotencyKey);
      await setActionRecord(idempotencyKey, { ...(progress ?? {}), metricCounted: true });
    }
    await updateFindingStatus(issueKey, findingId, 'resolved');
    return { status: 'created', issueKey: created.key, message: `Created linked follow-up ${created.key}.` };
  }
  throw new Error('Unsupported finding action.');
}

export async function updateTriageItem(projectId: string, itemId: string, action: 'keep' | 'snooze' | 'archive'): Promise<Record<string, unknown>> {
  const queue = await getTriageQueue(projectId);
  const item = queue.find((entry) => entry.id === itemId);
  if (!item) throw new Error('This triage item is no longer in the queue. Refresh the project settings page.');
  if (item.status === 'archived' || item.status === 'kept') return { status: item.status, message: 'This item has already been handled.' };

  if (action === 'keep') {
    item.status = 'kept';
    delete item.snoozedUntil;
    await setTriageQueue(projectId, queue);
    return { status: 'kept', message: `${item.issueKey} will remain in the project backlog.` };
  }
  if (action === 'snooze') {
    item.status = 'snoozed';
    item.snoozedUntil = new Date(Date.now() + 30 * 86_400_000).toISOString();
    await setTriageQueue(projectId, queue);
    return { status: 'snoozed', snoozedUntil: item.snoozedUntil, message: `${item.issueKey} snoozed for 30 days.` };
  }

  if (item.category !== 'archive_candidate') {
    throw new Error('Only archive candidates can be archived from this queue. Keep or snooze active sprint work instead.');
  }
  const result = await archiveIssues([item.issueKey]);
  if (result.archived < 1 || result.errors.length > 0) {
    throw new Error(`Jira did not confirm that ${item.issueKey} was archived. ${JSON.stringify(result.errors).slice(0, 300)}`);
  }
  const operationKey = `triage-archive:${item.id}`;
  const { getActionRecord, setActionRecord } = await import('./storage');
  const progress = await getActionRecord<{ metricCounted?: boolean }>(operationKey);
  if (!progress?.metricCounted) {
    await incrementMetric(projectId, 'staleTicketsArchived');
    await setActionRecord(operationKey, { metricCounted: true });
  }
  item.status = 'archived';
  await setTriageQueue(projectId, queue);
  return { status: 'archived', message: `${item.issueKey} was archived in Jira.` };
}
