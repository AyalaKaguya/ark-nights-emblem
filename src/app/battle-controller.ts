import type { ActorRenderer, ActorRole } from '../actors';
import { SquadBlackboard, type AIDecisionTrace } from '../ai/blackboard';
import { planUnitTurn } from '../ai/planner';
import { getSkillDef, getStatusDef } from '../data/catalog';
import { currentUnit, type BattleEvent, type BattleRules, type BattleState, type Command, type Unit } from '../rules';
import { effectiveMaxHp } from '../rules/effects';
import type { Point } from '../shared';
import type { VfxManager } from '../vfx';

export interface BattleContext {
	actors: ActorRenderer;
	vfx: VfxManager;
	rules: () => BattleRules;
	getBattle: () => BattleState | null;
	setBattle: (next: BattleState | null) => void;
	getMode: () => string;
	getPlayEpoch: () => number;
	isPaused: () => boolean;
	getActionSpeed: () => number;
	sendFlow: (event: { type: string }) => void;
	setSelected: (id: string) => void;
	setIntent: (intent: 'move' | 'attack' | 'skill', skillId?: string | null) => void;
	showPath: (path: Point[], valid?: boolean) => void;
	clearPreview: () => void;
	notify: (reason: string) => void;
	walk: (id: string, path: Point[], speed?: number) => Promise<boolean>;
	renderUI: () => void;
	onPartyPersisted?: (units: Unit[]) => void;
}

export function actorRoleFor(u: Unit): ActorRole {
	return u.team === 'party' ? (u.id as ActorRole) : (u.role as ActorRole);
}

/** Coordinates rules execution, presentation choreography (Spine + VFX + floating numbers), and BG3 tactical AI. */
export class BattleController {
	aiRunning = false;
	private blackboard = new SquadBlackboard();

	constructor(private ctx: BattleContext) {}

	resetBlackboard(): void {
		this.blackboard.reset();
	}

	getAITraces(): AIDecisionTrace[] {
		return this.blackboard.getTraces();
	}

	syncActors(): void {
		const battle = this.ctx.getBattle();
		if (!battle) return;
		for (const u of battle.units) {
			this.ctx.actors.setPosition(u.id, u.position);
			this.ctx.actors.setHp(u.id, u.hp, effectiveMaxHp(u));
			if (u.hp <= 0) this.ctx.actors.setAnimation(u.id, 'death');
			const activeDebuff = u.statuses.find(s => getStatusDef(s.id)?.isDebuff);
			if (activeDebuff) this.ctx.actors.setStatusTint(u.id, getStatusDef(activeDebuff.id)?.color ?? null);
			else if (u.guarding) this.ctx.actors.setStatusTint(u.id, '#9adcc6');
			else this.ctx.actors.setStatusTint(u.id, null);
		}
	}

	async execute(command: Command): Promise<boolean> {
		const battle = this.ctx.getBattle();
		if (!battle || this.ctx.getMode() !== 'battle' || this.ctx.isPaused()) return false;
		const result = this.ctx.rules().applyCommand(battle, command);
		if (!result.ok) {
			this.ctx.notify(result.reason ?? '该指令无法执行');
			return false;
		}
		const epoch = this.ctx.getPlayEpoch();
		this.ctx.setBattle(result.state);
		this.ctx.sendFlow({ type: 'PLAY' });
		this.ctx.clearPreview();
		this.ctx.renderUI();
		await this.animateEvents(result.events);
		if (epoch !== this.ctx.getPlayEpoch()) return false;
		this.ctx.sendFlow({ type: 'DONE' });
		const latest = this.ctx.getBattle();
		if (latest?.outcome) {
			this.ctx.onPartyPersisted?.(latest.units.filter(u => u.team === 'party'));
			this.ctx.sendFlow({ type: latest.outcome === 'victory' ? 'VICTORY' : 'DEFEAT' });
			this.ctx.renderUI();
			return true;
		}
		const active = latest ? currentUnit(latest) : null;
		if (active?.team === 'party') this.ctx.setSelected(active.id);
		this.ctx.setIntent('move', null);
		this.syncActors();
		this.ctx.renderUI();
		if (active?.team === 'enemy' && !this.aiRunning) void this.runEnemyTurns();
		return true;
	}

	async animateEvents(events: BattleEvent[]): Promise<void> {
		const speed = this.ctx.getActionSpeed();
		const instant = speed === 99;
		for (const e of events) {
			if (e.type === 'move' && e.unitId && e.path) {
				this.ctx.showPath(e.path);
				await this.ctx.walk(e.unitId, e.path, instant ? 10000 : 5.5 * speed);
				this.ctx.clearPreview();
			} else if (e.type === 'attack' || e.type === 'skill' || e.type === 'opportunity') {
				if (e.unitId) {
					this.ctx.actors.setAnimation(e.unitId, e.type === 'skill' ? 'skill' : 'attack');
					const from = this.ctx.actors.getPosition(e.unitId);
					const to = e.targetId ? this.ctx.actors.getPosition(e.targetId) : e.point;
					if (to) {
						this.ctx.actors.setFacing(e.unitId, { x: to.x - from.x, z: to.z - from.z });
						if (e.type === 'skill') {
							const skillDef = e.skillId ? getSkillDef(e.skillId) : undefined;
							if (skillDef?.id === 'hoshiguma_guard' || skillDef?.id === 'enemy_shield_guard') {
								this.ctx.vfx.spawnGuardAura(from);
							} else if (skillDef?.id === 'ansel_heal' || skillDef?.id === 'ansel_cleanse') {
								this.ctx.vfx.spawnHealBurst(to);
							} else if (skillDef?.id === 'enemy_flank_strike') {
								this.ctx.vfx.spawnSlash(from, to, '#ff7d52');
							} else if (skillDef?.id === 'enemy_snipe_shot') {
								this.ctx.vfx.spawnProjectile(from, to, '#ffd89a', 'bolt');
							} else if (skillDef?.id === 'enemy_originium_bolt') {
								this.ctx.vfx.spawnArtsBurst(e.point ?? to, skillDef.radius || 2.5, '#ff6d4a');
							} else if (skillDef?.radius && skillDef.radius > 0) {
								this.ctx.vfx.spawnArtsBurst(e.point ?? to, skillDef.radius, skillDef.id === 'hoshiguma_thorns' ? '#ffae66' : '#a892ff');
							} else {
								this.ctx.vfx.spawnProjectile(from, to, '#b992ff', 'arts');
							}
						} else {
							const actorUnit = this.ctx.getBattle()?.units.find(u => u.id === e.unitId);
							if (actorUnit && actorUnit.range > 3) {
								this.ctx.vfx.spawnProjectile(from, to, actorUnit.damageType === 'arts' ? '#a892ff' : '#ffd89a', actorUnit.damageType === 'arts' ? 'arts' : 'bolt');
							} else {
								this.ctx.vfx.spawnSlash(from, to, e.type === 'opportunity' ? '#ff8b70' : '#ffe0a3');
							}
						}
					}
					if (e.type === 'opportunity') this.ctx.vfx.spawnFloatingText(from, '机会攻击', 'status');
				}
				if (!instant) await new Promise(resolve => setTimeout(resolve, 180 / speed));
			} else if (e.type === 'damage' || e.type === 'dot') {
				if (e.targetId) {
					const pos = this.ctx.actors.getPosition(e.targetId);
					this.ctx.vfx.spawnHitSparks(pos, e.damageType === 'arts' ? '#b48bff' : '#ffad6a');
					if (e.amount !== undefined) {
						this.ctx.vfx.spawnFloatingText(pos, `-${e.amount}`, e.damageType === 'arts' ? 'arts' : 'physical');
					}
					this.ctx.actors.setAnimation(e.targetId, 'hurt');
				}
			} else if (e.type === 'heal' || e.type === 'hot') {
				if (e.targetId) {
					const pos = this.ctx.actors.getPosition(e.targetId);
					this.ctx.vfx.spawnHealBurst(pos);
					if (e.amount !== undefined) this.ctx.vfx.spawnFloatingText(pos, `+${e.amount}`, 'heal');
				}
			} else if (e.type === 'sp') {
				if (e.targetId && e.amount !== undefined) {
					this.ctx.vfx.spawnFloatingText(this.ctx.actors.getPosition(e.targetId), `+${e.amount} SP`, 'sp');
				}
			} else if (e.type === 'status' || e.type === 'cleanse') {
				if (e.targetId) {
					const label = e.type === 'cleanse' ? '净化' : (e.statusId ? getStatusDef(e.statusId)?.name ?? e.statusId : '');
					if (label) this.ctx.vfx.spawnFloatingText(this.ctx.actors.getPosition(e.targetId), label, 'status');
				}
			} else if (e.type === 'death' && e.unitId) {
				this.ctx.actors.setAnimation(e.unitId, 'death');
			}
		}
		if (!instant && events.some(e => e.type !== 'endTurn' && e.type !== 'turn')) {
			await new Promise(resolve => setTimeout(resolve, 240 / speed));
		}
		this.syncActors();
		const latest = this.ctx.getBattle();
		if (latest) {
			for (const u of latest.units) {
				if (u.hp > 0) this.ctx.actors.setAnimation(u.id, 'idle');
			}
		}
	}

	async runEnemyTurns(): Promise<void> {
		if (this.aiRunning) return;
		this.aiRunning = true;
		try {
			let safety = 0;
			while (this.ctx.getMode() === 'battle' && safety++ < 50) {
				const battle = this.ctx.getBattle();
				const active = battle ? currentUnit(battle) : null;
				if (!battle || active?.team !== 'enemy') break;
				const speed = this.ctx.getActionSpeed();
				await new Promise(resolve => setTimeout(resolve, speed === 99 ? 0 : 300 / speed));
				if (this.ctx.getMode() !== 'battle') break;
				if (this.ctx.isPaused()) {
					safety--;
					continue;
				}
				const currentBattle = this.ctx.getBattle();
				if (!currentBattle) break;
				const planned = planUnitTurn(currentBattle, this.ctx.rules(), this.blackboard);
				if (!planned) break;
				if (!await this.execute(planned.command)) {
					const fallback = currentUnit(this.ctx.getBattle() ?? currentBattle);
					if (fallback) await this.execute({ type: 'endTurn', unitId: fallback.id });
				}
			}
		} finally {
			this.aiRunning = false;
		}
	}
}
