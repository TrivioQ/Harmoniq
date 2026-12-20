---
'@harmoniq/client': minor
---

`loadModule()` rejects with an `IntegrityError` ("Integrity mismatch for header@1.1.0: …") when the browser refuses an `esm` module over its integrity hash, instead of the generic "Failed to fetch dynamically imported module"; health reports record that message.
