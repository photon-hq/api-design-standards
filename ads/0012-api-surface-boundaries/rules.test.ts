import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";
import {
  isSyntheticInternalOperation,
  isSyntheticInternalPathItem,
  isValidInternalCallbackPath,
} from "../../src/openapi-utils.js";
import { isolateFromAds0013 } from "../0013-api-versioning/test-helpers.js";
import {
  ADS_0012_METADATA,
  AUDIENCE_EXTENSIONS,
  findInternalPathSegments,
  isAudienceExtension,
  isReservedInternalSegment,
  isSessionOnlySecurity,
  normalizeSurfaceOrigin,
  parseAudienceExtensionNames,
} from "./rules.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const REDOCLY_BIN = resolve(REPO_ROOT, "node_modules/.bin/redocly");
const REDOCLY_CONFIG = resolve(REPO_ROOT, "redocly.yaml");
const PLUGIN_DIST = resolve(REPO_ROOT, "dist/src/redocly-plugin.js");
const VALID_FIXTURE = resolve(REPO_ROOT, "test/fixtures/valid-openapi.yaml");
const NO_INTERNAL_RULE_ID = "photon-ads/ads-0012-no-internal-paths";
const SURFACE_BOUNDARIES_RULE_ID = "photon-ads/ads-0012-surface-boundaries";
const AUDIENCE_RULE_ID = "photon-ads/ads-0012-no-audience-extensions";
const API_ORIGIN = "https://api.example.com";
const DASHBOARD_ORIGIN = "https://dashboard.example.com/api";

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

async function writeGateRedoclyConfig(overrides: Record<string, unknown> = {}): Promise<string> {
  return writeRedoclyConfig({
    [NO_INTERNAL_RULE_ID]: {
      severity: "error",
      allowUndocumentedInternal: true,
    },
    [SURFACE_BOUNDARIES_RULE_ID]: {
      severity: "error",
      apiOrigins: [API_ORIGIN],
      dashboardOrigins: [DASHBOARD_ORIGIN],
    },
    ...overrides,
  });
}

function baseOpenApi(overrides: {
  openapi?: string;
  servers?: unknown[];
  security?: unknown[];
  paths?: Record<string, unknown>;
  components?: Record<string, unknown>;
  webhooks?: Record<string, unknown>;
}): Record<string, unknown> {
  return {
    openapi: overrides.openapi ?? "3.1.0",
    info: {
      title: "Surface Boundaries Test API",
      version: "1.0.0",
      description: "Test specification for ADS-0012.",
      license: {
        name: "Apache-2.0",
        url: "https://www.apache.org/licenses/LICENSE-2.0",
      },
    },
    servers: overrides.servers ?? [{ url: API_ORIGIN }],
    ...(overrides.security !== undefined ? { security: overrides.security } : {}),
    paths: overrides.paths ?? {},
    ...(overrides.components ? { components: overrides.components } : {}),
    ...(overrides.webhooks ? { webhooks: overrides.webhooks } : {}),
  };
}

function okGet(operationId: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    operationId,
    summary: `Operation ${operationId}`,
    responses: {
      "200": {
        description: "OK",
        content: {
          "application/json": {
            schema: { type: "object", properties: { ok: { type: "boolean" } } },
          },
        },
      },
    },
    ...extra,
  };
}

function okPost(operationId: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    operationId,
    summary: `Operation ${operationId}`,
    responses: {
      "200": {
        description: "OK",
        content: {
          "application/json": {
            schema: { type: "object", properties: { accepted: { type: "boolean" } } },
          },
        },
      },
    },
    ...extra,
  };
}

function syntheticStub(
  operationId: string,
  servers: string[] = [API_ORIGIN],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    operationId,
    summary: `Undocumented routed endpoint ${operationId}`,
    "x-photon-documented": false,
    servers: servers.map((url) => ({ url })),
    responses: {
      "200": {
        description: "Undocumented routed endpoint",
      },
    },
    ...extra,
  };
}

function problemsByRule(report: RedoclyJsonReport, ruleId: string): RedoclyJsonProblem[] {
  return report.problems.filter((problem) => problem.ruleId === ruleId);
}

function photonAdsProblems(report: RedoclyJsonReport): RedoclyJsonProblem[] {
  return report.problems.filter((problem) => problem.ruleId.startsWith("photon-ads/"));
}

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "photon-ads-0012-"));
});

afterAll(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

describe("ADS-0012 unit helpers", () => {
  it("exports metadata for the three ADS-0012 rules", () => {
    expect(ADS_0012_METADATA.ads).toBe("0012");
    expect(ADS_0012_METADATA.slug).toBe("ads-0012");
    expect(ADS_0012_METADATA.folder).toBe("0012-api-surface-boundaries");
    expect(ADS_0012_METADATA.rules).toHaveLength(3);
    expect(ADS_0012_METADATA.rules[0]?.name).toBe("ads-0012-no-internal-paths");
    expect(ADS_0012_METADATA.rules[0]?.id).toBe(NO_INTERNAL_RULE_ID);
    expect(ADS_0012_METADATA.rules[0]?.severity).toBe("error");
    expect(ADS_0012_METADATA.rules[1]?.name).toBe("ads-0012-surface-boundaries");
    expect(ADS_0012_METADATA.rules[1]?.id).toBe(SURFACE_BOUNDARIES_RULE_ID);
    expect(ADS_0012_METADATA.rules[1]?.severity).toBe("error");
    expect(ADS_0012_METADATA.rules[2]?.name).toBe("ads-0012-no-audience-extensions");
    expect(ADS_0012_METADATA.rules[2]?.id).toBe(AUDIENCE_RULE_ID);
    expect(ADS_0012_METADATA.rules[2]?.severity).toBe("error");
  });

  it("matches the reviewed audience extensions case-insensitively and adds configured names", () => {
    const defaults = parseAudienceExtensionNames({});
    expect([...defaults]).toEqual([...AUDIENCE_EXTENSIONS]);
    expect(isAudienceExtension("x-internal", defaults)).toBe(true);
    expect(isAudienceExtension("X-Internal", defaults)).toBe(true);
    expect(isAudienceExtension("x-photon-audience", defaults)).toBe(true);
    expect(isAudienceExtension("x-photon-behavior", defaults)).toBe(false);
    expect(isAudienceExtension("x-enumDescriptions", defaults)).toBe(false);
    expect(isAudienceExtension("x-partner-only", defaults)).toBe(false);

    const configured = parseAudienceExtensionNames({
      names: [" X-Partner-Only ", "beta", 42, "x-beta-audience"],
    });
    expect(isAudienceExtension("x-partner-only", configured)).toBe(true);
    expect(isAudienceExtension("x-beta-audience", configured)).toBe(true);
    expect(isAudienceExtension("beta", configured)).toBe(false);
    expect(isAudienceExtension("x-internal", configured)).toBe(true);
  });

  it("matches only exact static internal segments case-insensitively", () => {
    expect(isReservedInternalSegment("internal")).toBe(true);
    expect(isReservedInternalSegment("Internal")).toBe(true);
    expect(isReservedInternalSegment("INTERNAL")).toBe(true);

    expect(isReservedInternalSegment("{internal}")).toBe(false);
    expect(isReservedInternalSegment("{internalId}")).toBe(false);
    expect(isReservedInternalSegment("international-rates")).toBe(false);
    expect(isReservedInternalSegment("internal-tools")).toBe(false);
    expect(isReservedInternalSegment("non-internal")).toBe(false);
    expect(isReservedInternalSegment("internalize")).toBe(false);
    expect(isReservedInternalSegment("projects")).toBe(false);
  });

  it("finds reserved internal segments across path templates", () => {
    expect(findInternalPathSegments("/")).toEqual([]);
    expect(findInternalPathSegments("/v1/projects")).toEqual([]);
    expect(findInternalPathSegments("/v1/projects/{internalId}")).toEqual([]);
    expect(findInternalPathSegments("/v1/projects/{internal}")).toEqual([]);
    expect(findInternalPathSegments("/v1/international-rates")).toEqual([]);
    expect(findInternalPathSegments("/v1/internal-tools")).toEqual([]);

    expect(findInternalPathSegments("/v1/internal")).toEqual(["internal"]);
    expect(findInternalPathSegments("/v1/internal/")).toEqual(["internal"]);
    expect(findInternalPathSegments("/v1/internal/provider/events")).toEqual(["internal"]);
    expect(findInternalPathSegments("/v1/Internal/foo")).toEqual(["Internal"]);
    expect(findInternalPathSegments("/v1/INTERNAL/webhooks")).toEqual(["INTERNAL"]);
    expect(findInternalPathSegments("/internal/health")).toEqual(["internal"]);
    expect(findInternalPathSegments("/v1/projects/{projectId}/internal/preview")).toEqual([
      "internal",
    ]);
    expect(findInternalPathSegments("/v1//internal//projects/Internal")).toEqual([
      "internal",
      "Internal",
    ]);
  });

  it("identifies valid /v1/internal/... callback paths and synthetic Tier 3 stubs", () => {
    expect(isValidInternalCallbackPath("/v1/internal/provider/events")).toBe(true);
    expect(isValidInternalCallbackPath("/v1/internal/provider")).toBe(true);
    expect(isValidInternalCallbackPath("/v1/internal/webhooks/{provider}")).toBe(true);
    expect(isValidInternalCallbackPath("/v1/internal/provider/events/")).toBe(true);
    expect(isValidInternalCallbackPath("/v1/internal/Provider/Events")).toBe(true);

    expect(isValidInternalCallbackPath("/v1/internal")).toBe(false);
    expect(isValidInternalCallbackPath("/v1/internal/")).toBe(false);
    expect(isValidInternalCallbackPath("/v1/internal///")).toBe(false);
    expect(isValidInternalCallbackPath("/v1/internal/   ")).toBe(false);
    expect(isValidInternalCallbackPath("/v1/Internal/provider/events")).toBe(false);
    expect(isValidInternalCallbackPath("/V1/internal/provider/events")).toBe(false);
    expect(isValidInternalCallbackPath("/internal/provider/events")).toBe(false);
    expect(isValidInternalCallbackPath("/v1/projects/{projectId}/internal/preview")).toBe(false);
    expect(isValidInternalCallbackPath("/v2/internal/provider/events")).toBe(false);

    expect(
      isSyntheticInternalOperation("/v1/internal/provider/events", {
        "x-photon-documented": false,
      }),
    ).toBe(true);
    expect(
      isSyntheticInternalOperation("/v1/internal/provider/events", {
        "x-photon-documented": true,
      }),
    ).toBe(false);
    expect(isSyntheticInternalOperation("/v1/internal/provider/events", {})).toBe(false);
    expect(
      isSyntheticInternalOperation("/v1/internal/provider/events", {
        "x-photon-documented": "false",
      }),
    ).toBe(false);
    expect(
      isSyntheticInternalOperation("/v1/projects/preview", {
        "x-photon-documented": false,
      }),
    ).toBe(false);
    expect(
      isSyntheticInternalOperation("/v1/internal/", {
        "x-photon-documented": false,
      }),
    ).toBe(false);
    expect(isSyntheticInternalOperation("/v1/internal/provider/events", null)).toBe(false);

    expect(
      isSyntheticInternalPathItem("/v1/internal/provider/events", {
        post: { "x-photon-documented": false },
      }),
    ).toBe(true);
    expect(isSyntheticInternalPathItem("/v1/internal/provider/events", {})).toBe(false);
    expect(
      isSyntheticInternalPathItem("/v1/internal/provider/events", {
        post: { "x-photon-documented": false },
        get: {},
      }),
    ).toBe(false);
  });

  it("normalizes surface origins cleanly while preserving path prefix case", () => {
    expect(normalizeSurfaceOrigin("https://api.example.com")).toBe("https://api.example.com");
    expect(normalizeSurfaceOrigin("  HTTPS://API.Example.COM///  ")).toBe(
      "https://api.example.com",
    );
    expect(normalizeSurfaceOrigin("https://api.example.com:443/")).toBe("https://api.example.com");
    expect(normalizeSurfaceOrigin("http://api.example.com:80/")).toBe("http://api.example.com");
    expect(normalizeSurfaceOrigin("https://api.example.com:8443/api/")).toBe(
      "https://api.example.com:8443/api",
    );
    expect(normalizeSurfaceOrigin("HTTPS://Dashboard.Example.COM/Api/V1///")).toBe(
      "https://dashboard.example.com/Api/V1",
    );
    expect(normalizeSurfaceOrigin("https://{env}.Example.COM/Api/")).toBe(
      "https://{env}.example.com/Api",
    );
    expect(normalizeSurfaceOrigin("/api/")).toBe("/api");
    expect(normalizeSurfaceOrigin("/")).toBe("/");
    expect(normalizeSurfaceOrigin("")).toBeNull();
    expect(normalizeSurfaceOrigin("   ")).toBeNull();
  });

  it("detects browser-session-only security requirements accurately", () => {
    const defaultSchemes = new Set(["sessionCookie"]);
    expect(isSessionOnlySecurity([{ sessionCookie: [] }], defaultSchemes)).toBe(true);
    expect(isSessionOnlySecurity([{ sessionCookie: ["read"] }], defaultSchemes)).toBe(true);
    expect(isSessionOnlySecurity([{ sessionCookie: [] }, { bearerAuth: [] }], defaultSchemes)).toBe(
      false,
    );
    expect(isSessionOnlySecurity([{ sessionCookie: [], bearerAuth: [] }], defaultSchemes)).toBe(
      true,
    );
    expect(isSessionOnlySecurity([{ sessionCookie: [], csrfToken: [] }], defaultSchemes)).toBe(
      true,
    );
    expect(
      isSessionOnlySecurity(
        [{ sessionCookie: [], bearerAuth: [] }, { apiKeyAuth: [] }],
        defaultSchemes,
      ),
    ).toBe(false);
    expect(isSessionOnlySecurity([{ sessionCookie: [] }, {}], defaultSchemes)).toBe(false);
    expect(isSessionOnlySecurity([{}], defaultSchemes)).toBe(false);
    expect(isSessionOnlySecurity([], defaultSchemes)).toBe(false);
    expect(isSessionOnlySecurity(undefined, defaultSchemes)).toBe(false);
    expect(isSessionOnlySecurity(null, defaultSchemes)).toBe(false);

    const multiSchemes = new Set(["browserSession", "csrfHeader"]);
    expect(isSessionOnlySecurity([{ browserSession: [], csrfHeader: [] }], multiSchemes)).toBe(
      true,
    );
    expect(isSessionOnlySecurity([{ browserSession: [] }, { csrfHeader: [] }], multiSchemes)).toBe(
      true,
    );
    expect(isSessionOnlySecurity([{ sessionCookie: [] }], new Set())).toBe(false);
  });
});

describe("ADS-0012 standalone mode (no configured origins)", () => {
  it("passes the repository valid OpenAPI fixture with zero errors and zero warnings", () => {
    const { exitCode, report } = runRedoclyLint(VALID_FIXTURE);
    expect(exitCode).toBe(0);
    expect(report.totals.errors).toBe(0);
    expect(report.totals.warnings).toBe(0);
    expect(problemsByRule(report, NO_INTERNAL_RULE_ID)).toEqual([]);
    expect(problemsByRule(report, SURFACE_BOUNDARIES_RULE_ID)).toEqual([]);
  });

  it("allows valid public paths, parameter names containing internal, non-exact segments, extensions, and OAS 3.1 webhooks", async () => {
    const doc = baseOpenApi({
      paths: {
        "x-internal": true,
        "/v1/projects": {
          get: okGet("listProjects"),
        },
        "/v1/projects/{internalId}": {
          parameters: [
            {
              name: "internalId",
              in: "path",
              required: true,
              description: "Identifier containing the word internal.",
              schema: { type: "string" },
            },
          ],
          get: okGet("getByInternalId"),
        },
        "/v1/projects/{internal}": {
          parameters: [
            {
              name: "internal",
              in: "path",
              required: true,
              description: "Parameter named internal.",
              schema: { type: "string" },
            },
          ],
          get: okGet("getByInternalParam"),
        },
        "/v1/international-rates": {
          get: okGet("listInternationalRates"),
        },
        "/v1/internal-tools": {
          get: okGet("listInternalTools"),
        },
        "/v1/non-internal": {
          get: okGet("listNonInternal"),
        },
      },
      webhooks: {
        internal: {
          post: okPost("onInternalEvent"),
        },
      },
    });

    const { report } = await lintOpenApi(doc);
    expect(problemsByRule(report, NO_INTERNAL_RULE_ID)).toEqual([]);
    expect(problemsByRule(report, SURFACE_BOUNDARIES_RULE_ID)).toEqual([]);
  });

  it("no-ops ads-0012-surface-boundaries when no origins are configured while still enforcing ads-0012-no-internal-paths and ADS-0001..0007 on non-internal routes", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/internal/provider/events": {
          post: syntheticStub("postStandaloneInternal", [DASHBOARD_ORIGIN]),
        },
        "/v1/session-only-standalone": {
          get: okGet("getStandaloneSession", {
            security: [{ sessionCookie: [] }],
            servers: [{ url: API_ORIGIN }],
          }),
        },
        "/v1/bad_name/{id}": {
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          get: syntheticStub("getUndocumentedBadNonInternal", [API_ORIGIN], {
            requestBody: {
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      undescribedField: { type: "string" },
                    },
                  },
                },
              },
            },
          }),
        },
      },
    });

    const { exitCode, report } = await lintOpenApi(doc);
    expect(exitCode).toBe(1);
    expect(problemsByRule(report, SURFACE_BOUNDARIES_RULE_ID)).toEqual([]);
    expect(problemsByRule(report, NO_INTERNAL_RULE_ID)).toHaveLength(1);
    expect(problemsByRule(report, NO_INTERNAL_RULE_ID)[0]?.location?.[0]?.pointer).toBe(
      "#/paths/~1v1~1internal~1provider~1events",
    );
    expect(problemsByRule(report, "photon-ads/ads-0001-path-param-naming").length).toBeGreaterThan(
      0,
    );
    expect(problemsByRule(report, "photon-ads/ads-0005-url-path-naming").length).toBeGreaterThan(0);
    expect(
      problemsByRule(report, "photon-ads/ads-0008-parameter-description").length,
    ).toBeGreaterThan(0);
    expect(
      problemsByRule(report, "photon-ads/ads-0008-request-body-property-description").length,
    ).toBeGreaterThan(0);
  });

  it("rejects /v1/internal, case variants, root /internal, nested internal segments, trailing slashes, and $ref path items", async () => {
    const doc = baseOpenApi({
      paths: {
        "/v1/internal": {
          post: okPost("postInternalRoot"),
        },
        "/v1/internal/provider/events": {
          post: okPost("postProviderEvents"),
        },
        "/v1/Internal/foo": {
          post: okPost("postMixedCaseInternal"),
        },
        "/v1/INTERNAL/webhooks/": {
          post: okPost("postUpperCaseInternal"),
        },
        "/internal/health": {
          get: okGet("getInternalHealth"),
        },
        "/v1/projects/{projectId}/internal/preview": {
          parameters: [
            {
              name: "projectId",
              in: "path",
              required: true,
              description: "Project ID.",
              schema: { type: "string" },
            },
          ],
          get: okGet("getNestedInternalPreview"),
        },
        "/v1/internal/projects/internal": {
          post: okPost("postRepeatedInternal"),
        },
        "/v1/internal/ref-events": {
          $ref: "#/components/pathItems/ProviderCallback",
        },
        "/v1/internal/empty": {},
      },
      components: {
        pathItems: {
          ProviderCallback: {
            post: okPost("postRefCallback"),
          },
        },
      },
    });

    const { exitCode, report } = await lintOpenApi(doc);
    expect(exitCode).toBe(1);

    const problems = problemsByRule(report, NO_INTERNAL_RULE_ID);
    expect(problems).toHaveLength(9);
    expect(problems.every((problem) => problem.severity === "error")).toBe(true);
    expect(problems.every((problem) => problem.location?.[0]?.reportOnKey === true)).toBe(true);

    const byPointer = new Map(
      problems.map((problem) => [problem.location?.[0]?.pointer, problem.message]),
    );
    expect(byPointer.get("#/paths/~1v1~1internal")).toContain('segment "internal"');
    expect(byPointer.get("#/paths/~1v1~1internal~1provider~1events")).toContain(
      'Path "/v1/internal/provider/events"',
    );
    expect(byPointer.get("#/paths/~1v1~1Internal~1foo")).toContain('segment "Internal"');
    expect(byPointer.get("#/paths/~1v1~1INTERNAL~1webhooks~1")).toContain('segment "INTERNAL"');
    expect(byPointer.get("#/paths/~1internal~1health")).toContain('Path "/internal/health"');
    expect(byPointer.get("#/paths/~1v1~1projects~1{projectId}~1internal~1preview")).toContain(
      'Path "/v1/projects/{projectId}/internal/preview"',
    );
    expect(byPointer.get("#/paths/~1v1~1internal~1projects~1internal")).toContain(
      'Path "/v1/internal/projects/internal"',
    );
    expect(byPointer.get("#/paths/~1v1~1internal~1ref-events")).toContain(
      'Path "/v1/internal/ref-events"',
    );
    expect(byPointer.get("#/paths/~1v1~1internal~1empty")).toContain('Path "/v1/internal/empty"');
  });

  it("enforces ads-0012-no-internal-paths on OpenAPI 3.0 documents as well", async () => {
    const doc = baseOpenApi({
      openapi: "3.0.3",
      paths: {
        "/v1/internal/callbacks": {
          post: okPost("postOas30Callback"),
        },
        "/v1/projects": {
          get: okGet("listOas30Projects"),
        },
      },
    });

    const { exitCode, report } = await lintOpenApi(doc);
    expect(exitCode).toBe(1);
    const problems = problemsByRule(report, NO_INTERNAL_RULE_ID);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.message).toContain('Path "/v1/internal/callbacks"');
  });

  it("supports declarative path and method ignore overrides, severity overrides, and malformed ignore resilience on ads-0012-no-internal-paths", async () => {
    const configPath = await writeRedoclyConfig({
      [NO_INTERNAL_RULE_ID]: {
        severity: "error",
        ignore: [
          {
            path: "/v1/internal/waived-all/",
            reason: "Temporary migration waiver for entire path",
          },
          {
            path: "/v1/internal/waived-post-only",
            method: "POST",
            reason: "Single-method waiver covering the only declared operation",
          },
          {
            path: "/v1/internal/waived-ref-post",
            method: "post",
            reason: "Single-method waiver covering a $ref path item",
          },
          {
            path: "/v1/internal/partially-waived",
            method: "post",
            reason: "Only POST is waived; GET must still trigger",
          },
          {
            path: "/v1/internal/empty-method-waived",
            method: "get",
            reason: "Method waiver on an operation-less path item must not suppress it",
          },
          "malformed-entry",
          null,
          {},
        ],
      },
    });

    const doc = baseOpenApi({
      paths: {
        "/v1/internal/waived-all": {
          post: okPost("postWaivedAll"),
          get: okGet("getWaivedAll"),
        },
        "/v1/internal/waived-post-only": {
          post: okPost("postWaivedOnly"),
        },
        "/v1/internal/waived-ref-post": {
          $ref: "#/components/pathItems/WaivedCallback",
        },
        "/v1/internal/partially-waived": {
          post: okPost("postPartiallyWaived"),
          get: okGet("getPartiallyWaived"),
        },
        "/v1/internal/empty-method-waived": {},
        "/v1/internal/unwaived": {
          post: okPost("postUnwaived"),
        },
      },
      components: {
        pathItems: {
          WaivedCallback: {
            post: okPost("postWaivedRef"),
          },
        },
      },
    });

    const { exitCode, report } = await lintOpenApi(doc, configPath);
    expect(exitCode).toBe(1);
    const problems = problemsByRule(report, NO_INTERNAL_RULE_ID);
    const pointers = problems.map((problem) => problem.location?.[0]?.pointer).sort();
    expect(pointers).toEqual([
      "#/paths/~1v1~1internal~1empty-method-waived",
      "#/paths/~1v1~1internal~1partially-waived",
      "#/paths/~1v1~1internal~1unwaived",
    ]);

    const warnConfigPath = await writeRedoclyConfig({ [NO_INTERNAL_RULE_ID]: "warn" });
    const warnResult = await lintOpenApi(
      baseOpenApi({
        paths: {
          "/v1/internal/provider/events": {
            post: okPost("postWarnEvent"),
          },
        },
      }),
      warnConfigPath,
    );
    const warnProblems = problemsByRule(warnResult.report, NO_INTERNAL_RULE_ID);
    expect(warnProblems).toHaveLength(1);
    expect(warnProblems[0]?.severity).toBe("warn");

    const offConfigPath = await writeRedoclyConfig({ [NO_INTERNAL_RULE_ID]: "off" });
    const offResult = await lintOpenApi(
      baseOpenApi({
        paths: {
          "/v1/internal/provider/events": {
            post: okPost("postOffEvent"),
          },
        },
      }),
      offConfigPath,
    );
    expect(problemsByRule(offResult.report, NO_INTERNAL_RULE_ID)).toEqual([]);
  });
});

describe("ADS-0012 unified Gate OpenAPI mode (parameterized origins & Tier 3 stubs)", () => {
  it("passes valid Tier 1 Public API, Tier 2 Dashboard-scoped, and Tier 3 undocumented callback stubs across ALL ADS-0001..0008 and ADS-0012 rules (including ADS-0008 parameter and request-body descriptions)", async () => {
    const configPath = await writeGateRedoclyConfig({
      ...isolateFromAds0013(),
      "photon-ads/ads-0003-create-idempotency-key": "off",
    });
    const doc = baseOpenApi({
      paths: {
        "/v1/projects/{projectId}": {
          parameters: [
            {
              name: "projectId",
              in: "path",
              required: true,
              description: "Project identifier.",
              schema: { type: "string" },
            },
          ],
          get: {
            operationId: "getProject",
            summary: "Get a project (Tier 1 Public API on both origins)",
            "x-photon-behavior": {
              readOnly: true,
              destructive: false,
              idempotent: true,
              openWorld: false,
            },
            servers: [{ url: API_ORIGIN }, { url: DASHBOARD_ORIGIN }],
            security: [{ bearerAuth: [] }, { sessionCookie: [] }],
            responses: {
              "200": {
                description: "Project details.",
                "x-photon-response": { kind: "resource" },
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/Project" },
                  },
                },
              },
            },
          },
        },
        "/v1/auth/mfa-enrollments": {
          post: {
            operationId: "createMfaEnrollment",
            summary: "Start browser MFA enrollment (Tier 2 Dashboard-scoped)",
            "x-photon-behavior": {
              readOnly: false,
              destructive: false,
              idempotent: false,
              openWorld: false,
            },
            servers: [{ url: DASHBOARD_ORIGIN }],
            security: [{ sessionCookie: [] }],
            responses: {
              "201": {
                description: "MFA enrollment created.",
                "x-photon-response": { kind: "resource" },
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/MfaEnrollment" },
                  },
                },
              },
            },
          },
        },
        "/v1/auth/mfa-enrollments/{mfaEnrollmentId}": {
          parameters: [
            {
              name: "mfaEnrollmentId",
              in: "path",
              required: true,
              description: "MFA enrollment identifier.",
              schema: { type: "string" },
            },
          ],
          get: {
            operationId: "getMfaEnrollment",
            summary: "Get browser MFA enrollment (Tier 2 Dashboard-scoped)",
            "x-photon-behavior": {
              readOnly: true,
              destructive: false,
              idempotent: true,
              openWorld: false,
            },
            servers: [{ url: DASHBOARD_ORIGIN }],
            security: [{ sessionCookie: [] }],
            responses: {
              "200": {
                description: "MFA enrollment.",
                "x-photon-response": { kind: "resource" },
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/MfaEnrollment" },
                  },
                },
              },
            },
          },
        },
        "/v1/internal/provider/events": {
          post: syntheticStub("handleProviderEvents", [API_ORIGIN], {
            parameters: [
              {
                name: "sig",
                in: "query",
                schema: { type: "string" },
              },
            ],
            requestBody: {
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      rawPayload: { type: "string" },
                    },
                  },
                },
              },
            },
          }),
        },
        "/v1/internal/provider_webhook/{id}": {
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              description: "Provider-mandated opaque parameter.",
              schema: { type: "string" },
            },
          ],
          get: syntheticStub("verifyProviderWebhook", [API_ORIGIN], {
            parameters: [
              {
                name: "Idempotency-Key",
                in: "header",
                required: true,
                description: "Provider header.",
                schema: { type: "string" },
              },
              {
                name: "offset",
                in: "query",
                required: false,
                description: "Provider offset.",
                schema: { type: "integer" },
              },
            ],
            responses: {
              "200": {
                description: "Provider challenge.",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: {
                        provider_id: { type: "string" },
                        resource: {
                          anyOf: [{ type: "string" }, { $ref: "#/components/schemas/Project" }],
                        },
                      },
                    },
                  },
                },
              },
            },
          }),
          patch: syntheticStub("patchProviderWebhook", [API_ORIGIN]),
        },
        "/v1/internal/provider_webhook/{providerId}/status": {
          parameters: [
            {
              name: "providerId",
              in: "path",
              required: true,
              description: "Conflicting parameter name under synthetic internal prefix.",
              schema: { type: "string" },
            },
          ],
          get: syntheticStub("getProviderWebhookStatus", [API_ORIGIN], {
            responses: {
              "200": {
                description: "Array payload.",
                content: {
                  "application/json": {
                    schema: { type: "array", items: { type: "string" } },
                  },
                },
              },
            },
          }),
        },
        "/v1/internal/create_sync/operations/{operationId}": {
          parameters: [
            {
              name: "operationId",
              in: "path",
              required: true,
              description: "Provider operation.",
              schema: { type: "string" },
            },
          ],
          delete: syntheticStub("deleteProviderOp", [API_ORIGIN], {
            responses: { "201": { description: "Provider-defined status" } },
          }),
        },
        "/v1/internal/ref-callback/{id}": {
          $ref: "#/components/pathItems/InternalRefCallback",
        },
      },
      components: {
        securitySchemes: {
          bearerAuth: {
            type: "http",
            scheme: "bearer",
          },
          sessionCookie: {
            type: "apiKey",
            in: "cookie",
            name: "session",
          },
        },
        pathItems: {
          InternalRefCallback: {
            parameters: [
              {
                name: "id",
                in: "path",
                required: true,
                description: "Callback identifier.",
                schema: { type: "string" },
              },
            ],
            post: syntheticStub("postRefInternalCallback", [API_ORIGIN], {
              responses: {
                "200": {
                  description: "Referenced internal callback payload.",
                  content: {
                    "application/json": {
                      schema: {
                        type: "object",
                        properties: {
                          provider_id: { type: "string" },
                          resource: {
                            anyOf: [{ type: "string" }, { $ref: "#/components/schemas/Project" }],
                          },
                        },
                      },
                    },
                  },
                },
              },
            }),
          },
        },
        schemas: {
          Project: {
            "x-photon-resource": { type: "projects.project" },
            type: "object",
            required: ["id", "name"],
            properties: {
              id: { type: "string", readOnly: true },
              name: { type: "string" },
            },
          },
          MfaEnrollment: {
            "x-photon-resource": { type: "auth.mfa-enrollment" },
            type: "object",
            required: ["id", "status"],
            properties: {
              id: { type: "string", readOnly: true },
              status: { type: "string" },
            },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc, configPath);
    expect(photonAdsProblems(report)).toEqual([]);
  });

  it("rejects documented /v1/internal/..., malformed internal paths, undocumented non-internal endpoints, internal routes on Dashboard origins, and session-only routes on API origins", async () => {
    const configPath = await writeGateRedoclyConfig();
    const doc = baseOpenApi({
      paths: {
        "/v1/internal/provider/documented": {
          post: okPost("postDocumentedInternal", {
            servers: [{ url: API_ORIGIN }],
          }),
        },
        "/v1/internal/mixed/{id}": {
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              description: "Mixed path parameter.",
              schema: { type: "string" },
            },
          ],
          post: syntheticStub("postMixedInternalStub", [API_ORIGIN]),
          get: okGet("getMixedInternalDocumented", {
            servers: [{ url: API_ORIGIN }],
          }),
        },
        "/v1/internal": {
          post: syntheticStub("postBareInternal", [API_ORIGIN]),
        },
        "/v1/internal/": {
          post: syntheticStub("postTrailingInternal", [API_ORIGIN]),
        },
        "/v1/Internal/provider/events": {
          post: syntheticStub("postMixedCaseInternal", [API_ORIGIN]),
        },
        "/internal/health": {
          get: syntheticStub("getRootInternal", [API_ORIGIN]),
        },
        "/v1/projects/{projectId}/internal/preview": {
          parameters: [
            {
              name: "projectId",
              in: "path",
              required: true,
              description: "Project ID.",
              schema: { type: "string" },
            },
          ],
          get: syntheticStub("getNestedInternal", [API_ORIGIN]),
        },
        "/v1/projects/preview": {
          get: syntheticStub("getUndocumentedPreview", [API_ORIGIN], {
            "x-photon-behavior": {
              readOnly: true,
              destructive: false,
              idempotent: true,
              openWorld: false,
            },
          }),
        },
        "/v1/internal/provider/dashboard-leak": {
          post: syntheticStub("postDashboardLeakedCallback", [API_ORIGIN, DASHBOARD_ORIGIN]),
        },
        "/v1/auth/session-leak": {
          get: okGet("getSessionLeakedOnApi", {
            servers: [{ url: API_ORIGIN }, { url: DASHBOARD_ORIGIN }],
            security: [{ sessionCookie: [] }],
          }),
        },
        "/v1/auth/session-and-bearer-leak": {
          get: okGet("getSessionAndBearerLeakedOnApi", {
            servers: [{ url: API_ORIGIN }],
            security: [{ sessionCookie: [], bearerAuth: [] }],
          }),
        },
        "/v1/public/dual-auth": {
          get: okGet("getDualAuthPublic", {
            servers: [{ url: API_ORIGIN }, { url: DASHBOARD_ORIGIN }],
            security: [{ sessionCookie: [] }, { bearerAuth: [] }],
          }),
        },
        "/v1/public/optional-session": {
          get: okGet("getOptionalSessionPublic", {
            servers: [{ url: API_ORIGIN }],
            security: [{ sessionCookie: [] }, {}],
          }),
        },
      },
    });

    const { exitCode, report } = await lintOpenApi(doc, configPath);
    expect(exitCode).toBe(1);

    const noInternalPointers = problemsByRule(report, NO_INTERNAL_RULE_ID)
      .map((problem) => problem.location?.[0]?.pointer)
      .sort();
    expect(noInternalPointers).toEqual([
      "#/paths/~1internal~1health",
      "#/paths/~1v1~1Internal~1provider~1events",
      "#/paths/~1v1~1internal",
      "#/paths/~1v1~1internal~1",
      "#/paths/~1v1~1internal~1mixed~1{id}",
      "#/paths/~1v1~1internal~1provider~1documented",
      "#/paths/~1v1~1projects~1{projectId}~1internal~1preview",
    ]);

    const boundaryProblems = problemsByRule(report, SURFACE_BOUNDARIES_RULE_ID);
    const boundaryEntries = boundaryProblems.map((problem) => ({
      pointer: problem.location?.[0]?.pointer,
      message: problem.message,
    }));

    expect(boundaryEntries.map((entry) => entry.pointer).sort()).toEqual([
      "#/paths/~1internal~1health/get",
      "#/paths/~1v1~1Internal~1provider~1events/post",
      "#/paths/~1v1~1auth~1session-and-bearer-leak/get",
      "#/paths/~1v1~1auth~1session-leak/get",
      "#/paths/~1v1~1internal/post",
      "#/paths/~1v1~1internal~1/post",
      "#/paths/~1v1~1internal~1provider~1dashboard-leak/post",
      "#/paths/~1v1~1projects~1preview/get",
      "#/paths/~1v1~1projects~1{projectId}~1internal~1preview/get",
    ]);

    const byPointer = new Map(boundaryEntries.map((entry) => [entry.pointer, entry.message]));
    expect(byPointer.get("#/paths/~1v1~1projects~1preview/get")).toContain(
      '"x-photon-documented": false',
    );
    expect(byPointer.get("#/paths/~1v1~1internal~1provider~1dashboard-leak/post")).toContain(
      DASHBOARD_ORIGIN,
    );
    expect(byPointer.get("#/paths/~1v1~1auth~1session-leak/get")).toContain(API_ORIGIN);
    expect(byPointer.get("#/paths/~1v1~1auth~1session-leak/get")).toContain('"sessionCookie"');

    // Undocumented non-internal GET stub produces only ads-0012-surface-boundaries (no noisy ADS-0001..0007 errors)
    const previewProblems = photonAdsProblems(report).filter((problem) =>
      problem.location?.[0]?.pointer?.startsWith("#/paths/~1v1~1projects~1preview"),
    );
    expect(previewProblems.map((problem) => problem.ruleId)).toEqual([SURFACE_BOUNDARIES_RULE_ID]);
  });

  it("retains ADS-0001 and ADS-0007 validation on component PathItems shared between internal callbacks and non-internal routes", async () => {
    const configPath = await writeGateRedoclyConfig();
    const doc = baseOpenApi({
      paths: {
        "/v1/internal/shared-callback": {
          $ref: "#/components/pathItems/SharedCallback",
        },
        "/v1/projects/shared-callback": {
          $ref: "#/components/pathItems/SharedCallback",
        },
      },
      components: {
        pathItems: {
          SharedCallback: {
            post: syntheticStub("postSharedCallback", [API_ORIGIN], {
              responses: {
                "200": {
                  description: "Shared payload.",
                  content: {
                    "application/json": {
                      schema: {
                        type: "object",
                        properties: {
                          provider_id: { type: "string" },
                          resource: {
                            anyOf: [{ type: "string" }, { $ref: "#/components/schemas/Project" }],
                          },
                        },
                      },
                    },
                  },
                },
              },
            }),
          },
        },
        schemas: {
          Project: {
            "x-photon-resource": { type: "projects.project" },
            type: "object",
            required: ["id"],
            properties: {
              id: { type: "string", readOnly: true },
            },
          },
        },
      },
    });

    const { exitCode, report } = await lintOpenApi(doc, configPath);
    expect(exitCode).toBe(1);
    expect(
      problemsByRule(report, "photon-ads/ads-0001-resource-primary-id").length,
    ).toBeGreaterThan(0);
    expect(
      problemsByRule(report, "photon-ads/ads-0007-no-polymorphic-expand").length,
    ).toBeGreaterThan(0);
  });

  it("retains validation for nested callback component refs, mixed $ref+local PathItems, and OpenAPI default root server '/'", async () => {
    const configPath = await writeGateRedoclyConfig();
    const doc = baseOpenApi({
      paths: {
        "/v1/internal/nested-shared": {
          $ref: "#/components/pathItems/NestedShared",
        },
        "/v1/projects/events": {
          post: okPost("postProjectEvents", {
            callbacks: {
              onEvent: {
                "{$request.body#/url}": {
                  post: {
                    callbacks: {
                      nested: {
                        "{$request.body#/nestedUrl}": {
                          $ref: "#/components/pathItems/NestedShared",
                        },
                      },
                    },
                    responses: { "200": { description: "OK" } },
                  },
                },
              },
            },
          }),
        },
        "/v1/internal/providers/{providerId}": {
          parameters: [
            {
              name: "providerId",
              in: "path",
              required: true,
              description: "Provider ID.",
              schema: { type: "string" },
            },
          ],
          get: okGet("getInternalProvider"),
        },
        "/v1/internal/providers/{integrationId}/status": {
          $ref: "#/components/pathItems/SyntheticPostOnly",
          parameters: [
            {
              name: "integrationId",
              in: "path",
              required: true,
              description: "Conflicting provider parameter name.",
              schema: { type: "string" },
            },
            {
              name: "filter",
              in: "query",
              required: false,
              description: "Local query parameter schema.",
              schema: {
                anyOf: [{ type: "string" }, { $ref: "#/components/schemas/Project" }],
              },
            },
          ],
          get: okGet("getInternalProviderStatus"),
        },
      },
      components: {
        pathItems: {
          SyntheticPostOnly: {
            post: syntheticStub("postSyntheticOnly", [API_ORIGIN]),
          },
          NestedShared: {
            post: syntheticStub("postNestedShared", [API_ORIGIN], {
              responses: {
                "200": {
                  description: "Nested shared payload.",
                  content: {
                    "application/json": {
                      schema: {
                        type: "object",
                        properties: {
                          nested_id: { type: "string" },
                          resource: {
                            anyOf: [{ type: "string" }, { $ref: "#/components/schemas/Project" }],
                          },
                        },
                      },
                    },
                  },
                },
              },
            }),
          },
        },
        schemas: {
          Project: {
            "x-photon-resource": { type: "projects.project" },
            type: "object",
            required: ["id"],
            properties: {
              id: { type: "string", readOnly: true },
            },
          },
        },
      },
    });

    const { report } = await lintOpenApi(doc, configPath);
    expect(
      problemsByRule(report, "photon-ads/ads-0001-path-param-consistency").length,
    ).toBeGreaterThan(0);
    expect(
      problemsByRule(report, "photon-ads/ads-0001-resource-primary-id").length,
    ).toBeGreaterThan(0);
    expect(
      problemsByRule(report, "photon-ads/ads-0007-no-polymorphic-expand").length,
    ).toBeGreaterThanOrEqual(2);

    // OpenAPI 3.1 default root server "/" when root servers is omitted or []
    const rootSlashConfig = await writeRedoclyConfig({
      [SURFACE_BOUNDARIES_RULE_ID]: {
        severity: "error",
        apiOrigins: ["/"],
      },
    });
    const omittedRootServersDoc: Record<string, unknown> = {
      openapi: "3.1.0",
      info: { title: "Default Server API", version: "1.0.0" },
      paths: {
        "/v1/default-server-session": {
          get: okGet("getDefaultServerSession", {
            security: [{ sessionCookie: [] }],
          }),
        },
      },
    };
    const emptyRootServersDoc: Record<string, unknown> = {
      ...omittedRootServersDoc,
      servers: [],
    };
    const omittedResult = await lintOpenApi(omittedRootServersDoc, rootSlashConfig);
    expect(problemsByRule(omittedResult.report, SURFACE_BOUNDARIES_RULE_ID)).toHaveLength(1);
    const emptyResult = await lintOpenApi(emptyRootServersDoc, rootSlashConfig);
    expect(problemsByRule(emptyResult.report, SURFACE_BOUNDARIES_RULE_ID)).toHaveLength(1);
  });

  it("enforces OpenAPI 3.1 servers and security precedence, origin normalization, server variables, and custom sessionSecuritySchemes", async () => {
    const configPath = await writeGateRedoclyConfig({
      [SURFACE_BOUNDARIES_RULE_ID]: {
        severity: "error",
        apiOrigins: ["  HTTPS://API.Example.COM///  "],
        dashboardOrigins: ["https://Dashboard.Example.COM/api/"],
        sessionSecuritySchemes: ["browserSession", "csrfToken"],
      },
    });

    const doc = baseOpenApi({
      servers: [{ url: "https://api.example.com:443/" }],
      security: [{ browserSession: [] }],
      paths: {
        "/v1/inherited-session-leak": {
          get: okGet("getInheritedSessionLeak"),
        },
        "/v1/operation-opts-out-security": {
          get: okGet("getOptOutSecurity", {
            security: [],
          }),
        },
        "/v1/path-overrides-server-to-dashboard": {
          servers: [{ url: "HTTPS://DASHBOARD.EXAMPLE.COM/api///" }],
          get: okGet("getPathServerDashboard"),
        },
        "/v1/op-overrides-path-server-to-api": {
          servers: [{ url: DASHBOARD_ORIGIN }],
          get: okGet("getOpServerApi", {
            servers: [{ url: "https://api.example.com/" }],
          }),
        },
        "/v1/op-empty-servers-clears-root": {
          get: okGet("getOpEmptyServers", {
            servers: [],
          }),
        },
        "/v1/case-sensitive-path-prefix-distinct": {
          get: okGet("getDistinctPathCase", {
            servers: [{ url: "https://dashboard.example.com/API" }],
          }),
        },
        "/v1/internal/provider/templated-dashboard": {
          servers: [
            {
              url: "https://{host}/api/",
              variables: {
                host: {
                  default: "Dashboard.Example.com",
                },
              },
            },
          ],
          post: {
            operationId: "postTemplatedDashboardCallback",
            summary: "Templated server resolving to dashboard origin",
            "x-photon-documented": false,
            responses: { "200": { description: "OK" } },
          },
        },
        "/v1/internal/provider/distinct-path-case": {
          post: syntheticStub("postDistinctPathCase", ["https://dashboard.example.com/API"]),
        },
        "/v1/custom-multi-session-leak": {
          get: okGet("getMultiSessionLeak", {
            security: [{ browserSession: [], csrfToken: [] }],
          }),
        },
      },
    });

    const { exitCode, report } = await lintOpenApi(doc, configPath);
    expect(exitCode).toBe(1);
    const pointers = problemsByRule(report, SURFACE_BOUNDARIES_RULE_ID)
      .map((problem) => problem.location?.[0]?.pointer)
      .sort();
    expect(pointers).toEqual([
      "#/paths/~1v1~1custom-multi-session-leak/get",
      "#/paths/~1v1~1inherited-session-leak/get",
      "#/paths/~1v1~1internal~1provider~1templated-dashboard/post",
      "#/paths/~1v1~1op-overrides-path-server-to-api/get",
    ]);
  });

  it("supports single-origin activation, ignore overrides, $ref path items, severity overrides, and malformed option resilience", async () => {
    const waivedConfig = await writeGateRedoclyConfig({
      [NO_INTERNAL_RULE_ID]: {
        severity: "error",
        allowUndocumentedInternal: true,
        ignore: [
          {
            path: "/v1/internal/mixed-waived",
            method: "get",
            reason: "Waived documented GET on mixed internal path",
          },
        ],
      },
      [SURFACE_BOUNDARIES_RULE_ID]: {
        severity: "error",
        apiOrigins: [API_ORIGIN],
        dashboardOrigins: [DASHBOARD_ORIGIN],
        ignore: [
          {
            path: "/v1/waived-session-leak",
            method: "get",
            reason: "Legacy session route migration waiver",
          },
          {
            path: "/v1/internal/waived-ref-leak",
            reason: "Path-wide waiver covering $ref path item",
          },
        ],
      },
    });

    const doc = baseOpenApi({
      paths: {
        "/v1/internal/mixed-waived": {
          post: syntheticStub("postMixedWaived", [API_ORIGIN]),
          get: okGet("getMixedWaived", { servers: [{ url: API_ORIGIN }] }),
        },
        "/v1/waived-session-leak": {
          get: okGet("getWaivedSessionLeak", {
            servers: [{ url: API_ORIGIN }],
            security: [{ sessionCookie: [] }],
          }),
          post: okPost("postUnwaivedSessionLeak", {
            servers: [{ url: API_ORIGIN }],
            security: [{ sessionCookie: [] }],
          }),
        },
        "/v1/internal/waived-ref-leak": {
          $ref: "#/components/pathItems/LeakedDashboardCallback",
        },
        "/v1/internal/unwaived-ref-leak": {
          $ref: "#/components/pathItems/LeakedDashboardCallback",
        },
      },
      components: {
        pathItems: {
          LeakedDashboardCallback: {
            post: syntheticStub("postLeakedRef", [DASHBOARD_ORIGIN]),
          },
        },
      },
    });

    const waivedResult = await lintOpenApi(doc, waivedConfig);
    expect(problemsByRule(waivedResult.report, NO_INTERNAL_RULE_ID)).toEqual([]);
    const waivedBoundaryPointers = problemsByRule(waivedResult.report, SURFACE_BOUNDARIES_RULE_ID)
      .map((problem) => problem.location?.[0]?.pointer)
      .sort();
    expect(waivedBoundaryPointers).toEqual([
      "#/paths/~1v1~1internal~1unwaived-ref-leak",
      "#/paths/~1v1~1waived-session-leak/post",
    ]);

    // Single-origin activation: only apiOrigins configured
    const apiOnlyConfig = await writeRedoclyConfig({
      [NO_INTERNAL_RULE_ID]: { severity: "error", allowUndocumentedInternal: true },
      [SURFACE_BOUNDARIES_RULE_ID]: {
        severity: "error",
        apiOrigins: [API_ORIGIN],
      },
    });
    const apiOnlyResult = await lintOpenApi(
      baseOpenApi({
        paths: {
          "/v1/internal/provider/events": {
            post: syntheticStub("postApiOnlyCheck", [DASHBOARD_ORIGIN]),
          },
          "/v1/session-only": {
            get: okGet("getApiOnlySession", {
              servers: [{ url: API_ORIGIN }],
              security: [{ sessionCookie: [] }],
            }),
          },
          "/v1/undoc-route": {
            get: syntheticStub("getApiOnlyUndoc", [DASHBOARD_ORIGIN]),
          },
        },
      }),
      apiOnlyConfig,
    );
    expect(
      problemsByRule(apiOnlyResult.report, SURFACE_BOUNDARIES_RULE_ID)
        .map((problem) => problem.location?.[0]?.pointer)
        .sort(),
    ).toEqual(["#/paths/~1v1~1session-only/get", "#/paths/~1v1~1undoc-route/get"]);

    // Single-origin activation: only dashboardOrigins configured + empty sessionSecuritySchemes
    const dashboardOnlyConfig = await writeRedoclyConfig({
      [NO_INTERNAL_RULE_ID]: { severity: "error", allowUndocumentedInternal: true },
      [SURFACE_BOUNDARIES_RULE_ID]: {
        severity: "error",
        dashboardOrigins: [DASHBOARD_ORIGIN],
        sessionSecuritySchemes: [],
      },
    });
    const dashboardOnlyResult = await lintOpenApi(
      baseOpenApi({
        paths: {
          "/v1/internal/provider/events": {
            post: syntheticStub("postDashboardOnlyCheck", [DASHBOARD_ORIGIN]),
          },
          "/v1/session-only": {
            get: okGet("getDashboardOnlySession", {
              servers: [{ url: API_ORIGIN }],
              security: [{ sessionCookie: [] }],
            }),
          },
        },
      }),
      dashboardOnlyConfig,
    );
    expect(
      problemsByRule(dashboardOnlyResult.report, SURFACE_BOUNDARIES_RULE_ID)
        .map((problem) => problem.location?.[0]?.pointer)
        .sort(),
    ).toEqual(["#/paths/~1v1~1internal~1provider~1events/post"]);

    // Malformed options fail safely without throwing
    const malformedConfig = await writeRedoclyConfig({
      [NO_INTERNAL_RULE_ID]: {
        severity: "error",
        allowUndocumentedInternal: "true",
      },
      [SURFACE_BOUNDARIES_RULE_ID]: {
        severity: "error",
        apiOrigins: "not-an-array",
        dashboardOrigins: [null, 42, "   "],
        sessionSecuritySchemes: 123,
      },
    });
    const malformedResult = await lintOpenApi(
      baseOpenApi({
        paths: {
          "/v1/internal/provider/events": {
            post: syntheticStub("postMalformedConfig", [DASHBOARD_ORIGIN]),
          },
        },
      }),
      malformedConfig,
    );
    expect(problemsByRule(malformedResult.report, NO_INTERNAL_RULE_ID)).toHaveLength(1);
    expect(problemsByRule(malformedResult.report, SURFACE_BOUNDARIES_RULE_ID)).toEqual([]);

    // Warn / off severity overrides on ads-0012-surface-boundaries (reusing identical fixture & origin options)
    const severityOverrideDoc = baseOpenApi({
      paths: {
        "/v1/session-warn": {
          get: okGet("getSessionWarn", {
            servers: [{ url: API_ORIGIN }],
            security: [{ sessionCookie: [] }],
          }),
        },
      },
    });
    const warnConfig = await writeGateRedoclyConfig({
      [SURFACE_BOUNDARIES_RULE_ID]: {
        severity: "warn",
        apiOrigins: [API_ORIGIN],
        dashboardOrigins: [DASHBOARD_ORIGIN],
      },
    });
    const warnResult = await lintOpenApi(severityOverrideDoc, warnConfig);
    const warnProblems = problemsByRule(warnResult.report, SURFACE_BOUNDARIES_RULE_ID);
    expect(warnProblems).toHaveLength(1);
    expect(warnProblems[0]?.severity).toBe("warn");

    const offConfig = await writeGateRedoclyConfig({
      [SURFACE_BOUNDARIES_RULE_ID]: {
        severity: "off",
        apiOrigins: [API_ORIGIN],
        dashboardOrigins: [DASHBOARD_ORIGIN],
      },
    });
    const offResult = await lintOpenApi(severityOverrideDoc, offConfig);
    expect(problemsByRule(offResult.report, SURFACE_BOUNDARIES_RULE_ID)).toEqual([]);
  });

  it("preserves component alias checks, inherited parameter checks, and mixed synthetic-plus-waived path exclusions", async () => {
    const gateConfig = await writeGateRedoclyConfig();

    // 1. File-qualified alias $ref from a documented route must keep the alias non-internal.
    const aliasFileName = "file-qualified-alias.yaml";
    const aliasSpecPath = join(tempDir, aliasFileName);
    const projectSchema = {
      "x-photon-resource": { type: "projects.project" },
      type: "object",
      required: ["id"],
      properties: { id: { type: "string", readOnly: true } },
    };
    const aliasDoc = baseOpenApi({
      paths: {
        "/v1/internal/provider/events": {
          $ref: "#/components/pathItems/AliasPath",
        },
        "/v1/projects/public-alias": {
          $ref: `./${aliasFileName}#/components/pathItems/AliasPath`,
        },
      },
      components: {
        schemas: { Project: projectSchema },
        pathItems: {
          AliasPath: {
            $ref: "#/components/pathItems/TargetPath",
            post: {
              operationId: "postAliasStub",
              "x-photon-documented": false,
              servers: [{ url: API_ORIGIN }],
              responses: {
                "200": {
                  description: "Bad polymorphic schema on aliased component",
                  content: {
                    "application/json": {
                      schema: {
                        type: "object",
                        properties: {
                          project: {
                            oneOf: [{ type: "string" }, { $ref: "#/components/schemas/Project" }],
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          TargetPath: {
            get: okGet("getTargetPath"),
          },
        },
      },
    });
    await writeFile(aliasSpecPath, stringifyYaml(aliasDoc), "utf8");
    const aliasResult = runRedoclyLint(aliasSpecPath, gateConfig);
    expect(
      problemsByRule(aliasResult.report, "photon-ads/ads-0007-no-polymorphic-expand").some((p) =>
        p.location?.[0]?.pointer?.startsWith("#/components/pathItems/AliasPath/post/"),
      ),
    ).toBe(true);

    // 2. Inherited component path-level parameter stays checked when a documented operation inherits it,
    //    and stays exempt when every documented operation overrides it or when a stub-only component's
    //    synthetic operation overrides its own parameter.
    const inheritedParamResult = await lintOpenApi(
      baseOpenApi({
        paths: {
          "/v1/internal/provider/inherited": {
            $ref: "#/components/pathItems/SharedInternalParams",
            get: okGet("getInheritedParam", {
              parameters: [
                {
                  name: "overriddenFilter",
                  in: "query",
                  description: "Valid overriding filter parameter.",
                  schema: { type: "string" },
                },
              ],
            }),
          },
          "/v1/internal/provider/stub-self-override": {
            $ref: "#/components/pathItems/StubSelfOverrideParams",
          },
        },
        components: {
          schemas: { Project: projectSchema },
          pathItems: {
            SharedInternalParams: {
              parameters: [
                {
                  name: "inheritedFilter",
                  in: "query",
                  description: "Inherited parameter with invalid schema.",
                  schema: {
                    type: "object",
                    properties: {
                      user_id: { type: "string" },
                      project: {
                        oneOf: [{ type: "string" }, { $ref: "#/components/schemas/Project" }],
                      },
                    },
                  },
                },
                {
                  name: "overriddenFilter",
                  in: "query",
                  description: "Overridden by documented GET; inherited only by synthetic POST.",
                  schema: {
                    type: "object",
                    properties: {
                      legacy_id: { type: "string" },
                      project: {
                        oneOf: [{ type: "string" }, { $ref: "#/components/schemas/Project" }],
                      },
                    },
                  },
                },
              ],
              post: syntheticStub("postInheritedParams", [API_ORIGIN]),
            },
            StubSelfOverrideParams: {
              parameters: [
                {
                  name: "stubFilter",
                  in: "query",
                  description: "Path-level stub parameter overridden by the synthetic POST itself.",
                  schema: {
                    type: "object",
                    properties: {
                      provider_id: { type: "string" },
                      project: {
                        oneOf: [{ type: "string" }, { $ref: "#/components/schemas/Project" }],
                      },
                    },
                  },
                },
              ],
              post: syntheticStub("postStubSelfOverride", [API_ORIGIN], {
                parameters: [
                  {
                    name: "stubFilter",
                    in: "query",
                    schema: { type: "string" },
                  },
                ],
              }),
            },
          },
        },
      }),
      gateConfig,
    );

    const ads0007Pointers = problemsByRule(
      inheritedParamResult.report,
      "photon-ads/ads-0007-no-polymorphic-expand",
    ).map((p) => p.location?.[0]?.pointer);
    expect(
      ads0007Pointers.some((ptr) =>
        ptr?.startsWith("#/components/pathItems/SharedInternalParams/parameters/0/"),
      ),
    ).toBe(true);
    expect(
      ads0007Pointers.some((ptr) =>
        ptr?.startsWith("#/components/pathItems/SharedInternalParams/parameters/1/"),
      ),
    ).toBe(false);
    expect(
      ads0007Pointers.some((ptr) =>
        ptr?.startsWith("#/components/pathItems/StubSelfOverrideParams/"),
      ),
    ).toBe(false);

    const ads0001IdPointers = problemsByRule(
      inheritedParamResult.report,
      "photon-ads/ads-0001-resource-primary-id",
    ).map((p) => p.location?.[0]?.pointer);
    expect(
      ads0001IdPointers.some((ptr) =>
        ptr?.startsWith("#/components/pathItems/SharedInternalParams/parameters/0/"),
      ),
    ).toBe(true);
    expect(
      ads0001IdPointers.some((ptr) =>
        ptr?.startsWith("#/components/pathItems/SharedInternalParams/parameters/1/"),
      ),
    ).toBe(false);
    expect(
      ads0001IdPointers.some((ptr) =>
        ptr?.startsWith("#/components/pathItems/StubSelfOverrideParams/"),
      ),
    ).toBe(false);

    // 3. Mixed route (synthetic POST + waived documented GET) is excluded from ads-0001-path-param-consistency,
    //    whereas removing the waiver keeps the route in the consistency check.
    const mixedConsistencyDoc = baseOpenApi({
      paths: {
        "/v1/internal/providers/{providerId}": {
          get: okGet("getProviderPrimary", {
            parameters: [
              {
                name: "providerId",
                in: "path",
                required: true,
                description: "Provider identifier.",
                schema: { type: "string" },
              },
            ],
          }),
        },
        "/v1/internal/providers/{integrationId}/events": {
          parameters: [
            {
              name: "integrationId",
              in: "path",
              required: true,
              description: "Integration identifier.",
              schema: { type: "string" },
            },
          ],
          post: syntheticStub("postMixedConsistency", [API_ORIGIN]),
          get: okGet("getMixedConsistency"),
        },
      },
    });
    const waivedConsistencyConfig = await writeGateRedoclyConfig({
      "photon-ads/ads-0001-path-param-consistency": {
        severity: "error",
        ignore: [
          {
            path: "/v1/internal/providers/{integrationId}/events",
            method: "get",
            reason: "Waived documented GET alongside synthetic POST",
          },
        ],
      },
    });
    const waivedConsistencyResult = await lintOpenApi(mixedConsistencyDoc, waivedConsistencyConfig);
    expect(
      problemsByRule(waivedConsistencyResult.report, "photon-ads/ads-0001-path-param-consistency"),
    ).toEqual([]);

    const unwaivedConsistencyResult = await lintOpenApi(mixedConsistencyDoc, gateConfig);
    expect(
      problemsByRule(
        unwaivedConsistencyResult.report,
        "photon-ads/ads-0001-path-param-consistency",
      ),
    ).toHaveLength(1);

    // 4. Inline path-level parameter schemas on an all-synthetic internal PathItem are exempt from
    //    ADS-0001 casing checks, while referenced inline callback PathItems stay validated in ADS-0007.
    const inlineParamAndCallbackRefResult = await lintOpenApi(
      baseOpenApi({
        paths: {
          "/v1/internal/provider/inline-param-only": {
            parameters: [
              {
                name: "providerFilter",
                in: "query",
                schema: {
                  type: "object",
                  properties: {
                    owner_id: { type: "string" },
                  },
                },
              },
            ],
            post: syntheticStub("postInlineParamOnly", [API_ORIGIN]),
          },
          "/v1/internal/provider/cb-target": {
            post: {
              operationId: "postCbTarget",
              "x-photon-documented": false,
              servers: [{ url: API_ORIGIN }],
              responses: {
                "200": {
                  description: "Bad polymorphic schema reachable from a public callback ref",
                  content: {
                    "application/json": {
                      schema: {
                        type: "object",
                        properties: {
                          project: {
                            oneOf: [{ type: "string" }, { $ref: "#/components/schemas/Project" }],
                          },
                        },
                      },
                    },
                  },
                },
              },
              callbacks: {
                selfCycle: {
                  "{$request.body#/url}": {
                    $ref: "#/paths/~1v1~1internal~1provider~1cb-target",
                  },
                },
              },
            },
          },
          "/v1/projects/with-inline-path-callback": {
            post: okPost("postWithInlinePathCallback", {
              callbacks: {
                onEvent: {
                  "{$request.body#/url}": {
                    $ref: "#/paths/~1v1~1internal~1provider~1cb-target",
                  },
                },
              },
            }),
          },
        },
        components: {
          schemas: { Project: projectSchema },
        },
      }),
      gateConfig,
    );
    expect(
      problemsByRule(
        inlineParamAndCallbackRefResult.report,
        "photon-ads/ads-0001-resource-primary-id",
      ).some((p) =>
        p.location?.[0]?.pointer?.startsWith(
          "#/paths/~1v1~1internal~1provider~1inline-param-only/",
        ),
      ),
    ).toBe(false);
    expect(
      problemsByRule(
        inlineParamAndCallbackRefResult.report,
        "photon-ads/ads-0007-no-polymorphic-expand",
      ).some((p) =>
        p.location?.[0]?.pointer?.startsWith("#/paths/~1v1~1internal~1provider~1cb-target/post/"),
      ),
    ).toBe(true);
  });
});

function audienceFlagged(extraGetFields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...baseOpenApi({
      paths: {
        "/v1/things": {
          get: {
            ...okGet("listThings"),
            ...extraGetFields,
            "x-internal": true,
            parameters: [{ $ref: "#/components/parameters/Filter", "x-photon-internal": true }],
          },
          post: {
            ...okPost("createThing"),
            "x-photon-behavior": {
              readOnly: false,
              destructive: false,
              idempotent: false,
              openWorld: false,
              "x-internal": true,
            },
            "X-Internal": true,
          },
        },
      },
      components: {
        parameters: {
          Filter: {
            name: "filter",
            in: "query",
            description: "Filter text.",
            schema: { type: "string" },
            "x-ms-visibility": "internal",
          },
        },
        schemas: {
          Thing: {
            type: "object",
            "x-photon-internal": true,
            properties: {
              "x-internal": { type: "string", "x-hidden": true },
              name: { type: "string", default: "thing", examples: [{ "x-internal": true }] },
              settings: { type: "object", default: { "x-internal": true } },
            },
            example: { "x-internal": "value" },
          },
        },
      },
    }),
    tags: [{ name: "things", "x-internal": true }],
  };
}

const AUDIENCE_POINTERS = [
  "#/tags/0/x-internal",
  "#/paths/~1v1~1things/get/x-internal",
  "#/paths/~1v1~1things/get/parameters/0/x-photon-internal",
  "#/components/parameters/Filter/x-ms-visibility",
  "#/paths/~1v1~1things/post/X-Internal",
  "#/components/schemas/Thing/x-photon-internal",
  "#/components/schemas/Thing/properties/x-internal/x-hidden",
];

function audiencePointers(report: RedoclyJsonReport): string[] {
  return report.problems
    .filter((problem) => problem.ruleId === AUDIENCE_RULE_ID)
    .map((problem) => problem.location?.[0]?.pointer ?? "")
    .sort();
}

describe("ADS-0012 audience extensions end-to-end", () => {
  it("reports audience extensions on any element, beside a $ref, and in any letter case", async () => {
    const doc = audienceFlagged();
    (doc.info as Record<string, unknown>)["x-audience"] = "external-public";
    const { report } = await lintOpenApi(doc, await writeRedoclyConfig({}));
    expect(audiencePointers(report)).toEqual(["#/info/x-audience", ...AUDIENCE_POINTERS].sort());
    const [problem] = report.problems.filter((p) => p.ruleId === AUDIENCE_RULE_ID);
    expect(problem?.severity).toBe("error");
    expect(problem?.message).toContain("for a limited audience or hides it from some readers");
    expect(problem?.message).toContain("(ADS-0012)");
  });

  it("does not read property names, examples, defaults, or the values of other extensions", async () => {
    const { report } = await lintOpenApi(
      baseOpenApi({
        paths: {
          "/v1/things": {
            post: {
              ...okPost("createThing"),
              "x-photon-behavior": { readOnly: false, "x-internal": true },
              "x-codegen": {
                nested: { "x-hidden": true, items: [{ "x-audience": "partners" }] },
                model: { $ref: "#/components/schemas/Thing", "x-internal": true },
              },
            },
          },
        },
        components: {
          schemas: {
            Thing: {
              type: "object",
              properties: { "x-internal": { type: "string" }, "x-audience": { type: "string" } },
              example: { "x-internal": "value" },
              default: { "x-audience": "public" },
            },
          },
        },
      }),
      await writeRedoclyConfig({}),
    );
    expect(audiencePointers(report)).toEqual([]);
  });

  it("applies to OpenAPI 3.0 documents, reports configured names, and honors ignore entries", async () => {
    const doc = { ...audienceFlagged({ "x-partner-only": true }), openapi: "3.0.3" };

    const { report: defaults } = await lintOpenApi(doc, await writeRedoclyConfig({}));
    expect(audiencePointers(defaults)).toEqual([...AUDIENCE_POINTERS].sort());

    const { report: configured } = await lintOpenApi(
      doc,
      await writeRedoclyConfig({
        "photon-ads/ads-0012-no-audience-extensions": {
          severity: "error",
          names: ["x-partner-only"],
          ignore: [
            { path: "/v1/things", method: "post", reason: "Removed with the next release" },
            { schema: "Thing", reason: "Removed with the next release" },
          ],
        },
      }),
    );
    expect(audiencePointers(configured)).toEqual(
      [
        "#/tags/0/x-internal",
        "#/paths/~1v1~1things/get/x-internal",
        "#/paths/~1v1~1things/get/x-partner-only",
        "#/paths/~1v1~1things/get/parameters/0/x-photon-internal",
        "#/components/parameters/Filter/x-ms-visibility",
      ].sort(),
    );
  });

  it("reports an audience flag on a component that another extension references", async () => {
    const { report } = await lintOpenApi(
      baseOpenApi({
        paths: {
          "/v1/things": {
            get: {
              ...okGet("listThings"),
              "x-codegen-model": { $ref: "#/components/schemas/Thing" },
            },
          },
        },
        components: {
          schemas: {
            Thing: {
              type: "object",
              "x-internal": true,
              properties: { name: { type: "string" } },
            },
          },
        },
      }),
      await writeRedoclyConfig({}),
    );
    expect(audiencePointers(report)).toEqual(["#/components/schemas/Thing/x-internal"]);
  });

  it("ignores x-photon-documented but reports listed extensions in a unified verification document", async () => {
    const configPath = await writeGateRedoclyConfig();
    const stubPath = "/v1/internal/telnyx/webhooks";
    const { report } = await lintOpenApi(
      baseOpenApi({ paths: { [stubPath]: { post: syntheticStub("receiveTelnyxWebhook") } } }),
      configPath,
    );
    expect(audiencePointers(report)).toEqual([]);

    const { report: flagged } = await lintOpenApi(
      baseOpenApi({
        paths: {
          [stubPath]: {
            post: syntheticStub("receiveTelnyxWebhook", undefined, { "x-internal": true }),
          },
        },
      }),
      configPath,
    );
    expect(audiencePointers(flagged)).toEqual([
      "#/paths/~1v1~1internal~1telnyx~1webhooks/post/x-internal",
    ]);
  });
});
