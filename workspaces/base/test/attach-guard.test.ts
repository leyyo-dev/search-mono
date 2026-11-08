import { afterEach, describe, expect, it } from 'vitest';
import { Container, Injectable, packageGuard } from '@leyyo/core';
import { searches } from '@leyyo/search';
import { FakeEngine } from './fake.ts';
import { attachHere } from './fixtures/attacher.ts';

afterEach(() => {
  searches.$testReset();
  packageGuard.$testReset('@test/attacher');
});

describe('[4.1] only the application attaches (prv.6.5, prv.6.6)', () => {
  it('[4.1.1] an attach while the container creates an instance is refused', () => {
    @Injectable()
    class Opener {
      readonly opened = FakeEngine.create('in-ctor').configure({}).attach();
    }
    expect(() => new Container().get(Opener)).toThrow(
      expect.objectContaining({ code: 'leyyo.core.pool.attach-in-construction' }),
    );
  });

  it('[4.1.2] an attach from the code of another package is refused', () => {
    packageGuard.register(
      '@test/attacher',
      new URL('./fixtures/attacher.ts', import.meta.url).href,
    );
    expect(() => attachHere(FakeEngine.create('from-lib').configure({}))).toThrow(
      expect.objectContaining({ code: 'leyyo.core.pool.attach-from-package' }),
    );
  });
});
