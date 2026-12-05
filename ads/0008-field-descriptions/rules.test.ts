import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";
import { isRecord, type ResolverFn } from "../../src/schema-utils.js";
import {
  ADS_0008_METADATA,
  hasParameterDescription,
  hasSchemaDescription,
  hasText,
  parameterDescriptionState,
} from "./rules.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const REDOCLY_BIN = resolve(REPO_ROOT, "node_modules/.bin/redocly");
const REDOCLY_CONFIG = resolve(REPO_ROOT, "redocly.yaml");
const PLUGIN_DIST = resolve(REPO_ROOT, "dist/src/redocly-plugin.js");

const PARAMETER_RULE = "ads-0008-parameter-description";
const PROPERTY_RULE = "ads-0008-request-body-property-description";

interface RedoclyJsonProblem {
  ruleId: string;
  message: string;
  location?: Array<{ pointer?: string }>;
}

interface Ads0008Problem {
  rule: string;
  pointer: string | undefined;
  message: string;
}

let tempDir: string;
let fileCounter = 0;

async function writeConfig(rules: Record<string, unknown>): Promise<string> {
  fileCounter += 1;
  const configPath = join(tempDir, `redocly-${fileCounter}.yaml`);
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

async function lintProblems(
  paths: Record<string, unknown>,
  components?: Record<string, unknown>,
  options: { readonly config?: string; readonly openapi?: string } = {},
): Promise<Ads0008Problem[]> {
  fileCounter += 1;
  const specPath = join(tempDir, `spec-${fileCounter}.yaml`);
  const doc = {
    openapi: options.openapi ?? "3.1.0",
    info: {
      title: "Test API",
      version: "1.0.0",
      description: "Test specification for ADS-0008.",
      license: { name: "Apache-2.0", url: "https://www.apache.org/licenses/LICENSE-2.0" },
    },
    servers: [{ url: "https://api.example.com" }],
    paths,
    ...(components ? { components } : {}),
  };
  await writeFile(specPath, stringifyYaml(doc), "utf8");
  const result = spawnSync(
    REDOCLY_BIN,
    ["lint", specPath, "--config", options.config ?? REDOCLY_CONFIG, "--format=json"],
    { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (!result.stdout?.trim()) {
    throw new Error(`Redocly failed without JSON output (exit ${result.status}): ${result.stderr}`);
  }
  const report = JSON.parse(result.stdout) as { problems: RedoclyJsonProblem[] };
  return report.problems
    .map((problem) => ({
      rule: problem.ruleId.replace("photon-ads/", ""),
      pointer: problem.location?.[0]?.pointer,
      message: problem.message,
    }))
    .filter((problem) => problem.rule === PARAMETER_RULE || problem.rule === PROPERTY_RULE)
    .sort((a, b) => `${a.rule}${a.pointer}`.localeCompare(`${b.rule}${b.pointer}`));
}

async function lintAds0008(
  paths: Record<string, unknown>,
  components?: Record<string, unknown>,
  options: { readonly config?: string; readonly openapi?: string } = {},
): Promise<Array<{ rule: string; pointer: string | undefined }>> {
  const problems = await lintProblems(paths, components, options);
  return problems.map(({ rule, pointer }) => ({ rule, pointer }));
}

function param(name: string, location: string, description?: string): Record<string, unknown> {
  return {
    name,
    in: location,
    ...(location === "path" ? { required: true } : {}),
    ...(description === undefined ? {} : { description }),
    schema: { type: "string" },
  };
}

function op(operationId: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    operationId,
    summary: operationId,
    responses: { "204": { description: "No content." }, "400": { description: "Bad request." } },
    ...extra,
  };
}

function jsonBody(schema: unknown): Record<string, unknown> {
  return { required: true, content: { "application/json": { schema } } };
}

const parameterRef = (name: string) => ({ $ref: `#/components/parameters/${name}` });
const schemaRef = (name: string) => ({ $ref: `#/components/schemas/${name}` });

const parameterAt = (pointer: string) => ({ rule: PARAMETER_RULE, pointer });
const propertyAt = (pointer: string) => ({ rule: PROPERTY_RULE, pointer });

function resolverFor(doc: Record<string, unknown>): ResolverFn {
  return (<T>(node: { $ref: string }) => {
    let current: unknown = doc;
    for (const token of node.$ref.slice(2).split("/")) {
      current = isRecord(current) ? current[token] : undefined;
    }
    return { node: current as T };
  }) as ResolverFn;
}

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "photon-ads-0008-"));
});

afterAll(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

describe("ADS-0008 unit helpers", () => {
  it("exposes metadata for both ADS-0008 rules", () => {
    expect(ADS_0008_METADATA.ads).toBe("0008");
    expect(ADS_0008_METADATA.folder).toBe("0008-field-descriptions");
    expect(ADS_0008_METADATA.rules.map((rule) => [rule.id, rule.severity])).toEqual([
      ["photon-ads/ads-0008-parameter-description", "error"],
      ["photon-ads/ads-0008-request-body-property-description", "error"],
    ]);
  });

  it("treats only non-blank strings as descriptions", () => {
    expect(hasText("Maximum number of items to return.")).toBe(true);
    expect(hasText("")).toBe(false);
    expect(hasText(" \t\n ")).toBe(false);
    expect(hasText(undefined)).toBe(false);
    expect(hasText(42)).toBe(false);
  });

  it("finds a parameter description inline, beside a $ref, or on the referenced Parameter Object", () => {
    const resolve = resolverFor({
      components: {
        parameters: {
          Described: param("pageSize", "query", "Maximum number of items to return."),
          Bare: param("pageToken", "query"),
        },
      },
    });
    expect(hasParameterDescription(param("q", "query", "Search text."), resolve)).toBe(true);
    expect(hasParameterDescription(param("q", "query", "   "), resolve)).toBe(false);
    expect(hasParameterDescription(parameterRef("Described"), resolve)).toBe(true);
    expect(hasParameterDescription(parameterRef("Bare"), resolve)).toBe(false);
    expect(
      hasParameterDescription(
        { ...parameterRef("Bare"), description: "Opaque page token." },
        resolve,
      ),
    ).toBe(true);
    expect(hasParameterDescription({ ...parameterRef("Bare"), description: " " }, resolve)).toBe(
      false,
    );
    expect(
      hasParameterDescription({ ...parameterRef("Described"), description: "" }, resolve),
    ).toBe(false);
    expect(
      parameterDescriptionState({ ...parameterRef("Described"), description: " " }, resolve),
    ).toBe("blank-override");
    expect(parameterDescriptionState(param("q", "query", ""), resolve)).toBe("missing");
    expect(
      hasParameterDescription(
        { ...parameterRef("Bare"), description: "Opaque page token." },
        resolve,
        undefined,
        false,
      ),
    ).toBe(false);
    expect(
      parameterDescriptionState(
        { ...parameterRef("Described"), description: " " },
        resolve,
        undefined,
        false,
      ),
    ).toBe("described");
    expect(hasParameterDescription(parameterRef("Missing"), resolve)).toBe(false);
    expect(hasParameterDescription(null, resolve)).toBe(false);
  });

  it("finds a property description on the schema, beside a $ref, or through $ref and allOf only", () => {
    const resolve = resolverFor({
      components: {
        schemas: {
          Region: { type: "string", description: "Region that stores the data." },
          Code: { type: "string" },
          Wrapped: { allOf: [schemaRef("Region")] },
        },
      },
    });
    expect(hasSchemaDescription({ type: "string", description: "Display name." }, resolve)).toBe(
      true,
    );
    expect(hasSchemaDescription({ type: "string", description: "" }, resolve)).toBe(false);
    expect(hasSchemaDescription(schemaRef("Region"), resolve)).toBe(true);
    expect(hasSchemaDescription(schemaRef("Code"), resolve)).toBe(false);
    expect(
      hasSchemaDescription({ ...schemaRef("Code"), description: "Short code." }, resolve),
    ).toBe(true);
    expect(
      hasSchemaDescription(
        { ...schemaRef("Code"), description: "Short code." },
        resolve,
        undefined,
        false,
      ),
    ).toBe(false);
    expect(
      hasSchemaDescription(
        { allOf: [schemaRef("Code")], description: "Short code." },
        resolve,
        undefined,
        false,
      ),
    ).toBe(true);
    expect(hasSchemaDescription(schemaRef("Region"), resolve, undefined, false)).toBe(true);
    const codeWithAllOf = { ...schemaRef("Code"), allOf: [{ description: "Short code." }] };
    expect(hasSchemaDescription(codeWithAllOf, resolve)).toBe(true);
    expect(hasSchemaDescription(codeWithAllOf, resolve, undefined, false)).toBe(false);
    expect(hasSchemaDescription({ allOf: [schemaRef("Region")] }, resolve)).toBe(true);
    expect(hasSchemaDescription(schemaRef("Wrapped"), resolve)).toBe(true);
    expect(hasSchemaDescription({ oneOf: [schemaRef("Region"), { type: "null" }] }, resolve)).toBe(
      false,
    );
    expect(hasSchemaDescription(true, resolve)).toBe(false);
  });
});

describe("ADS-0008 end-to-end Redocly CLI enforcement", () => {
  it("passes described parameters and request fields, read-only fields, and bodies without properties", async () => {
    expect(
      await lintAds0008(
        {
          "/v1/projects/{projectId}/webhooks": {
            parameters: [parameterRef("ProjectId")],
            get: op("listWebhooks", {
              parameters: [
                parameterRef("PageSize"),
                { ...parameterRef("PageToken"), description: "Token from a previous response." },
              ],
            }),
            post: op("createWebhook", {
              parameters: [parameterRef("IdempotencyKey")],
              requestBody: { $ref: "#/components/requestBodies/CreateWebhook" },
            }),
          },
          "/v1/projects/{projectId}/webhooks/{webhookId}": {
            parameters: [
              param("projectId", "path", "Identifier of the project."),
              param("webhookId", "path", "Identifier of the webhook."),
            ],
            patch: op("updateWebhook", {
              requestBody: jsonBody({
                type: "object",
                properties: {
                  url: { type: "string", format: "uri", description: "New delivery URL." },
                  enabled: schemaRef("Enabled"),
                  endpoint: { ...schemaRef("Endpoint"), description: "Endpoint label." },
                  region: { allOf: [schemaRef("Region")] },
                  id: { type: "string", readOnly: true },
                  createdAt: schemaRef("Timestamp"),
                  removed: false,
                },
              }),
            }),
          },
          "/v1/projects/{projectId}/files": {
            parameters: [parameterRef("ProjectId")],
            post: op("uploadFile", {
              requestBody: {
                content: {
                  "application/octet-stream": { schema: { type: "string", format: "binary" } },
                  "text/plain": {},
                },
              },
            }),
          },
        },
        {
          parameters: {
            ProjectId: param("projectId", "path", "Identifier of the project."),
            PageSize: param("pageSize", "query", "Maximum number of items. Defaults to 20."),
            PageToken: param("pageToken", "query"),
            IdempotencyKey: param("Idempotency-Key", "header", "Key that makes a retry safe."),
          },
          requestBodies: {
            CreateWebhook: {
              content: { "application/json": { schema: schemaRef("CreateWebhookRequest") } },
            },
          },
          schemas: {
            CreateWebhookRequest: {
              type: "object",
              required: ["url"],
              properties: { url: { type: "string", description: "URL that receives events." } },
            },
            Enabled: { type: "boolean", description: "Whether deliveries are active." },
            Endpoint: { type: "string" },
            Region: { type: "string", description: "Region that stores the data." },
            Timestamp: { type: "string", format: "date-time", readOnly: true },
          },
        },
      ),
    ).toEqual([]);
  });

  it("reports path, query, header, and cookie parameters without a non-blank description", async () => {
    expect(
      await lintAds0008(
        {
          "/v1/items": {
            get: op("listItems", {
              parameters: [
                param("filter", "query"),
                param("pageSize", "query", "   "),
                param("X-Trace-Mode", "header"),
                param("session", "cookie"),
                parameterRef("SharedQuery"),
              ],
            }),
            post: op("createItem", {
              parameters: [parameterRef("SharedQuery"), parameterRef("IdempotencyKey")],
            }),
          },
          "/v1/items/{itemId}": {
            parameters: [param("itemId", "path")],
            get: op("getItem"),
            delete: op("deleteItem"),
          },
          "/v1/widgets/{widgetId}": {
            parameters: [param("widgetId", "path")],
            get: op("getWidget", {
              parameters: [param("widgetId", "path", "Identifier of the widget.")],
            }),
          },
          "/v1/gadgets/{gadgetId}": {
            parameters: [param("gadgetId", "path", "Identifier of the gadget.")],
            get: op("getGadget", { parameters: [param("gadgetId", "path")] }),
          },
          "/v1/modes": {
            get: op("listModes", {
              parameters: [{ ...parameterRef("Mode"), description: "  " }],
            }),
          },
        },
        {
          parameters: {
            SharedQuery: param("q", "query"),
            IdempotencyKey: {
              name: "Idempotency-Key",
              in: "header",
              schema: { type: "string", minLength: 1, maxLength: 255 },
            },
            Mode: param("mode", "query"),
            Unused: param("unused", "query"),
          },
        },
      ),
    ).toEqual([
      parameterAt("#/components/parameters/IdempotencyKey"),
      parameterAt("#/components/parameters/Mode"),
      parameterAt("#/components/parameters/SharedQuery"),
      parameterAt("#/paths/~1v1~1gadgets~1{gadgetId}/get/parameters/0"),
      parameterAt("#/paths/~1v1~1items/get/parameters/0"),
      parameterAt("#/paths/~1v1~1items/get/parameters/1"),
      parameterAt("#/paths/~1v1~1items/get/parameters/2"),
      parameterAt("#/paths/~1v1~1items/get/parameters/3"),
      parameterAt("#/paths/~1v1~1items~1{itemId}/parameters/0"),
    ]);
  });

  it("reports top-level request fields across inline, shared, allOf, oneOf, anyOf, and multipart bodies", async () => {
    expect(
      await lintAds0008(
        {
          "/v1/notes": {
            post: op("createNote", {
              requestBody: jsonBody({
                type: "object",
                properties: {
                  title: { type: "string", description: "Title of the note." },
                  body: { type: "string" },
                  tags: { type: "string", description: " " },
                  settings: {
                    type: "object",
                    description: "Display settings of the note.",
                    properties: { color: { type: "string" } },
                  },
                },
              }),
            }),
          },
          "/v1/contacts": {
            post: op("createContact", {
              requestBody: { $ref: "#/components/requestBodies/CreateContact" },
            }),
          },
          "/v1/accounts": {
            post: op("createAccount", { requestBody: jsonBody(schemaRef("CreateAccountRequest")) }),
            patch: op("updateAccounts", {
              requestBody: jsonBody(schemaRef("CreateAccountRequest")),
            }),
          },
          "/v1/channels": {
            post: op("createChannel", {
              requestBody: jsonBody({
                oneOf: [schemaRef("SmsChannel"), schemaRef("EmailChannel")],
              }),
            }),
          },
          "/v1/labels": {
            post: op("createLabel", {
              requestBody: jsonBody({
                anyOf: [
                  {
                    type: "object",
                    properties: { value: { type: "string", description: "Text of the label." } },
                  },
                  { type: "object", properties: { value: { type: "string" } } },
                ],
              }),
            }),
          },
          "/v1/uploads": {
            post: op("createUpload", {
              requestBody: {
                content: {
                  "multipart/form-data": {
                    schema: {
                      type: "object",
                      properties: {
                        file: { type: "string", format: "binary" },
                        purpose: { type: "string", description: "What the file is for." },
                      },
                    },
                  },
                  "application/octet-stream": { schema: { type: "string", format: "binary" } },
                },
              },
            }),
          },
          "/v1/batches": {
            post: op("createBatch", {
              requestBody: jsonBody({
                type: "array",
                items: { type: "object", properties: { itemId: { type: "string" } } },
              }),
            }),
          },
        },
        {
          requestBodies: {
            CreateContact: {
              content: {
                "application/json": {
                  schema: { type: "object", properties: { email: { type: "string" } } },
                },
              },
            },
          },
          schemas: {
            CreateAccountRequest: {
              allOf: [
                schemaRef("AccountBase"),
                {
                  type: "object",
                  properties: {
                    name: { description: "Display name of the account." },
                    plan: { type: "string" },
                  },
                },
              ],
            },
            AccountBase: {
              type: "object",
              properties: {
                name: { type: "string" },
                ownerId: schemaRef("OwnerId"),
                region: schemaRef("Region"),
                id: { type: "string", readOnly: true },
              },
            },
            OwnerId: { type: "string", description: "Identifier of the user who owns it." },
            Region: { type: "string" },
            SmsChannel: {
              type: "object",
              properties: {
                kind: { type: "string", const: "sms", description: "Kind of the channel." },
                number: { type: "string", description: "Phone number in E.164 format." },
              },
            },
            EmailChannel: {
              type: "object",
              properties: { kind: { type: "string", const: "email" }, address: { type: "string" } },
            },
          },
        },
      ),
    ).toEqual([
      propertyAt(
        "#/components/requestBodies/CreateContact/content/application~1json/schema/properties/email",
      ),
      propertyAt("#/components/schemas/AccountBase/properties/region"),
      propertyAt("#/components/schemas/CreateAccountRequest/allOf/1/properties/plan"),
      propertyAt("#/components/schemas/EmailChannel/properties/address"),
      propertyAt("#/components/schemas/EmailChannel/properties/kind"),
      propertyAt(
        "#/paths/~1v1~1labels/post/requestBody/content/application~1json/schema/anyOf/1/properties/value",
      ),
      propertyAt(
        "#/paths/~1v1~1notes/post/requestBody/content/application~1json/schema/properties/body",
      ),
      propertyAt(
        "#/paths/~1v1~1notes/post/requestBody/content/application~1json/schema/properties/tags",
      ),
      propertyAt(
        "#/paths/~1v1~1uploads/post/requestBody/content/multipart~1form-data/schema/properties/file",
      ),
    ]);
  });

  it("honors rule-level ignore entries by path, method, and component schema", async () => {
    const config = await writeConfig({
      [`photon-ads/${PARAMETER_RULE}`]: {
        severity: "error",
        ignore: [
          { path: "/v1/legacy", method: "get", reason: "Existing list contract" },
          { path: "/v1/old/{oldId}", reason: "Retired route" },
        ],
      },
      [`photon-ads/${PROPERTY_RULE}`]: {
        severity: "error",
        ignore: [
          { path: "/v1/legacy", method: "post", reason: "Existing create contract" },
          { schema: "LegacyInput", reason: "Shared legacy input" },
        ],
      },
    });
    expect(
      await lintAds0008(
        {
          "/v1/legacy": {
            get: op("listLegacy", { parameters: [param("q", "query")] }),
            post: op("createLegacy", {
              parameters: [param("mode", "query")],
              requestBody: jsonBody({ type: "object", properties: { name: { type: "string" } } }),
            }),
          },
          "/v1/old/{oldId}": {
            parameters: [param("oldId", "path")],
            get: op("getOld", { parameters: [param("view", "query")] }),
            delete: op("deleteOld"),
          },
          "/v1/modern": {
            post: op("createModern", {
              requestBody: jsonBody({
                allOf: [
                  schemaRef("LegacyInput"),
                  { type: "object", properties: { label: { type: "string" } } },
                ],
              }),
            }),
          },
        },
        {
          schemas: { LegacyInput: { type: "object", properties: { code: { type: "string" } } } },
        },
        { config },
      ),
    ).toEqual([
      parameterAt("#/paths/~1v1~1legacy/post/parameters/0"),
      propertyAt(
        "#/paths/~1v1~1modern/post/requestBody/content/application~1json/schema/allOf/1/properties/label",
      ),
    ]);
  });

  it("reports an empty description next to a $ref at the usage, even when the component has one", async () => {
    const problems = await lintProblems(
      {
        "/v1/things": {
          get: op("listThings", {
            parameters: [{ ...parameterRef("PageSize"), description: " " }],
          }),
        },
        "/v1/widgets": { get: op("listWidgets", { parameters: [parameterRef("PageSize")] }) },
      },
      {
        parameters: { PageSize: param("pageSize", "query", "Maximum number of items to return.") },
      },
    );
    expect(problems).toEqual([
      {
        rule: PARAMETER_RULE,
        pointer: "#/paths/~1v1~1things/get/parameters/0",
        message:
          'GET "/v1/things" query parameter "pageSize" sets an empty "description" next to its "$ref", which overrides the referenced description. Remove the empty "description" or give it text (ADS-0008).',
      },
    ]);
  });

  it("reports an empty description on an intermediate $ref at that reference, not at the described component", async () => {
    const components = {
      parameters: {
        PageSize: param("pageSize", "query", "Maximum number of items to return."),
        Limit: { ...parameterRef("PageSize"), description: "" },
        DescribedLimit: { ...parameterRef("PageSize"), description: "Items per page." },
      },
    };
    const paths = {
      "/v1/things": {
        get: op("listThings", { parameters: [parameterRef("Limit")] }),
      },
      "/v1/widgets": {
        get: op("listWidgets", { parameters: [parameterRef("DescribedLimit")] }),
      },
      "/v1/gadgets": {
        get: op("listGadgets", { parameters: [{ ...parameterRef("Limit"), description: " " }] }),
      },
    };
    expect(await lintProblems(paths, components)).toEqual([
      {
        rule: PARAMETER_RULE,
        pointer: "#/components/parameters/Limit",
        message:
          'Referenced query parameter "pageSize" sets an empty "description" next to its "$ref", which overrides the referenced description. Remove the empty "description" or give it text (ADS-0008).',
      },
      {
        rule: PARAMETER_RULE,
        pointer: "#/paths/~1v1~1gadgets/get/parameters/0",
        message:
          'GET "/v1/gadgets" query parameter "pageSize" sets an empty "description" next to its "$ref", which overrides the referenced description. Remove the empty "description" or give it text (ADS-0008).',
      },
    ]);
  });

  it("finds a description in an allOf beside an intermediate $ref", async () => {
    const findings = await lintAds0008(
      {
        "/v1/things": {
          post: op("createThing", { requestBody: jsonBody(schemaRef("ThingInput")) }),
        },
      },
      {
        schemas: {
          ThingInput: {
            type: "object",
            properties: { code: schemaRef("ThingCode"), label: schemaRef("BareCode") },
          },
          ThingCode: { $ref: "#/components/schemas/Code", allOf: [{ description: "Short code." }] },
          BareCode: { $ref: "#/components/schemas/Code", allOf: [{ minLength: 1 }] },
          Code: { type: "string" },
        },
      },
    );
    expect(findings).toEqual([propertyAt("#/components/schemas/ThingInput/properties/label")]);
  });

  it("reports a request body whose object variants exceed the analysis cap", async () => {
    const branches = Array.from({ length: 257 }, (_, index) => ({
      type: "object",
      properties: { [`field${index}`]: { type: "string", description: "A described field." } },
    }));
    const problems = await lintProblems({
      "/v1/things": { post: op("createThing", { requestBody: jsonBody({ anyOf: branches }) }) },
    });
    expect(problems).toEqual([
      {
        rule: PROPERTY_RULE,
        pointer: "#/paths/~1v1~1things/post/requestBody/content/application~1json/schema",
        message:
          'POST "/v1/things" request body (application/json) exceeds the 256-variant union analysis cap, so its fields could not all be checked. Simplify the schema, or review its field descriptions and record an "ignore" entry with a reason (ADS-0008).',
      },
    ]);
  });

  it("names the operation, path, or component in each message, including on OpenAPI 3.0", async () => {
    const problems = await lintProblems(
      {
        "/v1/things": {
          get: op("listThings", { parameters: [param("filter", "query"), parameterRef("Query")] }),
          post: op("createThing", {
            requestBody: jsonBody({
              allOf: [schemaRef("ThingInput"), { properties: { name: { type: "string" } } }],
            }),
          }),
        },
        "/v1/things/{thingId}": {
          parameters: [param("thingId", "path")],
          get: op("getThing"),
        },
      },
      {
        parameters: { Query: param("q", "query") },
        schemas: { ThingInput: { type: "object", properties: { code: { type: "string" } } } },
      },
      { openapi: "3.0.3" },
    );
    expect(problems.map((problem) => problem.message)).toEqual([
      'Referenced query parameter "q" has no description. Add a non-empty "description" to the Parameter Object; OpenAPI 3.0 ignores a "description" next to a "$ref" (ADS-0008).',
      'GET "/v1/things" query parameter "filter" has no description. Add a non-empty "description" that says what the value means to the caller (ADS-0008).',
      'Path-level path parameter "thingId" on "/v1/things/{thingId}" has no description. Add a non-empty "description" that says what the value means to the caller (ADS-0008).',
      'Request body field "code" in schema "ThingInput" has no description. Add a non-empty "description" to the property or on the schema it references; OpenAPI 3.0 ignores a "description" next to a "$ref" (ADS-0008).',
      'POST "/v1/things" request body field "name" (application/json) has no description. Add a non-empty "description" to the property or on the schema it references; OpenAPI 3.0 ignores a "description" next to a "$ref" (ADS-0008).',
    ]);
  });

  it("accepts a description next to a $ref on OpenAPI 3.1 but not on OpenAPI 3.0", async () => {
    const paths = {
      "/v1/webhooks": {
        get: op("listWebhooks", {
          parameters: [
            { ...parameterRef("PageToken"), description: "Opaque token for the next page." },
          ],
        }),
        post: op("createWebhook", {
          requestBody: jsonBody({
            type: "object",
            properties: {
              retryPolicy: {
                ...schemaRef("RetryPolicy"),
                description: "How deliveries are retried.",
              },
              backoff: {
                allOf: [schemaRef("RetryPolicy")],
                description: "How long to wait between retries.",
              },
            },
          }),
        }),
      },
    };
    const components = {
      parameters: { PageToken: param("pageToken", "query") },
      schemas: { RetryPolicy: { type: "object", properties: {} } },
    };
    expect(await lintAds0008(paths, components)).toEqual([]);
    expect(await lintAds0008(paths, components, { openapi: "3.0.3" })).toEqual([
      { rule: PARAMETER_RULE, pointer: "#/components/parameters/PageToken" },
      {
        rule: PROPERTY_RULE,
        pointer:
          "#/paths/~1v1~1webhooks/post/requestBody/content/application~1json/schema/properties/retryPolicy",
      },
    ]);
  });

  it("ignores $ref sibling readOnly and body properties on OpenAPI 3.0 but honors them on 3.1", async () => {
    const paths = {
      "/v1/items": {
        post: op("createItem", {
          requestBody: jsonBody({
            ...schemaRef("BaseBody"),
            properties: {
              code: { type: "string", description: "Sibling description next to body $ref." },
            },
          }),
        }),
        put: op("replaceItem", {
          requestBody: jsonBody({
            type: "object",
            properties: {
              siblingReadOnly: { ...schemaRef("PlainCode"), readOnly: true },
              targetReadOnly: schemaRef("ReadOnlyCode"),
              wrappedReadOnly: { allOf: [schemaRef("PlainCode")], readOnly: true },
            },
          }),
        }),
      },
    };
    const components = {
      schemas: {
        BaseBody: { type: "object", properties: { code: { type: "string" } } },
        PlainCode: { type: "string" },
        ReadOnlyCode: { type: "string", readOnly: true },
      },
    };
    expect(await lintAds0008(paths, components)).toEqual([]);
    expect(await lintAds0008(paths, components, { openapi: "3.0.3" })).toEqual([
      propertyAt("#/components/schemas/BaseBody/properties/code"),
      propertyAt(
        "#/paths/~1v1~1items/put/requestBody/content/application~1json/schema/properties/siblingReadOnly",
      ),
    ]);
  });

  it("preserves allowed types when deduplicating property-less union branches inside allOf", async () => {
    expect(
      await lintAds0008({
        "/v1/typed": {
          post: op("createTyped", {
            requestBody: jsonBody({
              allOf: [
                { oneOf: [{ type: "string" }, { type: "object" }] },
                { type: "object", properties: { name: { type: "string" } } },
              ],
            }),
          }),
        },
      }),
    ).toEqual([
      propertyAt(
        "#/paths/~1v1~1typed/post/requestBody/content/application~1json/schema/allOf/1/properties/name",
      ),
    ]);
  });

  it("resolves parameters and property schemas against the document that declares them", async () => {
    await writeFile(
      join(tempDir, "common.yaml"),
      stringifyYaml({
        components: {
          parameters: {
            Described: param("pageSize", "query", "Maximum number of items to return."),
            Bare: param("pageToken", "query"),
          },
          schemas: {
            Payload: { type: "object", properties: { note: schemaRef("Note") } },
            Note: { type: "string", description: "Free text shown to the recipient." },
            Plain: { type: "object", properties: { text: { type: "string" } } },
          },
        },
      }),
      "utf8",
    );
    expect(
      await lintAds0008({
        "/v1/remote": {
          get: op("listRemote", {
            parameters: [
              { $ref: "./common.yaml#/components/parameters/Described" },
              { $ref: "./common.yaml#/components/parameters/Bare" },
            ],
          }),
          post: op("createRemote", {
            requestBody: jsonBody({ $ref: "./common.yaml#/components/schemas/Payload" }),
          }),
          put: op("replaceRemote", {
            requestBody: jsonBody({ $ref: "./common.yaml#/components/schemas/Plain" }),
          }),
        },
      }),
    ).toEqual([
      parameterAt("#/components/parameters/Bare"),
      propertyAt("#/components/schemas/Plain/properties/text"),
    ]);
  });
});
