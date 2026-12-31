import type { AIArchetypeId } from '../data/types';
import type { Unit } from '../rules';

export interface ArchetypeProfile {
	id: AIArchetypeId;
	damageWeight: number;
	killBonus: number;
	focusFireBonus: number;
	squishyBias: number;
	aoeExtraTargetBonus: number;
	statusDebuffValue: number;
	selfGuardThresholdHpRatio: number;
	selfGuardWeight: number;
	healUrgencyWeight: number;
	cleanseWeight: number;
	oaDamagePenalty: number;
	selfDeathPenalty: number;
	preferredMinRange: number;
	preferredMaxRange: number;
	meleeEngageBonus: number;
	rangedThreatPenalty: number;
	coverBonus: number;
	antiClumpRadius: number;
	antiClumpPenalty: number;
	approachWeight: number;
	postAttackRepositionThreshold: number;
	moveCostPenalty: number;
	spCostPenalty: number;
}

export const ARCHETYPE_PROFILES: Record<AIArchetypeId, ArchetypeProfile> = {
	melee_tank: {
		id: 'melee_tank',
		damageWeight: 1.5,
		killBonus: 48,
		focusFireBonus: 7,
		squishyBias: 3,
		aoeExtraTargetBonus: 12,
		statusDebuffValue: 8,
		selfGuardThresholdHpRatio: 0.65,
		selfGuardWeight: 22,
		healUrgencyWeight: 1.0,
		cleanseWeight: 6,
		oaDamagePenalty: 1.8,
		selfDeathPenalty: 140,
		preferredMinRange: 0,
		preferredMaxRange: 1.8,
		meleeEngageBonus: 11,
		rangedThreatPenalty: 0,
		coverBonus: 1,
		antiClumpRadius: 0,
		antiClumpPenalty: 0,
		approachWeight: 1.8,
		postAttackRepositionThreshold: 999,
		moveCostPenalty: 0.08,
		spCostPenalty: 0.25,
	},
	melee_skirmisher: {
		id: 'melee_skirmisher',
		damageWeight: 1.7,
		killBonus: 58,
		focusFireBonus: 10,
		squishyBias: 11,
		aoeExtraTargetBonus: 12,
		statusDebuffValue: 13,
		selfGuardThresholdHpRatio: 0.45,
		selfGuardWeight: 12,
		healUrgencyWeight: 1.0,
		cleanseWeight: 6,
		oaDamagePenalty: 3.6,
		selfDeathPenalty: 160,
		preferredMinRange: 0,
		preferredMaxRange: 1.8,
		meleeEngageBonus: 8,
		rangedThreatPenalty: 0,
		coverBonus: 2,
		antiClumpRadius: 2.2,
		antiClumpPenalty: 2,
		approachWeight: 1.9,
		postAttackRepositionThreshold: 999,
		moveCostPenalty: 0.1,
		spCostPenalty: 0.2,
	},
	ranged_sniper: {
		id: 'ranged_sniper',
		damageWeight: 1.75,
		killBonus: 56,
		focusFireBonus: 11,
		squishyBias: 10,
		aoeExtraTargetBonus: 14,
		statusDebuffValue: 10,
		selfGuardThresholdHpRatio: 0.4,
		selfGuardWeight: 10,
		healUrgencyWeight: 1.0,
		cleanseWeight: 6,
		oaDamagePenalty: 3.4,
		selfDeathPenalty: 180,
		preferredMinRange: 5.5,
		preferredMaxRange: 10,
		meleeEngageBonus: 0,
		rangedThreatPenalty: 24,
		coverBonus: 9.5,
		antiClumpRadius: 3.2,
		antiClumpPenalty: 5.5,
		approachWeight: 1.35,
		postAttackRepositionThreshold: 3.5,
		moveCostPenalty: 0.12,
		spCostPenalty: 0.2,
	},
	arts_caster: {
		id: 'arts_caster',
		damageWeight: 1.8,
		killBonus: 54,
		focusFireBonus: 9,
		squishyBias: 6,
		aoeExtraTargetBonus: 22,
		statusDebuffValue: 12,
		selfGuardThresholdHpRatio: 0.4,
		selfGuardWeight: 10,
		healUrgencyWeight: 1.0,
		cleanseWeight: 6,
		oaDamagePenalty: 3.5,
		selfDeathPenalty: 185,
		preferredMinRange: 5.0,
		preferredMaxRange: 10,
		meleeEngageBonus: 0,
		rangedThreatPenalty: 25,
		coverBonus: 8.5,
		antiClumpRadius: 3.2,
		antiClumpPenalty: 6.0,
		approachWeight: 1.35,
		postAttackRepositionThreshold: 3.5,
		moveCostPenalty: 0.12,
		spCostPenalty: 0.15,
	},
	support_medic: {
		id: 'support_medic',
		damageWeight: 1.2,
		killBonus: 42,
		focusFireBonus: 6,
		squishyBias: 5,
		aoeExtraTargetBonus: 10,
		statusDebuffValue: 8,
		selfGuardThresholdHpRatio: 0.45,
		selfGuardWeight: 12,
		healUrgencyWeight: 2.8,
		cleanseWeight: 16,
		oaDamagePenalty: 3.2,
		selfDeathPenalty: 190,
		preferredMinRange: 4.5,
		preferredMaxRange: 8.5,
		meleeEngageBonus: 0,
		rangedThreatPenalty: 22,
		coverBonus: 8.0,
		antiClumpRadius: 3.0,
		antiClumpPenalty: 5.0,
		approachWeight: 1.2,
		postAttackRepositionThreshold: 3.5,
		moveCostPenalty: 0.12,
		spCostPenalty: 0.15,
	},
};

export function resolveArchetype(unit: Unit): AIArchetypeId {
	if (unit.archetype && ARCHETYPE_PROFILES[unit.archetype]) return unit.archetype;
	if (unit.role === 'tank') return 'melee_tank';
	if (unit.role === 'healer') return 'support_medic';
	if (unit.role === 'caster') return 'arts_caster';
	if (unit.role === 'ranged') return 'ranged_sniper';
	return 'melee_skirmisher';
}
