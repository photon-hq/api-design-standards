import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";
import {
  ADS_0011_METADATA,
  extensionNameProblem,
  GENERIC_PHOTON_EXTENSION_NAMES,
  isSpecificationExtensionKey,
  PHOTON_EXTENSION_PREFIX,
  REVIEWED_TOOL_EXTENSIONS,
} from "./rules.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const REDOCLY_BIN = resolve(REPO_ROOT, "node_modules/.bin/redocly");
const REDOCLY_CONFIG = resolve(REPO_ROOT, "redocly.yaml");
const PLUGIN_DIST = resolve(REPO_ROOT, "dist/src/redocly-plugin.js");
const VALID_FIXTURE = resolve(REPO_ROOT, "test/fixtures/valid-openapi.yaml");

const NAME_RULE = "ads-0011-extension-name";
const UNION_RULE = "ads-0011-union-discriminator";

interface RedoclyJsonProblem {
  ruleId: string;
  message: string;
  location?: Array<{ pointer?: string }>;
}

interface Ads0011Problem {
  readonly rule: string;
  readonly pointer: string | undefined;
  readonly message: string;
}

let tempDir: string;
let fileCounter = 0;

function runLint(specPath: string, configPath: string): Ads0011Problem[] {
  const result = spawnSync(
    REDOCLY_BIN,
    ["lint", specPath, "--config", configPath, "--format=json", "--max-problems=10000"],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (!result.stdout?.trim()) {
    throw new Error(`Redocly failed without JSON output (exit ${result.status}): ${result.stderr}`);
  }
  const report = JSON.parse(result.stdout) as { problems: RedoclyJsonProblem[] };
  return report.problems
    .filter((problem) => problem.ruleId.startsWith("photon-ads/ads-0011-"))
    .map((problem) => ({
      rule: problem.ruleId.replace("photon-ads/", ""),
      pointer: problem.location?.[0]?.pointer,
      message: problem.message,
    }))
    .sort((a, b) => `${a.rule}${a.pointer}`.localeCompare(`${b.rule}${b.pointer}`));
}

async function writeTempFile(prefix: string, content: unknown): Promise<string> {
  fileCounter += 1;
  const path = join(tempDir, `${prefix}-${fileCounter}.yaml`);
  await writeFile(path, stringifyYaml(content), "utf8");
  return path;
}

async function lintAds0011(
  document: Record<string, unknown>,
  ruleOptions?: Record<string, unknown>,
): Promise<Ads0011Problem[]> {
  const specPath = await writeTempFile("spec", document);
  if (!ruleOptions) {
    return runLint(specPath, REDOCLY_CONFIG);
  }
  const configPath = await writeTempFile("redocly", {
    plugins: [PLUGIN_DIST],
    extends: ["recommended", "photon-ads/recommended"],
    rules: {
      "security-defined": "off",
      "no-server-example.com": "off",
      ...ruleOptions,
    },
  });
  return runLint(specPath, configPath);
}

async function lintPointers(
  document: Record<string, unknown>,
  rule: string,
  ruleOptions?: Record<string, unknown>,
): Promise<Array<string | undefined>> {
  return (await lintAds0011(document, ruleOptions))
    .filter((problem) => problem.rule === rule)
    .map((problem) => problem.pointer)
    .sort();
}

function pointer(...segments: string[]): string {
  return `#/${segments.map((segment) => segment.replaceAll("~", "~0").replaceAll("/", "~1")).join("/")}`;
}

function openApi(fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    openapi: "3.1.0",
    info: {
      title: "Test API",
      version: "1.0.0",
      description: "Test specification for ADS-0011.",
      license: { name: "Apache-2.0", url: "https://www.apache.org/licenses/LICENSE-2.0" },
    },
    servers: [{ url: "https://api.photon.codes" }],
    paths: {},
    ...fields,
  };
}

const jsonContent = (schema: unknown) => ({ "application/json": { schema } });
const schemaRef = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const okResponse = (schema: unknown = { type: "object" }) => ({
  description: "OK.",
  content: jsonContent(schema),
});

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "photon-ads-0011-"));
});

afterAll(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

describe("ADS-0011 unit helpers", () => {
  it("exposes metadata for both ADS-0011 rules", () => {
    expect(ADS_0011_METADATA.ads).toBe("0011");
    expect(ADS_0011_METADATA.folder).toBe("0011-specification-extensions");
    expect(ADS_0011_METADATA.rules.map((rule) => [rule.id, rule.severity])).toEqual([
      ["photon-ads/ads-0011-extension-name", "error"],
      ["photon-ads/ads-0011-union-discriminator", "error"],
    ]);
  });

  it("treats any key starting with x- in any letter case as an extension", () => {
    expect(isSpecificationExtensionKey("x-photon-resource")).toBe(true);
    expect(isSpecificationExtensionKey("X-Custom")).toBe(true);
    expect(isSpecificationExtensionKey("x-")).toBe(true);
    expect(isSpecificationExtensionKey("xfoo")).toBe(false);
    expect(isSpecificationExtensionKey("photon-x-foo")).toBe(false);
    expect(isSpecificationExtensionKey("discriminator")).toBe(false);
  });

  it("accepts named Photon extensions, the reviewed tool extensions, and non-extension keys", () => {
    expect(PHOTON_EXTENSION_PREFIX).toBe("x-photon-");
    expect(REVIEWED_TOOL_EXTENSIONS).toEqual(["x-enumDescriptions"]);
    for (const key of [
      "x-photon-resource",
      "x-photon-behavior",
      "x-photon-mcp",
      "x-photon-union",
      "x-enumDescriptions",
      "type",
      "properties",
    ]) {
      expect(extensionNameProblem(key)).toBeUndefined();
    }
  });

  it("rejects every generic Photon name in any letter case, and the bare prefix", () => {
    expect(GENERIC_PHOTON_EXTENSION_NAMES).toEqual([
      "x-photon-extension",
      "x-photon-extensions",
      "x-photon-ext",
      "x-photon-meta",
      "x-photon-metadata",
      "x-photon-data",
      "x-photon-info",
      "x-photon-custom",
      "x-photon-config",
      "x-photon-options",
      "x-photon-extra",
      "x-photon-misc",
    ]);
    for (const name of GENERIC_PHOTON_EXTENSION_NAMES) {
      expect(extensionNameProblem(name)).toContain("has a generic name");
    }
    expect(extensionNameProblem("x-photon-Metadata")).toContain("has a generic name");
    expect(extensionNameProblem("x-photon-")).toContain('has no name after "x-photon-"');
  });

  it("rejects unprefixed extensions and case variants of the Photon prefix and reviewed names", () => {
    expect(extensionNameProblem("x-internal")).toContain(
      'Extension "x-internal" does not start with "x-photon-" and is not a reviewed tool extension (x-enumDescriptions).',
    );
    expect(extensionNameProblem("X-Custom")).toContain("does not start with");
    expect(extensionNameProblem("x-oai-summary")).toContain("does not start with");
    expect(extensionNameProblem("x-photonresource")).toContain("does not start with");
    expect(extensionNameProblem("X-Photon-Resource")).toBe(
      'Extension "X-Photon-Resource" must start with the lowercase prefix "x-photon-" (ADS-0011).',
    );
    expect(extensionNameProblem("x-Photon-resource")).toContain('lowercase prefix "x-photon-"');
    expect(extensionNameProblem("x-enumdescriptions")).toBe(
      'Extension "x-enumdescriptions" must be spelled "x-enumDescriptions", as the tool that defines it spells it (ADS-0011).',
    );
    expect(extensionNameProblem("X-ENUMDESCRIPTIONS")).toContain(
      'must be spelled "x-enumDescriptions"',
    );
  });
});

describe("ADS-0011 end-to-end Redocly CLI enforcement: extension names", () => {
  it("keeps the valid fixture clean under both rules", async () => {
    expect(runLint(VALID_FIXTURE, REDOCLY_CONFIG)).toEqual([]);
  });

  it("accepts Photon extensions and reviewed tool extensions wherever OpenAPI allows extensions", async () => {
    expect(
      await lintAds0011(
        openApi({
          "x-photon-mcp": { enabled: true },
          paths: {
            "/v1/projects/{projectId}/webhooks": {
              parameters: [
                { name: "projectId", in: "path", required: true, schema: { type: "string" } },
              ],
              get: {
                operationId: "listWebhooks",
                "x-photon-behavior": { readOnly: true },
                responses: {
                  "200": okResponse({
                    type: "object",
                    properties: {
                      state: {
                        type: "string",
                        enum: ["active", "paused"],
                        "x-enumDescriptions": {
                          active: "The webhook receives events.",
                          paused: "The webhook receives no events.",
                        },
                      },
                    },
                  }),
                },
              },
            },
          },
          components: {
            schemas: {
              Webhook: {
                type: "object",
                "x-photon-resource": { type: "webhooks.webhook" },
              },
            },
          },
        }),
      ),
    ).toEqual([]);
  });

  it("reports extensions on every OpenAPI object that allows them, at any depth", async () => {
    const webhooksPath = "/v1/projects/{projectId}/webhooks";
    const problems = await lintPointers(
      openApi({
        "x-root": true,
        info: {
          title: "Test API",
          version: "1.0.0",
          "x-info": 1,
          contact: { name: "API team", "x-contact": 1 },
          license: {
            name: "Apache-2.0",
            url: "https://www.apache.org/licenses/LICENSE-2.0",
            "x-license": 1,
          },
        },
        servers: [
          {
            url: "https://api.photon.codes",
            "x-server": 1,
            variables: { region: { default: "us", "x-server-variable": 1 } },
          },
        ],
        tags: [
          {
            name: "webhooks",
            "x-tag": 1,
            externalDocs: { url: "https://api.photon.codes/docs", "x-external-docs": 1 },
          },
        ],
        paths: {
          "x-paths": 1,
          [webhooksPath]: {
            "x-path-item": 1,
            parameters: [
              {
                name: "projectId",
                in: "path",
                required: true,
                schema: { type: "string" },
                "x-parameter": 1,
              },
            ],
            post: {
              operationId: "createWebhook",
              "x-operation": 1,
              requestBody: {
                "x-request-body": 1,
                content: {
                  "multipart/form-data": {
                    schema: { type: "object", properties: { file: { type: "string" } } },
                    encoding: { file: { contentType: "image/png", "x-encoding": 1 } },
                  },
                },
              },
              callbacks: {
                onEvent: {
                  "x-callback": 1,
                  "{$request.body#/url}": {
                    post: { responses: { "204": { description: "Received." } } },
                  },
                },
              },
              responses: {
                "x-responses": 1,
                "201": {
                  description: "Created.",
                  "x-response": 1,
                  headers: { Location: { schema: { type: "string" }, "x-header": 1 } },
                  links: { getWebhook: { operationId: "createWebhook", "x-link": 1 } },
                  content: {
                    "application/json": {
                      "x-media-type": 1,
                      schema: schemaRef("Webhook"),
                      examples: { created: { value: { id: "whk_1" }, "x-example": 1 } },
                    },
                  },
                },
              },
            },
          },
        },
        components: {
          "x-components": 1,
          schemas: {
            Webhook: {
              type: "object",
              "x-schema": 1,
              xml: { name: "webhook", "x-xml": 1 },
              properties: {
                id: { type: "string", "x-property": 1 },
                events: { type: "array", items: { type: "string", "x-items": 1 } },
                target: { allOf: [{ type: "object", "x-all-of": 1 }] },
              },
            },
            WebhookTarget: {
              oneOf: [schemaRef("Webhook")],
              discriminator: { propertyName: "type", "x-discriminator": 1 },
            },
          },
          securitySchemes: {
            oauth: {
              type: "oauth2",
              "x-security-scheme": 1,
              flows: {
                "x-flows": 1,
                clientCredentials: {
                  tokenUrl: "https://api.photon.codes/oauth/token",
                  scopes: {},
                  "x-flow": 1,
                },
              },
            },
          },
        },
      }),
      NAME_RULE,
    );
    const post = [webhooksPath, "post"];
    const created = [...post, "responses", "201"];
    expect(problems).toEqual(
      [
        pointer("x-root"),
        pointer("info", "x-info"),
        pointer("info", "contact", "x-contact"),
        pointer("info", "license", "x-license"),
        pointer("servers", "0", "x-server"),
        pointer("servers", "0", "variables", "region", "x-server-variable"),
        pointer("tags", "0", "x-tag"),
        pointer("tags", "0", "externalDocs", "x-external-docs"),
        pointer("paths", "x-paths"),
        pointer("paths", webhooksPath, "x-path-item"),
        pointer("paths", webhooksPath, "parameters", "0", "x-parameter"),
        pointer("paths", ...post, "x-operation"),
        pointer("paths", ...post, "requestBody", "x-request-body"),
        pointer(
          "paths",
          ...post,
          "requestBody",
          "content",
          "multipart/form-data",
          "encoding",
          "file",
          "x-encoding",
        ),
        pointer("paths", ...post, "callbacks", "onEvent", "x-callback"),
        pointer("paths", ...post, "responses", "x-responses"),
        pointer("paths", ...created, "x-response"),
        pointer("paths", ...created, "headers", "Location", "x-header"),
        pointer("paths", ...created, "links", "getWebhook", "x-link"),
        pointer("paths", ...created, "content", "application/json", "x-media-type"),
        pointer(
          "paths",
          ...created,
          "content",
          "application/json",
          "examples",
          "created",
          "x-example",
        ),
        pointer("components", "x-components"),
        pointer("components", "schemas", "Webhook", "x-schema"),
        pointer("components", "schemas", "Webhook", "xml", "x-xml"),
        pointer("components", "schemas", "Webhook", "properties", "id", "x-property"),
        pointer("components", "schemas", "Webhook", "properties", "events", "items", "x-items"),
        pointer(
          "components",
          "schemas",
          "Webhook",
          "properties",
          "target",
          "allOf",
          "0",
          "x-all-of",
        ),
        pointer("components", "schemas", "WebhookTarget", "discriminator", "x-discriminator"),
        pointer("components", "securitySchemes", "oauth", "x-security-scheme"),
        pointer("components", "securitySchemes", "oauth", "flows", "x-flows"),
        pointer("components", "securitySchemes", "oauth", "flows", "clientCredentials", "x-flow"),
      ].sort(),
    );
  });

  it("treats keys of author-named maps and example data as data, not extensions", async () => {
    const xPath = "/v1/x-things/{x-thingId}";
    expect(
      await lintPointers(
        openApi({
          servers: [
            {
              url: "https://{x-region}.api.photon.codes",
              variables: { "x-region": { default: "us" } },
            },
          ],
          security: [{ "x-api-key": [] }],
          paths: {
            [xPath]: {
              parameters: [
                {
                  name: "x-thingId",
                  in: "path",
                  required: true,
                  schema: { type: "string" },
                  example: { "x-param-example": 1 },
                },
              ],
              get: {
                operationId: "getThing",
                responses: {
                  "200": {
                    description: "OK.",
                    headers: {
                      "X-Request-Id": { schema: { type: "string" } },
                      "x-rate-limit": { $ref: "#/components/headers/x-rate-limit" },
                    },
                    content: {
                      "application/x-ndjson": { schema: { type: "string" } },
                      "application/json": {
                        schema: schemaRef("x-thing"),
                        example: { "x-media-example": 1 },
                        examples: { "x-sample": { value: { "x-example-value": 1 } } },
                      },
                    },
                  },
                },
              },
            },
          },
          webhooks: {
            "x-thing-created": {
              post: { responses: { "204": { description: "Received." } } },
            },
          },
          components: {
            schemas: {
              "x-thing": {
                "x-real-extension": true,
                type: "object",
                properties: {
                  "x-label": { type: "string" },
                  kind: { type: "string", enum: [{ "x-enum": 1 }], const: { "x-const": 1 } },
                  meta: { type: "object", default: { "x-default": 1 } },
                },
                patternProperties: { "^x-": { type: "string" } },
                examples: [{ "x-examples-item": 1 }],
              },
              Pet: {
                oneOf: [schemaRef("x-thing")],
                discriminator: {
                  propertyName: "kind",
                  mapping: { "x-mapped": "#/components/schemas/x-thing" },
                },
              },
            },
            headers: { "x-rate-limit": { schema: { type: "integer" } } },
            parameters: { "x-filter": { name: "filter", in: "query", schema: { type: "string" } } },
            responses: { "x-not-found": { description: "Not found." } },
            securitySchemes: {
              "x-api-key": { type: "apiKey", in: "header", name: "X-Api-Key" },
              oauth: {
                type: "oauth2",
                flows: {
                  clientCredentials: {
                    tokenUrl: "https://api.photon.codes/oauth/token",
                    scopes: { "x-scope": "A scope whose name starts with x-." },
                  },
                },
              },
            },
          },
        }),
        NAME_RULE,
      ),
    ).toEqual([pointer("components", "schemas", "x-thing", "x-real-extension")]);
  });

  it("matches the x- prefix in any letter case and names the fix for case variants", async () => {
    const problems = await lintAds0011(
      openApi({
        components: {
          schemas: {
            Webhook: {
              type: "string",
              enum: ["active"],
              "X-Custom": true,
              "X-Photon-Resource": { type: "webhooks.webhook" },
              "x-Photon-behavior": {},
              "x-enumdescriptions": { active: "Active." },
              "x-enumDescriptions": { active: "Active." },
            },
          },
        },
      }),
    );
    const schema = ["components", "schemas", "Webhook"];
    expect(problems.every((problem) => problem.rule === NAME_RULE)).toBe(true);
    const messages = new Map(problems.map((problem) => [problem.pointer, problem.message]));
    expect([...messages.keys()].sort()).toEqual(
      ["X-Custom", "X-Photon-Resource", "x-Photon-behavior", "x-enumdescriptions"]
        .map((key) => pointer(...schema, key))
        .sort(),
    );
    expect(messages.get(pointer(...schema, "X-Custom"))).toContain("does not start with");
    expect(messages.get(pointer(...schema, "X-Photon-Resource"))).toContain(
      'lowercase prefix "x-photon-"',
    );
    expect(messages.get(pointer(...schema, "x-Photon-behavior"))).toContain(
      'lowercase prefix "x-photon-"',
    );
    expect(messages.get(pointer(...schema, "x-enumdescriptions"))).toContain(
      'must be spelled "x-enumDescriptions"',
    );
  });

  it("reports generic Photon names and the bare prefix", async () => {
    const genericFields = Object.fromEntries(
      [...GENERIC_PHOTON_EXTENSION_NAMES, "x-photon-Config", "x-photon-"].map((name) => [
        name,
        true,
      ]),
    );
    const problems = await lintAds0011(
      openApi({
        paths: {
          "/v1/things": {
            get: {
              operationId: "listThings",
              ...genericFields,
              responses: { "200": okResponse() },
            },
          },
        },
      }),
    );
    expect(problems.map((problem) => problem.pointer).sort()).toEqual(
      Object.keys(genericFields)
        .map((name) => pointer("paths", "/v1/things", "get", name))
        .sort(),
    );
    expect(problems.every((problem) => problem.rule === NAME_RULE)).toBe(true);
    expect(
      problems.find((problem) => problem.pointer?.endsWith("/x-photon-metadata"))?.message,
    ).toBe(
      'Extension "x-photon-metadata" has a generic name. Name a Photon extension for what it describes, such as "x-photon-resource" (ADS-0011).',
    );
  });

  it("does not check keys inside the value of an extension", async () => {
    expect(
      await lintPointers(
        openApi({
          "x-photon-mcp": { "x-nested": true, tools: [{ "X-Inner": 1 }] },
          components: {
            schemas: {
              Webhook: {
                type: "object",
                "x-photon-resource": { type: "webhooks.webhook", "x-note": "inside the value" },
              },
            },
          },
        }),
        NAME_RULE,
      ),
    ).toEqual([]);

    expect(
      await lintPointers(
        {
          openapi: "3.0.3",
          info: { title: "Test API", version: "1.0.0" },
          servers: [{ url: "https://api.photon.codes" }],
          "x-tagGroups": [{ name: "Webhooks", tags: ["webhooks"], "x-group-note": 1 }],
          "x-webhooks": {
            created: {
              post: {
                "x-operation-note": 1,
                responses: { "204": { description: "Received.", "x-response-note": 1 } },
              },
            },
          },
          paths: {},
        },
        NAME_RULE,
      ),
    ).toEqual([pointer("x-tagGroups"), pointer("x-webhooks")]);
  });

  it("checks fields beside a $ref at their own location, and the referenced object once", async () => {
    const thingsGet = ["paths", "/v1/things", "get"];
    expect(
      await lintPointers(
        openApi({
          paths: {
            "/v1/things": {
              get: {
                operationId: "listThings",
                parameters: [{ $ref: "#/components/parameters/Filter", "x-parameter-note": 1 }],
                responses: {
                  "200": okResponse({ ...schemaRef("Thing"), "x-first-note": 1 }),
                  "201": okResponse({ ...schemaRef("Thing"), "x-second-note": 1 }),
                  "202": okResponse(schemaRef("Thing")),
                },
              },
            },
          },
          components: {
            parameters: { Filter: { name: "filter", in: "query", schema: { type: "string" } } },
            schemas: { Thing: { type: "object", "x-thing-note": 1 } },
          },
        }),
        NAME_RULE,
      ),
    ).toEqual(
      [
        pointer(...thingsGet, "parameters", "0", "x-parameter-note"),
        pointer(
          ...thingsGet,
          "responses",
          "200",
          "content",
          "application/json",
          "schema",
          "x-first-note",
        ),
        pointer(
          ...thingsGet,
          "responses",
          "201",
          "content",
          "application/json",
          "schema",
          "x-second-note",
        ),
        pointer("components", "schemas", "Thing", "x-thing-note"),
      ].sort(),
    );
  });

  it("supports ignore entries by path, path and method, and schema", async () => {
    const document = openApi({
      info: { title: "Test API", version: "1.0.0", "x-info-note": 1 },
      paths: {
        "/v1/things": {
          parameters: [
            { name: "q", in: "query", schema: { type: "string" }, "x-path-parameter": 1 },
          ],
          get: {
            operationId: "listThings",
            "x-get-note": 1,
            responses: { "200": okResponse({ type: "object", "x-inline-schema": 1 }) },
          },
          post: {
            operationId: "createThing",
            "x-post-note": 1,
            responses: { "201": okResponse() },
          },
        },
        "/v1/others": {
          get: {
            operationId: "listOthers",
            "x-others-note": 1,
            responses: { "200": okResponse() },
          },
        },
      },
      components: {
        schemas: {
          LegacyThing: {
            type: "object",
            "x-legacy-note": 1,
            properties: { label: { type: "string", "x-nested-note": 1 } },
          },
          Thing: { type: "object", "x-thing-note": 1 },
        },
      },
    });
    const all = [
      pointer("info", "x-info-note"),
      pointer("paths", "/v1/things", "parameters", "0", "x-path-parameter"),
      pointer("paths", "/v1/things", "get", "x-get-note"),
      pointer(
        "paths",
        "/v1/things",
        "get",
        "responses",
        "200",
        "content",
        "application/json",
        "schema",
        "x-inline-schema",
      ),
      pointer("paths", "/v1/things", "post", "x-post-note"),
      pointer("paths", "/v1/others", "get", "x-others-note"),
      pointer("components", "schemas", "LegacyThing", "x-legacy-note"),
      pointer("components", "schemas", "LegacyThing", "properties", "label", "x-nested-note"),
      pointer("components", "schemas", "Thing", "x-thing-note"),
    ].sort();
    const withIgnore = (ignore: unknown[]) => ({
      [`photon-ads/${NAME_RULE}`]: { severity: "error", ignore },
    });

    expect(await lintPointers(document, NAME_RULE)).toEqual(all);
    expect(
      await lintPointers(
        document,
        NAME_RULE,
        withIgnore([{ path: "/v1/things", method: "GET", reason: "Owned by the things service" }]),
      ),
    ).toEqual(
      all.filter(
        (at) =>
          !at.startsWith(pointer("paths", "/v1/things", "get")) || at.includes("/x-path-parameter"),
      ),
    );
    expect(
      await lintPointers(
        document,
        NAME_RULE,
        withIgnore([{ path: "/v1/things/", reason: "Owned by the things service" }]),
      ),
    ).toEqual(all.filter((at) => !at.startsWith(pointer("paths", "/v1/things"))));
    expect(
      await lintPointers(
        document,
        NAME_RULE,
        withIgnore([{ schema: "LegacyThing", reason: "Pending rename by its owner" }]),
      ),
    ).toEqual(all.filter((at) => !at.startsWith(pointer("components", "schemas", "LegacyThing"))));
  });
});

describe("ADS-0011 end-to-end Redocly CLI enforcement: union discriminator", () => {
  const branches = [schemaRef("Https"), schemaRef("Unknown")];
  const branchSchemas = {
    Https: {
      type: "object",
      required: ["type"],
      properties: { type: { type: "string", const: "https" } },
    },
    Unknown: { type: "object", required: ["type"], properties: { type: { type: "string" } } },
  };
  const unionExtension = (discriminator: unknown) => ({
    "x-photon-union": { discriminator, unknown: "#/components/schemas/Unknown" },
  });

  it("accepts unions whose OpenAPI discriminator matches, and extensions that name no discriminator", async () => {
    expect(
      await lintPointers(
        openApi({
          components: {
            schemas: {
              ...branchSchemas,
              OneOfTarget: {
                oneOf: branches,
                discriminator: { propertyName: "type" },
                ...unionExtension("type"),
              },
              AnyOfTarget: {
                anyOf: branches,
                discriminator: {
                  propertyName: "type",
                  mapping: { https: "#/components/schemas/Https" },
                },
                ...unionExtension("type"),
              },
              NoDiscriminatorMember: {
                oneOf: branches,
                "x-photon-union": { unknown: "#/components/schemas/Unknown" },
              },
              NonStringMember: { oneOf: branches, ...unionExtension({ propertyName: "type" }) },
              ScalarExtension: { oneOf: branches, "x-photon-union": "type" },
              AllOfOnly: { allOf: [schemaRef("Https")], ...unionExtension("type") },
              NotAUnion: { type: "object", ...unionExtension("type") },
              RefToMatchingUnion: { ...schemaRef("OneOfTarget"), ...unionExtension("type") },
            },
          },
        }),
        UNION_RULE,
      ),
    ).toEqual([]);
  });

  it("checks only x-photon- extensions", async () => {
    const problems = await lintAds0011(
      openApi({
        components: {
          schemas: {
            ...branchSchemas,
            Target: { oneOf: branches, "x-union": { discriminator: "type" } },
          },
        },
      }),
    );
    expect(problems.map((problem) => problem.rule)).toEqual([NAME_RULE]);
  });

  it("reports a union extension without a matching OpenAPI discriminator", async () => {
    const problems = await lintAds0011(
      openApi({
        paths: {
          "/v1/targets": {
            get: {
              operationId: "listTargets",
              responses: {
                "200": okResponse({ oneOf: branches, ...unionExtension("type") }),
              },
            },
          },
        },
        components: {
          schemas: {
            ...branchSchemas,
            Missing: { oneOf: branches, ...unionExtension("type") },
            EmptyDiscriminator: {
              oneOf: branches,
              discriminator: { mapping: { https: "#/components/schemas/Https" } },
              ...unionExtension("type"),
            },
            Mismatched: {
              anyOf: branches,
              discriminator: { propertyName: "kind" },
              ...unionExtension("type"),
            },
            Nested: {
              type: "object",
              properties: { target: { oneOf: branches, ...unionExtension("type") } },
            },
            RefToUnion: { ...schemaRef("Missing"), ...unionExtension("type") },
            RefWithOwnDiscriminator: {
              ...schemaRef("Missing"),
              discriminator: { propertyName: "type" },
              ...unionExtension("type"),
            },
          },
        },
      }),
    );
    const schemas = ["components", "schemas"];
    const at = (...segments: string[]) => pointer(...segments, "x-photon-union", "discriminator");
    const unionProblems = problems.filter((problem) => problem.rule === UNION_RULE);
    expect(unionProblems.map((problem) => problem.pointer)).toEqual(
      [
        at(...schemas, "EmptyDiscriminator"),
        at(...schemas, "Mismatched"),
        at(...schemas, "Missing"),
        at(...schemas, "Nested", "properties", "target"),
        at(...schemas, "RefToUnion"),
        at(
          "paths",
          "/v1/targets",
          "get",
          "responses",
          "200",
          "content",
          "application/json",
          "schema",
        ),
      ].sort(),
    );
    expect(
      unionProblems.find((problem) => problem.pointer === at(...schemas, "Missing"))?.message,
    ).toBe(
      'Schema with "oneOf" has "x-photon-union" naming the discriminating property "type", but the schema has no OpenAPI "discriminator.propertyName". Declare "discriminator" with propertyName "type", and keep only what OpenAPI cannot express in the extension (ADS-0011).',
    );
    expect(
      unionProblems.find((problem) => problem.pointer === at(...schemas, "Mismatched"))?.message,
    ).toBe(
      'Schema with "anyOf" has "x-photon-union" naming the discriminating property "type", but its OpenAPI "discriminator" has propertyName "kind". Use the same property in both (ADS-0011).',
    );
  });

  it("merges fields beside intermediate $ref hops into the union and its discriminator", async () => {
    const problems = await lintAds0011(
      openApi({
        components: {
          schemas: {
            ...branchSchemas,
            Base: { oneOf: branches },
            Tagged: { ...schemaRef("Base"), discriminator: { propertyName: "type" } },
            UsesTagged: { ...schemaRef("Tagged"), ...unionExtension("type") },
            Plain: { type: "object" },
            UnionHop: { ...schemaRef("Plain"), oneOf: branches },
            UsesUnionHop: { ...schemaRef("UnionHop"), ...unionExtension("type") },
          },
        },
      }),
    );
    expect(
      problems.filter((problem) => problem.rule === UNION_RULE).map((problem) => problem.pointer),
    ).toEqual([
      pointer("components", "schemas", "UsesUnionHop", "x-photon-union", "discriminator"),
    ]);
  });

  it("still checks a schema that an extension value references or shares through a YAML alias", async () => {
    const thing = ["components", "schemas", "Thing"];
    const thingSchema = {
      type: "object",
      properties: {
        code: { type: "string", "x-internal": true },
        target: { oneOf: branches, ...unionExtension("type") },
      },
    };
    const expected = [
      [NAME_RULE, pointer(...thing, "properties", "code", "x-internal")],
      [UNION_RULE, pointer(...thing, "properties", "target", "x-photon-union", "discriminator")],
    ].sort();
    for (const snapshot of [schemaRef("Thing"), thingSchema]) {
      const problems = await lintAds0011(
        openApi({
          paths: {
            "/v1/things": {
              get: {
                operationId: "listThings",
                "x-photon-snapshot": snapshot,
                responses: { "200": okResponse(schemaRef("Thing")) },
              },
            },
          },
          components: { schemas: { ...branchSchemas, Thing: thingSchema } },
        }),
      );
      expect(problems.map((problem) => [problem.rule, problem.pointer]).sort()).toEqual(expected);
    }
  });

  it("supports ignore entries by schema and by path and method", async () => {
    const document = openApi({
      paths: {
        "/v1/targets": {
          get: {
            operationId: "listTargets",
            responses: { "200": okResponse({ oneOf: branches, ...unionExtension("type") }) },
          },
          post: {
            operationId: "createTarget",
            responses: { "201": okResponse({ oneOf: branches, ...unionExtension("type") }) },
          },
        },
      },
      components: {
        schemas: {
          ...branchSchemas,
          LegacyTarget: { oneOf: branches, ...unionExtension("type") },
        },
      },
    });
    const responseSchema = (method: string, status: string) =>
      pointer(
        "paths",
        "/v1/targets",
        method,
        "responses",
        status,
        "content",
        "application/json",
        "schema",
        "x-photon-union",
        "discriminator",
      );
    expect(
      await lintPointers(document, UNION_RULE, {
        [`photon-ads/${UNION_RULE}`]: {
          severity: "error",
          ignore: [
            { schema: "LegacyTarget", reason: "Pending migration by its owner" },
            { path: "/v1/targets", method: "post", reason: "Pending migration by its owner" },
          ],
        },
      }),
    ).toEqual([responseSchema("get", "200")]);
  });
});
