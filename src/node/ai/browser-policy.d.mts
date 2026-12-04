export const ALLOWED_TOOLS: Record<string, string[]>;
export const ALLOWED_TOOL_NAMES: string[];
export const NAVIGATE: string;
export const PAGE_TEXT: string;
export function normalizeUrl(input: unknown): string | null;
export function decide(toolName: unknown, input: unknown, policy: { urls?: string[] } | null | undefined): { allow: true } | { allow: false; reason: string };
