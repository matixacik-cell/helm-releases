/**
 * Helm's Featured connectors: what friends see first on Skills > MCP > Browse.
 * One entry per service, in the order shown.
 *
 * Every entry was checked:
 * - remote ones: the address answers, and its public sign-in files say how to sign in
 *   (oauth = the service lets any app sign up on the spot with PKCE; none = open).
 * - program ones: the exact npm version exists. They run with `npx -y <package>@<version>`.
 *
 * Left out for now: Asana (its sign-in only takes apps registered with Asana in advance).
 *
 * Fields: id, name (what the AI sees: mcp__<name>__tool), title, description (one plain
 * sentence), publisher, source (link), licence, account (which account it touches),
 * category (a chip, CONNECTOR_CATEGORIES above), remote {url, auth} or program {runner, package,
 * version}, keys (what to paste), brand (a mark in
 * features/connectors/marks.ts) or icon (the publisher's logo, fetched by main).
 */
import type { MarketEntry } from './mcp-market'

/**
 * The category chips under "All connectors" (after All and Featured). A Featured entry names its own;
 * a registry entry gets the first one whose words appear in its title or description.
 */
export const CONNECTOR_CATEGORIES: readonly { id: string; label: string; words: RegExp }[] = [
  { id: 'productivity', label: 'Productivity', words: /\b(notes?|docs?|calendar|email|mail|task|project|issue|jira|confluence|notion|slack|team|meeting|crm|workspace)/i },
  { id: 'coding', label: 'Coding', words: /\b(code|git|github|deploy|developer|devops|ci|kubernetes|docker|api|library|sdk|error|monitor|debug|terminal|repo)/i },
  { id: 'design', label: 'Design', words: /\b(design|figma|ui|image|diagram|draw|canvas|video|media|3d|art)/i },
  { id: 'data', label: 'Data', words: /\b(data|database|sql|postgres|analytics|metrics|spreadsheet|payments?|stripe|finance|storage|query)/i },
  { id: 'web', label: 'Web and search', words: /\b(search|web|browser|crawl|scrap|fetch|page|site|url)/i }
]

export function categoryOf(e: Pick<MarketEntry, 'category' | 'title' | 'description'>): string | null {
  if (e.category) return e.category
  const text = `${e.title} ${e.description}`
  return CONNECTOR_CATEGORIES.find((c) => c.words.test(text))?.id ?? null
}

type Featured = Omit<MarketEntry, 'featured'>

const FEATURED_LIST: Featured[] = [
  {
    id: 'notion',
    category: 'productivity',
    name: 'notion',
    title: 'Notion',
    description: 'Search, read and write pages and databases in your Notion workspace.',
    publisher: 'Notion',
    source: 'https://developers.notion.com/docs/mcp',
    licence: 'Hosted by Notion, under Notion’s terms',
    brand: 'notion',
    account: 'It can read and change pages in your Notion workspace.',
    remote: { url: 'https://mcp.notion.com/mcp', auth: 'oauth' }
  },
  {
    id: 'linear',
    category: 'productivity',
    name: 'linear',
    title: 'Linear',
    description: 'Find, create and update issues, projects and comments in Linear.',
    publisher: 'Linear',
    source: 'https://linear.app/docs/mcp',
    licence: 'Hosted by Linear, under Linear’s terms',
    brand: 'linear',
    account: 'It can read and change issues in your Linear workspace.',
    remote: { url: 'https://mcp.linear.app/mcp', auth: 'oauth' }
  },
  {
    id: 'github',
    category: 'coding',
    name: 'github',
    title: 'GitHub',
    description: 'Read code, issues and pull requests in your GitHub repositories, and open new ones.',
    publisher: 'GitHub',
    source: 'https://github.com/github/github-mcp-server',
    licence: 'MIT, hosted by GitHub',
    brand: 'github',
    account: 'It acts as your GitHub account, with what that account can do.',
    remote: { url: 'https://api.githubcopilot.com/mcp/', auth: 'gh' },
    keys: [{ name: 'Authorization', label: 'GitHub token', prefix: 'Bearer ', url: 'https://github.com/settings/personal-access-tokens' }]
  },
  {
    id: 'supabase',
    category: 'data',
    name: 'supabase',
    title: 'Supabase',
    description: 'Look at your Supabase projects: tables, data, logs and settings.',
    publisher: 'Supabase',
    source: 'https://supabase.com/docs/guides/getting-started/mcp',
    licence: 'Hosted by Supabase, under Supabase’s terms',
    brand: 'supabase',
    account: 'It can read and change the projects in your Supabase account.',
    remote: { url: 'https://mcp.supabase.com/mcp', auth: 'oauth' }
  },
  {
    id: 'vercel',
    category: 'coding',
    name: 'vercel',
    title: 'Vercel',
    description: 'See your Vercel projects, deployments and their logs.',
    publisher: 'Vercel',
    source: 'https://vercel.com/docs/mcp/vercel-mcp',
    licence: 'Hosted by Vercel, under Vercel’s terms',
    brand: 'vercel',
    account: 'It can see the projects and deployments in your Vercel account.',
    remote: { url: 'https://mcp.vercel.com', auth: 'oauth' }
  },
  {
    id: 'sentry',
    category: 'coding',
    name: 'sentry',
    title: 'Sentry',
    description: 'Look up the errors and crashes your apps report to Sentry.',
    publisher: 'Sentry',
    source: 'https://docs.sentry.io/product/sentry-mcp/',
    licence: 'Hosted by Sentry, under Sentry’s terms',
    brand: 'sentry',
    account: 'It can read the projects and issues in your Sentry account.',
    remote: { url: 'https://mcp.sentry.dev/mcp', auth: 'oauth' }
  },
  {
    id: 'figma',
    category: 'design',
    name: 'figma',
    title: 'Figma',
    description: 'Read your Figma designs, so the AI can build what you drew.',
    publisher: 'Figma',
    source: 'https://help.figma.com/hc/en-us/articles/32132100833559',
    licence: 'Hosted by Figma, under Figma’s terms',
    brand: 'figma',
    account: 'It can read the files your Figma account can open.',
    remote: { url: 'https://mcp.figma.com/mcp', auth: 'oauth' }
  },
  {
    id: 'stripe',
    category: 'data',
    name: 'stripe',
    title: 'Stripe',
    description: 'Look up customers, payments, products and invoices in Stripe.',
    publisher: 'Stripe',
    source: 'https://docs.stripe.com/mcp',
    licence: 'Hosted by Stripe, under Stripe’s terms',
    brand: 'stripe',
    account: 'It can read and change data in your Stripe account.',
    remote: { url: 'https://mcp.stripe.com', auth: 'oauth' }
  },
  {
    id: 'atlassian',
    category: 'productivity',
    name: 'atlassian',
    title: 'Atlassian',
    description: 'Work with Jira issues and Confluence pages.',
    publisher: 'Atlassian',
    source: 'https://www.atlassian.com/platform/remote-mcp-server',
    licence: 'Hosted by Atlassian, under Atlassian’s terms',
    brand: 'atlassian',
    account: 'It can read and change your Jira and Confluence sites.',
    remote: { url: 'https://mcp.atlassian.com/v1/mcp', auth: 'oauth' }
  },
  {
    id: 'cloudflare',
    category: 'coding',
    name: 'cloudflare',
    title: 'Cloudflare',
    description: 'Manage your Cloudflare Workers, storage and databases.',
    publisher: 'Cloudflare',
    source: 'https://github.com/cloudflare/mcp-server-cloudflare',
    licence: 'Apache-2.0, hosted by Cloudflare',
    brand: 'cloudflare',
    account: 'It can read and change Workers, storage and databases in your Cloudflare account.',
    remote: { url: 'https://bindings.mcp.cloudflare.com/mcp', auth: 'oauth' }
  },
  {
    id: 'context7',
    category: 'coding',
    name: 'context7',
    title: 'Context7',
    description: 'Up-to-date docs for code libraries, so the AI writes code for the version you use.',
    publisher: 'Upstash',
    source: 'https://github.com/upstash/context7',
    licence: 'MIT, hosted by Upstash',
    brand: 'context7',
    remote: { url: 'https://mcp.context7.com/mcp', auth: 'none' }
  },
  {
    id: 'exa',
    category: 'web',
    name: 'exa',
    title: 'Exa',
    description: 'Web search made for AI: finds pages and reads them.',
    publisher: 'Exa',
    source: 'https://github.com/exa-labs/exa-mcp-server',
    licence: 'MIT, hosted by Exa',
    brand: 'exa',
    icon: 'https://avatars.githubusercontent.com/u/77906174?s=128&v=4',
    remote: { url: 'https://mcp.exa.ai/mcp', auth: 'none' }
  },
  {
    id: 'playwright',
    category: 'web',
    name: 'playwright',
    title: 'Playwright',
    description: 'Lets the AI open websites in its own browser, click around and read them.',
    publisher: 'Microsoft',
    source: 'https://github.com/microsoft/playwright-mcp',
    licence: 'Apache-2.0',
    brand: 'playwright',
    icon: 'https://avatars.githubusercontent.com/u/6154722?s=128&v=4',
    program: { runner: 'npx', package: '@playwright/mcp', version: '0.0.85' }
  },
  {
    id: 'firecrawl',
    category: 'web',
    name: 'firecrawl',
    title: 'Firecrawl',
    description: 'Turns any website into clean text for the AI, and can crawl whole sites.',
    publisher: 'Firecrawl',
    source: 'https://github.com/firecrawl/firecrawl-mcp-server',
    licence: 'MIT',
    brand: 'firecrawl',
    icon: 'https://avatars.githubusercontent.com/u/135057108?s=128&v=4',
    program: { runner: 'npx', package: 'firecrawl-mcp', version: '3.38.0' },
    keys: [{ name: 'FIRECRAWL_API_KEY', label: 'Firecrawl API key', url: 'https://www.firecrawl.dev/app/api-keys' }]
  },
  {
    id: 'brave-search',
    category: 'web',
    name: 'brave-search',
    title: 'Brave Search',
    description: 'Search the web with Brave Search.',
    publisher: 'Brave',
    source: 'https://github.com/brave/brave-search-mcp-server',
    licence: 'MIT',
    brand: 'brave',
    program: { runner: 'npx', package: '@brave/brave-search-mcp-server', version: '2.1.4' },
    keys: [{ name: 'BRAVE_API_KEY', label: 'Brave Search API key', url: 'https://api-dashboard.search.brave.com/app/keys' }]
  }
]

export const FEATURED: readonly MarketEntry[] = FEATURED_LIST.map((e) => ({ ...e, featured: true }))

export function featuredById(id: string): MarketEntry | undefined {
  return FEATURED.find((e) => e.id === id)
}
