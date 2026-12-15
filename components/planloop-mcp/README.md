# PlanLoop read-only filesystem MCP

Language: English · [繁體中文](README.zh-TW.md)

PlanLoopMCP contains the existing read-only filesystem connector and the
Cloud-authoritative Projects MCP surface. The filesystem connector's local
8787/8888 processes are retained for migration and compatibility verification;
they are not required by the cloud-native remote profile. The cloud-native
profile exposes a remote `/mcp` endpoint that validates a PlanLoop human bearer
against Cloud and does not expose an ambient collection of local roots.

## Legacy filesystem flow (migration compatibility)

```text
Desktop repository declaration
  → Cloud discovery authority
  → list_repositories / resolve_repository
  → explicit canonical alias
  → short-lived single-repository capability
  → list_dir / read_file / read_files / search_text
```

## Cloud-native remote MCP profile

The existing Cloud-authoritative Projects MCP implementation can run as a
remote HTTP upstream without the Desktop-managed local runtime. Build and start
the deployable profile with:

```bash
npm run build
npm run start:cloud-native
```

The profile consumes the deployment platform's `PORT` (and `HOST`, when
provided), requires `PLANLOOP_PROJECTS_PUBLIC_ORIGIN` plus
`PLANLOOP_PROJECTS_CLOUD_URL` (or `PLANLOOP_CLOUD_URL`), and accepts only a
PlanLoop human bearer validated by Cloud. It exposes `/mcp` and its protected
resource metadata; it never selects the temporary `8787` lane, the managed
`8888` lane, a local filesystem root, or Cloudflare Access as a normal-user
authority. The existing `start` / `start:projects` commands remain available
for local and compatibility verification until the remote deployment is
separately qualified.

The process may retain one non-authoritative `planloop` bootstrap root so its
runtime identity and `/status` remain stable (`root_count=1`). Every public
filesystem request is independently rebound to exactly one Cloud-selected,
device-declared repository. The bootstrap root is never a first-root fallback.

Public invariants:

- an explicit alias is required for filesystem requests;
- a missing alias is `REPOSITORY_SELECTION_REQUIRED`;
- an unknown alias is `REPOSITORY_ALIAS_NOT_FOUND`;
- a non-unique alias is `REPOSITORY_ALIAS_AMBIGUOUS`;
- stale path, local approval, filesystem identity, location revision, or
  registry revision is `REPOSITORY_AUTHORITY_MISMATCH`;
- no global root switching, first-root fallback, cross-repository capability,
  or membership-assignment discovery authority;
- discovery/status output never exposes local paths, credentials, assertions,
  capabilities, mapping files, or raw provider evidence.

## Root Manager

Double-click `MCP Root Manager.command` to open the complete entry menu. Options
`1–10` are the temporary `mcp-local` loopback-only controls on `127.0.0.1:8787`:
start, health, URL, list repos, add a repo (manual or clipboard), remove a repo,
rename a repo alias, edit `mcp-roots.conf`, and clear the legacy repo list. They read legacy
`mcp-roots.conf`, do not require a Desktop descriptor, and do not obtain Cloud
authority. The Desktop managed Root Manager's complete `D1–D13` choices remain
visible on the same screen and continue to use the formal `8888`
declaration/authority flow. If the mcp-local tunnel token/config is present,
option `1` may hand that same 8787 upstream to the named tunnel; the Cloudflare
tunnel identity remains defined by the external token/config and is not replaced
by this script. For compatibility with the old exit input, `13` also exits. When
the legacy mapping is empty on first use, option `1` prompts for a repo path and
alias before starting the runtime.
Option `1` explicitly enables the MCP 2026 modern protocol on the public local
8787 lane while retaining 2025 legacy compatibility. Direct generic runtime
starts keep the modern gate closed, and the formal managed `8888` lane never
inherits this opt-in. Both protocol lanes expose the same frozen set of 20
readonly tools and annotations; enabling discovery does not add write access.

To put a local bearer guard in front of 8787, explicitly set
`MCP_LOCAL_AUTH_REQUIRED=true` before starting the Root Manager. The launcher
creates an owner-only (`0600`) random token at
`.mcp-runtime/mcp-local-auth-token`; every route except the minimal `/health`
liveness response then requires `Authorization: Bearer <token>`. An existing
owner-only regular file can be selected with
`MCP_LOCAL_AUTH_TOKEN_FILE=/absolute/path/to/token`. The token is never written
to logs, status payloads, the repository, or Cloud authority. This protects the
temporary 8787 lane only; it is not OAuth and is separate from managed 8888.
Once the default token file exists, ordinary Root Manager restarts reuse it even
without repeating the environment flag, so a forgotten flag cannot silently
downgrade 8787 to an unauthenticated process.
The current OpenLoop connector has no bearer/OAuth configuration, so enabling
this guard makes its public requests return `401 LOCAL_AUTH_REQUIRED` until the
connector authorization is wired. Do not use the Cloudflare tunnel token as
the local bearer token.

For the public `mcp.foodiebro.tech` connector, use the explicit Cloudflare
Access Managed OAuth mode instead of the local bearer guard. The 8787 launcher
reads its non-secret Cloudflare identity from the single
`config/access-identity-binding.json` binding. Do not copy the team domain,
AUD, or public origin into another shell script or environment file. The
binding is validated before launch and an absent, malformed, or drifted
binding fails closed:

```bash
export MCP_LOCAL_AUTH_MODE=cloudflare_access
# Optional; defaults to: openid profile
export MCP_OAUTH_SCOPES="openid profile"
```

The full audience is intentionally stored in the binding because 8787 must
compare the incoming assertion against the exact value. The binding digest and
length are readback metadata, not substitutes for the audience. The formal
Desktop `8888` managed runtime does not read this binding or inherit its
authority; Desktop may only display its validation state through an existing
readiness surface.

In Cloudflare Zero Trust, create or select an Access application for
`mcp.foodiebro.tech`, enable Managed OAuth for the MCP server, and set its AUD
tag to the value used above. Cloudflare then handles the OAuth discovery and
client flow at the public hostname and forwards a signed
`Cf-Access-Jwt-Assertion` to the origin. The 8787 process verifies that JWT's
issuer, audience, time bounds, and RS256 signature against the Access team's
published keys before serving `/mcp`; it does not accept an arbitrary
`Authorization` header in this mode. `cloudflare_access` and the local bearer
mode are mutually exclusive. The public connector URL remains
`https://mcp.foodiebro.tech/mcp`; `127.0.0.1:8787` is only the Cloudflare
origin, not a URL to enter in ChatGPT.

The formal Desktop flow first materializes a private, non-secret runtime
descriptor, device mapping, and local approval ledger, then starts the managed
server on local port `8888` once the ACTIVE authority readiness callback fires.
The Desktop Keychain token must belong to
`planloop-tunnel`; the formal runtime does not read a repository token file.

The manager can display declarations and revisions, verify local filesystem
identity, validate localhost health/status, and explain the authenticated
Desktop declaration flow. Repository deactivation remains
`UNAVAILABLE / PENDING SEPARATE AUTHENTICATED OPERATION` until an existing
authenticated API supports it; removing a legacy local line is not Cloud
deactivation.

## Build and test

Install the existing dependencies without changing the lockfile:

```bash
npm ci --no-audit --no-fund
npm run check
npm test
```

Canonical server-only startup builds `packages/shared-contracts` before the MCP
runtime so a stale `dist` cannot become authority. It then requires:

- a credential-free HTTPS control-plane origin;
- an opaque endpoint identity;
- private Desktop-materialized mapping and approval files;
- canonical path hash, location/registry revisions, and local filesystem
  device/inode identity;
- exactly one valid canonical PlanLoop bootstrap mapping.

## Disposable local development only

Legacy `--root`, repeated `--root-map`, `npm run root:switch`, and
`npm run tunnel:restart` are retained only for the temporary loopback `mcp-local`
lane or other disposable non-public test ports. They are forbidden on managed
port 8888 and are not repository authority. The explicit 8787 `.command` lane
is not a Cloud-authorized replacement for Desktop. Never
use them to claim public multi-repository integration or to replace a checkout
merely because remote, branch, and HEAD match.

Example disposable run:

```bash
npm run build
npm start -- --root /private/tmp/mcp-fixture --port 8799
```

The fixed connector URL and tunnel lifecycle are independently managed. This
source operation neither deploys nor changes Cloudflare, DNS, tokens, or the
existing public connector.

## Read-only tools and limits

- `list_repositories` and `resolve_repository` expose metadata only.
- `list_dir`, `read_file`, `read_files`, and `search_text` operate inside one
  bound root. `read_files` accepts an ordered batch of up to eight files using
  the same repository binding.
- `read_file` supports additive 1-based line ranges, byte limits, and an
  8-KB preview. `read_files` bounds each item to 8 KB by default (16 KB hard
  limit) and caps structured output at 64 KB; all bounds compose by the most
  restrictive limit.
- `search_text` uses literal matching (`--fixed-strings`, `--no-config`) with
  the same bounded ripgrep/filesystem fallback budgets.
- `planloop_context_get`, `planloop_runs_list`, `planloop_run_get`, and
  `planloop_review_packet_get` expose bounded local artifact projections.
- `planloop_goal_state_get`, `planloop_project_state_get`,
  `planloop_implementation_gap_get`, and
  `planloop_source_change_summary_get` remain local-artifact-only and report
  `authority: NOT_PROVEN`; they never synthesize Cloud Goal or repository
  authority.
- `repo_git_snapshot_get` exposes a bounded local Git snapshot for an explicit
  `repository_alias` and `comparison_ref`. It reuses `observeReadonlyGit`, never
  refreshes remotes, accepts no absolute paths or shell input, and returns only
  branch/commit/status metadata and safely rendered changed paths.
- `read_file`, `read_files`, and search source reads use a content-only Git anchor:
  the returned file bytes and worktree path/device/inode are still checked, while
  HEAD/status fields are `null` and `git_probe_status` is `NOT_REQUESTED` with
  `observation_coherence=PARTIAL`. This never claims a clean repository. Use
  `repo_git_snapshot_get` when full Git status is needed.
- Full snapshot status timeout is configurable with `MCP_GIT_STATUS_TIMEOUT_MS`
  (default 45000 ms, clamped to 5000–60000 ms). File-read anchors that request
  Git status keep their separate 1000 ms budget; diff path-set commands keep
  15000 ms. A full status timeout remains an explicit partial observation.
- absolute paths, traversal, symlink escape, binary reads, oversize output, and
  credential leaves fail closed.
- search and directory traversal have global work/output budgets.
- accepted `.mcp-runtime` PM evidence remains readable, while exact credential
  leaves such as tunnel-token files remain denied.

PlanLoopMCP has no write/edit/delete/move/shell/Git-write tool and holds no Cloud
human bearer credential. Its Git snapshot is strictly readonly. Provider Goal
lifecycle and PM acceptance remain separate authorities.
