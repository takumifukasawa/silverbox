# Changelog

## [Unreleased]

### Added

- History: a section at the bottom of the Inspector lists the undo timeline of
  this session (all photos, newest on top). Clicking an entry jumps there; the
  undone entries stay until the next edit.
- Tone Curve: Region sliders (Highlights, Lights, Darks, Shadows) with three movable splits, applied before the point curve.
- Look files can hold up to 32 named snapshots of a photo's whole edit, in a
  new optional `snapshots` key (docs/sidecar-spec.md §3.4). Older versions
  ignore the key and keep it when they save. The screen for saving and
  applying snapshots is not there yet.
