/** A fixed-size list that drops the oldest item when full (console + network logs for the AI). */
export class RingBuffer<T> {
  private items: T[] = []

  constructor(readonly capacity: number) {
    if (capacity < 1) throw new Error('capacity must be at least 1')
  }

  push(item: T): void {
    this.items.push(item)
    if (this.items.length > this.capacity) this.items.splice(0, this.items.length - this.capacity)
  }

  /** Oldest first. `limit` keeps only the newest N. */
  list(limit?: number): T[] {
    if (limit === undefined || limit >= this.items.length) return [...this.items]
    return this.items.slice(this.items.length - Math.max(0, limit))
  }

  clear(): void {
    this.items = []
  }

  get size(): number {
    return this.items.length
  }
}
