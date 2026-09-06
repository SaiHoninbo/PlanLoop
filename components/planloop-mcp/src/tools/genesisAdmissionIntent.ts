import { randomUUID } from "node:crypto";
import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { normalizeRepositoryRemoteIdentity, type GoalContractPayload } from "@planloop/shared-contracts";
import type { PolicyContext } from "../policy.js";
import { PolicyError, requireRepositoryAlias } from "../policy.js";
import {
  genesisInheritedStatusDigest,
  observeReadonlyGit,
  readReadonlyGitValue,
} from "../orchestrator/readonlyGitObservation.js";
import {
  PM_INTERACTIVE_SURFACE_URI,
} from "../apps/pmInteractiveSurface.js";

// Keep the producer's wire constants local to the MCP package. The runtime
// package is loaded dynamically below so a stale pnpm declaration snapshot
// cannot hide the already-built shared Genesis contract from TypeScript.
const GENESIS_ADMISSION_HANDOFF_ORIGIN = "https://mcp.foodiebro.tech" as const;
const GENESIS_ADMISSION_HANDOFF_PATH = "/genesis/handoff" as const;
// Keep this literal aligned with the shared contract. The package's generated
// declaration snapshot may lag the source during a monorepo build; the
// producer still returns the same frozen algorithm label and hashes the exact
// bytes specified by that contract.
const GENESIS_INHERITED_STATUS_DIGEST_ALGORITHM = "SHA-256(git-status-porcelain-v1-z-untracked-all-raw-stdout)" as const;
const inputSchema = z.object({
  repository_alias: z.string().min(1).max(64),
  goal_ref: z.string().min(1).max(256),
  goal_contract_payload: z.unknown(),
  contract_schema_version: z.number().int().min(1),
}).strict();

const outputSchema = z.object({
  tool: z.literal("planloop_genesis_admission_intent_prepare"),
  genesisAdmissionIntent: z.unknown(),
  genesisAdmissionIntentDigest: z.string().length(64),
  repository_claim: z.unknown(),
  source: z.literal("local_readonly"),
  authority: z.literal("NOT_PROVEN"),
  status_digest_algorithm: z.literal(GENESIS_INHERITED_STATUS_DIGEST_ALGORITHM),
  handoff: z.object({
    origin: z.literal(GENESIS_ADMISSION_HANDOFF_ORIGIN),
    path: z.literal(GENESIS_ADMISSION_HANDOFF_PATH),
  }),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
}).strict();

function scalar(result: { semanticOutputUsable: boolean; stdout: Buffer }): string | null {
  if (!result.semanticOutputUsable) return null;
  const value = result.stdout.toString("utf8").trim();
  return value && !value.includes("\0") && !value.includes("�") ? value : null;
}

function failure(error: unknown): { code: string; message: string } {
  if (error instanceof PolicyError) return { code: error.code, message: "Genesis intent preparation was rejected by the readonly policy." };
  return { code: "GENESIS_INTENT_UNAVAILABLE", message: error instanceof Error ? error.message : "Genesis intent preparation is unavailable." };
}

/**
 * Prepare only the non-authoritative PM-to-Desktop intent. This tool never
 * contacts Cloud, never writes a file, and never creates or mutates a Goal.
 */
export function registerGenesisAdmissionIntentTool(server: McpServer, context: PolicyContext): void {
  server.registerTool(
    "planloop_genesis_admission_intent_prepare",
    {
      description: "Prepare a bounded, readonly Genesis admission intent for explicit Desktop confirmation. It never calls Cloud or grants authority.",
      inputSchema,
      outputSchema,
      _meta: {
        ui: { resourceUri: PM_INTERACTIVE_SURFACE_URI },
        "openai/outputTemplate": PM_INTERACTIVE_SURFACE_URI,
      },
    },
    async ({ repository_alias, goal_ref, goal_contract_payload, contract_schema_version }) => {
      try {
        const alias = requireRepositoryAlias(context, repository_alias);
        if (!alias) throw new PolicyError("REPOSITORY_SELECTION_REQUIRED", "An explicit repository alias is required.");
        const root = context.rootByAlias.get(alias);
        if (!root) throw new PolicyError("REPOSITORY_ALIAS_NOT_FOUND", "No configured repository matches the requested alias.");

        const now = new Date();
        const observation = await observeReadonlyGit({ rootPath: root.rootRealPath, comparisonRef: "HEAD" });
        const branch = scalar(observation.branch);
        const inheritedHead = scalar(observation.headBefore);
        const remoteRaw = await readReadonlyGitValue({ rootPath: observation.rootPath, args: ["config", "--get", "remote.origin.url"] });
        let canonicalRemoteIdentity: string | null = null;
        try {
          canonicalRemoteIdentity = normalizeRepositoryRemoteIdentity(remoteRaw ?? "");
        } catch {
          canonicalRemoteIdentity = null;
        }
        if (
          observation.completeness !== "COMPLETE" ||
          observation.headStability !== "STABLE" ||
          observation.cleanliness === "UNKNOWN" ||
          !branch ||
          !inheritedHead ||
          !canonicalRemoteIdentity ||
          !observation.status.semanticOutputUsable
        ) {
          throw new PolicyError("GIT_OBSERVATION_UNAVAILABLE", "A complete stable readonly Git observation is required.");
        }

        const goalContractPayload = goal_contract_payload as GoalContractPayload;
        // parseGenesisAdmissionIntent performs the shared strict contract
        // validation and normalizes timestamps before the carrier is emitted.
        const sharedGenesis = await import("@planloop/shared-contracts") as unknown as {
          parseGenesisAdmissionIntent: (input: unknown, options?: { now?: Date | number }) => any;
          genesisAdmissionIntentDigest: (input: unknown) => string;
        };
        const intent = sharedGenesis.parseGenesisAdmissionIntent({
          version: 1,
          kind: "planloop.genesis-admission-intent",
          messageId: randomUUID(),
          correlationId: randomUUID(),
          idempotencyKey: randomUUID(),
          issuedAt: now.toISOString(),
          expiresAt: new Date(now.getTime() + 15 * 60 * 1000).toISOString(),
          goalRef: goal_ref,
          goalContractPayload,
          contractSchemaVersion: contract_schema_version,
          repositoryClaim: {
            repositoryAlias: alias,
            canonicalRemoteIdentity,
            branch,
            inheritedHead,
            inheritedStatusDigest: genesisInheritedStatusDigest(observation.status.stdout),
          },
        }, { now });

        const output = {
          tool: "planloop_genesis_admission_intent_prepare" as const,
          genesisAdmissionIntent: intent,
          genesisAdmissionIntentDigest: sharedGenesis.genesisAdmissionIntentDigest(intent),
          repository_claim: intent.repositoryClaim,
          source: "local_readonly" as const,
          authority: "NOT_PROVEN" as const,
          status_digest_algorithm: GENESIS_INHERITED_STATUS_DIGEST_ALGORITHM,
          handoff: { origin: GENESIS_ADMISSION_HANDOFF_ORIGIN, path: GENESIS_ADMISSION_HANDOFF_PATH },
        };
        return { content: [{ type: "text" as const, text: JSON.stringify(output) }], structuredContent: output };
      } catch (error) {
        const envelope = failure(error);
        const output = {
          tool: "planloop_genesis_admission_intent_prepare" as const,
          genesisAdmissionIntent: null,
          genesisAdmissionIntentDigest: "0".repeat(64),
          repository_claim: null,
          source: "local_readonly" as const,
          authority: "NOT_PROVEN" as const,
          status_digest_algorithm: GENESIS_INHERITED_STATUS_DIGEST_ALGORITHM,
          handoff: { origin: GENESIS_ADMISSION_HANDOFF_ORIGIN, path: GENESIS_ADMISSION_HANDOFF_PATH },
          error: envelope,
        };
        return { content: [{ type: "text" as const, text: JSON.stringify(output) }], structuredContent: output, isError: true };
      }
    },
  );
}
