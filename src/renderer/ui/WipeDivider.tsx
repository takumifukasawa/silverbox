import { useText } from '../i18n';
import { useCompareViewStore, wipeFraction } from '../store/compareViewStore';

/**
 * The wipe compare's vertical divider. It sits beside the panes, not inside
 * the main viewport, so dragging it never starts a pan.
 */
export function WipeDivider() {
  const t = useText('canvas');
  const position = useCompareViewStore((s) => s.wipePosition);
  const setWipePosition = useCompareViewStore((s) => s.setWipePosition);
  return (
    <div
      className="wipe-divider"
      style={{ left: `${position * 100}%` }}
      role="separator"
      aria-orientation="vertical"
      aria-label={t.wipePosition}
      aria-valuenow={Math.round(position * 100)}
      data-testid="wipe-divider"
      onPointerDown={(ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        ev.currentTarget.setPointerCapture(ev.pointerId);
      }}
      onPointerMove={(ev) => {
        if (!ev.currentTarget.hasPointerCapture(ev.pointerId)) return;
        const box = ev.currentTarget.parentElement!.getBoundingClientRect();
        setWipePosition(wipeFraction(ev.clientX, box.left, box.width));
      }}
    />
  );
}
