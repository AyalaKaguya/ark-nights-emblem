import { describe, expect, it } from 'vitest';
import { getEquipmentDef } from '../data/catalog';
import type { Navigation, Point } from '../shared';
import { createBattle, createBattleRules, currentUnit, damageAmount } from './index';
import type { BattleState, Unit } from './index';
import { effectiveAttack, effectiveDefense, effectiveMaxHp, effectiveMaxSp, equipInSlot } from './effects';

class OpenNav implements Navigation {
	doorOpen = true;
	findPath(from: Point, to: Point): Point[] { return [{ ...from }, { ...to }]; }
	pathCost(path: Point[]): number {
		return path.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - path[i].x, p.z - path[i].z), 0);
	}
	lineOfSight(): boolean { return true; }
	isWalkable(): boolean { return true; }
	setDoorOpen(open: boolean): void { this.doorOpen = open; }
}

const get = (state: BattleState, id: string): Unit => state.units.find(u => u.id === id)!;

describe('RPG extensions: multi-skill SP, cooldowns, statuses, equipment and items', () => {
	it('regenerates SP each turn, enforces SP/CD for secondary skills and applies burn DoT', () => {
		const rules = createBattleRules(new OpenNav());
		let state = createBattle([{ x: 0, z: 0 }, { x: -2, z: 0 }, { x: 2, z: 0 }]);
		get(state, 'enemy-melee-1').position = { x: 0, z: -5 };
		get(state, 'enemy-melee-2').position = { x: 4, z: -5 };

		// Round 1: Amiya has 0 SP so secondary skill amiya_overload is rejected.
		expect(rules.previewCommand(state, { type: 'skill', unitId: 'amiya', skillId: 'amiya_overload', targetId: 'enemy-melee-1' }).ok).toBe(false);

		// Drink Arts tonic (bonus action) to gain +6 SP, then cast amiya_overload.
		const drink = rules.applyCommand(state, { type: 'item', unitId: 'amiya', itemId: 'item_arts_tonic' });
		expect(drink.ok).toBe(true);
		expect(get(drink.state, 'amiya').sp).toBe(6);
		expect(get(drink.state, 'amiya').inventory.item_arts_tonic).toBeUndefined();

		const cast = rules.applyCommand(drink.state, { type: 'skill', unitId: 'amiya', skillId: 'amiya_overload', targetId: 'enemy-melee-1' });
		expect(cast.ok).toBe(true);
		expect(get(cast.state, 'amiya').sp).toBe(0);
		expect(get(cast.state, 'amiya').cooldowns.amiya_overload).toBe(2);
		expect(get(cast.state, 'enemy-melee-1').hp).toBe(6); // 36 - 30 arts (0 res)
		expect(get(cast.state, 'enemy-melee-1').statuses.some(s => s.id === 'arts_burn')).toBe(true);

		// Advance through round to enemy-melee-1: DoT fires (4 damage).
		state = cast.state;
		for (let i = 0; i < 6 && currentUnit(state)?.id !== 'enemy-melee-1'; i++) {
			state = rules.applyCommand(state, { type: 'endTurn', unitId: currentUnit(state)!.id }).state;
		}
		expect(currentUnit(state)?.id).toBe('enemy-melee-1');
		expect(get(state, 'enemy-melee-1').hp).toBe(2);
	});

	it('handles fatal DoT at turn start cleanly and advances to next living unit', () => {
		const rules = createBattleRules(new OpenNav());
		const state = createBattle([{ x: 0, z: 0 }, { x: -2, z: 0 }, { x: 2, z: 0 }]);
		get(state, 'enemy-melee-1').hp = 2;
		get(state, 'enemy-melee-1').statuses = [{ id: 'arts_burn', remaining: 1 }];
		state.turnIndex = state.order.indexOf('hoshiguma');
		const next = rules.applyCommand(state, { type: 'endTurn', unitId: 'hoshiguma' });
		expect(next.events.some(e => e.type === 'dot')).toBe(true);
		expect(next.events.some(e => e.type === 'death' && e.unitId === 'enemy-melee-1')).toBe(true);
		expect(currentUnit(next.state)?.id).toBe('enemy-melee-2');
	});

	it('cleanses debuffs with Ansel secondary skill and buffs attack with Hoshiguma thorns', () => {
		const rules = createBattleRules(new OpenNav());
		const state = createBattle([{ x: 0, z: 0 }, { x: -2, z: 0 }, { x: 2, z: 0 }]);
		get(state, 'amiya').hp = 30;
		get(state, 'amiya').statuses = [{ id: 'arts_burn', remaining: 2 }];
		get(state, 'ansel').sp = 6;
		state.turnIndex = state.order.indexOf('ansel');
		const cleanse = rules.applyCommand(state, { type: 'skill', unitId: 'ansel', skillId: 'ansel_cleanse', targetId: 'amiya' });
		expect(cleanse.ok).toBe(true);
		expect(get(cleanse.state, 'amiya').hp).toBe(42);
		expect(get(cleanse.state, 'amiya').statuses).toHaveLength(0);

		const hoshiState = cleanse.state;
		get(hoshiState, 'hoshiguma').sp = 6;
		get(hoshiState, 'enemy-melee-1').position = { x: -1, z: 0 };
		hoshiState.turnIndex = hoshiState.order.indexOf('hoshiguma');
		const thorns = rules.applyCommand(hoshiState, { type: 'skill', unitId: 'hoshiguma', skillId: 'hoshiguma_thorns' });
		expect(thorns.ok).toBe(true);
		expect(get(thorns.state, 'enemy-melee-1').hp).toBe(23); // 36 - (16-3)
		expect(effectiveAttack(get(thorns.state, 'hoshiguma'))).toBe(22); // round(18 * 1.2)
	});

	it('aggregates equipment stat bonuses cleanly without mutating base stats', () => {
		const staff = getEquipmentDef('eq_staff_arts')!;
		const shield = getEquipmentDef('eq_shield_hannya')!;
		const equipped = equipInSlot(equipInSlot([], staff), shield);
		const battle = createBattle([{ x: 0, z: 0 }], { partyOverrides: { hoshiguma: { equipmentIds: equipped } } });
		const hoshi = get(battle, 'hoshiguma');
		expect(effectiveMaxHp(hoshi)).toBe(108); // 90 + 4 + 14
		expect(effectiveDefense(hoshi)).toBe(10); // 7 + 3
		expect(effectiveMaxSp(hoshi)).toBe(12);
		expect(damageAmount(20, 'physical', hoshi)).toBe(10);
	});
});
