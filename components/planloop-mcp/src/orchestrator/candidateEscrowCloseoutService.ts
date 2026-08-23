import {
  bindVerifiedCandidateEscrow,
  type GoalLifecycleCloseoutRequest,
  type GoalLifecycleCloseoutReadback,
  type PersistedCandidateEscrowResolver,
} from "@planloop/shared-contracts";

export interface BindAcceptedCandidateCloseoutInput {
  escrowRootDir: string;
  closeout: GoalLifecycleCloseoutRequest;
}

/** Store-backed lifecycle seam; callers cannot supply a precomputed verification object. */
export class CandidateEscrowCloseoutService {
  public constructor(private readonly escrow: PersistedCandidateEscrowResolver) {}

  public async bind(input: BindAcceptedCandidateCloseoutInput): Promise<GoalLifecycleCloseoutReadback> {
    const escrowDigest = input.closeout.acceptedCandidateEscrowDigest;
    if (escrowDigest === null) throw new Error("CANDIDATE_ESCROW_CLOSEOUT_REQUIRES_ESCROW_DIGEST");
    return bindVerifiedCandidateEscrow(input.closeout, {
      rootDir: input.escrowRootDir,
      escrowDigest,
    }, this.escrow);
  }
}
