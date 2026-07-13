# Manual Chrome ChatGPT QA

Use a dedicated disposable ChatGPT thread only. Do not use production project, governance, customer, secret, or personally sensitive conversations.

Required checks:

- Load the unpacked production `dist/` build in system Google Chrome.
- Confirm long conversation collapse and Restore All.
- Confirm Restore All prevents same-conversation recollapse.
- Confirm both Quick Actions toolbars appear: below the latest completed assistant reply and above the composer.
- Confirm the two toolbars collapse independently and retain their states after reload.
- Confirm each action can switch between `↵` insert-at-caret and `➤` insert-and-send, and that the choice persists per action.
- Confirm an existing composer draft is preserved, selected text is replaced, and the caret moves after inserted text.
- In the Options page, confirm all 10 department template packs appear, replace requires confirmation, append preserves existing actions, and saving/reloading retains the applied pack.
- Confirm template application de-duplicates by action ID and never exceeds 24 actions.
- Confirm selection, focus, composer, copy, code block, citation, and streaming behavior remain usable.
- Confirm same-page extension disable or reload restores host content visibility and leaves no visible dead restore control.
- Do not preserve conversation IDs, cookies, account identifiers, or unredacted conversation screenshots in evidence.

## Native Rail Lite

Use a disposable ChatGPT conversation with a visible native Prompt rail. Keep the browser page and conversation unchanged while checking:

- Only the existing native rail is enhanced; no second rail or extension-created rail appears.
- The native rail height, marker order, native tooltip, and direct marker navigation remain unchanged.
- Hovering a marker changes only the nearby marker scale/opacity; it never scrolls the conversation.
- A gap click delegates to the nearest native marker exactly once.
- An unknown marker keeps native behavior and does not show the custom five-card preview.
- A five-card preview appears only after a native marker click changes to a stable active node; clicking the already-active marker does not create a mapping.
- The learned preview distinguishes `GPT` and `我`, uses at most two previous cards, the current card, and two next cards, and disappears on pointer leave.
- Route changes, native rail replacement, reload, and extension teardown remove old preview and extension attributes.
- Test at desktop and a narrow responsive viewport; do not auto-scroll or force the full conversation to load.
