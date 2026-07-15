# PlanLoop Local Reader macOS Packaging Contract

> Historical source-boundary document.
>
> Preserved for provenance only.
>
> Not canonical for the new PlanLoop monorepo or current commercial product boundary.

## Staged packaging boundary

```yaml
LR1:
  packaging: local_app_runtime_capability
  DMG_required: false
LR1_5:
  packaging: reproducible_local_bundle
  install_test: unsigned_or_ad_hoc
LR2:
  packaging: formal_distribution
  requirements:
  - Developer_ID_signing
  - notarization
  - DMG
  - clean_Mac_install
```

This is a contract only. It does not authorize SwiftUI, Xcode, signing,
notarization, DMG creation, or release publication.

## Ownership boundary

The future app may own UI, lifecycle requests, diagnostics, and app packaging.
The existing Node.js runtime remains responsible for readonly MCP serving,
root policy, path safety, and MCP readiness.

The app must not embed a second filesystem policy or silently include local
credentials, raw connector tokens, local file contents, or unrestricted root
paths in a bundle.

## LR1 packaging expectations

- A local app/runtime process boundary is explicit and diagnosable.
- Runtime and app versions can report compatibility.
- Local identity and required secrets use Keychain or approved local storage.
- Packaging smoke can verify bundle contents without requiring distribution
  signing.
- Install and uninstall behavior must not silently delete user data or
  credentials.

## LR1.5 reproducibility

The local bundle must have a bounded input manifest, deterministic build
inputs where practical, reproducible package metadata, and a smoke test that
detects unexpected files or embedded secrets.

## LR2 distribution

Formal distribution requires Developer ID signing, notarization, DMG
verification, clean-Mac installation, Keychain access verification, runtime
startup verification, and compatibility diagnostics. These are separate from
LR1 capability acceptance.
