import type { LevelManifest } from '../types';

export const HOTEL_LEVEL: LevelManifest = {
	id: 'hotel',
	name: '黄昏旅邸',
	runtimeUrl: 'maps/hotel/scene-runtime.json',
	partySpawns: [
		{ x: 21.1667, z: 23.1673 },
		{ x: 19.1667, z: 23.8346 },
		{ x: 23.1667, z: 23.1673 },
	],
	encounter: {
		id: 'courtyard_ambush',
		name: '庭院遭遇战',
		trigger: { x: 25.7, z: 16.5, width: 2.5, depth: 4 },
		enemies: [
			{
				id: 'enemy-melee-1',
				operatorId: 'enemy_melee_shield',
				position: { x: 26.1667, z: 16.8333 },
				patrol: {
					waypoints: [
						{ x: 26.1667, z: 16.8333 },
						{ x: 25.2, z: 16.8333 },
					],
					facing: { x: -1, z: 0 },
					pauseSeconds: 2.2,
					patrolSpeed: 1.5,
					visionRange: 6.2,
					visionAngleDeg: 95,
					hearingRange: 2.6,
				},
			},
			{
				id: 'enemy-melee-2',
				operatorId: 'enemy_melee_scout',
				position: { x: 29.1667, z: 15.5 },
				patrol: {
					waypoints: [
						{ x: 29.1667, z: 15.5 },
						{ x: 32.5, z: 15.5 },
						{ x: 32.5, z: 18.5 },
						{ x: 29.1667, z: 18.5 },
					],
					facing: { x: 0, z: 1 },
					pauseSeconds: 1.4,
					patrolSpeed: 2.1,
					visionRange: 6.8,
					visionAngleDeg: 90,
					hearingRange: 2.8,
				},
			},
			{
				id: 'enemy-ranged-1',
				operatorId: 'enemy_ranged_crossbow',
				position: { x: 29.1667, z: 11.1667 },
				patrol: {
					waypoints: [
						{ x: 29.1667, z: 11.1667 },
						{ x: 32.0, z: 12.0 },
					],
					facing: { x: -0.7, z: 0.7 },
					pauseSeconds: 2.6,
					patrolSpeed: 1.6,
					visionRange: 8.0,
					visionAngleDeg: 80,
					hearingRange: 2.5,
				},
			},
			{
				id: 'enemy-ranged-2',
				operatorId: 'enemy_ranged_caster',
				position: { x: 30.5, z: 10.5 },
				patrol: {
					waypoints: [
						{ x: 30.5, z: 10.5 },
						{ x: 32.5, z: 10.5 },
					],
					facing: { x: 0, z: 1 },
					pauseSeconds: 2.8,
					patrolSpeed: 1.4,
					visionRange: 7.5,
					visionAngleDeg: 85,
					hearingRange: 2.5,
				},
			},
		],
	},
	difficultTerrain: [{ x: 8.8, z: 20, width: 1.2, depth: 5 }],
	continueFallbackBase: { x: 21.1667, z: 23.1673 },
	cameraBounds: {
		minX: -12,
		maxX: 77,
		minZ: -15,
		maxZ: 62,
		minY: -2,
		maxY: 15,
		minRadius: 6,
		maxRadius: 105,
	},
	initialCamera: {
		alpha: -Math.PI / 2 + 0.35,
		beta: 0.85,
		radius: 42,
		target: { x: 22, y: 0, z: 15 },
	},
	minimapBounds: { minX: -8, maxX: 56, minZ: -12, maxZ: 52 },
};
