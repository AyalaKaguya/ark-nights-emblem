import { getStatusDef } from '../data/catalog';
import type { AIArchetypeId, Point, Team } from '../data/types';
import type { BattleState, Command, Unit } from '../rules';
import { effectiveMaxHp } from '../rules/effects';
import { distance } from '../shared';

export const AI_OPPORTUNITY_RANGE = 1.8;

export interface AIDecisionTrace {
	round: number;
	unitId: string;
	unitName: string;
	archetype: AIArchetypeId;
	focusTargetId: string | null;
	chosenStep: Command;
	plannedSequence: Command[];
	totalScore: number;
	breakdown: Record<string, number>;
	alternatives: { summary: string; totalScore: number }[];
	evaluatedPlans: number;
	elapsedMs: number;
}

export interface SquadTacticalContext {
	team: Team;
	round: number;
	focusTargetId: string | null;
	threatenedAllyIds: Set<string>;
	allyPositions: { id: string; position: Point }[];
	enemyHasAoe: boolean;
	allyHasArts: boolean;
	debuffedEnemyIds: Set<string>;
	injuredAllyIds: Set<string>;
}

const ROLE_PRIORITY: Record<Unit['role'], number> = {
	healer: 14,
	caster: 12,
	ranged: 9,
	melee: 6,
	tank: 3,
};

export function getActiveUnit(state: BattleState): Unit | null {
	if (state.outcome) return null;
	const unit = state.units.find(u => u.id === state.order[state.turnIndex]);
	return unit && unit.hp > 0 ? unit : null;
}

function selectFocusTarget(state: BattleState, team: Team, preferredFocusId?: string | null): string | null {
	const enemies = state.units.filter(u => u.team !== team && u.hp > 0);
	if (!enemies.length) return null;
	if (preferredFocusId) {
		const existing = enemies.find(u => u.id === preferredFocusId);
		if (existing && existing.hp / Math.max(1, effectiveMaxHp(existing)) <= 0.75) return existing.id;
	}
	const allies = state.units.filter(u => u.team === team && u.hp > 0);
	const centroid: Point = allies.length
		? {
			x: allies.reduce((s, u) => s + u.position.x, 0) / allies.length,
			z: allies.reduce((s, u) => s + u.position.z, 0) / allies.length,
		}
		: { x: 0, z: 0 };

	let bestId = enemies[0].id;
	let bestScore = -Infinity;
	for (const enemy of enemies) {
		const maxHp = Math.max(1, effectiveMaxHp(enemy));
		const missingRatio = 1 - enemy.hp / maxHp;
		const killableBonus = enemy.hp <= 18 ? 16 : enemy.hp <= 30 ? 8 : 0;
		const distPenalty = distance(enemy.position, centroid) * 0.45;
		const score = missingRatio * 20 + killableBonus + (ROLE_PRIORITY[enemy.role] ?? 5) - distPenalty;
		if (score > bestScore || (score === bestScore && enemy.id.localeCompare(bestId) < 0)) {
			bestScore = score;
			bestId = enemy.id;
		}
	}
	return bestId;
}

export function buildSquadContext(state: BattleState, team: Team, preferredFocusId?: string | null): SquadTacticalContext {
	const allies = state.units.filter(u => u.team === team && u.hp > 0);
	const enemies = state.units.filter(u => u.team !== team && u.hp > 0);
	const enemyMelees = enemies.filter(u => u.range <= AI_OPPORTUNITY_RANGE + 0.001 && u.budget.reaction >= 1);

	const threatenedAllyIds = new Set<string>();
	for (const ally of allies) {
		if (ally.range > AI_OPPORTUNITY_RANGE && enemyMelees.some(m => distance(ally.position, m.position) <= AI_OPPORTUNITY_RANGE + 0.05)) {
			threatenedAllyIds.add(ally.id);
		}
	}

	const debuffedEnemyIds = new Set<string>();
	for (const enemy of enemies) {
		if (enemy.statuses.some(s => getStatusDef(s.id)?.isDebuff)) debuffedEnemyIds.add(enemy.id);
	}

	const injuredAllyIds = new Set<string>();
	for (const ally of allies) {
		if (ally.hp < effectiveMaxHp(ally) * 0.75) injuredAllyIds.add(ally.id);
	}

	const enemyHasAoe = enemies.some(e => e.role === 'caster' || e.skillIds.some(id => id.includes('burst') || id.includes('bolt') || id.includes('thorns')));
	const allyHasArts = allies.some(a => a.damageType === 'arts');

	return {
		team,
		round: state.round,
		focusTargetId: selectFocusTarget(state, team, preferredFocusId),
		threatenedAllyIds,
		allyPositions: allies.map(a => ({ id: a.id, position: { ...a.position } })),
		enemyHasAoe,
		allyHasArts,
		debuffedEnemyIds,
		injuredAllyIds,
	};
}

export class SquadBlackboard {
	private focusByTeamRound = new Map<string, string | null>();
	private traces: AIDecisionTrace[] = [];
	private readonly maxTraces = 24;

	getContext(state: BattleState, team: Team): SquadTacticalContext {
		const roundKey = `${team}:${state.round}`;
		const preferred = this.focusByTeamRound.get(roundKey) ?? null;
		const ctx = buildSquadContext(state, team, preferred);
		this.focusByTeamRound.set(roundKey, ctx.focusTargetId);
		return ctx;
	}

	recordTrace(trace: AIDecisionTrace): void {
		this.traces.push(trace);
		if (this.traces.length > this.maxTraces) {
			this.traces.splice(0, this.traces.length - this.maxTraces);
		}
	}

	getTraces(): AIDecisionTrace[] {
		return this.traces.map(t => ({
			...t,
			breakdown: { ...t.breakdown },
			plannedSequence: t.plannedSequence.map(c => ({ ...c })),
			alternatives: t.alternatives.map(a => ({ ...a })),
		}));
	}

	reset(): void {
		this.focusByTeamRound.clear();
		this.traces = [];
	}
}
