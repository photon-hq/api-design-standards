import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLintHarness, type LintHarness, validVersionedDoc } from "./test-helpers.js";

const DOC_RULES = [
  "ads-0013-dated-info-version",
  "ads-0013-x-photon-versions-valid",
  "ads-0013-photon-version-schema",
];

describe("ADS-0013 dated document and version schema rules", () => {
  let harness: LintHarness;

  beforeAll(async () => {
    harness = await createLintHarness("ads-0013-doc");
  });

  afterAll(async () => {
    await harness.cleanup();
  });

  describe("ads-0013-dated-info-version", () => {
    it("rejects SemVer, aliases, and impossible calendar dates", async () => {
      for (const badVersion of ["1.0.0", "latest", "2026-02-30", "2026-13-01"]) {
        const doc = validVersionedDoc({
          info: {
            title: "Test API",
            version: badVersion,
            description: "Test",
            license: { name: "Apache-2.0", url: "https://www.apache.org/licenses/LICENSE-2.0" },
          },
        });
        const findings = await harness.lintDoc(doc, {
          rulesFilter: ["ads-0013-dated-info-version"],
        });
        expect(findings).toHaveLength(1);
        expect(findings[0]?.rule).toBe("ads-0013-dated-info-version");
      }
    });
  });

  describe("ads-0013-x-photon-versions-valid", () => {
    it("accepts monotonic maintain -> latest -> preview sequences", async () => {
      const doc = validVersionedDoc({
        xPhotonVersions: [
          { version: "2026-01-01", lifecycle: "maintain" },
          { version: "2026-07-01", lifecycle: "latest" },
          { version: "2026-12-01", lifecycle: "preview" },
        ],
      });
      const findings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-x-photon-versions-valid"],
      });
      expect(findings).toEqual([]);
    });

    it("rejects missing, empty, retired, duplicate, unsorted, and non-monotonic sequences", async () => {
      const cases: unknown[] = [
        null,
        [],
        [{ version: "2026-07-01", lifecycle: "retired" }],
        [
          { version: "2026-07-01", lifecycle: "maintain" },
          { version: "2026-07-01", lifecycle: "latest" },
        ],
        [
          { version: "2026-12-01", lifecycle: "latest" },
          { version: "2026-07-01", lifecycle: "maintain" },
        ],
        [
          { version: "2026-07-01", lifecycle: "preview" },
          { version: "2026-12-01", lifecycle: "latest" },
        ],
        [
          { version: "2026-07-01", lifecycle: "latest" },
          { version: "2026-12-01", lifecycle: "latest" },
        ],
        [
          { version: "2026-07-01", lifecycle: "preview" },
          { version: "2026-12-01", lifecycle: "preview" },
        ],
        [{ version: "2026-12-01", lifecycle: "preview" }],
      ];

      for (const xPhotonVersions of cases) {
        const doc = validVersionedDoc({ xPhotonVersions });
        const findings = await harness.lintDoc(doc, {
          rulesFilter: ["ads-0013-x-photon-versions-valid"],
        });
        expect(findings.length).toBeGreaterThanOrEqual(1);
      }
    });
  });

  describe("ads-0013-photon-version-schema", () => {
    it("passes without requiring a specific component schema name, including on aggregated docs with info.version 1.0.0", async () => {
      const doc = validVersionedDoc({
        info: {
          title: "Aggregated Photon API",
          version: "1.0.0",
          description: "Aggregated contract whose info is owned by the aggregator.",
          license: { name: "Apache-2.0", url: "https://www.apache.org/licenses/LICENSE-2.0" },
        },
        xPhotonVersions: null,
      });
      // Replace schema ref with an inline const schema (no component named PhotonVersion at all).
      const components = doc.components as Record<string, Record<string, Record<string, unknown>>>;
      delete components.schemas?.ApiVersion;
      if (components.parameters?.ApiVersionHeader) {
        components.parameters.ApiVersionHeader.schema = { type: "string", const: "2026-07-01" };
      }
      if (components.headers?.ApiVersionEcho) {
        components.headers.ApiVersionEcho.schema = { type: "string", enum: ["2026-07-01"] };
      }
      const findings = await harness.lintDoc(doc, {
        rulesFilter: ["ads-0013-photon-version-schema"],
      });
      expect(findings).toEqual([]);
    });

    it("rejects unconstrained string schemas, multi-value enums, cross-header drift, and info.version mismatch", async () => {
      // Unconstrained string
      const unconstrained = validVersionedDoc();
      const uComponents = unconstrained.components as Record<
        string,
        Record<string, Record<string, unknown>>
      >;
      if (uComponents.schemas?.ApiVersion) {
        uComponents.schemas.ApiVersion = { type: "string" };
      }
      expect(
        (await harness.lintDoc(unconstrained, { rulesFilter: ["ads-0013-photon-version-schema"] }))
          .length,
      ).toBeGreaterThanOrEqual(1);

      // Multi-value enum
      const multi = validVersionedDoc();
      const mComponents = multi.components as Record<
        string,
        Record<string, Record<string, unknown>>
      >;
      if (mComponents.schemas?.ApiVersion) {
        mComponents.schemas.ApiVersion = { type: "string", enum: ["2026-07-01", "2026-12-01"] };
      }
      expect(
        (await harness.lintDoc(multi, { rulesFilter: ["ads-0013-photon-version-schema"] })).length,
      ).toBeGreaterThanOrEqual(1);

      // Mismatch against dated info.version
      const mismatchInfo = validVersionedDoc();
      const iComponents = mismatchInfo.components as Record<
        string,
        Record<string, Record<string, unknown>>
      >;
      if (iComponents.schemas?.ApiVersion) {
        iComponents.schemas.ApiVersion = { type: "string", enum: ["2026-12-01"] };
      }
      expect(
        (await harness.lintDoc(mismatchInfo, { rulesFilter: ["ads-0013-photon-version-schema"] }))
          .length,
      ).toBeGreaterThanOrEqual(1);

      // Conflicting dates on aggregated document (info.version: 1.0.0)
      const driftAggregated = validVersionedDoc({
        info: {
          title: "Aggregated API",
          version: "1.0.0",
          description: "Test",
          license: { name: "Apache-2.0", url: "https://www.apache.org/licenses/LICENSE-2.0" },
        },
        xPhotonVersions: null,
      });
      const dComponents = driftAggregated.components as Record<
        string,
        Record<string, Record<string, unknown>>
      >;
      if (dComponents.headers?.ApiVersionEcho) {
        dComponents.headers.ApiVersionEcho.schema = { type: "string", const: "2026-12-01" };
      }
      const driftFindings = await harness.lintDoc(driftAggregated, {
        rulesFilter: ["ads-0013-photon-version-schema"],
      });
      expect(driftFindings.length).toBeGreaterThanOrEqual(1);
      expect(driftFindings.some((f) => f.message.includes("conflicting with API version"))).toBe(
        true,
      );
    });

    it("allows aggregated consumers to disable the two service-document rules while keeping schema validation active", async () => {
      const doc = validVersionedDoc({
        info: {
          title: "Aggregated API",
          version: "1.0.0",
          description: "Aggregated",
          license: { name: "Apache-2.0", url: "https://www.apache.org/licenses/LICENSE-2.0" },
        },
        xPhotonVersions: null,
      });
      const configPath = await harness.writeConfig({
        "photon-ads/ads-0013-dated-info-version": "off",
        "photon-ads/ads-0013-x-photon-versions-valid": "off",
      });
      const findings = await harness.lintDoc(doc, { configPath, rulesFilter: DOC_RULES });
      expect(findings).toEqual([]);
    });

    it("exempts pure unversioned browser-session-only Dashboard documents from dated document rules while failing closed on programmatic or anonymous docs", async () => {
      const dashboardOnlyDoc = {
        openapi: "3.1.0",
        info: {
          title: "Dashboard Support API",
          version: "0.0.1",
          description: "Browser-session-only endpoints.",
          license: { name: "Apache-2.0", url: "https://www.apache.org/licenses/LICENSE-2.0" },
        },
        paths: {
          "/v1/organizations/{organizationId}/support/status": {
            parameters: [
              {
                name: "organizationId",
                in: "path",
                required: true,
                description: "Organization ID.",
                schema: { type: "string" },
              },
            ],
            get: {
              operationId: "getSupportStatus",
              summary: "Get support status",
              security: [{ sessionCookie: [] }],
              responses: {
                "200": {
                  description: "Support status.",
                  content: {
                    "application/json": {
                      schema: { type: "object", properties: { connected: { type: "boolean" } } },
                    },
                  },
                },
              },
            },
          },
        },
        components: {
          securitySchemes: {
            sessionCookie: {
              type: "apiKey",
              in: "cookie",
              name: "session",
            },
          },
        },
      };
      expect(await harness.lintDoc(dashboardOnlyDoc, { rulesFilter: DOC_RULES })).toEqual([]);

      // Adding an anonymous alternative (`{}`) or header API key makes the doc public again (fail closed).
      const headerKeyDoc = structuredClone(dashboardOnlyDoc);
      headerKeyDoc.components.securitySchemes.sessionCookie.in = "header";
      const headerFindings = await harness.lintDoc(headerKeyDoc, { rulesFilter: DOC_RULES });
      expect(headerFindings.some((f) => f.rule === "ads-0013-dated-info-version")).toBe(true);
      expect(headerFindings.some((f) => f.rule === "ads-0013-x-photon-versions-valid")).toBe(true);
    });

    describe("documents that contain only x-photon-documented: false stubs", () => {
      const INFO_RULES = ["ads-0013-dated-info-version", "ads-0013-x-photon-versions-valid"];
      const stub = () => ({ security: [], "x-photon-documented": false });
      const documented = () => ({
        operationId: "getWidget",
        summary: "Get widget",
        responses: { "204": { description: "No content." } },
      });
      const stubDoc = (
        paths: Record<string, unknown>,
        fields: Record<string, unknown> = {},
      ): Record<string, unknown> => ({
        openapi: "3.1.0",
        info: { title: "Extracted API", version: "0.0.0" },
        paths,
        ...fields,
      });
      const reported = async (doc: Record<string, unknown>) =>
        (await harness.lintDoc(doc, { rulesFilter: INFO_RULES })).map(({ rule }) => rule);

      it("skips both info rules when every operation is a stub", async () => {
        expect(
          await reported(
            stubDoc({ "/v1/widgets": { get: stub(), post: stub() }, "/status": { get: stub() } }),
          ),
        ).toEqual([]);
        expect(
          await reported(stubDoc({ "/v1/internal/provider/callback": { post: stub() } })),
        ).toEqual([]);
        expect(
          await reported(
            stubDoc(
              { "/v1/widgets": { $ref: "#/components/pathItems/Widgets" } },
              { components: { pathItems: { Widgets: { get: stub() } } } },
            ),
          ),
        ).toEqual([]);
      });

      it.each<[string, Record<string, unknown>]>([
        ["has no paths entries", stubDoc({})],
        ["has a path without operations", stubDoc({ "/v1/widgets": {} })],
        [
          "has one documented operation beside a stub",
          stubDoc({ "/v1/widgets": { get: documented(), post: stub() } }),
        ],
        [
          "has one documented path beside a stub callback",
          stubDoc({
            "/v1/internal/provider/callback": { post: stub() },
            "/v1/widgets": { get: documented() },
          }),
        ],
        [
          "documents an operation through a path item $ref",
          stubDoc(
            {
              "/v1/gadgets": { get: stub() },
              "/v1/widgets": { $ref: "#/components/pathItems/Widgets" },
            },
            { components: { pathItems: { Widgets: { get: documented() } } } },
          ),
        ],
        [
          "has a path item $ref that does not resolve beside a stub",
          stubDoc({
            "/v1/widgets": { $ref: "#/components/pathItems/Missing", get: stub() },
          }),
        ],
        [
          "marks an operation with a value other than false",
          stubDoc({ "/v1/widgets": { get: { ...stub(), "x-photon-documented": "false" } } }),
        ],
        [
          "declares webhooks",
          stubDoc(
            { "/v1/widgets": { get: stub() } },
            { webhooks: { "widget.created": { post: documented() } } },
          ),
        ],
      ])("still reports both info rules when the document %s", async (_case, doc) => {
        expect(await reported(doc)).toEqual(INFO_RULES);
      });

      it("still reports both info rules for a documented OpenAPI 3.2 operation beside a stub", async () => {
        for (const extra of [
          { query: documented() },
          { additionalOperations: { COPY: documented() } },
        ]) {
          const doc = stubDoc({ "/v1/widgets": { get: stub(), ...extra } }, { openapi: "3.2.0" });
          expect(await reported(doc)).toEqual(INFO_RULES);
        }
      });

      it("still checks info when a stub-only document declares x-photon-versions", async () => {
        const doc = stubDoc(
          { "/v1/widgets": { get: stub() } },
          { "x-photon-versions": [{ version: "2026-07-01", lifecycle: "latest" }] },
        );
        expect(await reported(doc)).toEqual(["ads-0013-dated-info-version"]);
      });
    });
  });
});
