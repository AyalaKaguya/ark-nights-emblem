import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBattle } from '../rules';
import { HOTEL_LEVEL } from '../data/levels/hotel';
import { GameSession } from './game-session';

function createSession(): GameSession {
	vi.stubGlobal('window', { addEventListener: vi.fn() });
	const session = new GameSession({ addEventListener: vi.fn() } as unknown as HTMLCanvasElement);
	const positions = Object.fromEntries(session.partyIds.map((id, i) => [id, HOTEL_LEVEL.partySpawns[i]]));
	session['actors'] = {
		getPosition: (id: string) => positions[id],
		setPosition: (id: string, point: { x: number; z: number }) => { positions[id] = point; },
		setHp: vi.fn(), setAnimation: vi.fn(), setStatusTint: vi.fn(), setSelected: vi.fn(),
		add: vi.fn(), remove: vi.fn(),
	} as never;
	session['exploration'] = { activeNavigation: 0, partyChained: true, setChained: vi.fn(), resetTrail: vi.fn() } as never;
	session['world'] = { setDoorOpen: vi.fn(), navigation: { isWalkable: () => true } } as never;
	session['worldEnemies'] = { alertAll: vi.fn(), getPositionsMap: () => ({}) } as never;
	session['visionCones'] = { setVisible: vi.fn(), clear: vi.fn() } as never;
	session['cameraControl'] = { setMode: vi.fn(), focus: vi.fn() } as never;
	session['battleCtrl'] = { resetBlackboard: vi.fn(), syncActors: vi.fn() } as never;
	session['spawnWorldEnemies'] = vi.fn();
	session.updateGraphics = vi.fn();
	session.updateMinimap = vi.fn();
	session['flow'].send({ type: 'READY' });
	session['flow'].send({ type: 'START' });
	return session;
}

afterEach(() => vi.unstubAllGlobals());

describe('party HP and SP persistence', () => {
	it('restores battle saves in exploration, resaves them, and carries them into encounters', async () => {
		const session = createSession();
		session['battle'] = createBattle(HOTEL_LEVEL.partySpawns, {
			partyOverrides: { amiya: { hp: 17, sp: 3 }, hoshiguma: { hp: 0, sp: 0 } },
		});
		const saved = session.exportSaveJson();

		expect(session.importSaveJson(saved)).toBe(true);
		const party = session.store.getState().party;
		expect(party.find(u => u.id === 'amiya')).toMatchObject({ hp: 17, sp: 3 });
		expect(party.find(u => u.id === 'hoshiguma')).toMatchObject({ hp: 0, sp: 0 });
		expect(session['actors'].setHp).toHaveBeenCalledWith('amiya', 17, expect.any(Number));
		expect(JSON.parse(session.exportSaveJson()).partyLoadouts).toEqual(expect.arrayContaining([
			expect.objectContaining({ id: 'amiya', hp: 17, sp: 3 }),
			expect.objectContaining({ id: 'hoshiguma', hp: 0, sp: 0 }),
		]));

		await session['beginEncounter']();
		expect(session['battle']?.units.find(u => u.id === 'amiya')).toMatchObject({ hp: 17, sp: 3 });
		expect(session['battle']?.units.find(u => u.id === 'hoshiguma')).toMatchObject({ hp: 0, sp: 0 });
	});

	it('clears loaded vitals for missing party members and preserves the post-battle rest', () => {
		const session = createSession();
		const save = session.buildCurrentSave();
		save.partyLoadouts[0].hp = 1;
		save.partyLoadouts[0].sp = 2;
		expect(session.importSaveJson(JSON.stringify(save))).toBe(true);
		save.partyLoadouts = save.partyLoadouts.filter(u => u.id !== 'amiya');
		expect(session.importSaveJson(JSON.stringify(save))).toBe(true);
		expect(session.store.getState().party.find(u => u.id === 'amiya')).toMatchObject({
			hp: createBattle(HOTEL_LEVEL.partySpawns).units[0].hp,
			sp: 0,
		});

		save.partyLoadouts.push({ id: 'amiya', hp: 1, sp: 2, equipmentIds: [], inventory: {} });
		expect(session.importSaveJson(JSON.stringify(save))).toBe(true);
		session['battle'] = createBattle(HOTEL_LEVEL.partySpawns, { partyOverrides: { amiya: { hp: 1, sp: 2 } } });
		session['continueExploration']();
		expect(session.store.getState().party.find(u => u.id === 'amiya')).toMatchObject({
			hp: createBattle(HOTEL_LEVEL.partySpawns).units[0].hp,
			sp: 0,
		});
	});

	it('restores a slot and keeps vitals clamped when equipment changes', () => {
		const values = new Map<string, string>();
		vi.stubGlobal('localStorage', {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => values.set(key, value),
		});
		const session = createSession();
		session['battle'] = createBattle(HOTEL_LEVEL.partySpawns, {
			partyOverrides: { amiya: { hp: 64, sp: 14, equipmentIds: ['eq_medkit_field'] } },
		});
		session['partyEquipment'].amiya = ['eq_medkit_field'];
		session.saveToSlot(1);
		session.loadFromSlot(1);
		expect(session.store.getState().party.find(u => u.id === 'amiya')).toMatchObject({ hp: 64, sp: 14 });

		session.unequipItem('amiya', 'accessory');
		session.equipItem('amiya', 'eq_medkit_field');
		expect(session.store.getState().party.find(u => u.id === 'amiya')).toMatchObject({ hp: 54, sp: 12 });
	});
});
