# agentFlow

agentFlow renders declarative NauroLabs agent blueprints as Dispatch Lab:
an illustrated, explorable system of components and information flows.

## Solution flow

Choose an agent and a flow to see who hands what to whom. Playback illustrates
the checked-in blueprint; it does not run the agent or replay live traffic.

```mermaid
flowchart TD
    Blueprint["Edit blueprint data"] --> Check["Check schema and private-data split"]
    Check --> Public["Publish public catalogue"]
    Public --> App["Load public blueprint in the viewer"]
    Private["Private node and flow fields"] --> API["Private blueprint API"]
    Login["Sign in with Entra ID"] --> Principal["Validate SWA principal"]
    Principal --> Allowlist["Check server-side email allowlist"]
    Allowlist -->|Authorized| API
    API -->|Private fields| App
    App --> Pick["Choose an agent and a visible flow"]
    Pick --> Lab["Follow handoffs in the illustrated lab"]
    Pick --> Map["Inspect the technical diagram"]
```

Follow the [blueprint checks](scripts/validate-blueprints.ts), the
[public catalogue](src/lib/catalogue.ts), and the
[private endpoint](api/src/functions/private-blueprints.ts). The public bundle
contains only restricted placeholders; the endpoint returns private fields
after it validates the SWA principal and server-side allowlist.

## Research question

agentFlow tests the NauroLabs question **"Can a company run itself?"** It asks
whether agents can build and operate a lab without making their architecture
illegible to the human responsible for supervising it.

## What it does

- Validates agent blueprints against a versioned JSON schema and a checked-in
  manifest of their sources (`src/blueprints/manifest.json`).
- Renders an original cel-illustrated lab, with reusable mechanisms for each
  component kind and a precise React Flow diagram as an alternative view.
- Plays declared handoffs individually or as a controllable walkthrough.
- Filters views by flow and visually redacts nodes marked private.
- Searches the visible flow list by name, ID, trigger or blueprint tag.
- Provides public and signed-in views of the same static architecture model.

Each agent opens on its first visible flow so a walkthrough is immediately
available. All flows remains available as an overview. Flow search updates as
you type; a selected flow that no longer matches resets to All flows. Switching
agents clears the search and starts with that agent's first visible flow.
Private flows remain hidden from public viewers, including in search results.

## Explore Dispatch Lab

Select a mechanism to inspect its declared responsibility, resource information
and incoming/outgoing relationships. The agent catalogue describes every
available blueprint; the lab guide explains the component kinds.

Keyboard navigation keeps the focused mechanism visible in the lab. Closing an
inspector returns to the component or control that opened it, including when an
offscreen-destination cue has been replaced by the focused component.

**Play full flow** follows the ordered handoff occurrences, including repeated
visits and returns. Pause, resume, inspect a component, play a single handoff,
or stop/reset. The readable outline allows direct step selection. A source
change is explained explicitly rather than drawn as an invented continuous
chain. Reduced-motion preferences retain the same information through static
states.

Opening the catalogue, guide, purpose, access details or handoff outline pauses
the explanation so it does not advance while you read. Resume is explicit.
Selecting an outline step brings the illustrated viewport back into view before
playing that handoff.

**Lab** is the illustrated experience. **Diagram** is a stable technical map
with the existing pan, zoom and neighborhood inspection; walkthrough animation
belongs to the lab. On small screens the lab follows the selected relationship
rather than relying only on a miniature whole-system diagram.

The public blueprint catalogue is shipped to the browser. Private node fields
and flows are stored with the API and fetched only after its authorization
check; the browser's sign-in state is not an authorization boundary. Configure
the API app setting `PRIVATE_BLUEPRINT_EMAIL_ALLOWLIST` as a comma-separated
list of permitted Entra sign-in email addresses. The Functions API must be
deployed with the frontend for private details to load. It reads the
`x-ms-client-principal` header that the SWA edge adds for signed-in users, and
`staticwebapp.config.json` admits only authenticated users to the endpoint. The
SWA app setting is configured as part of deployment (see [DEPLOY.md](DEPLOY.md)).
Blueprints must never contain secrets or real telemetry. Play/Pause controls an
illustration, not a running agent.
Actual execution traces belong in authorized observability tools.

## Stack

- React, TypeScript, Vite, original SVG illustration, and React Flow
- AJV schema validation
- Azure Static Web Apps with Microsoft Entra ID
- Bicep infrastructure

## Run locally

Use Node 22.13+ on the 22 LTS line (`.nvmrc`), or another version allowed by
`package.json`. Vitest 5 no longer supports Node 20. CI builds and tests on
Node 22, then deploys the prebuilt frontend with its SWA configuration.

```powershell
npm install
npm run dev
```

The Vite development server supplies an anonymous `/.auth/me` response for local
public-view work. Real Microsoft Entra sign-in and the protected API are provided
by the deployed SWA host. The server checks `PRIVATE_BLUEPRINT_EMAIL_ALLOWLIST`;
there is no client-side authorization list. Sign-in failures remain fail-closed,
with an explicit status message and retry action. A single ten-second deadline
covers the sign-in status request and its response body, so a stalled check can
be retried.

## Add a blueprint

If you know the agent's architecture, write the complete blueprint (every node
and flow, in the `agent-blueprint.v1.json` format) to a file and run, from the
repository root:

```bash
npm run create-blueprint -- --blueprint sampleAgent.architecture.json --source-repo samoletovs/sampleAgent --source-path .
```

Otherwise, replace the example details and generate a two-node starter:

```bash
npm run create-blueprint -- --project sampleAgent --agent "Sample agent" --summary "Handles requests." --from-id input --from-kind channel --from-label "Input" --to-id worker --to-kind agent --to-label "Worker" --flow-id request --flow-label "Handle request" --source-repo samoletovs/sampleAgent --source-path .
```

Before writing anything, both forms check the whole document against
`src/lib/agent-blueprint.v1.schema.json`, every flow step against the node IDs,
and node and flow IDs for duplicates; a rejected document leaves no files
behind. The command then writes `src/blueprints/<project>.json`, lists it in
`src/blueprints/manifest.json`, and runs the existing blueprint validator.
`--blueprint` cannot be combined with the starter flags. For a private source,
replace `--source-repo` and `--source-path` with `--source-private`, which
records no repository name or path. It refuses to overwrite an existing file
and removes the new file and its manifest entry if validation fails. Use
`npm run create-blueprint -- --help` for the supported node kinds, ID formats,
and privacy flags. Supply real architectural details: the generator does not
infer them. Extend a starter to describe the rest of the system, marking nodes
and flows that touch personal data as private. Redaction is cosmetic; never
put secrets or real telemetry in a blueprint.

The app catalogue (`src/lib/catalogue.ts`) loads every public blueprint listed
in `src/blueprints/manifest.json`, in manifest order, so there is nothing to
register in `src/App.tsx`. Private nodes in those files must use only the
`Restricted component` placeholder; private node fields and private flows
belong in `api/src/data/private-blueprints.json`. After editing, run
`npm run validate-blueprints` and visually check the layout with `npm run dev`.

### Audit blueprint sources

Validation reports unmapped projects as **unverifiable**, not verified. To check
fields against local agent checkouts, create the ignored
`scripts/blueprint-source-audit.local.json` using the checked-in
`scripts/blueprint-source-audit.json` format, for example:

```json
{
  "projects": {
    "sampleAgent": {
      "root": "../sampleAgent",
      "checks": [
        { "field": "/project", "source": "manifest.json", "sourceField": "/name" },
        { "field": "/nodes/0/resource", "source": "manifest.json", "sourceField": "/resource" },
        { "field": "/nodes/1/label", "path": "src/handler.ts" }
      ]
    }
  }
}
```

Replace the example with fields and paths supported by the actual source.
`root` is relative to the agentFlow working directory (or an absolute path);
`source` and `path` are relative to that root. `field` and `sourceField` are
JSON pointers. Metadata checks compare string values, while path checks require
the blueprint field to match an existing source path. Each project must include
a `/project` metadata check. Only mapped fields are verified.

Run `npm run audit-blueprints` for source checks alone, or
`npm run validate-blueprints` for schema, references, manifest, and source
checks together. Without required mode, unconfigured projects remain
unverifiable and do not fail either command; configured missing roots, invalid
mappings, and mismatches fail. The audit-only command checks basic blueprint
structure but does not replace full schema validation.

Shared mappings may instead be added to `scripts/blueprint-source-audit.json`
when their sources are available everywhere validation runs, including CI.
Shared and local mappings are combined; a project cannot occur in both. Never
commit private repository names, paths, or sensitive values in the shared
configuration; use the ignored local file or leave the project unconfigured.

Public agent repositories are mapped there with a pinned revision:

```json
{
  "projects": {
    "sampleAgent": {
      "root": ".sources/sampleAgent",
      "revision": "<full 40-character commit SHA>",
      "checks": [
        { "field": "/project", "source": "project.yaml", "sourceField": "/name" }
      ]
    }
  }
}
```

`npm run fetch-sources` downloads only the mapped files of each pinned revision
from the public repository listed in `src/blueprints/manifest.json` into the
ignored `.sources/` directory. Validation then requires that checkout to be
unmodified and at the pinned revision. Until you fetch, pinned projects are
**unverifiable**, so local validation works offline. CI runs the fetch and sets
`REQUIRE_BLUEPRINT_SOURCES=1`. In that mode, both commands require a valid
manifest and a valid source mapping for every public manifest project, and an
unfetched pinned source fails. Add a pinned shared mapping when adding a public
blueprint so it can be verified in CI. Unmapped private projects remain allowed
and unverifiable.
To check the same way locally:

```bash
npm run fetch-sources
REQUIRE_BLUEPRINT_SOURCES=1 npm run audit-blueprints
```

When an agent's architecture changes, update its blueprint and move its pin in
the same pull request. Private agents stay unconfigured (or local-only) and are
reported as unverifiable. Metadata files ending in `.yaml` or `.yml` are read as
YAML; other metadata files must be JSON.

### Source audit report

Both commands write `public/source-audit.json`, a generated, untracked report
used by the catalogue. Development and production builds regenerate it. Each
entry shows the time of the audit and the number of mapped checks verified;
these checks cover only selected fields, not the complete architecture.
Missing mappings are unverifiable, and checks from the ignored local audit
configuration are identified as local-only. Source roots, paths and metadata
values are not included in the report. Review shared mappings in
`scripts/blueprint-source-audit.json`; configure local-only mappings as
described above.
The catalogue displays the last published audit snapshot, not live drift.
Failed validation blocks a build, so a deployed snapshot can predate a detected
failure. Rerun validation and reopen the catalogue to refresh it locally.
Configuration errors are shown explicitly. When a shared mapping differs from
the committed revision, review it in the checkout that ran the audit.
The catalogue only displays a report entry when its blueprint content matches
the loaded application; refresh the page if a newer report is unavailable.

Before submitting a change:

```powershell
npm run validate-blueprints
npm run typecheck
npm run lint
npm test
npm run build
```

The tests cover the blueprint contract, flow search, public-view projection,
playback transitions and rendered application markup. Before delivery, also
check the real browser experience across the agent catalogue: flow selection,
repeated/return handoffs, pause/reset, component inspection, public/full-view
transitions, keyboard operation and mobile/reduced-motion behavior.

## Status

**Active lab tool.** The schema, renderer, visibility treatment, and current
blueprints are implemented. Blueprint coverage must continue to be updated as
the agent portfolio changes.

## License

MIT
