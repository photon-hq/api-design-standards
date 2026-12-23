import { describe, expect, it } from "vitest";
import photonAdsPlugin, {
  ADS_DOCUMENT_PROFILES,
  ADS_RULES,
  ADS_STANDARDS,
  type Ads0012NoInternalPathsOptions,
  type Ads0012SurfaceBoundariesOptions,
  type AdsDocumentProfile,
  type AdsIgnoreEntry,
  type AdsRuleConfig,
  type AdsRuleOptions,
  createPhotonAdsPlugin,
  getRecommendedRulesConfig,
  getRuleById,
  getRulesConfigForProfile,
  getStandardByNumber,
  PLUGIN_ID,
} from "./index.js";

describe("photon-ads Redocly plugin exports", () => {
  it("exports plugin metadata, catalog helpers, ignore types, and Redocly plugin factory", () => {
    expect(PLUGIN_ID).toBe("photon-ads");
    expect(ADS_STANDARDS).toHaveLength(16);
    expect(ADS_RULES).toHaveLength(64);

    expect(getStandardByNumber("0001")?.folder).toBe("0001-resource-identifiers");
    expect(getStandardByNumber("0002")?.folder).toBe("0002-top-level-json-response");
    expect(getStandardByNumber("0003")?.folder).toBe("0003-idempotency-key");
    expect(getStandardByNumber("0004")?.folder).toBe("0004-long-running-operations");
    expect(getStandardByNumber("0005")?.folder).toBe("0005-standard-resource-methods");
    expect(getStandardByNumber("0006")?.folder).toBe("0006-list-pagination");
    expect(getStandardByNumber("0007")?.folder).toBe("0007-resource-representation");
    expect(getStandardByNumber("0008")?.folder).toBe("0008-field-descriptions");
    expect(getStandardByNumber("0009")?.folder).toBe("0009-operation-behavior");
    expect(getStandardByNumber("0010")?.folder).toBe("0010-error-reasons");
    expect(getStandardByNumber("0011")?.folder).toBe("0011-specification-extensions");
    expect(getStandardByNumber("0012")?.folder).toBe("0012-api-surface-boundaries");
    expect(getStandardByNumber("0013")?.folder).toBe("0013-api-versioning");
    expect(getStandardByNumber("0014")?.folder).toBe(
      "0014-optimistic-concurrency-and-version-hygiene",
    );
    expect(getStandardByNumber("0015")?.folder).toBe("0015-named-schemas");
    expect(getStandardByNumber("0016")?.folder).toBe("0016-platform-capabilities");
    expect(getStandardByNumber("9999")).toBeUndefined();

    expect(getRuleById("photon-ads/ads-0001-resource-primary-id")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0002-top-level-json-object")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0002-no-single-resource-wrapper")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0002-flat-creation-secret")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0003-create-idempotency-key")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0004-operation-resource-shape")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0004-operation-status-invariants")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0004-accepted-operation-headers")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0004-accepted-location")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0004-operation-cancel-method")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0005-addressable-resource-read")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0005-standard-http-methods")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0005-standard-status-codes")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0005-url-path-naming")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0005-patch-merge-semantics")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0006-standard-pagination-params")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0006-page-size-bounds")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0006-pagination-response-shape")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0007-response-representation-consistency")?.severity).toBe(
      "error",
    );
    expect(getRuleById("photon-ads/ads-0007-collection-slice-subset")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0007-mutation-input-symmetry")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0007-resource-annotation-valid")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0007-derived-schema-compatibility")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0007-no-polymorphic-expand")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0007-canonical-resource-annotated")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0008-parameter-description")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0008-request-body-property-description")?.severity).toBe(
      "error",
    );
    expect(getRuleById("photon-ads/ads-0009-behavior-declared")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0009-mcp-extension")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0009-behavior-method")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0009-behavior-review")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0010-problem-reason")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0010-reason-shape")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0011-extension-name")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0011-union-discriminator")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0012-no-internal-paths")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0012-surface-boundaries")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0012-no-audience-extensions")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0013-no-legacy-version-header")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0013-dated-info-version")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0013-x-photon-versions-valid")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0013-photon-version-schema")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0013-operation-version-header")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0013-version-response-header")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0013-version-error-problems")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0013-webhook-api-version")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0014-no-internal-version-fields")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0014-no-expected-version-params")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0014-conditional-request-contract")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0014-etag-field-shape")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0015-no-unnamed-schemas")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0015-component-name")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0015-no-unresolved-references")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0016-platforms-valid")?.severity).toBe("error");
    expect(getRuleById("photon-ads/ads-0016-platforms-coverage")?.severity).toBe("error");
    expect(getRuleById("photon-ads/does-not-exist")).toBeUndefined();

    const recommended = getRecommendedRulesConfig();
    expect(recommended).toEqual({
      "photon-ads/ads-0001-resource-primary-id": "error",
      "photon-ads/ads-0001-path-param-naming": "error",
      "photon-ads/ads-0001-path-param-consistency": "error",
      "photon-ads/ads-0002-top-level-json-object": "error",
      "photon-ads/ads-0002-no-single-resource-wrapper": "error",
      "photon-ads/ads-0002-flat-creation-secret": "error",
      "photon-ads/ads-0003-idempotency-key-method": "error",
      "photon-ads/ads-0003-idempotency-key-optional": "error",
      "photon-ads/ads-0003-idempotency-key-name": "error",
      "photon-ads/ads-0003-idempotency-key-schema": "error",
      "photon-ads/ads-0003-idempotency-no-required-problem": "error",
      "photon-ads/ads-0003-idempotent-replayed-header": "error",
      "photon-ads/ads-0003-idempotency-problems": "error",
      "photon-ads/ads-0003-create-idempotency-key": "error",
      "photon-ads/ads-0004-operation-resource-shape": "error",
      "photon-ads/ads-0004-operation-status-invariants": "error",
      "photon-ads/ads-0004-accepted-operation-headers": "error",
      "photon-ads/ads-0004-accepted-location": "error",
      "photon-ads/ads-0004-operation-cancel-method": "error",
      "photon-ads/ads-0005-addressable-resource-read": "error",
      "photon-ads/ads-0005-standard-http-methods": "error",
      "photon-ads/ads-0005-standard-status-codes": "error",
      "photon-ads/ads-0005-url-path-naming": "error",
      "photon-ads/ads-0005-patch-merge-semantics": "error",
      "photon-ads/ads-0006-standard-pagination-params": "error",
      "photon-ads/ads-0006-page-size-bounds": "error",
      "photon-ads/ads-0006-pagination-response-shape": "error",
      "photon-ads/ads-0007-response-representation-consistency": "error",
      "photon-ads/ads-0007-collection-slice-subset": "error",
      "photon-ads/ads-0007-mutation-input-symmetry": "error",
      "photon-ads/ads-0007-resource-annotation-valid": "error",
      "photon-ads/ads-0007-derived-schema-compatibility": "error",
      "photon-ads/ads-0007-no-polymorphic-expand": "error",
      "photon-ads/ads-0007-canonical-resource-annotated": "error",
      "photon-ads/ads-0008-parameter-description": "error",
      "photon-ads/ads-0008-request-body-property-description": "error",
      "photon-ads/ads-0009-behavior-declared": "error",
      "photon-ads/ads-0009-mcp-extension": "error",
      "photon-ads/ads-0009-behavior-method": "error",
      "photon-ads/ads-0009-behavior-review": "error",
      "photon-ads/ads-0010-problem-reason": "error",
      "photon-ads/ads-0010-reason-shape": "error",
      "photon-ads/ads-0011-extension-name": "error",
      "photon-ads/ads-0011-union-discriminator": "error",
      "photon-ads/ads-0012-no-internal-paths": "error",
      "photon-ads/ads-0012-surface-boundaries": "error",
      "photon-ads/ads-0012-no-audience-extensions": "error",
      "photon-ads/ads-0013-no-legacy-version-header": "error",
      "photon-ads/ads-0013-dated-info-version": "error",
      "photon-ads/ads-0013-x-photon-versions-valid": "error",
      "photon-ads/ads-0013-photon-version-schema": "error",
      "photon-ads/ads-0013-operation-version-header": "error",
      "photon-ads/ads-0013-version-response-header": "error",
      "photon-ads/ads-0013-version-error-problems": "error",
      "photon-ads/ads-0013-webhook-api-version": "error",
      "photon-ads/ads-0014-no-internal-version-fields": "error",
      "photon-ads/ads-0014-no-expected-version-params": "error",
      "photon-ads/ads-0014-conditional-request-contract": "error",
      "photon-ads/ads-0014-etag-field-shape": "error",
      "photon-ads/ads-0015-no-unnamed-schemas": "error",
      "photon-ads/ads-0015-component-name": "error",
      "photon-ads/ads-0015-no-unresolved-references": "error",
      "photon-ads/ads-0016-platforms-valid": "error",
      "photon-ads/ads-0016-platforms-coverage": "error",
    });

    const ignoreEntry: AdsIgnoreEntry = {
      path: "/v1/projects/{projectId}",
      method: "get",
      schema: "LegacyProject",
      reason: "Legacy response shape",
    };
    const ruleOptions: AdsRuleOptions = { ignore: [ignoreEntry] };
    const ruleConfig: AdsRuleConfig = { severity: "error", ...ruleOptions };
    expect(ruleConfig).toEqual({
      severity: "error",
      ignore: [ignoreEntry],
    });

    const noInternalOptions: Ads0012NoInternalPathsOptions = {
      allowUndocumentedInternal: true,
      ignore: [ignoreEntry],
    };
    const surfaceOptions: Ads0012SurfaceBoundariesOptions = {
      apiOrigins: ["https://api.example.com"],
      dashboardOrigins: ["https://dashboard.example.com/api"],
      sessionSecuritySchemes: ["sessionCookie"],
      ignore: [ignoreEntry],
    };
    expect(noInternalOptions.allowUndocumentedInternal).toBe(true);
    expect(surfaceOptions.apiOrigins).toEqual(["https://api.example.com"]);

    const fromDefault = photonAdsPlugin();
    const fromFactory = createPhotonAdsPlugin();
    expect(fromDefault.id).toBe("photon-ads");
    expect(fromFactory.id).toBe("photon-ads");
    expect(fromDefault.configs?.recommended?.rules).toEqual(recommended);
    expect(Object.keys(fromDefault.rules.oas3).sort()).toEqual([
      "ads-0001-path-param-consistency",
      "ads-0001-path-param-naming",
      "ads-0001-resource-primary-id",
      "ads-0002-flat-creation-secret",
      "ads-0002-no-single-resource-wrapper",
      "ads-0002-top-level-json-object",
      "ads-0003-create-idempotency-key",
      "ads-0003-idempotency-key-method",
      "ads-0003-idempotency-key-name",
      "ads-0003-idempotency-key-optional",
      "ads-0003-idempotency-key-schema",
      "ads-0003-idempotency-no-required-problem",
      "ads-0003-idempotency-problems",
      "ads-0003-idempotent-replayed-header",
      "ads-0004-accepted-location",
      "ads-0004-accepted-operation-headers",
      "ads-0004-operation-cancel-method",
      "ads-0004-operation-resource-shape",
      "ads-0004-operation-status-invariants",
      "ads-0005-addressable-resource-read",
      "ads-0005-patch-merge-semantics",
      "ads-0005-standard-http-methods",
      "ads-0005-standard-status-codes",
      "ads-0005-url-path-naming",
      "ads-0006-page-size-bounds",
      "ads-0006-pagination-response-shape",
      "ads-0006-standard-pagination-params",
      "ads-0007-canonical-resource-annotated",
      "ads-0007-collection-slice-subset",
      "ads-0007-derived-schema-compatibility",
      "ads-0007-mutation-input-symmetry",
      "ads-0007-no-polymorphic-expand",
      "ads-0007-resource-annotation-valid",
      "ads-0007-response-representation-consistency",
      "ads-0008-parameter-description",
      "ads-0008-request-body-property-description",
      "ads-0009-behavior-declared",
      "ads-0009-behavior-method",
      "ads-0009-behavior-review",
      "ads-0009-mcp-extension",
      "ads-0010-problem-reason",
      "ads-0010-reason-shape",
      "ads-0011-extension-name",
      "ads-0011-union-discriminator",
      "ads-0012-no-audience-extensions",
      "ads-0012-no-internal-paths",
      "ads-0012-surface-boundaries",
      "ads-0013-dated-info-version",
      "ads-0013-no-legacy-version-header",
      "ads-0013-operation-version-header",
      "ads-0013-photon-version-schema",
      "ads-0013-version-error-problems",
      "ads-0013-version-response-header",
      "ads-0013-webhook-api-version",
      "ads-0013-x-photon-versions-valid",
      "ads-0014-conditional-request-contract",
      "ads-0014-etag-field-shape",
      "ads-0014-no-expected-version-params",
      "ads-0014-no-internal-version-fields",
      "ads-0015-component-name",
      "ads-0015-no-unnamed-schemas",
      "ads-0015-no-unresolved-references",
      "ads-0016-platforms-coverage",
      "ads-0016-platforms-valid",
    ]);
  });
});

describe("document profiles", () => {
  const recommended = getRecommendedRulesConfig();
  // `recommended` is pinned rule by rule above, so each map here is exact.
  const expected: Record<AdsDocumentProfile, Record<string, string>> = {
    service: recommended,
    "external-info": {
      ...recommended,
      "photon-ads/ads-0013-dated-info-version": "off",
      "photon-ads/ads-0013-x-photon-versions-valid": "off",
    },
    schemas: {
      ...recommended,
      "photon-ads/ads-0013-dated-info-version": "off",
      "photon-ads/ads-0013-x-photon-versions-valid": "off",
      "photon-ads/ads-0013-webhook-api-version": "off",
      "photon-ads/ads-0016-platforms-valid": "off",
    },
  };

  it("lists every profile", () => {
    expect(ADS_DOCUMENT_PROFILES).toEqual(["service", "external-info", "schemas"]);
  });

  it.each(ADS_DOCUMENT_PROFILES)("pins the rule map of %s", (profile) => {
    const rules = getRulesConfigForProfile(profile);
    expect(rules).toEqual(expected[profile]);
    expect(Object.keys(rules)).toHaveLength(64);
  });

  it("registers recommended and every profile as plugin configs", () => {
    expect(createPhotonAdsPlugin().configs).toEqual({
      recommended: { rules: recommended },
      service: { rules: expected.service },
      "external-info": { rules: expected["external-info"] },
      schemas: { rules: expected.schemas },
    });
  });

  it("returns a new map on every call", () => {
    getRulesConfigForProfile("service")["photon-ads/ads-0001-resource-primary-id"] = "off";
    expect(getRulesConfigForProfile("service")).toEqual(recommended);
    expect(getRecommendedRulesConfig()).toEqual(recommended);
  });
});
