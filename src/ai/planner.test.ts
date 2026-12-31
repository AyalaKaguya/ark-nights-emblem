import { describe, expect, it } from 'vitest';
import type { CircleBlocker, Navigation, Point } from '../shared';
import { createBattle, createBattleRules, type BattleState, type Unit } from '../rules';
import { SquadBlackboard } from './blackboard';
import { planUnitTurn } from './planner';

class MockNavigation implements Navigation {
	doorOpen = true;
	blocked = false;
	losFn: (from: Point, to: Point) => boolean = () => true;
	walkableFn: (point: Point) => boolean = p => Math.abs(p.x) <= 40 && Math.abs(p.z) <= 40;

	findPath(from: Point, to: Point, _blockers?: CircleBlocker[]): Point[] | null {
		if (this.blocked) return null;
		return [{ ...from }, { ...to }];
	}
	pathCost(path: Point[]): number {
		return path.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - path[i].x, p.z - path[i].z), 0);
	}
	lineOfSight(from: Point, to: Point): boolean {
		return this.doorOpen && this.losFn(from, to);
	}
	isWalkable(point: Point): boolean {
		return !this.blocked && this.walkableFn(point);
	}
	setDoorOpen(open: boolean): void {
		this.doorOpen = open;
	}
}

const get = (state: BattleState, id: string): Unit => state.units.find(u => u.id === id)!;
const active = (state: BattleState, id: string): void => {
	state.turnIndex = state.order.indexOf(id);
};

function makeEmptyBattle(): { state: BattleState; nav: MockNavigation; rules: ReturnType<typeof createBattleRules> } {
	const state = createBattle([
		{ x: 0, z: 0 },
		{ x: -20, z: 0 },
		{ x: 20, z: 0 },
	]);
	get(state, 'enemy-melee-1').position = { x: 0, z: -20 };
	get(state, 'enemy-melee-2').position = { x: 6, z: -20 };
	get(state, 'enemy-ranged-1').position = { x: -6, z: -20 };
	get(state, 'enemy-ranged-2').position = { x: 12, z: -20 };
	const nav = new MockNavigation();
	return { state, nav, rules: createBattleRules(nav) };
}

describe('BG3 tactical combat AI planner', () => {
	it('prioritizes confirming a kill on a low-HP target over a closer full-HP target', () => {
		const { state, rules } = makeEmptyBattle();
		get(state, 'hoshiguma').position = { x: 0, z: 0 };
		get(state, 'hoshiguma').hp = 90;
		get(state, 'amiya').position = { x: 4, z: 0 };
		get(state, 'amiya').hp = 6; // killable in one shot
		get(state, 'ansel').position = { x: 30, z: 30 };
		get(state, 'enemy-ranged-1').position = { x: 2, z: -6 };
		active(state, 'enemy-ranged-1');

		const result = planUnitTurn(state, rules)!;
		expect(result.command.type).toBe('attack');
		if (result.command.type === 'attack') {
			expect(result.command.targetId).toBe('amiya');
		}
		expect(result.trace.breakdown.killConfirm).toBeGreaterThan(0);
	});

	it('disengages and kites when a ranged unit is threatened in melee', () => {
		const { state, rules } = makeEmptyBattle();
		get(state, 'hoshiguma').position = { x: 0, z: 0 };
		get(state, 'hoshiguma').budget.reaction = 1;
		get(state, 'enemy-ranged-1').position = { x: 0, z: -1.2 };
		get(state, 'amiya').position = { x: 25, z: 25 };
		get(state, 'ansel').position = { x: 28, z: 25 };
		active(state, 'enemy-ranged-1');

		const result = planUnitTurn(state, rules)!;
		expect(result.command.type).toBe('disengage');
		expect(result.trace.plannedSequence.some(c => c.type === 'move')).toBe(true);
	});

	it('chooses multi-target AoE spell when two targets cluster inside radius', () => {
		const { state, rules } = makeEmptyBattle();
		get(state, 'amiya').position = { x: 0, z: 0 };
		get(state, 'ansel').position = { x: 3, z: 0 };
		get(state, 'hoshiguma').position = { x: 25, z: 25 };
		get(state, 'enemy-ranged-2').position = { x: 1.5, z: -7 };
		get(state, 'enemy-ranged-2').sp = 6;
		active(state, 'enemy-ranged-2');

		const result = planUnitTurn(state, rules)!;
		expect(result.command.type).toBe('skill');
		if (result.command.type === 'skill') {
			expect(result.command.skillId).toBe('enemy_originium_bolt');
		}
		expect(result.trace.breakdown.aoeMultiHit).toBeGreaterThan(0);
	});

	it('uses dash to close long distance when out of normal move+attack reach', () => {
		const { state, rules } = makeEmptyBattle();
		get(state, 'amiya').position = { x: 0, z: 0 };
		get(state, 'hoshiguma').position = { x: 28, z: 28 };
		get(state, 'ansel').position = { x: 30, z: 28 };
		get(state, 'enemy-melee-1').position = { x: 0, z: -14 };
		active(state, 'enemy-melee-1');

		const result = planUnitTurn(state, rules)!;
		expect(result.command.type).toBe('dash');
		expect(result.trace.plannedSequence[1]?.type).toBe('move');
	});

	it('uses self-guard skill when melee tank is injured and has SP', () => {
		const { state, rules } = makeEmptyBattle();
		get(state, 'hoshiguma').position = { x: 0, z: 0 };
		get(state, 'hoshiguma').hp = 90;
		get(state, 'amiya').position = { x: 2, z: 1.5 };
		get(state, 'ansel').position = { x: 30, z: 30 };
		get(state, 'enemy-melee-1').position = { x: 0, z: -1.3 };
		get(state, 'enemy-melee-1').hp = 14; // below 65%
		get(state, 'enemy-melee-1').sp = 6;
		get(state, 'enemy-melee-1').rallyUsed = true;
		active(state, 'enemy-melee-1');

		const result = planUnitTurn(state, rules)!;
		expect(result.trace.plannedSequence.some(c => c.type === 'skill' && c.skillId === 'enemy_shield_guard')).toBe(true);
		expect(result.trace.breakdown.oaPenalty).toBe(0);
	});

	it('uses rally bonus action when injured and able to attack afterward', () => {
		const { state, rules } = makeEmptyBattle();
		get(state, 'hoshiguma').position = { x: 0, z: 0 };
		get(state, 'amiya').position = { x: 28, z: 28 };
		get(state, 'ansel').position = { x: 30, z: 28 };
		get(state, 'enemy-melee-1').position = { x: 0, z: -1.3 };
		get(state, 'enemy-melee-1').hp = 18;
		get(state, 'enemy-melee-1').sp = 0;
		active(state, 'enemy-melee-1');

		const result = planUnitTurn(state, rules)!;
		expect(result.command.type).toBe('rally');
		expect(result.trace.plannedSequence.some(c => c.type === 'attack')).toBe(true);
	});

	it('repositions sniper to LoS cover after spending main action', () => {
		const { state, nav, rules } = makeEmptyBattle();
		// Wall sits at x <= -3: positions with x <= -3 block LoS from amiya at (0, 0).
		nav.losFn = (a, b) => !((a.x <= -3 && b.x >= -1) || (b.x <= -3 && a.x >= -1));
		get(state, 'amiya').position = { x: 0, z: 0 };
		get(state, 'hoshiguma').position = { x: 28, z: 28 };
		get(state, 'ansel').position = { x: 30, z: 28 };
		const sniper = get(state, 'enemy-ranged-1');
		sniper.position = { x: -1, z: -6 };
		sniper.budget.action = 0;
		sniper.budget.movement = 6;
		active(state, 'enemy-ranged-1');

		const result = planUnitTurn(state, rules)!;
		expect(result.command.type).toBe('move');
		if (result.command.type === 'move') {
			expect(result.command.to.x).toBeLessThanOrEqual(-3);
		}
		expect(result.trace.breakdown.coverSafety).toBeGreaterThan(0);
	});

	it('avoids unnecessary OA when flanking a melee blocker', () => {
		const { state, rules } = makeEmptyBattle();
		// Tank stands at (0, -1.6) directly blocking a straight rush to Amiya at (0, 1).
		get(state, 'hoshiguma').position = { x: 0, z: -1.6 };
		get(state, 'hoshiguma').budget.reaction = 1;
		get(state, 'amiya').position = { x: 0, z: 1.5 };
		get(state, 'amiya').hp = 10;
		get(state, 'ansel').position = { x: 25, z: 25 };
		get(state, 'enemy-melee-2').position = { x: 0, z: -4.2 };
		active(state, 'enemy-melee-2');

		const result = planUnitTurn(state, rules)!;
		expect(result.command.type).toBe('move');
		// Should avoid taking OA damage on the chosen move path
		expect(result.trace.breakdown.oaPenalty).toBe(0);
	});

	it('produces deterministic decisions and records structured traces on SquadBlackboard', () => {
		const { state, rules } = makeEmptyBattle();
		get(state, 'amiya').position = { x: 0, z: 0 };
		get(state, 'enemy-ranged-1').position = { x: 0, z: -7 };
		active(state, 'enemy-ranged-1');

		const bb = new SquadBlackboard();
		const a = planUnitTurn(state, rules, bb)!;
		const b = planUnitTurn(state, rules, bb)!;
		expect(a.command).toEqual(b.command);
		expect(a.trace.totalScore).toBe(b.trace.totalScore);
		expect(a.trace.archetype).toBe('ranged_sniper');
		expect(a.trace.focusTargetId).toBeTruthy();
		expect(a.trace.evaluatedPlans).toBeGreaterThan(0);
		expect(a.trace.elapsedMs).toBeGreaterThanOrEqual(0);
		expect(bb.getTraces()).toHaveLength(2);
	});
});
