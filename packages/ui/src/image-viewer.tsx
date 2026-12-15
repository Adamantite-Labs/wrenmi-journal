import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export function ImageViewer({
  url,
  title,
  description,
  onClose,
}: {
  readonly url: string;
  readonly title: string | null;
  readonly description: string | null;
  readonly onClose: () => void;
}) {
  const img = useRef<HTMLImageElement | null>(null);
  const [actual, setActual] = useState(false);
  const [shrunk, setShrunk] = useState(false);

  const measure = (): void => {
    const el = img.current;
    if (el === null || actual) return;
    setShrunk(el.naturalWidth > Math.round(el.clientWidth) + 1 || el.naturalHeight > Math.round(el.clientHeight) + 1);
  };

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('resize', measure);
    document.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('resize', measure);
      document.removeEventListener('keydown', key, true);
    };
  });

  const toggle = (): void => {
    if (shrunk || actual) setActual((was) => !was);
  };

  return createPortal(
    <div
      className={`image-viewer${actual ? ' actual' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={title ?? 'Picture'}
      onContextMenu={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="image-viewer-bar">
        <span className="image-viewer-words">
          {title !== null && <span className="image-viewer-title">{title}</span>}
          {description !== null && <span className="image-viewer-description">{description}</span>}
        </span>
        {(shrunk || actual) && (
          <button type="button" className="image-viewer-button" onClick={toggle}>
            {actual ? 'Fit to window' : 'Actual size'}
          </button>
        )}
        <button type="button" className="image-viewer-button" autoFocus onClick={onClose}>
          Close
        </button>
      </div>
      <div
        className="image-viewer-stage"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <img
          ref={img}
          src={url}
          alt={title ?? ''}
          className={shrunk || actual ? 'zoomable' : ''}
          onLoad={measure}
          onClick={toggle}
        />
      </div>
    </div>,
    document.body,
  );
}
