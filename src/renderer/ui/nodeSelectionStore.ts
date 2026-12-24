import { create } from 'zustand';
import { useAppStore } from '../store/appStore';
import { EMPTY_SELECTION, reconcileSelection, selectOnly, withValidPrimary, type NodeSelection } from './nodeSelection';

/**
 * The node editor's selection, shared by NodeEditorPanel (drawing, delete,
 * fit) and App.tsx's key handler (`m`, who owns Delete). Write it only through
 * the functions below: they keep the app store's `selectedNodeId` equal to
 * `primary`.
 */
export const useNodeSelection = create<NodeSelection>(() => EMPTY_SELECTION);

export function setNodeSelection(sel: NodeSelection): void {
  const next = withValidPrimary(sel);
  // This store first: the subscription below then sees the two agree and
  // does not take the selectNode call for someone else's.
  if (next !== useNodeSelection.getState()) useNodeSelection.setState(next, true);
  const app = useAppStore.getState();
  if (app.selectedNodeId !== next.primary) app.selectNode(next.primary);
}

/**
 * While a box is being dragged the selection changes at every pointer move:
 * leave `primary` (and with it the Inspector) alone until the box is
 * released, when setNodeSelection settles it.
 */
export function setNodeSelectionLive(sel: NodeSelection): void {
  useNodeSelection.setState(sel, true);
}

useAppStore.subscribe((s, prev) => {
  if (s.imageStatus !== prev.imageStatus && (s.imageStatus === 'ready' || s.imageStatus === 'idle')) {
    // Another photo's graph. Node and edge ids repeat across photos ('dev',
    // 'e1'), so nothing may carry over by id.
    setNodeSelection(selectOnly(s.selectedNodeId));
    return;
  }
  if (s.graph === prev.graph && s.selectedNodeId === prev.selectedNodeId) return;
  const sel = useNodeSelection.getState();
  const next = reconcileSelection(sel, prev.graph, s.graph, s.selectedNodeId);
  if (next !== sel) setNodeSelection(next);
});
