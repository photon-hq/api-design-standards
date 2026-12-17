---
title: "ADS-0009: Operation Behavior Marks"
sidebarTitle: "ADS-0009 · Operation Behavior"
description: "Every operation declares x-photon-behavior with readOnly, destructive, idempotent and openWorld, which map one to one to MCP tool annotations, so clients know how careful to be."
ads: "0009"
updated: "2026-12-11"
---

# ADS-0009: Operation Behavior Marks

- **Updated**: 2026-12-11

Clients read the behavior marks of an operation to decide how careful to be. A CLI decides whether to ask a person to confirm before it runs the operation. A client decides whether to retry it automatically. The MCP server decides which tool annotations to publish. A mark that calls an operation safer than it is removes a confirmation, so every operation declares its marks, and every value is checked. This standard defines the `x-photon-behavior` OpenAPI extension, what each mark means, and how the marks are checked. It is part of Photon API Design Standards and uses the keywords **MUST**, **MUST NOT**, **SHOULD**, and **MAY** as described in RFC 2119.

## References

- [Model Context Protocol specification (2026-07-28), `ToolAnnotations`](https://modelcontextprotocol.io/specification/2026-07-28/schema#toolannotations) defines the tool annotations `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint`. Their defaults are `false`, `true`, `false`, and `true`. `destructiveHint` and `idempotentHint` are meaningful only when `readOnlyHint` is `false`. `destructiveHint: true` means that the tool "may perform destructive updates to its environment", and `false` means that it "performs only additive updates".
- [OpenAI: Define tools](https://developers.openai.com/plugins/plan/tools) sets `destructiveHint` to `true` when a tool "can cause irreversible or difficult to reverse outcomes". OpenAI's [ChatGPT app submission checks](https://github.com/openai/plugins/blob/main/plugins/openai-developers/skills/chatgpt-app-submission/SKILL.md) set it to `true` when a tool "can delete, overwrite, send irreversible messages or transactions, revoke access, or perform destructive admin actions".
- [Anthropic: Connector review criteria](https://claude.com/docs/connectors/building/review-criteria) asks for `destructiveHint: true` on tools that modify or delete data, and says that Claude can use the hints to decide when to ask the user for confirmation.
- [RFC 9110, Section 9.2.1: Safe Methods](https://www.rfc-editor.org/rfc/rfc9110#section-9.2.1) defines `GET`, `HEAD`, `OPTIONS`, and `TRACE` as safe: the client does not request, and does not expect, any state change on the server.
- [RFC 9110, Section 9.2.2: Idempotent Methods](https://www.rfc-editor.org/rfc/rfc9110#section-9.2.2) defines `PUT`, `DELETE`, and the safe methods as idempotent. A client should not retry a request with a non-idempotent method automatically unless it knows that the request is idempotent.
- [The Idempotency-Key HTTP Header Field (draft-ietf-httpapi-idempotency-key-header-09)](https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header-09) uses the header "to make non-idempotent HTTP methods such as `POST` or `PATCH` fault-tolerant". The key makes a retry safe, and the method stays non-idempotent.
- [Smithy: Behavior traits](https://smithy.io/2.0/spec/behavior-traits.html) keeps the `idempotent` trait, which follows RFC 9110, apart from the `idempotencyToken` trait, which marks the input member that a service uses to discard replayed requests.
- [ADS-0003: Idempotency-Key](./ads-0003) defines the `Idempotency-Key` header that lets a client retry a `POST` or `PATCH` without repeating its effect. It also says that an operation that needs keyed deduplication to be safe to retry is not idempotent.
- [ADS-0005: Standard Resource Methods and Lifecycle](./ads-0005) defines safe reads and a narrow exception for protocol-mandated inbound browser callbacks.
- [Zalando RESTful API Guidelines, rule 108: MUST prepare clients to accept compatible API extensions](https://opensource.zalando.com/restful-api-guidelines/#108) asks clients to "be tolerant with unknown fields in the payload", that is, to ignore new fields.
- [Google AIP-180: Backwards compatibility](https://google.aip.dev/180) lets an API add new fields within the same major version, as long as code written against the previous surface "must continue to be treated the same way as before".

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
| `idempotent` | `idempotentHint` | A repeated call with the same arguments, without an `Idempotency-Key`, has no further effect. |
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

- `idempotent: true` means that the operation is idempotent by itself: sending the same request again, without an `Idempotency-Key`, has no further effect. Examples are `GET`, `PUT`, and `DELETE`, a merge `PATCH` that only sets fields to the given values, and a `POST` that moves a resource to a state it then stays in, such as `POST .../cancel`.
- `idempotent` does not describe deduplication by `Idempotency-Key`. An operation that needs the key to be safe to retry, such as sending a message or creating a project, sets `idempotent: false` and declares `Idempotency-Key` (ADS-0003). A client that retries it sends the same key, and it finds the key in the operation's parameters, not in `x-photon-behavior`.
- This follows MCP, where `idempotentHint: true` means that calling the tool again "with the same arguments" has no further effect. A client that calls the operation again without the same key, such as an MCP host that repeats a tool call, would repeat the effect of an operation that only the key makes safe to retry.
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

- A `GET` or `HEAD` operation **MUST** set `readOnly: true` and `idempotent: true`. The sole exception is an inbound `GET` browser callback that meets every [ADS-0005 callback invariant](./ads-0005#protocol-mandated-browser-callbacks-get-callback). When it completes a bound handoff it **MUST** declare `readOnly: false` and retain `idempotent: true`. Lint recognizes a callback path with a state or attempt query token (including Vercel’s `external-id`), a bodyless 302 as its only success/redirect, and required Location and Cache-Control: no-store headers. Review the implementation for token expiry, initiator binding and convergent replay.
- An operation with `readOnly: true` **MUST NOT** set `destructive: true`.
- A `POST` or `PATCH` operation that declares the `Idempotency-Key` header (ADS-0003) **MUST** set `idempotent: false`. If sending it again without a key has no further effect, it sets `idempotent: true` and does not declare the header, as ADS-0003 says for a merge `PATCH`.
- A `POST` or `PATCH` operation without `Idempotency-Key` **MAY** set `idempotent: true` when sending it again has no further effect, such as a merge `PATCH`, a `POST .../cancel`, or a read-only `POST` such as a search or a preview.
- A `PUT`, `PATCH`, or `DELETE` operation that changes something **SHOULD** set `destructive: true`, because it can overwrite or remove existing state.
- A `PUT` or `DELETE` operation **SHOULD** set `idempotent: true`, because RFC 9110 defines these methods as idempotent.

The lint reports the last two items as warnings. An operation that only adds something the caller can remove through the API, such as a `PATCH` that only appends an item the caller can delete, or a `DELETE` that changes no stored state, such as one that stops a typing indicator, records why in an `ignore` entry.

### 5. `x-photon-mcp` only says whether the MCP server offers the operation

- A contract **MUST** use only the `x-photon-mcp` keys that this standard defines. Today the only key is `enabled`, a boolean, so `x-photon-mcp` **MUST** be an object whose only key is `enabled`.
- A behavior mark **MUST NOT** appear in `x-photon-mcp`. Marks belong in `x-photon-behavior`.
- A reader of a published document **MUST** ignore any `x-photon-mcp` key that it does not recognize.
- A new key is added only by amending this standard, and every new key is backward compatible: a reader that ignores it still handles the operation correctly.
- `x-photon-mcp: { enabled: false }` keeps the operation out of the MCP server. The operation keeps its `x-photon-behavior` for every other reader, such as the CLI.

### 6. Marks describe what the operation does

Lint compares each mark with the HTTP method and the `Idempotency-Key` header, but it cannot see what the operation does. Every mark **MUST** describe what the operation does, not only what its method suggests. A value less cautious than the MCP default (`readOnly: true` on a method other than `GET` or `HEAD`, `destructive: false`, `idempotent: true` on a `POST` or `PATCH`, or `openWorld: false`) removes a confirmation, so it **MUST** hold for every request the operation accepts.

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
      parameters:
        - $ref: "#/components/parameters/IdempotencyKey"
      x-photon-behavior:
        readOnly: false
        destructive: false
        idempotent: false
        openWorld: false
      responses:
        "201":
          description: Webhook created.
        "400":
          description: The idempotency key is invalid.
          content:
            application/problem+json:
              schema:
                $ref: "#/components/schemas/IdempotencyKeyInvalidProblem"
        "409":
          $ref: "#/components/responses/IdempotencyRequestInProgress"
        "422":
          $ref: "#/components/responses/IdempotencyKeyReused"
        "503":
          $ref: "#/components/responses/IdempotencyUnavailable"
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
    patch:
      operationId: updateWebhook
      x-photon-behavior:
        readOnly: false
        destructive: true
        idempotent: true
        openWorld: false
      responses:
        "200":
          description: Webhook updated.
  /v1/projects/{projectId}/messages:
    post:
      operationId: sendMessage
      parameters:
        - $ref: "#/components/parameters/IdempotencyKey"
      x-photon-behavior:
        readOnly: false
        destructive: true
        idempotent: false
        openWorld: true
      responses:
        "201":
          description: Message sent.
        "400":
          description: The idempotency key is invalid.
          content:
            application/problem+json:
              schema:
                $ref: "#/components/schemas/IdempotencyKeyInvalidProblem"
        "409":
          $ref: "#/components/responses/IdempotencyRequestInProgress"
        "422":
          $ref: "#/components/responses/IdempotencyKeyReused"
        "503":
          $ref: "#/components/responses/IdempotencyUnavailable"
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
          description: Plan change started. The body is the Operation that tracks it (ADS-0004).
          headers:
            Location:
              description: URL of the Operation, GET /v1/projects/{projectId}/operations/{operationId}.
              schema:
                type: string
            Retry-After:
              description: Seconds to wait before polling the Operation.
              schema:
                type: integer
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Operation"
components:
  schemas:
    Operation:
      type: object
      required: [id, type, status, createdAt, updatedAt, completedAt, response, error, cancellable, nextAction]
      properties:
        id:
          type: string
        type:
          type: string
        status:
          type: string
          enum: [pending, running]
        createdAt:
          type: string
          format: date-time
        updatedAt:
          type: string
          format: date-time
        completedAt:
          type: ["null"]
        response:
          type: ["null"]
        error:
          type: ["null"]
        cancellable:
          type: boolean
        nextAction:
          type: ["null"]
```

`createWebhook` is not idempotent, because sending it again without a key creates a second webhook, so it declares `Idempotency-Key` for retries. `updateWebhook` is a merge `PATCH` that only sets fields to the given values, so it is idempotent without a key. `sendMessage` is destructive because a sent message cannot be recalled. It is not idempotent, because sending it again without a key sends another message, so it declares `Idempotency-Key` for retries. `startPlanChange` is destructive because a downgrade releases lines and email domains for good. Its `x-photon-mcp` keeps it out of the MCP server, and the CLI still reads its marks.

**Bad**: a `GET` that is not read-only, a behavior mark in `x-photon-mcp`, a `POST` with a missing mark, a string mark, and `idempotent: true` together with `Idempotency-Key`, and a `DELETE` with no marks:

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
      parameters:
        - $ref: "#/components/parameters/IdempotencyKey"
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

The rules skip an operation marked `"x-photon-documented": false`. In the unified verification document of `ADS-0012` rule 4, that marker stands for a routed endpoint without a published definition, so the operation has no marks to check. `photon-ads/ads-0012-surface-boundaries` reports the endpoint unless it is a third-party callback under `/v1/internal/`, and the definition that documents it declares its marks under rule 1.

| Rule ID | Default Severity | What it enforces |
| --- | --- | --- |
| `photon-ads/ads-0009-behavior-declared` | `error` | Rejects an operation without `x-photon-behavior`, a value that is not an object, a missing mark, a mark that is not a boolean, and any key other than `readOnly`, `destructive`, `idempotent`, and `openWorld`. |
| `photon-ads/ads-0009-mcp-extension` | `error` | Rejects an `x-photon-mcp` that is not an object, has no boolean `enabled`, carries a behavior mark (`readOnly` or `readOnlyHint`, and so on), or has any other key. |
| `photon-ads/ads-0009-behavior-method` | `error` | Rejects a `GET` or `HEAD` with `readOnly: false` outside the documented bodyless 302 callback shape, any `GET` or `HEAD` with `idempotent: false`, `readOnly: true` together with `destructive: true`, and a `POST` or `PATCH` that declares `Idempotency-Key` and sets `idempotent: true`. The rule checks the OpenAPI shape only. Other redirects permitted by ADS-0005 (such as 303) are outside this check’s exception. Review handlers for expiry, initiator binding, and convergent replay. |
| `photon-ads/ads-0009-behavior-review` | `warn` | Warns on a `PUT`, `PATCH`, or `DELETE` with `destructive: false` (a `PUT` or `PATCH` only when it sets `readOnly: false`), and on a `PUT` or `DELETE` with `idempotent: false`. |

To record why a `DELETE` is not destructive, add an `ignore` entry with a reason:

```yaml
rules:
  photon-ads/ads-0009-behavior-review:
    severity: warn
    ignore:
      - path: /v1/projects/{projectId}/spaces/{spaceId}/typing
        method: delete
        reason: Stops a typing indicator and changes no stored state.
```

`photon-ads/ads-0009-mcp-extension` checks the contract side of rule 5, so it rejects every key that this standard does not define. Rules 2, 3, and 6, and the requirement on readers in rule 5, describe what an OpenAPI document cannot show, so lint does not check them.

## Changelog

- **2026-12-11**: Align behavior marks for inbound browser callbacks with ADS-0005.

- **2026-12-08**: Approved and published as `ADS-0009`.
- **2026-12-08**: In the Good example, `createWebhook` declares `Idempotency-Key`, as ADS-0003 recommends for create operations, and `createWebhook` and `sendMessage` declare the idempotency problem responses that ADS-0003 requires with the key.
- **2026-12-08**: The lint rules skip operations marked `"x-photon-documented": false`, which `ADS-0012` unified surface verification reports, so an undocumented endpoint gets one finding.
