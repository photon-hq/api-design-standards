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

export const ADS_0016_METADATA: AdsStandardMetadata = {
  ads: "0016",
  slug: "ads-0016",
  folder: "0016-messaging-operations",
  rules: [
    errorRule(
      "ads-0016-messaging-operation-value",
      "`x-photon-messaging-operation` must be one of the values ADS-0016 defines, at the top of a component content schema that uses no `$ref`, `allOf`, `oneOf` or `anyOf` there and whose own `type` property has a string `const`; `from_parts` needs its own `parts` property of type `array`.",
    ),
    errorRule(
      "ads-0016-messaging-operation-complete",
      "When one member of a `oneOf` or `anyOf` is a `$ref` to a content schema that declares `x-photon-messaging-operation`, or a union of them, every member must be a `$ref` to such a content schema.",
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

/** JSON Schema keywords that hold one subschema, a list of them, or a map of them. */
const SUBSCHEMA_KEYWORDS: ReadonlySet<string> = new Set([
  "items",
  "additionalProperties",
  "unevaluatedItems",
  "unevaluatedProperties",
  "not",
  "if",
  "then",
  "else",
  "contains",
  "propertyNames",
  "contentSchema",
]);
const SUBSCHEMA_LIST_KEYWORDS: ReadonlySet<string> = new Set([
  "allOf",
  "anyOf",
  "oneOf",
  "prefixItems",
]);
const SUBSCHEMA_MAP_KEYWORDS: ReadonlySet<string> = new Set([
  "properties",
  "patternProperties",
  "dependentSchemas",
  "$defs",
]);

type ComponentSchemas = Readonly<Record<string, unknown>>;
type SchemaPath = readonly (string | number)[];

function componentName(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.$ref !== "string") {
    return undefined;
  }
  return value.$ref.startsWith(COMPONENT_SCHEMA_REF_PREFIX)
    ? value.$ref.slice(COMPONENT_SCHEMA_REF_PREFIX.length)
    : undefined;
}

/**
 * Whether a union member declares the extension where readers look for it: the
 * member is a `$ref` to a component schema that has the extension at its top.
 * Readers follow that one reference and no further (rule 1).
 */
function declaresOperation(member: unknown, schemas: ComponentSchemas): boolean {
  const name = componentName(member);
  const schema = name === undefined ? undefined : schemas[name];
  return isRecord(schema) && MESSAGING_OPERATION_EXTENSION in schema;
}

/**
 * Whether a union member is itself a union that lists content schemas. Readers
 * follow one `$ref` from each member to a content schema and do not open a
 * second union, so such a member hides its content from them.
 */
function isContentUnion(member: unknown, schemas: ComponentSchemas): boolean {
  const name = componentName(member);
  const schema = name === undefined ? member : schemas[name];
  return (
    isRecord(schema) &&
    UNION_KEYWORDS.some((keyword) => {
      const members = schema[keyword];
      return Array.isArray(members) && members.some((inner) => declaresOperation(inner, schemas));
    })
  );
}

/** The union that a member names: the member itself, or the component its one `$ref` names. */
function unionAt(value: unknown, schemas: ComponentSchemas): UnknownRecord | undefined {
  const name = componentName(value);
  const schema = name === undefined ? value : schemas[name];
  return isRecord(schema) ? schema : undefined;
}

function unionMembers(schema: UnknownRecord): unknown[] {
  return UNION_KEYWORDS.flatMap((keyword) => {
    const members = schema[keyword];
    return Array.isArray(members) ? members : [];
  });
}

const COMPOSITION_KEYWORDS = ["$ref", "allOf", "oneOf", "anyOf"] as const;

/**
 * The problem with `x-photon-messaging-operation` at the top of a component
 * schema, or `undefined` when there is none. Readers read the content type and
 * `parts` from the schema's own `properties`, so neither is looked up elsewhere.
 */
export function messagingOperationProblem(
  schema: UnknownRecord,
  schemas: ComponentSchemas = {},
): string | undefined {
  if (!(MESSAGING_OPERATION_EXTENSION in schema)) {
    return undefined;
  }
  const value = schema[MESSAGING_OPERATION_EXTENSION];
  if (typeof value !== "string" || !MESSAGING_OPERATION_SET.has(value)) {
    return `"${MESSAGING_OPERATION_EXTENSION}" is ${JSON.stringify(value)}, which ADS-0016 does not define. Use one of ${MESSAGING_OPERATIONS.join(", ")} (ADS-0016).`;
  }
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const type = properties.type;
  const hasContentType = isRecord(type) && typeof type.const === "string";
  const composition = COMPOSITION_KEYWORDS.find((keyword) => keyword in schema);
  if (composition !== undefined) {
    return !hasContentType && UNION_KEYWORDS.some((keyword) => Array.isArray(schema[keyword]))
      ? `"${MESSAGING_OPERATION_EXTENSION}" belongs on each content schema, not on a "oneOf" or "anyOf" schema that lists them (ADS-0016).`
      : `"${MESSAGING_OPERATION_EXTENSION}" is on a schema that uses "${composition}" at its top. A content schema writes what readers read in itself, so it composes no other schema (ADS-0016).`;
  }
  if (!hasContentType) {
    return `"${MESSAGING_OPERATION_EXTENSION}" is on a schema whose own "type" property has no string "const". Readers read the content type from "properties.type.const" in this schema, not through "$ref" or "allOf" (ADS-0016).`;
  }
  if (value !== "from_parts") {
    return undefined;
  }
  const parts = properties.parts;
  if (!(isRecord(parts) && parts.type === "array")) {
    return `"${MESSAGING_OPERATION_EXTENSION}" is "from_parts", but the schema has no "parts" property of type "array" in its own "properties" to take the operation from (ADS-0016).`;
  }
  if (!isContentUnion(parts.items, schemas)) {
    return `"${MESSAGING_OPERATION_EXTENSION}" is "from_parts", but the "items" of "parts" is not a content union or one "$ref" to it, so readers find no parts to take the operation from (ADS-0016).`;
  }
  const union = unionAt(parts.items, schemas) ?? {};
  const grouped = unionMembers(union).find((member) => {
    const name = componentName(member);
    const part = name === undefined ? undefined : schemas[name];
    return isRecord(part) && part[MESSAGING_OPERATION_EXTENSION] === "from_parts";
  });
  if (grouped !== undefined) {
    return `"${MESSAGING_OPERATION_EXTENSION}" is "from_parts", and its part ${memberLabel(grouped, 0)} declares "from_parts" too. A part does what its own content does, so it never takes the operation from parts (ADS-0016).`;
  }
  return undefined;
}

/**
 * For each component content schema with a valid value: the name of another
 * one that declares a different value for the same content type, if any.
 */
function conflictingDeclarations(schemas: ComponentSchemas): Map<string, string> {
  const byType = new Map<string, { name: string; value: string }[]>();
  for (const [name, schema] of Object.entries(schemas)) {
    if (!isRecord(schema) || messagingOperationProblem(schema, schemas) !== undefined) {
      continue;
    }
    const value = schema[MESSAGING_OPERATION_EXTENSION];
    const type =
      isRecord(schema.properties) && isRecord(schema.properties.type)
        ? schema.properties.type.const
        : undefined;
    if (typeof value === "string" && typeof type === "string") {
      byType.set(type, [...(byType.get(type) ?? []), { name, value }]);
    }
  }
  const conflicts = new Map<string, string>();
  for (const declarations of byType.values()) {
    for (const declaration of declarations) {
      const other = declarations.find((entry) => entry.value !== declaration.value);
      if (other !== undefined) {
        conflicts.set(declaration.name, other.name);
      }
    }
  }
  return conflicts;
}

/** OpenAPI 3.0 has no `const`, so ADS-0016 applies to OpenAPI 3.1 and later contracts only. */
function isOpenApi31(root: UnknownRecord): boolean {
  return typeof root.openapi === "string" && !root.openapi.startsWith("3.0");
}

function componentSchemas(root: UnknownRecord): ComponentSchemas {
  const components = root.components;
  return isRecord(components) && isRecord(components.schemas) ? components.schemas : {};
}

function memberLabel(member: unknown, index: number): string {
  const name = componentName(member);
  return name === undefined ? `member ${index}` : `"${name}"`;
}

/** `"Name"` for a component schema, `"Name" at anyOf/0` for a schema inside it. */
function schemaLabel(path: SchemaPath): string {
  const nested = path.slice(3);
  return `"${path[2]}"${nested.length === 0 ? "" : ` at ${nested.join("/")}`}`;
}

/** A schema and every subschema in it, reached through JSON Schema keywords only, with pointer paths. */
function* withSubschemas(
  schema: unknown,
  path: SchemaPath,
): Generator<readonly [UnknownRecord, SchemaPath]> {
  if (!isRecord(schema)) {
    return;
  }
  yield [schema, path];
  for (const [keyword, value] of Object.entries(schema)) {
    if (SUBSCHEMA_KEYWORDS.has(keyword)) {
      yield* withSubschemas(value, [...path, keyword]);
    } else if (SUBSCHEMA_LIST_KEYWORDS.has(keyword) && Array.isArray(value)) {
      for (const [index, member] of value.entries()) {
        yield* withSubschemas(member, [...path, keyword, index]);
      }
    } else if (SUBSCHEMA_MAP_KEYWORDS.has(keyword) && isRecord(value)) {
      for (const [name, member] of Object.entries(value)) {
        yield* withSubschemas(member, [...path, keyword, name]);
      }
    }
  }
}

/** Each component schema and every subschema in it, with its pointer path. */
function* schemasToCheck(
  schemas: ComponentSchemas,
): Generator<readonly [UnknownRecord, SchemaPath]> {
  for (const [name, schema] of Object.entries(schemas)) {
    yield* withSubschemas(schema, ["components", "schemas", name]);
  }
}

/** The problem with the extension on a schema at `path`, at the top of a component or inside one. */
function placementProblem(
  schema: UnknownRecord,
  path: SchemaPath,
  schemas: ComponentSchemas,
): string | undefined {
  if (!(MESSAGING_OPERATION_EXTENSION in schema)) {
    return undefined;
  }
  if (path.length > 3) {
    return `"${MESSAGING_OPERATION_EXTENSION}" is written inside ${schemaLabel(path)}, where readers do not look. Declare it at the top of the component content schema that the union references (ADS-0016).`;
  }
  return messagingOperationProblem(schema, schemas);
}

const ads0016MessagingOperationValue: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    if (!isOpenApi31(root)) {
      return;
    }
    const schemas = componentSchemas(root);
    const conflicts = conflictingDeclarations(schemas);
    for (const [schema, path] of schemasToCheck(schemas)) {
      const other = path.length === 3 ? conflicts.get(String(path[2])) : undefined;
      const otherSchema = other === undefined ? undefined : schemas[other];
      const message =
        placementProblem(schema, path, schemas) ??
        (isRecord(otherSchema)
          ? `${schemaLabel(path)} declares ${JSON.stringify(schema[MESSAGING_OPERATION_EXTENSION])} for its content type, but "${other}" declares ${JSON.stringify(otherSchema[MESSAGING_OPERATION_EXTENSION])} for the same type. A content type has one operation, so readers can keep one table by type (ADS-0016).`
          : undefined);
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

const ads0016MessagingOperationComplete: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    if (!isOpenApi31(root)) {
      return;
    }
    const schemas = componentSchemas(root);
    for (const [schema, path] of schemasToCheck(schemas)) {
      const listsContentIn = (keyword: (typeof UNION_KEYWORDS)[number]): boolean => {
        const members = schema[keyword];
        return (
          Array.isArray(members) &&
          members.some(
            (member) => declaresOperation(member, schemas) || isContentUnion(member, schemas),
          )
        );
      };
      if (
        Array.isArray(schema.oneOf) &&
        Array.isArray(schema.anyOf) &&
        (listsContentIn("oneOf") || listsContentIn("anyOf"))
      ) {
        const location = ctx.location.child([...path]);
        if (!isPointerContextIgnored(ignoreMatcher, extractPointerContext(location.pointer))) {
          reportOnce(
            "complete:both",
            location,
            `${schemaLabel(path)} lists content schemas under both "oneOf" and "anyOf". A content union uses one of them, and a reader reads only one (ADS-0016).`,
          );
        }
      }
      for (const keyword of UNION_KEYWORDS) {
        const members = schema[keyword];
        if (!Array.isArray(members)) {
          continue;
        }
        const declared = members.map((member) => declaresOperation(member, schemas));
        if (!listsContentIn(keyword) || declared.every((value) => value)) {
          continue;
        }
        const location = ctx.location.child([...path, keyword]);
        if (isPointerContextIgnored(ignoreMatcher, extractPointerContext(location.pointer))) {
          continue;
        }
        const labels = members.flatMap((member, index) =>
          declared[index] ? [] : [memberLabel(member, index)],
        );
        reportOnce(
          `complete:${keyword}`,
          location,
          `${schemaLabel(path)} lists content schemas in "${keyword}", but ${labels.join(", ")} ${labels.length === 1 ? "is" : "are"} not a "$ref" to a content schema that declares "${MESSAGING_OPERATION_EXTENSION}". Readers follow each member's "$ref" once and read the extension there, so every member needs one, and a nested union's content schemas are listed directly (ADS-0016).`,
        );
      }
    }
  },
  { requirePaths: false },
);

export const ads0016Rules: Record<string, RedoclyOas3Rule> = {
  "ads-0016-messaging-operation-value": ads0016MessagingOperationValue,
  "ads-0016-messaging-operation-complete": ads0016MessagingOperationComplete,
};
