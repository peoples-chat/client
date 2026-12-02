// SPDX-License-Identifier: AGPL-3.0-only
// White Noise never leaves a blank app: whitenoise-ios/whitenoise-ios/RootView.swift has a `failed` route with Retry.
// A part of the screen that threw while rendering shows what stands in for it, and the rest stays.
import { Component, type ReactNode } from "react";

interface Props {
  /** What stands in for the part. `retry` renders the part once more. */
  fallback: (retry: () => void) => ReactNode;
  /** What the part shows. When it is another, the part is rendered once more by itself. */
  resetKey?: unknown;
  children: ReactNode;
}

interface State {
  failed: boolean;
  resetKey: unknown;
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false, resetKey: this.props.resetKey };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  static getDerivedStateFromProps({ resetKey }: Props, state: State): State | null {
    return Object.is(resetKey, state.resetKey) ? null : { failed: false, resetKey };
  }

  retry = () => this.setState({ failed: false });

  override render() {
    return this.state.failed ? this.props.fallback(this.retry) : this.props.children;
  }
}

/** The kind of error and nothing else: its message can quote what somebody wrote. */
export function renderErrorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/**
 * For `createRoot`: React otherwise prints the whole error, message included. `caught` is one a boundary stood in for;
 * the other left the window empty.
 */
export const renderErrorReports = {
  onCaughtError: (error: unknown) => console.error(`A part of the screen could not be shown: ${renderErrorName(error)}`),
  onUncaughtError: (error: unknown) => console.error(`The app could not be shown: ${renderErrorName(error)}`),
};
