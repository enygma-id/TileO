# Changelog

TileO changes are tracked in Git history and in release notes for tagged versions. This file describes relevant public-facing work without treating documentation-package names as software versions.

## Unreleased

### Release engineering

- Prepare the first public 0.1.0 candidate with immutable image-bound evidence, authentic GCC/Mozilla source fulfillment, fail-closed certification, and protected three-role publication approval.
- Remove 0.2.0 as a public release target; it remains an internal historical label only.

### Elevation groups

- Add elevation groups: upload several GeoTIFFs per area, assign them to DEM, DSM or DTM with a priority order, and publish one verified lossless COG mosaic per kind with an internal validity mask.
- Add `GET /api/elevation-groups/{groupId}/layers/{kind}/subset` for numeric EPSG:4326 GeoTIFF subsets by WGS84 BBOX, with documented `204`, size, capacity and timeout behaviour.
- Add the **Elevation groups** console panel with per-file progress and retry, plan checks, map coverage, **Use map area** and curl export.
- Add **Preview** on each published group layer: the mosaic opens in Tile Preview with elevation colours and 3D relief, streamed from the group COG with HTTP Range.
- Compare horizontal CRSs by datum, ellipsoid, axes and projection rather than raw PROJJSON, so a source assigned `EPSG:4326+3855` no longer fails COG validation when GDAL reads it back as `EPSG:4326`.
- Fix COG elevation previews of compound CRSs (for example WGS 84 + EGM2008 height) and of COGs with internal masks, which rendered the 0/1 mask instead of heights at lower zooms.
- Create elevation groups from **Create tiles → DEM group**: name, multi-file picker or drag and drop, the composer and a **Data check** summary in the Create tiles panel. The Elevation groups panel keeps listing groups.
- Hold repairable uploads (`MISSING_CRS`, `MISSING_EXTENT`, `BAND_COUNT`) as `HELD` with a diagnosis, and add `POST …/files/{fileId}/prepare` and `…/reset`: assign or replace the CRS label, strip the vertical CRS, set NoData, keep one band (pixel checksum verified), or resample onto another file's grid or reproject to a target CRS with the full GDAL resampling set. The original upload is kept for reset.
- Fix `INVALID_MOSAIC` on large groups: GDAL 3.12's multi-source warp marked a few columns beside a source edge as valid NaN, for example next to a missing DEMNAS tile. Group mosaics are now a pure pixel copy (a VRT with each source at its offset in priority order, `UseMaskBand` values and an OR-combined alpha), so there is no warping and no command-line length limit. Verification now covers the centre, corners and edge midpoints of every source (up to 3,000 windows, four at a time) instead of the first 40 windows.
- Raise the elevation group limits to 400 files (configurable up to 5,000) and 4 billion pixels per kind, so all 279 DEMNAS Java tiles fit in one group when scratch space allows.
- Replace the separate *DEM group* source tab with an **Elevation group** switch inside **Upload file**, and simplify group cards: one primary action, with coverage, revise, reprocess and delete under **More**.
- Add **Preview draft** (`POST …/preview`): each block becomes a content-addressed COG with overviews, joined by a priority-ordered VRT per kind, and served as Terrain-RGB tiles for a 3D preview before publishing. Only new blocks are converted; publishing still builds the verified mosaic.
- Fill elevation groups from **folders and sidecars** (`PUT …/files/{fileId}/sidecars/{name}`; .tfw/.prj/.aux.xml/.msk are embedded into one GeoTIFF with verified pixels), **ZIP archives** (`POST …/archive`, with safe extraction and OS junk ignored) and **S3 / MinIO prefixes** (`POST …/import/s3`, dry-run listing, ETag-pinned downloads). Imports run in the background with progress in the composer, and each file records its origin.
- Add **Tiles** on each published group layer (`POST …/layers/{kind}/tiles`): Terrain-RGB or Terrarium MBTiles, optionally PMTiles, built straight from the verified mosaic COG as a regular job. Preview and manage the generated tiles under **Elevation groups**, with XYZ/TileJSON available in the API.
- Add `POST /api/elevation-groups/{groupId}/revise`: **Revise** copies a published group into a numbered draft to add files, prepare them or change the order; **Reprocess** publishes the copy at once. Published versions stay available until deleted.
- Add `docs/PERSIAPAN_DATA_ELEVASI.md` (Indonesian) with the read-only checker `scripts/elevation/cek_elevasi.py` and the checksum-verified batch tool `scripts/elevation/beri_crs.sh` for preparing DEM/DSM/DTM GeoTIFFs with the GDAL CLI.

### Project and documentation

- Publish the TileO project documentation, dark/light branding, founding record, governance, Community and Enterprise licensing policies, and AI acknowledgement.
- Document installation, native prerequisites (GDAL and Tippecanoe), APIs, storage boundaries, operational limits, samples and contribution guidelines.
- Clarify source/third-party/data license scope and artifact-specific license verification requirements.

### Sample datasets

- Provide ATAP Sample Area 01 sample footprints, DSM and DTM with the original CC BY 4.0 attribution and checksum manifest.
- Include the TileO RGB GeoTIFF sample in the collection under CC BY 4.0; record its digest in the TileO data manifest. The ATAP source manifest remains unchanged.

For software implementation changes, refer to the corresponding Git commits and tags; do not infer an application release version from this documentation history.
