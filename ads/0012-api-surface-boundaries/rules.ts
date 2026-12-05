import {
  createRuleIgnoreMatcher,
  extractPointerContext,
  HTTP_METHODS,
  isPointerContextIgnored,
  type RuleIgnoreMatcher,
} from "../../src/ignore.js";
import {
  createRootRule,
  everyDeclaredPathOperation,
  isUndocumentedOperation,
  isValidInternalCallbackPath,
  iterateRootPathItems,
  PHOTON_DOCUMENTED_EXTENSION,
} from "../../src/openapi-utils.js";
import { isParamSegment, splitPathSegments } from "../../src/resource-compat.js";
import { isRecord, type UnknownRecord } from "../../src/schema-utils.js";
import type { AdsStandardMetadata, RedoclyOas3Rule, RedoclyUserContext } from "../../src/types.js";
import { PLUGIN_ID } from "../0001-resource-identifiers/rules.js";

export const ADS_0012_METADATA: AdsStandardMetadata = {
  ads: "0012",
  slug: "ads-0012",
  folder: "0012-api-surface-boundaries",
  rules: [
    {
      name: "ads-0012-no-internal-paths",
      id: `${PLUGIN_ID}/ads-0012-no-internal-paths`,
      severity: "error",
      summary:
        "Root paths in published public and dashboard OpenAPI specifications must not contain an exact static internal path segment (case-insensitive), including /v1/internal and /v1/internal/... routes.",
    },
    {
      name: "ads-0012-surface-boundaries",
      id: `${PLUGIN_ID}/ads-0012-surface-boundaries`,
      severity: "error",
      summary:
        "Enforces ADS-0012 HTTP surface boundaries when apiOrigins or dashboardOrigins are configured: requires non-internal routed endpoints to be documented, forbids reserved internal paths on Dashboard origins, and forbids browser-session-only endpoints on programmatic API origins.",
    },
    {
      name: "ads-0012-no-audience-extensions",
      id: `${PLUGIN_ID}/ads-0012-no-audience-extensions`,
      severity: "error",
      summary:
        "No element of a published or served OpenAPI specification may carry an extension that marks it for a limited audience or hides it from some readers, such as `x-internal`.",
    },
  ],
};

const RESERVED_INTERNAL_SEGMENT = "internal";
const DEFAULT_SESSION_SECURITY_SCHEMES = ["sessionCookie"] as const;
const DEFAULT_ROOT_SERVERS: readonly unknown[] = [{ url: "/" }];
const ORIGIN_SCHEME_AUTHORITY_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]+)(.*)$/;
const SERVER_VARIABLE_RE = /\{([^{}]+)\}/g;
const TRAILING_SLASHES_RE = /\/+$/;

export function isReservedInternalSegment(segment: string): boolean {
  if (isParamSegment(segment)) {
    return false;
  }
  return segment.toLowerCase() === RESERVED_INTERNAL_SEGMENT;
}

export function findInternalPathSegments(pathTemplate: string): string[] {
  const matches: string[] = [];
  for (const segment of splitPathSegments(pathTemplate)) {
    if (isReservedInternalSegment(segment)) {
      matches.push(segment);
    }
  }
  return matches;
}

function stripTrailingSlashesFromRest(rest: string): string {
  const queryOrHashIndex = rest.search(/[?#]/);
  if (queryOrHashIndex === -1) {
    return rest.replace(TRAILING_SLASHES_RE, "");
  }
  const pathPart = rest.slice(0, queryOrHashIndex).replace(TRAILING_SLASHES_RE, "");
  return `${pathPart}${rest.slice(queryOrHashIndex)}`;
}

export function normalizeSurfaceOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }

  if (!trimmed.includes("{") && !trimmed.includes("}")) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        const normalizedPath = parsed.pathname.replace(TRAILING_SLASHES_RE, "");
        return `${parsed.origin}${normalizedPath}${parsed.search}${parsed.hash}`;
      }
    } catch {
      // Fall back to lexical normalization for relative or non-standard server URLs.
    }
  }

  const match = ORIGIN_SCHEME_AUTHORITY_RE.exec(trimmed);
  if (match) {
    const scheme = (match[1] ?? "").toLowerCase();
    const authority = (match[2] ?? "").toLowerCase();
    const rest = stripTrailingSlashesFromRest(match[3] ?? "");
    return `${scheme}://${authority}${rest}`;
  }

  const withoutTrailing = stripTrailingSlashesFromRest(trimmed);
  return withoutTrailing.length > 0 ? withoutTrailing : "/";
}

function parseOriginSet(raw: unknown): Set<string> {
  const origins = new Set<string>();
  if (!Array.isArray(raw)) {
    return origins;
  }
  for (const item of raw) {
    if (typeof item !== "string") {
      continue;
    }
    const normalized = normalizeSurfaceOrigin(item);
    if (normalized !== null) {
      origins.add(normalized);
    }
  }
  return origins;
}

function parseSessionSecuritySchemes(raw: unknown): Set<string> {
  if (!Array.isArray(raw)) {
    return new Set(DEFAULT_SESSION_SECURITY_SCHEMES);
  }
  const schemes = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") {
      continue;
    }
    const trimmed = item.trim();
    if (trimmed.length > 0) {
      schemes.add(trimmed);
    }
  }
  return schemes;
}

function resolveServerUrl(server: unknown): string | null {
  if (!isRecord(server) || typeof server.url !== "string") {
    return null;
  }
  let rawUrl = server.url;
  if (isRecord(server.variables)) {
    const variables = server.variables;
    rawUrl = rawUrl.replace(SERVER_VARIABLE_RE, (fullMatch, name: string) => {
      const variable = variables[name];
      return isRecord(variable) && typeof variable.default === "string"
        ? variable.default
        : fullMatch;
    });
  }
  return normalizeSurfaceOrigin(rawUrl);
}

function resolveEffectiveServerUrls(
  operation: UnknownRecord,
  pathItem: UnknownRecord,
  root: UnknownRecord,
): string[] {
  const rawServers = Array.isArray(operation.servers)
    ? operation.servers
    : Array.isArray(pathItem.servers)
      ? pathItem.servers
      : Array.isArray(root.servers) && root.servers.length > 0
        ? root.servers
        : DEFAULT_ROOT_SERVERS;
  const urls: string[] = [];
  for (const server of rawServers) {
    const normalized = resolveServerUrl(server);
    if (normalized !== null) {
      urls.push(normalized);
    }
  }
  return urls;
}

function collectMatchingOrigins(
  serverUrls: readonly string[],
  configuredOrigins: ReadonlySet<string>,
): string[] {
  const matched = new Set<string>();
  for (const url of serverUrls) {
    if (configuredOrigins.has(url)) {
      matched.add(url);
    }
  }
  return [...matched].sort();
}

export function isSessionOnlySecurity(
  security: unknown,
  sessionSchemes: ReadonlySet<string>,
): boolean {
  if (sessionSchemes.size === 0 || !Array.isArray(security) || security.length === 0) {
    return false;
  }
  for (const requirement of security) {
    if (!isRecord(requirement)) {
      return false;
    }
    const keys = Object.keys(requirement);
    if (keys.length === 0 || !keys.some((scheme) => sessionSchemes.has(scheme))) {
      return false;
    }
  }
  return true;
}

function collectMatchedSessionSchemeNames(
  security: unknown,
  sessionSchemes: ReadonlySet<string>,
): string[] {
  if (!Array.isArray(security)) {
    return [];
  }
  const names = new Set<string>();
  for (const requirement of security) {
    if (!isRecord(requirement)) {
      continue;
    }
    for (const scheme of Object.keys(requirement)) {
      if (sessionSchemes.has(scheme)) {
        names.add(scheme);
      }
    }
  }
  return [...names].sort();
}

function isAllowedUndocumentedInternalPath(
  pathTemplate: string,
  pathItem: unknown,
  ignoreMatcher: RuleIgnoreMatcher,
): boolean {
  return (
    isValidInternalCallbackPath(pathTemplate) &&
    everyDeclaredPathOperation(
      pathItem,
      (method, operation) =>
        isUndocumentedOperation(operation) ||
        ignoreMatcher.isIgnored({ path: pathTemplate, method }),
    )
  );
}

function formatQuotedList(items: readonly string[]): string {
  return items.map((item) => `"${item}"`).join(", ");
}

export const ads0012NoInternalPaths: RedoclyOas3Rule = createRootRule((context) => {
  const allowUndocumentedInternal = context.options.allowUndocumentedInternal === true;
  for (const entry of iterateRootPathItems(context.root, context.ctx, {
    skipSyntheticInternal: false,
  })) {
    const [reservedSegment] = findInternalPathSegments(entry.pathTemplate);
    if (
      reservedSegment === undefined ||
      context.ignoreMatcher.areAllPathOperationsIgnored(entry.pathTemplate, entry.pathItem)
    ) {
      continue;
    }
    if (
      allowUndocumentedInternal &&
      isAllowedUndocumentedInternalPath(entry.pathTemplate, entry.pathItem, context.ignoreMatcher)
    ) {
      continue;
    }
    context.reportOnce(
      "internal-path-segment",
      entry.pathUsageLocation.key(),
      `Path "${entry.pathTemplate}" contains reserved static segment "${reservedSegment}". The "/v1/internal/" namespace and static "internal" path segments are reserved for non-public third-party integration callbacks and must not appear in published OpenAPI specifications (ADS-0012).`,
    );
  }
});

export const ads0012SurfaceBoundaries: RedoclyOas3Rule = createRootRule((context) => {
  const apiOrigins = parseOriginSet(context.options.apiOrigins);
  const dashboardOrigins = parseOriginSet(context.options.dashboardOrigins);
  if (apiOrigins.size === 0 && dashboardOrigins.size === 0) {
    return;
  }
  const sessionSchemes = parseSessionSecuritySchemes(context.options.sessionSecuritySchemes);

  for (const entry of iterateRootPathItems(context.root, context.ctx, {
    skipSyntheticInternal: false,
  })) {
    const { pathTemplate, pathItem } = entry;
    if (!pathItem) {
      continue;
    }
    const [reservedSegment] = findInternalPathSegments(pathTemplate);
    const validInternalCallback = isValidInternalCallbackPath(pathTemplate);

    for (const method of HTTP_METHODS) {
      const operation = pathItem[method];
      if (!isRecord(operation) || context.ignoreMatcher.isIgnored({ path: pathTemplate, method })) {
        continue;
      }
      const upperMethod = method.toUpperCase();
      const reportLocation = entry.operationReportLocation(method);
      const serverUrls = resolveEffectiveServerUrls(operation, pathItem, context.root);

      if (isUndocumentedOperation(operation) && !validInternalCallback) {
        context.reportOnce(
          `undocumented-non-internal:${method}`,
          reportLocation,
          `${upperMethod} "${pathTemplate}" is routed without an OpenAPI definition ("${PHOTON_DOCUMENTED_EXTENSION}": false). Public and Dashboard-scoped endpoints must be documented in OpenAPI; only third-party integration callbacks under "/v1/internal/..." may omit OpenAPI definitions (ADS-0012).`,
        );
      }

      if (reservedSegment !== undefined && dashboardOrigins.size > 0) {
        const matchedDashboard = collectMatchingOrigins(serverUrls, dashboardOrigins);
        if (matchedDashboard.length > 0) {
          const noun = matchedDashboard.length === 1 ? "origin" : "origins";
          context.reportOnce(
            `internal-on-dashboard-origin:${method}`,
            reportLocation,
            `${upperMethod} "${pathTemplate}" contains reserved static segment "${reservedSegment}" and is exposed on Dashboard ${noun} ${formatQuotedList(matchedDashboard)}. Third-party integration callbacks under "/v1/internal/..." must not be served on Dashboard origins (ADS-0012).`,
          );
        }
      }

      if (apiOrigins.size > 0) {
        const effectiveSecurity =
          operation.security !== undefined ? operation.security : context.root.security;
        if (isSessionOnlySecurity(effectiveSecurity, sessionSchemes)) {
          const matchedApi = collectMatchingOrigins(serverUrls, apiOrigins);
          if (matchedApi.length > 0) {
            const noun = matchedApi.length === 1 ? "origin" : "origins";
            const matchedSchemes = collectMatchedSessionSchemeNames(
              effectiveSecurity,
              sessionSchemes,
            );
            context.reportOnce(
              `session-only-on-api-origin:${method}`,
              reportLocation,
              `${upperMethod} "${pathTemplate}" requires browser-session authentication (${formatQuotedList(matchedSchemes)}) in every security alternative and is exposed on programmatic API ${noun} ${formatQuotedList(matchedApi)}. Dashboard-scoped endpoints must be served exclusively on Dashboard origins (ADS-0012).`,
            );
          }
        }
      }
    }
  }
});

export const AUDIENCE_EXTENSIONS: readonly string[] = [
  "x-internal",
  "x-audience",
  "x-fern-audiences",
  "x-ms-visibility",
  "x-hidden",
  "x-excluded",
  "x-photon-internal",
  "x-photon-audience",
  "x-photon-visibility",
  "x-photon-hidden",
];

const EXTENSION_PREFIX = "x-";
const SPEC_EXTENSION_TYPE = "SpecExtension";

export function parseAudienceExtensionNames(options: Record<string, unknown>): ReadonlySet<string> {
  const extra = Array.isArray(options.names)
    ? options.names
        .filter((name): name is string => typeof name === "string")
        .map((name) => name.trim().toLowerCase())
        .filter((name) => name.startsWith(EXTENSION_PREFIX))
    : [];
  return new Set([...AUDIENCE_EXTENSIONS, ...extra]);
}

export function isAudienceExtension(key: string, names: ReadonlySet<string>): boolean {
  return names.has(key.toLowerCase());
}

interface TypedWalkContext extends RedoclyUserContext {
  readonly type?: { readonly name: string; readonly extensionsPrefix?: string };
}

export const ads0012NoAudienceExtensions: RedoclyOas3Rule = (options = {}) => {
  const ignoreMatcher = createRuleIgnoreMatcher(options);
  const names = parseAudienceExtensionNames(options);
  const extensionValues = new WeakSet<object>();
  const reported = new Set<string>();

  const visit = (node: unknown, ctx: TypedWalkContext): void => {
    if (!isRecord(node)) {
      return;
    }
    const parent = ctx.parent;
    if (
      extensionValues.has(node) ||
      ctx.type?.name === SPEC_EXTENSION_TYPE ||
      (typeof parent === "object" && parent !== null && extensionValues.has(parent))
    ) {
      extensionValues.add(node);
      return;
    }
    if (ctx.type?.extensionsPrefix === undefined) {
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (!key.toLowerCase().startsWith(EXTENSION_PREFIX)) {
        continue;
      }
      if (typeof value === "object" && value !== null) {
        extensionValues.add(value);
      }
      if (!isAudienceExtension(key, names)) {
        continue;
      }
      const location = ctx.location.child([key]);
      const dedupeKey = `${location.source?.absoluteRef ?? ""}${location.pointer}`;
      if (
        reported.has(dedupeKey) ||
        isPointerContextIgnored(ignoreMatcher, extractPointerContext(location.pointer))
      ) {
        continue;
      }
      reported.add(dedupeKey);
      ctx.report({
        message: `Extension "${key}" marks this element for a limited audience or hides it from some readers. Everything in a published OpenAPI specification is for customers: omit an operation, parameter, or field that only first-party callers use, and remove the extension from anything customers can use (ADS-0012).`,
        location: location.key(),
      });
    }
  };

  return {
    ref: { enter: visit },
    any: { enter: visit },
  };
};

export const ads0012Rules: Record<string, RedoclyOas3Rule> = {
  "ads-0012-no-internal-paths": ads0012NoInternalPaths,
  "ads-0012-surface-boundaries": ads0012SurfaceBoundaries,
  "ads-0012-no-audience-extensions": ads0012NoAudienceExtensions,
};
