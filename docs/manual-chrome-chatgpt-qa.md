# Manual Chrome ChatGPT QA

Use a dedicated disposable ChatGPT thread only. Do not use production project, governance, customer, secret, or personally sensitive conversations.

Required checks:

- Load the unpacked production `dist/` build in system Google Chrome.
- Confirm long conversation collapse and Restore All.
- Confirm Restore All prevents same-conversation recollapse.
- Confirm selection, focus, composer, copy, code block, citation, and streaming behavior remain usable.
- Confirm same-page extension disable or reload restores host content visibility and leaves no visible dead restore control.
- Do not preserve conversation IDs, cookies, account identifiers, or unredacted conversation screenshots in evidence.
