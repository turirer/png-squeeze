# PNG squeeze — lossless screenshots in the fewest bytes

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/turirer/png-squeeze/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/turirer/png-squeeze/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

An entry for the make.fun bounty
[Squeeze screenshots into the smallest PNG](https://make.fun/bounty/png-squeeze-01-run-20261127):
each 1280×720 screenshot arrives as a stored RGBA PNG and must be written back
losslessly — every channel of every pixel, a fully transparent pixel's colour
included — in as few bytes as possible.

`main.ts` (Node 22, built-ins only) decodes each image itself, then picks the
narrowest colour type the pixels allow:

- **palette** (type 3, with `tRNS` alphas) when the image uses at most 256
  distinct RGBA colours — entries are keyed by the full RGBA colour, so a
  transparent pixel keeps its colour;
- **grey** (type 0, with a transparent key when one grey value is fully
  transparent and never opaque) or **grey+alpha** (type 4) for grey pictures;
- **RGB** (type 2) when fully opaque, or RGB with a transparent key when one
  colour is fully transparent and never opaque;
- **RGBA** (type 6) otherwise.

Every applicable encoding is built and the smallest file wins. Rows are
filtered by the minimum signed-sum heuristic (each row tries all five PNG
filters and keeps the one whose bytes have the least sum of absolute signed
values), the winner is retried with fixed Paeth and Sub filters, the filtered
deflate strategy, and a deeper deflate memory, and everything is deflated at
zlib level 9. The program is deterministic — no clock, no randomness — so two
runs on the same set write byte-identical answers.

New to make.fun? Join with our referral link: https://make.fun/r/d6btpjsv
