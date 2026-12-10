import { describe, expect, it } from 'vitest';
import { rankIssueCandidates, rankPages } from '../src/services/analysis';
import type { ConfluencePage, JiraIssue } from '../src/shared/types';

function issue(key: string, summary: string, description = ''): JiraIssue {
  return {
    id: key,
    key,
    fields: {
      summary,
      description,
      project: { id: '10000', key: 'TEAM' },
      status: { name: 'To Do', statusCategory: { key: 'new' } },
    },
  };
}

describe('candidate ranking', () => {
  it('ranks strong Jira text matches first and excludes the current issue', () => {
    const current = issue('TEAM-10', 'Add CSV export to finance reports', 'Finance users can export account reports as CSV.');
    const candidates = [
      issue('TEAM-10', 'Add CSV export to finance reports'),
      issue('TEAM-11', 'Add CSV export to finance reports', 'Finance users can export account reports as CSV.'),
      issue('TEAM-12', 'Update button spacing', 'Improve the settings page layout.'),
    ];
    const ranked = rankIssueCandidates(current, candidates);
    expect(ranked.map((candidate) => candidate.issue.key)).toEqual(['TEAM-11']);
    expect(ranked[0].similarity).toBeGreaterThan(0.8);
  });

  it('ranks relevant Confluence pages and ignores unrelated content', () => {
    const current = issue('TEAM-20', 'Add CSV export to finance reports', 'Finance users need a CSV download.');
    const pages: ConfluencePage[] = [
      { id: '1', title: 'Finance export decision', text: 'The finance report export will support CSV files.', url: 'https://example.atlassian.net/wiki/1' },
      { id: '2', title: 'Office seating plan', text: 'The office will add more meeting rooms.', url: 'https://example.atlassian.net/wiki/2' },
    ];
    const ranked = rankPages(current, pages);
    expect(ranked.map((candidate) => candidate.page.id)).toEqual(['1']);
  });

  it('retains an explicitly linked requirements page even when its text has low similarity', () => {
    const current = issue('TEAM-21', 'Add CSV export to finance reports', 'Finance users need a CSV download.');
    const pages: ConfluencePage[] = [
      { id: 'linked', title: 'Architecture decision record 2021', text: 'This page describes the historical service topology and database choice.', url: 'https://example.atlassian.net/wiki/linked', linked: true },
      { id: 'unrelated', title: 'Office seating plan', text: 'The office will add more meeting rooms.', url: 'https://example.atlassian.net/wiki/unrelated' },
    ];
    const ranked = rankPages(current, pages);
    expect(ranked.map((candidate) => candidate.page.id)).toEqual(['linked']);
  });
});
