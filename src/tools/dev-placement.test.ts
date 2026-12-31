import { describe, expect, it } from 'vitest';
import { HOTEL_LEVEL } from '../data/levels/hotel';
import { buildLevelManifestPatch, createInitialMarkers } from './dev-placement';

describe('dev placement tool helpers', () => {
	it('creates markers for all level entities and exports updated coordinates', () => {
		const markers = createInitialMarkers(HOTEL_LEVEL);
		const party0 = markers.find(m => m.id === 'party-0')!;
		party0.x = 12.34567;
		party0.z = 18.76543;
		const trigger = markers.find(m => m.id === 'trigger-0')!;
		trigger.x = 26.5;

		const patch = buildLevelManifestPatch(HOTEL_LEVEL, markers);
		expect(patch.id).toBe('hotel');
		expect(patch.partySpawns[0]).toEqual({ x: 12.3457, z: 18.7654 });
		expect(patch.encounterTrigger.x).toBe(26.5);
		expect(patch.enemies).toHaveLength(HOTEL_LEVEL.encounter.enemies.length);
	});
});
