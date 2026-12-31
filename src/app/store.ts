import type { GraphicsSettings, Point } from '../data/types';
import { DEFAULT_GRAPHICS_SETTINGS } from '../rendering/hd2d-lens';
import type { BattleState, Unit } from '../rules';
import type { SaveSlotSummary } from '../save/storage';

export type HotbarTab = 'common' | 'items' | 'passive';
export type ModalKind = null | 'operator' | 'graphics' | 'save';

export interface EditorMarkerState {
	selectedId: string | null;
	active: boolean;
	hoverPoint: (Point & { y: number; walkable: boolean; visibleFromLeader: boolean }) | null;
	exportedJson: string;
	markers: { id: string; kind: 'partySpawn' | 'enemySpawn' | 'trigger' | 'difficult'; label: string; x: number; z: number }[];
}

export interface GameUIState {
	mode: string;
	battle: BattleState | null;
	party: Unit[];
	active: Unit | null;
	selected: string;
	selectedSkillId: string | null;
	selectedItemId: string | null;
	intent: 'move' | 'attack' | 'skill' | 'item';
	cleared: boolean;
	partyChained: boolean;
	enemyAlertCount: number;
	paused: boolean;
	speed: number;
	tab: HotbarTab;
	canRetry: boolean;
	activeModal: ModalKind;
	graphics: GraphicsSettings;
	saveSlots: SaveSlotSummary[];
	saveMessage: string;
	partyEquipment: Record<string, string[]>;
	partyInventory: Record<string, Record<string, number>>;
	editor: EditorMarkerState;
	version: number;
}

type Listener = (state: GameUIState) => void;

export class GameStore {
	private state: GameUIState;
	private listeners = new Set<Listener>();

	constructor(initial?: Partial<GameUIState>) {
		this.state = {
			mode: 'loading',
			battle: null,
			party: [],
			active: null,
			selected: 'amiya',
			selectedSkillId: null,
			selectedItemId: null,
			intent: 'move',
			cleared: false,
			partyChained: true,
			enemyAlertCount: 0,
			paused: false,
			speed: 1,
			tab: 'common',
			canRetry: false,
			activeModal: null,
			graphics: { ...DEFAULT_GRAPHICS_SETTINGS },
			saveSlots: [],
			saveMessage: '',
			partyEquipment: { amiya: [], hoshiguma: [], ansel: [] },
			partyInventory: {},
			editor: {
				selectedId: null,
				active: false,
				hoverPoint: null,
				exportedJson: '',
				markers: [],
			},
			version: 0,
			...initial,
		};
	}

	getState(): GameUIState {
		return this.state;
	}

	setState(patch: Partial<GameUIState>): void {
		this.state = { ...this.state, ...patch, version: this.state.version + 1 };
		for (const listener of this.listeners) listener(this.state);
	}

	subscribe(listener: Listener): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}
}
