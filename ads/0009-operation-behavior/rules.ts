import { createRootRule, isUndocumentedOperation } from "../../src/openapi-utils.js";
import {
  getRefIntermediateHops,
  isRecord,
  resolveRecordWithLocation,
  safeResolveRecord,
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
import { collectOperations, type OperationEntry } from "../0003-idempotency-key/rules.js";

const rule = (name: string, severity: AdsRuleSeverity, summary: string): AdsRuleMetadata => ({
  name,
  id: `${PLUGIN_ID}/${name}`,
  severity,
  summary,
});

export const ADS_0009_METADATA: AdsStandardMetadata = {
  ads: "0009",
  slug: "ads-0009",
  folder: "0009-operation-behavior",
  rules: [
    rule(
      "ads-0009-behavior-declared",
      "error",
      "Every operation under `paths` must declare `x-photon-behavior` as an object with exactly the four boolean marks `readOnly`, `destructive`, `idempotent`, and `openWorld`.",
    ),
    rule(
      "ads-0009-mcp-extension",
      "error",
      "`x-photon-mcp` must be an object whose only key is the boolean `enabled`. Behavior marks belong in `x-photon-behavior`.",
    ),
    rule(
      "ads-0009-behavior-method",
      "error",
      "Behavior marks must agree with the HTTP method: a `GET` or `HEAD` is idempotent and read-only, with the ADS-0005 exception for protocol-mandated browser callbacks, `readOnly: true` never goes with `destructive: true`, and a `POST` or `PATCH` that declares `Idempotency-Key` is `idempotent: false`.",
    ),
    rule(
      "ads-0009-behavior-review",
      "warn",
      "Flags a `PUT`, `PATCH`, or `DELETE` that is not `destructive: true`, and a `PUT` or `DELETE` that is not `idempotent: true`.",
    ),
  ],
};

export const BEHAVIOR_EXTENSION = "x-photon-behavior";
export const MCP_EXTENSION = "x-photon-mcp";
export const BEHAVIOR_MARKS = ["readOnly", "destructive", "idempotent", "openWorld"] as const;

export type BehaviorMark = (typeof BEHAVIOR_MARKS)[number];
export type BehaviorMarks = Partial<Record<BehaviorMark, boolean>>;

const BEHAVIOR_MARK_NAMES = new Set<string>(BEHAVIOR_MARKS);
const MCP_HINT_NAMES = new Set(BEHAVIOR_MARKS.map((mark) => `${mark}Hint`));
const MARK_LIST = "readOnly, destructive, idempotent, and openWorld";

export function readBehaviorMarks(operation: UnknownRecord): BehaviorMarks {
  const behavior = operation[BEHAVIOR_EXTENSION];
  const marks: BehaviorMarks = {};
  if (!isRecord(behavior)) {
    return marks;
  }
  for (const mark of BEHAVIOR_MARKS) {
    const value = behavior[mark];
    if (typeof value === "boolean") {
      marks[mark] = value;
    }
  }
  return marks;
}

const label = (entry: OperationEntry): string =>
  `${entry.method.toUpperCase()} "${entry.pathTemplate}"`;

const at = (entry: OperationEntry, ...keys: string[]): RedoclyLocation =>
  entry.reportAt(entry.location.child(keys));

function report(
  ctx: RedoclyUserContext,
  entry: OperationEntry,
  location: RedoclyLocation,
  message: string,
): void {
  ctx.report({ message: `${label(entry)} ${message} (ADS-0009).`, location });
}

function operationRule(
  check: (entry: OperationEntry, ctx: RedoclyUserContext, schemaRefSiblings: boolean) => void,
): RedoclyOas3Rule {
  return createRootRule(({ root, ctx, ignoreMatcher }) => {
    for (const entry of collectOperations(root, ctx)) {
      if (
        !isUndocumentedOperation(entry.operation) &&
        !ignoreMatcher.isIgnored({ path: entry.pathTemplate, method: entry.method })
      ) {
        check(entry, ctx, typeof root.openapi === "string" && !root.openapi.startsWith("3.0."));
      }
    }
  });
}

export const ads0009BehaviorDeclared = operationRule((entry, ctx) => {
  const behavior = entry.operation[BEHAVIOR_EXTENSION];
  if (behavior === undefined) {
    report(
      ctx,
      entry,
      entry.reportAt(entry.location.key()),
      `does not declare "${BEHAVIOR_EXTENSION}". Declare the boolean marks ${MARK_LIST}`,
    );
    return;
  }
  if (!isRecord(behavior)) {
    report(
      ctx,
      entry,
      at(entry, BEHAVIOR_EXTENSION),
      `declares "${BEHAVIOR_EXTENSION}" as ${JSON.stringify(behavior)}. It must be an object with the boolean marks ${MARK_LIST}`,
    );
    return;
  }
  const missing = BEHAVIOR_MARKS.filter((mark) => behavior[mark] === undefined);
  if (missing.length > 0) {
    report(
      ctx,
      entry,
      at(entry, BEHAVIOR_EXTENSION),
      `does not set ${missing.map((mark) => `"${mark}"`).join(", ")} in "${BEHAVIOR_EXTENSION}". Set all four marks to true or false`,
    );
  }
  for (const [key, value] of Object.entries(behavior)) {
    if (!BEHAVIOR_MARK_NAMES.has(key)) {
      report(
        ctx,
        entry,
        at(entry, BEHAVIOR_EXTENSION, key),
        `declares "${key}" in "${BEHAVIOR_EXTENSION}", which is not a behavior mark. The only keys are ${MARK_LIST}`,
      );
    } else if (typeof value !== "boolean") {
      report(
        ctx,
        entry,
        at(entry, BEHAVIOR_EXTENSION, key),
        `sets "${BEHAVIOR_EXTENSION}.${key}" to ${JSON.stringify(value)}. Set it to true or false`,
      );
    }
  }
});

export const ads0009McpExtension = operationRule((entry, ctx) => {
  const mcp = entry.operation[MCP_EXTENSION];
  if (mcp === undefined) {
    return;
  }
  if (!isRecord(mcp)) {
    report(
      ctx,
      entry,
      at(entry, MCP_EXTENSION),
      `declares "${MCP_EXTENSION}" as ${JSON.stringify(mcp)}. It must be an object whose only key is the boolean "enabled"`,
    );
    return;
  }
  if (mcp.enabled === undefined) {
    report(
      ctx,
      entry,
      at(entry, MCP_EXTENSION),
      `declares "${MCP_EXTENSION}" without "enabled". Set "enabled" to true or false`,
    );
  } else if (typeof mcp.enabled !== "boolean") {
    report(
      ctx,
      entry,
      at(entry, MCP_EXTENSION, "enabled"),
      `sets "${MCP_EXTENSION}.enabled" to ${JSON.stringify(mcp.enabled)}. Set it to true or false`,
    );
  }
  for (const key of Object.keys(mcp)) {
    if (key === "enabled") {
      continue;
    }
    report(
      ctx,
      entry,
      at(entry, MCP_EXTENSION, key),
      BEHAVIOR_MARK_NAMES.has(key) || MCP_HINT_NAMES.has(key)
        ? `declares the behavior mark "${key}" in "${MCP_EXTENSION}". Behavior marks belong in "${BEHAVIOR_EXTENSION}"; "${MCP_EXTENSION}" only says whether the MCP server offers the operation`
        : `declares "${key}" in "${MCP_EXTENSION}". The only key is "enabled"`,
    );
  }
});

// ADS-0005 also requires runtime checks for initiator binding, expiry and replay.
// OpenAPI can verify only the observable portion of that contract.
function isBoundBrowserCallback(
  entry: OperationEntry,
  ctx: RedoclyUserContext,
  schemaRefSiblings: boolean,
): boolean {
  if (
    entry.method !== "get" ||
    !/\/callback(?:\/(?:[a-zA-Z0-9_-]+|\{provider\}))?$/.test(entry.pathTemplate)
  )
    return false;
  if (
    !entry.parameters.some(
      ({ node }) =>
        node.in === "query" &&
        ["state", "attempt", "external-id"].some((name) => node.name === name),
    )
  )
    return false;
  const responses = entry.operation.responses;
  if (
    !isRecord(responses) ||
    Object.keys(responses).some(
      (code) => !code.startsWith("x-") && code !== "302" && !/^[45](?:\d{2}|XX)$/.test(code),
    )
  )
    return false;
  const response = resolveRecordWithLocation(
    ctx.resolve,
    responses["302"],
    entry.location.child(["responses", "302"]),
  );
  if (!response || response.node.content !== undefined || !isRecord(response.node.headers))
    return false;
  const headerSchema = (name: string) => {
    const pair = Object.entries(response.node.headers as UnknownRecord).find(
      ([key]) => key.toLowerCase() === name,
    );
    if (!pair) return undefined;
    const header = resolveRecordWithLocation(
      ctx.resolve,
      pair[1],
      response.location.child(["headers", pair[0]]),
    );
    if (header?.node.required !== true) return undefined;
    const schema = header.node.schema;
    if (!isRecord(schema)) return undefined;
    if (typeof schema.$ref !== "string") return [schema];
    const resolved = safeResolveRecord(ctx.resolve, schema, header.location.source?.absoluteRef);
    if (!resolved?.node) return undefined;
    // OpenAPI 3.1 Schema Object siblings constrain the referenced schema as well.
    return schemaRefSiblings
      ? [schema, ...getRefIntermediateHops(schema, resolved).map((hop) => hop.node), resolved.node]
      : [resolved.node];
  };
  const declaresString = (parts: UnknownRecord[] | undefined) =>
    parts?.some((part) => part.type === "string") &&
    parts.every((part) => part.type === undefined || part.type === "string");
  const cache = headerSchema("cache-control");
  return Boolean(
    declaresString(headerSchema("location")) &&
      declaresString(cache) &&
      cache?.every(
        (part) =>
          (part.const === undefined || part.const === "no-store") &&
          (part.enum === undefined || (Array.isArray(part.enum) && part.enum.includes("no-store"))),
      ) &&
      cache.some(
        (part) =>
          part.const === "no-store" ||
          (Array.isArray(part.enum) && part.enum.length === 1 && part.enum[0] === "no-store"),
      ),
  );
}

export const ads0009BehaviorMethod = operationRule((entry, ctx, schemaRefSiblings) => {
  const marks = readBehaviorMarks(entry.operation);
  const method = entry.method.toUpperCase();
  if (entry.method === "get" || entry.method === "head") {
    for (const mark of ["readOnly", "idempotent"] as const) {
      if (
        marks[mark] === false &&
        !(mark === "readOnly" && isBoundBrowserCallback(entry, ctx, schemaRefSiblings))
      ) {
        report(
          ctx,
          entry,
          at(entry, BEHAVIOR_EXTENSION, mark),
          `sets "${mark}: false". A ${method} is safe and idempotent (RFC 9110, ADS-0005), so set "${mark}: true"`,
        );
      }
    }
  }
  if (marks.readOnly === true && marks.destructive === true) {
    report(
      ctx,
      entry,
      at(entry, BEHAVIOR_EXTENSION, "destructive"),
      'sets "readOnly: true" and "destructive: true". A read-only operation changes nothing, so set "destructive: false"',
    );
  }
  if (
    (entry.method === "post" || entry.method === "patch") &&
    marks.idempotent === true &&
    entry.idempotencyKeys.length > 0
  ) {
    report(
      ctx,
      entry,
      at(entry, BEHAVIOR_EXTENSION, "idempotent"),
      `sets "idempotent: true" and declares "Idempotency-Key". "idempotent" says that repeating the ${method} without a key has no further effect, and an operation that needs the key to be safe to retry is not idempotent (ADS-0003). Set "idempotent: false", or remove "Idempotency-Key" if repeating the ${method} without a key has no further effect`,
    );
  }
});

export const ads0009BehaviorReview = operationRule((entry, ctx) => {
  const marks = readBehaviorMarks(entry.operation);
  const method = entry.method.toUpperCase();
  if (entry.method === "delete" && marks.destructive === false) {
    report(
      ctx,
      entry,
      at(entry, BEHAVIOR_EXTENSION, "destructive"),
      'sets "destructive: false", but a DELETE removes existing state. Set "destructive: true", or add an ignore entry whose reason says why the operation changes no stored state',
    );
  }
  if (
    (entry.method === "put" || entry.method === "patch") &&
    marks.readOnly === false &&
    marks.destructive === false
  ) {
    report(
      ctx,
      entry,
      at(entry, BEHAVIOR_EXTENSION, "destructive"),
      `sets "destructive: false", but a ${method} can overwrite existing values. Set "destructive: true", or add an ignore entry whose reason says why the operation only adds what the caller can remove`,
    );
  }
  if ((entry.method === "put" || entry.method === "delete") && marks.idempotent === false) {
    report(
      ctx,
      entry,
      at(entry, BEHAVIOR_EXTENSION, "idempotent"),
      `sets "idempotent: false", but RFC 9110 defines ${method} as idempotent. Set "idempotent: true", or add an ignore entry whose reason says why repeating it has a further effect`,
    );
  }
});

export const ads0009Rules: Record<string, RedoclyOas3Rule> = {
  "ads-0009-behavior-declared": ads0009BehaviorDeclared,
  "ads-0009-mcp-extension": ads0009McpExtension,
  "ads-0009-behavior-method": ads0009BehaviorMethod,
  "ads-0009-behavior-review": ads0009BehaviorReview,
};
