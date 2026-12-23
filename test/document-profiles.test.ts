import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  createLintHarness,
  type LintHarness,
  VALID_FIXTURE,
} from "../ads/0013-api-versioning/test-helpers.js";
import type { AdsDocumentProfile } from "../src/index.js";

type Document = Record<string, unknown> & {
  components: { schemas: Record<string, unknown> };
};

let harness: LintHarness;
let service: Document;

beforeAll(async () => {
  harness = await createLintHarness("photon-ads-profiles");
  service = parseYaml(await readFile(VALID_FIXTURE, "utf8")) as Document;
});

afterAll(async () => {
  await harness.cleanup();
});

async function findings(document: Record<string, unknown>, profile: AdsDocumentProfile) {
  const problems = await harness.lintDoc(document, {
    configPath: await harness.writeConfig({}, `photon-ads/${profile}`),
  });
  return problems.map(({ rule }) => rule).filter((rule) => rule.startsWith("ads-"));
}

describe("document profiles through the Redocly CLI", () => {
  it("passes a full service contract with service and external-info", async () => {
    expect(await findings(service, "service")).toEqual([]);
    expect(await findings(service, "external-info")).toEqual([]);
  });

  it("passes operations under an info object the service does not own with external-info only", async () => {
    const { "x-photon-versions": _versions, ...operations } = service;
    const document = { ...operations, info: { title: "Combined API", version: "1.0.0" } };
    expect(await findings(document, "service")).toEqual([
      "ads-0013-dated-info-version",
      "ads-0013-x-photon-versions-valid",
    ]);
    expect(await findings(document, "external-info")).toEqual([]);
  });

  const schemaPackage = () => ({
    openapi: "3.1.0",
    info: { title: "Shared schemas", version: "1.0.0" },
    components: {
      schemas: {
        ...service.components.schemas,
        Platform: { type: "string", enum: ["sms"] },
        Subscription: {
          type: "object",
          required: ["apiVersion", "handle"],
          properties: {
            apiVersion: { type: "string", description: "API version of the events." },
            handle: { type: "string", "x-photon-platforms": { sms: true } },
          },
        },
      },
    },
    webhooks: {
      Subscription: {
        post: {
          requestBody: {
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/Subscription" } },
            },
          },
          responses: { "2XX": { description: "Carries the schema for lint." } },
        },
      },
    },
  });

  it("passes component schemas without operations with schemas only", async () => {
    expect(await findings(schemaPackage(), "external-info")).toEqual([
      "ads-0013-webhook-api-version",
      "ads-0016-platforms-valid",
    ]);
    expect(await findings(schemaPackage(), "schemas")).toEqual([]);
  });

  it("still checks the schemas themselves with schemas", async () => {
    const document = schemaPackage();
    Object.assign(document.components.schemas.Subscription.properties, {
      project_id: { type: "string" },
      state: { type: "string", enum: ["active", "paused"] },
    });
    expect(await findings(document, "schemas")).toEqual([
      "ads-0001-resource-primary-id",
      "ads-0015-no-unnamed-schemas",
    ]);
  });
});
