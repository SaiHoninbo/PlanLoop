# PlanLoop Local Reader Device Enrollment Contract

> Historical source-boundary document.
>
> Preserved for provenance only.
>
> Not canonical for the new PlanLoop monorepo or current commercial product boundary.

## Status

```yaml
stage: LR0_DOCS_ONLY
implementation_authorized: false
```

## LR1 local installation identity

LR1 may create and store a local installation identity in the macOS Keychain.
This identity identifies the local app installation for local lifecycle and
diagnostic purposes only.

It does not claim or provide:

- cloud device enrollment
- remote workspace binding
- connector authorization
- remote device revocation
- a cloud account identity

The app must not place raw credentials in source files, logs, or ordinary
configuration files.

## LR3 enrollment boundary

Remote device enrollment is a separate implementation lane. It must bind a
device to a logical workspace without uploading true local paths, local file
content, or raw connector credentials to the cloud.

The future contract must cover:

- enrollment initiation and explicit local owner approval
- device identity creation and rotation
- workspace binding and unbinding
- device status and heartbeat metadata
- connector credential issuance, expiry, rotation, and revoke
- local behavior when enrollment or cloud reachability is unavailable
- audit metadata and retention

Enrollment must not dynamically expand local roots. Any root change continues
to use the existing device-local mapping and startup-only approval path.

## Revoke semantics

LR1 local revoke stops the managed runtime and causes approval revalidation on
the next start. LR3 remote revoke denies new connector requests and
invalidates the remote device or connector session. Local runtime shutdown is
an explicit policy choice, not an implicit cloud guarantee.
