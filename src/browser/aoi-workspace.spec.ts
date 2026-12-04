import { test, expect, type APIRequestContext } from '@playwright/test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Processed Elevation Group → workspace → outline and line analysis in the console.
test('workspace analyses a polygon and a profile on a published Elevation Group', async ({ page, request }) => {
  test.setTimeout(300_000);
  const stamp = Date.now();
  const groupName = `AOI ${stamp}`;
  const mixedName = `Campuran ${stamp}`;
  const workspaceName = `Analisis ${stamp}`;
  const dir = await mkdtemp(join(tmpdir(), 'tileo-aoi-browser-'));
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => void dialog.accept());
  await page.route('**/api/basemap/osm/**', route => route.fulfill({ status: 204 }));
  try {
    const { run } = await import(new URL('../../dist/process.js', import.meta.url).href);
    const ascii = async (name: string, value: (r: number, c: number) => number) => {
      const path = join(dir, `${name}.asc`);
      await writeFile(path, `ncols 20\nnrows 20\nxllcorner 106.81\nyllcorner -6.25\ncellsize 0.001\nNODATA_value -9999\n` + Array.from({ length: 20 }, (_, r) => Array.from({ length: 20 }, (_, c) => value(r, c)).join(' ')).join('\n') + '\n');
      const tif = join(dir, `${name}.tif`);
      await run('gdal_translate', ['-q', '-a_srs', 'EPSG:4326', '-ot', 'Float32', path, tif]);
      return { name: `${name}.tif`, mimeType: 'image/tiff', buffer: await readFile(tif) };
    };
    const dtm = await ascii('dtm', (r, c) => r === 10 && c === 3 ? -9999 : r * 20 + c - 50);
    const dsm = await ascii('dsm', (r, c) => 50 + r + c);
    // Creates a group with a DTM and a DSM, publishes it and waits until it is READY.
    const publishGroup = async (name: string, dsmDatum: string) => {
      const created = await (await request.post('/api/elevation-groups', { data: { name, files: [dtm.name, dsm.name] } })).json() as { groupId: string; files: { fileId: string; filename: string }[] };
      const slot = (filename: string) => created.files.find(file => file.filename === filename)!.fileId;
      for (const source of [dtm, dsm]) {
        const response = await request.post(`/api/elevation-groups/${created.groupId}/files/${slot(source.name)}`, { headers: { 'content-type': 'application/octet-stream' }, data: source.buffer });
        expect(response.status()).toBe(200);
      }
      const published = await request.post(`/api/elevation-groups/${created.groupId}/publish`, { data: { layers: {
        dtm: { fileIds: [slot(dtm.name)], unit: 'm', heightReference: 'orthometric', verticalDatum: 'EGM2008 geoid' },
        dsm: { fileIds: [slot(dsm.name)], unit: 'm', heightReference: 'orthometric', verticalDatum: dsmDatum },
      } } });
      expect(published.status()).toBe(202);
      await waitReady(request, created.groupId);
    };
    await publishGroup(groupName, 'EGM2008 geoid');
    await publishGroup(mixedName, 'EGM96 geoid');

    await page.goto('/');
    await expect(page.locator('#connection')).toContainText('Worker connected', { timeout: 30_000 });
    const card = page.locator('#eg-list .eg-group', { hasText: groupName });
    await expect(card).toHaveCount(1, { timeout: 30_000 });
    await expect(card.locator('.eg-chip', { hasText: 'Elevation Group' })).toBeVisible();
    await card.getByRole('button', { name: 'Add to workspace' }).click();
    const picker = page.getByRole('dialog', { name: 'Add to workspace' });
    await expect(picker.getByRole('button', { name: 'Add and open' })).toBeDisabled();
    const creation = picker.locator('details');
    await expect(creation).toBeVisible();
    if (!await picker.getByLabel('Workspace name', { exact: true }).isVisible()) {
      await creation.locator('summary').click();
    }
    await picker.getByLabel('Workspace name', { exact: true }).fill(workspaceName);
    await picker.getByRole('button', { name: 'Create workspace' }).click();
    await picker.getByRole('button', { name: 'Add and open' }).click();

    const editor = page.getByRole('region', { name: 'Project workspace' });
    await expect(editor).toBeVisible({ timeout: 60_000 });
    await editor.getByRole('button', { name: 'Processing Toolbox', exact: true }).click();
    await expect(editor.locator('.ws-layer')).toHaveCount(2, { timeout: 60_000 });

    // Polygon: statistics, GeoTIFF, ZIP and DSM − DTM downloads from the same outline.
    const polygon = join(dir, 'batas.geojson');
    await writeFile(polygon, JSON.stringify({ type: 'Feature', properties: { name: 'Blok uji' }, geometry: { type: 'Polygon', coordinates: [[[106.812, -6.248], [106.828, -6.248], [106.828, -6.232], [106.812, -6.232], [106.812, -6.248]]] } }));
    await editor.getByRole('button', { name: 'Drawings', exact: true }).click();
    await editor.locator('input[type=file][accept*=geojson]').setInputFiles(polygon);
    await editor.getByRole('button', { name: 'Analysis', exact: true }).click();
    await expect(editor.getByText('GeoJSON imported.')).toBeVisible();
    await expect(editor.getByRole('button', { name: 'Download DSM − DTM' })).toBeEnabled({ timeout: 30_000 });
    await editor.getByRole('button', { name: 'Check coverage and statistics' }).click();
    await expect(editor.getByText(/% valid/).first()).toBeVisible({ timeout: 60_000 });
    await expect(editor.getByText(/Min .* Max .* Mean/).first()).toBeVisible();

    await editor.getByText('Export multiple layers').click();
    const zip = page.waitForEvent('download');
    await editor.getByRole('button', { name: 'Download ZIP' }).click();
    expect((await zip).suggestedFilename()).toMatch(/\.zip$/);
    const tif = page.waitForEvent('download');
    await editor.getByRole('button', { name: 'Download GeoTIFF' }).click();
    expect((await tif).suggestedFilename()).toMatch(/\.tif$/);
    const difference = page.waitForEvent('download');
    await editor.getByRole('button', { name: 'Download DSM − DTM' }).click();
    expect((await difference).suggestedFilename()).toMatch(/-dsm-minus-dtm\.tif$/);

    // Line: profile chart and CSV export; a LineString switches the analysis panel to profile mode by itself.
    const line = join(dir, 'profil.geojson');
    await writeFile(line, JSON.stringify({ type: 'Feature', properties: { name: 'Profil uji' }, geometry: { type: 'LineString', coordinates: [[106.815, -6.241], [106.825, -6.241]] } }));
    await editor.getByRole('button', { name: 'Drawings', exact: true }).click();
    await editor.locator('input[type=file][accept*=geojson]').setInputFiles(line);
    await editor.getByRole('button', { name: 'Analysis', exact: true }).click();
    await expect(editor.getByText('GeoJSON imported.')).toBeVisible();
    await editor.getByRole('button', { name: 'Calculate profile' }).click();
    await expect(editor.locator('canvas[aria-label^="Profile from"]')).toBeVisible({ timeout: 60_000 });
    const csv = page.waitForEvent('download');
    await editor.getByRole('button', { name: 'Download profile CSV' }).click();
    expect((await csv).suggestedFilename()).toMatch(/\.csv$/);

    // Save the drawings, then add the mixed-datum group, pick the outline, and ask for DSM − DTM: the reason is shown.
    await editor.getByRole('button', { name: 'Save workspace' }).click();
    await expect(editor.getByText('Workspace saved.')).toBeVisible();
    await editor.getByRole('button', { name: 'Close workspace' }).click();
    await page.getByRole('button', { name: 'Workspaces' }).click();
    await page.getByRole('button', { name: 'All results' }).click();
    const mixedCard = page.locator('#eg-list .eg-group', { hasText: mixedName });
    await mixedCard.getByRole('button', { name: 'Add to workspace' }).click();
    await picker.getByLabel('Workspace', { exact: true }).selectOption({ label: workspaceName });
    await picker.getByRole('button', { name: 'Add and open' }).click();
    await expect(editor).toBeVisible({ timeout: 60_000 });
    await editor.getByRole('button', { name: 'Processing Toolbox', exact: true }).click();
    await expect(editor.locator('.ws-layer')).toHaveCount(4, { timeout: 60_000 });
    await editor.getByRole('button', { name: 'Drawings', exact: true }).click();
    await editor.getByLabel('Drawing', { exact: true }).selectOption({ label: 'Blok uji' });
    await editor.getByRole('button', { name: 'Analysis', exact: true }).click();
    await editor.getByLabel('Elevation group').selectOption({ label: mixedName });
    await editor.getByRole('button', { name: 'Download DSM − DTM' }).click();
    await expect(editor.getByText('DSM and DTM require the same known vertical reference and datum.')).toBeVisible({ timeout: 30_000 });
    expect(errors).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function waitReady(request: APIRequestContext, groupId: string) {
  await expect.poll(async () => (await (await request.get(`/api/elevation-groups/${groupId}`)).json()).status, { timeout: 180_000, intervals: [500] }).toBe('READY');
}
