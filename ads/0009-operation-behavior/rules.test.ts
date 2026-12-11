import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";
import { ADS_0009_METADATA, BEHAVIOR_MARKS, readBehaviorMarks } from "./rules.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const REDOCLY_BIN = resolve(REPO_ROOT, "node_modules/.bin/redocly");
const REDOCLY_CONFIG = resolve(REPO_ROOT, "redocly.yaml");
const PLUGIN_DIST = resolve(REPO_ROOT, "dist/src/redocly-plugin.js");
const VALID_FIXTURE = resolve(REPO_ROOT, "test/fixtures/valid-openapi.yaml");

interface RedoclyJsonProblem {
  ruleId: string;
  severity: "error" | "warn";
  message: string;
  location?: Array<{ pointer?: string }>;
}

interface RedoclyJsonReport {
  totals: { errors: number; warnings: number; ignored: number };
  problems: RedoclyJsonProblem[];
}

interface Ads0009Problem {
  rule: string;
  severity: "error" | "warn";
  pointer: string | undefined;
  message: string;
}

let tempDir: string;
let fileCounter = 0;

function runRedoclyLint(specPath: string, configPath: string = REDOCLY_CONFIG) {
  const result = spawnSync(
    REDOCLY_BIN,
    ["lint", specPath, "--config", configPath, "--format=json"],
    { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (!result.stdout?.trim()) {
    throw new Error(`Redocly failed without JSON output (exit ${result.status}): ${result.stderr}`);
  }
  return { exitCode: result.status ?? 1, report: JSON.parse(result.stdout) as RedoclyJsonReport };
}

function ads0009Problems(report: RedoclyJsonReport): Ads0009Problem[] {
  return report.problems
    .filter((problem) => problem.ruleId.startsWith("photon-ads/ads-0009-"))
    .map((problem) => ({
      rule: problem.ruleId.replace("photon-ads/", ""),
      severity: problem.severity,
      pointer: problem.location?.[0]?.pointer,
      message: problem.message,
    }))
    .sort(
      (a, b) =>
        a.rule.localeCompare(b.rule) ||
        (a.pointer ?? "").localeCompare(b.pointer ?? "") ||
        a.message.localeCompare(b.message),
    );
}

async function writeTempFile(name: string, content: string): Promise<string> {
  fileCounter += 1;
  const path = join(tempDir, `${name}-${fileCounter}.yaml`);
  await writeFile(path, content, "utf8");
  return path;
}

async function lintAds0009(
  paths: Record<string, unknown>,
  extra: Record<string, unknown> = {},
  configPath?: string,
): Promise<Ads0009Problem[]> {
  const specPath = await writeTempFile(
    "spec",
    stringifyYaml({
      openapi: "3.1.0",
      info: {
        title: "Test API",
        version: "1.0.0",
        description: "Test specification for ADS-0009.",
        license: { name: "Apache-2.0", url: "https://www.apache.org/licenses/LICENSE-2.0" },
      },
      servers: [{ url: "https://api.example.com" }],
      paths,
      ...extra,
    }),
  );
  return ads0009Problems(runRedoclyLint(specPath, configPath).report);
}

async function writeRedoclyConfig(rules: Record<string, unknown>): Promise<string> {
  return writeTempFile(
    "redocly",
    stringifyYaml({
      plugins: [PLUGIN_DIST],
      extends: ["recommended", "photon-ads/recommended"],
      rules: { "security-defined": "off", "no-server-example.com": "off", ...rules },
    }),
  );
}

const pointers = (problems: readonly Ads0009Problem[], rule: string) =>
  problems.filter((problem) => problem.rule === rule).map((problem) => problem.pointer);

function behavior(
  readOnly: unknown,
  destructive: unknown,
  idempotent: unknown,
  openWorld: unknown,
): Record<string, unknown> {
  return { readOnly, destructive, idempotent, openWorld };
}

const READ = behavior(true, false, true, false);
const ADD = behavior(false, false, false, false);
const REMOVE = behavior(false, true, true, false);
const REPLACE = behavior(false, true, true, false);
const UPDATE = behavior(false, true, false, false);
const SEND = behavior(false, true, false, true);
const IDEMPOTENT_SEND = behavior(false, true, true, true);

function op(operationId: string, marks?: unknown, extra: Record<string, unknown> = {}) {
  return {
    operationId,
    summary: operationId,
    ...(marks === undefined ? {} : { "x-photon-behavior": marks }),
    ...extra,
    responses: { "204": { description: "No content." } },
  };
}

function keyParam(name = "Idempotency-Key"): Record<string, unknown> {
  return {
    name,
    in: "header",
    required: false,
    schema: { type: "string", minLength: 1, maxLength: 255, pattern: "^[\\x21-\\x7e]{1,255}$" },
  };
}

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "photon-ads-0009-"));
});

afterAll(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

describe("ADS-0009 unit helpers", () => {
  it("exposes metadata for the four ADS-0009 rules", () => {
    expect(ADS_0009_METADATA.ads).toBe("0009");
    expect(ADS_0009_METADATA.folder).toBe("0009-operation-behavior");
    expect(ADS_0009_METADATA.rules.map((rule) => [rule.id, rule.severity])).toEqual([
      ["photon-ads/ads-0009-behavior-declared", "error"],
      ["photon-ads/ads-0009-mcp-extension", "error"],
      ["photon-ads/ads-0009-behavior-method", "error"],
      ["photon-ads/ads-0009-behavior-review", "warn"],
    ]);
    expect(BEHAVIOR_MARKS).toEqual(["readOnly", "destructive", "idempotent", "openWorld"]);
  });

  it("reads only the marks that are present and boolean", () => {
    expect(readBehaviorMarks({ "x-photon-behavior": READ })).toEqual(READ);
    expect(
      readBehaviorMarks({
        "x-photon-behavior": {
          readOnly: "true",
          destructive: null,
          idempotent: false,
          extra: true,
        },
      }),
    ).toEqual({ idempotent: false });
    expect(readBehaviorMarks({})).toEqual({});
    expect(readBehaviorMarks({ "x-photon-behavior": [true, false, true, false] })).toEqual({});
    expect(readBehaviorMarks({ "x-photon-behavior": "readOnly" })).toEqual({});
  });
});

describe("ADS-0009 end-to-end Redocly CLI enforcement", () => {
  it("passes the repository valid OpenAPI fixture with zero errors and zero warnings", () => {
    const { exitCode, report } = runRedoclyLint(VALID_FIXTURE);
    expect(exitCode).toBe(0);
    expect(report.totals.errors).toBe(0);
    expect(report.totals.warnings).toBe(0);
    expect(ads0009Problems(report)).toEqual([]);
  });

  it("passes marks that agree with every method, keyed writes, read-only POSTs, and x-photon-mcp", async () => {
    const problems = await lintAds0009({
      "/v1/projects/{projectId}/webhooks": {
        parameters: [{ name: "projectId", in: "path", required: true, schema: { type: "string" } }],
        get: op("listWebhooks", READ, { "x-photon-mcp": { enabled: true } }),
        head: op("headWebhooks", READ),
        options: op("optionsWebhooks", READ),
        post: op("createWebhook", ADD, { "x-photon-mcp": { enabled: false } }),
      },
      "/v1/projects/{projectId}/webhooks/{webhookId}": {
        parameters: [
          { name: "projectId", in: "path", required: true, schema: { type: "string" } },
          { name: "webhookId", in: "path", required: true, schema: { type: "string" } },
        ],
        put: op("replaceWebhook", REPLACE),
        patch: op("updateWebhook", UPDATE),
        delete: op("deleteWebhook", REMOVE),
      },
      "/v1/projects/{projectId}/messages": {
        post: op("sendMessage", SEND, { parameters: [keyParam()] }),
      },
      "/v1/projects/{projectId}/messages/search": {
        post: op("searchMessages", READ),
      },
      "/v1/projects/{projectId}/settings": {
        patch: op("updateSettings", REPLACE),
      },
      "/v1/projects/{projectId}/operations/{operationId}/cancel": {
        post: op("cancelOperation", REPLACE),
      },
    });
    expect(problems).toEqual([]);
  });

  it("reports a missing or malformed x-photon-behavior once, under behavior-declared only", async () => {
    const problems = await lintAds0009({
      "/v1/items": {
        get: op("listItems"),
        post: op("createItem", "readOnly"),
        put: op("replaceItems", [false, false, true, false]),
        patch: op("updateItems", null),
      },
      "/v1/items/{itemId}": {
        get: op("getItem", { readOnly: true, idempotent: true }),
        delete: op("deleteItem", {
          ...REMOVE,
          destructive: "true",
          idempotent: 1,
          openWorld: null,
        }),
        post: op("archiveItem", { ...ADD, readOnlyHint: false, "x-note": "archive" }),
      },
    });
    expect(problems.map((problem) => problem.rule)).toEqual(
      Array(problems.length).fill("ads-0009-behavior-declared"),
    );
    expect(pointers(problems, "ads-0009-behavior-declared")).toEqual([
      "#/paths/~1v1~1items/get",
      "#/paths/~1v1~1items/patch/x-photon-behavior",
      "#/paths/~1v1~1items/post/x-photon-behavior",
      "#/paths/~1v1~1items/put/x-photon-behavior",
      "#/paths/~1v1~1items~1{itemId}/delete/x-photon-behavior/destructive",
      "#/paths/~1v1~1items~1{itemId}/delete/x-photon-behavior/idempotent",
      "#/paths/~1v1~1items~1{itemId}/delete/x-photon-behavior/openWorld",
      "#/paths/~1v1~1items~1{itemId}/get/x-photon-behavior",
      "#/paths/~1v1~1items~1{itemId}/post/x-photon-behavior/readOnlyHint",
      "#/paths/~1v1~1items~1{itemId}/post/x-photon-behavior/x-note",
    ]);
    const messages = problems.map((problem) => problem.message);
    expect(messages).toContain(
      'GET "/v1/items" does not declare "x-photon-behavior". Declare the boolean marks readOnly, destructive, idempotent, and openWorld (ADS-0009).',
    );
    expect(messages).toContain(
      'GET "/v1/items/{itemId}" does not set "destructive", "openWorld" in "x-photon-behavior". Set all four marks to true or false (ADS-0009).',
    );
    expect(messages).toContain(
      'DELETE "/v1/items/{itemId}" sets "x-photon-behavior.destructive" to "true". Set it to true or false (ADS-0009).',
    );
    expect(messages).toContain(
      'POST "/v1/items/{itemId}" declares "readOnlyHint" in "x-photon-behavior", which is not a behavior mark. The only keys are readOnly, destructive, idempotent, and openWorld (ADS-0009).',
    );
    expect(messages).toContain(
      'PATCH "/v1/items" declares "x-photon-behavior" as null. It must be an object with the boolean marks readOnly, destructive, idempotent, and openWorld (ADS-0009).',
    );
    expect(problems.every((problem) => problem.severity === "error")).toBe(true);
  });

  it("checks x-photon-mcp: an object whose only key is a boolean enabled, with no behavior marks", async () => {
    const problems = await lintAds0009({
      "/v1/items": {
        get: op("listItems", READ, { "x-photon-mcp": true }),
        post: op("createItem", ADD, { "x-photon-mcp": {} }),
        put: op("replaceItems", REPLACE, { "x-photon-mcp": { enabled: "yes" } }),
        patch: op("updateItems", UPDATE, {
          "x-photon-mcp": { enabled: true, readOnly: false, idempotentHint: true, tools: [] },
        }),
        delete: op("deleteItems", REMOVE, { "x-photon-mcp": { enabled: false } }),
      },
    });
    expect(problems.map((problem) => [problem.rule, problem.pointer])).toEqual([
      ["ads-0009-mcp-extension", "#/paths/~1v1~1items/get/x-photon-mcp"],
      ["ads-0009-mcp-extension", "#/paths/~1v1~1items/patch/x-photon-mcp/idempotentHint"],
      ["ads-0009-mcp-extension", "#/paths/~1v1~1items/patch/x-photon-mcp/readOnly"],
      ["ads-0009-mcp-extension", "#/paths/~1v1~1items/patch/x-photon-mcp/tools"],
      ["ads-0009-mcp-extension", "#/paths/~1v1~1items/post/x-photon-mcp"],
      ["ads-0009-mcp-extension", "#/paths/~1v1~1items/put/x-photon-mcp/enabled"],
    ]);
    const messages = problems.map((problem) => problem.message);
    expect(messages).toContain(
      'PATCH "/v1/items" declares the behavior mark "readOnly" in "x-photon-mcp". Behavior marks belong in "x-photon-behavior"; "x-photon-mcp" only says whether the MCP server offers the operation (ADS-0009).',
    );
    expect(messages).toContain(
      'PATCH "/v1/items" declares "tools" in "x-photon-mcp". The only key is "enabled" (ADS-0009).',
    );
    expect(messages).toContain(
      'POST "/v1/items" declares "x-photon-mcp" without "enabled". Set "enabled" to true or false (ADS-0009).',
    );
    expect(messages).toContain(
      'GET "/v1/items" declares "x-photon-mcp" as true. It must be an object whose only key is the boolean "enabled" (ADS-0009).',
    );
  });

  it("requires GET and HEAD to be read-only and idempotent, and rejects read-only destructive marks", async () => {
    const problems = await lintAds0009({
      "/v1/items": {
        get: op("listItems", behavior(false, false, false, false)),
        head: op("headItems", behavior(true, false, false, false)),
        post: op("searchItems", behavior(true, true, true, false)),
      },
      "/v1/items/{itemId}": {
        get: op("getItem", behavior("false", false, true, false)),
        put: op("replaceItem", behavior(true, false, true, false)),
      },
    });
    expect(problems.map((problem) => [problem.rule, problem.pointer])).toEqual([
      [
        "ads-0009-behavior-declared",
        "#/paths/~1v1~1items~1{itemId}/get/x-photon-behavior/readOnly",
      ],
      ["ads-0009-behavior-method", "#/paths/~1v1~1items/get/x-photon-behavior/idempotent"],
      ["ads-0009-behavior-method", "#/paths/~1v1~1items/get/x-photon-behavior/readOnly"],
      ["ads-0009-behavior-method", "#/paths/~1v1~1items/head/x-photon-behavior/idempotent"],
      ["ads-0009-behavior-method", "#/paths/~1v1~1items/post/x-photon-behavior/destructive"],
    ]);
    const messages = problems.map((problem) => problem.message);
    expect(messages).toContain(
      'GET "/v1/items" sets "readOnly: false". A GET is safe and idempotent (RFC 9110, ADS-0005), so set "readOnly: true" (ADS-0009).',
    );
    expect(messages).toContain(
      'POST "/v1/items" sets "readOnly: true" and "destructive: true". A read-only operation changes nothing, so set "destructive: false" (ADS-0009).',
    );
  });

  it("rejects idempotent: true on a POST or PATCH that declares Idempotency-Key", async () => {
    const problems = await lintAds0009(
      {
        "/v1/messages": {
          post: op("sendMessage", SEND, { parameters: [keyParam()] }),
          patch: op("updateMessages", REPLACE),
        },
        "/v1/messages/search": {
          post: op("searchMessages", READ),
        },
        "/v1/messages/{messageId}": {
          parameters: [
            { name: "messageId", in: "path", required: true, schema: { type: "string" } },
          ],
          post: op("resendMessage", IDEMPOTENT_SEND, { parameters: [keyParam("idempotency-key")] }),
          patch: op("updateMessage", { ...REPLACE, readOnly: "false" }),
          delete: op("deleteMessage", REMOVE, { parameters: [keyParam()] }),
        },
        "/v1/messages/{messageId}/reactions": {
          parameters: [
            { name: "messageId", in: "path", required: true, schema: { type: "string" } },
            keyParam(),
          ],
          post: op("addReaction", IDEMPOTENT_SEND),
        },
        "/v1/messages/{messageId}/cancel": {
          parameters: [
            { name: "messageId", in: "path", required: true, schema: { type: "string" } },
          ],
          post: op("cancelMessage", REPLACE),
        },
        "/v1/messages/{messageId}/labels": {
          parameters: [
            { name: "messageId", in: "path", required: true, schema: { type: "string" } },
          ],
          patch: op("updateLabels", REPLACE, {
            parameters: [{ $ref: "#/components/parameters/IdempotencyKey" }],
          }),
          post: op("addLabel", REPLACE, {
            parameters: [{ name: "Idempotency-Key", in: "query", schema: { type: "string" } }],
          }),
        },
      },
      { components: { parameters: { IdempotencyKey: keyParam() } } },
    );
    expect(pointers(problems, "ads-0009-behavior-method")).toEqual([
      "#/paths/~1v1~1messages~1{messageId}/post/x-photon-behavior/idempotent",
      "#/paths/~1v1~1messages~1{messageId}~1labels/patch/x-photon-behavior/idempotent",
      "#/paths/~1v1~1messages~1{messageId}~1reactions/post/x-photon-behavior/idempotent",
    ]);
    expect(problems.map((problem) => problem.message)).toContain(
      'POST "/v1/messages/{messageId}" sets "idempotent: true" and declares "Idempotency-Key". "idempotent" says that repeating the POST without a key has no further effect, and an operation that needs the key to be safe to retry is not idempotent (ADS-0003). Set "idempotent: false", or remove "Idempotency-Key" if repeating the POST without a key has no further effect (ADS-0009).',
    );
    expect(pointers(problems, "ads-0009-behavior-declared")).toEqual([
      "#/paths/~1v1~1messages~1{messageId}/patch/x-photon-behavior/readOnly",
    ]);
  });

  it("warns on a PUT, PATCH, or DELETE that is not destructive and a PUT or DELETE that is not idempotent", async () => {
    const problems = await lintAds0009({
      "/v1/items/{itemId}": {
        parameters: [{ name: "itemId", in: "path", required: true, schema: { type: "string" } }],
        put: op("replaceItem", behavior(false, true, false, false)),
        patch: op("updateItem", behavior(false, false, false, false)),
        delete: op("deleteItem", behavior(false, false, false, false)),
      },
      "/v1/items/{itemId}/draft": {
        put: op("replaceDraft", REPLACE),
        delete: op("deleteDraft", REMOVE),
        post: op("publishDraft", behavior(false, false, false, true)),
      },
    });
    expect(problems.map((problem) => [problem.rule, problem.severity, problem.pointer])).toEqual([
      [
        "ads-0009-behavior-review",
        "warn",
        "#/paths/~1v1~1items~1{itemId}/delete/x-photon-behavior/destructive",
      ],
      [
        "ads-0009-behavior-review",
        "warn",
        "#/paths/~1v1~1items~1{itemId}/delete/x-photon-behavior/idempotent",
      ],
      [
        "ads-0009-behavior-review",
        "warn",
        "#/paths/~1v1~1items~1{itemId}/patch/x-photon-behavior/destructive",
      ],
      [
        "ads-0009-behavior-review",
        "warn",
        "#/paths/~1v1~1items~1{itemId}/put/x-photon-behavior/idempotent",
      ],
    ]);
    expect(problems.map((problem) => problem.message)).toContain(
      'PATCH "/v1/items/{itemId}" sets "destructive: false", but a PATCH can overwrite existing values. Set "destructive: true", or add an ignore entry whose reason says why the operation only adds what the caller can remove (ADS-0009).',
    );
    expect(problems.map((problem) => problem.message)).toContain(
      'DELETE "/v1/items/{itemId}" sets "destructive: false", but a DELETE removes existing state. Set "destructive: true", or add an ignore entry whose reason says why the operation changes no stored state (ADS-0009).',
    );
    expect(problems.map((problem) => problem.message)).toContain(
      'PUT "/v1/items/{itemId}" sets "idempotent: false", but RFC 9110 defines PUT as idempotent. Set "idempotent: true", or add an ignore entry whose reason says why repeating it has a further effect (ADS-0009).',
    );
  });

  it("follows $ref path items and reports at the path that uses them", async () => {
    const problems = await lintAds0009(
      {
        "/v1/shared": { $ref: "#/components/pathItems/Shared" },
        "/v1/shared-with-local": {
          $ref: "#/components/pathItems/Shared",
          post: op("createLocal", IDEMPOTENT_SEND, { parameters: [keyParam()] }),
        },
      },
      {
        components: {
          pathItems: {
            Shared: {
              get: op("getShared", behavior(false, false, true, false)),
              delete: op("deleteShared"),
            },
          },
        },
      },
    );
    expect(problems.map((problem) => [problem.rule, problem.pointer])).toEqual([
      ["ads-0009-behavior-declared", "#/paths/~1v1~1shared"],
      ["ads-0009-behavior-declared", "#/paths/~1v1~1shared-with-local"],
      ["ads-0009-behavior-method", "#/paths/~1v1~1shared"],
      ["ads-0009-behavior-method", "#/paths/~1v1~1shared-with-local"],
      [
        "ads-0009-behavior-method",
        "#/paths/~1v1~1shared-with-local/post/x-photon-behavior/idempotent",
      ],
    ]);
  });

  it("does not check webhooks or callbacks, which describe requests Photon sends", async () => {
    const problems = await lintAds0009(
      {
        "/v1/subscriptions": {
          post: op("createSubscription", ADD, {
            callbacks: {
              messageReceived: {
                "{$request.body#/callbackUrl}": { post: op("deliverMessage") },
              },
            },
          }),
        },
      },
      { webhooks: { messageReceived: { post: op("messageReceived") } } },
    );
    expect(problems).toEqual([]);
  });

  it("skips operations marked x-photon-documented: false, which ADS-0012 surface verification reports", async () => {
    const configPath = await writeRedoclyConfig({
      "photon-ads/ads-0012-no-internal-paths": {
        severity: "error",
        allowUndocumentedInternal: true,
      },
      "photon-ads/ads-0012-surface-boundaries": {
        severity: "error",
        apiOrigins: ["https://api.example.com"],
      },
    });
    const stub = { security: [], "x-photon-documented": false };
    const specPath = await writeTempFile(
      "spec",
      stringifyYaml({
        openapi: "3.1.0",
        info: {
          title: "Test API",
          version: "1.0.0",
          description: "Unified verification document for ADS-0009.",
          license: { name: "Apache-2.0", url: "https://www.apache.org/licenses/LICENSE-2.0" },
        },
        servers: [{ url: "https://api.example.com" }],
        paths: {
          "/v1/items": { get: op("listItems"), post: stub },
          "/v1/internal/vendor/events": { post: stub },
        },
      }),
    );
    const { report } = runRedoclyLint(specPath, configPath);
    expect(
      report.problems
        .filter(
          (problem) =>
            problem.ruleId.startsWith("photon-ads/ads-0009-") ||
            problem.ruleId.startsWith("photon-ads/ads-0012-"),
        )
        .map((problem) => [problem.ruleId, problem.location?.[0]?.pointer])
        .sort(([a = "", b = ""], [c = "", d = ""]) => a.localeCompare(c) || b.localeCompare(d)),
    ).toEqual([
      ["photon-ads/ads-0009-behavior-declared", "#/paths/~1v1~1items/get"],
      ["photon-ads/ads-0012-surface-boundaries", "#/paths/~1v1~1items/post"],
    ]);
  });

  it("supports rule-level ignore entries by path and method on every ADS-0009 rule", async () => {
    const configPath = await writeRedoclyConfig({
      "photon-ads/ads-0009-behavior-declared": {
        severity: "error",
        ignore: [{ path: "/v1/legacy/", reason: "Legacy path pending marks" }],
      },
      "photon-ads/ads-0009-mcp-extension": {
        severity: "error",
        ignore: [{ path: "/v1/mcp", method: "GET", reason: "Old MCP flag shape" }],
      },
      "photon-ads/ads-0009-behavior-method": {
        severity: "error",
        ignore: [
          {
            path: "/v1/items/{itemId}",
            method: "patch",
            reason: "Keyed patch whose marks the owning service is changing",
          },
        ],
      },
      "photon-ads/ads-0009-behavior-review": {
        severity: "warn",
        ignore: [
          {
            path: "/v1/items/{itemId}",
            method: "delete",
            reason: "Stops a typing indicator; no stored state changes",
          },
        ],
      },
    });
    const problems = await lintAds0009(
      {
        "/v1/legacy": {
          get: op("listLegacy"),
          post: op("createLegacy"),
        },
        "/v1/mcp": {
          get: op("getMcp", READ, { "x-photon-mcp": { enabled: true, readOnlyHint: true } }),
          post: op("createMcp", ADD, { "x-photon-mcp": { enabled: true, readOnlyHint: false } }),
        },
        "/v1/items/{itemId}": {
          parameters: [{ name: "itemId", in: "path", required: true, schema: { type: "string" } }],
          patch: op("updateItem", REPLACE, { parameters: [keyParam()] }),
          post: op("touchItem", REPLACE, { parameters: [keyParam()] }),
          delete: op("deleteItem", behavior(false, false, true, false)),
          put: op("replaceItem", behavior(false, false, false, false)),
        },
      },
      {},
      configPath,
    );
    expect(problems.map((problem) => [problem.rule, problem.pointer])).toEqual([
      [
        "ads-0009-behavior-method",
        "#/paths/~1v1~1items~1{itemId}/post/x-photon-behavior/idempotent",
      ],
      [
        "ads-0009-behavior-review",
        "#/paths/~1v1~1items~1{itemId}/put/x-photon-behavior/destructive",
      ],
      [
        "ads-0009-behavior-review",
        "#/paths/~1v1~1items~1{itemId}/put/x-photon-behavior/idempotent",
      ],
      ["ads-0009-mcp-extension", "#/paths/~1v1~1mcp/post/x-photon-mcp/readOnlyHint"],
    ]);
  });
});

it("limits the ADS-0005 callback exception to bound redirect contracts and still checks replay", async () => {
  const headers = {
    Location: { required: true, schema: { type: "string" } },
    "Cache-Control": { required: true, schema: { type: "string", enum: ["no-store"] } },
  };
  const redirect = { description: "Return to browser", headers };
  const callback = {
    ...op("oauthCallback", IDEMPOTENT_SEND),
    parameters: [{ name: "state", in: "query", schema: { type: "string" } }],
    responses: { "302": redirect },
  };
  const cases = {
    "/v1/good/callback": { get: callback },
    "/v1/good/callback/railway": { get: callback },
    "/v1/good/extension/callback": {
      get: { ...callback, responses: { ...callback.responses, "x-owner": "integrations" } },
    },
    "/v1/extra/callback": {
      get: {
        ...callback,
        responses: { ...callback.responses, "303": redirect, "x-owner": "integrations" },
      },
    },
    "/v1/outbound/redirect": { get: callback },
    "/v1/head/callback": { head: callback },
    "/v1/unbound/callback": { get: { ...callback, parameters: [] } },
    "/v1/data/callback": {
      get: { ...callback, responses: { ...callback.responses, "200": { description: "data" } } },
    },
    "/v1/body/callback": {
      get: {
        ...callback,
        responses: { "302": { ...redirect, content: { "application/json": {} } } },
      },
    },
    "/v1/cache/callback": {
      get: {
        ...callback,
        responses: { "302": { ...redirect, headers: { Location: headers.Location } } },
      },
    },
    "/v1/location/callback": {
      get: {
        ...callback,
        responses: {
          "302": { ...redirect, headers: { "Cache-Control": headers["Cache-Control"] } },
        },
      },
    },
    "/v1/replay/callback": { get: { ...callback, "x-photon-behavior": SEND } },
  };
  const problems = await lintAds0009(cases);
  expect(
    problems
      .filter((p) => p.rule === "ads-0009-behavior-method")
      .map((p) => p.message.split('"')[1])
      .sort(),
  ).toEqual(
    Object.keys(cases)
      .filter((p) => !p.includes("/good/"))
      .sort(),
  );
});

it("combines schema-ref siblings on callback headers in OpenAPI 3.1", async () => {
  const withCache = (schema: unknown) => ({
    get: {
      ...op("callback", IDEMPOTENT_SEND),
      parameters: [{ name: "state", in: "query", schema: { type: "string" } }],
      responses: {
        "302": {
          description: "Return",
          headers: {
            Location: { required: true, schema: { type: "string" } },
            "Cache-Control": { required: true, schema },
          },
        },
      },
    },
  });
  const components = {
    schemas: { HeaderValue: { type: "string" }, PublicCache: { type: "string", enum: ["public"] } },
  };
  const withSibling = withCache({ $ref: "#/components/schemas/HeaderValue", enum: ["no-store"] });
  const paths = {
    "/v1/sibling/callback": withSibling,
    "/v1/const/callback": withCache({
      $ref: "#/components/schemas/HeaderValue",
      const: "no-store",
    }),
    "/v1/conflict/callback": withCache({
      $ref: "#/components/schemas/PublicCache",
      const: "no-store",
    }),
    "/v1/missing/callback": withCache({ $ref: "#/components/schemas/HeaderValue" }),
  };
  const errors = await lintAds0009(paths, { components });
  expect(errors.map((p) => p.message.split('"')[1]).sort()).toEqual([
    "/v1/conflict/callback",
    "/v1/missing/callback",
  ]);
  const legacy = await lintAds0009(
    { "/v1/sibling/callback": withSibling },
    { openapi: "3.0.3", components },
  );
  expect(legacy.map((p) => p.rule)).toEqual(["ads-0009-behavior-method"]);
});
