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
const COMPONENT_PATH_ITEM_OP_POINTER_RE = /^#?\/components\/pathItems\/([^/]+)\/([^/]+)(?:\/|$)/;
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

export function collectInternalOnlyComponentPathItems(
  root: UnknownRecord,
  ctx?: RedoclyUserContext,
): Set<string> {
  const componentPathItems =
    isRecord(root.components) && isRecord(root.components.pathItems)
      ? root.components.pathItems
      : null;
  if (!componentPathItems) {
    return new Set();
  }

  const rootSource = ctx?.location.source?.absoluteRef;
  const resolveLocalPathItemRef = (ref: unknown): string | null => {
    const direct = componentPathItemNameFromRef(ref);
    if (direct !== null || typeof ref !== "string" || !ctx) {
      return direct;
    }
    try {
      const resolved = ctx.resolve({ $ref: ref }, rootSource);
      if (
        resolved.error ||
        !resolved.location ||
        (rootSource !== undefined && resolved.location.source?.absoluteRef !== rootSource)
      ) {
        return null;
      }
      return componentPathItemNameFromRef(resolved.location.pointer);
    } catch {
      return null;
    }
  };

  const usedByInternal = new Set<string>();
  const usedByOther = new Set<string>();
  const seenCallbacks = new Set<unknown>();

  const markChain = (startName: string, target: Set<string>): void => {
    let current: string | null = startName;
    while (current !== null && !target.has(current)) {
      target.add(current);
      const node: unknown = componentPathItems[current];
      current = isRecord(node) ? resolveLocalPathItemRef(node.$ref) : null;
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
        const refName = resolveLocalPathItemRef(cbPathItem.$ref);
        if (refName !== null) {
          markChain(refName, usedByOther);
        }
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
      const refName = resolveLocalPathItemRef(rawPathItem.$ref);
      if (refName !== null) {
        markChain(
          refName,
          isValidInternalCallbackPath(pathTemplate) ? usedByInternal : usedByOther,
        );
      }
      scanPathItemCallbacks(rawPathItem);
    }
  }

  if (isRecord(root.webhooks)) {
    for (const rawPathItem of Object.values(root.webhooks)) {
      if (isRecord(rawPathItem)) {
        const refName = resolveLocalPathItemRef(rawPathItem.$ref);
        if (refName !== null) {
          markChain(refName, usedByOther);
        }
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

  const result = new Set<string>();
  for (const name of usedByInternal) {
    if (!usedByOther.has(name)) {
      result.add(name);
    }
  }
  return result;
}

export function isPointerInSyntheticComponentPathItem(
  pointer: string,
  root: UnknownRecord | null,
  internalOnlyPathItems: ReadonlySet<string>,
): boolean {
  if (!root || internalOnlyPathItems.size === 0) {
    return false;
  }
  const match = COMPONENT_PATH_ITEM_OP_POINTER_RE.exec(pointer);
  if (!match?.[1] || !match[2]) {
    return false;
  }
  const name = decodePointerToken(match[1]);
  if (!internalOnlyPathItems.has(name)) {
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
    return isSyntheticInternalPathItem("/v1/internal/_", pathItem);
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
  options?: { readonly includeMissingSchema?: boolean },
): ResponseJsonSchemaEntry[] {
  if (!isRecord(rawResponse)) {
    return [];
  }
  const resolved = resolveRecordWithLocation(resolve, rawResponse, responseUsageLocation);
  if (!resolved || !isRecord(resolved.node.content)) {
    return [];
  }
  const includeMissingSchema = options?.includeMissingSchema ?? false;
  const results: ResponseJsonSchemaEntry[] = [];
  for (const [mediaType, mediaObj] of Object.entries(resolved.node.content)) {
    if (!JSON_MEDIA_TYPE_RE.test(mediaType)) {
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
