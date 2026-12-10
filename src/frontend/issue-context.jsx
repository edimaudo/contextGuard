import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  Heading,
  Inline,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';

function IssueContextApp() {
  const context = useProductContext();
  const issueKey = context?.extension?.issue?.key ?? context?.issue?.key;
  const [findings, setFindings] = useState([]);
  const [connectedContext, setConnectedContext] = useState([]);
  const [linkedConfluencePages, setLinkedConfluencePages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [workingId, setWorkingId] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!issueKey) return;
    setLoading(true);
    setError('');
    try {
      const result = await invoke('getIssueFindings', { issueKey });
      setFindings(Array.isArray(result) ? result : (result?.findings ?? []));
      setConnectedContext(result?.connectedContext ?? []);
      setLinkedConfluencePages(result?.linkedConfluencePages ?? []);
    } catch (err) {
      setError(err?.message || 'ContextGuard could not load issue findings.');
    } finally {
      setLoading(false);
    }
  }, [issueKey]);

  useEffect(() => {
    if (issueKey) load();
  }, [issueKey, load]);

  const performAction = async (finding, action) => {
    setWorkingId(finding.id);
    setMessage('');
    setError('');
    try {
      const result = await invoke('resolveFinding', { issueKey, findingId: finding.id, action });
      setMessage(result?.message || 'Action completed.');
      await load();
    } catch (err) {
      setError(err?.message || 'The action could not be completed. Check Jira permissions and try again.');
    } finally {
      setWorkingId('');
    }
  };

  if (!context || !issueKey) {
    return <Stack space="space.200"><Text>Loading Jira issue context…</Text></Stack>;
  }
  if (loading) return <Spinner label="Loading ContextGuard findings" />;

  return (
    <Stack space="space.200">
      {error ? <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage> : null}
      {message ? <SectionMessage appearance="success"><Text>{message}</Text></SectionMessage> : null}
      {linkedConfluencePages.length > 0 ? (
        <Stack space="space.100">
          <Heading size="small">Linked Confluence requirements</Heading>
          {linkedConfluencePages.map((page) => (
            <Stack key={page.id} space="space.050">
              {page.url ? <Link href={page.url}>{page.title}</Link> : <Text>{page.title}</Text>}
              {page.spaceKey ? <Text>{`Space: ${page.spaceKey}`}</Text> : null}
              {page.text ? <Text>{page.text.slice(0, 320)}</Text> : null}
            </Stack>
          ))}
        </Stack>
      ) : null}
      {connectedContext.length > 0 ? (
        <Stack space="space.150">
          <Inline alignBlock="center" space="space.100">
            <Heading size="small">Connected delivery context</Heading>
            <Lozenge appearance="discovery">{`${connectedContext.length} linked`}</Lozenge>
          </Inline>
          <Text>Related engineering activity retrieved from Teamwork Graph and filtered to information you can access.</Text>
          {connectedContext.map((item) => (
            <Stack key={`${item.type}:${item.id}`} space="space.050">
              <Inline alignBlock="center" space="space.100" shouldWrap>
                <Lozenge appearance="default">{item.type === 'pull_request' ? 'Pull request' : item.type === 'deployment' ? 'Deployment' : 'Design'}</Lozenge>
                {item.status ? <Text>{item.status}</Text> : null}
              </Inline>
              {item.url ? <Link href={item.url}>{item.title}</Link> : <Text>{item.title}</Text>}
              {item.description ? <Text>{item.description}</Text> : null}
            </Stack>
          ))}
        </Stack>
      ) : null}
      {findings.length === 0 ? (
        <Text>No actionable duplicate, prior-decision or scope-drift finding is currently open.</Text>
      ) : (
        <Stack space="space.300">
          <Inline alignBlock="center" space="space.100">
            <Lozenge appearance="information">{`${findings.length} actionable`}</Lozenge>
            <Text>ContextGuard found items that may need attention.</Text>
          </Inline>
          {findings.map((finding) => (
            <Stack key={finding.id} space="space.150">
              <Inline alignBlock="center" space="space.100">
                <Lozenge appearance={finding.type === 'scope_drift' ? 'warning' : finding.type === 'duplicate' ? 'danger' : 'discovery'}>
                  {finding.type === 'scope_drift' ? 'Scope expansion' : finding.type === 'duplicate' ? 'Possible duplicate' : 'Prior decision'}
                </Lozenge>
                <Text>{Math.round((finding.confidence || 0) * 100)}% confidence</Text>
              </Inline>
              <Heading size="small">{finding.targetTitle || finding.summary}</Heading>
              <Text>{finding.summary}</Text>
              <Text>{finding.reason}</Text>
              {finding.evidence?.length ? (
                <Stack space="space.050">
                  <Heading size="small">Evidence</Heading>
                  {finding.evidence.map((item, index) => <Text key={`${finding.id}-evidence-${index}`}>• {item}</Text>)}
                </Stack>
              ) : null}
              {finding.targetType === 'confluence' && finding.targetUrl ? <Link href={finding.targetUrl}>Open Confluence decision</Link> : null}
              <Inline space="space.100" shouldWrap>
                {finding.type === 'duplicate' ? (
                  <Button appearance="primary" isDisabled={workingId === finding.id} onClick={() => performAction(finding, 'link-close')}>
                    Link, reference & close
                  </Button>
                ) : null}
                {finding.type === 'prior_decision' ? (
                  <Button appearance="primary" isDisabled={workingId === finding.id} onClick={() => performAction(finding, 'reference')}>
                    Reference decision
                  </Button>
                ) : null}
                {finding.type === 'scope_drift' ? (
                  <>
                    <Button appearance="primary" isDisabled={workingId === finding.id} onClick={() => performAction(finding, 'split')}>
                      Spin off to backlog
                    </Button>
                    <Button appearance="default" isDisabled={workingId === finding.id} onClick={() => performAction(finding, 'accept')}>
                      Accept into sprint
                    </Button>
                  </>
                ) : null}
                <Button appearance="subtle" isDisabled={workingId === finding.id} onClick={() => performAction(finding, 'dismiss')}>
                  Dismiss
                </Button>
              </Inline>
            </Stack>
          ))}
        </Stack>
      )}
      <Inline alignBlock="center" space="space.100">
        <Button appearance="subtle" onClick={load}>Refresh findings</Button>
        {workingId ? <Spinner label="Applying ContextGuard action" /> : null}
      </Inline>
    </Stack>
  );
}

ForgeReconciler.render(<IssueContextApp />);
