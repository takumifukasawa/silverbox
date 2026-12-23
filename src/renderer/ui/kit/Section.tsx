/**
 * Section: the Inspector's collapsible section (UI spec §5), open unless `defaultOpen` is false;
 * a click on the header toggles it. `badge` (linked-looks-stage-b.md semantic 4) sits right of the title, e.g.
 * the fork indicator and its revert button of a develop family forked off a linked look; clicks
 * on it do not toggle the section. The classes (`inspector-section*`) are the ones the verify
 * scripts and inspector.css use.
 */
import { useState, type ReactNode } from 'react';

export type SectionProps = {
  title: string;
  children: ReactNode;
  badge?: ReactNode;
  defaultOpen?: boolean;
};

export function Section({ title, children, badge, defaultOpen = true }: SectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="inspector-section">
      <div className="inspector-section-header" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="inspector-section-caret">{open ? '▾' : '▸'}</span> {title}
        {badge && (
          <span className="inspector-section-badge" onClick={(ev) => ev.stopPropagation()}>
            {badge}
          </span>
        )}
      </div>
      {open && <div>{children}</div>}
    </div>
  );
}
