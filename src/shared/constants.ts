import type { ImpactMetrics, ProjectConfig } from './types';

export const DEFAULT_CONFIG: Omit<ProjectConfig, 'projectId' | 'projectKey' | 'updatedAt'> = {
  staleDays: 45,
  activeSprintOnly: true,
  duplicateDetectionEnabled: true,
  scopeDriftEnabled: true,
  backlogAuditEnabled: true,
  confluenceSpaceKeys: [],
};

export const EMPTY_METRICS: ImpactMetrics = {
  duplicatesResolved: 0,
  scopeItemsSplitOff: 0,
  staleTicketsArchived: 0,
  auditsRun: 0,
};

export const MAX_ISSUE_CANDIDATES = 25;
export const MAX_CONFLUENCE_PAGES = 8;
export const DEFAULT_AUDIT_BATCH_SIZE = 100;
export const MIN_COMMENT_WORDS = 12;
export const CONFIDENCE_THRESHOLD = 0.68;
