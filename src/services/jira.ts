import api, { route } from '@forge/api';
import type { Response as ForgeResponse } from '@forge/api';
import { trustedJiraRoute } from './routes';
import type { JiraIssue, JiraSearchResponse } from '../shared/types';
import { getActionRecord, setActionRecord } from './storage';

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

async function ensureOk(response: ForgeResponse, operation: string): Promise<void> {
  if (response.ok) return;
  const detail = await response.text().catch(() => '');
  throw new Error(`Jira ${operation} failed (${response.status}): ${detail.slice(0, 500)}`);
}

export async function jiraGet<T>(path: string): Promise<T> {
  const response = await api.asApp().requestJira(trustedJiraRoute(path), { headers: { Accept: 'application/json' } });
  await ensureOk(response, 'request');
  return response.json() as Promise<T>;
}

export async function jiraUserGet<T>(path: string, accountId?: string): Promise<T> {
  const client = accountId ? api.asUser(accountId) : api.asUser();
  const response = await client.requestJira(trustedJiraRoute(path), { headers: { Accept: 'application/json' } });
  await ensureOk(response, 'user request');
  return response.json() as Promise<T>;
}

export async function jiraUserPost<T>(path: string, body: unknown, accountId?: string): Promise<T> {
  const client = accountId ? api.asUser(accountId) : api.asUser();
  const response = await client.requestJira(trustedJiraRoute(path), {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
  await ensureOk(response, 'user POST');
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export async function jiraPost<T>(path: string, body: unknown): Promise<T> {
  const response = await api.asApp().requestJira(trustedJiraRoute(path), {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
  await ensureOk(response, 'POST');
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export async function jiraUserPut<T>(path: string, body: unknown): Promise<T> {
  const response = await api.asUser().requestJira(trustedJiraRoute(path), {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
  await ensureOk(response, 'user PUT');
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export async function jiraPut<T>(path: string, body: unknown): Promise<T> {
  const response = await api.asApp().requestJira(trustedJiraRoute(path), {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
  await ensureOk(response, 'PUT');
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

const ISSUE_FIELDS = 'summary,description,project,issuetype,status,created,updated,resolutiondate,parent,issuelinks,subtasks,comment';

export async function getIssue(issueKey: string): Promise<JiraIssue> {
  return jiraGet<JiraIssue>(`/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=${ISSUE_FIELDS}`);
}

export async function getIssueAsUser(issueKey: string, accountId?: string): Promise<JiraIssue> {
  return jiraUserGet<JiraIssue>(`/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=${ISSUE_FIELDS}`, accountId);
}

export interface JiraRemoteLink {
  id?: number;
  application?: { name?: string; type?: string };
  object?: { url?: string; title?: string; summary?: string };
}

export async function getRemoteLinksAsUser(issueKey: string, accountId?: string): Promise<JiraRemoteLink[]> {
  const path = `/rest/api/3/issue/${encodeURIComponent(issueKey)}/remotelink`;
  const client = accountId ? api.asUser(accountId) : api.asUser();
  const response = await client.requestJira(trustedJiraRoute(path), { headers: { Accept: 'application/json' } });
  await ensureOk(response, 'remote-link request');
  const links = await response.json();
  return Array.isArray(links) ? links as JiraRemoteLink[] : [];
}

export async function getRecentCommentsAsUser(issueKey: string, maxResults = 10, accountId?: string): Promise<Array<{ id: string; body: unknown; created?: string }>> {
  const limit = Math.max(1, Math.min(50, Math.floor(maxResults)));
  const path = `/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment?orderBy=-created&maxResults=${limit}`;
  const client = accountId ? api.asUser(accountId) : api.asUser();
  const response = await client.requestJira(trustedJiraRoute(path), { headers: { Accept: 'application/json' } });
  await ensureOk(response, 'comment request');
  const result = await response.json() as { comments?: Array<{ id: string; body: unknown; created?: string }> };
  return result.comments ?? [];
}

async function searchIssuesWith(
  request: <T>(path: string, body: unknown) => Promise<T>,
  jql: string,
  fields: string[],
  maxTotal: number,
): Promise<JiraIssue[]> {
  const issues: JiraIssue[] = [];
  let nextPageToken: string | undefined;
  const limit = Math.min(1000, Math.max(1, Math.floor(maxTotal)));
  do {
    const pageSize = Math.min(100, limit - issues.length);
    const body: Record<string, unknown> = { jql, fields, maxResults: pageSize };
    if (nextPageToken) body.nextPageToken = nextPageToken;
    const result = await request<JiraSearchResponse>('/rest/api/3/search/jql', body);
    issues.push(...(result.issues ?? []));
    nextPageToken = result.nextPageToken;
    if (result.isLast === true || !nextPageToken || (result.issues ?? []).length === 0) break;
  } while (issues.length < limit);
  return issues.slice(0, limit);
}

export async function searchIssues(jql: string, fields: string[], maxResults = 50): Promise<JiraIssue[]> {
  return searchIssuesWith(jiraPost, jql, fields, maxResults);
}

export async function searchIssuesAsUser(jql: string, fields: string[], maxResults = 50, accountId?: string): Promise<JiraIssue[]> {
  return searchIssuesWith((path, body) => jiraUserPost(path, body, accountId), jql, fields, maxResults);
}

export async function searchIssuesPageAsUser(
  jql: string,
  fields: string[],
  nextPageToken?: string,
  maxResults = 100,
  accountId?: string,
): Promise<JiraSearchResponse> {
  const body: Record<string, unknown> = {
    jql,
    fields,
    maxResults: Math.max(1, Math.min(100, Math.floor(maxResults))),
  };
  if (nextPageToken) body.nextPageToken = nextPageToken;
  return jiraUserPost<JiraSearchResponse>('/rest/api/3/search/jql', body, accountId);
}

export async function isInActiveSprint(issueKey: string, accountId?: string): Promise<boolean> {
  const result = await searchIssuesAsUser(`key = "${issueKey}" AND sprint in openSprints()`, ['key'], 1, accountId);
  return result.some((issue) => issue.key === issueKey);
}

export async function addComment(issueKey: string, text: string): Promise<void> {
  await jiraUserPost(`/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`, {
    body: {
      type: 'doc',
      version: 1,
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    },
  });
}

export async function linkIssues(sourceIssueKey: string, targetIssueKey: string, preferredName = 'Duplicate'): Promise<void> {
  let types: Array<{ name: string; inward: string; outward: string }> = [];
  try {
    const result = await jiraUserGet<{ issueLinkTypes?: Array<{ name: string; inward: string; outward: string }> }>('/rest/api/3/issueLinkType');
    types = result.issueLinkTypes ?? [];
  } catch (error) {
    // The link-type catalogue may require Jira administration access. Use only the standard
    // Jira link name in that case; the create-link endpoint remains the final authority.
    console.warn('ContextGuard could not read the Jira issue-link catalogue; using the standard link name.', error);
  }
  const preferred = types.find((item) => item.name.toLowerCase() === preferredName.toLowerCase());
  const selected = preferred ?? (preferredName.toLowerCase() === 'relates' ? types.find((item) => /relat/i.test(item.name)) : undefined);
  const linkTypeName = selected?.name ?? preferredName;
  if (preferredName.toLowerCase() === 'duplicate' && types.length > 0 && !selected) {
    throw new Error('This Jira site does not expose a Duplicate issue-link type. No substitute link was created.');
  }


  const source = await getIssueAsUser(sourceIssueKey);
  const alreadyLinked = (source.fields.issuelinks ?? []).some((link: any) => {
    const linkedKey = link.inwardIssue?.key ?? link.outwardIssue?.key;
    return linkedKey === targetIssueKey && String(link.type?.name ?? '').toLowerCase() === linkTypeName.toLowerCase();
  });
  if (alreadyLinked) return;

  // Jira's Duplicate link is directional: the duplicate is the outward issue and the canonical issue is inward.
  await jiraUserPost('/rest/api/3/issueLink', {
    type: { name: linkTypeName },
    inwardIssue: { key: targetIssueKey },
    outwardIssue: { key: sourceIssueKey },
  });
}

export async function transitionIssueToDone(issueKey: string): Promise<void> {
  const currentIssue = await getIssueAsUser(issueKey);
  if (currentIssue.fields.status?.statusCategory?.key === 'done') return;
  const result = await jiraUserGet<{ transitions?: Array<{ id: string; name: string; to?: { statusCategory?: { key?: string }; name?: string } }> }>(
    `/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions?expand=transitions.to`
  );
  const transitions = result.transitions ?? [];
  const target = transitions.find((item) => item.to?.statusCategory?.key === 'done')
    ?? transitions.find((item) => /done|close|resolve|complete/i.test(`${item.name} ${item.to?.name ?? ''}`));
  if (!target) throw new Error(`No available transition to a Done status was found for ${issueKey}.`);
  await jiraUserPost(`/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions`, { transition: { id: target.id } });
}

export async function createFollowUpIssue(
  issue: JiraIssue,
  requirement: string,
  sourceComment: string,
  idempotencyKey?: string,
): Promise<{ key: string }> {
  const existing = idempotencyKey
    ? await getActionRecord<{ state?: string; issueKey?: string; linked?: boolean; commented?: boolean }>(idempotencyKey)
    : undefined;
  let created = existing?.issueKey ? { key: existing.issueKey } : undefined;

  if (!created) {
    const projectId = issue.fields.project.id;
    const issueTypes = await jiraUserGet<Array<{ id: string; name: string; subtask?: boolean }>>(
      `/rest/api/3/issuetype/project?projectId=${encodeURIComponent(projectId)}`
    );
    const issueType = issueTypes.find((item) => item.name.toLowerCase() === 'task' && !item.subtask)
      ?? issueTypes.find((item) => item.name.toLowerCase() === 'story' && !item.subtask)
      ?? issueTypes.find((item) => !item.subtask);
    if (!issueType) throw new Error('No standard issue type is available in this project for a follow-up ticket.');

    const summary = `Follow-up: ${requirement}`.slice(0, 255);
    const descriptionText = [
      `Follow-up requirement identified from ${issue.key}.`,
      '',
      `Requirement: ${requirement}`,
      '',
      `Source issue: ${issue.key} - ${issue.fields.summary}`,
      '',
      `Context: ${sourceComment || 'No separate comment context was supplied.'}`,
    ].join('\n');
    created = await jiraUserPost<{ key: string }>('/rest/api/3/issue', {
      fields: {
        project: { id: projectId },
        issuetype: { id: issueType.id },
        summary,
        description: {
          type: 'doc',
          version: 1,
          content: descriptionText.split('\n').map((line) => ({
            type: 'paragraph',
            content: line ? [{ type: 'text', text: line }] : [],
          })),
        },
      },
    });
    if (idempotencyKey) await setActionRecord(idempotencyKey, { state: 'created', issueKey: created.key, linked: false, commented: false, createdAt: new Date().toISOString() });
  }

  let progress = idempotencyKey
    ? await getActionRecord<{ state?: string; issueKey?: string; linked?: boolean; commented?: boolean }>(idempotencyKey)
    : undefined;
  if (!progress?.linked) {
    await linkIssues(issue.key, created.key, 'Relates');
    if (idempotencyKey) {
      progress = { ...(progress ?? {}), state: 'created', issueKey: created.key, linked: true, commented: Boolean(progress?.commented) };
      await setActionRecord(idempotencyKey, progress);
    }
  }
  if (!progress?.commented) {
    await addComment(issue.key, `ContextGuard created follow-up ${created.key} for the additional requirement: ${requirement}`);
    if (idempotencyKey) {
      progress = { ...(progress ?? {}), state: 'created', issueKey: created.key, linked: true, commented: true };
      await setActionRecord(idempotencyKey, progress);
    }
  }
  if (idempotencyKey) await setActionRecord(idempotencyKey, { state: 'completed', issueKey: created.key, linked: true, commented: true, completedAt: new Date().toISOString() });
  return { key: created.key };
}


export async function addIssueLabel(issueKey: string, label: string): Promise<void> {
  const safeLabel = label.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 255);
  if (!safeLabel) throw new Error('A valid Jira label is required.');
  await jiraUserPut(`/rest/api/3/issue/${encodeURIComponent(issueKey)}`, {
    update: { labels: [{ add: safeLabel }] },
  });
}

export async function archiveIssues(issueKeys: string[]): Promise<{ archived: number; errors: unknown[] }> {
  if (issueKeys.length === 0) return { archived: 0, errors: [] };
  const response = await api.asUser().requestJira(route`/rest/api/3/issue/archive`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ issueIdsOrKeys: issueKeys.slice(0, 1000) }),
  });
  const data = response.status === 204 ? {} : await response.json().catch(() => ({} as any));
  if (!response.ok) {
    const message = JSON.stringify(data).slice(0, 500);
    throw new Error(`Jira archive request failed (${response.status}): ${message}`);
  }
  const errorPayload = (data as any).errors ?? {};
  const errors = Array.isArray(errorPayload) ? errorPayload : Object.entries(errorPayload).map(([code, details]) => ({ code, ...(details as object) }));
  const archived = Number((data as any).numberOfIssuesUpdated ?? (data as any).archived ?? (data as any).archivedIssues ?? 0);
  return { archived: Number.isFinite(archived) ? archived : 0, errors };
}

export function getProjectFromIssue(issue: JiraIssue): { id: string; key: string } {
  return { id: String(issue.fields.project.id), key: issue.fields.project.key };
}
