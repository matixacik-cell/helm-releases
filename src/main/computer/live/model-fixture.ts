// One complete gate decision on the wire, for the simulated Mac fixtures.
export function gateReply(name: string, { say, ...args }: Record<string, unknown> = {}) {
  const content = JSON.stringify({ [name]: args, say })
  return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\ndata: [DONE]\n\n')
}

// The existing bounded retry uses the gate's native tool-call stream.
export function nativeReply(name: string, args: Record<string, unknown> = {}) {
  const part = (fn: { name?: string; arguments: string }) => {
    const delta = { tool_calls: [{ index: 0, function: fn }] }
    return 'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n'
  }
  const json = JSON.stringify(args)
  const split = Math.ceil(json.length / 2)
  return new Response(part({ name, arguments: json.slice(0, split) }) + part({ arguments: json.slice(split) }) +
    'data: {"choices":[{"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n')
}
