import { extractPointerContext, HTTP_METHODS, type RuleIgnoreMatcher } from "../../src/ignore.js";
import {
  createRootRule,
  extractResponseJsonSchemas,
  iterateRootPathItems,
} from "../../src/openapi-utils.js";
import {
  formatTypeSummary,
  isNonNullStringConstraint,
  isRecord,
  locationKey,
  MAX_OBJECT_VARIANTS,
  propertyTypeConstraint,
  type ResolverFn,
  type SchemaFragment,
  type TrackedProperty,
  type UnknownRecord,
  walkSchemaLattice,
} from "../../src/schema-utils.js";
import {
  buildFlattenedVariantSignature,
  collectFlattenedObjectVariants,
  type FlattenedObjectVariant,
  type FlattenedVariantOptions,
  schemaNodeIdentity,
} from "../../src/schema-variants.js";
import type {
  AdsRuleMetadata,
  AdsStandardMetadata,
  RedoclyLocation,
  RedoclyOas3Rule,
  RedoclyUserContext,
} from "../../src/types.js";
import { PLUGIN_ID } from "../0001-resource-identifiers/rules.js";
import { propertyStringLiterals } from "../0004-long-running-operations/rules.js";

const warnRule = (name: string, summary: string): AdsRuleMetadata => ({
  name,
  id: `${PLUGIN_ID}/${name}`,
  severity: "warn",
  summary,
});

export const ADS_0010_METADATA: AdsStandardMetadata = {
  ads: "0010",
  slug: "ads-0010",
  folder: "0010-error-reasons",
  rules: [
    warnRule(
      "ads-0010-problem-reason",
      "A problem whose `code` is listed in the rule's `codes` option must declare a top-level `reason` property and list it in `required`.",
    ),
    warnRule(
      "ads-0010-reason-shape",
      "A problem's top-level `reason` must be required and a non-nullable string, with `enum` and `const` values in lowercase `snake_case` of at most 63 characters, or `minLength: 1` when it has neither, and the problem must declare `code`.",
    ),
  ],
};

export const REASON_VALUE_RE = /^[a-z][a-z0-9_]*$/;
export const MAX_REASON_LENGTH = 63;
const ERROR_STATUS_RE = /^(?:[45](?:\d\d|XX)|default)$/i;
const JSON_OR_PROBLEM_MEDIA_TYPE_RE = /^application\/(?:[^;]+\+)?json(?:\s*;|$)/i;

const fragmentId = (fragment: SchemaFragment): string =>
  fragment.location ? locationKey(fragment.location) : schemaNodeIdentity(fragment.node);

const PROBLEM_VARIANT_OPTIONS: FlattenedVariantOptions = {
  variantSignature: (variant, resolve) =>
    JSON.stringify([
      buildFlattenedVariantSignature(variant, resolve),
      [...variant.schemaNames].sort(),
      [...variant.properties.entries()]
        .map(([name, prop]) => [name, prop.fragments.map(fragmentId).sort()] as const)
        .sort(([a], [b]) => a.localeCompare(b)),
    ]),
};

interface ProblemEntry {
  readonly label: string;
  readonly variant: FlattenedObjectVariant;
  readonly schemaLocation: RedoclyLocation;
}

interface TruncatedSchema {
  readonly label: string;
  readonly schemaLocation: RedoclyLocation;
}

interface CollectedProblems {
  readonly problems: readonly ProblemEntry[];
  readonly truncated: readonly TruncatedSchema[];
}

export function isValidReasonValue(value: string): boolean {
  return REASON_VALUE_RE.test(value) && value.length <= MAX_REASON_LENGTH;
}

export function parseReasonCodes(options: Record<string, unknown>): ReadonlySet<string> {
  if (!Array.isArray(options.codes)) {
    return new Set();
  }
  return new Set(
    options.codes
      .filter((code): code is string => typeof code === "string")
      .map((code) => code.trim())
      .filter((code) => code.length > 0),
  );
}

function isVariantIgnored(
  variant: FlattenedObjectVariant,
  path: string,
  method: string,
  ignoreMatcher: RuleIgnoreMatcher,
): boolean {
  return [...variant.schemaNames].some((schema) =>
    ignoreMatcher.isIgnored({ path, method, schema }),
  );
}

function collectProblems(
  root: UnknownRecord,
  ctx: RedoclyUserContext,
  ignoreMatcher: RuleIgnoreMatcher,
): CollectedProblems {
  const problems: ProblemEntry[] = [];
  const truncated: TruncatedSchema[] = [];
  for (const pathEntry of iterateRootPathItems(root, ctx)) {
    const { pathTemplate, pathItem } = pathEntry;
    if (!pathItem) {
      continue;
    }
    for (const method of HTTP_METHODS) {
      const operation = pathItem[method];
      if (
        !isRecord(operation) ||
        !isRecord(operation.responses) ||
        ignoreMatcher.isIgnored({ path: pathTemplate, method })
      ) {
        continue;
      }
      const operationLocation = pathEntry.operationLocation(method);
      for (const [status, rawResponse] of Object.entries(operation.responses)) {
        if (!ERROR_STATUS_RE.test(status)) {
          continue;
        }
        const entries = extractResponseJsonSchemas(
          rawResponse,
          operationLocation.child(["responses", status]),
          ctx.resolve,
          status,
          { mediaTypes: JSON_OR_PROBLEM_MEDIA_TYPE_RE },
        );
        for (const entry of entries) {
          const label = `${method.toUpperCase()} "${pathTemplate}" ${status} response`;
          const collected = collectFlattenedObjectVariants(
            entry.schema,
            ctx.resolve,
            entry.schemaLocation,
            PROBLEM_VARIANT_OPTIONS,
          );
          if (collected.truncated) {
            truncated.push({ label, schemaLocation: entry.schemaLocation });
          }
          for (const variant of collected.variants) {
            if (
              variant.typeConstraint.allowed.has("object") &&
              !isVariantIgnored(variant, pathTemplate, method, ignoreMatcher)
            ) {
              problems.push({ label, variant, schemaLocation: entry.schemaLocation });
            }
          }
        }
      }
    }
  }
  return { problems, truncated };
}

function reportTruncated(
  truncated: readonly TruncatedSchema[],
  reportOnce: (dedupeTag: string, location: RedoclyLocation, message: string) => void,
): void {
  for (const { label, schemaLocation } of truncated) {
    reportOnce(
      "variant-cap-exceeded",
      schemaLocation,
      `The ${label} schema exceeds the ${MAX_OBJECT_VARIANTS}-variant union analysis cap and could not be fully checked (ADS-0010).`,
    );
  }
}

function describeProblem(problem: ProblemEntry, location: RedoclyLocation): string {
  const schema = extractPointerContext(location.pointer).schema;
  return schema ? `Problem schema "${schema}"` : `The ${problem.label} problem`;
}

function pinnedCode(
  variant: FlattenedObjectVariant,
  resolve: ResolverFn,
): { readonly code: string; readonly location?: RedoclyLocation } | null {
  const prop = variant.properties.get("code");
  if (!prop) {
    return null;
  }
  const literals = propertyStringLiterals(prop, resolve);
  const [code] =
    literals.kind === "values" && !literals.hasNonString && literals.values.size === 1
      ? literals.values
      : [];
  if (code === undefined) {
    return null;
  }
  const pinning = prop.fragments.find(
    (fragment) =>
      propertyStringLiterals({ name: prop.name, fragments: [fragment] }, resolve).kind === "values",
  );
  const location = pinning?.location ?? prop.location;
  return location ? { code, location } : { code };
}

const problemReasonRule: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, options, ignoreMatcher, reportOnce }) => {
    const codes = parseReasonCodes(options);
    if (codes.size === 0) {
      return;
    }
    const { problems, truncated } = collectProblems(root, ctx, ignoreMatcher);
    reportTruncated(truncated, reportOnce);
    for (const problem of problems) {
      const { variant } = problem;
      const pinned = pinnedCode(variant, ctx.resolve);
      if (!(pinned && codes.has(pinned.code))) {
        continue;
      }
      const reason = variant.properties.get("reason");
      if (!reason) {
        const location = pinned.location?.key() ?? problem.schemaLocation;
        reportOnce(
          "missing-reason",
          location,
          `${describeProblem(problem, location)} has code "${pinned.code}", which the "codes" option lists as covering several fixes, but declares no top-level "reason". Add a required string "reason" that names the cause (ADS-0010).`,
        );
        continue;
      }
      if (!variant.required.has("reason")) {
        const location = reason.location?.key() ?? problem.schemaLocation;
        reportOnce(
          "optional-reason",
          location,
          `${describeProblem(problem, location)} has code "${pinned.code}", which the "codes" option lists as covering several fixes, but does not list "reason" in "required". Add "reason" to "required" (ADS-0010).`,
        );
      }
    }
  },
);

const NO_DECLARED_LITERALS: ReadonlySet<string> = new Set();

function mergeLiterals(sets: readonly ReadonlySet<string>[]): ReadonlySet<string> {
  const merged = new Set<string>();
  for (const set of sets) {
    for (const value of set) {
      merged.add(value);
    }
  }
  return merged;
}

function localDeclaredLiterals(node: UnknownRecord): ReadonlySet<string> {
  const declared = new Set<string>();
  if (typeof node.const === "string") {
    declared.add(node.const);
  }
  if (Array.isArray(node.enum)) {
    for (const value of node.enum) {
      if (typeof value === "string") {
        declared.add(value);
      }
    }
  }
  return declared;
}

function declaredReasonLiterals(prop: TrackedProperty, resolve: ResolverFn): ReadonlySet<string> {
  return mergeLiterals(
    prop.fragments.map((frag) =>
      walkSchemaLattice<ReadonlySet<string>>(frag.node, resolve, frag.from, {
        falseValue: NO_DECLARED_LITERALS,
        unknownValue: NO_DECLARED_LITERALS,
        local: localDeclaredLiterals,
        combineAllOf: (a, b) => mergeLiterals([a, b]),
        combineUnion: (values) => mergeLiterals(values),
      }),
    ),
  );
}

function localAllowsEmptyString(node: UnknownRecord): boolean {
  if (typeof node.const === "string" && node.const !== "") {
    return false;
  }
  if (Array.isArray(node.enum) && !node.enum.includes("")) {
    return false;
  }
  return !(typeof node.minLength === "number" && node.minLength >= 1);
}

function reasonAllowsEmptyString(prop: TrackedProperty, resolve: ResolverFn): boolean {
  return prop.fragments.every((frag) =>
    walkSchemaLattice<boolean>(frag.node, resolve, frag.from, {
      falseValue: false,
      unknownValue: true,
      isAbsorbing: (value) => !value,
      local: localAllowsEmptyString,
      combineAllOf: (a, b) => a && b,
      combineUnion: (values) => values.some(Boolean),
    }),
  );
}

const reasonShapeRule: RedoclyOas3Rule = createRootRule(
  ({ root, ctx, ignoreMatcher, reportOnce }) => {
    const { problems, truncated } = collectProblems(root, ctx, ignoreMatcher);
    reportTruncated(truncated, reportOnce);
    for (const problem of problems) {
      const { variant } = problem;
      const reason = variant.properties.get("reason");
      if (!reason) {
        continue;
      }
      const location = reason.location?.key() ?? problem.schemaLocation;
      const subject = `${describeProblem(problem, location)} declares "reason"`;

      if (!variant.properties.has("code")) {
        reportOnce(
          "no-code",
          location,
          `${subject} but no "code". "reason" refines "code" and never replaces it, so declare "code" (ADS-0010).`,
        );
      }
      if (!variant.required.has("reason")) {
        reportOnce(
          "optional-reason",
          location,
          `${subject} without listing it in "required". Add "reason" to "required" (ADS-0010).`,
        );
      }

      const typeConstraint = propertyTypeConstraint(reason, ctx.resolve);
      const isString = isNonNullStringConstraint(typeConstraint);
      if (!isString) {
        reportOnce(
          "reason-type",
          location,
          `${subject} as "${formatTypeSummary(typeConstraint.allowed)}". "reason" must be a non-nullable string (type: string) (ADS-0010).`,
        );
      }

      const invalid = [...declaredReasonLiterals(reason, ctx.resolve)].filter(
        (value) => !isValidReasonValue(value),
      );
      if (invalid.length > 0) {
        reportOnce(
          "reason-values",
          location,
          `${subject} with invalid values ${invalid.map((value) => `"${value}"`).join(", ")}. Each value must match ${REASON_VALUE_RE.source} and have at most ${MAX_REASON_LENGTH} characters (ADS-0010).`,
        );
      }
      if (propertyStringLiterals(reason, ctx.resolve).kind === "values") {
        continue;
      }
      if (isString && reasonAllowsEmptyString(reason, ctx.resolve)) {
        reportOnce(
          "reason-min-length",
          location,
          `${subject} as a string without an "enum" and without "minLength: 1". Set "minLength: 1" (ADS-0010).`,
        );
      }
    }
  },
);

export const ads0010Rules: Record<string, RedoclyOas3Rule> = {
  "ads-0010-problem-reason": problemReasonRule,
  "ads-0010-reason-shape": reasonShapeRule,
};
