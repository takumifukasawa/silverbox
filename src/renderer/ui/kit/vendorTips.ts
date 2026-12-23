/**
 * Japanese for the hover texts and accessible names vernia-ui writes itself (NumberField's "drag,
 * or click to type …", its ◂ ▸ buttons, Checkbox / Switch). vernia-ui 0.4 has them in English
 * only and takes no texts from outside, so while the UI is Japanese an observer rewrites those
 * attributes as they appear, and puts the English back when the language changes. The forms and
 * their Japanese: i18n/vendorTips.ts.
 */
import { currentLanguage, onLanguageChange } from '../../i18n';
import { japaneseVendorTip } from '../../i18n/vendorTips';

const ATTRIBUTES = ['title', 'aria-label'] as const;

/** Keeps vernia-ui's own texts under `root` in the UI language. Call once, before the first render. */
export function installVendorTips(root: HTMLElement): void {
  /** What was rewritten, so the English can come back: React does not write an unchanged prop again. */
  const originals = new Map<Element, Map<string, { english: string; japanese: string }>>();

  const translate = (el: Element) => {
    for (const name of ATTRIBUTES) {
      const english = el.getAttribute(name);
      const japanese = english && japaneseVendorTip(english);
      if (!japanese) continue;
      const kept = originals.get(el) ?? new Map();
      kept.set(name, { english, japanese });
      originals.set(el, kept);
      el.setAttribute(name, japanese);
    }
  };
  const translateUnder = (el: Element) => {
    translate(el);
    for (const child of el.querySelectorAll('.vn-num [title], .vn-toggle')) translate(child);
  };

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === 'attributes') translate(m.target as Element);
      else for (const node of m.addedNodes) if (node instanceof Element) translateUnder(node);
    }
    for (const el of originals.keys()) if (!el.isConnected) originals.delete(el);
  });

  const follow = () => {
    observer.disconnect();
    for (const [el, kept] of originals) {
      for (const [name, { english, japanese }] of kept) if (el.getAttribute(name) === japanese) el.setAttribute(name, english);
    }
    originals.clear();
    if (currentLanguage() !== 'ja') return;
    translateUnder(root);
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: [...ATTRIBUTES] });
  };
  onLanguageChange(follow);
  follow();
}
