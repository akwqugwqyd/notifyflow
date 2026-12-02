import { z, ZodError } from 'zod';
import {
  deliveryEventSchema,
  deliveryEventType,
  legacyDeliveryEventType,
  type DeliveryEvent,
  type PoisonErrorCategory,
} from './event.js';

export type SafeEventIdentifiers = {
  originalEventId?: string;
  notificationId?: string;
  organizationId?: string;
};

export class PoisonMessageError extends Error {
  constructor(
    readonly category: PoisonErrorCategory,
    readonly identifiers: SafeEventIdentifiers = {},
  ) {
    super(`Non-retriable delivery event: ${category}`);
    this.name = 'PoisonMessageError';
  }
}

const uuidSchema = z.uuid();

function extractSafeUuid(value: unknown): string | undefined {
  const parsed = uuidSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function extractSafeIdentifiers(raw: unknown): SafeEventIdentifiers {
  if (typeof raw !== 'object' || raw === null) return {};
  const record = raw as Record<string, unknown>;
  const originalEventId = extractSafeUuid(record.eventId);
  const notificationId = extractSafeUuid(record.notificationId);
  const organizationId = extractSafeUuid(record.organizationId);
  return {
    ...(originalEventId ? { originalEventId } : {}),
    ...(notificationId ? { notificationId } : {}),
    ...(organizationId ? { organizationId } : {}),
  };
}

export function parseDeliveryEvent(
  rawValue: Buffer | null | undefined,
): DeliveryEvent {
  if (!rawValue || rawValue.length === 0) {
    throw new PoisonMessageError('malformed-json');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawValue.toString('utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new PoisonMessageError('malformed-json');
    }
    throw error;
  }
  const identifiers = extractSafeIdentifiers(parsed);
  if (typeof parsed === 'object' && parsed !== null) {
    const record = parsed as Record<string, unknown>;
    if (
      'eventType' in record &&
      typeof record.eventType === 'string' &&
      record.eventType !== deliveryEventType &&
      record.eventType !== legacyDeliveryEventType
    ) {
      throw new PoisonMessageError('unknown-event-type', identifiers);
    }
  }
  try {
    return deliveryEventSchema.parse(parsed);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new PoisonMessageError('invalid-schema', identifiers);
    }
    throw error;
  }
}

export function classifyDeliveryError(
  error: unknown,
): { kind: 'poison'; poison: PoisonMessageError } | { kind: 'transient' } {
  if (error instanceof PoisonMessageError) {
    return { kind: 'poison', poison: error };
  }
  return { kind: 'transient' };
}
