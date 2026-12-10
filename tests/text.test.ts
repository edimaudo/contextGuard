import { describe, expect, it } from 'vitest';
import { escapeJql, extractMarkupText, jaccardSimilarity, normalizeText, tokenize, wordCount } from '../src/shared/text';

describe('text utilities', () => {
  it('normalizes Atlassian Document Format text nodes', () => {
    const value = normalizeText({
      type: 'doc',
      version: 1,
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Add export support' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'for finance users' }] },
      ],
    });
    expect(value).toBe('Add export support for finance users');
  });

  it('tokenizes text without common stop words', () => {
    expect(tokenize('The new export workflow should support CSV and PDF')).toEqual([
      'new', 'export', 'workflow', 'support', 'csv', 'pdf',
    ]);
  });

  it('returns bounded Jaccard similarity and handles empty text', () => {
    expect(jaccardSimilarity('export CSV reports', 'export CSV reports')).toBe(1);
    expect(jaccardSimilarity('', 'export CSV reports')).toBe(0);
    expect(jaccardSimilarity('CSV reports', 'PDF invoices')).toBeGreaterThanOrEqual(0);
    expect(jaccardSimilarity('CSV reports', 'PDF invoices')).toBeLessThanOrEqual(1);
  });

  it('counts words after normalizing whitespace', () => {
    expect(wordCount('  Split   this requirement into backlog work  ')).toBe(6);
  });

  it('escapes JQL string values', () => {
    expect(escapeJql('R&D "Export" \\ API')).toBe('R&D \\"Export\\" \\\\ API');
  });

  it('extracts readable text from Confluence storage markup', () => {
    expect(extractMarkupText('<p>Decision: use <strong>Postgres</strong></p><p>Do not duplicate.</p>')).toBe('Decision: use Postgres Do not duplicate.');
  });
});
