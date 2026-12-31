import { getItemDef, getSkillDef, getStatusDef } from '../data/catalog';
import type { Point } from '../data/types';
import type { BattleEvent, BattleRules, BattleState, Command, Unit } from '../rules';
import { effectiveMaxHp } from '../rules/effects';
import { distance } from '../shared';
import { ARCHETYPE_PROFILES, resolveArchetype, type ArchetypeProfile } from './archetypes';
import {
	AI_OPPORTUNITY_RANGE,
	buildSquadContext,
	getActiveUnit,
	type AIDecisionTrace,
	type SquadBlackboard,
	type SquadTacticalContext,
} from './blackboard';
import { sampleAoeCenters, sampleTacticalPositions } from './position-sampler';

interface EvaluatedPlan {
	key: string;
	sequence: Command[];
	totalScore: number;
	breakdown: Record<string, number>;
}

const SQUISHY_BONUS: Record<Unit['role'], number> = {
	healer: 1.0,
	caster: 0.9,
	ranged: 0.75,
	melee: 0.4,
	tank: 0.0,
};

function commandKey(cmd: Command): string {
	switch (cmd.type) {
		case 'move': return `move(${cmd.to.x.toFixed(2)},${cmd.to.z.toFixed(2)})`;
		case 'attack': return `atk(${cmd.targetId})`;
		case 'skill': return `sk(${cmd.skillId ?? ''},${cmd.targetId ?? (cmd.to ? `${cmd.to.x.toFixed(2)},${cmd.to.z.toFixed(2)}` : '')})`;
		case 'item': return `item(${cmd.itemId},${cmd.targetId ?? ''})`;
		default: return cmd.type;
	}
}

function sequenceKey(seq: Command[]): string {
	return seq.map(commandKey).join(' -> ');
}

function findUnit(state: BattleState, id: string): Unit | undefined {
	return state.units.find(u => u.id === id);
}

function isInEnemyMeleeThreat(state: BattleState, actor: Unit, position: Point): boolean {
	return state.units.some(e =>
		e.hp > 0
		&& e.team !== actor.team
		&& e.range <= AI_OPPORTUNITY_RANGE + 0.001
		&& e.budget.reaction >= 1
		&& distance(position, e.position) <= AI_OPPORTUNITY_RANGE + 0.05,
	);
}

function countNearbyEnemies(state: BattleState, actor: Unit, position: Point, radius = 3.2): number {
	return state.units.filter(e => e.hp > 0 && e.team !== actor.team && distance(position, e.position) <= radius).length;
}

function evaluatePlanOutcome(
	before: BattleState,
	after: BattleState,
	events: BattleEvent[],
	actorId: string,
	profile: ArchetypeProfile,
	context: SquadTacticalContext,
	rules: BattleRules,
	sequence: Command[],
): { totalScore: number; breakdown: Record<string, number> } {
	const actorBefore = findUnit(before, actorId)!;
	const actorAfter = findUnit(after, actorId)!;
	const breakdown: Record<string, number> = {
		damageDealt: 0,
		killConfirm: 0,
		aoeMultiHit: 0,
		statusValue: 0,
		healingDone: 0,
		oaPenalty: 0,
		positionFit: 0,
		coverSafety: 0,
		antiClump: 0,
		approachProgress: 0,
		resourceCost: 0,
	};

	let damagedEnemyIds = new Set<string>();
	let killedAny = false;

	for (const e of events) {
		if (e.type === 'damage' && e.targetId && e.amount) {
			const targetBefore = findUnit(before, e.targetId);
			if (targetBefore && targetBefore.team !== actorBefore.team) {
				damagedEnemyIds.add(targetBefore.id);
				breakdown.damageDealt += e.amount * profile.damageWeight;
				if (targetBefore.id === context.focusTargetId) breakdown.damageDealt += profile.focusFireBonus;
				breakdown.damageDealt += (SQUISHY_BONUS[targetBefore.role] ?? 0) * profile.squishyBias;
			} else if (e.targetId === actorId) {
				breakdown.oaPenalty -= e.amount * profile.oaDamagePenalty;
			}
		} else if (e.type === 'death' && e.unitId) {
			const victim = findUnit(before, e.unitId);
			if (victim && victim.team !== actorBefore.team) {
				killedAny = true;
				breakdown.killConfirm += profile.killBonus;
				if (victim.id === context.focusTargetId) breakdown.killConfirm += profile.focusFireBonus * 1.2;
			} else if (e.unitId === actorId) {
				breakdown.oaPenalty -= profile.selfDeathPenalty;
			}
		} else if (e.type === 'heal' && e.targetId && e.amount) {
			const targetBefore = findUnit(before, e.targetId);
			if (targetBefore && targetBefore.team === actorBefore.team) {
				const maxHp = Math.max(1, effectiveMaxHp(targetBefore));
				const urgency = 1 + (1 - targetBefore.hp / maxHp) * 1.8;
				breakdown.healingDone += e.amount * profile.healUrgencyWeight * urgency;
			}
		} else if (e.type === 'cleanse' && e.amount) {
			breakdown.statusValue += e.amount * profile.cleanseWeight;
		} else if (e.type === 'status' && e.targetId && e.statusId) {
			const targetBefore = findUnit(before, e.targetId);
			const sDef = getStatusDef(e.statusId);
			if (!targetBefore || !sDef) continue;
			if (targetBefore.team !== actorBefore.team && sDef.isDebuff) {
				let val = profile.statusDebuffValue;
				if (e.statusId === 'res_down' && context.allyHasArts) val += 10;
				if (e.statusId === 'arts_burn') val += 6;
				breakdown.statusValue += val;
			} else if (targetBefore.id === actorId && e.statusId === 'guarding') {
				const hpRatio = actorBefore.hp / Math.max(1, effectiveMaxHp(actorBefore));
				const threatenedCount = countNearbyEnemies(before, actorBefore, actorBefore.position, 4.5);
				if (hpRatio <= profile.selfGuardThresholdHpRatio || threatenedCount >= 2) {
					breakdown.statusValue += profile.selfGuardWeight;
				} else {
					// Avoid pass-spamming guard at full health when only 0-1 threat is near
					breakdown.statusValue += 2.0;
				}
			} else if (targetBefore.team === actorBefore.team && !sDef.isDebuff) {
				breakdown.statusValue += 6;
			}
		}
	}

	if (damagedEnemyIds.size >= 2) {
		breakdown.aoeMultiHit += (damagedEnemyIds.size - 1) * profile.aoeExtraTargetBonus;
	}

	// Self-death terminates position evaluation
	if (actorAfter.hp <= 0) {
		const total = Object.values(breakdown).reduce((s, v) => s + v, 0);
		return { totalScore: Number(total.toFixed(3)), breakdown };
	}

	const livingEnemies = after.units.filter(u => u.team !== actorBefore.team && u.hp > 0);
	const focusAfter = livingEnemies.find(e => e.id === context.focusTargetId) ?? livingEnemies[0];

	const distBefore = livingEnemies.length
		? Math.min(...before.units.filter(u => u.team !== actorBefore.team && u.hp > 0).map(e => distance(actorBefore.position, e.position)))
		: 0;
	const distAfter = livingEnemies.length
		? Math.min(...livingEnemies.map(e => distance(actorAfter.position, e.position)))
		: 0;
	const focusDistBefore = focusAfter
		? distance(actorBefore.position, findUnit(before, focusAfter.id)?.position ?? focusAfter.position)
		: distBefore;
	const focusDistAfter = focusAfter ? distance(actorAfter.position, focusAfter.position) : distAfter;

	const moveCost = Math.max(0, actorBefore.budget.movement - actorAfter.budget.movement + (sequence.some(c => c.type === 'dash') ? 9 : 0));
	breakdown.resourceCost -= moveCost * profile.moveCostPenalty;

	const spSpent = Math.max(0, actorBefore.sp - actorAfter.sp);
	breakdown.resourceCost -= spSpent * profile.spCostPenalty;

	if (actorBefore.range <= AI_OPPORTUNITY_RANGE + 0.001) {
		if (livingEnemies.some(e => distance(actorAfter.position, e.position) <= AI_OPPORTUNITY_RANGE + 0.05)) {
			breakdown.positionFit += profile.meleeEngageBonus;
		}
		if (damagedEnemyIds.size === 0 && !killedAny && focusAfter) {
			breakdown.approachProgress += (focusDistBefore - focusDistAfter) * profile.approachWeight;
		}
	} else {
		// Ranged / caster / support positioning evaluation
		const threatenedBefore = isInEnemyMeleeThreat(before, actorBefore, actorBefore.position);
		const threatenedAfter = isInEnemyMeleeThreat(after, actorAfter, actorAfter.position);
		if (threatenedAfter) breakdown.positionFit -= profile.rangedThreatPenalty;
		else if (threatenedBefore && !threatenedAfter) breakdown.positionFit += profile.rangedThreatPenalty * 0.6;

		if (livingEnemies.length) {
			if (distAfter >= profile.preferredMinRange && distAfter <= profile.preferredMaxRange) {
				breakdown.positionFit += 5;
			} else if (distAfter < profile.preferredMinRange) {
				breakdown.positionFit -= (profile.preferredMinRange - distAfter) * 2.2;
			} else if (damagedEnemyIds.size === 0 && !killedAny) {
				breakdown.approachProgress += (focusDistBefore - focusDistAfter) * profile.approachWeight;
			}
		}

		// Line-of-sight cover check against enemy ranged attackers
		if (rules.hasLineOfSight && livingEnemies.length) {
			const rangedThreats = livingEnemies.filter(e => e.range > AI_OPPORTUNITY_RANGE);
			if (rangedThreats.length) {
				const exposedBefore = rangedThreats.filter(e => rules.hasLineOfSight!(e.position, actorBefore.position)).length;
				const exposedAfter = rangedThreats.filter(e => rules.hasLineOfSight!(e.position, actorAfter.position)).length;
				if (exposedAfter < exposedBefore) breakdown.coverSafety += (exposedBefore - exposedAfter) * profile.coverBonus;
				else if (exposedAfter === 0) breakdown.coverSafety += profile.coverBonus * 0.5;
			}
		}

		// Anti-clump spacing when opponent has AoE threats
		if (profile.antiClumpRadius > 0 && context.enemyHasAoe) {
			const clumpBefore = before.units.filter(a => a.team === actorBefore.team && a.hp > 0 && a.id !== actorId && distance(a.position, actorBefore.position) < profile.antiClumpRadius).length;
			const clumpAfter = after.units.filter(a => a.team === actorBefore.team && a.hp > 0 && a.id !== actorId && distance(a.position, actorAfter.position) < profile.antiClumpRadius).length;
			if (clumpAfter < clumpBefore) breakdown.antiClump += (clumpBefore - clumpAfter) * profile.antiClumpPenalty;
			else if (clumpAfter > clumpBefore) breakdown.antiClump -= (clumpAfter - clumpBefore) * profile.antiClumpPenalty;
		}
	}

	const totalScore = Number(Object.values(breakdown).reduce((s, v) => s + v, 0).toFixed(3));
	return { totalScore, breakdown };
}

function enumerateActionCommands(state: BattleState, actor: Unit, rules: BattleRules): Command[] {
	const commands: Command[] = [];
	if (actor.budget.action < 1) return commands;

	const enemies = state.units.filter(u => u.team !== actor.team && u.hp > 0);
	const allies = state.units.filter(u => u.team === actor.team && u.hp > 0);

	for (const enemy of enemies) {
		const atk: Command = { type: 'attack', unitId: actor.id, targetId: enemy.id };
		if (rules.previewCommand(state, atk).ok) commands.push(atk);
	}

	for (const skillId of actor.skillIds) {
		const skill = getSkillDef(skillId);
		if (!skill) continue;
		if (skill.spCost > actor.sp || (actor.cooldowns[skill.id] ?? 0) > 0) continue;

		if (skill.targetMode === 'self' || skill.targetMode === 'self_aoe') {
			const cmd: Command = { type: 'skill', unitId: actor.id, skillId: skill.id };
			if (rules.previewCommand(state, cmd).ok) commands.push(cmd);
		} else if (skill.targetMode === 'single_enemy') {
			for (const enemy of enemies) {
				const cmd: Command = { type: 'skill', unitId: actor.id, skillId: skill.id, targetId: enemy.id };
				if (rules.previewCommand(state, cmd).ok) commands.push(cmd);
			}
		} else if (skill.targetMode === 'single_ally') {
			for (const ally of allies) {
				const cmd: Command = { type: 'skill', unitId: actor.id, skillId: skill.id, targetId: ally.id };
				if (rules.previewCommand(state, cmd).ok) commands.push(cmd);
			}
		} else if (skill.targetMode === 'point_aoe') {
			const centers = sampleAoeCenters(state, actor, skill, rules);
			for (const c of centers.slice(0, 3)) {
				commands.push({ type: 'skill', unitId: actor.id, skillId: skill.id, to: c.to });
			}
		}
	}

	return commands;
}

function enumerateBonusCommands(state: BattleState, actor: Unit, rules: BattleRules): Command[] {
	const bonuses: Command[] = [];
	if (actor.budget.bonus < 1) return bonuses;

	const hpRatio = actor.hp / Math.max(1, effectiveMaxHp(actor));
	if (!actor.rallyUsed && hpRatio <= 0.72) {
		const rally: Command = { type: 'rally', unitId: actor.id };
		if (rules.previewCommand(state, rally).ok) bonuses.push(rally);
	}

	for (const [itemId, count] of Object.entries(actor.inventory)) {
		if (count <= 0) continue;
		const def = getItemDef(itemId);
		if (!def || def.bonusCost > actor.budget.bonus) continue;
		if (def.targetMode === 'self') {
			const cmd: Command = { type: 'item', unitId: actor.id, itemId, targetId: actor.id };
			if (rules.previewCommand(state, cmd).ok) bonuses.push(cmd);
		}
	}
	return bonuses;
}

function simulateSequence(
	start: BattleState,
	rules: BattleRules,
	sequence: Command[],
): { ok: boolean; endState: BattleState; events: BattleEvent[] } {
	let current = start;
	const events: BattleEvent[] = [];
	for (const cmd of sequence) {
		const result = rules.applyCommand(current, cmd);
		if (!result.ok) return { ok: false, endState: start, events: [] };
		current = result.state;
		events.push(...result.events);
		if (current.outcome) break;
		const actor = findUnit(current, cmd.unitId);
		if (!actor || actor.hp <= 0) break;
	}
	return { ok: true, endState: current, events };
}

export function planUnitTurn(
	state: BattleState,
	rules: BattleRules,
	blackboard?: SquadBlackboard,
): { command: Command; trace: AIDecisionTrace } | null {
	const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
	const actor = getActiveUnit(state);
	if (!actor) return null;

	const archetype = resolveArchetype(actor);
	const profile = ARCHETYPE_PROFILES[archetype];
	const context = blackboard ? blackboard.getContext(state, actor.team) : buildSquadContext(state, actor.team);
	const endTurn: Command = { type: 'endTurn', unitId: actor.id };

	const plans: EvaluatedPlan[] = [];
	const register = (sequence: Command[], simState?: BattleState, simEvents?: BattleEvent[], extraBias = 0): EvaluatedPlan | null => {
		const sim = simState && simEvents ? { ok: true, endState: simState, events: simEvents } : simulateSequence(state, rules, sequence);
		if (!sim.ok) return null;
		const evalResult = evaluatePlanOutcome(state, sim.endState, sim.events, actor.id, profile, context, rules, sequence);
		const plan: EvaluatedPlan = {
			key: sequenceKey(sequence),
			sequence,
			totalScore: Number((evalResult.totalScore + extraBias).toFixed(3)),
			breakdown: evalResult.breakdown,
		};
		plans.push(plan);
		return plan;
	};

	// Baseline plan: pass/end turn with slight inertia to avoid pointless jitter
	const baseEval = evaluatePlanOutcome(state, state, [], actor.id, profile, context, rules, [endTurn]);
	const baselinePlan: EvaluatedPlan = {
		key: sequenceKey([endTurn]),
		sequence: [endTurn],
		totalScore: Number((baseEval.totalScore + 0.25).toFixed(3)),
		breakdown: baseEval.breakdown,
	};
	plans.push(baselinePlan);

	const bonusCandidates = enumerateBonusCommands(state, actor, rules);
	for (const bonus of bonusCandidates) {
		register([bonus]);
	}

	const isRanged = actor.range > AI_OPPORTUNITY_RANGE + 0.001;
	const threatenedNow = isRanged && isInEnemyMeleeThreat(state, actor, actor.position);

	if (actor.budget.action >= 1) {
		// Group 1: In-place actions + optional hit-and-run post-move for ranged units
		const inPlaceActions = enumerateActionCommands(state, actor, rules);
		const scoredInPlace: { cmd: Command; endState: BattleState; events: BattleEvent[]; score: number }[] = [];
		for (const cmd of inPlaceActions) {
			const sim = simulateSequence(state, rules, [cmd]);
			if (!sim.ok) continue;
			const plan = register([cmd], sim.endState, sim.events);
			if (plan) scoredInPlace.push({ cmd, endState: sim.endState, events: sim.events, score: plan.totalScore });
			// Also pair with best bonus action (e.g. Rally + Attack)
			if (bonusCandidates.length) {
				register([bonusCandidates[0], cmd]);
			}
		}
		scoredInPlace.sort((a, b) => b.score - a.score || commandKey(a.cmd).localeCompare(commandKey(b.cmd)));

		if (isRanged && actor.budget.movement >= 1.5 && !threatenedNow) {
			for (const top of scoredInPlace.slice(0, 2)) {
				const postActor = findUnit(top.endState, actor.id);
				if (!postActor || postActor.hp <= 0 || top.endState.outcome) continue;
				const postMoves = sampleTacticalPositions(top.endState, postActor, rules, profile, context, 'post_attack', 4);
				for (const pm of postMoves) {
					if (pm.cost < 0.8) continue;
					register([top.cmd, { type: 'move', unitId: actor.id, to: pm.to }]);
				}
			}
		}

		// Group 2: Disengage + kite when a ranged/support unit is threatened in melee
		if (threatenedNow && actor.budget.movement >= 1.5) {
			const disengageCmd: Command = { type: 'disengage', unitId: actor.id };
			const disSim = simulateSequence(state, rules, [disengageCmd]);
			if (disSim.ok) {
				const disActor = findUnit(disSim.endState, actor.id)!;
				const kiteMoves = sampleTacticalPositions(disSim.endState, disActor, rules, profile, context, 'kite', 5);
				for (const km of kiteMoves) {
					register([disengageCmd, { type: 'move', unitId: actor.id, to: km.to }]);
				}
			}
		}

		// Group 3: Move -> Action (validate top engage/approach spots)
		if (actor.budget.movement >= 0.4) {
			const engageMoves = sampleTacticalPositions(state, actor, rules, profile, context, 'engage', 7);
			for (const mv of engageMoves) {
				const moveCmd: Command = { type: 'move', unitId: actor.id, to: mv.to };
				const mvSim = simulateSequence(state, rules, [moveCmd]);
				if (!mvSim.ok) continue;
				const movedActor = findUnit(mvSim.endState, actor.id);
				if (!movedActor || movedActor.hp <= 0 || mvSim.endState.outcome) {
					register([moveCmd], mvSim.endState, mvSim.events);
					continue;
				}
				const followActions = enumerateActionCommands(mvSim.endState, movedActor, rules);
				if (followActions.length > 0) {
					for (const act of followActions) {
						register([moveCmd, act]);
					}
				} else {
					register([moveCmd], mvSim.endState, mvSim.events);
				}
			}
		}

		// Group 4: Dash + Move to close long gaps when no strong offensive plan exists yet
		const hasStrongAttack = plans.some(p => (p.breakdown.damageDealt ?? 0) > 0 || (p.breakdown.healingDone ?? 0) > 0 || (p.breakdown.killConfirm ?? 0) > 0);
		if (!hasStrongAttack && state.units.some(u => u.team !== actor.team && u.hp > 0)) {
			const dashCmd: Command = { type: 'dash', unitId: actor.id };
			const dashSim = simulateSequence(state, rules, [dashCmd]);
			if (dashSim.ok) {
				const dashActor = findUnit(dashSim.endState, actor.id)!;
				const dashMoves = sampleTacticalPositions(dashSim.endState, dashActor, rules, profile, context, 'approach', 4);
				for (const dm of dashMoves) {
					register([dashCmd, { type: 'move', unitId: actor.id, to: dm.to }]);
				}
			}
		}
	} else if (actor.budget.movement >= 1.5) {
		// Action already spent: melee stays engaged; ranged repositions only if gain exceeds threshold
		const engagedNow = !isRanged && state.units.some(e => e.hp > 0 && e.team !== actor.team && distance(actor.position, e.position) <= AI_OPPORTUNITY_RANGE + 0.05);
		if (!engagedNow) {
			const postMoves = sampleTacticalPositions(state, actor, rules, profile, context, isRanged ? 'post_attack' : 'approach', 4);
			for (const pm of postMoves) {
				if (pm.cost < 0.8) continue;
				const moveCmd: Command = { type: 'move', unitId: actor.id, to: pm.to };
				const sim = simulateSequence(state, rules, [moveCmd]);
				if (!sim.ok) continue;
				const evalRes = evaluatePlanOutcome(state, sim.endState, sim.events, actor.id, profile, context, rules, [moveCmd]);
				if (evalRes.totalScore > baselinePlan.totalScore && (!isRanged || evalRes.totalScore >= baselinePlan.totalScore + profile.postAttackRepositionThreshold)) {
					plans.push({
						key: sequenceKey([moveCmd]),
						sequence: [moveCmd],
						totalScore: evalRes.totalScore,
						breakdown: evalRes.breakdown,
					});
				}
			}
		}
	}

	plans.sort((a, b) => b.totalScore - a.totalScore || a.key.localeCompare(b.key));
	const best = plans[0] ?? baselinePlan;
	const chosenStep = best.sequence[0] ?? endTurn;
	const elapsedMs = Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt).toFixed(2));

	const trace: AIDecisionTrace = {
		round: state.round,
		unitId: actor.id,
		unitName: actor.name,
		archetype,
		focusTargetId: context.focusTargetId,
		chosenStep,
		plannedSequence: best.sequence,
		totalScore: best.totalScore,
		breakdown: best.breakdown,
		alternatives: plans.slice(1, 5).map(p => ({ summary: p.key, totalScore: p.totalScore })),
		evaluatedPlans: plans.length,
		elapsedMs,
	};

	blackboard?.recordTrace(trace);
	return { command: chosenStep, trace };
}

export function chooseTacticalCommand(
	state: BattleState,
	rules: BattleRules,
	blackboard?: SquadBlackboard,
): Command | null {
	return planUnitTurn(state, rules, blackboard)?.command ?? null;
}
