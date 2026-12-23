import { ADS_0001_METADATA, PLUGIN_ID } from "../ads/0001-resource-identifiers/rules.js";
import { ADS_0002_METADATA } from "../ads/0002-top-level-json-response/rules.js";
import { ADS_0003_METADATA } from "../ads/0003-idempotency-key/rules.js";
import { ADS_0004_METADATA } from "../ads/0004-long-running-operations/rules.js";
import { ADS_0005_METADATA } from "../ads/0005-standard-resource-methods/rules.js";
import { ADS_0006_METADATA } from "../ads/0006-list-pagination/rules.js";
import { ADS_0007_METADATA } from "../ads/0007-resource-representation/rules.js";
import { ADS_0008_METADATA } from "../ads/0008-field-descriptions/rules.js";
import { ADS_0009_METADATA } from "../ads/0009-operation-behavior/rules.js";
import { ADS_0010_METADATA } from "../ads/0010-error-reasons/rules.js";
import { ADS_0011_METADATA } from "../ads/0011-specification-extensions/rules.js";
import { ADS_0012_METADATA } from "../ads/0012-api-surface-boundaries/rules.js";
import { ADS_0013_METADATA } from "../ads/0013-api-versioning/rules.js";
import { ADS_0014_METADATA } from "../ads/0014-optimistic-concurrency-and-version-hygiene/rules.js";
import { ADS_0015_METADATA } from "../ads/0015-named-schemas/rules.js";
import { ADS_0016_METADATA } from "../ads/0016-platform-capabilities/rules.js";
import type {
  AdsDocumentProfile,
  AdsRuleMetadata,
  AdsRuleSeverity,
  AdsStandardMetadata,
} from "./types.js";

export { PLUGIN_ID };

export const ADS_STANDARDS: readonly AdsStandardMetadata[] = [
  ADS_0001_METADATA,
  ADS_0002_METADATA,
  ADS_0003_METADATA,
  ADS_0004_METADATA,
  ADS_0005_METADATA,
  ADS_0006_METADATA,
  ADS_0007_METADATA,
  ADS_0008_METADATA,
  ADS_0009_METADATA,
  ADS_0010_METADATA,
  ADS_0011_METADATA,
  ADS_0012_METADATA,
  ADS_0013_METADATA,
  ADS_0014_METADATA,
  ADS_0015_METADATA,
  ADS_0016_METADATA,
];

export const ADS_RULES: readonly AdsRuleMetadata[] = ADS_STANDARDS.flatMap(
  (standard) => standard.rules,
);

export const ADS_DOCUMENT_PROFILES: readonly AdsDocumentProfile[] = [
  "service",
  "external-info",
  "schemas",
];

const SERVICE_INFO_RULE_IDS = [
  `${PLUGIN_ID}/ads-0013-dated-info-version`,
  `${PLUGIN_ID}/ads-0013-x-photon-versions-valid`,
];

/**
 * The rules each profile turns off, because the document cannot hold what they
 * check. A rule that finds nothing to check stays on, and so does a new rule.
 *
 * Without operations, `ads-0016-platforms-valid` reports every mark as
 * misplaced, and a schema carried as a webhook body so that lint reaches it is
 * not the event envelope that `ads-0013-webhook-api-version` checks.
 */
const PROFILE_RULES_OFF: Readonly<Record<AdsDocumentProfile, readonly string[]>> = {
  service: [],
  "external-info": SERVICE_INFO_RULE_IDS,
  schemas: [
    ...SERVICE_INFO_RULE_IDS,
    `${PLUGIN_ID}/ads-0013-webhook-api-version`,
    `${PLUGIN_ID}/ads-0016-platforms-valid`,
  ],
};

export function getStandardByNumber(ads: string): AdsStandardMetadata | undefined {
  return ADS_STANDARDS.find((standard) => standard.ads === ads);
}

export function getRuleById(ruleId: string): AdsRuleMetadata | undefined {
  return ADS_RULES.find((rule) => rule.id === ruleId);
}

export function getRecommendedRulesConfig(): Record<string, AdsRuleSeverity> {
  const config: Record<string, AdsRuleSeverity> = {};
  for (const rule of ADS_RULES) {
    config[rule.id] = rule.severity;
  }
  return config;
}

export function getRulesConfigForProfile(
  profile: AdsDocumentProfile,
): Record<string, AdsRuleSeverity> {
  const config = getRecommendedRulesConfig();
  for (const ruleId of PROFILE_RULES_OFF[profile]) {
    config[ruleId] = "off";
  }
  return config;
}
