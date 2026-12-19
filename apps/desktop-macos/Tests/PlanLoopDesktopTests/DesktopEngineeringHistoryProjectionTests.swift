import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct DesktopEngineeringHistoryProjectionTests {
    @Test
    func historyRowsStayInsideTheExactGoalBindingAndJobScope() throws {
        let envelope = try JSONDecoder().decode(
            GoalAuthorityLocationHistoryEnvelope.self,
            from: Data(Self.scopedReadback.utf8),
        )
        let projection = DesktopEngineeringHistoryProjection(envelope: envelope)

        #expect(projection.goalId == "goal-current")
        #expect(projection.bindingIds == ["binding-current", "binding-previous-current-goal"])
        #expect(projection.bindings.map(\.id) == ["binding-previous-current-goal"])
        #expect(projection.jobs.map(\.id) == ["job-current-goal"])
        #expect(projection.auditEvents.map(\.id) == ["audit-current-goal-binding"])
        #expect(projection.writerCustody.map(\.repositoryBindingId) == ["binding-current"])
        #expect(projection.recoveryRuns.compactMap { $0.job?.executionRunId } == ["run-current-goal"])
    }

    private static let scopedReadback = #"""
    {
      "readback": {
        "authority": "NOT_PROVEN",
        "source": "cloud_control_plane",
        "workspaceId": "workspace-1",
        "goal": { "goalId": "goal-current", "workspaceId": "workspace-1", "status": "ACTIVE" },
        "binding": {
          "bindingId": "binding-current",
          "workspaceId": "workspace-1",
          "sessionId": "session-1",
          "repositoryId": "repo-1",
          "goalId": "goal-current",
          "goalVersionId": "version-current",
          "goalVersion": 2,
          "authorityRevision": 4
        },
        "staleBindingDiagnostics": {
          "session": {
            "id": "session-1",
            "deviceId": "device-1",
            "membershipId": "membership-1",
            "repositoryId": "repo-1",
            "status": "ACTIVE",
            "authorityRevision": 4,
            "currentGoalRepoBindingId": "binding-current",
            "currentGoalRepoBindingOrganizationId": "org-1",
            "currentGoalRepoBindingWorkspaceId": "workspace-1",
            "activeGoalRef": "goal-current"
          },
          "currentBinding": {
            "id": "binding-current",
            "goalId": "goal-current",
            "goalVersionId": "version-current",
            "goalVersion": 2,
            "authorityRevision": 4,
            "boundAt": "2026-12-19T12:00:00Z",
            "inheritedHead": "abc123",
            "inheritedStatusDigest": "digest-current"
          },
          "bindingHistory": [
            {
              "id": "binding-previous-current-goal",
              "goalId": "goal-current",
              "goalVersionId": "version-previous",
              "goalVersion": 1,
              "authorityRevision": 3,
              "boundAt": "2026-12-18T12:00:00Z",
              "inheritedHead": "abc122",
              "inheritedStatusDigest": "digest-previous"
            },
            {
              "id": "binding-other-goal",
              "goalId": "goal-other",
              "goalVersionId": "version-other",
              "goalVersion": 1,
              "authorityRevision": 2,
              "boundAt": "2026-12-17T12:00:00Z",
              "inheritedHead": "abc121",
              "inheritedStatusDigest": "digest-other"
            }
          ],
          "jobs": [
            { "id": "job-current-goal", "goalId": "goal-current", "repositoryBindingId": "binding-current", "executionRunId": "run-current-goal" },
            { "id": "job-other-goal", "goalId": "goal-other", "repositoryBindingId": "binding-other-goal", "executionRunId": "run-other-goal" },
            { "id": "job-missing-goal", "repositoryBindingId": "binding-current", "executionRunId": "run-missing-goal" }
          ],
          "audit": [
            { "id": "audit-current-goal-binding", "resourceType": "GOAL_REPO_BINDING", "resourceId": "binding-current", "action": "BIND" },
            { "id": "audit-session-wide", "resourceType": "CONTROL_SESSION", "resourceId": "session-1", "action": "SESSION_UPDATE" },
            { "id": "audit-other-goal-binding", "resourceType": "GOAL_REPO_BINDING", "resourceId": "binding-other-goal", "action": "BIND" }
          ],
          "writerCustody": [
            { "repositoryBindingId": "binding-current", "resolutionStatus": "FENCED" },
            { "repositoryBindingId": "binding-other-goal", "resolutionStatus": "ACTIVE" }
          ],
          "historicalRunRecovery": {
            "authority": "NOT_PROVEN",
            "executionAuthority": false,
            "runs": [
              { "job": { "id": "job-current-goal", "repositoryBindingId": "binding-current", "executionRunId": "run-current-goal" } },
              { "job": { "id": "job-other-goal", "repositoryBindingId": "binding-other-goal", "executionRunId": "run-other-goal" } },
              { "job": { "id": "job-missing-goal", "repositoryBindingId": "binding-current", "executionRunId": "run-missing-goal" } }
            ]
          }
        }
      }
    }
    """#
}
