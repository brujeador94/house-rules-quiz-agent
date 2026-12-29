import { z } from 'zod';
import type { Slot } from '../domain/quiz.ts';

/**
 * The shape of a reply about several questions. It is a form with one field per slot, and not a list:
 * a strict schema cannot ask for a list of six, and a real model stopped after the first question.
 * It cannot leave out a field that the schema requires.
 */
export function replyForm<Fields extends z.ZodType>(slots: readonly Slot[], fieldsFor: (slot: Slot) => Fields) {
  return {
    askFor: z.object(Object.fromEntries(slots.map((slot) => [fieldName(slot), fieldsFor(slot)]))),
    /** Not every provider enforces the schema, so this accepts what is there. */
    accept: z
      .record(z.string(), z.unknown())
      .refine((reply) => slots.some((slot) => fieldName(slot) in reply), 'no slot is filled in'),
    /** Reads each slot on its own, so one broken question does not cost the other five. */
    read(reply: Record<string, unknown>): Array<{ slot: Slot; fields: z.infer<Fields> }> {
      return slots.flatMap((slot) => {
        const { data } = fieldsFor(slot).safeParse(reply[fieldName(slot)]);
        return data === undefined ? [] : [{ slot, fields: data }];
      });
    },
  };
}

/** The models see the same name in the list of slots and in the schema. */
export function fieldName(slot: Slot): string {
  return `slot_${slot.slot}`;
}
