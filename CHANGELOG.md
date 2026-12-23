# Changelog

## [Unreleased]

### Added

- History: a section at the bottom of the Inspector lists the undo timeline of
  this session (all photos, newest on top). Clicking an entry jumps there; the
  undone entries stay until the next edit.
- Export color space "Adobe RGB (1998) compatible" for JPEG, PNG and TIFF, in the export dialog, per output, and as `--colorspace adobergb` in the CLI.
- Tone Curve: Region sliders (Highlights, Lights, Darks, Shadows) with three movable splits, applied before the point curve.
- Look files can hold up to 32 named snapshots of a photo's whole edit, in a
  new optional `snapshots` key (docs/sidecar-spec.md §3.4). Older versions
  ignore the key and keep it when they save. The screen for saving and
  applying snapshots is not there yet.
- Compare view: a Wipe layout next to the two-pane one, with a draggable divider (Before, or the picked output, on the left; the current edit on the right).
### Changed
- Dehaze now adapts to the photo: one strength factor per photo, measured from
  how much haze the photo has, multiplies the slider. The same value acts more
  strongly on a hazy photo and more gently on a clear one. **Saved looks with
  Dehaze other than 0 render differently from before**, on purpose, and a
  golden render of such a look reports the difference (`--check --update`
  accepts it). Looks with Dehaze 0 render exactly as before. The look files
  and their hashes do not change. Exported LUTs still include Dehaze, at the
  strength of the photo they were exported from.
  ignore the key and keep it when they save.
- "Snapshots" menu in the toolbar: save the current edit under a name, then
  apply (one undo step), rename or delete it. Delete asks first.
