import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { closeBrowser } from '../node/chrome';
import { createMcpServer } from './tools';

// stdout is the protocol channel: nothing else may write to it.
const server = createMcpServer();
await server.connect(new StdioServerTransport());
process.stdin.on('close', () => void closeBrowser().then(() => process.exit(0)));
