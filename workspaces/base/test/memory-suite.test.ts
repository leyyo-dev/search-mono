import { SearchMemory } from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing/suite';

// The memory engine is the reference of the suite.
searchSuite(9, { attach: (name) => SearchMemory.create(name).configure({}).attach() });
