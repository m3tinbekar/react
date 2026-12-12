/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import {describe, expect, it} from '@jest/globals';
import {allRules} from '../src/shared/ReactCompiler';

// Flat config (and the Linter API used below) is the default in ESLint 9.
const {Linter, SourceCode} = require('eslint-v9');

describe('runReactCompiler cache', () => {
  const code = 'export function App() { return <div>{Math.random()}</div>; }';

  // getAllComments is only called when the compiler runs (a cache miss), so
  // it is used to detect whether a lint pass was served from the cache.
  function lintAll(files: Array<string>): Array<[string, number]> {
    const original = SourceCode.prototype.getAllComments;
    let calls = 0;
    SourceCode.prototype.getAllComments = function (...args: Array<unknown>) {
      calls++;
      return original.apply(this, args);
    };
    try {
      const linter = new Linter();
      const config = {
        languageOptions: {parserOptions: {ecmaFeatures: {jsx: true}}},
        plugins: {hooks: {rules: {purity: allRules['purity'].rule}}},
        rules: {'hooks/purity': 'error'},
      };
      return files.map(file => {
        calls = 0;
        expect(linter.verify(code, config, file).length).toBe(1);
        return [file, calls];
      });
    } finally {
      SourceCode.prototype.getAllComments = original;
    }
  }

  it('keeps unrelated files cached when a cached file is revisited', () => {
    expect(lintAll(['a.js', 'b.js', 'c.js', 'a.js', 'b.js', 'c.js'])).toEqual([
      ['a.js', 1],
      ['b.js', 1],
      ['c.js', 1],
      ['a.js', 0],
      ['b.js', 0],
      ['c.js', 0],
    ]);
  });

  it('keeps entries in recency order across wraparound', () => {
    // The cache holds 10 files. After 12 distinct files only the last 10
    // (f2..f11) remain; promoting any of them must not evict the others.
    const files = Array.from({length: 12}, (_, i) => `f${i}.js`);
    lintAll(files);
    const revisit = ['f2.js', 'f11.js', 'f5.js', 'f9.js', 'f3.js', 'f10.js'];
    revisit.push(...files.slice(2).filter(f => !revisit.includes(f)));
    for (const [file, calls] of lintAll(revisit)) {
      expect([file, calls]).toEqual([file, 0]);
    }
  });
});
