import { extractPointerContext, HTTP_METHODS, isPointerContextIgnored } from "../../src/ignore.js";
import {
  createRootRule,
  extractRequestBodyMediaSchemas,
  extractResponseJsonSchemas,
  isUndocumentedOperation,
  iterateRootPathItems,
  type RootRuleContext,
} from "../../src/openapi-utils.js";
import { isRecord, isSchemaReadOnly, type UnknownRecord } from "../../src/schema-utils.js";
import type {
  AdsRuleMetadata,
  AdsStandardMetadata,
  RedoclyLocation,
  RedoclyOas3Rule,
} from "../../src/types.js";
import { PLUGIN_ID } from "../0001-resource-identifiers/rules.js";
import { createExtensionHostRule } from "../0011-specification-extensions/rules.js";
import { isText, type Report, type Site, schemaReader } from "./schemas.js";

const errorRule = (name: string, summary: string): AdsRuleMetadata => ({
  name,
  id: `${PLUGIN_ID}/${name}`,
  severity: "error",
  summary,
});

export const ADS_0016_METADATA: AdsStandardMetadata = {
  ads: "0016",
  slug: "ads-0016",
  folder: "0016-platform-capabilities",
  rules: [
    errorRule(
      "ads-0016-platforms-valid",
      "Each `x-photon-platforms` mark must use a supported location, platform, and selector and agree with its wire schema and parent rules.",
    ),
    errorRule(
      "ads-0016-platforms-coverage",
      "A document publishing platform support must cover every shared choice and each reporting platform's received Messages and send options.",
    ),
  ],
};

const MARK = "x-photon-platforms";
const MESSAGING_PATH = /^\/v1\/projects\/\{[^/]+\}\/(users|spaces|messages)(?:\/|$)/;
type Row = Record<string, string> & { platform: string };
type ParentMatches = Map<string, { location: RedoclyLocation; platform: string; matched: boolean }>;
interface Scope {
  optional?: boolean;
  handle?: boolean;
  text?: boolean;
  incoming?: boolean;
  content?: ReadonlySet<string>;
  targets?: ReadonlyMap<string, Set<string>>;
}

function validSelector(
  key: string,
  value: string,
  platform: string,
  scope: Scope,
  raw: UnknownRecord,
) {
  switch (key) {
    case "spaceKind":
      return ["direct", "group", "thread"].includes(value);
    case "lineType":
      return value === "shared" || value === "dedicated";
    case "handleKind":
      return scope.handle && (value === "phone" || value === "email");
    case "format":
      return (
        (scope.text || raw.contentType === "text") && ["plain", "markdown", "html"].includes(value)
      );
    case "contentType":
      return scope.content?.has(value);
    case "targetContentType":
      return scope.targets?.get(platform)?.has(value);
    default:
      return false;
  }
}

function readRow(
  raw: unknown,
  platform: string,
  scope: Scope,
  location: RedoclyLocation,
  report: Report,
): Row | undefined {
  if (!isRecord(raw) || !Object.keys(raw).some((key) => key !== "note")) {
    report(location, "Each platform rule must be an object with at least one selector.");
    return;
  }
  const row: Row = { platform };
  for (const [key, value] of Object.entries(raw)) {
    if (key === "note") {
      if (!isText(value)) {
        report(location.child(key), "A platform rule note must be a nonblank string.");
        return;
      }
    } else if (isText(value) && validSelector(key, value, platform, scope, raw)) {
      row[key] = value;
    } else {
      report(
        location.child(key),
        `Invalid selector or value for "${key}" at this use of "${platform}".`,
      );
      return;
    }
  }
  return row;
}

function intersect(
  site: Site,
  parents: Row[],
  scope: Scope,
  platforms: Set<string>,
  report: Report,
  parentMatches: ParentMatches,
) {
  const map = site.node[MARK];
  const location = site.location.child(MARK);
  if (!isRecord(map)) {
    report(location, `${MARK} must be a platform map. Use {} for no reporting platforms.`);
    return parents;
  }
  const result: Row[] = [];
  for (const [platform, value] of Object.entries(map)) {
    const at = location.child(platform);
    if (!platforms.has(platform)) {
      report(at, `"${platform}" must be a member of this API version's Platform enum.`);
      continue;
    }
    const add = (row: Row, ruleLocation: RedoclyLocation) => {
      if (scope.incoming && !row.contentType) {
        report(ruleLocation, "Each received content rule must specify contentType.");
        return;
      }
      const matches = parents.filter((parent) =>
        Object.entries(row).every(
          ([key, item]) => parent[key] === undefined || parent[key] === item,
        ),
      );
      if (!parentMatches.get(ruleLocation.pointer)?.matched) {
        parentMatches.set(ruleLocation.pointer, {
          location: ruleLocation,
          platform,
          matched: matches.length > 0,
        });
      }
      for (const parent of matches) {
        result.push({ ...parent, ...row });
      }
    };
    if (value === true || isText(value)) {
      add({ platform }, at);
    } else if (Array.isArray(value) && value.length > 0) {
      for (const [index, raw] of value.entries()) {
        const row = readRow(raw, platform, scope, at.child(index), report);
        if (row) {
          add(row, at.child(index));
        }
      }
    } else {
      report(at, `Use true, a nonblank note, or a nonempty rule list for "${platform}".`);
    }
  }
  return result;
}

function operations({ root, ctx }: RootRuleContext) {
  return iterateRootPathItems(root, ctx).flatMap((entry) => {
    const resource = MESSAGING_PATH.exec(entry.pathTemplate)?.[1];
    if (!resource) {
      return [];
    }
    return HTTP_METHODS.flatMap((method) => {
      const node = entry.pathItem?.[method];
      return isRecord(node) && !isUndocumentedOperation(node)
        ? [{ resource, method, node, location: entry.operationLocation(method) }]
        : [];
    });
  });
}

function checkDocument(
  context: RootRuleContext,
  hosts: Map<string, RedoclyLocation>,
  coverage: boolean,
) {
  const { root, ctx, reportOnce, ignoreMatcher } = context;
  const report: Report = (location, message) => {
    if (!isPointerContextIgnored(ignoreMatcher, extractPointerContext(location.pointer))) {
      reportOnce(message, location, `${message} (ADS-0016)`);
    }
  };
  const invalid: Report = coverage ? () => {} : report;
  const schemas = schemaReader(ctx, invalid);
  const components = isRecord(root.components) ? root.components.schemas : undefined;
  const platform = isRecord(components) ? components.Platform : undefined;
  const platforms = new Set<string>();
  if (isRecord(platform)) {
    const location = ctx.location.child(["components", "schemas", "Platform"]);
    for (const { node } of schemas.read({ node: platform, location }).fragments) {
      if (Array.isArray(node.enum)) {
        for (const key of node.enum.filter(isText)) {
          platforms.add(key);
        }
      }
    }
  }
  const initial: Row[] = Array.from(platforms, (platform) => ({ platform }));
  const reporters = new Set<string>();
  const missing: RedoclyLocation[] = [];
  const parentMatches: ParentMatches = new Map();
  let adopted = false;

  function reportContradictions() {
    for (const { location, platform, matched } of parentMatches.values()) {
      if (!matched) {
        const detail = reporters.has(platform)
          ? ""
          : " No covered operation reports this platform.";
        invalid(location, `No parent rule permits this combination for "${platform}".${detail}`);
      }
    }
    parentMatches.clear();
  }

  function mark(site: Site | Site[], parents: Row[], scope: Scope = {}): Row[] {
    const uses = Array.isArray(site) ? site : [site];
    const marked = uses.filter(({ node }) => Object.hasOwn(node, MARK));
    if (!marked.length && !scope.optional && uses[0]) {
      missing.push(uses[0].location);
    }
    let rows = parents;
    for (const use of marked) {
      adopted = true;
      const { node, location } = use;
      hosts.delete(location.pointer);
      if (node.$ref && typeof root.openapi === "string" && root.openapi.startsWith("3.0")) {
        invalid(
          location.child(MARK),
          `${MARK} beside a schema $ref requires OpenAPI 3.1 or later.`,
        );
      }
      rows = intersect(use, rows, scope, platforms, invalid, parentMatches);
    }
    return rows;
  }

  const targets = new Map<string, Set<string>>();
  const received: Array<{
    branch: Site | Site[];
    platform: string | undefined;
    content: Site[];
    tags: Set<string>;
  }> = [];
  const messageRoots = new Set<UnknownRecord>();
  function message(site: Site) {
    if (messageRoots.has(site.node)) {
      return;
    }
    messageRoots.add(site.node);
    for (const choices of schemas.objectPaths(site)) {
      messageBranch(site, [site, ...choices]);
    }
  }

  function messageBranch(site: Site, path: Site[]) {
    const fields = schemas.properties(path);
    const content = fields.get("content");
    const status = schemas.discriminator(fields.get("status"));
    const platform = schemas.discriminator(fields.get("platform"));
    if (content && status) {
      const { tags } = schemas.variants(content);
      if (status === "received") {
        const { fragments } = schemas.read(path);
        const branch =
          fragments.findLast(({ node }) => isRecord(node.properties) && node.properties.status) ??
          site;
        const marked = fragments.filter(({ node }) => Object.hasOwn(node, MARK));
        if (!platform) {
          invalid(
            branch.location,
            "A received Message must identify its platform with platform.const.",
          );
        }
        received.push({ branch: marked.length ? marked : branch, platform, content, tags });
      } else if (platform) {
        const types = targets.get(platform) ?? new Set<string>();
        for (const tag of tags) {
          types.add(tag);
        }
        targets.set(platform, types);
      }
    } else {
      for (const item of schemas.items(fields.get("items") ?? [])) {
        message(item);
      }
    }
  }

  const covered = operations(context);
  for (const op of covered) {
    if (op.resource !== "messages" || !isRecord(op.node.responses)) {
      continue;
    }
    for (const [status, response] of Object.entries(op.node.responses)) {
      if (!/^2(?:\d\d|XX)$/i.test(status)) {
        continue;
      }
      const location = op.location.child(["responses", status]);
      for (const { schema, schemaLocation } of extractResponseJsonSchemas(
        response,
        location,
        ctx.resolve,
      )) {
        if (isRecord(schema)) {
          message({ node: schema, location: schemaLocation });
        }
      }
    }
  }
  const decisions = covered.map((op) => {
    const messages = op.resource === "messages";
    const mutation = messages && (op.method === "patch" || op.method === "delete");
    const scope = mutation ? { targets } : {};
    const rows = mark(op, initial, scope);
    if (isRecord(op.node[MARK])) {
      for (const row of rows) {
        reporters.add(row.platform);
      }
    }
    return { op, messages, scope, rows };
  });
  const reportingRows = initial.filter((row) => reporters.has(row.platform));
  for (const { branch, platform, content, tags } of received) {
    const optional = platform !== undefined && platforms.has(platform) && !reporters.has(platform);
    const rows = mark(
      branch,
      reportingRows.filter((row) => row.platform === platform),
      { optional },
    );
    mark(content, rows, { incoming: true, content: tags, optional });
  }
  reportContradictions();

  function contentOptions(
    content: Site | Site[],
    parents: Row[],
    multipart: boolean,
    context: Scope = {},
  ) {
    const { tags, choices, single } = schemas.variants(content);
    const contexts = mark(content, parents, {
      ...context,
      optional: true,
      content: tags,
      text: single === "text",
    });
    const allowed: Row[] = [];
    const uses = single
      ? [{ choice: undefined, type: single, fields: schemas.properties(content) }]
      : choices;
    for (const { choice, type, fields } of uses) {
      const scope = { ...context, content: new Set(type ? [type] : []), text: type === "text" };
      const matching = contexts.filter((row) => !row.contentType || row.contentType === type);
      const rows = choice ? mark(choice, matching, scope) : matching;
      if (type) {
        allowed.push(...rows.map((row) => ({ ...row, contentType: type })));
      }
      for (const [name, field] of fields) {
        const fieldRows = mark(field, rows, { ...scope, optional: true });
        if (name === "metadata") {
          for (const [key, option] of schemas.properties(field)) {
            mark(option, fieldRows, { ...scope, optional: key !== "caption" });
          }
        } else if (name === "parts" && multipart) {
          for (const item of schemas.items(field)) {
            contentOptions(
              item,
              fieldRows.map(({ contentType, format, ...rest }) => rest),
              false,
            );
          }
        }
      }
    }
    return { tags, allowed };
  }

  for (const { op, messages, scope, rows } of decisions) {
    const operationRows = isRecord(op.node[MARK]) ? rows : reportingRows;
    function request(site: Site, choices: Site[]) {
      const rows = mark(choices, operationRows, { ...scope, optional: true });
      const fields = schemas.properties([site, ...choices]);
      const content = messages ? fields.get("content") : undefined;
      const options = content
        ? contentOptions(content, rows, op.method === "post", scope)
        : undefined;
      for (const [name, field] of fields) {
        if (
          field === content ||
          field.some(({ node, location }) =>
            isSchemaReadOnly(node, ctx.resolve, location.source?.absoluteRef),
          )
        ) {
          continue;
        }
        if (op.resource === "spaces" && op.method === "patch") {
          const parents = mark(field, rows);
          for (const { choice } of schemas.variants(field).choices) {
            mark(choice, parents);
          }
        } else if (op.resource === "users" && name === "handle") {
          mark(field, rows, { handle: true });
        } else if (
          messages &&
          op.method === "post" &&
          (name === "parentMessageId" || platforms.has(name))
        ) {
          const optional = platforms.has(name) && !reporters.has(name);
          const scope = { content: options?.tags ?? new Set<string>(), optional };
          const allowed = options?.allowed ?? rows;
          const parents = mark(
            field,
            platforms.has(name) ? allowed.filter((row) => row.platform === name) : allowed,
            scope,
          );
          for (const [key, option] of schemas.properties(field)) {
            mark(option, parents, {
              ...scope,
              optional: optional || (key !== "sendAs" && key !== "richMessage"),
            });
          }
        } else {
          mark(field, rows, { ...scope, optional: true });
        }
      }
    }
    for (const body of extractRequestBodyMediaSchemas(op.node, op.location, ctx.resolve)) {
      if (body.isJson && isRecord(body.schema)) {
        const site = { node: body.schema, location: body.schemaLocation };
        for (const choices of schemas.objectPaths(site)) {
          request(site, choices);
        }
      }
    }
    reportContradictions();
  }

  if (coverage && adopted) {
    const [first] = covered;
    if (
      first &&
      covered.every(({ node }) => isRecord(node[MARK]) && Object.keys(node[MARK]).length === 0)
    ) {
      report(
        first.location.child(MARK),
        `Omit ${MARK} when no covered operation reports a platform.`,
      );
    }
    for (const location of missing) {
      report(location, `Missing ${MARK} decision. Use {} for no reporting platforms.`);
    }
  }
  for (const location of hosts.values()) {
    invalid(
      location.child(MARK),
      `${MARK} is not supported here. Mark a messaging operation, writable choice, or received Message boundary.`,
    );
  }
}

function createPlatformsRule(coverage: boolean): RedoclyOas3Rule {
  return (options = {}) => {
    const hosts = new Map<string, RedoclyLocation>();
    return {
      ...createExtensionHostRule(({ fields, location }) => {
        if (Object.hasOwn(fields, MARK)) {
          hosts.set(location.pointer, location);
        }
      })(options),
      ...createRootRule(
        (context) => {
          if (hosts.size > 0) {
            checkDocument(context, hosts, coverage);
            hosts.clear();
          }
        },
        { requirePaths: false },
      )(options),
    };
  };
}

export const ads0016Rules: Record<string, RedoclyOas3Rule> = {
  "ads-0016-platforms-valid": createPlatformsRule(false),
  "ads-0016-platforms-coverage": createPlatformsRule(true),
};
