/**
 * The Model Context Protocol, as far as Studio needs it: tools over HTTP, one answer per request.
 * Has no dependencies, so it can be tested outside of the app.
 */

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

export type TToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface IToolImage {
  image: string;
  mimeType: string;
}

export interface ITool {
  name: string;
  description: string;
  /** JSON schemas of the arguments. The ones listed in `required` have to be there. */
  args?: Record<string, { type: string; description?: string; enum?: string[] }>;
  required?: string[];
  /** Whether it only looks. Agents may run these without asking the user. */
  readOnly?: boolean;
  /** Whether it can throw something away or be seen by viewers */
  destructive?: boolean;
  run: (args: any) => unknown | Promise<unknown>;
}

interface IMcpRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: any;
}

export interface IMcpServerInfo {
  name: string;
  version: string;
  instructions: string;
}

function checkArgs(tool: ITool, args: any): string {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    return 'Arguments have to be an object';
  }
  const missing = (tool.required ?? []).filter(name => args[name] === undefined);
  if (missing.length) return `Missing: ${missing.join(', ')}`;

  for (const [name, value] of Object.entries(args)) {
    const schema = tool.args?.[name];
    if (!schema) return `Unknown argument: ${name}`;
    const type = Array.isArray(value) ? 'array' : typeof value;
    if (type !== schema.type) return `${name} has to be a ${schema.type}`;
    if (type === 'number' && !Number.isFinite(value)) return `${name} has to be a number`;
    if (schema.enum && !schema.enum.includes(value as string)) {
      return `${name} has to be one of: ${schema.enum.join(', ')}`;
    }
  }
  return '';
}

function toContent(result: unknown): TToolContent[] {
  const picture = result as IToolImage | undefined;
  if (picture?.image) {
    return [{ type: 'image', data: picture.image, mimeType: picture.mimeType }];
  }
  if (typeof result === 'string') return [{ type: 'text', text: result }];
  return [{ type: 'text', text: result === undefined ? 'Done' : JSON.stringify(result) }];
}

/**
 * Studio keeps some passwords inside addresses: guest video, the alert pages and camera links.
 * An agent has no use for them, and what it reads may be stored somewhere else.
 */
export function hideSecrets(text: string): string {
  return text
    .replace(/(\/studio\/(?:live\/[a-z]+\.html|join)#)[^"'\s\\]+/g, '$1hidden')
    .replace(/([?&](?:key|token|streamid|passphrase|pass|secret)=)[^"'\s\\&]+/gi, '$1hidden')
    .replace(/((?:rtmps?|rtsps?|srt|https?):\/\/)[^/"'\s\\@]+:[^/"'\s\\@]+@/gi, '$1hidden@')
    .replace(
      /("(?:key|stream_?key|password|token|access_token|refresh_token)"\s*:\s*")[^"]+"/gi,
      '$1hidden"',
    );
}

/** @returns the answer, or null if there is nothing to answer */
export async function handleMcpMessage(
  message: IMcpRequest,
  tools: ITool[],
  server: IMcpServerInfo,
): Promise<object | null> {
  const answer = (result: object) => ({ result, jsonrpc: '2.0', id: message.id });
  const fail = (code: number, text: string) => ({
    jsonrpc: '2.0',
    id: message?.id ?? null,
    error: { code, message: text },
  });

  if (typeof message !== 'object' || message === null || Array.isArray(message)) {
    return fail(-32600, 'One request at a time');
  }
  if (typeof message.method !== 'string') return fail(-32600, 'Not a request');
  // Notifications have no ID and get no answer
  if (message.id === undefined || message.id === null) return null;

  switch (message.method) {
    case 'initialize': {
      const wanted = message.params?.protocolVersion;
      return answer({
        protocolVersion: PROTOCOL_VERSIONS.includes(wanted) ? wanted : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: server.name, version: server.version },
        instructions: server.instructions,
      });
    }

    case 'ping':
      return answer({});

    case 'tools/list':
      return answer({
        tools: tools.map(tool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: {
            type: 'object',
            properties: tool.args ?? {},
            required: tool.required ?? [],
            additionalProperties: false,
          },
          annotations: { readOnlyHint: !!tool.readOnly, destructiveHint: !!tool.destructive },
        })),
      });

    case 'tools/call': {
      const tool = tools.find(item => item.name === message.params?.name);
      if (!tool) return fail(-32602, `Unknown tool: ${String(message.params?.name)}`);

      const args = message.params?.arguments ?? {};
      const problem = checkArgs(tool, args);
      if (problem) return answer({ isError: true, content: toContent(problem) });

      try {
        const content = toContent(await tool.run(args)).map(item =>
          item.type === 'text' ? { ...item, text: hideSecrets(item.text) } : item,
        );
        return answer({ content });
      } catch (e: unknown) {
        // A tool that fails is an answer the agent can act on, not a broken connection
        const text = e instanceof Error ? e.message : String(e);
        return answer({ isError: true, content: toContent(hideSecrets(text)) });
      }
    }

    default:
      return fail(-32601, `Unknown method: ${message.method}`);
  }
}
