/**
 * History (docs/spec/features-next-3.md W3): the global undo timeline as a
 * list, newest on top, undone entries above the current one. One timeline for
 * every photo, not filtered or regrouped (undo is strict LIFO). Clicking a row
 * jumps there; the bottom row is the state before the oldest entry, which the
 * entries alone could not reach. Session only, never saved.
 */
import { useEffect, useRef } from 'react';
import { useText, type Texts } from '../i18n';
import { useAppStore } from '../store/appStore';
import type { UndoEntry } from '../store/undoStack';
import { Button, Section } from './kit';

/** What an entry changed, when that is not the open photo. */
function subject(entry: UndoEntry, openPath: string | null, t: Texts<'inspector'>): string {
  if ('targets' in entry) return t.historyPhotos(entry.targets.length);
  if (entry.kind === 'remove-photos') return t.historyPhotos(entry.removed.length);
  return entry.target === openPath ? '' : (entry.target.split('/').pop() ?? entry.target);
}

function HistoryRows() {
  const t = useText('inspector');
  const { undo, redo } = useAppStore((s) => s.undoStack);
  const jumping = useAppStore((s) => s.historyJumping);
  const imagePath = useAppStore((s) => s.imagePath);
  const jumpToHistory = useAppStore((s) => s.jumpToHistory);
  const listRef = useRef<HTMLDivElement>(null);
  const currentSeq = undo.at(-1)?.seq ?? null;

  // ⌘Z can walk the current row out of the list's own scroll window. Only the
  // list scrolls: scrollIntoView would move the whole Inspector too.
  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>('[aria-current]');
    if (!list || !row) return;
    const above = row.offsetTop - list.scrollTop;
    const below = above + row.offsetHeight - list.clientHeight;
    if (above < 0) list.scrollTop += above;
    else if (below > 0) list.scrollTop += below;
  }, [currentSeq]);

  const row = (entry: UndoEntry, state: 'applied' | 'current' | 'undone') => {
    const about = subject(entry, imagePath, t);
    return (
      <Button
        key={entry.seq}
        variant="ghost"
        className="history-row"
        data-testid="history-item"
        data-state={state}
        aria-current={state === 'current' ? 'step' : undefined}
        tip={about ? t.historyRowTip(entry.label, about) : entry.label}
        disabled={jumping}
        onClick={() => void jumpToHistory(entry.seq)}
      >
        <span className="history-label">{entry.label}</span>
        {about && <span className="history-subject">{about}</span>}
      </Button>
    );
  };

  return (
    <div className="history-list" data-testid="history-list" ref={listRef}>
      {[...redo].reverse().map((e) => row(e, 'undone'))}
      {[...undo].reverse().map((e) => row(e, e.seq === currentSeq ? 'current' : 'applied'))}
      <Button
        variant="ghost"
        className="history-row"
        data-testid="history-start"
        aria-current={currentSeq === null ? 'step' : undefined}
        tip={t.historyStartTip}
        disabled={jumping}
        onClick={() => void jumpToHistory(null)}
      >
        <span className="history-label">{t.historyStart}</span>
      </Button>
    </div>
  );
}

export function HistoryPanel() {
  const t = useText('inspector');
  return (
    <Section title={t.history} defaultOpen={false}>
      <HistoryRows />
    </Section>
  );
}
