import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createLintHarness,
  docSchemas,
  type LintHarness,
  validVersionedDoc,
  widgetGetResponses,
  widgetPath,
} from "./test-helpers.js";

describe("ADS-0013 header rules", () => {
  let harness: LintHarness;

  beforeAll(async () => {
    harness = await createLintHarness("ads-0013-headers");
  });

  afterAll(async () => {
    await harness.cleanup();
  });

  describe("ads-0013-no-legacy-version-header", () => {
    it("rejects X-Photon-Version in request parameters and response headers", async () => {
      const doc = validVersionedDoc();
      const getOp = widgetPath(doc).get as Record<string, unknown>;
      getOp.parameters = [
        {
          name: "x-photon-version",
          in: "header",
          description: "Legacy header.",
          schema: { type: "string" },
        },
      ];
      const resp200 = widgetGetResponses(doc)["200"];
      if (resp200) {
        (resp200.headers as Record<string, unknown>)["X-Photon-Version"] = {
          description: "Legacy echo.",
          schema: { type: "string" },
        };
      }

      const findings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-no-legacy-version-header"],
      });
      expect(findings).toHaveLength(2);
    });
  });

  describe("ads-0013-operation-version-header", () => {
    it("rejects missing Photon-Version header, optional required:false, wrong casing, and duplicates", async () => {
      const missingDoc = validVersionedDoc();
      widgetPath(missingDoc).parameters = [
        {
          name: "widgetId",
          in: "path",
          required: true,
          description: "Widget ID.",
          schema: { type: "string" },
        },
      ];
      expect(
        await harness.lintDoc(missingDoc, { rulesFilter: ["ads-0013-operation-version-header"] }),
      ).toHaveLength(1);

      const optionalDoc = validVersionedDoc();
      const optComponents = optionalDoc.components as Record<
        string,
        Record<string, Record<string, unknown>>
      >;
      if (optComponents.parameters?.ApiVersionHeader) {
        optComponents.parameters.ApiVersionHeader.required = false;
      }
      const optFindings = await harness.lintDoc(optionalDoc, {
        rulesFilter: ["ads-0013-operation-version-header"],
      });
      expect(optFindings).toHaveLength(1);
      expect(optFindings[0]?.message).toContain("required: true");

      const dupDoc = validVersionedDoc();
      const dupGet = widgetPath(dupDoc).get as Record<string, unknown>;
      dupGet.parameters = [
        {
          name: "photon-version",
          in: "header",
          required: true,
          description: "Duplicate lowercase version header.",
          schema: { $ref: "#/components/schemas/ApiVersion" },
        },
      ];
      const dupFindings = await harness.lintDoc(dupDoc, {
        rulesFilter: ["ads-0013-operation-version-header"],
      });
      expect(dupFindings.length).toBeGreaterThanOrEqual(2);
      expect(dupFindings.some((f) => f.message.includes("duplicate"))).toBe(true);
      expect(dupFindings.some((f) => f.message.includes("exact canonical name"))).toBe(true);
    });

    it("exempts unversioned browser-session-only operations while still checking opted-in cookie routes and failing closed on public or unknown schemes", async () => {
      const doc = validVersionedDoc();
      const components = doc.components as Record<string, Record<string, unknown>>;
      components.securitySchemes = {
        bearerAuth: { type: "http", scheme: "bearer" },
        sessionCookie: { type: "apiKey", in: "cookie", name: "session" },
      };
      const paths = doc.paths as Record<string, Record<string, unknown>>;
      // Unversioned Dashboard-scoped (cookie-only) route: exempt.
      paths["/v1/dashboard/preferences"] = {
        get: {
          operationId: "getPreferences",
          summary: "Get browser preferences",
          security: [{ sessionCookie: [] }],
          responses: { "200": { description: "OK" } },
        },
      };
      // Cookie-only route that opted into Photon-Version with required: false: still flagged.
      paths["/v1/dashboard/phone"] = {
        post: {
          operationId: "startPhoneCheck",
          summary: "Start phone check",
          security: [{ sessionCookie: [] }],
          parameters: [
            {
              name: "Photon-Version",
              in: "header",
              required: false,
              description: "Version.",
              schema: { $ref: "#/components/schemas/ApiVersion" },
            },
          ],
          responses: { "201": { description: "Created" } },
        },
      };
      // Mixed security (cookie OR bearer): public, so missing Photon-Version is flagged.
      paths["/v1/projects"] = {
        get: {
          operationId: "listProjects",
          summary: "List projects",
          security: [{ sessionCookie: [] }, { bearerAuth: [] }],
          responses: { "200": { description: "OK" } },
        },
      };
      // Unresolved security scheme: fails closed and is flagged.
      paths["/v1/unknown-auth"] = {
        get: {
          operationId: "getUnknownAuth",
          summary: "Unknown scheme",
          security: [{ undeclaredCookie: [] }],
          responses: { "200": { description: "OK" } },
        },
      };

      const findings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-operation-version-header"],
      });
      expect(findings).toHaveLength(3);
      expect(findings.some((f) => f.message.includes("/v1/dashboard/preferences"))).toBe(false);
      expect(findings.some((f) => f.message.includes("/v1/dashboard/phone"))).toBe(true);
      expect(findings.some((f) => f.message.includes("/v1/projects"))).toBe(true);
      expect(findings.some((f) => f.message.includes("/v1/unknown-auth"))).toBe(true);
    });
  });

  describe("ads-0013-version-response-header", () => {
    it("requires Photon-Version on 200, 202, 204, and 304 responses with canonical casing", async () => {
      const doc = validVersionedDoc();
      const pathItem = widgetPath(doc);
      const responses = widgetGetResponses(doc);
      if (responses["200"]) {
        delete responses["200"].headers;
      }
      responses["304"] = {
        description: "Not modified.",
        headers: {
          "photon-version": { $ref: "#/components/headers/ApiVersionEcho" },
        },
      };
      pathItem.delete = {
        operationId: "deleteWidget",
        summary: "Delete widget",
        responses: {
          "204": { description: "Deleted without header." },
          "202": { description: "Accepted bodyless without header." },
          "400": responses["400"],
          "410": responses["410"],
          "502": responses["502"],
        },
      };

      const findings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-version-response-header"],
      });
      expect(findings).toHaveLength(4);
    });

    it("forbids Photon-Version on pure INVALID_API_VERSION and RETIRED_API_VERSION responses", async () => {
      const doc = validVersionedDoc();
      const responses = widgetGetResponses(doc);
      if (responses["400"]) {
        responses["400"].headers = {
          "Photon-Version": { $ref: "#/components/headers/ApiVersionEcho" },
        };
      }
      if (responses["410"]) {
        responses["410"].headers = {
          "Photon-Version": { $ref: "#/components/headers/ApiVersionEcho" },
        };
      }

      const findings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-version-response-header"],
      });
      expect(findings).toHaveLength(2);
    });

    it("allows Photon-Version on post-selection business 401/403 and mixed 400 responses", async () => {
      const doc = validVersionedDoc();
      const schemas = docSchemas(doc);
      schemas.ForbiddenProblem = {
        allOf: [
          { $ref: "#/components/schemas/ProblemDetails" },
          {
            type: "object",
            required: ["code"],
            properties: { code: { type: "string", const: "INSUFFICIENT_SCOPE" } },
          },
        ],
      };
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
        description: "Mixed 400 with post-selection domain error.",
        headers: {
          "Photon-Version": { $ref: "#/components/headers/ApiVersionEcho" },
        },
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
      responses["403"] = {
        description: "Post-selection authorization failure.",
        headers: {
          "Photon-Version": { $ref: "#/components/headers/ApiVersionEcho" },
        },
        content: {
          "application/problem+json": {
            schema: { $ref: "#/components/schemas/ForbiddenProblem" },
          },
        },
      };

      const findings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-version-response-header"],
      });
      expect(findings).toEqual([]);
    });

    it("requires Photon-Version echo on wildcard 2XX success responses", async () => {
      const doc = validVersionedDoc();
      const responses = widgetGetResponses(doc);
      delete responses["200"];
      responses["2XX"] = {
        description: "Success via wildcard status.",
      };

      const findings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-version-response-header"],
      });
      expect(findings).toHaveLength(1);
      expect(findings[0]?.message).toContain("2XX");
    });
  });
});
