import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createLintHarness,
  docSchemas,
  type LintHarness,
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
  });
});
