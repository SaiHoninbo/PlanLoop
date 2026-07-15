# PlanLoop Local Reader Local Root Approval Contract

> Historical source-boundary document.
>
> Preserved for provenance only.
>
> Not canonical for the new PlanLoop monorepo or current commercial product boundary.

## Existing runtime authority

The Local Reader must reuse the existing PlanLoopMCP root and approval modules:

- `src/config.ts`
- `src/deviceRepoMappings.ts`
- `src/localRootApprovals.ts`
- `src/startupRootActivation.ts`
- `src/policy.ts`

The desktop app must not create a second filesystem policy or replace runtime
canonical-path and symlink validation with UI-only checks.

## Configuration semantics

- `MCP_ROOTS` and repeated `--root-map` remain explicit configured roots.
- `--root` remains the fallback root when explicit configured roots are empty.
- Device mapping and local approval files are evaluated as the existing input
  pair for startup activation.
- Approval activation remains startup-only.
- Missing, malformed, stale, expired, unapproved, or conflicting proposals
  fail closed according to the existing activation rules.
- Unrelated valid explicit roots and valid approved proposals remain isolated
  from affected invalid proposals.

## LR1 app behavior

The app may present folder selection and local approval actions, but it must
write only app-owned local configuration through an explicitly authorized
implementation contract. It must not silently activate a root or change a
running server's scope.

After a local revoke, the app stops the managed runtime, rejects new local MCP
requests by taking the runtime offline, and requires root approval
revalidation on the next start. There is no hot root reload.

## LR3 remote behavior

Remote requests may use only an already approved local root alias. Remote
device enrollment or cloud metadata must not create, expand, or dynamically
reload local roots.

## Non-goals

This contract does not add write tools, shell execution, Git access, remote
root management, public path access, or dynamic policy mutation.
