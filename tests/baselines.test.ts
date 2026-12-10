import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  searchPage: vi.fn(),
  actionRecords: new Map<string, any>(),
  baselines: new Map<string, any>(),
}));

vi.mock('../src/services/jira', () => ({
  searchIssuesPageAsUser: mocks.searchPage,
}));

vi.mock('../src/services/storage', () => ({
  getActionRecord: async (key: string) => mocks.actionRecords.get(key),
  setActionRecord: async (key: string, value: unknown) => { mocks.actionRecords.set(key, value); },
  getIssueBaseline: async (key: string) => mocks.baselines.get(key),
  setIssueBaseline: async (key: string, value: any) => {
    const existing = mocks.baselines.get(key);
    if (existing?.description?.trim() || !value.description?.trim()) return false;
    mocks.baselines.set(key, value);
    return true;
  },
}));

import { initializeProjectBaselines } from '../src/services/baselines';

function jiraIssue(key: string, summary: string, description: string) {
  return {
    id: key,
    key,
    fields: {
      summary,
      description: description ? { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: description }] }] } : '',
    },
  } as any;
}

describe('existing project baseline initialization', () => {
  beforeEach(() => {
    mocks.searchPage.mockReset();
    mocks.actionRecords.clear();
    mocks.baselines.clear();
  });

  it('captures non-empty first-observed descriptions and does not overwrite existing baselines', async () => {
    mocks.baselines.set('TEAM-2', {
      summary: 'Previously protected',
      description: 'The original baseline.',
      capturedAt: '2026-01-01T00:00:00.000Z',
      source: 'issue_created',
    });
    mocks.searchPage.mockResolvedValueOnce({
      issues: [
        jiraIssue('TEAM-1', 'New issue', 'A meaningful description.'),
        jiraIssue('TEAM-2', 'Updated summary', 'A changed description.'),
        jiraIssue('TEAM-3', 'No description', ''),
      ],
      isLast: true,
    });

    const result = await initializeProjectBaselines('team');

    expect(result).toMatchObject({
      projectKey: 'TEAM',
      scanned: 3,
      initialized: 1,
      alreadyInitialized: 1,
      missingDescription: 1,
      complete: true,
    });
    expect(mocks.baselines.get('TEAM-1').description).toBe('A meaningful description.');
    expect(mocks.baselines.get('TEAM-2').description).toBe('The original baseline.');
    expect(mocks.baselines.has('TEAM-3')).toBe(false);
  });

  it('resumes from a saved page token and accumulates progress across pages', async () => {
    mocks.searchPage
      .mockResolvedValueOnce({
        issues: [jiraIssue('TEAM-10', 'First', 'First baseline.')],
        nextPageToken: 'next-page',
        isLast: false,
      })
      .mockResolvedValueOnce({
        issues: [jiraIssue('TEAM-11', 'Second', 'Second baseline.')],
        isLast: true,
      });

    const first = await initializeProjectBaselines('TEAM');
    const second = await initializeProjectBaselines('TEAM');

    expect(first.complete).toBe(false);
    expect(second).toMatchObject({ scanned: 2, initialized: 2, complete: true });
    expect(mocks.searchPage.mock.calls[1][2]).toBe('next-page');
  });

  it('repairs a previously stored empty baseline with the first usable description', async () => {
    mocks.baselines.set('TEAM-20', { summary: 'Old blank baseline', description: '', capturedAt: '2026-01-01T00:00:00.000Z' });
    mocks.searchPage.mockResolvedValueOnce({ issues: [jiraIssue('TEAM-20', 'Now described', 'First useful description.')], isLast: true });

    const result = await initializeProjectBaselines('TEAM');

    expect(result.initialized).toBe(1);
    expect(mocks.baselines.get('TEAM-20').description).toBe('First useful description.');
  });
});
