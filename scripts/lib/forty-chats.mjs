/**
 * 40 realistic chats for sidebar tests ("Show more"): 34 in Recent tasks (one
 * pinned, one waiting for the user far down the list) and 8 in a workspace. Shared by
 * the e2e (JS) and mirrored by the shots scenario.
 */
export const TITLES = [
  'Fix the contact form email', 'Make the hero load faster', 'Add a CSV export for leads', 'Score leads by website age',
  'Rename my holiday photos by date', 'Landing page for a bakery', 'Check the plumber site on mobile', 'Write the yoga studio FAQ',
  'Find broken links on acme', 'Add Google reviews to the cafe site', 'Shrink the gallery images', 'Make the booking button bigger',
  'Draft an outreach email for roofers', 'Set up the dentist site menu', 'Compare two hosting plans', 'Turn the PDF menu into a page',
  'Add dark mode to the dashboard', 'Fix the footer on small phones', 'Write alt text for every image', 'Summarise last week in git',
  'Make a price table for the salon', 'Check SEO titles on all pages', 'Add a map to the contact page', 'Clean up the lead sheet',
  'Build a quote calculator', 'Move the blog to its own page', 'Translate the menu to Spanish', 'Add a newsletter signup',
  'Make a 404 page that helps', 'Speed up the font loading', 'Add opening hours to the footer', 'Test the checkout on iPhone',
  'Fix the logo on retina screens', 'Write a short About page', 'Add schema for the local business', 'Make the gallery swipe on phones',
  'Tidy the CSS variables', 'Add a cookie notice', 'Check the SSL certificate', 'Plan the next client site'
]

export function fortyChats(now = Date.now()) {
  const project = { id: 'p_e2e_ws', name: 'client-sites', path: '/tmp/helm-e2e-client-sites', color: '#5ba4f7' }
  const chats = {}
  TITLES.forEach((title, i) => {
    const id = `c_more_${String(i).padStart(2, '0')}`
    const t = now - i * 3_600_000
    chats[id] = {
      id,
      projectId: i >= 32 ? project.id : null,
      dir: i >= 32 ? project.path : `/tmp/helm-e2e-chats/${id}`,
      title,
      brain: 'claude',
      access: 'full',
      timeline: [{ kind: 'user', id: `u_${id}`, text: title, at: t }, { kind: 'text', id: `t_${id}`, text: 'Done.', done: true }],
      running: false,
      needsYou: i === 28,
      ...(i === 20 ? { pinned: true } : {}),
      createdAt: t,
      updatedAt: t
    }
  })
  return { projects: [project], chats, draft: { brain: 'claude', access: 'full' }, activeProjectId: null, helpers: {} }
}
