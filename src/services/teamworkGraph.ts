import api from '@forge/api';
import type { ConnectedContextItem } from '../shared/types';

interface TeamworkGraphEdge<T> {
  node?: T | null;
}

interface TeamworkGraphConnection<T> {
  edges?: Array<TeamworkGraphEdge<T>> | null;
}

interface TeamworkGraphArtifact {
  id?: string | number | null;
  title?: string | null;
  displayName?: string | null;
  description?: string | null;
  url?: string | null;
  status?: string | null;
  state?: string | null;
  environment?: { displayName?: string | null } | null;
}

export interface TeamworkGraphPayload {
  data?: {
    pullRequests?: TeamworkGraphConnection<TeamworkGraphArtifact> | null;
    deployments?: TeamworkGraphConnection<TeamworkGraphArtifact> | null;
    designs?: TeamworkGraphConnection<TeamworkGraphArtifact> | null;
  } | null;
  errors?: Array<{ message?: string }>;
}

function rows<T>(connection?: TeamworkGraphConnection<T>): T[] {
  return (connection?.edges ?? []).map((edge) => edge.node).filter((node): node is T => Boolean(node));
}

export function mapTeamworkGraphPayload(payload: TeamworkGraphPayload): ConnectedContextItem[] {
  const pullRequests = rows(payload.data?.pullRequests).map((item): ConnectedContextItem => ({
    type: 'pull_request',
    id: String(item.id ?? ''),
    title: String(item.title ?? 'Linked pull request'),
    description: item.description ? String(item.description).slice(0, 1800) : undefined,
    url: safeExternalUrl(item.url),
    status: item.status ? String(item.status) : undefined,
    source: 'Teamwork Graph',
  }));
  const deployments = rows(payload.data?.deployments).map((item): ConnectedContextItem => ({
    type: 'deployment',
    id: String(item.id ?? ''),
    title: String(item.displayName ?? 'Linked deployment'),
    description: [item.description, item.environment?.displayName ? `Environment: ${item.environment.displayName}` : ''].filter(Boolean).join(' ').slice(0, 1800) || undefined,
    url: safeExternalUrl(item.url),
    status: item.state ? String(item.state) : undefined,
    source: 'Teamwork Graph',
  }));
  const designs = rows(payload.data?.designs).map((item): ConnectedContextItem => ({
    type: 'design',
    id: String(item.id ?? ''),
    title: String(item.displayName ?? 'Linked design'),
    description: item.description ? String(item.description).slice(0, 1800) : undefined,
    url: safeExternalUrl(item.url),
    status: item.status ? String(item.status) : undefined,
    source: 'Teamwork Graph',
  }));
  return [...pullRequests, ...deployments, ...designs]
    .filter((item) => item.id && item.title)
    .slice(0, 20);
}

/**
 * Read issue-connected engineering artifacts from Teamwork Graph.
 * This runs as the user who caused the event; results are permission-filtered by Atlassian.
 * The queried fields are Atlassian curated queries, not app-defined raw Cypher.
 */
export async function getTeamworkGraphContext(
  issueId: string,
  cloudId: string | undefined,
): Promise<ConnectedContextItem[]> {
  if (!/^\d+$/.test(String(issueId)) || !cloudId) return [];

  const issueAri = `ari:cloud:jira:${cloudId}:issue/${issueId}`;
  const query = `query ContextGuardIssueContext($id: ID!) {
    pullRequests: jiraWorkItemLinkedExternalPullRequests(id: $id, first: 10) {
      edges { node { ... on ExternalPullRequest { id title description url status } } }
    }
    deployments: jiraWorkItemLinkedExternalDeployments(id: $id, first: 5) {
      edges { node { ... on ExternalDeployment { id displayName description url state createdAt environment { displayName } } } }
    }
    designs: jiraWorkItemLinkedExternalDesigns(id: $id, first: 5) {
      edges { node { ... on ExternalDesign { id displayName description url status } } }
    }
  }`;

  try {
    // Teamwork Graph is only callable in the active user's context, never as the app.
    // The Forge SDK returns { data, errors } directly rather than an HTTP Response.
    const payload = await api.asUser().requestTeamworkGraph(query, { id: issueAri }) as TeamworkGraphPayload;
    if (payload.errors?.length) {
      console.warn('ContextGuard Teamwork Graph returned partial results', payload.errors.map((item) => item.message).filter(Boolean));
    }
    return mapTeamworkGraphPayload(payload);
  } catch (error) {
    // Teamwork Graph is an optional context source. Permission gaps, disabled scopes,
    // absent connectors, or Preview API changes must not block core Jira workflows.
    console.warn('ContextGuard Teamwork Graph enrichment was unavailable', { issueId, error });
    return [];
  }
}

function safeExternalUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}
