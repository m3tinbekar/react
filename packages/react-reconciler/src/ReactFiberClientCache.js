/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 *
 * @flow
 */

// Client-side `cache()` backed by lane storage (see ReactFiberLaneStorage).
//
// Lookups check own lanes, then enclosing held storage (nearest-first), then
// any other lane with storage so pending work can share entries. Hits are
// copied into own lanes, and into held storage only when no holder already had
// an entry (to avoid leaking entries between unrelated holders).

import type {ClientCacheDispatcher, LaneStorage} from './ReactInternalTypes';
import type {Lanes} from './ReactFiberLane';
import type {HeldLaneStorage} from './ReactFiberLaneStorage';
import type {
  CacheNode,
  TerminatedCacheNode,
  ErroredCacheNode,
} from 'shared/ReactCacheNode';

import {disableClientCache} from 'shared/ReactFeatureFlags';
import ReactSharedInternals from 'shared/ReactSharedInternals';
import {
  UNTERMINATED,
  ERRORED,
  createCacheNode,
  getChildCacheNode,
  peekChildCacheNode,
  cacheThenableUntilSettled,
} from 'shared/ReactCacheNode';
import {NoLanes, pickArbitraryLaneIndex} from './ReactFiberLane';
import {
  peekLaneStorage,
  getLaneStorage,
  getLanesWithStorage,
  getOwnLanesInRender,
  getOwnLaneOutsideRender,
  getHeldLaneStorageInRender,
} from './ReactFiberLaneStorage';

type Args = $ReadOnlyArray<mixed>;
type AnsweredNode = TerminatedCacheNode<mixed> | ErroredCacheNode<mixed>;

function findAnswer(
  storage: LaneStorage,
  fn: Function,
  args: Args,
): AnsweredNode | void {
  let node: CacheNode<mixed> | void = storage.get(fn);
  for (let i = 0; node !== undefined && i < args.length; i++) {
    node = peekChildCacheNode(node, args[i]);
  }
  return node !== undefined && node.s !== UNTERMINATED ? node : undefined;
}

function keepAnswer(
  storage: LaneStorage,
  fn: Function,
  args: Args,
  status: 1 | 2,
  value: mixed,
): void {
  const fnNode: CacheNode<mixed> | void = storage.get(fn);
  let node: CacheNode<mixed>;
  if (fnNode === undefined) {
    node = createCacheNode();
    storage.set(fn, node);
  } else {
    node = fnNode;
  }
  for (let i = 0; i < args.length; i++) {
    node = getChildCacheNode(node, args[i]);
  }
  if (node.s === UNTERMINATED) {
    if (status === ERRORED && isThenable(value)) {
      cacheThenableUntilSettled(node, value as any);
    } else {
      const answered: any = node;
      answered.s = status;
      answered.v = value;
    }
  }
}

function isThenable(value: mixed): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    // $FlowFixMe[prop-missing]
    typeof value.then === 'function'
  );
}

function findAnswerInLanes(
  lanes: Lanes,
  fn: Function,
  args: Args,
): AnsweredNode | void {
  let remaining = lanes;
  while (remaining !== NoLanes) {
    const index = pickArbitraryLaneIndex(remaining);
    remaining &= ~(1 << index);
    const storage = peekLaneStorage(index);
    if (storage !== null) {
      const answer = findAnswer(storage, fn, args);
      if (answer !== undefined) {
        return answer;
      }
    }
  }
  return undefined;
}

function findAnswerInHeld(
  held: HeldLaneStorage | null,
  fn: Function,
  args: Args,
): AnsweredNode | void {
  for (let node = held; node !== null; node = node.next) {
    const answer = findAnswer(node.storage, fn, args);
    if (answer !== undefined) {
      return answer;
    }
  }
  return undefined;
}

function getAnswer(
  ownLanes: Lanes,
  held: HeldLaneStorage | null,
  fn: Function,
  args: Args,
): AnsweredNode | void {
  const ownAnswer = findAnswerInLanes(ownLanes, fn, args);
  const isOneLane = (ownLanes & (ownLanes - 1)) === NoLanes;
  if (ownAnswer !== undefined && isOneLane && held === null) {
    // Fast path: single lane outside any holder, already populated.
    return ownAnswer;
  }
  const heldAnswer = findAnswerInHeld(held, fn, args);
  let answer = ownAnswer !== undefined ? ownAnswer : heldAnswer;
  if (answer === undefined) {
    // Check other pending lanes in case another root already computed this.
    answer = findAnswerInLanes(getLanesWithStorage() & ~ownLanes, fn, args);
    if (answer === undefined) {
      return undefined;
    }
  }
  setAnswer(
    ownLanes,
    heldAnswer === undefined ? held : null,
    fn,
    args,
    answer.s,
    answer.v,
  );
  return answer;
}

function setAnswer(
  ownLanes: Lanes,
  held: HeldLaneStorage | null,
  fn: Function,
  args: Args,
  status: 1 | 2,
  value: mixed,
): void {
  let remaining = ownLanes;
  while (remaining !== NoLanes) {
    const index = pickArbitraryLaneIndex(remaining);
    remaining &= ~(1 << index);
    keepAnswer(getLaneStorage(index), fn, args, status, value);
  }
  for (let node = held; node !== null; node = node.next) {
    keepAnswer(node.storage, fn, args, status, value);
  }
}

export const ClientCache: ClientCacheDispatcher = {
  getAnswer(fn: Function, args: Args): AnsweredNode | void {
    return getAnswer(
      getOwnLanesInRender(),
      getHeldLaneStorageInRender(),
      fn,
      args,
    );
  },
  setAnswer(fn: Function, args: Args, status: 1 | 2, value: mixed): void {
    setAnswer(
      getOwnLanesInRender(),
      getHeldLaneStorageInRender(),
      fn,
      args,
      status,
      value,
    );
  },
};

const ClientCacheOutsideRender: ClientCacheDispatcher = {
  getAnswer(fn: Function, args: Args): AnsweredNode | void {
    return getAnswer(getOwnLaneOutsideRender(), null, fn, args);
  },
  setAnswer(fn: Function, args: Args, status: 1 | 2, value: mixed): void {
    setAnswer(getOwnLaneOutsideRender(), null, fn, args, status, value);
  },
};

if (!disableClientCache) {
  // Chain outside-render dispatchers when multiple client renderers coexist on
  // the same page so calls outside render check and populate all of them.
  const previous = ReactSharedInternals.C;
  if (previous === null) {
    ReactSharedInternals.C = ClientCacheOutsideRender;
  } else {
    ReactSharedInternals.C = {
      getAnswer(fn: Function, args: Args): AnsweredNode | void {
        const answer = ClientCacheOutsideRender.getAnswer(fn, args);
        // cache() skips setAnswer on a hit, so copy the entry to other renderers.
        if (answer !== undefined) {
          previous.setAnswer(fn, args, answer.s, answer.v);
          return answer;
        }
        const other = previous.getAnswer(fn, args);
        if (other !== undefined) {
          ClientCacheOutsideRender.setAnswer(fn, args, other.s, other.v);
        }
        return other;
      },
      setAnswer(fn: Function, args: Args, status: 1 | 2, value: mixed): void {
        ClientCacheOutsideRender.setAnswer(fn, args, status, value);
        previous.setAnswer(fn, args, status, value);
      },
    };
  }
}
