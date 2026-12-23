---
title: "ADS-0016: Platform Capabilities"
sidebarTitle: "ADS-0016 · Platform Capabilities"
description: "How x-photon-platforms describes which messaging platforms support an operation, input choice, or received Message in one API version."
ads: "0016"
updated: "2026-12-16"
---

# ADS-0016: Platform Capabilities

- **Updated**: 2026-12-16

A client can read a sticker in a stored Message without being able to send one. Even when a platform accepts text, it might not accept text as part of a multipart Message. OpenAPI describes the values on the wire. `x-photon-platforms` answers a different question: which platforms support **this use** of a value, and under what conditions? This standard uses **MUST**, **MUST NOT**, **SHOULD**, and **MAY** as described in RFC 2119.

## References

- [OpenAPI 3.1.1, Schema Object](https://spec.openapis.org/oas/v3.1.1.html#schema-object) allows keywords next to `$ref`. The [Reference Object](https://spec.openapis.org/oas/v3.1.1.html#reference-object) does not allow arbitrary siblings.
- [ADS-0011](./ads-0011) reserves extensions for facts OpenAPI cannot express.
- [ADS-0013](./ads-0013) defines the API version selected by `Photon-Version`.

## Scope

This standard covers the public Users, Spaces, and Messages operations under `/v1/projects/{id}/users`, `/v1/projects/{id}/spaces`, and `/v1/projects/{id}/messages`, including their subpaths, and the received Message branches in that API version. The project parameter name does not matter. Calls, uploads, and other APIs do not acquire these requirements by referencing a User or a Space.

## Normative Rules

### 1. Publish a decision where it applies

A contract publishing platform support **MUST** use `x-photon-platforms` on the following boundaries present in the selected OpenAPI document:

| Boundary | Where to put the mark |
| --- | --- |
| Operation | On each covered Operation Object, including reads, counts, participant operations, and actions. |
| User address | On the `handle` property used to create or resolve a User. |
| Space change | On each writable Space PATCH property and each tagged choice of the new value, such as a preset or an image. A nullable wrapper is not another choice. |
| Message content | On each `oneOf` or `anyOf` alternative at the send, multipart item, and edit replacement uses, **including** alternatives supported nowhere. |
| Message options | On `parentMessageId`, platform option blocks, and choices that narrow their parent, such as `sendAs`, `richMessage`, and an attachment's `metadata.caption`. A platform-named block applies only to that platform. A block whose fields all follow the block's rules needs only the block mark. |
| Incoming Message | On the platform's Message schema with `status.const: received`, and separately on its `content` property. The platform key must match `platform.const`. The content map lists positive `contentType` rows, not every type in the reader. |

The contract **MAY** mark additional writable properties that differ by platform. Ordinary IDs and structural wrappers need no decision. A mark on a Schema Object that uses `$ref` **MUST** sit beside that `$ref` in OpenAPI 3.1 or later. Moving it to the shared target would change other uses. The extension **MUST NOT** appear on a Reference Object, a response, a path item, or as a document-wide list.

The wire schema **MUST** keep its original requirements, nullability, alternatives, discriminators, and response types. The contract **MUST NOT** add a request field, capability status, or second feature catalog to express these rules. Being able to read, create, send, receive, edit, and delete are separate decisions. Acceptance of a request does not guarantee delivery.

### 2. Use an exhaustive map

The extension **MUST** be a map keyed by exact values of the document's `Platform` enum. Membership in that enum alone grants nothing. A platform value **MUST** be one of:

- `true`: no additional restriction here;
- a nonblank string: the same, with a display note;
- a nonempty array of rules. Each rule is an object with one or more of the selectors below and an optional nonblank string `note`. A rule matches only when **all** its selectors match. Matching **any** rule suffices.

`false`, `null`, an empty array, and unknown keys are invalid. An omitted platform in a present map means **no** for this use. An empty map (`{}`) explicitly allows **no** public platforms. An absent required mark means **unknown**, not no. An unmarked structural wrapper adds no restriction.

| Selector | Value and scope |
| --- | --- |
| `spaceKind` | Public conversation kind: `direct`, `group`, or `thread`. |
| `lineType` | `shared` or `dedicated` for the acting or receiving line, not the peer. Missing line information does not imply dedicated. |
| `handleKind` | `phone` or `email` on the User address input. |
| `contentType` | The exact `type.const` at the relevant content use. A send option refers to the top-level send. A received content rule **MUST** specify a type from that platform's received content schema. |
| `targetContentType` | On Message PATCH or DELETE, the original **outbound** Message's content discriminator for that platform, not the replacement type or today's send permissions. A received-only type is not an edit or delete target. |
| `format` | The current text's format (`plain`, `markdown`, `xml`, or `html`). A multipart item's format is local to that item. |

Selectors are strings, not new HTTP fields. Publishers **MUST** use only selectors meaningful at the marked use. Consumers **MUST NOT** interpret notes or descriptions as predicates. A note can explain a limit or prerequisite, but authorization, assignment, consent, timing, composition, and delivery remain runtime checks.

### 3. Intersect complete rules along one path

Consumers **MUST** identify the operation or receive role and property or variant path before resolving local `$ref`s. Follow `allOf`, `oneOf`, and `anyOf`, retaining each use's own mark. Match alternatives by their unique string `type.const`, not by position or component name.

Start with the known context. At each boundary keep every compatible combination of one surviving context and one rule for the selected platform, preserving notes. Discard combinations that disagree on a selector. A positive child rule **MUST** be compatible with at least one complete parent combination. A child never widens its parent. For multipart content, the group must qualify and **each** item must qualify in its own content scope under the same conversation and line constraints.

No surviving path means no support, even if another mark is missing. If only incomplete paths survive, report that support is not documented for this API version. Otherwise show the supported combinations, including any remaining conditions and coverage gaps. Consumers **MUST NOT** turn a partially specified context into an unconditional yes.

### 4. Keep evidence and coverage version-specific

Publishers **MUST** verify support against the public behavior of the selected API version, with positive and negative cases. They **MUST** review new platforms, changed properties and variants before publication. For received content, compare the discriminator set with the previously reviewed set and test inclusion or deliberate exclusion of each new type: an old positive list silently omits it.

Consumers **MUST** use the selected version's document alone. Discover public platforms from positive marks and candidate values from the schemas, including explicitly unsupported values. A version that predates these marks has no documented coverage; consumers **SHOULD** say so instead of borrowing another version's answers or displaying an empty table.

## Examples

**Good:** The operation permits two pairs. The property narrows them to the dedicated group. The note explains a prerequisite without introducing a selector.

```yaml
paths:
  /v1/projects/{id}/spaces/{spaceId}:
    patch:
      operationId: updateSpace
      x-photon-platforms:
        imessage:
          - {spaceKind: direct, lineType: shared, note: The assigned peer must message first.}
          - {spaceKind: group, lineType: dedicated}
      requestBody:
        content:
          application/json:
            schema: {$ref: "#/components/schemas/UpdateSpaceRequest"}
components:
  schemas:
    UpdateSpaceRequest:
      properties:
        name:
          type: [string, "null"]
          x-photon-platforms:
            imessage: [{spaceKind: group}]
```

**Bad:** Neither operation rule permits this pair. Taking `shared` from the first and `group` from the second invents support.

```yaml
name:
  type: [string, "null"]
  x-photon-platforms:
    imessage: [{spaceKind: group, lineType: shared}]
```

**Good:** Two uses of the same text type have different support. The sticker stays in the wire union even where no platform accepts it.

```yaml
SendContent:
  anyOf:
    - $ref: "#/components/schemas/SendTextContent"
      x-photon-platforms: {imessage: true, sms: true}
    - $ref: "#/components/schemas/SendStickerContent"
      x-photon-platforms: {}
SendContentPart:
  anyOf:
    - $ref: "#/components/schemas/SendTextContent"
      x-photon-platforms:
        sms: [{format: plain, note: First part only.}]
```

**Bad:** The text rule list is empty and the sticker decision is missing.

```yaml
SendContent:
  anyOf:
    - $ref: "#/components/schemas/SendTextContent"
      x-photon-platforms: {sms: []}
    - $ref: "#/components/schemas/SendStickerContent"
```

**Good:** The received branch and its content make two decisions. The reader can include additional types for stored Messages; only the listed types qualify here. An incoming `message.update` does not authorize a send or edit.

```yaml
ReceivedTelegramMessage:
  x-photon-platforms:
    telegram: [{spaceKind: direct}, {spaceKind: group}]
  properties:
    platform: {const: telegram}
    status: {const: received}
    content:
      $ref: "#/components/schemas/TelegramMessageContent"
      x-photon-platforms:
        telegram:
          - {contentType: text}
          - {contentType: attachment}
          - {contentType: voice}
          - {contentType: group}
          - {contentType: message.update, note: Inbound edit linked to the original Message.}
```

## Lint Rules

Both rules run at `error` severity in `photon-ads/recommended`. `photon-ads/schemas` turns `photon-ads/ads-0016-platforms-valid` off, because a mark on a component schema can be placed only from the operation that uses the schema.

| Rule ID | Default Severity | What it enforces |
| --- | --- | --- |
| `photon-ads/ads-0016-platforms-valid` | `error` | Checks placement, map keys and values, selector scope, wire discriminators, and compatibility with parent rules. |
| `photon-ads/ads-0016-platforms-coverage` | `error` | Once a document publishes marks in scope, reports missing decisions on the boundaries in rule 1. Documents without any such marks remain valid. |

Lint checks one document at a time. It cannot verify runtime behavior, compare with a previous publication, or infer which new fields narrow their parent. Those decisions require producer review.

## Changelog

- **2026-12-11**: Defined `x-photon-platforms` for Users, Spaces, and Messages.
