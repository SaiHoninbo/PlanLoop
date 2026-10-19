# Quick Action Toolbar Contract

This file records the accepted toolbar behavior so UI or settings changes can be checked against one stable reference.

## Action definition

Each quick action has a stable `id`, a short `displayLabel` for the toolbar, a complete `label` for its tooltip/settings, and an independent `prompt` payload. Editing either name must not rewrite the prompt. Existing stored actions without `displayLabel` may receive a virtual legacy label in the UI, but reads and unrelated writes preserve the original stored record; only an explicit edit to that field persists a new value. Prompts preserve their exact stored string, including leading or trailing whitespace and line endings.

## Two-part button semantics

- The ordinary Quick Action's main label is **fill the full prompt only; do not send**.
- Its right secondary control uses the **↵ send affordance** and fills the full prompt before sending it.
- The pink clipboard button's main label is **paste clipboard content only; do not send**.
- Its right secondary control uses the **↵ send affordance** and pastes clipboard content before sending it.
- The clipboard button remains outside ordinary-action usage counts, pinning, and sorting.

## Toolbar and ordering

- Show up to five ordinary actions in one horizontal row; overflow scrolls horizontally.
- Keep the clipboard action fixed and outside ordinary action sorting, pinning, and usage counts.
- The `quickActions` array is the sole persisted manual order. The Side Panel and the More menu's keyboard-accessible reorder mode update that same ID sequence.
- Show the first five enabled, usable actions from the manual order in the main row; list remaining enabled, usable actions in the More menu in the same order.
- Every action, including disabled actions, can be moved in the Side Panel and More reorder mode. Disabled actions are never executable.
- Pin/unpin and usage metadata are preserved and updated independently; neither may change manual order.
- A reorder request carries the current order revision. Stale or incomplete ID sets are rejected without writing.
- The More menu contains remaining actions and pin controls without regrouping actions by pin or usage metadata.
- Pin controls have their own reserved space. Revealing them on hover/focus must not cover the action label or send control, shift the layout, or change the main action's click target.

## Clipboard boundary

The pink clipboard button remains a separate feature supporting text, long pasted-text cards, and images. A paste-and-send activation is one transaction: paste once, wait for host attachment/card readiness and the native send target within the same bounded deadline, then submit once. A timeout preserves the pasted content and reports that it was not sent; it must not instruct the user to click again as a normal success path. React replacement of the card may be followed only while the route, composer binding, and transaction-scoped unique attachment identity remain valid. Never reread or replay the clipboard during that transaction.

Quick Action display-name, pin, sort, or toolbar-style changes must not modify the clipboard transaction path.

## Regression checks

- Normalize old stored actions without discarding their definitions, pin state, or usage counts.
- Reject missing or duplicate action IDs and invalid persisted quick-action metadata; do not silently repair or replace user data.
- Serialize edits, reorder, pin, usage, and toolbar setting writes through the background mutation authority, which rereads current storage before merging each intent.
- Defer prompt autosave during IME composition. Use the same Unicode code-point limit in editor validation and storage, without truncating existing over-limit prompts.
- Keep explicit display labels independent from complete names and prompts.
- Preserve the five-item main-row cap, ordering semantics, one-row scroll behavior, and More menu pin controls.
- Visually verify that ordinary action text, pin controls, and send controls do not overlap at normal and narrow widths.
- Verify clipboard text/image paste-and-send separately whenever the clipboard pipeline changes.
- Assert main-label versus secondary-control semantics for ordinary actions and clipboard actions.
- For long clipboard text, cover delayed card readiness, same-attachment React replacement, and one-click send without replaying the clipboard.
