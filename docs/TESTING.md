# Testing and Engineering Verification

TileO uses TypeScript build/type checks, Node.js tests, browser tests and native geospatial-tool checks. Each test result is specific to its configuration, sample inputs, tool versions and date.

## Standard commands

```sh
npm ci
npm run build
npm run typecheck
npm test
npm run test:browser
```

`npm test` builds the application before running the Node test suite. Browser tests require a suitable browser environment. Some integration tests depend on GDAL, Tippecanoe, environment flags, representative files or accessible storage providers and may be skipped without those prerequisites. Consult [Tools & Prerequisites](TOOLS.md) and [Installation](INSTALLATION.md).

Elevation-group integration tests (`src/tests/elevation-group-integration.test.ts`) run with `TILEO_INTEGRATION=1` and a real worker; they start an in-process mock S3 server for prefix imports. The browser test `src/browser/elevation-group.spec.ts` covers the S3 / MinIO import only when the server under test has a `mock-s3` connection pointing at the port the test listens on (default 9555, `TILEO_MOCK_S3_PORT`); otherwise that part is skipped:

```sh
TILEO_S3_CONNECTIONS='[{"id":"mock-s3","name":"Mock MinIO","endpoint":"http://127.0.0.1:9555","auth":"public","public":true,"forcePathStyle":true,"allowInsecure":true,"region":"us-east-1","allowedBuckets":["dem"]}]' \
  TILEO_PORT=8091 node dist/start.js &
npm run test:browser -- src/browser/elevation-group.spec.ts
```

## Coverage categories

| Category | Verification objective |
| --- | --- |
| Parsing and inspection | Invalid inputs, CRS, bounds, raster metadata, vector schemas |
| Raster and elevation | COG structure, NoData, scale/offset, decoded terrain tiles and loss disclosure |
| Vector | Normalization, clipping/quantization, size limits and output validation |
| 3D | Packaging, GLB transforms, tileset structure and viewer loading |
| HTTP API | OpenAPI alignment, error paths, auth and upload limits |
| Worker | Recovery, cancellation, retries, timeouts and atomic artifact publication |
| Security | URL restrictions, traversal, resource exhaustion, credential redaction |
| Deployment | Docker/native smoke tests, disk limits, backup and recovery |
| Licensing | Source/asset notices, native dependencies, SBOM and contribution rights |

## Reporting evidence

For material capability claims record the exact commit, OS/architecture, Node/native versions, inputs, commands, observed outcomes, failures and skipped checks. Follow the repeatable checks in [Verification](VERIFICATION.md) and the batch-specific checks in [Vector Batching](VECTOR_BATCHING.md). Store dated test reports and raw evidence against the candidate commit and artifact digest; do not treat previous runs as certification of a new release.
