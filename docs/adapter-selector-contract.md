# ChatGPT Adapter And Selector Contract

- Origin: `https://chatgpt.com/*`.
- Root candidate: `main`.
- Message candidate: `[data-message-author-role]` with a unique, non-empty `data-message-id`.
- Streaming messages (`data-message-streaming="true"`) are never collapse candidates.
- Verified route grammar: `/c/<identifier>` or `/g/<gpt-identifier>/c/<identifier>` using non-empty ASCII identifiers. `/`, `/new`, authentication paths and unknown routes use root-generation identity.
- Missing root, malformed messages, duplicate identifiers, unsafe focus transfer, or selector drift fails open.
- Extension-owned nodes and classes are namespaced. MutationObserver ignores extension-owned mutations, disconnects while hidden, cancels pending work, and performs one bounded reconciliation when visible.
