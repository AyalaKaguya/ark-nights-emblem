import type { ActorRenderer } from '../actors';
import { computeFormationTargets, type WorldEnemyAI } from '../ai/exploration-ai';
import type { CameraController } from '../camera';
import type { LevelManifest } from '../data/types';
import { distance, type Point } from '../shared';
import type { SourceHotelWorld } from '../world/source-map';

export interface MovementJob {
	path: Point[];
	segment: number;
	speed: number;
	blockedTime?: number;
	resolve: (arrived: boolean) => void;
}

export interface ExplorationContext {
	level: LevelManifest;
	partyIds: readonly string[];
	world: SourceHotelWorld;
	worldEnemies: () => WorldEnemyAI;
	actors: ActorRenderer;
	cameraControl: CameraController;
	movementJobs: Map<string, MovementJob>;
	getMode: () => string;
	isPaused: () => boolean;
	getSelected: () => string;
	isCleared: () => boolean;
	beginEncounter: () => void;
	showPath: (path: Point[], valid?: boolean) => void;
	clearPreview: () => void;
	notify: (reason: string) => void;
	walk: (id: string, path: Point[], speed?: number) => Promise<boolean>;
	stopMovements: () => void;
	renderUI: () => void;
}

/** Handles real-time sandbox exploration movement, BG3 dynamic party formation, and organic enemy engagement. */
export class ExplorationController {
	activeNavigation = 0;
	partyChained = true;
	followTrail: Point[] = [];
	private followTick = 0;
	private leaderHeading: Point = { x: 0, z: -1 };

	constructor(private ctx: ExplorationContext) {}

	setChained(chained: boolean): void {
		this.partyChained = chained;
		if (!chained) {
			const selected = this.ctx.getSelected();
			for (const id of this.ctx.partyIds) {
				if (id === selected) continue;
				const job = this.ctx.movementJobs.get(id);
				if (job) {
					job.resolve(false);
					this.ctx.movementJobs.delete(id);
					this.ctx.actors.setAnimation(id, 'idle');
				}
			}
		}
		this.ctx.renderUI();
	}

	toggleChained(): void {
		this.setChained(!this.partyChained);
	}

	resetTrail(leaderId: string): void {
		this.followTrail.length = 0;
		this.followTrail.push(this.ctx.actors.getPosition(leaderId));
	}

	cancelNavigation(): void {
		this.activeNavigation++;
		this.ctx.stopMovements();
		this.ctx.clearPreview();
	}

	async moveTo(to: Point): Promise<boolean> {
		if (this.ctx.getMode() !== 'exploring' || this.ctx.isPaused()) return false;
		const selected = this.ctx.getSelected();
		const here = this.ctx.actors.getPosition(selected);
		const path = this.ctx.world.navigation.findPath(here, to);
		if (!path) {
			this.ctx.notify('此处不可达，请选择可通行的地面。');
			return false;
		}
		const token = ++this.activeNavigation;
		this.ctx.cameraControl.follow(true);
		this.resetTrail(selected);
		const next = path[1] ?? to;
		const d = distance(here, next);
		if (d > 0.05) this.leaderHeading = { x: (next.x - here.x) / d, z: (next.z - here.z) / d };
		this.ctx.showPath(path);
		const arrived = await this.ctx.walk(selected, path);
		if (token === this.activeNavigation && this.ctx.getMode() === 'exploring') this.ctx.clearPreview();
		return arrived && token === this.activeNavigation;
	}

	followLeader(dt: number): void {
		if (!this.partyChained || this.ctx.getMode() !== 'exploring') return;
		this.followTick += dt;
		const selected = this.ctx.getSelected();
		const leader = this.ctx.actors.getPosition(selected);
		const lastTrail = this.followTrail[this.followTrail.length - 1];
		if (!lastTrail || distance(lastTrail, leader) > 0.35) {
			if (lastTrail && distance(lastTrail, leader) > 0.15) {
				const d = distance(lastTrail, leader);
				this.leaderHeading = { x: (leader.x - lastTrail.x) / d, z: (leader.z - lastTrail.z) / d };
			}
			this.followTrail.push({ ...leader });
		}
		while (this.followTrail.length > 150) this.followTrail.shift();
		if (this.followTick < 0.45) return;
		this.followTick = 0;

		const followers = this.ctx.partyIds.filter(id => id !== selected);
		const currentPositions: Record<string, Point> = {};
		for (const id of this.ctx.partyIds) currentPositions[id] = this.ctx.actors.getPosition(id);
		const trailFallback = this.followTrail.length >= 3 ? this.followTrail[Math.max(0, this.followTrail.length - 4)] : undefined;

		const routes = computeFormationTargets(
			leader,
			this.leaderHeading,
			followers,
			this.partyChained,
			this.ctx.world.navigation,
			currentPositions,
			trailFallback,
		);
		for (const [id, path] of Object.entries(routes)) {
			void this.ctx.walk(id, path, 5.7);
		}
	}

	async approachAndAmbush(enemyId: string): Promise<void> {
		if (this.ctx.getMode() !== 'exploring' || this.ctx.isPaused() || this.ctx.isCleared()) return;
		const selected = this.ctx.getSelected();
		const leaderPos = this.ctx.actors.getPosition(selected);
		const worldEnemies = this.ctx.worldEnemies();
		if (worldEnemies.canPlayerAmbushFrom(leaderPos, enemyId, this.ctx.world.navigation)) {
			this.ctx.beginEncounter();
			return;
		}
		const targetPos = worldEnemies.getEnemyPosition(enemyId);
		if (!targetPos) return;
		const d = Math.max(0.001, distance(leaderPos, targetPos));
		const ux = (targetPos.x - leaderPos.x) / d;
		const uz = (targetPos.z - leaderPos.z) / d;
		const approachCandidates: Point[] = [
			targetPos,
			{ x: targetPos.x - ux * 2.5, z: targetPos.z - uz * 2.5 },
			{ x: this.ctx.level.encounter.trigger.x, z: this.ctx.level.encounter.trigger.z },
		];
		const dest = approachCandidates.find(p => this.ctx.world.navigation.isWalkable(p) && Boolean(this.ctx.world.navigation.findPath(leaderPos, p)));
		if (!dest) {
			this.ctx.notify('暂时无法接近该目标。');
			return;
		}
		const arrived = await this.moveTo(dest);
		if (arrived && this.ctx.getMode() === 'exploring' && !this.ctx.isCleared()
			&& worldEnemies.canPlayerAmbushFrom(this.ctx.actors.getPosition(this.ctx.getSelected()), enemyId, this.ctx.world.navigation)) {
			this.ctx.beginEncounter();
		}
	}

	async engageNearestEnemy(): Promise<void> {
		if (this.ctx.getMode() !== 'exploring' || this.ctx.isPaused() || this.ctx.isCleared()) return;
		const selected = this.ctx.getSelected();
		const leaderPos = this.ctx.actors.getPosition(selected);
		const enemies = this.ctx.worldEnemies().getSnapshots();
		if (!enemies.length) return;
		enemies.sort((a, b) => distance(leaderPos, a.position) - distance(leaderPos, b.position));
		const nearest = enemies[0];
		// Move directly toward the courtyard engagement lane / nearest patrolling enemy so awareness triggers cleanly.
		const triggerCenter = { x: this.ctx.level.encounter.trigger.x, z: this.ctx.level.encounter.trigger.z };
		const target = this.ctx.world.navigation.findPath(leaderPos, nearest.position) ? nearest.position : triggerCenter;
		const arrived = await this.moveTo(target);
		if (arrived && this.ctx.getMode() === 'exploring' && !this.ctx.isCleared()) {
			this.ctx.beginEncounter();
		}
	}
}
