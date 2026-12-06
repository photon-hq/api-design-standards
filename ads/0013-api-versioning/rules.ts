import type { AdsRuleMetadata, AdsStandardMetadata, RedoclyOas3Rule } from "../../src/types.js";
import { PLUGIN_ID } from "../0001-resource-identifiers/rules.js";
import {
  ads0013DatedInfoVersion,
  ads0013PhotonVersionSchema,
  ads0013XPhotonVersionsValid,
} from "./dated-document-rules.js";
import {
  ads0013VersionErrorProblems,
  ads0013WebhookApiVersion,
} from "./error-and-webhook-rules.js";
import {
  ads0013NoLegacyVersionHeader,
  ads0013OperationVersionHeader,
  ads0013VersionResponseHeader,
} from "./header-rules.js";

export { isValidCalendarDate } from "./helpers.js";
export {
  ads0013DatedInfoVersion,
  ads0013NoLegacyVersionHeader,
  ads0013OperationVersionHeader,
  ads0013PhotonVersionSchema,
  ads0013VersionErrorProblems,
  ads0013VersionResponseHeader,
  ads0013WebhookApiVersion,
  ads0013XPhotonVersionsValid,
};

const errorRule = (name: string, summary: string): AdsRuleMetadata => ({
  name,
  id: `${PLUGIN_ID}/${name}`,
  severity: "error",
  summary,
});

export const ADS_0013_METADATA: AdsStandardMetadata = {
  ads: "0013",
  slug: "ads-0013",
  folder: "0013-api-versioning",
  rules: [
    errorRule(
      "ads-0013-no-legacy-version-header",
      "Header parameters and response headers must not declare the legacy `X-Photon-Version` header (case-insensitive).",
    ),
    errorRule(
      "ads-0013-dated-info-version",
      "Dated service OpenAPI documents must set `info.version` to an exact valid `YYYY-MM-DD` calendar date.",
    ),
    errorRule(
      "ads-0013-x-photon-versions-valid",
      "Dated service OpenAPI documents must declare a valid, unique, ascending `x-photon-versions` array of active `{ version, lifecycle }` entries (`maintain`, `latest`, `preview`) in monotonic lifecycle order containing `info.version`.",
    ),
    errorRule(
      "ads-0013-photon-version-schema",
      "Every `Photon-Version` header parameter and response header must constrain its string schema to a single valid `YYYY-MM-DD` date, consistent across the document and matching `info.version` when `info.version` is a date.",
    ),
    errorRule(
      "ads-0013-operation-version-header",
      "Every non-ignored operation must declare exactly one `Photon-Version` header parameter with exact canonical casing and `required: true`.",
    ),
    errorRule(
      "ads-0013-version-response-header",
      "Every versioned operation must declare a `Photon-Version` response header on all `2xx` and `304` responses, and must not declare it on responses whose every problem branch is `INVALID_API_VERSION` or `RETIRED_API_VERSION`.",
    ),
    errorRule(
      "ads-0013-version-error-problems",
      "Every versioned operation must document `400` (`INVALID_API_VERSION` with `supportedVersions`), `410` (`RETIRED_API_VERSION` with `supportedVersions`), and `502` (`UPSTREAM_FAILURE`) `application/problem+json` responses.",
    ),
    errorRule(
      "ads-0013-webhook-api-version",
      "Root `webhooks` definitions must not declare `Photon-Version` or `X-Photon-Version` request headers, and payload `apiVersion` fields must constrain to the document's single `YYYY-MM-DD` API version.",
    ),
  ],
};

export const ads0013Rules: Record<string, RedoclyOas3Rule> = {
  "ads-0013-no-legacy-version-header": ads0013NoLegacyVersionHeader,
  "ads-0013-dated-info-version": ads0013DatedInfoVersion,
  "ads-0013-x-photon-versions-valid": ads0013XPhotonVersionsValid,
  "ads-0013-photon-version-schema": ads0013PhotonVersionSchema,
  "ads-0013-operation-version-header": ads0013OperationVersionHeader,
  "ads-0013-version-response-header": ads0013VersionResponseHeader,
  "ads-0013-version-error-problems": ads0013VersionErrorProblems,
  "ads-0013-webhook-api-version": ads0013WebhookApiVersion,
};
