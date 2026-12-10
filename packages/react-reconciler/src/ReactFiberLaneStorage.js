/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 *
 * @flow
 */

// Per-lane WeakMap storage shared by all roots with pending work on a lane.
// Entries stay alive until the last root finishes committing that lane (or an
// event / async action ends for calls outside a render).
//
// Suspended Suspense boundaries, dehydrated boundaries, and hidden Activity
// trees also hold references on their memoizedState so later retries,
// hydration, or reveals can pick up where the earlier render left off.

import type {Fiber, LaneStorage} from './ReactInternalTypes';
import type {Lane, Lanes, LaneMap} from './ReactFiberLane';
import type {StackCursor} from './ReactFiberStack';
import type {OffscreenState} from './ReactFiberOffscreenComponent';
import type {SuspenseState} from './ReactFiberSuspenseComponent';
import type {ActivityState} from './ReactFiberActivityComponent';

import {
  disableClientCache,
  enableLegacyHidden,
  enableStore,
} from 'shared/ReactFeatureFlags';
import {
  NoLanes,
  RetryLanes,
  OffscreenLane,
  HydrationLanes,
  createLaneMap,
  pickArbitraryLaneIndex,
  getPendingLanesAcrossAllRoots,
} from './ReactFiberLane';
import {getUnreadLanes} from './ReactFiberStore';
import {peekEntangledActionLane} from './ReactFiberAsyncAction';
import {createCursor, push, pop} from './ReactFiberStack';
import {LegacyHiddenComponent} from './ReactWorkTags';
import {ensureScheduleIsScheduled} from './ReactFiberRootScheduler';
import {
  getWorkInProgressRootRenderLanes,
  getPendingCommitLanes,
  peekLaneOutsideRender,
} from './ReactFiberWorkLoop';

// Nearest-first list of held storages. Shared between boundary state and the
// render stack so nested boundaries can share a common outer tail.
export type HeldLaneStorage = {
  +storage: LaneStorage,
  +next: HeldLaneStorage | null,
};

const laneStorage: LaneMap<LaneStorage | null> = createLaneMap(null);
let lanesWithStorage: Lanes = NoLanes;

let lanesAskedForInEvent: Lanes = NoLanes;

export function peekLaneStorage(index: number): LaneStorage | null {
  return laneStorage[index];
}

export function getLaneStorage(index: number): LaneStorage {
  let storage = laneStorage[index];
  if (storage === null) {
    storage = laneStorage[index] = new WeakMap();
    lanesWithStorage |= 1 << index;
  }
  return storage;
}

export function getLanesWithStorage(): Lanes {
  return lanesWithStorage;
}

// Pin the lane's storage until the end of the event so updates scheduled later
// in the same event can read it.
export function getOwnLaneOutsideRender(): Lane {
  const lane = peekLaneOutsideRender();
  if ((lanesAskedForInEvent & lane) === NoLanes) {
    lanesAskedForInEvent |= lane;
    ensureScheduleIsScheduled();
  }
  return lane;
}

export function releaseLaneStorage(): void {
  if ((disableClientCache && !enableStore) || lanesWithStorage === NoLanes) {
    return;
  }
  const kept =
    (enableStore ? getUnreadLanes() : NoLanes) |
    getPendingLanesAcrossAllRoots() |
    getPendingCommitLanes() |
    lanesAskedForInEvent |
    peekEntangledActionLane();
  let dropped = lanesWithStorage & ~kept;
  lanesWithStorage &= ~dropped;
  while (dropped !== NoLanes) {
    const index = pickArbitraryLaneIndex(dropped);
    dropped &= ~(1 << index);
    laneStorage[index] = null;
  }
}

export function endLaneStorageEvent(): void {
  if (disableClientCache && !enableStore) {
    return;
  }
  lanesAskedForInEvent = NoLanes;
  releaseLaneStorage();
}

// Pushed and popped alongside the Suspense handler.
const heldStorageCursor: StackCursor<HeldLaneStorage | null> =
  createCursor(null);

// Prepends `held` onto `outer`, reusing the common tail to avoid allocating
// when a holder is entered in the same context that captured it.
function joinHeldLaneStorage(
  held: HeldLaneStorage | null,
  outer: HeldLaneStorage | null,
): HeldLaneStorage | null {
  if (held === null || held === outer) {
    return outer;
  }
  const rest = joinHeldLaneStorage(held.next, outer);
  return rest === held.next ? held : {storage: held.storage, next: rest};
}

// Reads from `current` when present, falling back to `fiber.memoizedState` for
// a newly mounted Offscreen fiber carrying a dehydrated Activity's storage.
export function pushHeldLaneStorage(fiber: Fiber): void {
  if (disableClientCache) {
    return;
  }
  const current = fiber.alternate;
  const state: SuspenseState | ActivityState | OffscreenState | null =
    current !== null ? current.memoizedState : fiber.memoizedState;
  push(
    heldStorageCursor,
    joinHeldLaneStorage(
      state !== null ? state.laneStorage : null,
      heldStorageCursor.current,
    ),
    fiber,
  );
}

// Replaces enclosing held storage so hidden Activity writes stay isolated.
export function pushHiddenOffscreenLaneStorage(offscreenFiber: Fiber): void {
  if (disableClientCache) {
    return;
  }
  const state: OffscreenState = offscreenFiber.memoizedState;
  push(heldStorageCursor, state.laneStorage, offscreenFiber);
}

export function reuseHeldLaneStorageOnStack(fiber: Fiber): void {
  if (disableClientCache) {
    return;
  }
  push(heldStorageCursor, heldStorageCursor.current, fiber);
}

export function popHeldLaneStorage(fiber: Fiber): void {
  if (disableClientCache) {
    return;
  }
  pop(heldStorageCursor, fiber);
}

// Inside a holder, these lanes continue earlier work rather than starting a
// fresh update, so they don't get lane storage of their own.
const LanesOfWaitingWork: Lanes = RetryLanes | OffscreenLane | HydrationLanes;

export function getOwnLanesInRender(): Lanes {
  const lanes = getWorkInProgressRootRenderLanes();
  return heldStorageCursor.current !== null
    ? lanes & ~LanesOfWaitingWork
    : lanes;
}

export function getHeldLaneStorageInRender(): HeldLaneStorage | null {
  return heldStorageCursor.current;
}

// Eagerly allocates own lanes' storage so sibling boundaries share the same
// WeakMap even if nothing was written before they suspended.
export function getLaneStorageOfPosition(): HeldLaneStorage | null {
  if (disableClientCache) {
    return null;
  }
  let list = heldStorageCursor.current;
  let remaining = getOwnLanesInRender();
  while (remaining !== NoLanes) {
    const index = pickArbitraryLaneIndex(remaining);
    remaining &= ~(1 << index);
    list = {storage: getLaneStorage(index), next: list};
  }
  return list;
}

export function getHiddenLaneStorage(
  offscreenFiber: Fiber,
): HeldLaneStorage | null {
  if (
    disableClientCache ||
    (enableLegacyHidden && offscreenFiber.tag === LegacyHiddenComponent)
  ) {
    return null;
  }
  const state: OffscreenState | null = offscreenFiber.memoizedState;
  if (state !== null && state.laneStorage !== null) {
    return state.laneStorage;
  }
  return {storage: new WeakMap(), next: null};
}
