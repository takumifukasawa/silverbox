# Changelog

## [Unreleased]

### Added

- Tone Curve: Region sliders (Highlights, Lights, Darks, Shadows) with three movable splits, applied before the point curve.
- Look files can hold up to 32 named snapshots of a photo's whole edit, in a
  new optional `snapshots` key (docs/sidecar-spec.md §3.4). Older versions
  ignore the key and keep it when they save. The screen for saving and
  applying snapshots is not there yet.

### Changed

- Dehaze now adapts to the photo: one strength factor per photo, measured from
  how much haze the photo has, multiplies the slider. The same value acts more
  strongly on a hazy photo and more gently on a clear one. **Saved looks with
  Dehaze other than 0 render differently from before**, on purpose, and a
  golden render of such a look reports the difference (`--check --update`
  accepts it). Looks with Dehaze 0 render exactly as before. The look files
  and their hashes do not change. Exported LUTs still include Dehaze, at the
  strength of the photo they were exported from.
