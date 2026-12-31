import type { Point, SkillDef } from '../data/types';
import type { BattleRules, BattleState, Command, Preview, Unit } from '../rules';
import { distance } from '../shared';
import type { ArchetypeProfile } from './archetypes';
import { AI_OPPORTUNITY_RANGE, type SquadTacticalContext } from './blackboard';

export const AI_BODY_RADIUS = 0.45;
const MIN_SEPARATION = AI_BODY_RADIUS * 2 + 0.05;

export type SampleMode = 'engage' | 'kite' | 'approach' | 'post_attack';

export interface SampledMove {
	to: Point;
	cost: number;
	path: Point[];
	heuristic: number;
}

interface RawCandidate {
	to: Point;
	heuristic: number;
}

function rotate(dx: number, dz: number, angle: number): Point {
	const c = Math.cos(angle);
	const s = Math.sin(angle);
	return { x: dx * c - dz * s, z: dx * s + dz * c };
}

function isOccupiedByOther(point: Point, units: Unit[], actorId: string): boolean {
	return units.some(u => u.hp > 0 && u.id !== actorId && distance(point, u.position) < MIN_SEPARATION);
}

function countLineOfSightThreats(point: Point, enemies: Unit[], rules: BattleRules): number {
	const los = rules.hasLineOfSight;
	if (!los) return 0;
	let count = 0;
	for (const e of enemies) {
		if (e.range > AI_OPPORTUNITY_RANGE && los(e.position, point)) count++;
	}
	return count;
}

function isClumped(point: Point, context: SquadTacticalContext, actorId: string, radius: number): boolean {
	if (radius <= 0) return false;
	return context.allyPositions.some(a => a.id !== actorId && distance(a.position, point) < radius);
}

/**
 * Two-stage tactical position sampler:
 * 1) Fast geometric + O(1) walkability pre-filtering & de-duplication.
 * 2) Exact NavMesh validation via rules.previewCommand on top candidates only.
 */
export function sampleTacticalPositions(
	state: BattleState,
	actor: Unit,
	rules: BattleRules,
	profile: ArchetypeProfile,
	context: SquadTacticalContext,
	mode: SampleMode,
	limit?: number,
): SampledMove[] {
	const maxMove = actor.budget.movement;
	if (maxMove <= 0.15) return [];

	const enemies = state.units.filter(u => u.team !== actor.team && u.hp > 0);
	if (!enemies.length) return [];

	const focusEnemy = enemies.find(e => e.id === context.focusTargetId) ?? enemies[0];
	const sortedEnemies = [...enemies].sort((a, b) => distance(actor.position, a.position) - distance(actor.position, b.position));
	const nearestEnemy = sortedEnemies[0];
	const meleeThreats = enemies.filter(e => e.range <= AI_OPPORTUNITY_RANGE + 0.001 && e.budget.reaction >= 1);
	const raw: RawCandidate[] = [];

	const push = (to: Point, bonus = 0) => {
		const dFromActor = distance(actor.position, to);
		if (dFromActor < 0.2 || dFromActor > maxMove + 0.01) return;
		if (isOccupiedByOther(to, state.units, actor.id)) return;
		if (rules.isWalkable && !rules.isWalkable(to)) return;

		let h = bonus;
		const dNearest = distance(to, nearestEnemy.position);
		const dFocus = distance(to, focusEnemy.position);
		if (mode === 'kite' || mode === 'post_attack') {
			const minThreatDist = meleeThreats.length ? Math.min(...meleeThreats.map(t => distance(to, t.position))) : dNearest;
			h += Math.min(minThreatDist, 9) * 3.0;
			if (profile.preferredMinRange > 0 && dNearest < profile.preferredMinRange) h -= (profile.preferredMinRange - dNearest) * 2.5;
			if (dFocus <= actor.range) h += 6;
			if (rules.hasLineOfSight) {
				const visibleThreats = countLineOfSightThreats(to, enemies, rules);
				h -= visibleThreats * (profile.coverBonus * 0.7);
			}
			if (isClumped(to, context, actor.id, profile.antiClumpRadius)) h -= profile.antiClumpPenalty;
		} else if (actor.range <= AI_OPPORTUNITY_RANGE + 0.001) {
			h += Math.max(0, 14 - dFocus) * 1.4;
			if (dFocus <= actor.range + 0.05) h += 26;
			if (dNearest <= actor.range + 0.05) h += 18;
			// Prefer avoiding unrelated enemy OA zones when flanking
			const oaRisk = meleeThreats.filter(t => t.id !== focusEnemy.id && distance(to, t.position) <= AI_OPPORTUNITY_RANGE + 0.25).length;
			h -= oaRisk * 8;
		} else {
			if (dFocus <= actor.range && (!rules.hasLineOfSight || rules.hasLineOfSight(to, focusEnemy.position))) h += 22;
			if (dNearest >= profile.preferredMinRange && dNearest <= profile.preferredMaxRange) h += 12;
			h += Math.max(0, 14 - dFocus) * 0.8;
			if (isClumped(to, context, actor.id, profile.antiClumpRadius)) h -= profile.antiClumpPenalty;
		}
		h -= dFromActor * 0.1;
		raw.push({ to, heuristic: h });
	};

	if (mode === 'kite' || mode === 'post_attack') {
		const anchor = meleeThreats[0] ?? nearestEnemy;
		const distAnchor = Math.max(0.001, distance(anchor.position, actor.position));
		const awayX = (actor.position.x - anchor.position.x) / distAnchor;
		const awayZ = (actor.position.z - anchor.position.z) / distAnchor;
		const distances = [Math.min(maxMove, 2.8), Math.min(maxMove, 5.2), Math.min(maxMove, 8.0)];
		for (const len of distances) {
			for (const ang of [0, 0.6, -0.6, 1.3, -1.3]) {
				const dir = rotate(awayX, awayZ, ang);
				push({ x: actor.position.x + dir.x * len, z: actor.position.z + dir.z * len });
			}
		}
		// Lateral cover peek / slide
		for (const ang of [Math.PI / 2, -Math.PI / 2]) {
			const dir = rotate(awayX, awayZ, ang);
			push({ x: actor.position.x + dir.x * Math.min(maxMove, 3.0), z: actor.position.z + dir.z * Math.min(maxMove, 3.0) }, 1.5);
		}
	} else {
		const isMelee = actor.range <= AI_OPPORTUNITY_RANGE + 0.001;
		const targetSubset = [focusEnemy, ...sortedEnemies.filter(e => e.id !== focusEnemy.id)].slice(0, 3);
		for (const target of targetSubset) {
			const d = Math.max(0.001, distance(actor.position, target.position));
			const ux = (target.position.x - actor.position.x) / d;
			const uz = (target.position.z - actor.position.z) / d;

			if (isMelee) {
				// Engagement ring around target (front, ±45° flank, rear flank)
				const ringDist = Math.max(MIN_SEPARATION + 0.05, Math.min(actor.range - 0.15, 1.35));
				for (const ang of [0, Math.PI / 4, -Math.PI / 4, Math.PI]) {
					const dir = rotate(-ux, -uz, ang);
					push({ x: target.position.x + dir.x * ringDist, z: target.position.z + dir.z * ringDist }, target.id === focusEnemy.id ? 6 : 2);
				}
				// Approach steps when target is out of immediate reach
				if (d > maxMove + actor.range - 0.2) {
					for (const ang of [0, 0.45, -0.45, 0.9, -0.9]) {
						const dir = rotate(ux, uz, ang);
						push({ x: actor.position.x + dir.x * maxMove, z: actor.position.z + dir.z * maxMove });
					}
				} else if (d > actor.range) {
					const reachStep = Math.max(0.5, Math.min(maxMove, d - ringDist));
					for (const ang of [0.4, -0.4, 0.85, -0.85]) {
						const dir = rotate(ux, uz, ang);
						push({ x: actor.position.x + dir.x * reachStep, z: actor.position.z + dir.z * reachStep });
					}
				}
			} else {
				// Ranged peek / sweet-spot positioning
				const desiredLen = Math.min(maxMove, Math.max(0.6, d - Math.min(actor.range - 0.6, profile.preferredMaxRange - 0.6)));
				for (const ang of [0, 0.5, -0.5, Math.PI / 2, -Math.PI / 2]) {
					const dir = rotate(ux, uz, ang);
					push({ x: actor.position.x + dir.x * desiredLen, z: actor.position.z + dir.z * desiredLen }, target.id === focusEnemy.id ? 4 : 1);
				}
				for (const ang of [Math.PI / 3, -Math.PI / 3]) {
					const dir = rotate(ux, uz, ang);
					const step = Math.min(maxMove, 5.5);
					push({ x: actor.position.x + dir.x * step, z: actor.position.z + dir.z * step });
				}
			}
		}
	}

	// Anti-clump escape candidate
	if (profile.antiClumpRadius > 0 && isClumped(actor.position, context, actor.id, profile.antiClumpRadius)) {
		const nearby = context.allyPositions.filter(a => a.id !== actor.id && distance(a.position, actor.position) < profile.antiClumpRadius);
		if (nearby.length) {
			const cx = nearby.reduce((s, a) => s + a.position.x, 0) / nearby.length;
			const cz = nearby.reduce((s, a) => s + a.position.z, 0) / nearby.length;
			const d = Math.max(0.001, Math.hypot(actor.position.x - cx, actor.position.z - cz));
			const len = Math.min(maxMove, 3.6);
			push({ x: actor.position.x + ((actor.position.x - cx) / d) * len, z: actor.position.z + ((actor.position.z - cz) / d) * len }, 5);
		}
	}

	// Sort & deduplicate within 0.65m
	raw.sort((a, b) => b.heuristic - a.heuristic || a.to.x - b.to.x || a.to.z - b.to.z);
	const cap = limit ?? (mode === 'post_attack' ? 5 : 8);
	const pruned: RawCandidate[] = [];
	for (const c of raw) {
		if (pruned.some(p => distance(p.to, c.to) < 0.65)) continue;
		pruned.push(c);
		if (pruned.length >= cap) break;
	}

	// Stage 2: Exact NavMesh verification
	const valid: SampledMove[] = [];
	for (const c of pruned) {
		const cmd: Command = { type: 'move', unitId: actor.id, to: c.to };
		const preview: Preview = rules.previewCommand(state, cmd);
		if (!preview.ok || !preview.path || preview.cost === undefined) continue;
		valid.push({ to: c.to, cost: preview.cost, path: preview.path, heuristic: c.heuristic });
	}
	return valid;
}

export interface AoeCandidate {
	to: Point;
	targetIds: string[];
}

export function sampleAoeCenters(state: BattleState, actor: Unit, skill: SkillDef, rules: BattleRules): AoeCandidate[] {
	const enemies = state.units.filter(u => u.team !== actor.team && u.hp > 0);
	if (!enemies.length) return [];

	const rawCenters: Point[] = [];
	for (const e of enemies) {
		if (distance(actor.position, e.position) <= skill.range + skill.radius + 0.01) {
			rawCenters.push({ x: e.position.x, z: e.position.z });
		}
	}
	for (let i = 0; i < enemies.length; i++) {
		for (let j = i + 1; j < enemies.length; j++) {
			if (distance(enemies[i].position, enemies[j].position) <= skill.radius * 2 + 0.01) {
				rawCenters.push({
					x: (enemies[i].position.x + enemies[j].position.x) / 2,
					z: (enemies[i].position.z + enemies[j].position.z) / 2,
				});
			}
		}
	}

	// Deduplicate close centers and cap preview calls to 8
	const unique: Point[] = [];
	for (const p of rawCenters) {
		if (distance(actor.position, p) > skill.range + 0.01) continue;
		if (rules.isWalkable && !rules.isWalkable(p)) continue;
		if (unique.some(q => distance(p, q) < 0.5)) continue;
		unique.push(p);
		if (unique.length >= 8) break;
	}

	const valid: AoeCandidate[] = [];
	for (const to of unique) {
		const preview = rules.previewCommand(state, { type: 'skill', unitId: actor.id, skillId: skill.id, to });
		if (preview.ok && preview.targetIds && preview.targetIds.length > 0) {
			valid.push({ to, targetIds: preview.targetIds });
		}
	}
	valid.sort((a, b) => b.targetIds.length - a.targetIds.length || a.to.x - b.to.x || a.to.z - b.to.z);
	return valid;
}
