import {
  extractPointerContext,
  HTTP_METHODS,
  type IgnoreMatchTarget,
  type RuleIgnoreMatcher,
} from "../../src/ignore.js";
import {
  createRootRule,
  extractRequestBodyMediaSchemas,
  extractResponseJsonSchemas,
  isUndocumentedOperation,
  iterateRootPathItems,
  JSON_MEDIA_TYPE_RE,
  type ResolvedPathItem,
} from "../../src/openapi-utils.js";
import {
  computeTypeConstraint,
  extractComponentSchemaName,
  formatAllowedTypes,
  formatTypeSummary,
  getRefIntermediateHops,
  isNonNullStringConstraint,
  isRecord,
  locationKey,
  MAX_OBJECT_VARIANTS,
  propertyAllowsEmptyString,
  propertyTypeConstraint,
  resolveRecordWithLocation,
  type SchemaFragment,
  safeResolveSchema,
  setNodeCacheEntry,
  type TrackedProperty,
  type UnknownRecord,
} from "../../src/schema-utils.js";
import {
  collectFlattenedObjectVariants,
  combineFlattenedVariantSets,
  type FlattenedObjectVariant,
  type FlattenedVariantOptions,
  schemaNodeIdentity,
} from "../../src/schema-variants.js";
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
      "Any declared `ETag` response header or `If-Match` request header must use exact canonical casing and a non-nullable string schema; operations accepting `If-Match` must also document `412` (`PRECONDITION_FAILED`), document `428` (`PRECONDITION_REQUIRED`) when `If-Match` is required, and declare a canonical `ETag` header on `200`/`201` JSON responses and the same path's `GET` `200` response.",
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
const COMPONENT_SCHEMA_ROOT_POINTER_RE = /^#?(\/components\/schemas\/[^/]+)(?:\/|$)/;

const IF_MATCH_CANONICAL = "If-Match";
const IF_MATCH_LOWER = "if-match";
const ETAG_CANONICAL = "ETag";
const ETAG_LOWER = "etag";
const PRECONDITION_FAILED_CODE = "PRECONDITION_FAILED";
const PRECONDITION_REQUIRED_CODE = "PRECONDITION_REQUIRED";

const SINGLE_SUBSCHEMA_KEYS = [
  "contains",
  "not",
  "if",
  "then",
  "else",
  "unevaluatedProperties",
  "unevaluatedItems",
] as const;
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

function componentSchemaRootKey(location: RedoclyLocation | undefined): string | undefined {
  if (!location) {
    return undefined;
  }
  const match = COMPONENT_SCHEMA_ROOT_POINTER_RE.exec(location.pointer);
  if (!match?.[1]) {
    return undefined;
  }
  return `${location.source?.absoluteRef ?? ""}#${match[1]}`;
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
  readonly hasReachableEtag: (schema: unknown, from: string | undefined) => boolean;
  readonly onEtagProperty: (
    propName: string,
    prop: TrackedProperty,
    reportLoc: RedoclyLocation,
  ) => void;
  readonly onTruncated: (schemaLocation: RedoclyLocation) => void;
}

const fragmentId = (fragment: SchemaFragment): string =>
  fragment.location ? locationKey(fragment.location) : schemaNodeIdentity(fragment.node);

function createEtagReachabilityChecker(
  ctx: RedoclyUserContext,
): (schema: unknown, from: string | undefined) => boolean {
  const memo = new Map<object, Map<string, boolean>>();

  const visit = (
    node: unknown,
    from: string | undefined,
    seen: ReadonlySet<unknown>,
  ): { readonly found: boolean; readonly hitCycle: boolean } => {
    if (!isRecord(node)) {
      return { found: false, hitCycle: false };
    }
    const cacheKey = from ?? "";
    const cached = memo.get(node)?.get(cacheKey);
    if (cached !== undefined) {
      return { found: cached, hitCycle: false };
    }
    if (seen.has(node)) {
      return { found: false, hitCycle: true };
    }

    const nextSeen = new Set(seen);
    nextSeen.add(node);
    let hitCycle = false;

    const check = (child: unknown, childFrom: string | undefined): boolean => {
      const res = visit(child, childFrom, nextSeen);
      if (res.found) {
        return true;
      }
      if (res.hitCycle) {
        hitCycle = true;
      }
      return false;
    };

    if (isRecord(node.properties)) {
      for (const [propName, propSchema] of Object.entries(node.properties)) {
        if (isEtagFieldName(propName) || check(propSchema, from)) {
          setNodeCacheEntry(memo, node, cacheKey, true);
          return { found: true, hitCycle: false };
        }
      }
    }

    if (typeof node.$ref === "string") {
      const resolved = safeResolveSchema(ctx.resolve, node, from);
      if (resolved) {
        for (const hop of getRefIntermediateHops(node, resolved, { reverse: false })) {
          if (check(hop.node, hop.location?.source?.absoluteRef ?? from)) {
            setNodeCacheEntry(memo, node, cacheKey, true);
            return { found: true, hitCycle: false };
          }
        }
        if (check(resolved.node, resolved.location?.source?.absoluteRef ?? from)) {
          setNodeCacheEntry(memo, node, cacheKey, true);
          return { found: true, hitCycle: false };
        }
      }
    }

    let foundInContainer = false;
    forEachContainerSubschema(node, undefined, (sub) => {
      if (!foundInContainer && check(sub, from)) {
        foundInContainer = true;
      }
    });
    if (foundInContainer) {
      setNodeCacheEntry(memo, node, cacheKey, true);
      return { found: true, hitCycle: false };
    }

    for (const key of COMBINATOR_KEYS) {
      const branches = node[key];
      if (Array.isArray(branches)) {
        for (const branch of branches) {
          if (check(branch, from)) {
            setNodeCacheEntry(memo, node, cacheKey, true);
            return { found: true, hitCycle: false };
          }
        }
      }
    }

    if (!hitCycle) {
      setNodeCacheEntry(memo, node, cacheKey, false);
    }
    return { found: false, hitCycle };
  };

  return (schema, from) => visit(schema, from, new Set()).found;
}

function buildEtagVariantOptions(
  fragments: readonly SchemaFragment[],
  env: EtagWalkEnv,
): FlattenedVariantOptions {
  const relevantPropNames = new Set<string>();
  let hasRelevantAdditionalProps = false;
  const seen = new Set<unknown>();

  const collectRelevantNames = (node: unknown, from: string | undefined): void => {
    if (!isRecord(node) || seen.has(node)) {
      return;
    }
    seen.add(node);

    if (isRecord(node.properties)) {
      for (const [propName, propSchema] of Object.entries(node.properties)) {
        if (isEtagFieldName(propName) || env.hasReachableEtag(propSchema, from)) {
          relevantPropNames.add(propName);
        }
      }
    }

    if (
      !hasRelevantAdditionalProps &&
      isRecord(node.additionalProperties) &&
      env.hasReachableEtag(node.additionalProperties, from)
    ) {
      hasRelevantAdditionalProps = true;
    }

    if (typeof node.$ref === "string") {
      const resolved = safeResolveSchema(env.ctx.resolve, node, from);
      if (resolved) {
        for (const hop of getRefIntermediateHops(node, resolved, { reverse: false })) {
          collectRelevantNames(hop.node, hop.location?.source?.absoluteRef ?? from);
        }
        collectRelevantNames(resolved.node, resolved.location?.source?.absoluteRef ?? from);
      }
    }

    for (const key of COMBINATOR_KEYS) {
      const branches = node[key];
      if (Array.isArray(branches)) {
        for (const branch of branches) {
          collectRelevantNames(branch, from);
        }
      }
    }
  };

  for (const frag of fragments) {
    collectRelevantNames(frag.node, frag.from);
  }

  return {
    variantSignature: (variant) => {
      const types = formatAllowedTypes(variant.typeConstraint.allowed, ",");
      const propEntries = [...variant.properties.entries()]
        .filter(([name]) => relevantPropNames.has(name))
        .map(([name, prop]) => [name, prop.fragments.map(fragmentId).sort()] as const)
        .sort(([a], [b]) => a.localeCompare(b));
      const addPropIds = hasRelevantAdditionalProps
        ? variant.additionalPropertiesSchemas.map(fragmentId).sort()
        : [];
      return JSON.stringify([types, propEntries, addPropIds]);
    },
  };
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
  options?: { readonly skipConjunctiveContainers?: boolean },
): void {
  const skipConjunctive = options?.skipConjunctiveContainers === true;
  if (!skipConjunctive && isRecord(node.additionalProperties)) {
    visit(node.additionalProperties, nodeLoc?.child(["additionalProperties"]));
  }
  if (Array.isArray(node.items)) {
    for (const [index, item] of node.items.entries()) {
      visit(item, nodeLoc?.child(["items", index]));
    }
  } else if (!skipConjunctive && isRecord(node.items)) {
    visit(node.items, nodeLoc?.child(["items"]));
  }
  if (Array.isArray(node.prefixItems)) {
    for (const [index, item] of node.prefixItems.entries()) {
      visit(item, nodeLoc?.child(["prefixItems", index]));
    }
  }
  for (const key of SINGLE_SUBSCHEMA_KEYS) {
    if (skipConjunctive && key === "unevaluatedProperties") {
      continue;
    }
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
  pathEntry: ResolvedPathItem,
  pathItem: UnknownRecord,
  method: string,
  operation: UnknownRecord,
  ctx: RedoclyUserContext,
  includeResponses: boolean,
): SchemaRootEntry[] {
  const roots: SchemaRootEntry[] = [];
  const operationLocation = pathEntry.operationLocation(method);
  collectRawParameterSchemas(
    pathItem.parameters,
    pathEntry.fieldLocation("parameters"),
    ctx,
    roots,
  );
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

function forEachPathOperation(
  root: UnknownRecord,
  ctx: RedoclyUserContext,
  skipSyntheticInternal: boolean,
  visit: (
    pathEntry: ResolvedPathItem,
    pathItem: UnknownRecord,
    method: string,
    operation: UnknownRecord,
  ) => void,
): void {
  for (const pathEntry of iterateRootPathItems(root, ctx, { skipSyntheticInternal })) {
    const { pathItem } = pathEntry;
    if (!pathItem) {
      continue;
    }
    for (const method of HTTP_METHODS) {
      const operation = pathItem[method];
      if (isRecord(operation)) {
        visit(pathEntry, pathItem, method, operation);
      }
    }
  }
}

function collectReachableSchemaKeys(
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
    if (resolved) {
      const targetKey = componentSchemaRootKey(resolved.location);
      if (targetKey) {
        out.add(targetKey);
      }
      for (const hop of getRefIntermediateHops(schema, resolved, { reverse: false })) {
        const hopKey = componentSchemaRootKey(hop.location);
        if (hopKey) {
          out.add(hopKey);
        }
        collectReachableSchemaKeys(
          hop.node,
          ctx,
          hop.location?.source?.absoluteRef ?? from,
          out,
          seen,
        );
      }
      collectReachableSchemaKeys(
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
      collectReachableSchemaKeys(sub, ctx, from, out, seen);
    }
  }
  forEachContainerSubschema(schema, undefined, (sub) => {
    collectReachableSchemaKeys(sub, ctx, from, out, seen);
  });
  for (const key of COMBINATOR_KEYS) {
    const list = schema[key];
    if (Array.isArray(list)) {
      for (const sub of list) {
        collectReachableSchemaKeys(sub, ctx, from, out, seen);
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

  const recordRoots = (
    roots: readonly SchemaRootEntry[],
    target: Set<string>,
    seen: Set<unknown>,
  ): void => {
    for (const entry of roots) {
      collectReachableSchemaKeys(
        entry.schema,
        ctx,
        entry.location.source?.absoluteRef,
        target,
        seen,
      );
    }
  };

  forEachPathOperation(root, ctx, false, (pathEntry, pathItem, method, operation) => {
    const allRoots = collectOperationSchemaRoots(pathEntry, pathItem, method, operation, ctx, true);
    if (isUndocumentedOperation(operation)) {
      recordRoots(allRoots, syntheticSchemas, syntheticSeen);
      return;
    }
    recordRoots(allRoots, documentedSchemas, documentedSeen);
    if (ignoreMatcher.isIgnored({ path: pathEntry.pathTemplate, method })) {
      const scopedRoots = includeResponsesForIgnores
        ? allRoots
        : collectOperationSchemaRoots(pathEntry, pathItem, method, operation, ctx, false);
      recordRoots(scopedRoots, ignoredOpSchemas, ignoredSeen);
    }
  });

  return { syntheticSchemas, documentedSchemas, ignoredOpSchemas, visitedActiveSchemas };
}

function shouldSkipComponentSchema(
  schemaName: string,
  schemaKey: string,
  ignoreMatcher: RuleIgnoreMatcher,
  visibility: ComponentSchemaVisibility,
): boolean {
  if (ignoreMatcher.isIgnored({ schema: schemaName })) {
    return true;
  }
  if (visibility.syntheticSchemas.has(schemaKey) && !visibility.documentedSchemas.has(schemaKey)) {
    return true;
  }
  return (
    visibility.ignoredOpSchemas.has(schemaKey) && !visibility.visitedActiveSchemas.has(schemaKey)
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

  forEachPathOperation(root, ctx, true, (pathEntry, pathItem, method, operation) => {
    if (
      isUndocumentedOperation(operation) ||
      ignoreMatcher.isIgnored({ path: pathEntry.pathTemplate, method })
    ) {
      return;
    }
    const context: SchemaContext = { path: pathEntry.pathTemplate, method };
    const roots = collectOperationSchemaRoots(
      pathEntry,
      pathItem,
      method,
      operation,
      ctx,
      includeResponses,
    );
    for (const entry of roots) {
      visitRoot(entry, context, visibility);
    }
  });

  const componentSchemas =
    isRecord(root.components) && isRecord(root.components.schemas) ? root.components.schemas : null;
  if (!componentSchemas) {
    return;
  }
  const schemasBaseLoc = ctx.location.child(["components", "schemas"]);
  for (const [schemaName, schemaNode] of Object.entries(componentSchemas)) {
    const schemaLoc = schemasBaseLoc.child([schemaName]);
    const schemaKey = componentSchemaRootKey(schemaLoc) ?? locationKey(schemaLoc);
    if (shouldSkipComponentSchema(schemaName, schemaKey, ignoreMatcher, visibility)) {
      continue;
    }
    visitRoot({ schema: schemaNode, location: schemaLoc }, { schema: schemaName }, visibility);
  }
}

function visitUnignoredRefTargets(
  node: UnknownRecord,
  nodeLoc: RedoclyLocation,
  nodeFrom: string | undefined,
  nodeContext: SchemaContext,
  env: BaseWalkEnv,
  onTarget: (
    targetNode: unknown,
    targetLoc: RedoclyLocation,
    targetFrom: string | undefined,
    targetContext: SchemaContext,
  ) => void,
): void {
  if (typeof node.$ref !== "string") {
    return;
  }
  const resolved = safeResolveSchema(env.ctx.resolve, node, nodeFrom);
  const compName = extractComponentSchemaName(resolved?.location?.pointer ?? node.$ref, {
    decodeUri: true,
  });
  const compKey = componentSchemaRootKey(resolved?.location);
  if (compName && env.ignoreMatcher.isIgnored(buildIgnoreTarget(nodeContext, compName))) {
    if (compKey) {
      env.visibility.ignoredOpSchemas.add(compKey);
    }
    return;
  }
  if (!resolved) {
    return;
  }
  for (const hop of getRefIntermediateHops(node, resolved, { reverse: false })) {
    const hopName = extractComponentSchemaName(hop.location?.pointer, { decodeUri: true });
    const hopKey = componentSchemaRootKey(hop.location);
    if (hopName && env.ignoreMatcher.isIgnored(buildIgnoreTarget(nodeContext, hopName))) {
      if (hopKey) {
        env.visibility.ignoredOpSchemas.add(hopKey);
      }
      continue;
    }
    if (hopKey) {
      env.visibility.visitedActiveSchemas.add(hopKey);
    }
    const hopContext: SchemaContext = hopName ? { ...nodeContext, schema: hopName } : nodeContext;
    onTarget(
      hop.node,
      hop.location ?? nodeLoc,
      hop.location?.source?.absoluteRef ?? nodeFrom,
      hopContext,
    );
  }
  if (compKey) {
    env.visibility.visitedActiveSchemas.add(compKey);
  }
  const nextContext: SchemaContext = compName ? { ...nodeContext, schema: compName } : nodeContext;
  onTarget(
    resolved.node,
    resolved.location ?? nodeLoc,
    resolved.location?.source?.absoluteRef ?? nodeFrom,
    nextContext,
  );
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

  visitUnignoredRefTargets(
    schema,
    location,
    from,
    context,
    env,
    (targetNode, targetLoc, targetFrom, targetContext) => {
      walkSchemaPropertyNames(targetNode, targetLoc, targetFrom, targetContext, env);
    },
  );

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
  const problemSchemas = extractResponseJsonSchemas(
    response.response,
    response.location,
    ctx.resolve,
    response.status,
    { mediaTypes: PROBLEM_MEDIA_TYPE_RE },
  );
  return problemSchemas.some((entry) =>
    flattenObjectBranches(entry.schema, ctx, entry.schemaLocation.source?.absoluteRef).some(
      (branch) => extractBranchProblemCodes(branch, ctx).includes(expectedCode),
    ),
  );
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

function pureUnionKeyword(node: UnknownRecord): "oneOf" | "anyOf" | undefined {
  const hasOneOf = Array.isArray(node.oneOf) && node.oneOf.length > 0;
  const hasAnyOf = Array.isArray(node.anyOf) && node.anyOf.length > 0;
  if (
    hasOneOf === hasAnyOf ||
    typeof node.$ref === "string" ||
    Array.isArray(node.allOf) ||
    isRecord(node.properties) ||
    isRecord(node.additionalProperties) ||
    isRecord(node.items) ||
    isRecord(node.unevaluatedProperties)
  ) {
    return undefined;
  }
  return hasOneOf ? "oneOf" : "anyOf";
}

function dedupeFragments(fragments: readonly SchemaFragment[]): SchemaFragment[] {
  const seen = new Set<string>();
  const out: SchemaFragment[] = [];
  for (const frag of fragments) {
    if (!isRecord(frag.node)) {
      continue;
    }
    const id = fragmentId(frag);
    if (!seen.has(id)) {
      seen.add(id);
      out.push(frag);
    }
  }
  return out;
}

function combineFragmentBranchLists(
  base: readonly (readonly SchemaFragment[])[],
  incoming: readonly (readonly SchemaFragment[])[],
): { readonly branches: (readonly SchemaFragment[])[]; readonly truncated: boolean } {
  if (incoming.every((list) => list.length === 0)) {
    return { branches: [...base], truncated: false };
  }
  const seen = new Set<string>();
  const out: (readonly SchemaFragment[])[] = [];
  let truncated = false;
  for (const left of base) {
    for (const right of incoming) {
      const merged = dedupeFragments([...left, ...right]);
      const key = merged.map(fragmentId).sort().join("&");
      if (seen.has(key)) {
        continue;
      }
      if (out.length >= MAX_OBJECT_VARIANTS) {
        truncated = true;
        continue;
      }
      seen.add(key);
      out.push(merged);
    }
  }
  return { branches: out, truncated };
}

interface ConjunctiveContainerBranches {
  readonly items: readonly (readonly SchemaFragment[])[];
  readonly unevaluatedProperties: readonly (readonly SchemaFragment[])[];
  readonly truncated: boolean;
}

interface QueuedUnion {
  readonly unionKey: "oneOf" | "anyOf";
  readonly branches: readonly unknown[];
  readonly location: RedoclyLocation;
  readonly from: string | undefined;
  readonly context: SchemaContext;
}

function collectConjunctiveContainerBranches(
  roots: readonly SchemaFragment[],
  fallbackLoc: RedoclyLocation,
  context: SchemaContext,
  env: EtagWalkEnv,
  seen: ReadonlySet<unknown>,
): ConjunctiveContainerBranches {
  const spineSeen = new Set<unknown>(seen);
  const directItems: SchemaFragment[] = [];
  const directUnevaluated: SchemaFragment[] = [];
  const unions: QueuedUnion[] = [];

  const walkSpine = (
    node: unknown,
    nodeLoc: RedoclyLocation,
    nodeFrom: string | undefined,
    nodeContext: SchemaContext,
  ): void => {
    if (!isRecord(node) || spineSeen.has(node)) {
      return;
    }
    spineSeen.add(node);

    visitUnignoredRefTargets(
      node,
      nodeLoc,
      nodeFrom,
      nodeContext,
      env,
      (targetNode, targetLoc, targetFrom, targetContext) => {
        walkSpine(targetNode, targetLoc, targetFrom, targetContext);
      },
    );

    if (isRecord(node.items)) {
      directItems.push({
        node: node.items,
        location: nodeLoc.child(["items"]),
        ...(nodeFrom !== undefined ? { from: nodeFrom } : {}),
      });
    }
    if (isRecord(node.unevaluatedProperties)) {
      directUnevaluated.push({
        node: node.unevaluatedProperties,
        location: nodeLoc.child(["unevaluatedProperties"]),
        ...(nodeFrom !== undefined ? { from: nodeFrom } : {}),
      });
    }

    forEachContainerSubschema(
      node,
      nodeLoc,
      (sub, subLoc) => {
        const targetLoc = subLoc ?? nodeLoc;
        inspectFragmentsForEtag(
          [
            {
              node: sub,
              location: targetLoc,
              ...(nodeFrom !== undefined ? { from: nodeFrom } : {}),
            },
          ],
          targetLoc,
          nodeContext,
          env,
        );
      },
      { skipConjunctiveContainers: true },
    );

    if (Array.isArray(node.allOf)) {
      for (const [index, branch] of node.allOf.entries()) {
        walkSpine(branch, nodeLoc.child(["allOf", index]), nodeFrom, nodeContext);
      }
    }

    for (const unionKey of ["oneOf", "anyOf"] as const) {
      const branches = node[unionKey];
      if (Array.isArray(branches) && branches.length > 0) {
        unions.push({
          unionKey,
          branches,
          location: nodeLoc,
          from: nodeFrom,
          context: nodeContext,
        });
      }
    }
  };

  for (const rootFrag of roots) {
    walkSpine(rootFrag.node, rootFrag.location ?? fallbackLoc, rootFrag.from, context);
  }

  let itemBranches: readonly (readonly SchemaFragment[])[] = [dedupeFragments(directItems)];
  let unevaluatedBranches: readonly (readonly SchemaFragment[])[] = [
    dedupeFragments(directUnevaluated),
  ];
  let truncated = false;

  for (const union of unions) {
    const unionItems: (readonly SchemaFragment[])[] = [];
    const unionUnevaluated: (readonly SchemaFragment[])[] = [];
    for (const [index, branch] of union.branches.entries()) {
      const branchLoc = union.location.child([union.unionKey, index]);
      const branchRes = collectConjunctiveContainerBranches(
        [
          {
            node: branch,
            location: branchLoc,
            ...(union.from !== undefined ? { from: union.from } : {}),
          },
        ],
        branchLoc,
        union.context,
        env,
        spineSeen,
      );
      if (branchRes.truncated) {
        truncated = true;
      }
      unionItems.push(...branchRes.items);
      unionUnevaluated.push(...branchRes.unevaluatedProperties);
    }
    const mergedItems = combineFragmentBranchLists(itemBranches, unionItems);
    itemBranches = mergedItems.branches;
    if (mergedItems.truncated) {
      truncated = true;
    }
    const mergedUnevaluated = combineFragmentBranchLists(unevaluatedBranches, unionUnevaluated);
    unevaluatedBranches = mergedUnevaluated.branches;
    if (mergedUnevaluated.truncated) {
      truncated = true;
    }
  }

  return { items: itemBranches, unevaluatedProperties: unevaluatedBranches, truncated };
}

function inspectFragmentsForEtag(
  fragments: readonly SchemaFragment[],
  fallbackLoc: RedoclyLocation,
  context: SchemaContext,
  env: EtagWalkEnv,
): void {
  const uniqueFragments = dedupeFragments(fragments);
  if (uniqueFragments.length === 0) {
    return;
  }
  if (!uniqueFragments.some((frag) => env.hasReachableEtag(frag.node, frag.from))) {
    return;
  }

  const visitKey = `${uniqueFragments.map(fragmentId).sort().join("&")}::${contextKey(context, env.ignoreMatcher)}`;
  if (env.visited.has(visitKey)) {
    return;
  }
  env.visited.add(visitKey);

  if (uniqueFragments.length === 1) {
    const only = uniqueFragments[0];
    if (!only || !isRecord(only.node)) {
      return;
    }
    const schema = only.node;
    const loc = only.location ?? fallbackLoc;
    const from = only.from;

    if (typeof schema.$ref === "string") {
      const resolved = safeResolveSchema(env.ctx.resolve, schema, from);
      const compName = extractComponentSchemaName(resolved?.location?.pointer ?? schema.$ref, {
        decodeUri: true,
      });
      const compKey = componentSchemaRootKey(resolved?.location);
      if (resolved) {
        for (const hop of getRefIntermediateHops(schema, resolved, { reverse: false })) {
          const hopName = extractComponentSchemaName(hop.location?.pointer, { decodeUri: true });
          const hopKey = componentSchemaRootKey(hop.location);
          if (hopKey) {
            if (hopName && env.ignoreMatcher.isIgnored(buildIgnoreTarget(context, hopName))) {
              env.visibility.ignoredOpSchemas.add(hopKey);
            } else {
              env.visibility.visitedActiveSchemas.add(hopKey);
            }
          }
        }
      }
      if (compName) {
        if (env.ignoreMatcher.isIgnored(buildIgnoreTarget(context, compName))) {
          if (compKey) {
            env.visibility.ignoredOpSchemas.add(compKey);
          }
          if (Object.keys(schema).length === 1) {
            return;
          }
        } else if (compKey) {
          env.visibility.visitedActiveSchemas.add(compKey);
        }
      }
    }

    const unionKey = pureUnionKeyword(schema);
    if (unionKey) {
      const branches = schema[unionKey] as readonly unknown[];
      for (const [index, branch] of branches.entries()) {
        const branchLoc = loc.child([unionKey, index]);
        inspectFragmentsForEtag(
          [{ node: branch, location: branchLoc, ...(from !== undefined ? { from } : {}) }],
          branchLoc,
          context,
          env,
        );
      }
      forEachContainerSubschema(schema, loc, (sub, subLoc) => {
        const targetLoc = subLoc ?? loc;
        inspectFragmentsForEtag(
          [{ node: sub, location: targetLoc, ...(from !== undefined ? { from } : {}) }],
          targetLoc,
          context,
          env,
        );
      });
      return;
    }
  }

  const variantOptions = buildEtagVariantOptions(uniqueFragments, env);
  let variants: readonly FlattenedObjectVariant[] = [];
  let initialized = false;
  let truncated = false;
  for (const frag of uniqueFragments) {
    const res = collectFlattenedObjectVariants(
      frag.node,
      env.ctx.resolve,
      frag.location,
      variantOptions,
      frag.from,
    );
    if (res.truncated) {
      truncated = true;
    }
    if (res.variants.length === 0) {
      variants = [];
      initialized = true;
      break;
    }
    if (!initialized) {
      variants = res.variants;
      initialized = true;
    } else {
      const combined = combineFlattenedVariantSets(
        variants,
        res.variants,
        env.ctx.resolve,
        variantOptions,
      );
      variants = combined.variants;
      if (combined.truncated) {
        truncated = true;
      }
      if (variants.length === 0) {
        break;
      }
    }
  }
  if (truncated) {
    env.onTruncated(uniqueFragments[0]?.location ?? fallbackLoc);
  }

  for (const variant of variants) {
    for (const [propName, prop] of variant.properties.entries()) {
      const unignoredFragments: SchemaFragment[] = [];
      for (const frag of prop.fragments) {
        const fragSchemaName =
          extractPointerContext(frag.location?.pointer).schema ?? context.schema;
        const fragRootKey = componentSchemaRootKey(frag.location);
        if (env.ignoreMatcher.isIgnored(buildIgnoreTarget(context, fragSchemaName))) {
          if (fragRootKey) {
            env.visibility.ignoredOpSchemas.add(fragRootKey);
          }
        } else {
          if (fragRootKey) {
            env.visibility.visitedActiveSchemas.add(fragRootKey);
          }
          unignoredFragments.push(frag);
        }
      }
      if (unignoredFragments.length === 0) {
        continue;
      }
      const primaryPropLoc = unignoredFragments[0]?.location ?? prop.location;
      const reportLoc = primaryPropLoc ? primaryPropLoc.key() : fallbackLoc;
      if (isEtagFieldName(propName)) {
        env.onEtagProperty(propName, prop, reportLoc);
      }
      inspectFragmentsForEtag(prop.fragments, primaryPropLoc ?? fallbackLoc, context, env);
    }

    if (variant.additionalPropertiesSchemas.length > 0) {
      inspectFragmentsForEtag(
        variant.additionalPropertiesSchemas,
        variant.additionalPropertiesSchemas[0]?.location ?? fallbackLoc,
        context,
        env,
      );
    }
  }

  const containerBranches = collectConjunctiveContainerBranches(
    uniqueFragments,
    fallbackLoc,
    context,
    env,
    new Set(),
  );
  if (containerBranches.truncated) {
    env.onTruncated(uniqueFragments[0]?.location ?? fallbackLoc);
  }
  for (const itemFrags of containerBranches.items) {
    if (itemFrags.length > 0) {
      inspectFragmentsForEtag(itemFrags, itemFrags[0]?.location ?? fallbackLoc, context, env);
    }
  }
  for (const unevalFrags of containerBranches.unevaluatedProperties) {
    if (unevalFrags.length > 0) {
      inspectFragmentsForEtag(unevalFrags, unevalFrags[0]?.location ?? fallbackLoc, context, env);
    }
  }
}

function inspectSchemaForEtag(
  schema: unknown,
  location: RedoclyLocation,
  from: string | undefined,
  context: SchemaContext,
  env: EtagWalkEnv,
): void {
  inspectFragmentsForEtag(
    [{ node: schema, location, ...(from !== undefined ? { from } : {}) }],
    location,
    context,
    env,
  );
}

const ads0014EtagFieldShape: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    const visited = new Set<string>();
    const hasReachableEtag = createEtagReachabilityChecker(ctx);

    const onEtagProperty = (
      propName: string,
      prop: TrackedProperty,
      reportLoc: RedoclyLocation,
    ): void => {
      if (propName !== "etag") {
        reportOnce(
          `etag-field-name-${propName}`,
          reportLoc,
          `Property "${propName}" uses non-canonical entity-tag naming. Use exact lowercase "etag" instead (ADS-0014).`,
        );
      }
      const typeConstraint = propertyTypeConstraint(prop, ctx.resolve);
      const isString = isNonNullStringConstraint(typeConstraint);
      if (!isString) {
        reportOnce(
          `etag-field-type-${propName}`,
          reportLoc,
          `Property "${propName}" has schema type "${formatTypeSummary(typeConstraint.allowed)}". An entity-tag property must be a non-nullable string (type: string) (ADS-0014).`,
        );
      } else if (propertyAllowsEmptyString(prop, ctx.resolve)) {
        reportOnce(
          `etag-field-min-length-${propName}`,
          reportLoc,
          `Property "${propName}" allows an empty string. Set "minLength: 1" (or constrain it with non-empty "enum" or "const" values) (ADS-0014).`,
        );
      }
    };

    const onTruncated = (schemaLocation: RedoclyLocation): void => {
      reportOnce(
        "etag-variant-cap-exceeded",
        schemaLocation,
        `Schema exceeds the ${MAX_OBJECT_VARIANTS}-variant union analysis cap and could not be fully checked for "etag" field shape (ADS-0014).`,
      );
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
          hasReachableEtag,
          onEtagProperty,
          onTruncated,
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
