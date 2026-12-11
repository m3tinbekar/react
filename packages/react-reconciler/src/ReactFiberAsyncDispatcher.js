/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 *
 * @flow
 */

import type {AsyncDispatcher, Fiber} from './ReactInternalTypes';

import {ClientCache} from './ReactFiberClientCache';
import {disableClientCache} from 'shared/ReactFeatureFlags';

import {current as currentOwner} from './ReactCurrentFiber';

function cacheSignal(): null | AbortSignal {
  // Not supported on the client.
  return null;
}

export const DefaultAsyncDispatcher: AsyncDispatcher = {
  cacheSignal,
  units: null,
} as any;

if (!disableClientCache) {
  DefaultAsyncDispatcher.clientCache = ClientCache;
}

if (__DEV__) {
  DefaultAsyncDispatcher.getOwner = (): null | Fiber => {
    return currentOwner;
  };
}
