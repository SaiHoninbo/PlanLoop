import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  getCompatibility,
  listProfiles,
  listSkills,
  resolveReviewRequest,
  validateRegistry,
  validateReviewRequest,
  validateReviewResolution,
} from "@planloop/review-skills";
import type { ReviewRequest } from "@planloop/review-skills";

const listKind = z.enum(["skill", "profile", "compatibility"]);
const validateKind = z.enum(["request", "resolution", "registry"]);
const toolError = z.object({code: z.string(), message: z.string()});

const listInputSchema = z.object({kind: listKind});
const listOutputSchema = z.object({
  tool: z.literal("review_skills_list"),
  warnings: z.array(toolError),
  errors: z.array(toolError),
  data: z.unknown(),
});

const validateInputSchema = z.object({
  kind: validateKind,
  document: z.unknown(),
});
const validateOutputSchema = z.object({
  tool: z.literal("review_skills_validate"),
  warnings: z.array(toolError),
  errors: z.array(toolError),
  data: z.unknown(),
});

const resolveInputSchema = z.object({request: z.unknown()});
const resolveOutputSchema = z.object({
  tool: z.literal("review_skills_resolve"),
  warnings: z.array(toolError),
  errors: z.array(toolError),
  data: z.unknown(),
});

type ToolName = "review_skills_list" | "review_skills_validate" | "review_skills_resolve";

interface ReviewSkillsOutput {
  [key: string]: unknown;
  tool: ToolName;
  warnings: Array<{code: string; message: string}>;
  errors: Array<{code: string; message: string}>;
  data: unknown;
}

function success(tool: ToolName, data: unknown): ReviewSkillsOutput {
  return {tool, warnings: [], errors: [], data};
}

function failure(tool: ToolName, error: unknown): ReviewSkillsOutput {
  return {
    tool,
    warnings: [],
    errors: [{
      code: "REVIEW_SKILLS_ADAPTER_ERROR",
      message: error instanceof Error ? error.message : String(error),
    }],
    data: null,
  };
}

function response(output: ReviewSkillsOutput, isError = false) {
  return {
    content: [{type: "text" as const, text: JSON.stringify(output, null, 2)}],
    structuredContent: output,
    ...(isError ? {isError: true} : {}),
  };
}

function listData(kind: z.infer<typeof listKind>): unknown {
  if (kind === "skill") return listSkills();
  if (kind === "profile") return listProfiles();
  return getCompatibility();
}

function validateData(kind: z.infer<typeof validateKind>, document: unknown): unknown {
  if (kind === "request") return validateReviewRequest(document);
  if (kind === "resolution") return validateReviewResolution(document);
  return validateRegistry(document);
}

export function registerReviewSkillsTools(server: McpServer): void {
  server.registerTool(
    "review_skills_list",
    {
      description: "List the frozen local Review Skills registry through the package API. Read-only.",
      inputSchema: listInputSchema,
      outputSchema: listOutputSchema,
    },
    async ({kind}) => {
      try {
        return response(success("review_skills_list", listData(kind)));
      } catch (error) {
        return response(failure("review_skills_list", error), true);
      }
    },
  );

  server.registerTool(
    "review_skills_validate",
    {
      description: "Validate a caller-provided Review Skills request, resolution, or registry. Read-only.",
      inputSchema: validateInputSchema,
      outputSchema: validateOutputSchema,
    },
    async ({kind, document}) => {
      try {
        return response(success("review_skills_validate", validateData(kind, document)));
      } catch (error) {
        return response(failure("review_skills_validate", error), true);
      }
    },
  );

  server.registerTool(
    "review_skills_resolve",
    {
      description: "Resolve a caller-provided Review Skills request using the frozen package API. Read-only and routing-only.",
      inputSchema: resolveInputSchema,
      outputSchema: resolveOutputSchema,
    },
    async ({request}) => {
      try {
        return response(success("review_skills_resolve", resolveReviewRequest(request as ReviewRequest)));
      } catch (error) {
        return response(failure("review_skills_resolve", error), true);
      }
    },
  );
}
