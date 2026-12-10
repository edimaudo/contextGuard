import api from '@forge/api';
import { trustedConfluenceRoute } from './routes';
import type { ConfluencePage } from '../shared/types';
import { extractMarkupText } from '../shared/text';
import { extractConfluencePageId, legacyConfluencePageReference } from '../shared/confluenceLinks';
import { getRecentCommentsAsUser, getRemoteLinksAsUser } from './jira';

async function confluenceGet<T>(path: string, user: boolean | string = false): Promise<T> {
  const client = typeof user === 'string' ? api.asUser(user) : user ? api.asUser() : api.asApp();
  const response = await client.requestConfluence(trustedConfluenceRoute(path), { headers: { Accept: 'application/json' } });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`Confluence request failed (${response.status}): ${detail.slice(0, 400)}`);
  }
  return response.json() as Promise<T>;
}

export async function canViewConfluencePage(pageId: string): Promise<boolean> {
  if (!/^\d+$/.test(String(pageId))) return false;
  try {
    await confluenceGet(`/wiki/rest/api/content/${encodeURIComponent(pageId)}?expand=id`, true);
    return true;
  } catch {
    return false;
  }
}

function safeCql(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

async function readConfluencePage(pageId: string, user: boolean | string = false): Promise<ConfluencePage | null> {
  if (!/^\d+$/.test(pageId)) return null;
  try {
    const detail = await confluenceGet<any>(`/wiki/rest/api/content/${encodeURIComponent(pageId)}?expand=body.storage,space,version`, user);
    const rawBody = detail.body?.storage?.value ?? '';
    const webPath = detail._links?.webui ?? '';
    const base = detail._links?.base ?? '';
    return {
      id: String(detail.id ?? pageId),
      title: String(detail.title ?? 'Untitled page'),
      url: webPath.startsWith('http') ? webPath : `${base}${webPath}`,
      text: extractMarkupText(String(rawBody)).slice(0, 9000),
      spaceKey: detail.space?.key,
      linked: true,
    };
  } catch (error) {
    console.warn('ContextGuard could not retrieve linked Confluence page', { pageId, error });
    return null;
  }
}

function collectUrls(value: unknown, output: string[], depth = 0): void {
  if (depth > 20 || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) collectUrls(item, output, depth + 1);
    return;
  }
  if (typeof value === 'string') {
    const matches = value.match(/https?:\/\/[^\s<>"')\]]+/gi) ?? [];
    output.push(...matches);
    return;
  }
  if (typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  for (const [key, child] of Object.entries(record)) {
    if ((key === 'url' || key === 'href') && typeof child === 'string') output.push(child);
    else collectUrls(child, output, depth + 1);
  }
}

async function resolveLinkedPageId(value: string, accountId?: string): Promise<string | undefined> {
  const directId = extractConfluencePageId(value);
  if (directId) return directId;
  const legacy = legacyConfluencePageReference(value);
  if (!legacy) return undefined;
  const cql = `type = page AND space = "${safeCql(legacy.spaceKey)}" AND title = "${safeCql(legacy.title)}"`;
  try {
    const result = await confluenceGet<{ results?: Array<any> }>(
      `/wiki/rest/api/search?cql=${encodeURIComponent(cql)}&limit=3`,
      accountId ?? true,
    );
    const matches = (result.results ?? []).map((item) => item.content ?? item);
    const exact = matches.find((item) => String(item.title ?? '').toLowerCase() === legacy.title.toLowerCase());
    const id = String(exact?.id ?? matches[0]?.id ?? '');
    return /^\d+$/.test(id) ? id : undefined;
  } catch (error) {
    console.warn('ContextGuard could not resolve a legacy Confluence link', { value, error });
    return undefined;
  }
}

/** Retrieve explicitly linked Confluence pages before broad text search results. */
export async function getIssueLinkedConfluencePages(
  issueKey: string,
  issueDescription?: unknown,
  accountId?: string,
): Promise<ConfluencePage[]> {
  const remoteLinks = await getRemoteLinksAsUser(issueKey, accountId).catch((error) => {
    console.warn('ContextGuard could not inspect Jira remote links', { issueKey, error });
    return [];
  });
  const urls: string[] = [];
  for (const link of remoteLinks) {
    const appText = `${link.application?.name ?? ''} ${link.application?.type ?? ''}`;
    const linkUrl = String(link.object?.url ?? '');
    if (/confluence/i.test(appText) || extractConfluencePageId(linkUrl) || legacyConfluencePageReference(linkUrl)) urls.push(linkUrl);
  }
  collectUrls(issueDescription, urls);
  const recentComments = await getRecentCommentsAsUser(issueKey, 30, accountId).catch((error) => {
    console.warn('ContextGuard could not inspect issue comments for linked Confluence pages', { issueKey, error });
    return [];
  });
  for (const comment of recentComments) collectUrls(comment.body, urls);
  const uniqueUrls = [...new Set(urls.map((url) => url.trim()).filter(Boolean))].slice(0, 40);
  const resolvedIds = await Promise.all(uniqueUrls.map((url) => resolveLinkedPageId(url, accountId)));
  const pageIds = [...new Set(resolvedIds.filter((id): id is string => Boolean(id)))].slice(0, 15);
  const userContext = accountId ?? true;
  const pages = await Promise.all(pageIds.map((id) => readConfluencePage(id, userContext)));
  return pages.filter((page): page is ConfluencePage => Boolean(page));
}

export async function searchConfluencePages(
  queryText: string,
  spaceKeys: string[] = [],
  limit = 8,
  asUser: boolean | string = true,
): Promise<ConfluencePage[]> {
  const terms = queryText.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 3).slice(0, 6);
  if (terms.length === 0) return [];
  const phrase = terms.slice(0, 4).join(' ');
  const clauses = [`type = page`, `text ~ "${safeCql(phrase)}"`];
  if (spaceKeys.length > 0) {
    const spaces = spaceKeys.map((key) => `"${safeCql(key)}"`).join(', ');
    clauses.push(`space in (${spaces})`);
  }
  const cql = clauses.join(' AND ');
  const path = `/wiki/rest/api/search?cql=${encodeURIComponent(cql)}&limit=${Math.min(limit, 25)}`;
  const result = await confluenceGet<{ results?: Array<any>; _links?: { base?: string } }>(path, asUser);
  const entries = result.results ?? [];
  const pages = await Promise.all(entries.slice(0, limit).map(async (item): Promise<ConfluencePage | null> => {
    const content = item.content ?? item;
    const id = String(content.id ?? item.id ?? '');
    if (!id) return null;
    try {
      const detail = await confluenceGet<any>(`/wiki/rest/api/content/${encodeURIComponent(id)}?expand=body.storage,space,version`, asUser);
      const rawBody = detail.body?.storage?.value ?? item.body?.storage?.value ?? item.excerpt ?? '';
      const urlPath = detail._links?.webui ?? content._links?.webui ?? item.url ?? '';
      const base = detail._links?.base ?? result._links?.base ?? '';
      return {
        id,
        title: String(detail.title ?? content.title ?? item.title ?? 'Untitled page'),
        url: urlPath.startsWith('http') ? urlPath : `${base}${urlPath}`,
        text: extractMarkupText(String(rawBody)).slice(0, 9000),
        spaceKey: detail.space?.key,
        linked: false,
      };
    } catch (error) {
      console.warn('ContextGuard could not retrieve Confluence page body', { pageId: id, error });
      return {
        id,
        title: String(content.title ?? item.title ?? 'Untitled page'),
        url: String(item.url ?? ''),
        text: extractMarkupText(String(item.excerpt ?? '')).slice(0, 1500),
        linked: false,
      };
    }
  }));
  return pages.filter((page): page is ConfluencePage => Boolean(page));
}

export function mergeConfluencePages(linked: ConfluencePage[], searched: ConfluencePage[]): ConfluencePage[] {
  const merged = new Map<string, ConfluencePage>();
  for (const page of searched) merged.set(page.id, page);
  for (const page of linked) merged.set(page.id, { ...page, linked: true });
  return [...merged.values()];
}
