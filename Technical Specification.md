# Technical Specification: Multi-Block Editable Projects, CRS Normalization & Standardized Serving on TileO.org

> **Revision 2 — 27 November 2026.** Completes the sections that were cut off (§4.A contracts, §4.B algorithms) and corrects several technical points from revision 1. Each change is marked **Correction**, and §6 tracks the implementation status in TileO.
> Terminology: a *project* in this document is an **elevation group** in TileO (`/api/elevation-groups`), and a *block* is a **group file**.

## 1. Objective & Architectural Overview
Upgrade **TileO.org** from a single-file processing model (`1 Project = 1 File`) to an **Editable Multi-Block Project** architecture compliant with modern Cloud-Native Geospatial and OGC standards.

The system must:
- ingest multi-block raster datasets (for example DEMNAS elevation tiles);
- repair missing CRS labels and normalize 3D or compound Coordinate Reference Systems (CRS) only with explicit **user consent**;
- serve outputs efficiently as **Cloud Optimized GeoTIFFs (COG)**, using **GDAL Virtual Rasters (VRT)** for fast, incremental project views.

**Correction:** the published mosaic stays a **verified physical COG per elevation kind** (DEM/DSM/DTM). A VRT is not a replacement for it; it is an additional fast mode for drafts and previews (§3 Stage 3). A VRT cannot guarantee overlap priority, mask semantics or pixel verification across GDAL versions, and the published layer must be reproducible and verifiable.

---

## 2. End-to-End Processing Pipeline

```text
[1. Multi-Source Ingestion: Multi-File / Folder / ZIP / S3 Prefix]
       │
       ▼
[2. Pre-Flight Metadata Inspection (gdalinfo -json) per block + cross-block plan]
       │
       ├──► Missing CRS, suspect CRS label, compound CRS, or multi-block CRS / grid mismatch?
       │           │
       │           ▼
       │    [3. UI User Consent & Processing Options]
       │     ├── CRS Action (Panel A):
       │     │    • Assign / replace the CRS label            [lossless, checksum-verified]
       │     │    • Keep the compound CRS (default)           [lossless]
       │     │    • Strip the vertical CRS only               [lossless; datum recorded in metadata]
       │     │    • Resample onto the grid of a reference block [resamples]
       │     │    • Reproject to a target CRS (EPSG:3857 / EPSG:XXXX) [resamples]
       │     └── Resampling Algorithm (Panel B): bilinear (DEM default), cubic, cubicspline,
       │          lanczos, average, mode, near (warning for DEM)
       │
       ▼
[4. Forensic Raw Retention (raw/) & prepared block replaces the working source]
       ▼
[5a. Draft/preview: VRT over prepared blocks in priority order (fast, unverified)]
[5b. Publish: one verified lossless COG mosaic per kind (priority, masks, pixel check)]
       ▼
[6. Standardized Output Serving: COG (HTTP Range) · BBOX coverage export ·
    Terrain-RGB / Terrarium XYZ · MBTiles · PMTiles · (later) 3D terrain]
```

---

## 3. Functional Requirements by Stage

### Stage 1: Multi-Source Ingestion (Editable Project Model)
A single project holds $N$ raster blocks. Blocks can be added or removed at any point in the project lifecycle (*incremental updates*). In TileO a published group is immutable: a change creates a **revision** (a new draft that reuses the stored blocks), and the published version keeps serving until it is deleted.

* **Local UI upload**
  * **Multi-file and directory upload:** accept many `.tif`/`.tiff` files at once, with optional sidecars (`.tfw`, `.tifw`, `.prj`, `.aux.xml`, `.ovr`, `.msk`). A sidecar is matched to its raster by base name. TileO then writes one self-contained GeoTIFF per block, so later stages never depend on sidecars.
  * **ZIP ingestion:** extract into the project's raw area without following symlinks. Reject absolute paths and `..` entries, enforce size and entry-count limits, keep valid raster and sidecar extensions only, and ignore OS artifacts (`__MACOSX/`, `.DS_Store`, `Thumbs.db`, `._*`).
* **Cloud ingestion (S3 / MinIO)**
  * Accept an **S3 prefix** (for example `s3://bucket/demnas-east-java/`) as well as single keys, using the existing BYOC or IAM connections.
  * List every `.tif`/`.tiff` object under the prefix, paginated and capped by the project file limit. Register each object as a block, keeping key, ETag and size for provenance.
* **Forensic raw retention:** keep the bytes as first received under the project's `raw/` area as soon as a preparation step changes a block, so every step can be undone ("Restore original").

### Stage 2: Pre-Flight Inspection & UI User Consent
Before any heavy processing, the backend runs `gdalinfo -json` per block and a cross-block plan per kind. The plan covers CRS identity, pixel size, grid alignment, data type, scale/offset, unit, NoData policy, vertical semantics and mosaic size.

**Correction:** the consent panel must also appear for **missing CRS** and **suspect CRS labels**, not only for compound CRSs. Missing CRS is the most common real-world problem (DEMNAS tiles exported from GMT/NetCDF carry a geotransform but no CRS). A suspect label is, for example, a UTM label on degree coordinates.

**Correction:** a compound CRS is **not** a problem in itself, so it no longer triggers consent on its own. GDAL applies a vertical shift only when both source and target have a vertical CRS. Tiling to EPSG:3857 (2D) therefore needs no geoid grid, and TileO passes `-novshiftgrid` explicitly.

#### Panel A: CRS Action (User Consent)

| UI option | Backend action | Pixels | Guidance |
| :--- | :--- | :--- | :--- |
| **Assign / replace CRS label** | `gdal_translate -a_srs EPSG:xxxx[+yyyy]` | Unchanged; band checksum compared before/after | Coordinates are right but the label is missing or wrong. Presets: SRGI2013 + EGM2008 (`EPSG:9470+3855`, DEMNAS), WGS 84 + EGM2008, SRGI2013 + INAGeoid2020 (`EPSG:9529`), SRGI2013/UTM, WGS 84/UTM. |
| **Keep compound CRS (default)** | none | Unchanged | Keeps the vertical datum, which 3D terrain and later height conversions need. |
| **Strip vertical CRS only** | `gdal_translate -a_srs <horizontal component>` (EPSG code, or its PROJJSON when the component has no code, e.g. a WGS 84 datum ensemble) | Unchanged; verified | Optional, for clients that cannot read compound CRSs. The height reference and datum must then be declared per kind and are written to the COG metadata (`TILEO_HEIGHT_REFERENCE`, `TILEO_VERTICAL_DATUM`). |
| **Resample onto a reference block's grid** | `gdalwarp -t_srs <ref> -tr <ref res> -te <snapped outwards to ref grid> -ot <ref type> -r {method} -novshiftgrid` | Resampled | Unifies CRS, pixel size and alignment within a kind with no seams. Refused when the vertical datums differ (that needs a height conversion, not a relabel). |
| **Reproject to target CRS** (`EPSG:3857`, `EPSG:XXXX`) | `gdalwarp -t_srs {epsg} -r {method} -novshiftgrid` | Resampled | **Correction:** when it is applied to several blocks of one kind, use a **common target grid** (same `-tr`, `-tap`, or "resample onto reference grid" after the first block); otherwise independently warped blocks leave seams and gaps. Prefer keeping the native CRS and reprojecting only when tiles are made (Stage 4). Storing a DEM in EPSG:3857 makes the pixel size depend on latitude. |

#### Panel B: Resampling Algorithm (Full GDAL Suite)
Shown whenever Panel A resamples, and (planned) for terrain tile generation and overviews.

| UI option | GDAL `-r` | Badge | Guidance |
| :--- | :--- | :--- | :--- |
| Bilinear | `bilinear` | **Recommended (DEM)** | Distance-weighted average of 4 pixels; no stair steps. |
| Cubic convolution | `cubic` | Recommended (imagery) | 4×4 neighbourhood, sharper; may overshoot slightly on terrain. |
| Cubic spline | `cubicspline` | Optional | Smooth surfaces, preserves curvature. |
| Lanczos | `lanczos` | Optional | Sharpest, slowest; may ring at cliffs. |
| Average | `average` | Optional (downsampling / overviews) | Mean of contributing pixels; TileO's default for terrain tile pyramids. |
| Mode | `mode` | Categorical | Most frequent value; for classified rasters, not heights. |
| Nearest | `near` | **Warning for DEM** | Copies exact values. **Correction:** it is not "categorical only". It is the correct choice for *identity* operations (BBOX subsets on the native grid, verification) where values must not be interpolated, but it causes stair steps when the output is coarser or rotated. |

### Stage 3: Mosaic — Verified COG (publish) and VRT (draft/preview)

1. **Publish (implemented):** one lossless COG per kind, built with `gdalwarp -r near -et 0 -ovr NONE -dstalpha` over the prepared blocks **in explicit priority order** (last source wins), followed by `gdal_translate -of COG` with an internal mask. Scale, offset, unit, NoData and CRS are restored, and pixels are verified exactly against the sources (seams, corners and centres, or the whole raster when it is small).
2. **Per-block COGs and VRT (planned, optional mode):**
   ```bash
   gdal_translate block.tif cog/{blockId}.cog.tif -of COG -co COMPRESS=DEFLATE \
     -co PREDICTOR={3 for Float, 2 for Int} -co BLOCKSIZE=512 -co OVERVIEWS=IGNORE_EXISTING \
     -co RESAMPLING={average|bilinear} -co BIGTIFF=IF_SAFER
   gdalbuildvrt -overwrite -input_file_list blocks-in-priority-order.txt project.vrt
   ```
   **Corrections** for the VRT mode:
   - Use `-input_file_list` in **priority order**. A glob such as `cog/*.cog.tif` sorts by name, and in a VRT the last listed source wins.
   - Build a VRT only when every block of the kind shares the CRS, pixel size and grid alignment (the Stage 2 plan guarantees this after Panel A). Never use `-allow_projection_difference`. A different resolution would otherwise be resampled silently with nearest.
   - Masks: mask-only blocks need GDAL ≥ 3.12 for `gdalbuildvrt` to honour per-dataset masks. Otherwise fall back to the published COG.
   - Per-block overviews are computed without neighbouring pixels, so low-zoom seams are possible. Serve low zooms from the published COG.
   - The VRT is a fast, unverified view (draft preview, quick tiling). The published COG remains the reference artefact.

### Stage 4: Standardized Output Serving

| Output | Protocol | BBOX parameter | Notes and corrections |
| :--- | :--- | :--- | :--- |
| **Terrain tiles (Terrain-RGB / Terrarium)** | XYZ `/api/jobs/{id}/tiles/{z}/{x}/{y}`, TileJSON, MBTiles, PMTiles | No | Built from the layer COG, reprojected to EPSG:3857 at tile time, lossless PNG 256 px. Planned: 512 px tiles, lossless WebP, selectable resampling. Ready for MapLibre `raster-dem` and deck.gl `TerrainLayer`. |
| **Raster map tiles** (colour relief / hillshade) | XYZ / OGC API – Tiles, MBTiles, PMTiles | No | Planned: WebP/PNG with alpha for NoData between blocks. |
| **COG** | HTTP Range `/api/elevation-groups/{id}/layers/{kind}/cog` | No | **Correction:** the COG is already materialized and verified at publish. Materializing a VRT into a single COG "on demand" must be an **async job**, never a request: mosaics reach several GB. |
| **3D terrain** | Either **Cesium quantized-mesh** (`layer.json`, `.terrain`) **or** **OGC 3D Tiles 1.1** (GLB meshes, `tileset.json`) | No | **Correction:** these are two different formats. Choose one per output. Both need **ellipsoidal heights**: orthometric heights (DEMNAS: EGM2008) must be converted with the geoid (`EPSG:9470+3855 → EPSG:9469` via `us_nga_egm08_25.tif`). This is another reason not to strip the vertical CRS by default. |
| **Coverage clip / export** | `/api/elevation-groups/{id}/layers/{kind}/subset?bbox=w,s,e,n&width=&height=` | **Yes** | **Correction:** this is a *coverage* service (WCS / OGC API – Coverages), not OGC API – Maps (rendered images). A WGS84 BBOX needs `-projwin_srs EPSG:4326` with `-projwin`, or (as implemented) a `-te/-ts` grid in EPSG:4326 with nearest sampling and an internal mask. An empty result returns `204`. |

---

## 4. TypeScript Reference Interfaces & Core Algorithms

### A. TypeScript Contracts

```typescript
/** Correction: covers missing/suspect CRS, not only compound CRS. */
export type CrsAction =
  | 'keep'                 // default; lossless
  | 'assign'               // label only; pixels verified unchanged
  | 'strip-vertical'       // label only; datum moves to metadata/declarations
  | 'resample-to-reference'// warp onto another block's grid
  | 'reproject';           // warp to targetCrs (EPSG:3857 or EPSG:XXXX)

export type ResamplingMethod = 'bilinear' | 'cubic' | 'cubicspline' | 'lanczos' | 'average' | 'mode' | 'near';

/** Correction: encoding, container and protocol are separate choices. */
export type TerrainEncoding = 'terrain-rgb' | 'terrarium';
export type TileContainer = 'mbtiles' | 'pmtiles';          // XYZ serving is always available
export type ThreeDFormat = 'quantized-mesh' | '3dtiles-glb';

export interface BlockInspectionResult {
  blockId: string;
  fileName: string;
  state: 'READY' | 'HELD' | 'REJECTED';                     // HELD = repairable (missing CRS, …)
  rawCrsWkt: string | null;                                 // null when the file has no CRS
  isCompoundCrs: boolean;
  detectedHorizontalCrs: { name: string; id: string | null } | null; // id may be null (datum ensemble)
  detectedVerticalCrs: { name: string; datum: string | null; unit: string | null } | null;
  coordinatesLookLike: 'degrees' | 'meters' | 'unknown';    // independent of the CRS label
  suspectCrs: string | null;                                // e.g. UTM label on degree coordinates
  geoTransform: [number, number, number, number, number, number];
  pixelSize: [number, number];
  dataType: string;                                         // e.g. "Float32"
  noData: number | 'nan' | null;
  scale: number; offset: number; bandUnit: string;
  mask: 'all-valid' | 'nodata' | 'per-dataset' | 'alpha' | 'nodata+mask';
  bounds: [number, number, number, number];                 // WGS84
}

export interface BlockPreparation {
  blockId: string;
  crsAction: CrsAction;
  assignCrs?: string;                                       // 'assign': EPSG:xxxx or EPSG:xxxx+yyyy
  targetCrs?: string;                                       // 'reproject': horizontal EPSG
  referenceBlockId?: string;                                // 'resample-to-reference'
  resampling?: ResamplingMethod;                            // required when pixels are resampled
  noData?: number | 'nan' | 'none';
  band?: number;
}

export interface KindDeclaration {                          // fills gaps in file metadata; conflicts are rejected
  unit?: 'm' | 'ft';
  heightReference?: 'orthometric' | 'ellipsoid';
  verticalDatum?: string;                                   // e.g. "EGM2008 geoid"
}

export interface ProjectProcessingConsent {
  projectId: string;
  preparations: BlockPreparation[];                         // explicit, per block (bulk in the UI)
  layers: Partial<Record<'dem' | 'dsm' | 'dtm', { blockIds: string[] /* priority: last wins */ } & KindDeclaration>>;
  mosaicMode: 'verified-cog' | 'vrt-preview';
}

export interface TerrainOutputRequest {
  encoding: TerrainEncoding;
  minZoom: number; maxZoom: number;                         // maxZoom ≤ native zoom of the layer
  noDataDisplayHeight: number;                              // meters; display only
  containers: TileContainer[];
  tileSize?: 256 | 512;                                     // planned
  format?: 'png' | 'webp-lossless';                         // planned
  resampling?: ResamplingMethod;                            // planned; default 'average'
}
```

### B. Core Algorithms

1. **CRS identity.** Compare horizontal CRSs by what defines coordinates: datum name (with *ensemble* normalized), ellipsoid, prime meridian, axes and projection parameters. Do not compare raw WKT/PROJJSON or EPSG codes: GDAL reads the same CRS back in different shapes, for example `EPSG:4326+3855` assigned via `-a_srs` versus `EPSG:4326` from GeoTIFF keys.
2. **Suspect CRS.** Flag a degree-based CRS on coordinates beyond ±360 or with pixel size ≥ 0.1, and a metric CRS on coordinates within ±360/±90 with pixel size < 0.1.
3. **Grid plan per kind.** Same CRS identity, same pixel size (relative tolerance 1e-9), origin offsets that are whole pixels (tolerance 1e-6 px), same data type and scale/offset. Mosaic size = union extent / pixel size, capped by `TILEO_ELEVATION_GROUP_MAX_PIXELS` and `TILEO_ELEVATION_GROUP_MAX_FILES`.
4. **Lossless label change.** Run `gdal_translate -a_srs …`, compare band checksums before and after (`gdalinfo -checksum`), and discard the result on any difference.
5. **Resample onto a reference grid.** Use a VRT `gdalwarp` pass to get the footprint in the reference CRS, snap the extent outwards to whole reference pixels, then run the real `gdalwarp` with `-te/-tr/-ot` of the reference and `-novshiftgrid`.
6. **Mosaic.** Build a multi-source `gdalwarp -r near -et 0 -ovr NONE -dstalpha` in priority order. Keep NoData only when all blocks agree, otherwise write a mask-only output. Restore metadata via a VRT, write a COG with an internal mask, and verify pixels exactly.
7. **Terrain tiles.** Per zoom, `gdalwarp` to an EPSG:3857 grid of whole tiles (`-r average`, `-dstnodata nan`), apply scale/offset and unit, fill NoData with the display height, encode Terrain-RGB (0.1 m) or Terrarium (1/256 m), write MBTiles and optionally PMTiles.

---

## 5. Non-functional Requirements
- No silent data changes: every pixel-changing step is explicit, labelled "resamples", reversible from `raw/`, and recorded in the block's preparation history.
- Heavy work runs as jobs with progress, cancellation, retries and scratch/disk budgets. Requests only plan, validate or stream.
- Limits are configurable: files per group, bytes per group, mosaic pixels, preparation time and concurrency, subset size, tiles per job.

## 6. Implementation Status in TileO (27 November 2026)

| Requirement | Status |
| :--- | :--- |
| Editable multi-block project (add/remove blocks, revisions, reprocess) | ✅ Elevation groups, Revise / Reprocess |
| Pre-flight inspection, cross-block plan, missing/suspect CRS diagnosis | ✅ |
| Panel A: assign, strip vertical, resample to reference, reproject | ✅ Per file and in bulk ("Unify CRS & grid") |
| Panel B: seven resampling methods with guidance | ✅ For preparation · ⏳ for terrain tiles and overviews |
| Raw retention and Restore original | ✅ `raw/` |
| Multi-file upload, drag and drop | ✅ Create tiles → DEM group |
| Folder and ZIP upload, sidecars | ✅ Folder picker and drop, `.tfw/.prj/.aux.xml/.msk` embedded (pixels verified), safe ZIP import in the background |
| S3 / MinIO prefix ingestion | ✅ Dry-run listing, ETag-pinned downloads, connection and session credentials |
| Verified COG mosaic per kind, HTTP Range | ✅ |
| Per-block COGs + priority-ordered VRT (draft/preview mode) | ✅ Content-addressed block COGs, `-input_file_list` in priority order, Terrain-RGB preview tiles; matches the verified mosaic pixel for pixel on GDAL 3.12 |
| Terrain-RGB / Terrarium XYZ, TileJSON, MBTiles, PMTiles | ✅ 256 px PNG · ⏳ 512 px, WebP lossless, selectable resampling |
| Raster map tiles (colour relief / hillshade) | ⏳ Planned |
| 3D terrain (quantized-mesh or 3D Tiles GLB) with ellipsoidal heights | ⏳ Needs a format decision |
| Coverage clip by WGS84 BBOX | ✅ `subset` endpoint |
