# Manual Chrome ChatGPT QA

Use a dedicated disposable ChatGPT thread only. Do not use production project, governance, customer, secret, or personally sensitive conversations.

## Extension E2E browser mode

`npm run test:e2e` uses a dedicated Playwright Chromium profile with a fixed viewport. On macOS it detects the display containing the mouse pointer and places the test window on another active display when one exists; with only one display, it starts off-screen so it does not cover the active work area while still accepting real Playwright pointer input.

For an explicitly requested visual E2E check, use `PLANLOOP_E2E_VISIBLE=1 npm run test:e2e`. With multiple displays it remains on the display away from the pointer; with one display this override opens a normal visible test window. It still uses a disposable profile and does not connect to the user's existing Chrome profile.

Required checks:

- Load the unpacked production `dist/` build in system Google Chrome.
- Confirm long conversation collapse shows the collapsed count badge on the floating launcher; no fixed Restore card is present.
- Open the launcher menu, choose Restore All, and confirm it prevents same-conversation recollapse and clears the badge.
- Confirm both Quick Actions toolbars appear: below the latest completed assistant reply and above the composer.
- Confirm the input Quick Actions toolbar collapses and retains its state after reload; no reply toolbar should appear under assistant replies.
- Confirm each action can switch between `↵` insert-at-caret and `➤` insert-and-send, and that the choice persists per action.
- Confirm an existing composer draft is preserved, selected text is replaced, and the caret moves after inserted text.
- In the Side Panel「快速鈕」頁籤, confirm all 10 department template packs appear, replace requires confirmation, append preserves existing actions, and saving/reloading retains the applied pack.
- In the Side Panel「對話」頁籤, confirm the heading is「已載入節點」and the count reflects currently mounted ChatGPT message nodes.
- Reload the same ChatGPT URL and confirm the panel briefly synchronizes, then shows only the new runtime's nodes and previews; old node buttons must not remain.
- Append an empty message shell and fill its text after a short delay; confirm the node first appears and its preview updates without refreshing the panel.
- Confirm template application de-duplicates by action ID and never exceeds 24 actions.
- Confirm selection, focus, composer, copy, code block, citation, and streaming behavior remain usable.
- Confirm same-page extension disable or reload restores host content visibility and leaves no visible dead restore surface.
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
