/**
 * The skill market's test repos for a fake GitHub (scripts/lib/fake-github.mjs): Anthropic's, three picked
 * repos and an untrusted one, with dated commits (Newest), stars and owner kinds (Popular, logos).
 * Used by e2e-skill-market.mjs and bench-extensions.mjs.
 */
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { commitFiles } from './fake-github.mjs'

export const md = (name, description, body, extra = '') => `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\n${body}\n`

export const SOURCES = [
  { repo: 'anthropics/skills', by: 'Anthropic', shelf: 'anthropic', trusted: true, folders: ['skills/'] },
  { repo: 'mattpocock/skills', by: 'Matt Pocock', shelf: 'picked', trusted: true, folders: ['skills/'], skip: ['skills/in-progress/', 'skills/engineering/setup-matt-pocock-skills'] },
  { repo: 'Leonxlnx/taste-skill', by: 'Leonxlnx', shelf: 'picked', trusted: true, folders: ['skills/'] },
  { repo: 'nextlevelbuilder/ui-ux-pro-max-skill', by: 'Next Level Builder', shelf: 'picked', trusted: true, folders: ['.claude/skills/'] },
  { repo: 'community/handy-skills', by: 'Handy Skills', shelf: 'picked', trusted: false }
]

export const REPO_INFO = {
  'anthropics/skills': { stars: 191000, type: 'Organization' },
  'nextlevelbuilder/ui-ux-pro-max-skill': { stars: 41000, type: 'Organization' },
  'mattpocock/skills': { stars: 30000, type: 'User' },
  'Leonxlnx/taste-skill': { stars: 9000, type: 'User' },
  'community/handy-skills': { stars: 12, type: 'User' }
}

/** Make every repo under `reposRoot` and write the sources list to `sourcesFile`. Returns the file contents used. */
export async function makeSkillRepos(reposRoot, sourcesFile, { heavy = false } = {}) {
  const APACHE = '                                 Apache License\n                           Version 2.0, January 2004\n'
  const MIT = 'MIT License\n\nCopyright (c) 2025\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software.\n'
  const anthropic = {
    'README.md': '# Skills\n',
    'template/SKILL.md': md('template-skill', 'Replace with a description of the skill', '# Insert instructions below'),
    'skills/algorithmic-art/SKILL.md': md('algorithmic-art', 'Creating algorithmic art using p5.js with seeded randomness and interactive parameter exploration.', '# Algorithmic art\n\nStart from a short written philosophy, then express it as a p5.js sketch.'),
    'skills/brand-guidelines/SKILL.md': md('brand-guidelines', 'Applies Anthropic’s official brand colors and typography to any sort of artifact.', '# Brand guidelines\n\nUse the brand colours and fonts below.'),
    'skills/canvas-design/SKILL.md': md(
      'canvas-design',
      'Create beautiful visual art in .png and .pdf documents using design philosophy. Use when the user asks to create a poster, piece of art, design, or other static piece.',
      '# Canvas design\n\nThese are instructions for making **visual art** with a clear point of view.\n\n## How it works\n\n1. Write a short design philosophy first.\n2. Express it visually on a canvas, as a PNG or PDF.\n3. Check the result, then refine.\n\n## Rules\n\n- Use the bundled fonts in `canvas-fonts/`.\n- Never copy an existing artist’s work.\n- Keep text minimal and deliberate.\n\n```\npython render.py --size 1080x1350\n```',
      'license: Complete terms in LICENSE.txt\n'
    ),
    'skills/canvas-design/LICENSE.txt': APACHE,
    'skills/canvas-design/canvas-fonts/README.txt': 'fonts',
    'skills/doc-coauthoring/SKILL.md': md('doc-coauthoring', 'Guide users through a structured workflow for co-authoring documentation, proposals and specs.', '# Co-authoring\n\nThree stages: gather context, draft section by section, test with a reader.'),
    'skills/internal-comms/SKILL.md': md('internal-comms', 'A set of resources to help write all kinds of internal communications: status reports, updates, newsletters.', '# Internal comms'),
    'skills/mcp-builder/SKILL.md': md('mcp-builder', 'Guide for creating high-quality MCP servers that let AI models talk to outside services.', '# MCP builder'),
    'skills/mcp-builder/scripts/evaluation.py': 'print("eval")\n',
    'skills/pdf/SKILL.md': md('pdf', 'Use this skill whenever the user wants to do anything with PDF files.', '# PDF'),
    'skills/skill-creator/SKILL.md': md('skill-creator', 'Create new skills, modify and improve existing skills, and measure skill performance.', '# Skill creator'),
    'skills/slack-gif-creator/SKILL.md': md('slack-gif-creator', 'Knowledge and utilities for creating animated GIFs optimized for Slack.', '# Slack GIFs'),
    'skills/theme-factory/SKILL.md': md('theme-factory', 'Toolkit for styling artifacts with a theme: slides, docs, reports, landing pages.', '# Theme factory'),
    'skills/web-artifacts-builder/SKILL.md': md('web-artifacts-builder', 'Suite of tools for creating elaborate, multi-component web pages using React and Tailwind.', '# Web artifacts'),
    'skills/web-artifacts-builder/scripts/init-artifact.sh': '#!/bin/sh\necho init\n',
    'skills/webapp-testing/SKILL.md': md('webapp-testing', 'Toolkit for interacting with and testing local web applications using Playwright.', '# Web app testing\n\nWEBAPP-MARKER: start the server with scripts/with_server.py, then drive the page.'),
    'skills/webapp-testing/LICENSE.txt': APACHE,
    'skills/webapp-testing/scripts/with_server.py': 'print("server")\n',
    'skills/webapp-testing/examples/console_logging.py': 'print("log")\n'
  }
  const pocock = {
    LICENSE: MIT,
    'skills/engineering/tdd/SKILL.md': md('tdd', 'Test-driven development: write one failing test, make it pass, then refactor.', '# TDD'),
    'skills/engineering/code-review/SKILL.md': md('code-review', 'Review the current branch’s changes for bugs and unclear code.', '# Code review'),
    'skills/engineering/diagnosing-bugs/SKILL.md': md('diagnosing-bugs', 'Diagnosis loop for hard bugs and performance regressions.', '# Diagnose'),
    'skills/productivity/handoff/SKILL.md': md('handoff', 'Write a handoff note so the next session can pick up where this one stopped.', '# Handoff'),
    'skills/productivity/teach/SKILL.md': md('teach', 'Teach the person how a part of their codebase works, step by step.', '# Teach'),
    'skills/in-progress/loop-me/SKILL.md': md('loop-me', 'Unfinished.', '# Loop')
  }
  const taste = { LICENSE: MIT, 'skills/taste-skill/SKILL.md': md('design-taste-frontend', 'Anti-slop frontend design skill for landing pages, portfolios, redesigns.', '# Taste') }
  const uiux = {
    LICENSE: MIT,
    '.claude/skills/ui-ux-pro-max/SKILL.md': md('ui-ux-pro-max', 'UI/UX design intelligence: 67 styles, 161 palettes, 57 font pairings, charts and stacks for web and mobile.', '# UI UX Pro Max'),
    '.claude/skills/ui-ux-pro-max/scripts/search.py': 'print("search")\n',
    '.claude/skills/design-system/SKILL.md': md('design-system', 'Build a design system: tokens for colour, spacing and type, then components.', '# Design system'),
    '.claude/skills/slides/SKILL.md': md('slides', 'Make presentation slides with clear structure and strong visuals.', '# Slides'),
    'cli/assets/skills/slides/SKILL.md': md('slides', 'A copy for the installer.', '# Slides copy')
  }
  const stranger = { LICENSE: MIT, 'kit/release-notes/SKILL.md': md('release-notes', 'Write plain release notes from the commits since the last tag.', '# Release notes\n\nNOTES-V1') }
  if (heavy) {
    // Like the real repos: lots of weight outside the skill folders (installer copies, docs, data).
    // Data that does not compress, like the real repos' images, fonts and data files (about 20 MB in all).
    const blob = (mb) => randomBytes(Math.round(mb * 1024 * 1024 * 0.75)).toString('base64')
    for (let i = 0; i < 8; i++) uiux[`cli/assets/data/table-${i}.csv`] = blob(2)
    for (let i = 0; i < 3; i++) anthropic[`docs/guide-${i}.md`] = blob(1.5)
  }
  await commitFiles(reposRoot, 'anthropics/skills', anthropic, 'Move Office skills to the Apache 2.0 license (#2146)', '2026-10-01T10:00:00Z')
  await commitFiles(reposRoot, 'mattpocock/skills', pocock, 'skills', '2026-09-01T10:00:00Z')
  await commitFiles(reposRoot, 'Leonxlnx/taste-skill', taste, 'taste 2.5.1', '2026-08-01T10:00:00Z')
  await commitFiles(reposRoot, 'nextlevelbuilder/ui-ux-pro-max-skill', uiux, 'v2', '2026-11-01T10:00:00Z')
  await commitFiles(reposRoot, 'community/handy-skills', stranger, 'first', '2026-07-01T10:00:00Z')
  // Add skill from a link: a repo that is not on the list.
  await commitFiles(reposRoot, 'someone/extra-skill', { 'SKILL.md': md('lookup-demo', 'A skill added from a GitHub link.', '# Lookup demo\n\nLOOKUP-MARKER') }, 'one skill', '2026-06-01T10:00:00Z')

  writeFileSync(sourcesFile, JSON.stringify(SOURCES))
  return { anthropic, stranger }
}
