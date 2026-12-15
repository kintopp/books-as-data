// The one schema for a record or scan id argument, so a new tool that takes an id
// cannot leave out its length bound.

import { z } from 'zod';
import { MAX_ID_LEN } from '../config.js';

export const idString = z.string().min(1).max(MAX_ID_LEN);
