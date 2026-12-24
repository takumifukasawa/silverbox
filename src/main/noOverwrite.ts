/**
 * No-overwrite file placement for the batch export (docs/spec/features-next.md
 * A5). The encoder writes to a hidden temp file in the destination directory
 * first, then this module gives it its final name with an operation that
 * FAILS when the name is already taken — never an exists-check followed by a
 * rename, which races any other writer (another photo of the same batch, or
 * a file created by something else meanwhile) and on macOS's case-insensitive
 * filesystems misses `IMG.JPG` vs `IMG.jpg` only when it checks the wrong
 * spelling. The filesystem itself is the arbiter, so its own case rules apply.
 *
 * Primary claim: `link(tmp, candidate)` (EEXIST when taken; the temp file is
 * unlinked afterwards). Filesystems without hard links (exFAT/FAT memory
 * cards) fall back to an exclusive create of the candidate (`wx`, EEXIST when
 * taken) that the temp file is then renamed over — a rename onto a
 * placeholder this process just created exclusively, so it can never replace
 * anyone else's file. Every failure removes the temp file (and a placeholder,
 * if one was created) before rethrowing, so an aborted export leaves nothing
 * half-written behind under a real name.
 */
import { randomBytes } from 'node:crypto';
import { link, open, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';

/** Give up after this many taken names — a directory with 10k `IMG-n.jpg` siblings is a bug, not a use case. */
const MAX_CLAIM_ATTEMPTS = 10_000;

/** `<stem>.<ext>` for n = 1, `<stem>-<n>.<ext>` otherwise (the spec's `[-<連番>]`). */
export function numberedPath(path: string, n: number): string {
  if (n <= 1) return path;
  const m = /^(.*?)(\.[^./\\]+)?$/.exec(path)!;
  return `${m[1]}-${n}${m[2] ?? ''}`;
}

/**
 * Hidden, unique temp path next to `finalPath`: same directory (so link/
 * rename stay on one filesystem) and same extension (so the encoder's own
 * extension-based format pick still sees `.jpg`/`.png`).
 */
export function tempPathFor(finalPath: string): string {
  const slash = finalPath.lastIndexOf('/');
  const dir = finalPath.slice(0, slash + 1);
  const name = finalPath.slice(slash + 1);
  const ext = /\.[^.]+$/.exec(name)?.[0] ?? '';
  return `${dir}.${name}.silverbox-tmp-${process.pid}-${randomBytes(6).toString('hex')}${ext}`;
}

/**
 * Whether a bare file name is one tempPathFor made: `.<name>.silverbox-tmp-
 * <pid>-<12 hex>[.<ext>]`. Normally such a file lives for one write; a
 * process killed mid-write leaves it behind, and its `.jpg`/`.tif`
 * extension would otherwise get it listed as a photo. Matches exactly this
 * pattern — other hidden files are not ours to hide.
 */
export function isExportTempName(name: string): boolean {
  return /^\..+\.silverbox-tmp-\d+-[0-9a-f]{12}(\.[^.]+)?$/.test(name);
}

/**
 * Whether `dir` takes a new file: create a temp file there exclusively and
 * remove it again (the batch export's check before it renders anything,
 * docs/spec/features-next.md A5). Null when it can; otherwise the error's
 * message (ENOENT, EACCES, EROFS, …). The probe uses tempPathFor's naming,
 * so a probe a crash leaves behind is skipped like any other temp file.
 */
export async function checkDirWritable(dir: string): Promise<string | null> {
  const probe = tempPathFor(join(dir, 'write-check'));
  try {
    const handle = await open(probe, 'wx');
    await handle.close();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  await unlinkQuietly(probe);
  return null;
}

function errCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | null)?.code;
}

async function unlinkQuietly(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch {
    // already gone — nothing to clean up
  }
}

/**
 * Move the finished `tmpPath` to `desiredPath`, or to the first free
 * `numberedPath(desiredPath, n)` (n = 2, 3, …). Returns the name it claimed.
 * The temp file never survives this call, success or failure.
 */
export async function claimWithoutOverwrite(tmpPath: string, desiredPath: string): Promise<string> {
  let useLink = true;
  try {
    for (let n = 1; n <= MAX_CLAIM_ATTEMPTS; n++) {
      const candidate = numberedPath(desiredPath, n);
      if (useLink) {
        try {
          await link(tmpPath, candidate);
          await unlinkQuietly(tmpPath);
          return candidate;
        } catch (err) {
          if (errCode(err) === 'EEXIST') continue;
          // No hard links on this filesystem (or some other refusal): retry
          // the SAME candidate with the exclusive-create path below. A
          // genuine error (missing directory, permissions) fails there too
          // and is rethrown from it.
          useLink = false;
        }
      }
      let placeholder;
      try {
        placeholder = await open(candidate, 'wx');
      } catch (err) {
        if (errCode(err) === 'EEXIST') continue;
        throw err;
      }
      await placeholder.close();
      try {
        await rename(tmpPath, candidate);
        return candidate;
      } catch (err) {
        await unlinkQuietly(candidate);
        throw err;
      }
    }
    throw new Error(`could not find a free file name for ${desiredPath}`);
  } finally {
    await unlinkQuietly(tmpPath);
  }
}
