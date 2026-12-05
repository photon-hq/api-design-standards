import { extractPointerContext, HTTP_METHODS } from "../../src/ignore.js";
import {
  createRootRule,
  extractRequestBodyMediaSchemas,
  iterateRootPathItems,
  type ResolvedOperationParameter,
  resolveOperationParameters,
} from "../../src/openapi-utils.js";
import {
  formatAllowedTypes,
  getRefIntermediateHops,
  isRecord,
  isTrackedPropertyReadOnly,
  locationKey,
  MAX_OBJECT_VARIANTS,
  type ResolverFn,
  safeResolveRecord,
  someSchemaBranch,
  type TrackedProperty,
  type UnknownRecord,
} from "../../src/schema-utils.js";
import {
  collectFlattenedObjectVariants,
  type FlattenedObjectVariant,
  schemaNodeIdentity,
} from "../../src/schema-variants.js";
import type { AdsStandardMetadata, RedoclyLocation, RedoclyOas3Rule } from "../../src/types.js";
import { PLUGIN_ID } from "../0001-resource-identifiers/rules.js";

export const ADS_0008_METADATA: AdsStandardMetadata = {
  ads: "0008",
  slug: "ads-0008",
  folder: "0008-field-descriptions",
  rules: [
    {
      name: "ads-0008-parameter-description",
      id: `${PLUGIN_ID}/ads-0008-parameter-description`,
      severity: "error",
      summary:
        "Every path, query, header, and cookie parameter must have a non-empty `description` on the Parameter Object or next to its `$ref`.",
    },
    {
      name: "ads-0008-request-body-property-description",
      id: `${PLUGIN_ID}/ads-0008-request-body-property-description`,
      severity: "error",
      summary:
        "Every top-level request body property that is not `readOnly` must have a non-empty `description` on the property, next to its `$ref`, or on the schema it references.",
    },
  ],
};

export function hasText(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export function refSiblingsApply(root: UnknownRecord): boolean {
  return !(typeof root.openapi === "string" && root.openapi.startsWith("3.0"));
}

const REF_SIBLINGS_IGNORED = 'OpenAPI 3.0 ignores a "description" next to a "$ref"';

export type ParameterDescriptionState = "described" | "missing" | "blank-override";

interface ParameterDescriptionResult {
  readonly state: ParameterDescriptionState;
  readonly blankHop?: { readonly location?: RedoclyLocation };
}

function inspectParameterDescription(
  rawParam: unknown,
  resolve: ResolverFn,
  from: string | undefined,
  refSiblings: boolean,
): ParameterDescriptionResult {
  if (!isRecord(rawParam)) {
    return { state: "missing" };
  }
  const isRef = typeof rawParam.$ref === "string";
  const own = isRef && !refSiblings ? undefined : rawParam.description;
  if (hasText(own)) {
    return { state: "described" };
  }
  if (typeof own === "string" && !isRef) {
    return { state: "missing" };
  }
  const resolved = safeResolveRecord(resolve, rawParam, from);
  if (!resolved?.node) {
    return { state: "missing" };
  }
  const hops = refSiblings ? getRefIntermediateHops(rawParam, resolved, { reverse: false }) : [];
  const nearest = hops.find((hop) => typeof hop.node.description === "string");
  if (hasText(nearest ? nearest.node.description : resolved.node.description)) {
    return { state: typeof own === "string" ? "blank-override" : "described" };
  }
  const describedBelow =
    hops.some((hop) => hasText(hop.node.description)) || hasText(resolved.node.description);
  if (!describedBelow) {
    return { state: "missing" };
  }
  if (typeof own === "string") {
    return { state: "blank-override" };
  }
  return nearest ? { state: "blank-override", blankHop: nearest } : { state: "missing" };
}

export function parameterDescriptionState(
  rawParam: unknown,
  resolve: ResolverFn,
  from?: string,
  refSiblings = true,
): ParameterDescriptionState {
  return inspectParameterDescription(rawParam, resolve, from, refSiblings).state;
}

export function hasParameterDescription(
  rawParam: unknown,
  resolve: ResolverFn,
  from?: string,
  refSiblings = true,
): boolean {
  return parameterDescriptionState(rawParam, resolve, from, refSiblings) === "described";
}

type RefHop = ReturnType<typeof getRefIntermediateHops>[number];

function hopHasDescription(hop: RefHop, resolve: ResolverFn, seen: Set<UnknownRecord>): boolean {
  if (hasText(hop.node.description)) {
    return true;
  }
  if (!Array.isArray(hop.node.allOf) || seen.has(hop.node)) {
    return false;
  }
  seen.add(hop.node);
  const from = hop.location?.source?.absoluteRef;
  return hop.node.allOf.some((branch) => hasSchemaDescription(branch, resolve, from, true, seen));
}

export function hasSchemaDescription(
  schema: unknown,
  resolve: ResolverFn,
  from?: string,
  refSiblings = true,
  seen: Set<UnknownRecord> = new Set(),
): boolean {
  return someSchemaBranch(
    schema,
    resolve,
    from,
    (node, resolved) => {
      if (!refSiblings && typeof node.$ref === "string") {
        return false;
      }
      return (
        hasText(node.description) ||
        (resolved !== null &&
          getRefIntermediateHops(node, resolved).some((hop) =>
            hopHasDescription(hop, resolve, seen),
          ))
      );
    },
    { combinators: ["allOf"], refSiblings },
  );
}

function describeBlankOverride(
  param: ResolvedOperationParameter,
  pathTemplate: string,
  method: string,
): string {
  const where =
    param.source === "path"
      ? `Path-level ${param.in} parameter "${param.name}" on "${pathTemplate}"`
      : `${method.toUpperCase()} "${pathTemplate}" ${param.in} parameter "${param.name}"`;
  return `${where} sets an empty "description" next to its "$ref", which overrides the referenced description. Remove the empty "description" or give it text (ADS-0008).`;
}

function describeParameter(
  param: ResolvedOperationParameter,
  pathTemplate: string,
  method: string,
  refSiblings: boolean,
): string {
  const subject = `${param.in} parameter "${param.name}"`;
  const fix =
    'Add a non-empty "description" that says what the value means to the caller (ADS-0008).';
  if (param.resolvedFromRef) {
    return refSiblings
      ? `Referenced ${subject} has no description. Add a non-empty "description" to the Parameter Object, or next to each "$ref" that uses it (ADS-0008).`
      : `Referenced ${subject} has no description. Add a non-empty "description" to the Parameter Object; ${REF_SIBLINGS_IGNORED} (ADS-0008).`;
  }
  if (param.source === "path") {
    return `Path-level ${subject} on "${pathTemplate}" has no description. ${fix}`;
  }
  return `${method.toUpperCase()} "${pathTemplate}" ${subject} has no description. ${fix}`;
}

const parameterDescriptionRule: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    const refSiblings = refSiblingsApply(root);
    for (const entry of iterateRootPathItems(root, ctx)) {
      for (const method of HTTP_METHODS) {
        if (
          !isRecord(entry.pathItem?.[method]) ||
          ignoreMatcher.isIgnored({ path: entry.pathTemplate, method })
        ) {
          continue;
        }
        for (const param of resolveOperationParameters(entry, method, ctx.resolve)) {
          const { state, blankHop } = inspectParameterDescription(
            param.rawNode,
            ctx.resolve,
            param.usageLocation.source?.absoluteRef,
            refSiblings,
          );
          if (state === "described") {
            continue;
          }
          if (blankHop) {
            const location = blankHop.location ?? param.usageLocation;
            reportOnce(
              `${param.in}:${param.name}:blank-override:${locationKey(location)}`,
              location,
              `Referenced ${param.in} parameter "${param.name}" sets an empty "description" next to its "$ref", which overrides the referenced description. Remove the empty "description" or give it text (ADS-0008).`,
            );
            continue;
          }
          if (state === "blank-override") {
            reportOnce(
              `${param.in}:${param.name}:blank-override`,
              param.usageLocation,
              describeBlankOverride(param, entry.pathTemplate, method),
            );
            continue;
          }
          reportOnce(
            `${param.in}:${param.name}`,
            param.resolvedFromRef ? param.resolvedLocation : param.usageLocation,
            describeParameter(param, entry.pathTemplate, method, refSiblings),
          );
        }
      }
    }
  },
);

const declarationSignature = (variant: FlattenedObjectVariant): string =>
  JSON.stringify([
    formatAllowedTypes(variant.typeConstraint.allowed, ","),
    [...variant.properties.values()].map((prop) => [
      prop.name,
      prop.fragments.map((frag) =>
        frag.location ? locationKey(frag.location) : schemaNodeIdentity(frag.node),
      ),
    ]),
  ]);

function isUndescribedRequestField(
  prop: TrackedProperty,
  resolve: ResolverFn,
  refSiblings: boolean,
): boolean {
  if (prop.fragments.some((frag) => frag.node === false)) {
    return false;
  }
  if (isTrackedPropertyReadOnly(prop, resolve, { refSiblings })) {
    return false;
  }
  return !prop.fragments.some((frag) =>
    hasSchemaDescription(frag.node, resolve, frag.from, refSiblings),
  );
}

const requestBodyPropertyDescriptionRule: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    const refSiblings = refSiblingsApply(root);
    const fieldFix = refSiblings
      ? 'Add a non-empty "description" to the property, next to its "$ref", or on the schema it references (ADS-0008).'
      : `Add a non-empty "description" to the property or on the schema it references; ${REF_SIBLINGS_IGNORED} (ADS-0008).`;
    for (const entry of iterateRootPathItems(root, ctx)) {
      const { pathTemplate } = entry;
      for (const method of HTTP_METHODS) {
        const operation = entry.pathItem?.[method];
        if (!isRecord(operation) || ignoreMatcher.isIgnored({ path: pathTemplate, method })) {
          continue;
        }
        const mediaEntries = extractRequestBodyMediaSchemas(
          operation,
          entry.operationLocation(method),
          ctx.resolve,
        );
        for (const media of mediaEntries) {
          if (media.schema === undefined) {
            continue;
          }
          const { variants, truncated } = collectFlattenedObjectVariants(
            media.schema,
            ctx.resolve,
            media.schemaLocation,
            { variantSignature: declarationSignature, refSiblings },
          );
          if (truncated) {
            reportOnce(
              "variant-cap-exceeded",
              media.schemaLocation,
              `${method.toUpperCase()} "${pathTemplate}" request body (${media.mediaType}) exceeds the ${MAX_OBJECT_VARIANTS}-variant union analysis cap, so its fields could not all be checked. Simplify the schema, or review its field descriptions and record an "ignore" entry with a reason (ADS-0008).`,
            );
          }
          for (const variant of variants) {
            for (const prop of variant.properties.values()) {
              if (!isUndescribedRequestField(prop, ctx.resolve, refSiblings)) {
                continue;
              }
              const location = prop.location?.key() ?? media.schemaLocation;
              const schema = extractPointerContext(location.pointer).schema;
              if (
                schema !== undefined &&
                ignoreMatcher.isIgnored({ path: pathTemplate, method, schema })
              ) {
                continue;
              }
              const subject =
                schema === undefined
                  ? `${method.toUpperCase()} "${pathTemplate}" request body field "${prop.name}" (${media.mediaType})`
                  : `Request body field "${prop.name}" in schema "${schema}"`;
              reportOnce(
                "request-body-property",
                location,
                `${subject} has no description. ${fieldFix}`,
              );
            }
          }
        }
      }
    }
  },
);

export const ads0008Rules: Record<string, RedoclyOas3Rule> = {
  "ads-0008-parameter-description": parameterDescriptionRule,
  "ads-0008-request-body-property-description": requestBodyPropertyDescriptionRule,
};
