import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createLintHarness,
  type LintHarness,
  VALID_FIXTURE,
} from "../0013-api-versioning/test-helpers.js";
import {
  ADS_0015_METADATA,
  ads0015Rules,
  componentNameProblems,
  nominalKind,
  pascalCase,
} from "./rules.js";

const RULE_NAMES = ADS_0015_METADATA.rules.map((rule) => rule.name);
const UNNAMED = "ads-0015-no-unnamed-schemas";
const NAME = "ads-0015-component-name";
const UNRESOLVED = "ads-0015-no-unresolved-references";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: unknown) => ({ content: { "application/json": { schema } } });
const ok = (schema: unknown) => ({ "200": { description: "OK", ...json(schema) } });

function doc(
  paths: Record<string, unknown>,
  schemas: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    openapi: "3.1.0",
    info: { title: "ADS-0015 Test API", version: "2026-07-01" },
    paths,
    ...extra,
    components: { ...((extra.components as Record<string, unknown>) ?? {}), schemas },
  };
}

const unnamed = (pointer: string, kind: string, where: string, suggestion?: string) => ({
  rule: UNNAMED,
  pointer,
  message: `Inline ${kind} schema (${where}) must be a $ref to a named component schema${suggestion === undefined ? "" : `; suggested name "${suggestion}"`} (ADS-0015).`,
});

const unresolved = (name: string) => ({
  rule: UNRESOLVED,
  pointer: `#/components/schemas/${name}`,
  message: `Component schema "${name}" is referenced but not defined in components.schemas (ADS-0015).`,
});

describe("ADS-0015 metadata and helpers", () => {
  it("exports three rules at error severity matching metadata", () => {
    expect(ADS_0015_METADATA.ads).toBe("0015");
    expect(ADS_0015_METADATA.slug).toBe("ads-0015");
    expect(ADS_0015_METADATA.folder).toBe("0015-named-schemas");
    expect(RULE_NAMES).toEqual([UNNAMED, NAME, UNRESOLVED]);
    expect(ADS_0015_METADATA.rules.every((rule) => rule.severity === "error")).toBe(true);
    expect(Object.keys(ads0015Rules).sort()).toEqual([...RULE_NAMES].sort());
  });

  it("classifies the schemas that become named types", () => {
    expect(nominalKind({ type: "object", properties: { id: { type: "string" } } })).toBe("object");
    expect(nominalKind({ patternProperties: { "^x-": { type: "string" } } })).toBe("object");
    expect(nominalKind({ type: "object", additionalProperties: false })).toBe("object");
    expect(nominalKind({ type: "string", enum: ["a", "b"] })).toBe("enum");
    expect(nominalKind({ oneOf: [ref("A"), ref("B")] })).toBe("union");
    expect(nominalKind({ allOf: [ref("A"), ref("B")] })).toBe("intersection");
    expect(nominalKind({ allOf: [ref("A"), { properties: { b: {} } }] })).toBe("intersection");
    expect(nominalKind({ allOf: [{ type: "object" }] })).toBe("intersection");

    expect(nominalKind({ type: "string", format: "date-time" })).toBeUndefined();
    expect(nominalKind({ type: "string", const: "a" })).toBeUndefined();
    expect(nominalKind({ enum: [null] })).toBeUndefined();
    expect(nominalKind({ type: "array", items: { type: "string" } })).toBeUndefined();
    expect(
      nominalKind({ type: "object", additionalProperties: { type: "string" } }),
    ).toBeUndefined();
    expect(nominalKind({ type: "object" })).toBeUndefined();
    expect(nominalKind({ anyOf: [ref("A"), { type: "null" }] })).toBeUndefined();
    expect(nominalKind({ oneOf: [ref("A")], anyOf: [ref("B")] })).toBeUndefined();
    expect(nominalKind({ allOf: [ref("A")], description: "A, described here." })).toBeUndefined();
    expect(nominalKind({ allOf: [ref("A"), { description: "Annotation only." }] })).toBeUndefined();
    expect(nominalKind(ref("A"))).toBeUndefined();
  });

  it("checks component names against the convention", () => {
    for (const name of [
      "Webhook",
      "HttpsWebhookTarget",
      "Ipv4Address",
      "OAuthClient",
      "V1Project",
    ]) {
      expect(componentNameProblems(name)).toEqual([]);
    }
    const notPascal =
      "is not PascalCase (ASCII letters and digits, starting with an uppercase letter)";
    expect(componentNameProblems("webhook_target")).toEqual([notPascal]);
    expect(componentNameProblems("input__Webhook")).toEqual([notPascal]);
    expect(componentNameProblems("Webhook.Target")).toEqual([notPascal]);
    expect(componentNameProblems("WebhookSchema")).toEqual(['ends in "Schema"']);
    expect(componentNameProblems("WebhookTarget2")).toEqual(["ends in a number"]);
    expect(componentNameProblems("Shared_3fa85f6c")).toEqual([
      notPascal,
      'contains the hash-like hexadecimal run "3fa85f6c"',
    ]);
    expect(componentNameProblems("Photon20260701_Webhook")).toEqual([notPascal]);
    expect(componentNameProblems("Webhookdeadbeef")).toEqual([]);
    expect(componentNameProblems("Webhook12345678")).toEqual(["ends in a number"]);
  });

  it("builds PascalCase suggestions from operation, parameter, and property names", () => {
    expect(pascalCase("createWebhook")).toBe("CreateWebhook");
    expect(pascalCase("Idempotency-Key")).toBe("IdempotencyKey");
    expect(pascalCase("next_page_token")).toBe("NextPageToken");
  });
});

describe("ADS-0015 Redocly CLI enforcement", () => {
  let harness: LintHarness;

  beforeAll(async () => {
    harness = await createLintHarness("ads-0015");
  });

  afterAll(async () => {
    await harness.cleanup();
  });

  const lint = (document: Record<string, unknown>, configPath?: string) =>
    harness.lintDoc(document, {
      rulesFilter: RULE_NAMES,
      ...(configPath === undefined ? {} : { configPath }),
    });

  it("passes the shared valid-openapi.yaml reference fixture", () => {
    expect(harness.lintFile(VALID_FIXTURE, RULE_NAMES)).toEqual([]);
  });

  it("reports inline types in bodies, parameters, and headers with location-based names", async () => {
    const findings = await lint(
      doc(
        {
          "/v1/projects/{projectId}/webhooks": {
            parameters: [
              { name: "projectId", in: "path", required: true, schema: { type: "string" } },
            ],
            post: {
              operationId: "createWebhook",
              parameters: [
                { name: "mode", in: "query", schema: { type: "string", enum: ["sync", "async"] } },
              ],
              requestBody: json({ type: "object", properties: { url: { type: "string" } } }),
              responses: {
                "201": {
                  description: "Created.",
                  headers: {
                    "Replay-State": { schema: { type: "string", enum: ["fresh", "replayed"] } },
                  },
                  ...json({ type: "object", properties: { id: { type: "string" } } }),
                },
                "400": {
                  description: "Bad request.",
                  content: {
                    "application/problem+json": { schema: { oneOf: [ref("A"), ref("B")] } },
                  },
                },
              },
            },
          },
        },
        { A: { type: "object" }, B: { type: "object" } },
      ),
    );
    const post = "#/paths/~1v1~1projects~1{projectId}~1webhooks/post";
    expect(findings).toEqual([
      unnamed(`${post}/parameters/0/schema`, "enum", "parameter", "CreateWebhookMode"),
      unnamed(
        `${post}/requestBody/content/application~1json/schema`,
        "object",
        "request body",
        "CreateWebhookRequest",
      ),
      unnamed(
        `${post}/responses/201/content/application~1json/schema`,
        "object",
        "response body",
        "CreateWebhookResponse",
      ),
      unnamed(
        `${post}/responses/201/headers/Replay-State/schema`,
        "enum",
        "header",
        "CreateWebhookReplayState",
      ),
      unnamed(
        `${post}/responses/400/content/application~1problem+json/schema`,
        "union",
        "response body",
      ),
    ]);
  });

  it("reports nested inline types in components with names derived from the parent", async () => {
    const findings = await lint(
      doc(
        {
          "/v1/webhooks/{webhookId}": {
            get: { operationId: "getWebhook", responses: ok(ref("Webhook")) },
          },
        },
        {
          Webhook: {
            type: "object",
            properties: {
              region: { type: "string", enum: ["us", "eu"] },
              filters: {
                type: "array",
                items: { type: "object", properties: { event: { type: "string" } } },
              },
              labels: {
                type: "object",
                additionalProperties: { type: "object", properties: { v: { type: "string" } } },
              },
              target: {
                oneOf: [
                  {
                    type: "object",
                    properties: { type: { const: "https" }, url: { type: "string" } },
                  },
                  {
                    type: "object",
                    properties: { type: { const: "queue" }, queue: { type: "string" } },
                  },
                ],
              },
              address2: { type: "object", properties: { line: { type: "string" } } },
              pair: { type: "array", prefixItems: [{ type: "string", enum: ["a"] }] },
              owner: {
                anyOf: [
                  { type: "object", properties: { id: { type: "string" } } },
                  { type: "null" },
                ],
              },
            },
          },
        },
      ),
    );
    const webhook = "#/components/schemas/Webhook/properties";
    expect(findings).toEqual([
      unnamed(`${webhook}/address2`, "object", "property"),
      unnamed(`${webhook}/filters/items`, "object", "array item", "WebhookFiltersItem"),
      unnamed(
        `${webhook}/labels/additionalProperties`,
        "object",
        "map value",
        "WebhookLabelsValue",
      ),
      unnamed(`${webhook}/owner/anyOf/0`, "object", "property", "WebhookOwner"),
      unnamed(`${webhook}/pair/prefixItems/0`, "enum", "array item"),
      unnamed(`${webhook}/region`, "enum", "property", "WebhookRegion"),
      unnamed(`${webhook}/target`, "union", "property", "WebhookTarget"),
      unnamed(`${webhook}/target/oneOf/0`, "object", "union member", "WebhookTargetHttps"),
      unnamed(`${webhook}/target/oneOf/1`, "object", "union member", "WebhookTargetQueue"),
    ]);
  });

  it("accepts schemas that need no name", async () => {
    const findings = await lint(
      doc(
        {
          "/v1/webhooks": {
            get: {
              operationId: "listWebhookIds",
              parameters: [
                { name: "pageToken", in: "query", schema: { type: "string", minLength: 1 } },
                { name: "ids", in: "query", schema: { type: "array", items: { type: "string" } } },
              ],
              responses: ok({ type: "array", items: { type: "string" } }),
            },
          },
          "/v1/webhooks/{webhookId}": {
            get: { operationId: "getWebhook", responses: ok(ref("Webhook")) },
          },
        },
        {
          Webhook: {
            allOf: [
              ref("Resource"),
              { type: "object", properties: { kind: { const: "webhook" } } },
            ],
          },
          Resource: {
            type: "object",
            properties: {
              id: { type: "string" },
              createdAt: { type: "string", format: "date-time" },
              metadata: { type: "object", additionalProperties: { type: "string" } },
              parent: { anyOf: [ref("Parent"), { type: "null" }] },
              state: { allOf: [ref("State")], description: "The state." },
            },
          },
          Parent: { type: "object", properties: { id: { type: "string" } } },
          State: { type: "string", enum: ["on", "off"] },
        },
      ),
    );
    expect(findings).toEqual([]);
  });

  it("names roots shared through components after their component", async () => {
    const findings = await lint(
      doc(
        {
          "/v1/a": {
            post: {
              operationId: "createA",
              requestBody: { $ref: "#/components/requestBodies/Labels" },
              responses: { "204": { description: "Done." } },
            },
          },
          "/v1/b": {
            post: {
              operationId: "createB",
              requestBody: { $ref: "#/components/requestBodies/Labels" },
              parameters: [{ $ref: "#/components/parameters/Sort" }],
              responses: { "204": { description: "Done." } },
            },
          },
        },
        {},
        {
          components: {
            requestBodies: {
              Labels: json({ type: "object", properties: { a: { type: "string" } } }),
            },
            parameters: {
              Sort: {
                name: "sort",
                in: "query",
                schema: { type: "string", enum: ["asc", "desc"] },
              },
            },
          },
        },
      ),
    );
    expect(findings).toEqual([
      unnamed("#/components/parameters/Sort/schema", "enum", "parameter", "Sort"),
      unnamed(
        "#/components/requestBodies/Labels/content/application~1json/schema",
        "object",
        "request body",
        "Labels",
      ),
    ]);
  });

  it("checks component names only for reached components, once, at the key", async () => {
    const findings = await lint(
      doc(
        {
          "/v1/webhooks": {
            get: { operationId: "listWebhooks", responses: ok(ref("WebhookSchema")) },
          },
        },
        {
          WebhookSchema: { type: "object", properties: { target: ref("Shared_3fa85f6c") } },
          Shared_3fa85f6c: { type: "object", properties: { url: { type: "string" } } },
          unused_name: { type: "object", properties: { a: { type: "string", enum: ["x"] } } },
        },
      ),
    );
    expect(findings).toEqual([
      {
        rule: NAME,
        pointer: "#/components/schemas/Shared_3fa85f6c",
        message:
          'Component schema name "Shared_3fa85f6c" is not PascalCase (ASCII letters and digits, starting with an uppercase letter); contains the hash-like hexadecimal run "3fa85f6c" (ADS-0015).',
      },
      {
        rule: NAME,
        pointer: "#/components/schemas/WebhookSchema",
        message: 'Component schema name "WebhookSchema" ends in "Schema" (ADS-0015).',
      },
    ]);
  });

  it("follows references, mappings, and union fallbacks, and reports the missing ones", async () => {
    const fallback = (value: string) => ({
      "x-photon-extension": { discriminator: "type", fallback: value },
    });
    const findings = await lint(
      doc(
        {
          "/v1/messages/{messageId}": {
            get: { operationId: "getMessage", responses: ok(ref("Crm_Message")) },
          },
          "/v1/spaces/{spaceId}": { get: { operationId: "getSpace", responses: ok(ref("Space")) } },
          "/v1/users/{userId}": { get: { operationId: "getUser", responses: ok(ref("User")) } },
          "/v1/targets/{targetId}": {
            get: { operationId: "getTarget", responses: ok(ref("Target")) },
          },
        },
        {
          Crm_Message: { anyOf: [ref("Crm_SmsMessage")], ...fallback("#/$defs/UnknownMessage") },
          Crm_SmsMessage: { type: "object", properties: { body: { type: "string" } } },
          Crm_UnknownMessage: {
            type: "object",
            properties: { state: { type: "string", enum: ["dry", "wet"] } },
          },
          Billing_UnknownMessage: {
            type: "object",
            properties: { a: { type: "string", enum: ["x"] } },
          },
          Space: { anyOf: [ref("SmsSpace")], ...fallback("#/$defs/UnknownSpace") },
          SmsSpace: { type: "object", properties: { id: { type: "string" } } },
          User: { anyOf: [ref("SmsUser")], ...fallback("#/components/schemas/UnknownUser") },
          SmsUser: { type: "object", properties: { id: { type: "string" } } },
          UnknownUser: { type: "object", properties: { kind: { type: "string", enum: ["x"] } } },
          Target: {
            oneOf: [ref("HttpsTarget")],
            discriminator: {
              propertyName: "type",
              mapping: {
                https: "#/components/schemas/HttpsTarget",
                queue: "#/components/schemas/QueueTarget",
              },
              defaultMapping: "#/components/schemas/UnknownTarget",
            },
            ...fallback("UnknownTarget"),
          },
          HttpsTarget: { type: "object", properties: { type: { const: "https" } } },
          UnknownTarget: { type: "object", properties: { type: { type: "string" } } },
        },
      ),
    );
    expect(findings).toEqual([
      {
        rule: NAME,
        pointer: "#/components/schemas/Crm_Message",
        message:
          'Component schema name "Crm_Message" is not PascalCase (ASCII letters and digits, starting with an uppercase letter) (ADS-0015).',
      },
      {
        rule: NAME,
        pointer: "#/components/schemas/Crm_SmsMessage",
        message:
          'Component schema name "Crm_SmsMessage" is not PascalCase (ASCII letters and digits, starting with an uppercase letter) (ADS-0015).',
      },
      {
        rule: NAME,
        pointer: "#/components/schemas/Crm_UnknownMessage",
        message:
          'Component schema name "Crm_UnknownMessage" is not PascalCase (ASCII letters and digits, starting with an uppercase letter) (ADS-0015).',
      },
      unnamed("#/components/schemas/Crm_UnknownMessage/properties/state", "enum", "property"),
      unnamed(
        "#/components/schemas/UnknownUser/properties/kind",
        "enum",
        "property",
        "UnknownUserKind",
      ),
      unresolved("QueueTarget"),
      {
        rule: UNRESOLVED,
        pointer: "#/components/schemas/Target/x-photon-extension/fallback",
        message:
          'The union\'s schema for unknown values, "UnknownTarget", is not a reference to a component schema (ADS-0015).',
      },
      unresolved("UnknownSpace"),
    ]);
  });

  it("follows mapping schema names and $ref siblings, and skips example payloads and unused $defs", async () => {
    const findings = await lint(
      doc(
        { "/v1/pets/{petId}": { get: { operationId: "getPet", responses: ok(ref("Pet")) } } },
        {
          Pet: {
            oneOf: [ref("Cat")],
            discriminator: {
              propertyName: "kind",
              mapping: { cat: "Cat", dog: "DogSchema", bird: "Bird", fish: "./fish.yaml" },
            },
            properties: { example: ref("Sample_Thing") },
            example: { $ref: "#/components/schemas/Bad_Name" },
            default: { kind: { $ref: "#/components/schemas/Bad_Name" } },
            $defs: { Unused: { type: "object", properties: { a: ref("Bad_Name") } } },
          },
          Cat: {
            $ref: "#/components/schemas/Animal",
            properties: { collar: { type: "object", properties: { size: { type: "string" } } } },
          },
          Animal: { type: "object", properties: { name: { type: "string" } } },
          DogSchema: { type: "object", properties: { name: { type: "string" } } },
          Sample_Thing: { type: "object", properties: { name: { type: "string" } } },
          Bad_Name: { type: "object", properties: { name: { type: "string" } } },
        },
      ),
    );
    expect(findings).toEqual([
      {
        rule: NAME,
        pointer: "#/components/schemas/DogSchema",
        message: 'Component schema name "DogSchema" ends in "Schema" (ADS-0015).',
      },
      {
        rule: NAME,
        pointer: "#/components/schemas/Sample_Thing",
        message:
          'Component schema name "Sample_Thing" is not PascalCase (ASCII letters and digits, starting with an uppercase letter) (ADS-0015).',
      },
      unnamed("#/components/schemas/Cat/properties/collar", "object", "property", "CatCollar"),
      unresolved("Bird"),
    ]);
  });

  it("reports a fallback that two components match equally as ambiguous", async () => {
    const user = (fallback: string) => ({
      anyOf: [ref("SmsUser")],
      "x-photon-extension": { fallback },
    });
    const ambiguous = (path: string, fallback: string, names: string) => ({
      rule: UNRESOLVED,
      pointer: `#/paths/${path}/get/responses/200/content/application~1json/schema/x-photon-extension/fallback`,
      message: `The union's schema for unknown values, "${fallback}", matches several component schemas equally (${names}); use a "#/components/schemas/<Name>" reference (ADS-0015).`,
    });
    const findings = await lint(
      doc(
        {
          "/v1/users/{userId}": {
            get: { operationId: "getUser", responses: ok(user("#/$defs/UnknownUser")) },
          },
          "/v1/accounts/{accountId}": {
            get: { operationId: "getAccount", responses: ok(user("#/$defs/UnknownAccount")) },
          },
        },
        {
          SmsUser: { type: "object", properties: { id: { type: "string" } } },
          Marketing_UnknownUser: { type: "object" },
          Sales_UnknownUser: { type: "object" },
          UnknownAccount: { type: "object" },
          Sales_UnknownAccount: { type: "object" },
        },
      ),
    );
    expect(findings).toEqual([
      ambiguous(
        "~1v1~1accounts~1{accountId}",
        "#/$defs/UnknownAccount",
        '"Sales_UnknownAccount", "UnknownAccount"',
      ),
      ambiguous(
        "~1v1~1users~1{userId}",
        "#/$defs/UnknownUser",
        '"Marketing_UnknownUser", "Sales_UnknownUser"',
      ),
    ]);
  });

  it("reads x-photon-union, follows $refs into schemas, and walks only schema keywords", async () => {
    const inline = { type: "object", properties: { label: { type: "string" } } };
    const findings = await lint(
      doc(
        {
          "/v1/targets/{targetId}": {
            get: { operationId: "getTarget", responses: ok(ref("Target")) },
          },
          "/v1/pets/{petId}/owner": {
            get: {
              operationId: "getPetOwner",
              responses: ok({ $ref: "#/components/schemas/Pet/$defs/Owner" }),
            },
          },
          "/v1/pets/{petId}/tags": {
            get: {
              operationId: "listPetTags",
              responses: ok({ $ref: "#/components/schemas/Pet/properties/tags" }),
            },
          },
          "/v1/pets/{petId}/name": {
            get: {
              operationId: "getPetName",
              responses: ok({ $ref: "#/components/schemas/Pet/properties/name" }),
            },
          },
          "/v1/files/{fileId}": {
            get: {
              operationId: "getFile",
              responses: ok({
                type: "string",
                contentMediaType: "application/json",
                contentSchema: inline,
              }),
            },
          },
        },
        {
          Target: {
            oneOf: [ref("HttpsTarget")],
            discriminator: { propertyName: "type" },
            "x-photon-union": { discriminator: "type", unknown: ref("UnknownTarget").$ref },
            "x-photon-illustration": ref("Removed"),
          },
          HttpsTarget: { type: "object", properties: { type: { const: "https" } } },
          Pet: {
            type: "object",
            properties: {
              name: { type: "string" },
              tags: { type: "array", items: inline },
            },
            $defs: { Owner: { type: "object", properties: { home: ref("Home_Address") } } },
          },
          Home_Address: { type: "object", properties: { city: { type: "string" } } },
        },
      ),
    );
    expect(findings).toEqual([
      {
        rule: NAME,
        pointer: "#/components/schemas/Home_Address",
        message:
          'Component schema name "Home_Address" is not PascalCase (ASCII letters and digits, starting with an uppercase letter) (ADS-0015).',
      },
      unnamed("#/components/schemas/Pet/$defs/Owner", "object", "referenced subschema"),
      unnamed("#/components/schemas/Pet/properties/tags/items", "object", "array item"),
      unnamed(
        "#/paths/~1v1~1files~1{fileId}/get/responses/200/content/application~1json/schema/contentSchema",
        "object",
        "subschema",
      ),
      unresolved("UnknownTarget"),
    ]);
  });

  it("counts the non-null members of each union keyword on its own", async () => {
    const tagged = (kind: string) => ({ type: "object", properties: { kind: { const: kind } } });
    const findings = await lint(
      doc(
        {
          "/v1/codes/{codeId}": {
            get: {
              operationId: "getCode",
              responses: ok({ oneOf: [{ type: "string" }], anyOf: [{ minLength: 1 }] }),
            },
          },
          "/v1/kinds/{kindId}": { get: { operationId: "getKind", responses: ok(ref("Kind")) } },
          "/v1/owners/{ownerId}": {
            get: {
              operationId: "getOwner",
              responses: ok({ anyOf: [ref("Owner"), { type: ["null"] }] }),
            },
            put: {
              operationId: "replaceOwner",
              requestBody: json({ oneOf: [ref("Owner"), { const: null }] }),
              responses: ok({ anyOf: [ref("Owner"), { type: ["string", "null"] }] }),
            },
          },
        },
        {
          Kind: { enum: [{ kind: "a" }, { kind: "b" }], oneOf: [tagged("a"), tagged("b")] },
          Owner: { type: "object", properties: { id: { type: "string" } } },
        },
      ),
    );
    expect(findings).toEqual([
      unnamed("#/components/schemas/Kind/oneOf/0", "object", "union member", "KindA"),
      unnamed("#/components/schemas/Kind/oneOf/1", "object", "union member", "KindB"),
      unnamed(
        "#/paths/~1v1~1owners~1{ownerId}/put/responses/200/content/application~1json/schema",
        "union",
        "response body",
        "ReplaceOwnerResponse",
      ),
    ]);
  });

  it("covers OpenAPI 3.2 operations, stream items, and multipart part headers", async () => {
    const inline = { type: "object", properties: { id: { type: "string" } } };
    const mode = { type: "string", enum: ["fast", "safe"] };
    const partHeader = (pointer: string) =>
      unnamed(`#/paths/~1v1~1uploads/post/${pointer}/schema`, "enum", "header");
    const findings = await lint(
      doc(
        {
          "/v1/things": {
            query: {
              operationId: "searchThings",
              requestBody: json(inline),
              responses: {
                "200": {
                  description: "OK",
                  content: { "application/jsonl": { itemSchema: inline } },
                },
              },
            },
            additionalOperations: {
              COPY: { operationId: "copyThing", responses: ok(inline) },
            },
          },
          "/v1/uploads": {
            post: {
              operationId: "createUpload",
              requestBody: {
                content: {
                  "multipart/form-data": {
                    schema: ref("UploadForm"),
                    encoding: {
                      file: {
                        headers: {
                          "Content-Type": { schema: mode },
                          "X-Upload-Mode": { schema: mode },
                        },
                      },
                    },
                  },
                  "application/x-www-form-urlencoded": {
                    schema: ref("UploadForm"),
                    encoding: { file: { headers: { "X-Upload-Mode": { schema: mode } } } },
                  },
                },
              },
              responses: {
                "200": {
                  description: "OK",
                  headers: { "Content-Type": { schema: mode } },
                  content: {
                    "multipart/mixed": {
                      itemSchema: { type: "string" },
                      prefixEncoding: [
                        {
                          contentType: "application/json, multipart/mixed",
                          headers: { "X-Part-Mode": { schema: mode } },
                          itemEncoding: { headers: { "X-Nested-Mode": { schema: mode } } },
                        },
                      ],
                      itemEncoding: { headers: { "X-Item-Mode": { schema: mode } } },
                    },
                  },
                },
              },
            },
          },
        },
        { UploadForm: { type: "object", properties: { file: { type: "string" } } } },
        { openapi: "3.2.0" },
      ),
    );
    expect(findings).toEqual([
      unnamed(
        "#/paths/~1v1~1things/additionalOperations/COPY/responses/200/content/application~1json/schema",
        "object",
        "response body",
        "CopyThingResponse",
      ),
      unnamed(
        "#/paths/~1v1~1things/query/requestBody/content/application~1json/schema",
        "object",
        "request body",
        "SearchThingsRequest",
      ),
      unnamed(
        "#/paths/~1v1~1things/query/responses/200/content/application~1jsonl/itemSchema",
        "object",
        "response body",
        "SearchThingsResponseItem",
      ),
      partHeader("requestBody/content/multipart~1form-data/encoding/file/headers/X-Upload-Mode"),
      partHeader("responses/200/content/multipart~1mixed/itemEncoding/headers/X-Item-Mode"),
      partHeader("responses/200/content/multipart~1mixed/prefixEncoding/0/headers/X-Part-Mode"),
      partHeader(
        "responses/200/content/multipart~1mixed/prefixEncoding/0/itemEncoding/headers/X-Nested-Mode",
      ),
    ]);
  });

  it("checks a path parameter only for the operations that do not replace it", async () => {
    const mode = { name: "mode", in: "query", schema: { type: "string", enum: ["a", "b"] } };
    const noContent = { "204": { description: "No Content" } };
    const findings = await lint(
      doc({
        "/v1/things": {
          parameters: [mode],
          get: {
            operationId: "listThings",
            parameters: [{ name: "mode", in: "query", schema: { type: "string" } }],
            responses: noContent,
          },
        },
        "/v1/items": {
          parameters: [mode],
          get: {
            operationId: "listItems",
            parameters: [{ name: "mode", in: "header", schema: { type: "string" } }],
            responses: noContent,
          },
        },
      }),
    );
    expect(findings).toEqual([
      unnamed("#/paths/~1v1~1items/parameters/0/schema", "enum", "parameter", "ListItemsMode"),
    ]);
  });

  it("covers webhooks and referenced path items, and skips callbacks and undocumented stubs", async () => {
    const inlineBody = json({ type: "object", properties: { id: { type: "string" } } });
    const findings = await lint(
      doc(
        {
          "/v1/internal/vendor/events": {
            post: {
              operationId: "receiveVendorEvent",
              requestBody: inlineBody,
              responses: { "204": { description: "OK" } },
            },
          },
          "/v1/projects/{projectId}/docs": {
            get: {
              "x-photon-documented": false,
              responses: ok({ type: "object", properties: { a: {} } }),
            },
          },
          "/v1/projects": { $ref: "#/components/pathItems/Projects" },
        },
        {},
        {
          webhooks: {
            projectCreated: {
              post: {
                operationId: "projectCreated",
                requestBody: inlineBody,
                responses: { "200": { description: "OK" } },
              },
            },
          },
          components: {
            pathItems: {
              Projects: {
                get: {
                  operationId: "listProjects",
                  responses: ok({ type: "object", properties: { a: {} } }),
                },
              },
            },
          },
        },
      ),
    );
    expect(findings).toEqual([
      unnamed(
        "#/components/pathItems/Projects/get/responses/200/content/application~1json/schema",
        "object",
        "response body",
        "ListProjectsResponse",
      ),
      unnamed(
        "#/webhooks/projectCreated/post/requestBody/content/application~1json/schema",
        "object",
        "request body",
        "ProjectCreatedRequest",
      ),
    ]);
  });

  it("supports path, method, and schema ignore entries", async () => {
    const configPath = await harness.writeConfig({
      [`photon-ads/${UNNAMED}`]: {
        severity: "error",
        ignore: [
          { path: "/v1/legacy", method: "get", reason: "Legacy endpoint." },
          { schema: "LegacyWebhook", reason: "Legacy component." },
        ],
      },
      [`photon-ads/${NAME}`]: {
        severity: "error",
        ignore: [
          { schema: "WebhookEventSchema", reason: "The JSON Schema document of an event type." },
        ],
      },
    });
    const inline = { type: "object", properties: { id: { type: "string" } } };
    const findings = await lint(
      doc(
        {
          "/v1/legacy": {
            get: { operationId: "getLegacy", responses: ok(inline) },
            post: { operationId: "createLegacy", responses: ok(ref("LegacyWebhook")) },
          },
          "/v1/events/{eventType}/schema": {
            get: { operationId: "getWebhookEventSchema", responses: ok(ref("WebhookEventSchema")) },
          },
        },
        {
          LegacyWebhook: { type: "object", properties: { mode: { type: "string", enum: ["a"] } } },
          WebhookEventSchema: { type: "object", properties: { schema: { type: "object" } } },
        },
      ),
      configPath,
    );
    expect(findings).toEqual([]);
  });

  it("applies operation ignores by the path or webhook that declares the operation", async () => {
    const configPath = await harness.writeConfig({
      [`photon-ads/${UNNAMED}`]: {
        severity: "error",
        ignore: [
          { path: "/v1/legacy", reason: "Legacy endpoint." },
          { path: "projectCreated", method: "post", reason: "Legacy event." },
        ],
      },
    });
    const inline = { type: "object", properties: { id: { type: "string" } } };
    const findings = await lint(
      doc(
        {
          "/v1/legacy": { get: { operationId: "getLegacy", responses: ok(inline) } },
          "/v1/current": { $ref: "#/paths/~1v1~1legacy" },
        },
        {},
        {
          webhooks: {
            projectCreated: {
              post: {
                operationId: "projectCreated",
                requestBody: json(inline),
                responses: { "200": { description: "OK" } },
              },
            },
          },
        },
      ),
      configPath,
    );
    expect(findings).toEqual([
      unnamed(
        "#/paths/~1v1~1legacy/get/responses/200/content/application~1json/schema",
        "object",
        "response body",
        "GetLegacyResponse",
      ),
    ]);
  });
});
