import { describe, expect, it } from 'vitest';
import { mapTeamworkGraphPayload } from '../src/services/teamworkGraph';

describe('Teamwork Graph context mapping', () => {
  it('maps linked pull requests, deployments and designs into issue context', () => {
    const mapped = mapTeamworkGraphPayload({
      data: {
        pullRequests: { edges: [{ node: { id: 'pr-1', title: 'Add invoice export', description: 'Implements the CSV export.', url: 'https://bitbucket.org/acme/app/pull-requests/1', status: 'OPEN' } }] },
        deployments: { edges: [{ node: { id: 'deploy-1', displayName: 'Production deployment', description: 'Release 2.4', url: 'https://example.com/deployments/24', state: 'SUCCESSFUL', environment: { displayName: 'Production' } } }] },
        designs: { edges: [{ node: { id: 'design-1', displayName: 'Invoice export flow', description: 'Approved design', url: 'https://figma.com/file/abc', status: 'CURRENT' } }] },
      },
    });

    expect(mapped).toHaveLength(3);
    expect(mapped.map((item) => item.type)).toEqual(['pull_request', 'deployment', 'design']);
    expect(mapped[0].url).toContain('bitbucket.org');
    expect(mapped[1].description).toContain('Environment: Production');
    expect(mapped.every((item) => item.source === 'Teamwork Graph')).toBe(true);
  });

  it('drops malformed records and unsafe link protocols', () => {
    const mapped = mapTeamworkGraphPayload({
      data: {
        pullRequests: { edges: [
          { node: { id: 'pr-2', title: 'Valid record', url: 'javascript:alert(1)' } },
          { node: { title: 'Missing identity' } },
        ] },
      },
    });

    expect(mapped).toHaveLength(1);
    expect(mapped[0].title).toBe('Valid record');
    expect(mapped[0].url).toBeUndefined();
  });

  it('handles empty and partially returned graph data', () => {
    expect(mapTeamworkGraphPayload({ data: {}, errors: [{ message: 'A connector is not enabled.' }] })).toEqual([]);
  });
});
