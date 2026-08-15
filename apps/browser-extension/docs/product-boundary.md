# Product Boundary

PlanLoop Companion is a Chromium web productivity extension. Gate 2 established the local safe-collapse module; 0.3.0 adds a local-only MV3 browser UI runtime with tab-specific Side Panel conversation navigation. It is independent from PlanLoopMCP.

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

Gate 2 baseline has no service worker, background page, toolbar/action, Side Panel, activeTab, scripting permission, connector, telemetry, login automation, cookie reuse, or private API. It uses `chrome.storage.local` only for explicit user-local settings such as safe-collapse preferences and Quick Actions; it performs no background collection. It never removes, detaches, reparents, or reorders ChatGPT-owned nodes. Failure is fail-open. Restore is available for a collapsed conversation and is latched per verified conversation identity.

Current permissions are limited to the static content script site access:

```yaml
permission_policy:
  gate_2_current:
    named_api_permissions:
      - storage
    host_permissions: []
    site_access:
      - https://chatgpt.com/*
    source: content_scripts.matches
```

Synthetic benchmark evidence applies only to the locked synthetic benchmark fixture and does not establish production ChatGPT improvement on every device, conversation, or website. Generated output is untracked evidence, not source of truth.

## 0.3.0 Browser UI Module

0.3.0 adds a service worker, toolbar action, tab-specific Side Panel and content-script floating logo. The service worker owns saved-reply mutations through a bounded queue; content scripts and the Side Panel send requests and receive local updates. Conversation snapshots, active-node events and pending navigation are tab-scoped and carry a Content runtime identity so a page reload can replace stale state. The navigation index is intentionally limited to currently mounted ChatGPT DOM nodes; it does not fetch private APIs or force-load the complete transcript. Stable message IDs are required for persistent saved-reply navigation; ephemeral nodes remain visible but cannot be saved or persistently navigated. The user-facing label for this saved-reply list is “稍後查看”; the internal storage and protocol names remain pin-compatible for data stability.

```yaml
runtime_permissions:
  named_api_permissions:
    - storage
    - sidePanel
    - activeTab
  host_permissions:
    - https://chatgpt.com/*
  tabs_permission: forbidden
  minimum_chrome_version: "141"
release_state:
  implementation: locally_verified
  chrome_runtime_smoke: pending_manual_acceptance
  git_closeout: reconciled_and_committed
```

## Product Master Plan Relock

Adopt `PLANLOOP_COMPANION_WEB_PRODUCTIVITY_EXTENSION_MASTER_PLAN` as the product-level direction without changing Gate 2 authority. The master plan positions Safe Collapse as the first web performance module, with later gated modules for product UX, PlanLoop handoff, workflow status, Edge compatibility, and additional adapters.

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

The current store-facing name should stay narrow until Quick Actions passes a separate gate:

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

Any future browser action popup, new host permission, or store disclosure change requires a separate gate:

```yaml
browser_action_popup_or_side_panel:
  side_panel_0_3_0: implemented_under_explicit_authorization
  future_popup_or_scope_change_requires_separate_gate: true
  requires_permission_and_store_disclosure_review: true
```

## Locked Boundaries

- Companion is not repo governance authority.
- Companion is not a shell executor.
- Browser handoff is not execution authorization.
- Page context is not filesystem authorization.
- Generic Page Capture may only use user-selected or explicitly confirmed context.
- Selected-context Handoff reads only `window.getSelection()` after an explicit Side Panel action; it never enumerates the complete conversation or hidden DOM.
- Handoff previews stay in Side Panel memory until the user explicitly exports Markdown or JSON through a temporary local download link.
- Handoff payloads carry no URL, conversation ID, cookies, authentication, upload, network request, storage write, filesystem authority, or repository authority.
- Workflow Status Board cards are user-created local annotations only. They do not read or infer Repo, Codex, Cloud, or MCP state, and their fixed authority fields are always `false` with `statusSource: USER_LOCAL_ANNOTATION`.
- Creating a workflow card from a Handoff draft requires an explicit user button and carries only the editable title, goal/summary, expected result, and next action. `selectedContext` is never stored in a workflow card.
- Workflow cards are stored only after an explicit user save in `chrome.storage.local` under a bounded 100-card key. Delete and clear-all require confirmation; there is no automatic transition, eviction, sync, or external submission.
- Edge compatibility must not be claimed from Chromium similarity alone.
- 0.3.0 must retain local-only storage, stable identity fail-closed rules and tab-scoped context.
