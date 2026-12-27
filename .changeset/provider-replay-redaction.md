---
'svarness': patch
---

Resume sessions without sending damaged reasoning signatures back to
the model. Svarness keeps encrypted reasoning intact and masks
detected secrets in saved summaries, tool arguments and results.
Sessions saved with the previous signature format keep their text and
completed tool calls, but their provider signatures are not replayed.
