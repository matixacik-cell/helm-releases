/**
 * The "New site" gallery: template categories and templates (the Sites
 * gallery, written for the small owner-run businesses).
 * Picking one fills the composer with its brief; nothing is sent until the user
 * presses Send. Covers are rendered once by `scripts/site-templates/render.mjs`
 * from `scripts/site-templates/pages/<id>.html` into `thumbs/` (only the images ship).
 *
 * Every icon in one list is different (guarded by templates.test.ts).
 */
import type { ComponentType } from 'react'
import {
  Calculator,
  Camera,
  Club,
  Flame,
  Leaf,
  Package,
  PenTool,
  ReceiptText,
  Rocket,
  Scissors,
  Sprout,
  Ticket,
  TrendingUp,
  Truck,
  Wrench,
  type LucideProps
} from 'lucide-react'

export type SiteCategory = 'landing' | 'local' | 'portfolio' | 'dashboard' | 'internal' | 'game'

/** The tabs (words only: six fit in the composer's width). */
export const SITE_CATEGORIES: readonly { id: SiteCategory; label: string }[] = [
  { id: 'landing', label: 'Landing pages' },
  { id: 'local', label: 'Local business' },
  { id: 'portfolio', label: 'Portfolios' },
  { id: 'dashboard', label: 'Dashboards' },
  { id: 'internal', label: 'Internal tools' },
  { id: 'game', label: 'Games' }
]

export interface SiteTemplate {
  id: string
  name: string
  /** The second half of the caption: "Northline · SaaS launch page". */
  kind: string
  category: SiteCategory
  icon: ComponentType<LucideProps>
  /** What goes into the composer after the Sites chip. */
  brief: string
}

/** Shared last paragraph: the house rules every brief ends with. */
const RULES =
  'Requirements: works well on phones and desktop (check 390 px and 1440 px wide), real buttons with hover and pressed states, real copy (no lorem ipsum), fast to load. Keep motion restrained: short fades and small lifts only. No gradients, no glowing effects, no stock AI look.'

export const SITE_TEMPLATES: readonly SiteTemplate[] = [
  /* ---------------------------------------------------------------- landing pages */
  {
    id: 'northline',
    name: 'Northline',
    kind: 'SaaS launch page',
    category: 'landing',
    icon: ReceiptText,
    brief: `Build a launch page for Northline, an invoicing app for small contractors: send an estimate from the truck, turn it into an invoice, get paid by card.

Visual style: off-white background, near-black text, one cobalt blue accent, clean sans-serif type with big confident headings, crisp 1px borders and solid offset shadows for depth.

Sections: top navigation with Log in and Start free, a hero with the headline "Send the estimate before you leave the driveway" and a product preview (an invoice card built in HTML), a strip of trade logos, three features (estimates, card payments, reminders), pricing with three plans, a short FAQ and a footer.

Interactions: the pricing switch flips between monthly and yearly, FAQ rows open and close, the hero buttons scroll to pricing.

${RULES}`
  },
  {
    id: 'fieldnote',
    name: 'Fieldnote',
    kind: 'App waitlist',
    category: 'landing',
    icon: Sprout,
    brief: `Build a waitlist page for Fieldnote, a calm notes app for gardeners and farmers-market growers: log what you planted, when, and how it did.

Visual style: warm paper background, forest green with a little terracotta, serif headlines and a plain sans for body text, generous spacing, simple line illustrations instead of photos.

Sections: navigation, a hero with the headline "A quiet notebook for everything you plant" and an email signup, a phone mockup showing a planting log, three reasons people love it, one grower quote, a live-looking waitlist count, and a footer.

Interactions: the email form checks the address and shows a friendly "You're on the list" message (no real backend; keep it in the page), the phone mockup's log entries can be tapped open.

${RULES}`
  },
  {
    id: 'tidewater',
    name: 'Tidewater',
    kind: 'Event landing page',
    category: 'landing',
    icon: Ticket,
    brief: `Build a landing page for the Tidewater Food & Music Fest, a one-day festival on a harbor front.

Visual style: deep navy, coral and sand, bold tight sans-serif headings, big date and place right at the top, flat illustrated shapes for water and boats.

Sections: a hero with the date, place and Get tickets button, the music lineup as a grid, food vendors, a schedule timeline for the day, two ticket types with prices, a simple map of the grounds, and a footer with parking and accessibility notes.

Interactions: the schedule can switch between Main stage and Dock stage, ticket cards have a quantity picker that updates the total, the Get tickets button scrolls to tickets.

${RULES}`
  },
  /* ---------------------------------------------------------------- local business */
  {
    id: 'oak-and-ember',
    name: 'Oak & Ember',
    kind: 'Restaurant',
    category: 'local',
    icon: Flame,
    brief: `Build a website for Oak & Ember, a wood-fired neighborhood restaurant.

Visual style: charcoal and cream with an ember orange accent, an elegant serif for headings, warm and quiet, food shown with simple illustrated shapes until real photos arrive.

Sections: navigation with a Reserve a table button, a hero with the headline "Everything on the menu meets the fire first", the menu (starters, from the fire, desserts) with prices, hours and address with a Get directions link, private events, three guest reviews, and a footer with phone and Instagram.

Interactions: the menu has tabs for Dinner, Brunch and Drinks, the reservation button opens a simple booking form (date, time, party size) that confirms on the page, the phone number is a tap-to-call link.

${RULES}`
  },
  {
    id: 'brightline',
    name: 'Brightline',
    kind: 'Plumbing & heating',
    category: 'local',
    icon: Wrench,
    brief: `Build a website for Brightline Plumbing & Heating, a family-run local trade business.

Visual style: white, deep navy and a safety yellow accent, strong sans-serif type, big tappable buttons, trust first.

Sections: a top bar with the phone number and "24/7 emergency service", a hero with the headline "Burst pipe or no heat? We can be there today.", "Call now" and "Book online" buttons plus badges (licensed, insured, 4.9 stars from 600+ reviews), six services, the towns they cover, how it works in three steps, customer reviews, a financing note, and a footer with license number and hours.

Interactions: the phone number is a tap-to-call link everywhere, Book online opens a short form (name, phone, what is wrong, preferred time) that confirms on the page, the service area list has a search box.

${RULES}`
  },
  {
    id: 'still-water',
    name: 'Still Water',
    kind: 'Yoga studio',
    category: 'local',
    icon: Leaf,
    brief: `Build a website for Still Water Yoga, a small neighborhood yoga studio.

Visual style: sand and sage green with deep olive text, soft rounded type, simple line art of poses, lots of calm space.

Sections: navigation with Book a class, a hero with "Slow down for an hour. Breathe like you mean it." and the intro offer, the weekly class schedule (day, time, class, teacher, level), intro pricing in three cards, the teachers, studio address and hours, and a footer.

Interactions: the schedule filters by day and by level, each class row has a Book button that opens a small sign-up form and confirms on the page, pricing cards highlight on hover.

${RULES}`
  },
  /* ---------------------------------------------------------------- portfolios */
  {
    id: 'mara-lind',
    name: 'Mara Lind',
    kind: 'Photographer portfolio',
    category: 'portfolio',
    icon: Camera,
    brief: `Build a portfolio site for Mara Lind, a wedding and portrait photographer.

Visual style: near-black background, off-white text, a muted brass accent, an elegant serif with small-caps labels; the photos do the talking, so the layout stays quiet. Use tasteful placeholder blocks where photos will go, sized like real photos.

Sections: minimal navigation, a full-width hero image, a masonry gallery of 8 to 10 shoots with captions (couple and place), three packages with prices, one client testimonial, an inquiry form (names, date, venue, message) and a footer.

Interactions: clicking a photo opens it large with next and previous arrows and Escape to close, the gallery filters by Weddings, Portraits and Elopements, the inquiry form confirms on the page.

${RULES}`
  },
  {
    id: 'owen-pike',
    name: 'Owen Pike',
    kind: 'Designer portfolio',
    category: 'portfolio',
    icon: PenTool,
    brief: `Build a portfolio site for Owen Pike, a product designer.

Visual style: light background, ink text, one signal red accent, a clean sans with a monospace for labels and metadata, case studies shown as small UI mockups built in HTML.

Sections: a header with an "Available from March" tag, a short intro statement, four case study cards (a checkout, a mobile app, a dashboard, a booking flow) each with role, year and result like "+18% conversion", an about section with a client list, a contact block and a footer.

Interactions: case study cards open a detail view with the problem, what changed and the result, the email address copies to the clipboard with a small "Copied" note.

${RULES}`
  },
  /* ---------------------------------------------------------------- dashboards */
  {
    id: 'ledger',
    name: 'Ledger',
    kind: 'Sales dashboard',
    category: 'dashboard',
    icon: TrendingUp,
    brief: `Build Ledger, a sales dashboard for a small online store, with realistic sample data.

Visual style: light gray app background, white cards with 1px borders, ink text, teal and amber for data, tabular numbers, dense but calm like a real product.

Layout: a left sidebar, a top bar with a date range picker and search, four KPI cards (revenue, orders, average order, refund rate) with small sparklines, a large revenue chart, top products, sales by channel, and a recent orders table.

Interactions: the date range (7, 30, 90 days) updates every number and chart, chart points show a tooltip on hover, the orders table sorts by column and searches by customer.

${RULES}`
  },
  {
    id: 'harbor',
    name: 'Harbor',
    kind: 'Bookings dashboard',
    category: 'dashboard',
    icon: Scissors,
    brief: `Build Harbor, a bookings dashboard for a hair salon and barbershop, with realistic sample data.

Visual style: dark theme (near-black background, slightly lighter cards), soft white text, a warm coral accent and a cool blue second color, compact and readable.

Layout: a sidebar, today's calendar as a day view with one column per stylist and colored appointment blocks (client, service, time), a right panel with upcoming appointments, no-shows and today's revenue, and a bar chart of bookings this week.

Interactions: clicking an appointment opens its details with Check in and Cancel, the day can move forward and back, a New booking button opens a form that adds a block to the calendar.

${RULES}`
  },
  /* ---------------------------------------------------------------- internal tools */
  {
    id: 'dispatch',
    name: 'Dispatch',
    kind: 'Crew job board',
    category: 'internal',
    icon: Truck,
    brief: `Build Dispatch, an internal job board for a small landscaping and plumbing crew business, with realistic sample jobs.

Visual style: light warm gray, ink text, green for done and amber for waiting, plain and fast, made for a tablet in a truck as much as a desk.

Layout: a top bar with the company name, search and a New job button, filter chips per crew, and a board with four columns (New requests, Scheduled, In progress, Done) of job cards showing customer, address, job type, crew and date.

Interactions: cards drag between columns, New job opens a form that adds a card, search and crew chips filter the board, everything is saved in the browser so a refresh keeps it.

${RULES}`
  },
  {
    id: 'stockroom',
    name: 'Stockroom',
    kind: 'Inventory tracker',
    category: 'internal',
    icon: Package,
    brief: `Build Stockroom, an inventory tracker for a small coffee roaster and shop, with realistic sample items.

Visual style: off-white, deep green text, red only for low stock, a dense and tidy data table like a real back-office tool.

Layout: a sidebar, a header with Add item and Export CSV, a summary strip (items, low stock, on order, stock value), a filter bar, a table (SKU, item, category, on hand with a small bar, reorder point, supplier, status) and a side drawer with one item's details.

Interactions: the table sorts and filters, clicking a row opens the drawer where stock can be adjusted, low-stock rows are flagged, Export CSV downloads the current view, data is saved in the browser.

${RULES}`
  },
  {
    id: 'quote',
    name: 'Quote',
    kind: 'Estimate builder',
    category: 'internal',
    icon: Calculator,
    brief: `Build Quote, an estimate builder for contractors (a roofing company as the sample).

Visual style: white, slate and one blue accent, a sans with tabular numbers, a two-pane app: editor on the left, a paper-style estimate preview on the right.

Layout: customer details, a line items table (description, quantity, rate, amount), add line, discount, tax, notes, and a live preview with the company letterhead, items, totals, a signature line and a Pay deposit button.

Interactions: every edit updates the preview and totals at once, lines can be removed and reordered, Print opens a clean print view of just the estimate, the draft is saved in the browser.

${RULES}`
  },
  /* ---------------------------------------------------------------- games */
  {
    id: 'pairs',
    name: 'Pairs',
    kind: 'Memory card game',
    category: 'game',
    icon: Club,
    brief: `Build Pairs, a memory card matching game that runs in the browser.

Visual style: cream background, a bold but tasteful palette (tomato, mustard, teal, ink), rounded type, cards with a patterned back and simple drawn shapes on the front (no emoji).

Screen: the title, a stats bar (moves, time, best), a 4 x 4 grid of cards with a 6 x 6 option, Restart, how to play, and a small leaderboard of best times.

Interactions: cards flip with a short 3D turn, two unmatched cards flip back after a moment, matched pairs stay up and dim, the timer starts on the first flip, a win shows moves and time and saves the best score in the browser, works with touch and keyboard.

${RULES}`
  },
  {
    id: 'comet-run',
    name: 'Comet Run',
    kind: 'Arcade game',
    category: 'game',
    icon: Rocket,
    brief: `Build Comet Run, an arcade game in the browser: steer a small ship and dodge falling asteroids for as long as you can.

Visual style: a dark night sky with flat shapes (no glow), a crisp ship, asteroids in a few sizes, small stars, a clean score HUD and lives as ship icons.

Screen: the game canvas, a start panel with the controls, a pause button, a game over panel with Play again, and below the game a high-score table and a controls card.

Interactions: arrow keys or A and D steer, Space boosts, touch controls on phones, the game speeds up slowly, the best score is saved in the browser, it pauses when the tab is hidden, steady 60 frames per second.

${RULES}`
  }
]

export function templatesIn(category: SiteCategory): SiteTemplate[] {
  return SITE_TEMPLATES.filter((t) => t.category === category)
}
