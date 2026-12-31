import { getEquipmentDef, getStatusDef } from '../data/catalog';
import type { ActiveStatus, EquipmentDef, EquipmentSlot } from '../data/types';

export interface StatBearingUnit {
	id: string;
	name: string;
	hp: number;
	maxHp: number;
	attack: number;
	defense: number;
	resistance: number;
	speed: number;
	sp: number;
	maxSp: number;
	guarding: boolean;
	statuses: ActiveStatus[];
	equipmentIds: string[];
}

export interface StatusEvent {
	type: 'dot' | 'hot' | 'statusExpire' | 'death';
	unitId: string;
	targetId?: string;
	statusId?: string;
	amount?: number;
	damageType?: 'arts';
	text?: string;
}

export function equipmentBonuses(equipmentIds: string[]): {
	hp: number; atk: number; def: number; res: number; speed: number; sp: number;
} {
	const totals = { hp: 0, atk: 0, def: 0, res: 0, speed: 0, sp: 0 };
	for (const id of equipmentIds) {
		const eq = getEquipmentDef(id);
		if (!eq) continue;
		totals.hp += eq.hpBonus;
		totals.atk += eq.atkBonus;
		totals.def += eq.defBonus;
		totals.res += eq.resBonus;
		totals.speed += eq.speedBonus;
		totals.sp += eq.spBonus;
	}
	return totals;
}

export function equipInSlot(equipmentIds: string[], eq: EquipmentDef): string[] {
	const filtered = equipmentIds.filter(id => {
		const existing = getEquipmentDef(id);
		return existing ? existing.slot !== eq.slot : false;
	});
	return [...filtered, eq.id];
}

export function unequipSlot(equipmentIds: string[], slot: EquipmentSlot): string[] {
	return equipmentIds.filter(id => {
		const existing = getEquipmentDef(id);
		return existing ? existing.slot !== slot : false;
	});
}

export function effectiveMaxHp(unit: Pick<StatBearingUnit, 'maxHp' | 'equipmentIds'>): number {
	return Math.max(1, unit.maxHp + equipmentBonuses(unit.equipmentIds).hp);
}

export function effectiveMaxSp(unit: Pick<StatBearingUnit, 'maxSp' | 'equipmentIds'>): number {
	return Math.max(0, unit.maxSp + equipmentBonuses(unit.equipmentIds).sp);
}

export function effectiveAttack(unit: Pick<StatBearingUnit, 'attack' | 'statuses' | 'equipmentIds'>): number {
	const bonus = equipmentBonuses(unit.equipmentIds).atk;
	let mult = 0;
	for (const status of unit.statuses) {
		const def = getStatusDef(status.id);
		if (def?.atkMult) mult += def.atkMult;
	}
	return Math.max(0, Math.round((unit.attack + bonus) * (1 + mult)));
}

export function effectiveDefense(unit: Pick<StatBearingUnit, 'defense' | 'statuses' | 'equipmentIds'>): number {
	let value = unit.defense + equipmentBonuses(unit.equipmentIds).def;
	for (const status of unit.statuses) {
		const def = getStatusDef(status.id);
		if (def?.defBonus) value += def.defBonus;
	}
	return Math.max(0, value);
}

export function effectiveResistance(unit: Pick<StatBearingUnit, 'resistance' | 'statuses' | 'equipmentIds'>): number {
	let value = unit.resistance + equipmentBonuses(unit.equipmentIds).res;
	for (const status of unit.statuses) {
		const def = getStatusDef(status.id);
		if (def?.resBonus) value += def.resBonus;
	}
	return Math.min(100, Math.max(0, value));
}

export function effectiveSpeed(unit: Pick<StatBearingUnit, 'speed' | 'equipmentIds'>): number {
	return unit.speed + equipmentBonuses(unit.equipmentIds).speed;
}

export function isUnitGuarding(unit: Pick<StatBearingUnit, 'guarding' | 'statuses'>): boolean {
	if (unit.guarding) return true;
	return unit.statuses.some(s => getStatusDef(s.id)?.damageReductionHalf);
}

export function applyStatus(unit: StatBearingUnit, statusId: string, duration?: number): void {
	const def = getStatusDef(statusId);
	if (!def) return;
	const remaining = Math.max(1, duration ?? def.defaultDuration);
	const existing = unit.statuses.find(s => s.id === statusId);
	if (existing) {
		existing.remaining = Math.max(existing.remaining, remaining);
	} else {
		unit.statuses.push({ id: statusId, remaining });
	}
	if (def.damageReductionHalf) unit.guarding = true;
}

export function cleanseDebuffs(unit: StatBearingUnit): number {
	const before = unit.statuses.length;
	unit.statuses = unit.statuses.filter(s => !getStatusDef(s.id)?.isDebuff);
	return before - unit.statuses.length;
}

export function tickTurnStartStatuses(unit: StatBearingUnit): StatusEvent[] {
	const events: StatusEvent[] = [];
	const maxHp = effectiveMaxHp(unit);
	const nextStatuses: ActiveStatus[] = [];
	for (const active of unit.statuses) {
		const def = getStatusDef(active.id);
		if (!def) continue;
		if (def.dotPerTurn && def.dotPerTurn > 0 && unit.hp > 0) {
			const res = effectiveResistance(unit);
			const dmg = Math.min(unit.hp, Math.max(1, Math.round(def.dotPerTurn * (1 - res / 100))));
			unit.hp = Math.max(0, unit.hp - dmg);
			events.push({
				type: 'dot',
				unitId: unit.id,
				targetId: unit.id,
				statusId: def.id,
				amount: dmg,
				damageType: 'arts',
				text: `${unit.name} 受到 ${def.name} ${dmg} 点伤害`,
			});
			if (unit.hp <= 0) {
				events.push({ type: 'death', unitId: unit.id, text: `${unit.name} 倒下` });
			}
		}
		if (def.hotPerTurn && def.hotPerTurn > 0 && unit.hp > 0 && unit.hp < maxHp) {
			const heal = Math.min(def.hotPerTurn, maxHp - unit.hp);
			unit.hp += heal;
			events.push({
				type: 'hot',
				unitId: unit.id,
				targetId: unit.id,
				statusId: def.id,
				amount: heal,
				text: `${unit.name} 因 ${def.name} 恢复 ${heal} 点生命`,
			});
		}
		const remaining = active.remaining - 1;
		if (remaining > 0) {
			nextStatuses.push({ id: active.id, remaining });
		} else {
			events.push({ type: 'statusExpire', unitId: unit.id, statusId: def.id, text: `${unit.name} 的${def.name}结束` });
		}
	}
	unit.statuses = nextStatuses;
	unit.guarding = unit.statuses.some(s => getStatusDef(s.id)?.damageReductionHalf);
	return events;
}
