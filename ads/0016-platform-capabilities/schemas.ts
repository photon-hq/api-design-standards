import {
  computeTypeConstraint,
  getRefIntermediateHops,
  isRecord,
  isStrictlyNullConstraint,
  safeResolveRecord,
  type UnknownRecord,
} from "../../src/schema-utils.js";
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
  function fragments(site: Site): Site[] {
    const found = new Map<UnknownRecord, Site>();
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
    };
    visit(site);
    return [...found.values()];
  }

  function properties(site: Site) {
    const fields = new Map<string, Site>();
    for (const { node, location } of fragments(site)) {
      if (!isRecord(node.properties)) {
        continue;
      }
      for (const [name, field] of Object.entries(node.properties)) {
        if (isRecord(field) && !fields.has(name)) {
          fields.set(name, { node: field, location: location.child(["properties", name]) });
        }
      }
    }
    return fields;
  }

  function discriminator(site: Site, name: string): string | undefined {
    let value: string | undefined;
    for (const { node, location } of fragments(site)) {
      const field = isRecord(node.properties) ? node.properties[name] : undefined;
      if (isRecord(field)) {
        for (const part of fragments({
          node: field,
          location: location.child(["properties", name]),
        })) {
          const tag = part.node.const;
          if (tag !== undefined) {
            if (!isText(tag) || (value !== undefined && tag !== value)) {
              return undefined;
            }
            value = tag;
          }
        }
      }
    }
    return value;
  }

  function alternatives(site: Site, seen = new Set<UnknownRecord>()): Site[] {
    if (seen.has(site.node)) {
      return [];
    }
    seen.add(site.node);
    const choices: Site[] = [];
    for (const part of fragments(site)) {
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
          choices.push(...alternatives(only, seen));
        } else {
          choices.push(...values);
        }
      }
    }
    return choices;
  }

  function variants(site: Site) {
    const tags = new Set<string>();
    const choices = alternatives(site).map((choice) => {
      const fields = properties(choice);
      const type = discriminator(choice, "type");
      if (!type || tags.has(type)) {
        report(choice.location, "Each alternative must have a unique nonblank string type.const.");
      } else {
        tags.add(type);
      }
      return { choice, type, fields };
    });
    return { tags, choices };
  }

  function items(site: Site) {
    return fragments(site).flatMap(({ node, location }) =>
      isRecord(node.items) ? [{ node: node.items, location: location.child("items") }] : [],
    );
  }

  return { fragments, properties, discriminator, alternatives, variants, items };
}
