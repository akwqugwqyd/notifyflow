import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  newPoisonMessageEvent,
  poisonMessageEventSchema,
} from '../src/messaging/event.js';
import {
  classifyDeliveryError,
  parseDeliveryEvent,
  PoisonMessageError,
} from '../src/messaging/poison.js';

describe('poison message classification and quarantine envelope', () => {
  it('classifies malformed JSON and empty buffers as permanent without leaking payloads', () => {
    for (const raw of [
      null,
      undefined,
      Buffer.from(''),
      Buffer.from('{"recipient":"pii@example.com", broken'),
    ]) {
      expect(() => parseDeliveryEvent(raw)).toThrowError(PoisonMessageError);
      try {
        parseDeliveryEvent(raw);
      } catch (error) {
        const classified = classifyDeliveryError(error);
        expect(classified.kind).toBe('poison');
        if (classified.kind === 'poison') {
          expect(classified.poison.category).toBe('malformed-json');
          expect(classified.poison.identifiers).toEqual({});
        }
      }
    }
  });

  it('classifies unknown event types and extracts only valid UUID identifiers', () => {
    const eventId = randomUUID();
    const notificationId = randomUUID();
    const raw = Buffer.from(
      JSON.stringify({
        version: 9,
        eventType: 'notification.delivery.future.v9',
        eventId,
        notificationId,
        organizationId: 'not-a-uuid-or-pii',
        recipient: 'pii@example.com',
      }),
    );

    try {
      parseDeliveryEvent(raw);
      expect.unreachable('Expected PoisonMessageError');
    } catch (error) {
      const classified = classifyDeliveryError(error);
      expect(classified.kind).toBe('poison');
      if (classified.kind === 'poison') {
        expect(classified.poison.category).toBe('unknown-event-type');
        expect(classified.poison.identifiers).toEqual({
          originalEventId: eventId,
          notificationId,
        });
      }
    }
  });

  it('classifies invalid schemas as permanent and builds sanitized quarantine envelopes', () => {
    const eventId = randomUUID();
    const raw = Buffer.from(
      JSON.stringify({
        version: 2,
        eventType: 'notification.delivery.requested.v2',
        eventId,
        notificationId: 'bad-id',
        recipient: 'secret@example.com',
        message: 'Private body',
      }),
    );

    try {
      parseDeliveryEvent(raw);
      expect.unreachable('Expected PoisonMessageError');
    } catch (error) {
      const classified = classifyDeliveryError(error);
      expect(classified.kind).toBe('poison');
      if (classified.kind === 'poison') {
        expect(classified.poison.category).toBe('invalid-schema');
        const envelope = newPoisonMessageEvent({
          topic: 'notifyflow.notification-delivery.v1',
          partition: 2,
          offset: '42',
          timestamp: '2026-12-02T00:00:00.000Z',
          errorCategory: classified.poison.category,
          ...classified.poison.identifiers,
        });
        expect(poisonMessageEventSchema.parse(envelope)).toEqual(envelope);
        const serialized = JSON.stringify(envelope);
        expect(serialized).not.toContain('secret@example.com');
        expect(serialized).not.toContain('Private body');
        expect(serialized).not.toContain('bad-id');
      }
    }
  });

  it('treats unknown and infrastructure errors as transient rather than permanent', () => {
    expect(classifyDeliveryError(new Error('ECONNREFUSED'))).toEqual({
      kind: 'transient',
    });
    expect(classifyDeliveryError('unexpected string throw')).toEqual({
      kind: 'transient',
    });
  });
});
