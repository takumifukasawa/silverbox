/** For a screen that has to change the document or the photo's state to be seen: put it back unchanged. */
export const keep = (page, keys) =>
  page.evaluate((ks) => {
    const s = window.__storeForVerify.getState();
    window.__keptForI18n = Object.fromEntries(ks.map((k) => [k, s[k]]));
  }, keys);

export const putBack = (page) => page.evaluate(() => window.__storeForVerify.setState(window.__keptForI18n));
