# Repo Visibility Bootstrap Request Example

Use this when GPT needs stable repo context before deeper planning:

```text
Before planning implementation, generate a repo visibility bootstrap pack for the target repo.
This is read-only context acquisition only.
Do not edit, stage, commit, push, clean, or revert.

Purpose:
Give GPT stable repo context because direct MCP view can be partial or unreliable.

Run:
npm run orchestrator:repo-visibility-pack -- --root . --mode personal-full

Then return:
- repo-truth.md
- repo-tree.txt
- safe-files-index.json
- excluded-files.md
- sensitive-paths-blocked.md
- bootstrap-summary.md
- full-repo-context parts, or a compact chunk summary if there are many parts

After GPT reviews the pack, we will decide the actual implementation slice.
```
