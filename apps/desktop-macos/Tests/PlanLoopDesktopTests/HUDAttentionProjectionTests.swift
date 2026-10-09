import Foundation
import Testing
@testable import PlanLoopDesktop

struct HUDAttentionProjectionTests {
    @Test func noPendingDecisionDoesNotRequestPresentation() {
        #expect(HUDAttentionProjection.project(
            repositorySelectionID: nil,
            genesisIntentDigest: nil,
            materialEventID: nil,
        ).isEmpty)
    }

    @Test func eachExistingHumanDecisionProjectsToHUDAttention() {
        let repositoryID = UUID()
        #expect(HUDAttentionProjection.project(
            repositorySelectionID: repositoryID,
            genesisIntentDigest: nil,
            materialEventID: nil,
        ) == [.repositoryAlias(repositoryID)])
        #expect(HUDAttentionProjection.project(
            repositorySelectionID: nil,
            genesisIntentDigest: "genesis-digest",
            materialEventID: nil,
        ) == [.genesisAdmission("genesis-digest")])
        #expect(HUDAttentionProjection.project(
            repositorySelectionID: nil,
            genesisIntentDigest: nil,
            materialEventID: "material-event",
        ) == [.materialApproval("material-event")])
    }

    @Test func simultaneousDecisionsKeepStablePresentationOrder() {
        let repositoryID = UUID()
        #expect(HUDAttentionProjection.project(
            repositorySelectionID: repositoryID,
            genesisIntentDigest: "genesis-digest",
            materialEventID: "material-event",
        ) == [
            .repositoryAlias(repositoryID),
            .genesisAdmission("genesis-digest"),
            .materialApproval("material-event"),
        ])
    }
}
