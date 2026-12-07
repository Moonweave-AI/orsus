/**
 * The `check-your-visual-work` skill: the render, look, fix loop as a skill the skill registry lists next to the tools.
 * @module @moonweaveai/cantilune-experimental-render/skill
 */

import type { SkillRegistration } from '@moonweaveai/cantilune-skill'
import type { LookSettings } from './types.ts'

/** Name of the shipped skill. */
export const VISUAL_CHECK_SKILL = 'check-your-visual-work'

/** Routing description shown in the skill catalog. */
const DESCRIPTION = 'Check a diagram, chart, page, or any image you produce by looking at it before you deliver it. Load when the result is meant to be seen and the request names layout, labels, or content that must be visible.'

/** Skill body; `{{maxRounds}}` is replaced by `look.maxRounds`. */
const BODY = [
  '# Check your visual work',
  '',
  'Output that renders without an error can still be wrong: labels overlap, text is clipped, a series is missing, a page overflows. Look at it before you call it done.',
  '',
  '## Loop',
  '',
  '1. **Render.** Produce the image with `render` (or open the page or window you built). Note the output file name or path.',
  '2. **Look.** Call `look` with that result: `render:<name>`, the workspace path, `path.pdf#page=N`, a URL, or a window. Read the whole image first.',
  '3. **List defects against the request.** Write the request\'s requirements as a short list. For each, state whether the image meets it. A defect is a requirement the image does not meet: overlapping or clipped text, an unreadable label, a missing element, wrong data, a crowded or empty layout. Do not list taste preferences.',
  '4. **Zoom where unsure.** Call `look` again with `crop` on the suspect region (pixels of the full-size image, which every result states) so a small label or an overlap is read at full resolution.',
  '5. **Fix.** Change the source for every listed defect in one edit. Do not change anything that already meets the request.',
  '6. **Render again** and return to step 2.',
  '',
  '## Stop',
  '',
  '- Stop when the list is empty. Say which requirements you checked.',
  '- Stop after {{maxRounds}} rounds of render, look, and fix even if defects remain. Report the remaining defects plainly and deliver the best version; never claim a check you did not do.',
  '- Stop and report instead of retrying when `render` or `look` fails for a reason you cannot change (a renderer that is not installed, a service that is not mounted).',
  '',
  '## Rules',
  '',
  '- Judge only what `look` showed. Do not describe an image you have not looked at.',
  '- Look at the final version, not only at the one before your last fix.',
  '- A multi-page document needs one `look` per page that changed.',
].join('\n')

/**
 * Build the skill registration with the configured number of rounds.
 * @param settings - `look` settings that carry `maxRounds`.
 * @returns the registration for `ctx.skills.register()`.
 */
export function visualCheckSkill(settings: Pick<LookSettings, 'maxRounds'>): SkillRegistration {
  return {
    name: VISUAL_CHECK_SKILL,
    description: DESCRIPTION,
    content: BODY.replaceAll('{{maxRounds}}', String(settings.maxRounds)),
    source: 'bundled',
    invocation: { modelInvocable: true, userInvocable: true },
  }
}
