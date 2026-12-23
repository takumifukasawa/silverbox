#!/usr/bin/env node
/**
 * UI kit check (docs/spec/vernia-ui.md "共通" 1 and 2; the rules are in scripts/lib/uiKitCheck.mjs):
 * no raw <button> / <input> / <select> and no vernia-ui import outside src/renderer/ui/kit/, and
 * no hex / rgb() colour outside src/renderer/styles/tokens.css and src/renderer/ui/kit/theme.ts.
 * Registered as a fast check in .harness/checks.sh.
 */
import { fileURLToPath } from 'node:url';
import { checkFiles, listFiles } from './lib/uiKitCheck.mjs';

/**
 * Deliberate exceptions, each with its reason: { file, kind: 'elements' | 'imports' | 'colors',
 * match?: RegExp on the source line (absent = every such line of the file), reason }.
 * Only surfaces that are not parts (a handle on the photo, a curve point) and data / computed
 * colours belong here (docs/design/silverbox.md).
 */
export const EXCEPTIONS = [
  {
    file: 'src/renderer/ui/HistogramPanel.tsx',
    kind: 'colors',
    match: /fillCurve\(|fillStyle|strokeStyle|const colors =/,
    reason: 'data colours of the histogram and scopes, painted on a 2D canvas (it cannot read CSS variables)',
  },
  {
    file: 'src/renderer/styles/inspector.css',
    kind: 'colors',
    match: /radial-gradient\(circle, #808080|conic-gradient\(from 90deg/,
    reason: 'the grading wheel: a hue circle over a neutral centre, the colours the drag picks',
  },
];

/**
 * Counts left on the screens that have not moved to the kit yet (T02-T06 of
 * docs/plans/active/vernia-ui.md). Each file is on its own line so parallel tasks lower their own
 * entries without conflicts; delete a line when its file reaches 0 everywhere. Never raise one.
 */
export const PENDING = {
  'src/renderer/styles/canvas.css': { elements: 0, imports: 0, colors: 111 },
  'src/renderer/styles/dialogs.css': { elements: 0, imports: 0, colors: 18 },
  'src/renderer/styles/filmstrip.css': { elements: 0, imports: 0, colors: 28 },
  'src/renderer/styles/node-editor.css': { elements: 0, imports: 0, colors: 39 },
  'src/renderer/styles/toolbar.css': { elements: 0, imports: 0, colors: 38 },
  'src/renderer/ui/CanvasView.tsx': { elements: 5, imports: 0, colors: 2 },
  'src/renderer/ui/CropOverlay.tsx': { elements: 7, imports: 0, colors: 4 },
  'src/renderer/ui/ExportDialog.tsx': { elements: 11, imports: 0, colors: 0 },
  'src/renderer/ui/FamilyScopeDialog.tsx': { elements: 3, imports: 0, colors: 0 },
  'src/renderer/ui/Filmstrip.tsx': { elements: 7, imports: 0, colors: 0 },
  'src/renderer/ui/MaskShapePreview.tsx': { elements: 0, imports: 0, colors: 2 },
  'src/renderer/ui/NodeEditorPanel.tsx': { elements: 3, imports: 0, colors: 0 },
  'src/renderer/ui/PanelSplitters.tsx': { elements: 1, imports: 0, colors: 0 },
  'src/renderer/ui/PixelLoupe.tsx': { elements: 0, imports: 0, colors: 4 },
  'src/renderer/ui/PresetsMenu.tsx': { elements: 11, imports: 0, colors: 0 },
  'src/renderer/ui/SettingsDialog.tsx': { elements: 7, imports: 0, colors: 0 },
  'src/renderer/ui/SharedLookMenu.tsx': { elements: 7, imports: 0, colors: 0 },
  'src/renderer/ui/SidecarDiffDialog.tsx': { elements: 4, imports: 0, colors: 0 },
  'src/renderer/ui/SpotOverlay.tsx': { elements: 1, imports: 0, colors: 0 },
  'src/renderer/ui/Toolbar.tsx': { elements: 37, imports: 0, colors: 5 },
};

const root = fileURLToPath(new URL('..', import.meta.url));
const { failures } = checkFiles(root, listFiles(root), { exceptions: EXCEPTIONS, pending: PENDING });
if (failures.length > 0) {
  console.log(`check-ui-kit: ${failures.length} problem(s)\n`);
  for (const f of failures) console.log(`FAIL ${f}\n`);
  process.exit(1);
}
console.log('check-ui-kit: pass');
