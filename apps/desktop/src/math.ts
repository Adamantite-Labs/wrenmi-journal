import temml from 'temml';

import type { RenderMath } from '@wrenmi/core';

export const renderMathML: RenderMath = (tex, display) => {
  try {
    return temml.renderToString(tex, {
      displayMode: display,
      throwOnError: true,
      trust: false,
      strict: false,
      maxExpand: 1000,
      maxSize: [-10, 10],
    });
  } catch {
    return null;
  }
};
