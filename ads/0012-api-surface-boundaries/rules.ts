import { createRootRule, iterateRootPathItems } from "../../src/openapi-utils.js";
import { isParamSegment, splitPathSegments } from "../../src/resource-compat.js";
import type { AdsStandardMetadata, RedoclyOas3Rule } from "../../src/types.js";
import { PLUGIN_ID } from "../0001-resource-identifiers/rules.js";

export const ADS_0012_METADATA: AdsStandardMetadata = {
  ads: "0012",
  slug: "ads-0012",
  folder: "0012-api-surface-boundaries",
  rules: [
    {
      name: "ads-0012-no-internal-paths",
      id: `${PLUGIN_ID}/ads-0012-no-internal-paths`,
      severity: "error",
      summary:
        "Root paths in published public and dashboard OpenAPI specifications must not contain an exact static internal path segment (case-insensitive), including /v1/internal and /v1/internal/... routes.",
    },
  ],
};

const RESERVED_INTERNAL_SEGMENT = "internal";

export function isReservedInternalSegment(segment: string): boolean {
  if (isParamSegment(segment)) {
    return false;
  }
  return segment.toLowerCase() === RESERVED_INTERNAL_SEGMENT;
}

export function findInternalPathSegments(pathTemplate: string): string[] {
  const matches: string[] = [];
  for (const segment of splitPathSegments(pathTemplate)) {
    if (isReservedInternalSegment(segment)) {
      matches.push(segment);
    }
  }
  return matches;
}

export const ads0012NoInternalPaths: RedoclyOas3Rule = createRootRule((context) => {
  for (const entry of iterateRootPathItems(context.root, context.ctx)) {
    const [reservedSegment] = findInternalPathSegments(entry.pathTemplate);
    if (
      reservedSegment === undefined ||
      context.ignoreMatcher.areAllPathOperationsIgnored(entry.pathTemplate, entry.pathItem)
    ) {
      continue;
    }
    context.reportOnce(
      "internal-path-segment",
      entry.pathUsageLocation.key(),
      `Path "${entry.pathTemplate}" contains reserved static segment "${reservedSegment}". The "/v1/internal/" namespace and static "internal" path segments are reserved for non-public third-party integration callbacks and must not appear in published OpenAPI specifications (ADS-0012).`,
    );
  }
});

export const ads0012Rules: Record<string, RedoclyOas3Rule> = {
  "ads-0012-no-internal-paths": ads0012NoInternalPaths,
};
