import { isAbsolute } from "node:path";
import {
  PlanLoopTrustedOperatorRuntimeCapability,
  type TrustedOperatorRuntimeCapabilityInput,
  type TrustedOperatorRuntimeRecoveryResult,
  type TrustedOperatorRuntimeRequest,
} from "./trustedOperatorRuntime.js";
import { FileTrustedOperatorRuntimeExecutionJournal } from "./trustedOperatorRuntimeJournal.js";
import {
  AuthenticatedCloudMaterialAuthorizationAdapter,
  AUTHENTICATED_CLOUD_MATERIAL_AUTHORIZATION_ADAPTER_KIND,
  type AuthenticatedCloudMaterialAuthorizationChannel,
  type AuthenticatedCloudMaterialAuthorizationExpectedContext,
} from "./authenticatedCloudMaterialAuthorizationAdapter.js";
import {
  AUTHENTICATED_TRUSTED_OPERATOR_CHANNEL_KIND,
  AuthenticatedTrustedOperatorRuntimeProvider,
} from "./authenticatedTrustedOperatorRuntimeProvider.js";
import {
  AuthenticatedCloudTrustedOperatorRuntimeBackend,
  type AuthenticatedCloudTrustedOperatorRuntimeChannel,
} from "./authenticatedCloudTrustedOperatorRuntimeBackend.js";

/**
 * Composition marker for the durable Cloud material-authorization adapter.
 * The marker is intentionally separate from the generic consume contract so a
 * local/in-memory store cannot accidentally become production authority.
 */
export interface AuthenticatedTrustedOperatorRuntimeCompositionInput {
  /** Authenticated Cloud custody channel. Fixture/test channels are rejected. */
  readonly backend: AuthenticatedCloudTrustedOperatorRuntimeBackend | null | undefined;
  /** Existing authoritative Cloud material-authorization consumption adapter. */
  readonly materialAuthorization: AuthenticatedCloudMaterialAuthorizationAdapter | null | undefined;
  /** Absolute, runtime-owned path for the crash-safe execution journal. */
  readonly executionJournalPath: string | null | undefined;
  readonly now?: () => Date;
}

export interface AuthenticatedTrustedOperatorRuntimeComposition {
  /** The only execution ingress exposed to product continuation. */
  readonly execute: (input: TrustedOperatorRuntimeCapabilityInput) => ReturnType<PlanLoopTrustedOperatorRuntimeCapability["execute"]>;
  /** Same-Goal restart/rebind ingress; the provider remains private to the composition. */
  readonly recoverPending: (request: TrustedOperatorRuntimeRequest) => Promise<TrustedOperatorRuntimeRecoveryResult | null>;
}

export class AuthenticatedTrustedOperatorRuntimeCompositionError extends Error {
  constructor(readonly code: "BACKEND_REQUIRED" | "AUTHORIZATION_ADAPTER_REQUIRED" | "JOURNAL_REQUIRED", message: string) {
    super(message);
    this.name = "AuthenticatedTrustedOperatorRuntimeCompositionError";
  }
}

function requireBackend(value: AuthenticatedCloudTrustedOperatorRuntimeBackend | null | undefined): AuthenticatedCloudTrustedOperatorRuntimeBackend {
  if (!(value instanceof AuthenticatedCloudTrustedOperatorRuntimeBackend) || value.kind !== AUTHENTICATED_TRUSTED_OPERATOR_CHANNEL_KIND) {
    throw new AuthenticatedTrustedOperatorRuntimeCompositionError("BACKEND_REQUIRED", "an authenticated Cloud trusted-operator backend is required");
  }
  return value;
}

function requireAuthorizationAdapter(value: AuthenticatedCloudMaterialAuthorizationAdapter | null | undefined): AuthenticatedCloudMaterialAuthorizationAdapter {
  if (!(value instanceof AuthenticatedCloudMaterialAuthorizationAdapter) || value.kind !== AUTHENTICATED_CLOUD_MATERIAL_AUTHORIZATION_ADAPTER_KIND) {
    throw new AuthenticatedTrustedOperatorRuntimeCompositionError("AUTHORIZATION_ADAPTER_REQUIRED", "an authoritative Cloud material-authorization adapter is required");
  }
  return value;
}

function requireJournalPath(value: string | null | undefined): string {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value || value.includes("\u0000") || !isAbsolute(value)) {
    throw new AuthenticatedTrustedOperatorRuntimeCompositionError("JOURNAL_REQUIRED", "an absolute durable trusted-operator execution journal path is required");
  }
  return value;
}

/**
 * The single production-shaped composition root for trusted operator work.
 * It wires the existing provider boundary, product capability, file journal,
 * and authoritative material-authorization adapter without introducing a
 * second broker or an implicit in-memory fallback.
 */
export function createAuthenticatedTrustedOperatorRuntimeComposition(
  input: AuthenticatedTrustedOperatorRuntimeCompositionInput,
): AuthenticatedTrustedOperatorRuntimeComposition {
  const backend = requireBackend(input.backend);
  const materialAuthorization = requireAuthorizationAdapter(input.materialAuthorization);
  const journalPath = requireJournalPath(input.executionJournalPath);
  const provider = new AuthenticatedTrustedOperatorRuntimeProvider(backend);
  const executionJournal = new FileTrustedOperatorRuntimeExecutionJournal(journalPath);
  const capability = new PlanLoopTrustedOperatorRuntimeCapability(provider, materialAuthorization, executionJournal, input.now);
  return Object.freeze({
    execute: (capabilityInput: TrustedOperatorRuntimeCapabilityInput) => capability.execute(capabilityInput),
    recoverPending: (request: TrustedOperatorRuntimeRequest) => capability.recoverPending(request),
  });
}

export interface AuthenticatedCloudTrustedOperatorRuntimeCompositionOwnerInput {
  readonly runtimeChannel: AuthenticatedCloudTrustedOperatorRuntimeChannel | null | undefined;
  readonly materialAuthorizationChannel: AuthenticatedCloudMaterialAuthorizationChannel | null | undefined;
  readonly materialAuthorizationContext: AuthenticatedCloudMaterialAuthorizationExpectedContext;
  readonly executionJournalPath: string | null | undefined;
  readonly now?: () => Date;
}

/**
 * The one owner-facing production construction call site. The owner supplies
 * authenticated channels and an exact Cloud context; ordinary callers only
 * receive execute/recoverPending from the returned composition.
 */
export function createAuthenticatedCloudTrustedOperatorRuntimeComposition(
  input: AuthenticatedCloudTrustedOperatorRuntimeCompositionOwnerInput,
): AuthenticatedTrustedOperatorRuntimeComposition {
  if (!input.runtimeChannel || !input.materialAuthorizationChannel) {
    throw new AuthenticatedTrustedOperatorRuntimeCompositionError("BACKEND_REQUIRED", "authenticated Cloud runtime channels are required");
  }
  const backend = new AuthenticatedCloudTrustedOperatorRuntimeBackend(input.runtimeChannel);
  const materialAuthorization = new AuthenticatedCloudMaterialAuthorizationAdapter(input.materialAuthorizationChannel, input.materialAuthorizationContext);
  return createAuthenticatedTrustedOperatorRuntimeComposition({
    backend,
    materialAuthorization,
    executionJournalPath: input.executionJournalPath,
    now: input.now,
  });
}
