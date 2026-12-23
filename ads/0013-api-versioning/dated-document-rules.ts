import { createRootRule } from "../../src/openapi-utils.js";
import { isRecord, resolveRecordWithLocation, type UnknownRecord } from "../../src/schema-utils.js";
import type { RedoclyLocation, RedoclyOas3Rule, RedoclyUserContext } from "../../src/types.js";
import {
  CANONICAL_VERSION_HEADER,
  CANONICAL_VERSION_HEADER_LOWER,
  checkSingleDateSchema,
  collectVersionedOperations,
  isBrowserSessionOnlyDocument,
  isHeaderNamed,
  isUndocumentedStubOnlyDocument,
  isValidCalendarDate,
  operationLabel,
  resolveOperationResponses,
} from "./helpers.js";

const ACTIVE_LIFECYCLES = new Set(["maintain", "latest", "preview"]);
const LIFECYCLE_RANK: Readonly<Record<string, number>> = {
  maintain: 0,
  latest: 1,
  preview: 2,
};

function hasNoDatedContract(root: UnknownRecord, ctx: RedoclyUserContext): boolean {
  return isBrowserSessionOnlyDocument(root, ctx) || isUndocumentedStubOnlyDocument(root, ctx);
}

export const ads0013DatedInfoVersion: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, reportOnce }) => {
    if (hasNoDatedContract(root, ctx)) {
      return;
    }
    const info = root.info;
    const infoLocation = ctx.location.child(["info"]);
    if (!isRecord(info) || typeof info.version !== "string") {
      reportOnce(
        "missing-info-version",
        infoLocation,
        'Dated service OpenAPI documents must set "info.version" to a valid YYYY-MM-DD calendar date (ADS-0013).',
      );
      return;
    }
    if (!isValidCalendarDate(info.version)) {
      reportOnce(
        "invalid-info-version",
        infoLocation.child(["version"]),
        `"info.version" is "${info.version}". Dated service OpenAPI documents must set "info.version" to an exact valid YYYY-MM-DD API version (ADS-0013).`,
      );
    }
  },
  { requirePaths: false },
);

export const ads0013XPhotonVersionsValid: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, reportOnce }) => {
    if (hasNoDatedContract(root, ctx)) {
      return;
    }
    const raw = root["x-photon-versions"];
    if (raw === undefined) {
      reportOnce(
        "missing-x-photon-versions",
        ctx.location,
        'Dated service OpenAPI documents must declare root "x-photon-versions" listing every active API version and its lifecycle (ADS-0013).',
      );
      return;
    }
    const extLocation = ctx.location.child(["x-photon-versions"]);
    if (!Array.isArray(raw) || raw.length === 0) {
      reportOnce(
        "empty-x-photon-versions",
        extLocation,
        '"x-photon-versions" must be a non-empty array of { version, lifecycle } entries (ADS-0013).',
      );
      return;
    }

    const seenVersions = new Set<string>();
    const validVersions: string[] = [];
    let previousVersion: string | undefined;
    let previousRank = -1;
    let latestCount = 0;
    let previewCount = 0;

    for (const [index, entry] of raw.entries()) {
      const entryLoc = extLocation.child([index]);
      if (!isRecord(entry)) {
        reportOnce(
          `entry-not-object-${index}`,
          entryLoc,
          `"x-photon-versions[${index}]" must be an object with "version" and "lifecycle" fields (ADS-0013).`,
        );
        continue;
      }

      const { version, lifecycle } = entry;
      if (!isValidCalendarDate(version)) {
        reportOnce(
          `entry-bad-version-${index}`,
          entryLoc.child(["version"]),
          `"x-photon-versions[${index}].version" must be a valid YYYY-MM-DD calendar date, got ${JSON.stringify(version)} (ADS-0013).`,
        );
      } else {
        if (seenVersions.has(version)) {
          reportOnce(
            `entry-dup-version-${index}`,
            entryLoc.child(["version"]),
            `"x-photon-versions" contains duplicate API version "${version}" (ADS-0013).`,
          );
        } else {
          seenVersions.add(version);
          validVersions.push(version);
        }
        if (previousVersion !== undefined && version < previousVersion) {
          reportOnce(
            `entry-order-${index}`,
            entryLoc.child(["version"]),
            `"x-photon-versions" must be sorted in ascending date order; "${version}" appears after "${previousVersion}" (ADS-0013).`,
          );
        }
        previousVersion = version;
      }

      if (typeof lifecycle !== "string" || !ACTIVE_LIFECYCLES.has(lifecycle)) {
        reportOnce(
          `entry-bad-lifecycle-${index}`,
          entryLoc.child(["lifecycle"]),
          `"x-photon-versions[${index}].lifecycle" must be "maintain", "latest", or "preview" (never "retired"), got ${JSON.stringify(lifecycle)} (ADS-0013).`,
        );
      } else {
        const rank = LIFECYCLE_RANK[lifecycle] ?? -1;
        if (rank < previousRank) {
          reportOnce(
            `entry-lifecycle-order-${index}`,
            entryLoc.child(["lifecycle"]),
            `"x-photon-versions[${index}].lifecycle" ("${lifecycle}") violates monotonic lifecycle order maintain -> latest -> preview (ADS-0013).`,
          );
        }
        previousRank = Math.max(previousRank, rank);
        if (lifecycle === "latest") {
          latestCount += 1;
          if (latestCount > 1) {
            reportOnce(
              `entry-multi-latest-${index}`,
              entryLoc.child(["lifecycle"]),
              '"x-photon-versions" must contain at most one "latest" API version (ADS-0013).',
            );
          }
        }
        if (lifecycle === "preview") {
          previewCount += 1;
          if (previewCount > 1) {
            reportOnce(
              `entry-multi-preview-${index}`,
              entryLoc.child(["lifecycle"]),
              '"x-photon-versions" must contain at most one "preview" API version (ADS-0013).',
            );
          }
        }
      }
    }

    const infoVersion = isRecord(root.info) ? root.info.version : undefined;
    if (isValidCalendarDate(infoVersion) && !validVersions.includes(infoVersion)) {
      reportOnce(
        "info-version-not-in-x-photon-versions",
        extLocation,
        `"x-photon-versions" must include the document's "info.version" ("${infoVersion}") (ADS-0013).`,
      );
    }
  },
  { requirePaths: false },
);

interface VersionHeaderUsage {
  readonly label: string;
  readonly schema: unknown;
  readonly from: string | undefined;
  readonly reportLocation: RedoclyLocation;
}

function collectDocumentVersionHeaderUsages(
  root: UnknownRecord,
  ctx: RedoclyUserContext,
  usages: VersionHeaderUsage[],
  ignoreMatcher: Parameters<typeof collectVersionedOperations>[2],
): void {
  for (const entry of collectVersionedOperations(root, ctx, ignoreMatcher)) {
    for (const param of entry.versionHeaders) {
      usages.push({
        label: `${operationLabel(entry)} "${param.name}" header parameter`,
        schema: param.node.schema,
        from: param.resolvedLocation.source?.absoluteRef,
        reportLocation: param.reportLocation,
      });
    }
    for (const response of resolveOperationResponses(entry, ctx)) {
      for (const header of response.headers) {
        if (header.name.trim().toLowerCase() !== CANONICAL_VERSION_HEADER_LOWER) {
          continue;
        }
        usages.push({
          label: `${operationLabel(entry)} ${response.status} response "${header.name}" header`,
          schema: header.node.schema,
          from: header.resolvedLocation.source?.absoluteRef,
          reportLocation: header.reportLocation,
        });
      }
    }
  }

  if (isRecord(root.components)) {
    const componentsLoc = ctx.location.child(["components"]);
    if (isRecord(root.components.parameters)) {
      for (const [paramKey, rawParam] of Object.entries(root.components.parameters)) {
        const loc = componentsLoc.child(["parameters", paramKey]);
        const resolved = resolveRecordWithLocation(ctx.resolve, rawParam, loc);
        if (
          resolved &&
          typeof resolved.node.name === "string" &&
          typeof resolved.node.in === "string" &&
          isHeaderNamed(
            { in: resolved.node.in, name: resolved.node.name },
            CANONICAL_VERSION_HEADER_LOWER,
          )
        ) {
          usages.push({
            label: `components.parameters.${paramKey} ("${resolved.node.name}")`,
            schema: resolved.node.schema,
            from: resolved.location.source?.absoluteRef,
            reportLocation: loc,
          });
        }
      }
    }
    if (isRecord(root.components.headers)) {
      for (const [headerKey, rawHeader] of Object.entries(root.components.headers)) {
        if (headerKey.trim().toLowerCase() !== CANONICAL_VERSION_HEADER_LOWER) {
          continue;
        }
        const loc = componentsLoc.child(["headers", headerKey]);
        const resolved = resolveRecordWithLocation(ctx.resolve, rawHeader, loc);
        if (resolved) {
          usages.push({
            label: `components.headers.${headerKey}`,
            schema: resolved.node.schema,
            from: resolved.location.source?.absoluteRef,
            reportLocation: loc,
          });
        }
      }
    }
  }
}

export const ads0013PhotonVersionSchema: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    const usages: VersionHeaderUsage[] = [];
    collectDocumentVersionHeaderUsages(root, ctx, usages, ignoreMatcher);

    const infoVersion = isRecord(root.info) ? root.info.version : undefined;
    const expectedInfoDate = isValidCalendarDate(infoVersion) ? infoVersion : undefined;
    let documentDate: string | undefined = expectedInfoDate;

    for (const usage of usages) {
      const check = checkSingleDateSchema(usage.schema, ctx, usage.from);
      if (!check.ok) {
        reportOnce(
          "invalid-version-schema",
          usage.reportLocation,
          `${usage.label} schema ${check.reason} (ADS-0013).`,
        );
        continue;
      }
      if (expectedInfoDate !== undefined && check.date !== expectedInfoDate) {
        reportOnce(
          "version-schema-info-mismatch",
          usage.reportLocation,
          `${usage.label} constrains "${CANONICAL_VERSION_HEADER}" to "${check.date}", which does not match document "info.version" "${expectedInfoDate}" (ADS-0013).`,
        );
        continue;
      }
      if (documentDate === undefined) {
        documentDate = check.date;
      } else if (check.date !== documentDate) {
        reportOnce(
          "version-schema-doc-mismatch",
          usage.reportLocation,
          `${usage.label} constrains "${CANONICAL_VERSION_HEADER}" to "${check.date}", conflicting with API version "${documentDate}" declared elsewhere in this document (ADS-0013).`,
        );
      }
    }
  },
  { requirePaths: false },
);
