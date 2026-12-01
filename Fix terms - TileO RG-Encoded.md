# TileO Feature Specification: Universal `RG-Encoded` & `R-Encoded` Raster Tiling Service

## 1. Architectural Principle
This proposal adds numeric PNG tiles for scalar fields and two-component vector fields on a 2D grid. The existing scientific pipeline publishes a single-band numeric COG. See the [implementation checklist](TileO-RG-Encoded-Plan.md).

* Input is a single-band or multiband Cloud Optimized GeoTIFF with selected bands of type Float32, Float64, Int16 or UInt16.
* GDAL selects bands and resamples physical values onto the EPSG:3857 grid for each zoom. TileO then quantizes and packs the samples.
* Output is RGBA PNG with eight bits per channel, delivered as XYZ tiles or packaged in PMTiles. PNG preserves the quantized bytes. Quantization limits the precision of the reconstructed physical values.

---

## 2. Supported Encoding Profiles & Band Selection

The proposed jobs accept a `bands` array selector (to slice directly from multi-band COGs such as `atmo_*.tif` or `ocean_*.tif` without intermediate file splitting) and an encoding `profile`:

### Profile A: `rg-encoded` (`rg-linear-8bit` — 2-Band Vector Fields)
Used for **10m Wind**, **Altitude Winds**, and **Ocean Surface Currents**.
* **Red (`R`):** `Band[u]` scaled `[min, max]` -> `[0, 255]`
* **Green (`G`):** `Band[v]` scaled `[min, max]` -> `[0, 255]`
* **Blue (`B`):** `0`
* **Alpha (`A`):** `255` (valid data) / `0` (`NoData` — preserves land/coastline masks cleanly).

### Profile B: `rg-encoded-16bit` (`rg-linear-16bit` — High-Precision 1-Band Scalar Fields)
Used for **Temperature**, **Mean Sea-Level Pressure**, and **Bathymetry**. A 16-bit scalar is packed into two 8-bit channels. For the temperature preset spanning 105 °C, the quantization step is 105/65535 ≈ 0.00160 °C at 16 bits and 105/255 ≈ 0.412 °C at 8 bits.
* **Red (`R`):** High byte `(uint16_val >> 8) & 0xFF` -> `[0, 255]`
* **Green (`G`):** Low byte `uint16_val & 0xFF` -> `[0, 255]`
* **Blue (`B`):** `0`
* **Alpha (`A`):** `255` (valid data) / `0` (`NoData`)

### Profile C: `r-encoded` (`r-linear-8bit` — Standard 1-Band Scalar Fields)
Used for **Relative Humidity**, **Rain**, **CAPE**, **Cloud Cover**, and **Wave Height**.
* **Red (`R`):** `Band[val]` scaled `[min, max]` -> `[0, 255]`
* **Green (`G`):** `0`
* **Blue (`B`):** `0`
* **Alpha (`A`):** `255` (valid data) / `0` (`NoData`)

### Built-in Quantization Presets

| Preset Key | Domain | Profile | Encoding | Default `[min, max]` | Unit |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `wind-surface` | Meteo | `rg-encoded` | `rg-linear-8bit` | `[-50.0, 50.0]` | `m/s` |
| `wind-altitude` | Meteo | `rg-encoded` | `rg-linear-8bit` | `[-100.0, 100.0]` | `m/s` |
| `ocean-currents` | Ocean | `rg-encoded` | `rg-linear-8bit` | `[-5.0, 5.0]` | `m/s` |
| `temp-2m` | Meteo | `rg-encoded-16bit` | `rg-linear-16bit` | `[-50.0, 55.0]` | `°C` |
| `mslp` | Meteo | `rg-encoded-16bit` | `rg-linear-16bit` | `[870.0, 1085.0]` | `hPa` |
| `rh-2m` | Meteo | `r-encoded` | `r-linear-8bit` | `[0.0, 100.0]` | `%` |
| `precip-hourly` | Meteo | `r-encoded` | `r-linear-8bit` | `[0.0, 100.0]` | `mm/h` |
| `cape` | Meteo | `r-encoded` | `r-linear-8bit` | `[0.0, 5000.0]` | `J/kg` |
| `cloud-cover` | Meteo | `r-encoded` | `r-linear-8bit` | `[0.0, 100.0]` | `%` |
| `wave-height` | Ocean | `r-encoded` | `r-linear-8bit` | `[0.0, 20.0]` | `m` |

---

## 3. Implementation Steps in TileO

### Step 1 — Job options and inspection

Extend `POST /api/jobs/from-source` in `src/api.ts` using the existing inspection flow. The following example proposes an opt-in tile output for `pipeline: scientific`. Omitting the new output option keeps the existing scientific COG behavior.

```json
{
  "inspectionId": "id-returned-by-source-inspection",
  "options": {
    "pipeline": "scientific",
    "scientificOutput": "encoded-tiles",
    "profile": "rg-encoded",
    "preset": "wind-surface",
    "bands": [1, 2],
    "unscale": [-50, 50],
    "minZoom": 0,
    "maxZoom": 5,
    "exportPmtiles": true
  }
}
```

Extend option parsing in `src/types.ts` and source inspection in `src/inspect.ts`. Use one-based band indices. Require two distinct bands ordered eastward U, northward V for profile A and exactly one for B or C. Require a supported numeric type and a georeferenced source in EPSG:4326 or EPSG:3857. Inspect the selected bands for their parameters, units, scale, offset and masks. Accept earth-relative vector components on a common grid.

A preset supplies the profile, target unit and range. An explicit profile must agree with the preset. An explicit `unscale` overrides its physical range for every selected component. Require finite bounds with min < max. For a custom job without a preset, require profile, range, target `unit` and one `parameters` label per selected band in band order. Validate integer zooms against TileO limits with minZoom ≤ maxZoom. Choose maxZoom from source resolution and coverage. Zooms 5–6 are examples for coarse global forecasts.

### Step 2 — Numeric reprojection and PNG encoding

1. Select the requested bands in order. Build validity from each selected band's mask, raw NoData value and finite samples. For vectors use the intersection of U and V validity as the source mask for both components.
2. Apply the source scale and offset to valid samples in floating point, then convert to the target physical unit. For example, subtract 273.15 from kelvin for the temperature preset. Reject ambiguous units or incompatible quantities. The hourly precipitation preset expects a rate in mm/h.
3. For each zoom, warp the physical samples and shared validity to the aligned 256-pixel XYZ tile grid in EPSG:3857 with mask-aware bilinear resampling. Read the output validity mask explicitly. Use this numeric path for lower zooms as well. Averaging packed high and low bytes independently introduces rounding errors at byte boundaries.
4. For each valid component compute `q = floor(clamp((value - min) / (max - min), 0, 1) * N + 0.5)`, where N is 255 or 65535. Write channels in the order specified in section 2. Emit alpha 255 for valid samples, including q = 0, and RGBA (0, 0, 0, 0) for invalid samples. All codes from 0 through N represent data.
5. Write lossless RGBA PNG tiles. When requested, package the same tile payloads using `src/pmtiles.ts`.

### Step 3 — TileJSON and PMTiles metadata

Extend the existing `GET /api/jobs/{id}/tilejson` route for encoded jobs. Publish the resolved profile, encoding, parameter names, units and ranges in a TileO-specific `raster_layers` extension. A TileO-aware client reads this extension and selects the decoder. Store the extension in the PMTiles JSON metadata section and set the binary header tile type to PNG. [TileJSON 3.0](https://github.com/mapbox/tilejson-spec/blob/master/3.0.0/README.md) · [PMTiles v3](https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md)

```json
{
  "tilejson": "3.0.0",
  "name": "wind-surface",
  "tiles": ["https://example.com/api/jobs/example-job/tiles/{z}/{x}/{y}"],
  "scheme": "xyz",
  "minzoom": 0,
  "maxzoom": 5,
  "raster_layers": [{
    "id": "wind-surface",
    "profile": "rg-encoded",
    "encoding": "rg-linear-8bit",
    "tileFormat": "image/png",
    "channels": {
      "R": {"parameter": "eastward_wind", "unit": "m/s", "unscale": [-50, 50]},
      "G": {"parameter": "northward_wind", "unit": "m/s", "unscale": [-50, 50]},
      "B": null,
      "A": "nodata-mask"
    }
  }]
}
```

For profile B, R and G describe the same scalar parameter, unit and range. Add `byteRole` with values `high` and `low` respectively. For profile C, only R describes a parameter and G and B are null.

### Step 4 — On-demand archive tiles

The proposed `GET /tiles/dynamic/{datasetId}/{preset}/{z}/{x}/{y}.png` route serves archived forecast COGs through range reads, including days 8–60 after prebuilt tiles expire. Resolve the dataset to its source revision and band mapping. Use the same grid, mask, units and encoder as the prebuilt path. Cache in Redis or on disk for one hour. Include the source revision, resolved encoding options and XYZ coordinates in the cache key. Return an ETag for the representation and Cache-Control appropriate to dataset access.

### Frontend decoding

Read the physical ranges from metadata. Upload the PNG bytes without color-space conversion or alpha premultiplication. For exact texel reads use nearest sampling without mipmaps. For a smooth display, decode neighboring valid texels first and renormalize their interpolation weights. Treat zero valid weight as NoData.

```glsl
// In the fragment shader, use highp float precision.
vec4 tex = texture2D(u_data_tile, v_tex_coord);
if (tex.a < 0.5) discard;
vec2 bytes = floor(tex.rg * 255.0 + 0.5);

// Profile A uses both components. Profile C uses the first component.
float first = mix(rangeR.x, rangeR.y, bytes.x / 255.0);
float second = mix(rangeG.x, rangeG.y, bytes.y / 255.0);

// Profile B uses both bytes for one scalar.
float code = bytes.x * 256.0 + bytes.y;
float scalar = mix(rangeR.x, rangeR.y, code / 65535.0);
```
