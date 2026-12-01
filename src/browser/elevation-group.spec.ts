import { test, expect } from '@playwright/test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('elevation group: create with the Upload file switch, prepare a file without CRS, publish, subset, revise and reprocess', async ({ page }) => {
  test.setTimeout(240_000);
  const dir = await mkdtemp(join(tmpdir(), 'tileo-group-browser-'));
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const groupName = `Kidul ${Date.now()}`;
  page.on('dialog', dialog => void dialog.accept());
  await page.route('**/api/basemap/osm/**', route => route.fulfill({ status: 204 }));
  try {
    const { run } = await import(new URL('../../dist/process.js', import.meta.url).href);
    const tile = async (name: string, x: number, offset: number, crs: string | null = 'EPSG:32748', y = 9309680) => {
      const ascii = join(dir, `${name}.asc`), tif = join(dir, `${name}.tif`);
      await writeFile(ascii, `ncols 32\nnrows 32\nxllcorner ${x}\nyllcorner ${y}\ncellsize 10\nNODATA_value -9999\n` + Array.from({ length: 32 }, (_, r) => Array.from({ length: 32 }, (_, c) => offset + r + c).join(' ')).join('\n'));
      await run('gdal_translate', ['-q', ...(crs ? ['-a_srs', crs] : []), '-ot', 'Float32', ascii, tif]);
      return { name: `${name}.tif`, mimeType: 'image/tiff', buffer: await readFile(tif) };
    };
    // The east DTM tile arrives without a CRS (like DEMNAS GMT exports) and is fixed in the console.
    const files = [await tile('kidul_dtm_west', 700000, 10), await tile('kidul_dtm_east', 700320, 20, null), await tile('kidul_dsm', 700000, 30)];
    await page.goto('/');
    await expect(page.locator('#connection')).toContainText('Worker connected', { timeout: 30000 });
    await page.locator('#eg-toggle-row').click();
    await expect(page.getByRole('switch', { name: /Elevation group/ })).toBeChecked();
    await expect(page.locator('#eg-create')).toBeVisible();
    await expect(page.locator('#dataset-picker')).toBeHidden();
    await expect(page.locator('#input-source-tabs .source-tab')).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'New elevation group', exact: true })).toHaveCount(0);
    await page.locator('#eg-name').fill(groupName);
    await page.locator('#eg-files').setInputFiles(files);
    const composer = page.locator('#eg-composer');
    await expect(composer).toBeVisible();
    await expect(composer.locator('.eg-file.eg-ready')).toHaveCount(2, { timeout: 30000 });
    const held = composer.locator('.eg-file.eg-held');
    await expect(held).toHaveCount(1);
    const draftCard = page.locator('#eg-list .eg-group').filter({ hasText: groupName });
    await expect(draftCard).toHaveCount(0);
    await page.locator('#eg-toggle-row').click();
    await expect(composer).toBeHidden();
    await draftCard.getByRole('button', { name: 'Continue editing' }).click();
    await expect(composer).toBeVisible();
    await expect(draftCard).toHaveCount(0);
    await expect(held).toContainText('kidul_dtm_east.tif');
    await expect(composer.locator('.eg-check')).toContainText('1 need preparation');
    await held.getByRole('button', { name: 'Assign CRS…' }).click();
    const prep = held.locator('.eg-prep');
    await expect(prep).toContainText('coordinates look like meters');
    await prep.getByRole('combobox', { name: 'CRS to assign' }).selectOption('EPSG:32748');
    await page.screenshot({ path: join(process.env.TILEO_SCREENSHOT_DIR ?? dir, 'elevation-group-prepare.png'), fullPage: true });
    await prep.getByRole('button', { name: 'Apply' }).click();
    await expect(composer.locator('.eg-file.eg-ready')).toHaveCount(3, { timeout: 30000 });
    await expect(composer).toContainText('assigned CRS EPSG:32748 (pixels unchanged)');
    await expect(composer.getByRole('button', { name: 'Restore original' })).toHaveCount(1);
    // Kind guessed from filenames: two DTM tiles and one DSM.
    await expect(composer.locator('.eg-kind-dtm .eg-file')).toHaveCount(2);
    await expect(composer.locator('.eg-kind-dsm .eg-file')).toHaveCount(1);
    // Missing vertical metadata is reported before publishing.
    await expect(composer).toContainText('Declare the height reference');
    for (const kind of ['dtm', 'dsm']) {
      const section = composer.locator(`.eg-kind-${kind}`);
      await section.getByRole('combobox', { name: 'Unit' }).selectOption('m');
      await section.getByRole('combobox', { name: 'Height reference' }).selectOption('orthometric');
      await section.getByRole('combobox', { name: 'Vertical datum' }).fill('EGM2008 geoid');
      await section.getByRole('combobox', { name: 'Vertical datum' }).dispatchEvent('change');
    }
    await expect(composer).toContainText('All checks passed', { timeout: 10000 });
    await expect(composer.locator('.eg-kind-dtm')).toContainText('Mosaic 64 × 32 px');
    await page.screenshot({ path: join(process.env.TILEO_SCREENSHOT_DIR ?? dir, 'elevation-group-composer.png'), fullPage: true });
    await composer.getByRole('button', { name: 'Publish group' }).click();
    const byName = (name: string) => page.locator('.eg-group').filter({ has: page.locator('.job-head strong').getByText(name, { exact: true }) });
    const card = byName(groupName);
    await expect(card.locator('.badge')).toHaveText('READY', { timeout: 60000 });
    await expect(card.locator('.eg-layer')).toHaveCount(2);
    await card.getByRole('button', { name: 'BBOX subset' }).click();
    await card.getByRole('button', { name: 'Whole layer' }).click();
    await card.locator('.eg-subset select').selectOption('dtm');
    await card.getByRole('button', { name: 'Whole layer' }).click();
    await expect(card.locator('.eg-subset-summary')).toContainText('EPSG:4326');
    await page.screenshot({ path: join(process.env.TILEO_SCREENSHOT_DIR ?? dir, 'elevation-group-ready.png'), fullPage: true });
    const download = page.waitForEvent('download');
    await card.getByRole('button', { name: 'Download GeoTIFF' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/-dtm-subset\.tif$/);
    const saved = join(dir, 'subset.tif'); await file.saveAs(saved);
    const info = JSON.parse(await run('gdalinfo', ['-json', saved], { capture: true }));
    expect(info.bands[0].mask.flags).toEqual(['PER_DATASET']);
    expect(info.metadata[''].TILEO_ELEVATION_KIND).toBe('dtm');
    // A published layer opens in the COG elevation preview, streamed from the group COG.
    const cogRequests: string[] = [];
    page.on('request', request => { if (/\/api\/elevation-groups\/[^/]+\/layers\/dtm\/cog/.test(request.url())) cogRequests.push(request.url()); });
    await card.locator('.eg-layer', { hasText: 'DTM' }).getByRole('button', { name: 'Preview' }).click();
    await expect(page.locator('#preview-name')).toHaveText(`${groupName} · DTM`, { timeout: 15000 });
    await expect(page.locator('#preview-state')).toHaveText('Dataset loaded');
    await expect.poll(() => cogRequests.length, { timeout: 15000 }).toBeGreaterThan(0);
    await page.screenshot({ path: join(process.env.TILEO_SCREENSHOT_DIR ?? dir, 'elevation-group-preview.png'), fullPage: true });
    // Terrain tiles from the published DTM: a regular job linked to the group.
    await card.locator('.eg-layer', { hasText: 'DTM' }).getByRole('button', { name: 'Tiles' }).click();
    const tilesForm = card.locator('.eg-tiles');
    await expect(tilesForm).toContainText('Native resolution reaches zoom 14');
    await tilesForm.getByRole('spinbutton', { name: 'Minimum zoom' }).fill('13');
    await expect(tilesForm).toContainText('tiles (256 px');
    await tilesForm.getByRole('button', { name: 'Create tiles' }).click();
    const output = card.locator('.eg-output');
    await expect(output.locator('.badge')).toHaveText('READY', { timeout: 60000 });
    await expect(output).toContainText('DTM Terrain-RGB'); await expect(output).toContainText('z13–14 · MBTiles + PMTiles');
    await expect(output.getByRole('link', { name: 'PMTiles' })).toHaveAttribute('href', /download\?file=pmtiles$/);
    await output.getByRole('button', { name: 'Preview 3D' }).click();
    await expect(page.locator('#preview-name')).toContainText('DTM Terrain-RGB', { timeout: 15000 });
    await expect(page.locator('#preview-state')).toHaveText('Dataset loaded');
    await page.screenshot({ path: join(process.env.TILEO_SCREENSHOT_DIR ?? dir, 'elevation-group-terrain.png'), fullPage: true });
    await expect(page.locator('#jobs')).not.toContainText('DTM Terrain-RGB');
    await output.getByLabel('More actions for DTM Terrain-RGB').click();
    await expect(output.getByRole('link', { name: 'Download ZIP' })).toBeVisible();
    await output.getByRole('button', { name: 'View log' }).click();
    await expect(page.locator('#log-dialog')).toBeVisible();
    await page.locator('#close-log').click();
    // Revise: a new draft with the same files, kinds and declarations; add a tile north of the west DTM.
    await card.getByLabel('More group actions').click();
    await card.getByRole('button', { name: /^Revise/ }).click();
    await expect(composer).toBeVisible();
    await expect(composer.locator('.eg-composer-head')).toContainText(`${groupName} (rev 2)`);
    await expect(composer.locator('.eg-kind-dtm .eg-file')).toHaveCount(2);
    await expect(composer).toContainText('All checks passed', { timeout: 10000 });
    const chooser = page.waitForEvent('filechooser');
    await composer.getByRole('button', { name: 'Add files' }).click();
    await (await chooser).setFiles([await tile('kidul_dtm_north', 700000, 50, 'EPSG:32748', 9310000)]);
    await expect(composer.locator('.eg-kind-dtm .eg-file.eg-ready')).toHaveCount(3, { timeout: 30000 });
    await expect(composer.locator('.eg-kind-dtm')).toContainText('Mosaic 64 × 64 px', { timeout: 10000 });
    await composer.getByRole('button', { name: 'Publish group' }).click();
    const revised = byName(`${groupName} (rev 2)`);
    await expect(revised.locator('.badge')).toHaveText('READY', { timeout: 60000 });
    await expect(card).toContainText('Superseded by');
    // Reprocess: the same sources and settings as another revision.
    await card.getByLabel('More group actions').click();
    await card.getByRole('button', { name: /^Reprocess/ }).click();
    await expect(byName(`${groupName} (rev 3)`)).toHaveCount(1, { timeout: 10000 });
    await expect(byName(`${groupName} (rev 3)`).locator('.badge')).toHaveText('READY', { timeout: 60000 });
    await page.screenshot({ path: join(process.env.TILEO_SCREENSHOT_DIR ?? dir, 'elevation-group-revisions.png'), fullPage: true });
    // Group publish jobs stay out of the generic job list.
    await expect(page.locator('#jobs')).not.toContainText('elevation group');
    for (let remaining = 3; remaining > 0; remaining--) {
      const target = page.locator('.eg-group', { hasText: groupName }).first();
      await target.getByLabel('More group actions').click();
      await target.getByTitle('Delete group, sources and outputs').click();
      await expect(page.locator('.eg-group', { hasText: groupName })).toHaveCount(remaining - 1, { timeout: 10000 });
    }
    expect(errors).toEqual([]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('elevation group: sidecars, ZIP archive and S3 prefix import', async ({ page, request }) => {
  test.setTimeout(240_000);
  const dir = await mkdtemp(join(tmpdir(), 'tileo-group-ingest-'));
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => void dialog.accept());
  await page.route('**/api/basemap/osm/**', route => route.fulfill({ status: 204 }));
  const groupName = `Ingest ${Date.now()}`;
  const { run } = await import(new URL('../../dist/process.js', import.meta.url).href);
  const { ZipFile } = await import('yazl');
  const { createWriteStream } = await import('node:fs');
  const { createServer } = await import('node:http');
  // A GeoTIFF without georeference plus a world file and a .prj, like many GIS exports.
  const bare = async (name: string, value: number) => {
    const ascii = join(dir, `${name}.asc`), tif = join(dir, `${name}.tif`);
    await writeFile(ascii, 'ncols 32\nnrows 32\nxllcorner 0\nyllcorner 0\ncellsize 1\nNODATA_value -9999\n' + Array.from({ length: 32 }, (_, r) => Array.from({ length: 32 }, (_, c) => value + r + c).join(' ')).join('\n'));
    await run('gdal_translate', ['-q', '-ot', 'Float32', '-co', 'PROFILE=BASELINE', ascii, tif]);
    await rm(`${tif}.aux.xml`, { force: true });
    return tif;
  };
  const prj = (await run('gdalsrsinfo', ['-o', 'wkt_esri', 'EPSG:32748'], { capture: true })).trim();
  const tfw = (x: number) => `10\n0\n0\n-10\n${x + 5}\n9309995\n`;
  try {
    const west = await bare('dtm_west', 10);
    await writeFile(join(dir, 'dtm_west.tfw'), tfw(700000)); await writeFile(join(dir, 'dtm_west.prj'), prj);
    const east = await bare('dtm_east', 20);
    const zipPath = join(dir, 'tiles.zip');
    await new Promise<void>((resolve, reject) => {
      const zip = new ZipFile();
      zip.addFile(east, 'jawa/dtm_east.tif'); zip.addBuffer(Buffer.from(tfw(700320)), 'jawa/dtm_east.tfw'); zip.addBuffer(Buffer.from(prj), 'jawa/dtm_east.prj');
      zip.addBuffer(Buffer.from('x'), '__MACOSX/jawa/._dtm_east.tif'); zip.addBuffer(Buffer.from('notes'), 'jawa/readme.txt');
      zip.end(); zip.outputStream.pipe(createWriteStream(zipPath)).on('finish', () => resolve()).on('error', reject);
    });
    await page.goto('/');
    await expect(page.locator('#connection')).toContainText('Worker connected', { timeout: 30000 });
    await page.locator('#eg-toggle-row').click();
    await expect(page.getByRole('switch', { name: /Elevation group/ })).toBeChecked();
    await page.locator('#eg-name').fill(groupName);
    // Raster and sidecars selected together: the server embeds them into one GeoTIFF.
    await page.locator('#eg-files').setInputFiles([west, join(dir, 'dtm_west.tfw'), join(dir, 'dtm_west.prj')]);
    const composer = page.locator('#eg-composer');
    await expect(composer.locator('.eg-file.eg-ready')).toHaveCount(1, { timeout: 30000 });
    await expect(composer).toContainText('embedded sidecars');
    await expect(composer.locator('.eg-file')).toContainText('EPSG:32748');
    // A ZIP dropped into the same draft is imported on the server.
    await page.locator('#eg-files').setInputFiles(zipPath);
    await expect(composer.locator('.eg-file.eg-ready')).toHaveCount(2, { timeout: 30000 });
    await expect(composer).toContainText('From tiles.zip → jawa/dtm_east.tif');
    for (const field of ['Unit', 'Height reference']) await composer.locator('.eg-kind-dtm').getByRole('combobox', { name: field }).selectOption(field === 'Unit' ? 'm' : 'ellipsoid');
    await expect(composer.locator('.eg-kind-dtm')).toContainText('Mosaic 64 × 32 px', { timeout: 10000 });
    // S3 / MinIO prefix: only when the test server is configured with the mock connection (see TESTING.md).
    const connections = await (await request.get('/api/storage/connections')).json() as { id: string }[];
    if (connections.some(connection => connection.id === 'mock-s3')) {
      const north = await bare('dtm_north', 30);
      const objects = new Map<string, Buffer>([['jawa/north/dtm_north.tif', await readFile(north)], ['jawa/north/dtm_north.tfw', Buffer.from(tfw(700000).replace('9309995', '9310315'))], ['jawa/north/dtm_north.prj', Buffer.from(prj)]]);
      const server = createServer((rq, rs) => {
        const url = new URL(rq.url!, 'http://mock');
        if (url.searchParams.get('list-type') === '2') {
          const keys = [...objects.keys()].filter(key => key.startsWith(url.searchParams.get('prefix') ?? ''));
          rs.setHeader('content-type', 'application/xml');
          rs.end(`<ListBucketResult><IsTruncated>false</IsTruncated>${keys.map(key => `<Contents><Key>${key}</Key><Size>${objects.get(key)!.length}</Size><ETag>"e"</ETag></Contents>`).join('')}</ListBucketResult>`);
          return;
        }
        const body = objects.get(decodeURIComponent(url.pathname.replace(/^\/dem\//, '')));
        if (!body) { rs.statusCode = 404; rs.end(); return; }
        rs.setHeader('etag', '"e"'); rs.end(body);
      });
      await new Promise<void>(resolve => server.listen(Number(process.env.TILEO_MOCK_S3_PORT ?? 9555), '127.0.0.1', () => resolve()));
      try {
        await composer.getByRole('button', { name: 'S3 / MinIO' }).click();
        const panel = composer.locator('.eg-s3');
        await panel.getByRole('textbox', { name: 'Prefix' }).fill('jawa/');
        await panel.getByRole('button', { name: 'List objects' }).click();
        await expect(panel).toContainText('1 GeoTIFF + 2 sidecars');
        await page.screenshot({ path: join(process.env.TILEO_SCREENSHOT_DIR ?? dir, 'elevation-group-s3.png'), fullPage: true });
        await panel.getByRole('button', { name: 'Import 1 GeoTIFF' }).click();
        await expect(composer.locator('.eg-file.eg-ready')).toHaveCount(3, { timeout: 30000 });
        await expect(composer).toContainText('From s3://dem/jawa/north/dtm_north.tif');
        await expect(composer.locator('.eg-kind-dtm')).toContainText('Mosaic 64 × 64 px', { timeout: 10000 });
      } finally { server.close(); }
    }
    // Draft preview: per-block COGs and a priority-ordered VRT, shown in 3D before publishing.
    await composer.getByRole('button', { name: 'Preview draft' }).click();
    await expect(composer.locator('.eg-preview-box')).toContainText('Draft preview ready', { timeout: 60000 });
    await expect(composer.locator('.eg-preview-box').getByRole('button', { name: /^DTM · \d blocks$/ })).toBeVisible();
    await expect(page.locator('#preview-name')).toContainText('DTM draft preview', { timeout: 15000 });
    await expect(page.locator('#preview-state')).toHaveText('Dataset loaded');
    await page.screenshot({ path: join(process.env.TILEO_SCREENSHOT_DIR ?? dir, 'elevation-group-ingest.png'), fullPage: true });
    await composer.getByRole('button', { name: 'Close' }).click();
    const card = page.locator('.eg-group').filter({ has: page.locator('.job-head strong').getByText(groupName, { exact: true }) });
    await card.getByLabel('More group actions').click();
    await card.getByTitle('Delete group, sources and outputs').click();
    await expect(card).toHaveCount(0, { timeout: 10000 });
    expect(errors).toEqual([]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
