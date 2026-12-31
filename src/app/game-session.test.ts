import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Point, Navigation } from '../shared';
import { createBattle, createBattleRules, type BattleState, type Command } from '../rules';
import { GameSession } from './game-session';

class OpenNav implements Navigation {
	doorOpen = true;
	findPath(from: Point, to: Point): Point[] { return [from, to]; }
	pathCost(): number { return 0; }
	lineOfSight(): boolean { return true; }
	isWalkable(): boolean { return true; }
	setDoorOpen(open: boolean): void { this.doorOpen = open; }
}

function setup() {
	vi.stubGlobal('window', { addEventListener: vi.fn() });
	vi.stubGlobal('HTMLInputElement', class {});
	vi.stubGlobal('HTMLTextAreaElement', class {});
	const session = new GameSession({ addEventListener: vi.fn() } as unknown as HTMLCanvasElement);
	const internals = session as unknown as {
		battle: BattleState;
		mode: () => string;
		isBattle: () => boolean;
		intent: string;
		selectedItemId: string | null;
		battleCtrl: { execute: (command: Command) => Promise<boolean> };
		pointerCommand: (point: Point, targetId?: string) => Command | null;
		handleKeyDown: (event: KeyboardEvent) => void;
	};
	internals.battle = createBattle([{ x: 0, z: 0 }, { x: 2, z: 0 }, { x: 3, z: 0 }]);
	internals.battle.turnIndex = internals.battle.order.indexOf('amiya');
	internals.mode = () => 'battle';
	internals.isBattle = () => true;
	session.renderUI = vi.fn();
	const rules = createBattleRules(new OpenNav());
	const execute = vi.fn(async (command: Command) => {
		const result = rules.applyCommand(internals.battle, command);
		if (result.ok) internals.battle = result.state;
		return result.ok;
	});
	internals.battleCtrl = { execute };
	return { session, internals, execute };
}

afterEach(() => vi.unstubAllGlobals());

describe('battle item targeting', () => {
	it('waits for an ally selection and heals that ally rather than the full-health actor', () => {
		const { session, internals, execute } = setup();
		const ally = internals.battle.units.find(unit => unit.id === 'hoshiguma')!;
		ally.hp -= 30;
		const oldHp = ally.hp;
		session.action('item:item_medkit');
		expect(execute).not.toHaveBeenCalled();
		expect(internals.intent).toBe('item');
		expect(internals.pointerCommand({ x: 0, z: 0 })).toBeNull();
		expect(internals.pointerCommand(ally.position, ally.id)).toEqual({
			type: 'item', unitId: 'amiya', itemId: 'item_medkit', targetId: ally.id,
		});
		session.selectUnit(ally.id);
		expect(execute).toHaveBeenCalledWith({ type: 'item', unitId: 'amiya', itemId: 'item_medkit', targetId: ally.id });
		expect(internals.battle.units.find(unit => unit.id === ally.id)!.hp).toBe(oldHp + 18);
		expect(internals.battle.units.find(unit => unit.id === 'amiya')!.inventory.item_medkit).toBeUndefined();
	});

	it('keeps targeting after invalid enemy or distant ally selections and allows self-targeting', () => {
		const { session, internals, execute } = setup();
		const actor = internals.battle.units.find(unit => unit.id === 'amiya')!;
		const ally = internals.battle.units.find(unit => unit.id === 'hoshiguma')!;
		actor.hp -= 20;
		ally.hp -= 20;
		ally.position = { x: 10, z: 0 };
		session.action('item:item_medkit');
		session.selectUnit('enemy-melee-1');
		session.selectUnit(ally.id);
		expect(internals.battle.units.find(unit => unit.id === actor.id)!.inventory.item_medkit).toBe(1);
		expect(internals.intent).toBe('item');
		session.selectUnit(actor.id);
		expect(execute).toHaveBeenLastCalledWith({ type: 'item', unitId: actor.id, itemId: 'item_medkit', targetId: actor.id });
		expect(internals.battle.units.find(unit => unit.id === actor.id)!.hp).toBe(actor.hp + 18);
	});

	it('uses self items immediately and cancels ally targeting when changing actions or pressing Escape', () => {
		const { session, internals, execute } = setup();
		session.action('item:item_medkit');
		session.action('item:item_arts_tonic');
		expect(execute).toHaveBeenCalledWith({ type: 'item', unitId: 'amiya', itemId: 'item_arts_tonic', targetId: 'amiya' });
		expect(internals.battle.units.find(unit => unit.id === 'amiya')!.sp).toBe(6);
		expect(internals.intent).toBe('move');
		session.action('item:item_medkit');
		session.action('attack');
		expect(internals.intent).toBe('attack');
		expect(internals.selectedItemId).toBeNull();
		session.action('item:item_medkit');
		internals.handleKeyDown({ key: 'Escape', target: null } as unknown as KeyboardEvent);
		expect(internals.intent).toBe('move');
		expect(internals.selectedItemId).toBeNull();
	});
});
