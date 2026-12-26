/**
 * Pi brains only (DeepSeek and every other non-Claude model), never Claude (Claude gets more freedom). Guidance that
 * saves wasted rounds, not a hard cap: quality comes first. Always sent, even with a personal ~/Helm/instructions.md:
 * a DeepSeek snake-game polish took
 * 17 minutes, 59 steps and only 4 edits, mostly re-checking screenshots.
 * Sits after the skills note, so it is read as the last word on checking. The page-check line:
 * DeepSeek runs the quick check while it builds and the full one once at the end; Claude keeps the skill's own steps.
 */
export const CHECKS_NOTE_PI = `## Checking your work
- Check the result once near the end, at desktop and phone width, and fix the real problems: 2 or 3 rounds is usually enough; if something is still truly broken, keep going and say why. No re-check after every small change; a problem that does not show up a second time: drop it instead of chasing it.
- Design skills (taste, design) for websites, pages, app screens and redesigns, not small tweaks. Follow a skill's design rules fully; only its checking steps follow this guidance.
- Page check (taste's consistency.mjs): \`--quick --widths 1440,390\` while building, the full check (all widths) once at the end. Give it \`timeout\` 300 at most; if it says STOPPED, run it once more, then report what was not checked.`
