import {
  introspectVideoCapability,
  issueVideoCapability,
  type ControlPlaneStore,
  type IssueVideoCapabilityInput,
  type IssuedVideoCapability,
} from "../controlPlaneService.js";
import { parseVideoAuthoritySnapshot, type VideoAuthoritySnapshot } from "@planloop/shared-contracts";

/**
 * Auth-only video capability facade. It deliberately has no provider, browser,
 * credential, or production wiring; those belong to a later operation gate.
 */
export class VideoCapabilityService {
  constructor(private readonly store: ControlPlaneStore) {}

  issue(input: IssueVideoCapabilityInput, now = Date.now()): Promise<IssuedVideoCapability> {
    return issueVideoCapability(input, this.store, now);
  }

  introspect(token: string, now = Date.now()): Promise<VideoAuthoritySnapshot> {
    return introspectVideoCapability(token, this.store, now).then(parseVideoAuthoritySnapshot);
  }
}
