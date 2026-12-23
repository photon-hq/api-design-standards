import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stringify as stringifyYaml } from "yaml";

export const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const REDOCLY_BIN = resolve(REPO_ROOT, "node_modules/.bin/redocly");
export const REDOCLY_CONFIG = resolve(REPO_ROOT, "redocly.yaml");
export const PLUGIN_DIST = resolve(REPO_ROOT, "dist/src/redocly-plugin.js");
export const VALID_FIXTURE = resolve(REPO_ROOT, "test/fixtures/valid-openapi.yaml");

export interface RedoclyJsonProblem {
  ruleId: string;
  severity: "error" | "warn";
  message: string;
  location?: Array<{
    pointer?: string;
    reportOnKey?: boolean;
  }>;
}

export interface RedoclyJsonReport {
  totals: {
    errors: number;
    warnings: number;
    ignored: number;
  };
  problems: RedoclyJsonProblem[];
}

export interface LintHarness {
  readonly tempDir: string;
  cleanup(): Promise<void>;
  lintDoc(
    doc: Record<string, unknown>,
    options?: {
      readonly configPath?: string;
      readonly rulesFilter?: readonly string[];
    },
  ): Promise<Array<{ readonly rule: string; readonly pointer?: string; readonly message: string }>>;
  lintFile(
    specPath: string,
    rulesFilter?: readonly string[],
  ): Array<{ readonly rule: string; readonly pointer?: string; readonly message: string }>;
  writeConfig(rules: Record<string, unknown>, preset?: string): Promise<string>;
}

export function runRedoclyLint(
  specPath: string,
  configPath: string = REDOCLY_CONFIG,
): RedoclyJsonReport {
  const result = spawnSync(
    REDOCLY_BIN,
    ["lint", specPath, "--config", configPath, "--format=json"],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (result.error) {
    throw result.error;
  }
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  if (!stdout.trim()) {
    throw new Error(`Redocly failed without JSON output (exit ${result.status}): ${stderr}`);
  }
  return JSON.parse(stdout) as RedoclyJsonReport;
}

export async function createLintHarness(prefix: string): Promise<LintHarness> {
  const tempDir = await mkdtemp(join(tmpdir(), `${prefix}-`));
  let specCounter = 0;
  let configCounter = 0;

  const extract = (report: RedoclyJsonReport, rulesFilter?: readonly string[]) =>
    report.problems
      .map((problem) => {
        const pointer = problem.location?.[0]?.pointer;
        return {
          rule: problem.ruleId.replace(/^photon-ads\//, ""),
          ...(pointer !== undefined ? { pointer } : {}),
          message: problem.message,
        };
      })
      .filter((problem) => (rulesFilter ? rulesFilter.includes(problem.rule) : true))
      .sort((a, b) =>
        `${a.rule}:${a.pointer ?? ""}:${a.message}`.localeCompare(
          `${b.rule}:${b.pointer ?? ""}:${b.message}`,
        ),
      );

  return {
    tempDir,
    async cleanup() {
      await rm(tempDir, { recursive: true, force: true });
    },
    lintFile(specPath, rulesFilter) {
      return extract(runRedoclyLint(specPath, REDOCLY_CONFIG), rulesFilter);
    },
    async lintDoc(doc, options) {
      specCounter += 1;
      const specPath = join(tempDir, `spec-${specCounter}.yaml`);
      await writeFile(specPath, stringifyYaml(doc), "utf8");
      return extract(
        runRedoclyLint(specPath, options?.configPath ?? REDOCLY_CONFIG),
        options?.rulesFilter,
      );
    },
    async writeConfig(rules, preset = "photon-ads/recommended") {
      configCounter += 1;
      const configPath = join(tempDir, `redocly-${configCounter}.yaml`);
      await writeFile(
        configPath,
        stringifyYaml({
          plugins: [PLUGIN_DIST],
          extends: ["recommended", preset],
          rules: {
            "security-defined": "off",
            "operation-4xx-response": "off",
            ...rules,
          },
        }),
        "utf8",
      );
      return configPath;
    },
  };
}

export function versionProblemSchemas(): Record<string, unknown> {
  return {
    ApiVersion: {
      type: "string",
      enum: ["2026-07-01"],
    },
    ProblemDetails: {
      type: "object",
      required: ["type", "title", "status", "code"],
      properties: {
        type: { type: "string", format: "uri" },
        title: { type: "string" },
        status: { type: "integer" },
        code: { type: "string" },
        detail: { type: "string" },
      },
    },
    InvalidApiVersionProblem: {
      allOf: [
        { $ref: "#/components/schemas/ProblemDetails" },
        {
          type: "object",
          required: ["code", "supportedVersions"],
          properties: {
            code: { type: "string", const: "INVALID_API_VERSION" },
            supportedVersions: { type: "array", items: { type: "string" } },
          },
        },
      ],
    },
    RetiredApiVersionProblem: {
      allOf: [
        { $ref: "#/components/schemas/ProblemDetails" },
        {
          type: "object",
          required: ["code", "supportedVersions"],
          properties: {
            code: { type: "string", const: "RETIRED_API_VERSION" },
            supportedVersions: { type: "array", items: { type: "string" } },
          },
        },
      ],
    },
    UpstreamFailureProblem: {
      allOf: [
        { $ref: "#/components/schemas/ProblemDetails" },
        {
          type: "object",
          required: ["code"],
          properties: {
            code: { type: "string", const: "UPSTREAM_FAILURE" },
          },
        },
      ],
    },
  };
}

export function widgetPath(doc: Record<string, unknown>): Record<string, unknown> {
  const paths = doc.paths as Record<string, Record<string, unknown>>;
  const item = paths["/v1/widgets/{widgetId}"];
  if (!item) {
    throw new Error("Missing /v1/widgets/{widgetId} path in test fixture");
  }
  return item;
}

export function widgetGetResponses(
  doc: Record<string, unknown>,
): Record<string, Record<string, unknown>> {
  const getOp = widgetPath(doc).get as Record<string, unknown>;
  return getOp.responses as Record<string, Record<string, unknown>>;
}

export function docSchemas(doc: Record<string, unknown>): Record<string, Record<string, unknown>> {
  const components = doc.components as Record<string, Record<string, Record<string, unknown>>>;
  const schemas = components.schemas;
  if (!schemas) {
    throw new Error("Missing components.schemas in test fixture");
  }
  return schemas;
}

export function validVersionedDoc(
  overrides: Partial<{
    info: Record<string, unknown>;
    xPhotonVersions: unknown;
    paths: Record<string, unknown>;
    webhooks: Record<string, unknown>;
    components: Record<string, unknown>;
  }> = {},
): Record<string, unknown> {
  const baseComponents = {
    parameters: {
      ApiVersionHeader: {
        name: "Photon-Version",
        in: "header",
        required: true,
        description: "Selects the API version for this request.",
        schema: { $ref: "#/components/schemas/ApiVersion" },
      },
    },
    headers: {
      ApiVersionEcho: {
        description: "API version that shaped this response.",
        schema: { $ref: "#/components/schemas/ApiVersion" },
      },
    },
    schemas: {
      ...versionProblemSchemas(),
      Widget: {
        type: "object",
        required: ["id", "name"],
        properties: {
          id: { type: "string" },
          name: { type: "string" },
        },
      },
    },
  };

  return {
    openapi: "3.1.0",
    info: overrides.info ?? {
      title: "Versioned Test API",
      version: "2026-07-01",
      description: "Test specification for ADS-0013.",
      license: { name: "Apache-2.0", url: "https://www.apache.org/licenses/LICENSE-2.0" },
    },
    ...(overrides.xPhotonVersions === undefined
      ? { "x-photon-versions": [{ version: "2026-07-01", lifecycle: "preview" }] }
      : overrides.xPhotonVersions === null
        ? {}
        : { "x-photon-versions": overrides.xPhotonVersions }),
    servers: [{ url: "https://api.example.com" }],
    paths: overrides.paths ?? {
      "/v1/widgets/{widgetId}": {
        parameters: [
          {
            name: "widgetId",
            in: "path",
            required: true,
            description: "Unique identifier of the widget.",
            schema: { type: "string" },
          },
          { $ref: "#/components/parameters/ApiVersionHeader" },
        ],
        get: {
          operationId: "getWidget",
          summary: "Get widget",
          responses: {
            "200": {
              description: "Widget details.",
              headers: {
                "Photon-Version": { $ref: "#/components/headers/ApiVersionEcho" },
              },
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/Widget" },
                },
              },
            },
            "304": {
              description: "Not modified.",
              headers: {
                "Photon-Version": { $ref: "#/components/headers/ApiVersionEcho" },
              },
            },
            "400": {
              description: "Invalid API version.",
              content: {
                "application/problem+json": {
                  schema: { $ref: "#/components/schemas/InvalidApiVersionProblem" },
                },
              },
            },
            "410": {
              description: "Retired API version.",
              content: {
                "application/problem+json": {
                  schema: { $ref: "#/components/schemas/RetiredApiVersionProblem" },
                },
              },
            },
            "502": {
              description: "Upstream failure.",
              content: {
                "application/problem+json": {
                  schema: { $ref: "#/components/schemas/UpstreamFailureProblem" },
                },
              },
            },
          },
        },
      },
    },
    ...(overrides.webhooks ? { webhooks: overrides.webhooks } : {}),
    components: overrides.components ?? baseComponents,
  };
}

/**
 * Disables the three document/header ADS-0013 rules that require a dated
 * service contract so focused unit tests for other ADS standards can lint
 * minimal undated synthetic fixtures without duplicating rule IDs.
 */
export function isolateFromAds0013(
  extraRules: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...extraRules,
    "photon-ads/ads-0013-dated-info-version": "off",
    "photon-ads/ads-0013-x-photon-versions-valid": "off",
    "photon-ads/ads-0013-operation-version-header": "off",
  };
}
