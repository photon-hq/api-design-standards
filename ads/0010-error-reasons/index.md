---
title: "ADS-0010: Error Reasons"
sidebarTitle: "ADS-0010 · Error Reasons"
description: "When one error code covers several fixes, the problem carries a separate machine-readable reason, so a client can choose the fix without parsing detail."
ads: "0010"
updated: "2026-12-04"
---

# ADS-0010: Error Reasons

- **Updated**: 2026-12-04

Photon errors are RFC 9457 problem details with a stable `code`. Some codes cover more than one fix. For example, `ENTITLEMENT_REQUIRED` can mean that the organization needs a payment card, a plan upgrade, or to pay an overdue balance. The code alone does not tell a client which fix to offer, and `detail` is text for people, not for programs. This standard adds a separate `reason` member that names the cause, defines its format, and says how clients read it. It is part of Photon API Design Standards and uses the keywords **MUST**, **MUST NOT**, **SHOULD**, **SHOULD NOT**, and **MAY** as described in RFC 2119.

## References

- [RFC 9457, Section 3.1: Members of a Problem Details Object](https://www.rfc-editor.org/rfc/rfc9457#section-3.1) defines the standard members. It says that `detail` is a human-readable explanation, and that consumers should not parse it for information.
- [RFC 9457, Section 3.2: Extension Members](https://www.rfc-editor.org/rfc/rfc9457#section-3.2) lets a problem type add its own members, and requires clients to ignore extension members they do not recognize.
- [Google AIP-193: Errors](https://google.aip.dev/193) defines `ErrorInfo.reason`: a short description of the cause of an error, unique within its domain of errors, with at most 63 characters. It says that whether two errors are the same should generally depend on the action a client might take to resolve them. AIP-193 writes reasons in UPPER_SNAKE_CASE. Photon writes them in lowercase `snake_case`, the form its existing reasons use.
- [Stripe error codes](https://docs.stripe.com/error-codes) use one `card_declined` code for every declined card, and add a `decline_code` attribute with the reason. [Stripe decline codes](https://docs.stripe.com/declines/codes) give each decline code its own next step. For example, `expired_card` means that the customer needs to use another card.
- [Microsoft Azure REST API Guidelines: Handling Errors](https://github.com/microsoft/api-guidelines/blob/vNext/azure/Guidelines.md#handling-errors) define an `innererror` object whose `code` is a more specific error code than the code of the error that contains it.

## Normative Rules

### 1. A code names one kind of failure

A problem `code` names one kind of failure. A client can still need to know why the failure happened.

- When the fix for one `code` depends on why the failure happened, the problem **SHOULD** carry a `reason` that names the cause.
- A `code` with only one fix **SHOULD NOT** carry a `reason`.

`ENTITLEMENT_REQUIRED` has several causes, and each cause has a different fix, so it carries `reason`. `IDEMPOTENCY_KEY_INVALID` (ADS-0003) has one fix: send a valid key. It carries no `reason`.

### 2. The `reason` member

`reason` is a top-level extension member of the problem object (RFC 9457, Section 3.2).

- A problem schema that declares `reason` **MUST** declare it as `type: string`, **MUST** list it in `required`, and **MUST NOT** make it nullable.
- Each value **MUST** be stable and machine-readable, in lowercase `snake_case` that matches `^[a-z][a-z0-9_]*$`, with at most 63 characters.
- The problem schema **MUST** document every value and the fix it calls for. Use an `enum` with a description of each value, or a string whose `description` lists the known values.
- A `reason` without an `enum` or a `const` **MUST** declare `minLength: 1`, so that it never accepts an empty string.

### 3. `reason` refines `code`

- `reason` refines `code` and never replaces it. A problem that declares `reason` **MUST** also declare `code`.
- Clients **MUST** match on `code` first and on `reason` second. A `reason` value has a meaning only together with its `code`.
- `detail` stays the human-readable explanation of the problem. Clients **MUST NOT** parse `detail` to find the cause.

### 4. New values

- Adding a `reason` value to a `code` is a compatible change.
- A client **MUST** treat a `reason` value it does not know like the same `code` without a more specific reason. This applies to generated SDKs too: a value outside a documented `enum` is not an error.
- Removing a value, or changing what a value means, is a breaking change.

### 5. The list of codes that carry a reason

- Which codes cover several fixes is a reviewed list. The service keeps it with its error definitions.
- The service passes the same list to its API lint configuration, so lint can check that every listed code declares `reason`.

## Examples

### A code with several fixes

**Good**: `ENTITLEMENT_REQUIRED` with a required `reason`, where every `enum` value has a documented fix:

```yaml
components:
  schemas:
    EntitlementRequiredProblem:
      type: object
      required: [type, title, status, code, reason]
      properties:
        type:
          type: string
          const: https://photon.codes/docs/problems/entitlement-required
        title:
          type: string
        status:
          type: integer
          const: 402
        code:
          type: string
          const: ENTITLEMENT_REQUIRED
        reason:
          type: string
          enum:
            - card_required
            - business_plan_required
            - billing_restricted
          description: |
            Why the organization lacks the entitlement, and the fix:
            - card_required: no payment card is on file. Add a card on the Billing page.
            - business_plan_required: the request needs the Business plan. Upgrade the project.
            - billing_restricted: the organization is behind on payment. Pay the overdue balance on the Billing page.
        detail:
          type: string
```

A response with this problem:

```json
{
  "type": "https://photon.codes/docs/problems/entitlement-required",
  "title": "Entitlement Required",
  "status": 402,
  "code": "ENTITLEMENT_REQUIRED",
  "reason": "card_required",
  "detail": "Buying a number needs a payment card on file."
}
```

**Good**: `PROMOTION_CODE_REJECTED` with a string `reason` whose description lists the known values:

```yaml
components:
  schemas:
    PromotionCodeRejectedProblem:
      type: object
      required: [type, title, status, code, reason]
      properties:
        type:
          type: string
          const: https://photon.codes/docs/problems/promotion-code-rejected
        title:
          type: string
        status:
          type: integer
          const: 409
        code:
          type: string
          const: PROMOTION_CODE_REJECTED
        reason:
          type: string
          minLength: 1
          description: |
            Why the promotion code was refused. Known values:
            - promotion_code_expired: the code has expired. Try again without it, or with another code.
            Treat any other value as a refusal with no more specific reason.
        detail:
          type: string
```

**Bad**: the fix is only in `detail`, which clients must not parse:

```yaml
components:
  schemas:
    EntitlementRequiredProblem:
      type: object
      required: [type, title, status, code]
      properties:
        code:
          type: string
          const: ENTITLEMENT_REQUIRED
        detail:
          type: string
          description: Says whether the organization needs a card, a plan upgrade, or to pay an overdue balance.
```

### The shape of `reason`

**Bad**: an optional, nullable `reason` with values that are not lowercase `snake_case`, on a problem without `code`:

```yaml
components:
  schemas:
    PlanChangeRejectedProblem:
      type: object
      required: [type, title, status]
      properties:
        type:
          type: string
        title:
          type: string
        status:
          type: integer
        reason:
          type: [string, "null"]
          enum: [CARD_REQUIRED, business-plan-required, null]
```

**Bad**: a string `reason` that can be empty:

```yaml
reason:
  type: string
```

### Reading a reason

**Good**: a client that matches `code` first, then `reason`, and handles an unknown `reason` like the code alone:

```ts
switch (problem.code) {
  case "ENTITLEMENT_REQUIRED":
    switch (problem.reason) {
      case "card_required":
        return askForCard();
      case "business_plan_required":
        return offerUpgrade();
      case "billing_restricted":
        return showOverdueBalance();
      default:
        return showEntitlementRequired(problem.detail);
    }
}
```

**Bad**: a client that reads the cause from `detail`:

```ts
if (problem.detail?.includes("payment card")) {
  return askForCard();
}
```

## Lint Rules

The `@photon-hq/api-design-standards` Redocly plugin (`photon-ads`) checks ADS-0010 with the following deterministic OpenAPI 3 rules. Both rules run at `warn` severity in `photon-ads/recommended`. They read the schema of every `4xx`, `5xx`, `4XX`, `5XX`, and `default` response of every operation, for `application/problem+json` and other JSON media types. Like the `ADS-0001`–`ADS-0008` rules, they skip synthetic third-party callback stubs (`ADS-0012`): operations marked `"x-photon-documented": false` under the exact lowercase `/v1/internal/` prefix with at least one non-empty suffix segment, and PathItems whose declared operations are all such stubs. They follow `$ref`, merge `allOf`, and check each `oneOf` and `anyOf` branch as its own problem, up to 256 distinct object variants per response schema. A schema past that bound is reported as not fully checked, rather than its remaining branches being skipped silently. A problem that several operations share is reported once, at the `code` or `reason` property to change. Both rules accept rule-level `ignore` entries: `path` with an optional `method`, and `schema` for a component problem schema.

| Rule ID | Default Severity | What it enforces |
| --- | --- | --- |
| `photon-ads/ads-0010-problem-reason` | `warn` | When a problem's `code` is a `const` or single-value `enum` listed in the rule's `codes` option, requires a top-level `reason` property that is listed in `required`. The `codes` option is empty by default, so the rule reports nothing until a service sets it. |
| `photon-ads/ads-0010-reason-shape` | `warn` | For a problem that declares a top-level `reason`, requires `reason` in `required`, a non-nullable string, `enum` and `const` values that match `^[a-z][a-z0-9_]*$` with at most 63 characters, `minLength: 1` when the string has no `enum` or `const`, and a `code` property on the problem. A `reason` without an `enum` passes only when its own schema, or every `anyOf` and `oneOf` branch, directly or through `allOf` or `$ref`, declares a `minLength` of at least 1, a non-empty `const`, or an `enum` without an empty string. `pattern` and `format` do not count. |

Set the list of codes that cover several fixes (rule 5) with the `codes` option:

```yaml
rules:
  photon-ads/ads-0010-problem-reason:
    severity: warn
    codes:
      - ENTITLEMENT_REQUIRED
      - PROMOTION_CODE_REJECTED
```

When a listed code has a `reason` that is not in `required`, both rules report it. Lint does not check whether a code has one fix or several (rule 1), whether the description explains every value (rule 2), or how clients read `reason` (rules 3 and 4).

## Changelog

- **2026-12-04**: Drafted as `ADS-0010`.
