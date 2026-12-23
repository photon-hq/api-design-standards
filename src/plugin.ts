import { ads0001Rules } from "../ads/0001-resource-identifiers/rules.js";
import { ads0002Rules } from "../ads/0002-top-level-json-response/rules.js";
import { ads0003Rules } from "../ads/0003-idempotency-key/rules.js";
import { ads0004Rules } from "../ads/0004-long-running-operations/rules.js";
import { ads0005Rules } from "../ads/0005-standard-resource-methods/rules.js";
import { ads0006Rules } from "../ads/0006-list-pagination/rules.js";
import { ads0007Rules } from "../ads/0007-resource-representation/rules.js";
import { ads0008Rules } from "../ads/0008-field-descriptions/rules.js";
import { ads0009Rules } from "../ads/0009-operation-behavior/rules.js";
import { ads0010Rules } from "../ads/0010-error-reasons/rules.js";
import { ads0011Rules } from "../ads/0011-specification-extensions/rules.js";
import { ads0012Rules } from "../ads/0012-api-surface-boundaries/rules.js";
import { ads0013Rules } from "../ads/0013-api-versioning/rules.js";
import { ads0014Rules } from "../ads/0014-optimistic-concurrency-and-version-hygiene/rules.js";
import { ads0015Rules } from "../ads/0015-named-schemas/rules.js";
import { ads0016Rules } from "../ads/0016-platform-capabilities/rules.js";
import {
  ADS_DOCUMENT_PROFILES,
  getRecommendedRulesConfig,
  getRulesConfigForProfile,
  PLUGIN_ID,
} from "./catalog.js";
import type { RedoclyPlugin } from "./types.js";

export function createPhotonAdsPlugin(): RedoclyPlugin {
  return {
    id: PLUGIN_ID,
    configs: {
      recommended: {
        rules: getRecommendedRulesConfig(),
      },
      ...Object.fromEntries(
        ADS_DOCUMENT_PROFILES.map((profile) => [
          profile,
          { rules: getRulesConfigForProfile(profile) },
        ]),
      ),
    },
    rules: {
      oas3: {
        ...ads0001Rules,
        ...ads0002Rules,
        ...ads0003Rules,
        ...ads0004Rules,
        ...ads0005Rules,
        ...ads0006Rules,
        ...ads0007Rules,
        ...ads0008Rules,
        ...ads0009Rules,
        ...ads0010Rules,
        ...ads0011Rules,
        ...ads0012Rules,
        ...ads0013Rules,
        ...ads0014Rules,
        ...ads0015Rules,
        ...ads0016Rules,
      },
    },
  };
}

export default function photonAdsPlugin(): RedoclyPlugin {
  return createPhotonAdsPlugin();
}
