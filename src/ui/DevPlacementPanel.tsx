import type { EditorMarkerState } from '../app/store';

interface DevPlacementPanelProps {
	editor: EditorMarkerState;
	onSelect: (id: string) => void;
	onClose: () => void;
}

export function DevPlacementPanel({ editor, onSelect, onClose }: DevPlacementPanelProps) {
	if (!editor.active) return null;
	const copy = () => {
		void navigator.clipboard?.writeText(editor.exportedJson);
	};
	return (
		<aside class="dev-placement" aria-label="摆点编辑器">
			<header class="panel-header">
				<h3>摆点工具 (F9)</h3>
				<button type="button" class="close-btn" aria-label="关闭摆点工具" onClick={onClose}>×</button>
			</header>
			{editor.hoverPoint && (
				<div class="dev-coords">
					x:{editor.hoverPoint.x} y:{editor.hoverPoint.y} z:{editor.hoverPoint.z} · {editor.hoverPoint.walkable ? '可走' : '不可走'} · {editor.hoverPoint.visibleFromLeader ? '可见' : '遮挡'}
				</div>
			)}
			<div class="dev-markers">
				{editor.markers.map(m => (
					<button
						key={m.id}
						type="button"
						class={`chip-btn ${editor.selectedId === m.id ? 'is-selected' : ''}`}
						data-editor-marker={m.id}
						onClick={() => onSelect(m.id)}
					>
						{m.label} ({m.x.toFixed(1)}, {m.z.toFixed(1)})
					</button>
				))}
			</div>
			<div class="dev-export">
				<button type="button" class="chip-btn" onClick={copy}>复制 JSON</button>
				<textarea class="save-textarea" readOnly value={editor.exportedJson} rows={6} />
			</div>
		</aside>
	);
}
