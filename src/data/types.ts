export type Team = 'party' | 'enemy';
export type Role = 'caster' | 'tank' | 'healer' | 'melee' | 'ranged';
export type AIArchetypeId = 'melee_tank' | 'melee_skirmisher' | 'ranged_sniper' | 'arts_caster' | 'support_medic';
export type DamageType = 'physical' | 'arts';
export type EquipmentSlot = 'weapon' | 'armor' | 'accessory';
export type QualityPreset = 'high' | 'medium' | 'low' | 'off';
export type SkillTargetMode = 'self' | 'single_enemy' | 'single_ally' | 'point_aoe' | 'self_aoe';

export interface Point { x: number; z: number }
export interface CircleBlocker extends Point { radius: number; id?: string }
export interface Rect { x: number; z: number; width: number; depth: number }

export interface Navigation {
	findPath(from: Point, to: Point, blockers?: CircleBlocker[]): Point[] | null;
	pathCost(path: Point[]): number;
	lineOfSight(from: Point, to: Point): boolean;
	isWalkable(point: Point): boolean;
	setDoorOpen(open: boolean): void;
	readonly doorOpen: boolean;
}

export interface EnemyPatrolConfig {
	waypoints: Point[];
	facing: Point;
	pauseSeconds?: number;
	patrolSpeed?: number;
	visionRange: number;
	visionAngleDeg: number;
	hearingRange: number;
}

export type SkillEffectDef =
	| { kind: 'damage'; amount: number; damageType: DamageType }
	| { kind: 'heal'; amount: number }
	| { kind: 'apply_status'; statusId: string; duration: number }
	| { kind: 'cleanse' };

export interface SkillDef {
	id: string;
	name: string;
	description: string;
	targetMode: SkillTargetMode;
	range: number;
	radius: number;
	spCost: number;
	cooldown: number;
	actionCost: number;
	bonusCost: number;
	effects: SkillEffectDef[];
}

export interface StatusEffectDef {
	id: string;
	name: string;
	description: string;
	isDebuff: boolean;
	damageReductionHalf?: boolean;
	atkMult?: number;
	defBonus?: number;
	resBonus?: number;
	dotPerTurn?: number;
	hotPerTurn?: number;
	defaultDuration: number;
	color: string;
}

export interface ActiveStatus {
	id: string;
	remaining: number;
}

export interface OperatorDef {
	id: string;
	name: string;
	team: Team;
	role: Role;
	archetype: AIArchetypeId;
	maxHp: number;
	attack: number;
	defense: number;
	resistance: number;
	speed: number;
	range: number;
	damageType: DamageType;
	maxSp: number;
	spRegen: number;
	skillIds: string[];
	defaultInventory: Record<string, number>;
}

export interface ItemDef {
	id: string;
	name: string;
	description: string;
	icon: string;
	bonusCost: number;
	actionCost: number;
	targetMode: 'self' | 'single_ally';
	range: number;
	effects: (
		| { kind: 'heal'; amount: number }
		| { kind: 'restore_sp'; amount: number }
		| { kind: 'cleanse' }
	)[];
}

export interface EquipmentDef {
	id: string;
	name: string;
	description: string;
	slot: EquipmentSlot;
	hpBonus: number;
	atkBonus: number;
	defBonus: number;
	resBonus: number;
	speedBonus: number;
	spBonus: number;
}

export interface EncounterUnitEntry {
	id: string;
	operatorId: string;
	position: Point;
	patrol: EnemyPatrolConfig;
}

export interface EncounterDef {
	id: string;
	name: string;
	trigger: Rect;
	enemies: EncounterUnitEntry[];
}

export interface LevelManifest {
	id: string;
	name: string;
	runtimeUrl: string;
	partySpawns: Point[];
	encounter: EncounterDef;
	difficultTerrain: Rect[];
	continueFallbackBase: Point;
	cameraBounds: {
		minX: number;
		maxX: number;
		minZ: number;
		maxZ: number;
		minY: number;
		maxY: number;
		minRadius: number;
		maxRadius: number;
	};
	initialCamera: {
		alpha: number;
		beta: number;
		radius: number;
		target: { x: number; y: number; z: number };
	};
	minimapBounds: {
		minX: number;
		maxX: number;
		minZ: number;
		maxZ: number;
	};
}

export interface GraphicsSettings {
	preset: QualityPreset;
	dofEnabled: boolean;
	dofBlurScale: number;
	bloomEnabled: boolean;
	bloomIntensity: number;
	bloomThreshold: number;
	fogEnabled: boolean;
	fogDensity: number;
	vignetteEnabled: boolean;
	vignetteStrength: number;
	shadowsEnabled: boolean;
	exposure: number;
}
