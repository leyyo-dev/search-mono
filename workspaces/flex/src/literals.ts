// The literals of the package get their FQNs here (the literal files hold only their
// lists): their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { FlexPresetItems } from './flex-preset.ts';
import { FlexTokenizeItems } from './flex-tokenize.ts';
import { FQN } from './leyyo/namespace.ts';

defineLiteral(FlexPresetItems, FQN.of('FlexPreset'));
defineLiteral(FlexTokenizeItems, FQN.of('FlexTokenize'));
