import { HTTP_METHODS, type RuleIgnoreMatcher } from "../../src/ignore.js";
import { isUndocumentedOperation, iterateRootPathItems } from "../../src/openapi-utils.js";
import {
  combineTypeConstraintAllOf,
  computeTypeConstraint,
  getRefIntermediateHops,
  isRecord,
  MAX_OBJECT_VARIANTS,
  resolveRecordWithLocation,
  safeResolveSchema,
  setNodeCacheEntry,
  type TypeConstraint,
  UNCONSTRAINED_TYPE_CONSTRAINT,
  type UnknownRecord,
} from "../../src/schema-utils.js";
import type { RedoclyLocation, RedoclyUserContext } from "../../src/types.js";

export const CANONICAL_VERSION_HEADER = "Photon-Version";
export const CANONICAL_VERSION_HEADER_LOWER = "photon-version";
export const LEGACY_VERSION_HEADER_LOWER = "x-photon-version";
export const PROBLEM_MEDIA_TYPE_RE = /^application\/problem\+json(?:\s*;|$)/i;
export const JSON_OR_PROBLEM_MEDIA_TYPE_RE = /^application\/(?:[^;]+\+)?json(?:\s*;|$)/i;

const CALENDAR_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidCalendarDate(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const match = CALENDAR_DATE_RE.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export interface ParameterEntry {
  readonly name: string;
  readonly in: string;
  readonly node: UnknownRecord;
  readonly resolvedLocation: RedoclyLocation;
  readonly reportLocation: RedoclyLocation;
}

export interface ResponseHeaderEntry {
  readonly name: string;
  readonly node: UnknownRecord;
  readonly resolvedLocation: RedoclyLocation;
  readonly reportLocation: RedoclyLocation;
}

export interface ResponseEntry {
  readonly status: string;
  readonly response: UnknownRecord;
  readonly location: RedoclyLocation;
  readonly reportLocation: RedoclyLocation;
  readonly headers: readonly ResponseHeaderEntry[];
}

export interface OperationEntry {
  readonly pathTemplate: string;
  readonly method: string;
  readonly operation: UnknownRecord;
  readonly location: RedoclyLocation;
  readonly reportAt: (location: RedoclyLocation) => RedoclyLocation;
  readonly parameters: readonly ParameterEntry[];
  readonly versionHeaders: readonly ParameterEntry[];
  readonly browserSessionOnly: boolean;
}

/**
 * Returns true only when an operation's effective OpenAPI `security` consists
 * exclusively of cookie-based `apiKey` schemes (`type: apiKey`, `in: cookie` in
 * `components.securitySchemes`), matching Dashboard-scoped browser-session-only
 * routes under ADS-0012 §2.2. Anonymous, programmatic, and unresolved schemes
 * return false (fail closed).
 */
export function isBrowserSessionOnlyOperation(
  root: UnknownRecord,
  operation: UnknownRecord,
  ctx: RedoclyUserContext,
): boolean {
  const effectiveSecurity = operation.security !== undefined ? operation.security : root.security;
  if (!Array.isArray(effectiveSecurity) || effectiveSecurity.length === 0) {
    return false;
  }
  const components = root.components;
  if (!isRecord(components) || !isRecord(components.securitySchemes)) {
    return false;
  }
  const schemes = components.securitySchemes;
  const schemesLoc = ctx.location.child(["components", "securitySchemes"]);

  for (const requirement of effectiveSecurity) {
    if (!isRecord(requirement)) {
      return false;
    }
    const schemeNames = Object.keys(requirement);
    if (schemeNames.length === 0) {
      return false;
    }
    for (const schemeName of schemeNames) {
      if (!Object.hasOwn(schemes, schemeName)) {
        return false;
      }
      const resolved = resolveRecordWithLocation(
        ctx.resolve,
        schemes[schemeName],
        schemesLoc.child([schemeName]),
      );
      if (resolved?.node.type !== "apiKey" || resolved.node.in !== "cookie") {
        return false;
      }
    }
  }
  return true;
}

const NO_OP_IGNORE_MATCHER: RuleIgnoreMatcher = {
  entries: [],
  isIgnored: () => false,
  areAllPathOperationsIgnored: () => false,
};

/**
 * Returns true only when a document contains at least one operation under root
 * `paths`, every operation is browser-session-only without `Photon-Version`,
 * and the document declares neither root `x-photon-versions` nor root
 * `webhooks` (a pure unversioned Dashboard-scoped service document).
 */
export function isBrowserSessionOnlyDocument(
  root: UnknownRecord,
  ctx: RedoclyUserContext,
): boolean {
  if (root["x-photon-versions"] !== undefined || root.webhooks !== undefined) {
    return false;
  }
  const operations = collectVersionedOperations(root, ctx, NO_OP_IGNORE_MATCHER);
  return (
    operations.length > 0 &&
    operations.every((entry) => entry.browserSessionOnly && entry.versionHeaders.length === 0)
  );
}

/**
 * Returns true only when a document contains at least one operation under root
 * `paths`, every operation there is marked `"x-photon-documented": false`, and
 * the document declares neither root `x-photon-versions` nor root `webhooks`
 * (a verification document with no published contract, ADS-0012 rule 4). A path
 * item or an operation that cannot be read returns false (fail closed).
 */
export function isUndocumentedStubOnlyDocument(
  root: UnknownRecord,
  ctx: RedoclyUserContext,
): boolean {
  if (root["x-photon-versions"] !== undefined || root.webhooks !== undefined) {
    return false;
  }
  const paths = isRecord(root.paths) ? root.paths : {};
  let hasOperation = false;
  for (const { pathItem, pathTemplate, pathFromRef } of iterateRootPathItems(root, ctx, {
    skipSyntheticInternal: false,
  })) {
    const rawPathItem = paths[pathTemplate];
    const hasUnresolvedRef =
      isRecord(rawPathItem) && rawPathItem.$ref !== undefined && !pathFromRef;
    if (!pathItem || hasUnresolvedRef) {
      return false;
    }
    const additional = isRecord(pathItem.additionalOperations) ? pathItem.additionalOperations : {};
    const operations = [
      ...HTTP_METHODS.map((method) => pathItem[method]),
      pathItem.query,
      ...Object.values(additional),
    ].filter((operation) => operation !== undefined);
    if (!operations.every(isUndocumentedOperation)) {
      return false;
    }
    hasOperation ||= operations.length > 0;
  }
  return hasOperation;
}

export function operationLabel(entry: Pick<OperationEntry, "method" | "pathTemplate">): string {
  return `${entry.method.toUpperCase()} "${entry.pathTemplate}"`;
}

export function isHeaderNamed(
  param: Pick<ParameterEntry, "in" | "name">,
  targetLower: string,
): boolean {
  return param.in === "header" && param.name.trim().toLowerCase() === targetLower;
}

function resolveParameters(
  rawParams: unknown,
  listLocation: RedoclyLocation,
  reportAt: (location: RedoclyLocation) => RedoclyLocation,
  ctx: RedoclyUserContext,
): ParameterEntry[] {
  if (!Array.isArray(rawParams)) {
    return [];
  }
  const entries: ParameterEntry[] = [];
  for (const [index, rawParam] of rawParams.entries()) {
    const usageLocation = listLocation.child([index]);
    const resolved = resolveRecordWithLocation(ctx.resolve, rawParam, usageLocation);
    if (
      !resolved ||
      typeof resolved.node.name !== "string" ||
      typeof resolved.node.in !== "string"
    ) {
      continue;
    }
    entries.push({
      name: resolved.node.name,
      in: resolved.node.in,
      node: resolved.node,
      resolvedLocation: resolved.location,
      reportLocation: reportAt(usageLocation),
    });
  }
  return entries;
}

const exactParamIdentity = (entry: ParameterEntry): string => `${entry.in}:${entry.name}`;

export function collectVersionedOperations(
  root: UnknownRecord,
  ctx: RedoclyUserContext,
  ignoreMatcher: RuleIgnoreMatcher,
): OperationEntry[] {
  const operations: OperationEntry[] = [];
  for (const pathEntry of iterateRootPathItems(root, ctx)) {
    const { pathItem } = pathEntry;
    if (!pathItem) {
      continue;
    }
    const reportAtField =
      (field: string) =>
      (location: RedoclyLocation): RedoclyLocation =>
        pathEntry.isOperationFromRef(field) ? pathEntry.pathUsageLocation.key() : location;

    const pathLevel = resolveParameters(
      pathItem.parameters,
      pathEntry.fieldLocation("parameters"),
      reportAtField("parameters"),
      ctx,
    );

    for (const method of HTTP_METHODS) {
      const operation = pathItem[method];
      if (!isRecord(operation) || isUndocumentedOperation(operation)) {
        continue;
      }
      if (ignoreMatcher.isIgnored({ path: pathEntry.pathTemplate, method })) {
        continue;
      }
      const location = pathEntry.operationLocation(method);
      const reportAt = reportAtField(method);
      const opLevel = resolveParameters(
        operation.parameters,
        location.child(["parameters"]),
        reportAt,
        ctx,
      );
      const overridden = new Set(opLevel.map(exactParamIdentity));
      const effective = [
        ...opLevel,
        ...pathLevel.filter((param) => !overridden.has(exactParamIdentity(param))),
      ];
      operations.push({
        pathTemplate: pathEntry.pathTemplate,
        method,
        operation,
        location,
        reportAt,
        parameters: effective,
        versionHeaders: effective.filter((param) =>
          isHeaderNamed(param, CANONICAL_VERSION_HEADER_LOWER),
        ),
        browserSessionOnly: isBrowserSessionOnlyOperation(root, operation, ctx),
      });
    }
  }
  return operations;
}

export function resolveOperationResponses(
  entry: OperationEntry,
  ctx: RedoclyUserContext,
): ResponseEntry[] {
  const responses = entry.operation.responses;
  if (!isRecord(responses)) {
    return [];
  }
  const results: ResponseEntry[] = [];
  for (const [status, rawResponse] of Object.entries(responses)) {
    const usageLocation = entry.location.child(["responses", status]);
    const resolved = resolveRecordWithLocation(ctx.resolve, rawResponse, usageLocation);
    if (!resolved) {
      continue;
    }
    const headersByName = new Map<string, ResponseHeaderEntry>();
    const sources: ReadonlyArray<readonly [unknown, RedoclyLocation]> = resolved.resolvedFromRef
      ? [
          [resolved.node, resolved.location],
          [rawResponse, usageLocation],
        ]
      : [[resolved.node, resolved.location]];
    for (const [node, baseLocation] of sources) {
      if (!isRecord(node) || !isRecord(node.headers)) {
        continue;
      }
      for (const [headerName, rawHeader] of Object.entries(node.headers)) {
        const headerUsageLoc = baseLocation.child(["headers", headerName]);
        const resolvedHeader = resolveRecordWithLocation(ctx.resolve, rawHeader, headerUsageLoc);
        if (!resolvedHeader) {
          continue;
        }
        headersByName.set(headerName, {
          name: headerName,
          node: resolvedHeader.node,
          resolvedLocation: resolvedHeader.location,
          reportLocation: entry.reportAt(headerUsageLoc),
        });
      }
    }
    results.push({
      status,
      response: resolved.node,
      location: resolved.location,
      reportLocation: entry.reportAt(usageLocation),
      headers: [...headersByName.values()],
    });
  }
  return results;
}

export type SingleDateSchemaCheck =
  | { readonly ok: true; readonly date: string }
  | { readonly ok: false; readonly reason: string };

interface LiteralCollectionResult {
  readonly typeOk: boolean;
  readonly values: readonly string[] | null;
  readonly hitCycle: boolean;
}

function collectEffectiveStringLiterals(
  schema: unknown,
  ctx: RedoclyUserContext,
  from: string | undefined,
): { readonly typeOk: boolean; readonly values: readonly string[] | null } {
  const memo = new Map<object, Map<string, LiteralCollectionResult>>();

  const visit = (
    node: unknown,
    currentFrom: string | undefined,
    ancestors: ReadonlySet<unknown>,
    followRef: boolean,
  ): LiteralCollectionResult => {
    if (node === false) {
      return { typeOk: false, values: [], hitCycle: false };
    }
    if (!isRecord(node)) {
      return { typeOk: false, values: null, hitCycle: false };
    }
    if (ancestors.has(node)) {
      return { typeOk: false, values: null, hitCycle: true };
    }

    const cacheKey = `${followRef ? "1" : "0"}:${currentFrom ?? ""}`;
    const cached = memo.get(node)?.get(cacheKey);
    if (cached) {
      return cached;
    }

    const nextAncestors = new Set<unknown>(ancestors);
    nextAncestors.add(node);

    const constraint = computeTypeConstraint(node, ctx.resolve, currentFrom);
    const typeOk = constraint.allowed.size === 1 && constraint.allowed.has("string");

    const candidates: Array<Set<string>> = [];
    let hitCycle = false;

    if (typeof node.const === "string") {
      candidates.push(new Set([node.const]));
    } else if (node.const !== undefined) {
      const result: LiteralCollectionResult = { typeOk: false, values: [], hitCycle: false };
      setNodeCacheEntry(memo, node, cacheKey, result);
      return result;
    }

    if (Array.isArray(node.enum)) {
      const enumStrings = new Set<string>();
      for (const item of node.enum) {
        if (typeof item === "string") {
          enumStrings.add(item);
        }
      }
      candidates.push(enumStrings);
    }

    if (followRef && typeof node.$ref === "string") {
      const resolved = safeResolveSchema(ctx.resolve, node, currentFrom);
      if (resolved) {
        for (const hop of getRefIntermediateHops(node, resolved, { reverse: false })) {
          const hopRes = visit(
            hop.node,
            hop.location?.source?.absoluteRef ?? currentFrom,
            nextAncestors,
            false,
          );
          if (hopRes.hitCycle) {
            hitCycle = true;
          }
          if (hopRes.values !== null) {
            candidates.push(new Set(hopRes.values));
          }
        }
        const refRes = visit(
          resolved.node,
          resolved.location?.source?.absoluteRef ?? currentFrom,
          nextAncestors,
          true,
        );
        if (refRes.hitCycle) {
          hitCycle = true;
        }
        if (refRes.values !== null) {
          candidates.push(new Set(refRes.values));
        }
      }
    }

    if (Array.isArray(node.allOf)) {
      for (const branch of node.allOf) {
        const branchRes = visit(branch, currentFrom, nextAncestors, true);
        if (branchRes.hitCycle) {
          hitCycle = true;
        }
        if (branchRes.values !== null) {
          candidates.push(new Set(branchRes.values));
        }
      }
    }

    for (const unionKey of ["oneOf", "anyOf"] as const) {
      const branches = node[unionKey];
      if (!Array.isArray(branches) || branches.length === 0) {
        continue;
      }
      const counts = new Map<string, number>();
      let allBranchesBounded = true;
      for (const branch of branches) {
        if (!computeTypeConstraint(branch, ctx.resolve, currentFrom).allowed.has("string")) {
          continue;
        }
        const branchRes = visit(branch, currentFrom, nextAncestors, true);
        if (branchRes.hitCycle) {
          hitCycle = true;
        }
        if (branchRes.values === null) {
          allBranchesBounded = false;
          break;
        }
        for (const value of new Set(branchRes.values)) {
          counts.set(value, (counts.get(value) ?? 0) + 1);
        }
      }
      if (allBranchesBounded) {
        const unionValues = new Set<string>();
        for (const [value, count] of counts.entries()) {
          if (unionKey === "anyOf" || count === 1) {
            unionValues.add(value);
          }
        }
        candidates.push(unionValues);
      }
    }

    let values: readonly string[] | null = null;
    if (candidates.length > 0) {
      let intersected = new Set(candidates[0]);
      for (const next of candidates.slice(1)) {
        intersected = new Set([...intersected].filter((value) => next.has(value)));
      }
      values = [...intersected];
    }

    const result: LiteralCollectionResult = { typeOk, values, hitCycle };
    if (!hitCycle) {
      setNodeCacheEntry(memo, node, cacheKey, result);
    }
    return result;
  };

  const res = visit(schema, from, new Set(), true);
  return { typeOk: res.typeOk, values: res.values };
}

function intersectStringLiterals(
  fragments: readonly PropertySchemaFragment[],
  ctx: RedoclyUserContext,
): { readonly typeOk: boolean; readonly values: readonly string[] | null } {
  let combinedType: TypeConstraint = UNCONSTRAINED_TYPE_CONSTRAINT;
  const candidates: Set<string>[] = [];

  for (const fragment of fragments) {
    combinedType = combineTypeConstraintAllOf(
      combinedType,
      computeTypeConstraint(fragment.schema, ctx.resolve, fragment.from),
    );
    const res = collectEffectiveStringLiterals(fragment.schema, ctx, fragment.from);
    if (res.values !== null) {
      candidates.push(new Set(res.values));
    }
  }

  const typeOk = combinedType.allowed.size === 1 && combinedType.allowed.has("string");

  if (candidates.length === 0) {
    return { typeOk, values: null };
  }

  let intersected = new Set(candidates[0]);
  for (const next of candidates.slice(1)) {
    intersected = new Set([...intersected].filter((value) => next.has(value)));
  }
  return { typeOk, values: [...intersected] };
}

export function checkPropertySingleDateSchema(
  fragments: readonly PropertySchemaFragment[],
  ctx: RedoclyUserContext,
): SingleDateSchemaCheck {
  if (fragments.length === 0 || fragments.some((fragment) => !isRecord(fragment.schema))) {
    return { ok: false, reason: "must define a string schema constrained to one YYYY-MM-DD date" };
  }
  const { typeOk, values } = intersectStringLiterals(fragments, ctx);
  if (!typeOk) {
    return { ok: false, reason: 'must resolve strictly to type "string"' };
  }
  if (values === null) {
    return {
      ok: false,
      reason:
        "must constrain the value to a single YYYY-MM-DD date via const or a one-element enum",
    };
  }
  if (values.length !== 1) {
    return {
      ok: false,
      reason: `must allow exactly one API version date, found ${values.length} allowed values`,
    };
  }
  const [date] = values;
  if (!isValidCalendarDate(date)) {
    return {
      ok: false,
      reason: `constrains to "${String(date)}", which is not a valid YYYY-MM-DD calendar date`,
    };
  }
  return { ok: true, date };
}

export function checkSingleDateSchema(
  rawSchema: unknown,
  ctx: RedoclyUserContext,
  from: string | undefined,
): SingleDateSchemaCheck {
  return checkPropertySingleDateSchema(
    [{ schema: rawSchema, ...(from !== undefined ? { from } : {}) }],
    ctx,
  );
}

interface PropertySchemaFragment {
  readonly schema: unknown;
  readonly from?: string;
}

export interface FlattenedObjectBranch {
  readonly properties: ReadonlyMap<string, readonly PropertySchemaFragment[]>;
  readonly required: ReadonlySet<string>;
}

function mergePropertyMaps(
  target: Map<string, PropertySchemaFragment[]>,
  source: ReadonlyMap<string, readonly PropertySchemaFragment[]>,
): void {
  for (const [key, fragments] of source.entries()) {
    const existing = target.get(key);
    if (existing) {
      for (const fragment of fragments) {
        if (
          !existing.some((prev) => prev.schema === fragment.schema && prev.from === fragment.from)
        ) {
          existing.push(fragment);
        }
      }
    } else {
      target.set(key, [...fragments]);
    }
  }
}

interface FlattenObjectResult {
  readonly branches: readonly FlattenedObjectBranch[];
  readonly hitCycle: boolean;
}

export function flattenObjectBranches(
  schema: unknown,
  ctx: RedoclyUserContext,
  from: string | undefined,
): FlattenedObjectBranch[] {
  const memo = new Map<object, Map<string, FlattenObjectResult>>();

  const visit = (
    node: unknown,
    currentFrom: string | undefined,
    seen: ReadonlySet<unknown>,
  ): FlattenObjectResult => {
    if (node === true) {
      return { branches: [{ properties: new Map(), required: new Set() }], hitCycle: false };
    }
    if (!isRecord(node)) {
      return { branches: [], hitCycle: false };
    }
    if (!computeTypeConstraint(node, ctx.resolve, currentFrom).allowed.has("object")) {
      return { branches: [], hitCycle: false };
    }
    if (seen.has(node)) {
      return { branches: [], hitCycle: true };
    }

    const cacheKey = currentFrom ?? "";
    const cached = memo.get(node)?.get(cacheKey);
    if (cached) {
      return cached;
    }

    const nextSeen = new Set(seen);
    nextSeen.add(node);

    let hitCycle = false;
    let baseBranches: FlattenedObjectBranch[] = [{ properties: new Map(), required: new Set() }];

    const combineAllOf = (res: FlattenObjectResult): void => {
      if (res.hitCycle) {
        hitCycle = true;
      }
      const incoming = res.branches;
      if (incoming.length === 0) {
        return;
      }
      const combined: FlattenedObjectBranch[] = [];
      for (const left of baseBranches) {
        for (const right of incoming) {
          if (combined.length >= MAX_OBJECT_VARIANTS) {
            break;
          }
          const merged = new Map<string, PropertySchemaFragment[]>();
          mergePropertyMaps(merged, left.properties);
          mergePropertyMaps(merged, right.properties);
          const required = new Set<string>([...left.required, ...right.required]);
          combined.push({ properties: merged, required });
        }
        if (combined.length >= MAX_OBJECT_VARIANTS) {
          break;
        }
      }
      baseBranches = combined;
    };

    if (typeof node.$ref === "string") {
      const resolved = safeResolveSchema(ctx.resolve, node, currentFrom);
      if (resolved && isRecord(resolved.node)) {
        combineAllOf(
          visit(resolved.node, resolved.location?.source?.absoluteRef ?? currentFrom, nextSeen),
        );
      }
    }

    if (Array.isArray(node.allOf)) {
      for (const part of node.allOf) {
        combineAllOf(visit(part, currentFrom, nextSeen));
      }
    }

    for (const unionKey of ["oneOf", "anyOf"] as const) {
      const union = node[unionKey];
      if (Array.isArray(union) && union.length > 0) {
        const unionBranches: FlattenedObjectBranch[] = [];
        let unionHitCycle = false;
        for (const part of union) {
          const partRes = visit(part, currentFrom, nextSeen);
          if (partRes.hitCycle) {
            unionHitCycle = true;
          }
          unionBranches.push(...partRes.branches);
        }
        combineAllOf({ branches: unionBranches, hitCycle: unionHitCycle });
      }
    }

    const localProps = new Map<string, PropertySchemaFragment[]>();
    if (isRecord(node.properties)) {
      for (const [propName, propSchema] of Object.entries(node.properties)) {
        localProps.set(propName, [
          {
            schema: propSchema,
            ...(currentFrom !== undefined ? { from: currentFrom } : {}),
          },
        ]);
      }
    }

    const localRequired = new Set<string>();
    if (Array.isArray(node.required)) {
      for (const field of node.required) {
        if (typeof field === "string") {
          localRequired.add(field);
        }
      }
    }

    if (localProps.size > 0 || localRequired.size > 0) {
      combineAllOf({
        branches: [{ properties: localProps, required: localRequired }],
        hitCycle: false,
      });
    }

    const result: FlattenObjectResult = { branches: baseBranches, hitCycle };
    if (!hitCycle) {
      setNodeCacheEntry(memo, node, cacheKey, result);
    }
    return result;
  };

  return [...visit(schema, from, new Set()).branches];
}

export function extractBranchProblemCodes(
  branch: FlattenedObjectBranch,
  ctx: RedoclyUserContext,
): readonly string[] {
  const codeFragments = branch.properties.get("code");
  if (!codeFragments || codeFragments.length === 0) {
    return [];
  }
  const { typeOk, values } = intersectStringLiterals(codeFragments, ctx);
  return typeOk ? (values ?? []) : [];
}

export function isPropertyStringArraySchema(
  fragments: readonly PropertySchemaFragment[],
  ctx: RedoclyUserContext,
): boolean {
  if (fragments.length === 0) {
    return false;
  }
  const allAllowArray = fragments.every((fragment) => {
    if (!isRecord(fragment.schema)) {
      return false;
    }
    const constraint = computeTypeConstraint(fragment.schema, ctx.resolve, fragment.from);
    return constraint.allowed.has("array");
  });
  return (
    allAllowArray &&
    fragments.some((fragment) => isStringArraySchema(fragment.schema, ctx, fragment.from))
  );
}

function isStringArraySchema(
  rawSchema: unknown,
  ctx: RedoclyUserContext,
  from: string | undefined,
  seen = new Set<unknown>(),
): boolean {
  if (!isRecord(rawSchema) || seen.has(rawSchema)) {
    return false;
  }
  seen.add(rawSchema);
  if (typeof rawSchema.$ref === "string") {
    const resolved = safeResolveSchema(ctx.resolve, rawSchema, from);
    if (resolved && isRecord(resolved.node)) {
      return isStringArraySchema(
        resolved.node,
        ctx,
        resolved.location?.source?.absoluteRef ?? from,
        seen,
      );
    }
  }
  const arrayType = computeTypeConstraint(rawSchema, ctx.resolve, from);
  if (!(arrayType.allowed.size === 1 && arrayType.allowed.has("array"))) {
    return false;
  }
  if (!isRecord(rawSchema.items)) {
    return false;
  }
  const itemType = computeTypeConstraint(rawSchema.items, ctx.resolve, from);
  return itemType.allowed.size === 1 && itemType.allowed.has("string");
}
