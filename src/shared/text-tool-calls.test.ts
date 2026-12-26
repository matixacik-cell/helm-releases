import { describe, expect, it } from 'vitest'
import { scanTextToolCalls, textCallSafeLength } from './text-tool-calls'

// The user's chat, shortened: Anthropic XML calls, then a made-up result.
const ANTHROPIC = `I want to check two things before I start.


<invoke name="read">
<parameter name="path">/Applications/Helm.app/Contents/Resources/skills/taste/SKILL.md</parameter>
</invoke>
<invoke name="tool_search">
<parameter name="query">21st.dev magic component generation</parameter>
</invoke>

<function_results>{"contents":[{"path":"x"}]}</function_results>

The file was written successfully.`

/** Tags with a namespace prefix, as some models copy them. */
const NS = 'antml' + ':'

describe('tool calls written as text', () => {
  it('Anthropic XML: both calls, the made-up result and what follows dropped', () => {
    const s = scanTextToolCalls(ANTHROPIC)
    expect(s.found).toBe(true)
    expect(s.clean).toBe('I want to check two things before I start.')
    expect(s.calls).toEqual([
      { name: 'read', args: { path: '/Applications/Helm.app/Contents/Resources/skills/taste/SKILL.md' } },
      { name: 'tool_search', args: { query: '21st.dev magic component generation' } }
    ])
    expect(s.invented).toBe(true)
    expect(s.malformed).toBe(false)
  })
  it('a function_calls wrapper, a namespace prefix, a JSON parameter and a multi-line one', () => {
    const t = `Writing it.\n<${NS}function_calls>\n<${NS}invoke name="edit">\n<${NS}parameter name="path">a.txt</${NS}parameter>\n<${NS}parameter name="edits">[{"oldText":"a","newText":"b"}]</${NS}parameter>\n</${NS}invoke>\n<${NS}invoke name="write">\n<${NS}parameter name="content">line 1\nline 2\n</${NS}parameter>\n</${NS}invoke>\n</${NS}function_calls>`
    const s = scanTextToolCalls(t)
    expect(s.clean).toBe('Writing it.')
    expect(s.calls).toEqual([
      { name: 'edit', args: { path: 'a.txt', edits: [{ oldText: 'a', newText: 'b' }] } },
      { name: 'write', args: { content: 'line 1\nline 2' } }
    ])
    expect(s.invented).toBe(false)
  })
  it('Hermes / Qwen <tool_call> JSON, arguments as an object or a string', () => {
    const s = scanTextToolCalls('Ok.\n<tool_call>\n{"name": "bash", "arguments": {"command": "ls"}}\n</tool_call>\n<tool_call>{"name":"read","arguments":"{\\"path\\":\\"a\\"}"}</tool_call>')
    expect(s.calls).toEqual([
      { name: 'bash', args: { command: 'ls' } },
      { name: 'read', args: { path: 'a' } }
    ])
    expect(s.clean).toBe('Ok.')
  })
  it('Mistral [TOOL_CALLS], both shapes', () => {
    expect(scanTextToolCalls('[TOOL_CALLS][{"name":"bash","arguments":{"command":"pwd"}}]').calls).toEqual([{ name: 'bash', args: { command: 'pwd' } }])
    expect(scanTextToolCalls('[TOOL_CALLS]write[ARGS]{"path":"a","content":"x"}').calls).toEqual([{ name: 'write', args: { path: 'a', content: 'x' } }])
  })
  it('a made-up result with no call, and broken markup', () => {
    expect(scanTextToolCalls('Done.\n<function_results>{"success":true}</function_results>\nAll set.')).toEqual({ found: true, clean: 'Done.', calls: [], malformed: false, invented: true })
    const bad = scanTextToolCalls('<tool_call>{"name": "bash", "arguments": {</tool_call>')
    expect(bad).toMatchObject({ found: true, calls: [], malformed: true })
    expect(scanTextToolCalls('<invoke name="bash">\n<parameter name="command">ls').malformed).toBe(true)
  })
  it('markup in a code block or inline code is a normal answer', () => {
    const t = 'Hermes format looks like:\n```\n<tool_call>{"name":"x"}</tool_call>\n```\nand `<invoke name="y">` too.'
    expect(scanTextToolCalls(t)).toEqual({ found: false, clean: t, calls: [], malformed: false, invented: false })
  })
})

describe('streaming stops before the markup', () => {
  it('cuts at the marker, holds a tail that could grow into one, lets normal text through', () => {
    expect(textCallSafeLength('Hi <invoke name="x">')).toBe(3)
    expect(textCallSafeLength('Hi <inv')).toBe(3)
    expect(textCallSafeLength('Hi [TOOL_CA')).toBe(3)
    expect(textCallSafeLength('Hi <div> ok')).toBe(11)
    expect(textCallSafeLength('a < b')).toBe(5)
    expect(textCallSafeLength('```\n<tool_call>\n```')).toBe(19)
  })
})

// Real shapes from each model family's chat template (shortened).
const QWEN3_CODER = `I'll list the files first.
<tool_call>
<function=bash>
<parameter=command>
ls -la src
</parameter>
</function>
</tool_call>`
const QWEN3_CODER_BARE = `Writing it.\n<function=write>\n<parameter=path>\nindex.html\n</parameter>\n<parameter=content>\n<h1>Hi</h1>\n<p>two lines</p>\n</parameter>\n</function>\n<function=edit>\n<parameter=path>a.txt</parameter>\n<parameter=edits>[{"oldText":"a","newText":"b"}]</parameter>\n</function>`
const GLM = `Let me read it.\n<tool_call>read\n<arg_key>path</arg_key>\n<arg_value>src/app.ts</arg_value>\n<arg_key>limit</arg_key>\n<arg_value>40</arg_value>\n</tool_call>`
const LLAMA_TAG = '<|python_tag|>{"name": "bash", "parameters": {"command": "pwd"}}<|eom_id|>'
const TOOLS = ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls']

describe('more model families', () => {
  it('Qwen3-coder inside <tool_call>: the parameter value without its edge newlines', () => {
    const s = scanTextToolCalls(QWEN3_CODER)
    expect(s).toEqual({ found: true, clean: "I'll list the files first.", calls: [{ name: 'bash', args: { command: 'ls -la src' } }], malformed: false, invented: false })
  })
  it('Qwen3-coder without the wrapper, two calls, multi-line and JSON parameters', () => {
    const s = scanTextToolCalls(QWEN3_CODER_BARE)
    expect(s.clean).toBe('Writing it.')
    expect(s.calls).toEqual([
      { name: 'write', args: { path: 'index.html', content: '<h1>Hi</h1>\n<p>two lines</p>' } },
      { name: 'edit', args: { path: 'a.txt', edits: [{ oldText: 'a', newText: 'b' }] } }
    ])
    expect(s.malformed).toBe(false)
  })
  it('Qwen3-coder cut off before </function> is unreadable (one correction, nothing runs)', () => {
    expect(scanTextToolCalls('<function=bash>\n<parameter=command>ls')).toMatchObject({ found: true, calls: [], malformed: true })
  })
  it('GLM <arg_key>/<arg_value>, a JSON-looking value parsed, and a call with no arguments', () => {
    const s = scanTextToolCalls(GLM)
    expect(s.clean).toBe('Let me read it.')
    expect(s.calls).toEqual([{ name: 'read', args: { path: 'src/app.ts', limit: '40' } }])
    expect(scanTextToolCalls('<tool_call>ls</tool_call>').calls).toEqual([{ name: 'ls', args: {} }])
    expect(scanTextToolCalls('<tool_call>edit<arg_key>edits</arg_key><arg_value>[{"oldText":"x","newText":"y"}]</arg_value></tool_call>').calls).toEqual([
      { name: 'edit', args: { edits: [{ oldText: 'x', newText: 'y' }] } }
    ])
  })
  it('GLM with a key and no value is unreadable', () => {
    expect(scanTextToolCalls('<tool_call>read<arg_key>path</arg_key></tool_call>')).toMatchObject({ calls: [], malformed: true })
  })
  it("Llama's <|python_tag|> JSON", () => {
    expect(scanTextToolCalls(LLAMA_TAG).calls).toEqual([{ name: 'bash', args: { command: 'pwd' } }])
  })
})

describe('JSON calls, only for tools the model was given', () => {
  const FENCED = 'I will look at the folder.\n\n```json\n{"name": "ls", "arguments": {"path": "src"}}\n```\n'
  const BARE = 'Checking.\n{"name": "bash", "parameters": {"command": "git status"}}'
  it('a ```json fence at the end', () => {
    expect(scanTextToolCalls(FENCED, TOOLS)).toEqual({ found: true, clean: 'I will look at the folder.', calls: [{ name: 'ls', args: { path: 'src' } }], malformed: false, invented: false })
  })
  it('bare JSON at the end (Llama "parameters"), a list, and the OpenAI "function" shape', () => {
    expect(scanTextToolCalls(BARE, TOOLS)).toMatchObject({ found: true, clean: 'Checking.', calls: [{ name: 'bash', args: { command: 'git status' } }] })
    expect(scanTextToolCalls('[{"name":"read","arguments":{"path":"a"}},{"name":"read","arguments":"{\\"path\\":\\"b\\"}"}]', TOOLS).calls).toEqual([
      { name: 'read', args: { path: 'a' } },
      { name: 'read', args: { path: 'b' } }
    ])
    expect(scanTextToolCalls('{"type":"function","function":{"name":"grep","arguments":{"pattern":"x"}}}', TOOLS).calls).toEqual([{ name: 'grep', args: { pattern: 'x' } }])
  })
  it('an earlier code block stays code; only the last fence counts', () => {
    const t = 'Run this:\n```bash\nls\n```\nThen I check:\n```json\n{"name":"read","arguments":{"path":"a"}}\n```'
    expect(scanTextToolCalls(t, TOOLS)).toMatchObject({ found: true, clean: 'Run this:\n```bash\nls\n```\nThen I check:', calls: [{ name: 'read', args: { path: 'a' } }] })
  })
  it('a normal answer: no tools declared, a tool that does not exist, other keys, text after it, or JSON data', () => {
    const plain = (t: string, tools?: string[]) => expect(scanTextToolCalls(t, tools).found).toBe(false)
    plain(FENCED)
    plain(BARE, [])
    plain('```json\n{"name": "deploy", "arguments": {}}\n```', TOOLS)
    plain('```json\n{"name": "read", "description": "Reads a file", "arguments": {}}\n```', TOOLS)
    plain('```json\n{"name": "read", "arguments": {"path": "a"}}\n```\nThat is the shape.', TOOLS)
    plain('Your package.json:\n```json\n{"name": "helm", "version": "1.0.0"}\n```', TOOLS)
    plain('{"users": [1, 2]}', TOOLS)
    plain('Here:\n```\n{"name":"read","arguments":{}}', TOOLS)
  })
})

describe('streaming holds the new markers', () => {
  it('<function=..> and <|python_tag|>', () => {
    expect(textCallSafeLength('Ok <function=bash>')).toBe(3)
    expect(textCallSafeLength('Ok <function=ba')).toBe(3)
    expect(textCallSafeLength('Ok <|python_t')).toBe(3)
    expect(textCallSafeLength('Ok <|python_tag|>{"name"')).toBe(3)
  })
})
