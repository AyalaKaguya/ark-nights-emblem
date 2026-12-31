import { useState } from 'preact/hooks';
import type { SaveSlotSummary } from '../save/storage';

interface SaveModalProps {
	slots: SaveSlotSummary[];
	message: string;
	onSave: (slot: number) => void;
	onLoad: (slot: number) => void;
	onDelete: (slot: number) => void;
	onExport: () => string;
	onImport: (raw: string) => boolean;
	onClose: () => void;
}

export function SaveModal({ slots, message, onSave, onLoad, onDelete, onExport, onImport, onClose }: SaveModalProps) {
	const [jsonText, setJsonText] = useState('');

	return (
		<div class="overlay modal-overlay" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
			<section class="panel-modal compact-modal modal" role="dialog" aria-modal="true" aria-label="存档管理">
				<header class="panel-header">
					<h2>存档管理</h2>
					<button type="button" class="close-btn" data-action="closeModal" aria-label="关闭" onClick={onClose}>×</button>
				</header>

				<div class="save-slots">
					{slots.map(s => (
						<div key={s.slot} class="save-slot-row" data-save-slot={s.slot}>
							<div class="save-slot-meta">
								<strong>槽位 {s.slot}</strong>
								<span>{s.exists ? `${s.cleared ? '已肃清' : '探索中'} · ${s.savedAt?.slice(0, 19).replace('T', ' ')}` : '空'}</span>
							</div>
							<div class="save-slot-actions">
								<button type="button" class="chip-btn" data-save-action={`save-${s.slot}`} onClick={() => onSave(s.slot)}>保存</button>
								<button type="button" class="chip-btn" data-save-action={`load-${s.slot}`} disabled={!s.exists} onClick={() => onLoad(s.slot)}>读取</button>
								<button type="button" class="chip-btn" data-save-action={`del-${s.slot}`} disabled={!s.exists} onClick={() => onDelete(s.slot)}>删除</button>
							</div>
						</div>
					))}
				</div>

				<div class="save-io">
					<button type="button" class="chip-btn" onClick={() => setJsonText(onExport())}>导出 JSON</button>
					<button type="button" class="chip-btn" disabled={!jsonText.trim()} onClick={() => onImport(jsonText)}>导入 JSON</button>
				</div>
				{jsonText && (
					<textarea class="save-textarea" value={jsonText} onInput={e => setJsonText((e.target as HTMLTextAreaElement).value)} rows={4} />
				)}
				{message && <div class="save-feedback">{message}</div>}
			</section>
		</div>
	);
}
