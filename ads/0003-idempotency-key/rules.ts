import { HTTP_METHODS } from "../../src/ignore.js";
import { createRootRule, iterateRootPathItems } from "../../src/openapi-utils.js";
import { collectIndexedPaths, isCollectionCreationPost } from "../../src/resource-compat.js";
import {
  isRecord,
  resolveRecordWithLocation,
  safeResolveSchema,
  type UnknownRecord,
} from "../../src/schema-utils.js";
import type {
  AdsRuleMetadata,
  AdsRuleSeverity,
  AdsStandardMetadata,
  RedoclyLocation,
  RedoclyOas3Rule,
  RedoclyUserContext,
} from "../../src/types.js";
import { PLUGIN_ID } from "../0001-resource-identifiers/rules.js";

const adsRule = (
  name: string,
  summary: string,
  severity: AdsRuleSeverity = "error",
): AdsRuleMetadata => ({
  name,
  id: `${PLUGIN_ID}/${name}`,
  severity,
  summary,
});

export const ADS_0003_METADATA: AdsStandardMetadata = {
  ads: "0003",
  slug: "ads-0003",
  folder: "0003-idempotency-key",
  rules: [
    adsRule(
      "ads-0003-idempotency-key-method",
      "`GET`, `HEAD`, `OPTIONS`, `TRACE`, `PUT`, and `DELETE` operations must not declare an `Idempotency-Key` header parameter.",
    ),
    adsRule(
      "ads-0003-idempotency-key-optional",
      "An `Idempotency-Key` header parameter on a `POST` or `PATCH` operation must be optional, never `required: true`.",
    ),
    adsRule(
      "ads-0003-idempotency-key-name",
      "An `Idempotency-Key` header parameter on a `POST` or `PATCH` operation must use the exact canonical name `Idempotency-Key`.",
    ),
    adsRule(
      "ads-0003-idempotency-key-schema",
      "An `Idempotency-Key` header parameter on a `POST` or `PATCH` operation must use the schema `type: string`, `minLength: 1`, `maxLength: 255`, `pattern: ^[\\x21-\\x7e]{1,255}$`.",
    ),
    adsRule(
      "ads-0003-idempotency-no-required-problem",
      "Operation responses must not reference `IdempotencyKeyRequiredProblem` or the `IDEMPOTENCY_KEY_REQUIRED` problem code.",
    ),
    adsRule(
      "ads-0003-idempotent-replayed-header",
      "Only `POST` and `PATCH` operations that declare `Idempotency-Key` may declare an `Idempotent-Replayed` response header.",
    ),
    adsRule(
      "ads-0003-idempotency-problems",
      "`POST` and `PATCH` operations that declare `Idempotency-Key` must document the `400`, `409` (with `Retry-After`), `422`, and `503` idempotency problem responses, and must not use `IdempotencyConflictProblem`.",
    ),
    adsRule(
      "ads-0003-create-idempotency-key",
      "A `POST` operation that creates a resource in a collection should declare an `Idempotency-Key` header parameter.",
    ),
  ],
};

const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";
const KEY_ALLOWED_METHODS = new Set(["post", "patch"]);
const KEY_FORBIDDEN_METHODS = new Set(["get", "head", "options", "trace", "put", "delete"]);
const KEY_SCHEMA: Readonly<Record<string, unknown>> = {
  type: "string",
  minLength: 1,
  maxLength: 255,
  pattern: "^[\\x21-\\x7e]{1,255}$",
};
const PROBLEM_MEDIA_TYPE_RE = /^application\/problem\+json(?:\s*;|$)/i;
const COMPONENT_SCHEMA_REF_RE = /\/components\/schemas\/([^/]+)$/;

interface Problem {
  readonly status: string;
  readonly name: string;
  readonly code: string;
}

const REQUIRED_PROBLEM: Problem = {
  status: "400",
  name: "IdempotencyKeyRequiredProblem",
  code: "IDEMPOTENCY_KEY_REQUIRED",
};
const CONFLICT_PROBLEM: Problem = {
  status: "409",
  name: "IdempotencyConflictProblem",
  code: "IDEMPOTENCY_CONFLICT",
};
const IN_PROGRESS_PROBLEM: Problem = {
  status: "409",
  name: "IdempotencyRequestInProgressProblem",
  code: "IDEMPOTENCY_REQUEST_IN_PROGRESS",
};
const EXPECTED_PROBLEMS: readonly Problem[] = [
  { status: "400", name: "IdempotencyKeyInvalidProblem", code: "IDEMPOTENCY_KEY_INVALID" },
  IN_PROGRESS_PROBLEM,
  { status: "422", name: "IdempotencyKeyReusedProblem", code: "IDEMPOTENCY_KEY_REUSED" },
  { status: "503", name: "IdempotencyUnavailableProblem", code: "IDEMPOTENCY_UNAVAILABLE" },
];

interface ParameterEntry {
  readonly node: UnknownRecord;
  readonly resolvedLocation: RedoclyLocation;
  readonly reportLocation: RedoclyLocation;
}

export interface OperationEntry {
  readonly pathTemplate: string;
  readonly method: string;
  readonly operation: UnknownRecord;
  readonly location: RedoclyLocation;
  readonly reportAt: (location: RedoclyLocation) => RedoclyLocation;
  readonly idempotencyKeys: readonly ParameterEntry[];
}

interface ResponseEntry {
  readonly status: string;
  readonly response: UnknownRecord;
  readonly location: RedoclyLocation;
  readonly reportLocation: RedoclyLocation;
  readonly headers: ReadonlyMap<string, RedoclyLocation>;
}

export function isIdempotencyKeyHeader(parameter: unknown): parameter is UnknownRecord {
  return (
    isRecord(parameter) &&
    parameter.in === "header" &&
    typeof parameter.name === "string" &&
    parameter.name.trim().toLowerCase() === IDEMPOTENCY_KEY_HEADER.toLowerCase()
  );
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
  const resolvedParams: ParameterEntry[] = [];
  for (const [index, rawParam] of rawParams.entries()) {
    const usageLocation = listLocation.child([index]);
    const resolved = resolveRecordWithLocation(ctx.resolve, rawParam, usageLocation);
    if (resolved) {
      resolvedParams.push({
        node: resolved.node,
        resolvedLocation: resolved.location,
        reportLocation: reportAt(usageLocation),
      });
    }
  }
  return resolvedParams;
}

const parameterIdentity = ({ node }: ParameterEntry): string =>
  `${String(node.in)}:${String(node.name)}`;

// Not resolveOperationParameters: it merges header names case-insensitively, which would let one casing hide another.
export function collectOperations(root: UnknownRecord, ctx: RedoclyUserContext): OperationEntry[] {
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
      if (!isRecord(operation)) {
        continue;
      }
      const location = pathEntry.operationLocation(method);
      const reportAt = reportAtField(method);
      const operationLevel = resolveParameters(
        operation.parameters,
        location.child(["parameters"]),
        reportAt,
        ctx,
      );
      // OpenAPI identifies a parameter by its exact name and location; an operation-level one overrides a path-level one.
      const overridden = new Set(operationLevel.map(parameterIdentity));
      const effective = [
        ...operationLevel,
        ...pathLevel.filter((param) => !overridden.has(parameterIdentity(param))),
      ];
      operations.push({
        pathTemplate: pathEntry.pathTemplate,
        method,
        operation,
        location,
        reportAt,
        idempotencyKeys: effective.filter((param) => isIdempotencyKeyHeader(param.node)),
      });
    }
  }
  return operations;
}

const declaresKey = (entry: OperationEntry): boolean =>
  KEY_ALLOWED_METHODS.has(entry.method) && entry.idempotencyKeys.length > 0;

const label = (entry: OperationEntry): string =>
  `${entry.method.toUpperCase()} "${entry.pathTemplate}"`;

function resolveResponses(entry: OperationEntry, ctx: RedoclyUserContext): ResponseEntry[] {
  const responses = entry.operation.responses;
  if (!isRecord(responses)) {
    return [];
  }
  const resolvedResponses: ResponseEntry[] = [];
  for (const [status, rawResponse] of Object.entries(responses)) {
    const usageLocation = entry.location.child(["responses", status]);
    const resolved = resolveRecordWithLocation(ctx.resolve, rawResponse, usageLocation);
    if (!resolved) {
      continue;
    }
    const headers = new Map<string, RedoclyLocation>();
    // OAS 3.1 allows sibling fields next to a Response $ref; local headers win.
    for (const [node, location] of [
      [resolved.node, resolved.location],
      [rawResponse, usageLocation],
    ] as const) {
      if (isRecord(node) && isRecord(node.headers)) {
        for (const name of Object.keys(node.headers)) {
          headers.set(name, entry.reportAt(location.child(["headers", name])));
        }
      }
    }
    resolvedResponses.push({
      status,
      response: resolved.node,
      location: resolved.location,
      reportLocation: entry.reportAt(usageLocation),
      headers,
    });
  }
  return resolvedResponses;
}

function walkSchema(
  schema: unknown,
  ctx: RedoclyUserContext,
  from: string | undefined,
  visit: (node: UnknownRecord, from: string | undefined) => void,
  seen = new Set<unknown>(),
): void {
  if (!isRecord(schema) || seen.has(schema)) {
    return;
  }
  seen.add(schema);
  visit(schema, from);
  if (typeof schema.$ref === "string") {
    const resolved = safeResolveSchema(ctx.resolve, schema, from);
    walkSchema(resolved?.node, ctx, resolved?.location?.source?.absoluteRef ?? from, visit, seen);
  }
  for (const key of ["oneOf", "anyOf", "allOf"] as const) {
    const branches = schema[key];
    if (Array.isArray(branches)) {
      for (const branch of branches) {
        walkSchema(branch, ctx, from, visit, seen);
      }
    }
  }
}

function responseProblemIds(
  { response, location }: ResponseEntry,
  ctx: RedoclyUserContext,
  mediaTypeFilter?: RegExp,
): Set<string> {
  const ids = new Set<string>();
  if (!isRecord(response.content)) {
    return ids;
  }
  const addCodes = (code: UnknownRecord): void => {
    for (const value of [code.const, ...(Array.isArray(code.enum) ? code.enum : [])]) {
      if (typeof value === "string") {
        ids.add(value);
      }
    }
  };
  for (const [mediaType, media] of Object.entries(response.content)) {
    if (!isRecord(media) || (mediaTypeFilter && !mediaTypeFilter.test(mediaType))) {
      continue;
    }
    walkSchema(media.schema, ctx, location.source?.absoluteRef, (schema, from) => {
      const name =
        typeof schema.$ref === "string" && COMPONENT_SCHEMA_REF_RE.exec(schema.$ref)?.[1];
      if (name) {
        ids.add(name);
      }
      if (isRecord(schema.properties)) {
        walkSchema(schema.properties.code, ctx, from, addCodes);
      }
    });
  }
  return ids;
}

const hasProblem = (ids: ReadonlySet<string>, problem: Problem): boolean =>
  ids.has(problem.name) || ids.has(problem.code);

const findHeader = (response: ResponseEntry, lowerName: string): string | undefined =>
  [...response.headers.keys()].find((name) => name.toLowerCase() === lowerName);

function operationRule(
  check: (entry: OperationEntry, ctx: RedoclyUserContext) => void,
): RedoclyOas3Rule {
  return createRootRule(({ root, ctx }) => {
    for (const entry of collectOperations(root, ctx)) {
      check(entry, ctx);
    }
  });
}

function keyRule(
  methods: ReadonlySet<string>,
  violation: (entry: OperationEntry, key: ParameterEntry, ctx: RedoclyUserContext) => string | null,
): RedoclyOas3Rule {
  return operationRule((entry, ctx) => {
    if (!methods.has(entry.method)) {
      return;
    }
    for (const key of entry.idempotencyKeys) {
      const message = violation(entry, key, ctx);
      if (message) {
        ctx.report({
          message: `${label(entry)} ${message} (ADS-0003).`,
          location: key.reportLocation,
        });
      }
    }
  });
}

export const ads0003IdempotencyKeyMethod = keyRule(
  KEY_FORBIDDEN_METHODS,
  () =>
    'declares an "Idempotency-Key" header parameter. Only POST and PATCH operations may declare "Idempotency-Key"; remove it from this operation',
);

export const ads0003IdempotencyKeyOptional = keyRule(KEY_ALLOWED_METHODS, (_entry, key) =>
  key.node.required === true
    ? 'requires the "Idempotency-Key" header. "Idempotency-Key" must be optional; remove "required: true"'
    : null,
);

export const ads0003IdempotencyKeyName = keyRule(KEY_ALLOWED_METHODS, (_entry, key) =>
  key.node.name === IDEMPOTENCY_KEY_HEADER
    ? null
    : `declares the idempotency header as "${String(key.node.name)}". Use the exact name "${IDEMPOTENCY_KEY_HEADER}"`,
);

export const ads0003IdempotencyKeySchema = keyRule(KEY_ALLOWED_METHODS, (_entry, key, ctx) => {
  const schema = resolveRecordWithLocation(
    ctx.resolve,
    key.node.schema,
    key.resolvedLocation.child(["schema"]),
  )?.node;
  const mismatches = Object.entries(KEY_SCHEMA)
    .filter(([field, expected]) => schema?.[field] !== expected)
    .map(([field, expected]) =>
      typeof expected === "string" ? `${field}: "${expected}"` : `${field}: ${expected}`,
    );
  return mismatches.length > 0
    ? `declares "Idempotency-Key" with a non-standard schema. Set ${mismatches.join(", ")}`
    : null;
});

export const ads0003IdempotencyNoRequiredProblem = operationRule((entry, ctx) => {
  for (const response of resolveResponses(entry, ctx)) {
    if (hasProblem(responseProblemIds(response, ctx), REQUIRED_PROBLEM)) {
      ctx.report({
        message: `${label(entry)} ${response.status} response references "${REQUIRED_PROBLEM.name}". "Idempotency-Key" is never required, so remove "${REQUIRED_PROBLEM.code}" from the contract (ADS-0003).`,
        location: response.reportLocation,
      });
    }
  }
});

export const ads0003IdempotentReplayedHeader = operationRule((entry, ctx) => {
  if (declaresKey(entry)) {
    return;
  }
  for (const response of resolveResponses(entry, ctx)) {
    for (const [name, location] of response.headers) {
      if (name.toLowerCase() === "idempotent-replayed") {
        ctx.report({
          message: `${label(entry)} ${response.status} response declares "${name}" but the operation does not accept "Idempotency-Key". Remove the header (ADS-0003).`,
          location,
        });
      }
    }
  }
});

export const ads0003IdempotencyProblems = operationRule((entry, ctx) => {
  if (!declaresKey(entry)) {
    return;
  }
  const responses = resolveResponses(entry, ctx);
  for (const response of responses) {
    if (
      (response.status === "409" || response.status === "422") &&
      hasProblem(responseProblemIds(response, ctx), CONFLICT_PROBLEM)
    ) {
      ctx.report({
        message: `${label(entry)} ${response.status} response uses "${CONFLICT_PROBLEM.name}", which is not a registry problem. Use "IdempotencyKeyReusedProblem" (422) or "${IN_PROGRESS_PROBLEM.name}" (409) (ADS-0003).`,
        location: response.reportLocation,
      });
    }
  }
  for (const problem of EXPECTED_PROBLEMS) {
    const response = responses.find((candidate) => candidate.status === problem.status);
    if (!response) {
      ctx.report({
        message: `${label(entry)} declares "Idempotency-Key" but documents no ${problem.status} response. Add a ${problem.status} application/problem+json response that includes "${problem.name}" (ADS-0003).`,
        location: entry.reportAt(entry.location.child(["responses"])),
      });
      continue;
    }
    if (!hasProblem(responseProblemIds(response, ctx, PROBLEM_MEDIA_TYPE_RE), problem)) {
      ctx.report({
        message: `${label(entry)} ${problem.status} response does not include "${problem.name}" (code "${problem.code}") in its application/problem+json schema (ADS-0003).`,
        location: response.reportLocation,
      });
    }
    if (problem === IN_PROGRESS_PROBLEM && !findHeader(response, "retry-after")) {
      ctx.report({
        message: `${label(entry)} 409 response does not declare a "Retry-After" header. Document "Retry-After" (seconds) for "${problem.name}" (ADS-0003).`,
        location: response.reportLocation,
      });
    }
  }
});

export const ads0003CreateIdempotencyKey = createRootRule(({ root, ctx, ignoreMatcher }) => {
  const { entries, byStructuralKey } = collectIndexedPaths(root, ctx);
  const createPaths = new Set(
    entries
      .filter((entry) => isCollectionCreationPost(entry, byStructuralKey, ctx.resolve))
      .map((entry) => entry.pathTemplate),
  );
  for (const entry of collectOperations(root, ctx)) {
    if (
      entry.method === "post" &&
      entry.idempotencyKeys.length === 0 &&
      createPaths.has(entry.pathTemplate) &&
      !(
        isRecord(entry.operation["x-photon-behavior"]) &&
        entry.operation["x-photon-behavior"].idempotent === true
      ) &&
      !ignoreMatcher.isIgnored({ path: entry.pathTemplate, method: entry.method })
    ) {
      ctx.report({
        message: `${label(entry)} creates a resource in a collection but does not declare "Idempotency-Key". Declare an optional "Idempotency-Key" header so a client can retry the create without creating a duplicate (ADS-0003).`,
        location: entry.reportAt(entry.location.key()),
      });
    }
  }
});

export const ads0003Rules: Record<string, RedoclyOas3Rule> = {
  "ads-0003-idempotency-key-method": ads0003IdempotencyKeyMethod,
  "ads-0003-idempotency-key-optional": ads0003IdempotencyKeyOptional,
  "ads-0003-idempotency-key-name": ads0003IdempotencyKeyName,
  "ads-0003-idempotency-key-schema": ads0003IdempotencyKeySchema,
  "ads-0003-idempotency-no-required-problem": ads0003IdempotencyNoRequiredProblem,
  "ads-0003-idempotent-replayed-header": ads0003IdempotentReplayedHeader,
  "ads-0003-idempotency-problems": ads0003IdempotencyProblems,
  "ads-0003-create-idempotency-key": ads0003CreateIdempotencyKey,
};
