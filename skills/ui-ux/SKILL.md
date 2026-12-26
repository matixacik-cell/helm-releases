---
name: ui-ux-pro-max
description: Look up a color palette, font pairing, layout style or usability check in a small offline reference.
---

# Local design lookup

This Tinihero edition uses the upstream search engine with a small set of original examples.
Use Python 3 and the script inside this folder. Pick the closest topic and use a few concrete keywords.

```sh
python3 scripts/search.py "warm bakery" --domain color
python3 scripts/search.py "tables" --domain typography
python3 scripts/search.py "dashboard" --domain style
python3 scripts/search.py "keyboard" --domain ux
```

Use `-n 1` for one result. If the search finds nothing, say so and use the project's own guidance.
