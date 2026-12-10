export type FindingType = 'duplicate' | 'prior_decision' | 'scope_drift';
export type FindingStatus = 'active' | 'dismissed' | 'accepted' | 'resolved';
export type QueueCategory = 'archive_candidate' | 'unblocked_ready' | 'stale_active' | 'zombie_sprint';
export type QueueStatus = 'pending' | 'snoozed' | 'kept' | 'archived';

export interface ProjectConfig {
  projectId: string;
  projectKey: string;
  staleDays: number;
  activeSprintOnly: boolean;
  duplicateDetectionEnabled: boolean;
  scopeDriftEnabled: boolean;
  backlogAuditEnabled: boolean;
  confluenceSpaceKeys: string[];
  updatedAt: string;
}

export interface ContextFinding {
  id: string;
  projectId: string;
  issueKey: string;
  type: FindingType;
  targetType: 'jira' | 'confluence';
  targetId: string;
  targetTitle: string;
  targetUrl?: string;
  summary: string;
  reason: string;
  evidence: string[];
  sourcePageIds?: string[];
  confidence: number;
  status: FindingStatus;
  sourceCommentId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TriageItem {
  id: string;
  projectId: string;
  projectKey: string;
  issueKey: string;
  summary: string;
  category: QueueCategory;
  reason: string;
  updatedAt: string;
  status: QueueStatus;
  snoozedUntil?: string;
}

export interface ImpactMetrics {
  duplicatesResolved: number;
  scopeItemsSplitOff: number;
  staleTicketsArchived: number;
  auditsRun: number;
  lastAuditAt?: string;
}

export interface JiraIssue {
  id: string;
  key: string;
  fields: {
    summary: string;
    description?: unknown;
    project: { id: string; key: string; name?: string };
    issuetype?: { id?: string; name?: string; subtask?: boolean };
    status?: { name?: string; statusCategory?: { key?: string } };
    created?: string;
    updated?: string;
    parent?: { key: string };
    issuelinks?: Array<Record<string, any>>;
    [key: string]: any;
  };
}

export interface ConfluencePage {
  id: string;
  title: string;
  url: string;
  text: string;
  spaceKey?: string;
  linked?: boolean;
}

export interface ConnectedContextItem {
  type: 'pull_request' | 'deployment' | 'design';
  id: string;
  title: string;
  description?: string;
  url?: string;
  status?: string;
  source: 'Teamwork Graph';
}

export interface CandidateAnalysis {
  type: 'duplicate' | 'prior_decision';
  targetType: 'jira' | 'confluence';
  targetId: string;
  targetTitle: string;
  targetUrl?: string;
  summary: string;
  reason: string;
  evidence: string[];
  confidence: number;
}

export interface ScopeAnalysis {
  isDrift: boolean;
  requirement: string;
  summary: string;
  reason: string;
  evidence: string[];
  sourcePageIds?: string[];
  confidence: number;
}

export interface JiraSearchResponse {
  issues?: JiraIssue[];
  nextPageToken?: string;
  isLast?: boolean;
}
