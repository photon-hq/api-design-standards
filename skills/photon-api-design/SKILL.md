---
name: photon-api-design
description: Design or review a Photon public HTTP API against Photon API Design Standards, its generated OpenAPI contract, and existing endpoints. Use for endpoint proposals, redesigns, and API pull request reviews.
---

# Photon public HTTP API design and review

Start with the external caller's task. Identify the affected method and path, the resource the caller can address, and the **API version** that existing clients pin.

Use the [standards index](https://github.com/photon-hq/api-design-standards#standards-index) to find the applicable ADS (every standard merged to `main` is active). Read their normative sections and exceptions. Record the standards revision separately from the service revision. A checkout of the standards repository has the same index in its root README. Keep MUST, SHOULD and MAY distinct. Check the consuming repository's pinned plugin version and rule overrides when interpreting CI results.

Find the closest existing public endpoints in the target service. Read their handlers, shared middleware and generated schemas. Cite the method, path and source for any precedent that informs the decision. If precedent and an active standard disagree, explain the client-visible difference and account for compatibility with existing callers.

For a worked design and a repeatable review exercise, see [Design and review examples](references/examples.md). In a separate service checkout, use that service's artifact and run lint with the published plugin; the exercise uses the standards repository's public fixture.

## Design a contract

1. Decide what the request does. For a proposed POST, identify what the client receives: a new addressable resource, an updated resource after a state transition, or a handle for work still running. Choose the path, success status, body and follow-up GET together. For a list, compare one item with the detail representation. Distinguish an object's own ID from a reference to another object.
2. Sketch realistic requests and responses, including the headers a caller sends and receives (`Photon-Version` on every versioned HTTP request and `2xx`/`304`/post-selection error response, plus `Vary: Photon-Version` and `Idempotency-Key` where applicable). Specify who can act, how tenant scope is established, and what a caller should do after an error or a lost response. Use the relevant cases under “Check behavior” below.
3. Check API versioning and compatibility (`ADS-0013`). Classify whether the change is breaking or additive under the current API version's lifecycle (`preview`, `latest`, or `maintain`). Once an API version is `latest` or `maintain`, breaking changes must open a new API version rather than mutating the existing contract, and services must evolve in place on existing URL paths through adjacent version conversions rather than opening a `/v2` prefix to dodge versioning. Declare `400 INVALID_API_VERSION` (with `supportedVersions`), `410 RETIRED_API_VERSION` (with `supportedVersions`), and `502 UPSTREAM_FAILURE`, and if the feature emits events, confirm explicit `apiVersion` bindings across webhooks, WebSocket subscriptions, and Apps with version-independent event IDs.
4. Where a specification or draft is available, run the existing lint rules on it. Label any standalone sketch as illustrative. Deliver a method/path table, examples, the applicable ADS sections and any decision the API owner still needs to make. For a redesign, identify existing client behavior that would change.

## Review an implementation

1. Pin base and head. Compare public method/path pairs in both revisions and enumerate additions, changes and removals. For a removal or rename, trace the old operation from the base, identify affected callers and check the versioning or migration path. Obtain the **complete generated OpenAPI document** from the service's normal build or CI artifact and reconcile the contract diff with the route diff. If extraction produces multiple documents, identify the public one and check relevant environment variants. Keep referenced components, shared responses and read counterparts intact.
2. Run the repository's [Redocly configuration](https://github.com/photon-hq/api-design-standards#using-the-redocly-plugin) or the consuming service's equivalent with `photon-ads/recommended`. For example, with the CLI installed in the current workspace:

   ```sh
   pnpm exec redocly lint openapi.json --config redocly.yaml --format=json --max-problems=10000 > lint-report.json
   ```

   Inspect the report even when lint exits nonzero. Verify it covers all diagnostics before reporting counts. Trace diagnostics to changed method/path pairs and shared components they use. Compare the base artifact when attributing an existing shared finding to this change. Group repeated response or header diagnostics by cause and distinguish ADS rules from other Redocly rules. If extraction or lint is unavailable, identify the missing evidence and continue with source review.
3. Read the handlers and follow validation, version conversion chains, contract locks, response helpers and persistence through the relevant paths below. For a versioned change, confirm that every breaking change opens a new API version, that every affected version chain includes adjacent upcast and downcast steps across all non-retired API versions, that `maintain` contract locks did not drift, and that no business endpoint was silently marked exempt. Compare what the generated contract advertises with what a caller actually receives. Read regression tests or exercise the cases with synthetic data in an authorized test environment. Label source inspection, test execution and inference separately.
4. Report each finding with severity, method/path, source location at the reviewed revision, the ADS section or precedent, a concrete client-visible consequence and the smallest compatible fix. Report advisory deviations and open modeling questions separately from mandatory violations. Record the artifact revision, lint result, verified conforming behavior and remaining gaps.

## Check behavior

Choose the rows that apply to the endpoint. Each row describes a case that reading an operation schema alone can miss.

| Area | What to trace |
| --- | --- |
| Identifiers and representations | Follow list, read and mutation serializers, including nested objects. Is each ID the identity of that object or a foreign reference? Does the response represent the resource implied by the URL? |
| Response bodies and write schemas | For a single resource, inspect the top-level object and one-time secret fields (ADS-0002). Verify JSON addressable single-resource and mutable singleton GET 200 responses reference a named component schema declaring canonical `x-photon-resource: { type }`, or a `oneOf`/`anyOf` union whose non-null branches each reference such a schema (ADS-0007), and compare mutation inputs and responses with that canonical GET schema (ADS-0007). Can PATCH accept a server-managed field or change a field's type? Check omitted versus explicit null in a merge patch (ADS-0005). |
| Idempotency | For eligible writes, trace an absent key, a malformed key, a completed replay, simultaneous matching requests, and reuse with a changed payload or another operation or tenant. Compare response headers and problem codes on each path. Check terminal domain failures, coordinator failure, crash recovery and receipt retention. Look for shared response helpers that advertise replay on reads. |
| Pagination | Trace how the service normalizes filters, encodes a cursor, binds it to request context, and validates it at both the HTTP boundary and storage lookup. Try a final page, changed page size, changed filters or tenant, and malformed, unknown or oversized tokens. Distinguish invalid parameter syntax from invalid cursor contents using the ADS. |
| Lifecycle and long-running work | Follow the actual side effect. Check collection creation versus an action on an existing item, read symmetry, and whether asynchronous completion, polling or cancellation is part of the contract. |
| API version selection and errors | Trace `Photon-Version` selection before authorization, validation, idempotency, and business logic (ADS-0013). Verify missing, empty, malformed, duplicate (including comma-joined), alias (`latest`/`preview`), or unsupported values return `400 INVALID_API_VERSION` with `supportedVersions` and no `Photon-Version` echo; retired versions return `410 RETIRED_API_VERSION` with `supportedVersions` and no echo; legacy `X-Photon-Version` is never read as an alias. |
| Version echo, `Vary`, and downcast failure | Verify `Photon-Version` is echoed on every `2xx` (including bodyless `202` and `204`), `304`, and post-selection error response, and never echoed on pre-selection `400`/`410` or fallback responses. Check that `Vary` appends `Photon-Version` without overwriting existing tokens or `*`, that browser routes allow and expose `Photon-Version` in CORS, and that a post-write response downcast failure returns `502 UPSTREAM_FAILURE` without re-running business logic or leaking payload values. |
| Version chains, locks, and event bindings | Confirm breaking changes open a new API version with complete adjacent upcast/downcast steps and untouched `maintain` contract locks. For idempotent writes, verify replays render stored facts for the retry's API version without baking the version into the fingerprint. For events, verify explicit `YYYY-MM-DD` `apiVersion` bindings, version-independent `event.id`/`webhook-id`, no `Photon-Version` header on outbound webhooks, destination `apiVersion` changes allowed only while disabled or in the request that disables it, required WebSocket `subscribe.apiVersion` (`protocol_violation` with `reason: "api_version_invalid"` / `"api_version_retired"` + `supportedVersions`, and `upstream_unavailable` with `reason: "api_version_unsupported"` + `retryAfterMs`), and in-place App `apiVersion` updates with `eventDelivery`. |

For pagination errors, identify which layer rejects the input first. For example, test an empty string separately from a nonempty invalid cursor. Cite the parameter constraint and the ADS invalid-token contract when they lead to different responses.

For a long-running Operation, trace a non-terminal start through polling to completion or failure. Check the poll URL, headers and terminal body against ADS-0004. A later human decision or background side effect alone does not establish that the request starts a pollable Operation.
