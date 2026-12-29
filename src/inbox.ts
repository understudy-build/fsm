import type { Status } from "./model.js"
import type { Mail, Moment, Throw, Turn, Waiter } from "./send.js"

type Step = NonNullable<Moment["step"]>

/**
 * What an actor, or one visit to a region, tells about its deliveries. Every actor keeps one, so its
 * methods are shared, and the first waiter makes the set.
 */
export class Inbox {
  /** Changes when the owner detaches. Zero once it closed for good. */
  lifetime = 1
  waiters: Set<Waiter> | undefined
  turn: Turn | undefined
  /** Whether the work of the current visit has begun. Some of it can outlive the last subscriber. */
  begun: true | undefined
  // The journal hears the rest too, in production once `record` asks.
  /** Called when a subscriber arrives or a parent resumes, which can start work. */
  declare resumed?: () => void
  /**
   * Called with everything that was thrown outside a delivery, by each owner that hears of it. Without a
   * `thrown` it goes on to the caller.
   */
  declare failed?: (cause: unknown, thrown?: Throw) => void
  /** A region has none, since its parent decides. */
  running: (() => boolean) | undefined

  cut() {
    const { turn } = this
    turn!.deliveries.length = 0
    turn!.inbox = this.turn = undefined
  }

  /** Give a step its position before `trace` tells the waits, so a stop in between comes after it. */
  place(step: Step, moment: Moment) {
    const { turn } = this
    if (turn && !moment.step) {
      if (moment.cursor) moment.cursor.index = turn.deliveries.length
      turn.deliveries.push(moment)
    }
    moment.step = step
  }

  /** Actors and regions follow the same delivery order, including dropped messages. */
  trace<A extends Step>(step: A, moment: Moment = {}): A {
    this.place(step, moment)
    if (!("state" in step)) (moment.origin ?? moment.request)?.end(step)
    this.waiters?.forEach((visit) => visit(step, moment))
    return step
  }

  /** Drop what still waits for its turn. */
  discard<E>(queue: Set<Mail<E>>, reason: Status) {
    for (const mail of queue) {
      this.trace(reason, mail)
      mail.commit?.(reason)
      mail.outcome?.complete(reason)
    }
    queue.clear()
  }
}

export function listen(inbox: Inbox, waiter: Waiter) {
  ;(inbox.waiters ??= new Set()).add(waiter)
}
