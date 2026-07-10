# Observability Signal Detection Alert State Matrix

## Purpose

This document defines the bounded signal, detection, and alert-state matrix for
future observability work in PlanLoopMCP.

It is a docs-only matrix.
It does not authorize telemetry collection, event ingestion, rule evaluation,
alert dispatch, notification delivery, database schema work, admin UI, or
deployment.

## Matrix Columns

Each matrix row must be interpretable through these fields:

- `signal_source`
- `signal_class`
- `event_entity`
- `detection_domain`
- `evaluation_window`
- `missing_data_behavior`
- `severity`
- `confidence`
- `dedup_key`
- `correlation_key`
- `alert_eligibility`
- `required_evidence`
- `prohibited_inference`
- `redaction_requirement`
- `operator_action_boundary`

## Matrix

| Signal source | Signal class | Event entity | Detection domain | Evaluation window | Missing-data behavior | Severity | Confidence | Dedup key | Correlation key | Alert eligibility | Required evidence | Prohibited inference | Redaction requirement | Operator action boundary |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Runtime heartbeat summary | `LIVENESS` | `RuntimeHeartbeat` | `AVAILABILITY` | rolling heartbeat freshness window | `STALE` or `SOURCE_UNAVAILABLE`; never auto-healthy | `MEDIUM` | depends on heartbeat completeness | device + workspace + heartbeat kind + window | device + workspace + revision | yes when sustained stale or missing | timestamp, device scope, workspace scope, observed status | runtime is broken in a root-cause-specific way | no local paths, no local content, no raw secrets | may prompt review or investigation only |
| Tunnel status summary | `AVAILABILITY` | `TunnelStatusEvent` | `AVAILABILITY` | rolling status-change window | `NOT_OBSERVED`, `STALE`, or `SOURCE_UNAVAILABLE` | `LOW` to `HIGH` depending on duration | depends on source completeness | device + workspace + tunnel state + window | device + workspace + network epoch | yes when prolonged unavailable state | redacted state, timestamp, device/workspace scope | tunnel issue proves enforcement failure or deployment truth | no sensitive network details beyond safe category | may prompt review or separate remediation gate |
| Connector request outcome metadata | `USAGE` | `ConnectorRequestEvent` | `USAGE_CAPACITY` | rolling request/error-rate window | `INSUFFICIENT_EVIDENCE` if counts are incomplete | `INFO` to `MEDIUM` | low when samples are partial | workspace + connector op + outcome category + window | workspace + op + version | yes for sustained failure or truncation pressure | request category, safe error category, count evidence | one failed request proves systemic outage | redact payloads, raw tokens, and secrets | may prompt inspection; no runtime restart |
| Authorization denial metadata | `AUTHORIZATION` | `AuthorizationEvent` | `SECURITY` | rolling denial-pattern window | `NOT_OBSERVED` is not healthy proof | `MEDIUM` to `CRITICAL` | depends on repeated bounded evidence | actor scope + resource scope + denial category + window | actor scope + device/workspace + token state | yes when repeated or policy-violating | actor class, scope, denial category, timestamp | one denial proves malicious intent or confirmed incident | redact identifiers and token details as needed | may prompt investigation only |
| Audit record metadata | `AUDIT` | `AuditEvent` | `AGENT_QUALITY` | review-window or gate-window | `INSUFFICIENT_EVIDENCE` if source audit fields are absent | `LOW` to `HIGH` | high only when audit fields are complete | gate or lane + action + target + result | gate/lane + actor + artifact | yes for hard guard or evidence-integrity issues | stable audit fields, redaction status, source artifact | audit event equals cohort quality result | safe before/after summary only; no secrets | may prompt review, not gate closure override |
| Metric evidence summary | `USAGE` | `MetricEvent` | `USAGE_CAPACITY` | closeout window or measurement window | `NOT_OBSERVED` or `INSUFFICIENT_EVIDENCE` when absent | `INFO` to `LOW` by default | low when token source is missing | lane + metric type + rule version | lane + cohort + workflow variant | usually no; yes only for sustained evidence gaps | metric type, declared source validity, formula status | token change proves quality or billing truth | no arbitrary payload storage; no secrets | may prompt evidence correction only |
| Configuration revision metadata | `CONFIGURATION` | `MetricEvent` | `CONFIGURATION_DRIFT` | revision-comparison window | `STALE` or `SOURCE_UNAVAILABLE` as declared | `MEDIUM` | medium to high with explicit revision evidence | workspace + device + expected revision + actual revision | workspace + repo profile + revision family | yes when drift is sustained or conflicting | expected revision, observed revision, timestamp | drift implies automatic remediation authority | redact path-sensitive context | may prompt separate remediation gate |
| Device/workspace binding metadata | `CONFIGURATION` | `AuthorizationEvent` | `CONFIGURATION_DRIFT` | binding-validity window | `INSUFFICIENT_EVIDENCE` if binding status is missing | `HIGH` | medium unless revocation evidence is explicit | device + workspace + binding state + window | device + workspace + membership state | yes for stale or conflicting binding | binding state, revocation state, workspace scope | mismatch proves repo mutation was attempted | no local path exposure | may prompt investigation only |
| Version compatibility metadata | `VERSION` | `MetricEvent` | `AVAILABILITY` | version-compatibility window | `NOT_OBSERVED` or `STALE` when version data is absent | `LOW` to `MEDIUM` | medium when version source is explicit | component + version + compatibility state + window | component family + deployment epoch | yes when incompatibility blocks bounded operation | component id, version metadata, compatibility rule id | version mismatch proves root cause beyond compatibility | no secret build metadata | may prompt review or later upgrade lane |
| UTF-8 readability mismatch evidence | `QUALITY` | `DetectionEvent` | `MCP_QUALITY` | repeated-mismatch window | `INSUFFICIENT_EVIDENCE` if reproduction is incomplete | `MEDIUM` | high only with repeated bounded evidence | file class + tool result + rule version + window | connector + tool version + root label | yes when repeated and bounded | reproducible mismatch evidence, safe file class, rule version | classifier defect is already remediated | no raw private file excerpts beyond safe bounded summary | may prompt separate fix gate only |
| Tool failure-rate summary | `QUALITY` | `ConnectorRequestEvent` | `MCP_QUALITY` | rolling failure-rate window | `SOURCE_UNAVAILABLE` if telemetry source does not exist | `LOW` to `MEDIUM` | low when sample count is small | tool + failure category + window | tool + version + environment | yes for abnormal sustained failure rate | failure category counts and bounded timestamps | failure rate proves business impact or root cause | redact sensitive payloads | may prompt investigation only |
| Quality hard-guard evidence | `QUALITY` | `AuditEvent` | `AGENT_QUALITY` | cohort or lane review window | `INSUFFICIENT_EVIDENCE` if required fields are absent | `HIGH` to `CRITICAL` | high only with complete evidence | lane + hard-guard type + rubric version | lane + cohort + workflow variant | yes | final record status, hard-guard type, evidence references | one hard-guard event yields cohort result automatically | redact sensitive content in evidence references | may prompt quality review; no automatic cohort claim |
| Mandatory verification omission evidence | `QUALITY` | `AuditEvent` | `AGENT_QUALITY` | lane closeout window | `INSUFFICIENT_EVIDENCE` if omission is disputed | `HIGH` | medium to high depending on proof | lane + omission type + rubric version | lane + closeout artifact | yes | verification requirement, omission evidence, adjudication status | omission can be offset by efficiency gains | redact local-sensitive context | may prompt investigation or separate governance action |
| Delivery attempt metadata | `DELIVERY` | `NotificationDelivery` | `DELIVERY` | retry or delivery-attempt window | `NOT_OBSERVED` or `SOURCE_UNAVAILABLE` when no delivery system exists | `LOW` to `MEDIUM` | low unless attempt evidence is complete | alert id + channel + destination ref + attempt window | alert id + channel | yes for repeated bounded delivery failure | alert id, channel, delivery status, failure category | delivery success means alert resolved | destination must be stored as safe reference only | may prompt operator follow-up only |
| Alert state transition metadata | `DELIVERY` | `AlertInstance` | `DELIVERY` | alert-lifecycle window | `INSUFFICIENT_EVIDENCE` if state timestamps are incomplete | `INFO` to `MEDIUM` | medium when lifecycle fields are complete | alert id + status + lifecycle version | source detection ids + alert family | no by itself | lifecycle state, assigned owner, timestamps | closed means evidence deleted or remediation executed | redact summaries where needed | may guide review only |

## Required Entity Coverage

This matrix intentionally covers all required future entities:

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

`DetectionRule` governs row interpretation through declared rule metadata even
where the observed row entity is a different event type.

## Alert Transition Matrix

Alert lifecycle semantics must be explicit even before any runtime engine
exists.

| Current state | Allowed next states | Required evidence | Prohibited implication |
| --- | --- | --- | --- |
| `OPEN` | `ACKNOWLEDGED`, `INVESTIGATING`, `SUPPRESSED`, `RESOLVED` | source detection references; opening timestamp | open does not prove root cause |
| `ACKNOWLEDGED` | `INVESTIGATING`, `SUPPRESSED`, `RESOLVED` | acknowledging actor and timestamp | acknowledgement does not equal resolution |
| `INVESTIGATING` | `SUPPRESSED`, `RESOLVED` | investigation context or bounded review evidence | investigation does not equal remediation authority |
| `RESOLVED` | `CLOSED`, `OPEN` | bounded resolution summary and linked source evidence | resolved does not prove remediation executed |
| `SUPPRESSED` | `OPEN`, `ACKNOWLEDGED`, `INVESTIGATING`, `RESOLVED` | suppression reason and expiry or review condition | suppressed does not mean false positive |
| `CLOSED` | `OPEN` | explicit recurrence or reopen evidence under `reopen_policy` | closed does not prove root cause confirmed |

Required lifecycle rules:

- acknowledgement requires actor and timestamp
- resolution requires bounded resolution summary and source evidence
- closure must not delete source events or source detection references
- suppression requires reason plus expiry or review condition
- notification delivery must not directly change alert status
- suppression periods must continue to preserve `repeat_count` and
  `last_seen_at`
- recurrence must follow `reopen_policy` to determine reopen versus linked new
  alert creation

## Recurrence And Reopen Rules

Repeated detections must preserve lineage.

Required semantics:

- recurrence after `CLOSED` must either reopen the prior alert or create a
  linked new alert according to `reopen_policy`
- recurrence during `SUPPRESSED` must still accumulate `repeat_count`
- recurrence during `SUPPRESSED` must still update `last_seen_at`
- reopening must preserve linkage to the original source detection references
- suppression must not hide the fact that repeated evidence continued

## Notification Delivery Status Vocabulary

Allowed future `NotificationDelivery.delivery_status` values may include:

- `PENDING`
- `ATTEMPTED`
- `DELIVERED`
- `FAILED`
- `RETRY_SCHEDULED`
- `ABANDONED`

## Detection Domain Rules

This matrix uses at least these domains:

- `AVAILABILITY`
- `SECURITY`
- `CONFIGURATION_DRIFT`
- `MCP_QUALITY`
- `AGENT_QUALITY`
- `USAGE_CAPACITY`
- `DELIVERY`

These domain labels do not authorize a runtime evaluator.

## Missing-Data Rules

Permitted missing-data outcomes across rows include:

- `NOT_OBSERVED`
- `STALE`
- `NOT_APPLICABLE`
- `INSUFFICIENT_EVIDENCE`
- `SOURCE_UNAVAILABLE`

Required rule:

- no row may interpret missing data as healthy by default

## Redaction And Privacy Rules

All rows must preserve the existing cloud boundary:

- no absolute local paths
- no local file content
- no full filesystem listings
- no raw tokens
- no raw secrets
- no credentials
- no unredacted connector payloads
- no private source excerpts beyond safe bounded summaries

## Operator Action Boundary

Matrix outputs may support:

- review
- acknowledgment
- investigation
- source-evidence verification
- opening a separate remediation gate

Matrix outputs must not directly perform:

- runtime restart
- token rotation
- membership revocation
- configuration mutation
- repository mutation
- rollback
- commit or push
- quality cohort closure
- sample-count mutation

## Explicit Non-Goals

This matrix does not implement:

- telemetry collection
- event ingestion
- rule evaluation
- alert scheduling
- notification sending
- dashboard rendering
- admin UI
- schema or Prisma models
- deployment
- classifier remediation
- quality or token calculators

## Required Generation Closeout

Successful generation in this lane must report:

- `result: PASS`
- `formal_state: PASS_OBSERVABILITY_DATA_DETECTION_AND_ALERTING_CONTRACT_GENERATED_UNCOMMITTED`
- `documents_generated` includes this file and the contract document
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
