---
'svarness': patch
---

Model requests now retry dropped connections before a response starts,
using the same retry budget as HTTP errors.
