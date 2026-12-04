# Third-Party NPM Dependency Inventory

This inventory is generated from the committed `package-lock.json` and `third-party/MANIFEST.json`. It lists **285 non-root entries** (direct, transitive, development and platform-optional packages).

- `package-lock.json` SHA-256: `23463f2df7dbf55eacb23cb919453462a4978aa388844ce646aa5374456d000d`
- Runtime entries: **223** · runtime-optional: **5** · development: **57**
- Notice evidence: **249** verified from exact upstream tarballs · **36** metadata-only · **0** failed
- Verification date: 2026-12-01 (scripts/verify-npm-notices.js@1)

> Metadata-only entries have no LICENSE/COPYING/NOTICE file in the exact tarball. They are not represented as verified upstream license files and require review before a strict release claim. Development-only entries are not shipped in the runtime image.

## License metadata from the committed lockfile

| SPDX expression | Entries |
| --- | ---: |
| `(MIT AND Zlib)` | 2 |
| `(MIT OR Apache-2.0)` | 1 |
| `(MIT OR GPL-3.0-or-later)` | 1 |
| `0BSD` | 1 |
| `Apache-2.0` | 33 |
| `BSD-2-Clause` | 2 |
| `BSD-3-Clause` | 18 |
| `CC0-1.0` | 1 |
| `ISC` | 20 |
| `MIT` | 205 |
| `MIT AND BSD-3-Clause` | 1 |

## Complete package-level inventory

| Package | Locked version | SPDX metadata | Scope | Verification | Notice evidence |
| --- | --- | --- | --- | --- | --- |
| `@deck.gl/core` | 9.4.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@deck.gl/extensions` | 9.4.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@deck.gl/geo-layers` | 9.4.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@deck.gl/layers` | 9.4.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@deck.gl/maplibre` | 9.4.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@deck.gl/mesh-layers` | 9.4.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@esbuild/aix-ppc64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/android-arm` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/android-arm64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/android-x64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/darwin-arm64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/darwin-x64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/freebsd-arm64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/freebsd-x64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/linux-arm` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/linux-arm64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/linux-ia32` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/linux-loong64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/linux-mips64el` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/linux-ppc64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/linux-riscv64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/linux-s390x` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/linux-x64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/netbsd-arm64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/netbsd-x64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/openbsd-arm64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/openbsd-x64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/openharmony-arm64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/sunos-x64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/win32-arm64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/win32-ia32` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@esbuild/win32-x64` | 0.28.2 | `MIT` | development | `metadata_only_no_license_file` | `package.json` |
| `@fastify/ajv-compiler` | 4.0.7 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@fastify/deepmerge` | 3.2.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@fastify/error` | 4.2.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@fastify/fast-json-stringify-compiler` | 5.1.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@fastify/forwarded` | 3.1.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@fastify/merge-json-schemas` | 0.2.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@fastify/proxy-addr` | 5.1.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@fastify/rate-limit` | 11.2.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@gltf-transform/core` | 4.5.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@gltf-transform/extensions` | 4.5.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/3d-tiles` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/3d-tiles/node_modules/long` | 5.3.2 | `Apache-2.0` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/compression` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/core` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/crypto` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/draco` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/geoarrow` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/gis` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/gis/node_modules/@mapbox/vector-tile` | 1.3.1 | `BSD-3-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/gis/node_modules/pbf` | 3.3.0 | `BSD-3-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/gltf` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/images` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/loader-utils` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/math` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/mvt` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt`<br>`LICENSE-2.txt`<br>`LICENSE-3.txt` |
| `@loaders.gl/mvt/node_modules/pbf` | 3.3.0 | `BSD-3-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/schema` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/schema-utils` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/terrain` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/textures` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/textures/node_modules/ktx-parse` | 0.7.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/tiles` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/wms` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/worker-utils` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/xml` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@loaders.gl/zip` | 4.5.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@lukeed/ms` | 2.0.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@luma.gl/core` | 9.4.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@luma.gl/engine` | 9.4.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@luma.gl/gltf` | 9.4.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@luma.gl/gltf/node_modules/@loaders.gl/core` | 4.4.5 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@luma.gl/gltf/node_modules/@loaders.gl/draco` | 4.4.5 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@luma.gl/gltf/node_modules/@loaders.gl/gltf` | 4.4.5 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@luma.gl/gltf/node_modules/@loaders.gl/images` | 4.4.5 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@luma.gl/gltf/node_modules/@loaders.gl/loader-utils` | 4.4.5 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@luma.gl/gltf/node_modules/@loaders.gl/schema` | 4.4.5 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@luma.gl/gltf/node_modules/@loaders.gl/schema-utils` | 4.4.5 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@luma.gl/gltf/node_modules/@loaders.gl/worker-utils` | 4.4.5 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@luma.gl/gpgpu` | 9.4.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@luma.gl/shadertools` | 9.4.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@luma.gl/webgl` | 9.4.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@luma.gl/webgpu` | 9.4.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@mapbox/jsonlint-lines-primitives` | 2.0.3 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@mapbox/martini` | 0.2.0 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@mapbox/point-geometry` | 0.1.0 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@mapbox/tiny-sdf` | 2.3.0 | `BSD-2-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@mapbox/unitbezier` | 1.0.0 | `BSD-2-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@mapbox/vector-tile` | 3.0.0 | `BSD-3-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@mapbox/vector-tile/node_modules/@mapbox/point-geometry` | 1.1.0 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@maplibre/geojson-vt` | 6.3.3 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@maplibre/maplibre-gl-style-spec` | 26.9.0 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@maplibre/mlt` | 1.3.0 | `(MIT OR Apache-2.0)` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@maplibre/mlt/node_modules/@mapbox/point-geometry` | 1.1.0 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@maplibre/vt-pbf` | 4.3.3 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@maplibre/vt-pbf/node_modules/@mapbox/point-geometry` | 1.1.0 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@math.gl/core` | 4.1.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@math.gl/culling` | 4.1.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@math.gl/geospatial` | 4.1.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@math.gl/polygon` | 4.1.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@math.gl/sun` | 4.1.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@math.gl/types` | 4.1.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@math.gl/web-mercator` | 4.1.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@nodable/entities` | 3.1.0 | `MIT` | runtime | `metadata_only_no_license_file` | `package.json` |
| `@petamoriken/float16` | 3.9.3 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@pinojs/redact` | 0.4.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@playwright/test` | 1.65.0 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@probe.gl/env` | 4.1.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@probe.gl/log` | 4.1.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@probe.gl/stats` | 4.1.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@turf/boolean-clockwise` | 5.1.5 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@turf/clone` | 5.1.5 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@turf/helpers` | 5.1.5 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@turf/invariant` | 5.2.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@turf/meta` | 5.2.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@turf/rewind` | 5.1.5 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@types/better-sqlite3` | 9.6.0 | `MIT` | development | `verified_upstream_tarball` | `LICENSE.txt` |
| `@types/brotli` | 1.3.5 | `MIT` | runtime-optional | `verified_upstream_tarball` | `LICENSE.txt` |
| `@types/crypto-js` | 4.2.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@types/geojson` | 7946.0.16 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@types/geojson-vt` | 3.2.5 | `MIT` | development | `verified_upstream_tarball` | `LICENSE.txt` |
| `@types/node` | 24.19.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@types/offscreencanvas` | 2019.7.3 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@types/pako` | 1.0.7 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `@types/vt-pbf` | 3.1.1 | `MIT` | development | `verified_upstream_tarball` | `LICENSE.txt` |
| `@types/yauzl` | 3.4.0 | `MIT` | development | `verified_upstream_tarball` | `LICENSE.txt` |
| `@typescript/typescript-aix-ppc64` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-darwin-arm64` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-darwin-x64` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-freebsd-arm64` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-freebsd-x64` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-linux-arm` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-linux-arm64` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-linux-loong64` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-linux-mips64el` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-linux-ppc64` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-linux-riscv64` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-linux-s390x` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-linux-x64` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-netbsd-arm64` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-netbsd-x64` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-openbsd-arm64` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-openbsd-x64` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-sunos-x64` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-win32-arm64` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@typescript/typescript-win32-x64` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `@webgpu/types` | 0.1.74 | `BSD-3-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `a5-js` | 0.10.1 | `Apache-2.0` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `abstract-logging` | 2.0.1 | `MIT` | runtime | `metadata_only_no_license_file` | `package.json` |
| `ajv` | 8.20.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `ajv-formats` | 3.0.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `ajv/node_modules/fast-uri` | 3.1.9 | `BSD-3-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `anynum` | 1.0.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `apache-arrow` | 21.2.0 | `Apache-2.0` | runtime | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `apache-arrow/node_modules/@types/node` | 25.9.9 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `atomic-sleep` | 1.0.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `avvio` | 9.3.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `base64-js` | 1.5.1 | `MIT` | runtime-optional | `verified_upstream_tarball` | `LICENSE.txt` |
| `better-sqlite3` | 13.2.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `bidi-js` | 1.1.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `brotli` | 1.3.3 | `MIT` | runtime-optional | `metadata_only_no_license_file` | `package.json` |
| `buf-compare` | 1.0.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `buffer-crc32` | 1.0.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `charenc` | 0.0.2 | `BSD-3-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `cookie` | 2.0.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `core-assert` | 0.2.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `core-util-is` | 1.0.3 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `crypt` | 0.0.2 | `BSD-3-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `deep-strict-equal` | 0.2.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `dequal` | 2.0.3 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `draco3d` | 1.5.7 | `Apache-2.0` | runtime | `metadata_only_no_license_file` | `package.json` |
| `earcut` | 2.2.4 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `esbuild` | 0.28.2 | `MIT` | development | `verified_upstream_tarball` | `LICENSE.txt` |
| `fast-check` | 4.10.2 | `MIT` | development | `verified_upstream_tarball` | `LICENSE.txt` |
| `fast-decode-uri-component` | 1.0.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `fast-deep-equal` | 3.1.3 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `fast-json-stringify` | 7.1.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `fast-querystring` | 1.1.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `fast-uri` | 4.2.3 | `BSD-3-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `fast-xml-builder` | 1.3.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `fast-xml-parser` | 5.12.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `fastify` | 5.12.8 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `fastify-plugin` | 6.0.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `fastq` | 1.20.3 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `fflate` | 0.8.3 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `find-my-way` | 9.10.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `flatbuffers` | 25.9.23 | `Apache-2.0` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `geojson-vt` | 5.0.4 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `geotiff` | 3.0.5 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `geotiff/node_modules/pako` | 2.2.0 | `(MIT AND Zlib)` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `gl-matrix` | 3.4.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `h3-js` | 4.5.0 | `Apache-2.0` | runtime | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `ieee754` | 1.2.1 | `BSD-3-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `immediate` | 3.0.6 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `inherits` | 2.0.4 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `ip-address` | 10.7.6 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `ipaddr.js` | 2.5.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `is-buffer` | 1.1.6 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `is-error` | 2.2.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `is-unsafe` | 2.0.3 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `isarray` | 1.0.0 | `MIT` | runtime | `metadata_only_no_license_file` | `package.json` |
| `json-schema-ref-resolver` | 3.0.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `json-schema-traverse` | 1.0.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `json-stringify-pretty-compact` | 4.0.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `json-with-bigint` | 3.5.12 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `jszip` | 3.10.2 | `(MIT OR GPL-3.0-or-later)` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `kdbush` | 4.1.0 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `ktx-parse` | 1.1.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `lerc` | 3.0.0 | `Apache-2.0` | runtime | `metadata_only_no_license_file` | `package.json` |
| `lie` | 3.3.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `light-my-request` | 6.8.0 | `BSD-3-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `long` | 3.2.0 | `Apache-2.0` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `lz4js` | 0.2.0 | `ISC` | runtime-optional | `metadata_only_no_license_file` | `package.json` |
| `maplibre-gl` | 6.19.0 | `BSD-3-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `maplibre-gl/node_modules/@mapbox/point-geometry` | 1.1.0 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `maplibre-gl/node_modules/earcut` | 3.2.4 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `md5` | 2.3.0 | `BSD-3-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `meshoptimizer` | 1.3.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `mgrs` | 1.0.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `minimist` | 1.2.8 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `mjolnir.js` | 3.1.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `murmurhash-js` | 1.0.0 | `MIT` | runtime | `metadata_only_no_license_file` | `package.json` |
| `node-addon-api` | 8.9.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `on-exit-leak-free` | 2.1.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `pako` | 1.0.11 | `(MIT AND Zlib)` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `parse-headers` | 2.0.6 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `path-expression-matcher` | 1.6.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `pbf` | 5.2.0 | `BSD-3-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `pend` | 1.2.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `pino` | 10.4.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `pino-abstract-transport` | 3.0.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `pino-std-serializers` | 7.1.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `playwright` | 1.65.0 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `playwright-core` | 1.65.0 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt` |
| `pmtiles` | 4.5.0 | `BSD-3-Clause` | runtime | `metadata_only_no_license_file` | `package.json` |
| `potpack` | 2.1.0 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `process-nextick-args` | 2.0.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `process-warning` | 5.1.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `proj4` | 2.23.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `property-graph` | 4.1.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `protocol-buffers-schema` | 3.6.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `pure-rand` | 8.4.2 | `MIT` | development | `verified_upstream_tarball` | `LICENSE.txt` |
| `quick-format-unescaped` | 4.0.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `quick-lru` | 6.1.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `quickselect` | 3.0.0 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `readable-stream` | 2.3.8 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `real-require` | 1.0.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `require-from-string` | 2.0.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `resolve-protobuf-schema` | 2.1.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `ret` | 0.5.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `reusify` | 1.1.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `rfdc` | 1.4.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `safe-buffer` | 5.1.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `safe-regex2` | 5.1.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `safe-stable-stringify` | 2.5.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `secure-json-parse` | 4.1.1 | `BSD-3-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `semver` | 7.8.5 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `set-cookie-parser` | 3.1.3 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `setimmediate` | 1.0.5 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `snappyjs` | 0.6.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `sonic-boom` | 4.2.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `split2` | 4.2.0 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `string_decoder` | 1.1.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `strnum` | 2.5.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `thread-stream` | 4.2.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `tinyqueue` | 3.0.0 | `ISC` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `toad-cache` | 3.7.4 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `tslib` | 2.8.1 | `0BSD` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `typescript` | 7.0.2 | `Apache-2.0` | development | `verified_upstream_tarball` | `LICENSE.txt`<br>`NOTICE.txt`<br>`License-2.txt` |
| `undici-types` | 7.24.6 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `util-deprecate` | 1.0.2 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `vt-pbf` | 3.1.3 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `vt-pbf/node_modules/@mapbox/vector-tile` | 1.3.1 | `BSD-3-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `vt-pbf/node_modules/pbf` | 3.3.0 | `BSD-3-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `web-worker` | 1.5.0 | `Apache-2.0` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `wkt-parser` | 1.9.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `xml-naming` | 0.3.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `xml-utils` | 1.10.2 | `CC0-1.0` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `yauzl` | 3.4.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `yazl` | 3.3.1 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `zod` | 4.6.7 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `zstd-codec` | 0.1.5 | `MIT` | runtime-optional | `metadata_only_no_license_file` | `package.json` |
| `zstddec` | 0.2.0 | `MIT AND BSD-3-Clause` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |
| `zustand` | 5.1.0 | `MIT` | runtime | `verified_upstream_tarball` | `LICENSE.txt` |

Re-verify with `node scripts/verify-npm-notices.js` (offline) or refresh evidence with `--update`.
