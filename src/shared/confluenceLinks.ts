export function extractConfluencePageId(value: string): string | undefined {
  try {
    const url = new URL(value);
    const path = decodeURIComponent(url.pathname);
    const isConfluencePath = /\/wiki\//i.test(path)
      || /\/display\//i.test(path)
      || /viewpage\.action/i.test(path)
      || /\/spaces\/[^/]+\/pages\/\d+/i.test(path);
    if (!isConfluencePath) return undefined;
    const queryId = url.searchParams.get('pageId') ?? url.searchParams.get('pageID');
    if (queryId && /^\d+$/.test(queryId)) return queryId;
    const modern = path.match(/\/pages\/(\d+)(?:\/|$)/i);
    if (modern?.[1]) return modern[1];
    return undefined;
  } catch {
    return undefined;
  }
}

export function legacyConfluencePageReference(value: string): { spaceKey: string; title: string } | undefined {
  try {
    const url = new URL(value);
    const path = decodeURIComponent(url.pathname);
    const match = path.match(/\/display\/([^/]+)\/(.+)$/i);
    if (!match) return undefined;
    const title = match[2].replace(/\+/g, ' ').replace(/\/$/, '').trim();
    if (!match[1] || !title) return undefined;
    return { spaceKey: match[1], title };
  } catch {
    return undefined;
  }
}
