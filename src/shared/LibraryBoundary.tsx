import { Component, type ReactNode } from "react";
import { Button, Empty } from "./ui";

export class LibraryBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <Empty>
        <p>这个页面暂时无法显示</p>
        <Button onClick={() => this.setState({ failed: false })}>
          重新打开
        </Button>
      </Empty>
    ) : (
      this.props.children
    );
  }
}
