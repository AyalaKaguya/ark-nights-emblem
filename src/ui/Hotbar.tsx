import type { GameUIState, HotbarTab } from '../app/store';
import { getItemDef, getSkillDef, getStatusDef } from '../data/catalog';
import { effectiveAttack, effectiveDefense, effectiveMaxHp, effectiveMaxSp, effectiveResistance } from '../rules/effects';

const base = import.meta.env.BASE_URL;
const uiAsset = (file: string) => `${base}ui/${file}.png`;
const portrait = (id: string) => `portraits/${id}`;

interface HotbarProps {
	state: GameUIState;
	onAction: (name: string) => void;
	onTab: (tab: HotbarTab) => void;
}

function EmptySlots({ count }: { count: number }) {
	return <>{Array.from({ length: count }, (_, i) => <span key={i} class="empty-slot" aria-hidden="true" />)}</>;
}

export function Hotbar({ state, onAction, onTab }: HotbarProps) {
	const inBattle = ['battle', 'presenting'].includes(state.mode);
	const actor = inBattle ? state.active ?? state.party[0] : state.party.find(u => u.id === state.selected) ?? state.party[0];
	if (!actor) return null;
	const partyActor = actor.team === 'party' ? actor : state.party.find(u => u.id === state.selected) ?? state.party[0];
	const usable = state.mode === 'battle' && actor.team === 'party' && !state.paused && state.activeModal === null;
	const main = usable && actor.budget.action > 0;
	const bonus = usable && actor.budget.bonus > 0;
	const budget = inBattle ? state.active?.budget ?? actor.budget : { movement: 9, action: 1, bonus: 1, reaction: 1 };
	const primarySkill = partyActor.skillIds[0] ? getSkillDef(partyActor.skillIds[0]) : undefined;
	const secondarySkill = partyActor.skillIds[1] ? getSkillDef(partyActor.skillIds[1]) : undefined;
	const secondaryCd = secondarySkill ? (actor.cooldowns[secondarySkill.id] ?? 0) : 0;
	const secondaryUsable = Boolean(secondarySkill && main && actor.sp >= secondarySkill.spCost && secondaryCd <= 0);
	const exploreLabel = state.cleared ? '重置遭遇' : '前往交战';
	const partyMaxHp = effectiveMaxHp(partyActor);
	const actorMaxSp = effectiveMaxSp(actor);

	const inventoryEntries = Object.entries(actor.inventory ?? {}).filter(([, count]) => count > 0);
	const itemButtonCount = 1 + inventoryEntries.length;

	return (
		<footer class="hotbar" aria-label="动作栏">
			<div class="selected-panel">
				<button type="button" class="character-medallion" data-action="focus" aria-label={`聚焦 ${partyActor.name}`} onClick={() => onAction('focus')}>
					<span class="medallion-art">
						<img src={uiAsset(portrait(partyActor.id))} alt="" draggable={false} />
					</span>
					<span class="medallion-frame" />
					<span class="medallion-hp">{partyActor.hp}/{partyMaxHp}</span>
				</button>
				<span class="selected-name">{partyActor.name}</span>
				<div class="selected-utilities">
					<button type="button" class="utility-button" data-action="inventory" aria-label="物品" onClick={() => onAction('inventory')}>
						<img src={uiAsset('icons/inventory')} alt="" draggable={false} />
					</button>
					<button type="button" class="utility-button" data-action="operator" aria-label="干员与装备" onClick={() => onAction('operator')}>
						<img src={uiAsset('icons/defense')} alt="" draggable={false} />
					</button>
					<button type="button" class="utility-button" data-action="save" aria-label="存档管理" onClick={() => onAction('save')}>
						<img src={uiAsset('items/manual')} alt="" draggable={false} />
					</button>
					<button type="button" class="utility-button" data-action="focus" aria-label="聚焦" onClick={() => onAction('focus')}>
						<img src={uiAsset('icons/focus')} alt="" draggable={false} />
					</button>
				</div>
			</div>

			<div class="hotbar-body">
				<div class="resource-counters" aria-label="行动资源">
					<span class="resource move-resource" aria-label={`移动 ${budget.movement.toFixed(1)} 米`}>
						<img src={uiAsset('icons/move')} alt="" draggable={false} />
						<b>{budget.movement.toFixed(1)}</b>
					</span>
					{actorMaxSp > 0 && (
						<span class="resource sp-resource" aria-label={`技力 ${actor.sp}/${actorMaxSp}`}>
							<small>SP</small>
							<b>{actor.sp}/{actorMaxSp}</b>
						</span>
					)}
					<span class={`resource-pip main-pip ${budget.action ? '' : 'spent'}`} aria-label={`主要动作 ${budget.action}`} />
					<span class={`resource-pip bonus-pip ${budget.bonus ? '' : 'spent'}`} aria-label={`附赠动作 ${budget.bonus}`} />
					<span class={`resource-pip reaction-pip ${budget.reaction ? '' : 'spent'}`} aria-label={`反应 ${budget.reaction}`} />
				</div>
				<div class="hotbar-ornament" aria-hidden="true" />

				{state.tab === 'common' && (
					<div class="slot-grid common-grid">
						<button type="button" class={`action-slot movement ${state.intent === 'move' ? 'is-selected' : ''}`} data-action="move" aria-label="移动" disabled={!usable} onClick={() => onAction('move')}>
							<img src={uiAsset('icons/move')} alt="" draggable={false} />
							<span class="slot-sheen" />
						</button>
						<button type="button" class={`action-slot offensive ${state.intent === 'attack' ? 'is-selected' : ''}`} data-action="attack" aria-label="普攻" disabled={!main} onClick={() => onAction('attack')}>
							<img src={uiAsset('icons/attack')} alt="" draggable={false} />
							<span class="slot-sheen" />
						</button>
						<button
							type="button"
							class={`action-slot signature ${state.intent === 'skill' && state.selectedSkillId !== secondarySkill?.id ? 'is-selected' : ''}`}
							data-action="skill"
							aria-label={primarySkill?.name ?? '技能'}
							disabled={!main}
							onClick={() => onAction('skill')}
						>
							<img src={uiAsset(`skills/${partyActor.id}`)} alt="" draggable={false} />
							<span class="slot-sheen" />
						</button>
						<button
							type="button"
							class={`action-slot signature secondary-skill ${state.intent === 'skill' && state.selectedSkillId === secondarySkill?.id ? 'is-selected' : ''}`}
							data-action="skill2"
							aria-label={secondarySkill?.name ?? '进阶技能'}
							disabled={!secondaryUsable}
							onClick={() => onAction('skill2')}
						>
							<img src={uiAsset(`skills/${partyActor.id}`)} alt="" draggable={false} />
							{secondarySkill && (
								<span class="slot-badge">{secondaryCd > 0 ? `CD${secondaryCd}` : `${secondarySkill.spCost}SP`}</span>
							)}
							<span class="slot-sheen" />
						</button>
						<button type="button" class="action-slot movement" data-action="dash" aria-label="疾走" disabled={!main} onClick={() => onAction('dash')}>
							<img src={uiAsset('icons/dash')} alt="" draggable={false} />
							<span class="slot-sheen" />
						</button>
						<button type="button" class="action-slot movement" data-action="disengage" aria-label="撤离" disabled={!main} onClick={() => onAction('disengage')}>
							<img src={uiAsset('icons/disengage')} alt="" draggable={false} />
							<span class="slot-sheen" />
						</button>
						<button
							type="button"
							class="action-slot restorative"
							data-action="rally"
							aria-label="振作"
							disabled={!(bonus && !actor.rallyUsed && actor.hp < effectiveMaxHp(actor))}
							onClick={() => onAction('rally')}
						>
							<img src={uiAsset('items/rally')} alt="" draggable={false} />
							<span class="slot-sheen" />
						</button>
						<EmptySlots count={13} />
					</div>
				)}

				{state.tab === 'items' && (
					<div class="slot-grid item-grid">
						<button
							type="button"
							class="action-slot restorative"
							data-action="rally"
							aria-label="振作"
							disabled={!(bonus && !actor.rallyUsed && actor.hp < effectiveMaxHp(actor))}
							onClick={() => onAction('rally')}
						>
							<img src={uiAsset('items/rally')} alt="" draggable={false} />
							<span class="slot-sheen" />
						</button>
						{inventoryEntries.map(([itemId, count]) => {
							const def = getItemDef(itemId);
							if (!def) return null;
							return (
								<button
									key={itemId}
									type="button"
									class={`action-slot restorative ${state.intent === 'item' && state.selectedItemId === itemId ? 'is-selected' : ''}`}
									data-action={`item:${itemId}`}
									aria-label={`${def.name} x${count}`}
									disabled={!(usable && actor.budget.bonus >= def.bonusCost)}
									onClick={() => onAction(`item:${itemId}`)}
								>
									<img src={uiAsset(def.icon)} alt="" draggable={false} />
									<span class="slot-badge">{count}</span>
									<span class="slot-sheen" />
								</button>
							);
						})}
						<EmptySlots count={Math.max(0, 20 - itemButtonCount)} />
					</div>
				)}

				{state.tab === 'passive' && (
					<div class="slot-grid passive-grid">
						<span class="stat-slot" aria-label={`攻击 ${effectiveAttack(partyActor)}`}>
							<img src={uiAsset('icons/attack')} alt="" draggable={false} />
							<b>{effectiveAttack(partyActor)}</b>
						</span>
						<span class="stat-slot" aria-label={`防御 ${effectiveDefense(partyActor)}`}>
							<img src={uiAsset('icons/defense')} alt="" draggable={false} />
							<b>{effectiveDefense(partyActor)}</b>
						</span>
						<span class="stat-slot" aria-label={`法术抗性 ${effectiveResistance(partyActor)}`}>
							<img src={uiAsset('icons/resistance')} alt="" draggable={false} />
							<b>{effectiveResistance(partyActor)}</b>
						</span>
						<span class={`stat-slot ${partyActor.guarding ? 'is-active' : ''}`} aria-label="护卫姿态">
							<img src={uiAsset('skills/hoshiguma')} alt="" draggable={false} />
						</span>
						<span class={`stat-slot ${partyActor.budget.reaction ? 'is-active' : ''}`} aria-label="反应">
							<img src={uiAsset('icons/block')} alt="" draggable={false} />
						</span>
						{partyActor.statuses.map(status => {
							const def = getStatusDef(status.id);
							return (
								<span key={status.id} class="stat-slot is-active" aria-label={`${def?.name ?? status.id} ${status.remaining}回合`} style={{ borderColor: def?.color ?? '#c2aa67' }}>
									<b style={{ color: def?.color ?? '#f1e6be', right: '4px', bottom: '4px' }}>{status.remaining}</b>
								</span>
							);
						})}
						<EmptySlots count={Math.max(0, 15 - partyActor.statuses.length)} />
					</div>
				)}

				<nav class="hotbar-tabs" aria-label="动作分类">
					{(['common', 'items', 'passive'] as const).map((tab, i) => (
						<button
							key={tab}
							type="button"
							class={`hotbar-tab ${state.tab === tab ? 'is-selected' : ''}`}
							data-tab={tab}
							aria-label={['常用', '物品', '被动'][i]}
							aria-pressed={state.tab === tab}
							onClick={() => onTab(tab)}
						>
							{['常用', '物品', '被动'][i]}
						</button>
					))}
				</nav>
			</div>

			<div class="end-turn-panel">
				<button
					type="button"
					class={`turn-end ${!inBattle ? 'exploration-end' : ''}`}
					data-action={inBattle ? 'endTurn' : 'next'}
					aria-label={inBattle ? '结束回合' : exploreLabel}
					disabled={(inBattle && !usable) || state.mode === 'forming'}
					onClick={() => onAction(inBattle ? 'endTurn' : 'next')}
				>
					<img src={uiAsset(inBattle ? 'icons/time' : 'icons/attack')} alt="" draggable={false} />
					<span class="end-ring" aria-hidden="true" />
				</button>
				<div class="utility-cluster">
					<button
						type="button"
						class="utility-button"
						data-action="speed"
						aria-label={state.speed === 99 ? '跳过演出' : `${state.speed}×`}
						onClick={() => onAction('speed')}
					>
						<img src={uiAsset('icons/speed')} alt="" draggable={false} />
					</button>
					<button type="button" class="utility-button" data-action="focus" aria-label="聚焦小队" onClick={() => onAction('focus')}>
						<img src={uiAsset('icons/focus')} alt="" draggable={false} />
					</button>
				</div>
			</div>
		</footer>
	);
}
