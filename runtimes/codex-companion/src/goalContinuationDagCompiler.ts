// Cloud post-write re-evaluation and Companion execution planning share this
// single compiler. The observation-only mode is typed without a request or an
// execution grant and is never passed to ContinuationCoordinator.
export {
  compileGoalToContinuationDag,
  type EvidenceReuseEliminationProof,
  type GoalClaimBinding,
  type GoalContinuationAuthorityConstraints,
  type GoalContinuationDagCompilation,
  type GoalContinuationDagCompileInputV1,
  type GoalContinuationDagCompilerInput,
  type GoalContinuationDagObservationInputV1,
  type GoalDagLaneV1,
  type GoalObligationEvidenceApplicability,
} from "@planloop/shared-contracts";
