import { describe, expect, it } from 'vitest';
import { DEFAULT_GRAPHICS_SETTINGS } from '../rendering/hd2d-lens';
import { deserializeSave, sanitizeGraphicsSettings, serializeSave, type SaveGameV2 } from './storage';

const sampleSave: SaveGameV2 = {
	version: 2,
	savedAt: '2026-12-31T06:00:00.000Z',
	levelId: 'hotel',
	flags: { cleared: false, partyChained: true },
	selectedUnitId: 'hoshiguma',
	partyPositions: { amiya: { x: 21, z: 23 }, hoshiguma: { x: 20, z: 22 }, ansel: { x: 22, z: 22 } },
	partyLoadouts: [
		{ id: 'amiya', hp: 54, sp: 3, equipmentIds: ['eq_staff_rhodes'], inventory: { item_medkit: 1 } },
	],
	graphics: { ...DEFAULT_GRAPHICS_SETTINGS, bloomIntensity: 0.42 },
};

describe('save storage serialization', () => {
	it('round-trips a valid SaveGameV2 payload losslessly', () => {
		const raw = serializeSave(sampleSave);
		const loaded = deserializeSave(raw);
		expect(loaded).toEqual(sampleSave);
	});

	it('rejects malformed json, wrong version, and invalid coordinates', () => {
		expect(deserializeSave('not-json')).toBeNull();
		expect(deserializeSave(JSON.stringify({ ...sampleSave, version: 1 }))).toBeNull();
		expect(deserializeSave(JSON.stringify({ ...sampleSave, partyPositions: { amiya: { x: 'bad', z: 0 } } }))).toBeNull();
	});

	it('clamps out-of-range graphics parameters cleanly', () => {
		const sanitized = sanitizeGraphicsSettings({ preset: 'medium', bloomIntensity: 99, exposure: 0.01 });
		expect(sanitized.preset).toBe('medium');
		expect(sanitized.bloomIntensity).toBe(1.5);
		expect(sanitized.exposure).toBe(0.6);
	});
});
