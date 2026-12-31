import { useEffect, useState } from 'preact/hooks';
import type { GameSession } from '../app/game-session';
import { DevPlacementPanel } from './DevPlacementPanel';
import { GraphicsModal } from './GraphicsModal';
import { Hotbar } from './Hotbar';
import { InitiativeBar } from './InitiativeBar';
import { MinimapPanel } from './MinimapPanel';
import { OperatorModal } from './OperatorModal';
import { PartyRail } from './PartyRail';
import { SaveModal } from './SaveModal';

const base = import.meta.env.BASE_URL;
const uiAsset = (file: string) => `${base}ui/${file}.png`;

export function App({ session }: { session: GameSession }) {
	const [state, setState] = useState(() => session.store.getState());

	useEffect(() => session.store.subscribe(setState), [session]);

	if (state.mode === 'loading') {
		return (
			<div class="loading-screen">
				<span class="loading-emblem"><img src={uiAsset('skills/amiya')} alt="" draggable={false} /></span>
				<span class="loading-line"><i /></span>
			</div>
		);
	}

	if (state.mode === 'error') {
		return (
			<div class="loading-screen">
				<button type="button" class="utility-button" data-action="reload" aria-label="重新加载" onClick={() => session.action('reload')}>
					<img src={uiAsset('icons/interact')} alt="" draggable={false} />
				</button>
			</div>
		);
	}

	const pauseDialog = state.paused && (
		<div class="overlay pause-overlay">
			<section class="pause-menu modal" role="dialog" aria-modal="true" aria-label="暂停菜单">
				<h2>暂停</h2>
				<button type="button" class="menu-option" data-action="help" onClick={() => session.action('help')}>继续</button>
				<button type="button" class="menu-option" data-action="replay" disabled={!state.canRetry} onClick={() => session.action('replay')}>重新挑战</button>
				<button type="button" class="menu-option" data-action="title" onClick={() => session.action('title')}>返回标题</button>
			</section>
		</div>
	);

	if (state.mode === 'title') {
		return (
			<>
				<section class="title-screen">
					<div class="title-seal"><img src={uiAsset('skills/amiya')} alt="" draggable={false} /></div>
					<h1>黄昏旅邸</h1>
					<button type="button" class="title-start" data-action="start" onClick={() => session.action('start')}>开始探索</button>
					<button type="button" class="utility-button" data-action="help" aria-label="菜单" onClick={() => session.action('help')}>
						<img src={uiAsset('icons/menu')} alt="" draggable={false} />
					</button>
				</section>
				{pauseDialog}
				{state.activeModal === 'graphics' && (
					<GraphicsModal
						settings={state.graphics}
						onPreset={session.setPreset}
						onChange={session.updateGraphics}
						onClose={() => session.action('closeModal')}
					/>
				)}
			</>
		);
	}

	const inBattle = state.mode === 'battle' || state.mode === 'presenting';

	return (
		<>
			<div class={`hud ${state.mode === 'forming' ? 'is-forming' : ''}`}>
				<PartyRail
					party={state.party}
					selected={state.selected}
					activeId={state.active?.id ?? null}
					partyChained={state.partyChained}
					onSelect={session.selectUnit}
					onToggleChain={() => session.action('toggleChain')}
				/>
				<InitiativeBar mode={state.mode} battle={state.battle} activeId={state.active?.id ?? null} onSelect={session.selectUnit} />
				<MinimapPanel onAction={session.action} onMount={session.updateMinimap} />
				<Hotbar state={state} onAction={session.action} onTab={session.setTab} />
			</div>

			{(state.mode === 'victory' || state.mode === 'defeat') && (
				<div class="overlay outcome-overlay">
					<section class="outcome-panel modal" role="dialog" aria-modal="true" aria-label={state.mode === 'victory' ? '胜利' : '失败'}>
						<span class="outcome-seal">
							<img src={uiAsset(state.mode === 'victory' ? 'skills/hoshiguma' : 'icons/disengage')} alt="" draggable={false} />
						</span>
						<h2>{state.mode === 'victory' ? '战斗胜利' : '战斗失败'}</h2>
						<button
							type="button"
							class="menu-option"
							data-action={state.mode === 'victory' ? 'continue' : 'retry'}
							onClick={() => session.action(state.mode === 'victory' ? 'continue' : 'retry')}
						>
							{state.mode === 'victory' ? '继续探索' : '重新挑战'}
						</button>
					</section>
				</div>
			)}

			{pauseDialog}

			{state.activeModal === 'operator' && (
				<OperatorModal
					party={state.party}
					initialUnitId={state.selected}
					inBattle={inBattle}
					onEquip={session.equipItem}
					onUnequip={session.unequipItem}
					onClose={() => session.action('closeModal')}
				/>
			)}

			{state.activeModal === 'graphics' && (
				<GraphicsModal
					settings={state.graphics}
					onPreset={session.setPreset}
					onChange={session.updateGraphics}
					onClose={() => session.action('closeModal')}
				/>
			)}

			{state.activeModal === 'save' && (
				<SaveModal
					slots={state.saveSlots}
					message={state.saveMessage}
					onSave={session.saveToSlot}
					onLoad={session.loadFromSlot}
					onDelete={session.removeSlot}
					onExport={session.exportSaveJson}
					onImport={session.importSaveJson}
					onClose={() => session.action('closeModal')}
				/>
			)}

			{import.meta.env.DEV && (
				<DevPlacementPanel editor={state.editor} onSelect={session.selectEditorMarker} onClose={session.toggleEditor} />
			)}
		</>
	);
}
