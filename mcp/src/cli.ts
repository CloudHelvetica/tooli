#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './server.js';

// stdout carries the protocol, so anything human-readable goes to stderr, including anything a
// library logs (pdf.js prints its warnings with console.log).
console.log = console.info = console.debug = console.error;
const server = createServer();
await server.connect(new StdioServerTransport());
console.error('tooli-mcp: serving on stdio');
