import React, { useCallback, useEffect, useMemo, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Button,
  Heading,
  Inline,
  Label,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  Textfield,
  Toggle,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const CATEGORY_LABELS = {
  archive_candidate: 'Archive candidates',
  unblocked_ready: 'Unblocked ready items',
  stale_active: 'Stale active work',
  zombie_sprint: 'Zombie sprint items',
};

function Metric({ value, label }) {
  return (
    <Stack space="space.050">
      <Heading size="xlarge">{Number(value || 0).toLocaleString()}</Heading>
      <Text>{label}</Text>
    </Stack>
  );
}

function ProjectSettingsApp() {
  const context = useProductContext();
  const project = context?.extension?.project ?? context?.project;
  const projectId = project?.id ? String(project.id) : '';
  const projectKey = project?.key ? String(project.key).toUpperCase() : '';

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [auditing, setAuditing] = useState(false);
  const [initializingBaselines, setInitializingBaselines] = useState(false);
  const [workingItem, setWorkingItem] = useState('');
  const [confirmingArchiveId, setConfirmingArchiveId] = useState('');
  const [staleDays, setStaleDays] = useState('45');
  const [spaceKeys, setSpaceKeys] = useState('');
  const [activeSprintOnly, setActiveSprintOnly] = useState(true);
  const [duplicateDetectionEnabled, setDuplicateDetectionEnabled] = useState(true);
  const [scopeDriftEnabled, setScopeDriftEnabled] = useState(true);
  const [backlogAuditEnabled, setBacklogAuditEnabled] = useState(true);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!projectId || !projectKey) return;
    setLoading(true);
    setError('');
    try {
      const result = await invoke('getProjectSettings', { projectId, projectKey });
      setData(result);
      const config = result?.config ?? {};
      setStaleDays(String(config.staleDays ?? 45));
      setSpaceKeys((config.confluenceSpaceKeys ?? []).join(', '));
      setActiveSprintOnly(Boolean(config.activeSprintOnly));
      setDuplicateDetectionEnabled(Boolean(config.duplicateDetectionEnabled));
      setScopeDriftEnabled(Boolean(config.scopeDriftEnabled));
      setBacklogAuditEnabled(Boolean(config.backlogAuditEnabled));
    } catch (err) {
      setError(err?.message || 'ContextGuard could not load project settings.');
    } finally {
      setLoading(false);
    }
  }, [projectId, projectKey]);

  useEffect(() => { if (projectId && projectKey) load(); }, [projectId, projectKey, load]);

  const save = async () => {
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await invoke('saveProjectSettings', {
        projectId,
        projectKey,
        staleDays: Number(staleDays),
        confluenceSpaceKeys: spaceKeys,
        activeSprintOnly,
        duplicateDetectionEnabled,
        scopeDriftEnabled,
        backlogAuditEnabled,
      });
      setNotice('ContextGuard settings saved.');
      await load();
    } catch (err) {
      setError(err?.message || 'Settings could not be saved. Project administration permission may be required.');
    } finally {
      setSaving(false);
    }
  };

  const runAudit = async () => {
    setAuditing(true);
    setError('');
    setNotice('');
    try {
      const result = await invoke('runAuditNow', { projectId, projectKey });
      setNotice(`Audit complete. Scanned ${result.scanned} issues and refreshed ${result.candidates} triage candidates.`);
      await load();
    } catch (err) {
      setError(err?.message || 'The backlog audit failed.');
    } finally {
      setAuditing(false);
    }
  };


  const initializeBaselines = async () => {
    setInitializingBaselines(true);
    setError('');
    setNotice('');
    try {
      let result;
      // Process a bounded number of Jira pages per invocation so a large project
      // does not exceed a single Forge resolver's execution window.
      for (let page = 0; page < 10; page += 1) {
        result = await invoke('initializeProjectBaselines', { projectId, projectKey });
        if (result.complete) break;
      }
      const progressNote = result?.complete
        ? ' All matching issues have been processed.'
        : ' More issues remain. Run this action again to continue from the saved position.';
      setNotice(`Baseline initialization: ${result.scanned} scanned, ${result.initialized} new, ${result.alreadyInitialized} already protected, ${result.missingDescription} skipped because the issue has no description.${progressNote}`);
    } catch (err) {
      setError(err?.message || 'Existing issue baselines could not be initialized.');
    } finally {
      setInitializingBaselines(false);
    }
  };

  const triage = async (item, action) => {
    if (action === 'archive' && confirmingArchiveId !== item.id) {
      setConfirmingArchiveId(item.id);
      return;
    }
    setWorkingItem(item.id);
    setError('');
    setNotice('');
    try {
      const result = await invoke('triageAction', { projectId, projectKey, itemId: item.id, action });
      setNotice(result?.message || 'Triage action completed.');
      setConfirmingArchiveId('');
      await load();
    } catch (err) {
      setError(err?.message || 'The triage action failed.');
      setConfirmingArchiveId('');
    } finally {
      setWorkingItem('');
    }
  };

  const queue = data?.queue ?? [];
  const pendingQueue = queue.filter((item) => item.status === 'pending' || item.status === 'snoozed');
  const openQueueCount = queue.filter((item) => item.status === 'pending').length;
  const snoozedQueueCount = queue.filter((item) => item.status === 'snoozed').length;
  const groups = useMemo(() => Object.keys(CATEGORY_LABELS).map((category) => ({
    category,
    label: CATEGORY_LABELS[category],
    items: pendingQueue.filter((item) => item.category === category),
  })), [pendingQueue]);

  if (!context || !projectId || !projectKey) {
    return <SectionMessage appearance="warning" title="Project context unavailable"><Text>Open ContextGuard from a Jira project settings page.</Text></SectionMessage>;
  }
  if (loading) return <Spinner label="Loading ContextGuard project settings" />;

  return (
    <Stack space="space.300">
      <Stack space="space.050">
        <Heading size="xlarge">ContextGuard</Heading>
        <Text>Backlog health and sprint-scope protection for {projectKey}.</Text>
      </Stack>
      {error ? <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage> : null}
      {notice ? <SectionMessage appearance="success"><Text>{notice}</Text></SectionMessage> : null}
      <Inline alignBlock="center" space="space.200" shouldWrap>
        <Button appearance="primary" isDisabled={auditing} onClick={runAudit}>
          {auditing ? 'Running audit…' : 'Run backlog audit now'}
        </Button>
        {auditing ? <Spinner label="Running backlog audit" /> : null}
        <Text>{data?.config?.backlogAuditEnabled ? 'Weekly backlog auditing is enabled for this project.' : 'Weekly backlog auditing is disabled for this project.'}</Text>
      </Inline>

      <Tabs id="contextguard-project-settings-tabs" defaultSelected={0}>
        <TabList>
          <Tab>Overview</Tab>
          <Tab>Triage queue</Tab>
          <Tab>Rules</Tab>
        </TabList>
        <TabPanel>
          <Stack space="space.300">
            <Heading size="medium">Impact metrics</Heading>
            <Inline space="space.400" shouldWrap>
              <Metric value={data?.metrics?.duplicatesResolved} label="Duplicates resolved" />
              <Metric value={data?.metrics?.scopeItemsSplitOff} label="Scope items split off" />
              <Metric value={data?.metrics?.staleTicketsArchived} label="Stale tickets archived" />
              <Metric value={data?.metrics?.auditsRun} label="Audits completed" />
            </Inline>
            <Text>Last audit: {data?.metrics?.lastAuditAt ? new Date(data.metrics.lastAuditAt).toLocaleString() : 'Not yet run'}</Text>
            <Heading size="medium">Existing issue scope protection</Heading>
            <Text>New issues receive a scope baseline automatically. Run this for existing non-Done issues to capture their current descriptions as first-observed baselines. This cannot reconstruct changes made before initialization. Later baselines are never overwritten.</Text>
            <Inline alignBlock="center" space="space.150" shouldWrap>
              <Button appearance="primary" isDisabled={initializingBaselines} onClick={initializeBaselines}>
                {initializingBaselines ? 'Initializing…' : 'Initialize existing issue baselines'}
              </Button>
              {initializingBaselines ? <Spinner label="Initializing existing issue baselines" /> : null}
            </Inline>
            <Heading size="medium">Current triage</Heading>
            <Inline space="space.200" shouldWrap>
              <Inline alignBlock="center" space="space.050"><Text>Open candidates</Text><Badge appearance="important">{openQueueCount}</Badge></Inline>
              <Lozenge appearance="discovery">{`${snoozedQueueCount} snoozed`}</Lozenge>
            </Inline>
            <Text>Use the triage queue to inspect each candidate and decide whether to archive, snooze or keep it.</Text>
          </Stack>
        </TabPanel>
        <TabPanel>
          <Stack space="space.300">
            <Heading size="medium">Triage queue</Heading>
            {groups.map((group) => (
              <Stack key={group.category} space="space.150">
                <Inline alignBlock="center" space="space.100">
                  <Heading size="small">{group.label}</Heading>
                  <Badge>{group.items.length}</Badge>
                </Inline>
                {group.items.length === 0 ? <Text>No items in this category.</Text> : null}
                {group.items.map((item) => (
                  <Stack key={item.id} space="space.100">
                    <Heading size="small">{item.issueKey}: {item.summary}</Heading>
                    <Text>{item.reason}</Text>
                    <Text>Last updated: {item.updatedAt ? new Date(item.updatedAt).toLocaleDateString() : 'Unknown'}</Text>
                    {item.status === 'snoozed' ? <Lozenge appearance="discovery">Snoozed until {item.snoozedUntil ? new Date(item.snoozedUntil).toLocaleDateString() : 'expiry'}</Lozenge> : null}
                    <Inline space="space.100" shouldWrap>
                      {item.category === 'archive_candidate' ? (
                        confirmingArchiveId === item.id ? (
                          <>
                            <Text>Confirm archiving {item.issueKey}? This removes it from the active Jira project backlog.</Text>
                            <Button appearance="danger" isDisabled={workingItem === item.id} onClick={() => triage(item, 'archive')}>Confirm archive</Button>
                            <Button appearance="subtle" onClick={() => setConfirmingArchiveId('')}>Cancel</Button>
                          </>
                        ) : (
                          <Button appearance="danger" isDisabled={workingItem === item.id} onClick={() => triage(item, 'archive')}>Archive</Button>
                        )
                      ) : null}
                      <Button appearance="default" isDisabled={workingItem === item.id} onClick={() => triage(item, 'snooze')}>Snooze 30 days</Button>
                      <Button appearance="subtle" isDisabled={workingItem === item.id} onClick={() => triage(item, 'keep')}>Keep</Button>
                    </Inline>
                  </Stack>
                ))}
              </Stack>
            ))}
          </Stack>
        </TabPanel>
        <TabPanel>
          <Stack space="space.200">
            <Heading size="medium">Detection rules</Heading>
            <Text>Changes to these settings require Jira project administration permission.</Text>
            <Stack space="space.100">
              <Label labelFor="stale-days">Stale issue threshold (days)</Label>
              <Textfield id="stale-days" type="number" value={staleDays} onChange={(event) => setStaleDays(event.target.value)} />
            </Stack>
            <Stack space="space.100">
              <Label labelFor="confluence-spaces">Confluence space keys (comma-separated, optional)</Label>
              <Textfield id="confluence-spaces" value={spaceKeys} onChange={(event) => setSpaceKeys(event.target.value)} placeholder="ENG, ARCH, PRODUCT" />
              <Text>Leave empty to search Confluence pages available to the app installation.</Text>
            </Stack>
            <Inline alignBlock="center" space="space.150">
              <Toggle id="active-sprint-only" isChecked={activeSprintOnly} onChange={() => setActiveSprintOnly((previous) => !previous)} />
              <Label labelFor="active-sprint-only">Only detect scope drift in active sprints</Label>
            </Inline>
            <Inline alignBlock="center" space="space.150">
              <Toggle id="duplicate-enabled" isChecked={duplicateDetectionEnabled} onChange={() => setDuplicateDetectionEnabled((previous) => !previous)} />
              <Label labelFor="duplicate-enabled">Duplicate and prior-decision detection</Label>
            </Inline>
            <Inline alignBlock="center" space="space.150">
              <Toggle id="scope-enabled" isChecked={scopeDriftEnabled} onChange={() => setScopeDriftEnabled((previous) => !previous)} />
              <Label labelFor="scope-enabled">Sprint scope-drift detection</Label>
            </Inline>
            <Inline alignBlock="center" space="space.150">
              <Toggle id="audit-enabled" isChecked={backlogAuditEnabled} onChange={() => setBacklogAuditEnabled((previous) => !previous)} />
              <Label labelFor="audit-enabled">Weekly backlog audit</Label>
            </Inline>
            <Inline space="space.100">
              <Button appearance="primary" isDisabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save settings'}</Button>
              <Button appearance="subtle" onClick={load}>Reset</Button>
              {saving ? <Spinner label="Saving project settings" /> : null}
            </Inline>
          </Stack>
        </TabPanel>
      </Tabs>
    </Stack>
  );
}

ForgeReconciler.render(<ProjectSettingsApp />);
