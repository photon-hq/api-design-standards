import { extractPointerContext, HTTP_METHODS, type RuleIgnoreMatcher } from "../../src/ignore.js";
import {
  createRootRule,
  isUndocumentedOperation,
  isValidInternalCallbackPath,
} from "../../src/openapi-utils.js";
import { isRecord, type UnknownRecord } from "../../src/schema-utils.js";
import type { AdsRuleMetadata, AdsStandardMetadata, RedoclyOas3Rule } from "../../src/types.js";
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
 * The union extensions that name the schema for unknown values, each with the
 * member that holds it: `x-photon-union` (ADS-0011), and `x-photon-extension`,
 * the existing extension that ADS-0011 rule 2 asks to rename. These lines are
 * the only place the rules read them, so renaming one changes them alone.
 */
export const UNION_FALLBACK_EXTENSIONS = [
  ["x-photon-union", "unknown"],
  ["x-photon-extension", "fallback"],
] as const;
const DEFINITION_REF_RE = /^#\/\$defs\/([A-Za-z0-9_]+)$/;

const SCHEMA_REF_PREFIX = "#/components/schemas/";
const COMPONENT_NAME_RE = /^[A-Za-z0-9._-]+$/;
const MULTIPART_RE = /^multipart\//i;
const ENCODING_KEYWORDS: ReadonlySet<string> = new Set([
  "encoding",
  "prefixEncoding",
  "itemEncoding",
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
  "contentSchema",
] as const;
const ITEM_KEYWORDS: ReadonlySet<string> = new Set(["items", "unevaluatedItems", "contains"]);
const VALUE_KEYWORDS: ReadonlySet<string> = new Set([
  "additionalProperties",
  "unevaluatedProperties",
]);
const PROPERTY_MAP_KEYWORDS = ["properties", "patternProperties", "dependentSchemas"] as const;
const SCHEMA_LIST_KEYWORDS = ["allOf", "oneOf", "anyOf", "prefixItems"] as const;
const UNION_KEYWORDS = ["oneOf", "anyOf"] as const;
/** OpenAPI 3.2 adds `query` to the fixed operations of a path item. */
const OPERATION_METHODS = [...HTTP_METHODS, "query"] as const;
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

/** A schema whose only value is `null`: `type: null` (or `[null]`), `const: null`, or `enum: [null]`. */
function isNullSchema(schema: unknown): boolean {
  if (!isRecord(schema)) {
    return false;
  }
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  return (
    (types.length > 0 && types.every((type) => type === "null")) ||
    schema.const === null ||
    (Array.isArray(schema.enum) && schema.enum.length === 1 && schema.enum[0] === null)
  );
}

const nonEmptyRecord = (value: unknown): boolean =>
  isRecord(value) && Object.keys(value).length > 0;

/** A `oneOf` or `anyOf` list with two or more members that are not `null`. */
const isUnion = (members: unknown): members is unknown[] =>
  Array.isArray(members) && members.filter((member) => !isNullSchema(member)).length >= 2;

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
  if (UNION_KEYWORDS.some((keyword) => isUnion(schema[keyword]))) {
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

/**
 * The location a local `$ref` points to when it is not a component schema,
 * such as `#/components/schemas/Pet/$defs/Owner`.
 */
function pointerTarget(ref: unknown): string[] | undefined {
  return typeof ref === "string" && componentName(ref) === undefined
    ? localSegments(ref)
    : undefined;
}

const sharedPrefixLength = (a: string, b: string): number => {
  let index = 0;
  while (index < a.length && a[index] === b[index]) {
    index += 1;
  }
  return index;
};

type FallbackTarget = { readonly component: string } | { readonly ambiguous: readonly string[] };

/**
 * The component a union's fallback names. A `#/components/schemas/<Name>`
 * reference names that component. A `#/$defs/<Name>` reference names the
 * definition the component was generated from: the component named `<Name>`,
 * or one whose name ends in `_<Name>`, preferring the candidate that shares
 * the longest prefix with the component declaring the fallback. Two equal
 * candidates make it ambiguous; none leaves the bare name, which is then
 * unresolved. Any other value names no component.
 */
function fallbackComponent(
  schemaNames: readonly string[],
  fallback: string,
  namespace: string,
): FallbackTarget | undefined {
  const component = componentName(fallback);
  if (component !== undefined) {
    return { component };
  }
  const name = DEFINITION_REF_RE.exec(fallback)?.[1];
  if (name === undefined) {
    return undefined;
  }
  let best = -1;
  let top: string[] = [];
  for (const candidate of schemaNames) {
    if (candidate !== name && !candidate.endsWith(`_${name}`)) {
      continue;
    }
    const score = sharedPrefixLength(candidate, namespace);
    if (score > best) {
      best = score;
      top = [candidate];
    } else if (score === best) {
      top.push(candidate);
    }
  }
  const [first, ...others] = top.sort();
  if (first === undefined) {
    return { component: name };
  }
  return others.length === 0 ? { component: first } : { ambiguous: [first, ...others] };
}

interface ReferenceVisitor {
  readonly schemaNames: readonly string[];
  component(name: string): void;
  pointer(segments: Segments): void;
  fallbackProblem(segments: Segments, message: string): void;
}

function unionFallbacks(
  node: UnknownRecord,
  segments: Segments,
  namespace: string,
  visitor: ReferenceVisitor,
): void {
  for (const [extensionName, member] of UNION_FALLBACK_EXTENSIONS) {
    const extension = node[extensionName];
    const fallback = isRecord(extension) ? extension[member] : undefined;
    if (typeof fallback !== "string") {
      continue;
    }
    const target = fallbackComponent(visitor.schemaNames, fallback, namespace);
    const at = [...segments, extensionName, member];
    if (target === undefined) {
      visitor.fallbackProblem(
        at,
        `The union's schema for unknown values, "${fallback}", is not a reference to a component schema (ADS-0015).`,
      );
    } else if ("ambiguous" in target) {
      visitor.fallbackProblem(
        at,
        `The union's schema for unknown values, "${fallback}", matches several component schemas equally (${target.ambiguous.map((name) => `"${name}"`).join(", ")}); use a "#/components/schemas/<Name>" reference (ADS-0015).`,
      );
    } else {
      visitor.component(target.component);
    }
  }
}

/**
 * The component a discriminator `mapping` or `defaultMapping` value names. A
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

/** The subschemas of `schema`, by the JSON Schema keywords that hold schemas. */
function subschemas(schema: UnknownRecord, segments: Segments): Located[] {
  const found: Located[] = [];
  for (const keyword of SUBSCHEMA_KEYWORDS) {
    if (schema[keyword] !== undefined) {
      found.push({ value: schema[keyword], segments: [...segments, keyword] });
    }
  }
  for (const keyword of SCHEMA_LIST_KEYWORDS) {
    const list = schema[keyword];
    if (Array.isArray(list)) {
      list.forEach((value, index) => {
        found.push({ value, segments: [...segments, keyword, String(index)] });
      });
    }
  }
  for (const keyword of PROPERTY_MAP_KEYWORDS) {
    const map = schema[keyword];
    if (isRecord(map)) {
      for (const [key, value] of Object.entries(map)) {
        found.push({ value, segments: [...segments, keyword, key] });
      }
    }
  }
  return found;
}

/**
 * Visits every component schema that `schema` names: `$ref`s, discriminator
 * mappings (including OpenAPI 3.2 `defaultMapping`), and union fallbacks,
 * whose types SDKs generate too, and every other local location a `$ref`
 * points to. `namespace` is the component `schema` belongs to, if any. Only
 * schema keywords lead to subschemas, so example and default payloads,
 * `const`, `enum`, and extension values are data and are skipped.
 */
function visitReferences(
  schema: unknown,
  segments: Segments,
  namespace: string,
  visitor: ReferenceVisitor,
): void {
  if (!isRecord(schema)) {
    return;
  }
  for (const name of [componentName(schema.$ref), ...discriminatorTargets(schema)]) {
    if (name !== undefined) {
      visitor.component(name);
    }
  }
  const target = pointerTarget(schema.$ref);
  if (target !== undefined) {
    visitor.pointer(target);
  }
  unionFallbacks(schema, segments, namespace, visitor);
  for (const child of subschemas(schema, segments)) {
    visitReferences(child.value, child.segments, namespace, visitor);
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
  for (const keyword of UNION_KEYWORDS) {
    const members = schema[keyword];
    if (!Array.isArray(members)) {
      continue;
    }
    const union = isUnion(members);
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
 * `<Operation><Name>` for a parameter or header, followed by `Item` for the
 * item schema of a stream. A root shared through `components` is named after
 * its component. Error bodies, operations with several success bodies, and
 * the headers of a multipart part get no name.
 */
function rootName(
  segments: Segments,
  operationId: string | undefined,
  suffix: string | undefined,
): string | undefined {
  const partHeader = segments.some(
    (segment, index) => segment === "content" && ENCODING_KEYWORDS.has(segments[index + 2] ?? ""),
  );
  if (partHeader) {
    return undefined;
  }
  const item = segments.at(-1) === "itemSchema" ? "Item" : "";
  const [first, type, component, child, header] = segments;
  if (
    first === "components" &&
    type !== undefined &&
    SHARED_ROOT_TYPES.has(type) &&
    component !== undefined
  ) {
    return (
      pascalCase(component) +
      (child === "headers" && header !== undefined ? pascalCase(header) : "") +
      item
    );
  }
  return operationId === undefined || suffix === undefined
    ? undefined
    : `${pascalCase(operationId)}${suffix}${item}`;
}

interface MultipartPart {
  readonly encoding: UnknownRecord;
  readonly segments: Segments;
}

/**
 * The Encoding Objects of a multipart media type: `encoding`, and OpenAPI
 * 3.2's `prefixEncoding` and `itemEncoding`, with the nested ones of each
 * part that is multipart itself.
 */
function multipartParts(holder: UnknownRecord, segments: Segments): MultipartPart[] {
  const encodings: Located[] = [
    ...Object.entries(isRecord(holder.encoding) ? holder.encoding : {}).map(([part, value]) => ({
      value,
      segments: [...segments, "encoding", part],
    })),
    ...(Array.isArray(holder.prefixEncoding) ? holder.prefixEncoding : []).map(
      (value: unknown, index) => ({
        value,
        segments: [...segments, "prefixEncoding", String(index)],
      }),
    ),
    { value: holder.itemEncoding, segments: [...segments, "itemEncoding"] },
  ];
  return encodings.flatMap(({ value, segments: partSegments }) => {
    if (!isRecord(value)) {
      return [];
    }
    const multipart =
      typeof value.contentType === "string" &&
      value.contentType.split(",").some((type) => MULTIPART_RE.test(type.trim()));
    return [
      { encoding: value, segments: partSegments },
      ...(multipart ? multipartParts(value, partSegments) : []),
    ];
  });
}

interface CheckedOperation {
  readonly item: Located;
  readonly segments: Segments;
  readonly operation: UnknownRecord;
  readonly operationId: string | undefined;
}

/**
 * The operations the standard covers: every operation under `paths` and
 * `webhooks`, including OpenAPI 3.2 `query` and `additionalOperations`, except
 * third-party callbacks under `/v1/internal/` (ADS-0012), operations marked
 * `"x-photon-documented": false`, and operations that an `ignore` entry
 * matches by the path or webhook name that declares them.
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
      const pathItem: UnknownRecord = item.value;
      const additional = isRecord(pathItem.additionalOperations)
        ? pathItem.additionalOperations
        : {};
      const candidates: [string, unknown, Segments][] = [
        ...OPERATION_METHODS.map((method): [string, unknown, Segments] => [
          method,
          pathItem[method],
          [...item.segments, method],
        ]),
        ...Object.entries(additional).map(([method, operation]): [string, unknown, Segments] => [
          method,
          operation,
          [...item.segments, "additionalOperations", method],
        ]),
      ];
      for (const [method, operation, segments] of candidates) {
        if (
          !isRecord(operation) ||
          isUndocumentedOperation(operation) ||
          ignoreMatcher.isIgnored({ path: key, method })
        ) {
          continue;
        }
        const operationId =
          typeof operation.operationId === "string" ? operation.operationId : undefined;
        operations.push({ item, segments, operation, operationId });
      }
    }
  }
  return operations;
}

const parameterKey = ({ value }: Located): string =>
  isRecord(value) ? `${String(value.in)} ${String(value.name)}` : "";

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
  function content(
    holder: unknown,
    segments: Segments,
    position: RootPosition,
    operationId: string | undefined,
    suffix: string | undefined,
  ): void {
    if (!(isRecord(holder) && isRecord(holder.content))) {
      return;
    }
    const media = Object.entries(holder.content).filter((entry): entry is [string, UnknownRecord] =>
      isRecord(entry[1]),
    );
    // One name cannot cover several media schemas: suggest it only for a single one.
    const named =
      media.filter(([, value]) => value.schema !== undefined || value.itemSchema !== undefined)
        .length === 1
        ? suffix
        : undefined;
    const body = position === "request body" || position === "response body";
    for (const [type, value] of media) {
      const mediaSegments = [...segments, "content", type];
      add([...mediaSegments, "schema"], value.schema, position, operationId, named);
      add([...mediaSegments, "itemSchema"], value.itemSchema, position, operationId, named);
      if (body && MULTIPART_RE.test(type)) {
        for (const part of multipartParts(value, mediaSegments)) {
          headerSchemas(part.encoding.headers, part.segments, operationId);
        }
      }
    }
  }
  function parameterSchemas(
    resolved: Located,
    operationId: string | undefined,
    header?: string,
  ): void {
    if (!isRecord(resolved.value)) {
      return;
    }
    const position =
      header !== undefined || resolved.value.in === "header" ? "header" : "parameter";
    const name =
      header ?? (typeof resolved.value.name === "string" ? resolved.value.name : undefined);
    const suffix = name === undefined ? undefined : pascalCase(name);
    add([...resolved.segments, "schema"], resolved.value.schema, position, operationId, suffix);
    content(resolved.value, resolved.segments, position, operationId, suffix);
  }
  function headerSchemas(
    headers: unknown,
    segments: Segments,
    operationId: string | undefined,
  ): void {
    if (!isRecord(headers)) {
      return;
    }
    for (const [header, value] of Object.entries(headers)) {
      // OpenAPI ignores a Content-Type entry in a response's or a part's headers.
      if (header.toLowerCase() === "content-type") {
        continue;
      }
      const resolved = deref(root, value, [...segments, "headers", header]);
      if (resolved) {
        parameterSchemas(resolved, operationId, header);
      }
    }
  }
  const parameters = (holder: unknown, segments: Segments): Located[] =>
    isRecord(holder) && Array.isArray(holder.parameters)
      ? holder.parameters.flatMap((parameter, index) => {
          const resolved = deref(root, parameter, [...segments, "parameters", String(index)]);
          return resolved && isRecord(resolved.value) ? [resolved] : [];
        })
      : [];

  for (const { item, segments, operation, operationId } of operations) {
    // An operation parameter replaces the path parameter with the same name and location.
    const own = parameters(operation, segments);
    const replaced = new Set(own.map(parameterKey));
    const inherited = parameters(item.value, item.segments).filter(
      (parameter) => !replaced.has(parameterKey(parameter)),
    );
    for (const parameter of [...inherited, ...own]) {
      parameterSchemas(parameter, operationId);
    }
    const body = deref(root, operation.requestBody, [...segments, "requestBody"]);
    if (body) {
      content(body.value, body.segments, "request body", operationId, "Request");
    }
    const responses = Object.entries(isRecord(operation.responses) ? operation.responses : {}).map(
      ([status, value]) => ({
        status,
        response: deref(root, value, [...segments, "responses", status]),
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
      headerSchemas(response.value.headers, response.segments, operationId);
    }
  }
  return [...roots.values()];
}

/** The component schema a location belongs to, if any. */
const namespaceOf = (segments: Segments): string =>
  segments[0] === "components" && segments[1] === "schemas" ? (segments[2] ?? "") : "";

/** Every ADS-0015 finding in `root`, for the operations `ignoreMatcher` leaves in. */
export function findNamingProblems(
  root: UnknownRecord,
  ignoreMatcher: RuleIgnoreMatcher,
): Finding[] {
  const schemas =
    isRecord(root.components) && isRecord(root.components.schemas) ? root.components.schemas : {};
  const roots = operationRoots(root, checkedOperations(root, ignoreMatcher));
  const reached = new Set<string>();
  const pointers = new Map<string, Segments>();
  const queue: Segments[] = [];
  const findings: Finding[] = [];
  const reported = new Set<string>();
  // The first finding at a location wins: a root's or a component's name beats a referenced subschema's.
  const report = (finding: Finding): void => {
    const key = `${finding.rule} ${pointerOf(finding.segments)}`;
    if (!reported.has(key)) {
      reported.add(key);
      findings.push(finding);
    }
  };
  const visitor: ReferenceVisitor = {
    schemaNames: Object.keys(schemas),
    component(name) {
      if (!reached.has(name)) {
        reached.add(name);
        queue.push(["components", "schemas", name]);
      }
    },
    pointer(segments) {
      const key = pointerOf(segments);
      if (!pointers.has(key)) {
        pointers.set(key, segments);
        queue.push(segments);
      }
    },
    fallbackProblem(segments, message) {
      report({ rule: "unresolved", segments, message });
    },
  };
  for (const schemaRoot of roots) {
    visitReferences(schemaRoot.schema, schemaRoot.segments, "", visitor);
  }
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    visitReferences(valueAt(root, next), next, namespaceOf(next), visitor);
  }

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
  // A $ref to a location inside a schema makes the schema there a type of its own.
  for (const segments of pointers.values()) {
    checkSchema(
      valueAt(root, segments),
      segments,
      { named: false, where: "referenced subschema", name: undefined },
      report,
    );
  }
  return findings;
}

/**
 * A rule that reports one kind of finding. Operation ignores leave operations
 * out by the path or webhook name that declares each one, even where its
 * schemas sit under another path; a `schema` ignore suppresses the findings
 * inside that component schema.
 */
function createNamingRule(rule: FindingRule): RedoclyOas3Rule {
  return createRootRule(
    ({ root, ctx, ignoreMatcher, reportOnce }) => {
      for (const finding of findNamingProblems(root, ignoreMatcher)) {
        const location = ctx.location.child([...finding.segments]);
        const { schema } = extractPointerContext(location.pointer);
        if (
          finding.rule === rule &&
          !(schema !== undefined && ignoreMatcher.isIgnored({ schema }))
        ) {
          reportOnce(rule, finding.onKey ? location.key() : location, finding.message);
        }
      }
    },
    { requirePaths: false },
  );
}

export const ads0015Rules: Record<string, RedoclyOas3Rule> = {
  "ads-0015-no-unnamed-schemas": createNamingRule("unnamed"),
  "ads-0015-component-name": createNamingRule("name"),
  "ads-0015-no-unresolved-references": createNamingRule("unresolved"),
};
