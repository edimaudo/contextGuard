import { normalizeText } from '../shared/text';
import { searchIssuesPageAsUser } from './jira';
import { getActionRecord, getIssueBaseline, setActionRecord, setIssueBaseline } from './storage';

const PAGE_SIZE = 100;

type BaselineScanState = {
  nextPageToken?: string;
  scanned: number;
  initialized: number;
  alreadyInitialized: number;
  missingDescription: number;
  complete: boolean;
};

export interface BaselineInitializationResult extends BaselineScanState {
  projectKey: string;
}

/**
 * Capture current descriptions for existing, non-Done project issues. The scan
 * resumes from Jira's nextPageToken across calls and never overwrites a baseline.
 * These are first-observed baselines, not a reconstruction of pre-install history.
 */
export async function initializeProjectBaselines(projectKey: string): Promise<BaselineInitializationResult> {
  const normalizedKey = projectKey.trim().toUpperCase();
  const stateKey = `baseline-initialization:${normalizedKey}`;
  const previous = await getActionRecord<BaselineScanState>(stateKey);
  const state: BaselineScanState = previous?.complete
    ? { scanned: 0, initialized: 0, alreadyInitialized: 0, missingDescription: 0, complete: false }
    : previous ?? { scanned: 0, initialized: 0, alreadyInitialized: 0, missingDescription: 0, complete: false };

  const jql = `project = "${normalizedKey}" AND statusCategory != Done ORDER BY created ASC, key ASC`;
  const page = await searchIssuesPageAsUser(
    jql,
    ['summary', 'description', 'project', 'status', 'updated'],
    state.nextPageToken,
    PAGE_SIZE,
  );
  const issues = page.issues ?? [];
  const capturedAt = new Date().toISOString();
  const outcomes = await Promise.all(issues.map(async (issue) => {
    const existing = await getIssueBaseline(issue.key);
    if (existing?.description?.trim()) return 'existing' as const;
    const description = normalizeText(issue.fields.description);
    if (!description.trim()) return 'missing' as const;
    const created = await setIssueBaseline(issue.key, {
      summary: String(issue.fields.summary ?? ''),
      description,
      capturedAt,
      source: 'project_initialization',
    });
    return created ? 'created' as const : 'existing' as const;
  }));

  state.scanned += issues.length;
  state.initialized += outcomes.filter((value) => value === 'created').length;
  state.alreadyInitialized += outcomes.filter((value) => value === 'existing').length;
  state.missingDescription += outcomes.filter((value) => value === 'missing').length;
  state.nextPageToken = page.nextPageToken;
  state.complete = page.isLast === true || !page.nextPageToken || issues.length === 0;
  if (state.complete) state.nextPageToken = undefined;
  await setActionRecord(stateKey, state);

  return { projectKey: normalizedKey, ...state };
}
