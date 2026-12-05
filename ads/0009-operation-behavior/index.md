---
title: "ADS-0009: Operation Behavior Marks"
sidebarTitle: "ADS-0009 · Operation Behavior"
description: "Every operation declares x-photon-behavior with readOnly, destructive, idempotent and openWorld, which map one to one to MCP tool annotations, so clients know how careful to be."
ads: "0009"
status: "Draft"
updated: "2026-12-04"
---

# ADS-0009: Operation Behavior Marks

- **Status**: Draft
- **Updated**: 2026-12-04

Clients read the behavior marks of an operation to decide how careful to be. A CLI decides whether to ask a person to confirm before it runs the operation. A client decides whether to retry it automatically. The MCP server decides which tool annotations to publish. A mark that calls an operation safer than it is removes a confirmation, so every operation declares its marks, and every value is checked. This standard defines the `x-photon-behavior` OpenAPI extension, what each mark means, and how the marks are checked. It is part of Photon API Design Standards and uses the keywords **MUST**, **MUST NOT**, **SHOULD**, and **MAY** as described in RFC 2119.

## References

- [Model Context Protocol specification (2026-07-28), `ToolAnnotations`](https://modelcontextprotocol.io/specification/2026-07-28/schema#toolannotations) defines the tool annotations `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint`. Their defaults are `false`, `true`, `false`, and `true`. `destructiveHint` and `idempotentHint` are meaningful only when `readOnlyHint` is `false`. `destructiveHint: true` means that the tool "may perform destructive updates to its environment", and `false` means that it "performs only additive updates".
- [OpenAI: Define tools](https://developers.openai.com/plugins/plan/tools) sets `destructiveHint` to `true` when a tool "can cause irreversible or difficult to reverse outcomes". OpenAI's [ChatGPT app submission checks](https://github.com/openai/plugins/blob/main/plugins/openai-developers/skills/chatgpt-app-submission/SKILL.md) set it to `true` when a tool "can delete, overwrite, send irreversible messages or transactions, revoke access, or perform destructive admin actions".
- [Anthropic: Connector review criteria](https://claude.com/docs/connectors/building/review-criteria) asks for `destructiveHint: true` on tools that modify or delete data, and says that Claude can use the hints to decide when to ask the user for confirmation.
- [RFC 9110, Section 9.2.1: Safe Methods](https://www.rfc-editor.org/rfc/rfc9110#section-9.2.1) defines `GET`, `HEAD`, `OPTIONS`, and `TRACE` as safe: the client does not request, and does not expect, any state change on the server.
- [RFC 9110, Section 9.2.2: Idempotent Methods](https://www.rfc-editor.org/rfc/rfc9110#section-9.2.2) defines `PUT`, `DELETE`, and the safe methods as idempotent. A client should not retry a request with a non-idempotent method automatically unless it knows that the request is idempotent.
- [ADS-0003: Idempotency-Key](./ads-0003) defines the `Idempotency-Key` header that makes a `POST` or `PATCH` safe to retry.
- [ADS-0005: Standard Resource Methods and Lifecycle](./ads-0005) requires `GET` and `HEAD` operations to be safe and free of side effects.

## Normative Rules

### 1. Every operation declares `x-photon-behavior`

Every operation under `paths` **MUST** declare the `x-photon-behavior` extension.

- The value **MUST** be an object with four keys: `readOnly`, `destructive`, `idempotent`, and `openWorld`.
- Each mark **MUST** be `true` or `false`. No mark is optional.
- The object **MUST NOT** have other keys.

Operations under `webhooks` and `callbacks` describe requests that Photon sends, not requests that a client sends. They are out of scope.

### 2. What each mark means

Each mark maps one to one to the MCP tool annotation with the same meaning.

| Mark | MCP tool annotation | When `true` |
| --- | --- | --- |
| `readOnly` | `readOnlyHint` | The operation changes nothing. |
| `destructive` | `destructiveHint` | The operation can do more than add: it can overwrite or remove existing state, or have an effect that the caller cannot undo. |
| `idempotent` | `idempotentHint` | A repeated call with the same arguments has no further effect. |
| `openWorld` | `openWorldHint` | The operation reaches a person or a system outside Photon. |

#### `readOnly`

- `readOnly: true` means that the operation changes nothing. It creates, modifies, or deletes nothing. It mints, rotates, or revokes no credential. It causes no effect outside Photon.
- Passive logging and metrics are not changes. This is the same line that ADS-0005 draws for a safe `GET`.

#### `destructive`

- `destructive: true` means that the operation can do more than add. It can overwrite or remove existing state, or have an effect that the caller cannot undo through the API. Examples are updating or deleting a resource, releasing a phone number, revoking a key, sending a message, and charging a payment method.
- `destructive: false` means that the operation only adds, such as creating a resource, and the caller can remove what it added through the API.
- An update is destructive even when the caller can set the old values again, because it overwrites them. A deletion is destructive even when the API can restore what it deleted. This follows the MCP specification, where `destructiveHint: false` means that the tool "performs only additive updates", and OpenAI's app submission checks, which mark a tool that can delete or overwrite as destructive.
- An operation that sends a message, an email, or a one-time code to a person is destructive, because nothing can recall a delivered message. An operation that moves money or changes what a customer pays is destructive for the same reason. A sent message or a payment adds a record, but its effect cannot be undone. The connector reviews of OpenAI and Anthropic also treat sending a message as destructive, and Anthropic says that Claude can use the annotation to decide when to ask the user for confirmation.
- An operation that changes the plan of a project is destructive. A downgrade permanently releases the lines and email domains above the allowance of the new plan, and a later upgrade does not restore them.
- `destructive` is meaningful only when `readOnly` is `false`. A read-only operation **MUST** set `destructive: false`.

#### `idempotent`

- `idempotent: true` means that a repeated call with the same arguments has no further effect. When the operation takes an `Idempotency-Key` (ADS-0003), the repeated call also sends the same key.
- A read-only operation **SHOULD** set `idempotent: true`.

#### `openWorld`

- `openWorld: true` means that the operation reaches a person or a system outside Photon. Examples are sending a message, an email, or a one-time code, and calling the webhook of a customer.
- `openWorld: false` means that the operation acts only inside Photon.

### 3. Readers assume the cautious defaults

When a reader finds no `x-photon-behavior` on an operation, or finds a mark that is missing or is not a boolean, it **MUST** assume the cautious MCP default for each mark that it cannot read:

```yaml
x-photon-behavior:
  readOnly: false
  destructive: true
  idempotent: false
  openWorld: true
```

### 4. Marks agree with the HTTP method

- A `GET` or `HEAD` operation **MUST** set `readOnly: true` and `idempotent: true`. RFC 9110 defines these methods as safe and idempotent, and ADS-0005 requires them to be free of side effects.
- An operation with `readOnly: true` **MUST NOT** set `destructive: true`.
- A `POST` or `PATCH` operation that changes something (`readOnly: false`) and sets `idempotent: true` **MUST** declare the `Idempotency-Key` header (ADS-0003). Otherwise the service **MUST** record why the effect is idempotent, as a lint `ignore` entry with a reason. An example is a merge `PATCH` that only sets fields to the given values.
- A read-only `POST`, such as a search or a preview, is idempotent without a key.
- A `PUT`, `PATCH`, or `DELETE` operation that changes something **SHOULD** set `destructive: true`, because it can overwrite or remove existing state.
- A `PUT` or `DELETE` operation **SHOULD** set `idempotent: true`, because RFC 9110 defines these methods as idempotent.

The lint reports the last two items as warnings, for the code owners to review. An operation that only adds something the caller can remove through the API, such as a `PATCH` that only appends an item the caller can delete, or a `DELETE` that changes no stored state, such as one that stops a typing indicator, records why in an `ignore` entry.

### 5. `x-photon-mcp` only says whether the MCP server offers the operation

- `x-photon-mcp` **MUST** be an object whose only key is `enabled`, a boolean.
- A behavior mark **MUST NOT** appear in `x-photon-mcp`. Marks belong in `x-photon-behavior`.
- `x-photon-mcp: { enabled: false }` keeps the operation out of the MCP server. The operation keeps its `x-photon-behavior` for every other reader, such as the CLI.

### 6. How every value is checked

Lint compares each mark with the HTTP method, but it cannot see what the handler does. The snapshot, the review, and the tests check the rest:

- The lint rules for this standard check that every operation declares its marks, and that the marks agree with the HTTP method.
- Each service **MUST** commit a snapshot of the marks that it publishes for every operation. A test **MUST** fail when the published marks differ from the snapshot, so that every change of a mark shows in review.
- The code owners of the service **MUST** review every mark. The pull request that adds or changes a mark **MUST** say what each value is for.
- A value that removes a confirmation **MUST** have a written reason in that pull request. These values are less cautious than the MCP defaults: `readOnly: true` on any method other than `GET` or `HEAD`, `destructive: false`, `idempotent: true` on a `POST` or `PATCH`, and `openWorld: false`.
- A write-spy test **MUST** show that an operation marked `readOnly: true` writes nothing. The test watches the data store and the outbound calls during the request.
- A replay test **MUST** show that a repeated call to an operation marked `idempotent: true` has no further effect. When the operation takes an `Idempotency-Key`, the test repeats the call with the same key.

## Examples

### Marks for common operations

**Good**: marks that agree with the method and with what each operation does:

```yaml
paths:
  /v1/projects/{projectId}/webhooks:
    get:
      operationId: listWebhooks
      x-photon-behavior:
        readOnly: true
        destructive: false
        idempotent: true
        openWorld: false
      responses:
        "200":
          description: Webhooks of the project.
    post:
      operationId: createWebhook
      x-photon-behavior:
        readOnly: false
        destructive: false
        idempotent: false
        openWorld: false
      responses:
        "201":
          description: Webhook created.
  /v1/projects/{projectId}/webhooks/{webhookId}:
    delete:
      operationId: deleteWebhook
      x-photon-behavior:
        readOnly: false
        destructive: true
        idempotent: true
        openWorld: false
      responses:
        "204":
          description: Webhook deleted.
  /v1/projects/{projectId}/messages:
    post:
      operationId: sendMessage
      parameters:
        - $ref: "#/components/parameters/IdempotencyKey"
      x-photon-behavior:
        readOnly: false
        destructive: true
        idempotent: true
        openWorld: true
      responses:
        "201":
          description: Message sent.
  /v1/projects/{projectId}/plan-changes:
    post:
      operationId: startPlanChange
      x-photon-behavior:
        readOnly: false
        destructive: true
        idempotent: false
        openWorld: false
      x-photon-mcp:
        enabled: false
      responses:
        "202":
          description: Plan change started.
```

`sendMessage` is destructive because a sent message cannot be recalled, and it is idempotent because it takes `Idempotency-Key`. `startPlanChange` is destructive because a downgrade releases lines and email domains for good. Its `x-photon-mcp` keeps it out of the MCP server, and the CLI still reads its marks.

**Bad**: a `GET` that is not read-only, a behavior mark in `x-photon-mcp`, a `POST` with a missing mark, a string mark, and `idempotent: true` without `Idempotency-Key`, and a `DELETE` with no marks:

```yaml
paths:
  /v1/projects/{projectId}/webhooks:
    get:
      operationId: listWebhooks
      x-photon-behavior:
        readOnly: false
        destructive: false
        idempotent: true
        openWorld: false
      x-photon-mcp:
        enabled: true
        readOnlyHint: true
      responses:
        "200":
          description: Webhooks of the project.
    post:
      operationId: createWebhook
      x-photon-behavior:
        readOnly: false
        idempotent: true
        openWorld: "no"
      responses:
        "201":
          description: Webhook created.
  /v1/projects/{projectId}/webhooks/{webhookId}:
    delete:
      operationId: deleteWebhook
      responses:
        "204":
          description: Webhook deleted.
```

## Lint Rules

The `@photon-hq/api-design-standards` Redocly plugin (`photon-ads`) enforces ADS-0009 with the following deterministic OpenAPI 3 rules. They check every operation under `paths`, follow `$ref` path items and parameters, and skip `webhooks` and `callbacks`. They find `Idempotency-Key` by a case-insensitive name match at the operation level and the path level, as ADS-0003 does. A rule checks only the marks that are present and boolean, so `photon-ads/ads-0009-behavior-declared` alone reports a missing or malformed `x-photon-behavior`. All four rules accept rule-level `ignore` entries by `path` and optional `method`.

| Rule ID | Default Severity | What it enforces |
| --- | --- | --- |
| `photon-ads/ads-0009-behavior-declared` | `error` | Rejects an operation without `x-photon-behavior`, a value that is not an object, a missing mark, a mark that is not a boolean, and any key other than `readOnly`, `destructive`, `idempotent`, and `openWorld`. |
| `photon-ads/ads-0009-mcp-extension` | `error` | Rejects an `x-photon-mcp` that is not an object, has no boolean `enabled`, carries a behavior mark (`readOnly` or `readOnlyHint`, and so on), or has any other key. |
| `photon-ads/ads-0009-behavior-method` | `error` | Rejects a `GET` or `HEAD` with `readOnly: false` or `idempotent: false`, `readOnly: true` together with `destructive: true`, and a `POST` or `PATCH` with `readOnly: false` and `idempotent: true` that declares no `Idempotency-Key` header. |
| `photon-ads/ads-0009-behavior-review` | `warn` | Warns on a `PUT`, `PATCH`, or `DELETE` with `destructive: false` (a `PUT` or `PATCH` only when it sets `readOnly: false`), and on a `PUT` or `DELETE` with `idempotent: false`. |

To record why a `PATCH` without `Idempotency-Key` is idempotent, add an `ignore` entry with a reason:

```yaml
rules:
  photon-ads/ads-0009-behavior-method:
    severity: error
    ignore:
      - path: /v1/projects/{projectId}/webhooks/{webhookId}
        method: patch
        reason: Merge patch that only sets fields to the given values, so a repeated call has no further effect.
```

Rules 2 and 3 and the review and test parts of rule 6 describe meaning and process that an OpenAPI document cannot show, so lint does not check them.

## Changelog

- **2026-12-04**: Drafted as `ADS-0009`.
