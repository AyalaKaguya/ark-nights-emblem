import { getStatusDef } from '../data/catalog';
import type { Unit } from '../rules';
import { effectiveMaxHp } from '../rules/effects';

const base = import.meta.env.BASE_URL;
const uiAsset = (file: string) => `${base}ui/${file}.png`;
const portrait = (u: Unit) => `portraits/${u.team === 'party' ? u.id : u.role}`;
const profession = (u: Unit) => `professions/${u.role === 'healer' ? 'medic' : u.role}`;

interface PartyRailProps {
	party: Unit[];
	selected: string;
	activeId: string | null;
	partyChained: boolean;
	onSelect: (id: string) => void;
	onToggleChain: () => void;
}

export function PartyRail({ party, selected, activeId, partyChained, onSelect, onToggleChain }: PartyRailProps) {
	return (
		<aside class="party-rail" aria-label="队伍">
			{party.map(u => {
				const maxHp = effectiveMaxHp(u);
				const healthPct = `${Math.max(0, Math.min(100, (u.hp / Math.max(1, maxHp)) * 100))}%`;
				return (
					<button
						key={u.id}
						type="button"
						class={`party-portrait ${selected === u.id ? 'is-selected' : ''} ${u.hp <= 0 ? 'is-dead' : ''} ${activeId === u.id ? 'is-current' : ''}`}
						data-unit={u.id}
						aria-label={u.name}
						onClick={() => onSelect(u.id)}
					>
						<span class="portrait-art">
							<img src={uiAsset(portrait(u))} alt="" draggable={false} />
						</span>
						<span class="portrait-frame" />
						<span class="portrait-health" style={{ '--health': healthPct } as Record<string, string>} />
						<span class="portrait-hp">{u.hp}/{maxHp}</span>
						<span class="profession-medallion">
							<img src={uiAsset(profession(u))} alt="" draggable={false} />
						</span>
						{u.statuses.length > 0 && (
							<span class="portrait-statuses" aria-hidden="true">
								{u.statuses.map(s => (
									<i key={s.id} style={{ background: getStatusDef(s.id)?.color ?? '#e2d1a0' }} title={getStatusDef(s.id)?.name ?? s.id} />
								))}
							</span>
						)}
					</button>
				);
			})}
			<button
				type="button"
				class={`party-chain ${partyChained ? 'is-chained' : 'is-unchained'}`}
				data-action="toggleChain"
				aria-label={partyChained ? '解除编队连携' : '开启编队连携'}
				aria-pressed={partyChained}
				title={partyChained ? '编队连携中 (L)' : '自由分队中 (L)'}
				onClick={onToggleChain}
			/>
		</aside>
	);
}
