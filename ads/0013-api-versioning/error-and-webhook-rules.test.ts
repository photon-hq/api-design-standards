import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";
import {
  createLintHarness,
  docSchemas,
  type LintHarness,
  PLUGIN_DIST,
  validVersionedDoc,
  widgetGetResponses,
} from "./test-helpers.js";

describe("ADS-0013 error problem and webhook rules", () => {
  let harness: LintHarness;

  beforeAll(async () => {
    harness = await createLintHarness("ads-0013-err-wh");
  });

  afterAll(async () => {
    await harness.cleanup();
  });

  describe("ads-0013-version-error-problems", () => {
    it("rejects missing 400, 410, or 502 responses", async () => {
      const doc = validVersionedDoc();
      const responses = widgetGetResponses(doc);
      delete responses["410"];
      delete responses["502"];

      const findings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-version-error-problems"],
      });
      expect(findings).toHaveLength(2);
      expect(findings.some((f) => f.message.includes("410"))).toBe(true);
      expect(findings.some((f) => f.message.includes("502"))).toBe(true);
    });

    it("rejects INVALID_API_VERSION or RETIRED_API_VERSION schemas missing supportedVersions", async () => {
      const doc = validVersionedDoc();
      const schemas = docSchemas(doc);
      schemas.InvalidApiVersionProblem = {
        allOf: [
          { $ref: "#/components/schemas/ProblemDetails" },
          {
            type: "object",
            required: ["code"],
            properties: { code: { type: "string", const: "INVALID_API_VERSION" } },
          },
        ],
      };
      schemas.RetiredApiVersionProblem = {
        allOf: [
          { $ref: "#/components/schemas/ProblemDetails" },
          {
            type: "object",
            required: ["code", "supportedVersions"],
            properties: {
              code: { type: "string", const: "RETIRED_API_VERSION" },
              supportedVersions: { type: "string" },
            },
          },
        ],
      };

      const findings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-version-error-problems"],
      });
      expect(findings).toHaveLength(2);
      expect(findings.every((f) => f.message.includes("supportedVersions"))).toBe(true);
    });

    it("accepts oneOf response unions that include the required version problem branch", async () => {
      const doc = validVersionedDoc();
      const schemas = docSchemas(doc);
      schemas.InvalidRequestProblem = {
        allOf: [
          { $ref: "#/components/schemas/ProblemDetails" },
          {
            type: "object",
            required: ["code"],
            properties: { code: { type: "string", const: "INVALID_REQUEST" } },
          },
        ],
      };
      const responses = widgetGetResponses(doc);
      responses["400"] = {
        description: "Invalid request or version.",
        content: {
          "application/problem+json": {
            schema: {
              oneOf: [
                { $ref: "#/components/schemas/InvalidApiVersionProblem" },
                { $ref: "#/components/schemas/InvalidRequestProblem" },
              ],
            },
          },
        },
      };

      const findings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-version-error-problems"],
      });
      expect(findings).toEqual([]);
    });

    it("accepts reversed allOf order where narrow problem specialization precedes generic ProblemDetails", async () => {
      const doc = validVersionedDoc();
      const schemas = docSchemas(doc);
      schemas.InvalidApiVersionProblem = {
        allOf: [
          {
            type: "object",
            required: ["code", "supportedVersions"],
            properties: {
              code: { type: "string", const: "INVALID_API_VERSION" },
              supportedVersions: { type: "array", items: { type: "string" } },
            },
          },
          { $ref: "#/components/schemas/ProblemDetails" },
        ],
      };

      const findings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-version-error-problems"],
      });
      expect(findings).toEqual([]);
    });

    it("rejects 400 and 410 version problem schemas when supportedVersions is not required", async () => {
      const doc = validVersionedDoc();
      const schemas = docSchemas(doc);
      schemas.InvalidApiVersionProblem = {
        allOf: [
          { $ref: "#/components/schemas/ProblemDetails" },
          {
            type: "object",
            required: ["code"],
            properties: {
              code: { type: "string", const: "INVALID_API_VERSION" },
              supportedVersions: { type: "array", items: { type: "string" } },
            },
          },
        ],
      };
      schemas.RetiredApiVersionProblem = {
        allOf: [
          { $ref: "#/components/schemas/ProblemDetails" },
          {
            type: "object",
            required: ["code"],
            properties: {
              code: { type: "string", const: "RETIRED_API_VERSION" },
              supportedVersions: { type: "array", items: { type: "string" } },
            },
          },
        ],
      };

      const findings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-version-error-problems"],
      });
      expect(findings).toHaveLength(2);
    });

    it("accepts single-branch oneOf/anyOf code unions and rejects wrong literals on version problem responses", async () => {
      const doc = validVersionedDoc();
      const schemas = docSchemas(doc);
      schemas.InvalidApiVersionProblem = {
        allOf: [
          { $ref: "#/components/schemas/ProblemDetails" },
          {
            type: "object",
            required: ["code", "supportedVersions"],
            properties: {
              code: { oneOf: [{ const: "INVALID_API_VERSION" }] },
              supportedVersions: { type: "array", items: { type: "string" } },
            },
          },
        ],
      };
      schemas.RetiredApiVersionProblem = {
        allOf: [
          { $ref: "#/components/schemas/ProblemDetails" },
          {
            type: "object",
            required: ["code", "supportedVersions"],
            properties: {
              code: { anyOf: [{ const: "RETIRED_API_VERSION" }] },
              supportedVersions: { type: "array", items: { type: "string" } },
            },
          },
        ],
      };
      schemas.UpstreamFailureProblem = {
        allOf: [
          { $ref: "#/components/schemas/ProblemDetails" },
          {
            type: "object",
            required: ["code"],
            properties: {
              code: { oneOf: [{ const: "UPSTREAM_FAILURE" }] },
            },
          },
        ],
      };

      const validFindings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-version-error-problems"],
      });
      expect(validFindings).toEqual([]);

      schemas.UpstreamFailureProblem = {
        allOf: [
          { $ref: "#/components/schemas/ProblemDetails" },
          {
            type: "object",
            required: ["code"],
            properties: {
              code: { oneOf: [{ const: "CONFLICT" }] },
            },
          },
        ],
      };

      const invalidFindings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-version-error-problems"],
      });
      expect(invalidFindings).toHaveLength(1);
      expect(invalidFindings[0]?.message).toContain("UPSTREAM_FAILURE");

      schemas.UpstreamFailureProblem = {
        allOf: [
          { $ref: "#/components/schemas/ProblemDetails" },
          {
            type: "object",
            required: ["code"],
            properties: {
              code: { anyOf: [false, { const: "UPSTREAM_FAILURE" }] },
            },
          },
        ],
      };
      expect(
        await harness.lintDoc(doc, { rulesFilter: ["ads-0013-version-error-problems"] }),
      ).toEqual([]);

      schemas.UpstreamFailureProblem = {
        allOf: [
          { $ref: "#/components/schemas/ProblemDetails" },
          {
            type: "object",
            required: ["code"],
            properties: {
              code: {
                type: "string",
                const: "UPSTREAM_FAILURE",
                anyOf: [{ enum: ["UPSTREAM_FAILURE", 1] }],
              },
            },
          },
        ],
      };
      expect(
        await harness.lintDoc(doc, { rulesFilter: ["ads-0013-version-error-problems"] }),
      ).toEqual([]);

      schemas.UpstreamFailureProblem = {
        allOf: [
          { $ref: "#/components/schemas/ProblemDetails" },
          {
            type: "object",
            required: ["code"],
            properties: {
              code: {
                oneOf: [{ const: "UPSTREAM_FAILURE" }, { enum: ["UPSTREAM_FAILURE", "CONFLICT"] }],
              },
            },
          },
        ],
      };
      const overlapFindings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-version-error-problems"],
      });
      expect(overlapFindings).toHaveLength(1);
      expect(overlapFindings[0]?.message).toContain("UPSTREAM_FAILURE");

      schemas.UpstreamFailureProblem = {
        allOf: [
          { $ref: "#/components/schemas/ProblemDetails" },
          {
            type: "object",
            required: ["code"],
            properties: {
              code: {
                anyOf: [{ type: "integer", const: "UPSTREAM_FAILURE" }, { const: "CONFLICT" }],
              },
            },
          },
        ],
      };
      const unsatFindings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-version-error-problems"],
      });
      expect(unsatFindings).toHaveLength(1);
      expect(unsatFindings[0]?.message).toContain("UPSTREAM_FAILURE");

      schemas.UpstreamFailureProblem = {
        allOf: [
          { $ref: "#/components/schemas/ProblemDetails" },
          {
            type: "object",
            required: ["code"],
            properties: {
              code: {
                oneOf: [
                  { const: "UPSTREAM_FAILURE" },
                  { type: "integer", enum: ["UPSTREAM_FAILURE", 1] },
                ],
              },
            },
          },
        ],
      };
      expect(
        await harness.lintDoc(doc, { rulesFilter: ["ads-0013-version-error-problems"] }),
      ).toEqual([]);

      schemas.BaseString = { type: "string" };
      schemas.UpstreamCodeAlias = {
        $ref: "#/components/schemas/BaseString",
        const: "UPSTREAM_FAILURE",
      };
      schemas.UpstreamFailureProblem = {
        allOf: [
          { $ref: "#/components/schemas/ProblemDetails" },
          {
            type: "object",
            required: ["code"],
            properties: {
              code: { anyOf: [{ $ref: "#/components/schemas/UpstreamCodeAlias" }] },
            },
          },
        ],
      };
      expect(
        await harness.lintDoc(doc, { rulesFilter: ["ads-0013-version-error-problems"] }),
      ).toEqual([]);

      schemas.CodeDag0 = { type: "string", const: "UPSTREAM_FAILURE" };
      for (let i = 1; i <= 25; i += 1) {
        schemas[`CodeDag${i}`] = {
          anyOf: [
            { $ref: `#/components/schemas/CodeDag${i - 1}` },
            { $ref: `#/components/schemas/CodeDag${i - 1}` },
          ],
        };
      }
      schemas.UpstreamFailureProblem = {
        allOf: [
          { $ref: "#/components/schemas/ProblemDetails" },
          {
            type: "object",
            required: ["code"],
            properties: {
              code: { $ref: "#/components/schemas/CodeDag25" },
            },
          },
        ],
      };
      const isolatedAds0013Config = join(harness.tempDir, "ads-0013-error-only.yaml");
      await writeFile(
        isolatedAds0013Config,
        stringifyYaml({
          plugins: [PLUGIN_DIST],
          rules: { "photon-ads/ads-0013-version-error-problems": "error" },
        }),
        "utf8",
      );
      expect(
        await harness.lintDoc(doc, {
          configPath: isolatedAds0013Config,
          rulesFilter: ["ads-0013-version-error-problems"],
        }),
      ).toEqual([]);
    });
  });

  describe("ads-0013-webhook-api-version", () => {
    it("passes valid dated webhook envelopes with Standard Webhooks headers only", async () => {
      const doc = validVersionedDoc({
        webhooks: {
          "message.received": {
            post: {
              operationId: "webhookMessageReceived",
              parameters: [
                {
                  name: "webhook-id",
                  in: "header",
                  required: true,
                  description: "Standard Webhooks event identifier.",
                  schema: { type: "string" },
                },
              ],
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["id", "type", "apiVersion", "data"],
                      properties: {
                        id: { type: "string" },
                        type: { type: "string", const: "message.received" },
                        apiVersion: { type: "string", const: "2026-07-01" },
                        data: { type: "object" },
                      },
                    },
                  },
                },
              },
              responses: { "200": { description: "Acknowledged." } },
            },
          },
        },
      });
      const findings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-webhook-api-version"],
      });
      expect(findings).toEqual([]);
    });

    it("rejects Photon-Version or X-Photon-Version headers and unconstrained or mismatched apiVersion on webhooks", async () => {
      const doc = validVersionedDoc({
        webhooks: {
          "message.received": {
            post: {
              operationId: "webhookMessageReceived",
              parameters: [
                {
                  name: "Photon-Version",
                  in: "header",
                  required: true,
                  description: "Should not be on outbound webhooks.",
                  schema: { type: "string", const: "2026-07-01" },
                },
              ],
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: {
                        apiVersion: { type: "string" },
                      },
                    },
                  },
                },
              },
              responses: { "200": { description: "Acknowledged." } },
            },
          },
          "message.failed": {
            post: {
              operationId: "webhookMessageFailed",
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: {
                        apiVersion: { type: "string", const: "2026-12-01" },
                      },
                    },
                  },
                },
              },
              responses: { "200": { description: "Acknowledged." } },
            },
          },
        },
      });
      const findings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-webhook-api-version"],
      });
      expect(findings).toHaveLength(3);
    });

    it("preserves narrow webhook apiVersion constraints regardless of allOf branch order or annotation-only fragments", async () => {
      const doc = validVersionedDoc({
        webhooks: {
          "message.received": {
            post: {
              operationId: "webhookMessageReceived",
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: {
                      allOf: [
                        {
                          type: "object",
                          properties: {
                            apiVersion: { type: "string", const: "2026-07-01" },
                          },
                        },
                        {
                          type: "object",
                          properties: {
                            apiVersion: { type: "string" },
                          },
                        },
                      ],
                    },
                  },
                },
              },
              responses: { "200": { description: "Acknowledged." } },
            },
          },
          "message.updated": {
            post: {
              operationId: "webhookMessageUpdated",
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: {
                      allOf: [
                        {
                          type: "object",
                          properties: {
                            apiVersion: { description: "Event API version." },
                          },
                        },
                        {
                          type: "object",
                          properties: {
                            apiVersion: { type: "string", const: "2026-07-01" },
                          },
                        },
                      ],
                    },
                  },
                },
              },
              responses: { "200": { description: "Acknowledged." } },
            },
          },
        },
      });
      const findings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-webhook-api-version"],
      });
      expect(findings).toEqual([]);
    });

    it("allows external-protocol webhook envelopes without apiVersion while rejecting Photon-Version headers", async () => {
      const eventOccurrenceBody = {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["eventId", "name", "timestamp", "data"],
              properties: {
                eventId: {
                  type: "string",
                  description: "Version-independent event occurrence identifier.",
                },
                name: {
                  type: "string",
                  const: "message.received",
                  description: "External protocol event name.",
                },
                timestamp: {
                  type: "string",
                  format: "date-time",
                  description: "RFC 3339 timestamp when the event occurred.",
                },
                data: {
                  type: "object",
                  description: "Projected event payload matching payloadSchema.",
                },
                cursor: {
                  type: "string",
                  description: "Opaque replay cursor for this occurrence.",
                },
              },
            },
          },
        },
      };

      const validDoc = validVersionedDoc({
        webhooks: {
          "mcp.event.occurrence": {
            post: {
              operationId: "deliverMcpEventOccurrence",
              summary: "Deliver MCP Events EventOccurrence",
              requestBody: eventOccurrenceBody,
              responses: { "200": { description: "Acknowledged." } },
            },
          },
        },
      });
      const validFindings = await harness.lintDoc(validDoc, {
        rulesFilter: ["ads-0013-webhook-api-version"],
      });
      expect(validFindings).toEqual([]);

      const withVersionHeaderDoc = validVersionedDoc({
        webhooks: {
          "mcp.event.occurrence": {
            post: {
              operationId: "deliverMcpEventOccurrence",
              summary: "Deliver MCP Events EventOccurrence",
              parameters: [
                {
                  name: "Photon-Version",
                  in: "header",
                  required: true,
                  description: "Forbidden on outbound webhook deliveries.",
                  schema: { type: "string", const: "2026-07-01" },
                },
              ],
              requestBody: eventOccurrenceBody,
              responses: { "200": { description: "Acknowledged." } },
            },
          },
        },
      });
      const headerFindings = await harness.lintDoc(withVersionHeaderDoc, {
        rulesFilter: ["ads-0013-webhook-api-version"],
      });
      expect(headerFindings).toHaveLength(1);
      expect(headerFindings[0]?.message).toContain(
        'must not declare a "Photon-Version" HTTP header',
      );
    });
  });
});
