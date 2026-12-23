# Specifications from outside

These files are written by the other side and taken over as they are, except that the name of the platform is left out: `<PREFIX>` stands for the prefix of its variables and headers, which the server reads from `PLATFORM_PREFIX`. A new version replaces them in the pull request that changes the code.

| File | What | Version | Licence |
|---|---|---|---|
| [product-interface.md](product-interface.md) | Interface to a hosting platform: image and process, data, environment, heartbeat, mail | contract 2, as of 2026-12-22 | CC BY 4.0 |
| [vectors/product-v2.json](vectors/product-v2.json) | Test vectors for it | contract 2 | MIT |

The server implements it in `server/src/product.rs` and `server/src/step_back.rs`. It ignores `billing` and `limits` so far. Without such a platform, none of this is needed.
