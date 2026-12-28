---
title: Image attachments
description:
  Preview images in the terminal and attach them to messages.
---

# Image attachments

Drag a file into the terminal, paste its path, or type it. Accepted
forms: absolute, `~/`, relative to the workspace, quoted, escaped
spaces, `file://` URL.

- A path becomes a chip `[Image #1]` if it points to a regular file
  with a `.png`, `.jpg`, `.jpeg`, `.gif` or `.webp` extension and a
  matching image header. Otherwise it stays text.
- Chips are listed above the composer as
  `[Image #1] name.png • 214 KB`. Backspace right after a chip removes
  it.
- On Enter the images go to the model with the message. A new image
  needs a model that takes images. Earlier images do not prevent a
  text-only follow-up after switching models.
- An extension tool, such as an MCP server's, may send images back to
  the model. A model that takes no images gets a placeholder instead
  of failing.
- Settings (F2) also apply to extension images on each request. Block
  images (default Off) sends no images, attached or returned by a
  tool: each becomes `[Image not sent: images are blocked.]`, and a
  model that takes no images no longer fails.
- Resize images (default Off) sends a readable image unchanged if both
  sides are at most 2000 pixels and its base64 data is under 4.5 MiB.
  Otherwise it re-encodes the image as PNG or JPEG, reducing the
  dimensions as needed to fit both
  [limits](../packages/domain/src/limits.ts). If resizing fails, the
  model gets a note instead. The result is reused on later requests
  ([images/index.ts](../packages/model/src/images/index.ts),
  [images/resize.ts](../packages/model/src/images/resize.ts)).
- Rewinding restores the message’s images in order. A missing image
  becomes a named omission instead of a chip: `restore_attachments` in
  [packages/app/src/composer/attachments.ts](../packages/app/src/composer/attachments.ts).
- Sessions keep images up to 1 MB. A larger one is saved as name, type
  and size, and replayed to the model as `[image omitted: name]`.
- The demo (`svarness --demo`) answers an image with its type, size
  and dimensions. Its "Images" step puts `images/sample.png` in the
  workspace to attach.

Source:
[packages/app/src/composer/attachments.ts](../packages/app/src/composer/attachments.ts),
`user_content` in
[packages/model/src/protocol.ts](../packages/model/src/protocol.ts).

## Image previews

[Image display](settings.md#image-display) controls what you see, not
what the model receives. Rendering a preview doesn't call the model.
OpenTUI uses terminal graphics or coloured blocks.

- Click an image file link or a successful Read row to open the side
  panel. In the `@` picker, highlight a file and press Ctrl+G.
- In Markdown, `![Diagram](chart.png)` resolves beside the file you're
  previewing, or from the workspace in chat. Tab switches a Markdown
  file between the rendered preview and its source.
- For a remote image, click the load label to contact the displayed
  host. A linked badge has a separate link to its destination.
- Attachments keep their names when the image data isn't available.
  Tool images use the stored tool result and disappear if compaction
  removes it.

[Renderer](../apps/terminal/src/primitives/image.svelte) ·
[File previews](../packages/app/src/transcript/file-preview.ts)
