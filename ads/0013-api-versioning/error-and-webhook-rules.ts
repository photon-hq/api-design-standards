import { HTTP_METHODS } from "../../src/ignore.js";
import {
  createRootRule,
  extractRequestBodyMediaSchemas,
  resolvePathItemWithLocation,
} from "../../src/openapi-utils.js";
import { isRecord, resolveRecordWithLocation, type UnknownRecord } from "../../src/schema-utils.js";
import type { RedoclyOas3Rule, RedoclyUserContext } from "../../src/types.js";
import {
  CANONICAL_VERSION_HEADER,
  CANONICAL_VERSION_HEADER_LOWER,
  checkPropertySingleDateSchema,
  checkSingleDateSchema,
  collectVersionedOperations,
  extractBranchProblemCodes,
  flattenObjectBranches,
  isHeaderNamed,
  isPropertyStringArraySchema,
  isValidCalendarDate,
  LEGACY_VERSION_HEADER_LOWER,
  operationLabel,
  PROBLEM_MEDIA_TYPE_RE,
  type ResponseEntry,
  resolveOperationResponses,
} from "./helpers.js";

interface ExpectedVersionProblem {
  readonly status: string;
  readonly code: string;
  readonly requiresSupportedVersions: boolean;
}

const EXPECTED_VERSION_PROBLEMS: readonly ExpectedVersionProblem[] = [
  { status: "400", code: "INVALID_API_VERSION", requiresSupportedVersions: true },
  { status: "410", code: "RETIRED_API_VERSION", requiresSupportedVersions: true },
  { status: "502", code: "UPSTREAM_FAILURE", requiresSupportedVersions: false },
];

function checkProblemResponse(
  response: ResponseEntry,
  expected: ExpectedVersionProblem,
  ctx: RedoclyUserContext,
): { readonly hasCode: boolean; readonly hasSupportedVersions: boolean } {
  const content = response.response.content;
  if (!isRecord(content)) {
    return { hasCode: false, hasSupportedVersions: false };
  }
  let hasCode = false;
  let hasSupportedVersions = false;

  for (const [mediaType, media] of Object.entries(content)) {
    if (!isRecord(media) || !PROBLEM_MEDIA_TYPE_RE.test(mediaType)) {
      continue;
    }
    const branches = flattenObjectBranches(
      media.schema,
      ctx,
      response.location.source?.absoluteRef,
    );
    for (const branch of branches) {
      const codes = extractBranchProblemCodes(branch, ctx);
      if (!codes.includes(expected.code)) {
        continue;
      }
      hasCode = true;
      if (!expected.requiresSupportedVersions) {
        hasSupportedVersions = true;
        continue;
      }
      const supportedProp = branch.properties.get("supportedVersions");
      if (
        branch.required.has("supportedVersions") &&
        supportedProp &&
        isPropertyStringArraySchema(supportedProp, ctx)
      ) {
        hasSupportedVersions = true;
      }
    }
  }
  return { hasCode, hasSupportedVersions };
}

export const ads0013VersionErrorProblems: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    for (const entry of collectVersionedOperations(root, ctx, ignoreMatcher)) {
      if (entry.versionHeaders.length === 0) {
        continue;
      }
      const responses = resolveOperationResponses(entry, ctx);
      const responsesLoc = entry.reportAt(entry.location.child(["responses"]));

      for (const expected of EXPECTED_VERSION_PROBLEMS) {
        const response = responses.find((candidate) => candidate.status === expected.status);
        if (!response) {
          reportOnce(
            `missing-version-error-status-${expected.status}`,
            responsesLoc,
            `${operationLabel(entry)} declares "${CANONICAL_VERSION_HEADER}" but documents no ${expected.status} response. Add a ${expected.status} application/problem+json response with code "${expected.code}"${expected.requiresSupportedVersions ? ' and "supportedVersions" (string array)' : ""} (ADS-0013).`,
          );
          continue;
        }
        const result = checkProblemResponse(response, expected, ctx);
        if (!result.hasCode) {
          reportOnce(
            `missing-version-error-code-${expected.status}-${expected.code}`,
            response.reportLocation,
            `${operationLabel(entry)} ${expected.status} response must document an application/problem+json schema with code "${expected.code}" (ADS-0013).`,
          );
        } else if (expected.requiresSupportedVersions && !result.hasSupportedVersions) {
          reportOnce(
            `missing-supported-versions-${expected.status}-${expected.code}`,
            response.reportLocation,
            `${operationLabel(entry)} ${expected.status} "${expected.code}" problem schema must declare "supportedVersions" as an array of strings (ADS-0013).`,
          );
        }
      }
    }
  },
);

function resolveExpectedDocumentVersion(
  root: UnknownRecord,
  ctx: RedoclyUserContext,
  ignoreMatcher: Parameters<typeof collectVersionedOperations>[2],
): string | undefined {
  const infoVersion = isRecord(root.info) ? root.info.version : undefined;
  if (isValidCalendarDate(infoVersion)) {
    return infoVersion;
  }
  for (const entry of collectVersionedOperations(root, ctx, ignoreMatcher)) {
    for (const param of entry.versionHeaders) {
      const check = checkSingleDateSchema(
        param.node.schema,
        ctx,
        param.resolvedLocation.source?.absoluteRef,
      );
      if (check.ok) {
        return check.date;
      }
    }
  }
  return undefined;
}

export const ads0013WebhookApiVersion: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    if (!isRecord(root.webhooks)) {
      return;
    }
    let expectedDate = resolveExpectedDocumentVersion(root, ctx, ignoreMatcher);

    for (const [webhookName, rawPathItem] of Object.entries(root.webhooks)) {
      const usageLocation = ctx.location.child(["webhooks", webhookName]);
      const resolvedItem = resolvePathItemWithLocation(
        ctx.resolve,
        webhookName,
        rawPathItem,
        usageLocation,
      );
      const { pathItem } = resolvedItem;
      if (!pathItem) {
        continue;
      }

      const checkParams = (rawParams: unknown, listLocation: typeof usageLocation): void => {
        if (!Array.isArray(rawParams)) {
          return;
        }
        for (const [index, rawParam] of rawParams.entries()) {
          const paramLoc = listLocation.child([index]);
          const resolved = resolveRecordWithLocation(ctx.resolve, rawParam, paramLoc);
          if (
            !resolved ||
            typeof resolved.node.name !== "string" ||
            typeof resolved.node.in !== "string"
          ) {
            continue;
          }
          const param = { in: resolved.node.in, name: resolved.node.name };
          if (
            isHeaderNamed(param, CANONICAL_VERSION_HEADER_LOWER) ||
            isHeaderNamed(param, LEGACY_VERSION_HEADER_LOWER)
          ) {
            reportOnce(
              `webhook-version-header-${webhookName}-${index}`,
              paramLoc,
              `Webhook "${webhookName}" must not declare a "${resolved.node.name}" HTTP header. Outbound webhooks carry "apiVersion" in the signed event payload (ADS-0013).`,
            );
          }
        }
      };

      checkParams(pathItem.parameters, resolvedItem.fieldLocation("parameters"));

      for (const method of HTTP_METHODS) {
        const operation = pathItem[method];
        if (!isRecord(operation)) {
          continue;
        }
        const opLocation = resolvedItem.operationLocation(method);
        checkParams(operation.parameters, opLocation.child(["parameters"]));

        for (const bodyEntry of extractRequestBodyMediaSchemas(
          operation,
          opLocation,
          ctx.resolve,
        )) {
          if (!bodyEntry.isJson) {
            continue;
          }
          const branches = flattenObjectBranches(
            bodyEntry.schema,
            ctx,
            bodyEntry.schemaLocation.source?.absoluteRef,
          );
          for (const branch of branches) {
            const apiVersionProp = branch.properties.get("apiVersion");
            if (!apiVersionProp) {
              continue;
            }
            const check = checkPropertySingleDateSchema(apiVersionProp, ctx);
            if (!check.ok) {
              reportOnce(
                `webhook-bad-api-version-${webhookName}-${method}`,
                bodyEntry.schemaLocation,
                `Webhook "${webhookName}" (${method.toUpperCase()}) payload "apiVersion" ${check.reason} (ADS-0013).`,
              );
              continue;
            }
            if (expectedDate === undefined) {
              expectedDate = check.date;
            } else if (check.date !== expectedDate) {
              reportOnce(
                `webhook-mismatch-api-version-${webhookName}-${method}`,
                bodyEntry.schemaLocation,
                `Webhook "${webhookName}" (${method.toUpperCase()}) payload constrains "apiVersion" to "${check.date}", which does not match document API version "${expectedDate}" (ADS-0013).`,
              );
            }
          }
        }
      }
    }
  },
  { requirePaths: false },
);
