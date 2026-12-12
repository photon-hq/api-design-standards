import {
  computeTypeConstraint,
  getRefIntermediateHops,
  isExplicitlyNonObjectNode,
  isRecord,
  isStrictlyNullConstraint,
  MAX_OBJECT_VARIANTS,
  safeResolveRecord,
  type UnknownRecord,
} from "../../src/schema-utils.js";
import { walkSchemaVariants } from "../../src/schema-variants.js";
import type { RedoclyLocation, RedoclyUserContext } from "../../src/types.js";

export interface Site {
  node: UnknownRecord;
  location: RedoclyLocation;
}

export type Report = (location: RedoclyLocation, message: string) => void;

export function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function members({ node, location }: Site, key: string): Site[] {
  const list = node[key];
  if (!Array.isArray(list)) {
    return [];
  }
  return list.flatMap((item, index) =>
    isRecord(item) ? [{ node: item, location: location.child([key, index]) }] : [],
  );
}

export function schemaReader({ resolve }: RedoclyUserContext, report: Report) {
  function objectPaths(site: Site) {
    const result = walkSchemaVariants<Site[]>(site.node, resolve, site.location, {
      emptyVariant: [],
      skipNode: (node) => isExplicitlyNonObjectNode(node),
      initNode: (node, location) =>
        location && /\/(?:oneOf|anyOf)\/\d+$/.test(location.pointer) ? [{ node, location }] : [],
      extractLocal: () => [],
      combine(left, right) {
        if (left.length * right.length > MAX_OBJECT_VARIANTS) {
          return { variants: [], truncated: true };
        }
        return {
          variants: left.flatMap((a) => right.map((b) => [...new Set([...a, ...b])])),
        };
      },
    });
    if (result.truncated) {
      report(
        site.location,
        `Platform decisions cannot be fully checked beyond ${MAX_OBJECT_VARIANTS} object variants.`,
      );
      return [];
    }
    return result.variants;
  }

  function read(site: Site | Site[]) {
    const found = new Map<UnknownRecord, Site>();
    const alternatives: Site[] = [];
    const visit = (part: Site) => {
      const { node, location } = part;
      if (found.has(node)) {
        return;
      }
      found.set(node, part);
      if (typeof node.$ref === "string" && node.$ref.startsWith("#/")) {
        const target = safeResolveRecord(resolve, node, location.source?.absoluteRef);
        if (target?.node && target.location) {
          for (const hop of getRefIntermediateHops(node, target, { reverse: false })) {
            if (hop.location) {
              visit({ node: hop.node, location: hop.location });
            }
          }
          visit({ node: target.node, location: target.location });
        }
      }
      for (const member of members(part, "allOf")) {
        visit(member);
      }
      for (const key of ["oneOf", "anyOf"]) {
        const list = members(part, key);
        const values = list.filter(
          ({ node, location }) =>
            !isStrictlyNullConstraint(
              computeTypeConstraint(node, resolve, location.source?.absoluteRef),
            ),
        );
        const [only] = values;
        if (only && values.length === 1 && list.length > 1) {
          visit(only);
        } else {
          alternatives.push(...values);
        }
      }
    };
    for (const part of Array.isArray(site) ? site : [site]) {
      visit(part);
    }
    return { fragments: [...found.values()], alternatives };
  }

  function properties(site: Site | Site[]) {
    const fields = new Map<string, Site[]>();
    for (const { node, location } of read(site).fragments) {
      if (!isRecord(node.properties)) {
        continue;
      }
      for (const [name, field] of Object.entries(node.properties)) {
        if (isRecord(field)) {
          const uses = fields.get(name) ?? [];
          uses.push({ node: field, location: location.child(["properties", name]) });
          fields.set(name, uses);
        }
      }
    }
    return fields;
  }

  function discriminator(field: Site[] | undefined): string | undefined {
    let value: string | undefined;
    for (const { node } of read(field ?? []).fragments) {
      const tag = node.const;
      if (tag !== undefined) {
        if (!isText(tag) || (value !== undefined && tag !== value)) {
          return undefined;
        }
        value = tag;
      }
    }
    return value;
  }

  function variants(site: Site | Site[]) {
    const tags = new Set<string>();
    const choices = read(site).alternatives.map((choice) => {
      const fields = properties(choice);
      const type = discriminator(fields.get("type"));
      if (!type || tags.has(type)) {
        report(choice.location, "Each alternative must have a unique nonblank string type.const.");
      } else {
        tags.add(type);
      }
      return { choice, type, fields };
    });
    const single = choices.length === 0 ? discriminator(properties(site).get("type")) : undefined;
    if (single) {
      tags.add(single);
    }
    return { tags, choices, single };
  }

  function items(site: Site[]) {
    return read(site).fragments.flatMap(({ node, location }) =>
      isRecord(node.items) ? [{ node: node.items, location: location.child("items") }] : [],
    );
  }

  return { read, properties, discriminator, variants, items, objectPaths };
}
