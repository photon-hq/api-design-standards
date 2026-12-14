import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createLintHarness,
  type LintHarness,
  VALID_FIXTURE,
} from "../0013-api-versioning/test-helpers.js";
import { ADS_0016_METADATA, ads0016Rules } from "./rules.js";

const VALID = "ads-0016-platforms-valid";
const COVERAGE = "ads-0016-platforms-coverage";
const RULES = [VALID, COVERAGE];
const USERS = "/v1/projects/{projectId}/users";
const SPACES = "/v1/projects/{projectId}/spaces/{spaceId}";
const MESSAGES = "/v1/projects/{projectId}/messages";
const MESSAGE = `${MESSAGES}/{messageId}`;
const MARK = "x-photon-platforms";
const mark = (value: unknown) => ({ [MARK]: value });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: unknown) => ({ content: { "application/json": { schema } } });
const read = (schema: unknown) => ({
  ...mark({ future: true }),
  responses: { "200": { description: "OK", ...json(schema) } },
});
const write = (name: string, value: unknown = { future: true }) => ({
  ...mark(value),
  requestBody: json(ref(name)),
  responses: { "202": { description: "Accepted" } },
});
const tagged = (type: string) => ({ properties: { type: { const: type } } });
const pointer = (path: string, method: string) => `#/paths/${path.replaceAll("/", "~1")}/${method}`;

function doc(paths: Record<string, unknown>, schemas: Record<string, unknown> = {}) {
  return {
    openapi: "3.1.0",
    info: { title: "Messaging", version: "2026-07-01" },
    paths,
    components: {
      schemas: { Platform: { type: "string", enum: ["future", "other"] }, ...schemas },
    },
  };
}

function received(branch: Record<string, unknown>, content: Record<string, unknown>) {
  return {
    Message: {
      oneOf: [{ allOf: [ref("Incoming")] }, ref("Dispatched")],
    },
    Incoming: {
      ...branch,
      properties: {
        status: { const: "received" },
        platform: { const: "future" },
        content: { ...ref("Reader"), ...content },
      },
    },
    Dispatched: {
      properties: {
        status: { const: "dispatched" },
        platform: { const: "future" },
        content: { oneOf: [tagged("attachment"), tagged("text")] },
      },
    },
    Reader: { anyOf: [tagged("text"), tagged("message.update"), tagged("sticker")] },
  };
}

describe("ADS-0016 platform capabilities", () => {
  let harness: LintHarness;
  beforeAll(async () => {
    harness = await createLintHarness("ads-0016");
  });
  afterAll(async () => {
    await harness.cleanup();
  });

  const lint = (document: Record<string, unknown>, configPath?: string) =>
    harness.lintDoc(document, {
      rulesFilter: RULES,
      ...(configPath ? { configPath } : {}),
    });

  it("registers both rules as errors without requiring adoption on other APIs", () => {
    expect(ADS_0016_METADATA.rules.map((rule) => rule.name)).toEqual(RULES);
    expect(ADS_0016_METADATA.rules.every((rule) => rule.severity === "error")).toBe(true);
    expect(Object.keys(ads0016Rules)).toEqual(RULES);
    expect(harness.lintFile(VALID_FIXTURE, RULES)).toEqual([]);
  });

  it("leaves an older version unmarked and does not mistake payloads or property names for marks", async () => {
    const older = doc(
      {
        [USERS]: { post: { requestBody: json(ref("Input")) } },
        [MESSAGES]: { post: { requestBody: json(ref("Input")) } },
      },
      {
        Input: {
          properties: {
            [MARK]: { type: "string" },
            handle: {},
            content: { oneOf: [tagged("text"), tagged("group")] },
          },
          examples: [mark({ unknown: false })],
          default: mark(null),
          "x-photon-example": mark([]),
        },
      },
    );
    older.info.version = "2026-01-01";
    expect(await lint(older)).toEqual([]);
  });

  it("accepts new enum values, independent use-site decisions, nullable choices and complete rule pairs", async () => {
    const document = doc(
      {
        [USERS]: { post: write("Address") },
        [SPACES]: {
          patch: write("Change", {
            future: [
              { spaceKind: "direct", lineType: "shared", note: "After opt-in." },
              { spaceKind: "group", lineType: "dedicated" },
            ],
          }),
        },
        [MESSAGES]: { post: write("Send") },
        [MESSAGE]: {
          get: read({ allOf: [ref("Message")] }),
          patch: write("Edit", { future: [{ targetContentType: "attachment" }] }),
        },
        "/v1/projects/{projectId}/calls": { get: {} },
        "/v1/projects/{projectId}/usersBackup": { post: {} },
        "/v1/internal/messages": { post: {} },
      },
      {
        Address: { properties: { handle: mark({ future: [{ handleKind: "phone" }] }) } },
        Change: {
          properties: {
            name: { ...mark({ future: [{ spaceKind: "group" }] }), type: ["string", "null"] },
            background: { ...mark({ future: true }), anyOf: [ref("Background"), { type: "null" }] },
            id: { type: "string", readOnly: true },
          },
        },
        Background: {
          oneOf: [
            { ...tagged("image"), ...mark({ future: "Upload an image first." }) },
            { ...tagged("preset"), ...mark({}) },
          ],
        },
        Send: {
          allOf: [
            {
              properties: {
                senderId: { type: "string" },
                content: ref("Outbound"),
                parentMessageId: mark({ future: [{ contentType: "brand.new" }] }),
                future: { ...ref("Options"), ...mark({ future: true }) },
              },
            },
          ],
        },
        Options: { properties: { richMessage: mark({ future: [{ contentType: "text" }] }) } },
        Outbound: {
          anyOf: [
            { ...ref("Text"), ...mark({ future: [{ format: "plain" }] }) },
            { ...tagged("brand.new"), ...mark({ future: true }) },
            { ...ref("Group"), ...mark({ future: [{ contentType: "group" }] }) },
          ],
        },
        Text: { allOf: [{ properties: { type: { type: "string" } } }, tagged("text")] },
        Group: {
          properties: {
            type: { const: "group" },
            parts: { items: { oneOf: [{ ...ref("Text"), ...mark({}) }] } },
          },
        },
        Edit: {
          properties: { content: { anyOf: [{ ...ref("Text"), ...mark({ future: true }) }] } },
        },
        ...received(
          mark({ future: [{ spaceKind: "group" }] }),
          mark({
            future: [
              { contentType: "message.update", note: "Inbound edit." },
              { contentType: "text", format: "plain" },
            ],
          }),
        ),
      },
    );
    expect(await lint(document)).toEqual([]);
  });

  it("rejects unknown platforms, malformed marks, empty lists, invalid selectors and notes", async () => {
    const values = [
      { absent: true },
      false,
      null,
      [],
      { future: [] },
      { future: false },
      { future: "  " },
      { future: { spaceKind: "direct" } },
    ];
    const badRules = [
      "direct",
      {},
      { note: "Missing condition." },
      { spaceKind: "direct", note: 1 },
      { lineType: "dedicated", note: "  " },
      { spaceKind: "dm" },
      { lineType: ["shared"] },
      { status: "supported" },
      { handleKind: "phone" },
      { format: "html" },
      { contentType: "text" },
      { targetContentType: "text" },
    ];
    const paths = Object.fromEntries(
      values.map((value, index) => [`${MESSAGES}/action${index}`, { get: mark(value) }]),
    );
    const problems = await lint(doc({ ...paths, [MESSAGES]: { get: mark({ future: badRules }) } }));
    const locations = [
      ...Object.keys(paths).map((path) => `${pointer(path, "get")}/${MARK}`),
      ...badRules.map((_, index) => `${pointer(MESSAGES, "get")}/${MARK}/future/${index}`),
    ];
    expect(problems).toHaveLength(locations.length);
    for (const location of locations) {
      expect(problems).toContainEqual(
        expect.objectContaining({
          rule: VALID,
          pointer: expect.stringContaining(location),
        }),
      );
    }
  });

  it("rejects marks on non-schema references, shared targets and other unsupported locations", async () => {
    const document = doc(
      {
        [MESSAGES]: {
          ...mark({}),
          post: {
            ...mark({ future: true }),
            requestBody: { $ref: "#/components/requestBodies/Send", ...mark({}) },
            responses: { "202": { description: "Accepted", ...mark({}) } },
          },
        },
      },
      { Text: { ...tagged("text"), ...mark({ future: true }) } },
    );
    const problems = await lint({
      ...document,
      ...mark({}),
      components: {
        ...document.components,
        requestBodies: { Send: json({ properties: { content: { oneOf: [ref("Text")] } } }) },
      },
    });
    const post = pointer(MESSAGES, "post");
    expect(
      problems
        .filter((p) => p.rule === VALID)
        .map((p) => p.pointer)
        .sort(),
    ).toEqual(
      [
        `#/${MARK}`,
        pointer(MESSAGES, MARK),
        `${post}/requestBody/${MARK}`,
        `${post}/responses/202/${MARK}`,
        `#/components/schemas/Text/${MARK}`,
      ].sort(),
    );
    expect(problems.filter((p) => p.rule === COVERAGE)).toEqual([
      expect.objectContaining({
        pointer:
          "#/components/requestBodies/Send/content/application~1json/schema/properties/content/oneOf/0",
      }),
    ]);
  });

  it("detects adoption from a schema $ref sibling alone and requires OpenAPI 3.1 for that placement", async () => {
    const document = doc(
      { [MESSAGES]: { post: { requestBody: json(ref("Send")) } } },
      {
        Send: { properties: { content: ref("Outbound") } },
        Outbound: { oneOf: [{ ...ref("Text"), ...mark({}) }] },
        Text: tagged("text"),
      },
    );
    expect(await lint(document)).toEqual([
      expect.objectContaining({ rule: COVERAGE, pointer: pointer(MESSAGES, "post") }),
    ]);
    const problems = await lint({ ...document, openapi: "3.0.3" });
    expect(problems).toContainEqual(
      expect.objectContaining({ rule: VALID, message: expect.stringContaining("OpenAPI 3.1") }),
    );
  });

  it("intersects operation, group and part rules without carrying the group discriminator into each part", async () => {
    const problems = await lint(
      doc(
        { [MESSAGES]: { post: write("Send", { future: true, other: true }) } },
        {
          Send: { properties: { content: { ...ref("Types"), ...mark({ future: true }) } } },
          Types: {
            oneOf: [
              {
                ...ref("Group"),
                ...mark({ future: [{ contentType: "group", lineType: "shared" }] }),
              },
              { ...ref("Text"), ...mark({ other: true }) },
            ],
          },
          Group: { properties: { type: { const: "group" }, parts: { items: ref("Part") } } },
          Part: {
            oneOf: [
              {
                ...ref("Text"),
                ...mark({
                  future: [{ contentType: "text", format: "plain" }, { lineType: "dedicated" }],
                }),
              },
            ],
          },
          Text: tagged("text"),
        },
      ),
    );
    expect(problems.map((p) => p.pointer)).toEqual([
      `#/components/schemas/Part/oneOf/0/${MARK}/future/1`,
      `#/components/schemas/Types/oneOf/1/${MARK}/other`,
    ]);
    expect(problems.every((p) => p.rule === VALID && p.message.includes("No parent rule"))).toBe(
      true,
    );
  });

  it("accepts explicit empty maps as adoption but never lets a child widen them or recombine context pairs", async () => {
    const problems = await lint(
      doc(
        {
          [USERS]: { post: write("Address", {}) },
          [SPACES]: {
            patch: write("Change", {
              future: [
                { spaceKind: "direct", lineType: "shared" },
                { spaceKind: "group", lineType: "dedicated" },
              ],
            }),
          },
        },
        {
          Address: { properties: { handle: mark({ future: [{ handleKind: "email" }] }) } },
          Change: {
            properties: {
              avatar: mark({ future: [{ spaceKind: "group", lineType: "shared" }] }),
              name: mark({ other: true }),
              background: mark({ future: [{ spaceKind: "group" }] }),
            },
          },
        },
      ),
    );
    expect(problems.map((p) => p.pointer)).toEqual([
      `#/components/schemas/Address/properties/handle/${MARK}/future/0`,
      `#/components/schemas/Change/properties/avatar/${MARK}/future/0`,
      `#/components/schemas/Change/properties/name/${MARK}/other`,
    ]);
    expect(problems.every((p) => p.rule === VALID && p.message.includes("No parent rule"))).toBe(
      true,
    );
  });

  it("requires all operations and writable choices after adoption, including formerly unmarked variant sets", async () => {
    const problems = await lint(
      doc(
        {
          [USERS]: { post: { requestBody: json(ref("Address")) } },
          [SPACES]: { patch: write("Change") },
          [MESSAGES]: { post: write("Send") },
          [MESSAGE]: { patch: write("Edit"), get: read(ref("Page")) },
          [`${MESSAGES}/count`]: { get: {} },
        },
        {
          Address: { properties: { handle: { type: "string" } } },
          Change: {
            properties: {
              futureField: {},
              background: { ...mark({}), anyOf: [{ type: "null" }, ref("Background")] },
            },
          },
          Background: { oneOf: [tagged("image"), { ...tagged("preset"), ...mark({}) }] },
          Send: {
            properties: {
              content: ref("Outbound"),
              parentMessageId: {},
              future: { properties: { sendAs: {}, richMessage: {} } },
            },
          },
          Outbound: { anyOf: [ref("Group"), ref("Attachment"), tagged("brand.new")] },
          Group: {
            properties: { type: { const: "group" }, parts: { items: ref("Part") } },
          },
          Part: { anyOf: [ref("Attachment")] },
          Attachment: {
            properties: {
              type: { const: "attachment" },
              metadata: { properties: { caption: {} } },
            },
          },
          Edit: { properties: { content: { anyOf: [tagged("text")] } } },
          Page: { properties: { items: { items: ref("Message") } } },
          ...received({}, {}),
        },
      ),
    );
    expect(problems.every((p) => p.rule === COVERAGE)).toBe(true);
    expect(problems.map((p) => p.pointer).sort()).toEqual(
      [
        pointer(USERS, "post"),
        pointer(`${MESSAGES}/count`, "get"),
        ...[
          "Address/properties/handle",
          "Change/properties/futureField",
          "Background/oneOf/0",
          "Outbound/anyOf/0",
          "Outbound/anyOf/1",
          "Outbound/anyOf/2",
          "Part/anyOf/0",
          "Attachment/properties/metadata/properties/caption",
          "Send/properties/parentMessageId",
          "Send/properties/future",
          "Send/properties/future/properties/sendAs",
          "Send/properties/future/properties/richMessage",
          "Edit/properties/content/anyOf/0",
          "Incoming",
          "Incoming/properties/content",
        ].map((suffix) => `#/components/schemas/${suffix}`),
      ].sort(),
    );
  });

  it("rejects malformed discriminators, unavailable send options, and invalid receive and edit target types", async () => {
    const problems = await lint(
      doc(
        {
          [MESSAGES]: { post: write("Send") },
          [MESSAGE]: {
            get: read(ref("Message")),
            delete: mark({ future: [{ targetContentType: "message.update" }] }),
          },
        },
        {
          Send: {
            properties: {
              content: {
                anyOf: [
                  { ...tagged("text"), ...mark({ future: true }) },
                  { ...tagged("text"), ...mark({}) },
                  { properties: {}, ...mark({}) },
                  { ...tagged("sticker"), ...mark({}) },
                ],
              },
              parentMessageId: mark({
                future: [{ contentType: "sticker" }, { contentType: "absent" }],
              }),
              other: mark({ future: true }),
            },
          },
          ...received(
            mark({ future: true, other: true }),
            mark({ future: [{ contentType: "attachment" }, { lineType: "shared" }] }),
          ),
        },
      ),
    );
    expect(problems.every((p) => p.rule === VALID)).toBe(true);
    expect(problems.map((p) => p.pointer).sort()).toEqual(
      [
        `${pointer(MESSAGE, "delete")}/${MARK}/future/0/targetContentType`,
        `#/components/schemas/Incoming/${MARK}/other`,
        `#/components/schemas/Incoming/properties/content/${MARK}/future/0/contentType`,
        `#/components/schemas/Incoming/properties/content/${MARK}/future/1`,
        "#/components/schemas/Send/properties/content/anyOf/1",
        "#/components/schemas/Send/properties/content/anyOf/2",
        `#/components/schemas/Send/properties/other/${MARK}/future`,
        `#/components/schemas/Send/properties/parentMessageId/${MARK}/future/0`,
        `#/components/schemas/Send/properties/parentMessageId/${MARK}/future/1/contentType`,
      ].sort(),
    );
  });

  it("honors path and schema ignores per rule and treats a lone empty map as adoption", async () => {
    const config = await harness.writeConfig({
      [`photon-ads/${COVERAGE}`]: {
        severity: "error",
        ignore: [{ path: USERS, method: "get" }, { schema: "Address" }],
      },
    });
    const problems = await lint(
      doc(
        {
          [USERS]: { get: {}, post: write("Address", {}) },
          [MESSAGES]: { get: {} },
        },
        { Address: { properties: { handle: {} } } },
      ),
      config,
    );
    expect(problems).toEqual([
      expect.objectContaining({ rule: COVERAGE, pointer: pointer(MESSAGES, "get") }),
    ]);
  });

  it("combines allOf property declarations, keeping both later decisions and inherited constraints", async () => {
    const problems = await lint(
      doc(
        { [SPACES]: { patch: write("Change") } },
        {
          Base: {
            properties: {
              name: { type: "string" },
              avatar: mark({ future: [{ spaceKind: "group" }] }),
              background: { oneOf: [{ ...tagged("image"), ...mark({ future: true }) }] },
            },
          },
          Change: {
            allOf: [
              ref("Base"),
              {
                properties: {
                  name: mark({ future: true }),
                  avatar: mark({ future: [{ spaceKind: "direct" }] }),
                  background: mark({}),
                },
              },
            ],
          },
        },
      ),
    );
    expect(problems.map((p) => p.pointer)).toEqual([
      `#/components/schemas/Base/properties/background/oneOf/0/${MARK}/future`,
      `#/components/schemas/Change/allOf/1/properties/avatar/${MARK}/future/0`,
    ]);
    expect(problems.every((p) => p.rule === VALID && p.message.includes("No parent rule"))).toBe(
      true,
    );
  });

  it("retains the nullable option block's decision and checks its nested choices", async () => {
    const problems = await lint(
      doc(
        { [MESSAGES]: { post: write("Send") } },
        {
          Send: {
            properties: {
              content: { anyOf: [{ ...tagged("text"), ...mark({ future: true }) }] },
              future: {
                ...mark({ future: [{ lineType: "dedicated" }] }),
                anyOf: [ref("Options"), { type: "null" }],
              },
            },
          },
          Options: {
            properties: {
              richMessage: mark({ future: [{ contentType: "text", lineType: "shared" }] }),
              sendAs: {},
            },
          },
        },
      ),
    );
    expect(problems).toEqual([
      expect.objectContaining({
        rule: COVERAGE,
        pointer: "#/components/schemas/Options/properties/sendAs",
      }),
      expect.objectContaining({
        rule: VALID,
        pointer: `#/components/schemas/Options/properties/richMessage/${MARK}/future/0`,
        message: expect.stringContaining("No parent rule"),
      }),
    ]);
  });

  it("keeps the edit target separate from the replacement on the content property, variant and fields", async () => {
    const target = (type: string) => mark({ future: [{ targetContentType: type }] });
    const problems = await lint(
      doc(
        {
          [MESSAGE]: {
            get: read(ref("Message")),
            patch: write("Edit", {
              future: [{ targetContentType: "text" }, { targetContentType: "attachment" }],
            }),
          },
        },
        {
          ...received(mark({}), mark({})),
          Edit: {
            properties: {
              content: { ...ref("Replacement"), ...target("attachment") },
            },
          },
          Replacement: {
            anyOf: [
              { ...ref("Text"), ...target("attachment") },
              { ...tagged("other"), ...target("text") },
              { ...tagged("new"), ...target("missing") },
            ],
          },
          Text: { properties: { type: { const: "text" }, text: target("attachment") } },
        },
      ),
    );
    expect(problems).toEqual([
      expect.objectContaining({
        rule: VALID,
        pointer: `#/components/schemas/Replacement/anyOf/1/${MARK}/future/0`,
        message: expect.stringContaining("No parent rule"),
      }),
      expect.objectContaining({
        rule: VALID,
        pointer: `#/components/schemas/Replacement/anyOf/2/${MARK}/future/0/targetContentType`,
        message: expect.stringContaining("Invalid selector"),
      }),
    ]);
  });

  it("checks received branches exposed only through non-GET success responses", async () => {
    const input = (branch: Record<string, unknown>) =>
      doc(
        {
          [USERS]: { get: mark({ future: true }) },
          [MESSAGES]: {
            post: {
              ...mark({ other: true }),
              responses: {
                "200": { description: "Empty" },
                "202": { description: "Accepted", ...json(ref("Message")) },
              },
            },
          },
        },
        received(branch, mark({ future: [{ contentType: "text" }] })),
      );
    expect(await lint(input(mark({ future: true })))).toEqual([]);
    expect(await lint(input({}))).toEqual([
      expect.objectContaining({ rule: COVERAGE, pointer: "#/components/schemas/Incoming" }),
    ]);
  });

  it("checks both explicit and range success schemas even with a bodyless 200", async () => {
    const incoming = () => received({}, mark({})).Incoming;
    const problems = await lint(
      doc(
        {
          [MESSAGE]: {
            get: {
              ...mark({ future: true }),
              responses: {
                "200": { description: "Empty" },
                "202": { description: "Accepted", ...json(ref("Explicit")) },
                "2XX": { description: "Other success", ...json(ref("Range")) },
              },
            },
          },
        },
        { Explicit: incoming(), Range: incoming(), Reader: tagged("text") },
      ),
    );
    expect(problems.map((p) => [p.rule, p.pointer])).toEqual([
      [COVERAGE, "#/components/schemas/Explicit"],
      [COVERAGE, "#/components/schemas/Range"],
    ]);
  });

  it("retains Message wrapper fields and marks per path, without inheriting the page context", async () => {
    const wrapper = (platform: string) => ({
      ...ref("Shared"),
      ...mark({ [platform]: true }),
      properties: { platform: { const: platform } },
    });
    const problems = await lint(
      doc(
        {
          [MESSAGE]: {
            get: read(ref("Page")),
            delete: mark({
              future: [{ targetContentType: "attachment" }],
              other: [{ targetContentType: "attachment" }],
            }),
          },
        },
        {
          Page: {
            properties: { platform: { const: "other" }, items: { items: ref("Message") } },
          },
          Message: { anyOf: [wrapper("future"), wrapper("other")] },
          Shared: { oneOf: [ref("Incoming"), ref("Outgoing"), ref("Shared")] },
          Incoming: {
            properties: {
              status: { const: "received" },
              content: { ...tagged("text"), ...mark({}) },
            },
          },
          Outgoing: {
            properties: { status: { const: "dispatched" }, content: tagged("attachment") },
          },
        },
      ),
    );
    expect(problems).toEqual([]);
  });

  it("combines independent platform and lifecycle choices within one Message", async () => {
    const platform = (name: string) => ({
      ...mark({ [name]: true }),
      properties: { platform: { const: name } },
    });
    const problems = await lint(
      doc(
        {
          [MESSAGE]: {
            get: read(ref("Message")),
            delete: mark({
              future: [{ targetContentType: "attachment" }],
              other: [{ targetContentType: "attachment" }],
            }),
          },
        },
        {
          Message: {
            allOf: [
              { oneOf: [platform("future"), platform("other")] },
              { anyOf: [ref("Incoming"), ref("Outgoing")] },
            ],
          },
          Incoming: {
            properties: {
              status: { const: "received" },
              content: {
                ...tagged("text"),
                ...mark({ future: [{ contentType: "text" }], other: [{ contentType: "text" }] }),
              },
            },
          },
          Outgoing: {
            properties: { status: { const: "dispatched" }, content: tagged("attachment") },
          },
        },
      ),
    );
    expect(problems).toEqual([]);
  });

  it("intersects request choices from different allOf members without mixing siblings", async () => {
    const problems = await lint(
      doc(
        { [SPACES]: { patch: write("Change") } },
        {
          Change: {
            allOf: [
              {
                anyOf: [
                  { ...mark({ future: [{ lineType: "shared", spaceKind: "direct" }] }) },
                  { ...mark({ future: [{ lineType: "dedicated", spaceKind: "group" }] }) },
                ],
              },
              {
                anyOf: [
                  {
                    properties: {
                      name: mark({ future: [{ lineType: "shared", spaceKind: "group" }] }),
                      avatar: mark({ future: [{ lineType: "dedicated", spaceKind: "group" }] }),
                    },
                  },
                ],
              },
            ],
          },
        },
      ),
    );
    expect(problems).toEqual([
      expect.objectContaining({
        rule: VALID,
        pointer: `#/components/schemas/Change/allOf/1/anyOf/0/properties/name/${MARK}/future/0`,
        message: expect.stringContaining("No parent rule"),
      }),
    ]);
  });

  it("reports when the object variant budget cannot cover the request", async () => {
    const problems = await lint(
      doc(
        { [USERS]: { post: write("Address") } },
        {
          Address: {
            allOf: Array.from({ length: 16 }, (_, index) => ({
              oneOf: [true, false].map((value) => ({
                properties: { [`flag${index}`]: { const: value } },
              })),
            })),
          },
        },
      ),
    );
    expect(problems).toEqual([
      expect.objectContaining({ rule: VALID, message: expect.stringContaining("256") }),
    ]);
  });

  it("checks direct and nullable tagged content without granting edits on received-only types", async () => {
    const message = received(mark({ future: true }), mark({ future: [{ contentType: "text" }] }));
    const problems = await lint(
      doc(
        {
          [MESSAGE]: {
            get: read(ref("Message")),
            delete: mark({
              future: [{ targetContentType: "attachment" }, { targetContentType: "text" }],
            }),
          },
        },
        {
          ...message,
          Reader: { anyOf: [ref("Text"), { type: "null" }] },
          Text: tagged("text"),
          Dispatched: {
            properties: { ...message.Dispatched.properties, content: tagged("attachment") },
          },
        },
      ),
    );
    expect(problems).toEqual([
      expect.objectContaining({
        rule: VALID,
        pointer: `${pointer(MESSAGE, "delete")}/${MARK}/future/1/targetContentType`,
      }),
    ]);
  });

  it("walks request alternatives with their own contexts and shared properties", async () => {
    const problems = await lint(
      doc(
        {
          [MESSAGES]: {
            post: write("Request", { future: true, other: true }),
          },
        },
        {
          Request: {
            properties: { senderId: { type: "string" } },
            oneOf: [
              { ...ref("Send"), ...mark({ future: true }) },
              { anyOf: [{ ...ref("OtherSend"), ...mark({ other: true }) }] },
            ],
          },
          Send: {
            properties: {
              content: {
                oneOf: [tagged("text"), { ...tagged("voice"), ...mark({ other: true }) }],
              },
            },
          },
          OtherSend: {
            properties: {
              content: { anyOf: [{ ...tagged("voice"), ...mark({ other: true }) }] },
              parentMessageId: mark({ other: [{ contentType: "voice" }] }),
            },
          },
        },
      ),
    );
    expect(problems).toEqual([
      expect.objectContaining({
        rule: COVERAGE,
        pointer: "#/components/schemas/Send/properties/content/oneOf/0",
      }),
      expect.objectContaining({
        rule: VALID,
        pointer: `#/components/schemas/Send/properties/content/oneOf/1/${MARK}/other`,
        message: expect.stringContaining("No parent rule"),
      }),
    ]);
  });

  it("allows unreported platform branches and their nested options to remain unmarked", async () => {
    const input = doc(
      {
        [MESSAGES]: {
          post: write("Send", {}),
          get: { ...read(ref("Message")), ...mark({ other: true }) },
        },
        [SPACES]: { patch: write("Change", {}) },
      },
      {
        ...received({}, {}),
        Send: {
          properties: {
            content: { anyOf: [{ ...tagged("sticker"), ...mark({}) }] },
            parentMessageId: mark({}),
            future: ref("Options"),
            other: mark({}),
          },
        },
        Options: { properties: { richMessage: {}, sendAs: {} } },
        Change: { properties: { name: mark({}) } },
      },
    );
    expect(await lint(input)).toEqual([]);
  });

  it("requires both received marks, the option block and nested choices for a read-only reporter", async () => {
    for (const decision of ["Stored identities.", [{ lineType: "shared" }]]) {
      const problems = await lint(
        doc(
          {
            [MESSAGES]: {
              post: write("Send", {}),
              get: { ...read(ref("Message")), ...mark({ other: true }) },
            },
            [USERS]: { get: mark({ future: decision }) },
          },
          {
            ...received({}, {}),
            Send: { properties: { future: { anyOf: [ref("Options"), { type: "null" }] } } },
            Options: { properties: { richMessage: {}, sendAs: {} } },
          },
        ),
      );
      expect(problems.every((p) => p.rule === COVERAGE)).toBe(true);
      expect(problems.map((p) => p.pointer).sort()).toEqual([
        "#/components/schemas/Incoming",
        "#/components/schemas/Incoming/properties/content",
        "#/components/schemas/Options/properties/richMessage",
        "#/components/schemas/Options/properties/sendAs",
        "#/components/schemas/Send/properties/future",
      ]);
    }
  });

  it("still requires every shared decision when no reporter permits the operation", async () => {
    const problems = await lint(
      doc(
        {
          [MESSAGES]: {
            post: write("Send", {}),
            get: { ...read(ref("Message")), ...mark({ other: true }) },
          },
          [MESSAGE]: { patch: write("Edit", {}) },
          [SPACES]: { patch: write("Change", {}) },
          [USERS]: { post: write("Address", {}) },
        },
        {
          ...received({}, {}),
          Change: { properties: { background: { oneOf: [tagged("preset")] } } },
          Address: { properties: { handle: {} } },
          Send: {
            properties: {
              content: { anyOf: [ref("Group"), ref("Attachment")] },
              parentMessageId: {},
              future: { properties: { richMessage: {}, sendAs: {} } },
            },
          },
          Group: { properties: { type: { const: "group" }, parts: { items: ref("Part") } } },
          Part: { anyOf: [tagged("text")] },
          Attachment: {
            properties: {
              type: { const: "attachment" },
              metadata: { properties: { caption: {} } },
            },
          },
          Edit: { properties: { content: { anyOf: [tagged("text")] } } },
        },
      ),
    );
    expect(problems.every((p) => p.rule === COVERAGE)).toBe(true);
    expect(problems.map((p) => p.pointer).sort()).toEqual([
      "#/components/schemas/Address/properties/handle",
      "#/components/schemas/Attachment/properties/metadata/properties/caption",
      "#/components/schemas/Change/properties/background",
      "#/components/schemas/Change/properties/background/oneOf/0",
      "#/components/schemas/Edit/properties/content/anyOf/0",
      "#/components/schemas/Part/anyOf/0",
      "#/components/schemas/Send/properties/content/anyOf/0",
      "#/components/schemas/Send/properties/content/anyOf/1",
      "#/components/schemas/Send/properties/parentMessageId",
    ]);
  });

  it("does not let a received mark or option introduce a platform absent from operation decisions", async () => {
    const problems = await lint(
      doc(
        {
          [MESSAGES]: {
            get: { ...read(ref("Message")), ...mark({ other: true }) },
            post: write("Send", { other: true }),
          },
        },
        {
          ...received(mark({ future: true }), mark({ future: [{ contentType: "text" }] })),
          Send: { properties: { future: { properties: { richMessage: mark({ future: true }) } } } },
        },
      ),
    );
    expect(
      problems.every((p) => p.rule === VALID && p.message.includes("No covered operation reports")),
    ).toBe(true);
    expect(problems.map((p) => p.pointer).sort()).toEqual([
      `#/components/schemas/Incoming/properties/content/${MARK}/future/0`,
      `#/components/schemas/Incoming/${MARK}/future`,
      `#/components/schemas/Send/properties/future/properties/richMessage/${MARK}/future`,
    ]);
  });

  it("does not treat malformed or unrelated operation entries as reports", async () => {
    const problems = await lint(
      doc(
        {
          [MESSAGE]: { get: { ...read(ref("Message")), ...mark({ other: true }) } },
          [USERS]: { get: mark({ future: [{ status: "yes" }] }) },
          "/v1/projects/{projectId}/calls": { get: mark({ future: true }) },
        },
        received({}, {}),
      ),
    );
    expect(problems.every((p) => p.rule === VALID)).toBe(true);
    expect(problems.map((p) => p.pointer).sort()).toEqual([
      `${pointer("/v1/projects/{projectId}/calls", "get")}/${MARK}`,
      `${pointer(USERS, "get")}/${MARK}/future/0/status`,
    ]);
  });

  it("does not accept a publication made entirely of empty maps as a platform report", async () => {
    const problems = await lint(doc({ [USERS]: { get: mark({}) }, [MESSAGES]: { get: mark({}) } }));
    expect(problems).toEqual([
      expect.objectContaining({
        rule: COVERAGE,
        message: expect.stringContaining("Omit x-photon-platforms"),
      }),
    ]);
  });
});
