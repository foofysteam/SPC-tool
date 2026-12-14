import { Component, type ReactNode } from 'react';

/** WebGL can be unavailable (e.g. headless/old GPUs); the workspace must still render. */
export class ViewportBoundary extends Component<
  {
    children: ReactNode;
    fallback?: ReactNode;
  },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? (this.props.fallback ?? null) : this.props.children;
  }
}
