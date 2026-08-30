import { makeEvent, type EventType, type RukkiEvent } from "@rukki/shared";

export class DomainEventCollector {
  private collected: RukkiEvent[] = [];

  emit(input: {
    eventType: EventType;
    guildId: string | null;
    source: "api" | "bot" | "web" | "admin" | "job";
    payload: unknown;
    actorId?: string;
  }): RukkiEvent {
    const event = makeEvent({
      eventType: input.eventType,
      guildId: input.guildId,
      source: input.source,
      payload: { ...((input.payload as object) ?? {}), ...(input.actorId ? { actorId: input.actorId } : {}) },
    });
    this.collected.push(event);
    return event;
  }

  drain(): RukkiEvent[] {
    const out = this.collected;
    this.collected = [];
    return out;
  }

  get size(): number {
    return this.collected.length;
  }
}
