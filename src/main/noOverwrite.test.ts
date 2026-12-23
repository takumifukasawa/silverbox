import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { checkDirWritable, claimWithoutOverwrite, isExportTempName, numberedPath, tempPathFor } from './noOverwrite';

describe('numberedPath', () => {
  it('keeps the path for n = 1 and inserts -n before the extension otherwise', () => {
    expect(numberedPath('/x/IMG.jpg', 1)).toBe('/x/IMG.jpg');
    expect(numberedPath('/x/IMG.jpg', 2)).toBe('/x/IMG-2.jpg');
    expect(numberedPath('/x/IMG-web.jpg', 12)).toBe('/x/IMG-web-12.jpg');
  });
  it('handles a dotted directory and a path without an extension', () => {
    expect(numberedPath('/a.b/IMG', 3)).toBe('/a.b/IMG-3');
    expect(numberedPath('/a.b/IMG.final.jpg', 2)).toBe('/a.b/IMG.final-2.jpg');
  });
});

describe('tempPathFor', () => {
  it('stays in the destination directory, is hidden, and keeps the extension', () => {
    const t = tempPathFor('/out/IMG.jpg');
    expect(t.startsWith('/out/.')).toBe(true);
    expect(t.endsWith('.jpg')).toBe(true);
    expect(t).not.toBe(tempPathFor('/out/IMG.jpg'));
  });
});

describe('isExportTempName', () => {
  it('matches the names tempPathFor makes, with or without an extension', () => {
    expect(isExportTempName(basename(tempPathFor('/out/IMG.jpg')))).toBe(true);
    expect(isExportTempName(basename(tempPathFor('/out/IMG-web.tif')))).toBe(true);
    expect(isExportTempName(basename(tempPathFor('/out/write-check')))).toBe(true);
  });
  it('leaves other names alone, hidden files and look-alikes included', () => {
    for (const name of ['IMG.jpg', '.IMG.jpg', '.hidden', 'IMG.silverbox-tmp-1-0123456789ab.jpg', '.IMG.jpg.silverbox-tmp-x-0123456789ab.jpg', '.IMG.jpg.silverbox-tmp-12-0123.jpg']) {
      expect(isExportTempName(name)).toBe(false);
    }
  });
});

describe('checkDirWritable', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'silverbox-writable-'));
  });
  afterEach(() => {
    chmodSync(dir, 0o755);
    rmSync(dir, { recursive: true, force: true });
  });

  it('is null for a writable folder and leaves nothing behind', async () => {
    expect(await checkDirWritable(dir)).toBe(null);
    expect(readdirSync(dir)).toEqual([]);
  });
  it('names the error for a read-only folder', async () => {
    chmodSync(dir, 0o555);
    expect(await checkDirWritable(dir)).toMatch(/EACCES|EPERM|read-only/i);
  });
  it('names the error for a missing folder', async () => {
    expect(await checkDirWritable(join(dir, 'missing'))).toMatch(/ENOENT/);
  });
});

describe('claimWithoutOverwrite', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'silverbox-nooverwrite-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const tmpWith = (content: string): string => {
    const p = tempPathFor(join(dir, 'IMG.jpg'));
    writeFileSync(p, content);
    return p;
  };

  it('claims the desired name when free and removes the temp file', async () => {
    const final = await claimWithoutOverwrite(tmpWith('a'), join(dir, 'IMG.jpg'));
    expect(final).toBe(join(dir, 'IMG.jpg'));
    expect(readFileSync(final, 'utf8')).toBe('a');
    expect(readdirSync(dir)).toEqual(['IMG.jpg']);
  });

  it('never overwrites an existing file: takes the next number instead', async () => {
    writeFileSync(join(dir, 'IMG.jpg'), 'original');
    writeFileSync(join(dir, 'IMG-2.jpg'), 'second');
    const final = await claimWithoutOverwrite(tmpWith('new'), join(dir, 'IMG.jpg'));
    expect(final).toBe(join(dir, 'IMG-3.jpg'));
    expect(readFileSync(join(dir, 'IMG.jpg'), 'utf8')).toBe('original');
    expect(readFileSync(join(dir, 'IMG-2.jpg'), 'utf8')).toBe('second');
    expect(readFileSync(final, 'utf8')).toBe('new');
    expect(readdirSync(dir).sort()).toEqual(['IMG-2.jpg', 'IMG-3.jpg', 'IMG.jpg']);
  });

  it('gives concurrent claims of the same name distinct files', async () => {
    const finals = await Promise.all([1, 2, 3, 4].map((i) => claimWithoutOverwrite(tmpWith(String(i)), join(dir, 'IMG.jpg'))));
    expect(new Set(finals).size).toBe(4);
    const contents = finals.map((f) => readFileSync(f, 'utf8')).sort();
    expect(contents).toEqual(['1', '2', '3', '4']);
    expect(readdirSync(dir).filter((n) => n.startsWith('.'))).toEqual([]);
  });

  it('treats a name differing only in case as taken on a case-insensitive filesystem', async () => {
    writeFileSync(join(dir, 'IMG.JPG'), 'camera original');
    const caseInsensitive = existsSync(join(dir, 'img.jpg'));
    const final = await claimWithoutOverwrite(tmpWith('export'), join(dir, 'IMG.jpg'));
    expect(readFileSync(join(dir, 'IMG.JPG'), 'utf8')).toBe('camera original');
    expect(final).toBe(caseInsensitive ? join(dir, 'IMG-2.jpg') : join(dir, 'IMG.jpg'));
  });

  it('removes the temp file and rethrows when the destination cannot be written', async () => {
    const tmp = tmpWith('x');
    await expect(claimWithoutOverwrite(tmp, join(dir, 'missing-subdir', 'IMG.jpg'))).rejects.toThrow();
    expect(existsSync(tmp)).toBe(false);
  });
});
