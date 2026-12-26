# Where Helm's built-in skills come from

These folders ship inside Helm (`Resources/skills`, outside the asar, so the AI can read them). The version is fixed here. Updating is done by hand: copy the new files over, update the commit below, run `npm run e2e:starter-skills`.

| Folder | Source | Commit | Licence |
| --- | --- | --- | --- |
| `taste/` | https://github.com/Leonxlnx/taste-skill, folder `skills/taste-skill/` (version 2.5.1), unmodified except the time limits, Chrome and other changes below, plus the repo's `LICENSE` | `f6b76575f949707b4e3c37cd86cb44b0b98643e8` | MIT (`taste/LICENSE`) |
| `design/` | https://github.com/anthropics/skills, folder `skills/frontend-design/`, unmodified | `2c5958ecac7cee2b583967a2c4981d0f4a75c579` | Apache-2.0 (`design/LICENSE.txt`) |
| `ui-ux/` | https://github.com/nextlevelbuilder/ui-ux-pro-max-skill, folder `.claude/skills/ui-ux-pro-max/`, search engine only, plus the repo's `LICENSE`. Local examples and instructions are described below | `4f2dbb67e64969a9a30ab00742f2d55d66ddec2b` | MIT (`ui-ux/LICENSE`) |
| `writing/` | Written for Tinihero | none | Apache-2.0 (the repository's `LICENSE`) |
| `grill-me/` | https://github.com/mattpocock/skills, folder `skills/productivity/grilling/` (upstream's `grill-me` only forwards to it), unmodified, plus the repo's `LICENSE` | `4ae2317ddb22b046e26455e4f9c9b3aaaf62212d` | MIT (`grill-me/LICENSE`) |
| `diagnosing-bugs/` | https://github.com/mattpocock/skills, folder `skills/engineering/diagnosing-bugs/`, unmodified, plus the repo's `LICENSE` | `4ae2317ddb22b046e26455e4f9c9b3aaaf62212d` | MIT (`diagnosing-bugs/LICENSE`) |
| `pdf/` | https://github.com/anthropics/skills, folder `skills/pdf/`, unmodified | `2c5958ecac7cee2b583967a2c4981d0f4a75c579` | Apache-2.0 (`pdf/LICENSE.txt`) |
| `word/` | https://github.com/anthropics/skills, folder `skills/docx/`, unmodified except the changes below | `2c5958ecac7cee2b583967a2c4981d0f4a75c579` | Apache-2.0 (`word/LICENSE.txt`) |
| `excel/` | https://github.com/anthropics/skills, folder `skills/xlsx/`, unmodified except the changes below | `2c5958ecac7cee2b583967a2c4981d0f4a75c579` | Apache-2.0 (`excel/LICENSE.txt`) |
| `powerpoint/` | https://github.com/anthropics/skills, folder `skills/pptx/`, unmodified except the changes below | `2c5958ecac7cee2b583967a2c4981d0f4a75c579` | Apache-2.0 (`powerpoint/LICENSE.txt`) |

## What Helm changed in these copies

- `taste` leaves out the demo icon sheet and photo files, including thumbnails in JSON. The remaining photo records point to external sites. Credits for the UI examples remain in `assets/ui/icons/icons-credits.json`.
- `ui-ux` retains the upstream search engine in `scripts/core.py` with the style threshold adjusted for three examples. Tinihero supplies its own small reference tables, command and instructions. The upstream catalogues, examples, tests and generators are omitted.
- `word`, `excel` and `powerpoint` omit the schema collections. The validator reports skipped XSD checks and still runs its other checks. To run schema checks as well, supply a licensed schema tree at `scripts/office/schemas` inside the skill. The expected paths are in `scripts/office/validators/base.py`.


Time limits, so a script can never wait forever, the taste skill's Chrome handling, and the changes under "So the AI is not left guessing". Reapply them after updating a skill from upstream (`src/main/skills/taste-chrome.test.ts` fails until the Chrome ones are back).

- `taste/scripts/photos.mjs`: `toWebp` and `cropFile` run ffmpeg through one `runFfmpeg` helper, on temp files instead of stdin/stdout pipes, with `-nostdin`, a 60-second limit and SIGKILL (a test may shorten it with `TASTE_FFMPEG_TIMEOUT_MS`). When it fails the JPEG stays. Why: `spawnSync` with a large `input` can freeze forever on macOS.
- `taste/scripts/{consistency,effects,gate,icons,moments,perf,shoot}.mjs`: every `taskkill` call has a 15-second limit.
- `taste/scripts/{consistency,effects,gate,icons,moments,perf,shoot}.mjs` and `taste/assets/layout/check.mjs`: `inProject` never puts Chrome's profile in the project. A `--profile` inside the project (the skill suggests `.taste-skill/chrome-check`), or a relative one, becomes `<OS temp>/taste-skill-chrome/<script>-<pid>`, removed when the script exits. A folder there whose PID is gone (a killed run) is removed by the next run. Why: 600+ profile files a run were counted as the task's edits and synced to other people in a shared folder.
- `taste/scripts/consistency.mjs`:
  - A crashed page (`Inspector.targetCrashed`), a page that has not answered a ping for 20 s (`TASTE_STALL_MS`) or a closed Chrome fails every waiting call at once. The check stops with one `STOPPED:` line and exit 2, and Chrome is killed without the 5-second wait. Why: after a tab crash the check sat at 0% CPU for up to 10 minutes (the 600-second `prescroll` call).
  - The first width runs alone (later widths reuse what it read). Then the other widths run side by side, 4 at a time (`TASTE_PARALLEL`; 1 = one after another, as upstream), each with its own helper tab. The first width's extra passes, the 320 walk and the sweep's widths run alongside. The menu-toggle and slow-line passes are claimed before they wait, so each still runs once. On a real page the findings were the same as one after another.
  - Next to its report it writes `.taste-skill/.gitignore` (`*`, except `waivers.json` and `build.json`), so its 100+ report and picture files are not counted as edits or synced.
- `{word,excel,powerpoint}/scripts/office/soffice.py`: `run_soffice` defaults to 120 seconds, the gcc shim build has 60.
- `{word,excel,powerpoint}/scripts/office/validators/redlining.py`: the two `git diff` calls have 60 seconds.
- `powerpoint/scripts/thumbnail.py`: `pdftoppm` has 120 seconds.

### So the AI is not left guessing

Each of these answers a real stall. `src/main/skills/office-scripts.test.ts` and `src/main/skills/taste-budget.test.ts` fail until they are back.

- `{word,excel,powerpoint}/scripts/office/helpers/defused_fallback.py` (new file, the same in all three): a standard-library stand-in for the `defusedxml` package. Like that package with its default settings it refuses a document that declares entities or points at an external one; the parse itself is Python's own.
- The scripts that import `defusedxml` now fall back to that stand-in when the package is not installed (`try: import defusedxml... except ModuleNotFoundError:`): `word/scripts/{comment,merge_runs}.py`, `powerpoint/scripts/{clean,thumbnail}.py` and, in all three skills, `scripts/office/validate.py` and `scripts/office/validators/{base,docx,redlining}.py`. Why: on a Mac with plain Python `comment.py` ended in `ModuleNotFoundError: No module named 'defusedxml'`. With the package installed nothing changes.
- `{word,excel,powerpoint}/scripts/office/validate.py`: without the `lxml` package (its XSD checks have no standard-library stand-in) it prints one line naming the package and the command to add it, exit 2, instead of a traceback.
- `word/SKILL.md`: one comment line under the `validate.py` command says it needs `lxml` and what to do without it.
- `taste/scripts/consistency.mjs`: one line on stderr before the work starts, with the number of widths and a time budget ("up to about N minutes, and it may print nothing until the report") and "run it once per round of changes".
- `taste/SKILL.md` (step with the checker commands): one sentence, run the checker once per round of changes, never twice in a row on an unchanged page.

Chrome's profile never goes in the project (reapply after an update too):

- `taste/SKILL.md` and `taste/references/{scenes,layout-v4,effects-objects,moments,icons}.md`: the check commands no longer pass `--profile`, and the text says to leave it out (each script then uses its own folder in the OS temp folder). Upstream told the AI it could use the project's `.taste-skill` folder; one run of that left a 130 MB Chrome profile (2,263 files) in a shared project, and Work together committed it.
- Every taste script that starts Chrome (`taste/scripts/{consistency,effects,gate,icons,moments,perf,shoot}.mjs`, `taste/assets/layout/check.mjs`, `taste/assets/scenes/_demo/shoot.mjs`, `taste/assets/objects/product-render/make-posters.mjs`, `taste/assets/backgrounds/check.mjs`): `inProject` turns a `--profile` inside the project (or a relative one) into `<OS temp>/taste-skill-chrome/<script>-<pid>`, removed when the script exits. Upstream put it in `.taste-skill/chrome-<script>`. `src/main/skills/taste-profile.test.ts` fails if this is lost, or if another built-in skill starts a browser.
- Work together holds `.taste-skill/` and any Chrome profile back on its own as well (`src/main/together/flood.ts`), so a skill that misbehaves still shares nothing.

Names, one-line descriptions and which personal skills each one replaces: `src/shared/starter-skills.ts`.
