import { z } from 'zod';

/**
 * Strict mode at the providers accepts a small part of JSON Schema: every property is required and
 * no extra property is allowed. Limits such as minLength are not documented there, so they stay out
 * of the request. Our own checks apply them to the reply.
 */
const NOT_FOR_PROVIDERS = new Set([
  '$schema',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'minimum',
  'maximum',
  'pattern',
  'format',
]);

export function toStrictJsonSchema(schema: z.ZodType): Record<string, unknown> {
  return clean(z.toJSONSchema(schema)) as Record<string, unknown>;
}

function clean(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(clean);
  if (node === null || typeof node !== 'object') return node;
  return Object.fromEntries(
    Object.entries(node)
      .filter(([key]) => !NOT_FOR_PROVIDERS.has(key))
      .map(([key, value]) => [key, clean(value)]),
  );
}
