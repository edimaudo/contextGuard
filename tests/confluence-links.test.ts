import { describe, expect, it } from 'vitest';
import { extractConfluencePageId, legacyConfluencePageReference } from '../src/shared/confluenceLinks';

describe('linked Confluence page references', () => {
  it('extracts page IDs from current Confluence Cloud URLs', () => {
    expect(extractConfluencePageId('https://example.atlassian.net/wiki/spaces/ENG/pages/123456789/Release+Plan'))
      .toBe('123456789');
  });

  it('extracts page IDs from classic viewpage.action links', () => {
    expect(extractConfluencePageId('https://example.atlassian.net/wiki/pages/viewpage.action?pageId=98765'))
      .toBe('98765');
  });

  it('does not treat unrelated pages routes as Confluence content', () => {
    expect(extractConfluencePageId('https://example.com/pages/98765')).toBeUndefined();
    expect(extractConfluencePageId('not a URL')).toBeUndefined();
  });

  it('resolves legacy display links into a space and page title', () => {
    expect(legacyConfluencePageReference('https://example.atlassian.net/wiki/display/ENG/Architecture+Decision+Record'))
      .toEqual({ spaceKey: 'ENG', title: 'Architecture Decision Record' });
  });
});
