import { T } from './terms.js';

type WindowControl = 'minimize' | 'maximize' | 'close';

interface FrameBridge {
  windowControl?: (action: WindowControl) => Promise<void>;
  platform?: string;
}

const bridge = (): FrameBridge | undefined => (globalThis as { wrenmi?: FrameBridge }).wrenmi;

export function hasOwnTitleBar(): boolean {
  return typeof bridge()?.windowControl === 'function';
}

const press = (action: WindowControl) => () => {
  void bridge()?.windowControl?.(action);
};

export function TitleBar() {
  const mac = bridge()?.platform === 'darwin';
  return (
    <div className={mac ? 'titlebar mac' : 'titlebar'} data-always-dark="" onDoubleClick={press('maximize')}>
      <span className="titlebar-name">
        <img className="titlebar-icon" src="favicon.png" alt="" />
        {T.App}
      </span>
      {!mac && (
        <div className="titlebar-controls">
          <button type="button" tabIndex={-1} aria-label="Minimise" onClick={press('minimize')}>
            <svg viewBox="0 0 12 12" aria-hidden="true">
              <path d="M2 6h8" />
            </svg>
          </button>
          <button type="button" tabIndex={-1} aria-label="Maximise" onClick={press('maximize')}>
            <svg viewBox="0 0 12 12" aria-hidden="true">
              <rect x="2.5" y="2.5" width="7" height="7" rx="1.5" />
            </svg>
          </button>
          <button type="button" className="close" tabIndex={-1} aria-label="Close window" onClick={press('close')}>
            <svg viewBox="0 0 12 12" aria-hidden="true">
              <path d="M3 3l6 6M9 3l-6 6" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );
}
