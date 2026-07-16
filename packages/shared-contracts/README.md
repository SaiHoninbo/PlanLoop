# PlanLoop Shared Contracts

This package is the canonical provider-neutral Contract V1.1 surface shared by
Cloud and Desktop integration work.

It defines:

- issuer and audience normalization;
- mode-specific provider binding shape;
- deterministic device-proof canonical bytes;
- deterministic heartbeat canonical bytes;
- golden vectors for cross-language verification.

The heartbeat proof is device-authoritative. It does not require a human bearer
token, but Cloud must still reject revoked devices, inactive membership, and
organization mismatches at the service boundary.
