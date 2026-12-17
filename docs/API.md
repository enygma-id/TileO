# TileO HTTP API

This guide describes the HTTP endpoints provided by the TileO application in this repository. Use the [OpenAPI specification](../openapi.yaml) for machine-readable interface definitions, and the [API playground](http://localhost:8090/docs) when running TileO locally. For application setup, see [Installation](INSTALLATION.md) and [Tools & Prerequisites](TOOLS.md).

The server accepts job submissions asynchronously. A successful submission creates a persisted job; inspect its status before requesting generated artifacts. Endpoint availability and output types depend on the submitted data and selected workflow.

Base URL: `http://localhost:8090`

Interactive API documentation and Playground: `http://localhost:8090/docs`  
Raw OpenAPI specification: `http://localhost:8090/openapi.yaml`

For raw uploads, successful job creation returns `202 Accepted` while conversion proceeds in the worker. Poll the job endpoint for completion rather than assuming the upload response means conversion is finished.

## Authentication

Localhost works without a token by default. When `TILEO_API_TOKEN` is set, send either:

```http
Authorization: Bearer <token>
```

or create a browser session:

```sh
curl -c cookies.txt -H 'Content-Type: application/json' \
  -d '{"token":"<token>"}' \
  http://localhost:8090/api/session
```

The token is a shared administrator credential: it can create and delete jobs, read source data and logs, and download results. Generate it randomly with at least 128 bits of entropy. Browser sessions last 12 hours but become invalid immediately when `TILEO_API_TOKEN` changes. End the current session with:

```sh
curl -b cookies.txt -X POST http://localhost:8090/api/session/logout
```

Sign-in attempts are rate limited. For HTTPS behind a reverse proxy, set `TILEO_PUBLIC_ORIGIN=https://...` or `TILEO_SECURE_COOKIES=1` so session cookies always carry `Secure`.

## Health and status

```http
GET /healthz
GET /api/status
```

`/api/status` returns the application version, worker heartbeat state, available tools, free disk space, upload limit, and basemap settings.

## Create a job from a public or authenticated URL

URL-based inspection accepts a public HTTPS URL or a presigned/authenticated URL. With presigned URLs, authorization is carried by the URL signature rather than raw access keys entered in the browser. This workflow supports standalone `.tif`/`.tiff` COG objects that support HTTP Range and return an ETag.

```http
POST /api/storage/inspect
Content-Type: application/json

{"url":"https://storage.example.com/bucket/source.tif","readMode":"auto"}
```

The URL may contain S3/MinIO presigned query parameters. TileO keeps the complete URL internally for the job but removes the query string from API responses and redacts it from process logs. The URL must remain valid through queueing and processing; after it expires, inspect a newly signed URL and create a new job. Inspection performs a small range probe and bounded GDAL metadata inspection. It returns an `inspectionId`, detected raster metadata, ETag/size identity, and the selected `remote` or `stage` strategy. Use it within 30 minutes:

```http
POST /api/jobs/from-source
Content-Type: application/json

{"inspectionId":"<uuid>","options":{"minZoom":0,"maxZoom":14,"tileFormat":"webp"}}
```

For numeric PNG tiles from a COG, use the following options. Band indices start at 1. Vector jobs accept earth-relative eastward and northward components in that order.

```json
{
  "inspectionId": "<uuid>",
  "preflightOnly": true,
  "options": {
    "pipeline": "scientific",
    "scientificOutput": "encoded-tiles",
    "preset": "wind-surface",
    "bands": [3, 4],
    "minZoom": 0,
    "maxZoom": 5,
    "exportPmtiles": true
  }
}
```

Preflight returns the resolved encoding, source band metadata and tile estimate. Omit `preflightOnly` to enqueue the job. For a local COG, upload it to `POST /api/inspect` and pass the returned `inspectionId` and the same `options` through the query on `POST /api/jobs`. Encoded jobs use the embedded EPSG:4326 or EPSG:3857 CRS. Without `maxZoom`, TileO uses the native zoom estimate when available.

Completed jobs serve numeric RGBA PNG on `/api/jobs/{id}/tiles/{z}/{x}/{y}`. Query `/api/jobs/{id}/tilejson` for profile, parameter units, ranges and byte order in `raster_layers`. Alpha 0 marks NoData and alpha 255 marks valid samples. The default download is MBTiles. Use `?file=pmtiles` when the job requested PMTiles. The console uses TileJSON to color scalar values or vector magnitude. Open the job preview and point to a location or tap the map to read the value with its unit. NoData stays transparent.

`auto` defaults to conditional staging. Direct URL range reading is offered only when the URL pins an S3 `versionId`; otherwise mixed-version reads cannot be ruled out. Staging uses `If-Match` with the inspected ETag and fails if the object changed. Its effective size limit is the smaller of `TILEO_MAX_REMOTE_STAGE_MB` and `TILEO_MAX_SCRATCH_MB`; free-disk preflight reserves the input size before transfer. Output and the configured disk reserve still need additional space.

Public internet URLs must use HTTPS and cannot resolve to local/private addresses. For an intentional private MinIO or development HTTP endpoint, the administrator must add its exact hostname to `TILEO_REMOTE_URL_HOSTS` on both API and worker.

Administrators can also configure a server-side connection registry:

```http
GET /api/storage/connections
POST /api/storage/inspect

{"connectionId":"archive","bucket":"gis-data","key":"cog/source.tif","readMode":"auto"}
```

Example server configuration (keep it in `.env` or a deployment secret store):

```json
[{"id":"archive","name":"GIS Archive","region":"ap-southeast-1","accessKeyId":"...","secretAccessKey":"...","allowedBuckets":["gis-data"],"allowedPrefixes":["cog/"],"allowUnversionedRemote":false}]
```

For registry-based MinIO, add an HTTPS `endpoint` and `forcePathStyle:true`. HTTP additionally requires `allowInsecure:true` and is intended only for controlled development networks.

Each registry entry declares `auth`: `static` (keys in server config, as above), `iam` (instance/task-role credentials, optionally assuming a `roleArn` with `externalId` via STS AssumeRole — no AWS SDK required), `byoc` (no server keys; each caller registers their own), or `public` (unsigned requests). For `iam` with a role:

```json
[{"id":"secure","name":"Secure Archive","auth":"iam","region":"ap-southeast-1","roleArn":"arn:aws:iam::123456789012:role/TileOReader","externalId":"<external-id>","allowedBuckets":["gis-data"],"allowedPrefixes":["cog/"]}]
```

For a `byoc` connection, or any S3-compatible bucket you own (R2, Spaces, MinIO, Supabase), register keys first — they are sealed with `TILEO_CREDENTIAL_KEY`, bound to your session, and never returned by the API:

```http
POST /api/storage/credentials
Content-Type: application/json

{"endpoint":"https://s3.example.com","region":"auto","bucket":"my-bucket","accessKeyId":"<key>","secretAccessKey":"<secret>","ttlSeconds":3600}
```

For AWS IAM Role integration, query `GET /api/storage/iam-info` to obtain TileO's AWS Account ID and External ID. After creating the role with trust and `s3:GetObject` policies in your AWS account, register the role:

```http
POST /api/storage/credentials
Content-Type: application/json

{"roleArn":"arn:aws:iam::123456789012:role/TileOReader","bucket":"my-bucket","region":"us-east-1","ttlSeconds":3600}
```

```http
POST /api/storage/inspect
Content-Type: application/json

{"credentialId":"<uuid>","key":"cog/source.tif","readMode":"auto"}
```

`GET /api/storage/credentials` lists your registrations (scope and expiry only); `DELETE /api/storage/credentials/{id}` revokes one. Credentials expire after `ttlSeconds` (default 15 minutes, at most 90 days for recurring syncs) and cannot be spent by another session. BYOC endpoints require HTTPS on a public host unless the exact host is allowlisted by `TILEO_REMOTE_URL_HOSTS`, which also permits `http://` and private/LAN addresses for self-hosted MinIO; `TILEO_BYOC_ALLOW_HTTP=1` relaxes this for loopback local development.

## Create a conversion job

```sh
curl -X POST \
  --data-binary @source.tif \
  -H 'Content-Type: application/octet-stream' \
  'http://localhost:8090/api/jobs?filename=source.tif&options=%7B%22minZoom%22%3A0%2C%22maxZoom%22%3A18%2C%22tileFormat%22%3A%22webp%22%2C%22quality%22%3A80%7D'
```

Supported input extensions include GeoTIFF, GeoJSON, GeoPackage, FlatGeobuf, zipped Shapefile, common raster formats, MBTiles, PMTiles, GLB, and ZIP-packaged 3D Tiles. Conversion inputs use `POST /api/jobs`; already tiled MBTiles preview uses the Quick Open endpoint below.

For a self-contained GLB 2.0 file, pass `filename=model.glb` and JSON options with `latitude` (-90 to 90), `longitude` (-180 to 180), `height` (WGS84 ellipsoid meters), and optional `heading` (degrees clockwise from north, default 0; model forward is local +Y). The web form reads placement from metadata that explicitly declares WGS84/EPSG:4979; missing placement must be entered manually. This creates a 3D Tiles 1.1 package. Small models use one GLB; larger models automatically use a simplified root LOD and spatial child GLBs. Set `exportB3dm=true`, or choose B3DM in the advanced 3D form, to add the compatibility output. `GET /api/jobs/{id}/download` returns the modern ZIP containing `tileset.json` and its `tiles/*.glb` content. Use `?file=b3dm` to download the separate 3D Tiles 1.0 ZIP whose hierarchy and LOD are identical but whose tile content is wrapped as B3DM. The main MapLibre map previews the 1.1 package through deck.gl. Preview files are served below `/api/jobs/{id}/3d/` after the job succeeds.

For a single B3DM version 1 tile with an embedded, self-contained GLB 2.0, upload `filename=model.b3dm` directly to `POST /api/jobs` using the GLB placement options above. TileO uses the embedded GLB to build a new tileset at the supplied position. Tileset transforms and B3DM feature and batch tables are outside this conversion. `GET /api/jobs/{id}/source` returns the extracted GLB and `GET /api/jobs/{id}/raw` returns the original B3DM.

For an existing 3D Tiles package, upload a ZIP with one root `tileset.json` and its relative GLB, B3DM, or nested tileset files. Use either a direct `POST /api/jobs` upload or `POST /api/inspect` followed by job creation with the returned `inspectionId`. The importer supports legacy asset.version 0.0 and 3D Tiles 1.0 and 1.1 with explicit tile hierarchies, one content file per tile, and embedded GLB resources. Open the manifest at `GET /api/jobs/{id}/3d/tileset.json` and resolve its content paths relative to that URL. The default download returns the original ZIP bytes. The preview can open over a detailed tile region when the manifest declares one. It interprets clearly identifiable absolute Earth-fixed child transforms relative to the parent for rendering. This adjustment applies to the preview. The API serves the source manifest.

Options:

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `minZoom` | integer | `0` | 0–22 |
| `maxZoom` | integer | `18` | 0–22 |
| `tileFormat` | string | `webp` | `webp`, `png`, or `jpeg` |
| `quality` | integer | `80` | 1–100 |
| `sourceCrs` | string/null | `null` | EPSG form, for example `EPSG:32750` |
| `layer` | string/null | `null` | Required when a vector file has multiple layers |
| `vectorPreset` | string | `density` | `density` adapts to geometry: points cluster, lines/polygons drop-densest; wide zoom spans coarsen low-zoom detail. `preserve` keeps all features (`-r1`) and is extent-gated for >100k features (dynamic floor, ~20k features/tile budget). Both clip and quantize geometry. |
| `vectorEngine` | string | `auto` | `auto`, `tippecanoe`, or `gdal`. Auto falls back only when Tippecanoe cannot start and Density is selected. GDAL + Preserve is rejected. GDAL fallback inherits the resolved tile budget. |
| `includeProperties` | string[]/null | `null` (all) | Keep only these vector attributes; `[]` produces pure geometry. Unknown names are rejected against inspection. Names are case-sensitive and preserved exactly, including case-only variants (`id` vs `ID`). Shrinks tiles 30–50% on wide cadastral schemas. |
| `maxTileBytes` | integer/null | `500000` (density) | 50000–10000000. Explicit `--maximum-tile-bytes`; Preserve honors it when set, otherwise stays unlimited. |
| `maxTileFeatures` | integer/null | `200000` (density) | 1000–1000000. Explicit `--maximum-tile-features`. |

## Jobs

Elevation GeoTIFF jobs use an explicit, separate options object. For lossless COG:

```json
{"pipeline":"elevation","elevationOutput":"cog","elevationKind":"dtm"}
```

For a single-band numeric raster whose values are measurements rather than
heights, create a lossless scientific COG instead:

```json
{"pipeline":"scientific","rasterPurpose":"scientific"}
```

For COG plus Terrain-RGB MBTiles:

```json
{"pipeline":"elevation","elevationOutput":"terrain-rgb","elevationKind":"dtm","elevationUnit":"m","heightReference":"orthometric","terrainNoDataHeight":0,"minZoom":0,"maxZoom":12}
```

Pass this JSON URL-encoded in `options` to `POST /api/jobs`, optionally with an `inspectionId`. `elevationKind` is `dem` (default), `dsm`, or `dtm`. `elevationUnit` is `unknown` (default), `m`, or `ft` (international feet). `heightReference` is `unknown` (default), `ellipsoid`, or `orthometric`. Terrain requires explicit units and height reference and a finite `terrainNoDataHeight` in meters. Terrain-RGB accepts -10000 to 1667721.5 m; Terrarium accepts -32768 to 32767.99609375 m. The example's zero fill is a display choice, not a declaration that missing data is sea level. Native maximum zoom, coverage and resource limits are checked by the worker.

COG preserves source units, raw values, scale/offset and NoData; full-resolution pixel bytes are compared with SHA-256 after conversion. Declared unit/reference are annotations, not a vertical transformation. `sourceCrs` can assign a CRS for COG-only output. A scientific COG has no terrain endpoint and its values are never converted to meters. Terrain requires the correct embedded CRS, an extent within Web Mercator limits and no antimeridian crossing. Recognized source units and vertical references must match the requested options. It applies source scale/offset, converts feet to meters, and checks the resulting minimum/maximum against the selected encoding before generating tiles. Terrain-RGB encoding precision is 0.1 m; the source accuracy and resampling error are separate.

```http
GET /api/jobs/:id/cog
GET /api/jobs/:id/cog              Range: bytes=0-16383
GET /api/jobs/:id/tilejson
GET /api/jobs/:id/download?file=cog
GET /api/jobs/:id/download?file=terrain
```

`/cog` supports single HTTP byte ranges, returns `206` with `Content-Range`, and returns `416` for invalid or unsatisfiable ranges. `/tilejson` advertises XYZ terrain URLs, bounds, zooms and `encoding: mapbox` or `terrarium`; a MapLibre source must use `type: raster-dem`. Terrain tiles use the existing `/tiles/:z/:x/:y` endpoint. COG-only jobs have no PNG tiles. Default download returns TIFF for COG-only jobs, or an elevation ZIP for terrain jobs (COG, MBTiles and manifest). Endpoints use the existing authentication and same-origin rules; downloaded files can be hosted separately with the appropriate CORS/Range configuration.

```http
GET    /api/jobs
GET    /api/jobs/:id
POST   /api/jobs/:id/cancel
POST   /api/jobs/:id/retry
DELETE /api/jobs/:id
GET    /api/jobs/:id/log
GET    /api/jobs/:id/download
GET    /api/jobs/:id/3d/tileset.json
GET    /api/jobs/:id/3d/tiles/:file
GET    /api/jobs/:id/tiles/:z/:x/:y
```

Only `SUCCEEDED` jobs expose downloads and tiles. `DELETE` removes terminal jobs and their input, output, log, and scratch files. Queued or running jobs must be cancelled or completed first.

Use `GET /api/jobs?page=2&pageSize=20&q=jakarta&status=SUCCEEDED&pipeline=elevation` to search and paginate jobs on the server. The response contains `jobs`, `page`, `pageSize`, and `total` (the count after filters). Page numbers start at 1, page size defaults to 20 and accepts 1–100, and pages beyond the last result have an empty `jobs` array.

`q` searches job ID, project name, filename, status, stage, error code, and error message by case-insensitive substring. Exact filters include `status`, `pipeline` (`elevation`, `scientific`, or `elevation-group`), and `groupId` (elevation group UUID, matching publish and output jobs). Filters combine with AND. Without supported query parameters, the endpoint returns the latest 100 jobs as an array.

Set the optional `projectName` query parameter on `POST /api/jobs` or the `projectName` JSON field on `POST /api/jobs/from-source` to give the job a display name of up to 100 characters. The response includes `projectName` when supplied. The source filename is retained in `filename`.

Rename an existing job with `PATCH /api/jobs/:id` and a body such as `{"projectName":"Survei Yogyakarta"}`. Send `null` or an empty string to show the filename again. The job's ID and files do not change. Elevation-group jobs are renamed through their group.

Download the untouched input of any job with `GET /api/jobs/:id/raw`. It is sent as `application/octet-stream` with an attachment filename and supports HTTP Range. Use `GET /api/jobs/:id/source` only when you need the GeoTIFF or GLB path that the viewer uses.

Poll a job with `GET /api/jobs/:id` until `status` is `SUCCEEDED`, `FAILED`, or `CANCELLED`.

Vector jobs carry a per-attempt batch summary in `metadata.batch` (also rendered in the UI result line as `batch file|stream … · N features · M batches`, or `fallback …` when the GDAL fallback ran):

```json
{"mode":"on","delivery":"stream","active":true,"stream":true,"normalization":"ogr",
 "featureCount":150000,"batchCount":15,"bytesNormalized":22166688,"fallback":null,
 "normalizeMs":0,"tileMs":5026,"peakMemoryBytes":41451520,"peakScratchBytes":123456789}
```

`mode`/`delivery` are frozen at attempt start (a mid-attempt config change never applies; rollback with `off` + restart takes effect on the next job). While running, `stage` carries progress such as `Vector: processed batch 3/15 (30,000 features)`; updates are throttled to ~1 Hz plus a final flush. Batch totals can be estimates until byte-limited grouping finishes. Batch policy is operator configuration, not a per-job option: `TILEO_VECTOR_BATCH_MODE` (`off`/`auto`/`on`, default `off`), `TILEO_VECTOR_BATCH_FEATURES` (default 10000), `TILEO_VECTOR_BATCH_MB` (default 16), `TILEO_VECTOR_MAX_FEATURE_MB` (default 16), `TILEO_VECTOR_BATCH_DELIVERY` (`file`/`stream`, default `file`). Qualified adapters include GeoJSON/GeoJSONL, GPKG, FGB and GDAL-recognized ZIP Shapefile. KML remains legacy in `auto` and is rejected in strict `on`. The fallback string can be `legacy:unqualified-driver:<driver>` as well as `gdal:tippecanoe-missing`. Streaming `normalizeMs`/`tileMs` overlap, `peakMemoryBytes` is nullable sampling, and `peakScratchBytes` excludes open-unlinked files. See [Operations](OPERATIONS.md) and [Vector Batching](VECTOR_BATCHING.md) for configuration boundaries and supported operation.

## Elevation groups and BBOX subsets

An elevation group is one area or project. It holds several GeoTIFF/COG files, each assigned to one kind — `dem`, `dsm` or `dtm` — and publishes one lossless COG mosaic per kind. API clients then request a numeric GeoTIFF for a WGS84 BBOX from the kind they choose.

```http
POST   /api/elevation-groups                              {"name":"Alun-alun","files":["dtm-west.tif","dtm-east.tif","dsm.tif"]}
POST   /api/elevation-groups/:groupId/files/:fileId       (application/octet-stream, one file per request)
POST   /api/elevation-groups/:groupId/plan                (manifest; dry run)
POST   /api/elevation-groups/:groupId/publish             (manifest; 202 with jobId)
GET    /api/elevation-groups?page=1&pageSize=20
GET    /api/elevation-groups/:groupId
GET    /api/elevation-groups/:groupId/layers/:kind/subset?bbox=w,s,e,n&width=W&height=H
GET    /api/elevation-groups/:groupId/layers/:kind/cog    (HTTP Range)
DELETE /api/elevation-groups/:groupId
```

**Upload.** Creating a draft returns a `fileId` and `uploadUrl` per file. Stream each file to its slot. The server stages it privately, checks the TIFF signature and the GDAL driver, and inspects it: one numeric band, north-up affine grid, embedded CRS, self-contained file, finite scale/offset, NoData or internal mask, and vertical CRS. Only then does it move the file into the group. A rejected file returns `422` with `fileId`, `filename` and a reason code such as `NOT_NORTH_UP`, `BAND_COUNT` or `NOT_SELF_CONTAINED`. If a transfer is interrupted, send the same file to the same slot again. `DELETE /api/elevation-groups/:groupId/files/:fileId` removes a slot from a draft. At most two uploads run at once (`429 UPLOAD_BUSY`). Drafts without activity expire after `TILEO_ELEVATION_DRAFT_HOURS` (default 24).

**Manifest.** `fileIds` is the priority order. Where valid pixels overlap, the last file wins. NoData and masked pixels let lower-priority sources show through. Gaps that no source covers stay invalid, and a valid elevation of `0` stays valid.

```json
{"layers":{
  "dtm":{"fileIds":["<west>","<east>"],"unit":"m","heightReference":"orthometric","verticalDatum":"EGM2008 geoid"},
  "dsm":{"fileIds":["<dsm>"]}
}}
```

Within one kind, every source must share:

- an equivalent horizontal CRS;
- the pixel size;
- an origin aligned to whole pixels;
- the data type and scale/offset;
- a compatible unit, height reference and vertical datum.

DEM, DSM and DTM in the same group may use different grids and cover different areas. Unit, height reference and datum come from file metadata (band unit, compound vertical CRS, 3D ellipsoidal CRS). Declarations only fill gaps in that metadata, and a declaration that contradicts it is rejected. Orthometric heights need a vertical datum, from metadata or a declaration, and two orthometric sources with different datums are rejected (`VERTICAL_DATUM_CONFLICT`). Every uploaded file must be `READY` and assigned to exactly one kind. `POST …/plan` returns the same checks without publishing: mosaic width × height, coverage, overlaps, the NoData policy and every issue with its `fileIds`.

**Publish.** Publishing freezes the manifest, the file hashes and the priority order, and creates the publish job in the same transaction. An identical repeated request returns the same `jobId`; a different manifest returns `409 GROUP_FROZEN`. Track progress, cancel or retry through `/api/jobs/:jobId`. A retry reuses the frozen manifest and re-checks each source's SHA-256. The worker composes each kind on its exact source grid with nearest sampling. The mosaic keeps the original samples and scale/offset, and writes a COG with an internal mask. The NoData value is kept only when every source shares one; otherwise the output is mask-only. Before a group becomes `READY`, the published pixels are compared exactly with the prioritised sources: the whole mosaic up to 1,048,576 pixels, otherwise windows at every source's seams, corners and centre. Group status is `DRAFT`, `QUEUED`, `PUBLISHING`, `READY`, `FAILED` or `CANCELLED`. Delete a group (not its job) to remove sources, job, logs and outputs together.

**Subset.**

```sh
curl --get 'http://localhost:8090/api/elevation-groups/GROUP_ID/layers/dtm/subset' \
  --data-urlencode 'bbox=106.80,-6.25,106.90,-6.15' \
  --data-urlencode 'width=1024' \
  --data-urlencode 'height=1024' \
  --output dtm-subset.tif
```

- `bbox` is required as `west,south,east,north` in WGS84 degrees. Empty, non-finite, out-of-range, inverted and zero-area values return `400`. A BBOX that crosses the antimeridian (`west > east`) returns `400 BBOX_CROSSES_ANTIMERIDIAN`; request each side separately.
- `width` and `height` are required positive integers. The output is a single-band GeoTIFF in EPSG:4326 whose outer pixel edges equal the BBOX. Pixels are sampled nearest-neighbour from full resolution, never from overviews. Only horizontal coordinates are transformed (`-novshift`). The band keeps the data type, scale/offset and unit. The internal mask marks valid pixels. Metadata records `TILEO_ELEVATION_KIND`, `TILEO_DECLARED_UNIT`, `TILEO_HEIGHT_REFERENCE`, `TILEO_VERTICAL_DATUM`, `TILEO_BBOX` and `TILEO_RESAMPLING`.
- `200 image/tiff` when at least one output pixel is valid. With partial coverage the grid still follows the BBOX, and pixels outside the coverage are invalid. `204` with an empty body when the BBOX misses the layer or every pixel of the requested grid is invalid.
- `400` invalid parameters, `404` unknown group or a kind the group does not have, `409 GROUP_NOT_READY`, `413 SUBSET_TOO_LARGE`, `429 SUBSET_BUSY`, `504 SUBSET_TIMEOUT`. Authentication and the error format are the same as for the rest of the API.

### Areas of Interest (AOI)

In the console, open **Area of Interest** on a ready elevation group. Draw a polygon or import one WGS 84 GeoJSON feature. You can edit or remove vertices, undo changes, inspect the selected layer extent, save the area under a name, and download the boundary or a raster. Select **Elevation profile** to draw a line, see the profile, and download a CSV.

Paths below are relative to `/api/elevation-groups/:groupId`.

| Method and path | JSON input and result |
| --- | --- |
| `GET /areas` | Returns the group's saved areas as `{areas: [...]}`. |
| `POST /areas` | Send `name` and `geometry`. Returns the saved area with its `id` (201). Send the same geometry with a new name to duplicate it. |
| `PUT /areas/:areaId` | Replace the saved name and geometry. |
| `DELETE /areas/:areaId` | Delete one saved area (204). |
| `POST /layers/:kind/subset` | Send `geometry` or `areaId`, plus integer `width` and `height`. Returns the masked, single-band GeoTIFF. Optional `name` sets the output name. |
| `POST /area-analysis` | Same grid and area fields. Use `mode: "statistics"` or `"bundle"` and a non-empty `kinds` array. Use `mode: "difference"` for a DSM − DTM GeoTIFF. |
| `POST /layers/:kind/profile` | Send LineString `geometry`, integer `width` and `height`, and optionally `samples` (2–512, default 128). Returns samples with distance in metres, longitude, latitude and elevation in the source unit. |

Send a GeoJSON Polygon or MultiPolygon geometry, Feature, or one-feature FeatureCollection in longitude/latitude order. Close each ring. Holes are supported. Polygon parts and holes must be disjoint at their boundaries. Areas spanning 180° or more in longitude and paths crossing the antimeridian must be split. Each request is limited to 64 KiB and 1,000 positions including ring closures. A group can store 100 saved areas. Raster requests use the same size, concurrency, time and authentication settings as BBOX subsets.

Polygon results use an EPSG:4326 grid covering the polygon's bounding box. A pixel is selected according to its centre. The output GeoTIFF's internal mask excludes pixels outside the polygon, inside its holes, or invalid in the source mosaic. Source type, scale, offset, unit and vertical reference follow the BBOX convention. Statistics use physical values after scale and offset. `validPercent` is the fraction of selected centres with valid, finite elevation, as a percentage. Empty statistics are `null`. Profile elevations are sampled from the nearest result grid cell; grid size therefore affects results. Profile distance and the geometry's area and perimeter are spherical approximations.

A ZIP contains `area.geojson`, `manifest.json` and one `<kind>.tif` per requested layer with coverage. The manifest lists missing layers with `file: null`. Difference requires compatible units and vertical references and matching native pixel spacing, horizontal CRS and grid alignment. It writes physical DSM − DTM values as Float64 where both inputs are valid. File outputs return 204 when there are no valid samples for the requested output.

**Workspace example.** A polygon drawn in a workspace is the same AOI geometry. Read the workspace with `GET /api/workspaces/{workspaceId}`, copy `features[i].geometry` for the polygon, and send it to the group's analysis endpoint:

```bash
curl -X POST "$TILEO/api/elevation-groups/$GROUP/area-analysis" \
  -H 'Content-Type: application/json' \
  -d '{"geometry":{"type":"Polygon","coordinates":[[[110.36,-7.80],[110.38,-7.80],[110.38,-7.78],[110.36,-7.78],[110.36,-7.80]]]},"kinds":["dsm","dtm"],"width":512,"height":512,"mode":"bundle"}' \
  -o yogyakarta-aoi.zip
```

The ZIP contains `area.geojson`, `manifest.json` (statistics, grid and CRS), and one GeoTIFF per selected kind. A line drawn in the same workspace uses `POST …/layers/{kind}/profile` and yields the same samples that the console exports as CSV. Save the polygon with `POST …/areas` when it should stay on the group rather than in the workspace.

### Folders, sidecars, ZIP archives and S3 prefixes

All ingestion paths end in the same step: a raster plus its sidecars becomes one self-contained GeoTIFF (band checksums unchanged), which is then inspected and becomes READY, HELD or REJECTED. Each file records its `origin`.

- **Folder / multi-file:** create slots for the GeoTIFFs. Send each slot's sidecars with `PUT …/files/{fileId}/sidecars/{name}` (`.tfw`, `.tifw`, `.wld`, `.prj`, `.aux.xml`, `.msk`, `.ovr`; same base name), then upload the raster. GDAL reads world files, PAM and masks itself; the `.prj` is applied explicitly because the GTiff driver ignores it. Overviews are dropped.
- **ZIP:** `POST …/archive?filename=tiles.zip` with the archive as `application/octet-stream`. Paths are checked before extraction (absolute, `..`, symlinks, duplicates, size limits, compression ratio). OS junk is ignored, and rasters are joined with sidecars from the same folder. The response lists `import.rasters`, `import.sidecars` and `import.skipped`. Extraction runs in the background (`importing` in the group), and publish waits for it.
- **S3 / MinIO prefix:** `POST …/import/s3` with `connectionId` or a session `credentialId`, plus `bucket` and `prefix`. `dryRun: true` lists what would be imported. Without it, the GeoTIFFs and their sidecars are downloaded (`If-Match` on each ETag) and inspected in the background.

A draft may start empty (`"files": []`) and be filled from a ZIP or a prefix.

### Draft preview (block COGs + VRT)

`POST /api/elevation-groups/{groupId}/preview` with a manifest (plus an optional overview `resampling`, default `average`) gives a fast 3D look at a draft before publishing:

- each block becomes its own COG with overviews, stored by SHA-256, so unchanged blocks, other priority orders and revisions reuse it;
- a VRT per kind is built with `gdalbuildvrt -input_file_list` in priority order (the last block wins);
- the group's `preview` reports progress, then per kind a `tiles` template: `/api/elevation-groups/{id}/preview/{kind}/{version}/{z}/{x}/{y}` (Terrain-RGB, cached, `204` outside coverage).

Kinds with CRS, grid, data-type, scale/offset or unit conflicts are refused, exactly as for publishing; missing vertical declarations are not needed for a preview. Masked blocks need GDAL 3.12 or later. The VRT is not verified: publishing builds the verified mosaic COG. The integration tests check that, on GDAL 3.12, the VRT matches the verified mosaic pixel for pixel, masks included.

### Preparing sources in the console

A file whose inspection fails for a reason the server can repair is kept as `HELD` instead of being discarded: no CRS (`MISSING_CRS`), a CRS that cannot place the grid (`MISSING_EXTENT`), or several numeric bands (`BAND_COUNT`). Its `diagnosis` reports the origin, pixel size, whether the coordinates look like degrees or meters, and a suspected wrong CRS label. READY files with a CRS label that contradicts their coordinates carry the same hint as a warning.

`POST /api/elevation-groups/{groupId}/files/{fileId}/prepare` runs one step on a draft file:

| Body | Effect | Pixels |
| --- | --- | --- |
| `{"assignCrs": "EPSG:9470+3855"}` | Assigns or replaces the CRS label (`gdal_translate -a_srs`) | Unchanged; band checksum verified |
| `{"normalize": {"mode": "strip-vertical"}}` | Keeps the horizontal CRS, removes the vertical part | Unchanged; verified |
| `{"noData": -32767}` / `"nan"` / `"none"` | Sets or removes NoData | Unchanged; verified |
| `{"band": 2}` | Keeps one band of a multi-band file | Unchanged; verified |
| `{"resample": {"referenceFileId": "…", "method": "bilinear"}}` | Warps onto the CRS, pixel size, alignment and data type of another READY file, snapped outwards to whole reference pixels | Resampled |
| `{"normalize": {"mode": "reproject", "targetCrs": "EPSG:3857", "method": "bilinear"}}` | Warps to a horizontal CRS | Resampled |

Resampling methods are `bilinear` (recommended for elevation), `cubic`, `cubicspline`, `lanczos`, `average`, `mode` and `near`. Warps never apply a vertical shift. A resample between different vertical datums is refused with `VERTICAL_DATUM_MISMATCH`, because heights would be relabelled without being converted. The first step keeps the uploaded bytes. `POST …/files/{fileId}/reset` restores them and clears the history (`hasOriginal`, `prepared` in the file record). One step runs at a time per server (`TILEO_ELEVATION_PREP_CONCURRENCY`, `429 PREP_BUSY`) within `TILEO_ELEVATION_PREP_SECONDS`.

### Terrain tiles from a layer

`POST /api/elevation-groups/{groupId}/layers/{kind}/tiles` with `{"output": "terrain-rgb" | "terrarium", "minZoom", "maxZoom", "terrainNoDataHeight", "exportPmtiles"}` queues a regular elevation job. The job reads the verified group COG directly instead of rewriting it, and writes lossless 256 px PNG terrain tiles in EPSG:3857 to `terrain.mbtiles`, plus `terrain.pmtiles` on request. Unit and height reference come from the layer; no datum conversion is applied. `layers.{kind}.terrainZoom` suggests a zoom range whose maximum is the native zoom of the mosaic. A deeper `maxZoom` returns `400 EXCESSIVE_ZOOM`, and too many tiles return `413 TILE_LIMIT`.

The job appears under `/api/jobs` and serves `/api/jobs/{id}/tiles/{z}/{x}/{y}` (XYZ, ready for MapLibre `raster-dem` or deck.gl `TerrainLayer` with the matching encoding), `/api/jobs/{id}/tilejson` and `/api/jobs/{id}/download?file=terrain|pmtiles`. The group lists its tile jobs as `outputs` with status and links. Deleting such a job does not affect the group.

### Revising and reprocessing

Published groups are immutable: their COGs, subsets and links keep working. `POST /api/elevation-groups/{groupId}/revise` creates a new draft (`revision`, `revisionOf`) from the stored sources, as hard links when the filesystem allows. The draft's `seed` manifest keeps the kinds, priority and vertical declarations, so a client can add or remove files, prepare them and publish. `{"publish": true}` publishes the revision immediately with the same manifest, for example after a server upgrade. The source group reports `supersededBy` and is deleted independently.

| Setting | Default | Purpose |
| --- | --- | --- |
| `TILEO_ELEVATION_GROUP_MAX_FILES` | 400 | Files per group (up to 5,000) |
| `TILEO_ELEVATION_GROUP_MAX_MB` | 65536 | Total source bytes per group (each file also obeys `TILEO_MAX_UPLOAD_MB`) |
| `TILEO_ELEVATION_GROUP_MAX_PIXELS` | 4,000,000,000 | Mosaic pixels per kind |
| `TILEO_ELEVATION_INSPECT_SECONDS` | 120 | Inspection time per uploaded file |
| `TILEO_ELEVATION_DRAFT_HOURS` | 24 | Draft lifetime without activity |
| `TILEO_ELEVATION_PREP_SECONDS` / `TILEO_ELEVATION_PREP_CONCURRENCY` | 1800 / 1 | Time limit and parallel preparation steps |
| `TILEO_SUBSET_MAX_SIDE` / `TILEO_SUBSET_MAX_PIXELS` | 4096 / 4,194,304 | Subset grid limits |
| `TILEO_SUBSET_CONCURRENCY` / `TILEO_SUBSET_TIMEOUT_SECONDS` | 2 / 60 | Parallel GDAL subset processes and time limit |

If a client disconnects, the subset's GDAL process is stopped and its scratch directory removed. Scratch files are also removed after a successful, failed or interrupted stream.

## Quick Open

```http
POST /api/quick/mbtiles?filename=map.mbtiles
GET  /api/quick/:id/tiles/:z/:x/:y
POST /api/quick/tiff?filename=photo.tif
GET  /api/quick/:id/file
```

`POST /api/quick/mbtiles` accepts an existing MBTiles file and returns a temporary preview id. It does not convert TIFF or create a new tile archive. Uploads are bounded by the global upload limit with incremental disk checks, and archives with more than 5,000,000 tiles are rejected. Previews expire after 30 minutes of inactivity and at most 2 hours after creation; at most 20 MBTiles and 20 TIFF previews are kept.

`POST /api/quick/tiff` accepts georeferenced imagery (Byte or UInt16 grayscale, grayscale with alpha, palette, RGB or RGBA) or single-band numeric elevation (Byte, Int16/UInt16, Int32/UInt32, Float32/Float64) GeoTIFF and returns a temporary streaming id with its georeferencing metadata. `GET /api/quick/:id/file` streams the original file with HTTP Range support so the map renders full-resolution windows on demand without tiling anything.

Job tiles (`/api/jobs/:id/tiles/...`) and Quick Open tiles (`/api/quick/:id/tiles/...`) return `Cache-Control: private, max-age=86400, immutable` with an `ETag` (`If-None-Match` yields `304`); missing tiles return `204` with a short cache header. Concurrent source previews are rate-limited with the `PREVIEW_BUSY` code (HTTP 429).

## Basemap

```http
GET /api/basemap/osm/:z/:x/:y.png
```

## Errors

Errors use this shape:

```json
{"error":{"code":"INVALID_INPUT","message":"..."}}
```

Common codes include `AUTH_REQUIRED`, `INVALID_INPUT`, `INVALID_OPTIONS`, `INVALID_CRS`, `QUEUE_FULL`, `TOOL_MISSING`, `INVALID_STATE`, `NOT_FOUND`, and `DISK_FULL`. Elevation groups add `GROUP_FROZEN`, `GROUP_VALIDATION_FAILED` (with an `issues` array), `GROUP_NOT_READY`, `LAYER_NOT_FOUND`, `INVALID_BBOX`, `BBOX_CROSSES_ANTIMERIDIAN`, `SUBSET_TOO_LARGE`, `SUBSET_BUSY` and `SUBSET_TIMEOUT`.

Machine-readable endpoint definitions are maintained in the repository root [OpenAPI specification](../openapi.yaml). See also the [API compatibility policy](API_CONTRACT.md).

## Source preview, Terrarium, PMTiles and WMTS

Visual comparison shows the original upload on the left and the published output on the right, with synchronized map position and a movable divider. `GET /api/jobs/{id}/source-preview` renders imagery as a bounded 1536 px PNG, or converts vector sources to WGS84 GeoJSON. Optional `bbox=west,south,east,north` filters vector features intersecting a WGS84 viewport; geometries are not clipped or simplified. The compare view refreshes this area on pan/zoom. There is no total dataset feature-count rejection. Each response contains at most 5,000 features and reports `preview.truncated` and `preview.scope`; without bbox, the response is a bounded dataset preview. A partial preview is explicitly labeled: zoom in to inspect a smaller area. The native runner capture, memory and timeout budgets still apply; very complex geometries may exceed the size budget. Preview rendering accepts at most two concurrent requests. `GET /api/jobs/{id}/source` serves the original elevation GeoTIFF or GLB, with HTTP byte ranges; `GET /api/jobs/{id}/source-tileset.json` places the original GLB using the output placement transform. These routes require a completed job and the usual API authentication. Imagery previews are for visual inspection and do not expose full source resolution.

Use `elevationOutput: "terrarium"` with the same terrain metadata and zoom options. Heights are encoded in meters as `(R * 256 + G + B / 256) - 32768`, with 1/256 m increments and a range of -32768 to 32767.99609375 m. The NoData display height must fit that range. The COG keeps the original values and NoData.

Add `exportPmtiles: true` to imagery/vector options or terrain options to generate a PMTiles v3 archive alongside MBTiles. COG-only and GLB jobs do not accept this option. The default download is a ZIP; `GET /api/jobs/{id}/download?file=pmtiles` returns the additional PMTiles file. To host it remotely, configure HTTP Range and suitable CORS on your storage host. This application exports the file; it does not publish to external storage.

WMTS uses `GET /api/jobs/{id}/wmts` with KVP parameters:

- Capabilities: `SERVICE=WMTS&VERSION=1.0.0&REQUEST=GetCapabilities`
- Tile: `SERVICE=WMTS&VERSION=1.0.0&REQUEST=GetTile&LAYER={id}&STYLE=default&TILEMATRIXSET=WebMercatorQuad&TILEMATRIX={z}&TILECOL={x}&TILEROW={y}&FORMAT=image/png`

Use the exact format advertised by capabilities: `image/png`, `image/webp`, `image/jpeg` or `application/vnd.mapbox-vector-tile`. Rows use XYZ orientation, whereas MBTiles storage uses TMS. Invalid requests return an OWS ExceptionReport; missing tiles return 204. GetFeatureInfo is not advertised. COG-only and GLB outputs have no WMTS layer. Terrain PNGs remain encoded elevation, and MVT requires a compatible vector client. Existing authentication and same-origin rules apply.

COG preview reads numeric elevations on demand and applies scale/offset, keeping NoData transparent. It uses bounded windows/overviews, nearest-neighbor display sampling and a relative color ramp; it does not convert vertical datums or turn COG into Quantized-Mesh.

Quick Open TIFF accepts `mode=auto|imagery|dem|dsm|dtm`. Auto uses elevation for numeric non-Byte single-band files without a palette; Byte defaults to imagery. Select DEM/DSM/DTM explicitly to preview Byte elevation or specify surface type. Elevation returns `kind=elevation` and `display` with kind, approximate minimum/maximum and declared unit. Colors apply the band scale/offset and exclude NoData; source bytes and vertical reference remain unchanged. Units are not inferred.

## Processed jobs and workspaces

`GET /api/processed-results?type=group&status=READY&q=survey&page=1&pageSize=20` returns `{items, page, pageSize, total}`. Each item contains its original ID, its type (`job` or `group`), and the public record in `item`. Searching for a terrain output or publication job ID returns the group once. The existing jobs endpoint continues to list individual jobs.

In **Processed jobs**, choose **Add to workspace** on a result or open **Workspaces → Create workspace** for an empty map. Choose a saved workspace in the picker, or create one before selecting **Add and open**. The workspace opens inside **Tile Preview**. Use **Point**, **Line** or **Polygon** above the map to draw. Open **Processing Toolbox → Drawings** to edit properties or work with GeoJSON. Use **Save workspace** to persist the camera, drawing properties and layer order. GeoJSON import accepts individual geometries, features and feature collections in WGS84. Select a drawing to export it individually.

Create with `POST /api/workspaces` and a JSON body such as `{"name":"Survey"}`. Read the document with `GET /api/workspaces/{id}`. Change its fields and submit the full document with its current revision to `PUT /api/workspaces/{id}`. A concurrent save returns HTTP 409. The list endpoint includes layer and drawing counts. Deleting a workspace removes only that document.

`GET /api/workspaces?q=survey&filter=drawings&page=1&pageSize=6` searches by name or ID and returns `{workspaces, page, pageSize, total}`. Filters include `all`, `layers`, `drawings` and `empty`. Results are ordered by last update, with ID as the tie breaker. Requests without query parameters return `{workspaces}`.

**More tools** includes Rectangle (two opposite corners), Circle (center and radius point), snapping to saved vertices and Measure. Finish a measurement to see the result, then choose **Save measurement** to turn it into a drawing. From **Processing Toolbox → Drawings**, select a vertex to move it, enter coordinates, or insert an adjacent vertex on the next or previous edge.

Click a drawing on the map or select it under **Processing Toolbox → Drawings**. **Appearance and order** controls visibility, color, opacity, point radius or stroke width, duplication, and order within the same geometry layer. Save the workspace to keep these settings.

**Buffer** uses a saved point or line from the workspace and creates an area drawing. API clients can send `{"geometry":{"type":"Point","coordinates":[106.82,-6.18]},"distanceMeters":50}` to `POST /api/workspaces/buffer`. The response contains `geometry` as a WGS84 Polygon or MultiPolygon. The calculation uses a local metric projection, with distances from 1 to 100,000 metres. Each line vertex must be within 250 km of the center of its bounding box. Workspace geometry limits apply to the result. The calculation leaves the workspace document untouched until it is saved.

For elevation analysis, choose a workspace polygon, select its Elevation Group and layer, and set the output width and height. For API clients, take the polygon's `features[i].geometry` from the workspace and POST `{geometry, kinds:["dsm"], width:512, height:512, mode:"statistics"}` to `/api/elevation-groups/{groupId}/area-analysis`. With a line, submit `{geometry, width:512, height:512, samples:128}` to `/api/elevation-groups/{groupId}/layers/dsm/profile`. Choose layers from the same group for ZIP and DSM − DTM. See [Areas of interest](#areas-of-interest-aoi) for mask and NoData handling.
