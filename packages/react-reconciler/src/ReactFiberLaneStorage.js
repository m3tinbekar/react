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

import type {LaneStorage} from './ReactInternalTypes';
import type {Lane, Lanes, LaneMap} from './ReactFiberLane';

import {disableClientCache} from 'shared/ReactFeatureFlags';
import {
  NoLanes,
  createLaneMap,
  pickArbitraryLaneIndex,
  getPendingLanesAcrossAllRoots,
} from './ReactFiberLane';
import {peekEntangledActionLane} from './ReactFiberAsyncAction';
import {ensureScheduleIsScheduled} from './ReactFiberRootScheduler';
import {
  getPendingCommitLanes,
  peekLaneOutsideRender,
} from './ReactFiberWorkLoop';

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
  if (disableClientCache || lanesWithStorage === NoLanes) {
    return;
  }
  const kept =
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
  if (disableClientCache) {
    return;
  }
  lanesAskedForInEvent = NoLanes;
  releaseLaneStorage();
}
