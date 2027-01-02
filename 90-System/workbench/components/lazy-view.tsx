"use client";

import {
  Component,
  createContext,
  lazy,
  Suspense,
  type ComponentType,
  type ContextType,
} from "react";
import { ContentLoading } from "./content-loading";

export const RouteRecoveryContext = createContext<
  ((version: string) => void) | null
>(null);
class RouteImportFailure extends Error {}

// Keep navigation and sibling editors mounted when one route chunk fails.
// The first lazy type is shared across visits. A rejected React.lazy promise
// stays rejected, so an explicit retry must create a fresh type.
export function lazyView<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
  options?: {
    retryImport?: boolean;
    recoverPath?: string;
    fallback?: ComponentType<P & { retry: () => void }>;
  },
) {
  // Only retry code loading. Never replay renders, effects or user actions.
  const loadView =
    options?.retryImport || options?.recoverPath
      ? async () => {
          try {
            return await load();
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 450));
            try {
              return await load();
            } catch (error) {
              if (!options?.recoverPath) throw error;
              throw new RouteImportFailure("Page module unavailable", {
                cause: error,
              });
            }
          }
        }
      : load;
  let sharedView = lazy(loadView);
  // Choose the type once per mount. Resolving an import must never replace
  // an already mounted editor or wait for Suspense's fallback on a warm hit.
  let resolved: ComponentType<P> | undefined;
  return class LazyView extends Component<P> {
    // Use the bundler's module cache. A failed speculative import must not
    // poison React.lazy or trigger navigation recovery on an unrelated page.
    static async preload() {
      resolved = (await load()).default;
      return true;
    }
    static contextType = RouteRecoveryContext;
    declare context: ContextType<typeof RouteRecoveryContext>;
    state = { failed: false, View: resolved ?? sharedView };
    private check?: AbortController;
    private failedOffRoute = false;
    componentDidUpdate() {
      // A retained editor can fail while hidden on a sibling route.
      if (
        this.failedOffRoute &&
        this.state.failed &&
        location.pathname === options?.recoverPath
      ) {
        this.failedOffRoute = false;
        this.online();
      }
    }
    private online = () => {
      if (
        location.pathname === options?.recoverPath &&
        !document.hidden &&
        !document.querySelector(".course-recovery-status button:disabled")
      )
        this.retry();
    };
    componentDidCatch(error: Error) {
      if (!(error instanceof RouteImportFailure) || !this.context) return;
      if (location.pathname !== options?.recoverPath) {
        this.failedOffRoute = true;
        return;
      }
      const check = new AbortController();
      this.check = check;
      const page = location.href;
      window.addEventListener("online", this.online);
      void fetch("/api/public/app-version", {
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([check.signal, AbortSignal.timeout(5000)]),
      })
        .then(async (response) => {
          if (!response.ok) return;
          const value = await response.json();
          if (!value || typeof value !== "object" || !("commit" in value))
            return;
          const { commit } = value;
          if (
            check.signal.aborted ||
            location.href !== page ||
            !this.state.failed ||
            response.headers.get("X-Workbench-Commit") !== commit ||
            typeof commit !== "string"
          )
            return;
          this.context?.(commit);
        })
        .catch(() => {
          /* Navigation and the local fallback stay usable. */
        });
    }
    componentWillUnmount() {
      this.cancelCheck();
    }
    private cancelCheck() {
      this.check?.abort();
      window.removeEventListener("online", this.online);
    }

    static getDerivedStateFromError() {
      return { failed: true };
    }

    retry = () => {
      this.cancelCheck();
      this.failedOffRoute = false;
      resolved = undefined;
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
