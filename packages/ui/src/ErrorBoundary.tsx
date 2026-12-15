import { Component, type ErrorInfo, type ReactNode } from 'react';
import { T } from './terms.js';

interface Props {
  readonly children: ReactNode;
  readonly resetKey?: string;
}

interface State {
  readonly error: Error | null;
  readonly resetKey: string | undefined;
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null, resetKey: undefined };

  static getDerivedStateFromError(error: Error): Pick<State, 'error'> {
    return { error };
  }

  static getDerivedStateFromProps(props: Props, state: State): State | null {
    if (props.resetKey === state.resetKey) return null;
    return { error: null, resetKey: props.resetKey };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('entry failed to render', error, info.componentStack);
  }

  override render(): ReactNode {
    if (this.state.error === null) return this.props.children;

    return (
      <section className="editor failed-entry">
        <h2>This entry could not be opened.</h2>
        <p>
          The rest of your {T.journal} is unaffected. Choose another entry, or lock the {T.journal}. Nothing
          has been changed or deleted.
        </p>
        <p className="hint">
          If it keeps happening to the same entry, it is that entry rather than your {T.journal}.
        </p>
      </section>
    );
  }
}
