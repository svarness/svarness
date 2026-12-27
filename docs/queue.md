---
title: Queue and send now
description: Send messages and commands while the model is replying.
---

# Queue and send now

- _Enter_ queues a message until the current reply finishes. The queue
  above the composer shows the messages in order.
- _Ctrl+Enter_ sends the waiting messages together with their images,
  even with an empty composer. It interrupts the current request and
  asks the model to continue the unfinished task with your update. If
  you type a correction first, it goes last in the same request.
  Alt+Enter works on terminals that send Ctrl+Enter as Enter.
- Click _Send now_ to send just the queue without submitting what
  you're typing. When idle, Enter and Ctrl+Enter both send normally.
- With an empty composer, press _Up_ to edit the newest item or click
  the text of any item to edit it. Enter puts it back in place. Click
  _×_ to remove it.
- _Esc_ stops the newest foreground composer command, or the reply if
  none is running. The queue continues once both have finished.
- If a queued message fails to send (the model request errors before
  anything happened), it stays at the front of the queue and sending
  pauses until a turn ends without an error.

## Delivery

[Shell commands](shell.md#from-the-composer) run immediately, even
during a reply or another command. Automatic queue delivery waits for
foreground commands, not
[background tasks](shell.md#background-tasks). Send now redirects the
model without stopping a separate shell command.

After a reply, _Queue delivery_ in F2 sends one message per turn by
default. All together joins waiting messages in order. Commands run
separately and end a group, including when you use Send now.

Steering messages, including those from [agents](agents.md), can join
a reply after its current tool calls. F2 → Turns and queue → _Steering
delivery_ sends them together by default or one per tool step.

## Tool calls

A turn has no limit on tool rounds. One model response may make at
most 64 tool calls
([packages/model/src/protocol.ts](../packages/model/src/protocol.ts)).

## Commands during a reply

The command picker opens and Tab-completes during a reply. Commands
that change the conversation or session are queued like a message, can
be edited or removed the same way, and run in their place in the queue
once the turn ends; [commands](commands.md) lists them. While a panel
opened by a queued command is up, the rest of the queue waits; it goes
on when the panel closes (`queue_paused` in
[PanelQueue](../apps/terminal/src/extensions/panel-queue.svelte.ts)).

Source: [queue.svelte.ts](../packages/core/src/queue.svelte.ts)
(delivery), [queue.ts](../packages/domain/src/queue.ts) (modes and
defaults),
[packages/core/src/conversation.svelte.ts](../packages/core/src/conversation.svelte.ts)
(`enqueue`, `send_now`, sending after a turn),
[packages/model/src/protocol.ts](../packages/model/src/protocol.ts)
(where a steering message joins the request).
