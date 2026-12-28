import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";
import {
  ADS_0007_METADATA,
  isValidCanonicalResourceType,
  isValidDerivedResourceRole,
  RESPONSE_KINDS,
  validateResponseExtension,
} from "./rules.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const REDOCLY_BIN = resolve(REPO_ROOT, "node_modules/.bin/redocly");
const REDOCLY_CONFIG = resolve(REPO_ROOT, "redocly.yaml");
const PLUGIN_DIST = resolve(REPO_ROOT, "dist/src/redocly-plugin.js");
const VALID_FIXTURE = resolve(REPO_ROOT, "test/fixtures/valid-openapi.yaml");

interface RedoclyJsonProblem {
  ruleId: string;
  severity: "error" | "warn";
  message: string;
  location?: Array<{
    pointer?: string;
    reportOnKey?: boolean;
  }>;
}

interface RedoclyJsonReport {
  totals: {
    errors: number;
    warnings: number;
    ignored: number;
  };
  problems: RedoclyJsonProblem[];
}

let tempDir: string;
let specCounter = 0;
let configCounter = 0;

function runRedoclyLint(
  specPath: string,
  configPath: string = REDOCLY_CONFIG,
  cwd: string = REPO_ROOT,
): {
  exitCode: number;
  stderr: string;
  report: RedoclyJsonReport;
} {
  const result = spawnSync(
    REDOCLY_BIN,
    ["lint", specPath, "--config", configPath, "--format=json"],
    {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (result.error) {
    throw result.error;
  }
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  const exitCode = result.status ?? 1;
  if (!stdout.trim()) {
    throw new Error(`Redocly failed without JSON output (exit ${exitCode}): ${stderr}`);
  }
  return {
    exitCode,
    stderr,
    report: JSON.parse(stdout) as RedoclyJsonReport,
  };
}

async function lintOpenApi(doc: Record<string, unknown>, configPath?: string, cwd?: string) {
  specCounter += 1;
  const specPath = join(tempDir, `spec-${specCounter}.yaml`);
  await writeFile(specPath, stringifyYaml(doc), "utf8");
  return runRedoclyLint(specPath, configPath, cwd);
}

async function writeRedoclyConfig(rules: Record<string, unknown>): Promise<string> {
  configCounter += 1;
  const configPath = join(tempDir, `redocly-${configCounter}.yaml`);
  await writeFile(
    configPath,
    stringifyYaml({
      plugins: [PLUGIN_DIST],
      extends: ["recommended", "photon-ads/recommended"],
      rules: {
        "security-defined": "off",
        "no-server-example.com": "off",
        ...rules,
      },
    }),
    "utf8",
  );
  return configPath;
}

function baseOpenApi(overrides: {
  openapi?: string;
  paths?: Record<string, unknown>;
  webhooks?: Record<string, unknown>;
  components?: Record<string, unknown>;
}): Record<string, unknown> {
  return {
    openapi: overrides.openapi ?? "3.1.0",
    info: {
      title: "Test API",
      version: "1.0.0",
      description: "Test specification for ADS-0007.",
      license: {
        name: "Apache-2.0",
        url: "https://www.apache.org/licenses/LICENSE-2.0",
      },
    },
    servers: [{ url: "https://api.example.com" }],
    paths: overrides.paths ?? {},
    ...(overrides.webhooks ? { webhooks: overrides.webhooks } : {}),
    ...(overrides.components ? { components: overrides.components } : {}),
  };
}

function pathParam(name: string): Record<string, unknown> {
  return {
    name,
    in: "path",
    required: true,
    description: `Identifier ${name}`,
    schema: { type: "string" },
  };
}

function jsonResponse(
  schema: Record<string, unknown>,
  description = "OK",
): Record<string, unknown> {
  return {
    description,
    content: {
      "application/json": {
        schema,
      },
    },
  };
}

function classified(
  kind: "resource" | "collection" | "result",
  response: Record<string, unknown>,
): Record<string, unknown> {
  return { ...response, "x-photon-response": { kind } };
}

function jsonRequestBody(schema: Record<string, unknown>): Record<string, unknown> {
  return {
    required: true,
    content: {
      "application/json": {
        schema,
      },
    },
  };
}

function ads0007Problems(report: RedoclyJsonReport): RedoclyJsonProblem[] {
  return report.problems.filter((problem) => problem.ruleId.startsWith("photon-ads/ads-0007-"));
}

function ads0007ProblemsFor(report: RedoclyJsonReport, ruleName: string): RedoclyJsonProblem[] {
  return report.problems.filter((problem) => problem.ruleId === `photon-ads/${ruleName}`);
}

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "photon-ads-0007-"));
});

afterAll(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

describe("ADS-0007 unit helpers", () => {
  it("exports metadata for all nine error-level ADS-0007 rules", () => {
    expect(ADS_0007_METADATA.ads).toBe("0007");
    expect(ADS_0007_METADATA.slug).toBe("ads-0007");
    expect(ADS_0007_METADATA.folder).toBe("0007-resource-representation");
    expect(ADS_0007_METADATA.rules.map((r) => r.id)).toEqual([
      "photon-ads/ads-0007-response-representation-consistency",
      "photon-ads/ads-0007-collection-slice-subset",
      "photon-ads/ads-0007-mutation-input-symmetry",
      "photon-ads/ads-0007-resource-annotation-valid",
      "photon-ads/ads-0007-derived-schema-compatibility",
      "photon-ads/ads-0007-no-polymorphic-expand",
      "photon-ads/ads-0007-canonical-resource-annotated",
      "photon-ads/ads-0007-success-response-body",
      "photon-ads/ads-0007-response-classification",
    ]);
    expect(ADS_0007_METADATA.rules.every((r) => r.severity === "error")).toBe(true);
  });

  it("validates canonical resource types and derived resource roles", () => {
    expect(isValidCanonicalResourceType("projects.project")).toBe(true);
    expect(isValidCanonicalResourceType("projects.api-key")).toBe(true);
    expect(isValidCanonicalResourceType("billing.operation")).toBe(true);
    expect(isValidCanonicalResourceType("billing-v2.line-item")).toBe(true);

    expect(isValidCanonicalResourceType("projects")).toBe(false);
    expect(isValidCanonicalResourceType("Projects.project")).toBe(false);
    expect(isValidCanonicalResourceType("projects.api_key")).toBe(false);
    expect(isValidCanonicalResourceType("a.b.c")).toBe(false);
    expect(isValidCanonicalResourceType("1a.project")).toBe(false);

    expect(isValidDerivedResourceRole("slice")).toBe(true);
    expect(isValidDerivedResourceRole("create")).toBe(true);
    expect(isValidDerivedResourceRole("patch")).toBe(true);
    expect(isValidDerivedResourceRole("replace")).toBe(true);
    expect(isValidDerivedResourceRole("canonical")).toBe(false);
    expect(isValidDerivedResourceRole("update")).toBe(false);
  });
});

describe("ADS-0007 Redocly rules", () => {
  it("passes the repository valid OpenAPI fixture with zero errors and zero warnings", () => {
    const { exitCode, report } = runRedoclyLint(VALID_FIXTURE);
    expect(exitCode).toBe(0);
    expect(report.totals.errors).toBe(0);
    expect(report.totals.warnings).toBe(0);
    expect(ads0007Problems(report)).toEqual([]);
  });

  it("validates hoisted canonical GET, flat creation secrets, slices, and per-service Operation canonical resources", async () => {
    const doc = baseOpenApi({
      paths: {
        // Hoisted canonical GET + scoped collection with strict slice + POST 201
        "/v1/organizations/{organizationId}/projects": {
          parameters: [pathParam("organizationId")],
          get: {
            operationId: "listOrgProjects",
            summary: "List projects via slice paired with hoisted GET /v1/projects/{projectId}",
            responses: {
              "200": classified(
                "collection",
                jsonResponse({
                  type: "object",
                  required: ["items"],
                  properties: {
                    items: {
                      type: "array",
                      items: { $ref: "#/components/schemas/ProjectSummary" },
                    },
                  },
                }),
              ),
            },
          },
          post: {
            operationId: "createOrgProject",
            summary: "Create project returning canonical Project",
            requestBody: jsonRequestBody({ $ref: "#/components/schemas/CreateProjectRequest" }),
            responses: {
              "201": classified(
                "resource",
                jsonResponse({ $ref: "#/components/schemas/Project" }, "Created"),
              ),
            },
          },
        },
        "/v1/projects/{projectId}": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getProject",
            summary: "Hoisted canonical GET",
            responses: {
              "200": classified("resource", jsonResponse({ $ref: "#/components/schemas/Project" })),
            },
          },
          patch: {
            operationId: "patchProject",
            summary: "RFC 7396 merge patch returning canonical Project",
            requestBody: jsonRequestBody({ $ref: "#/components/schemas/PatchProjectRequest" }),
            responses: {
              "200": classified("resource", jsonResponse({ $ref: "#/components/schemas/Project" })),
            },
          },
        },
        // Creation with flat sibling secret (normative ADS-0002 §3)
        "/v1/projects/{projectId}/api-keys": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "listApiKeys",
            summary: "List API keys",
            responses: {
              "200": classified(
                "collection",
                jsonResponse({
                  type: "object",
                  required: ["items"],
                  properties: {
                    items: { type: "array", items: { $ref: "#/components/schemas/ApiKey" } },
                  },
                }),
              ),
            },
          },
          post: {
            operationId: "createApiKeyFlat",
            summary: "Create API key with flat one-time secret",
            requestBody: jsonRequestBody({
              type: "object",
              required: ["name"],
              properties: { name: { type: "string" } },
            }),
            responses: {
              "201": classified(
                "resource",
                jsonResponse({ $ref: "#/components/schemas/CreatedApiKeyFlat" }, "Created"),
              ),
            },
          },
        },
        "/v1/projects/{projectId}/api-keys/{apiKeyId}": {
          parameters: [pathParam("projectId"), pathParam("apiKeyId")],
          get: {
            operationId: "getApiKey",
            summary: "Get API key",
            responses: {
              "200": classified("resource", jsonResponse({ $ref: "#/components/schemas/ApiKey" })),
            },
          },
        },
        // Per-service Operation canonical resource (billing.operation)
        "/v1/projects/{projectId}/billing/operations": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "listBillingOperations",
            summary: "List billing operations via slice",
            responses: {
              "200": classified(
                "collection",
                jsonResponse({
                  type: "object",
                  required: ["items"],
                  properties: {
                    items: {
                      type: "array",
                      items: { $ref: "#/components/schemas/BillingOperationSummary" },
                    },
                  },
                }),
              ),
            },
          },
        },
        "/v1/projects/{projectId}/billing/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getBillingOperation",
            summary: "Get billing operation",
            responses: {
              "200": classified(
                "resource",
                jsonResponse({ $ref: "#/components/schemas/BillingOperation" }),
              ),
            },
          },
        },
      },
      components: {
        schemas: {
          Project: {
            "x-photon-resource": { type: "projects.project" },
            type: "object",
            required: ["id", "name", "createdAt"],
            properties: {
              id: { type: "string", readOnly: true },
              name: { type: "string" },
              description: { type: ["string", "null"] },
              createdAt: { type: "string", format: "date-time", readOnly: true },
            },
          },
          ProjectSummary: {
            "x-photon-resource": {
              role: "slice",
              canonical: "#/components/schemas/Project",
            },
            type: "object",
            required: ["id", "name"],
            properties: {
              id: { type: "string", readOnly: true },
              name: { type: "string" },
            },
          },
          CreateProjectRequest: {
            "x-photon-resource": {
              role: "create",
              canonical: "#/components/schemas/Project",
              nonResourceInputs: ["templateId"],
            },
            type: "object",
            required: ["name"],
            properties: {
              name: { type: "string" },
              description: { type: ["string", "null"] },
              templateId: { type: "string" },
            },
          },
          PatchProjectRequest: {
            "x-photon-resource": {
              role: "patch",
              canonical: "#/components/schemas/Project",
            },
            type: "object",
            additionalProperties: false,
            minProperties: 1,
            properties: {
              name: { type: "string" },
              description: { type: ["string", "null"] },
            },
          },
          ApiKey: {
            "x-photon-resource": { type: "projects.api-key" },
            type: "object",
            required: ["id", "name"],
            properties: {
              id: { type: "string", readOnly: true },
              name: { type: "string" },
            },
          },
          CreatedApiKeyFlat: {
            allOf: [
              { $ref: "#/components/schemas/ApiKey" },
              {
                type: "object",
                required: ["secret"],
                properties: { secret: { type: "string" } },
              },
            ],
          },
          BillingOperation: {
            "x-photon-resource": { type: "billing.operation" },
            type: "object",
            required: [
              "id",
              "type",
              "status",
              "createdAt",
              "updatedAt",
              "completedAt",
              "response",
              "error",
            ],
            properties: {
              id: { type: "string", readOnly: true },
              type: { type: "string", const: "billing.checkout" },
              status: { type: "string", enum: ["pending", "succeeded", "failed"] },
              createdAt: { type: "string", format: "date-time", readOnly: true },
              updatedAt: { type: "string", format: "date-time", readOnly: true },
              completedAt: { type: ["string", "null"], format: "date-time", readOnly: true },
              response: {
                type: ["object", "null"],
                properties: { invoiceId: { type: "string" } },
              },
              error: {
                type: ["object", "null"],
                properties: { title: { type: "string" } },
              },
            },
          },
          BillingOperationSummary: {
            "x-photon-resource": {
              role: "slice",
              canonical: "#/components/schemas/BillingOperation",
            },
            type: "object",
            required: ["id", "status"],
            properties: {
              id: { type: "string", readOnly: true },
              status: { type: "string", enum: ["pending", "succeeded", "failed"] },
            },
          },
          NestedUnionCanonical: {
            "x-photon-resource": { type: "events.nested-union" },
            anyOf: [
              {
                type: "object",
                required: ["id", "payload"],
                properties: {
                  id: { type: "string", readOnly: true },
                  payload: {
                    type: "object",
                    required: ["value"],
                    properties: { value: { type: "string" } },
                  },
                },
              },
              {
                type: "object",
                required: ["id", "payload"],
                properties: {
                  id: { type: "string", readOnly: true },
                  payload: {
                    type: "object",
                    required: ["value"],
                    properties: { value: { type: "integer" } },
                  },
                },
              },
            ],
          },
          NestedUnionIntegerSlice: {
            "x-photon-resource": {
              role: "slice",
              canonical: "#/components/schemas/NestedUnionCanonical",
            },
            type: "object",
            required: ["id", "payload"],
            properties: {
              id: { type: "string", readOnly: true },
              payload: {
                type: "object",
                required: ["value"],
                properties: { value: { type: "integer" } },
              },
            },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc);
    expect(ads0007Problems(report)).toEqual([]);
  });

  it("enforces ads-0007-response-representation-consistency on PATCH, PUT, POST, and drifted receipt envelopes", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getProject",
            summary: "Canonical GET",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/Project" }) },
          },
          patch: {
            operationId: "patchDriftedProject",
            summary: "PATCH returning mismatched representation",
            requestBody: jsonRequestBody({
              type: "object",
              additionalProperties: false,
              properties: { name: { type: "string" } },
            }),
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["id", "extraOnly"],
                properties: {
                  id: { type: "string" },
                  extraOnly: { type: "string" },
                },
              }),
            },
          },
        },
        "/v1/projects/{projectId}/settings": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getSettings",
            summary: "Canonical singleton GET",
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["enabled"],
                properties: { enabled: { type: "boolean" } },
              }),
            },
          },
          put: {
            operationId: "putSettingsMismatch",
            summary: "PUT returning different type for enabled",
            requestBody: jsonRequestBody({
              type: "object",
              properties: { enabled: { type: "boolean" } },
            }),
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["enabled"],
                properties: { enabled: { type: "string" } },
              }),
            },
          },
        },
        "/v1/projects/{projectId}/api-keys": {
          parameters: [pathParam("projectId")],
          post: {
            operationId: "createApiKeyDriftedEnvelope",
            summary: "POST returning receipt envelope with drifted embedded ApiKey",
            requestBody: jsonRequestBody({
              type: "object",
              properties: { name: { type: "string" } },
            }),
            responses: {
              "201": jsonResponse(
                {
                  type: "object",
                  required: ["apiKey", "secret"],
                  properties: {
                    apiKey: {
                      type: "object",
                      required: ["id"],
                      properties: { id: { type: "integer" } },
                    },
                    secret: { type: "string" },
                  },
                },
                "Created",
              ),
            },
          },
        },
        "/v1/projects/{projectId}/api-keys/{apiKeyId}": {
          parameters: [pathParam("projectId"), pathParam("apiKeyId")],
          get: {
            operationId: "getApiKey",
            summary: "Canonical GET",
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["id", "name"],
                properties: {
                  id: { type: "string" },
                  name: { type: "string" },
                },
              }),
            },
          },
        },
      },
      components: {
        schemas: {
          Project: {
            type: "object",
            required: ["id", "name"],
            properties: {
              id: { type: "string" },
              name: { type: "string" },
            },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc);
    const errors = ads0007ProblemsFor(report, "ads-0007-response-representation-consistency");
    const messages = errors.map((e) => e.message);

    expect(errors).toHaveLength(3);
    expect(messages.some((m) => m.includes('PATCH "/v1/projects/{projectId}"'))).toBe(true);
    expect(messages.some((m) => m.includes('PUT "/v1/projects/{projectId}/settings"'))).toBe(true);
    expect(messages.some((m) => m.includes('POST "/v1/projects/{projectId}/api-keys"'))).toBe(true);
  });

  it("enforces ads-0007-collection-slice-subset for extra fields, type drift, and hoisted collections", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/organizations/{organizationId}/projects": {
          parameters: [pathParam("organizationId")],
          get: {
            operationId: "listDriftedProjects",
            summary: "Hoisted collection with extra field and type drift",
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["items"],
                properties: {
                  items: {
                    type: "array",
                    items: {
                      type: "object",
                      required: ["id", "name"],
                      properties: {
                        id: { type: "string" },
                        name: { type: "string" },
                        memberCount: { type: "string" },
                        listOnlyBadge: { type: "string" },
                      },
                    },
                  },
                },
              }),
            },
          },
        },
        "/v1/projects/{projectId}": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getProject",
            summary: "Hoisted canonical GET",
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["id", "name", "memberCount"],
                properties: {
                  id: { type: "string" },
                  name: { type: "string" },
                  memberCount: { type: "integer" },
                },
              }),
            },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc);
    const errors = ads0007ProblemsFor(report, "ads-0007-collection-slice-subset");
    const messages = errors.map((e) => e.message);

    expect(errors).toHaveLength(2);
    expect(messages.some((m) => m.includes('property "listOnlyBadge" does not exist'))).toBe(true);
    expect(
      messages.some((m) => m.includes('property "memberCount" type "string" is incompatible')),
    ).toBe(true);
  });

  it("enforces ads-0007-mutation-input-symmetry for type drift, server-managed keys, and readOnly properties", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/projects": {
          post: {
            operationId: "createProjectBadInput",
            summary: "POST accepting createdAt, readOnly field, and wrong overlapping type",
            requestBody: jsonRequestBody({
              type: "object",
              properties: {
                name: { type: "integer" },
                createdAt: { type: "string", format: "date-time" },
                computedSlug: { type: "string" },
                templateId: { type: "string" },
              },
            }),
            responses: {
              "201": jsonResponse({ $ref: "#/components/schemas/Project" }, "Created"),
            },
          },
        },
        "/v1/projects/{projectId}": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getProject",
            summary: "Canonical GET",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/Project" }) },
          },
          patch: {
            operationId: "patchProjectBadInput",
            summary: "PATCH accepting id, readOnly field, and mismatched nested type",
            requestBody: jsonRequestBody({
              type: "object",
              additionalProperties: false,
              properties: {
                id: { type: "string" },
                computedSlug: { type: "string" },
                settings: {
                  type: "object",
                  properties: { retries: { type: "string" } },
                },
              },
            }),
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/Project" }) },
          },
        },
      },
      components: {
        schemas: {
          Project: {
            type: "object",
            required: ["id", "name", "createdAt"],
            properties: {
              id: { type: "string", readOnly: true },
              name: { type: "string" },
              createdAt: { type: "string", format: "date-time", readOnly: true },
              computedSlug: { type: "string", readOnly: true },
              settings: {
                type: "object",
                properties: { retries: { type: "integer" } },
              },
            },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc);
    const errors = ads0007ProblemsFor(report, "ads-0007-mutation-input-symmetry");
    const messages = errors.map((e) => e.message);

    expect(errors).toHaveLength(6);
    expect(messages.some((m) => m.includes('POST "/v1/projects" request property "name"'))).toBe(
      true,
    );
    expect(
      messages.some((m) => m.includes('POST "/v1/projects" request property "createdAt"')),
    ).toBe(true);
    expect(
      messages.some((m) => m.includes('POST "/v1/projects" request property "computedSlug"')),
    ).toBe(true);
    // templateId is non-overlapping on POST and allowed in Tier 1
    expect(messages.some((m) => m.includes("templateId"))).toBe(false);

    expect(
      messages.some((m) => m.includes('PATCH "/v1/projects/{projectId}" request property "id"')),
    ).toBe(true);
    expect(
      messages.some((m) =>
        m.includes('PATCH "/v1/projects/{projectId}" request property "computedSlug"'),
      ),
    ).toBe(true);
    expect(
      messages.some((m) =>
        m.includes('PATCH "/v1/projects/{projectId}" request property "settings.retries"'),
      ),
    ).toBe(true);
  });

  it("enforces ads-0007-resource-annotation-valid across canonical and derived x-photon-resource errors", async () => {
    const doc = baseOpenApi({
      components: {
        schemas: {
          Project: {
            "x-photon-resource": { type: "projects.project" },
            type: "object",
            properties: { id: { type: "string" }, name: { type: "string" } },
          },
          DuplicateProject: {
            "x-photon-resource": { type: "projects.project" },
            type: "object",
            properties: { id: { type: "string" } },
          },
          BadTypeFormat: {
            "x-photon-resource": { type: "Projects_Bad" },
            type: "object",
          },
          MixedForm: {
            "x-photon-resource": {
              type: "projects.mixed",
              role: "slice",
              canonical: "#/components/schemas/Project",
            },
            type: "object",
          },
          NotObjectExt: {
            "x-photon-resource": "projects.string",
            type: "object",
          },
          DanglingCanonical: {
            "x-photon-resource": {
              role: "slice",
              canonical: "#/components/schemas/DoesNotExist",
            },
            type: "object",
          },
          SelfRefDerived: {
            "x-photon-resource": {
              role: "slice",
              canonical: "#/components/schemas/SelfRefDerived",
            },
            type: "object",
          },
          UnannotatedTarget: {
            type: "object",
            properties: { id: { type: "string" } },
          },
          DerivedPointingToUnannotated: {
            "x-photon-resource": {
              role: "slice",
              canonical: "#/components/schemas/UnannotatedTarget",
            },
            type: "object",
          },
          ValidSlice: {
            "x-photon-resource": {
              role: "slice",
              canonical: "#/components/schemas/Project",
            },
            type: "object",
            properties: { id: { type: "string" } },
          },
          ChainedDerived: {
            "x-photon-resource": {
              role: "slice",
              canonical: "#/components/schemas/ValidSlice",
            },
            type: "object",
          },
          WrongRoleNonResourceInputs: {
            "x-photon-resource": {
              role: "patch",
              canonical: "#/components/schemas/Project",
              nonResourceInputs: ["extra"],
            },
            type: "object",
            additionalProperties: false,
            properties: { name: { type: "string" } },
          },
          BadCreateNonResourceInputs: {
            "x-photon-resource": {
              role: "create",
              canonical: "#/components/schemas/Project",
              nonResourceInputs: ["missingProp", "name", "missingProp"],
            },
            type: "object",
            properties: { name: { type: "string" } },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc);
    const errors = ads0007ProblemsFor(report, "ads-0007-resource-annotation-valid");
    const messages = errors.map((e) => e.message);

    expect(messages.some((m) => m.includes('duplicate canonical "x-photon-resource.type"'))).toBe(
      true,
    );
    expect(messages.some((m) => m.includes('Component schema "BadTypeFormat"'))).toBe(true);
    expect(messages.some((m) => m.includes("cannot combine canonical"))).toBe(true);
    expect(messages.some((m) => m.includes('Component schema "NotObjectExt"'))).toBe(true);
    expect(messages.some((m) => m.includes("does not exist under components.schemas"))).toBe(true);
    expect(messages.some((m) => m.includes("must not reference itself"))).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.includes('Component schema "DerivedPointingToUnannotated"') &&
          m.includes("must itself declare canonical"),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.includes('Component schema "ChainedDerived"') &&
          m.includes("must itself declare canonical"),
      ),
    ).toBe(true);
    expect(messages.some((m) => m.includes('allowed only on role "create"'))).toBe(true);
    expect(
      messages.some((m) =>
        m.includes('not a declared property on Component schema "BadCreateNonResourceInputs"'),
      ),
    ).toBe(true);
    expect(messages.some((m) => m.includes('already exists on canonical schema "Project"'))).toBe(
      true,
    );
    expect(messages.some((m) => m.includes('contains duplicate property name "missingProp"'))).toBe(
      true,
    );
  });

  it("enforces ads-0007-derived-schema-compatibility across slice, create, patch, and replace roles", async () => {
    const doc = baseOpenApi({
      components: {
        schemas: {
          Project: {
            "x-photon-resource": { type: "projects.project" },
            type: "object",
            required: ["id", "name", "createdAt"],
            properties: {
              id: { type: "string", readOnly: true },
              name: { type: "string" },
              createdAt: { type: "string", format: "date-time", readOnly: true },
            },
          },
          BadSlice: {
            "x-photon-resource": { role: "slice", canonical: "#/components/schemas/Project" },
            type: "object",
            properties: {
              id: { type: "integer" },
              extraBadge: { type: "string" },
            },
          },
          BadCreate: {
            "x-photon-resource": { role: "create", canonical: "#/components/schemas/Project" },
            type: "object",
            properties: {
              name: { type: "string" },
              createdAt: { type: "string" },
              undeclaredExtra: { type: "string" },
            },
          },
          BadPatch: {
            "x-photon-resource": { role: "patch", canonical: "#/components/schemas/Project" },
            type: "object",
            required: ["name"],
            properties: {
              id: { type: "string" },
              name: { type: "string" },
            },
          },
          BadReplace: {
            "x-photon-resource": { role: "replace", canonical: "#/components/schemas/Project" },
            type: "object",
            properties: {
              id: { type: "string" },
              name: { type: "string" },
            },
          },
          NonObjectDerived: {
            "x-photon-resource": { role: "slice", canonical: "#/components/schemas/Project" },
            type: "string",
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc);
    const errors = ads0007ProblemsFor(report, "ads-0007-derived-schema-compatibility");
    const messages = errors.map((e) => e.message);

    expect(
      messages.some((m) => m.includes('Component schema "BadSlice"') && m.includes("extraBadge")),
    ).toBe(true);
    expect(
      messages.some(
        (m) => m.includes('Component schema "BadCreate"') && m.includes("undeclaredExtra"),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.includes('Component schema "BadPatch"') &&
          m.includes('required top-level properties ("name")'),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.includes('Component schema "BadPatch"') && m.includes("does not forbid unknown fields"),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) => m.includes('Component schema "BadPatch"') && m.includes('property "id"'),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) => m.includes('Component schema "BadReplace"') && m.includes('property "id"'),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) => m.includes('Component schema "NonObjectDerived"') && m.includes("non-object type"),
      ),
    ).toBe(true);
  });

  it("supports declarative path, method, and schema ignore options across all five ADS-0007 rules", async () => {
    const configPath = await writeRedoclyConfig({
      "photon-ads/ads-0007-response-representation-consistency": {
        severity: "error",
        ignore: [{ path: "/v1/projects/{projectId}", method: "patch", reason: "Legacy response" }],
      },
      "photon-ads/ads-0007-collection-slice-subset": {
        severity: "error",
        ignore: [{ path: "/v1/projects", method: "get", reason: "Legacy list" }],
      },
      "photon-ads/ads-0007-mutation-input-symmetry": {
        severity: "error",
        ignore: [
          { path: "/v1/projects/{projectId}", method: "patch", reason: "Legacy patch input" },
        ],
      },
      "photon-ads/ads-0007-resource-annotation-valid": {
        severity: "error",
        ignore: [{ schema: "IgnoredBadAnnotation", reason: "Legacy annotation" }],
      },
      "photon-ads/ads-0007-derived-schema-compatibility": {
        severity: "error",
        ignore: [{ schema: "IgnoredBadSlice", reason: "Legacy slice" }],
      },
      "photon-ads/ads-0007-response-classification": {
        severity: "error",
        ignore: [{ path: "/v1/projects/{projectId}", method: "patch", reason: "Legacy response" }],
      },
    });

    const doc = baseOpenApi({
      paths: {
        "/v1/projects": {
          get: {
            operationId: "listLegacyProjects",
            summary: "Ignored list",
            responses: {
              "200": classified(
                "collection",
                jsonResponse({
                  type: "object",
                  required: ["items"],
                  properties: {
                    items: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: { id: { type: "string" }, legacyExtra: { type: "string" } },
                      },
                    },
                  },
                }),
              ),
            },
          },
        },
        "/v1/projects/{projectId}": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getProject",
            summary: "Canonical GET",
            responses: {
              "200": classified("resource", jsonResponse({ $ref: "#/components/schemas/Project" })),
            },
          },
          patch: {
            operationId: "patchLegacyProject",
            summary: "Ignored PATCH",
            requestBody: jsonRequestBody({
              type: "object",
              additionalProperties: false,
              properties: { id: { type: "string" } },
            }),
            responses: {
              "200": classified(
                "resource",
                jsonResponse({
                  type: "object",
                  properties: { different: { type: "string" } },
                }),
              ),
            },
          },
        },
      },
      components: {
        schemas: {
          Project: {
            "x-photon-resource": { type: "projects.project" },
            type: "object",
            required: ["id", "name"],
            properties: { id: { type: "string", readOnly: true }, name: { type: "string" } },
          },
          IgnoredBadAnnotation: {
            "x-photon-resource": { type: "INVALID_FORMAT" },
            type: "object",
          },
          IgnoredBadSlice: {
            "x-photon-resource": { role: "slice", canonical: "#/components/schemas/Project" },
            type: "object",
            properties: { extra: { type: "string" } },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc, configPath);
    expect(ads0007Problems(report)).toEqual([]);
  });

  it("enforces edge cases across 2XX responses, ignored union branches, actions, explicit pointers, hoisted 202 inputs, reserved keys, and schema-only annotation walking", async () => {
    const configPath = await writeRedoclyConfig({
      "photon-ads/ads-0007-response-representation-consistency": {
        severity: "error",
        ignore: [{ schema: "LegacyProject", reason: "Legacy response union branch" }],
      },
      "photon-ads/ads-0007-collection-slice-subset": "error",
      "photon-ads/ads-0007-mutation-input-symmetry": "error",
      "photon-ads/ads-0007-resource-annotation-valid": "error",
      "photon-ads/ads-0007-derived-schema-compatibility": "error",
    });

    const doc = baseOpenApi({
      paths: {
        // 1. Collection POST with only 2XX response must be checked
        "/v1/projects/{projectId}/widgets": {
          parameters: [pathParam("projectId")],
          post: {
            operationId: "createWidget2xx",
            summary: "POST returning mismatched 2XX",
            requestBody: jsonRequestBody({
              type: "object",
              properties: { name: { type: "string" } },
            }),
            responses: {
              "2XX": jsonResponse({
                type: "object",
                required: ["id", "bogus"],
                properties: { id: { type: "string" }, bogus: { type: "string" } },
              }),
            },
          },
        },
        "/v1/projects/{projectId}/widgets/{widgetId}": {
          parameters: [pathParam("projectId"), pathParam("widgetId")],
          get: {
            operationId: "getWidget",
            summary: "Canonical widget GET",
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["id", "name"],
                properties: { id: { type: "string" }, name: { type: "string" } },
              }),
            },
          },
          // 2. PUT with explicit 201 and 2XX must check 2XX (covering 200) too
          put: {
            operationId: "putWidget201And2xx",
            summary: "PUT with valid 201 and invalid 2XX",
            requestBody: jsonRequestBody({
              type: "object",
              properties: { name: { type: "string" } },
            }),
            responses: {
              "201": jsonResponse({
                type: "object",
                required: ["id", "name"],
                properties: { id: { type: "string" }, name: { type: "string" } },
              }),
              "2XX": jsonResponse({
                type: "object",
                required: ["id", "name"],
                properties: { id: { type: "string" }, name: { type: "integer" } },
              }),
            },
          },
        },
        // 3. Ignored union branch in PATCH 200 must not trigger error when non-ignored branch matches
        "/v1/projects/{projectId}": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getProject",
            summary: "Canonical Project GET",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/Project" }) },
          },
          patch: {
            operationId: "patchProjectWithIgnoredBranch",
            summary: "PATCH returning oneOf[LegacyProject, Project]",
            requestBody: jsonRequestBody({
              type: "object",
              additionalProperties: false,
              properties: { name: { type: "string" } },
            }),
            responses: {
              "200": jsonResponse({
                oneOf: [
                  { $ref: "#/components/schemas/LegacyProject" },
                  { $ref: "#/components/schemas/Project" },
                ],
              }),
            },
          },
        },
        // 4. Custom action returning drifted parent resource is checked; receipt-only action is exempt
        "/v1/projects/{projectId}/archive": {
          parameters: [pathParam("projectId")],
          post: {
            operationId: "archiveProjectDrifted",
            summary: "Action returning drifted Project",
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["id", "name"],
                properties: { id: { type: "string" }, name: { type: "integer" } },
              }),
            },
          },
        },
        "/v1/projects/{projectId}/ping": {
          parameters: [pathParam("projectId")],
          post: {
            operationId: "pingProjectReceipt",
            summary: "Receipt-only action",
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["ok"],
                properties: { ok: { type: "boolean" } },
              }),
            },
          },
        },
        // 5. Ordinary 5-field resource (no 202, no completedAt/response/error) must NOT be exempted as Operation
        "/v1/devices/{deviceId}": {
          parameters: [pathParam("deviceId")],
          get: {
            operationId: "getDevice",
            summary: "Device GET without updatedAt",
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["id", "type", "status", "createdAt"],
                properties: {
                  id: { type: "string" },
                  type: { type: "string" },
                  status: { type: "string" },
                  createdAt: { type: "string" },
                },
              }),
            },
          },
          patch: {
            operationId: "patchDeviceAddsUpdatedAt",
            summary:
              "PATCH adding undeclared updatedAt on response and reserved updatedAt on request",
            requestBody: jsonRequestBody({
              type: "object",
              additionalProperties: false,
              properties: { status: { type: "string" }, updatedAt: { type: "string" } },
            }),
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["id", "type", "status", "createdAt", "updatedAt"],
                properties: {
                  id: { type: "string" },
                  type: { type: "string" },
                  status: { type: "string" },
                  createdAt: { type: "string" },
                  updatedAt: { type: "string" },
                },
              }),
            },
          },
        },
        // 6. Hoisted PATCH returning only 202 must still check mutation input symmetry
        "/v1/organizations/{organizationId}/projects/{projectId}": {
          parameters: [pathParam("organizationId"), pathParam("projectId")],
          patch: {
            operationId: "patchHoistedProjectAsync",
            summary: "Hoisted async PATCH returning 202 only",
            requestBody: jsonRequestBody({
              type: "object",
              additionalProperties: false,
              properties: { name: { type: "integer" } },
            }),
            responses: {
              "202": jsonResponse({
                type: "object",
                required: ["id"],
                properties: { id: { type: "string" } },
              }),
            },
          },
        },
        // 7. Explicit x-photon-resource.canonical selects between two hoisted GETs (no direct child GET)
        "/v1/organizations/{organizationId}/teams/{teamId}/items": {
          parameters: [pathParam("organizationId"), pathParam("teamId")],
          get: {
            operationId: "listTeamItems",
            summary: "List team items pointing explicitly to TeamItem",
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["items"],
                properties: {
                  items: { type: "array", items: { $ref: "#/components/schemas/TeamItemSlice" } },
                },
              }),
            },
          },
          post: {
            operationId: "createTeamItemWithGlobalOnlyField",
            summary: "POST returning globalOnly field not on TeamItem",
            requestBody: jsonRequestBody({
              type: "object",
              properties: { name: { type: "string" } },
            }),
            responses: {
              "201": jsonResponse({
                type: "object",
                required: ["id", "name", "globalOnly"],
                properties: {
                  id: { type: "string" },
                  name: { type: "string" },
                  globalOnly: { type: "string" },
                },
              }),
            },
          },
        },
        // 7b. Positive control: the same POST response passes when the pointer targets GlobalItem
        "/v1/regions/{regionId}/teams/{teamId}/items": {
          parameters: [pathParam("regionId"), pathParam("teamId")],
          get: {
            operationId: "listRegionTeamItems",
            summary: "List region team items pointing explicitly to GlobalItem",
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["items"],
                properties: {
                  items: { type: "array", items: { $ref: "#/components/schemas/GlobalItemSlice" } },
                },
              }),
            },
          },
          post: {
            operationId: "createRegionTeamItemWithGlobalOnlyField",
            summary: "POST returning globalOnly field present on GlobalItem",
            requestBody: jsonRequestBody({
              type: "object",
              properties: { name: { type: "string" } },
            }),
            responses: {
              "201": jsonResponse({
                type: "object",
                required: ["id", "name", "globalOnly"],
                properties: {
                  id: { type: "string" },
                  name: { type: "string" },
                  globalOnly: { type: "string" },
                },
              }),
            },
          },
        },
        "/v1/teams/{teamId}/items/{itemId}": {
          parameters: [pathParam("teamId"), pathParam("itemId")],
          get: {
            operationId: "getTeamItem",
            summary: "TeamItem canonical GET",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/TeamItem" }) },
          },
        },
        "/v1/items/{itemId}": {
          parameters: [pathParam("itemId")],
          get: {
            operationId: "getGlobalItem",
            summary: "GlobalItem canonical GET",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/GlobalItem" }) },
          },
        },
      },
      components: {
        schemas: {
          Project: {
            "x-photon-resource": { type: "projects.project" },
            type: "object",
            required: ["id", "name"],
            properties: {
              id: { type: "string", readOnly: true },
              name: { type: "string" },
              // default payload containing x-photon-resource must NOT be treated as a schema annotation
              metadata: {
                type: "object",
                default: { "x-photon-resource": "just-example-data" },
              },
              // property literally named "example" carrying an invalid annotation MUST be validated
              example: {
                type: "object",
                "x-photon-resource": { type: "BAD_EXAMPLE_PROP" },
              },
            },
          },
          LegacyProject: {
            type: "object",
            required: ["legacyOnly"],
            properties: { legacyOnly: { type: "string" } },
          },
          TeamItem: {
            "x-photon-resource": { type: "teams.item" },
            type: "object",
            required: ["id", "name"],
            properties: { id: { type: "string" }, name: { type: "string" } },
          },
          GlobalItem: {
            "x-photon-resource": { type: "global.item" },
            type: "object",
            required: ["id", "name", "globalOnly"],
            properties: {
              id: { type: "string" },
              name: { type: "string" },
              globalOnly: { type: "string" },
            },
          },
          TeamItemSlice: {
            "x-photon-resource": { role: "slice", canonical: "#/components/schemas/TeamItem" },
            type: "object",
            required: ["id", "name"],
            properties: { id: { type: "string" }, name: { type: "string" } },
          },
          GlobalItemSlice: {
            "x-photon-resource": { role: "slice", canonical: "#/components/schemas/GlobalItem" },
            type: "object",
            required: ["id", "name"],
            properties: { id: { type: "string" }, name: { type: "string" } },
          },
          // 8. nonResourceInputs must NOT exempt server-managed createdAt
          CreateTeamItemBadNri: {
            "x-photon-resource": {
              role: "create",
              canonical: "#/components/schemas/TeamItem",
              nonResourceInputs: ["createdAt"],
            },
            type: "object",
            properties: {
              name: { type: "string" },
              createdAt: { type: "string" },
            },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc, configPath);
    const respMsgs = ads0007ProblemsFor(report, "ads-0007-response-representation-consistency").map(
      (e) => e.message,
    );
    const mutMsgs = ads0007ProblemsFor(report, "ads-0007-mutation-input-symmetry").map(
      (e) => e.message,
    );
    const annotMsgs = ads0007ProblemsFor(report, "ads-0007-resource-annotation-valid").map(
      (e) => e.message,
    );
    const derivMsgs = ads0007ProblemsFor(report, "ads-0007-derived-schema-compatibility").map(
      (e) => e.message,
    );

    expect(respMsgs.some((m) => m.includes("/widgets") && m.includes('property "bogus"'))).toBe(
      true,
    );
    expect(respMsgs.some((m) => m.includes("PUT") && m.includes("(2XX"))).toBe(true);
    expect(respMsgs.some((m) => m.includes("legacyOnly"))).toBe(false);
    expect(respMsgs.some((m) => m.includes("/archive") && m.includes('property "name"'))).toBe(
      true,
    );
    expect(respMsgs.some((m) => m.includes("/ping"))).toBe(false);
    expect(respMsgs.some((m) => m.includes("/devices") && m.includes('property "updatedAt"'))).toBe(
      true,
    );
    expect(
      respMsgs.some(
        (m) =>
          m.includes('POST "/v1/organizations/{organizationId}/teams/{teamId}/items"') &&
          m.includes('property "globalOnly"'),
      ),
    ).toBe(true);
    expect(respMsgs.some((m) => m.includes('"/v1/regions/{regionId}/teams/{teamId}/items"'))).toBe(
      false,
    );

    expect(mutMsgs.some((m) => m.includes("/devices") && m.includes('property "updatedAt"'))).toBe(
      true,
    );
    expect(
      mutMsgs.some((m) => m.includes("/organizations/{organizationId}/projects/{projectId}")),
    ).toBe(true);

    expect(annotMsgs.some((m) => m.includes("default"))).toBe(false);
    expect(annotMsgs.some((m) => m.includes("/properties/example"))).toBe(true);
    expect(
      annotMsgs.some((m) => m.includes("CreateTeamItemBadNri") && m.includes("createdAt")),
    ).toBe(true);
    expect(
      derivMsgs.some(
        (m) => m.includes("CreateTeamItemBadNri") && m.includes('property "createdAt"'),
      ),
    ).toBe(true);
  });
  it("checks 2XX custom actions, Operation replay exemptions, root-null patch roles, and skips path extension keys", async () => {
    const configPath = await writeRedoclyConfig({
      "photon-ads/ads-0007-response-representation-consistency": "error",
      "photon-ads/ads-0007-collection-slice-subset": "error",
      "photon-ads/ads-0007-mutation-input-symmetry": "error",
      "photon-ads/ads-0007-resource-annotation-valid": "error",
      "photon-ads/ads-0007-derived-schema-compatibility": "error",
    });
    const operationSchema = {
      type: "object",
      required: ["id", "type", "status", "createdAt", "updatedAt", "completedAt"],
      properties: {
        id: { type: "string" },
        type: { type: "string" },
        status: { type: "string", enum: ["queued", "running", "succeeded", "failed"] },
        createdAt: { type: "string", format: "date-time" },
        updatedAt: { type: "string", format: "date-time" },
        completedAt: { type: ["string", "null"], format: "date-time" },
        response: { type: ["object", "null"] },
        error: { type: ["object", "null"] },
      },
    };
    const gadgetProperties = {
      id: { type: "string" },
      type: { type: "string" },
      status: { type: "string" },
      createdAt: { type: "string" },
      updatedAt: { type: "string" },
      response: { type: ["object", "null"] },
      error: { type: ["object", "null"] },
      name: { type: "string" },
    };
    const doc = baseOpenApi({
      paths: {
        "/v1/gadgets/{gadgetId}": {
          parameters: [pathParam("gadgetId")],
          get: {
            operationId: "getGadget",
            summary: "Gadget canonical GET",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/Gadget" }) },
          },
          patch: {
            operationId: "patchGadget",
            summary: "PATCH returning a drifted Gadget under 200 and an Operation under 202",
            requestBody: jsonRequestBody({
              type: "object",
              additionalProperties: false,
              properties: { name: { type: "string" } },
            }),
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["id", "name"],
                properties: {
                  ...gadgetProperties,
                  completedAt: { type: ["string", "null"] },
                  debug: { type: "string" },
                },
              }),
              "202": jsonResponse(operationSchema),
            },
          },
        },
        "/v1/gadgets/{gadgetId}/rename": {
          parameters: [pathParam("gadgetId")],
          post: {
            operationId: "renameGadget",
            summary: "Action returning a drifted Gadget under 2XX",
            responses: {
              "2XX": jsonResponse({
                type: "object",
                required: ["id", "name"],
                properties: { id: { type: "string" }, name: { type: "integer" } },
              }),
            },
          },
        },
        "x-internal-notes": {
          get: {
            responses: {
              "200": jsonResponse({
                type: "object",
                "x-photon-resource": { type: "BAD_EXTENSION_PATH" },
              }),
            },
          },
        },
      },
      webhooks: {
        "x-order-completed": {
          post: {
            requestBody: jsonRequestBody({
              type: "object",
              "x-photon-resource": { type: "BAD_WEBHOOK_NAME" },
            }),
            responses: { "200": { description: "Received" } },
          },
        },
      },
      components: {
        schemas: {
          Gadget: {
            "x-photon-resource": { type: "devices.gadget" },
            type: "object",
            required: ["id", "name"],
            properties: gadgetProperties,
          },
          NullablePatchGadget: {
            "x-photon-resource": { role: "patch", canonical: "#/components/schemas/Gadget" },
            type: ["object", "null"],
            additionalProperties: false,
            properties: { name: { type: "string" } },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc, configPath);
    const respMsgs = ads0007ProblemsFor(report, "ads-0007-response-representation-consistency").map(
      (e) => e.message,
    );
    const annotMsgs = ads0007ProblemsFor(report, "ads-0007-resource-annotation-valid").map(
      (e) => e.message,
    );
    const derivMsgs = ads0007ProblemsFor(report, "ads-0007-derived-schema-compatibility").map(
      (e) => e.message,
    );

    expect(
      respMsgs.some(
        (m) => m.startsWith('PATCH "/v1/gadgets/{gadgetId}" (200') && m.includes("does not exist"),
      ),
    ).toBe(true);
    expect(
      respMsgs.some(
        (m) => m.includes('"/v1/gadgets/{gadgetId}/rename" (2XX') && m.includes('property "name"'),
      ),
    ).toBe(true);
    expect(annotMsgs.some((m) => m.includes("BAD_EXTENSION_PATH"))).toBe(false);
    expect(annotMsgs.some((m) => m.includes("BAD_WEBHOOK_NAME"))).toBe(true);
    expect(
      derivMsgs.some((m) => m.includes("NullablePatchGadget") && m.includes("non-object type")),
    ).toBe(true);
  });
  it("rejects writable embedded canonical resources and slices while allowing owned value objects and nested slices", async () => {
    const configPath = await writeRedoclyConfig({
      "photon-ads/ads-0007-response-representation-consistency": "error",
      "photon-ads/ads-0007-collection-slice-subset": "error",
      "photon-ads/ads-0007-mutation-input-symmetry": "error",
      "photon-ads/ads-0007-resource-annotation-valid": "error",
      "photon-ads/ads-0007-derived-schema-compatibility": "error",
    });
    const notifications = {
      type: "object",
      additionalProperties: false,
      properties: { email: { type: "boolean" }, sms: { type: "boolean" } },
    };
    const doc = baseOpenApi({
      paths: {
        "/v1/subscriptions": {
          get: {
            operationId: "listSubscriptions",
            summary: "List subscriptions with nested plan slices",
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["items"],
                properties: {
                  items: {
                    type: "array",
                    items: { $ref: "#/components/schemas/SubscriptionSummary" },
                  },
                },
              }),
            },
          },
          post: {
            operationId: "createSubscription",
            summary: "Create a subscription with a writable embedded plan",
            requestBody: jsonRequestBody({
              type: "object",
              properties: {
                planId: { type: "string" },
                plan: { $ref: "#/components/schemas/Plan" },
                notifications,
              },
            }),
            responses: { "201": jsonResponse({ $ref: "#/components/schemas/Subscription" }) },
          },
        },
        "/v1/subscriptions/{subscriptionId}": {
          parameters: [pathParam("subscriptionId")],
          get: {
            operationId: "getSubscription",
            summary: "Subscription canonical GET",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/Subscription" }) },
          },
          patch: {
            operationId: "patchSubscription",
            summary: "PATCH with a writable embedded plan slice",
            requestBody: jsonRequestBody({
              type: "object",
              additionalProperties: false,
              properties: {
                plan: { $ref: "#/components/schemas/PlanSummary" },
                notifications,
              },
            }),
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/Subscription" }) },
          },
        },
      },
      components: {
        schemas: {
          Plan: {
            "x-photon-resource": { type: "billing.plan" },
            type: "object",
            required: ["id", "name"],
            properties: {
              id: { type: "string" },
              name: { type: "string" },
              amount: { type: "integer" },
            },
          },
          PlanSummary: {
            "x-photon-resource": { role: "slice", canonical: "#/components/schemas/Plan" },
            type: "object",
            required: ["id", "name"],
            properties: { id: { type: "string" }, name: { type: "string" } },
          },
          Addon: {
            "x-photon-resource": { type: "billing.addon" },
            type: "object",
            required: ["id"],
            properties: { id: { type: "string" }, name: { type: "string" } },
          },
          Subscription: {
            "x-photon-resource": { type: "billing.subscription" },
            type: "object",
            required: ["id", "planId", "plan", "notifications"],
            properties: {
              id: { type: "string", readOnly: true },
              planId: { type: "string" },
              plan: { $ref: "#/components/schemas/Plan" },
              previousPlan: {
                oneOf: [{ $ref: "#/components/schemas/PlanSummary" }, { type: "null" }],
              },
              addons: { type: "array", items: { $ref: "#/components/schemas/Addon" } },
              notifications,
            },
          },
          SubscriptionSummary: {
            "x-photon-resource": {
              role: "slice",
              canonical: "#/components/schemas/Subscription",
            },
            type: "object",
            required: ["id", "plan"],
            properties: {
              id: { type: "string" },
              plan: { $ref: "#/components/schemas/PlanSummary" },
              notifications,
            },
          },
          SubscriptionSummaryWithExtra: {
            "x-photon-resource": {
              role: "slice",
              canonical: "#/components/schemas/Subscription",
            },
            type: "object",
            properties: {
              id: { type: "string" },
              plan: {
                type: "object",
                properties: { id: { type: "string" }, legacyCode: { type: "string" } },
              },
            },
          },
          CreateSubscriptionRequest: {
            "x-photon-resource": { role: "create", canonical: "#/components/schemas/Subscription" },
            type: "object",
            properties: {
              planId: { type: "string" },
              plan: { $ref: "#/components/schemas/Plan" },
              notifications,
            },
          },
          PatchSubscriptionRequest: {
            "x-photon-resource": { role: "patch", canonical: "#/components/schemas/Subscription" },
            type: "object",
            additionalProperties: false,
            properties: {
              previousPlan: {
                oneOf: [{ $ref: "#/components/schemas/PlanSummary" }, { type: "null" }],
              },
              notifications: {
                type: "object",
                additionalProperties: false,
                properties: { email: { type: "boolean" } },
              },
            },
          },
          ReplaceSubscriptionRequest: {
            "x-photon-resource": {
              role: "replace",
              canonical: "#/components/schemas/Subscription",
            },
            type: "object",
            properties: {
              planId: { type: "string" },
              addons: { type: "array", items: { $ref: "#/components/schemas/Addon" } },
              notifications,
            },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc, configPath);
    const sliceMsgs = ads0007ProblemsFor(report, "ads-0007-collection-slice-subset").map(
      (e) => e.message,
    );
    const mutMsgs = ads0007ProblemsFor(report, "ads-0007-mutation-input-symmetry").map(
      (e) => e.message,
    );
    const derivMsgs = ads0007ProblemsFor(report, "ads-0007-derived-schema-compatibility").map(
      (e) => e.message,
    );
    const embedded = "embeds a canonical resource or slice";

    expect(sliceMsgs).toEqual([]);
    expect(
      mutMsgs.some(
        (m) => m.startsWith('POST "/v1/subscriptions"') && m.includes(`"plan" ${embedded}`),
      ),
    ).toBe(true);
    expect(
      mutMsgs.some(
        (m) =>
          m.startsWith('PATCH "/v1/subscriptions/{subscriptionId}"') &&
          m.includes(`"plan" ${embedded}`),
      ),
    ).toBe(true);
    expect(mutMsgs.some((m) => m.includes("notifications") || m.includes("planId"))).toBe(false);

    const derivedFor = (schemaName: string) =>
      derivMsgs.filter((m) => m.includes(`"${schemaName}"`));
    expect(
      derivedFor("CreateSubscriptionRequest").some((m) =>
        m.includes(`property "plan" ${embedded}`),
      ),
    ).toBe(true);
    expect(
      derivedFor("PatchSubscriptionRequest").some((m) =>
        m.includes(`property "previousPlan" ${embedded}`),
      ),
    ).toBe(true);
    expect(
      derivedFor("ReplaceSubscriptionRequest").some((m) =>
        m.includes(`property "addons" ${embedded}`),
      ),
    ).toBe(true);
    expect(derivMsgs.some((m) => m.includes("notifications") || m.includes("planId"))).toBe(false);
    expect(derivedFor("SubscriptionSummary")).toEqual([]);
    expect(derivedFor("PlanSummary")).toEqual([]);
    expect(
      derivedFor("SubscriptionSummaryWithExtra").some((m) =>
        m.includes('property "plan.legacyCode" does not exist'),
      ),
    ).toBe(true);
  });

  it("applies ADS-0007 to URL-nested singleton sub-resources on the same path", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/subscription": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getProjectSubscription",
            summary: "Singleton subscription",
            responses: {
              "200": classified(
                "resource",
                jsonResponse({ $ref: "#/components/schemas/ProjectSubscription" }),
              ),
            },
          },
          patch: {
            operationId: "patchProjectSubscription",
            summary: "Update the singleton subscription",
            requestBody: jsonRequestBody({
              type: "object",
              additionalProperties: false,
              properties: { planId: { type: "string" }, autoRenew: { type: "boolean" } },
            }),
            responses: {
              "200": classified(
                "resource",
                jsonResponse({ $ref: "#/components/schemas/ProjectSubscription" }),
              ),
            },
          },
          put: {
            operationId: "replaceProjectSubscription",
            summary: "Replace the singleton subscription",
            requestBody: jsonRequestBody({
              type: "object",
              properties: { planId: { type: "string" }, autoRenew: { type: "boolean" } },
            }),
            responses: {
              "200": classified(
                "resource",
                jsonResponse({ $ref: "#/components/schemas/ProjectSubscription" }),
              ),
            },
          },
        },
        "/v1/subscriptions/{subscriptionId}/usage": {
          parameters: [pathParam("subscriptionId")],
          get: {
            operationId: "getSubscriptionUsage",
            summary: "Computed usage singleton",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/SubscriptionUsage" }) },
          },
          patch: {
            operationId: "patchSubscriptionUsage",
            summary: "PATCH with type drift and a readOnly input",
            requestBody: jsonRequestBody({
              type: "object",
              additionalProperties: false,
              properties: {
                alertThreshold: { type: "string" },
                totalMessages: { type: "integer" },
              },
            }),
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/SubscriptionUsage" }) },
          },
          put: {
            operationId: "replaceSubscriptionUsage",
            summary: "PUT returning a drifted representation",
            requestBody: jsonRequestBody({
              type: "object",
              properties: { alertThreshold: { type: "integer" } },
            }),
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["totalMessages", "alertThreshold"],
                properties: {
                  totalMessages: { type: "integer" },
                  alertThreshold: { type: "integer" },
                  legacyTotal: { type: "integer" },
                },
              }),
            },
          },
        },
      },
      components: {
        schemas: {
          ProjectSubscription: {
            "x-photon-resource": { type: "projects.subscription" },
            type: "object",
            required: ["planId", "autoRenew"],
            properties: {
              planId: { type: "string" },
              autoRenew: { type: "boolean" },
              updatedAt: { type: "string", format: "date-time", readOnly: true },
            },
          },
          SubscriptionUsage: {
            type: "object",
            required: ["totalMessages", "alertThreshold"],
            properties: {
              totalMessages: { type: "integer", readOnly: true },
              alertThreshold: { type: "integer" },
            },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc);
    const messages = ads0007Problems(report).map((p) => `${p.ruleId} ${p.message}`);
    expect(messages.filter((m) => m.includes("/v1/projects/{projectId}/subscription"))).toEqual([]);
    expect(
      messages.some(
        (m) =>
          m.includes("ads-0007-mutation-input-symmetry") &&
          m.includes('PATCH "/v1/subscriptions/{subscriptionId}/usage"') &&
          m.includes('"alertThreshold"'),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.includes("ads-0007-mutation-input-symmetry") &&
          m.includes('PATCH "/v1/subscriptions/{subscriptionId}/usage"') &&
          m.includes('"totalMessages" is marked readOnly'),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.includes("ads-0007-response-representation-consistency") &&
          m.includes('PUT "/v1/subscriptions/{subscriptionId}/usage"') &&
          m.includes("legacyTotal"),
      ),
    ).toBe(true);
  });

  it("rejects embedded resources written through owned value objects, nullable unions, and arrays", async () => {
    const settingsWithPlan = {
      type: "object",
      additionalProperties: false,
      properties: {
        timezone: { type: "string" },
        defaultPlan: { $ref: "#/components/schemas/Plan" },
      },
    };
    const nullablePlan = {
      anyOf: [{ $ref: "#/components/schemas/PlanSummary" }, { type: "null" }],
    };
    const addons = { type: "array", items: { $ref: "#/components/schemas/Addon" } };
    const doc = baseOpenApi({
      paths: {
        "/v1/subscriptions": {
          post: {
            operationId: "createSubscription",
            summary: "Writes an embedded plan nested in an owned value object",
            requestBody: jsonRequestBody({
              type: "object",
              properties: { planId: { type: "string" }, settings: settingsWithPlan },
            }),
            responses: { "201": jsonResponse({ $ref: "#/components/schemas/Subscription" }) },
          },
        },
        "/v1/subscriptions/{subscriptionId}": {
          parameters: [pathParam("subscriptionId")],
          get: {
            operationId: "getSubscription",
            summary: "Subscription canonical GET",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/Subscription" }) },
          },
          patch: {
            operationId: "patchSubscription",
            summary: "Writes a nullable embedded plan slice",
            requestBody: jsonRequestBody({
              type: "object",
              additionalProperties: false,
              properties: {
                previousPlan: nullablePlan,
                settings: {
                  type: "object",
                  additionalProperties: false,
                  properties: { timezone: { type: "string" } },
                },
              },
            }),
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/Subscription" }) },
          },
          put: {
            operationId: "replaceSubscription",
            summary: "Writes an array of embedded add-ons",
            requestBody: jsonRequestBody({
              type: "object",
              properties: { planId: { type: "string" }, addons },
            }),
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/Subscription" }) },
          },
        },
      },
      components: {
        schemas: {
          Plan: {
            "x-photon-resource": { type: "billing.plan" },
            type: "object",
            required: ["id"],
            properties: { id: { type: "string" }, name: { type: "string" } },
          },
          PlanSummary: {
            "x-photon-resource": { role: "slice", canonical: "#/components/schemas/Plan" },
            type: "object",
            required: ["id"],
            properties: { id: { type: "string" } },
          },
          Addon: {
            "x-photon-resource": { type: "billing.addon" },
            type: "object",
            required: ["id"],
            properties: { id: { type: "string" } },
          },
          Subscription: {
            "x-photon-resource": { type: "billing.subscription" },
            type: "object",
            required: ["id", "planId", "settings"],
            properties: {
              id: { type: "string", readOnly: true },
              planId: { type: "string" },
              settings: settingsWithPlan,
              previousPlan: nullablePlan,
              addons,
            },
          },
          CreateSubscriptionRequest: {
            "x-photon-resource": { role: "create", canonical: "#/components/schemas/Subscription" },
            type: "object",
            properties: { planId: { type: "string" }, settings: settingsWithPlan },
          },
          PatchSubscriptionRequest: {
            "x-photon-resource": { role: "patch", canonical: "#/components/schemas/Subscription" },
            type: "object",
            additionalProperties: false,
            properties: { previousPlan: nullablePlan },
          },
          ReplaceSubscriptionRequest: {
            "x-photon-resource": {
              role: "replace",
              canonical: "#/components/schemas/Subscription",
            },
            type: "object",
            properties: { planId: { type: "string" }, addons },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc);
    const embedded = "embeds a canonical resource or slice";
    const mutMsgs = ads0007ProblemsFor(report, "ads-0007-mutation-input-symmetry").map(
      (p) => p.message,
    );
    const derivMsgs = ads0007ProblemsFor(report, "ads-0007-derived-schema-compatibility").map(
      (p) => p.message,
    );
    const hasMut = (prefix: string, field: string) =>
      mutMsgs.some((m) => m.startsWith(prefix) && m.includes(`"${field}" ${embedded}`));
    const hasDerived = (schemaName: string, field: string) =>
      derivMsgs.some(
        (m) => m.includes(`"${schemaName}"`) && m.includes(`property "${field}" ${embedded}`),
      );

    expect(hasMut('POST "/v1/subscriptions"', "settings.defaultPlan")).toBe(true);
    expect(hasMut('PATCH "/v1/subscriptions/{subscriptionId}"', "previousPlan")).toBe(true);
    expect(hasMut('PUT "/v1/subscriptions/{subscriptionId}"', "addons")).toBe(true);
    expect(hasDerived("CreateSubscriptionRequest", "settings.defaultPlan")).toBe(true);
    expect(hasDerived("PatchSubscriptionRequest", "previousPlan")).toBe(true);
    expect(hasDerived("ReplaceSubscriptionRequest", "addons")).toBe(true);
    expect(
      [...mutMsgs, ...derivMsgs].some((m) => m.includes("timezone") || m.includes("planId")),
    ).toBe(false);
  });

  it("rejects polymorphic string | resource expand unions", async () => {
    const configPath = await writeRedoclyConfig({
      "photon-ads/ads-0007-no-polymorphic-expand": {
        severity: "error",
        ignore: [{ schema: "LegacyExpand", reason: "Kept for compatibility" }],
      },
    });
    const planRef = { $ref: "#/components/schemas/Plan" };
    const doc = baseOpenApi({
      paths: {
        "/v1/invoices": {
          post: {
            operationId: "createInvoice",
            summary: "Inline expand union in a request body",
            requestBody: jsonRequestBody({
              type: "object",
              properties: { plan: { oneOf: [{ type: "string" }, planRef] } },
            }),
            responses: {
              "201": jsonResponse({ type: "object", properties: { id: { type: "string" } } }),
            },
          },
        },
      },
      components: {
        schemas: {
          Plan: {
            "x-photon-resource": { type: "billing.plan" },
            type: "object",
            required: ["id"],
            properties: { id: { type: "string" } },
          },
          PlanSummary: {
            "x-photon-resource": { role: "slice", canonical: "#/components/schemas/Plan" },
            type: "object",
            properties: { id: { type: "string" } },
          },
          PlanId: { type: "string" },
          PlainObject: { type: "object", properties: { id: { type: "string" } } },
          Expansions: {
            type: "object",
            properties: {
              planId: { type: "string" },
              plan: planRef,
              stringOrPlan: { oneOf: [{ type: "string" }, planRef] },
              stringOrSliceOrNull: {
                anyOf: [
                  { type: "string" },
                  { $ref: "#/components/schemas/PlanSummary" },
                  { type: "null" },
                ],
              },
              arrayUnion: {
                oneOf: [
                  { type: "array", items: { type: "string" } },
                  { type: "array", items: planRef },
                ],
              },
              unionItems: { type: "array", items: { anyOf: [{ type: "string" }, planRef] } },
              refStringOrPlan: { oneOf: [{ $ref: "#/components/schemas/PlanId" }, planRef] },
              nullableString: { anyOf: [{ type: "string" }, { type: "null" }] },
              stringOrPlain: {
                oneOf: [{ type: "string" }, { $ref: "#/components/schemas/PlainObject" }],
              },
            },
          },
          LegacyExpand: {
            type: "object",
            properties: { plan: { oneOf: [{ type: "string" }, planRef] } },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc, configPath);
    const pointers = ads0007ProblemsFor(report, "ads-0007-no-polymorphic-expand")
      .map((p) => p.location?.[0]?.pointer ?? "")
      .sort();
    expect(pointers).toEqual(
      [
        "#/components/schemas/Expansions/properties/arrayUnion/oneOf",
        "#/components/schemas/Expansions/properties/refStringOrPlan/oneOf",
        "#/components/schemas/Expansions/properties/stringOrPlan/oneOf",
        "#/components/schemas/Expansions/properties/stringOrSliceOrNull/anyOf",
        "#/components/schemas/Expansions/properties/unionItems/items/anyOf",
        "#/paths/~1v1~1invoices/post/requestBody/content/application~1json/schema/properties/plan/oneOf",
      ].sort(),
    );
    expect(
      ads0007ProblemsFor(report, "ads-0007-no-polymorphic-expand").every((p) =>
        p.message.includes('flat "<resource>Id" string field'),
      ),
    ).toBe(true);
  });

  it("requires nested slices to target the canonical resource the parent embeds", async () => {
    const listOf = (schemaName: string) =>
      jsonResponse({
        type: "object",
        required: ["items"],
        properties: {
          items: { type: "array", items: { $ref: `#/components/schemas/${schemaName}` } },
        },
      });
    const petVariant = (kind: string, timestampsRequired: boolean) => ({
      type: "object",
      required: timestampsRequired ? ["id", "kind", "createdAt", "updatedAt"] : ["id", "kind"],
      properties: {
        id: { type: "string" },
        kind: { type: "string", const: kind },
        createdAt: { type: "string", format: "date-time" },
        updatedAt: { type: "string", format: "date-time" },
      },
    });
    const doc = baseOpenApi({
      paths: {
        "/v1/subscriptions": {
          get: {
            operationId: "listSubscriptions",
            summary: "List items narrow plan to a plan slice",
            responses: { "200": listOf("SubscriptionSummary") },
          },
        },
        "/v1/accounts/{accountId}/subscriptions": {
          parameters: [pathParam("accountId")],
          get: {
            operationId: "listAccountSubscriptions",
            summary: "List items narrow plan to an invoice slice",
            responses: { "200": listOf("SubscriptionInvoiceSummary") },
          },
        },
        "/v1/subscriptions/{subscriptionId}": {
          parameters: [pathParam("subscriptionId")],
          get: {
            operationId: "getSubscription",
            summary: "Subscription canonical GET",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/Subscription" }) },
          },
        },
        "/v1/pets": {
          get: {
            operationId: "listPets",
            summary: "Polymorphic snapshots",
            responses: { "200": listOf("PetSnapshot") },
          },
        },
        "/v1/pets/{petId}": {
          parameters: [pathParam("petId")],
          get: {
            operationId: "getPet",
            summary: "Polymorphic canonical",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/PetRecord" }) },
          },
        },
      },
      components: {
        schemas: {
          Plan: {
            "x-photon-resource": { type: "billing.plan" },
            type: "object",
            required: ["id", "name"],
            properties: { id: { type: "string" }, name: { type: "string" } },
          },
          PlanSummary: {
            "x-photon-resource": { role: "slice", canonical: "#/components/schemas/Plan" },
            type: "object",
            required: ["id"],
            properties: { id: { type: "string" } },
          },
          CreatePlanRequest: {
            "x-photon-resource": { role: "create", canonical: "#/components/schemas/Plan" },
            type: "object",
            properties: { name: { type: "string" } },
          },
          Invoice: {
            "x-photon-resource": { type: "billing.invoice" },
            type: "object",
            required: ["id"],
            properties: { id: { type: "string" }, total: { type: "integer" } },
          },
          InvoiceSummary: {
            "x-photon-resource": { role: "slice", canonical: "#/components/schemas/Invoice" },
            type: "object",
            properties: { id: { type: "string" } },
          },
          Cat: {
            "x-photon-resource": { type: "pets.cat" },
            type: "object",
            required: ["id", "lives"],
            properties: { id: { type: "string" }, lives: { type: "integer" } },
          },
          Dog: {
            "x-photon-resource": { type: "pets.dog" },
            type: "object",
            required: ["id", "breed"],
            properties: { id: { type: "string" }, breed: { type: "string" } },
          },
          CatSummary: {
            "x-photon-resource": { role: "slice", canonical: "#/components/schemas/Cat" },
            type: "object",
            properties: { id: { type: "string" } },
          },
          Subscription: {
            "x-photon-resource": { type: "billing.subscription" },
            type: "object",
            required: ["id", "plan", "companion"],
            properties: {
              id: { type: "string" },
              plan: { $ref: "#/components/schemas/Plan" },
              billingProfile: { type: "object", properties: { name: { type: "string" } } },
              companion: {
                oneOf: [{ $ref: "#/components/schemas/Cat" }, { $ref: "#/components/schemas/Dog" }],
              },
            },
          },
          SubscriptionSummary: {
            "x-photon-resource": {
              role: "slice",
              canonical: "#/components/schemas/Subscription",
            },
            type: "object",
            properties: {
              id: { type: "string" },
              plan: { $ref: "#/components/schemas/PlanSummary" },
              companion: { $ref: "#/components/schemas/CatSummary" },
            },
          },
          SubscriptionInvoiceSummary: {
            "x-photon-resource": {
              role: "slice",
              canonical: "#/components/schemas/Subscription",
            },
            type: "object",
            properties: {
              id: { type: "string" },
              plan: { $ref: "#/components/schemas/InvoiceSummary" },
            },
          },
          SubscriptionInputSummary: {
            "x-photon-resource": {
              role: "slice",
              canonical: "#/components/schemas/Subscription",
            },
            type: "object",
            properties: {
              plan: { $ref: "#/components/schemas/CreatePlanRequest" },
              billingProfile: { $ref: "#/components/schemas/CreatePlanRequest" },
            },
          },
          PetRecord: {
            "x-photon-resource": { type: "pets.pet" },
            oneOf: [petVariant("cat", true), petVariant("dog", true)],
          },
          PetSnapshot: {
            "x-photon-resource": { role: "slice", canonical: "#/components/schemas/PetRecord" },
            oneOf: [petVariant("cat", false), petVariant("dog", false)],
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc);
    const sliceMsgs = ads0007ProblemsFor(report, "ads-0007-collection-slice-subset").map(
      (p) => p.message,
    );
    const derivMsgs = ads0007ProblemsFor(report, "ads-0007-derived-schema-compatibility").map(
      (p) => p.message,
    );
    const derivedFor = (schemaName: string) =>
      derivMsgs.filter((m) => m.includes(`"${schemaName}"`));
    const wrongTarget = 'property "plan" embeds canonical resource "Invoice"';

    expect(derivedFor("SubscriptionSummary")).toEqual([]);
    expect(derivedFor("PetSnapshot")).toEqual([]);
    expect(derivedFor("SubscriptionInvoiceSummary").some((m) => m.includes(wrongTarget))).toBe(
      true,
    );
    expect(
      derivedFor("SubscriptionInputSummary").some((m) =>
        m.includes('property "plan" embeds a "create" input schema of "Plan"'),
      ),
    ).toBe(true);
    expect(
      derivedFor("SubscriptionInputSummary").some((m) =>
        m.includes('property "billingProfile" embeds a "create" input schema of "Plan"'),
      ),
    ).toBe(true);
    expect(sliceMsgs.filter((m) => m.includes('"/v1/subscriptions"'))).toEqual([]);
    expect(sliceMsgs.filter((m) => m.includes('"/v1/pets"'))).toEqual([]);
    expect(
      sliceMsgs.some(
        (m) => m.includes('"/v1/accounts/{accountId}/subscriptions"') && m.includes(wrongTarget),
      ),
    ).toBe(true);
  });

  it("enforces ads-0007-canonical-resource-annotated for valid canonical resources, singletons, operations, and exemptions", async () => {
    const doc = baseOpenApi({
      paths: {
        // 1. Addressable single resource with canonical component $ref
        "/v1/projects/{projectId}": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getProject",
            summary: "Get project",
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/Project" }),
              "404": { description: "Not found" },
            },
          },
        },
        // 2. Mutable singletons with PATCH, PUT, DELETE (including array-bearing singleton)
        "/v1/projects/{projectId}/agent-profile": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getAgentProfile",
            summary: "Get agent profile",
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/AgentProfile" }),
              "404": { description: "Not found" },
            },
          },
          patch: {
            operationId: "patchAgentProfile",
            summary: "Patch agent profile",
            requestBody: jsonRequestBody({
              type: "object",
              additionalProperties: false,
              properties: { displayName: { type: "string" } },
            }),
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/AgentProfile" }),
            },
          },
        },
        "/v1/projects/{projectId}/settings": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getProjectSettings",
            summary: "Get project settings",
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/ProjectSettings" }),
            },
          },
          put: {
            operationId: "putProjectSettings",
            summary: "Replace project settings",
            requestBody: jsonRequestBody({
              type: "object",
              required: ["allowedOrigins"],
              properties: { allowedOrigins: { type: "array", items: { type: "string" } } },
            }),
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/ProjectSettings" }),
            },
          },
        },
        "/v1/projects/{projectId}/connection": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getProjectConnection",
            summary: "Get project connection",
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/ProjectConnection" }),
            },
          },
          delete: {
            operationId: "deleteProjectConnection",
            summary: "Delete project connection",
            responses: { "204": { description: "Deleted" } },
          },
        },
        // 3. Per-service Operation canonical resource (oneOf component with x-photon-resource)
        "/v1/projects/{projectId}/billing/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getBillingOperation",
            summary: "Get billing operation",
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/BillingOperation" }),
              "404": { description: "Not found" },
            },
          },
        },
        // 4. Polymorphic oneOf / anyOf union of canonical component $refs
        "/v1/pets/{petId}": {
          parameters: [pathParam("petId")],
          get: {
            operationId: "getPet",
            summary: "Get pet",
            responses: {
              "200": jsonResponse({
                oneOf: [{ $ref: "#/components/schemas/Cat" }, { $ref: "#/components/schemas/Dog" }],
                discriminator: { propertyName: "kind" },
              }),
            },
          },
        },
        "/v1/animals/{animalId}": {
          parameters: [pathParam("animalId")],
          get: {
            operationId: "getAnimal",
            summary: "Get animal",
            responses: {
              "200": jsonResponse({
                anyOf: [{ $ref: "#/components/schemas/Cat" }, { $ref: "#/components/schemas/Dog" }],
              }),
            },
          },
        },
        // 4b. Single-element allOf wrapper and OAS 3.1 component $ref with x-photon-resource sibling
        "/v1/wrapped/{wrappedId}": {
          parameters: [pathParam("wrappedId")],
          get: {
            operationId: "getWrapped",
            summary: "Single-element allOf $ref wrapper",
            responses: {
              "200": jsonResponse({
                allOf: [{ $ref: "#/components/schemas/Project" }],
              }),
            },
          },
        },
        "/v1/aliases/{aliasId}": {
          parameters: [pathParam("aliasId")],
          get: {
            operationId: "getAlias",
            summary: "Local component schema with $ref and x-photon-resource sibling",
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/ProjectAlias" }),
            },
          },
        },
        // 5. Exemptions: collections (standard items & named array, even with DELETE), non-JSON, read-only static, utility segment
        "/v1/projects": {
          get: {
            operationId: "listProjects",
            summary: "List projects",
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/ProjectList" }),
            },
          },
          delete: {
            operationId: "purgeProjects",
            summary: "Purge projects",
            responses: { "204": { description: "Purged" } },
          },
        },
        "/v1/projects/{projectId}/webhooks": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "listWebhooks",
            summary: "List webhooks",
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/NamedWebhookList" }),
            },
          },
          delete: {
            operationId: "clearWebhooks",
            summary: "Clear webhooks",
            responses: { "204": { description: "Cleared" } },
          },
        },
        "/v1/projects/{projectId}/exports/{exportId}": {
          parameters: [pathParam("projectId"), pathParam("exportId")],
          get: {
            operationId: "downloadExport",
            summary: "Download binary export",
            responses: {
              "200": {
                description: "PDF binary",
                content: {
                  "application/pdf": { schema: { type: "string", format: "binary" } },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/usage": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getProjectUsage",
            summary: "Read-only usage summary",
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/UnannotatedUsage" }),
            },
          },
        },
        "/v1/projects/{projectId}/count": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getProjectCount",
            summary: "Read-only count",
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["count"],
                properties: { count: { type: "integer" } },
              }),
            },
          },
        },
        "/v1/projects/{projectId}/status": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getProjectStatus",
            summary: "Utility status segment",
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/UnannotatedUsage" }),
            },
          },
          patch: {
            operationId: "patchProjectStatus",
            summary: "Patch utility status segment",
            requestBody: jsonRequestBody({
              type: "object",
              additionalProperties: false,
              properties: { totalCents: { type: "integer" } },
            }),
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/UnannotatedUsage" }),
            },
          },
        },
      },
      components: {
        schemas: {
          ProjectBase: {
            type: "object",
            required: ["id", "name"],
            properties: { id: { type: "string", readOnly: true }, name: { type: "string" } },
          },
          ProjectAlias: {
            $ref: "#/components/schemas/ProjectBase",
            "x-photon-resource": { type: "projects.alias" },
          },
          Project: {
            "x-photon-resource": { type: "projects.project" },
            type: "object",
            required: ["id", "name"],
            properties: { id: { type: "string", readOnly: true }, name: { type: "string" } },
          },
          AgentProfile: {
            "x-photon-resource": { type: "projects.agent-profile" },
            type: "object",
            required: ["projectId", "displayName"],
            properties: {
              projectId: { type: "string", readOnly: true },
              displayName: { type: "string" },
            },
          },
          ProjectSettings: {
            "x-photon-resource": { type: "projects.settings" },
            type: "object",
            required: ["projectId", "allowedOrigins"],
            properties: {
              projectId: { type: "string", readOnly: true },
              allowedOrigins: { type: "array", items: { type: "string" } },
            },
          },
          ProjectConnection: {
            "x-photon-resource": { type: "projects.connection" },
            type: "object",
            required: ["provider"],
            properties: { provider: { type: "string" } },
          },
          BillingOperation: {
            "x-photon-resource": { type: "billing.operation" },
            oneOf: [
              {
                type: "object",
                required: [
                  "id",
                  "type",
                  "status",
                  "createdAt",
                  "updatedAt",
                  "completedAt",
                  "response",
                  "error",
                ],
                properties: {
                  id: { type: "string", readOnly: true },
                  type: { type: "string", const: "billing.checkout" },
                  status: { type: "string", const: "pending" },
                  createdAt: { type: "string", format: "date-time" },
                  updatedAt: { type: "string", format: "date-time" },
                  completedAt: { type: "null" },
                  response: { type: "null" },
                  error: { type: "null" },
                },
              },
              {
                type: "object",
                required: [
                  "id",
                  "type",
                  "status",
                  "createdAt",
                  "updatedAt",
                  "completedAt",
                  "response",
                  "error",
                ],
                properties: {
                  id: { type: "string", readOnly: true },
                  type: { type: "string", const: "billing.checkout" },
                  status: { type: "string", const: "succeeded" },
                  createdAt: { type: "string", format: "date-time" },
                  updatedAt: { type: "string", format: "date-time" },
                  completedAt: { type: "string", format: "date-time" },
                  response: { type: "object", properties: { invoiceId: { type: "string" } } },
                  error: { type: "null" },
                },
              },
            ],
          },
          Cat: {
            "x-photon-resource": { type: "pets.cat" },
            type: "object",
            required: ["id", "kind"],
            properties: { id: { type: "string" }, kind: { type: "string", const: "cat" } },
          },
          Dog: {
            "x-photon-resource": { type: "pets.dog" },
            type: "object",
            required: ["id", "kind"],
            properties: { id: { type: "string" }, kind: { type: "string", const: "dog" } },
          },
          ProjectList: {
            type: "object",
            required: ["items"],
            properties: {
              items: { type: "array", items: { $ref: "#/components/schemas/Project" } },
              nextPageToken: { type: "string", minLength: 1 },
            },
          },
          NamedWebhookList: {
            type: "object",
            required: ["webhooks"],
            properties: {
              webhooks: {
                type: "array",
                items: { type: "object", properties: { url: { type: "string" } } },
              },
            },
          },
          UnannotatedUsage: {
            type: "object",
            required: ["totalCents"],
            properties: { totalCents: { type: "integer" } },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc);
    const canonicalErrors = ads0007Problems(report).filter(
      (p) => p.ruleId === "photon-ads/ads-0007-canonical-resource-annotated",
    );
    expect(canonicalErrors).toEqual([]);
  });

  it("rejects unannotated components, inline schemas, derived roles, and partial unions in ads-0007-canonical-resource-annotated", async () => {
    const doc = baseOpenApi({
      paths: {
        // 1. Unannotated component on param-ending GET 200
        "/v1/projects/{projectId}": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getUnannotatedProject",
            summary: "Unannotated item",
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/UnannotatedProject" }),
            },
          },
        },
        // 2. Unannotated components on mutable singletons (PATCH, PUT, DELETE, including array-bearing singleton without id)
        "/v1/organizations/{organizationId}/sso": {
          parameters: [pathParam("organizationId")],
          get: {
            operationId: "getSso",
            summary: "Unannotated mutable singleton with array field",
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/UnannotatedSso" }),
            },
          },
          patch: {
            operationId: "patchSso",
            summary: "Patch SSO",
            requestBody: jsonRequestBody({
              type: "object",
              additionalProperties: false,
              properties: { enforced: { type: "boolean" } },
            }),
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/UnannotatedSso" }),
            },
          },
        },
        "/v1/projects/{projectId}/profile-sharing": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getProfileSharing",
            summary: "Unannotated PUT mutable singleton",
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/UnannotatedProject" }),
            },
          },
          put: {
            operationId: "putProfileSharing",
            summary: "Put profile sharing",
            requestBody: jsonRequestBody({
              type: "object",
              properties: { enabled: { type: "boolean" } },
            }),
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/UnannotatedProject" }),
            },
          },
        },
        "/v1/projects/{projectId}/connection": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getUnannotatedConnection",
            summary: "Unannotated DELETE mutable singleton",
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/UnannotatedProject" }),
            },
          },
          delete: {
            operationId: "deleteUnannotatedConnection",
            summary: "Delete connection",
            responses: { "204": { description: "Deleted" } },
          },
        },
        // 2b. $ref with constraining sibling and $ref carrying x-photon-resource on usage site instead of target component
        "/v1/constrained-ref/{itemId}": {
          parameters: [pathParam("itemId")],
          get: {
            operationId: "getConstrainedRef",
            summary: "$ref with constraining sibling",
            responses: {
              "200": jsonResponse({
                $ref: "#/components/schemas/CanonicalItem",
                properties: { extra: { type: "string" } },
              }),
            },
          },
        },
        "/v1/sibling-ext/{itemId}": {
          parameters: [pathParam("itemId")],
          get: {
            operationId: "getSiblingExtRef",
            summary: "x-photon-resource placed on $ref instead of target component",
            responses: {
              "200": jsonResponse({
                $ref: "#/components/schemas/UnannotatedProject",
                "x-photon-resource": { type: "projects.misplaced" },
              }),
            },
          },
        },
        // 3. Inline anonymous object WITHOUT x-photon-resource
        "/v1/events/{eventType}": {
          parameters: [pathParam("eventType")],
          get: {
            operationId: "getInlineEvent",
            summary: "Inline object",
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["eventType"],
                properties: { eventType: { type: "string" } },
              }),
            },
          },
        },
        // 4. Inline anonymous object WITH inline x-photon-resource (still rejected)
        "/v1/badges/{badgeId}": {
          parameters: [pathParam("badgeId")],
          get: {
            operationId: "getInlineAnnotatedBadge",
            summary: "Inline object with inline x-photon-resource",
            responses: {
              "200": jsonResponse({
                "x-photon-resource": { type: "badges.badge" },
                type: "object",
                required: ["id"],
                properties: { id: { type: "string" } },
              }),
            },
          },
        },
        // 5. Derived roles returned on single-resource GET 200 (slice, create, patch, replace)
        "/v1/slices/{sliceId}": {
          parameters: [pathParam("sliceId")],
          get: {
            operationId: "getSlice",
            summary: "Returns slice role",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/CanonicalSlice" }) },
          },
        },
        "/v1/creates/{createId}": {
          parameters: [pathParam("createId")],
          get: {
            operationId: "getCreate",
            summary: "Returns create role",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/CanonicalCreate" }) },
          },
        },
        "/v1/patches/{patchId}": {
          parameters: [pathParam("patchId")],
          get: {
            operationId: "getPatch",
            summary: "Returns patch role",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/CanonicalPatch" }) },
          },
        },
        "/v1/replaces/{replaceId}": {
          parameters: [pathParam("replaceId")],
          get: {
            operationId: "getReplace",
            summary: "Returns replace role",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/CanonicalReplace" }) },
          },
        },
        // 6. Polymorphic union with one unannotated component and one inline branch
        "/v1/pets/{petId}": {
          parameters: [pathParam("petId")],
          get: {
            operationId: "getBadPetUnion",
            summary: "Union with unannotated component and inline object",
            responses: {
              "200": jsonResponse({
                oneOf: [
                  { $ref: "#/components/schemas/CanonicalItem" },
                  { $ref: "#/components/schemas/UnannotatedProject" },
                  { type: "object", properties: { id: { type: "string" } } },
                ],
              }),
            },
          },
        },
        // 7. Response $ref and PathItem $ref report at root-document usage locations
        "/v1/items/{itemId}": {
          parameters: [pathParam("itemId")],
          get: {
            operationId: "getItemViaRespRef",
            summary: "Response $ref",
            responses: {
              "200": { $ref: "#/components/responses/UnannotatedItemResponse" },
            },
          },
        },
        "/v1/widgets/{widgetId}": {
          $ref: "#/components/pathItems/WidgetPathItem",
        },
        // 8. Malformed x-photon-resource.type and mixed type+role: NO duplicate error from canonical rule
        "/v1/bad-formats/{badFormatId}": {
          parameters: [pathParam("badFormatId")],
          get: {
            operationId: "getBadFormat",
            summary: "Invalid canonical type format",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/BadFormatType" }) },
          },
        },
        "/v1/mixed-forms/{mixedFormId}": {
          parameters: [pathParam("mixedFormId")],
          get: {
            operationId: "getMixedForm",
            summary: "Mixed type and role",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/MixedTypeRole" }) },
          },
        },
      },
      components: {
        pathItems: {
          WidgetPathItem: {
            parameters: [pathParam("widgetId")],
            get: {
              operationId: "getWidgetViaPathRef",
              summary: "Widget via pathItem $ref",
              responses: {
                "200": jsonResponse({ $ref: "#/components/schemas/UnannotatedProject" }),
              },
            },
          },
        },
        responses: {
          UnannotatedItemResponse: jsonResponse({
            $ref: "#/components/schemas/UnannotatedProject",
          }),
        },
        schemas: {
          CanonicalItem: {
            "x-photon-resource": { type: "items.item" },
            type: "object",
            required: ["id", "name"],
            properties: {
              id: { type: "string", readOnly: true },
              name: { type: "string" },
            },
          },
          CanonicalSlice: {
            "x-photon-resource": { role: "slice", canonical: "#/components/schemas/CanonicalItem" },
            type: "object",
            required: ["id"],
            properties: { id: { type: "string", readOnly: true } },
          },
          CanonicalCreate: {
            "x-photon-resource": {
              role: "create",
              canonical: "#/components/schemas/CanonicalItem",
            },
            type: "object",
            required: ["name"],
            properties: { name: { type: "string" } },
          },
          CanonicalPatch: {
            "x-photon-resource": { role: "patch", canonical: "#/components/schemas/CanonicalItem" },
            type: "object",
            additionalProperties: false,
            properties: { name: { type: "string" } },
          },
          CanonicalReplace: {
            "x-photon-resource": {
              role: "replace",
              canonical: "#/components/schemas/CanonicalItem",
            },
            type: "object",
            required: ["name"],
            properties: { name: { type: "string" } },
          },
          UnannotatedProject: {
            type: "object",
            required: ["id"],
            properties: { id: { type: "string" } },
          },
          UnannotatedSso: {
            type: "object",
            required: ["organizationId", "enforced", "domains"],
            properties: {
              organizationId: { type: "string" },
              enforced: { type: "boolean" },
              domains: { type: "array", items: { type: "string" } },
            },
          },
          BadFormatType: {
            "x-photon-resource": { type: "Invalid_Format" },
            type: "object",
            required: ["id"],
            properties: { id: { type: "string" } },
          },
          MixedTypeRole: {
            "x-photon-resource": {
              type: "items.mixed",
              role: "slice",
              canonical: "#/components/schemas/CanonicalItem",
            },
            type: "object",
            required: ["id"],
            properties: { id: { type: "string" } },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc);
    const canonicalProblems = ads0007Problems(report).filter(
      (p) => p.ruleId === "photon-ads/ads-0007-canonical-resource-annotated",
    );
    const annotationProblems = ads0007Problems(report).filter(
      (p) => p.ruleId === "photon-ads/ads-0007-resource-annotation-valid",
    );
    const messages = canonicalProblems.map((p) => p.message);

    // Expect missing-annotation errors on param item, mutable singleton (with array), response $ref, pathItem $ref
    expect(
      messages.some(
        (m) => m.includes('GET "/v1/projects/{projectId}"') && m.includes('"UnannotatedProject"'),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.includes('GET "/v1/organizations/{organizationId}/sso"') &&
          m.includes('"UnannotatedSso"'),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.includes('GET "/v1/projects/{projectId}/profile-sharing"') &&
          m.includes('"UnannotatedProject"'),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.includes('GET "/v1/projects/{projectId}/connection"') &&
          m.includes('"UnannotatedProject"'),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.includes('GET "/v1/constrained-ref/{itemId}"') && m.includes("rather than an inline"),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) => m.includes('GET "/v1/sibling-ext/{itemId}"') && m.includes('"UnannotatedProject"'),
      ),
    ).toBe(true);

    // Inline anonymous schemas (both without and with inline x-photon-resource)
    expect(
      messages.some(
        (m) => m.includes('GET "/v1/events/{eventType}"') && m.includes("rather than an inline"),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) => m.includes('GET "/v1/badges/{badgeId}"') && m.includes("rather than an inline"),
      ),
    ).toBe(true);

    // Derived roles rejected
    for (const [path, role] of [
      ["/v1/slices/{sliceId}", "slice"],
      ["/v1/creates/{createId}", "create"],
      ["/v1/patches/{patchId}", "patch"],
      ["/v1/replaces/{replaceId}", "replace"],
    ] as const) {
      expect(
        messages.some((m) => m.includes(`GET "${path}"`) && m.includes(`role" "${role}"`)),
        `expected derived role "${role}" error on ${path}`,
      ).toBe(true);
    }

    // Union branch errors
    expect(
      messages.some(
        (m) =>
          m.includes('GET "/v1/pets/{petId}"') &&
          m.includes('"oneOf" branch component schema "UnannotatedProject"'),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.includes('GET "/v1/pets/{petId}"') &&
          m.includes('"oneOf" branch 2') &&
          m.includes("rather than an inline"),
      ),
    ).toBe(true);

    // Response $ref and PathItem $ref report at root-document usage locations
    const respRefProblem = canonicalProblems.find((p) =>
      p.message.includes('GET "/v1/items/{itemId}"'),
    );
    expect(respRefProblem?.location?.[0]?.pointer).toBe("#/paths/~1v1~1items~1{itemId}/get");
    const pathRefProblem = canonicalProblems.find((p) =>
      p.message.includes('GET "/v1/widgets/{widgetId}"'),
    );
    expect(pathRefProblem?.location?.[0]?.pointer).toBe("#/paths/~1v1~1widgets~1{widgetId}");

    // No duplicate diagnostics when x-photon-resource.type has invalid format or combines with role
    expect(messages.some((m) => m.includes("/v1/bad-formats/{badFormatId}"))).toBe(false);
    expect(messages.some((m) => m.includes("/v1/mixed-forms/{mixedFormId}"))).toBe(false);
    expect(
      annotationProblems.some((p) => p.message.includes('Component schema "BadFormatType"')),
    ).toBe(true);
    expect(
      annotationProblems.some((p) => p.message.includes('Component schema "MixedTypeRole"')),
    ).toBe(true);
  });

  it("honors path, path+method, and schema ignore waivers on ads-0007-canonical-resource-annotated", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/waived-path/{itemId}": {
          parameters: [pathParam("itemId")],
          get: {
            operationId: "getWaivedPath",
            summary: "Waived by path",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/PlainItem" }) },
          },
        },
        "/v1/waived-method/{itemId}": {
          parameters: [pathParam("itemId")],
          get: {
            operationId: "getWaivedMethod",
            summary: "Waived by path + get",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/PlainItem" }) },
          },
        },
        "/v1/wrong-method/{itemId}": {
          parameters: [pathParam("itemId")],
          get: {
            operationId: "getWrongMethodWaiver",
            summary: "Only patch is waived, not get",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/PlainItem" }) },
          },
        },
        "/v1/waived-schema/{itemId}": {
          parameters: [pathParam("itemId")],
          get: {
            operationId: "getWaivedSchema",
            summary: "Waived by schema",
            responses: { "200": jsonResponse({ $ref: "#/components/schemas/LegacySchema" }) },
          },
        },
        "/v1/waived-union/{petId}": {
          parameters: [pathParam("petId")],
          get: {
            operationId: "getWaivedUnionBranch",
            summary: "Union branch waived by schema",
            responses: {
              "200": jsonResponse({
                oneOf: [
                  { $ref: "#/components/schemas/AnnotatedPet" },
                  { $ref: "#/components/schemas/LegacySchema" },
                ],
              }),
            },
          },
        },
      },
      components: {
        schemas: {
          PlainItem: {
            type: "object",
            required: ["id"],
            properties: { id: { type: "string" } },
          },
          LegacySchema: {
            type: "object",
            required: ["id"],
            properties: { id: { type: "string" } },
          },
          AnnotatedPet: {
            "x-photon-resource": { type: "pets.pet" },
            type: "object",
            required: ["id"],
            properties: { id: { type: "string" } },
          },
        },
      },
    });

    const configPath = await writeRedoclyConfig({
      "photon-ads/ads-0007-canonical-resource-annotated": {
        severity: "error",
        ignore: [
          { path: "/v1/waived-path/{itemId}", reason: "Path waiver" },
          { path: "/v1/waived-method/{itemId}", method: "get", reason: "Path+method waiver" },
          { path: "/v1/wrong-method/{itemId}", method: "patch", reason: "Wrong method waiver" },
          { schema: "LegacySchema", reason: "Schema waiver" },
        ],
      },
    });

    const { report } = await lintOpenApi(doc, configPath);
    const messages = ads0007Problems(report)
      .filter((p) => p.ruleId === "photon-ads/ads-0007-canonical-resource-annotated")
      .map((p) => p.message);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('GET "/v1/wrong-method/{itemId}"');
  });

  it("evaluates collection exemptions per JSON media type and rejects JSON 200 entries missing a schema", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getProjectMultiMedia",
            summary:
              "Returns unannotated resource on application/json alongside a collection media type",
            responses: {
              "200": {
                description: "OK",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/UnannotatedProject" },
                  },
                  "application/vnd.example.list+json": {
                    schema: {
                      type: "object",
                      required: ["items"],
                      properties: {
                        items: {
                          type: "array",
                          items: { $ref: "#/components/schemas/UnannotatedProject" },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        "/v1/example-only/{itemId}": {
          parameters: [pathParam("itemId")],
          get: {
            operationId: "getExampleOnly",
            summary: "Declares application/json with example but no schema",
            responses: {
              "200": {
                description: "OK",
                content: {
                  "application/json": {
                    example: { id: "item_1" },
                  },
                },
              },
            },
          },
        },
        "/v1/empty-json/{itemId}": {
          parameters: [pathParam("itemId")],
          get: {
            operationId: "getEmptyJsonMedia",
            summary: "Declares empty application/json media object",
            responses: {
              "200": {
                description: "OK",
                content: {
                  "application/json": {},
                },
              },
            },
          },
        },
        "/v1/null-schema/{itemId}": {
          parameters: [pathParam("itemId")],
          get: {
            operationId: "getNullSchemaMedia",
            summary: "Declares application/json with null schema",
            responses: {
              "200": {
                description: "OK",
                content: {
                  "application/json": { schema: null },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/config": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getSingletonMissingSchema",
            summary: "Mutable singleton with JSON media type missing schema",
            responses: {
              "200": {
                description: "OK",
                content: {
                  "application/json": {},
                },
              },
            },
          },
          patch: {
            operationId: "patchSingletonConfig",
            summary: "Patch singleton",
            responses: { "204": { description: "No Content" } },
          },
        },
        "/v1/non-json-no-schema/{itemId}": {
          parameters: [pathParam("itemId")],
          get: {
            operationId: "getNonJsonNoSchema",
            summary: "Non-JSON response without schema remains exempt",
            responses: {
              "200": {
                description: "OK",
                content: {
                  "text/plain": {},
                  "application/octet-stream": {},
                },
              },
            },
          },
        },
        "/v1/no-content/{itemId}": {
          parameters: [pathParam("itemId")],
          get: {
            operationId: "getEmpty200",
            summary: "200 with no content object remains exempt",
            responses: {
              "200": { description: "OK" },
            },
          },
        },
      },
      components: {
        schemas: {
          UnannotatedProject: {
            type: "object",
            required: ["id"],
            properties: { id: { type: "string" } },
          },
        },
      },
    });

    const configPath = await writeRedoclyConfig({
      "photon-ads/ads-0007-canonical-resource-annotated": "error",
    });

    const { report } = await lintOpenApi(doc, configPath);
    const messages = ads0007Problems(report)
      .filter((p) => p.ruleId === "photon-ads/ads-0007-canonical-resource-annotated")
      .map((p) => p.message);

    expect(messages).toHaveLength(5);
    expect(
      messages.some(
        (m) =>
          m.includes('GET "/v1/projects/{projectId}" (200 application/json)') &&
          m.includes('"UnannotatedProject"'),
      ),
    ).toBe(true);
    expect(messages.some((m) => m.includes("application/vnd.example.list+json"))).toBe(false);
    expect(
      messages.some(
        (m) =>
          m.includes('GET "/v1/example-only/{itemId}" (200 application/json)') &&
          m.includes("must declare a schema"),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.includes('GET "/v1/empty-json/{itemId}" (200 application/json)') &&
          m.includes("must declare a schema"),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.includes('GET "/v1/null-schema/{itemId}" (200 application/json)') &&
          m.includes("must declare a schema"),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.includes('GET "/v1/projects/{projectId}/config" (200 application/json)') &&
          m.includes("must declare a schema"),
      ),
    ).toBe(true);
  });

  it("enforces canonical annotations on PATCH/PUT singletons with a single array property and on mixed object/string envelopes", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/settings": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getProjectSettings",
            summary: "Mutable singleton returning a single array property",
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/ProjectSettings" }),
            },
          },
          patch: {
            operationId: "patchProjectSettings",
            summary: "Update project settings",
            responses: { "204": { description: "No Content" } },
          },
        },
        "/v1/projects/{projectId}/allowlist": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "getAllowlist",
            summary: "PUT singleton returning an inline single-array object",
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["allowedOrigins"],
                properties: {
                  allowedOrigins: { type: "array", items: { type: "string" } },
                },
              }),
            },
          },
          put: {
            operationId: "putAllowlist",
            summary: "Replace allowlist",
            responses: { "204": { description: "No Content" } },
          },
        },
        "/v1/mixed/{itemId}": {
          parameters: [pathParam("itemId")],
          get: {
            operationId: "getMixedEnvelope",
            summary: "Mixed object/string schema must not be skipped as a collection envelope",
            responses: {
              "200": jsonResponse({
                type: ["object", "string"],
                properties: {
                  items: { type: "array", items: { type: "string" } },
                },
              }),
            },
          },
        },
        "/v1/projects/{projectId}/webhooks": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "listWebhooksWithBulkDelete",
            summary: "Collection with bulk DELETE remains exempt",
            responses: {
              "200": jsonResponse({
                type: "object",
                required: ["items"],
                properties: {
                  items: { type: "array", items: { type: "string" } },
                  nextPageToken: { type: "string" },
                },
              }),
            },
          },
          delete: {
            operationId: "deleteAllWebhooks",
            summary: "Bulk delete webhooks",
            responses: { "204": { description: "No Content" } },
          },
        },
        "/v1/projects/{projectId}/bulk-webhooks": {
          parameters: [pathParam("projectId")],
          get: {
            operationId: "listBulkWebhooksWithPut",
            summary: "Explicit collection envelope with bulk-replace PUT remains exempt",
            responses: {
              "200": jsonResponse({ $ref: "#/components/schemas/BulkWebhookList" }),
            },
          },
          put: {
            operationId: "replaceBulkWebhooks",
            summary: "Bulk replace webhooks",
            responses: { "204": { description: "No Content" } },
          },
        },
      },
      components: {
        schemas: {
          ProjectSettings: {
            type: "object",
            required: ["allowedOrigins"],
            properties: {
              allowedOrigins: { type: "array", items: { type: "string" } },
            },
          },
          BulkWebhookList: {
            type: "object",
            required: ["items"],
            properties: {
              items: {
                type: "array",
                items: {
                  type: "object",
                  required: ["id"],
                  properties: { id: { type: "string" } },
                },
              },
              nextPageToken: { type: "string" },
            },
          },
        },
      },
    });

    const configPath = await writeRedoclyConfig({
      "photon-ads/ads-0007-canonical-resource-annotated": "error",
    });

    const { report } = await lintOpenApi(doc, configPath);
    const messages = ads0007Problems(report)
      .filter((p) => p.ruleId === "photon-ads/ads-0007-canonical-resource-annotated")
      .map((p) => p.message);

    expect(messages).toHaveLength(3);
    expect(
      messages.some(
        (m) =>
          m.includes('GET "/v1/projects/{projectId}/settings"') && m.includes('"ProjectSettings"'),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.includes('GET "/v1/projects/{projectId}/allowlist"') &&
          m.includes("rather than an inline schema"),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) => m.includes('GET "/v1/mixed/{itemId}"') && m.includes("rather than an inline schema"),
      ),
    ).toBe(true);
    expect(messages.some((m) => m.includes("/v1/projects/{projectId}/webhooks"))).toBe(false);
    expect(messages.some((m) => m.includes("/v1/projects/{projectId}/bulk-webhooks"))).toBe(false);
  });
});

describe("ADS-0007 x-photon-response rules", () => {
  const BODY_RULE = "ads-0007-success-response-body";
  const CLASSIFICATION_RULE = "ads-0007-response-classification";
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const object = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    type: "object",
    required: Object.keys(properties),
    properties,
    ...extra,
  });
  const text = { type: "string" };
  const listOf = (items: unknown, extra: Record<string, unknown> = {}) =>
    object({ items: { type: "array", items }, ...extra });

  const operationFields = {
    id: text,
    type: { type: "string", const: "report.build" },
    status: { type: "string", enum: ["pending", "succeeded"] },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
    completedAt: { type: ["string", "null"], format: "date-time" },
    response: { type: ["object", "null"] },
    error: { type: ["object", "null"] },
  };

  const schemas = {
    Project: object(
      { id: text, name: text },
      { "x-photon-resource": { type: "projects.project" } },
    ),
    ProjectSummary: object(
      { id: text },
      { "x-photon-resource": { role: "slice", canonical: "#/components/schemas/Project" } },
    ),
    CreateProjectRequest: object(
      { name: text },
      { "x-photon-resource": { role: "create", canonical: "#/components/schemas/Project" } },
    ),
    ApiKey: object({ id: text, name: text }, { "x-photon-resource": { type: "projects.api-key" } }),
    CreatedApiKey: { allOf: [ref("ApiKey"), object({ secret: text })] },
    FlatCreatedApiKey: object({ id: text, name: text, secret: text }),
    ApiKeyCopy: object({ id: text, name: text }),
    ApiKeyWithExtraField: { allOf: [ref("ApiKey"), object({ badge: text })] },
    Card: object({ id: text, brand: text }, { "x-photon-resource": { type: "billing.card" } }),
    BankAccount: object(
      { id: text, bank: text },
      { "x-photon-resource": { type: "billing.bank-account" } },
    ),
    PaymentMethod: { oneOf: [ref("Card"), ref("BankAccount")] },
    TypedPaymentMethod: { type: "object", oneOf: [ref("Card"), ref("BankAccount")] },
    TypedPartialPaymentMethod: { type: "object", anyOf: [ref("Card"), ref("PendingCard")] },
    PartialPaymentMethod: { oneOf: [ref("Card"), ref("PendingCard")] },
    PendingCard: object({ status: text }),
    Destination: {
      "x-photon-resource": { type: "webhooks.destination" },
      oneOf: [ref("EnabledDestination"), ref("DisabledDestination")],
    },
    EnabledDestination: object({ id: text, state: { type: "string", const: "enabled" } }),
    DisabledDestination: object({
      id: text,
      state: { type: "string", const: "disabled" },
      reason: text,
    }),
    CreatedDestination: {
      oneOf: [ref("EnabledDestinationWithSecret"), ref("DisabledDestinationWithSecret")],
    },
    EnabledDestinationWithSecret: {
      allOf: [ref("EnabledDestination"), object({ signingSecret: text })],
    },
    DisabledDestinationWithSecret: {
      allOf: [ref("DisabledDestination"), object({ signingSecret: text })],
    },
    Operation: object(operationFields, { "x-photon-resource": { type: "projects.operation" } }),
    PendingOperation: {
      allOf: [
        ref("Operation"),
        { type: "object", properties: { status: { type: "string", const: "pending" } } },
      ],
    },
    UnmarkedOperation: object(operationFields),
    ProjectCount: object({ count: { type: "integer" } }),
    UploadTicket: object({ uploadUrl: text, project: ref("Project") }),
    ExtendedProject: { allOf: [ref("Project"), object({ badge: text })] },
    ProjectPage: listOf(ref("ProjectSummary"), { nextPageToken: text }),
    UsageRows: object({ rows: { type: "array", items: object({ day: text }) }, timeZone: text }),
    TokenRows: object({
      rows: { type: "array", items: object({ day: text }) },
      nextPageToken: text,
    }),
    LegacyRows: object({
      rows: { type: "array", items: object({ day: text }) },
      hasMore: { type: "boolean" },
    }),
    CountedItems: object({ count: { type: "integer" }, items: { type: "array", items: text } }),
    CountedProjects: object({
      count: { type: "integer" },
      projects: { type: "array", items: ref("ProjectSummary") },
    }),
    AnnotatedList: listOf(ref("Project"), {}),
    Settings: object({ theme: text }, { "x-photon-resource": { type: "projects.settings" } }),
  };
  schemas.AnnotatedList = {
    ...schemas.AnnotatedList,
    "x-photon-resource": { type: "projects.list" },
  } as typeof schemas.AnnotatedList;

  function operation(responses: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    return { summary: "Test operation", responses, ...extra };
  }

  function pathItem(path: string, operations: Record<string, unknown>): Record<string, unknown> {
    const params = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => pathParam(match[1] ?? ""));
    return params.length > 0 ? { parameters: params, ...operations } : operations;
  }

  async function findings(
    paths: Record<string, Record<string, unknown>>,
    extra: Record<string, unknown> = {},
  ): Promise<string[]> {
    const { components, ...rest } = extra;
    const { report } = await lintOpenApi({
      ...baseOpenApi({
        paths: Object.fromEntries(
          Object.entries(paths).map(([path, operations]) => [path, pathItem(path, operations)]),
        ),
        components: { schemas, ...(components as Record<string, unknown> | undefined) },
      }),
      ...rest,
    });
    return [BODY_RULE, CLASSIFICATION_RULE].flatMap((rule) =>
      ads0007ProblemsFor(report, rule).map(
        (problem) =>
          `${rule === BODY_RULE ? "body" : "kind"} ${problem.location?.[0]?.pointer?.replace("#/paths/", "")} | ${problem.message}`,
      ),
    );
  }

  /** Asserts that each expected `[start, part]` pair matches exactly one finding, and no others exist. */
  function expectFindings(actual: string[], expected: Array<readonly [string, string]>): void {
    const unmatched = [...actual];
    for (const [label, part] of expected) {
      const index = unmatched.findIndex(
        (finding) => finding.includes(`| ${label} `) && finding.includes(part),
      );
      expect(index, `${label}: ${part}\n${unmatched.join("\n")}`).toBeGreaterThanOrEqual(0);
      unmatched.splice(index, 1);
    }
    expect(unmatched).toEqual([]);
    for (const finding of actual) {
      expect(finding).toContain("(ADS-0007)");
      expect(finding).not.toMatch(/\bignore\b/i);
    }
  }

  it("validates the x-photon-response object", () => {
    for (const kind of RESPONSE_KINDS) {
      expect(validateResponseExtension({ kind })).toEqual({ valid: true, kind });
    }
    const errorsOf = (value: unknown) => {
      const result = validateResponseExtension(value);
      return result.valid ? [] : result.errors.join("; ");
    };
    for (const value of [undefined, null, "resource", ["resource"], true]) {
      expect(errorsOf(value)).toContain('must be an object with one "kind" key');
    }
    expect(errorsOf({})).toContain('must declare "kind"');
    expect(errorsOf({ kind: "aggregate" })).toContain('not "aggregate"');
    expect(errorsOf({ kind: "Resource" })).toContain('not "Resource"');
    expect(errorsOf({ kind: ["result"] })).toContain('"kind" must be one of');
    expect(errorsOf({ kind: "result", type: "count", note: "x" })).toContain(
      'unsupported key(s) "note", "type"',
    );
  });

  it("accepts every kind, one-time secrets, Operations, unions, and responses without JSON", async () => {
    const actual = await findings({
      "/v1/projects": {
        get: operation({ "200": classified("collection", jsonResponse(ref("ProjectPage"))) }),
        post: operation({ "201": classified("resource", jsonResponse(ref("Project"))) }),
      },
      "/v1/projects/{projectId}": {
        get: operation({
          "200": classified("resource", jsonResponse(ref("Project"))),
          "304": { description: "Not modified" },
          default: { description: "Error" },
        }),
        head: operation({ "200": { description: "Exists" } }),
        patch: operation({ "200": classified("resource", jsonResponse(ref("Project"))) }),
        delete: operation({ "204": { description: "Deleted" } }),
      },
      "/v1/projects/{projectId}/summary-card": {
        get: operation({ "200": classified("resource", jsonResponse(ref("ProjectSummary"))) }),
      },
      "/v1/projects/count": {
        get: operation({ "200": classified("result", jsonResponse(ref("ProjectCount"))) }),
      },
      "/v1/projects/{projectId}/uploads": {
        post: operation({ "201": classified("result", jsonResponse(ref("UploadTicket"))) }),
      },
      "/v1/projects/{projectId}/api-keys": {
        post: operation({
          "200": classified("resource", jsonResponse(ref("FlatCreatedApiKey"))),
          "201": classified("resource", jsonResponse(ref("CreatedApiKey"))),
        }),
      },
      "/v1/projects/{projectId}/api-keys/{apiKeyId}": {
        get: operation({ "200": classified("resource", jsonResponse(ref("ApiKey"))) }),
        put: operation({ "201": classified("resource", jsonResponse(ref("CreatedApiKey"))) }),
      },
      "/v1/api-key-grants": {
        post: operation({ "201": classified("resource", jsonResponse(ref("CreatedApiKey"))) }),
      },
      "/v1/destinations": {
        post: operation({
          "201": classified("resource", jsonResponse(ref("CreatedDestination"))),
        }),
      },
      "/v1/destinations/{destinationId}": {
        get: operation({ "200": classified("resource", jsonResponse(ref("Destination"))) }),
      },
      "/v1/default-payment-method": {
        get: operation({
          "200": classified(
            "resource",
            jsonResponse({ anyOf: [ref("PaymentMethod"), { type: "null" }] }),
          ),
        }),
      },
      "/v1/payment-method": {
        get: operation({ "200": classified("resource", jsonResponse(ref("TypedPaymentMethod"))) }),
      },
      "/v1/blockers": {
        get: operation({
          "200": classified(
            "result",
            jsonResponse(object({ blockers: { type: "array", items: text } })),
          ),
        }),
      },
      "/v1/projects/validate": {
        get: operation({
          "200": classified(
            "result",
            jsonResponse(
              object({ count: { type: "integer" }, failures: { type: "array", items: text } }),
            ),
          ),
        }),
      },
      "/v1/projects/health-report": {
        get: operation({
          "200": classified(
            "result",
            jsonResponse(
              object({ meta: { type: "object" }, warnings: { type: "array", items: text } }),
            ),
          ),
        }),
      },
      "/v1/project-imports": {
        post: operation({ "200": classified("result", jsonResponse(ref("ProjectPage"))) }),
      },
      "/v1/reports": {
        post: operation({ "202": classified("resource", jsonResponse(ref("Operation"))) }),
      },
      "/v1/archives": {
        post: operation({ "202": classified("resource", jsonResponse(ref("PendingOperation"))) }),
      },
      "/v1/typing": { post: operation({ "202": { description: "Accepted" } }) },
      "/v1/notices": {
        post: operation({
          "202": classified("result", jsonResponse(object({ accepted: { type: "boolean" } }))),
        }),
      },
      "/v1/usage": {
        get: operation({ "200": classified("collection", jsonResponse(ref("UsageRows"))) }),
      },
      "/v1/invoice-pdf": {
        get: operation({
          "200": { description: "PDF", content: { "application/pdf": {} } },
        }),
      },
      "/v1/event-stream": {
        get: operation({
          "200": { description: "SSE", content: { "text/event-stream": { schema: text } } },
        }),
      },
      "/v1/export-table": {
        get: operation({
          "200": {
            ...classified("collection", jsonResponse(ref("UsageRows"))),
            content: {
              "application/json": { schema: ref("UsageRows") },
              "text/csv": { schema: text },
            },
          },
        }),
      },
      "/v1/event-schema": {
        get: operation({
          "200": classified("result", {
            description: "JSON Schema",
            content: { "application/schema+json": { schema: { type: "object" } } },
          }),
        }),
      },
    });
    expect(actual).toEqual([]);
  });

  it("requires a body on 200, 201, and 2XX and a schema on every 2xx JSON media type", async () => {
    const actual = await findings(
      {
        "/v1/a": {
          get: operation({ "200": { description: "No content" } }),
          post: operation({ "201": { description: "Empty content", content: {} } }),
          put: operation({ "2XX": { description: "Range" } }),
          delete: operation({ "200": { description: "Deleted" } }),
        },
        "/v1/b": {
          post: operation({
            "202": classified("result", {
              description: "JSON without a schema",
              content: { "application/json": {} },
            }),
          }),
        },
        "/v1/c": {
          post: operation({
            "200": classified("result", jsonResponse(ref("ProjectCount"))),
            "201": classified("result", jsonResponse(ref("ProjectCount"))),
            "2XX": { description: "Only the other statuses" },
          }),
        },
        "/v1/d": { get: operation({ "200": { $ref: "#/components/responses/Empty" } }) },
      },
      { components: { responses: { Empty: { description: "Empty" } } } },
    );
    expectFindings(actual, [
      ['GET "/v1/a" (200)', 'must declare "content"'],
      ['POST "/v1/a" (201)', 'declare "204" instead'],
      ['PUT "/v1/a" (2XX)', 'must declare "content"'],
      ['DELETE "/v1/a" (200)', 'must declare "content"'],
      ['POST "/v1/b" (202)', 'must declare a "schema"'],
      ['GET "/v1/d" (200)', 'must declare "content"'],
    ]);
  });

  it("reports a missing, invalid, conflicting, or misplaced classification", async () => {
    const count = jsonResponse(ref("ProjectCount"));
    const actual = await findings(
      {
        "/v1/missing": { get: operation({ "200": count }) },
        "/v1/missing-range": { get: operation({ "2XX": count }) },
        "/v1/missing-accepted": { post: operation({ "202": count }) },
        "/v1/missing-ref": {
          get: operation({ "200": { $ref: "#/components/responses/Unclassified" } }),
        },
        "/v1/unknown-kind": {
          get: operation({ "200": { ...count, "x-photon-response": { kind: "aggregate" } } }),
        },
        "/v1/extra-key": {
          get: operation({
            "200": { ...count, "x-photon-response": { kind: "result", reason: "count" } },
          }),
        },
        "/v1/not-an-object": {
          get: operation({ "200": { ...count, "x-photon-response": "result" } }),
        },
        "/v1/invalid-ref": {
          get: operation({ "200": { $ref: "#/components/responses/Invalid" } }),
        },
        "/v1/valid-ref": { get: operation({ "200": { $ref: "#/components/responses/Count" } }) },
        "/v1/conflict": {
          get: operation({
            "200": {
              $ref: "#/components/responses/Count",
              "x-photon-response": { kind: "collection" },
            },
          }),
        },
        "/v1/misplaced": {
          get: operation({
            "302": { description: "Redirect", "x-photon-response": { kind: "result" } },
            "404": classified("result", count),
            "5XX": classified("result", count),
            default: classified("result", count),
          }),
          post: operation({ "204": classified("result", { description: "None" }) }),
          put: operation({ "202": classified("result", { description: "Accepted" }) }),
          patch: operation({
            "200": classified("result", {
              description: "PDF",
              content: { "application/pdf": { schema: text } },
            }),
          }),
        },
      },
      {
        components: {
          responses: {
            Unclassified: count,
            Count: classified("result", count),
            Invalid: { ...count, "x-photon-response": {} },
          },
        },
      },
    );
    expectFindings(actual, [
      ['GET "/v1/missing" (200)', 'must declare "x-photon-response: { kind }"'],
      ['GET "/v1/missing-range" (2XX)', 'must declare "x-photon-response: { kind }"'],
      ['POST "/v1/missing-accepted" (202)', 'must declare "x-photon-response: { kind }"'],
      ['GET "/v1/missing-ref" (200)', 'must declare "x-photon-response: { kind }"'],
      ['GET "/v1/unknown-kind" (200)', 'not "aggregate"'],
      ['GET "/v1/extra-key" (200)', 'unsupported key(s) "reason"'],
      ['GET "/v1/not-an-object" (200)', "must be an object"],
      ['GET "/v1/invalid-ref" (200)', 'must declare "kind"'],
      ['GET "/v1/conflict" (200)', "declares different"],
      ['GET "/v1/misplaced" (302)', "only 2xx JSON responses"],
      ['GET "/v1/misplaced" (404)', "only 2xx JSON responses"],
      ['GET "/v1/misplaced" (5XX)', "only 2xx JSON responses"],
      ['GET "/v1/misplaced" (default)', "only 2xx JSON responses"],
      ['POST "/v1/misplaced" (204)', "no JSON content"],
      ['PUT "/v1/misplaced" (202)', "no JSON content"],
      ['PATCH "/v1/misplaced" (200)', "no JSON content"],
    ]);
  });

  it("requires kind resource to return annotated components, narrowed ones, or creation secrets", async () => {
    const resource = (name: string) => classified("resource", jsonResponse(ref(name)));
    const actual = await findings({
      "/v1/unannotated": { get: operation({ "200": resource("ProjectCount") }) },
      "/v1/inline": {
        get: operation({
          "200": classified(
            "resource",
            jsonResponse({ ...schemas.Project, "x-photon-resource": { type: "projects.inline" } }),
          ),
        }),
      },
      "/v1/input-role": { get: operation({ "200": resource("CreateProjectRequest") }) },
      "/v1/partial-union": { post: operation({ "202": resource("PartialPaymentMethod") }) },
      "/v1/typed-partial-union": {
        get: operation({ "200": resource("TypedPartialPaymentMethod") }),
      },
      "/v1/list": { get: operation({ "200": resource("ProjectPage") }) },
      "/v1/secret-on-read": { get: operation({ "200": resource("CreatedApiKey") }) },
      "/v1/extra-field": { post: operation({ "201": resource("ApiKeyWithExtraField") }) },
      "/v1/api-keys": {
        post: operation({
          "200": resource("ApiKeyCopy"),
          "201": resource("FlatCreatedApiKey"),
        }),
      },
      "/v1/api-keys/{apiKeyId}": {
        get: operation({ "200": resource("ApiKey") }),
        patch: operation({ "200": resource("FlatCreatedApiKey") }),
        put: operation({ "200": resource("CreatedApiKey"), "201": resource("CreatedApiKey") }),
      },
      "/v1/orphan-secrets": { post: operation({ "201": resource("FlatCreatedApiKey") }) },
    });
    const unannotated = (name: string) => `component schema "${name}" without "x-photon-resource"`;
    expectFindings(actual, [
      ['GET "/v1/unannotated" (200)', unannotated("ProjectCount")],
      ['GET "/v1/inline" (200)', "an inline schema"],
      ['GET "/v1/input-role" (200)', '"create" request schema'],
      ['POST "/v1/partial-union" (202)', unannotated("PendingCard")],
      ['GET "/v1/typed-partial-union" (200)', unannotated("PendingCard")],
      ['GET "/v1/list" (200)', unannotated("ProjectPage")],
      ['GET "/v1/secret-on-read" (200)', unannotated("CreatedApiKey")],
      ['POST "/v1/extra-field" (201)', unannotated("ApiKeyWithExtraField")],
      ['POST "/v1/api-keys" (200)', unannotated("ApiKeyCopy")],
      ['PATCH "/v1/api-keys/{apiKeyId}" (200)', unannotated("FlatCreatedApiKey")],
      ['PUT "/v1/api-keys/{apiKeyId}" (200)', unannotated("CreatedApiKey")],
      ['POST "/v1/orphan-secrets" (201)', unannotated("FlatCreatedApiKey")],
    ]);
  });

  it("requires kind collection to return a list envelope", async () => {
    const collection = (schema: Record<string, unknown>) =>
      classified("collection", jsonResponse(schema));
    const actual = await findings({
      "/v1/flat": { get: operation({ "200": collection(ref("ProjectCount")) }) },
      "/v1/with-id": {
        get: operation({
          "200": collection(listOf(ref("ProjectSummary"), { id: text })),
        }),
      },
      "/v1/two-parts": {
        get: operation({
          "200": collection(listOf(ref("ProjectSummary"), { owner: object({ name: text }) })),
        }),
      },
      "/v1/single": { get: operation({ "200": collection(ref("Project")) }) },
      "/v1/annotated-list": { get: operation({ "200": collection(ref("AnnotatedList")) }) },
      "/v1/domain-named": {
        get: operation({
          "200": collection(object({ projects: { type: "array", items: ref("Project") } })),
        }),
      },
      "/v1/names": {
        get: operation({
          "200": collection(object({ names: { type: "array", items: text } })),
        }),
      },
      "/v1/nullable": {
        get: operation({
          "200": collection({ oneOf: [ref("ProjectPage"), ref("UsageRows")] }),
        }),
      },
    });
    expectFindings(actual, [
      ['GET "/v1/flat" (200)', "not a list envelope"],
      ['GET "/v1/with-id" (200)', "not a list envelope"],
      ['GET "/v1/two-parts" (200)', "not a list envelope"],
      ['GET "/v1/single" (200)', "marks a single resource"],
      ['GET "/v1/annotated-list" (200)', "marks a single resource"],
    ]);
  });

  it("rejects kind result on resource reads, resource writes, resource schemas, and Operations", async () => {
    const result = (name: string) => classified("result", jsonResponse(ref(name)));
    const actual = await findings({
      "/v1/projects": { post: operation({ "201": result("ProjectCount") }) },
      "/v1/projects/{projectId}": {
        get: operation({ "200": result("ProjectCount") }),
        patch: operation({ "200": result("ProjectCount") }),
        put: operation({ "200": result("ProjectCount"), "202": result("ProjectCount") }),
        delete: operation({ "200": result("ProjectCount") }),
      },
      "/v1/projects/{projectId}/rename": { post: operation({ "200": result("ApiKeyCopy") }) },
      "/v1/projects/{projectId}/ping": { post: operation({ "200": result("PendingCard") }) },
      "/v1/projects/search": { post: operation({ "200": result("ProjectCount") }) },
      "/v1/traces/{traceId}": { get: operation({ "2XX": result("UsageRows") }) },
      "/v1/batches/{batchId}": {
        get: operation({
          "200": classified("result", jsonResponse(listOf(object({ day: text })))),
        }),
      },
      "/v1/settings": {
        get: operation({ "200": result("ProjectCount") }),
        delete: operation({ "204": { description: "Reset" } }),
      },
      "/v1/health/status": {
        get: operation({ "200": result("ProjectCount") }),
        put: operation({ "204": { description: "Set" } }),
      },
      "/v1/read-only-usage": { get: operation({ "200": result("ProjectCount") }) },
      "/v1/pages": { get: operation({ "200": result("ProjectPage") }) },
      "/v1/token-rows": { get: operation({ "200": result("TokenRows") }) },
      "/v1/legacy-rows": { get: operation({ "200": result("LegacyRows") }) },
      "/v1/counted-items": { get: operation({ "200": result("CountedItems") }) },
      "/v1/counted-projects": { get: operation({ "200": result("CountedProjects") }) },
      "/v1/direct": { get: operation({ "200": result("Project") }) },
      "/v1/slice": { get: operation({ "200": result("ProjectSummary") }) },
      "/v1/composed": { get: operation({ "200": result("ExtendedProject") }) },
      "/v1/mixed-union": { post: operation({ "202": result("PartialPaymentMethod") }) },
      "/v1/nested": { get: operation({ "200": result("UploadTicket") }) },
      "/v1/builds": { post: operation({ "202": result("UnmarkedOperation") }) },
    });
    const topLevel = 'declares "x-photon-resource"';
    expectFindings(actual, [
      ['POST "/v1/projects" (201)', 'GET "/v1/projects/{projectId}" reads'],
      ['GET "/v1/projects/{projectId}" (200)', "single-resource path returns the resource itself"],
      ['PATCH "/v1/projects/{projectId}" (200)', "synchronous write"],
      ['PUT "/v1/projects/{projectId}" (200)', "synchronous write"],
      ['GET "/v1/traces/{traceId}" (2XX)', "single-resource path returns the resource itself"],
      ['GET "/v1/batches/{batchId}" (200)', 'returns a list envelope. Declare kind "collection"'],
      ...["pages", "token-rows", "legacy-rows", "counted-items", "counted-projects"].map(
        (path): readonly [string, string] => [
          `GET "/v1/${path}" (200)`,
          'returns a list envelope. Declare kind "collection"',
        ],
      ),
      ['GET "/v1/settings" (200)', "also defines PATCH, PUT, or DELETE returns the resource"],
      ['GET "/v1/direct" (200)', topLevel],
      ['GET "/v1/slice" (200)', topLevel],
      ['GET "/v1/composed" (200)', topLevel],
      ['POST "/v1/mixed-union" (202)', topLevel],
      ['POST "/v1/builds" (202)', "returns an Operation"],
    ]);
  });

  it("accepts a creation union whose branches are flat copies of a canonical union plus a secret", async () => {
    const closed = (properties: Record<string, unknown>) => ({
      type: "object",
      properties,
      required: Object.keys(properties),
      additionalProperties: false,
    });
    const http = { id: text, type: { type: "string", const: "http" }, url: text };
    const socket = { id: text, type: { type: "string", const: "websocket" }, protocol: text };
    const union = (httpName: string, socketName: string, extra: Record<string, unknown> = {}) => ({
      oneOf: [ref(httpName), ref(socketName)],
      discriminator: {
        propertyName: "type",
        mapping: { http: ref(httpName).$ref, websocket: ref(socketName).$ref },
      },
      ...extra,
    });
    const lintCreation = (
      created: Record<string, unknown>,
      paths: Record<string, Record<string, unknown>> = {
        "/v1/webhooks/{webhookId}": {
          get: operation({ "200": classified("resource", jsonResponse(ref("Webhook"))) }),
        },
      },
    ) =>
      findings(
        {
          "/v1/webhooks": {
            post: operation({
              "200": classified("resource", jsonResponse(ref("ReplayedWebhook"))),
              "201": classified("resource", jsonResponse(ref("CreatedWebhook"))),
            }),
          },
          ...paths,
        },
        {
          components: {
            schemas: {
              ...schemas,
              Webhook: union("HttpWebhook", "SocketWebhook", {
                "x-photon-resource": { type: "webhooks.webhook" },
              }),
              HttpWebhook: closed(http),
              SocketWebhook: closed(socket),
              CreatedWebhook: union("HttpWebhookWithSecret", "SocketWebhookWithSecret"),
              HttpWebhookWithSecret: closed({ ...http, signingSecret: text }),
              SocketWebhookWithSecret: closed({ ...socket, signingSecret: text }),
              ReplayedWebhook: union("ReplayedHttpWebhook", "ReplayedSocketWebhook"),
              ReplayedHttpWebhook: closed({ ...http, signingSecret: { type: "null" } }),
              ReplayedSocketWebhook: closed({ ...socket, signingSecret: { type: "null" } }),
              ...created,
            },
          },
        },
      );

    expect(await lintCreation({})).toEqual([]);

    const label = 'POST "/v1/webhooks" (201)';
    const subject = 'component schema "SocketWebhookWithSecret" without "x-photon-resource"';
    for (const properties of [
      { ...socket, signingSecret: text, badge: text },
      { ...socket, url: text, signingSecret: text },
      { id: text, type: socket.type, signingSecret: text },
      socket,
    ]) {
      expectFindings(await lintCreation({ SocketWebhookWithSecret: closed(properties) }), [
        [label, subject],
      ]);
    }
    expect(await lintCreation({}, {})).toHaveLength(4);
  });

  it("rejects the classification on component and inline schemas", async () => {
    const marked = {
      ...object({ count: { type: "integer" } }),
      "x-photon-response": { kind: "result" },
    };
    const actual = await findings(
      {
        "/v1/component": {
          get: operation({ "200": classified("result", jsonResponse(ref("Marked"))) }),
        },
        "/v1/inline": {
          get: operation({ "200": classified("result", jsonResponse(structuredClone(marked))) }),
        },
      },
      { components: { schemas: { ...schemas, Marked: marked } } },
    );
    expect(actual).toHaveLength(2);
    expect(actual.join("\n")).toContain(
      'Component schema "Marked" must not declare "x-photon-response"',
    );
    expect(actual.join("\n")).toMatch(/Schema at "[^"]*inline[^"]*" must not declare/);
  });

  it("applies the write guardrail to hoisted reads and to actions that return the resource", async () => {
    const actual = await findings(
      {
        "/v1/organizations/{organizationId}/projects": {
          get: operation({ "200": classified("collection", jsonResponse(ref("ProjectPage"))) }),
          post: operation({ "201": classified("result", jsonResponse(ref("ProjectCopy"))) }),
        },
        "/v1/projects/{projectId}": {
          get: operation({ "200": classified("resource", jsonResponse(ref("Project"))) }),
        },
        "/v1/projects/{projectId}/activate": {
          post: operation({ "200": classified("result", jsonResponse(ref("ProjectCopy"))) }),
        },
        "/v1/projects/{projectId}/verify": {
          post: operation({ "200": classified("result", jsonResponse(ref("ProjectCount"))) }),
        },
      },
      { components: { schemas: { ...schemas, ProjectCopy: object({ id: text, name: text }) } } },
    );
    expectFindings(actual, [
      ['POST "/v1/organizations/{organizationId}/projects" (201)', "synchronous write"],
      ['POST "/v1/projects/{projectId}/activate" (200)', "synchronous write"],
    ]);
  });

  it("skips undocumented stubs, webhooks, callbacks, and HEAD, and reports $ref paths at their use", async () => {
    const count = jsonResponse(ref("ProjectCount"));
    const stub = operation(
      { "200": { description: "Stub" }, "201": count },
      { "x-photon-documented": false },
    );
    const actual = await findings(
      {
        "/v1/internal/provider/events": { post: stub },
        "/v1/unpublished": { post: stub, get: operation({ "200": count }) },
        "/v1/subscribe": {
          post: operation(
            { "201": classified("result", count) },
            {
              callbacks: {
                onEvent: {
                  "{$request.body#/url}": { post: operation({ "200": { description: "OK" } }) },
                },
              },
            },
          ),
        },
        "/v1/shared": { $ref: "#/components/pathItems/Shared" },
      },
      {
        webhooks: { event: { post: operation({ "200": count, "201": { description: "OK" } }) } },
        components: {
          pathItems: { Shared: { get: operation({ "200": count }) } },
        },
      },
    );
    expectFindings(actual, [
      ['GET "/v1/unpublished" (200)', 'must declare "x-photon-response: { kind }"'],
      ['GET "/v1/shared" (200)', 'must declare "x-photon-response: { kind }"'],
    ]);
    expect(actual.find((finding) => finding.includes("/v1/shared"))).toMatch(
      /^kind ~1v1~1shared \|/,
    );
  });

  it("follows OpenAPI 3.0 documents and schemas in other files", async () => {
    await writeFile(
      join(tempDir, "shared-schemas.yaml"),
      stringifyYaml({
        components: {
          schemas: {
            Widget: object({ id: text }, { "x-photon-resource": { type: "widgets.widget" } }),
            WidgetOrNull: { oneOf: [{ $ref: "#/components/schemas/Widget" }] },
          },
        },
      }),
      "utf8",
    );
    const external = (name: string) => ({
      $ref: `./shared-schemas.yaml#/components/schemas/${name}`,
    });
    const actual = await findings(
      {
        "/v1/widget": {
          get: operation({ "200": classified("resource", jsonResponse(external("WidgetOrNull"))) }),
        },
        "/v1/widget-result": {
          get: operation({ "200": classified("result", jsonResponse(external("WidgetOrNull"))) }),
        },
        "/v1/unclassified": { get: operation({ "200": jsonResponse(external("Widget")) }) },
      },
      { openapi: "3.0.3" },
    );
    expectFindings(actual, [
      ['GET "/v1/widget-result" (200)', 'declares "x-photon-resource"'],
      ['GET "/v1/unclassified" (200)', 'must declare "x-photon-response: { kind }"'],
    ]);
  });
});
