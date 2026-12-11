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
  isStrictlyNullConstraint,
  locationKey,
  MAX_OBJECT_VARIANTS,
  propertyAllowsEmptyString,
  propertyTypeConstraint,
  resolveRecordWithLocation,
  type SchemaFragment,
  safeResolveRecord,
  safeResolveSchema,
  setNodeCacheEntry,
  someSchemaBranch,
  type TrackedProperty,
  type UnknownRecord,
  unescapeJsonPointerToken,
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
      "Public schemas and parameters must not expose internal implementation, packaging, or storage version fields (`version`, `packageVersion`, `contractsVersion`, `schemaVersion`, `dbVersion`, `rowVersion`, `migrationVersion`, `entitlementsVersion`, `resourceVersion`, `profileVersion`, `organizationVersion`, `entityVersion`, `recordVersion`, `stateVersion`, `configVersion`, `lockVersion`, or their `snake_case` equivalents), except for OpenTelemetry OTLP `InstrumentationScope.version`.",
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
  readonly onProperty: (
    propName: string,
    propLocation: RedoclyLocation,
    parentSchema: UnknownRecord,
    parentLocation: RedoclyLocation,
    from: string | undefined,
  ) => void;
}

interface EtagWalkEnv extends BaseWalkEnv {
  readonly hasReachableEtag: (schema: unknown, from: string | undefined) => boolean;
  readonly containerMemo: Map<object, Map<string, ContainerBranchResult>>;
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

  return (startSchema, startFrom) => {
    if (!isRecord(startSchema)) {
      return false;
    }
    const startKey = startFrom ?? "";
    const startCached = memo.get(startSchema)?.get(startKey);
    if (startCached !== undefined) {
      return startCached;
    }

    const visitedNodes: Array<{ readonly node: UnknownRecord; readonly cacheKey: string }> = [];
    const visitedKeys = new Set<string>();

    const dfs = (node: unknown, from: string | undefined): boolean => {
      if (!isRecord(node)) {
        return false;
      }
      const cacheKey = from ?? "";
      const cached = memo.get(node)?.get(cacheKey);
      if (cached !== undefined) {
        return cached;
      }
      const visitId = `${schemaNodeIdentity(node)}::${cacheKey}`;
      if (visitedKeys.has(visitId)) {
        return false;
      }
      visitedKeys.add(visitId);
      visitedNodes.push({ node, cacheKey });

      if (isRecord(node.properties)) {
        for (const [propName, propSchema] of Object.entries(node.properties)) {
          if (isEtagFieldName(propName) || dfs(propSchema, from)) {
            setNodeCacheEntry(memo, node, cacheKey, true);
            return true;
          }
        }
      }

      if (typeof node.$ref === "string") {
        const resolved = safeResolveSchema(ctx.resolve, node, from);
        if (resolved) {
          for (const hop of getRefIntermediateHops(node, resolved, { reverse: false })) {
            if (dfs(hop.node, hop.location?.source?.absoluteRef ?? from)) {
              setNodeCacheEntry(memo, node, cacheKey, true);
              return true;
            }
          }
          if (dfs(resolved.node, resolved.location?.source?.absoluteRef ?? from)) {
            setNodeCacheEntry(memo, node, cacheKey, true);
            return true;
          }
        }
      }

      let foundInContainer = false;
      forEachContainerSubschema(node, undefined, (sub) => {
        if (!foundInContainer && dfs(sub, from)) {
          foundInContainer = true;
        }
      });
      if (foundInContainer) {
        setNodeCacheEntry(memo, node, cacheKey, true);
        return true;
      }

      for (const key of COMBINATOR_KEYS) {
        const branches = node[key];
        if (Array.isArray(branches)) {
          for (const branch of branches) {
            if (dfs(branch, from)) {
              setNodeCacheEntry(memo, node, cacheKey, true);
              return true;
            }
          }
        }
      }

      return false;
    };

    if (dfs(startSchema, startFrom)) {
      return true;
    }
    for (const entry of visitedNodes) {
      setNodeCacheEntry(memo, entry.node, entry.cacheKey, false);
    }
    return false;
  };
}

interface AdditionalPropertiesExclusion {
  readonly declaredProps: ReadonlySet<string>;
  readonly patternRegexes: readonly RegExp[];
}

function compileExclusionForNode(node: UnknownRecord): AdditionalPropertiesExclusion {
  const declaredProps = new Set<string>(
    isRecord(node.properties) ? Object.keys(node.properties) : [],
  );
  const patternRegexes: RegExp[] = [];
  if (isRecord(node.patternProperties)) {
    for (const pattern of Object.keys(node.patternProperties)) {
      try {
        patternRegexes.push(new RegExp(pattern));
      } catch {
        // Ignore invalid patternProperties regexes.
      }
    }
  }
  return { declaredProps, patternRegexes };
}

function addPropExcludesName(
  exclusions: ReadonlyMap<string, AdditionalPropertiesExclusion>,
  addPropFrag: SchemaFragment,
  propName: string,
): boolean {
  const entry =
    exclusions.get(fragmentId(addPropFrag)) ?? exclusions.get(schemaNodeIdentity(addPropFrag.node));
  if (!entry) {
    return false;
  }
  if (entry.declaredProps.has(propName)) {
    return true;
  }
  return entry.patternRegexes.some((re) => re.test(propName));
}

function buildEtagVariantContext(
  fragments: readonly SchemaFragment[],
  env: EtagWalkEnv,
): {
  readonly variantOptions: FlattenedVariantOptions;
  readonly addPropExclusions: ReadonlyMap<string, AdditionalPropertiesExclusion>;
} {
  const relevantPropNames = new Set<string>();
  const addPropExclusions = new Map<string, AdditionalPropertiesExclusion>();
  let hasRelevantAdditionalProps = false;
  const seen = new Set<string>();

  const collectRelevantNames = (
    node: unknown,
    nodeLoc: RedoclyLocation | undefined,
    from: string | undefined,
  ): void => {
    if (!isRecord(node)) {
      return;
    }
    const visitId = `${schemaNodeIdentity(node)}::${nodeLoc ? locationKey(nodeLoc) : ""}::${from ?? ""}`;
    if (seen.has(visitId)) {
      return;
    }
    seen.add(visitId);

    if (isRecord(node.properties)) {
      for (const [propName, propSchema] of Object.entries(node.properties)) {
        if (isEtagFieldName(propName) || env.hasReachableEtag(propSchema, from)) {
          relevantPropNames.add(propName);
        }
      }
    }

    if (isRecord(node.additionalProperties)) {
      const exclusion = compileExclusionForNode(node);
      const addPropLoc = nodeLoc?.child(["additionalProperties"]);
      if (addPropLoc) {
        addPropExclusions.set(locationKey(addPropLoc), exclusion);
      }
      addPropExclusions.set(schemaNodeIdentity(node.additionalProperties), exclusion);
      if (!hasRelevantAdditionalProps && env.hasReachableEtag(node.additionalProperties, from)) {
        hasRelevantAdditionalProps = true;
      }
    }

    if (typeof node.$ref === "string") {
      const resolved = safeResolveSchema(env.ctx.resolve, node, from);
      if (resolved) {
        for (const hop of getRefIntermediateHops(node, resolved, { reverse: false })) {
          collectRelevantNames(hop.node, hop.location, hop.location?.source?.absoluteRef ?? from);
        }
        collectRelevantNames(
          resolved.node,
          resolved.location,
          resolved.location?.source?.absoluteRef ?? from,
        );
      }
    }

    for (const key of COMBINATOR_KEYS) {
      const branches = node[key];
      if (Array.isArray(branches)) {
        for (const [index, branch] of branches.entries()) {
          collectRelevantNames(branch, nodeLoc?.child([key, index]), from);
        }
      }
    }
  };

  for (const frag of fragments) {
    collectRelevantNames(frag.node, frag.location, frag.from);
  }

  return {
    addPropExclusions,
    variantOptions: {
      variantSignature: (variant, resolve) => {
        const types = formatAllowedTypes(variant.typeConstraint.allowed, ",");
        const propEntries = [...variant.properties.entries()]
          .filter(([name]) => hasRelevantAdditionalProps || relevantPropNames.has(name))
          .map(([name, prop]) => [name, prop.fragments.map(fragmentId).sort()] as const)
          .sort(([a], [b]) => a.localeCompare(b));
        const addPropKeys = new Set<string>();
        for (const addFrag of variant.additionalPropertiesSchemas) {
          const coveredNames: string[] = [];
          for (const name of relevantPropNames) {
            if (!addPropExcludesName(addPropExclusions, addFrag, name)) {
              coveredNames.push(name);
            }
          }
          coveredNames.sort();
          if (env.hasReachableEtag(addFrag.node, addFrag.from)) {
            addPropKeys.add(`id:${fragmentId(addFrag)}:${coveredNames.join(",")}`);
            continue;
          }
          if (coveredNames.length === 0) {
            continue;
          }
          const affectsNested =
            coveredNames.some((name) => !isEtagFieldName(name)) &&
            isRecord(addFrag.node) &&
            (typeof addFrag.node.$ref === "string" ||
              Array.isArray(addFrag.node.allOf) ||
              Array.isArray(addFrag.node.oneOf) ||
              Array.isArray(addFrag.node.anyOf) ||
              isRecord(addFrag.node.properties) ||
              isRecord(addFrag.node.additionalProperties) ||
              isRecord(addFrag.node.patternProperties) ||
              isRecord(addFrag.node.unevaluatedProperties) ||
              isRecord(addFrag.node.items) ||
              Array.isArray(addFrag.node.items) ||
              Array.isArray(addFrag.node.prefixItems));
          if (affectsNested) {
            addPropKeys.add(`id:${fragmentId(addFrag)}:${coveredNames.join(",")}`);
            continue;
          }
          const addTypes = formatAllowedTypes(
            computeTypeConstraint(addFrag.node, resolve, addFrag.from).allowed,
            ",",
          );
          const allowsEmpty = propertyAllowsEmptyString(
            { name: "etag", fragments: [addFrag] },
            resolve,
          );
          addPropKeys.add(
            `semantic:${addTypes}:${allowsEmpty ? "1" : "0"}:${coveredNames.join(",")}`,
          );
        }
        return JSON.stringify([types, propEntries, [...addPropKeys].sort()]);
      },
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
  if (!skipConjunctive && Array.isArray(node.prefixItems)) {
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
  options?: {
    readonly skipIdentities?: ReadonlySet<string>;
    readonly recordIdentities?: Set<string>;
  },
): void {
  if (!Array.isArray(rawParams)) {
    return;
  }
  for (const [index, rawParam] of rawParams.entries()) {
    const resolved = resolveRecordWithLocation(ctx.resolve, rawParam, listLocation.child([index]));
    if (!resolved) {
      continue;
    }
    const paramIdentity =
      typeof resolved.node.name === "string" && typeof resolved.node.in === "string"
        ? `${resolved.node.in}:${resolved.node.name}`
        : undefined;
    if (paramIdentity && options?.skipIdentities?.has(paramIdentity)) {
      continue;
    }
    if (paramIdentity && options?.recordIdentities) {
      options.recordIdentities.add(paramIdentity);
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
  const overriddenParams = new Set<string>();
  collectRawParameterSchemas(
    operation.parameters,
    operationLocation.child(["parameters"]),
    ctx,
    roots,
    { recordIdentities: overriddenParams },
  );
  collectRawParameterSchemas(
    pathItem.parameters,
    pathEntry.fieldLocation("parameters"),
    ctx,
    roots,
    { skipIdentities: overriddenParams },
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

const OTLP_SCOPE_PROPERTIES = new Set([
  "name",
  "version",
  "attributes",
  "droppedAttributesCount",
  "dropped_attributes_count",
]);
const OTLP_ANY_VALUE_KEYS = new Set([
  "stringValue",
  "string_value",
  "boolValue",
  "bool_value",
  "intValue",
  "int_value",
  "doubleValue",
  "double_value",
  "arrayValue",
  "array_value",
  "kvlistValue",
  "kvlist_value",
  "bytesValue",
  "bytes_value",
]);
const OTLP_EXPLICIT_NAME_RE = /(?:otlp|otel|opentelemetry|telemetry|instrumentation[_-]?scope)/i;

function isTypeOrNullable(
  schema: unknown,
  expected: "string" | "integer" | "array" | "object",
  resolve: RedoclyUserContext["resolve"],
  from: string | undefined,
): boolean {
  const { allowed } = computeTypeConstraint(schema, resolve, from);
  return allowed.has(expected) && [...allowed].every((t) => t === expected || t === "null");
}

function resolveSingleSchema(
  rawSchema: unknown,
  resolve: RedoclyUserContext["resolve"],
  initialFrom: string | undefined,
): { readonly node: UnknownRecord; readonly from: string | undefined } | null {
  let current: unknown = rawSchema;
  let from = initialFrom;
  const seen = new Set<object>();

  while (isRecord(current)) {
    if (seen.has(current)) return null;
    seen.add(current);

    if (typeof current.$ref === "string") {
      const resolved = safeResolveRecord(resolve, current, from);
      if (!resolved?.node) return null;
      current = resolved.node;
      from = resolved.location?.source?.absoluteRef ?? from;
      continue;
    }

    const branches = Array.isArray(current.anyOf)
      ? current.anyOf
      : Array.isArray(current.oneOf)
        ? current.oneOf
        : undefined;
    if (branches) {
      const nonNull = branches.filter(
        (b) => !isStrictlyNullConstraint(computeTypeConstraint(b, resolve, from)),
      );
      if (nonNull.length !== 1) return null;
      current = nonNull[0];
      continue;
    }

    if (Array.isArray(current.allOf) && current.allOf.length === 1) {
      current = current.allOf[0];
      continue;
    }

    return { node: current, from };
  }

  return null;
}

function classifyOtlpScopeContext(pointer: string): "none" | "generic" | "explicit" {
  const segments = pointer
    .replace(/^#?\/?/, "")
    .split("/")
    .filter((s) => s.length > 0)
    .map(unescapeJsonPointerToken);

  while (
    segments.length >= 2 &&
    /^\d+$/.test(segments[segments.length - 1] ?? "") &&
    (segments[segments.length - 2] === "anyOf" || segments[segments.length - 2] === "oneOf")
  ) {
    segments.length -= 2;
  }

  const last = segments[segments.length - 1] ?? "";
  const parent = segments[segments.length - 2] ?? "";
  if (
    (segments.length === 3 && segments[0] === "components" && parent === "schemas") ||
    parent === "$defs" ||
    parent === "definitions"
  ) {
    const isScopeName =
      /Scope$/.test(last) ||
      /(?:^|[_-])scope$/i.test(last) ||
      /instrumentation[_-]?scope/i.test(last);
    if (!isScopeName) return "none";
    return OTLP_EXPLICIT_NAME_RE.test(last) ? "explicit" : "generic";
  }

  if (parent === "properties") {
    if (last === "instrumentationScope" || last === "instrumentation_scope") return "explicit";
    if (last === "scope") return "generic";
  }

  return "none";
}

function hasOtlpAnyValueShape(
  schema: unknown,
  resolve: RedoclyUserContext["resolve"],
  from: string | undefined,
): boolean {
  return someSchemaBranch(schema, resolve, from, (node) => {
    if (!isRecord(node.properties)) return false;
    const keys = Object.keys(node.properties);
    return keys.length > 0 && keys.every((k) => OTLP_ANY_VALUE_KEYS.has(k));
  });
}

// Matches OpenTelemetry OTLP InstrumentationScope (`opentelemetry.proto.common.v1.InstrumentationScope`),
// which defines an external wire `version` field explicitly permitted by ADS-0014.
function isOtlpInstrumentationScope(
  schema: UnknownRecord,
  location: RedoclyLocation,
  from: string | undefined,
  resolve: RedoclyUserContext["resolve"],
): boolean {
  const scopeContext = classifyOtlpScopeContext(location.pointer);
  if (scopeContext === "none" || !isRecord(schema.properties)) return false;
  if (schema.type !== undefined && !isTypeOrNullable(schema, "object", resolve, from)) return false;
  if (
    (schema.additionalProperties !== undefined && schema.additionalProperties !== false) ||
    (schema.unevaluatedProperties !== undefined && schema.unevaluatedProperties !== false) ||
    schema.allOf !== undefined ||
    schema.oneOf !== undefined ||
    schema.anyOf !== undefined
  ) {
    return false;
  }

  const props = schema.properties;
  if (Object.keys(props).some((k) => !OTLP_SCOPE_PROPERTIES.has(k))) return false;
  if (!Object.hasOwn(props, "name") || !Object.hasOwn(props, "version")) return false;
  if (
    !isTypeOrNullable(props.name, "string", resolve, from) ||
    !isTypeOrNullable(props.version, "string", resolve, from)
  ) {
    return false;
  }

  const hasCamelDropped = Object.hasOwn(props, "droppedAttributesCount");
  const hasSnakeDropped = Object.hasOwn(props, "dropped_attributes_count");
  if (hasCamelDropped && hasSnakeDropped) return false;
  const hasDropped = hasCamelDropped || hasSnakeDropped;
  const hasAttributes = Object.hasOwn(props, "attributes");
  if (!hasDropped && !hasAttributes) return false;

  if (hasDropped) {
    const dropped = hasCamelDropped ? props.droppedAttributesCount : props.dropped_attributes_count;
    if (!isTypeOrNullable(dropped, "integer", resolve, from)) return false;
  }

  if (!hasAttributes) return true;

  if (!isTypeOrNullable(props.attributes, "array", resolve, from)) return false;
  const arr = resolveSingleSchema(props.attributes, resolve, from);
  if (!arr || !isRecord(arr.node.items)) return false;
  const item = resolveSingleSchema(arr.node.items, resolve, arr.from);
  if (
    !item ||
    !isRecord(item.node.properties) ||
    (item.node.type !== undefined && !isTypeOrNullable(item.node, "object", resolve, item.from)) ||
    (item.node.additionalProperties !== undefined && item.node.additionalProperties !== false)
  ) {
    return false;
  }
  const itemProps = item.node.properties;
  if (
    Object.keys(itemProps).length !== 2 ||
    !Object.hasOwn(itemProps, "key") ||
    !Object.hasOwn(itemProps, "value") ||
    !isTypeOrNullable(itemProps.key, "string", resolve, item.from)
  ) {
    return false;
  }

  return (
    hasDropped ||
    scopeContext === "explicit" ||
    hasOtlpAnyValueShape(itemProps.value, resolve, item.from)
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
      env.onProperty(propName, propLoc, schema, location, from);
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
          onProperty: (propName, propLoc, parentSchema, parentLoc, parentFrom) => {
            if (
              propName === "version" &&
              isOtlpInstrumentationScope(parentSchema, parentLoc, parentFrom, ctx.resolve)
            ) {
              return;
            }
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
      (branch) => {
        const codes = extractBranchProblemCodes(branch, ctx);
        return codes.length === 1 && codes[0] === expectedCode;
      },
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
    Array.isArray(node.prefixItems) ||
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

interface IndexedItemConstraint {
  readonly fragment: SchemaFragment;
  readonly startIndex: number;
}

interface PrefixItemConstraint {
  readonly fragment: SchemaFragment;
  readonly index: number;
}

interface ContainerBranch {
  readonly items: readonly IndexedItemConstraint[];
  readonly prefixItems: readonly PrefixItemConstraint[];
  readonly unevaluatedProperties: readonly SchemaFragment[];
}

interface ContainerBranchResult {
  readonly branches: readonly ContainerBranch[];
  readonly truncated: boolean;
  readonly hitCycle: boolean;
}

const EMPTY_CONTAINER_BRANCH: ContainerBranch = {
  items: [],
  prefixItems: [],
  unevaluatedProperties: [],
};

function isEmptyContainerBranch(branch: ContainerBranch): boolean {
  return (
    branch.items.length === 0 &&
    branch.prefixItems.length === 0 &&
    branch.unevaluatedProperties.length === 0
  );
}

function dedupeIndexedItems(items: readonly IndexedItemConstraint[]): IndexedItemConstraint[] {
  const seen = new Set<string>();
  const out: IndexedItemConstraint[] = [];
  for (const entry of items) {
    if (!isRecord(entry.fragment.node)) {
      continue;
    }
    const key = `${entry.startIndex}:${fragmentId(entry.fragment)}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(entry);
    }
  }
  return out;
}

function dedupePrefixItems(items: readonly PrefixItemConstraint[]): PrefixItemConstraint[] {
  const seen = new Set<string>();
  const out: PrefixItemConstraint[] = [];
  for (const entry of items) {
    if (!isRecord(entry.fragment.node)) {
      continue;
    }
    const key = `${entry.index}:${fragmentId(entry.fragment)}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(entry);
    }
  }
  return out;
}

function containerBranchKey(branch: ContainerBranch): string {
  const itemKeys = branch.items.map((e) => `${e.startIndex}:${fragmentId(e.fragment)}`).sort();
  const prefixKeys = branch.prefixItems.map((e) => `${e.index}:${fragmentId(e.fragment)}`).sort();
  const unevalKeys = branch.unevaluatedProperties.map(fragmentId).sort();
  return JSON.stringify([itemKeys, prefixKeys, unevalKeys]);
}

function combineContainerBranches(
  base: readonly ContainerBranch[],
  incoming: readonly ContainerBranch[],
): { readonly branches: ContainerBranch[]; readonly truncated: boolean } {
  if (incoming.length === 1 && incoming[0] && isEmptyContainerBranch(incoming[0])) {
    return { branches: [...base], truncated: false };
  }
  if (base.length === 1 && base[0] && isEmptyContainerBranch(base[0])) {
    return { branches: [...incoming], truncated: false };
  }
  const seen = new Set<string>();
  const out: ContainerBranch[] = [];
  let truncated = false;
  for (const left of base) {
    for (const right of incoming) {
      const merged: ContainerBranch = {
        items: dedupeIndexedItems([...left.items, ...right.items]),
        prefixItems: dedupePrefixItems([...left.prefixItems, ...right.prefixItems]),
        unevaluatedProperties: dedupeFragments([
          ...left.unevaluatedProperties,
          ...right.unevaluatedProperties,
        ]),
      };
      const key = containerBranchKey(merged);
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

function dedupeContainerBranches(list: readonly ContainerBranch[]): {
  readonly branches: ContainerBranch[];
  readonly truncated: boolean;
} {
  const seen = new Set<string>();
  const out: ContainerBranch[] = [];
  let truncated = false;
  for (const branch of list) {
    const key = containerBranchKey(branch);
    if (seen.has(key)) {
      continue;
    }
    if (out.length >= MAX_OBJECT_VARIANTS) {
      truncated = true;
      continue;
    }
    seen.add(key);
    out.push(branch);
  }
  return { branches: out, truncated };
}

function collectNodeContainerBranches(
  node: unknown,
  nodeLoc: RedoclyLocation,
  nodeFrom: string | undefined,
  nodeContext: SchemaContext,
  env: EtagWalkEnv,
  ancestors: ReadonlySet<unknown>,
): ContainerBranchResult {
  if (!isRecord(node)) {
    return { branches: [EMPTY_CONTAINER_BRANCH], truncated: false, hitCycle: false };
  }
  if (ancestors.has(node)) {
    return { branches: [EMPTY_CONTAINER_BRANCH], truncated: false, hitCycle: true };
  }

  const cacheKey = `${locationKey(nodeLoc)}::${nodeFrom ?? ""}::${contextKey(nodeContext, env.ignoreMatcher)}`;
  const cached = env.containerMemo.get(node)?.get(cacheKey);
  if (cached) {
    return cached;
  }

  const nextAncestors = new Set<unknown>(ancestors);
  nextAncestors.add(node);

  const localItems: IndexedItemConstraint[] = [];
  const localPrefixItems: PrefixItemConstraint[] = [];
  const localUnevaluated: SchemaFragment[] = [];

  if (Array.isArray(node.prefixItems)) {
    for (const [index, item] of node.prefixItems.entries()) {
      if (isRecord(item)) {
        localPrefixItems.push({
          index,
          fragment: {
            node: item,
            location: nodeLoc.child(["prefixItems", index]),
            ...(nodeFrom !== undefined ? { from: nodeFrom } : {}),
          },
        });
      }
    }
  }
  if (isRecord(node.items)) {
    localItems.push({
      startIndex: Array.isArray(node.prefixItems) ? node.prefixItems.length : 0,
      fragment: {
        node: node.items,
        location: nodeLoc.child(["items"]),
        ...(nodeFrom !== undefined ? { from: nodeFrom } : {}),
      },
    });
  }
  if (isRecord(node.unevaluatedProperties)) {
    localUnevaluated.push({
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

  let branches: readonly ContainerBranch[] = [
    {
      items: localItems,
      prefixItems: localPrefixItems,
      unevaluatedProperties: localUnevaluated,
    },
  ];
  let truncated = false;
  let hitCycle = false;

  const applyConjunctive = (res: ContainerBranchResult): void => {
    if (res.hitCycle) {
      hitCycle = true;
    }
    if (res.truncated) {
      truncated = true;
    }
    const merged = combineContainerBranches(branches, res.branches);
    branches = merged.branches;
    if (merged.truncated) {
      truncated = true;
    }
  };

  visitUnignoredRefTargets(
    node,
    nodeLoc,
    nodeFrom,
    nodeContext,
    env,
    (targetNode, targetLoc, targetFrom, targetContext) => {
      applyConjunctive(
        collectNodeContainerBranches(
          targetNode,
          targetLoc,
          targetFrom,
          targetContext,
          env,
          nextAncestors,
        ),
      );
    },
  );

  if (Array.isArray(node.allOf)) {
    for (const [index, part] of node.allOf.entries()) {
      applyConjunctive(
        collectNodeContainerBranches(
          part,
          nodeLoc.child(["allOf", index]),
          nodeFrom,
          nodeContext,
          env,
          nextAncestors,
        ),
      );
    }
  }

  for (const unionKey of ["oneOf", "anyOf"] as const) {
    const union = node[unionKey];
    if (!Array.isArray(union) || union.length === 0) {
      continue;
    }
    const unionCollected: ContainerBranch[] = [];
    let unionTruncated = false;
    let unionHitCycle = false;
    for (const [index, part] of union.entries()) {
      const partRes = collectNodeContainerBranches(
        part,
        nodeLoc.child([unionKey, index]),
        nodeFrom,
        nodeContext,
        env,
        nextAncestors,
      );
      if (partRes.hitCycle) {
        unionHitCycle = true;
      }
      if (partRes.truncated) {
        unionTruncated = true;
      }
      unionCollected.push(...partRes.branches);
    }
    const dedupedUnion = dedupeContainerBranches(unionCollected);
    applyConjunctive({
      branches: dedupedUnion.branches,
      truncated: unionTruncated || dedupedUnion.truncated,
      hitCycle: unionHitCycle,
    });
  }

  const result: ContainerBranchResult = { branches, truncated, hitCycle };
  if (!hitCycle) {
    setNodeCacheEntry(env.containerMemo, node, cacheKey, result);
  }
  return result;
}

function collectConjunctiveContainerBranches(
  roots: readonly SchemaFragment[],
  fallbackLoc: RedoclyLocation,
  context: SchemaContext,
  env: EtagWalkEnv,
): { readonly branches: readonly ContainerBranch[]; readonly truncated: boolean } {
  let branches: readonly ContainerBranch[] = [EMPTY_CONTAINER_BRANCH];
  let truncated = false;
  for (const rootFrag of roots) {
    const res = collectNodeContainerBranches(
      rootFrag.node,
      rootFrag.location ?? fallbackLoc,
      rootFrag.from,
      context,
      env,
      new Set(),
    );
    if (res.truncated) {
      truncated = true;
    }
    const merged = combineContainerBranches(branches, res.branches);
    branches = merged.branches;
    if (merged.truncated) {
      truncated = true;
    }
  }
  return { branches, truncated };
}

function inspectContainerBranch(
  branch: ContainerBranch,
  fallbackLoc: RedoclyLocation,
  context: SchemaContext,
  env: EtagWalkEnv,
): void {
  if (branch.unevaluatedProperties.length > 0) {
    inspectFragmentsForEtag(
      branch.unevaluatedProperties,
      branch.unevaluatedProperties[0]?.location ?? fallbackLoc,
      context,
      env,
    );
  }

  if (branch.items.length === 0 && branch.prefixItems.length === 0) {
    return;
  }

  const prefixByIndex = new Map<number, SchemaFragment[]>();
  let maxPrefix = 0;
  for (const entry of branch.items) {
    if (entry.startIndex > maxPrefix) {
      maxPrefix = entry.startIndex;
    }
  }
  for (const entry of branch.prefixItems) {
    if (entry.index + 1 > maxPrefix) {
      maxPrefix = entry.index + 1;
    }
    const bucket = prefixByIndex.get(entry.index);
    if (bucket) {
      bucket.push(entry.fragment);
    } else {
      prefixByIndex.set(entry.index, [entry.fragment]);
    }
  }

  for (let i = 0; i < maxPrefix; i += 1) {
    const prefixFrags = prefixByIndex.get(i);
    const indexFrags: SchemaFragment[] = prefixFrags ? [...prefixFrags] : [];
    for (const entry of branch.items) {
      if (entry.startIndex <= i) {
        indexFrags.push(entry.fragment);
      }
    }
    if (indexFrags.length > 0) {
      inspectFragmentsForEtag(indexFrags, indexFrags[0]?.location ?? fallbackLoc, context, env);
    }
  }

  if (branch.items.length > 0) {
    const tailFrags = branch.items.map((entry) => entry.fragment);
    inspectFragmentsForEtag(tailFrags, tailFrags[0]?.location ?? fallbackLoc, context, env);
  }
}

function inspectFragmentsForEtag(
  fragments: readonly SchemaFragment[],
  fallbackLoc: RedoclyLocation,
  context: SchemaContext,
  env: EtagWalkEnv,
): void {
  if (fragments.some((frag) => frag.node === false)) {
    return;
  }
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

  const { variantOptions, addPropExclusions } = buildEtagVariantContext(uniqueFragments, env);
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
      const applicableAddProps = variant.additionalPropertiesSchemas.filter(
        (addFrag) => !addPropExcludesName(addPropExclusions, addFrag, propName),
      );
      const effectiveFragments: readonly SchemaFragment[] =
        applicableAddProps.length > 0
          ? [
              ...prop.fragments,
              ...applicableAddProps.filter(
                (addFrag) => !prop.fragments.some((p) => fragmentId(p) === fragmentId(addFrag)),
              ),
            ]
          : prop.fragments;

      const unignoredFragments: SchemaFragment[] = [];
      for (const frag of effectiveFragments) {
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
      const effectiveProp: TrackedProperty =
        effectiveFragments === prop.fragments ? prop : { ...prop, fragments: effectiveFragments };
      if (isEtagFieldName(propName)) {
        env.onEtagProperty(propName, effectiveProp, reportLoc);
      }
      inspectFragmentsForEtag(effectiveFragments, primaryPropLoc ?? fallbackLoc, context, env);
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

  const containerRes = collectConjunctiveContainerBranches(
    uniqueFragments,
    fallbackLoc,
    context,
    env,
  );
  if (containerRes.truncated) {
    env.onTruncated(uniqueFragments[0]?.location ?? fallbackLoc);
  }
  for (const containerBranch of containerRes.branches) {
    inspectContainerBranch(containerBranch, fallbackLoc, context, env);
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
    const containerMemo = new Map<object, Map<string, ContainerBranchResult>>();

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
          containerMemo,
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
