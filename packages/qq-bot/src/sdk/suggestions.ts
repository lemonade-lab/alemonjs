import type { SuggestPrompt } from './typing';

export function validatePrompts(prompts: SuggestPrompt[] | undefined, allowed: boolean) {
  if (prompts === undefined) {
    return;
  }
  if (!allowed || !Array.isArray(prompts) || !prompts.length || prompts.length > 3) {
    throw new Error('Expected 1–3 suggestions on C2C text, Markdown or a finished stream');
  }
  for (const item of prompts) {
    if (typeof item?.text !== 'string' || !item.text.trim() || Array.from(item.text).length > 20) {
      throw new Error('A suggestion must contain 1–20 characters');
    }
  }
}

export function promptsFor(suggestions?: string[]) {
  if (suggestions === undefined) {
    return {};
  }
  if (!Array.isArray(suggestions)) {
    throw new Error('Expected a suggestions array');
  }
  const prompts = suggestions.map(text => ({ text }));

  validatePrompts(prompts, true);

  return { suggest_prompt: prompts };
}
