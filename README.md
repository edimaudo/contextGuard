# ContextGuard

ContextGuard is an Atlassian Forge app for Jira teams. It checks new work against recent Jira issues and Confluence decisions, identifies potential scope changes during active sprints, and gives teams a controlled backlog-triage workflow through Jira issue context, project settings, and a native Rovo agent.

## Product scope

The codebase implements the four capabilities in the ContextGuard Codegeist 2026 PRD:

1. **Duplicate and prior-decision guard** — issue-created trigger, recent Jira candidate search, Confluence CQL retrieval, Forge LLM classification, persistent findings, and issue-context actions.
2. **Sprint scope-drift guard** — comment, description-update, and subtask-created handling; active-sprint filtering; original-description baseline; Confluence context; and linked follow-up issue creation.
3. **Backlog Janitor Rovo agent** — three Rovo actions for duplicate investigation, scope splitting, and backlog auditing. Bulk archive is gated behind an explicit confirmation input and a second invocation containing the confirmed issue keys.
4. **Project settings and triage** — weekly scheduled project scans, manual audit, impact counters, configurable thresholds and rules, and Keep / Snooze / Archive actions.
5. **Connected Atlassian context** — retrieves explicitly linked Confluence pages from Jira remote links, issue descriptions and recent comments before generic Confluence search; displays those linked requirements in issue context; and enriches issue analysis with linked pull requests, deployments and designs from Teamwork Graph.
6. **Existing-issue scope baseline initialization** — project administrators can capture first-observed descriptions for existing non-Done issues, with resumable pagination and no overwriting of existing baselines.

## Engineering approach

- **Event handlers are permission-aware.** Jira and Confluence event reads use the triggering account when Atlassian supplies an account ID and do not fall back to app-wide content reads. Teamwork Graph is called only through `api.asUser()` and returns artifacts visible in the active user context. User-driven resolvers and Rovo actions use the invoking user's context.
- **One shared analysis path.** Candidate ranking, Forge LLM synthesis, target validation, finding persistence, and action handling are shared instead of being reimplemented per surface.
- **Two-stage analysis.** Deterministic filtering narrows candidates before Forge LLM evaluation. The model only receives retrieved records and its references are validated against the candidate set before findings are persisted.
- **Human control over consequential changes.** Duplicate closure and scope splitting are explicit actions. Rovo bulk archive requires an explicit confirmation plus an exact candidate list. Jira permissions and workflow transitions are checked at action time.
- **No external server or third-party LLM credential.** Jira, Confluence, Forge KVS, and Forge LLM are used within Forge.
- **Accessible native surfaces.** UI Kit components are used for issue context and project settings, with text labels, status descriptions, responsive wrapping and explicit loading / empty / error feedback.

## Repository structure

```text
contextguard/
├── manifest.yml
├── package.json
├── tsconfig.json
├── README.md
├── src/
│   ├── actions.ts                 # Rovo action handlers
│   ├── events.ts                  # Jira triggers and weekly schedule handler
│   ├── index.ts                   # Event and action exports
│   ├── resolver.ts                # UI Kit resolver methods and permission checks
│   ├── frontend/
│   │   ├── issue-context.jsx      # jira:issueContext UI
│   │   └── project-settings.jsx   # jira:projectSettingsPage UI
│   ├── services/
│   │   ├── analysis.ts            # Candidate ranking and LLM evaluation
│   │   ├── baselines.ts           # Resumable first-observed scope baselines for existing issues
│   │   ├── confluence.ts          # Linked-page resolution, visibility-aware retrieval and CQL search
│   │   ├── teamworkGraph.ts       # Linked pull requests, deployments and designs from Teamwork Graph
│   │   ├── findings.ts            # Finding persistence
│   │   ├── jira.ts                # Jira REST and action helpers
│   │   ├── llm.ts                 # Forge LLM JSON interface
│   │   ├── storage.ts             # Forge KVS persistence
│   │   ├── triage.ts              # Scheduled and manual backlog audit
│   │   └── workflows.ts           # Finding and triage actions
│   └── shared/
│       ├── confluenceLinks.ts     # Current and legacy Confluence URL parsing
│       ├── constants.ts
│       ├── text.ts
│       └── types.ts
└── tests/
    ├── analysis.test.ts
    ├── baselines.test.ts
    ├── confluence-links.test.ts
    ├── llm.test.ts
    ├── teamwork-graph.test.ts
    └── text.test.ts
```

## Requirements

- A Forge developer account and an Atlassian Cloud development site with Jira Software.
- Confluence Cloud on the same site for prior-decision retrieval. Confluence is configured as an optional connected Atlassian app.
- Node.js 24 and npm.
- The latest Forge CLI (`@forge/cli`).
- A Rovo-enabled Atlassian plan/site for the Backlog Janitor agent.

## Setup and deployment

Run these commands from the `contextguard` directory.

```bash
# Select the supported Node.js runtime
nvm install 24
nvm use 24

# Install project dependencies
npm install

# Install or update the Forge CLI
npm install --global @forge/cli@latest

# Register this as a new Forge app and associate its app ID
forge register

# Validate the manifest, TypeScript/JSX syntax and unit tests
forge lint
npm run typecheck
npm test

# Deploy to the development environment
npm run deploy

# Install the required Jira app on your development site
npm run install:dev
```

During `forge install`, select the Jira product and your development site. Jira is the required app in `app.compatibility`. After installation, connect the optional Confluence app for the same site from Atlassian Administration's Connected apps area. Without that connection, Jira functionality remains available, but Confluence decision retrieval and the Agent's cross-product context will be unavailable.

Teamwork Graph is a Forge Preview API. Its curated queries are called as the current user and return only linked objects that user can access. If the site admin withholds one of the granular scopes, or the connected tools have not published a relationship, those items are omitted without blocking Jira workflows. After changing Forge scopes or modules, redeploy and upgrade the installation so the site admin can consent to the new permissions. Use `forge logs` to inspect trigger, resolver, Rovo action, and scheduled-trigger execution.

For iterative local development, use:

```bash
forge tunnel --environment development
```

The app ID in `manifest.yml` is intentionally a registration placeholder. `forge register` associates the actual Forge app ID; do not deploy while the placeholder remains.

## Permission model

The manifest requests the following classic scopes:

- `read:jira-work` and `write:jira-work` for issue search, issue context and issue actions.
- `read:jira-user` for Jira permission checks and user information APIs where applicable.
- `search:confluence`, `read:confluence-content.summary`, and `read:confluence-content.all` for Confluence search and page body retrieval.
- `storage:app` for Forge KVS.
- `read:graph:issue:jira`, `read:graph:pull-request:external`, `read:graph:deployment:external`, and `read:graph:design:external` for issue-linked Teamwork Graph context. Site administrators must grant these individual scopes.

Jira and Confluence scopes used for event-triggered reads declare `allowImpersonation: true`; event-driven reads use the triggering account when Atlassian supplies its ID. Teamwork Graph scopes are declared separately and its API is called only through `api.asUser()` in the active user context.

The weekly scheduled backlog audit uses app context for project-wide aggregation. Jira issue triggers use the triggering account ID for offline-impersonated Jira and Confluence reads when Atlassian supplies it; they do not fall back to app-wide Confluence reads. Teamwork Graph is queried only through `api.asUser()` and is permission-filtered for the active user context. The issue-context resolver and Rovo actions use the invoking user's context for reads and writes. Project configuration is restricted to project administrators. Archiving checks Jira's global administrator permission and relies on Jira's archive API to enforce site plan and permission constraints.

## Runtime behavior and safeguards

- Jira issue-created, commented, and updated triggers are asynchronous. Atlassian documents that trigger delivery can take up to three minutes, so findings are not guaranteed to appear immediately after a source event.
- Duplicate candidates are limited to the preceding 90 days and shortlisted using deterministic text similarity before AI synthesis.
- Scope checks only run on active sprint issues by default. New issues receive a baseline from the issue-created event. For issues already present when ContextGuard is installed, use **Initialize existing issue baselines** in Project Settings. The initializer pages through non-Done issues, resumes from a saved Jira page token, and never overwrites a valid baseline. Empty descriptions are not saved as baselines; an issue's first non-empty description can establish its baseline later. Existing descriptions are captured as first-observed scope at initialization time; the app cannot reconstruct edits made before installation.
- Comments of 12 words or fewer are pre-filtered; the PRD specifies a greater-than-12-word threshold.
- The weekly audit rotates through registered projects in batches of ten and scans up to 1,000 non-Done issues per project in one run. Very large projects may require more frequent rotation or a queue-based scan extension. Blocker readiness checks use the linked blocker’s actual resolution date, not its last-updated timestamp.
- A Jira archive operation is only marked successful when Jira reports a positive number of updated issues. A successful HTTP response without an explicit archive count is not treated as proof of success.
- A duplicate action requires Jira's actual `Duplicate` link type. If the site does not expose it, ContextGuard fails safely rather than substituting a generic `relates to` link.
- Rovo bulk archive is limited to 25 issues per invocation. It validates that every supplied issue key remains a visible, pending archive candidate before writing any labels, comments, or archive requests.

## Product scope boundaries

The three context gaps identified in the initial delivery have now been implemented in code:

- Explicitly linked Confluence pages are resolved from Jira remote links, the issue description and recent comments. Their full page text is retrieved as the triggering/invoking user and ranked ahead of generic CQL search results. Legacy `/display/SPACE/Page+Title` links are resolved by page title within the linked space.
- Existing non-Done issue baselines can be initialized from Project Settings. The scan uses Jira pagination and a saved continuation token, processes up to ten 100-issue pages per click, resumes on the next click, and never replaces existing baselines. These are first-observed baselines, not historical snapshots.
- Teamwork Graph lookups retrieve issue-linked external pull requests, deployments and designs using Atlassian's curated query fields. Results are permission-filtered for the current/triggering user, displayed in the issue context, and passed into duplicate and scope analysis as supporting context. The API remains a Preview capability and gracefully degrades when unavailable or not enabled for a tenant.

Still deferred from the product roadmap:

- Bitbucket repository-wide activity beyond artifacts already surfaced through Teamwork Graph relationships.
- Advanced vector embeddings, project-specific custom issue-field mapping, configurable custom Jira workflow transition selection, and dedicated ticket completeness scoring.
- Full end-to-end WCAG 2.2 AA certification or testing with assistive technology. The UI uses native UI Kit components and accessible patterns, but the final deployed app still requires manual keyboard, screen-reader, and contrast verification.

## Validation checklist

Before a Codegeist submission, validate on a clean Jira and Confluence development site:

- [ ] `forge lint` succeeds and the app installs without manifest errors.
- [ ] `npm run typecheck` includes both backend TypeScript and frontend JSX syntax.
- [ ] Forge LLM is enabled for the app and can return structured findings.
- [ ] New issues surface only validated Jira or Confluence references.
- [ ] Duplicate link, comment and transition succeed with user permissions; failure states remain recoverable.
- [ ] Comment and subtask scope alerts compare against the captured original description.
- [ ] Follow-up ticket creation is linked and does not duplicate on a retry after a recorded create.
- [ ] Rovo actions use caller-visible context and the agent asks for confirmation before any bulk change.
- [ ] Archive is tested on a Jira plan that supports the archive API and with a Jira administrator.
- [ ] Scheduled and manual audits respect the configured threshold, use bounded concurrent blocker lookups, and update counters accurately.
- [ ] Restricted issues and Confluence pages are not disclosed to users without access.
- [ ] Keyboard-only navigation, screen-reader labels, focus order, 200% zoom, responsive layouts and WCAG contrast are manually checked.
- [ ] A full regression pass is run after any Forge manifest or dependency upgrade.

## Tests

```bash
npm test
npm run typecheck
npm run build
```

`npm run build` includes `forge lint`; it requires the Forge CLI to be installed and authenticated.

## Atlassian compatibility note

This app declares Jira as its required Atlassian app and Confluence as optional so a single Forge app installation can serve both products and the Rovo Agent can retrieve cross-product content when Confluence is connected. Atlassian currently limits multi-app-compatible Forge Marketplace listings to paid apps; verify current Marketplace eligibility and distribution terms before listing the app.
