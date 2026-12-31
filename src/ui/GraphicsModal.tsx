import type { GraphicsSettings, QualityPreset } from '../data/types';

interface GraphicsModalProps {
	settings: GraphicsSettings;
	onPreset: (preset: QualityPreset) => void;
	onChange: (patch: Partial<GraphicsSettings>) => void;
	onClose: () => void;
}

const PRESETS: { id: QualityPreset; label: string }[] = [
	{ id: 'high', label: '高' },
	{ id: 'medium', label: '中' },
	{ id: 'low', label: '低' },
	{ id: 'off', label: '关闭' },
];

export function GraphicsModal({ settings, onPreset, onChange, onClose }: GraphicsModalProps) {
	return (
		<div class="overlay modal-overlay" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
			<section class="panel-modal compact-modal modal" role="dialog" aria-modal="true" aria-label="画质设置">
				<header class="panel-header">
					<h2>画质设置</h2>
					<button type="button" class="close-btn" data-action="closeModal" aria-label="关闭" onClick={onClose}>×</button>
				</header>

				<div class="preset-row">
					{PRESETS.map(p => (
						<button
							key={p.id}
							type="button"
							class={`chip-btn ${settings.preset === p.id ? 'is-selected' : ''}`}
							data-preset={p.id}
							onClick={() => onPreset(p.id)}
						>
							{p.label}
						</button>
					))}
				</div>

				<div class="settings-list">
					<label class="setting-row">
						<span>景深 (DoF)</span>
						<input type="checkbox" data-toggle="dof" checked={settings.dofEnabled} onChange={e => onChange({ dofEnabled: (e.target as HTMLInputElement).checked })} />
					</label>
					<label class="setting-row">
						<span>辉光 (Bloom)</span>
						<input type="checkbox" data-toggle="bloom" checked={settings.bloomEnabled} onChange={e => onChange({ bloomEnabled: (e.target as HTMLInputElement).checked })} />
					</label>
					<label class="setting-row">
						<span>辉光强度 ({settings.bloomIntensity.toFixed(2)})</span>
						<input type="range" min="0" max="1" step="0.02" value={settings.bloomIntensity} onInput={e => onChange({ bloomIntensity: Number((e.target as HTMLInputElement).value) })} />
					</label>
					<label class="setting-row">
						<span>角色投影阴影</span>
						<input type="checkbox" data-toggle="shadows" checked={settings.shadowsEnabled} onChange={e => onChange({ shadowsEnabled: (e.target as HTMLInputElement).checked })} />
					</label>
					<label class="setting-row">
						<span>大气雾</span>
						<input type="checkbox" data-toggle="fog" checked={settings.fogEnabled} onChange={e => onChange({ fogEnabled: (e.target as HTMLInputElement).checked })} />
					</label>
					<label class="setting-row">
						<span>暗角</span>
						<input type="checkbox" data-toggle="vignette" checked={settings.vignetteEnabled} onChange={e => onChange({ vignetteEnabled: (e.target as HTMLInputElement).checked })} />
					</label>
					<label class="setting-row">
						<span>曝光 ({settings.exposure.toFixed(2)})</span>
						<input type="range" min="0.7" max="1.6" step="0.02" value={settings.exposure} onInput={e => onChange({ exposure: Number((e.target as HTMLInputElement).value) })} />
					</label>
				</div>
			</section>
		</div>
	);
}
