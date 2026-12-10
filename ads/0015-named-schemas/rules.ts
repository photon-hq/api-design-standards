import {
  createRuleIgnoreMatcher,
  extractPointerContext,
  HTTP_METHODS,
  isPointerContextIgnored,
  type RuleIgnoreMatcher,
} from "../../src/ignore.js";
import { isUndocumentedOperation, isValidInternalCallbackPath } from "../../src/openapi-utils.js";
import { isRecord, type UnknownRecord } from "../../src/schema-utils.js";
import type {
  AdsRuleMetadata,
  AdsStandardMetadata,
  RedoclyLocation,
  RedoclyOas3Rule,
} from "../../src/types.js";
import { PLUGIN_ID } from "../0001-resource-identifiers/rules.js";

const errorRule = (name: string, summary: string): AdsRuleMetadata => ({
  name,
  id: `${PLUGIN_ID}/${name}`,
  severity: "error",
  summary,
});

export const ADS_0015_METADATA: AdsStandardMetadata = {
  ads: "0015",
  slug: "ads-0015",
  folder: "0015-named-schemas",
  rules: [
    errorRule(
      "ads-0015-no-unnamed-schemas",
      "Every object, enum, union, union member, and intersection schema that an operation reaches must be a `$ref` to a named component schema.",
    ),
    errorRule(
      "ads-0015-component-name",
      "Every component schema that an operation reaches must have a PascalCase name without generated parts: no hash-like hexadecimal run, no trailing number, and no `Schema` suffix.",
    ),
    errorRule(
      "ads-0015-no-unresolved-references",
      "Every component schema that a `$ref`, a discriminator mapping, or a union's schema for unknown values names must exist.",
    ),
  ],
};

/**
 * The union extension that names the schema for unknown values (ADS-0011 rule
 * 4), and the member that holds it. These lines are the only place the rules
 * read the extension, so renaming it changes them alone.
 */
export const UNION_FALLBACK_EXTENSION = "x-photon-extension";
const UNION_FALLBACK_MEMBER = "fallback";
const DEFINITION_REF_RE = /^#\/\$defs\/([A-Za-z0-9_]+)$/;

const SCHEMA_REF_PREFIX = "#/components/schemas/";
const COMPONENT_NAME_RE = /^[A-Za-z0-9._-]+$/;
const PAYLOAD_KEYWORDS: ReadonlySet<string> = new Set([
  "example",
  "examples",
  "default",
  "const",
  "enum",
]);
const NAMED_KEY_MAPS: ReadonlySet<string> = new Set([
  "properties",
  "patternProperties",
  "dependentSchemas",
  "$defs",
]);
const SHARED_ROOT_TYPES: ReadonlySet<string> = new Set([
  "parameters",
  "headers",
  "requestBodies",
  "responses",
]);
const ANNOTATION_KEYWORDS: ReadonlySet<string> = new Set([
  "title",
  "description",
  "example",
  "examples",
  "default",
  "deprecated",
  "readOnly",
  "writeOnly",
  "$comment",
  "$schema",
]);
const SUBSCHEMA_KEYWORDS = [
  "additionalProperties",
  "unevaluatedProperties",
  "propertyNames",
  "items",
  "unevaluatedItems",
  "contains",
  "not",
  "if",
  "then",
  "else",
] as const;
const ITEM_KEYWORDS: ReadonlySet<string> = new Set(["items", "unevaluatedItems", "contains"]);
const VALUE_KEYWORDS: ReadonlySet<string> = new Set([
  "additionalProperties",
  "unevaluatedProperties",
]);
const PROPERTY_MAP_KEYWORDS = ["properties", "patternProperties", "dependentSchemas"] as const;
const SUCCESS_STATUS_RE = /^2/;
const WORD_BOUNDARY_RE = /([a-z0-9])([A-Z])/g;
const NON_ALPHANUMERIC_RE = /[^A-Za-z0-9]+/;
const PASCAL_CASE_RE = /^[A-Z][A-Za-z0-9]*$/;
const SCHEMA_SUFFIX_RE = /Schema$/;
const HEX_RUN_RE = /[0-9a-f]{8,}/g;
const DIGIT_RE = /\d/;
const HEX_LETTER_RE = /[a-f]/;
const TRAILING_NUMBER_RE = /[A-Za-z]\d+$/;

type Segments = readonly string[];
type RootPosition = "request body" | "response body" | "parameter" | "header";
export type NominalKind = "object" | "enum" | "union" | "intersection";

interface Located {
  readonly value: unknown;
  readonly segments: Segments;
}

interface SchemaRoot {
  readonly segments: Segments;
  readonly schema: unknown;
  readonly position: RootPosition;
  /** The name each operation that reaches the root gives it (undefined: none). */
  readonly names: Set<string | undefined>;
}

interface Position {
  readonly named: boolean;
  readonly where: string;
  /** The position's name, or the name the location rule gives it (undefined: none). */
  readonly name: string | undefined;
}

export type FindingRule = "unnamed" | "name" | "unresolved";

export interface Finding {
  readonly rule: FindingRule;
  readonly segments: Segments;
  readonly message: string;
  readonly onKey?: boolean;
}

export function pascalCase(value: string): string {
  return value
    .replace(WORD_BOUNDARY_RE, "$1 $2")
    .split(NON_ALPHANUMERIC_RE)
    .filter(Boolean)
    .map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`)
    .join("");
}

/** The convention problems of a component schema name (empty when the name conforms). */
export function componentNameProblems(name: string): string[] {
  const problems: string[] = [];
  if (!PASCAL_CASE_RE.test(name)) {
    problems.push(
      "is not PascalCase (ASCII letters and digits, starting with an uppercase letter)",
    );
  }
  if (SCHEMA_SUFFIX_RE.test(name)) {
    problems.push('ends in "Schema"');
  }
  const hashRun = [...name.matchAll(HEX_RUN_RE)]
    .map(([run]) => run)
    .find((run) => DIGIT_RE.test(run) && HEX_LETTER_RE.test(run));
  if (hashRun !== undefined) {
    problems.push(`contains the hash-like hexadecimal run "${hashRun}"`);
  }
  if (TRAILING_NUMBER_RE.test(name)) {
    problems.push("ends in a number");
  }
  return problems;
}

const isReference = (schema: unknown): boolean =>
  isRecord(schema) && typeof schema.$ref === "string";

const annotationOnly = (schema: unknown): boolean =>
  isRecord(schema) && Object.keys(schema).every((key) => ANNOTATION_KEYWORDS.has(key));

const isNullSchema = (schema: unknown): boolean =>
  isRecord(schema) &&
  (schema.type === "null" ||
    (Array.isArray(schema.enum) && schema.enum.length === 1 && schema.enum[0] === null));

const nonEmptyRecord = (value: unknown): boolean =>
  isRecord(value) && Object.keys(value).length > 0;

function unionMembers(schema: UnknownRecord): unknown[] | undefined {
  const members = [schema.oneOf, schema.anyOf].filter(Array.isArray).flat() as unknown[];
  return members.length > 0 ? members : undefined;
}

/**
 * The kind of named type a generator creates for this schema, or undefined
 * for scalars, scalar arrays, free-form maps, references, and nullable
 * wrappers around a single schema.
 */
export function nominalKind(schema: unknown): NominalKind | undefined {
  if (!isRecord(schema) || isReference(schema)) {
    return undefined;
  }
  if (Array.isArray(schema.enum) && schema.enum.some((value) => value !== null)) {
    return "enum";
  }
  const members = unionMembers(schema);
  if (members && members.filter((member) => !isNullSchema(member)).length >= 2) {
    return "union";
  }
  if (Array.isArray(schema.allOf)) {
    const parts = schema.allOf.filter((member) => !annotationOnly(member));
    if (parts.length >= 2 || parts.some((member) => !isReference(member))) {
      return "intersection";
    }
  }
  if (nonEmptyRecord(schema.properties) || nonEmptyRecord(schema.patternProperties)) {
    return "object";
  }
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  // A closed object without properties still becomes a class or a struct.
  if (types.includes("object") && schema.additionalProperties === false) {
    return "object";
  }
  return undefined;
}

function decodeSegment(raw: string): string {
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // Keep a segment that is not valid percent-encoding as written.
  }
  return decoded.replaceAll("~1", "/").replaceAll("~0", "~");
}

const pointerOf = (segments: Segments): string =>
  segments.map((segment) => `/${segment.replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");

function localSegments(ref: string): string[] | undefined {
  return ref.startsWith("#/") ? ref.slice(2).split("/").map(decodeSegment) : undefined;
}

function valueAt(root: UnknownRecord, segments: Segments): unknown {
  let value: unknown = root;
  for (const segment of segments) {
    if (isRecord(value)) {
      value = Object.hasOwn(value, segment) ? value[segment] : undefined;
    } else if (Array.isArray(value)) {
      value = value[Number(segment)];
    } else {
      return undefined;
    }
    if (value === undefined) {
      return undefined;
    }
  }
  return value;
}

/** Follows local `$ref`s on an OpenAPI object (path item, parameter, request body, response, header). */
function deref(root: UnknownRecord, value: unknown, segments: Segments): Located | undefined {
  const seen = new Set<string>();
  let current: Located | undefined = value === undefined ? undefined : { value, segments };
  while (current && isRecord(current.value) && typeof current.value.$ref === "string") {
    const ref = current.value.$ref;
    if (seen.has(ref)) {
      return undefined;
    }
    seen.add(ref);
    const target = localSegments(ref);
    const resolved = target === undefined ? undefined : valueAt(root, target);
    current =
      target === undefined || resolved === undefined
        ? undefined
        : { value: resolved, segments: target };
  }
  return current;
}

function componentName(ref: unknown): string | undefined {
  if (typeof ref !== "string" || !ref.startsWith(SCHEMA_REF_PREFIX)) {
    return undefined;
  }
  const rest = ref.slice(SCHEMA_REF_PREFIX.length);
  return rest.includes("/") ? undefined : decodeSegment(rest);
}

const sharedPrefixLength = (a: string, b: string): number => {
  let index = 0;
  while (index < a.length && a[index] === b[index]) {
    index += 1;
  }
  return index;
};

/**
 * The component a union's fallback names. A `#/components/schemas/<Name>`
 * reference names that component. A `#/$defs/<Name>` reference names the
 * definition the component was generated from: the component named `<Name>`,
 * or one whose name ends in `_<Name>`, preferring the candidate that shares
 * the longest prefix with the component declaring the fallback. Two equal
 * candidates, or none, leave the bare name, which is then unresolved.
 */
function fallbackComponent(
  schemaNames: readonly string[],
  fallback: string,
  namespace: string,
): string | undefined {
  const component = componentName(fallback);
  if (component !== undefined) {
    return component;
  }
  const name = DEFINITION_REF_RE.exec(fallback)?.[1];
  if (name === undefined) {
    return undefined;
  }
  const [best, next] = schemaNames
    .filter((candidate) => candidate === name || candidate.endsWith(`_${name}`))
    .map((candidate) => ({ candidate, score: sharedPrefixLength(candidate, namespace) }))
    .sort((a, b) => b.score - a.score);
  return best === undefined || (next !== undefined && next.score === best.score)
    ? name
    : best.candidate;
}

interface ReferenceVisitor {
  readonly schemaNames: readonly string[];
  component(name: string): void;
  invalidFallback(segments: Segments, fallback: string): void;
}

function unionFallback(
  node: UnknownRecord,
  segments: Segments,
  namespace: string,
  visitor: ReferenceVisitor,
): void {
  const extension = node[UNION_FALLBACK_EXTENSION];
  const fallback = isRecord(extension) ? extension[UNION_FALLBACK_MEMBER] : undefined;
  if (typeof fallback !== "string") {
    return;
  }
  const name = fallbackComponent(visitor.schemaNames, fallback, namespace);
  if (name === undefined) {
    visitor.invalidFallback(
      [...segments, UNION_FALLBACK_EXTENSION, UNION_FALLBACK_MEMBER],
      fallback,
    );
  } else {
    visitor.component(name);
  }
}

/**
 * The component a discriminator \`mapping\` or \`defaultMapping\` value names. A
 * value that is a valid component name is a schema name, as OpenAPI
 * recommends for a value that could also be a relative URI reference; any
 * other value is a URI reference.
 */
function mappingTarget(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  return COMPONENT_NAME_RE.test(value) ? value : componentName(value);
}

function discriminatorTargets(node: UnknownRecord): (string | undefined)[] {
  const discriminator = node.discriminator;
  if (!isRecord(discriminator)) {
    return [];
  }
  const mapping = isRecord(discriminator.mapping) ? Object.values(discriminator.mapping) : [];
  return [...mapping, discriminator.defaultMapping].map(mappingTarget);
}

/**
 * Visits every component schema that \`value\` names: \`$ref\`s, discriminator
 * mappings (including OpenAPI 3.2 \`defaultMapping\`), and union fallbacks,
 * whose types SDKs generate too. \`namespace\` is the component \`value\`
 * defines, if any. Example and default payloads, \`const\`, and \`enum\` are
 * data, not schemas, so their contents are skipped; \`namedKeys\` marks a map
 * whose keys are property or definition names rather than keywords.
 */
function visitReferences(
  value: unknown,
  segments: Segments,
  namespace: string,
  visitor: ReferenceVisitor,
  namedKeys = false,
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      visitReferences(item, [...segments, String(index)], namespace, visitor);
    });
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  if (!namedKeys) {
    for (const name of [componentName(value.$ref), ...discriminatorTargets(value)]) {
      if (name !== undefined) {
        visitor.component(name);
      }
    }
    unionFallback(value, segments, namespace, visitor);
  }
  for (const [key, child] of Object.entries(value)) {
    if (namedKeys || !PAYLOAD_KEYWORDS.has(key)) {
      visitReferences(
        child,
        [...segments, key],
        namespace,
        visitor,
        !namedKeys && NAMED_KEY_MAPS.has(key),
      );
    }
  }
}

/** The one string a schema allows (`const`, or a one-value `enum`). */
function singleString(schema: unknown): string | undefined {
  if (!isRecord(schema)) {
    return undefined;
  }
  if (typeof schema.const === "string") {
    return schema.const;
  }
  return Array.isArray(schema.enum) &&
    schema.enum.length === 1 &&
    typeof schema.enum[0] === "string"
    ? schema.enum[0]
    : undefined;
}

/**
 * The tag value of each member of a tagged union: the value of the
 * `discriminator` property, or else of a property that every inline object
 * member fixes to a different string. Undefined for a member without one.
 */
function unionTags(union: UnknownRecord, members: readonly unknown[]): (string | undefined)[] {
  const inline = members.filter(
    (member): member is UnknownRecord & { properties: UnknownRecord } =>
      isRecord(member) && isRecord(member.properties),
  );
  const declared =
    isRecord(union.discriminator) && typeof union.discriminator.propertyName === "string"
      ? [union.discriminator.propertyName]
      : [];
  const candidates = declared.length > 0 ? declared : Object.keys(inline[0]?.properties ?? {});
  const tag = candidates.find((property) => {
    const values = inline.map((member) => singleString(member.properties[property]));
    return (
      values.length > 0 &&
      values.every((value) => value !== undefined) &&
      new Set(values).size === values.length
    );
  });
  return members.map((member) =>
    tag !== undefined && isRecord(member) && isRecord(member.properties)
      ? singleString(member.properties[tag])
      : undefined,
  );
}

const childName = (parent: string | undefined, suffix: string | undefined): string | undefined =>
  parent === undefined || !suffix ? undefined : `${parent}${suffix}`;

function unnamedMessage(kind: NominalKind, where: string, name: string | undefined): string {
  const suggestion =
    name === undefined || componentNameProblems(name).length > 0
      ? ""
      : `; suggested name "${name}"`;
  return `Inline ${kind} schema (${where}) must be a $ref to a named component schema${suggestion} (ADS-0015).`;
}

function checkSchema(
  schema: unknown,
  segments: Segments,
  position: Position,
  report: (finding: Finding) => void,
): void {
  if (!isRecord(schema)) {
    return;
  }
  const kind = nominalKind(schema);
  if (kind && !position.named) {
    report({
      rule: "unnamed",
      segments,
      message: unnamedMessage(kind, position.where, position.name),
    });
  }
  const nested = (
    child: unknown,
    childSegments: Segments,
    where: string,
    name: string | undefined,
  ) => {
    if (child !== undefined) {
      checkSchema(child, childSegments, { named: false, where, name }, report);
    }
  };
  for (const keyword of PROPERTY_MAP_KEYWORDS) {
    const children = schema[keyword];
    if (!isRecord(children)) {
      continue;
    }
    const property = keyword === "properties";
    for (const [key, child] of Object.entries(children)) {
      nested(
        child,
        [...segments, keyword, key],
        property ? "property" : "map value",
        childName(position.name, property ? pascalCase(key) : "Value"),
      );
    }
  }
  for (const keyword of SUBSCHEMA_KEYWORDS) {
    if (!isRecord(schema[keyword])) {
      continue;
    }
    const item = ITEM_KEYWORDS.has(keyword);
    const value = VALUE_KEYWORDS.has(keyword);
    let where = "subschema";
    if (item) {
      where = "array item";
    } else if (value) {
      where = "map value";
    }
    nested(
      schema[keyword],
      [...segments, keyword],
      where,
      childName(position.name, item ? "Item" : value ? "Value" : undefined),
    );
  }
  if (Array.isArray(schema.prefixItems)) {
    schema.prefixItems.forEach((child, index) => {
      nested(child, [...segments, "prefixItems", String(index)], "array item", undefined);
    });
  }
  // allOf members compose into this schema, so they carry its name.
  if (Array.isArray(schema.allOf)) {
    schema.allOf.forEach((member, index) => {
      checkSchema(
        member,
        [...segments, "allOf", String(index)],
        { ...position, named: true },
        report,
      );
    });
  }
  for (const keyword of ["oneOf", "anyOf"] as const) {
    const members = schema[keyword];
    if (!Array.isArray(members)) {
      continue;
    }
    const union = kind === "union";
    const tags = union ? unionTags(schema, members) : [];
    members.forEach((member, index) => {
      const tag = tags[index];
      // A nullable wrapper (one non-null member) passes its own position on.
      const memberPosition: Position = union
        ? {
            named: false,
            where: "union member",
            name: childName(position.name, tag === undefined ? undefined : pascalCase(tag)),
          }
        : position;
      checkSchema(member, [...segments, keyword, String(index)], memberPosition, report);
    });
  }
}

/**
 * The name of an operation root: `<Operation>Request` for a request body,
 * `<Operation>Response` for an operation's only success body, and
 * `<Operation><Name>` for a parameter or header. A root shared through
 * `components` is named after its component. Error bodies and operations
 * with several success bodies get no name.
 */
function rootName(
  segments: Segments,
  operationId: string | undefined,
  suffix: string | undefined,
): string | undefined {
  const [first, type, component, child, header] = segments;
  if (
    first === "components" &&
    type !== undefined &&
    SHARED_ROOT_TYPES.has(type) &&
    component !== undefined
  ) {
    return (
      pascalCase(component) +
      (child === "headers" && header !== undefined ? pascalCase(header) : "")
    );
  }
  return operationId === undefined || suffix === undefined
    ? undefined
    : `${pascalCase(operationId)}${suffix}`;
}

interface CheckedOperation {
  readonly item: Located;
  readonly method: string;
  readonly operation: UnknownRecord;
  readonly operationId: string | undefined;
}

/**
 * The operations the standard covers: every operation under `paths` and
 * `webhooks`, except third-party callbacks under `/v1/internal/`
 * (ADS-0012), operations marked `"x-photon-documented": false`, and
 * operations an `ignore` entry matches.
 */
function checkedOperations(
  root: UnknownRecord,
  ignoreMatcher: RuleIgnoreMatcher,
): CheckedOperation[] {
  const operations: CheckedOperation[] = [];
  for (const container of ["paths", "webhooks"] as const) {
    const items = root[container];
    if (!isRecord(items)) {
      continue;
    }
    for (const [key, rawItem] of Object.entries(items)) {
      if (container === "paths" && isValidInternalCallbackPath(key)) {
        continue;
      }
      const item = deref(root, rawItem, [container, key]);
      if (!(item && isRecord(item.value))) {
        continue;
      }
      for (const method of HTTP_METHODS) {
        const operation = item.value[method];
        if (
          !isRecord(operation) ||
          isUndocumentedOperation(operation) ||
          (container === "paths" && ignoreMatcher.isIgnored({ path: key, method }))
        ) {
          continue;
        }
        const operationId =
          typeof operation.operationId === "string" ? operation.operationId : undefined;
        operations.push({ item, method, operation, operationId });
      }
    }
  }
  return operations;
}

/** Every schema position an operation declares directly, keyed by pointer. */
function operationRoots(
  root: UnknownRecord,
  operations: readonly CheckedOperation[],
): SchemaRoot[] {
  const roots = new Map<string, SchemaRoot>();
  const add = (
    segments: Segments,
    schema: unknown,
    position: RootPosition,
    operationId: string | undefined,
    suffix: string | undefined,
  ): void => {
    if (schema === undefined) {
      return;
    }
    const key = pointerOf(segments);
    const entry = roots.get(key) ?? {
      segments,
      schema,
      position,
      names: new Set<string | undefined>(),
    };
    entry.names.add(rootName(segments, operationId, suffix));
    roots.set(key, entry);
  };
  const content = (
    holder: unknown,
    segments: Segments,
    position: RootPosition,
    operationId: string | undefined,
    suffix: string | undefined,
  ): void => {
    if (!(isRecord(holder) && isRecord(holder.content))) {
      return;
    }
    const media = Object.entries(holder.content).filter((entry): entry is [string, UnknownRecord] =>
      isRecord(entry[1]),
    );
    // One name cannot cover several media schemas: suggest it only for a single one.
    const named =
      media.filter(([, value]) => value.schema !== undefined).length === 1 ? suffix : undefined;
    for (const [type, value] of media) {
      add([...segments, "content", type, "schema"], value.schema, position, operationId, named);
    }
  };
  const parameterSchemas = (
    value: unknown,
    segments: Segments,
    operationId: string | undefined,
    header?: string,
  ): void => {
    const resolved = deref(root, value, segments);
    if (!(resolved && isRecord(resolved.value))) {
      return;
    }
    const position =
      header !== undefined || resolved.value.in === "header" ? "header" : "parameter";
    const name =
      header ?? (typeof resolved.value.name === "string" ? resolved.value.name : undefined);
    const suffix = name === undefined ? undefined : pascalCase(name);
    add([...resolved.segments, "schema"], resolved.value.schema, position, operationId, suffix);
    content(resolved.value, resolved.segments, position, operationId, suffix);
  };

  for (const { item, method, operation, operationId } of operations) {
    const operationSegments = [...item.segments, method];
    for (const [holder, segments] of [
      [item.value, item.segments],
      [operation, operationSegments],
    ] as const) {
      if (isRecord(holder) && Array.isArray(holder.parameters)) {
        holder.parameters.forEach((parameter, index) => {
          parameterSchemas(parameter, [...segments, "parameters", String(index)], operationId);
        });
      }
    }
    const body = deref(root, operation.requestBody, [...operationSegments, "requestBody"]);
    if (body) {
      content(body.value, body.segments, "request body", operationId, "Request");
    }
    const responses = Object.entries(isRecord(operation.responses) ? operation.responses : {}).map(
      ([status, value]) => ({
        status,
        response: deref(root, value, [...operationSegments, "responses", status]),
      }),
    );
    const successBodies = responses.filter(
      ({ status, response }) =>
        SUCCESS_STATUS_RE.test(status) &&
        isRecord(response?.value) &&
        isRecord(response.value.content),
    );
    for (const { status, response } of responses) {
      if (!(response && isRecord(response.value))) {
        continue;
      }
      const onlySuccess = successBodies.length === 1 && SUCCESS_STATUS_RE.test(status);
      content(
        response.value,
        response.segments,
        "response body",
        operationId,
        onlySuccess ? "Response" : undefined,
      );
      const headers = isRecord(response.value.headers) ? response.value.headers : {};
      for (const [header, headerValue] of Object.entries(headers)) {
        parameterSchemas(
          headerValue,
          [...response.segments, "headers", header],
          operationId,
          header,
        );
      }
    }
  }
  return [...roots.values()];
}

/** Every ADS-0015 finding in `root`, for the operations `ignoreMatcher` leaves in. */
export function findNamingProblems(
  root: UnknownRecord,
  ignoreMatcher: RuleIgnoreMatcher,
): Finding[] {
  const schemas =
    isRecord(root.components) && isRecord(root.components.schemas) ? root.components.schemas : {};
  const roots = operationRoots(root, checkedOperations(root, ignoreMatcher));
  const reached = new Set<string>();
  const queue: string[] = [];
  const findings: Finding[] = [];
  const visitor: ReferenceVisitor = {
    schemaNames: Object.keys(schemas),
    component(name) {
      if (!reached.has(name)) {
        reached.add(name);
        queue.push(name);
      }
    },
    invalidFallback(segments, fallback) {
      findings.push({
        rule: "unresolved",
        segments,
        message: `The union's schema for unknown values, "${fallback}", is not a reference to a component schema (ADS-0015).`,
      });
    },
  };
  for (const schemaRoot of roots) {
    visitReferences(schemaRoot.schema, schemaRoot.segments, "", visitor);
  }
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    if (Object.hasOwn(schemas, name)) {
      visitReferences(schemas[name], ["components", "schemas", name], name, visitor);
    }
  }

  const report = (finding: Finding): void => {
    findings.push(finding);
  };
  for (const schemaRoot of roots) {
    // A root that operations would name differently gets no suggestion.
    const name = schemaRoot.names.size === 1 ? [...schemaRoot.names][0] : undefined;
    checkSchema(
      schemaRoot.schema,
      schemaRoot.segments,
      { named: false, where: schemaRoot.position, name },
      report,
    );
  }
  for (const name of [...reached].sort()) {
    const segments = ["components", "schemas", name];
    if (!Object.hasOwn(schemas, name)) {
      report({
        rule: "unresolved",
        segments,
        message: `Component schema "${name}" is referenced but not defined in components.schemas (ADS-0015).`,
      });
      continue;
    }
    const problems = componentNameProblems(name);
    if (problems.length > 0) {
      report({
        rule: "name",
        segments,
        onKey: true,
        message: `Component schema name "${name}" ${problems.join("; ")} (ADS-0015).`,
      });
    }
    checkSchema(schemas[name], segments, { named: true, where: "component", name }, report);
  }
  return findings;
}

function createNamingRule(rule: FindingRule): RedoclyOas3Rule {
  return (options = {}) => {
    const ignoreMatcher = createRuleIgnoreMatcher(options);
    return {
      Root: {
        leave(root, ctx) {
          if (!isRecord(root)) {
            return;
          }
          const reported = new Set<string>();
          for (const finding of findNamingProblems(root, ignoreMatcher)) {
            const pointer = pointerOf(finding.segments);
            if (finding.rule !== rule || reported.has(pointer)) {
              continue;
            }
            reported.add(pointer);
            const location: RedoclyLocation = ctx.location.child([...finding.segments]);
            if (isPointerContextIgnored(ignoreMatcher, extractPointerContext(location.pointer))) {
              continue;
            }
            ctx.report({
              message: finding.message,
              location: finding.onKey ? location.key() : location,
            });
          }
        },
      },
    };
  };
}

export const ads0015Rules: Record<string, RedoclyOas3Rule> = {
  "ads-0015-no-unnamed-schemas": createNamingRule("unnamed"),
  "ads-0015-component-name": createNamingRule("name"),
  "ads-0015-no-unresolved-references": createNamingRule("unresolved"),
};
