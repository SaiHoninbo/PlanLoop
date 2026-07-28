import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import compatibilitySchema from "../schemas/compatibility.schema.json" with { type: "json" };
import profileSchema from "../schemas/review-profile.schema.json" with { type: "json" };
import registrySchema from "../schemas/review-registry.schema.json" with { type: "json" };
import requestSchema from "../schemas/review-request.schema.json" with { type: "json" };
import resolutionSchema from "../schemas/review-resolution.schema.json" with { type: "json" };
import skillSchema from "../schemas/skill.schema.json" with { type: "json" };

const fixtureRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures");
const ajv = new Ajv2020({strict: true, allErrors: true, removeAdditional: false, useDefaults: false, coerceTypes: false});
for (const schema of [skillSchema, profileSchema, compatibilitySchema, requestSchema, resolutionSchema, registrySchema]) ajv.addSchema(schema);

const cases = [
  ["skill", skillSchema.$id, "valid-skill.json", true],
  ["skill", skillSchema.$id, "invalid-skill.json", false],
  ["profile", profileSchema.$id, "valid-profile.json", true],
  ["profile", profileSchema.$id, "invalid-profile.json", false],
  ["compatibility", compatibilitySchema.$id, "valid-compatibility.json", true],
  ["compatibility", compatibilitySchema.$id, "invalid-compatibility.json", false],
  ["request", requestSchema.$id, "valid-request.json", true],
  ["request", requestSchema.$id, "invalid-schema-request.json", false],
  ["request", requestSchema.$id, "invalid-request.json", true],
  ["resolution", resolutionSchema.$id, "valid-resolution.json", true],
  ["resolution", resolutionSchema.$id, "invalid-resolution.json", false],
  ["registry", registrySchema.$id, "valid-registry.json", true],
  ["registry", registrySchema.$id, "invalid-registry.json", false],
] as const;

test("valid and invalid fixtures cover every package schema", async () => {
  for (const [kind, schemaId, filename, expected] of cases) {
    const input = JSON.parse(await fs.readFile(path.join(fixtureRoot, filename), "utf8"));
    const validator = ajv.getSchema(schemaId);
    assert.ok(validator, `missing validator for ${kind}`);
    assert.equal(validator(input), expected, `${kind}: ${filename}`);
  }
});
