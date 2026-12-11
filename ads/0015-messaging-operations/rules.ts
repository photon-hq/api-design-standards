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
      "When one member of a `oneOf` or `anyOf` schema declares `x-photon-messaging-operation`, every member must declare it.",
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

/** Follows `$ref`s to component schemas; returns the value itself when it is not one. */
function resolveSchema(value: unknown, schemas: ComponentSchemas): unknown {
  let current = value;
  for (let hop = 0; hop < MAX_REF_HOPS; hop += 1) {
    const name = componentName(current);
    if (name === undefined) {
      return current;
    }
    current = schemas[name];
  }
  return undefined;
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
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const type = resolveSchema(properties.type, schemas);
  if (!(isRecord(type) && typeof type.const === "string")) {
    return `"${MESSAGING_OPERATION_EXTENSION}" is on a schema whose "type" property has no string "const", so it names no content type (ADS-0015).`;
  }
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

function declaresOperation(member: unknown, schemas: ComponentSchemas): boolean {
  const schema = resolveSchema(member, schemas);
  return isRecord(schema) && MESSAGING_OPERATION_EXTENSION in schema;
}

function memberLabel(member: unknown, index: number): string {
  const name = componentName(member);
  return name === undefined ? `member ${index}` : `"${name}"`;
}

/** Each component schema, and each inline member of its `oneOf` or `anyOf`, with its pointer path. */
function* schemasToCheck(
  schemas: ComponentSchemas,
): Generator<readonly [UnknownRecord, readonly (string | number)[]]> {
  for (const [name, schema] of Object.entries(schemas)) {
    if (!isRecord(schema)) {
      continue;
    }
    const path = ["components", "schemas", name] as const;
    yield [schema, path];
    for (const keyword of UNION_KEYWORDS) {
      const members = schema[keyword];
      if (!Array.isArray(members)) {
        continue;
      }
      for (const [index, member] of members.entries()) {
        if (isRecord(member) && componentName(member) === undefined) {
          yield [member, [...path, keyword, index]];
        }
      }
    }
  }
}

const ads0015MessagingOperationValue: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    const schemas = componentSchemas(root);
    for (const [schema, path] of schemasToCheck(schemas)) {
      const message = messagingOperationProblem(schema, schemas);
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
    for (const [name, schema] of Object.entries(schemas)) {
      if (!isRecord(schema)) {
        continue;
      }
      for (const keyword of UNION_KEYWORDS) {
        const members = schema[keyword];
        if (!Array.isArray(members)) {
          continue;
        }
        const declared = members.map((member) => declaresOperation(member, schemas));
        if (!declared.includes(true) || !declared.includes(false)) {
          continue;
        }
        const location = ctx.location.child(["components", "schemas", name, keyword]);
        if (isPointerContextIgnored(ignoreMatcher, extractPointerContext(location.pointer))) {
          continue;
        }
        const labels = members.flatMap((member, index) =>
          declared[index] ? [] : [memberLabel(member, index)],
        );
        reportOnce(
          `complete:${keyword}`,
          location,
          `"${name}" lists content schemas in "${keyword}", but ${labels.join(", ")} declare${labels.length === 1 ? "s" : ""} no "${MESSAGING_OPERATION_EXTENSION}". Every content type a client can send needs one, so readers never meet content they cannot name (ADS-0015).`,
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
