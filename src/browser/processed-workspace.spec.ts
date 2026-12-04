import { test, expect } from '@playwright/test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Processed jobs (rename, raw download) and the workspace flow: add a result,
// import outlines, measure, undo, save, reopen, export, rename, and keep drawings
// when the source job is deleted.
test('processed job rename, raw download and workspace editing, export and recovery', async ({ page, request }) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const filename = `batas-${stamp}.geojson`;
  const projectName = `Survei ${stamp}`;
  const workspaceName = `Workspace ${stamp}`;
  const renamed = `Workspace ${stamp} (baru)`;
  const dir = await mkdtemp(join(tmpdir(), 'tileo-processed-'));
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/basemap/osm/**', route => route.fulfill({ status: 204 }));
  const prompts: string[] = [];
  page.on('dialog', async dialog => {
    if (dialog.type() === 'prompt') { prompts.push(dialog.message()); await dialog.accept(prompts.length === 1 ? projectName : renamed); }
    else await dialog.accept();
  });
  try {
    const source = JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: 'batas' }, geometry: { type: 'Point', coordinates: [110.37, -7.79] } }] });
    const upload = await request.post(`/api/jobs?filename=${encodeURIComponent(filename)}`, { headers: { 'content-type': 'application/octet-stream' }, data: source });
    expect(upload.status()).toBe(202);
    const job = await upload.json();
    await expect.poll(async () => (await (await request.get(`/api/jobs/${job.id}`)).json()).status, { timeout: 120_000, intervals: [500] }).toBe('SUCCEEDED');

    await page.goto('/');
    await expect(page.locator('#connection')).toContainText('Worker connected', { timeout: 30_000 });
    await expect(page.locator('#jobs article', { hasText: filename })).toHaveCount(1, { timeout: 30_000 });
    const card = () => page.locator('#jobs article', { hasText: filename });

    // Rename: the display name replaces the filename on the card, and the filename stays visible below it.
    await card().getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await expect(card().locator('strong', { hasText: projectName })).toBeVisible();
    await expect(card()).toContainText(filename);

    // Raw download keeps the original bytes and filename.
    await card().getByRole('button', { name: 'More actions' }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: 'Download raw' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe(filename);
    const saved = join(dir, filename);
    await file.saveAs(saved);
    expect(await readFile(saved, 'utf8')).toBe(source);

    // Add the result to a new workspace.
    await card().getByRole('button', { name: 'Add to workspace' }).click();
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
    await expect(editor.getByLabel('Workspace name')).toHaveValue(workspaceName);
    await expect(editor.getByRole('button', { name: 'Line', exact: true })).toBeVisible();
    await expect(editor.getByRole('button', { name: 'Polygon', exact: true })).toBeVisible();
    await expect(page.locator('#map-stage')).toBeHidden();
    await editor.getByRole('button', { name: 'Processing Toolbox', exact: true }).click();
    await expect(editor.locator('.ws-layer')).toHaveCount(1, { timeout: 60_000 });
    const drawingOptions = () => editor.locator('select:has(option:text-is("Choose a drawing"))').locator('option');

    // Import an outline: it is measured and carries its name and notes.
    const outline = join(dir, 'outline.geojson');
    await writeFile(outline, JSON.stringify({ type: 'Feature', properties: { name: 'Batas survei', note: 'uji' }, geometry: { type: 'Polygon', coordinates: [[[110.36, -7.80], [110.38, -7.80], [110.38, -7.78], [110.36, -7.78], [110.36, -7.80]]] } }));
    await editor.getByRole('button', { name: 'Drawings', exact: true }).click();
    await editor.locator('input[type=file][accept*=geojson]').setInputFiles(outline);
    await expect(editor.getByText('GeoJSON imported.')).toBeVisible();
    await expect(editor.getByText(/m² · .* m perimeter/)).toBeVisible();
    await expect(editor.getByLabel('Notes')).toHaveValue('uji');

    // An invalid import explains the problem instead of adding anything.
    const broken = join(dir, 'broken.geojson');
    await writeFile(broken, JSON.stringify({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[110.36, -7.80], [110.38, -7.80]]] } }));
    await editor.locator('input[type=file][accept*=geojson]').setInputFiles(broken);
    await expect(editor.getByRole('status')).not.toHaveText('GeoJSON imported.');
    await expect(editor.getByRole('status')).not.toHaveText('');
    await expect(drawingOptions()).toHaveCount(2);

    // A point is a second drawing; Undo removes only that last change.
    const point = join(dir, 'titik.geojson');
    await writeFile(point, JSON.stringify({ type: 'Feature', properties: { name: 'Titik uji' }, geometry: { type: 'Point', coordinates: [110.37, -7.79] } }));
    await editor.locator('input[type=file][accept*=geojson]').setInputFiles(point);
    await expect(drawingOptions()).toHaveCount(3);
    await editor.getByRole('button', { name: 'Undo' }).click();
    await expect(drawingOptions()).toHaveCount(2);

    // Download all drawings as one GeoJSON file.
    const geojson = page.waitForEvent('download');
    await editor.getByRole('button', { name: 'Download all GeoJSON' }).click();
    expect((await geojson).suggestedFilename()).toBe(`${workspaceName}.geojson`);

    await editor.getByRole('button', { name: 'Save workspace' }).click();
    await expect(editor.getByText('Workspace saved.')).toBeVisible();
    await editor.getByRole('button', { name: 'Close workspace' }).click();

    await expect(page.locator('#map-stage')).toBeVisible();

    // The workspace list shows the counts; reopening restores the drawing.
    await page.getByRole('button', { name: 'Workspaces' }).click();
    const row = page.locator('#workspace-list article', { hasText: workspaceName });
    await expect(row).toContainText('1 layer · 1 drawing');
    await row.getByRole('button', { name: 'Open workspace' }).click();
    await expect(editor).toBeVisible({ timeout: 60_000 });
    await expect(editor.locator('select').filter({ hasText: 'Batas survei' })).toHaveCount(1);
    await editor.getByRole('button', { name: 'Close workspace' }).click();

    // Rename the workspace from the list.
    await page.getByRole('button', { name: 'Workspaces' }).click();
    await row.getByLabel('Workspace actions').click();
    await row.getByRole('button', { name: 'Rename workspace' }).click();
    await expect(page.locator('#workspace-list article', { hasText: renamed })).toBeVisible();
    expect(prompts[1]).toBe('Workspace name');

    // Delete the source job: the layer is marked unavailable and the drawing stays.
    expect((await request.delete(`/api/jobs/${job.id}`)).status()).toBe(200);
    await page.locator('#workspace-list article', { hasText: renamed }).getByRole('button', { name: 'Open workspace' }).click();
    await expect(editor).toBeVisible({ timeout: 60_000 });
    await editor.getByRole('button', { name: 'Processing Toolbox', exact: true }).click();
    await expect(editor.getByText(/Source unavailable/)).toBeVisible({ timeout: 30_000 });
    await expect(editor.locator('select').filter({ hasText: 'Batas survei' })).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
