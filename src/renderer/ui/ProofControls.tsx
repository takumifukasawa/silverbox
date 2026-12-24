import { useAppStore } from '../store/appStore';
import { useProofViewStore } from '../store/proofViewStore';
import type { ProofSpace } from '../engine/color/softProof';
import { useText } from '../i18n';
import { Button, Select } from './kit';

/** The soft proof part of the canvas bar: which color space the preview proofs, and the gamut warning. */
export function ProofControls() {
  const t = useText('canvas');
  const proof = useProofViewStore((s) => s.proof);
  const setSpace = useProofViewStore((s) => s.setSpace);
  const toggleGamutWarning = useProofViewStore((s) => s.toggleGamutWarning);
  // The grayscale view replaces the proof (graphRenderer.ts's render()).
  const grayscaleView = useAppStore((s) => s.grayscaleView);
  return (
    <>
      <Select
        data-testid="proof-space"
        aria-label={t.proof}
        title={t.proofTip}
        disabled={grayscaleView}
        value={proof?.space ?? ''}
        onChange={(ev) => setSpace((ev.target.value || null) as ProofSpace | null)}
      >
        <option value="">{t.proofOff}</option>
        <option value="srgb">{t.proofSrgb}</option>
        <option value="p3">{t.proofP3}</option>
      </Select>
      {proof && (
        <Button
          data-testid="proof-gamut-warning"
          onClick={toggleGamutWarning}
          disabled={grayscaleView}
          aria-pressed={proof.gamutWarning}
          tip={t.gamutWarningTip}
        >
          {t.gamutWarning}
        </Button>
      )}
    </>
  );
}
