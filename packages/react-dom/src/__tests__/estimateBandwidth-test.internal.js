/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 *
 * @emails react-core
 */

'use strict';

describe('estimateBandwidth', () => {
  let estimateBandwidth;

  beforeEach(() => {
    jest.resetModules();
    estimateBandwidth =
      require('react-dom-bindings/src/client/estimateBandwidth').default;
  });

  afterEach(() => {
    delete navigator.connection;
  });

  it('uses navigator.connection.downlink when there are no resource entries', () => {
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      get: () => ({downlink: 3.2}),
    });
    expect(estimateBandwidth()).toBe(3.2);
  });

  it('falls back to the default if navigator.connection is unavailable', () => {
    expect(estimateBandwidth()).toBe(5);
  });

  it('reads navigator.connection once so it cannot become null mid-read', () => {
    let reads = 0;
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      get: () => (reads++ === 0 ? {downlink: 3.2} : null),
    });
    expect(estimateBandwidth()).toBe(3.2);
  });
});
