/**
 * Driving the UI kit (src/renderer/ui/kit/) from verify scripts. Every helper takes a Playwright
 * locator for either the control itself (its data-testid) or anything around exactly one of them
 * (a `.param-row`, a section), so a script says WHICH control and the helper knows HOW to drive it.
 *
 * NumberField (vernia-ui): a click opens a text entry, Enter commits it; a drag changes the value;
 * the field is a `[role=spinbutton]` box inside `.sb-num` (the kit wrapper, which also carries the
 * data-testid and `data-value`). Checkbox / Switch: a button with role checkbox / switch and
 * aria-checked; a native checkbox still works.
 */

/** The kit NumberField wrapper; `.sb-num` count = number fields in a panel. */
export const NUMBER_FIELD = '.sb-num';
const TOGGLE = '[role="checkbox"], [role="switch"], input[type="checkbox"]';

/** `locator` itself when it matches `selector`, else its one descendant that does. */
function resolve(locator, selector) {
  return locator.and(locator.page().locator(selector)).or(locator.locator(selector)).first();
}

export const numberField = (locator) => resolve(locator, NUMBER_FIELD);

/** Types `value` into the field (click → text entry → Enter), as a user would. */
export async function setNumber(locator, value) {
  const field = numberField(locator);
  await field.scrollIntoViewIfNeeded();
  await field.locator('[role="spinbutton"], [role="slider"]').click();
  const input = field.locator('input');
  await input.waitFor({ state: 'visible', timeout: 5_000 });
  await input.fill(String(value));
  await input.press('Enter');
  await input.waitFor({ state: 'detached', timeout: 5_000 });
}

/** The field's committed value (the wrapper's data-value), as a number. */
export async function readNumber(locator) {
  return Number(await numberField(locator).getAttribute('data-value'));
}

/** The value as the field shows it (formatted to its precision, without the unit). */
export async function readNumberText(locator) {
  const field = numberField(locator);
  return field.locator('.vn-num-text').evaluate((el) => {
    let text = '';
    for (const node of el.childNodes) if (node.nodeType === Node.TEXT_NODE) text += node.textContent;
    return text.trim();
  });
}

/** Focuses the field's box (for key presses). */
export async function focusNumber(locator) {
  const box = numberField(locator).locator('[role="spinbutton"], [role="slider"]');
  await box.scrollIntoViewIfNeeded();
  await box.focus();
}

/**
 * Drags the field `dx` px sideways in one gesture (press, `steps` moves, release): one drag, one
 * undo entry. The press lands on the value line when the field has a bar (a relative drag from
 * the value), else at the centre, and never on the ◂ ▸ step buttons at the ends.
 */
export async function dragNumber(page, locator, dx, { steps = 8 } = {}) {
  const field = numberField(locator);
  await field.scrollIntoViewIfNeeded();
  const box = await field.boundingBox();
  if (!box) throw new Error('dragNumber: the number field is not visible');
  const line = await field.locator('.vn-num-line').boundingBox().catch(() => null);
  const inset = Math.min(20, box.width / 4);
  const x0 = Math.min(box.x + box.width - inset, Math.max(box.x + inset, line ? line.x : box.x + box.width / 2));
  const y = box.y + box.height / 2;
  await page.mouse.move(x0, y);
  await page.mouse.down();
  await page.mouse.move(x0 + dx, y, { steps });
  await page.mouse.up();
}

/**
 * One drag through several `values` of a ranged, linear field: press, a stop at each value's
 * position, release. The press is away from the value line, so the field follows the pointer.
 */
export async function dragNumberThrough(page, locator, values) {
  const field = numberField(locator);
  await field.scrollIntoViewIfNeeded();
  const box = await field.boundingBox();
  if (!box) throw new Error('dragNumberThrough: the number field is not visible');
  const [value, min, max] = await field
    .locator('[role="spinbutton"], [role="slider"]')
    .evaluate((el) => ['now', 'min', 'max'].map((k) => Number(el.getAttribute(`aria-value${k}`))));
  const xAt = (v) => box.x + ((v - min) / (max - min)) * box.width;
  const y = box.y + box.height / 2;
  await page.mouse.move(value > (min + max) / 2 ? box.x + box.width * 0.25 : box.x + box.width * 0.75, y);
  await page.mouse.down();
  for (const v of values) await page.mouse.move(xAt(v), y);
  await page.mouse.up();
}

const toggle = (locator) => resolve(locator, TOGGLE);

export async function isChecked(locator) {
  const el = toggle(locator);
  const native = await el.evaluate((n) => n.tagName === 'INPUT');
  return native ? el.isChecked() : (await el.getAttribute('aria-checked')) === 'true';
}

/** Clicks the toggle when it is not already `checked`; throws when the click did not change it. */
export async function setChecked(locator, checked) {
  if ((await isChecked(locator)) === checked) return;
  const el = toggle(locator);
  await el.scrollIntoViewIfNeeded();
  await el.click();
  // the state may follow a store update, a moment after the click
  const deadline = Date.now() + 5_000;
  while ((await isChecked(locator)) !== checked) {
    if (Date.now() > deadline) throw new Error(`setChecked: the toggle did not become ${checked ? 'checked' : 'unchecked'}`);
    await locator.page().waitForTimeout(50);
  }
}

/** The chosen item's value of a kit Segmented (`locator` = its data-testid), or null. */
export async function readSegment(locator) {
  const chosen = locator.locator('[role="radio"][aria-checked="true"]');
  return (await chosen.count()) === 0 ? null : chosen.getAttribute('data-value');
}

/** Clicks the item with this value in a kit Segmented. */
export async function chooseSegment(locator, value) {
  await locator.locator(`[role="radio"][data-value="${value}"]`).click();
}
