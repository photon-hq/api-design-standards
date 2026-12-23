import {
  createRuleIgnoreMatcher,
  extractPointerContext,
  isPointerContextIgnored,
} from "../../src/ignore.js";
import {
  getRefIntermediateHops,
  isRecord,
  safeResolveRecord,
  type UnknownRecord,
} from "../../src/schema-utils.js";
import type {
  AdsRuleMetadata,
  AdsStandardMetadata,
  RedoclyLocation,
  RedoclyOas3Rule,
  RedoclyUserContext,
} from "../../src/types.js";
import { PLUGIN_ID } from "../0001-resource-identifiers/rules.js";

const errorRule = (name: string, summary: string): AdsRuleMetadata => ({
  name,
  id: `${PLUGIN_ID}/${name}`,
  severity: "error",
  summary,
});

export const ADS_0011_METADATA: AdsStandardMetadata = {
  ads: "0011",
  slug: "ads-0011",
  folder: "0011-specification-extensions",
  rules: [
    errorRule(
      "ads-0011-extension-name",
      "A specification extension must start with `x-photon-` and be named for what it describes, unless it is a reviewed tool extension (`x-enumDescriptions`).",
    ),
    errorRule(
      "ads-0011-union-discriminator",
      "A `oneOf` or `anyOf` schema whose `x-photon-` extension names a discriminating property must declare OpenAPI `discriminator` with the same `propertyName`.",
    ),
  ],
};

export const PHOTON_EXTENSION_PREFIX = "x-photon-";

export const REVIEWED_TOOL_EXTENSIONS: readonly string[] = ["x-enumDescriptions"];

export const GENERIC_PHOTON_EXTENSION_NAMES: readonly string[] = [
  "x-photon-extension",
  "x-photon-extensions",
  "x-photon-ext",
  "x-photon-meta",
  "x-photon-metadata",
  "x-photon-data",
  "x-photon-info",
  "x-photon-custom",
  "x-photon-config",
  "x-photon-options",
  "x-photon-extra",
  "x-photon-misc",
];

const EXTENSION_KEY_RE = /^x-/i;
const SPEC_EXTENSION_TYPE = "SpecExtension";
const SCHEMA_TYPE = "Schema";
const UNION_KEYWORDS = ["oneOf", "anyOf"] as const;
const REVIEWED_TOOL_EXTENSION_SET: ReadonlySet<string> = new Set(REVIEWED_TOOL_EXTENSIONS);
const GENERIC_PHOTON_EXTENSION_SET: ReadonlySet<string> = new Set(GENERIC_PHOTON_EXTENSION_NAMES);
const NAMED_EXAMPLE = `"${PHOTON_EXTENSION_PREFIX}resource"`;

export function isSpecificationExtensionKey(key: string): boolean {
  return EXTENSION_KEY_RE.test(key);
}

export function extensionNameProblem(key: string): string | undefined {
  if (!isSpecificationExtensionKey(key) || REVIEWED_TOOL_EXTENSION_SET.has(key)) {
    return undefined;
  }
  if (key.startsWith(PHOTON_EXTENSION_PREFIX)) {
    if (key.length === PHOTON_EXTENSION_PREFIX.length) {
      return `Extension "${key}" has no name after "${PHOTON_EXTENSION_PREFIX}". Name it for what it describes, such as ${NAMED_EXAMPLE} (ADS-0011).`;
    }
    if (GENERIC_PHOTON_EXTENSION_SET.has(key.toLowerCase())) {
      return `Extension "${key}" has a generic name. Name a Photon extension for what it describes, such as ${NAMED_EXAMPLE} (ADS-0011).`;
    }
    return undefined;
  }
  const lowerKey = key.toLowerCase();
  if (lowerKey.startsWith(PHOTON_EXTENSION_PREFIX)) {
    return `Extension "${key}" must start with the lowercase prefix "${PHOTON_EXTENSION_PREFIX}" (ADS-0011).`;
  }
  const reviewedName = REVIEWED_TOOL_EXTENSIONS.find((name) => name.toLowerCase() === lowerKey);
  if (reviewedName) {
    return `Extension "${key}" must be spelled "${reviewedName}", as the tool that defines it spells it (ADS-0011).`;
  }
  return `Extension "${key}" does not start with "${PHOTON_EXTENSION_PREFIX}" and is not a reviewed tool extension (${REVIEWED_TOOL_EXTENSIONS.join(", ")}). Use the OpenAPI field for this fact if one exists; otherwise name a "${PHOTON_EXTENSION_PREFIX}" extension for what it describes (ADS-0011).`;
}

interface WalkedNodeType {
  readonly name: string;
  readonly extensionsPrefix?: string;
}

interface TypedWalkContext extends RedoclyUserContext {
  readonly type?: WalkedNodeType;
}

interface ExtensionHost {
  readonly fields: UnknownRecord;
  readonly location: RedoclyLocation;
  readonly typeName: string;
  readonly refTarget?: UnknownRecord;
}

type HostReporter = (location: RedoclyLocation, message: string) => void;

function resolveRefTarget(
  node: UnknownRecord,
  resolve: RedoclyUserContext["resolve"],
  from: string | undefined,
): UnknownRecord | undefined {
  const resolved = safeResolveRecord(resolve, node, from);
  if (!resolved?.node) {
    return undefined;
  }
  const merged: UnknownRecord = { ...resolved.node };
  for (const hop of getRefIntermediateHops(node, resolved, { reverse: true })) {
    for (const [key, value] of Object.entries(hop.node)) {
      if (key !== "$ref") {
        merged[key] = value;
      }
    }
  }
  return merged;
}

export function createExtensionHostRule(
  check: (host: ExtensionHost, report: HostReporter) => void,
): RedoclyOas3Rule {
  return (options = {}) => {
    const ignoreMatcher = createRuleIgnoreMatcher(options);
    const nodeTypes = new WeakMap<object, WalkedNodeType>();
    const extensionValues = new WeakSet<object>();

    const isExtensionValue = (ctx: TypedWalkContext): boolean => {
      if (ctx.type?.name === SPEC_EXTENSION_TYPE) {
        return true;
      }
      const parent = ctx.parent;
      if (typeof parent !== "object" || parent === null) {
        return false;
      }
      if (extensionValues.has(parent)) {
        return true;
      }
      const parentPrefix = nodeTypes.get(parent)?.extensionsPrefix;
      return (
        parentPrefix !== undefined &&
        typeof ctx.key === "string" &&
        ctx.key.startsWith(parentPrefix)
      );
    };

    const enterHost = (node: unknown, ctx: TypedWalkContext): WalkedNodeType | undefined => {
      if (typeof node !== "object" || node === null || ctx.type === undefined) {
        return undefined;
      }
      nodeTypes.set(node, ctx.type);
      if (isExtensionValue(ctx)) {
        extensionValues.add(node);
        return undefined;
      }
      return isRecord(node) && ctx.type.extensionsPrefix !== undefined ? ctx.type : undefined;
    };

    const reporterFor =
      (ctx: RedoclyUserContext): HostReporter =>
      (location, message) => {
        if (!isPointerContextIgnored(ignoreMatcher, extractPointerContext(location.pointer))) {
          ctx.report({ message, location });
        }
      };

    return {
      ref: {
        enter(node, ctx) {
          const type = enterHost(node, ctx);
          if (!(type && isRecord(node))) {
            return;
          }
          const fields = Object.fromEntries(Object.entries(node).filter(([key]) => key !== "$ref"));
          if (Object.keys(fields).length === 0) {
            return;
          }
          const target = resolveRefTarget(node, ctx.resolve, ctx.location.source?.absoluteRef);
          check(
            {
              fields,
              location: ctx.location,
              typeName: type.name,
              ...(target ? { refTarget: target } : {}),
            },
            reporterFor(ctx),
          );
        },
      },
      any: {
        enter(node, ctx) {
          const type = enterHost(node, ctx);
          if (type && isRecord(node)) {
            check({ fields: node, location: ctx.location, typeName: type.name }, reporterFor(ctx));
          }
        },
      },
    };
  };
}

const ads0011ExtensionName = createExtensionHostRule((host, report) => {
  for (const key of Object.keys(host.fields)) {
    const message = extensionNameProblem(key);
    if (message) {
      report(host.location.child([key]).key(), message);
    }
  }
});

const ads0011UnionDiscriminator = createExtensionHostRule((host, report) => {
  if (host.typeName !== SCHEMA_TYPE) {
    return;
  }
  const schema = host.refTarget ? { ...host.refTarget, ...host.fields } : host.fields;
  const unionKeyword = UNION_KEYWORDS.find((keyword) => Array.isArray(schema[keyword]));
  if (!unionKeyword) {
    return;
  }
  const declared =
    isRecord(schema.discriminator) && typeof schema.discriminator.propertyName === "string"
      ? schema.discriminator.propertyName
      : undefined;
  for (const [key, value] of Object.entries(host.fields)) {
    if (
      !key.startsWith(PHOTON_EXTENSION_PREFIX) ||
      !isRecord(value) ||
      typeof value.discriminator !== "string" ||
      value.discriminator === declared
    ) {
      continue;
    }
    const named = `Schema with "${unionKeyword}" has "${key}" naming the discriminating property "${value.discriminator}"`;
    report(
      host.location.child([key, "discriminator"]),
      declared === undefined
        ? `${named}, but the schema has no OpenAPI "discriminator.propertyName". Declare "discriminator" with propertyName "${value.discriminator}", and keep only what OpenAPI cannot express in the extension (ADS-0011).`
        : `${named}, but its OpenAPI "discriminator" has propertyName "${declared}". Use the same property in both (ADS-0011).`,
    );
  }
});

export const ads0011Rules: Record<string, RedoclyOas3Rule> = {
  "ads-0011-extension-name": ads0011ExtensionName,
  "ads-0011-union-discriminator": ads0011UnionDiscriminator,
};
