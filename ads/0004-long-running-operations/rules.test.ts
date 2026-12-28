import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";
import { isolateFromAds0013 } from "../0013-api-versioning/test-helpers.js";
import { isolateFromAds0015 } from "../0015-named-schemas/test-helpers.js";
import {
  ADS_0004_METADATA,
  ASYNC_EVENT_NAME_RE,
  ASYNC_EXTENSION,
  CANONICAL_OPERATION_STATUSES,
  extractOperationCancelParam,
  extractOperationItemParam,
  isCanonicalOperationStatus,
  isOperationDeletePath,
  isOperationSchemaName,
  isSensitiveCredentialKey,
  isSnakeCaseActionType,
  isValidAsyncEventName,
  validateAsyncExtension,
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

let defaultSyntheticConfig: string | undefined;

async function lintOpenApi(doc: Record<string, unknown>, configPath?: string, cwd?: string) {
  specCounter += 1;
  const specPath = join(tempDir, `spec-${specCounter}.yaml`);
  await writeFile(specPath, stringifyYaml(doc), "utf8");
  let resolvedConfig = configPath;
  if (!resolvedConfig) {
    if (!defaultSyntheticConfig) {
      defaultSyntheticConfig = await writeRedoclyConfig(
        isolateFromAds0013(
          isolateFromAds0015({ "photon-ads/ads-0007-response-classification": "off" }),
        ),
      );
    }
    resolvedConfig = defaultSyntheticConfig;
  }
  return runRedoclyLint(specPath, resolvedConfig, cwd);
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
  components?: Record<string, unknown>;
}): Record<string, unknown> {
  return {
    openapi: overrides.openapi ?? "3.1.0",
    info: {
      title: "Test API",
      version: "1.0.0",
      description: "Test specification for ADS-0004.",
      license: {
        name: "Apache-2.0",
        url: "https://www.apache.org/licenses/LICENSE-2.0",
      },
    },
    servers: [{ url: "https://api.example.com" }],
    paths: overrides.paths ?? {},
    ...(overrides.components ? { components: overrides.components } : {}),
  };
}

function requiredPathParam(name: string): Record<string, unknown> {
  return {
    name,
    in: "path",
    required: true,
    description: `Identifier ${name}.`,
    schema: { type: "string" },
  };
}

function ads0004Problems(report: RedoclyJsonReport): RedoclyJsonProblem[] {
  return report.problems.filter((problem) => problem.ruleId.startsWith("photon-ads/ads-0004-"));
}

function problemDetailsSchema(): Record<string, unknown> {
  return {
    type: "object",
    required: ["type", "title", "status", "code"],
    properties: {
      type: { type: "string", format: "uri" },
      title: { type: "string" },
      status: { type: "integer" },
      code: { type: "string" },
      detail: { type: "string" },
      retryable: { type: "boolean" },
    },
  };
}

function canonicalOperationBranch(
  status: string | readonly string[],
  overrides: {
    completedAt: Record<string, unknown>;
    response: Record<string, unknown>;
    error: Record<string, unknown>;
    nextAction?: Record<string, unknown>;
    extraRequired?: readonly string[];
    extraProperties?: Record<string, unknown>;
  },
): Record<string, unknown> {
  return {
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
      ...(overrides.extraRequired ?? []),
    ],
    properties: {
      id: { type: "string" },
      type: { type: "string", enum: ["plan.change"] },
      status:
        typeof status === "string"
          ? { type: "string", const: status }
          : { type: "string", enum: [...status] },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
      completedAt: overrides.completedAt,
      response: overrides.response,
      error: overrides.error,
      ...(overrides.nextAction ? { nextAction: overrides.nextAction } : {}),
      ...(overrides.extraProperties ?? {}),
    },
  };
}

function canonicalValidOperationUnion(): Record<string, unknown> {
  return {
    oneOf: [
      { $ref: "#/components/schemas/PendingOperation" },
      { $ref: "#/components/schemas/RunningOperation" },
      { $ref: "#/components/schemas/RequiresActionOperation" },
      { $ref: "#/components/schemas/SucceededOperation" },
      { $ref: "#/components/schemas/FailedOperation" },
      { $ref: "#/components/schemas/CancelledOperation" },
    ],
  };
}

function canonicalValidOperationComponents(): Record<string, unknown> {
  return {
    ProblemDetails: problemDetailsSchema(),
    PlanOutcome: {
      type: "object",
      required: ["id", "projectId", "plan"],
      properties: {
        id: { type: "string" },
        projectId: { type: "string" },
        plan: { type: "string" },
      },
    },
    RedirectNextAction: {
      type: "object",
      required: ["type", "url"],
      properties: {
        type: { type: "string", const: "redirect" },
        url: { type: "string", format: "uri" },
        expiresAt: { type: ["string", "null"], format: "date-time" },
      },
    },
    ConfirmPaymentNextAction: {
      type: "object",
      required: ["type", "invoiceId"],
      properties: {
        type: { type: "string", const: "confirm_payment" },
        invoiceId: { type: "string" },
        expiresAt: { type: ["string", "null"], format: "date-time" },
      },
    },
    PendingOperation: canonicalOperationBranch("pending", {
      completedAt: { type: "null" },
      response: { type: "null" },
      error: { type: "null" },
      nextAction: { type: "null" },
      extraProperties: {
        startedAt: { type: "null" },
        cancellable: { type: "boolean" },
        metadata: { type: "object", properties: { projectId: { type: "string" } } },
      },
    }),
    RunningOperation: canonicalOperationBranch("running", {
      completedAt: { type: "null" },
      response: { type: "null" },
      error: { type: "null" },
      nextAction: { type: "null" },
      extraProperties: {
        startedAt: { type: "string", format: "date-time" },
        cancellable: { type: "boolean" },
      },
    }),
    RequiresActionOperation: canonicalOperationBranch("requires_action", {
      completedAt: { type: "null" },
      response: { type: "null" },
      error: { type: "null" },
      extraRequired: ["nextAction"],
      nextAction: {
        oneOf: [
          { $ref: "#/components/schemas/RedirectNextAction" },
          { $ref: "#/components/schemas/ConfirmPaymentNextAction" },
        ],
      },
      extraProperties: {
        cancellable: { type: "boolean" },
      },
    }),
    SucceededOperation: canonicalOperationBranch("succeeded", {
      completedAt: { type: "string", format: "date-time" },
      response: { $ref: "#/components/schemas/PlanOutcome" },
      error: { type: "null" },
      nextAction: { type: "null" },
      extraProperties: {
        cancellable: { type: "boolean" },
      },
    }),
    FailedOperation: canonicalOperationBranch("failed", {
      completedAt: { type: "string", format: "date-time" },
      response: { type: "null" },
      error: { $ref: "#/components/schemas/ProblemDetails" },
      nextAction: { type: "null" },
      extraProperties: {
        cancellable: { type: "boolean" },
      },
    }),
    CancelledOperation: canonicalOperationBranch("cancelled", {
      completedAt: { type: "string", format: "date-time" },
      response: { type: "null" },
      error: { type: "null" },
      nextAction: { type: "null" },
      extraProperties: {
        cancellable: { type: "boolean" },
      },
    }),
    PlanChangeOperation: {
      "x-photon-resource": { type: "projects.operation" },
      ...canonicalValidOperationUnion(),
    },
  };
}

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "photon-ads-0004-"));
});

afterAll(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

describe("ADS-0004 unit helpers", () => {
  it("exports metadata with five error-level rules", () => {
    expect(ADS_0004_METADATA.ads).toBe("0004");
    expect(ADS_0004_METADATA.slug).toBe("ads-0004");
    expect(ADS_0004_METADATA.folder).toBe("0004-long-running-operations");
    expect(ADS_0004_METADATA.rules.map((rule) => rule.id)).toEqual([
      "photon-ads/ads-0004-operation-resource-shape",
      "photon-ads/ads-0004-operation-status-invariants",
      "photon-ads/ads-0004-accepted-operation-headers",
      "photon-ads/ads-0004-accepted-location",
      "photon-ads/ads-0004-operation-cancel-method",
    ]);
    expect(ADS_0004_METADATA.rules.every((rule) => rule.severity === "error")).toBe(true);
  });

  it("validates x-photon-async extension shapes and dot-delimited event type names", () => {
    expect(ASYNC_EXTENSION).toBe("x-photon-async");
    expect(ASYNC_EVENT_NAME_RE).toBeInstanceOf(RegExp);

    for (const good of [
      "message.read",
      "space.member.added",
      "space.member.add_failed",
      "platform.connection.status.changed",
      "external-webhook.received",
      "a.0",
    ]) {
      expect(isValidAsyncEventName(good), `expected ${good} to be valid`).toBe(true);
    }

    for (const bad of [
      "",
      "message",
      ".message.read",
      "message.read.",
      "message..read",
      "Message.read",
      "message.Read",
      "1message.read",
      "_message.read",
      "-message.read",
      "message/read",
      "message:read",
      "message.read ",
      " message.read",
    ]) {
      expect(isValidAsyncEventName(bad), `expected ${bad} to be invalid`).toBe(false);
    }

    expect(validateAsyncExtension({ outcome: "none" })).toEqual({
      valid: true,
      outcome: "none",
    });
    expect(
      validateAsyncExtension({
        outcome: "event",
        events: ["space.member.added", "space.member.add_failed"],
      }),
    ).toEqual({
      valid: true,
      outcome: "event",
      events: ["space.member.added", "space.member.add_failed"],
    });

    for (const nonObject of [null, undefined, "none", true, 42, []]) {
      const res = validateAsyncExtension(nonObject);
      expect(res.valid).toBe(false);
    }

    for (const badOutcome of [
      {},
      { outcome: "webhook" },
      { outcome: "EVENT", events: ["message.read"] },
      { outcome: "NONE" },
      { outcome: 123 },
    ]) {
      const res = validateAsyncExtension(badOutcome);
      expect(res.valid).toBe(false);
    }

    const noneWithEvents = validateAsyncExtension({ outcome: "none", events: [] });
    expect(noneWithEvents.valid).toBe(false);
    if (!noneWithEvents.valid) {
      expect(noneWithEvents.errors.some((e) => e.includes('must not include "events"'))).toBe(true);
    }

    const noneWithExtra = validateAsyncExtension({ outcome: "none", extra: true });
    expect(noneWithExtra.valid).toBe(false);
    if (!noneWithExtra.valid) {
      expect(noneWithExtra.errors.some((e) => e.includes('"extra"'))).toBe(true);
    }

    const eventMissingEvents = validateAsyncExtension({ outcome: "event" });
    expect(eventMissingEvents.valid).toBe(false);

    const eventEmptyEvents = validateAsyncExtension({ outcome: "event", events: [] });
    expect(eventEmptyEvents.valid).toBe(false);

    const eventStringEvents = validateAsyncExtension({
      outcome: "event",
      events: "message.read",
    });
    expect(eventStringEvents.valid).toBe(false);

    const eventBadItems = validateAsyncExtension({
      outcome: "event",
      events: [123, "single", "Bad.Event", "message.read", "message.read"],
      extra: "nope",
    });
    expect(eventBadItems.valid).toBe(false);
    if (!eventBadItems.valid) {
      expect(eventBadItems.errors.some((e) => e.includes('"extra"'))).toBe(true);
      expect(eventBadItems.errors.some((e) => e.includes("must be strings"))).toBe(true);
      expect(
        eventBadItems.errors.some(
          (e) =>
            e.includes('"single"') &&
            e.includes('"Bad.Event"') &&
            e.includes(ASYNC_EVENT_NAME_RE.toString()),
        ),
      ).toBe(true);
      expect(eventBadItems.errors.some((e) => e.includes("duplicate event type name"))).toBe(true);
    }
  });

  it("validates canonical operation statuses and snake_case nextAction types", () => {
    for (const status of CANONICAL_OPERATION_STATUSES) {
      expect(isCanonicalOperationStatus(status)).toBe(true);
    }
    for (const bad of [
      "queued",
      "in_progress",
      "processing",
      "done",
      "completed",
      "canceled",
      "PENDING",
    ]) {
      expect(isCanonicalOperationStatus(bad)).toBe(false);
    }

    expect(isSnakeCaseActionType("redirect")).toBe(true);
    expect(isSnakeCaseActionType("confirm_payment")).toBe(true);
    expect(isSnakeCaseActionType("verify_dns")).toBe(true);
    expect(isSnakeCaseActionType("verify_2fa_code")).toBe(true);
    expect(isSnakeCaseActionType("Redirect")).toBe(false);
    expect(isSnakeCaseActionType("confirmPayment")).toBe(false);
    expect(isSnakeCaseActionType("confirm-payment")).toBe(false);
    expect(isSnakeCaseActionType("CONFIRM_PAYMENT")).toBe(false);
    expect(isSnakeCaseActionType("_leading")).toBe(false);
    expect(isSnakeCaseActionType("trailing_")).toBe(false);
  });

  it("classifies sensitive credential keys tightly without false positives on safe identifiers", () => {
    for (const bad of [
      "clientSecret",
      "client_secret",
      "CLIENT_SECRET",
      "accessToken",
      "access_token",
      "refreshToken",
      "idToken",
      "sessionToken",
      "password",
      "userPassword",
      "apiKey",
      "api_key",
      "providerApiKey",
      "secret",
      "signingSecret",
      "privateKey",
      "private_key",
      "token",
    ]) {
      expect(isSensitiveCredentialKey(bad), `expected ${bad} to be flagged`).toBe(true);
    }

    for (const safe of [
      "type",
      "url",
      "expiresAt",
      "invoiceId",
      "apiKeyId",
      "tokenId",
      "secretId",
      "nextPageToken",
      "pageToken",
      "continuation_token",
      "publicKey",
      "records",
      "tokenType",
      "notatoken",
    ]) {
      expect(isSensitiveCredentialKey(safe), `expected ${safe} to be allowed`).toBe(false);
    }
  });

  it("recognizes operation paths and component schema names", () => {
    expect(extractOperationItemParam("/v1/projects/{projectId}/operations/{operationId}")).toBe(
      "operationId",
    );
    expect(extractOperationItemParam("/v1/operations/{opId}/")).toBe("opId");
    expect(extractOperationItemParam("/v1/projects/{projectId}/operations")).toBeNull();
    expect(
      extractOperationItemParam("/v1/projects/{projectId}/operations/{operationId}/cancel"),
    ).toBeNull();

    expect(
      extractOperationCancelParam("/v1/projects/{projectId}/operations/{operationId}/cancel"),
    ).toBe("operationId");
    expect(
      extractOperationCancelParam("/v1/projects/{projectId}/operations/{operationId}"),
    ).toBeNull();

    expect(isOperationDeletePath("/v1/projects/{projectId}/operations/{operationId}")).toBe(true);
    expect(isOperationDeletePath("/v1/projects/{projectId}/operations/{operationId}/cancel")).toBe(
      true,
    );
    expect(isOperationDeletePath("/v1/projects/{projectId}/operations")).toBe(false);

    expect(isOperationSchemaName("Operation")).toBe(true);
    expect(isOperationSchemaName("PlanChangeOperation")).toBe(true);
    expect(isOperationSchemaName("OperationResponse")).toBe(true);
    expect(isOperationSchemaName("OperationStatus")).toBe(true);
    expect(isOperationSchemaName("Legacy-Operation")).toBe(true);
    expect(isOperationSchemaName("v1.PlanChangeOperation")).toBe(true);
    expect(isOperationSchemaName("plan_change_operation")).toBe(true);
    expect(isOperationSchemaName("plan-change-operation")).toBe(true);
    expect(isOperationSchemaName("OperationListResponse")).toBe(false);
    expect(isOperationSchemaName("Cooperation")).toBe(false);
    expect(isOperationSchemaName("cooperation")).toBe(false);
    expect(isOperationSchemaName("Project")).toBe(false);
  });
});

describe("ADS-0004 Redocly end-to-end rules", () => {
  it("passes the repository valid OpenAPI fixture with zero errors", () => {
    const { exitCode, report } = runRedoclyLint(VALID_FIXTURE);
    expect(exitCode).toBe(0);
    expect(report.totals.errors).toBe(0);
    expect(ads0004Problems(report)).toEqual([]);
  });

  it("passes full 6-state unions, minimal subsets, allOf+oneOf narrowing, empty succeeded outcomes, and OAS 3.0 nullable idioms", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/plan-changes": {
          parameters: [
            {
              name: "projectId",
              in: "path",
              required: true,
              description: "Project identifier.",
              schema: { type: "string" },
            },
          ],
          post: {
            "x-photon-behavior": {
              readOnly: false,
              destructive: true,
              idempotent: false,
              openWorld: false,
            },
            operationId: "startPlanChange",
            summary: "Start plan change",
            responses: {
              "202": {
                description: "Accepted",
                headers: {
                  location: {
                    description: "Case-insensitive Location header",
                    schema: { type: "string", format: "uri" },
                  },
                  "Retry-After": {
                    description: "Polling delay",
                    schema: { type: "integer" },
                  },
                },
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/PlanChangeOperation" },
                  },
                },
              },
              "200": {
                description: "Idempotent terminal replay",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/SucceededOperation" },
                  },
                },
              },
              "400": {
                description: "Invalid request",
                content: {
                  "application/problem+json": {
                    schema: { $ref: "#/components/schemas/ProblemDetails" },
                  },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/operations/{operationId}": {
          parameters: [
            {
              name: "projectId",
              in: "path",
              required: true,
              description: "Project identifier.",
              schema: { type: "string" },
            },
            {
              name: "operationId",
              in: "path",
              required: true,
              description: "Operation identifier.",
              schema: { type: "string" },
            },
          ],
          get: {
            "x-photon-behavior": {
              readOnly: true,
              destructive: false,
              idempotent: true,
              openWorld: false,
            },
            operationId: "getOperation",
            summary: "Get operation",
            responses: {
              "200": {
                description: "Operation status",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/PlanChangeOperation" },
                  },
                },
              },
              "404": { description: "Not found" },
            },
          },
        },
        "/v1/projects/{projectId}/operations/{operationId}/cancel": {
          parameters: [
            {
              name: "projectId",
              in: "path",
              required: true,
              description: "Project identifier.",
              schema: { type: "string" },
            },
            {
              name: "operationId",
              in: "path",
              required: true,
              description: "Operation identifier.",
              schema: { type: "string" },
            },
          ],
          post: {
            "x-photon-behavior": {
              readOnly: false,
              destructive: true,
              idempotent: false,
              openWorld: false,
            },
            operationId: "cancelOperation",
            summary: "Cancel operation",
            responses: {
              "200": {
                description: "Updated operation",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/PlanChangeOperation" },
                  },
                },
              },
              "409": { description: "Not cancellable" },
            },
          },
        },
        "/v1/organizations/{organizationId}/exports": {
          parameters: [
            {
              name: "organizationId",
              in: "path",
              required: true,
              description: "Organization identifier.",
              schema: { type: "string" },
            },
          ],
          post: {
            "x-photon-behavior": {
              readOnly: false,
              destructive: false,
              idempotent: false,
              openWorld: false,
            },
            operationId: "startMinimalSubsetOp",
            summary: "Start minimal 3-state operation omitting running/requires_action/cancelled",
            responses: {
              "202": {
                $ref: "#/components/responses/MinimalAcceptedOperation",
              },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/organizations/{organizationId}/deletions/operations/{operationId}": {
          parameters: [
            {
              name: "organizationId",
              in: "path",
              required: true,
              description: "Organization identifier.",
              schema: { type: "string" },
            },
            {
              name: "operationId",
              in: "path",
              required: true,
              description: "Operation identifier.",
              schema: { type: "string" },
            },
          ],
          get: {
            "x-photon-behavior": {
              readOnly: true,
              destructive: false,
              idempotent: true,
              openWorld: false,
            },
            operationId: "getDeletionOperation",
            summary:
              "Get deletion operation with allOf + oneOf base narrowing and empty succeeded outcome",
            responses: {
              "200": {
                description: "Deletion operation",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/DeletionOperation" },
                  },
                },
              },
              "404": { description: "Not found" },
            },
          },
        },
      },
      components: {
        headers: {
          OperationLocation: {
            description: "Poll URL",
            schema: { type: "string", format: "uri" },
          },
        },
        responses: {
          MinimalAcceptedOperation: {
            description: "Accepted minimal operation",
            headers: {
              Location: { $ref: "#/components/headers/OperationLocation" },
            },
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/MinimalOperation" },
              },
            },
          },
        },
        schemas: {
          ...canonicalValidOperationComponents(),
          MinimalOperation: {
            oneOf: [
              canonicalOperationBranch("pending", {
                completedAt: { type: "null" },
                response: { type: "null" },
                error: { type: "null" },
              }),
              canonicalOperationBranch("succeeded", {
                completedAt: { type: "string", format: "date-time" },
                response: { type: "null" },
                error: { type: "null" },
              }),
              canonicalOperationBranch("failed", {
                completedAt: { type: "string", format: "date-time" },
                response: { type: "null" },
                error: { $ref: "#/components/schemas/ProblemDetails" },
              }),
            ],
          },
          DeletionOperationBase: {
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
              id: { type: "string" },
              type: { type: "string", const: "organization.delete" },
              status: {
                type: "string",
                enum: ["pending", "running", "succeeded", "failed", "cancelled"],
              },
              createdAt: { type: "string", format: "date-time" },
              updatedAt: { type: "string", format: "date-time" },
              completedAt: { type: ["string", "null"], format: "date-time" },
              response: { type: "null" },
              error: {
                anyOf: [{ $ref: "#/components/schemas/ProblemDetails" }, { type: "null" }],
              },
            },
          },
          DeletionOperation: {
            "x-photon-resource": { type: "organizations.operation" },
            allOf: [
              { $ref: "#/components/schemas/DeletionOperationBase" },
              {
                oneOf: [
                  {
                    type: "object",
                    properties: {
                      status: { type: "string", enum: ["pending", "running"] },
                      completedAt: { type: "null" },
                      error: { type: "null" },
                    },
                  },
                  {
                    type: "object",
                    properties: {
                      status: { type: "string", enum: ["succeeded", "cancelled"] },
                      completedAt: { type: "string" },
                      error: { type: "null" },
                    },
                  },
                  {
                    type: "object",
                    properties: {
                      status: { type: "string", const: "failed" },
                      completedAt: { type: "string" },
                      error: { $ref: "#/components/schemas/ProblemDetails" },
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    });

    const { exitCode, report } = await lintOpenApi(doc);
    expect(ads0004Problems(report)).toEqual([]);
    expect(exitCode).toBe(0);
  });

  it("supports OpenAPI 3.0 nullable: true + enum: [null] operation schemas", async () => {
    const doc = baseOpenApi({
      openapi: "3.0.3",
      paths: {
        "/v1/projects/{projectId}/operations/{operationId}": {
          parameters: [
            {
              name: "projectId",
              in: "path",
              required: true,
              description: "Project identifier.",
              schema: { type: "string" },
            },
            {
              name: "operationId",
              in: "path",
              required: true,
              description: "Operation identifier.",
              schema: { type: "string" },
            },
          ],
          get: {
            "x-photon-behavior": {
              readOnly: true,
              destructive: false,
              idempotent: true,
              openWorld: false,
            },
            operationId: "getOas30Operation",
            summary: "Get OAS 3.0 operation",
            responses: {
              "200": {
                description: "Operation",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/Oas30Operation" },
                  },
                },
              },
              "404": { description: "Not found" },
            },
          },
        },
      },
      components: {
        schemas: {
          Oas30Operation: {
            "x-photon-resource": { type: "domains.operation" },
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
                  id: { type: "string" },
                  type: { type: "string", enum: ["domain.verify"] },
                  status: { type: "string", enum: ["pending"] },
                  createdAt: { type: "string", format: "date-time" },
                  updatedAt: { type: "string", format: "date-time" },
                  completedAt: {
                    type: "string",
                    format: "date-time",
                    nullable: true,
                    enum: [null],
                  },
                  response: { type: "object", nullable: true, enum: [null] },
                  error: { type: "object", nullable: true, enum: [null] },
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
                  id: { type: "string" },
                  type: { type: "string", enum: ["domain.verify"] },
                  status: { type: "string", enum: ["failed"] },
                  createdAt: { type: "string", format: "date-time" },
                  updatedAt: { type: "string", format: "date-time" },
                  completedAt: { type: "string", format: "date-time" },
                  response: { type: "object", nullable: true, enum: [null] },
                  error: { $ref: "#/components/schemas/ProblemDetails" },
                },
              },
            ],
          },
          ProblemDetails: problemDetailsSchema(),
        },
      },
    });

    const { exitCode, report } = await lintOpenApi(doc);
    expect(ads0004Problems(report)).toEqual([]);
    expect(exitCode).toBe(0);
  });

  it("does not false-positive on lifecycle-bearing resources, fire-and-forget 202 endpoints, or multi-entity composites", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/organizations/{organizationId}/projects": {
          parameters: [
            {
              name: "organizationId",
              in: "path",
              required: true,
              description: "Organization identifier.",
              schema: { type: "string" },
            },
          ],
          post: {
            "x-photon-behavior": {
              readOnly: false,
              destructive: false,
              idempotent: false,
              openWorld: false,
            },
            operationId: "createProject",
            summary: "Create a lifecycle-bearing project resource",
            responses: {
              "202": {
                description: "Project provisioning",
                headers: {
                  Location: { schema: { type: "string", format: "uri" } },
                },
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/Project" },
                  },
                },
              },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/projects/{projectId}/domains": {
          parameters: [
            {
              name: "projectId",
              in: "path",
              required: true,
              description: "Project identifier.",
              schema: { type: "string" },
            },
          ],
          post: {
            "x-photon-behavior": {
              readOnly: false,
              destructive: false,
              idempotent: false,
              openWorld: false,
            },
            operationId: "createDomain",
            summary: "Create a lifecycle-bearing domain referencing an operationId foreign key",
            responses: {
              "202": {
                description: "Domain awaiting verification",
                headers: {
                  Location: { schema: { type: "string", format: "uri" } },
                },
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/Domain" },
                  },
                },
              },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/projects/{projectId}/messages": {
          parameters: [
            {
              name: "projectId",
              in: "path",
              required: true,
              description: "Project identifier.",
              schema: { type: "string" },
            },
          ],
          post: {
            "x-photon-behavior": {
              readOnly: false,
              destructive: true,
              idempotent: false,
              openWorld: true,
            },
            operationId: "sendMessage",
            summary: "Fire-and-forget message send without Location",
            responses: {
              "202": {
                description: "Queued message",
                "x-photon-async": {
                  outcome: "event",
                  events: ["message.sent", "message.failed"],
                },
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["id", "projectId", "type", "status", "createdAt"],
                      properties: {
                        id: { type: "string" },
                        projectId: { type: "string" },
                        type: { type: "string", enum: ["text"] },
                        status: { type: "string", enum: ["queued"] },
                        createdAt: { type: "string", format: "date-time" },
                      },
                    },
                  },
                },
              },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/projects/{projectId}/typing": {
          parameters: [
            {
              name: "projectId",
              in: "path",
              required: true,
              description: "Project identifier.",
              schema: { type: "string" },
            },
          ],
          post: {
            "x-photon-behavior": {
              readOnly: false,
              destructive: false,
              idempotent: false,
              openWorld: true,
            },
            operationId: "sendTypingIndicator",
            summary: "Fire-and-forget ephemeral signal",
            responses: {
              "202": {
                description: "Accepted",
                "x-photon-async": {
                  outcome: "none",
                },
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["accepted"],
                      properties: {
                        accepted: { type: "boolean" },
                      },
                    },
                  },
                },
              },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/projects/{projectId}/exports": {
          parameters: [
            {
              name: "projectId",
              in: "path",
              required: true,
              description: "Project identifier.",
              schema: { type: "string" },
            },
          ],
          post: {
            "x-photon-behavior": {
              readOnly: false,
              destructive: false,
              idempotent: false,
              openWorld: false,
            },
            operationId: "createCompositeExport",
            summary: "Multi-entity composite response allowed by ADS-0002",
            responses: {
              "202": {
                description: "Composite response",
                headers: {
                  Location: { schema: { type: "string", format: "uri" } },
                },
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["operation", "resource"],
                      properties: {
                        operation: {
                          type: "object",
                          required: ["id", "status"],
                          properties: {
                            id: { type: "string" },
                            status: { type: "string" },
                          },
                        },
                        resource: { $ref: "#/components/schemas/Project" },
                      },
                    },
                  },
                },
              },
              "400": { description: "Bad request" },
            },
          },
        },
      },
      components: {
        schemas: {
          Project: {
            type: "object",
            required: ["id", "organizationId", "name", "status", "createdAt", "updatedAt"],
            properties: {
              id: { type: "string" },
              organizationId: { type: "string" },
              name: { type: "string" },
              status: { type: "string", enum: ["provisioning", "active"] },
              createdAt: { type: "string", format: "date-time" },
              updatedAt: { type: "string", format: "date-time" },
            },
          },
          Domain: {
            type: "object",
            required: ["id", "projectId", "hostname", "status", "operationId", "createdAt"],
            properties: {
              id: { type: "string" },
              projectId: { type: "string" },
              hostname: { type: "string" },
              status: { type: "string", enum: ["pending_verification", "verified"] },
              operationId: { type: "string" },
              createdAt: { type: "string", format: "date-time" },
            },
          },
        },
      },
    });

    const { exitCode, report } = await lintOpenApi(doc);
    expect(ads0004Problems(report)).toEqual([]);
    expect(exitCode).toBe(0);
  });

  it("does not fingerprint canonical non-Operation resources as Operations, but still detects unannotated branches, annotated Operations, wrappers, and external Operations", async () => {
    const pathParam = (name: string) => ({
      name,
      in: "path",
      required: true,
      description: `${name} path parameter.`,
      schema: { type: "string" },
    });
    const accepted = (schema: Record<string, unknown>) => ({
      description: "Accepted",
      headers: { Location: { schema: { type: "string", format: "uri" } } },
      content: { "application/json": { schema } },
    });
    const operationShaped = {
      type: "object",
      "x-photon-resource": { type: "projects.operation" },
      required: ["id", "status", "submittedAt"],
      properties: {
        id: { type: "string" },
        status: { type: "string", enum: ["queued", "done"] },
        submittedAt: { type: "string", format: "date-time" },
      },
    };
    const externalFile = "ads-0004-external-operation.yaml";
    const seventeenVariants = (prefix: string) =>
      Array.from({ length: 17 }, (_, index) => ({
        type: "object",
        required: [`${prefix}${index}`],
        properties: { [`${prefix}${index}`]: { type: "string" } },
      }));
    const lifecycleFields = {
      status: { type: "string", enum: ["pending_verification", "verified", "failed"] },
      submittedAt: { type: "string", format: "date-time" },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    };
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/domains/{domainId}": {
          parameters: [pathParam("projectId"), pathParam("domainId")],
          patch: {
            operationId: "updateDomain",
            summary: "Update a lifecycle-bearing domain that re-verifies asynchronously",
            responses: {
              "200": {
                description: "Updated",
                content: {
                  "application/json": { schema: { $ref: "#/components/schemas/Domain" } },
                },
              },
              "202": accepted({ $ref: "#/components/schemas/Domain" }),
            },
          },
        },
        "/v1/projects/{projectId}/domains/{domainId}/verify": {
          parameters: [pathParam("projectId"), pathParam("domainId")],
          post: {
            operationId: "verifyDomain",
            summary: "Return the domain, or a pending marker while billing confirms",
            responses: {
              "202": accepted({
                oneOf: [
                  { $ref: "#/components/schemas/DomainPending" },
                  { $ref: "#/components/schemas/Domain" },
                ],
              }),
            },
          },
        },
        "/v1/projects/{projectId}/domains/{domainId}/renew": {
          parameters: [pathParam("projectId"), pathParam("domainId")],
          post: {
            operationId: "renewDomain",
            summary: "Return the domain through an allOf wrapper",
            responses: {
              "202": accepted({
                allOf: [{ $ref: "#/components/schemas/Domain" }],
                description: "The domain, renewing.",
              }),
            },
          },
        },
        "/v1/projects/{projectId}/domains/{domainId}/transfer": {
          parameters: [pathParam("projectId"), pathParam("domainId")],
          post: {
            operationId: "transferDomain",
            summary: "Union beside the schema's own properties",
            responses: {
              "202": accepted({
                type: "object",
                properties: { note: { type: "string" } },
                oneOf: [
                  { $ref: "#/components/schemas/DomainPending" },
                  { $ref: "#/components/schemas/Domain" },
                ],
              }),
            },
          },
        },
        "/v1/projects/{projectId}/exports": {
          parameters: [pathParam("projectId")],
          post: {
            operationId: "startExport",
            summary: "Own properties that make the remaining branch Operation-shaped",
            responses: {
              "202": accepted({
                type: "object",
                properties: { submittedAt: { type: "string", format: "date-time" } },
                oneOf: [
                  { $ref: "#/components/schemas/DomainPending" },
                  { $ref: "#/components/schemas/Domain" },
                ],
              }),
            },
          },
        },
        "/v1/projects/{projectId}/domains/{domainId}/park": {
          parameters: [pathParam("projectId"), pathParam("domainId")],
          post: {
            operationId: "parkDomain",
            summary: "A oneOf with the domain beside an anyOf of plain properties",
            responses: {
              "202": accepted({
                oneOf: [
                  { $ref: "#/components/schemas/DomainPending" },
                  { $ref: "#/components/schemas/Domain" },
                ],
                anyOf: [{ type: "object", properties: { note: { type: "string" } } }],
              }),
            },
          },
        },
        "/v1/projects/{projectId}/migrations": {
          parameters: [pathParam("projectId")],
          post: {
            operationId: "startMigration",
            summary: "An anyOf branch that makes the remaining oneOf branch Operation-shaped",
            responses: {
              "202": accepted({
                oneOf: [
                  { $ref: "#/components/schemas/DomainPending" },
                  { $ref: "#/components/schemas/Domain" },
                ],
                anyOf: [
                  {
                    type: "object",
                    properties: { submittedAt: { type: "string", format: "date-time" } },
                  },
                ],
              }),
            },
          },
        },
        "/v1/projects/{projectId}/domains/{domainId}/claim": {
          parameters: [pathParam("projectId"), pathParam("domainId")],
          post: {
            operationId: "claimDomain",
            summary: "A named union of a pending marker and the domain",
            responses: {
              "202": accepted({ $ref: "#/components/schemas/DomainChoice" }),
            },
          },
        },
        "/v1/projects/{projectId}/archives": {
          parameters: [pathParam("projectId")],
          post: {
            operationId: "startArchive",
            summary: "Keywords beside the $ref make the remaining branch Operation-shaped",
            responses: {
              "202": accepted({
                $ref: "#/components/schemas/DomainChoice",
                properties: { submittedAt: { type: "string", format: "date-time" } },
              }),
            },
          },
        },
        "/v1/projects/{projectId}/domains/{domainId}/restore": {
          parameters: [pathParam("projectId"), pathParam("domainId")],
          post: {
            operationId: "restoreDomain",
            summary: "An allOf beside the $ref names a canonical resource",
            responses: {
              "202": accepted({
                $ref: "#/components/schemas/DomainChoice",
                allOf: [{ $ref: "#/components/schemas/DomainSnapshot" }],
              }),
            },
          },
        },
        "/v1/projects/{projectId}/domains/{domainId}/merge": {
          parameters: [pathParam("projectId"), pathParam("domainId")],
          post: {
            operationId: "mergeDomain",
            summary: "The annotation sits beside the second of two $refs to the same fields",
            responses: {
              "202": accepted({
                allOf: [
                  { $ref: "#/components/schemas/DomainFields" },
                  {
                    $ref: "#/components/schemas/DomainFields",
                    "x-photon-resource": { type: "projects.domain" },
                  },
                ],
              }),
            },
          },
        },
        "/v1/projects/{projectId}/batches": {
          parameters: [pathParam("projectId")],
          post: {
            operationId: "startBatch",
            summary: "More variants than the cap, where the remaining branch supplies the id",
            responses: {
              "202": accepted({
                $ref: "#/components/schemas/BatchChoice",
                anyOf: seventeenVariants("tag"),
              }),
            },
          },
        },
        "/v1/projects/{projectId}/registrations": {
          parameters: [pathParam("projectId")],
          post: {
            operationId: "createRegistration",
            summary: "Create a canonical resource whose component is a discriminated union",
            responses: {
              "202": accepted({ $ref: "#/components/schemas/Registration" }),
            },
          },
        },
        "/v1/projects/{projectId}/imports": {
          parameters: [pathParam("projectId")],
          post: {
            operationId: "startImport",
            summary: "Union with an unannotated Operation-shaped branch",
            responses: {
              "202": accepted({
                oneOf: [
                  { $ref: "#/components/schemas/Domain" },
                  { $ref: "#/components/schemas/ImportJob" },
                ],
              }),
            },
          },
        },
        "/v1/projects/{projectId}/builds": {
          parameters: [pathParam("projectId")],
          post: {
            operationId: "startBuild",
            summary: "Operation annotated as the service's canonical Operation resource",
            responses: {
              "202": accepted({ $ref: "#/components/schemas/Build" }),
            },
          },
        },
        "/v1/projects/{projectId}/jobs": {
          parameters: [pathParam("projectId")],
          post: {
            operationId: "startJob",
            summary: "Annotated resource that is only an operation wrapper",
            responses: {
              "202": accepted({ $ref: "#/components/schemas/Job" }),
            },
          },
        },
        "/v1/projects/{projectId}/reports": {
          parameters: [pathParam("projectId")],
          post: {
            operationId: "startReport",
            summary: "External Operation sharing a name with a local canonical resource",
            responses: {
              "202": accepted({ $ref: `./${externalFile}#/components/schemas/Report` }),
            },
          },
        },
      },
      components: {
        schemas: {
          Domain: {
            type: "object",
            "x-photon-resource": { type: "projects.domain" },
            required: ["id", "projectId", "hostname", "status", "createdAt", "updatedAt"],
            properties: {
              id: { type: "string" },
              projectId: { type: "string" },
              hostname: { type: "string" },
              ...lifecycleFields,
            },
          },
          DomainPending: {
            type: "object",
            required: ["status", "retryAfterSeconds"],
            properties: {
              status: { type: "string", const: "pending" },
              retryAfterSeconds: { type: "integer" },
            },
          },
          DomainChoice: {
            oneOf: [
              { $ref: "#/components/schemas/DomainPending" },
              { $ref: "#/components/schemas/Domain" },
            ],
          },
          DomainFields: {
            type: "object",
            required: ["id", "status"],
            properties: {
              id: { type: "string" },
              status: { type: "string" },
              submittedAt: { type: "string", format: "date-time" },
            },
          },
          BatchChoice: {
            type: "object",
            required: ["operationId"],
            properties: { operationId: { type: "string" } },
            allOf: [{ anyOf: seventeenVariants("kind") }],
            oneOf: [
              { $ref: "#/components/schemas/Domain" },
              { $ref: "#/components/schemas/BatchItem" },
            ],
          },
          BatchItem: {
            type: "object",
            required: ["id"],
            properties: { id: { type: "string" } },
          },
          DomainSnapshot: {
            type: "object",
            "x-photon-resource": { type: "projects.snapshot" },
            required: ["id", "status"],
            properties: {
              id: { type: "string" },
              status: { type: "string" },
              submittedAt: { type: "string", format: "date-time" },
            },
          },
          Registration: {
            "x-photon-resource": { type: "projects.registration" },
            oneOf: [
              {
                type: "object",
                required: ["id", "type", "status"],
                properties: {
                  id: { type: "string" },
                  type: { type: "string", const: "organization" },
                  companyName: { type: "string" },
                  ...lifecycleFields,
                },
              },
              {
                type: "object",
                required: ["id", "type", "status"],
                properties: {
                  id: { type: "string" },
                  type: { type: "string", const: "individual" },
                  lastName: { type: "string" },
                  ...lifecycleFields,
                },
              },
            ],
          },
          ImportJob: {
            type: "object",
            required: ["id", "status", "submittedAt"],
            properties: {
              id: { type: "string" },
              status: { type: "string", enum: ["queued", "done"] },
              submittedAt: { type: "string", format: "date-time" },
            },
          },
          Build: operationShaped,
          Job: {
            type: "object",
            "x-photon-resource": { type: "projects.job" },
            required: ["operation"],
            properties: {
              operation: {
                type: "object",
                required: ["id", "status"],
                properties: { id: { type: "string" }, status: { type: "string" } },
              },
            },
          },
          Report: {
            type: "object",
            "x-photon-resource": { type: "projects.report" },
            required: ["id"],
            properties: { id: { type: "string" } },
          },
        },
      },
    });
    await writeFile(
      join(tempDir, externalFile),
      stringifyYaml({ components: { schemas: { Report: operationShaped } } }),
      "utf8",
    );

    const { report } = await lintOpenApi(doc);
    const flaggedPaths = new Set(
      ads0004Problems(report).map((problem) => /"([^"]+)"/.exec(problem.message)?.[1]),
    );
    expect([...flaggedPaths].sort()).toEqual([
      "/v1/projects/{projectId}/archives",
      "/v1/projects/{projectId}/builds",
      "/v1/projects/{projectId}/exports",
      "/v1/projects/{projectId}/imports",
      "/v1/projects/{projectId}/jobs",
      "/v1/projects/{projectId}/migrations",
      "/v1/projects/{projectId}/reports",
    ]);
  });

  it("enforces ads-0004-operation-resource-shape for wrappers, synonyms, status vocabulary, required fields, timestamps, error shape, and path params", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/wrapped-op": {
          parameters: [
            { name: "projectId", in: "path", required: true, schema: { type: "string" } },
          ],
          post: {
            operationId: "startWrappedOperation",
            summary: "Returns wrapped operation",
            responses: {
              "202": {
                description: "Wrapped",
                headers: { Location: { schema: { type: "string", format: "uri" } } },
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["operation"],
                      properties: {
                        operation: canonicalOperationBranch("pending", {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                        }),
                      },
                    },
                  },
                },
              },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/projects/{projectId}/operations/{opId}": {
          parameters: [
            { name: "projectId", in: "path", required: true, schema: { type: "string" } },
            { name: "opId", in: "path", required: true, schema: { type: "string" } },
          ],
          get: {
            operationId: "getSynonymOperation",
            summary: "Uses non-canonical path param and field synonyms",
            responses: {
              "200": {
                description: "Non-canonical operation",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: [
                        "operationId",
                        "kind",
                        "state",
                        "submittedAt",
                        "updatedAt",
                        "resolvedAt",
                        "result",
                        "failure",
                      ],
                      properties: {
                        operationId: { type: "string" },
                        kind: { type: "string", const: "plan.change" },
                        state: { type: "string", const: "in_progress" },
                        submittedAt: { type: "string", format: "date-time" },
                        updatedAt: { type: "string" },
                        resolvedAt: { type: "null" },
                        result: { type: "null" },
                        failure: { type: "null" },
                      },
                    },
                  },
                },
              },
              "404": { description: "Not found" },
            },
          },
        },
        "/v1/organizations/{organizationId}/operations/{operationId}": {
          parameters: [
            { name: "organizationId", in: "path", required: true, schema: { type: "string" } },
            { name: "operationId", in: "path", required: true, schema: { type: "string" } },
          ],
          get: {
            operationId: "getBadStatusAndErrorOperation",
            summary:
              "Has bad statuses, missing required fields, bad timestamps, bad cancellable, and bad error",
            responses: {
              "200": {
                description: "Bad operation",
                content: {
                  "application/json": {
                    schema: {
                      oneOf: [
                        {
                          type: "object",
                          required: ["id", "type", "status", "createdAt", "updatedAt"],
                          properties: {
                            id: { type: "string" },
                            type: { type: "string", const: "domain.verify" },
                            status: {
                              type: "string",
                              enum: [
                                "queued",
                                "in_progress",
                                "processing",
                                "done",
                                "completed",
                                "canceled",
                              ],
                            },
                            createdAt: { type: "string" },
                            updatedAt: { type: "string", format: "date-time" },
                            completedAt: { type: "string" },
                            startedAt: { type: "string" },
                            cancellable: { type: "string" },
                            endedAt: { type: "null" },
                            response: { type: "null" },
                            error: {
                              type: "object",
                              required: ["type", "title"],
                              properties: {
                                type: { type: "string" },
                                title: { type: "string" },
                                status: { type: "string" },
                              },
                            },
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
                            id: { type: "string" },
                            type: { type: "string", const: "domain.verify" },
                            status: { type: "string" },
                            createdAt: { type: "string", format: "date-time" },
                            updatedAt: { type: "string", format: "date-time" },
                            completedAt: { type: "string", format: "date-time" },
                            response: { type: "null" },
                            error: { type: "string" },
                          },
                        },
                      ],
                    },
                  },
                },
              },
              "404": { description: "Not found" },
            },
          },
        },
      },
    });

    const { exitCode, report } = await lintOpenApi(doc);
    expect(exitCode).toBe(1);
    const shapeErrors = ads0004Problems(report).filter(
      (problem) => problem.ruleId === "photon-ads/ads-0004-operation-resource-shape",
    );
    const messages = shapeErrors.map((problem) => problem.message);

    expect(messages.some((m) => m.includes('top-level key "operation"'))).toBe(true);
    expect(messages.some((m) => m.includes('path parameter "{opId}"'))).toBe(true);
    expect(messages.some((m) => m.includes('uses "operationId" as its primary identifier'))).toBe(
      true,
    );
    expect(messages.some((m) => m.includes('non-canonical field "kind"'))).toBe(true);
    expect(messages.some((m) => m.includes('non-canonical field "state"'))).toBe(true);
    expect(messages.some((m) => m.includes('non-canonical timestamp field "submittedAt"'))).toBe(
      true,
    );
    expect(messages.some((m) => m.includes('non-canonical timestamp field "resolvedAt"'))).toBe(
      true,
    );
    expect(messages.some((m) => m.includes('non-canonical timestamp field "endedAt"'))).toBe(true);
    expect(messages.some((m) => m.includes('non-canonical field "result"'))).toBe(true);
    expect(messages.some((m) => m.includes('non-canonical field "failure"'))).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.includes('"queued"') &&
          m.includes('"in_progress"') &&
          m.includes('"processing"') &&
          m.includes('"done"') &&
          m.includes('"completed"') &&
          m.includes('"canceled"'),
      ),
    ).toBe(true);
    expect(messages.some((m) => m.includes("must declare explicit enum or const"))).toBe(true);
    expect(
      messages.some((m) => m.includes('must mark canonical field "completedAt" as required')),
    ).toBe(true);
    expect(
      messages.some((m) => m.includes('Operation "createdAt" must be a non-null RFC 3339')),
    ).toBe(true);
    expect(
      messages.some((m) => m.includes('Operation "updatedAt" must be a non-null RFC 3339')),
    ).toBe(true);
    expect(messages.some((m) => m.includes('Operation "completedAt" must be an RFC 3339'))).toBe(
      true,
    );
    expect(messages.some((m) => m.includes('Operation "startedAt" must be an RFC 3339'))).toBe(
      true,
    );
    expect(
      messages.some((m) => m.includes('Operation "cancellable" must be a non-null boolean')),
    ).toBe(true);
    expect(messages.some((m) => m.includes('missing: "code"'))).toBe(true);
    expect(
      messages.some((m) => m.includes('Operation "error.status" must be a non-null integer')),
    ).toBe(true);
    expect(
      messages.some((m) =>
        m.includes(
          'Operation "error" must be an RFC 9457 Problem Details object or null, not "string"',
        ),
      ),
    ).toBe(true);
  });

  it("enforces ads-0004-operation-status-invariants on requires_action nextAction contract and credential safety", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/operations/{operationId}": {
          parameters: [
            { name: "projectId", in: "path", required: true, schema: { type: "string" } },
            { name: "operationId", in: "path", required: true, schema: { type: "string" } },
          ],
          get: {
            operationId: "getBrokenRequiresActionOps",
            summary: "Tests all requires_action nextAction violations",
            responses: {
              "200": {
                description: "Broken requires_action variants",
                content: {
                  "application/json": {
                    schema: {
                      oneOf: [
                        canonicalOperationBranch("requires_action", {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                        }),
                        canonicalOperationBranch("requires_action", {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                          nextAction: {
                            anyOf: [
                              {
                                type: "object",
                                required: ["type", "url"],
                                properties: {
                                  type: { type: "string", const: "redirect" },
                                  url: { type: "string", format: "uri" },
                                },
                              },
                              { type: "null" },
                            ],
                          },
                        }),
                        canonicalOperationBranch("requires_action", {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                          extraRequired: ["nextAction"],
                          nextAction: {
                            oneOf: [
                              {
                                type: "object",
                                required: ["type"],
                                properties: {
                                  type: { type: "string", const: "confirmPayment" },
                                  deadline: { type: "string", format: "date-time" },
                                  validUntil: { type: "string", format: "date-time" },
                                  expiresAt: { type: "string" },
                                  message: { type: "string" },
                                  clientSecret: { type: "string" },
                                  credentials: {
                                    type: "object",
                                    properties: {
                                      accessToken: { type: "string" },
                                    },
                                  },
                                },
                              },
                              {
                                type: "object",
                                required: ["type", "url"],
                                properties: {
                                  type: { type: "string", const: "redirect" },
                                  url: { type: "string" },
                                },
                              },
                              {
                                type: "object",
                                required: ["kind"],
                                properties: {
                                  kind: { type: "string", const: "verify_dns" },
                                },
                              },
                            ],
                          },
                        }),
                        canonicalOperationBranch("requires_action", {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                          extraRequired: ["nextAction"],
                          nextAction: {
                            type: "object",
                            required: ["type", "invoiceId", "apiKeyId"],
                            properties: {
                              type: { type: "string", const: "confirm_payment" },
                              invoiceId: { type: "string" },
                              apiKeyId: { type: "string" },
                              refreshToken: { type: "string" },
                            },
                          },
                        }),
                      ],
                    },
                  },
                },
              },
              "404": { description: "Not found" },
            },
          },
        },
      },
    });

    const { exitCode, report } = await lintOpenApi(doc);
    expect(exitCode).toBe(1);
    const invErrors = ads0004Problems(report).filter(
      (problem) => problem.ruleId === "photon-ads/ads-0004-operation-status-invariants",
    );
    const messages = invErrors.map((problem) => problem.message);

    expect(
      messages.some((m) => m.includes('must declare a required non-null "nextAction" object')),
    ).toBe(true);
    expect(messages.some((m) => m.includes('must mark "nextAction" as required'))).toBe(true);
    expect(
      messages.some((m) => m.includes('must declare "nextAction" as a non-null structured object')),
    ).toBe(true);
    expect(messages.some((m) => m.includes('"confirmPayment"') && m.includes("snake_case"))).toBe(
      true,
    );
    expect(messages.some((m) => m.includes('non-canonical discriminator "kind"'))).toBe(true);
    expect(messages.some((m) => m.includes('non-canonical expiration field "deadline"'))).toBe(
      true,
    );
    expect(messages.some((m) => m.includes('non-canonical expiration field "validUntil"'))).toBe(
      true,
    );
    expect(messages.some((m) => m.includes('"nextAction.expiresAt"'))).toBe(true);
    expect(messages.some((m) => m.includes('free-text field "message"'))).toBe(true);
    expect(
      messages.some((m) => m.includes('variant "redirect"') && m.includes("format: uri")),
    ).toBe(true);
    expect(messages.some((m) => m.includes('sensitive credential key "clientSecret"'))).toBe(true);
    expect(messages.some((m) => m.includes('sensitive credential key "accessToken"'))).toBe(true);
    expect(messages.some((m) => m.includes('sensitive credential key "refreshToken"'))).toBe(true);
    expect(messages.some((m) => m.includes('"apiKeyId"'))).toBe(false);
    expect(messages.some((m) => m.includes('"invoiceId"'))).toBe(false);
  });

  it("enforces ads-0004-operation-status-invariants across non-terminal, failed, succeeded, cancelled, and mixed un-discriminated branches", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/operations/{operationId}": {
          parameters: [
            { name: "projectId", in: "path", required: true, schema: { type: "string" } },
            { name: "operationId", in: "path", required: true, schema: { type: "string" } },
          ],
          get: {
            operationId: "getBrokenStatusInvariants",
            summary: "Tests per-status invariant failures",
            responses: {
              "200": {
                description: "Broken branches",
                content: {
                  "application/json": {
                    schema: {
                      oneOf: [
                        canonicalOperationBranch("pending", {
                          completedAt: { type: ["string", "null"], format: "date-time" },
                          response: { anyOf: [{ type: "object" }, { type: "null" }] },
                          error: {
                            anyOf: [
                              { $ref: "#/components/schemas/ProblemDetails" },
                              { type: "null" },
                            ],
                          },
                          nextAction: {
                            anyOf: [
                              {
                                type: "object",
                                required: ["type", "url"],
                                properties: {
                                  type: { type: "string", const: "redirect" },
                                  url: { type: "string", format: "uri" },
                                },
                              },
                              { type: "null" },
                            ],
                          },
                        }),
                        canonicalOperationBranch("failed", {
                          completedAt: { type: ["string", "null"], format: "date-time" },
                          response: { type: "object", properties: { ok: { type: "boolean" } } },
                          error: {
                            anyOf: [
                              { $ref: "#/components/schemas/ProblemDetails" },
                              { type: "null" },
                            ],
                          },
                        }),
                        canonicalOperationBranch("succeeded", {
                          completedAt: { type: ["string", "null"], format: "date-time" },
                          response: { type: "object", properties: { ok: { type: "boolean" } } },
                          error: { $ref: "#/components/schemas/ProblemDetails" },
                        }),
                        canonicalOperationBranch("cancelled", {
                          completedAt: { type: "string", format: "date-time" },
                          response: { type: "object", properties: { ok: { type: "boolean" } } },
                          error: { $ref: "#/components/schemas/ProblemDetails" },
                        }),
                        canonicalOperationBranch(["pending", "succeeded", "failed"], {
                          completedAt: { type: ["string", "null"], format: "date-time" },
                          response: { type: "null" },
                          error: {
                            anyOf: [
                              { $ref: "#/components/schemas/ProblemDetails" },
                              { type: "null" },
                            ],
                          },
                        }),
                        canonicalOperationBranch(["pending", "requires_action"], {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                        }),
                      ],
                    },
                  },
                },
              },
              "404": { description: "Not found" },
            },
          },
        },
      },
      components: {
        schemas: {
          ProblemDetails: problemDetailsSchema(),
        },
      },
    });

    const { exitCode, report } = await lintOpenApi(doc);
    expect(exitCode).toBe(1);
    const invErrors = ads0004Problems(report).filter(
      (problem) => problem.ruleId === "photon-ads/ads-0004-operation-status-invariants",
    );
    const messages = invErrors.map((problem) => problem.message);

    expect(
      messages.some((m) => m.includes("(pending)") && m.includes('allows non-null "nextAction"')),
    ).toBe(true);
    expect(
      messages.some(
        (m) => m.includes("(pending)") && m.includes('constrain "completedAt" to null'),
      ),
    ).toBe(true);
    expect(
      messages.some((m) => m.includes("(pending)") && m.includes('constrain "response" to null')),
    ).toBe(true);
    expect(
      messages.some((m) => m.includes("(pending)") && m.includes('constrain "error" to null')),
    ).toBe(true);
    expect(
      messages.some(
        (m) => m.includes("(failed)") && m.includes('constrain "completedAt" to a non-null'),
      ),
    ).toBe(true);
    expect(
      messages.some((m) =>
        m.includes('"failed" branch must require a non-null RFC 9457 Problem Details'),
      ),
    ).toBe(true);
    expect(
      messages.some((m) => m.includes('"failed" branch must constrain "response" to null')),
    ).toBe(true);
    expect(
      messages.some(
        (m) => m.includes("(succeeded)") && m.includes('constrain "completedAt" to a non-null'),
      ),
    ).toBe(true);
    expect(
      messages.some((m) => m.includes("(succeeded)") && m.includes('constrain "error" to null')),
    ).toBe(true);
    expect(
      messages.some((m) => m.includes('"cancelled" branch must constrain "response" to null')),
    ).toBe(true);
    expect(
      messages.some((m) => m.includes("(cancelled)") && m.includes('constrain "error" to null')),
    ).toBe(true);
    expect(messages.some((m) => m.includes("mixes non-terminal and terminal statuses"))).toBe(true);
    expect(
      messages.some((m) => m.includes('combines "requires_action" with other status value(s)')),
    ).toBe(true);
  });

  it("enforces ads-0004-accepted-operation-headers on 202 Operation responses", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/plan-changes": {
          parameters: [
            { name: "projectId", in: "path", required: true, schema: { type: "string" } },
          ],
          post: {
            operationId: "startPlanChangeNoLocation",
            summary: "Missing Location header via shared Operation schema",
            responses: {
              "202": {
                description: "Accepted without Location",
                headers: {
                  "Retry-After": { schema: { type: "integer" } },
                },
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/PlanChangeOperation" },
                  },
                },
              },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/projects/{projectId}/inline-ops": {
          parameters: [
            { name: "projectId", in: "path", required: true, schema: { type: "string" } },
          ],
          post: {
            operationId: "startInlineOpNoLocation",
            summary: "Missing Location header on inline Operation schema",
            responses: {
              "202": {
                description: "Accepted inline without Location",
                content: {
                  "application/json": {
                    schema: canonicalOperationBranch("pending", {
                      completedAt: { type: "null" },
                      response: { type: "null" },
                      error: { type: "null" },
                    }),
                  },
                },
              },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/projects/{projectId}/ref-response-ops": {
          parameters: [
            { name: "projectId", in: "path", required: true, schema: { type: "string" } },
          ],
          post: {
            operationId: "startRefRespNoLocation",
            summary: "Missing Location header in $ref response",
            responses: {
              "202": {
                $ref: "#/components/responses/AcceptedNoLocation",
              },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/projects/{projectId}/operations/{operationId}": {
          parameters: [
            { name: "projectId", in: "path", required: true, schema: { type: "string" } },
            { name: "operationId", in: "path", required: true, schema: { type: "string" } },
          ],
          get: {
            operationId: "getOperation",
            summary: "Poll operation",
            responses: {
              "200": {
                description: "Operation",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/PlanChangeOperation" },
                  },
                },
              },
              "404": { description: "Not found" },
            },
          },
        },
      },
      components: {
        responses: {
          AcceptedNoLocation: {
            description: "Accepted without Location header",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/PendingOperation" },
              },
            },
          },
        },
        schemas: canonicalValidOperationComponents(),
      },
    });

    const { exitCode, report } = await lintOpenApi(doc);
    expect(exitCode).toBe(1);
    const headerErrors = ads0004Problems(report).filter(
      (problem) => problem.ruleId === "photon-ads/ads-0004-accepted-operation-headers",
    );
    expect(headerErrors).toHaveLength(3);
    const messages = headerErrors.map((problem) => problem.message);
    expect(messages.some((m) => m.includes("/v1/projects/{projectId}/plan-changes"))).toBe(true);
    expect(messages.some((m) => m.includes("/v1/projects/{projectId}/inline-ops"))).toBe(true);
    expect(messages.some((m) => m.includes("/v1/projects/{projectId}/ref-response-ops"))).toBe(
      true,
    );
  });

  it("enforces ads-0004-accepted-location on every other 202 response, whatever its body", async () => {
    const projectIdParam = {
      name: "projectId",
      in: "path",
      required: true,
      schema: { type: "string" },
    };
    const locationHeader = { schema: { type: "string", format: "uri" } };
    const jsonBody = (schema: unknown) => ({ "application/json": { schema } });
    const accepted = (operationId: string, response: Record<string, unknown>) => ({
      parameters: [projectIdParam],
      post: {
        operationId,
        summary: operationId,
        responses: { "202": response, "400": { description: "Bad request" } },
      },
    });
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/plan-changes": accepted("startPlanChange", {
          description: "Operation without Location",
          content: jsonBody({ $ref: "#/components/schemas/PlanChangeOperation" }),
        }),
        "/v1/projects/{projectId}/domains": accepted("createDomain", {
          description: "Lifecycle-bearing resource without Location",
          content: jsonBody({ $ref: "#/components/schemas/Domain" }),
        }),
        "/v1/projects/{projectId}/exports": accepted("startExport", {
          description: "Pending. Repeat the request after Retry-After.",
          headers: { "Retry-After": { schema: { type: "integer" } } },
          content: jsonBody({
            type: "object",
            required: ["status"],
            properties: { status: { type: "string", enum: ["pending"] } },
          }),
        }),
        "/v1/projects/{projectId}/syncs": accepted("startSync", {
          description: "Accepted with no body",
        }),
        "/v1/projects/{projectId}/typing": accepted("sendTypingIndicator", {
          description: "Fire-and-forget signal",
        }),
        "/v1/projects/{projectId}/verifications": accepted("startVerification", {
          description: "Lowercase location header",
          headers: { location: locationHeader },
          content: jsonBody({ $ref: "#/components/schemas/Domain" }),
        }),
        "/v1/projects/{projectId}/imports": accepted("startImport", {
          $ref: "#/components/responses/AcceptedWithoutLocation",
        }),
        "/v1/projects/{projectId}/rebuilds": accepted("startRebuild", {
          $ref: "#/components/responses/AcceptedWithLocation",
        }),
        "/v1/projects/{projectId}/refreshes": { $ref: "#/components/pathItems/Refreshes" },
        "/v1/projects/{projectId}/operations/{operationId}": {
          parameters: [
            projectIdParam,
            { name: "operationId", in: "path", required: true, schema: { type: "string" } },
          ],
          get: {
            operationId: "getOperation",
            summary: "Poll operation",
            responses: {
              "200": {
                description: "Operation",
                content: jsonBody({ $ref: "#/components/schemas/PlanChangeOperation" }),
              },
              "404": { description: "Not found" },
            },
          },
        },
      },
      components: {
        responses: {
          AcceptedWithoutLocation: {
            description: "Accepted without Location",
            content: jsonBody({ $ref: "#/components/schemas/Domain" }),
          },
          AcceptedWithLocation: {
            description: "Accepted with Location",
            headers: { Location: locationHeader },
          },
        },
        pathItems: {
          Refreshes: accepted("startRefresh", { description: "Accepted without Location" }),
        },
        schemas: {
          ...canonicalValidOperationComponents(),
          Domain: {
            type: "object",
            required: ["id", "projectId", "hostname", "status", "createdAt"],
            properties: {
              id: { type: "string" },
              projectId: { type: "string" },
              hostname: { type: "string" },
              status: { type: "string", enum: ["pending_verification", "verified"] },
              createdAt: { type: "string", format: "date-time" },
            },
          },
        },
      },
    });
    const config = await writeRedoclyConfig({
      "photon-ads/ads-0004-accepted-location": {
        severity: "error",
        ignore: [
          {
            path: "/v1/projects/{projectId}/typing",
            method: "post",
            reason: "Best-effort typing indicator with no outcome to report",
          },
        ],
      },
    });

    const { exitCode, report } = await lintOpenApi(doc, config);
    expect(exitCode).toBe(1);
    const problemsFor = (ruleId: string) =>
      ads0004Problems(report).filter((problem) => problem.ruleId === ruleId);
    const operationHeaderProblems = problemsFor("photon-ads/ads-0004-accepted-operation-headers");
    expect(operationHeaderProblems).toHaveLength(1);
    expect(operationHeaderProblems[0]?.message).toContain("/v1/projects/{projectId}/plan-changes");
    expect(
      problemsFor("photon-ads/ads-0004-accepted-location")
        .map((problem) => problem.location?.[0]?.pointer)
        .sort(),
    ).toEqual([
      "#/paths/~1v1~1projects~1{projectId}~1domains/post/responses/202",
      "#/paths/~1v1~1projects~1{projectId}~1exports/post/responses/202",
      "#/paths/~1v1~1projects~1{projectId}~1imports/post/responses/202",
      "#/paths/~1v1~1projects~1{projectId}~1refreshes",
      "#/paths/~1v1~1projects~1{projectId}~1syncs/post/responses/202",
    ]);
  });

  it("enforces ads-0004-operation-cancel-method against DELETE and non-200 POST cancel responses", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/operations/{operationId}": {
          parameters: [
            { name: "projectId", in: "path", required: true, schema: { type: "string" } },
            { name: "operationId", in: "path", required: true, schema: { type: "string" } },
          ],
          get: {
            operationId: "getOperation",
            summary: "Get operation",
            responses: {
              "200": {
                description: "Operation",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/PlanChangeOperation" },
                  },
                },
              },
              "404": { description: "Not found" },
            },
          },
          delete: {
            operationId: "deleteOperation",
            summary: "Forbidden DELETE on operation",
            responses: {
              "204": { description: "Deleted" },
              "404": { description: "Not found" },
            },
          },
        },
        "/v1/projects/{projectId}/operations/{operationId}/cancel": {
          parameters: [
            { name: "projectId", in: "path", required: true, schema: { type: "string" } },
            { name: "operationId", in: "path", required: true, schema: { type: "string" } },
          ],
          delete: {
            operationId: "deleteCancelOperation",
            summary: "Forbidden DELETE on cancel route",
            responses: {
              "204": { description: "Cancelled" },
              "404": { description: "Not found" },
            },
          },
          post: {
            operationId: "postCancelReturning204",
            summary: "Cancel returning 204 instead of 200 JSON",
            responses: {
              "204": { description: "No content" },
              "409": { description: "Conflict" },
            },
          },
        },
        "/v1/organizations/{organizationId}/operations/{operationId}/cancel": {
          parameters: [
            { name: "organizationId", in: "path", required: true, schema: { type: "string" } },
            { name: "operationId", in: "path", required: true, schema: { type: "string" } },
          ],
          post: {
            operationId: "postCancelReturning202Only",
            summary: "Cancel returning 202 without 200 JSON",
            responses: {
              "202": {
                description: "Accepted",
                headers: { Location: { schema: { type: "string", format: "uri" } } },
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/PlanChangeOperation" },
                  },
                },
              },
              "409": { description: "Conflict" },
            },
          },
        },
      },
      components: {
        schemas: canonicalValidOperationComponents(),
      },
    });

    const { exitCode, report } = await lintOpenApi(doc);
    expect(exitCode).toBe(1);
    const cancelErrors = ads0004Problems(report).filter(
      (problem) => problem.ruleId === "photon-ads/ads-0004-operation-cancel-method",
    );
    expect(cancelErrors).toHaveLength(4);
    const messages = cancelErrors.map((problem) => problem.message);
    expect(
      messages.some((m) =>
        m.includes('DELETE "/v1/projects/{projectId}/operations/{operationId}"'),
      ),
    ).toBe(true);
    expect(
      messages.some((m) =>
        m.includes('DELETE "/v1/projects/{projectId}/operations/{operationId}/cancel"'),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.includes('POST "/v1/projects/{projectId}/operations/{operationId}/cancel"') &&
          m.includes("must declare a 200 JSON response"),
      ),
    ).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.includes('POST "/v1/organizations/{organizationId}/operations/{operationId}/cancel"') &&
          m.includes("must declare a 200 JSON response"),
      ),
    ).toBe(true);
  });

  it("supports declarative path, method, and schema ignore options across all four ADS-0004 rules", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/legacy-ops": {
          parameters: [
            { name: "projectId", in: "path", required: true, schema: { type: "string" } },
          ],
          post: {
            operationId: "startLegacyOp",
            summary: "Ignored by schema and path",
            responses: {
              "202": {
                description: "Accepted without Location",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/LegacyOperation" },
                  },
                },
              },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/projects/{projectId}/active-ops": {
          parameters: [
            { name: "projectId", in: "path", required: true, schema: { type: "string" } },
          ],
          post: {
            operationId: "startActiveOp",
            summary: "Not ignored — should still report",
            responses: {
              "202": {
                description: "Accepted without Location",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/ActiveBadOperation" },
                  },
                },
              },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/projects/{projectId}/operations/{operationId}": {
          parameters: [
            { name: "projectId", in: "path", required: true, schema: { type: "string" } },
            { name: "operationId", in: "path", required: true, schema: { type: "string" } },
          ],
          delete: {
            operationId: "legacyDeleteOp",
            summary: "Ignored DELETE",
            responses: {
              "204": { description: "Deleted" },
              "404": { description: "Not found" },
            },
          },
        },
      },
      components: {
        schemas: {
          LegacyOperation: {
            type: "object",
            required: ["id", "kind", "state"],
            properties: {
              id: { type: "string" },
              kind: { type: "string", const: "legacy.run" },
              state: { type: "string", const: "queued" },
            },
          },
          ActiveBadOperation: {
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
              id: { type: "string" },
              type: { type: "string", const: "plan.change" },
              status: { type: "string", const: "pending" },
              createdAt: { type: "string", format: "date-time" },
              updatedAt: { type: "string", format: "date-time" },
              completedAt: { type: "string", format: "date-time" },
              response: { type: "null" },
              error: { type: "null" },
            },
          },
        },
      },
    });

    const configPath = await writeRedoclyConfig({
      "photon-ads/ads-0004-operation-resource-shape": {
        severity: "error",
        ignore: [{ schema: "LegacyOperation", reason: "Legacy v1 schema" }],
      },
      "photon-ads/ads-0004-operation-status-invariants": {
        severity: "error",
        ignore: [{ schema: "LegacyOperation", reason: "Legacy v1 schema" }],
      },
      "photon-ads/ads-0004-accepted-operation-headers": {
        severity: "error",
        ignore: [
          {
            path: "/v1/projects/{projectId}/legacy-ops",
            method: "post",
            reason: "Legacy accepted response",
          },
        ],
      },
      "photon-ads/ads-0004-operation-cancel-method": {
        severity: "error",
        ignore: [
          {
            path: "/v1/projects/{projectId}/operations/{operationId}",
            method: "delete",
            reason: "Legacy delete endpoint",
          },
        ],
      },
    });

    const { exitCode, report } = await lintOpenApi(doc, configPath);
    expect(exitCode).toBe(1);
    const errors = ads0004Problems(report);
    expect(errors.some((e) => e.message.includes("legacy-ops"))).toBe(false);
    expect(errors.some((e) => e.message.includes("DELETE"))).toBe(false);
    expect(
      errors.some(
        (e) =>
          e.ruleId === "photon-ads/ads-0004-operation-status-invariants" &&
          e.message.includes("active-ops"),
      ),
    ).toBe(true);
    expect(
      errors.some(
        (e) =>
          e.ruleId === "photon-ads/ads-0004-accepted-operation-headers" &&
          e.message.includes("active-ops"),
      ),
    ).toBe(true);
  });

  it("handles cyclic nested schemas inside response, metadata, and nextAction safely", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/operations/{operationId}": {
          parameters: [
            {
              name: "projectId",
              in: "path",
              required: true,
              description: "Project identifier.",
              schema: { type: "string" },
            },
            {
              name: "operationId",
              in: "path",
              required: true,
              description: "Operation identifier.",
              schema: { type: "string" },
            },
          ],
          get: {
            "x-photon-behavior": {
              readOnly: true,
              destructive: false,
              idempotent: true,
              openWorld: false,
            },
            operationId: "getCyclicOperation",
            summary: "Operation with cyclic nested metadata and nextAction nodes",
            responses: {
              "200": {
                description: "Operation",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/CyclicOperation" },
                  },
                },
              },
              "404": { description: "Not found" },
            },
          },
        },
      },
      components: {
        schemas: {
          CyclicOperation: {
            "x-photon-resource": { type: "projects.operation" },
            oneOf: [
              canonicalOperationBranch("requires_action", {
                completedAt: { type: "null" },
                response: { type: "null" },
                error: { type: "null" },
                extraRequired: ["nextAction"],
                nextAction: {
                  type: "object",
                  required: ["type", "tree"],
                  properties: {
                    type: { type: "string", const: "verify_tree" },
                    tree: { $ref: "#/components/schemas/RecursiveNode" },
                  },
                },
                extraProperties: {
                  metadata: { $ref: "#/components/schemas/RecursiveNode" },
                },
              }),
              canonicalOperationBranch("succeeded", {
                completedAt: { type: "string", format: "date-time" },
                response: { $ref: "#/components/schemas/RecursiveNode" },
                error: { type: "null" },
                nextAction: { type: "null" },
              }),
            ],
          },
          RecursiveNode: {
            type: "object",
            required: ["label"],
            properties: {
              label: { type: "string" },
              child: { $ref: "#/components/schemas/RecursiveNode" },
            },
          },
        },
      },
    });

    const { exitCode, report } = await lintOpenApi(doc);
    expect(ads0004Problems(report)).toEqual([]);
    expect(exitCode).toBe(0);
  });

  it("prunes unsatisfiable branches when allOf narrows an existing Operation union on status", async () => {
    const pathParam = (name: string) => ({
      name,
      in: "path",
      required: true,
      description: `Identifier ${name}`,
      schema: { type: "string" },
    });
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/plan-changes": {
          parameters: [pathParam("projectId")],
          post: {
            "x-photon-behavior": {
              readOnly: false,
              destructive: true,
              idempotent: false,
              openWorld: false,
            },
            operationId: "startPlanChange",
            summary: "Start plan change",
            responses: {
              "202": {
                description: "Accepted with pending-only narrowed union",
                headers: {
                  Location: {
                    required: true,
                    schema: { type: "string", format: "uri" },
                  },
                },
                content: {
                  "application/json": {
                    schema: {
                      allOf: [
                        { $ref: "#/components/schemas/PlanChangeOperation" },
                        {
                          type: "object",
                          properties: {
                            status: { type: "string", const: "pending" },
                          },
                        },
                      ],
                    },
                  },
                },
              },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/projects/{projectId}/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            "x-photon-behavior": {
              readOnly: true,
              destructive: false,
              idempotent: true,
              openWorld: false,
            },
            operationId: "getProjectOperation",
            summary: "Get project operation",
            responses: {
              "200": {
                description: "Operation status",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/PlanChangeOperation" },
                  },
                },
              },
              "404": { description: "Not found" },
            },
          },
        },
      },
      components: {
        schemas: canonicalValidOperationComponents(),
      },
    });

    const { exitCode, report } = await lintOpenApi(doc);
    expect(ads0004Problems(report)).toEqual([]);
    expect(exitCode).toBe(0);
  });

  it("preserves nested nextAction variants during deduplication and inspects patternProperties for credentials", async () => {
    const pathParam = (name: string) => ({
      name,
      in: "path",
      required: true,
      schema: { type: "string" },
    });
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getDuplicateShapeActionOp",
            responses: {
              "200": {
                description: "Two inline verify_dns variants sharing details:object shape",
                content: {
                  "application/json": {
                    schema: canonicalOperationBranch("requires_action", {
                      completedAt: { type: "null" },
                      response: { type: "null" },
                      error: { type: "null" },
                      extraRequired: ["nextAction"],
                      nextAction: {
                        oneOf: [
                          {
                            type: "object",
                            required: ["type", "details"],
                            properties: {
                              type: { type: "string", const: "verify_dns" },
                              details: {
                                type: "object",
                                required: ["record"],
                                properties: {
                                  record: { type: "string" },
                                },
                              },
                            },
                          },
                          {
                            type: "object",
                            required: ["type", "details"],
                            properties: {
                              type: { type: "string", const: "verify_dns" },
                              details: {
                                type: "object",
                                required: ["clientSecret"],
                                properties: {
                                  clientSecret: { type: "string" },
                                },
                              },
                            },
                          },
                        ],
                      },
                    }),
                  },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/pattern-ops/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getPatternPropertiesActionOp",
            responses: {
              "200": {
                description:
                  "Credential exposed via patternProperties and safe generic map pattern",
                content: {
                  "application/json": {
                    schema: canonicalOperationBranch("requires_action", {
                      completedAt: { type: "null" },
                      response: { type: "null" },
                      error: { type: "null" },
                      extraRequired: ["nextAction"],
                      nextAction: {
                        type: "object",
                        required: ["type"],
                        properties: {
                          type: { type: "string", const: "verify_records" },
                          items: {
                            type: "array",
                            items: {
                              type: "object",
                              patternProperties: {
                                "^clientSecret$": { type: "string" },
                                "^[a-zA-Z0-9_]+$": { type: "string" },
                              },
                            },
                          },
                          nestedEntries: {
                            type: "object",
                            patternProperties: {
                              "^entry_": {
                                type: "object",
                                properties: {
                                  apiKey: { type: "string" },
                                },
                              },
                            },
                          },
                        },
                      },
                    }),
                  },
                },
              },
            },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc);
    const invErrors = ads0004Problems(report).filter(
      (problem) => problem.ruleId === "photon-ads/ads-0004-operation-status-invariants",
    );
    const messages = invErrors.map((e) => e.message);

    expect(
      messages.some((m) => m.includes('key "clientSecret"') && m.includes("details.clientSecret")),
    ).toBe(true);
    expect(
      messages.some((m) => m.includes('key "clientSecret"') && m.includes("[/^clientSecret$/]")),
    ).toBe(true);
    expect(
      messages.some(
        (m) => m.includes('key "apiKey"') && m.includes("nestedEntries[/^entry_/].apiKey"),
      ),
    ).toBe(true);
    expect(messages.some((m) => m.includes("^[a-zA-Z0-9_]+$"))).toBe(false);
  });

  it("handles OAS 3.0 nullable:true with non-null enum, enforces object-only responses, integer error.status, hyphenated *Operation names, and explicit 200 cancel precedence", async () => {
    const pathParam = (name: string) => ({
      name,
      in: "path",
      required: true,
      schema: { type: "string" },
    });
    const oas30Doc = baseOpenApi({
      openapi: "3.0.3",
      paths: {
        "/v1/projects/{projectId}/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getOas30NullableNonNullEnumOp",
            responses: {
              "200": {
                description: "Valid OAS 3.0 nullable:true with non-null enum",
                content: {
                  "application/json": {
                    schema: {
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
                        id: { type: "string" },
                        type: { type: "string", enum: ["plan.change"] },
                        status: { type: "string", nullable: true, enum: ["pending"] },
                        createdAt: { type: "string", format: "date-time" },
                        updatedAt: { type: "string", format: "date-time" },
                        completedAt: { type: "string", nullable: true, enum: [null] },
                        response: { type: "object", nullable: true, enum: [null] },
                        error: { type: "object", nullable: true, enum: [null] },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const oas30Result = await lintOpenApi(oas30Doc);
    expect(ads0004Problems(oas30Result.report)).toEqual([]);

    const badDoc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/nullable-ops/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getNullableOperation",
            responses: {
              "200": {
                description: "Operation response allowing null",
                content: {
                  "application/json": {
                    schema: {
                      ...canonicalOperationBranch("pending", {
                        completedAt: { type: "null" },
                        response: { type: "null" },
                        error: { type: "null" },
                      }),
                      type: ["object", "null"],
                    },
                  },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/untyped-ops/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getUntypedOperation",
            responses: {
              "200": {
                description: "Operation response omitting type: object",
                content: {
                  "application/json": {
                    schema: {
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
                        id: { type: "string" },
                        type: { type: "string", const: "plan.change" },
                        status: { type: "string", const: "pending" },
                        createdAt: { type: "string", format: "date-time" },
                        updatedAt: { type: "string", format: "date-time" },
                        completedAt: { type: "null" },
                        response: { type: "null" },
                        error: { type: "null" },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/float-error-ops/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getFloatErrorStatusOp",
            responses: {
              "200": {
                description: "Failed op with non-integer error.status",
                content: {
                  "application/json": {
                    schema: canonicalOperationBranch("failed", {
                      completedAt: { type: "string", format: "date-time" },
                      response: { type: "null" },
                      error: {
                        type: "object",
                        required: ["type", "title", "status", "code"],
                        properties: {
                          type: { type: "string", format: "uri" },
                          title: { type: "string" },
                          status: { type: "number" },
                          code: { type: "string" },
                        },
                      },
                    }),
                  },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/legacy-trigger": {
          parameters: [pathParam("projectId")],
          post: {
            operationId: "triggerLegacyHyphenOp",
            responses: {
              "202": {
                description: "Missing Location header with hyphenated *Operation component name",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/Legacy-Operation" },
                  },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/operations/{operationId}/cancel": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          post: {
            operationId: "cancelWithBodyless200AndJson2XX",
            responses: {
              "200": {
                description: "Bodyless 200 takes precedence over 2XX",
              },
              "2XX": {
                description: "Wildcard 2XX with JSON body must not mask bodyless 200",
                content: {
                  "application/json": {
                    schema: canonicalOperationBranch("cancelled", {
                      completedAt: { type: "string", format: "date-time" },
                      response: { type: "null" },
                      error: { type: "null" },
                    }),
                  },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          "Legacy-Operation": {
            type: "object",
            required: ["id", "status"],
            properties: {
              id: { type: "string" },
              status: { type: "string", const: "pending" },
            },
          },
        },
      },
    });

    const badResult = await lintOpenApi(badDoc);
    const problems = ads0004Problems(badResult.report);
    const byRule = (ruleId: string) =>
      problems.filter((p) => p.ruleId === ruleId).map((p) => p.message);

    expect(
      byRule("photon-ads/ads-0004-operation-resource-shape").some(
        (m) => m.includes("nullable-ops") && m.includes("non-null flat top-level JSON object"),
      ),
    ).toBe(true);
    expect(
      byRule("photon-ads/ads-0004-operation-resource-shape").some(
        (m) => m.includes("untyped-ops") && m.includes("non-null flat top-level JSON object"),
      ),
    ).toBe(true);
    expect(
      byRule("photon-ads/ads-0004-operation-resource-shape").some(
        (m) => m.includes("float-error-ops") && m.includes('Operation "error.status"'),
      ),
    ).toBe(true);
    expect(
      byRule("photon-ads/ads-0004-accepted-operation-headers").some(
        (m) => m.includes("legacy-trigger") && m.includes('declare a "Location" header'),
      ),
    ).toBe(true);
    expect(
      byRule("photon-ads/ads-0004-operation-cancel-method").some((m) =>
        m.includes("must declare a 200 JSON response"),
      ),
    ).toBe(true);
  });

  it("reports overlapping status branches in oneOf unions while allowing anyOf and disjoint multi-type or multi-action oneOf unions", async () => {
    const pathParam = (name: string) => ({
      name,
      in: "path",
      required: true,
      schema: { type: "string" },
    });
    const validMultiDoc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/multi-type/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getMultiTypeOperation",
            responses: {
              "200": {
                description: "Disjoint operation types sharing status values in oneOf",
                content: {
                  "application/json": {
                    schema: {
                      oneOf: [
                        canonicalOperationBranch("pending", {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                          extraProperties: {
                            type: { type: "string", const: "plan.change" },
                          },
                        }),
                        canonicalOperationBranch("pending", {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                          extraProperties: {
                            type: { type: "string", const: "domain.verify" },
                          },
                        }),
                      ],
                    },
                  },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/anyof-overlap/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getAnyOfOverlapOperation",
            responses: {
              "200": {
                description: "anyOf permits overlapping branches",
                content: {
                  "application/json": {
                    schema: {
                      anyOf: [
                        canonicalOperationBranch("pending", {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                        }),
                        canonicalOperationBranch(["pending", "running"], {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                        }),
                      ],
                    },
                  },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/multi-action/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getMultiActionOneOfOperation",
            responses: {
              "200": {
                description: "Disjoint nextAction.type variants under requires_action",
                content: {
                  "application/json": {
                    schema: {
                      oneOf: [
                        canonicalOperationBranch("requires_action", {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                          extraRequired: ["nextAction"],
                          nextAction: {
                            type: "object",
                            required: ["type", "url"],
                            properties: {
                              type: { type: "string", const: "redirect" },
                              url: { type: "string", format: "uri" },
                            },
                          },
                        }),
                        canonicalOperationBranch("requires_action", {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                          extraRequired: ["nextAction"],
                          nextAction: {
                            type: "object",
                            required: ["type", "invoiceId"],
                            properties: {
                              type: { type: "string", const: "confirm_payment" },
                              invoiceId: { type: "string" },
                            },
                          },
                        }),
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const validRes = await lintOpenApi(validMultiDoc);
    expect(ads0004Problems(validRes.report)).toEqual([]);

    const overlapDoc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/overlap/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getOverlappingOneOfOperation",
            responses: {
              "200": {
                description: "oneOf branches overlapping on status pending",
                content: {
                  "application/json": {
                    schema: {
                      oneOf: [
                        canonicalOperationBranch("pending", {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                        }),
                        canonicalOperationBranch(["pending", "running"], {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                        }),
                      ],
                    },
                  },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/duplicate-branch/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getDuplicateOneOfOperation",
            responses: {
              "200": {
                description: "Identical oneOf branches overlapping on status running",
                content: {
                  "application/json": {
                    schema: {
                      oneOf: [
                        canonicalOperationBranch("running", {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                        }),
                        canonicalOperationBranch("running", {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                        }),
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const overlapRes = await lintOpenApi(overlapDoc);
    const invMessages = ads0004Problems(overlapRes.report)
      .filter((p) => p.ruleId === "photon-ads/ads-0004-operation-status-invariants")
      .map((p) => p.message);

    expect(
      invMessages.some(
        (m) => m.includes("overlap") && m.includes('matches status "pending" in multiple branches'),
      ),
    ).toBe(true);
    expect(
      invMessages.some(
        (m) =>
          m.includes("duplicate-branch") &&
          m.includes('matches status "running" in multiple branches'),
      ),
    ).toBe(true);
  });

  it("reports incomplete analysis instead of silently truncating when an Operation union exceeds the variant cap", async () => {
    const pathParam = (name: string) => ({
      name,
      in: "path",
      required: true,
      schema: { type: "string" },
    });
    const manyBranches = Array.from({ length: 260 }, (_, index) =>
      canonicalOperationBranch("pending", {
        completedAt: { type: "null" },
        response: { type: "null" },
        error: { type: "null" },
        extraProperties: {
          type: { type: "string", const: `resource_${index}.action` },
        },
      }),
    );
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/huge/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getHugeUnionOperation",
            responses: {
              "200": {
                description: "Union exceeding 256-variant cap",
                content: {
                  "application/json": {
                    schema: { oneOf: manyBranches },
                  },
                },
              },
            },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc);
    const messages = ads0004Problems(report).map((p) => p.message);
    expect(messages.some((m) => m.includes("256-variant union analysis cap"))).toBe(true);
  });

  it("handles OAS 3.0 allOf null narrowing, mixed-type enum intersections, disjoint numeric const oneOf branches, non-first redirect missing url, overflow 202 Operation discovery, and overflow error variants", async () => {
    const pathParam = (name: string) => ({
      name,
      in: "path",
      required: true,
      schema: { type: "string" },
    });

    // 1. Valid cases: OAS 3.0 nullable:true narrowed by allOf:[{type:object}],
    //    disjoint numeric const oneOf branches, and >256 non-Operation 202 branches.
    const nonOpBranches = Array.from({ length: 260 }, (_, index) => ({
      type: "object",
      required: ["id", "tag"],
      properties: {
        id: { type: "string" },
        tag: { type: "string", const: `item_${index}` },
      },
    }));
    const validOas30AndDisjointDoc = baseOpenApi({
      openapi: "3.0.3",
      paths: {
        "/v1/projects/{projectId}/oas30-narrowed/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getOas30AllOfObjectOnlyOp",
            summary: "OAS 3.0 nullable:true narrowed to object by allOf",
            responses: {
              "200": {
                description: "Object-only via allOf narrowing",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      nullable: true,
                      allOf: [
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
                            id: { type: "string" },
                            type: { type: "string", enum: ["plan.change"] },
                            status: { type: "string", enum: ["pending"] },
                            createdAt: { type: "string", format: "date-time" },
                            updatedAt: { type: "string", format: "date-time" },
                            completedAt: { type: "string", nullable: true, enum: [null] },
                            response: { type: "object", nullable: true, enum: [null] },
                            error: { type: "object", nullable: true, enum: [null] },
                          },
                        },
                      ],
                    },
                  },
                },
              },
              "404": { description: "Not found" },
            },
          },
        },
      },
    });
    const oas30Res = await lintOpenApi(validOas30AndDisjointDoc);
    expect(ads0004Problems(oas30Res.report)).toEqual([]);

    const validDisjointAndNonOpDoc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/phase-ops/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getDisjointPhaseOneOfOp",
            summary: "Pending oneOf branches disjoint on integer const phase",
            responses: {
              "200": {
                description: "Disjoint numeric const branches",
                content: {
                  "application/json": {
                    schema: {
                      oneOf: [
                        canonicalOperationBranch("pending", {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                          extraRequired: ["phase"],
                          extraProperties: {
                            phase: { type: "integer", const: 1 },
                          },
                        }),
                        canonicalOperationBranch("pending", {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                          extraRequired: ["phase"],
                          extraProperties: {
                            phase: { type: "integer", const: 2 },
                          },
                        }),
                      ],
                    },
                  },
                },
              },
              "404": { description: "Not found" },
            },
          },
        },
        "/v1/projects/{projectId}/non-op-union": {
          parameters: [pathParam("projectId")],
          post: {
            operationId: "startLargeNonOpUnion",
            summary: "Large 202 union with zero Operation fingerprints",
            responses: {
              "202": {
                description: "Non-operation union ignored even past variant cap",
                headers: {
                  Location: { schema: { type: "string", format: "uri" } },
                },
                content: {
                  "application/json": {
                    schema: { oneOf: nonOpBranches },
                  },
                },
              },
              "400": { description: "Bad request" },
            },
          },
        },
      },
    });
    const validDisjointRes = await lintOpenApi(validDisjointAndNonOpDoc);
    expect(ads0004Problems(validDisjointRes.report)).toEqual([]);

    // 2. Invalid cases: mixed-type enum intersection keeping 1 on pending response,
    //    non-first redirect variant missing url, 202 Operation past 256 non-op branches,
    //    and >256 distinct error variants.
    const manyErrorBranches = Array.from({ length: 260 }, (_, index) => ({
      type: "object",
      required: ["type", "title", "status", "code"],
      properties: {
        type: { type: "string", format: "uri" },
        title: { type: "string" },
        status: { type: "integer", const: 400 + (index % 100) },
        code: { type: "string", const: `err_${index}` },
      },
    }));
    const badEdgeDoc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/mixed-enum/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getMixedEnumPendingOp",
            responses: {
              "200": {
                description: "Pending response whose allOf enums share integer 1",
                content: {
                  "application/json": {
                    schema: {
                      allOf: [
                        canonicalOperationBranch("pending", {
                          completedAt: { type: "null" },
                          response: { enum: ["a", 1] },
                          error: { type: "null" },
                        }),
                        {
                          type: "object",
                          properties: {
                            response: { enum: ["b", 1] },
                          },
                        },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/non-first-redirect/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getNonFirstMissingUrlRedirectOp",
            responses: {
              "200": {
                description: "Non-first redirect nextAction variant missing url",
                content: {
                  "application/json": {
                    schema: canonicalOperationBranch("requires_action", {
                      completedAt: { type: "null" },
                      response: { type: "null" },
                      error: { type: "null" },
                      extraRequired: ["nextAction"],
                      nextAction: {
                        oneOf: [
                          {
                            type: "object",
                            required: ["type", "details"],
                            properties: {
                              type: { type: "string", const: "verify_dns" },
                              details: {
                                type: "object",
                                required: ["record"],
                                properties: { record: { type: "string" } },
                              },
                            },
                          },
                          {
                            type: "object",
                            required: ["type", "details"],
                            properties: {
                              type: { type: "string", const: "redirect" },
                              details: {
                                type: "object",
                                required: ["target"],
                                properties: { target: { type: "string" } },
                              },
                            },
                          },
                        ],
                      },
                    }),
                  },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/late-op-202": {
          parameters: [pathParam("projectId")],
          post: {
            operationId: "startLateOverflowOperation",
            responses: {
              "202": {
                description: "256 non-op branches followed by Operation branch without Location",
                content: {
                  "application/json": {
                    schema: {
                      oneOf: [
                        ...nonOpBranches.slice(0, 256),
                        canonicalOperationBranch("pending", {
                          completedAt: { type: "null" },
                          response: { type: "null" },
                          error: { type: "null" },
                        }),
                      ],
                    },
                  },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/huge-errors/operations/{operationId}": {
          parameters: [pathParam("projectId"), pathParam("operationId")],
          get: {
            operationId: "getHugeErrorUnionOp",
            responses: {
              "200": {
                description: "Failed operation with >256 distinct error variants",
                content: {
                  "application/json": {
                    schema: canonicalOperationBranch("failed", {
                      completedAt: { type: "string", format: "date-time" },
                      response: { type: "null" },
                      error: { oneOf: manyErrorBranches },
                    }),
                  },
                },
              },
            },
          },
        },
      },
    });

    const badRes = await lintOpenApi(badEdgeDoc);
    const badProblems = ads0004Problems(badRes.report);
    const msgsByRule = (ruleId: string) =>
      badProblems.filter((p) => p.ruleId === ruleId).map((p) => p.message);

    expect(
      msgsByRule("photon-ads/ads-0004-operation-status-invariants").some(
        (m) => m.includes("mixed-enum") && m.includes('must constrain "response" to null'),
      ),
    ).toBe(true);
    expect(
      msgsByRule("photon-ads/ads-0004-operation-status-invariants").some(
        (m) =>
          m.includes("non-first-redirect") &&
          m.includes('must declare required "url" string with "format: uri"'),
      ),
    ).toBe(true);
    expect(
      msgsByRule("photon-ads/ads-0004-accepted-operation-headers").some(
        (m) => m.includes("late-op-202") && m.includes('declare a "Location" header'),
      ),
    ).toBe(true);
    expect(
      msgsByRule("photon-ads/ads-0004-operation-resource-shape").some(
        (m) => m.includes("late-op-202") && m.includes("256-variant union analysis cap"),
      ),
    ).toBe(true);
    expect(
      msgsByRule("photon-ads/ads-0004-operation-resource-shape").some(
        (m) => m.includes("huge-errors") && m.includes('Operation "error" schema exceeds'),
      ),
    ).toBe(true);
  });

  it("allows valid non-Operation 202 responses with Location or x-photon-async across inline, $ref responses, and $ref path items", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/domains": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "createDomainLowerLocation",
            summary: "Lifecycle-bearing resource with lowercase location header",
            responses: {
              "202": {
                description: "Accepted",
                headers: {
                  location: { schema: { type: "string", format: "uri" } },
                },
              },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/projects/{projectId}/domains-ref-header": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "createDomainRefLocationHeader",
            summary: "Lifecycle-bearing resource with $ref Location header",
            responses: {
              "202": {
                description: "Accepted",
                headers: {
                  LOCATION: { $ref: "#/components/headers/LocationHeader" },
                },
              },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/projects/{projectId}/ref-location": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "startRefLocation",
            summary: "202 using $ref response with Location header",
            responses: {
              "202": { $ref: "#/components/responses/AcceptedWithLocation" },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/projects/{projectId}/spaces/{spaceId}/members": {
          parameters: [requiredPathParam("projectId"), requiredPathParam("spaceId")],
          post: {
            operationId: "addSpaceMember",
            summary: "Fire-and-forget event-reported mutation",
            responses: {
              "x-responses-meta": { note: "ignored extension on responses object" },
              "202": {
                description: "Queued; outcome delivered by event",
                "x-photon-async": {
                  outcome: "event",
                  events: [
                    "space.member.added",
                    "space.member.add_failed",
                    "platform.connection.status.changed",
                    "external-webhook.received",
                  ],
                },
              },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/projects/{projectId}/typing": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "sendTyping",
            summary: "Fire-and-forget no-outcome signal",
            responses: {
              "202": {
                description: "Accepted",
                "x-photon-async": {
                  outcome: "none",
                },
              },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/projects/{projectId}/ref-async": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "startRefAsync",
            summary: "202 using chained $ref response with x-photon-async",
            responses: {
              "202": { $ref: "#/components/responses/ChainedAcceptedAsync" },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/projects/{projectId}/ref-sibling-async": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "startRefSiblingAsync",
            summary: "202 using $ref response with OpenAPI 3.1 sibling x-photon-async",
            responses: {
              "202": {
                $ref: "#/components/responses/BareAccepted",
                "x-photon-async": {
                  outcome: "event",
                  events: ["message.read"],
                },
              },
              "400": { description: "Bad request" },
            },
          },
        },
        "/v1/projects/{projectId}/ref-path-async": {
          $ref: "#/components/pathItems/AsyncActionPath",
        },
      },
      components: {
        headers: {
          LocationHeader: {
            description: "Poll URL",
            schema: { type: "string", format: "uri" },
          },
        },
        responses: {
          AcceptedWithLocation: {
            description: "Accepted with Location",
            headers: {
              Location: { schema: { type: "string", format: "uri" } },
            },
          },
          AcceptedAsyncNone: {
            description: "Accepted fire-and-forget",
            "x-photon-async": { outcome: "none" },
          },
          ChainedAcceptedAsync: {
            $ref: "#/components/responses/AcceptedAsyncNone",
          },
          BareAccepted: {
            description: "Accepted",
          },
        },
        pathItems: {
          AsyncActionPath: {
            parameters: [requiredPathParam("projectId")],
            post: {
              operationId: "triggerRefPathAsync",
              summary: "Fire-and-forget via $ref path item",
              responses: {
                "202": {
                  description: "Accepted",
                  "x-photon-async": { outcome: "none" },
                },
                "400": { description: "Bad request" },
              },
            },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc);
    expect(ads0004Problems(report)).toEqual([]);
  });

  it("enforces ads-0004-accepted-location for missing declarations, mutual exclusivity, invalid x-photon-async, Operation 202 placement, and non-202 placement", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/missing-bodyless": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "missingBodyless202",
            responses: {
              "202": { description: "Missing Location and x-photon-async" },
            },
          },
        },
        "/v1/projects/{projectId}/missing-json": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "missingJson202",
            responses: {
              "202": {
                description: "Non-operation JSON without Location or x-photon-async",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: { queued: { type: "boolean" } },
                    },
                  },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/missing-ref-response": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "missingRefResponse202",
            responses: {
              "202": { $ref: "#/components/responses/BareAccepted" },
            },
          },
        },
        "/v1/projects/{projectId}/missing-ref-path": {
          $ref: "#/components/pathItems/MissingLocationPath",
        },
        "/v1/projects/{projectId}/both-inline": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "bothLocationAndAsyncInline",
            responses: {
              "202": {
                description: "Has both Location and x-photon-async",
                headers: {
                  location: { schema: { type: "string", format: "uri" } },
                },
                "x-photon-async": { outcome: "none" },
              },
            },
          },
        },
        "/v1/projects/{projectId}/both-ref-and-sibling": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "bothRefLocationAndSiblingAsync",
            responses: {
              "202": {
                $ref: "#/components/responses/AcceptedWithLocation",
                "x-photon-async": {
                  outcome: "event",
                  events: ["message.read"],
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/both-sibling-header-and-ref-async": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "bothSiblingHeaderAndRefAsync",
            responses: {
              "202": {
                $ref: "#/components/responses/AcceptedAsyncNone",
                headers: {
                  Location: { schema: { type: "string", format: "uri" } },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/invalid-none-with-events": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "invalidNoneWithEvents",
            responses: {
              "202": {
                description: "Invalid outcome none with events",
                "x-photon-async": {
                  outcome: "none",
                  events: ["message.read"],
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/invalid-event-empty": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "invalidEventEmpty",
            responses: {
              "202": {
                description: "Invalid outcome event with empty events",
                "x-photon-async": {
                  outcome: "event",
                  events: [],
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/invalid-event-regex-and-dup": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "invalidEventRegexAndDup",
            responses: {
              "202": {
                description: "Invalid event regex, duplicate, extra key",
                "x-photon-async": {
                  outcome: "event",
                  events: ["SingleWord", "message.read", "message.read"],
                  extraKey: true,
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/invalid-ref-async": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "invalidRefAsync",
            responses: {
              "202": {
                $ref: "#/components/responses/InvalidAsyncResponse",
              },
            },
          },
        },
        "/v1/projects/{projectId}/invalid-raw-sibling-over-valid-ref": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "invalidRawSiblingOverValidRef",
            responses: {
              "202": {
                $ref: "#/components/responses/AcceptedAsyncNone",
                "x-photon-async": { outcome: "bogus" },
              },
            },
          },
        },
        "/v1/projects/{projectId}/valid-raw-sibling-over-invalid-ref": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "validRawSiblingOverInvalidRef",
            responses: {
              "202": {
                $ref: "#/components/responses/InvalidAsyncResponse",
                "x-photon-async": { outcome: "none" },
              },
            },
          },
        },
        "/v1/projects/{projectId}/op-ref-response-with-async": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "startOpRefResponseWithAsync",
            responses: {
              "202": {
                $ref: "#/components/responses/AcceptedOpWithAsync",
              },
            },
          },
        },
        "/v1/projects/{projectId}/op-missing-location-only": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "startOpMissingLocationOnly",
            responses: {
              "202": {
                description: "Operation 202 missing Location without x-photon-async",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/PlanChangeOperation" },
                  },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/op-with-location-and-async": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "startOpWithLocationAndAsync",
            responses: {
              "202": {
                description: "Operation 202 declaring x-photon-async alongside Location",
                headers: {
                  Location: { schema: { type: "string", format: "uri" } },
                },
                "x-photon-async": { outcome: "none" },
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/PlanChangeOperation" },
                  },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/op-no-location-with-async": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "startOpNoLocationWithAsync",
            responses: {
              "202": {
                description: "Operation 202 missing Location and declaring x-photon-async",
                "x-photon-async": {
                  outcome: "event",
                  events: ["plan.changed"],
                },
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/PlanChangeOperation" },
                  },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/operations/{operationId}/cancel": {
          parameters: [requiredPathParam("projectId"), requiredPathParam("operationId")],
          post: {
            operationId: "cancelWithOperation202AndAsync",
            responses: {
              "200": {
                description: "Cancelled operation",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/PlanChangeOperation" },
                  },
                },
              },
              "202": {
                description: "Operation 202 on cancel route with x-photon-async and no Location",
                "x-photon-async": { outcome: "none" },
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/PlanChangeOperation" },
                  },
                },
              },
            },
          },
        },
        "/v1/projects/{projectId}/non-202-async": {
          parameters: [requiredPathParam("projectId")],
          get: {
            operationId: "getWithAsyncOn200",
            responses: {
              "200": {
                description: "200 with x-photon-async",
                "x-photon-async": { outcome: "none" },
              },
              "400": {
                description: "400 with x-photon-async",
                "x-photon-async": { outcome: "none" },
              },
            },
          },
          post: {
            operationId: "postWithAsyncOn201",
            responses: {
              "201": {
                $ref: "#/components/responses/AcceptedAsyncNone",
              },
            },
          },
          delete: {
            operationId: "deleteWithAsyncOn204",
            responses: {
              "204": {
                description: "204 with x-photon-async",
                "x-photon-async": { outcome: "none" },
              },
              "2XX": {
                description: "2XX wildcard with x-photon-async",
                "x-photon-async": { outcome: "none" },
              },
              default: {
                description: "default response with x-photon-async",
                "x-photon-async": { outcome: "none" },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          ...canonicalValidOperationComponents(),
          ProblemDetails: problemDetailsSchema(),
        },
        responses: {
          BareAccepted: {
            description: "Bare accepted response",
          },
          AcceptedWithLocation: {
            description: "Accepted with Location",
            headers: {
              Location: { schema: { type: "string", format: "uri" } },
            },
          },
          AcceptedAsyncNone: {
            description: "Accepted fire-and-forget",
            "x-photon-async": { outcome: "none" },
          },
          InvalidAsyncResponse: {
            description: "Malformed x-photon-async",
            "x-photon-async": "none",
          },
          AcceptedOpWithAsync: {
            description: "Operation 202 $ref response erroneously carrying x-photon-async",
            headers: {
              Location: { schema: { type: "string", format: "uri" } },
            },
            "x-photon-async": { outcome: "none" },
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/PlanChangeOperation" },
              },
            },
          },
        },
        pathItems: {
          MissingLocationPath: {
            parameters: [requiredPathParam("projectId")],
            post: {
              operationId: "postMissingOnRefPath",
              responses: {
                "202": { description: "Missing Location and x-photon-async" },
              },
            },
          },
        },
      },
    });

    const { exitCode, report } = await lintOpenApi(doc);
    expect(exitCode).toBe(1);

    const problems = ads0004Problems(report);
    const acceptedLocMsgs = problems
      .filter((p) => p.ruleId === "photon-ads/ads-0004-accepted-location")
      .map((p) => p.message);
    const acceptedOpHdrMsgs = problems
      .filter((p) => p.ruleId === "photon-ads/ads-0004-accepted-operation-headers")
      .map((p) => p.message);

    // Missing both Location and x-photon-async
    for (const pathPart of [
      "missing-bodyless",
      "missing-json",
      "missing-ref-response",
      "missing-ref-path",
    ]) {
      expect(
        acceptedLocMsgs.some(
          (m) => m.includes(pathPart) && m.includes('either a "Location" header'),
        ),
        `expected missing declaration diagnostic for ${pathPart}`,
      ).toBe(true);
    }

    // Mutual exclusivity: Location + x-photon-async
    for (const pathPart of [
      "both-inline",
      "both-ref-and-sibling",
      "both-sibling-header-and-ref-async",
    ]) {
      expect(
        acceptedLocMsgs.some(
          (m) => m.includes(pathPart) && m.includes('must not declare both a "Location" header'),
        ),
        `expected mutual-exclusivity diagnostic for ${pathPart}`,
      ).toBe(true);
    }

    // Invalid x-photon-async shapes (inline, $ref, raw sibling)
    expect(
      acceptedLocMsgs.some(
        (m) =>
          m.includes("invalid-none-with-events") &&
          m.includes('must not include "events" when "outcome" is "none"'),
      ),
    ).toBe(true);
    expect(
      acceptedLocMsgs.some(
        (m) =>
          m.includes("invalid-event-empty") &&
          m.includes('must declare a non-empty "events" array'),
      ),
    ).toBe(true);
    expect(
      acceptedLocMsgs.some(
        (m) => m.includes("invalid-event-regex-and-dup") && m.includes('"SingleWord"'),
      ),
    ).toBe(true);
    expect(
      acceptedLocMsgs.some(
        (m) => m.includes("invalid-event-regex-and-dup") && m.includes("duplicate event type name"),
      ),
    ).toBe(true);
    expect(
      acceptedLocMsgs.some(
        (m) => m.includes("invalid-event-regex-and-dup") && m.includes('"extraKey"'),
      ),
    ).toBe(true);
    expect(
      acceptedLocMsgs.some(
        (m) => m.includes("invalid-ref-async") && m.includes("must be an object"),
      ),
    ).toBe(true);
    expect(
      acceptedLocMsgs.some(
        (m) =>
          m.includes("invalid-raw-sibling-over-valid-ref") &&
          m.includes('"outcome" must be "event" or "none"'),
      ),
    ).toBe(true);
    expect(
      acceptedLocMsgs.some(
        (m) => m.includes("valid-raw-sibling-over-invalid-ref") && m.includes("must be an object"),
      ),
    ).toBe(true);
    expect(
      acceptedLocMsgs.some(
        (m) =>
          m.includes("op-ref-response-with-async") &&
          m.includes('Operation 202 Accepted response must not declare "x-photon-async"'),
      ),
    ).toBe(true);

    // Operation 202: missing Location reported ONLY once (by accepted-operation-headers),
    // while x-photon-async on Operation 202 is STILL flagged by accepted-location
    expect(acceptedOpHdrMsgs.some((m) => m.includes("op-missing-location-only"))).toBe(true);
    expect(acceptedLocMsgs.some((m) => m.includes("op-missing-location-only"))).toBe(false);

    expect(
      acceptedLocMsgs.some(
        (m) =>
          m.includes("op-with-location-and-async") &&
          m.includes('Operation 202 Accepted response must not declare "x-photon-async"'),
      ),
    ).toBe(true);
    expect(acceptedOpHdrMsgs.some((m) => m.includes("op-with-location-and-async"))).toBe(false);

    expect(acceptedOpHdrMsgs.some((m) => m.includes("op-no-location-with-async"))).toBe(true);
    const opNoLocWithAsyncLocMsgs = acceptedLocMsgs.filter((m) =>
      m.includes("op-no-location-with-async"),
    );
    expect(opNoLocWithAsyncLocMsgs).toHaveLength(1);
    expect(opNoLocWithAsyncLocMsgs[0]).toContain(
      'Operation 202 Accepted response must not declare "x-photon-async"',
    );

    expect(acceptedOpHdrMsgs.some((m) => m.includes("/operations/{operationId}/cancel"))).toBe(
      true,
    );
    const cancel202LocMsgs = acceptedLocMsgs.filter((m) =>
      m.includes("/operations/{operationId}/cancel"),
    );
    expect(cancel202LocMsgs).toHaveLength(1);
    expect(cancel202LocMsgs[0]).toContain(
      'Operation 202 Accepted response must not declare "x-photon-async"',
    );

    // Non-202 responses with x-photon-async
    for (const marker of ["(200)", "(400)", "(201)", "(204)", "(2XX)", "(default)"]) {
      expect(
        acceptedLocMsgs.some(
          (m) =>
            m.includes("non-202-async") &&
            m.includes(marker) &&
            m.includes("only allowed on non-Operation 202 Accepted responses"),
        ),
        `expected non-202 diagnostic for ${marker}`,
      ).toBe(true);
    }
  });

  it("supports path and method ignore entries on ads-0004-accepted-location and skips ADS-0012 synthetic internal stubs", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}/legacy-accepted": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "legacyAcceptedPost",
            responses: {
              "202": { description: "Ignored by path + method" },
            },
          },
          put: {
            operationId: "legacyAcceptedPut",
            responses: {
              "202": { description: "Not ignored — different method" },
            },
          },
        },
        "/v1/projects/{projectId}/legacy-path-only": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "legacyPathOnlyPost",
            responses: {
              "202": { description: "Ignored by path-only entry" },
            },
          },
        },
        "/v1/internal/callbacks/provider": {
          post: {
            operationId: "syntheticInternalWebhook",
            "x-photon-documented": false,
            responses: {
              "202": { description: "Synthetic stub missing Location and x-photon-async" },
              "200": {
                description: "Synthetic stub with x-photon-async on 200",
                "x-photon-async": { outcome: "none" },
              },
            },
          },
        },
        "/v1/internal/callbacks/mixed": {
          post: {
            operationId: "syntheticInternalMixedPost",
            "x-photon-documented": false,
            responses: {
              "202": { description: "Synthetic stub skipped" },
            },
          },
          put: {
            operationId: "documentedInternalMixedPut",
            responses: {
              "202": { description: "Documented operation still checked" },
            },
          },
        },
        "/v1/projects/{projectId}/public-undocumented": {
          parameters: [requiredPathParam("projectId")],
          post: {
            operationId: "publicWithUndocumentedFlag",
            "x-photon-documented": false,
            responses: {
              "202": { description: "Public path is NOT a synthetic internal stub" },
            },
          },
        },
      },
    });

    const configPath = await writeRedoclyConfig({
      "photon-ads/ads-0012-no-internal-paths": {
        severity: "error",
        allowUndocumentedInternal: true,
      },
      "photon-ads/ads-0004-accepted-location": {
        severity: "error",
        ignore: [
          {
            path: "/v1/projects/{projectId}/legacy-accepted",
            method: "post",
            reason: "Legacy accepted response pending migration",
          },
          {
            path: "/v1/projects/{projectId}/legacy-path-only",
            reason: "Legacy path pending migration",
          },
        ],
      },
    });

    const { exitCode, report } = await lintOpenApi(doc, configPath);
    expect(exitCode).toBe(1);

    const acceptedLocMsgs = ads0004Problems(report)
      .filter((p) => p.ruleId === "photon-ads/ads-0004-accepted-location")
      .map((p) => p.message);

    // Ignored entries produce no diagnostics
    expect(
      acceptedLocMsgs.some((m) => m.includes('POST "/v1/projects/{projectId}/legacy-accepted"')),
    ).toBe(false);
    expect(acceptedLocMsgs.some((m) => m.includes("legacy-path-only"))).toBe(false);

    // Non-ignored method on same path still reports
    expect(
      acceptedLocMsgs.some((m) => m.includes('PUT "/v1/projects/{projectId}/legacy-accepted"')),
    ).toBe(true);

    // ADS-0012 synthetic internal stubs are skipped cleanly
    expect(acceptedLocMsgs.some((m) => m.includes("/v1/internal/callbacks/provider"))).toBe(false);
    expect(acceptedLocMsgs.some((m) => m.includes('POST "/v1/internal/callbacks/mixed"'))).toBe(
      false,
    );

    // Non-synthetic operations are still checked
    expect(acceptedLocMsgs.some((m) => m.includes('PUT "/v1/internal/callbacks/mixed"'))).toBe(
      true,
    );
    expect(
      acceptedLocMsgs.some((m) => m.includes("/v1/projects/{projectId}/public-undocumented")),
    ).toBe(true);
  });
});
