/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 *
 * @flow
 */

import {disableClientCache} from 'shared/ReactFeatureFlags';
import ReactSharedInternals from 'shared/ReactSharedInternals';
import {setIsCallingCachedFunctionInDEV} from './ReactHooks';
import {TERMINATED, ERRORED} from 'shared/ReactCacheNode';

function noopCache<A: Iterable<mixed>, T>(fn: (...A) => T): (...A) => T {
  // When `disableClientCache` is enabled, `cache` does no caching on the client.
  // We just return a wrapper that calls the function as-is.
  //
  // The rest of the behavior is the same as the server implementation — it
  // returns a new reference, extra properties like `displayName` are not
  // preserved, the length of the new function is 0, etc. That way apps can't
  // accidentally depend on those details.
  return function () {
    // $FlowFixMe[incompatible-type]: We don't want to use rest arguments since we transpile the code.
    return fn.apply(null, arguments);
  };
}

function clientCache<A: Iterable<mixed>, T>(fn: (...A) => T): (...A) => T {
  return function () {
    const asyncDispatcher = ReactSharedInternals.A;
    // During a render, only use the active renderer's client cache (Fizz
    // installs an async dispatcher without `clientCache`, so it passes through).
    // Outside a render, fall back to the shared client dispatcher.
    const dispatcher =
      asyncDispatcher !== null
        ? asyncDispatcher.clientCache
        : ReactSharedInternals.C;
    if (dispatcher == null) {
      // $FlowFixMe[incompatible-type]: We don't want to use rest arguments since we transpile the code.
      return fn.apply(null, arguments);
    }
    const answer = dispatcher.getAnswer(fn, arguments);
    if (answer !== undefined) {
      if (answer.s === ERRORED) {
        throw answer.v;
      }
      return answer.v as any;
    }

    // Hooks can't run inside a cached function because a cache hit skips the
    // body. Clearing `H` fails the same way as calling a hook outside render,
    // with a more specific DEV error.
    const prevDispatcher = ReactSharedInternals.H;
    ReactSharedInternals.H = null;
    let prevIsCallingInDEV = false;
    if (__DEV__) {
      prevIsCallingInDEV = setIsCallingCachedFunctionInDEV(true);
    }
    let status: 1 | 2;
    let value: mixed;
    try {
      // $FlowFixMe[incompatible-type]: We don't want to use rest arguments since we transpile the code.
      value = fn.apply(null, arguments);
      status = TERMINATED;
    } catch (error) {
      value = error;
      status = ERRORED;
    }
    ReactSharedInternals.H = prevDispatcher;
    if (__DEV__) {
      setIsCallingCachedFunctionInDEV(prevIsCallingInDEV);
    }
    dispatcher.setAnswer(fn, arguments, status, value);
    if (status === ERRORED) {
      throw value;
    }
    return value as any;
  };
}

export const cache: typeof noopCache = disableClientCache
  ? noopCache
  : clientCache;

// Client caches aren't tied to an abortable render lifetime.
export function cacheSignal(): null | AbortSignal {
  return null;
}
