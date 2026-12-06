import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADS_0013_METADATA, ads0013Rules, isValidCalendarDate } from "./rules.js";
import {
  createLintHarness,
  type LintHarness,
  VALID_FIXTURE,
  validVersionedDoc,
} from "./test-helpers.js";

const ALL_ADS_0013_RULES = ADS_0013_METADATA.rules.map((rule) => rule.name);

describe("ADS-0013 metadata, calendar helper, and fixture compliance", () => {
  let harness: LintHarness;

  beforeAll(async () => {
    harness = await createLintHarness("ads-0013-core");
  });

  afterAll(async () => {
    await harness.cleanup();
  });

  it("exports all 8 rules at error severity matching metadata", () => {
    expect(ADS_0013_METADATA.ads).toBe("0013");
    expect(ADS_0013_METADATA.slug).toBe("ads-0013");
    expect(ADS_0013_METADATA.folder).toBe("0013-api-versioning");
    expect(ADS_0013_METADATA.rules).toHaveLength(8);
    expect(ADS_0013_METADATA.rules.every((rule) => rule.severity === "error")).toBe(true);
    expect(Object.keys(ads0013Rules).sort()).toEqual([...ALL_ADS_0013_RULES].sort());
  });

  it("validates exact Gregorian YYYY-MM-DD calendar dates", () => {
    expect(isValidCalendarDate("2026-07-01")).toBe(true);
    expect(isValidCalendarDate("2024-02-29")).toBe(true);
    expect(isValidCalendarDate("2026-02-29")).toBe(false);
    expect(isValidCalendarDate("2026-02-30")).toBe(false);
    expect(isValidCalendarDate("2026-13-01")).toBe(false);
    expect(isValidCalendarDate("1.0.0")).toBe(false);
    expect(isValidCalendarDate("latest")).toBe(false);
    expect(isValidCalendarDate("2026-7-1")).toBe(false);
    expect(isValidCalendarDate(20260701)).toBe(false);
  });

  it("passes all ADS-0013 rules on the shared valid-openapi.yaml reference fixture", () => {
    const findings = harness.lintFile(VALID_FIXTURE, ALL_ADS_0013_RULES);
    expect(findings).toEqual([]);
  });

  it("passes all ADS-0013 rules on the synthetic valid versioned document", async () => {
    const findings = await harness.lintDoc(validVersionedDoc(), {
      rulesFilter: ALL_ADS_0013_RULES,
    });
    expect(findings).toEqual([]);
  });

  it("supports declarative path/method ignore entries for protocol exemptions", async () => {
    const doc = validVersionedDoc();
    (doc.paths as Record<string, unknown>)["/v1/auth/device/code"] = {
      post: {
        operationId: "deviceAuthorize",
        summary: "Device authorization",
        responses: {
          "200": {
            description: "Device code response.",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    };
    const configPath = await harness.writeConfig({
      "photon-ads/ads-0013-operation-version-header": {
        severity: "error",
        ignore: [
          {
            path: "/v1/auth/device/code",
            method: "post",
            reason: "RFC 8628 OAuth 2.0 Device Authorization Grant protocol endpoint",
          },
        ],
      },
    });
    const findings = await harness.lintDoc(doc, {
      configPath,
      rulesFilter: ALL_ADS_0013_RULES,
    });
    expect(findings).toEqual([]);
  });
});
