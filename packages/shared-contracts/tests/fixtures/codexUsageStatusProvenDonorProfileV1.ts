import {
  createProvenDonorProfileV1,
  type CreateProvenDonorProfileV1Input,
} from "../../src/provenDonorProfileV1.js";

export const CODEX_USAGE_STATUS_DONOR_CORE_V1: CreateProvenDonorProfileV1Input = {
  kind: "planloop.proven-donor-profile",
  version: 1,
  donorSourceIdentity: {
    repositoryId: "CodexUsageStatus",
    displayName: "CodexUsageStatus",
    revision: "74ec461e69769da1d235b5d4e94cede7d74f8050",
    tree: "aabdf25ad08c3cbdafc5060400c05afdbac30373",
  },
  capabilities: [
    {
      capabilityId: "HUD_PANEL_MECHANICS",
      statement: "The floating HUD panel visibility follows explicit enabled, focus, and position policy outcomes.",
      disposition: "ADAPT",
      targetCapabilityId: "planloop.desktop.hud.presentation",
      evidenceRefs: [
        {
          repositoryId: "CodexUsageStatus",
          revision: "74ec461e69769da1d235b5d4e94cede7d74f8050",
          path: "Sources/CodexUsageStatus/HUDVisibilityPolicy.swift",
          symbol: "HUDVisibilityPolicy.visibilityDecision",
        },
        {
          repositoryId: "CodexUsageStatus",
          revision: "74ec461e69769da1d235b5d4e94cede7d74f8050",
          path: "Sources/CodexUsageStatus/FloatingHUDPanelController.swift",
          symbol: "FloatingHUDPanelController.setChatTrackingVisibility",
        },
      ],
    },
    {
      capabilityId: "HUD_GEOMETRY_RETENTION",
      statement: "The HUD retains target-relative anchors through panel resizing and tracking-section growth.",
      disposition: "ADAPT",
      targetCapabilityId: "planloop.desktop.hud.geometry",
      evidenceRefs: [
        {
          repositoryId: "CodexUsageStatus",
          revision: "74ec461e69769da1d235b5d4e94cede7d74f8050",
          path: "Sources/CodexUsageStatus/HUDPlacementPolicy.swift",
          symbol: "HUDPlacementPolicy.anchor",
        },
        {
          repositoryId: "CodexUsageStatus",
          revision: "74ec461e69769da1d235b5d4e94cede7d74f8050",
          path: "Sources/CodexUsageStatus/HUDPlacementPolicy.swift",
          symbol: "HUDPlacementPolicy.chatTrackingResizeOrigin",
        },
      ],
    },
    {
      capabilityId: "MENU_BAR_DETAILED_EXECUTION_OWNERSHIP",
      statement: "The donor app delegate owns its NSStatusItem lifecycle and detailed status-item updates.",
      disposition: "REJECT",
      targetCapabilityId: null,
      evidenceRefs: [
        {
          repositoryId: "CodexUsageStatus",
          revision: "74ec461e69769da1d235b5d4e94cede7d74f8050",
          path: "Sources/CodexUsageStatus/AppDelegate.swift",
          symbol: "AppDelegate.statusItem",
        },
        {
          repositoryId: "CodexUsageStatus",
          revision: "74ec461e69769da1d235b5d4e94cede7d74f8050",
          path: "Sources/CodexUsageStatus/AppDelegate.swift",
          symbol: "AppDelegate.updateStatusItem",
        },
      ],
    },
  ],
  semanticProvenance: [
    {
      semanticId: "DONOR_HUD_FOCUS_VISIBILITY",
      statement: "Unknown focus fails closed to hidden; Codex focus may show or retain the panel only with an acceptable position.",
      semanticKind: "PRESENTATION_POLICY",
      capabilityId: "HUD_PANEL_MECHANICS",
      evidenceRefs: [
        {
          repositoryId: "CodexUsageStatus",
          revision: "74ec461e69769da1d235b5d4e94cede7d74f8050",
          path: "Sources/CodexUsageStatus/HUDVisibilityPolicy.swift",
          symbol: "HUDVisibilityPolicy.visibilityDecision",
        },
      ],
    },
    {
      semanticId: "DONOR_HUD_GEOMETRY_RETENTION",
      statement: "Target-relative panel edges remain stable when the panel or tracking section resizes.",
      semanticKind: "GEOMETRY_POLICY",
      capabilityId: "HUD_GEOMETRY_RETENTION",
      evidenceRefs: [
        {
          repositoryId: "CodexUsageStatus",
          revision: "74ec461e69769da1d235b5d4e94cede7d74f8050",
          path: "Sources/CodexUsageStatus/HUDPlacementPolicy.swift",
          symbol: "HUDPlacementPolicy.chatTrackingResizeOrigin",
        },
      ],
    },
    {
      semanticId: "DONOR_MENU_BAR_APP_OWNERSHIP",
      statement: "The menu-bar status item is owned and updated by the donor application's AppDelegate.",
      semanticKind: "EXECUTION_OWNERSHIP",
      capabilityId: "MENU_BAR_DETAILED_EXECUTION_OWNERSHIP",
      evidenceRefs: [
        {
          repositoryId: "CodexUsageStatus",
          revision: "74ec461e69769da1d235b5d4e94cede7d74f8050",
          path: "Sources/CodexUsageStatus/AppDelegate.swift",
          symbol: "AppDelegate.updateStatusItem",
        },
      ],
    },
  ],
  ownershipMappings: [
    {
      capabilityId: "HUD_PANEL_MECHANICS",
      donorOwnerId: "CodexUsageStatus.floating-hud",
      targetOwnerId: "planloop.desktop.hud.presentation",
      disposition: "ADAPT",
    },
    {
      capabilityId: "HUD_GEOMETRY_RETENTION",
      donorOwnerId: "CodexUsageStatus.hud-placement",
      targetOwnerId: "planloop.desktop.hud.geometry",
      disposition: "ADAPT",
    },
    {
      capabilityId: "MENU_BAR_DETAILED_EXECUTION_OWNERSHIP",
      donorOwnerId: "CodexUsageStatus.app-delegate.status-item",
      targetOwnerId: null,
      disposition: "REJECT",
    },
  ],
  adaptationDeltas: [
    {
      capabilityId: "HUD_PANEL_MECHANICS",
      summary: "Adapt policy outcomes to PlanLoop-owned presentation and lifecycle contracts instead of copying donor panel ownership.",
      preservedPrinciples: ["Unknown focus must not reveal the panel.", "Visibility decisions remain explicit and policy-driven."],
      targetConstraints: ["PlanLoop remains the target runtime owner.", "Do not reuse donor UI as target closure evidence."],
    },
    {
      capabilityId: "HUD_GEOMETRY_RETENTION",
      summary: "Adapt anchor retention to the target surface geometry and sizing model.",
      preservedPrinciples: ["Keep target-relative edges stable during resize.", "Retain existing position only when it is explicitly safe."],
      targetConstraints: ["Do not copy donor pixel constants without target validation.", "Target runtime behavior remains unverified by donor evidence."],
    },
  ],
};

export const CODEX_USAGE_STATUS_PROVEN_DONOR_PROFILE_V1 = createProvenDonorProfileV1(CODEX_USAGE_STATUS_DONOR_CORE_V1);
