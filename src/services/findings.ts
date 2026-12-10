import type { CandidateAnalysis, ContextFinding, JiraIssue, ScopeAnalysis } from '../shared/types';
import { CONFIDENCE_THRESHOLD } from '../shared/constants';
import { upsertFinding } from './storage';

function makeId(type: string, issueKey: string, targetId: string): string {
  return `${type}:${issueKey}:${targetId}`.replace(/[^a-zA-Z0-9:_-]/g, '_').slice(0, 180);
}

export async function persistCandidateFindings(issue: JiraIssue, projectId: string, candidates: CandidateAnalysis[]): Promise<ContextFinding[]> {
  const saved: ContextFinding[] = [];
  for (const candidate of candidates) {
    if (candidate.confidence < CONFIDENCE_THRESHOLD) continue;
    const finding: ContextFinding = {
      id: makeId(candidate.type, issue.key, candidate.targetId),
      projectId,
      issueKey: issue.key,
      type: candidate.type,
      targetType: candidate.targetType,
      targetId: candidate.targetId,
      targetTitle: candidate.targetTitle,
      targetUrl: candidate.targetUrl,
      summary: candidate.summary,
      reason: candidate.reason,
      evidence: candidate.evidence,
      confidence: candidate.confidence,
      status: 'active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const persisted = await upsertFinding(finding);
    if (persisted.status === 'active') saved.push(persisted);
  }
  return saved;
}

export async function persistScopeFinding(
  issue: JiraIssue,
  projectId: string,
  analysis: ScopeAnalysis,
  sourceCommentId?: string,
): Promise<ContextFinding | undefined> {
  if (!analysis.isDrift || analysis.confidence < CONFIDENCE_THRESHOLD) return undefined;
  const targetId = sourceCommentId ?? 'issue-update';
  const finding: ContextFinding = {
    id: makeId('scope_drift', issue.key, targetId),
    projectId,
    issueKey: issue.key,
    type: 'scope_drift',
    targetType: 'jira',
    targetId,
    targetTitle: issue.fields.summary,
    summary: analysis.summary,
    reason: analysis.reason,
    evidence: analysis.evidence,
    sourcePageIds: analysis.sourcePageIds,
    confidence: analysis.confidence,
    status: 'active',
    sourceCommentId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const persisted = await upsertFinding(finding);
  return persisted.status === 'active' ? persisted : undefined;
}
