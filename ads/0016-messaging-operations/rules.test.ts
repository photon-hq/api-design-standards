import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";
import {
  ADS_0016_METADATA,
  MESSAGING_OPERATION_EXTENSION,
  MESSAGING_OPERATIONS,
  messagingOperationProblem,
} from "./rules.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const REDOCLY_BIN = resolve(REPO_ROOT, "node_modules/.bin/redocly");
const REDOCLY_CONFIG = resolve(REPO_ROOT, "redocly.yaml");
const PLUGIN_DIST = resolve(REPO_ROOT, "dist/src/redocly-plugin.js");

const VALUE_RULE = "ads-0016-messaging-operation-value";
const COMPLETE_RULE = "ads-0016-messaging-operation-complete";

interface RedoclyJsonProblem {
  ruleId: string;
  message: string;
  location?: Array<{ pointer?: string }>;
}

interface Ads0016Problem {
  readonly rule: string;
  readonly pointer: string | undefined;
  readonly message: string;
}

let tempDir: string;
let fileCounter = 0;

function runLint(specPath: string, configPath: string): Ads0016Problem[] {
  const result = spawnSync(
    REDOCLY_BIN,
    ["lint", specPath, "--config", configPath, "--format=json", "--max-problems=10000"],
    { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (!result.stdout?.trim()) {
    throw new Error(`Redocly failed without JSON output (exit ${result.status}): ${result.stderr}`);
  }
  const report = JSON.parse(result.stdout) as { problems: RedoclyJsonProblem[] };
  return report.problems
    .filter((problem) => problem.ruleId.startsWith("photon-ads/ads-0016-"))
    .map((problem) => ({
      rule: problem.ruleId.replace("photon-ads/", ""),
      pointer: problem.location?.[0]?.pointer,
      message: problem.message,
    }))
    .sort((a, b) => `${a.rule}${a.pointer}`.localeCompare(`${b.rule}${b.pointer}`));
}

async function writeTempFile(prefix: string, content: unknown): Promise<string> {
  fileCounter += 1;
  const path = join(tempDir, `${prefix}-${fileCounter}.yaml`);
  await writeFile(path, stringifyYaml(content), "utf8");
  return path;
}

async function lintAds0016(
  schemas: Record<string, unknown>,
  ruleOptions?: Record<string, unknown>,
  openapi = "3.1.0",
): Promise<Ads0016Problem[]> {
  const specPath = await writeTempFile("spec", {
    openapi,
    info: {
      title: "Test API",
      version: "1.0.0",
      description: "Test specification for ADS-0016.",
      license: { name: "Apache-2.0", url: "https://www.apache.org/licenses/LICENSE-2.0" },
    },
    servers: [{ url: "https://api.photon.codes" }],
    paths: {},
    components: { schemas },
  });
  if (!ruleOptions) {
    return runLint(specPath, REDOCLY_CONFIG);
  }
  const configPath = await writeTempFile("redocly", {
    plugins: [PLUGIN_DIST],
    extends: ["recommended", "photon-ads/recommended"],
    rules: { "security-defined": "off", "no-server-example.com": "off", ...ruleOptions },
  });
  return runLint(specPath, configPath);
}

function pointer(...segments: string[]): string {
  return `#/${segments.map((segment) => segment.replaceAll("~", "~0").replaceAll("/", "~1")).join("/")}`;
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

function content(type: string, operation?: unknown, extra: Record<string, unknown> = {}) {
  return {
    type: "object",
    ...(operation === undefined ? {} : { [MESSAGING_OPERATION_EXTENSION]: operation }),
    required: ["type"],
    properties: { type: { type: "string", const: type }, ...extra },
  };
}

const parts = { parts: { type: "array", minItems: 1, items: ref("SendContentPart") } };

function goodSchemas(): Record<string, unknown> {
  return {
    SendContent: {
      anyOf: [ref("SendTextContent"), ref("SendReactionContent"), ref("SendGroupContent")],
    },
    SendContentPart: { anyOf: [ref("SendTextContent"), ref("SendReactionContent")] },
    SendTextContent: content("text", "send"),
    SendReactionContent: content("reaction", "react"),
    SendGroupContent: content("group", "from_parts", parts),
  };
}

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "photon-ads-0016-"));
});

afterAll(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

describe("ADS-0016 unit helpers", () => {
  it("exposes metadata for both ADS-0016 rules", () => {
    expect(ADS_0016_METADATA.ads).toBe("0016");
    expect(ADS_0016_METADATA.folder).toBe("0016-messaging-operations");
    expect(ADS_0016_METADATA.rules.map((rule) => rule.name)).toEqual([VALUE_RULE, COMPLETE_RULE]);
    expect(ADS_0016_METADATA.rules.every((rule) => rule.severity === "error")).toBe(true);
  });

  it("defines the values of rule 2", () => {
    expect(MESSAGING_OPERATIONS).toEqual([
      "send",
      "react",
      "vote",
      "mark_read",
      "delete",
      "edit",
      "typing",
      "share_profile",
      "update_background",
      "from_parts",
    ]);
  });

  it("accepts every defined value on a content schema", () => {
    for (const value of MESSAGING_OPERATIONS) {
      const extra = value === "from_parts" ? parts : {};
      expect(
        messagingOperationProblem(content("example", value, extra), goodSchemas()),
      ).toBeUndefined();
    }
    expect(messagingOperationProblem(content("text"))).toBeUndefined();
  });

  it("rejects an undefined value, a union, a type read elsewhere, and from_parts without its own array parts", () => {
    expect(messagingOperationProblem(content("poll.vote", "poll_vote"))).toMatch(/does not define/);
    expect(messagingOperationProblem(content("text", 1))).toMatch(/does not define/);
    expect(
      messagingOperationProblem({ [MESSAGING_OPERATION_EXTENSION]: "send", anyOf: [ref("A")] }),
    ).toMatch(/not on a "oneOf" or "anyOf"/);
    for (const type of [
      { type: "string" },
      ref("TextType"),
      { allOf: [{ type: "string" }, { const: "text" }] },
    ]) {
      expect(
        messagingOperationProblem({
          type: "object",
          [MESSAGING_OPERATION_EXTENSION]: "send",
          properties: { type },
        }),
      ).toMatch(/own "type" property has no string "const"/);
    }
    const ownType = { properties: { type: { type: "string", const: "text" } } };
    for (const composed of [
      ref("SendTextContent"),
      { ...ref("TextContentBase"), ...ownType },
      { allOf: [ref("TextContentBase")], ...ownType },
    ]) {
      expect(
        messagingOperationProblem({ ...composed, [MESSAGING_OPERATION_EXTENSION]: "send" }),
      ).toMatch(/uses "(\$ref|allOf)" at its top/);
    }
    for (const extra of [
      {},
      { parts: { type: "string" } },
      { parts: ref("ContentParts") },
      { parts: { type: ["array"] } },
    ]) {
      expect(messagingOperationProblem(content("group", "from_parts", extra))).toMatch(
        /no "parts" property of type "array"/,
      );
    }
  });
});

describe("ADS-0016 composition and parts", () => {
  it("names the keyword a content schema composes with, and a union by what it is", () => {
    expect(
      messagingOperationProblem({
        ...content("attachment", "send"),
        oneOf: [{ required: ["url"] }, { required: ["fileId"] }],
      }),
    ).toMatch(/uses "oneOf" at its top/);
    expect(
      messagingOperationProblem({ [MESSAGING_OPERATION_EXTENSION]: "send", oneOf: [ref("A")] }),
    ).toMatch(/not on a "oneOf" or "anyOf"/);
  });

  it("requires the parts of grouped content to be a content union without from_parts", () => {
    const schemas = goodSchemas();
    for (const items of [{ type: "string" }, ref("SendTextContent"), ref("Missing")]) {
      expect(
        messagingOperationProblem(
          content("group", "from_parts", { parts: { type: "array", items } }),
          schemas,
        ),
      ).toMatch(/"items" of "parts" is not a content union/);
    }
    expect(
      messagingOperationProblem(
        content("group", "from_parts", {
          parts: { type: "array", items: { anyOf: [ref("SendTextContent")] } },
        }),
        schemas,
      ),
    ).toBeUndefined();
    schemas.SendContentPart = { anyOf: [ref("SendTextContent"), ref("SendGroupContent")] };
    expect(messagingOperationProblem(content("group", "from_parts", parts), schemas)).toMatch(
      /its part "SendGroupContent" declares "from_parts" too/,
    );
  });
});

describe("ADS-0016 lint", () => {
  it("accepts a complete content union", async () => {
    expect(await lintAds0016(goodSchemas())).toEqual([]);
  });

  it("ignores unions whose members declare no messaging operation", async () => {
    expect(
      await lintAds0016({
        Pet: { anyOf: [ref("Cat"), ref("Dog"), { type: "null" }] },
        Cat: content("cat"),
        Dog: content("dog"),
      }),
    ).toEqual([]);
  });

  it("reports a union that lists a union of content schemas", async () => {
    const schemas = goodSchemas();
    schemas.MaybeContent = { anyOf: [ref("SendContent"), { type: "null" }] };
    schemas.InlineMaybeContent = {
      oneOf: [{ anyOf: [ref("SendTextContent"), ref("SendReactionContent")] }, { type: "null" }],
    };
    const problems = await lintAds0016(schemas);
    expect(problems.map(({ rule, pointer }) => ({ rule, pointer }))).toEqual([
      {
        rule: COMPLETE_RULE,
        pointer: pointer("components", "schemas", "InlineMaybeContent", "oneOf"),
      },
      { rule: COMPLETE_RULE, pointer: pointer("components", "schemas", "MaybeContent", "anyOf") },
    ]);
    expect(problems[0]?.message).toContain("but member 0, member 1 are not");
    expect(problems[1]?.message).toContain('but "SendContent", member 1 are not');
  });

  it("reports each problem of the Bad example", async () => {
    const problems = await lintAds0016({
      SendContent: {
        [MESSAGING_OPERATION_EXTENSION]: "send",
        anyOf: [
          ref("SendTextContent"),
          ref("SendPollVoteContent"),
          ref("SendTypingContent"),
          ref("SendStickerContent"),
        ],
      },
      SendTextContent: content("text", "from_parts"),
      SendPollVoteContent: content("poll.vote", "poll_vote"),
      SendTypingContent: content("typing"),
      SendStickerContent: {
        [MESSAGING_OPERATION_EXTENSION]: "send",
        allOf: [ref("StickerContentBase")],
      },
      StickerContentBase: content("sticker"),
    });
    expect(problems.map(({ rule, pointer }) => ({ rule, pointer }))).toEqual([
      { rule: COMPLETE_RULE, pointer: pointer("components", "schemas", "SendContent", "anyOf") },
      ...["SendContent", "SendPollVoteContent", "SendStickerContent", "SendTextContent"].map(
        (name) => ({
          rule: VALUE_RULE,
          pointer: pointer("components", "schemas", name, MESSAGING_OPERATION_EXTENSION),
        }),
      ),
    ]);
    expect(problems[0]?.message).toContain('but "SendTypingContent" is not a "$ref"');
  });

  it("names every member that is not a $ref to a content schema that declares the extension", async () => {
    const schemas = goodSchemas();
    schemas.SendContent = {
      oneOf: [
        ref("SendTextContent"),
        ref("SendVoiceContent"),
        content("app", "send"),
        { type: "null" },
        { anyOf: [ref("SendTextContent")] },
        ref("TextAlias"),
      ],
    };
    schemas.SendVoiceContent = content("voice");
    schemas.TextAlias = ref("SendTextContent");
    const problems = await lintAds0016(schemas);
    expect(problems.map(({ rule, pointer }) => ({ rule, pointer }))).toEqual([
      { rule: COMPLETE_RULE, pointer: pointer("components", "schemas", "SendContent", "oneOf") },
      {
        rule: VALUE_RULE,
        pointer: pointer(
          "components",
          "schemas",
          "SendContent",
          "oneOf",
          "2",
          MESSAGING_OPERATION_EXTENSION,
        ),
      },
    ]);
    expect(problems[0]?.message).toContain(
      '"SendVoiceContent", member 2, member 3, member 4, "TextAlias" are not a "$ref"',
    );
  });

  it("reports the extension anywhere but the top of a component schema", async () => {
    const schemas = goodSchemas();
    schemas.SendContentPart = {
      anyOf: [
        ref("SendTextContent"),
        { ...ref("SendReactionContent"), [MESSAGING_OPERATION_EXTENSION]: "react" },
      ],
    };
    schemas.Envelope = {
      type: "object",
      properties: {
        example: content("text", "send"),
        items: { type: "array", items: content("text", "send") },
      },
      example: { [MESSAGING_OPERATION_EXTENSION]: "send" },
    };
    const problems = await lintAds0016(schemas);
    expect(problems.map(({ rule, pointer }) => ({ rule, pointer }))).toEqual([
      {
        rule: VALUE_RULE,
        pointer: pointer(
          "components",
          "schemas",
          "Envelope",
          "properties",
          "example",
          MESSAGING_OPERATION_EXTENSION,
        ),
      },
      {
        rule: VALUE_RULE,
        pointer: pointer(
          "components",
          "schemas",
          "Envelope",
          "properties",
          "items",
          "items",
          MESSAGING_OPERATION_EXTENSION,
        ),
      },
      {
        rule: VALUE_RULE,
        pointer: pointer(
          "components",
          "schemas",
          "SendContentPart",
          "anyOf",
          "1",
          MESSAGING_OPERATION_EXTENSION,
        ),
      },
    ]);
    expect(problems[0]?.message).toContain('inside "Envelope" at properties/example');
  });

  it("reports content schemas that declare different values for one content type", async () => {
    const schemas = goodSchemas();
    schemas.SendReactionPreview = content("reaction", "send");
    schemas.SendContent = {
      anyOf: [ref("SendTextContent"), ref("SendReactionContent"), ref("SendReactionPreview")],
    };
    const problems = await lintAds0016(schemas);
    expect(problems.map(({ rule, pointer }) => ({ rule, pointer }))).toEqual(
      ["SendReactionContent", "SendReactionPreview"].map((name) => ({
        rule: VALUE_RULE,
        pointer: pointer("components", "schemas", name, MESSAGING_OPERATION_EXTENSION),
      })),
    );
    expect(problems[0]?.message).toContain('but "SendReactionPreview" declares "send"');
  });

  it("reports content listed under both oneOf and anyOf", async () => {
    const schemas = goodSchemas();
    schemas.SendContent = {
      anyOf: [ref("SendTextContent")],
      oneOf: [ref("SendReactionContent")],
    };
    const problems = await lintAds0016(schemas);
    expect(problems.map(({ rule, pointer }) => ({ rule, pointer }))).toEqual([
      { rule: COMPLETE_RULE, pointer: pointer("components", "schemas", "SendContent") },
    ]);
    expect(problems[0]?.message).toContain('under both "oneOf" and "anyOf"');
  });

  it("skips OpenAPI 3.0 documents, which have no const", async () => {
    const schemas = goodSchemas();
    schemas.SendTextContent = content("text", "poll_vote");
    expect(await lintAds0016(schemas, undefined, "3.0.3")).toEqual([]);
  });

  it("honours ignore entries by schema", async () => {
    const problems = await lintAds0016(
      {
        ...goodSchemas(),
        LegacyContent: { anyOf: [ref("SendTextContent"), ref("OldContent")] },
        OldContent: content("old", "unsend"),
      },
      {
        [`photon-ads/${VALUE_RULE}`]: {
          severity: "error",
          ignore: [{ schema: "OldContent", reason: "Retired content kept for old clients." }],
        },
        [`photon-ads/${COMPLETE_RULE}`]: {
          severity: "error",
          ignore: [{ schema: "LegacyContent", reason: "Retired content kept for old clients." }],
        },
      },
    );
    expect(problems).toEqual([]);
  });
});
