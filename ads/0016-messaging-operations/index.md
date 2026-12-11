---
title: "ADS-0016: Messaging Operations"
sidebarTitle: "ADS-0016 · Messaging Operations"
description: "Each content schema a client sends as a Message declares x-photon-messaging-operation, its OpenTelemetry messaging operation: send for a message people read, or the action the Message takes, such as react or mark_read."
ads: "0016"
updated: "2026-12-11"
---

# ADS-0016: Messaging Operations

- **Updated**: 2026-12-11

A request that sends a Message carries content, and the content decides what the Message does. A text, an attachment, or a poll is a message that people read. A reaction, a poll vote, a read receipt, or a typing indicator is an action on another Message or on the Space, and the API stores it as a Message too. A client that counts messages, traces what it sends, or shows a conversation has to tell these apart, and the structure of the content does not tell them apart: a reply and a reaction both point at another Message. This standard defines the `x-photon-messaging-operation` OpenAPI extension, which states what a Message with each content does, the values it takes, and where it appears. It applies to OpenAPI 3.1 contracts, whose schemas state a content type with `const`. It is part of Photon API Design Standards and uses the keywords **MUST**, **MUST NOT**, **SHOULD**, and **MAY** as described in RFC 2119.

The name and the values come from OpenTelemetry. A messaging operation is what a call to a messaging system does, and the value of `x-photon-messaging-operation` is the `messaging.operation.name` of the Message. It is not an OpenAPI Operation Object, which is one HTTP method on one path, and it is not the `Operation` resource of [`ADS-0004`](./ads-0004). The value `delete` describes a Message whose content deletes another Message. It is unrelated to an operation that deletes a Message by its ID.

## References

- [OpenTelemetry Semantic Conventions for messaging spans](https://opentelemetry.io/docs/specs/semconv/messaging/messaging-spans/) name a messaging span after its operation and destination, and define `messaging.operation.name` as the system-specific name of the messaging operation. Their operation type `send` covers sending a message.
- [OpenAPI Specification 3.1.1, Section 4.8.10: Operation Object](https://spec.openapis.org/oas/v3.1.1.html#operation-object) describes a single API operation on a path.
- [ADS-0004: Long-Running Operations](./ads-0004) defines the `Operation` resource that tracks asynchronous work.
- [ADS-0011: Specification Extensions](./ads-0011) requires each Photon extension to start with `x-photon-`, to be named for what it describes, and to be defined in a standard.

## Normative Rules

### 1. Every content schema a client can send declares `x-photon-messaging-operation` where readers look

A content schema is a component under `components.schemas` for one kind of Message content. Its own `properties` has a `type` property with a string `const`, the content type, and it composes no other schema: it has no `$ref`, `allOf`, `oneOf` or `anyOf` at its top. A content union is a `oneOf` or `anyOf` that lists content schemas: the content that an operation accepts for a Message, and the parts of grouped content (rule 3).

A reader finds the operation of each content type in one step: it takes each member of a content union, follows that member's `$ref` to a component, and reads `x-photon-messaging-operation` and `properties.type.const` written there. It does not follow a second `$ref`, combine `allOf` members, open a second union, or read keywords written beside a `$ref`. The contract uses this one form, so every reader gets the same answer without resolving JSON Schema:

- The property that holds the content of a Message **MUST** be a content union, or one `$ref` to a content union with only annotations such as `description` beside it.
- A content union **MUST** use one of `oneOf` and `anyOf`, not both, and each of its members **MUST** be a `$ref` to a content schema. It lists no `null` and no other union, and no union lists a content union: a reader does not open a second union. Content that can be absent is left out of `required`.
- Each content schema **MUST** declare `x-photon-messaging-operation` at its top, beside `properties`, and **MUST** write the `const` of its `type` property in its own `properties`.
- The extension **MUST NOT** appear anywhere else: not on a union, not beside a `$ref`, and not on a schema inside a component.
- The value **MUST** be one of the strings in rule 2.
- Content schemas with the same content type **MUST** declare the same value.

The value is a fact about the content type, so every request with that content type gets the same value, and a reader can keep one table of operations by content type.

### 2. What each value means

| Value | A Message with this content |
| --- | --- |
| `send` | is a message for people to read, such as a text, an attachment, a voice note, a sticker, an app card, a location request, or a poll. |
| `react` | reacts to another Message. |
| `vote` | votes in a poll. |
| `mark_read` | marks Messages as read. |
| `delete` | deletes another Message. |
| `edit` | edits another Message. |
| `typing` | shows or hides that the sender is typing in the Space. |
| `share_profile` | shares the sender's profile with the Space. |
| `update_background` | changes the background of the Space. |
| `from_parts` | carries other content, and does what its parts do (rule 3). |

`send` is the only value that means a message for people to read. Every other value except `from_parts` is an action. `send` is the OpenTelemetry operation type for sending a message, and the action values are Photon's system-specific operation names.

### 3. Grouped content takes its operation from its parts

- `from_parts` **MUST** appear only on a content schema whose own `properties` has a `parts` property with `type: array` and `items` that is a content union, or one `$ref` to a content union (rule 1).
- A content schema in that union **MUST NOT** declare `from_parts`.
- A reader computes the operation of grouped content from its parts. It is `send` when any part is `send`, whatever the other parts are: the group carries a message for people to read, so counting it as one is never a guess. Otherwise, when every part has a known operation and all parts share it, it is that value. In every other case the operation is unknown (rule 4): the group has no parts, its parts have different values, or a part's operation is unknown.

### 4. Readers never read an unknown operation as `send`

A reader **MUST NOT** treat a Message as `send` when its content type declares no `x-photon-messaging-operation`, declares a value that the reader does not know, or is grouped content whose operation rule 3 leaves unknown. A value that rule 2 does not define is unknown to every reader. `send` is the value that counts a Message as a message for people to read, so a guess of `send` would count an action as a message. A reader that has to name the operation anyway, such as a telemetry span, uses `_OTHER`, as OpenTelemetry does for an HTTP method it does not know.

### 5. New values are added only by amending this standard

- A contract **MUST** use only the values that rule 2 defines.
- A new value is added only by amending this standard. Readers that follow rule 4 treat a value that they do not know as unknown, so a new value is backward compatible.
- A new content type that is an action takes the value of that action. It **MUST NOT** take `send` because its content looks like a message.

## Examples

### Content union

**Good**: every content schema in the union declares its operation, and the grouped content takes its operation from `parts`:

```yaml
components:
  schemas:
    SendContent:
      anyOf:
        - $ref: "#/components/schemas/SendTextContent"
        - $ref: "#/components/schemas/SendReactionContent"
        - $ref: "#/components/schemas/SendGroupContent"
    SendContentPart:
      anyOf:
        - $ref: "#/components/schemas/SendTextContent"
        - $ref: "#/components/schemas/SendReactionContent"
    SendTextContent:
      type: object
      x-photon-messaging-operation: send
      required: [type, text]
      properties:
        type:
          type: string
          const: text
        text:
          type: string
          minLength: 1
    SendReactionContent:
      type: object
      x-photon-messaging-operation: react
      required: [type, reaction]
      properties:
        type:
          type: string
          const: reaction
        reaction:
          type: string
          minLength: 1
    SendGroupContent:
      type: object
      x-photon-messaging-operation: from_parts
      required: [type, parts]
      properties:
        type:
          type: string
          const: group
        parts:
          type: array
          minItems: 1
          items:
            $ref: "#/components/schemas/SendContentPart"
```

A group of a text and a reaction is `send`, because one part is a message. A group of two reactions is `react`.

**Bad**: a content schema without the extension, a value that this standard does not define, the extension on the union, `from_parts` on content without `parts`, and content whose `type` is in another schema, where readers do not look:

```yaml
components:
  schemas:
    SendContent:
      x-photon-messaging-operation: send
      anyOf:
        - $ref: "#/components/schemas/SendTextContent"
        - $ref: "#/components/schemas/SendPollVoteContent"
        - $ref: "#/components/schemas/SendTypingContent"
        - $ref: "#/components/schemas/SendStickerContent"
    SendTextContent:
      type: object
      x-photon-messaging-operation: from_parts
      properties:
        type:
          type: string
          const: text
    SendPollVoteContent:
      type: object
      x-photon-messaging-operation: poll_vote
      properties:
        type:
          type: string
          const: poll.vote
    SendTypingContent:
      type: object
      properties:
        type:
          type: string
          const: typing
    SendStickerContent:
      x-photon-messaging-operation: send
      allOf:
        - $ref: "#/components/schemas/StickerContentBase"
    StickerContentBase:
      type: object
      properties:
        type:
          type: string
          const: sticker
```

## Lint Rules

The `@photon-hq/api-design-standards` Redocly plugin (`photon-ads`) enforces ADS-0016 with the following deterministic rules on OpenAPI 3.1 documents, and skips OpenAPI 3.0 documents, which have no `const`. They read the contract as one document, as readers do, so they run on a bundled contract. They check each schema under `components.schemas` and every subschema in it. Both rules accept rule-level `ignore` entries by `schema`.

| Rule ID | Default Severity | What it enforces |
| --- | --- | --- |
| `photon-ads/ads-0016-messaging-operation-value` | `error` | Rejects an `x-photon-messaging-operation` that is not a value of rule 2; that is inside a component rather than at its top; that is on a schema with `$ref`, `allOf`, `oneOf` or `anyOf` at its top, or whose own `type` property has no string `const`; or that differs from the value another content schema declares for the same content type. Rejects `from_parts` on a schema whose own `parts` property is not of type `array` with `items` that is a content union, or one `$ref` to it, whose members do not declare `from_parts`. |
| `photon-ads/ads-0016-messaging-operation-complete` | `error` | Rejects a `oneOf` or `anyOf` that lists a content schema declaring `x-photon-messaging-operation`, or a union of them, and also lists something other than a `$ref` to such a content schema. Rejects a schema that lists such content schemas under both `oneOf` and `anyOf`. |

Lint cannot tell which operation sends Messages or which property holds the content, so it checks a union only once one of its members is a content schema that declares the extension, or a union of them, and it does not check how an operation refers to its content union. It does not check schemas written in place under `paths` or `webhooks`, that the value describes what the content does, or what readers do (rule 4).

## Changelog

- **2026-12-11**: Approved and published as `ADS-0016`.
