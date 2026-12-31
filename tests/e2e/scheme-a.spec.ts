import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { snapshot, startJourney, travelToEncounter, waitForCameraSettled } from './helpers';

interface ExtendedDiagnostics {
	hd2d(): { enabled: boolean; preset: string; dofEnabled: boolean; bloomEnabled: boolean; shadowsEnabled: boolean; focusDepth: number; halfFloat: boolean };
	actors(): { renderer: string; actorCount: number; unlimited: boolean; glError: number };
	toggleEditor(): void;
	editorJson(): string;
}

test('HD-2D pipeline, direct Spine 3D renderer, equipment, save/load, and DEV placement work cleanly', async ({ page }, info) => {
	const errors: string[] = [];
	page.on('pageerror', err => errors.push(err.message));

	await startJourney(page);
	await waitForCameraSettled(page);

	const hd2d = await page.evaluate(() => (window as unknown as { __hotel: ExtendedDiagnostics }).__hotel.hd2d());
	expect(hd2d.enabled).toBe(true);
	expect(hd2d.dofEnabled).toBe(true);
	expect(hd2d.bloomEnabled).toBe(true);
	expect(hd2d.focusDepth).toBeGreaterThan(1);

	const actors = await page.evaluate(() => (window as unknown as { __hotel: ExtendedDiagnostics }).__hotel.actors());
	expect(actors.renderer).toBe('direct-mesh');
	expect(actors.unlimited).toBe(true);
	expect(actors.actorCount).toBe(7); // 3 party + 4 patrolling enemies
	expect(actors.glError).toBe(0);

	if (info.project.name === 'edge') {
		await mkdir('.qa/screenshots', { recursive: true });
		await page.screenshot({ path: '.qa/screenshots/hd2d-explore.png' });
	}

	// Open Graphics modal (G), toggle Bloom/preset, restore high
	await page.keyboard.press('g');
	const gfx = page.getByRole('dialog', { name: '画质设置' });
	await expect(gfx).toBeVisible();
	await gfx.locator('[data-preset="medium"]').click();
	let updatedHd2d = await page.evaluate(() => (window as unknown as { __hotel: ExtendedDiagnostics }).__hotel.hd2d());
	expect(updatedHd2d.preset).toBe('medium');
	await gfx.locator('[data-toggle="bloom"]').uncheck();
	updatedHd2d = await page.evaluate(() => (window as unknown as { __hotel: ExtendedDiagnostics }).__hotel.hd2d());
	expect(updatedHd2d.bloomEnabled).toBe(false);
	await gfx.locator('[data-preset="high"]').click();
	await page.keyboard.press('Escape');
	await expect(gfx).not.toBeVisible();

	// Open Operator/Equipment modal (O), equip item and verify stat update
	await page.keyboard.press('o');
	const op = page.getByRole('dialog', { name: '干员与装备' });
	await expect(op).toBeVisible();
	await op.locator('[data-equip="eq_staff_arts"]').click();
	await expect(op.locator('.stat-grid')).toContainText('23'); // Amiya 18 + 5
	await page.keyboard.press('Escape');

	// Save to slot 1 with chained=true, toggle chain off via L, load slot 1 and verify restoration
	await page.keyboard.press('k');
	const save = page.getByRole('dialog', { name: '存档管理' });
	await expect(save).toBeVisible();
	await save.locator('[data-save-action="save-1"]').click();
	await expect(save.locator('.save-feedback')).toContainText('槽位 1');
	await page.keyboard.press('Escape');

	await page.keyboard.press('l');
	expect((await snapshot(page)).partyChained).toBe(false);
	await page.keyboard.press('k');
	await save.locator('[data-save-action="load-1"]').click();
	await page.keyboard.press('Escape');
	expect((await snapshot(page)).partyChained).toBe(true);

	// DEV placement tool (F9)
	await page.keyboard.press('F9');
	const editor = page.locator('.dev-placement');
	await expect(editor).toBeVisible();
	const jsonBefore = await page.evaluate(() => (window as unknown as { __hotel: ExtendedDiagnostics }).__hotel.editorJson());
	expect(JSON.parse(jsonBefore).id).toBe('hotel');
	await page.keyboard.press('F9');
	await expect(editor).not.toBeVisible();

	// Check combat screenshot under HD-2D pipeline
	await travelToEncounter(page);
	await waitForCameraSettled(page);
	const combatActors = await page.evaluate(() => (window as unknown as { __hotel: ExtendedDiagnostics }).__hotel.actors());
	expect(combatActors.actorCount).toBe(7);
	expect(combatActors.glError).toBe(0);
	if (info.project.name === 'edge') {
		await page.screenshot({ path: '.qa/screenshots/hd2d-combat.png' });
	}

	expect(errors).toEqual([]);
});
