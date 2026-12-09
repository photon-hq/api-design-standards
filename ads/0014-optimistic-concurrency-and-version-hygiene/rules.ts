import {
  extractPointerContext,
  HTTP_METHODS,
  type IgnoreMatchTarget,
  type RuleIgnoreMatcher,
} from "../../src/ignore.js";
import {
  createRootRule,
  extractRequestBodyMediaSchemas,
  isUndocumentedOperation,
  iterateRootPathItems,
  JSON_MEDIA_TYPE_RE,
} from "../../src/openapi-utils.js";
import {
  computeTypeConstraint,
  extractComponentSchemaName,
  formatTypeSummary,
  getRefIntermediateHops,
  isNonNullStringConstraint,
  isRecord,
  locationKey,
  propertyAllowsEmptyString,
  propertyTypeConstraint,
  resolveRecordWithLocation,
  safeResolveSchema,
  type TrackedProperty,
  type UnknownRecord,
} from "../../src/schema-utils.js";
import { collectFlattenedObjectVariants } from "../../src/schema-variants.js";
import type {
  AdsRuleMetadata,
  AdsStandardMetadata,
  RedoclyLocation,
  RedoclyOas3Rule,
  RedoclyUserContext,
} from "../../src/types.js";
import { PLUGIN_ID } from "../0001-resource-identifiers/rules.js";
import {
  CANONICAL_VERSION_HEADER_LOWER,
  collectVersionedOperations,
  extractBranchProblemCodes,
  flattenObjectBranches,
  isHeaderNamed,
  type OperationEntry,
  operationLabel,
  PROBLEM_MEDIA_TYPE_RE,
  type ResponseEntry,
  resolveOperationResponses,
} from "../0013-api-versioning/helpers.js";

const errorRule = (name: string, summary: string): AdsRuleMetadata => ({
  name,
  id: `${PLUGIN_ID}/${name}`,
  severity: "error",
  summary,
});

export const ADS_0014_METADATA: AdsStandardMetadata = {
  ads: "0014",
  slug: "ads-0014",
  folder: "0014-optimistic-concurrency-and-version-hygiene",
  rules: [
    errorRule(
      "ads-0014-no-internal-version-fields",
      "Public schemas and parameters must not expose internal implementation, packaging, or storage version fields (`version`, `packageVersion`, `contractsVersion`, `schemaVersion`, `dbVersion`, `rowVersion`, `migrationVersion`, `entitlementsVersion`, `resourceVersion`, `profileVersion`, `organizationVersion`, `entityVersion`, `recordVersion`, `stateVersion`, `configVersion`, `lockVersion`, or their `snake_case` equivalents).",
    ),
    errorRule(
      "ads-0014-no-expected-version-params",
      "Parameters and request schemas must not accept ad-hoc `expectedVersion` or `expected*Version` concurrency tokens; use HTTP `If-Match` or a per-item `etag` field instead.",
    ),
    errorRule(
      "ads-0014-conditional-request-contract",
      "Operations declaring `If-Match` or `ETag` must use exact canonical header casing and non-nullable string schemas, document `412` (`PRECONDITION_FAILED`) and—when `If-Match` is required—`428` (`PRECONDITION_REQUIRED`) problem responses, and expose a canonical `ETag` header on `200`/`201` JSON responses and the same path's `GET` `200` response.",
    ),
    errorRule(
      "ads-0014-etag-field-shape",
      "Schema properties representing an entity tag must be named exactly `etag` (lowercase) and use a non-nullable `type: string` schema with `minLength: 1` when no `enum` or `const` is declared.",
    ),
  ],
};

const FORBIDDEN_INTERNAL_VERSION_NAMES: ReadonlySet<string> = new Set([
  "version",
  "packageversion",
  "contractsversion",
  "schemaversion",
  "dbversion",
  "rowversion",
  "migrationversion",
  "entitlementsversion",
  "resourceversion",
  "profileversion",
  "organizationversion",
  "entityversion",
  "recordversion",
  "stateversion",
  "configversion",
  "lockversion",
]);

const EXPECTED_VERSION_CAMEL_RE = /^[Ee]xpected(?:[A-Z][A-Za-z0-9]*)?Version$/;
const EXPECTED_VERSION_SNAKE_RE = /^expected(?:_[a-z0-9]+)*_version$/i;
const EXPECTED_VERSION_KEBAB_RE = /^expected(?:-[a-z0-9]+)*-version$/i;
const ETAG_FIELD_RE = /^e[_-]?tag$/i;

const IF_MATCH_CANONICAL = "If-Match";
const IF_MATCH_LOWER = "if-match";
const ETAG_CANONICAL = "ETag";
const ETAG_LOWER = "etag";
const PRECONDITION_FAILED_CODE = "PRECONDITION_FAILED";
const PRECONDITION_REQUIRED_CODE = "PRECONDITION_REQUIRED";

const SINGLE_SUBSCHEMA_KEYS = ["contains", "not", "if", "then", "else"] as const;
const COMBINATOR_KEYS = ["allOf", "oneOf", "anyOf"] as const;
const SCHEMA_MAP_KEYS = ["patternProperties", "dependentSchemas", "$defs", "definitions"] as const;

export function isForbiddenInternalVersionName(name: string): boolean {
  const normalized = name.trim().replaceAll(/[_-]/g, "").toLowerCase();
  return FORBIDDEN_INTERNAL_VERSION_NAMES.has(normalized);
}

export function isExpectedVersionName(name: string): boolean {
  const trimmed = name.trim();
  return (
    EXPECTED_VERSION_CAMEL_RE.test(trimmed) ||
    EXPECTED_VERSION_SNAKE_RE.test(trimmed) ||
    EXPECTED_VERSION_KEBAB_RE.test(trimmed)
  );
}

export function isEtagFieldName(name: string): boolean {
  return ETAG_FIELD_RE.test(name.trim());
}

interface SchemaRootEntry {
  readonly schema: unknown;
  readonly location: RedoclyLocation;
}

interface SchemaContext {
  readonly path?: string;
  readonly method?: string;
  readonly schema?: string;
}

interface ComponentSchemaVisibility {
  readonly syntheticSchemas: Set<string>;
  readonly documentedSchemas: Set<string>;
  readonly ignoredOpSchemas: Set<string>;
  readonly visitedActiveSchemas: Set<string>;
}

interface BaseWalkEnv {
  readonly ctx: RedoclyUserContext;
  readonly ignoreMatcher: RuleIgnoreMatcher;
  readonly visibility: ComponentSchemaVisibility;
  readonly visited: Set<string>;
}

interface PropertyWalkEnv extends BaseWalkEnv {
  readonly onProperty: (propName: string, propLocation: RedoclyLocation) => void;
}

interface EtagWalkEnv extends BaseWalkEnv {
  readonly onEtagProperty: (
    propName: string,
    prop: TrackedProperty,
    fallbackLoc: RedoclyLocation,
  ) => void;
}

function buildIgnoreTarget(context: SchemaContext, schemaOverride?: string): IgnoreMatchTarget {
  const schema = schemaOverride ?? context.schema;
  return {
    ...(context.path !== undefined ? { path: context.path } : {}),
    ...(context.method !== undefined ? { method: context.method } : {}),
    ...(schema !== undefined ? { schema } : {}),
  };
}

function contextKey(context: SchemaContext, ignoreMatcher: RuleIgnoreMatcher): string {
  if (ignoreMatcher.entries.length === 0) {
    return "";
  }
  return `${context.path ?? ""}|${context.method ?? ""}|${context.schema ?? ""}`;
}

function forEachContainerSubschema(
  node: UnknownRecord,
  nodeLoc: RedoclyLocation | undefined,
  visit: (subSchema: unknown, subLocation: RedoclyLocation | undefined) => void,
): void {
  if (isRecord(node.additionalProperties)) {
    visit(node.additionalProperties, nodeLoc?.child(["additionalProperties"]));
  }
  if (Array.isArray(node.items)) {
    for (const [index, item] of node.items.entries()) {
      visit(item, nodeLoc?.child(["items", index]));
    }
  } else if (isRecord(node.items)) {
    visit(node.items, nodeLoc?.child(["items"]));
  }
  if (Array.isArray(node.prefixItems)) {
    for (const [index, item] of node.prefixItems.entries()) {
      visit(item, nodeLoc?.child(["prefixItems", index]));
    }
  }
  for (const key of SINGLE_SUBSCHEMA_KEYS) {
    if (isRecord(node[key])) {
      visit(node[key], nodeLoc?.child([key]));
    }
  }
  for (const key of SCHEMA_MAP_KEYS) {
    const map = node[key];
    if (isRecord(map)) {
      for (const [entryKey, sub] of Object.entries(map)) {
        visit(sub, nodeLoc?.child([key, entryKey]));
      }
    }
  }
}

function collectRawParameterSchemas(
  rawParams: unknown,
  listLocation: RedoclyLocation,
  ctx: RedoclyUserContext,
  out: SchemaRootEntry[],
): void {
  if (!Array.isArray(rawParams)) {
    return;
  }
  for (const [index, rawParam] of rawParams.entries()) {
    const resolved = resolveRecordWithLocation(ctx.resolve, rawParam, listLocation.child([index]));
    if (!resolved) {
      continue;
    }
    if (resolved.node.schema !== undefined) {
      out.push({ schema: resolved.node.schema, location: resolved.location.child(["schema"]) });
    }
    if (isRecord(resolved.node.content)) {
      for (const [mediaType, media] of Object.entries(resolved.node.content)) {
        if (isRecord(media) && media.schema !== undefined) {
          out.push({
            schema: media.schema,
            location: resolved.location.child(["content", mediaType, "schema"]),
          });
        }
      }
    }
  }
}

function collectResponseSchemasFromRaw(
  rawResponses: unknown,
  responsesLocation: RedoclyLocation,
  ctx: RedoclyUserContext,
  out: SchemaRootEntry[],
): void {
  if (!isRecord(rawResponses)) {
    return;
  }
  for (const [status, rawResponse] of Object.entries(rawResponses)) {
    const usageLoc = responsesLocation.child([status]);
    const resolved = resolveRecordWithLocation(ctx.resolve, rawResponse, usageLoc);
    if (!resolved) {
      continue;
    }
    const sources: ReadonlyArray<readonly [unknown, RedoclyLocation]> = resolved.resolvedFromRef
      ? [
          [resolved.node, resolved.location],
          [rawResponse, usageLoc],
        ]
      : [[resolved.node, resolved.location]];
    for (const [node, baseLoc] of sources) {
      if (!isRecord(node)) {
        continue;
      }
      if (isRecord(node.content)) {
        for (const [mediaType, media] of Object.entries(node.content)) {
          if (isRecord(media) && media.schema !== undefined) {
            out.push({
              schema: media.schema,
              location: baseLoc.child(["content", mediaType, "schema"]),
            });
          }
        }
      }
      if (isRecord(node.headers)) {
        for (const [headerName, rawHeader] of Object.entries(node.headers)) {
          const headerLoc = baseLoc.child(["headers", headerName]);
          const resolvedHeader = resolveRecordWithLocation(ctx.resolve, rawHeader, headerLoc);
          if (resolvedHeader && resolvedHeader.node.schema !== undefined) {
            out.push({
              schema: resolvedHeader.node.schema,
              location: resolvedHeader.location.child(["schema"]),
            });
          }
        }
      }
    }
  }
}

function collectOperationSchemaRoots(
  pathItem: UnknownRecord,
  pathParamsLocation: RedoclyLocation,
  operation: UnknownRecord,
  operationLocation: RedoclyLocation,
  ctx: RedoclyUserContext,
  includeResponses: boolean,
): SchemaRootEntry[] {
  const roots: SchemaRootEntry[] = [];
  collectRawParameterSchemas(pathItem.parameters, pathParamsLocation, ctx, roots);
  collectRawParameterSchemas(
    operation.parameters,
    operationLocation.child(["parameters"]),
    ctx,
    roots,
  );
  for (const bodyEntry of extractRequestBodyMediaSchemas(
    operation,
    operationLocation,
    ctx.resolve,
  )) {
    if (bodyEntry.schema !== undefined) {
      roots.push({ schema: bodyEntry.schema, location: bodyEntry.schemaLocation });
    }
  }
  if (includeResponses) {
    collectResponseSchemasFromRaw(
      operation.responses,
      operationLocation.child(["responses"]),
      ctx,
      roots,
    );
  }
  return roots;
}

function collectReachableSchemaNames(
  schema: unknown,
  ctx: RedoclyUserContext,
  from: string | undefined,
  out: Set<string>,
  seen: Set<unknown>,
): void {
  if (!isRecord(schema) || seen.has(schema)) {
    return;
  }
  seen.add(schema);

  if (typeof schema.$ref === "string") {
    const resolved = safeResolveSchema(ctx.resolve, schema, from);
    const compName = extractComponentSchemaName(resolved?.location?.pointer ?? schema.$ref, {
      decodeUri: true,
    });
    if (compName) {
      out.add(compName);
    }
    if (resolved) {
      for (const hop of getRefIntermediateHops(schema, resolved, { reverse: false })) {
        const hopName = extractComponentSchemaName(hop.location?.pointer, { decodeUri: true });
        if (hopName) {
          out.add(hopName);
        }
        collectReachableSchemaNames(
          hop.node,
          ctx,
          hop.location?.source?.absoluteRef ?? from,
          out,
          seen,
        );
      }
      collectReachableSchemaNames(
        resolved.node,
        ctx,
        resolved.location?.source?.absoluteRef ?? from,
        out,
        seen,
      );
    }
  }

  if (isRecord(schema.properties)) {
    for (const sub of Object.values(schema.properties)) {
      collectReachableSchemaNames(sub, ctx, from, out, seen);
    }
  }
  forEachContainerSubschema(schema, undefined, (sub) => {
    collectReachableSchemaNames(sub, ctx, from, out, seen);
  });
  for (const key of COMBINATOR_KEYS) {
    const list = schema[key];
    if (Array.isArray(list)) {
      for (const sub of list) {
        collectReachableSchemaNames(sub, ctx, from, out, seen);
      }
    }
  }
}

function buildComponentSchemaVisibility(
  root: UnknownRecord,
  ctx: RedoclyUserContext,
  ignoreMatcher: RuleIgnoreMatcher,
  includeResponsesForIgnores: boolean,
): ComponentSchemaVisibility {
  const syntheticSchemas = new Set<string>();
  const documentedSchemas = new Set<string>();
  const ignoredOpSchemas = new Set<string>();
  const visitedActiveSchemas = new Set<string>();

  const syntheticSeen = new Set<unknown>();
  const documentedSeen = new Set<unknown>();
  const ignoredSeen = new Set<unknown>();

  for (const pathEntry of iterateRootPathItems(root, ctx, { skipSyntheticInternal: false })) {
    const { pathItem, pathTemplate } = pathEntry;
    if (!pathItem) {
      continue;
    }
    const pathParamsLoc = pathEntry.fieldLocation("parameters");
    for (const method of HTTP_METHODS) {
      const operation = pathItem[method];
      if (!isRecord(operation)) {
        continue;
      }
      const opLoc = pathEntry.operationLocation(method);
      const allRoots = collectOperationSchemaRoots(
        pathItem,
        pathParamsLoc,
        operation,
        opLoc,
        ctx,
        true,
      );
      if (isUndocumentedOperation(operation)) {
        for (const entry of allRoots) {
          collectReachableSchemaNames(
            entry.schema,
            ctx,
            entry.location.source?.absoluteRef,
            syntheticSchemas,
            syntheticSeen,
          );
        }
        continue;
      }

      for (const entry of allRoots) {
        collectReachableSchemaNames(
          entry.schema,
          ctx,
          entry.location.source?.absoluteRef,
          documentedSchemas,
          documentedSeen,
        );
      }

      if (ignoreMatcher.isIgnored({ path: pathTemplate, method })) {
        const scopedRoots = includeResponsesForIgnores
          ? allRoots
          : collectOperationSchemaRoots(pathItem, pathParamsLoc, operation, opLoc, ctx, false);
        for (const entry of scopedRoots) {
          collectReachableSchemaNames(
            entry.schema,
            ctx,
            entry.location.source?.absoluteRef,
            ignoredOpSchemas,
            ignoredSeen,
          );
        }
      }
    }
  }

  return { syntheticSchemas, documentedSchemas, ignoredOpSchemas, visitedActiveSchemas };
}

function shouldSkipComponentSchema(
  schemaName: string,
  ignoreMatcher: RuleIgnoreMatcher,
  visibility: ComponentSchemaVisibility,
): boolean {
  if (ignoreMatcher.isIgnored({ schema: schemaName })) {
    return true;
  }
  if (
    visibility.syntheticSchemas.has(schemaName) &&
    !visibility.documentedSchemas.has(schemaName)
  ) {
    return true;
  }
  return (
    visibility.ignoredOpSchemas.has(schemaName) && !visibility.visitedActiveSchemas.has(schemaName)
  );
}

function iterateDocumentSchemaRoots(
  root: UnknownRecord,
  ctx: RedoclyUserContext,
  ignoreMatcher: RuleIgnoreMatcher,
  includeResponses: boolean,
  visitRoot: (
    entry: SchemaRootEntry,
    context: SchemaContext,
    visibility: ComponentSchemaVisibility,
  ) => void,
): void {
  const visibility = buildComponentSchemaVisibility(root, ctx, ignoreMatcher, includeResponses);

  for (const pathEntry of iterateRootPathItems(root, ctx)) {
    const { pathItem, pathTemplate } = pathEntry;
    if (!pathItem) {
      continue;
    }
    const pathParamsLoc = pathEntry.fieldLocation("parameters");
    for (const method of HTTP_METHODS) {
      const operation = pathItem[method];
      if (!isRecord(operation) || isUndocumentedOperation(operation)) {
        continue;
      }
      if (ignoreMatcher.isIgnored({ path: pathTemplate, method })) {
        continue;
      }
      const context: SchemaContext = { path: pathTemplate, method };
      const roots = collectOperationSchemaRoots(
        pathItem,
        pathParamsLoc,
        operation,
        pathEntry.operationLocation(method),
        ctx,
        includeResponses,
      );
      for (const entry of roots) {
        visitRoot(entry, context, visibility);
      }
    }
  }

  const componentSchemas =
    isRecord(root.components) && isRecord(root.components.schemas) ? root.components.schemas : null;
  if (!componentSchemas) {
    return;
  }
  const schemasBaseLoc = ctx.location.child(["components", "schemas"]);
  for (const [schemaName, schemaNode] of Object.entries(componentSchemas)) {
    if (shouldSkipComponentSchema(schemaName, ignoreMatcher, visibility)) {
      continue;
    }
    visitRoot(
      { schema: schemaNode, location: schemasBaseLoc.child([schemaName]) },
      { schema: schemaName },
      visibility,
    );
  }
}

function walkSchemaPropertyNames(
  schema: unknown,
  location: RedoclyLocation,
  from: string | undefined,
  context: SchemaContext,
  env: PropertyWalkEnv,
): void {
  if (!isRecord(schema)) {
    return;
  }
  const visitKey = `${locationKey(location)}::${contextKey(context, env.ignoreMatcher)}`;
  if (env.visited.has(visitKey)) {
    return;
  }
  env.visited.add(visitKey);

  if (typeof schema.$ref === "string") {
    const resolved = safeResolveSchema(env.ctx.resolve, schema, from);
    const compName = extractComponentSchemaName(resolved?.location?.pointer ?? schema.$ref, {
      decodeUri: true,
    });
    if (compName) {
      if (env.ignoreMatcher.isIgnored(buildIgnoreTarget(context, compName))) {
        env.visibility.ignoredOpSchemas.add(compName);
      } else {
        env.visibility.visitedActiveSchemas.add(compName);
        if (resolved) {
          for (const hop of getRefIntermediateHops(schema, resolved, { reverse: false })) {
            const hopName = extractComponentSchemaName(hop.location?.pointer, { decodeUri: true });
            if (hopName && env.ignoreMatcher.isIgnored(buildIgnoreTarget(context, hopName))) {
              env.visibility.ignoredOpSchemas.add(hopName);
              continue;
            }
            const hopContext: SchemaContext = hopName ? { ...context, schema: hopName } : context;
            walkSchemaPropertyNames(
              hop.node,
              hop.location ?? location,
              hop.location?.source?.absoluteRef ?? from,
              hopContext,
              env,
            );
          }
          walkSchemaPropertyNames(
            resolved.node,
            resolved.location ?? location,
            resolved.location?.source?.absoluteRef ?? from,
            { ...context, schema: compName },
            env,
          );
        }
      }
    } else if (resolved) {
      walkSchemaPropertyNames(
        resolved.node,
        resolved.location ?? location,
        resolved.location?.source?.absoluteRef ?? from,
        context,
        env,
      );
    }
  }

  if (isRecord(schema.properties)) {
    for (const [propName, propSchema] of Object.entries(schema.properties)) {
      const propLoc = location.child(["properties", propName]);
      env.onProperty(propName, propLoc);
      walkSchemaPropertyNames(propSchema, propLoc, from, context, env);
    }
  }

  forEachContainerSubschema(schema, location, (sub, subLoc) => {
    walkSchemaPropertyNames(sub, subLoc ?? location, from, context, env);
  });

  for (const key of COMBINATOR_KEYS) {
    const branches = schema[key];
    if (Array.isArray(branches)) {
      for (const [index, branch] of branches.entries()) {
        walkSchemaPropertyNames(branch, location.child([key, index]), from, context, env);
      }
    }
  }
}

const ads0014NoInternalVersionFields: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    for (const entry of collectVersionedOperations(root, ctx, ignoreMatcher)) {
      for (const param of entry.parameters) {
        if (isHeaderNamed(param, CANONICAL_VERSION_HEADER_LOWER)) {
          continue;
        }
        if (isForbiddenInternalVersionName(param.name)) {
          reportOnce(
            `internal-version-param-${param.in}-${param.name}`,
            param.reportLocation,
            `${operationLabel(entry)} declares ${param.in} parameter "${param.name}". Public APIs must not expose internal implementation, packaging, or storage version fields; use "Photon-Version" for API versioning (ADS-0013) or HTTP "If-Match" / "ETag" for optimistic concurrency (ADS-0014).`,
          );
        }
      }
      for (const response of resolveOperationResponses(entry, ctx)) {
        for (const header of response.headers) {
          if (header.name.trim().toLowerCase() === CANONICAL_VERSION_HEADER_LOWER) {
            continue;
          }
          if (isForbiddenInternalVersionName(header.name)) {
            reportOnce(
              `internal-version-response-header-${response.status}-${header.name}`,
              header.reportLocation,
              `${operationLabel(entry)} ${response.status} response declares header "${header.name}". Public APIs must not expose internal implementation, packaging, or storage version headers; use "Photon-Version" (ADS-0013) or "ETag" (ADS-0014).`,
            );
          }
        }
      }
    }

    const visited = new Set<string>();
    iterateDocumentSchemaRoots(root, ctx, ignoreMatcher, true, (entry, context, visibility) => {
      walkSchemaPropertyNames(
        entry.schema,
        entry.location,
        entry.location.source?.absoluteRef,
        context,
        {
          ctx,
          ignoreMatcher,
          visibility,
          visited,
          onProperty: (propName, propLoc) => {
            if (isForbiddenInternalVersionName(propName)) {
              reportOnce(
                `internal-version-prop-${propName}`,
                propLoc.key(),
                `Schema property "${propName}" exposes an internal implementation, packaging, or storage version. Remove it or use "ETag"/"If-Match" (or per-item "etag") for optimistic concurrency and "apiVersion" for API versioning (ADS-0014).`,
              );
            }
          },
        },
      );
    });
  },
  { requirePaths: false },
);

const ads0014NoExpectedVersionParams: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    for (const entry of collectVersionedOperations(root, ctx, ignoreMatcher)) {
      for (const param of entry.parameters) {
        if (isExpectedVersionName(param.name)) {
          reportOnce(
            `expected-version-param-${param.in}-${param.name}`,
            param.reportLocation,
            `${operationLabel(entry)} declares ${param.in} parameter "${param.name}". Do not pass ad-hoc expected-version concurrency tokens; use the HTTP "If-Match" request header (or a per-item "etag" property for batch payloads) instead (ADS-0014).`,
          );
        }
      }
    }

    const visited = new Set<string>();
    iterateDocumentSchemaRoots(root, ctx, ignoreMatcher, false, (entry, context, visibility) => {
      walkSchemaPropertyNames(
        entry.schema,
        entry.location,
        entry.location.source?.absoluteRef,
        context,
        {
          ctx,
          ignoreMatcher,
          visibility,
          visited,
          onProperty: (propName, propLoc) => {
            if (isExpectedVersionName(propName)) {
              reportOnce(
                `expected-version-prop-${propName}`,
                propLoc.key(),
                `Schema property "${propName}" uses an ad-hoc expected-version concurrency field. Use the HTTP "If-Match" request header for single-resource mutations or an opaque lowercase "etag" property for batch payloads instead (ADS-0014).`,
              );
            }
          },
        },
      );
    });
  },
  { requirePaths: false },
);

function checkNonNullableStringSchema(
  schema: unknown,
  ctx: RedoclyUserContext,
  from: string | undefined,
): { readonly ok: boolean; readonly summary: string } {
  if (!isRecord(schema) && typeof schema !== "boolean") {
    return { ok: false, summary: "missing" };
  }
  const constraint = computeTypeConstraint(schema, ctx.resolve, from);
  return {
    ok: isNonNullStringConstraint(constraint),
    summary: formatTypeSummary(constraint.allowed),
  };
}

function responseHasProblemCode(
  response: ResponseEntry,
  expectedCode: string,
  ctx: RedoclyUserContext,
): boolean {
  const content = response.response.content;
  if (!isRecord(content)) {
    return false;
  }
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
      if (extractBranchProblemCodes(branch, ctx).includes(expectedCode)) {
        return true;
      }
    }
  }
  return false;
}

function responseHasJsonContent(response: ResponseEntry): boolean {
  const content = response.response.content;
  if (!isRecord(content)) {
    return false;
  }
  return Object.keys(content).some((mediaType) => JSON_MEDIA_TYPE_RE.test(mediaType));
}

function hasEtagHeader(response: ResponseEntry): boolean {
  return response.headers.some((header) => header.name.trim().toLowerCase() === ETAG_LOWER);
}

const ads0014ConditionalRequestContract: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    const operations = collectVersionedOperations(root, ctx, ignoreMatcher);
    const getOpByPath = new Map<string, OperationEntry>();
    for (const entry of operations) {
      if (entry.method === "get") {
        getOpByPath.set(entry.pathTemplate, entry);
      }
    }

    for (const entry of operations) {
      const responses = resolveOperationResponses(entry, ctx);

      for (const response of responses) {
        for (const header of response.headers) {
          if (header.name.trim().toLowerCase() !== ETAG_LOWER) {
            continue;
          }
          if (header.name !== ETAG_CANONICAL) {
            reportOnce(
              `etag-header-casing-${response.status}-${header.name}`,
              header.reportLocation,
              `${operationLabel(entry)} ${response.status} response declares header "${header.name}". Use the exact canonical name "${ETAG_CANONICAL}" (ADS-0014).`,
            );
          }
          const schemaCheck = checkNonNullableStringSchema(
            header.node.schema,
            ctx,
            header.resolvedLocation.source?.absoluteRef,
          );
          if (!schemaCheck.ok) {
            reportOnce(
              `etag-header-schema-${response.status}-${header.name}`,
              header.reportLocation,
              `${operationLabel(entry)} ${response.status} response header "${header.name}" has schema type "${schemaCheck.summary}". "${ETAG_CANONICAL}" must use a non-nullable string schema (type: string) (ADS-0014).`,
            );
          }
        }
      }

      const ifMatchParams = entry.parameters.filter((param) =>
        isHeaderNamed(param, IF_MATCH_LOWER),
      );
      if (ifMatchParams.length === 0) {
        continue;
      }

      for (const param of ifMatchParams) {
        if (param.name !== IF_MATCH_CANONICAL) {
          reportOnce(
            `if-match-casing-${param.name}`,
            param.reportLocation,
            `${operationLabel(entry)} declares header parameter "${param.name}". Use the exact canonical name "${IF_MATCH_CANONICAL}" (ADS-0014).`,
          );
        }
        const schemaCheck = checkNonNullableStringSchema(
          param.node.schema,
          ctx,
          param.resolvedLocation.source?.absoluteRef,
        );
        if (!schemaCheck.ok) {
          reportOnce(
            `if-match-schema-${param.name}`,
            param.reportLocation,
            `${operationLabel(entry)} header parameter "${param.name}" has schema type "${schemaCheck.summary}". "${IF_MATCH_CANONICAL}" must use a non-nullable string schema (type: string) (ADS-0014).`,
          );
        }
      }

      const resp412 = responses.find((response) => response.status === "412");
      if (!resp412) {
        reportOnce(
          "missing-412-response",
          entry.reportAt(entry.location.child(["responses"])),
          `${operationLabel(entry)} accepts "${IF_MATCH_CANONICAL}" but documents no 412 response. Add a 412 application/problem+json response declaring code "${PRECONDITION_FAILED_CODE}" (ADS-0014).`,
        );
      } else if (!responseHasProblemCode(resp412, PRECONDITION_FAILED_CODE, ctx)) {
        reportOnce(
          "invalid-412-problem",
          resp412.reportLocation,
          `${operationLabel(entry)} 412 response must declare an application/problem+json schema with code "${PRECONDITION_FAILED_CODE}" (ADS-0014).`,
        );
      }

      if (ifMatchParams.some((param) => param.node.required === true)) {
        const resp428 = responses.find((response) => response.status === "428");
        if (!resp428) {
          reportOnce(
            "missing-428-response",
            entry.reportAt(entry.location.child(["responses"])),
            `${operationLabel(entry)} requires "${IF_MATCH_CANONICAL}" (required: true) but documents no 428 response. Add a 428 application/problem+json response declaring code "${PRECONDITION_REQUIRED_CODE}" (ADS-0014).`,
          );
        } else if (!responseHasProblemCode(resp428, PRECONDITION_REQUIRED_CODE, ctx)) {
          reportOnce(
            "invalid-428-problem",
            resp428.reportLocation,
            `${operationLabel(entry)} 428 response must declare an application/problem+json schema with code "${PRECONDITION_REQUIRED_CODE}" (ADS-0014).`,
          );
        }
      }

      for (const response of responses) {
        if (
          (response.status === "200" || response.status === "201") &&
          responseHasJsonContent(response) &&
          !hasEtagHeader(response)
        ) {
          reportOnce(
            `missing-mutation-etag-${response.status}`,
            response.reportLocation,
            `${operationLabel(entry)} accepts "${IF_MATCH_CANONICAL}" but its ${response.status} JSON response does not declare a canonical "${ETAG_CANONICAL}" response header (ADS-0014).`,
          );
        }
      }

      const getOp = getOpByPath.get(entry.pathTemplate);
      if (getOp && getOp !== entry) {
        const get200 = resolveOperationResponses(getOp, ctx).find(
          (response) => response.status === "200",
        );
        if (get200 && !hasEtagHeader(get200)) {
          reportOnce(
            "missing-get-etag",
            get200.reportLocation,
            `GET "${entry.pathTemplate}" 200 response must declare a canonical "${ETAG_CANONICAL}" response header because ${operationLabel(entry)} accepts "${IF_MATCH_CANONICAL}" on the same path (ADS-0014).`,
          );
        }
      }
    }
  },
);

function inspectSchemaForEtag(
  schema: unknown,
  location: RedoclyLocation,
  from: string | undefined,
  context: SchemaContext,
  env: EtagWalkEnv,
): void {
  if (!isRecord(schema)) {
    return;
  }
  const visitKey = `${locationKey(location)}::${contextKey(context, env.ignoreMatcher)}`;
  if (env.visited.has(visitKey)) {
    return;
  }
  env.visited.add(visitKey);

  if (typeof schema.$ref === "string") {
    const resolved = safeResolveSchema(env.ctx.resolve, schema, from);
    const compName = extractComponentSchemaName(resolved?.location?.pointer ?? schema.$ref, {
      decodeUri: true,
    });
    if (compName) {
      if (env.ignoreMatcher.isIgnored(buildIgnoreTarget(context, compName))) {
        env.visibility.ignoredOpSchemas.add(compName);
        if (Object.keys(schema).length === 1) {
          return;
        }
      } else {
        env.visibility.visitedActiveSchemas.add(compName);
      }
    }
  }

  const { variants } = collectFlattenedObjectVariants(
    schema,
    env.ctx.resolve,
    location,
    undefined,
    from,
  );
  for (const variant of variants) {
    for (const schemaName of variant.schemaNames) {
      if (env.ignoreMatcher.isIgnored(buildIgnoreTarget(context, schemaName))) {
        env.visibility.ignoredOpSchemas.add(schemaName);
      } else {
        env.visibility.visitedActiveSchemas.add(schemaName);
      }
    }

    for (const [propName, prop] of variant.properties.entries()) {
      const propSchemaName = extractPointerContext(prop.location?.pointer).schema ?? context.schema;
      if (env.ignoreMatcher.isIgnored(buildIgnoreTarget(context, propSchemaName))) {
        if (propSchemaName) {
          env.visibility.ignoredOpSchemas.add(propSchemaName);
        }
        continue;
      }
      if (isEtagFieldName(propName)) {
        env.onEtagProperty(propName, prop, location);
      }
      for (const frag of prop.fragments) {
        inspectSchemaForEtag(frag.node, frag.location ?? location, frag.from ?? from, context, env);
      }
    }

    for (const frag of variant.additionalPropertiesSchemas) {
      inspectSchemaForEtag(frag.node, frag.location ?? location, frag.from ?? from, context, env);
    }
  }

  const seenContainers = new Set<unknown>();
  const descendContainers = (
    node: unknown,
    nodeLoc: RedoclyLocation,
    nodeFrom: string | undefined,
    nodeContext: SchemaContext,
  ): void => {
    if (!isRecord(node) || seenContainers.has(node)) {
      return;
    }
    seenContainers.add(node);

    if (typeof node.$ref === "string") {
      const resolved = safeResolveSchema(env.ctx.resolve, node, nodeFrom);
      const compName = extractComponentSchemaName(resolved?.location?.pointer ?? node.$ref, {
        decodeUri: true,
      });
      if (compName && env.ignoreMatcher.isIgnored(buildIgnoreTarget(nodeContext, compName))) {
        env.visibility.ignoredOpSchemas.add(compName);
      } else if (resolved) {
        const nextContext: SchemaContext = compName
          ? { ...nodeContext, schema: compName }
          : nodeContext;
        if (compName) {
          env.visibility.visitedActiveSchemas.add(compName);
        }
        descendContainers(
          resolved.node,
          resolved.location ?? nodeLoc,
          resolved.location?.source?.absoluteRef ?? nodeFrom,
          nextContext,
        );
      }
    }

    forEachContainerSubschema(node, nodeLoc, (sub, subLoc) => {
      inspectSchemaForEtag(sub, subLoc ?? nodeLoc, nodeFrom, nodeContext, env);
    });

    for (const key of COMBINATOR_KEYS) {
      const branches = node[key];
      if (Array.isArray(branches)) {
        for (const [index, branch] of branches.entries()) {
          descendContainers(branch, nodeLoc.child([key, index]), nodeFrom, nodeContext);
        }
      }
    }
  };

  descendContainers(schema, location, from, context);
}

const ads0014EtagFieldShape: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    const visited = new Set<string>();

    const onEtagProperty = (
      propName: string,
      prop: TrackedProperty,
      fallbackLoc: RedoclyLocation,
    ): void => {
      const propLoc = prop.location?.key() ?? fallbackLoc;
      if (propName !== "etag") {
        reportOnce(
          `etag-field-name-${propName}`,
          propLoc,
          `Property "${propName}" uses non-canonical entity-tag naming. Use exact lowercase "etag" instead (ADS-0014).`,
        );
      }
      const typeConstraint = propertyTypeConstraint(prop, ctx.resolve);
      const isString = isNonNullStringConstraint(typeConstraint);
      if (!isString) {
        reportOnce(
          `etag-field-type-${propName}`,
          propLoc,
          `Property "${propName}" has schema type "${formatTypeSummary(typeConstraint.allowed)}". An entity-tag property must be a non-nullable string (type: string) (ADS-0014).`,
        );
      } else if (propertyAllowsEmptyString(prop, ctx.resolve)) {
        reportOnce(
          `etag-field-min-length-${propName}`,
          propLoc,
          `Property "${propName}" allows an empty string. Set "minLength: 1" (or constrain it with non-empty "enum" or "const" values) (ADS-0014).`,
        );
      }
    };

    iterateDocumentSchemaRoots(root, ctx, ignoreMatcher, true, (entry, context, visibility) => {
      inspectSchemaForEtag(
        entry.schema,
        entry.location,
        entry.location.source?.absoluteRef,
        context,
        {
          ctx,
          ignoreMatcher,
          visibility,
          visited,
          onEtagProperty,
        },
      );
    });
  },
  { requirePaths: false },
);

export const ads0014Rules: Record<string, RedoclyOas3Rule> = {
  "ads-0014-no-internal-version-fields": ads0014NoInternalVersionFields,
  "ads-0014-no-expected-version-params": ads0014NoExpectedVersionParams,
  "ads-0014-conditional-request-contract": ads0014ConditionalRequestContract,
  "ads-0014-etag-field-shape": ads0014EtagFieldShape,
};
