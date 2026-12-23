import { useEffect, useState } from 'react';
import { useAppStore } from '../store/appStore';
import { FamilyScopeDialog } from './FamilyScopeDialog';
import { keepInWindow } from './keepInWindow';
import { Button, TextField } from './kit';
import { CaretIcon } from './toolbarIcons';
import { isDevelopFamily, isKnownFamilyId, PRESET_FAMILY_DEFS, type PresetFamilyId } from '../engine/graph/presetFamilies';
import { parsePresetFile } from '../engine/graph/presetDoc';

/** Only the `develop` group — a shared look never offers a structural family (linked-looks-stage-b.md semantic 1: refuse/ignore at create time). */
const LOOK_FAMILY_DEFS = PRESET_FAMILY_DEFS.filter((f) => f.group === 'develop');

/**
 * "共通ルック ▾" toolbar dropdown (docs/brief-bank/linked-looks-stage-b.md):
 * the shared-look counterpart of PresetsMenu.tsx, natural home per the
 * brief ("near PresetsMenu in the toolbar"). A shared look is the SAME
 * preset file format (presetDoc.ts), stored per-project at
 * `<projectDir>/shared-looks/<slug>.json` instead of global userData — see
 * appStore.ts's sharedLooks/refreshSharedLooks.
 *
 * Three gestures live here (link/create/delete — the "visible path"
 * obligations that touch the WHOLE-GRAPH/whole-selection surface, not one
 * Develop node): revert-per-family, reset-all, and unlink are per-node
 * concerns and live in the Inspector next to the Develop node they act on
 * (InspectorPanel.tsx's DevelopInspector) — see linked-looks-stage-b.md
 * semantics 4-6.
 *
 * "共通ルックを使う" (Link) always includes the primary (docs' semantic 2:
 * "works on the current filmstrip selection (1..N photos, primary
 * included)") — unlike PresetsMenu's apply-to-selection, there is no
 * "0 secondary selected" special case: linking just the open photo IS the
 * common single-photo gesture, not a batch fallback.
 */
export function SharedLookMenu() {
  const imageStatus = useAppStore((s) => s.imageStatus);
  const imagePath = useAppStore((s) => s.imagePath);
  const project = useAppStore((s) => s.project);
  const filmstripSelection = useAppStore((s) => s.filmstripSelection);
  const sharedLooks = useAppStore((s) => s.sharedLooks);
  const createSharedLook = useAppStore((s) => s.createSharedLook);
  const linkPhotosToLook = useAppStore((s) => s.linkPhotosToLook);
  const deleteSharedLook = useAppStore((s) => s.deleteSharedLook);
  const publishToSharedLook = useAppStore((s) => s.publishToSharedLook);
  const publishSharedLookToLibrary = useAppStore((s) => s.publishSharedLookToLibrary);
  // activeLinkedDevelopNode() is a synchronous getter (appStore.ts's own doc
  // comment) — calling it FROM INSIDE the selector (not just reading the
  // method reference) is what makes this reactive: zustand recomputes the
  // selector on every store change and only re-renders when the RETURNED
  // node differs by reference, which changes exactly when the active
  // chain's link actually does (untouched nodes keep their object identity
  // across every immutable graph update elsewhere in this file).
  const linkedDevNode = useAppStore((s) => s.activeLinkedDevelopNode());

  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState('');
  const [createName, setCreateName] = useState('');
  const [createScopeOpen, setCreateScopeOpen] = useState(false);
  const [publishScopeOpen, setPublishScopeOpen] = useState(false);
  const [publishInitialChecked, setPublishInitialChecked] = useState<PresetFamilyId[]>([]);

  useEffect(() => {
    if (selected && !sharedLooks.some((p) => p.slug === selected)) setSelected('');
  }, [sharedLooks, selected]);

  const ready = imageStatus === 'ready';
  const linkTargets = imagePath ? [imagePath, ...filmstripSelection] : [];

  // Publish (linked-looks-stage-c.md semantic 1): "この写真の調整を共通
  // ルックに反映", available whenever the open photo's active chain has a
  // linked Develop — independent of `selected` above (that dropdown picks
  // which look to LINK to; publish always targets whichever look the photo
  // is ALREADY linked to). The display name (not the bare slug) for the
  // dialog's own copy, falling back to the slug if the summary list hasn't
  // caught up yet (refreshSharedLooks race, same defensive fallback
  // developLinkState's own callers use elsewhere).
  const linkedLookSlug = linkedDevNode?.link?.look;
  const linkedLookName = linkedLookSlug ? (sharedLooks.find((p) => p.slug === linkedLookSlug)?.name ?? linkedLookSlug) : '';

  const openPublishDialog = async () => {
    if (!linkedLookSlug || !project) return;
    const text = await window.silverbox.sharedLookRead(project.dir, linkedLookSlug);
    let offered: PresetFamilyId[] = [];
    if (text) {
      try {
        const parsed = parsePresetFile(text);
        offered = (parsed.includes ?? []).filter(isKnownFamilyId).filter(isDevelopFamily);
      } catch {
        // Unreadable/corrupt look file — publishToSharedLook itself notices
        // and no-ops on confirm (semantic 8's quiet-degradation posture);
        // the dialog still opens with an empty default rather than never
        // opening at all, so the user isn't stuck with a dead button.
      }
    }
    setPublishInitialChecked(offered);
    setPublishScopeOpen(true);
  };

  return (
    <span className="shared-look-menu">
      <Button
        data-testid="shared-look-button"
        disabled={!project}
        tip="共通ルック — a shared develop look, followed by 1+ photos in this project"
        onClick={() => setOpen(!open)}
      >
        共通ルック
        <CaretIcon />
      </Button>
      {open && (
        <>
          <div className="add-node-menu-backdrop" onClick={() => setOpen(false)} />
          <div ref={keepInWindow} className="shared-look-menu-list" data-testid="shared-look-menu">
            <div className="preset-rows" data-testid="shared-look-select" role="listbox" title="This project's shared looks">
              {sharedLooks.length === 0 && <div className="preset-row preset-row--empty">No shared looks yet</div>}
              {sharedLooks.map((p) => (
                <div
                  key={p.slug}
                  className={`preset-row${selected === p.slug ? ' preset-row--selected' : ''}`}
                  data-testid="shared-look-row"
                  data-slug={p.slug}
                  role="option"
                  aria-selected={selected === p.slug}
                  onClick={() => setSelected(p.slug)}
                >
                  {p.name}
                </div>
              ))}
            </div>
            <div className="presets-menu-row">
              <Button
                data-testid="shared-look-link"
                disabled={!ready || !selected}
                onClick={() => {
                  const slug = selected;
                  setOpen(false);
                  void linkPhotosToLook(linkTargets, slug);
                }}
                tip="共通ルックを使う — link the open photo (+ any other filmstrip selection) to the selected shared look; one undo entry"
              >
                共通ルックを使う
              </Button>
              <Button
                variant="danger"
                data-testid="shared-look-delete"
                disabled={!selected}
                onClick={() => {
                  const slug = selected;
                  setSelected('');
                  setOpen(false);
                  void deleteSharedLook(slug);
                }}
                tip="Delete this shared look's file — every follower loses its link (values unchanged); undo restores the link fields, not the file"
              >
                Delete
              </Button>
              {/* Publish to library (linked-looks-stage-e.md semantic 5,
                  parent §6) — distinct from the "publish" button below
                  (which pushes THIS PHOTO's adjustments into the look this
                  photo follows): this one copies the SELECTED row's file
                  out to the visible library, overwriting the template. */}
              <Button
                data-testid="shared-look-publish-to-library"
                disabled={!selected}
                onClick={() => void publishSharedLookToLibrary(selected)}
                tip="ライブラリに反映 — copy this project's shared look out to the library, overwriting the template if it already exists there"
              >
                ライブラリに反映
              </Button>
            </div>
            <div className="presets-menu-row">
              <Button
                data-testid="shared-look-publish"
                disabled={!linkedDevNode}
                onClick={() => void openPublishDialog()}
                tip="この写真の調整を共通ルックに反映 — write checked develop families from THIS photo's linked Develop node into the shared look, then re-materialize every follower; one undo entry"
              >
                この写真の調整を共通ルックに反映
              </Button>
            </div>
            <div className="presets-menu-row">
              <TextField
                aria-label="Shared look name"
                placeholder="Shared look name"
                value={createName}
                data-testid="shared-look-create-name"
                onChange={(ev) => setCreateName(ev.target.value)}
              />
              <Button
                data-testid="shared-look-create"
                disabled={!ready || createName.trim() === ''}
                onClick={() => setCreateScopeOpen(true)}
                tip="Create a new 共通ルック from this photo's checked develop families, then link this photo to it"
              >
                Create
              </Button>
            </div>
            <FamilyScopeDialog
              open={createScopeOpen}
              title="Create shared look"
              targetDescription={`Create "${createName.trim()}" with:`}
              families={LOOK_FAMILY_DEFS}
              settingsKey="sharedLookFamilies"
              confirmLabel="Create"
              onCancel={() => setCreateScopeOpen(false)}
              onConfirm={(families) => {
                setCreateScopeOpen(false);
                setOpen(false);
                const name = createName;
                setCreateName('');
                void createSharedLook(name, families);
              }}
            />
            <FamilyScopeDialog
              open={publishScopeOpen}
              title="Publish to shared look"
              targetDescription={`Publish this photo's adjustments into "${linkedLookName}":`}
              families={LOOK_FAMILY_DEFS}
              initialChecked={publishInitialChecked}
              settingsKey="publishFamilies"
              confirmLabel="Publish"
              onCancel={() => setPublishScopeOpen(false)}
              onConfirm={(families) => {
                setPublishScopeOpen(false);
                setOpen(false);
                void publishToSharedLook(families);
              }}
            />
          </div>
        </>
      )}
    </span>
  );
}
