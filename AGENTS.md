# agentFlow — Agent Instructions

Feedback triage uses `gpt-6-luna` on the existing personal-agents Azure account,
with reasoning disabled and a 300-token output ceiling. The visualizer itself
still has no embedded LLM.

> Project-specific instructions for AI coding agents.

## Diagram maintenance

Update the [solution flow](README.md#solution-flow) in the same PR when a depicted
trigger, decision, handoff, store or outcome changes. Check its source links and
preview the diagram. An internal refactor that changes neither needs no redraw.

## Project type

Lab-wide tool. Renders declarative `agent-blueprint.v1.json` files for the
agents in this workspace (mindMe, agentMode, atlas, autoRefine, …).

## Build / Test / Deploy

Use Node 22.13+ on the 22 LTS line (`.nvmrc`), or a version allowed by
`package.json`. CI uses Node 22 for both quality checks and frontend builds.
`npm test` must execute tests; blueprint validation and a production build are
also required in PR CI. Deployment uploads prebuilt `dist/` with the root
`staticwebapp.config.json` copied into it.

```bash
npm install
npm run dev                  # Vite — http://localhost:5173
npm run validate-blueprints  # schema, references, manifest coverage, and source audit
npm run fetch-sources        # fetch pinned public agent sources for the audit
npm run typecheck
npm run lint
npm run build                # production build to dist/
```

API (SWA-managed Functions) lives in `api/`:

```bash
cd api
npm install
npm run build
swa start ../dist --api-location . --run "npm run dev --prefix .."
```

## Hard rules

1. **The schema is the contract.** Every change to `agent-blueprint.v1.schema.json`
   needs a matching update to `src/lib/blueprint.ts` and to all four
   blueprint files. Run `npm run validate-blueprints` before committing.
2. **Private flag is single source of truth.** If a node touches personal data
   (Telegram chat ids, blob containers with personal content, key-vault items),
   it MUST carry `"private": true`. Public blueprint files contain only the
   `Restricted component` placeholder for private nodes and omit private flows.
   Never store private fields in this public repository. The public catalogue
   rejects private fields in its browser-bound data. Private runtime data needs
   an owner-approved protected source before the private view can be enabled.
   `npm run create-blueprint` writes only the redacted public projection. Keep
   any input file containing private fields outside the repository; the
   generator does not store those values.
3. **Private-data access is server-authorized.** The SWA Functions endpoint
   validates the Entra `x-ms-client-principal` identity that the SWA edge adds
   for signed-in users and checks its `userDetails` email against the
   `PRIVATE_BLUEPRINT_EMAIL_ALLOWLIST` app setting before returning private
   blueprint data. Keep the `authenticated` role rule for
   `/api/private-blueprints` in `staticwebapp.config.json`. Never add an
   allowlist or private fields to frontend code. The function reads data from
   `PRIVATE_BLUEPRINT_DATA_JSON`, but that protected runtime source is not
   configured. It must remain fail-closed until the owner selects and provisions
   an approved source. Do not copy private values into this repository, CI
   secrets, logs, or another service.
4. **No third-party trackers, no analytics SDK, no remote fonts.** The CSP
   header enforces self-only `connect-src` and `script-src`.
5. **No real telemetry data in the bundle.** Blueprints describe the *shape*
   of the agent, not its runtime traces. Live trace timelines belong in
   App Insights / Foundry Tracing — link out, don't mirror.

## Project conventions

- Stack: React 18 + TypeScript + Vite, Azure SWA Free tier.
- Auth: Microsoft Entra ID via SWA built-in auth ([PLATFORM.md §2](../.github/PLATFORM.md#2-authentication)).
- Hosting: SWA Free + SWA-managed Functions for `/api`.
- Infrastructure: `infrastructure/main.bicep` (golden path — see PLATFORM.md §1).
- Deploy: `.github/workflows/swa-deploy.yml` (copied from the lab template).

## Adding a new blueprint

1. Generate the blueprint from the repository root (replace the example details).
   When the agent's architecture is known, write the complete document (all
   nodes and flows, in the `agent-blueprint.v1.json` format) to a file and pass
   it with `--blueprint`:

   ```bash
   npm run create-blueprint -- --blueprint sampleAgent.architecture.json --source-repo samoletovs/sampleAgent --source-path .
   ```

   Otherwise generate a two-node starter and extend it by hand:

   ```bash
   npm run create-blueprint -- --project sampleAgent --agent "Sample agent" --summary "Handles requests." --from-id input --from-kind channel --from-label "Input" --to-id worker --to-kind agent --to-label "Worker" --flow-id request --flow-label "Handle request" --source-repo samoletovs/sampleAgent --source-path .
   ```

   Both forms check the whole document against the schema, flow steps against
   node IDs, and node and flow IDs for duplicates before writing anything. They
   then write `src/blueprints/<project>.json`, add its entry to
   `src/blueprints/manifest.json`, and run the existing validator. For a
   private source use `--source-private` instead of `--source-repo` and
   `--source-path`. It will not overwrite a file, and it removes both changes
   if validation fails. Run `npm run create-blueprint -- --help` for
   the input and privacy options. Describe the actual architecture yourself;
   the generator does not infer it. Mark personal-data nodes and flows private
   as appropriate.
2. Nothing else registers it: `src/lib/catalogue.ts` loads every blueprint
   listed in `src/blueprints/manifest.json`, in manifest order (the first entry
   is the default view).
3. `npm run validate-blueprints` — must pass after edits.
4. `npm run dev` — visually verify the layout. If a node is in the wrong
   column, the cause is almost always a missing inbound edge.

Every blueprint must also have an entry in `src/blueprints/manifest.json`
(the generator adds it; add it yourself for a hand-written blueprint, or it
will not appear in the app): `file`,
the expected `project`, and its `source`. A
public source is `{"repository": "<owner>/<repo>", "path": "<path>"}`, with
`"."` for the repository root. Record a private source only as
`{"repository": "private"}`, without its repository name or path.
The validator fails on unlisted files, listed files that do not exist and
project mismatches.

### Source drift audit

Validation also reports a source-audit status for each project. Projects without
a configured local source root are **unverifiable**, not verified. To opt in,
add an entry to `scripts/blueprint-source-audit.json` only if its source is
available wherever validation runs (including CI). For local-only checkouts,
add mappings to the ignored `scripts/blueprint-source-audit.local.json` using
the same format. Local and shared mappings are combined; a project may appear
in only one of the files, so local settings cannot bypass shared checks:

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

`root` is relative to the agentFlow working directory (or an absolute local
path); `source` and `path` are relative to that root. `field` and
`sourceField` are JSON pointers. Metadata checks compare string values in the
blueprint and source JSON; path checks compare the blueprint field to `path`
and require that path to exist. Every configured project needs a `/project`
metadata check. Map only fields that the source can actually substantiate;
success verifies those mapped fields, not the entire architecture. A configured
but missing root or source, a missing field, or a mismatch fails validation.
Keep private repository names, paths, and sensitive values out of the committed
configuration; leave those projects unconfigured if they cannot be mapped
safely. Run validation again whenever a mapping or blueprint changes.

Shared mappings for **public** agent repositories are pinned: their `root` is
`.sources/<name>` and they carry a full lowercase commit SHA as `revision`.
`npm run fetch-sources` fetches only the mapped files of each pinned revision
from the repository named in `src/blueprints/manifest.json` into the ignored
`.sources/` directory; it refuses sources that the manifest marks private.
Validation checks that the fetched checkout is clean and at the pinned
revision. Without a fetch, pinned projects are reported as **unverifiable**,
so local validation needs no network. CI (`ci.yml` and the `swa-deploy.yml`
quality and deploy jobs) fetches the pins and sets
`REQUIRE_BLUEPRINT_SOURCES=1`, which turns a missing pinned source into a
failure. When an agent changes, update its blueprint and move the pin in the
same PR. Private agents (for example agentMode) stay unconfigured or local-only
and remain unverifiable. Metadata files ending in `.yaml` or `.yml` are parsed
as YAML; other metadata files must be JSON.

## Off-path deviations

None. agentFlow rides the SWA Free + Entra ID golden path.

## Hypothesis

Visualizing the static shape of an agent (components + flows) is a cheaper
unit of understanding than reading the codebase or staring at trace timelines.
If true, every new agent should ship with a blueprint at PR time. We'll find
out by tracking whether new contributors land their first PR faster on
projects that have a blueprint vs. those that don't.
