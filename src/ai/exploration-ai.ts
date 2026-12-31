import type { EncounterUnitEntry, Navigation, Point } from '../data/types';
import { distance } from '../shared';

export type WorldEnemyAIState = 'patrol' | 'guard' | 'pause' | 'alert';

export interface WorldEnemySnapshot {
	id: string;
	operatorId: string;
	state: WorldEnemyAIState;
	position: Point;
	facing: Point;
	awareness: number;
	visionRange: number;
	visionAngleDeg: number;
	hearingRange: number;
	moving: boolean;
	detectedTargetId: string | null;
}

interface InternalEnemy {
	entry: EncounterUnitEntry;
	position: Point;
	facing: Point;
	baseFacing: Point;
	state: WorldEnemyAIState;
	waypointIndex: number;
	pauseTimer: number;
	pauseElapsed: number;
	awareness: number;
	path: Point[];
	pathSegment: number;
	detectedTargetId: string | null;
	moving: boolean;
}

export interface WorldAITickResult {
	enemies: WorldEnemySnapshot[];
	triggeredEncounter: boolean;
	spottedById: string | null;
	detectedPartyId: string | null;
	alertCount: number;
}

function normalize(v: Point): Point {
	const len = Math.hypot(v.x, v.z);
	if (len < 1e-6) return { x: 0, z: 1 };
	return { x: v.x / len, z: v.z / len };
}

function rotatePoint(v: Point, radians: number): Point {
	const c = Math.cos(radians);
	const s = Math.sin(radians);
	return { x: v.x * c - v.z * s, z: v.x * s + v.z * c };
}

function inVisionCone(origin: Point, facing: Point, target: Point, range: number, angleDeg: number): boolean {
	const d = distance(origin, target);
	if (d > range + 1e-4) return false;
	if (d < 1e-4) return true;
	const f = normalize(facing);
	const tx = (target.x - origin.x) / d;
	const tz = (target.z - origin.z) / d;
	const dot = f.x * tx + f.z * tz;
	const cosHalf = Math.cos(((angleDeg / 2) * Math.PI) / 180);
	return dot >= cosHalf - 1e-5;
}

/**
 * BG3-style world patrol & awareness AI for visible enemies in exploration mode.
 * Pure TypeScript (no Babylon dependency) so patrol routes, vision cones, LoS occlusion,
 * and hearing checks can be deterministically unit-tested.
 */
export class WorldEnemyAI {
	private enemies: InternalEnemy[] = [];

	constructor(private entries: EncounterUnitEntry[]) {
		this.reset();
	}

	reset(): void {
		this.enemies = this.entries.map(entry => {
			const facing = normalize(entry.patrol.facing);
			return {
				entry,
				position: { ...entry.position },
				facing: { ...facing },
				baseFacing: { ...facing },
				state: entry.patrol.waypoints.length > 1 ? 'patrol' : 'guard',
				waypointIndex: 0,
				pauseTimer: 0,
				pauseElapsed: 0,
				awareness: 0,
				path: [],
				pathSegment: 1,
				detectedTargetId: null,
				moving: false,
			};
		});
	}

	getPositionsMap(): Record<string, Point> {
		const map: Record<string, Point> = {};
		for (const e of this.enemies) {
			map[e.entry.id] = { x: e.position.x, z: e.position.z };
		}
		return map;
	}

	getEnemyPosition(id: string): Point | null {
		const found = this.enemies.find(e => e.entry.id === id);
		return found ? { x: found.position.x, z: found.position.z } : null;
	}

	getEnemyIds(): string[] {
		return this.enemies.map(e => e.entry.id);
	}

	getSnapshots(): WorldEnemySnapshot[] {
		return this.enemies.map(e => ({
			id: e.entry.id,
			operatorId: e.entry.operatorId,
			state: e.state,
			position: { x: e.position.x, z: e.position.z },
			facing: { x: e.facing.x, z: e.facing.z },
			awareness: e.awareness,
			visionRange: e.entry.patrol.visionRange,
			visionAngleDeg: e.entry.patrol.visionAngleDeg,
			hearingRange: e.entry.patrol.hearingRange,
			moving: e.moving,
			detectedTargetId: e.detectedTargetId,
		}));
	}

	canPlayerAmbushFrom(attackerPos: Point, enemyId: string, nav: Navigation, maxRange = 9.5): boolean {
		const enemy = this.enemies.find(e => e.entry.id === enemyId);
		if (!enemy) return false;
		return distance(attackerPos, enemy.position) <= maxRange && nav.lineOfSight(attackerPos, enemy.position);
	}

	alertAll(): void {
		for (const e of this.enemies) {
			e.state = 'alert';
			e.moving = false;
			e.awareness = 1;
		}
	}

	update(
		dt: number,
		partyMembers: { id: string; position: Point }[],
		nav: Navigation,
	): WorldAITickResult {
		if (dt <= 0) {
			return {
				enemies: this.getSnapshots(),
				triggeredEncounter: false,
				spottedById: null,
				detectedPartyId: null,
				alertCount: this.enemies.filter(e => e.awareness > 0.1).length,
			};
		}

		let triggeredEncounter = false;
		let spottedById: string | null = null;
		let detectedPartyId: string | null = null;

		for (const enemy of this.enemies) {
			const cfg = enemy.entry.patrol;

			// 1) Awareness detection (hearing + vision cone + real 3D line of sight)
			let spottedMember: { id: string; position: Point; dist: number; instant: boolean } | null = null;
			for (const member of partyMembers) {
				const d = distance(enemy.position, member.position);
				if (d > Math.max(cfg.visionRange, cfg.hearingRange) + 0.01) continue;
				const inHearing = d <= cfg.hearingRange;
				const inCone = !inHearing && inVisionCone(enemy.position, enemy.facing, member.position, cfg.visionRange, cfg.visionAngleDeg);
				if (!inHearing && !inCone) continue;
				if (!nav.lineOfSight(enemy.position, member.position)) continue;
				if (!spottedMember || d < spottedMember.dist) {
					spottedMember = { id: member.id, position: member.position, dist: d, instant: inHearing };
				}
			}

			if (spottedMember) {
				enemy.detectedTargetId = spottedMember.id;
				enemy.facing = normalize({
					x: spottedMember.position.x - enemy.position.x,
					z: spottedMember.position.z - enemy.position.z,
				});
				if (spottedMember.instant) {
					enemy.awareness = 1;
				} else {
					const fillRate = spottedMember.dist < cfg.visionRange * 0.5 ? 2.6 : 1.5;
					enemy.awareness = Math.min(1, enemy.awareness + dt * fillRate);
				}
				enemy.moving = false;
				if (enemy.awareness >= 1) {
					enemy.state = 'alert';
					triggeredEncounter = true;
					if (!spottedById) {
						spottedById = enemy.entry.id;
						detectedPartyId = spottedMember.id;
					}
					// Alert nearby squadmates within 10m
					for (const ally of this.enemies) {
						if (ally !== enemy && distance(ally.position, enemy.position) <= 10) {
							ally.state = 'alert';
							ally.moving = false;
							ally.awareness = Math.max(ally.awareness, 0.85);
						}
					}
				}
				continue;
			}

			enemy.detectedTargetId = null;
			enemy.awareness = Math.max(0, enemy.awareness - dt * 0.65);

			// 2) Patrol / pause / guard movement when not alerted
			if (enemy.state === 'alert') {
				enemy.moving = false;
				continue;
			}

			if (cfg.waypoints.length <= 1) {
				enemy.state = 'guard';
				enemy.moving = false;
				enemy.pauseElapsed += dt;
				enemy.facing = rotatePoint(enemy.baseFacing, Math.sin(enemy.pauseElapsed * 0.9) * 0.25);
				continue;
			}

			if (enemy.state === 'pause') {
				enemy.moving = false;
				enemy.pauseTimer -= dt;
				enemy.pauseElapsed += dt;
				// Subtle sentry scan ±18 deg
				enemy.facing = rotatePoint(enemy.baseFacing, Math.sin(enemy.pauseElapsed * 1.8) * 0.314);
				if (enemy.pauseTimer <= 0) {
					enemy.waypointIndex = (enemy.waypointIndex + 1) % cfg.waypoints.length;
					enemy.state = 'patrol';
					enemy.path = [];
					enemy.pathSegment = 1;
				}
				continue;
			}

			// Patrol movement
			const targetWp = cfg.waypoints[enemy.waypointIndex];
			if (enemy.path.length < 2 || enemy.pathSegment >= enemy.path.length) {
				const built = nav.findPath(enemy.position, targetWp);
				if (!built || built.length < 2) {
					enemy.waypointIndex = (enemy.waypointIndex + 1) % cfg.waypoints.length;
					enemy.state = 'pause';
					enemy.pauseTimer = (cfg.pauseSeconds ?? 2.0) * 0.5;
					enemy.pauseElapsed = 0;
					enemy.moving = false;
					continue;
				}
				enemy.path = built;
				enemy.pathSegment = 1;
			}

			let remaining = (cfg.patrolSpeed ?? 1.6) * dt;
			enemy.moving = true;
			while (remaining > 0 && enemy.pathSegment < enemy.path.length) {
				const next = enemy.path[enemy.pathSegment];
				const d = distance(enemy.position, next);
				if (d > 1e-4) {
					const dir = normalize({ x: next.x - enemy.position.x, z: next.z - enemy.position.z });
					enemy.facing = dir;
					enemy.baseFacing = dir;
				}
				if (d <= remaining + 0.005) {
					enemy.position = { x: next.x, z: next.z };
					remaining -= d;
					enemy.pathSegment++;
				} else {
					enemy.position = {
						x: enemy.position.x + ((next.x - enemy.position.x) / d) * remaining,
						z: enemy.position.z + ((next.z - enemy.position.z) / d) * remaining,
					};
					remaining = 0;
				}
			}

			if (enemy.pathSegment >= enemy.path.length) {
				enemy.moving = false;
				enemy.state = 'pause';
				enemy.pauseTimer = cfg.pauseSeconds ?? 2.0;
				enemy.pauseElapsed = 0;
				enemy.path = [];
			}
		}

		return {
			enemies: this.getSnapshots(),
			triggeredEncounter,
			spottedById,
			detectedPartyId,
			alertCount: this.enemies.filter(e => e.awareness > 0.1).length,
		};
	}
}

/**
 * Computes BG3-style dynamic party formation paths around the leader's heading.
 * Returns an empty map when unchained so companions hold position independently.
 */
export function computeFormationTargets(
	leaderPos: Point,
	leaderHeading: Point,
	followerIds: string[],
	chained: boolean,
	nav: Navigation,
	currentPositions: Record<string, Point>,
	trailFallback?: Point,
): Record<string, Point[]> {
	if (!chained || followerIds.length === 0) return {};
	const forward = normalize(leaderHeading);
	const right: Point = { x: -forward.z, z: forward.x };

	const slotOffsets = [
		{ back: 1.7, side: -1.1 },
		{ back: 1.7, side: 1.1 },
		{ back: 2.8, side: 0 },
	];

	const results: Record<string, Point[]> = {};
	const allIds = [...followerIds];
	followerIds.forEach((id, idx) => {
		const here = currentPositions[id];
		if (!here) return;
		const slot = slotOffsets[idx % slotOffsets.length];
		const ideal: Point = {
			x: leaderPos.x - forward.x * slot.back + right.x * slot.side,
			z: leaderPos.z - forward.z * slot.back + right.z * slot.side,
		};
		const narrow: Point = {
			x: leaderPos.x - forward.x * (slot.back + 0.5) + right.x * (slot.side * 0.45),
			z: leaderPos.z - forward.z * (slot.back + 0.5) + right.z * (slot.side * 0.45),
		};
		const behind: Point = {
			x: leaderPos.x - forward.x * (1.8 + idx * 1.1),
			z: leaderPos.z - forward.z * (1.8 + idx * 1.1),
		};
		if (distance(here, ideal) < 0.6) return;

		const blockers = [
			{ x: leaderPos.x, z: leaderPos.z, radius: 0.45 },
			...allIds.filter(other => other !== id && currentPositions[other]).map(other => ({
				x: currentPositions[other].x,
				z: currentPositions[other].z,
				radius: 0.45,
			})),
		];
		const candidates: Point[] = [ideal, narrow, behind];
		if (trailFallback) candidates.push(trailFallback);
		for (const cand of candidates) {
			if (!nav.isWalkable(cand)) continue;
			const path = nav.findPath(here, cand, blockers);
			if (path && path.length >= 2) {
				results[id] = path;
				break;
			}
		}
	});
	return results;
}
