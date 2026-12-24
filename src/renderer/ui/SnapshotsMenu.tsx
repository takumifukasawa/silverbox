import { useEffect, useState, type KeyboardEvent } from 'react';
import { listSnapshots, type SnapshotInfo } from '../engine/graph/snapshots';
import { useText } from '../i18n';
import { useAppStore } from '../store/appStore';
import { keepInWindow } from './keepInWindow';
import { Button, Dialog, DialogRow, TextField, useMenuEscape } from './kit';
import { CaretIcon } from './toolbarIcons';

/** The store's snapshot actions answer in this shape; the refusal's wording is theirs. */
type Result = { ok: true } | { ok: false; reason: string };

/** Which dialog is up, and for which entry (as it was when the user asked). */
type Pending = { kind: 'rename' | 'delete'; target: SnapshotInfo };

/** Names may repeat and the store takes positions, so an entry is only "the same" when the
 *  position still holds it: an external edit of the look file can reorder the list under us. */
const sameEntry = (a: SnapshotInfo, b: SnapshotInfo) => a.index === b.index && a.name === b.name && a.createdAt === b.createdAt;

/** Local "YYYY-MM-DD HH:mm"; '' for a missing or unreadable date. */
function savedAt(iso: string): string {
  const d = new Date(iso);
  if (iso === '' || Number.isNaN(d.getTime())) return '';
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Enter, but not the one that ends an input-method composition. */
const isSubmit = (ev: KeyboardEvent) => ev.key === 'Enter' && !ev.nativeEvent.isComposing;

/**
 * "Snapshots ▾" toolbar menu: this photo's named states (docs/spec/features-next-3.md W2b).
 * Same shape and classes as PresetsMenu (select a row, then act on it), without its hover preview.
 * Apply is one undo entry; delete is not undoable, so it asks first.
 */
export function SnapshotsMenu() {
  const t = useText('menus');
  const imageStatus = useAppStore((s) => s.imageStatus);
  const imagePath = useAppStore((s) => s.imagePath);
  const fields = useAppStore((s) => s.sidecarUnknownFields);
  const saveSnapshot = useAppStore((s) => s.saveSnapshot);
  const applySnapshot = useAppStore((s) => s.applySnapshot);
  const renameSnapshot = useAppStore((s) => s.renameSnapshot);
  const deleteSnapshot = useAppStore((s) => s.deleteSnapshot);
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState<SnapshotInfo | null>(null);
  const [saveName, setSaveName] = useState('');
  const [renameName, setRenameName] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A selection, a question or a refusal belongs to the photo it was made on.
  useEffect(() => {
    setSelection(null);
    setPending(null);
    setError(null);
  }, [imagePath]);

  const snapshots = listSnapshots(fields);
  const selected = selection ? snapshots.find((s) => sameEntry(s, selection)) : undefined;
  const ready = imageStatus === 'ready';

  const report = (result: Result): boolean => {
    setError(result.ok ? null : result.reason);
    return result.ok;
  };

  const save = () => {
    if (!ready || saveName.trim() === '') return;
    if (report(saveSnapshot(saveName))) setSaveName('');
  };

  const changed: Result = { ok: false, reason: t.snapshotsChanged };
  const stillThere = (target: SnapshotInfo) => snapshots.some((s) => sameEntry(s, target));

  const confirmRename = () => {
    if (!pending || renameName.trim() === '') return;
    const { target } = pending;
    setPending(null);
    const result = stillThere(target) ? renameSnapshot(target.index, renameName) : changed;
    if (report(result)) setSelection({ ...target, name: renameName.trim() });
  };

  const confirmDelete = () => {
    if (!pending) return;
    const { target } = pending;
    setPending(null);
    // the later entries move up a position: nothing stays selected
    if (report(stillThere(target) ? deleteSnapshot(target.index) : changed)) setSelection(null);
  };

  const close = () => {
    setOpen(false);
    setError(null);
  };
  useMenuEscape(open, close);

  return (
    <span className="presets-menu">
      <Button
        data-testid="snapshots-button"
        tip={t.snapshotsTip}
        onClick={() => (open ? close() : setOpen(true))}
      >
        {t.snapshots}
        <CaretIcon />
      </Button>
      {open && (
        <>
          <div className="add-node-menu-backdrop" onClick={close} />
          <div ref={keepInWindow} className="presets-menu-list" data-testid="snapshots-menu">
            <div className="preset-rows" role="listbox" aria-label={t.snapshotList}>
              {snapshots.length === 0 && <div className="preset-row preset-row--empty">{t.noSnapshots}</div>}
              {snapshots.map((s) => (
                <div
                  key={s.index}
                  className={`preset-row${selected?.index === s.index ? ' preset-row--selected' : ''}`}
                  data-testid="snapshot-row"
                  role="option"
                  aria-selected={selected?.index === s.index}
                  title={s.name}
                  onClick={() => setSelection(s)}
                >
                  {/* date first: a long name is cut off at the end, the date never is */}
                  <span className="toolbar-dim">{savedAt(s.createdAt)}</span> {s.name}
                </div>
              ))}
            </div>
            <div className="presets-menu-row">
              <Button
                data-testid="snapshot-apply"
                disabled={!ready || !selected}
                tip={t.snapshotApplyTip}
                onClick={() => selected && report(applySnapshot(selected.index))}
              >
                {t.apply}
              </Button>
              <Button
                data-testid="snapshot-rename"
                disabled={!ready || !selected}
                onClick={() => {
                  if (!selected) return;
                  setRenameName(selected.name);
                  setPending({ kind: 'rename', target: selected });
                }}
              >
                {t.snapshotRename}
              </Button>
              <Button
                variant="danger"
                data-testid="snapshot-delete"
                disabled={!ready || !selected}
                onClick={() => selected && setPending({ kind: 'delete', target: selected })}
              >
                {t.snapshotDelete}
              </Button>
            </div>
            <div className="presets-menu-row">
              <TextField
                aria-label={t.snapshotName}
                placeholder={t.snapshotName}
                data-testid="snapshot-name"
                value={saveName}
                onChange={(ev) => setSaveName(ev.target.value)}
                onKeyDown={(ev) => {
                  if (isSubmit(ev)) save();
                }}
              />
              <Button data-testid="snapshot-save" disabled={!ready || saveName.trim() === ''} onClick={save}>
                {t.save}
              </Button>
            </div>
            {error !== null && (
              <div className="toolbar-error" role="alert" data-testid="snapshot-error">
                {error}
              </div>
            )}
            {pending?.kind === 'rename' && (
              <Dialog
                title={t.snapshotRenameTitle}
                testId="snapshot-rename-dialog"
                onBackdropClick={() => setPending(null)}
                footer={
                  <>
                    <Button data-testid="snapshot-rename-cancel" onClick={() => setPending(null)}>
                      {t.cancel}
                    </Button>
                    <Button
                      variant="primary"
                      data-testid="snapshot-rename-confirm"
                      disabled={renameName.trim() === ''}
                      onClick={confirmRename}
                    >
                      {t.snapshotRenameConfirm}
                    </Button>
                  </>
                }
              >
                <DialogRow label={t.snapshotRenameField} htmlFor="snapshot-rename-name">
                  <TextField
                    id="snapshot-rename-name"
                    data-testid="snapshot-rename-name"
                    autoFocus
                    value={renameName}
                    onChange={(ev) => setRenameName(ev.target.value)}
                    onKeyDown={(ev) => {
                      if (!isSubmit(ev)) return;
                      // the dialog is gone before the keypress: it must not reach what is focused next
                      ev.preventDefault();
                      confirmRename();
                    }}
                  />
                </DialogRow>
              </Dialog>
            )}
            {pending?.kind === 'delete' && (
              <Dialog
                title={t.snapshotDeleteTitle}
                testId="snapshot-delete-dialog"
                onBackdropClick={() => setPending(null)}
                footer={
                  <>
                    <Button data-testid="snapshot-delete-cancel" onClick={() => setPending(null)}>
                      {t.cancel}
                    </Button>
                    <Button variant="danger" data-testid="snapshot-delete-confirm" onClick={confirmDelete}>
                      {t.delete}
                    </Button>
                  </>
                }
              >
                <div>{t.snapshotDeleteConfirm(pending.target.name)}</div>
              </Dialog>
            )}
          </div>
        </>
      )}
    </span>
  );
}
