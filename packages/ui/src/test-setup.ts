if (typeof globalThis.document !== 'undefined') {
  const emptyRect: DOMRect = {
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: 0,
    height: 0,
    toJSON: () => ({}),
  };

  const emptyRectList = Object.assign([] as unknown as DOMRectList, {
    item: () => null,
  });

  for (const proto of [Element.prototype, Range.prototype]) {
    const target = proto as unknown as {
      getClientRects?: () => DOMRectList;
      getBoundingClientRect?: () => DOMRect;
    };
    target.getClientRects ??= () => emptyRectList;
    target.getBoundingClientRect ??= () => emptyRect;
  }
}

if (typeof globalThis.document !== 'undefined') {
  const doc = globalThis.document as Document & { elementFromPoint?: () => Element | null };
  doc.elementFromPoint ??= () => null;
}

if (typeof globalThis.document !== 'undefined') {
  const doc = globalThis.document as Document & { execCommand?: () => boolean };
  doc.execCommand ??= () => false;
}
