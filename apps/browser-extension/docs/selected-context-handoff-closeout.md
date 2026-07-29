# Selected-context Handoff Closeout

```yaml
authorization: AUTH_PL_BROWSER_EXTENSION_SELECTED_CONTEXT_HANDOFF_GPL_MA_FAST_V1_20260729
source_commit: 4ed9bef9e547c31cefeff5b2fded5c876a9be17d
workflow_state: LOCAL_UNCOMMITTED
scope: local_only_selected_context_handoff
```

## Product boundary

The Handoff tab is an explicit user gesture flow. It asks the ChatGPT content script to read only `window.getSelection()` from the supported page. Empty, oversized, and unsupported selections fail closed. The flow never enumerates the full conversation, hidden DOM, private APIs, cookies, authentication state, URL, or conversation ID.

The normalized schema is `1.0` with kind `PLANLOOP_BROWSER_SELECTED_CONTEXT_HANDOFF`. Its source surface and capture mode are fixed to `CHATGPT` and `USER_SELECTION`. Execution authorization, filesystem authorization, and repository authority are always `false`, even if a caller supplies different values.

## Local-only behavior

- The normalized payload lives only in Side Panel memory.
- Existing settings storage is not used for captured text.
- The background relay returns the selection to the requesting Side Panel and performs no upload or external request.
- Markdown and JSON are rendered from the same normalized payload.
- Export requires an explicit button click and uses a temporary `Blob` URL plus an anchor download; no new permission is required.
- Clear and tab/context changes remove the in-memory preview.

## Acceptance evidence

```yaml
explicit_selection_only: PASS
empty_and_oversized_selection_fail_closed: PASS
full_conversation_enumeration: NOT_USED
url_or_conversation_id_capture: NOT_USED
storage_or_upload_of_captured_text: NOT_USED
markdown_json_shared_normalized_data: PASS
keyboard_and_accessible_status: PASS
dependency_manifest_permission_host_scope_change: NONE
```

This closeout is local evidence only. No commit, push, merge, release, or Chrome policy operation is part of this lane.
