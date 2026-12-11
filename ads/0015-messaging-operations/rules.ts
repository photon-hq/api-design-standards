import { extractPointerContext, isPointerContextIgnored } from "../../src/ignore.js";
import { createRootRule } from "../../src/openapi-utils.js";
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
  folder: "0015-messaging-operations",
  rules: [
    errorRule(
      "ads-0015-messaging-operation-value",
      "`x-photon-messaging-operation` must be one of the values ADS-0015 defines, on a content schema whose `type` property has a string `const`; `from_parts` needs an array property `parts`.",
    ),
    errorRule(
      "ads-0015-messaging-operation-complete",
      "When one member of a `oneOf` or `anyOf` schema declares `x-photon-messaging-operation`, every member that is a content schema must declare it.",
    ),
  ],
};

export const MESSAGING_OPERATION_EXTENSION = "x-photon-messaging-operation";

export const MESSAGING_OPERATIONS: readonly string[] = [
  "send",
  "react",
  "vote",
  "mark_read",
  "delete",
  "edit",
  "typing",
  "share_profile",
  "update_background",
  "from_parts",
];

const MESSAGING_OPERATION_SET: ReadonlySet<string> = new Set(MESSAGING_OPERATIONS);
const UNION_KEYWORDS = ["oneOf", "anyOf"] as const;
const COMPONENT_SCHEMA_REF_PREFIX = "#/components/schemas/";
const MAX_REF_HOPS = 16;

type ComponentSchemas = Readonly<Record<string, unknown>>;

function componentName(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.$ref !== "string") {
    return undefined;
  }
  return value.$ref.startsWith(COMPONENT_SCHEMA_REF_PREFIX)
    ? value.$ref.slice(COMPONENT_SCHEMA_REF_PREFIX.length)
    : undefined;
}

/**
 * Follows `$ref`s to component schemas and returns the referenced schema with the
 * keywords written beside each `$ref` applied over it (OpenAPI 3.1 allows them);
 * returns the value itself when it is not a reference.
 */
function resolveSchema(value: unknown, schemas: ComponentSchemas): unknown {
  let current = value;
  const siblings: UnknownRecord[] = [];
  for (let hop = 0; hop < MAX_REF_HOPS; hop += 1) {
    const name = componentName(current);
    if (name === undefined) {
      return isRecord(current) && siblings.length > 0
        ? Object.assign({}, current, ...siblings.reverse())
        : current;
    }
    const { $ref: _ref, ...rest } = current as UnknownRecord;
    siblings.push(rest);
    current = schemas[name];
  }
  return undefined;
}

/** A content schema: an object whose `type` property has a string `const`, the content type. */
function isContentSchema(schema: UnknownRecord, schemas: ComponentSchemas): boolean {
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const type = resolveSchema(properties.type, schemas);
  return isRecord(type) && typeof type.const === "string";
}

/** The problem with a schema's `x-photon-messaging-operation`, or `undefined` when there is none. */
export function messagingOperationProblem(
  schema: UnknownRecord,
  schemas: ComponentSchemas = {},
): string | undefined {
  if (!(MESSAGING_OPERATION_EXTENSION in schema)) {
    return undefined;
  }
  const value = schema[MESSAGING_OPERATION_EXTENSION];
  if (typeof value !== "string" || !MESSAGING_OPERATION_SET.has(value)) {
    return `"${MESSAGING_OPERATION_EXTENSION}" is ${JSON.stringify(value)}, which ADS-0015 does not define. Use one of ${MESSAGING_OPERATIONS.join(", ")} (ADS-0015).`;
  }
  if (UNION_KEYWORDS.some((keyword) => Array.isArray(schema[keyword]))) {
    return `"${MESSAGING_OPERATION_EXTENSION}" belongs on each content schema, not on a "oneOf" or "anyOf" schema that lists them (ADS-0015).`;
  }
  if (!isContentSchema(schema, schemas)) {
    return `"${MESSAGING_OPERATION_EXTENSION}" is on a schema whose "type" property has no string "const", so it names no content type (ADS-0015).`;
  }
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const parts = resolveSchema(properties.parts, schemas);
  if (value === "from_parts" && !(isRecord(parts) && parts.type === "array")) {
    return `"${MESSAGING_OPERATION_EXTENSION}" is "from_parts", but the schema has no array property "parts" to take the operation from (ADS-0015).`;
  }
  return undefined;
}

function componentSchemas(root: UnknownRecord): ComponentSchemas {
  const components = root.components;
  return isRecord(components) && isRecord(components.schemas) ? components.schemas : {};
}

/**
 * Whether a union member declares the extension. Only content schemas must
 * (rule 1); any other member, such as `{ type: "null" }` or a nested union whose
 * own members are checked where it is listed, is skipped.
 */
function declaresOperation(member: unknown, schemas: ComponentSchemas): boolean | undefined {
  const schema = resolveSchema(member, schemas);
  if (!isRecord(schema)) {
    return undefined;
  }
  if (MESSAGING_OPERATION_EXTENSION in schema) {
    return true;
  }
  if (UNION_KEYWORDS.some((keyword) => Array.isArray(schema[keyword]))) {
    return undefined;
  }
  return isContentSchema(schema, schemas) ? false : undefined;
}

function memberLabel(member: unknown, index: number): string {
  const name = componentName(member);
  return name === undefined ? `member ${index}` : `"${name}"`;
}

type SchemaPath = readonly (string | number)[];

/** `"Name"` for a component schema, `"Name" at anyOf/0` for a union member written in place. */
function schemaLabel(path: SchemaPath): string {
  const nested = path.slice(3);
  return `"${path[2]}"${nested.length === 0 ? "" : ` at ${nested.join("/")}`}`;
}

/** A union member written in place: anything but a bare `$ref` to a component schema. */
function isInlineMember(member: unknown): member is UnknownRecord {
  return (
    isRecord(member) && (componentName(member) === undefined || Object.keys(member).length > 1)
  );
}

function* withInlineMembers(
  schema: UnknownRecord,
  path: SchemaPath,
): Generator<readonly [UnknownRecord, SchemaPath]> {
  yield [schema, path];
  for (const keyword of UNION_KEYWORDS) {
    const members = schema[keyword];
    if (!Array.isArray(members)) {
      continue;
    }
    for (const [index, member] of members.entries()) {
      if (isInlineMember(member)) {
        yield* withInlineMembers(member, [...path, keyword, index]);
      }
    }
  }
}

/** Each component schema, and each union member written in place at any depth, with its pointer path. */
function* schemasToCheck(
  schemas: ComponentSchemas,
): Generator<readonly [UnknownRecord, SchemaPath]> {
  for (const [name, schema] of Object.entries(schemas)) {
    if (isRecord(schema)) {
      yield* withInlineMembers(schema, ["components", "schemas", name]);
    }
  }
}

const ads0015MessagingOperationValue: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    const schemas = componentSchemas(root);
    for (const [schema, path] of schemasToCheck(schemas)) {
      if (!(MESSAGING_OPERATION_EXTENSION in schema)) {
        continue;
      }
      const resolved = resolveSchema(schema, schemas);
      const message = messagingOperationProblem(isRecord(resolved) ? resolved : schema, schemas);
      if (message === undefined) {
        continue;
      }
      const location = ctx.location.child([...path, MESSAGING_OPERATION_EXTENSION]);
      if (!isPointerContextIgnored(ignoreMatcher, extractPointerContext(location.pointer))) {
        reportOnce("value", location, message);
      }
    }
  },
  { requirePaths: false },
);

const ads0015MessagingOperationComplete: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    const schemas = componentSchemas(root);
    for (const [schema, path] of schemasToCheck(schemas)) {
      for (const keyword of UNION_KEYWORDS) {
        const members = schema[keyword];
        if (!Array.isArray(members)) {
          continue;
        }
        const declared = members.map((member) => declaresOperation(member, schemas));
        if (!declared.includes(true) || !declared.includes(false)) {
          continue;
        }
        const location = ctx.location.child([...path, keyword]);
        if (isPointerContextIgnored(ignoreMatcher, extractPointerContext(location.pointer))) {
          continue;
        }
        const labels = members.flatMap((member, index) =>
          declared[index] === false ? [memberLabel(member, index)] : [],
        );
        reportOnce(
          `complete:${keyword}`,
          location,
          `${schemaLabel(path)} lists content schemas in "${keyword}", but ${labels.join(", ")} declare${labels.length === 1 ? "s" : ""} no "${MESSAGING_OPERATION_EXTENSION}". Every content type a client can send needs one, so readers never meet content they cannot name (ADS-0015).`,
        );
      }
    }
  },
  { requirePaths: false },
);

export const ads0015Rules: Record<string, RedoclyOas3Rule> = {
  "ads-0015-messaging-operation-value": ads0015MessagingOperationValue,
  "ads-0015-messaging-operation-complete": ads0015MessagingOperationComplete,
};
