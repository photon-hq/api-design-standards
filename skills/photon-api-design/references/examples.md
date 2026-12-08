# Design and review examples

## Design: publish a report

Suppose a caller wants to publish an existing report, synchronously. The caller already has its ID and wants to see its new state. An illustrative contract is:

```http
POST /v1/reports/rpt_123/publish

HTTP/1.1 200 OK
Content-Type: application/json

{"id":"rpt_123","state":"published"}
```

Pair the action with `GET /v1/reports/{reportId}`, returning the same report shape. The object owns `id` (ADS-0001), the response carries the report directly (ADS-0002), and the action updates an addressable resource (ADS-0005, ADS-0007). In this example, publishing an already-published report returns the published report and emits no second notification. Confirm that behavior with the implementation owner before promising it to callers.

One product question changes this contract: can the caller retrieve a **separate publication** later? If so, consider `POST /v1/reports/{reportId}/publications` with `201` and the new publication's identity. Use a `202` Operation if the caller tracks asynchronous work through a poll URL (ADS-0004). Pick the model that matches what the service persists and what clients can read.

## Review: reproduce a generated-contract finding

From a checkout of the standards repository with its dependencies installed, run `pnpm redocly:check`. It builds the plugin and lints the [public reference fixture](https://github.com/photon-hq/api-design-standards/blob/main/test/fixtures/valid-openapi.yaml). Then make one change in a temporary copy. For example, a shared response builder might add a replay header to every successful response, including reads.

```sh
scratch=$(mktemp -d)
node --input-type=module - "$scratch/changed.json" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "yaml";

const spec = parse(readFileSync("test/fixtures/valid-openapi.yaml", "utf8"));
const read = spec.paths["/v1/projects/{projectId}"].get;
read.responses["200"].headers = {
  ...read.responses["200"].headers,
  "Idempotent-Replayed": { schema: { type: "boolean" } },
};
writeFileSync(process.argv[2], JSON.stringify(spec));
JS
pnpm exec redocly lint "$scratch/changed.json" --config redocly.yaml
```

The changed document should fail `photon-ads/ads-0003-idempotent-replayed-header` for the project GET. A review finding can now identify the exact operation, the header exposed to SDK consumers, and the fix: declare the header only on operations that declare the request key. If the same helper affects ten responses, show one response and list the affected operations.

The artifact alone cannot establish how the server handles two matching writes. Follow the claim and receipt paths, or exercise two requests concurrently. If the second request waits and returns the first result, cite that behavior separately from any missing OpenAPI declaration for `409`. For a keyed write, ADS-0003 requires an in-flight matching request to get `409 IDEMPOTENCY_REQUEST_IN_PROGRESS` with `Retry-After`. A test that sends its second request after the first finishes verifies completed replay only.

## Review: reproduce an API versioning finding

Using the same reference fixture workflow, verify a versioned contract change against `ADS-0013` before reviewing runtime code. For example, suppose a new endpoint omits the `Photon-Version` echo header on `204`, marks the `Photon-Version` request header optional, or leaves a legacy `X-Photon-Version` header in place:

```sh
scratch=$(mktemp -d)
node --input-type=module - "$scratch/changed.json" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "yaml";

const spec = parse(readFileSync("test/fixtures/valid-openapi.yaml", "utf8"));
const del = spec.paths["/v1/projects/{projectId}"].delete;
delete del.responses["204"].headers["Photon-Version"];
writeFileSync(process.argv[2], JSON.stringify(spec));
JS
pnpm exec redocly lint "$scratch/changed.json" --config redocly.yaml
```

The changed document fails `photon-ads/ads-0013-version-response-header` on `DELETE /v1/projects/{projectId}` `204`. Static linting catches missing or optional `Photon-Version` parameters, missing `2xx`/`304` echo headers, forbidden `X-Photon-Version` headers, missing `400`/`410`/`502` version problem contracts, invalid `x-photon-versions` lifecycles, and mismatched webhook `apiVersion` constraints.

The OpenAPI artifact alone still cannot establish runtime version behavior. Follow the handler and middleware separately to confirm that `Vary: Photon-Version` is appended without replacing existing values, that a post-write response downcast failure returns `502 UPSTREAM_FAILURE` without re-executing the write or leaking payload values, that adjacent version chain steps cover every non-retired API version, and that `maintain` contract locks remain unchanged.
