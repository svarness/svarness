# @svarness/talk

## 0.4.1

### Patch Changes

- 39b171c: Keep the first voice note transcript in your message and
  omit repeated transcripts from replies after tool calls.

## 0.4.0

### Minor Changes

- fa247a3: Show Astra's transcript in place of a native voice note and
  keep the answer separate. Update the bundled Talk guide. Native
  transcription requires a CLI with `message_transform` and attachment
  `model_text`.

### Patch Changes

- 02ba0dd: Keep recording voice notes through gaps in Space repeats.
  Release Space to send, or press Enter if your terminal doesn't
  report key releases.
- 1071fcf: Show the time left for a voice note and the keys to send or
  cancel. Reaching the 20-minute limit does not stop or send the
  recording.

## 0.3.0

### Minor Changes

- 928858f: Show OpenAI’s 20-minute limit while recording and in
  `/talk status`. Native voice notes now require a CLI with
  `ctx.attachments`. Dictation is unchanged.

## 0.2.4

### Patch Changes

- a626dc6: Let Esc cancel dictation while it is still transcribing. It
  used to stop the running reply instead.

## 0.2.3

### Patch Changes

- 405f0c9: Point npm package pages, issue trackers and README links to
  the new svarness GitHub organisation.
- 65e0287: Show the recorder's error when PipeWire stops unexpectedly
  during dictation or a voice note.

## 0.2.2

### Patch Changes

- 734a33e: Show a package-specific preview image and short name in the
  extension catalogue.
- 4b78f65: Make extension shortcuts, report labels and error messages
  easier to scan.

## 0.2.1

### Patch Changes

- fc94101: Show command results as themed reports. Update the CLI to
  svarness 0.18.0 or later first.

## 0.2.0

### Minor Changes

- 8968de7: Choose Native audio in `/talk setup` to send a recording
  directly to GPT-6.3 Astra when you release Space. Switch between
  voice notes and editable dictation in F2 → Sandboxes and servers →
  Talk providers.

### Patch Changes

- 97ce06f: Protect stored provider keys across updates and preserve
  other providers when a configuration entry is invalid.

## 0.1.0

### Minor Changes

- a543b93: Install this extension separately with `svarness install`
  and run `/reload` to use it in an open session.
