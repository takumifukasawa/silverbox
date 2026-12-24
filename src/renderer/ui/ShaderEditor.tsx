import { useEffect, useRef } from 'react';
import { useText } from '../i18n';
import { monaco } from './monacoSetup';
import { useAppStore } from '../store/appStore';

/**
 * Monaco WGSL editor for a custom node. Edits validate + apply 400ms after
 * typing stops (⌘⏎ applies immediately); a broken source shows its error
 * while the last valid shader keeps rendering.
 */
export function ShaderEditor({ nodeId, src }: { nodeId: string; src: string }) {
  const t = useText('inspector');
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  /** Timer of typed text not applied yet; undefined when there is none. */
  const debounceRef = useRef<number | undefined>(undefined);
  /** True while the sync effect below writes `src` into the editor: that change is not typing. */
  const syncingRef = useRef(false);
  /** The text this editor applied, until `src` changes — to it, when our own edit comes back. */
  const appliedRef = useRef<string | null>(null);
  const error = useAppStore((s) => s.shaderErrors[nodeId]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const editor = monaco.editor.create(host, {
      value: src,
      language: 'wgsl',
      theme: 'vs-dark',
      minimap: { enabled: false },
      fontSize: 12,
      lineNumbersMinChars: 3,
      scrollBeyondLastLine: false,
      automaticLayout: true,
      wordWrap: 'on',
      ariaLabel: t.shaderCodeName,
    });
    editorRef.current = editor;

    const cancelPending = () => {
      clearTimeout(debounceRef.current);
      debounceRef.current = undefined;
    };
    const apply = () => {
      cancelPending();
      appliedRef.current = editor.getValue();
      void useAppStore.getState().applyShaderSource(nodeId, appliedRef.current);
    };
    const sub = editor.onDidChangeModelContent(() => {
      // An outside source replaces the text, so typed text still waiting is
      // gone from the editor too: drop its timer, and start none.
      cancelPending();
      if (syncingRef.current) return;
      debounceRef.current = window.setTimeout(apply, 400);
    });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, apply);

    return () => {
      cancelPending();
      appliedRef.current = null;
      sub.dispose();
      editor.dispose();
      editorRef.current = null;
    };
    // recreate per node; external src changes (undo/load) are synced below
  }, [nodeId]); // eslint-disable-line react-hooks/exhaustive-deps

  // the editor is not made again when the language changes
  useEffect(() => {
    editorRef.current?.updateOptions({ ariaLabel: t.shaderCodeName });
  }, [t]);

  // Sync external source changes (undo/redo/sidecar load) into the editor
  // without clobbering an in-progress edit session: the focused editor, or
  // text typed since the last apply when only that apply is coming back.
  useEffect(() => {
    const editor = editorRef.current;
    const ownEdit = src === appliedRef.current;
    appliedRef.current = null;
    if (!editor || editor.hasTextFocus() || editor.getValue() === src) return;
    if (ownEdit && debounceRef.current !== undefined) return;
    syncingRef.current = true;
    try {
      editor.setValue(src);
    } finally {
      syncingRef.current = false;
    }
  }, [src]);

  return (
    <div className="shader-editor-block">
      <div className="shader-editor-note">
        {t.shaderCodeHint}
      </div>
      <div ref={hostRef} className="shader-editor" data-testid="shader-editor" />
      {error ? (
        <pre className="shader-error" data-testid="shader-error">
          {error}
        </pre>
      ) : (
        <div className="shader-status-ok" data-testid="shader-status-ok">
          {t.shaderCompiled}
        </div>
      )}
    </div>
  );
}
