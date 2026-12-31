import { describe, expect, it } from 'vitest';
import type { EncounterUnitEntry, Navigation, Point } from '../data/types';
import { computeFormationTargets, WorldEnemyAI } from './exploration-ai';

class TestNav implements Navigation {
	doorOpen = true;
	visible = true;
	findPath(from: Point, to: Point): Point[] | null {
		return [{ ...from }, { ...to }];
	}
	pathCost(path: Point[]): number {
		return path.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - path[i].x, p.z - path[i].z), 0);
	}
	lineOfSight(): boolean {
		return this.visible;
	}
	isWalkable(): boolean {
		return true;
	}
	setDoorOpen(open: boolean): void {
		this.doorOpen = open;
	}
}

const makeEntry = (overrides?: Partial<EncounterUnitEntry>): EncounterUnitEntry => ({
	id: 'guard-1',
	operatorId: 'enemy_melee_shield',
	position: { x: 10, z: 10 },
	patrol: {
		waypoints: [
			{ x: 10, z: 10 },
			{ x: 14, z: 10 },
		],
		facing: { x: 1, z: 0 },
		pauseSeconds: 1.0,
		patrolSpeed: 2.0,
		visionRange: 6,
		visionAngleDeg: 90,
		hearingRange: 2.2,
	},
	...overrides,
});

describe('BG3 exploration AI: patrol, vision cone, hearing and party formation', () => {
	it('advances patrol enemy along waypoints and pauses at endpoint', () => {
		const nav = new TestNav();
		const ai = new WorldEnemyAI([makeEntry()]);
		// First tick reaches waypoint 0 (already at 10,10) -> pauses
		let tick = ai.update(0.1, [{ id: 'amiya', position: { x: 0, z: 0 } }], nav);
		expect(tick.enemies[0].state).toBe('pause');
		// Exhaust pause -> resumes patrol toward (14, 10)
		tick = ai.update(1.1, [{ id: 'amiya', position: { x: 0, z: 0 } }], nav);
		expect(tick.enemies[0].state).toBe('patrol');
		// Advance 1s at speed 2 -> moves east by 2m
		tick = ai.update(1.0, [{ id: 'amiya', position: { x: 0, z: 0 } }], nav);
		expect(tick.enemies[0].position.x).toBeGreaterThan(11.5);
		expect(tick.triggeredEncounter).toBe(false);
	});

	it('respects vision cone angle and line of sight occlusion', () => {
		const nav = new TestNav();
		const ai = new WorldEnemyAI([makeEntry()]);
		// Behind the guard (outside cone, beyond hearing)
		let tick = ai.update(1.0, [{ id: 'amiya', position: { x: 6, z: 10 } }], nav);
		expect(tick.enemies[0].awareness).toBe(0);
		expect(tick.triggeredEncounter).toBe(false);

		// Directly in front inside cone, but blocked by wall (LoS = false)
		nav.visible = false;
		tick = ai.update(1.0, [{ id: 'amiya', position: { x: 14, z: 10 } }], nav);
		expect(tick.enemies[0].awareness).toBe(0);
		expect(tick.triggeredEncounter).toBe(false);

		// Remove wall: awareness rises progressively and then triggers encounter
		nav.visible = true;
		tick = ai.update(0.5, [{ id: 'amiya', position: { x: 14, z: 10 } }], nav);
		expect(tick.enemies[0].awareness).toBeCloseTo(0.75, 2);
		expect(tick.triggeredEncounter).toBe(false);
		tick = ai.update(0.5, [{ id: 'amiya', position: { x: 14, z: 10 } }], nav);
		expect(tick.enemies[0].awareness).toBe(1);
		expect(tick.triggeredEncounter).toBe(true);
		expect(tick.spottedById).toBe('guard-1');
	});

	it('triggers immediately when party steps inside hearing radius with LoS', () => {
		const nav = new TestNav();
		const ai = new WorldEnemyAI([makeEntry()]);
		// Directly behind guard, but within hearingRange 2.2m
		const tick = ai.update(0.05, [{ id: 'amiya', position: { x: 8.5, z: 10 } }], nav);
		expect(tick.triggeredEncounter).toBe(true);
		expect(tick.enemies[0].awareness).toBe(1);
	});

	it('computes left/right flank formation slots when chained and empty when unchained', () => {
		const nav = new TestNav();
		const positions = {
			amiya: { x: 10, z: 10 },
			hoshiguma: { x: 4, z: 4 },
			ansel: { x: 5, z: 4 },
		};
		const chainedRoutes = computeFormationTargets(
			positions.amiya,
			{ x: 0, z: 1 }, // facing +Z
			['hoshiguma', 'ansel'],
			true,
			nav,
			positions,
		);
		expect(chainedRoutes.hoshiguma).toBeDefined();
		expect(chainedRoutes.ansel).toBeDefined();
		const hGoal = chainedRoutes.hoshiguma[chainedRoutes.hoshiguma.length - 1];
		const aGoal = chainedRoutes.ansel[chainedRoutes.ansel.length - 1];
		expect(hGoal.z).toBeCloseTo(8.3, 1);
		expect(aGoal.z).toBeCloseTo(8.3, 1);
		expect(Math.abs(hGoal.x - aGoal.x)).toBeGreaterThan(1.5);

		const unchainedRoutes = computeFormationTargets(
			positions.amiya,
			{ x: 0, z: 1 },
			['hoshiguma', 'ansel'],
			false,
			nav,
			positions,
		);
		expect(Object.keys(unchainedRoutes)).toHaveLength(0);
	});
});
