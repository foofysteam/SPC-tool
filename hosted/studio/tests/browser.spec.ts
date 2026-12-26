import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test.use({
  launchOptions: { executablePath: process.env.CHROME_PATH, args: ['--enable-unsafe-swiftshader'] },
  viewport: { width: 1280, height: 820 },
});
test('edit both parts, save, reject stale writes, reopen and download matching outputs', async ({
  page,
  context,
}, testInfo) => {
  test.setTimeout(60000);
  const base = `http://127.0.0.1:${Number(process.env.STUDIO_TEST_PORT ?? 3448)}`;
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const label = (name: string) => page.getByLabel(name, { exact: true });
  const part = page.getByRole('combobox', { name: 'Part', exact: true });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base);
  await expect(page.locator('canvas')).toBeVisible({ timeout: 18000 });
  const width = (await label('Count').inputValue()) === '8' ? '720' : '750';
  const count = width === '720' ? '9' : '8';
  await page.screenshot({ path: testInfo.outputPath('studio.png'), fullPage: true });
  const other = await context.newPage();
  await other.goto(base);
  await expect(other.getByLabel('Count', { exact: true })).toBeVisible();
  await label('Count').fill(count);
  await label('Length (mm)').fill('20');
  await label('Stock material').fill('Brass C260');
  await label('Stock thickness (mm)').fill('1.25');
  await part.selectOption('1');
  await page.getByRole('radio', { name: 'Not specified' }).check();
  await part.selectOption('0');
  await button('Finish').click();
  await button('Satin brass').click();
  await button('Geometry').click();
  await label('Width (mm)').fill(width);
  await label('Face depth (mm)').fill('80');
  await expect(button('Save revision')).toBeDisabled();
  await label('Face depth (mm)').fill('10');
  await button('Front').click();
  await button('Explode view').click();
  await expect(button('Open outputs →')).toBeDisabled();
  const saved = page.waitForResponse((r) => r.request().method() === 'PUT');
  await button('Save revision').click();
  const { snapshot } = await (await saved).json();
  await expect(page.getByText(`Revision ${snapshot.revision} · Saved`)).toBeVisible();
  await other.getByLabel('Count', { exact: true }).fill('12');
  await other.getByRole('button', { name: 'Save revision' }).click();
  await expect(other.getByRole('main').getByRole('alert')).toContainText('Another tab saved first');
  await page.reload();
  await expect(label('Count')).toHaveValue(count);
  await expect(label('Stock material')).toHaveValue('Brass C260');
  await expect(label('Stock thickness (mm)')).toHaveValue('1.25');
  await expect(page.getByText(new RegExp(`W ${width}`))).toBeVisible();
  await page.setViewportSize({ width: 960, height: 600 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await button('Open outputs →').click();
  const file = async (name: string) => {
    const [dl] = await Promise.all([page.waitForEvent('download'), button(name).click()]);
    expect(dl.suggestedFilename()).toContain(`r${snapshot.revision}.`);
    await dl.saveAs(testInfo.outputPath(dl.suggestedFilename()));
    return readFile(await dl.path());
  };
  const svg = (await file('Download SVG drawing')).toString();
  expect(
    await page.evaluate(
      (xml) => !new DOMParser().parseFromString(xml, 'image/svg+xml').querySelector('parsererror'),
      svg,
    ),
  ).toBe(true);
  for (const value of [
    `Width ${width}`,
    `${count} × M4 pan head`,
    'Brass C260',
    '1.25 mm',
    'Satin brass',
    'Screws not specified',
  ])
    expect(svg).toContain(value);
  const data = JSON.parse((await file('Download JSON specifications')).toString());
  expect(data.design).toEqual(snapshot.design);
  expect(data.scope).toBeUndefined();
  const glb = await file('Download GLB model');
  expect(glb.toString('ascii', 0, 4)).toBe('glTF');
  expect(glb.readUInt32LE(8)).toBe(glb.length);
  const scene = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)));
  expect(scene.meshes).toHaveLength(2);
  const bounds = scene.accessors[scene.meshes[0].primitives[0].attributes.POSITION];
  expect(bounds.max[0] - bounds.min[0]).toBeCloseTo(Number(width) / 1000);
  expect(errors).toEqual([]);
});
