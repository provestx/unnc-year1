"use client";

import { Component, lazy, Suspense, type ComponentType } from "react";
import { ContentLoading } from "./content-loading";

// Keep navigation and sibling editors mounted when one route chunk fails.
// The first lazy type is shared across visits. A rejected React.lazy promise
// stays rejected, so an explicit retry must create a fresh type.
export function lazyView<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
  options?: {
    retryImport?: boolean;
    fallback?: ComponentType<P & { retry: () => void }>;
  },
) {
  // Only retry code loading. Never replay renders, effects or user actions.
  const loadView = options?.retryImport
    ? async () => {
        try {
          return await load();
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 450));
          return load();
        }
      }
    : load;
  let sharedView = lazy(loadView);
  return class LazyView extends Component<P> {
    state = { failed: false, View: sharedView };

    static getDerivedStateFromError() {
      return { failed: true };
    }

    retry = () => {
      sharedView = lazy(loadView);
      this.setState({ failed: false, View: sharedView });
    };

    render() {
      const Fallback = options?.fallback;
      if (this.state.failed && Fallback)
        return <Fallback {...this.props} retry={this.retry} />;
      if (this.state.failed)
        return (
          <div role="alert" className="error-box">
            <p>
              此部分暂时无法显示。请检查网络后重试，也可以先切换到其他页面。
            </p>
            <button type="button" onClick={this.retry}>
              重试加载
            </button>
            <button
              type="button"
              onClick={() => {
                if (
                  window.confirm(
                    "刷新会离开当前工作台，未保存的内容可能丢失。确认刷新吗？",
                  )
                )
                  window.location.reload();
              }}
            >
              刷新整个工作台
            </button>
          </div>
        );
      const View = this.state.View;
      return (
        <Suspense
          fallback={
            <div className="lazy-view-loading min-h-[420px] p-6">
              <ContentLoading
                label="正在加载…"
                rows={3}
                slowAfterMs={2000}
                onRetry={this.retry}
              />
            </div>
          }
        >
          <View {...this.props} />
        </Suspense>
      );
    }
  };
}
