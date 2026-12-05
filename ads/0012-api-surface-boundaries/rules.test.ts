import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";
import { ADS_0012_METADATA, findInternalPathSegments, isReservedInternalSegment } from "./rules.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const REDOCLY_BIN = resolve(REPO_ROOT, "node_modules/.bin/redocly");
const REDOCLY_CONFIG = resolve(REPO_ROOT, "redocly.yaml");
const PLUGIN_DIST = resolve(REPO_ROOT, "dist/src/redocly-plugin.js");
const VALID_FIXTURE = resolve(REPO_ROOT, "test/fixtures/valid-openapi.yaml");
const RULE_ID = "photon-ads/ads-0012-no-internal-paths";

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
    servers: [{ url: "https://api.example.com" }],
    paths: overrides.paths ?? {},
    ...(overrides.components ? { components: overrides.components } : {}),
    ...(overrides.webhooks ? { webhooks: overrides.webhooks } : {}),
  };
}

function okGet(operationId: string): Record<string, unknown> {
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
  };
}

function okPost(operationId: string): Record<string, unknown> {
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
  };
}

function ads0012Problems(report: RedoclyJsonReport): RedoclyJsonProblem[] {
  return report.problems.filter((problem) => problem.ruleId === RULE_ID);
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
  it("exports metadata for ads-0012-no-internal-paths", () => {
    expect(ADS_0012_METADATA.ads).toBe("0012");
    expect(ADS_0012_METADATA.slug).toBe("ads-0012");
    expect(ADS_0012_METADATA.folder).toBe("0012-api-surface-boundaries");
    expect(ADS_0012_METADATA.rules).toHaveLength(1);
    expect(ADS_0012_METADATA.rules[0]?.name).toBe("ads-0012-no-internal-paths");
    expect(ADS_0012_METADATA.rules[0]?.id).toBe(RULE_ID);
    expect(ADS_0012_METADATA.rules[0]?.severity).toBe("error");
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
});

describe("ADS-0012 end-to-end Redocly CLI enforcement", () => {
  it("passes the repository valid OpenAPI fixture with zero errors and zero warnings", () => {
    const { exitCode, report } = runRedoclyLint(VALID_FIXTURE);
    expect(exitCode).toBe(0);
    expect(report.totals.errors).toBe(0);
    expect(report.totals.warnings).toBe(0);
    expect(ads0012Problems(report)).toEqual([]);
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
    expect(ads0012Problems(report)).toEqual([]);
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

    const problems = ads0012Problems(report);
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
    const problems = ads0012Problems(report);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.message).toContain('Path "/v1/internal/callbacks"');
  });

  it("supports declarative path and method ignore overrides, severity overrides, and malformed ignore resilience", async () => {
    const configPath = await writeRedoclyConfig({
      [RULE_ID]: {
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
    const problems = ads0012Problems(report);
    const pointers = problems.map((problem) => problem.location?.[0]?.pointer).sort();
    expect(pointers).toEqual([
      "#/paths/~1v1~1internal~1empty-method-waived",
      "#/paths/~1v1~1internal~1partially-waived",
      "#/paths/~1v1~1internal~1unwaived",
    ]);

    const warnConfigPath = await writeRedoclyConfig({ [RULE_ID]: "warn" });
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
    const warnProblems = ads0012Problems(warnResult.report);
    expect(warnProblems).toHaveLength(1);
    expect(warnProblems[0]?.severity).toBe("warn");

    const offConfigPath = await writeRedoclyConfig({ [RULE_ID]: "off" });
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
    expect(ads0012Problems(offResult.report)).toEqual([]);
  });
});
