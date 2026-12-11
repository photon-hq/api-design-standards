import { extractPointerContext, isPointerContextIgnored } from "../../src/ignore.js";
import { createRootRule } from "../../src/openapi-utils.js";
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
  folder: "0015-message-operations",
  rules: [
    errorRule(
      "ads-0015-message-operation-value",
      "`x-photon-message-operation` must be one of the values ADS-0015 defines, on a content schema whose `type` property has a string `const`; `from_parts` needs an array property `parts`.",
    ),
    errorRule(
      "ads-0015-message-operation-complete",
      "When one member of a `oneOf` or `anyOf` schema declares `x-photon-message-operation`, every member must declare it.",
    ),
  ],
};

export const MESSAGE_OPERATION_EXTENSION = "x-photon-message-operation";

export const MESSAGE_OPERATIONS: readonly string[] = [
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

const MESSAGE_OPERATION_SET: ReadonlySet<string> = new Set(MESSAGE_OPERATIONS);
const UNION_KEYWORDS = ["oneOf", "anyOf"] as const;
const COMPONENT_SCHEMA_REF_PREFIX = "#/components/schemas/";

/** The problem with a schema's `x-photon-message-operation`, or `undefined` when there is none. */
export function messageOperationProblem(schema: UnknownRecord): string | undefined {
  if (!(MESSAGE_OPERATION_EXTENSION in schema)) {
    return undefined;
  }
  const value = schema[MESSAGE_OPERATION_EXTENSION];
  if (typeof value !== "string" || !MESSAGE_OPERATION_SET.has(value)) {
    return `"${MESSAGE_OPERATION_EXTENSION}" is ${JSON.stringify(value)}, which ADS-0015 does not define. Use one of ${MESSAGE_OPERATIONS.join(", ")} (ADS-0015).`;
  }
  if (UNION_KEYWORDS.some((keyword) => Array.isArray(schema[keyword]))) {
    return `"${MESSAGE_OPERATION_EXTENSION}" belongs on each content schema, not on a "oneOf" or "anyOf" schema that lists them (ADS-0015).`;
  }
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const type = properties.type;
  if (!(isRecord(type) && typeof type.const === "string")) {
    return `"${MESSAGE_OPERATION_EXTENSION}" is on a schema whose "type" property has no string "const", so it names no content type (ADS-0015).`;
  }
  const parts = properties.parts;
  if (value === "from_parts" && !(isRecord(parts) && parts.type === "array")) {
    return `"${MESSAGE_OPERATION_EXTENSION}" is "from_parts", but the schema has no array property "parts" to take the operation from (ADS-0015).`;
  }
  return undefined;
}

function componentSchemas(root: UnknownRecord): Record<string, unknown> {
  const components = root.components;
  return isRecord(components) && isRecord(components.schemas) ? components.schemas : {};
}

function componentName(member: unknown): string | undefined {
  if (!isRecord(member) || typeof member.$ref !== "string") {
    return undefined;
  }
  return member.$ref.startsWith(COMPONENT_SCHEMA_REF_PREFIX)
    ? member.$ref.slice(COMPONENT_SCHEMA_REF_PREFIX.length)
    : undefined;
}

function declaresOperation(member: unknown, schemas: Record<string, unknown>): boolean {
  const name = componentName(member);
  const schema = name === undefined ? member : schemas[name];
  return isRecord(schema) && MESSAGE_OPERATION_EXTENSION in schema;
}

function memberLabel(member: unknown, index: number): string {
  const name = componentName(member);
  return name === undefined ? `member ${index}` : `"${name}"`;
}

const ads0015MessageOperationValue: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    for (const [name, schema] of Object.entries(componentSchemas(root))) {
      if (!isRecord(schema)) {
        continue;
      }
      const message = messageOperationProblem(schema);
      if (message === undefined) {
        continue;
      }
      const location: RedoclyLocation = ctx.location.child([
        "components",
        "schemas",
        name,
        MESSAGE_OPERATION_EXTENSION,
      ]);
      if (!isPointerContextIgnored(ignoreMatcher, extractPointerContext(location.pointer))) {
        reportOnce("value", location, message);
      }
    }
  },
  { requirePaths: false },
);

const ads0015MessageOperationComplete: RedoclyOas3Rule = createRootRule(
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
        if (!declared.includes(true)) {
          continue;
        }
        const missing = members.filter((_, index) => !declared[index]);
        if (missing.length === 0) {
          continue;
        }
        const location = ctx.location.child(["components", "schemas", name, keyword]);
        if (isPointerContextIgnored(ignoreMatcher, extractPointerContext(location.pointer))) {
          continue;
        }
        const labels = members
          .map((member, index) => (declared[index] ? undefined : memberLabel(member, index)))
          .filter((label) => label !== undefined);
        reportOnce(
          `complete:${keyword}`,
          location,
          `"${name}" lists content schemas in "${keyword}", but ${labels.join(", ")} declare${missing.length === 1 ? "s" : ""} no "${MESSAGE_OPERATION_EXTENSION}". Every content type a client can send needs one, so readers never meet content they cannot name (ADS-0015).`,
        );
      }
    }
  },
  { requirePaths: false },
);

export const ads0015Rules: Record<string, RedoclyOas3Rule> = {
  "ads-0015-message-operation-value": ads0015MessageOperationValue,
  "ads-0015-message-operation-complete": ads0015MessageOperationComplete,
};
