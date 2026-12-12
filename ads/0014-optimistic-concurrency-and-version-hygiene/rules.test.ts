import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";
import {
  createLintHarness,
  isolateFromAds0013,
  type LintHarness,
  VALID_FIXTURE,
} from "../0013-api-versioning/test-helpers.js";
import {
  ADS_0014_METADATA,
  ads0014Rules,
  isEtagFieldName,
  isExpectedVersionName,
  isForbiddenInternalVersionName,
} from "./rules.js";

const ADS_0014_RULE_NAMES = ADS_0014_METADATA.rules.map((rule) => rule.name);

function minimalDoc(overrides: {
  readonly paths?: Record<string, unknown>;
  readonly components?: Record<string, unknown>;
  readonly extraRoot?: Record<string, unknown>;
}): Record<string, unknown> {
  return {
    openapi: "3.1.0",
    info: {
      title: "ADS-0014 Test API",
      version: "2026-07-01",
    },
    ...(overrides.extraRoot ?? {}),
    paths: overrides.paths ?? {},
    ...(overrides.components ? { components: overrides.components } : {}),
  };
}

function problemSchema(code: string): Record<string, unknown> {
  return {
    type: "object",
    required: ["type", "title", "status", "code"],
    properties: {
      type: { type: "string", format: "uri" },
      title: { type: "string" },
      status: { type: "integer" },
      code: { type: "string", const: code },
    },
  };
}

function problemResponse(description: string, code: string): Record<string, unknown> {
  return {
    description,
    content: {
      "application/problem+json": {
        schema: problemSchema(code),
      },
    },
  };
}

function jsonResponse(
  description: string,
  schema: Record<string, unknown>,
  headers?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    description,
    ...(headers ? { headers } : {}),
    content: {
      "application/json": { schema },
    },
  };
}

describe("ADS-0014 metadata and name classifiers", () => {
  it("exports metadata aligned with ads0014Rules at error severity", () => {
    expect(ADS_0014_METADATA.ads).toBe("0014");
    expect(ADS_0014_METADATA.slug).toBe("ads-0014");
    expect(ADS_0014_METADATA.folder).toBe("0014-optimistic-concurrency-and-version-hygiene");
    expect(ADS_0014_METADATA.rules).toHaveLength(4);
    expect(ADS_0014_METADATA.rules.every((rule) => rule.severity === "error")).toBe(true);
    expect(Object.keys(ads0014Rules).sort()).toEqual(
      ADS_0014_METADATA.rules.map((rule) => rule.name).sort(),
    );
  });

  it("classifies forbidden internal version names across camelCase, snake_case, and case variants", () => {
    const forbidden = [
      "version",
      "Version",
      "VERSION",
      "packageVersion",
      "package_version",
      "contractsVersion",
      "contracts_version",
      "schemaVersion",
      "schema_version",
      "Schema-Version",
      "dbVersion",
      "db_version",
      "rowVersion",
      "row_version",
      "migrationVersion",
      "migration_version",
      "entitlementsVersion",
      "entitlements_version",
      "resourceVersion",
      "resource_version",
      "profileVersion",
      "profile_version",
      "organizationVersion",
      "organization_version",
      "entityVersion",
      "entity_version",
      "recordVersion",
      "record_version",
      "stateVersion",
      "state_version",
      "configVersion",
      "config_version",
      "lockVersion",
      "lock_version",
    ];
    for (const name of forbidden) {
      expect(isForbiddenInternalVersionName(name), name).toBe(true);
    }

    const allowed = [
      "apiVersion",
      "apiVersions",
      "supportedVersions",
      "Photon-Version",
      "X-Photon-Version",
      "expectedVersion",
      "expectedIdentityVersion",
      "conversion",
      "httpVersion",
      "etag",
      "id",
    ];
    for (const name of allowed) {
      expect(isForbiddenInternalVersionName(name), name).toBe(false);
    }
  });

  it("classifies expectedVersion and expected*Version names", () => {
    const forbidden = [
      "expectedVersion",
      "ExpectedVersion",
      "expectedIdentityVersion",
      "expectedProfileVersion",
      "expectedResourceVersion",
      "expected_version",
      "expected_identity_version",
      "EXPECTED_VERSION",
      "expected-version",
      "Expected-Identity-Version",
    ];
    for (const name of forbidden) {
      expect(isExpectedVersionName(name), name).toBe(true);
    }

    const allowed = [
      "version",
      "apiVersion",
      "unexpectedVersion",
      "expectedVersionCount",
      "If-Match",
      "etag",
    ];
    for (const name of allowed) {
      expect(isExpectedVersionName(name), name).toBe(false);
    }
  });

  it("classifies entity-tag property names", () => {
    for (const name of ["etag", "eTag", "ETag", "Etag", "ETAG", "e_tag", "e-tag", "E_TAG"]) {
      expect(isEtagFieldName(name), name).toBe(true);
    }
    for (const name of ["etagValue", "resourceEtag", "tag", "tags", "version"]) {
      expect(isEtagFieldName(name), name).toBe(false);
    }
  });
});

describe("ADS-0014 Redocly lint rules", () => {
  let harness: LintHarness;
  let isolatedConfigPath: string;

  beforeAll(async () => {
    harness = await createLintHarness("photon-ads-0014");
    isolatedConfigPath = await harness.writeConfig(isolateFromAds0013());
  });

  afterAll(async () => {
    await harness.cleanup();
  });

  it("passes the repository valid-openapi.yaml fixture with zero ADS-0014 findings", () => {
    const findings = harness.lintFile(VALID_FIXTURE, ADS_0014_RULE_NAMES);
    expect(findings).toEqual([]);
  });

  describe("photon-ads/ads-0014-no-internal-version-fields", () => {
    const RULE_ID = "photon-ads/ads-0014-no-internal-version-fields";
    const RULE = "ads-0014-no-internal-version-fields";

    it("allows ADS-0013 version fields, info.version, x-* extensions, and examples/enums/defaults", async () => {
      const doc = minimalDoc({
        extraRoot: {
          "x-photon-versions": [{ version: "2026-07-01", lifecycle: "preview" }],
        },
        paths: {
          "/v1/events": {
            get: {
              operationId: "listEvents",
              parameters: [
                {
                  name: "Photon-Version",
                  in: "header",
                  required: true,
                  description: "API version header.",
                  schema: { type: "string", const: "2026-07-01" },
                },
                {
                  name: "apiVersion",
                  in: "query",
                  description: "Filter by API version.",
                  schema: { type: "string" },
                },
              ],
              responses: {
                "200": {
                  description: "Event catalog.",
                  headers: {
                    "Photon-Version": {
                      description: "Selected API version.",
                      schema: { type: "string", const: "2026-07-01" },
                    },
                  },
                  content: {
                    "application/json": {
                      example: { version: "1.0.0", packageVersion: "2.3.4" },
                      examples: {
                        sample: { value: { version: "1.0.0", schemaVersion: 4 } },
                      },
                      schema: {
                        type: "object",
                        "x-photon-meta-hint": { version: "internal" },
                        properties: {
                          apiVersion: { type: "string", default: "2026-07-01" },
                          apiVersions: { type: "array", items: { type: "string" } },
                          supportedVersions: { type: "array", items: { type: "string" } },
                          conversion: { type: "string", enum: ["version", "packageVersion"] },
                          httpVersion: { type: "string", const: "1.1" },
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

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(findings).toEqual([]);
    });

    it("rejects forbidden internal version properties across components, nested schemas, combinators, and parameters", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/items/{version}": {
            parameters: [
              {
                name: "version",
                in: "path",
                required: true,
                description: "Bad path version.",
                schema: { type: "string" },
              },
              {
                name: "schema_version",
                in: "query",
                description: "Bad query schema version.",
                schema: { type: "integer" },
              },
              {
                name: "db_version",
                in: "cookie",
                description: "Bad cookie version.",
                schema: { type: "string" },
              },
              {
                name: "Package-Version",
                in: "header",
                description: "Bad header package version.",
                schema: { type: "string" },
              },
            ],
            post: {
              operationId: "updateItem",
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: {
                        nested: {
                          type: "object",
                          properties: {
                            profile_version: { type: "integer" },
                          },
                        },
                      },
                    },
                  },
                },
              },
              responses: {
                "200": {
                  description: "Updated item.",
                  headers: {
                    "Schema-Version": {
                      description: "Leaked schema version header.",
                      schema: { type: "string" },
                    },
                  },
                  content: {
                    "application/json": {
                      schema: { $ref: "#/components/schemas/LeakyResource" },
                    },
                  },
                },
              },
            },
          },
        },
        components: {
          schemas: {
            LeakyBase: {
              type: "object",
              properties: {
                version: { type: "integer" },
                contractsVersion: { type: "string" },
              },
            },
            LeakyExtra: {
              type: "object",
              properties: {
                entitlementsVersion: { type: "integer" },
                resourceVersion: { type: "string" },
              },
            },
            LeakyResource: {
              allOf: [
                { $ref: "#/components/schemas/LeakyBase" },
                {
                  oneOf: [
                    { $ref: "#/components/schemas/LeakyExtra" },
                    {
                      type: "object",
                      properties: {
                        organizationVersion: { type: "integer" },
                      },
                    },
                  ],
                },
                {
                  anyOf: [
                    {
                      type: "object",
                      properties: {
                        lock_version: { type: "integer" },
                      },
                    },
                  ],
                },
              ],
            },
            UnreferencedLeaky: {
              type: "object",
              properties: {
                rowVersion: { type: "integer" },
                migrationVersion: { type: "string" },
                entityVersion: { type: "integer" },
                recordVersion: { type: "integer" },
                stateVersion: { type: "integer" },
                configVersion: { type: "string" },
              },
            },
          },
        },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      const messages = findings.map((f) => f.message);
      for (const expectedName of [
        '"version"',
        '"schema_version"',
        '"db_version"',
        '"Package-Version"',
        '"Schema-Version"',
        '"profile_version"',
        '"contractsVersion"',
        '"entitlementsVersion"',
        '"resourceVersion"',
        '"organizationVersion"',
        '"lock_version"',
        '"rowVersion"',
        '"migrationVersion"',
        '"entityVersion"',
        '"recordVersion"',
        '"stateVersion"',
        '"configVersion"',
      ]) {
        expect(
          messages.some((msg) => msg.includes(expectedName)),
          `Expected finding mentioning ${expectedName}, got: ${messages.join("\n")}`,
        ).toBe(true);
      }
    });

    it("skips ADS-0012 synthetic stubs and schemas referenced exclusively by them", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/internal/provider/callback": {
            post: {
              "x-photon-documented": false,
              parameters: [
                {
                  name: "version",
                  in: "query",
                  schema: { type: "string" },
                },
              ],
              requestBody: {
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/SyntheticCallbackPayload" },
                  },
                },
              },
              responses: {
                "200": { description: "Ack." },
              },
            },
          },
        },
        components: {
          schemas: {
            SyntheticCallbackPayload: {
              type: "object",
              properties: {
                version: { type: "string" },
                packageVersion: { type: "string" },
              },
            },
          },
        },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(findings).toEqual([]);
    });

    it("supports ignore by schema, path, and path+method (e.g., OTLP scope.version)", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/otlp/traces": {
            post: {
              operationId: "ingestOtlpTraces",
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: {
                        scope: { $ref: "#/components/schemas/OtlpScope" },
                      },
                    },
                  },
                },
              },
              responses: {
                "200": jsonResponse("Accepted.", {
                  type: "object",
                  properties: { accepted: { type: "boolean" } },
                }),
              },
            },
          },
          "/v1/legacy/info": {
            get: {
              operationId: "getLegacyInfo",
              responses: {
                "200": jsonResponse("Legacy info.", {
                  type: "object",
                  properties: { packageVersion: { type: "string" } },
                }),
              },
            },
          },
        },
        components: {
          schemas: {
            OtlpScope: {
              type: "object",
              properties: {
                name: { type: "string" },
                version: { type: "string" },
              },
            },
          },
        },
      });

      const configPath = await harness.writeConfig(
        isolateFromAds0013({
          [RULE_ID]: {
            severity: "error",
            ignore: [
              { schema: "OtlpScope", reason: "OpenTelemetry OTLP instrumentation scope version" },
              { path: "/v1/legacy/info", method: "get", reason: "Legacy compatibility endpoint" },
            ],
          },
        }),
      );

      const findings = await harness.lintDoc(doc, { configPath, rulesFilter: [RULE] });
      expect(findings).toEqual([]);
    });

    it("handles circular $ref schemas without looping and keeps non-ignored siblings flagged", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/nodes": {
            get: {
              operationId: "listNodes",
              responses: {
                "200": jsonResponse("Node tree.", {
                  $ref: "#/components/schemas/TreeNode",
                }),
              },
            },
          },
        },
        components: {
          schemas: {
            TreeNode: {
              type: "object",
              properties: {
                id: { type: "string" },
                version: { type: "integer" },
                children: {
                  type: "array",
                  items: { $ref: "#/components/schemas/TreeNode" },
                },
              },
            },
          },
        },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(findings).toHaveLength(1);
      expect(findings[0]?.message).toContain('"version"');
    });

    it("detects forbidden version fields under unevaluatedProperties", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/maps": {
            get: {
              operationId: "getMap",
              responses: {
                "200": jsonResponse("Map payload.", {
                  type: "object",
                  unevaluatedProperties: {
                    type: "object",
                    properties: {
                      rowVersion: { type: "integer" },
                    },
                  },
                }),
              },
            },
          },
        },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(findings).toHaveLength(1);
      expect(findings[0]?.message).toContain('"rowVersion"');
    });

    it("keeps synthetic-only local schemas exempt when another file defines the same component name", async () => {
      const externalDoc = {
        components: {
          schemas: {
            Payload: {
              type: "object",
              properties: {
                id: { type: "string" },
                dbVersion: { type: "integer" },
              },
            },
          },
        },
      };
      await writeFile(
        join(harness.tempDir, "public-version-collision.yaml"),
        stringifyYaml(externalDoc),
        "utf8",
      );

      const doc = minimalDoc({
        paths: {
          "/v1/internal/synthetic-cb": {
            post: {
              "x-photon-documented": false,
              requestBody: {
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/Payload" },
                  },
                },
              },
              responses: { "200": { description: "Ok." } },
            },
          },
          "/v1/public-items": {
            get: {
              operationId: "getPublicItem",
              responses: {
                "200": jsonResponse("Public item.", {
                  $ref: "./public-version-collision.yaml#/components/schemas/Payload",
                }),
              },
            },
          },
        },
        components: {
          schemas: {
            Payload: {
              type: "object",
              properties: {
                rowVersion: { type: "integer" },
              },
            },
          },
        },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(findings).toHaveLength(1);
      expect(findings[0]?.message).toContain('"dbVersion"');
      expect(findings.some((f) => f.message.includes('"rowVersion"'))).toBe(false);
    });

    it("excludes path-level parameter schemas overridden by operation parameters", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/search": {
            parameters: [
              {
                name: "filter",
                in: "query",
                schema: {
                  type: "object",
                  properties: { rowVersion: { type: "integer" } },
                },
              },
            ],
            get: {
              operationId: "searchClean",
              parameters: [
                {
                  name: "filter",
                  in: "query",
                  schema: {
                    type: "object",
                    properties: { status: { type: "string" } },
                  },
                },
              ],
              responses: {
                "200": jsonResponse("Results.", {
                  type: "object",
                  properties: { id: { type: "string" } },
                }),
              },
            },
          },
        },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(findings).toEqual([]);
    });

    it("exempts standard OpenTelemetry OTLP InstrumentationScope.version schemas", async () => {
      const doc = minimalDoc({
        components: {
          schemas: {
            OtlpAnyValue: {
              anyOf: [
                {
                  type: "object",
                  properties: { stringValue: { type: "string" } },
                  additionalProperties: false,
                },
                {
                  type: "object",
                  properties: { boolValue: { type: "boolean" } },
                  additionalProperties: false,
                },
              ],
            },
            OtlpKeyValue: {
              type: "object",
              properties: {
                key: { type: "string" },
                value: { $ref: "#/components/schemas/OtlpAnyValue" },
              },
              required: ["key"],
              additionalProperties: false,
            },
            OtlpInstrumentationScope: {
              type: "object",
              properties: {
                name: { type: "string" },
                version: { type: "string" },
                attributes: { type: "array", items: { $ref: "#/components/schemas/OtlpKeyValue" } },
                droppedAttributesCount: { type: "integer", minimum: 0 },
              },
              required: ["attributes"],
              additionalProperties: false,
            },
            ListOtelLogsItemScope: {
              type: "object",
              properties: {
                name: { type: "string" },
                version: { type: ["string", "null"] },
                attributes: { type: "array", items: { $ref: "#/components/schemas/OtlpKeyValue" } },
              },
              required: ["name"],
              additionalProperties: false,
            },
            InstrumentationScope: {
              type: "object",
              properties: {
                name: { type: "string" },
                version: { type: "string" },
                droppedAttributesCount: { type: "integer" },
              },
              additionalProperties: false,
            },
          },
        },
        paths: {
          "/v1/traces": {
            post: {
              operationId: "ingestTraces",
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: {
                        scope: { $ref: "#/components/schemas/OtlpInstrumentationScope" },
                        logScope: { $ref: "#/components/schemas/ListOtelLogsItemScope" },
                        protoScope: { $ref: "#/components/schemas/InstrumentationScope" },
                      },
                    },
                  },
                },
              },
              responses: {
                "200": jsonResponse("Accepted.", {
                  type: "object",
                  properties: { ok: { type: "boolean" } },
                }),
              },
            },
          },
        },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(findings).toEqual([]);
    });

    it("still flags non-OTLP, inline, open, extra-field, mistyped, or nested version fields", async () => {
      const otlpKeyValue = {
        type: "object",
        properties: {
          key: { type: "string" },
          value: { type: "object", properties: { stringValue: { type: "string" } } },
        },
      };
      const scopeFields = {
        name: { type: "string" },
        version: { type: "string" },
        droppedAttributesCount: { type: "integer" },
      };
      const doc = minimalDoc({
        components: {
          schemas: {
            MinimalScope: {
              type: "object",
              properties: { name: { type: "string" }, version: { type: "string" } },
            },
            AccessScope: {
              type: "object",
              properties: {
                name: { type: "string" },
                version: { type: "string" },
                attributes: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: { key: { type: "string" }, value: { type: "string" } },
                  },
                },
              },
            },
            ServiceMetadata: {
              type: "object",
              properties: {
                name: { type: "string" },
                version: { type: "string" },
                droppedAttributesCount: { type: "integer" },
              },
            },
            HotelScope: {
              type: "object",
              properties: {
                name: { type: "string" },
                version: { type: "string" },
                attributes: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: { key: { type: "string" }, value: { type: "string" } },
                  },
                },
              },
              additionalProperties: false,
            },
            OtlpSnakeCaseScope: {
              type: "object",
              properties: {
                name: { type: "string" },
                version: { type: "string" },
                dropped_attributes_count: { type: "integer" },
              },
              additionalProperties: false,
            },
            BillingInstrumentationScope: {
              type: "object",
              properties: scopeFields,
              additionalProperties: false,
            },
            OtlpOpenByDefaultScope: { type: "object", properties: scopeFields },
            OtlpPatternScope: {
              type: "object",
              properties: scopeFields,
              patternProperties: { "^tenant": { type: "string" } },
              additionalProperties: false,
            },
            AccessGrant: {
              type: "object",
              properties: {
                scope: { type: "object", properties: scopeFields, additionalProperties: false },
              },
            },
            ExtraFieldOtlpScope: {
              type: "object",
              properties: {
                name: { type: "string" },
                version: { type: "string" },
                droppedAttributesCount: { type: "integer" },
                tenantId: { type: "string" },
              },
              additionalProperties: false,
            },
            IntVersionOtlpScope: {
              type: "object",
              properties: {
                name: { type: "string" },
                version: { type: "integer" },
                droppedAttributesCount: { type: "integer" },
              },
              additionalProperties: false,
            },
            OpenOtlpScope: {
              type: "object",
              properties: {
                name: { type: "string" },
                version: { type: "string" },
                droppedAttributesCount: { type: "integer" },
              },
              additionalProperties: true,
            },
            AllOfExtendedOtlpScope: {
              allOf: [
                {
                  type: "object",
                  properties: {
                    name: { type: "string" },
                    version: { type: "string" },
                    droppedAttributesCount: { type: "integer" },
                  },
                },
                {
                  type: "object",
                  properties: { tenantId: { type: "string" } },
                },
              ],
            },
            NestedVersionOtlpScope: {
              type: "object",
              properties: {
                name: { type: "string" },
                version: { type: "string" },
                droppedAttributesCount: { type: "integer" },
                attributes: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      key: { type: "string" },
                      value: {
                        type: "object",
                        properties: {
                          version: { type: "integer" },
                          scope: {
                            type: "object",
                            properties: scopeFields,
                            additionalProperties: false,
                          },
                        },
                      },
                    },
                  },
                },
              },
              additionalProperties: false,
            },
            ValidOtlpScope: {
              type: "object",
              properties: {
                name: { type: "string" },
                version: { type: "string" },
                attributes: { type: "array", items: otlpKeyValue },
              },
              additionalProperties: false,
            },
          },
        },
        paths: {
          "/v1/check": {
            get: {
              operationId: "checkScopes",
              responses: {
                "200": jsonResponse("Scopes.", {
                  type: "object",
                  properties: {
                    minimal: { $ref: "#/components/schemas/MinimalScope" },
                    access: { $ref: "#/components/schemas/AccessScope" },
                    metadata: { $ref: "#/components/schemas/ServiceMetadata" },
                    hotel: { $ref: "#/components/schemas/HotelScope" },
                    snakeCase: { $ref: "#/components/schemas/OtlpSnakeCaseScope" },
                    billing: { $ref: "#/components/schemas/BillingInstrumentationScope" },
                    openByDefault: { $ref: "#/components/schemas/OtlpOpenByDefaultScope" },
                    pattern: { $ref: "#/components/schemas/OtlpPatternScope" },
                    grant: { $ref: "#/components/schemas/AccessGrant" },
                    extra: { $ref: "#/components/schemas/ExtraFieldOtlpScope" },
                    intVersion: { $ref: "#/components/schemas/IntVersionOtlpScope" },
                    open: { $ref: "#/components/schemas/OpenOtlpScope" },
                    allOfExtended: { $ref: "#/components/schemas/AllOfExtendedOtlpScope" },
                    nested: { $ref: "#/components/schemas/NestedVersionOtlpScope" },
                    valid: { $ref: "#/components/schemas/ValidOtlpScope" },
                    instrumentationScope: {
                      type: "object",
                      properties: {
                        name: { type: "string" },
                        version: { type: "string" },
                        attributes: { type: "array", items: otlpKeyValue },
                      },
                      additionalProperties: false,
                    },
                    inlineScope: {
                      anyOf: [
                        { type: "null" },
                        {
                          type: "object",
                          properties: {
                            name: { type: "string" },
                            version: { type: "string" },
                            dropped_attributes_count: { type: "integer" },
                          },
                        },
                      ],
                    },
                    wrappedScope: {
                      anyOf: [
                        { type: "object", properties: scopeFields, additionalProperties: false },
                        { type: "null" },
                      ],
                      properties: { tenantId: { type: "string" } },
                    },
                  },
                }),
              },
            },
          },
        },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      const pointers = findings.map((f) => f.pointer).sort();
      const responseSchema =
        "#/paths/~1v1~1check/get/responses/200/content/application~1json/schema";
      expect(pointers).toEqual(
        [
          "#/components/schemas/MinimalScope/properties/version",
          "#/components/schemas/AccessScope/properties/version",
          "#/components/schemas/ServiceMetadata/properties/version",
          "#/components/schemas/HotelScope/properties/version",
          "#/components/schemas/OtlpSnakeCaseScope/properties/version",
          "#/components/schemas/BillingInstrumentationScope/properties/version",
          "#/components/schemas/OtlpOpenByDefaultScope/properties/version",
          "#/components/schemas/OtlpPatternScope/properties/version",
          "#/components/schemas/AccessGrant/properties/scope/properties/version",
          "#/components/schemas/ExtraFieldOtlpScope/properties/version",
          "#/components/schemas/IntVersionOtlpScope/properties/version",
          "#/components/schemas/OpenOtlpScope/properties/version",
          "#/components/schemas/AllOfExtendedOtlpScope/allOf/0/properties/version",
          "#/components/schemas/NestedVersionOtlpScope/properties/attributes/items/properties/value/properties/version",
          "#/components/schemas/NestedVersionOtlpScope/properties/attributes/items/properties/value/properties/scope/properties/version",
          `${responseSchema}/properties/instrumentationScope/properties/version`,
          `${responseSchema}/properties/inlineScope/anyOf/1/properties/version`,
          `${responseSchema}/properties/wrappedScope/anyOf/0/properties/version`,
        ].sort(),
      );
    });

    it("resolves an OTLP scope's external attributes array against its own document", async () => {
      await writeFile(
        join(harness.tempDir, "otlp-attributes.yaml"),
        stringifyYaml({
          KeyValueArray: { type: "array", items: { $ref: "#/KeyValue" } },
          KeyValue: {
            type: "object",
            properties: { key: { type: "string" }, value: { type: "string" } },
            additionalProperties: false,
          },
        }),
        "utf8",
      );
      const doc = minimalDoc({
        components: {
          schemas: {
            OtlpScope: {
              type: "object",
              properties: {
                name: { type: "string" },
                version: { type: "string" },
                attributes: { $ref: "./otlp-attributes.yaml#/KeyValueArray" },
              },
              additionalProperties: false,
            },
          },
        },
        paths: {
          "/v1/scopes": {
            get: {
              operationId: "getScope",
              responses: {
                "200": jsonResponse("Scope.", { $ref: "#/components/schemas/OtlpScope" }),
              },
            },
          },
        },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(findings).toEqual([]);
    });

    it("still flags a same-named scope from another document that isn't an OTLP scope", async () => {
      await writeFile(
        join(harness.tempDir, "otlp-scope-collision.yaml"),
        stringifyYaml({
          components: {
            schemas: {
              OtlpScope: {
                type: "object",
                properties: {
                  name: { type: "string" },
                  version: { type: "string" },
                  tenantId: { type: "string" },
                },
              },
            },
          },
        }),
        "utf8",
      );
      const doc = minimalDoc({
        components: {
          schemas: {
            OtlpScope: {
              type: "object",
              properties: {
                name: { type: "string" },
                version: { type: "string" },
                droppedAttributesCount: { type: "integer" },
              },
              additionalProperties: false,
            },
          },
        },
        paths: {
          "/v1/scopes": {
            get: {
              operationId: "getScopes",
              responses: {
                "200": jsonResponse("Scopes.", {
                  type: "object",
                  properties: {
                    local: { $ref: "#/components/schemas/OtlpScope" },
                    external: { $ref: "./otlp-scope-collision.yaml#/components/schemas/OtlpScope" },
                  },
                }),
              },
            },
          },
        },
      });

      // Only the external schema is reported: the local scope qualifies, and its exemption
      // must not carry over to the same pointer in another document.
      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(findings.map((f) => f.pointer)).toEqual([
        "#/components/schemas/OtlpScope/properties/version",
      ]);
    });
  });

  describe("photon-ads/ads-0014-no-expected-version-params", () => {
    const RULE_ID = "photon-ads/ads-0014-no-expected-version-params";
    const RULE = "ads-0014-no-expected-version-params";

    it("rejects expectedVersion and expected*Version in parameters, request bodies, and components.schemas", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/resources/{resourceId}": {
            parameters: [
              {
                name: "resourceId",
                in: "path",
                required: true,
                description: "Resource ID.",
                schema: { type: "string" },
              },
            ],
            patch: {
              operationId: "updateResource",
              parameters: [
                {
                  name: "expected_version",
                  in: "header",
                  description: "Bad header.",
                  schema: { type: "string" },
                },
              ],
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: {
                      allOf: [
                        { $ref: "#/components/schemas/UpdateWithExpected" },
                        {
                          type: "object",
                          properties: {
                            expectedProfileVersion: { type: "integer" },
                          },
                        },
                      ],
                    },
                  },
                },
              },
              responses: {
                "200": jsonResponse("Updated.", {
                  type: "object",
                  properties: { id: { type: "string" } },
                }),
              },
            },
            delete: {
              operationId: "deleteResource",
              parameters: [
                {
                  name: "expectedVersion",
                  in: "query",
                  required: true,
                  description: "Bad query expectedVersion.",
                  schema: { type: "integer" },
                },
              ],
              responses: {
                "204": { description: "Deleted." },
              },
            },
          },
        },
        components: {
          schemas: {
            UpdateWithExpected: {
              type: "object",
              properties: {
                expectedIdentityVersion: { type: "string" },
              },
            },
            OrphanExpectedRequest: {
              type: "object",
              properties: {
                expectedVersion: { type: "integer" },
              },
            },
          },
        },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(findings).toHaveLength(5);
      for (const finding of findings) {
        expect(finding.message).toContain("If-Match");
        expect(finding.message).toContain("etag");
      }
      const combined = findings.map((f) => f.message).join("\n");
      expect(combined).toContain('"expected_version"');
      expect(combined).toContain('"expectedProfileVersion"');
      expect(combined).toContain('"expectedVersion"');
      expect(combined).toContain('"expectedIdentityVersion"');
    });

    it("skips ADS-0012 synthetic stubs and supports ignore entries", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/internal/sync": {
            post: {
              "x-photon-documented": false,
              parameters: [{ name: "expectedVersion", in: "query", schema: { type: "integer" } }],
              requestBody: {
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/InternalSyncReq" },
                  },
                },
              },
              responses: { "200": { description: "Ok." } },
            },
          },
          "/v1/legacy/{itemId}": {
            delete: {
              operationId: "deleteLegacyItem",
              parameters: [
                {
                  name: "expectedVersion",
                  in: "query",
                  required: true,
                  schema: { type: "integer" },
                },
              ],
              responses: { "204": { description: "Deleted." } },
            },
          },
        },
        components: {
          schemas: {
            InternalSyncReq: {
              type: "object",
              properties: { expectedVersion: { type: "integer" } },
            },
            WaivedRequest: {
              type: "object",
              properties: { expectedVersion: { type: "integer" } },
            },
          },
        },
      });

      const configPath = await harness.writeConfig(
        isolateFromAds0013({
          [RULE_ID]: {
            severity: "error",
            ignore: [
              { path: "/v1/legacy/{itemId}", method: "delete", reason: "Legacy delete" },
              { schema: "WaivedRequest", reason: "Pending migration" },
            ],
          },
        }),
      );

      const findings = await harness.lintDoc(doc, { configPath, rulesFilter: [RULE] });
      expect(findings).toEqual([]);
    });
  });

  describe("photon-ads/ads-0014-conditional-request-contract", () => {
    const RULE_ID = "photon-ads/ads-0014-conditional-request-contract";
    const RULE = "ads-0014-conditional-request-contract";

    it("passes valid optional If-Match on PATCH/DELETE, required If-Match with 428, and GET 200/304 ETag", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/items/{itemId}": {
            get: {
              operationId: "getItem",
              responses: {
                "200": jsonResponse(
                  "Item.",
                  { type: "object", properties: { id: { type: "string" } } },
                  { ETag: { $ref: "#/components/headers/ETag" } },
                ),
                "304": {
                  description: "Not modified.",
                  headers: { ETag: { $ref: "#/components/headers/ETag" } },
                },
              },
            },
            patch: {
              operationId: "patchItem",
              parameters: [{ $ref: "#/components/parameters/IfMatchOptional" }],
              responses: {
                "200": jsonResponse(
                  "Updated item.",
                  { type: "object", properties: { id: { type: "string" } } },
                  { ETag: { $ref: "#/components/headers/ETag" } },
                ),
                "412": {
                  description: "Precondition failed.",
                  content: {
                    "application/problem+json": {
                      schema: {
                        anyOf: [
                          { $ref: "#/components/schemas/PreconditionFailedProblem" },
                          { $ref: "#/components/schemas/GenericProblem" },
                        ],
                      },
                    },
                  },
                },
              },
            },
            delete: {
              operationId: "deleteItem",
              parameters: [{ $ref: "#/components/parameters/IfMatchOptional" }],
              responses: {
                "204": { description: "Deleted." },
                "412": { $ref: "#/components/responses/PreconditionFailed" },
              },
            },
          },
          "/v1/items/{itemId}/transfer": {
            post: {
              operationId: "transferItem",
              parameters: [
                {
                  name: "If-Match",
                  in: "header",
                  required: true,
                  description: "Required strong ETag.",
                  schema: { type: "string" },
                },
              ],
              responses: {
                "201": jsonResponse(
                  "Transferred.",
                  { type: "object", properties: { id: { type: "string" } } },
                  { ETag: { $ref: "#/components/headers/ETag" } },
                ),
                "412": problemResponse("Precondition failed.", "PRECONDITION_FAILED"),
                "428": {
                  description: "Precondition required.",
                  content: {
                    "application/problem+json": {
                      schema: {
                        oneOf: [{ $ref: "#/components/schemas/PreconditionRequiredProblem" }],
                      },
                    },
                  },
                },
              },
            },
          },
        },
        components: {
          parameters: {
            IfMatchOptional: {
              name: "If-Match",
              in: "header",
              required: false,
              description: "Optional ETag precondition.",
              schema: { type: "string" },
            },
          },
          headers: {
            ETag: {
              description: "Opaque RFC 9110 entity-tag.",
              schema: { type: "string" },
            },
          },
          responses: {
            PreconditionFailed: problemResponse("Precondition failed.", "PRECONDITION_FAILED"),
          },
          schemas: {
            GenericProblem: {
              type: "object",
              required: ["type", "title", "status", "code"],
              properties: {
                type: { type: "string", format: "uri" },
                title: { type: "string" },
                status: { type: "integer" },
                code: { type: "string" },
              },
            },
            PreconditionFailedProblem: {
              allOf: [
                { $ref: "#/components/schemas/GenericProblem" },
                {
                  type: "object",
                  properties: { code: { type: "string", const: "PRECONDITION_FAILED" } },
                },
              ],
            },
            PreconditionRequiredProblem: {
              allOf: [
                { $ref: "#/components/schemas/GenericProblem" },
                {
                  type: "object",
                  properties: { code: { type: "string", const: "PRECONDITION_REQUIRED" } },
                },
              ],
            },
          },
        },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(findings).toEqual([]);
    });

    it("rejects mis-cased If-Match/ETag, non-string/nullable schemas, missing 412/428, and missing ETag on 200/201 and GET 200", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/items/{itemId}": {
            get: {
              operationId: "getItem",
              responses: {
                "200": jsonResponse("Item without ETag.", {
                  type: "object",
                  properties: { id: { type: "string" } },
                }),
              },
            },
            patch: {
              operationId: "patchItem",
              parameters: [
                {
                  name: "if-match",
                  in: "header",
                  required: true,
                  schema: { type: ["string", "null"] },
                },
              ],
              responses: {
                "200": jsonResponse("Updated without ETag.", {
                  type: "object",
                  properties: { id: { type: "string" } },
                }),
              },
            },
          },
          "/v1/other/{otherId}": {
            get: {
              operationId: "getOther",
              responses: {
                "200": jsonResponse(
                  "Other with bad ETag header.",
                  { type: "object", properties: { id: { type: "string" } } },
                  {
                    etag: {
                      schema: { type: "integer" },
                    },
                  },
                ),
              },
            },
            put: {
              operationId: "replaceOther",
              parameters: [
                {
                  name: "If-Match",
                  in: "header",
                  required: true,
                  schema: { type: "integer" },
                },
              ],
              responses: {
                "200": jsonResponse(
                  "Replaced.",
                  { type: "object", properties: { id: { type: "string" } } },
                  {
                    ETag: {
                      schema: { type: "string", nullable: true },
                    },
                  },
                ),
                "412": problemResponse("Wrong 412 code.", "CONFLICT"),
                "428": problemResponse("Wrong 428 code.", "VALIDATION_FAILED"),
              },
            },
          },
        },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      const messages = findings.map((f) => f.message);

      expect(messages.some((m) => m.includes('declares header parameter "if-match"'))).toBe(true);
      expect(messages.some((m) => m.includes('header parameter "if-match" has schema type'))).toBe(
        true,
      );
      expect(messages.some((m) => m.includes("documents no 412 response"))).toBe(true);
      expect(messages.some((m) => m.includes("documents no 428 response"))).toBe(true);
      expect(messages.some((m) => m.includes("200 JSON response does not declare"))).toBe(true);
      expect(messages.some((m) => m.includes('GET "/v1/items/{itemId}" 200 response'))).toBe(true);
      expect(messages.some((m) => m.includes('declares header "etag"'))).toBe(true);
      expect(messages.some((m) => m.includes('response header "etag" has schema type'))).toBe(true);
      expect(messages.some((m) => m.includes('header parameter "If-Match" has schema type'))).toBe(
        true,
      );
      expect(messages.some((m) => m.includes('response header "ETag" has schema type'))).toBe(true);
      expect(messages.some((m) => m.includes("412 response must declare"))).toBe(true);
      expect(messages.some((m) => m.includes("428 response must declare"))).toBe(true);
    });

    it("skips ADS-0012 synthetic stubs and supports ignore by path and method", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/internal/cb": {
            patch: {
              "x-photon-documented": false,
              parameters: [{ name: "if-match", in: "header", schema: { type: "integer" } }],
              responses: { "200": { description: "Ok." } },
            },
          },
          "/v1/legacy/{itemId}": {
            patch: {
              operationId: "patchLegacy",
              parameters: [{ name: "if-match", in: "header", schema: { type: "string" } }],
              responses: { "200": { description: "Ok." } },
            },
          },
        },
      });

      const configPath = await harness.writeConfig(
        isolateFromAds0013({
          [RULE_ID]: {
            severity: "error",
            ignore: [{ path: "/v1/legacy/{itemId}", method: "patch", reason: "Legacy contract" }],
          },
        }),
      );

      const findings = await harness.lintDoc(doc, { configPath, rulesFilter: [RULE] });
      expect(findings).toEqual([]);
    });

    it("rejects missing schemas on If-Match/ETag headers and mis-cased ETag on 304", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/docs/{docId}": {
            get: {
              operationId: "getDoc",
              responses: {
                "200": jsonResponse(
                  "Doc.",
                  { type: "object", properties: { id: { type: "string" } } },
                  { ETag: { description: "Missing schema." } },
                ),
                "304": {
                  description: "Not modified.",
                  headers: {
                    Etag: { schema: { type: "string" } },
                  },
                },
              },
            },
            patch: {
              operationId: "patchDoc",
              parameters: [
                {
                  name: "If-Match",
                  in: "header",
                  description: "Missing schema.",
                },
              ],
              responses: {
                "200": jsonResponse(
                  "Updated doc.",
                  { type: "object", properties: { id: { type: "string" } } },
                  { ETag: { schema: { type: "string" } } },
                ),
                "412": problemResponse("Precondition failed.", "PRECONDITION_FAILED"),
              },
            },
          },
        },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      const messages = findings.map((f) => f.message);
      expect(
        messages.some((m) => m.includes('response header "ETag" has schema type "missing"')),
      ).toBe(true);
      expect(messages.some((m) => m.includes('304 response declares header "Etag"'))).toBe(true);
      expect(
        messages.some((m) => m.includes('header parameter "If-Match" has schema type "missing"')),
      ).toBe(true);
    });

    it("rejects conditional mutations whose 201 JSON response omits ETag", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/releases/{releaseId}": {
            get: {
              operationId: "getRelease",
              responses: {
                "200": jsonResponse(
                  "Release.",
                  { type: "object", properties: { id: { type: "string" } } },
                  { ETag: { schema: { type: "string" } } },
                ),
              },
            },
            put: {
              operationId: "upsertRelease",
              parameters: [
                {
                  name: "If-Match",
                  in: "header",
                  required: false,
                  schema: { type: "string" },
                },
              ],
              responses: {
                "201": jsonResponse("Created release without ETag.", {
                  type: "object",
                  properties: { id: { type: "string" } },
                }),
                "412": problemResponse("Precondition failed.", "PRECONDITION_FAILED"),
              },
            },
          },
        },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(findings).toHaveLength(1);
      expect(findings[0]?.message).toContain("201 JSON response does not declare");
    });

    it("accepts single-branch oneOf/anyOf code unions on 412/428 and handles deep allOf DAGs quickly", async () => {
      const dagSchemas: Record<string, unknown> = {
        DagLeaf: {
          type: "object",
          required: ["type", "title", "status", "code"],
          properties: {
            type: { type: "string", format: "uri" },
            title: { type: "string" },
            status: { type: "integer" },
            code: { oneOf: [{ const: "PRECONDITION_FAILED" }] },
          },
        },
      };
      for (let i = 1; i <= 25; i += 1) {
        const prev = i === 1 ? "DagLeaf" : `DagLevel${i - 1}`;
        dagSchemas[`DagLevel${i}`] = {
          allOf: [
            { $ref: `#/components/schemas/${prev}` },
            { $ref: `#/components/schemas/${prev}` },
          ],
        };
      }

      const validDoc = minimalDoc({
        paths: {
          "/v1/items/{itemId}": {
            get: {
              operationId: "getItem",
              responses: {
                "200": jsonResponse(
                  "Item.",
                  { type: "object", properties: { id: { type: "string" } } },
                  { ETag: { schema: { type: "string" } } },
                ),
              },
            },
            put: {
              operationId: "replaceItem",
              parameters: [
                { name: "If-Match", in: "header", required: true, schema: { type: "string" } },
              ],
              responses: {
                "200": jsonResponse(
                  "Replaced.",
                  { type: "object", properties: { id: { type: "string" } } },
                  { ETag: { schema: { type: "string" } } },
                ),
                "412": {
                  description: "Precondition failed via deep DAG and oneOf code.",
                  content: {
                    "application/problem+json": {
                      schema: { $ref: "#/components/schemas/DagLevel25" },
                    },
                  },
                },
                "428": {
                  description: "Precondition required via anyOf code.",
                  content: {
                    "application/problem+json": {
                      schema: {
                        type: "object",
                        required: ["type", "title", "status", "code"],
                        properties: {
                          type: { type: "string", format: "uri" },
                          title: { type: "string" },
                          status: { type: "integer" },
                          code: { anyOf: [{ const: "PRECONDITION_REQUIRED" }] },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        components: { schemas: dagSchemas },
      });

      const validFindings = await harness.lintDoc(validDoc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(validFindings).toEqual([]);

      const wrongLiteralDoc = minimalDoc({
        paths: {
          "/v1/items/{itemId}": {
            patch: {
              operationId: "patchItemBadUnionCode",
              parameters: [
                { name: "If-Match", in: "header", required: true, schema: { type: "string" } },
              ],
              responses: {
                "200": jsonResponse(
                  "Updated.",
                  { type: "object", properties: { id: { type: "string" } } },
                  { ETag: { schema: { type: "string" } } },
                ),
                "412": {
                  description: "Wrong oneOf literal.",
                  content: {
                    "application/problem+json": {
                      schema: {
                        type: "object",
                        properties: {
                          code: { oneOf: [{ const: "CONFLICT" }] },
                        },
                      },
                    },
                  },
                },
                "428": {
                  description: "Non-string union branch.",
                  content: {
                    "application/problem+json": {
                      schema: {
                        type: "object",
                        properties: {
                          code: { anyOf: [{ const: "PRECONDITION_REQUIRED" }, { const: 428 }] },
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

      const badFindings = await harness.lintDoc(wrongLiteralDoc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(badFindings).toHaveLength(2);
      expect(badFindings.some((f) => f.message.includes("412 response must declare"))).toBe(true);
      expect(badFindings.some((f) => f.message.includes("428 response must declare"))).toBe(true);
    });

    it("rejects 412 and 428 problem schemas that allow competing problem codes alongside the required code", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/items/{itemId}": {
            get: {
              operationId: "getItem",
              responses: {
                "200": jsonResponse(
                  "Item.",
                  { type: "object", properties: { id: { type: "string" } } },
                  { ETag: { schema: { type: "string" } } },
                ),
              },
            },
            put: {
              operationId: "replaceItemCompetingCodes",
              parameters: [
                { name: "If-Match", in: "header", required: true, schema: { type: "string" } },
              ],
              responses: {
                "200": jsonResponse(
                  "Replaced.",
                  { type: "object", properties: { id: { type: "string" } } },
                  { ETag: { schema: { type: "string" } } },
                ),
                "412": {
                  description: "Allows competing code.",
                  content: {
                    "application/problem+json": {
                      schema: {
                        type: "object",
                        required: ["code"],
                        properties: {
                          code: { type: "string", enum: ["PRECONDITION_FAILED", "CONFLICT"] },
                        },
                      },
                    },
                  },
                },
                "428": {
                  description: "Allows competing code.",
                  content: {
                    "application/problem+json": {
                      schema: {
                        type: "object",
                        required: ["code"],
                        properties: {
                          code: { type: "string", enum: ["PRECONDITION_REQUIRED", "BAD_REQUEST"] },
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

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(findings).toHaveLength(2);
      expect(findings.some((f) => f.message.includes("412 response must declare"))).toBe(true);
      expect(findings.some((f) => f.message.includes("428 response must declare"))).toBe(true);
    });
  });

  describe("photon-ads/ads-0014-etag-field-shape", () => {
    const RULE_ID = "photon-ads/ads-0014-etag-field-shape";
    const RULE = "ads-0014-etag-field-shape";

    it("passes valid lowercase non-nullable non-empty string etag across responses, batches, $ref, and allOf", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/rules": {
            get: {
              operationId: "listRules",
              responses: {
                "200": jsonResponse("Rule list.", {
                  type: "object",
                  properties: {
                    items: {
                      type: "array",
                      items: { $ref: "#/components/schemas/RefinedRule" },
                    },
                  },
                }),
              },
            },
            post: {
              operationId: "batchUpdateRules",
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: {
                        items: {
                          type: "array",
                          items: {
                            type: "object",
                            properties: {
                              id: { type: "string" },
                              etag: { type: "string", minLength: 1 },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
              responses: {
                "200": jsonResponse("Updated.", {
                  type: "object",
                  properties: {
                    etag: { type: "string", enum: ['"v1"', '"v2"'] },
                  },
                }),
              },
            },
          },
        },
        components: {
          schemas: {
            BaseRule: {
              type: "object",
              properties: {
                id: { type: "string" },
                etag: { type: "string", minLength: 1 },
              },
            },
            RefinedRule: {
              allOf: [
                { $ref: "#/components/schemas/BaseRule" },
                {
                  type: "object",
                  properties: {
                    etag: { description: "Refined description on inherited etag." },
                  },
                },
              ],
            },
          },
        },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(findings).toEqual([]);
    });

    it("rejects wrong casing, non-string/nullable types, and missing minLength across combinators and components", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/rules": {
            get: {
              operationId: "listRulesBad",
              responses: {
                "200": jsonResponse("Bad list.", {
                  type: "object",
                  properties: {
                    items: {
                      type: "array",
                      items: { $ref: "#/components/schemas/BadItem" },
                    },
                    extra: {
                      oneOf: [
                        {
                          type: "object",
                          properties: {
                            ETag: { type: "integer" },
                          },
                        },
                        {
                          type: "object",
                          properties: {
                            e_tag: { type: ["string", "null"], minLength: 1 },
                          },
                        },
                      ],
                    },
                  },
                }),
              },
            },
          },
        },
        components: {
          schemas: {
            BadItem: {
              type: "object",
              properties: {
                eTag: { type: "string", minLength: 1 },
              },
            },
            EmptyEtagSchema: {
              type: "object",
              properties: {
                etag: { type: "string" },
              },
            },
            ZeroMinLengthSchema: {
              type: "object",
              properties: {
                etag: { type: "string", minLength: 0 },
              },
            },
            EmptyConstSchema: {
              type: "object",
              properties: {
                etag: { type: "string", const: "" },
              },
            },
            NullableLegacySchema: {
              type: "object",
              properties: {
                etag: { type: "string", nullable: true, minLength: 1 },
              },
            },
          },
        },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      const messages = findings.map((f) => f.message);

      expect(messages.some((m) => m.includes('Property "eTag" uses non-canonical'))).toBe(true);
      expect(messages.some((m) => m.includes('Property "ETag" uses non-canonical'))).toBe(true);
      expect(messages.some((m) => m.includes('Property "ETag" has schema type "integer"'))).toBe(
        true,
      );
      expect(messages.some((m) => m.includes('Property "e_tag" uses non-canonical'))).toBe(true);
      expect(
        messages.some((m) => m.includes('Property "e_tag" has schema type "string|null"')),
      ).toBe(true);
      expect(
        messages.filter((m) => m.includes('Property "etag" allows an empty string')),
      ).toHaveLength(3);
      expect(
        messages.some((m) => m.includes('Property "etag" has schema type "string|null"')),
      ).toBe(true);
    });

    it("skips ADS-0012 synthetic stubs and supports ignore by path, method, and schema", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/internal/cb": {
            post: {
              "x-photon-documented": false,
              requestBody: {
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/SyntheticEtag" },
                  },
                },
              },
              responses: { "200": { description: "Ok." } },
            },
          },
          "/v1/legacy/items": {
            get: {
              operationId: "listLegacy",
              responses: {
                "200": jsonResponse("Legacy.", {
                  type: "object",
                  properties: {
                    eTag: { type: "string" },
                  },
                }),
              },
            },
          },
        },
        components: {
          schemas: {
            SyntheticEtag: {
              type: "object",
              properties: { eTag: { type: "integer" } },
            },
            LegacyEtagSchema: {
              type: "object",
              properties: { etag: { type: "string" } },
            },
          },
        },
      });

      const configPath = await harness.writeConfig(
        isolateFromAds0013({
          [RULE_ID]: {
            severity: "error",
            ignore: [
              { path: "/v1/legacy/items", method: "get", reason: "Legacy response" },
              { schema: "LegacyEtagSchema", reason: "Pending minLength migration" },
            ],
          },
        }),
      );

      const findings = await harness.lintDoc(doc, { configPath, rulesFilter: [RULE] });
      expect(findings).toEqual([]);
    });

    it("keeps synthetic-only local schemas exempt from etag checks across cross-file component name collisions", async () => {
      const externalDoc = {
        components: {
          schemas: {
            Payload: {
              type: "object",
              properties: {
                eTag: { type: "integer" },
              },
            },
          },
        },
      };
      await writeFile(
        join(harness.tempDir, "public-etag-collision.yaml"),
        stringifyYaml(externalDoc),
        "utf8",
      );

      const doc = minimalDoc({
        paths: {
          "/v1/internal/synthetic-cb": {
            post: {
              "x-photon-documented": false,
              requestBody: {
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/Payload" },
                  },
                },
              },
              responses: { "200": { description: "Ok." } },
            },
          },
          "/v1/public-etags": {
            get: {
              operationId: "getPublicEtag",
              responses: {
                "200": jsonResponse("Public item.", {
                  $ref: "./public-etag-collision.yaml#/components/schemas/Payload",
                }),
              },
            },
          },
        },
        components: {
          schemas: {
            Payload: {
              type: "object",
              properties: {
                ETag: { type: "boolean" },
              },
            },
          },
        },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(findings.some((f) => f.message.includes('Property "eTag"'))).toBe(true);
      expect(findings.some((f) => f.message.includes('Property "ETag"'))).toBe(false);
    });

    it("never drops invalid etag beyond 256 union branches and flags Cartesian cap overflow", async () => {
      const largeOneOf: Record<string, unknown>[] = [];
      for (let i = 0; i < 256; i += 1) {
        largeOneOf.push({
          type: "object",
          properties: {
            [`field${i}`]: { type: "string" },
          },
        });
      }
      largeOneOf.push({
        type: "object",
        properties: {
          etag: { type: "integer" },
        },
      });

      const pureUnionDoc = minimalDoc({
        paths: {
          "/v1/large-union": {
            get: {
              operationId: "getLargeUnion",
              responses: {
                "200": jsonResponse("Large union.", { oneOf: largeOneOf }),
              },
            },
          },
        },
      });

      const pureFindings = await harness.lintDoc(pureUnionDoc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(pureFindings).toHaveLength(1);
      expect(pureFindings[0]?.message).toContain('Property "etag" has schema type "integer"');

      const unrelatedMixins = Array.from({ length: 20 }, (_, i) => ({
        oneOf: [
          { type: "object", properties: { [`a${i}`]: { type: "string" } } },
          { type: "object", properties: { [`b${i}`]: { type: "string" } } },
        ],
      }));
      const unrelatedWithBadEtagDoc = minimalDoc({
        paths: {
          "/v1/unrelated-mixins": {
            get: {
              operationId: "getUnrelatedMixins",
              responses: {
                "200": jsonResponse("No etag anywhere.", { allOf: unrelatedMixins }),
              },
            },
          },
          "/v1/unrelated-mixins-with-etag": {
            get: {
              operationId: "getUnrelatedMixinsWithEtag",
              responses: {
                "200": jsonResponse("Unrelated mixins plus bad etag.", {
                  allOf: [
                    ...unrelatedMixins,
                    { type: "object", properties: { etag: { type: "integer" } } },
                  ],
                }),
              },
            },
          },
        },
      });

      const unrelatedFindings = await harness.lintDoc(unrelatedWithBadEtagDoc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(unrelatedFindings).toHaveLength(1);
      expect(unrelatedFindings[0]?.message).toContain('Property "etag" has schema type "integer"');

      const leftBranches = Array.from({ length: 17 }, (_, i) => ({
        type: "object",
        properties: { etag: { type: "string", description: `left ${i}` } },
      }));
      const rightBranches = Array.from({ length: 17 }, (_, i) => ({
        type: "object",
        properties: { etag: { minLength: 1, description: `right ${i}` } },
      }));
      const overflowDoc = minimalDoc({
        paths: {
          "/v1/overflow": {
            get: {
              operationId: "getOverflow",
              responses: {
                "200": jsonResponse("Overflow.", {
                  allOf: [{ oneOf: leftBranches }, { oneOf: rightBranches }],
                }),
              },
            },
          },
        },
      });

      const overflowFindings = await harness.lintDoc(overflowDoc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(overflowFindings).toHaveLength(1);
      expect(overflowFindings[0]?.message).toContain("256-variant union analysis cap");
    });

    it("reports empty-string etag branches in anyOf regardless of branch order", async () => {
      const validBranch = {
        type: "object",
        properties: { etag: { type: "string", minLength: 1 } },
      };
      const invalidBranch = {
        type: "object",
        properties: { etag: { type: "string" } },
      };

      for (const branches of [
        [validBranch, invalidBranch],
        [invalidBranch, validBranch],
      ]) {
        const doc = minimalDoc({
          paths: {
            "/v1/items": {
              get: {
                operationId: "getItems",
                responses: {
                  "200": jsonResponse("Union.", { anyOf: branches }),
                },
              },
            },
          },
        });
        const findings = await harness.lintDoc(doc, {
          configPath: isolatedConfigPath,
          rulesFilter: [RULE],
        });
        expect(findings).toHaveLength(1);
        expect(findings[0]?.message).toContain('Property "etag" allows an empty string');
      }
    });

    it("does not let an ignored component exempt an unignored etag fragment in allOf regardless of order", async () => {
      const configPath = await harness.writeConfig(
        isolateFromAds0013({
          [RULE_ID]: {
            severity: "error",
            ignore: [{ schema: "IgnoredMeta", reason: "Legacy doc fragment" }],
          },
        }),
      );

      const ignoredRef = { $ref: "#/components/schemas/IgnoredMeta" };
      const unignoredInt = {
        type: "object",
        properties: { etag: { type: "integer" } },
      };

      for (const branches of [
        [ignoredRef, unignoredInt],
        [unignoredInt, ignoredRef],
      ]) {
        const doc = minimalDoc({
          paths: {
            "/v1/mixed": {
              get: {
                operationId: "getMixed",
                responses: {
                  "200": jsonResponse("Mixed.", { allOf: branches }),
                },
              },
            },
          },
          components: {
            schemas: {
              IgnoredMeta: {
                type: "object",
                properties: {
                  etag: { description: "Documentation-only fragment." },
                },
              },
            },
          },
        });
        const findings = await harness.lintDoc(doc, { configPath, rulesFilter: [RULE] });
        expect(findings).toHaveLength(1);
        expect(findings[0]?.message).toContain('Property "etag" has schema type "integer"');
        expect(findings[0]?.pointer).not.toContain("IgnoredMeta");
      }

      const untouchedDoc = minimalDoc({
        paths: {
          "/v1/exempt-only": {
            get: {
              operationId: "getExemptOnly",
              responses: {
                "200": jsonResponse("Exempt only.", {
                  allOf: [ignoredRef, { type: "object", properties: { name: { type: "string" } } }],
                }),
              },
            },
          },
        },
        components: {
          schemas: {
            IgnoredMeta: {
              type: "object",
              properties: { etag: { type: "integer" } },
            },
          },
        },
      });
      const exemptFindings = await harness.lintDoc(untouchedDoc, {
        configPath,
        rulesFilter: [RULE],
      });
      expect(exemptFindings).toEqual([]);
    });

    it("validates nested etag constraints combined across allOf while keeping anyOf alternatives separate", async () => {
      const validCombinedDoc = minimalDoc({
        paths: {
          "/v1/combined": {
            get: {
              operationId: "getCombined",
              responses: {
                "200": jsonResponse("Combined nested schemas.", {
                  allOf: [
                    {
                      type: "object",
                      properties: {
                        item: {
                          type: "object",
                          properties: { etag: { type: "string" } },
                        },
                        rows: {
                          type: "array",
                          items: {
                            type: "object",
                            properties: { etag: { type: "string" } },
                          },
                        },
                      },
                      additionalProperties: {
                        type: "object",
                        properties: { etag: { type: "string" } },
                      },
                      unevaluatedProperties: {
                        type: "object",
                        properties: { etag: { type: "string" } },
                      },
                    },
                    {
                      type: "object",
                      properties: {
                        item: {
                          type: "object",
                          properties: { etag: { minLength: 1 } },
                        },
                        rows: {
                          type: "array",
                          items: {
                            type: "object",
                            properties: { etag: { minLength: 1 } },
                          },
                        },
                      },
                      additionalProperties: {
                        type: "object",
                        properties: { etag: { minLength: 1 } },
                      },
                      unevaluatedProperties: {
                        type: "object",
                        properties: { etag: { minLength: 1 } },
                      },
                    },
                  ],
                }),
              },
            },
          },
        },
      });

      const validFindings = await harness.lintDoc(validCombinedDoc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(validFindings).toEqual([]);

      const splitAnyOfDoc = minimalDoc({
        paths: {
          "/v1/nested-anyof": {
            get: {
              operationId: "getNestedAnyOf",
              responses: {
                "200": jsonResponse("Separate alternatives.", {
                  anyOf: [
                    {
                      type: "object",
                      properties: {
                        item: {
                          type: "object",
                          properties: { etag: { type: "string", minLength: 1 } },
                        },
                      },
                    },
                    {
                      type: "object",
                      properties: {
                        item: {
                          type: "object",
                          properties: { etag: { type: "string" } },
                        },
                      },
                    },
                  ],
                }),
              },
            },
          },
        },
      });

      const anyOfFindings = await harness.lintDoc(splitAnyOfDoc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(anyOfFindings).toHaveLength(1);
      expect(anyOfFindings[0]?.message).toContain('Property "etag" allows an empty string');
    });

    it("detects invalid etag under unevaluatedProperties and treats empty enum as rejecting empty strings", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/eval-checks": {
            get: {
              operationId: "getEvalChecks",
              responses: {
                "200": jsonResponse("Checks.", {
                  type: "object",
                  properties: {
                    etag: {
                      type: "string",
                      anyOf: [{ enum: [] }, { minLength: 1 }],
                    },
                  },
                  unevaluatedProperties: {
                    type: "object",
                    properties: {
                      eTag: { type: "integer" },
                    },
                  },
                }),
              },
            },
          },
        },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(
        findings.some((f) => f.message.includes('Property "etag" allows an empty string')),
      ).toBe(false);
      expect(findings.some((f) => f.message.includes('Property "eTag" uses non-canonical'))).toBe(
        true,
      );
      expect(
        findings.some((f) => f.message.includes('Property "eTag" has schema type "integer"')),
      ).toBe(true);
    });

    it("handles recursive no-etag DAGs and shared union-branch DAGs without exponential blowup", async () => {
      const schemas: Record<string, unknown> = {
        CycleNoEtag: {
          type: "object",
          properties: {
            next: { $ref: "#/components/schemas/CycleNoEtag" },
            name: { type: "string" },
          },
        },
        UnionEtagLeaf: {
          type: "object",
          properties: {
            etag: { type: "integer" },
          },
        },
      };
      for (let i = 1; i <= 25; i += 1) {
        const prevCycle = i === 1 ? "CycleNoEtag" : `CycleDag${i - 1}`;
        schemas[`CycleDag${i}`] = {
          type: "object",
          properties: {
            left: { $ref: `#/components/schemas/${prevCycle}` },
            right: { $ref: `#/components/schemas/${prevCycle}` },
          },
        };
        const prevUnion = i === 1 ? "UnionEtagLeaf" : `UnionDag${i - 1}`;
        schemas[`UnionDag${i}`] = {
          oneOf: [
            { $ref: `#/components/schemas/${prevUnion}` },
            { $ref: `#/components/schemas/${prevUnion}` },
          ],
        };
      }

      const doc = minimalDoc({
        paths: {
          "/v1/dags": {
            get: {
              operationId: "getDags",
              responses: {
                "200": jsonResponse("DAG schemas.", {
                  type: "object",
                  properties: {
                    noEtag: { $ref: "#/components/schemas/CycleDag25" },
                    withEtag: { $ref: "#/components/schemas/UnionDag25" },
                  },
                }),
              },
            },
          },
        },
        components: { schemas },
      });

      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(findings).toHaveLength(1);
      expect(findings[0]?.message).toContain('Property "etag" has schema type "integer"');
    });

    it("applies other fragments additionalProperties to named properties and honors prefixItems boundaries", async () => {
      const addPropDoc = minimalDoc({
        paths: {
          "/v1/addprop-shadow": {
            get: {
              operationId: "getAddPropShadow",
              responses: {
                "200": jsonResponse("Shadowed additionalProperties.", {
                  allOf: [
                    {
                      type: "object",
                      additionalProperties: {
                        type: "object",
                        properties: { etag: { type: "string" } },
                      },
                    },
                    {
                      type: "object",
                      properties: { special: {} },
                      additionalProperties: {
                        type: "object",
                        properties: { etag: { minLength: 1 } },
                      },
                    },
                  ],
                }),
              },
            },
          },
        },
      });

      const addPropFindings = await harness.lintDoc(addPropDoc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(addPropFindings).toHaveLength(1);
      expect(addPropFindings[0]?.message).toContain('Property "etag" allows an empty string');

      const scalarAddPropDoc = minimalDoc({
        paths: {
          "/v1/addprop-scalar-etag": {
            get: {
              operationId: "getScalarAddPropEtag",
              responses: {
                "200": jsonResponse("Scalar additionalProperties alternatives on named etag.", {
                  allOf: [
                    {
                      type: "object",
                      properties: { etag: { type: "string" } },
                    },
                    {
                      anyOf: [
                        { additionalProperties: { minLength: 1 } },
                        { additionalProperties: {} },
                      ],
                    },
                  ],
                }),
              },
            },
          },
        },
      });
      const scalarAddPropFindings = await harness.lintDoc(scalarAddPropDoc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(scalarAddPropFindings).toHaveLength(1);
      expect(scalarAddPropFindings[0]?.message).toContain('Property "etag" allows an empty string');

      const manyUnrelatedAddPropsDoc = minimalDoc({
        paths: {
          "/v1/many-unrelated-addprops": {
            get: {
              operationId: "getManyUnrelatedAddProps",
              responses: {
                "200": jsonResponse("Many unrelated additionalProperties beside valid etag.", {
                  allOf: [
                    {
                      type: "object",
                      properties: { etag: { type: "string", minLength: 1 } },
                    },
                    {
                      anyOf: Array.from({ length: 17 }, (_, i) => ({
                        type: "object",
                        additionalProperties: { type: "string", description: `left ${i}` },
                      })),
                    },
                    {
                      anyOf: Array.from({ length: 16 }, (_, i) => ({
                        type: "object",
                        additionalProperties: { type: "string", description: `right ${i}` },
                      })),
                    },
                  ],
                }),
              },
            },
          },
        },
      });
      expect(
        await harness.lintDoc(manyUnrelatedAddPropsDoc, {
          configPath: isolatedConfigPath,
          rulesFilter: [RULE],
        }),
      ).toEqual([]);

      const patternShieldedAddPropDoc = minimalDoc({
        paths: {
          "/v1/pattern-shielded-etag": {
            get: {
              operationId: "getPatternShieldedEtag",
              responses: {
                "200": jsonResponse("Pattern exclusion shields etag from additionalProperties.", {
                  allOf: [
                    {
                      type: "object",
                      properties: {
                        etag: { type: "string" },
                        meta: { $ref: "#/components/schemas/ValidMeta" },
                      },
                    },
                    {
                      oneOf: [
                        {
                          type: "object",
                          additionalProperties: { type: "string", minLength: 1 },
                        },
                        {
                          type: "object",
                          patternProperties: { "^e": {} },
                          additionalProperties: { type: "string", minLength: 1 },
                        },
                      ],
                    },
                  ],
                }),
              },
            },
          },
          "/v1/nested-fallback-etag": {
            get: {
              operationId: "getNestedFallbackEtag",
              responses: {
                "200": jsonResponse("Nested additionalProperties fallback.", {
                  allOf: [
                    {
                      type: "object",
                      properties: {
                        item: {
                          type: "object",
                          properties: { etag: { type: "string" } },
                        },
                      },
                    },
                    {
                      anyOf: [
                        {
                          type: "object",
                          additionalProperties: {
                            additionalProperties: { minLength: 1 },
                          },
                        },
                        {
                          type: "object",
                          additionalProperties: {},
                        },
                      ],
                    },
                  ],
                }),
              },
            },
          },
        },
        components: {
          schemas: {
            ValidMeta: {
              type: "object",
              properties: { etag: { type: "string", minLength: 1 } },
            },
          },
        },
      });
      const shieldedFindings = await harness.lintDoc(patternShieldedAddPropDoc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(shieldedFindings).toHaveLength(2);
      expect(
        shieldedFindings.every((f) => f.message.includes('Property "etag" allows an empty string')),
      ).toBe(true);

      const prefixDoc = minimalDoc({
        paths: {
          "/v1/prefix-boundary": {
            get: {
              operationId: "getPrefixBoundary",
              responses: {
                "200": jsonResponse("Tuple prefix boundary.", {
                  allOf: [
                    {
                      type: "array",
                      items: {
                        type: "object",
                        properties: { etag: { type: "string" } },
                      },
                    },
                    {
                      type: "array",
                      prefixItems: [{}],
                      items: {
                        type: "object",
                        properties: { etag: { minLength: 1 } },
                      },
                    },
                  ],
                }),
              },
            },
          },
        },
      });

      const prefixFindings = await harness.lintDoc(prefixDoc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(prefixFindings).toHaveLength(1);
      expect(prefixFindings[0]?.message).toContain('Property "etag" allows an empty string');
    });

    it("conservatively flags union branches that allow empty string without explicit minLength", async () => {
      const doc = minimalDoc({
        paths: {
          "/v1/union-empty": {
            get: {
              operationId: "getUnionEmpty",
              responses: {
                "200": jsonResponse("Union branches permitting empty string.", {
                  type: "object",
                  properties: {
                    first: {
                      type: "object",
                      properties: {
                        etag: {
                          type: "string",
                          anyOf: [{ enum: ["", "a"] }, { enum: ["", "b"] }],
                        },
                      },
                    },
                    second: {
                      type: "object",
                      properties: {
                        etag: {
                          type: "string",
                          oneOf: [{ type: "string", maxLength: 0 }, { type: "string" }],
                        },
                      },
                    },
                  },
                }),
              },
            },
          },
        },
      });
      const findings = await harness.lintDoc(doc, {
        configPath: isolatedConfigPath,
        rulesFilter: [RULE],
      });
      expect(findings).toHaveLength(2);
      expect(
        findings.every((f) => f.message.includes('Property "etag" allows an empty string')),
      ).toBe(true);
    });
  });
});
