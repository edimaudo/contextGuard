import { describe, expect, it } from 'vitest';
import { parseJsonResponse } from '../src/services/llm';

describe('Forge LLM response parsing', () => {
  it('parses a plain JSON object', () => {
    expect(parseJsonResponse<{ ok: boolean }>('{"ok":true}')).toEqual({ ok: true });
  });

  it('extracts JSON wrapped in a Markdown fence', () => {
    expect(parseJsonResponse<{ findings: number[] }>('```json\n{"findings":[1,2]}\n```')).toEqual({ findings: [1, 2] });
  });

  it('extracts a JSON object surrounded by explanatory text', () => {
    expect(parseJsonResponse<{ status: string }>('Result follows: {"status":"ready"} End.')).toEqual({ status: 'ready' });
  });

  it('returns undefined for invalid JSON', () => {
    expect(parseJsonResponse('not json')).toBeUndefined();
    expect(parseJsonResponse('{invalid}')).toBeUndefined();
  });
});
