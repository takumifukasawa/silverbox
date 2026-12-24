/**
 * cliOutputPath (appStore.ts): the CLI's and the batch export's output name
 * for one input — `.jpg` unless a format says otherwise (docs/spec/
 * features-next-2.md G9). Both are pure string functions; the store
 * module imports cleanly here because `window` is undefined at import time.
 */
import { describe, it, expect } from 'vitest';
import { cliOutputPath, suffixExportPath } from './appStore';

describe('cliOutputPath', () => {
  it('keeps today’s .jpg name without a format', () => {
    expect(cliOutputPath('/p/DSC01.ARW', null)).toBe('/p/DSC01.jpg');
    expect(cliOutputPath('/p/DSC01.ARW', '/out/')).toBe('/out/DSC01.jpg');
    expect(cliOutputPath('/p/DSC01.ARW', null, 'jpeg')).toBe('/p/DSC01.jpg');
  });

  it('uses the extension of the format', () => {
    expect(cliOutputPath('/p/DSC01.ARW', null, 'tiff')).toBe('/p/DSC01.tif');
    expect(cliOutputPath('/p/DSC01.JPG', '/out', 'png')).toBe('/out/DSC01.png');
    expect(suffixExportPath(cliOutputPath('/p/DSC01.ARW', '/out', 'tiff'), 'web')).toBe('/out/DSC01-web.tif');
  });
});
