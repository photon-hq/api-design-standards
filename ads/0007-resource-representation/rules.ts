import {
  extractPointerContext,
  HTTP_METHODS,
  type HttpMethod,
  isPointerContextIgnored,
  type RuleIgnoreMatcher,
} from "../../src/ignore.js";
import {
  collectInternalOnlyComponentPathItems,
  collectResponseRefLayers,
  createRootRule,
  extractOperationJsonResponseSchemas,
  extractRequestBodyMediaSchemas,
  extractResponseJsonSchemas,
  inspectResponseContent,
  isSyntheticInternalOperation,
  isSyntheticInternalPathItem,
  isUndocumentedOperation,
  type ResponseJsonSchemaEntry,
  resolvePathItemWithLocation,
} from "../../src/openapi-utils.js";
import {
  areComponentRefsSame,
  COMPAT_VARIANT_OPTIONS,
  type ComponentRefIdentity,
  checkPatchObjectVariantConstraints,
  checkResponseVariantsCompatibleWithCanonical,
  checkVariantAgainstCanonicalVariants,
  collectActiveObjectVariants,
  collectEmbeddedResourceAnnotations,
  collectIndexedPaths,
  collectNestedOpenPatchObjectPaths,
  extractCollectionInfo,
  extractSingleComponentRef,
  findDirectChildGets,
  findGetsOnStructuralKey,
  findMatchingHoistedGets,
  type HoistedGetCandidate,
  type IndexedPathEntry,
  isCustomActionSubRoute,
  isParamSegment,
  isSchemaOrVariantIgnored,
  isStrictCollectionEnvelopeSchema,
  PHOTON_RESOURCE_EXTENSION,
  PURE_REF_ANNOTATION_KEYS,
  QUERY_OR_ACTION_POST_SEGMENTS,
  SERVER_MANAGED_CREATE_KEYS,
  SERVER_MANAGED_MUTATION_KEYS,
  schemaEmbedsResource,
  structuralPathKey,
  type VariantSubsetOptions,
  variantsOverlapForHoistedPairing,
} from "../../src/resource-compat.js";
import {
  ALL_JSON_TYPE_SET,
  computeTypeConstraint,
  formatTypeSummary,
  isRecord,
  isStrictlyNullConstraint,
  locationKey,
  MAX_OBJECT_VARIANTS,
  propertyTypeConstraint,
  type ResolverFn,
  safeResolveSchema,
  selectPropertyReportLocation,
  type UnknownRecord,
  unescapeJsonPointerToken,
} from "../../src/schema-utils.js";
import {
  collectFlattenedObjectVariants,
  type FlattenedObjectVariant,
} from "../../src/schema-variants.js";
import type {
  AdsStandardMetadata,
  RedoclyLocation,
  RedoclyOas3Rule,
  RedoclyUserContext,
} from "../../src/types.js";
import { PLUGIN_ID } from "../0001-resource-identifiers/rules.js";
import { BANNED_PAGINATION_RESPONSE_PROPERTIES } from "../0006-list-pagination/rules.js";

export { PHOTON_RESOURCE_EXTENSION };

export const CANONICAL_RESOURCE_TYPE_RE = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;

export const DERIVED_RESOURCE_ROLES = ["slice", "create", "patch", "replace"] as const;
export type DerivedResourceRole = (typeof DERIVED_RESOURCE_ROLES)[number];

export const PHOTON_RESPONSE_EXTENSION = "x-photon-response";

export const RESPONSE_KINDS = ["resource", "collection", "result"] as const;
export type ResponseKind = (typeof RESPONSE_KINDS)[number];

const RESPONSE_KIND_SET = new Set<string>(RESPONSE_KINDS);
const SUCCESS_STATUS_RE = /^2(?:\d\d|XX)$/i;
const SYNC_SUCCESS_STATUS_SET = new Set<string>(["200", "201", "2XX"]);
const DERIVED_ROLE_SET = new Set<string>(DERIVED_RESOURCE_ROLES);
const ALLOWED_EXTENSION_KEYS = new Set<string>(["type", "role", "canonical", "nonResourceInputs"]);
const LOCAL_COMPONENT_SCHEMA_REF_RE = /^#\/components\/schemas\/([^/]+)$/;
const ADS_0004_UNIVERSAL_OPERATION_FIELDS = [
  "id",
  "type",
  "status",
  "createdAt",
  "updatedAt",
  "completedAt",
  "response",
  "error",
] as const;
const SCHEMA_MAP_KEYWORDS = [
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
] as const;
const SCHEMA_ARRAY_KEYWORDS = ["allOf", "anyOf", "oneOf", "prefixItems"] as const;
const SCHEMA_SINGLE_KEYWORDS = [
  "items",
  "additionalProperties",
  "unevaluatedProperties",
  "unevaluatedItems",
  "not",
  "if",
  "then",
  "else",
  "contains",
  "propertyNames",
  "contentSchema",
] as const;

export const ADS_0007_METADATA: AdsStandardMetadata = {
  ads: "0007",
  slug: "ads-0007",
  folder: "0007-resource-representation",
  rules: [
    {
      name: "ads-0007-response-representation-consistency",
      id: `${PLUGIN_ID}/ads-0007-response-representation-consistency`,
      severity: "error",
      summary:
        "PATCH 200, PUT 200/201, and synchronous collection POST 200/201 JSON responses must be structurally consistent with the resource's canonical single-resource GET 200 representation.",
    },
    {
      name: "ads-0007-collection-slice-subset",
      id: `${PLUGIN_ID}/ads-0007-collection-slice-subset`,
      severity: "error",
      summary:
        "Collection GET 200 list item schemas must be strict property and type subsets of their corresponding canonical single-resource GET 200 representation.",
    },
    {
      name: "ads-0007-mutation-input-symmetry",
      id: `${PLUGIN_ID}/ads-0007-mutation-input-symmetry`,
      severity: "error",
      summary:
        "PATCH, PUT, and collection POST request body properties overlapping with the canonical GET representation must use compatible types and must not accept server-managed or readOnly fields.",
    },
    {
      name: "ads-0007-resource-annotation-valid",
      id: `${PLUGIN_ID}/ads-0007-resource-annotation-valid`,
      severity: "error",
      summary:
        "Every x-photon-resource extension must declare either a globally unique canonical type (<domain>.<entity>) or a valid derived role (slice, create, patch, replace) referencing an existing canonical component schema, with nonResourceInputs restricted to valid create-only properties.",
    },
    {
      name: "ads-0007-derived-schema-compatibility",
      id: `${PLUGIN_ID}/ads-0007-derived-schema-compatibility`,
      severity: "error",
      summary:
        "Schemas declaring a derived x-photon-resource role (slice, create, patch, or replace) must strictly satisfy that role's field, type, readOnly, and merge-patch compatibility guarantees against their canonical resource schema.",
    },
    {
      name: "ads-0007-no-polymorphic-expand",
      id: `${PLUGIN_ID}/ads-0007-no-polymorphic-expand`,
      severity: "error",
      summary:
        "anyOf and oneOf unions must not combine a string identifier branch with an embedded canonical resource or slice (string | Object expand unions); pair a flat <resource>Id field with the embedded object instead.",
    },
    {
      name: "ads-0007-canonical-resource-annotated",
      id: `${PLUGIN_ID}/ads-0007-canonical-resource-annotated`,
      severity: "error",
      summary:
        "Addressable single-resource GET 200 and mutable singleton GET 200 JSON responses must reference a named component schema under #/components/schemas/<Name> declaring canonical x-photon-resource: { type } (or a oneOf/anyOf union of such canonical component schemas).",
    },
    {
      name: "ads-0007-success-response-body",
      id: `${PLUGIN_ID}/ads-0007-success-response-body`,
      severity: "error",
      summary:
        "200 and 201 responses must declare content, and every JSON media type of a 2xx response must declare a schema.",
    },
    {
      name: "ads-0007-response-classification",
      id: `${PLUGIN_ID}/ads-0007-response-classification`,
      severity: "error",
      summary:
        "Every 2xx JSON response must declare x-photon-response: { kind } as resource, collection, or result, and its schema and operation must satisfy that kind.",
    },
  ],
};

export function isValidCanonicalResourceType(value: string): boolean {
  return CANONICAL_RESOURCE_TYPE_RE.test(value);
}

export function isValidDerivedResourceRole(value: string): value is DerivedResourceRole {
  return DERIVED_ROLE_SET.has(value);
}

interface CanonicalGetSchemaInfo {
  readonly pathTemplate: string;
  readonly schema: unknown;
  readonly schemaLocation: RedoclyLocation;
  readonly variants: readonly FlattenedObjectVariant[];
  readonly isOperation: boolean;
  readonly truncated: boolean;
}

const ADS_0004_STRING_OPERATION_FIELDS = [
  "id",
  "type",
  "status",
  "createdAt",
  "updatedAt",
] as const;

function isAds0004OperationVariant(variant: FlattenedObjectVariant, resolve: ResolverFn): boolean {
  if (!ADS_0004_UNIVERSAL_OPERATION_FIELDS.every((field) => variant.properties.has(field))) {
    return false;
  }
  for (const field of ADS_0004_STRING_OPERATION_FIELDS) {
    const prop = variant.properties.get(field);
    if (!prop || !propertyTypeConstraint(prop, resolve).allowed.has("string")) {
      return false;
    }
  }
  const completedAt = variant.properties.get("completedAt");
  if (!completedAt) {
    return false;
  }
  const completedTypes = propertyTypeConstraint(completedAt, resolve).allowed;
  return completedTypes.has("string") || completedTypes.has("null");
}

function isOperationResponseVariants(
  variants: readonly FlattenedObjectVariant[],
  resolve: ResolverFn,
): boolean {
  const objVariants = variants.filter(
    (v) => v.typeConstraint.allowed.has("object") && !isStrictlyNullConstraint(v.typeConstraint),
  );
  return objVariants.length > 0 && objVariants.every((v) => isAds0004OperationVariant(v, resolve));
}

function extractCanonicalGetSchemas(
  candidates: readonly HoistedGetCandidate[],
  resolve: ResolverFn,
): CanonicalGetSchemaInfo[] {
  const results: CanonicalGetSchemaInfo[] = [];
  for (const candidate of candidates) {
    const schemas = extractOperationJsonResponseSchemas(
      candidate.getOp,
      candidate.entry.operationLocation("get"),
      resolve,
      ["200", "2XX"],
    );
    for (const entry of schemas) {
      const collected = collectFlattenedObjectVariants(
        entry.schema,
        resolve,
        entry.schemaLocation,
        COMPAT_VARIANT_OPTIONS,
      );
      const nonNull = collected.variants.filter((v) => !isStrictlyNullConstraint(v.typeConstraint));
      results.push({
        pathTemplate: candidate.entry.pathTemplate,
        schema: entry.schema,
        schemaLocation: entry.schemaLocation,
        variants: nonNull,
        isOperation: isOperationResponseVariants(nonNull, resolve),
        truncated: collected.truncated,
      });
    }
  }
  return results;
}

interface DeclaredCanonicalPointer {
  readonly pointer: string;
  readonly from: string | undefined;
}

function resolveCanonicalPointerFromSchema(
  schema: unknown,
  resolve: ResolverFn,
  from?: string,
): DeclaredCanonicalPointer | undefined {
  if (!isRecord(schema)) {
    return undefined;
  }
  const ext = schema[PHOTON_RESOURCE_EXTENSION];
  if (isRecord(ext) && typeof ext.canonical === "string") {
    return { pointer: ext.canonical, from };
  }
  if (typeof schema.$ref === "string") {
    const resolved = safeResolveSchema(resolve, schema, from);
    if (resolved && isRecord(resolved.node)) {
      const targetExt = resolved.node[PHOTON_RESOURCE_EXTENSION];
      if (isRecord(targetExt) && typeof targetExt.canonical === "string") {
        return {
          pointer: targetExt.canonical,
          from: resolved.location?.source?.absoluteRef ?? from,
        };
      }
    }
  }
  return undefined;
}

function matchesCanonicalPointer(
  declared: DeclaredCanonicalPointer,
  canonRef: ComponentRefIdentity | null,
  resolve: ResolverFn,
): boolean {
  if (!canonRef || !LOCAL_COMPONENT_SCHEMA_REF_RE.test(declared.pointer)) {
    return false;
  }
  const declaredRef = extractSingleComponentRef({ $ref: declared.pointer }, resolve, declared.from);
  return areComponentRefsSame(declaredRef, canonRef);
}

function matchExplicitCanonicalPairing(
  sourceSchema: unknown,
  sourceLocation: RedoclyLocation | undefined,
  canon: CanonicalGetSchemaInfo,
  resolve: ResolverFn,
): boolean | null {
  const sourceFrom = sourceLocation?.source?.absoluteRef;
  const srcRef = extractSingleComponentRef(sourceSchema, resolve, sourceFrom);
  const canonRef = extractSingleComponentRef(
    canon.schema,
    resolve,
    canon.schemaLocation.source?.absoluteRef,
  );
  if (areComponentRefsSame(srcRef, canonRef)) {
    return true;
  }
  const declared = resolveCanonicalPointerFromSchema(sourceSchema, resolve, sourceFrom);
  if (declared && LOCAL_COMPONENT_SCHEMA_REF_RE.test(declared.pointer)) {
    return matchesCanonicalPointer(declared, canonRef, resolve);
  }
  return null;
}

function schemaPairsWithCanonicalGet(
  sourceSchema: unknown,
  sourceLocation: RedoclyLocation | undefined,
  sourceVariants: readonly FlattenedObjectVariant[],
  canon: CanonicalGetSchemaInfo,
  resolve: ResolverFn,
): boolean {
  const explicit = matchExplicitCanonicalPairing(sourceSchema, sourceLocation, canon, resolve);
  if (explicit !== null) {
    return explicit;
  }
  return variantsOverlapForHoistedPairing(sourceVariants, canon.variants, resolve);
}

const ACTION_GENERIC_OVERLAP_KEYS = new Set<string>([
  "createdAt",
  "updatedAt",
  "deletedAt",
  "version",
]);

function actionResponseTargetsParentResource(
  sourceSchema: unknown,
  sourceLocation: RedoclyLocation,
  sourceVariants: readonly FlattenedObjectVariant[],
  canon: CanonicalGetSchemaInfo,
  resolve: ResolverFn,
): boolean {
  const explicit = matchExplicitCanonicalPairing(sourceSchema, sourceLocation, canon, resolve);
  if (explicit !== null) {
    return explicit;
  }
  for (const sv of sourceVariants) {
    if (!sv.typeConstraint.allowed.has("object") || !sv.properties.has("id")) {
      continue;
    }
    for (const gv of canon.variants) {
      if (!gv.typeConstraint.allowed.has("object") || !gv.properties.has("id")) {
        continue;
      }
      let sharedCount = 0;
      let sharedDomainCount = 0;
      for (const key of sv.properties.keys()) {
        if (!gv.properties.has(key)) {
          continue;
        }
        sharedCount += 1;
        if (key !== "id" && !ACTION_GENERIC_OVERLAP_KEYS.has(key)) {
          sharedDomainCount += 1;
        }
      }
      if (sharedDomainCount > 0 && sharedCount * 2 >= sv.properties.size) {
        return true;
      }
    }
  }
  return false;
}

function isNonCollectionPostRoute(
  entry: IndexedPathEntry,
  entries: readonly IndexedPathEntry[],
  byStructuralKey: ReadonlyMap<string, readonly IndexedPathEntry[]>,
  resolve: ResolverFn,
): boolean {
  const lastSegment = entry.segments[entry.segments.length - 1] ?? "";
  if (QUERY_OR_ACTION_POST_SEGMENTS.has(lastSegment.toLowerCase())) {
    return true;
  }
  return isCustomActionSubRoute(entry, entries, byStructuralKey, resolve);
}

function resolveHoistedCanonicalsViaCollectionGet(
  entry: IndexedPathEntry,
  hoistedCanonicals: readonly CanonicalGetSchemaInfo[],
  resolve: ResolverFn,
): CanonicalGetSchemaInfo[] {
  if (!isRecord(entry.pathItem.get) || hoistedCanonicals.length === 0) {
    return [];
  }
  const getSchemas = extractOperationJsonResponseSchemas(
    entry.pathItem.get,
    entry.operationLocation("get"),
    resolve,
    ["200", "2XX"],
  );
  const matched = new Set<CanonicalGetSchemaInfo>();
  for (const gs of getSchemas) {
    const collected = collectFlattenedObjectVariants(
      gs.schema,
      resolve,
      gs.schemaLocation,
      COMPAT_VARIANT_OPTIONS,
    );
    for (const variant of collected.variants) {
      const info = extractCollectionInfo(variant, resolve, {
        requireScalarId: false,
        allowNonObjectMetadata: false,
        variantOptions: COMPAT_VARIANT_OPTIONS,
      });
      if (!info) {
        continue;
      }
      const firstFrag = info.itemBranches[0]?.[0];
      for (const canon of hoistedCanonicals) {
        if (
          schemaPairsWithCanonicalGet(
            firstFrag?.node,
            firstFrag?.location,
            info.itemVariants,
            canon,
            resolve,
          )
        ) {
          matched.add(canon);
        }
      }
    }
  }
  return [...matched];
}

function resolveCollectionCanonicalGets(
  entry: IndexedPathEntry,
  byStructuralKey: ReadonlyMap<string, readonly IndexedPathEntry[]>,
  resolve: ResolverFn,
): {
  readonly isDirect: boolean;
  readonly canonicals: readonly CanonicalGetSchemaInfo[];
  readonly pairedHoisted: readonly CanonicalGetSchemaInfo[];
} {
  const directGets = findDirectChildGets(byStructuralKey, entry.segments);
  if (directGets.length > 0) {
    const canonicals = extractCanonicalGetSchemas(directGets, resolve);
    return { isDirect: true, canonicals, pairedHoisted: canonicals };
  }
  const hoistedGets = findMatchingHoistedGets(byStructuralKey, entry.segments);
  const canonicals = extractCanonicalGetSchemas(hoistedGets, resolve);
  const pairedHoisted = resolveHoistedCanonicalsViaCollectionGet(entry, canonicals, resolve);
  return { isDirect: false, canonicals, pairedHoisted };
}

function resolveSameOrHoistedItemGets(
  entry: IndexedPathEntry,
  isItemPath: boolean,
  byStructuralKey: ReadonlyMap<string, readonly IndexedPathEntry[]>,
  resolve: ResolverFn,
): {
  readonly isDirect: boolean;
  readonly canonicals: readonly CanonicalGetSchemaInfo[];
} {
  const directGets = findGetsOnStructuralKey(byStructuralKey, entry.structuralKey);
  if (directGets.length > 0) {
    return { isDirect: true, canonicals: extractCanonicalGetSchemas(directGets, resolve) };
  }
  if (!isItemPath) {
    return { isDirect: false, canonicals: [] };
  }
  const hoistedGets = findMatchingHoistedGets(byStructuralKey, entry.segments.slice(0, -1));
  return { isDirect: false, canonicals: extractCanonicalGetSchemas(hoistedGets, resolve) };
}

function responseReportLocation(
  entry: IndexedPathEntry,
  method: string,
  resp: ResponseJsonSchemaEntry,
): RedoclyLocation {
  return entry.isOperationFromRef(method) || resp.responseFromRef
    ? entry.operationReportLocation(method)
    : resp.schemaLocation;
}

function findBestCanonicalVariantFailure(
  variant: FlattenedObjectVariant,
  canonicals: readonly CanonicalGetSchemaInfo[],
  resolve: ResolverFn,
  options: VariantSubsetOptions,
): {
  readonly canonPath: string;
  readonly mismatches: readonly { readonly path: string; readonly reason: string }[];
} | null {
  let bestFailure: {
    readonly canonPath: string;
    readonly mismatches: readonly { readonly path: string; readonly reason: string }[];
  } | null = null;

  for (const canon of canonicals) {
    const mismatches = checkVariantAgainstCanonicalVariants(
      variant,
      canon.variants,
      resolve,
      options,
    );
    if (mismatches.length === 0) {
      return null;
    }
    if (!bestFailure || mismatches.length < bestFailure.mismatches.length) {
      bestFailure = { canonPath: canon.pathTemplate, mismatches };
    }
  }
  return bestFailure;
}

function pairCanonicalsByOperationResponses(
  op: UnknownRecord,
  opLoc: RedoclyLocation,
  statusCodes: readonly string[],
  canonicals: readonly CanonicalGetSchemaInfo[],
  resolve: ResolverFn,
): CanonicalGetSchemaInfo[] {
  const respSchemas = extractOperationJsonResponseSchemas(op, opLoc, resolve, statusCodes, {
    firstMatchingOnly: false,
  });
  if (respSchemas.length === 0) {
    return [];
  }
  return canonicals.filter((canon) =>
    respSchemas.some((rs) => {
      const rv = collectFlattenedObjectVariants(
        rs.schema,
        resolve,
        rs.schemaLocation,
        COMPAT_VARIANT_OPTIONS,
      ).variants.filter((v) => !isStrictlyNullConstraint(v.typeConstraint));
      return schemaPairsWithCanonicalGet(rs.schema, rs.schemaLocation, rv, canon, resolve);
    }),
  );
}

function pairCanonicalsByRequestBodyOrSingle(
  op: UnknownRecord,
  opLoc: RedoclyLocation,
  canonicals: readonly CanonicalGetSchemaInfo[],
  resolve: ResolverFn,
): CanonicalGetSchemaInfo[] {
  if (canonicals.length === 0) {
    return [];
  }
  const mediaEntries = extractRequestBodyMediaSchemas(op, opLoc, resolve);
  const explicitMatches = new Set<CanonicalGetSchemaInfo>();
  for (const mediaEntry of mediaEntries) {
    if (!mediaEntry.isJson || mediaEntry.schema === undefined) {
      continue;
    }
    const declared = resolveCanonicalPointerFromSchema(
      mediaEntry.schema,
      resolve,
      mediaEntry.schemaLocation.source?.absoluteRef,
    );
    if (!declared || !LOCAL_COMPONENT_SCHEMA_REF_RE.test(declared.pointer)) {
      continue;
    }
    for (const canon of canonicals) {
      const canonRef = extractSingleComponentRef(
        canon.schema,
        resolve,
        canon.schemaLocation.source?.absoluteRef,
      );
      if (matchesCanonicalPointer(declared, canonRef, resolve)) {
        explicitMatches.add(canon);
      }
    }
  }
  if (explicitMatches.size > 0) {
    return [...explicitMatches];
  }
  if (canonicals.length === 1) {
    return [...canonicals];
  }
  return [];
}

function forEachMutationRoute(
  entries: readonly IndexedPathEntry[],
  byStructuralKey: ReadonlyMap<string, readonly IndexedPathEntry[]>,
  resolve: ResolverFn,
  ignoreMatcher: RuleIgnoreMatcher,
  handlers: {
    readonly onItemMutation: (
      entry: IndexedPathEntry,
      method: "patch" | "put",
      op: UnknownRecord,
      itemGetInfo: {
        readonly isDirect: boolean;
        readonly canonicals: readonly CanonicalGetSchemaInfo[];
      },
    ) => void;
    readonly onCollectionPost: (
      entry: IndexedPathEntry,
      postOp: UnknownRecord,
      colGets: {
        readonly isDirect: boolean;
        readonly canonicals: readonly CanonicalGetSchemaInfo[];
        readonly pairedHoisted: readonly CanonicalGetSchemaInfo[];
      },
    ) => void;
    readonly onCustomActionPost?: (
      entry: IndexedPathEntry,
      postOp: UnknownRecord,
      parentCanonicals: readonly CanonicalGetSchemaInfo[],
    ) => void;
  },
): void {
  for (const entry of entries) {
    const { pathTemplate, segments, pathItem } = entry;
    const isItemPath = segments.length > 0 && isParamSegment(segments[segments.length - 1] ?? "");

    const itemGetInfo = resolveSameOrHoistedItemGets(entry, isItemPath, byStructuralKey, resolve);
    if (itemGetInfo.canonicals.length > 0) {
      for (const method of ["patch", "put"] as const) {
        const op = pathItem[method];
        if (!isRecord(op) || ignoreMatcher.isIgnored({ path: pathTemplate, method })) {
          continue;
        }
        handlers.onItemMutation(entry, method, op, itemGetInfo);
      }
    }

    if (
      !isItemPath &&
      isRecord(pathItem.post) &&
      !ignoreMatcher.isIgnored({ path: pathTemplate, method: "post" })
    ) {
      if (!isNonCollectionPostRoute(entry, entries, byStructuralKey, resolve)) {
        const colGets = resolveCollectionCanonicalGets(entry, byStructuralKey, resolve);
        if (colGets.canonicals.length > 0) {
          handlers.onCollectionPost(entry, pathItem.post, colGets);
        }
      } else if (
        handlers.onCustomActionPost &&
        isCustomActionSubRoute(entry, entries, byStructuralKey, resolve)
      ) {
        const parentSegments = segments.slice(0, -1);
        const parentDirectGets = findGetsOnStructuralKey(
          byStructuralKey,
          structuralPathKey(parentSegments),
        );
        const parentGets =
          parentDirectGets.length > 0
            ? parentDirectGets
            : findMatchingHoistedGets(byStructuralKey, parentSegments.slice(0, -1));
        const parentCanonicals = extractCanonicalGetSchemas(parentGets, resolve);
        if (parentCanonicals.length > 0) {
          handlers.onCustomActionPost(entry, pathItem.post, parentCanonicals);
        }
      }
    }
  }
}

interface CanonicalPairedResponse {
  readonly entry: IndexedPathEntry;
  readonly method: "patch" | "put" | "post";
  readonly response: ResponseJsonSchemaEntry;
  readonly statusCode: string;
  readonly topRef: ComponentRefIdentity | null;
  readonly activeVariants: readonly FlattenedObjectVariant[];
  readonly canonicals: readonly CanonicalGetSchemaInfo[];
  readonly allowCreationSecret: boolean;
}

function forEachCanonicalPairedResponse(
  entries: readonly IndexedPathEntry[],
  byStructuralKey: ReadonlyMap<string, readonly IndexedPathEntry[]>,
  resolve: ResolverFn,
  ignoreMatcher: RuleIgnoreMatcher,
  visit: (paired: CanonicalPairedResponse) => void,
): void {
  const pairResponsesWithCanonicals = (
    entry: IndexedPathEntry,
    method: "patch" | "put" | "post",
    op: UnknownRecord,
    responses: readonly ResponseJsonSchemaEntry[],
    canonicals: readonly CanonicalGetSchemaInfo[],
    isDirect: boolean,
    allowHoistedPairingFilter: boolean,
    options?: {
      readonly allowCreationSecretOverride?: boolean;
      readonly customActionPairing?: boolean;
    },
  ): void => {
    const op202Targets: Array<{
      readonly ref: ComponentRefIdentity | null;
      readonly objVariants: readonly FlattenedObjectVariant[];
    }> = [];
    if (isRecord(op.responses) && op.responses["202"] !== undefined) {
      const schemas202 = extractOperationJsonResponseSchemas(
        op,
        entry.operationLocation(method),
        resolve,
        ["202"],
        { firstMatchingOnly: false },
      );
      for (const s202 of schemas202) {
        const collected202 = collectFlattenedObjectVariants(
          s202.schema,
          resolve,
          s202.schemaLocation,
          COMPAT_VARIANT_OPTIONS,
        );
        const objVariants202 = collected202.variants.filter(
          (v) =>
            v.typeConstraint.allowed.has("object") && !isStrictlyNullConstraint(v.typeConstraint),
        );
        if (!collected202.truncated && isOperationResponseVariants(objVariants202, resolve)) {
          op202Targets.push({
            ref: extractSingleComponentRef(
              s202.schema,
              resolve,
              s202.schemaLocation.source?.absoluteRef,
            ),
            objVariants: objVariants202,
          });
        }
      }
    }

    for (const resp of responses) {
      const statusCode = resp.statusCode ?? "200";
      const topRef = extractSingleComponentRef(
        resp.schema,
        resolve,
        resp.schemaLocation.source?.absoluteRef,
      );
      if (
        topRef &&
        ignoreMatcher.isIgnored({ path: entry.pathTemplate, method, schema: topRef.name })
      ) {
        continue;
      }

      const respCollected = collectFlattenedObjectVariants(
        resp.schema,
        resolve,
        resp.schemaLocation,
        COMPAT_VARIANT_OPTIONS,
      );
      const respNonNull = respCollected.variants.filter(
        (v) => !isStrictlyNullConstraint(v.typeConstraint),
      );
      if (respNonNull.length === 0) {
        continue;
      }
      const respActive = respNonNull.filter(
        (v) =>
          !isSchemaOrVariantIgnored(ignoreMatcher, entry.pathTemplate, method, v, topRef?.name),
      );
      if (respActive.length === 0) {
        continue;
      }

      // Only exempt an ADS-0004 Operation replay on synchronous 2xx responses when the operation
      // declares a 202 Accepted Operation response that matches this synchronous response schema.
      const respIsAsyncOpReplay =
        op202Targets.length > 0 &&
        !respCollected.truncated &&
        isOperationResponseVariants(respActive, resolve) &&
        op202Targets.some(
          (target202) =>
            areComponentRefsSame(topRef, target202.ref) ||
            checkResponseVariantsCompatibleWithCanonical(
              respActive,
              target202.objVariants,
              resolve,
              { allowCreationSecret: false },
            ).length === 0,
        );
      const activeCanonicals = canonicals.filter((c) => !(respIsAsyncOpReplay && !c.isOperation));
      if (activeCanonicals.length === 0) {
        continue;
      }

      const targetCanonicals =
        isDirect || !allowHoistedPairingFilter
          ? activeCanonicals
          : activeCanonicals.filter((c) =>
              options?.customActionPairing
                ? actionResponseTargetsParentResource(
                    resp.schema,
                    resp.schemaLocation,
                    respActive,
                    c,
                    resolve,
                  )
                : schemaPairsWithCanonicalGet(
                    resp.schema,
                    resp.schemaLocation,
                    respActive,
                    c,
                    resolve,
                  ),
            );
      if (targetCanonicals.length === 0) {
        continue;
      }

      const allowCreationSecret =
        options?.allowCreationSecretOverride ??
        (method === "post" || (method === "put" && statusCode === "201"));
      visit({
        entry,
        method,
        response: resp,
        statusCode,
        topRef,
        activeVariants: respActive,
        canonicals: targetCanonicals,
        allowCreationSecret,
      });
    }
  };

  forEachMutationRoute(entries, byStructuralKey, resolve, ignoreMatcher, {
    onItemMutation(entry, method, op, itemGetInfo) {
      const statusCodes = method === "patch" ? ["200", "2XX"] : ["200", "201", "2XX"];
      const responses = extractOperationJsonResponseSchemas(
        op,
        entry.operationLocation(method),
        resolve,
        statusCodes,
        { firstMatchingOnly: false },
      );
      pairResponsesWithCanonicals(
        entry,
        method,
        op,
        responses,
        itemGetInfo.canonicals,
        itemGetInfo.isDirect,
        !itemGetInfo.isDirect,
      );
    },
    onCollectionPost(entry, postOp, colGets) {
      const responses = extractOperationJsonResponseSchemas(
        postOp,
        entry.operationLocation("post"),
        resolve,
        ["201", "200", "2XX"],
        { firstMatchingOnly: false },
      );
      if (responses.length === 0) {
        return;
      }
      const hasPairedHoisted = !colGets.isDirect && colGets.pairedHoisted.length > 0;
      pairResponsesWithCanonicals(
        entry,
        "post",
        postOp,
        responses,
        hasPairedHoisted ? colGets.pairedHoisted : colGets.canonicals,
        colGets.isDirect || hasPairedHoisted,
        !colGets.isDirect && !hasPairedHoisted,
      );
    },
    onCustomActionPost(entry, postOp, parentCanonicals) {
      const responses = extractOperationJsonResponseSchemas(
        postOp,
        entry.operationLocation("post"),
        resolve,
        ["200", "201", "2XX"],
        { firstMatchingOnly: false },
      );
      if (responses.length === 0) {
        return;
      }
      pairResponsesWithCanonicals(entry, "post", postOp, responses, parentCanonicals, false, true, {
        allowCreationSecretOverride: false,
        customActionPairing: true,
      });
    },
  });
}

export const ads0007ResponseRepresentationConsistency: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce: report }) => {
    const { entries, byStructuralKey } = collectIndexedPaths(root, ctx);

    forEachCanonicalPairedResponse(
      entries,
      byStructuralKey,
      ctx.resolve,
      ignoreMatcher,
      ({
        entry,
        method,
        response: resp,
        statusCode,
        topRef,
        activeVariants: respActive,
        canonicals: targetCanonicals,
        allowCreationSecret,
      }) => {
        const reportLoc = responseReportLocation(entry, method, resp);
        let matchedAny = false;
        let bestFailure: {
          canonPath: string;
          mismatches: readonly { path: string; reason: string }[];
        } | null = null;

        for (const canon of targetCanonicals) {
          const canonRef = extractSingleComponentRef(
            canon.schema,
            ctx.resolve,
            canon.schemaLocation.source?.absoluteRef,
          );
          if (areComponentRefsSame(topRef, canonRef)) {
            matchedAny = true;
            break;
          }
          const canonObjVariants = canon.variants.filter(
            (v) =>
              v.typeConstraint.allowed.has("object") && !isStrictlyNullConstraint(v.typeConstraint),
          );
          const mismatches = checkResponseVariantsCompatibleWithCanonical(
            respActive,
            canonObjVariants,
            ctx.resolve,
            { allowCreationSecret },
          );
          if (mismatches.length === 0) {
            matchedAny = true;
            break;
          }
          if (!bestFailure || mismatches.length < bestFailure.mismatches.length) {
            bestFailure = { canonPath: canon.pathTemplate, mismatches };
          }
        }

        if (!matchedAny && bestFailure) {
          const first = bestFailure.mismatches[0];
          if (first) {
            const detail =
              first.path === "(root)" ? first.reason : `property "${first.path}" ${first.reason}`;
            report(
              `resp-inconsistent:${method}:${statusCode}:${first.path}`,
              reportLoc,
              `${method.toUpperCase()} "${entry.pathTemplate}" (${statusCode} ${resp.mediaType}) response representation is inconsistent with canonical GET "${bestFailure.canonPath}": ${detail} (ADS-0007).`,
            );
          }
        }
      },
    );
  },
);

export const ads0007CollectionSliceSubset: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce: report }) => {
    const { entries, byStructuralKey } = collectIndexedPaths(root, ctx);

    for (const entry of entries) {
      const { pathTemplate, segments, pathItem } = entry;
      const isItemPath = segments.length > 0 && isParamSegment(segments[segments.length - 1] ?? "");
      if (isItemPath || !isRecord(pathItem.get)) {
        continue;
      }
      if (ignoreMatcher.isIgnored({ path: pathTemplate, method: "get" })) {
        continue;
      }

      const colGets = resolveCollectionCanonicalGets(entry, byStructuralKey, ctx.resolve);
      if (colGets.canonicals.length === 0) {
        continue;
      }

      const getSchemas = extractOperationJsonResponseSchemas(
        pathItem.get,
        entry.operationLocation("get"),
        ctx.resolve,
        ["200", "2XX"],
      );

      for (const gs of getSchemas) {
        const reportLoc = responseReportLocation(entry, "get", gs);
        const topRef = extractSingleComponentRef(
          gs.schema,
          ctx.resolve,
          gs.schemaLocation.source?.absoluteRef,
        );
        if (
          topRef &&
          ignoreMatcher.isIgnored({ path: pathTemplate, method: "get", schema: topRef.name })
        ) {
          continue;
        }

        const collected = collectFlattenedObjectVariants(
          gs.schema,
          ctx.resolve,
          gs.schemaLocation,
          COMPAT_VARIANT_OPTIONS,
        );
        for (const variant of collected.variants) {
          if (isSchemaOrVariantIgnored(ignoreMatcher, pathTemplate, "get", variant, topRef?.name)) {
            continue;
          }
          const info = extractCollectionInfo(variant, ctx.resolve, {
            requireScalarId: false,
            allowNonObjectMetadata: colGets.isDirect,
            variantOptions: COMPAT_VARIANT_OPTIONS,
          });
          if (!info) {
            continue;
          }

          const firstFrag = info.itemBranches[0]?.[0];
          const targetCanonicals = colGets.isDirect
            ? colGets.canonicals
            : colGets.canonicals.filter((canon) =>
                schemaPairsWithCanonicalGet(
                  firstFrag?.node,
                  firstFrag?.location,
                  info.itemVariants,
                  canon,
                  ctx.resolve,
                ),
              );
          if (targetCanonicals.length === 0) {
            continue;
          }

          // Fast path: single identical component schema ref
          if (info.itemBranches.length === 1 && info.itemBranches[0]?.length === 1 && firstFrag) {
            const itemRef = extractSingleComponentRef(firstFrag.node, ctx.resolve, firstFrag.from);
            if (
              itemRef &&
              targetCanonicals.some((canon) =>
                areComponentRefsSame(
                  itemRef,
                  extractSingleComponentRef(
                    canon.schema,
                    ctx.resolve,
                    canon.schemaLocation.source?.absoluteRef,
                  ),
                ),
              )
            ) {
              continue;
            }
          }

          for (const itemVariant of info.itemVariants) {
            if (isSchemaOrVariantIgnored(ignoreMatcher, pathTemplate, "get", itemVariant)) {
              continue;
            }

            const bestFailure = findBestCanonicalVariantFailure(
              itemVariant,
              targetCanonicals,
              ctx.resolve,
              { forbidReadOnly: false },
            );

            if (bestFailure) {
              for (const mismatch of bestFailure.mismatches) {
                const detail =
                  mismatch.path === "(root)"
                    ? mismatch.reason
                    : `property "${mismatch.path}" ${mismatch.reason}`;
                report(
                  `slice-mismatch:${info.arrayPropertyName}:${mismatch.path}`,
                  reportLoc,
                  `GET "${pathTemplate}" collection item in "${info.arrayPropertyName}" is not a strict subset of canonical GET "${bestFailure.canonPath}": ${detail} (ADS-0007).`,
                );
              }
            }
          }
        }
      }
    }
  },
);

export const ads0007MutationInputSymmetry: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce: report }) => {
    const { entries, byStructuralKey } = collectIndexedPaths(root, ctx);

    const checkRequestBodyAgainstCanonicals = (
      entry: IndexedPathEntry,
      method: "patch" | "put" | "post",
      op: UnknownRecord,
      canonicals: readonly CanonicalGetSchemaInfo[],
      serverManagedKeys: ReadonlySet<string>,
    ): void => {
      if (canonicals.length === 0) {
        return;
      }
      const opLoc = entry.operationLocation(method);
      const opFromRef = entry.isOperationFromRef(method);
      const mediaEntries = extractRequestBodyMediaSchemas(op, opLoc, ctx.resolve);

      for (const mediaEntry of mediaEntries) {
        if (!mediaEntry.isJson || mediaEntry.schema === undefined) {
          continue;
        }
        const reportBaseLoc =
          opFromRef || mediaEntry.requestBodyFromRef
            ? entry.operationReportLocation(method)
            : mediaEntry.schemaLocation;
        const topRef = extractSingleComponentRef(
          mediaEntry.schema,
          ctx.resolve,
          mediaEntry.schemaLocation.source?.absoluteRef,
        );
        if (
          topRef &&
          ignoreMatcher.isIgnored({ path: entry.pathTemplate, method, schema: topRef.name })
        ) {
          continue;
        }

        const activeVariants = collectActiveObjectVariants(
          mediaEntry.schema,
          mediaEntry.schemaLocation,
          entry.pathTemplate,
          method,
          ctx.resolve,
          ignoreMatcher,
          topRef?.name,
          COMPAT_VARIANT_OPTIONS,
        ).variants;
        for (const variant of activeVariants) {
          const bestFailure = findBestCanonicalVariantFailure(variant, canonicals, ctx.resolve, {
            onlyOverlapping: true,
            forbidReadOnly: true,
            serverManagedKeys,
          });

          if (bestFailure) {
            for (const mismatch of bestFailure.mismatches) {
              const topKey = mismatch.path.split(/[.[]/)[0] ?? "";
              const prop = topKey ? variant.properties.get(topKey) : undefined;
              const loc = selectPropertyReportLocation(
                prop,
                mediaEntry.schemaLocation,
                reportBaseLoc,
              );
              report(
                `mutation-input:${method}:${mismatch.path}`,
                loc,
                `${method.toUpperCase()} "${entry.pathTemplate}" request property "${mismatch.path}" ${mismatch.reason} (canonical: GET "${bestFailure.canonPath}") (ADS-0007).`,
              );
            }
          }
        }
      }
    };

    forEachMutationRoute(entries, byStructuralKey, ctx.resolve, ignoreMatcher, {
      onItemMutation(entry, method, op, itemGetInfo) {
        const opLoc = entry.operationLocation(method);
        let targetCanonicals = itemGetInfo.isDirect
          ? itemGetInfo.canonicals
          : pairCanonicalsByOperationResponses(
              op,
              opLoc,
              ["200", "201", "2XX"],
              itemGetInfo.canonicals,
              ctx.resolve,
            );
        if (!itemGetInfo.isDirect && targetCanonicals.length === 0) {
          targetCanonicals = pairCanonicalsByRequestBodyOrSingle(
            op,
            opLoc,
            itemGetInfo.canonicals,
            ctx.resolve,
          );
        }
        checkRequestBodyAgainstCanonicals(
          entry,
          method,
          op,
          targetCanonicals,
          SERVER_MANAGED_MUTATION_KEYS,
        );
      },
      onCollectionPost(entry, postOp, colGets) {
        const opLoc = entry.operationLocation("post");
        let postCanonicals = colGets.isDirect ? colGets.canonicals : colGets.pairedHoisted;
        if (!colGets.isDirect && postCanonicals.length === 0) {
          postCanonicals = pairCanonicalsByOperationResponses(
            postOp,
            opLoc,
            ["201", "200", "2XX"],
            colGets.canonicals,
            ctx.resolve,
          );
        }
        if (!colGets.isDirect && postCanonicals.length === 0) {
          postCanonicals = pairCanonicalsByRequestBodyOrSingle(
            postOp,
            opLoc,
            colGets.canonicals,
            ctx.resolve,
          );
        }
        checkRequestBodyAgainstCanonicals(
          entry,
          "post",
          postOp,
          postCanonicals,
          SERVER_MANAGED_CREATE_KEYS,
        );
      },
    });
  },
);

interface DiscoveredResourceAnnotation {
  readonly schemaNode: UnknownRecord;
  readonly schemaLocation: RedoclyLocation;
  readonly extValue: unknown;
  readonly extLocation: RedoclyLocation;
  readonly componentSchemaName?: string;
  readonly label: string;
}

function schemaLabel(loc: RedoclyLocation, componentSchemaName?: string): string {
  return componentSchemaName
    ? `Component schema "${componentSchemaName}"`
    : `Schema at "${loc.pointer}"`;
}

function collectResourceAnnotations(
  root: UnknownRecord,
  ctx: RedoclyUserContext,
): DiscoveredResourceAnnotation[] {
  const discovered: DiscoveredResourceAnnotation[] = [];
  forEachDocumentSchema(root, ctx, (node, loc, componentSchemaName) => {
    if (!Object.hasOwn(node, PHOTON_RESOURCE_EXTENSION)) {
      return;
    }
    discovered.push({
      schemaNode: node,
      schemaLocation: loc,
      extValue: node[PHOTON_RESOURCE_EXTENSION],
      extLocation: loc.child([PHOTON_RESOURCE_EXTENSION]),
      ...(componentSchemaName !== undefined ? { componentSchemaName } : {}),
      label: schemaLabel(loc, componentSchemaName),
    });
  });
  return discovered;
}

function forEachDocumentSchema(
  root: UnknownRecord,
  ctx: RedoclyUserContext,
  visit: (node: UnknownRecord, loc: RedoclyLocation, componentSchemaName?: string) => void,
): void {
  const visitedSchemas = new Set<object>();
  const seenCallbackObjs = new Set<object>();
  const seenCallbackPathItems = new Set<string>();

  const walkSchema = (node: unknown, loc: RedoclyLocation, componentSchemaName?: string): void => {
    if (!isRecord(node) || visitedSchemas.has(node)) {
      return;
    }
    visitedSchemas.add(node);
    visit(node, loc, componentSchemaName);

    for (const kw of SCHEMA_MAP_KEYWORDS) {
      const mapVal = node[kw];
      if (!isRecord(mapVal)) {
        continue;
      }
      const kwLoc = loc.child([kw]);
      for (const [propName, propSchema] of Object.entries(mapVal)) {
        walkSchema(propSchema, kwLoc.child([propName]));
      }
    }

    for (const kw of SCHEMA_ARRAY_KEYWORDS) {
      const arrVal = node[kw];
      if (!Array.isArray(arrVal)) {
        continue;
      }
      const kwLoc = loc.child([kw]);
      for (const [index, branch] of arrVal.entries()) {
        walkSchema(branch, kwLoc.child([index]));
      }
    }

    for (const kw of SCHEMA_SINGLE_KEYWORDS) {
      const val = node[kw];
      if (isRecord(val)) {
        walkSchema(val, loc.child([kw]));
      } else if (kw === "items" && Array.isArray(val)) {
        const kwLoc = loc.child([kw]);
        for (const [index, branch] of val.entries()) {
          walkSchema(branch, kwLoc.child([index]));
        }
      }
    }
  };

  const walkMediaContent = (content: unknown, loc: RedoclyLocation): void => {
    if (!isRecord(content)) {
      return;
    }
    for (const [mediaType, mediaObj] of Object.entries(content)) {
      if (!isRecord(mediaObj)) {
        continue;
      }
      const mediaLoc = loc.child([mediaType]);
      if (mediaObj.schema !== undefined) {
        walkSchema(mediaObj.schema, mediaLoc.child(["schema"]));
      }
      if (isRecord(mediaObj.encoding)) {
        const encLoc = mediaLoc.child(["encoding"]);
        for (const [encName, encObj] of Object.entries(mediaObj.encoding)) {
          if (isRecord(encObj) && isRecord(encObj.headers)) {
            walkHeaders(encObj.headers, encLoc.child([encName, "headers"]));
          }
        }
      }
    }
  };

  const walkHeaders = (headers: unknown, loc: RedoclyLocation): void => {
    if (!isRecord(headers)) {
      return;
    }
    for (const [headerName, headerObj] of Object.entries(headers)) {
      if (!isRecord(headerObj)) {
        continue;
      }
      const headerLoc = loc.child([headerName]);
      if (headerObj.schema !== undefined) {
        walkSchema(headerObj.schema, headerLoc.child(["schema"]));
      }
      if (headerObj.content !== undefined) {
        walkMediaContent(headerObj.content, headerLoc.child(["content"]));
      }
    }
  };

  const walkParameter = (param: unknown, loc: RedoclyLocation): void => {
    if (!isRecord(param)) {
      return;
    }
    if (param.schema !== undefined) {
      walkSchema(param.schema, loc.child(["schema"]));
    }
    if (param.content !== undefined) {
      walkMediaContent(param.content, loc.child(["content"]));
    }
  };

  const walkParameters = (params: unknown, loc: RedoclyLocation): void => {
    if (!Array.isArray(params)) {
      return;
    }
    for (const [index, param] of params.entries()) {
      walkParameter(param, loc.child([index]));
    }
  };

  const walkCallbacks = (callbacks: unknown, loc: RedoclyLocation): void => {
    if (!isRecord(callbacks) || seenCallbackObjs.has(callbacks)) {
      return;
    }
    seenCallbackObjs.add(callbacks);
    for (const [cbName, cbObj] of Object.entries(callbacks)) {
      if (!isRecord(cbObj)) {
        continue;
      }
      const cbLoc = loc.child([cbName]);
      for (const [expr, cbPathItem] of Object.entries(cbObj)) {
        if (expr.startsWith("x-") || !isRecord(cbPathItem)) {
          continue;
        }
        const exprLoc = cbLoc.child([expr]);
        walkPathItem(cbPathItem, exprLoc);
        if (typeof cbPathItem.$ref === "string") {
          const resolvedEntry = resolvePathItemWithLocation(ctx.resolve, expr, cbPathItem, exprLoc);
          const targetKey = locationKey(resolvedEntry.pathItemLocation);
          if (resolvedEntry.pathItem && !seenCallbackPathItems.has(targetKey)) {
            seenCallbackPathItems.add(targetKey);
            walkPathItem(resolvedEntry.pathItem, resolvedEntry.pathItemLocation);
          }
        }
      }
    }
  };

  const walkResponse = (resp: unknown, loc: RedoclyLocation): void => {
    if (!isRecord(resp)) {
      return;
    }
    if (resp.headers !== undefined) {
      walkHeaders(resp.headers, loc.child(["headers"]));
    }
    if (resp.content !== undefined) {
      walkMediaContent(resp.content, loc.child(["content"]));
    }
  };

  const walkPathItem = (
    pathItem: unknown,
    loc: RedoclyLocation,
    pathTemplate?: string,
    effectivePathItem: unknown = pathItem,
    exemptParamIndices?: ReadonlySet<number>,
  ): void => {
    if (!isRecord(pathItem)) {
      return;
    }
    if (
      pathTemplate !== undefined &&
      exemptParamIndices === undefined &&
      isSyntheticInternalPathItem(pathTemplate, effectivePathItem)
    ) {
      return;
    }
    if (Array.isArray(pathItem.parameters)) {
      const paramsLoc = loc.child(["parameters"]);
      for (const [index, param] of pathItem.parameters.entries()) {
        if (exemptParamIndices?.has(index)) {
          continue;
        }
        walkParameter(param, paramsLoc.child([index]));
      }
    }
    for (const method of HTTP_METHODS) {
      const op = pathItem[method];
      if (!isRecord(op)) {
        continue;
      }
      if (pathTemplate !== undefined && isSyntheticInternalOperation(pathTemplate, op)) {
        continue;
      }
      const opLoc = loc.child([method]);
      if (op.parameters !== undefined) {
        walkParameters(op.parameters, opLoc.child(["parameters"]));
      }
      if (isRecord(op.requestBody) && op.requestBody.content !== undefined) {
        walkMediaContent(op.requestBody.content, opLoc.child(["requestBody", "content"]));
      }
      if (isRecord(op.responses)) {
        const respsLoc = opLoc.child(["responses"]);
        for (const [status, resp] of Object.entries(op.responses)) {
          if (status.startsWith("x-")) {
            continue;
          }
          walkResponse(resp, respsLoc.child([status]));
        }
      }
      if (op.callbacks !== undefined) {
        walkCallbacks(op.callbacks, opLoc.child(["callbacks"]));
      }
    }
  };

  // Walk components.schemas first with explicit component names in deterministic order.
  if (isRecord(root.components)) {
    const compLoc = ctx.location.child(["components"]);
    if (isRecord(root.components.schemas)) {
      const schemasLoc = compLoc.child(["schemas"]);
      for (const [name, schema] of Object.entries(root.components.schemas)) {
        walkSchema(schema, schemasLoc.child([name]), name);
      }
    }
    if (isRecord(root.components.responses)) {
      const respsLoc = compLoc.child(["responses"]);
      for (const [name, resp] of Object.entries(root.components.responses)) {
        walkResponse(resp, respsLoc.child([name]));
      }
    }
    if (isRecord(root.components.requestBodies)) {
      const bodiesLoc = compLoc.child(["requestBodies"]);
      for (const [name, body] of Object.entries(root.components.requestBodies)) {
        if (isRecord(body) && body.content !== undefined) {
          walkMediaContent(body.content, bodiesLoc.child([name, "content"]));
        }
      }
    }
    if (isRecord(root.components.parameters)) {
      const paramsLoc = compLoc.child(["parameters"]);
      for (const [name, param] of Object.entries(root.components.parameters)) {
        walkParameter(param, paramsLoc.child([name]));
      }
    }
    if (isRecord(root.components.headers)) {
      walkHeaders(root.components.headers, compLoc.child(["headers"]));
    }
    if (isRecord(root.components.pathItems)) {
      const syntheticComponents = collectInternalOnlyComponentPathItems(root, ctx);
      const emptyIndexSet: ReadonlySet<number> = new Set();
      const itemsLoc = compLoc.child(["pathItems"]);
      for (const [name, pathItem] of Object.entries(root.components.pathItems)) {
        if (syntheticComponents.internalOnlyNames.has(name)) {
          walkPathItem(
            pathItem,
            itemsLoc.child([name]),
            "/v1/internal/_",
            pathItem,
            syntheticComponents.exemptParameterIndicesByComponent.get(name) ?? emptyIndexSet,
          );
        } else {
          walkPathItem(pathItem, itemsLoc.child([name]));
        }
      }
    }
    if (root.components.callbacks !== undefined) {
      walkCallbacks(root.components.callbacks, compLoc.child(["callbacks"]));
    }
  }

  if (isRecord(root.paths)) {
    const pathsLoc = ctx.location.child(["paths"]);
    for (const [pathTemplate, pathItem] of Object.entries(root.paths)) {
      if (!pathTemplate.startsWith("/")) {
        continue;
      }
      const pathLoc = pathsLoc.child([pathTemplate]);
      const effectivePathItem = resolvePathItemWithLocation(
        ctx.resolve,
        pathTemplate,
        pathItem,
        pathLoc,
      ).pathItem;
      walkPathItem(pathItem, pathLoc, pathTemplate, effectivePathItem ?? pathItem);
    }
  }

  if (isRecord(root.webhooks)) {
    const webhooksLoc = ctx.location.child(["webhooks"]);
    for (const [name, pathItem] of Object.entries(root.webhooks)) {
      walkPathItem(pathItem, webhooksLoc.child([name]));
    }
  }
}

function isStringishSchema(
  schema: unknown,
  resolve: ResolverFn,
  from: string | undefined,
): boolean {
  const allowed = computeTypeConstraint(schema, resolve, from).allowed;
  if (allowed.size === ALL_JSON_TYPE_SET.size) {
    return false;
  }
  if (allowed.has("string")) {
    return true;
  }
  if (!allowed.has("array") || !isRecord(schema)) {
    return false;
  }
  const resolved = safeResolveSchema(resolve, schema, from);
  const node = resolved ? resolved.node : schema;
  return isRecord(node) && node.items !== undefined
    ? isStringishSchema(node.items, resolve, resolved?.location?.source?.absoluteRef ?? from)
    : false;
}

export const ads0007NoPolymorphicExpand: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce: report }) => {
    forEachDocumentSchema(root, ctx, (node, loc, componentSchemaName) => {
      if (isPointerContextIgnored(ignoreMatcher, extractPointerContext(loc.pointer))) {
        return;
      }
      const from = loc.source?.absoluteRef;
      for (const keyword of ["anyOf", "oneOf"] as const) {
        const branches = node[keyword];
        if (
          !Array.isArray(branches) ||
          !branches.some((branch) => isStringishSchema(branch, ctx.resolve, from)) ||
          !branches.some((branch) => schemaEmbedsResource(branch, ctx.resolve, from))
        ) {
          continue;
        }
        report(
          `polymorphic-expand:${keyword}`,
          loc.child([keyword]),
          `${schemaLabel(loc, componentSchemaName)} combines a string branch with an embedded canonical resource or slice in "${keyword}" (polymorphic expand union). Return the embedded object alone and pair it with a flat "<resource>Id" string field instead (ADS-0007).`,
        );
      }
    });
  },
  { requirePaths: false },
);

function lookupLocalComponentSchema(
  root: UnknownRecord,
  pointer: string,
): { readonly name: string; readonly node: UnknownRecord } | null {
  const match = LOCAL_COMPONENT_SCHEMA_REF_RE.exec(pointer);
  if (!match?.[1] || !isRecord(root.components) || !isRecord(root.components.schemas)) {
    return null;
  }
  const schemas = root.components.schemas;
  const rawName = unescapeJsonPointerToken(match[1]);
  if (Object.hasOwn(schemas, rawName) && isRecord(schemas[rawName])) {
    return { name: rawName, node: schemas[rawName] };
  }
  try {
    const decoded = unescapeJsonPointerToken(decodeURIComponent(match[1]));
    if (Object.hasOwn(schemas, decoded) && isRecord(schemas[decoded])) {
      return { name: decoded, node: schemas[decoded] };
    }
  } catch {
    // Malformed percent encoding; treat as unresolved.
  }
  return null;
}

function isValidCanonicalExtensionObject(ext: unknown): ext is { readonly type: string } {
  if (!isRecord(ext)) {
    return false;
  }
  const keys = Object.keys(ext);
  return (
    keys.length === 1 &&
    keys[0] === "type" &&
    typeof ext.type === "string" &&
    isValidCanonicalResourceType(ext.type)
  );
}

interface ParsedDerivedResource {
  readonly entry: DiscoveredResourceAnnotation;
  readonly role: DerivedResourceRole;
  readonly canonicalName: string;
  readonly canonicalNode: UnknownRecord;
  readonly canonicalLocation: RedoclyLocation;
  readonly nonResourceInputs: readonly string[];
}

function analyzeResourceAnnotations(
  root: UnknownRecord,
  ctx: RedoclyUserContext,
  ignoreMatcher: RuleIgnoreMatcher,
  reportAnnotationError?: (dedupeTag: string, location: RedoclyLocation, message: string) => void,
): ParsedDerivedResource[] {
  const discovered = collectResourceAnnotations(root, ctx);
  const seenCanonicalTypes = new Map<string, DiscoveredResourceAnnotation>();
  const validDerived: ParsedDerivedResource[] = [];

  for (const entry of discovered) {
    const pointerCtx = extractPointerContext(entry.schemaLocation.pointer);
    const isIgnored = isPointerContextIgnored(ignoreMatcher, pointerCtx);
    const emit = (tag: string, loc: RedoclyLocation, message: string): void => {
      if (!isIgnored && reportAnnotationError) {
        reportAnnotationError(tag, loc, message);
      }
    };

    const { extValue, extLocation, label } = entry;
    if (!isRecord(extValue)) {
      emit(
        "ext-not-object",
        extLocation,
        `${label} declares an invalid "${PHOTON_RESOURCE_EXTENSION}" value. Expected an object with either "{ type }" (canonical) or "{ role, canonical }" (derived) (ADS-0007).`,
      );
      continue;
    }

    const keys = Object.keys(extValue);
    const unknownKeys = keys.filter((k) => !ALLOWED_EXTENSION_KEYS.has(k));
    if (unknownKeys.length > 0) {
      const formatted = unknownKeys.map((k) => `"${k}"`).join(", ");
      emit(
        `ext-unknown-keys:${unknownKeys.join(",")}`,
        extLocation,
        `${label} "${PHOTON_RESOURCE_EXTENSION}" contains unsupported keys (${formatted}). Allowed keys are "type" (canonical) or "role", "canonical", and optional "nonResourceInputs" (derived) (ADS-0007).`,
      );
    }

    const hasType = Object.hasOwn(extValue, "type");
    const hasDerivedKey =
      Object.hasOwn(extValue, "role") ||
      Object.hasOwn(extValue, "canonical") ||
      Object.hasOwn(extValue, "nonResourceInputs");

    if (hasType && hasDerivedKey) {
      emit(
        "ext-mixed-form",
        extLocation,
        `${label} "${PHOTON_RESOURCE_EXTENSION}" cannot combine canonical "type" with derived keys ("role", "canonical", "nonResourceInputs") (ADS-0007).`,
      );
      continue;
    }

    if (!hasType && !hasDerivedKey) {
      emit(
        "ext-empty",
        extLocation,
        `${label} "${PHOTON_RESOURCE_EXTENSION}" must declare either canonical "type" or derived "role" and "canonical" (ADS-0007).`,
      );
      continue;
    }

    // Canonical form
    if (hasType) {
      const rawType = extValue.type;
      if (typeof rawType !== "string" || !isValidCanonicalResourceType(rawType)) {
        emit(
          "canonical-type-format",
          extLocation.child(["type"]),
          `${label} "${PHOTON_RESOURCE_EXTENSION}.type" must match "<domain>.<entity>" in lowercase kebab-case (pattern "^[a-z][a-z0-9-]*\\.[a-z][a-z0-9-]*$"), found ${JSON.stringify(rawType)} (ADS-0007).`,
        );
        continue;
      }

      const existing = seenCanonicalTypes.get(rawType);
      if (existing && existing.schemaNode !== entry.schemaNode) {
        emit(
          `canonical-type-duplicate:${rawType}`,
          extLocation.child(["type"]),
          `${label} declares duplicate canonical "${PHOTON_RESOURCE_EXTENSION}.type" "${rawType}", already declared by ${existing.label} (ADS-0007).`,
        );
      } else if (!existing) {
        seenCanonicalTypes.set(rawType, entry);
      }
      continue;
    }

    // Derived form
    let derivedHeaderValid = true;
    const rawRole = extValue.role;
    let role: DerivedResourceRole | null = null;
    if (typeof rawRole !== "string" || !isValidDerivedResourceRole(rawRole)) {
      derivedHeaderValid = false;
      emit(
        "derived-role-invalid",
        extLocation.child(["role"]),
        `${label} "${PHOTON_RESOURCE_EXTENSION}.role" must be one of "slice", "create", "patch", or "replace", found ${JSON.stringify(rawRole)} (ADS-0007).`,
      );
    } else {
      role = rawRole;
    }

    const rawCanonical = extValue.canonical;
    let canonicalTarget: { readonly name: string; readonly node: UnknownRecord } | null = null;
    if (typeof rawCanonical !== "string" || !LOCAL_COMPONENT_SCHEMA_REF_RE.test(rawCanonical)) {
      derivedHeaderValid = false;
      emit(
        "derived-canonical-format",
        extLocation.child(["canonical"]),
        `${label} "${PHOTON_RESOURCE_EXTENSION}.canonical" must be a local component schema pointer "#/components/schemas/<SchemaName>", found ${JSON.stringify(rawCanonical)} (ADS-0007).`,
      );
    } else {
      const found = lookupLocalComponentSchema(root, rawCanonical);
      if (!found) {
        derivedHeaderValid = false;
        emit(
          "derived-canonical-dangling",
          extLocation.child(["canonical"]),
          `${label} "${PHOTON_RESOURCE_EXTENSION}.canonical" points to "${rawCanonical}", which does not exist under components.schemas (ADS-0007).`,
        );
      } else if (found.node === entry.schemaNode) {
        derivedHeaderValid = false;
        emit(
          "derived-canonical-self",
          extLocation.child(["canonical"]),
          `${label} "${PHOTON_RESOURCE_EXTENSION}.canonical" must not reference itself (ADS-0007).`,
        );
      } else if (!isValidCanonicalExtensionObject(found.node[PHOTON_RESOURCE_EXTENSION])) {
        derivedHeaderValid = false;
        emit(
          "derived-canonical-not-canonical",
          extLocation.child(["canonical"]),
          `${label} "${PHOTON_RESOURCE_EXTENSION}.canonical" references "${found.name}", which must itself declare canonical "${PHOTON_RESOURCE_EXTENSION}: { type }" (ADS-0007).`,
        );
      } else {
        canonicalTarget = found;
      }
    }

    const nonResourceInputs: string[] = [];
    if (extValue.nonResourceInputs !== undefined) {
      const nriLoc = extLocation.child(["nonResourceInputs"]);
      if (role !== null && role !== "create") {
        emit(
          "non-resource-inputs-wrong-role",
          nriLoc,
          `${label} declares "${PHOTON_RESOURCE_EXTENSION}.nonResourceInputs" on role "${role}". "nonResourceInputs" is allowed only on role "create" (ADS-0007).`,
        );
      } else if (
        !Array.isArray(extValue.nonResourceInputs) ||
        extValue.nonResourceInputs.length === 0
      ) {
        emit(
          "non-resource-inputs-empty",
          nriLoc,
          `${label} "${PHOTON_RESOURCE_EXTENSION}.nonResourceInputs" must be a non-empty array of unique property names (ADS-0007).`,
        );
      } else {
        const seenInputs = new Set<string>();
        for (const item of extValue.nonResourceInputs) {
          if (typeof item !== "string" || item.trim().length === 0) {
            emit(
              "non-resource-inputs-item-type",
              nriLoc,
              `${label} "${PHOTON_RESOURCE_EXTENSION}.nonResourceInputs" must contain only non-empty property name strings (ADS-0007).`,
            );
            continue;
          }
          if (seenInputs.has(item)) {
            emit(
              `non-resource-inputs-duplicate:${item}`,
              nriLoc,
              `${label} "${PHOTON_RESOURCE_EXTENSION}.nonResourceInputs" contains duplicate property name "${item}" (ADS-0007).`,
            );
            continue;
          }
          seenInputs.add(item);
          nonResourceInputs.push(item);
        }
      }
    }

    if (derivedHeaderValid && role !== null && canonicalTarget !== null) {
      const canonicalLocation = ctx.location.child(["components", "schemas", canonicalTarget.name]);

      // Validate that each declared nonResourceInput exists on D and does NOT already exist on C.
      if (
        role === "create" &&
        nonResourceInputs.length > 0 &&
        reportAnnotationError &&
        !isIgnored
      ) {
        const dVariants = collectFlattenedObjectVariants(
          entry.schemaNode,
          ctx.resolve,
          entry.schemaLocation,
          COMPAT_VARIANT_OPTIONS,
        ).variants.filter((v) => v.typeConstraint.allowed.has("object"));
        const cVariants = collectFlattenedObjectVariants(
          canonicalTarget.node,
          ctx.resolve,
          canonicalLocation,
          COMPAT_VARIANT_OPTIONS,
        ).variants.filter((v) => v.typeConstraint.allowed.has("object"));

        for (const inputName of nonResourceInputs) {
          if (SERVER_MANAGED_CREATE_KEYS.has(inputName)) {
            emit(
              `non-resource-input-server-managed:${inputName}`,
              extLocation.child(["nonResourceInputs"]),
              `${label} lists reserved server-managed field "${inputName}" in "${PHOTON_RESOURCE_EXTENSION}.nonResourceInputs". Server-managed fields must not be accepted in creation payloads (ADS-0007).`,
            );
          }
          if (!dVariants.some((dv) => dv.properties.has(inputName))) {
            emit(
              `non-resource-input-missing:${inputName}`,
              extLocation.child(["nonResourceInputs"]),
              `${label} lists "${inputName}" in "${PHOTON_RESOURCE_EXTENSION}.nonResourceInputs", but "${inputName}" is not a declared property on ${label} (ADS-0007).`,
            );
          }
          if (cVariants.some((cv) => cv.properties.has(inputName))) {
            emit(
              `non-resource-input-on-canonical:${inputName}`,
              extLocation.child(["nonResourceInputs"]),
              `${label} lists "${inputName}" in "${PHOTON_RESOURCE_EXTENSION}.nonResourceInputs", but "${inputName}" already exists on canonical schema "${canonicalTarget.name}" (ADS-0007).`,
            );
          }
        }
      }

      if (unknownKeys.length === 0) {
        validDerived.push({
          entry,
          role,
          canonicalName: canonicalTarget.name,
          canonicalNode: canonicalTarget.node,
          canonicalLocation,
          nonResourceInputs,
        });
      }
    }
  }

  return validDerived;
}

export const ads0007ResourceAnnotationValid: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce: report }) => {
    analyzeResourceAnnotations(root, ctx, ignoreMatcher, report);
  },
  { requirePaths: false },
);

export const ads0007DerivedSchemaCompatibility: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce: report }) => {
    const derivedList = analyzeResourceAnnotations(root, ctx, ignoreMatcher);

    for (const item of derivedList) {
      const { entry, role, canonicalName, canonicalNode, canonicalLocation, nonResourceInputs } =
        item;
      const pointerCtx = extractPointerContext(entry.schemaLocation.pointer);
      if (isPointerContextIgnored(ignoreMatcher, pointerCtx)) {
        continue;
      }

      const topTypes = computeTypeConstraint(
        entry.schemaNode,
        ctx.resolve,
        entry.schemaLocation.source?.absoluteRef,
      ).allowed;
      const disallowedRootTypes = [...topTypes].filter(
        (t) => t !== "object" && (role === "patch" || t !== "null"),
      );
      if (topTypes.size === ALL_JSON_TYPE_SET.size || disallowedRootTypes.length > 0) {
        report(
          `derived-non-object:${role}`,
          entry.schemaLocation,
          `${entry.label} declares "${PHOTON_RESOURCE_EXTENSION}.role" "${role}" but allows non-object type "${formatTypeSummary(topTypes)}" (ADS-0007).`,
        );
        continue;
      }

      const dCollected = collectFlattenedObjectVariants(
        entry.schemaNode,
        ctx.resolve,
        entry.schemaLocation,
        COMPAT_VARIANT_OPTIONS,
      );
      const cCollected = collectFlattenedObjectVariants(
        canonicalNode,
        ctx.resolve,
        canonicalLocation,
        COMPAT_VARIANT_OPTIONS,
      );

      if (dCollected.truncated || cCollected.truncated) {
        report(
          `derived-variant-cap-exceeded:${role}`,
          entry.schemaLocation,
          `${entry.label} or canonical schema "${canonicalName}" exceeds the ${MAX_OBJECT_VARIANTS}-variant union analysis cap and could not be fully verified for "${role}" compatibility (ADS-0007).`,
        );
      }

      const dObjVariants = dCollected.variants.filter(
        (v) =>
          v.typeConstraint.allowed.has("object") && !isStrictlyNullConstraint(v.typeConstraint),
      );
      const cObjVariants = cCollected.variants.filter(
        (v) =>
          v.typeConstraint.allowed.has("object") && !isStrictlyNullConstraint(v.typeConstraint),
      );

      if (dObjVariants.length === 0) {
        report(
          `derived-no-object-variant:${role}`,
          entry.schemaLocation,
          `${entry.label} declares "${PHOTON_RESOURCE_EXTENSION}.role" "${role}" but resolves to no concrete object variant (ADS-0007).`,
        );
        continue;
      }
      if (cObjVariants.length === 0) {
        continue;
      }

      const nonResourceSet = role === "create" ? new Set<string>(nonResourceInputs) : undefined;
      const forbidReadOnly = role !== "slice";
      const serverManagedKeys =
        role === "create"
          ? SERVER_MANAGED_CREATE_KEYS
          : role === "patch" || role === "replace"
            ? SERVER_MANAGED_MUTATION_KEYS
            : undefined;

      for (const dv of dObjVariants) {
        const mismatches = checkVariantAgainstCanonicalVariants(dv, cObjVariants, ctx.resolve, {
          ...(nonResourceSet ? { excludedKeys: nonResourceSet } : {}),
          forbidReadOnly,
          ...(serverManagedKeys ? { serverManagedKeys } : {}),
        });

        for (const mismatch of mismatches) {
          const topKey = mismatch.path.split(/[.[]/)[0] ?? "";
          const prop = topKey ? dv.properties.get(topKey) : undefined;
          const loc = selectPropertyReportLocation(
            prop,
            entry.schemaLocation,
            entry.schemaLocation,
          );
          const extraHint =
            role === "create" && mismatch.reason === "does not exist on the canonical schema"
              ? ` (declare it in "${PHOTON_RESOURCE_EXTENSION}.nonResourceInputs" if it is an intentional non-resource creation input)`
              : "";
          const detail =
            mismatch.path === "(root)"
              ? mismatch.reason
              : `property "${mismatch.path}" ${mismatch.reason}`;
          report(
            `derived-compat:${role}:${mismatch.path}`,
            loc,
            `${entry.label} (role "${role}", canonical "${canonicalName}"): ${detail}${extraHint} (ADS-0007).`,
          );
        }

        if (role === "patch") {
          for (const violation of checkPatchObjectVariantConstraints(dv)) {
            if (violation.kind === "required" && violation.disallowedRequired) {
              const formatted = violation.disallowedRequired.map((name) => `"${name}"`).join(", ");
              report(
                `derived-patch-required:${formatted}`,
                entry.schemaLocation,
                `${entry.label} (role "patch", canonical "${canonicalName}") declares required top-level properties (${formatted}). Patch schemas must make mutable fields optional per RFC 7396 (ADS-0007).`,
              );
            } else if (violation.kind === "additional-properties") {
              report(
                "derived-patch-additional-properties",
                entry.schemaLocation,
                `${entry.label} (role "patch", canonical "${canonicalName}") does not forbid unknown fields. Set "additionalProperties: false" (or "unevaluatedProperties: false") (ADS-0007).`,
              );
            }
          }
          const nestedOpen = collectNestedOpenPatchObjectPaths(dv, ctx.resolve);
          if (nestedOpen.truncated) {
            report(
              `derived-variant-cap-exceeded:${role}`,
              entry.schemaLocation,
              `${entry.label} or canonical schema "${canonicalName}" exceeds the ${MAX_OBJECT_VARIANTS}-variant union analysis cap and could not be fully verified for "${role}" compatibility (ADS-0007).`,
            );
          }
          for (const nestedPath of nestedOpen.openPaths) {
            const topKey = nestedPath.split(".")[0] ?? "";
            const prop = topKey ? dv.properties.get(topKey) : undefined;
            const loc = selectPropertyReportLocation(
              prop,
              entry.schemaLocation,
              entry.schemaLocation,
            );
            report(
              `derived-patch-nested-additional-properties:${nestedPath}`,
              loc,
              `${entry.label} (role "patch", canonical "${canonicalName}") nested object "${nestedPath}" does not forbid unknown fields. Set "additionalProperties: false" (or "unevaluatedProperties: false") (ADS-0007).`,
            );
          }
        }
      }
    }
  },
  { requirePaths: false },
);

const UNION_ANNOTATION_KEYS = new Set<string>(["discriminator"]);

type ComponentCanonicalStatus =
  | { readonly kind: "canonical" }
  | { readonly kind: "missing" }
  | { readonly kind: "derived"; readonly role: DerivedResourceRole }
  | { readonly kind: "malformed" };

function classifyComponentCanonicalExtension(targetNode: UnknownRecord): ComponentCanonicalStatus {
  if (
    !Object.hasOwn(targetNode, PHOTON_RESOURCE_EXTENSION) ||
    targetNode[PHOTON_RESOURCE_EXTENSION] === undefined
  ) {
    return { kind: "missing" };
  }
  const ext = targetNode[PHOTON_RESOURCE_EXTENSION];
  if (isRecord(ext) && Object.hasOwn(ext, "type")) {
    return { kind: "canonical" };
  }
  if (isRecord(ext) && typeof ext.role === "string" && isValidDerivedResourceRole(ext.role)) {
    return { kind: "derived", role: ext.role };
  }
  return { kind: "malformed" };
}

function extractDirectLocalRef(
  schema: unknown,
  seen: ReadonlySet<unknown> = new Set(),
): string | null {
  if (!isRecord(schema) || seen.has(schema)) {
    return null;
  }
  if (typeof schema.$ref === "string") {
    return LOCAL_COMPONENT_SCHEMA_REF_RE.test(schema.$ref) ? schema.$ref : null;
  }
  if (Array.isArray(schema.allOf) && schema.allOf.length === 1) {
    const nextSeen = new Set(seen);
    nextSeen.add(schema);
    return extractDirectLocalRef(schema.allOf[0], nextSeen);
  }
  return null;
}

function resolveComponentRefTarget(
  schema: unknown,
  root: UnknownRecord,
  resolve: ResolverFn,
  from: string | undefined,
  rootSource: string | undefined,
): { readonly ref: ComponentRefIdentity; readonly targetNode: UnknownRecord | undefined } | null {
  const ref = extractSingleComponentRef(schema, resolve, from);
  if (!ref) {
    return null;
  }
  const isRootSource = from === undefined || from === rootSource;
  if (isRootSource) {
    const directLocalRef = extractDirectLocalRef(schema);
    if (directLocalRef) {
      const local = lookupLocalComponentSchema(root, directLocalRef);
      if (local && Object.hasOwn(local.node, PHOTON_RESOURCE_EXTENSION)) {
        return { ref, targetNode: local.node };
      }
    }
  }
  return { ref, targetNode: isRecord(ref.resolvedNode) ? ref.resolvedNode : undefined };
}

function extractPureUnionBranches(
  schema: unknown,
): { readonly keyword: "oneOf" | "anyOf"; readonly branches: readonly unknown[] } | null {
  if (!isRecord(schema)) {
    return null;
  }
  const hasOneOf = Array.isArray(schema.oneOf);
  const hasAnyOf = Array.isArray(schema.anyOf);
  if (hasOneOf === hasAnyOf) {
    return null;
  }
  const keyword = hasOneOf ? "oneOf" : "anyOf";
  const allowedOnly = Object.keys(schema).every(
    (key) =>
      key === keyword ||
      (key !== "$ref" && PURE_REF_ANNOTATION_KEYS.has(key)) ||
      UNION_ANNOTATION_KEYS.has(key) ||
      key.startsWith("x-"),
  );
  if (!allowedOnly) {
    return null;
  }
  return { keyword, branches: schema[keyword] as readonly unknown[] };
}

function collectUnionNonNullBranches(
  branches: readonly unknown[],
  resolve: ResolverFn,
  from: string | undefined,
  seen: ReadonlySet<unknown> = new Set(),
): unknown[] {
  const leaves: unknown[] = [];
  for (const branch of branches) {
    if (isRecord(branch) && seen.has(branch)) {
      continue;
    }
    const nested = extractPureUnionBranches(branch);
    if (nested) {
      const nextSeen = new Set(seen);
      nextSeen.add(branch);
      leaves.push(...collectUnionNonNullBranches(nested.branches, resolve, from, nextSeen));
      continue;
    }
    if (isStrictlyNullConstraint(computeTypeConstraint(branch, resolve, from))) {
      continue;
    }
    leaves.push(branch);
  }
  return leaves;
}

export const ads0007CanonicalResourceAnnotated: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce: report }) => {
    const { entries } = collectIndexedPaths(root, ctx);
    const rootSource = ctx.location.source?.absoluteRef;

    const reportComponentStatus = (
      pathTemplate: string,
      mediaType: string,
      reportLoc: RedoclyLocation,
      refName: string,
      status: ComponentCanonicalStatus,
      branchPrefix?: string,
    ): void => {
      const subject = branchPrefix
        ? `${branchPrefix} component schema "${refName}"`
        : `response component schema "${refName}"`;
      if (status.kind === "missing") {
        report(
          `canonical-missing:${mediaType}:${refName}`,
          reportLoc,
          `GET "${pathTemplate}" (200 ${mediaType}) ${subject} must declare canonical "${PHOTON_RESOURCE_EXTENSION}: { type }" (ADS-0007).`,
        );
      } else if (status.kind === "derived") {
        report(
          `canonical-derived-role:${mediaType}:${refName}`,
          reportLoc,
          `GET "${pathTemplate}" (200 ${mediaType}) ${subject} declares derived "${PHOTON_RESOURCE_EXTENSION}.role" "${status.role}" instead of canonical "${PHOTON_RESOURCE_EXTENSION}: { type }" (ADS-0007).`,
        );
      }
    };

    for (const entry of entries) {
      const { pathTemplate, segments, pathItem } = entry;
      if (!isRecord(pathItem.get) || segments.length === 0) {
        continue;
      }
      const lastSegment = segments[segments.length - 1] ?? "";
      const isAddressableItem = isParamSegment(lastSegment);
      const hasPatchOrPut = isRecord(pathItem.patch) || isRecord(pathItem.put);
      const isMutableSingleton = isMutableSingletonPath(entry);
      if (!isAddressableItem && !isMutableSingleton) {
        continue;
      }
      const isPatchOrPutSingleton = isMutableSingleton && hasPatchOrPut;
      if (ignoreMatcher.isIgnored({ path: pathTemplate, method: "get" })) {
        continue;
      }

      const getLoc = entry.operationLocation("get");
      const responses = extractOperationJsonResponseSchemas(
        pathItem.get,
        getLoc,
        ctx.resolve,
        ["200"],
        { firstMatchingOnly: false, includeMissingSchema: true },
      );
      if (responses.length === 0) {
        continue;
      }

      for (const resp of responses) {
        const reportLoc = responseReportLocation(entry, "get", resp);
        if (resp.schema === undefined || resp.schema === null) {
          report(
            `canonical-missing-schema:${resp.mediaType}`,
            reportLoc,
            `GET "${pathTemplate}" (200 ${resp.mediaType}) response must declare a schema referencing a named component under "#/components/schemas/<Name>" with canonical "${PHOTON_RESOURCE_EXTENSION}: { type }" (ADS-0007).`,
          );
          continue;
        }
        if (
          isStrictCollectionEnvelopeSchema(resp.schema, resp.schemaLocation, ctx.resolve, {
            requireCollectionSignal: isPatchOrPutSingleton,
          })
        ) {
          continue;
        }
        const from = resp.schemaLocation.source?.absoluteRef;
        const topTarget = resolveComponentRefTarget(
          resp.schema,
          root,
          ctx.resolve,
          from,
          rootSource,
        );
        if (topTarget) {
          if (
            ignoreMatcher.isIgnored({
              path: pathTemplate,
              method: "get",
              schema: topTarget.ref.name,
            })
          ) {
            continue;
          }
          if (!topTarget.targetNode) {
            continue;
          }
          reportComponentStatus(
            pathTemplate,
            resp.mediaType,
            reportLoc,
            topTarget.ref.name,
            classifyComponentCanonicalExtension(topTarget.targetNode),
          );
          continue;
        }

        const union = extractPureUnionBranches(resp.schema);
        if (union) {
          const leafBranches = collectUnionNonNullBranches(union.branches, ctx.resolve, from);
          if (leafBranches.length > 0) {
            for (const [index, branch] of leafBranches.entries()) {
              const branchTarget = resolveComponentRefTarget(
                branch,
                root,
                ctx.resolve,
                from,
                rootSource,
              );
              if (!branchTarget) {
                report(
                  `canonical-union-inline:${resp.mediaType}:${union.keyword}:${index}`,
                  reportLoc,
                  `GET "${pathTemplate}" (200 ${resp.mediaType}) "${union.keyword}" branch ${index} must reference a named component schema under "#/components/schemas/<Name>" declaring canonical "${PHOTON_RESOURCE_EXTENSION}: { type }" rather than an inline schema (ADS-0007).`,
                );
                continue;
              }
              if (
                ignoreMatcher.isIgnored({
                  path: pathTemplate,
                  method: "get",
                  schema: branchTarget.ref.name,
                })
              ) {
                continue;
              }
              if (!branchTarget.targetNode) {
                continue;
              }
              reportComponentStatus(
                pathTemplate,
                resp.mediaType,
                reportLoc,
                branchTarget.ref.name,
                classifyComponentCanonicalExtension(branchTarget.targetNode),
                `"${union.keyword}" branch`,
              );
            }
            continue;
          }
        }

        report(
          `canonical-inline:${resp.mediaType}`,
          reportLoc,
          `GET "${pathTemplate}" (200 ${resp.mediaType}) response must reference a named component schema under "#/components/schemas/<Name>" declaring canonical "${PHOTON_RESOURCE_EXTENSION}: { type }" rather than an inline schema (ADS-0007).`,
        );
      }
    }
  },
);

export type ResponseExtensionValidationResult =
  | { readonly valid: true; readonly kind: ResponseKind }
  | { readonly valid: false; readonly errors: readonly string[] };

export function isResponseKind(value: unknown): value is ResponseKind {
  return typeof value === "string" && RESPONSE_KIND_SET.has(value);
}

export function validateResponseExtension(value: unknown): ResponseExtensionValidationResult {
  const kinds = RESPONSE_KINDS.map((kind) => `"${kind}"`).join(", ");
  if (!isRecord(value)) {
    return {
      valid: false,
      errors: [`must be an object with one "kind" key set to one of ${kinds}`],
    };
  }
  const errors: string[] = [];
  const { kind } = value;
  if (!isResponseKind(kind)) {
    errors.push(
      kind === undefined
        ? `must declare "kind" as one of ${kinds}`
        : `"kind" must be one of ${kinds}, not ${JSON.stringify(kind)}`,
    );
  }
  const extraKeys = Object.keys(value)
    .filter((key) => key !== "kind")
    .sort();
  if (extraKeys.length > 0) {
    errors.push(
      `contains unsupported key(s) ${extraKeys.map((key) => `"${key}"`).join(", ")}; only "kind" is allowed`,
    );
  }
  return isResponseKind(kind) && errors.length === 0
    ? { valid: true, kind }
    : { valid: false, errors };
}

interface OperationResponse {
  readonly entry: IndexedPathEntry;
  readonly method: HttpMethod;
  readonly statusCode: string;
  readonly responses: UnknownRecord;
  readonly rawResponse: unknown;
  readonly usageLocation: RedoclyLocation;
  readonly usageKeyLocation: RedoclyLocation;
  readonly label: string;
  readonly jsonEntries: readonly ResponseJsonSchemaEntry[];
}

function forEachOperationResponse(
  entries: readonly IndexedPathEntry[],
  resolve: ResolverFn,
  ignoreMatcher: RuleIgnoreMatcher,
  visit: (response: OperationResponse) => void,
): void {
  for (const entry of entries) {
    for (const method of HTTP_METHODS) {
      const op = entry.pathItem[method];
      // A HEAD response never carries a body, so there is nothing to declare or classify.
      if (
        method === "head" ||
        !isRecord(op) ||
        !isRecord(op.responses) ||
        isUndocumentedOperation(op) ||
        ignoreMatcher.isIgnored({ path: entry.pathTemplate, method })
      ) {
        continue;
      }
      const opLocation = entry.operationLocation(method);
      for (const [statusCode, rawResponse] of Object.entries(op.responses)) {
        if (statusCode.toLowerCase().startsWith("x-")) {
          continue;
        }
        const usageLocation = opLocation.child(["responses", statusCode]);
        visit({
          entry,
          method,
          statusCode,
          responses: op.responses,
          rawResponse,
          usageLocation,
          usageKeyLocation: entry.isOperationFromRef(method)
            ? entry.operationReportLocation(method)
            : usageLocation.key(),
          label: `${method.toUpperCase()} "${entry.pathTemplate}" (${statusCode})`,
          jsonEntries: extractResponseJsonSchemas(rawResponse, usageLocation, resolve, statusCode, {
            includeMissingSchema: true,
          }),
        });
      }
    }
  }
}

export const ads0007SuccessResponseBody: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce: report }) => {
    const { entries } = collectIndexedPaths(root, ctx);
    forEachOperationResponse(entries, ctx.resolve, ignoreMatcher, (response) => {
      const { statusCode, responses, label, usageKeyLocation } = response;
      if (!SUCCESS_STATUS_RE.test(statusCode)) {
        return;
      }
      const inspected = inspectResponseContent(
        response.rawResponse,
        response.usageLocation,
        ctx.resolve,
      );
      if (!inspected) {
        return;
      }
      if (!inspected.hasContent) {
        const coversBodyStatus =
          statusCode === "200" ||
          statusCode === "201" ||
          (statusCode.toUpperCase() === "2XX" &&
            (responses["200"] === undefined || responses["201"] === undefined));
        if (coversBodyStatus) {
          report(
            `success-body-missing:${label}`,
            usageKeyLocation,
            `${label} response must declare "content" with the schema of its body. If the operation returns no body, declare "204" instead (ADS-0007).`,
          );
        }
        return;
      }
      for (const jsonEntry of response.jsonEntries) {
        if (jsonEntry.schema === undefined || jsonEntry.schema === null) {
          report(
            `success-body-schema:${label}:${jsonEntry.mediaType}`,
            usageKeyLocation,
            `${label} "${jsonEntry.mediaType}" content must declare a "schema" that describes the response body (ADS-0007).`,
          );
        }
      }
    });
  },
);

type ResourceSchemaLeaf =
  | { readonly status: "canonical" | "slice" | "unresolved" }
  | { readonly status: "input"; readonly name: string; readonly role: DerivedResourceRole }
  | {
      readonly status: "unannotated";
      readonly name: string | undefined;
      readonly schema: unknown;
      readonly from: string | undefined;
    };

interface ResourceSchemaContext {
  readonly root: UnknownRecord;
  readonly resolve: ResolverFn;
  readonly rootSource: string | undefined;
}

/**
 * The pagination fields of ADS-0006. Keys such as `count` and `meta` are not among them, because a
 * result can report them beside an array that is not a list of resources.
 */
const PAGINATION_RESPONSE_KEYS: ReadonlySet<string> = new Set([
  "nextPageToken",
  ...BANNED_PAGINATION_RESPONSE_PROPERTIES,
]);

/** A union that also says `type: object` has the same branches as one that does not. */
function withoutObjectType(schema: unknown): unknown {
  if (!isRecord(schema) || ![schema.type].flat().includes("object")) {
    return schema;
  }
  const { type: _type, ...rest } = schema;
  return rest;
}

/**
 * Follows references, single-member `allOf` wrappers, and unions from a response schema to the
 * component schemas it returns, and says what each one's `x-photon-resource` declares.
 */
function collectResourceSchemaLeaves(
  schema: unknown,
  from: string | undefined,
  context: ResourceSchemaContext,
  name?: string,
  seen: ReadonlySet<unknown> = new Set(),
): ResourceSchemaLeaf[] {
  if (seen.has(schema)) {
    return [];
  }
  const nextSeen = new Set(seen).add(schema);
  const target = resolveComponentRefTarget(
    schema,
    context.root,
    context.resolve,
    from,
    context.rootSource,
  );
  if (target) {
    if (!target.targetNode) {
      return [{ status: "unresolved" }];
    }
    const component = classifyComponentCanonicalExtension(target.targetNode);
    if (component.kind === "missing") {
      return collectResourceSchemaLeaves(
        target.targetNode,
        target.ref.resolvedSource ?? from,
        context,
        target.ref.name,
        nextSeen,
      );
    }
    if (component.kind === "derived") {
      return component.role === "slice"
        ? [{ status: "slice" }]
        : [{ status: "input", name: target.ref.name, role: component.role }];
    }
    return [{ status: component.kind === "malformed" ? "unresolved" : "canonical" }];
  }
  const union = extractPureUnionBranches(withoutObjectType(schema));
  if (union) {
    const branches = collectUnionNonNullBranches(union.branches, context.resolve, from);
    if (branches.length > 0) {
      return branches.flatMap((branch) =>
        collectResourceSchemaLeaves(branch, from, context, undefined, nextSeen),
      );
    }
  }
  return [{ status: "unannotated", name, schema, from }];
}

interface SchemaWithSource {
  readonly schema: unknown;
  readonly from: string | undefined;
}

/** The canonical resource schemas that a schema extends through `allOf` or beside a `$ref`. */
function collectExtendedCanonicalSchemas(
  schema: unknown,
  from: string | undefined,
  context: ResourceSchemaContext,
  seen: ReadonlySet<unknown> = new Set(),
): SchemaWithSource[] {
  if (!isRecord(schema) || seen.has(schema)) {
    return [];
  }
  const nextSeen = new Set(seen).add(schema);
  const members = [
    ...(typeof schema.$ref === "string" ? [{ $ref: schema.$ref }] : []),
    ...(Array.isArray(schema.allOf) ? schema.allOf : []),
  ];
  return members.flatMap((member): SchemaWithSource[] => {
    const leaves = collectResourceSchemaLeaves(member, from, context);
    if (leaves.length > 0 && leaves.every((leaf) => leaf.status === "canonical")) {
      return [{ schema: member, from }];
    }
    if (isRecord(member) && typeof member.$ref === "string") {
      const resolved = safeResolveSchema(context.resolve, member, from);
      return collectExtendedCanonicalSchemas(
        resolved?.node,
        resolved?.location?.source?.absoluteRef ?? from,
        context,
        nextSeen,
      );
    }
    return collectExtendedCanonicalSchemas(member, from, context, nextSeen);
  });
}

function collectNonNullVariants(
  { schema, from }: SchemaWithSource,
  resolve: ResolverFn,
): FlattenedObjectVariant[] {
  return collectFlattenedObjectVariants(
    schema,
    resolve,
    undefined,
    COMPAT_VARIANT_OPTIONS,
    from,
  ).variants.filter((variant) => !isStrictlyNullConstraint(variant.typeConstraint));
}

/** Whether a schema is a canonical resource, or a narrower form of it, plus any allowed flat secrets. */
function matchesCanonicalSchema(
  schema: SchemaWithSource,
  canonical: SchemaWithSource,
  resolve: ResolverFn,
  options: { readonly allowCreationSecret: boolean; readonly requireAddedField: boolean },
): boolean {
  const variants = collectNonNullVariants(schema, resolve);
  const canonicalVariants = collectNonNullVariants(canonical, resolve).filter((variant) =>
    variant.typeConstraint.allowed.has("object"),
  );
  if (variants.length === 0 || canonicalVariants.length === 0) {
    return false;
  }
  const addsField = variants.some((variant) =>
    [...variant.properties.keys()].some((key) =>
      canonicalVariants.every((candidate) => !candidate.properties.has(key)),
    ),
  );
  return (
    (addsField || !options.requireAddedField) &&
    checkResponseVariantsCompatibleWithCanonical(variants, canonicalVariants, resolve, {
      allowCreationSecret: options.allowCreationSecret,
    }).length === 0
  );
}

function isCollectionResponseSchema(
  schema: unknown,
  schemaLocation: RedoclyLocation,
  resolve: ResolverFn,
): boolean {
  if (isStrictCollectionEnvelopeSchema(schema, schemaLocation, resolve)) {
    return true;
  }
  const variants = collectNonNullVariants(
    { schema, from: schemaLocation.source?.absoluteRef },
    resolve,
  );
  return (
    variants.length > 0 &&
    variants.every(
      (variant) =>
        extractCollectionInfo(variant, resolve, {
          requireScalarId: false,
          allowNonObjectMetadata: true,
          variantOptions: COMPAT_VARIANT_OPTIONS,
        }) !== null,
    )
  );
}

function isMutableSingletonPath(entry: IndexedPathEntry): boolean {
  const lastSegment = entry.segments[entry.segments.length - 1];
  return (
    lastSegment !== undefined &&
    !isParamSegment(lastSegment) &&
    !QUERY_OR_ACTION_POST_SEGMENTS.has(lastSegment.toLowerCase()) &&
    (["patch", "put", "delete"] as const).some((method) => isRecord(entry.pathItem[method]))
  );
}

function pairedResponseKey(
  entry: IndexedPathEntry,
  method: string,
  statusCode: string,
  mediaType: string,
): string {
  return JSON.stringify([entry.pathTemplate, method, statusCode, mediaType]);
}

export const ads0007ResponseClassification: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce: report }) => {
    const { entries, byStructuralKey } = collectIndexedPaths(root, ctx);
    const context: ResourceSchemaContext = {
      root,
      resolve: ctx.resolve,
      rootSource: ctx.location.source?.absoluteRef,
    };
    const pairedResponses = new Map<string, CanonicalPairedResponse>();
    forEachCanonicalPairedResponse(
      entries,
      byStructuralKey,
      ctx.resolve,
      ignoreMatcher,
      (paired) => {
        const { entry, method, statusCode, response } = paired;
        pairedResponses.set(
          pairedResponseKey(entry, method, statusCode, response.mediaType),
          paired,
        );
      },
    );

    const checkResource = (
      { method, statusCode, label }: OperationResponse,
      resp: ResponseJsonSchemaEntry,
      reportLocation: RedoclyLocation,
      paired: CanonicalPairedResponse | undefined,
    ): void => {
      const from = resp.schemaLocation.source?.absoluteRef;
      const isCreation =
        (method === "post" && SYNC_SUCCESS_STATUS_SET.has(statusCode)) ||
        (method === "put" && statusCode === "201");
      const pairedCanonicals: SchemaWithSource[] = paired?.allowCreationSecret
        ? paired.canonicals
            .map((canon) => ({
              schema: canon.schema,
              from: canon.schemaLocation.source?.absoluteRef,
            }))
            .filter((canon) =>
              collectResourceSchemaLeaves(canon.schema, canon.from, context).every(
                (leaf) => leaf.status === "canonical",
              ),
            )
        : [];
      for (const leaf of collectResourceSchemaLeaves(resp.schema, from, context)) {
        if (leaf.status === "input") {
          report(
            `classification-resource-input:${label}:${resp.mediaType}:${leaf.name}`,
            reportLocation,
            `${label} declares kind "resource", but "${leaf.name}" is a "${leaf.role}" request schema. Return the canonical resource schema or a "slice" of it (ADS-0007).`,
          );
          continue;
        }
        if (leaf.status !== "unannotated") {
          continue;
        }
        const extended = collectExtendedCanonicalSchemas(leaf.schema, leaf.from, context);
        if (
          extended.some((canonical) =>
            matchesCanonicalSchema(leaf, canonical, ctx.resolve, {
              allowCreationSecret: isCreation,
              requireAddedField: false,
            }),
          ) ||
          // A flat copy of the canonical fields is accepted only when a secret makes it differ.
          pairedCanonicals.some((canonical) =>
            matchesCanonicalSchema(leaf, canonical, ctx.resolve, {
              allowCreationSecret: true,
              requireAddedField: true,
            }),
          )
        ) {
          continue;
        }
        const subject = leaf.name ? `component schema "${leaf.name}"` : "an inline schema";
        report(
          `classification-resource-unannotated:${label}:${resp.mediaType}:${leaf.name ?? ""}`,
          reportLocation,
          `${label} declares kind "resource", but its body includes ${subject} without "${PHOTON_RESOURCE_EXTENSION}". Return the named component that declares it, or declare it on this resource's component${isCreation ? ". A creation response may add only flat one-time secret fields to that component" : ""}. If the body is not a single resource, declare kind "collection" or "result" (ADS-0007).`,
        );
      }
    };

    const checkCollection = (
      { label }: OperationResponse,
      resp: ResponseJsonSchemaEntry,
      reportLocation: RedoclyLocation,
    ): void => {
      const leaves = collectResourceSchemaLeaves(
        resp.schema,
        resp.schemaLocation.source?.absoluteRef,
        context,
      );
      if (leaves.some((leaf) => leaf.status === "unresolved")) {
        return;
      }
      if (leaves.some((leaf) => leaf.status !== "unannotated")) {
        report(
          `classification-collection-resource:${label}:${resp.mediaType}`,
          reportLocation,
          `${label} declares kind "collection", but its schema declares "${PHOTON_RESOURCE_EXTENSION}", which marks a single resource. Declare kind "resource", or return a list envelope whose items are the resource (ADS-0007).`,
        );
      } else if (!isCollectionResponseSchema(resp.schema, resp.schemaLocation, ctx.resolve)) {
        report(
          `classification-collection-envelope:${label}:${resp.mediaType}`,
          reportLocation,
          `${label} declares kind "collection", but its schema is not a list envelope: an object without "id" that holds one array of items, such as "items", beside optional pagination or scalar fields. Declare kind "resource" or "result" (ADS-0007).`,
        );
      }
    };

    const checkResult = (
      { entry, method, statusCode, label }: OperationResponse,
      resp: ResponseJsonSchemaEntry,
      reportLocation: RedoclyLocation,
      kindLocation: RedoclyLocation,
      paired: CanonicalPairedResponse | undefined,
    ): void => {
      const reportResult = (reason: string): void => {
        report(
          `classification-result:${label}`,
          kindLocation,
          `${label} declares kind "result", but ${reason} (ADS-0007).`,
        );
      };
      if (method === "get" && SYNC_SUCCESS_STATUS_SET.has(statusCode)) {
        const isItem = isParamSegment(entry.segments[entry.segments.length - 1] ?? "");
        const readsResource = isItem || isMutableSingletonPath(entry);
        if (
          resp.schema !== undefined &&
          isStrictCollectionEnvelopeSchema(resp.schema, resp.schemaLocation, ctx.resolve, {
            requireCollectionSignal: !readsResource,
            signalKeys: PAGINATION_RESPONSE_KEYS,
          })
        ) {
          reportResult('this GET returns a list envelope. Declare kind "collection"');
          return;
        }
        if (readsResource) {
          reportResult(
            `a GET on a ${isItem ? "single-resource path" : "path that also defines PATCH, PUT, or DELETE"} returns the resource itself. Declare kind "resource" and return the schema that declares "${PHOTON_RESOURCE_EXTENSION}"`,
          );
          return;
        }
      }
      if (paired) {
        const canonicalPaths = [
          ...new Set(paired.canonicals.map((canon) => `"${canon.pathTemplate}"`)),
        ].join(", ");
        reportResult(
          `it is a synchronous write to the resource that GET ${canonicalPaths} reads. Declare kind "resource" and return that resource`,
        );
        return;
      }
      if (resp.schema === undefined) {
        return;
      }
      const from = resp.schemaLocation.source?.absoluteRef;
      if (
        collectResourceSchemaLeaves(resp.schema, from, context).some(
          (leaf) => leaf.status !== "unannotated" && leaf.status !== "unresolved",
        ) ||
        collectEmbeddedResourceAnnotations(resp.schema, ctx.resolve, from).length > 0
      ) {
        report(
          `classification-result-resource:${label}:${resp.mediaType}`,
          reportLocation,
          `${label} declares kind "result", but its top-level schema, or a schema it combines with "allOf", "oneOf", or "anyOf", declares "${PHOTON_RESOURCE_EXTENSION}". Declare kind "resource", or move the resource into a field of the result (ADS-0007).`,
        );
        return;
      }
      if (
        isOperationResponseVariants(
          collectNonNullVariants({ schema: resp.schema, from }, ctx.resolve),
          ctx.resolve,
        )
      ) {
        report(
          `classification-result-operation:${label}:${resp.mediaType}`,
          reportLocation,
          `${label} declares kind "result", but it returns an Operation (ADS-0004), which is a resource. Declare kind "resource" and return the Operation schema that declares "${PHOTON_RESOURCE_EXTENSION}" (ADS-0007).`,
        );
      }
    };

    forEachDocumentSchema(root, ctx, (node, loc, componentSchemaName) => {
      if (
        Object.hasOwn(node, PHOTON_RESPONSE_EXTENSION) &&
        !isPointerContextIgnored(ignoreMatcher, extractPointerContext(loc.pointer))
      ) {
        report(
          "classification-on-schema",
          loc.child([PHOTON_RESPONSE_EXTENSION]).key(),
          `${schemaLabel(loc, componentSchemaName)} must not declare "${PHOTON_RESPONSE_EXTENSION}". Declare it on the Response Object that returns the schema (ADS-0007).`,
        );
      }
    });

    forEachOperationResponse(entries, ctx.resolve, ignoreMatcher, (response) => {
      const { entry, method, statusCode, label, usageLocation, usageKeyLocation, jsonEntries } =
        response;
      const collected = collectResponseRefLayers(response.rawResponse, usageLocation, ctx.resolve);
      if (!collected) {
        return;
      }
      const declarations = collected.layers
        .filter((layer) => Object.hasOwn(layer.node, PHOTON_RESPONSE_EXTENSION))
        .map((layer) => ({
          value: layer.node[PHOTON_RESPONSE_EXTENSION],
          location:
            layer.fromRef || entry.isOperationFromRef(method)
              ? usageKeyLocation
              : usageLocation.child([PHOTON_RESPONSE_EXTENSION]).key(),
        }));
      const [first] = declarations;

      if (!SUCCESS_STATUS_RE.test(statusCode)) {
        if (first) {
          report(
            `classification-non-2xx:${label}`,
            first.location,
            `${label} must not declare "${PHOTON_RESPONSE_EXTENSION}". It classifies only 2xx JSON responses, so remove it here (ADS-0007).`,
          );
        }
        return;
      }
      if (!collected.resolvedOk) {
        return;
      }
      if (jsonEntries.length === 0) {
        if (first) {
          report(
            `classification-no-json:${label}`,
            first.location,
            `${label} must not declare "${PHOTON_RESPONSE_EXTENSION}", because the response declares no JSON content to classify. Remove it, or declare the JSON body under "content" (ADS-0007).`,
          );
        }
        return;
      }
      if (!first) {
        report(
          `classification-missing:${label}`,
          usageKeyLocation,
          `${label} response must declare "${PHOTON_RESPONSE_EXTENSION}: { kind }" with kind "resource" (a single resource or Operation), "collection" (a list envelope), or "result" (any other outcome) (ADS-0007).`,
        );
        return;
      }

      const kinds = new Set<ResponseKind>();
      let hasInvalid = false;
      for (const declaration of declarations) {
        const validation = validateResponseExtension(declaration.value);
        if (validation.valid) {
          kinds.add(validation.kind);
          continue;
        }
        hasInvalid = true;
        for (const error of validation.errors) {
          report(
            `classification-invalid:${label}:${error}`,
            declaration.location,
            `${label} has an invalid "${PHOTON_RESPONSE_EXTENSION}": ${error} (ADS-0007).`,
          );
        }
      }
      if (hasInvalid) {
        return;
      }
      const [kind] = kinds;
      if (kinds.size > 1 || kind === undefined) {
        report(
          `classification-conflict:${label}`,
          first.location,
          `${label} declares different "${PHOTON_RESPONSE_EXTENSION}" kinds beside its "$ref" and on the referenced response. Declare the kind once, on the referenced response (ADS-0007).`,
        );
        return;
      }

      for (const resp of jsonEntries) {
        const paired = pairedResponses.get(
          pairedResponseKey(entry, method, statusCode, resp.mediaType),
        );
        const reportLocation = responseReportLocation(entry, method, resp);
        if (kind === "result") {
          checkResult(response, resp, reportLocation, first.location, paired);
        } else if (resp.schema === undefined) {
        } else if (kind === "resource") {
          checkResource(response, resp, reportLocation, paired);
        } else {
          checkCollection(response, resp, reportLocation);
        }
      }
    });
  },
);

export const ads0007Rules: Record<string, RedoclyOas3Rule> = {
  "ads-0007-response-representation-consistency": ads0007ResponseRepresentationConsistency,
  "ads-0007-collection-slice-subset": ads0007CollectionSliceSubset,
  "ads-0007-mutation-input-symmetry": ads0007MutationInputSymmetry,
  "ads-0007-resource-annotation-valid": ads0007ResourceAnnotationValid,
  "ads-0007-derived-schema-compatibility": ads0007DerivedSchemaCompatibility,
  "ads-0007-no-polymorphic-expand": ads0007NoPolymorphicExpand,
  "ads-0007-canonical-resource-annotated": ads0007CanonicalResourceAnnotated,
  "ads-0007-success-response-body": ads0007SuccessResponseBody,
  "ads-0007-response-classification": ads0007ResponseClassification,
};
