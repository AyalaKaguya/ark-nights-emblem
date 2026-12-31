import { chooseTacticalCommand } from '../ai/planner';
import { getItemDef, getOperatorDef, getSkillDef, getStatusDef, PARTY_OPERATOR_IDS } from '../data/catalog';
import { HOTEL_LEVEL } from '../data/levels/hotel';
import type { ActiveStatus, AIArchetypeId, DamageType, Role, SkillDef, Team } from '../data/types';
import { ENEMY_SPAWNS, PARTY_SPAWNS, distance } from '../shared';
import type { CircleBlocker, Navigation, Point } from '../shared';
import {
	applyStatus,
	cleanseDebuffs,
	effectiveAttack,
	effectiveDefense,
	effectiveMaxHp,
	effectiveMaxSp,
	effectiveResistance,
	effectiveSpeed,
	isUnitGuarding,
	tickTurnStartStatuses,
} from './effects';

export type { Team, Role, DamageType };
export interface Budget { movement: number; action: number; bonus: number; reaction: number }
export interface Unit {
	id: string;
	name: string;
	team: Team;
	role: Role;
	archetype: AIArchetypeId;
	position: Point;
	hp: number;
	maxHp: number;
	attack: number;
	defense: number;
	resistance: number;
	speed: number;
	range: number;
	damageType: DamageType;
	budget: Budget;
	guarding: boolean;
	disengaged: boolean;
	rallyUsed?: boolean;
	sp: number;
	maxSp: number;
	spRegen: number;
	skillIds: string[];
	cooldowns: Record<string, number>;
	statuses: ActiveStatus[];
	equipmentIds: string[];
	inventory: Record<string, number>;
}
export interface BattleState {
	units: Unit[];
	order: string[];
	turnIndex: number;
	round: number;
	outcome: null | 'victory' | 'defeat';
}
export type Command =
	| { type: 'move'; unitId: string; to: Point }
	| { type: 'attack'; unitId: string; targetId: string }
	| { type: 'skill'; unitId: string; skillId?: string; targetId?: string; to?: Point }
	| { type: 'item'; unitId: string; itemId: string; targetId?: string }
	| { type: 'dash' | 'disengage' | 'endTurn' | 'rally'; unitId: string };
export interface Preview {
	ok: boolean;
	reason?: string;
	path?: Point[];
	cost?: number;
	targetIds?: string[];
	amount?: number;
	skillId?: string;
}
export interface BattleEvent {
	type: string;
	unitId?: string;
	targetId?: string;
	path?: Point[];
	amount?: number;
	text?: string;
	skillId?: string;
	itemId?: string;
	statusId?: string;
	damageType?: DamageType;
	point?: Point;
}
export interface Apply { state: BattleState; events: BattleEvent[]; ok: boolean; reason?: string }
export interface BattleRules {
	previewCommand(state: BattleState, command: Command): Preview;
	applyCommand(state: BattleState, command: Command): Apply;
	isWalkable?(point: Point): boolean;
	hasLineOfSight?(from: Point, to: Point): boolean;
}
export interface PartyOverride {
	hp?: number;
	sp?: number;
	equipmentIds?: string[];
	inventory?: Record<string, number>;
}
export interface CreateBattleOptions {
	partyOverrides?: Record<string, PartyOverride>;
	enemyPositions?: Record<string, Point>;
}

export const MOVEMENT_PER_TURN = 9;
export const BODY_RADIUS = 0.45;
export const OPPORTUNITY_RANGE = 1.8;
export const SKILL_INFO = {
	caster: { name: '术式爆发', description: '主要动作：10 米内半径 3 米法术爆发，对敌人造成 24 点基础法术伤害。', range: 10, radius: 3, amount: 24 },
	tank: { name: '护卫姿态', description: '主要动作：进入护卫姿态，所受伤害减半，持续至自己的下个回合。', range: 0, radius: 0, amount: 0 },
	healer: { name: '急救术式', description: '主要动作：治疗 8 米内一个存活友方 22 点生命。', range: 8, radius: 0, amount: 22 },
} as const;

const EPSILON = 0.00001;
const freshBudget = (): Budget => ({ movement: MOVEMENT_PER_TURN, action: 1, bonus: 1, reaction: 1 });
const copyPoint = (point: Point): Point => ({ x: point.x, z: point.z });
const finitePoint = (point: Point | undefined): point is Point => !!point && Number.isFinite(point.x) && Number.isFinite(point.z);
const cloneUnit = (unit: Unit): Unit => ({
	...unit,
	position: copyPoint(unit.position),
	budget: { ...unit.budget },
	skillIds: [...unit.skillIds],
	cooldowns: { ...unit.cooldowns },
	statuses: unit.statuses.map(s => ({ ...s })),
	equipmentIds: [...unit.equipmentIds],
	inventory: { ...unit.inventory },
});
const cloneState = (state: BattleState): BattleState => ({
	...state,
	order: [...state.order],
	units: state.units.map(cloneUnit),
});
const rejected = (reason: string): Preview => ({ ok: false, reason });
const findUnit = (state: BattleState, id: string): Unit | undefined => state.units.find(unit => unit.id === id);

export function currentUnit(state: BattleState): Unit | null {
	if (state.outcome) return null;
	const unit = findUnit(state, state.order[state.turnIndex]);
	return unit && unit.hp > 0 ? unit : null;
}

function makeUnitFromDef(id: string, operatorId: string, position: Point, override?: PartyOverride): Unit {
	const def = getOperatorDef(operatorId);
	if (!def) throw new Error(`Unknown operator definition: ${operatorId}`);
	const equipmentIds = override?.equipmentIds ? [...override.equipmentIds] : [];
	const base: Unit = {
		id,
		name: def.name,
		team: def.team,
		role: def.role,
		archetype: def.archetype,
		position: copyPoint(position),
		hp: def.maxHp,
		maxHp: def.maxHp,
		attack: def.attack,
		defense: def.defense,
		resistance: def.resistance,
		speed: def.speed,
		range: def.range,
		damageType: def.damageType,
		budget: freshBudget(),
		guarding: false,
		disengaged: false,
		rallyUsed: false,
		sp: 0,
		maxSp: def.maxSp,
		spRegen: def.spRegen,
		skillIds: [...def.skillIds],
		cooldowns: {},
		statuses: [],
		equipmentIds,
		inventory: override?.inventory ? { ...override.inventory } : { ...def.defaultInventory },
	};
	const effMaxHp = effectiveMaxHp(base);
	const effMaxSp = effectiveMaxSp(base);
	base.hp = override?.hp !== undefined ? Math.max(0, Math.min(effMaxHp, Math.round(override.hp))) : effMaxHp;
	base.sp = override?.sp !== undefined ? Math.max(0, Math.min(effMaxSp, Math.round(override.sp))) : 0;
	return base;
}

export function createBattle(partyPositions: Point[], options?: CreateBattleOptions): BattleState {
	const partyUnits = PARTY_OPERATOR_IDS.map((id, idx) =>
		makeUnitFromDef(id, id, partyPositions[idx] ?? PARTY_SPAWNS[idx], options?.partyOverrides?.[id]),
	);
	const enemyUnits = HOTEL_LEVEL.encounter.enemies.map((entry, idx) =>
		makeUnitFromDef(entry.id, entry.operatorId, options?.enemyPositions?.[entry.id] ?? ENEMY_SPAWNS[idx] ?? entry.position),
	);
	const units: Unit[] = [...partyUnits, ...enemyUnits];
	const order = [...units]
		.sort((a, b) => effectiveSpeed(b) - effectiveSpeed(a) || a.id.localeCompare(b.id))
		.map(unit => unit.id);
	return { units, order, turnIndex: 0, round: 1, outcome: null };
}

function resolveSkillDef(actor: Unit, skillId?: string): SkillDef | undefined {
	const id = skillId ?? actor.skillIds[0];
	if (!id) return undefined;
	if (!actor.skillIds.includes(id)) return undefined;
	return getSkillDef(id);
}

/** No randomness: given the same state, command and navigation, the result is identical. */
export function createBattleRules(navigation: Navigation): BattleRules {
	function previewCommand(state: BattleState, command: Command): Preview {
		if (state.outcome) return rejected('战斗已经结束');
		const actor = findUnit(state, command.unitId);
		if (!actor || actor.hp <= 0) return rejected('行动单位不存在或已倒下');
		if (currentUnit(state)?.id !== actor.id) return rejected('尚未轮到该单位行动');
		switch (command.type) {
			case 'endTurn': return { ok: true };
			case 'move': return previewMove(state, actor, command.to, navigation);
			case 'attack': {
				if (actor.budget.action < 1) return rejected('主要动作已经用完');
				const target = findUnit(state, command.targetId);
				if (!target || target.hp <= 0 || target.team === actor.team) return rejected('攻击需要存活敌方目标');
				if (distance(actor.position, target.position) > actor.range + EPSILON) return rejected('目标超出攻击距离');
				if (!navigation.lineOfSight(actor.position, target.position)) return rejected('目标被墙体或关闭的门遮挡');
				return { ok: true, targetIds: [target.id], amount: damageAmount(effectiveAttack(actor), actor.damageType, target) };
			}
			case 'skill': return previewSkill(state, actor, command, navigation);
			case 'item': return previewItem(state, actor, command, navigation);
			case 'dash':
				return actor.budget.action >= 1 ? { ok: true, amount: MOVEMENT_PER_TURN } : rejected('疾走需要一个主要动作');
			case 'disengage':
				return actor.budget.action >= 1 ? { ok: true } : rejected('撤离需要一个主要动作');
			case 'rally': {
				const maxHp = effectiveMaxHp(actor);
				if (actor.rallyUsed) return rejected('振作每场战斗只能使用一次');
				if (actor.budget.bonus < 1) return rejected('附赠动作已经用完');
				if (actor.hp >= maxHp) return rejected('生命已满');
				return { ok: true, targetIds: [actor.id], amount: Math.min(6, maxHp - actor.hp) };
			}
			default: return rejected('未知指令');
		}
	}

	function applyCommand(input: BattleState, command: Command): Apply {
		const preview = previewCommand(input, command);
		if (!preview.ok) return { state: cloneState(input), events: [], ok: false, reason: preview.reason };
		const state = cloneState(input);
		const actor = findUnit(state, command.unitId)!;
		const events: BattleEvent[] = [];
		switch (command.type) {
			case 'move': executeMove(state, actor, preview.path!, navigation, events); break;
			case 'attack': {
				actor.budget.action -= 1;
				const target = findUnit(state, command.targetId)!;
				events.push({ type: 'attack', unitId: actor.id, targetId: target.id, text: `${actor.name} 发动普攻` });
				dealDamage(actor, target, effectiveAttack(actor), actor.damageType, events);
				break;
			}
			case 'skill': {
				const skill = resolveSkillDef(actor, command.skillId)!;
				actor.budget.action -= skill.actionCost;
				actor.budget.bonus -= skill.bonusCost;
				actor.sp = Math.max(0, actor.sp - skill.spCost);
				if (skill.cooldown > 0) actor.cooldowns[skill.id] = skill.cooldown;
				const center = command.to ?? findUnit(state, command.targetId ?? '')?.position ?? actor.position;
				events.push({
					type: 'skill',
					unitId: actor.id,
					targetId: command.targetId,
					skillId: skill.id,
					point: copyPoint(center),
					text: `${actor.name} 使用${skill.name}`,
				});
				const targets = (preview.targetIds ?? []).map(id => findUnit(state, id)!);
				for (const effect of skill.effects) {
					if (effect.kind === 'damage') {
						for (const target of targets) {
							if (target.team !== actor.team && target.hp > 0) {
								dealDamage(actor, target, effect.amount, effect.damageType, events);
							}
						}
					} else if (effect.kind === 'heal') {
						for (const target of targets) {
							if (target.hp > 0) heal(actor, target, effect.amount, events);
						}
					} else if (effect.kind === 'cleanse') {
						for (const target of targets) {
							if (target.hp > 0) {
								const removed = cleanseDebuffs(target);
								if (removed > 0) {
									events.push({ type: 'cleanse', unitId: actor.id, targetId: target.id, amount: removed, text: `${target.name} 清除了 ${removed} 个减益` });
								}
							}
						}
					} else if (effect.kind === 'apply_status') {
						const statusTargets = skill.targetMode === 'self_aoe' ? [actor] : targets;
						for (const target of statusTargets) {
							if (target.hp > 0) {
								applyStatus(target, effect.statusId, effect.duration);
								const sDef = getStatusDef(effect.statusId);
								events.push({ type: 'status', unitId: actor.id, targetId: target.id, statusId: effect.statusId, text: `${target.name} 获得${sDef?.name ?? effect.statusId}` });
							}
						}
					}
				}
				break;
			}
			case 'item': {
				const item = getItemDef(command.itemId)!;
				actor.budget.action -= item.actionCost;
				actor.budget.bonus -= item.bonusCost;
				actor.inventory[item.id] = Math.max(0, (actor.inventory[item.id] ?? 0) - 1);
				if (actor.inventory[item.id] <= 0) delete actor.inventory[item.id];
				const target = findUnit(state, preview.targetIds?.[0] ?? actor.id)!;
				events.push({ type: 'item', unitId: actor.id, targetId: target.id, itemId: item.id, text: `${actor.name} 使用${item.name}` });
				for (const effect of item.effects) {
					if (effect.kind === 'heal') heal(actor, target, effect.amount, events);
					else if (effect.kind === 'cleanse') {
						const removed = cleanseDebuffs(target);
						if (removed > 0) events.push({ type: 'cleanse', unitId: actor.id, targetId: target.id, amount: removed, text: `${target.name} 清除了 ${removed} 个减益` });
					} else if (effect.kind === 'restore_sp') {
						const maxSp = effectiveMaxSp(target);
						const restored = Math.min(effect.amount, Math.max(0, maxSp - target.sp));
						target.sp += restored;
						events.push({ type: 'sp', unitId: actor.id, targetId: target.id, amount: restored, text: `${target.name} 恢复 ${restored} 点技力` });
					}
				}
				break;
			}
			case 'dash':
				actor.budget.action -= 1;
				actor.budget.movement += MOVEMENT_PER_TURN;
				events.push({ type: 'dash', unitId: actor.id, amount: MOVEMENT_PER_TURN, text: `${actor.name} 疾走：移动额度 +9 米` });
				break;
			case 'disengage':
				actor.budget.action -= 1;
				actor.disengaged = true;
				events.push({ type: 'disengage', unitId: actor.id, text: `${actor.name} 撤离：本回合移动不触发机会攻击` });
				break;
			case 'rally':
				actor.budget.bonus -= 1;
				actor.rallyUsed = true;
				heal(actor, actor, 6, events);
				break;
			case 'endTurn':
				events.push({ type: 'endTurn', unitId: actor.id, text: `${actor.name} 结束回合` });
				break;
		}
		updateOutcome(state, events);
		if (!state.outcome && (command.type === 'endTurn' || actor.hp <= 0)) advanceTurn(state, events);
		return { state, events, ok: true };
	}
	return {
		previewCommand,
		applyCommand,
		isWalkable: point => navigation.isWalkable(point),
		hasLineOfSight: (from, to) => navigation.lineOfSight(from, to),
	};
}

function previewMove(state: BattleState, actor: Unit, target: Point, navigation: Navigation): Preview {
	if (!finitePoint(target)) return rejected('移动坐标无效');
	if (!navigation.isWalkable(target)) return rejected('目标不可通行');
	if (distance(actor.position, target) <= EPSILON) return rejected('已经在目标位置');
	if (actor.budget.movement <= EPSILON) return rejected('移动额度已经用完');
	const blockers: CircleBlocker[] = state.units.filter(unit => unit.hp > 0 && unit.id !== actor.id)
		.map(unit => ({ ...unit.position, radius: BODY_RADIUS, id: unit.id }));
	if (blockers.some(blocker => distance(target, blocker) < BODY_RADIUS * 2 - EPSILON)) return rejected('目标被其他单位占据');
	const route = navigation.findPath(actor.position, target, blockers);
	if (!route || route.length < 2 || route.some(point => !finitePoint(point))) return rejected('找不到可通行路径');
	if (distance(route[0], actor.position) > 0.05 || distance(route[route.length - 1], target) > 0.05) return rejected('路径无法到达指定位置');
	for (let i = 1; i < route.length; i++) {
		if (blockers.some(blocker => segmentDistance(blocker, route[i - 1], route[i]) < BODY_RADIUS * 2 - EPSILON)) {
			return rejected('路径被其他单位占据');
		}
	}
	const cost = navigation.pathCost(route);
	if (!Number.isFinite(cost) || cost < 0) return rejected('路径费用无效');
	if (cost > actor.budget.movement + EPSILON) return rejected(`移动需要 ${cost.toFixed(1)} 米，剩余 ${actor.budget.movement.toFixed(1)} 米`);
	return { ok: true, path: route.map(copyPoint), cost };
}

function previewItem(state: BattleState, actor: Unit, command: Extract<Command, { type: 'item' }>, navigation: Navigation): Preview {
	const item = getItemDef(command.itemId);
	if (!item) return rejected('未知道具');
	if ((actor.inventory[item.id] ?? 0) <= 0) return rejected('道具数量不足');
	if (actor.budget.action < item.actionCost) return rejected('主要动作已经用完');
	if (actor.budget.bonus < item.bonusCost) return rejected('附赠动作已经用完');
	const target = item.targetMode === 'self' ? actor : findUnit(state, command.targetId ?? actor.id);
	if (!target || target.hp <= 0 || target.team !== actor.team) return rejected('需要存活友方目标');
	if (item.targetMode === 'single_ally') {
		if (distance(actor.position, target.position) > item.range + EPSILON) return rejected('目标超出道具使用距离');
		if (target.id !== actor.id && !navigation.lineOfSight(actor.position, target.position)) return rejected('目标被遮挡');
	}
	const maxHp = effectiveMaxHp(target);
	const maxSp = effectiveMaxSp(target);
	const hasHeal = item.effects.some(e => e.kind === 'heal');
	const hasSp = item.effects.some(e => e.kind === 'restore_sp');
	const hasCleanse = item.effects.some(e => e.kind === 'cleanse');
	const hasDebuff = target.statuses.some(s => getStatusDef(s.id)?.isDebuff);
	const useful = (hasHeal && target.hp < maxHp) || (hasSp && target.sp < maxSp) || (hasCleanse && hasDebuff);
	if (!useful) return rejected('当前目标无需使用该道具');
	const healAmount = item.effects.filter(e => e.kind === 'heal').reduce((sum, e) => sum + e.amount, 0);
	return { ok: true, targetIds: [target.id], amount: healAmount ? Math.min(healAmount, maxHp - target.hp) : undefined };
}

function previewSkill(state: BattleState, actor: Unit, command: Extract<Command, { type: 'skill' }>, navigation: Navigation): Preview {
	const skill = resolveSkillDef(actor, command.skillId);
	if (!skill) return rejected('该单位没有可用技能');
	if (actor.budget.action < skill.actionCost) return rejected('主要动作已经用完');
	if (actor.budget.bonus < skill.bonusCost) return rejected('附赠动作已经用完');
	if ((actor.cooldowns[skill.id] ?? 0) > 0) return rejected(`${skill.name} 冷却中（剩余 ${actor.cooldowns[skill.id]} 回合）`);
	if (actor.sp < skill.spCost) return rejected(`技力不足（需要 ${skill.spCost}，当前 ${actor.sp}）`);

	if (skill.targetMode === 'self') return { ok: true, targetIds: [actor.id], skillId: skill.id };

	if (skill.targetMode === 'single_ally') {
		const target = findUnit(state, command.targetId ?? actor.id);
		if (!target || target.hp <= 0 || target.team !== actor.team) return rejected('治疗需要存活友方目标');
		const maxHp = effectiveMaxHp(target);
		const hasCleanse = skill.effects.some(e => e.kind === 'cleanse');
		const hasDebuff = target.statuses.some(s => getStatusDef(s.id)?.isDebuff);
		if (target.hp >= maxHp && !(hasCleanse && hasDebuff)) return rejected('目标生命已满');
		if (distance(actor.position, target.position) > skill.range + EPSILON) return rejected('目标超出治疗距离');
		if (!navigation.lineOfSight(actor.position, target.position)) return rejected('治疗目标被遮挡');
		const healAmount = skill.effects.filter(e => e.kind === 'heal').reduce((sum, e) => sum + e.amount, 0);
		return { ok: true, targetIds: [target.id], amount: Math.min(healAmount, maxHp - target.hp), skillId: skill.id };
	}

	if (skill.targetMode === 'single_enemy') {
		const target = findUnit(state, command.targetId ?? '');
		if (!target || target.hp <= 0 || target.team === actor.team) return rejected('技能需要存活敌方目标');
		if (distance(actor.position, target.position) > skill.range + EPSILON) return rejected('目标超出技能距离');
		if (!navigation.lineOfSight(actor.position, target.position)) return rejected('目标被墙体或关闭的门遮挡');
		const dmgEff = skill.effects.find(e => e.kind === 'damage');
		const amount = dmgEff ? damageAmount(dmgEff.amount, dmgEff.damageType, target) : undefined;
		return { ok: true, targetIds: [target.id], amount, skillId: skill.id };
	}

	if (skill.targetMode === 'self_aoe') {
		const targets = state.units.filter(unit => unit.hp > 0 && unit.team !== actor.team
			&& distance(actor.position, unit.position) <= skill.radius + EPSILON
			&& navigation.lineOfSight(actor.position, unit.position));
		if (!targets.length) return rejected('技能范围内没有可见敌人');
		const dmgEff = skill.effects.find(e => e.kind === 'damage');
		return { ok: true, targetIds: targets.map(unit => unit.id), amount: dmgEff?.amount, skillId: skill.id };
	}

	// point_aoe
	const center = command.to ?? findUnit(state, command.targetId ?? '')?.position;
	if (!finitePoint(center)) return rejected('术式需要一个目标点或目标单位');
	if (!navigation.isWalkable(center)) return rejected('术式落点不可通行');
	if (distance(actor.position, center) > skill.range + EPSILON) return rejected(`术式落点超出 ${skill.range} 米`);
	if (!navigation.lineOfSight(actor.position, center)) return rejected('术式落点被墙体或关闭的门遮挡');
	const targets = state.units.filter(unit => unit.hp > 0 && unit.team !== actor.team
		&& distance(center, unit.position) <= skill.radius + EPSILON
		&& navigation.lineOfSight(center, unit.position));
	if (!targets.length) return rejected('术式范围内没有可见敌人');
	const dmgEff = skill.effects.find(e => e.kind === 'damage');
	return { ok: true, targetIds: targets.map(unit => unit.id), amount: dmgEff?.amount, skillId: skill.id };
}

export function damageAmount(attack: number, kind: DamageType, target: Unit): number {
	const res = effectiveResistance(target);
	const def = effectiveDefense(target);
	const raw = kind === 'arts'
		? Math.max(1, Math.round(attack * (1 - Math.min(100, Math.max(0, res)) / 100)))
		: Math.max(1, attack - def);
	return isUnitGuarding(target) ? Math.max(raw > 0 ? 1 : 0, Math.floor(raw / 2)) : raw;
}

function dealDamage(actor: Unit, target: Unit, attack: number, kind: DamageType, events: BattleEvent[]): void {
	const amount = Math.min(target.hp, damageAmount(attack, kind, target));
	target.hp = Math.max(0, target.hp - amount);
	events.push({
		type: 'damage',
		unitId: actor.id,
		targetId: target.id,
		amount,
		damageType: kind,
		text: `${target.name} 受到 ${amount} 点${kind === 'arts' ? '法术' : '物理'}伤害`,
	});
	if (target.hp <= 0) events.push({ type: 'death', unitId: target.id, text: `${target.name} 倒下` });
}

function heal(actor: Unit, target: Unit, amount: number, events: BattleEvent[]): void {
	const maxHp = effectiveMaxHp(target);
	const restored = Math.min(amount, Math.max(0, maxHp - target.hp));
	target.hp += restored;
	events.push({ type: 'heal', unitId: actor.id, targetId: target.id, amount: restored, text: `${target.name} 恢复 ${restored} 点生命` });
}

function updateOutcome(state: BattleState, events: BattleEvent[]): void {
	if (state.outcome) return;
	if (!state.units.some(unit => unit.team === 'party' && unit.hp > 0)) state.outcome = 'defeat';
	else if (!state.units.some(unit => unit.team === 'enemy' && unit.hp > 0)) state.outcome = 'victory';
	if (state.outcome) events.push({ type: 'battleEnd', text: state.outcome === 'victory' ? '遭遇战胜利' : '小队全员倒下' });
}

function advanceTurn(state: BattleState, events: BattleEvent[]): void {
	for (let checked = 0; checked < state.order.length; checked++) {
		state.turnIndex++;
		if (state.turnIndex >= state.order.length) { state.turnIndex = 0; state.round++; }
		const actor = findUnit(state, state.order[state.turnIndex]);
		if (!actor || actor.hp <= 0) continue;
		actor.budget = freshBudget();
		actor.guarding = false;
		actor.disengaged = false;
		const maxSp = effectiveMaxSp(actor);
		if (maxSp > 0 && actor.spRegen > 0) actor.sp = Math.min(maxSp, actor.sp + actor.spRegen);
		for (const skillId of Object.keys(actor.cooldowns)) {
			actor.cooldowns[skillId] -= 1;
			if (actor.cooldowns[skillId] <= 0) delete actor.cooldowns[skillId];
		}
		events.push({ type: 'turn', unitId: actor.id, text: `第 ${state.round} 轮 · ${actor.name}` });
		const statusEvents = tickTurnStartStatuses(actor);
		events.push(...statusEvents);
		updateOutcome(state, events);
		if (state.outcome || actor.hp > 0) return;
	}
}

function pointAlong(from: Point, to: Point, t: number): Point {
	return { x: from.x + (to.x - from.x) * t, z: from.z + (to.z - from.z) * t };
}

function segmentDistance(point: Point, from: Point, to: Point): number {
	const dx = to.x - from.x, dz = to.z - from.z;
	const lengthSquared = dx * dx + dz * dz;
	const t = lengthSquared ? Math.max(0, Math.min(1, ((point.x - from.x) * dx + (point.z - from.z) * dz) / lengthSquared)) : 0;
	return distance(point, pointAlong(from, to, t));
}

/** Exact exit parameter: detects crossing a melee circle even inside a long path segment. */
function circleExit(from: Point, to: Point, center: Point, radius: number): number | null {
	const dx = to.x - from.x, dz = to.z - from.z;
	const fx = from.x - center.x, fz = from.z - center.z;
	const a = dx * dx + dz * dz;
	if (a <= EPSILON * EPSILON) return null;
	const b = 2 * (fx * dx + fz * dz), c = fx * fx + fz * fz - radius * radius;
	const discriminant = b * b - 4 * a * c;
	if (discriminant <= EPSILON * EPSILON) return null;
	const exit = (-b + Math.sqrt(discriminant)) / (2 * a);
	if (exit < -EPSILON || exit >= 1 - EPSILON) return null;
	const before = pointAlong(from, to, Math.max(0, exit - 0.0001));
	if (distance(before, center) > radius + EPSILON) return null;
	return Math.max(0, exit);
}

function executeMove(state: BattleState, actor: Unit, path: Point[], navigation: Navigation, events: BattleEvent[]): void {
	const travelled: Point[] = [copyPoint(path[0])];
	let segment: Point[] = [copyPoint(path[0])];
	const arrive = (point: Point): void => {
		actor.position = copyPoint(point);
		if (distance(travelled[travelled.length - 1], point) <= EPSILON) return;
		travelled.push(copyPoint(point));
		segment.push(copyPoint(point));
	};
	const emitSegment = (): void => {
		if (segment.length < 2) return;
		events.push({ type: 'move', unitId: actor.id, path: segment, amount: navigation.pathCost(segment) });
		segment = [copyPoint(segment[segment.length - 1])];
	};
	for (let i = 1; i < path.length && actor.hp > 0; i++) {
		const from = path[i - 1], to = path[i];
		const reactions: { enemy: Unit; t: number }[] = [];
		if (!actor.disengaged) for (const enemy of state.units) {
			if (enemy.hp <= 0 || enemy.team === actor.team || enemy.budget.reaction < 1 || enemy.range > OPPORTUNITY_RANGE + EPSILON) continue;
			const t = circleExit(from, to, enemy.position, OPPORTUNITY_RANGE);
			if (t !== null && navigation.lineOfSight(enemy.position, pointAlong(from, to, Math.max(0, t - 0.0001)))) reactions.push({ enemy, t });
		}
		reactions.sort((a, b) => a.t - b.t || a.enemy.id.localeCompare(b.enemy.id));
		for (const reaction of reactions) {
			arrive(pointAlong(from, to, reaction.t));
			emitSegment();
			reaction.enemy.budget.reaction -= 1;
			events.push({ type: 'opportunity', unitId: reaction.enemy.id, targetId: actor.id, text: `${reaction.enemy.name} 使用反应：机会攻击` });
			dealDamage(reaction.enemy, actor, effectiveAttack(reaction.enemy), reaction.enemy.damageType, events);
			if (actor.hp <= 0) break;
		}
		if (actor.hp > 0) arrive(to);
	}
	emitSegment();
	const cost = navigation.pathCost(travelled);
	actor.budget.movement = Math.max(0, actor.budget.movement - cost);
	events.push({ type: 'movementComplete', unitId: actor.id, path: travelled, amount: cost, text: `${actor.name} 移动 ${cost.toFixed(1)} 米` });
}

/** Returns one legal command at a time; callers repeat until an endTurn command is applied. */
export function chooseEnemyCommand(state: BattleState, rules: BattleRules): Command | null {
	const actor = currentUnit(state);
	if (!actor || actor.team !== 'enemy') return null;
	return chooseTacticalCommand(state, rules);
}
