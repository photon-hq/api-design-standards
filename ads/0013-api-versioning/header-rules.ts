import { createRootRule, EXACT_2XX_STATUS_RE } from "../../src/openapi-utils.js";
import { isRecord, resolveRecordWithLocation } from "../../src/schema-utils.js";
import type { RedoclyOas3Rule, RedoclyUserContext } from "../../src/types.js";
import {
  CANONICAL_VERSION_HEADER,
  CANONICAL_VERSION_HEADER_LOWER,
  collectVersionedOperations,
  extractBranchProblemCodes,
  flattenObjectBranches,
  isHeaderNamed,
  JSON_OR_PROBLEM_MEDIA_TYPE_RE,
  LEGACY_VERSION_HEADER_LOWER,
  operationLabel,
  type ResponseEntry,
  resolveOperationResponses,
} from "./helpers.js";

const PRE_SELECTION_VERSION_ERROR_CODES = new Set(["INVALID_API_VERSION", "RETIRED_API_VERSION"]);

function isPreSelectionVersionErrorOnly(response: ResponseEntry, ctx: RedoclyUserContext): boolean {
  const content = response.response.content;
  if (!isRecord(content)) {
    return false;
  }
  const branches = [];
  for (const [mediaType, media] of Object.entries(content)) {
    if (!isRecord(media) || !JSON_OR_PROBLEM_MEDIA_TYPE_RE.test(mediaType)) {
      continue;
    }
    branches.push(
      ...flattenObjectBranches(media.schema, ctx, response.location.source?.absoluteRef),
    );
  }
  if (branches.length === 0) {
    return false;
  }
  return branches.every((branch) => {
    const codes = extractBranchProblemCodes(branch, ctx);
    return codes.length > 0 && codes.every((code) => PRE_SELECTION_VERSION_ERROR_CODES.has(code));
  });
}

export const ads0013NoLegacyVersionHeader: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    for (const entry of collectVersionedOperations(root, ctx, ignoreMatcher)) {
      for (const param of entry.parameters) {
        if (isHeaderNamed(param, LEGACY_VERSION_HEADER_LOWER)) {
          reportOnce(
            "legacy-version-param",
            param.reportLocation,
            `${operationLabel(entry)} declares legacy header "${param.name}". Remove it and use "${CANONICAL_VERSION_HEADER}" instead (ADS-0013).`,
          );
        }
      }
      for (const response of resolveOperationResponses(entry, ctx)) {
        for (const header of response.headers) {
          if (header.name.trim().toLowerCase() === LEGACY_VERSION_HEADER_LOWER) {
            reportOnce(
              "legacy-version-response-header",
              header.reportLocation,
              `${operationLabel(entry)} ${response.status} response declares legacy header "${header.name}". Remove it and use "${CANONICAL_VERSION_HEADER}" instead (ADS-0013).`,
            );
          }
        }
      }
    }

    if (isRecord(root.components)) {
      const componentsLoc = ctx.location.child(["components"]);
      if (isRecord(root.components.parameters)) {
        for (const [key, rawParam] of Object.entries(root.components.parameters)) {
          const loc = componentsLoc.child(["parameters", key]);
          const resolved = resolveRecordWithLocation(ctx.resolve, rawParam, loc);
          if (
            resolved &&
            typeof resolved.node.name === "string" &&
            typeof resolved.node.in === "string" &&
            isHeaderNamed(
              { in: resolved.node.in, name: resolved.node.name },
              LEGACY_VERSION_HEADER_LOWER,
            )
          ) {
            reportOnce(
              "legacy-component-param",
              loc,
              `components.parameters.${key} declares legacy header "${resolved.node.name}". Remove it and use "${CANONICAL_VERSION_HEADER}" instead (ADS-0013).`,
            );
          }
        }
      }
      if (isRecord(root.components.headers)) {
        for (const [key] of Object.entries(root.components.headers)) {
          if (key.trim().toLowerCase() === LEGACY_VERSION_HEADER_LOWER) {
            reportOnce(
              "legacy-component-header",
              componentsLoc.child(["headers", key]),
              `components.headers.${key} declares legacy header "${key}". Remove it and use "${CANONICAL_VERSION_HEADER}" instead (ADS-0013).`,
            );
          }
        }
      }
    }
  },
  { requirePaths: false },
);

export const ads0013OperationVersionHeader: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    for (const entry of collectVersionedOperations(root, ctx, ignoreMatcher)) {
      if (entry.versionHeaders.length === 0) {
        if (entry.browserSessionOnly) {
          continue;
        }
        reportOnce(
          "missing-version-header-param",
          entry.reportAt(entry.location.key()),
          `${operationLabel(entry)} must declare a required "${CANONICAL_VERSION_HEADER}" header parameter (ADS-0013).`,
        );
        continue;
      }
      if (entry.versionHeaders.length > 1) {
        for (const duplicate of entry.versionHeaders.slice(1)) {
          reportOnce(
            "duplicate-version-header-param",
            duplicate.reportLocation,
            `${operationLabel(entry)} declares duplicate "${CANONICAL_VERSION_HEADER}" header parameters ("${duplicate.name}"). Declare exactly one canonical "${CANONICAL_VERSION_HEADER}" header parameter (ADS-0013).`,
          );
        }
      }
      for (const param of entry.versionHeaders) {
        if (param.name !== CANONICAL_VERSION_HEADER) {
          reportOnce(
            "non-canonical-version-header-name",
            param.reportLocation,
            `${operationLabel(entry)} declares version header "${param.name}". Use the exact canonical name "${CANONICAL_VERSION_HEADER}" (ADS-0013).`,
          );
        }
        if (param.node.required !== true) {
          reportOnce(
            "optional-version-header-param",
            param.reportLocation,
            `${operationLabel(entry)} declares "${CANONICAL_VERSION_HEADER}" without "required: true". Every versioned operation must require "${CANONICAL_VERSION_HEADER}" (ADS-0013).`,
          );
        }
      }
    }
  },
);

export const ads0013VersionResponseHeader: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    for (const entry of collectVersionedOperations(root, ctx, ignoreMatcher)) {
      if (entry.versionHeaders.length === 0) {
        continue;
      }
      for (const response of resolveOperationResponses(entry, ctx)) {
        const versionHeaders = response.headers.filter(
          (header) => header.name.trim().toLowerCase() === CANONICAL_VERSION_HEADER_LOWER,
        );
        const requiresEcho =
          EXACT_2XX_STATUS_RE.test(response.status) ||
          response.status.toUpperCase() === "2XX" ||
          response.status === "304";
        if (requiresEcho) {
          if (versionHeaders.length === 0) {
            reportOnce(
              `missing-response-version-header-${response.status}`,
              response.reportLocation,
              `${operationLabel(entry)} ${response.status} response must declare the "${CANONICAL_VERSION_HEADER}" response header (ADS-0013).`,
            );
            continue;
          }
          for (const header of versionHeaders) {
            if (header.name !== CANONICAL_VERSION_HEADER) {
              reportOnce(
                `non-canonical-response-version-header-${response.status}`,
                header.reportLocation,
                `${operationLabel(entry)} ${response.status} response declares header "${header.name}". Use the exact canonical name "${CANONICAL_VERSION_HEADER}" (ADS-0013).`,
              );
            }
          }
          continue;
        }

        if (versionHeaders.length > 0 && isPreSelectionVersionErrorOnly(response, ctx)) {
          for (const header of versionHeaders) {
            reportOnce(
              `forbidden-preselection-version-header-${response.status}`,
              header.reportLocation,
              `${operationLabel(entry)} ${response.status} response represents only pre-selection version errors (INVALID_API_VERSION / RETIRED_API_VERSION) and must not declare a "${CANONICAL_VERSION_HEADER}" response header (ADS-0013).`,
            );
          }
        }
      }
    }
  },
);
