# Quick Action Toolbar Contract

This file records the accepted toolbar behavior so UI or settings changes can be checked against one stable reference.

## Action definition

Each quick action has a stable `id`, a short `displayLabel` for the toolbar, a complete `label` for its tooltip/settings, and an independent `prompt` payload. Editing either name must not rewrite the prompt. Existing stored actions without `displayLabel` are normalized on read; recognized legacy labels receive a migrated short label, while other actions use their current label. The next settings snapshot persists the normalized label together with existing pins and usage counts.

## Toolbar and ordering

- Show up to five ordinary actions in one horizontal row; overflow scrolls horizontally.
- Keep the clipboard action fixed and outside ordinary action sorting, pinning, and usage counts.
- Sort ordinary actions by user pin order, then successful usage count descending, then configured order.
- Pin/unpin applies immediately. Usage increments after successful fill/send and changes visible ordering only at the next toolbar lifecycle.
- The More menu contains remaining actions and pin management, including controls for pinned actions.
- Pin controls have their own reserved space. Revealing them on hover/focus must not cover the action label or send control, shift the layout, or change the main action's click target.

## Clipboard boundary

The pink clipboard button remains a separate feature with its existing text, image, paste, and paste-and-send behavior. Quick Action display-name, pin, sort, or toolbar-style changes must not modify the clipboard transaction path.

## Regression checks

- Normalize old stored actions without discarding their definitions, pin order, or usage counts.
- Keep explicit display labels independent from complete names and prompts.
- Preserve the five-item main-row cap, ordering semantics, one-row scroll behavior, and More menu pin controls.
- Visually verify that ordinary action text, pin controls, and send controls do not overlap at normal and narrow widths.
- Verify clipboard text/image paste-and-send separately whenever the clipboard pipeline changes.
