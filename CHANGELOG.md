# Changelog

## [Unreleased]

### Added

- Tone Curve: Region sliders (Highlights, Lights, Darks, Shadows) with three movable splits, applied before the point curve.
- Look files can hold up to 32 named snapshots of a photo's whole edit, in a
  new optional `snapshots` key (docs/sidecar-spec.md §3.4). Older versions
  ignore the key and keep it when they save.
- "Snapshots" menu in the toolbar: save the current edit under a name, then
  apply (one undo step), rename or delete it. Delete asks first.
