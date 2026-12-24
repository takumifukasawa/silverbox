# Changelog

## [Unreleased]

### Added

- The interface is available in English and Japanese: Settings → Language
  (System follows the OS). Look files, file names and the CLI stay as they are.
- History: a section at the bottom of the Inspector lists the undo timeline of
  this session (all photos, newest on top). Clicking an entry jumps there; the
  undone entries stay until the next edit.
- Export color space "Adobe RGB (1998) compatible" for JPEG, PNG and TIFF, in the export dialog, per output, and as `--colorspace adobergb` in the CLI.
- Tone Curve: Region sliders (Highlights, Lights, Darks, Shadows) with three movable splits, applied before the point curve.
- Look files can hold up to 32 named snapshots of a photo's whole edit, in a
  new optional `snapshots` key (docs/sidecar-spec.md §3.4). Older versions
  ignore the key and keep it when they save.
- "Snapshots" menu in the toolbar: save the current edit under a name, then
  apply (one undo step), rename or delete it. Delete asks first.
- Soft proof: the Proof menu in the canvas bar clips the preview to sRGB or
  Display P3 and paints the pixels outside that color space magenta (the Gamut
  button turns the paint off). A view only: exports, scopes and look files do
  not change.
- Exported files with metadata "all" also record which output they were rendered
  from: `outputId`, the id of the output node, in the reproduction info (XMP)
  and in the CLI's `--json`.
- Compare view: a Wipe layout next to the two-pane one, with a draggable divider (Before, or the picked output, on the left; the current edit on the right).

### Changed

- The export dialog starts from the settings of the last export (quality, long
  edge, metadata, color space, sharpen, and the format of a multi-photo
  export), also after a restart. Settings changed without exporting are not
  kept.
- When the open photo's edits cannot be written, switching to another project
  or starting a new one is cancelled and a notice says why.
- The toolbar's star and flag buttons are off while a photo is loading.
- Dehaze now adapts to the photo: one strength factor per photo, measured from
  how much haze the photo has, multiplies the slider. The same value acts more
  strongly on a hazy photo and more gently on a clear one. **Saved looks with
  Dehaze other than 0 render differently from before**, on purpose, and a
  golden render of such a look reports the difference (`--check --update`
  accepts it). Looks with Dehaze 0 render exactly as before. The look files
  and their hashes do not change. Exported LUTs still include Dehaze, at the
  strength of the photo they were exported from.

### Fixed

- Edits made just before or while switching photos could be saved to the
  wrong photo's look file, or lost. Each edit now stays with its own photo.
- While a photo was loading, an external command confirmed for that photo could
  run for the previous one without asking.
- Photos added or removed just before opening another project, or starting a new
  one, were missing from the project's list on disk; two saves of one list could
  also land in the wrong order. A list that cannot be written is now reported and
  tried again, and leaving its project asks for the same action once more.
- Quitting, or closing the window, lost what had been changed in the last second
  before it. The window now closes after those changes are saved. When something
  cannot be saved it stays open and says what; closing again without another
  change discards it. With nothing to save it closes at once.
  With autosave off, unsaved edits are still discarded without a question.
- Escape on an open menu or list (Base tone, Presets, Snapshots, Shared look, Add
  node, the ▾ next to Open, a filmstrip photo's menu) closes only that menu. It
  used to leave compare, the filmstrip selection and inspect mode instead.
