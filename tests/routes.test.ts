import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/api', () => ({ assumeTrustedRoute: (path: string) => path }));

import { trustedConfluenceRoute, trustedJiraRoute } from '../src/services/routes';

describe('Atlassian API route validation', () => {
  it('accepts validated Jira API paths and query strings', () => {
    expect(trustedJiraRoute('/rest/api/3/issue/TEAM-123?fields=summary%2Cdescription'))
      .toBe('/rest/api/3/issue/TEAM-123?fields=summary%2Cdescription');
  });

  it('accepts validated Confluence search routes', () => {
    expect(trustedConfluenceRoute('/wiki/rest/api/search?cql=text%20~%20%22export%22&limit=8'))
      .toBe('/wiki/rest/api/search?cql=text%20~%20%22export%22&limit=8');
  });

  it('rejects routes outside the expected Atlassian API root', () => {
    expect(() => trustedJiraRoute('/rest/api/2/issue/TEAM-123')).toThrow();
    expect(() => trustedConfluenceRoute('https://example.com/wiki/rest/api/content')).toThrow();
  });

  it('rejects path traversal, encoded path separators and fragments', () => {
    expect(() => trustedJiraRoute('/rest/api/3/issue/../myself')).toThrow();
    expect(() => trustedJiraRoute('/rest/api/3/issue/%2Fadmin')).toThrow();
    expect(() => trustedConfluenceRoute('/wiki/rest/api/content/12#private')).toThrow();
  });
});
