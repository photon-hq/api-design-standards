import { ADS_0015_METADATA } from "./rules.js";

/**
 * Turns the ADS-0015 rules off, for synthetic documents that test another
 * standard's handling of inline schemas. Without it, those documents fail on
 * their unnamed schemas, and a document with hundreds of them pushes the other
 * standard's findings past Redocly's problem limit.
 */
export function isolateFromAds0015(
  extraRules: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...extraRules,
    ...Object.fromEntries(ADS_0015_METADATA.rules.map((rule) => [rule.id, "off"])),
  };
}
