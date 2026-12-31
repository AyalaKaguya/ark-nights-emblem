import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { Engine } from '@babylonjs/core/Engines/engine';
import { PointerEventTypes } from '@babylonjs/core/Events/pointerEvents';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { Scene } from '@babylonjs/core/scene';
import '@babylonjs/core/Culling/ray';
import { ActorRenderer, type ActorRole } from '../actors';
import { WorldEnemyAI } from '../ai/exploration-ai';
import { VisionConeOverlay } from '../ai/vision-cone-mesh';
import { CameraController } from '../camera';
import { getEquipmentDef, getItemDef, getOperatorDef, getSkillDef, PARTY_OPERATOR_IDS } from '../data/catalog';
import { HOTEL_LEVEL } from '../data/levels/hotel';
import type { EquipmentSlot, GraphicsSettings, Point, QualityPreset } from '../data/types';
import { createGameFlow } from '../flow';
import { QUALITY_PRESETS } from '../rendering/hd2d-lens';
import { HD2DPipeline } from '../rendering/hd2d-pipeline';
import {
	createBattle,
	createBattleRules,
	currentUnit,
	type BattleRules,
	type BattleState,
	type Command,
	type PartyOverride,
	type Unit,
} from '../rules';
import { effectiveMaxHp, equipInSlot, unequipSlot } from '../rules/effects';
import {
	deleteSlot,
	deserializeSave,
	listSlots,
	loadGraphicsSettings,
	loadSlot,
	saveGraphicsSettings,
	saveSlot,
	serializeSave,
	type SaveGameV2,
} from '../save/storage';
import { distance, inRect } from '../shared';
import { DevPlacementTool } from '../tools/dev-placement';
import { updateMinimap as refreshMinimap } from '../ui/minimap';
import { VfxManager } from '../vfx';
import { SourceHotelWorld } from '../world/source-map';
import { actorRoleFor, BattleController } from './battle-controller';
import { ExplorationController, type MovementJob } from './exploration-controller';
import { GameStore, type HotbarTab, type ModalKind } from './store';

export class GameSession {
	readonly store: GameStore;
	readonly partyIds = [...PARTY_OPERATOR_IDS];
	private readonly level = HOTEL_LEVEL;
	private readonly flow = createGameFlow();
	private readonly movementJobs = new Map<string, MovementJob>();

	private canvas: HTMLCanvasElement;
	private engine!: Engine;
	private scene!: Scene;
	private camera!: ArcRotateCamera;
	private cameraControl!: CameraController;
	private hd2d!: HD2DPipeline;
	private world!: SourceHotelWorld;
	private actors!: ActorRenderer;
	private vfx!: VfxManager;
	private rules!: BattleRules;
	private worldEnemies!: WorldEnemyAI;
	private visionCones!: VisionConeOverlay;
	private exploration!: ExplorationController;
	private battleCtrl!: BattleController;
	private devEditor?: DevPlacementTool;

	private battle: BattleState | null = null;
	private checkpoint: BattleState | null = null;
	private selected = 'amiya';
	private selectedSkillId: string | null = null;
	private selectedItemId: string | null = null;
	private intent: 'move' | 'attack' | 'skill' | 'item' = 'move';
	private cleared = false;
	private enemyAlertCount = 0;
	private help = false;
	private activeModal: ModalKind = null;
	private hotbarTab: HotbarTab = 'common';
	private mapZoom = 2;
	private actionSpeed = 1;
	private playEpoch = 0;
	private partyEquipment: Record<string, string[]> = { amiya: [], hoshiguma: [], ansel: [] };
	private partyInventory: Record<string, Record<string, number>> = {};
	private partyVitals: Record<string, { hp: number; sp: number }> = {};
	private graphics: GraphicsSettings;
	private saveMessage = '';

	private invalidTimer?: ReturnType<typeof setTimeout>;
	private pathLine: LinesMesh | null = null;
	private targetRing!: Mesh;
	private areaRing!: Mesh;
	private rangeRing!: Mesh;
	private minimapTick = 0;
	private lastHover = 0;

	constructor(canvas: HTMLCanvasElement) {
		this.canvas = canvas;
		this.graphics = loadGraphicsSettings();
		const initialParty = this.buildExplorationParty();
		for (const u of initialParty) this.partyInventory[u.id] = { ...u.inventory };
		this.store = new GameStore({
			party: initialParty,
			graphics: this.graphics,
			saveSlots: listSlots(),
			partyEquipment: { ...this.partyEquipment },
			partyInventory: structuredClone(this.partyInventory),
		});
		window.addEventListener('keydown', this.handleKeyDown);
		window.addEventListener('resize', this.handleResize);
		canvas.addEventListener('contextmenu', e => e.preventDefault());
	}

	private mode = (): string => String(this.flow.getSnapshot().value);
	private isBattle = (): boolean => this.mode() === 'battle' || this.mode() === 'presenting';
	private active = (): Unit | null => (this.battle ? currentUnit(this.battle) : null);
	private unit = (id: string): Unit | undefined => this.battle?.units.find(u => u.id === id);
	private isUiBlocking = (): boolean => this.help || this.activeModal !== null || Boolean(this.devEditor?.active);

	private notify = (_reason: string): void => {
		this.canvas.classList.add('invalid-action');
		if (this.invalidTimer) clearTimeout(this.invalidTimer);
		this.invalidTimer = setTimeout(() => this.canvas.classList.remove('invalid-action'), 300);
	};

	private partyOverrides(): Record<string, PartyOverride> {
		const overrides: Record<string, PartyOverride> = {};
		for (const id of this.partyIds) {
			overrides[id] = {
				...this.partyVitals[id],
				equipmentIds: [...(this.partyEquipment[id] ?? [])],
				inventory: this.partyInventory[id] ? { ...this.partyInventory[id] } : undefined,
			};
		}
		return overrides;
	}

	private buildExplorationParty(): Unit[] {
		return createBattle(this.level.partySpawns, { partyOverrides: this.partyOverrides() }).units.filter(u => u.team === 'party');
	}

	private focusPoint = (): Point => {
		if (!this.actors) return this.level.partySpawns[0];
		return this.actors.getPosition(this.isBattle() ? this.active()?.id ?? this.selected : this.selected);
	};

	private spawnWorldEnemies(): void {
		if (!this.actors || !this.worldEnemies || !this.visionCones) return;
		this.worldEnemies.reset();
		this.enemyAlertCount = 0;
		for (const entry of this.level.encounter.enemies) {
			const def = getOperatorDef(entry.operatorId);
			if (!def) continue;
			this.actors.add(entry.id, def.role as ActorRole, entry.position, 'enemy');
			this.actors.setHp(entry.id, def.maxHp, def.maxHp);
			this.actors.setFacing(entry.id, entry.patrol.facing);
			this.actors.setGroundHeight(entry.id, this.world.heightAt(entry.position));
			this.actors.setAnimation(entry.id, 'idle');
			this.actors.setStatusTint(entry.id, null);
		}
		this.visionCones.setVisible(true);
		this.visionCones.update(this.worldEnemies.getSnapshots());
	}

	private removeWorldEnemies(): void {
		if (!this.actors || !this.worldEnemies) return;
		for (const id of this.worldEnemies.getEnemyIds()) {
			this.actors.remove(id);
		}
		this.visionCones?.setVisible(false);
		this.visionCones?.clear();
		this.enemyAlertCount = 0;
	}

	private respawnWorldEncounter(): void {
		this.cleared = false;
		this.spawnWorldEnemies();
		this.renderUI();
	}

	renderUI = (): void => {
		const party = this.battle?.units.filter(u => u.team === 'party') ?? this.buildExplorationParty();
		this.store.setState({
			mode: this.mode(),
			battle: this.battle,
			party,
			active: this.active(),
			selected: this.selected,
			selectedSkillId: this.selectedSkillId,
			selectedItemId: this.selectedItemId,
			intent: this.intent,
			cleared: this.cleared,
			partyChained: this.exploration?.partyChained ?? true,
			enemyAlertCount: this.enemyAlertCount,
			paused: this.help,
			activeModal: this.activeModal,
			speed: this.actionSpeed,
			tab: this.hotbarTab,
			canRetry: Boolean(this.checkpoint),
			graphics: { ...this.graphics },
			saveSlots: listSlots(),
			saveMessage: this.saveMessage,
			partyEquipment: {
				amiya: [...(this.partyEquipment.amiya ?? [])],
				hoshiguma: [...(this.partyEquipment.hoshiguma ?? [])],
				ansel: [...(this.partyEquipment.ansel ?? [])],
			},
			partyInventory: structuredClone(this.partyInventory),
			editor: this.devEditor
				? {
					selectedId: this.devEditor.selectedId,
					active: this.devEditor.active,
					hoverPoint: this.store.getState().editor.hoverPoint,
					exportedJson: this.devEditor.exportJson(),
					markers: this.devEditor.markers.map(m => ({ ...m })),
				}
				: this.store.getState().editor,
		});
		this.updateMinimap();
	};

	updateMinimap = (): void => {
		if (!this.actors || !this.camera) return;
		let units: { id: string; team: 'party' | 'enemy'; selected: boolean; point: Point }[];
		if (this.battle && this.isBattle()) {
			units = this.battle.units.filter(u => u.hp > 0).map(u => ({
				id: u.id,
				team: u.team,
				selected: u.id === this.selected,
				point: this.actors.getPosition(u.id),
			}));
		} else {
			units = this.partyIds.map(id => ({
				id,
				team: 'party' as const,
				selected: id === this.selected,
				point: this.actors.getPosition(id),
			}));
			if (!this.cleared && this.worldEnemies) {
				for (const enemy of this.worldEnemies.getSnapshots()) {
					units.push({
						id: enemy.id,
						team: 'enemy' as const,
						selected: false,
						point: enemy.position,
					});
				}
			}
		}
		refreshMinimap({ positions: units, focus: this.focusPoint(), zoom: this.mapZoom, heading: this.camera.alpha });
	};

	private clearPreview = (): void => {
		this.pathLine?.dispose();
		this.pathLine = null;
		if (this.targetRing) this.targetRing.setEnabled(false);
		if (this.areaRing) this.areaRing.setEnabled(false);
	};

	private showPath = (path: Point[], valid = true): void => {
		this.pathLine?.dispose();
		this.pathLine = MeshBuilder.CreateLines('approved-path', {
			points: path.map(p => new Vector3(p.x, this.world.heightAt(p) + 0.18, p.z)),
		}, this.scene);
		this.pathLine.color = Color3.FromHexString(valid ? '#e8d2a0' : '#ed8f7b');
		this.pathLine.isPickable = false;
		const last = path[path.length - 1];
		this.targetRing.position.set(last.x, this.world.heightAt(last) + 0.13, last.z);
		this.targetRing.setEnabled(true);
		this.targetRing.scaling.setAll(1);
	};

	private stopMovements = (): void => {
		for (const [id, job] of this.movementJobs) {
			job.resolve(false);
			this.actors.setAnimation(id, 'idle');
		}
		this.movementJobs.clear();
	};

	private walk = (id: string, path: Point[], speed = 5): Promise<boolean> => {
		const old = this.movementJobs.get(id);
		if (old) old.resolve(false);
		if (path.length < 2) return Promise.resolve(true);
		return new Promise(resolve => {
			this.movementJobs.set(id, { path, segment: 1, speed, resolve });
			this.actors.setAnimation(id, 'move');
		});
	};

	private beginEncounter = async (): Promise<void> => {
		if (this.mode() !== 'exploring' || this.cleared) return;
		this.exploration.activeNavigation++;
		this.stopMovements();
		this.clearPreview();
		this.visionCones.setVisible(false);
		this.worldEnemies.alertAll();
		this.enemyAlertCount = 0;

		const liveEnemyPositions = this.worldEnemies.getPositionsMap();
		const epoch = this.playEpoch;
		this.flow.send({ type: 'ENCOUNTER' });
		this.renderUI();

		const occupied: Point[] = Object.values(liveEnemyPositions).map(p => ({ ...p }));
		for (const id of this.partyIds) {
			const here = this.actors.getPosition(id);
			if (!occupied.some(p => distance(p, here) < 0.94)) {
				occupied.push(here);
				continue;
			}
			const candidates = [1, 1.5, 2, 2.5].flatMap(radius =>
				Array.from({ length: 12 }, (_, i) => ({ x: here.x + Math.cos(i * Math.PI / 6) * radius, z: here.z + Math.sin(i * Math.PI / 6) * radius })),
			);
			const target = candidates.find(p =>
				this.world.navigation.isWalkable(p)
				&& occupied.every(q => distance(p, q) >= 0.94)
				&& Boolean(this.world.navigation.findPath(here, p)),
			);
			if (target) {
				await this.walk(id, this.world.navigation.findPath(here, target)!, 4);
				if (epoch !== this.playEpoch) return;
				occupied.push(this.actors.getPosition(id));
			} else {
				occupied.push(here);
			}
		}
		if (epoch !== this.playEpoch) return;

		this.battle = createBattle(
			this.partyIds.map(id => this.actors.getPosition(id)),
			{ partyOverrides: this.partyOverrides(), enemyPositions: liveEnemyPositions },
		);
		this.checkpoint = structuredClone(this.battle);
		this.battleCtrl.resetBlackboard();

		// Ensure all enemy actors are present (reuse seamlessly from exploration patrol actors).
		for (const u of this.battle.units.filter(u => u.team === 'enemy')) {
			this.actors.add(u.id, u.role as ActorRole, u.position, 'enemy');
			this.actors.setAnimation(u.id, 'idle');
		}
		this.selected = 'amiya';
		this.intent = 'move';
		this.selectedSkillId = null;
		this.selectedItemId = null;
		this.hotbarTab = 'common';
		this.flow.send({ type: 'FORMATION_READY' });
		this.cameraControl.setMode('battle');
		this.battleCtrl.syncActors();
		for (const who of this.partyIds) this.actors.setSelected(who, who === this.selected);
		this.renderUI();
	};

	private resetEncounter(): void {
		if (!this.checkpoint) return;
		this.playEpoch++;
		this.stopMovements();
		this.visionCones.setVisible(false);
		this.battle = structuredClone(this.checkpoint);
		this.battleCtrl.resetBlackboard();
		this.cleared = false;
		for (const u of this.battle.units) {
			this.actors.add(u.id, actorRoleFor(u), u.position, u.team);
		}
		this.selected = 'amiya';
		this.intent = 'move';
		this.selectedSkillId = null;
		this.selectedItemId = null;
		this.hotbarTab = 'common';
		this.flow.send({ type: 'TITLE' });
		this.flow.send({ type: 'START' });
		this.flow.send({ type: 'ENCOUNTER' });
		this.flow.send({ type: 'FORMATION_READY' });
		this.battleCtrl.syncActors();
		for (const who of this.partyIds) this.actors.setSelected(who, who === this.selected);
		this.renderUI();
	}

	private continueExploration(): void {
		if (!this.battle) return;
		this.cleared = true;
		for (const u of this.battle.units.filter(u => u.team === 'party')) {
			this.partyInventory[u.id] = { ...u.inventory };
			this.partyEquipment[u.id] = [...u.equipmentIds];
		}
		for (const u of this.battle.units.filter(u => u.team === 'enemy')) this.actors.remove(u.id);
		this.visionCones.setVisible(false);
		this.visionCones.clear();
		const positions = this.partyIds.map((id, i) => {
			const here = this.actors.getPosition(id);
			if (this.world.navigation.isWalkable(here) && this.battle!.units.find(u => u.id === id)!.hp > 0) return here;
			return { x: this.level.continueFallbackBase.x + i * 1.5, z: this.level.continueFallbackBase.z };
		});
		this.partyVitals = {};
		const rested = this.buildExplorationParty();
		this.battle = null;
		this.partyIds.forEach((id, i) => {
			this.actors.setPosition(id, positions[i]);
			const u = rested.find(item => item.id === id)!;
			this.actors.setHp(id, u.hp, effectiveMaxHp(u));
			this.actors.setAnimation(id, 'idle');
			this.actors.setStatusTint(id, null);
		});
		this.selected = 'amiya';
		this.exploration.resetTrail('amiya');
		this.flow.send({ type: 'CONTINUE' });
		this.cameraControl.setMode('explore');
		this.renderUI();
	}

	selectUnit = (id: string): void => {
		if (this.isBattle()) {
			const active = this.active();
			if (this.intent === 'item' && this.mode() === 'battle' && active?.team === 'party' && this.selectedItemId) {
				void this.battleCtrl.execute({ type: 'item', unitId: active.id, itemId: this.selectedItemId, targetId: id });
				return;
			}
			if (this.intent === 'skill' && active?.team === 'party') {
				const skillId = this.selectedSkillId ?? active.skillIds[0];
				const skill = skillId ? getSkillDef(skillId) : undefined;
				if (skill?.targetMode === 'single_ally' && this.unit(id)?.team === 'party') {
					void this.battleCtrl.execute({ type: 'skill', unitId: active.id, skillId: skill.id, targetId: id });
					return;
				}
			}
			const target = this.unit(id);
			if (target?.team === 'enemy') {
				if (this.mode() !== 'battle' || active?.team !== 'party') return;
				if (this.intent === 'skill') {
					void this.battleCtrl.execute({ type: 'skill', unitId: active.id, skillId: this.selectedSkillId ?? active.skillIds[0], targetId: id });
				} else {
					void this.battleCtrl.execute({ type: 'attack', unitId: active.id, targetId: id });
				}
				return;
			}
			if (target) {
				this.selected = id;
				this.cameraControl.focus(target.position);
				if (active?.id !== id) this.cameraControl.follow(false);
			}
		} else if (this.mode() === 'exploring') {
			if (!this.partyIds.includes(id as (typeof PARTY_OPERATOR_IDS)[number])) {
				// BG3 style: clicking a patrolling enemy approaches and initiates combat.
				void this.exploration.approachAndAmbush(id);
				return;
			}
			this.exploration.cancelNavigation();
			this.selected = id;
			this.exploration.resetTrail(id);
		}
		for (const who of this.partyIds) this.actors.setSelected(who, who === this.selected);
		this.renderUI();
	};

	setTab = (tab: HotbarTab): void => {
		this.hotbarTab = tab;
		this.renderUI();
	};

	action = (name: string): void => {
		if (name === 'reload') { location.reload(); return; }
		if (name === 'mapZoom' || name === 'mapOut') {
			this.mapZoom = Math.max(2, Math.min(5, this.mapZoom + (name === 'mapZoom' ? 1 : -1)));
			this.updateMinimap();
			return;
		}
		if (name === 'toggleChain') {
			this.exploration.toggleChained();
			return;
		}
		if (name === 'inventory') {
			this.hotbarTab = this.hotbarTab === 'items' ? 'common' : 'items';
			this.renderUI();
			return;
		}
		if (name === 'operator') {
			this.activeModal = this.activeModal === 'operator' ? null : 'operator';
			this.renderUI();
			return;
		}
		if (name === 'graphics') {
			this.activeModal = this.activeModal === 'graphics' ? null : 'graphics';
			this.renderUI();
			return;
		}
		if (name === 'save') {
			this.saveMessage = '';
			this.activeModal = this.activeModal === 'save' ? null : 'save';
			this.renderUI();
			return;
		}
		if (name === 'closeModal') {
			this.activeModal = null;
			this.renderUI();
			return;
		}
		if (name === 'title') {
			this.playEpoch++;
			this.exploration.activeNavigation++;
			this.stopMovements();
			this.visionCones.setVisible(false);
			this.help = false;
			this.activeModal = null;
			this.flow.send({ type: 'TITLE' });
			this.renderUI();
			return;
		}
		if (name === 'help') {
			this.activeModal = null;
			this.help = !this.help;
			this.renderUI();
			if (!this.help && this.mode() === 'battle' && this.active()?.team === 'enemy') void this.battleCtrl.runEnemyTurns();
			return;
		}
		if (name === 'focus') {
			this.cameraControl.focus(this.focusPoint());
			return;
		}
		if (name === 'speed') {
			this.actionSpeed = this.actionSpeed === 1 ? 3 : this.actionSpeed === 3 ? 99 : 1;
			this.renderUI();
			return;
		}
		if (name === 'start') {
			this.playEpoch++;
			this.exploration.activeNavigation++;
			this.stopMovements();
			if (this.battle) for (const u of this.battle.units.filter(u => u.team === 'enemy')) this.actors.remove(u.id);
			this.battle = null;
			this.checkpoint = null;
			this.battleCtrl.resetBlackboard();
			this.cleared = false;
			this.partyVitals = {};
			this.world.setDoorOpen(true);
			this.selected = 'amiya';
			this.selectedSkillId = null;
			this.selectedItemId = null;
			this.exploration.setChained(true);
			this.exploration.followTrail.length = 0;
			const fresh = this.buildExplorationParty();
			this.partyIds.forEach((id, i) => {
				this.actors.setPosition(id, this.level.partySpawns[i]);
				const u = fresh.find(item => item.id === id)!;
				this.actors.setHp(id, u.hp, effectiveMaxHp(u));
				this.actors.setAnimation(id, 'idle');
				this.actors.setStatusTint(id, null);
				this.actors.setSelected(id, id === this.selected);
			});
			this.spawnWorldEnemies();
			this.help = false;
			this.activeModal = null;
			this.hotbarTab = 'common';
			this.flow.send({ type: 'START' });
			this.cameraControl.setMode('explore');
			this.cameraControl.focus(this.focusPoint());
			this.renderUI();
			return;
		}
		if (name === 'next') {
			if (this.cleared) this.respawnWorldEncounter();
			else void this.exploration.engageNearestEnemy();
			return;
		}
		if (name === 'retry' || name === 'replay') {
			this.help = false;
			this.activeModal = null;
			this.hotbarTab = 'common';
			this.cameraControl.setMode('battle');
			this.resetEncounter();
			return;
		}
		if (name === 'continue') {
			this.continueExploration();
			return;
		}
		if (this.mode() !== 'battle' || this.active()?.team !== 'party' || this.isUiBlocking()) return;
		const actor = this.active()!;
		if (name === 'move' || name === 'attack') {
			this.intent = name;
			this.selectedSkillId = null;
			this.selectedItemId = null;
			this.renderUI();
			return;
		}
		if (name === 'skill' || name === 'skill2') {
			const skillId = name === 'skill' ? actor.skillIds[0] : actor.skillIds[1];
			const skill = skillId ? getSkillDef(skillId) : undefined;
			if (!skill) return;
			this.intent = 'skill';
			this.selectedSkillId = skill.id;
			this.selectedItemId = null;
			if (skill.targetMode === 'self' || skill.targetMode === 'self_aoe') {
				void this.battleCtrl.execute({ type: 'skill', unitId: actor.id, skillId: skill.id });
				return;
			}
			this.renderUI();
			return;
		}
		if (name.startsWith('item:')) {
			const itemId = name.slice(5);
			const item = getItemDef(itemId);
			if (!item) return;
			if (item.targetMode === 'self') {
				this.intent = 'move';
				this.selectedItemId = null;
				this.selectedSkillId = null;
				this.clearPreview();
				this.renderUI();
				void this.battleCtrl.execute({ type: 'item', unitId: actor.id, itemId, targetId: actor.id });
			} else {
				this.intent = 'item';
				this.selectedItemId = itemId;
				this.selectedSkillId = null;
				this.clearPreview();
				this.renderUI();
			}
			return;
		}
		if (['dash', 'disengage', 'rally', 'endTurn'].includes(name)) {
			void this.battleCtrl.execute({ type: name as 'dash' | 'disengage' | 'rally' | 'endTurn', unitId: actor.id });
		}
	};

	equipItem = (unitId: string, equipmentId: string): void => {
		if (this.isBattle()) return;
		const eq = getEquipmentDef(equipmentId);
		if (!eq) return;
		this.partyEquipment[unitId] = equipInSlot(this.partyEquipment[unitId] ?? [], eq);
		const fresh = this.buildExplorationParty().find(u => u.id === unitId);
		if (fresh) {
			if (this.partyVitals[unitId]) this.partyVitals[unitId] = { hp: fresh.hp, sp: fresh.sp };
			this.actors.setHp(unitId, fresh.hp, effectiveMaxHp(fresh));
		}
		this.renderUI();
	};

	unequipItem = (unitId: string, slot: EquipmentSlot): void => {
		if (this.isBattle()) return;
		this.partyEquipment[unitId] = unequipSlot(this.partyEquipment[unitId] ?? [], slot);
		const fresh = this.buildExplorationParty().find(u => u.id === unitId);
		if (fresh) {
			if (this.partyVitals[unitId]) this.partyVitals[unitId] = { hp: fresh.hp, sp: fresh.sp };
			this.actors.setHp(unitId, fresh.hp, effectiveMaxHp(fresh));
		}
		this.renderUI();
	};

	updateGraphics = (patch: Partial<GraphicsSettings>): void => {
		const next: GraphicsSettings = patch.preset && patch.preset !== this.graphics.preset
			? { ...QUALITY_PRESETS[patch.preset], ...patch, preset: patch.preset }
			: { ...this.graphics, ...patch };
		this.graphics = next;
		this.hd2d?.applySettings(next);
		this.actors?.setShadowsEnabled(next.shadowsEnabled);
		saveGraphicsSettings(next);
		this.renderUI();
	};

	setPreset = (preset: QualityPreset): void => {
		this.updateGraphics({ ...QUALITY_PRESETS[preset], preset });
	};

	buildCurrentSave(): SaveGameV2 {
		const partyPositions: Record<string, Point> = {};
		const partySource = this.battle?.units.filter(u => u.team === 'party') ?? this.buildExplorationParty();
		const partyLoadouts = partySource.map(u => {
			const pos = this.actors.getPosition(u.id);
			partyPositions[u.id] = { x: Number(pos.x.toFixed(4)), z: Number(pos.z.toFixed(4)) };
			return {
				id: u.id,
				hp: u.hp,
				sp: u.sp,
				equipmentIds: [...(this.partyEquipment[u.id] ?? u.equipmentIds)],
				inventory: { ...u.inventory },
			};
		});
		return {
			version: 2,
			savedAt: new Date().toISOString(),
			levelId: this.level.id,
			flags: {
				cleared: this.cleared,
				partyChained: this.exploration.partyChained,
			},
			selectedUnitId: this.selected,
			partyPositions,
			partyLoadouts,
			graphics: { ...this.graphics },
		};
	}

	saveToSlot = (slot: number): void => {
		const ok = saveSlot(slot, this.buildCurrentSave());
		this.saveMessage = ok ? `已保存至槽位 ${slot}` : '保存失败';
		this.renderUI();
	};

	loadFromSlot = (slot: number): void => {
		const data = loadSlot(slot);
		if (!data) {
			this.saveMessage = `槽位 ${slot} 为空`;
			this.renderUI();
			return;
		}
		this.applySave(data);
		this.saveMessage = `已读取槽位 ${slot}`;
		this.renderUI();
	};

	removeSlot = (slot: number): void => {
		deleteSlot(slot);
		this.saveMessage = `已删除槽位 ${slot}`;
		this.renderUI();
	};

	exportSaveJson = (): string => serializeSave(this.buildCurrentSave());

	importSaveJson = (raw: string): boolean => {
		const parsed = deserializeSave(raw);
		if (!parsed) {
			this.saveMessage = '存档 JSON 格式无效';
			this.renderUI();
			return false;
		}
		this.applySave(parsed);
		this.saveMessage = '已导入存档';
		this.renderUI();
		return true;
	};

	private applySave(data: SaveGameV2): void {
		this.playEpoch++;
		this.exploration.activeNavigation++;
		this.stopMovements();
		this.clearPreview();
		if (this.battle) for (const u of this.battle.units.filter(u => u.team === 'enemy')) this.actors.remove(u.id);
		this.battle = null;
		this.cleared = data.flags.cleared;
		this.exploration.setChained(data.flags.partyChained);
		this.world.setDoorOpen(true);
		this.selected = this.partyIds.includes(data.selectedUnitId as (typeof PARTY_OPERATOR_IDS)[number]) ? data.selectedUnitId : 'amiya';
		this.partyVitals = {};
		for (const loadout of data.partyLoadouts) {
			this.partyEquipment[loadout.id] = [...loadout.equipmentIds];
			this.partyInventory[loadout.id] = { ...loadout.inventory };
			this.partyVitals[loadout.id] = { hp: loadout.hp, sp: loadout.sp };
		}
		const rebuilt = this.buildExplorationParty();
		for (const u of rebuilt) {
			if (this.partyVitals[u.id]) this.partyVitals[u.id] = { hp: u.hp, sp: u.sp };
		}
		for (const id of this.partyIds) {
			const pos = data.partyPositions[id] ?? this.level.partySpawns[this.partyIds.indexOf(id)];
			this.actors.setPosition(id, pos);
			const u = rebuilt.find(item => item.id === id);
			if (u) this.actors.setHp(id, u.hp, effectiveMaxHp(u));
			this.actors.setAnimation(id, 'idle');
			this.actors.setStatusTint(id, null);
			this.actors.setSelected(id, id === this.selected);
		}
		if (this.cleared) this.removeWorldEnemies();
		else this.spawnWorldEnemies();
		this.updateGraphics(data.graphics);
		this.help = false;
		if (this.mode() === 'title' || this.mode() === 'defeat' || this.mode() === 'victory' || this.mode() === 'battle' || this.mode() === 'presenting' || this.mode() === 'forming') {
			this.flow.send({ type: 'TITLE' });
			this.flow.send({ type: 'START' });
		}
		this.cameraControl.setMode('explore');
		this.cameraControl.focus(this.focusPoint());
	}

	toggleEditor = (): void => {
		if (!this.devEditor) return;
		this.devEditor.setActive(!this.devEditor.active);
		this.renderUI();
	};

	selectEditorMarker = (id: string): void => {
		if (!this.devEditor) return;
		this.devEditor.select(id);
		this.renderUI();
	};

	private handleKeyDown = (e: KeyboardEvent): void => {
		if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
			if (e.key === 'Escape') { this.activeModal = null; this.renderUI(); }
			return;
		}
		if (e.key === 'F9' && import.meta.env.DEV && this.devEditor) {
			e.preventDefault();
			this.toggleEditor();
			return;
		}
		if (e.key === 'Escape') {
			if (this.activeModal) { this.activeModal = null; this.renderUI(); return; }
			if (this.devEditor?.active) { this.devEditor.setActive(false); this.renderUI(); return; }
			if (this.help) this.help = false;
			if (this.mode() === 'exploring') {
				this.exploration.activeNavigation++;
				this.stopMovements();
			}
			if (!this.help && this.mode() === 'battle' && this.active()?.team === 'enemy') void this.battleCtrl.runEnemyTurns();
			this.intent = 'move';
			this.selectedSkillId = null;
			this.selectedItemId = null;
			this.clearPreview();
			this.renderUI();
			return;
		}
		const lower = e.key.toLowerCase();
		if (lower === 'o' && this.mode() !== 'loading' && this.mode() !== 'title') {
			this.action('operator');
			return;
		}
		if (lower === 'g' && this.mode() !== 'loading') {
			this.action('graphics');
			return;
		}
		if (lower === 'k' && this.mode() !== 'loading' && this.mode() !== 'title') {
			this.action('save');
			return;
		}
		if (this.activeModal) return;
		if (lower === 'l' && this.mode() !== 'loading' && this.mode() !== 'title') {
			this.action('toggleChain');
			return;
		}
		if (e.key === '?' || lower === 'h') this.action('help');
		if (this.mode() !== 'loading' && this.mode() !== 'error' && ['1', '2', '3'].includes(e.key)) this.selectUnit(this.partyIds[Number(e.key) - 1]);
		if (e.key === ' ' && this.mode() === 'battle' && this.active()?.team === 'party') {
			e.preventDefault();
			this.action('endTurn');
		}
	};

	private handleResize = (): void => {
		this.engine?.resize();
		this.vfx?.resize();
	};

	private pointerCommand(point: Point, targetId?: string): Command | null {
		const a = this.active();
		if (!a || a.team !== 'party') return null;
		if (this.intent === 'item') {
			return targetId && this.selectedItemId
				? { type: 'item', unitId: a.id, itemId: this.selectedItemId, targetId }
				: null;
		}
		if (targetId) {
			return this.intent === 'skill'
				? { type: 'skill', unitId: a.id, skillId: this.selectedSkillId ?? a.skillIds[0], targetId }
				: { type: 'attack', unitId: a.id, targetId };
		}
		if (this.intent === 'skill') {
			return { type: 'skill', unitId: a.id, skillId: this.selectedSkillId ?? a.skillIds[0], to: point };
		}
		return this.intent === 'attack' ? null : { type: 'move', unitId: a.id, to: point };
	}

	private hoverPreview(p: Point, id?: string): void {
		if (!this.battle || this.mode() !== 'battle' || this.active()?.team !== 'party') return;
		const c = this.pointerCommand(p, id);
		if (!c) return;
		const preview = this.rules.previewCommand(this.battle, c);
		this.clearPreview();
		if (preview.path) this.showPath(preview.path, preview.ok);
		if (c.type === 'skill') {
			const skill = getSkillDef(c.skillId ?? this.active()?.skillIds[0] ?? '');
			if (skill?.targetMode === 'point_aoe') {
				const center = c.to ?? this.unit(c.targetId ?? '')?.position;
				if (center) {
					this.areaRing.position.set(center.x, this.world.heightAt(center) + 0.16, center.z);
					this.areaRing.scaling.setAll(skill.radius / 3);
					this.areaRing.setEnabled(true);
				}
			}
		}
	}

	private frame = (): void => {
		const frozen = this.help || this.activeModal !== null;
		const dt = frozen ? 0 : Math.min(this.engine.getDeltaTime() / 1000, 0.05);
		this.actors.setCombatMode(this.isBattle());
		for (const [id, job] of [...this.movementJobs]) {
			let remaining = job.speed * dt;
			while (remaining > 0 && job.segment < job.path.length) {
				const here = this.actors.getPosition(id);
				const next = job.path[job.segment];
				const d = distance(here, next);
				this.actors.setFacing(id, { x: next.x - here.x, z: next.z - here.z });
				if (d <= remaining + 0.001) {
					this.actors.setPosition(id, next);
					remaining -= d;
					job.segment++;
				} else {
					this.actors.setPosition(id, {
						x: here.x + (next.x - here.x) / d * remaining,
						z: here.z + (next.z - here.z) / d * remaining,
					});
					remaining = 0;
				}
			}
			if (job.segment >= job.path.length) {
				this.movementJobs.delete(id);
				this.actors.setAnimation(id, 'idle');
				job.resolve(true);
			}
		}

		this.exploration.followLeader(dt);

		// BG3 World Enemy Patrol & Awareness AI in exploration mode
		if (this.mode() === 'exploring' && !this.cleared && !frozen) {
			const partyPositions = this.partyIds.map(id => ({ id, position: this.actors.getPosition(id) }));
			const tick = this.worldEnemies.update(dt, partyPositions, this.world.navigation);
			for (const enemy of tick.enemies) {
				this.actors.setPosition(enemy.id, enemy.position);
				this.actors.setFacing(enemy.id, enemy.facing);
				this.actors.setGroundHeight(enemy.id, this.world.heightAt(enemy.position));
				this.actors.setAnimation(enemy.id, enemy.moving ? 'move' : 'idle');
				this.actors.setStatusTint(enemy.id, enemy.awareness > 0.1 ? '#ff944d' : null);
			}
			this.visionCones.setVisible(true);
			this.visionCones.update(tick.enemies);
			if (tick.alertCount !== this.enemyAlertCount) {
				this.enemyAlertCount = tick.alertCount;
			}
			if (tick.triggeredEncounter || inRect(this.actors.getPosition(this.selected), this.level.encounter.trigger)) {
				void this.beginEncounter();
			}
		}

		const focus = this.focusPoint();
		const focusWorld = new Vector3(focus.x, this.world.heightAt(focus) + 0.8, focus.z);
		if (!frozen) this.cameraControl.update(dt, { x: focus.x, z: focus.z, y: focusWorld.y });
		this.hd2d.updateFocus(focusWorld, dt || 0.016);
		this.world.updateOcclusion(this.camera, focus);
		for (const id of this.isBattle() && this.battle ? this.battle.units.map(u => u.id) : this.partyIds) {
			this.actors.setGroundHeight(id, this.world.heightAt(this.actors.getPosition(id)));
		}
		this.actors.update(dt, this.camera);
		this.vfx.update(dt, this.camera);
		if (this.rangeRing) {
			const a = this.active();
			this.rangeRing.setEnabled(this.isBattle() && Boolean(a) && a!.hp > 0);
			if (a) {
				this.rangeRing.position.set(a.position.x, this.world.heightAt(a.position) + 0.1, a.position.z);
				this.rangeRing.scaling.setAll(a.range);
			}
		}
		this.minimapTick += dt;
		if (this.minimapTick > 0.25) {
			this.minimapTick = 0;
			this.updateMinimap();
		}
		this.scene.render();
	};

	async boot(): Promise<void> {
		this.renderUI();
		try {
			this.engine = new Engine(this.canvas, true, { stencil: true, preserveDrawingBuffer: false });
			this.engine.setHardwareScalingLevel(Math.max(1, window.devicePixelRatio / 1.5));
			this.scene = new Scene(this.engine);
			this.cameraControl = new CameraController(this.scene, this.canvas);
			this.camera = this.cameraControl.camera;
			const b = this.level.cameraBounds;
			this.cameraControl.setBounds(b.minX, b.maxX, b.minZ, b.maxZ, {
				minY: b.minY,
				maxY: b.maxY,
				minRadius: b.minRadius,
				maxRadius: b.maxRadius,
			});
			this.cameraControl.applyPreset(this.level.initialCamera, true);

			this.hd2d = new HD2DPipeline(this.scene, this.camera, this.graphics);
			this.world = new SourceHotelWorld(this.scene);
			await this.world.init(() => this.renderUI());
			this.rules = createBattleRules(this.world.navigation);

			this.actors = new ActorRenderer(this.scene);
			this.actors.setDepthRenderer(this.hd2d.getDepthRenderer(), this.camera);
			this.actors.setShadowsEnabled(this.graphics.shadowsEnabled);
			await this.actors.init(() => this.renderUI());
			this.actors.setWorldScale(0.4);
			this.partyIds.forEach((id, i) => this.actors.add(id, id as ActorRole, this.level.partySpawns[i], 'party'));
			const initialUnits = this.buildExplorationParty();
			this.partyIds.forEach(id => {
				const u = initialUnits.find(item => item.id === id)!;
				this.actors.setHp(id, u.hp, effectiveMaxHp(u));
			});
			this.actors.setSelected(this.selected, true);

			this.worldEnemies = new WorldEnemyAI(this.level.encounter.enemies);
			this.visionCones = new VisionConeOverlay(this.scene, p => this.world.heightAt(p));
			this.spawnWorldEnemies();

			this.vfx = new VfxManager(this.scene, p => this.world.heightAt(p));

			this.exploration = new ExplorationController({
				level: this.level,
				partyIds: this.partyIds,
				world: this.world,
				worldEnemies: () => this.worldEnemies,
				actors: this.actors,
				cameraControl: this.cameraControl,
				movementJobs: this.movementJobs,
				getMode: this.mode,
				isPaused: this.isUiBlocking,
				getSelected: () => this.selected,
				isCleared: () => this.cleared,
				beginEncounter: () => { void this.beginEncounter(); },
				showPath: this.showPath,
				clearPreview: this.clearPreview,
				notify: this.notify,
				walk: this.walk,
				stopMovements: this.stopMovements,
				renderUI: this.renderUI,
			});

			this.battleCtrl = new BattleController({
				actors: this.actors,
				vfx: this.vfx,
				rules: () => this.rules,
				getBattle: () => this.battle,
				setBattle: next => { this.battle = next; },
				getMode: this.mode,
				getPlayEpoch: () => this.playEpoch,
				isPaused: () => this.help || this.activeModal !== null,
				getActionSpeed: () => this.actionSpeed,
				sendFlow: e => this.flow.send(e as { type: 'PLAY' }),
				setSelected: id => { this.selected = id; },
				setIntent: (intent, skillId = null) => { this.intent = intent; this.selectedSkillId = skillId; this.selectedItemId = null; },
				showPath: this.showPath,
				clearPreview: this.clearPreview,
				notify: this.notify,
				walk: this.walk,
				renderUI: this.renderUI,
				onPartyPersisted: units => {
					for (const u of units) {
						this.partyInventory[u.id] = { ...u.inventory };
						this.partyEquipment[u.id] = [...u.equipmentIds];
					}
				},
			});

			if (import.meta.env.DEV) {
				this.devEditor = new DevPlacementTool(this.scene, this.level, p => this.world.heightAt(p));
			}

			const ringMat = new StandardMaterial('destination-material', this.scene);
			ringMat.emissiveColor = Color3.FromHexString('#e7c585');
			ringMat.disableLighting = true;
			ringMat.disableDepthWrite = true;
			this.targetRing = MeshBuilder.CreateTorus('destination', { diameter: 0.8, thickness: 0.035, tessellation: 30 }, this.scene);
			this.targetRing.material = ringMat;
			this.targetRing.isPickable = false;
			this.targetRing.setEnabled(false);

			this.areaRing = MeshBuilder.CreateTorus('spell-area', { diameter: 6, thickness: 0.05, tessellation: 60 }, this.scene);
			this.areaRing.material = ringMat;
			this.areaRing.isPickable = false;
			this.areaRing.setEnabled(false);

			const rangeMat = new StandardMaterial('range-material', this.scene);
			rangeMat.emissiveColor = new Color3(0.5, 0.66, 0.5);
			rangeMat.alpha = 0.18;
			rangeMat.disableLighting = true;
			rangeMat.disableDepthWrite = true;
			this.rangeRing = MeshBuilder.CreateTorus('attack-range', { diameter: 2, thickness: 0.008, tessellation: 70 }, this.scene);
			this.rangeRing.material = rangeMat;
			this.rangeRing.isPickable = false;
			this.rangeRing.setEnabled(false);

			this.scene.onPointerObservable.add(info => {
				if (this.help || this.activeModal !== null || ['title', 'victory', 'defeat', 'presenting', 'forming'].includes(this.mode())) return;
				const e = info.event as PointerEvent;
				if (info.type === PointerEventTypes.POINTERTAP && e.button !== 0) return;
				const pick = this.scene.pick(this.scene.pointerX, this.scene.pointerY, mesh =>
					Boolean(mesh.metadata?.ground || mesh.metadata?.actorId),
				);
				if (!pick?.hit || !pick.pickedPoint) return;
				const metadata = pick.pickedMesh?.metadata ?? {};
				const p = { x: pick.pickedPoint.x, z: pick.pickedPoint.z };

				if (this.devEditor?.active) {
					if (info.type === PointerEventTypes.POINTERMOVE && performance.now() - this.lastHover >= 80) {
						this.lastHover = performance.now();
						const hoverPoint = {
							x: Number(p.x.toFixed(3)),
							y: Number(this.world.heightAt(p).toFixed(3)),
							z: Number(p.z.toFixed(3)),
							walkable: this.world.navigation.isWalkable(p),
							visibleFromLeader: this.world.navigation.lineOfSight(this.actors.getPosition(this.selected), p),
						};
						this.store.setState({ editor: { ...this.store.getState().editor, hoverPoint } });
						return;
					}
					if (info.type === PointerEventTypes.POINTERTAP && metadata.ground) {
						this.devEditor.moveSelectedTo(p);
						this.renderUI();
					}
					return;
				}

				if (info.type === PointerEventTypes.POINTERMOVE) {
					if (performance.now() - this.lastHover < 100) return;
					this.lastHover = performance.now();
					if (this.isBattle()) this.hoverPreview(p, metadata.actorId);
					return;
				}
				if (info.type !== PointerEventTypes.POINTERTAP) return;
				if (metadata.actorId) { this.selectUnit(metadata.actorId); return; }
				if (this.mode() === 'exploring') {
					void this.exploration.moveTo(p);
				} else if (this.mode() === 'battle') {
					const c = this.pointerCommand(p);
					if (c) void this.battleCtrl.execute(c);
				}
			});

			if (import.meta.env.DEV) {
				Object.defineProperty(window, '__hotel', {
					configurable: true,
					value: {
						snapshot: () => ({
							mode: this.mode(),
							battle: this.battle ? structuredClone(this.battle) : null,
							cleared: this.cleared,
							doorOpen: this.world.navigation.doorOpen,
							partyChained: this.exploration.partyChained,
							worldEnemies: this.worldEnemies.getSnapshots().map(e => ({
								id: e.id,
								state: e.state,
								position: e.position,
								awareness: Number(e.awareness.toFixed(3)),
							})),
							positions: Object.fromEntries(this.partyIds.map(id => [id, this.actors.getPosition(id)])),
							navigationJobs: [...this.movementJobs].map(([id, job]) => ({
								id,
								destination: job.path[job.path.length - 1],
								segment: job.segment,
								blockedTime: job.blockedTime,
							})),
							camera: {
								target: this.camera.target.asArray(),
								alpha: this.camera.alpha,
								beta: this.camera.beta,
								radius: this.camera.radius,
								following: this.cameraControl.isFollowing,
							},
							intent: this.intent,
							equipment: structuredClone(this.partyEquipment),
						}),
						aiTrace: () => this.battleCtrl.getAITraces(),
						heightAt: (p: Point) => this.world.heightAt(p),
						project: (p: Point, y = 0.2) => {
							const v = Vector3.Project(
								new Vector3(p.x, y, p.z),
								Matrix.IdentityReadOnly,
								this.scene.getTransformMatrix(),
								this.camera.viewport.toGlobal(this.engine.getRenderWidth(), this.engine.getRenderHeight()),
							);
							return {
								x: v.x * this.canvas.clientWidth / this.engine.getRenderWidth(),
								y: v.y * this.canvas.clientHeight / this.engine.getRenderHeight(),
							};
						},
						preview: (c: Command) => (this.battle ? this.rules.previewCommand(this.battle, c) : null),
						hd2d: () => this.hd2d.diagnostics(),
						actors: () => this.actors.diagnostics(),
						toggleEditor: () => this.toggleEditor(),
						editorJson: () => this.devEditor?.exportJson() ?? '',
					},
				});
			}

			this.flow.send({ type: 'READY' });
			this.renderUI();
			this.engine.runRenderLoop(this.frame);
		} catch (error) {
			console.error(error);
			this.flow.send({ type: 'FAIL' });
			this.renderUI();
		}
	}

	dispose(): void {
		window.removeEventListener('keydown', this.handleKeyDown);
		window.removeEventListener('resize', this.handleResize);
		this.devEditor?.dispose();
		this.visionCones?.dispose();
		this.vfx?.dispose();
		this.actors?.dispose();
		this.world?.dispose();
		this.hd2d?.dispose();
		this.cameraControl?.dispose();
		this.engine?.dispose();
	}
}
