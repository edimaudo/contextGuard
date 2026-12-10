import { assumeTrustedRoute } from '@forge/api';

/**
 * Validate a path assembled by ContextGuard and then mark it trusted for Forge's
 * fetch API. Dynamic path segments must be URI-encoded by their call sites.
 * We deliberately constrain the accepted API roots and reject traversal,
 * fragments, control characters and ambiguous path separators.
 */
export function trustedJiraRoute(path: string) {
  return trustedProductRoute(path, '/rest/api/3');
}

export function trustedConfluenceRoute(path: string) {
  return trustedProductRoute(path, '/wiki/rest/api');
}

function trustedProductRoute(path: string, root: string) {
  if (typeof path !== 'string' || (!path.startsWith(`${root}/`) && path !== root)) {
    throw new Error('ContextGuard blocked an unexpected Atlassian API route.');
  }
  if (path.includes('#') || path.includes('\\') || /[\u0000-\u001f\u007f]/.test(path) || /\s/.test(path)) {
    throw new Error('ContextGuard blocked an unsafe Atlassian API route.');
  }

  const [pathname, query] = path.split('?', 2);
  if (pathname.split('/').some((segment) => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return true;
    }
    return decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\');
  })) {
    throw new Error('ContextGuard blocked an unsafe Atlassian API path segment.');
  }

  if (query) {
    try {
      // Ensure percent-escapes are valid before Forge's trusted-route bypass.
      decodeURIComponent(query);
    } catch {
      throw new Error('ContextGuard blocked an invalid Atlassian API query string.');
    }
  }

  return assumeTrustedRoute(path);
}
