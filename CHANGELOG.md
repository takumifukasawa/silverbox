# Changelog

## [Unreleased]

### Added

- Export color space "Adobe RGB (1998) compatible" for JPEG, PNG and TIFF, in the export dialog, per output, and as `--colorspace adobergb` in the CLI.
- Tone Curve: Region sliders (Highlights, Lights, Darks, Shadows) with three movable splits, applied before the point curve.
- Look files can hold up to 32 named snapshots of a photo's whole edit, in a
  new optional `snapshots` key (docs/sidecar-spec.md §3.4). Older versions
  ignore the key and keep it when they save. The screen for saving and
  applying snapshots is not there yet.
- Compare view: a Wipe layout next to the two-pane one, with a draggable divider (Before, or the picked output, on the left; the current edit on the right).
