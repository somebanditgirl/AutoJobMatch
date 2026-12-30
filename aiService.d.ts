// Types for the parts of the legacy aiService.js that TypeScript code imports.
// Add a declaration here when TS starts using another export.
import type { ProviderConfig } from './src/core/llm/types';

export declare const PROVIDERS: Record<string, ProviderConfig & { name: string; models: { id: string; name: string }[] }>;

export declare function listProviderModels(providerId: string, apiKey: string): Promise<{ id: string; name: string }[]>;

export declare function buildTestPrompt(): { role: 'user'; content: string }[];
