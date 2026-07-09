# Repo Adapter Profile Sample

## Example Command

```bash
npm run orchestrator:repo-adapter-profile -- \
  --repo Pixiu \
  --routing-prior "Choose this repo when the primary product outcome lands in Pixiu." \
  --preferred-mode "COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE" \
  --preferred-mode "PLAN_THEN_IMPLEMENT when scope expands" \
  --common-risk "Customer-facing contract changes need tighter narrowing." \
  --verification-default "typecheck" \
  --verification-default "relevant tests" \
  --avoid-pattern "Do not treat this profile as live repo truth." \
  --codex-reminder "Read target repo rules before execution."
```

## Example Outcome

The generator writes `repo-adapter-profile.md` containing:

- routing prior
- preferred execution modes
- common risk signals
- verification defaults
- avoid patterns
- Codex narrowing reminders

The profile is a planning artifact only. It does not authorize execution or
replace target-repo validation.
