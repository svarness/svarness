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

## Send images to a model

Press Enter to send the message and its images. Use a model that
accepts images for new attachments. After switching to a text-only
model you can continue in text. Tool images, including those from MCP
servers, become placeholders for text-only models.

## Block or resize images

These F2 settings apply to both attachments and images returned by
tools on each request:

- Block images (default Off) replaces each image with
  `[Image not sent: images are blocked.]`.
- Resize images (default Off) sends a readable image unchanged if both
  sides are at most 2000 pixels and its base64 data is under 4.5 MiB.
  Otherwise it re-encodes the image as PNG or JPEG, reducing the
  dimensions as needed to fit both
  [limits](../packages/domain/src/limits.ts). If resizing fails, the
  model gets a note instead. The result is reused on later requests
  ([images/index.ts](../packages/model/src/images/index.ts),
  [images/resize.ts](../packages/model/src/images/resize.ts)).

## Restore images from a session

[Rewinding](../packages/app/src/composer/attachments.ts) restores
images in order and names any that are missing.
[Sessions](../packages/store/src/history/transcript.ts) keep images up
to 1 MiB. For larger ones, they keep the name, type and size and send
`[image omitted: name]` on replay.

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
