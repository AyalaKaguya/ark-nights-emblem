import { useState } from 'preact/hooks';
import { getEquipmentDef, getItemDef, getSkillDef, listEquipmentDefs } from '../data/catalog';
import type { EquipmentSlot } from '../data/types';
import type { Unit } from '../rules';
import { effectiveAttack, effectiveDefense, effectiveMaxHp, effectiveMaxSp, effectiveResistance, effectiveSpeed } from '../rules/effects';

const SLOT_LABELS: Record<EquipmentSlot, string> = {
	weapon: '武器',
	armor: '防具',
	accessory: '饰品',
};

interface OperatorModalProps {
	party: Unit[];
	initialUnitId: string;
	inBattle: boolean;
	onEquip: (unitId: string, equipmentId: string) => void;
	onUnequip: (unitId: string, slot: EquipmentSlot) => void;
	onClose: () => void;
}

export function OperatorModal({ party, initialUnitId, inBattle, onEquip, onUnequip, onClose }: OperatorModalProps) {
	const [currentId, setCurrentId] = useState(initialUnitId);
	const unit = party.find(u => u.id === currentId) ?? party[0];
	if (!unit) return null;
	const allEquip = listEquipmentDefs();

	const equippedBySlot = (slot: EquipmentSlot) =>
		unit.equipmentIds.map(id => getEquipmentDef(id)).find(eq => eq?.slot === slot);

	return (
		<div class="overlay modal-overlay" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
			<section class="panel-modal modal" role="dialog" aria-modal="true" aria-label="干员与装备">
				<header class="panel-header">
					<h2>干员与装备</h2>
					<button type="button" class="close-btn" data-action="closeModal" aria-label="关闭" onClick={onClose}>×</button>
				</header>
				<div class="operator-layout">
					<nav class="operator-tabs" aria-label="干员列表">
						{party.map(u => (
							<button
								key={u.id}
								type="button"
								class={`op-tab ${u.id === unit.id ? 'is-selected' : ''}`}
								data-op-tab={u.id}
								onClick={() => setCurrentId(u.id)}
							>
								<span>{u.name}</span>
								<small>{u.hp}/{effectiveMaxHp(u)}</small>
							</button>
						))}
					</nav>
					<div class="operator-detail">
						<div class="stat-grid">
							<div><span>生命</span><b>{unit.hp}/{effectiveMaxHp(unit)}</b></div>
							<div><span>技力</span><b>{unit.sp}/{effectiveMaxSp(unit)}</b></div>
							<div><span>攻击</span><b>{effectiveAttack(unit)}</b></div>
							<div><span>防御</span><b>{effectiveDefense(unit)}</b></div>
							<div><span>法抗</span><b>{effectiveResistance(unit)}</b></div>
							<div><span>速度</span><b>{effectiveSpeed(unit)}</b></div>
						</div>

						<div class="sub-block">
							<h3>技能</h3>
							<ul class="compact-list">
								{unit.skillIds.map(id => {
									const skill = getSkillDef(id);
									if (!skill) return null;
									return (
										<li key={id}>
											<strong>{skill.name}</strong>
											<span>{skill.spCost > 0 ? ` ${skill.spCost}SP · CD${skill.cooldown}` : ' 无消耗'}</span>
											<p>{skill.description}</p>
										</li>
									);
								})}
							</ul>
						</div>

						<div class="sub-block">
							<h3>装备{inBattle ? '（战斗中锁定）' : ''}</h3>
							{(['weapon', 'armor', 'accessory'] as const).map(slot => {
								const equipped = equippedBySlot(slot);
								const candidates = allEquip.filter(eq => eq.slot === slot);
								return (
									<div key={slot} class="equip-row">
										<span class="equip-slot-label">{SLOT_LABELS[slot]}</span>
										<div class="equip-options">
											<button
												type="button"
												class={`chip-btn ${!equipped ? 'is-selected' : ''}`}
												disabled={inBattle}
												onClick={() => onUnequip(unit.id, slot)}
											>
												无
											</button>
											{candidates.map(eq => (
												<button
													key={eq.id}
													type="button"
													class={`chip-btn ${equipped?.id === eq.id ? 'is-selected' : ''}`}
													data-equip={eq.id}
													disabled={inBattle}
													title={eq.description}
													onClick={() => onEquip(unit.id, eq.id)}
												>
													{eq.name}
												</button>
											))}
										</div>
									</div>
								);
							})}
						</div>

						<div class="sub-block">
							<h3>携带物品</h3>
							<div class="inv-tags">
								{Object.entries(unit.inventory).filter(([, c]) => c > 0).map(([id, c]) => (
									<span key={id} class="inv-chip">{getItemDef(id)?.name ?? id} ×{c}</span>
								))}
								{Object.keys(unit.inventory).length === 0 && <span class="muted">空</span>}
							</div>
						</div>
					</div>
				</div>
			</section>
		</div>
	);
}
