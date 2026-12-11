import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";
import { isolateFromAds0015 } from "../0015-named-schemas/test-helpers.js";
import {
  ADS_0010_METADATA,
  isValidReasonValue,
  MAX_REASON_LENGTH,
  parseReasonCodes,
} from "./rules.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const REDOCLY_BIN = resolve(REPO_ROOT, "node_modules/.bin/redocly");
const REDOCLY_CONFIG = resolve(REPO_ROOT, "redocly.yaml");
const PLUGIN_DIST = resolve(REPO_ROOT, "dist/src/redocly-plugin.js");
const VALID_FIXTURE = resolve(REPO_ROOT, "test/fixtures/valid-openapi.yaml");

const LISTED_CODES = ["ENTITLEMENT_REQUIRED", "PROMOTION_CODE_REJECTED"];

interface RedoclyJsonProblem {
  ruleId: string;
  severity: "error" | "warn";
  message: string;
  location?: Array<{ pointer?: string }>;
}

interface RedoclyJsonReport {
  totals: { errors: number; warnings: number; ignored: number };
  problems: RedoclyJsonProblem[];
}

interface Finding {
  readonly rule: string;
  readonly pointer: string | undefined;
  readonly message: string;
}

let tempDir: string;
let specCounter = 0;
let configCounter = 0;
let codesConfig: string;

function runRedoclyLint(specPath: string, configPath: string): RedoclyJsonReport {
  const result = spawnSync(
    REDOCLY_BIN,
    ["lint", specPath, "--config", configPath, "--format=json"],
    { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (!result.stdout?.trim()) {
    throw new Error(`Redocly failed without JSON output (exit ${result.status}): ${result.stderr}`);
  }
  return JSON.parse(result.stdout) as RedoclyJsonReport;
}

async function writeRedoclyConfig(rules: Record<string, unknown>): Promise<string> {
  configCounter += 1;
  const configPath = join(tempDir, `redocly-${configCounter}.yaml`);
  await writeFile(
    configPath,
    stringifyYaml({
      plugins: [PLUGIN_DIST],
      extends: ["recommended", "photon-ads/recommended"],
      rules: { "security-defined": "off", "no-server-example.com": "off", ...rules },
    }),
    "utf8",
  );
  return configPath;
}

function toFindings(report: RedoclyJsonReport): Finding[] {
  return report.problems
    .filter((problem) => problem.ruleId.startsWith("photon-ads/ads-0010-"))
    .map((problem) => ({
      rule: problem.ruleId.replace("photon-ads/", ""),
      pointer: problem.location?.[0]?.pointer,
      message: problem.message,
    }))
    .sort((a, b) =>
      `${a.rule}${a.pointer}${a.message}`.localeCompare(`${b.rule}${b.pointer}${b.message}`),
    );
}

async function lintAds0010(
  paths: Record<string, unknown>,
  components?: Record<string, unknown>,
  configPath: string = codesConfig,
): Promise<Finding[]> {
  specCounter += 1;
  const specPath = join(tempDir, `spec-${specCounter}.yaml`);
  const doc = {
    openapi: "3.1.0",
    info: {
      title: "Test API",
      version: "1.0.0",
      description: "Test specification for ADS-0010.",
      license: { name: "Apache-2.0", url: "https://www.apache.org/licenses/LICENSE-2.0" },
    },
    servers: [{ url: "https://api.example.com" }],
    paths,
    ...(components ? { components } : {}),
  };
  await writeFile(specPath, stringifyYaml(doc), "utf8");
  return toFindings(runRedoclyLint(specPath, configPath));
}

const schemaRef = (name: string) => ({ $ref: `#/components/schemas/${name}` });

function problemResponse(schema: unknown, mediaType = "application/problem+json") {
  return { description: "Problem.", content: { [mediaType]: { schema } } };
}

function op(operationId: string, responses: Record<string, unknown>): Record<string, unknown> {
  return {
    operationId,
    summary: operationId,
    responses: { "204": { description: "No content." }, ...responses },
  };
}

function problem(
  code: unknown,
  extra: Record<string, unknown> = {},
  required: readonly string[] = ["type", "title", "status", "code"],
): Record<string, unknown> {
  return {
    type: "object",
    required,
    properties: {
      type: { type: "string" },
      title: { type: "string" },
      status: { type: "integer" },
      code,
      detail: { type: "string" },
      ...extra,
    },
  };
}

const BASE_PROBLEM = problem({ type: "string" });

const ENTITLEMENT_REASON = {
  type: "string",
  description:
    "card_required: add a payment card. business_plan_required: upgrade to the Business plan. billing_restricted: pay the overdue invoice.",
  enum: ["card_required", "business_plan_required", "billing_restricted"],
};

const PROMOTION_REASON = {
  type: "string",
  minLength: 1,
  description:
    "Known values: promotion_code_expired. Treat any other value as a refusal with no more specific reason.",
};

const VALID_COMPONENTS = {
  schemas: {
    Problem: BASE_PROBLEM,
    EntitlementRequiredProblem: problem(
      { type: "string", const: "ENTITLEMENT_REQUIRED" },
      { reason: ENTITLEMENT_REASON },
      ["type", "title", "status", "code", "reason"],
    ),
    PromotionCodeRejectedProblem: {
      allOf: [
        schemaRef("Problem"),
        {
          type: "object",
          required: ["reason"],
          properties: {
            code: { const: "PROMOTION_CODE_REJECTED" },
            reason: PROMOTION_REASON,
          },
        },
      ],
    },
    NotFoundProblem: {
      allOf: [
        schemaRef("Problem"),
        { type: "object", properties: { code: { const: "NOT_FOUND" } } },
      ],
    },
  },
};

const VALID_PATHS = {
  "/v1/projects/{projectId}/numbers": {
    post: op("buyNumber", {
      "402": problemResponse(schemaRef("EntitlementRequiredProblem")),
      "404": problemResponse(schemaRef("NotFoundProblem")),
      "409": problemResponse(schemaRef("PromotionCodeRejectedProblem")),
    }),
  },
};

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "photon-ads-0010-"));
  codesConfig = await writeRedoclyConfig(
    isolateFromAds0015({
      "photon-ads/ads-0010-problem-reason": { severity: "warn", codes: LISTED_CODES },
    }),
  );
});

afterAll(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

describe("ADS-0010 unit helpers", () => {
  it("exposes metadata for both ADS-0010 rules at error severity", () => {
    expect(ADS_0010_METADATA.ads).toBe("0010");
    expect(ADS_0010_METADATA.slug).toBe("ads-0010");
    expect(ADS_0010_METADATA.folder).toBe("0010-error-reasons");
    expect(ADS_0010_METADATA.rules.map((rule) => rule.id)).toEqual([
      "photon-ads/ads-0010-problem-reason",
      "photon-ads/ads-0010-reason-shape",
    ]);
    expect(ADS_0010_METADATA.rules.every((rule) => rule.severity === "error")).toBe(true);
  });

  it("accepts lowercase snake_case reason values up to 63 characters", () => {
    for (const value of ["card_required", "a", "plan2_required", "x".repeat(MAX_REASON_LENGTH)]) {
      expect(isValidReasonValue(value)).toBe(true);
    }
    for (const value of [
      "",
      "CARD_REQUIRED",
      "card-required",
      "Card_required",
      "2fa_required",
      "_card_required",
      "card required",
      "x".repeat(MAX_REASON_LENGTH + 1),
    ]) {
      expect(isValidReasonValue(value)).toBe(false);
    }
  });

  it("reads the codes option as a set of non-empty strings", () => {
    expect([...parseReasonCodes({})]).toEqual([]);
    expect([...parseReasonCodes({ codes: "ENTITLEMENT_REQUIRED" })]).toEqual([]);
    expect([
      ...parseReasonCodes({
        codes: [" ENTITLEMENT_REQUIRED ", "", 42, null, "ENTITLEMENT_REQUIRED"],
      }),
    ]).toEqual(["ENTITLEMENT_REQUIRED"]);
  });
});

describe("ADS-0010 end-to-end Redocly CLI enforcement", () => {
  it("keeps the reference fixture free of ADS-0010 findings", () => {
    const report = runRedoclyLint(VALID_FIXTURE, REDOCLY_CONFIG);
    expect(report.totals.errors).toBe(0);
    expect(report.totals.warnings).toBe(0);
    expect(toFindings(report)).toEqual([]);
  });

  it("accepts an enum reason, a free-string reason, and a code without a reason", async () => {
    expect(await lintAds0010(VALID_PATHS, VALID_COMPONENTS)).toEqual([]);
    expect(await lintAds0010(VALID_PATHS, VALID_COMPONENTS, REDOCLY_CONFIG)).toEqual([]);
  });

  it("accepts a non-empty const reason without minLength", async () => {
    const components = {
      schemas: {
        PlanChangeRejectedProblem: problem(
          { type: "string", const: "PLAN_CHANGE_REJECTED" },
          { reason: { type: "string", description: "plan_locked: wait.", const: "plan_locked" } },
          ["type", "title", "status", "code", "reason"],
        ),
      },
    };
    const paths = {
      "/v1/projects/{projectId}/plan": {
        post: op("changePlan", { "409": problemResponse(schemaRef("PlanChangeRejectedProblem")) }),
      },
    };
    expect(await lintAds0010(paths, components)).toEqual([]);
  });

  it("accepts a parent minLength over anyOf branches without length constraints", async () => {
    const components = {
      schemas: {
        PlanChangeRejectedProblem: problem(
          { type: "string", const: "PLAN_CHANGE_REJECTED" },
          {
            reason: {
              type: "string",
              minLength: 1,
              description: "Known values: plan_locked.",
              anyOf: [{ type: "string" }, { type: "string", pattern: "^[a-z_]+$" }],
            },
          },
          ["type", "title", "status", "code", "reason"],
        ),
      },
    };
    const paths = {
      "/v1/projects/{projectId}/plan": {
        post: op("changePlan", { "409": problemResponse(schemaRef("PlanChangeRejectedProblem")) }),
      },
    };
    expect(await lintAds0010(paths, components)).toEqual([]);
  });

  it("reports a problem union past the variant cap as not fully checked", async () => {
    const branches = Array.from({ length: 260 }, (_, index) =>
      problem({ type: "string", const: `CODE_${index}` }),
    );
    const paths = {
      "/v1/projects/{projectId}/plan": {
        post: op("changePlan", { "409": problemResponse({ oneOf: branches }) }),
      },
    };
    const findings = await lintAds0010(paths);
    const capped = findings.filter(({ message }) => message.includes("variant union analysis cap"));
    expect(capped.map(({ rule }) => rule)).toEqual([
      "ads-0010-problem-reason",
      "ads-0010-reason-shape",
    ]);
  });

  it("skips synthetic /v1/internal/ callback stubs and checks the same operation when documented", async () => {
    const components = {
      schemas: {
        CallbackProblem: problem(
          { type: "string", const: "ENTITLEMENT_REQUIRED" },
          { reason: { type: "integer" } },
        ),
      },
    };
    const callback = op("receiveVendorEvent", {
      "400": problemResponse(schemaRef("CallbackProblem")),
    });
    const stub = await lintAds0010(
      {
        "/v1/internal/vendor/events": { post: { ...callback, "x-photon-documented": false } },
      },
      components,
    );
    expect(stub).toEqual([]);

    const documented = await lintAds0010(
      { "/v1/internal/vendor/events": { post: callback } },
      components,
    );
    expect(documented.map(({ rule, pointer }) => `${rule} ${pointer}`)).toEqual([
      "ads-0010-problem-reason #/components/schemas/CallbackProblem/properties/reason",
      "ads-0010-reason-shape #/components/schemas/CallbackProblem/properties/reason",
      "ads-0010-reason-shape #/components/schemas/CallbackProblem/properties/reason",
    ]);
  });

  it("reports nothing for problem-reason with the default empty codes option", async () => {
    const components = {
      schemas: {
        EntitlementRequiredProblem: problem({ type: "string", const: "ENTITLEMENT_REQUIRED" }),
      },
    };
    const paths = {
      "/v1/projects/{projectId}/numbers": {
        post: op("buyNumber", {
          "402": problemResponse(schemaRef("EntitlementRequiredProblem")),
        }),
      },
    };
    expect(await lintAds0010(paths, components, REDOCLY_CONFIG)).toEqual([]);
    const emptyCodes = await writeRedoclyConfig({
      "photon-ads/ads-0010-problem-reason": { severity: "warn", codes: [] },
    });
    expect(await lintAds0010(paths, components, emptyCodes)).toEqual([]);
    expect(await lintAds0010(paths, components)).toEqual([
      {
        rule: "ads-0010-problem-reason",
        pointer: "#/components/schemas/EntitlementRequiredProblem/properties/code",
        message:
          'Problem schema "EntitlementRequiredProblem" has code "ENTITLEMENT_REQUIRED", which the "codes" option lists as covering several fixes, but declares no top-level "reason". Add a required string "reason" that names the cause (ADS-0010).',
      },
    ]);
  });

  it("requires reason only for listed codes, through $ref, allOf, oneOf, anyOf, and single-value enums", async () => {
    const components = {
      schemas: {
        Problem: BASE_PROBLEM,
        EntitlementRequiredProblem: {
          allOf: [
            schemaRef("Problem"),
            { type: "object", properties: { code: { const: "ENTITLEMENT_REQUIRED" } } },
          ],
        },
        PromotionCodeRejectedProblem: problem(schemaRef("PromotionCodeRejectedCode")),
        PromotionCodeRejectedCode: { type: "string", enum: ["PROMOTION_CODE_REJECTED"] },
        NotFoundProblem: {
          allOf: [
            schemaRef("Problem"),
            { type: "object", properties: { code: { const: "NOT_FOUND" } } },
          ],
        },
        BillingProblem: problem({
          type: "string",
          enum: ["ENTITLEMENT_REQUIRED", "PROMOTION_CODE_REJECTED"],
        }),
      },
    };
    const paths = {
      "/v1/projects/{projectId}/numbers": {
        post: op("buyNumber", {
          "402": problemResponse(schemaRef("EntitlementRequiredProblem")),
          "404": problemResponse(schemaRef("NotFoundProblem")),
          "409": problemResponse({
            oneOf: [schemaRef("NotFoundProblem"), schemaRef("PromotionCodeRejectedProblem")],
          }),
          default: problemResponse({
            anyOf: [schemaRef("BillingProblem"), schemaRef("NotFoundProblem")],
          }),
        }),
      },
    };
    const findings = await lintAds0010(paths, components);
    expect(findings.map(({ rule, pointer }) => ({ rule, pointer }))).toEqual([
      {
        rule: "ads-0010-problem-reason",
        pointer: "#/components/schemas/EntitlementRequiredProblem/allOf/1/properties/code",
      },
      {
        rule: "ads-0010-problem-reason",
        pointer: "#/components/schemas/PromotionCodeRejectedProblem/properties/code",
      },
    ]);
  });

  it("checks 4XX, 5XX, and default responses with any JSON media type, and skips success and non-JSON responses", async () => {
    const listed = problem({ type: "string", const: "ENTITLEMENT_REQUIRED" });
    const paths = {
      "/v1/projects/{projectId}/a": {
        post: op("a", { "4XX": problemResponse(listed, "application/json") }),
      },
      "/v1/projects/{projectId}/b": {
        post: op("b", {
          "503": problemResponse(listed, "application/vnd.photon+json; charset=utf-8"),
        }),
      },
      "/v1/projects/{projectId}/c": {
        get: {
          operationId: "c",
          summary: "c",
          responses: {
            "200": problemResponse(listed, "application/json"),
            "302": problemResponse(listed, "application/json"),
            "403": problemResponse(listed, "text/plain"),
          },
        },
      },
    };
    const findings = await lintAds0010(paths);
    expect(findings).toEqual([
      {
        rule: "ads-0010-problem-reason",
        pointer:
          "#/paths/~1v1~1projects~1{projectId}~1a/post/responses/4XX/content/application~1json/schema/properties/code",
        message:
          'The POST "/v1/projects/{projectId}/a" 4XX response problem has code "ENTITLEMENT_REQUIRED", which the "codes" option lists as covering several fixes, but declares no top-level "reason". Add a required string "reason" that names the cause (ADS-0010).',
      },
      {
        rule: "ads-0010-problem-reason",
        pointer:
          "#/paths/~1v1~1projects~1{projectId}~1b/post/responses/503/content/application~1vnd.photon+json; charset=utf-8/schema/properties/code",
        message:
          'The POST "/v1/projects/{projectId}/b" 503 response problem has code "ENTITLEMENT_REQUIRED", which the "codes" option lists as covering several fixes, but declares no top-level "reason". Add a required string "reason" that names the cause (ADS-0010).',
      },
    ]);
  });

  it("reports an optional reason under both rules and a shared problem once", async () => {
    const components = {
      schemas: {
        Problem: BASE_PROBLEM,
        EntitlementRequiredProblem: {
          allOf: [
            schemaRef("Problem"),
            {
              type: "object",
              properties: {
                code: { const: "ENTITLEMENT_REQUIRED" },
                reason: ENTITLEMENT_REASON,
              },
            },
          ],
        },
      },
      responses: {
        EntitlementRequired: problemResponse(schemaRef("EntitlementRequiredProblem")),
      },
    };
    const paths = {
      "/v1/projects/{projectId}/numbers": {
        post: op("buyNumber", { "402": { $ref: "#/components/responses/EntitlementRequired" } }),
      },
      "/v1/projects/{projectId}/lines": {
        post: op("buyLine", { "402": problemResponse(schemaRef("EntitlementRequiredProblem")) }),
      },
    };
    const pointer = "#/components/schemas/EntitlementRequiredProblem/allOf/1/properties/reason";
    expect(await lintAds0010(paths, components)).toEqual([
      {
        rule: "ads-0010-problem-reason",
        pointer,
        message:
          'Problem schema "EntitlementRequiredProblem" has code "ENTITLEMENT_REQUIRED", which the "codes" option lists as covering several fixes, but does not list "reason" in "required". Add "reason" to "required" (ADS-0010).',
      },
      {
        rule: "ads-0010-reason-shape",
        pointer,
        message:
          'Problem schema "EntitlementRequiredProblem" declares "reason" without listing it in "required". Add "reason" to "required" (ADS-0010).',
      },
    ]);
  });

  it("rejects nullable and non-string reasons, bad enum and const values, and free strings without minLength", async () => {
    const withReason = (reason: unknown) =>
      problem({ type: "string", const: "PLAN_CHANGE_REJECTED" }, { reason }, [
        "type",
        "title",
        "status",
        "code",
        "reason",
      ]);
    const components = {
      schemas: {
        NullableReasonProblem: withReason({
          type: ["string", "null"],
          enum: ["card_required", null],
        }),
        NullableUnionReasonProblem: withReason({
          oneOf: [schemaRef("PlanChangeReason"), { type: "null" }],
        }),
        IntegerReasonProblem: withReason({ type: "integer" }),
        BadEnumReasonProblem: withReason({
          type: "string",
          enum: [
            "CARD_REQUIRED",
            "business-plan-required",
            "1st_payment",
            "ok_value",
            "x".repeat(64),
          ],
        }),
        BadConstReasonProblem: withReason({ type: "string", const: "PlanLocked" }),
        FreeReasonProblem: withReason({ type: "string" }),
        ZeroMinLengthReasonProblem: withReason({ type: "string", minLength: 0 }),
        RefReasonProblem: withReason(schemaRef("PlanChangeReason")),
        PlanChangeReason: {
          type: "string",
          description: "plan_locked: wait until the current change ends.",
          enum: ["plan_locked"],
        },
      },
    };
    const names = Object.keys(components.schemas).filter((name) => name.endsWith("Problem"));
    const paths = {
      "/v1/projects/{projectId}/plan": {
        post: op("changePlan", {
          "409": problemResponse({ oneOf: names.map((name) => schemaRef(name)) }),
        }),
      },
    };
    const findings = await lintAds0010(paths, components);
    const pointerOf = (name: string) => `#/components/schemas/${name}/properties/reason`;
    expect(findings).toEqual([
      {
        rule: "ads-0010-reason-shape",
        pointer: pointerOf("BadConstReasonProblem"),
        message:
          'Problem schema "BadConstReasonProblem" declares "reason" with invalid values "PlanLocked". Each value must match ^[a-z][a-z0-9_]*$ and have at most 63 characters (ADS-0010).',
      },
      {
        rule: "ads-0010-reason-shape",
        pointer: pointerOf("BadEnumReasonProblem"),
        message: `Problem schema "BadEnumReasonProblem" declares "reason" with invalid values "CARD_REQUIRED", "business-plan-required", "1st_payment", "${"x".repeat(64)}". Each value must match ^[a-z][a-z0-9_]*$ and have at most 63 characters (ADS-0010).`,
      },
      {
        rule: "ads-0010-reason-shape",
        pointer: pointerOf("FreeReasonProblem"),
        message:
          'Problem schema "FreeReasonProblem" declares "reason" as a string without an "enum" and without "minLength: 1". Set "minLength: 1" (ADS-0010).',
      },
      {
        rule: "ads-0010-reason-shape",
        pointer: pointerOf("IntegerReasonProblem"),
        message:
          'Problem schema "IntegerReasonProblem" declares "reason" as "integer". "reason" must be a non-nullable string (type: string) (ADS-0010).',
      },
      {
        rule: "ads-0010-reason-shape",
        pointer: pointerOf("NullableReasonProblem"),
        message:
          'Problem schema "NullableReasonProblem" declares "reason" as "string|null". "reason" must be a non-nullable string (type: string) (ADS-0010).',
      },
      {
        rule: "ads-0010-reason-shape",
        pointer: pointerOf("NullableUnionReasonProblem"),
        message:
          'Problem schema "NullableUnionReasonProblem" declares "reason" as "string|null". "reason" must be a non-nullable string (type: string) (ADS-0010).',
      },
      {
        rule: "ads-0010-reason-shape",
        pointer: pointerOf("ZeroMinLengthReasonProblem"),
        message:
          'Problem schema "ZeroMinLengthReasonProblem" declares "reason" as a string without an "enum" and without "minLength: 1". Set "minLength: 1" (ADS-0010).',
      },
    ]);
  });

  it("checks enum and const values beside an open string branch", async () => {
    const withReason = (reason: unknown) =>
      problem({ type: "string", const: "PROMOTION_CODE_REJECTED" }, { reason }, [
        "type",
        "title",
        "status",
        "code",
        "reason",
      ]);
    const components = {
      schemas: {
        OpenBadReasonProblem: withReason({
          anyOf: [
            { type: "string", enum: ["CARD_REQUIRED", "promotion_code_expired"] },
            { type: "string", minLength: 1 },
          ],
        }),
        OpenBadConstReasonProblem: withReason({
          oneOf: [{ const: "Code-Expired" }, schemaRef("OpenReason")],
        }),
        OpenGoodReasonProblem: withReason({
          anyOf: [
            { type: "string", enum: ["promotion_code_expired"] },
            { type: "string", minLength: 1 },
          ],
        }),
        OpenReason: { type: "string", minLength: 1 },
        OneOfEmptyReasonProblem: withReason({
          type: "string",
          oneOf: [{ type: "string", maxLength: 0 }, { type: "string" }],
        }),
        AnyOfEmptyReasonProblem: withReason({
          type: "string",
          anyOf: [{ type: "string", maxLength: 0 }, { type: "string" }],
        }),
      },
    };
    const names = Object.keys(components.schemas).filter((name) => name.endsWith("Problem"));
    const paths = {
      "/v1/organizations/{organizationId}/promotion-codes": {
        post: op("applyPromotionCode", {
          "409": problemResponse({ oneOf: names.map((name) => schemaRef(name)) }),
        }),
      },
    };
    const findings = await lintAds0010(paths, components);
    const pointerOf = (name: string) => `#/components/schemas/${name}/properties/reason`;
    expect(findings).toEqual([
      {
        rule: "ads-0010-reason-shape",
        pointer: pointerOf("AnyOfEmptyReasonProblem"),
        message:
          'Problem schema "AnyOfEmptyReasonProblem" declares "reason" as a string without an "enum" and without "minLength: 1". Set "minLength: 1" (ADS-0010).',
      },
      {
        rule: "ads-0010-reason-shape",
        pointer: pointerOf("OneOfEmptyReasonProblem"),
        message:
          'Problem schema "OneOfEmptyReasonProblem" declares "reason" as a string without an "enum" and without "minLength: 1". Set "minLength: 1" (ADS-0010).',
      },
      {
        rule: "ads-0010-reason-shape",
        pointer: pointerOf("OpenBadConstReasonProblem"),
        message:
          'Problem schema "OpenBadConstReasonProblem" declares "reason" with invalid values "Code-Expired". Each value must match ^[a-z][a-z0-9_]*$ and have at most 63 characters (ADS-0010).',
      },
      {
        rule: "ads-0010-reason-shape",
        pointer: pointerOf("OpenBadReasonProblem"),
        message:
          'Problem schema "OpenBadReasonProblem" declares "reason" with invalid values "CARD_REQUIRED". Each value must match ^[a-z][a-z0-9_]*$ and have at most 63 characters (ADS-0010).',
      },
    ]);
  });

  it("keeps a problem shared with an ignored schema, and pins a code only from string-only values", async () => {
    const components = {
      schemas: {
        BaseEntitlementProblem: problem(
          { type: "string", const: "ENTITLEMENT_REQUIRED" },
          { reason: { type: "string" } },
        ),
        LegacyProblem: { allOf: [schemaRef("BaseEntitlementProblem")] },
        CurrentProblem: { allOf: [schemaRef("BaseEntitlementProblem")] },
        MixedCodeProblem: problem({
          type: ["string", "integer"],
          enum: ["PROMOTION_CODE_REJECTED", 42],
        }),
      },
    };
    const paths = {
      "/v1/projects/{projectId}/numbers": {
        post: op("buyNumber", {
          "402": problemResponse({
            oneOf: [schemaRef("LegacyProblem"), schemaRef("CurrentProblem")],
          }),
          "409": problemResponse(schemaRef("MixedCodeProblem")),
        }),
      },
    };
    const config = await writeRedoclyConfig({
      "photon-ads/ads-0010-problem-reason": {
        severity: "warn",
        codes: LISTED_CODES,
        ignore: [{ schema: "LegacyProblem", reason: "Existing problem pending migration" }],
      },
      "photon-ads/ads-0010-reason-shape": {
        severity: "warn",
        ignore: [{ schema: "LegacyProblem", reason: "Existing problem pending migration" }],
      },
    });
    const findings = await lintAds0010(paths, components, config);
    expect(findings.map(({ rule, pointer }) => `${rule} ${pointer}`)).toEqual([
      "ads-0010-problem-reason #/components/schemas/BaseEntitlementProblem/properties/reason",
      "ads-0010-reason-shape #/components/schemas/BaseEntitlementProblem/properties/reason",
      "ads-0010-reason-shape #/components/schemas/BaseEntitlementProblem/properties/reason",
    ]);
  });

  it("requires a code beside reason, including in inline problems", async () => {
    const paths = {
      "/v1/projects/{projectId}/plan": {
        post: op("changePlan", {
          "409": problemResponse({
            type: "object",
            required: ["type", "title", "status", "reason"],
            properties: {
              type: { type: "string" },
              title: { type: "string" },
              status: { type: "integer" },
              reason: { type: "string", enum: ["plan_locked"] },
            },
          }),
        }),
      },
    };
    expect(await lintAds0010(paths)).toEqual([
      {
        rule: "ads-0010-reason-shape",
        pointer:
          "#/paths/~1v1~1projects~1{projectId}~1plan/post/responses/409/content/application~1problem+json/schema/properties/reason",
        message:
          'The POST "/v1/projects/{projectId}/plan" 409 response problem declares "reason" but no "code". "reason" refines "code" and never replaces it, so declare "code" (ADS-0010).',
      },
    ]);
  });

  it("supports rule-level ignore entries by schema, path, and method", async () => {
    const components = {
      schemas: {
        LegacyEntitlementProblem: problem(
          { type: "string", const: "ENTITLEMENT_REQUIRED" },
          {
            reason: { type: "string" },
          },
        ),
        EntitlementRequiredProblem: problem({ type: "string", const: "PROMOTION_CODE_REJECTED" }),
      },
    };
    const paths = {
      "/v1/projects/{projectId}/legacy": {
        post: op("legacy", { "402": problemResponse(schemaRef("LegacyEntitlementProblem")) }),
      },
      "/v1/projects/{projectId}/numbers": {
        post: op("buyNumber", {
          "402": problemResponse(schemaRef("EntitlementRequiredProblem")),
        }),
        delete: op("releaseNumber", {
          "402": problemResponse(schemaRef("EntitlementRequiredProblem")),
        }),
      },
    };
    const before = await lintAds0010(paths, components);
    expect(before.map(({ rule, pointer }) => `${rule} ${pointer}`)).toEqual([
      "ads-0010-problem-reason #/components/schemas/EntitlementRequiredProblem/properties/code",
      "ads-0010-problem-reason #/components/schemas/LegacyEntitlementProblem/properties/reason",
      "ads-0010-reason-shape #/components/schemas/LegacyEntitlementProblem/properties/reason",
      "ads-0010-reason-shape #/components/schemas/LegacyEntitlementProblem/properties/reason",
    ]);

    const ignoring = await writeRedoclyConfig({
      "photon-ads/ads-0010-problem-reason": {
        severity: "warn",
        codes: LISTED_CODES,
        ignore: [
          { schema: "LegacyEntitlementProblem", reason: "Existing problem pending migration" },
          { path: "/v1/projects/{projectId}/numbers/", method: "POST", reason: "Legacy route" },
        ],
      },
      "photon-ads/ads-0010-reason-shape": {
        severity: "warn",
        ignore: [{ path: "/v1/projects/{projectId}/legacy", reason: "Legacy route" }],
      },
    });
    const after = await lintAds0010(paths, components, ignoring);
    expect(after).toEqual([
      {
        rule: "ads-0010-problem-reason",
        pointer: "#/components/schemas/EntitlementRequiredProblem/properties/code",
        message:
          'Problem schema "EntitlementRequiredProblem" has code "PROMOTION_CODE_REJECTED", which the "codes" option lists as covering several fixes, but declares no top-level "reason". Add a required string "reason" that names the cause (ADS-0010).',
      },
    ]);

    const ignoringBothMethods = await writeRedoclyConfig({
      "photon-ads/ads-0010-problem-reason": {
        severity: "warn",
        codes: LISTED_CODES,
        ignore: [
          { schema: "LegacyEntitlementProblem" },
          { path: "/v1/projects/{projectId}/numbers" },
        ],
      },
      "photon-ads/ads-0010-reason-shape": {
        severity: "warn",
        ignore: [{ schema: "LegacyEntitlementProblem", method: "post" }],
      },
    });
    expect(await lintAds0010(paths, components, ignoringBothMethods)).toEqual([]);
  });
});
