// The literals of the package get their FQNs here (the literal files hold only their
// lists): their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { FlexPresetItems } from './flex-preset.ts';
import { FlexTokenizeItems } from './flex-tokenize.ts';

defineLiteral(FlexPresetItems, 'leyyo.search.flex.FlexPreset');
defineLiteral(FlexTokenizeItems, 'leyyo.search.flex.FlexTokenize');
