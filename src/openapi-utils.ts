import { createRuleIgnoreMatcher, HTTP_METHODS, type RuleIgnoreMatcher } from "./ignore.js";
import {
  getRefIntermediateHops,
  isRecord,
  locationKey,
  type ResolverFn,
  resolveRecordWithLocation,
  safeResolveRecord,
  type UnknownRecord,
  unescapeJsonPointerToken,
} from "./schema-utils.js";
import type { RedoclyLocation, RedoclyOas3Rule, RedoclyUserContext } from "./types.js";

export const JSON_MEDIA_TYPE_RE =
  /^application\/(?!problem\+json(?:\s*;|$))(?:[^;]+\+)?json(?:\s*;|$)/i;
export const EXACT_2XX_STATUS_RE = /^2\d\d$/;
export const PHOTON_DOCUMENTED_EXTENSION = "x-photon-documented";

const INTERNAL_CALLBACK_PREFIX = "/v1/internal/";
const COMPONENT_PATH_ITEM_REF_RE = /^#\/components\/pathItems\/([^/]+)$/;
const COMPONENT_PATH_ITEM_PARAMS_POINTER_RE = /^#?\/components\/pathItems\/([^/]+)\/parameters$/;
const COMPONENT_PATH_ITEM_OP_POINTER_RE =
  /^#?\/components\/pathItems\/([^/]+)\/([^/]+)(?:\/([^/]+))?(?:\/|$)/;
const NON_NEGATIVE_INT_RE = /^\d+$/;
const STATUS_RANGE_RE = /^([1-5])XX$/i;
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const EMPTY_LOCATION_MAP: ReadonlyMap<string, RedoclyLocation> = new Map();

export function isValidInternalCallbackPath(pathTemplate: string): boolean {
  if (!pathTemplate.startsWith(INTERNAL_CALLBACK_PREFIX)) {
    return false;
  }
  const suffix = pathTemplate.slice(INTERNAL_CALLBACK_PREFIX.length);
  return suffix.split("/").some((segment) => segment.trim().length > 0);
}

export function isUndocumentedOperation(operation: unknown): boolean {
  return isRecord(operation) && operation[PHOTON_DOCUMENTED_EXTENSION] === false;
}

export function isSyntheticInternalOperation(pathTemplate: string, operation: unknown): boolean {
  return isValidInternalCallbackPath(pathTemplate) && isUndocumentedOperation(operation);
}

export function everyDeclaredPathOperation(
  pathItem: unknown,
  predicate: (method: string, operation: UnknownRecord) => boolean,
): boolean {
  if (!isRecord(pathItem)) {
    return false;
  }
  let hasOperation = false;
  for (const method of HTTP_METHODS) {
    const operation = pathItem[method];
    if (!isRecord(operation)) {
      continue;
    }
    hasOperation = true;
    if (!predicate(method, operation)) {
      return false;
    }
  }
  return hasOperation;
}

export function isSyntheticInternalPathItem(pathTemplate: string, pathItem: unknown): boolean {
  return (
    isValidInternalCallbackPath(pathTemplate) &&
    everyDeclaredPathOperation(pathItem, (_method, operation) => isUndocumentedOperation(operation))
  );
}

export function isPathItemSkippedOrIgnored(
  pathTemplate: string,
  pathItem: unknown,
  ignoreMatcher: RuleIgnoreMatcher,
): boolean {
  if (ignoreMatcher.isIgnored({ path: pathTemplate })) {
    return true;
  }
  return everyDeclaredPathOperation(
    pathItem,
    (method, operation) =>
      isSyntheticInternalOperation(pathTemplate, operation) ||
      ignoreMatcher.isIgnored({ path: pathTemplate, method }),
  );
}

function decodePointerToken(rawToken: string): string {
  try {
    return unescapeJsonPointerToken(decodeURIComponent(rawToken));
  } catch {
    return unescapeJsonPointerToken(rawToken);
  }
}

function componentPathItemNameFromRef(ref: unknown): string | null {
  if (typeof ref !== "string") {
    return null;
  }
  const match = COMPONENT_PATH_ITEM_REF_RE.exec(ref);
  return match?.[1] ? decodePointerToken(match[1]) : null;
}

export interface SyntheticComponentPathItemIndex {
  readonly internalOnlyNames: ReadonlySet<string>;
  readonly exemptParameterIndicesByComponent: ReadonlyMap<string, ReadonlySet<number>>;
}

const EMPTY_SYNTHETIC_COMPONENT_INDEX: SyntheticComponentPathItemIndex = {
  internalOnlyNames: EMPTY_STRING_SET,
  exemptParameterIndicesByComponent: new Map(),
};

function resolveParameterDedupeKey(
  resolve: ResolverFn,
  rawParam: unknown,
  fallbackLocation: RedoclyLocation,
): string | null {
  const resolved = resolveRecordWithLocation(resolve, rawParam, fallbackLocation);
  if (!resolved || typeof resolved.node.name !== "string" || typeof resolved.node.in !== "string") {
    return null;
  }
  return parameterDedupeKey(resolved.node.in, resolved.node.name);
}

export function collectInternalOnlyComponentPathItems(
  root: UnknownRecord,
  ctx: RedoclyUserContext,
): SyntheticComponentPathItemIndex {
  const componentPathItems =
    isRecord(root.components) && isRecord(root.components.pathItems)
      ? root.components.pathItems
      : null;
  if (!componentPathItems) {
    return EMPTY_SYNTHETIC_COMPONENT_INDEX;
  }

  const rootSource = ctx.location.source?.absoluteRef;
  const resolveLocalPathItemRefs = (ref: unknown): string[] => {
    const direct = componentPathItemNameFromRef(ref);
    if (direct !== null) {
      return [direct];
    }
    if (typeof ref !== "string") {
      return [];
    }
    try {
      const resolved = ctx.resolve({ $ref: ref }, rootSource);
      if (resolved.error) {
        return [];
      }
      const names: string[] = [];
      const addLocation = (loc: RedoclyLocation | undefined): void => {
        if (!loc || (rootSource !== undefined && loc.source?.absoluteRef !== rootSource)) {
          return;
        }
        const name = componentPathItemNameFromRef(loc.pointer);
        if (name !== null && !names.includes(name)) {
          names.push(name);
        }
      };
      if (resolved.chain) {
        for (const hop of resolved.chain) {
          addLocation(hop.location);
        }
      }
      addLocation(resolved.location);
      return names;
    } catch {
      return [];
    }
  };

  const usedByInternal = new Set<string>();
  const usedByOther = new Set<string>();
  const seenCallbacks = new Set<unknown>();

  const markChain = (startName: string, target: Set<string>): void => {
    const queue = [startName];
    while (queue.length > 0) {
      const current = queue.pop();
      if (current === undefined || target.has(current)) {
        continue;
      }
      target.add(current);
      const node: unknown = componentPathItems[current];
      if (isRecord(node) && node.$ref !== undefined) {
        for (const next of resolveLocalPathItemRefs(node.$ref)) {
          if (!target.has(next)) {
            queue.push(next);
          }
        }
      }
    }
  };

  const markRef = (ref: unknown, target: Set<string>): void => {
    for (const name of resolveLocalPathItemRefs(ref)) {
      markChain(name, target);
    }
  };

  const markCallbacks = (callbacks: unknown): void => {
    if (!isRecord(callbacks) || seenCallbacks.has(callbacks)) {
      return;
    }
    seenCallbacks.add(callbacks);
    for (const cbObj of Object.values(callbacks)) {
      if (!isRecord(cbObj)) {
        continue;
      }
      for (const [expr, cbPathItem] of Object.entries(cbObj)) {
        if (expr.startsWith("x-") || !isRecord(cbPathItem)) {
          continue;
        }
        markRef(cbPathItem.$ref, usedByOther);
        scanPathItemCallbacks(cbPathItem);
      }
    }
  };

  const scanPathItemCallbacks = (pathItem: unknown): void => {
    if (!isRecord(pathItem)) {
      return;
    }
    for (const method of HTTP_METHODS) {
      const op = pathItem[method];
      if (isRecord(op) && op.callbacks !== undefined) {
        markCallbacks(op.callbacks);
      }
    }
  };

  if (isRecord(root.paths)) {
    for (const [pathTemplate, rawPathItem] of Object.entries(root.paths)) {
      if (!pathTemplate.startsWith("/") || !isRecord(rawPathItem)) {
        continue;
      }
      markRef(
        rawPathItem.$ref,
        isValidInternalCallbackPath(pathTemplate) ? usedByInternal : usedByOther,
      );
      scanPathItemCallbacks(rawPathItem);
    }
  }

  if (isRecord(root.webhooks)) {
    for (const rawPathItem of Object.values(root.webhooks)) {
      if (isRecord(rawPathItem)) {
        markRef(rawPathItem.$ref, usedByOther);
        scanPathItemCallbacks(rawPathItem);
      }
    }
  }

  if (isRecord(root.components) && root.components.callbacks !== undefined) {
    markCallbacks(root.components.callbacks);
  }
  for (const pathItem of Object.values(componentPathItems)) {
    scanPathItemCallbacks(pathItem);
  }

  const internalOnlyNames = new Set<string>();
  for (const name of usedByInternal) {
    if (!usedByOther.has(name)) {
      internalOnlyNames.add(name);
    }
  }
  if (internalOnlyNames.size === 0 || !isRecord(root.paths)) {
    return { internalOnlyNames, exemptParameterIndicesByComponent: new Map() };
  }

  const syntheticInheritedParams = new Map<string, Set<number>>();
  const documentedInheritedParams = new Map<string, Set<number>>();
  const addParamIndex = (map: Map<string, Set<number>>, name: string, index: number): void => {
    let set = map.get(name);
    if (!set) {
      set = new Set<number>();
      map.set(name, set);
    }
    set.add(index);
  };

  const pathsLoc = ctx.location.child(["paths"]);
  for (const [pathTemplate, rawPathItem] of Object.entries(root.paths)) {
    if (!pathTemplate.startsWith("/") || !isRecord(rawPathItem)) {
      continue;
    }
    const resolvedEntry = resolvePathItemWithLocation(
      ctx.resolve,
      pathTemplate,
      rawPathItem,
      pathsLoc.child([pathTemplate]),
    );
    const effectivePathItem = resolvedEntry.pathItem;
    if (!effectivePathItem || !Array.isArray(effectivePathItem.parameters)) {
      continue;
    }
    const paramsLoc = resolvedEntry.fieldLocation("parameters");
    if (rootSource !== undefined && paramsLoc.source?.absoluteRef !== rootSource) {
      continue;
    }
    const compMatch = COMPONENT_PATH_ITEM_PARAMS_POINTER_RE.exec(paramsLoc.pointer);
    const compName = compMatch?.[1] ? decodePointerToken(compMatch[1]) : null;
    if (compName === null || !internalOnlyNames.has(compName)) {
      continue;
    }

    const pathParamKeys = effectivePathItem.parameters.map((rawParam, index) =>
      resolveParameterDedupeKey(ctx.resolve, rawParam, paramsLoc.child([index])),
    );

    for (const method of HTTP_METHODS) {
      const op = effectivePathItem[method];
      if (!isRecord(op)) {
        continue;
      }
      if (isSyntheticInternalOperation(pathTemplate, op)) {
        for (let index = 0; index < pathParamKeys.length; index += 1) {
          addParamIndex(syntheticInheritedParams, compName, index);
        }
        continue;
      }
      const opOverrideKeys = new Set<string>();
      if (Array.isArray(op.parameters)) {
        const opParamsLoc = resolvedEntry.operationLocation(method).child(["parameters"]);
        for (const [opIndex, rawOpParam] of op.parameters.entries()) {
          const opKey = resolveParameterDedupeKey(
            ctx.resolve,
            rawOpParam,
            opParamsLoc.child([opIndex]),
          );
          if (opKey !== null) {
            opOverrideKeys.add(opKey);
          }
        }
      }
      for (const [index, paramKey] of pathParamKeys.entries()) {
        if (paramKey !== null && opOverrideKeys.has(paramKey)) {
          continue;
        }
        addParamIndex(documentedInheritedParams, compName, index);
      }
    }
  }

  const exemptParameterIndicesByComponent = new Map<string, Set<number>>();
  for (const [compName, indices] of syntheticInheritedParams.entries()) {
    const documentedIndices = documentedInheritedParams.get(compName);
    const exempt = new Set<number>();
    for (const index of indices) {
      if (!documentedIndices?.has(index)) {
        exempt.add(index);
      }
    }
    if (exempt.size > 0) {
      exemptParameterIndicesByComponent.set(compName, exempt);
    }
  }

  return { internalOnlyNames, exemptParameterIndicesByComponent };
}

export function isPointerInSyntheticComponentPathItem(
  pointer: string,
  root: UnknownRecord | null,
  syntheticComponents: SyntheticComponentPathItemIndex,
): boolean {
  if (!root || syntheticComponents.internalOnlyNames.size === 0) {
    return false;
  }
  const match = COMPONENT_PATH_ITEM_OP_POINTER_RE.exec(pointer);
  if (!match?.[1] || !match[2]) {
    return false;
  }
  const name = decodePointerToken(match[1]);
  if (!syntheticComponents.internalOnlyNames.has(name)) {
    return false;
  }
  const componentPathItems =
    isRecord(root.components) && isRecord(root.components.pathItems)
      ? root.components.pathItems
      : null;
  const pathItem = componentPathItems?.[name];
  if (!isRecord(pathItem)) {
    return false;
  }
  const segment = decodePointerToken(match[2]).toLowerCase();
  if (segment === "parameters") {
    const rawIndex = match[3];
    if (rawIndex === undefined || !NON_NEGATIVE_INT_RE.test(rawIndex)) {
      return false;
    }
    return (
      syntheticComponents.exemptParameterIndicesByComponent.get(name)?.has(Number(rawIndex)) ??
      false
    );
  }
  return isUndocumentedOperation(pathItem[segment]);
}

function omitSyntheticInternalOperations(
  pathTemplate: string,
  pathItem: UnknownRecord,
): UnknownRecord | undefined {
  if (!isValidInternalCallbackPath(pathTemplate)) {
    return pathItem;
  }
  let declaredCount = 0;
  const syntheticMethods: string[] = [];
  for (const method of HTTP_METHODS) {
    const operation = pathItem[method];
    if (!isRecord(operation)) {
      continue;
    }
    declaredCount += 1;
    if (isUndocumentedOperation(operation)) {
      syntheticMethods.push(method);
    }
  }
  if (syntheticMethods.length === 0) {
    return pathItem;
  }
  if (syntheticMethods.length === declaredCount) {
    return undefined;
  }
  const filtered: UnknownRecord = { ...pathItem };
  for (const method of syntheticMethods) {
    delete filtered[method];
  }
  return filtered;
}

export function reportOnce(
  ctx: RedoclyUserContext,
  reported: Set<string>,
  dedupeTag: string,
  location: RedoclyLocation,
  message: string,
): void {
  const key = `${locationKey(location)}::${dedupeTag}`;
  if (reported.has(key)) {
    return;
  }
  reported.add(key);
  ctx.report({ message, location });
}

export interface RootRuleContext {
  readonly root: UnknownRecord;
  readonly ctx: RedoclyUserContext;
  readonly options: Record<string, unknown>;
  readonly ignoreMatcher: RuleIgnoreMatcher;
  readonly reportOnce: (dedupeTag: string, location: RedoclyLocation, message: string) => void;
}

export function createRootRule(
  run: (context: RootRuleContext) => void,
  ruleOptions?: { readonly requirePaths?: boolean },
): RedoclyOas3Rule {
  const requirePaths = ruleOptions?.requirePaths ?? true;
  return (options = {}) => {
    const ignoreMatcher = createRuleIgnoreMatcher(options);
    return {
      Root: {
        leave(root, ctx) {
          if (!isRecord(root) || (requirePaths && !isRecord(root.paths))) {
            return;
          }
          const reported = new Set<string>();
          run({
            root,
            ctx,
            options,
            ignoreMatcher,
            reportOnce: (dedupeTag, location, message) => {
              reportOnce(ctx, reported, dedupeTag, location, message);
            },
          });
        },
      },
    };
  };
}

export interface ResolvedPathItem {
  readonly pathTemplate: string;
  readonly pathItem: UnknownRecord | undefined;
  readonly pathUsageLocation: RedoclyLocation;
  readonly pathItemLocation: RedoclyLocation;
  readonly pathFromRef: boolean;
  readonly localKeys: ReadonlySet<string>;
  fieldLocation(field: string): RedoclyLocation;
  operationLocation(method: string): RedoclyLocation;
  isOperationFromRef(method: string): boolean;
  operationReportLocation(method: string): RedoclyLocation;
}

export function resolvePathItemWithLocation(
  resolve: ResolverFn,
  pathTemplate: string,
  rawPathItem: unknown,
  pathUsageLocation: RedoclyLocation,
): ResolvedPathItem {
  const buildEntry = (
    pathItem: UnknownRecord | undefined,
    pathItemLocation: RedoclyLocation,
    pathFromRef: boolean,
    localKeys: ReadonlySet<string>,
    fieldLocations: ReadonlyMap<string, RedoclyLocation>,
  ): ResolvedPathItem => {
    const isOperationFromRef = (method: string): boolean => pathFromRef && !localKeys.has(method);
    const fieldLocation = (field: string): RedoclyLocation =>
      (fieldLocations.get(field) ?? pathItemLocation).child([field]);
    const operationLocation = (method: string): RedoclyLocation => fieldLocation(method);
    const operationReportLocation = (method: string): RedoclyLocation =>
      isOperationFromRef(method) ? pathUsageLocation.key() : operationLocation(method).key();

    return {
      pathTemplate,
      pathItem,
      pathUsageLocation,
      pathItemLocation,
      pathFromRef,
      localKeys,
      fieldLocation,
      operationLocation,
      isOperationFromRef,
      operationReportLocation,
    };
  };

  if (!isRecord(rawPathItem)) {
    return buildEntry(undefined, pathUsageLocation, false, EMPTY_STRING_SET, EMPTY_LOCATION_MAP);
  }

  if (typeof rawPathItem.$ref !== "string") {
    return buildEntry(rawPathItem, pathUsageLocation, false, EMPTY_STRING_SET, EMPTY_LOCATION_MAP);
  }

  const resolved = safeResolveRecord(resolve, rawPathItem, pathUsageLocation.source?.absoluteRef);
  const localEntries = Object.entries(rawPathItem).filter(([key]) => key !== "$ref");

  if (!resolved?.node) {
    if (localEntries.length === 0) {
      return buildEntry(undefined, pathUsageLocation, true, EMPTY_STRING_SET, EMPTY_LOCATION_MAP);
    }
    const localOnly: UnknownRecord = {};
    const localKeys = new Set<string>();
    const fieldLocations = new Map<string, RedoclyLocation>();
    for (const [key, value] of localEntries) {
      localOnly[key] = value;
      localKeys.add(key);
      fieldLocations.set(key, pathUsageLocation);
    }
    return buildEntry(localOnly, pathUsageLocation, false, localKeys, fieldLocations);
  }

  const targetLocation = resolved.location ?? pathUsageLocation;
  const intermediateHops = getRefIntermediateHops(rawPathItem, resolved, { reverse: true });

  if (intermediateHops.length === 0 && localEntries.length === 0) {
    return buildEntry(resolved.node, targetLocation, true, EMPTY_STRING_SET, EMPTY_LOCATION_MAP);
  }

  const merged: UnknownRecord = { ...resolved.node };
  const fieldLocations = new Map<string, RedoclyLocation>();
  for (const hop of intermediateHops) {
    const hopLocation = hop.location ?? targetLocation;
    for (const [key, value] of Object.entries(hop.node)) {
      if (key === "$ref") {
        continue;
      }
      merged[key] = value;
      fieldLocations.set(key, hopLocation);
    }
  }

  const localKeys = new Set<string>();
  for (const [key, value] of localEntries) {
    merged[key] = value;
    localKeys.add(key);
    fieldLocations.set(key, pathUsageLocation);
  }
  return buildEntry(merged, targetLocation, true, localKeys, fieldLocations);
}

export interface ResolvedOperationParameter {
  readonly name: string;
  readonly in: string;
  readonly deprecated: boolean;
  readonly node: UnknownRecord;
  readonly rawNode: unknown;
  readonly source: "path" | "operation";
  readonly usageLocation: RedoclyLocation;
  readonly resolvedLocation: RedoclyLocation;
  readonly resolvedFromRef: boolean;
  readonly reportLocation: RedoclyLocation;
}

function parameterDedupeKey(paramIn: string, name: string): string {
  return paramIn === "header" ? `${paramIn}:${name.toLowerCase()}` : `${paramIn}:${name}`;
}

export function resolveOperationParameters(
  pathEntry: ResolvedPathItem,
  method: string,
  resolve: ResolverFn,
): ResolvedOperationParameter[] {
  const pathItem = pathEntry.pathItem;
  const op = pathItem?.[method];
  if (!isRecord(pathItem) || !isRecord(op)) {
    return [];
  }

  const effectiveByKey = new Map<string, ResolvedOperationParameter>();
  const collectFrom = (
    rawParams: unknown,
    listLocation: RedoclyLocation,
    source: "path" | "operation",
    makeReportLocation: (usageLocation: RedoclyLocation) => RedoclyLocation,
  ): void => {
    if (!Array.isArray(rawParams)) {
      return;
    }
    for (const [index, rawParam] of rawParams.entries()) {
      const usageLocation = listLocation.child([index]);
      const resolved = resolveRecordWithLocation(resolve, rawParam, usageLocation);
      if (
        !resolved ||
        typeof resolved.node.name !== "string" ||
        typeof resolved.node.in !== "string"
      ) {
        continue;
      }
      const key = parameterDedupeKey(resolved.node.in, resolved.node.name);
      effectiveByKey.set(key, {
        name: resolved.node.name,
        in: resolved.node.in,
        deprecated: resolved.node.deprecated === true,
        node: resolved.node,
        rawNode: rawParam,
        source,
        usageLocation,
        resolvedLocation: resolved.location,
        resolvedFromRef: resolved.resolvedFromRef,
        reportLocation: makeReportLocation(usageLocation),
      });
    }
  };

  collectFrom(pathItem.parameters, pathEntry.fieldLocation("parameters"), "path", () =>
    pathEntry.operationReportLocation(method),
  );
  collectFrom(
    op.parameters,
    pathEntry.operationLocation(method).child(["parameters"]),
    "operation",
    (usageLocation) =>
      pathEntry.isOperationFromRef(method) ? pathEntry.pathUsageLocation.key() : usageLocation,
  );

  return [...effectiveByKey.values()];
}

export interface IterateRootPathItemsOptions {
  readonly skipSyntheticInternal?: boolean;
}

export function iterateRootPathItems(
  root: UnknownRecord,
  ctx: RedoclyUserContext,
  options?: IterateRootPathItemsOptions,
): ResolvedPathItem[] {
  if (!isRecord(root.paths)) {
    return [];
  }
  const skipSyntheticInternal = options?.skipSyntheticInternal ?? true;
  const entries: ResolvedPathItem[] = [];
  for (const [pathTemplate, rawPathItem] of Object.entries(root.paths)) {
    if (!pathTemplate.startsWith("/")) {
      continue;
    }
    const pathUsageLocation = ctx.location.child(["paths", pathTemplate]);
    const entry = resolvePathItemWithLocation(
      ctx.resolve,
      pathTemplate,
      rawPathItem,
      pathUsageLocation,
    );
    if (skipSyntheticInternal && entry.pathItem) {
      const filtered = omitSyntheticInternalOperations(pathTemplate, entry.pathItem);
      if (filtered === undefined) {
        continue;
      }
      if (filtered !== entry.pathItem) {
        entries.push({ ...entry, pathItem: filtered });
        continue;
      }
    }
    entries.push(entry);
  }
  return entries;
}

export interface ResponseJsonSchemaEntry {
  readonly statusCode?: string;
  readonly mediaType: string;
  readonly schema: unknown;
  readonly schemaLocation: RedoclyLocation;
  readonly responseNode: UnknownRecord;
  readonly responseLocation: RedoclyLocation;
  readonly responseFromRef: boolean;
}

export function extractResponseJsonSchemas(
  rawResponse: unknown,
  responseUsageLocation: RedoclyLocation,
  resolve: ResolverFn,
  statusCode?: string,
  options?: { readonly includeMissingSchema?: boolean; readonly mediaTypes?: RegExp },
): ResponseJsonSchemaEntry[] {
  if (!isRecord(rawResponse)) {
    return [];
  }
  const resolved = resolveRecordWithLocation(resolve, rawResponse, responseUsageLocation);
  if (!resolved || !isRecord(resolved.node.content)) {
    return [];
  }
  const includeMissingSchema = options?.includeMissingSchema ?? false;
  const mediaTypes = options?.mediaTypes ?? JSON_MEDIA_TYPE_RE;
  const results: ResponseJsonSchemaEntry[] = [];
  for (const [mediaType, mediaObj] of Object.entries(resolved.node.content)) {
    if (!mediaTypes.test(mediaType)) {
      continue;
    }
    const hasSchema = isRecord(mediaObj) && mediaObj.schema !== undefined;
    if (!hasSchema && !includeMissingSchema) {
      continue;
    }
    const mediaTypeLocation = resolved.location.child(["content", mediaType]);
    results.push({
      ...(statusCode !== undefined ? { statusCode } : {}),
      mediaType,
      schema: hasSchema ? mediaObj.schema : undefined,
      schemaLocation: hasSchema ? mediaTypeLocation.child(["schema"]) : mediaTypeLocation,
      responseNode: resolved.node,
      responseLocation: resolved.location,
      responseFromRef: resolved.resolvedFromRef,
    });
  }
  return results;
}

export function extractOperationJsonResponseSchemas(
  operation: UnknownRecord,
  operationLocation: RedoclyLocation,
  resolve: ResolverFn,
  statusCodes: readonly string[],
  options?: {
    readonly firstMatchingOnly?: boolean;
    readonly includeMissingSchema?: boolean;
  },
): ResponseJsonSchemaEntry[] {
  if (!isRecord(operation.responses)) {
    return [];
  }
  const firstMatchingOnly = options?.firstMatchingOnly ?? true;
  const responses = operation.responses;
  const declaredExplicitClasses = new Set<string>();
  const requestedExplicitByClass = new Map<string, string[]>();
  for (const statusCode of statusCodes) {
    if (!STATUS_RANGE_RE.test(statusCode)) {
      const statusClass = statusCode[0];
      if (statusClass) {
        const list = requestedExplicitByClass.get(statusClass);
        if (list) {
          list.push(statusCode);
        } else {
          requestedExplicitByClass.set(statusClass, [statusCode]);
        }
        if (responses[statusCode] !== undefined) {
          declaredExplicitClasses.add(statusClass);
        }
      }
    }
  }
  const results: ResponseJsonSchemaEntry[] = [];
  for (const statusCode of statusCodes) {
    const rangeMatch = STATUS_RANGE_RE.exec(statusCode);
    if (rangeMatch?.[1]) {
      if (firstMatchingOnly) {
        if (declaredExplicitClasses.has(rangeMatch[1])) {
          continue;
        }
      } else {
        const requestedInClass = requestedExplicitByClass.get(rangeMatch[1]);
        if (
          requestedInClass &&
          requestedInClass.length > 0 &&
          requestedInClass.every((code) => responses[code] !== undefined)
        ) {
          continue;
        }
      }
    }
    const entries = extractResponseJsonSchemas(
      responses[statusCode],
      operationLocation.child(["responses", statusCode]),
      resolve,
      statusCode,
      options?.includeMissingSchema ? { includeMissingSchema: true } : undefined,
    );
    if (entries.length > 0) {
      results.push(...entries);
      if (firstMatchingOnly) {
        break;
      }
    }
  }
  return results;
}

export interface ResponseRefLayer {
  readonly node: UnknownRecord;
  readonly fromRef: boolean;
}

/**
 * The response object as written, each `$ref` it goes through, and the response it resolves to. A
 * specification extension can sit on any of them.
 */
export function collectResponseRefLayers(
  rawResponse: unknown,
  usageLocation: RedoclyLocation,
  resolve: ResolverFn,
): { readonly layers: readonly ResponseRefLayer[]; readonly resolvedOk: boolean } | null {
  if (!isRecord(rawResponse)) {
    return null;
  }
  const layers: ResponseRefLayer[] = [{ node: rawResponse, fromRef: false }];
  if (typeof rawResponse.$ref !== "string") {
    return { layers, resolvedOk: true };
  }
  const resolved = safeResolveRecord(resolve, rawResponse, usageLocation.source?.absoluteRef);
  if (!resolved?.node) {
    return { layers, resolvedOk: false };
  }
  for (const hop of getRefIntermediateHops(rawResponse, resolved, { reverse: false })) {
    layers.push({ node: hop.node, fromRef: true });
  }
  layers.push({ node: resolved.node, fromRef: true });
  return { layers, resolvedOk: true };
}

export interface RequestBodyMediaSchemaEntry {
  readonly mediaType: string;
  readonly isJson: boolean;
  readonly schema: unknown;
  readonly mediaTypeLocation: RedoclyLocation;
  readonly schemaLocation: RedoclyLocation;
  readonly requestBodyNode: UnknownRecord;
  readonly requestBodyLocation: RedoclyLocation;
  readonly requestBodyFromRef: boolean;
}

export function extractRequestBodyMediaSchemas(
  operation: UnknownRecord,
  operationLocation: RedoclyLocation,
  resolve: ResolverFn,
): RequestBodyMediaSchemaEntry[] {
  if (!isRecord(operation.requestBody)) {
    return [];
  }
  const usageLocation = operationLocation.child(["requestBody"]);
  const resolved = resolveRecordWithLocation(resolve, operation.requestBody, usageLocation);
  if (!resolved || !isRecord(resolved.node.content)) {
    return [];
  }
  const results: RequestBodyMediaSchemaEntry[] = [];
  for (const [mediaType, mediaObj] of Object.entries(resolved.node.content)) {
    const mediaTypeLocation = resolved.location.child(["content", mediaType]);
    const schema = isRecord(mediaObj) ? mediaObj.schema : undefined;
    results.push({
      mediaType,
      isJson: JSON_MEDIA_TYPE_RE.test(mediaType),
      schema,
      mediaTypeLocation,
      schemaLocation: mediaTypeLocation.child(["schema"]),
      requestBodyNode: resolved.node,
      requestBodyLocation: resolved.location,
      requestBodyFromRef: resolved.resolvedFromRef,
    });
  }
  return results;
}

export function inspectResponseContent(
  rawResponse: unknown,
  responseUsageLocation: RedoclyLocation,
  resolve: ResolverFn,
): {
  readonly node: UnknownRecord;
  readonly location: RedoclyLocation;
  readonly resolvedFromRef: boolean;
  readonly hasContent: boolean;
} | null {
  const resolved = resolveRecordWithLocation(resolve, rawResponse, responseUsageLocation);
  if (!resolved) {
    return null;
  }
  const hasContent =
    isRecord(resolved.node.content) && Object.keys(resolved.node.content).length > 0;
  return {
    ...resolved,
    hasContent,
  };
}

export function hasHeaderCaseInsensitive(headers: unknown, targetLower: string): boolean {
  if (!isRecord(headers)) {
    return false;
  }
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === targetLower) {
      return true;
    }
  }
  return false;
}
