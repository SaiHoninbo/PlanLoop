import Testing
@testable import PlanLoopDesktop

@Suite
struct ExternalDurableEscrowAdmissionV1Tests {
    @Test
    func absentCloudAdmissionCannotAuthorizeFinalCustodySigning() {
        #expect(!ExternalDurableEscrowAdmissionV1.hasCloudDurableAdmission(nil))
    }
}
