import { describe, it, expect } from 'vitest';
import { exportFormatExtension, exportFormatFromPath, isExportFormat } from './exportFormat';

describe('export format', () => {
  it('maps each format to the extension a new file gets', () => {
    expect(exportFormatExtension('jpeg')).toBe('.jpg');
    expect(exportFormatExtension('png')).toBe('.png');
    expect(exportFormatExtension('tiff')).toBe('.tif');
  });

  it('reads the format from a path, case-insensitively', () => {
    expect(exportFormatFromPath('/x/a.jpg')).toBe('jpeg');
    expect(exportFormatFromPath('/x/a.JPEG')).toBe('jpeg');
    expect(exportFormatFromPath('/x/a.Png')).toBe('png');
    expect(exportFormatFromPath('/x/a.tif')).toBe('tiff');
    expect(exportFormatFromPath('/x/a.TIFF')).toBe('tiff');
    expect(exportFormatFromPath('/x/a-main.tif')).toBe('tiff');
  });

  it('returns null for anything else', () => {
    expect(exportFormatFromPath('/x/a.webp')).toBeNull();
    expect(exportFormatFromPath('/x/a')).toBeNull();
    expect(exportFormatFromPath('/x.tif/a')).toBeNull();
    expect(exportFormatFromPath('/x/a.tif.json')).toBeNull();
  });

  it('accepts only the three format names', () => {
    for (const v of ['jpeg', 'png', 'tiff']) expect(isExportFormat(v)).toBe(true);
    for (const v of ['jpg', 'tif', 'TIFF', '', null, 3, undefined]) expect(isExportFormat(v)).toBe(false);
  });
});
