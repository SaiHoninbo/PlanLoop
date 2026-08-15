import type {
  Finding,
  LanguageDetection,
  LanguageId,
  ReviewProfile,
  ReviewRequest,
} from "./contracts.js";
import { PROFILE_LANGUAGE_MAPPING } from "./contracts.js";

export interface ProfileSelection {
  profile: ReviewProfile | null;
  detection: LanguageDetection;
  findings: Finding[];
}

export function resolveProfile(
  request: ReviewRequest,
  detection: LanguageDetection,
  profiles: ReviewProfile[],
): ProfileSelection {
  const findings: Finding[] = [];
  const byId = new Map(profiles.map(profile => [profile.profileId, profile]));

  if (request.explicitProfileId && request.explicitLanguage && request.explicitProfileId !== request.explicitLanguage) {
    return {
      profile: null,
      detection,
      findings: [{ code: "EXPLICIT_PROFILE_LANGUAGE_MISMATCH", message: "Explicit profile and language do not match.", path: "/explicitProfileId", severity: "ERROR" }],
    };
  }

  const selectedId = request.explicitProfileId
    ?? request.explicitLanguage
    ?? detection.profileId;
  if (!selectedId) {
    return { profile: null, detection, findings: [...detection.findings] };
  }

  const profile = byId.get(selectedId);
  if (!profile) {
    return {
      profile: null,
      detection,
      findings: [{ code: "PROFILE_NOT_REGISTERED", message: "Requested profile is not present in the registry.", path: "/explicitProfileId", severity: "ERROR" }],
    };
  }

  if (request.explicitProfileId || request.explicitLanguage) {
    const overriddenDetection: LanguageDetection = {
      status: "PASS",
      language: profile.language,
      profileId: profile.profileId,
      candidates: detection.candidates,
      findings: [
        ...detection.findings.filter(item => item.severity === "ERROR"),
        { code: "PROFILE_OVERRIDE_APPLIED", message: "Explicit profile/language override was applied.", path: "/explicitProfileId", severity: "NOTE" },
      ],
    };
    return { profile, detection: overriddenDetection, findings };
  }

  if (detection.status !== "PASS") {
    return { profile: null, detection, findings: [...detection.findings] };
  }
  return { profile, detection, findings };
}

export function languageForProfile(profileId: LanguageId): LanguageId {
  return PROFILE_LANGUAGE_MAPPING[profileId];
}
