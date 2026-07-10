# Observability Data Detection And Alerting Contract

## Purpose

This document defines the docs-only contract boundary for future
observability, data detection, and alerting in PlanLoopMCP.

It establishes:

- authority boundary
- observability, detection, alert, and notification separation
- signal taxonomy
- event taxonomy
- missing-data semantics
- detection rule contract
- severity and confidence semantics
- alert lifecycle
- deduplication and correlation rules
- audit and detection separation
- quality and token evidence boundaries
- privacy, retention, and redaction rules
- notification boundary
- operator action boundary
- implementation sequencing
- explicit non-goals
- stop conditions

This is a specification only.
It does not authorize runtime implementation, telemetry collection, event
ingestion, detection evaluation, alert delivery, dashboard work, schema work,
staging, commit, or push.

## Authority Boundary

Interpret this contract conservatively.

It establishes:

- `observability.authority: evidence_and_visibility_only`
- `detection.authority: condition_evaluation_only`
- `alert.authority: operator_attention_only`
- `notification.authority: delivery_only`

It must not be interpreted as:

- remediation authorization
- execution authority
- runtime control authority
- repository mutation authority
- deployment authorization
- proof that a detection engine exists
- proof that alert delivery is operational
- proof that quality regression has been automatically determined

Required rules:

- `alert != remediation authorization`
- `notification success != alert resolution`
- `detection event != cohort quality result`
- `missing data != healthy`

## Relationship To Existing Authority Sources

This contract depends on, and must not override:

- `docs/audit-log-contract.md`
  - audit is evidence, not authority
  - before/after summaries must remain safely redacted
- `docs/status-contract.md`
  - `/health` is liveness only
  - `/status` is readonly context and audit metadata only
- `docs/agent-acceleration-quality-evaluation-contract.md`
  - quality evidence remains separate from efficiency evidence
  - no cohort quality result may be inferred from one detection event
- `docs/token-savings-evidence-layer.md`
  - token evidence remains evidence only
  - sample counts must not be changed through this lane
- `docs/zeabur-cloud-identity-rbac-schema-api-architecture.md`
  - metadata-only cloud boundary remains fixed
  - local file content, raw tokens, and absolute local paths remain prohibited

## Concept Separation

### Observability

Observability means bounded collection or presentation of observable signals,
such as:

- heartbeat summaries
- status summaries
- audit metadata
- connector request outcomes
- configuration revision metadata
- version metadata
- bounded quality-evidence status

Observability does not imply anomaly, enforcement, or execution authority.

### Detection

Detection means evaluation of one or more signals through a declared rule that
produces a condition assessment, such as:

- `NORMAL`
- `DEGRADED`
- `WARNING`
- `INCIDENT_CANDIDATE`
- `INSUFFICIENT_EVIDENCE`

Detection does not authorize remediation or mutation.

### Alert

An alert means a detection result requires operator attention.

An alert does not mean:

- root cause is proven
- remediation is authorized
- remediation has been executed
- security incident is confirmed
- quality regression is proven

### Notification

Notification is only a delivery attempt for an alert state.

Notification failure must not rewrite source detection truth.

## Signal Taxonomy

Future signals must be classified into at least:

- `LIVENESS`
- `READINESS`
- `AVAILABILITY`
- `AUTHORIZATION`
- `SECURITY`
- `CONFIGURATION`
- `VERSION`
- `QUALITY`
- `USAGE`
- `CAPACITY`
- `AUDIT`
- `DELIVERY`

Each signal definition must declare:

- `signal_class`
- `source`
- `freshness_expectation`
- `scope`
- `confidence`
- `missing_data_behavior`
- `allowed_consumer`
- `prohibited_inference`

Required missing-data states:

- `NOT_OBSERVED`
- `STALE`
- `NOT_APPLICABLE`
- `INSUFFICIENT_EVIDENCE`
- `SOURCE_UNAVAILABLE`

No signal contract may treat missing data as healthy by default.

## Event Taxonomy

This lane defines entity-level contract only, not schema implementation.

Future event entities must include:

- `RuntimeHeartbeat`
- `TunnelStatusEvent`
- `ConnectorRequestEvent`
- `AuthorizationEvent`
- `AuditEvent`
- `MetricEvent`
- `DetectionRule`
- `DetectionEvent`
- `AlertInstance`
- `NotificationDelivery`

Each entity must eventually declare:

- `entity_name`
- `purpose`
- `source`
- `workspace_scope`
- `device_scope`
- `timestamp_semantics`
- `status_or_lifecycle`
- `sensitive_fields`
- `redaction_rules`
- `retention_class`
- `dedup_key`
- `correlation_key`
- `audit_requirement`

## Detection Domains

The first contract version must cover at least these future detection domains:

- `AVAILABILITY`
- `SECURITY`
- `CONFIGURATION_DRIFT`
- `MCP_QUALITY`
- `AGENT_QUALITY`
- `USAGE_CAPACITY`
- `DELIVERY`

Representative future examples:

- availability:
  - heartbeat missing
  - heartbeat stale
  - repeated connector failure
  - tunnel state unavailable
  - incompatible version metadata
- security:
  - repeated authorization denial
  - revoked token use attempt
  - device/workspace mismatch
  - prohibited field exposure attempt
  - redaction failure
- configuration drift:
  - revision behind expected revision
  - assignment mismatch
  - stale device binding
  - conflicting metadata revision
- MCP quality:
  - valid UTF-8 file rejected
  - repeated `binary_file` mismatch
  - abnormal tool failure rate
  - protocol or version mismatch
- agent quality:
  - hard guard event recorded
  - mandatory verification omission
  - false `PASS` claim
  - false remote-alignment claim
  - evidence integrity failure
- usage and capacity:
  - sustained limit pressure
  - output truncation frequency
  - request rate threshold
  - stale or missing capacity evidence
- delivery:
  - repeated delivery failure
  - notification destination unavailable
  - retry exhaustion

These examples are contract vocabulary only, not runtime commitments.

## Detection Rule Contract

Each future detection rule must declare:

- `rule_id`
- `rule_version`
- `rule_status`
- `detection_domain`
- `signal_sources`
- `scope`
- `evaluation_window`
- `condition`
- `missing_data_behavior`
- `severity`
- `confidence_rule`
- `dedup_key`
- `correlation_key`
- `suppression_rule`
- `recovery_condition`
- `alert_eligible`
- `required_evidence`
- `prohibited_inference`
- `owner`

Allowed `rule_status` values:

- `DRAFT`
- `ACTIVE`
- `DISABLED`
- `RETIRED`

Required principles:

- rule version must remain fixed for evaluated events
- rule changes must not rewrite old detection events
- missing data must not auto-convert to healthy
- each detection event must preserve the evaluated rule version
- suppression must not delete source evidence

## Severity And Confidence

Allowed severity values:

- `INFO`
- `LOW`
- `MEDIUM`
- `HIGH`
- `CRITICAL`

Severity indicates potential impact, not evidence strength.

Allowed confidence values:

- `LOW`
- `MEDIUM`
- `HIGH`

Confidence indicates evidence completeness and credibility, not impact.

Required rule:

- `high severity != high confidence`

Examples:

- suspected secret exposure may be `CRITICAL` plus `LOW` confidence
- confirmed stale heartbeat may be `MEDIUM` plus `HIGH` confidence

## Detection, Alert, And Notification Result Separation

The following states must remain separate:

- `signal_observed`
- `detection_rule_evaluated`
- `detection_event_created`
- `alert_instance_created`
- `notification_delivery_attempted`
- `notification_delivery_succeeded`

Required implications:

- a detection event may exist without an alert
- an alert may exist while notification fails
- notification success does not mean the alert is resolved
- closing an alert must not rewrite the source detection event

## Alert Lifecycle

The initial alert lifecycle vocabulary is:

- `OPEN`
- `ACKNOWLEDGED`
- `INVESTIGATING`
- `RESOLVED`
- `SUPPRESSED`
- `CLOSED`

Each future `AlertInstance` must preserve at least:

- `alert_id`
- `source_detection_event_ids`
- `workspace_scope`
- `device_scope`
- `severity`
- `confidence`
- `status`
- `opened_at`
- `acknowledged_at`
- `resolved_at`
- `closed_at`
- `assigned_owner`
- `resolution_summary`
- `suppression_reason`

Required boundaries:

- acknowledgment does not equal resolution
- suppression does not equal false positive
- resolved does not equal remediation executed
- closed does not equal source evidence deleted
- alert status does not authorize runtime or repository mutation

Required transition semantics:

- acknowledgment requires `actor` and `timestamp`
- resolution requires a bounded `resolution_summary` and linked source evidence
- closure must not delete source detection events or source audit references
- suppression requires a `suppression_reason` plus either an expiry or review
  condition
- recurrence must follow an explicit `reopen_policy`
- notification delivery must not directly change the alert lifecycle state
- `RESOLVED` does not prove remediation execution
- `CLOSED` does not prove root cause confirmation

Required recurrence and reopen rules:

- recurrence after `CLOSED` must either reopen through explicit policy or create
  a linked new alert
- recurrence during `SUPPRESSED` must still preserve `repeat_count` and
  `last_seen_at`
- suppression must not erase lineage between source detection evidence and alert
  history

## Deduplication And Correlation

Each repeated-event or alert contract must declare:

- `dedup_key`
- `correlation_key`
- `evaluation_window`
- `reopen_policy`
- `repeat_count`
- `first_seen_at`
- `last_seen_at`

Required rules:

- identical repeated events must not create unlimited new alerts
- different root causes must not be merged only because severity matches
- correlation is analytical, not a rewrite of raw events
- closed alerts that recur must follow an explicit reopen policy
- deduplication and suppression must not lose event counts

Required state-history rule:

- state transitions must preserve alert lineage rather than overwrite the fact
  that earlier states occurred

## Audit And Detection Boundary

Audit events and detection events must remain distinct.

`audit_event` answers:

- what action or outcome was recorded

`detection_event` answers:

- what condition was inferred from observed signals

Required rules:

- detection events should reference source audit or event IDs rather than copy
  sensitive payloads
- audit records must not be rewritten because of later detection outcomes
- audit remains historical evidence, not a detection result
- detection events must not rewrite source audit or source event truth

## Quality And Token Evidence Boundary

### Quality Boundary

Detection may indicate:

- quality hard guard event exists
- evidence record is missing required fields
- observation coverage is insufficient
- mandatory verification omission is present

Detection must not directly produce:

- `PROVISIONAL_NO_QUALITY_REGRESSION_OBSERVED`

Cohort-level quality results remain governed by
`docs/agent-acceleration-quality-evaluation-contract.md`.

### Token Boundary

Detection may indicate:

- token evidence missing
- calculator record excluded
- actual token source unavailable
- formula validation failed

Detection must not:

- change multipliers
- increase sample counts
- infer efficiency improvement
- treat token change as a quality result

Current evidence state remains:

- `token_savings_closed_samples: 1`
- `quality_samples: 0`
- `quality_preservation_proven: no`

## Retention Taxonomy

Retention classes define storage intent and evidence immutability semantics.
They do not define production retention periods or concrete expiry durations.

Every retained observability entity must eventually declare:

- `retention_class`
- `purpose`
- `minimum_required_metadata`
- `source_evidence_immutable`
- `expiry_behavior`
- `deletion_authority`
- `redaction_required`
- `hold_eligible`

### Retention Classes

#### `TRANSIENT_OPERATIONAL`

- `purpose: short-lived operational summaries and bounded freshness signals`
- `minimum_required_metadata: timestamp, scope, signal type, safe status summary`
- `source_evidence_immutable: no`
- `expiry_behavior: may expire as transient state, but expiry must not imply the
  event never existed when a related retained evidence record exists`
- `deletion_authority: future bounded operational retention policy only`
- `redaction_required: yes`
- `hold_eligible: no by default`

#### `BOUNDED_METRIC`

- `purpose: bounded metric or usage summaries without arbitrary payload storage`
- `minimum_required_metadata: metric type, timestamp, scope, safe summary,
  rule/version linkage where applicable`
- `source_evidence_immutable: yes for retained summary records`
- `expiry_behavior: may age out under future metric policy without rewriting
  historical decisions that cited the metric`
- `deletion_authority: future bounded metric retention policy only`
- `redaction_required: yes`
- `hold_eligible: limited`

#### `SECURITY_EVIDENCE`

- `purpose: preserved security-relevant detection evidence and safe supporting
  metadata`
- `minimum_required_metadata: timestamp, scope, severity, confidence, safe
  category, source references, rule version`
- `source_evidence_immutable: yes`
- `expiry_behavior: expiry must not be represented as proof that the event did
  not occur`
- `deletion_authority: future security-governed retention authority only`
- `redaction_required: yes`
- `hold_eligible: yes`

#### `AUDIT_EVIDENCE`

- `purpose: historical audit traceability for actions and outcomes`
- `minimum_required_metadata: stable audit fields and safe before/after summary`
- `source_evidence_immutable: yes`
- `expiry_behavior: expiry must not rewrite the historical fact that an audited
  action or outcome was recorded`
- `deletion_authority: future audit-governed retention authority only`
- `redaction_required: yes`
- `hold_eligible: yes`

#### `ALERT_LIFECYCLE`

- `purpose: alert-state lineage, repeat counts, ownership, and bounded
  resolution history`
- `minimum_required_metadata: alert id, source detection references, status
  history, timestamps, assigned owner, suppression or resolution summaries`
- `source_evidence_immutable: yes for linked source references and state
  lineage`
- `expiry_behavior: closing or suppressing an alert must not delete linked
  source detection evidence`
- `deletion_authority: future alert-retention authority only`
- `redaction_required: yes`
- `hold_eligible: yes`

#### `DELIVERY_EVIDENCE`

- `purpose: notification-attempt history and bounded delivery outcomes`
- `minimum_required_metadata: alert id, channel, destination reference,
  attempted_at, delivery_status, failure_category, retry_count`
- `source_evidence_immutable: yes for retained delivery-attempt records`
- `expiry_behavior: expiry must not be represented as proof that no delivery
  attempt occurred`
- `deletion_authority: future delivery-retention authority only`
- `redaction_required: yes`
- `hold_eligible: limited`

Required retention rules:

- retention class does not equal a production time period
- this lane does not define production retention durations
- alert closure or suppression must not delete source detection evidence
- detection events must not rewrite source audit or source event truth
- expiry must not be described as if the event never happened
- hold may preserve only already-authorized redacted metadata
- retention must never justify storing raw secrets, local content, or absolute
  local paths

## Data Retention, Privacy, And Redaction Boundary

Cloud-visible observability data may include:

- logical IDs
- device and workspace identifiers
- event type
- timestamp
- status
- severity
- confidence
- redacted result summary
- safe error category
- rule ID and version
- configuration revision
- path hash or redacted relative summary

Cloud-visible observability data must not include:

- absolute local paths
- local file content
- full filesystem listings
- raw connector tokens
- credentials
- raw secrets
- browser cookies
- unredacted connector payload
- raw private source excerpt

`MetricEvent` must not become an arbitrary payload-storage channel.

Retention and privacy must remain aligned.

Required rules:

- immutable evidence classes may retain only redacted, allowed metadata
- raw sensitive payloads must not be retained merely to support later
  investigation
- legal, security, or investigation hold concepts must operate only on allowed
  redacted metadata in this contract layer
- source evidence immutability does not authorize raw secret preservation

## Notification Boundary

This contract defines future notification vocabulary only.

Candidate channels may include:

- `IN_APP`
- `EMAIL`
- `WEBHOOK`
- `CHAT`

This lane does not authorize:

- SMTP
- Slack
- LINE
- Discord
- PagerDuty
- SMS
- push notification
- webhook sender implementation

Each future `NotificationDelivery` must preserve at least:

- `delivery_id`
- `alert_id`
- `channel`
- `destination_reference`
- `attempted_at`
- `delivery_status`
- `failure_category`
- `retry_count`

Allowed `delivery_status` vocabulary may include:

- `PENDING`
- `ATTEMPTED`
- `DELIVERED`
- `FAILED`
- `RETRY_SCHEDULED`
- `ABANDONED`

Destination storage must use safe references rather than unnecessary sensitive
data.

## Operator Action Boundary

An alert may suggest:

- review
- acknowledge
- investigate
- open a separate remediation gate
- verify source evidence
- rotate a credential through a separately authorized flow

An alert must not itself:

- revoke membership
- rotate a token
- restart runtime
- change configuration
- modify the repository
- commit or push
- execute rollback
- close a quality gate
- declare an incident resolved

All mutations still require separate authorization and audit.

## Implementation Sequencing

Recommended future sequencing:

1. finalize the observability, detection, and alerting contract
2. define signal and entity matrix semantics
3. review privacy, redaction, and operator-action boundaries
4. authorize later bounded runtime or schema lanes separately
5. authorize later delivery or dashboard lanes separately

This lane must not collapse those later steps into one batch.

## Explicit Non-Goals

This lane does not include:

- runtime telemetry collector
- event bus
- queue
- scheduler
- detection engine
- alert dispatcher
- notification sender
- dashboard
- admin UI
- database schema
- Prisma models
- Zeabur deployment
- retention implementation
- SLO enforcement
- incident response automation
- classifier remediation
- quality calculator
- token calculator changes
- historical backfill
- sample count changes

## Stop Conditions

Stop and return `BLOCKED` if work would require:

- runtime implementation
- status endpoint modification
- audit runtime modification
- telemetry ingestion
- detection evaluator implementation
- alert scheduler implementation
- notification integration
- Prisma schema changes
- package changes
- test changes
- roadmap changes
- quality contract changes
- token contract changes
- Zeabur architecture changes
- creation of a third tracked file
- storage of local content, absolute paths, or raw secrets
- pre-counting token or quality samples
- claims that observability, detection, or alerting is already implemented

## Required Generation Closeout

Successful generation in this lane must report:

- `result: PASS`
- `formal_state: PASS_OBSERVABILITY_DATA_DETECTION_AND_ALERTING_CONTRACT_GENERATED_UNCOMMITTED`
- `documents_generated` includes this file and the matrix document
- `document_reviewed: pending`
- `artifact_state: GENERATED_IN_WORKING_TREE`
- `repository_history_state: NOT_COMMITTED`
- `remote_repository_state: NOT_UPDATED`
- `docs_only_lane: yes`
- `runtime_files_changed: no`
- `tests_run: no`
- `token_savings_sample_precounted: no`
- `quality_sample_precounted: no`
- `quality_preservation_proven: no`
- `staged: no`
- `commit: no`
- `push: no`
- `scope_drift: no`
