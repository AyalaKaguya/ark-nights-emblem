import type { BattleState, Unit } from '../rules';

const base = import.meta.env.BASE_URL;
const uiAsset = (file: string) => `${base}ui/${file}.png`;
const portrait = (u: Unit) => `portraits/${u.team === 'party' ? u.id : u.role}`;

interface InitiativeBarProps {
	mode: string;
	battle: BattleState | null;
	activeId: string | null;
	onSelect: (id: string) => void;
}

export function InitiativeBar({ mode, battle, activeId, onSelect }: InitiativeBarProps) {
	if (!battle || !['battle', 'presenting'].includes(mode)) return null;
	return (
		<nav class="turn-order" aria-label="先攻顺序">
			{battle.order.map(id => {
				const u = battle.units.find(item => item.id === id)!;
				const healthPct = `${Math.max(0, Math.min(100, (u.hp / Math.max(1, u.maxHp)) * 100))}%`;
				return (
					<button
						key={id}
						type="button"
						class={`initiative-portrait ${u.id === activeId ? 'is-current' : ''} ${u.team === 'enemy' ? 'is-enemy' : ''} ${u.hp <= 0 ? 'is-dead' : ''}`}
						data-unit={u.id}
						aria-label={u.name}
						disabled={u.hp <= 0}
						onClick={() => onSelect(u.id)}
					>
						<img src={uiAsset(portrait(u))} alt="" draggable={false} />
						<span class="initiative-health" style={{ '--health': healthPct } as Record<string, string>} />
					</button>
				);
			})}
			<span class="round-counter">{battle.round}</span>
		</nav>
	);
}
