# Product Boundary

PlanLoop Companion is a Chromium web productivity extension. Its first module is the Gate 2 ChatGPT Long Conversation Safe Collapse spike: a Chrome-only, local, MV3 static content script that safely collapses older ChatGPT conversation messages. It is independent from PlanLoopMCP.

Gate 2 is implemented, verified, and closed locally. The repository remains local-uncommitted until separate commit authorization is granted:

```yaml
result: PASS
formal_state: >
  PLANLOOP_COMPANION_GATE_2_SAFE_COLLAPSE_SPIKE
  _IMPLEMENTED_VERIFIED_LOCAL_UNCOMMITTED

implementation_authorized_by_this_plan: false
repo_write_authorized: false
git_actions_authorized: false
```

## Gate 2 Current Module

Gate 2 has no service worker, background page, toolbar/action, Side Panel, storage, activeTab, scripting permission, connector, telemetry, login automation, cookie reuse, or private API. It never removes, detaches, reparents, or reorders ChatGPT-owned nodes. Failure is fail-open. Restore is available for a collapsed conversation and is latched per verified conversation identity.

Current permissions are limited to the static content script site access:

```yaml
permission_policy:
  gate_2_current:
    named_api_permissions: []
    host_permissions: []
    site_access:
      - https://chatgpt.com/*
    source: content_scripts.matches
```

Synthetic benchmark evidence applies only to the locked synthetic benchmark fixture and does not establish production ChatGPT improvement on every device, conversation, or website. Generated output is untracked evidence, not source of truth.

## Product Master Plan Relock

Adopt `PLANLOOP_COMPANION_WEB_PRODUCTIVITY_EXTENSION_MASTER_PLAN` as the product-level direction without changing Gate 2 authority. The master plan positions Safe Collapse as the first web performance module, with later gated modules for product UX, browser context capture, PlanLoop handoff, workflow status, Edge compatibility, and additional adapters.

Chrome Gate 2 local support is verified. This is not browser store release approval:

```yaml
Chrome:
  status: manual_QA_passed_local_release_candidate

Edge:
  status: planned_not_yet_verified
```

Store identity remains a candidate until packaging and store review complete:

```yaml
store_identity:
  current_candidate:
    PlanLoop Companion - ChatGPT Long Conversation Helper
  release_approved: false
  pending:
    - store_listing_and_brand_review
    - packaging_and_store_submission_gate
```

The current store-facing name should stay narrow until Context Capture or Quick Actions passes a separate gate:

```text
PlanLoop Companion - ChatGPT Long Conversation Helper
```

The broader name is reserved for a later verified web productivity release:

```text
PlanLoop Companion - Web Productivity for ChatGPT
```

Future permission expansion is not inherited from Gate 2:

```yaml
permission_policy:
  future_expansion:
    - activeTab_only_when_needed
    - specific_host_permissions
    - no_background_collection
    - no_arbitrary_network_submission
```

Any browser action popup, Side Panel, storage, activeTab use, new host permission, or store disclosure change requires a separate gate:

```yaml
browser_action_popup_or_side_panel:
  requires_separate_gate: true
  requires_permission_and_store_disclosure_review: true
```

## Locked Boundaries

- Companion is not repo governance authority.
- Companion is not a shell executor.
- Browser handoff is not execution authorization.
- Page context is not filesystem authorization.
- Generic Page Capture may only use user-selected or explicitly confirmed context.
- Edge compatibility must not be claimed from Chromium similarity alone.
- Gate 2 must close before Phase 1+ implementation expands product scope.
